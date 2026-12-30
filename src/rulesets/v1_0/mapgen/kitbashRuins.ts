import {
  distance2D,
  distanceToPolygonEdges,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../../../engine/geometry";
import type {
  BattlefieldArchetypeId,
  Point2D,
  TerrainPrefabDef,
  TerrainPrefabPartDef,
} from "../../../engine/types";
import {
  arePolygonsTouchingOrAdjacent,
} from "../../../engine/canvas";
import {
  type BBox2D,
  computePointsBBox,
  isRuinPolygonAntiWedgeValid,
  isSimpleNonSelfIntersectingPolygon,
  polygonSignedArea,
  polygonsInteriorOverlap,
} from "./organicVariation";

function rectPts(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Point2D[] {
  return [
    { x: roundCoord(minX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(maxY) },
    { x: roundCoord(minX), y: roundCoord(maxY) },
  ];
}

function mirror180Pts(pts: readonly Point2D[]): Point2D[] {
  return pts.map((p) => ({
    x: roundCoord(-p.x),
    y: roundCoord(-p.y),
  }));
}

function clonePart(part: TerrainPrefabPartDef): TerrainPrefabPartDef {
  return {
    ...part,
    tags: [...part.tags],
    localPoints: part.localPoints.map((p) => ({ x: p.x, y: p.y })),
  };
}

/* ============================================================================
 * Track B.1 — Procedural Multi-Wing Ruin Kitbasher (Airtight 0.00" Joints)
 * ========================================================================== */

export type KitbashWingStyle =
  | "l_wing"
  | "corner_buttress"
  | "chapel_apse"
  | "side_annex"
  | "cruciform_180";

export interface KitbashRuinSpec {
  wingStyle: KitbashWingStyle;
  includeBelfry: boolean;
  variantIdx?: number;
}

/**
 * Composes a multi-wing compound ruined building from modular wings (main hall + L-wing,
 * corner buttress, chapel apse, side annex, or 180°-symmetric cruciform transept) with
 * airtight 0.00" wall/aperture/ladder joints and an optional +6.0" corner sniper belfry.
 */
export function buildKitbashedMultiWingRuinPrefab(
  spec: KitbashRuinSpec
): TerrainPrefabDef {
  const v = (spec.variantIdx ?? 0) % 4;
  const belfrySuffix = spec.includeBelfry ? "_belfry" : "";
  const id = `kitbash_ruin_${spec.wingStyle}${belfrySuffix}_v${v}`;

  if (spec.wingStyle === "l_wing") {
    const parts: TerrainPrefabPartDef[] = [
      {
        partKey: "l_footprint",
        label: 'L-Wing Priory Courtyard (0")',
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover", "kitbashed_ruin"],
        localPoints: [
          { x: -3.2, y: -2.5 },
          { x: 2.8, y: -2.5 },
          { x: 2.8, y: 0.7 },
          { x: 0.2, y: 0.7 },
          { x: 0.2, y: 2.7 },
          { x: -3.2, y: 2.7 },
        ],
      },
      {
        partKey: "courtyard_rubble",
        label: "Shattered Cloister Masonry",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover"],
        localPoints: rectPts(0.55, -1.75, 1.85, -0.55),
      },
      {
        partKey: "south_hall_deck",
        label: 'Main Hall Gallery (+3.0")',
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.75,
        tags: ["elevated", "climbable", "cover"],
        localPoints: rectPts(-2.75, -2.05, 2.75, 0.25),
      },
      {
        partKey: "north_wing_deck",
        label: 'North L-Wing Gallery (+3.0")',
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.75,
        tags: ["elevated", "climbable", "cover"],
        localPoints: rectPts(-2.75, 0.25, -0.25, 2.25),
      },
      {
        partKey: "sw_corner_wall",
        label: 'SW Hall Wall (5.8" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.8,
        blockingZ: 5.8,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-3.2, -2.5, -2.75, 0.35),
      },
      {
        partKey: "west_wing_door",
        label: 'West Priory Door (DOOR @0")',
        presetId: "landmark",
        partRole: "doorway",
        floorZ: 3.0,
        blockingZ: 5.2,
        undersideZ: 2.5,
        tags: [
          "impassable",
          "blocking",
          "cover",
          "wall",
          "aperture_door_ground",
        ],
        localPoints: rectPts(-3.2, 0.35, -2.75, 1.55),
      },
      {
        partKey: "nw_wing_pillar",
        label: 'NW Wing Pillar (5.8" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.8,
        blockingZ: 5.8,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-3.2, 1.55, -2.75, 2.7),
      },
      {
        partKey: "north_wing_window",
        label: 'North Wing Upper Window (WIN @+3")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 4.0,
        tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(-2.75, 2.25, -0.25, 2.7),
      },
      {
        partKey: "ne_wing_buttress",
        label: 'NE L-Wing Buttress (5.6" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.6,
        blockingZ: 5.6,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-0.25, 0.7, 0.2, 2.7),
      },
      {
        partKey: "south_window_ground",
        label: 'South Nave Window Sill (WIN @0")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(-2.75, -2.5, -0.55, -2.05),
      },
      {
        partKey: "south_hall_wall",
        label: 'South Hall Curtain (5.6" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.6,
        blockingZ: 5.6,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-0.55, -2.5, 2.35, -2.05),
      },
      {
        partKey: "east_hall_breach",
        label: 'East Nave Portal (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(2.35, -2.5, 2.8, 0.7),
      },
      {
        partKey: "inner_elbow_breach",
        label: 'Inner Courtyard Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(0.2, 0.25, 2.35, 0.7),
      },
      {
        partKey: "courtyard_ladder",
        label: 'Gallery Assault Ladder (0"→+3" Open)',
        presetId: "ruin",
        partRole: "ladder",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["ladder", "climb_device", "cover"],
        localPoints: rectPts(0.45, 0.2, 1.55, 0.75),
      },
    ];

    if (spec.includeBelfry) {
      parts.push(
        {
          partKey: "belfry_deck",
          label: 'SW Corner Sniper Belfry (+6.0")',
          presetId: "ruin",
          partRole: "floor",
          floorZ: 6.0,
          blockingZ: 6.0,
          undersideZ: 5.75,
          tags: ["elevated", "climbable", "cover", "belfry"],
          localPoints: rectPts(-2.75, -2.05, -0.95, -0.3),
        },
        {
          partKey: "belfry_corner_pillar",
          label: 'Belfry Spire Pier (8.4" Solid)',
          presetId: "landmark",
          partRole: "wall",
          floorZ: 8.4,
          blockingZ: 8.4,
          undersideZ: 5.8,
          tags: ["impassable", "blocking", "cover", "wall"],
          localPoints: rectPts(-3.2, -2.5, -2.75, -1.65),
        },
        {
          partKey: "belfry_parapet",
          label: 'Belfry Sniper Slit (WIN @+6")',
          presetId: "low_wall",
          partRole: "window",
          floorZ: 6.0,
          blockingZ: 7.0,
          undersideZ: 5.75,
          tags: ["elevated", "cover", "blocking", "non_standable"],
          localPoints: rectPts(-2.75, -2.5, -0.95, -2.05),
        },
        {
          partKey: "belfry_upper_ladder",
          label: 'Belfry Rung Ladder (+3"→+6" Open)',
          presetId: "ruin",
          partRole: "ladder",
          floorZ: 3.0,
          blockingZ: 3.5,
          tags: ["ladder", "climb_device", "elevated"],
          localPoints: rectPts(-2.25, -0.3, -1.25, 0.35),
        }
      );
    }

    return {
      id,
      label: spec.includeBelfry
        ? 'Kitbashed L-Wing Priory (+3" Gallery & +6" Sniper Belfry)'
        : 'Kitbashed L-Wing Priory (+3" L-Gallery & Courtyard)',
      shortLabel: spec.includeBelfry ? "L-Wing Belfry Ruin" : "L-Wing Priory Ruin",
      category: "ruined_buildings",
      categoryLabel: "Ruined Buildings",
      summary:
        "Modular multi-wing L-priory ruin with airtight wall/aperture seams and wide courtyard breaches.",
      isCompound: true,
      parts,
    };
  }

  if (spec.wingStyle === "corner_buttress") {
    const parts: TerrainPrefabPartDef[] = [
      {
        partKey: "bastion_footprint",
        label: 'Bastioned Hall Footprint (0")',
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover", "kitbashed_ruin"],
        localPoints: [
          { x: -2.9, y: -2.4 },
          { x: 2.7, y: -2.4 },
          { x: 2.7, y: 2.1 },
          { x: -1.0, y: 2.1 },
          { x: -1.0, y: 2.85 },
          { x: -3.45, y: 2.85 },
          { x: -3.45, y: 0.4 },
          { x: -2.9, y: 0.4 },
        ],
      },
      {
        partKey: "hall_rubble",
        label: "Collapsed Vault Rubble",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover"],
        localPoints: rectPts(-0.65, -1.15, 0.95, 0.25),
      },
      {
        partKey: "buttress_deck",
        label: 'Bastion & North Gallery (+3.0")',
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.75,
        tags: ["elevated", "climbable", "cover"],
        localPoints: [
          { x: -2.9, y: 0.4 },
          { x: 2.65, y: 0.4 },
          { x: 2.65, y: 1.65 },
          { x: -1.0, y: 1.65 },
          { x: -1.0, y: 2.1 },
          { x: -2.9, y: 2.1 },
        ],
      },
      {
        partKey: "nw_buttress_west",
        label: 'NW Bastion Buttress (6.0" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 6.0,
        blockingZ: 6.0,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-3.45, 0.4, -2.9, 2.85),
      },
      {
        partKey: "nw_buttress_north",
        label: 'Bastion Embrasure (WIN @+3")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 4.0,
        tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(-2.9, 2.1, -1.0, 2.85),
      },
      {
        partKey: "north_hall_wall",
        label: 'North Hall Curtain (5.6" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.6,
        blockingZ: 5.6,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-1.0, 1.65, 2.25, 2.1),
      },
      {
        partKey: "west_mid_baffle",
        label: 'West Hall Curtain (5.5" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.5,
        blockingZ: 5.5,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-2.9, -0.45, -2.45, 0.4),
      },
      {
        partKey: "west_door",
        label: 'West Postern Door (DOOR @0")',
        presetId: "landmark",
        partRole: "doorway",
        floorZ: 3.0,
        blockingZ: 5.0,
        undersideZ: 2.5,
        tags: [
          "impassable",
          "blocking",
          "cover",
          "wall",
          "aperture_door_ground",
        ],
        localPoints: rectPts(-2.9, -1.65, -2.45, -0.45),
      },
      {
        partKey: "sw_corner_pier",
        label: 'SW Corner Pier (5.5" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.5,
        blockingZ: 5.5,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-2.9, -2.4, -2.45, -1.65),
      },
      {
        partKey: "south_breach",
        label: 'South Courtyard Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(-2.45, -2.4, 0.85, -1.95),
      },
      {
        partKey: "se_window",
        label: 'SE Ground Window (WIN @0")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(0.85, -2.4, 2.25, -1.95),
      },
      {
        partKey: "east_breach",
        label: 'East Arch Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(2.25, -1.95, 2.7, 1.65),
      },
      {
        partKey: "bastion_ladder",
        label: 'Bastion Steps Ladder (0"→+3" Open)',
        presetId: "ruin",
        partRole: "ladder",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["ladder", "climb_device", "cover"],
        localPoints: rectPts(0.35, -0.2, 1.55, 0.45),
      },
    ];

    if (spec.includeBelfry) {
      parts.push(
        {
          partKey: "belfry_deck",
          label: 'NW Buttress Watchtower (+6.0")',
          presetId: "ruin",
          partRole: "floor",
          floorZ: 6.0,
          blockingZ: 6.0,
          undersideZ: 5.75,
          tags: ["elevated", "climbable", "cover", "belfry"],
          localPoints: rectPts(-2.9, 0.65, -1.2, 2.1),
        },
        {
          partKey: "belfry_pillar",
          label: 'Watchtower Corner Pier (8.5" Solid)',
          presetId: "landmark",
          partRole: "wall",
          floorZ: 8.5,
          blockingZ: 8.5,
          undersideZ: 6.0,
          tags: ["impassable", "blocking", "cover", "wall"],
          localPoints: rectPts(-3.45, 2.05, -2.9, 2.85),
        },
        {
          partKey: "belfry_parapet",
          label: 'Watchtower Parapet (WIN @+6")',
          presetId: "low_wall",
          partRole: "window",
          floorZ: 6.0,
          blockingZ: 7.0,
          undersideZ: 5.75,
          tags: ["elevated", "cover", "blocking", "non_standable"],
          localPoints: rectPts(-2.9, 2.1, -1.2, 2.85),
        },
        {
          partKey: "belfry_ladder",
          label: 'Watchtower Upper Ladder (+3"→+6" Open)',
          presetId: "ruin",
          partRole: "ladder",
          floorZ: 3.0,
          blockingZ: 3.5,
          tags: ["ladder", "climb_device", "elevated"],
          localPoints: rectPts(-1.2, 0.7, -0.45, 1.55),
        }
      );
    }

    return {
      id,
      label: spec.includeBelfry
        ? 'Kitbashed Buttress Bastion (+3" Gallery & +6" Watchtower)'
        : 'Kitbashed Buttress Bastion (+3" Corner Bastion)',
      shortLabel: spec.includeBelfry
        ? "Buttress Watchtower Ruin"
        : "Buttress Bastion Ruin",
      category: "ruined_buildings",
      categoryLabel: "Ruined Buildings",
      summary:
        "Stepped corner-buttress fortified ruin with projecting bastion wing and wide breach portals.",
      isCompound: true,
      parts,
    };
  }

  if (spec.wingStyle === "chapel_apse") {
    const parts: TerrainPrefabPartDef[] = [
      {
        partKey: "chapel_footprint",
        label: 'Chapel Nave, Vestry & Apse (0")',
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover", "kitbashed_ruin"],
        localPoints: [
          { x: -3.05, y: -2.35 },
          { x: 1.25, y: -2.35 },
          { x: 2.95, y: -1.05 },
          { x: 2.95, y: 1.05 },
          { x: 1.25, y: 2.15 },
          { x: 0.45, y: 2.15 },
          { x: 0.45, y: 2.95 },
          { x: -2.35, y: 2.95 },
          { x: -2.35, y: 2.15 },
          { x: -3.05, y: 2.15 },
        ],
      },
      {
        partKey: "nave_debris",
        label: "Shattered Pew & Altar Rubble",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover"],
        localPoints: rectPts(-1.85, -0.95, -0.45, 0.35),
      },
      {
        partKey: "apse_choir_deck",
        label: 'Chancel & Apse Loft (+3.0")',
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.7,
        tags: ["elevated", "climbable", "cover"],
        localPoints: [
          { x: 0.05, y: -1.9 },
          { x: 1.15, y: -1.9 },
          { x: 2.5, y: -0.88 },
          { x: 2.5, y: 0.88 },
          { x: 1.15, y: 1.75 },
          { x: 0.05, y: 1.75 },
        ],
      },
      {
        partKey: "apse_se_buttress",
        label: 'SE Apse Buttress (5.6" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.6,
        blockingZ: 5.6,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: [
          { x: 1.25, y: -2.35 },
          { x: 2.95, y: -0.88 },
          { x: 2.5, y: -0.88 },
          { x: 1.15, y: -1.9 },
        ],
      },
      {
        partKey: "apse_ne_buttress",
        label: 'NE Apse Buttress (5.6" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.6,
        blockingZ: 5.6,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: [
          { x: 1.15, y: 1.75 },
          { x: 2.5, y: 0.88 },
          { x: 2.95, y: 0.88 },
          { x: 1.25, y: 2.15 },
        ],
      },
      {
        partKey: "apse_east_lancet",
        label: 'East Lancet Rose Window (WIN @+3")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 4.0,
        tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(2.5, -0.88, 2.95, 0.88),
      },
      {
        partKey: "vestry_north_wall",
        label: 'North Vestry Wall (5.4" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.4,
        blockingZ: 5.4,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-2.35, 2.5, 0.45, 2.95),
      },
      {
        partKey: "vestry_west_door",
        label: 'Vestry Sacristy Door (DOOR @0")',
        presetId: "landmark",
        partRole: "doorway",
        floorZ: 3.0,
        blockingZ: 4.8,
        undersideZ: 2.5,
        tags: [
          "impassable",
          "blocking",
          "cover",
          "wall",
          "aperture_door_ground",
        ],
        localPoints: rectPts(-2.35, 1.35, -1.9, 2.5),
      },
      {
        partKey: "west_nave_breach",
        label: 'West Narthex Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(-3.05, -1.45, -2.6, 1.35),
      },
      {
        partKey: "sw_nave_wall",
        label: 'SW Nave Pillar (5.5" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.5,
        blockingZ: 5.5,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-3.05, -2.35, -1.55, -1.9),
      },
      {
        partKey: "south_transept_breach",
        label: 'South Nave Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(-1.55, -2.35, 1.25, -1.9),
      },
      {
        partKey: "choir_ladder",
        label: 'Chancel Steps Ladder (0"→+3" Open)',
        presetId: "ruin",
        partRole: "ladder",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["ladder", "climb_device", "cover"],
        localPoints: rectPts(-0.55, 0.35, 0.05, 1.45),
      },
    ];

    if (spec.includeBelfry) {
      parts.push(
        {
          partKey: "belfry_deck",
          label: 'Chapel Bell Loft (+6.0")',
          presetId: "ruin",
          partRole: "floor",
          floorZ: 6.0,
          blockingZ: 6.0,
          undersideZ: 5.75,
          tags: ["elevated", "climbable", "cover", "belfry"],
          localPoints: [
            { x: 0.05, y: -1.9 },
            { x: 1.15, y: -1.9 },
            { x: 1.825, y: -1.39 },
            { x: 1.825, y: -0.3 },
            { x: 0.05, y: -0.3 },
          ],
        },
        {
          partKey: "belfry_pillar",
          label: 'SE Bell-Tower Pier (8.4" Solid)',
          presetId: "landmark",
          partRole: "wall",
          floorZ: 8.4,
          blockingZ: 8.4,
          undersideZ: 5.6,
          tags: ["impassable", "blocking", "cover", "wall"],
          localPoints: [
            { x: 1.25, y: -2.35 },
            { x: 2.1, y: -1.615 },
            { x: 1.825, y: -1.39 },
            { x: 1.15, y: -1.9 },
          ],
        },
        {
          partKey: "belfry_window",
          label: 'Belfry Bell-Arch (WIN @+6")',
          presetId: "low_wall",
          partRole: "window",
          floorZ: 6.0,
          blockingZ: 7.0,
          undersideZ: 5.75,
          tags: ["elevated", "cover", "blocking", "non_standable"],
          localPoints: [
            { x: 0.05, y: -2.35 },
            { x: 1.25, y: -2.35 },
            { x: 1.15, y: -1.9 },
            { x: 0.05, y: -1.9 },
          ],
        },
        {
          partKey: "belfry_upper_ladder",
          label: 'Bell-Tower Ladder (+3"→+6" Open)',
          presetId: "ruin",
          partRole: "ladder",
          floorZ: 3.0,
          blockingZ: 3.5,
          tags: ["ladder", "climb_device", "elevated"],
          localPoints: rectPts(0.35, -0.3, 1.25, 0.35),
        }
      );
    }

    return {
      id,
      label: spec.includeBelfry
        ? 'Kitbashed Vestry Chapel (+3" Choir & +6" Bell Loft)'
        : 'Kitbashed Vestry Chapel (Nave + Vestry + Apse)',
      shortLabel: spec.includeBelfry ? "Chapel Bell-Tower Ruin" : "Vestry Chapel Ruin",
      category: "ruined_buildings",
      categoryLabel: "Ruined Buildings",
      summary:
        "Multi-wing chapel apse with North sacristy vestry wing, +3\" choir loft, and wide breaches.",
      isCompound: true,
      parts,
    };
  }

  if (spec.wingStyle === "side_annex") {
    const parts: TerrainPrefabPartDef[] = [
      {
        partKey: "annex_footprint",
        label: 'Munitions Hall & Side Annex (0")',
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover", "kitbashed_ruin"],
        localPoints: [
          { x: -2.4, y: -2.6 },
          { x: 2.75, y: -2.6 },
          { x: 2.75, y: 2.5 },
          { x: -2.4, y: 2.5 },
          { x: -2.4, y: 1.55 },
          { x: -3.55, y: 1.55 },
          { x: -3.55, y: -1.45 },
          { x: -2.4, y: -1.45 },
        ],
      },
      {
        partKey: "annex_slag",
        label: "Collapsed Boiler Rubble",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover"],
        localPoints: rectPts(-1.55, -0.8, 0.05, 0.7),
      },
      {
        partKey: "east_gantry_deck",
        label: 'East Gantry Mezzanine (+3.0")',
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.75,
        tags: ["elevated", "climbable", "cover"],
        localPoints: rectPts(-0.45, -2.55, 2.3, 2.05),
      },
      {
        partKey: "annex_west_window",
        label: 'West Annex Workshop Sill (WIN @0")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(-3.55, -0.95, -3.1, 1.05),
      },
      {
        partKey: "annex_nw_wall",
        label: 'Annex NW Wall (5.2" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.2,
        blockingZ: 5.2,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-3.55, 1.05, -2.4, 1.55),
      },
      {
        partKey: "annex_sw_wall",
        label: 'Annex SW Wall (5.2" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.2,
        blockingZ: 5.2,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(-3.55, -1.45, -2.4, -0.95),
      },
      {
        partKey: "ne_hall_wall",
        label: 'NE Gantry Wall (5.8" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.8,
        blockingZ: 5.8,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(2.3, -0.45, 2.75, 2.5),
      },
      {
        partKey: "east_door",
        label: 'East Loading Door (DOOR @0")',
        presetId: "landmark",
        partRole: "doorway",
        floorZ: 3.0,
        blockingZ: 5.2,
        undersideZ: 2.5,
        tags: [
          "impassable",
          "blocking",
          "cover",
          "wall",
          "aperture_door_ground",
        ],
        localPoints: rectPts(2.3, -1.65, 2.75, -0.45),
      },
      {
        partKey: "se_hall_wall",
        label: 'SE Gantry Wall (5.8" Solid)',
        presetId: "landmark",
        partRole: "wall",
        floorZ: 5.8,
        blockingZ: 5.8,
        tags: ["impassable", "blocking", "cover", "wall"],
        localPoints: rectPts(2.3, -2.6, 2.75, -1.65),
      },
      {
        partKey: "north_window",
        label: 'North Hall Clerestory (WIN @+3")',
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 4.0,
        tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
        localPoints: rectPts(-0.45, 2.05, 2.3, 2.5),
      },
      {
        partKey: "north_breach",
        label: 'North Yard Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(-2.4, 2.05, -0.45, 2.5),
      },
      {
        partKey: "south_breach",
        label: 'South Yard Breach (BREACH 0"&+3")',
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        localPoints: rectPts(-2.4, -2.6, 0.55, -2.15),
      },
      {
        partKey: "gantry_ladder",
        label: 'Gantry Assault Ladder (0"→+3" Open)',
        presetId: "ruin",
        partRole: "ladder",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["ladder", "climb_device", "cover"],
        localPoints: rectPts(-1.05, -1.85, -0.45, -0.75),
      },
    ];

    if (spec.includeBelfry) {
      parts.push(
        {
          partKey: "belfry_deck",
          label: 'NE Gantry Cupola (+6.0")',
          presetId: "ruin",
          partRole: "floor",
          floorZ: 6.0,
          blockingZ: 6.0,
          undersideZ: 5.75,
          tags: ["elevated", "climbable", "cover", "belfry"],
          localPoints: rectPts(0.55, 0.35, 2.3, 2.05),
        },
        {
          partKey: "belfry_pillar",
          label: 'NE Cupola Pier (8.4" Solid)',
          presetId: "landmark",
          partRole: "wall",
          floorZ: 8.4,
          blockingZ: 8.4,
          undersideZ: 5.8,
          tags: ["impassable", "blocking", "cover", "wall"],
          localPoints: rectPts(2.3, 1.7, 2.75, 2.5),
        },
        {
          partKey: "belfry_window",
          label: 'Cupola Sniper Sill (WIN @+6")',
          presetId: "low_wall",
          partRole: "window",
          floorZ: 6.0,
          blockingZ: 7.0,
          undersideZ: 5.75,
          tags: ["elevated", "cover", "blocking", "non_standable"],
          localPoints: rectPts(0.55, 2.05, 2.3, 2.5),
        },
        {
          partKey: "belfry_upper_ladder",
          label: 'Cupola Upper Ladder (+3"→+6" Open)',
          presetId: "ruin",
          partRole: "ladder",
          floorZ: 3.0,
          blockingZ: 3.5,
          tags: ["ladder", "climb_device", "elevated"],
          localPoints: rectPts(0.85, -0.45, 1.75, 0.35),
        }
      );
    }

    return {
      id,
      label: spec.includeBelfry
        ? 'Kitbashed Annex Foundry (+3" Gantry & +6" Cupola)'
        : 'Kitbashed Annex Foundry (Main Hall + Side Workshop)',
      shortLabel: spec.includeBelfry ? "Annex Cupola Ruin" : "Annex Foundry Ruin",
      category: "ruined_buildings",
      categoryLabel: "Ruined Buildings",
      summary:
        "Multi-wing industrial hall with offset West workshop annex, +3\" East gantry, and wide N/S breaches.",
      isCompound: true,
      parts,
    };
  }

  // `cruciform_180`: 180°-point-symmetric multi-wing Cruciform Transept Keep (12-vertex footprint)
  // Staggered breaches guarantee 0° and 90° centerline LoS rays hit solid 5.8" walls while leaving 2.6"+ 60mm portals.
  const swDeck = rectPts(-3.65, -2.5, -1.45, -0.45);
  const swTranseptWall = rectPts(-2.85, -3.6, 0.25, -2.95);
  const swCornerWall = rectPts(-4.1, -2.95, -3.65, 0.25);
  const seBreach = rectPts(0.25, -3.6, 2.85, -3.15);
  const westBreach = rectPts(-4.1, 0.25, -3.65, 2.95);
  const swWindow = rectPts(-3.65, -2.95, -2.85, -2.5);
  const seLadder = rectPts(-1.45, -2.15, -0.75, -0.95);

  const parts180: TerrainPrefabPartDef[] = [
    {
      partKey: "cruciform_footprint",
      label: 'Cruciform Transept Footprint (0")',
      presetId: "ruin",
      partRole: "footprint",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover", "kitbashed_ruin"],
      localPoints: [
        { x: -2.85, y: -3.6 },
        { x: 2.85, y: -3.6 },
        { x: 2.85, y: -2.95 },
        { x: 4.1, y: -2.95 },
        { x: 4.1, y: 2.95 },
        { x: 2.85, y: 2.95 },
        { x: 2.85, y: 3.6 },
        { x: -2.85, y: 3.6 },
        { x: -2.85, y: 2.95 },
        { x: -4.1, y: 2.95 },
        { x: -4.1, y: -2.95 },
        { x: -2.85, y: -2.95 },
      ],
    },
    {
      partKey: "crossing_rubble",
      label: "Shattered Crossing Dome Rubble",
      presetId: "difficult",
      partRole: "difficult",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["difficult", "cover"],
      localPoints: rectPts(-0.95, -0.95, 0.95, 0.95),
    },
    {
      partKey: "sw_transept_deck",
      label: 'SW Transept Gallery (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: swDeck,
    },
    {
      partKey: "ne_transept_deck",
      label: 'NE Transept Gallery (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "climbable", "cover"],
      localPoints: mirror180Pts(swDeck),
    },
    {
      partKey: "sw_transept_wall",
      label: 'South Transept Wall (5.8" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.8,
      blockingZ: 5.8,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: swTranseptWall,
    },
    {
      partKey: "ne_transept_wall",
      label: 'North Transept Wall (5.8" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.8,
      blockingZ: 5.8,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: mirror180Pts(swTranseptWall),
    },
    {
      partKey: "sw_wing_wall",
      label: 'SW Wing Buttress (5.8" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.8,
      blockingZ: 5.8,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: swCornerWall,
    },
    {
      partKey: "ne_wing_wall",
      label: 'NE Wing Buttress (5.8" Solid)',
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.8,
      blockingZ: 5.8,
      tags: ["impassable", "blocking", "cover", "wall"],
      localPoints: mirror180Pts(swCornerWall),
    },
    {
      partKey: "south_transept_breach",
      label: 'South Transept Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: seBreach,
    },
    {
      partKey: "north_transept_breach",
      label: 'North Transept Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: mirror180Pts(seBreach),
    },
    {
      partKey: "west_wing_breach",
      label: 'West Nave Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: westBreach,
    },
    {
      partKey: "east_wing_breach",
      label: 'East Nave Breach (BREACH 0"&+3")',
      presetId: "ruin",
      partRole: "breach",
      floorZ: 0,
      blockingZ: 0,
      tags: ["aperture_breach_both"],
      localPoints: mirror180Pts(westBreach),
    },
    {
      partKey: "sw_clerestory_window",
      label: 'SW Wing Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: swWindow,
    },
    {
      partKey: "ne_clerestory_window",
      label: 'NE Wing Window (WIN @+3")',
      presetId: "low_wall",
      partRole: "window",
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["elevated", "cover", "blocking", "climbable", "non_standable"],
      localPoints: mirror180Pts(swWindow),
    },
    {
      partKey: "sw_gallery_ladder",
      label: 'SW Gallery Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: seLadder,
    },
    {
      partKey: "ne_gallery_ladder",
      label: 'NE Gallery Ladder (0"→+3" Open)',
      presetId: "ruin",
      partRole: "ladder",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "climb_device", "cover"],
      localPoints: mirror180Pts(seLadder),
    },
  ];

  return {
    id,
    label: 'Kitbashed Cruciform Transept Ruin (12-Vertex Multi-Wing, 180° Symmetric)',
    shortLabel: "Cruciform Transept Ruin",
    category: "ruined_buildings",
    categoryLabel: "Ruined Buildings",
    summary:
      "12-vertex cruciform multi-wing sanctum with N/S transept annexes, twin +3\" galleries, and 4 wide breaches.",
    isCompound: true,
    parts: parts180,
  };
}

