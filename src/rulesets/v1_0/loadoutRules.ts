import type {
  AuraSpec,
  CatalogArmouryEntry,
  CatalogEquipmentDef,
  CatalogGlobalBattlekitRule,
  CatalogModelDef,
  MatchState,
  RulesCurrency,
  RulesetCatalog,
  RulesetConstants,
  UnitLoadout,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  factionInheritsFrom,
  getFactionAncestryChain,
  resolveCatalogEquipment,
  resolveCatalogFaction,
  resolveCatalogModel,
  resolveCatalogUpgrade,
  resolveFactionRosterModels,
  resolveKeywordRefFromLabel,
  resolveUnitAuras,
} from "./index";

/* ============================================================================
 * Paid Unit-Entry Upgrade Definitions (Never Active Unless Purchased/Equipped)
 * ========================================================================== */

export interface UnitEntryUpgradeDef {
  id: string;
  name: string;
  cost: number;
  currency: RulesCurrency;
  addedKeywords: string[];
  rulesText: string;
  forBaseModelIds: readonly string[];
  requiredFactionId?: string;
  allowDescendants?: boolean;
  excludedFactionIds?: readonly string[];
  allowEliteInRequiredFaction?: boolean;
}

export const PAID_UNIT_ENTRY_UPGRADES: readonly UnitEntryUpgradeDef[] = [
  {
    id: "ab_corpsecandles",
    name: "Corpse Candles",
    cost: 5,
    currency: "ducats",
    addedKeywords: ["FEAR"],
    rulesText: "A Hell Knight can have the FEAR Keyword at a cost of +5 Ducats.",
    forBaseModelIds: ["md_hellknight"],
  },
  {
    id: "ab_auxiliasorcerer",
    name: "Auxilia Sorcerer",
    cost: 5,
    currency: "ducats",
    addedKeywords: ["LEADER"],
    rulesText: "A Sorcerer can have the LEADER Keyword at a cost of +5 Ducats.",
    forBaseModelIds: ["md_sorcerer"],
  },
  {
    id: "ab_hellfirespit",
    name: "Hellfire Spit",
    cost: 10,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      'Hellfire Spit ACTION (+10 Ducats): If this Pit Locust has 2 or more SIN MARKERS next to it, it can make a Ranged Attack with a Range of 4" (ASSAULT, FIRE, FLAMETHROWER).',
    forBaseModelIds: ["md_pitlocust"],
    requiredFactionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
  },
  {
    id: "ab_lightskirmishers",
    name: "Light Skirmishers",
    cost: 5,
    currency: "ducats",
    addedKeywords: ["SKIRMISHER"],
    rulesText:
      "Any number of Azebs can have the SKIRMISHER Keyword at a cost of +5 Ducats each.",
    forBaseModelIds: ["md_azeb"],
  },
  {
    id: "ab_assassinacolytes",
    name: "Assassin Acolytes",
    cost: 10,
    currency: "ducats",
    addedKeywords: ["INFILTRATOR"],
    rulesText:
      "Up to 3 Azebs in an Assassins of Alamut Warband may gain the INFILTRATOR Keyword for +10 Ducats each.",
    forBaseModelIds: ["md_azeb"],
    requiredFactionId: "fc_ironsultanate_fv_assassinsofalamut",
  },
  {
    id: "ab_maddeningbuzzing",
    name: "Maddening Buzzing",
    cost: 10,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      'Up to 1 Herald of Beelzebub can have Maddening Buzzing (+10 Ducats): Success Rolls taken by enemy models within 8" become Risky Success Rolls.',
    forBaseModelIds: ["md_heraldofbeelzebub"],
  },
  {
    id: "ab_infestedcarcasses",
    name: "Infested Carcasses",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "A Grail Hound can add the INFECTION MARKERS Keyword to its Melee Attacks at a cost of +5 Ducats each.",
    forBaseModelIds: ["md_houndsoftheblackgrail"],
  },
  {
    id: "ab_janissaryveteran",
    name: "Janissary Veteran",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      'You can make the Yüzbaşı a Janissary Veteran with the Mehterân ability (+1 DICE to Dash within 4" of a Musical Instrument or Regimental Kaşık) at a cost of +5 Ducats.',
    forBaseModelIds: ["md_yuzbasicaptain", "md_silahdar"],
  },
  {
    id: "ab_trenchmoles",
    name: "Trench Moles",
    cost: 10,
    currency: "ducats",
    addedKeywords: ["INFILTRATOR"],
    rulesText:
      "Up to 2 Yeomen (3 at 1000+ Ducats) may gain the INFILTRATOR Keyword for +10 Ducats each.",
    forBaseModelIds: ["md_yeoman"],
    excludedFactionIds: [
      "fc_newantioch_fv_expeditionaryforcesofabyssinia",
      "fc_newantioch_fv_papalstatesinterventionforce",
      "fc_newantioch_fv_freestateofprussia",
    ],
  },
  {
    id: "ab_forwardpositions",
    name: "Forward Positions",
    cost: 10,
    currency: "ducats",
    addedKeywords: ["INFILTRATOR"],
    rulesText:
      "Up to 2 Prussian Stosstruppen may gain the INFILTRATOR Keyword for +10 Ducats each.",
    forBaseModelIds: ["md_stosstruppen"],
    requiredFactionId: "fc_newantioch_fv_freestateofprussia",
  },
  {
    id: "ab_rapidassault",
    name: "Rapid Assault (Athleticism)",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Prussian Hauptmann and Stosstruppen may buy Rapid Assault (+1 DICE on Dash ACTION) for +5 Ducats each.",
    forBaseModelIds: ["md_hauptmann", "md_stosstruppen"],
    requiredFactionId: "fc_newantioch_fv_freestateofprussia",
  },
  {
    id: "ab_chewa",
    name: "Chewa",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      'Abyssinian Shock Troopers and ELITE models may buy Chewa (+1D Melee per other friendly within 1" of target, max +2D) for +5 Ducats.',
    forBaseModelIds: [
      "md_shocktrooper",
      "md_lieutenant",
      "md_trenchcleric",
      "md_holywarrior",
    ],
    requiredFactionId: "fc_newantioch_fv_expeditionaryforcesofabyssinia",
    allowEliteInRequiredFaction: true,
  },
  {
    id: "ab_flanking",
    name: "Flanking",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Up to 4 Abyssinian Yeomen may buy Flanking for +5 Ducats each.",
    forBaseModelIds: ["md_yeoman"],
    requiredFactionId: "fc_newantioch_fv_expeditionaryforcesofabyssinia",
  },
  {
    id: "ab_berserker",
    name: "Berserker",
    cost: 15,
    currency: "ducats",
    addedKeywords: ["NEGATE FEAR"],
    rulesText:
      "Éire Lieutenant or one Fianna may upgrade to Berserker (+15 Ducats): NEGATE FEAR, never receives BLOOD MARKERS, cannot equip Armour (Shields legal).",
    forBaseModelIds: ["md_lieutenant", "md_shocktrooper"],
    requiredFactionId: "fc_newantioch_fv_eirerangers",
  },
  {
    id: "ab_fianna",
    name: "Fianna",
    cost: 10,
    currency: "ducats",
    addedKeywords: ["INFILTRATOR", "SKIRMISHER"],
    rulesText:
      "Éire Shock Troopers may upgrade to Fianna (INFILTRATOR, SKIRMISHER) for +10 Ducats each.",
    forBaseModelIds: ["md_shocktrooper"],
    requiredFactionId: "fc_newantioch_fv_eirerangers",
  },
  {
    id: "ab_gunslinger",
    name: "Gunslinger (Fury of Saint Ernest)",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Red Brigade Lieutenant may buy the Gunslinger Skill for +5 Ducats.",
    forBaseModelIds: ["md_lieutenant"],
    requiredFactionId: "fc_newantioch_fv_theredbrigade",
  },
  {
    id: "ab_loyalhound",
    name: "Loyal Hound",
    cost: 5,
    currency: "ducats",
    addedKeywords: ["FIRETEAM"],
    rulesText:
      "Up to 2 Red Brigade Trench Dogs and 2 non-Dog handlers may buy FIRETEAM (Loyal Hound) for +5 Ducats each.",
    forBaseModelIds: [
      "md_trenchdogsoftheredbrigade",
      "md_lieutenant",
      "md_sniperpriest",
      "md_trenchcleric",
      "md_yeoman",
      "md_shocktrooper",
      "md_combatengineer",
      "md_mechanisedheavyinfantry",
      "md_combatmedic",
      "md_crimsoncommunicant",
    ],
    requiredFactionId: "fc_newantioch_fv_theredbrigade",
  },
  {
    id: "ab_attackdog",
    name: "Special Training: Attack Dog",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Red Brigade Trench Dog Special Training (+5 Ducats): +1 DICE Melee Characteristic.",
    forBaseModelIds: ["md_trenchdogsoftheredbrigade"],
    requiredFactionId: "fc_newantioch_fv_theredbrigade",
  },
  {
    id: "ab_guarddog",
    name: "Special Training: Guard Dog",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      'Red Brigade Trench Dog Special Training (+5 Ducats, Limit: 1): 16" enemy INFILTRATOR exclusion and blind Charge.',
    forBaseModelIds: ["md_trenchdogsoftheredbrigade"],
    requiredFactionId: "fc_newantioch_fv_theredbrigade",
  },
  {
    id: "ab_mercydog",
    name: "Special Training: Mercy Dog",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Red Brigade Trench Dog Special Training (+5 Ducats, Limit: 2): carries Medi-kit and drags Down allies at half Move.",
    forBaseModelIds: ["md_trenchdogsoftheredbrigade"],
    requiredFactionId: "fc_newantioch_fv_theredbrigade",
  },
  {
    id: "up_heretictrooper_hereticlegionnaire",
    name: "Heretic Legionnaire",
    cost: 10,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Upgrades a Heretic Trooper (+10 Ducats) to +1 DICE Ranged or Melee (upgraded count cannot exceed standard Heretic Troopers).",
    forBaseModelIds: ["md_heretictrooper"],
  },
  {
    id: "up_hereticraider_legionnaire",
    name: "Heretic Raider Legionnaire",
    cost: 10,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Upgrades a Heretic Raider (+10 Ducats) to +1 DICE Ranged or Melee (upgraded count cannot exceed standard Heretic Raiders).",
    forBaseModelIds: ["md_hereticraiders"],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders",
    allowDescendants: true,
  },
  {
    id: "ab_unseenadvance",
    name: "Unseen Advance",
    cost: 10,
    currency: "ducats",
    addedKeywords: ["INFILTRATOR"],
    rulesText:
      "Up to 3 non-ELITE models in Heretic Naval Raiders (or Drowned Choir / Leviathan Shoal) may gain INFILTRATOR for +10 Ducats each.",
    forBaseModelIds: [
      "md_hereticraiders",
      "md_wretchedheretic",
      "md_wretchedheretic_hereticnavalraiders",
      "md_anointedhereticraiders",
      "md_seahag",
    ],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders",
    allowDescendants: true,
  },
  {
    id: "ab_abyssalarmour",
    name: "Abyssal Armour",
    cost: 5,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Abyssal Commando wearing Reinforced Armour (+5 Ducats): water counts as Open terrain and grants Cover + Fade eligibility when area exceeds a 32mm base.",
    forBaseModelIds: ["md_abyssalcommando"],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders",
    allowDescendants: true,
  },
  {
    id: "ab_leviathanbell",
    name: "Leviathan Bell",
    cost: 10,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Drowned Chorister only (+10 Ducats): skip Risky rolls on Climb/Jump and skip Falling Injury Rolls.",
    forBaseModelIds: ["md_drownedchorister"],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders",
    allowDescendants: true,
  },
  {
    id: "ab_infernalmine",
    name: "Infernal Mine",
    cost: 10,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Sea Hag upgrade (+10 Ducats): allows Infernal Bomb to remain as a proximity mine marker (marker/interrupt deferred to v0.2).",
    forBaseModelIds: ["md_seahag"],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders",
    allowDescendants: true,
  },
  {
    id: "ab_leviathalchorus",
    name: "Leviathal Chorus",
    cost: 20,
    currency: "ducats",
    addedKeywords: ["LEADER", "TOUGH"],
    rulesText:
      "Mandatory on 1 Drowned Chorister in The Drowned Choir (+20 Ducats): 40mm base, LEADER, TOUGH, replaces Unholy Hymns with Dread Harmony.",
    forBaseModelIds: ["md_drownedchorister"],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
  },
  {
    id: "ab_chosenelite",
    name: "Only the Strong Survive (ELITE Anointed)",
    cost: 0,
    currency: "ducats",
    addedKeywords: ["ELITE"],
    rulesText:
      "Up to 1 Anointed Heretic Raider in The Leviathan Shoal may be recruited with the ELITE Keyword at 0 Ducats.",
    forBaseModelIds: ["md_anointedhereticraiders"],
    requiredFactionId: "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
  },
  {
    id: "ab_zealotstrength",
    name: "Zealot Strength",
    cost: 5,
    currency: "ducats",
    addedKeywords: ["STRONG"],
    rulesText:
      "Grants STRONG (+5 Ducats); increases base size to 32mm on Trench Pilgrims, Leper-Pilgrims, and Martyr Penitents. In Cavalcade of the Tenth Plague, up to 1 Stigmatic Nun may also buy STRONG (+5D).",
    forBaseModelIds: [
      "md_castigator",
      "md_lazaristcastigator",
      "md_leperknight",
      "md_trenchpilgrim",
      "md_leperpilgrims",
      "md_stigmaticnun",
      "md_stigmaticnun_processionofthesacredaffliction",
      "md_stigmaticnun_saintmethodius",
    ],
  },
  {
    id: "ab_martyrpenitent",
    name: "Martyr Penitent",
    cost: 15,
    currency: "ducats",
    addedKeywords: [],
    rulesText:
      "Resurrected Trench Pilgrim / Leper-Pilgrim (45D total / +15D): +1D Melee, -1 INJURY DICE on Injury Rolls against it, immune to Martyrdom Pills. Banned in Cavalcade of the Tenth Plague and Saint Methodius.",
    forBaseModelIds: ["md_trenchpilgrim", "md_leperpilgrims"],
    excludedFactionIds: [
      "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
    ],
  },
  {
    id: "ab_wrathofgod",
    name: "Wrath of God",
    cost: 15,
    currency: "ducats",
    addedKeywords: ["NEGATE FEAR"],
    rulesText:
      "Up to 1 Lazarist Castigator, Leper-Knight, Leper-Pilgrim, or Martyr Penitent (+15D): NEGATE FEAR, 32mm base, immune to Blood Markers, cannot equip Ranged Weapons or Armour (Shields & Grenades allowed).",
    forBaseModelIds: [
      "md_lazaristcastigator",
      "md_leperknight",
      "md_leperpilgrims",
    ],
    requiredFactionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
    allowDescendants: true,
  },
  // Core Rulebook p. 74: 1G Trench Companion optional Glory upgrades (+1G each)
  {
    id: "ab_loyalbeast",
    name: "Loyal Beast",
    cost: 1,
    currency: "glory",
    addedKeywords: ["FIRETEAM"],
    rulesText:
      "Forms a FIRETEAM with its owning model (+1 Glory); both gain the FIRETEAM Keyword.",
    forBaseModelIds: ["md_trenchcompanion"],
  },
  {
    id: "ab_guardian",
    name: "Special Training: Guardian",
    cost: 1,
    currency: "glory",
    addedKeywords: [],
    rulesText:
      'Special Training (+1 Glory; not BLACK GRAIL or THE COURT): enemy models cannot use INFILTRATOR to deploy within 12".',
    forBaseModelIds: ["md_trenchcompanion"],
    excludedFactionIds: [
      "fc_cultoftheblackgrail",
      "fc_courtofthesevenheadedserpent",
    ],
    allowDescendants: true,
  },
  {
    id: "ab_hellbeast",
    name: "Special Training: Hellbeast",
    cost: 1,
    currency: "glory",
    addedKeywords: ["NEGATE FIRE"],
    rulesText:
      "Special Training (+1 Glory; Fallen Warbands only): NEGATE FIRE; Melee Attacks gain +1 DICE and GAS (Black Grail / Knights of Avarice) or FIRE (other Fallen Warbands).",
    forBaseModelIds: ["md_trenchcompanion"],
    excludedFactionIds: [
      "fc_newantioch",
      "fc_trenchpilgrim",
      "fc_ironsultanate",
    ],
    allowDescendants: true,
  },
  {
    id: "ab_martyrdomcompanion",
    name: "Special Training: Martyrdom Companion",
    cost: 1,
    currency: "glory",
    addedKeywords: [],
    rulesText:
      "Special Training (+1 Glory; PILGRIM only): equipped with a Martyrdom Device.",
    forBaseModelIds: ["md_trenchcompanion"],
    requiredFactionId: "fc_trenchpilgrim",
    allowDescendants: true,
  },
  {
    id: "ab_mercycompanion",
    name: "Special Training: Mercy Companion",
    cost: 1,
    currency: "glory",
    addedKeywords: [],
    rulesText:
      "Special Training (+1 Glory; NEW ANTIOCH only): carries a Medi-kit and can drag an adjacent Down friendly model at half Move.",
    forBaseModelIds: ["md_trenchcompanion"],
    requiredFactionId: "fc_newantioch",
    allowDescendants: true,
  },
];

export const PAID_UNIT_UPGRADE_ID_SET: ReadonlySet<string> = new Set(
  PAID_UNIT_ENTRY_UPGRADES.map((u) => u.id)
);

/* ============================================================================
 * Normalization & Archetype Identity Helpers
 * ========================================================================== */

function normText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function resolveBaseArchetypeModelId(
  catalog: RulesetCatalog,
  profile: UnitProfile
): string | null {
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  if (catModel) {
    if (catModel.replacesUnitId) {
      return (
        resolveCatalogModel(catalog, catModel.replacesUnitId)?.id ??
        catModel.replacesUnitId
      );
    }
    return catModel.id;
  }
  const nm = normText(profile.unitTypeLabel ?? profile.unitType ?? profile.name);
  for (const m of Object.values(catalog.models)) {
    if (normText(m.name) === nm) {
      return m.replacesUnitId ?? m.id;
    }
  }
  return profile.modelId?.trim().toLowerCase() ?? null;
}

export type CourtDeadlySin =
  | "sloth"
  | "pride"
  | "lust"
  | "wrath"
  | "envy"
  | "gluttony"
  | "greed";

export const COURT_BASE_FACTION_ID = "fc_courtofthesevenheadedserpent";

export const COURT_SIN_FACTION_IDS: Readonly<Record<CourtDeadlySin, string>> = {
  sloth: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
  pride: "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
  lust: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
  wrath: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
  envy: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
  gluttony: "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
  greed: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
};

export function detectFactionDeadlySin(
  factionId: string | null | undefined
): CourtDeadlySin | null {
  if (!factionId) return null;
  const clean = factionId.trim().toLowerCase();
  if (!clean || clean === COURT_BASE_FACTION_ID) return null;
  for (const [sin, fid] of Object.entries(COURT_SIN_FACTION_IDS) as Array<
    [CourtDeadlySin, string]
  >) {
    if (clean === fid) return sin;
  }
  return null;
}

function inferUnitOwnSubfactionId(
  catalog: RulesetCatalog,
  profile: UnitProfile
): string | null {
  const rawModelLower = profile.modelId?.trim().toLowerCase() ?? "";
  if (
    rawModelLower === "md_yuzbasicaptain_mv_silahdar" ||
    rawModelLower === "md_janissaries_mv_officer" ||
    rawModelLower === "md_mamlukfaris_mv_sipahi"
  ) {
    return "fc_ironsultanate_fv_defendersoftheironwall";
  }

  // Never let a cross-faction Salvage Golem or Mercenary override parent sub-faction
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  if (
    catModel?.factionId &&
    rawModelLower !== "md_takwincreation_golem" &&
    !catModel.isMercenary
  ) {
    const mFac = catalog.factions[catModel.factionId];
    if (mFac && (mFac.extends || mFac.parentId)) {
      return mFac.id;
    }
  }

  const checkEntryId = (rawId: string | undefined): string | null => {
    if (!rawId) return null;
    const low = rawId.trim().toLowerCase();
    if (!low) return null;

    if (
      low === "rl_marksmanshipoftheironwall" ||
      low === "rl_siegejezzailteams" ||
      low === "md_yuzbasicaptain_mv_silahdar" ||
      low === "md_janissaries_mv_officer" ||
      low === "md_mamlukfaris_mv_sipahi"
    ) {
      return "fc_ironsultanate_fv_defendersoftheironwall";
    }
    if (
      low === "ab_leviathalchorus" ||
      low === "up_leviathalchorus" ||
      low === "ab_dreadharmony" ||
      low === "rl_dreadharmony" ||
      low === "rl_mountingmadness" ||
      low === "rl_awretchedchorus"
    ) {
      return "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir";
    }
    if (
      low === "rl_feedingfrenzy" ||
      low === "rl_chosensons" ||
      low === "rl_chargeandrend" ||
      low === "rl_onlythestrongsurvive" ||
      low === "ab_chosenelite"
    ) {
      return "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal";
    }
    if (
      low === "eq_sarcophagusmine" ||
      low === "eq_tankpalanquin" ||
      low === "md_barbedwirebanshee" ||
      low === "ab_barbedwirebanshee" ||
      low === "ab_slowandcreeping" ||
      low === "rl_undeadhorror" ||
      low === "rl_semicorporeal"
    ) {
      return "fc_hereticlegion_fv_trenchghosts";
    }
    if (
      low === "eq_coinhammer" ||
      low === "eq_goldencalfaltar" ||
      low === "eq_standardofmammon" ||
      low === "eq_tarnishedarmour" ||
      low === "eq_gasbombs" ||
      low === "md_hereticpriest_avarice" ||
      low === "md_artillerywitch_gaswitch" ||
      low === "ab_priceofgreedaction" ||
      low === "ab_priceofgreed"
    ) {
      return "fc_hereticlegion_fv_knightsofavarice";
    }
    if (
      low === "rl_fastaslightning" ||
      low === "eq_boardingaxe" ||
      low === "eq_hulldrill" ||
      low === "eq_wreckerstorch" ||
      low === "eq_sharktoothtalisman" ||
      low === "ab_abyssalarmour" ||
      low === "ab_leviathanbell" ||
      low === "ab_infernalmine"
    ) {
      return "fc_hereticlegion_fv_hereticnavalraiders";
    }
    if (low === "eq_holysmoke" || low === "eq_tanksplittersword" || low === "ab_rapidassault" || low === "up_rapidassault") {
      return "fc_newantioch_fv_freestateofprussia";
    }
    if (
      low === "eq_shotel" ||
      low === "eq_anfarrowarriorscrown" ||
      low === "eq_holywateroflalibela" ||
      low === "eq_tabot" ||
      low === "ab_chewa" ||
      low === "up_chewa" ||
      low === "ab_blessedpsalmaction" ||
      low === "ab_blessedpsalm"
    ) {
      return "fc_newantioch_fv_expeditionaryforcesofabyssinia";
    }
    if (low === "eq_supremepontiffscrucifix" || low === "up_swissguard") {
      return "fc_newantioch_fv_papalstatesinterventionforce";
    }
    if (
      low === "eq_hyssopweave" ||
      low === "eq_sacrificiallamb" ||
      low === "ab_dayofhiswrathaction" ||
      low === "ab_dayofhiswrath" ||
      low === "rl_favourofthelord"
    ) {
      return "fc_trenchpilgrim_fv_cavalcadeofthetenthplague";
    }
    if (
      low === "eq_autocannon" ||
      low === "eq_gascenser" ||
      low === "eq_trenchmortar" ||
      low === "eq_trenchmortaranchoritebattlekit" ||
      low === "eq_gasfilters" ||
      low === "eq_grandanchorite" ||
      low === "eq_hallowedanchorite" ||
      low === "eq_holydieselengine" ||
      low === "eq_pistonlegs" ||
      low === "eq_sacredgeometry" ||
      low === "eq_wrathfulcherubface"
    ) {
      return "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius";
    }
    if (low === "ab_knightlycode" || low === "rl_sacredcode") {
      return "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus";
    }
    if (
      low === "rl_flagellantflock" ||
      low === "rl_shepherdsandlambs" ||
      low === "rl_guidance"
    ) {
      return "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock";
    }
    if (
      low === "ab_wrathofgod" ||
      low === "up_wrathofgod" ||
      low === "eq_bellsofwarding" ||
      low === "eq_blessedmillstone" ||
      low === "eq_holyiconarmour" ||
      low === "eq_penitentsphylactery" ||
      low === "eq_raggedvestments"
    ) {
      return "fc_trenchpilgrim_fv_processionofthesacredaffliction";
    }
    if (
      low === "ab_berserker" ||
      low === "up_berserker" ||
      low === "ab_fianna" ||
      low === "up_fianna" ||
      low === "ab_awayserpentsaction" ||
      low === "ab_awayserpents" ||
      low === "ab_carnyx" ||
      low === "eq_carnyx"
    ) {
      return "fc_newantioch_fv_eirerangers";
    }
    if (low === "eq_lochaberaxe" || low === "ab_reiverlegacy" || low === "ab_bagpipes" || low === "eq_bagpipes") {
      return "fc_newantioch_fv_kingdomofalbaassaultdetachment";
    }
    if (
      low === "eq_bloodcloak" ||
      low === "eq_redbanner" ||
      low === "eq_atonementbell" ||
      low === "ab_strengththroughpain"
    ) {
      return "fc_newantioch_fv_theredbrigade";
    }

    if (
      low === "eq_shroudofbalak" ||
      low === "up_shroudofbalak" ||
      low === "ab_witchknight" ||
      low === "up_dispassionategaze" ||
      low === "up_goetic_sloth_dispassionategaze" ||
      low === "ab_taediumoperandi"
    ) {
      return COURT_SIN_FACTION_IDS.sloth;
    }
    if (low === "eq_gloriouslight") {
      return COURT_SIN_FACTION_IDS.pride;
    }
    if (low === "eq_naamahritescourge" || low === "eq_lanceofasmoday") {
      return COURT_SIN_FACTION_IDS.lust;
    }
    if (low === "eq_ironmaidenflail" || low === "up_eateroftheflesh") {
      return COURT_SIN_FACTION_IDS.gluttony;
    }
    if (low === "ab_hellfirespit" || low === "up_hellfirespit") {
      return COURT_SIN_FACTION_IDS.wrath;
    }

    for (const [sin, fid] of Object.entries(COURT_SIN_FACTION_IDS) as Array<
      [CourtDeadlySin, string]
    >) {
      if (
        low === `md_desecratedsaint_${sin}` ||
        low === `ab_demonicaura_${sin}` ||
        low.startsWith(`up_goetic_${sin}_`)
      ) {
        return fid;
      }
    }

    const catUp = resolveCatalogUpgrade(catalog, low);
    if (catUp?.factionId) {
      const uFac = catalog.factions[catUp.factionId];
      if (uFac && (uFac.extends || uFac.parentId)) {
        return uFac.id;
      }
    }
    return null;
  };

  for (const eq of profile.loadout?.equipment ?? []) {
    const hit = checkEntryId(eq.id);
    if (hit) return hit;
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    const hit = checkEntryId(up.id);
    if (hit) return hit;
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    const hit = checkEntryId(ab.id);
    if (hit) return hit;
  }
  for (const eq of profile.equipment ?? []) {
    const hit = checkEntryId(eq);
    if (hit) return hit;
  }
  for (const ab of profile.abilities ?? []) {
    const hit = checkEntryId(ab);
    if (hit) return hit;
  }
  return null;
}

export function resolveFactionFromNameHint(
  catalog: RulesetCatalog,
  rawName: string | null | undefined
): string | null {
  const clean = normText(rawName ?? "");
  if (!clean || clean === "south force" || clean === "north force") {
    return null;
  }
  // Check subfaction variants BEFORE base factions so "Court - Silk Bed of Sloth" matches Sloth
  const ordered = Object.values(catalog.factions).sort(
    (a, b) =>
      Number(Boolean(b.extends || b.parentId)) -
        Number(Boolean(a.extends || a.parentId)) ||
      b.name.length - a.name.length
  );
  for (const f of ordered) {
    const fn = normText(f.name);
    if (!fn) continue;
    const fnNoThe = fn.replace(/^the\s+/, "");
    if (
      clean === fn ||
      clean.includes(fn) ||
      (fnNoThe.length >= 6 && (clean === fnNoThe || clean.includes(fnNoThe)))
    ) {
      return f.id;
    }
  }
  return null;
}

export function resolveUnitEffectiveFactionId(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): string | null {
  // 1. Explicit unit-level factionId always wins
  if (profile.factionId) {
    const resolved = resolveCatalogFaction(catalog, profile.factionId);
    if (resolved) return resolved.id;
  }

  // 2. Side roster factionId
  const sideRoster = state?.rosters[profile.side];
  if (sideRoster?.faction) {
    const resolved = resolveCatalogFaction(catalog, sideRoster.faction);
    if (resolved) return resolved.id;
  }

  // 3. Side roster name hint (e.g. "The Silk Bed of Sloth", "High Cathedra of Pride")
  const fromRosterName = resolveFactionFromNameHint(catalog, sideRoster?.name);
  if (fromRosterName) return fromRosterName;

  // 4. Unit's own variant-exclusive tokens (when neither unit nor roster faction is set)
  const ownSubfaction = inferUnitOwnSubfactionId(catalog, profile);
  if (ownSubfaction) return ownSubfaction;

  // 5. Fallback to catalog model's base factionId (e.g. Base Court `fc_courtofthesevenheadedserpent`)
  const modelFid = resolveCatalogModel(catalog, profile.modelId)?.factionId;
  if (modelFid) {
    const resolved = resolveCatalogFaction(catalog, modelFid);
    if (resolved) return resolved.id;
  }

  return null;
}

