import type { ProvingGroundBenchSpec } from "./provingGrounds/shared";
import {
  HERETIC_5H_CHECKLIST,
  HERETIC_5H_TOUR_STEPS,
  buildHeretic5hBenchState,
} from "./provingGrounds/heretic5h";
import {
  MERCENARIES_5I_CHECKLIST,
  MERCENARIES_5I_TOUR_STEPS,
  buildMercenaries5iBenchState,
} from "./provingGrounds/mercenaries5i";
import {
  NEW_ANTIOCH_5F_CHECKLIST,
  NEW_ANTIOCH_5F_TOUR_STEPS,
  buildNewAntioch5fBenchState,
} from "./provingGrounds/newAntioch5f";
import {
  SLOTH_6C_CHECKLIST,
  SLOTH_6C_TOUR_STEPS,
  buildSloth6cBenchState,
} from "./provingGrounds/sloth6c";
import {
  TRENCH_PILGRIMS_5G_CHECKLIST,
  TRENCH_PILGRIMS_5G_TOUR_STEPS,
  buildTrenchPilgrims5gBenchState,
} from "./provingGrounds/trenchPilgrims5g";

export {
  buildProvingGroundMatchState,
  instantiateProvingGroundPrefab,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
  type BuildProvingGroundMatchInput,
  type ProvingGroundBenchSpec,
  type ProvingGroundPrefabPlacementOptions,
  type ProvingGroundTourStep,
  type ProvingGroundTourStepKind,
  type ProvingGroundTourStepSetup,
  type ProvingGroundUnitPlacement,
} from "./provingGrounds/shared";

export const PROVING_GROUND_BENCHES: readonly ProvingGroundBenchSpec[] = [
  {
    id: "sloth_6c",
    title: "Court of the Seven-Headed Serpent Range (6C)",
    subtitle:
      'Turn 1 Act 1 • Base Court, Silk Bed of Sloth (8 Sin), Pride, Wrath, Gluttony, Greed & Lust • Torture, Left-Hand Path, +3" Diving Charge, Non Pavebo, Crushed Plate, Overindulgence & Coin Song',
    checklist: [...SLOTH_6C_CHECKLIST],
    tourSteps: SLOTH_6C_TOUR_STEPS,
    buildState: buildSloth6cBenchState,
  },
  {
    id: "new_antioch_5f",
    title: "New Antioch, Prussia & Red Brigade Range (5F)",
    subtitle:
      'Turn 1 Act 1 • -2" Engineer Trench, Melt Armour & +4" Grenades, +3" Sniper Roof, Crucifix/Healers, Eire Berserker/Cleric & Red Brigade Communicant/Guard Dog',
    checklist: [...NEW_ANTIOCH_5F_CHECKLIST],
    tourSteps: NEW_ANTIOCH_5F_TOUR_STEPS,
    buildState: buildNewAntioch5fBenchState,
  },
  {
    id: "heretic_5h",
    title: "Heretic Legions & Naval Raiders Range (5H)",
    subtitle:
      'Turn 1 Act 1 • -2" Trench & Cover Wall, +3" Witch Roof, Tank Palanquin, Barbed Wire Banshee, Knights of Avarice, Abyssal Marsh, Drowned Choir & Leviathan Shoal',
    checklist: [...HERETIC_5H_CHECKLIST],
    tourSteps: HERETIC_5H_TOUR_STEPS,
    buildState: buildHeretic5hBenchState,
  },
  {
    id: "trench_pilgrims_5g",
    title: "Trench Pilgrims & Sacred Affliction Range (5G)",
    subtitle:
      'Turn 1 Act 1 • -2" Pilgrim Trench, +3" Chapel Roof, Glory Relics, Tenth Plague, Methodius Anchorites, Sacred Affliction Millstones, Saint Lazarus & Blessed Flock',
    checklist: [...TRENCH_PILGRIMS_5G_CHECKLIST],
    tourSteps: TRENCH_PILGRIMS_5G_TOUR_STEPS,
    buildState: buildTrenchPilgrims5gBenchState,
  },
  {
    id: "mercenaries_5i",
    title: "Mercenaries Compendium & Trench Companion Range (5I)",
    subtitle:
      'Turn 1 Act 1 • Sister of Saint Cosmas, Witchburner, Ammo Monk, AT Hunter, Biologist, Observer, Scripture Guardian, Mamluk Faris, Goetic Warlock, Sin Eater & Hellbeast Companion',
    checklist: [...MERCENARIES_5I_CHECKLIST],
    tourSteps: MERCENARIES_5I_TOUR_STEPS,
    buildState: buildMercenaries5iBenchState,
  },
];

export function getProvingGroundBench(
  id: string | null | undefined
): ProvingGroundBenchSpec | undefined {
  if (!id) return undefined;
  const norm = id.trim().toLowerCase();
  if (!norm) return undefined;
  return PROVING_GROUND_BENCHES.find((b) => b.id.toLowerCase() === norm);
}
