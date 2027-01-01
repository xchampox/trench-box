import { formatSignedInches } from "../../engine/canvas";
import {
  clampArmourMod,
  clampInt,
  formatSignedInt,
  MAX_DICE_MOD,
  MIN_DICE_MOD,
} from "../../engine/dice";
import {
  formatAuraRadiiInput,
  getEffectiveSilhouetteHeight,
  getTopmostTerrainAtPoint,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  parseAuraRadiiInput,
} from "../../engine/geometry";
import type { EngineStore } from "../../engine/state";
import type {
  MatchState,
  RulesetCatalog,
  UnitCombatStats,
  UnitLoadoutEntryRef,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  classifyUnitUnscriptedNotices,
  type UnscriptedNotice,
} from "../../importers/trenchCompanion";
import {
  computeGreatWarUnitBounty,
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  evaluateMove,
  formatFireteamShortTag,
  isAmmunitionModifierKeyword,
  listSubfactionGrantedUnitAbilities,
  resolveBaseArchetypeModelId,
  resolveCatalogModel,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveEquipmentActionGrant,
  resolveEquipmentDetails,
  resolveKeywordRefFromLabel,
  resolveMergedFactionArmouryEntries,
  resolveRuleEntryDetails,
  resolveUnitEffectiveFactionId,
  resolveUnitToughStatus,
  shouldHideUndeadFortitude,
  stripTrailingArtistInitialToken,
  unitHasActiveSacrificialLamb,
  unitHasAnyGoeticPower,
} from "../../rulesets/v1_0";
import {
  mountUnitLoadoutEditor,
  type LoadoutEditorUIState,
} from "../loadoutEditor";
import {
  bindBlurOnEnter,
  escapeHtml,
  EXTRA_DISPLAY_STATUS_LABELS,
  formatCompactBaseLabel,
  formatStatusFlagPillLabel,
  INLINE_MARKER_SHORT_LABELS,
  QUICK_Z_PILLS,
  setInputValueIfUnfocused,
  type InheritedWarbandRuleEntry,
  type RightSidebarCallbacks,
} from "./types";

const TAXONOMY_UNIT_KEYWORDS: ReadonlySet<string> = new Set([
  "HERETIC",
  "SULTANATE",
  "NEW ANTIOCH",
  "PILGRIM",
  "THE COURT",
  "BLACK GRAIL",
  "MERCENARY",
  "ELITE",
  "LEADER",
  "UNPROMOTABLE",
  "LIMITED POTENTIAL",
  "✦ GOETIC",
]);

const UNSCRIPTED_UNIT_EFFECT_KEYWORDS: Readonly<Record<string, string>> = {
  SKIRMISHER:
    "SKIRMISHER (⚠ v0.1): Reactive skirmish reposition on enemy Charge is tracked manually in v0.1.",
  MINED:
    "MINED (⚠ v0.1): Minefield trigger effects are tracked manually in v0.1.",
  DEPLOYABLE:
    "DEPLOYABLE (⚠ v0.1): Deployable battlefield emplacement rules are tracked manually in v0.1.",
};

const KEYWORD_GLOSSARY_TOOLTIPS: Readonly<Record<string, string>> = {
  FIRETEAM:
    "FIRETEAM: Paired with 1 partner (max 1 Fireteam/model). Both may Activate simultaneously, interleaving ACTIONS freely; if either Activation ends early, both end.",
  TOUGH:
    "TOUGH: First Out of Action Injury result each game becomes Down instead (then TOUGH is spent).",
  STRONG:
    "STRONG: Ignores HEAVY penalties on weapons (implies NEGATE HEAVY) and may wield 1 HEAVY weapon in 1 hand.",
  "NEGATE HEAVY":
    "NEGATE HEAVY: Ignores HEAVY movement/shooting restrictions and Charge roll penalties.",
  DEMONIC:
    "DEMONIC: Immune to FIRE (implies NEGATE FIRE); Court DEMONIC models generate and spend SIN MARKERS.",
  FEAR: "FEAR: Opposing melee attacks suffer -1 DICE unless attacker has NEGATE FEAR (also grants NEGATE FEAR).",
  "NEGATE FEAR": "NEGATE FEAR: Immune to FEAR penalties in melee.",
  "NEGATE FIRE": "NEGATE FIRE: Ignores extra BLOOD MARKERS placed by FIRE attacks and hazards.",
  "NEGATE GAS": "NEGATE GAS: Ignores extra BLOOD MARKERS placed by GAS attacks and hazards.",
  "NEGATE SHRAPNEL":
    "NEGATE SHRAPNEL: Ignores extra BLOOD MARKERS placed by SHRAPNEL attacks and hazards.",
  "NEGATE DIFFICULT TERRAIN":
    "NEGATE DIFFICULT TERRAIN: Moves through Difficult Terrain without halving movement.",
  "NEGATE DANGEROUS TERRAIN":
    "NEGATE DANGEROUS TERRAIN: Ignores Dangerous Terrain hazard rolls.",
  "NEGATE CUMBERSOME":
    "NEGATE CUMBERSOME: Ignores CUMBERSOME two-hand/shield restrictions.",
  "NEGATE MINED": "NEGATE MINED: Safely traverses MINED terrain.",
  FLYING:
    "FLYING: Measures movement diagonally through the air and ignores ground obstacles and falling.",
  INFILTRATOR:
    'INFILTRATOR: May deploy anywhere on the battlefield outside 8" of enemy models.',
  "IGNORE OFF-HAND WEAPON":
    "IGNORE OFF-HAND WEAPON: Suffers no -1 DICE penalty when attacking with an Off-Hand melee weapon.",
  "IGNORE DEFENDED OBSTACLE":
    "IGNORE DEFENDED OBSTACLE: Suffers no -1 DICE melee penalty when charging across a Defended Obstacle.",
  "IGNORE COVER": "IGNORE COVER: Target does not receive -1 DICE from Cover.",
  "IGNORE LONG RANGE":
    "IGNORE LONG RANGE: Suffers no -1 DICE penalty at over half weapon range.",
  GOLEM:
    "GOLEM: Out of Action becomes Down unless caused by a Bloodbath; cannot remove Blood Markers or gain TOUGH.",
  ARTIFICIAL:
    "ARTIFICIAL: Artificial Takwin/construct model (eligible for 'Ilm al-Mīzān; cannot use Elixir of Al-Khidr).",
  CRITICAL: "CRITICAL: Critical Hit (12+) adds +2 INJURY DICE instead of +1.",
  DEADLY: "DEADLY: Rolls 3D6 on the Injury Table instead of 2D6.",
  CUMBERSOME: "CUMBERSOME: Requires both hands even if the bearer has STRONG.",
  HEAVY:
    "HEAVY: Cannot Move/Dash and Shoot in the same Activation (unless STRONG); limits Charge bonus to D3\".",
  ASSAULT:
    "ASSAULT: May Shoot and still Charge or Fight in the same Activation.",
  PISTOL:
    "PISTOL: May be fired as a Ranged Attack in Melee (within 1\") and counts as 1-Handed.",
  SHOTGUN:
    "SHOTGUN: Long Range imposes -1 INJURY DICE instead of -1 DICE to Hit.",
  SCATTER:
    'SCATTER: On a missed roll (not Fumble), scatters (7 - roll)" in a legal LoS direction chosen by the opponent.',
  FUMBLE:
    "FUMBLE: On a roll of 2 or less, the attack misfires and hits the attacker instead.",
  IMPERVIOUS:
    "IMPERVIOUS: Armour modifier cannot be bypassed by IGNORE ARMOUR.",
  "ARMOUR PIERCING":
    "ARMOUR PIERCING: Reduces target's effective negative Armour modifier by +1 (cannot go above 0).",
  "IGNORE ARMOUR":
    "IGNORE ARMOUR: Ignores target's non-IMPERVIOUS armour modifiers.",
  SHRAPNEL:
    "SHRAPNEL: Places +1 extra BLOOD MARKER after the Injury Roll (even on No Effect) unless target has NEGATE SHRAPNEL.",
  GAS: "GAS: Places +1 extra BLOOD MARKER after the Injury Roll (even on No Effect) unless target has NEGATE GAS.",
  FIRE: "FIRE: Places +1 extra BLOOD MARKER after the Injury Roll (even on No Effect) unless target has NEGATE FIRE.",
  RISKY:
    "RISKY: Failing this Success Roll immediately ends the model's Activation.",
  RELOAD:
    "RELOAD: Immediately ends the model's Activation after resolving this attack.",
  CONSUMABLE: "CONSUMABLE: Single-use Battlekit item.",
  LEADER: "LEADER: Friendly models may use this model's Leader aura/command rules.",
  ELITE: "ELITE: Elite Warband member (counts for Elite limits, Trauma, and ELITE-targeted rules).",
  UNPROMOTABLE: "UNPROMOTABLE: Cannot be promoted to ELITE in a campaign.",
  "LIMITED POTENTIAL":
    "LIMITED POTENTIAL: Campaign advancement restrictions apply.",
  MERCENARY:
    "MERCENARY: Hired mercenary; does not inherit Warband-wide special rules unless noted.",
  BLOCK: "BLOCK: Opposing melee attacks against this model suffer -1 DICE.",
  COVER: "COVER: Ranged attacks targeting this model suffer -1 DICE.",
  "SHIELD COMBO":
    "SHIELD COMBO: May be wielded alongside a Shield even if 2-Handed.",
  FLAMETHROWER:
    "FLAMETHROWER: Auto-hits without a Success Roll (FIRE, IGNORE ARMOUR).",
  "INFECTION MARKERS":
    "INFECTION MARKERS: Places growing INFECTION MARKERS instead of standard BLOOD MARKERS.",
};

