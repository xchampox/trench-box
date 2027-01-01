import type { ProvingGroundBenchSpec } from "./provingGrounds/shared";
import {
  BLACK_GRAIL_5D_CHECKLIST,
  BLACK_GRAIL_5D_TOUR_STEPS,
  buildBlackGrail5dBenchState,
} from "./provingGrounds/blackGrail";
import {
  FX_SHOWCASE_7F_CHECKLIST,
  FX_SHOWCASE_7F_TOUR_STEPS,
  buildFxShowcase7fInitialBenchState,
} from "./provingGrounds/fxShowcase7f";
import {
  HERETIC_5H_CHECKLIST,
  HERETIC_5H_TOUR_STEPS,
  buildHeretic5hBenchState,
} from "./provingGrounds/heretic5h";
import {
  IRON_SULTANATE_5E_CHECKLIST,
  IRON_SULTANATE_5E_TOUR_STEPS,
  buildIronSultanate5eBenchState,
} from "./provingGrounds/ironSultanate";
import {
  MECHANICS_8B_CHECKLIST,
  MECHANICS_8B_TOUR_STEPS,
  buildMechanics8bInitialBenchState,
} from "./provingGrounds/mechanics8b";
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
  SCENARIOS_7D_CHECKLIST,
  SCENARIOS_7D_TOUR_STEPS,
  buildScenarios7dInitialBenchState,
} from "./provingGrounds/scenarios7d";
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
  getTourStepFollowUps,
  instantiateProvingGroundPrefab,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
  validateBenchRosterLoadouts,
  type BuildProvingGroundMatchInput,
  type ProvingGroundBenchCategory,
  type ProvingGroundBenchSpec,
  type ProvingGroundPrefabPlacementOptions,
  type ProvingGroundTourStep,
  type ProvingGroundTourStepFollowUp,
  type ProvingGroundTourStepKind,
  type ProvingGroundTourStepSetup,
  type ProvingGroundUnitPlacement,
} from "./provingGrounds/shared";

