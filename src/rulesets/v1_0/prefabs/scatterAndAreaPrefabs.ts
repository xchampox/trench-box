import type {
  TerrainPrefabDef,
} from "../../../engine/types";
import {
  rectPts,
  ringPts,
} from "./ruinPrefabs";

export const SCATTER_AND_AREA_PREFABS: TerrainPrefabDef[] = [
  /* ==========================================================================
   * 3. Linear Cover — Prefabs 10..12
   * ======================================================================== */
  {
    id: "sandbag_barricade",
    label: 'Sandbag Barricade (1.0" High, Open Cross + Cover)',
    shortLabel: "Sandbag Barricade",
    category: "linear_cover",
    categoryLabel: "Linear Cover",
    summary:
      '6.0"×1.0" 1.0"-high sandbag line: crossed freely as Open terrain (≤1.0" step) while granting Cover / Defended Obstacle.',
    isCompound: false,
    parts: [
      {
        partKey: "sandbags",
        label: "Sandbag Barricade",
        presetId: "low_wall",
        partRole: "cover",
        floorZ: 1.0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "non_standable"],
        localPoints: rectPts(-3.0, -0.5, 3.0, 0.5),
      },
    ],
  },
  {
    id: "ruined_stone_wall",
    label: 'Ruined Stone Wall (1.5" Sheer Climb + Cover)',
    shortLabel: "Ruined Stone Wall",
    category: "linear_cover",
    categoryLabel: "Linear Cover",
    summary:
      '6.5"×1.0" 1.5"-high masonry wall: grants Cover / Defended Obstacle; >1.0" sheer height requires a Risky Sheer Climb to vault.',
    isCompound: false,
    parts: [
      {
        partKey: "stone_wall",
        label: "Ruined Stone Wall",
        presetId: "low_wall",
        partRole: "wall",
        floorZ: 1.5,
        blockingZ: 1.5,
        tags: ["cover", "blocking", "climbable", "wall", "non_standable"],
        localPoints: rectPts(-3.25, -0.5, 3.25, 0.5),
      },
    ],
  },
  {
    id: "high_curtain_wall",
    label: 'High Curtain Wall (3.5" LoS Blocker + Sheer Climb)',
    shortLabel: "High Curtain Wall",
    category: "linear_cover",
    categoryLabel: "Linear Cover",
    summary:
      '7.0"×1.2" 3.5"-high fortified wall: blocks ground-level LoS completely and requires a +3.5" Risky Sheer Climb.',
    isCompound: false,
    parts: [
      {
        partKey: "curtain_wall",
        label: "High Curtain Wall",
        presetId: "blocker",
        partRole: "wall",
        floorZ: 3.5,
        blockingZ: 3.5,
        tags: ["cover", "blocking", "climbable", "wall", "non_standable"],
        localPoints: rectPts(-3.5, -0.6, 3.5, 0.6),
      },
    ],
  },
  {
    id: "cover_supply_strongpoint",
    label: 'Supply Strongpoint (L-Shaped +1.5" Armoured Crate Wall + Rear Step)',
    shortLabel: "Supply Strongpoint",
    category: "linear_cover",
    categoryLabel: "Linear Cover",
    summary:
      '4.2"×3.2" directional L-shaped supply & ammo revetment: +1.5" threat-facing armoured wall with a walkable +0.75" friendly-rear firing step.',
    isCompound: true,
    parts: [
      {
        partKey: "rear_firing_step",
        label: 'Rear Munition Firing Step (+0.75" Open)',
        presetId: "ruin",
        partRole: "bank",
        floorZ: 0.75,
        blockingZ: 0.75,
        tags: ["elevated", "climbable", "trench_wall", "rear_approach"],
        localPoints: [
          { x: -1.05, y: -1.15 },
          { x: 1.75, y: -1.15 },
          { x: 1.75, y: 0.45 },
          { x: -1.05, y: 0.45 },
        ],
      },
      {
        partKey: "crate_stack",
        label: 'Armoured Supply Revetment (+1.5")',
        presetId: "low_wall",
        partRole: "wall",
        floorZ: 1.5,
        blockingZ: 1.5,
        tags: ["cover", "blocking", "climbable", "wall", "non_standable"],
        localPoints: [
          { x: -2.1, y: -1.35 },
          { x: -1.05, y: -1.35 },
          { x: -1.05, y: 0.45 },
          { x: 2.1, y: 0.45 },
          { x: 2.1, y: 1.55 },
          { x: -2.1, y: 1.55 },
        ],
      },
    ],
  },
  {
    id: "cover_crescent_sandbags",
    label: 'Crescent Sandbag Nest (Curved 1.0" Firing Arc)',
    shortLabel: "Crescent Sandbags",
    category: "linear_cover",
    categoryLabel: "Linear Cover",
    summary:
      '4.8"×2.1" curved sandbag firing nest: 1.0"-high Open-cross arc granting wrap-around Cover.',
    isCompound: false,
    parts: [
      {
        partKey: "crescent_bags",
        label: "Crescent Sandbag Nest",
        presetId: "low_wall",
        partRole: "cover",
        floorZ: 1.0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "non_standable"],
        localPoints: [
          { x: -2.4, y: -0.8 },
          { x: -1.45, y: 0.55 },
          { x: 0.0, y: 1.05 },
          { x: 1.45, y: 0.55 },
          { x: 2.4, y: -0.8 },
          { x: 1.75, y: -1.05 },
          { x: 1.0, y: -0.05 },
          { x: 0.0, y: 0.35 },
          { x: -1.0, y: -0.05 },
          { x: -1.75, y: -1.05 },
        ],
      },
    ],
  },
  {
    id: "cover_tank_traps",
    label: 'Steel Tank Traps / Hedgehogs (1.2" Staggered Anti-Armour Line)',
    shortLabel: "Steel Tank Traps",
    category: "linear_cover",
    categoryLabel: "Linear Cover",
    summary:
      '5.6"×1.4" staggered steel hedgehog & dragon\'s-teeth line: grants 1.2" Cover and slows crossing.',
    isCompound: false,
    parts: [
      {
        partKey: "tank_traps",
        label: "Steel Tank Traps",
        presetId: "low_wall",
        partRole: "cover",
        floorZ: 1.2,
        blockingZ: 1.2,
        tags: ["cover", "blocking", "difficult", "non_standable"],
        localPoints: [
          { x: -2.8, y: -0.55 },
          { x: -1.85, y: -0.7 },
          { x: -0.95, y: -0.35 },
          { x: 0.0, y: -0.7 },
          { x: 0.95, y: -0.35 },
          { x: 1.85, y: -0.7 },
          { x: 2.8, y: -0.55 },
          { x: 2.65, y: 0.6 },
          { x: 1.7, y: 0.35 },
          { x: 0.8, y: 0.7 },
          { x: -0.1, y: 0.35 },
          { x: -1.05, y: 0.7 },
          { x: -1.95, y: 0.35 },
          { x: -2.65, y: 0.6 },
        ],
      },
    ],
  },

  /* ==========================================================================
   * 4. Difficult Terrain — Prefabs 13..15
   * ======================================================================== */
  {
    id: "shell_crater",
    label: 'Shell Crater (4" Round)',
    shortLabel: "Shell Crater",
    category: "difficult_terrain",
    categoryLabel: "Difficult Terrain",
    summary:
      '4.0" artillery crater: Difficult Terrain (2" per 1" moved when >50% base inside); grants Cover only to models hunkered inside the crater (>50% base inside), never from outside rim contact.',
    isCompound: false,
    parts: [
      {
        partKey: "crater",
        label: "Shell Crater",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover", "interior_cover_only"],
        localPoints: ringPts([2.05, 1.88, 2.1, 1.84, 2.02, 1.9, 2.08, 1.85, 2.0, 1.92]),
      },
    ],
  },
  {
    id: "rubble_field",
    label: "Rubble Field",
    shortLabel: "Rubble Field",
    category: "difficult_terrain",
    categoryLabel: "Difficult Terrain",
    summary:
      '6.0"×4.8" shattered masonry field: Difficult Terrain (2" per 1" moved when >50% base inside) + 0.5" low debris Cover.',
    isCompound: false,
    parts: [
      {
        partKey: "rubble",
        label: "Rubble Field",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover"],
        localPoints: [
          { x: -2.8, y: -2.1 },
          { x: 0.5, y: -2.4 },
          { x: 3.0, y: -1.6 },
          { x: 2.9, y: 1.7 },
          { x: 0.3, y: 2.4 },
          { x: -2.6, y: 2.0 },
          { x: -3.1, y: -0.2 },
        ],
      },
    ],
  },
  {
    id: "shallow_stream_ford",
    label: "Shallow Stream Ford",
    shortLabel: "Shallow Stream Ford",
    category: "difficult_terrain",
    categoryLabel: "Difficult Terrain",
    summary:
      '8.0"×3.0" muddy ford: Difficult Terrain (2" per 1" moved when >50% base inside), 0" open LoS.',
    isCompound: false,
    parts: [
      {
        partKey: "ford",
        label: "Shallow Stream Ford",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0,
        tags: ["difficult"],
        localPoints: [
          { x: -4.0, y: -1.35 },
          { x: -1.2, y: -1.6 },
          { x: 1.5, y: -1.3 },
          { x: 4.0, y: -1.5 },
          { x: 4.0, y: 1.45 },
          { x: 1.4, y: 1.65 },
          { x: -1.3, y: 1.35 },
          { x: -4.0, y: 1.55 },
        ],
      },
    ],
  },
  {
    id: "ichor_pit",
    label: 'Ichor Pit (4.6" Circular Well, DIFFICULT TERRAIN)',
    shortLabel: "Ichor Pit",
    category: "difficult_terrain",
    categoryLabel: "Difficult Terrain",
    summary:
      '4.6" circular dark-ichor well (Scenario VIII From Below, Rulebook p. 91): DIFFICULT TERRAIN area piece (<= 5.0" diameter, <= 0.35" low stone rim, 0 LoS wall blocking).',
    isCompound: false,
    parts: [
      {
        partKey: "ichor_well",
        label: "Ichor Pit",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.35,
        tags: ["difficult", "ichor_pit", "indestructible"],
        localPoints: ringPts([
          2.32, 2.26, 2.34, 2.28, 2.31, 2.25, 2.33, 2.27, 2.32, 2.26, 2.34, 2.28,
        ]),
      },
    ],
  },
  {
    id: "difficult_mud_shellscrape",
    label: "Cratered Mud Shellscrape (Elongated Difficult + Rim Cover)",
    shortLabel: "Mud Shellscrape",
    category: "difficult_terrain",
    categoryLabel: "Difficult Terrain",
    summary:
      '6.0"×2.7" irregular cratered mud trough: Difficult Terrain (2× move cost) with 0.5" churned earth Cover.',
    isCompound: false,
    parts: [
      {
        partKey: "shellscrape",
        label: "Cratered Mud Shellscrape",
        presetId: "difficult",
        partRole: "difficult",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["difficult", "cover", "interior_cover_only"],
        localPoints: [
          { x: -3.0, y: -0.45 },
          { x: -2.15, y: -1.3 },
          { x: -0.75, y: -1.1 },
          { x: 0.25, y: -0.75 },
          { x: 1.65, y: -1.35 },
          { x: 2.95, y: -0.6 },
          { x: 2.85, y: 0.75 },
          { x: 1.55, y: 1.3 },
          { x: 0.15, y: 0.85 },
          { x: -1.25, y: 1.35 },
          { x: -2.65, y: 0.9 },
        ],
      },
    ],
  },

  /* ==========================================================================
   * 5. Dangerous Terrain — Prefabs 16..18
   * ======================================================================== */
  {
    id: "barbed_wire_roll",
    label: "Barbed Wire Roll (DANGEROUS)",
    shortLabel: "Barbed Wire Roll",
    category: "dangerous_terrain",
    categoryLabel: "Dangerous Terrain",
    summary:
      '6.0"×1.5" razor-wire entanglement: pure DANGEROUS Terrain (1" per 1" move; Risky Roll on entry/activation → Injury Roll & End Activation on fail).',
    isCompound: false,
    parts: [
      {
        partKey: "wire",
        label: "Barbed Wire Roll",
        presetId: "dangerous",
        partRole: "hazard",
        floorZ: 0,
        blockingZ: 0,
        tags: ["dangerous"],
        localPoints: rectPts(-3.0, -0.75, 3.0, 0.75),
      },
    ],
  },
  {
    id: "burning_hellfire_crater",
    label: "Burning Hellfire Crater (DANGEROUS (FIRE))",
    shortLabel: "Burning Hellfire Crater",
    category: "dangerous_terrain",
    categoryLabel: "Dangerous Terrain",
    summary:
      '4.5" infernal crater: pure DANGEROUS (FIRE) Terrain (Risky Roll on entry/activation → FIRE Injury Roll & End Activation on fail; DEMONIC/NEGATE FIRE blocks +1 Fire Blood).',
    isCompound: false,
    parts: [
      {
        partKey: "hellfire_crater",
        label: "Burning Hellfire Crater",
        presetId: "dangerous",
        partRole: "hazard",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["dangerous", "dangerous_fire", "fire", "cover", "interior_cover_only"],
        localPoints: ringPts([2.35, 2.05, 2.3, 2.1, 2.38, 2.02, 2.28, 2.12, 2.34, 2.06]),
      },
    ],
  },
  {
    id: "mustard_gas_bog",
    label: "Mustard Gas Bog (DANGEROUS (GAS))",
    shortLabel: "Mustard Gas Bog",
    category: "dangerous_terrain",
    categoryLabel: "Dangerous Terrain",
    summary:
      '5.5"×4.5" chemical mire: hybrid DIFFICULT + DANGEROUS (GAS) Terrain (2× move cost + Risky Roll → GAS Injury Roll on fail).',
    isCompound: false,
    parts: [
      {
        partKey: "gas_bog",
        label: "Mustard Gas Bog",
        presetId: "dangerous",
        partRole: "hazard",
        floorZ: 0,
        blockingZ: 0,
        tags: ["difficult", "dangerous", "dangerous_gas", "gas"],
        localPoints: ringPts([1.04, 0.92, 1.06, 0.95, 1.02, 0.9, 1.05, 0.94], 2.75, 2.25),
      },
    ],
  },

  /* ==========================================================================
   * 6. Landmarks & Smoke — Prefabs 19..20
   * ======================================================================== */
  {
    id: "desecrated_shrine",
    label: "Desecrated Shrine / Statue (40mm–60mm Impassable Landmark)",
    shortLabel: "Desecrated Shrine",
    category: "landmarks_smoke",
    categoryLabel: "Landmarks & Smoke",
    summary:
      '60mm (2.36") 4.5"-tall octagonal monument: Impassable Landmark granting Cover and blocking ground LoS.',
    isCompound: false,
    parts: [
      {
        partKey: "shrine",
        label: "Desecrated Shrine",
        presetId: "landmark",
        partRole: "landmark",
        floorZ: 4.5,
        blockingZ: 4.5,
        tags: ["impassable", "blocking", "cover", "landmark"],
        localPoints: ringPts([1.181, 1.181, 1.181, 1.181, 1.181, 1.181, 1.181, 1.181]),
      },
    ],
  },
  {
    id: "thick_smoke_bank",
    label: "Thick Smoke Bank (Infinite-Height LoS Blocker, Open Ground)",
    shortLabel: "Thick Smoke Bank",
    category: "landmarks_smoke",
    categoryLabel: "Landmarks & Smoke",
    summary:
      '5.0"×2.8" smoke screen: blocks all 2.5D LoS across any elevation (infinite-height volume) while models walk and deploy through freely as Open terrain.',
    isCompound: false,
    parts: [
      {
        partKey: "smoke",
        label: "Thick Smoke Bank",
        presetId: "low_wall",
        partRole: "smoke",
        floorZ: 0,
        blockingZ: 99,
        tags: ["smoke"],
        localPoints: ringPts([1.02, 0.94, 1.05, 0.9, 1.03, 0.95, 1.04, 0.92], 2.5, 1.4),
      },
    ],
  },
  {
    id: "landmark_wrecked_tank",
    label: 'Wrecked Mk.IV Tank Hull (+2.5" Climbable Armoured LoS Blocker)',
    shortLabel: "Wrecked Tank Hull",
    category: "landmarks_smoke",
    categoryLabel: "Landmarks & Smoke",
    summary:
      '5.2"×2.9" derelict Mk.IV rhomboid tank hull with side sponsons: +2.5" climbable armoured hull blocking ground-level LoS and granting Cover.',
    isCompound: false,
    parts: [
      {
        partKey: "tank_hull",
        label: "Wrecked Mk.IV Tank Hull",
        presetId: "blocker",
        partRole: "floor",
        floorZ: 2.5,
        blockingZ: 2.5,
        tags: ["elevated", "climbable", "blocking", "cover", "landmark"],
        localPoints: [
          { x: -2.55, y: -0.95 },
          { x: -1.9, y: -1.1 },
          { x: -0.9, y: -1.1 },
          { x: -0.65, y: -1.45 },
          { x: 0.75, y: -1.45 },
          { x: 1.0, y: -1.1 },
          { x: 2.05, y: -1.1 },
          { x: 2.6, y: -0.8 },
          { x: 2.6, y: 0.8 },
          { x: 2.05, y: 1.1 },
          { x: 1.0, y: 1.1 },
          { x: 0.75, y: 1.45 },
          { x: -0.65, y: 1.45 },
          { x: -0.9, y: 1.1 },
          { x: -1.9, y: 1.1 },
          { x: -2.55, y: 0.95 },
        ],
      },
    ],
  },
  {
    id: "landmark_felled_statue",
    label: 'Felled Stone Colossus (+2.2" Toppled Monument LoS Blocker)',
    shortLabel: "Felled Statue",
    category: "landmarks_smoke",
    categoryLabel: "Landmarks & Smoke",
    summary:
      '5.6"×1.8" toppled stone colossus: +2.2" impassable stone monument blocking ground LoS and providing linear Cover.',
    isCompound: false,
    parts: [
      {
        partKey: "colossus",
        label: "Felled Stone Colossus",
        presetId: "landmark",
        partRole: "landmark",
        floorZ: 2.2,
        blockingZ: 2.2,
        tags: ["impassable", "blocking", "cover", "landmark"],
        localPoints: [
          { x: -2.8, y: -0.65 },
          { x: -1.2, y: -0.85 },
          { x: 0.8, y: -0.92 },
          { x: 2.15, y: -0.7 },
          { x: 2.8, y: -0.3 },
          { x: 2.8, y: 0.35 },
          { x: 2.1, y: 0.75 },
          { x: 0.75, y: 0.92 },
          { x: -1.25, y: 0.8 },
          { x: -2.8, y: 0.6 },
        ],
      },
    ],
  },
];