export function isDesecratedSaintProfile(
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  if (baseId === "md_desecratedsaint") return true;
  if (profile.modelId?.toLowerCase().startsWith("md_desecratedsaint")) {
    return true;
  }
  return /\bdesecrated saint\b/i.test(
    `${profile.unitTypeLabel ?? ""} ${profile.unitType} ${profile.name}`
  );
}

export function isUnitUpgradePurchased(
  profile: UnitProfile,
  upgradeId: string,
  catalog?: RulesetCatalog
): boolean {
  const target = upgradeId.trim().toLowerCase();
  const def = PAID_UNIT_ENTRY_UPGRADES.find((u) => u.id === target);
  const normDefName = def ? normText(def.name) : "";

  const aliasIds = new Set<string>([target]);
  if (target.startsWith("ab_")) aliasIds.add(`up_${target.slice(3)}`);
  const aliasNames = new Set<string>();
  if (normDefName) aliasNames.add(normDefName);

  if (target === "ab_trenchmoles") {
    aliasIds.add("ab_trenchmole");
    aliasIds.add("up_trenchmole");
    aliasIds.add("up_trenchmoles");
    aliasNames.add("trench mole");
    aliasNames.add("trench moles");
  } else if (target === "ab_rapidassault") {
    aliasIds.add("ab_athleticism");
    aliasIds.add("up_athleticism");
    aliasNames.add("rapid assault");
    aliasNames.add("athleticism");
  } else if (target === "ab_gunslinger") {
    aliasIds.add("sk_gunslinger");
    aliasIds.add("up_gunslinger");
    aliasNames.add("gunslinger");
  } else if (target === "ab_attackdog") {
    aliasNames.add("attack dog");
  } else if (target === "ab_guarddog") {
    aliasNames.add("guard dog");
  } else if (target === "ab_mercydog") {
    aliasNames.add("mercy dog");
  } else if (target === "ab_maddeningbuzzing") {
    aliasIds.add("up_maddeningbuzz");
    aliasIds.add("ab_maddeningbuzz");
    aliasNames.add("maddening buzz");
  } else if (target === "up_heretictrooper_hereticlegionnaire") {
    aliasIds.add("up_hereticlegionnaire");
    aliasIds.add("up_hereticlegionnaire_ranged");
    aliasIds.add("up_hereticlegionnaire_melee");
    aliasIds.add("ab_hereticlegionnaire");
    aliasNames.add("heretic legionnaire");
    aliasNames.add("legionnaire ranged");
    aliasNames.add("legionnaire melee");
  } else if (target === "up_hereticraider_legionnaire") {
    aliasIds.add("up_hereticraider_legionnaire_ranged");
    aliasIds.add("up_hereticraider_legionnaire_melee");
    aliasIds.add("up_heretictrooper_hereticlegionnaire");
    aliasIds.add("ab_hereticraiderlegionnaire");
    aliasIds.add("ab_hereticlegionnaire");
    aliasNames.add("heretic raider legionnaire");
    aliasNames.add("heretic legionnaire");
    aliasNames.add("legionnaire ranged");
    aliasNames.add("legionnaire melee");
  } else if (target === "ab_unseenadvance") {
    aliasIds.add("up_unseenadvance");
    aliasIds.add("up_infiltrator");
    aliasNames.add("unseen advance");
    aliasNames.add("infiltrator");
  } else if (target === "ab_abyssalarmour") {
    aliasIds.add("up_abyssalarmour");
    aliasNames.add("abyssal armour");
    aliasNames.add("abyssal armor");
  } else if (target === "ab_leviathanbell") {
    aliasIds.add("up_leviathanbell");
    aliasNames.add("leviathan bell");
  } else if (target === "ab_infernalmine") {
    aliasIds.add("up_infernalmine");
    aliasNames.add("infernal mine");
    aliasNames.add("infernal mines");
  } else if (target === "ab_leviathalchorus") {
    aliasIds.add("up_leviathalchorus");
    aliasNames.add("leviathal chorus");
  } else if (target === "ab_chosenelite") {
    aliasIds.add("up_chosenelite");
    aliasIds.add("up_leviathan_anointed_elite");
    aliasNames.add("chosen elite");
    aliasNames.add("elite anointed");
  } else if (target === "ab_zealotstrength") {
    aliasIds.add("up_zealotstrength");
    aliasIds.add("up_bloodofthelamb_strong");
    aliasNames.add("zealot strength");
  } else if (target === "ab_martyrpenitent") {
    aliasIds.add("up_martyrpenitent");
    aliasIds.add("md_martyrpenitent");
    aliasNames.add("martyr penitent");
  } else if (target === "ab_wrathofgod") {
    aliasIds.add("up_wrathofgod");
    aliasNames.add("wrath of god");
  } else if (target === "ab_loyalbeast") {
    aliasIds.add("up_loyalbeast");
    aliasNames.add("loyal beast");
  } else if (target === "ab_guardian") {
    aliasIds.add("up_guardian");
    aliasIds.add("up_companion_guardian");
    aliasNames.add("guardian");
    aliasNames.add("special training guardian");
  } else if (target === "ab_hellbeast") {
    aliasIds.add("up_hellbeast");
    aliasIds.add("up_companion_hellbeast");
    aliasNames.add("hellbeast");
    aliasNames.add("special training hellbeast");
  } else if (target === "ab_martyrdomcompanion") {
    aliasIds.add("up_martyrdomcompanion");
    aliasIds.add("up_companion_martyrdom");
    aliasNames.add("martyrdom companion");
    aliasNames.add("special training martyrdom companion");
  } else if (target === "ab_mercycompanion") {
    aliasIds.add("up_mercycompanion");
    aliasIds.add("up_companion_mercy");
    aliasNames.add("mercy companion");
    aliasNames.add("special training mercy companion");
  }

  // Strictly isolate every Unit-Entry Upgrade to its legal base Warband Entry ID
  // (or ELITE units when `allowEliteInRequiredFaction` is set, e.g. Abyssinia Chewa).
  if (def) {
    const baseId = catalog
      ? resolveBaseArchetypeModelId(catalog, profile)
      : profile.modelId?.trim().toLowerCase() ?? null;
    const rawId = profile.modelId?.trim().toLowerCase() ?? null;
    const isDirectModelMatch = Boolean(
      (baseId && def.forBaseModelIds.includes(baseId)) ||
        (rawId && def.forBaseModelIds.includes(rawId))
    );
    const isEliteMatch = Boolean(
      def.allowEliteInRequiredFaction &&
        ((profile.keywords ?? []).some((k) => k.trim().toUpperCase() === "ELITE") ||
          (catalog ? resolveCatalogModel(catalog, profile.modelId)?.keywords ?? [] : []).some(
            (k) => k.trim().toUpperCase() === "ELITE"
          ))
    );
    if ((baseId || rawId) && !isDirectModelMatch && !isEliteMatch) {
      return false;
    }
  }

  // 1. Explicit purchasedUpgrades list on UnitProfile (authoritative)
  if (Array.isArray(profile.purchasedUpgrades)) {
    for (const pid of profile.purchasedUpgrades) {
      if (aliasIds.has(pid.trim().toLowerCase())) {
        return true;
      }
    }
  }

  // 2. Explicit upgrade entry inside `loadout.upgrades` (presets / saved state / TC exports)
  for (const up of profile.loadout?.upgrades ?? []) {
    const upLow = up.id.trim().toLowerCase();
    if (aliasIds.has(upLow) || aliasNames.has(normText(up.name))) {
      return true;
    }
    // Trench Companion exports `up_infiltrator` for purchased Trench Moles / Forward Positions
    if (
      (target === "ab_trenchmoles" || target === "ab_forwardpositions") &&
      (upLow === "up_infiltrator" || normText(up.name) === "infiltrator")
    ) {
      return true;
    }
  }

  // 3. Explicit paid ability entries in `loadout.abilities` / `loadout.advancements`
  // (Never inferred from catalog `abilityIds` — only explicit profile loadout tokens!)
  const ALLOW_ABILITY_MATCH_TARGETS = new Set([
    "ab_hellfirespit",
    "ab_maddeningbuzzing",
    "ab_infestedcarcasses",
    "ab_rapidassault",
    "ab_chewa",
    "ab_flanking",
    "ab_berserker",
    "ab_fianna",
    "ab_gunslinger",
    "ab_attackdog",
    "ab_guarddog",
    "ab_mercydog",
    "ab_unseenadvance",
    "ab_abyssalarmour",
    "ab_leviathanbell",
    "ab_infernalmine",
    "ab_leviathalchorus",
    "ab_chosenelite",
    "ab_martyrpenitent",
    "ab_wrathofgod",
    "ab_loyalbeast",
    "ab_guardian",
    "ab_hellbeast",
    "ab_martyrdomcompanion",
    "ab_mercycompanion",
  ]);
  if (ALLOW_ABILITY_MATCH_TARGETS.has(target)) {
    for (const ab of profile.loadout?.abilities ?? []) {
      const abLow = ab.id.trim().toLowerCase();
      if (aliasIds.has(abLow) || aliasNames.has(normText(ab.name))) {
        return true;
      }
    }
  }
  if (target === "ab_gunslinger") {
    for (const adv of profile.loadout?.advancements ?? []) {
      const advLow = adv.id.trim().toLowerCase();
      if (aliasIds.has(advLow) || aliasNames.has(normText(adv.name))) {
        return true;
      }
    }
  }
  return false;
}

export function isUnitEquipmentDisabled(
  uState: UnitState | null | undefined,
  equipmentIdOrName: string,
  catalog?: RulesetCatalog
): boolean {
  const disabled = uState?.disabledEquipmentIds;
  if (!disabled || disabled.length === 0) return false;
  const rawLow = equipmentIdOrName.trim().toLowerCase();
  const canon = catalog
    ? (resolveCatalogEquipment(catalog, equipmentIdOrName)?.id ?? rawLow).toLowerCase()
    : rawLow;
  for (const d of disabled) {
    const dLow = d.trim().toLowerCase();
    if (dLow === rawLow || dLow === canon) return true;
    if (catalog) {
      const dCanon = (resolveCatalogEquipment(catalog, d)?.id ?? dLow).toLowerCase();
      if (dCanon === canon || dCanon === rawLow) return true;
    }
  }
  return false;
}

export function unitHasCravenVassalage(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog
    ? resolveBaseArchetypeModelId(catalog, profile)
    : (profile.modelId ?? "").trim().toLowerCase();
  const check = (id?: string, name?: string): boolean => {
    const lid = (id ?? "").trim().toLowerCase();
    const ln = normText(name ?? "");
    return (
      lid === "eq_cravenvassalage" ||
      lid === "up_cravenvassalage" ||
      lid === "up_cravenvassalage_moloch" ||
      lid === "up_cravenvassalage_leviathan" ||
      lid === "up_cravenvassalage_pledgedtomoloch" ||
      lid === "up_cravenvassalage_pledgedtoleviathan" ||
      ln.includes("craven vassalage")
    );
  };
  for (const eq of profile.loadout?.equipment ?? []) {
    if (check(eq.id, eq.name)) return true;
  }
  for (const eq of profile.equipment ?? []) {
    if (check(eq, eq)) return true;
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    if (check(up.id, up.name)) return true;
  }
  for (const pid of profile.purchasedUpgrades ?? []) {
    if (check(pid, pid)) return true;
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    if (check(ab.id, ab.name)) return true;
  }
  for (const rawAb of profile.abilities ?? []) {
    if (check(rawAb, rawAb)) return true;
  }
  // Craven Vassalage is Hell Knight only; allow token detection above even if archetype is custom
  void baseId;
  return false;
}

export function resolveCravenVassalagePledge(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): "leviathan" | "moloch" | null {
  const checkToken = (id?: string, name?: string): "leviathan" | "moloch" | null => {
    const lid = (id ?? "").trim().toLowerCase();
    const ln = normText(name ?? "");
    if (
      lid === "up_pledgedtomoloch" ||
      lid === "ab_pledgedtomoloch" ||
      lid === "up_cravenvassalage_moloch" ||
      lid === "up_cravenvassalage_pledgedtomoloch" ||
      ln.includes("pledged to moloch") ||
      ((lid === "up_cravenvassalage" ||
        lid === "eq_cravenvassalage" ||
        ln.includes("craven vassalage")) &&
        /\bmoloch\b/.test(ln))
    ) {
      return "moloch";
    }
    if (
      lid === "up_pledgedtoleviathan" ||
      lid === "ab_pledgedtoleviathan" ||
      lid === "up_cravenvassalage_leviathan" ||
      lid === "up_cravenvassalage_pledgedtoleviathan" ||
      ln.includes("pledged to leviathan") ||
      ((lid === "up_cravenvassalage" ||
        lid === "eq_cravenvassalage" ||
        ln.includes("craven vassalage")) &&
        /\bleviathan\b/.test(ln))
    ) {
      return "leviathan";
    }
    return null;
  };

  for (const eq of profile.loadout?.equipment ?? []) {
    const r = checkToken(eq.id, eq.name);
    if (r) return r;
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    const r = checkToken(up.id, up.name);
    if (r) return r;
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    const r = checkToken(ab.id, ab.name);
    if (r) return r;
  }
  for (const pid of profile.purchasedUpgrades ?? []) {
    const r = checkToken(pid, pid);
    if (r) return r;
  }
  for (const rawAb of profile.abilities ?? []) {
    const r = checkToken(rawAb, rawAb);
    if (r) return r;
  }
  void catalog;
  return null;
}

export function unitHasGiftedFamiliar(
  profile: UnitProfile,
  _catalog?: RulesetCatalog
): boolean {
  const check = (id?: string, name?: string): boolean => {
    const lid = (id ?? "").trim().toLowerCase();
    const ln = normText(name ?? "");
    return (
      lid === "sk_giftedfamiliar" ||
      lid === "ab_giftedfamiliar" ||
      ln === "gifted familiar"
    );
  };
  for (const adv of profile.loadout?.advancements ?? []) {
    if (check(adv.id, adv.name)) return true;
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    if (check(ab.id, ab.name)) return true;
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    if (check(up.id, up.name)) return true;
  }
  for (const rawAb of profile.abilities ?? []) {
    if (check(rawAb, rawAb)) return true;
  }
  for (const pid of profile.purchasedUpgrades ?? []) {
    if (check(pid, pid)) return true;
  }
  return false;
}

export function isFirstPromotedGreedWarlock(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  factionId: string | null,
  profile: UnitProfile
): boolean {
  if (
    factionId !== "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed" ||
    resolveBaseArchetypeModelId(catalog, profile) !== "md_goeticwarlock"
  ) {
    return false;
  }
  if (!state) return true;
  const sideProfiles = state.rosters[profile.side].profiles.filter(
    (p) => resolveBaseArchetypeModelId(catalog, p) === "md_goeticwarlock"
  );
  return sideProfiles.length === 0 || sideProfiles[0].id === profile.id;
}

export function isPromotedGluttonySinEater(
  catalog: RulesetCatalog,
  factionId: string | null,
  profile: UnitProfile
): boolean {
  return (
    factionId ===
      "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony" &&
    resolveBaseArchetypeModelId(catalog, profile) === "md_sineater"
  );
}

/**
 * Collects effective uppercase unit keywords (model innate + purchased unit upgrades +
 * variant recruitment promotions like Gluttony Sin Eater / Greed Goetic Warlock + non-weapon gear).
 */
/**
 * Official v1.1 Rulebook & Compendium 2-letter artist-credit initials that can
 * occasionally bleed into OCR/PDF-extracted keyword labels (e.g. `LIMITED POTENTIAL MK`, `TOUGH VP`).
 */
export const PDF_ARTIST_INITIAL_TOKENS: ReadonlySet<string> = new Set([
  "JB",
  "GD",
  "TE",
  "MF",
  "MK",
  "LM",
  "MM",
  "VP",
  "PW",
  "AD",
  "MG",
  "MH",
]);

/**
 * Strips stray trailing 2-letter PDF artist-initial OCR tokens from a keyword string
 * (e.g. `"LIMITED POTENTIAL MK"` -> `"LIMITED POTENTIAL"`, `"TOUGH VP"` -> `"TOUGH"`).
 */
export function stripTrailingArtistInitialToken(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed) return "";
  const parts = trimmed.split(" ");
  if (parts.length >= 2) {
    const tail = parts[parts.length - 1];
    if (
      tail.length === 2 &&
      tail === tail.toUpperCase() &&
      PDF_ARTIST_INITIAL_TOKENS.has(tail)
    ) {
      return parts.slice(0, -1).join(" ").trim();
    }
  }
  return trimmed;
}

/**
 * Returns true for weapon-modifier `AMMUNITION (...)` keywords that belong strictly
 * on their Equipment Battlekit card and must never leak into unit profile Keywords.
 */
export function isAmmunitionModifierKeyword(raw: string): boolean {
  return /^AMMUNITION(?:\s*\([^)]*\))?$/i.test(raw.trim());
}

export interface UnitToughResolution {
  status: "none" | "ready" | "spent" | "blocked";
  sources: string[];
  blockerReason: string | null;
}

/**
 * Resolves a model's live `TOUGH` status across innate, upgrade, Battlekit, and
 * match-flag sources vs. blockers (`Memento Mori`, `Body of Gold`, `GOLEM`, `ARTIFICIAL`
 * on `Elixir of Al-Khidr`).
 */
export function resolveUnitToughStatus(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  factionId: string | null,
  profile: UnitProfile,
  uState?: UnitState | null
): UnitToughResolution {
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const rawModelLow = profile.modelId?.trim().toLowerCase() ?? "";
  const resolvedState = uState ?? state?.units?.[profile.id] ?? null;
  const flags = resolvedState?.flags ?? [];

  const sources: string[] = [];
  const pushSource = (label: string) => {
    if (!sources.includes(label)) sources.push(label);
  };

  const hasInnateTough =
    (catModel?.keywords ?? []).some(
      (k) => stripTrailingArtistInitialToken(k).toUpperCase() === "TOUGH"
    ) ||
    (profile.keywords ?? []).some(
      (k) => stripTrailingArtistInitialToken(k).toUpperCase() === "TOUGH"
    ) ||
    (profile.loadout?.keywords ?? []).some(
      (k) => stripTrailingArtistInitialToken(k.name).toUpperCase() === "TOUGH"
    );
  if (hasInnateTough) pushSource("Innate");

  const eqIds = new Set<string>();
  const eqNames = new Set<string>();
  for (const eq of profile.loadout?.equipment ?? []) {
    eqIds.add(eq.id.trim().toLowerCase());
    eqNames.add(normText(eq.name));
  }
  for (const eq of profile.equipment ?? []) {
    eqIds.add(eq.trim().toLowerCase());
    eqNames.add(normText(eq));
  }

  const upIds = new Set<string>();
  const upNames = new Set<string>();
  for (const u of profile.loadout?.upgrades ?? []) {
    upIds.add(u.id.trim().toLowerCase());
    upNames.add(normText(u.name));
  }
  for (const u of profile.purchasedUpgrades ?? []) {
    upIds.add(u.trim().toLowerCase());
    upNames.add(normText(u));
  }

  const hasShroud =
    eqIds.has("eq_shroudofbalak") ||
    eqNames.has("shroud of balak") ||
    upIds.has("up_shroudofbalak") ||
    upNames.has("shroud of balak");
  if (hasShroud) pushSource("Shroud of Balak");

  const hasReliquary =
    eqIds.has("eq_saintsreliquary") ||
    eqIds.has("eq_saintlyrelic") ||
    eqNames.has("saint s reliquary") ||
    eqNames.has("saints reliquary") ||
    eqNames.has("saintly relic");
  if (hasReliquary) pushSource("Saint's Reliquary");

  const hasElixir =
    (eqIds.has("eq_elixirofalkhidr") || eqNames.has("elixir of al khidr")) &&
    !flags.includes("elixir_declined") &&
    !isUnitEquipmentDisabled(resolvedState, "eq_elixirofalkhidr");
  if (hasElixir) pushSource("Elixir of Al-Khidr");

  const hasMassiveSize =
    upIds.has("up_alchemicalformulae_massivesize") ||
    upNames.has("massive size");
  if (hasMassiveSize) pushSource("Massive Size");

  if (flags.includes("chosen_sons_tough")) {
    pushSource("Chosen Sons");
  }

  // Also detect any other equipment item granting TOUGH in catalog
  for (const eqId of eqIds) {
    const catEq = resolveCatalogEquipment(catalog, eqId);
    if (
      catEq &&
      (catEq.keywords ?? []).some(
        (k) => stripTrailingArtistInitialToken(k).toUpperCase() === "TOUGH"
      )
    ) {
      pushSource(catEq.name);
    }
  }

  if (sources.length === 0) {
    return { status: "none", sources: [], blockerReason: null };
  }

  const hasMementoMori =
    baseId === "md_warprophet" ||
    rawModelLow === "md_warprophet" ||
    rawModelLow === "md_warprophet_tenthplague" ||
    rawModelLow === "md_lazaristprophet" ||
    baseId === "md_lazaristprophet" ||
    (profile.loadout?.abilities ?? []).some(
      (a) =>
        a.id.trim().toLowerCase() === "ab_mementomori" ||
        normText(a.name) === "memento mori"
    ) ||
    (profile.abilities ?? []).some(
      (a) =>
        a.trim().toLowerCase() === "ab_mementomori" ||
        normText(a) === "memento mori"
    );

  const hasBodyOfGold =
    upIds.has("up_goetic_greed_bodyofgold") ||
    upIds.has("up_goetic_bodyofgold") ||
    upIds.has("up_bodyofgold") ||
    upNames.has("body of gold") ||
    (profile.loadout?.upgrades ?? []).some((u) =>
      u.id.toLowerCase().includes("bodyofgold")
    );

  const effKws = resolveEffectiveUnitKeywords(state, catalog, factionId, profile);
  const isGolem = effKws.has("GOLEM") || hasBodyOfGold;
  const isArtificial = effKws.has("ARTIFICIAL");

  if (hasMementoMori) {
    return {
      status: "blocked",
      sources,
      blockerReason: "Blocked by Memento Mori (cannot have the TOUGH Keyword).",
    };
  }
  if (hasBodyOfGold) {
    return {
      status: "blocked",
      sources,
      blockerReason:
        "Blocked by Body of Gold (GOLEM models lose TOUGH and cannot gain TOUGH).",
    };
  }
  if (isGolem) {
    return {
      status: "blocked",
      sources,
      blockerReason: "Blocked by GOLEM (GOLEM models cannot have the TOUGH Keyword).",
    };
  }
  if (isArtificial && sources.length === 1 && sources[0] === "Elixir of Al-Khidr") {
    return {
      status: "blocked",
      sources,
      blockerReason:
        "Blocked: models with the ARTIFICIAL Keyword cannot use Elixir of Al-Khidr.",
    };
  }

  if (flags.includes("tough_spent")) {
    return { status: "spent", sources, blockerReason: null };
  }
  return { status: "ready", sources, blockerReason: null };
}

