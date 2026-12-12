#!/usr/bin/env python3
"""
M2 Pass 5A — Trench Crusade v1.1 Compendium Ingestion & Canary Validator
========================================================================
Repeatable local PDF extraction & validation pipeline that upgrades
`src/rulesets/v1_0/catalog.json` across all PDFs in `references/` while
preserving canonical Trench Companion IDs, STL silhouette heights, and
persistent board aura definitions from `docs/ref-data/`.

Ingestion Precedence & Quarantine:
  - Pass 1 (v1.1 Core):       Trench-Crusade-Digital-Rulebook.pdf
  - Pass 2 (v1.1 Factions):   6 Main Faction Compendiums + Mercenaries-Compendium.pdf
  - Pass 3 (v1.1 Subfactions): Free-State-of-Prussia, Heretic-Naval-Raiders,
                               Procession-of-the-Sacred-Affliction (+ dynamic v1.1 PDFs)
  - Pass 4 (v1.0.2 Quarantine): The-Great-Hunger-1.0.2.pdf, The-Red-Brigade-1.0.2.pdf
                               (+ dynamic 1.0.x PDFs — NEVER overwrites v1.1 shared entries)
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

import pymupdf

ROOT_DIR = Path(__file__).resolve().parent.parent
REF_DIR = ROOT_DIR / "references"
CONSTANTS_PATH = ROOT_DIR / "src" / "rulesets" / "v1_0" / "constants.json"
OUTPUT_PATH = ROOT_DIR / "src" / "rulesets" / "v1_0" / "catalog.json"

DUCAT_TOKEN = "<DUCATS>"
GLORY_TOKEN = "<GLORY>"


# ============================================================================
# 1. Verified Base Shapes, STL Silhouette Heights & Board Auras
# ============================================================================

def round_base(mm: int) -> dict[str, Any]:
    return {"kind": "round", "mm": int(mm)}


def oval_base(a: int, b: int) -> dict[str, Any]:
    return {"kind": "oval", "widthMm": int(min(a, b)), "lengthMm": int(max(a, b))}


VERIFIED_BASE_OVERRIDES: dict[str, dict[str, Any]] = {
    # Court of the Seven-Headed Serpent
    "md_praetor": round_base(50),
    "md_sorcerer": round_base(50),
    "md_hunterofthelefthandpath": round_base(32),
    "md_hellknight": round_base(40),
    "md_desecratedsaint": round_base(60),
    "md_desecratedsaint_sloth": round_base(60),
    "md_desecratedsaint_pride": round_base(60),
    "md_desecratedsaint_lust": round_base(60),
    "md_desecratedsaint_wrath": round_base(60),
    "md_desecratedsaint_envy": round_base(60),
    "md_desecratedsaint_gluttony": round_base(60),
    "md_desecratedsaint_greed": round_base(60),
    "md_pitlocust": oval_base(30, 60),
    "md_yokefiend": round_base(32),
    "md_wretched": round_base(25),
    "md_wretchedheretic": round_base(25),
    "md_trenchcompanion": round_base(25),
    "md_trenchdogsoftheredbrigade": round_base(25),
    # Heretic Legion
    "md_hereticpriest": round_base(32),
    "md_hereticdeathcommando": round_base(32),
    "md_deathcommando": round_base(32),
    "md_hereticchorister": round_base(32),
    "md_heretichorister": round_base(32),
    "md_heretichorister_barbedwirebanshee": round_base(32),
    "md_barbedwirebanshee": round_base(32),
    "md_heretictrooper": round_base(25),
    "md_heretictrooper_mine": round_base(25),
    "md_anointedheavyinfantry": round_base(32),
    "md_annointedheavyinfantry": round_base(32),
    "md_annointedheavyinfantry_trenchghost": round_base(32),
    "md_warwolfassaultbeast": round_base(50),
    "md_artillerywitch": round_base(32),
    "md_artillerywitch_gaswitch": round_base(32),
    "md_artillerywitch_fv_knightsofavarice": round_base(32),
    # Principality of New Antioch
    "md_lieutenant": round_base(32),
    "md_trenchcleric": round_base(32),
    "md_sniperpriest": round_base(25),
    "md_yeoman": round_base(25),
    "md_yeoman_survivor": round_base(25),
    "md_shocktrooper": round_base(25),
    "md_shocktroopers": round_base(25),
    "md_shocktrooper_alba": round_base(25),
    "md_shocktroopersstostruppenofthefreestateofprussia": round_base(25),
    "md_combatengineer": round_base(25),
    "md_combatmedic": round_base(25),
    "md_mechanisedheavyinfantry": round_base(40),
    "md_heavymechanisedinfantry": round_base(40),
    "md_mechanisedheavyinfantry_alba": round_base(40),
    "md_mechanisedheavyinfantry_abyssianna": round_base(40),
    "md_mechanisedheavyinfantry_fv_kingdomofalbaassaultdetachment": round_base(40),
    # Trench Pilgrims
    "md_warprophet": round_base(32),
    "md_castigator": round_base(32),
    "md_communicant": round_base(40),
    "md_crimsoncommunicant": round_base(40),
    "md_communicantantitankhunter": round_base(40),
    "md_trenchpilgrim": round_base(25),
    "md_trenchpilgrim_martyr": round_base(25),
    "md_ecclesiasticprisoner": round_base(25),
    "md_ecclesiasticprisoner_sacredaffliction": round_base(25),
    "md_stigmaticnun": round_base(25),
    "md_stigmaticnun_saintmethodius": round_base(32),
    "md_anchoriteshrine": round_base(60),
    "md_anchoriteshrine_saintmethodius": round_base(60),
    "md_anchoriteshrine_warpilgramageofstmethodius": round_base(60),
    # Iron Sultanate
    "md_yuzbasicaptain": round_base(32),
    "md_jabireanalchemist": round_base(32),
    "md_alchemist": round_base(32),
    "md_sultanateassassin": round_base(32),
    "md_sultanatemasterassassin": round_base(32),
    "md_sultanateassassin_mv_masterassassin": round_base(32),
    "md_azeb": round_base(25),
    "md_azebs": round_base(25),
    "md_azeb_mv_acolyte": round_base(25),
    "md_assassinacolyte": round_base(25),
    "md_sultanatesapper": round_base(25),
    "md_janissaries": round_base(32),
    "md_janissaries_mv_dervish": round_base(32),
    "md_dervish": round_base(32),
    "md_lionofjabir": round_base(50),
    "md_lionsofjabir": oval_base(30, 60),
    "md_brazenbull": round_base(60),
    "md_takwincreation": round_base(25),
    "md_takwincreation_golem": round_base(25),
    "md_homunculus": round_base(25),
    # Cult of the Black Grail
    "md_lordoftumors": round_base(50),
    "md_lordoftumours": round_base(50),
    "md_lordoftumors_hunger": round_base(50),
    "md_plagueknight": round_base(32),
    "md_plagueknight_executor": round_base(32),
    "md_plagueknight_butcherknight": round_base(40),
    "md_plagueknight_fv_dirgeofthegreathegemon": round_base(32),
    "md_executor": round_base(32),
    "md_corpseguard": round_base(32),
    "md_corpseguard_husk": round_base(32),
    "md_houndsoftheblackgrail": oval_base(30, 60),
    "md_houndsoftheblackgrail_prowler": oval_base(30, 60),
    "md_houndoftheblackgrail": oval_base(30, 60),
    "md_grailthrall": round_base(25),
    "md_grailthrall_hunger": round_base(25),
    "md_grailthrall_cradle_hunger": round_base(25),
    "md_ravenous": round_base(25),
    "md_cradleravenous": round_base(25),
    "md_heraldofbeelzebub": round_base(40),
    "md_amalgam": round_base(60),
    "md_matagothag": round_base(60),
    "md_gregorigula": round_base(60),
    "md_gergorigula": round_base(60),
    # Mercenaries & Bosses
    "md_sineater": round_base(50),
    "md_goeticwarlock": round_base(40),
    "md_goeticwarlock_mv_knightsofavarice": round_base(40),
    "md_scriptureguardian": round_base(40),
    "md_witchburner": round_base(32),
    "md_witchburnergeneral": round_base(32),
    "md_observer": round_base(32),
    "md_combatbiologist": round_base(32),
    "md_mendelistammomonk": round_base(25),
    "md_sisterofsaintcosmas": round_base(25),
    "md_mamlukfaris": round_base(32),
    "md_mamlukfaris_mv_sipahi": round_base(32),
    "md_sipahi": round_base(32),
    "md_trenchdog": round_base(25),
    "md_guarddog": round_base(25),
    "md_mercydog": round_base(25),
    "md_hellhound": round_base(25),
    "md_martyrdomdog": round_base(25),
    "md_trenchdog_attackdog": round_base(25),
    "md_trenchdog_guarddog": round_base(25),
    "md_trenchdog_hellhound": round_base(25),
    "md_trenchdog_martyrdomdog": round_base(25),
    "md_trenchdog_mercydog": round_base(25),
    "md_trenchdogsoftheredbrigade": round_base(25),
    "md_wardog": round_base(25),
    "md_helltick": round_base(25),
    "md_beastofnomansland": oval_base(80, 120),
    "md_thebeastofnomansland": oval_base(80, 120),
    "md_thedragon": round_base(120),
    "md_dragon": round_base(120),
}

VERIFIED_SILHOUETTE_INCHES: dict[str, float] = {
    "md_trenchdog": 1.05,
    "md_trenchdogsoftheredbrigade": 1.05,
    "md_guarddog": 1.05,
    "md_mercydog": 1.05,
    "md_hellhound": 1.05,
    "md_wardog": 1.05,
    "md_martyrdomdog": 1.05,
    "md_houndsoftheblackgrail": 1.05,
    "md_houndsoftheblackgrail_prowler": 1.05,
    "md_houndoftheblackgrail": 1.05,
    "md_wretched": 1.4,
    "md_wretched_court": 1.4,
    "md_wretchedheretic": 1.4,
    "md_grailthrall": 1.4,
    "md_grailthrall_hunger": 1.4,
    "md_grailthrall_cradle_hunger": 1.4,
    "md_ravenous": 1.4,
    "md_cradleravenous": 1.4,
    "md_grailthrall_cradle_hunger": 1.4,
    "md_azeb": 1.4,
    "md_azebs": 1.4,
    "md_azeb_mv_acolyte": 1.4,
    "md_assassinacolyte": 1.4,
    "md_sultanatesapper": 1.4,
    "md_sultanateassassin": 1.4,
    "md_sultanateassassin_mv_masterassassin": 1.4,
    "md_sultanatemasterassassin": 1.4,
    "md_janissaries": 1.4,
    "md_janissaries_mv_dervish": 1.4,
    "md_dervish": 1.4,
    "md_mamlukfaris": 1.4,
    "md_stigmaticnun": 1.4,
    "md_stigmaticnun_saintmethodius": 1.4,
    "md_trenchpilgrim": 1.4,
    "md_ecclesiasticprisoner": 1.4,
    "md_yeoman": 1.4,
    "md_shocktrooper": 1.4,
    "md_shocktroopers": 1.4,
    "md_combatengineer": 1.4,
    "md_combatmedic": 1.4,
    "md_heretictrooper": 1.4,
    "md_sniperpriest": 1.4,
    "md_hunterofthelefthandpath": 1.55,
    "md_deathcommando": 1.55,
    "md_hereticdeathcommando": 1.55,
    "md_warprophet": 1.55,
    "md_hereticpriest": 1.55,
    "md_castigator": 1.55,
    "md_trenchcleric": 1.55,
    "md_lieutenant": 1.55,
    "md_trenchcompanion": 1.05,
    "md_trenchdogsoftheredbrigade": 1.05,
    "md_jabireanalchemist": 1.55,
    "md_corpseguard": 1.65,
    "md_corpseguard_husk": 1.65,
    "md_anointedheavyinfantry": 1.65,
    "md_annointedheavyinfantry": 1.65,
    "md_hereticchorister": 1.65,
    "md_heretichorister": 1.65,
    "md_yokefiend": 1.7,
    "md_pitlocust": 1.7,
    "md_lionofjabir": 1.7,
    "md_lionsofjabir": 1.7,
    "md_takwincreation_golem": 1.9,
    "md_homunculus": 1.9,
    "md_hellknight": 2.15,
    "md_plagueknight": 2.15,
    "md_plagueknight_butcherknight": 2.15,
    "md_scriptureguardian": 2.15,
    "md_mechanisedheavyinfantry": 2.15,
    "md_heavymechanisedinfantry": 2.15,
    "md_sineater": 2.3,
    "md_communicant": 2.35,
    "md_crimsoncommunicant": 2.35,
    "md_warwolfassaultbeast": 2.4,
    "md_artillerywitch": 2.8,
    "md_sorcerer": 2.9,
    "md_lordoftumors": 3.05,
    "md_lordoftumours": 3.05,
    "md_lordoftumors_hunger": 3.05,
    "md_amalgam": 3.15,
    "md_brazenbull": 3.35,
    "md_matagothag": 3.2,
    "md_gergorigula": 3.2,
    "md_gregorigula": 3.2,
    "md_praetor": 3.55,
    "md_anchoriteshrine": 3.95,
    "md_anchoriteshrine_saintmethodius": 3.95,
    "md_anchoriteshrine_warpilgramageofstmethodius": 3.95,
    "md_desecratedsaint": 4.0,
    "md_desecratedsaint_sloth": 4.0,
    "md_desecratedsaint_pride": 4.0,
    "md_desecratedsaint_lust": 4.0,
    "md_desecratedsaint_wrath": 4.0,
    "md_desecratedsaint_envy": 4.0,
    "md_desecratedsaint_gluttony": 4.0,
    "md_desecratedsaint_greed": 4.0,
}

VERIFIED_FLY_OVERRIDES = {"md_gergorigula", "md_gregorigula"}

VERIFIED_ABILITY_AURAS: dict[str, dict[str, Any]] = {
    "ab_totemic": {"radiusInches": 1, "label": "Totemic"},
    "ab_demonicaura_sloth": {"radiusInches": 8, "label": "Soporific Smog"},
    "ab_soporificsmog": {"radiusInches": 8, "label": "Soporific Smog"},
    "ab_demonicaura_pride": {"radiusInches": 8, "label": "Oppressive Brilliance"},
    "ab_oppressivebrilliance": {"radiusInches": 8, "label": "Oppressive Brilliance"},
    "ab_demonicaura_wrath": {"radiusInches": 8, "label": "Seething Heat"},
    "ab_seethingheat": {"radiusInches": 8, "label": "Seething Heat"},
    "ab_demonicaura_gluttony": {"radiusInches": 8, "label": "Aura of Famine"},
    "ab_demonicaura_lust": {"radiusInches": 4, "label": "Aura of Lust"},
    "ab_demonicaura_envy": {"radiusInches": 6, "label": "Maw of Comparison"},
    "ab_mawofcomparison": {"radiusInches": 6, "label": "Maw of Comparison"},
    "ab_demonicaura_greed": {"radiusInches": 8, "label": "Amass Wealth"},
    "ab_amasswealth": {"radiusInches": 8, "label": "Amass Wealth"},
    "ab_auraofsin": {"radiusInches": 6, "label": "Aura of Sin"},
    "ab_fanfare": {"radiusInches": 4, "label": "Fanfare"},
    "ab_angelicfanfare": {"radiusInches": 4, "label": "Angelic Fanfare"},
    "ab_albabagpipes": {"radiusInches": 8, "label": "Bagpipes"},
    "ab_bagpipes": {"radiusInches": 8, "label": "Bagpipes"},
    "ab_unholyhymns": {"radiusInches": 8, "label": "Unholy Hymns"},
    "ab_deathwail": {"radiusInches": 8, "label": "Death Wail"},
    "ab_onwardschristiansoldiers": {"radiusInches": 8, "label": "Onward!"},
    "ab_onwardchristiansoldiers": {"radiusInches": 8, "label": "Onward!"},
    "ab_maddeningbuzzing": {"radiusInches": 8, "label": "Maddening Buzz"},
    "ab_frenziedfollowers": {"radiusInches": 8, "label": "Frenzied Followers"},
    "ab_cadreofflesh": {"radiusInches": 3, "label": "Cadre of Flesh"},
    "ab_illusions": {"radiusInches": 3, "label": "Illusions"},
    "ab_sinisterwhispers": {"radiusInches": 3, "label": "Sinister Whispers"},
    "ab_hackandhew": {"radiusInches": 3, "label": "Hack and Hew"},
    "ab_searingflames": {"radiusInches": 1, "label": "Searing Flames"},
    "ab_locusofdespair": {"radiusInches": 1, "label": "Locus of Despair"},
    "ab_diseasecarrier": {"radiusInches": 1, "label": "Disease Carrier"},
    "ab_guarddog": {"radiusInches": 12, "label": "Guard Dog"},
    "ab_binoculars": {"radiusInches": 16, "label": "Binoculars"},
    "ab_sandstorm": {"radiusInches": 24, "label": "Sandstorm"},
}

VERIFIED_UPGRADE_AURAS: dict[str, dict[str, Any]] = {
    "up_goetic_sloth_daemoniummeridianum": {"radiusInches": 6, "label": "Daemonium"},
    "up_daemoniummeridianum": {"radiusInches": 6, "label": "Daemonium"},
    "up_maddeningbuzz": {"radiusInches": 8, "label": "Maddening Buzz"},
}

VERIFIED_EQUIPMENT_AURAS: dict[str, dict[str, Any]] = {
    "eq_musicalinstrument": {"radiusInches": 4, "label": "Fanfare"},
    "eq_bellsofwarding": {"radiusInches": 4, "label": "Bells of Warding"},
    "eq_carnyx": {"radiusInches": 4, "label": "Fanfare"},
    "eq_angelicinstrument": {"radiusInches": 4, "label": "Angelic Fanfare"},
    "eq_bagpipes": {"radiusInches": 8, "label": "Bagpipes"},
    "eq_goldencalfaltar": {"radiusInches": 3, "label": "Illusions"},
    "eq_urnofbitterashes": {"radiusInches": 3, "label": "Sinister Whispers"},
    "eq_butcherbayonet": {"radiusInches": 3, "label": "Hack and Hew"},
    "eq_crownofhellfire": {"radiusInches": 1, "label": "Searing Flames"},
    "eq_brokencrown": {"radiusInches": 1, "label": "Locus of Despair"},
    "eq_binoculars": {"radiusInches": 16, "label": "Binoculars"},
    "eq_bannerofdesertwind": {"radiusInches": 24, "label": "Sandstorm"},
}

FACTION_ID_ALIASES = {
    "fc_court": "fc_courtofthesevenheadedserpent",
    "fc_blackgrail": "fc_cultoftheblackgrail",
    "fc_principalityofnewantioch": "fc_newantioch",
}


# ============================================================================
# 2. Helpers: BOM-Safe JSON, Text Normalization & Canonical Slugs
# ============================================================================

def read_json(path: Path) -> Any:
    raw = path.read_text(encoding="utf-8-sig")
    return json.loads(raw)


def slugify(text: str) -> str:
    s = (
        text.lower()
        .replace("ß", "ss")
        .replace("ş", "s")
        .replace("ı", "i")
        .replace("é", "e")
        .replace("ä", "a")
        .replace("ö", "o")
        .replace("ü", "u")
    )
    return re.sub(r"[^a-z0-9]+", "", s)


def norm_key(text: str) -> str:
    s = (
        text.lower()
        .replace("ß", "ss")
        .replace("ş", "s")
        .replace("ı", "i")
        .replace("é", "e")
        .replace("ä", "a")
        .replace("ö", "o")
        .replace("ü", "u")
        .replace("&", " and ")
    )
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    return s


def strip_markup(val: Any) -> str:
    if not isinstance(val, str) or not val:
        return ""
    s = re.sub(r"<[^>]+>", " ", val)
    s = (
        s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
    )
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"__([^_]+)__", r"\1", s)
    s = s.replace("\u201c", '"').replace("\u201d", '"')
    s = s.replace("\u2018", "'").replace("\u2019", "'")
    s = s.replace("\u2013", "-").replace("\u2014", "-")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def get_node_desc_type(tags: Any) -> tuple[str, bool]:
    if not tags:
        return "default", False
    if isinstance(tags, list):
        desc_type = "default"
        is_lore = False
        for t in tags:
            if isinstance(t, dict):
                if t.get("tag_name") == "desc_type" and isinstance(t.get("val"), str):
                    desc_type = t["val"]
                if t.get("tag_name") == "lore" or t.get("val") == "lore":
                    is_lore = True
        return desc_type, is_lore
    if isinstance(tags, dict):
        desc_type = tags.get("desc_type") if isinstance(tags.get("desc_type"), str) else "default"
        return desc_type, bool(tags.get("lore"))
    return "default", False


def flatten_description(nodes: Any, addon_lookup: dict[str, Any] | None = None, depth: int = 0) -> str:
    if not nodes or depth > 8:
        return ""
    if isinstance(nodes, str):
        return strip_markup(nodes)
    if isinstance(nodes, dict):
        return flatten_description([nodes], addon_lookup, depth)
    if not isinstance(nodes, list):
        return ""

    parts: list[str] = []
    for node in nodes:
        if not node:
            continue
        if isinstance(node, str):
            c = strip_markup(node)
            if c:
                parts.append(c)
            continue
        if not isinstance(node, dict):
            continue
        desc_type, is_lore = get_node_desc_type(node.get("tags"))
        if is_lore or desc_type == "gap":
            continue
        if desc_type == "addon":
            aid = str(node.get("content") or "").strip()
            if aid and addon_lookup and aid in addon_lookup:
                addon = addon_lookup[aid]
                sub_text = flatten_description(addon.get("description"), addon_lookup, depth + 1)
                if sub_text:
                    parts.append(f"{strip_markup(addon.get('name'))}: {sub_text}")
            continue
        own = strip_markup(node.get("content") or "")
        sub = flatten_description(node.get("subcontent"), addon_lookup, depth + 1)
        if desc_type == "effect" and own.lower() == "rule:":
            if sub:
                parts.append(sub)
            continue
        if desc_type == "subeffect":
            if own and sub:
                sep = " " if own.endswith(":") else ": "
                parts.append(f"{own}{sep}{sub}")
            elif own or sub:
                parts.append(own or sub)
            continue
        if own and sub:
            parts.append(f"{own} {sub}")
        elif own or sub:
            parts.append(own or sub)

    joined = " ".join(parts)
    joined = re.sub(r"\s+", " ", joined)
    joined = re.sub(r"\s+([.,;:])", r"\1", joined)
    return joined.strip()


def normalize_faction_id(raw_id: Any) -> str | None:
    if not isinstance(raw_id, str) or not raw_id or raw_id == "fc_none":
        return None
    return FACTION_ID_ALIASES.get(raw_id, raw_id)


def normalize_keyword_id(raw_id: Any) -> str:
    if not isinstance(raw_id, str) or not raw_id:
        return ""
    if raw_id.startswith("gl_"):
        return "kw_" + raw_id[3:]
    return raw_id


def normalize_injury_id(raw_id: Any) -> str:
    if not isinstance(raw_id, str) or not raw_id:
        return ""
    if raw_id.startswith("ij_"):
        return "in_" + raw_id[3:]
    return raw_id


def parse_first_int(val: Any) -> int | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return int(val)
    if isinstance(val, list) and val and isinstance(val[0], (int, float)):
        return int(val[0])
    if isinstance(val, str):
        m = re.search(r"-?\d+", val)
        if m:
            return int(m.group(0))
    return None


def infer_fallback_base(model_id: str, model_name: str) -> dict[str, Any]:
    hay = f"{model_id} {model_name}".lower()
    if re.search(r"locust|hound.*grail|cavalry", hay):
        return oval_base(30, 60)
    if re.search(r"desecrated\s*saint|anchorite|shrine|brazen\s*bull|amalgam|matagot|gula|altar", hay):
        return round_base(60)
    if re.search(r"praetor|sorcerer|war\s*wolf|lion.*jabir|sin\s*eater|tumou?r", hay):
        return round_base(50)
    if re.search(r"hell\s*knight|mechani[sz]ed|communicant|warlock|herald|scripture\s*guardian", hay):
        return round_base(40)
    if re.search(
        r"wretched|dog|hellhound|thrall|ravenous|yeoman|trooper|pilgrim|prisoner|nun|azeb|sapper|medic|engineer|sniper|monk|peasant|tick|homunculus|takwin|cosmas|raider",
        hay,
    ):
        return round_base(25)
    return round_base(32)


def parse_pdf_base_string(raw_base: str, model_id: str, model_name: str) -> dict[str, Any]:
    s = raw_base.lower().strip()
    m_oval = re.search(r"(\d+)\s*(?:x|×|by)\s*(\d+)\s*mm", s)
    if m_oval:
        return oval_base(int(m_oval.group(1)), int(m_oval.group(2)))
    m_round = re.search(r"(\d+)\s*mm", s)
    if m_round:
        return round_base(int(m_round.group(1)))
    if model_id in VERIFIED_BASE_OVERRIDES:
        return VERIFIED_BASE_OVERRIDES[model_id]
    return infer_fallback_base(model_id, model_name)


# ============================================================================
# 3. Pure-PDF Canonical ID Anchors (Zero Legacy Seed Merging)
# ============================================================================

ALL_ROOT_FACTION_IDS = [
    "fc_courtofthesevenheadedserpent",
    "fc_cultoftheblackgrail",
    "fc_hereticlegion",
    "fc_ironsultanate",
    "fc_newantioch",
    "fc_trenchpilgrim",
]

CANONICAL_FACTION_IDS: dict[str, str] = {
    "the court of the seven headed serpent": "fc_courtofthesevenheadedserpent",
    "court of the seven headed serpent": "fc_courtofthesevenheadedserpent",
    "the high cathedra of pride": "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
    "high cathedra of pride": "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
    "the golden seat of greed": "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
    "golden seat of greed": "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
    "the flesh divan of lust": "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
    "flesh divan of lust": "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
    "the black klismos of envy": "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
    "black klismos of envy": "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
    "the hungering throne of gluttony": "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
    "hungering throne of gluttony": "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
    "the iron curule of wrath": "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
    "iron curule of wrath": "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
    "the silk bed of sloth": "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    "silk bed of sloth": "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    "the principality of new antioch": "fc_newantioch",
    "principality of new antioch": "fc_newantioch",
    "expeditionary forces of abyssinia": "fc_newantioch_fv_expeditionaryforcesofabyssinia",
    "papal states intervention force": "fc_newantioch_fv_papalstatesinterventionforce",
    "eire rangers": "fc_newantioch_fv_eirerangers",
    "kingdom of alba assault detachment": "fc_newantioch_fv_kingdomofalbaassaultdetachment",
    "free state of prussia": "fc_newantioch_fv_freestateofprussia",
    "the red brigade": "fc_newantioch_fv_theredbrigade",
    "red brigade": "fc_newantioch_fv_theredbrigade",
    "trench pilgrims": "fc_trenchpilgrim",
    "cavalcade of the tenth plague": "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
    "war pilgrimage of saint methodius": "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
    "the procession of the sacred affliction": "fc_trenchpilgrim_fv_processionofthesacredaffliction",
    "procession of the sacred affliction": "fc_trenchpilgrim_fv_processionofthesacredaffliction",
    "the knights of saint lazarus": "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
    "procession of the blessed flock": "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
    "the sultanate of the iron wall": "fc_ironsultanate",
    "sultanate of the iron wall": "fc_ironsultanate",
    "iron sultanate": "fc_ironsultanate",
    "assassins of alamut": "fc_ironsultanate_fv_assassinsofalamut",
    "defenders of the iron wall": "fc_ironsultanate_fv_defendersoftheironwall",
    "the house of wisdom": "fc_ironsultanate_fv_houseofwisdom",
    "house of wisdom": "fc_ironsultanate_fv_houseofwisdom",
    "heretic legions": "fc_hereticlegion",
    "heretic legion": "fc_hereticlegion",
    "trench ghosts": "fc_hereticlegion_fv_trenchghosts",
    "knights of avarice": "fc_hereticlegion_fv_knightsofavarice",
    "heretic naval raiders": "fc_hereticlegion_fv_hereticnavalraiders",
    "the drowned choir": "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
    "the leviathan shoal": "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
    "the cult of the black grail": "fc_cultoftheblackgrail",
    "cult of the black grail": "fc_cultoftheblackgrail",
    "dirge of the lost hegemon": "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
    "the great hunger": "fc_cultoftheblackgrail_fv_thegreathunger",
    "great hunger": "fc_cultoftheblackgrail_fv_thegreathunger",
}

CANONICAL_EQUIPMENT_IDS: dict[str, str] = {
    "frag grenade": "eq_grenades",
    "frag grenades": "eq_grenades",
    "gas grenade": "eq_gasgrenades",
    "gas grenades": "eq_gasgrenades",
    "incendiary grenade": "eq_incendiarygrenades",
    "incendiary grenades": "eq_incendiarygrenades",
    "molotov cocktail": "eq_molotovcocktail",
    "molotov cocktails": "eq_molotovcocktail",
    "great hammer maul": "eq_greathammer",
    "great sword axe": "eq_greatsword",
    "sword axe": "eq_sword",
    "flail scourge": "eq_flail",
    "medi kit": "eq_medikit",
    "bolt action rifle": "eq_boltactionrifle",
    "automatic pistol": "eq_automaticpistol",
    "machine gun": "eq_machinegun",
    "heavy shotgun": "eq_heavyshotgun",
    "machine armour": "eq_machinearmour",
    "reinforced armour": "eq_reinforcedarmour",
    "standard armour": "eq_standardarmour",
    "combat helmet": "eq_combathelmet",
    "musical instrument": "eq_musicalinstrument",
    "troop flag": "eq_troopflag",
    "mountaineer kit": "eq_mountaineerkit",
    "tank palanquin": "eq_tankpalanquin",
    "koraktor the great tome of hell": "eq_koraktorthegreattomeofhell",
}

CANONICAL_MODEL_IDS: dict[str, str] = {
    "praetor": "md_praetor",
    "sorcerer": "md_sorcerer",
    "hell knight": "md_hellknight",
    "hell knights": "md_hellknight",
    "hunter of the left hand path": "md_hunterofthelefthandpath",
    "wretched": "md_wretched",
    "wretched of the court": "md_wretched",
    "wretched of the legions": "md_wretchedheretic",
    "pit locust": "md_pitlocust",
    "pit locusts": "md_pitlocust",
    "yoke fiend": "md_yokefiend",
    "yoke fiends": "md_yokefiend",
    "desecrated saint": "md_desecratedsaint",
    "desecrated saints": "md_desecratedsaint",
    "lieutenant": "md_lieutenant",
    "sniper priest": "md_sniperpriest",
    "sniper priests": "md_sniperpriest",
    "trench cleric": "md_trenchcleric",
    "yeoman": "md_yeoman",
    "yeomen": "md_yeoman",
    "shock trooper": "md_shocktrooper",
    "shock troopers": "md_shocktrooper",
    "combat engineer": "md_combatengineer",
    "combat engineers": "md_combatengineer",
    "mechanized heavy infantry": "md_mechanisedheavyinfantry",
    "mechanised heavy infantry": "md_mechanisedheavyinfantry",
    "combat medic": "md_combatmedic",
    "hauptmann": "md_hauptmann",
    "feldkaplan": "md_feldkaplan",
    "prussian yeomen": "md_prussianyeomen",
    "stosstruppen": "md_stosstruppen",
    "war prophet": "md_warprophet",
    "castigator": "md_castigator",
    "communicant": "md_communicant",
    "trench pilgrim": "md_trenchpilgrim",
    "trench pilgrims": "md_trenchpilgrim",
    "ecclesiastic prisoner": "md_ecclesiasticprisoner",
    "ecclesiastic prisoners": "md_ecclesiasticprisoner",
    "stigmatic nun": "md_stigmaticnun",
    "stigmatic nuns": "md_stigmaticnun",
    "anchorite shrine": "md_anchoriteshrine",
    "yuzbasi": "md_yuzbasicaptain",
    "jabirean alchemist": "md_jabireanalchemist",
    "sultanate assassin": "md_sultanateassassin",
    "azeb": "md_azeb",
    "azebs": "md_azeb",
    "sultanate sapper": "md_sultanatesapper",
    "sultanate sappers": "md_sultanatesapper",
    "lions of jabir": "md_lionsofjabir",
    "janissaries": "md_janissaries",
    "brazen bull": "md_brazenbull",
    "takwin homunculus": "md_homunculus",
    "heretic priest": "md_hereticpriest",
    "death commando": "md_hereticdeathcommando",
    "heretic death commando": "md_hereticdeathcommando",
    "chorister": "md_hereticchorister",
    "heretic chorister": "md_hereticchorister",
    "heretic trooper": "md_heretictrooper",
    "heretic troopers": "md_heretictrooper",
    "anointed heavy infantry": "md_anointedheavyinfantry",
    "war wolf": "md_warwolfassaultbeast",
    "war wolf assault beast": "md_warwolfassaultbeast",
    "artillery witch": "md_artillerywitch",
    "lord of tumours": "md_lordoftumors",
    "lord of tumors": "md_lordoftumors",
    "plague knight": "md_plagueknight",
    "plague knights": "md_plagueknight",
    "corpse guard": "md_corpseguard",
    "corpse guards": "md_corpseguard",
    "grail thrall": "md_grailthrall",
    "grail thralls": "md_grailthrall",
    "heralds of beelzebub": "md_heraldofbeelzebub",
    "herald of beelzebub": "md_heraldofbeelzebub",
    "grail hounds": "md_houndsoftheblackgrail",
    "hounds of the black grail": "md_houndsoftheblackgrail",
    "amalgam": "md_amalgam",
    "matagot hag": "md_matagothag",
    "ravenous": "md_ravenous",
    "gregori gula": "md_gregorigula",
    "crimson communicant": "md_crimsoncommunicant",
    "trench dogs of the red brigade": "md_trenchdogsoftheredbrigade",
    "sister of saint cosmas": "md_sisterofsaintcosmas",
    "witchburner": "md_witchburner",
    "mendelist ammo monk": "md_mendelistammomonk",
    "communicant anti tank hunter": "md_communicantantitankhunter",
    "combat biologist": "md_combatbiologist",
    "observer": "md_observer",
    "scripture guardian": "md_scriptureguardian",
    "mamluk faris": "md_mamlukfaris",
    "goetic warlock": "md_goeticwarlock",
    "sin eater": "md_sineater",
    "trench companion": "md_trenchcompanion",
}

CANONICAL_UPGRADE_IDS: dict[str, str] = {
    "burning inferno": "up_goetic_burninginferno",
    "charm of acedia": "up_goetic_sloth_charmofacedia",
    "daemonium meridianum": "up_goetic_sloth_daemoniummeridianum",
    "morphean mind": "up_goetic_sloth_morpheanmind",
    "blind rage": "up_goetic_wrath_blindrage",
    "charge of hatred": "up_goetic_wrath_chargeofhatred",
    "proud defiance": "up_goetic_pride_prouddefiance",
    "light of samael": "up_goetic_pride_lightofsamael",
    "too proud to fall": "up_goetic_pride_tooproudtofall",
    "body of gold": "up_goetic_greed_bodyofgold",
    "black heart": "up_goetic_greed_blackheart",
}


# ============================================================================
# 4. PyMuPDF Page & Glyph Extraction Engine
# ============================================================================

def detect_glory_drawing_boxes(page: pymupdf.Page) -> list[tuple[float, float, float, float]]:
    """
    On 750x1334 mobile compendium pages (Prussia, Naval Raiders, Sacred Affliction),
    Glory icons are rendered as ~14-18pt square vector drawings right after a cost digit.
    """
    if page.rect.height < 1000:
        return []
    boxes: list[tuple[float, float, float, float]] = []
    for d in page.get_drawings():
        r = d.get("rect")
        if not r:
            continue
        w = r.x1 - r.x0
        h = r.y1 - r.y0
        if 11.0 <= w <= 22.0 and 11.0 <= h <= 22.0 and abs(w - h) <= 3.5:
            # Deduplicate nested concentric circles of the same Glory icon
            if not any(abs(r.x0 - bx0) < 6 and abs(r.y0 - by0) < 6 for bx0, by0, _, _ in boxes):
                boxes.append((r.x0, r.y0, r.x1, r.y1))
    return boxes


def clean_pdf_text(raw: str, is_red_brigade: bool = False) -> str:
    s = raw
    if is_red_brigade:
        # MyriadPro embedded subset ligature remapping in Red Brigade 1.0.2
        s = s.replace("ﬃ", "ffi").replace("ﬀ", "ff").replace("ﬁ", "fi").replace("ﬂ", "fl")
        s = s.replace("ö", "fi").replace("ø", "fl")
        s = re.sub(r"\b(\d+)\s*[Dd]ucats?\b", rf"\1 {DUCAT_TOKEN}", s)
        s = re.sub(r"\b(\d+)\s*[Gg]lory\b", rf"\1 {GLORY_TOKEN}", s)

    s = s.replace("\U0001f451", f" {DUCAT_TOKEN} ")
    s = s.replace("\u263c", f" {GLORY_TOKEN} ")
    # Fix '6\x07/Flying' inch quote glitch before stripping control chars
    s = re.sub(r"(\d)\s*\x07\s*/\s*(Flying|Infantry)", r'\1"/\2', s, flags=re.IGNORECASE)
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", s)
    s = s.replace("\u2019\u2019", '"').replace("''", '"')
    s = s.replace("\u201c", '"').replace("\u201d", '"')
    s = s.replace("\u2018", "'").replace("\u2019", "'")
    s = s.replace("\u2013", "-").replace("\u2014", "-").replace("\u2212", "-")
    s = s.replace("\xa0", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def extract_page_lines(
    page: pymupdf.Page,
    *,
    is_rulebook: bool = False,
    is_red_brigade: bool = False,
) -> list[dict[str, Any]]:
    """
    Returns clean line dicts:
      { "x0", "y0", "x1", "y1", "size", "font", "bold", "italic", "text" }
    filtering out Rulebook left-nav tabs, bottom page chrome, and footnote superscripts.
    """
    ph = page.rect.height
    pw = page.rect.width
    max_y = ph - (78.0 if ph > 1000 else 42.0)
    superscript_cutoff = 15.0 if ph > 1000 else 7.2
    glory_boxes = detect_glory_drawing_boxes(page)

    raw_lines: list[dict[str, Any]] = []
    for b in page.get_text("dict").get("blocks", []):
        if b.get("type") != 0:
            continue
        for l in b.get("lines", []):
            x0, y0, x1, y1 = l["bbox"]
            if y0 > max_y:
                continue
            if is_rulebook and x1 < 82.0:
                continue

            spans = l.get("spans", [])
            if not spans:
                continue

            # Reconstruct text while omitting footnote superscript digits
            pieces: list[str] = []
            max_sz = 0.0
            first_font = ""
            is_bold = False
            is_italic = False
            for sp in spans:
                txt = sp.get("text", "")
                sz = float(sp.get("size", 10.0))
                font = str(sp.get("font", ""))
                if sz < superscript_cutoff and txt.strip().isdigit():
                    continue
                if not txt.strip():
                    pieces.append(txt)
                    continue
                if not first_font:
                    first_font = font
                if sz > max_sz:
                    max_sz = sz
                fl = font.lower()
                if "bold" in fl or fl.endswith("-bd") or "semibold" in fl or "headline" in fl or "blackletter" in fl:
                    is_bold = True
                if "italic" in fl or fl.endswith("-it"):
                    is_italic = True
                pieces.append(txt)

            joined = "".join(pieces)
            # Check if a vector Glory icon sits immediately right of a cost number on this line
            if glory_boxes and "\U0001f451" not in joined and "\u263c" not in joined:
                for gx0, gy0, gx1, gy1 in glory_boxes:
                    if gy1 >= y0 - 4 and gy0 <= y1 + 4:
                        # Check if icon sits inside or right after this line
                        if x0 - 5 <= gx0 <= x1 + 32:
                            # Inject Glory symbol after the number before pipe or end of line
                            if "|" in joined:
                                joined = re.sub(r"(\|\s*\d+(?:-\d+)?)\s*(\||$)", rf"\1 {GLORY_TOKEN} \2", joined, count=1)
                            elif re.fullmatch(r"\s*\d+(?:-\d+)?\s*", joined):
                                joined = joined.strip() + f" {GLORY_TOKEN}"
                            break

            cleaned = clean_pdf_text(joined, is_red_brigade=is_red_brigade)
            if not cleaned:
                continue
            # Filter standalone decorative asterisks in 750x1334 mobile books
            if cleaned in ("*", "**", "ª", "≠", "PW", "MF"):
                continue
            cleaned = re.sub(r"^(\*\s*)+", "", cleaned).strip()
            if not cleaned:
                continue

            raw_lines.append(
                {
                    "x0": x0,
                    "y0": y0,
                    "x1": x1,
                    "y1": y1,
                    "pw": pw,
                    "ph": ph,
                    "size": max_sz or 10.0,
                    "font": first_font,
                    "bold": is_bold,
                    "italic": is_italic,
                    "text": cleaned,
                }
            )

    return raw_lines


def order_lines_reading_flow(lines: list[dict[str, Any]], is_rulebook: bool = False) -> list[dict[str, Any]]:
    """
    Orders lines in natural reading order:
    - Single-column pages (pw >= 680 or Red Brigade single-column) sort by (y0, x0).
    - Two-column A4 pages split at col_x (~290 on compendium, ~315 on Rulebook),
      keeping full-width major headers as horizontal section dividers.
    """
    if not lines:
        return []
    pw = lines[0]["pw"]
    if pw > 680:
        # Snap y0 into 6pt horizontal rows so left-side titles (y0=90, x0=40) sort before right-side 'Cost: 70' (y0=89, x0=533)
        return sorted(lines, key=lambda r: (round(r["y0"] / 6.0), r["x0"]))

    col_split = 315.0 if is_rulebook else 290.0
    # Check unit headers on this A4 page:
    # - 1 unit header on the page -> single-unit page (stat table spans x=48..380 or x=203..540; never split 'Base' column!)
    # - 2 unit headers at different X columns (e.g. x~48 and x~203) -> split between the two unit blocks!
    unit_hdrs = [
        r for r in lines
        if r["size"] >= 17.0 and "Cost" in r["text"] and UNIT_HEADER_RE.match(r["text"])
    ]
    if len(unit_hdrs) == 1:
        return sorted(lines, key=lambda r: (round(r["y0"] / 2.5), r["x0"]))
    if len(unit_hdrs) >= 2:
        uys = sorted(r["y0"] for r in unit_hdrs)
        # Vertically stacked unit blocks on the same page (e.g. Court pp.14-15, New Antioch p.11, Pilgrims p.11)
        if all(uys[k + 1] - uys[k] >= 80.0 for k in range(len(uys) - 1)):
            return sorted(lines, key=lambda r: (round(r["y0"] / 2.5), r["x0"]))
        uxs = sorted(r["x0"] for r in unit_hdrs)
        if uxs[-1] - uxs[0] > 100.0:
            col_split = (uxs[0] + uxs[-1]) * 0.5 + 20.0

    # Also detect wide single-column pages where non-italic body lines cross the gutter
    wide_body_count = sum(
        1
        for r in lines
        if not r["italic"] and r["size"] <= 13.5 and r["x0"] < col_split - 25 and r["x1"] > col_split + 35
    )
    xs = [r["x0"] for r in lines if r["size"] <= 13.0]
    if wide_body_count >= 3 or (xs and not any(x < 160 for x in xs) and any(185 <= x < 280 for x in xs)):
        return sorted(lines, key=lambda r: (round(r["y0"] / 2.5), r["x0"]))

    # Split by full-width headers (size >= 23 and x0 < col_split)
    dividers = sorted(
        [
            r["y0"]
            for r in lines
            if r["size"] >= 28.0 and r["x0"] < col_split - 20
        ]
    )
    bands: list[tuple[float, float]] = []
    prev_y = -1.0
    for dy in dividers:
        if dy > prev_y + 5:
            bands.append((prev_y, dy - 0.5))
            prev_y = dy - 0.5
    bands.append((prev_y, 99999.0))

    ordered: list[dict[str, Any]] = []
    for b_lo, b_hi in bands:
        band_lines = [r for r in lines if b_lo < r["y0"] <= b_hi]
        if not band_lines:
            continue
        headers = [r for r in band_lines if r["size"] >= 28.0 and r["x0"] < col_split - 20]
        rest = [r for r in band_lines if r not in headers]
        headers.sort(key=lambda r: (round(r["y0"], 1), r["x0"]))
        left = sorted([r for r in rest if r["x0"] < col_split], key=lambda r: (round(r["y0"], 1), r["x0"]))
        right = sorted([r for r in rest if r["x0"] >= col_split], key=lambda r: (round(r["y0"], 1), r["x0"]))
        ordered.extend(headers)
        ordered.extend(left)
        ordered.extend(right)
    return ordered


# ============================================================================
# 5. Structured Parsers: Keywords, Battlekit Cards, Armoury Tables, Units
# ============================================================================

ARMOURY_CATEGORY_MAP = {
    "ranged weapon": "ranged",
    "ranged weapons": "ranged",
    "melee weapon": "melee",
    "melee weapons": "melee",
    "grenade": "grenade",
    "grenades": "grenade",
    "shield": "shield",
    "shields": "shield",
    "armour": "armour",
    "equipment": "equipment",
    "campaign glory item": "glory",
    "campaign glory items": "glory",
}


def parse_cost_token(text: str) -> tuple[int | None, str | None, str | None]:
    """
    Extracts (cost_int, currency, cost_range) from strings like:
      '40 <DUCATS>', '4 <GLORY>', '1-3 <GLORY>', '85 or 95 <DUCATS>', '4 <GLORY>/ 30 <DUCATS>*'
    """
    m_range = re.search(rf"(\d+\s*-\s*\d+)\s*{re.escape(GLORY_TOKEN)}", text)
    if m_range:
        rng = re.sub(r"\s+", "", m_range.group(1))
        first = int(rng.split("-")[0])
        return first, "glory", rng

    m_range_d = re.search(rf"(\d+\s*-\s*\d+)\s*{re.escape(DUCAT_TOKEN)}", text)
    if m_range_d:
        rng = re.sub(r"\s+", "", m_range_d.group(1))
        first = int(rng.split("-")[0])
        return first, "ducats", rng

    m = re.search(rf"(\d+)\s*({re.escape(DUCAT_TOKEN)}|{re.escape(GLORY_TOKEN)})", text)
    if m:
        val = int(m.group(1))
        curr = "ducats" if m.group(2) == DUCAT_TOKEN else "glory"
        return val, curr, None
    return None, None, None


def strip_currency_tokens(text: str) -> str:
    s = text.replace(DUCAT_TOKEN, "Ducats").replace(GLORY_TOKEN, "Glory")
    return re.sub(r"\s+", " ", s).strip()


def parse_limit_from_stipulations(stips: list[str]) -> int | None:
    for st in stips:
        m = re.search(r"\bLimit\s*:?\s*(\d+)\b", st, re.IGNORECASE)
        if m:
            return int(m.group(1))
    return None


def split_stipulations(raw: str) -> list[str]:
    cleaned = strip_currency_tokens(raw).strip(" ,;|*•+")
    if not cleaned or cleaned == "-":
        return []
    parts = [p.strip() for p in cleaned.split(",") if p.strip()]
    return parts


def parse_keywords_csv(raw: str) -> list[str]:
    s = strip_currency_tokens(raw).strip()
    if not s or s in ("-", "–", "None", "N/A"):
        return []
    # Split on commas not inside parentheses
    out: list[str] = []
    for part in s.split(","):
        p = part.strip().strip(".")
        if not p or p == "-":
            continue
        # Normalize +/- signs
        p = re.sub(r"^-\s*(\d)", r"-\1", p)
        p = re.sub(r"^\+\s*(\d)", r"+\1", p)
        p = re.sub(r"\s+", " ", p).upper()
        if p and p not in out:
            out.append(p)
    return out


def parse_weapon_type_and_range(
    raw_type: str,
    raw_range: str,
    default_cat: str = "equipment",
) -> tuple[str, int | None, str | None, int | str | None, bool, str]:
    """
    Returns (type_label, hands, range_str, range_inches, melee_capable, category)
    """
    t = raw_type.strip()
    r = raw_range.strip()
    if t.startswith("Equipment -"):
        t = "Equipment"
        r = "-"

    hands: int | None = None
    m_h = re.match(r"(\d+)\s*-\s*Handed", t, re.IGNORECASE)
    if m_h:
        hands = int(m_h.group(1))
        t = f"{hands}-Handed"

    r_norm: str | None = None if r in ("-", "–", "", "None", "N/A") else r
    melee_capable = False
    range_inches: int | str | None = None

    if r_norm:
        rl = r_norm.lower()
        if "melee" in rl:
            melee_capable = True
        nums = [int(n) for n in re.findall(r"\d+", r_norm)]
        if nums:
            range_inches = max(nums)
            # Normalize e.g. '12"/Melee'
            if melee_capable:
                r_norm = f'{range_inches}"/Melee'
            else:
                r_norm = f'{range_inches}"'
        elif melee_capable:
            range_inches = "melee"
            r_norm = "Melee"

    tl = t.lower()
    if "grenade" in tl:
        cat = "grenade"
    elif "shield" in tl:
        cat = "shield"
    elif "armour" in tl or "armor" in tl:
        cat = "armour"
    elif "equipment" in tl or "special" in tl:
        cat = "equipment"
    elif hands is not None:
        if isinstance(range_inches, int):
            cat = "ranged"
        elif melee_capable:
            cat = "melee"
        else:
            cat = default_cat
    else:
        cat = default_cat

    return t or "Equipment", hands, r_norm, range_inches, melee_capable, cat


# ============================================================================
# 6. Catalog Mutation Registry (Enforces v1.0.2 Quarantine & ID Anchoring)
# ============================================================================

class CatalogBuilder:
    def __init__(self, ruleset_id: str) -> None:
        self.ruleset_id = ruleset_id
        self.factions: dict[str, Any] = {}
        self.models: dict[str, Any] = {}
        self.equipment: dict[str, Any] = {}
        self.abilities: dict[str, Any] = {}
        self.upgrades: dict[str, Any] = {}
        self.advancements: dict[str, Any] = {}
        self.injuries: dict[str, Any] = {}
        self.keywords: dict[str, Any] = {}

        # Per-PDF extraction counters for Step 5 summary
        self.pdf_stats: list[dict[str, Any]] = []

        self.faction_by_name: dict[str, str] = {}
        self.faction_aliases: dict[str, str] = dict(CANONICAL_FACTION_IDS)
        self.equip_by_name: dict[str, str] = dict(CANONICAL_EQUIPMENT_IDS)
        self.model_by_name: dict[str, str] = dict(CANONICAL_MODEL_IDS)
        self.ability_by_name: dict[str, str] = {}
        self.upgrade_by_name: dict[str, str] = dict(CANONICAL_UPGRADE_IDS)
        self.keyword_by_name: dict[str, str] = {}
        self.advancement_by_name: dict[str, str] = {}
        self.injury_by_name: dict[str, str] = {}

    def resolve_faction_id(self, name: str, parent_id: str | None = None) -> str:
        nk = norm_key(name)
        if nk in self.faction_aliases:
            return self.faction_aliases[nk]
        if nk in self.faction_by_name:
            return self.faction_by_name[nk]
        # Strip leading 'the '
        nk_nothe = re.sub(r"^the\s+", "", nk)
        if nk_nothe in self.faction_aliases:
            return self.faction_aliases[nk_nothe]
        if nk_nothe in self.faction_by_name:
            return self.faction_by_name[nk_nothe]
        slug = slugify(name)
        fid = f"{parent_id}_fv_{slug}" if parent_id else f"fc_{slug}"
        self.faction_by_name[nk] = fid
        return fid

    def upsert_faction(
        self,
        name: str,
        *,
        parent_id: str | None,
        rules_version: str,
        source_pdf: str,
    ) -> str:
        fid = self.resolve_faction_id(name, parent_id)
        entry = self.factions.get(fid, {"id": fid, "name": name})
        entry["name"] = name
        if parent_id and parent_id != fid:
            entry["parentId"] = parent_id
            entry["extends"] = parent_id
        entry["rulesVersion"] = rules_version
        entry["sourcePdf"] = source_pdf
        self.factions[fid] = entry
        self.faction_by_name[norm_key(name)] = fid
        return fid

    def resolve_equipment_id(self, name: str) -> str:
        clean_name = re.sub(r"^[•+*]+\s*", "", name).strip()
        nk = norm_key(clean_name)
        if nk in CANONICAL_EQUIPMENT_IDS:
            eid = CANONICAL_EQUIPMENT_IDS[nk]
            self.equip_by_name[nk] = eid
            return eid
        if nk in self.equip_by_name:
            return self.equip_by_name[nk]
        if nk.endswith("s") and nk[:-1] in self.equip_by_name:
            return self.equip_by_name[nk[:-1]]
        if (nk + "s") in self.equip_by_name:
            return self.equip_by_name[nk + "s"]
        eid = f"eq_{slugify(clean_name)}"
        self.equip_by_name[nk] = eid
        return eid

    def upsert_equipment(
        self,
        name: str,
        *,
        rules_version: str,
        source_pdf: str,
        type_label: str | None = None,
        hands: int | None = None,
        range_str: str | None = None,
        range_inches: int | str | None = None,
        melee_capable: bool | None = None,
        category: str | None = None,
        keywords: list[str] | None = None,
        special_rules: list[str] | None = None,
        stipulations: list[str] | None = None,
        cost: int | None = None,
        currency: str | None = None,
        limit: int | None = None,
        only_fill_cost_if_unset: bool = False,
    ) -> str | None:
        clean_name = re.sub(r"^[•+*]+\s*", "", name).strip()
        if not clean_name:
            return None
        eid = self.resolve_equipment_id(clean_name)
        existing = self.equipment.get(eid)

        # VERSION QUARANTINE: v1.0.2 NEVER overwrites a shared v1.1 item!
        if rules_version != "1.1" and existing is not None:
            if existing.get("rulesVersion") == "1.1" or eid in self._baseline_shared_eids(rules_version):
                return eid

        if existing is None:
            existing = {
                "id": eid,
                "name": clean_name,
                "category": category or "equipment",
                "rangeInches": range_inches,
                "meleeCapable": bool(melee_capable),
                "modifiers": [],
                "rulesText": "",
            }

        if not only_fill_cost_if_unset:
            existing["name"] = clean_name
            if category:
                existing["category"] = category
            if type_label:
                existing["equipType"] = type_label
                existing["type"] = type_label
            if hands is not None:
                existing["hands"] = hands
            if range_str is not None or range_inches is not None:
                existing["range"] = range_str
                existing["rangeInches"] = range_inches
            if melee_capable is not None:
                existing["meleeCapable"] = melee_capable
            if keywords is not None:
                existing["keywords"] = keywords
                mods: list[str] = []
                if existing.get("type") and existing["type"] not in ("Equipment", "Special"):
                    mods.append(existing["type"])
                for kw in keywords:
                    if kw != "HELD" and kw not in mods:
                        mods.append(kw)
                existing["modifiers"] = mods
            if special_rules is not None:
                existing["specialRules"] = special_rules
                if special_rules:
                    existing["rulesText"] = " ".join(special_rules)
            existing["rulesVersion"] = rules_version
            existing["sourcePdf"] = source_pdf

        if cost is not None and (not only_fill_cost_if_unset or existing.get("cost") is None):
            existing["cost"] = cost
            existing["currency"] = currency
        if limit is not None and (not only_fill_cost_if_unset or existing.get("limit") is None):
            existing["limit"] = limit
        if stipulations and (not only_fill_cost_if_unset or not existing.get("stipulations")):
            existing["stipulations"] = stipulations
            if limit is None:
                lim = parse_limit_from_stipulations(stipulations)
                if lim is not None:
                    existing["limit"] = lim

        if eid in VERIFIED_EQUIPMENT_AURAS and "aura" not in existing:
            existing["aura"] = VERIFIED_EQUIPMENT_AURAS[eid]

        self.equipment[eid] = existing
        return eid

    def _baseline_shared_eids(self, rules_version: str) -> set[str]:
        # Items already upgraded by Pass 1-3 have rulesVersion == "1.1".
        return {eid for eid, e in self.equipment.items() if e.get("rulesVersion") == "1.1"}

    def upsert_keyword(self, name: str, rules_text: str, *, rules_version: str, source_pdf: str) -> str:
        clean_name = re.sub(r"\s*\((?:Tag|Effect)\)\s*$", "", name, flags=re.IGNORECASE).strip().upper()
        nk = norm_key(clean_name)
        kid = self.keyword_by_name.get(nk) or f"kw_{slugify(clean_name)}"
        existing = self.keywords.get(kid)
        if rules_version != "1.1" and existing and existing.get("rulesVersion") == "1.1":
            return kid
        self.keywords[kid] = {
            "id": kid,
            "name": clean_name,
            "rulesText": rules_text.strip(),
            "rulesVersion": rules_version,
            "sourcePdf": source_pdf,
        }
        self.keyword_by_name[nk] = kid
        return kid

    def upsert_ability(self, name: str, rules_text: str, *, rules_version: str, source_pdf: str) -> str:
        clean_name = name.strip(" :•+*")
        nk = norm_key(clean_name)
        aid = self.ability_by_name.get(nk) or f"ab_{slugify(clean_name)}"
        existing = self.abilities.get(aid)
        if rules_version != "1.1" and existing and existing.get("rulesVersion") == "1.1":
            return aid
        entry: dict[str, Any] = {
            "id": aid,
            "name": clean_name,
            "rulesText": rules_text.strip(),
            "rulesVersion": rules_version,
            "sourcePdf": source_pdf,
        }
        aura = VERIFIED_ABILITY_AURAS.get(aid) or (existing.get("aura") if existing else None)
        if aura:
            entry["aura"] = aura
        self.abilities[aid] = entry
        self.ability_by_name[nk] = aid
        return aid

    def upsert_power_or_upgrade(
        self,
        name: str,
        rules_text: str,
        *,
        power_kind: str,
        cost: int | None,
        currency: str | None,
        sin_cost: str | None,
        stipulations: list[str],
        sin_scaling: dict[str, Any] | None = None,
        faction_id: str | None = None,
        rules_version: str,
        source_pdf: str,
    ) -> str:
        clean_name = name.strip(" :•+*")
        nk = norm_key(clean_name)
        uid = self.upgrade_by_name.get(nk) or f"up_{slugify(clean_name)}"
        existing = self.upgrades.get(uid)
        if rules_version != "1.1" and existing and existing.get("rulesVersion") == "1.1":
            return uid
        eff_fid = faction_id or (existing.get("factionId") if existing else None)
        entry: dict[str, Any] = {
            "id": uid,
            "name": clean_name,
            "rulesText": rules_text.strip(),
            "powerKind": power_kind,
            "cost": cost,
            "currency": currency,
            "sinCost": sin_cost,
            "stipulations": stipulations,
            "rulesVersion": rules_version,
            "sourcePdf": source_pdf,
        }
        if eff_fid:
            entry["factionId"] = eff_fid
        if sin_scaling:
            entry["sinScaling"] = sin_scaling
        aura = VERIFIED_UPGRADE_AURAS.get(uid) or (existing.get("aura") if existing else None)
        if aura:
            entry["aura"] = aura
        self.upgrades[uid] = entry
        self.upgrade_by_name[nk] = uid
        return uid

    def upsert_advancement(self, name: str, rules_text: str, *, rules_version: str, source_pdf: str) -> str:
        clean_name = name.strip(" :•+*")
        nk = norm_key(clean_name)
        sid = self.advancement_by_name.get(nk) or f"sk_{slugify(clean_name)}"
        existing = self.advancements.get(sid)
        if rules_version != "1.1" and existing and existing.get("rulesVersion") == "1.1":
            return sid
        self.advancements[sid] = {
            "id": sid,
            "name": clean_name,
            "rulesText": rules_text.strip(),
            "rulesVersion": rules_version,
            "sourcePdf": source_pdf,
        }
        self.advancement_by_name[nk] = sid
        return sid

    def upsert_injury(self, name: str, rules_text: str, *, rules_version: str, source_pdf: str) -> str:
        clean_name = name.strip(" :•+*")
        nk = norm_key(clean_name)
        iid = self.injury_by_name.get(nk) or f"in_{slugify(clean_name)}"
        existing = self.injuries.get(iid)
        if rules_version != "1.1" and existing and existing.get("rulesVersion") == "1.1":
            return iid
        self.injuries[iid] = {
            "id": iid,
            "name": clean_name,
            "rulesText": rules_text.strip(),
            "rulesVersion": rules_version,
            "sourcePdf": source_pdf,
        }
        self.injury_by_name[nk] = iid
        return iid

    def upsert_model(
        self,
        name: str,
        *,
        faction_id: str | None,
        limit_str: str | None,
        cost: int | None,
        currency: str | None,
        move: int,
        move_type: str,
        ranged_dice: int | None,
        melee_dice: int | None,
        armour: int,
        base: dict[str, Any],
        keywords: list[str],
        ability_ids: list[str],
        innate_equipment: list[str],
        innate_powers: list[str],
        goetic_slots: int | None,
        rules_version: str,
        source_pdf: str,
        is_mercenary: bool = False,
        available_to_factions: list[str] | None = None,
        replaces_unit_id: str | None = None,
    ) -> str:
        clean_name = name.strip(" :•+*")
        nk = norm_key(clean_name)
        base_mid = self.model_by_name.get(nk) or f"md_{slugify(clean_name)}"
        if nk in ("wretched", "wretched of the legions") and faction_id and faction_id.startswith("fc_hereticlegion"):
            base_mid = "md_wretchedheretic"

        mid = base_mid
        existing = self.models.get(mid)

        # NEVER let a variant/subfaction compendium steal `factionId` from an existing root-faction unit!
        if (
            existing is not None
            and faction_id is not None
            and existing.get("factionId") is not None
            and existing.get("factionId") != faction_id
        ):
            parent_base_id = base_mid
            v_suffix = slugify(faction_id.split("_fv_")[-1])
            mid = f"{base_mid}_{v_suffix}"
            if replaces_unit_id is None:
                replaces_unit_id = parent_base_id
            existing = self.models.get(mid)

        # VERSION QUARANTINE: v1.0.2 NEVER overwrites a v1.1 unit profile!
        if rules_version != "1.1" and existing and existing.get("rulesVersion") == "1.1":
            return mid

        fly = move_type == "flying" or "FLYING" in keywords or mid in VERIFIED_FLY_OVERRIDES or base_mid in VERIFIED_FLY_OVERRIDES
        kw_final = list(dict.fromkeys(keywords))
        if fly and "FLYING" not in kw_final:
            kw_final.append("FLYING")

        resolved_base = VERIFIED_BASE_OVERRIDES.get(mid) or VERIFIED_BASE_OVERRIDES.get(base_mid) or base
        silhouette = VERIFIED_SILHOUETTE_INCHES.get(mid) or VERIFIED_SILHOUETTE_INCHES.get(base_mid)

        entry: dict[str, Any] = {
            "id": mid,
            "name": clean_name,
            "base": resolved_base,
            "defaultMove": move,
            "movement": move,
            "movementType": "flying" if fly else "infantry",
            "rangedDice": ranged_dice,
            "meleeDice": melee_dice,
            "armour": armour,
            "cost": cost,
            "currency": currency,
            "limit": limit_str,
            "keywords": kw_final,
            "rulesVersion": rules_version,
            "sourcePdf": source_pdf,
        }
        if is_mercenary or (faction_id is None and "MERCENARY" in kw_final):
            entry["isMercenary"] = True
            if available_to_factions is not None:
                entry["availableToFactionIds"] = list(dict.fromkeys(available_to_factions))
        elif faction_id:
            entry["factionId"] = faction_id

        if replaces_unit_id and replaces_unit_id != mid:
            entry["replacesUnitId"] = replaces_unit_id
        if silhouette is not None:
            entry["silhouetteHeight"] = silhouette
        if fly:
            entry["fly"] = True
        if ability_ids:
            entry["abilityIds"] = list(dict.fromkeys(ability_ids))
        if innate_equipment:
            entry["innateEquipment"] = list(dict.fromkeys(innate_equipment))
        if innate_powers:
            entry["innatePowers"] = list(dict.fromkeys(innate_powers))
        if goetic_slots is not None:
            entry["goeticSlots"] = goetic_slots

        self.models[mid] = entry
        if mid == base_mid:
            self.model_by_name[nk] = mid
        return mid


# ============================================================================
# 7. Pass 1 Parser: Trench-Crusade-Digital-Rulebook.pdf (v1.1 Core)
# ============================================================================

def parse_battlekit_cards_from_lines(
    builder: CatalogBuilder,
    lines: list[dict[str, Any]],
    *,
    rules_version: str,
    source_pdf: str,
    default_category: str = "equipment",
) -> int:
    """
    Scans ordered lines for Battlekit profile blocks:
      Header:  '<Name>'  or  '<Name> | <Cost> | <Stipulations>'
      ...optional italic lore...
      Table header: 'Type' ... 'Range' ... 'Keyword(s)'
      Table values: '<Type>' '<Range>' '<Keywords...>'
      ...special rule paragraphs...
    Returns count of extracted/updated equipment cards.
    """
    count = 0
    n = len(lines)
    if n == 0:
        return 0
    is_tall_mobile = lines[0]["ph"] > 1000
    major_hdr_sz = 38.0 if is_tall_mobile else 18.0
    card_hdr_sz = 36.0 if is_tall_mobile else 16.0
    wrap_y_tol = 72.0 if is_tall_mobile else 36.0
    box_y_gap = 72.0 if is_tall_mobile else 38.0
    col_jump_x = 500.0 if is_tall_mobile else 220.0
    i = 0
    while i < n:
        txt = lines[i]["text"]
        # Detect 'Type' table header (either standalone 'Type' or 'Type Range Keywords' or 'Type Armour')
        is_type_hdr = False
        hdr_span = 0
        if re.fullmatch(r"Type(?:\s+Armour)?", txt, re.IGNORECASE):
            # Look ahead 1-3 lines for Range and Keyword(s)
            look = " ".join(lines[j]["text"] for j in range(i, min(n, i + 4)))
            if re.search(r"\bRange\b", look, re.IGNORECASE) and re.search(r"\bKeywords?\b", look, re.IGNORECASE):
                is_type_hdr = True
                # Advance past 'Keywords' header line
                for j in range(i, min(n, i + 4)):
                    if re.search(r"\bKeywords?\b", lines[j]["text"], re.IGNORECASE):
                        hdr_span = j - i + 1
                        break
        elif re.match(r"^Type\s+Range\s+Keywords?\b", txt, re.IGNORECASE):
            is_type_hdr = True
            hdr_span = 1

        if not is_type_hdr:
            i += 1
            continue

        # Walk backwards from `i - 1` skipping italic lore lines to find the bold item title!
        title_idx = i - 1
        while title_idx >= 0:
            cand = lines[title_idx]
            if cand["size"] >= major_hdr_sz:
                title_idx = -1
                break
            if cand["bold"] and not cand["italic"]:
                # Check if previous line is ALSO bold continuation (e.g. wrapped stipulation header)
                while (
                    title_idx > 0
                    and lines[title_idx - 1]["bold"]
                    and not lines[title_idx - 1]["italic"]
                    and lines[title_idx - 1]["size"] < major_hdr_sz
                    and abs(lines[title_idx]["y0"] - lines[title_idx - 1]["y0"]) < wrap_y_tol
                    and not re.search(r"\bKeywords?\b", lines[title_idx - 1]["text"])
                ):
                    title_idx -= 1
                break
            title_idx -= 1

        if title_idx < 0:
            i += max(1, hdr_span)
            continue

        # Collect multi-line bold header
        title_parts = [lines[title_idx]["text"]]
        k_t = title_idx + 1
        while k_t < i and lines[k_t]["bold"] and not lines[k_t]["italic"]:
            title_parts.append(lines[k_t]["text"])
            k_t += 1
        full_header = " ".join(title_parts)

        # Parse 'Name | Cost | Stipulations' or plain 'Name'
        segs = [s.strip() for s in full_header.split("|") if s.strip()]
        if not segs:
            i += max(1, hdr_span)
            continue
        item_name = segs[0]
        if ". " in item_name and not item_name.upper().startswith("M.U.R.A.D"):
            tail_cand = item_name.rsplit(". ", 1)[-1].strip()
            if tail_cand and tail_cand[0].isupper():
                item_name = tail_cand
        # Skip if header is actually a Goetic Spell ('Spell (Cost ...)')
        if any(re.search(r"\bSpell\s*\(Cost", s, re.IGNORECASE) for s in segs[1:]):
            i += max(1, hdr_span)
            continue

        item_cost: int | None = None
        item_curr: str | None = None
        item_stips: list[str] = []
        for s in segs[1:]:
            c_val, c_curr, _ = parse_cost_token(s)
            if c_val is not None and item_cost is None:
                item_cost = c_val
                item_curr = c_curr
            else:
                item_stips.extend(split_stipulations(s))

        # Parse Type / Range / Keywords values starting at `val_idx = i + hdr_span`
        val_idx = i + hdr_span
        if val_idx >= n:
            break

        hdr_lines = sorted(lines[i:val_idx], key=lambda r: r["x0"])
        raw_type = "Equipment"
        raw_range = "-"
        raw_kw = "-"
        j = val_idx

        if hdr_span == 1 and re.match(r"^Type\s+Range\s+Keywords?\b", lines[i]["text"], re.IGNORECASE):
            # Single-line merged row (e.g. Red Brigade 1.0.2: '1-Handed Melee BLOCK, HELD')
            one = lines[val_idx]["text"]
            j = val_idx + 1
            # Skip duplicate single-letter drop-cap span if present (e.g. 'E' before 'Equipment - SKIRMISHER')
            if len(one) == 1 and j < n and lines[j]["text"].startswith(one):
                one = lines[j]["text"]
                j += 1
            m_one = re.match(
                r"^(\d+-Handed|Grenade|Shield|Armour|Equipment|Special)\s+(Melee|\d+\"(?:/Melee)?|-)\s*(.*)$",
                one,
                re.IGNORECASE,
            )
            if m_one:
                raw_type, raw_range, raw_kw = m_one.group(1), m_one.group(2), m_one.group(3) or "-"
            else:
                raw_type = one
        else:
            # True 3-column table box: bucket cells by X coordinate!
            # Note: in Rulebook v1.1, multi-line Keywords are top-aligned while Type & Range are
            # vertically centered (so Keywords line 1 has smaller y0 than Type & Range!).
            type_x = hdr_lines[0]["x0"]
            range_x = hdr_lines[1]["x0"] if len(hdr_lines) >= 2 else type_x + 50.0
            kw_x = hdr_lines[2]["x0"] if len(hdr_lines) >= 3 else range_x + 48.0
            split_tr = (type_x + range_x) * 0.5
            split_rk = (range_x + kw_x) * 0.5
            hdr_y = max(r["y0"] for r in hdr_lines)

            type_cells: list[dict[str, Any]] = []
            range_cells: list[dict[str, Any]] = []
            kw_cells: list[dict[str, Any]] = []
            last_table_y = hdr_y

            while j < n:
                lj = lines[j]
                lt = lj["text"]
                if lj["bold"] or lj["size"] >= card_hdr_sz:
                    break
                # Different column on 2-col page (e.g. jumped from left col x~40 to right col x~303)
                if abs(lj["x0"] - type_x) > col_jump_x:
                    break
                if lj["y0"] - last_table_y > box_y_gap:
                    break
                # Special rule paragraphs contain ':' or full sentences starting near left margin
                if ":" in lt or (lj["x0"] < split_tr and type_cells):
                    break

                if lj["x0"] < split_tr:
                    # Handle merged Type + Range span (e.g. 'Equipment -', '2-Handed 12"', '1-Handed Melee')
                    m_tr = re.match(
                        r"^(\d+\s*-\s*Handed|Grenade|Shield|Armour|Equipment|Special)\s+(Melee|\d+\s*(?:\"|”|’’|'')?(?:/Melee)?|-|–)$",
                        lt.strip(),
                        re.IGNORECASE,
                    )
                    if m_tr:
                        type_cells.append({**lj, "text": m_tr.group(1)})
                        range_cells.append({**lj, "text": m_tr.group(2)})
                    elif lt.lower().startswith("equipment") and lt.rstrip().endswith("-"):
                        type_cells.append({**lj, "text": "Equipment"})
                        range_cells.append({**lj, "text": "-"})
                    else:
                        type_cells.append(lj)
                elif lj["x0"] < split_rk:
                    m_rk = re.match(
                        r"^(Melee|\d+\s*(?:\"|”|’’|'')?(?:\s*/\s*Melee)?|-|–)\s+(.+)$",
                        lt.strip(),
                        re.IGNORECASE,
                    )
                    if m_rk:
                        range_cells.append({**lj, "text": m_rk.group(1)})
                        kw_cells.append({**lj, "text": m_rk.group(2)})
                    else:
                        range_cells.append(lj)
                else:
                    kw_cells.append(lj)
                if lj["y0"] > last_table_y:
                    last_table_y = lj["y0"]
                j += 1

            type_cells.sort(key=lambda r: r["y0"])
            range_cells.sort(key=lambda r: r["y0"])
            kw_cells.sort(key=lambda r: r["y0"])
            if type_cells:
                raw_type = " ".join(r["text"] for r in type_cells)
            if range_cells:
                raw_range = " ".join(r["text"] for r in range_cells)
            if kw_cells:
                raw_kw = " ".join(r["text"] for r in kw_cells)

        # Fix hyphenated/space-joined wrapped keywords
        raw_kw = re.sub(r"-\s+", "-", raw_kw)
        kw_list = parse_keywords_csv(raw_kw)

        # Collect special rules lines until the next bold item header or section header
        spec_lines: list[str] = []
        while j < n:
            lj = lines[j]
            lt = lj["text"]
            if lj["size"] >= major_hdr_sz:
                break
            # Next item card header check: bold non-italic line followed within 12 lines by 'Type'
            if lj["bold"] and not lj["italic"]:
                ahead = " ".join(lines[m]["text"] for m in range(j + 1, min(n, j + 14)))
                if (
                    "|" in lt
                    or re.search(r"\bType\b.*\bRange\b", ahead, re.IGNORECASE)
                    or lt.upper() in ("ANY WARBAND", "GOETIC POWERS", "GOETIC POWERS LIST")
                ):
                    break
            # Stop if an Armoury section category starts
            if lj["bold"] and lt.lower() in ARMOURY_CATEGORY_MAP:
                break
            if not lj["italic"]:
                spec_lines.append(strip_currency_tokens(lt))
            j += 1

        # Group special rules into clean sentences/paragraphs
        special_rules: list[str] = []
        if spec_lines:
            joined_spec = re.sub(r"\s+", " ", " ".join(spec_lines)).strip()
            if joined_spec:
                special_rules.append(joined_spec)

        t_lbl, hands, rng_str, rng_in, melee_cap, cat = parse_weapon_type_and_range(
            raw_type, raw_range, default_category
        )
        builder.upsert_equipment(
            item_name,
            rules_version=rules_version,
            source_pdf=source_pdf,
            type_label=t_lbl,
            hands=hands,
            range_str=rng_str,
            range_inches=rng_in,
            melee_capable=melee_cap,
            category=cat,
            keywords=kw_list,
            special_rules=special_rules,
            stipulations=item_stips if item_stips else None,
            cost=item_cost,
            currency=item_curr,
        )
        count += 1
        i = j

    return count


def ingest_pass1_rulebook(builder: CatalogBuilder, pdf_path: Path) -> None:
    doc = pymupdf.open(pdf_path)
    fname = pdf_path.name
    kw_count = 0
    eq_count = 0

    # 1. Keywords Glossary (pp. 24-27 -> 0-indexed 23..26)
    kw_lines: list[dict[str, Any]] = []
    for pno in range(23, min(27, len(doc))):
        kw_lines.extend(order_lines_reading_flow(extract_page_lines(doc[pno], is_rulebook=True), is_rulebook=True))

    cur_kw_name: str | None = None
    cur_kw_body: list[str] = []
    kw_header_re = re.compile(r"^([A-Z0-9+/\"'\- ()]+?)\s*\((Tag|Effect)\)\s*:\s*(.*)$")
    for ln in kw_lines:
        t = strip_currency_tokens(ln["text"])
        if t in ("KEYWORDS GLOSSARY", "KEYWORD BENEFITS", "KEYWORD GLOSSARY") or t.startswith("Tags:") or t.startswith("Effect:"):
            continue
        m = kw_header_re.match(t)
        if m:
            if cur_kw_name and cur_kw_body:
                builder.upsert_keyword(cur_kw_name, " ".join(cur_kw_body), rules_version="1.1", source_pdf=fname)
                kw_count += 1
            cur_kw_name = m.group(1).strip()
            cur_kw_body = [m.group(3).strip()] if m.group(3).strip() else []
        elif cur_kw_name:
            cur_kw_body.append(t)
    if cur_kw_name and cur_kw_body:
        builder.upsert_keyword(cur_kw_name, " ".join(cur_kw_body), rules_version="1.1", source_pdf=fname)
        kw_count += 1

    # 2. Standard Battlekit Profiles (pp. 33-41 -> 0-indexed 32..40)
    bk_lines: list[dict[str, Any]] = []
    for pno in range(32, min(41, len(doc))):
        bk_lines.extend(order_lines_reading_flow(extract_page_lines(doc[pno], is_rulebook=True), is_rulebook=True))
    eq_count += parse_battlekit_cards_from_lines(
        builder, bk_lines, rules_version="1.1", source_pdf=fname
    )

    # 3. Glory Item Cartulary Profiles (pp. 67-75 -> 0-indexed 66..74)
    gl_card_lines: list[dict[str, Any]] = []
    for pno in range(66, min(75, len(doc))):
        gl_card_lines.extend(order_lines_reading_flow(extract_page_lines(doc[pno], is_rulebook=True), is_rulebook=True))
    eq_count += parse_battlekit_cards_from_lines(
        builder, gl_card_lines, rules_version="1.1", source_pdf=fname
    )

    # 4. Campaign Glory Item Tables (pp. 65-66 -> 0-indexed 64..65) for Glory costs & stipulations
    for pno in (64, 65):
        if pno >= len(doc):
            continue
        page_lines = extract_page_lines(doc[pno], is_rulebook=True)
        # Group table rows by y0 (tolerance 4pt) where x0 >= 95 and y0 >= 230 (p.65) or all y (p.66)
        rows_by_y: list[list[dict[str, Any]]] = []
        for ln in sorted(page_lines, key=lambda r: (r["y0"], r["x0"])):
            if ln["text"].endswith("Glory Items") or ln["size"] >= 18.0:
                continue
            if re.match(r"^\d+\.\s", ln["text"]):
                continue
            if rows_by_y and abs(ln["y0"] - rows_by_y[-1][0]["y0"]) <= 4.5:
                rows_by_y[-1].append(ln)
            else:
                rows_by_y.append([ln])

        i_r = 0
        while i_r < len(rows_by_y):
            row = sorted(rows_by_y[i_r], key=lambda r: r["x0"])
            row_str = " ".join(c["text"] for c in row)
            cost_val, cost_curr, _ = parse_cost_token(row_str)
            if cost_val is not None and cost_curr == "glory" and row[0]["x0"] < 140:
                name_parts = [c["text"] for c in row if c["x0"] < 210]
                stip_parts = [c["text"] for c in row if 210 <= c["x0"] < 500]
                # Check if next row is a wrapped continuation without its own cost (e.g. 'Great Tome of Hell')
                if i_r + 1 < len(rows_by_y):
                    nxt = sorted(rows_by_y[i_r + 1], key=lambda r: r["x0"])
                    nxt_str = " ".join(c["text"] for c in nxt)
                    if parse_cost_token(nxt_str)[0] is None and all(c["x0"] < 500 for c in nxt):
                        name_parts.extend(c["text"] for c in nxt if c["x0"] < 210)
                        stip_parts.extend(c["text"] for c in nxt if 210 <= c["x0"] < 500)
                        i_r += 1
                g_name = " ".join(name_parts).strip()
                g_stips = split_stipulations(" ".join(stip_parts))
                if g_name:
                    builder.upsert_equipment(
                        g_name,
                        rules_version="1.1",
                        source_pdf=fname,
                        cost=cost_val,
                        currency="glory",
                        stipulations=g_stips,
                        only_fill_cost_if_unset=True,
                    )
            i_r += 1

    # 5. Campaign Trauma Injuries (p. 54 -> 0-indexed 53) & Patron/Advancement Skills (pp. 45-50, 56-57, 59)
    if 53 < len(doc):
        tr_lines = order_lines_reading_flow(extract_page_lines(doc[53], is_rulebook=True), is_rulebook=True)
        tr_text = "\n".join(strip_currency_tokens(r["text"]) for r in tr_lines)
        for m_inj in re.finditer(
            r"(?:^|\n)(?:1[1-6]|2[1-6]|3[1-6]|4[1-6]|5[1-6]|6[1-6])\s+([A-Z][A-Za-z' \-]{2,34}?)\s+([A-Z].+?)(?=\n(?:1[1-6]|2[1-6]|3[1-6]|4[1-6]|5[1-6]|6[1-6])\s+[A-Z]|\Z)",
            tr_text,
            flags=re.DOTALL,
        ):
            inj_nm = re.sub(r"\s+", " ", m_inj.group(1)).strip()
            inj_body = re.sub(r"\s+", " ", m_inj.group(2)).strip()
            builder.upsert_injury(inj_nm, inj_body, rules_version="1.1", source_pdf=fname)

    for pno in (*range(44, min(50, len(doc))), 55, 56, 58):
        if pno >= len(doc):
            continue
        sk_lines = order_lines_reading_flow(extract_page_lines(doc[pno], is_rulebook=True), is_rulebook=True)
        for ln in sk_lines:
            st = strip_currency_tokens(ln["text"]).lstrip("*•+0123456789 ").strip()
            m_sk = re.match(r"^([A-Z][A-Za-z' \-]{2,36}):\s+(.{15,})$", st)
            if m_sk and m_sk.group(1).lower() not in ("patron skill", "note", "for example", "keywords", "tags", "effect"):
                builder.upsert_advancement(m_sk.group(1), m_sk.group(2), rules_version="1.1", source_pdf=fname)

    # 6. Rulebook p. 74 Deployable Campaign Unit: Trench Companion (25mm, 8"/Infantry, 1-3 Glory)
    unit_count = 0
    if 73 < len(doc):
        p74_txt = strip_currency_tokens(clean_pdf_text(doc[73].get_text("text")))
        if "Trench Companion" in p74_txt and '8"/Infantry' in p74_txt:
            ag_id = builder.upsert_ability(
                "Agile",
                "Add +1 DICE to the Risky Success Roll when a Trench Companion Climbs, Jumps, makes a Diving Charge, or takes a Dash ACTION.",
                rules_version="1.1",
                source_pdf=fname,
            )
            tc_id = builder.upsert_ability(
                "Teeth and Claws",
                "A Trench Companion can make a Melee Attack even though it doesn't have a Melee Weapon.",
                rules_version="1.1",
                source_pdf=fname,
            )
            builder.upsert_model(
                "Trench Companion",
                faction_id=None,
                limit_str="0-1",
                cost=1,
                currency="glory",
                move=8,
                move_type="infantry",
                ranged_dice=None,
                melee_dice=0,
                armour=0,
                base=round_base(25),
                keywords=["DEPLOYABLE", "UNPROMOTABLE"],
                ability_ids=[ag_id, tc_id],
                innate_equipment=[],
                innate_powers=[],
                goetic_slots=None,
                rules_version="1.1",
                source_pdf=fname,
                is_mercenary=True,
                available_to_factions=[
                    "fc_newantioch",
                    "fc_trenchpilgrim",
                    "fc_ironsultanate",
                    "fc_hereticlegion",
                    "fc_cultoftheblackgrail",
                ],
            )
            unit_count += 1

    builder.pdf_stats.append(
        {
            "pass": 1,
            "pdf": fname,
            "version": "1.1",
            "factions": 0,
            "units": unit_count,
            "items": eq_count,
            "keywords": kw_count,
        }
    )


# ============================================================================
# 8. Armoury Table, Goetic Power & Unit Entry Parsers (Passes 2, 3 & 4)
# ============================================================================

def parse_armoury_tables_on_page(
    builder: CatalogBuilder,
    page_lines: list[dict[str, Any]],
    *,
    rules_version: str,
    source_pdf: str,
) -> list[dict[str, Any]]:
    """
    Extracts structured `CatalogArmouryEntry` rows from a 1-column or 2-column
    Armoury Table page, preserving per-variant costs, currencies, limits & stipulations.
    """
    if not page_lines:
        return []
    pw = page_lines[0]["pw"]
    ph = page_lines[0]["ph"]
    row_tol = 9.0 if ph > 1000 else 4.5

    # Split into columns on A4 pages (left < 292, right >= 292); single column on 750x1334 or Great Hunger p.8
    if pw > 680:
        columns = [page_lines]
    else:
        left = [r for r in page_lines if r["x0"] < 292.0]
        right = [r for r in page_lines if r["x0"] >= 292.0]
        # On Great Hunger p.8, the table starts at x0=277..535 in a single right-hand block!
        if any(270 <= r["x0"] < 292 for r in page_lines) and not any(r["x0"] < 200 for r in page_lines if r["size"] < 15):
            columns = [[r for r in page_lines if r["x0"] >= 265.0]]
        else:
            columns = [left, right]

    entries: list[dict[str, Any]] = []
    for col in columns:
        if not col:
            continue
        col_sorted = sorted(col, key=lambda r: (r["y0"], r["x0"]))
        # Group into horizontal table rows
        rows: list[list[dict[str, Any]]] = []
        for ln in col_sorted:
            if rows and abs(ln["y0"] - rows[-1][0]["y0"]) <= row_tol:
                rows[-1].append(ln)
            else:
                rows.append([ln])

        cur_cat: str | None = None
        col_min_x = min(r["x0"] for r in col_sorted)
        # Column thresholds relative to column left edge
        if pw > 680:
            stip_x = 240.0
            cost_x = 580.0
        else:
            stip_x = col_min_x + 78.0
            cost_x = col_min_x + 205.0

        hdr_stop_sz = 36.0 if ph > 1000 else 18.0
        wrap_stop_sz = 32.0 if ph > 1000 else 16.0
        r_idx = 0
        while r_idx < len(rows):
            row = sorted(rows[r_idx], key=lambda c: c["x0"])
            first_txt = row[0]["text"].strip()
            cat_hit = ARMOURY_CATEGORY_MAP.get(first_txt.lower())
            if cat_hit:
                cur_cat = cat_hit
                r_idx += 1
                continue

            # Stop table scanning in this column if a non-table section header starts
            if row[0]["size"] >= hdr_stop_sz and cur_cat is not None:
                cur_cat = None
                r_idx += 1
                continue
            if (
                cur_cat is not None
                and row[0]["bold"]
                and row[0]["size"] >= (26.0 if ph > 1000 else 13.5)
                and any(w in first_txt.lower() for w in ("battlekit", "goetic", "special rules", "warband entries"))
            ):
                cur_cat = None
                r_idx += 1
                continue
            if cur_cat is None:
                r_idx += 1
                continue
            # Stop if Battlekit card descriptions begin in same column (e.g. 'Name | 8 <DUCATS>')
            if any("|" in c["text"] for c in row):
                cur_cat = None
                r_idx += 1
                continue

            row_text = " ".join(c["text"] for c in row)
            cost_val, cost_curr, cost_rng = parse_cost_token(row_text)

            # Sometimes a multi-line row has the cost on row r_idx OR on row r_idx + 1 (e.g. 'Automatic Shotgun' in Prussia p.12)
            name_cells = [c["text"] for c in row if c["x0"] < stip_x]
            stip_cells = [c["text"] for c in row if stip_x <= c["x0"] < cost_x]

            # Handle merged cell like '• Serpent Assault Gun Limit: 2'
            if len(name_cells) == 1 and "Limit:" in name_cells[0] and not stip_cells:
                m_merged = re.match(r"^(.*?)\s+(Limit:\s*\d+.*)$", name_cells[0])
                if m_merged:
                    name_cells = [m_merged.group(1)]
                    stip_cells = [m_merged.group(2)]

            joined_nm_pre = " ".join(name_cells).strip()
            if (
                cost_val is None
                and (name_cells or stip_cells)
                and r_idx + 1 < len(rows)
                and len(joined_nm_pre) <= 34
                and not joined_nm_pre.endswith(".")
                and ":" not in joined_nm_pre
            ):
                nxt = sorted(rows[r_idx + 1], key=lambda c: c["x0"])
                nxt_txt = " ".join(c["text"] for c in nxt)
                c2, cur2, rng2 = parse_cost_token(nxt_txt)
                if (
                    c2 is not None
                    and nxt[0]["text"].strip().lower() not in ARMOURY_CATEGORY_MAP
                    and "|" not in nxt_txt
                    and not any(c["x0"] < stip_x and c["text"].strip().startswith(("•", "+")) for c in nxt)
                ):
                    cost_val, cost_curr, cost_rng = c2, cur2, rng2
                    name_cells.extend(c["text"] for c in nxt if c["x0"] < stip_x)
                    stip_cells.extend(c["text"] for c in nxt if stip_x <= c["x0"] < cost_x)
                    r_idx += 1

            # Check if next row is a continuation of a wrapped item name or stipulation (no cost on next row)
            while cost_val is not None and r_idx + 1 < len(rows):
                nxt = sorted(rows[r_idx + 1], key=lambda c: c["x0"])
                nxt_first = nxt[0]["text"].strip()
                if (
                    nxt_first.lower() in ARMOURY_CATEGORY_MAP
                    or nxt[0]["size"] >= wrap_stop_sz
                    or "|" in nxt_first
                    or nxt_first.startswith(("*", "▶", "Rules for"))
                ):
                    break
                nxt_txt = " ".join(c["text"] for c in nxt)
                # Special check for split dual-cost lines like '4 <GLORY>/' then '30 <DUCATS>*' or 'or 2 <GLORY>'
                if nxt_txt.strip().startswith("or ") or row_text.rstrip().endswith("/"):
                    r_idx += 1
                    continue
                if parse_cost_token(nxt_txt)[0] is not None:
                    break
                # Wrapped name or stipulation line! Check indentation / continuation
                has_wrapped_name = any(c["x0"] < stip_x for c in nxt)
                has_wrapped_stip = any(stip_x <= c["x0"] < cost_x for c in nxt)
                # Avoid swallowing another independent costless line unless it's clearly a continuation
                if has_wrapped_name and nxt_first.startswith(("•", "+")):
                    break
                if has_wrapped_name and len(name_cells) >= 1:
                    # Only join wrapped name if first row name looks incomplete (e.g. '• Fiendbound Gatling' + 'Gun', 'Incendiary' + 'Ammunition', '+ Cloak of the' + 'Morningstar')
                    prev_nm = " ".join(name_cells)
                    if (
                        prev_nm.endswith(("of", "the", "Gatling", "Incendiary", "Blood", "Heavy", "Anti-Tank", "Submachine", "Automatic", "Semi-Automatic", " Armour", "Koraktor,"))
                        or len(nxt_first.split()) <= 2
                    ):
                        name_cells.extend(c["text"] for c in nxt if c["x0"] < stip_x)
                        stip_cells.extend(c["text"] for c in nxt if stip_x <= c["x0"] < cost_x)
                        r_idx += 1
                        continue
                if not has_wrapped_name and has_wrapped_stip:
                    stip_cells.extend(c["text"] for c in nxt if stip_x <= c["x0"] < cost_x)
                    r_idx += 1
                    continue
                break

            if cost_val is not None and name_cells:
                raw_item_name = re.sub(r"^[•+*]+\s*", "", " ".join(name_cells)).strip()
                raw_item_name = strip_currency_tokens(raw_item_name).strip(" *")
                if (
                    raw_item_name
                    and len(raw_item_name) <= 44
                    and ":" not in raw_item_name
                    and not raw_item_name.endswith(".")
                    and not raw_item_name.lower().startswith(("turn", "1", "2", "3", "4+", "for ", "if ", "when ", "attack ", "the ", "in "))
                ):
                    stips = split_stipulations(" ".join(stip_cells))
                    lim = parse_limit_from_stipulations(stips)
                    eid = builder.upsert_equipment(
                        raw_item_name,
                        rules_version=rules_version,
                        source_pdf=source_pdf,
                        category=cur_cat,
                        cost=cost_val,
                        currency=cost_curr,
                        limit=lim,
                        stipulations=stips,
                        only_fill_cost_if_unset=True,
                    )
                    if eid:
                        arm_entry: dict[str, Any] = {
                            "itemId": eid,
                            "name": raw_item_name,
                            "category": cur_cat,
                            "cost": cost_val,
                            "currency": cost_curr,
                            "limit": lim,
                            "stipulations": stips,
                        }
                        if cost_rng:
                            arm_entry["costRange"] = cost_rng
                        entries.append(arm_entry)

            r_idx += 1

    return entries


def parse_goetic_powers_from_lines(
    builder: CatalogBuilder,
    lines: list[dict[str, Any]],
    *,
    faction_id: str | None = None,
    rules_version: str,
    source_pdf: str,
) -> int:
    """
    Parses Goetic Spells & Goetic Abilities:
      'Black Heart | 5 <DUCATS> | Spell (Cost 1) | ELITE only, Limit: 2'
      'Burning Inferno | Spell (Cost 1-3) | Sorcerer only'
      'Daemonium Meridianum | 20 <DUCATS> | Ability | ELITE only, Limit: 1'
    """
    count = 0
    n = len(lines)
    i = 0
    while i < n:
        ln = lines[i]
        if not ln["bold"] or ln["italic"] or "|" not in ln["text"]:
            i += 1
            continue

        # Merge multi-line bold header
        hdr_parts = [ln["text"]]
        j = i + 1
        while j < n and lines[j]["bold"] and not lines[j]["italic"] and lines[j]["size"] < 16.0:
            if "|" in lines[j]["text"] and not hdr_parts[-1].rstrip().endswith(("|", "&", "and")):
                break
            hdr_parts.append(lines[j]["text"])
            j += 1
        hdr = " ".join(hdr_parts)
        if not re.search(r"\b(Spell\s*\(Cost|Ability\b)", hdr, re.IGNORECASE) and not (
            "Goetic" in source_pdf or "Court" in source_pdf
        ):
            i += 1
            continue
        # Ensure it is NOT a Battlekit card followed immediately by 'Type Range Keyword'
        look = " ".join(lines[k]["text"] for k in range(j, min(n, j + 10)))
        if re.search(r"\bType\b.*\bRange\b.*\bKeywords?\b", look, re.IGNORECASE):
            i += 1
            continue
        if not re.search(r"\b(Spell|Ability|ELITE only|Praetors|Sorcerers?|Hell Knights?|Hunter)\b", hdr, re.IGNORECASE):
            i += 1
            continue

        segs = [s.strip() for s in hdr.split("|") if s.strip()]
        if len(segs) < 2:
            i += 1
            continue
        p_name = segs[0]
        p_cost: int | None = None
        p_curr: str | None = None
        sin_cost: str | None = None
        p_kind = "ability"
        p_stips: list[str] = []

        for s in segs[1:]:
            c_val, c_curr, _ = parse_cost_token(s)
            m_spell = re.search(r"Spell\s*\(\s*Cost\s*([0-9/\-–]+)\s*\)", s, re.IGNORECASE)
            if m_spell:
                p_kind = "spell"
                sin_cost = m_spell.group(1).replace("–", "-")
            elif s.lower() == "ability":
                p_kind = "ability"
            elif c_val is not None and p_cost is None:
                p_cost = c_val
                p_curr = c_curr
            else:
                p_stips.extend(split_stipulations(s))

        # Collect non-italic rules lines until next bold card/section
        body_lines: list[str] = []
        while j < n:
            lj = lines[j]
            if lj["size"] >= 18.0:
                break
            if lj["bold"] and not lj["italic"]:
                break
            if not lj["italic"]:
                body_lines.append(strip_currency_tokens(lj["text"]))
            j += 1

        rules_text = re.sub(r"\s+", " ", " ".join(body_lines)).strip()
        sin_scaling: dict[str, Any] | None = None
        if norm_key(p_name) == "burning inferno":
            # Parse exact 1/2/3 SIN MARKER scaling tiers from extracted text
            sin_scaling = {}
            for m_t in re.finditer(
                r"([123])\s+SIN\s+MARKERS?:\s*(.+?)(?=\.\s*(?:In addition|[123]\s+SIN)|[123]\s+SIN\s+MARKERS?:|\.$|$)",
                rules_text,
                flags=re.IGNORECASE,
            ):
                tier_num = m_t.group(1)
                kws = parse_keywords_csv(m_t.group(2))
                sin_scaling[tier_num] = {"keywords": kws}
            if "3" in sin_scaling and "IGNORE ARMOUR" in rules_text.upper():
                sin_scaling["3"]["conditionalKeywords"] = ["IGNORE ARMOUR"]
                sin_scaling["3"]["notes"] = (
                    "Applies IGNORE ARMOUR to the Injury Roll for the targeted model on a Success/Critical Success, "
                    "or if a Failed attack scatters onto a model's base."
                )

        builder.upsert_power_or_upgrade(
            p_name,
            rules_text,
            power_kind=p_kind,
            cost=p_cost,
            currency=p_curr,
            sin_cost=sin_cost,
            stipulations=p_stips,
            sin_scaling=sin_scaling,
            faction_id=faction_id,
            rules_version=rules_version,
            source_pdf=source_pdf,
        )
        count += 1
        i = j

    return count


UNIT_HEADER_RE = re.compile(
    r"^(?:(\d+\s*-\s*\d+|\d+\+?)\s+)?([A-ZÄÖÜÉ][A-Za-z0-9ÄÖÜäöüßÉéşğı'’\- ]+?)\s*(?:[-–:]+\s*|\s+)\(?Cost:?\s*(\d+)(?:\s*(?:or|/)\s*\d+)?\s*(<DUCATS>|<GLORY>)?\)?$"
)


def parse_mercenary_availability(lines: list[dict[str, Any]]) -> list[str]:
    blob = " ".join(ln["text"] for ln in lines)
    m_any = re.search(r"can be recruited(?:\s+as\s+a\s+Mercenary)?\s+by\s+any\s+Warband", blob, re.IGNORECASE)
    if m_any:
        return list(ALL_ROOT_FACTION_IDS)
    m_by = re.search(
        r"can be recruited(?:\s+as\s+a\s+Mercenary)?\s+by\s+([A-Z ,&]+?)\s+Warbands?",
        blob,
        re.IGNORECASE,
    )
    if not m_by:
        return list(ALL_ROOT_FACTION_IDS)
    seg = m_by.group(1).upper()
    avail: list[str] = []
    mapping = [
        ("NEW ANTIOCH", "fc_newantioch"),
        ("PILGRIM", "fc_trenchpilgrim"),
        ("SULTANATE", "fc_ironsultanate"),
        ("HERETIC", "fc_hereticlegion"),
        ("BLACK GRAIL", "fc_cultoftheblackgrail"),
        ("THE COURT", "fc_courtofthesevenheadedserpent"),
    ]
    for token, fid in mapping:
        if token in seg and fid not in avail:
            avail.append(fid)
    return avail or list(ALL_ROOT_FACTION_IDS)


def parse_units_from_lines(
    builder: CatalogBuilder,
    lines: list[dict[str, Any]],
    *,
    faction_id: str | None,
    rules_version: str,
    source_pdf: str,
    is_mercenary_pdf: bool = False,
) -> int:
    """
    Parses Warband Unit Entries across all compendium layouts:
      - Standard A4 Blackletter ('0-1 Praetor - Cost: 115 <DUCATS>')
      - 750x1334 Standalone two-line header ('1 Hauptmann' + 'Cost: 70 <DUCATS>')
      - Great Hunger OptimusPrinceps ('1 Matagot Hag - Cost 135 <DUCATS>')
      - Red Brigade BreitkopfFraktur ('0-1 Crimson Communicant: (Cost: 75 <DUCATS>)')
    """
    count = 0
    n = len(lines)
    if n == 0:
        return 0
    unit_hdr_min_sz = 38.0 if lines[0]["ph"] > 1000 else 17.0
    i = 0
    while i < n:
        ln = lines[i]
        txt = ln["text"]

        # Combine split 2-line unit header in 750x1334 books ('1 Hauptmann' + 'Cost: 70 <DUCATS>')
        header_cand = txt
        header_span = 1
        if (
            ln["size"] >= unit_hdr_min_sz
            and "Cost" not in txt
            and i + 1 < n
            and lines[i + 1]["text"].startswith("Cost:")
        ):
            header_cand = f"{txt} - {lines[i + 1]['text']}"
            header_span = 2
        elif (
            ln["size"] >= unit_hdr_min_sz
            and header_cand.endswith(("Cost:", "Cost"))
            and i + 1 < n
            and (DUCAT_TOKEN in lines[i + 1]["text"] or GLORY_TOKEN in lines[i + 1]["text"])
        ):
            header_cand = f"{txt} {lines[i + 1]['text']}"
            header_span = 2

        m_hdr = UNIT_HEADER_RE.match(header_cand) if ln["size"] >= unit_hdr_min_sz else None
        if not m_hdr:
            i += 1
            continue

        raw_lim = m_hdr.group(1)
        limit_str = re.sub(r"\s+", "", raw_lim) if raw_lim else "unlimited"
        unit_name = m_hdr.group(2).strip(" -:")
        cost_val = int(m_hdr.group(3))
        curr_tok = m_hdr.group(4)
        # Check if currency icon was in an adjacent small span on next line
        if not curr_tok and i + header_span < n and lines[i + header_span]["text"] in (DUCAT_TOKEN, GLORY_TOKEN):
            curr_tok = lines[i + header_span]["text"]
            header_span += 1
        currency = "glory" if curr_tok == GLORY_TOKEN else "ducats"

        # Scan forward for 'Movement ... Ranged ... Melee ... Armour ... Base' stat block
        j = i + header_span
        stat_hdr_end = -1
        for k in range(j, min(n, j + 35)):
            window = " ".join(lines[m]["text"] for m in range(k, min(n, k + 6)))
            if (
                re.search(r"\bMovement\b", lines[k]["text"], re.IGNORECASE)
                and re.search(r"\bRanged\b", window, re.IGNORECASE)
                and re.search(r"\bBase\b", window, re.IGNORECASE)
            ):
                for m in range(k, min(n, k + 6)):
                    if re.search(r"\bBase\b", lines[m]["text"], re.IGNORECASE):
                        stat_hdr_end = m + 1
                        break
                break

        if stat_hdr_end < 0:
            i += header_span
            continue

        # Collect stat values (1 to 5 lines depending on whether cells were split or on one line)
        stat_tokens: list[str] = []
        s_idx = stat_hdr_end
        while s_idx < min(n, stat_hdr_end + 7):
            st = lines[s_idx]["text"]
            if st in ("Battlekit", "Equipment", "Powers", "Abilities", "Keywords"):
                break
            stat_tokens.append(st)
            if re.search(r"\d+\s*mm\b", st, re.IGNORECASE):
                s_idx += 1
                break
            s_idx += 1

        stat_blob = " ".join(stat_tokens)
        # Remove optional leading duplicate unit name (e.g. Red Brigade p.9 'Trench Dog 8"/Infantry ...')
        m_move = re.search(r"(\d+)\s*\"?\s*/\s*(Infantry|Flying)", stat_blob, re.IGNORECASE)
        move_val = int(m_move.group(1)) if m_move else 6
        move_type = m_move.group(2).lower() if m_move else "infantry"

        after_move = stat_blob[m_move.end() :].strip() if m_move else stat_blob
        # Extract Ranged, Melee, Armour, Base
        # Ranged & Melee are either '+X DICE' / '-X DICE' / '+0 DICE' or '-' / 'N/A' / 'None'
        dice_or_na = re.findall(
            r"([+\-]?\d+\s*DICE|N/A|None|-)",
            after_move[: after_move.lower().find("mm") if "mm" in after_move.lower() else len(after_move)],
            flags=re.IGNORECASE,
        )
        ranged_dice: int | None = None
        melee_dice: int | None = None
        if len(dice_or_na) >= 2:
            ranged_dice = parse_first_int(dice_or_na[0]) if "dice" in dice_or_na[0].lower() else None
            melee_dice = parse_first_int(dice_or_na[1]) if "dice" in dice_or_na[1].lower() else None
        elif len(dice_or_na) == 1:
            melee_dice = parse_first_int(dice_or_na[0]) if "dice" in dice_or_na[0].lower() else None

        # Armour is the signed integer immediately before the Base ('32mm', '30 by 60mm')
        m_arm_base = re.search(
            r"([+\-]?\d+)\s+(\d+\s*(?:(?:x|×|by)\s*\d+\s*)?mm)\b",
            after_move,
            flags=re.IGNORECASE,
        )
        armour_val = int(m_arm_base.group(1)) if m_arm_base else 0
        base_raw = m_arm_base.group(2) if m_arm_base else ""

        # Parse unit subsections (Battlekit / Powers / Abilities / Keywords) until next unit or major header
        cur_sec: str | None = None
        sec_lines: dict[str, list[str]] = {
            "battlekit": [],
            "powers": [],
            "abilities": [],
            "keywords": [],
        }
        p_idx = s_idx
        while p_idx < n:
            lp = lines[p_idx]
            pt = lp["text"]
            if lp["size"] >= unit_hdr_min_sz:
                break
            # Check if embedded sub-card (innate weapon or innate spell) starts below Keywords!
            if cur_sec == "keywords" and sec_lines["keywords"] and lp["bold"] and not lp["italic"]:
                break
            m_sec = re.match(r"^(Battlekit|Equipment|Powers|Abilities|Keywords)\b\s*(.*)$", pt)
            if m_sec and (lp["bold"] or m_sec.group(1) == "Keywords"):
                key_map = {
                    "battlekit": "battlekit",
                    "equipment": "battlekit",
                    "powers": "powers",
                    "abilities": "abilities",
                    "keywords": "keywords",
                }
                cur_sec = key_map[m_sec.group(1).lower()]
                rem = m_sec.group(2).strip()
                if rem:
                    sec_lines[cur_sec].append(rem)
                p_idx += 1
                continue

            if cur_sec:
                sec_lines[cur_sec].append(pt)
                # Once Keywords finishes (next bold header or blank transition), stop before embedded item cards
            p_idx += 1

        kw_list = parse_keywords_csv(" ".join(sec_lines["keywords"]))

        # Extract named Abilities from `sec_lines["abilities"]`
        ability_ids: list[str] = []
        ab_raw_lines = sec_lines["abilities"]
        if ab_raw_lines and " ".join(ab_raw_lines).strip().lower() != "none":
            cur_ab_name: str | None = None
            cur_ab_body: list[str] = []
            for al in ab_raw_lines:
                al_clean = strip_currency_tokens(al).lstrip("+•* ").strip()
                m_ab = re.match(r"^([A-Z][A-Za-z0-9'!\- ]{1,38}):\s+(.*)$", al_clean)
                if m_ab and m_ab.group(1).lower() not in ("for example", "note", "in addition", "limit"):
                    if cur_ab_name and cur_ab_body:
                        aid = builder.upsert_ability(
                            cur_ab_name,
                            " ".join(cur_ab_body),
                            rules_version=rules_version,
                            source_pdf=source_pdf,
                        )
                        ability_ids.append(aid)
                    cur_ab_name = m_ab.group(1).strip()
                    cur_ab_body = [m_ab.group(2).strip()]
                elif cur_ab_name:
                    cur_ab_body.append(al_clean)
            if cur_ab_name and cur_ab_body:
                aid = builder.upsert_ability(
                    cur_ab_name,
                    " ".join(cur_ab_body),
                    rules_version=rules_version,
                    source_pdf=source_pdf,
                )
                ability_ids.append(aid)

        # Parse Goetic slots & innate powers from `sec_lines["powers"]`
        powers_blob = strip_currency_tokens(" ".join(sec_lines["powers"]))
        goetic_slots: int | None = None
        innate_powers: list[str] = []
        if powers_blob:
            m_slots = re.search(r"up to (\d+)\s+(?:additional\s+)?Goetic Powers?", powers_blob, re.IGNORECASE)
            if m_slots:
                goetic_slots = int(m_slots.group(1))
            elif "cannot lose or replace" in powers_blob.lower():
                goetic_slots = 0
            for known_p in ("Burning Inferno", "Blood Magic", "Left-Hand Path", "Oracle Beast Cloak", "Shadow-Walker"):
                if known_p.lower() in powers_blob.lower():
                    p_nk = norm_key(known_p)
                    pid = (
                        builder.upgrade_by_name.get(p_nk)
                        or builder.ability_by_name.get(p_nk)
                        or f"up_{slugify(known_p)}"
                    )
                    innate_powers.append(pid)

        # Parse innate equipment references from `sec_lines["battlekit"]` ("always has a <Item>" / "always carry an <Item>")
        bk_blob = strip_currency_tokens(" ".join(sec_lines["battlekit"]))
        innate_eq: list[str] = []
        for m_inn in re.finditer(
            r"always\s+(?:has|have|carries|carry|wears)\s+(?:a\s+suit\s+of\s+|an?\s+)?([A-Z][A-Za-z'’\- ]+?)(?:\s*\(|\.|,|\s+from\b)",
            bk_blob,
        ):
            eq_nm = m_inn.group(1).strip()
            innate_eq.append(builder.resolve_equipment_id(eq_nm))

        provisional_id = builder.model_by_name.get(norm_key(unit_name)) or f"md_{slugify(unit_name)}"
        parsed_base = parse_pdf_base_string(base_raw, provisional_id, unit_name)

        is_merc = is_mercenary_pdf or ("MERCENARY" in kw_list and faction_id is None)
        avail_factions: list[str] | None = None
        if is_merc:
            merc_window = lines[i : min(p_idx, i + 12)]
            avail_factions = parse_mercenary_availability(merc_window)

        effective_fid = None if is_merc else faction_id
        builder.upsert_model(
            unit_name,
            faction_id=effective_fid,
            limit_str=limit_str,
            cost=cost_val,
            currency=currency,
            move=move_val,
            move_type=move_type,
            ranged_dice=ranged_dice,
            melee_dice=melee_dice,
            armour=armour_val,
            base=parsed_base,
            keywords=kw_list,
            ability_ids=ability_ids,
            innate_equipment=innate_eq,
            innate_powers=innate_powers,
            goetic_slots=goetic_slots,
            rules_version=rules_version,
            source_pdf=source_pdf,
            is_mercenary=is_merc,
            available_to_factions=avail_factions,
        )
        count += 1
        i = p_idx

    return count


# ============================================================================
# 9. Compendium Ingestion Driver (Passes 2, 3 & 4 + Variant Overrides)
# ============================================================================

SKIP_HEADLINES = {
    "credits & copyright",
    "credits and copyright",
    "credits & copyrights",
    "credits",
    "contents",
    "warband rules",
    "miniatures",
    "assembly guide",
    "miniatures assembly guide",
    "sample lists",
    "special units",
}


def detect_pdf_classification(pdf_path: Path) -> tuple[int, str, str | None, str]:
    """
    Dynamically classifies any PDF in `references/` into:
      (pass_num, rules_version, parent_faction_id, primary_faction_name)
    Supports future compendiums dropped into `references/`.
    """
    fn = pdf_path.name
    fn_low = fn.lower()

    if "rulebook" in fn_low:
        return 1, "1.1", None, "Rulebook"

    doc = pymupdf.open(pdf_path)
    # Check cover / filename for 1.0.x version quarantine
    p1_text = doc[0].get_text("text") if len(doc) > 0 else ""
    m_ver = re.search(r"\b(1\.0(?:\.\d+)?)\b", fn) or re.search(r"\b(1\.0(?:\.\d+)?)\b", p1_text)
    rules_version = m_ver.group(1) if m_ver else "1.1"

    if "mercenaries" in fn_low:
        return 2, rules_version, None, "Mercenaries"

    # Known root factions
    known_roots = [
        ("court-of-the-seven-headed-serpent", "The Court of the Seven-Headed Serpent"),
        ("principality-of-new-antioch", "The Principality of New Antioch"),
        ("trench-pilgrims", "Trench Pilgrims"),
        ("sultanate-of-the-iron-wall", "The Sultanate of the Iron Wall"),
        ("heretic-legions", "Heretic Legions"),
        ("cult-of-the-black-grail", "The Cult of the Black Grail"),
    ]
    for slug_part, title in known_roots:
        if slug_part in fn_low:
            return (4 if rules_version != "1.1" else 2), rules_version, None, title

    # Standalone subfaction or crossover variant: detect parent faction dynamically from rules header or cover
    full_early_text = "\n".join(doc[p].get_text("text") for p in range(min(10, len(doc))))
    parent_map = [
        ("principality of new antioch", "fc_newantioch"),
        ("new antioch", "fc_newantioch"),
        ("cult of the black grail", "fc_cultoftheblackgrail"),
        ("black grail", "fc_cultoftheblackgrail"),
        ("heretic legions", "fc_hereticlegion"),
        ("heretic legion", "fc_hereticlegion"),
        ("trench pilgrims", "fc_trenchpilgrim"),
        ("trench pilgrim", "fc_trenchpilgrim"),
        ("sultanate of the iron wall", "fc_ironsultanate"),
        ("iron sultanate", "fc_ironsultanate"),
        ("court of the seven-headed serpent", "fc_courtofthesevenheadedserpent"),
    ]
    parent_fid: str | None = None

    # 1. Check filename stem hints first (e.g. Heretic-Naval-Raiders -> fc_hereticlegion)
    for phrase, pfid in parent_map:
        slug_phrase = phrase.replace(" ", "-")
        if slug_phrase in fn_low or (phrase == "heretic legion" and fn_low.startswith("heretic-")):
            parent_fid = pfid
            break

    # 2. Check explicit variant declaration phrases ("Warband Variant for/of <Parent>", "<Parent> Warband Variant", "from the <Parent> Warband")
    if not parent_fid:
        m_decl = re.search(
            r"(?:Warband Variant (?:for|of)|variant of (?:the )?|from (?:the )?)\s*(?:The\s+)?"
            r"(Principality of New Antioch|New Antioch|Cult of the Black Grail|Black Grail|"
            r"Heretic Legions?|Trench Pilgrims?|Sultanate of the Iron Wall|Iron Sultanate|"
            r"Court of the Seven-Headed Serpent)",
            full_early_text,
            re.IGNORECASE,
        )
        if m_decl:
            matched_low = m_decl.group(1).lower()
            for phrase, pfid in parent_map:
                if phrase in matched_low or matched_low in phrase:
                    parent_fid = pfid
                    break

    # 3. Fallback: earliest occurrence in cover + opening rules text
    if not parent_fid:
        search_hay = (p1_text + "\n" + full_early_text[:1800]).lower()
        best_pos: int | None = None
        for phrase, pfid in parent_map:
            pos = search_hay.find(phrase)
            if pos >= 0 and (best_pos is None or pos < best_pos):
                best_pos = pos
                parent_fid = pfid

    # Derive primary title from filename or cover headline
    stem_title = re.sub(r"-(?:Compendium|\d+\.\d+(?:\.\d+)?)$", "", pdf_path.stem, flags=re.IGNORECASE).replace("-", " ")
    if stem_title.lower() == "procession of the sacred affliction":
        stem_title = "The Procession of the Sacred Affliction"

    pass_num = 4 if rules_version != "1.1" else (3 if parent_fid else 2)
    return pass_num, rules_version, parent_fid, stem_title


def extract_variant_special_rules_and_overrides(
    builder: CatalogBuilder,
    fid: str,
    section_lines: list[dict[str, Any]],
    *,
    rules_version: str,
) -> None:
    """
    Extracts faction/variant special rules, global battlekit rules (e.g. Sloth HEAVY -> CUMBERSOME),
    recruitment cost overrides (e.g. Sloth Hunter = 5 Glory), and unit-conditional armoury overrides
    (e.g. Envy Desecrated Saint Iron Maiden Flail = 40 Ducats + FIRE, INNATE).
    """
    f_entry = builder.factions[fid]
    joined_plain = " ".join(ln["text"] for ln in section_lines)
    joined_clean = strip_currency_tokens(joined_plain)

    # 1. Global Battlekit Keyword Rule (e.g. Sloth: "all pieces of Battlekit that have the HEAVY Keyword also have the CUMBERSOME Keyword")
    for m_gb in re.finditer(
        r"all pieces of Battlekit that have the ([A-Z ]+?) Keyword also have the ([A-Z ]+?) Keyword",
        joined_clean,
    ):
        rule_obj = {
            "ifHasKeyword": m_gb.group(1).strip().upper(),
            "addKeywords": [m_gb.group(2).strip().upper()],
        }
        gbr = f_entry.setdefault("globalBattlekitRules", [])
        if rule_obj not in gbr:
            gbr.append(rule_obj)

    # 2. Variant Model Recruitment Cost Overrides (e.g. "Hunters of the Left-Hand Path cost 5 <GLORY> to recruit")
    for m_rec in re.finditer(
        r"(0-\d+|\d+\+?)\s+([A-Z][A-Za-z'’\- ]+?):\s+[^.]*?\bcost\s+(\d+)\s*(<DUCATS>|<GLORY>)\s+to\s+recruit",
        joined_plain,
    ):
        lim_s = m_rec.group(1)
        m_name = m_rec.group(2).strip()
        c_val = int(m_rec.group(3))
        c_curr = "glory" if m_rec.group(4) == GLORY_TOKEN else "ducats"
        nk = norm_key(m_name)
        mid = builder.model_by_name.get(nk) or (builder.model_by_name.get(nk[:-1]) if nk.endswith("s") else None)
        if mid and mid in builder.models:
            vo = builder.models[mid].setdefault("variantOverrides", {})
            vo[fid] = {
                "cost": c_val,
                "currency": c_curr,
                "limit": lim_s,
            }

    # 3. Unit-Specific Armoury Overrides in Recruitment text
    #    e.g. Envy p.29: "0-2 Desecrated Saints: Iron Maiden Flails purchased for a Desecrated Saint cost 40 <DUCATS>
    #    (they do not cost any <GLORY>) and have the FIRE and INNATE Keywords."
    for m_uo in re.finditer(
        r"([A-Z][A-Za-z'’\- ]+?)s?\s+purchased\s+for\s+an?\s+([A-Z][A-Za-z'’\- ]+?)\s+cost\s+(\d+)\s*(<DUCATS>|<GLORY>)"
        r"(?:[^.]*?\bhave\s+the\s+([A-Z ,]+?)\s+(?:and\s+([A-Z ]+?)\s+)?Keywords?)?",
        joined_plain,
    ):
        item_nm = m_uo.group(1).strip()
        unit_nm = m_uo.group(2).strip()
        u_cost = int(m_uo.group(3))
        u_curr = "glory" if m_uo.group(4) == GLORY_TOKEN else "ducats"
        added_kws: list[str] = []
        if m_uo.group(5):
            added_kws.extend(parse_keywords_csv(m_uo.group(5)))
        if m_uo.group(6):
            added_kws.extend(parse_keywords_csv(m_uo.group(6)))
        target_eid = builder.resolve_equipment_id(item_nm)
        for arm in f_entry.get("armoury") or []:
            if arm["itemId"] == target_eid:
                uo_list = arm.setdefault("unitOverrides", [])
                ov = {
                    "forUnits": [unit_nm],
                    "cost": u_cost,
                    "currency": u_curr,
                    **({"addedKeywords": added_kws} if added_kws else {}),
                }
                if ov not in uo_list:
                    uo_list.append(ov)

    # 4. Extract named Special Rules under "Special Rules" heading
    in_sr = False
    cur_sr_name: str | None = None
    cur_sr_body: list[str] = []
    sr_list: list[dict[str, str]] = list(f_entry.get("specialRules") or [])
    seen_sr = {r["name"] for r in sr_list}

    def flush_sr() -> None:
        nonlocal cur_sr_name, cur_sr_body
        if cur_sr_name and cur_sr_body and cur_sr_name not in seen_sr:
            body_txt = re.sub(r"\s+", " ", " ".join(cur_sr_body)).strip()
            # Explicit Perversion contract note
            if norm_key(cur_sr_name) == "perversion of god s laws":
                if "opponent" not in body_txt.lower():
                    body_txt += " (Opponent/attacker-chosen per Blood Marker dealt; never defender-chosen.)"
            sr_list.append({"name": cur_sr_name, "rulesText": body_txt})
            seen_sr.add(cur_sr_name)
        cur_sr_name = None
        cur_sr_body = []

    for ln in section_lines:
        lt = strip_currency_tokens(ln["text"]).lstrip("+•* ").strip()
        if ln["size"] >= 18.0:
            if "special rules" in lt.lower():
                flush_sr()
                in_sr = True
                continue
            elif in_sr and any(w in lt.lower() for w in ("armoury", "battlekit", "goetic", "entries", "recruitment", "strains", "changelog")):
                flush_sr()
                in_sr = False
                continue
        if not in_sr:
            continue
        m_rule = re.match(r"^([A-Z][A-Za-z0-9'’ \-]{2,42}):\s+(.*)$", lt)
        if m_rule and m_rule.group(1).lower() not in ("for example", "note", "in addition"):
            flush_sr()
            cur_sr_name = m_rule.group(1).strip()
            cur_sr_body = [m_rule.group(2).strip()]
        elif cur_sr_name:
            cur_sr_body.append(lt)
    flush_sr()
    if sr_list:
        f_entry["specialRules"] = sr_list


def ingest_compendium_pdf(
    builder: CatalogBuilder,
    pdf_path: Path,
    *,
    pass_num: int,
    rules_version: str,
    parent_faction_id: str | None,
    primary_faction_name: str,
) -> None:
    doc = pymupdf.open(pdf_path)
    fname = pdf_path.name
    is_mercs = primary_faction_name == "Mercenaries"
    is_red_brigade = "red-brigade" in fname.lower()

    factions_touched: set[str] = set()
    units_count = 0
    items_count = 0

    primary_fid: str | None = None
    if not is_mercs:
        primary_fid = builder.upsert_faction(
            primary_faction_name,
            parent_id=parent_faction_id,
            rules_version=rules_version,
            source_pdf=fname,
        )
        factions_touched.add(primary_fid)

    current_fid = primary_fid
    section_buffer: dict[str, list[dict[str, Any]]] = {}
    if current_fid:
        section_buffer[current_fid] = []

    # Determine start page (skip cover/credits/TOC/splash lore pp. 1-4; start at p.5 for Mercs, p.6 for A4/1.0.2, p.10 for 750x1334 standalone)
    first_ph = doc[0].rect.height if len(doc) > 0 else 842
    start_pno = 4 if is_mercs else (9 if first_ph > 1000 else 5)

    all_ordered_by_faction: list[tuple[str | None, list[dict[str, Any]]]] = []

    for pno in range(start_pno, len(doc)):
        page = doc[pno]
        raw_page_lines = extract_page_lines(page, is_red_brigade=is_red_brigade)
        if not raw_page_lines:
            continue

        # Stop immediately when hitting Sample Lists, Miniatures Assembly Guide, or 1.0.2 Changelog
        top_big = " ".join(
            r["text"].lower()
            for r in raw_page_lines
            if r["size"] >= 24.0
        )
        if any(stop in top_big for stop in ("sample lists", "assembly guide", "changelog")):
            break

        # Detect subfaction variant headline on this page!
        # In A4 compendiums: TCHeadlineRegular size ~34-35 (e.g. 'The High Cathedra of Pride', 'Expeditionary Forces of Abyssinia')
        # In 750x1334 standalone books: TCHeadlineRegular size ~64 preceded/accompanied by 'Warband Variants'
        headline_parts: list[str] = []
        has_variant_banner = any("warband variants" in r["text"].lower() for r in raw_page_lines if r["size"] >= 30.0)
        for r in sorted([x for x in raw_page_lines if "Headline" in x["font"] and x["size"] >= 32.0], key=lambda x: x["y0"]):
            ht = r["text"].strip(" ª≠–-")
            if ht.lower() in SKIP_HEADLINES:
                continue
            headline_parts.append(ht)

        if headline_parts and not is_mercs:
            cand_title = re.sub(r"\s+", " ", " ".join(headline_parts)).strip()
            cand_nk = norm_key(cand_title)
            prim_nk = norm_key(primary_faction_name)
            if (
                cand_nk
                and cand_nk != prim_nk
                and cand_nk not in SKIP_HEADLINES
                and (first_ph < 1000 or has_variant_banner)
            ):
                # Multi-level chainable `extends`: variants inside a standalone subfaction PDF extend `primary_fid`!
                current_fid = builder.upsert_faction(
                    cand_title,
                    parent_id=primary_fid,
                    rules_version=rules_version,
                    source_pdf=fname,
                )
                factions_touched.add(current_fid)
                section_buffer.setdefault(current_fid, [])

        ordered = order_lines_reading_flow(raw_page_lines)

        # Parse Armoury Tables on this page if it contains armoury categories
        if current_fid and any(r["text"].strip().lower() in ARMOURY_CATEGORY_MAP for r in raw_page_lines):
            arm_rows = parse_armoury_tables_on_page(
                builder,
                raw_page_lines,
                rules_version=rules_version,
                source_pdf=fname,
            )
            if arm_rows:
                existing_arm = builder.factions[current_fid].setdefault("armoury", [])
                seen_arm_ids = {(a["itemId"], a["currency"]) for a in existing_arm}
                for ar in arm_rows:
                    key = (ar["itemId"], ar["currency"])
                    if key not in seen_arm_ids:
                        existing_arm.append(ar)
                        seen_arm_ids.add(key)

        if current_fid:
            section_buffer.setdefault(current_fid, []).extend(ordered)
        all_ordered_by_faction.append((current_fid, ordered))

    # Group contiguous ordered lines per faction section so multi-page Battlekit/Goetic/Unit cards parse seamlessly!
    grouped_sections: list[tuple[str | None, list[dict[str, Any]]]] = []
    for fid, olines in all_ordered_by_faction:
        if grouped_sections and grouped_sections[-1][0] == fid:
            grouped_sections[-1][1].extend(olines)
        else:
            grouped_sections.append((fid, list(olines)))

    for fid, sec_lines in grouped_sections:
        items_count += parse_battlekit_cards_from_lines(
            builder,
            sec_lines,
            rules_version=rules_version,
            source_pdf=fname,
        )
        parse_goetic_powers_from_lines(
            builder,
            sec_lines,
            faction_id=fid,
            rules_version=rules_version,
            source_pdf=fname,
        )
        # Skip duplicate legacy layout page p.9 in Red Brigade (p.8 already has v1.0.2 Trench Dogs of the Red Brigade)
        unit_lines = sec_lines
        if is_red_brigade:
            # Deduplicate repeated 'Trench Dogs of the Red Brigade' header so p.8 wins over p.9 draft page
            seen_tdog = False
            filtered_ul: list[dict[str, Any]] = []
            skip_until_crimson = False
            for r in sec_lines:
                if "0-1 Crimson Communicant" in r["text"]:
                    skip_until_crimson = False
                if "Trench Dogs of the Red Brigade:" in r["text"] and r["size"] >= 20.0:
                    if seen_tdog:
                        skip_until_crimson = True
                    seen_tdog = True
                if not skip_until_crimson:
                    filtered_ul.append(r)
            unit_lines = filtered_ul

        section_units = parse_units_from_lines(
            builder,
            unit_lines,
            faction_id=fid,
            rules_version=rules_version,
            source_pdf=fname,
            is_mercenary_pdf=is_mercs,
        )
        units_count += section_units
        if pass_num == 3 and fid == primary_fid and section_units >= 6:
            builder.factions[fid]["providesFullRoster"] = True
        if fid:
            extract_variant_special_rules_and_overrides(
                builder,
                fid,
                sec_lines,
                rules_version=rules_version,
            )

    builder.pdf_stats.append(
        {
            "pass": pass_num,
            "pdf": fname,
            "version": rules_version,
            "factions": len(factions_touched),
            "units": units_count,
            "items": items_count,
            "keywords": 0,
        }
    )


def apply_post_ingestion_links_and_saints(builder: CatalogBuilder) -> None:
    """
    Finalizes PDF-derived variant unit profiles (`replacesUnitId`), variant Recruitment
    exclusions (`excludedUnitIds`), in-roster Mercenary promotions (`promotedMercenaryIds`),
    and Court abilities (`Perversion of God's Laws`, `Superior`, Sin Demonic Auras) with
    ZERO legacy ghost entries or sibling subfaction leaks.
    """
    court_pdf = "The-Court-of-the-Seven-Headed-Serpent-Compendium.pdf"
    perv_text = (
        "When a friendly model with the DEMONIC Keyword would have a BLOOD MARKER placed next to it, "
        "your opponent (the attacker) can instead choose to remove a SIN MARKER from it (opponent/attacker-chosen "
        "per Blood Marker dealt; never a defender-chosen shield)."
    )
    builder.abilities["ab_perversionofgodslaws"] = {
        "id": "ab_perversionofgodslaws",
        "name": "Perversion of God's Laws",
        "rulesText": perv_text,
        "rulesVersion": "1.1",
        "sourcePdf": court_pdf,
    }
    if "ab_superior" not in builder.abilities:
        builder.abilities["ab_superior"] = {
            "id": "ab_superior",
            "name": "Superior",
            "rulesText": (
                'When this model Activates within 18" of any Wretched models (friend or foe) and in their Line of Sight, '
                "place 1 SIN MARKER next to this model."
            ),
            "rulesVersion": "1.1",
            "sourcePdf": court_pdf,
        }
    if "ab_witchknight" not in builder.abilities:
        builder.abilities["ab_witchknight"] = {
            "id": "ab_witchknight",
            "name": "Witch Knight",
            "rulesText": "This Hell Knight can have an additional Goetic Power, and has a Ranged Characteristic of +1 DICE.",
            "rulesVersion": "1.1",
            "sourcePdf": court_pdf,
        }
    if "ab_hellfirespit" not in builder.abilities:
        builder.abilities["ab_hellfirespit"] = {
            "id": "ab_hellfirespit",
            "name": "Hellfire Spit",
            "rulesText": 'Hellfire Spit ACTION (+10 Ducats): If this Pit Locust has 2 or more SIN MARKERS next to it, it can make a Ranged Attack with a Range of 4". This Ranged Attack has the ASSAULT, FIRE, and FLAMETHROWER Keywords.',
            "rulesVersion": "1.1",
            "sourcePdf": court_pdf,
        }
    hk_model = builder.models.get("md_hellknight")
    if hk_model:
        hk_vo = hk_model.setdefault("variantOverrides", {})
        hk_vo["fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"] = {
            "rangedDice": 1,
            "goeticSlots": 2,
            "addedAbilities": ["ab_witchknight"],
        }

    def clone_variant_unit(
        base_id: str,
        new_id: str,
        new_name: str,
        variant_fid: str,
        *,
        replaces_base: bool = True,
        patches: dict[str, Any] | None = None,
    ) -> None:
        base_m = builder.models.get(base_id)
        v_fc = builder.factions.get(variant_fid)
        if not base_m or not v_fc:
            return
        cloned = {
            **base_m,
            "id": new_id,
            "name": new_name,
            "factionId": variant_fid,
            "rulesVersion": v_fc.get("rulesVersion", base_m.get("rulesVersion", "1.1")),
            "sourcePdf": v_fc.get("sourcePdf", base_m.get("sourcePdf")),
        }
        cloned.pop("isMercenary", None)
        cloned.pop("availableToFactionIds", None)
        cloned.pop("variantOverrides", None)
        if replaces_base:
            cloned["replacesUnitId"] = base_id
        else:
            cloned.pop("replacesUnitId", None)
        if new_id in VERIFIED_BASE_OVERRIDES:
            cloned["base"] = VERIFIED_BASE_OVERRIDES[new_id]
        if new_id in VERIFIED_SILHOUETTE_INCHES:
            cloned["silhouetteHeight"] = VERIFIED_SILHOUETTE_INCHES[new_id]
        if patches:
            cloned.update(patches)
        builder.models[new_id] = cloned

    def set_faction_roster_rules(
        fid: str,
        *,
        excluded: list[str] | None = None,
        promoted_mercs: list[str] | None = None,
        disallow_mercs: bool = False,
    ) -> None:
        if fid not in builder.factions:
            return
        fe = builder.factions[fid]
        if excluded:
            fe["excludedUnitIds"] = list(dict.fromkeys(excluded))
        if promoted_mercs:
            fe["promotedMercenaryIds"] = list(dict.fromkeys(promoted_mercs))
        if disallow_mercs:
            fe["disallowMercenaries"] = True

    # 1. Court of the Seven-Headed Serpent: Sin-scoped Desecrated Saints + Recruitment exclusions & Mercenary promotions
    saint_base = builder.models.get("md_desecratedsaint")
    if saint_base:
        if "ab_totemic" not in (saint_base.get("abilityIds") or []):
            saint_base.setdefault("abilityIds", []).insert(0, "ab_totemic")
        court_sins = [
            ("pride", "Pride", "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride", "ab_demonicaura_pride", "Oppressive Brilliance"),
            ("greed", "Greed", "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed", "ab_demonicaura_greed", "Amass Wealth"),
            ("lust", "Lust", "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust", "ab_demonicaura_lust", "Penetrating Gaze"),
            ("envy", "Envy", "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy", "ab_demonicaura_envy", "Maw of Comparison"),
            ("gluttony", "Gluttony", "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony", "ab_demonicaura_gluttony", "Leeching Presence"),
            ("wrath", "Wrath", "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath", "ab_demonicaura_wrath", "Seething Heat"),
            ("sloth", "Sloth", "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth", "ab_demonicaura_sloth", "Soporific Smog"),
        ]
        for sin_key, sin_title, sin_fid, aura_ab, aura_name in court_sins:
            if aura_ab not in builder.abilities:
                ab_entry: dict[str, Any] = {
                    "id": aura_ab,
                    "name": aura_name,
                    "rulesText": f"{sin_title} Desecrated Saint Demonic Aura ({aura_name}).",
                    "rulesVersion": "1.1",
                    "sourcePdf": court_pdf,
                }
                if aura_ab in VERIFIED_ABILITY_AURAS:
                    ab_entry["aura"] = VERIFIED_ABILITY_AURAS[aura_ab]
                builder.abilities[aura_ab] = ab_entry
            sid = f"md_desecratedsaint_{sin_key}"
            clone_variant_unit(
                "md_desecratedsaint",
                sid,
                f"Desecrated Saint ({sin_title})",
                sin_fid,
                replaces_base=True,
                patches={
                    "abilityIds": ["ab_totemic", aura_ab, "ab_annihilator", "ab_relentless"],
                    **({"limit": "0-2"} if sin_key == "envy" else {}),
                },
            )

    set_faction_roster_rules(
        "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
        excluded=["md_praetor", "md_sorcerer"],
    )
    set_faction_roster_rules(
        "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
        excluded=["md_hunterofthelefthandpath"],
        promoted_mercs=["md_goeticwarlock"],
    )
    set_faction_roster_rules(
        "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
        promoted_mercs=["md_sineater"],
    )

    # 2. Principality of New Antioch Variants (Abyssinia, Papal States, Éire Rangers, Kingdom of Alba)
    abyss_fid = "fc_newantioch_fv_expeditionaryforcesofabyssinia"
    set_faction_roster_rules(abyss_fid, excluded=["md_sniperpriest"])
    clone_variant_unit(
        "md_trenchcleric",
        "md_holywarrior",
        "Holy Warrior",
        abyss_fid,
        replaces_base=False,
        patches={"limit": "0-2"},
    )

    papal_fid = "fc_newantioch_fv_papalstatesinterventionforce"
    tc_base = builder.models.get("md_trenchcleric", {})
    clone_variant_unit(
        "md_trenchcleric",
        "md_trenchcleric_lector",
        "Lector (Trench Cleric)",
        papal_fid,
        replaces_base=True,
        patches={"keywords": list(dict.fromkeys([*(tc_base.get("keywords") or []), "LEADER"]))},
    )

    eire_fid = "fc_newantioch_fv_eirerangers"
    lt_base = builder.models.get("md_lieutenant", {})
    clone_variant_unit(
        "md_lieutenant",
        "md_lieutenant_eire",
        "Lieutenant (Éire Rangers)",
        eire_fid,
        replaces_base=True,
        patches={"keywords": list(dict.fromkeys([*(lt_base.get("keywords") or []), "SKIRMISHER"]))},
    )
    clone_variant_unit(
        "md_trenchcleric",
        "md_trenchcleric_eire",
        "Trench Cleric (Éire Rangers)",
        eire_fid,
        replaces_base=True,
        patches={"limit": "0-2"},
    )

    alba_fid = "fc_newantioch_fv_kingdomofalbaassaultdetachment"
    clone_variant_unit(
        "md_lieutenant",
        "md_lieutenant_alba",
        "Lieutenant (Kingdom of Alba)",
        alba_fid,
        replaces_base=True,
        patches={"keywords": list(dict.fromkeys([*(lt_base.get("keywords") or []), "STRONG"]))},
    )
    clone_variant_unit(
        "md_shocktrooper",
        "md_shocktrooper_alba",
        "Shock Troopers (Kingdom of Alba)",
        alba_fid,
        replaces_base=True,
    )
    clone_variant_unit(
        "md_mechanisedheavyinfantry",
        "md_mechanisedheavyinfantry_alba",
        "Mechanized Heavy Infantry (Kingdom of Alba)",
        alba_fid,
        replaces_base=True,
        patches={"rangedDice": 0, "meleeDice": 1},
    )

    # 3. Trench Pilgrims & Sacred Affliction Sub-Variants
    tenth_fid = "fc_trenchpilgrim_fv_cavalcadeofthetenthplague"
    clone_variant_unit(
        "md_warprophet",
        "md_warprophet_tenthplague",
        "War Prophet (Cavalcade of the Tenth Plague)",
        tenth_fid,
        replaces_base=True,
    )

    meth_fid = "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius"
    set_faction_roster_rules(
        meth_fid,
        excluded=["md_communicant", "md_communicantantitankhunter", "md_mendelistammomonk"],
    )
    clone_variant_unit(
        "md_stigmaticnun",
        "md_stigmaticnun_saintmethodius",
        "Stigmatic Nun (Saint Methodius)",
        meth_fid,
        replaces_base=True,
        patches={"limit": "0-3"},
    )
    clone_variant_unit(
        "md_anchoriteshrine",
        "md_anchoriteshrine_saintmethodius",
        "Anchorite Shrine (Saint Methodius)",
        meth_fid,
        replaces_base=True,
    )

    lazarus_fid = "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus"
    set_faction_roster_rules(
        lazarus_fid,
        excluded=["md_lazaristcommunicant", "md_lazaristcastigator"],
    )
    clone_variant_unit(
        "md_lazaristcastigator",
        "md_leperknight",
        "Leper-Knight",
        lazarus_fid,
        replaces_base=True,
        patches={"limit": "1-3"},
    )

    flock_fid = "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
    aff_shrine_id = next(
        (m["id"] for m in builder.models.values() if m.get("factionId") == "fc_trenchpilgrim_fv_processionofthesacredaffliction" and "anchorite" in m["id"]),
        "md_anchoriteshrine",
    )
    set_faction_roster_rules(flock_fid, excluded=[aff_shrine_id, "md_leperpilgrims"])

    # 4. Sultanate of the Iron Wall Variants
    alamut_fid = "fc_ironsultanate_fv_assassinsofalamut"
    set_faction_roster_rules(
        alamut_fid,
        excluded=[
            "md_yuzbasicaptain",
            "md_jabireanalchemist",
            "md_janissaries",
            "md_lionsofjabir",
            "md_brazenbull",
        ],
    )
    ass_base = builder.models.get("md_sultanateassassin", {})
    clone_variant_unit(
        "md_sultanateassassin",
        "md_masterassassin",
        "Master Assassin",
        alamut_fid,
        replaces_base=False,
        patches={
            "cost": 95,
            "limit": "1",
            "keywords": list(dict.fromkeys([*(ass_base.get("keywords") or []), "LEADER", "TOUGH"])),
        },
    )
    jan_base = builder.models.get("md_janissaries", {})
    clone_variant_unit(
        "md_janissaries",
        "md_dervish",
        "Dervish",
        alamut_fid,
        replaces_base=False,
        patches={
            "limit": "0-4",
            "keywords": [k for k in (jan_base.get("keywords") or []) if k != "STRONG"] + ["IGNORE OFF-HAND WEAPON"],
        },
    )

    def_fid = "fc_ironsultanate_fv_defendersoftheironwall"
    set_faction_roster_rules(
        def_fid,
        excluded=["md_lionsofjabir", "md_yuzbasicaptain", "md_sultanateassassin"],
    )
    clone_variant_unit(
        "md_yuzbasicaptain",
        "md_silahdar",
        "Silahdar",
        def_fid,
        replaces_base=False,
    )
    clone_variant_unit(
        "md_mamlukfaris",
        "md_sipahi",
        "Sipahi Automaton Cavalry",
        def_fid,
        replaces_base=False,
        patches={
            "cost": 110,
            "currency": "ducats",
            "limit": "0-1",
            "keywords": ["SULTANATE", "IGNORE OFF-HAND WEAPON"],
        },
    )

    wisdom_fid = "fc_ironsultanate_fv_houseofwisdom"
    set_faction_roster_rules(
        wisdom_fid,
        excluded=["md_yuzbasicaptain", "md_janissaries", "md_sultanateassassin"],
    )
    clone_variant_unit(
        "md_janissaries",
        "md_faris",
        "Fāris",
        wisdom_fid,
        replaces_base=False,
        patches={"limit": "0-2"},
    )

    # 5. Heretic Legions & Naval Raiders Sub-Variants
    ghosts_fid = "fc_hereticlegion_fv_trenchghosts"
    set_faction_roster_rules(
        ghosts_fid,
        excluded=["md_warwolfassaultbeast", "md_artillerywitch"],
        disallow_mercs=True,
    )
    clone_variant_unit(
        "md_hereticchorister",
        "md_barbedwirebanshee",
        "Barbed Wire Banshee",
        ghosts_fid,
        replaces_base=True,
    )

    avarice_fid = "fc_hereticlegion_fv_knightsofavarice"
    set_faction_roster_rules(avarice_fid, excluded=["md_hereticdeathcommando"])
    clone_variant_unit(
        "md_hereticpriest",
        "md_hereticpriest_avarice",
        "Heretic Priest (Knights of Avarice)",
        avarice_fid,
        replaces_base=True,
    )
    clone_variant_unit(
        "md_artillerywitch",
        "md_artillerywitch_gaswitch",
        "Artillery Witch (Knights of Avarice)",
        avarice_fid,
        replaces_base=True,
    )

    choir_fid = "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir"
    set_faction_roster_rules(
        choir_fid,
        excluded=[
            "md_hereticcaptain",
            "md_abyssalcommando",
            "md_seahag",
            "md_anointedhereticraiders",
        ],
    )

    shoal_fid = "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal"
    naval_wretched_id = next(
        (m["id"] for m in builder.models.values() if m.get("factionId") == "fc_hereticlegion_fv_hereticnavalraiders" and "wretched" in m["id"]),
        "md_wretched_hereticnavalraiders",
    )
    set_faction_roster_rules(
        shoal_fid,
        excluded=["md_drownedchorister", naval_wretched_id, "md_seahag"],
    )

    # 6. Cult of the Black Grail Variants (Dirge of the Lost Hegemon & Great Hunger 1.0.2)
    dirge_fid = "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon"
    set_faction_roster_rules(dirge_fid, excluded=["md_lordoftumors", "md_amalgam"])
    pk_base = builder.models.get("md_plagueknight", {})
    clone_variant_unit(
        "md_plagueknight",
        "md_plagueknight_executor",
        "Executor",
        dirge_fid,
        replaces_base=False,
        patches={
            "cost": 80,
            "limit": "1",
            "rangedDice": 1,
            "keywords": list(dict.fromkeys([*(pk_base.get("keywords") or []), "LEADER", "TOUGH"])),
        },
    )
    clone_variant_unit(
        "md_grailthrall",
        "md_grailthrall_bereaved",
        "Bereaved",
        dirge_fid,
        replaces_base=True,
        patches={"cost": 35, "rangedDice": 0},
    )

    hunger_fid = "fc_cultoftheblackgrail_fv_thegreathunger"
    set_faction_roster_rules(
        hunger_fid,
        excluded=[
            "md_lordoftumors",
            "md_corpseguard",
            "md_grailthrall",
            "md_heraldofbeelzebub",
            "md_amalgam",
        ],
    )
    clone_variant_unit(
        "md_plagueknight",
        "md_plagueknight_butcherknight",
        "Butcher Knight",
        hunger_fid,
        replaces_base=True,
        patches={"limit": "0-2"},
    )
    clone_variant_unit(
        "md_corpseguard",
        "md_corpseguard_husk",
        "Desiccated Husk",
        hunger_fid,
        replaces_base=False,
        patches={"limit": "0-2"},
    )
    clone_variant_unit(
        "md_ravenous",
        "md_grailthrall_cradle_hunger",
        "Cradle Thrall",
        hunger_fid,
        replaces_base=False,
        patches={"limit": "0-3"},
    )
    lot_base = builder.models.get("md_lordoftumors", {})
    clone_variant_unit(
        "md_lordoftumors",
        "md_lordoftumors_hunger",
        "Great Maw",
        hunger_fid,
        replaces_base=False,
        patches={
            "limit": "0-1",
            "keywords": [k for k in (lot_base.get("keywords") or []) if k != "LEADER"],
        },
    )


# ============================================================================
# 10. Step 2.3 Automated Canary Validation (Must Pass Before Writing JSON)
# ============================================================================

def validate_canaries(catalog: dict[str, Any]) -> None:
    eq = catalog["equipment"]
    md = catalog["models"]
    fc = catalog["factions"]
    up = catalog["upgrades"]

    def assert_eq(cond: bool, msg: str) -> None:
        if not cond:
            raise AssertionError(f"[CANARY FAILED] {msg}")

    # 1. Core & Court Battlekit costs, currencies, keywords & stipulations
    helmet = eq.get("eq_combathelmet")
    assert_eq(helmet is not None, "Combat Helmet missing")
    assert_eq(helmet.get("cost") == 5 and helmet.get("currency") == "ducats", f"Combat Helmet cost={helmet.get('cost')} {helmet.get('currency')}")
    assert_eq("NEGATE SHRAPNEL" in (helmet.get("keywords") or []), f"Combat Helmet keywords={helmet.get('keywords')}")
    assert_eq(any("headgear" in s.lower() for s in (helmet.get("stipulations") or [])), f"Combat Helmet stipulations={helmet.get('stipulations')}")

    reinf = eq.get("eq_reinforcedarmour")
    assert_eq(reinf is not None, "Reinforced Armour missing")
    assert_eq(reinf.get("cost") == 40 and reinf.get("currency") == "ducats", f"Reinforced Armour cost={reinf.get('cost')} {reinf.get('currency')}")
    assert_eq("-2 INJURY MODIFIER" in (reinf.get("keywords") or []), f"Reinforced Armour keywords={reinf.get('keywords')}")

    vessel = eq.get("eq_chthonicvessel")
    assert_eq(vessel is not None and vessel.get("cost") == 1 and vessel.get("currency") == "glory", f"Chthonic Vessel={vessel}")

    tchain = eq.get("eq_tormentorchain")
    assert_eq(tchain is not None and tchain.get("cost") == 3 and tchain.get("currency") == "glory", f"Tormentor Chain={tchain}")

    imflail = eq.get("eq_ironmaidenflail")
    assert_eq(imflail is not None and imflail.get("cost") == 4 and imflail.get("currency") == "glory", f"Iron Maiden Flail={imflail}")

    # 2. Court base units
    praetor = md.get("md_praetor")
    assert_eq(
        praetor is not None
        and praetor.get("cost") == 115
        and praetor.get("currency") == "ducats"
        and praetor.get("base") == {"kind": "round", "mm": 50}
        and praetor.get("movement") == 8
        and praetor.get("movementType") == "flying"
        and praetor.get("fly") is True
        and praetor.get("rangedDice") == 3
        and praetor.get("meleeDice") == 3
        and praetor.get("armour") == 0,
        f"Praetor mismatch: {praetor}",
    )

    sorcerer = md.get("md_sorcerer")
    assert_eq(
        sorcerer is not None
        and sorcerer.get("cost") == 85
        and sorcerer.get("currency") == "ducats"
        and sorcerer.get("base") == {"kind": "round", "mm": 50}
        and sorcerer.get("movement") == 6
        and sorcerer.get("movementType") == "flying"
        and sorcerer.get("fly") is True
        and sorcerer.get("rangedDice") == 1
        and sorcerer.get("meleeDice") == 1,
        f"Sorcerer mismatch: {sorcerer}",
    )

    hknight = md.get("md_hellknight")
    ii_armour = eq.get("eq_infernalironarmour")
    assert_eq(
        hknight is not None
        and hknight.get("cost") == 100
        and hknight.get("currency") == "ducats"
        and hknight.get("base") == {"kind": "round", "mm": 40}
        and hknight.get("rangedDice") == 0
        and hknight.get("meleeDice") == 2
        and hknight.get("armour") == -2
        and "eq_infernalironarmour" in (hknight.get("innateEquipment") or [])
        and ii_armour is not None
        and "IMPERVIOUS" in (ii_armour.get("keywords") or []),
        f"Hell Knight / Infernal Iron Armour mismatch: {hknight} / {ii_armour}",
    )

    hunter = md.get("md_hunterofthelefthandpath")
    sloth_id = "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
    hunter_sloth_ov = (hunter or {}).get("variantOverrides", {}).get(sloth_id)
    assert_eq(
        hunter is not None
        and hunter.get("cost") == 110
        and hunter.get("currency") == "ducats"
        and hunter.get("base") == {"kind": "round", "mm": 32}
        and hunter_sloth_ov is not None
        and hunter_sloth_ov.get("cost") == 5
        and hunter_sloth_ov.get("currency") == "glory",
        f"Hunter / Sloth 5 Glory override mismatch: {hunter}",
    )

    wretched = md.get("md_wretched")
    assert_eq(
        wretched is not None
        and wretched.get("cost") == 20
        and wretched.get("currency") == "ducats"
        and wretched.get("base") == {"kind": "round", "mm": 25},
        f"Wretched mismatch: {wretched}",
    )

    locust = md.get("md_pitlocust")
    assert_eq(
        locust is not None
        and locust.get("cost") == 90
        and locust.get("currency") == "ducats"
        and locust.get("base") == {"kind": "oval", "widthMm": 30, "lengthMm": 60},
        f"Pit Locust mismatch: {locust}",
    )

    yoke = md.get("md_yokefiend")
    assert_eq(
        yoke is not None
        and yoke.get("cost") == 35
        and yoke.get("currency") == "ducats"
        and yoke.get("base") == {"kind": "round", "mm": 32},
        f"Yoke Fiend mismatch: {yoke}",
    )

    saint = md.get("md_desecratedsaint")
    assert_eq(
        saint is not None
        and saint.get("cost") == 140
        and saint.get("currency") == "ducats"
        and saint.get("base") == {"kind": "round", "mm": 60}
        and saint.get("armour") == -3,
        f"Desecrated Saint mismatch: {saint}",
    )

    # 3. Sloth items & Variant Overrides (Sloth, Pride, Envy)
    dmatch = eq.get("eq_desidianmatchlock")
    assert_eq(
        dmatch is not None
        and dmatch.get("cost") == 10
        and dmatch.get("currency") == "ducats"
        and dmatch.get("range") == '12"/Melee'
        and dmatch.get("meleeCapable") is True
        and "PISTOL" in (dmatch.get("keywords") or []),
        f"Desidian Matchlock mismatch: {dmatch}",
    )

    lytos = eq.get("eq_floweroflytos")
    assert_eq(lytos is not None and lytos.get("cost") == 10 and lytos.get("currency") == "ducats", f"Flower of Lytos={lytos}")

    balak = eq.get("eq_shroudofbalak")
    assert_eq(
        balak is not None
        and balak.get("cost") == 50
        and balak.get("currency") == "ducats"
        and "TOUGH" in (balak.get("keywords") or []),
        f"Shroud of Balak mismatch: {balak}",
    )

    rope = eq.get("eq_iscariotsrope")
    assert_eq(rope is not None and rope.get("cost") == 2 and rope.get("currency") == "glory", f"Iscariot's Rope={rope}")

    # Sloth Armoury overrides: Ophidian Rifle removes 'ELITE only, Limit: 3'; HEAVY -> CUMBERSOME rule
    sloth_fc = fc.get(sloth_id)
    assert_eq(sloth_fc is not None, "Sloth faction missing")
    sloth_oph = next((a for a in (sloth_fc.get("armoury") or []) if a["itemId"] == "eq_ophidianrifle"), None)
    base_court_oph = next(
        (a for a in (fc["fc_courtofthesevenheadedserpent"].get("armoury") or []) if a["itemId"] == "eq_ophidianrifle"),
        None,
    )
    assert_eq(
        base_court_oph is not None
        and base_court_oph.get("limit") == 3
        and any("elite only" in s.lower() for s in base_court_oph.get("stipulations", []))
        and sloth_oph is not None
        and sloth_oph.get("cost") == 25
        and sloth_oph.get("limit") is None
        and sloth_oph.get("stipulations") == [],
        f"Ophidian Rifle base vs Sloth override mismatch: base={base_court_oph}, sloth={sloth_oph}",
    )
    assert_eq(
        any(
            r.get("ifHasKeyword") == "HEAVY" and "CUMBERSOME" in (r.get("addKeywords") or [])
            for r in (sloth_fc.get("globalBattlekitRules") or [])
        ),
        f"Sloth HEAVY -> CUMBERSOME rule missing: {sloth_fc.get('globalBattlekitRules')}",
    )

    # Pride Armoury override: Troop Flag = 10 Ducats for ELITE or Desecrated Saint only
    pride_fc = fc.get("fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride")
    pride_flag = next((a for a in (pride_fc.get("armoury") or []) if a["itemId"] == "eq_troopflag"), None)
    assert_eq(
        pride_flag is not None
        and pride_flag.get("cost") == 10
        and pride_flag.get("currency") == "ducats"
        and any("desecrated saint" in s.lower() for s in pride_flag.get("stipulations", [])),
        f"Pride Troop Flag override mismatch: {pride_flag}",
    )

    # Envy Armoury override: Iron Maiden Flail = 40 Ducats + FIRE, INNATE for Desecrated Saints
    envy_fc = fc.get("fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy")
    envy_flail = next((a for a in (envy_fc.get("armoury") or []) if a["itemId"] == "eq_ironmaidenflail"), None)
    saint_flail_ov = next(
        (ov for ov in (envy_flail or {}).get("unitOverrides", []) if "Desecrated Saint" in ov.get("forUnits", [])),
        None,
    )
    assert_eq(
        saint_flail_ov is not None
        and saint_flail_ov.get("cost") == 40
        and saint_flail_ov.get("currency") == "ducats"
        and "FIRE" in (saint_flail_ov.get("addedKeywords") or [])
        and "INNATE" in (saint_flail_ov.get("addedKeywords") or []),
        f"Envy Iron Maiden Flail Saint override mismatch: {envy_flail}",
    )

    # 4. Core Grenades include FUMBLE + exact Gas Grenades keywords
    for gid in ("eq_grenades", "eq_gasgrenades", "eq_incendiarygrenades", "eq_molotovcocktail"):
        g = eq.get(gid)
        assert_eq(g is not None and "FUMBLE" in (g.get("keywords") or []), f"Grenade {gid} missing FUMBLE: {g}")

    gas_g = eq["eq_gasgrenades"]
    expected_gas_kws = [
        "-1 INJURY DICE",
        "ASSAULT",
        'BLAST 3"',
        "FUMBLE",
        "GAS",
        "IGNORE ARMOUR",
        "IGNORE COVER",
        "IGNORE LONG RANGE",
    ]
    assert_eq(
        gas_g.get("range") == '8"' and gas_g.get("rangeInches") == 8 and gas_g.get("keywords") == expected_gas_kws,
        f"Gas Grenades mismatch: range={gas_g.get('range')} keywords={gas_g.get('keywords')}",
    )

    # Standard Shotgun v1.1 RAW: 12" Ranged, 2-Handed, strictly ["+1 DICE", "SHOTGUN"] (NO ASSAULT)
    shotgun = eq.get("eq_shotgun")
    assert_eq(
        shotgun is not None
        and shotgun.get("category") == "ranged"
        and shotgun.get("rangeInches") == 12
        and shotgun.get("keywords") == ["+1 DICE", "SHOTGUN"]
        and "ASSAULT" not in (shotgun.get("keywords") or []),
        f"Standard Shotgun mismatch: {shotgun}",
    )
    assert_eq(
        up["up_goetic_sloth_charmofacedia"].get("factionId") == sloth_id
        and up["up_goetic_burninginferno"].get("factionId") == "fc_courtofthesevenheadedserpent",
        f"Goetic factionId scoping mismatch: acedia={up['up_goetic_sloth_charmofacedia']}",
    )
    for fid_chk, f_chk in fc.items():
        for arm_chk in f_chk.get("armoury") or []:
            assert_eq(
                "|" not in arm_chk["name"] and len(arm_chk["itemId"]) <= 48,
                f"Malformed armoury entry in {fid_chk}: {arm_chk}",
            )
    binf = up.get("up_goetic_burninginferno") or up.get("up_burninginferno")
    scaling = (binf or {}).get("sinScaling") or {}
    assert_eq(
        binf is not None
        and scaling.get("1", {}).get("keywords") == ['BLAST 1"', "FIRE", "SCATTER"]
        and scaling.get("2", {}).get("keywords") == ["ARMOUR PIERCING", 'BLAST 2"', "FIRE", "SCATTER"]
        and scaling.get("3", {}).get("keywords") == ["ARMOUR PIERCING", 'BLAST 3"', "FIRE", "SCATTER"]
        and "IGNORE ARMOUR" in (scaling.get("3", {}).get("conditionalKeywords") or []),
        f"Burning Inferno scaling mismatch: {binf}",
    )

    # 6. Quarantine & Multi-Level Inheritance Check
    for fid_chk, f_chk in fc.items():
        ext_id = f_chk.get("extends")
        if ext_id is not None:
            assert_eq(ext_id in fc, f"Faction {fid_chk} extends non-existent parent {ext_id}")

    naval_fc = next((f for f in fc.values() if "naval" in f["id"]), None)
    prussia_fc = next((f for f in fc.values() if "freestateofprussia" in f["id"] and f.get("sourcePdf")), None)
    affliction_fc = next((f for f in fc.values() if f["id"] == "fc_trenchpilgrim_fv_processionofthesacredaffliction"), None)
    assert_eq(naval_fc is not None and naval_fc.get("extends") == "fc_hereticlegion", f"Naval Raiders extends mismatch: {naval_fc}")
    assert_eq(prussia_fc is not None and prussia_fc.get("extends") == "fc_newantioch", f"Prussia extends mismatch: {prussia_fc}")
    assert_eq(affliction_fc is not None and affliction_fc.get("extends") == "fc_trenchpilgrim", f"Sacred Affliction extends mismatch: {affliction_fc}")

    gh_fc = next((f for f in fc.values() if norm_key(f["name"]) == "the great hunger"), None)
    rb_fc = next((f for f in fc.values() if norm_key(f["name"]) == "the red brigade"), None)
    assert_eq(
        gh_fc is not None and gh_fc.get("rulesVersion") == "1.0.2" and gh_fc.get("extends") == "fc_cultoftheblackgrail",
        f"Great Hunger 1.0.2 quarantine mismatch: {gh_fc}",
    )
    assert_eq(
        rb_fc is not None and rb_fc.get("rulesVersion") == "1.0.2" and rb_fc.get("extends") == "fc_newantioch",
        f"Red Brigade 1.0.2 quarantine mismatch: {rb_fc}",
    )
    # Shared core v1.1 items referenced in 1.0.2 books MUST remain rulesVersion == "1.1"
    for shared_eid in ("eq_combathelmet", "eq_reinforcedarmour", "eq_shotgun", "eq_molotovcocktail", "eq_grenades"):
        assert_eq(
            eq[shared_eid].get("rulesVersion") == "1.1",
            f"1.0.2 quarantine violated on {shared_eid}: {eq[shared_eid].get('rulesVersion')}",
        )

    # 7. Zero Legacy Ghost Entries, Variant Scoping & Mercenary Separation Checks
    for fid_chk, f_chk in fc.items():
        assert_eq(bool(f_chk.get("sourcePdf")), f"Ghost faction without sourcePdf: {fid_chk}")
    for mid_chk, m_chk in md.items():
        assert_eq(bool(m_chk.get("sourcePdf")), f"Ghost model without sourcePdf: {mid_chk}")

    for bfid in (
        "fc_newantioch_fv_kingdomofalbaassaultdetatchment",
        "fc_ironsultanate_fv_fidaiofalamut",
        "fc_newantioch_fc_stortruppenofthefreestateofprussia",
    ):
        assert_eq(bfid not in fc, f"Legacy ghost faction still present: {bfid}")

    for bmid in (
        "md_wretched_court",
        "md_shocktroopers",
        "md_yeoman_survivor",
        "md_lieutenant_fv_eirerangers",
        "md_lieutenant_fv_kingdomofalbaassaultdetachment",
    ):
        assert_eq(bmid not in md, f"Legacy ghost model still present: {bmid}")

    assert_eq(
        md["md_desecratedsaint_sloth"].get("factionId") == sloth_id
        and md["md_desecratedsaint_sloth"].get("replacesUnitId") == "md_desecratedsaint",
        f"Sloth Saint scoping mismatch: {md['md_desecratedsaint_sloth']}",
    )
    assert_eq(
        "md_praetor" in (envy_fc.get("excludedUnitIds") or [])
        and "md_sorcerer" in (envy_fc.get("excludedUnitIds") or []),
        f"Envy exclusions missing Praetor/Sorcerer: {envy_fc.get('excludedUnitIds')}",
    )
    greed_fc = fc["fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed"]
    assert_eq(
        "md_hunterofthelefthandpath" in (greed_fc.get("excludedUnitIds") or [])
        and "md_goeticwarlock" in (greed_fc.get("promotedMercenaryIds") or []),
        f"Greed exclusions/promotions mismatch: {greed_fc}",
    )
    for merc_id in ("md_sineater", "md_observer", "md_goeticwarlock", "md_scriptureguardian"):
        assert_eq(
            md[merc_id].get("isMercenary") is True and "factionId" not in md[merc_id],
            f"Mercenary {merc_id} leaked factionId: {md[merc_id]}",
        )


# ============================================================================
# 11. Main Entrypoint
# ============================================================================

def sort_dict(d: dict[str, Any]) -> dict[str, Any]:
    return {k: d[k] for k in sorted(d.keys())}


def main() -> int:
    if not REF_DIR.is_dir():
        print(f"[ERROR] Missing references directory: {REF_DIR}", file=sys.stderr)
        return 1

    constants = read_json(CONSTANTS_PATH)
    builder = CatalogBuilder(str(constants["id"]))

    # Dynamically discover & classify all PDFs in references/
    pdf_files = sorted(REF_DIR.glob("*.pdf"), key=lambda p: p.name.lower())
    classified: list[tuple[int, Path, str, str | None, str]] = []
    for pdf_path in pdf_files:
        pnum, rver, parent_fid, title = detect_pdf_classification(pdf_path)
        classified.append((pnum, pdf_path, rver, parent_fid, title))

    # Deterministic 4-pass execution order (Court first within Pass 2, Mercenaries last in Pass 2)
    def pass_sort_key(item: tuple[int, Path, str, str | None, str]) -> tuple[int, int, str]:
        pnum, path, _, _, title = item
        sub_order = 0
        if pnum == 2:
            if "court" in path.name.lower():
                sub_order = 0
            elif title == "Mercenaries":
                sub_order = 2
            else:
                sub_order = 1
        return (pnum, sub_order, path.name.lower())

    classified.sort(key=pass_sort_key)

    for pnum, pdf_path, rver, parent_fid, title in classified:
        if pnum == 1:
            ingest_pass1_rulebook(builder, pdf_path)
        else:
            ingest_compendium_pdf(
                builder,
                pdf_path,
                pass_num=pnum,
                rules_version=rver,
                parent_faction_id=parent_fid,
                primary_faction_name=title,
            )

    apply_post_ingestion_links_and_saints(builder)

    catalog = {
        "rulesetId": builder.ruleset_id,
        "factions": sort_dict(builder.factions),
        "models": sort_dict(builder.models),
        "equipment": sort_dict(builder.equipment),
        "abilities": sort_dict(builder.abilities),
        "upgrades": sort_dict(builder.upgrades),
        "advancements": sort_dict(builder.advancements),
        "injuries": sort_dict(builder.injuries),
        "keywords": sort_dict(builder.keywords),
    }

    # Automated Canary Validation BEFORE writing catalog.json
    validate_canaries(catalog)

    OUTPUT_PATH.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    size_kb = OUTPUT_PATH.stat().st_size / 1024.0

    print(f"[build_catalog.py] ALL CANARY ASSERTIONS PASSED.")
    print(f"[build_catalog.py] Wrote {OUTPUT_PATH.relative_to(ROOT_DIR)} ({size_kb:.1f} KB)")
    print(
        f"[build_catalog.py] Totals: factions={len(catalog['factions'])}, "
        f"models={len(catalog['models'])}, equipment={len(catalog['equipment'])}, "
        f"abilities={len(catalog['abilities'])}, upgrades={len(catalog['upgrades'])}, "
        f"advancements={len(catalog['advancements'])}, injuries={len(catalog['injuries'])}, "
        f"keywords={len(catalog['keywords'])}"
    )
    print("\nPer-PDF Ingestion Summary:")
    print(f"  {'Pass':<5} {'Ver':<6} {'PDF':<55} {'Lists':>5} {'Units':>5} {'Items':>5} {'KWs':>4}")
    print("  " + "-" * 89)
    for row in builder.pdf_stats:
        print(
            f"  P{row['pass']:<4} {row['version']:<6} {row['pdf']:<55} "
            f"{row['factions']:>5} {row['units']:>5} {row['items']:>5} {row['keywords']:>4}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
