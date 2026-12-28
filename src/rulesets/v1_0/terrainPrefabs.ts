import type { TerrainPrefabDef } from "../../engine/types";
import {
  CORE_RUIN_PREFABS,
  EXTENDED_RUIN_PREFABS,
  HIGH_GROUND_RUIN_BUILDING_PREFABS,
} from "./prefabs/ruinPrefabs";
import {
  BUNKER_ARMOURED_PREFAB,
  PILLBOX_AND_HIGH_GROUND_PREFABS,
  TRENCH_AND_RAISED_PREFABS,
} from "./prefabs/fortificationPrefabs";
import { SCATTER_AND_AREA_PREFABS } from "./prefabs/scatterAndAreaPrefabs";

export * from "./prefabs/ruinPrefabs";
export * from "./prefabs/fortificationPrefabs";
export * from "./prefabs/scatterAndAreaPrefabs";

/**
 * Trench Crusade v1.1 50-Prefab Standard Battlefield & Scenario Terrain Roster
 * (Organized across Rulebook pp. 29–31 Standard Terrain & pp. 91, 96–97 Scenario Categories).
 *
 * Architectural notes:
 * - Elevated `blockingZ` values are absolute world elevations (`floorZ + wallHeightAboveDeck`),
 *   so a `1.0"` parapet on a `+3.0"` deck has `blockingZ: 4.0` (`7.0` on `+6.0"`), and solid
 *   exterior ruin pillars adjacent to a `+3.0"` deck rise to `blockingZ: 6.0` (`8.5` next to `+6.0"`).
 * - Multi-part compound ruins (`ruin_l_corner`, `ruin_sniper_tower`, `ruin_u_breached`) leave their
 *   interior deck edges open (`blockingZ === floorZ`) for Diving Charges and Ledge Knockdowns, while
 *   `1.20"` doorway breaches allow `>= 50%` base squeezing for `25mm–50mm` models and block `60mm` bases.
 * - Pure `DANGEROUS` pieces (`barbed_wire_roll`, `burning_hellfire_crater`) omit `"difficult"` per
 *   Rulebook pp. 19 & 25, while `mustard_gas_bog` combines `"difficult"` + `"dangerous"` (`GAS`).
 */
export const TERRAIN_PREFABS_V1_1: TerrainPrefabDef[] = [
  ...CORE_RUIN_PREFABS,
  BUNKER_ARMOURED_PREFAB,
  ...EXTENDED_RUIN_PREFABS,
  ...HIGH_GROUND_RUIN_BUILDING_PREFABS,
  ...TRENCH_AND_RAISED_PREFABS,
  ...PILLBOX_AND_HIGH_GROUND_PREFABS,
  ...SCATTER_AND_AREA_PREFABS,
];
