import {
  normalizeDegrees,
  roundCoord,
} from "../../../engine/geometry";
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
import { CLAIM_NO_MANS_LAND_SCENARIO } from "../scenarios/claimNoMansLand";
import {
  type CustomBenchUnitSpec,
  type ProvingGroundTourStep,
  buildCustomBenchUnitProfile,
  instantiateProvingGroundPrefab,
  makeProvingGroundRectPoints,
  makeProvingGroundCustomPiece,
  buildProvingGroundMatchState,
} from "./shared";

/* ============================================================================
 * Bench #1: Court of the Seven-Headed Serpent — Multi-Sin Range (`sloth_6c`)
 * Preserves all 16 original Sloth & Heretic units + all 6 Sloth tour steps
 * at their exact IDs & coordinates while adding Base Court, Pride, Wrath,
 * Gluttony, Greed & Lust stations outside 8"–18" aura cross-talk.
 * ========================================================================== */

export const SLOTH_6C_CHECKLIST: string[] = [
  'Station 1 (SW • x~5", y~5"): Activate [YF] Torpor Lash-Fiend behind the L-Ruin → ★ Actions → Torture (Torture Instrument) on [WR1] at 0.5" + Sloth Taedium Operandi.',
  'Station 2 (W • x~10", y~10"): Activate [HL] Stalker of Lethe (2 Sin) → Left-Hand Path 10"–20" upfield onto -2" Sunken Trench floor (test rim rejection) or Stone Wall (>1" from [HT1]).',
  'Station 3 (Center • x~18", y~18"): Activate [PR] Lord of Acedia on +3.0" OBJ 1 roof → stage Charge down onto 2-Blood TOUGH [HP] for 🦅 Diving Charge & 🛡 STRIP TOUGH % + steppers.',
  'Station 4A (E • x~27", y~10"): Activate 0-Sin [HK] Sloth Witch-Knight behind partial wall → drag 0"–6"/6"–12" ghost for Move LoS (L) onto Cover [CH] & [DC] + Blood Magic Sin donor chips.',
  'Station 4B (SE • 8 Sin Pool): Activate [SR] Somnolent Weaver (4 Sin + 2 [HL] + 2 [YF2] = 8 Sin) to test Shroud of Balak double-Burning Inferno & frontline-first Sin donor allocation.',
  'Station 5 (SE • Base Court): [BHK] Ophidian Rifle Unnatural Inversion (+1D Cover & Long Range) vs [N_COV] behind +0.75" wall, plus [BHK2] Headtaker vs unactivated [N_BASE_M].',
  'Station 6 (East • Pride): Open-ground [PPR] Pride Praetor triggers Non Pavebo (+2 Sin), Proud Standard (Troop Flag 11+ Crit) & Wounded Pride Blood reflection vs non-ELITE [N_PRIDE].',
  'Station 7 (East-North • Wrath): [WST] Wrath Saint Seething Heat (8" +1D Melee), [WHK] Ruinous Pernach Crushed Plate → Sword ARMOUR PIERCING, plus [WPL] Hellfire Spit Exterminans Omnium (+1 Sin FIRE).',
  'Station 8 (NE • Gluttony, Greed & Lust): [GHK] Gluttony Meaty Cleaver (Omnia Devoranda / Overindulgence / Eater / Jawed Bascinet), [GRK] Greed 40-Bore Ring Gun (Coin Song + Body of Gold vs 107D [N_GREED]), and [LWR]/[LYF] Spoils of Lust + unmuzzled Lustful (-1D).',
  'Station 9 (NW • Black Klismos of Envy): [EHK] Envy Hell Knight (3+ Sin Envious Fury +1D & Coveted Position) strikes [N_ENVY] to trigger Potestas Negata (+1 Sin to ≤6" DEMONIC [EHK2]).',
];

