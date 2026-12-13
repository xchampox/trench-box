import {
  computeLoS25D,
  distance2D,
  distanceToPolygonEdges,
  evaluateTargetCover25D,
  getTerrainFloorAtPoint,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  localToWorld,
  mmToInches,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../../engine/geometry";
import { createMulberry32, hashSeedInput } from "../../engine/matchLoop";
import type {
  BaseShape,
  BattlefieldArchetypeId,
  BoardConfig,
  DeploymentZone,
  MatchSymmetryMode,
  Point2D,
  RulesetConstants,
  ScenarioMarker,
  Side,
  TerrainPiece,
  TerrainPrefabDef,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import { TERRAIN_PREFABS_V1_1 } from "./terrainPrefabs";

/* ============================================================================
 * 4 Distinct 180°-Symmetric Central Objective Ruin Templates
 * (Local to mapGen.ts so TERRAIN_PREFABS_V1_1.length === 20 remains intact)
 * ========================================================================== */

function rectPts(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Point2D[] {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

/**
 * Template 1: Cruciform Basilica (8.2"×7.2", 4 corner +3.0" galleries, N/S/E/W wide breaches & twin Open ladders).
 */
const CENTRAL_BASILICA_180_PREFAB: TerrainPrefabDef = {
  id: "ruin_central_basilica_180",
  label: 'Cruciform Basilica Ruin (+3" Corner Galleries, 180° Symmetric)',
  shortLabel: "Cruciform Basilica Ruin",
  category: "ruined_buildings",
  categoryLabel: "Ruined Buildings",
  summary:
    '8.2"×7.2" 180°-symmetric basilica: 4 corner +3.0" galleries, N/S & E/W full-height breaches, central rubble altar, and twin Open ladders.',
  isCompound: true,
  parts: [
    {
      partKey: "courtyard",
      label: 'Basilica Nave Footprint (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      localPoints: rectPts(-4.1, -3.6, 4.1, 3.6),
    },
    {
      partKey: "nave_rubble",
      label: "Shattered Nave Rubble",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["difficult", "cover"],
      localPoints: rectPts(-1.05, -1.05, 1.05, 1.05),
    },
    {
      partKey: "sw_gallery",
      label: 'SW Choir Gallery (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-3.65, -3.15, -1.55, -1.25),
    },
    {
      partKey: "ne_gallery",
      label: 'NE Choir Gallery (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(1.55, 1.25, 3.65, 3.15),
    },
    {
      partKey: "nw_gallery",
      label: 'NW Choir Gallery (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-3.65, 1.25, -1.55, 3.15),
    },
    {
      partKey: "se_gallery",
      label: 'SE Choir Gallery (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(1.55, -3.15, 3.65, -1.25),
    },
    {
      partKey: "sw_corner_wall",
      label: 'SW Buttress (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-4.1, -3.6, -3.65, -1.55),
    },
    {
      partKey: "ne_corner_wall",
      label: 'NE Buttress (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.65, 1.55, 4.1, 3.6),
    },
    {
      partKey: "nw_corner_wall",
      label: 'NW Buttress (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-4.1, 1.55, -3.65, 3.6),
    },
    {
      partKey: "se_corner_wall",
      label: 'SE Buttress (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.65, -3.6, 4.1, -1.55),
    },
    {
      partKey: "west_transept_breach",
      label: 'West Transept Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-4.1, -1.55, -3.65, 1.55),
    },
    {
      partKey: "east_transept_breach",
      label: 'East Transept Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(3.65, -1.55, 4.1, 1.55),
    },
    {
      partKey: "south_nave_breach",
      label: 'South Nave Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-1.55, -3.6, 1.55, -3.15),
    },
    {
      partKey: "north_nave_breach",
      label: 'North Nave Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-1.55, 3.15, 1.55, 3.6),
    },
    {
      partKey: "sw_window",
      label: 'SW Clerestory Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(-3.65, -3.6, -1.55, -3.15),
    },
    {
      partKey: "ne_window",
      label: 'NE Clerestory Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(1.55, 3.15, 3.65, 3.6),
    },
    {
      partKey: "se_ladder",
      label: 'SE Gallery Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(1.85, -3.6, 3.35, -2.95),
    },
    {
      partKey: "nw_ladder",
      label: 'NW Gallery Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(-3.35, 2.95, -1.85, 3.6),
    },
  ],
};

/**
 * Template 2: Twin-Catwalk Industrial Factory (8.4"×6.2", diagonal +3.0" catwalks, slag pit, ground windows & doors).
 */
const CENTRAL_FACTORY_180_PREFAB: TerrainPrefabDef = {
  id: "ruin_central_factory_180",
  label: 'Twin-Catwalk Munitions Factory (+3" Diagonal Catwalks, 180° Symmetric)',
  shortLabel: "Munitions Factory Ruin",
  category: "ruined_buildings",
  categoryLabel: "Ruined Buildings",
  summary:
    '8.4"×6.2" 180°-symmetric industrial ruin: staggered SW/NE +3.0" catwalks, central slag rubble, wide NW/SE breaches, E/W doors & Open ladders.',
  isCompound: true,
  parts: [
    {
      partKey: "courtyard",
      label: 'Factory Floor (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      localPoints: rectPts(-4.2, -3.1, 4.2, 3.1),
    },
    {
      partKey: "slag_pit",
      label: "Foundry Slag Rubble",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["difficult", "cover"],
      localPoints: rectPts(-1.3, -0.95, 1.3, 0.95),
    },
    {
      partKey: "sw_catwalk",
      label: 'SW Gantry Catwalk (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-3.75, -2.65, -0.45, -1.05),
    },
    {
      partKey: "ne_catwalk",
      label: 'NE Gantry Catwalk (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(0.45, 1.05, 3.75, 2.65),
    },
    {
      partKey: "sw_wall",
      label: 'SW Foundry Wall (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-4.2, -3.1, -3.75, -0.6),
    },
    {
      partKey: "ne_wall",
      label: 'NE Foundry Wall (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.75, 0.6, 4.2, 3.1),
    },
    {
      partKey: "nw_wall",
      label: 'NW Corner Pillar (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-4.2, 0.6, -3.75, 3.1),
    },
    {
      partKey: "se_wall",
      label: 'SE Corner Pillar (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.75, -3.1, 4.2, -0.6),
    },
    {
      partKey: "west_door",
      label: 'West Bay Door (DOOR @0")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.0,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(-4.2, -0.6, -3.75, 0.6),
    },
    {
      partKey: "east_door",
      label: 'East Bay Door (DOOR @0")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.0,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(3.75, -0.6, 4.2, 0.6),
    },
    {
      partKey: "se_breach",
      label: 'SE Loading Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(0.45, -3.1, 3.75, -2.65),
    },
    {
      partKey: "nw_breach",
      label: 'NW Loading Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-3.75, 2.65, -0.45, 3.1),
    },
    {
      partKey: "sw_window",
      label: 'SW Gantry Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(-3.75, -3.1, -1.65, -2.65),
    },
    {
      partKey: "ne_window",
      label: 'NE Gantry Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(1.65, 2.65, 3.75, 3.1),
    },
    {
      partKey: "south_ladder",
      label: 'South Catwalk Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(-1.6, -3.1, -0.45, -2.45),
    },
    {
      partKey: "north_ladder",
      label: 'North Catwalk Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(0.45, 2.45, 1.6, 3.1),
    },
  ],
};

/**
 * Template 3: Breached Cloister Courtyard (7.8"×6.8", N/S +3.0" arcades, solid central N/S walls & wide E/W breaches).
 */
const CENTRAL_CLOISTER_180_PREFAB: TerrainPrefabDef = {
  id: "ruin_central_cloister_180",
  label: 'Breached Cloister Courtyard (+3" N/S Arcades, 180° Symmetric)',
  shortLabel: "Breached Cloister Ruin",
  category: "ruined_buildings",
  categoryLabel: "Ruined Buildings",
  summary:
    '7.8"×6.8" 180°-symmetric cloister: North & South +3.0" arcades, solid N/S sight-blocking chapel walls, wide 3.1" West/East breaches, and twin ladders.',
  isCompound: true,
  parts: [
    {
      partKey: "courtyard",
      label: 'Cloister Garth (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      localPoints: rectPts(-3.9, -3.4, 3.9, 3.4),
    },
    {
      partKey: "south_arcade",
      label: 'South Cloister Arcade (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-3.45, -2.95, 3.45, -1.55),
    },
    {
      partKey: "north_arcade",
      label: 'North Cloister Arcade (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-3.45, 1.55, 3.45, 2.95),
    },
    {
      partKey: "south_chapel_wall",
      label: 'South Chapel Wall (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-1.45, -3.4, 1.45, -2.95),
    },
    {
      partKey: "north_chapel_wall",
      label: 'North Chapel Wall (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-1.45, 2.95, 1.45, 3.4),
    },
    {
      partKey: "sw_window",
      label: 'SW Arcade Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(-3.45, -3.4, -1.45, -2.95),
    },
    {
      partKey: "ne_window",
      label: 'NE Arcade Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(1.45, 2.95, 3.45, 3.4),
    },
    {
      partKey: "se_door",
      label: 'SE Cloister Door (DOOR @0")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.0,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(1.45, -3.4, 2.85, -2.95),
    },
    {
      partKey: "nw_door",
      label: 'NW Cloister Door (DOOR @0")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.0,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(-2.85, 2.95, -1.45, 3.4),
    },
    {
      partKey: "sw_pillar",
      label: 'SW Cloister Pillar (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-3.9, -3.4, -3.45, -1.55),
    },
    {
      partKey: "ne_pillar",
      label: 'NE Cloister Pillar (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.45, 1.55, 3.9, 3.4),
    },
    {
      partKey: "nw_pillar",
      label: 'NW Cloister Pillar (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-3.9, 1.55, -3.45, 3.4),
    },
    {
      partKey: "se_pillar",
      label: 'SE Cloister Pillar (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.45, -3.4, 3.9, -1.55),
    },
    {
      partKey: "west_breach",
      label: 'West Garth Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-3.9, -1.55, -3.45, 1.55),
    },
    {
      partKey: "east_breach",
      label: 'East Garth Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(3.45, -1.55, 3.9, 1.55),
    },
    {
      partKey: "sw_inner_ladder",
      label: 'South Arcade Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(-2.6, -1.75, -1.3, -1.05),
    },
    {
      partKey: "ne_inner_ladder",
      label: 'North Arcade Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(1.3, 1.05, 2.6, 1.75),
    },
  ],
};

/**
 * Template 4: Split Pillbox Sanctum (8.2"×6.0", twin fortified W/E +3.0" bastions, N/S 3.4" breaches & E/W doors).
 */
const CENTRAL_SANCTUM_180_PREFAB: TerrainPrefabDef = {
  id: "ruin_central_sanctum_180",
  label: 'Split Pillbox Sanctum (+3" Twin Bastions, 180° Symmetric)',
  shortLabel: "Split Pillbox Sanctum",
  category: "ruined_buildings",
  categoryLabel: "Ruined Buildings",
  summary:
    '8.2"×6.0" 180°-symmetric objective sanctum: twin +3.0" bastions, North/South 3.4" full-height breaches, twin Open ladders, and 6.0" corner walls.',
  isCompound: true,
  parts: [
    {
      partKey: "courtyard",
      label: 'Sanctum Footprint (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      localPoints: rectPts(-4.1, -3.0, 4.1, 3.0),
    },
    {
      partKey: "central_rubble",
      label: "Collapsed Nave Rubble",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["difficult", "cover"],
      localPoints: rectPts(-1.05, -1.2, 1.05, 1.2),
    },
    {
      partKey: "west_walkway",
      label: 'West Bastion Deck (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-3.65, -2.4, -1.7, 2.4),
    },
    {
      partKey: "east_walkway",
      label: 'East Bastion Deck (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(1.7, -2.4, 3.65, 2.4),
    },
    {
      partKey: "sw_wall",
      label: 'SW Corner Wall (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-4.1, -3.0, -3.65, -0.55),
    },
    {
      partKey: "ne_wall",
      label: 'NE Corner Wall (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.65, 0.55, 4.1, 3.0),
    },
    {
      partKey: "nw_wall",
      label: 'NW Corner Wall (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-4.1, 0.55, -3.65, 3.0),
    },
    {
      partKey: "se_wall",
      label: 'SE Corner Wall (6.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 6.0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(3.65, -3.0, 4.1, -0.55),
    },
    {
      partKey: "west_door",
      label: 'West Doorway Lintel (DOOR @0", Wall @+3")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.5,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(-4.1, -0.55, -3.65, 0.55),
    },
    {
      partKey: "east_door",
      label: 'East Doorway Lintel (DOOR @0", Wall @+3")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.5,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(3.65, -0.55, 4.1, 0.55),
    },
    {
      partKey: "south_breach",
      label: 'South Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-1.7, -3.0, 1.7, -2.55),
    },
    {
      partKey: "north_breach",
      label: 'North Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-1.7, 2.55, 1.7, 3.0),
    },
    {
      partKey: "sw_window",
      label: 'SW Upper Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(-3.65, -3.0, -1.7, -2.4),
    },
    {
      partKey: "ne_window",
      label: 'NE Upper Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(1.7, 2.4, 3.65, 3.0),
    },
    {
      partKey: "se_ladder",
      label: 'SE Assault Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(2.0, -3.0, 3.4, -2.2),
    },
    {
      partKey: "nw_ladder",
      label: 'NW Assault Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(-3.4, 2.2, -2.0, 3.0),
    },
  ],
};

export const CENTRAL_OBJECTIVE_TEMPLATES_180: readonly TerrainPrefabDef[] = [
  CENTRAL_BASILICA_180_PREFAB,
  CENTRAL_FACTORY_180_PREFAB,
  CENTRAL_CLOISTER_180_PREFAB,
  CENTRAL_SANCTUM_180_PREFAB,
];

/**
 * Compact 6.4"×5.2" Flank Ruined Chapel (+3.0" NW choir deck, wide S/E breaches for 60mm Saints, N/W windows & ladder).
 */
const FLANK_CHAPEL_PREFAB: TerrainPrefabDef = {
  id: "ruin_flank_chapel",
  label: 'Flank Ruined Chapel (+3" Choir Deck + Breaches)',
  shortLabel: "Flank Chapel Ruin",
  category: "ruined_buildings",
  categoryLabel: "Ruined Buildings",
  summary:
    '6.4"×5.2" flank ruin: NW +3.0" choir deck, wide South & East 60mm breaches, N/W WIN @+3", central rubble, and Open ladder.',
  isCompound: true,
  parts: [
    {
      partKey: "courtyard",
      label: 'Chapel Footprint (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      localPoints: rectPts(-3.2, -2.6, 3.2, 2.6),
    },
    {
      partKey: "altar_rubble",
      label: "Shattered Nave Rubble",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["difficult", "cover"],
      localPoints: rectPts(-0.7, -1.2, 1.1, 0.4),
    },
    {
      partKey: "nw_deck",
      label: 'Choir Deck (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(-2.75, 0.65, 1.45, 2.15),
    },
    {
      partKey: "nw_corner",
      label: 'NW Corner Buttress (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-3.2, 0.65, -2.75, 2.6),
    },
    {
      partKey: "sw_stub",
      label: 'SW Corner Pillar (5.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.0,
      blockingZ: 5.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-3.2, -2.6, -2.75, -1.25),
    },
    {
      partKey: "ne_stub",
      label: 'NE Corner Pillar (5.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.0,
      blockingZ: 5.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(1.45, 2.15, 3.2, 2.6),
    },
    {
      partKey: "north_window",
      label: 'North Choir Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(-2.75, 2.15, 1.45, 2.6),
    },
    {
      partKey: "west_door",
      label: 'West Vestry Door (DOOR @0")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.0,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(-3.2, -1.25, -2.75, 0.65),
    },
    {
      partKey: "south_breach",
      label: 'South Nave Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-2.75, -2.6, 2.2, -2.15),
    },
    {
      partKey: "east_breach",
      label: 'East Chancel Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(2.75, -2.15, 3.2, 2.15),
    },
    {
      partKey: "choir_ladder",
      label: 'Choir Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(-2.45, 0.05, -1.25, 0.75),
    },
  ],
};

/**
 * Compact 6.2"×5.4" Flank Munitions Outpost (+3.0" East catwalk, wide South & West 60mm breaches, ground window & ladder).
 */
const FLANK_FOUNDRY_PREFAB: TerrainPrefabDef = {
  id: "ruin_flank_foundry",
  label: 'Flank Munitions Outpost (+3" Gantry + Breaches)',
  shortLabel: "Flank Outpost Ruin",
  category: "ruined_buildings",
  categoryLabel: "Ruined Buildings",
  summary:
    '6.2"×5.4" flank industrial ruin: East +3.0" gantry deck, wide South & West 60mm breaches, North WIN @0", and Open ladder.',
  isCompound: true,
  parts: [
    {
      partKey: "courtyard",
      label: 'Outpost Footprint (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      localPoints: rectPts(-3.1, -2.7, 3.1, 2.7),
    },
    {
      partKey: "crate_rubble",
      label: "Shattered Munition Crates",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["difficult", "cover"],
      localPoints: rectPts(-1.4, -0.9, 0.3, 0.7),
    },
    {
      partKey: "east_gantry",
      label: 'East Gantry Deck (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: rectPts(0.95, -2.25, 2.65, 2.25),
    },
    {
      partKey: "ne_wall",
      label: 'NE Corner Wall (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(2.65, 0.25, 3.1, 2.7),
    },
    {
      partKey: "se_wall",
      label: 'SE Corner Wall (5.5" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.5,
      blockingZ: 5.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(2.65, -2.7, 3.1, -1.05),
    },
    {
      partKey: "east_door",
      label: 'East Gantry Door (DOOR @0")',
      presetId: "landmark",
      partRole: "doorway",
      floorZ: 3.0,
      blockingZ: 5.0,
      undersideZ: 2.5,
      tags: ["impassable", "blocking", "cover", "wall", "aperture_door_ground"],
      localPoints: rectPts(2.65, -1.05, 3.1, 0.25),
    },
    {
      partKey: "nw_pillar",
      label: 'NW Corner Pillar (5.0" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.0,
      blockingZ: 5.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: rectPts(-3.1, 1.45, -2.35, 2.7),
    },
    {
      partKey: "north_window",
      label: 'North Firing Window (WIN @0")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 1.0,
      tags: ["cover", "blocking", "climbable", "non_standable"],
      localPoints: rectPts(-2.35, 2.25, 0.95, 2.7),
    },
    {
      partKey: "west_breach",
      label: 'West Bay Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-3.1, -2.25, -2.65, 1.45),
    },
    {
      partKey: "south_breach",
      label: 'South Yard Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: rectPts(-2.65, -2.7, 0.95, -2.25),
    },
    {
      partKey: "gantry_ladder",
      label: 'Gantry Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: rectPts(0.35, 0.85, 1.05, 2.05),
    },
  ],
};

const FLANK_OBJECTIVE_TEMPLATES: readonly TerrainPrefabDef[] = [
  FLANK_CHAPEL_PREFAB,
  FLANK_FOUNDRY_PREFAB,
];

/* ============================================================================
 * Public Generator & Audit Types
 * ========================================================================== */

export interface GenerateBattlefieldOptions {
  board?: BoardConfig;
  archetype?: BattlefieldArchetypeId;
  symmetry?: MatchSymmetryMode | string;
  seed?: number | string;
  /** Default true for Scenario 1 (*Claim No Man's Land*, p. 79); false for free standalone maps. */
  anchorClaimNoMansLandObjectives?: boolean;
  ruleset: RulesetConstants;
}

export interface ArchetypeQuotaSummary {
  ruinedBuildingsCount: number;
  ruinedBuildingsEquiv: number;
  dangerousEquiv: number;
  difficultEquiv: number;
  landmarksEquiv: number;
  raisedGroundEquiv: number;
  smokeEquiv: number;
  trenchesEquiv: number;
  linearCoverEquiv: number;
  bridgesCount: number;
}

export interface BattlefieldAuditReport {
  passed: boolean;
  elapsedMs: number;
  attemptsUsed: number;
  solidOverlapClean: boolean;
  outerEdgeMarginClean: boolean;
  trenchStepClean: boolean;
  noBowlingAlleys: boolean;
  southProtectedDzSlots: number;
  northProtectedDzSlots: number;
  southBlindDzSlots: number;
  northBlindDzSlots: number;
  saint60mmReachableObjectives: number;
  expectedObjectives: number;
  saint60mmDistinctCrossingRoutes: number;
  hasInfantryShortcutGaps: boolean;
  quotasMet: boolean;
  quotas: ArchetypeQuotaSummary;
  failures: string[];
}

export interface GeneratedBattlefieldResult {
  seed: number;
  effectiveSubSeed: number;
  board: BoardConfig;
  archetype: BattlefieldArchetypeId;
  symmetry: MatchSymmetryMode;
  deploymentZones: DeploymentZone[];
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
  audit: BattlefieldAuditReport;
}

export function normalizeSymmetryMode(raw?: string): MatchSymmetryMode {
  const cleaned = (raw ?? "rotational_180").trim().toLowerCase();
  if (cleaned === "quasi_symmetric") return "quasi_symmetric";
  if (cleaned === "asymmetric") return "asymmetric";
  return "rotational_180";
}

/* ============================================================================
 * 2D Convex Hull, Exact Polygon Overlap & Unified Footprint Envelopes
 * ========================================================================== */

interface BBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function computePointsBBox(pts: readonly Point2D[]): BBox2D {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function bboxesOverlap(a: BBox2D, b: BBox2D, pad = 0): boolean {
  return !(
    a.maxX + pad < b.minX ||
    b.maxX + pad < a.minX ||
    a.maxY + pad < b.minY ||
    b.maxY + pad < a.minY
  );
}

function computeConvexHull2D(pts: readonly Point2D[]): Point2D[] {
  if (pts.length <= 2) return [...pts];
  const sorted = [...pts].sort((a, b) =>
    Math.abs(a.x - b.x) > 1e-6 ? a.x - b.x : a.y - b.y
  );
  const cross = (o: Point2D, a: Point2D, b: Point2D): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-7
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-7
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = [...lower, ...upper];
  return hull.length >= 3 ? hull : [...pts];
}

function segmentsIntersectInclusive(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  eps = 1e-4
): boolean {
  const d1x = a2.x - a1.x;
  const d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x;
  const d2y = b2.y - b1.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-8) return false;
  const qpx = b1.x - a1.x;
  const qpy = b1.y - a1.y;
  const t = (qpx * d2y - qpy * d2x) / denom;
  const u = (qpx * d1y - qpy * d1x) / denom;
  return t > eps && t < 1 - eps && u > eps && u < 1 - eps;
}

export function polygonsInteriorOverlap(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[]
): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  const bbA = computePointsBBox(polyA);
  const bbB = computePointsBBox(polyB);
  if (!bboxesOverlap(bbA, bbB, -1e-4)) return false;

  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      if (segmentsIntersectInclusive(a1, a2, b1, b2, 5e-4)) return true;
    }
  }

  const checkPointsInside = (
    src: readonly Point2D[],
    dst: Point2D[]
  ): boolean => {
    for (let i = 0; i < src.length; i++) {
      const p = src[i];
      if (pointInPolygon(p, dst) && distanceToPolygonEdges(p, dst) > 1e-3) {
        return true;
      }
      const next = src[(i + 1) % src.length];
      const mid = { x: (p.x + next.x) * 0.5, y: (p.y + next.y) * 0.5 };
      if (pointInPolygon(mid, dst) && distanceToPolygonEdges(mid, dst) > 1e-3) {
        return true;
      }
    }
    const c = polygonCentroid(src as Point2D[]);
    return pointInPolygon(c, dst) && distanceToPolygonEdges(c, dst) > 1e-3;
  };

  if (checkPointsInside(polyA, polyB as Point2D[])) return true;
  if (checkPointsInside(polyB, polyA as Point2D[])) return true;
  return false;
}