export function resolveEffectiveUnitKeywords(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  factionId: string | null,
  profile: UnitProfile
): Set<string> {
  const out = new Set<string>();
  const catModel = resolveCatalogModel(catalog, profile.modelId);

  const addKw = (raw: string | undefined) => {
    if (!raw) return;
    const cleaned = stripTrailingArtistInitialToken(raw);
    const upper = cleaned.trim().toUpperCase();
    if (!upper) return;
    if (isAmmunitionModifierKeyword(upper)) return;
    if (/\bTHIS\s+TOUGH\b/.test(upper) || /^TOUGH\s+VP$/.test(upper)) {
      out.add("TOUGH");
      return;
    }
    if (upper.length > 48 && /\bUNPROMOTABLE\b/.test(upper)) {
      out.add("UNPROMOTABLE");
      return;
    }
    if (upper.length > 48) return;
    out.add(upper);
  };

  for (const kw of catModel?.keywords ?? []) {
    addKw(kw);
  }
  for (const kw of profile.keywords ?? []) {
    addKw(kw);
  }
  for (const kwRef of profile.loadout?.keywords ?? []) {
    if (kwRef.id.trim().toLowerCase() === "kw_ignoremodifieroff-hand_weapon") {
      out.add("IGNORE OFF-HAND WEAPON");
    }
    addKw(kwRef.name);
  }
  if (catModel?.isMercenary && catModel.id !== "md_trenchcompanion") {
    out.add("MERCENARY");
  }

  // Trench Companion `Fierce Loyalty` (Rulebook p. 74): inherits owner's / parent Warband's Faction Keyword
  const companionBaseId = resolveBaseArchetypeModelId(catalog, profile);
  if (companionBaseId === "md_trenchcompanion") {
    let resolvedCompFid = factionId;
    if (!resolvedCompFid && state) {
      const ownerId =
        state.units[profile.id]?.fireteamPartnerId ?? profile.fireteamPartnerId;
      const ownerProf = ownerId
        ? state.rosters[profile.side].profiles.find((p) => p.id === ownerId)
        : undefined;
      resolvedCompFid =
        ownerProf?.factionId ?? state.rosters[profile.side].faction ?? null;
    }
    if (resolvedCompFid) {
      if (factionInheritsFrom(catalog, resolvedCompFid, "fc_newantioch")) {
        out.add("NEW ANTIOCH");
      } else if (factionInheritsFrom(catalog, resolvedCompFid, "fc_trenchpilgrim")) {
        out.add("PILGRIM");
      } else if (factionInheritsFrom(catalog, resolvedCompFid, "fc_ironsultanate")) {
        out.add("SULTANATE");
      } else if (factionInheritsFrom(catalog, resolvedCompFid, "fc_hereticlegion")) {
        out.add("HERETIC");
      } else if (factionInheritsFrom(catalog, resolvedCompFid, "fc_cultoftheblackgrail")) {
        out.add("BLACK GRAIL");
      } else if (
        factionInheritsFrom(catalog, resolvedCompFid, "fc_courtofthesevenheadedserpent")
      ) {
        out.add("THE COURT");
      }
    }
  }

  // Promoted Court Mercenary keyword replacements
  if (
    isPromotedGluttonySinEater(catalog, factionId, profile) ||
    isFirstPromotedGreedWarlock(state, catalog, factionId, profile)
  ) {
    out.delete("MERCENARY");
    out.add("THE COURT");
    out.add("ELITE");
    out.add("LIMITED POTENTIAL");
  }

  // Paid Unit-Entry Upgrades (Corpse Candles -> FEAR, Auxilia Sorcerer -> LEADER, Light Skirmishers -> SKIRMISHER)
  for (const upg of PAID_UNIT_ENTRY_UPGRADES) {
    if (isUnitUpgradePurchased(profile, upg.id, catalog)) {
      for (const kw of upg.addedKeywords) out.add(kw);
    }
  }

  // Craven Vassalage (Envy, Court p. 31): Hell Knight gains FLYING
  if (unitHasCravenVassalage(profile, catalog)) {
    out.add("FLYING");
  }

  // Sin Eater (Mercenaries p. 14): gains REGENERATE 1 while holding a devoured model
  if (
    resolveBaseArchetypeModelId(catalog, profile) === "md_sineater" &&
    state &&
    Object.values(state.units).some(
      (other) =>
        other &&
        other.stowedInUnitId === profile.id &&
        !other.flags.includes("ooa")
    )
  ) {
    out.add("REGENERATE 1");
  }

  // Non-weapon equipment keywords (Rulebook p. 33: Other Battlekit Keywords apply to the model profile)
  const liveUnitState = state?.units[profile.id];
  const ARMOUR_PROFILE_PASSIVE_KWS = new Set([
    "NEGATE FIRE",
    "NEGATE GAS",
    "NEGATE SHRAPNEL",
    "NEGATE FEAR",
    "NEGATE DIFFICULT TERRAIN",
    "NEGATE DANGEROUS TERRAIN",
    "STRONG",
    "FLYING",
    "COVER",
    "TOUGH",
  ]);
  let hasSaintsReliquary = false;
  let hasLockOfSamsonsHair = false;
  for (const eqRef of profile.loadout?.equipment ?? []) {
    if (isUnitEquipmentDisabled(liveUnitState, eqRef.id, catalog)) {
      continue;
    }
    const eqLow = eqRef.id.trim().toLowerCase();
    const eqNorm = normText(eqRef.name);
    if (
      eqLow === "eq_saintsreliquary" ||
      eqNorm === "saint s reliquary" ||
      eqNorm === "saints reliquary"
    ) {
      hasSaintsReliquary = true;
    }
    if (
      eqLow === "eq_lockofsamsonshair" ||
      eqNorm === "lock of samson s hair" ||
      eqNorm === "lock of samsons hair"
    ) {
      hasLockOfSamsonsHair = true;
    }
    const catEq = resolveCatalogEquipment(catalog, eqRef.id);
    if (!catEq) continue;
    const isArmour =
      catEq.category === "armour" || catEq.equipType === "Armour";
    if (isArmour) {
      for (const kw of catEq.keywords ?? []) {
        const up = kw.trim().toUpperCase();
        if (ARMOUR_PROFILE_PASSIVE_KWS.has(up)) out.add(up);
      }
      continue;
    }
    if (
      catEq.category === "equipment" ||
      catEq.category === "glory" ||
      catEq.category === "shield" ||
      catEq.equipType === "Equipment" ||
      catEq.equipType === "Special" ||
      catEq.equipType === "Shield"
    ) {
      const isShield =
        catEq.category === "shield" || catEq.equipType === "Shield";
      for (const kw of catEq.keywords ?? []) {
        const up = stripTrailingArtistInitialToken(kw).toUpperCase();
        if (
          !up ||
          up === "HELD" ||
          up === "INNATE" ||
          up === "CONSUMABLE" ||
          isAmmunitionModifierKeyword(up) ||
          (isShield &&
            (up === "IMPERVIOUS" ||
              /^[+-]?\d+\s+INJURY\s+MODIFIER$/.test(up)))
        ) {
          continue;
        }
        out.add(up);
      }
    }
  }
  const allEquipTokens: Array<{ id: string; norm: string }> = [
    ...(profile.loadout?.equipment ?? [])
      .filter((e) => !isUnitEquipmentDisabled(liveUnitState, e.id, catalog))
      .map((e) => ({
        id: e.id.trim().toLowerCase(),
        norm: normText(e.name),
      })),
    ...(profile.equipment ?? [])
      .filter((e) => !isUnitEquipmentDisabled(liveUnitState, e, catalog))
      .map((e) => ({
        id: e.trim().toLowerCase(),
        norm: normText(e),
      })),
  ];
  let hasElixirOfAlKhidr = false;
  let hasHashashinLeaf = false;
  for (const eq of allEquipTokens) {
    if (
      eq.id === "eq_lockofsamsonshair" ||
      eq.norm === "lock of samson s hair" ||
      eq.norm === "lock of samsons hair"
    ) {
      hasLockOfSamsonsHair = true;
    }
    if (
      eq.id === "eq_combathelmet" ||
      eq.id === "eq_compoundeyeshelmet" ||
      eq.id === "eq_cruelhelmet" ||
      eq.id === "eq_laurels" ||
      eq.id === "eq_jawedbascinet" ||
      eq.norm === "combat helmet" ||
      eq.norm === "compound eyes helmet" ||
      eq.norm === "cruel helmet" ||
      eq.norm === "laurels" ||
      eq.norm === "jawed bascinet"
    ) {
      out.add("NEGATE SHRAPNEL");
    }
    if (
      eq.id === "eq_gasmask" ||
      eq.id === "eq_gasfilters" ||
      eq.norm === "gas mask" ||
      eq.norm === "gas filters"
    ) {
      out.add("NEGATE GAS");
    }
    if (
      eq.id === "eq_communicantcross" ||
      eq.id === "eq_ironcapirote" ||
      eq.norm === "communicant cross" ||
      eq.norm === "iron capirote"
    ) {
      out.add("NEGATE FEAR");
      out.add("NEGATE SHRAPNEL");
    }
    if (
      eq.id === "eq_anfarro" ||
      eq.id === "eq_sharktoothtalisman" ||
      eq.id === "eq_trenchantgalero" ||
      eq.norm === "anfarro" ||
      eq.norm === "shark tooth talisman" ||
      eq.norm === "trenchant galero"
    ) {
      out.add("NEGATE FEAR");
    }
    if (eq.id === "eq_unholyrelic" || eq.norm === "unholy relic") {
      out.add("FEAR");
    }
    if (
      eq.id === "eq_troopflag" ||
      eq.id === "eq_bannerofdesertwind" ||
      eq.id === "eq_bellsofwarding" ||
      eq.id === "eq_standardofmammon" ||
      eq.id === "eq_regimentalkasik" ||
      eq.norm === "troop flag" ||
      eq.norm === "banner of desert wind" ||
      eq.norm === "banner of the desert wind" ||
      eq.norm === "bells of warding" ||
      eq.norm === "standard of mammon" ||
      eq.norm === "regimental kasik"
    ) {
      out.add("LEADER");
    }
    if (eq.id === "eq_fireshield" || eq.norm === "fire shield") {
      out.add("NEGATE FIRE");
    }
    if (
      eq.id === "eq_armourofthefly" ||
      eq.id === "eq_ducalwingedarmour" ||
      eq.norm === "armour of the fly" ||
      eq.norm === "ducal winged armour" ||
      eq.norm === "ducal winged armor"
    ) {
      out.add("FLYING");
    }
    if (eq.id === "eq_shroudofbalak" || eq.norm === "shroud of balak") {
      out.add("TOUGH");
    }
    if (eq.id === "eq_bloodcloak" || eq.norm === "blood cloak") {
      out.add("SKIRMISHER");
    }
    if (eq.id === "eq_elixirofalkhidr" || eq.norm === "elixir of al khidr") {
      hasElixirOfAlKhidr = true;
    }
    if (eq.id === "eq_hashashinleaf" || eq.norm === "hashashin leaf") {
      hasHashashinLeaf = true;
    }
  }
  for (const abRef of [
    ...(profile.loadout?.abilities ?? []).map((a) => ({
      id: a.id.trim().toLowerCase(),
      norm: normText(a.name),
    })),
    ...(profile.abilities ?? []).map((a) => ({
      id: a.trim().toLowerCase(),
      norm: normText(a),
    })),
  ]) {
    if (abRef.id === "ab_locustgait" || abRef.norm === "locust gait") {
      out.add("FLYING");
    }
    if (abRef.id === "ab_gasfilters" || abRef.norm === "gas filters") {
      out.add("NEGATE GAS");
    }
  }
  for (const upRef of profile.loadout?.upgrades ?? []) {
    const upLow = upRef.id.trim().toLowerCase();
    const upNorm = normText(upRef.name);
    if (upLow === "up_infiltrator" || upNorm === "infiltrator") {
      out.add("INFILTRATOR");
    }
    if (upLow === "up_shroudofbalak" || upNorm === "shroud of balak") {
      out.add("TOUGH");
    }
    if (upLow === "up_locustgait" || upNorm === "locust gait") {
      out.add("FLYING");
    }
    if (
      upLow === "up_strain_hellflyhost" ||
      upLow === "up_hellflyhost" ||
      upNorm === "hellfly host"
    ) {
      out.add("FLYING");
    }
    if (upLow === "up_plagueknightrankofferocity" || upNorm === "knight of twin cleavers") {
      out.add("IGNORE OFF-HAND WEAPON");
    }
    if (upLow === "up_alchemicalformulae_elementalresistance" || upNorm === "elemental resistance") {
      out.add("NEGATE FIRE");
      out.add("NEGATE GAS");
    }
    if (upLow === "up_alchemicalformulae_regenerativetissue" || upNorm === "regenerative tissue") {
      out.add("REGENERATE 1");
    }
    if (upLow === "up_alchemicalformulae_inhumanstrength" || upNorm === "inhuman strength") {
      out.add("STRONG");
    }
    if (upLow === "up_alchemicalformulae_terrifyingappearance" || upNorm === "terrifying appearance") {
      out.add("FEAR");
    }
    if (upLow === "up_alchemicalformulae_massivesize" || upNorm === "massive size") {
      out.add("TOUGH");
    }
    if (upLow === "up_alchemicalformulae_wings" || upNorm === "wings") {
      out.add("FLYING");
    }
    if (upLow === "up_philosophypoetryandtheology" || upNorm === "philosophy poetry and theology") {
      out.add("NEGATE FEAR");
    }
    if (upLow === "up_swissguard" || upLow === "ab_swissguard" || upNorm === "swiss guard") {
      out.add("NEGATE FEAR");
    }
    if (upLow === "up_carnyx" || upLow === "ab_carnyx" || upNorm === "carnyx") {
      out.add("FEAR");
    }
  }
  for (const abRef of profile.loadout?.abilities ?? []) {
    const abLow = abRef.id.trim().toLowerCase();
    if (abLow === "ab_carnyx" || abLow === "up_carnyx" || normText(abRef.name) === "carnyx") {
      out.add("FEAR");
    }
    if (abLow === "ab_swissguard" || abLow === "up_swissguard" || normText(abRef.name) === "swiss guard") {
      out.add("NEGATE FEAR");
    }
  }
  for (const eqRef of profile.loadout?.equipment ?? []) {
    const eqLow = eqRef.id.trim().toLowerCase();
    if (eqLow === "eq_carnyx" || normText(eqRef.name) === "carnyx") {
      out.add("FEAR");
    }
  }
  for (const abStr of profile.abilities ?? []) {
    const abLow = abStr.trim().toLowerCase();
    if (abLow === "ab_carnyx" || abLow === "up_carnyx" || normText(abStr) === "carnyx") {
      out.add("FEAR");
    }
    if (abLow === "ab_swissguard" || abLow === "up_swissguard" || normText(abStr) === "swiss guard") {
      out.add("NEGATE FEAR");
    }
  }
  for (const eqStr of profile.equipment ?? []) {
    const eqLow = eqStr.trim().toLowerCase();
    if (eqLow === "eq_carnyx" || normText(eqStr) === "carnyx") {
      out.add("FEAR");
    }
  }

  // Strength of Samson (p. 56), Lock of Samson's Hair (p. 63) -> STRONG; Eyes of the Fly (p. 48) -> IGNORE COVER & IGNORE LONG RANGE
  let hasStrengthOfSamson = false;
  let hasEyesOfTheFly = false;
  for (const adv of profile.loadout?.advancements ?? []) {
    const advLow = adv.id.trim().toLowerCase();
    const advNorm = normText(adv.name);
    if (advLow === "sk_strengthofsamson" || advNorm === "strength of samson") {
      hasStrengthOfSamson = true;
    }
    if (advLow === "sk_eyesofthefly" || advNorm === "eyes of the fly") {
      hasEyesOfTheFly = true;
    }
    if (advLow === "sk_janissarytraining" || advNorm === "janissary training") {
      out.add("IGNORE OFF-HAND WEAPON");
    }
    if (
      advLow === "sk_necromanticward" ||
      advNorm === "necromantic ward" ||
      advNorm === "diabolic circle"
    ) {
      out.add("BLOCK");
      out.add("SKIRMISHER");
    }
  }
  for (const abStr of profile.abilities ?? []) {
    const abLow = abStr.trim().toLowerCase();
    const abNorm = normText(abStr);
    if (abLow === "sk_strengthofsamson" || abNorm === "strength of samson") {
      hasStrengthOfSamson = true;
    }
    if (abLow === "sk_eyesofthefly" || abNorm === "eyes of the fly") {
      hasEyesOfTheFly = true;
    }
    if (abLow === "sk_janissarytraining" || abNorm === "janissary training") {
      out.add("IGNORE OFF-HAND WEAPON");
    }
    if (
      abLow === "sk_necromanticward" ||
      abLow === "ab_necromanticward" ||
      abNorm === "necromantic ward" ||
      abNorm === "diabolic circle"
    ) {
      out.add("BLOCK");
      out.add("SKIRMISHER");
    }
    if (abLow === "ab_philosophypoetryandtheology" || abLow === "up_philosophypoetryandtheology" || abNorm === "philosophy poetry and theology") {
      out.add("NEGATE FEAR");
    }
  }
  for (const abRef of profile.loadout?.abilities ?? []) {
    const abLow = abRef.id.trim().toLowerCase();
    if (abLow === "ab_philosophypoetryandtheology" || abLow === "up_philosophypoetryandtheology" || normText(abRef.name) === "philosophy poetry and theology") {
      out.add("NEGATE FEAR");
    }
  }
  if (hasStrengthOfSamson || hasLockOfSamsonsHair) {
    out.add("STRONG");
  }
  if (hasEyesOfTheFly) {
    out.add("IGNORE COVER");
    out.add("IGNORE LONG RANGE");
  }

  for (const upRef of profile.loadout?.upgrades ?? []) {
    const upLow = upRef.id.trim().toLowerCase();
    if (
      upLow === "up_skirmisher" ||
      upLow === "ab_lightskirmishers" ||
      upLow === "up_lightskirmishers" ||
      upLow === "ab_fianna" ||
      upLow === "up_fianna"
    ) {
      out.add("SKIRMISHER");
    }
    if (upLow === "ab_fianna" || upLow === "up_fianna") {
      out.add("INFILTRATOR");
    }
  }
  for (const pid of profile.purchasedUpgrades ?? []) {
    const pLow = pid.trim().toLowerCase();
    if (pLow === "up_infiltrator") {
      out.add("INFILTRATOR");
    }
    if (pLow === "up_skirmisher") {
      out.add("SKIRMISHER");
    }
  }
  // Éire Rangers Loose Formation: Lieutenant replaces Hold Your Fire! with SKIRMISHER
  if (
    factionId &&
    factionId.trim().toLowerCase() === "fc_newantioch_fv_eirerangers" &&
    resolveBaseArchetypeModelId(catalog, profile) === "md_lieutenant"
  ) {
    out.add("SKIRMISHER");
  }

  // Saint's Reliquary (Rulebook p. 61/66): grants TOUGH and strips INFILTRATOR
  if (hasSaintsReliquary) {
    out.add("TOUGH");
    out.delete("INFILTRATOR");
  }

  // Elixir of Al-Khidr (House of Wisdom p. 26): grants TOUGH unless ARTIFICIAL or declined
  const unitStForKeywords = state?.units?.[profile.id];
  if (
    hasElixirOfAlKhidr &&
    !out.has("ARTIFICIAL") &&
    !(unitStForKeywords?.flags ?? []).includes("elixir_declined") &&
    !isUnitEquipmentDisabled(unitStForKeywords, "eq_elixirofalkhidr")
  ) {
    out.add("TOUGH");
  }

  // Hashashin Leaf (Assassins of Alamut p. 18): consumable deployment activation granting STRONG
  if (
    (hasHashashinLeaf &&
      !(unitStForKeywords?.flags ?? []).includes("hashashin_leaf_declined") &&
      ((unitStForKeywords?.flags ?? []).includes("hashashin_leaf_active") ||
        !isUnitEquipmentDisabled(unitStForKeywords, "eq_hashashinleaf"))) ||
    (unitStForKeywords?.flags ?? []).includes("hashashin_leaf_active")
  ) {
    out.add("STRONG");
  }

  // Cartography & Geometry (House of Wisdom p. 22): pre-battle INFILTRATOR grant for up to 2 <= 32mm models
  const cartoIds = (
    state?.scenarioState?.customData as
      | { cartographyInfiltratorIds?: Record<string, string[]> }
      | undefined
  )?.cartographyInfiltratorIds;
  const sideCarto = cartoIds?.[profile.side];
  if (
    (Array.isArray(sideCarto) && sideCarto.includes(profile.id)) ||
    (unitStForKeywords?.flags ?? []).includes("cartography_infiltrator")
  ) {
    out.add("INFILTRATOR");
  }

  // Body of Gold -> adds GOLEM and removes TOUGH; GOLEM never has TOUGH (Rulebook v1.1 / Shroud of Balak p. 42)
  const hasBodyOfGold = (profile.loadout?.upgrades ?? []).some(
    (u) =>
      u.id.toLowerCase().includes("bodyofgold") ||
      normText(u.name) === "body of gold"
  );
  if (hasBodyOfGold) {
    out.add("GOLEM");
    out.delete("TOUGH");
  }
  if (out.has("GOLEM")) {
    out.delete("TOUGH");
  }

  // Wrath unmuzzled Yoke Fiend -> NEGATE DIFFICULT TERRAIN; Pride unmuzzled Yoke Fiend -> NEGATE FEAR
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const hasRestrainingMuzzleEq =
    (profile.loadout?.equipment ?? []).some(
      (e) => e.id.toLowerCase() === "eq_restrainingmuzzle"
    ) ||
    (profile.equipment ?? []).some(
      (e) => e.trim().toLowerCase() === "eq_restrainingmuzzle" || normText(e) === "restraining muzzle"
    );
  if (
    baseId === "md_yokefiend" &&
    factionId === "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath" &&
    !hasRestrainingMuzzleEq
  ) {
    out.add("NEGATE DIFFICULT TERRAIN");
  }
  const hasPridefulToken =
    (profile.loadout?.abilities ?? []).some(
      (ab) => ab.id.trim().toLowerCase() === "ab_prideful" || normText(ab.name) === "prideful"
    ) ||
    (profile.abilities ?? []).some(
      (ab) => ab.trim().toLowerCase() === "ab_prideful" || normText(ab) === "prideful"
    );
  if (
    !hasRestrainingMuzzleEq &&
    ((baseId === "md_yokefiend" && factionId === COURT_SIN_FACTION_IDS.pride) ||
      hasPridefulToken)
  ) {
    out.add("NEGATE FEAR");
  }

  // Lust Desecrated Saint -> FLYING
  if (
    isDesecratedSaintProfile(catalog, profile) &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust"
  ) {
    out.add("FLYING");
  }

  // Hungering Throne of Gluttony (`Starving Masses, Indolent Elites`, p. 33): ELITE non-MERCENARY models gain BLOCK
  if (
    factionId === COURT_SIN_FACTION_IDS.gluttony &&
    out.has("ELITE") &&
    !out.has("MERCENARY")
  ) {
    out.add("BLOCK");
  }

  // Iron Sultanate sub-faction innate keywords (Janissary Officers ELITE, Fāris ELITE, Sipahi SULTANATE instead of MERCENARY)
  const rawModelLow = profile.modelId?.trim().toLowerCase() ?? "";
  if (
    rawModelLow === "md_janissaries_mv_officer" ||
    rawModelLow === "md_faris" ||
    (baseId === "md_janissaries" &&
      factionId === "fc_ironsultanate_fv_defendersoftheironwall")
  ) {
    out.add("ELITE");
  }
  if (rawModelLow === "md_sipahi" || rawModelLow === "md_mamlukfaris_mv_sipahi") {
    out.add("SULTANATE");
    out.delete("MERCENARY");
  }

  // Martyrdom Pills active on board (`<= 32mm` base, Rulebook p. 40; no effect on Martyr Penitent or Lazarist Communicant) -> NEGATE FEAR
  const isMartyrPenitentUnit = isUnitUpgradePurchased(
    profile,
    "ab_martyrpenitent",
    catalog
  );
  const isLazaristCommunicantUnit =
    rawModelLow === "md_lazaristcommunicant" ||
    baseId === "md_lazaristcommunicant";
  if (
    state?.units?.[profile.id]?.flags.includes("martyrdom_pills") &&
    !isMartyrPenitentUnit &&
    !isLazaristCommunicantUnit
  ) {
    out.add("NEGATE FEAR");
  }

  // Combat Engineer `Fortify ACTION` (NA p. 12) -> COVER until model moves from (x, y, z)
  if (state?.units?.[profile.id]?.flags.includes("fortified")) {
    out.add("COVER");
  }

  // Free State of Prussia `Holy Smoke` (Prussia p. 15) -> NEGATE FEAR when consumed at deployment
  const unitFlags = state?.units?.[profile.id]?.flags ?? [];
  const carriesHolySmoke =
    (profile.loadout?.equipment ?? []).some(
      (e) => e.id.trim().toLowerCase() === "eq_holysmoke" || normText(e.name) === "holy smoke"
    ) ||
    (profile.equipment ?? []).some(
      (e) => e.trim().toLowerCase() === "eq_holysmoke" || normText(e) === "holy smoke"
    );
  if (
    unitFlags.includes("holy_smoke") ||
    (carriesHolySmoke && !unitFlags.includes("holy_smoke_declined"))
  ) {
    out.add("NEGATE FEAR");
  }

  // Kingdom of Alba `Rampant Charge` (NA p. 18): non-MERCENARY Alba models have IGNORE DEFENDED OBSTACLE
  const isPureMercenary = out.has("MERCENARY") && !out.has("NEW ANTIOCH");
  if (
    factionId === "fc_newantioch_fv_kingdomofalbaassaultdetachment" &&
    !isPureMercenary
  ) {
    out.add("IGNORE DEFENDED OBSTACLE");
  }

  // Trench Ghosts `Undead Horror` (HL p. 14): non-MERCENARY Trench Ghosts models gain FEAR, NEGATE DIFFICULT TERRAIN, NEGATE GAS
  const isHereticMercenary = out.has("MERCENARY");
  if (factionId === "fc_hereticlegion_fv_trenchghosts" && !isHereticMercenary) {
    out.add("FEAR");
    out.add("NEGATE DIFFICULT TERRAIN");
    out.add("NEGATE GAS");
  }

  // Trench Ghosts `Lost Souls` (HL p. 14): Anointed Heavy Infantry does NOT have Infernal Brand / NEGATE FIRE
  if (
    factionId === "fc_hereticlegion_fv_trenchghosts" &&
    baseId === "md_anointedheavyinfantry"
  ) {
    const hasNonBrandFireNegate =
      (profile.loadout?.equipment ?? []).some((e) => {
        const lid = e.id.trim().toLowerCase();
        if (lid === "eq_infernalbrand") return false;
        const eq = resolveCatalogEquipment(catalog, lid);
        return (eq?.keywords ?? []).some((k) => k.trim().toUpperCase() === "NEGATE FIRE");
      }) || out.has("DEMONIC");
    if (!hasNonBrandFireNegate) {
      out.delete("NEGATE FIRE");
    }
  }

  // The Leviathan Shoal `Only the Strong Survive` (HNR p. 38): Heretic Captain gains STRONG
  if (
    factionId === "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal" &&
    (baseId === "md_hereticcaptain" || rawModelLow === "md_hereticcaptain")
  ) {
    out.add("STRONG");
  }

  // The Leviathan Shoal `Chosen Sons` (HNR p. 38): Anointed Heretic Raider gains TOUGH after first Melee OoA
  if (unitFlags.includes("chosen_sons_tough") && !out.has("GOLEM")) {
    out.add("TOUGH");
  }

  // Trench Pilgrims / Sacred Affliction `Memento Mori` (TP p. 8 / PSA p. 22): War Prophet & Lazarist Prophet cannot have TOUGH
  const hasMementoMoriAbility =
    (profile.loadout?.abilities ?? []).some(
      (a) =>
        a.id.trim().toLowerCase() === "ab_mementomori" ||
        normText(a.name) === "memento mori"
    ) ||
    (profile.abilities ?? []).some(
      (a) =>
        a.trim().toLowerCase() === "ab_mementomori" ||
        normText(a) === "memento mori"
    );
  if (
    hasMementoMoriAbility ||
    baseId === "md_warprophet" ||
    rawModelLow === "md_warprophet" ||
    rawModelLow === "md_warprophet_tenthplague" ||
    rawModelLow === "md_lazaristprophet" ||
    baseId === "md_lazaristprophet"
  ) {
    out.delete("TOUGH");
  }

  // Procession of the Blessed Flock `Shepherds and Lambs` (PSA p. 44): Lazarist Communicants lose ELITE
  if (
    factionId ===
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock" &&
    (rawModelLow === "md_lazaristcommunicant" || baseId === "md_lazaristcommunicant")
  ) {
    out.delete("ELITE");
  }

  return out;
}

/* ============================================================================
 * Faction Armoury, Unit Overrides, Global Battlekit Rules & Stipulations
 * ========================================================================== */

export interface ResolvedArmouryOption {
  itemId: string;
  name: string;
  category: string;
  equipType: string;
  hands: number | null;
  rangeLabel: string | null;
  rangeInches: number | "melee" | null;
  meleeCapable: boolean;
  cost: number | null;
  currency: RulesCurrency | null;
  limit: number | null;
  stipulations: string[];
  keywords: string[];
  modifiers: string[];
  rulesText: string;
  isStarterInnate: boolean;
  isEligibleForUnit: boolean;
  ineligibleReason: string | null;
  canEquipNow: boolean;
  equipLockReason: string | null;
  equippedCount: number;
}

export function collectGlobalBattlekitRules(
  catalog: RulesetCatalog,
  factionId: string | null
): CatalogGlobalBattlekitRule[] {
  if (!factionId) return [];
  const chain = [...getFactionAncestryChain(catalog, factionId)].reverse();
  const out: CatalogGlobalBattlekitRule[] = [];
  for (const fid of chain) {
    for (const rule of catalog.factions[fid]?.globalBattlekitRules ?? []) {
      out.push(rule);
    }
  }
  return out;
}