export const KITBASH_MULTI_WING_PREFAB_IDS_STANDARD: readonly string[] = [
  "kitbash_ruin_l_wing_v0",
  "kitbash_ruin_corner_buttress_v0",
  "kitbash_ruin_chapel_apse_v0",
  "kitbash_ruin_side_annex_v0",
];

export const KITBASH_MULTI_WING_PREFAB_IDS_BELFRY: readonly string[] = [
  "kitbash_ruin_l_wing_belfry_v0",
  "kitbash_ruin_corner_buttress_belfry_v0",
  "kitbash_ruin_chapel_apse_belfry_v0",
  "kitbash_ruin_side_annex_belfry_v0",
];

export const KITBASH_CRUCIFORM_180_PREFAB: TerrainPrefabDef =
  buildKitbashedMultiWingRuinPrefab({
    wingStyle: "cruciform_180",
    includeBelfry: false,
    variantIdx: 0,
  });

const KITBASH_PREFAB_CACHE = new Map<string, TerrainPrefabDef>();

export function resolveKitbashPrefabById(
  prefabId: string
): TerrainPrefabDef | undefined {
  if (!prefabId.startsWith("kitbash_ruin_")) return undefined;
  const cached = KITBASH_PREFAB_CACHE.get(prefabId);
  if (cached) return cached;

  const m =
    /^kitbash_ruin_(l_wing|corner_buttress|chapel_apse|side_annex|cruciform_180)(_belfry)?_v(\d+)$/.exec(
      prefabId
    );
  if (!m) return undefined;
  const built = buildKitbashedMultiWingRuinPrefab({
    wingStyle: m[1] as KitbashWingStyle,
    includeBelfry: Boolean(m[2]),
    variantIdx: Number.parseInt(m[3], 10),
  });
  KITBASH_PREFAB_CACHE.set(prefabId, built);
  return built;
}