function minPolygonGap(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[]
): number {
  if (polygonsInteriorOverlap(polyA, polyB)) return 0;
  let best = Number.POSITIVE_INFINITY;
  for (const p of polyA) {
    const d = distanceToPolygonEdges(p, polyB as Point2D[]);
    if (d < best) best = d;
  }
  for (const p of polyB) {
    const d = distanceToPolygonEdges(p, polyA as Point2D[]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Headless verifier for inter-piece polygon overlaps across distinct logical pieces
 * (`(a.compoundId ?? a.id) !== (b.compoundId ?? b.id)`), excluding intentional elevated bridge deck-lip abutments.
 */
export function findNonBridgeDistinctPieceOverlaps(
  terrain: readonly TerrainPiece[]
): Array<{ pieceAId: string; pieceBId: string; labelA: string; labelB: string }> {
  const overlaps: Array<{
    pieceAId: string;
    pieceBId: string;
    labelA: string;
    labelB: string;
  }> = [];
  const boxes = terrain.map((p) => computePointsBBox(p.points));
  for (let i = 0; i < terrain.length; i++) {
    const a = terrain[i];
    if (a.tags.includes("bridge")) continue;
    const groupA = a.compoundId ?? a.id;
    const bbA = boxes[i];
    for (let j = i + 1; j < terrain.length; j++) {
      const b = terrain[j];
      if (b.tags.includes("bridge")) continue;
      const groupB = b.compoundId ?? b.id;
      if (groupA === groupB) continue;
      if (!bboxesOverlap(bbA, boxes[j], -1e-4)) continue;
      if (polygonsInteriorOverlap(a.points, b.points)) {
        overlaps.push({
          pieceAId: a.id,
          pieceBId: b.id,
          labelA: a.label,
          labelB: b.label,
        });
      }
    }
  }
  return overlaps;
}

/* ============================================================================
 * Deterministic Prefab Instantiation & Unified Footprint Exclusion Registry
 * ========================================================================== */

interface PlacedFootprintEnvelope {
  groupId: string;
  isBuildingOrObjective: boolean;
  isTrench: boolean;
  isBridge: boolean;
  hull: Point2D[];
  bbox: BBox2D;
  parts: TerrainPiece[];
}

interface PrefabSpawnContext {
  seq: number;
  terrain: TerrainPiece[];
  envelopes: PlacedFootprintEnvelope[];
}

function findPrefabDef(prefabId: string): TerrainPrefabDef {
  const central = CENTRAL_OBJECTIVE_TEMPLATES_180.find((p) => p.id === prefabId);
  if (central) return central;
  const flank = FLANK_OBJECTIVE_TEMPLATES.find((p) => p.id === prefabId);
  if (flank) return flank;
  const found = TERRAIN_PREFABS_V1_1.find((p) => p.id === prefabId);
  if (!found) {
    throw new Error(`Unknown v1.1 terrain prefab "${prefabId}" in mapGen.`);
  }
  return found;
}

const ORGANIC_AREA_PREFAB_IDS = new Set<string>([
  "thick_smoke_bank",
  "shell_crater",
  "rubble_field",
  "shallow_stream_ford",
  "difficult_mud_shellscrape",
  "burning_hellfire_crater",
  "mustard_gas_bog",
]);

function varyOrganicAreaLocalPoints(
  prefabId: string,
  basePoints: readonly Point2D[],
  rng: () => number
): Point2D[] {
  if (prefabId === "thick_smoke_bank") {
    // Multi-lobe drifting cloud plume (strictly star-shaped polar curve -> 0 self-intersections)
    const vertexCount = 14;
    const lobes = 2 + Math.floor(rng() * 3); // 2, 3, or 4 billows
    const ph0 = rng() * Math.PI * 2;
    const ph1 = rng() * Math.PI * 2;
    const ph2 = rng() * Math.PI * 2;
    const rx = 2.15 + rng() * 0.4; // 2.15" .. 2.55" half-span
    const ry = 1.08 + rng() * 0.4; // 1.08" .. 1.48" half-depth
    const pts: Point2D[] = [];
    for (let i = 0; i < vertexCount; i++) {
      const theta = (i / vertexCount) * Math.PI * 2;
      const harmonic =
        1.0 +
        0.11 * Math.cos(theta + ph0) +
        0.14 * Math.sin(lobes * theta + ph1) +
        0.08 * Math.cos((lobes + 1) * theta + ph2) +
        (rng() - 0.5) * 0.06;
      const r = Math.max(0.78, Math.min(1.18, harmonic));
      pts.push({
        x: roundCoord(r * rx * Math.cos(theta)),
        y: roundCoord(r * ry * Math.sin(theta)),
      });
    }
    return pts;
  }

  const c = polygonCentroid(basePoints as Point2D[]);
  const sx = 0.88 + rng() * 0.24;
  const sy = 0.88 + rng() * 0.24;
  const freq = 2 + Math.floor(rng() * 3);
  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  return basePoints.map((lp) => {
    const dx = (lp.x - c.x) * sx;
    const dy = (lp.y - c.y) * sy;
    const ang = Math.atan2(dy, dx);
    const mult = Math.max(
      0.78,
      Math.min(
        1.22,
        1.0 +
          0.11 * Math.sin(freq * ang + ph1) +
          0.07 * Math.cos((freq + 2) * ang + ph2) +
          (rng() - 0.5) * 0.07
      )
    );
    return {
      x: roundCoord(c.x + dx * mult),
      y: roundCoord(c.y + dy * mult),
    };
  });
}

function buildPrefabPieces(
  ctx: PrefabSpawnContext,
  prefabId: string,
  opts: {
    center: Point2D;
    rotDeg: number;
    label?: string;
    objectiveId?: string;
    extraTags?: readonly string[];
    compoundIdOverride?: string;
    rng?: () => number;
  }
): TerrainPiece[] {
  const prefab = findPrefabDef(prefabId);
  const rot = normalizeDegrees(opts.rotDeg);
  const instanceIdx = ++ctx.seq;
  const baseName =
    opts.label?.trim() || `${prefab.shortLabel} ${instanceIdx}`;
  const isCompound = prefab.isCompound || prefab.parts.length > 1;
  const compoundId = isCompound
    ? opts.compoundIdOverride ?? `cmp_gen_${instanceIdx}`
    : undefined;
  const applyOrganicJitter =
    Boolean(opts.rng) && ORGANIC_AREA_PREFAB_IDS.has(prefabId);

  return prefab.parts.map((part, pIdx) => {
    const localPts =
      applyOrganicJitter && opts.rng
        ? varyOrganicAreaLocalPoints(prefabId, part.localPoints, opts.rng)
        : part.localPoints;
    const worldPts = localPts.map((lp) => {
      const wp = localToWorld(lp, opts.center, rot);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    const tagSet = new Set<string>([
      ...part.tags,
      ...(opts.extraTags ?? []),
      ...(opts.objectiveId ? ["objective", "indestructible"] : []),
    ]);
    return {
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label: isCompound ? `${baseName} • ${part.label}` : baseName,
      presetId: part.presetId,
      floorZ: roundCoord(part.floorZ),
      blockingZ: roundCoord(part.blockingZ),
      ...(part.undersideZ !== undefined
        ? { undersideZ: roundCoord(part.undersideZ) }
        : {}),
      tags: [...tagSet],
      locked: false,
      points: worldPts,
      ...(compoundId ? { compoundId, compoundLabel: baseName } : {}),
      partRole: part.partRole,
      ...(opts.objectiveId ? { objectiveId: opts.objectiveId } : {}),
    };
  });
}

function buildEnvelopeForGroup(pieces: readonly TerrainPiece[]): PlacedFootprintEnvelope {
  const allPts = pieces.flatMap((p) => p.points);
  const hull = computeConvexHull2D(allPts);
  const bbox = computePointsBBox(allPts);
  const isTrench = pieces.some((p) => p.tags.includes("trench"));
  const isBridge = pieces.some((p) => p.tags.includes("bridge"));
  const isBuildingOrObjective =
    !isBridge &&
    pieces.some(
      (p) =>
        Boolean(p.objectiveId) ||
        p.partRole === "footprint" ||
        p.partRole === "floor" ||
        p.partRole === "wall"
    );
  return {
    groupId: pieces[0].compoundId ?? pieces[0].id,
    isBuildingOrObjective,
    isTrench,
    isBridge,
    hull,
    bbox,
    parts: [...pieces],
  };
}

function registerPlacedGroup(
  ctx: PrefabSpawnContext,
  pieces: readonly TerrainPiece[]
): void {
  if (pieces.length === 0) return;
  ctx.terrain.push(...pieces);
  ctx.envelopes.push(buildEnvelopeForGroup(pieces));
}

function mirror180Pieces(
  ctx: PrefabSpawnContext,
  sourcePieces: readonly TerrainPiece[],
  board: BoardConfig,
  mirrorLabelSuffix = "B"
): TerrainPiece[] {
  const W = board.width;
  const H = board.height;
  const instanceIdx = ++ctx.seq;
  const isCompound = Boolean(sourcePieces[0]?.compoundId);
  const rawBaseLabel =
    sourcePieces[0]?.compoundLabel ?? sourcePieces[0]?.label ?? "Terrain";
  const cleanBase = rawBaseLabel.replace(/\s+A$/, "");
  const mirrorCompoundLabel = `${cleanBase} ${mirrorLabelSuffix}`;
  const compoundId = isCompound ? `cmp_gen_${instanceIdx}` : undefined;

  return sourcePieces.map((src, pIdx) => {
    const mirroredPts = src.points.map((pt) => ({
      x: roundCoord(W - pt.x),
      y: roundCoord(H - pt.y),
    }));
    const partSubLabel = src.label.includes("•")
      ? src.label.split("•").slice(1).join("•").trim()
      : "";
    return {
      ...src,
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label:
        isCompound && partSubLabel
          ? `${mirrorCompoundLabel} • ${partSubLabel}`
          : mirrorCompoundLabel,
      points: mirroredPts,
      ...(compoundId
        ? { compoundId, compoundLabel: mirrorCompoundLabel }
        : {}),
    };
  });
}

function areCandidatePiecesValidAgainstEnvelopes(
  envelopes: readonly PlacedFootprintEnvelope[],
  candidates: readonly TerrainPiece[],
  board: BoardConfig,
  dzDepth: number,
  opts?: {
    buildingBufferInches?: number;
    scatterBufferInches?: number;
    trenchBankBufferInches?: number;
  }
): boolean {
  if (candidates.length === 0) return false;
  const buildingBuf = opts?.buildingBufferInches ?? 0.78;
  const scatterBuf = opts?.scatterBufferInches ?? 0.32;
  const trenchBankBuf = opts?.trenchBankBufferInches ?? 0.08;

  const candEnv = buildEnvelopeForGroup(candidates);
  const candIsSolid60mmBlocker = candidates.some(
    (c) =>
      !c.tags.includes("smoke") &&
      (c.tags.includes("impassable") ||
        (isNonStandableBarrierPiece(c) && c.blockingZ > 1.0 + 1e-4) ||
        (c.floorZ > 1.0 + 1e-4 &&
          !c.tags.includes("trench") &&
          !c.tags.includes("trench_wall") &&
          !c.tags.includes("ladder")))
  );
  const candIsSmoke = candidates.some((c) => c.tags.includes("smoke"));
  const candIsDangerous = candidates.some((c) => c.tags.includes("dangerous"));
  const candIsGiantDugout =
    candEnv.isTrench &&
    (candEnv.bbox.maxX - candEnv.bbox.minX) *
      (candEnv.bbox.maxY - candEnv.bbox.minY) >=
      42.0;
  const candIsTrenchBank = candidates.some(
    (c) =>
      c.partRole === "bank" ||
      c.tags.includes("trench_wall") ||
      c.partRole === "cover"
  );

  for (const cand of candidates) {
    const isTrench = cand.tags.includes("trench");
    for (const pt of cand.points) {
      if (isTrench) {
        if (
          pt.x < -1e-3 ||
          pt.x > board.width + 1e-3 ||
          pt.y < 1.55 - 1e-3 ||
          pt.y > board.height - 1.55 + 1e-3
        ) {
          return false;
        }
      } else {
        if (
          pt.x < 1.55 - 1e-3 ||
          pt.x > board.width - 1.55 + 1e-3 ||
          pt.y < 1.55 - 1e-3 ||
          pt.y > board.height - 1.55 + 1e-3
        ) {
          return false;
        }
      }
      // Keep Dangerous hazards (fire craters, gas bogs, barbed wire) & giant 8"x7" dugouts strictly outside North/South DZs (>= 1.0" NML buffer)
      if (candIsDangerous || candIsGiantDugout) {
        if (
          pt.y < dzDepth + 1.0 - 1e-3 ||
          pt.y > board.height - dzDepth - 1.0 + 1e-3
        ) {
          return false;
        }
      }
      // Keep Thick Smoke Banks strictly inside No Man's Land (y in [dzDepth + 2", H - dzDepth - 2"])
      if (candIsSmoke) {
        if (
          pt.y < dzDepth + 2.0 - 1e-3 ||
          pt.y > board.height - dzDepth - 2.0 + 1e-3 ||
          pt.x < 1.55 - 1e-3 ||
          pt.x > board.width - 1.55 + 1e-3
        ) {
          return false;
        }
      }
    }
  }

  // Never line up >= 3 smoke pods in a horizontal row across y = H*0.5 (or any single Y band)
  if (candIsSmoke) {
    const candCy = (candEnv.bbox.minY + candEnv.bbox.maxY) * 0.5;
    let sameBandSmokeCount = 0;
    for (const ex of envelopes) {
      if (ex.groupId === candEnv.groupId) continue;
      if (!ex.parts.some((p) => p.tags.includes("smoke"))) continue;
      const exCy = (ex.bbox.minY + ex.bbox.maxY) * 0.5;
      if (Math.abs(exCy - candCy) < 2.15) {
        sameBandSmokeCount += 1;
        if (sameBandSmokeCount >= 2) {
          return false;
        }
      }
    }
  }

  for (const ex of envelopes) {
    if (ex.groupId === candEnv.groupId) continue;
    const exIsSolid60mmBlocker = ex.parts.some(
      (c) =>
        !c.tags.includes("smoke") &&
        (c.tags.includes("impassable") ||
          (isNonStandableBarrierPiece(c) && c.blockingZ > 1.0 + 1e-4) ||
          (c.floorZ > 1.0 + 1e-4 &&
            !c.tags.includes("trench") &&
            !c.tags.includes("trench_wall") &&
            !c.tags.includes("ladder")))
    );
    // Keep solid/elevated blockers >= 2.45" off Objective/Ruin hulls so 60mm (2.36") ground advance lanes never choke around breaches!
    const effectiveBuildingBuf =
      candIsSolid60mmBlocker && exIsSolid60mmBlocker
        ? Math.max(buildingBuf, 2.45)
        : buildingBuf;

    const reqBuf =
      candEnv.isBuildingOrObjective || ex.isBuildingOrObjective
        ? effectiveBuildingBuf
        : (candEnv.isTrench && candIsTrenchBank) ||
          (candIsTrenchBank && ex.isTrench) ||
          (candEnv.isTrench && ex.isTrench)
        ? trenchBankBuf
        : candIsSolid60mmBlocker && exIsSolid60mmBlocker
        ? Math.max(scatterBuf, 1.35)
        : scatterBuf;

    if (!bboxesOverlap(candEnv.bbox, ex.bbox, reqBuf + 0.05)) continue;

    // Convex hull theorem: if outer convex hulls have gap >= reqBuf, all inner sub-parts are guaranteed non-overlapping and >= reqBuf apart!
    const hullGap = minPolygonGap(candEnv.hull, ex.hull);
    if (hullGap >= reqBuf) {
      continue;
    }

    // Unified outer hull buffer around buildings & Objective Ruins is mandatory
    if (candEnv.isBuildingOrObjective || ex.isBuildingOrObjective) {
      return false;
    }

    let subPartsClean = true;
    for (const cPart of candidates) {
      for (const ePart of ex.parts) {
        if (
          polygonsInteriorOverlap(cPart.points, ePart.points) ||
          minPolygonGap(cPart.points, ePart.points) < reqBuf
        ) {
          subPartsClean = false;
          break;
        }
      }
      if (!subPartsClean) break;
    }
    if (!subPartsClean) return false;
  }

  return true;
}

export function computeArchetypeQuotaSummary(
  terrain: readonly TerrainPiece[]
): ArchetypeQuotaSummary {
  const groups = new Map<string, TerrainPiece[]>();
  for (const piece of terrain) {
    const key = piece.compoundId ?? piece.id;
    const list = groups.get(key) ?? [];
    list.push(piece);
    groups.set(key, list);
  }

  const out: ArchetypeQuotaSummary = {
    ruinedBuildingsCount: 0,
    ruinedBuildingsEquiv: 0,
    dangerousEquiv: 0,
    difficultEquiv: 0,
    landmarksEquiv: 0,
    raisedGroundEquiv: 0,
    smokeEquiv: 0,
    trenchesEquiv: 0,
    linearCoverEquiv: 0,
    bridgesCount: 0,
  };

  for (const parts of groups.values()) {
    const allPts = parts.flatMap((p) => p.points);
    const bb = computePointsBBox(allPts);
    const boxSpan = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY);
    let maxChord = boxSpan;
    if (allPts.length <= 28) {
      for (let i = 0; i < allPts.length; i++) {
        for (let j = i + 1; j < allPts.length; j++) {
          const d = distance2D(allPts[i], allPts[j]);
          if (d > maxChord) maxChord = d;
        }
      }
    }
    const weight = maxChord > 8.0 + 1e-4 ? 2 : 1;

    const allTags = new Set(parts.flatMap((p) => p.tags));
    const allRoles = new Set(
      parts
        .map((p) => p.partRole)
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
    );
    const labelSample = (
      parts[0].compoundLabel ?? parts[0].label
    ).toLowerCase();

    if (allTags.has("bridge")) {
      out.bridgesCount += 1;
      out.raisedGroundEquiv += weight;
      continue;
    }

    const isRuinBuilding =
      Boolean(parts[0].objectiveId) ||
      labelSample.includes("ruin") ||
      labelSample.includes("tower") ||
      labelSample.includes("sanctum") ||
      labelSample.includes("basilica") ||
      labelSample.includes("factory") ||
      labelSample.includes("cloister") ||
      labelSample.includes("bunker") ||
      (allRoles.has("footprint") &&
        (allRoles.has("wall") || allRoles.has("floor")));

    if (isRuinBuilding) {
      out.ruinedBuildingsCount += 1;
      out.ruinedBuildingsEquiv += weight;
      continue;
    }

    if (allTags.has("trench") || allRoles.has("trench_lane")) {
      out.trenchesEquiv += weight;
      if (allTags.has("raised_ground")) {
        out.raisedGroundEquiv += 1;
      }
      continue;
    }

    if (allTags.has("smoke") || allRoles.has("smoke")) {
      out.smokeEquiv += weight;
      continue;
    }

    if (allTags.has("landmark") || allRoles.has("landmark")) {
      out.landmarksEquiv += weight;
      continue;
    }

    if (allTags.has("raised_ground")) {
      out.raisedGroundEquiv += weight;
      continue;
    }

    if (allTags.has("dangerous")) {
      out.dangerousEquiv += weight;
      if (allTags.has("difficult")) {
        out.difficultEquiv += weight;
      }
      continue;
    }

    if (allRoles.has("cover") || allRoles.has("wall")) {
      out.linearCoverEquiv += weight;
      continue;
    }

    if (allTags.has("difficult")) {
      out.difficultEquiv += weight;
      continue;
    }

    if (allTags.has("cover")) {
      out.linearCoverEquiv += weight;
    }
  }

  return out;
}

/* ============================================================================
 * Engine-Verified Golden Rules Audit (< 50ms)
 * ========================================================================== */

function check60mmSaintAdvanceLanes(
  board: BoardConfig,
  dzDepth: number,
  terrain: readonly TerrainPiece[],
  objectiveIds: readonly string[]
): {
  reachableObjectives: number;
  distinctCrossingRoutes: number;
  hasInfantryShortcutGaps: boolean;
} {
  const step = 0.6;
  const r60 = mmToInches(60) * 0.5; // ~1.1811"
  const base60: BaseShape = { kind: "round", mm: 60 };
  const cols = Math.floor(board.width / step) + 1;
  const rows = Math.floor(board.height / step) + 1;

  const blockingPieces = terrain.filter((p) => {
    if (p.tags.includes("smoke")) return false;
    if (p.undersideZ !== undefined && p.undersideZ >= 3.0 - 1e-4) return false;
    if (p.tags.includes("impassable")) return true;
    if (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) return true;
    if (
      p.floorZ > 1.0 + 1e-4 &&
      !p.tags.includes("trench") &&
      !p.tags.includes("trench_wall") &&
      !p.tags.includes("slope") &&
      !p.tags.includes("ladder")
    ) {
      return true;
    }
    return false;
  });

  const blockerBBoxes = blockingPieces.map((p) => ({
    piece: p,
    bb: computePointsBBox(p.points),
  }));

  const passable = new Uint8Array(cols * rows);
  const rInnerMin = Math.max(0, Math.ceil((r60 - 1e-3) / step));
  const rInnerMax = Math.min(rows - 1, Math.floor((board.height - r60 + 1e-3) / step));
  const cInnerMin = Math.max(0, Math.ceil((r60 - 1e-3) / step));
  const cInnerMax = Math.min(cols - 1, Math.floor((board.width - r60 + 1e-3) / step));
  for (let r = rInnerMin; r <= rInnerMax; r++) {
    const rowOff = r * cols;
    for (let c = cInnerMin; c <= cInnerMax; c++) {
      passable[rowOff + c] = 1;
    }
  }
  for (let i = 0; i < blockerBBoxes.length; i++) {
    const { piece, bb } = blockerBBoxes[i];
    const c0 = Math.max(cInnerMin, Math.ceil((bb.minX - r60) / step));
    const c1 = Math.min(cInnerMax, Math.floor((bb.maxX + r60) / step));
    const r0 = Math.max(rInnerMin, Math.ceil((bb.minY - r60) / step));
    const r1 = Math.min(rInnerMax, Math.floor((bb.maxY + r60) / step));
    for (let r = r0; r <= r1; r++) {
      const y = r * step;
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c++) {
        const idx = rowOff + c;
        if (!passable[idx]) continue;
        const x = c * step;
        const pt = { x, y };
        const insideBBox =
          x >= bb.minX && x <= bb.maxX && y >= bb.minY && y <= bb.maxY;
        if (
          (insideBBox && pointInPolygon(pt, piece.points)) ||
          distanceToPolygonEdges(pt, piece.points) < r60 - 1e-3
        ) {
          passable[idx] = 0;
        }
      }
    }
  }

  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const;

  const runBfs = (
    masked: Uint8Array | null
  ): { visited: Uint8Array; northGoalIdx: number; parent: Int32Array } => {
    const visited = new Uint8Array(cols * rows);
    const parent = new Int32Array(cols * rows).fill(-1);
    const queue = new Int32Array(cols * rows);
    let head = 0;
    let tail = 0;

    const maxSouthRow = Math.min(
      rows - 1,
      Math.floor(Math.max(r60 + 0.5, dzDepth - r60) / step)
    );
    for (let r = 0; r <= maxSouthRow; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        if (passable[idx] && (!masked || !masked[idx])) {
          visited[idx] = 1;
          queue[tail++] = idx;
        }
      }
    }

    const minNorthRow = Math.max(
      0,
      Math.ceil((board.height - dzDepth + r60) / step)
    );
    let northGoalIdx = -1;

    while (head < tail) {
      const cur = queue[head++];
      const cr = Math.floor(cur / cols);
      const cc = cur % cols;
      if (cr >= minNorthRow && northGoalIdx < 0) {
        northGoalIdx = cur;
      }
      for (const [dr, dc] of dirs) {
        const nr = cr + dr;
        const nc = cc + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nIdx = nr * cols + nc;
        if (visited[nIdx] || !passable[nIdx] || (masked && masked[nIdx])) {
          continue;
        }
        visited[nIdx] = 1;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }

    return { visited, northGoalIdx, parent };
  };

  const firstPass = runBfs(null);
  let distinctCrossingRoutes = 0;
  if (firstPass.northGoalIdx >= 0) {
    distinctCrossingRoutes = 1;
    const mask = new Uint8Array(cols * rows);
    const maskRadiusCells = Math.ceil(2.6 / step);
    const minBandRow = Math.ceil((dzDepth + 2.5) / step);
    const maxBandRow = Math.floor((board.height - dzDepth - 2.5) / step);

    let trace = firstPass.northGoalIdx;
    while (trace >= 0) {
      const tr = Math.floor(trace / cols);
      const tc = trace % cols;
      if (tr >= minBandRow && tr <= maxBandRow) {
        for (let rr = tr - maskRadiusCells; rr <= tr + maskRadiusCells; rr++) {
          if (rr < 0 || rr >= rows) continue;
          for (
            let cc = tc - maskRadiusCells;
            cc <= tc + maskRadiusCells;
            cc++
          ) {
            if (cc < 0 || cc >= cols) continue;
            mask[rr * cols + cc] = 1;
          }
        }
      }
      trace = firstPass.parent[trace];
    }

    const secondPass = runBfs(mask);
    if (secondPass.northGoalIdx >= 0) {
      distinctCrossingRoutes = 2;
    }
  }

  let reachableObjectives = 0;
  for (const objId of objectiveIds) {
    const objPieces = terrain.filter((p) => p.objectiveId === objId);
    if (objPieces.length === 0) continue;
    const repPieceId = objPieces[0].id;
    const bb = computePointsBBox(objPieces.flatMap((p) => p.points));
    const cMin = Math.max(0, Math.floor((bb.minX - 1.5) / step));
    const cMax = Math.min(cols - 1, Math.ceil((bb.maxX + 1.5) / step));
    const rMin = Math.max(0, Math.floor((bb.minY - 1.5) / step));
    const rMax = Math.min(rows - 1, Math.ceil((bb.maxY + 1.5) / step));

    let reached = false;
    // Check center cell first for instant O(1) hit before scanning bbox grid
    const midC = Math.max(0, Math.min(cols - 1, Math.round(((bb.minX + bb.maxX) * 0.5) / step)));
    const midR = Math.max(0, Math.min(rows - 1, Math.round(((bb.minY + bb.maxY) * 0.5) / step)));
    if (firstPass.visited[midR * cols + midC]) {
      const center = { x: midC * step, y: midR * step };
      const z = getTerrainFloorAtPoint(center, objPieces, "impassable");
      if (
        isBaseOnOrInUnifiedTerrain(
          { center, rot: 0, base: base60 },
          z,
          repPieceId,
          objPieces,
          0.5
        )
      ) {
        reached = true;
      }
    }
    for (let r = rMin; r <= rMax && !reached; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const idx = r * cols + c;
        if (!firstPass.visited[idx]) continue;
        const center = { x: c * step, y: r * step };
        const z = getTerrainFloorAtPoint(center, objPieces, "impassable");
        if (
          isBaseOnOrInUnifiedTerrain(
            { center, rot: 0, base: base60 },
            z,
            repPieceId,
            objPieces,
            0.5
          )
        ) {
          reached = true;
          break;
        }
      }
    }
    if (reached) {
      reachableObjectives += 1;
    }
  }

  const hasDoorwayGap = terrain.some(
    (p) => p.partRole === "doorway" || p.tags.includes("aperture_door_ground")
  );
  let hasTightGap = hasDoorwayGap;
  if (!hasTightGap) {
    for (let i = 0; i < blockerBBoxes.length && !hasTightGap; i++) {
      for (let j = i + 1; j < blockerBBoxes.length; j++) {
        const a = blockerBBoxes[i].piece;
        const b = blockerBBoxes[j].piece;
        if (a.compoundId && a.compoundId === b.compoundId) continue;
        const g = minPolygonGap(a.points, b.points);
        if (g >= 1.28 && g <= 2.32) {
          hasTightGap = true;
          break;
        }
      }
    }
  }

  return {
    reachableObjectives,
    distinctCrossingRoutes,
    hasInfantryShortcutGaps: hasTightGap,
  };
}

function makeAuditDummyProfile(
  id: string,
  side: Side,
  mm: number,
  height: number
): UnitProfile {
  return {
    id,
    code: id.toUpperCase(),
    name: id,
    unitType: "Trooper",
    side,
    base: { kind: "round", mm },
    silhouetteHeight: height,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
  };
}

function makeAuditDummyState(
  x: number,
  y: number,
  z: number,
  side: Side
): UnitState {
  return {
    x,
    y,
    z,
    rot: side === "south" ? 0 : 180,
    markers: {},
    flags: [],
  };
}

function countDzStagingSlotsForSide(
  side: Side,
  board: BoardConfig,
  dzDepth: number,
  terrain: TerrainPiece[],
  losTerrain: TerrainPiece[],
  ruleset: RulesetConstants
): { protectedSlots: number; blindSlots: number } {
  const oppSide: Side = side === "south" ? "north" : "south";
  const oppY =
    oppSide === "south"
      ? Math.max(1.2, dzDepth - 0.9)
      : Math.min(board.height - 1.2, board.height - dzDepth + 0.9);
  const oppObservers: { profile: UnitProfile; state: UnitState }[] = [];
  const obsStep = Math.max(7.5, (board.width - 6.0) / 4);
  for (let ox = 3.0; ox <= board.width - 3.0 + 1e-4; ox += obsStep) {
    const oz = getTerrainFloorAtPoint({ x: ox, y: oppY }, terrain, "impassable");
    oppObservers.push({
      profile: makeAuditDummyProfile(`e_${ox}`, oppSide, 32, 1.5),
      state: makeAuditDummyState(ox, oppY, oz, oppSide),
    });
  }

  const baseSchedule = [60, 50, 40, 40, 32, 32, 32, 32, 32, 32];
  const yRows =
    side === "south"
      ? [dzDepth - 1.4, Math.max(1.4, dzDepth * 0.5), 1.45]
      : [
          board.height - dzDepth + 1.4,
          Math.min(board.height - 1.4, board.height - dzDepth * 0.5),
          board.height - 1.45,
        ];

  const testProf32 = makeAuditDummyProfile(`st_${side}`, side, 32, 1.5);
  const losBBoxes = losTerrain.map((piece) => ({
    piece,
    bb: computePointsBBox(piece.points),
  }));
  const candidateCells: {
    pt: Point2D;
    blind: boolean;
    protected: boolean;
  }[] = [];

  for (const cy of yRows) {
    if (candidateCells.length >= 11) break;
    for (let cx = 2.0; cx <= board.width - 2.0 + 1e-4; cx += 2.6) {
      if (candidateCells.length >= 11) break;
      const pt = { x: cx, y: cy };
      const hitsSolidPoint = terrain.some(
        (t) =>
          !t.tags.includes("smoke") &&
          (t.tags.includes("impassable") || t.blockingZ > 1.0) &&
          pointInPolygon(pt, t.points)
      );
      if (hitsSolidPoint) continue;

      const cz = getTerrainFloorAtPoint(pt, terrain, "impassable");
      const candState = makeAuditDummyState(cx, cy, cz, side);
      const localCoverTerrain: TerrainPiece[] = [];
      for (let i = 0; i < losBBoxes.length; i++) {
        const { piece: t, bb } = losBBoxes[i];
        if (t.tags.includes("smoke") || !t.tags.includes("cover")) continue;
        if (
          cx + 1.1 >= bb.minX &&
          cx - 1.1 <= bb.maxX &&
          cy + 1.1 >= bb.minY &&
          cy - 1.1 <= bb.maxY
        ) {
          localCoverTerrain.push(t);
        }
      }

      let allBlocked = true;
      let allProtected = true;
      for (const obs of oppObservers) {
        const minRayX = Math.min(obs.state.x, cx) - 0.75;
        const maxRayX = Math.max(obs.state.x, cx) + 0.75;
        const rayTerrain: TerrainPiece[] = [];
        for (let i = 0; i < losBBoxes.length; i++) {
          const { piece, bb } = losBBoxes[i];
          if (bb.maxX >= minRayX && bb.minX <= maxRayX) {
            rayTerrain.push(piece);
          }
        }
        const los = computeLoS25D({
          observerProfile: obs.profile,
          observerState: obs.state,
          targetProfile: testProf32,
          targetState: candState,
          terrain: rayTerrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        });
        if (los.status !== "BLOCKED") {
          allBlocked = false;
          if (localCoverTerrain.length === 0) {
            allProtected = false;
            break;
          }
          const cov = evaluateTargetCover25D({
            observerProfile: obs.profile,
            observerState: obs.state,
            targetProfile: testProf32,
            targetState: candState,
            terrain: localCoverTerrain,
            statusFlags: ruleset.statusFlags,
            los,
          });
          if (!cov.hasCover) {
            allProtected = false;
            break;
          }
        }
      }

      if (allBlocked || allProtected) {
        candidateCells.push({
          pt,
          blind: allBlocked,
          protected: allProtected,
        });
      }
    }
  }

  candidateCells.sort((a, b) => Number(b.blind) - Number(a.blind));

  const placed: { center: Point2D; radius: number; blind: boolean }[] = [];
  for (const mm of baseSchedule) {
    const r = mmToInches(mm) * 0.5;
    for (const cell of candidateCells) {
      const overlapsExisting = placed.some(
        (ex) => distance2D(ex.center, cell.pt) < ex.radius + r + 0.05
      );
      if (overlapsExisting) continue;
      const hitsSolidDisc = terrain.some(
        (t) =>
          !t.tags.includes("smoke") &&
          (t.tags.includes("impassable") ||
            (isNonStandableBarrierPiece(t) && t.blockingZ > 1.0)) &&
          (pointInPolygon(cell.pt, t.points) ||
            distanceToPolygonEdges(cell.pt, t.points) < r - 0.02)
      );
      if (hitsSolidDisc) continue;

      placed.push({ center: cell.pt, radius: r, blind: cell.blind });
      break;
    }
  }

  return {
    protectedSlots: placed.length,
    blindSlots: placed.filter((p) => p.blind).length,
  };
}

export function auditBattlefieldGoldenRules(input: {
  board: BoardConfig;
  archetype: BattlefieldArchetypeId;
  terrain: TerrainPiece[];
  deploymentZones: DeploymentZone[];
  ruleset: RulesetConstants;
  expectedObjectives?: number;
  elapsedMs?: number;
  attemptsUsed?: number;
}): BattlefieldAuditReport {
  const { board, archetype, terrain, ruleset } = input;
  const expectedObjectives = input.expectedObjectives ?? 5;
  const dzDepth = (board.height - 24) / 2;
  const failures: string[] = [];

  // 1. Strict Zero Inter-Piece Polygon Overlap + >=1.5" Outer Edge Clearance + NML Smoke Bounds
  const distinctOverlaps = findNonBridgeDistinctPieceOverlaps(terrain);
  const solidOverlapClean = distinctOverlaps.length === 0;
  let outerEdgeMarginClean = true;
  let smokeInNmlClean = true;

  for (const p of terrain) {
    if (!p.tags.includes("trench")) {
      for (const pt of p.points) {
        if (
          pt.x < 1.5 - 1e-2 ||
          pt.x > board.width - 1.5 + 1e-2 ||
          pt.y < 1.5 - 1e-2 ||
          pt.y > board.height - 1.5 + 1e-2
        ) {
          outerEdgeMarginClean = false;
          break;
        }
      }
    }
    if (p.tags.includes("smoke")) {
      for (const pt of p.points) {
        if (
          pt.y < dzDepth + 2.0 - 1e-2 ||
          pt.y > board.height - dzDepth - 2.0 + 1e-2
        ) {
          smokeInNmlClean = false;
          break;
        }
      }
    }
  }
  if (!solidOverlapClean) {
    failures.push(
      `Detected ${distinctOverlaps.length} overlapping non-bridge terrain polygon pair(s).`
    );
  }
  if (!outerEdgeMarginClean) {
    failures.push(
      'Non-trench terrain encroaches within < 1.5" of outer table edge.'
    );
  }
  if (!smokeInNmlClean) {
    failures.push(
      'Thick Smoke Bank encroaches outside No Man\'s Land sightline band.'
    );
  }

  // 2. Trench-to-bank step <= 3.0"
  let trenchStepClean = true;
  const trenchLanes = terrain.filter((p) => p.tags.includes("trench"));
  const raisedBanks = terrain.filter(
    (p) =>
      p.floorZ > 0.5 &&
      (p.partRole === "bank" || p.tags.includes("trench_wall"))
  );
  for (const lane of trenchLanes) {
    for (const bank of raisedBanks) {
      if (minPolygonGap(lane.points, bank.points) <= 0.25) {
        if (bank.floorZ - lane.floorZ > 3.0 + 1e-3) {
          trenchStepClean = false;
          break;
        }
      }
    }
    if (!trenchStepClean) break;
  }
  if (!trenchStepClean) {
    failures.push(
      'Trench-to-bank elevation step exceeds 3.0" Open Trench Wall limit.'
    );
  }

  // 3. DZ Blind-Staging & Anti-Bowling-Alley Audit via computeLoS25D (Golden Rule #3, p. 29)
  // Pre-filter to LoS-relevant pieces (skipping 0"/0" flat footprints & breach markers) for 2x faster raycasting
  const losTerrain = terrain.filter(
    (p) =>
      p.tags.includes("smoke") ||
      p.blockingZ > 0.05 ||
      Math.abs(p.floorZ) > 0.05 ||
      p.undersideZ !== undefined
  );
  const obsSouth32 = makeAuditDummyProfile("obs_s", "south", 32, 1.5);
  const obsNorth32 = makeAuditDummyProfile("obs_n", "north", 32, 1.5);

  let openCoastToCoastColumns = 0;
  for (let x = 2.0; x <= board.width - 2.0 + 1e-4; x += 2.0) {
    const sPos = makeAuditDummyState(
      x,
      Math.max(1.2, dzDepth - 1.0),
      0,
      "south"
    );
    const nPos = makeAuditDummyState(
      x,
      Math.min(board.height - 1.2, board.height - dzDepth + 1.0),
      0,
      "north"
    );
    const los = computeLoS25D({
      observerProfile: obsSouth32,
      observerState: sPos,
      targetProfile: obsNorth32,
      targetState: nPos,
      terrain: losTerrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
    });
    if (los.status === "CLEAR") {
      const localNorthCov = losTerrain.filter((t) => {
        if (t.tags.includes("smoke") || !t.tags.includes("cover")) return false;
        const bb = computePointsBBox(t.points);
        return (
          x + 1.1 >= bb.minX &&
          x - 1.1 <= bb.maxX &&
          nPos.y + 1.1 >= bb.minY &&
          nPos.y - 1.1 <= bb.maxY
        );
      });
      const covN =
        localNorthCov.length > 0 &&
        evaluateTargetCover25D({
          observerProfile: obsSouth32,
          observerState: sPos,
          targetProfile: obsNorth32,
          targetState: nPos,
          terrain: localNorthCov,
          statusFlags: ruleset.statusFlags,
        }).hasCover;
      const localSouthCov = !covN
        ? losTerrain.filter((t) => {
            if (t.tags.includes("smoke") || !t.tags.includes("cover")) {
              return false;
            }
            const bb = computePointsBBox(t.points);
            return (
              x + 1.1 >= bb.minX &&
              x - 1.1 <= bb.maxX &&
              sPos.y + 1.1 >= bb.minY &&
              sPos.y - 1.1 <= bb.maxY
            );
          })
        : [];
      const covS =
        !covN &&
        localSouthCov.length > 0 &&
        evaluateTargetCover25D({
          observerProfile: obsNorth32,
          observerState: nPos,
          targetProfile: obsSouth32,
          targetState: sPos,
          terrain: localSouthCov,
          statusFlags: ruleset.statusFlags,
        }).hasCover;
      if (!covN && !covS) {
        openCoastToCoastColumns += 1;
      }
    }
  }
  const noBowlingAlleys = openCoastToCoastColumns === 0;
  if (!noBowlingAlleys) {
    failures.push(
      `Found ${openCoastToCoastColumns} raw coast-to-coast 0" DZ-to-DZ bowling alley column(s).`
    );
  }

  const southDzAudit = countDzStagingSlotsForSide(
    "south",
    board,
    dzDepth,
    terrain,
    losTerrain,
    ruleset
  );
  const northDzAudit = countDzStagingSlotsForSide(
    "north",
    board,
    dzDepth,
    terrain,
    losTerrain,
    ruleset
  );
  if (southDzAudit.protectedSlots < 8 || northDzAudit.protectedSlots < 8) {
    failures.push(
      `Insufficient DZ staging protection (South=${southDzAudit.protectedSlots}, North=${northDzAudit.protectedSlots}, need >= 8).`
    );
  }

  // 4. 60mm Saint / Anchorite Advance Lanes & Objective Reachability (Golden Rule #4, p. 29)
  const objectiveIds = Array.from(
    new Set(
      terrain
        .map((p) => p.objectiveId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const bfsAudit = check60mmSaintAdvanceLanes(
    board,
    dzDepth,
    terrain,
    objectiveIds
  );
  if (bfsAudit.reachableObjectives < expectedObjectives) {
    failures.push(
      `60mm ground model only reaches ${bfsAudit.reachableObjectives}/${expectedObjectives} Objective buildings.`
    );
  }
  if (bfsAudit.distinctCrossingRoutes < 2) {
    failures.push(
      `60mm ground model only has ${bfsAudit.distinctCrossingRoutes}/2 distinct DZ-to-DZ advance routes.`
    );
  }

  // 5. Archetype Quotas (Rulebook p. 32)
  const quotas = computeArchetypeQuotaSummary(terrain);
  let quotasMet = true;
  if (archetype === "no_mans_land") {
    const reqRuins = expectedObjectives >= 5 ? 5 : 2;
    if (
      quotas.ruinedBuildingsCount < reqRuins ||
      quotas.dangerousEquiv < 2 ||
      quotas.difficultEquiv < 2 ||
      quotas.landmarksEquiv < 2 ||
      quotas.raisedGroundEquiv < 2 ||
      quotas.smokeEquiv < 2 ||
      quotas.trenchesEquiv < 2
    ) {
      quotasMet = false;
      failures.push(`No Man's Land quotas unmet: ${JSON.stringify(quotas)}`);
    }
  } else if (archetype === "decimated_ruins") {
    if (
      quotas.ruinedBuildingsCount < 6 ||
      quotas.bridgesCount < 2 ||
      quotas.difficultEquiv < 2 ||
      quotas.linearCoverEquiv < 2
    ) {
      quotasMet = false;
      failures.push(`Decimated Ruins quotas unmet: ${JSON.stringify(quotas)}`);
    }
  } else if (archetype === "trench_lines") {
    if (
      quotas.trenchesEquiv < 4 ||
      quotas.dangerousEquiv < 2 ||
      quotas.difficultEquiv < 2 ||
      quotas.smokeEquiv < 2 ||
      quotas.landmarksEquiv < 2
    ) {
      quotasMet = false;
      failures.push(`Trench Lines quotas unmet: ${JSON.stringify(quotas)}`);
    }
  }

  return {
    passed: failures.length === 0,
    elapsedMs: input.elapsedMs ?? 0,
    attemptsUsed: input.attemptsUsed ?? 1,
    solidOverlapClean,
    outerEdgeMarginClean,
    trenchStepClean,
    noBowlingAlleys,
    southProtectedDzSlots: southDzAudit.protectedSlots,
    northProtectedDzSlots: northDzAudit.protectedSlots,
    southBlindDzSlots: southDzAudit.blindSlots,
    northBlindDzSlots: northDzAudit.blindSlots,
    saint60mmReachableObjectives: bfsAudit.reachableObjectives,
    expectedObjectives,
    saint60mmDistinctCrossingRoutes: bfsAudit.distinctCrossingRoutes,
    hasInfantryShortcutGaps: bfsAudit.hasInfantryShortcutGaps,
    quotasMet,
    quotas,
    failures,
  };
}

/* ============================================================================
 * Procedural Objective Building Selector, Macro-Topologies & Poisson Scatter
 * ========================================================================== */

function randomRot15(rng: () => number): number {
  return Math.floor(rng() * 24) * 15;
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

const OUTER_OBJECTIVE_CANDIDATE_PREFABS_36: readonly {
  prefabId: string;
  validSouthRots: readonly number[];
}[] = [
  { prefabId: "ruin_chapel_apse", validSouthRots: [0, 90, 180, 270] },
  { prefabId: "ruin_corner_storefront", validSouthRots: [0, 90, 180, 270] },
  { prefabId: "ruin_shattered_bastion", validSouthRots: [0, 90, 180, 270] },
  { prefabId: "ruin_boiler_corridor", validSouthRots: [0, 90, 180, 270] },
  { prefabId: "ruin_flatiron_wedge", validSouthRots: [0, 90, 180, 270] },
  { prefabId: "ruin_l_corner", validSouthRots: [0, 90, 180, 270] },
  { prefabId: FLANK_CHAPEL_PREFAB.id, validSouthRots: [0, 90, 180, 270] },
  { prefabId: FLANK_FOUNDRY_PREFAB.id, validSouthRots: [0, 90, 180, 270] },
];

const OUTER_OBJECTIVE_CANDIDATE_PREFABS_48: readonly {
  prefabId: string;
  validSouthRots: readonly number[];
}[] = [
  ...OUTER_OBJECTIVE_CANDIDATE_PREFABS_36,
  { prefabId: CENTRAL_BASILICA_180_PREFAB.id, validSouthRots: [0, 90, 180, 270] },
  { prefabId: CENTRAL_FACTORY_180_PREFAB.id, validSouthRots: [0, 90, 180, 270] },
  { prefabId: CENTRAL_CLOISTER_180_PREFAB.id, validSouthRots: [0, 90, 180, 270] },
  { prefabId: CENTRAL_SANCTUM_180_PREFAB.id, validSouthRots: [0, 90, 180, 270] },
];

function isOuterObjectiveCandidateValid(input: {
  pieces: readonly TerrainPiece[];
  markerPos: Point2D;
  isWestFlank: boolean;
  isSouthHalf: boolean;
  board: BoardConfig;
  dzDepth: number;
  existingEnvelopes: readonly PlacedFootprintEnvelope[];
}): boolean {
  const { pieces, markerPos, isWestFlank, isSouthHalf, board, existingEnvelopes } =
    input;
  const allPts = pieces.flatMap((p) => p.points);
  const bb = computePointsBBox(allPts);

  // 1. Preserve >= 2.72" outer 60mm flank corridor & >= 1.25" inner clearance toward center
  if (isWestFlank) {
    if (bb.minX < 2.72 || bb.maxX > board.width * 0.5 - 1.15) return false;
  } else {
    if (bb.maxX > board.width - 2.72 || bb.minX < board.width * 0.5 + 1.15) {
      return false;
    }
  }
  if (bb.minY < 2.2 || bb.maxY > board.height - 2.2) return false;
  if (isSouthHalf && bb.maxY > board.height * 0.5 - 2.2) return false;
  if (!isSouthHalf && bb.minY < board.height * 0.5 + 2.2) return false;

  // 2. Fast O(1) envelope separation check BEFORE base-disc sampling (>=2.5" between Objective Ruins so 60mm Saints pass freely between them!)
  const candHull = computeConvexHull2D(allPts);
  for (const ex of existingEnvelopes) {
    if (!bboxesOverlap(bb, ex.bbox, 2.55)) continue;
    const gap = minPolygonGap(candHull, ex.hull);
    if (gap < 2.45) return false;
  }

  // 3. White-cross Objective coordinate must be solidly covered (>50% for a 32mm base) & not buried inside an impassable pillar
  const hitsImpassableAtCross = pieces.some(
    (p) => p.tags.includes("impassable") && pointInPolygon(markerPos, p.points)
  );
  if (hitsImpassableAtCross) return false;

  const covers32mm = isBaseOnOrInUnifiedTerrain(
    { center: markerPos, rot: 0, base: { kind: "round", mm: 32 } },
    0,
    pieces[0].id,
    pieces,
    0.5
  );
  if (!covers32mm) return false;

  // 4. Fast 9-point probe verifying a non-climbing 60mm (2.36") ground model overlaps >50% of the 0" footprint
  const r60 = mmToInches(60) * 0.5;
  const base60: BaseShape = { kind: "round", mm: 60 };
  const solidGroundParts = pieces.filter(
    (p) =>
      (p.undersideZ === undefined || p.undersideZ < 3.0 - 1e-4) &&
      (p.tags.includes("impassable") ||
        (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) ||
        (p.floorZ > 1.0 + 1e-4 && !p.tags.includes("ladder")))
  );
  const cx = (bb.minX + bb.maxX) * 0.5;
  const cy = (bb.minY + bb.maxY) * 0.5;
  const probePts: Point2D[] = [
    { x: cx, y: cy },
    markerPos,
    { x: cx - 1.2, y: cy },
    { x: cx + 1.2, y: cy },
    { x: cx, y: cy - 1.1 },
    { x: cx, y: cy + 1.1 },
    { x: bb.minX + 1.25, y: cy },
    { x: bb.maxX - 1.25, y: cy },
    { x: cx, y: isSouthHalf ? bb.minY + 1.25 : bb.maxY - 1.25 },
  ];
  let has60mmGroundSpot = false;
  for (const pt of probePts) {
    const blocked = solidGroundParts.some(
      (sp) =>
        pointInPolygon(pt, sp.points) ||
        distanceToPolygonEdges(pt, sp.points) < r60 - 1e-3
    );
    if (blocked) continue;
    if (
      isBaseOnOrInUnifiedTerrain(
        { center: pt, rot: 0, base: base60 },
        0,
        pieces[0].id,
        pieces,
        0.5
      )
    ) {
      has60mmGroundSpot = true;
      break;
    }
  }
  return has60mmGroundSpot;
}

function selectOuterObjectivePlacement(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  rng: () => number,
  spec: {
    objId: string;
    ruinLabel: string;
    markerPos: Point2D;
    isWestFlank: boolean;
    isSouthHalf: boolean;
    excludePrefabId?: string;
  }
): { prefabId: string; rotDeg: number; center: Point2D; pieces: TerrainPiece[] } {
  const baseOuterPool =
    board.width >= 44
      ? OUTER_OBJECTIVE_CANDIDATE_PREFABS_48
      : OUTER_OBJECTIVE_CANDIDATE_PREFABS_36;
  const pool = shuffleInPlace(
    baseOuterPool.filter(
      (c) => !spec.excludePrefabId || c.prefabId !== spec.excludePrefabId
    ),
    rng
  );

  // Jitter offsets across ±1.5"..2.2" biased slightly inward from x = 6" / W - 6" so >=2.7" flank lanes stay open
  const dxSamples = spec.isWestFlank
    ? [0.4, 0.9, 1.35, 1.75, 2.15, -0.15, 0.65, 1.55, 1.95]
    : [-0.4, -0.9, -1.35, -1.75, -2.15, 0.15, -0.65, -1.55, -1.95];
  const dySamples = [
    -2.1, -1.65, -1.2, -0.75, -0.25, 0.25, 0.75, 1.2, 1.65, 2.1, 0,
  ];
  shuffleInPlace(dxSamples, rng);
  shuffleInPlace(dySamples, rng);

  const savedSeq = ctx.seq;
  for (const entry of pool) {
    const prefab = findPrefabDef(entry.prefabId);
    const rots = shuffleInPlace([...entry.validSouthRots], rng);
    for (const baseRot of rots) {
      const rotDeg = spec.isSouthHalf
        ? baseRot
        : normalizeDegrees(baseRot + 180);
      // Compute exact rotated local bounding box once so we only test (dx, dy) inside valid flank & equator bounds!
      const rotLocalPts = prefab.parts.flatMap((part) =>
        part.localPoints.map((lp) => localToWorld(lp, { x: 0, y: 0 }, rotDeg))
      );
      const lbb = computePointsBBox(rotLocalPts);
      const minCenterX = Math.max(
        spec.markerPos.x - lbb.maxX + 0.55,
        spec.isWestFlank ? 2.75 - lbb.minX : board.width * 0.5 + 1.25 - lbb.minX
      );
      const maxCenterX = Math.min(
        spec.markerPos.x - lbb.minX - 0.55,
        spec.isWestFlank
          ? board.width * 0.5 - 1.25 - lbb.maxX
          : board.width - 2.75 - lbb.maxX
      );
      const minCenterY = Math.max(
        spec.markerPos.y - lbb.maxY + 0.55,
        spec.isSouthHalf ? 2.25 - lbb.minY : board.height * 0.5 + 2.25 - lbb.minY
      );
      const maxCenterY = Math.min(
        spec.markerPos.y - lbb.minY - 0.55,
        spec.isSouthHalf
          ? board.height * 0.5 - 2.25 - lbb.maxY
          : board.height - 2.25 - lbb.maxY
      );
      if (minCenterX > maxCenterX + 1e-3 || minCenterY > maxCenterY + 1e-3) {
        continue;
      }

      for (let attempt = 0; attempt < 6; attempt++) {
        const spread = (u: number): number =>
          u < 0.5 ? u * 0.5 : 1 - (1 - u) * 0.5;
        const tx = attempt < 4 ? spread(rng()) : rng();
        const ty = attempt < 4 ? spread(rng()) : rng();
        const center = {
          x: roundCoord(
            minCenterX + tx * Math.max(0, maxCenterX - minCenterX)
          ),
          y: roundCoord(
            minCenterY + ty * Math.max(0, maxCenterY - minCenterY)
          ),
        };
        ctx.seq = savedSeq;
        const pieces = buildPrefabPieces(ctx, entry.prefabId, {
          center,
          rotDeg,
          label: spec.ruinLabel,
          objectiveId: spec.objId,
          compoundIdOverride: `cmp_${spec.objId}`,
        });
        if (
          isOuterObjectiveCandidateValid({
            pieces,
            markerPos: spec.markerPos,
            isWestFlank: spec.isWestFlank,
            isSouthHalf: spec.isSouthHalf,
            board,
            dzDepth,
            existingEnvelopes: ctx.envelopes,
          })
        ) {
          return { prefabId: entry.prefabId, rotDeg, center, pieces };
        }
      }
    }
  }

  // Guaranteed safe inward-offset fallback
  ctx.seq = savedSeq;
  const fallbackCenter = {
    x: spec.isWestFlank ? 7.4 : board.width - 7.4,
    y: spec.markerPos.y,
  };
  const fallbackRot = spec.isSouthHalf ? 0 : 180;
  const pieces = buildPrefabPieces(ctx, CENTRAL_SANCTUM_180_PREFAB.id, {
    center: fallbackCenter,
    rotDeg: fallbackRot,
    label: spec.ruinLabel,
    objectiveId: spec.objId,
    compoundIdOverride: `cmp_${spec.objId}`,
  });
  return {
    prefabId: CENTRAL_SANCTUM_180_PREFAB.id,
    rotDeg: fallbackRot,
    center: fallbackCenter,
    pieces,
  };
}

function tryPlaceSymmetryAwarePrefab(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  spec: {
    southPrefabId: string;
    northPrefabId?: string;
    center: Point2D;
    rotDeg: number;
    labelPrefix?: string;
    buildingBufferInches?: number;
    scatterBufferInches?: number;
  }
): boolean {
  const W = board.width;
  const H = board.height;
  const startSeq = ctx.seq;

  const isDeadCenter =
    Math.abs(spec.center.x - W * 0.5) < 0.15 &&
    Math.abs(spec.center.y - H * 0.5) < 0.15;

  const southPieces = buildPrefabPieces(ctx, spec.southPrefabId, {
    center: { x: roundCoord(spec.center.x), y: roundCoord(spec.center.y) },
    rotDeg: spec.rotDeg,
    label: spec.labelPrefix ? `${spec.labelPrefix} A` : undefined,
    rng: symmetry === "rotational_180" && isDeadCenter ? undefined : rng,
  });

  if (
    !areCandidatePiecesValidAgainstEnvelopes(
      ctx.envelopes,
      southPieces,
      board,
      dzDepth,
      {
        buildingBufferInches: spec.buildingBufferInches,
        scatterBufferInches: spec.scatterBufferInches,
      }
    )
  ) {
    ctx.seq = startSeq;
    return false;
  }

  if (symmetry === "asymmetric" || isDeadCenter) {
    registerPlacedGroup(ctx, southPieces);
    return true;
  }

  let northPieces: TerrainPiece[];
  if (symmetry === "rotational_180") {
    northPieces = mirror180Pieces(ctx, southPieces, board, "B");
  } else {
    const northId = spec.northPrefabId ?? spec.southPrefabId;
    const jx = (rng() - 0.5) * 1.1;
    const jy = (rng() - 0.5) * 0.9;
    const clampedNx = Math.max(
      3.15,
      Math.min(W - 3.15, W - spec.center.x + jx)
    );
    const clampedNy = Math.max(
      2.6,
      Math.min(H - 2.6, H - spec.center.y + jy)
    );
    northPieces = buildPrefabPieces(ctx, northId, {
      center: {
        x: roundCoord(clampedNx),
        y: roundCoord(clampedNy),
      },
      rotDeg: normalizeDegrees(spec.rotDeg + 180),
      label: spec.labelPrefix ? `${spec.labelPrefix} B` : undefined,
      rng,
    });
  }

  const tempEnvelopes = [...ctx.envelopes, buildEnvelopeForGroup(southPieces)];
  if (
    !areCandidatePiecesValidAgainstEnvelopes(
      tempEnvelopes,
      northPieces,
      board,
      dzDepth,
      {
        buildingBufferInches: spec.buildingBufferInches,
        scatterBufferInches: spec.scatterBufferInches,
      }
    )
  ) {
    ctx.seq = startSeq;
    return false;
  }

  registerPlacedGroup(ctx, southPieces);
  registerPlacedGroup(ctx, northPieces);
  return true;
}

/**
 * Generates Poisson-disc free-space candidate coordinates within a target bounding band
 * and attempts organic `15°`-rotated prefab placements respecting `+0.75"` building exclusion buffers.
 */
function scatterViaPoissonFreeSpace(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  request: {
    prefabPool: readonly string[];
    targetPairsOrCount: number;
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    minPoissonDist: number;
    rotChoicesDeg?: readonly number[];
  }
): number {
  const acceptedCenters: Point2D[] = [];
  let placedGroups = 0;
  const maxDarts = Math.max(32, request.targetPairsOrCount * 24);

  for (let dart = 0; dart < maxDarts && placedGroups < request.targetPairsOrCount; dart++) {
    const cx = roundCoord(
      request.xMin + rng() * Math.max(0.1, request.xMax - request.xMin)
    );
    const cy = roundCoord(
      request.yMin + rng() * Math.max(0.1, request.yMax - request.yMin)
    );
    const cand = { x: cx, y: cy };
    if (
      acceptedCenters.some((p) => distance2D(p, cand) < request.minPoissonDist)
    ) {
      continue;
    }

    const southPrefabId =
      request.prefabPool[Math.floor(rng() * request.prefabPool.length)];
    const northPrefabId =
      request.prefabPool[Math.floor(rng() * request.prefabPool.length)];
    const rotDeg = request.rotChoicesDeg
      ? request.rotChoicesDeg[
          Math.floor(rng() * request.rotChoicesDeg.length)
        ]
      : randomRot15(rng);

    const ok = tryPlaceSymmetryAwarePrefab(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      {
        southPrefabId,
        northPrefabId,
        center: cand,
        rotDeg,
      }
    );
    if (ok) {
      acceptedCenters.push(cand);
      placedGroups += 1;
    }
  }

  return placedGroups;
}

/* ============================================================================
 * Oriented Quad Builder & Clean Trench Routing Around Objective Ruins
 * ========================================================================== */

function buildOrientedQuad(
  p1: Point2D,
  p2: Point2D,
  halfWidth: number,
  trimEnds = 0.05
): Point2D[] | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len <= trimEnds * 2 + 0.6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const a = { x: p1.x + ux * trimEnds, y: p1.y + uy * trimEnds };
  const b = { x: p2.x - ux * trimEnds, y: p2.y - uy * trimEnds };
  return [
    { x: roundCoord(a.x - nx * halfWidth), y: roundCoord(a.y - ny * halfWidth) },
    { x: roundCoord(b.x - nx * halfWidth), y: roundCoord(b.y - ny * halfWidth) },
    { x: roundCoord(b.x + nx * halfWidth), y: roundCoord(b.y + ny * halfWidth) },
    { x: roundCoord(a.x + nx * halfWidth), y: roundCoord(a.y + ny * halfWidth) },
  ];
}

function buildRoutedTrenchNetwork(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  topologyIdx: number
): void {
  const W = board.width;
  const H = board.height;

  // 4 distinct West-to-East macro trench topologies per seed:
  //   0: Staggered Parallel Lines + Offset Flank Saps
  //   1: Forward Chevron Redoubt (angled 12°-18° wings peaking toward center gap)
  //   2: Split-Bastion Echelon Zig-Zag
  //   3: Sweeping Diagonal Sap Loop
  const baseY = Math.max(4.65, dzDepth - 0.8 + rng() * 3.5);
  const x1 = W * (0.19 + rng() * 0.14);
  const x2 = W * (0.44 + rng() * 0.12);
  const x3 = W * (0.67 + rng() * 0.14);
  let waypointsSouth: Point2D[];
  if (topologyIdx === 0) {
    const jog = (rng() - 0.5) * 1.9;
    waypointsSouth = [
      { x: 0, y: baseY },
      { x: x1, y: Math.max(4.55, baseY + jog) },
      { x: x2, y: baseY + 1.15 + rng() * 1.0 },
      { x: x3, y: Math.max(4.55, baseY - jog) },
      { x: W, y: Math.max(4.55, baseY + (rng() - 0.5) * 1.2) },
    ];
  } else if (topologyIdx === 1) {
    const peakY = Math.min(H * 0.5 - 4.2, dzDepth + 3.2 + rng() * 2.2);
    waypointsSouth = [
      { x: 0, y: Math.max(4.55, dzDepth - 0.5 + rng() * 2.1) },
      { x: x1, y: baseY + 0.55 },
      { x: x2, y: peakY },
      { x: x3, y: baseY + 0.55 },
      { x: W, y: Math.max(4.55, dzDepth - 0.5 + rng() * 2.1) },
    ];
  } else if (topologyIdx === 2) {
    waypointsSouth = [
      { x: 0, y: Math.max(4.55, baseY + (rng() - 0.5) * 1.4) },
      { x: W * (0.18 + rng() * 0.1), y: Math.max(4.55, baseY - 0.75) },
      { x: W * (0.38 + rng() * 0.1), y: baseY + 1.45 },
      { x: W * (0.58 + rng() * 0.1), y: Math.max(4.55, baseY - 0.55) },
      { x: W * (0.78 + rng() * 0.1), y: baseY + 1.05 },
      { x: W, y: baseY },
    ];
  } else {
    const edgeY = Math.max(4.65, dzDepth + 0.4 + rng() * 2.8);
    const dipY = Math.max(4.55, edgeY - (1.0 + rng() * 1.3));
    waypointsSouth = [
      { x: 0, y: edgeY },
      { x: x1, y: dipY },
      { x: x2, y: edgeY + 0.8 + rng() * 1.2 },
      { x: x3, y: dipY },
      { x: W, y: edgeY },
    ];
  }

  const targetBaySpan = 3.9 + rng() * 2.3;
  // Subdivide each polyline leg and route around Objective Ruin +0.78" exclusion hulls!
  const emitSideTrenchSegments = (
    waypoints: readonly Point2D[],
    mirrorPair: boolean,
    labelTag: string
  ): Point2D[][] => {
    const placedMidAxes: Point2D[][] = [];
    let segCounter = 0;

    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const legLen = distance2D(a, b);
      const subCount = Math.max(1, Math.round(legLen / targetBaySpan));

      for (let s = 0; s < subCount; s++) {
        const t0 = s / subCount;
        const t1 = (s + 1) / subCount;
        const pA0 = {
          x: a.x + (b.x - a.x) * t0,
          y: a.y + (b.y - a.y) * t0,
        };
        const pB0 = {
          x: a.x + (b.x - a.x) * t1,
          y: a.y + (b.y - a.y) * t1,
        };

        // Detour Y toward DZ (down to y = 2.6") if segment approaches within <0.78" of a South-jittered Objective Ruin
        const yShifts = [
          0, -0.6, -1.2, -1.8, -2.4, -3.0, -3.6, -4.2, -4.8, 0.6, 1.2,
        ];
        for (const dy of yShifts) {
          const trimStart = i === 0 && s === 0 ? 0.0 : 0.1;
          const trimEnd =
            i === waypoints.length - 2 && s === subCount - 1 ? 0.0 : 0.1;
          const pA = { x: pA0.x, y: pA0.y + dy };
          const pB = { x: pB0.x, y: pB0.y + dy };
          const quad = buildOrientedQuad(pA, pB, 0.95, Math.max(trimStart, trimEnd));
          if (!quad) continue;
          if (i === 0 && s === 0) {
            quad[0].x = 0;
            quad[3].x = 0;
          }
          if (i === waypoints.length - 2 && s === subCount - 1) {
            quad[1].x = W;
            quad[2].x = W;
          }

          const pieceS: TerrainPiece = {
            id: `ter_gen_${++ctx.seq}_tr_${++segCounter}`,
            label: `${labelTag} Trench Bay ${segCounter}`,
            presetId: "trench",
            floorZ: 0,
            blockingZ: 0,
            tags: ["trench", "cover"],
            locked: false,
            points: quad,
            partRole: "trench_lane",
          };

          if (
            !areCandidatePiecesValidAgainstEnvelopes(
              ctx.envelopes,
              [pieceS],
              board,
              dzDepth
            )
          ) {
            continue;
          }

          if (mirrorPair) {
            const pieceN = mirror180Pieces(ctx, [pieceS], board, "North")[0];
            const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup([pieceS])];
            if (
              !areCandidatePiecesValidAgainstEnvelopes(
                tempEnv,
                [pieceN],
                board,
                dzDepth
              )
            ) {
              continue;
            }
            registerPlacedGroup(ctx, [pieceS]);
            registerPlacedGroup(ctx, [pieceN]);
          } else {
            registerPlacedGroup(ctx, [pieceS]);
          }
          placedMidAxes.push([pA, pB]);
          break;
        }
      }
    }
    return placedMidAxes;
  };

  const mirrorTrenches = symmetry === "rotational_180";
  const southAxes = emitSideTrenchSegments(
    waypointsSouth,
    mirrorTrenches,
    "South"
  );
  let northAxes: Point2D[][] = [];

  if (!mirrorTrenches) {
    const northBaseY = H - dzDepth - (1.55 + rng() * 1.1);
    const wpNorth: Point2D[] = [
      { x: 0, y: northBaseY },
      { x: W * 0.28, y: northBaseY - 0.6 },
      { x: W * 0.5, y: northBaseY - 0.85 },
      { x: W * 0.72, y: northBaseY + 0.35 },
      { x: W, y: northBaseY - 0.2 },
    ];
    northAxes = emitSideTrenchSegments(wpNorth, false, "North");
  }

  // Forward communication sap spur into an open inner corridor between outer & central Objective Ruins
  const sapXCandidates = [
    W * 0.34 + (rng() - 0.5) * 1.4,
    W * 0.66 + (rng() - 0.5) * 1.4,
  ];
  for (const sx of sapXCandidates) {
    const p1 = { x: sx, y: dzDepth + 3.2 };
    const p2 = { x: sx + (rng() - 0.5) * 1.6, y: H * 0.5 - 2.4 };
    const sapQuad = buildOrientedQuad(p1, p2, 0.9, 0.12);
    if (!sapQuad) continue;
    const sapPiece: TerrainPiece = {
      id: `ter_gen_${++ctx.seq}_sap`,
      label: "Communication Sap A",
      presetId: "trench",
      floorZ: 0,
      blockingZ: 0,
      tags: ["trench", "cover"],
      locked: false,
      points: sapQuad,
      partRole: "trench_lane",
    };
    if (
      !areCandidatePiecesValidAgainstEnvelopes(
        ctx.envelopes,
        [sapPiece],
        board,
        dzDepth
      )
    ) {
      continue;
    }
    if (mirrorTrenches) {
      const sapNorth = mirror180Pieces(ctx, [sapPiece], board, "B")[0];
      const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup([sapPiece])];
      if (
        areCandidatePiecesValidAgainstEnvelopes(
          tempEnv,
          [sapNorth],
          board,
          dzDepth
        )
      ) {
        registerPlacedGroup(ctx, [sapPiece]);
        registerPlacedGroup(ctx, [sapNorth]);
        break;
      }
    } else {
      registerPlacedGroup(ctx, [sapPiece]);
      break;
    }
  }

  // Place <= 3.0" Open-climb earthen revetment parapets (+2.5") along key forward trench segments
  const combinedAxes = [...southAxes, ...northAxes];
  const maxBanks = Math.min(4, Math.max(2, Math.ceil(combinedAxes.length * 0.5)));
  const shuffledAxes = shuffleInPlace(combinedAxes, rng);
  let placedBanks = 0;
  for (const [pA, pB] of shuffledAxes) {
    if (placedBanks >= maxBanks) break;
    const dx = pB.x - pA.x;
    const dy = pB.y - pA.y;
    const len = Math.hypot(dx, dy);
    if (len < 2.2) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const midAxisY = (pA.y + pB.y) * 0.5;
    const towardCenterSign =
      (midAxisY < H * 0.5 ? 1 : -1) * (ny >= 0 ? 1 : -1);
    for (const dirMult of [towardCenterSign]) {
      const offset = 1.62 * dirMult; // 0.95" trench + 0.10" gap + 0.57" bank half-width -> 0 overlap!
      const rawQA = { x: pA.x + nx * offset, y: pA.y + ny * offset };
      const rawQB = { x: pB.x + nx * offset, y: pB.y + ny * offset };
      // Trim outer X endpoints inside [1.7", W - 1.7"] so West/East flank trench bays get +2.5" firestep parapets too!
      const clampAlongSeg = (pt: Point2D, other: Point2D): Point2D => {
        let res = { ...pt };
        if (res.x < 1.7 && other.x > 1.75) {
          const t = (1.7 - res.x) / (other.x - res.x);
          res = { x: 1.7, y: res.y + (other.y - res.y) * t };
        } else if (res.x > W - 1.7 && other.x < W - 1.75) {
          const t = (W - 1.7 - res.x) / (other.x - res.x);
          res = { x: W - 1.7, y: res.y + (other.y - res.y) * t };
        }
        return res;
      };
      const qA = clampAlongSeg(rawQA, rawQB);
      const qB = clampAlongSeg(rawQB, rawQA);
      const bankQuad = buildOrientedQuad(qA, qB, 0.56, 0.18);
      if (!bankQuad) continue;

      const bankS: TerrainPiece = {
        id: `ter_gen_${++ctx.seq}_bank`,
        label: `Earthen Firestep Parapet ${placedBanks + 1} A`,
        presetId: "ruin",
        floorZ: 2.5,
        blockingZ: 2.5,
        tags: ["elevated", "cover", "blocking", "trench_wall", "raised_ground"],
        locked: false,
        points: bankQuad,
        partRole: "bank",
      };
      if (
        !areCandidatePiecesValidAgainstEnvelopes(
          ctx.envelopes,
          [bankS],
          board,
          dzDepth
        )
      ) {
        continue;
      }
      if (mirrorTrenches) {
        const bankN = mirror180Pieces(ctx, [bankS], board, "B")[0];
        const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup([bankS])];
        if (
          !areCandidatePiecesValidAgainstEnvelopes(
            tempEnv,
            [bankN],
            board,
            dzDepth
          )
        ) {
          continue;
        }
        registerPlacedGroup(ctx, [bankS]);
        registerPlacedGroup(ctx, [bankN]);
        placedBanks += 1;
        break;
      } else {
        registerPlacedGroup(ctx, [bankS]);
        placedBanks += 1;
        break;
      }
    }
  }
}

/* ============================================================================
 * Algorithmic Open +3.0" Deck-Edge-to-Deck-Edge Ramshackle Bridge Snapping
 * ========================================================================== */

interface OpenDeckRimSample {
  compoundId: string;
  deckId: string;
  pt: Point2D;
  outNormal: Point2D;
}

function collectOpenElevatedDeckRimSamples(
  terrain: readonly TerrainPiece[]
): OpenDeckRimSample[] {
  const decks = terrain.filter(
    (p) =>
      Boolean(p.compoundId) &&
      p.partRole === "floor" &&
      Math.abs(p.floorZ - 3.0) <= 0.25
  );
  const tallBlockers = terrain.filter(
    (p) =>
      !p.tags.includes("smoke") &&
      !p.tags.includes("bridge") &&
      (p.tags.includes("impassable") || p.blockingZ > 3.15)
  );

  const samples: OpenDeckRimSample[] = [];
  for (const deck of decks) {
    const c = polygonCentroid(deck.points);
    for (let i = 0; i < deck.points.length; i++) {
      const a = deck.points[i];
      const b = deck.points[(i + 1) % deck.points.length];
      const edgeLen = distance2D(a, b);
      if (edgeLen < 1.5) continue;
      const ux = (b.x - a.x) / edgeLen;
      const uy = (b.y - a.y) / edgeLen;
      let nx = -uy;
      let ny = ux;
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if ((mid.x - c.x) * nx + (mid.y - c.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }

      const steps = Math.max(1, Math.floor((edgeLen - 1.2) / 0.75));
      for (let s = 0; s <= steps; s++) {
        const t = steps === 0 ? 0.5 : (0.6 + s * ((edgeLen - 1.2) / steps)) / edgeLen;
        const pt = {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
        };
        const probeOut = { x: pt.x + nx * 0.3, y: pt.y + ny * 0.3 };

        const blockedByWall = tallBlockers.some(
          (w) =>
            pointInPolygon(pt, w.points) ||
            pointInPolygon(probeOut, w.points) ||
            distanceToPolygonEdges(pt, w.points) < 0.42
        );
        if (blockedByWall) continue;

        samples.push({
          compoundId: deck.compoundId!,
          deckId: deck.id,
          pt,
          outNormal: { x: nx, y: ny },
        });
      }
    }
  }
  return samples;
}

function snapBridgesBetweenOpenElevatedDecks(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  maxBridgePairs = 2
): number {
  const samples = collectOpenElevatedDeckRimSamples(ctx.terrain);
  if (samples.length < 2) return 0;

  interface BridgeCandidate {
    a: OpenDeckRimSample;
    b: OpenDeckRimSample;
    span: number;
    interBuilding: boolean;
    score: number;
  }
  const deckById = new Map<string, TerrainPiece>();
  for (const t of ctx.terrain) {
    if (t.partRole === "floor") deckById.set(t.id, t);
  }

  const candidates: BridgeCandidate[] = [];
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    for (let j = i + 1; j < samples.length; j++) {
      const b = samples[j];
      if (a.deckId === b.deckId) continue;
      const interBuilding = a.compoundId !== b.compoundId;
      if (!interBuilding) {
        const dA = deckById.get(a.deckId);
        const dB = deckById.get(b.deckId);
        if (!dA || !dB || minPolygonGap(dA.points, dB.points) < 1.75) {
          continue;
        }
      }
      const dx = b.pt.x - a.pt.x;
      const dy = b.pt.y - a.pt.y;
      const span = Math.hypot(dx, dy);
      const maxSpan = interBuilding ? 9.2 : 4.6;
      if (span < 1.5 || span > maxSpan) continue;
      const ux = dx / span;
      const uy = dy / span;
      const dotA = a.outNormal.x * ux + a.outNormal.y * uy;
      const dotB = -(b.outNormal.x * ux + b.outNormal.y * uy);
      if (dotA < 0.46 || dotB < 0.46) continue;

      candidates.push({
        a,
        b,
        span,
        interBuilding,
        // Strongly prioritize inter-building skybridges over intra-compound chasm spans
        score:
          (interBuilding ? 5.0 : 0.0) +
          dotA +
          dotB -
          span * 0.1 +
          rng() * 0.35,
      });
    }
  }

  candidates.sort((x, y) => y.score - x.score);
  let placedBridges = 0;

  for (const cand of candidates) {
    if (placedBridges >= maxBridgePairs) break;
    const dx = cand.b.pt.x - cand.a.pt.x;
    const dy = cand.b.pt.y - cand.a.pt.y;
    const ux = dx / cand.span;
    const uy = dy / cand.span;
    // Extend 0.12" onto each open +3.0" deck lip (flush abutment, never stabbing deep inside decks)
    const pStart = {
      x: cand.a.pt.x - ux * 0.12,
      y: cand.a.pt.y - uy * 0.12,
    };
    const pEnd = {
      x: cand.b.pt.x + ux * 0.12,
      y: cand.b.pt.y + uy * 0.12,
    };
    const quad = buildOrientedQuad(pStart, pEnd, 0.88, 0.0);
    if (!quad) continue;

    const edgeMarginOk = quad.every(
      (pt) =>
        pt.x >= 1.55 &&
        pt.x <= board.width - 1.55 &&
        pt.y >= 1.55 &&
        pt.y <= board.height - 1.55
    );
    if (!edgeMarginOk) continue;

    // Bridge must NEVER intersect any solid wall/window/doorway/pillar/bridge or non-building terrain!
    const collidesIllegal = ctx.terrain.some((ex) => {
      if (!polygonsInteriorOverlap(quad, ex.points)) return false;
      // Only allow overlapping the 0" footprint / 0.5" interior rubble / +3.0" endpoint decks of the connected buildings!
      const belongsToEndpoints =
        ex.compoundId === cand.a.compoundId ||
        ex.compoundId === cand.b.compoundId;
      if (!belongsToEndpoints) return true;
      if (
        ex.partRole === "floor" &&
        ex.id !== cand.a.deckId &&
        ex.id !== cand.b.deckId
      ) {
        return true;
      }
      if (
        ex.tags.includes("impassable") ||
        ex.blockingZ > 3.05 ||
        ex.partRole === "wall" ||
        ex.partRole === "window" ||
        ex.partRole === "doorway"
      ) {
        return true;
      }
      return false;
    });
    if (collidesIllegal) continue;

    const bridgeS: TerrainPiece = {
      id: `ter_gen_${++ctx.seq}_bridge`,
      label: `Ramshackle Bridge ${placedBridges + 1} A`,
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 3.0,
      tags: ["elevated", "cover", "bridge", "plank"],
      locked: false,
      points: quad,
      partRole: "floor",
    };

    const midY = (pStart.y + pEnd.y) * 0.5;
    const midX = (pStart.x + pEnd.x) * 0.5;
    const crossesCenter =
      Math.abs(midX - board.width * 0.5) < 0.25 &&
      Math.abs(midY - board.height * 0.5) < 0.25;

    if (symmetry === "rotational_180" && !crossesCenter) {
      const bridgeN = mirror180Pieces(ctx, [bridgeS], board, "B")[0];
      if (polygonsInteriorOverlap(bridgeS.points, bridgeN.points)) continue;
      const mirrorCollides = ctx.terrain.some((ex) => {
        if (!polygonsInteriorOverlap(bridgeN.points, ex.points)) return false;
        if (
          ex.tags.includes("impassable") ||
          ex.blockingZ > 3.05 ||
          ex.partRole === "wall" ||
          ex.partRole === "window" ||
          ex.partRole === "doorway" ||
          !ex.compoundId
        ) {
          return true;
        }
        return false;
      });
      if (mirrorCollides) continue;
      registerPlacedGroup(ctx, [bridgeS]);
      registerPlacedGroup(ctx, [bridgeN]);
      placedBridges += 2;
    } else {
      registerPlacedGroup(ctx, [bridgeS]);
      placedBridges += 1;
    }
  }

  return placedBridges;
}

/* ============================================================================
 * Audit-Guided Dynamic Sightline Closure (Zero Fixed Stencil Coordinates!)
 * ========================================================================== */

function closeOpenSightCorridorsAndStagingGaps(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  ruleset: RulesetConstants,
  rng: () => number
): void {
  const W = board.width;
  const H = board.height;

  const getLosTerrain = (): TerrainPiece[] =>
    ctx.terrain.filter(
      (p) =>
        p.tags.includes("smoke") ||
        p.blockingZ > 0.05 ||
        Math.abs(p.floorZ) > 0.05 ||
        p.undersideZ !== undefined
    );

  const ySouthProbe = Math.max(1.2, dzDepth - 1.0);
  const yNorthProbe = Math.min(H - 1.2, H - dzDepth + 1.0);

  // Fast 10-microsecond vertical ray check along the exact 32mm base-edge gap segment (ySouth+0.63" .. yNorth-0.63")
  const isVerticalColClear = (
    colX: number,
    pieces: readonly TerrainPiece[]
  ): boolean => {
    const p1 = { x: colX, y: ySouthProbe + 0.63 };
    const p2 = { x: colX, y: yNorthProbe - 0.63 };
    for (const piece of pieces) {
      if (piece.undersideZ !== undefined && !piece.tags.includes("smoke")) {
        continue;
      }
      if (!piece.tags.includes("smoke") && piece.blockingZ < 1.55) {
        continue;
      }
      if (pointInPolygon(p1, piece.points) || pointInPolygon(p2, piece.points)) {
        return false;
      }
      const pts = piece.points;
      for (let i = 0; i < pts.length; i++) {
        if (
          segmentsIntersectInclusive(
            p1,
            p2,
            pts[i],
            pts[(i + 1) % pts.length],
            1e-5
          )
        ) {
          return false;
        }
      }
    }
    return true;
  };

  const obsSouth32 = makeAuditDummyProfile("obs_s", "south", 32, 1.5);
  const obsNorth32 = makeAuditDummyProfile("obs_n", "north", 32, 1.5);

  // Exact fast check matching auditBattlefieldGoldenRules 100% (pre-filtering local cover bbox so evaluateTargetCover25D runs in ~0.01ms)
  const isColumnProtectedFast = (
    colX: number,
    pieces: TerrainPiece[]
  ): boolean => {
    const sPos = makeAuditDummyState(colX, ySouthProbe, 0, "south");
    const nPos = makeAuditDummyState(colX, yNorthProbe, 0, "north");
    if (!isVerticalColClear(colX, pieces)) {
      const los = computeLoS25D({
        observerProfile: obsSouth32,
        observerState: sPos,
        targetProfile: obsNorth32,
        targetState: nPos,
        terrain: pieces,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      });
      if (los.status !== "CLEAR") return true;
    }
    const nearProbeCover = pieces.filter(
      (p) =>
        !p.tags.includes("smoke") &&
        p.tags.includes("cover") &&
        p.blockingZ >= 0.8 &&
        p.points.some(
          (pt) =>
            Math.abs(pt.x - colX) <= 3.0 &&
            (Math.abs(pt.y - ySouthProbe) <= 2.2 ||
              Math.abs(pt.y - yNorthProbe) <= 2.2)
        )
    );
    if (nearProbeCover.length === 0) return false;
    if (
      evaluateTargetCover25D({
        observerProfile: obsNorth32,
        observerState: nPos,
        targetProfile: obsSouth32,
        targetState: sPos,
        terrain: nearProbeCover,
        statusFlags: ruleset.statusFlags,
      }).hasCover
    ) {
      return true;
    }
    return evaluateTargetCover25D({
      observerProfile: obsSouth32,
      observerState: sPos,
      targetProfile: obsNorth32,
      targetState: nPos,
      terrain: nearProbeCover,
      statusFlags: ruleset.statusFlags,
    }).hasCover;
  };

  let losSnap = getLosTerrain();
  const openColumns: number[] = [];
  for (let x = 2.0; x <= W - 2.0 + 1e-4; x += 2.0) {
    if (!isColumnProtectedFast(x, losSnap)) {
      openColumns.push(x);
    }
  }

  shuffleInPlace(openColumns, rng);

  // Close open sightline columns with NML Smoke Banks (strictly inside y in [dzDepth+2", H-dzDepth-2"]),
  // 3.5" High Curtain Walls, 4.5" Shrines, or flush DZ-apron Sandbag Cover!
  for (const colX of openColumns) {
    losSnap = getLosTerrain();
    if (isColumnProtectedFast(colX, losSnap)) continue;

    const isOuterFlankCol = colX <= 4.6 || colX >= W - 4.6;
    const canUseEquator = Math.abs(colX - W * 0.5) >= 2.95;
    const maxNmlY = canUseEquator ? H * 0.5 : H * 0.5 - 2.0;
    const candidateTries: Array<{
      prefabId: string;
      x: number;
      y: number;
      rot: number;
    }> = [];

    const smokeRots = [-35, -20, 15, 30, 45, -45, 0];
    if (isOuterFlankCol) {
      // Diagonal drifting smoke plumes positioned to clear the 1.55" board margin while covering colX = 2.0" & 4.0"
      const flankDiagRots = [-70, 70, -60, 60];
      for (let t = 0; t < 5; t++) {
        const nmlY = roundCoord(
          dzDepth + 4.4 + (t / 4) * Math.max(1.0, maxNmlY - 0.8 - (dzDepth + 4.4))
        );
        const cx = roundCoord(colX < W * 0.5 ? 3.42 + (t % 2) * 0.14 : W - 3.42 - (t % 2) * 0.14);
        candidateTries.push({
          prefabId: "thick_smoke_bank",
          x: cx,
          y: nmlY,
          rot: flankDiagRots[(t + Math.floor(rng() * 2)) % flankDiagRots.length],
        });
      }
      for (let t = 0; t < 3; t++) {
        const nmlY = roundCoord(
          dzDepth + 3.9 + (t / 2) * Math.max(1.0, maxNmlY - 1.2 - (dzDepth + 3.9))
        );
        const cx = roundCoord(colX < W * 0.5 ? 4.62 : W - 4.62);
        candidateTries.push({
          prefabId: "thick_smoke_bank",
          x: cx,
          y: nmlY,
          rot: [-18, 18, 0][t % 3],
        });
      }
      shuffleInPlace(candidateTries, rng);
      // 1.0" Open-cross DZ-apron linear cover (spans x = 1.58"..7.58" so it protects colX = 2.0" & 4.0" without blocking 60mm flank advance!)
      for (const [pid, fx] of [
        ["cover_crescent_sandbags", 4.06],
        ["sandbag_barricade", 4.6],
        ["sandbag_barricade", 5.1],
      ] as const) {
        const sx = roundCoord(colX < W * 0.5 ? fx : W - fx);
        if (Math.abs(sx - colX) > 3.2) continue;
        candidateTries.push({
          prefabId: pid,
          x: sx,
          y: roundCoord(ySouthProbe + 1.06),
          rot: 0,
        });
      }
    } else {
      for (let t = 0; t < 6; t++) {
        const yStart = dzDepth + 3.6;
        const yEnd = Math.max(yStart + 0.6, maxNmlY - 0.9);
        const nmlY = roundCoord(yStart + (t / 5) * (yEnd - yStart));
        const rot = smokeRots[(t + Math.floor(rng() * smokeRots.length)) % smokeRots.length];
        const cx = roundCoord(
          Math.max(4.6, Math.min(W - 4.6, colX + (rng() - 0.5) * 0.35))
        );
        candidateTries.push({
          prefabId: "thick_smoke_bank",
          x: cx,
          y: nmlY,
          rot,
        });
      }
      const solidBlockerPool = [
        "landmark_wrecked_tank",
        "high_curtain_wall",
        "earthwork_artillery_berm",
        "landmark_felled_statue",
        "desecrated_shrine",
      ];
      for (let t = 0; t < 5; t++) {
        const pocketY = roundCoord(
          ySouthProbe + 1.85 + (t / 4) * Math.max(1.8, H * 0.5 - 1.4 - (ySouthProbe + 1.85))
        );
        const pid = solidBlockerPool[(t + Math.floor(rng() * 2)) % solidBlockerPool.length];
        const cx = roundCoord(
          Math.max(4.65, Math.min(W - 4.65, colX + (rng() - 0.5) * 0.35))
        );
        candidateTries.push({
          prefabId: pid,
          x: cx,
          y: pocketY,
          rot: [-20, 0, 20, -10, 15][t % 5],
        });
      }
      shuffleInPlace(candidateTries, rng);
      const apronCoverPool = [
        "cover_crescent_sandbags",
        "sandbag_barricade",
      ];
      for (const dxSlide of [0, -1.15, 1.15, -1.55, 1.55]) {
        const sx = roundCoord(Math.max(4.6, Math.min(W - 4.6, colX + dxSlide)));
        if (Math.abs(sx - colX) > 2.15) continue;
        candidateTries.push({
          prefabId: apronCoverPool[Math.abs(Math.round(dxSlide * 10)) % apronCoverPool.length],
          x: sx,
          y: roundCoord(ySouthProbe + 1.06),
          rot: 0,
        });
      }
    }

    const isLowBufferSightPrefab = (pid: string): boolean =>
      pid === "thick_smoke_bank" ||
      pid === "sandbag_barricade" ||
      pid === "cover_crescent_sandbags";

    const tryCandidateList = (
      symMode: MatchSymmetryMode,
      flipToNorth = false
    ): boolean => {
      for (const tr of candidateTries) {
        const savedTerrainLen = ctx.terrain.length;
        const savedEnvLen = ctx.envelopes.length;
        const savedSeq = ctx.seq;
        const ty = flipToNorth ? roundCoord(H - tr.y) : tr.y;
        const lowBuf = isLowBufferSightPrefab(tr.prefabId) ? 0.08 : undefined;
        if (
          tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symMode, rng, {
            southPrefabId: tr.prefabId,
            northPrefabId:
              tr.prefabId === "sandbag_barricade"
                ? "ruined_stone_wall"
                : tr.prefabId === "cover_crescent_sandbags"
                ? "sandbag_barricade"
                : tr.prefabId,
            center: { x: tr.x, y: ty },
            rotDeg: tr.rot,
            buildingBufferInches: lowBuf,
            scatterBufferInches: lowBuf,
          })
        ) {
          if (isColumnProtectedFast(colX, getLosTerrain())) {
            return true;
          }
          ctx.terrain.length = savedTerrainLen;
          ctx.envelopes.length = savedEnvLen;
          ctx.seq = savedSeq;
        }
      }
      return false;
    };

    let placed = tryCandidateList(symmetry, false);
    if (!placed && symmetry !== "rotational_180") {
      placed =
        tryCandidateList("asymmetric", false) ||
        tryCandidateList("asymmetric", true);
    }
  }

  // Ensure >= 8 protected DZ staging slots on both South and North DZs (Golden Rule #3, p. 29)
  // by placing 1-2 DZ-frontage sandbag/stone cover barricades if diagonal sightlines left a DZ under-protected.
  for (let guardPass = 0; guardPass < 3; guardPass++) {
    const curLos = getLosTerrain();
    const southProtected = countDzStagingSlotsForSide(
      "south",
      board,
      dzDepth,
      ctx.terrain,
      curLos,
      ruleset
    ).protectedSlots;
    const northProtected = countDzStagingSlotsForSide(
      "north",
      board,
      dzDepth,
      ctx.terrain,
      curLos,
      ruleset
    ).protectedSlots;
    if (southProtected >= 8 && northProtected >= 8) {
      break;
    }
    const needNorthOnly =
      southProtected >= 8 &&
      northProtected < 8 &&
      symmetry !== "rotational_180";

    const xCandidates = [8.0, 14.0, W * 0.5, W - 14.0, W - 8.0, 4.2, W - 4.2];
    shuffleInPlace(xCandidates, rng);
    const yOffsets = [dzDepth - 0.35, dzDepth + 0.1, Math.max(2.6, dzDepth * 0.5 + 1.05)];
    let addedBarricade = false;
    for (const cxRaw of xCandidates) {
      if (addedBarricade) break;
      const cx = roundCoord(Math.max(3.85, Math.min(W - 3.85, cxRaw)));
      for (const baseY of yOffsets) {
        const cy = roundCoord(needNorthOnly ? H - baseY : baseY);
        const mode: MatchSymmetryMode = needNorthOnly
          ? "asymmetric"
          : symmetry;
        if (
          tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
            southPrefabId: "sandbag_barricade",
            northPrefabId: "ruined_stone_wall",
            center: { x: cx, y: cy },
            rotDeg: [-15, 0, 15][Math.floor(rng() * 3)],
          })
        ) {
          addedBarricade = true;
          break;
        }
      }
    }
    if (!addedBarricade) break;
  }
}