function resolveKeywordGlossaryTooltip(raw: string): string {
  const cleaned = stripTrailingArtistInitialToken(raw).trim();
  const up = cleaned.toUpperCase();
  if (UNSCRIPTED_UNIT_EFFECT_KEYWORDS[up]) {
    return UNSCRIPTED_UNIT_EFFECT_KEYWORDS[up];
  }
  if (KEYWORD_GLOSSARY_TOOLTIPS[up]) {
    return KEYWORD_GLOSSARY_TOOLTIPS[up];
  }
  if (/^BLAST\s+\d/i.test(up)) {
    return `${cleaned}: Hits all models within the blast radius (and friendlies within 1" of hit enemies).`;
  }
  if (/^REGENERATE\s+\d/i.test(up)) {
    return `${cleaned}: Removes that many BLOOD MARKERS at the start of this model's Activation.`;
  }
  if (/^AUTOMATIC\s+\d/i.test(up)) {
    return `${cleaned}: Makes multiple sequential Ranged Attacks in one Shoot ACTION.`;
  }
  if (/^CLEAVE\s+\d/i.test(up)) {
    return `${cleaned}: Makes multiple sequential Melee Attacks in one Fight ACTION.`;
  }
  if (/^BLESSED\s*\(?\d/i.test(up)) {
    return `${cleaned}: Starts the game with BLESSING MARKER(s).`;
  }
  if (/^AMMUNITION\s*\(/i.test(up)) {
    return `${cleaned}: Confers this weapon modifier when loaded into an eligible Ranged Weapon.`;
  }
  return `${cleaned} keyword`;
}

type PlayModeBattlekitBucket =
  | "Ranged"
  | "Melee"
  | "Grenades"
  | "Armour & Shields"
  | "Equipment";

const PLAY_MODE_BATTLEKIT_ORDER: readonly PlayModeBattlekitBucket[] = [
  "Ranged",
  "Melee",
  "Grenades",
  "Armour & Shields",
  "Equipment",
];

function classifyPlayModeBattlekitBucket(det: {
  category: string;
  name: string;
  rangeLabel: string | null;
}): PlayModeBattlekitBucket {
  const cat = det.category.trim().toLowerCase();
  if (cat === "grenade" || /\bgrenade\b/i.test(det.name)) return "Grenades";
  if (
    cat === "armour" ||
    cat === "armor" ||
    cat === "shield" ||
    /\b(armour|armor|shield|buckler)\b/i.test(det.name)
  ) {
    return "Armour & Shields";
  }
  if (cat === "ranged") return "Ranged";
  if (cat === "melee") return "Melee";
  if (det.rangeLabel && det.rangeLabel.toLowerCase() !== "melee") {
    return "Ranged";
  }
  if (det.rangeLabel && det.rangeLabel.toLowerCase() === "melee") {
    return "Melee";
  }
  return "Equipment";
}

function isDummyGoeticPowerPlaceholder(ref: UnitLoadoutEntryRef): boolean {
  const lowId = ref.id.trim().toLowerCase();
  if (lowId === "ab_goeticpower" || lowId === "ab_goeticpowers") return true;
  const normName = ref.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return normName === "goetic power" || normName === "goetic powers";
}

function normalizeRuleDedupeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\baction\b/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

/**
 * Resolves active inherited warband/variant rules that apply to a non-`MERCENARY` unit so
 * warband-wide mechanics (`Fast as Lightning`, `Mounting Madness`, `A Wretched Chorus`,
 * `Feeding Frenzy`, `Chosen Sons`, `Undead Horror`, `Semi-corporeal`, `Slow and Creeping`,
 * `Preserve the Loot`, `Masters of the Grenade`, Court Chair passives, Black Grail, Sultanate,
 * and New Antioch variant rules) are visibly badged `Warband` in `RightSidebar` and deduplicated
 * against the unit's own `abilities` & `upgrades`.
 */
export function resolveUnitInheritedWarbandRules(
  state: MatchState,
  catalog: RulesetCatalog,
  profile: UnitProfile
): InheritedWarbandRuleEntry[] {
  const effectiveFactionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
    profile
  );
  if (!effectiveFactionId) return [];

  const effKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );
  if (effKws.has("MERCENARY")) return [];

  const baseModelId = (
    resolveBaseArchetypeModelId(catalog, profile) ?? ""
  ).toLowerCase();
  const rawModelId = (profile.modelId ?? "").toLowerCase();
  const eqIds = new Set(
    (profile.loadout?.equipment ?? []).map((e) => e.id.toLowerCase())
  );
  const upIds = new Set([
    ...(profile.loadout?.upgrades ?? []).map((u) => u.id.toLowerCase()),
    ...(profile.purchasedUpgrades ?? []).map((u) => u.toLowerCase()),
  ]);

  // Build faction lineage from child variant -> parent faction(s)
  const factionChain: string[] = [];
  let cursor: string | undefined = effectiveFactionId;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    factionChain.push(cursor);
    const fDef = catalog.factions[cursor] as
      | { parentId?: string; extends?: string }
      | undefined;
    cursor = fDef?.parentId ?? fDef?.extends;
  }
  const hasFactionInChain = (fid: string): boolean =>
    factionChain.includes(fid);

  // Dedupe against unit's own listed abilities & upgrades
  const existingKeys = new Set<string>();
  for (const ab of profile.loadout?.abilities ?? []) {
    existingKeys.add(normalizeRuleDedupeKey(ab.name));
    existingKeys.add(normalizeRuleDedupeKey(ab.id.replace(/^ab_/, "")));
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    existingKeys.add(normalizeRuleDedupeKey(up.name));
    existingKeys.add(normalizeRuleDedupeKey(up.id.replace(/^(up|ab)_/, "")));
  }

  const lookupFactionRule = (
    fid: string,
    ruleName: string,
    fallbackText: string
  ): InheritedWarbandRuleEntry => {
    const fDef = catalog.factions[fid];
    const targetKey = normalizeRuleDedupeKey(ruleName);
    const found = (fDef?.specialRules ?? []).find(
      (r) => normalizeRuleDedupeKey(r.name) === targetKey
    );
    return {
      id: `warband:${fid}:${targetKey}`,
      name: found?.name ?? ruleName,
      rulesText: (found?.rulesText ?? "").trim() || fallbackText,
      sourceFactionName: fDef?.name ?? fid,
    };
  };

  const results: InheritedWarbandRuleEntry[] = [];
  const emittedKeys = new Set<string>();
  const addRule = (fid: string, ruleName: string, fallbackText: string) => {
    const k = normalizeRuleDedupeKey(ruleName);
    if (!k || existingKeys.has(k) || emittedKeys.has(k)) return;
    emittedKeys.add(k);
    results.push(lookupFactionRule(fid, ruleName, fallbackText));
  };

  // --- Heretic Legions & Naval Raiders variants (5H) ---
  if (hasFactionInChain("fc_hereticlegion_fv_hereticnavalraiders")) {
    addRule(
      "fc_hereticlegion_fv_hereticnavalraiders",
      "Fast as Lightning",
      "All models in a Heretic Naval Raiders warband gain +1 DICE on Dash ACTIONs."
    );
  }
  if (
    hasFactionInChain(
      "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir"
    )
  ) {
    if (
      baseModelId === "md_hereticchorister" ||
      rawModelId === "md_drownedchorister"
    ) {
      addRule(
        "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
        "Mounting Madness",
        'Drowned Choir Choristers project Unholy Hymns out to 12" instead of 8".'
      );
    }
    if (
      baseModelId === "md_wretchedheretic" ||
      rawModelId.includes("wretched")
    ) {
      addRule(
        "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
        "A Wretched Chorus",
        "Drowned Choir Wretched benefit from the choir's abyssal chorus rules."
      );
    }
  }
  if (
    hasFactionInChain(
      "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal"
    )
  ) {
    addRule(
      "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
      "Feeding Frenzy",
      "Models gain +1 DICE (or +2 DICE for Anointed) on Melee Attacks against Bloodied enemies."
    );
    if (
      baseModelId === "md_anointedheavyinfantry" ||
      rawModelId === "md_anointedhereticraiders"
    ) {
      addRule(
        "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
        "Chosen Sons",
        "Leviathan Shoal Anointed gain enhanced Feeding Frenzy (+2 DICE) and shoal blessings."
      );
    }
  }
  if (hasFactionInChain("fc_hereticlegion_fv_trenchghosts")) {
    addRule(
      "fc_hereticlegion_fv_trenchghosts",
      "Undead Horror",
      "Gains FEAR, ignores Difficult Terrain, and is immune to FEAR and GAS."
    );
    addRule(
      "fc_hereticlegion_fv_trenchghosts",
      "Semi-corporeal",
      "Enemy attacks suffer -1 Injury Dice unless they have FIRE, SHRAPNEL, or ignore Semi-corporeal."
    );
    addRule(
      "fc_hereticlegion_fv_trenchghosts",
      "Slow and Creeping",
      'Trench Ghost models have a 3" Dash allowance instead of full Movement.'
    );
    if (baseModelId === "md_anointedheavyinfantry") {
      addRule(
        "fc_hereticlegion_fv_trenchghosts",
        "Lost Souls",
        "Trench Ghost Anointed do not gain NEGATE FIRE from Infernal Brand."
      );
    }
  }
  if (hasFactionInChain("fc_hereticlegion_fv_knightsofavarice")) {
    if (eqIds.has("eq_grenadelauncher")) {
      addRule(
        "fc_hereticlegion_fv_knightsofavarice",
        "Preserve the Loot",
        "Grenade Launchers fire GAS munitions instead of SHRAPNEL."
      );
    }
    if (baseModelId === "md_hereticpriest") {
      addRule(
        "fc_hereticlegion_fv_knightsofavarice",
        "Price of Greed",
        'Price of Greed ACTION (12", LoS, RISKY): deals an Injury Roll boosted by the target\'s Armour.'
      );
    }
  }

  // --- Trench Pilgrims & Procession of the Sacred Affliction variants (5G) ---
  if (hasFactionInChain("fc_trenchpilgrim_fv_cavalcadeofthetenthplague")) {
    addRule(
      "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      "Favour of the Lord",
      "At the start of each Turn, place 1 BLESSING MARKER on a deployed non-Mercenary model from this Warband."
    );
    if (
      baseModelId === "md_warprophet" ||
      rawModelId === "md_warprophet_tenthplague"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
        "Day of His Wrath",
        'Replaces Laying on of Hands with Day of His Wrath ACTION (3", RISKY, IGNORE ARMOUR; +1 Injury Dice on Crit).'
      );
    }
  }
  if (hasFactionInChain("fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius")) {
    if (
      baseModelId === "md_anchoriteshrine" ||
      rawModelId === "md_anchoriteshrine_saintmethodius"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
        "Anchorite Cloister",
        "Anchorite Shrines in Saint Methodius are exempt from PILGRIM Zealous Dash forced movement."
      );
    }
  }
  if (
    hasFactionInChain("fc_trenchpilgrim_fv_processionofthesacredaffliction")
  ) {
    addRule(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction",
      "Punishing Millstones",
      "Non-Mercenary models add +1 extra INJURY DICE on Melee Attacks against Down targets (stacking with core +1D vs Down)."
    );
  }
  if (
    hasFactionInChain(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus"
    )
  ) {
    addRule(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      "Sacred Code",
      "Non-Mercenary models in Knights of Saint Lazarus cannot voluntarily take a Retreat ACTION."
    );
  }
  if (
    hasFactionInChain(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
    )
  ) {
    if (
      baseModelId === "md_lazaristcommunicant" ||
      rawModelId === "md_lazaristcommunicant"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
        "Shepherds and Lambs / Guidance",
        'Loses ELITE; activating >6" from all friendly Lazarist Castigators converts all Success Rolls that Activation into Risky Rolls.'
      );
    }
    if (
      baseModelId === "md_ecclesiasticprisoner" ||
      rawModelId === "md_ecclesiasticprisoner_processionofthesacredaffliction"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
        "Flagellant Flock",
        "Gains -1 DICE Ranged Characteristic and expanded scavenged Battlekit access."
      );
    }
  }

  // --- New Antioch, Prussia, Abyssinia, Alba, Éire, Papal, Red Brigade (5F) ---
  if (hasFactionInChain("fc_newantioch_fv_freestateofprussia")) {
    addRule(
      "fc_newantioch_fv_freestateofprussia",
      "Masters of the Grenade",
      'All Prussian models add +4" to the range of Grenades.'
    );
    if (upIds.has("ab_rapidassault")) {
      addRule(
        "fc_newantioch_fv_freestateofprussia",
        "Rapid Assault",
        "Gains +1 DICE on Dash ACTIONs."
      );
    }
    addRule(
      "fc_newantioch_fv_freestateofprussia",
      "Expert Fireteams",
      "Prussian warbands field up to three Fireteams using Concentrated Attack."
    );
  } else if (hasFactionInChain("fc_newantioch")) {
    addRule(
      "fc_newantioch",
      "Concentrated Attack",
      "Fireteam partners attacking the same target may convert Blood Markers into a Bloodbath on 3 Blood."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_expeditionaryforcesofabyssinia")) {
    addRule(
      "fc_newantioch_fv_expeditionaryforcesofabyssinia",
      "Short-Range Marksmanship",
      "Abyssinian models gain bonuses on short-range Shooting."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_kingdomofalbaassaultdetachment")) {
    addRule(
      "fc_newantioch_fv_kingdomofalbaassaultdetachment",
      "Rampant Charge",
      'Alba models gain Charge bonuses and +1" / improved melee assault momentum.'
    );
    if (eqIds.has("eq_machinearmour")) {
      addRule(
        "fc_newantioch_fv_kingdomofalbaassaultdetachment",
        "Celtic Machine Armour",
        'Machine Armour rolls D6" instead of D3" on Charges.'
      );
    }
  }
  if (hasFactionInChain("fc_newantioch_fv_eirerangers")) {
    addRule(
      "fc_newantioch_fv_eirerangers",
      "Strong in Faith",
      "Éire Rangers stand firm in Faith and skirmish in loose formation."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_papalstatesinterventionforce")) {
    addRule(
      "fc_newantioch_fv_papalstatesinterventionforce",
      "Supreme Blessing",
      "Papal States warbands receive enhanced Blessing Marker support."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_theredbrigade")) {
    addRule(
      "fc_newantioch_fv_theredbrigade",
      "Remember the Fallen",
      "Red Brigade fighters draw resolve from fallen comrades and refuse to yield."
    );
  }

  // --- Court of the Seven-Headed Serpent Chair Passives (5B / 5C) ---
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.sloth)) {
    if (effKws.has("DEMONIC")) {
      addRule(
        COURT_SIN_FACTION_IDS.sloth,
        "Taedium Operandi",
        "Once per Activation, gain +2 Sin (ELITE) or +1 Sin (non-ELITE) to make the next normal Success Roll RISKY."
      );
    }
    addRule(
      COURT_SIN_FACTION_IDS.sloth,
      "Morphean Mind",
      "Warband may concede Initiative to lock an opposing model from activating first."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.pride)) {
    addRule(
      COURT_SIN_FACTION_IDS.pride,
      "Burning Shame",
      "Pride warband models fight with haughty precision and benefit from Proud Standard."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.wrath)) {
    addRule(
      COURT_SIN_FACTION_IDS.wrath,
      "Exterminans Omnium",
      "Wrath warband models channel fury into relentless melee charges and attacks."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.greed)) {
    addRule(
      COURT_SIN_FACTION_IDS.greed,
      "The Prince of Greed",
      "Greed warband models exploit wealth and Sin advantages against foes."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.lust)) {
    addRule(
      COURT_SIN_FACTION_IDS.lust,
      "Vetiti Voluptas",
      "Lust warband models revel in forbidden excess and heightened combat agility."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.envy)) {
    addRule(
      COURT_SIN_FACTION_IDS.envy,
      "Envious Eyes",
      "Envy warband models gain bonuses when targeting more expensive or ELITE foes."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.gluttony)) {
    addRule(
      COURT_SIN_FACTION_IDS.gluttony,
      "Overindulgence",
      "Gluttony warband models consume excess Blood and Sin markers."
    );
  }

  // --- Black Grail Variants (5D) ---
  if (hasFactionInChain("fc_cultoftheblackgrail_fv_dirgeofthelosthegemon")) {
    addRule(
      "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
      "Hegemon's Will",
      "Dirge warband models follow the fallen Hegemon's mournful commands."
    );
  }
  if (hasFactionInChain("fc_cultoftheblackgrail_fv_thegreathunger")) {
    addRule(
      "fc_cultoftheblackgrail_fv_thegreathunger",
      "Eternal Appetence",
      "Great Hunger models gain ferocious melee bonuses driven by endless hunger."
    );
  }

  // --- Iron Sultanate Variants (5E) ---
  if (hasFactionInChain("fc_ironsultanate_fv_assassinsofalamut")) {
    addRule(
      "fc_ironsultanate_fv_assassinsofalamut",
      "Art of Assassination",
      "Assassins of Alamut excel in stealth, blades, and decisive strikes."
    );
  }
  if (hasFactionInChain("fc_ironsultanate_fv_defendersoftheironwall")) {
    addRule(
      "fc_ironsultanate_fv_defendersoftheironwall",
      "Marksmanship of the Iron Wall",
      "Defenders of the Iron Wall gain +2 DICE from Elevated Positions when Shooting."
    );
  }
  if (hasFactionInChain("fc_ironsultanate_fv_houseofwisdom")) {
    addRule(
      "fc_ironsultanate_fv_houseofwisdom",
      "Secrets of the House of Wisdom",
      "House of Wisdom warbands deploy alchemical relics and Takwin creations."
    );
  }

  return results;
}

function isCampaignUnitOrRoster(
  state: MatchState,
  profile: UnitProfile
): boolean {
  if (
    (profile.loadout?.advancements?.length ?? 0) > 0 ||
    (profile.loadout?.injuries?.length ?? 0) > 0
  ) {
    return true;
  }
  if (state.matchConfig?.provingGround) {
    return false;
  }
  const roster = state.rosters[profile.side];
  if (!roster) return false;
  if (
    roster.profiles.some(
      (p) =>
        (p.loadout?.advancements?.length ?? 0) > 0 ||
        (p.loadout?.injuries?.length ?? 0) > 0
    )
  ) {
    return true;
  }
  let totalDucats = 0;
  let totalGlory = 0;
  for (const p of roster.profiles) {
    totalDucats += p.stats?.costDucats ?? p.ducats ?? 0;
    totalGlory += p.stats?.costGlory ?? p.glory ?? 0;
  }
  return totalDucats > 800 || totalGlory > 6;
}

function isCourtOrGoeticContext(
  state: MatchState,
  profile: UnitProfile,
  effectiveFid: string | null
): boolean {
  const fids = [
    effectiveFid ?? "",
    state.rosters.south.faction ?? "",
    state.rosters.north.faction ?? "",
  ];
  if (
    fids.some((f) => f.toLowerCase().includes("courtofthesevenheadedserpent"))
  ) {
    return true;
  }
  if (
    profile.keywords.some((k) => {
      const up = k.trim().toUpperCase();
      return up === "DEMONIC" || up === "GOETIC" || up === "COURT";
    })
  ) {
    return true;
  }
  if (
    (profile.loadout?.upgrades ?? []).some((u) =>
      u.id.toLowerCase().includes("goetic")
    )
  ) {
    return true;
  }
  return false;
}

function isBlackGrailContext(
  state: MatchState,
  profile: UnitProfile,
  effectiveFid: string | null
): boolean {
  const fids = [
    effectiveFid ?? "",
    state.rosters.south.faction ?? "",
    state.rosters.north.faction ?? "",
  ];
  if (fids.some((f) => f.toLowerCase().includes("cultoftheblackgrail"))) {
    return true;
  }
  return profile.keywords.some((k) => {
    const up = k.trim().toUpperCase();
    return up === "BLACK GRAIL" || up === "INFECTED";
  });
}

export interface PlayModeDatasheetUIState {
  sandboxDrawerOpen: boolean;
  battlekitDrawerOpen: boolean;
  campaignDrawerOpen: boolean;
  flagsDrawerOpen: boolean;
  loadoutUiState: LoadoutEditorUIState;
}

export interface PlayModeDatasheetContext {
  inspectorBodyEl: HTMLDivElement;
  store: EngineStore;
  callbacks: RightSidebarCallbacks;
  ui: PlayModeDatasheetUIState;
  applySandboxDrawerOpenState: (
    unitId: string,
    open: boolean,
    opts?: { scrollToLoadout?: boolean }
  ) => void;
  prefillActionRoll: (diceMod: number) => void;
  prefillArmourRoll: (armourVal: number) => "injury" | "bloodbath";
}

export function extractEffectiveStats(
  store: EngineStore,
  profile: UnitProfile
): UnitCombatStats | null {
  const state = store.getState();
  const ruleset = store.getRuleset();
  const effectiveFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    profile
  );
  const isSlothHellKnight =
    resolveBaseArchetypeModelId(ruleset.catalog, profile) ===
      "md_hellknight" && effectiveFid === COURT_SIN_FACTION_IDS.sloth;

  if (profile.stats) {
    if (isSlothHellKnight && (profile.stats.rangedDice ?? 0) < 1) {
      return {
        ...profile.stats,
        rangedDice: 1,
      };
    }
    return profile.stats;
  }
  if (
    profile.rangedDice !== undefined ||
    profile.meleeDice !== undefined ||
    typeof profile.armour === "number" ||
    typeof profile.ducats === "number" ||
    typeof profile.glory === "number"
  ) {
    const baseRng = profile.rangedDice ?? null;
    return {
      rangedDice: isSlothHellKnight && (baseRng ?? 0) < 1 ? 1 : baseRng,
      meleeDice: profile.meleeDice ?? null,
      armour: profile.armour ?? 0,
      costDucats: profile.ducats,
      costGlory: profile.glory,
    };
  }
  if (profile.modelId) {
    const metrics = computeUnitWeregildAndStats({
      state,
      ruleset,
      factionId: effectiveFid,
      profile,
    });
    return {
      rangedDice: metrics.rangedDice,
      meleeDice: metrics.meleeDice,
      armour: metrics.armour,
      costDucats: metrics.costDucats,
      costGlory: metrics.costGlory,
    };
  }
  return null;
}