/* ============================================================================
 * Track B.2 — Deterministic Structural Battle-Damage Pass on Compound Ruins
 * ========================================================================== */

function isAxisAlignedRect(pts: readonly Point2D[]): BBox2D | null {
  if (pts.length !== 4) return null;
  const bb = computePointsBBox(pts);
  const w = bb.maxX - bb.minX;
  const h = bb.maxY - bb.minY;
  if (w < 0.2 || h < 0.2) return null;
  for (const p of pts) {
    const onX =
      Math.abs(p.x - bb.minX) <= 1e-3 || Math.abs(p.x - bb.maxX) <= 1e-3;
    const onY =
      Math.abs(p.y - bb.minY) <= 1e-3 || Math.abs(p.y - bb.maxY) <= 1e-3;
    if (!onX || !onY) return null;
  }
  return bb;
}

function ensureCcwWinding(pts: Point2D[]): Point2D[] {
  if (polygonSignedArea(pts) < 0) {
    return [...pts].reverse();
  }
  return pts;
}

function hasValidInteriorPillSpot(
  poly: readonly Point2D[],
  upperOverlays: readonly TerrainPrefabPartDef[]
): boolean {
  if (!isSimpleNonSelfIntersectingPolygon(poly, 0.25)) return false;
  const polyArr = poly as Point2D[];
  const isSpotValid = (pt: Point2D): boolean => {
    if (!pointInPolygon(pt, polyArr)) return false;
    if (distanceToPolygonEdges(pt, polyArr) < 0.46) return false;
    return !upperOverlays.some(
      (ov) =>
        pointInPolygon(pt, ov.localPoints) ||
        distanceToPolygonEdges(pt, ov.localPoints) < 0.22
    );
  };
  if (isSpotValid(polygonCentroid(polyArr))) return true;
  const bb = computePointsBBox(poly);
  for (let gx = bb.minX + 0.45; gx <= bb.maxX - 0.45 + 1e-4; gx += 0.42) {
    for (let gy = bb.minY + 0.45; gy <= bb.maxY - 0.45 + 1e-4; gy += 0.42) {
      if (isSpotValid({ x: gx, y: gy })) return true;
    }
  }
  return false;
}