export function resolveMergedFactionArmouryEntries(
  catalog: RulesetCatalog,
  factionId: string | null
): CatalogArmouryEntry[] {
  if (!factionId || factionId === "__all__") {
    return Object.values(catalog.equipment)
      .filter((e) => !e.keywords?.includes("INNATE") || e.cost !== undefined)
      .map((e) => ({
        itemId: e.id,
        name: e.name,
        category: e.category,
        cost: e.cost ?? null,
        currency: e.currency ?? null,
        limit: e.limit ?? null,
        stipulations: e.stipulations ?? [],
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  const chain = [...getFactionAncestryChain(catalog, factionId)].reverse();
  let map = new Map<string, CatalogArmouryEntry>();

  const expandConcatenatedPdfArmouryRow = (
    entry: CatalogArmouryEntry
  ): CatalogArmouryEntry[] => {
    switch (entry.itemId) {
      case "eq_automaticrifleautomaticshotgun":
        return [
          {
            itemId: "eq_automaticrifle",
            name: "Automatic Rifle",
            category: "ranged",
            cost: 40,
            currency: "ducats",
            limit: 1,
            stipulations: ["Bayonet Lug", "Limit: 1"],
          },
          {
            itemId: "eq_automaticshotgun",
            name: "Automatic Shotgun",
            category: "ranged",
            cost: 15,
            currency: "ducats",
            limit: 2,
            stipulations: ["Bayonet Lug", "Shield Combo", "Limit: 2"],
          },
        ];
      case "eq_semiautomaticrifleshotgun":
        return [
          {
            itemId: "eq_semiautomaticrifle",
            name: "Semi-Automatic Rifle",
            category: "ranged",
            cost: 15,
            currency: "ducats",
            limit: null,
            stipulations: ["Bayonet Lug"],
          },
          {
            itemId: "eq_shotgun",
            name: "Shotgun",
            category: "ranged",
            cost: 10,
            currency: "ducats",
            limit: null,
            stipulations: ["Bayonet Lug", "Shield Combo"],
          },
        ];
      case "eq_sniperriflesubmachinegun":
        return [
          {
            itemId: "eq_sniperrifle",
            name: "Sniper Rifle",
            category: "ranged",
            cost: 35,
            currency: "ducats",
            limit: 3,
            stipulations: ["Limit: 3"],
          },
          {
            itemId: "eq_submachinegun",
            name: "Submachine Gun",
            category: "ranged",
            cost: 30,
            currency: "ducats",
            limit: 2,
            stipulations: ["Limit: 2", "Bayonet Lug", "Shield Combo"],
          },
        ];
      case "eq_semiautomaticriflebayonetlug":
        return [
          {
            itemId: "eq_semiautomaticrifle",
            name: "Semi-Automatic Rifle",
            category: "ranged",
            cost: 15,
            currency: "ducats",
            limit: null,
            stipulations: ["Bayonet Lug"],
          },
        ];
      case "eq_gasmaskhellboundsoul":
        return [
          {
            itemId: "eq_gasmask",
            name: "Gas Mask",
            category: "equipment",
            cost: 5,
            currency: "ducats",
            limit: null,
            stipulations: [],
          },
          {
            itemId: "eq_hellboundsoulcontract",
            name: "Hellbound Soul Contract",
            category: "equipment",
            cost: 5,
            currency: "ducats",
            limit: 3,
            stipulations: [
              "Heretic Raiders & Heretic Raider Legionnaires only",
              "Limit: 3",
            ],
          },
        ];
      case "eq_contractincendiaryammunition":
        return [
          {
            itemId: "eq_incendiaryammunition",
            name: "Incendiary Ammunition",
            category: "equipment",
            cost: 15,
            currency: "ducats",
            limit: 1,
            stipulations: ["Limit: 1"],
          },
        ];
      case "eq_trenchmortaranchoritebattlekit":
        return [
          {
            itemId: "eq_trenchmortar",
            name: "Trench Mortar",
            category: "ranged",
            cost: 40,
            currency: "ducats",
            limit: null,
            stipulations: ["Anchorite Shrine only"],
          },
        ];
      default:
        return [structuredClone(entry)];
    }
  };

  for (const fid of chain) {
    const fDef = catalog.factions[fid];
    const arm = fDef?.armoury ?? [];
    if (arm.length === 0) continue;

    // Full variant armoury table (Court Deadly Sins, Prussia, Naval Raiders, Sacred Affliction)
    if (arm.length >= 20 || fDef?.providesFullRoster) {
      map = new Map();
      for (const entry of arm) {
        for (const expanded of expandConcatenatedPdfArmouryRow(entry)) {
          map.set(expanded.itemId, expanded);
        }
      }
    } else {
      // Delta additions / overrides on top of parent armoury
      for (const entry of arm) {
        for (const expanded of expandConcatenatedPdfArmouryRow(entry)) {
          map.set(expanded.itemId, expanded);
        }
      }
    }
  }

  // Ensure v1.1 Iron Sultanate subfaction Battlekit tables (Sultanate pp. 18, 20-21, 26)
  // are present in merged faction armouries even if omitted from raw subfaction armoury delta arrays.
  const ensureCatalogItem = (itemId: string): void => {
    if (map.has(itemId)) return;
    const eq = catalog.equipment[itemId];
    if (!eq) return;
    map.set(itemId, {
      itemId: eq.id,
      name: eq.name,
      category: eq.category,
      cost: eq.cost ?? null,
      currency: eq.currency ?? null,
      limit: eq.limit ?? null,
      stipulations: eq.stipulations ?? [],
    });
  };
  if (chain.includes("fc_ironsultanate_fv_defendersoftheironwall")) {
    ensureCatalogItem("eq_ironwallkalkan");
    ensureCatalogItem("eq_bannerofdesertwind");
    ensureCatalogItem("eq_mobilesultanategrandcannon");
  }
  if (chain.includes("fc_ironsultanate_fv_assassinsofalamut")) {
    ensureCatalogItem("eq_bowofalamut");
    ensureCatalogItem("eq_goldenkhanjar");
    ensureCatalogItem("eq_hashashinleaf");
  }
  if (chain.includes("fc_ironsultanate_fv_houseofwisdom")) {
    ensureCatalogItem("eq_elixirofalkhidr");
    ensureCatalogItem("eq_fireshield");
  }
  if (chain.includes("fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth")) {
    ensureCatalogItem("eq_iscariotsrope");
  }
  if (chain.includes("fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy")) {
    ensureCatalogItem("eq_brandofmoloch");
  }
  if (chain.includes("fc_trenchpilgrim") && !map.has("eq_martyrdomdevice")) {
    const eq = catalog.equipment["eq_martyrdomdevice"];
    if (eq) {
      map.set("eq_martyrdomdevice", {
        itemId: eq.id,
        name: eq.name,
        category: eq.category,
        cost: eq.cost ?? 25,
        currency: eq.currency ?? "ducats",
        limit: eq.limit ?? null,
        stipulations:
          eq.stipulations && eq.stipulations.length > 0
            ? eq.stipulations
            : ["Ecclesiastic Prisoners only"],
      });
    }
  }

  return [...map.values()];
}

function matchesUnitNameTarget(
  rawClause: string,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const clause = normText(rawClause).replace(/\bdescerated\b/g, "desecrated");
  const baseId = resolveBaseArchetypeModelId(catalog, profile) ?? "";
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const unitNames = new Set<string>();
  const addVariants = (s?: string) => {
    if (!s) return;
    const n = normText(s.replace(/\([^)]*\)/g, ""));
    if (!n) return;
    unitNames.add(n);
    if (n.endsWith("s")) unitNames.add(n.slice(0, -1));
    else unitNames.add(`${n}s`);
    if (n.endsWith("es")) unitNames.add(n.slice(0, -2));
  };
  addVariants(catModel?.name);
  if (catModel?.replacesUnitId) {
    addVariants(catalog.models[catModel.replacesUnitId]?.name);
  }
  addVariants(profile.unitTypeLabel);
  addVariants(profile.unitType);
  addVariants(profile.name);
  if (baseId === "md_wretched") {
    addVariants("Wretched");
    addVariants("Wretched of the Court");
  }
  if (isDesecratedSaintProfile(catalog, profile)) {
    addVariants("Desecrated Saint");
  }
  if (
    baseId === "md_masterassassin" ||
    catModel?.id === "md_masterassassin" ||
    profile.modelId?.trim().toLowerCase() ===
      "md_sultanateassassin_mv_masterassassin"
  ) {
    addVariants("Sultanate Assassin");
  }

  for (const un of unitNames) {
    if (un.length >= 4 && clause.includes(un)) {
      return true;
    }
  }
  return false;
}

export function evaluateStipulationEligibility(input: {
  state: MatchState | null | undefined;
  catalog: RulesetCatalog;
  factionId: string | null;
  profile: UnitProfile;
  itemCategory: string;
  itemId: string;
  stipulations: readonly string[];
  unitKeywords: ReadonlySet<string>;
  isGoetic?: boolean;
  itemCost?: number | null;
  itemCurrency?: RulesCurrency | null;
}): { eligible: boolean; reason: string | null } {
  const {
    state,
    catalog,
    factionId,
    profile,
    itemCategory,
    itemId,
    stipulations,
    unitKeywords,
    isGoetic = false,
    itemCost = null,
    itemCurrency = null,
  } = input;

  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const isSaint = isDesecratedSaintProfile(catalog, profile);
  const lowerItemId = itemId.toLowerCase();

  // 1. Model-level Battlekit prohibitions (when evaluating Battlekit, not Goetic Powers)
  if (!isGoetic) {
    if (
      isPromotedGluttonySinEater(catalog, factionId, profile) ||
      isFirstPromotedGreedWarlock(state, catalog, factionId, profile)
    ) {
      return {
        eligible: false,
        reason: "Promoted Court Mercenary cannot purchase additional Battlekit.",
      };
    }

    if (
      baseId === "md_sorcerer" &&
      (itemCategory === "ranged" || itemCategory === "grenade")
    ) {
      return {
        eligible: false,
        reason: "Sorcerer cannot equip Ranged Weapons or Grenades.",
      };
    }

    if (baseId === "md_pitlocust" && lowerItemId !== "eq_crownofhellfire") {
      return {
        eligible: false,
        reason: "Pit Locusts can only equip a Crown of Hellfire.",
      };
    }

    if (isSaint) {
      const isMelee = itemCategory === "melee";
      const isTormentor = lowerItemId === "eq_tormentorchain";
      const isSlothMatchlock =
        lowerItemId === "eq_desidianmatchlock" &&
        factionId === "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth";
      const explicitlyAllowsSaint = stipulations.some((s) =>
        /desecrated|descerated/i.test(s)
      );
      if (
        !isMelee &&
        !isTormentor &&
        !isSlothMatchlock &&
        !explicitlyAllowsSaint
      ) {
        return {
          eligible: false,
          reason:
            "Desecrated Saint is restricted to Melee Weapons + Tormentor Chain (and variant Saint gear).",
        };
      }
    }

    // Lust unmuzzled Yoke Fiend (`Lustful`): cannot have Armour or Shields
    if (
      baseId === "md_yokefiend" &&
      factionId === "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust" &&
      (itemCategory === "armour" || itemCategory === "shield") &&
      !(profile.loadout?.equipment ?? []).some(
        (e) => e.id.toLowerCase() === "eq_restrainingmuzzle"
      )
    ) {
      return {
        eligible: false,
        reason:
          "Lustful Yoke Fiend (without Restraining Muzzle) cannot wear Armour or Shields.",
      };
    }

    // Court Yoke Fiend Battlekit cap (Compendium p. 9): Ranged Weapons <= 30 Ducats (permits Sloth Acedian Ophidian Rifle 25D)
    if (
      baseId === "md_yokefiend" &&
      itemCategory === "ranged" &&
      (itemCurrency === "glory" ||
        (typeof itemCost === "number" && itemCost > 30))
    ) {
      return {
        eligible: false,
        reason:
          "Yoke Fiends can only equip a Ranged Weapon costing 30 Ducats or less.",
      };
    }

    // Iron Sultanate Battlekit restrictions (v1.1 Compendium pp. 15-19, 25-26)
    const rawMid = profile.modelId?.trim().toLowerCase() ?? "";
    if (lowerItemId === "eq_elixirofalkhidr" && unitKeywords.has("ARTIFICIAL")) {
      return {
        eligible: false,
        reason:
          "Elixir of Al-Khidr cannot be used by models with the ARTIFICIAL Keyword.",
      };
    }
    if (
      factionId === "fc_ironsultanate_fv_defendersoftheironwall" &&
      (lowerItemId === "eq_cloakofalamut" || lowerItemId === "eq_windamulet")
    ) {
      return {
        eligible: false,
        reason: "Far from the Sublime Gate forbids Cloak of Alamut and Wind Amulet.",
      };
    }
    if (
      (rawMid === "md_dervish" || rawMid === "md_janissaries_mv_dervish") &&
      lowerItemId === "eq_reinforcedarmour"
    ) {
      return {
        eligible: false,
        reason: "Dervishes cannot wear Reinforced Armour.",
      };
    }
    if (
      baseId === "md_lionsofjabir" &&
      itemCategory !== "armour" &&
      lowerItemId !== "eq_windamulet"
    ) {
      return {
        eligible: false,
        reason: "Lions of Jabir can only equip Armour and/or a Wind Amulet.",
      };
    }
    if (baseId === "md_brazenbull") {
      if (lowerItemId === "eq_shovel") {
        return {
          eligible: false,
          reason: "Brazen Bulls cannot equip a standard Shovel (use Marid Shovel).",
        };
      }
      if (itemCategory === "ranged" || itemCategory === "melee") {
        const catEq = catalog.equipment[lowerItemId];
        const eqKws = [...(catEq?.keywords ?? []), ...(catEq?.modifiers ?? [])].map((k) =>
          k.trim().toUpperCase()
        );
        if (!eqKws.includes("HEAVY")) {
          return {
            eligible: false,
            reason: "Brazen Bulls may only equip Weapons with the HEAVY Keyword.",
          };
        }
      }
    }

    if (
      factionId === "fc_newantioch_fv_theredbrigade" &&
      lowerItemId === "eq_troopflag"
    ) {
      return {
        eligible: false,
        reason: "Red Brigade warbands cannot equip a Troop Flag (Fury of Saint Ernest).",
      };
    }
    if (
      factionId === "fc_newantioch_fv_expeditionaryforcesofabyssinia" &&
      baseId === "md_mechanisedheavyinfantry" &&
      lowerItemId === "eq_machinearmour"
    ) {
      return {
        eligible: false,
        reason: "Abyssinian Mechanized Heavy Infantry cannot wear Machine Armour (Chieftain Panoply).",
      };
    }
    if (baseId === "md_trenchdogsoftheredbrigade") {
      const isMercyKit =
        lowerItemId === "eq_medikit" &&
        isUnitUpgradePurchased(profile, "ab_mercydog", catalog);
      if (
        lowerItemId !== "eq_grenades" &&
        lowerItemId !== "eq_molotovcocktail" &&
        !isMercyKit
      ) {
        return {
          eligible: false,
          reason:
            "Trench Dogs of the Red Brigade can only equip Frag Grenades or Molotov Cocktails.",
        };
      }
    }

    // Death Commando (HL p. 9) & Abyssal Commando (HNR p. 22): Ranged limited to Silenced Pistol / Tormentor Chain; Grenades limited to Gas Grenades
    if (
      baseId === "md_hereticdeathcommando" ||
      baseId === "md_abyssalcommando"
    ) {
      if (
        itemCategory === "ranged" &&
        lowerItemId !== "eq_silencedpistol" &&
        lowerItemId !== "eq_tormentorchain"
      ) {
        return {
          eligible: false,
          reason:
            "Death/Abyssal Commandos can only equip Silenced Pistols or Tormentor Chains as Ranged Weapons.",
        };
      }
      if (itemCategory === "grenade" && lowerItemId !== "eq_gasgrenades") {
        return {
          eligible: false,
          reason:
            "Death/Abyssal Commandos can only equip Gas Grenades.",
        };
      }
    }

    // Artillery Witch (HL p. 12) & Sea Hag (HNR p. 33): no other Ranged Weapons or Grenades
    if (baseId === "md_artillerywitch" || baseId === "md_seahag") {
      if (
        (itemCategory === "ranged" &&
          lowerItemId !== "eq_infernalbomb" &&
          lowerItemId !== "eq_gasbombs") ||
        itemCategory === "grenade"
      ) {
        return {
          eligible: false,
          reason:
            "Artillery Witches and Sea Hags cannot equip other Ranged Weapons or Grenades.",
        };
      }
    }

    // Anointed Heavy Infantry (HL p. 11) & Anointed Heretic Raiders (HNR p. 31): innate Reinforced Armour, no other Armour
    if (
      (baseId === "md_anointedheavyinfantry" ||
        baseId === "md_anointedhereticraiders") &&
      itemCategory === "armour" &&
      lowerItemId !== "eq_reinforcedarmour"
    ) {
      return {
        eligible: false,
        reason:
          "Anointed models wear innate Reinforced Armour and cannot equip other Armour.",
      };
    }

    // Trench Ghosts `Lost Souls` (HL p. 14): no Hellbound Soul Contract or Infernal Brand
    if (
      factionId === "fc_hereticlegion_fv_trenchghosts" &&
      (lowerItemId === "eq_hellboundsoulcontract" ||
        lowerItemId === "eq_infernalbrand")
    ) {
      return {
        eligible: false,
        reason:
          "Lost Souls (Trench Ghosts): models cannot have Hellbound Soul Contracts or Infernal Brands.",
      };
    }

    // Knights of Avarice `Preserve the Loot` (HL p. 15): no FIRE or SHRAPNEL Battlekit except Grenade Launcher (GAS override)
    if (factionId === "fc_hereticlegion_fv_knightsofavarice") {
      if (lowerItemId !== "eq_grenadelauncher") {
        const catEqCheck = resolveCatalogEquipment(catalog, lowerItemId);
        const eqKws = (catEqCheck?.keywords ?? []).map((k) => k.trim().toUpperCase());
        const hasFireOrShrapnel =
          lowerItemId === "eq_incendiaryammunition" ||
          lowerItemId === "eq_infernalbomb" ||
          eqKws.some(
            (k) =>
              k === "FIRE" ||
              k === "SHRAPNEL" ||
              k.includes("AMMUNITION (FIRE)") ||
              k.includes("AMMUNITION (SHRAPNEL)")
          );
        if (hasFireOrShrapnel) {
          return {
            eligible: false,
            reason:
              "Preserve the Loot (Knights of Avarice): cannot equip Battlekit with or granting FIRE or SHRAPNEL.",
          };
        }
      }
    }

    // The Leviathan Shoal `Charge and Rend` (HNR p. 38): no HEAVY Ranged Weapons
    if (
      factionId === "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal" &&
      itemCategory === "ranged"
    ) {
      const catEqCheck = resolveCatalogEquipment(catalog, lowerItemId);
      const isHeavyRanged = (catEqCheck?.keywords ?? []).some(
        (k) => k.trim().toUpperCase() === "HEAVY"
      );
      if (isHeavyRanged) {
        return {
          eligible: false,
          reason:
            "Charge and Rend (The Leviathan Shoal): models cannot equip Ranged Weapons with the HEAVY Keyword.",
        };
      }
    }

    // Heretic Legions & Naval Raiders Wretched (HL p. 11 / HNR p. 29): Battlekit items <= 10 Ducats each (0 Glory)
    if (baseId === "md_wretchedheretic") {
      const effCost = input.itemCost ?? 0;
      const effCurr = input.itemCurrency ?? "ducats";
      if (effCurr === "glory" || effCost > 10) {
        return {
          eligible: false,
          reason:
            "Wretched can only equip Battlekit costing 10 Ducats or less (0 Glory).",
        };
      }
    }

    // Bayonet requires an equipped Ranged weapon with Bayonet Lug (respecting faction armoury overrides such as Sacred Affliction Flamethrower Bayonet Lug*)
    if (lowerItemId === "eq_bayonet") {
      const mergedArmForBayonet = resolveMergedFactionArmouryEntries(
        catalog,
        factionId
      );
      const armMapBayonet = new Map(
        mergedArmForBayonet.map((a) => [a.itemId.toLowerCase(), a])
      );
      const hasLug = (profile.loadout?.equipment ?? []).some((eq) => {
        const lowEq = eq.id.trim().toLowerCase();
        const catEq = catalog.equipment[eq.id] ?? catalog.equipment[lowEq];
        const armEq = armMapBayonet.get(lowEq);
        const stips = [
          ...(catEq?.stipulations ?? []),
          ...(armEq?.stipulations ?? []),
        ];
        return stips.some((s) => /bayonet lug/i.test(s));
      });
      if (!hasLug) {
        return {
          eligible: false,
          reason: "Requires a Ranged Weapon with a Bayonet Lug.",
        };
      }
    }

    // Trench Pilgrims / Sacred Affliction variant & unit-entry Battlekit rules
    const rawUnitMidLow = profile.modelId?.trim().toLowerCase() ?? "";
    const isPilgrimPrisoner =
      baseId === "md_ecclesiasticprisoner" ||
      rawUnitMidLow === "md_ecclesiasticprisoner" ||
      rawUnitMidLow === "md_ecclesiasticprisoner_processionofthesacredaffliction";
    const isPilgrimNun =
      baseId === "md_stigmaticnun" ||
      rawUnitMidLow === "md_stigmaticnun" ||
      rawUnitMidLow === "md_stigmaticnun_processionofthesacredaffliction" ||
      rawUnitMidLow === "md_stigmaticnun_saintmethodius";
    const isPilgrimAnchorite =
      baseId === "md_anchoriteshrine" ||
      rawUnitMidLow === "md_anchoriteshrine" ||
      rawUnitMidLow === "md_anchoriteshrine_saintmethodius" ||
      rawUnitMidLow === "md_anchoriteshrine_processionofthesacredaffliction";
    const isLazaristComm =
      baseId === "md_lazaristcommunicant" ||
      rawUnitMidLow === "md_lazaristcommunicant";

    // Lazarist Communicant (PSA p. 24): cannot equip Martyrdom Pills
    if (isLazaristComm && lowerItemId === "eq_martyrdompills") {
      return {
        eligible: false,
        reason: "Lazarist Communicants cannot equip Martyrdom Pills.",
      };
    }

    // Wrath of God (PSA p. 11): bans Ranged Weapons and Armour (Shields & Grenades allowed)
    if (isUnitUpgradePurchased(profile, "ab_wrathofgod", catalog)) {
      if (itemCategory === "ranged") {
        return {
          eligible: false,
          reason: "Wrath of God: model cannot equip Ranged Weapons.",
        };
      }
      if (itemCategory === "armour") {
        return {
          eligible: false,
          reason: "Wrath of God: model cannot equip Armour (Shields are allowed).",
        };
      }
    }

    // Stigmatic Nuns (TP p. 11 / PSA p. 32): Ranged limited to Automatic Pistol / Pistol; Grenades limited to Warcross
    if (isPilgrimNun) {
      if (
        itemCategory === "ranged" &&
        lowerItemId !== "eq_automaticpistol" &&
        lowerItemId !== "eq_pistol"
      ) {
        return {
          eligible: false,
          reason:
            "Stigmatic Nuns can only equip Automatic Pistols or Pistols as Ranged Weapons.",
        };
      }
      if (itemCategory === "grenade" && lowerItemId !== "eq_warcross") {
        return {
          eligible: false,
          reason: "Stigmatic Nuns can only equip Warcrosses as Grenades.",
        };
      }
    }

    // Ecclesiastic Prisoners (TP p. 12 / PSA p. 34 / Blessed Flock p. 44 / Methodius p. 15)
    if (isPilgrimPrisoner) {
      if (
        factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
        (lowerItemId === "eq_martyrdomdevice" || lowerItemId === "eq_minenhelm")
      ) {
        return {
          eligible: false,
          reason:
            "Mortal Sin (Saint Methodius): Ecclesiastic Prisoners cannot equip Martyrdom Devices or Minenhelms.",
        };
      }
      const blessedFlockPrisonerAllowed = new Set([
        "eq_musket",
        "eq_blunderbuss",
        "eq_warcross",
        "eq_flail",
        "eq_raggedvestments",
        "eq_trenchshield",
        "eq_martyrdomdevice",
        "eq_minenhelm",
      ]);
      const basePrisonerAllowed = new Set([
        "eq_martyrdomdevice",
        "eq_minenhelm",
      ]);
      const allowedSet =
        factionId ===
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
          ? blessedFlockPrisonerAllowed
          : basePrisonerAllowed;
      if (!allowedSet.has(lowerItemId)) {
        return {
          eligible: false,
          reason:
            factionId ===
            "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
              ? "Flagellant Flock: Ecclesiastic Prisoners can only equip Muskets, Blunderbusses, Warcrosses, Flails, Ragged Vestments, Trench Shields, Martyrdom Devices, or Minenhelms."
              : "Ecclesiastic Prisoners can only equip Martyrdom Devices (and Minenhelm upgrades).",
        };
      }
    }

    // Martyrdom Device / Minenhelm restricted to Ecclesiastic Prisoners (and Minenhelm requires Martyrdom Device)
    if (lowerItemId === "eq_martyrdomdevice" || lowerItemId === "eq_minenhelm") {
      if (!isPilgrimPrisoner) {
        return {
          eligible: false,
          reason: "Only Ecclesiastic Prisoners can equip Martyrdom Devices / Minenhelms.",
        };
      }
      if (
        lowerItemId === "eq_minenhelm" &&
        !(profile.loadout?.equipment ?? []).some(
          (e) => e.id.trim().toLowerCase() === "eq_martyrdomdevice"
        )
      ) {
        return {
          eligible: false,
          reason: "Minenhelm requires an equipped Martyrdom Device.",
        };
      }
    }

    // Cavalcade of the Tenth Plague `Only the Righteous` (TP p. 14): Sacrificial Lamb on any PILGRIM except Ecclesiastic Prisoners
    if (lowerItemId === "eq_sacrificiallamb") {
      if (!unitKeywords.has("PILGRIM") || isPilgrimPrisoner) {
        return {
          eligible: false,
          reason:
            "Only the Righteous: Sacrificial Lamb may be taken by any PILGRIM model except Ecclesiastic Prisoners.",
        };
      }
    }

    // Anchorite Shrine Battlekit restrictions (TP p. 13, 14, 15-17 / PSA p. 37)
    if (isPilgrimAnchorite) {
      const methodiusAnchoriteRanged = new Set([
        "eq_antimaterielrifle",
        "eq_autocannon",
        "eq_gascenser",
        "eq_heavyflamethrower",
        "eq_puntgun",
        "eq_trenchmortar",
      ]);
      const methodiusAnchoriteKit = new Set([
        "eq_gasfilters",
        "eq_grandanchorite",
        "eq_hallowedanchorite",
        "eq_holydieselengine",
        "eq_pistonlegs",
        "eq_sacredgeometry",
        "eq_wrathfulcherubface",
      ]);
      const isInnateShrineWeapon =
        lowerItemId === "eq_bonebreakermace" ||
        lowerItemId === "eq_catherinewheel";
      const isTenthPlagueLamb =
        factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague" &&
        lowerItemId === "eq_sacrificiallamb";
      const isMethodiusLegal =
        factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
        (methodiusAnchoriteRanged.has(lowerItemId) ||
          methodiusAnchoriteKit.has(lowerItemId));
      if (!isInnateShrineWeapon && !isTenthPlagueLamb && !isMethodiusLegal) {
        return {
          eligible: false,
          reason:
            factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius"
              ? "Anchorite Shrines in Saint Methodius can only equip innate weapons, 1 Anchorite Ranged Weapon, and up to 2 Anchorite Battlekit items."
              : "Anchorite Shrines cannot equip extra Battlekit.",
        };
      }
    }

    // The Knights of Saint Lazarus `Blessed Armoury` (PSA p. 41): no Ranged Weapons > 15D or Glory
    if (
      factionId ===
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus" &&
      itemCategory === "ranged"
    ) {
      const effCost = input.itemCost ?? 0;
      const effCurr = input.itemCurrency ?? "ducats";
      if (effCurr === "glory" || effCost > 15) {
        return {
          eligible: false,
          reason:
            "Blessed Armoury (Knights of Saint Lazarus): cannot equip Ranged Weapons costing > 15 Ducats or Glory.",
        };
      }
    }

    // Procession of the Blessed Flock `Scavenged Armoury` (PSA p. 44)
    if (
      factionId ===
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock" &&
      (lowerItemId === "eq_automaticpistol" ||
        lowerItemId === "eq_semiautomaticrifle" ||
        lowerItemId === "eq_sniperrifle" ||
        lowerItemId === "eq_submachinegun" ||
        lowerItemId === "eq_incendiarygrenades" ||
        lowerItemId === "eq_reinforcedarmour")
    ) {
      return {
        eligible: false,
        reason:
          "Scavenged Armoury (Blessed Flock): item is forbidden for this Warband.",
      };
    }
  }

  // 2. Item-level `... only` stipulations
  for (const rawStip of stipulations) {
    const s = rawStip.trim();
    if (!/\bonly\b/i.test(s)) continue;

    // Heretic Legions & Naval Raiders Tormentor Chain (Campaign Glory Item) is not restricted to Court Hell Knights/Saints
    if (
      lowerItemId === "eq_tormentorchain" &&
      factionInheritsFrom(catalog, factionId, "fc_hereticlegion")
    ) {
      continue;
    }

    // The Leviathan Shoal `Charge and Rend` (HNR p. 38): Sacrificial Blade is legal on Anointed Heretic Raiders
    if (
      lowerItemId === "eq_sacrificialblade" &&
      factionId === "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal" &&
      baseId === "md_anointedhereticraiders"
    ) {
      continue;
    }

    // Hellbound Soul Contract on Heretic Raiders / Raider Legionnaires (HNR p. 14) & Heretic Troopers / Legionnaires (HL p. 6)
    if (
      lowerItemId === "eq_hellboundsoulcontract" &&
      (baseId === "md_hereticraiders" || baseId === "md_heretictrooper")
    ) {
      continue;
    }

    // New Antioch / Prussia Machine Armour allows ELITE (Lieutenant/Hauptmann) & Mechanized Heavy Infantry
    if (
      lowerItemId === "eq_machinearmour" &&
      (baseId === "md_lieutenant" ||
        baseId === "md_hauptmann" ||
        baseId === "md_mechanisedheavyinfantry")
    ) {
      continue;
    }

    // Prussia Reinforced Armour allows Hauptmann & Mechanized Heavy Infantry
    if (
      lowerItemId === "eq_reinforcedarmour" &&
      (baseId === "md_hauptmann" || baseId === "md_mechanisedheavyinfantry")
    ) {
      continue;
    }

    // Abyssinia `Chewa and ELITE only` (Shotel, Anfarro)
    if (
      /\bchewa\b/i.test(s) &&
      (unitKeywords.has("ELITE") || isUnitUpgradePurchased(profile, "ab_chewa", catalog))
    ) {
      continue;
    }

    // Prussia `Feldkaplan only` (Holy Smoke) & Abyssinia `Holy warrior only` (Tabot)
    const rawStipMid = profile.modelId?.trim().toLowerCase() ?? "";
    if (/feldkaplan/i.test(s) && rawStipMid === "md_feldkaplan") {
      continue;
    }
    if (/holy\s*warrior/i.test(s) && rawStipMid === "md_holywarrior") {
      continue;
    }

    // Trench Pilgrims / Sacred Affliction / Methodius `... only` stipulations
    if (
      /elite\s*&\s*stigmatic\s*nuns\s*only/i.test(s) &&
      (unitKeywords.has("ELITE") ||
        baseId === "md_stigmaticnun" ||
        rawStipMid === "md_stigmaticnun" ||
        rawStipMid === "md_stigmaticnun_processionofthesacredaffliction" ||
        rawStipMid === "md_stigmaticnun_saintmethodius")
    ) {
      continue;
    }
    if (
      /leper[\s-]*pilgrims?\s*only/i.test(s) &&
      (baseId === "md_leperpilgrims" || rawStipMid === "md_leperpilgrims")
    ) {
      continue;
    }
    if (
      /anchorite\s*shrine\s*only/i.test(s) &&
      (baseId === "md_anchoriteshrine" ||
        rawStipMid === "md_anchoriteshrine" ||
        rawStipMid === "md_anchoriteshrine_saintmethodius" ||
        rawStipMid === "md_anchoriteshrine_processionofthesacredaffliction")
    ) {
      continue;
    }

    if (/models wearing machine armour only/i.test(s)) {
      const hasMachineArmour = (profile.loadout?.equipment ?? []).some((e) =>
        /machinearmour/i.test(e.id)
      );
      if (!hasMachineArmour) {
        return { eligible: false, reason: s };
      }
      continue;
    }

    // Defenders of the Iron Wall Silahdar may equip Alaybozan (Compendium p. 19)
    const rawOnlyMid = profile.modelId?.trim().toLowerCase() ?? "";
    if (
      lowerItemId === "eq_alaybozan" &&
      (rawOnlyMid === "md_silahdar" || rawOnlyMid === "md_yuzbasicaptain_mv_silahdar")
    ) {
      continue;
    }

    // House of Wisdom Gargantuan Size Homunculus may equip 1 Brazen Bull-only Weapon (Compendium p. 25)
    if (
      /brazen\s*bull/i.test(s) &&
      (itemCategory === "ranged" || itemCategory === "melee") &&
      (profile.loadout?.upgrades ?? []).some(
        (u) =>
          u.id.trim().toLowerCase() === "up_alchemicalformulae_gargantuansize" ||
          normText(u.name) === "gargantuan size"
      )
    ) {
      continue;
    }

    const beforeOnly = s.replace(/\bonly\b.*$/i, "").trim();
    let clauseMatched = false;

    if (/\belite\b/i.test(beforeOnly) && unitKeywords.has("ELITE")) {
      clauseMatched = true;
    }
    if (/\bdemonic\b/i.test(beforeOnly) && unitKeywords.has("DEMONIC")) {
      clauseMatched = true;
    }
    if (/\bleader\b/i.test(beforeOnly) && unitKeywords.has("LEADER")) {
      clauseMatched = true;
    }
    if (
      !clauseMatched &&
      matchesUnitNameTarget(beforeOnly, catalog, profile)
    ) {
      clauseMatched = true;
    }

    if (!clauseMatched) {
      return { eligible: false, reason: s };
    }
  }

  return { eligible: true, reason: null };
}

export function resolveCatalogEquipmentByIdOrName(
  catalog: RulesetCatalog,
  itemId: string,
  fallbackName?: string
): CatalogEquipmentDef | undefined {
  const direct = resolveCatalogEquipment(catalog, itemId);
  if (direct) return direct;

  if (fallbackName) {
    const targetNorm = normText(fallbackName.replace(/\s*\((?:x|×)\d+\)\s*$/i, ""));
    if (targetNorm) {
      for (const e of Object.values(catalog.equipment)) {
        if (normText(e.name) === targetNorm) return e;
      }
    }
  }
  return undefined;
}

export function resolveEffectiveEquipmentProfile(
  catalog: RulesetCatalog,
  factionId: string | null,
  profile: UnitProfile,
  itemId: string,
  armEntry?: CatalogArmouryEntry,
  fallbackName?: string
): {
  eq: CatalogEquipmentDef;
  cost: number | null;
  currency: RulesCurrency | null;
  limit: number | null;
  stipulations: string[];
  keywords: string[];
  modifiers: string[];
  isStarterInnate: boolean;
} | null {
  const eq = resolveCatalogEquipmentByIdOrName(catalog, itemId, fallbackName);
  if (!eq) return null;

  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const rawBaseForInnate = resolveBaseArchetypeModelId(catalog, profile);
  const isTrenchGhostsAnointedBrandStrip =
    factionId === "fc_hereticlegion_fv_trenchghosts" &&
    rawBaseForInnate === "md_anointedheavyinfantry" &&
    eq.id.toLowerCase() === "eq_infernalbrand";
  const isAvariceWitchGasSwap =
    factionId === "fc_hereticlegion_fv_knightsofavarice" &&
    rawBaseForInnate === "md_artillerywitch";
  const isMamlukOrSipahi =
    rawBaseForInnate === "md_mamlukfaris" ||
    (profile.modelId?.trim().toLowerCase() ?? "") === "md_sipahi" ||
    (profile.modelId?.trim().toLowerCase() ?? "") === "md_mamlukfaris_mv_sipahi";
  const MAMLUK_KIT_OPTION_IDS = new Set([
    "eq_greatsword",
    "eq_greatswordaxe",
    "eq_mamlukgreatsword",
    "eq_polearm",
    "eq_trenchshield",
    "eq_pistol",
    "eq_sword",
  ]);
  const isStarterInnate = Boolean(
    (!isTrenchGhostsAnointedBrandStrip &&
      !(isAvariceWitchGasSwap && eq.id.toLowerCase() === "eq_infernalbomb") &&
      catModel?.innateEquipment?.some(
        (id) => id.toLowerCase() === eq.id.toLowerCase()
      )) ||
      (isMamlukOrSipahi && MAMLUK_KIT_OPTION_IDS.has(eq.id.toLowerCase())) ||
      (isAvariceWitchGasSwap && eq.id.toLowerCase() === "eq_gasbombs") ||
      ((isPromotedGluttonySinEater(catalog, factionId, profile) ||
        isFirstPromotedGreedWarlock(null, catalog, factionId, profile)) &&
        (profile.loadout?.equipment ?? []).some(
          (e) => e.id.toLowerCase() === eq.id.toLowerCase()
        ))
  );

  let cost = armEntry !== undefined ? armEntry.cost : eq.cost ?? null;
  let currency =
    armEntry !== undefined ? armEntry.currency : eq.currency ?? null;
  let limit = armEntry !== undefined ? armEntry.limit ?? null : eq.limit ?? null;
  const stipulations =
    armEntry !== undefined ? [...armEntry.stipulations] : [...(eq.stipulations ?? [])];
  const kwSet = new Set<string>((eq.keywords ?? []).map((k) => k.toUpperCase()));
  if (eq.id.toLowerCase() === "eq_lanceofasmoday") {
    kwSet.delete("+1 DICE AND");
    kwSet.add("+1 DICE");
    kwSet.add("ASSAULT");
    kwSet.add("CUMBERSOME");
    kwSet.add("IGNORE LONG RANGE");
  }
  // Knights of Avarice `Preserve the Loot` (HL p. 15): Grenade Launcher replaces SHRAPNEL with -1 INJURY DICE, GAS, IGNORE ARMOUR
  if (
    factionId === "fc_hereticlegion_fv_knightsofavarice" &&
    eq.id.toLowerCase() === "eq_grenadelauncher"
  ) {
    kwSet.delete("SHRAPNEL");
    kwSet.add("-1 INJURY DICE");
    kwSet.add("GAS");
    kwSet.add("IGNORE ARMOUR");
  }
  // The Leviathan Shoal `Charge and Rend` (HNR p. 38): Sacrificial Blade Limit: 4
  if (
    factionId === "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal" &&
    eq.id.toLowerCase() === "eq_sacrificialblade"
  ) {
    limit = 4;
  }
  for (const ak of armEntry?.addedKeywords ?? []) {
    kwSet.add(ak.toUpperCase());
  }

  // Unit-specific armoury overrides (e.g. Envy Desecrated Saint Iron Maiden Flail = 40 Ducats + FIRE, INNATE)
  for (const uo of armEntry?.unitOverrides ?? []) {
    if (
      uo.forUnits.some((targetName) =>
        matchesUnitNameTarget(targetName, catalog, profile)
      )
    ) {
      if (uo.cost !== undefined) cost = uo.cost;
      if (uo.currency !== undefined) currency = uo.currency;
      for (const ak of uo.addedKeywords ?? []) {
        kwSet.add(ak.toUpperCase());
      }
    }
  }

  // New Antioch / Prussia / Red Brigade unit-specific reduced Battlekit costs (NA p. 11, Prussia p. 25, Red Brigade p. 8)
  const rawModelForCost = profile.modelId?.trim().toLowerCase() ?? "";
  const baseModelForCost = resolveBaseArchetypeModelId(catalog, profile);
  const lowEqIdForCost = eq.id.toLowerCase();
  if (
    lowEqIdForCost === "eq_boltactionrifle" &&
    (baseModelForCost === "md_yeoman" ||
      baseModelForCost === "md_prussianyeomen" ||
      rawModelForCost === "md_yeoman" ||
      rawModelForCost === "md_prussianyeomen")
  ) {
    cost = 5;
    currency = "ducats";
  }
  if (
    (lowEqIdForCost === "eq_grenades" || lowEqIdForCost === "eq_molotovcocktail") &&
    (baseModelForCost === "md_trenchdogsoftheredbrigade" ||
      rawModelForCost === "md_trenchdogsoftheredbrigade")
  ) {
    cost = 5;
    currency = "ducats";
  }
  if (
    lowEqIdForCost === "eq_molotovcocktail" &&
    factionId === "fc_newantioch_fv_theredbrigade"
  ) {
    cost = 5;
    currency = "ducats";
  }
  if (
    lowEqIdForCost === "eq_greatsword" &&
    factionId === "fc_newantioch_fv_kingdomofalbaassaultdetachment"
  ) {
    cost = 7;
    currency = "ducats";
  }
  // The Knights of Saint Lazarus `Blessed Armoury` (PSA p. 41): Automatic Pistol 15D, Great Sword 7D
  if (
    factionId ===
    "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus"
  ) {
    if (lowEqIdForCost === "eq_automaticpistol") {
      cost = 15;
      currency = "ducats";
    } else if (lowEqIdForCost === "eq_greatsword") {
      cost = 7;
      currency = "ducats";
    }
  }

  // Martial Prowess (Mamluk Faris / Sipahi, Mercenaries p. 12):
  // Great Sword loses HEAVY; Jezzail gains ASSAULT and Shield Combo stipulation.
  if (isMamlukOrSipahi) {
    if (
      lowEqIdForCost === "eq_greatsword" ||
      lowEqIdForCost === "eq_greatswordaxe" ||
      lowEqIdForCost === "eq_mamlukgreatsword"
    ) {
      kwSet.delete("HEAVY");
    }
    if (lowEqIdForCost === "eq_jezzail") {
      kwSet.add("ASSAULT");
      if (!stipulations.some((s) => /shield\s*combo/i.test(s))) {
        stipulations.push("Shield Combo");
      }
    }
  }

  // Global Battlekit Keyword rules (e.g. Sloth: HEAVY -> CUMBERSOME; excluded for MERCENARY innate kit per Page 5)
  const isMercenaryUnit = Boolean(
    catModel?.isMercenary &&
      catModel.id !== "md_trenchcompanion" &&
      !isPromotedGluttonySinEater(catalog, factionId, profile) &&
      !isFirstPromotedGreedWarlock(null, catalog, factionId, profile) &&
      (profile.modelId?.trim().toLowerCase() ?? "") !== "md_sipahi" &&
      (profile.modelId?.trim().toLowerCase() ?? "") !== "md_mamlukfaris_mv_sipahi"
  );
  if (!isMercenaryUnit) {
    for (const gb of collectGlobalBattlekitRules(catalog, factionId)) {
      if (kwSet.has(gb.ifHasKeyword.toUpperCase())) {
        for (const addKw of gb.addKeywords) {
          kwSet.add(addKw.toUpperCase());
        }
      }
    }
  }

  if (isStarterInnate) {
    cost = 0;
    kwSet.add("INNATE");
  }

  const keywords = [...kwSet];
  const modifiers: string[] = [];
  if (eq.type && eq.type !== "Equipment" && eq.type !== "Special") {
    modifiers.push(eq.type);
  }
  for (const kw of keywords) {
    if (!modifiers.includes(kw)) {
      modifiers.push(kw);
    }
  }

  return {
    eq,
    cost,
    currency,
    limit,
    stipulations,
    keywords,
    modifiers,
    isStarterInnate,
  };
}

/* ============================================================================
 * Hand & Slot Validator (Standard 2H/2H, HELD, Shield Combo, STRONG & 3-Arm Saint)
 * ========================================================================== */

export interface LoadoutValidationReport {
  valid: boolean;
  sandboxOverride: boolean;
  isDesecratedSaint: boolean;
  rangedHandsUsed: number;
  rangedHandsMax: number;
  meleeHandsUsed: number;
  meleeHandsMax: number;
  saintArmsUsed: number;
  saintArmsMax: number;
  armourCount: number;
  shieldCount: number;
  grenadeTypeCount: number;
  headgearCount: number;
  heavyCount: number;
  violations: string[];
}

function isHeadgearItem(
  eq: CatalogEquipmentDef,
  stipulations: readonly string[]
): boolean {
  if (stipulations.some((s) => /\bheadgear\b/i.test(s))) return true;
  return /\b(helmet|bascinet|minenhelm|coif|mask of)\b/i.test(eq.name) &&
    !/\bgas mask\b/i.test(eq.name);
}

function hasShieldComboStipulation(stipulations: readonly string[]): boolean {
  return stipulations.some((s) => /shield\s*combo/i.test(s));
}

export function validateUnitLoadout(input: {
  state: MatchState | null | undefined;
  catalog: RulesetCatalog;
  factionId: string | null;
  profile: UnitProfile;
  equipmentList?: readonly UnitLoadoutEquipmentRef[];
  sandboxOverride?: boolean;
}): LoadoutValidationReport {
  const { state, catalog, factionId, profile } = input;
  const sandboxOverride = Boolean(
    input.sandboxOverride ?? profile.sandboxLoadoutOverride
  );
  const equipmentRefs =
    input.equipmentList ?? profile.loadout?.equipment ?? [];
  const mergedArmoury = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(mergedArmoury.map((a) => [a.itemId.toLowerCase(), a]));

  const unitKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    factionId,
    profile
  );
  const hasStrong =
    unitKws.has("STRONG") || unitKws.has("NEGATE HEAVY");
  const hasNegateCumbersome = unitKws.has("NEGATE CUMBERSOME");
  const isSaint = isDesecratedSaintProfile(catalog, profile);

  const violations: string[] = [];

  // Expand equipped items (respecting `count`) while keeping starter innate items accounted for
  interface ExpandedEquipped {
    itemId: string;
    name: string;
    count: number;
    resolved: NonNullable<ReturnType<typeof resolveEffectiveEquipmentProfile>>;
  }

  const expanded: ExpandedEquipped[] = [];
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const seenInnate = new Set<string>();

  const baseModelId = resolveBaseArchetypeModelId(catalog, profile);

  for (const ref of equipmentRefs) {
    const resolvedEq = resolveCatalogEquipmentByIdOrName(
      catalog,
      ref.id,
      ref.name
    );
    const lowId = (resolvedEq?.id ?? ref.id.trim()).toLowerCase();
    // Ignore synthetic Trench Companion unarmed stub on Pit Locust (uses Insectile Stingers)
    if (baseModelId === "md_pitlocust" && lowId === "eq_unarmed_nopenalty") {
      continue;
    }
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      resolvedEq?.id ?? ref.id,
      armById.get(lowId),
      ref.name
    );
    if (!res) continue;
    const count = Math.max(1, Math.round(ref.count ?? 1));
    if (res.isStarterInnate) seenInnate.add(res.eq.id.toLowerCase());
    expanded.push({
      itemId: res.eq.id,
      name: res.eq.name,
      count,
      resolved: res,
    });
  }

  // Ensure starter innate items (e.g. Infernal Iron Armour, Bow of Lethe) are counted in slots
  const METHODIUS_ANCHORITE_RANGED_IDS = new Set([
    "eq_antimaterielrifle",
    "eq_autocannon",
    "eq_gascenser",
    "eq_heavyflamethrower",
    "eq_puntgun",
    "eq_trenchmortar",
  ]);
  const METHODIUS_ANCHORITE_KIT_IDS = new Set([
    "eq_gasfilters",
    "eq_grandanchorite",
    "eq_hallowedanchorite",
    "eq_holydieselengine",
    "eq_pistonlegs",
    "eq_sacredgeometry",
    "eq_wrathfulcherubface",
  ]);
  const isMethodiusAnchorite =
    factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
    (baseModelId === "md_anchoriteshrine" ||
      (profile.modelId?.trim().toLowerCase() ?? "") ===
        "md_anchoriteshrine_saintmethodius");
  const methodiusAnchoriteHasRangedSwap =
    isMethodiusAnchorite &&
    expanded.some((it) => METHODIUS_ANCHORITE_RANGED_IDS.has(it.itemId.toLowerCase()));

  const effectiveInnateList = (catModel?.innateEquipment ?? [])
    .map((id) => {
      const low = id.toLowerCase();
      if (
        factionId === "fc_hereticlegion_fv_knightsofavarice" &&
        baseModelId === "md_artillerywitch" &&
        low === "eq_infernalbomb"
      ) {
        return "eq_gasbombs";
      }
      return id;
    })
    .filter(
      (id) =>
        !(
          factionId === "fc_hereticlegion_fv_trenchghosts" &&
          baseModelId === "md_anointedheavyinfantry" &&
          id.toLowerCase() === "eq_infernalbrand"
        ) &&
        !(
          methodiusAnchoriteHasRangedSwap &&
          id.toLowerCase() === "eq_catherinewheel"
        )
    );
  for (const innateId of effectiveInnateList) {
    if (seenInnate.has(innateId.toLowerCase())) continue;
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      innateId,
      armById.get(innateId.toLowerCase())
    );
    if (res) {
      expanded.push({
        itemId: res.eq.id,
        name: res.eq.name,
        count: 1,
        resolved: res,
      });
    }
  }

  let armourCount = 0;
  let shieldCount = 0;
  let shieldHasCombo = false;
  let grenadeTypeCount = 0;
  let headgearCount = 0;
  let heavyCount = 0;
  let heldItemCount = 0;
  let heldWeaponCount = 0;
  let totalWeaponCount = 0;
  let rangedWeaponCount = 0;
  let has2HWeapon = false;
  let hasMachineArmour = false;
  let hasTankPalanquin = false;
  let hasTrenchShield = false;

  const nonWeaponCounts = new Map<string, number>();

  // Weapon hand accumulators (for non-Saint standard 2H Ranged + 2H Melee models)
  let rangedWeaponHands = 0;
  let rangedHas2HShieldCombo = false;
  let rangedHasNonCombo2H = false;

  const melee2HWeapons: { cumbersome: boolean; shieldCombo: boolean }[] = [];
  let melee1HHands = 0;

  // Saint 3-arm accumulators
  let saintArmsUsed = 0;
  let saint2HMeleeCount = 0;
  let saintTormentorCount = 0;
  let saintMatchlockCount = 0;

  // Martial Prowess (Mamluk Faris / Sipahi, Mercenaries p. 12):
  // Great Sword loses HEAVY; Jezzail gains ASSAULT and Shield Combo stipulation.
  const hasMartialProwess =
    baseModelId === "md_mamlukfaris" ||
    (profile.modelId?.trim().toLowerCase() ?? "") === "md_sipahi" ||
    (profile.modelId?.trim().toLowerCase() ?? "") === "md_mamlukfaris_mv_sipahi" ||
    (profile.loadout?.abilities ?? []).some(
      (ab) =>
        ab.id.trim().toLowerCase() === "ab_martialprowess" ||
        normText(ab.name) === "martial prowess"
    ) ||
    (profile.abilities ?? []).some(
      (ab) =>
        ab.trim().toLowerCase() === "ab_martialprowess" ||
        normText(ab) === "martial prowess"
    );

  // Kingdom of Alba `Reiver Legacy` (NA p. 18): Shock Troopers can equip & use ONE 2-Handed Melee Weapon as 1-Handed
  const hasReiverLegacy =
    (profile.modelId?.trim().toLowerCase() ?? "") === "md_shocktrooper_alba" ||
    (baseModelId === "md_shocktrooper" &&
      factionId === "fc_newantioch_fv_kingdomofalbaassaultdetachment") ||
    (profile.loadout?.abilities ?? []).some(
      (ab) =>
        ab.id.trim().toLowerCase() === "ab_reiverlegacy" ||
        normText(ab.name) === "reiver legacy"
    ) ||
    (profile.abilities ?? []).some(
      (ab) =>
        ab.trim().toLowerCase() === "ab_reiverlegacy" ||
        normText(ab) === "reiver legacy"
    );
  let reiverLegacy1HUsed = false;

  for (const item of expanded) {
    const { eq, stipulations, keywords } = item.resolved;
    const cat = eq.category.toLowerCase();
    const lowId = eq.id.toLowerCase();
    const isHeld = keywords.includes("HELD");
    const isMartialProwessGreatSword =
      hasMartialProwess &&
      (lowId === "eq_greatsword" ||
        lowId === "eq_greatswordaxe" ||
        lowId === "eq_mamlukgreatsword" ||
        normText(eq.name) === "great sword" ||
        normText(eq.name) === "greatsword" ||
        normText(eq.name) === "great sword axe");
    const isMartialProwessJezzail =
      hasMartialProwess &&
      (lowId === "eq_jezzail" || normText(eq.name) === "jezzail");
    const isHeavy = keywords.includes("HEAVY") && !isMartialProwessGreatSword;
    const isCumbersome =
      keywords.includes("CUMBERSOME") && !hasNegateCumbersome;
    const isShieldCombo =
      hasShieldComboStipulation(stipulations) || isMartialProwessJezzail;
    const isBayonet = lowId === "eq_bayonet";

    // Stipulation check
    const stipCheck = evaluateStipulationEligibility({
      state,
      catalog,
      factionId,
      profile,
      itemCategory: cat,
      itemId: eq.id,
      stipulations,
      unitKeywords: unitKws,
      itemCost: item.resolved.cost,
      itemCurrency: item.resolved.currency,
    });
    if (!stipCheck.eligible && !item.resolved.isStarterInnate) {
      violations.push(`${eq.name}: ${stipCheck.reason}`);
    }

    for (let c = 0; c < item.count; c++) {
      if (isHeavy) heavyCount += 1;
      if (isHeadgearItem(eq, stipulations)) headgearCount += 1;
      if (/machinearmour/i.test(lowId)) hasMachineArmour = true;
      if (lowId === "eq_tankpalanquin") hasTankPalanquin = true;
      if (lowId === "eq_trenchshield") hasTrenchShield = true;
      if (isHeld) heldItemCount += 1;

      if (cat === "armour") {
        armourCount += 1;
      } else if (cat === "shield") {
        shieldCount += 1;
        if (isShieldCombo) shieldHasCombo = true;
      } else if (cat === "grenade") {
        if (c === 0) grenadeTypeCount += 1;
      } else if (cat === "ranged") {
        // Mamluk Faris kit #3 (Jezzail + Pistol + Sword/Axe, Mercenaries p. 12): Pistol fills the 1H melee/sidearm slot
        if (hasMartialProwess && lowId === "eq_pistol") {
          totalWeaponCount += 1;
          melee1HHands += 1;
        } else {
          totalWeaponCount += 1;
          rangedWeaponCount += 1;
          // War Pilgrimage of Saint Methodius (TP p. 16): all Anchorite Ranged Weapons count as 1-Handed on an Anchorite Shrine
          const h =
            isMethodiusAnchorite && METHODIUS_ANCHORITE_RANGED_IDS.has(lowId)
              ? 1
              : eq.hands ?? 1;
          if (h >= 2) has2HWeapon = true;
          if (isHeld) {
            // CRITICAL RAW (Fix #5): A 1H Ranged weapon with HELD (e.g. Bow of Lethe)
            // occupies 1 hand across BOTH Ranged & Melee — do NOT double-count as 2 Ranged hands!
            heldWeaponCount += 1;
            rangedWeaponHands += Math.max(0, h - 1);
          } else {
            rangedWeaponHands += h;
            if (h >= 2) {
              if (isShieldCombo) rangedHas2HShieldCombo = true;
              else rangedHasNonCombo2H = true;
            }
          }
        }

        if (isSaint) {
          saintArmsUsed += 1;
          if (lowId === "eq_tormentorchain") saintTormentorCount += 1;
          else if (lowId === "eq_desidianmatchlock") saintMatchlockCount += 1;
          else {
            violations.push(
              `Desecrated Saint cannot wield ranged weapon ${eq.name}.`
            );
          }
        }
      } else if (cat === "melee") {
        if (!isBayonet) {
          totalWeaponCount += 1;
          const h = eq.hands ?? 1;
          if (h >= 2 && hasReiverLegacy && !reiverLegacy1HUsed) {
            // Reiver Legacy (Alba p. 18): wield one 2H Melee Weapon as a 1H Melee Weapon
            reiverLegacy1HUsed = true;
            melee1HHands += 1;
          } else if (h >= 2) {
            has2HWeapon = true;
            melee2HWeapons.push({
              cumbersome: isCumbersome,
              shieldCombo: isShieldCombo,
            });
          } else if (isHeld) {
            heldWeaponCount += 1;
          } else {
            melee1HHands += 1;
          }

          if (isSaint) {
            saintArmsUsed += 1;
            if (h >= 2) saint2HMeleeCount += 1;
          }
        }
      } else {
        // Equipment / Glory / Special
        const maxPerModel = lowId === "eq_graildevotee" ? 2 : 1;
        const nextCount = (nonWeaponCounts.get(lowId) ?? 0) + 1;
        nonWeaponCounts.set(lowId, nextCount);
        if (nextCount > maxPerModel) {
          violations.push(
            maxPerModel > 1
              ? `Max ${maxPerModel} copies of ${eq.name} per model.`
              : `Duplicate Equipment not allowed: ${eq.name}.`
          );
        }
        if (isSaint && isHeld) {
          // Fix #5: Pride Desecrated Saint carrying Troop Flag (HELD) uses 1 of its 3 arm slots
          saintArmsUsed += 1;
        }
      }
    }
  }

  // Category cap violations
  if (armourCount > 1) {
    violations.push(`Max 1 suit of Armour (${armourCount} equipped).`);
  }
  if (shieldCount > 1) {
    violations.push(`Max 1 Shield (${shieldCount} equipped).`);
  }
  if (hasMachineArmour && hasTrenchShield) {
    violations.push(
      "Machine Armour (Bulky) cannot be combined with a Trench Shield."
    );
  }
  if (hasTankPalanquin && shieldCount > 0) {
    violations.push("Tank Palanquin (Bulky) cannot be combined with a Shield.");
  }
  const hasArmourOfCobar = expanded.some(
    (it) => it.itemId.toLowerCase() === "eq_armourofcobar"
  );
  if (hasArmourOfCobar && shieldCount > 0) {
    violations.push("Armour of Cobar (Weight of Sins) cannot be combined with a Shield.");
  }
  const hasSarcophagusMine = expanded.some(
    (it) => it.itemId.toLowerCase() === "eq_sarcophagusmine"
  );
  if (hasSarcophagusMine) {
    const otherKit = expanded.filter(
      (it) => it.itemId.toLowerCase() !== "eq_sarcophagusmine"
    );
    if (otherKit.length > 0) {
      violations.push(
        "Sarcophagus Mine (Walking Bomb): model cannot have any other Battlekit."
      );
    }
  }
  if (isUnitUpgradePurchased(profile, "ab_abyssalarmour", catalog)) {
    const wearsReinforced = expanded.some(
      (it) => it.itemId.toLowerCase() === "eq_reinforcedarmour"
    );
    if (!wearsReinforced) {
      violations.push(
        "Abyssal Armour upgrade requires the Abyssal Commando to wear Reinforced Armour."
      );
    }
  }
  if (grenadeTypeCount > 1) {
    violations.push(`Max 1 type of Grenade (${grenadeTypeCount} equipped).`);
  }
  if (headgearCount > 1) {
    violations.push(`Max 1 piece of Headgear (${headgearCount} equipped).`);
  }
  if (heavyCount > 1 && !hasStrong) {
    violations.push(`Max 1 HEAVY Battlekit item (${heavyCount} equipped).`);
  }
  if (
    resolveBaseArchetypeModelId(catalog, profile) === "md_yokefiend" &&
    rangedWeaponCount > 1
  ) {
    violations.push(
      `Yoke Fiends may carry at most 1 Ranged Weapon (${rangedWeaponCount} equipped).`
    );
  }
  const hasRestrainingMuzzle = expanded.some(
    (it) => it.itemId.toLowerCase() === "eq_restrainingmuzzle"
  );
  const isUnmuzzledLustYoke =
    !hasRestrainingMuzzle &&
    ((baseModelId === "md_yokefiend" && factionId === COURT_SIN_FACTION_IDS.lust) ||
      (profile.loadout?.abilities ?? []).some(
        (ab) => ab.id.trim().toLowerCase() === "ab_lustful" || normText(ab.name) === "lustful"
      ) ||
      (profile.abilities ?? []).some(
        (ab) => ab.trim().toLowerCase() === "ab_lustful" || normText(ab) === "lustful"
      ));
  if (isUnmuzzledLustYoke && (armourCount > 0 || shieldCount > 0)) {
    violations.push(
      "Lustful (unmuzzled Lust Yoke Fiend) cannot equip Armour or Shields."
    );
  }
  if (isUnitUpgradePurchased(profile, "ab_berserker", catalog) && armourCount > 0) {
    violations.push(
      "Berserker (Éire Rangers) cannot equip Armour (Shields are allowed)."
    );
  }
  if (isUnitUpgradePurchased(profile, "ab_wrathofgod", catalog)) {
    if (rangedWeaponCount > 0) {
      violations.push("Wrath of God cannot equip Ranged Weapons.");
    }
    if (armourCount > 0) {
      violations.push("Wrath of God cannot equip Armour (Shields are allowed).");
    }
  }
  // War Pilgrimage of Saint Methodius: Chaste Order (Stigmatic Nuns must wear Standard Armour) & Anchorite slot caps
  const rawModelForPilgrimCheck = profile.modelId?.trim().toLowerCase() ?? "";
  if (
    factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
    (baseModelId === "md_stigmaticnun" ||
      rawModelForPilgrimCheck === "md_stigmaticnun_saintmethodius")
  ) {
    const wearsStandardArmour = expanded.some(
      (it) => it.itemId.toLowerCase() === "eq_standardarmour"
    );
    if (!wearsStandardArmour) {
      violations.push(
        "Chaste Order (Saint Methodius): Stigmatic Nuns must equip Standard Armour."
      );
    }
  }
  if (isMethodiusAnchorite) {
    let anchoriteRangedCount = 0;
    let anchoriteKitCount = 0;
    let hasExplicitCatherineWheel = false;
    for (const it of expanded) {
      const lid = it.itemId.toLowerCase();
      if (METHODIUS_ANCHORITE_RANGED_IDS.has(lid)) anchoriteRangedCount += it.count;
      if (METHODIUS_ANCHORITE_KIT_IDS.has(lid)) anchoriteKitCount += it.count;
      if (
        lid === "eq_catherinewheel" &&
        (profile.loadout?.equipment ?? []).some(
          (e) => e.id.trim().toLowerCase() === "eq_catherinewheel"
        )
      ) {
        hasExplicitCatherineWheel = true;
      }
    }
    if (anchoriteRangedCount > 1) {
      violations.push(
        `Anchorite Shrine may equip at most 1 Anchorite Ranged Weapon (${anchoriteRangedCount} equipped).`
      );
    }
    if (anchoriteRangedCount > 0 && hasExplicitCatherineWheel) {
      violations.push(
        "Anchorite Ranged Weapon replaces Catherine Wheel (cannot keep both)."
      );
    }
    if (anchoriteKitCount > 2) {
      violations.push(
        `Anchorite Shrine may equip at most 2 Anchorite Battlekit items (${anchoriteKitCount} equipped).`
      );
    }
  }
  // Knights of Saint Lazarus `Knightly Order` (PSA p. 41): Leper-Knights must wear a suit of Armour (including Ragged Vestments)
  if (
    (baseModelId === "md_leperknight" || rawModelForPilgrimCheck === "md_leperknight") &&
    armourCount < 1
  ) {
    violations.push(
      "Knightly Order (Saint Lazarus): Leper-Knight must wear a suit of Armour."
    );
  }

  let rangedHandsUsed = 0;
  let meleeHandsUsed = 0;

  // Homunculus Human Hands + Additional Arm: +1 Ranged & +1 Melee hand capacity (Sultanate Compendium p. 25)
  const upgradeList = profile.loadout?.upgrades ?? [];
  const hasHumanHandsFormula = upgradeList.some(
    (u) =>
      u.id.trim().toLowerCase() === "up_alchemicalformulae_humanhands" ||
      normText(u.name) === "human hands"
  );
  const hasAdditionalArmFormula = upgradeList.some(
    (u) =>
      u.id.trim().toLowerCase() === "up_alchemicalformulae_additionalarm" ||
      normText(u.name) === "additional arm"
  );
  const standardHandsMax =
    hasHumanHandsFormula && hasAdditionalArmFormula ? 3 : 2;

  if (isSaint) {
    if (saint2HMeleeCount > 1) {
      violations.push(
        "Desecrated Saint may carry at most one 2-Handed Melee Weapon."
      );
    }
    if (saintTormentorCount > 1) {
      violations.push(
        "Desecrated Saint may carry at most one Tormentor Chain."
      );
    }
    if (saintMatchlockCount > 1) {
      violations.push(
        "Desecrated Saint may carry at most one Desidian Matchlock."
      );
    }
    if (saintArmsUsed > 3) {
      violations.push(
        `Desecrated Saint exceeds 3 arm slots (${saintArmsUsed}/3 used).`
      );
    }
    meleeHandsUsed = saintArmsUsed;
    rangedHandsUsed = saintTormentorCount + saintMatchlockCount;
  } else {
    // Standard 2H Ranged + 2H Melee hand model
    // 1. Permanent hands (HELD items + Shield)
    const shieldHand = shieldCount > 0 ? 1 : 0;

    // Fix #5: HELD bans 2-Handed weapons and Weapon + Shield combos on standard models
    if (heldItemCount > 0) {
      if (has2HWeapon) {
        violations.push(
          "HELD Battlekit prohibits equipping any 2-Handed Weapons."
        );
      }
      if (totalWeaponCount > 0 && shieldCount > 0) {
        violations.push(
          "HELD Battlekit prohibits carrying both a Weapon and a Shield."
        );
      }
    }

    // 2. Ranged Hands
    let effRangedShieldHand = shieldHand;
    if (
      shieldHand > 0 &&
      shieldHasCombo &&
      rangedHas2HShieldCombo &&
      !rangedHasNonCombo2H &&
      rangedWeaponHands === 2 &&
      heldItemCount === 0
    ) {
      // Shield Combo: 2H Shield-Combo Ranged weapon + Shield Combo Shield shares the 2 hands
      effRangedShieldHand = 0;
    } else if (shieldHand > 0 && (rangedHasNonCombo2H || (rangedHas2HShieldCombo && !shieldHasCombo))) {
      violations.push(
        "Cannot pair a 2-Handed Ranged Weapon with a Shield without Shield Combo on both."
      );
    }
    rangedHandsUsed = heldItemCount + effRangedShieldHand + rangedWeaponHands;

    // 3. Melee Hands (STRONG lets ONE non-CUMBERSOME 2H Melee weapon use 1 hand when no HELD ban applies)
    let strongDiscountUsed = false;
    let melee2HHandsTotal = 0;
    let meleeHasCombo2H = false;
    let meleeHasNonCombo2H = false;

    for (const m2 of melee2HWeapons) {
      if (
        hasStrong &&
        !strongDiscountUsed &&
        !m2.cumbersome &&
        heldItemCount === 0
      ) {
        melee2HHandsTotal += 1;
        strongDiscountUsed = true;
      } else {
        melee2HHandsTotal += 2;
        if (m2.shieldCombo) meleeHasCombo2H = true;
        else meleeHasNonCombo2H = true;
      }
    }

    let effMeleeShieldHand = shieldHand;
    if (
      shieldHand > 0 &&
      shieldHasCombo &&
      meleeHasCombo2H &&
      !meleeHasNonCombo2H &&
      melee2HHandsTotal === 2 &&
      melee1HHands === 0 &&
      heldItemCount === 0
    ) {
      effMeleeShieldHand = 0;
    } else if (
      shieldHand > 0 &&
      melee2HHandsTotal >= 2 &&
      (meleeHasNonCombo2H || !shieldHasCombo)
    ) {
      violations.push(
        "Cannot pair a 2-Handed Melee Weapon with a Shield without Shield Combo (or STRONG non-CUMBERSOME)."
      );
    }

    meleeHandsUsed =
      heldItemCount + effMeleeShieldHand + melee1HHands + melee2HHandsTotal;

    if (rangedHandsUsed > standardHandsMax) {
      violations.push(
        `Exceeds ${standardHandsMax} Ranged hands (${rangedHandsUsed}/${standardHandsMax} hands used).`
      );
    }
    if (meleeHandsUsed > standardHandsMax) {
      violations.push(
        `Exceeds ${standardHandsMax} Melee hands (${meleeHandsUsed}/${standardHandsMax} hands used).`
      );
    }
  }

  // Art of Assassination (Assassins of Alamut p. 17):
  // Max 1 Art of Assassination ability per Assassin/Master Assassin, and no duplicate across the Warband.
  const ART_OF_ASSASSINATION_IDS = new Set([
    "up_hallucinogendisguise",
    "up_mirageoftime",
    "up_secretpaths",
    "up_thunderboltofalamut",
  ]);
  const unitArtIds = Array.from(
    new Set(
      [
        ...(profile.loadout?.upgrades ?? []).map((u) => u.id.trim().toLowerCase()),
        ...(profile.purchasedUpgrades ?? []).map((u) => u.trim().toLowerCase()),
      ].filter((id) => ART_OF_ASSASSINATION_IDS.has(id))
    )
  );
  if (unitArtIds.length > 0) {
    const artBaseId = resolveBaseArchetypeModelId(catalog, profile);
    const rawMidLow = (profile.modelId ?? "").trim().toLowerCase();
    const isAssassinModel =
      artBaseId === "md_sultanateassassin" ||
      artBaseId === "md_masterassassin" ||
      rawMidLow === "md_sultanateassassin" ||
      rawMidLow === "md_masterassassin" ||
      rawMidLow === "md_sultanateassassin_mv_masterassassin";
    if (!isAssassinModel) {
      violations.push(
        "Art of Assassination abilities can only be taken by a Sultanate Assassin or Master Assassin."
      );
    }
    if (unitArtIds.length > 1) {
      violations.push(
        `Each Assassin may have at most 1 Art of Assassination ability (has ${unitArtIds.length}).`
      );
    }
    if (state) {
      const sideProfiles = state.rosters[profile.side]?.profiles ?? [];
      for (const artId of unitArtIds) {
        const dup = sideProfiles.find(
          (other) =>
            other.id !== profile.id &&
            ((other.loadout?.upgrades ?? []).some(
              (u) => u.id.trim().toLowerCase() === artId
            ) ||
              (other.purchasedUpgrades ?? []).some(
                (u) => u.trim().toLowerCase() === artId
              ))
        );
        if (dup) {
          violations.push(
            `Art of Assassination ability "${artId}" is already taken by [${dup.code}] (must be unique across the Warband).`
          );
        }
      }
    }
  }

  return {
    valid: sandboxOverride || violations.length === 0,
    sandboxOverride,
    isDesecratedSaint: isSaint,
    rangedHandsUsed,
    rangedHandsMax: isSaint ? 1 : standardHandsMax,
    meleeHandsUsed,
    meleeHandsMax: isSaint ? 3 : standardHandsMax,
    saintArmsUsed,
    saintArmsMax: 3,
    armourCount,
    shieldCount,
    grenadeTypeCount,
    headgearCount,
    heavyCount,
    violations,
  };
}

