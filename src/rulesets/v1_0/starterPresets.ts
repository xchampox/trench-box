import type {
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../../engine/types";
import {
  applyFireteamPairingsToProfiles,
  inferDefaultFireteamPairingsForRoster,
} from "./fireteamRules";
import {
  buildStarterCatalogUnitLoadout,
  computeUnitWeregildAndStats,
  PAID_UNIT_ENTRY_UPGRADES,
  resolveCatalogEquipmentByIdOrName,
} from "./loadoutRules";
import { resolveCatalogModel, resolveKeywordRefFromLabel } from "./index";

export interface StarterWarbandPresetUnitSpec {
  code: string;
  name: string;
  modelId: string;
  equipmentIds: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  extraKeywords?: string[];
}

export interface StarterWarbandPresetDef {
  id: string;
  name: string;
  shortLabel: string;
  factionId: string;
  factionName: string;
  targetDucats: number;
  targetGlory: number;
  summary: string;
  units: StarterWarbandPresetUnitSpec[];
}

/**
 * Strict v1.1 `800 Ducats / 6 Glory` (Field Strength <= 12) One-Off Legal Starter Presets.
 * All Glory (`☼`) is spent strictly on Faction Armoury `☼` units/Battlekit & legal Mercenaries
 * (zero Campaign Exploration-only items; Rulebook pp. 65–66, 76).
 */
export const STARTER_WARBAND_PRESETS_V1_1: readonly StarterWarbandPresetDef[] = [
  {
    id: "court_pride_800",
    name: "The High Cathedra of Pride (800D / 6G)",
    shortLabel: "Court — Pride (800D / 6G)",
    factionId: "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
    factionName: "The High Cathedra of Pride",
    targetDucats: 800,
    targetGlory: 6,
    summary:
      "8 models (6 DEMONIC + 2 Wretched) • Praetor (Serpent Assault Gun + Hellblade), Sorcerer w/ mandatory Pride Troop Flag (10D HELD) & Cloak of the Morningstar (3☼), Chain Hell Knight (Tormentor Chain 3☼ + Glorious Light), Pit Locust & 2 Yoke Fiend non-Goetic Sin batteries, 2 Wretched.",
    units: [
      {
        code: "PR",
        name: "Arch-Praetor Samael",
        modelId: "md_praetor",
        equipmentIds: [
          "eq_serpentassaultgun",
          "eq_hellblade",
          "eq_sword",
          "eq_reinforcedarmour",
          "eq_combathelmet",
        ],
        upgradeIds: [
          "up_goetic_pride_lightofsamael",
          "up_goetic_pride_tooproudtofall",
        ],
      },
      {
        code: "SR",
        name: "Herald-Sorcerer of the Cathedra",
        modelId: "md_sorcerer",
        equipmentIds: [
          "eq_troopflag",
          "eq_sword",
          "eq_cloakofthemorningstar",
          "eq_combathelmet",
          "eq_gasmask",
        ],
        upgradeIds: [
          "up_goetic_pride_lightofsamael",
          "up_rainingblood",
          "up_goetic_pride_prouddefiance",
        ],
      },
      {
        code: "HK1",
        name: "Cathedra Chain-Knight",
        modelId: "md_hellknight",
        equipmentIds: [
          "eq_tormentorchain",
          "eq_hellblade",
          "eq_sword",
          "eq_gloriouslight",
          "eq_combathelmet",
        ],
        upgradeIds: ["up_infernalchallenge"],
      },
      {
        code: "PL",
        name: "Cathedra Pit Locust",
        modelId: "md_pitlocust",
        equipmentIds: ["eq_crownofhellfire"],
      },
      {
        code: "YF1",
        name: "Cathedra Lash-Fiend",
        modelId: "md_yokefiend",
        equipmentIds: ["eq_tortureinstrument"],
      },
      {
        code: "YF2",
        name: "Cathedra Gatling-Fiend",
        modelId: "md_yokefiend",
        equipmentIds: ["eq_fiendboundgatlinggun", "eq_trenchknife"],
      },
      {
        code: "WR1",
        name: "Cathedra Wretched I",
        modelId: "md_wretched",
        equipmentIds: ["eq_trenchknife"],
      },
      {
        code: "WR2",
        name: "Cathedra Wretched II",
        modelId: "md_wretched",
        equipmentIds: ["eq_trenchknife"],
      },
    ],
  },
  {
    id: "court_sloth_800",
    name: "The Silk Bed of Sloth (800D / 6G)",
    shortLabel: "Court — Sloth (800D / 6G)",
    factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    factionName: "The Silk Bed of Sloth",
    targetDucats: 800,
    targetGlory: 6,
    summary:
      "8 models (6 DEMONIC + 2 Wretched) • Praetor (Malebranche + Gas Grenades), Sorcerer w/ Shroud of Balak & Chthonic Vessel (1☼), Witch-Knight (Ophidian + Hellblade), Hunter Infiltrator (5☼ / Reinforced Armour), Backline Torturer & Muzzled Ophidian Sniper Fiend, 2 Wretched.",
    units: [
      {
        code: "PR",
        name: "Lord of Acedia",
        modelId: "md_praetor",
        equipmentIds: [
          "eq_malebranchesword",
          "eq_gasgrenades",
          "eq_reinforcedarmour",
          "eq_combathelmet",
        ],
        upgradeIds: [
          "up_goetic_sloth_charmofacedia",
          "up_goetic_greed_blackheart",
        ],
      },
      {
        code: "SR",
        name: "Somnolent Weaver",
        modelId: "md_sorcerer",
        equipmentIds: [
          "eq_shroudofbalak",
          "eq_standardarmour",
          "eq_trenchshield",
          "eq_combathelmet",
          "eq_trenchknife",
          "eq_chthonicvessel",
        ],
        upgradeIds: [
          "up_goetic_greed_blackheart",
          "up_blessingoftheserpentmoon",
          "up_rainingblood",
        ],
      },
      {
        code: "HK",
        name: "Sloth Witch-Knight",
        modelId: "md_hellknight",
        equipmentIds: [
          "eq_ophidianrifle",
          "eq_hellblade",
          "eq_trenchknife",
          "eq_combathelmet",
        ],
        upgradeIds: ["up_dispassionategaze", "up_infernalchallenge"],
      },
      {
        code: "HL",
        name: "Stalker of Lethe",
        modelId: "md_hunterofthelefthandpath",
        equipmentIds: [
          "eq_headtaker",
          "eq_reinforcedarmour",
          "eq_combathelmet",
        ],
      },
      {
        code: "YF",
        name: "Torpor Lash-Fiend",
        modelId: "md_yokefiend",
        equipmentIds: ["eq_tortureinstrument"],
      },
      {
        code: "YF2",
        name: "Acedian Sniper-Fiend",
        modelId: "md_yokefiend",
        equipmentIds: [
          "eq_ophidianrifle",
          "eq_restrainingmuzzle",
          "eq_trenchknife",
        ],
      },
      {
        code: "WR1",
        name: "Drowsy Wretched I",
        modelId: "md_wretched",
        equipmentIds: ["eq_trenchknife"],
      },
      {
        code: "WR2",
        name: "Drowsy Wretched II",
        modelId: "md_wretched",
        equipmentIds: ["eq_trenchknife"],
      },
    ],
  },
  {
    id: "new_antioch_800",
    name: "Principality of New Antioch (800D / 6G)",
    shortLabel: "New Antioch (800D / 6G)",
    factionId: "fc_newantioch",
    factionName: "The Principality of New Antioch",
    targetDucats: 800,
    targetGlory: 6,
    summary:
      "9 models • Lieutenant (Auto Rifle) & Sniper Priest w/ Martyrdom Pills (2×1☼), Trench Cleric w/ Field Shrine (2☼), Mechanized Heavy w/ Satchel Charge, FIRETEAM Shocktroopers w/ Frag Grenades, Yeoman Rifleman & Ensign (Troop Flag 1☼), Trench Companion (1☼).",
    units: [
      {
        code: "LT",
        name: "Lieutenant Vance",
        modelId: "md_lieutenant",
        equipmentIds: [
          "eq_automaticrifle",
          "eq_sword",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_martyrdompills",
        ],
        extraKeywords: ["FIRETEAM"],
      },
      {
        code: "SP",
        name: "Brother-Marksman Jude",
        modelId: "md_sniperpriest",
        equipmentIds: [
          "eq_sniperrifle",
          "eq_trenchknife",
          "eq_combathelmet",
          "eq_martyrdompills",
        ],
      },
      {
        code: "TC",
        name: "Chaplain-Cleric Anselm",
        modelId: "md_trenchcleric",
        equipmentIds: [
          "eq_semiautomaticrifle",
          "eq_trenchclub",
          "eq_standardarmour",
          "eq_combathelmet",
          "eq_fieldshrine",
        ],
      },
      {
        code: "MHI",
        name: "Breacher-Armour Klaus",
        modelId: "md_mechanisedheavyinfantry",
        equipmentIds: [
          "eq_heavyshotgun",
          "eq_greathammer",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_satchelcharge",
        ],
        extraKeywords: ["FIRETEAM"],
      },
      {
        code: "ST1",
        name: "Fireteam Shocktrooper Alpha",
        modelId: "md_shocktrooper",
        equipmentIds: [
          "eq_submachinegun",
          "eq_sword",
          "eq_standardarmour",
          "eq_combathelmet",
          "eq_grenades",
        ],
        extraKeywords: ["FIRETEAM"],
      },
      {
        code: "ST2",
        name: "Fireteam Shocktrooper Bravo",
        modelId: "md_shocktrooper",
        equipmentIds: [
          "eq_automaticshotgun",
          "eq_greatsword",
          "eq_standardarmour",
          "eq_combathelmet",
          "eq_grenades",
        ],
        extraKeywords: ["FIRETEAM"],
      },
      {
        code: "YM1",
        name: "Yeoman Rifleman",
        modelId: "md_yeoman",
        equipmentIds: ["eq_boltactionrifle"],
      },
      {
        code: "YM2",
        name: "Yeoman Ensign",
        modelId: "md_yeoman",
        equipmentIds: ["eq_troopflag", "eq_pistol", "eq_trenchknife"],
      },
      {
        code: "DOG",
        name: "Loyal Trench Hound",
        modelId: "md_trenchcompanion",
        equipmentIds: [],
      },
    ],
  },
  {
    id: "heretic_legion_800",
    name: "Heretic Legion Assault Force (800D / 6G)",
    shortLabel: "Heretic Legion (800D / 6G)",
    factionId: "fc_hereticlegion",
    factionName: "Heretic Legions",
    targetDucats: 800,
    targetGlory: 6,
    summary:
      "8 models • Heretic Priest (Automatic Rifle 2☼ + Sacrificial Blade + Unholy Trinket), Death Commando Infiltrator (Tartarus Claws + Gas Grenades), Chorister (Unholy Hymns + Sacrificial Blade), Anointed (Anti-Materiel Rifle 3☼ + Hellblade 1☼), 4 Heretic Troopers (Incendiary, Shield Breacher, Bugler, Rifleman).",
    units: [
      {
        code: "HP",
        name: "Arch-Apostate Malakor",
        modelId: "md_hereticpriest",
        equipmentIds: [
          "eq_automaticrifle",
          "eq_sacrificialblade",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_unholytrinket",
        ],
      },
      {
        code: "DC",
        name: "Night-Stalker Commando",
        modelId: "md_hereticdeathcommando",
        equipmentIds: [
          "eq_silencedpistol",
          "eq_tartarusclaws",
          "eq_gasgrenades",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_gasmask",
        ],
      },
      {
        code: "CH",
        name: "Agonized Chorister",
        modelId: "md_hereticchorister",
        equipmentIds: [
          "eq_sacrificialblade",
          "eq_trenchshield",
          "eq_standardarmour",
          "eq_combathelmet",
          "eq_unholytrinket",
        ],
      },
      {
        code: "AHI",
        name: "Anointed Tank-Hunter",
        modelId: "md_anointedheavyinfantry",
        equipmentIds: [
          "eq_antimaterielrifle",
          "eq_hellblade",
          "eq_trenchclub",
          "eq_combathelmet",
        ],
      },
      {
        code: "HT1",
        name: "Incendiary Legionnaire",
        modelId: "md_heretictrooper",
        equipmentIds: [
          "eq_semiautomaticrifle",
          "eq_incendiaryammunition",
          "eq_hellboundsoulcontract",
          "eq_trenchknife",
        ],
      },
      {
        code: "HT2",
        name: "Breacher Trooper",
        modelId: "md_heretictrooper",
        equipmentIds: [
          "eq_automaticshotgun",
          "eq_trenchshield",
          "eq_hellboundsoulcontract",
          "eq_trenchknife",
        ],
      },
      {
        code: "HT3",
        name: "Heretic Bugler",
        modelId: "md_heretictrooper",
        equipmentIds: [
          "eq_musicalinstrument",
          "eq_pistol",
          "eq_trenchclub",
        ],
      },
      {
        code: "HT4",
        name: "Heretic Rifleman",
        modelId: "md_heretictrooper",
        equipmentIds: ["eq_boltactionrifle"],
      },
    ],
  },
];

export function instantiateStarterWarbandPreset(
  ruleset: RulesetConstants,
  presetId: string,
  side: Side,
  opts?: { deterministicIds?: boolean }
): {
  name: string;
  faction: string;
  profiles: UnitProfile[];
  totalDucats: number;
  totalGlory: number;
} {
  const preset = STARTER_WARBAND_PRESETS_V1_1.find((p) => p.id === presetId);
  if (!preset) {
    throw new Error(`Unknown starter warband preset "${presetId}".`);
  }

  const { catalog } = ruleset;
  const profiles: UnitProfile[] = [];
  let totalDucats = 0;
  let totalGlory = 0;

  for (let i = 0; i < preset.units.length; i++) {
    const spec = preset.units[i];
    const model = resolveCatalogModel(catalog, spec.modelId);
    if (!model) {
      throw new Error(
        `Starter preset "${preset.id}" references missing catalog model "${spec.modelId}".`
      );
    }

    const loadout = buildStarterCatalogUnitLoadout(
      catalog,
      model,
      preset.factionId
    );

    for (const eqId of spec.equipmentIds) {
      const eq = resolveCatalogEquipmentByIdOrName(catalog, eqId);
      if (!eq) {
        throw new Error(
          `Starter preset "${preset.id}" references missing equipment "${eqId}".`
        );
      }
      const existing = loadout.equipment.find(
        (e) => e.id.toLowerCase() === eq.id.toLowerCase()
      );
      if (existing) {
        existing.count = (existing.count ?? 1) + 1;
      } else {
        loadout.equipment.push({
          id: eq.id,
          name: eq.name,
          count: 1,
          ...(eq.abilityIds ? { abilityIds: [...eq.abilityIds] } : {}),
        });
      }
    }

    const purchasedUpgrades: string[] = [];
    for (const upId of spec.upgradeIds ?? []) {
      const paidDef = PAID_UNIT_ENTRY_UPGRADES.find((d) => d.id === upId);
      const entry =
        catalog.upgrades[upId] ??
        catalog.abilities[upId] ??
        (paidDef ? { id: paidDef.id, name: paidDef.name } : undefined);
      if (!entry) {
        throw new Error(
          `Starter preset "${preset.id}" references missing upgrade "${upId}".`
        );
      }
      if (!loadout.upgrades.some((u) => u.id === entry.id)) {
        loadout.upgrades.push({ id: entry.id, name: entry.name });
      }
      if (paidDef && !purchasedUpgrades.includes(paidDef.id)) {
        purchasedUpgrades.push(paidDef.id);
      }
    }

    for (const abId of spec.abilityIds ?? []) {
      const ab = catalog.abilities[abId] ?? { id: abId, name: abId };
      if (!loadout.abilities.some((a) => a.id === ab.id)) {
        loadout.abilities.push({ id: ab.id, name: ab.name });
      }
    }

    const baseKeywords = Array.from(
      new Set([...(model.keywords ?? []), ...(spec.extraKeywords ?? [])])
    );

    const cleanName =
      spec.name.charAt(0).toUpperCase() + spec.name.slice(1);

    const draftProfile: UnitProfile = {
      id: opts?.deterministicIds
        ? `preset_${side}_${preset.id}_${i + 1}`
        : `preset_${side}_${preset.id}_${i + 1}_${Math.random()
            .toString(36)
            .slice(2, 6)}`,
      code: spec.code,
      name: cleanName,
      unitType: model.name,
      unitTypeLabel: model.name,
      modelId: model.id,
      factionId: preset.factionId,
      side,
      base: structuredClone(model.base),
      silhouetteHeight: model.silhouetteHeight ?? 1.5,
      move: model.defaultMove ?? model.movement ?? 6,
      fly: Boolean(model.fly),
      keywords: baseKeywords,
      auras: [],
      loadout,
      ...(purchasedUpgrades.length > 0 ? { purchasedUpgrades } : {}),
    };

    const metrics = computeUnitWeregildAndStats({
      state: null,
      ruleset,
      factionId: preset.factionId,
      profile: draftProfile,
    });

    const mergedKws = Array.from(
      new Set([...metrics.keywords, ...(spec.extraKeywords ?? [])])
    );
    draftProfile.keywords = mergedKws;
    draftProfile.loadout!.keywords = mergedKws
      .map((kw) => resolveKeywordRefFromLabel(catalog, kw))
      .filter((k) => Boolean(k.name));
    draftProfile.fly = metrics.fly;
    draftProfile.auras = metrics.auras;
    draftProfile.stats = {
      meleeDice: metrics.meleeDice,
      rangedDice: metrics.rangedDice,
      armour: metrics.armour,
      costDucats: metrics.costDucats,
      costGlory: metrics.costGlory,
    };
    draftProfile.rangedDice = metrics.rangedDice;
    draftProfile.meleeDice = metrics.meleeDice;
    draftProfile.armour = metrics.armour;
    draftProfile.ducats = metrics.costDucats;
    draftProfile.glory = metrics.costGlory;

    profiles.push(draftProfile);
  }

  const synthState: MatchState = {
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
      south:
        side === "south"
          ? { name: preset.shortLabel, faction: preset.factionId, profiles }
          : { name: "Opp", profiles: [] },
      north:
        side === "north"
          ? { name: preset.shortLabel, faction: preset.factionId, profiles }
          : { name: "Opp", profiles: [] },
    },
    units: {},
    rollLog: [],
    note: "",
  };

  totalDucats = 0;
  totalGlory = 0;
  for (let i = 0; i < profiles.length; i++) {
    const p = profiles[i];
    const spec = preset.units[i];
    const metrics = computeUnitWeregildAndStats({
      state: synthState,
      ruleset,
      factionId: preset.factionId,
      profile: p,
    });
    const mergedKws = Array.from(
      new Set([...metrics.keywords, ...(spec.extraKeywords ?? [])])
    );
    p.keywords = mergedKws;
    p.loadout!.keywords = mergedKws
      .map((kw) => resolveKeywordRefFromLabel(catalog, kw))
      .filter((k) => Boolean(k.name));
    p.fly = metrics.fly;
    p.auras = metrics.auras;
    p.stats = {
      meleeDice: metrics.meleeDice,
      rangedDice: metrics.rangedDice,
      armour: metrics.armour,
      costDucats: metrics.costDucats,
      costGlory: metrics.costGlory,
    };
    p.rangedDice = metrics.rangedDice;
    p.meleeDice = metrics.meleeDice;
    p.armour = metrics.armour;
    p.ducats = metrics.costDucats;
    p.glory = metrics.costGlory;
    totalDucats += metrics.costDucats;
    totalGlory += metrics.costGlory;
  }

  // Deterministically link default Fireteam pairs (e.g. New Antioch FT1/FT2)
  const inferredPairs = inferDefaultFireteamPairingsForRoster(
    profiles,
    catalog,
    preset.factionId
  );
  if (inferredPairs.length > 0) {
    applyFireteamPairingsToProfiles(profiles, inferredPairs);
  }

  return {
    name: preset.shortLabel,
    faction: preset.factionId,
    profiles,
    totalDucats,
    totalGlory,
  };
}