function tryCutCornerNotchFromRectSlab(
  bb: BBox2D,
  cornerIdx: 0 | 1 | 2 | 3, // 0=SW, 1=SE, 2=NE, 3=NW
  biteW: number,
  biteH: number
): Point2D[] {
  const { minX, minY, maxX, maxY } = bb;
  if (cornerIdx === 0) {
    // SW notch
    return ensureCcwWinding([
      { x: roundCoord(minX + biteW), y: roundCoord(minY) },
      { x: roundCoord(maxX), y: roundCoord(minY) },
      { x: roundCoord(maxX), y: roundCoord(maxY) },
      { x: roundCoord(minX), y: roundCoord(maxY) },
      { x: roundCoord(minX), y: roundCoord(minY + biteH) },
      { x: roundCoord(minX + biteW), y: roundCoord(minY + biteH) },
    ]);
  }
  if (cornerIdx === 1) {
    // SE notch
    return ensureCcwWinding([
      { x: roundCoord(minX), y: roundCoord(minY) },
      { x: roundCoord(maxX - biteW), y: roundCoord(minY) },
      { x: roundCoord(maxX - biteW), y: roundCoord(minY + biteH) },
      { x: roundCoord(maxX), y: roundCoord(minY + biteH) },
      { x: roundCoord(maxX), y: roundCoord(maxY) },
      { x: roundCoord(minX), y: roundCoord(maxY) },
    ]);
  }
  if (cornerIdx === 2) {
    // NE notch
    return ensureCcwWinding([
      { x: roundCoord(minX), y: roundCoord(minY) },
      { x: roundCoord(maxX), y: roundCoord(minY) },
      { x: roundCoord(maxX), y: roundCoord(maxY - biteH) },
      { x: roundCoord(maxX - biteW), y: roundCoord(maxY - biteH) },
      { x: roundCoord(maxX - biteW), y: roundCoord(maxY) },
      { x: roundCoord(minX), y: roundCoord(maxY) },
    ]);
  }
  // NW notch
  return ensureCcwWinding([
    { x: roundCoord(minX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(maxY) },
    { x: roundCoord(minX + biteW), y: roundCoord(maxY) },
    { x: roundCoord(minX + biteW), y: roundCoord(maxY - biteH) },
    { x: roundCoord(minX), y: roundCoord(maxY - biteH) },
  ]);
}

export interface BattleDamageRuinOptions {
  /** True when placing a dead-center 180°-symmetric ruin in `rotational_180` mode. */
  symmetric180?: boolean;
  allowReflection?: boolean;
  archetype?: BattlefieldArchetypeId;
}

/**
 * Deterministically applies rigid X/Y reflection, aperture mutations (`WIN` -> `BREACH` or
 * outer wall-end collapse by `1.2"–1.8"` capped with a `Difficult` `Z 0"` rubble polygon),
 * and upper-floor `+3.0"` slab corner bites while keeping every joint 0.00" airtight.
 */
export function applyCompoundRuinBattleDamage(
  basePrefab: TerrainPrefabDef,
  rng: () => number,
  opts?: BattleDamageRuinOptions
): TerrainPrefabDef {
  if (!basePrefab.isCompound || basePrefab.id === "bunker_armoured") {
    return basePrefab;
  }

  const symmetric180 = opts?.symmetric180 ?? false;
  const allowReflection = opts?.allowReflection ?? true;
  let parts = basePrefab.parts.map(clonePart);

  // 1. Rigid X/Y reflection in local space (preserving polygon CCW winding)
  if (allowReflection) {
    const flipX = rng() < 0.5;
    const flipY = symmetric180 ? false : rng() < 0.5;
    if (flipX || flipY) {
      const invertWinding = flipX !== flipY;
      parts = parts.map((part) => {
        const mapped = part.localPoints.map((pt) => ({
          x: roundCoord(flipX ? -pt.x : pt.x),
          y: roundCoord(flipY ? -pt.y : pt.y),
        }));
        return {
          ...part,
          localPoints: invertWinding ? mapped.reverse() : mapped,
        };
      });
    }
  }

  const footprintParts = parts.filter((p) => p.partRole === "footprint");
  const footprintBBox =
    footprintParts.length > 0
      ? computePointsBBox(footprintParts.flatMap((p) => p.localPoints))
      : computePointsBBox(parts.flatMap((p) => p.localPoints));

  // Helper to convert a window (and remove any co-located stacked sill/lintel) into a blown-out BREACH
  const upgradeWindowAtIndexToBreach = (winIdx: number): void => {
    const target = parts[winIdx];
    if (!target || target.partRole !== "window") return;
    const c = polygonCentroid(target.localPoints);

    // Mark co-located stacked window/lintel parts for removal
    for (let i = parts.length - 1; i >= 0; i--) {
      if (i === winIdx) continue;
      const other = parts[i];
      if (
        other.partRole === "window" ||
        other.tags.includes("aperture_window_lintel")
      ) {
        const oc = polygonCentroid(other.localPoints);
        if (distance2D(c, oc) <= 0.38) {
          parts.splice(i, 1);
          if (i < winIdx) winIdx -= 1;
        }
      }
    }

    const updated = parts[winIdx];
    updated.partRole = "breach";
    updated.presetId = "ruin";
    updated.floorZ = 0;
    updated.blockingZ = 0;
    delete updated.undersideZ;
    updated.tags = ["aperture_breach_both", "battle_damaged_breach"];
    updated.label = "Blown-Out Shell Breach (BREACH 0\"&+3\")";
  };

  // Helper to collapse one end of an axis-aligned rectangular outer wall by 1.2"-1.8" and cap with Z 0" Difficult rubble
  const tryCollapseOuterWallEnd = (
    wallIdx: number,
    preferHighEnd: boolean,
    trimAmount: number
  ): boolean => {
    const wall = parts[wallIdx];
    if (!wall || wall.partRole !== "wall" || wall.undersideZ !== undefined) {
      return false;
    }
    if (wall.floorZ >= 7.5) return false; // Skip +8.5" belfry corner piers
    const bb = isAxisAlignedRect(wall.localPoints);
    if (!bb) return false;
    const w = bb.maxX - bb.minX;
    const h = bb.maxY - bb.minY;
    const horiz = w >= h;
    const span = horiz ? w : h;
    const thick = horiz ? h : w;
    if (span < 2.25 || thick > 0.95) return false;

    const trim = roundCoord(Math.min(1.8, Math.max(1.2, Math.min(trimAmount, span - 0.95))));
    if (trim < 1.15) return false;

    for (const highEnd of [preferHighEnd, !preferHighEnd]) {
      let keptRect: Point2D[];
      let stumpRect: BBox2D;
      if (horiz) {
        if (highEnd) {
          const cutX = roundCoord(bb.maxX - trim);
          keptRect = rectPts(bb.minX, bb.minY, cutX, bb.maxY);
          stumpRect = { minX: cutX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
        } else {
          const cutX = roundCoord(bb.minX + trim);
          keptRect = rectPts(cutX, bb.minY, bb.maxX, bb.maxY);
          stumpRect = { minX: bb.minX, minY: bb.minY, maxX: cutX, maxY: bb.maxY };
        }
      } else {
        if (highEnd) {
          const cutY = roundCoord(bb.maxY - trim);
          keptRect = rectPts(bb.minX, bb.minY, bb.maxX, cutY);
          stumpRect = { minX: bb.minX, minY: cutY, maxX: bb.maxX, maxY: bb.maxY };
        } else {
          const cutY = roundCoord(bb.minY + trim);
          keptRect = rectPts(bb.minX, cutY, bb.maxX, bb.maxY);
          stumpRect = { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: cutY };
        }
      }

      // Flare the rubble stump slightly inward toward (0,0) while staying inside footprintBBox
      const scx = (stumpRect.minX + stumpRect.maxX) * 0.5;
      const scy = (stumpRect.minY + stumpRect.maxY) * 0.5;
      const rMinX = roundCoord(
        Math.max(
          footprintBBox.minX + 0.02,
          stumpRect.minX - (!horiz && scx > 0 ? 0.22 : 0)
        )
      );
      const rMaxX = roundCoord(
        Math.min(
          footprintBBox.maxX - 0.02,
          stumpRect.maxX + (!horiz && scx < 0 ? 0.22 : 0)
        )
      );
      const rMinY = roundCoord(
        Math.max(
          footprintBBox.minY + 0.02,
          stumpRect.minY - (horiz && scy > 0 ? 0.22 : 0)
        )
      );
      const rMaxY = roundCoord(
        Math.min(
          footprintBBox.maxY - 0.02,
          stumpRect.maxY + (horiz && scy < 0 ? 0.22 : 0)
        )
      );
      const rubblePts = rectPts(rMinX, rMinY, rMaxX, rMaxY);

      // Rubble stump must never overlap ladders, doorways, windows, other walls, or existing rubble
      const collidesStructural = parts.some((other, idx) => {
        if (idx === wallIdx) return false;
        if (other.partRole === "footprint" || other.partRole === "floor") {
          return false;
        }
        return polygonsInteriorOverlap(rubblePts, other.localPoints);
      });
      if (collidesStructural) continue;

      // Ensure collapsing this wall end doesn't orphan an adjacent doorway lintel or +6" belfry
      const orphansBelfry = parts.some(
        (other) =>
          other.floorZ >= 5.5 &&
          other.partRole === "floor" &&
          polygonsInteriorOverlap(rubblePts, other.localPoints)
      );
      if (orphansBelfry) continue;

      wall.localPoints = keptRect;
      parts.push({
        partKey: `${wall.partKey}_collapsed_rubble`,
        label: "Collapsed Wall Stump Rubble",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover", "rubble_stump"],
        localPoints: rubblePts,
      });
      return true;
    }

    return false;
  };

  // 1.5. Exterior Collapsed Upper-Story Terrace Bays FIRST (before window blowouts or floor bites consume the bay!)
  //      Exposes genuine outward-facing exterior +3.0" bridgeheads supported by airtight [0, 2.95"] walls below.
  exposeExteriorBridgeheadTerraceBays(parts, rng, {
    symmetric180,
    archetype: opts?.archetype,
  });

  // Guard helper: verify straight 0° (x=0) and 90° (y=0) ground-level LoS rays through (0, 0)
  // hit at least one solid blocking part (`blockingZ >= 2.0`, `undersideZ === undefined`) so
  // battle-damage mutations never reopen straight centerline sniper keyholes.
  const partsSealCenterlineAxes = (
    candParts: readonly TerrainPrefabPartDef[]
  ): boolean => {
    let blocksNS = false;
    let blocksEW = false;
    for (const p of candParts) {
      if (p.undersideZ !== undefined || p.blockingZ < 2.0 - 1e-4) continue;
      if (p.partRole === "footprint" || p.partRole === "breach") continue;
      const pbb = computePointsBBox(p.localPoints);
      if (!blocksNS && pbb.minX <= -0.05 && pbb.maxX >= 0.05) {
        for (let y = pbb.minY + 0.05; y <= pbb.maxY - 0.05 + 1e-4; y += 0.2) {
          if (pointInPolygon({ x: 0, y }, p.localPoints)) {
            blocksNS = true;
            break;
          }
        }
      }
      if (!blocksEW && pbb.minY <= -0.05 && pbb.maxY >= 0.05) {
        for (let x = pbb.minX + 0.05; x <= pbb.maxX - 0.05 + 1e-4; x += 0.2) {
          if (pointInPolygon({ x, y: 0 }, p.localPoints)) {
            blocksEW = true;
            break;
          }
        }
      }
      if (blocksNS && blocksEW) return true;
    }
    return blocksNS && blocksEW;
  };
  const sealedBeforeMutations = partsSealCenterlineAxes(parts);

  // 2. Deterministic Aperture Mutation / Wall-End Collapse
  if (symmetric180) {
    // Find 180°-paired windows (floorZ < 5.0)
    const winIndices = parts
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.partRole === "window" && p.floorZ < 5.0);
    if (winIndices.length >= 2 && rng() < 0.65) {
      for (let a = 0; a < winIndices.length; a++) {
        const ca = polygonCentroid(winIndices[a].p.localPoints);
        const twin = winIndices.find(({ p }, b) => {
          if (b <= a) return false;
          const cb = polygonCentroid(p.localPoints);
          return Math.hypot(ca.x + cb.x, ca.y + cb.y) <= 0.2;
        });
        if (twin) {
          const snapshot = parts.map(clonePart);
          const keyA = winIndices[a].p.partKey;
          const keyB = twin.p.partKey;
          const idxA = parts.findIndex((p) => p.partKey === keyA);
          if (idxA >= 0) upgradeWindowAtIndexToBreach(idxA);
          const idxB = parts.findIndex((p) => p.partKey === keyB);
          if (idxB >= 0) upgradeWindowAtIndexToBreach(idxB);
          if (sealedBeforeMutations && !partsSealCenterlineAxes(parts)) {
            parts = snapshot;
            continue;
          }
          break;
        }
      }
    }
  } else {
    const preferCollapseFirst = rng() < 0.58;
    const doBothOnHeavyRuins =
      opts?.archetype === "decimated_ruins" && rng() < 0.45;

    const attemptWallCollapse = (): boolean => {
      const wallCandidates = parts
        .map((p, idx) => ({ p, idx }))
        .filter(
          ({ p }) =>
            p.partRole === "wall" &&
            !p.tags.includes("terrace_support_wall") &&
            p.undersideZ === undefined &&
            p.floorZ >= 4.0 &&
            p.floorZ < 7.5 &&
            isAxisAlignedRect(p.localPoints) !== null
        );
      if (wallCandidates.length === 0) return false;
      const start = Math.floor(rng() * wallCandidates.length);
      const trimAmt = 1.2 + rng() * 0.6;
      const prefHigh = rng() < 0.5;
      for (let k = 0; k < wallCandidates.length; k++) {
        const { idx } = wallCandidates[(start + k) % wallCandidates.length];
        const snapshot = parts.map(clonePart);
        if (tryCollapseOuterWallEnd(idx, prefHigh, trimAmt)) {
          if (sealedBeforeMutations && !partsSealCenterlineAxes(parts)) {
            parts = snapshot;
            continue;
          }
          return true;
        }
      }
      return false;
    };

    const attemptWindowBlowout = (): boolean => {
      const winCandidates = parts
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => p.partRole === "window" && p.floorZ < 5.0);
      if (winCandidates.length === 0) return false;
      const start = Math.floor(rng() * winCandidates.length);
      for (let k = 0; k < winCandidates.length; k++) {
        const chosen = winCandidates[(start + k) % winCandidates.length].idx;
        const snapshot = parts.map(clonePart);
        upgradeWindowAtIndexToBreach(chosen);
        if (sealedBeforeMutations && !partsSealCenterlineAxes(parts)) {
          parts = snapshot;
          continue;
        }
        return true;
      }
      return false;
    };

    if (preferCollapseFirst) {
      const collapsed = attemptWallCollapse();
      if (!collapsed || doBothOnHeavyRuins) {
        attemptWindowBlowout();
      }
    } else {
      const blown = attemptWindowBlowout();
      if (!blown || doBothOnHeavyRuins) {
        attemptWallCollapse();
      }
    }
  }

  // 3. Upper-Floor Bites: trim a non-ladder corner notch out of +3.0" floor slabs
  const ladders = parts.filter((p) => p.partRole === "ladder");
  const upperOverlays = parts.filter(
    (p) =>
      p.floorZ > 3.25 ||
      (p.blockingZ > 3.25 &&
        (p.partRole === "wall" ||
          p.partRole === "window" ||
          p.partRole === "doorway"))
  );
  const upperOnlyWindows = parts.filter(
    (p) => p.partRole === "window" && p.blockingZ >= 3.5 && p.floorZ < 5.0
  );

  const canApplyNotchToFloor = (
    floorIdx: number,
    notchedPts: Point2D[]
  ): boolean => {
    // Ladders must keep clean contact with the +3" slab and never fall into the notch void
    const oldPts = parts[floorIdx].localPoints;
    for (const lad of ladders) {
      const touchedBefore = arePolygonsTouchingOrAdjacent(
        lad.localPoints,
        oldPts,
        0.2
      );
      if (touchedBefore) {
        const touchesAfter = arePolygonsTouchingOrAdjacent(
          lad.localPoints,
          notchedPts,
          0.12
        );
        if (!touchesAfter) return false;
        // Also ensure no vertex of the ladder lies outside the notched deck where it previously overlapped
        for (const lp of lad.localPoints) {
          if (pointInPolygon(lp, oldPts) && !pointInPolygon(lp, notchedPts)) {
            return false;
          }
        }
      }
    }

    // Exterior +3.0" bridgehead terrace ledges must remain 100% anchored to the +3.0" slab
    for (const terr of parts) {
      if (terr.tags.includes("exterior_terrace")) {
        for (const tp of terr.localPoints) {
          if (pointInPolygon(tp, oldPts) && !pointInPolygon(tp, notchedPts)) {
            return false;
          }
        }
      }
    }

    // Upper +6.0" belfry slabs must remain supported over the +3.0" slab
    for (const belfry of parts) {
      if (belfry.partRole === "floor" && belfry.floorZ >= 5.5) {
        for (const bp of belfry.localPoints) {
          if (pointInPolygon(bp, oldPts) && !pointInPolygon(bp, notchedPts)) {
            return false;
          }
        }
      }
    }

    // Every WIN @+3" that touched this floor before must still touch an elevated floor
    for (const win of upperOnlyWindows) {
      if (arePolygonsTouchingOrAdjacent(win.localPoints, oldPts, 0.25)) {
        const stillTouches = parts.some((other, idx) => {
          if (other.partRole !== "floor" || Math.abs(other.floorZ - 3.0) > 0.2) {
            return false;
          }
          const poly = idx === floorIdx ? notchedPts : other.localPoints;
          return arePolygonsTouchingOrAdjacent(win.localPoints, poly, 0.22);
        });
        if (!stillTouches) return false;
      }
    }

    if (!isRuinPolygonAntiWedgeValid(notchedPts, { minCornerDeg: 75 })) {
      return false;
    }

    return hasValidInteriorPillSpot(notchedPts, upperOverlays);
  };

  if (symmetric180) {
    const floorEntries = parts
      .map((p, idx) => ({ p, idx, bb: isAxisAlignedRect(p.localPoints) }))
      .filter(
        (e): e is { p: TerrainPrefabPartDef; idx: number; bb: BBox2D } =>
          e.p.partRole === "floor" &&
          !e.p.tags.includes("exterior_terrace") &&
          Math.abs(e.p.floorZ - 3.0) < 0.1 &&
          e.bb !== null
      );

    for (let a = 0; a < floorEntries.length; a++) {
      const ea = floorEntries[a];
      const ca = polygonCentroid(ea.p.localPoints);
      const eb = floorEntries.find((cand, b) => {
        if (b <= a) return false;
        const cb = polygonCentroid(cand.p.localPoints);
        return Math.hypot(ca.x + cb.x, ca.y + cb.y) <= 0.2;
      });
      if (!eb) continue;
      const w = ea.bb.maxX - ea.bb.minX;
      const h = ea.bb.maxY - ea.bb.minY;
      if (w < 2.05 || h < 1.85) continue;

      const biteW = roundCoord(Math.min(1.15, Math.max(0.7, w * (0.27 + rng() * 0.08))));
      const biteH = roundCoord(Math.min(1.05, Math.max(0.65, h * (0.27 + rng() * 0.08))));
      const cornerOrder: Array<0 | 1 | 2 | 3> = [2, 3, 1, 0];
      let bitApplied = false;
      for (const cIdx of cornerOrder) {
        const oppCorner = ((cIdx + 2) % 4) as 0 | 1 | 2 | 3;
        const notchA = tryCutCornerNotchFromRectSlab(ea.bb, cIdx, biteW, biteH);
        const notchB = mirror180Pts(notchA);
        if (
          canApplyNotchToFloor(ea.idx, notchA) &&
          canApplyNotchToFloor(
            eb.idx,
            tryCutCornerNotchFromRectSlab(eb.bb, oppCorner, biteW, biteH)
          )
        ) {
          parts[ea.idx].localPoints = notchA;
          parts[eb.idx].localPoints = ensureCcwWinding(notchB);
          bitApplied = true;
          break;
        }
      }
      if (bitApplied) break;
    }
  } else {
    const floorIndices = parts
      .map((p, idx) => ({ p, idx, bb: isAxisAlignedRect(p.localPoints) }))
      .filter(
        (e): e is { p: TerrainPrefabPartDef; idx: number; bb: BBox2D } =>
          e.p.partRole === "floor" &&
          !e.p.tags.includes("exterior_terrace") &&
          Math.abs(e.p.floorZ - 3.0) < 0.1 &&
          e.bb !== null
      );

    if (floorIndices.length > 0 && rng() < 0.82) {
      const startF = Math.floor(rng() * floorIndices.length);
      for (let f = 0; f < floorIndices.length; f++) {
        const entry = floorIndices[(startF + f) % floorIndices.length];
        const w = entry.bb.maxX - entry.bb.minX;
        const h = entry.bb.maxY - entry.bb.minY;
        if (w < 2.0 || h < 1.8) continue;

        const biteW = roundCoord(
          Math.min(1.25, Math.max(0.72, w * (0.26 + rng() * 0.11)))
        );
        const biteH = roundCoord(
          Math.min(1.15, Math.max(0.68, h * (0.26 + rng() * 0.11)))
        );
        const startC = Math.floor(rng() * 4);
        let notched = false;
        for (let c = 0; c < 4; c++) {
          const cornerIdx = ((startC + c) % 4) as 0 | 1 | 2 | 3;
          const candPts = tryCutCornerNotchFromRectSlab(
            entry.bb,
            cornerIdx,
            biteW,
            biteH
          );
          if (canApplyNotchToFloor(entry.idx, candPts)) {
            parts[entry.idx].localPoints = candPts;
            notched = true;
            break;
          }
        }
        if (notched) break;
      }
    }
  }

  return {
    ...basePrefab,
    parts,
  };
}