export function syncActiveActivationMoveAllowancesForUnit(
  store: EngineStore,
  unitId: string
): void {
  const curState = store.getState();
  const act = curState.activeActivation;
  if (!act || act.unitId !== unitId) return;
  const curRuleset = store.getRuleset();
  const moveEval = evaluateMove(curState, unitId, {
    ruleset: curRuleset,
    intent: "move",
  });
  store.updateActiveActivation({
    ...(act.movementSlot !== "charge"
      ? { moveAllowanceInches: moveEval.standardAllowanceInches }
      : {}),
    dashAllowanceInches: moveEval.dashAllowanceInches,
  });
}

export function buildUnitDatasheetParts(
  ctx: PlayModeDatasheetContext,
  profile: UnitProfile
): {
  combatProfileHtml: string;
  battlekitHtml: string;
  abilitiesHtml: string;
  campaignHtml: string;
  keywordsHtml: string;
  keywordRules: { name: string; rulesText: string }[];
} {
  const { store, ui } = ctx;
  const state = store.getState();
  const ruleset = store.getRuleset();
  const { catalog } = ruleset;
  const stats = extractEffectiveStats(store, profile);
  const loadout = profile.loadout;
  const effectiveFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const unscriptedNotices = classifyUnitUnscriptedNotices({
    loadout,
    factionId: effectiveFid,
    catalog,
  });
  const unscriptedByKey = new Map<string, UnscriptedNotice>();
  for (const notice of unscriptedNotices) {
    unscriptedByKey.set(notice.id.toLowerCase(), notice);
    unscriptedByKey.set(notice.label.toLowerCase(), notice);
  }
  const findUnscriptedNotice = (
    id: string,
    name: string
  ): UnscriptedNotice | undefined =>
    unscriptedByKey.get(id.trim().toLowerCase()) ??
    unscriptedByKey.get(name.trim().toLowerCase());

  const renderUnscriptedNoteHtml = (notice?: UnscriptedNotice): string =>
    notice
      ? notice.isBookkeepingOnly
        ? `<div class="ds-unscripted-callout"><div class="unscripted-base-banner">${escapeHtml(
            notice.descriptor
          )}</div></div>`
        : `<div class="ds-unscripted-callout"><div class="unscripted-base-banner">${escapeHtml(
            notice.descriptor || notice.banner
          )}</div><div class="unscripted-quip">“${escapeHtml(
            notice.quip
          )}”</div></div>`
      : "";

  const equipment = loadout?.equipment ?? [];
  const abilities = loadout?.abilities ?? [];
  const upgrades = loadout?.upgrades ?? [];
  const advancements = loadout?.advancements ?? [];
  const injuries = loadout?.injuries ?? [];

  let keywordRefs: UnitLoadoutEntryRef[] = loadout?.keywords ?? [];
  if (keywordRefs.length === 0 && profile.keywords.length > 0) {
    keywordRefs = profile.keywords
      .map((k) => resolveKeywordRefFromLabel(catalog, k))
      .filter((k) => Boolean(k.name));
  }

  // 1. 4-Tile Clickable Combat Profile Grid (MOVE | RANGED | MELEE | ARMOUR)
  const rangedVal = stats?.rangedDice ?? null;
  const meleeVal = stats?.meleeDice ?? null;
  const armourVal = stats?.armour ?? 0;
  const moveEval = evaluateMove(state, profile.id, {
    ruleset,
    intent: "move",
    stoodUpFromDown: false,
    isDownOrStayingDown: false,
  });
  const effectiveMoveVal = moveEval.standardAllowanceInches;
  const effectiveFly = Boolean(
    profile.fly ||
      keywordRefs.some((k) => k.name.trim().toUpperCase() === "FLYING")
  );
  const baseMoveVal = moveEval.baseCatalogMoveInches;
  const moveTileTooltip =
    moveEval.moveModifiers.length > 0 ||
    Math.abs(effectiveMoveVal - baseMoveVal) > 1e-4
      ? `Base ${baseMoveVal}" • ${moveEval.moveModifiers
          .map((m) => m.label)
          .join(" • ")}`
      : effectiveFly
      ? `Flying Movement (Base ${baseMoveVal}")`
      : `Infantry Movement (Base ${baseMoveVal}")`;

  const rangedHtml =
    rangedVal !== null
      ? `
          <button
            type="button"
            class="ds-stat-tile ds-stat-btn"
            data-prefill-action="ranged:${rangedVal}"
            title="Send to Dice & Log — Pre-fill Action 2D6 (${formatSignedInt(
              rangedVal
            )} DICE)"
          >
            <span class="ds-stat-lbl">Ranged</span>
            <strong>${formatSignedInt(rangedVal)}D</strong>
          </button>
        `
      : `
          <div class="ds-stat-tile ds-stat-na" title="No Ranged Attack characteristic">
            <span class="ds-stat-lbl">Ranged</span>
            <strong>—</strong>
          </div>
        `;

  const meleeHtml =
    meleeVal !== null
      ? `
          <button
            type="button"
            class="ds-stat-tile ds-stat-btn"
            data-prefill-action="melee:${meleeVal}"
            title="Send to Dice & Log — Pre-fill Action 2D6 (${formatSignedInt(
              meleeVal
            )} DICE)"
          >
            <span class="ds-stat-lbl">Melee</span>
            <strong>${formatSignedInt(meleeVal)}D</strong>
          </button>
        `
      : `
          <div class="ds-stat-tile ds-stat-na" title="No Melee Attack characteristic">
            <span class="ds-stat-lbl">Melee</span>
            <strong>—</strong>
          </div>
        `;

  const armourHtml = `
      <button
        type="button"
        class="ds-stat-tile ds-stat-btn ds-armour-btn"
        data-prefill-armour="${armourVal}"
        title="Send to Dice & Log — Pre-fill Injury / Bloodbath Target Armour (${armourVal})"
      >
        <span class="ds-stat-lbl">Armour</span>
        <strong>${armourVal}</strong>
      </button>
    `;

  const liveUnitState = state.units[profile.id];
  const ftShortTag = formatFireteamShortTag(
    liveUnitState?.fireteamId ?? profile.fireteamId,
    liveUnitState?.fireteamKind ?? profile.fireteamKind
  );
  const ftPartnerId = liveUnitState?.fireteamPartnerId ?? profile.fireteamPartnerId;
  const ftPartnerProf = ftPartnerId
    ? state.rosters[profile.side].profiles.find((p) => p.id === ftPartnerId)
    : undefined;
  const ftBadgeHtml = ftShortTag
    ? `<span class="ds-ft-badge"${
        ftPartnerId
          ? ` data-ft-partner-id="${escapeHtml(ftPartnerId)}" data-ft-anchor-id="${escapeHtml(
              profile.id
            )}" tabindex="0"`
          : ""
      } title="Paired Fireteam${
        ftPartnerProf
          ? ` with [${escapeHtml(ftPartnerProf.code)}] ${escapeHtml(ftPartnerProf.name)}`
          : ""
      }">🔗 ${escapeHtml(ftShortTag)}${
        ftPartnerProf ? ` +[${escapeHtml(ftPartnerProf.code)}]` : ""
      }</span>`
    : "";

  const combatProfileHtml = `
      <div class="ds-combat-block" data-ds-section="combat-profile">
        <div class="ds-combat-head">
          <span class="field-label no-margin">Combat Profile ${ftBadgeHtml}</span>
          <span class="ds-combat-hint">Click stat → Dice</span>
        </div>
        <div class="ds-stats-grid">
          <div class="ds-stat-tile" id="ui-ds-move-tile" title="${escapeHtml(
            moveTileTooltip
          )}">
            <span class="ds-stat-lbl">Move</span>
            <strong id="ui-ds-move-val">${effectiveMoveVal}"${
    effectiveFly ? " FLY" : ""
  }</strong>
          </div>
          ${rangedHtml}
          ${meleeHtml}
          ${armourHtml}
        </div>
      </div>
    `;

  // 2. Play-Mode Grouped Collapsible Battlekit (N) Section
  const mergedArm = resolveMergedFactionArmouryEntries(catalog, effectiveFid);
  const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));
  const isRefereeOverride = Boolean(state.activeActivation?.refereeOverride);
  const hideTopEditKitBtn = state.matchConfig != null && !isRefereeOverride;

  const bucketedRows = new Map<PlayModeBattlekitBucket, string[]>();
  for (const b of PLAY_MODE_BATTLEKIT_ORDER) bucketedRows.set(b, []);

  for (const ref of equipment) {
    const det = resolveEquipmentDetails(catalog, ref);
    const effEq = resolveEffectiveEquipmentProfile(
      catalog,
      effectiveFid,
      profile,
      ref.id,
      armById.get(ref.id.trim().toLowerCase()),
      ref.name
    );
    const unscripted = findUnscriptedNotice(ref.id, ref.name);
    const countBadge =
      (ref.count ?? 1) > 1
        ? `<span class="ds-count-badge" title="Carrying ${ref.count} copies">×${ref.count}</span>`
        : "";
    let slotBadgeHtml = "";
    let slotBadgeLabel = "";
    if (det.rangeLabel) {
      slotBadgeLabel = det.rangeLabel;
      slotBadgeHtml = `<span class="ds-range-pill">${escapeHtml(
        det.rangeLabel
      )}</span>`;
    } else if (
      det.category === "armour" ||
      det.category === "shield" ||
      /\b(armour|armor|shield)\b/i.test(det.name)
    ) {
      slotBadgeLabel =
        det.category === "shield" || /\bshield\b/i.test(det.name)
          ? "Shield"
          : "Armour";
      slotBadgeHtml = `<span class="ds-slot-pill ds-slot-armour">${slotBadgeLabel}</span>`;
    } else {
      slotBadgeLabel = "Gear";
      slotBadgeHtml = `<span class="ds-slot-pill ds-slot-gear">Gear</span>`;
    }
    const auraBadge = det.aura
      ? `<span class="ds-aura-badge">◎ ${det.aura.radiusInches}"</span>`
      : "";
    const actionGrant = resolveEquipmentActionGrant(ref.id, det.name);
    const actionGrantBadge = actionGrant
      ? `<span class="ds-grant-pill tone-${actionGrant.tone}" data-ds-gear-grant="${escapeHtml(
          actionGrant.pillLabel
        )}" title="${escapeHtml(actionGrant.tooltip)}">${escapeHtml(
          actionGrant.pillLabel
        )}</span>`
      : "";
    const rawModifiers = effEq?.modifiers?.length
      ? effEq.modifiers
      : det.modifiers;
    const slotUpper = slotBadgeLabel.toUpperCase();
    const seenMods = new Set<string>();
    const dedupedMods: string[] = [];
    for (const m of rawModifiers) {
      const trimmed = stripTrailingArtistInitialToken(m);
      if (!trimmed) continue;
      const up = trimmed.toUpperCase();
      if (up === slotUpper) continue;
      if (slotUpper === "ARMOUR" && (up === "ARMOUR" || up === "ARMOR")) continue;
      if (slotUpper === "SHIELD" && up === "SHIELD") continue;
      if (slotUpper === "GEAR" && (up === "GEAR" || up === "EQUIPMENT")) continue;
      if (seenMods.has(up)) continue;
      seenMods.add(up);
      dedupedMods.push(trimmed);
    }
    const modPills = dedupedMods
      .map(
        (m) =>
          `<span class="ds-mod-pill" title="${escapeHtml(
            resolveKeywordGlossaryTooltip(m)
          )}">${escapeHtml(m)}</span>`
      )
      .join("");
    const unscriptedMini = unscripted
      ? unscripted.isBookkeepingOnly
        ? `<span class="ds-mod-pill ds-bookkeeping-badge" title="${escapeHtml(
            unscripted.descriptor
          )}">📋 Campaign</span>`
        : `<span class="unscripted-pill ds-mini-unscripted ds-row-v01-badge" title="${escapeHtml(
            `${unscripted.descriptor} — ${unscripted.quip}`
          )}">⚠ v0.1</span>`
      : "";
    const rulesBody =
      det.rulesText ||
      "Standard battlekit equipment (no additional special rules text).";

    const rowHtml = `
        <div class="ds-item-card ds-kit-row" data-ds-expandable>
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            ${countBadge}
            ${slotBadgeHtml}
            ${actionGrantBadge}
            ${auraBadge}
            ${modPills}
            ${unscriptedMini}
          </button>
          <div class="ds-item-rules hidden">${escapeHtml(
            rulesBody
          )}${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `;
    const bucket = classifyPlayModeBattlekitBucket(det);
    bucketedRows.get(bucket)!.push(rowHtml);
  }

  const eqRowsHtml =
    equipment.length === 0
      ? `<div class="rs-micro-hint ds-empty-inline">No Battlekit equipped.</div>`
      : PLAY_MODE_BATTLEKIT_ORDER.filter(
          (b) => (bucketedRows.get(b)?.length ?? 0) > 0
        )
          .map(
            (b) => `
                <div class="ds-kit-group" data-ds-kit-group="${escapeHtml(b)}">
                  <div class="ds-kit-group-head">${escapeHtml(b)}</div>
                  ${bucketedRows.get(b)!.join("")}
                </div>
              `
          )
          .join("");

  const battlekitHtml = `
      <div class="ds-section-block ds-battlekit-block" data-ds-section="battlekit" data-open="${
        ui.battlekitDrawerOpen ? "true" : "false"
      }">
        <div class="ds-section-bar">
          <button
            type="button"
            id="ui-ds-battlekit-toggle"
            class="ds-section-collapse-btn"
            aria-expanded="${ui.battlekitDrawerOpen ? "true" : "false"}"
          >
            <span class="ds-section-chev" id="ui-ds-battlekit-chev">${
              ui.battlekitDrawerOpen ? "▾" : "▸"
            }</span>
            <span class="field-label no-margin">Battlekit (${equipment.length})</span>
          </button>
          <button
            type="button"
            id="ui-ds-edit-kit-btn"
            class="mini-btn ds-edit-kit-btn${hideTopEditKitBtn ? " hidden" : ""}"
            data-ds-edit-kit
            title="Expand Sandbox & Armoury Editor to edit weapons, armour, and upgrades"
          >
            ✎ Edit Kit
          </button>
        </div>
        <div id="ui-ds-battlekit-body" class="ds-items-stack ds-battlekit-list${
          ui.battlekitDrawerOpen ? "" : " hidden"
        }">${eqRowsHtml}</div>
      </div>
    `;

  // 3. Individual Expandable Rows for Abilities & Goetic vs. Collapsible 📋 Campaign (K)
  const abilityRows: string[] = [];
  const campaignRows: string[] = [];
  const pushFeatureRow = (rowHtml: string, notice?: UnscriptedNotice): void => {
    if (notice?.isBookkeepingOnly) {
      campaignRows.push(rowHtml);
    } else {
      abilityRows.push(rowHtml);
    }
  };

  const renderV01Badge = (notice?: UnscriptedNotice): string =>
    notice
      ? notice.isBookkeepingOnly
        ? `<span class="ds-mod-pill ds-bookkeeping-badge" title="${escapeHtml(
            notice.descriptor
          )}">📋 Campaign</span>`
        : `<span class="unscripted-pill ds-mini-unscripted ds-row-v01-badge" title="${escapeHtml(
            `${notice.descriptor} — ${notice.quip}`
          )}">⚠ v0.1</span>`
      : "";

  const subfactionGrantedAbilities = listSubfactionGrantedUnitAbilities(
    state,
    catalog,
    profile
  );
  const replacedAbilityIds = new Set<string>();
  const replacedAbilityNames = new Set<string>();
  for (const granted of subfactionGrantedAbilities) {
    for (const rid of granted.replacesIds ?? []) {
      replacedAbilityIds.add(rid.trim().toLowerCase());
    }
    for (const rname of granted.replacesNames ?? []) {
      replacedAbilityNames.add(normalizeRuleDedupeKey(rname));
    }
  }
  const hideUndeadFortitude = shouldHideUndeadFortitude(profile, catalog);
  const renderedAbilityKeys = new Set<string>();

  for (const ref of abilities) {
    if (isDummyGoeticPowerPlaceholder(ref)) continue;
    const lowId = ref.id.trim().toLowerCase();
    const normKey = normalizeRuleDedupeKey(ref.name);
    if (
      hideUndeadFortitude &&
      (lowId === "ab_undeadfortitude" || normKey === "undeadfortitude")
    ) {
      continue;
    }
    if (
      replacedAbilityIds.has(lowId) ||
      (normKey && replacedAbilityNames.has(normKey))
    ) {
      continue;
    }
    renderedAbilityKeys.add(lowId);
    if (normKey) renderedAbilityKeys.add(normKey);
    const unscripted = findUnscriptedNotice(ref.id, ref.name);
    const det = resolveRuleEntryDetails(catalog, "abilities", ref);
    const auraBadge = det.aura
      ? `<span class="ds-aura-badge">◎ ${det.aura.radiusInches}" ${escapeHtml(
          det.aura.label
        )}</span>`
      : "";
    const summaryText = det.rulesText || "Special unit ability.";
    pushFeatureRow(
      `
        <div class="ds-item-card ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            ${auraBadge}
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `,
      unscripted
    );
  }

  for (const granted of subfactionGrantedAbilities) {
    const lowId = granted.id.trim().toLowerCase();
    const normKey = normalizeRuleDedupeKey(granted.name);
    if (
      renderedAbilityKeys.has(lowId) ||
      (normKey && renderedAbilityKeys.has(normKey))
    ) {
      continue;
    }
    renderedAbilityKeys.add(lowId);
    if (normKey) renderedAbilityKeys.add(normKey);
    const syntheticNotice: UnscriptedNotice | undefined = granted.scripted
      ? undefined
      : {
          id: granted.id,
          label: granted.name,
          category: "faction_mechanic",
          bucket: effectiveFid?.includes("blackgrail") ? "black_grail" : "court",
          descriptor:
            granted.unscriptedNote ||
            "Partial or unscripted subfaction ability — track manually in v0.1.",
          banner: "Tracked manually in v0.1.",
          quip: "Enforce this rule at the table while v0.1 stays transparent.",
          isBookkeepingOnly: false,
        };
    const catalogUnscripted = granted.scripted
      ? undefined
      : findUnscriptedNotice(granted.id, granted.name) ?? syntheticNotice;
    abilityRows.push(`
        <div class="ds-item-card ds-slim-row ${
          catalogUnscripted && !catalogUnscripted.isBookkeepingOnly
            ? "ds-item-unscripted"
            : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(
      granted.id
    )}" data-ds-subfaction-ability="true">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              granted.name
            )}">${escapeHtml(granted.name)}</strong>
            ${renderV01Badge(catalogUnscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            granted.rulesText
          )}</div>${renderUnscriptedNoteHtml(catalogUnscripted)}</div>
        </div>
      `);
  }

  for (const ref of upgrades) {
    if (isDummyGoeticPowerPlaceholder(ref)) continue;
    const unscripted = findUnscriptedNotice(ref.id, ref.name);
    const det = resolveRuleEntryDetails(catalog, "upgrades", ref);
    const isGoetic =
      ref.id.toLowerCase().includes("goetic") ||
      unscripted?.category === "court_sin_spell";
    const tagLabel = isGoetic ? "GOETIC" : "UPGRADE";
    const auraBadge = det.aura
      ? `<span class="ds-aura-badge">◎ ${det.aura.radiusInches}" ${escapeHtml(
          det.aura.label
        )}</span>`
      : "";
    const summaryText =
      det.rulesText ||
      (isGoetic ? "Goetic power / spell." : "Unit upgrade.");
    pushFeatureRow(
      `
        <div class="ds-item-card ds-item-upgrade ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            <span class="ds-upgrade-tag">${tagLabel}</span>
            ${auraBadge}
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `,
      unscripted
    );
  }

  for (const ref of advancements) {
    const unscripted = findUnscriptedNotice(ref.id, ref.name);
    const det = resolveRuleEntryDetails(catalog, "advancements", ref);
    const summaryText = det.rulesText || "Campaign advancement skill.";
    pushFeatureRow(
      `
        <div class="ds-item-card ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            <span class="ds-adv-tag">SKILL</span>
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `,
      unscripted
    );
  }

  for (const ref of injuries) {
    const unscripted = findUnscriptedNotice(ref.id, ref.name);
    const det = resolveRuleEntryDetails(catalog, "injuries", ref);
    const summaryText =
      det.rulesText || "Campaign trauma / permanent battle scar.";
    pushFeatureRow(
      `
        <div class="ds-item-card ds-item-injury ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            <span class="ds-injury-tag">SCAR</span>
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `,
      unscripted
    );
  }

  const inheritedWarbandRules = resolveUnitInheritedWarbandRules(
    state,
    catalog,
    profile
  );
  for (const wbRule of inheritedWarbandRules) {
    abilityRows.push(`
        <div class="ds-item-card ds-item-warband ds-slim-row" data-ds-expandable data-ds-row-id="${escapeHtml(
          wbRule.id
        )}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              `${wbRule.name} (${wbRule.sourceFactionName})`
            )}">${escapeHtml(wbRule.name)}</strong>
            <span class="ds-warband-tag" title="Inherited from ${escapeHtml(
              wbRule.sourceFactionName
            )}">Warband</span>
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            wbRule.rulesText
          )}</div></div>
        </div>
      `);
  }

  const abilitiesHtml =
    abilityRows.length > 0
      ? `
          <div class="ds-section-block ds-abilities-block" data-ds-section="abilities">
            <div class="ds-section-bar">
              <span class="field-label no-margin">Abilities &amp; Goetic</span>
            </div>
            <div class="ds-items-stack">${abilityRows.join("")}</div>
          </div>
        `
      : "";

  const campaignHtml =
    campaignRows.length > 0
      ? `
          <div class="ds-section-block ds-campaign-drawer" data-ds-section="campaign" data-open="${
            ui.campaignDrawerOpen ? "true" : "false"
          }">
            <div class="ds-section-bar">
              <button
                type="button"
                id="ui-ds-campaign-toggle"
                class="ds-section-collapse-btn"
                aria-expanded="${ui.campaignDrawerOpen ? "true" : "false"}"
              >
                <span class="ds-section-chev" id="ui-ds-campaign-chev">${
                  ui.campaignDrawerOpen ? "▾" : "▸"
                }</span>
                <span class="field-label no-margin">📋 Campaign (${campaignRows.length})</span>
              </button>
            </div>
            <div id="ui-ds-campaign-body" class="ds-items-stack${
              ui.campaignDrawerOpen ? "" : " hidden"
            }">${campaignRows.join("")}</div>
          </div>
        `
      : "";

  // 4. Above-the-Fold Keywords & Survivability Block (Live 🛡 TOUGH + Two Strictly Deduplicated Tiers)
  const keywordRules: { name: string; rulesText: string }[] = [];
  const catModelForGoetic = resolveCatalogModel(catalog, profile.modelId);
  const hasGoeticUnitTag =
    unitHasAnyGoeticPower(profile, catalog) ||
    (catModelForGoetic?.goeticSlots ?? 0) > 0;

  const uNow = state.units[profile.id] ?? null;
  const toughRes = resolveUnitToughStatus(
    state,
    catalog,
    effectiveFid,
    profile,
    uNow
  );
  const effectiveUnitKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFid,
    profile
  );

  const combatTierChips: string[] = [];
  const taxonomyTierChips: string[] = [];
  const seenKwKeys = new Set<string>();

  // Live 🛡 TOUGH pill sits first in the Combat/Survivability tier
  if (toughRes.status !== "none") {
    seenKwKeys.add("TOUGH");
    const toughIdx = keywordRules.length;
    const toughSourceNote =
      toughRes.sources.length > 0 ? ` (${toughRes.sources.join(", ")})` : "";
    const toughRuleText =
      toughRes.status === "blocked"
        ? `${toughRes.blockerReason ?? "TOUGH is blocked on this model."}${toughSourceNote}`
        : toughRes.status === "spent"
        ? `TOUGH save already spent this game${toughSourceNote}. The model still retains the TOUGH Keyword for rules such as Mubarizun and Infernal Challenge.`
        : `First Out of Action result on the Injury Table is treated as Down instead${toughSourceNote}.`;
    keywordRules.push({
      name:
        toughRes.status === "spent"
          ? "🛡 TOUGH (SPENT)"
          : toughRes.status === "blocked"
          ? "🛡 TOUGH (BLOCKED)"
          : "🛡 TOUGH",
      rulesText: toughRuleText,
    });
    const toughLabel =
      toughRes.status === "spent"
        ? "🛡 TOUGH (SPENT)"
        : toughRes.status === "blocked"
        ? "🛡 TOUGH (BLOCKED)"
        : "🛡 TOUGH";
    combatTierChips.push(
      `<button type="button" id="ui-ds-tough-pill" class="ds-tough-pill is-${
        toughRes.status
      }" data-tough-state="${toughRes.status}" data-ds-kw="${toughIdx}" title="${escapeHtml(
        toughRuleText
      )}">${escapeHtml(toughLabel)}</button>`
    );
  }

  // Collect merged, cleaned unit keywords (zero AMMUNITION leaks, stripped PDF artist initials)
  const mergedUnitKwLabels: Array<{ raw: string; ref?: UnitLoadoutEntryRef }> =
    [];
  for (const ref of keywordRefs) {
    mergedUnitKwLabels.push({ raw: ref.name, ref });
  }
  for (const effKw of effectiveUnitKws) {
    mergedUnitKwLabels.push({ raw: effKw });
  }
  // Implied combat immunities: STRONG -> NEGATE HEAVY, DEMONIC -> NEGATE FIRE
  if (effectiveUnitKws.has("STRONG") && !effectiveUnitKws.has("NEGATE HEAVY")) {
    mergedUnitKwLabels.push({ raw: "NEGATE HEAVY" });
  }
  if (effectiveUnitKws.has("DEMONIC") && !effectiveUnitKws.has("NEGATE FIRE")) {
    mergedUnitKwLabels.push({ raw: "NEGATE FIRE" });
  }

  for (const item of mergedUnitKwLabels) {
    const cleaned = stripTrailingArtistInitialToken(item.raw);
    if (!cleaned) continue;
    if (isAmmunitionModifierKeyword(cleaned)) continue;
    const upper = cleaned.toUpperCase();
    if (seenKwKeys.has(upper)) continue;
    seenKwKeys.add(upper);

    const det = item.ref
      ? resolveRuleEntryDetails(catalog, "keywords", {
          ...item.ref,
          name: cleaned,
        })
      : resolveRuleEntryDetails(
          catalog,
          "keywords",
          resolveKeywordRefFromLabel(catalog, cleaned)
        );
    const displayName = stripTrailingArtistInitialToken(det.name || cleaned);
    const glossaryTip = resolveKeywordGlossaryTooltip(displayName);
    const idx = keywordRules.length;
    keywordRules.push({
      name: displayName,
      rulesText: det.rulesText || glossaryTip,
    });

    const isTaxonomy = TAXONOMY_UNIT_KEYWORDS.has(upper);
    const unscriptedTip = UNSCRIPTED_UNIT_EFFECT_KEYWORDS[upper];
    const v01Span = unscriptedTip
      ? `<span class="ds-kw-v01-tag" title="${escapeHtml(
          unscriptedTip
        )}">⚠ v0.1</span>`
      : "";
    const chipHtml = `<button type="button" class="ds-kw-chip ${
      isTaxonomy ? "is-taxonomy" : "is-combat"
    }" data-ds-kw="${idx}" data-ds-kw-tier="${
      isTaxonomy ? "taxonomy" : "combat"
    }" title="${escapeHtml(glossaryTip)}">${escapeHtml(
      displayName
    )}${v01Span}</button>`;
    if (isTaxonomy) {
      taxonomyTierChips.push(chipHtml);
    } else {
      combatTierChips.push(chipHtml);
    }
  }

  if (hasGoeticUnitTag && !seenKwKeys.has("✦ GOETIC")) {
    seenKwKeys.add("✦ GOETIC");
    const goeticIdx = keywordRules.length;
    const slotNote =
      (catModelForGoetic?.goeticSlots ?? 0) > 0
        ? ` (up to ${catModelForGoetic!.goeticSlots} purchasable Goetic Power slots)`
        : "";
    keywordRules.push({
      name: "✦ GOETIC",
      rulesText: `This model wields Goetic Powers / Spells${slotNote}, spending SIN MARKERS from eligible friendly DEMONIC models to cast spells.`,
    });
    taxonomyTierChips.push(
      `<button type="button" class="ds-kw-chip ds-kw-goetic is-taxonomy" data-ds-kw="${goeticIdx}" data-ds-kw-tier="taxonomy" data-ds-goetic-tag="true" title="Unit wields Goetic Powers / Spells">✦ GOETIC</button>`
    );
  }

  let keywordsHtml = "";
  if (combatTierChips.length > 0 || taxonomyTierChips.length > 0) {
    keywordsHtml = `
        <div class="ds-section-block ds-keywords-block" data-ds-section="keywords">
          <div class="ds-section-bar">
            <span class="field-label no-margin">Keywords &amp; Survivability</span>
          </div>
          ${
            combatTierChips.length > 0
              ? `<div class="chip-wrap ds-kw-wrap ds-kw-tier-combat">${combatTierChips.join(
                  ""
                )}</div>`
              : ""
          }
          ${
            taxonomyTierChips.length > 0
              ? `<div class="chip-wrap ds-kw-wrap ds-kw-tier-taxonomy">${taxonomyTierChips.join(
                  ""
                )}</div>`
              : ""
          }
          <div id="ui-ds-kw-drawer" class="ds-kw-drawer hidden"></div>
        </div>
      `;
  }

  return {
    combatProfileHtml,
    battlekitHtml,
    abilitiesHtml,
    campaignHtml,
    keywordsHtml,
    keywordRules,
  };
}