/* ============================================================================
 * Procedural Battlefield Candidate Builder
 * ========================================================================== */

function buildSingleCandidateBattlefield(
  board: BoardConfig,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  subSeed: number,
  anchorObjectives: boolean,
  ruleset: RulesetConstants
): {
  deploymentZones: DeploymentZone[];
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
} {
  const rng = createMulberry32(subSeed);
  const W = board.width;
  const H = board.height;
  const dzDepth = (H - 24) / 2;

  const deploymentZones: DeploymentZone[] = [
    {
      id: "dz_south",
      side: "south",
      label: `South Deployment (${dzDepth}")`,
      points: rectPts(0, 0, W, dzDepth),
    },
    {
      id: "dz_north",
      side: "north",
      label: `North Deployment (${dzDepth}")`,
      points: rectPts(0, H - dzDepth, W, H),
    },
  ];

  const ctx: PrefabSpawnContext = { seq: 0, terrain: [], envelopes: [] };
  const scenarioMarkers: ScenarioMarker[] = [];

  // Select macro-topology variant (0..3) and central Objective template (0..3) from seed
  const topologyIdx = Math.floor(rng() * 4);
  const centralTemplate =
    CENTRAL_OBJECTIVE_TEMPLATES_180[
      Math.floor(rng() * CENTRAL_OBJECTIVE_TEMPLATES_180.length)
    ];
  const centralRotChoices = [0, 90, 180, 270] as const;
  const centralRot =
    centralRotChoices[Math.floor(rng() * centralRotChoices.length)];

  // 1. Anchor Scenario 1 (*Claim No Man's Land*, p. 79) 5 Objective Ruined Buildings
  //    with genuine floorplan variety, 90° rotations, and ±1.5"-2.2" centroid jitter!
  if (anchorObjectives) {
    const midJitterX =
      symmetry === "rotational_180" ? 0 : roundCoord((rng() - 0.5) * 2.4);
    const midJitterY =
      symmetry === "rotational_180" ? 0 : roundCoord((rng() - 0.5) * 2.0);
    const midPieces = buildPrefabPieces(ctx, centralTemplate.id, {
      center: { x: W * 0.5 + midJitterX, y: H * 0.5 + midJitterY },
      rotDeg: centralRot,
      label: "Objective 3 Ruin (Center)",
      objectiveId: "obj_3",
      compoundIdOverride: "cmp_obj_3",
    });
    registerPlacedGroup(ctx, midPieces);

    const swPlaced = selectOuterObjectivePlacement(ctx, board, dzDepth, rng, {
      objId: "obj_1",
      ruinLabel: "Objective 1 Ruin (SW)",
      markerPos: { x: 6, y: dzDepth + 6 },
      isWestFlank: true,
      isSouthHalf: true,
    });
    registerPlacedGroup(ctx, swPlaced.pieces);

    if (symmetry === "rotational_180") {
      const nePieces = buildPrefabPieces(ctx, swPlaced.prefabId, {
        center: {
          x: roundCoord(W - swPlaced.center.x),
          y: roundCoord(H - swPlaced.center.y),
        },
        rotDeg: normalizeDegrees(swPlaced.rotDeg + 180),
        label: "Objective 5 Ruin (NE)",
        objectiveId: "obj_5",
        compoundIdOverride: "cmp_obj_5",
      });
      registerPlacedGroup(ctx, nePieces);
    } else {
      const nePlaced = selectOuterObjectivePlacement(ctx, board, dzDepth, rng, {
        objId: "obj_5",
        ruinLabel: "Objective 5 Ruin (NE)",
        markerPos: { x: W - 6, y: H - dzDepth - 6 },
        isWestFlank: false,
        isSouthHalf: false,
        excludePrefabId:
          symmetry === "quasi_symmetric" ? swPlaced.prefabId : undefined,
      });
      registerPlacedGroup(ctx, nePlaced.pieces);
    }

    const sePlaced = selectOuterObjectivePlacement(ctx, board, dzDepth, rng, {
      objId: "obj_2",
      ruinLabel: "Objective 2 Ruin (SE)",
      markerPos: { x: W - 6, y: dzDepth + 6 },
      isWestFlank: false,
      isSouthHalf: true,
      excludePrefabId: swPlaced.prefabId,
    });
    registerPlacedGroup(ctx, sePlaced.pieces);

    if (symmetry === "rotational_180") {
      const nwPieces = buildPrefabPieces(ctx, sePlaced.prefabId, {
        center: {
          x: roundCoord(W - sePlaced.center.x),
          y: roundCoord(H - sePlaced.center.y),
        },
        rotDeg: normalizeDegrees(sePlaced.rotDeg + 180),
        label: "Objective 4 Ruin (NW)",
        objectiveId: "obj_4",
        compoundIdOverride: "cmp_obj_4",
      });
      registerPlacedGroup(ctx, nwPieces);
    } else {
      const nwPlaced = selectOuterObjectivePlacement(ctx, board, dzDepth, rng, {
        objId: "obj_4",
        ruinLabel: "Objective 4 Ruin (NW)",
        markerPos: { x: 6, y: H - dzDepth - 6 },
        isWestFlank: true,
        isSouthHalf: false,
        excludePrefabId:
          symmetry === "quasi_symmetric" ? sePlaced.prefabId : undefined,
      });
      registerPlacedGroup(ctx, nwPlaced.pieces);
    }

    const fixedMarkers: Array<{ id: string; label: string; x: number; y: number }> = [
      { id: "obj_1", label: "Objective 1 (SW)", x: 6, y: dzDepth + 6 },
      { id: "obj_2", label: "Objective 2 (SE)", x: W - 6, y: dzDepth + 6 },
      { id: "obj_3", label: "Objective 3 (Center)", x: W * 0.5, y: H * 0.5 },
      { id: "obj_4", label: "Objective 4 (NW)", x: 6, y: H - dzDepth - 6 },
      { id: "obj_5", label: "Objective 5 (NE)", x: W - 6, y: H - dzDepth - 6 },
    ];
    for (const m of fixedMarkers) {
      const z = roundCoord(
        getTerrainFloorAtPoint({ x: m.x, y: m.y }, ctx.terrain, "impassable")
      );
      scenarioMarkers.push({
        id: m.id,
        label: m.label,
        kind: "objective",
        x: roundCoord(m.x),
        y: roundCoord(m.y),
        z,
        controlledBy: "neutral",
        carriedByUnitId: null,
      });
    }
  } else {
    // Non-scenario standalone map: varied ruins via central template + Poisson-sampled outer ruins
    const midPieces = buildPrefabPieces(ctx, centralTemplate.id, {
      center: { x: W * 0.5, y: H * 0.5 },
      rotDeg: centralRot,
    });
    registerPlacedGroup(ctx, midPieces);
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "ruin_chapel_apse",
        "ruin_corner_storefront",
        "ruin_shattered_bastion",
        "ruin_boiler_corridor",
        "ruin_flatiron_wedge",
        "ruin_l_corner",
        "ruin_sniper_tower",
        "bunker_armoured",
        "ruin_u_breached",
      ],
      targetPairsOrCount: symmetry === "asymmetric" ? 3 : 2,
      xMin: 6.0,
      xMax: W - 6.0,
      yMin: dzDepth + 3.5,
      yMax: H * 0.5 - 2.2,
      minPoissonDist: 8.2,
      rotChoicesDeg: [0, 90, 180, 270],
    });
  }

  // 2A. Archetype Primary Structural Skeleton FIRST (Trenches / Urban Ruins + Snapped Bridges / Varied Trenches, Emplacements & Landmarks)
  const pairTarget = symmetry === "asymmetric" ? 2 : 1;
  const compactUrbanRuinPool = [
    "ruin_chapel_apse",
    "ruin_corner_storefront",
    "ruin_shattered_bastion",
    "ruin_boiler_corridor",
    "ruin_flatiron_wedge",
    "ruin_sniper_tower",
    "bunker_armoured",
    "ruin_l_corner",
  ];
  const landmarkPool = [
    "landmark_wrecked_tank",
    "landmark_felled_statue",
    "desecrated_shrine",
  ];

  if (archetype === "trench_lines") {
    buildRoutedTrenchNetwork(ctx, board, dzDepth, symmetry, rng, topologyIdx);
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "emplacement_mortar_pit",
        "trench_zigzag_firebay",
        "trench_l_sap",
        "earthwork_artillery_berm",
      ],
      targetPairsOrCount: 1,
      xMin: 4.2,
      xMax: W - 4.2,
      yMin: 3.4,
      yMax: symmetry === "asymmetric" ? H - 3.4 : H * 0.5 - 0.8,
      minPoissonDist: 5.5,
      rotChoicesDeg: [-30, -15, 0, 15, 30],
    });
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: landmarkPool,
      targetPairsOrCount: symmetry === "asymmetric" ? 2 : 1,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: 3.2,
      yMax: symmetry === "asymmetric" ? H - 3.2 : H * 0.5 - 0.5,
      minPoissonDist: 3.8,
    });
  } else if (archetype === "decimated_ruins") {
    const urbanBounds =
      topologyIdx === 0
        ? { xMin: 8.0, xMax: W * 0.5 - 1.5, yMin: 3.65, yMax: dzDepth + 4.8 }
        : topologyIdx === 1
        ? { xMin: W * 0.5 - 5.5, xMax: W * 0.5 + 5.5, yMin: 3.65, yMax: dzDepth + 4.5 }
        : topologyIdx === 2
        ? { xMin: W * 0.5 + 1.5, xMax: W - 8.0, yMin: 3.65, yMax: dzDepth + 4.8 }
        : { xMin: 7.5, xMax: W - 7.5, yMin: 3.65, yMax: H * 0.5 - 1.8 };

    let urbanAdded = scatterViaPoissonFreeSpace(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      {
        prefabPool: compactUrbanRuinPool,
        targetPairsOrCount: 1,
        ...urbanBounds,
        minPoissonDist: 6.2,
        rotChoicesDeg: [0, 90, 180, 270],
      }
    );
    if (urbanAdded === 0) {
      urbanAdded = scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: compactUrbanRuinPool,
        targetPairsOrCount: 1,
        xMin: 4.0,
        xMax: W - 4.0,
        yMin: 3.65,
        yMax: symmetry === "asymmetric" ? H - 3.65 : H * 0.5 - 1.2,
        minPoissonDist: 5.5,
        rotChoicesDeg: [0, 90, 180, 270],
      });
    }
    if (urbanAdded === 0 && symmetry !== "rotational_180") {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, "asymmetric", rng, {
        prefabPool: compactUrbanRuinPool,
        targetPairsOrCount: 1,
        xMin: 4.0,
        xMax: W - 4.0,
        yMin: 3.65,
        yMax: H - 3.65,
        minPoissonDist: 5.5,
        rotChoicesDeg: [0, 90, 180, 270],
      });
    }

    // Snap +3.0" Ramshackle Bridges strictly from open +3.0" deck edge to open +3.0" deck edge!
    snapBridgesBetweenOpenElevatedDecks(ctx, board, symmetry, rng, 2);
  } else {
    // `no_mans_land` — Varied compact trenches, mortar pits, sloped artillery berms & plateaus (no giant 8"x7" DZ dugout monopoly!)
    const nmlTrenchPool =
      W >= 44
        ? [
            "trench_zigzag_firebay",
            "trench_l_sap",
            "emplacement_mortar_pit",
            "trench_dugout_corridor",
          ]
        : [
            "trench_zigzag_firebay",
            "trench_l_sap",
            "emplacement_mortar_pit",
          ];
    const primaryBand =
      topologyIdx === 0
        ? { xMin: W * 0.5 - 6.0, xMax: W * 0.5 + 6.0, yMin: 3.8, yMax: dzDepth + 5.8 }
        : topologyIdx === 1
        ? { xMin: 4.8, xMax: W - 4.8, yMin: 3.8, yMax: H * 0.5 - 1.4 }
        : topologyIdx === 2
        ? { xMin: W * 0.2, xMax: W * 0.8, yMin: 4.0, yMax: H * 0.5 - 1.2 }
        : { xMin: 4.8, xMax: W - 4.8, yMin: 3.8, yMax: dzDepth + 6.2 };

    let trenchPlaced = scatterViaPoissonFreeSpace(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      {
        prefabPool: nmlTrenchPool,
        targetPairsOrCount: pairTarget,
        ...primaryBand,
        minPoissonDist: 5.8,
        rotChoicesDeg: [-30, -15, 0, 15, 30],
      }
    );
    if (trenchPlaced < pairTarget) {
      trenchPlaced += scatterViaPoissonFreeSpace(
        ctx,
        board,
        dzDepth,
        symmetry,
        rng,
        {
          prefabPool: [
            "trench_zigzag_firebay",
            "trench_l_sap",
            "emplacement_mortar_pit",
          ],
          targetPairsOrCount: pairTarget - trenchPlaced,
          xMin: 4.4,
          xMax: W - 4.4,
          yMin: 3.6,
          yMax: symmetry === "asymmetric" ? H - 3.6 : H * 0.5 - 1.0,
          minPoissonDist: 5.2,
          rotChoicesDeg: [-15, 0, 15],
        }
      );
    }

    // Raised Ground / Earthwork Berm / Plateau pair
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "earthwork_artillery_berm",
        "rocky_plateau",
        "trench_revetment_block",
      ],
      targetPairsOrCount: pairTarget,
      xMin: 4.5,
      xMax: W - 4.5,
      yMin: 3.8,
      yMax: symmetry === "asymmetric" ? H - 3.8 : H * 0.5 - 1.0,
      minPoissonDist: 5.2,
      rotChoicesDeg: [-30, -15, 0, 15, 30],
    });

    if (trenchPlaced === 0) {
      buildRoutedTrenchNetwork(ctx, board, dzDepth, symmetry, rng, topologyIdx);
    }

    // Place varied Landmarks (>= 2 equiv: Wrecked Mk.IV Tank, Felled Statue, Desecrated Shrine)
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: landmarkPool,
      targetPairsOrCount: symmetry === "asymmetric" ? 2 : 1,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: 3.2,
      yMax: symmetry === "asymmetric" ? H - 3.2 : H * 0.5 - 0.5,
      minPoissonDist: 3.8,
    });
  }

  // 2B. Dynamic Sightline Closure & DZ Staging Protection BEFORE 0" ground scatter
  closeOpenSightCorridorsAndStagingGaps(
    ctx,
    board,
    dzDepth,
    symmetry,
    ruleset,
    rng
  );

  // 3. Poisson-Disc Free-Space Scatter (`15°` increments) — Difficult, No-Man's-Land Hazards & Varied Linear Cover
  const difficultPool = [
    "shell_crater",
    "rubble_field",
    "difficult_mud_shellscrape",
    "shallow_stream_ford",
  ];
  const linearCoverPool = [
    "cover_crescent_sandbags",
    "cover_supply_strongpoint",
    "cover_tank_traps",
    "sandbag_barricade",
    "ruined_stone_wall",
  ];
  const nmlHazardYMin = dzDepth + 2.6;
  const nmlHazardYMax =
    symmetry === "asymmetric" ? H - dzDepth - 2.6 : H * 0.5 - 0.2;

  if (archetype === "trench_lines" || archetype === "no_mans_land") {
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: difficultPool,
      targetPairsOrCount: pairTarget + 1,
      xMin: 3.2,
      xMax: W - 3.2,
      yMin: 2.8,
      yMax: symmetry === "asymmetric" ? H - 2.8 : H * 0.5 + 0.5,
      minPoissonDist: 3.4,
    });
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "barbed_wire_roll",
        "burning_hellfire_crater",
        "mustard_gas_bog",
      ],
      targetPairsOrCount: pairTarget + 1,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: nmlHazardYMin,
      yMax: Math.max(nmlHazardYMin + 0.5, nmlHazardYMax),
      minPoissonDist: 3.4,
    });
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: linearCoverPool,
      targetPairsOrCount: 1,
      xMin: 3.6,
      xMax: W - 3.6,
      yMin: 3.0,
      yMax: symmetry === "asymmetric" ? H - 3.0 : H * 0.5 - 0.5,
      minPoissonDist: 4.0,
    });
  } else {
    // `decimated_ruins` Difficult & Linear Cover scatter
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "rubble_field",
        "shell_crater",
        "difficult_mud_shellscrape",
      ],
      targetPairsOrCount: pairTarget + 1,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: 2.8,
      yMax: symmetry === "asymmetric" ? H - 2.8 : H * 0.5 + 0.5,
      minPoissonDist: 3.5,
    });
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: linearCoverPool,
      targetPairsOrCount: pairTarget + 1,
      xMin: 3.6,
      xMax: W - 3.6,
      yMin: 2.6,
      yMax: symmetry === "asymmetric" ? H - 2.6 : H * 0.5 - 0.5,
      minPoissonDist: 3.6,
    });
  }

  // 4. Deterministic Shuffled-Pocket Quota Top-Up Guard
  const topUpInFreeGridPocket = (
    prefabIds: readonly string[],
    neededGroups: number,
    yLow: number,
    yHigh: number,
    rots: readonly number[] = [0, 15, -15, 90, 45, -45]
  ): void => {
    if (neededGroups <= 0) return;
    const gridPts: Point2D[] = [];
    for (let gy = yLow; gy <= yHigh + 1e-3; gy += 1.35) {
      for (let gx = 2.85; gx <= W - 2.85 + 1e-3; gx += 1.75) {
        gridPts.push({ x: roundCoord(gx), y: roundCoord(gy) });
      }
    }
    if (yHigh >= H * 0.5 - 0.05) {
      for (const gx of [3.1, 4.08, W - 4.08, W - 3.1]) {
        gridPts.push({ x: roundCoord(gx), y: roundCoord(H * 0.5) });
      }
    }
    shuffleInPlace(gridPts, rng);
    let added = 0;
    for (const pt of gridPts) {
      if (added >= neededGroups) break;
      const pid = prefabIds[added % prefabIds.length];
      for (const rot of rots) {
        if (
          tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symmetry, rng, {
            southPrefabId: pid,
            center: pt,
            rotDeg: rot,
            buildingBufferInches:
              pid === "thick_smoke_bank" ? 0.35 : undefined,
            scatterBufferInches: 0.25,
          }) ||
          (symmetry === "quasi_symmetric" &&
            tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, "asymmetric", rng, {
              southPrefabId: pid,
              center: pt,
              rotDeg: rot,
              buildingBufferInches:
                pid === "thick_smoke_bank" ? 0.35 : undefined,
              scatterBufferInches: 0.25,
            }))
        ) {
          added += 1;
          break;
        }
      }
    }
  };

  let quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
  const yTopSearchMax = symmetry === "asymmetric" ? H - 2.6 : H * 0.5 - 0.4;

  if (archetype === "no_mans_land" || archetype === "trench_lines") {
    if (archetype === "no_mans_land" && quotasNow.trenchesEquiv < 2) {
      topUpInFreeGridPocket(
        ["emplacement_mortar_pit", "trench_zigzag_firebay", "trench_l_sap"],
        symmetry === "asymmetric" ? 2 - quotasNow.trenchesEquiv : 1,
        3.2,
        yTopSearchMax,
        [-15, 0, 15]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (archetype === "no_mans_land" && quotasNow.raisedGroundEquiv < 2) {
      topUpInFreeGridPocket(
        ["earthwork_artillery_berm", "trench_revetment_block", "rocky_plateau"],
        symmetry === "asymmetric" ? 2 - quotasNow.raisedGroundEquiv : 1,
        3.4,
        yTopSearchMax,
        [-15, 0, 15]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.landmarksEquiv < 2) {
      topUpInFreeGridPocket(
        ["desecrated_shrine", "landmark_wrecked_tank", "landmark_felled_statue"],
        symmetry === "asymmetric" ? 2 - quotasNow.landmarksEquiv : 1,
        2.9,
        yTopSearchMax,
        [0, 15, -15]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.dangerousEquiv < 2) {
      topUpInFreeGridPocket(
        ["barbed_wire_roll", "burning_hellfire_crater", "mustard_gas_bog"],
        symmetry === "asymmetric" ? 2 - quotasNow.dangerousEquiv : 1,
        dzDepth + 2.4,
        symmetry === "asymmetric" ? H - dzDepth - 2.4 : H * 0.5 - 0.4
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.difficultEquiv < 2) {
      topUpInFreeGridPocket(
        [
          "difficult_mud_shellscrape",
          "shell_crater",
          "rubble_field",
          "shallow_stream_ford",
        ],
        symmetry === "asymmetric" ? 2 - quotasNow.difficultEquiv : 1,
        2.5,
        yTopSearchMax
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.smokeEquiv < 2) {
      topUpInFreeGridPocket(
        ["thick_smoke_bank"],
        symmetry === "asymmetric" ? 2 - quotasNow.smokeEquiv : 1,
        dzDepth + 3.55,
        symmetry === "asymmetric" ? H - dzDepth - 3.55 : H * 0.5 - 0.6,
        [-30, -15, 15, 35, 0]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
  }

  if (archetype === "trench_lines" && quotasNow.trenchesEquiv < 4) {
    topUpInFreeGridPocket(
      ["trench_zigzag_firebay", "trench_l_sap", "emplacement_mortar_pit"],
      symmetry === "asymmetric" ? 2 : 1,
      3.5,
      yTopSearchMax,
      [-15, 0, 15]
    );
    quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
  }

  if (archetype === "decimated_ruins") {
    if (quotasNow.ruinedBuildingsCount < 6) {
      topUpInFreeGridPocket(
        [
          "ruin_shattered_bastion",
          "ruin_corner_storefront",
          "ruin_chapel_apse",
          "ruin_flatiron_wedge",
          "ruin_sniper_tower",
          "bunker_armoured",
        ],
        1,
        3.65,
        H * 0.5 - 1.2,
        [0, 90, 180, 270]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.bridgesCount < 2) {
      snapBridgesBetweenOpenElevatedDecks(
        ctx,
        board,
        symmetry,
        rng,
        2 - quotasNow.bridgesCount
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.bridgesCount < 2) {
      topUpInFreeGridPocket(
        [
          "ruin_corner_storefront",
          "ruin_chapel_apse",
          "ruin_sniper_tower",
          "bunker_armoured",
        ],
        1,
        3.65,
        H * 0.5 - 1.2,
        [0, 90, 180, 270]
      );
      snapBridgesBetweenOpenElevatedDecks(
        ctx,
        board,
        symmetry,
        rng,
        2 - quotasNow.bridgesCount
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.difficultEquiv < 2) {
      topUpInFreeGridPocket(
        ["shell_crater", "rubble_field", "difficult_mud_shellscrape"],
        symmetry === "asymmetric" ? 2 - quotasNow.difficultEquiv : 1,
        2.6,
        yTopSearchMax
      );
    }
    if (quotasNow.linearCoverEquiv < 2) {
      topUpInFreeGridPocket(
        [
          "cover_crescent_sandbags",
          "cover_supply_strongpoint",
          "sandbag_barricade",
          "ruined_stone_wall",
        ],
        symmetry === "asymmetric" ? 2 - quotasNow.linearCoverEquiv : 1,
        2.6,
        yTopSearchMax,
        [-15, 0, 15, 90]
      );
    }
  }

  return {
    deploymentZones,
    terrain: ctx.terrain,
    scenarioMarkers,
  };
}

/* ============================================================================
 * Main Entrypoint: Engine-Verified v1.1 Battlefield Generator
 * ========================================================================== */

export function generateVerifiedBattlefield(
  opts: GenerateBattlefieldOptions
): GeneratedBattlefieldResult {
  const startPerf = performance.now();
  const board: BoardConfig = opts.board
    ? { width: opts.board.width, height: opts.board.height }
    : { width: 36, height: 36 };
  const archetype: BattlefieldArchetypeId = opts.archetype ?? "no_mans_land";
  const symmetry = normalizeSymmetryMode(opts.symmetry);
  const baseSeed = hashSeedInput(opts.seed ?? 101);
  const anchorObjectives = opts.anchorClaimNoMansLandObjectives ?? true;
  const expectedObjectives = anchorObjectives ? 5 : 0;

  const maxAttempts = 10;
  let bestResult: {
    subSeed: number;
    deploymentZones: DeploymentZone[];
    terrain: TerrainPiece[];
    scenarioMarkers: ScenarioMarker[];
    audit: BattlefieldAuditReport;
  } | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const subSeed =
      attempt === 1
        ? baseSeed
        : (baseSeed + Math.imul(attempt - 1, 0x9e3779b9)) >>> 0;

    const built = buildSingleCandidateBattlefield(
      board,
      archetype,
      symmetry,
      subSeed,
      anchorObjectives,
      opts.ruleset
    );
    const audit = auditBattlefieldGoldenRules({
      board,
      archetype,
      terrain: built.terrain,
      deploymentZones: built.deploymentZones,
      ruleset: opts.ruleset,
      expectedObjectives,
      attemptsUsed: attempt,
    });
    audit.elapsedMs = Number((performance.now() - startPerf).toFixed(2));

    if (audit.passed) {
      return {
        seed: baseSeed,
        effectiveSubSeed: subSeed,
        board,
        archetype,
        symmetry,
        deploymentZones: built.deploymentZones,
        terrain: built.terrain,
        scenarioMarkers: built.scenarioMarkers,
        audit,
      };
    }

    if (
      !bestResult ||
      audit.failures.length < bestResult.audit.failures.length
    ) {
      bestResult = {
        subSeed,
        ...built,
        audit,
      };
    }
  }

  const fallback = bestResult!;
  fallback.audit.elapsedMs = Number((performance.now() - startPerf).toFixed(2));
  return {
    seed: baseSeed,
    effectiveSubSeed: fallback.subSeed,
    board,
    archetype,
    symmetry,
    deploymentZones: fallback.deploymentZones,
    terrain: fallback.terrain,
    scenarioMarkers: fallback.scenarioMarkers,
    audit: fallback.audit,
  };
}