export const PROVING_GROUND_BENCHES: readonly ProvingGroundBenchSpec[] = [
  {
    id: "sloth_6c",
    title: "Court of the Seven-Headed Serpent Range (6C)",
    subtitle:
      'Turn 1 Act 1 • Base Court, Silk Bed of Sloth (8 Sin), Pride, Wrath, Gluttony, Greed, Lust & Envy • Torture, Left-Hand Path, +3" Diving Charge, Non Pavebo, Crushed Plate, Overindulgence, Coin Song & Envious Fury',
    checklist: [...SLOTH_6C_CHECKLIST],
    tourSteps: SLOTH_6C_TOUR_STEPS,
    buildState: buildSloth6cBenchState,
  },
  {
    id: "black_grail_5d",
    title: "Cult of the Black Grail, Dirge & Great Hunger Range (5D)",
    subtitle:
      'Turn 1 Act 1 • -2" Plague Trench, Infection Spreads & Disease Carrier, Beelzebub\'s Touch, Amalgam Trample/Unstoppable, Dirge Broken Crown/Urn/Bereaved, Matagot Hag, More Worm Than Man, Butcher Bayonet & Gregori Gula',
    checklist: [...BLACK_GRAIL_5D_CHECKLIST],
    tourSteps: BLACK_GRAIL_5D_TOUR_STEPS,
    buildState: buildBlackGrail5dBenchState,
  },
  {
    id: "iron_sultanate_5e",
    title: "Iron Sultanate, Iron Wall, House of Wisdom & Alamut Range (5E)",
    subtitle:
      'Turn 1 Act 1 • -2" Trench & +3" Bastion, Mubarizun, Mehterân +2D Dash, Alchemical Fire, Marksmanship +2D Elevated, Siege Jezzail Teams, Desert Wind 12", Homunculus 2-Gun Shoot, Fire Shield, Cloak & Thunderbolt 8" Move',
    checklist: [...IRON_SULTANATE_5E_CHECKLIST],
    tourSteps: IRON_SULTANATE_5E_TOUR_STEPS,
    buildState: buildIronSultanate5eBenchState,
  },
  {
    id: "new_antioch_5f",
    title: "New Antioch, Abyssinia, Prussia, Alba & Red Brigade Range (5F)",
    subtitle:
      'Turn 1 Act 1 • -2" Engineer Trench, Melt Armour & +4" Grenades, +3" Sniper Roof, Crucifix/Blessed Psalm/Shotel, Eire Cleric, Alba Lochaber Axe/Celtic Armour & Red Brigade Communicant/Guard Dog',
    checklist: [...NEW_ANTIOCH_5F_CHECKLIST],
    tourSteps: NEW_ANTIOCH_5F_TOUR_STEPS,
    buildState: buildNewAntioch5fBenchState,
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
    id: "heretic_5h",
    title: "Heretic Legions & Naval Raiders Range (5H)",
    subtitle:
      'Turn 1 Act 1 • -2" Trench & Cover Wall, +3" Witch Roof, Tank Palanquin, Barbed Wire Banshee, Knights of Avarice, Abyssal Marsh, Drowned Choir & Leviathan Shoal',
    checklist: [...HERETIC_5H_CHECKLIST],
    tourSteps: HERETIC_5H_TOUR_STEPS,
    buildState: buildHeretic5hBenchState,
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
  {
    id: "scenarios_v1_1",
    title: "⚔ Core Scenarios (8/12)",
    subtitle:
      'Per-Step Live Snapshots • I. Claim No Man\'s Land, II. Hunt for Heroes, III. Relic Hunt, VII. Supply Raid, VIII. From Below, IX. Fields of Glory, XI. The High Ground & XII. Great War',
    benchCategory: "scenarios",
    checklist: [...SCENARIOS_7D_CHECKLIST],
    tourSteps: SCENARIOS_7D_TOUR_STEPS,
    buildState: buildScenarios7dInitialBenchState,
  },
  {
    id: "fx_showcase",
    title: "🎬 Tactical Showcase — 2.5D & Grimdark FX Reel",
    subtitle:
      '8 Deterministic Showcase Takes • Hellfire Scatter, Left-Hand Path Blink, Light of Samael Ramp Push, +5" Spire Dive Splat & Crit CLEAVE, Flamethrower Cache, Black Grail Bio-Rush, Holy Shrapnel & FUMBLE, M.U.R.A.D. & Tormentor Chain',
    benchCategory: "showcase",
    preserveDeterministicSeeds: true,
    lockFullBoardCamera: true,
    checklist: [...FX_SHOWCASE_7F_CHECKLIST],
    tourSteps: FX_SHOWCASE_7F_TOUR_STEPS,
    buildState: buildFxShowcase7fInitialBenchState,
  },
  {
    id: "mechanics_v0_2",
    title: "⚙ v0.2 Tactical Mechanics",
    subtitle:
      '14 Per-Step Micro-Dioramas • FIRETEAM, 3D Ramp Knockback, SKIRMISHER Evade, Hit-Swaps, Black Grail Shield & Othismos, Turn Hijacks, Out-of-Activation Commands, Martyrdom, Goetic Grimoire, Sin Eater & Assassins of Alamut',
    benchCategory: "mechanics",
    checklist: [...MECHANICS_8B_CHECKLIST],
    tourSteps: MECHANICS_8B_TOUR_STEPS,
    buildState: buildMechanics8bInitialBenchState,
  },
];

export function listProvingGroundBenches(): readonly ProvingGroundBenchSpec[] {
  return PROVING_GROUND_BENCHES;
}

export function listFactionProvingGroundBenches(): readonly ProvingGroundBenchSpec[] {
  return PROVING_GROUND_BENCHES.filter(
    (b) => !b.benchCategory || b.benchCategory === "faction"
  );
}

export function getProvingGroundBench(
  id: string | null | undefined
): ProvingGroundBenchSpec | undefined {
  if (!id) return undefined;
  const norm = id.trim().toLowerCase();
  if (!norm) return undefined;
  return PROVING_GROUND_BENCHES.find((b) => b.id.toLowerCase() === norm);
}
