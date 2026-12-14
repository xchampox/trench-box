import type {
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../../engine/types";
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
      "6 models • Praetor w/ Cloak of the Morningstar (3☼), Sorcerer w/ mandatory Pride Troop Flag (10D HELD + 1H gear), 2 Hell Knights w/ Tormentor Chain (3☼), 2 Wretched w/ Shovels.",
    units: [
      {
        code: "PR",
        name: "Arch-Praetor Samael",
        modelId: "md_praetor",
        equipmentIds: [
          "eq_serpentassaultgun",
          "eq_malebranchesword",
          "eq_headtaker",
          "eq_combathelmet",
          "eq_cloakofthemorningstar",
        ],
        upgradeIds: [
          "up_goetic_pride_prouddefiance",
          "up_goetic_pride_lightofsamael",
        ],
      },
      {
        code: "SR",
        name: "Herald-Sorcerer of the Cathedra",
        modelId: "md_sorcerer",
        equipmentIds: [
          "eq_troopflag",
          "eq_headtaker",
          "eq_standardarmour",
          "eq_combathelmet",
          "eq_crownofhellfire",
          "eq_unholytrinket",
        ],
        upgradeIds: [
          "up_blessingoftheserpentmoon",
          "up_goetic_pride_tooproudtofall",
        ],
      },
      {
        code: "HK1",
        name: "Cathedra Chain-Knight",
        modelId: "md_hellknight",
        equipmentIds: [
          "eq_tormentorchain",
          "eq_greatsword",
          "eq_sword",
          "eq_combathelmet",
          "eq_gasmask",
          "eq_unholytrinket",
        ],
        upgradeIds: ["up_infernalchallenge"],
      },
      {
        code: "HK2",
        name: "Ophidian Hell Knight",
        modelId: "md_hellknight",
        equipmentIds: [
          "eq_ophidianrifle",
          "eq_greathammer",
          "eq_combathelmet",
          "eq_unholytrinket",
        ],
        upgradeIds: ["up_woundedpride", "ab_corpsecandles"],
      },
      {
        code: "WR1",
        name: "Thrall Sapper I",
        modelId: "md_wretched",
        equipmentIds: ["eq_blunderbuss", "eq_shovel"],
      },
      {
        code: "WR2",
        name: "Thrall Sapper II",
        modelId: "md_wretched",
        equipmentIds: ["eq_pistol", "eq_trenchclub"],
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
      "6 models • Mandatory Sorcerer w/ Shroud of Balak (50D) & Chthonic Vessel (1☼), Hunter of the Left-Hand Path Infiltrator (5☼ / 0D), Praetor, Witch-Knight Hell Knight, Yoke Fiend, Wretched.",
    units: [
      {
        code: "SR",
        name: "Somnolent Weaver",
        modelId: "md_sorcerer",
        equipmentIds: [
          "eq_shroudofbalak",
          "eq_chthonicvessel",
          "eq_hellblade",
          "eq_standardarmour",
          "eq_combathelmet",
        ],
        upgradeIds: [
          "up_goetic_sloth_charmofacedia",
          "up_goetic_sloth_daemoniummeridianum",
          "up_blessingoftheserpentmoon",
          "ab_auxiliasorcerer",
        ],
      },
      {
        code: "HL",
        name: "Stalker of Lethe",
        modelId: "md_hunterofthelefthandpath",
        equipmentIds: [
          "eq_headtaker",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_incendiarygrenades",
        ],
      },
      {
        code: "PR",
        name: "Lord of Acedia",
        modelId: "md_praetor",
        equipmentIds: [
          "eq_serpentassaultgun",
          "eq_malebranchesword",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_unholytrinket",
        ],
        upgradeIds: ["up_slavemaster", "up_entropysarrow"],
      },
      {
        code: "HK",
        name: "Sloth Witch-Knight",
        modelId: "md_hellknight",
        equipmentIds: ["eq_ophidianrifle", "eq_hellblade"],
        upgradeIds: ["up_dispassionategaze", "up_infernalchallenge"],
      },
      {
        code: "YF",
        name: "Torpor Lash-Fiend",
        modelId: "md_yokefiend",
        equipmentIds: ["eq_tortureinstrument"],
      },
      {
        code: "WR",
        name: "Drowsy Trench-Wretch",
        modelId: "md_wretched",
        equipmentIds: ["eq_shovel"],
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
      "9 models • Lieutenant & Sniper Priest w/ Martyrdom Pills (2×1☼), Cleric w/ Field Shrine (2☼), Mechanized Heavy, FIRETEAM Shocktroopers, Yeomen w/ Shovel & Troop Flag (1☼), Trench Companion (1☼).",
    units: [
      {
        code: "LT",
        name: "Lieutenant Vance",
        modelId: "md_lieutenant",
        equipmentIds: [
          "eq_automaticpistol",
          "eq_sword",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_binoculars",
          "eq_martyrdompills",
        ],
      },
      {
        code: "SP",
        name: "Brother-Marksman Jude",
        modelId: "md_sniperpriest",
        equipmentIds: [
          "eq_sniperrifle",
          "eq_sword",
          "eq_standardarmour",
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
          "eq_sword",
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
      },
      {
        code: "ST1",
        name: "Fireteam Shocktrooper Alpha",
        modelId: "md_shocktrooper",
        equipmentIds: [
          "eq_submachinegun",
          "eq_sword",
          "eq_standardarmour",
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
        ],
        extraKeywords: ["FIRETEAM"],
      },
      {
        code: "YM1",
        name: "Yeoman Sapper",
        modelId: "md_yeoman",
        equipmentIds: ["eq_boltactionrifle", "eq_shovel"],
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
      "8 models • Heretic Priest w/ Blasphemous Staff (2☼), Death Commando Infiltrator, Anointed w/ Anti-Materiel Rifle (3☼), Chorister, 3 Troopers (Incendiary Ammo, Shovel, Troop Flag 1☼), Wretched.",
    units: [
      {
        code: "HP",
        name: "Arch-Apostate Malakor",
        modelId: "md_hereticpriest",
        equipmentIds: [
          "eq_automaticshotgun",
          "eq_blasphemousstaff",
          "eq_sacrificialblade",
          "eq_reinforcedarmour",
          "eq_combathelmet",
        ],
      },
      {
        code: "DC",
        name: "Night-Stalker Commando",
        modelId: "md_hereticdeathcommando",
        equipmentIds: [
          "eq_silencedpistol",
          "eq_tartarusclaws",
          "eq_reinforcedarmour",
          "eq_combathelmet",
          "eq_gasmask",
          "eq_gasgrenades",
        ],
      },
      {
        code: "AHI",
        name: "Anointed Tank-Hunter",
        modelId: "md_anointedheavyinfantry",
        equipmentIds: [
          "eq_antimaterielrifle",
          "eq_greatsword",
          "eq_combathelmet",
        ],
      },
      {
        code: "CH",
        name: "agonized Chorister",
        modelId: "md_hereticchorister",
        equipmentIds: [
          "eq_shotgun",
          "eq_trenchshield",
          "eq_sword",
          "eq_standardarmour",
          "eq_unholytrinket",
        ],
      },
      {
        code: "HT1",
        name: "Incendiary Legionnaire",
        modelId: "md_heretictrooper",
        equipmentIds: [
          "eq_semiautomaticrifle",
          "eq_incendiaryammunition",
          "eq_trenchclub",
          "eq_standardarmour",
          "eq_combathelmet",
        ],
      },
      {
        code: "HT2",
        name: "Heretic Sapper-Bugler",
        modelId: "md_heretictrooper",
        equipmentIds: [
          "eq_pistol",
          "eq_sword",
          "eq_shovel",
          "eq_musicalinstrument",
          "eq_mountaineerkit",
        ],
      },
      {
        code: "HT3",
        name: "Banner-Bound Trooper",
        modelId: "md_heretictrooper",
        equipmentIds: [
          "eq_troopflag",
          "eq_pistol",
          "eq_sword",
          "eq_hellboundsoulcontract",
        ],
      },
      {
        code: "WH",
        name: "Penitent Wretched",
        modelId: "md_wretchedheretic",
        equipmentIds: ["eq_shotgun"],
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

  return {
    name: preset.shortLabel,
    faction: preset.factionId,
    profiles,
    totalDucats,
    totalGlory,
  };
}