/* ============================================================================
 * Faction Armoury Picker, Goetic Power Picker & Unit-Entry Upgrade Picker
 * ========================================================================== */

export function resolveUnitArmouryChoices(input: {
  state: MatchState | null | undefined;
  catalog: RulesetCatalog;
  factionId: string | null;
  profile: UnitProfile;
  sandboxOverride?: boolean;
  includeAllCatalogItems?: boolean;
}): ResolvedArmouryOption[] {
  const { state, catalog, factionId, profile } = input;
  const sandboxOverride = Boolean(
    input.sandboxOverride ?? profile.sandboxLoadoutOverride
  );
  const effectiveFilterFid =
    sandboxOverride && input.includeAllCatalogItems ? "__all__" : factionId;
  const entries = resolveMergedFactionArmouryEntries(
    catalog,
    effectiveFilterFid
  );
  const unitKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    factionId,
    profile
  );

  const curEquip = profile.loadout?.equipment ?? [];
  const countMap = new Map<string, number>();
  for (const ref of curEquip) {
    const k = ref.id.trim().toLowerCase();
    countMap.set(k, (countMap.get(k) ?? 0) + Math.max(1, ref.count ?? 1));
  }
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  for (const innId of catModel?.innateEquipment ?? []) {
    const k = innId.toLowerCase();
    if (!countMap.has(k)) countMap.set(k, 1);
  }

  // Ensure any innate item on the unit also shows up in the list
  const entryMap = new Map<string, CatalogArmouryEntry>();
  for (const e of entries) {
    entryMap.set(e.itemId.toLowerCase(), e);
  }
  for (const innId of catModel?.innateEquipment ?? []) {
    const low = innId.toLowerCase();
    if (!entryMap.has(low) && catalog.equipment[innId]) {
      const eq = catalog.equipment[innId];
      entryMap.set(low, {
        itemId: eq.id,
        name: eq.name,
        category: eq.category,
        cost: 0,
        currency: null,
        stipulations: eq.stipulations ?? [],
      });
    }
  }

  const out: ResolvedArmouryOption[] = [];

  for (const armEntry of entryMap.values()) {
    const resolved = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      armEntry.itemId,
      armEntry
    );
    if (!resolved) continue;
    const { eq } = resolved;
    const lowId = eq.id.toLowerCase();
    const equippedCount = countMap.get(lowId) ?? 0;

    const stipEval = evaluateStipulationEligibility({
      state,
      catalog,
      factionId,
      profile,
      itemCategory: eq.category.toLowerCase(),
      itemId: eq.id,
      stipulations: resolved.stipulations,
      unitKeywords: unitKws,
      itemCost: resolved.cost,
      itemCurrency: resolved.currency,
    });

    // Simulate adding +1 copy of this item to check hand/slot legality
    const simEquip: UnitLoadoutEquipmentRef[] = curEquip.map((r) => ({ ...r }));
    const existingRef = simEquip.find(
      (r) => r.id.trim().toLowerCase() === lowId
    );
    if (existingRef) {
      existingRef.count = Math.max(1, existingRef.count ?? 1) + 1;
    } else {
      simEquip.push({ id: eq.id, name: eq.name, count: 1 });
    }

    const simReport = validateUnitLoadout({
      state,
      catalog,
      factionId,
      profile,
      equipmentList: simEquip,
      sandboxOverride: false,
    });

    const isEligible = resolved.isStarterInnate || stipEval.eligible;
    const canEquipWithoutOverride =
      !resolved.isStarterInnate &&
      isEligible &&
      simReport.violations.length === 0;
    const lockReason = resolved.isStarterInnate
      ? "Innate Battlekit (always equipped)"
      : !stipEval.eligible
      ? stipEval.reason
      : simReport.violations[0] ?? null;

    let rangeLabel: string | null = eq.range ?? null;
    if (!rangeLabel) {
      if (eq.rangeInches === "melee") rangeLabel = "Melee";
      else if (typeof eq.rangeInches === "number")
        rangeLabel = `${eq.rangeInches}"`;
    }

    out.push({
      itemId: eq.id,
      name: eq.name,
      category: eq.category,
      equipType: eq.equipType ?? eq.type ?? "Equipment",
      hands: eq.hands ?? null,
      rangeLabel,
      rangeInches: eq.rangeInches,
      meleeCapable: Boolean(eq.meleeCapable),
      cost: resolved.cost,
      currency: resolved.currency,
      limit: resolved.limit,
      stipulations: resolved.stipulations,
      keywords: resolved.keywords,
      modifiers: resolved.modifiers,
      rulesText: eq.rulesText,
      isStarterInnate: resolved.isStarterInnate,
      isEligibleForUnit: sandboxOverride || isEligible,
      ineligibleReason: stipEval.reason,
      canEquipNow: sandboxOverride ? !resolved.isStarterInnate : canEquipWithoutOverride,
      equipLockReason: lockReason,
      equippedCount,
    });
  }

  const catOrder: Record<string, number> = {
    ranged: 1,
    melee: 2,
    grenade: 3,
    shield: 4,
    armour: 5,
    equipment: 6,
    glory: 7,
  };
  return out.sort(
    (a, b) =>
      (catOrder[a.category] ?? 9) - (catOrder[b.category] ?? 9) ||
      a.name.localeCompare(b.name)
  );
}