export function buildSloth6cBenchState(): MatchState {
  const terrain: TerrainPiece[] = [
    // Station 1 — Solid 4.5" L-Ruin shield wall (blocks all North LoS onto Backline Torture)
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st1_courtyard",
      label: 'Station 1 L-Ruin • Courtyard (0")',
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      partRole: "footprint",
      compoundId: "pg_sloth_st1_lruin",
      compoundLabel: "Station 1 Backline L-Ruin",
      points: makeProvingGroundRectPoints(1.5, 2.2, 7.2, 7.2),
    }),
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st1_north_wall",
      label: 'Station 1 L-Ruin • North Shield Wall (4.5" Solid)',
      presetId: "landmark",
      floorZ: 4.5,
      blockingZ: 4.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      partRole: "wall",
      compoundId: "pg_sloth_st1_lruin",
      compoundLabel: "Station 1 Backline L-Ruin",
      points: makeProvingGroundRectPoints(1.5, 7.2, 8.0, 8.0),
    }),
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st1_east_wall",
      label: 'Station 1 L-Ruin • East Shield Wall (4.5" Solid)',
      presetId: "landmark",
      floorZ: 4.5,
      blockingZ: 4.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      partRole: "wall",
      compoundId: "pg_sloth_st1_lruin",
      compoundLabel: "Station 1 Backline L-Ruin",
      points: makeProvingGroundRectPoints(7.2, 2.2, 8.0, 7.2),
    }),

    // Station 2 — Hunter Start Barricade (x~10", y~11"), -2" Sunken Trench (y~21.5"), Upfield Ruin Wall (y~25.8")
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "pg_sloth_st2_start_barricade",
      center: { x: 10.0, y: 11.0 },
      rotDeg: 0,
      label: "Hunter Staging Barricade",
    }),
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st2_sunken_trench",
      label: 'Station 2 Sunken Trench (-2.0" Floor)',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(7.0, 20.0, 13.0, 23.0),
    }),
    ...instantiateProvingGroundPrefab("ruined_stone_wall", {
      idPrefix: "pg_sloth_st2_upfield_wall",
      center: { x: 10.0, y: 25.8 },
      rotDeg: 0,
      label: "Upfield Ruin Wall",
    }),

    // Station 3 — Multi-piece Compound Objective Ruin (`ruin_l_corner`) with +3.0" mezzanine & polygon Objective outline
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "pg_sloth_st3_obj1",
      center: { x: 18.0, y: 17.5 },
      rotDeg: 0,
      label: "OBJ 1 — Central Sanctum",
      compoundId: "pg_sloth_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),

    // Station 4 — Partial LoS wall in front of Witch Knight (x∈[23.8, 28.0], y∈[12.0, 13.0]) + North Chorister Cover Barricade
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st4_peek_wall",
      label: 'East Sightline Peek Wall (3.5")',
      presetId: "blocker",
      floorZ: 3.5,
      blockingZ: 3.5,
      tags: ["cover", "blocking", "climbable", "wall", "non_standable"],
      partRole: "wall",
      points: makeProvingGroundRectPoints(23.8, 12.0, 28.0, 13.0),
    }),
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "pg_sloth_st4_north_cover",
      center: { x: 27.0, y: 25.5 },
      rotDeg: 0,
      label: "Chorister Cover Barricade",
    }),

    // Station 5 — Low +0.75" Cover Wall for Base Court Ophidian Rifle Unnatural Inversion
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st5_cover_wall",
      label: 'Station 5 Ophidian Target Cover (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(38.5, 24.5, 42.5, 25.0),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_1",
      label: "OBJ 1 — Central Sanctum",
      kind: "objective",
      x: 18.0,
      y: 17.5,
      z: 0,
      controlledBy: "south",
    },
  ];

  const state = buildProvingGroundMatchState({
    benchId: "sloth_6c",
    seed: 6001,
    board: { width: 56, height: 48 },
    southPresetId: "court_sloth_800",
    northPresetId: "heretic_legion_800",
    terrain,
    scenarioMarkers,
    checklist: SLOTH_6C_CHECKLIST,
    note: "Proving Ground: Court of the Seven-Headed Serpent Multi-Sin Range (Sloth Stations 1–4 + Base Court, Pride, Wrath, Gluttony, Greed & Lust).",
    southPlacements: {
      // Station 1: Torturer Yoke (0 Sin) at 0.5" base-to-base from Wretched #1 behind L-Ruin wall
      YF: { x: 4.5, y: 5.0, z: 0, rot: 90 },
      WR1: { x: 6.12, y: 5.0, z: 0, rot: 270 },
      WR2: { x: 3.0, y: 3.3, z: 0, rot: 0 },

      // Station 2: Hunter (2 Sin) in contact (0.02") with South face of Staging Barricade (y=10.5)
      HL: { x: 10.0, y: 9.85, z: 0, rot: 0, markers: { sin: 2 } },

      // Station 3: Praetor perched on +3.0" mezzanine ledge (clear of walls, straight jump-down lane North)
      PR: { x: 18.9, y: 16.5, z: 3.0, rot: 0 },

      // Station 4: 0-Sin Witch Knight behind partial peek wall; 4-Sin Sorcerer & 2-Sin Sniper Yoke nearby (Pool = 8 Sin)
      HK: { x: 26.5, y: 10.0, z: 0, rot: 0 },
      SR: { x: 29.8, y: 8.5, z: 0, rot: 0, markers: { sin: 4 } },
      YF2: { x: 24.2, y: 8.2, z: 0, rot: 0, markers: { sin: 2 } },
    },
    northPlacements: {
      // Station 3 target: TOUGH Heretic Priest with 2 Blood Markers on z=0 ground below Praetor's +3.0" ledge
      HP: { x: 18.9, y: 20.6, z: 0, rot: 180, markers: { blood: 2 } },

      // Station 4 targets: Chorister in Cover behind low wall (y=25.5) + Death Commando on East flank
      CH: { x: 27.0, y: 27.0, z: 0, rot: 180 },
      DC: { x: 31.5, y: 25.5, z: 0, rot: 180 },

      // Station 2 target: Heretic Trooper upfield beyond Ruin Wall (>1" clearance from wall contact spots)
      HT1: { x: 10.0, y: 29.6, z: 0, rot: 180 },

      // Remaining North Heretic Legion roster cleanly spaced in North backline
      AHI: { x: 18.0, y: 31.5, z: 0, rot: 180 },
      HT2: { x: 5.5, y: 31.0, z: 0, rot: 180 },
      HT3: { x: 14.5, y: 33.0, z: 0, rot: 180 },
      HT4: { x: 32.0, y: 32.5, z: 0, rot: 180 },
    },
  });

  // Additional Multi-Sin Court stations (0 pre-seeded Sin on buildState so initial Sloth Sin pool stays 8 Sin)
  const extraSouthSpecs: CustomBenchUnitSpec[] = [
    // Station 5 — Base Court (Ophidian Rifle Unnatural Inversion + Headtaker)
    {
      code: "BHK",
      name: "Court Hell Knight (Ophidian)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_ophidianrifle", "eq_sword"],
      x: 40.5,
      y: 8.0,
      z: 0,
      rot: 0,
    },
    {
      code: "BHK2",
      name: "Court Hell Knight (Headtaker)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_headtaker", "eq_sword"],
      x: 45.0,
      y: 10.0,
      z: 0,
      rot: 0,
    },
    // Station 6 — High Cathedra of Pride (Non Pavebo, Proud Standard Troop Flag, Wounded Pride)
    {
      code: "PPR",
      name: "Pride Praetor (Troop Flag / Wounded)",
      modelId: "md_praetor",
      factionId: "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
      equipmentIds: ["eq_troopflag", "eq_sword", "eq_reinforcedarmour"],
      upgradeIds: ["up_woundedpride"],
      x: 51.5,
      y: 11.5,
      z: 0,
      rot: 0,
    },
    // Station 7 — Iron Curule of Wrath (Seething Heat Saint, Ruinous Pernach + Sword, Pit Locust Hellfire Spit)
    {
      code: "WST",
      name: "Wrath Desecrated Saint (Seething Heat)",
      modelId: "md_desecratedsaint_wrath",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
      equipmentIds: ["eq_hellblade", "eq_sword"],
      x: 50.0,
      y: 24.5,
      z: 0,
      rot: 0,
    },
    {
      code: "WHK",
      name: "Wrath Hell Knight (Pernach + Sword)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
      equipmentIds: ["eq_ruinouspernach", "eq_sword"],
      x: 47.5,
      y: 27.5,
      z: 0,
      rot: 0,
    },
    {
      code: "WPL",
      name: "Wrath Pit Locust (Hellfire Spit)",
      modelId: "md_pitlocust",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
      equipmentIds: [],
      upgradeIds: ["ab_hellfirespit"],
      x: 53.0,
      y: 27.5,
      z: 0,
      rot: 0,
    },
    // Station 8A — Hungering Throne of Gluttony (no CONSUMABLE items; Omnia Devoranda / Overindulgence / Eater / Jawed Bascinet)
    {
      code: "GHK",
      name: "Gluttony Hell Knight (Cleaver / Eater)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
      equipmentIds: ["eq_meatycleaver", "eq_jawedbascinet"],
      upgradeIds: ["up_eateroftheflesh"],
      x: 40.5,
      y: 38.0,
      z: 0,
      rot: 0,
      markers: { blood: 2 },
    },
    // Station 8B — Golden Seat of Greed (>=50D Battlekit: 25+15+5+5 = 50D; 40-Bore Ring Gun Coin Song + Body of Gold)
    {
      code: "GRK",
      name: "Greed Hell Knight (40-Bore Ring Gun)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      equipmentIds: [
        "eq_40boreringgun",
        "eq_hellblade",
        "eq_combathelmet",
        "eq_gasmask",
      ],
      upgradeIds: ["up_goetic_greed_bodyofgold"],
      x: 46.5,
      y: 36.5,
      z: 0,
      rot: 0,
    },
    // Station 8B — Flesh Divan of Lust (Spoils of Lust Wretched + Unmuzzled Armourless Lust Yoke Fiend with 0 Sin)
    {
      code: "LWR",
      name: "Lust Wretched (Spoils of Lust)",
      modelId: "md_wretched",
      factionId: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
      equipmentIds: ["eq_spoilsoflust", "eq_trenchknife"],
      x: 51.5,
      y: 37.8,
      z: 0,
      rot: 0,
    },
    {
      code: "LYF",
      name: "Lust Yoke Fiend (Unmuzzled)",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
      equipmentIds: ["eq_sword"],
      x: 53.3,
      y: 39.2,
      z: 0,
      rot: 270,
    },
    // Station 9 — Black Klismos of Envy (0 initial Sin so initial Sloth pool stays 8 Sin; step seeds 3 Sin for Envious Fury + Potestas Negata ≤6")
    {
      code: "EHK",
      name: "Envy Hell Knight (Envious Fury)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      equipmentIds: ["eq_hellblade", "eq_trenchshield", "eq_combathelmet"],
      upgradeIds: ["up_covetedposition"],
      x: 12.0,
      y: 40.5,
      z: 0,
      rot: 0,
    },
    {
      code: "EHK2",
      name: "Envy Hell Knight (Potestas Receiver)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      equipmentIds: ["eq_headtaker", "eq_trenchshield"],
      x: 15.2,
      y: 40.5,
      z: 0,
      rot: 0,
    },
  ];

  const extraNorthSpecs: CustomBenchUnitSpec[] = [
    {
      code: "N_COV",
      name: "Heretic Trooper (Cover / Long Range)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 40.5,
      y: 25.75,
      z: 0,
      rot: 180,
    },
    {
      code: "N_BASE_M",
      name: "Heretic Trooper (Unactivated)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 45.0,
      y: 11.9,
      z: 0,
      rot: 180,
    },
    {
      code: "N_PRIDE",
      name: "Heretic Trooper (Non-ELITE)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 51.5,
      y: 13.6,
      z: 0,
      rot: 180,
    },
    {
      code: "N_WRATH",
      name: "Anointed Heavy Infantry (-2 Armour)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_greatsword"],
      x: 47.5,
      y: 29.5,
      z: 0,
      rot: 180,
    },
    {
      code: "N_WRATH2",
      name: "Heretic Trooper (Hellfire Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 53.0,
      y: 32.0,
      z: 0,
      rot: 180,
    },
    {
      code: "N_GLUT",
      name: "Heretic Trooper (Down 3-Blood)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 40.5,
      y: 39.9,
      z: 0,
      rot: 180,
      flags: ["down"],
      markers: { blood: 3 },
    },
    {
      code: "N_GREED",
      name: "Anointed Heavy Infantry (107D Weregild)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_greatsword"],
      x: 46.5,
      y: 42.5,
      z: 0,
      rot: 180,
    },
    {
      code: "N_LUST",
      name: "Heretic Trooper (Lust Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 51.5,
      y: 39.4,
      z: 0,
      rot: 180,
    },
    {
      code: "N_ENVY",
      name: "Heretic Trooper (Envy Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 12.0,
      y: 42.35,
      z: 0,
      rot: 180,
    },
  ];

  const ruleset = v1_0Ruleset;
  const appendExtraSide = (side: Side, specs: CustomBenchUnitSpec[]): void => {
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      const profile: UnitProfile = buildCustomBenchUnitProfile(
        ruleset,
        "sloth_6c_extra",
        side,
        i,
        spec
      );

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
        if (innateEqSet.has(lowId)) continue;
        if (!armById.has(lowId)) {
          violations.push(
            `"${resolvedEq?.name ?? eqRef.name}" (${lowId}) is not in faction "${spec.factionId}" Armoury.`
          );
        }
      }
      if (violations.length > 0) {
        throw new Error(
          `Proving Ground "sloth_6c" rejected illegal loadout on ${side} [${profile.code}] ${profile.name} (${spec.factionId}): ${violations.join("; ")}`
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
        if (typeof v === "number" && v > 0) cleanMarkers[k] = Math.round(v);
      }

      state.rosters[side].profiles.push(profile);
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
      state.scenarioState?.deployment?.placedOrderUnitIds.push(profile.id);
    }
  };

  appendExtraSide("south", extraSouthSpecs);
  appendExtraSide("north", extraNorthSpecs);

  if (state.scenarioState) {
    state.scenarioState.startingMoraleCount = {
      south: state.rosters.south.profiles.length,
      north: state.rosters.north.profiles.length,
    };
    if (state.scenarioState.initiative) {
      state.scenarioState.initiative.standingCounts = {
        south: state.rosters.south.profiles.length,
        north: state.rosters.north.profiles.length,
      };
    }
  }

  return state;
}