interface CandidateExteriorBay {
  partIdx: number;
  partKey: string;
  coLocatedRemoveKeys: string[];
  baySpan: number;
  outNormal: Point2D;
  replacementWalls: TerrainPrefabPartDef[];
  terraceDeck: TerrainPrefabPartDef;
}

function computeExteriorBayForPart(
  parts: readonly TerrainPrefabPartDef[],
  partIdx: number,
  footprintParts: readonly TerrainPrefabPartDef[],
  tier1Decks: readonly TerrainPrefabPartDef[],
  belfryAndLadders: readonly TerrainPrefabPartDef[]
): CandidateExteriorBay | null {
  const target = parts[partIdx];
  if (!target || target.localPoints.length !== 4) return null;
  const isGroundBaseWindow =
    target.partRole === "window" &&
    target.undersideZ === undefined &&
    target.floorZ < 1.0 &&
    target.blockingZ >= 0.9;
  const isSolidOuterWall =
    target.partRole === "wall" &&
    target.undersideZ === undefined &&
    target.floorZ >= 4.5 &&
    target.floorZ < 7.5;
  if (!isGroundBaseWindow && !isSolidOuterWall) return null;

  const targetCenter = polygonCentroid(target.localPoints);
  const coLocatedUpperIds = new Set<number>();
  const coLocatedRemoveKeys: string[] = [];
  if (isGroundBaseWindow) {
    parts.forEach((other, idx) => {
      if (idx === partIdx) return;
      const isCoUpper =
        (other.partRole === "window" ||
          other.tags.includes("aperture_window_lintel")) &&
        other.floorZ >= 2.5 &&
        distance2D(polygonCentroid(other.localPoints), targetCenter) <= 0.25;
      if (isCoUpper) {
        coLocatedUpperIds.add(idx);
        coLocatedRemoveKeys.push(other.partKey);
      }
    });
  }

  const pts = ensureCcwWinding([...target.localPoints]);
  const fpBBox = computePointsBBox(
    footprintParts.flatMap((fp) => fp.localPoints)
  );
  const inAnyFootprint = (pt: Point2D): boolean =>
    footprintParts.some((fp) => pointInPolygon(pt, fp.localPoints));

  for (let e = 0; e < 4; e++) {
    const a = pts[e];
    const b = pts[(e + 1) % 4];
    const c = pts[(e + 2) % 4];
    const d = pts[(e + 3) % 4];
    const edgeLen = distance2D(a, b);
    if (edgeLen < 1.55) continue;

    const ux = (b.x - a.x) / edgeLen;
    const uy = (b.y - a.y) / edgeLen;
    // Outward normal for CCW edge a -> b is (uy, -ux)
    const nx = uy;
    const ny = -ux;

    // Opposite inner edge is c -> d (so d corresponds to a, c corresponds to b)
    const thickA = -((d.x - a.x) * nx + (d.y - a.y) * ny);
    const thickB = -((c.x - b.x) * nx + (c.y - b.y) * ny);
    const thick = (thickA + thickB) * 0.5;
    if (thick < 0.28 || thick > 0.78 || Math.abs(thickA - thickB) > 0.22) {
      continue;
    }

    // Outer face (with optional <= 0.42" extension across inset plinths/octagons) must exit all footprints at +0.13"!
    let chosenOutExtend = -1;
    for (const extTry of [0, 0.28, 0.4]) {
      let exitsClean = true;
      for (const frac of [0.18, 0.5, 0.82]) {
        const bx = a.x + (b.x - a.x) * frac + nx * extTry;
        const by = a.y + (b.y - a.y) * frac + ny * extTry;
        if (
          extTry > 0 &&
          (bx < fpBBox.minX - 0.04 ||
            bx > fpBBox.maxX + 0.04 ||
            by < fpBBox.minY - 0.04 ||
            by > fpBBox.maxY + 0.04)
        ) {
          exitsClean = false;
          break;
        }
        if (inAnyFootprint({ x: bx + nx * 0.13, y: by + ny * 0.13 })) {
          exitsClean = false;
          break;
        }
      }
      if (exitsClean) {
        chosenOutExtend = extTry;
        break;
      }
    }
    if (chosenOutExtend < 0) continue;

    // Scan stations along a -> b to find contiguous span backed by a +3.0" deck and clear of ladders/belfries
    const samples = Math.max(8, Math.ceil(edgeLen / 0.18));
    let bestRunStart = -1;
    let bestRunEnd = -1;
    let curStart = -1;
    for (let s = 0; s <= samples; s++) {
      const distS = (s / samples) * edgeLen;
      const ox = a.x + ux * distS;
      const oy = a.y + uy * distS;
      const probeDeck = {
        x: ox - nx * (thick + 0.16),
        y: oy - ny * (thick + 0.16),
      };
      const probeDeep = {
        x: ox - nx * (thick + 0.44),
        y: oy - ny * (thick + 0.44),
      };
      const onDeck = tier1Decks.some((dk) =>
        pointInPolygon(probeDeck, dk.localPoints)
      );
      const nearLadderOrBelfry = belfryAndLadders.some(
        (bl) =>
          pointInPolygon(probeDeck, bl.localPoints) ||
          pointInPolygon(probeDeep, bl.localPoints) ||
          distanceToPolygonEdges(probeDeck, bl.localPoints) < 0.24 ||
          distanceToPolygonEdges({ x: ox, y: oy }, bl.localPoints) < 0.24
      );
      if (onDeck && !nearLadderOrBelfry) {
        if (curStart < 0) curStart = distS;
        if (
          bestRunStart < 0 ||
          distS - curStart > bestRunEnd - bestRunStart
        ) {
          bestRunStart = curStart;
          bestRunEnd = distS;
        }
      } else {
        curStart = -1;
      }
    }

    const runSpan = bestRunEnd - bestRunStart;
    if (bestRunStart < 0 || runSpan < 1.55) continue;

    let bay0 = bestRunStart;
    let bay1 = bestRunEnd;
    if (bay1 - bay0 > 3.25) {
      const mid = (bay0 + bay1) * 0.5;
      bay0 = mid - 1.6;
      bay1 = mid + 1.6;
    }
    // Snap to full edge ends if leaving < 0.72" wall slivers (only when co-located upper windows don't prevent partial slicing)
    if (coLocatedRemoveKeys.length > 0) {
      if (bay0 > 0.08 || edgeLen - bay1 > 0.08) continue;
      bay0 = 0;
      bay1 = edgeLen;
    } else {
      if (bay0 < 0.72 && bestRunStart <= 0.08) bay0 = 0;
      if (edgeLen - bay1 < 0.72 && edgeLen - bestRunEnd <= 0.08) bay1 = edgeLen;
    }
    if (bay1 - bay0 < 1.55) continue;

    const buildSliceQuad = (
      s0: number,
      s1: number,
      depthIn: number,
      outExt = 0
    ): Point2D[] => {
      const t0 = s0 / edgeLen;
      const t1 = s1 / edgeLen;
      const baseO0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
      const baseO1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
      const o0 = { x: baseO0.x + nx * outExt, y: baseO0.y + ny * outExt };
      const o1 = { x: baseO1.x + nx * outExt, y: baseO1.y + ny * outExt };
      const i0 =
        Math.abs(depthIn - thick) <= 1e-3
          ? { x: d.x + (c.x - d.x) * t0, y: d.y + (c.y - d.y) * t0 }
          : { x: baseO0.x - nx * depthIn, y: baseO0.y - ny * depthIn };
      const i1 =
        Math.abs(depthIn - thick) <= 1e-3
          ? { x: d.x + (c.x - d.x) * t1, y: d.y + (c.y - d.y) * t1 }
          : { x: baseO1.x - nx * depthIn, y: baseO1.y - ny * depthIn };
      return ensureCcwWinding([
        { x: roundCoord(o0.x), y: roundCoord(o0.y) },
        { x: roundCoord(o1.x), y: roundCoord(o1.y) },
        { x: roundCoord(i1.x), y: roundCoord(i1.y) },
        { x: roundCoord(i0.x), y: roundCoord(i0.y) },
      ]);
    };

    const bayTerracePts = buildSliceQuad(
      bay0,
      bay1,
      thick + 0.16,
      chosenOutExtend
    );
    if (
      !isSimpleNonSelfIntersectingPolygon(bayTerracePts, 0.24) ||
      !isRuinPolygonAntiWedgeValid(bayTerracePts, { minCornerDeg: 75 })
    ) {
      continue;
    }

    // Solid [0, +3.0"] exterior terrace block must never overlap any wall, window, doorway, ladder, belfry, or rubble
    const hitsOtherBlocker = parts.some((other, idx) => {
      if (idx === partIdx || coLocatedUpperIds.has(idx)) return false;
      if (
        other.partRole === "footprint" ||
        (other.partRole === "floor" && Math.abs(other.floorZ - 3.0) <= 0.15)
      ) {
        return false;
      }
      return polygonsInteriorOverlap(bayTerracePts, other.localPoints);
    });
    if (hitsOtherBlocker) continue;

    const replacementWalls: TerrainPrefabPartDef[] = [];
    if (bay0 >= 0.72) {
      const leftPts = buildSliceQuad(0, bay0, thick, 0);
      if (isSimpleNonSelfIntersectingPolygon(leftPts, 0.24)) {
        replacementWalls.push({
          ...clonePart(target),
          partKey: `${target.partKey}_pier_l`,
          localPoints: leftPts,
        });
      }
    }
    if (edgeLen - bay1 >= 0.72) {
      const rightPts = buildSliceQuad(bay1, edgeLen, thick, 0);
      if (isSimpleNonSelfIntersectingPolygon(rightPts, 0.24)) {
        replacementWalls.push({
          ...clonePart(target),
          partKey: `${target.partKey}_pier_r`,
          localPoints: rightPts,
        });
      }
    }

    // Solid-to-earth [0, +3.0"] masonry terrace block (`undersideZ: undefined`):
    //  - Airtight solid [0, 3.0"] ground wall & LoS blocker for Z=0" units
    //  - Flush open +3.0" walkable bridgehead deck sharing an exact 0.00" seam with the interior +3.0" slab!
    const terraceDeck: TerrainPrefabPartDef = {
      partKey: `${target.partKey}_exterior_terrace`,
      label: 'Collapsed Bay Exterior Terrace (+3.0")',
      presetId: "ruin",
      partRole: "floor",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "climbable", "cover", "exterior_terrace"],
      localPoints: bayTerracePts,
    };

    return {
      partIdx,
      partKey: target.partKey,
      coLocatedRemoveKeys,
      baySpan: bay1 - bay0,
      outNormal: { x: nx, y: ny },
      replacementWalls,
      terraceDeck,
    };
  }

  return null;
}