export interface ResolvedGoeticOption {
  id: string;
  name: string;
  powerKind: "spell" | "ability" | "upgrade";
  cost: number | null;
  currency: RulesCurrency | null;
  sinCost: string | null;
  stipulations: string[];
  rulesText: string;
  isInnate: boolean;
  isEquipped: boolean;
  canEquipNow: boolean;
  lockReason: string | null;
}

export function resolveUnitGoeticSlotsAndChoices(input: {
  state: MatchState | null | undefined;
  catalog: RulesetCatalog;
  factionId: string | null;
  profile: UnitProfile;
  sandboxOverride?: boolean;
}): {
  maxPurchasableSlots: number;
  usedPurchasableSlots: number;
  options: ResolvedGoeticOption[];
} {
  const { state, catalog, factionId, profile } = input;
  const sandboxOverride = Boolean(
    input.sandboxOverride ?? profile.sandboxLoadoutOverride
  );
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const unitKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    factionId,
    profile
  );

  // Determine variant-aware Goetic Slot cap (Fix #4)
  let maxSlots = catModel?.goeticSlots ?? 0;
  if (factionId && catModel?.variantOverrides?.[factionId]?.goeticSlots != null) {
    maxSlots = catModel.variantOverrides[factionId].goeticSlots!;
  }
  // Sloth Witch Knight -> Hell Knights get 2 purchasable Goetic slots
  if (
    baseId === "md_hellknight" &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
  ) {
    maxSlots = Math.max(maxSlots, 2);
  }
  // Gluttony Pit Locust -> 1 slot for Eater of the Flesh
  const isGluttonyLocust =
    baseId === "md_pitlocust" &&
    factionId ===
      "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony";
  if (isGluttonyLocust) {
    maxSlots = Math.max(maxSlots, 1);
  }
  // Gluttony Sin Eater -> 1 Goetic slot
  if (isPromotedGluttonySinEater(catalog, factionId, profile)) {
    maxSlots = Math.max(maxSlots, 1);
  }
  // Greed's first Goetic Warlock -> +1 additional Goetic slot
  if (isFirstPromotedGreedWarlock(state, catalog, factionId, profile)) {
    maxSlots = Math.max(maxSlots, 1);
  }
  // Lust Desecrated Saint -> eligible for Lance of Asmoday
  const isLustSaint =
    isDesecratedSaintProfile(catalog, profile) &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust";
  if (isLustSaint) {
    maxSlots = Math.max(maxSlots, 1);
  }

  // Koraktor, the Great Tome of Hell (Rulebook p. 71): +1 Goetic slot & cross-Sin / stipulation bypass on Sorcerer
  const hasKoraktor =
    baseId === "md_sorcerer" &&
    ((profile.loadout?.equipment ?? []).some(
      (e) =>
        e.id.trim().toLowerCase() === "eq_koraktorthegreattomeofhell" ||
        normText(e.name).startsWith("koraktor")
    ) ||
      (profile.equipment ?? []).some(
        (e) =>
          e.trim().toLowerCase() === "eq_koraktorthegreattomeofhell" ||
          normText(e).startsWith("koraktor")
      ));
  if (hasKoraktor) {
    maxSlots += 1;
  }

  // Gifted Familiar (Diabolic Circle Patron Skill, Rulebook p. 46): +1 Goetic Power slot even from 0
  const hasGiftedFamiliar = unitHasGiftedFamiliar(profile, catalog);
  if (hasGiftedFamiliar) {
    maxSlots += 1;
  }

  const innateSet = new Set<string>(
    (catModel?.innatePowers ?? []).map((p) => p.toLowerCase())
  );
  if (baseId === "md_goeticwarlock") {
    innateSet.add("up_goeticportal");
    innateSet.add("up_necroticgaze");
  }
  // Craven Vassalage (Pledged to Moloch, Court p. 31): innate Burning Inferno (0 slots used)
  if (resolveCravenVassalagePledge(profile, catalog) === "moloch") {
    innateSet.add("up_goetic_burninginferno");
  }

  const equippedSet = new Set<string>(innateSet);
  for (const up of profile.loadout?.upgrades ?? []) {
    const resolvedUp = resolveCatalogUpgrade(catalog, up.id);
    const low = (resolvedUp?.id ?? up.id.trim()).toLowerCase();
    if (!PAID_UNIT_UPGRADE_ID_SET.has(low)) {
      equippedSet.add(low);
    }
  }

  let usedPurchasable = 0;
  for (const eqId of equippedSet) {
    if (!innateSet.has(eqId) && catalog.upgrades[eqId]) {
      usedPurchasable += 1;
    }
  }

  const isCourtLineage =
    factionInheritsFrom(
      catalog,
      factionId,
      "fc_courtofthesevenheadedserpent"
    ) ||
    unitKws.has("THE COURT") ||
    baseId === "md_goeticwarlock" ||
    hasGiftedFamiliar;

  if (!isCourtLineage && !sandboxOverride && equippedSet.size === 0) {
    return {
      maxPurchasableSlots: 0,
      usedPurchasableSlots: 0,
      options: [],
    };
  }

  const ancestrySet = new Set<string>(
    getFactionAncestryChain(catalog, factionId)
  );
  if (isCourtLineage) {
    ancestrySet.add("fc_courtofthesevenheadedserpent");
  }

  // Pre-count how many currently equipped non-innate Court powers rely on Koraktor's cross-Sin / stipulation bypass
  let koraktorExceptionsUsed = 0;
  if (hasKoraktor) {
    for (const eqId of equippedSet) {
      if (innateSet.has(eqId)) continue;
      const entry = catalog.upgrades[eqId];
      if (!entry || entry.id === "up_shroudofbalak") continue;
      const inNormalFaction =
        !entry.factionId || ancestrySet.has(entry.factionId);
      const normalStip = evaluateStipulationEligibility({
        state,
        catalog,
        factionId,
        profile,
        itemCategory: "upgrade",
        itemId: entry.id,
        stipulations: entry.stipulations ?? [],
        unitKeywords: unitKws,
        isGoetic: true,
      });
      if (!inNormalFaction || !normalStip.eligible) {
        koraktorExceptionsUsed += 1;
      }
    }
  }

  const options: ResolvedGoeticOption[] = [];
  for (const entry of Object.values(catalog.upgrades)) {
    // Skip duplicate non-power equipment shadow entry `up_shroudofbalak` (Shroud of Balak is Battlekit Equipment)
    if (entry.id === "up_shroudofbalak") continue;

    const lowId = entry.id.toLowerCase();
    const isInnate = innateSet.has(lowId);
    const isEquipped = equippedSet.has(lowId);

    // Faction scoping: Base Court powers + active Deadly Sin powers (or any Court Sin with Koraktor / Sandbox Override)
    const powerFid = entry.factionId;
    const isAnyCourtPower =
      !powerFid ||
      powerFid === COURT_BASE_FACTION_ID ||
      factionInheritsFrom(catalog, powerFid, COURT_BASE_FACTION_ID);
    const inNormalFaction = !powerFid || ancestrySet.has(powerFid);
    const inFaction =
      isInnate ||
      isEquipped ||
      sandboxOverride ||
      inNormalFaction ||
      (hasKoraktor && isAnyCourtPower && entry.cost !== null) ||
      (baseId === "md_goeticwarlock" &&
        (entry.stipulations ?? []).some((s) => /goetic warlock/i.test(s)));

    if (!inFaction) continue;

    const stipEval = evaluateStipulationEligibility({
      state,
      catalog,
      factionId,
      profile,
      itemCategory: "upgrade",
      itemId: entry.id,
      stipulations: entry.stipulations ?? [],
      unitKeywords: unitKws,
      isGoetic: true,
    });

    const needsKoraktorBypass =
      !isInnate && (!inNormalFaction || !stipEval.eligible);
    const koraktorAllows =
      hasKoraktor &&
      isAnyCourtPower &&
      entry.cost !== null &&
      needsKoraktorBypass &&
      (isEquipped ? koraktorExceptionsUsed <= 1 : koraktorExceptionsUsed < 1);

    const gluttonyLocustBlocked =
      isGluttonyLocust && lowId !== "up_eateroftheflesh";
    const slotsFull = !isEquipped && usedPurchasable >= maxSlots;
    const zeroCostInnateOtherUnit =
      !isInnate && entry.cost === null && !sandboxOverride;
    const effectiveStipEligible =
      stipEval.eligible ||
      koraktorAllows ||
      (hasGiftedFamiliar &&
        inNormalFaction &&
        isAnyCourtPower &&
        entry.cost !== null);

    let lockReason: string | null = null;
    if (isInnate) lockReason = "Innate Goetic Power";
    else if (zeroCostInnateOtherUnit)
      lockReason = "Innate-only power for specific unit";
    else if (gluttonyLocustBlocked)
      lockReason = "Gluttony Pit Locusts can only take Eater of the Flesh.";
    else if (!effectiveStipEligible)
      lockReason =
        hasKoraktor && needsKoraktorBypass && koraktorExceptionsUsed >= 1
          ? "Koraktor allows at most 1 cross-Sin / bypassed-stipulation Goetic Power."
          : stipEval.reason;
    else if (slotsFull)
      lockReason = `Goetic slots full (${usedPurchasable}/${maxSlots}).`;

    const canEquipNow = sandboxOverride
      ? !isInnate
      : !isInnate &&
        !zeroCostInnateOtherUnit &&
        !gluttonyLocustBlocked &&
        effectiveStipEligible &&
        (isEquipped || !slotsFull);

    options.push({
      id: entry.id,
      name: entry.name,
      powerKind: entry.powerKind ?? "upgrade",
      cost: isInnate ? 0 : entry.cost ?? null,
      currency: entry.currency ?? null,
      sinCost: entry.sinCost ?? null,
      stipulations: entry.stipulations ?? [],
      rulesText: entry.rulesText,
      isInnate,
      isEquipped,
      canEquipNow,
      lockReason,
    });
  }

  options.sort(
    (a, b) =>
      Number(b.isInnate) - Number(a.isInnate) ||
      Number(b.isEquipped) - Number(a.isEquipped) ||
      a.name.localeCompare(b.name)
  );

  return {
    maxPurchasableSlots: maxSlots,
    usedPurchasableSlots: usedPurchasable,
    options,
  };
}

export interface ResolvedUnitEntryUpgradeOption {
  def: UnitEntryUpgradeDef;
  isEquipped: boolean;
}