export function buildUnitInspectorDOM(
  ctx: PlayModeDatasheetContext,
  unitId: string,
  isDeployed = true
): void {
  const { inspectorBodyEl, store, callbacks, ui } = ctx;
  const ruleset = store.getRuleset();
  const profile = store.findUnitProfile(unitId);

  const quickZPillsHtml = QUICK_Z_PILLS.map(
    (zVal) =>
      `<button type="button" class="mini-chip" data-unit-quick-z="${zVal}">${formatSignedInches(
        zVal
      )}</button>`
  ).join("");

  // Inline compact marker pills (Blood, Bless, conditional Sin & Infection)
  const inlineMarkersHtml = ruleset.markerTypes
    .map((m) => {
      const shortLbl = INLINE_MARKER_SHORT_LABELS[m.id] ?? m.label;
      const isFactionConditional = m.id === "sin" || m.id === "infection";
      return `
          <div
            class="ds-inline-marker ${isFactionConditional ? "hidden" : ""}"
            data-inline-marker="${escapeHtml(m.id)}"
            title="${escapeHtml(m.label)} Markers"
          >
            <span class="marker-dot" style="background:${escapeHtml(m.color)}"></span>
            <span class="ds-im-name">${escapeHtml(shortLbl)}</span>
            <div class="stepper-inline">
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:-1">−</button>
              <strong class="marker-val" data-marker-val="${escapeHtml(
                m.id
              )}">0</strong>
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:1">+</button>
            </div>
          </div>
        `;
    })
    .join("");

  // Hidden 0-count faction markers accessible inside `+ Flags ▾` drawer
  const drawerFactionMarkersHtml = ruleset.markerTypes
    .filter((m) => m.id === "sin" || m.id === "infection")
    .map(
      (m) => `
          <div class="marker-stepper-row" data-drawer-marker="${escapeHtml(
            m.id
          )}">
            <span class="marker-dot" style="background:${escapeHtml(m.color)}"></span>
            <span class="marker-name">${escapeHtml(m.label)}</span>
            <div class="stepper-inline">
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:-1">−</button>
              <strong class="marker-val" data-marker-val="${escapeHtml(
                m.id
              )}">0</strong>
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:1">+</button>
            </div>
          </div>
        `
    )
    .join("");

  const flagChipsHtml = ruleset.statusFlags
    .map(
      (f) => `
          <button type="button" class="flag-chip" data-flag-toggle="${escapeHtml(
            f.id
          )}">
            ${escapeHtml(formatStatusFlagPillLabel(f, true))}
          </button>
        `
    )
    .join("");

  const datasheet = profile
    ? buildUnitDatasheetParts(ctx, profile)
    : {
        combatProfileHtml: "",
        battlekitHtml: "",
        abilitiesHtml: "",
        campaignHtml: "",
        keywordsHtml: "",
        keywordRules: [],
      };

  const markersAndStatusHtml = isDeployed
    ? `
        <div class="ds-markers-status-block" data-ds-section="markers-status">
          <div class="ds-inline-markers" id="ui-unit-inline-markers">${inlineMarkersHtml}</div>
          <div class="ds-status-strip" id="ui-unit-status-strip">
            <div class="ds-active-flags-wrap" id="ui-unit-active-flags"></div>
            <button
              type="button"
              id="ui-unit-flags-toggle"
              class="mini-chip ds-flags-toggle-btn"
              aria-expanded="${ui.flagsDrawerOpen ? "true" : "false"}"
              title="Toggle full status flags and faction markers"
            >
              ${ui.flagsDrawerOpen ? "+ Flags ▴" : "+ Flags ▾"}
            </button>
          </div>
          <div
            id="ui-unit-flags-drawer"
            class="ds-flags-drawer ${ui.flagsDrawerOpen ? "" : "hidden"}"
          >
            <div id="ui-unit-drawer-markers-wrap" class="ds-drawer-markers-wrap">
              <div class="field-label">Faction Markers</div>
              <div class="markers-grid">${drawerFactionMarkersHtml}</div>
            </div>
            <div class="field-label">Status Flags</div>
            <div class="chip-wrap">${flagChipsHtml}</div>
          </div>
          <div id="ui-unit-carried-wrap" class="hidden"></div>
          <div id="ui-unit-stowed-wrap" class="ds-stowed-prisoner-row hidden"></div>
        </div>
      `
    : "";

  const elevationControlsHtml = isDeployed
    ? `
        <div class="rs-sandbox-subblock">
          <div class="field-label">Elevation Z (Unrestricted)</div>
          <div class="z-control-row">
            <button type="button" id="ui-unit-z-dec" class="step-btn wide-step">−0.5"</button>
            <input type="number" id="ui-unit-z" class="field-input compact-input text-center" step="0.25" min="-24" max="36" />
            <button type="button" id="ui-unit-z-inc" class="step-btn wide-step">+0.5"</button>
          </div>
          <div class="chip-wrap">${quickZPillsHtml}</div>
          <button type="button" id="ui-unit-snap-z" class="action-btn secondary-btn compact-btn full-width">
            ⬇ Snap z to Terrain
          </button>
        </div>
      `
    : "";

  const sandboxFieldsHtml = `
      <div class="grid-2col align-center-row">
        <div>
          <label class="field-label" for="ui-unit-move">Move (in)</label>
          <input type="number" id="ui-unit-move" class="field-input compact-input" min="0" max="48" step="0.5" />
        </div>
        <label class="checkbox-row fly-checkbox">
          <input type="checkbox" id="ui-unit-fly" />
          <span>Fly</span>
        </label>
      </div>

      <div class="grid-2col align-center-row">
        <div>
          <label class="field-label" for="ui-unit-sil">Silhouette (in)</label>
          <input type="number" id="ui-unit-sil" class="field-input compact-input" min="0.25" max="24" step="0.25" />
        </div>
        <div class="eff-height-box" id="ui-unit-eff-height">Eff: 1.5"</div>
      </div>

      <div>
        <label class="field-label" for="ui-unit-auras">Base-Edge Auras (in, comma-sep)</label>
        <input type="text" id="ui-unit-auras" class="field-input compact-input" placeholder="e.g. 6, 8" />
      </div>
      ${
        isDeployed
          ? `
        <div>
          <label class="field-label" for="ui-unit-notes">Unit Notes</label>
          <input type="text" id="ui-unit-notes" class="field-input compact-input" maxlength="140" placeholder="Equipment / status note..." />
        </div>
      `
          : ""
      }
    `;

  const drawerIsOpen = ui.sandboxDrawerOpen;

  inspectorBodyEl.innerHTML = `
      <!-- 1. COMPACT IDENTITY HEADER -->
      <div class="ds-id-header" data-ds-section="identity">
        <div class="ds-id-top">
          <span class="ds-code-pill" id="ui-ds-code">[${escapeHtml(
            profile?.code ?? ""
          )}]</span>
          <strong class="ds-unit-name" id="ui-ds-name" title="${escapeHtml(
            profile?.name ?? ""
          )}">${escapeHtml(profile?.name ?? "")}</strong>
          <div class="ds-id-badges" id="ui-ds-badges"></div>
        </div>
        <div class="rs-submeta ds-subtitle" id="ui-unit-submeta"></div>
        <div id="ui-unit-acting-context" class="rs-acting-context hidden"></div>
        ${
          isDeployed
            ? `<div id="ui-unit-melee-prox" class="ds-engaged-strip hidden"></div>`
            : ""
        }
      </div>

      <!-- 2. 4-TILE CLICKABLE COMBAT PROFILE GRID -->
      ${datasheet.combatProfileHtml}

      <!-- 3. INLINE MARKERS + ACTIVE STATUS & + FLAGS STRIP -->
      ${markersAndStatusHtml}

      <!-- 4. ABOVE-THE-FOLD KEYWORDS & SURVIVABILITY (LIVE 🛡 TOUGH + TIERED PILLS) -->
      ${datasheet.keywordsHtml}

      <!-- 5. PLAY-MODE GROUPED COLLAPSIBLE BATTLEKIT (N) -->
      ${datasheet.battlekitHtml}

      <!-- 6. ACTIVE ABILITIES & GOETIC + COLLAPSIBLE 📋 CAMPAIGN (K) -->
      ${datasheet.abilitiesHtml}
      ${datasheet.campaignHtml}

      <!-- 6. COLLAPSIBLE BOTTOM SANDBOX & ARMOURY EDITOR DRAWER -->
      <section
        id="ui-sandbox-drawer"
        class="rs-sandbox-drawer ${drawerIsOpen ? "is-open" : ""}"
        data-sandbox-drawer
        data-open="${drawerIsOpen ? "true" : "false"}"
      >
        <button
          type="button"
          id="ui-sandbox-drawer-toggle"
          class="rs-sandbox-drawer-toggle"
          aria-expanded="${drawerIsOpen ? "true" : "false"}"
        >
          <span class="rs-sandbox-drawer-title">🔧 Sandbox &amp; Armoury Editor</span>
          <span class="rs-sandbox-drawer-chev">${drawerIsOpen ? "▾" : "▸"}</span>
        </button>
        <div
          id="ui-sandbox-drawer-body"
          class="rs-sandbox-drawer-body ${drawerIsOpen ? "" : "hidden"}"
        >
          <div class="grid-code-name">
            <div>
              <label class="field-label" for="ui-unit-code">Code</label>
              <input type="text" id="ui-unit-code" class="field-input compact-input" maxlength="8" />
            </div>
            <div>
              <label class="field-label" for="ui-unit-name">Name</label>
              <input type="text" id="ui-unit-name" class="field-input compact-input" maxlength="180" />
            </div>
          </div>

          ${elevationControlsHtml}

          <div id="ui-unit-loadout-editor-mount"></div>

          <details class="collapsible-sub rs-sandbox-profile-details">
            <summary>Sandbox Profile &amp; Notes</summary>
            <div class="sub-body">${sandboxFieldsHtml}</div>
          </details>
        </div>
      </section>
    `;

  const codeIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-unit-code"
  )!;
  const nameIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-unit-name"
  )!;
  const moveIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-unit-move"
  )!;
  const flyIn = inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-fly")!;
  const silIn = inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-sil")!;
  const aurasIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-unit-auras"
  )!;
  const zIn = inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-z");
  const notesIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-unit-notes"
  );

  for (const el of [codeIn, nameIn, moveIn, silIn, aurasIn, zIn, notesIn]) {
    if (el) bindBlurOnEnter(el);
  }

  codeIn.addEventListener("change", () => {
    store.updateUnitProfile(unitId, { code: codeIn.value });
  });
  nameIn.addEventListener("change", () => {
    store.updateUnitProfile(unitId, { name: nameIn.value });
  });
  moveIn.addEventListener("change", () => {
    const val = Number.parseFloat(moveIn.value);
    if (Number.isFinite(val)) {
      store.updateUnitProfile(unitId, { move: val });
    }
  });
  flyIn.addEventListener("change", () => {
    store.updateUnitProfile(unitId, { fly: flyIn.checked });
  });
  silIn.addEventListener("change", () => {
    const val = Number.parseFloat(silIn.value);
    if (Number.isFinite(val) && val > 0) {
      store.updateUnitProfile(unitId, { silhouetteHeight: val });
    }
  });
  aurasIn.addEventListener("change", () => {
    store.updateUnitProfile(unitId, {
      auras: parseAuraRadiiInput(aurasIn.value),
    });
  });

  zIn?.addEventListener("change", () => {
    const val = Number.parseFloat(zIn.value);
    if (Number.isFinite(val)) {
      store.updateUnitState(unitId, { z: val });
    }
  });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-unit-z-dec")
    ?.addEventListener("click", () => {
      const cur = store.getState().units[unitId]?.z ?? 0;
      store.updateUnitState(unitId, { z: cur - 0.5 });
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-unit-z-inc")
    ?.addEventListener("click", () => {
      const cur = store.getState().units[unitId]?.z ?? 0;
      store.updateUnitState(unitId, { z: cur + 0.5 });
    });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-unit-quick-z]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const zVal = Number.parseFloat(btn.dataset.unitQuickZ ?? "0");
        if (Number.isFinite(zVal)) {
          store.updateUnitState(unitId, { z: zVal });
        }
      });
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-unit-snap-z")
    ?.addEventListener("click", () => {
      store.snapUnitZToTerrain(unitId);
    });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-marker-delta]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [mId, dStr] = (btn.dataset.markerDelta ?? "").split(":");
        const delta = Number(dStr);
        if (mId && Number.isFinite(delta)) {
          store.adjustUnitMarker(unitId, mId, delta);
        }
      });
    });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-flag-toggle]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const fId = btn.dataset.flagToggle;
        if (fId) {
          store.toggleUnitFlag(unitId, fId);
          if (fId === "millstone_freed") {
            syncActiveActivationMoveAllowancesForUnit(store, unitId);
          }
        }
      });
    });

  // `+ Flags ▾` drawer toggle
  const flagsToggleBtn = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-unit-flags-toggle"
  );
  const flagsDrawerEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-flags-drawer"
  );
  flagsToggleBtn?.addEventListener("click", () => {
    ui.flagsDrawerOpen = !ui.flagsDrawerOpen;
    flagsDrawerEl?.classList.toggle("hidden", !ui.flagsDrawerOpen);
    flagsToggleBtn.textContent = ui.flagsDrawerOpen ? "+ Flags ▴" : "+ Flags ▾";
    flagsToggleBtn.setAttribute(
      "aria-expanded",
      ui.flagsDrawerOpen ? "true" : "false"
    );
  });

  notesIn?.addEventListener("change", () => {
    store.updateUnitState(unitId, { notes: notesIn.value });
  });

  inspectorBodyEl
    .querySelectorAll<HTMLElement>(".ds-ft-badge[data-ft-partner-id]")
    .forEach((badge) => {
      const partnerId = badge.dataset.ftPartnerId ?? null;
      const anchorId = badge.dataset.ftAnchorId ?? unitId;
      if (!partnerId) return;
      const enter = (): void => {
        callbacks.onHoverPartnerUnit?.(partnerId, anchorId);
      };
      const leave = (): void => {
        callbacks.onHoverPartnerUnit?.(null);
      };
      badge.addEventListener("pointerenter", enter);
      badge.addEventListener("pointerleave", leave);
      badge.addEventListener("focus", enter);
      badge.addEventListener("blur", leave);
    });

  // 1-Click Dice & Log Pre-Fill handlers (no auto-roll)
  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-prefill-action]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const [kind, rawMod] = (btn.dataset.prefillAction ?? "").split(":");
        const modVal = Number(rawMod);
        if (!Number.isFinite(modVal)) return;
        const clamped = clampInt(modVal, MIN_DICE_MOD, MAX_DICE_MOD);
        ctx.prefillActionRoll(clamped);
        const curProfile = store.findUnitProfile(unitId);
        const statName = kind === "ranged" ? "Ranged" : "Melee";
        callbacks.onToast(
          `Pre-filled Action 2D6 (${formatSignedInt(
            clamped
          )} DICE) from [${curProfile?.code ?? ""}] ${statName}.`,
          "info"
        );
      });
    });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-prefill-armour]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const armVal = Number(btn.dataset.prefillArmour ?? "0");
        if (!Number.isFinite(armVal)) return;
        const clampedArm = clampArmourMod(armVal, store.getRuleset().dice);
        const activeMode = ctx.prefillArmourRoll(clampedArm);
        const curProfile = store.findUnitProfile(unitId);
        const modeLabel =
          activeMode === "bloodbath" ? "Bloodbath 3D6" : "Injury 2D6";
        callbacks.onToast(
          `Pre-filled ${modeLabel} (Target Armour ${clampedArm}) from [${
            curProfile?.code ?? ""
          }].`,
          "info"
        );
      });
    });

  // Collapsible `🔧 Sandbox & Armoury Editor` toggle + `✎ Edit Kit` jump button
  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-sandbox-drawer-toggle")
    ?.addEventListener("click", () => {
      ctx.applySandboxDrawerOpenState(unitId, !ui.sandboxDrawerOpen);
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-ds-edit-kit-btn")
    ?.addEventListener("click", () => {
      ui.loadoutUiState.isOpen = true;
      ctx.applySandboxDrawerOpenState(unitId, true, {
        scrollToLoadout: true,
      });
    });

  // Collapsible Battlekit (N) & 📋 Campaign (K) section toggles
  const battlekitToggleBtn = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-ds-battlekit-toggle"
  );
  const battlekitBodyEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-ds-battlekit-body"
  );
  const battlekitChevEl = inspectorBodyEl.querySelector<HTMLSpanElement>(
    "#ui-ds-battlekit-chev"
  );
  battlekitToggleBtn?.addEventListener("click", () => {
    ui.battlekitDrawerOpen = !ui.battlekitDrawerOpen;
    battlekitBodyEl?.classList.toggle("hidden", !ui.battlekitDrawerOpen);
    battlekitToggleBtn.setAttribute(
      "aria-expanded",
      ui.battlekitDrawerOpen ? "true" : "false"
    );
    if (battlekitChevEl) {
      battlekitChevEl.textContent = ui.battlekitDrawerOpen ? "▾" : "▸";
    }
    const sec = battlekitToggleBtn.closest("[data-ds-section='battlekit']");
    sec?.setAttribute("data-open", ui.battlekitDrawerOpen ? "true" : "false");
  });

  const campaignToggleBtn = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-ds-campaign-toggle"
  );
  const campaignBodyEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-ds-campaign-body"
  );
  const campaignChevEl = inspectorBodyEl.querySelector<HTMLSpanElement>(
    "#ui-ds-campaign-chev"
  );
  campaignToggleBtn?.addEventListener("click", () => {
    ui.campaignDrawerOpen = !ui.campaignDrawerOpen;
    campaignBodyEl?.classList.toggle("hidden", !ui.campaignDrawerOpen);
    campaignToggleBtn.setAttribute(
      "aria-expanded",
      ui.campaignDrawerOpen ? "true" : "false"
    );
    if (campaignChevEl) {
      campaignChevEl.textContent = ui.campaignDrawerOpen ? "▾" : "▸";
    }
    const sec = campaignToggleBtn.closest("[data-ds-section='campaign']");
    sec?.setAttribute("data-open", ui.campaignDrawerOpen ? "true" : "false");
  });

  // Mount Loadout Editor ONLY when Sandbox drawer is open (zero duplicate weapon list when collapsed!)
  if (ui.sandboxDrawerOpen) {
    const loadoutMountEl = inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-loadout-editor-mount"
    );
    if (loadoutMountEl) {
      mountUnitLoadoutEditor(
        loadoutMountEl,
        store,
        unitId,
        ui.loadoutUiState,
        (msg, tone) => callbacks.onToast(msg, tone)
      );
    }
  }

  // Datasheet expandable item drawers (Battlekit + all Abilities / Powers / Skills / Scars)
  inspectorBodyEl
    .querySelectorAll<HTMLDivElement>("[data-ds-expandable]")
    .forEach((card) => {
      const toggleBtn = card.querySelector<HTMLButtonElement>(".ds-item-toggle");
      const rulesEl = card.querySelector<HTMLDivElement>(".ds-item-rules");
      const chevEl = card.querySelector<HTMLSpanElement>(".ds-chevron");
      if (!toggleBtn || !rulesEl) return;

      toggleBtn.addEventListener("click", () => {
        const willOpen = rulesEl.classList.contains("hidden");
        rulesEl.classList.toggle("hidden", !willOpen);
        card.classList.toggle("expanded", willOpen);
        toggleBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        if (chevEl) {
          chevEl.textContent = willOpen ? "▾" : "▸";
        }
      });
    });

  // Keyword chip live glossary drawer
  const kwDrawerEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-ds-kw-drawer"
  );
  const kwChips = inspectorBodyEl.querySelectorAll<HTMLButtonElement>(
    "[data-ds-kw]"
  );
  if (kwDrawerEl && kwChips.length > 0) {
    let activeKwIdx: number | null = null;
    kwChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const idx = Number(chip.dataset.dsKw);
        const kwEntry = datasheet.keywordRules[idx];
        if (!kwEntry) return;

        if (activeKwIdx === idx) {
          activeKwIdx = null;
          kwChips.forEach((c) => c.classList.remove("active"));
          kwDrawerEl.classList.add("hidden");
          kwDrawerEl.innerHTML = "";
          return;
        }

        activeKwIdx = idx;
        kwChips.forEach((c) =>
          c.classList.toggle("active", Number(c.dataset.dsKw) === idx)
        );
        kwDrawerEl.innerHTML = `
            <div class="ds-kw-drawer-title">${escapeHtml(kwEntry.name)}</div>
            <div class="ds-kw-drawer-text">${escapeHtml(kwEntry.rulesText)}</div>
          `;
        kwDrawerEl.classList.remove("hidden");
      });
    });
  }
}