function exposeExteriorBridgeheadTerraceBays(
  parts: TerrainPrefabPartDef[],
  rng: () => number,
  opts: { symmetric180: boolean; archetype?: BattlefieldArchetypeId }
): void {
  if (opts.archetype !== "decimated_ruins") return;
  const isUrban = true;

  const footprintParts = parts.filter((p) => p.partRole === "footprint");
  const tier1Decks = parts.filter(
    (p) => p.partRole === "floor" && Math.abs(p.floorZ - 3.0) <= 0.15
  );
  if (footprintParts.length === 0 || tier1Decks.length === 0) return;

  const belfryAndLadders = parts.filter(
    (p) =>
      p.partRole === "ladder" ||
      p.tags.includes("ladder") ||
      ((p.partRole === "floor" || p.partRole === "window") && p.floorZ >= 5.0) ||
      p.blockingZ >= 6.8
  );

  const candidates: CandidateExteriorBay[] = [];
  for (let i = 0; i < parts.length; i++) {
    const cand = computeExteriorBayForPart(
      parts,
      i,
      footprintParts,
      tier1Decks,
      belfryAndLadders
    );
    if (cand) candidates.push(cand);
  }
  if (candidates.length === 0) return;
  candidates.sort(
    (a, b) => b.baySpan - a.baySpan + (rng() - 0.5) * 0.35
  );

  const removeKeysFromParts = (keys: readonly string[]) => {
    for (const key of keys) {
      const idx = parts.findIndex((p) => p.partKey === key);
      if (idx >= 0) parts.splice(idx, 1);
    }
  };

  if (opts.symmetric180) {
    // Expose up to 2 180°-symmetric exterior terrace pairs on distinct axes so center ruins face both N/S and E/W plazas!
    const maxPairs = 2;
    let pairsAdded = 0;
    const usedKeys = new Set<string>();
    const usedNormals: Point2D[] = [];

    for (let k = 0; k < candidates.length && pairsAdded < maxPairs; k++) {
      const candA = candidates[k];
      if (usedKeys.has(candA.partKey)) continue;
      if (
        usedNormals.some(
          (n) => Math.abs(n.x * candA.outNormal.x + n.y * candA.outNormal.y) > 0.7
        )
      ) {
        continue;
      }
      const pA = parts.find((p) => p.partKey === candA.partKey);
      if (!pA) continue;
      const cA = polygonCentroid(pA.localPoints);
      const candB = candidates.find((other) => {
        if (other.partKey === candA.partKey || usedKeys.has(other.partKey)) {
          return false;
        }
        const pB = parts.find((p) => p.partKey === other.partKey);
        if (!pB) return false;
        const cB = polygonCentroid(pB.localPoints);
        return Math.hypot(cA.x + cB.x, cA.y + cB.y) <= 0.22;
      });
      if (!candB) continue;

      removeKeysFromParts(candA.coLocatedRemoveKeys);
      removeKeysFromParts(candB.coLocatedRemoveKeys);
      const idxA = parts.findIndex((p) => p.partKey === candA.partKey);
      if (idxA < 0) continue;
      parts.splice(idxA, 1, ...candA.replacementWalls);
      const idxB = parts.findIndex((p) => p.partKey === candB.partKey);
      if (idxB < 0) continue;
      const mirroredWalls = candA.replacementWalls.map((rw, wIdx) => ({
        ...rw,
        partKey: `${candB.partKey}_mirror_w_${wIdx}`,
        localPoints: ensureCcwWinding(mirror180Pts(rw.localPoints)),
      }));
      parts.splice(idxB, 1, ...mirroredWalls);

      parts.push(candA.terraceDeck, {
        ...candA.terraceDeck,
        partKey: `${candB.partKey}_exterior_terrace`,
        localPoints: ensureCcwWinding(
          mirror180Pts(candA.terraceDeck.localPoints)
        ),
      });
      usedKeys.add(candA.partKey);
      usedKeys.add(candB.partKey);
      usedNormals.push(candA.outNormal);
      pairsAdded += 1;
    }
    return;
  }

  // Non-center ruin: expose up to 3 widest exterior terrace bays on distinct sides in decimated_ruins
  const targetBays = isUrban ? 3 : 1;
  const chosenNormals: Point2D[] = [];
  const chosenKeys: CandidateExteriorBay[] = [];

  for (let k = 0; k < candidates.length && chosenKeys.length < targetBays; k++) {
    const cand = candidates[k];
    if (
      chosenNormals.some(
        (n) => n.x * cand.outNormal.x + n.y * cand.outNormal.y > 0.55
      )
    ) {
      continue;
    }
    chosenNormals.push(cand.outNormal);
    chosenKeys.push(cand);
  }

  for (const cand of chosenKeys) {
    removeKeysFromParts(cand.coLocatedRemoveKeys);
    const curIdx = parts.findIndex((p) => p.partKey === cand.partKey);
    if (curIdx < 0) continue;
    parts.splice(curIdx, 1, ...cand.replacementWalls);
    parts.push(cand.terraceDeck);
  }
}

/**
 * Generates candidate subtle off-axis battle-skewed rotations (`±8°..22°`) ahead of the
 * orthogonal base rotation so compound ruins sit at organic street angles wherever clearance allows.
 */
export function buildSubtleOffAxisRotationTries(
  baseRotDeg: number,
  rng: () => number,
  preferSkewProb = 0.85
): number[] {
  const cleanBase = normalizeDegrees(baseRotDeg);
  if (rng() > preferSkewProb) {
    return [cleanBase];
  }
  const skewMag = 8 + Math.floor(rng() * 15); // 8° .. 22°
  const sign = rng() < 0.5 ? -1 : 1;
  return [
    normalizeDegrees(cleanBase + sign * skewMag),
    normalizeDegrees(cleanBase - sign * Math.max(8, skewMag - 4)),
    cleanBase,
  ];
}