export function resolveAvailableUnitEntryUpgrades(
  catalog: RulesetCatalog,
  factionId: string | null,
  profile: UnitProfile,
  sandboxOverride = false
): ResolvedUnitEntryUpgradeOption[] {
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const out: ResolvedUnitEntryUpgradeOption[] = [];

  for (const def of PAID_UNIT_ENTRY_UPGRADES) {
    const rawId = profile.modelId?.trim().toLowerCase() ?? null;
    const modelMatches = Boolean(
      (baseId && def.forBaseModelIds.includes(baseId)) ||
        (rawId && def.forBaseModelIds.includes(rawId)) ||
        (def.allowEliteInRequiredFaction &&
          ((profile.keywords ?? []).some((k) => k.trim().toUpperCase() === "ELITE") ||
            (resolveCatalogModel(catalog, profile.modelId)?.keywords ?? []).some(
              (k) => k.trim().toUpperCase() === "ELITE"
            )))
    );
    if (!modelMatches) continue;
    const equipped = isUnitUpgradePurchased(profile, def.id, catalog);
    const isTenthPlagueNunOnly =
      def.id === "ab_zealotstrength" &&
      (baseId === "md_stigmaticnun" ||
        rawId === "md_stigmaticnun" ||
        rawId === "md_stigmaticnun_processionofthesacredaffliction" ||
        rawId === "md_stigmaticnun_saintmethodius");
    const factionMatches =
      (!isTenthPlagueNunOnly ||
        factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague") &&
      (!def.requiredFactionId ||
        def.requiredFactionId === factionId ||
        Boolean(
          def.allowDescendants &&
            factionId &&
            factionInheritsFrom(catalog, factionId, def.requiredFactionId)
        )) &&
      (!def.excludedFactionIds ||
        !factionId ||
        !def.excludedFactionIds.some(
          (exId) =>
            exId === factionId ||
            Boolean(
              def.allowDescendants &&
                factionInheritsFrom(catalog, factionId, exId)
            )
        ));

    if (equipped || sandboxOverride || factionMatches) {
      out.push({ def, isEquipped: equipped });
    }
  }
  return out;
}

/* ============================================================================
 * Dynamic Weregild, Effective Combat Stats & Derived Profile Recomputer
 * ========================================================================== */

export interface RecomputedUnitLoadoutMetrics {
  costDucats: number;
  costGlory: number;
  rangedDice: number | null;
  meleeDice: number | null;
  armour: number;
  move: number;
  fly: boolean;
  keywords: string[];
  keywordRefs: UnitLoadoutEntryRef[];
  auras: AuraSpec[];
}

export function computeUnitWeregildAndStats(input: {
  state: MatchState | null | undefined;
  ruleset: RulesetConstants;
  factionId: string | null;
  profile: UnitProfile;
  recomputeFromCatalog?: boolean;
}): RecomputedUnitLoadoutMetrics {
  const { state, ruleset, factionId, profile } = input;
  const preserveExportedStats = Boolean(
    !input.recomputeFromCatalog && profile.stats !== undefined
  );
  const { catalog } = ruleset;
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const isSaint = isDesecratedSaintProfile(catalog, profile);

  let costDucats = 0;
  let costGlory = 0;

  const addCost = (val: number | null | undefined, curr: RulesCurrency | null | undefined) => {
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) return;
    if (curr === "glory") costGlory += Math.round(val);
    else costDucats += Math.round(val);
  };

  // 1. Base Recruitment Cost (respecting Variant Overrides + Gluttony Sin Eater / Greed 1st Warlock)
  if (isPromotedGluttonySinEater(catalog, factionId, profile)) {
    addCost(140, "ducats");
  } else if (isFirstPromotedGreedWarlock(state, catalog, factionId, profile)) {
    addCost(100, "ducats");
  } else if (catModel) {
    const vo = factionId ? catModel.variantOverrides?.[factionId] : undefined;
    let baseCost = vo?.cost !== undefined ? vo.cost : catModel.cost;
    const baseCurr = vo?.currency !== undefined ? vo.currency : catModel.currency;
    // The Drowned Choir `A Wretched Chorus` (HNR p. 36): Wretched cost 30D (+5D over 25D base)
    if (
      factionId ===
        "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir" &&
      baseId === "md_wretchedheretic" &&
      baseCurr === "ducats"
    ) {
      baseCost = 30;
    }
    // Cavalcade of the Tenth Plague `Stolen Communicants` (TP p. 14): Communicants cost 5 Glory (0 Ducats)
    if (
      factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague" &&
      baseId === "md_communicant"
    ) {
      addCost(5, "glory");
    } else {
      addCost(baseCost, baseCurr);
    }
  }

  // 2. Equipped Battlekit Costs & Armour Calculation (never double-counting innate armour)
  const mergedArm = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));

  const methodiusAnchoriteHasRanged =
    factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
    (baseId === "md_anchoriteshrine" ||
      (profile.modelId?.trim().toLowerCase() ?? "") ===
        "md_anchoriteshrine_saintmethodius") &&
    (profile.loadout?.equipment ?? []).some((e) => {
      const lid = e.id.trim().toLowerCase();
      return (
        lid === "eq_antimaterielrifle" ||
        lid === "eq_autocannon" ||
        lid === "eq_gascenser" ||
        lid === "eq_heavyflamethrower" ||
        lid === "eq_puntgun" ||
        lid === "eq_trenchmortar" ||
        lid === "eq_trenchmortaranchoritebattlekit"
      );
    });

  const innateEquipIds = new Set(
    (catModel?.innateEquipment ?? [])
      .map((id) => {
        const low = id.toLowerCase();
        if (
          factionId === "fc_hereticlegion_fv_knightsofavarice" &&
          baseId === "md_artillerywitch" &&
          low === "eq_infernalbomb"
        ) {
          return "eq_gasbombs";
        }
        return low;
      })
      .filter(
        (id) =>
          !(
            factionId === "fc_hereticlegion_fv_trenchghosts" &&
            baseId === "md_anointedheavyinfantry" &&
            id === "eq_infernalbrand"
          ) &&
          !(methodiusAnchoriteHasRanged && id === "eq_catherinewheel")
      )
  );
  // Base intrinsic armour when innate equipment armour is stripped
  let intrinsicArmour = catModel?.armour ?? profile.stats?.armour ?? profile.armour ?? 0;
  if (
    isSaint &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust"
  ) {
    intrinsicArmour = -2;
  }
  for (const innId of innateEquipIds) {
    const innEq = catalog.equipment[innId];
    if (!innEq) continue;
    const innCat = innEq.category.toLowerCase();
    if (innCat !== "armour" && innCat !== "shield") continue;
    const m = (innEq.keywords ?? []).join(" ").match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
    if (m) {
      const val = Number.parseInt(m[1], 10);
      if (val < 0) {
        // Model's printed `armour` already includes its innate armour piece (e.g. Hell Knight -2, Mercenaries p. 5)
        intrinsicArmour = Math.min(0, intrinsicArmour - val);
      }
    }
  }

  let gearArmourMod = 0;
  const activeEquipIds = new Set<string>(innateEquipIds);
  for (const ref of profile.loadout?.equipment ?? []) {
    const lowId = ref.id.trim().toLowerCase();
    activeEquipIds.add(lowId);
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      ref.id,
      armById.get(lowId)
    );
    if (!res) continue;
    const count = Math.max(1, Math.round(ref.count ?? 1));
    if (!res.isStarterInnate) {
      addCost((res.cost ?? 0) * count, res.currency);
    }
  }

  for (const lowId of activeEquipIds) {
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      lowId,
      armById.get(lowId)
    );
    if (!res) continue;
    const cat = res.eq.category.toLowerCase();
    if (cat === "armour" || cat === "shield") {
      const m = res.keywords
        .join(" ")
        .match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
      if (m) {
        gearArmourMod += Number.parseInt(m[1], 10);
      }
    }
    // Pride Saint Cloak of the Morningstar replaces Saint's -3 armour with Cloak modifier
    if (isSaint && lowId === "eq_cloakofthemorningstar") {
      intrinsicArmour = 0;
      const m = `${res.keywords.join(" ")} ${res.eq.rulesText}`.match(
        /(-?\d+)\s+INJURY\s+MODIFIER/i
      );
      if (m && gearArmourMod === 0) {
        gearArmourMod += Number.parseInt(m[1], 10);
      }
    }
  }

  const rawArmour = intrinsicArmour + gearArmourMod;
  const catalogCappedArmour = Math.max(ruleset.dice.armourCap, rawArmour);
  const cappedDisplayArmour =
    preserveExportedStats && typeof profile.stats?.armour === "number"
      ? Math.max(ruleset.dice.armourCap, profile.stats.armour)
      : catalogCappedArmour;

  // 3. Goetic Power & Paid Unit-Entry Upgrade Costs
  const innatePowers = new Set(
    (catModel?.innatePowers ?? []).map((p) => p.toLowerCase())
  );
  for (const upRef of profile.loadout?.upgrades ?? []) {
    const lowId = upRef.id.trim().toLowerCase();
    if (PAID_UNIT_UPGRADE_ID_SET.has(lowId)) continue;
    const upEntry = resolveCatalogUpgrade(catalog, upRef.id);
    const canonLow = (upEntry?.id ?? lowId).toLowerCase();
    if (innatePowers.has(canonLow)) continue;
    if (upEntry) {
      addCost(upEntry.cost, upEntry.currency);
    }
  }
  for (const paidDef of PAID_UNIT_ENTRY_UPGRADES) {
    if (isUnitUpgradePurchased(profile, paidDef.id, catalog)) {
      addCost(paidDef.cost, paidDef.currency);
    }
  }

  // 4. Effective Ranged / Melee Stats (Preserve exported campaign stats; apply Sloth Witch Knight when recomputing)
  let rangedDice =
    catModel !== undefined
      ? catModel.rangedDice ?? null
      : profile.stats?.rangedDice ?? profile.rangedDice ?? null;
  let meleeDice =
    catModel !== undefined
      ? catModel.meleeDice ?? null
      : profile.stats?.meleeDice ?? profile.meleeDice ?? null;

  if (factionId && catModel?.variantOverrides?.[factionId]) {
    const vo = catModel.variantOverrides[factionId];
    if (vo.rangedDice !== undefined) rangedDice = vo.rangedDice;
    if (vo.meleeDice !== undefined) meleeDice = vo.meleeDice;
  }
  if (
    baseId === "md_hellknight" &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
  ) {
    rangedDice = 1;
  }
  if (
    (catModel?.id === "md_ravenous" || catModel?.id === "md_grailthrall_cradle_hunger") &&
    meleeDice === null
  ) {
    meleeDice = 0;
  }
  const hasLeechGrip = (profile.loadout?.upgrades ?? []).some(
    (u) => u.id.trim().toLowerCase() === "up_strain_leechgrip" || normText(u.name) === "leech grip"
  );
  if (hasLeechGrip && (meleeDice === null || meleeDice < 0)) {
    meleeDice = 0;
  }

  if (
    baseId === "md_mechanisedheavyinfantry" &&
    factionId === "fc_newantioch_fv_kingdomofalbaassaultdetachment"
  ) {
    rangedDice = 0;
    meleeDice = 1;
  }
  if (activeEquipIds.has("eq_anfarrowarriorscrown") && meleeDice !== null) {
    meleeDice += 1;
  }
  if (
    baseId === "md_trenchdogsoftheredbrigade" &&
    isUnitUpgradePurchased(profile, "ab_attackdog", catalog) &&
    meleeDice !== null
  ) {
    meleeDice += 1;
  }

  // The Drowned Choir `A Wretched Chorus` (HNR p. 36): base Melee is +0D instead of -1D (TC baked-stat safe)
  if (
    factionId ===
      "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir" &&
    baseId === "md_wretchedheretic" &&
    (meleeDice === null || meleeDice < 0)
  ) {
    meleeDice = 0;
  }

  // Heretic Legionnaire (HL p. 10) & Heretic Raider Legionnaire (HNR p. 27): +1D Ranged OR Melee (0 -> +1, never double-dipping TC baked stats)
  const hasTrooperLegionnaire =
    baseId === "md_heretictrooper" &&
    isUnitUpgradePurchased(profile, "up_heretictrooper_hereticlegionnaire", catalog);
  const hasRaiderLegionnaire =
    baseId === "md_hereticraiders" &&
    isUnitUpgradePurchased(profile, "up_hereticraider_legionnaire", catalog);
  if (hasTrooperLegionnaire || hasRaiderLegionnaire) {
    const legTokens = [
      ...(profile.purchasedUpgrades ?? []),
      ...(profile.loadout?.upgrades ?? []).map((u) => `${u.id} ${u.name}`),
      ...(profile.loadout?.abilities ?? []).map((a) => `${a.id} ${a.name}`),
      profile.name,
    ].join(" ");
    const prefersMelee = /\bmelee\b/i.test(legTokens) && !/\branged\b/i.test(legTokens);
    const tcAlreadyBaked =
      (typeof profile.stats?.rangedDice === "number" && profile.stats.rangedDice >= 1) ||
      (typeof profile.stats?.meleeDice === "number" && profile.stats.meleeDice >= 1);
    if (!tcAlreadyBaked) {
      if (prefersMelee) {
        if (meleeDice !== null && meleeDice < 1) meleeDice = 1;
      } else {
        if (rangedDice !== null && rangedDice < 1) rangedDice = 1;
      }
    }
  }

  // Martyr Penitent (TP p. 11 / PSA p. 30): +1D Melee (guard TC baked-stat double-dip)
  if (
    (baseId === "md_trenchpilgrim" || baseId === "md_leperpilgrims") &&
    isUnitUpgradePurchased(profile, "ab_martyrpenitent", catalog)
  ) {
    const tcAlreadyBaked =
      typeof profile.stats?.meleeDice === "number" &&
      profile.stats.meleeDice >= 1;
    if (!tcAlreadyBaked && meleeDice !== null && meleeDice < 1) {
      meleeDice = 1;
    }
  }

  // War Pilgrimage of Saint Methodius `Sacred Geometry` (TP p. 17): +1D Ranged on Anchorite Shrine (guard TC baked-stat double-dip)
  if (activeEquipIds.has("eq_sacredgeometry")) {
    const tcAlreadyBaked =
      typeof profile.stats?.rangedDice === "number" &&
      profile.stats.rangedDice >= 1;
    if (!tcAlreadyBaked) {
      if (rangedDice === null) rangedDice = 1;
      else if (rangedDice < 1) rangedDice += 1;
    }
  }

  // Procession of the Blessed Flock `Flagellant Flock` (PSA p. 44): Ecclesiastic Prisoners gain -1D Ranged at 0D
  if (
    factionId ===
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock" &&
    (baseId === "md_ecclesiasticprisoner" ||
      (profile.modelId?.trim().toLowerCase() ?? "") ===
        "md_ecclesiasticprisoner_processionofthesacredaffliction") &&
    rangedDice === null
  ) {
    rangedDice = -1;
  }

  if (preserveExportedStats && profile.stats) {
    if (profile.stats.rangedDice !== undefined) {
      rangedDice = profile.stats.rangedDice;
    }
    if (profile.stats.meleeDice !== undefined) {
      meleeDice = profile.stats.meleeDice;
    }
  }

  // 5. Effective Keywords, Fly & Persistent Board Auras
  const kwSet = resolveEffectiveUnitKeywords(state, catalog, factionId, profile);
  // Strip optional paid upgrade keywords if the paid upgrade is NOT purchased
  if (
    baseId === "md_hellknight" &&
    !isUnitUpgradePurchased(profile, "ab_corpsecandles", catalog)
  ) {
    kwSet.delete("FEAR");
  }
  if (
    baseId === "md_sorcerer" &&
    !isUnitUpgradePurchased(profile, "ab_auxiliasorcerer", catalog) &&
    !activeEquipIds.has("eq_troopflag")
  ) {
    kwSet.delete("LEADER");
  }
  if (
    baseId === "md_azeb" &&
    !isUnitUpgradePurchased(profile, "ab_lightskirmishers", catalog)
  ) {
    kwSet.delete("SKIRMISHER");
  }

  const keywords = [...kwSet];
  const keywordRefs = keywords
    .map((kw) => resolveKeywordRefFromLabel(catalog, kw))
    .filter((k) => Boolean(k.name));
  let hasHellflyHost = false;
  let hasUnendingStarvation = false;
  let hasThunderbolt = false;
  let hasLegWound = false;
  const loadoutUps = profile.loadout?.upgrades;
  if (loadoutUps && loadoutUps.length > 0) {
    for (let i = 0; i < loadoutUps.length; i++) {
      const u = loadoutUps[i];
      const low = u.id.trim().toLowerCase();
      if (low === "up_strain_hellflyhost" || low === "up_hellflyhost") {
        hasHellflyHost = true;
      } else if (low === "up_unendingstarvation" || low === "up_strain_unendingstarvation") {
        hasUnendingStarvation = true;
      } else if (low === "up_thunderboltofalamut") {
        hasThunderbolt = true;
      } else if (u.name) {
        const lowName = u.name.trim().toLowerCase();
        if (lowName === "hellfly host") hasHellflyHost = true;
        else if (lowName === "unending starvation") hasUnendingStarvation = true;
        else if (lowName === "thunderbolt of alamut") hasThunderbolt = true;
      }
    }
  }
  const purchasedUps = profile.purchasedUpgrades;
  if (purchasedUps && purchasedUps.length > 0) {
    for (let i = 0; i < purchasedUps.length; i++) {
      const low = purchasedUps[i].trim().toLowerCase();
      if (low === "up_strain_hellflyhost" || low === "up_hellflyhost") {
        hasHellflyHost = true;
      } else if (low === "up_unendingstarvation" || low === "up_strain_unendingstarvation") {
        hasUnendingStarvation = true;
      }
    }
  }
  const loadoutInjs = profile.loadout?.injuries;
  if (loadoutInjs && loadoutInjs.length > 0) {
    for (let i = 0; i < loadoutInjs.length; i++) {
      const inj = loadoutInjs[i];
      const low = inj.id.trim().toLowerCase();
      if (
        low === "in_leg" ||
        low === "in_legwound" ||
        inj.name.trim().toLowerCase() === "leg wound"
      ) {
        hasLegWound = true;
        break;
      }
    }
  }
  const hasArmourOfTheFly = activeEquipIds.has("eq_armourofthefly");
  const hasLocustGait = activeEquipIds.has("eq_locustgait");
  const isLustSaintMove =
    isSaint && factionId === COURT_SIN_FACTION_IDS.lust;
  const rawCatalogMove = isLustSaintMove
    ? 8
    : catModel?.movement ?? catModel?.defaultMove ?? profile.move;
  const charBaseMove = hasArmourOfTheFly
    ? Math.max(8, rawCatalogMove)
    : hasHellflyHost || hasLocustGait
    ? Math.max(6, rawCatalogMove)
    : rawCatalogMove;

  const moveDelta =
    (hasUnendingStarvation ? 1 : 0) +
    (hasThunderbolt ? 2 : 0) +
    (hasLegWound ? -2 : 0);
  const hasFlyReplacement = hasArmourOfTheFly || hasHellflyHost || hasLocustGait;
  const atUnbakedMoveBaseline =
    Boolean(input.recomputeFromCatalog) ||
    Math.abs(profile.move - rawCatalogMove) < 0.01 ||
    Math.abs(profile.move - charBaseMove) < 0.01 ||
    (hasFlyReplacement && !hasLegWound && profile.move < charBaseMove);
  const move = atUnbakedMoveBaseline
    ? Math.max(0, Math.round((charBaseMove + moveDelta) * 100) / 100)
    : Math.max(0, profile.move);
  const fly = Boolean(
    catModel?.fly ||
      profile.fly ||
      kwSet.has("FLYING") ||
      hasHellflyHost ||
      hasArmourOfTheFly ||
      hasLocustGait ||
      isLustSaintMove
  );

  const auraTokens: string[] = [];
  if (profile.modelId) auraTokens.push(profile.modelId);
  for (const aid of catModel?.abilityIds ?? []) {
    if (
      !PAID_UNIT_UPGRADE_ID_SET.has(aid) ||
      isUnitUpgradePurchased(profile, aid, catalog)
    ) {
      auraTokens.push(aid);
    }
  }
  for (const eqId of activeEquipIds) auraTokens.push(eqId);
  for (const ab of profile.loadout?.abilities ?? []) {
    if (
      !PAID_UNIT_UPGRADE_ID_SET.has(ab.id.toLowerCase()) ||
      isUnitUpgradePurchased(profile, ab.id, catalog)
    ) {
      auraTokens.push(ab.id, ab.name);
    }
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    auraTokens.push(up.id, up.name);
  }
  const auras = resolveUnitAuras(auraTokens, ruleset.id);

  return {
    costDucats,
    costGlory,
    rangedDice,
    meleeDice,
    armour: cappedDisplayArmour,
    move,
    fly,
    keywords,
    keywordRefs,
    auras,
  };
}

/**
 * Builds the clean starter `UnitLoadout` for a newly spawned Catalog Unit
 * (seeding `innateEquipment` and `innatePowers`, while keeping optional paid
 * unit-entry upgrades like `Corpse Candles` / `Auxilia Sorcerer` unpurchased).
 */
export function buildStarterCatalogUnitLoadout(
  catalog: RulesetCatalog,
  model: CatalogModelDef,
  factionId: string | null
): UnitLoadout {
  const equipment: UnitLoadoutEquipmentRef[] = [];
  for (const rawEid of model.innateEquipment ?? []) {
    const lowEid = rawEid.toLowerCase();
    if (
      factionId === "fc_hereticlegion_fv_trenchghosts" &&
      model.id === "md_anointedheavyinfantry" &&
      lowEid === "eq_infernalbrand"
    ) {
      continue;
    }
    const eid =
      factionId === "fc_hereticlegion_fv_knightsofavarice" &&
      (model.id === "md_artillerywitch" || model.id === "md_artillerywitch_gaswitch") &&
      lowEid === "eq_infernalbomb"
        ? "eq_gasbombs"
        : rawEid;
    const eq = catalog.equipment[eid];
    if (eq) {
      equipment.push({ id: eq.id, name: eq.name, count: 1 });
    }
  }

  const abilities: UnitLoadoutEntryRef[] = [];
  for (const aid of model.abilityIds ?? []) {
    if (PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase())) continue;
    abilities.push({
      id: aid,
      name: catalog.abilities[aid]?.name ?? aid,
    });
  }
  if (
    model.id === "md_hellknight" &&
    factionId === "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth" &&
    catalog.abilities.ab_witchknight
  ) {
    abilities.push({
      id: "ab_witchknight",
      name: catalog.abilities.ab_witchknight.name,
    });
  }

  const upgrades: UnitLoadoutEntryRef[] = [];
  const seenUpgradeIds = new Set<string>();
  for (const pid of model.innatePowers ?? []) {
    const entry = catalog.upgrades[pid] ?? catalog.abilities[pid];
    upgrades.push({
      id: pid,
      name: entry?.name ?? pid,
    });
    seenUpgradeIds.add(pid.toLowerCase());
  }
  if (
    model.id === "md_goeticwarlock" &&
    catalog.upgrades.up_goeticportal &&
    !seenUpgradeIds.has("up_goeticportal")
  ) {
    upgrades.push({
      id: "up_goeticportal",
      name: catalog.upgrades.up_goeticportal.name,
    });
  }

  const keywords = (model.keywords ?? [])
    .map((kw) => resolveKeywordRefFromLabel(catalog, kw))
    .filter((k) => Boolean(k.name));

  return {
    equipment,
    abilities,
    upgrades,
    advancements: [],
    injuries: [],
    keywords,
  };
}

/* ============================================================================
 * Strict v1.1 One-Off Warband Roster Validator (Rulebook pp. 65–66, 76)
 * ========================================================================== */

export interface WarbandRosterValidationReport {
  valid: boolean;
  totalDucats: number;
  totalGlory: number;
  fieldStrength: number;
  unitReports: {
    unitId: string;
    code: string;
    name: string;
    violations: string[];
  }[];
  rosterViolations: string[];
}

function parseModelLimitRange(
  rawLimit: string | null | undefined
): { min: number; max: number } | null {
  if (!rawLimit) return null;
  const trimmed = rawLimit.trim().toLowerCase();
  if (!trimmed || trimmed === "unlimited") return null;
  if (/^\d+$/.test(trimmed)) {
    const exact = Number(trimmed);
    return { min: exact, max: exact };
  }
  const m = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
  if (m) {
    return { min: Number(m[1]), max: Number(m[2]) };
  }
  return null;
}

