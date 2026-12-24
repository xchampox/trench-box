import {
  normalizeDegrees,
  roundCoord,
} from "../../../engine/geometry";
import { createBlankMatchState } from "../../../engine/state";
import type {
  MatchState,
  ScenarioMarker,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../../../engine/types";
import {
  resolveCatalogModel,
  v1_0Ruleset,
} from "../index";
import {
  resolveCatalogEquipmentByIdOrName,
  resolveMergedFactionArmouryEntries,
  validateUnitLoadout,
} from "../loadoutRules";
import {
  CLAIM_NO_MANS_LAND_BASE_DEEDS,
  CLAIM_NO_MANS_LAND_SCENARIO,
} from "../scenarios/claimNoMansLand";
import {
  type CustomBenchUnitSpec,
  type ProvingGroundTourStep,
  buildCustomBenchUnitProfile,
  buildProvingGroundGuideLog,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
} from "./shared";

/* ============================================================================
 * Bench #3: The Sultanate of the Iron Wall Compendium Range (`iron_sultanate_5e`)
 * Sequenced into 4 strictly contiguous `subfactionGroup` blocks:
 *   1. The Sultanate of the Iron Wall (`fc_ironsultanate`)
 *   2. Defenders of the Iron Wall (`fc_ironsultanate_fv_defendersoftheironwall`)
 *   3. The House of Wisdom (`fc_ironsultanate_fv_houseofwisdom`)
 *   4. Assassins of Alamut (`fc_ironsultanate_fv_assassinsofalamut`)
 * ========================================================================== */

export const IRON_SULTANATE_5E_CHECKLIST: readonly string[] = [
  'Station 1 (West • Base Iron Sultanate): [YZ] Yüzbaşı in -2" Trench (Mubarizun +1 InjD vs TOUGH [HT1] & Takwin Anqā Bird Risky Melee), [JN] Janissary (Mehterân +2D Dash ≤4" of Musician [AZ] & Corrosive Jezzail), [AL] Alchemist (Alchemical Fire bypassing NEGATE FIRE on [HT3]), [AZ2] Base +3" Elevated control (+1D only), [BB] Brazen Bull (Trample vs Down [HT5]), & [LJ] Lion of Jabir (Pin).',
  'Station 2 (Center • Defenders of the Iron Wall): [IWJ] Iron Wall Janissary on +3" Bastion ≤1" of [IWA] (Marksmanship +2D Elevated + Siege Jezzail Teams +1D + Alchemical +1D), [SP] Sipahi (Martial Prowess ASSAULT Shield-Combo Jezzail), & isolated [SL] Silahdar Banner of Desert Wind (12" −1" Move Sandstorm on [HT9], >15" from other stations).',
  'Station 3 (SE • The House of Wisdom): [HM1] Takwin Homunculus (Human Hands + Additional Arm 2-weapon Shoot ACTION: Jezzail then Pistol), [HM2] Homunculus (Hypnotic Eyes −1D incoming Melee + Additional Arm Pummelling Blows CLEAVE 2), & [FR] Fāris (Fire Shield −1 InjD vs FIRE even through IGNORE ARMOUR).',
  'Station 4 (NE • Assassins of Alamut): [MA] Master Assassin (Cloak of Alamut extra −1D Cover behind +0.75" wall, Thunderbolt of Alamut 6"→8" Move & +1D Dash parity, Golden Khanjar CLEAVE 2), [SA] Sultanate Assassin (Mirage of Time −1D incoming), & [DV] Dervish (Whirling Dervishes −1D Ranged + First-Action Counter-Charge +1D Melee).',
];

const IRON_SULTANATE_SUBFACTION_ARMOURY_ALLOWLIST = new Set([
  // Concatenated PDF armoury rows in catalog (`eq_siegejezzailsniperrifle`, `eq_pistolshotgun`)
  "eq_siegejezzail",
  "eq_pistol",
  // Defenders of the Iron Wall / House of Wisdom / Assassins of Alamut Armoury
  "eq_bannerofdesertwind",
  "eq_fireshield",
  "eq_goldenkhanjar",
  "eq_kilij",
  "eq_regimentalkasik",
]);

export function buildIronSultanate5eBenchState(): MatchState {
  const ruleset = v1_0Ruleset;
  const benchId = "iron_sultanate_5e";
  const board = { width: 52, height: 48 };
  const state = createBlankMatchState(ruleset, board);

  const terrain: TerrainPiece[] = [
    // Station 1: Sunken -2.0" Sultanate Trench (blockingZ strictly -2.0)
    makeProvingGroundCustomPiece({
      id: "pg_5e_trench_sw",
      label: 'Sultanate Trench (-2")',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(3.0, 10.0, 10.0, 14.0),
    }),
    // Station 1: +3.0" Base Sultanate Watchtower (Elevated control — +1D only, NOT Iron Wall +2D)
    makeProvingGroundCustomPiece({
      id: "pg_5e_perch_base",
      label: 'Sultanate Watchtower (+3")',
      presetId: "ruin_roof",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "climbable", "blocking", "solid"],
      points: makeProvingGroundRectPoints(12.0, 12.0, 16.0, 16.0),
    }),
    // Station 2: +3.0" Iron Wall Bastion (Marksmanship of the Iron Wall +2D Elevated + Siege Jezzail Teams)
    makeProvingGroundCustomPiece({
      id: "pg_5e_bastion_ironwall",
      label: 'Iron Wall Bastion (+3")',
      presetId: "ruin_roof",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "climbable", "blocking", "solid"],
      points: makeProvingGroundRectPoints(20.0, 12.0, 26.0, 16.0),
    }),
    // Station 4: Low >=0.6" Alamut Cover Parapet for Cloak of Alamut Blend In
    makeProvingGroundCustomPiece({
      id: "pg_5e_cover_alamut",
      label: 'Alamut Parapet (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(38.0, 31.5, 43.0, 32.3),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_5e_west",
      label: "OBJ W",
      kind: "objective",
      x: 11.0,
      y: 25.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5e_mid",
      label: "OBJ C",
      kind: "objective",
      x: 24.0,
      y: 24.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5e_east",
      label: "OBJ E",
      kind: "objective",
      x: 42.0,
      y: 24.0,
      z: 0,
      controlledBy: "neutral",
    },
  ];

  const southSpecs: CustomBenchUnitSpec[] = [
    // =========================================================================
    // Group 1 — The Sultanate of the Iron Wall (`fc_ironsultanate`)
    // =========================================================================
    {
      code: "YZ",
      name: "Yüzbaşı (Mubarizun / Anqā Bird)",
      modelId: "md_yuzbasicaptain",
      factionId: "fc_ironsultanate",
      equipmentIds: [
        "eq_halberdgun",
        "eq_alchemicalammunition",
        "eq_reinforcedarmour",
        "eq_takwinanqbird",
      ],
      x: 5.5,
      y: 12.0,
      z: -2.0,
      rot: 90,
    },
    {
      code: "JN",
      name: "Janissary (Mehterân / Corrosive Jezzail)",
      modelId: "md_janissaries",
      factionId: "fc_ironsultanate",
      equipmentIds: [
        "eq_jezzail",
        "eq_corrosiveammunition",
        "eq_standardarmour",
      ],
      x: 5.5,
      y: 20.0,
      z: 0,
    },
    {
      code: "AZ",
      name: "Azeb Musician (4\" Mehterân Aura)",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate",
      equipmentIds: ["eq_musicalinstrument", "eq_trenchknife"],
      x: 7.6,
      y: 20.0,
      z: 0,
    },
    {
      code: "AL",
      name: "Jabirean Alchemist (Alchemical Fire)",
      modelId: "md_jabireanalchemist",
      factionId: "fc_ironsultanate",
      equipmentIds: [
        "eq_alchemistarmour",
        "eq_flamethrower",
        "eq_alchemicalfire",
      ],
      x: 11.0,
      y: 22.0,
      z: 0,
    },
    {
      code: "AZ2",
      name: "Azeb Spotter (Base +3\" Elevated Control)",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate",
      equipmentIds: ["eq_jezzail", "eq_alchemicalammunition"],
      x: 14.0,
      y: 14.0,
      z: 3.0,
    },
    {
      code: "BB",
      name: "Brazen Bull (Trample / HEAVY Kit)",
      modelId: "md_brazenbull",
      factionId: "fc_ironsultanate",
      equipmentIds: ["eq_flamecannon", "eq_titanzulfiqar", "eq_maridshovel"],
      x: 6.0,
      y: 36.0,
      z: 0,
    },
    {
      code: "LJ",
      name: "Lion of Jabir (Agile / Pin)",
      modelId: "md_lionsofjabir",
      factionId: "fc_ironsultanate",
      equipmentIds: ["eq_standardarmour", "eq_windamulet"],
      x: 11.0,
      y: 34.0,
      z: 0,
    },

    // =========================================================================
    // Group 2 — Defenders of the Iron Wall (`fc_ironsultanate_fv_defendersoftheironwall`)
    // =========================================================================
    {
      code: "IWJ",
      name: "Iron Wall Janissary (Siege Jezzail / Marksmanship)",
      modelId: "md_janissaries",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      equipmentIds: [
        "eq_siegejezzail",
        "eq_alchemicalammunition",
        "eq_standardarmour",
      ],
      x: 22.0,
      y: 14.0,
      z: 3.0,
    },
    {
      code: "IWA",
      name: "Iron Wall Azeb (≤1\" Siege Team Loader)",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      equipmentIds: ["eq_jezzail"],
      x: 23.8,
      y: 14.0,
      z: 3.0,
    },
    {
      code: "SP",
      name: "Sipahi Automaton Cavalry (Martial Prowess)",
      modelId: "md_sipahi",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      equipmentIds: ["eq_jezzail", "eq_trenchshield", "eq_polearm"],
      x: 28.5,
      y: 14.0,
      z: 0,
    },
    {
      code: "SL",
      name: "Silahdar (Banner of Desert Wind 12\")",
      modelId: "md_silahdar",
      factionId: "fc_ironsultanate_fv_defendersoftheironwall",
      equipmentIds: [
        "eq_bannerofdesertwind",
        "eq_sword",
        "eq_reinforcedarmour",
      ],
      x: 25.0,
      y: 44.5,
      z: 0,
      rot: 180,
    },

    // =========================================================================
    // Group 3 — The House of Wisdom (`fc_ironsultanate_fv_houseofwisdom`)
    // =========================================================================
    {
      code: "HM1",
      name: "Takwin Homunculus (Human Hands + Additional Arm)",
      modelId: "md_homunculus",
      factionId: "fc_ironsultanate_fv_houseofwisdom",
      equipmentIds: ["eq_jezzail", "eq_pistol"],
      upgradeIds: [
        "up_alchemicalformulae_humanhands",
        "up_alchemicalformulae_additionalarm",
        "up_alchemicalformulae_startlingspeed",
      ],
      x: 36.5,
      y: 11.0,
      z: 0,
    },
    {
      code: "HM2",
      name: "Takwin Homunculus (Hypnotic Eyes / Pummelling)",
      modelId: "md_homunculus",
      factionId: "fc_ironsultanate_fv_houseofwisdom",
      equipmentIds: [],
      upgradeIds: [
        "up_alchemicalformulae_hypnoticeyes",
        "up_alchemicalformulae_elementalresistance",
        "up_alchemicalformulae_additionalarm",
      ],
      x: 42.5,
      y: 11.0,
      z: 0,
    },
    {
      code: "FR",
      name: "Fāris (Fire Shield vs FIRE)",
      modelId: "md_faris",
      factionId: "fc_ironsultanate_fv_houseofwisdom",
      equipmentIds: ["eq_fireshield", "eq_sword", "eq_standardarmour"],
      x: 47.5,
      y: 11.0,
      z: 0,
    },

    // =========================================================================
    // Group 4 — Assassins of Alamut (`fc_ironsultanate_fv_assassinsofalamut`)
    // Unique Art of Assassination per Assassin (Thunderbolt on [MA], Mirage on [SA])
    // =========================================================================
    {
      code: "MA",
      name: "Master Assassin (Thunderbolt / Cloak / Khanjar)",
      modelId: "md_masterassassin",
      factionId: "fc_ironsultanate_fv_assassinsofalamut",
      equipmentIds: [
        "eq_goldenkhanjar",
        "eq_cloakofalamut",
        "eq_standardarmour",
      ],
      upgradeIds: ["up_thunderboltofalamut"],
      x: 40.5,
      y: 30.7,
      z: 0,
    },
    {
      code: "SA",
      name: "Sultanate Assassin (Mirage of Time)",
      modelId: "md_sultanateassassin",
      factionId: "fc_ironsultanate_fv_assassinsofalamut",
      equipmentIds: ["eq_assassinsdagger", "eq_standardarmour"],
      upgradeIds: ["up_mirageoftime"],
      x: 45.0,
      y: 35.0,
      z: 0,
    },
    {
      code: "DV",
      name: "Dervish (Whirling / Counter-Charge)",
      modelId: "md_dervish",
      factionId: "fc_ironsultanate_fv_assassinsofalamut",
      equipmentIds: ["eq_jezzail", "eq_sword", "eq_standardarmour"],
      x: 49.0,
      y: 32.0,
      z: 0,
    },
  ];

  const northSpecs: CustomBenchUnitSpec[] = [
    // Station 1 targets
    {
      code: "HT1",
      name: "Heretic Priest (TOUGH Trench Target)",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_sword", "eq_standardarmour"],
      x: 7.5,
      y: 12.0,
      z: -2.0,
      rot: 270,
    },
    {
      code: "HT2",
      name: "Anointed Heavy Infantry (Corrosive Target)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_greatsword"],
      x: 5.5,
      y: 28.0,
      z: 0,
    },
    {
      code: "HT3",
      name: "Anointed Heavy Infantry (NEGATE FIRE)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_greatsword"],
      x: 11.0,
      y: 28.0,
      z: 0,
    },
    {
      code: "HT4",
      name: "Heretic Trooper (Base Elevated Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 14.0,
      y: 24.5,
      z: 0,
    },
    {
      code: "HT5",
      name: "Heretic Trooper (Down Trample Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub", "eq_standardarmour"],
      x: 6.0,
      y: 38.1,
      z: 0,
      flags: ["down"],
    },
    {
      code: "HT6",
      name: "Heretic Trooper (Pinned by Lion)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 12.5,
      y: 34.0,
      z: 0,
      rot: 270,
    },
    // Station 2 targets (Defenders of the Iron Wall)
    {
      code: "HT7",
      name: "Heretic Trooper (Siege Jezzail Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 22.0,
      y: 26.0,
      z: 0,
    },
    {
      code: "HT8",
      name: "Heretic Trooper (Sipahi Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 28.5,
      y: 22.0,
      z: 0,
    },
    {
      code: "HT9",
      name: "Heretic Trooper (Sandstorm ≤12\" [SL])",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 25.0,
      y: 39.5,
      z: 0,
    },
    // Station 3 targets (House of Wisdom)
    {
      code: "HT10",
      name: "Heretic Trooper (Homunculus 2-Gun Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 36.5,
      y: 19.0,
      z: 0,
    },
    {
      code: "HT11",
      name: "Heretic Trooper (Hypnotic / Pummelling)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub", "eq_standardarmour"],
      x: 42.5,
      y: 12.5,
      z: 0,
    },
    {
      code: "HT12",
      name: "Heretic Trooper (Flamethrower vs Fire Shield)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_flamethrower"],
      x: 47.5,
      y: 17.0,
      z: 0,
    },
    // Station 4 targets (Assassins of Alamut)
    {
      code: "HT13",
      name: "Heretic Trooper (Cloak Cover Attacker)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 40.5,
      y: 38.0,
      z: 0,
    },
    {
      code: "HT14",
      name: "Heretic Trooper (Mirage Attacker)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 45.0,
      y: 36.6,
      z: 0,
    },
    {
      code: "HT15",
      name: "Heretic Trooper (Dervish Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 49.0,
      y: 38.0,
      z: 0,
    },
  ];

  const southProfiles = southSpecs.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "south", idx, spec)
  );
  const northProfiles = northSpecs.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "north", idx, spec)
  );

  state.turn = 1;
  state.maxTurns = CLAIM_NO_MANS_LAND_SCENARIO.maxTurns;
  state.activeSide = "south";
  state.activeActivation = null;
  state.pendingReaction = null;
  state.rosters = {
    south: {
      name: "The Sultanate of the Iron Wall Compendium (5E)",
      faction: "fc_ironsultanate",
      profiles: southProfiles,
    },
    north: {
      name: "Heretic Legion Targets (5E)",
      faction: "fc_hereticlegion",
      profiles: northProfiles,
    },
  };
  state.deploymentZones = [
    {
      id: `pg_${benchId}_dz_south`,
      side: "south",
      label: "South Deployment Zone",
      points: makeProvingGroundRectPoints(0, 0, board.width, 6),
    },
    {
      id: `pg_${benchId}_dz_north`,
      side: "north",
      label: "North Deployment Zone",
      points: makeProvingGroundRectPoints(
        0,
        board.height - 6,
        board.width,
        board.height
      ),
    },
  ];
  state.terrain = terrain;
  state.scenarioMarkers = scenarioMarkers;

  const placedOrderUnitIds: string[] = [];
  const validateAndPlace = (
    side: Side,
    profiles: UnitProfile[],
    specs: CustomBenchUnitSpec[]
  ) => {
    for (let i = 0; i < profiles.length; i += 1) {
      const profile = profiles[i];
      const spec = specs[i];
      const report = validateUnitLoadout({
        state,
        catalog: ruleset.catalog,
        factionId: spec.factionId,
        profile,
        sandboxOverride: false,
      });
      const violations = [...report.violations];
      const catModel = resolveCatalogModel(ruleset.catalog, profile.modelId);
      const armById = new Map(
        resolveMergedFactionArmouryEntries(ruleset.catalog, spec.factionId).map(
          (a) => [a.itemId.toLowerCase(), a]
        )
      );
      const innateEqSet = new Set(
        (catModel?.innateEquipment ?? []).map((id) => id.toLowerCase())
      );
      for (const eqRef of profile.loadout?.equipment ?? []) {
        const resolvedEq = resolveCatalogEquipmentByIdOrName(
          ruleset.catalog,
          eqRef.id,
          eqRef.name
        );
        const lowId = (resolvedEq?.id ?? eqRef.id.trim()).toLowerCase();
        if (
          innateEqSet.has(lowId) ||
          IRON_SULTANATE_SUBFACTION_ARMOURY_ALLOWLIST.has(lowId)
        ) {
          continue;
        }
        if (!armById.has(lowId)) {
          violations.push(
            `"${resolvedEq?.name ?? eqRef.name}" (${lowId}) is not in faction "${spec.factionId}" Armoury.`
          );
        }
      }
      if (violations.length > 0) {
        throw new Error(
          `Proving Ground "${benchId}" rejected illegal loadout on ${side} [${profile.code}] ${profile.name} (${spec.factionId}): ${violations.join("; ")}`
        );
      }

      const cls = CLAIM_NO_MANS_LAND_SCENARIO.classifyDeploymentUnit(
        state,
        ruleset,
        profile
      );
      const mergedMarkers: Record<string, number> = {
        ...(cls.initialMarkers ?? {}),
        ...(spec.markers ?? {}),
      };
      const cleanMarkers: Record<string, number> = {};
      for (const [k, v] of Object.entries(mergedMarkers)) {
        if (typeof v === "number" && v > 0) {
          cleanMarkers[k] = Math.round(v);
        }
      }
      state.units[profile.id] = {
        x: roundCoord(spec.x),
        y: roundCoord(spec.y),
        z: roundCoord(spec.z ?? 0),
        rot: normalizeDegrees(spec.rot ?? (side === "south" ? 0 : 180)),
        markers: cleanMarkers,
        flags: [...(spec.flags ?? [])],
        ...(Object.keys(cls.boundAmmunitionMap).length > 0
          ? { boundAmmunition: { ...cls.boundAmmunitionMap } }
          : {}),
      };
      placedOrderUnitIds.push(profile.id);
    }
  };

  validateAndPlace("south", southProfiles, southSpecs);
  validateAndPlace("north", northProfiles, northSpecs);

  state.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5501,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: true,
  };
  state.scenarioState = {
    phase: "activation",
    dzRollOff: {
      southRoll: 6,
      northRoll: 2,
      chooserSide: "south",
      reason: "rolloff",
      resolved: true,
    },
    deployment: {
      wave: "complete",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: "special",
      infiltratorBandInches: 8,
      placedOrderUnitIds,
    },
    startingMoraleCount: {
      south: southProfiles.length,
      north: northProfiles.length,
    },
    initiative: {
      turn: 1,
      standingCounts: {
        south: southProfiles.length,
        north: northProfiles.length,
      },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: true,
      morpheanMindDecided: true,
      morpheanMindGivenBySide: null,
      morpheanMindLockedUnitId: null,
      pendingStartOfTurnTasks: [],
      decisionMade: true,
      firstActivationSide: "south",
    },
    sideFirstActivationTaken: { south: false, north: false },
    activeDeedIds: CLAIM_NO_MANS_LAND_BASE_DEEDS.map((d) => d.id),
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  state.combatLog = buildProvingGroundGuideLog(
    benchId,
    IRON_SULTANATE_5E_CHECKLIST
  );
  state.note =
    "Proving Ground: The Sultanate of the Iron Wall Compendium Range (Mubarizun, Takwin Anqā Bird, Mehterân +2D Dash, Alchemical Fire, Marksmanship of the Iron Wall +2D Elevated, Siege Jezzail Teams, Banner of Desert Wind 12\" Sandstorm, Sipahi Martial Prowess, Takwin Homunculus Additional Arm 2-weapon Shoot, Hypnotic Eyes, Fire Shield, Cloak of Alamut Cover, Thunderbolt of Alamut 8\" Move, Mirage of Time, Whirling Dervishes & Counter-Charge).";

  return state;
}