export const SLOTH_6C_TOUR_STEPS: ProvingGroundTourStep[] = [
  // 1. Court of the Seven-Headed Serpent (Base Court)
  {
    id: "court_base_ophidian_invert",
    subfactionGroup: "Court of the Seven-Headed Serpent",
    stationLabel: "Station 5",
    title: "[BHK] Ophidian Rifle → Cover / Long Range [N_COV]",
    expect: "Unnatural Inversion flips Cover & Long Range penalties into +1D bonuses",
    actorId: "pg_sloth_6c_extra_south_1",
    focusTargetId: "pg_sloth_6c_extra_north_1",
    kind: {
      type: "shoot",
      weaponId: "eq_ophidianrifle",
      targetId: "pg_sloth_6c_extra_north_1",
    },
  },
  {
    id: "court_base_headtaker_melee",
    subfactionGroup: "Court of the Seven-Headed Serpent",
    stationLabel: "Station 5",
    title: "[BHK2] Headtaker → Unactivated [N_BASE_M]",
    expect: "Headtaker grants +1D Melee against unactivated enemy [N_BASE_M]",
    actorId: "pg_sloth_6c_extra_south_2",
    focusTargetId: "pg_sloth_6c_extra_north_2",
    kind: {
      type: "melee",
      weaponId: "eq_headtaker",
      targetId: "pg_sloth_6c_extra_north_2",
    },
  },

  // 2. The Silk Bed of Sloth (all 6 original Sloth steps preserved intact)
  {
    id: "sloth_torture",
    subfactionGroup: "The Silk Bed of Sloth",
    stationLabel: "Station 1",
    title: "[YF] Torture → [WR1]",
    expect: "★ Actions → Torture: +1/+2 Sin & Down (spends Fight slot)",
    actorId: "preset_south_court_sloth_800_5",
    focusTargetId: "preset_south_court_sloth_800_7",
    kind: {
      type: "special_action",
      actionId: "torture",
      targetId: "preset_south_court_sloth_800_7",
    },
  },
  {
    id: "sloth_lhp_trench",
    subfactionGroup: "The Silk Bed of Sloth",
    stationLabel: "Station 2",
    title: "[HL] Left-Hand Path → -2.0\" Trench",
    expect: "−2 Sin teleport 10\"–24\" onto -2.0\" sunken floor",
    actorId: "preset_south_court_sloth_800_4",
    focusPoint: { x: 10.0, y: 21.5 },
    kind: {
      type: "spell",
      spellId: "up_lefthandpath",
      destination: { x: 10.0, y: 21.5, z: -2.0 },
    },
  },
  {
    id: "sloth_diving_charge",
    subfactionGroup: "The Silk Bed of Sloth",
    stationLabel: "Station 3",
    title: "[PR] +3.0\" Roof Diving Charge → [HP]",
    expect: "Diving Charge landing roll (+1D melee) onto 2-Blood TOUGH [HP]",
    actorId: "preset_south_court_sloth_800_1",
    focusTargetId: "preset_north_heretic_legion_800_1",
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 18.9, y: 18.95, z: 0 },
      chargeTargetId: "preset_north_heretic_legion_800_1",
    },
  },
  {
    id: "sloth_strip_tough",
    subfactionGroup: "The Silk Bed of Sloth",
    stationLabel: "Station 3",
    title: "[PR] Malebranche Sword → TOUGH [HP]",
    expect: "STRIP TOUGH % odds & injury steppers on 2-Blood target",
    actorId: "preset_south_court_sloth_800_1",
    focusTargetId: "preset_north_heretic_legion_800_1",
    chainFromPrevious: true,
    setup: {
      unitPositions: {
        preset_south_court_sloth_800_1: { x: 18.9, y: 18.95, z: 0 },
      },
      unitFlags: {
        preset_south_court_sloth_800_1: { remove: ["down"] },
      },
    },
    kind: {
      type: "melee",
      weaponId: "eq_malebranchesword",
      targetId: "preset_north_heretic_legion_800_1",
    },
  },
  {
    id: "sloth_move_los",
    subfactionGroup: "The Silk Bed of Sloth",
    stationLabel: "Station 4A",
    title: "[HK] Move Ghost → Live Move LoS",
    expect: "Live 2.5D sightlines clear partial wall onto Cover [CH] & [DC]",
    actorId: "preset_south_court_sloth_800_3",
    focusTargetId: "preset_north_heretic_legion_800_3",
    focusPoint: { x: 27.6, y: 14.5 },
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 29.2, y: 12.2, z: 0 },
      enableMoveLos: true,
    },
  },
  {
    id: "sloth_burning_inferno",
    subfactionGroup: "The Silk Bed of Sloth",
    stationLabel: "Station 4B",
    title: "[SR] Burning Inferno (3 Sin) → [DC]",
    expect: "IGNORE ARMOUR direct hit + frontline-first sinDonorChips",
    actorId: "preset_south_court_sloth_800_2",
    focusTargetId: "preset_north_heretic_legion_800_2",
    kind: {
      type: "spell",
      spellId: "up_goetic_burninginferno",
      targetId: "preset_north_heretic_legion_800_2",
      sinTier: 3,
    },
  },

  // 3. The High Cathedra of Pride
  {
    id: "court_pride_nonpavebo_standard",
    subfactionGroup: "The High Cathedra of Pride",
    stationLabel: "Station 6",
    title: "[PPR] Sword → [N_PRIDE] (Non Pavebo + Proud Standard)",
    expect: "Open-ground activation awards +2 Sin (Non Pavebo); standing Troop Flag lowers Crit to 11+ (Proud Standard)",
    actorId: "pg_sloth_6c_extra_south_3",
    focusTargetId: "pg_sloth_6c_extra_north_3",
    kind: {
      type: "melee",
      weaponId: "eq_sword",
      targetId: "pg_sloth_6c_extra_north_3",
    },
  },
  {
    id: "court_pride_wounded_pride",
    subfactionGroup: "The High Cathedra of Pride",
    stationLabel: "Station 6",
    title: "[N_PRIDE] Fight → [PPR] (Wounded Pride Reflection)",
    expect: "Non-ELITE attacker suffering Blood reflection when injuring Wounded Pride [PPR]",
    actorId: "pg_sloth_6c_extra_north_3",
    focusTargetId: "pg_sloth_6c_extra_south_3",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_sloth_6c_extra_south_3",
    },
  },

  // 4. The Iron Curule of Wrath
  {
    id: "court_wrath_pernach_seething",
    subfactionGroup: "The Iron Curule of Wrath",
    stationLabel: "Station 7",
    title: "[WHK] Ruinous Pernach → [N_WRATH] (Seething Heat +1D)",
    expect: "Wrath Saint [WST] ≤8\" Seething Heat (+1D Melee); first Pernach swing primes Crushed Plate",
    actorId: "pg_sloth_6c_extra_south_5",
    focusTargetId: "pg_sloth_6c_extra_north_4",
    kind: {
      type: "melee",
      weaponId: "eq_ruinouspernach",
      targetId: "pg_sloth_6c_extra_north_4",
    },
  },
  {
    id: "court_wrath_sword_crushed_plate",
    subfactionGroup: "The Iron Curule of Wrath",
    stationLabel: "Station 7",
    title: "[WHK] Off-Hand Sword → [N_WRATH] (Crushed Plate AP)",
    expect: "Follow-up swing after Ruinous Pernach gains ARMOUR PIERCING (Crushed Plate) + Seething Heat +1D",
    actorId: "pg_sloth_6c_extra_south_5",
    focusTargetId: "pg_sloth_6c_extra_north_4",
    chainFromPrevious: true,
    kind: {
      type: "melee",
      weaponId: "eq_sword",
      targetId: "pg_sloth_6c_extra_north_4",
    },
  },
  {
    id: "court_wrath_hellfire_spit",
    subfactionGroup: "The Iron Curule of Wrath",
    stationLabel: "Station 7",
    title: "[WPL] Hellfire Spit (2 Sin FIRE) → [N_WRATH2]",
    expect: "2-Sin Wrath Pit Locust FIRE shot triggers Exterminans Omnium (+1 Sin on Injury Roll)",
    actorId: "pg_sloth_6c_extra_south_6",
    focusTargetId: "pg_sloth_6c_extra_north_5",
    setup: {
      unitMarkers: {
        pg_sloth_6c_extra_south_6: { sin: 2 },
      },
    },
    kind: {
      type: "shoot",
      weaponId: "ab_hellfirespit",
      targetId: "pg_sloth_6c_extra_north_5",
    },
  },

  // 5. The Hungering Throne of Gluttony
  {
    id: "court_gluttony_omnia_eater",
    subfactionGroup: "The Hungering Throne of Gluttony",
    stationLabel: "Station 8A",
    title: "[GHK] Meaty Cleaver → Down 3-Blood [N_GLUT]",
    expect: "Omnia Devoranda (+1 Sin vs Down), Overindulgence (mandatory max Blood spend), Eater heal & Jawed Bascinet",
    actorId: "pg_sloth_6c_extra_south_7",
    focusTargetId: "pg_sloth_6c_extra_north_6",
    kind: {
      type: "melee",
      weaponId: "eq_meatycleaver",
      targetId: "pg_sloth_6c_extra_north_6",
    },
  },

  // 6. The Golden Seat of Greed
  {
    id: "court_greed_ring_gun",
    subfactionGroup: "The Golden Seat of Greed",
    stationLabel: "Station 8B",
    title: "[GRK] 40-Bore Ring Gun → 107D [N_GREED] (Coin Song + Body of Gold)",
    expect: "AUTOMATIC 2 Coin Song (+1 Blessing if both hit) + Avaritian Audit vs ≥100D Weregild [N_GREED]",
    actorId: "pg_sloth_6c_extra_south_8",
    focusTargetId: "pg_sloth_6c_extra_north_7",
    kind: {
      type: "shoot",
      weaponId: "eq_40boreringgun",
      targetId: "pg_sloth_6c_extra_north_7",
    },
  },

  // 7. The Flesh Divan of Lust
  {
    id: "court_lust_spoils_lustful",
    subfactionGroup: "The Flesh Divan of Lust",
    stationLabel: "Station 8B",
    title: "[N_LUST] Fight → [LWR] (Spoils of Lust + Lustful −1D)",
    expect: "Activating ≤1\" of [LWR] triggers Spoils of Lust (+1 Blood); unmuzzled [LYF] imposes Lustful −1D",
    actorId: "pg_sloth_6c_extra_north_8",
    focusTargetId: "pg_sloth_6c_extra_south_9",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_sloth_6c_extra_south_9",
    },
  },

  // 8. The Black Klismos of Envy
  {
    id: "court_envy_fury_potestas",
    subfactionGroup: "The Black Klismos of Envy",
    stationLabel: "Station 9",
    title: "[EHK] Hellblade → [N_ENVY] (3+ Sin Envious Fury + Potestas Negata)",
    expect: "3+ Sin triggers +1D Envious Fury; Down/OoA awards +1 Sin via Potestas Negata to ≤6\" DEMONIC [EHK2]",
    actorId: "pg_sloth_6c_extra_south_11",
    focusTargetId: "pg_sloth_6c_extra_north_9",
    setup: {
      unitMarkers: {
        pg_sloth_6c_extra_south_11: { sin: 3 },
      },
    },
    kind: {
      type: "melee",
      weaponId: "eq_hellblade",
      targetId: "pg_sloth_6c_extra_north_9",
    },
  },
];