export function validateWarbandRoster(input: {
  state?: MatchState | null;
  ruleset: RulesetConstants;
  factionId: string;
  profiles: readonly UnitProfile[];
  maxDucats?: number;
  maxGlory?: number;
  maxFieldStrength?: number;
  enforceOneOffArmouryOnly?: boolean;
}): WarbandRosterValidationReport {
  const { ruleset, factionId, profiles } = input;
  const { catalog } = ruleset;
  const maxDucats = input.maxDucats ?? 800;
  const maxGlory = input.maxGlory ?? 6;
  const maxFieldStrength = input.maxFieldStrength ?? 12;
  const enforceOneOffArmouryOnly = input.enforceOneOffArmouryOnly ?? true;

  const synthState: MatchState =
    input.state ??
    ({
      schemaVersion: 1,
      rulesetId: ruleset.id,
      board: { width: 36, height: 36 },
      turn: 1,
      maxTurns: 4,
      vp: { south: 0, north: 0 },
      deedsVp: { south: 0, north: 0 },
      sidePools: { south: {}, north: {} },
      deploymentZones: [],
      terrain: [],
      scenarioMarkers: [],
      rosters: {
        south: { name: "Force", faction: factionId, profiles: [...profiles] },
        north: { name: "Opponent", profiles: [] },
      },
      units: {},
      rollLog: [],
      note: "",
    } as MatchState);

  const mergedArmoury = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(
    mergedArmoury.map((a) => [a.itemId.toLowerCase(), a])
  );
  const rosterPool = resolveFactionRosterModels(catalog, factionId);
  const eligibleModels = [
    ...rosterPool.inFactionModels,
    ...rosterPool.mercenaryModels,
  ];
  const allowedModelSet = new Set(
    eligibleModels.map((m) => m.id.toLowerCase())
  );

  let totalDucats = 0;
  let totalGlory = 0;
  let fieldStrength = 0;
  const modelCounts = new Map<string, number>();
  const itemCounts = new Map<string, number>();
  const upgradeCounts = new Map<string, number>();
  const unitReports: WarbandRosterValidationReport["unitReports"] = [];
  const rosterViolations: string[] = [];

  let eliteCount = 0;
  let demonicCount = 0;
  let wretchedCount = 0;
  let fireteamCount = 0;
  let prideTroopFlagOnEligibleCarrier = false;

  for (const profile of profiles) {
    const uViolations: string[] = [];
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    const baseArchetype = resolveBaseArchetypeModelId(catalog, profile);

    if (!catModel) {
      uViolations.push(`Unknown catalog modelId "${profile.modelId ?? ""}".`);
    } else {
      const mKey = catModel.id.toLowerCase();
      if (!allowedModelSet.has(mKey)) {
        uViolations.push(
          `Model "${catModel.name}" (${catModel.id}) is not available to faction "${factionId}".`
        );
      }
      modelCounts.set(mKey, (modelCounts.get(mKey) ?? 0) + 1);
    }

    // Field strength (Cradle Thralls in Great Hunger exempt; Trench Companion included)
    const isCradleThrall =
      factionId === "fc_cultoftheblackgrail_fv_thegreathunger" &&
      baseArchetype === "md_ravenous" &&
      (profile.keywords ?? []).some((k) => k.toUpperCase() === "INFILTRATOR");
    if (!isCradleThrall) {
      fieldStrength += 1;
    }

    const metrics = computeUnitWeregildAndStats({
      state: synthState,
      ruleset,
      factionId,
      profile,
    });
    totalDucats += metrics.costDucats;
    totalGlory += metrics.costGlory;

    const unitKws = new Set(metrics.keywords);
    if (unitKws.has("ELITE")) {
      eliteCount += 1;
    }
    if (unitKws.has("DEMONIC")) {
      demonicCount += 1;
    }
    if (baseArchetype === "md_wretched") {
      wretchedCount += 1;
    }
    if (unitKws.has("FIRETEAM")) {
      fireteamCount += 1;
    }

    const loadoutRep = validateUnitLoadout({
      state: synthState,
      catalog,
      factionId,
      profile,
      sandboxOverride: false,
    });
    uViolations.push(...loadoutRep.violations);

    // Goetic slot & eligibility check
    const goeticRep = resolveUnitGoeticSlotsAndChoices({
      state: synthState,
      catalog,
      factionId,
      profile,
      sandboxOverride: false,
    });
    if (goeticRep.usedPurchasableSlots > goeticRep.maxPurchasableSlots) {
      uViolations.push(
        `Exceeds Goetic Power slots (${goeticRep.usedPurchasableSlots}/${goeticRep.maxPurchasableSlots}).`
      );
    }
    const innatePowers = new Set(
      (catModel?.innatePowers ?? []).map((p) => p.toLowerCase())
    );
    if (baseArchetype === "md_goeticwarlock") {
      innatePowers.add("up_necroticgaze");
      innatePowers.add("up_goeticportal");
    }
    for (const up of profile.loadout?.upgrades ?? []) {
      const lowUp = up.id.trim().toLowerCase();
      if (innatePowers.has(lowUp)) continue;
      if (PAID_UNIT_UPGRADE_ID_SET.has(lowUp)) {
        const pDef = PAID_UNIT_ENTRY_UPGRADES.find((d) => d.id === lowUp);
        const rawMid = profile.modelId?.trim().toLowerCase() ?? "";
        const modelOk = Boolean(
          pDef &&
            ((baseArchetype && pDef.forBaseModelIds.includes(baseArchetype)) ||
              (rawMid && pDef.forBaseModelIds.includes(rawMid)) ||
              (pDef.allowEliteInRequiredFaction && unitKws.has("ELITE")))
        );
        const facOk = Boolean(
          pDef &&
            (!pDef.requiredFactionId ||
              pDef.requiredFactionId === factionId ||
              (pDef.allowDescendants &&
                factionInheritsFrom(catalog, factionId, pDef.requiredFactionId))) &&
            (!pDef.excludedFactionIds || !pDef.excludedFactionIds.includes(factionId))
        );
        if (pDef && (!modelOk || !facOk)) {
          uViolations.push(`Ineligible unit upgrade "${up.name}".`);
        }
        continue;
      }
      const resolvedUp = resolveCatalogUpgrade(catalog, up.id);
      const canonLowUp = (resolvedUp?.id ?? lowUp).toLowerCase();
      if (innatePowers.has(canonLowUp)) continue;
      const gOpt = goeticRep.options.find(
        (o) => o.id.toLowerCase() === canonLowUp
      );
      if (!gOpt || !gOpt.canEquipNow) {
        uViolations.push(
          `Ineligible Goetic Power "${up.name}": ${
            gOpt?.lockReason ?? "Not available to faction/model."
          }`
        );
      } else {
        upgradeCounts.set(canonLowUp, (upgradeCounts.get(canonLowUp) ?? 0) + 1);
      }
    }

    // Equipment Armoury membership, limits, Pride Troop Flag, Martyrdom Pills base cap, Wretched cap
    const innateEqSet = new Set(
      (catModel?.innateEquipment ?? []).map((e) => e.toLowerCase())
    );
    let unitWeaponCount = 0;
    for (const innateId of innateEqSet) {
      const catInnate = catalog.equipment[innateId];
      if (
        catInnate &&
        (catInnate.category === "ranged" || catInnate.category === "melee")
      ) {
        unitWeaponCount += 1;
      }
    }

    for (const eqRef of profile.loadout?.equipment ?? []) {
      const resolvedEq = resolveCatalogEquipmentByIdOrName(
        catalog,
        eqRef.id,
        eqRef.name
      );
      const lowId = (resolvedEq?.id ?? eqRef.id.trim()).toLowerCase();
      const cnt = Math.max(1, Math.round(eqRef.count ?? 1));

      if (resolvedEq) {
        const cat = resolvedEq.category.toLowerCase();
        if (cat === "ranged" || cat === "melee" || lowId === "eq_shovel") {
          unitWeaponCount += cnt;
        }
      }

      if (innateEqSet.has(lowId)) continue;

      const armEntry = armById.get(lowId);
      const isPrisonerEntryKit =
        (lowId === "eq_martyrdomdevice" || lowId === "eq_minenhelm") &&
        (baseArchetype === "md_ecclesiasticprisoner" ||
          (profile.modelId?.trim().toLowerCase() ?? "") ===
            "md_ecclesiasticprisoner_processionofthesacredaffliction") &&
        factionId !== "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius";
      if (enforceOneOffArmouryOnly && !armEntry && !isPrisonerEntryKit) {
        uViolations.push(
          `"${eqRef.name}" (${lowId}) is not in faction "${factionId}" Armoury (Exploration/other-faction items forbidden in One-Off Forces).`
        );
      }
      if (armEntry) {
        itemCounts.set(lowId, (itemCounts.get(lowId) ?? 0) + cnt);
        if (
          cnt > 1 &&
          armEntry.stipulations.some((s) => /1\s*per\s*model/i.test(s))
        ) {
          uViolations.push(`"${eqRef.name}" is limited to 1 per model.`);
        }
      }

      if (lowId === "eq_martyrdompills") {
        const baseOk =
          profile.base.kind === "round" && profile.base.mm <= 32 + 1e-4;
        if (!baseOk) {
          uViolations.push(
            "Martyrdom Pills cannot be used by models on a base larger than 32mm."
          );
        }
        if (
          baseArchetype === "md_lazaristcommunicant" ||
          (profile.modelId?.trim().toLowerCase() ?? "") === "md_lazaristcommunicant"
        ) {
          uViolations.push("Lazarist Communicants cannot equip Martyrdom Pills.");
        }
      }

      if (
        lowId === "eq_troopflag" &&
        (unitKws.has("ELITE") || isDesecratedSaintProfile(catalog, profile))
      ) {
        prideTroopFlagOnEligibleCarrier = true;
      }
    }

    // Wretched Battlekit cap: Court total <= 10D/0G; Heretic/Naval Raiders each item <= 10D/0G (checked in validateUnitLoadout) + >= 1 Weapon
    if (baseArchetype === "md_wretched" || baseArchetype === "md_wretchedheretic") {
      if (baseArchetype === "md_wretched") {
        const baseCostD =
          catModel?.currency === "ducats" ? catModel.cost ?? 0 : 0;
        const baseCostG =
          catModel?.currency === "glory" ? catModel.cost ?? 0 : 0;
        const kitDucats = metrics.costDucats - baseCostD;
        const kitGlory = metrics.costGlory - baseCostG;
        if (kitDucats > 10 || kitGlory > 0) {
          uViolations.push(
            `Wretched Battlekit exceeds 10 Ducats / 0 Glory cap (${kitDucats}D / ${kitGlory}G equipped).`
          );
        }
      }
      if (unitWeaponCount < 1) {
        uViolations.push("Wretched must be equipped with at least 1 Weapon.");
      }
    }

    // Knights of Avarice `Mammon's Chosen` (HL p. 15): non-Wretched model + Battlekit >= 80D
    if (
      factionId === "fc_hereticlegion_fv_knightsofavarice" &&
      baseArchetype !== "md_wretchedheretic" &&
      baseArchetype !== "md_wretched" &&
      metrics.costDucats < 80
    ) {
      uViolations.push(
        `Mammon's Chosen (Knights of Avarice): non-Wretched model + Battlekit must cost at least 80 Ducats (currently ${metrics.costDucats}D).`
      );
    }

    // Trench Ghosts `Enemies of All` (HL p. 14): no Mercenaries; `Lost Souls`: no ARTIFICIAL models
    if (factionId === "fc_hereticlegion_fv_trenchghosts") {
      if (unitKws.has("MERCENARY")) {
        uViolations.push(
          "Enemies of All (Trench Ghosts): Warband cannot include Mercenaries."
        );
      }
      if (unitKws.has("ARTIFICIAL")) {
        uViolations.push(
          "Lost Souls (Trench Ghosts): Warband cannot include models with the ARTIFICIAL Keyword."
        );
      }
    }

    // Knights of Avarice `Infernal Rivalry` (HL p. 15): no Death Commandos
    if (
      factionId === "fc_hereticlegion_fv_knightsofavarice" &&
      baseArchetype === "md_hereticdeathcommando"
    ) {
      uViolations.push(
        "Infernal Rivalry (Knights of Avarice): Warband cannot include Death Commandos."
      );
    }

    // The Drowned Choir `To No Purpose Save Their Own` (HNR p. 36): bans Captain, Abyssal Commando, Sea Hag, Anointed Heretic Raiders
    if (
      factionId ===
        "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir" &&
      (baseArchetype === "md_hereticcaptain" ||
        baseArchetype === "md_abyssalcommando" ||
        baseArchetype === "md_seahag" ||
        baseArchetype === "md_anointedhereticraiders")
    ) {
      uViolations.push(
        `To No Purpose Save Their Own (The Drowned Choir): cannot include ${profile.name}.`
      );
    }

    // The Leviathan Shoal `Only the Strong Survive` (HNR p. 38): bans Drowned Chorister, Wretched, Sea Hag
    if (
      factionId ===
        "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal" &&
      (baseArchetype === "md_drownedchorister" ||
        baseArchetype === "md_wretchedheretic" ||
        baseArchetype === "md_seahag")
    ) {
      uViolations.push(
        `Only the Strong Survive (The Leviathan Shoal): cannot include ${profile.name}.`
      );
    }

    unitReports.push({
      unitId: profile.id,
      code: profile.code,
      name: profile.name,
      violations: uViolations,
    });
  }

  // Budget & Field Strength checks
  if (totalDucats > maxDucats) {
    rosterViolations.push(
      `Exceeds ${maxDucats} Ducat budget (${totalDucats}D spent).`
    );
  }
  if (totalGlory > maxGlory) {
    rosterViolations.push(
      `Exceeds ${maxGlory} Glory budget (${totalGlory}G spent).`
    );
  }
  if (fieldStrength > maxFieldStrength) {
    rosterViolations.push(
      `Exceeds Maximum Field Strength ${maxFieldStrength} (${fieldStrength} models).`
    );
  }

  // Per-model recruitment limits ("1", "0-1", "0-2", etc.)
  const sultanateLimitOverride = (modelId: string): string | undefined => {
    const mid = modelId.toLowerCase();
    if (factionId === "fc_ironsultanate_fv_defendersoftheironwall") {
      if (mid === "md_sultanatesapper") return "0-4";
      if (mid === "md_janissaries") return "0-2";
    }
    if (factionId === "fc_ironsultanate_fv_houseofwisdom") {
      if (mid === "md_jabireanalchemist") return "1-2";
      if (mid === "md_lionsofjabir") return "0-3";
    }
    if (factionId === "fc_ironsultanate_fv_assassinsofalamut") {
      if (mid === "md_sultanateassassin") return "0-2";
    }
    if (
      factionId ===
      "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir"
    ) {
      if (mid === "md_drownedchorister") return "1-3";
    }
    if (
      factionId ===
      "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal"
    ) {
      if (mid === "md_anointedhereticraiders") return "0-4";
    }
    if (factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague") {
      if (mid === "md_ecclesiasticprisoner") return "0-2";
    }
    if (factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius") {
      if (mid === "md_anchoriteshrine_saintmethodius") return "0-2";
      if (mid === "md_stigmaticnun_saintmethodius") return "0-3";
    }
    if (
      factionId ===
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus"
    ) {
      if (mid === "md_leperknight") return "1-3";
      if (mid === "md_stigmaticnun_processionofthesacredaffliction") return "1-6";
    }
    if (
      factionId ===
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
    ) {
      if (mid === "md_stigmaticnun_processionofthesacredaffliction") return "0-2";
      if (mid === "md_lazaristcastigator") return "1-3";
      if (mid === "md_lazaristcommunicant") return "1-6";
    }
    if (factionId === "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed") {
      if (mid === "md_goeticwarlock") return "0-2";
    }
    if (
      factionId ===
      "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony"
    ) {
      if (mid === "md_sineater") return "0-3";
    }
    return undefined;
  };
  for (const m of rosterPool.inFactionModels) {
    const effLimit =
      m.variantOverrides?.[factionId]?.limit !== undefined
        ? m.variantOverrides[factionId].limit
        : sultanateLimitOverride(m.id) ?? m.limit;
    const range = parseModelLimitRange(effLimit);
    if (!range) continue;
    const count = modelCounts.get(m.id.toLowerCase()) ?? 0;
    if (count < range.min) {
      rosterViolations.push(
        `Mandatory model "${m.name}" requires at least ${range.min} (has ${count}).`
      );
    }
    if (count > range.max) {
      rosterViolations.push(
        `Model "${m.name}" exceeds limit ${effLimit} (has ${count}).`
      );
    }
  }
  for (const m of rosterPool.mercenaryModels) {
    const count = modelCounts.get(m.id.toLowerCase()) ?? 0;
    if (count === 0) continue;
    const effMercLimit =
      factionId === "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed" &&
      m.id.toLowerCase() === "md_goeticwarlock"
        ? "0-2"
        : factionId ===
            "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony" &&
          m.id.toLowerCase() === "md_sineater"
        ? "0-3"
        : m.limit ?? "0-1";
    const range = parseModelLimitRange(effMercLimit);
    if (range && count > range.max) {
      rosterViolations.push(
        `Mercenary "${m.name}" exceeds limit ${effMercLimit} (has ${count}).`
      );
    }
  }

  // Hungering Throne of Gluttony (Court p. 33): 0-3 combined Hell Knights + Sin Eaters
  if (
    factionId ===
    "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony"
  ) {
    const combinedHkSe =
      (modelCounts.get("md_hellknight") ?? 0) +
      (modelCounts.get("md_sineater") ?? 0);
    if (combinedHkSe > 3) {
      rosterViolations.push(
        `Hungering Throne of Gluttony allows at most 3 combined Hell Knights / Sin Eaters (has ${combinedHkSe}).`
      );
    }
  }

  // Maximum Elites cap (Rulebook p. 42: max 6 ELITE models in any Warband)
  if (eliteCount > 6) {
    rosterViolations.push(
      `Exceeds Maximum Elites limit of 6 (${eliteCount} ELITE models).`
    );
  }

  // Per-item Armoury limits
  for (const [lowId, cnt] of itemCounts.entries()) {
    const arm = armById.get(lowId);
    const effItemLimit =
      factionId === "fc_ironsultanate_fv_houseofwisdom" &&
      lowId === "eq_alchemistarmour"
        ? 2
        : factionId ===
            "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal" &&
          lowId === "eq_sacrificialblade"
        ? 4
        : arm?.limit;
    if (arm && typeof effItemLimit === "number" && cnt > effItemLimit) {
      rosterViolations.push(
        `Armoury item "${arm.name}" exceeds Limit: ${effItemLimit} (has ${cnt}).`
      );
    }
  }

  // Per-upgrade Goetic Power limits (e.g. Black Heart Limit: 2, Raining Blood Limit: 3),
  // honoring Koraktor, the Great Tome of Hell (Rulebook p. 71: Sorcerer's Koraktor slot ignores Limit).
  const koraktorCountOnSide = profiles.filter((p) => {
    const bId = resolveBaseArchetypeModelId(catalog, p);
    if (bId !== "md_sorcerer") return false;
    return (
      (p.loadout?.equipment ?? []).some(
        (e) => e.id.trim().toLowerCase() === "eq_koraktorthegreattomeofhell"
      ) ||
      (p.equipment ?? []).some(
        (e) => e.trim().toLowerCase() === "eq_koraktorthegreattomeofhell"
      )
    );
  }).length;
  for (const [lowUp, cnt] of upgradeCounts.entries()) {
    const upEntry = catalog.upgrades[lowUp];
    if (!upEntry) continue;
    for (const stip of upEntry.stipulations ?? []) {
      const m = stip.match(/limit\s*:\s*(\d+)/i);
      if (m) {
        const lim = Number(m[1]);
        const effLim =
          koraktorCountOnSide > 0 &&
          (upEntry.powerKind === "spell" || upEntry.powerKind === "ability")
            ? lim + koraktorCountOnSide
            : lim;
        if (cnt > effLim) {
          rosterViolations.push(
            `Goetic Power "${upEntry.name}" exceeds Limit: ${lim} (has ${cnt}).`
          );
        }
      }
    }
  }

  // New Antioch & Variant Fireteam pairing caps + bonus Fireteams (Sworn Brethren, Loyal Beast, Plutocracy):
  // - Base NA & standard variants: max 2 Fireteams (4 models)
  // - Free State of Prussia (`Expert Fireteams`, Prussia p. 11): max 3 Fireteams (6 models)
  // - Red Brigade (`Loyal Hound`, Red Brigade p. 8): 2 base Fireteams + up to 2 dog-handler Loyal Hound Fireteams (max 8 models)
  // - Plus bonus Fireteams from Mamluk Faris (`Sworn Brethren`), Trench Companion (`Loyal Beast`), and Bank of Mammon (`Plutocracy`)
  if (fireteamCount > 0) {
    const swornBrethrenBonus = profiles.filter(
      (p) => resolveBaseArchetypeModelId(catalog, p) === "md_mamlukfaris"
    ).length;
    const loyalBeastBonus = profiles.filter(
      (p) =>
        resolveBaseArchetypeModelId(catalog, p) === "md_trenchcompanion" &&
        (isUnitUpgradePurchased(p, "ab_loyalbeast", catalog) ||
          p.fireteamKind === "loyal_beast")
    ).length;
    const plutocracyBonus = profiles.filter((p) =>
      (p.loadout?.advancements ?? []).some(
        (a) =>
          a.id.trim().toLowerCase() === "sk_plutocracy" ||
          a.name.trim().toLowerCase() === "plutocracy"
      ) ||
      (p.abilities ?? []).some((a) => a.trim().toLowerCase() === "sk_plutocracy")
    ).length;

    if (factionInheritsFrom(catalog, factionId, "fc_newantioch")) {
      let maxFireteams = 2;
      let label = "New Antioch Warband";
      if (factionId === "fc_newantioch_fv_freestateofprussia") {
        maxFireteams = 3;
        label = "Free State of Prussia Warband (Expert Fireteams)";
      } else if (factionId === "fc_newantioch_fv_theredbrigade") {
        const loyalHoundDogs = profiles.filter(
          (p) =>
            resolveBaseArchetypeModelId(catalog, p) === "md_trenchdogsoftheredbrigade" &&
            (isUnitUpgradePurchased(p, "ab_loyalhound", catalog) ||
              p.fireteamKind === "loyal_hound")
        ).length;
        const loyalHoundHandlers = profiles.filter(
          (p) =>
            resolveBaseArchetypeModelId(catalog, p) !== "md_trenchdogsoftheredbrigade" &&
            (isUnitUpgradePurchased(p, "ab_loyalhound", catalog) ||
              p.fireteamKind === "loyal_hound")
        ).length;
        const extraDogFireteams = Math.min(2, loyalHoundDogs, loyalHoundHandlers);
        maxFireteams = 2 + extraDogFireteams;
        label = "Red Brigade Warband";
      }
      maxFireteams += swornBrethrenBonus + loyalBeastBonus + plutocracyBonus;
      const maxFireteamModels = maxFireteams * 2;
      if (fireteamCount > maxFireteamModels) {
        rosterViolations.push(
          `${label} exceeds max ${maxFireteams} Fireteams / ${maxFireteamModels} FIRETEAM models (has ${fireteamCount}).`
        );
      }
      if (fireteamCount % 2 !== 0) {
        rosterViolations.push(
          `${label} FIRETEAM models must be paired in teams of 2 (has ${fireteamCount}).`
        );
      }
    }

    // Universal Disjoint Pair Invariant (Rulebook p. 25): no model may belong to > 1 Fireteam
    const seenFtUnit = new Set<string>();
    for (const p of profiles) {
      if (!p.fireteamPartnerId) continue;
      if (p.fireteamPartnerId === p.id) {
        rosterViolations.push(`[${p.code}] cannot form a Fireteam with itself.`);
        continue;
      }
      const mate = profiles.find((o) => o.id === p.fireteamPartnerId);
      if (mate && mate.fireteamPartnerId && mate.fireteamPartnerId !== p.id) {
        rosterViolations.push(
          `[${mate.code}] cannot be in more than 1 Fireteam (Rulebook p. 25).`
        );
      }
      seenFtUnit.add(p.id);
    }
  }

  // Iron Sultanate Variant Roster Validations (Assassins of Alamut p. 17)
  if (factionId === "fc_ironsultanate_fv_assassinsofalamut") {
    const ART_OF_ASSASSINATION_IDS = [
      "up_hallucinogendisguise",
      "up_mirageoftime",
      "up_secretpaths",
      "up_thunderboltofalamut",
    ];
    const seenArt = new Map<string, string>();
    let acolyteAzebCount = 0;
    for (const p of profiles) {
      const pUpIds = new Set([
        ...(p.loadout?.upgrades ?? []).map((u) => u.id.trim().toLowerCase()),
        ...(p.purchasedUpgrades ?? []).map((u) => u.trim().toLowerCase()),
      ]);
      for (const artId of ART_OF_ASSASSINATION_IDS) {
        if (!pUpIds.has(artId)) continue;
        const prevCode = seenArt.get(artId);
        if (prevCode) {
          rosterViolations.push(
            `Art of Assassination "${artId}" cannot be duplicated across [${prevCode}] and [${p.code}].`
          );
        } else {
          seenArt.set(artId, p.code);
        }
      }
      if (
        resolveBaseArchetypeModelId(catalog, p) === "md_azeb" &&
        (pUpIds.has("ab_assassinacolytes") ||
          pUpIds.has("up_infiltrator") ||
          (p.keywords ?? []).some((k) => k.trim().toUpperCase() === "INFILTRATOR"))
      ) {
        acolyteAzebCount += 1;
      }
    }
    if (acolyteAzebCount > 3) {
      rosterViolations.push(
        `Assassin Acolytes allows at most 3 Azebs with INFILTRATOR (found ${acolyteAzebCount}).`
      );
    }
  }

  // Court & Deadly Sin subfaction mandatory roster stipulations
  if (
    factionInheritsFrom(catalog, factionId, "fc_courtofthesevenheadedserpent")
  ) {
    if (eliteCount < 1) {
      rosterViolations.push(
        "Court of the Seven-Headed Serpent Warband must include at least 1 ELITE model."
      );
    }
    if (wretchedCount > 0 && demonicCount <= wretchedCount) {
      rosterViolations.push(
        `Wretched of the Court (${wretchedCount}) must be outnumbered by DEMONIC models (${demonicCount}) (Compendium p. 14).`
      );
    }
    if (factionId === "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth") {
      const sorcCount = modelCounts.get("md_sorcerer") ?? 0;
      if (sorcCount < 1) {
        rosterViolations.push(
          "The Silk Bed of Sloth must include 1 Sorcerer (Compendium p. 39)."
        );
      }
    }
    if (
      factionId === "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride"
    ) {
      const flagCount = itemCounts.get("eq_troopflag") ?? 0;
      if (flagCount !== 1 || !prideTroopFlagOnEligibleCarrier) {
        rosterViolations.push(
          "The High Cathedra of Pride must equip 1 Troop Flag on an ELITE or Desecrated Saint (Compendium p. 18)."
        );
      }
    }
  }

  // Heretic Legions & Naval Raiders Variant Roster Validations
  if (factionInheritsFrom(catalog, factionId, "fc_hereticlegion")) {
    // Heretic Legionnaires (HL p. 10): upgraded count <= non-upgraded Troopers
    const troopers = profiles.filter(
      (p) => resolveBaseArchetypeModelId(catalog, p) === "md_heretictrooper"
    );
    const legTroopers = troopers.filter((p) =>
      isUnitUpgradePurchased(p, "up_heretictrooper_hereticlegionnaire", catalog)
    );
    if (legTroopers.length > troopers.length - legTroopers.length) {
      rosterViolations.push(
        `Heretic Legionnaires (${legTroopers.length}) cannot outnumber standard Heretic Troopers (${troopers.length - legTroopers.length}).`
      );
    }

    // Heretic Raider Legionnaires (HNR p. 27): upgraded count <= non-upgraded Raiders
    const raiders = profiles.filter(
      (p) => resolveBaseArchetypeModelId(catalog, p) === "md_hereticraiders"
    );
    const legRaiders = raiders.filter((p) =>
      isUnitUpgradePurchased(p, "up_hereticraider_legionnaire", catalog)
    );
    if (legRaiders.length > raiders.length - legRaiders.length) {
      rosterViolations.push(
        `Heretic Raider Legionnaires (${legRaiders.length}) cannot outnumber standard Heretic Raiders (${raiders.length - legRaiders.length}).`
      );
    }

    // Unseen Advance (HNR p. 11): up to 3 non-ELITE models in HNR / Drowned Choir / Leviathan Shoal
    if (
      factionInheritsFrom(
        catalog,
        factionId,
        "fc_hereticlegion_fv_hereticnavalraiders"
      )
    ) {
      const unseenModels = profiles.filter((p) =>
        isUnitUpgradePurchased(p, "ab_unseenadvance", catalog)
      );
      if (unseenModels.length > 3) {
        rosterViolations.push(
          `Unseen Advance allows at most 3 non-ELITE models (has ${unseenModels.length}).`
        );
      }
      for (const um of unseenModels) {
        const umKws = resolveEffectiveUnitKeywords(synthState, catalog, factionId, um);
        if (umKws.has("ELITE")) {
          rosterViolations.push(
            `Unseen Advance cannot be taken by ELITE model "${um.name}".`
          );
        }
      }
    }

    // The Drowned Choir `A Song Within the Deep` (HNR p. 36): 1 Drowned Chorister must take Leviathal Chorus
    if (
      factionId ===
      "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir"
    ) {
      const chorusCount = profiles.filter(
        (p) =>
          resolveBaseArchetypeModelId(catalog, p) === "md_drownedchorister" &&
          isUnitUpgradePurchased(p, "ab_leviathalchorus", catalog)
      ).length;
      if (chorusCount !== 1) {
        rosterViolations.push(
          `A Song Within the Deep (The Drowned Choir): exactly 1 Drowned Chorister must take the Leviathal Chorus upgrade (has ${chorusCount}).`
        );
      }
    }

    // The Leviathan Shoal `Charge and Rend` & `Only the Strong Survive` (HNR p. 38)
    if (
      factionId ===
      "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal"
    ) {
      const chosenElites = profiles.filter(
        (p) =>
          resolveBaseArchetypeModelId(catalog, p) ===
            "md_anointedhereticraiders" &&
          isUnitUpgradePurchased(p, "ab_chosenelite", catalog)
      ).length;
      if (chosenElites > 1) {
        rosterViolations.push(
          `Only the Strong Survive (The Leviathan Shoal): at most 1 Anointed Heretic Raider may gain ELITE (has ${chosenElites}).`
        );
      }

      let warbandRangedWeapons = 0;
      let warbandMeleeWeapons = 0;
      for (const p of profiles) {
        const pModel = resolveCatalogModel(catalog, p.modelId);
        const pInnate = new Set(
          (pModel?.innateEquipment ?? []).map((id) => id.toLowerCase())
        );
        for (const eqRef of p.loadout?.equipment ?? []) {
          const catEq = resolveCatalogEquipmentByIdOrName(
            catalog,
            eqRef.id,
            eqRef.name
          );
          if (!catEq) continue;
          const cnt = Math.max(1, Math.round(eqRef.count ?? 1));
          const catLow = catEq.category.toLowerCase();
          if (catLow === "ranged") warbandRangedWeapons += cnt;
          else if (catLow === "melee") warbandMeleeWeapons += cnt;
          pInnate.delete(catEq.id.toLowerCase());
        }
        for (const innId of pInnate) {
          const catEq = resolveCatalogEquipment(catalog, innId);
          if (!catEq) continue;
          const catLow = catEq.category.toLowerCase();
          if (catLow === "ranged") warbandRangedWeapons += 1;
          else if (catLow === "melee") warbandMeleeWeapons += 1;
        }
      }
      if (warbandRangedWeapons > warbandMeleeWeapons) {
        rosterViolations.push(
          `Charge and Rend (The Leviathan Shoal): Warband Ranged Weapons (${warbandRangedWeapons}) cannot exceed Melee Weapons (${warbandMeleeWeapons}).`
        );
      }
    }
  }

  // Trench Pilgrims & Procession of the Sacred Affliction Variant Roster Validations
  if (factionInheritsFrom(catalog, factionId, "fc_trenchpilgrim")) {
    const isSacredAfflictionTree = factionInheritsFrom(
      catalog,
      factionId,
      "fc_trenchpilgrim_fv_processionofthesacredaffliction"
    );

    // Martyrdom Device: up to 4 Ecclesiastic Prisoners (0 in Saint Methodius)
    const martyrdomDeviceBearers = profiles.filter((p) =>
      (p.loadout?.equipment ?? []).some(
        (e) => e.id.trim().toLowerCase() === "eq_martyrdomdevice"
      )
    );
    if (
      factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
      martyrdomDeviceBearers.length > 0
    ) {
      rosterViolations.push(
        "Mortal Sin (Saint Methodius): Warband cannot equip Martyrdom Devices."
      );
    } else if (martyrdomDeviceBearers.length > 4) {
      rosterViolations.push(
        `Ecclesiastic Prisoners may carry at most 4 Martyrdom Devices (has ${martyrdomDeviceBearers.length}).`
      );
    }

    // Martyr Penitent bans in Tenth Plague (`Heaven Awaits`) & Saint Methodius (`Treasure in Heaven`)
    const martyrPenitents = profiles.filter((p) =>
      isUnitUpgradePurchased(p, "ab_martyrpenitent", catalog)
    );
    if (
      martyrPenitents.length > 0 &&
      (factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague" ||
        factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius")
    ) {
      rosterViolations.push(
        `${
          factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague"
            ? "Heaven Awaits (Tenth Plague)"
            : "Treasure in Heaven (Saint Methodius)"
        }: Trench Pilgrims cannot be resurrected as Martyr Penitents.`
      );
    }

    // Zealot Strength caps
    const zealotModels = profiles.filter((p) =>
      isUnitUpgradePurchased(p, "ab_zealotstrength", catalog)
    );
    if (isSacredAfflictionTree) {
      if (zealotModels.length > 3) {
        rosterViolations.push(
          `Zealot Strength (Sacred Affliction): at most 3 total models may have Zealot Strength (has ${zealotModels.length}).`
        );
      }
      for (const zm of zealotModels) {
        const zBase = resolveBaseArchetypeModelId(catalog, zm);
        const zRaw = zm.modelId?.trim().toLowerCase() ?? "";
        if (
          zBase === "md_stigmaticnun" ||
          zRaw === "md_stigmaticnun_processionofthesacredaffliction"
        ) {
          rosterViolations.push(
            `Zealot Strength is not legal on Stigmatic Nun "${zm.name}" outside Cavalcade of the Tenth Plague.`
          );
        }
      }
    } else {
      const pilgrimZealots = zealotModels.filter(
        (p) => resolveBaseArchetypeModelId(catalog, p) === "md_trenchpilgrim"
      );
      if (pilgrimZealots.length > 1) {
        rosterViolations.push(
          `Zealot Strength: at most 1 Trench Pilgrim / Martyr Penitent may take Zealot Strength (has ${pilgrimZealots.length}).`
        );
      }
      const nunZealots = zealotModels.filter(
        (p) => resolveBaseArchetypeModelId(catalog, p) === "md_stigmaticnun"
      );
      if (factionId === "fc_trenchpilgrim_fv_cavalcadeofthetenthplague") {
        if (nunZealots.length > 1) {
          rosterViolations.push(
            `Blood of the Lamb (Tenth Plague): at most 1 Stigmatic Nun may take STRONG (has ${nunZealots.length}).`
          );
        }
      } else if (nunZealots.length > 0) {
        rosterViolations.push(
          "Stigmatic Nuns can only take Zealot Strength (STRONG) in Cavalcade of the Tenth Plague."
        );
      }
    }

    // Wrath of God (PSA p. 11): up to 1 in Sacred Affliction & variants
    const wrathModels = profiles.filter((p) =>
      isUnitUpgradePurchased(p, "ab_wrathofgod", catalog)
    );
    if (!isSacredAfflictionTree && wrathModels.length > 0) {
      rosterViolations.push(
        "Wrath of God is only available to Procession of the Sacred Affliction Warbands."
      );
    } else if (wrathModels.length > 1) {
      rosterViolations.push(
        `Wrath of God: at most 1 model in the Warband may take Wrath of God (has ${wrathModels.length}).`
      );
    }

    // War Pilgrimage of Saint Methodius `Communicant Heresy` (TP p. 15)
    if (factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius") {
      for (const p of profiles) {
        const pBase = resolveBaseArchetypeModelId(catalog, p);
        const pRaw = p.modelId?.trim().toLowerCase() ?? "";
        if (
          pBase === "md_communicant" ||
          pBase === "md_communicantantitankhunter" ||
          pBase === "md_mendelistammomonk" ||
          pRaw === "md_communicant" ||
          pRaw === "md_communicantantitankhunter" ||
          pRaw === "md_mendelistammomonk"
        ) {
          rosterViolations.push(
            `Communicant Heresy (Saint Methodius): cannot include ${p.name}.`
          );
        }
      }
    }

    // Knights of Saint Lazarus `Sacred Code` (PSA p. 41): bans Lazarist Communicant & Lazarist Castigator
    if (
      factionId ===
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus"
    ) {
      for (const p of profiles) {
        const pRaw = p.modelId?.trim().toLowerCase() ?? "";
        if (
          pRaw === "md_lazaristcommunicant" ||
          pRaw === "md_lazaristcastigator"
        ) {
          rosterViolations.push(
            `Sacred Code (Knights of Saint Lazarus): cannot include ${p.name}.`
          );
        }
      }
    }

    // Procession of the Blessed Flock `Dishevelled Procession` & `Shepherds and Lambs` (PSA p. 44)
    if (
      factionId ===
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
    ) {
      let flockCastigators = 0;
      let flockCommunicants = 0;
      for (const p of profiles) {
        const pRaw = p.modelId?.trim().toLowerCase() ?? "";
        const pBase = resolveBaseArchetypeModelId(catalog, p);
        if (
          pBase === "md_anchoriteshrine" ||
          pRaw === "md_anchoriteshrine_processionofthesacredaffliction" ||
          pBase === "md_leperpilgrims" ||
          pRaw === "md_leperpilgrims"
        ) {
          rosterViolations.push(
            `Dishevelled Procession (Blessed Flock): cannot include ${p.name}.`
          );
        }
        if (pRaw === "md_lazaristcastigator" || pBase === "md_lazaristcastigator") {
          flockCastigators += 1;
        }
        if (pRaw === "md_lazaristcommunicant" || pBase === "md_lazaristcommunicant") {
          flockCommunicants += 1;
        }
      }
      const requiredCastigators = Math.ceil(flockCommunicants / 2);
      if (flockCastigators < requiredCastigators) {
        rosterViolations.push(
          `Shepherds and Lambs (Blessed Flock): requires at least ${requiredCastigators} Lazarist Castigators for ${flockCommunicants} Lazarist Communicants (has ${flockCastigators}).`
        );
      }
    }
  }

  const anyUnitErrors = unitReports.some((r) => r.violations.length > 0);
  return {
    valid: !anyUnitErrors && rosterViolations.length === 0,
    totalDucats,
    totalGlory,
    fieldStrength,
    unitReports,
    rosterViolations,
  };
}