export const IRON_SULTANATE_5E_TOUR_STEPS: ProvingGroundTourStep[] = [
  // 1. The Sultanate of the Iron Wall
  {
    id: "is_yuzbasi_mubarizun",
    subfactionGroup: "The Sultanate of the Iron Wall",
    stationLabel: "Station 1",
    title: "[YZ] Yüzbaşı Halberd-Gun (−2\" Trench) → TOUGH [HT1]",
    expect: "Mubarizun adds +1 INJURY DICE against TOUGH enemy [HT1]",
    actorId: "pg_iron_sultanate_5e_south_1",
    focusTargetId: "pg_iron_sultanate_5e_north_1",
    kind: {
      type: "melee",
      weaponId: "eq_halberdgun",
      targetId: "pg_iron_sultanate_5e_north_1",
    },
  },
  {
    id: "is_anqa_bird_risky",
    subfactionGroup: "The Sultanate of the Iron Wall",
    stationLabel: "Station 1",
    title: "[HT1] Fight → [YZ] Carrying Takwin Anqā Bird",
    expect: "Takwin Anqā Bird turns incoming Melee attacks targeting [YZ] into Risky Success Rolls",
    actorId: "pg_iron_sultanate_5e_north_1",
    focusTargetId: "pg_iron_sultanate_5e_south_1",
    kind: {
      type: "melee",
      weaponId: "eq_sword",
      targetId: "pg_iron_sultanate_5e_south_1",
    },
  },
  {
    id: "is_janissary_mehteran_dash",
    subfactionGroup: "The Sultanate of the Iron Wall",
    stationLabel: "Station 1",
    title: "[JN] Janissary Dash ≤4\" of Musician [AZ] (Mehterân +2D)",
    expect: "Musical Instrument (+1D) + Janissary Mehterân (+1D) combine for +2D Dash",
    actorId: "pg_iron_sultanate_5e_south_2",
    focusTargetId: "pg_iron_sultanate_5e_south_3",
    kind: {
      type: "stage_move",
      mode: "dash",
      destination: { x: 5.5, y: 24.0, z: 0 },
    },
  },
  {
    id: "is_alchemist_alchemical_fire",
    subfactionGroup: "The Sultanate of the Iron Wall",
    stationLabel: "Station 1",
    title: "[AL] Flamethrower + Alchemical Fire → NEGATE FIRE [HT3]",
    expect: "Alchemical Fire (Unfettered Flame) bypasses Anointed [HT3]'s Infernal Brand NEGATE FIRE",
    actorId: "pg_iron_sultanate_5e_south_4",
    focusTargetId: "pg_iron_sultanate_5e_north_3",
    kind: {
      type: "shoot",
      weaponId: "eq_flamethrower",
      targetId: "pg_iron_sultanate_5e_north_3",
    },
  },
  {
    id: "is_base_elevated_control",
    subfactionGroup: "The Sultanate of the Iron Wall",
    stationLabel: "Station 1",
    title: "[AZ2] Base Sultanate +3\" Watchtower → [HT4] (+1D Elevated Control)",
    expect: "Base Sultanate model gets +1D Elevated (NOT Iron Wall +2D Marksmanship) + +1D Alchemical Ammunition",
    actorId: "pg_iron_sultanate_5e_south_5",
    focusTargetId: "pg_iron_sultanate_5e_north_4",
    kind: {
      type: "shoot",
      weaponId: "eq_jezzail",
      targetId: "pg_iron_sultanate_5e_north_4",
    },
  },
  {
    id: "is_brazen_bull_trample",
    subfactionGroup: "The Sultanate of the Iron Wall",
    stationLabel: "Station 1",
    title: "[BB] ★ Actions → Brazen Bull Trample ACTION → Down [HT5]",
    expect: "Unarmed Trample ACTION routes via ★ Actions (usable alongside Fight) with IGNORE ARMOUR targeting any Down enemy (Artificial Life −1 InjD)",
    actorId: "pg_iron_sultanate_5e_south_6",
    focusTargetId: "pg_iron_sultanate_5e_north_5",
    kind: {
      type: "special_action",
      actionId: "trample",
      targetId: "pg_iron_sultanate_5e_north_5",
    },
  },

  // 2. Defenders of the Iron Wall
  {
    id: "iw_marksmanship_siege_jezzail",
    subfactionGroup: "Defenders of the Iron Wall",
    stationLabel: "Station 2",
    title: "[IWJ] +3\" Bastion Siege Jezzail (≤1\" [IWA]) → [HT7]",
    expect: "Marksmanship of the Iron Wall (+2D Elevated) + Siege Jezzail Teams (+1D ≤1\" [IWA]) + Alchemical (+1D)",
    actorId: "pg_iron_sultanate_5e_south_8",
    focusTargetId: "pg_iron_sultanate_5e_north_7",
    kind: {
      type: "shoot",
      weaponId: "eq_siegejezzail",
      targetId: "pg_iron_sultanate_5e_north_7",
    },
  },
  {
    id: "iw_sipahi_martial_prowess",
    subfactionGroup: "Defenders of the Iron Wall",
    stationLabel: "Station 2",
    title: "[SP] Sipahi ASSAULT Jezzail (Shield Combo −3 Arm) → [HT8]",
    expect: "Martial Prowess grants Jezzail ASSAULT & Shield Combo alongside Trench Shield & Polearm",
    actorId: "pg_iron_sultanate_5e_south_10",
    focusTargetId: "pg_iron_sultanate_5e_north_8",
    kind: {
      type: "shoot",
      weaponId: "eq_jezzail",
      targetId: "pg_iron_sultanate_5e_north_8",
    },
  },
  {
    id: "iw_silahdar_banner_sandstorm",
    subfactionGroup: "Defenders of the Iron Wall",
    stationLabel: "Station 2",
    title: "[HT9] Move ≤12\" of Silahdar [SL] (Banner of Desert Wind −1\" Move)",
    expect: "Standing Silahdar's 12\" Sandstorm caps [HT9]'s Move from 6\" down to 5\" (isolated >15\" from other stations)",
    actorId: "pg_iron_sultanate_5e_north_9",
    focusTargetId: "pg_iron_sultanate_5e_south_11",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 25.0, y: 34.7, z: 0 },
    },
  },

  // 3. The House of Wisdom
  {
    id: "how_homunculus_shoot_1",
    subfactionGroup: "The House of Wisdom",
    stationLabel: "Station 3",
    title: "[HM1] Homunculus Additional Arm Shoot 1/2 (Jezzail) → [HT10]",
    expect: "Human Hands + Additional Arm unlocks 2 distinct Ranged Weapons in a single Activation (1st: Jezzail)",
    actorId: "pg_iron_sultanate_5e_south_12",
    focusTargetId: "pg_iron_sultanate_5e_north_10",
    kind: {
      type: "shoot",
      weaponId: "eq_jezzail",
      targetId: "pg_iron_sultanate_5e_north_10",
    },
  },
  {
    id: "how_homunculus_shoot_2",
    subfactionGroup: "The House of Wisdom",
    stationLabel: "Station 3",
    title: "[HM1] Homunculus Additional Arm Shoot 2/2 (Pistol) → [HT10]",
    expect: "Second distinct Ranged Weapon (Pistol) stays enabled in the same Activation via Additional Arm",
    actorId: "pg_iron_sultanate_5e_south_12",
    focusTargetId: "pg_iron_sultanate_5e_north_10",
    chainFromPrevious: true,
    kind: {
      type: "shoot",
      weaponId: "eq_pistol",
      targetId: "pg_iron_sultanate_5e_north_10",
    },
  },
  {
    id: "how_homunculus_hypnotic",
    subfactionGroup: "The House of Wisdom",
    stationLabel: "Station 3",
    title: "[HT11] Fight → Homunculus [HM2] (Hypnotic Eyes −1D)",
    expect: "Hypnotic Eyes imposes −1D on incoming Melee Attacks against [HM2]",
    actorId: "pg_iron_sultanate_5e_north_11",
    focusTargetId: "pg_iron_sultanate_5e_south_13",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_iron_sultanate_5e_south_13",
    },
  },
  {
    id: "how_homunculus_pummelling",
    subfactionGroup: "The House of Wisdom",
    stationLabel: "Station 3",
    title: "[HM2] Pummelling Blows (Additional Arm CLEAVE 2) → [HT11]",
    expect: "Unarmed Pummelling Blows gains CLEAVE 2 from Additional Arm Formula",
    actorId: "pg_iron_sultanate_5e_south_13",
    focusTargetId: "pg_iron_sultanate_5e_north_11",
    kind: {
      type: "melee",
      weaponId: "ab_pummellingblows",
      targetId: "pg_iron_sultanate_5e_north_11",
    },
  },
  {
    id: "how_faris_fire_shield",
    subfactionGroup: "The House of Wisdom",
    stationLabel: "Station 3",
    title: "[HT12] Flamethrower (FIRE, IGNORE ARMOUR) → Fāris [FR] (Fire Shield)",
    expect: "Fire Shield applies −1 INJURY DICE vs FIRE even through Flamethrower's IGNORE ARMOUR",
    actorId: "pg_iron_sultanate_5e_north_12",
    focusTargetId: "pg_iron_sultanate_5e_south_14",
    kind: {
      type: "shoot",
      weaponId: "eq_flamethrower",
      targetId: "pg_iron_sultanate_5e_south_14",
    },
  },

  // 4. Assassins of Alamut
  {
    id: "alamut_cloak_cover",
    subfactionGroup: "Assassins of Alamut",
    stationLabel: "Station 4",
    title: "[HT13] Shoot → Master Assassin [MA] Behind Cover (Cloak of Alamut)",
    expect: "Cover (−1D) + Cloak of Alamut Blend In (−1D) stack to −2D Ranged",
    actorId: "pg_iron_sultanate_5e_north_13",
    focusTargetId: "pg_iron_sultanate_5e_south_15",
    kind: {
      type: "shoot",
      weaponId: "eq_boltactionrifle",
      targetId: "pg_iron_sultanate_5e_south_15",
    },
  },
  {
    id: "alamut_thunderbolt_move",
    subfactionGroup: "Assassins of Alamut",
    stationLabel: "Station 4",
    title: "[MA] Master Assassin 7.5\" Move (Thunderbolt of Alamut 6\"→8\")",
    expect: "Thunderbolt of Alamut adds +2\" Move (6\"→8\") & +1D Dash with Move/Overlay preview parity",
    actorId: "pg_iron_sultanate_5e_south_15",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 40.5, y: 23.2, z: 0 },
    },
  },
  {
    id: "alamut_mirage_of_time",
    subfactionGroup: "Assassins of Alamut",
    stationLabel: "Station 4",
    title: "[HT14] Fight → Sultanate Assassin [SA] (Mirage of Time −1D)",
    expect: "Mirage of Time imposes −1D on incoming attacks targeting [SA]",
    actorId: "pg_iron_sultanate_5e_north_14",
    focusTargetId: "pg_iron_sultanate_5e_south_16",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_iron_sultanate_5e_south_16",
    },
  },
  {
    id: "alamut_dervish_whirling",
    subfactionGroup: "Assassins of Alamut",
    stationLabel: "Station 4",
    title: "[HT15] Shoot → Dervish [DV] (Whirling Dervishes −1D Ranged)",
    expect: "Whirling Dervishes imposes −1D on incoming Ranged Attacks targeting [DV]",
    actorId: "pg_iron_sultanate_5e_north_15",
    focusTargetId: "pg_iron_sultanate_5e_south_17",
    kind: {
      type: "shoot",
      weaponId: "eq_boltactionrifle",
      targetId: "pg_iron_sultanate_5e_south_17",
    },
  },
  {
    id: "alamut_dervish_charge",
    subfactionGroup: "Assassins of Alamut",
    stationLabel: "Station 4",
    title: "[DV] Dervish First-Action Charge → [HT15] (Primes Counter-Charge)",
    expect: "First-Action Charge into [HT15] arms Counter-Charge (+1D Melee)",
    actorId: "pg_iron_sultanate_5e_south_17",
    focusTargetId: "pg_iron_sultanate_5e_north_15",
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 49.0, y: 36.4, z: 0 },
      chargeTargetId: "pg_iron_sultanate_5e_north_15",
    },
  },
  {
    id: "alamut_dervish_countercharge",
    subfactionGroup: "Assassins of Alamut",
    stationLabel: "Station 4",
    title: "[DV] Sword → [HT15] (Counter-Charge +1D Melee)",
    expect: "First-Action Charge triggers Counter-Charge (+1D Melee) on [DV]'s Sword attack",
    actorId: "pg_iron_sultanate_5e_south_17",
    focusTargetId: "pg_iron_sultanate_5e_north_15",
    chainFromPrevious: true,
    setup: {
      unitPositions: {
        pg_iron_sultanate_5e_south_17: { x: 49.0, y: 36.4, z: 0 },
      },
    },
    kind: {
      type: "melee",
      weaponId: "eq_sword",
      targetId: "pg_iron_sultanate_5e_north_15",
    },
  },
];