export function updateUnitInspectorValues(
  ctx: PlayModeDatasheetContext,
  profile: UnitProfile,
  u: {
    x: number;
    y: number;
    z: number;
    rot: number;
    markers: Record<string, number>;
    flags: string[];
    notes?: string;
    stowedInUnitId?: string | null;
  } | null
): void {
  const { inspectorBodyEl, store } = ctx;
  const state = store.getState();
  const ruleset = store.getRuleset();
  const stats = extractEffectiveStats(store, profile);
  const effectiveFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    profile
  );

  // 1. Compact Identity Header
  const codeDisplayEl =
    inspectorBodyEl.querySelector<HTMLSpanElement>("#ui-ds-code");
  if (codeDisplayEl) {
    codeDisplayEl.textContent = `[${profile.code}]`;
  }
  const nameDisplayEl =
    inspectorBodyEl.querySelector<HTMLElement>("#ui-ds-name");
  if (nameDisplayEl) {
    nameDisplayEl.textContent = profile.name;
    nameDisplayEl.title = `[${profile.code}] ${profile.name}`;
  }
  const badgesEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-ds-badges"
  );
  if (badgesEl) {
    const sideCls = profile.side === "south" ? "side-south" : "side-north";
    const sideBadge = `<span class="ds-side-badge ${sideCls}">${profile.side.toUpperCase()}</span>`;
    const benchBadge = !u ? `<span class="rs-bench-pill">BENCH</span>` : "";
    const campaignBadge = isCampaignUnitOrRoster(state, profile)
      ? `<span class="ds-campaign-badge" title="Campaign Warband / Veteran Unit">★ Campaign</span>`
      : "";
    const greatWarBountyBadge =
      state.matchConfig?.scenarioId === "great_war"
        ? (() => {
            const b = computeGreatWarUnitBounty(state, ruleset, profile);
            const tip = `Great War Bounty: ⌈${b.ducats}D / 10⌉ (${b.ducatsVp}) + ${b.glory}G × 3 (${b.gloryVp}) = ${b.vp} VP when taken Out of Action`;
            return `<span class="ds-bounty-pill" data-great-war-bounty-vp="${b.vp}" title="${escapeHtml(
              tip
            )}">🏆 ${b.vp} VP</span>`;
          })()
        : "";
    const scenarioCounter =
      state.scenarioState?.unitScenarioCounters?.[profile.id];
    const ichorSamplesBadge =
      state.matchConfig?.scenarioId === "from_below" &&
      scenarioCounter &&
      scenarioCounter.count > 0
        ? `<span class="ds-bounty-pill" data-ichor-samples="${scenarioCounter.count}" title="Carried Ichor Sample Markers (1 VP each when secured at North/South DZ rear long edge; dropped on Out of Action)">🧪 Ichor Samples: ${scenarioCounter.count}</span>`
        : "";
    let stowedBadge = "";
    if (u?.stowedInUnitId) {
      const carrierProf = store.findUnitProfile(u.stowedInUnitId);
      stowedBadge = `<span class="ds-bounty-pill" data-stowed-in="${escapeHtml(
        u.stowedInUnitId
      )}" title="Devoured & stowed off-board (counts as Down for Initiative/Morale; dies at 6 Blood or End of Game)">🦷 Inside [${escapeHtml(
        carrierProf?.code ?? u.stowedInUnitId
      )}]</span>`;
    } else {
      for (const s of ["south", "north"] as const) {
        for (const vp of state.rosters[s].profiles) {
          const vu = state.units[vp.id];
          if (vu && vu.stowedInUnitId === profile.id && !vu.flags.includes("ooa")) {
            const vBlood = vu.markers.blood ?? 0;
            const vSin = vu.markers.sin ?? 0;
            stowedBadge = `<span class="ds-bounty-pill" data-stowed-victim="${escapeHtml(
              vp.id
            )}" title="Devoured model held inside [${escapeHtml(profile.code)}]: [${escapeHtml(
              vp.code
            )}] ${escapeHtml(vp.name)} (${vBlood}/6 Blood${
              vSin > 0 ? `, ${vSin} Sin` : ""
            }). Grants REGENERATE 1 and Goetic fuel.">🦷 [${escapeHtml(
              vp.code
            )}] 🩸${vBlood}/6${vSin > 0 ? ` 😈${vSin}` : ""}</span>`;
            break;
          }
        }
        if (stowedBadge) break;
      }
    }
    badgesEl.innerHTML = `${sideBadge}${greatWarBountyBadge}${ichorSamplesBadge}${stowedBadge}${campaignBadge}${benchBadge}`;
  }

  const submetaEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-submeta"
  );
  if (submetaEl) {
    const arch = (profile.unitTypeLabel ?? profile.unitType ?? "").trim();
    const baseStr = formatCompactBaseLabel(profile.base);
    const zStr = u ? `Z ${formatSignedInches(u.z)}` : "Undeployed";
    const ducats = stats?.costDucats ?? profile.ducats ?? 0;
    const glory = stats?.costGlory ?? profile.glory ?? 0;
    const costParts: string[] = [];
    if (ducats > 0) costParts.push(`${ducats}D`);
    if (glory > 0) costParts.push(`${glory}G`);
    const costStr = costParts.join(" / ");

    const parts = [arch || null, baseStr, zStr, costStr || null].filter(
      Boolean
    ) as string[];
    const compactSub = parts.join(" • ");
    const fullTooltip = u
      ? `${compactSub} • Pos (${u.x.toFixed(2)}", ${u.y.toFixed(
          2
        )}") • Facing ${Math.round(u.rot)}°`
      : `${compactSub} • Bench`;
    submetaEl.textContent = compactSub;
    submetaEl.title = fullTooltip;
  }

  const actingCtxEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-acting-context"
  );
  if (actingCtxEl) {
    const act = state.activeActivation;
    const ct = store.getCombatTargeting();
    const chips: string[] = [];

    if (act && act.unitId !== profile.id) {
      const actingProfile = store.findUnitProfile(act.unitId);
      if (actingProfile) {
        chips.push(
          `<button type="button" class="mini-chip active" data-rs-focus-unit="${escapeHtml(
            actingProfile.id
          )}" title="Click to inspect currently activating unit [${escapeHtml(
            actingProfile.code
          )}] ${escapeHtml(actingProfile.name)}">↩ Acting: ▶ [${escapeHtml(
            actingProfile.code
          )}]</button>`
        );
      }
    }
    if (ct && ct.attackerId !== profile.id && ct.attackerId !== act?.unitId) {
      const atkProfile = store.findUnitProfile(ct.attackerId);
      if (atkProfile) {
        chips.push(
          `<button type="button" class="mini-chip active" data-rs-focus-unit="${escapeHtml(
            atkProfile.id
          )}" title="Click to inspect current attacker [${escapeHtml(
            atkProfile.code
          )}] ${escapeHtml(atkProfile.name)}">↩ Attacker: ⚔ [${escapeHtml(
            atkProfile.code
          )}]</button>`
        );
      }
    }

    if (chips.length > 0) {
      actingCtxEl.classList.remove("hidden");
      actingCtxEl.innerHTML = `<span class="rs-micro-hint">Inspecting [${escapeHtml(
        profile.code
      )}]</span>${chips.join("")}`;
      actingCtxEl
        .querySelectorAll<HTMLButtonElement>("[data-rs-focus-unit]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const uid = btn.dataset.rsFocusUnit;
            if (uid) {
              store.selectEntity(
                { kind: "unit", id: uid },
                { forceFocus: true }
              );
            }
          });
        });
    } else {
      actingCtxEl.classList.add("hidden");
      actingCtxEl.innerHTML = "";
    }
  }

  // Conditional Engaged <= 1" pill (hidden completely when clear / OoA)
  const meleeBoxEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-melee-prox"
  );
  if (meleeBoxEl && u) {
    const meleeRange = ruleset.movement.meleeRangeInches;
    if (isUnitNonBlocking(u, ruleset.statusFlags)) {
      meleeBoxEl.classList.add("hidden");
      meleeBoxEl.innerHTML = "";
    } else {
      const others = store.getActiveUnitFootprints(profile.id);
      const nearby: {
        id: string;
        code: string;
        name: string;
        opposing: boolean;
        gap3D: number;
      }[] = [];

      for (const other of others) {
        const gap2D = measureBaseEdgeGap2D(
          { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
          other
        ).gap2D;
        const gap3D = measureBaseEdgeGap3D(gap2D, u.z, other.z);
        if (gap3D <= meleeRange + 1e-4) {
          const pOther = store.findUnitProfile(other.id);
          nearby.push({
            id: other.id,
            code: pOther?.code ?? other.id,
            name: pOther?.name ?? "Unit",
            opposing: other.side !== profile.side,
            gap3D,
          });
        }
      }

      nearby.sort(
        (a, b) => Number(b.opposing) - Number(a.opposing) || a.gap3D - b.gap3D
      );

      if (nearby.length === 0) {
        meleeBoxEl.classList.add("hidden");
        meleeBoxEl.innerHTML = "";
      } else {
        const hasOpposing = nearby.some((n) => n.opposing);
        const prefixLabel = hasOpposing
          ? `⚔ Engaged ≤${meleeRange}":`
          : `Adjacent ≤${meleeRange}":`;
        meleeBoxEl.classList.remove("hidden");
        meleeBoxEl.classList.toggle("is-engaged", hasOpposing);
        meleeBoxEl.innerHTML = `
            <span class="ds-engaged-lbl">${escapeHtml(prefixLabel)}</span>
            ${nearby
              .map((item) => {
                const distStr =
                  item.gap3D <= 0.02 ? `0.00"` : `${item.gap3D.toFixed(2)}"`;
                const cls = item.opposing
                  ? "melee-prox-pill opposing"
                  : "melee-prox-pill friendly";
                return `<button type="button" class="${cls}" data-jump-unit="${escapeHtml(
                  item.id
                )}" title="${escapeHtml(
                  `[${item.code}] ${item.name} (${distStr})`
                )}">[${escapeHtml(item.code)}]</button>`;
              })
              .join("")}
          `;

        meleeBoxEl
          .querySelectorAll<HTMLButtonElement>("[data-jump-unit]")
          .forEach((btn) => {
            btn.addEventListener("click", () => {
              const targetId = btn.dataset.jumpUnit;
              if (targetId) {
                store.selectEntity({ kind: "unit", id: targetId });
              }
            });
          });
      }
    }
  }

  const nameInEl = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-unit-name"
  );
  if (nameInEl) {
    nameInEl.title = profile.name;
  }

  const dsMoveValEl = inspectorBodyEl.querySelector<HTMLElement>(
    "#ui-ds-move-val"
  );
  if (dsMoveValEl) {
    const curState = store.getState();
    const curRuleset = store.getRuleset();
    const moveEval = evaluateMove(curState, profile.id, {
      ruleset: curRuleset,
      intent: "move",
      stoodUpFromDown: false,
      isDownOrStayingDown: false,
    });
    const effMoveVal = moveEval.standardAllowanceInches;
    const effFly = Boolean(
      profile.fly ||
        (profile.keywords ?? []).some((k) => k.trim().toUpperCase() === "FLYING") ||
        (profile.loadout?.keywords ?? []).some(
          (k) => k.name.trim().toUpperCase() === "FLYING"
        )
    );
    dsMoveValEl.textContent = `${effMoveVal}"${effFly ? " FLY" : ""}`;
    const moveTileEl = inspectorBodyEl.querySelector<HTMLElement>(
      "#ui-ds-move-tile"
    );
    if (moveTileEl) {
      const baseMoveVal = moveEval.baseCatalogMoveInches;
      moveTileEl.title =
        moveEval.moveModifiers.length > 0 ||
        Math.abs(effMoveVal - baseMoveVal) > 1e-4
          ? `Base ${baseMoveVal}" • ${moveEval.moveModifiers
              .map((m) => m.label)
              .join(" • ")}`
          : effFly
          ? `Flying Movement (Base ${baseMoveVal}")`
          : `Infantry Movement (Base ${baseMoveVal}")`;
    }
  }

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-code"),
    profile.code
  );
  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-name"),
    profile.name
  );
  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-move"),
    `${profile.move}`
  );
  const flyIn = inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-fly");
  if (flyIn) flyIn.checked = profile.fly;

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-sil"),
    `${profile.silhouetteHeight}`
  );
  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-auras"),
    formatAuraRadiiInput(profile.auras)
  );

  if (!u) {
    const effEl = inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-eff-height"
    );
    if (effEl) {
      effEl.textContent = `Eff: ${profile.silhouetteHeight}"`;
      effEl.classList.remove("halved");
    }
    return;
  }

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-z"),
    `${u.z}`
  );
  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-notes"),
    u.notes ?? ""
  );

  const effH = getEffectiveSilhouetteHeight(profile, u, ruleset.statusFlags);
  const isHalved = Math.abs(effH - profile.silhouetteHeight) > 1e-4;
  const effEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-eff-height"
  );
  if (effEl) {
    effEl.textContent = isHalved
      ? `Eff: ${effH}" (½ Height)`
      : `Eff: ${effH}"`;
    effEl.classList.toggle("halved", isHalved);
  }

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-unit-quick-z]")
    .forEach((btn) => {
      const zVal = Number.parseFloat(btn.dataset.unitQuickZ ?? "NaN");
      btn.classList.toggle("active", Math.abs(u.z - zVal) < 1e-4);
    });

  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const underPiece = getTopmostTerrainAtPoint(
    { x: u.x, y: u.y },
    state.terrain,
    { ignoreTag: impassableTag }
  );
  const snapTargetZ = underPiece ? underPiece.floorZ : 0;
  const snapBtn = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-unit-snap-z"
  );
  if (snapBtn) {
    const where = underPiece ? underPiece.label : "Ground";
    snapBtn.textContent = `⬇ Snap z to Terrain (${formatSignedInches(
      snapTargetZ
    )} ${where})`;
  }

  // Inline vs drawer visibility for conditional faction markers (Sin, Infection)
  const showSinInline =
    (u.markers.sin ?? 0) > 0 ||
    isCourtOrGoeticContext(state, profile, effectiveFid);
  const showInfInline =
    (u.markers.infection ?? 0) > 0 ||
    isBlackGrailContext(state, profile, effectiveFid);

  const sinInlineEl = inspectorBodyEl.querySelector<HTMLElement>(
    '[data-inline-marker="sin"]'
  );
  const sinDrawerEl = inspectorBodyEl.querySelector<HTMLElement>(
    '[data-drawer-marker="sin"]'
  );
  sinInlineEl?.classList.toggle("hidden", !showSinInline);
  sinDrawerEl?.classList.toggle("hidden", showSinInline);

  const infInlineEl = inspectorBodyEl.querySelector<HTMLElement>(
    '[data-inline-marker="infection"]'
  );
  const infDrawerEl = inspectorBodyEl.querySelector<HTMLElement>(
    '[data-drawer-marker="infection"]'
  );
  infInlineEl?.classList.toggle("hidden", !showInfInline);
  infDrawerEl?.classList.toggle("hidden", showInfInline);

  const drawerMarkersWrap = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-drawer-markers-wrap"
  );
  if (drawerMarkersWrap) {
    drawerMarkersWrap.classList.toggle("hidden", showSinInline && showInfInline);
  }

  for (const m of ruleset.markerTypes) {
    const count = u.markers[m.id] ?? 0;
    inspectorBodyEl
      .querySelectorAll<HTMLElement>(`[data-marker-val="${m.id}"]`)
      .forEach((valEl) => {
        valEl.textContent = `${count}`;
        valEl.classList.toggle("nonzero", count > 0);
      });
    inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>(`[data-marker-delta="${m.id}:-1"]`)
      .forEach((decBtn) => {
        decBtn.disabled = count <= 0;
      });
    inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>(`[data-marker-delta="${m.id}:1"]`)
      .forEach((incBtn) => {
        incBtn.disabled = count >= m.max;
      });
  }

  // Active-only status pills strip (clickable to toggle off) + full 9-flag grid state
  const activeFlagsWrap = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-active-flags"
  );
  if (activeFlagsWrap) {
    const activeDefs = [
      ...ruleset.statusFlags.filter((f) => u.flags.includes(f.id)),
      ...u.flags
        .filter(
          (fid) =>
            fid in EXTRA_DISPLAY_STATUS_LABELS &&
            !ruleset.statusFlags.some((f) => f.id === fid)
        )
        .map((fid) => ({
          id: fid,
          label: EXTRA_DISPLAY_STATUS_LABELS[fid]!,
          halvesHeight: false,
        })),
    ];
    const wardedChipHtml = unitHasActiveSacrificialLamb(
      profile,
      u,
      ruleset.catalog
    )
      ? `<span class="ds-active-flag-pill flag-id-warded_by_blood" title="Sacrificial Lamb (Warded by Blood): ignores first 1 Blood Marker placed this match">🐑 Warded by Blood</span>`
      : "";
    activeFlagsWrap.innerHTML =
      wardedChipHtml +
      activeDefs
        .map(
          (f) =>
            `<button type="button" class="ds-active-flag-pill flag-id-${escapeHtml(
              f.id
            )}" data-active-flag-off="${escapeHtml(
              f.id
            )}" title="Click to clear ${escapeHtml(f.label)}">${escapeHtml(
              formatStatusFlagPillLabel(f, false)
            )}</button>`
        )
        .join("");
    activeFlagsWrap
      .querySelectorAll<HTMLButtonElement>("[data-active-flag-off]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const fId = btn.dataset.activeFlagOff;
          if (fId) {
            store.toggleUnitFlag(profile.id, fId);
            if (fId === "millstone_freed") {
              syncActiveActivationMoveAllowancesForUnit(store, profile.id);
            }
          }
        });
      });
  }

  const editKitBtnEl = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-ds-edit-kit-btn"
  );
  if (editKitBtnEl) {
    const hideTopEdit =
      state.matchConfig != null && !state.activeActivation?.refereeOverride;
    editKitBtnEl.classList.toggle("hidden", hideTopEdit);
  }

  const toughPillEl = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-ds-tough-pill"
  );
  if (toughPillEl) {
    const liveTough = resolveUnitToughStatus(
      state,
      ruleset.catalog,
      effectiveFid,
      profile,
      u as UnitState | null
    );
    if (liveTough.status !== "none") {
      toughPillEl.setAttribute("data-tough-state", liveTough.status);
      toughPillEl.classList.remove("is-ready", "is-spent", "is-blocked");
      toughPillEl.classList.add(`is-${liveTough.status}`);
      toughPillEl.textContent =
        liveTough.status === "spent"
          ? "🛡 TOUGH (SPENT)"
          : liveTough.status === "blocked"
          ? "🛡 TOUGH (BLOCKED)"
          : "🛡 TOUGH";
      const srcNote =
        liveTough.sources.length > 0 ? ` (${liveTough.sources.join(", ")})` : "";
      toughPillEl.title =
        liveTough.status === "blocked"
          ? `${liveTough.blockerReason ?? "TOUGH is blocked on this model."}${srcNote}`
          : liveTough.status === "spent"
          ? `TOUGH save already spent this game${srcNote}. The model still retains the TOUGH Keyword for rules such as Mubarizun and Infernal Challenge.`
          : `First Out of Action result on the Injury Table is treated as Down instead${srcNote}.`;
    }
  }

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-flag-toggle]")
    .forEach((btn) => {
      const fId = btn.dataset.flagToggle ?? "";
      btn.classList.toggle("active", u.flags.includes(fId));
    });

  const carriedWrap = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-carried-wrap"
  );
  if (carriedWrap) {
    const carried = state.scenarioMarkers.filter(
      (m) => m.carriedByUnitId === profile.id
    );
    if (carried.length === 0) {
      carriedWrap.classList.add("hidden");
      carriedWrap.innerHTML = "";
    } else {
      carriedWrap.classList.remove("hidden");
      carriedWrap.innerHTML = `
          <div class="field-label">Carrying Marker</div>
          <div class="chip-wrap">
            ${carried
              .map(
                (m) =>
                  `<button type="button" class="mini-chip active" data-inspect-carried="${escapeHtml(
                    m.id
                  )}">⊕ ${escapeHtml(m.label)} (Inspect)</button>`
              )
              .join("")}
          </div>
        `;
      carriedWrap
        .querySelectorAll<HTMLButtonElement>("[data-inspect-carried]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const mid = btn.dataset.inspectCarried;
            if (mid) store.selectEntity({ kind: "marker", id: mid });
          });
        });
    }
  }

  const stowedWrap = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-unit-stowed-wrap"
  );
  if (stowedWrap) {
    const stowedPrisoners: Array<{ prof: UnitProfile; st: UnitState }> = [];
    for (const s of ["south", "north"] as const) {
      for (const vp of state.rosters[s].profiles) {
        const vu = state.units[vp.id];
        if (vu && vu.stowedInUnitId === profile.id && !vu.flags.includes("ooa")) {
          stowedPrisoners.push({ prof: vp, st: vu });
        }
      }
    }
    if (stowedPrisoners.length === 0) {
      stowedWrap.classList.add("hidden");
      stowedWrap.innerHTML = "";
    } else {
      stowedWrap.classList.remove("hidden");
      stowedWrap.innerHTML = stowedPrisoners
        .map(({ prof: vp, st: vu }) => {
          const vBlood = vu.markers.blood ?? 0;
          const vSin = vu.markers.sin ?? 0;
          const vInf = vu.markers.infection ?? 0;
          const vBless = vu.markers.blessing ?? 0;
          const parts: string[] = [`${vBlood}/6 🩸`];
          if (vSin > 0) parts.push(`${vSin} ⛧`);
          if (vInf > 0) parts.push(`${vInf} ☣`);
          if (vBless > 0) parts.push(`${vBless} ✦`);
          return `<button type="button" class="mini-chip active ds-stowed-prisoner-chip" data-inspect-stowed="${escapeHtml(
            vp.id
          )}" title="Off-board stowed prisoner (counts as Down for Initiative/Morale; markers remain valid Goetic fuel; dies at 6 Blood or End of Game). Click to inspect.">🦷 Stowed: [${escapeHtml(
            vp.code
          )}] ${escapeHtml(vp.name)} (${parts.join(", ")})</button>`;
        })
        .join("");
      stowedWrap
        .querySelectorAll<HTMLButtonElement>("[data-inspect-stowed]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const uid = btn.dataset.inspectStowed;
            if (uid) store.selectEntity({ kind: "unit", id: uid });
          });
        });
    }
  }
}
