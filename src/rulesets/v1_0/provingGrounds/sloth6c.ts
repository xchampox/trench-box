import type {
  MatchState,
  ScenarioMarker,
  TerrainPiece,
} from "../../../engine/types";
import {
  type ProvingGroundTourStep,
  instantiateProvingGroundPrefab,
  makeProvingGroundRectPoints,
  makeProvingGroundCustomPiece,
  buildProvingGroundMatchState,
} from "./shared";

/* ============================================================================
 * Bench #1: Sloth & 6C Firing Range (`sloth_6c`)
 * ========================================================================== */

export const SLOTH_6C_CHECKLIST: string[] = [
  'Station 1 (SW • x~5", y~5"): Activate [YF] Torpor Lash-Fiend behind the L-Ruin → ★ Actions → Torture (Torture Instrument) on [WR1] at 0.5" + Sloth Taedium Operandi.',
  'Station 2 (W • x~10", y~10"): Activate [HL] Stalker of Lethe (2 Sin) → Left-Hand Path 10"–20" upfield onto -2" Sunken Trench floor (test rim rejection) or Stone Wall (>1" from [HT1]).',
  'Station 3 (Center • x~18", y~18"): Activate [PR] Lord of Acedia on +3.0" OBJ 1 roof → stage Charge down onto 2-Blood TOUGH [HP] for 🦅 Diving Charge & 🛡 STRIP TOUGH % + steppers.',
  'Station 4A (E • x~27", y~10"): Activate 0-Sin [HK] Sloth Witch-Knight behind partial wall → drag 0"–6"/6"–12" ghost for Move LoS (L) onto Cover [CH] & [DC] + Blood Magic Sin donor chips.',
  'Station 4B (SE • 8 Sin Pool): Activate [SR] Somnolent Weaver (4 Sin + 2 [HL] + 2 [YF2] = 8 Sin) to test Shroud of Balak double-Burning Inferno & frontline-first Sin donor allocation.',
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

  return buildProvingGroundMatchState({
    benchId: "sloth_6c",
    seed: 6001,
    board: { width: 36, height: 36 },
    southPresetId: "court_sloth_800",
    northPresetId: "heretic_legion_800",
    terrain,
    scenarioMarkers,
    checklist: SLOTH_6C_CHECKLIST,
    note: "Proving Ground: Sloth & 6C Firing Range (4 non-overlapping tactical stations • 8 South Sin pool).",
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
}


export const SLOTH_6C_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "sloth_torture",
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
    stationLabel: "Station 4A",
    title: "[HK] Move Ghost → Live Move LoS",
    expect: "Live 2.5D sightlines clear partial wall onto Cover [CH] & [DC]",
    actorId: "preset_south_court_sloth_800_3",
    focusTargetId: "preset_north_heretic_legion_800_3",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 29.2, y: 12.2, z: 0 },
      enableMoveLos: true,
    },
  },
  {
    id: "sloth_burning_inferno",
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
];

