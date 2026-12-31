import { normalizeDegrees, roundCoord } from "../../../engine/geometry";
import { createBlankMatchState } from "../../../engine/state";
import type {
  DeploymentZone,
  MatchState,
  ScenarioMarker,
  ScenarioRuntimeState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../../../engine/types";
import { v1_0Ruleset } from "../index";
import { CLAIM_NO_MANS_LAND_SCENARIO } from "../scenarios/claimNoMansLand";
import {
  ensureSupplyRaidData,
  SUPPLY_RAID_CACHE_RADIUS_INCHES,
  SUPPLY_RAID_SCENARIO,
  syncSupplyRaidVisualsAndVp,
} from "../scenarios/supplyRaid";
import { THE_HIGH_GROUND_SCENARIO } from "../scenarios/theHighGround";
import type { RegisteredScenarioDescriptor } from "../scenarios/types";
import {
  buildCustomBenchUnitProfile,
  buildProvingGroundGuideLog,
  instantiateProvingGroundPrefab,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
  validateBenchRosterLoadouts,
  type CustomBenchUnitSpec,
  type ProvingGroundTourStep,
} from "./shared";

/* ============================================================================
 * Bench #9: Tactical Showcase — 2.5D & Grimdark FX Reel (`fx_showcase`)
 * 8 deterministic stations (`benchCategory: "showcase"`, `preserveDeterministicSeeds: true`)
 * Every station builds a `validateBenchRosterLoadouts`-clean `MatchState` snapshot
 * with pre-verified deterministic seeds so real v1.1 rule execution hits the exact
 * target spectacle on every take (0 random whiffs).
 * ========================================================================== */

export const FX_SHOWCASE_7F_CHECKLIST: readonly string[] = [
  '1. Hellfire Artillery Scatter — Base Court Sorcerer drains remote DEMONIC Sin wisps for 3-Sin Burning Inferno (Stage A outbound lob → Stage B SCATTER bounce → BLAST 3" hellfire + AP spikes).',
  '2. Void Space-Fold — Hunter of the Left-Hand Path implodes in 5 outside-in abyssalPlum warp rings and erupts onto a +3.0" flanking ruin deck (✦ TELEPORT).',
  '3. Searing Lance & Bastion Knockback — Pride Sorcerer (with mandatory Troop Flag) fires Light of Samael occult lance, slamming [YT1] flush into the +3.0" Ramped Earthwork Bastion face (blocked by terrain; North open_slope ramp rises 0" → +3.0").',
  '4. +5.0" Spire Diving Charge Splat → 12+ Crit CLEAVE — Part 1 leaps off a +5.0" High Ground spire on a failed Risky Diving Charge (⚠ FAIL + 💀 OoA); Part 2 lands a 12+ Critical Executioner\'s Axe CLEAVE kill.',
  '5. Flamethrower Cache Demolition — STRONG Mechanised Heavy Infantry torches and destroys a Supply Cache objective marker with a layered Heavy Flamethrower fire stream cone.',
  '6. Black Grail Bio-Rush — Part 1 Dirge Executor triggers Broken Crown (+1 ☣ INFECT spore burst) and slashes with Plague Blade; Part 2 unengaged Bereaved blasts Down target with Putrid Shotgun (blight + buckshotSpread) into OoA.',
  '7. Consecrated Bell-Shrapnel & Grenade FUMBLE — Part 1 War Prophet lobs a Holy Grenade (liturgical gold halo + bell-shrapnel splinters); Part 2 Trench Pilgrim rolls a deterministic 2 (FUMBLE) self-pop on Incendiary Grenades.',
  '8. Concussive Echoing Blast & Barbed Tormentor Chain Yank — Part 1 Brazen Bull M.U.R.A.D. Bombard triggers Echoing Blast secondary shockwave; Part 2 Court Hell Knight yanks a target up a +2.0" ledge with Tormentor Chain.',
];

// Curated pre-verified deterministic seeds (validated by tests/m7f5b-activation-replay-and-fx-showcase.test.ts)
export const FX_SHOWCASE_STATION_SEEDS = {
  s1HellfireScatter: 29,
  s2VoidSpaceFold: 7502,
  s3SearingLanceRamp: 1,
  s4SpireDiveCritCleave: 98,
  s5FlamethrowerCache: 7505,
  s6BlackGrailBioRush: 7,
  s7HolyShrapnelFumble: 51,
  s8MuradTormentorYank: 5,
} as const;

interface BuildShowcaseStationInput {
  stepKey: string;
  descriptor?: RegisteredScenarioDescriptor;
  seed: number;
  board?: { width: number; height: number };
  southFactionId: string;
  southRosterName: string;
  northFactionId: string;
  northRosterName: string;
  southUnits: CustomBenchUnitSpec[];
  northUnits: CustomBenchUnitSpec[];
  terrain: TerrainPiece[];
  scenarioMarkers?: ScenarioMarker[];
  allowlistedArmouryIds?: ReadonlySet<string>;
  note: string;
  configureScenarioState?: (
    state: MatchState,
    sc: ScenarioRuntimeState
  ) => void;
}

function unitIdFor(stepKey: string, side: Side, oneBasedIdx: number): string {
  return `pg_${stepKey}_${side}_${oneBasedIdx}`;
}

function buildShowcaseStationState(
  input: BuildShowcaseStationInput
): MatchState {
  const ruleset = v1_0Ruleset;
  const descriptor = input.descriptor ?? CLAIM_NO_MANS_LAND_SCENARIO;
  const board = input.board ?? { width: 36, height: 36 };
  const state = createBlankMatchState(ruleset, board);

  state.turn = 1;
  state.maxTurns = descriptor.maxTurns;
  state.activeSide = "south";
  state.activeActivation = null;
  state.pendingReaction = null;

  const southProfiles: UnitProfile[] = input.southUnits.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, input.stepKey, "south", idx, spec)
  );
  const northProfiles: UnitProfile[] = input.northUnits.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, input.stepKey, "north", idx, spec)
  );

  state.rosters = {
    south: {
      name: input.southRosterName,
      faction: input.southFactionId,
      profiles: southProfiles,
    },
    north: {
      name: input.northRosterName,
      faction: input.northFactionId,
      profiles: northProfiles,
    },
  };

  validateBenchRosterLoadouts(state, ruleset, input.stepKey, {
    allowlistedArmouryIds: input.allowlistedArmouryIds,
  });

  const dzDepth = 6;
  const deploymentZones: DeploymentZone[] = [
    {
      id: `pg_${input.stepKey}_dz_south`,
      side: "south",
      label: "South Deployment Zone",
      points: makeProvingGroundRectPoints(0, 0, board.width, dzDepth),
    },
    {
      id: `pg_${input.stepKey}_dz_north`,
      side: "north",
      label: "North Deployment Zone",
      points: makeProvingGroundRectPoints(
        0,
        board.height - dzDepth,
        board.width,
        board.height
      ),
    },
  ];
  state.deploymentZones = deploymentZones;
  state.terrain = input.terrain;
  state.scenarioMarkers = input.scenarioMarkers ?? [];

  const placedOrderUnitIds: string[] = [];
  const placeSide = (
    side: Side,
    specs: CustomBenchUnitSpec[],
    profiles: UnitProfile[]
  ): void => {
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      const prof = profiles[i];
      const cls = descriptor.classifyDeploymentUnit(state, ruleset, prof);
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
      state.units[prof.id] = {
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
      placedOrderUnitIds.push(prof.id);
    }
  };

  placeSide("south", input.southUnits, southProfiles);
  placeSide("north", input.northUnits, northProfiles);

  state.matchConfig = {
    scenarioId: descriptor.id,
    scenarioName: descriptor.name,
    seed: input.seed,
    archetype: descriptor.defaultArchetype,
    symmetry: "asymmetric",
    controllers: {
      south: "human",
      north: "human",
    },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: true,
  };

  const southCount = southProfiles.length;
  const northCount = northProfiles.length;
  const scenarioState: ScenarioRuntimeState = {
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
      infiltratorMode: descriptor.infiltratorMode ?? "normal",
      infiltratorBandInches: descriptor.infiltratorNormalBandInches ?? 6,
      placedOrderUnitIds,
    },
    startingMoraleCount: {
      south: southCount,
      north: northCount,
    },
    initiative: {
      turn: 1,
      standingCounts: {
        south: southCount,
        north: northCount,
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
    activeDeedIds: descriptor
      .resolveActiveGloriousDeeds(state, ruleset)
      .map((d) => d.id),
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };

  state.scenarioState = scenarioState;
  input.configureScenarioState?.(state, scenarioState);

  state.combatLog = buildProvingGroundGuideLog(
    "fx_showcase",
    FX_SHOWCASE_7F_CHECKLIST
  );
  state.note = input.note;
  return state;
}

/* ============================================================================
 * 8 Deterministic FX Showcase Station Builders
 * ========================================================================== */

// Station 1: Hellfire Artillery Scatter (Base Court, remote DEMONIC Sin wisps, 2-stage SCATTER)
function buildStation1HellfireScatter(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s1HellfireScatter
): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "fxs1_cover_mid",
      center: { x: 18.0, y: 18.6 },
      rotDeg: 0,
      label: "Forward Barricade",
    }),
    ...instantiateProvingGroundPrefab("shell_crater", {
      idPrefix: "fxs1_crater_w",
      center: { x: 12.5, y: 20.5 },
      rotDeg: 0,
      label: "Shell Crater",
    }),
    ...instantiateProvingGroundPrefab("shell_crater", {
      idPrefix: "fxs1_crater_e",
      center: { x: 23.5, y: 20.5 },
      rotDeg: 0,
      label: "Shell Crater",
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs1",
    seed,
    southFactionId: "fc_courtofthesevenheadedserpent",
    southRosterName: "Court of the Seven-Headed Serpent",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Garrison",
    terrain,
    southUnits: [
      {
        code: "SR1",
        name: "Sorcerer (3-Sin Burning Inferno)",
        modelId: "md_sorcerer",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_sword"],
        x: 18.0,
        y: 10.0,
        z: 0,
        rot: 0,
        markers: {},
      },
      {
        code: "YF1",
        name: "Yoke Fiend (DEMONIC Sin Donor W)",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_trenchclub"],
        x: 14.2,
        y: 9.2,
        z: 0,
        rot: 0,
        markers: { sin: 2 },
      },
      {
        code: "YF2",
        name: "Yoke Fiend (DEMONIC Sin Donor E)",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_trenchclub"],
        x: 21.8,
        y: 9.2,
        z: 0,
        rot: 0,
        markers: { sin: 2 },
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper (Center Target)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 22.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HT2",
        name: "Heretic Trooper (West Flank)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 16.0,
        y: 21.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HT3",
        name: "Heretic Trooper (East Flank)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 20.0,
        y: 21.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HT4",
        name: "Heretic Trooper (Rear Guard)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 24.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Showcase 1/8: Base Court Sorcerer drains 3 Sin from remote DEMONIC donors [YF1]/[YF2] for 3-Sin Burning Inferno — Stage A outbound lob → Stage B SCATTER bounce → BLAST 3" hellfire + AP spikes.',
  });
}

// Station 2: Void Space-Fold (`Left-Hand Path` -> `void_blink_swap` onto +3.0" flanking ruin deck)
function buildStation2VoidSpaceFold(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s2VoidSpaceFold
): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "fxs2_start_cover",
      center: { x: 11.5, y: 13.8 },
      rotDeg: 0,
      label: "Staging Barricade",
    }),
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "fxs2_elev_ruin",
      center: { x: 20.0, y: 20.0 },
      rotDeg: 0,
      label: "Flanking Sanctum (+3.0\")",
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs2",
    seed,
    southFactionId: "fc_courtofthesevenheadedserpent",
    southRosterName: "Court of the Seven-Headed Serpent",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Outpost",
    terrain,
    southUnits: [
      {
        code: "HN1",
        name: "Hunter of the Left-Hand Path",
        modelId: "md_hunterofthelefthandpath",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_bowoflethe"],
        x: 11.5,
        y: 12.0,
        z: 0,
        rot: 45,
        markers: { sin: 2 },
      },
    ],
    northUnits: [
      {
        code: "YT1",
        name: "Yeoman Sentry",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 24.5,
        y: 23.0,
        z: 0,
        rot: 225,
      },
    ],
    note: 'Showcase 2/8: Hunter of the Left-Hand Path folds space (3 outside-in abyssalPlum warp rings → 3 inside-out eruption rings + ✦ TELEPORT) onto the +3.0" flanking ruin deck.',
  });
}

// Station 3: Searing Lance & Bastion Knockback (`Light of Samael` + Pride mandatory Troop Flag + `Ramped Earthwork Bastion`)
function buildStation3SearingLanceRamp(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s3SearingLanceRamp
): MatchState {
  const terrain: TerrainPiece[] = [
    makeProvingGroundCustomPiece({
      id: "fxs3_earthwork_crest",
      label: 'Earthwork Crest (+3.0")',
      presetId: "earthwork",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "cover", "raised_ground"],
      partRole: "floor",
      compoundId: "fxs3_ramp_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      points: makeProvingGroundRectPoints(14.5, 16.8, 21.5, 18.6),
    }),
    makeProvingGroundCustomPiece({
      id: "fxs3_earthwork_ramp",
      label: 'Earthwork Approach Ramp (+3.0" Open Slope)',
      presetId: "ramp",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["slope", "ramp", "elevated"],
      partRole: "floor",
      compoundId: "fxs3_ramp_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      points: makeProvingGroundRectPoints(14.5, 18.6, 21.5, 20.4),
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs3",
    seed,
    southFactionId: "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
    southRosterName: "High Cathedra of Pride",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Vanguard",
    terrain,
    southUnits: [
      {
        code: "SR2",
        name: "Pride Sorcerer (Light of Samael)",
        modelId: "md_sorcerer",
        factionId: "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
        equipmentIds: ["eq_troopflag"],
        upgradeIds: ["up_goetic_pride_lightofsamael"],
        x: 18.0,
        y: 10.5,
        z: 0,
        rot: 0,
        markers: { sin: 2 },
      },
    ],
    northUnits: [
      {
        code: "YT1",
        name: "Yeoman (Bastion Foot)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_standardarmour"],
        x: 18.0,
        y: 15.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Showcase 3/8: High Cathedra of Pride Sorcerer (with mandatory Troop Flag) fires Light of Samael occult lance, slamming [YT1] flush into the +3.0" Ramped Earthwork Bastion face (North open_slope ramp rises 0" → +3.0").',
  });
}

// Station 4: +5.0" Spire Diving Charge Splat → 12+ Crit CLEAVE (followUp 2-part)
function buildStation4SpireDiveCritCleave(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s4SpireDiveCritCleave
): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("high_ground_fortified_butte_5", {
      idPrefix: "fxs4_spire",
      center: { x: 18.0, y: 17.5 },
      rotDeg: 0,
      label: 'High Ground Spire (+5.0")',
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs4",
    descriptor: THE_HIGH_GROUND_SCENARIO,
    seed,
    southFactionId: "fc_hereticlegion",
    southRosterName: "Heretic Assault Detachment",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Defenders",
    terrain,
    southUnits: [
      {
        code: "DV1",
        name: 'Heretic Trooper (+5.0" Diver)',
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
        x: 18.0,
        y: 17.5,
        z: 5.0,
        rot: 0,
      },
      {
        code: "AN1",
        name: "Anointed (Executioner's Axe)",
        modelId: "md_anointedheavyinfantry",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_executionersaxe"],
        x: 13.0,
        y: 21.8,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "YT1",
        name: "Yeoman (Below Spire)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 21.3,
        z: 0,
        rot: 180,
      },
      {
        code: "YT2",
        name: "Yeoman (Engaged w/ Anointed)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_trenchclub"],
        x: 13.0,
        y: 23.1,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Showcase 4/8: Part 1 leaps off the +5.0" High Ground spire on a failed Risky Diving Charge (⚠ FAIL + 💀 OoA splat); Part 2 lands a deterministic 12+ Critical Executioner\'s Axe CLEAVE kill.',
  });
}

// Station 5: Flamethrower Cache Demolition (`SUPPLY_RAID_SCENARIO`, `Heavy Flamethrower` -> `Supply Cache`)
function buildStation5FlamethrowerCache(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s5FlamethrowerCache
): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "fxs5_barricade",
      center: { x: 14.5, y: 18.0 },
      rotDeg: 90,
      label: "Depot Barricade",
    }),
    ...instantiateProvingGroundPrefab("shell_crater", {
      idPrefix: "fxs5_crater",
      center: { x: 22.0, y: 19.0 },
      rotDeg: 0,
      label: "Depot Crater",
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs5",
    descriptor: SUPPLY_RAID_SCENARIO,
    seed,
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Demolition Team",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Supply Guard",
    terrain,
    southUnits: [
      {
        code: "MHI",
        name: "Mechanised Heavy (Heavy Flamethrower)",
        modelId: "md_mechanisedheavyinfantry",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_heavyflamethrower", "eq_trenchclub"],
        x: 18.0,
        y: 13.2,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Depot Sentry",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 24.0,
        y: 25.0,
        z: 0,
        rot: 180,
      },
    ],
    note: "Showcase 5/8: STRONG Mechanised Heavy Infantry torches 📦 CACHE 1 with a layered Heavy Flamethrower stream cone, demolishing the Supply Cache objective.",
    configureScenarioState: (state) => {
      const data = ensureSupplyRaidData(state, v1_0Ruleset);
      data.attackerSide = "south";
      data.defenderSide = "north";
      data.rolesWereTied = false;
      data.caches = [
        {
          id: "sr_cache_1",
          number: 1,
          label: "Supply Cache 1",
          x: 18.0,
          y: 19.5,
          z: 0,
          radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES,
          placedBySide: "north",
          intact: true,
        },
        {
          id: "sr_cache_2",
          number: 2,
          label: "Supply Cache 2",
          x: 26.0,
          y: 20.5,
          z: 0,
          radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES,
          placedBySide: "south",
          intact: true,
        },
      ];
      syncSupplyRaidVisualsAndVp(state);
    },
  });
}

// Station 6: Black Grail Bio-Rush (Dirge Executor Broken Crown + Plague Blade -> unengaged Bereaved Putrid Shotgun into Down target)
function buildStation6BlackGrailBioRush(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s6BlackGrailBioRush
): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("mustard_gas_bog", {
      idPrefix: "fxs6_bog",
      center: { x: 18.0, y: 23.0 },
      rotDeg: 0,
      label: "Blighted Bog",
    }),
    ...instantiateProvingGroundPrefab("ruined_stone_wall", {
      idPrefix: "fxs6_wall",
      center: { x: 11.5, y: 18.5 },
      rotDeg: 90,
      label: "Ruined Parapet",
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs6",
    seed,
    southFactionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
    southRosterName: "Dirge of the Lost Hegemon",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Line",
    allowlistedArmouryIds: new Set(["eq_brokencrown"]),
    terrain,
    southUnits: [
      {
        code: "EX",
        name: "Executor (Broken Crown + Plague Blade)",
        modelId: "md_plagueknight",
        factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
        equipmentIds: ["eq_brokencrown", "eq_standardarmour", "eq_plagueblade"],
        x: 15.0,
        y: 17.5,
        z: 0,
        rot: 0,
      },
      {
        code: "BR",
        name: "Bereaved (Putrid Shotgun)",
        modelId: "md_grailthrall_bereaved",
        factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
        equipmentIds: ["eq_putridshotgun"],
        x: 21.5,
        y: 14.5,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "YT1",
        name: "Yeoman (Adjacent to Broken Crown)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_trenchclub"],
        x: 15.0,
        y: 18.85,
        z: 0,
        rot: 180,
      },
      {
        code: "YT2",
        name: "Down Yeoman (3 Markers — Bloodbath Ready)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 21.5,
        y: 19.5,
        z: 0,
        rot: 180,
        flags: ["down"],
        markers: { blood: 2, infection: 1 },
      },
    ],
    note: "Showcase 6/8: Part 1 Dirge Executor triggers Broken Crown (+1 ☣ INFECT spore burst) and slashes with Plague Blade; Part 2 unengaged Bereaved blasts Down [YT2] with Putrid Shotgun (blight + buckshotSpread) into OoA.",
  });
}

// Station 7: Consecrated Bell-Shrapnel & Grenade FUMBLE (followUp 2-part)
function buildStation7HolyShrapnelFumble(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s7HolyShrapnelFumble
): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "fxs7_trench_wall",
      center: { x: 18.0, y: 15.2 },
      rotDeg: 0,
      label: "Pilgrim Parapet",
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs7",
    seed,
    southFactionId: "fc_trenchpilgrim",
    southRosterName: "Trench Pilgrim Procession",
    northFactionId: "fc_cultoftheblackgrail",
    northRosterName: "Black Grail Horde",
    terrain,
    southUnits: [
      {
        code: "WP",
        name: "War Prophet (Holy Grenade)",
        modelId: "md_warprophet",
        factionId: "fc_trenchpilgrim",
        equipmentIds: ["eq_holygrenade", "eq_trenchclub"],
        x: 15.5,
        y: 13.5,
        z: 0,
        rot: 0,
      },
      {
        code: "TP2",
        name: "Trench Pilgrim (Incendiary FUMBLE)",
        modelId: "md_trenchpilgrim",
        factionId: "fc_trenchpilgrim",
        equipmentIds: ["eq_incendiarygrenades", "eq_trenchclub"],
        x: 22.0,
        y: 13.5,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "GT1",
        name: "Grail Thrall (Center)",
        modelId: "md_grailthrall",
        factionId: "fc_cultoftheblackgrail",
        equipmentIds: [],
        x: 15.5,
        y: 20.0,
        z: 0,
        rot: 180,
      },
      {
        code: "GT2",
        name: "Grail Thrall (Flank)",
        modelId: "md_grailthrall",
        factionId: "fc_cultoftheblackgrail",
        equipmentIds: [],
        x: 14.0,
        y: 20.6,
        z: 0,
        rot: 180,
      },
      {
        code: "GT3",
        name: "Grail Thrall (East)",
        modelId: "md_grailthrall",
        factionId: "fc_cultoftheblackgrail",
        equipmentIds: [],
        x: 22.0,
        y: 20.0,
        z: 0,
        rot: 180,
      },
    ],
    note: "Showcase 7/8: Part 1 War Prophet lobs a Holy Grenade (liturgical gold halo + bell-shrapnel splinters vs BLACK GRAIL); Part 2 Trench Pilgrim rolls a deterministic 2 (FUMBLE) self-pop on Incendiary Grenades.",
  });
}

// Station 8: Concussive Echoing Blast & Barbed Tormentor Chain Yank (followUp 2-part)
function buildStation8MuradTormentorYank(
  seed: number = FX_SHOWCASE_STATION_SEEDS.s8MuradTormentorYank
): MatchState {
  const terrain: TerrainPiece[] = [
    makeProvingGroundCustomPiece({
      id: "fxs8_chain_ledge",
      label: 'Bastion Ledge (+2.0")',
      presetId: "earthwork",
      floorZ: 2.0,
      blockingZ: 2.0,
      tags: ["elevated", "cover", "raised_ground"],
      partRole: "floor",
      points: makeProvingGroundRectPoints(20.5, 21.0, 26.5, 25.5),
    }),
    ...instantiateProvingGroundPrefab("shell_crater", {
      idPrefix: "fxs8_crater",
      center: { x: 9.5, y: 17.5 },
      rotDeg: 0,
      label: "Artillery Crater",
    }),
  ];

  return buildShowcaseStationState({
    stepKey: "fxs8",
    seed,
    southFactionId: "fc_ironsultanate",
    southRosterName: "Iron Sultanate Battery",
    northFactionId: "fc_courtofthesevenheadedserpent",
    northRosterName: "Court Vanguard",
    terrain,
    southUnits: [
      {
        code: "BB",
        name: "Brazen Bull (M.U.R.A.D. Bombard)",
        modelId: "md_brazenbull",
        factionId: "fc_ironsultanate",
        equipmentIds: ["eq_muradbombard"],
        x: 14.0,
        y: 11.0,
        z: 0,
        rot: 0,
      },
      {
        code: "AZ1",
        name: "Azeb (Tormentor Chain Target)",
        modelId: "md_azeb",
        factionId: "fc_ironsultanate",
        equipmentIds: ["eq_jezzail"],
        x: 23.5,
        y: 15.0,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "YF1",
        name: "Yoke Fiend (Direct Hit Target)",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_trenchclub"],
        x: 14.0,
        y: 22.0,
        z: 0,
        rot: 180,
      },
      {
        code: "YF2",
        name: "Yoke Fiend (Echoing Blast Splash W)",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_trenchclub"],
        x: 12.2,
        y: 22.4,
        z: 0,
        rot: 180,
      },
      {
        code: "YF3",
        name: "Yoke Fiend (Echoing Blast Splash E)",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_trenchclub"],
        x: 15.8,
        y: 22.4,
        z: 0,
        rot: 180,
      },
      {
        code: "HK1",
        name: 'Hell Knight (+2.0" Ledge Tormentor Chain)',
        modelId: "md_hellknight",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_tormentorchain", "eq_trenchclub"],
        x: 23.5,
        y: 22.8,
        z: 2.0,
        rot: 180,
      },
    ],
    note: 'Showcase 8/8: Part 1 Brazen Bull fires M.U.R.A.D. Bombard (concussive HE + Echoing Blast splash Down); Part 2 Hell Knight snaps a barbed Tormentor Chain yanking [AZ1] up onto the +2.0" ledge.',
  });
}

/* ============================================================================
 * Curated 8-Station Tour Steps
 * ========================================================================== */

export const FX_SHOWCASE_7F_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "fx_s1_hellfire_scatter",
    subfactionGroup: "1. Hellfire Artillery Scatter",
    stationLabel: "Station 1",
    title: "Hellfire Artillery Scatter",
    expect:
      'Remote DEMONIC Sin wisps → 3-Sin Burning Inferno lob → 2-stage SCATTER hop → BLAST 3" hellfire + AP spikes',
    actorId: unitIdFor("fxs1", "south", 1),
    focusTargetId: unitIdFor("fxs1", "north", 1),
    interactiveMultiStep: true,
    buildStepState: (seed) =>
      buildStation1HellfireScatter(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s1HellfireScatter
      ),
    kind: {
      type: "spell",
      spellId: "up_goetic_burninginferno",
      targetId: unitIdFor("fxs1", "north", 1),
      sinTier: 3,
    },
  },
  {
    id: "fx_s2_void_space_fold",
    subfactionGroup: "2. Void Space-Fold",
    stationLabel: "Station 2",
    title: "Void Space-Fold",
    expect:
      'Hunter of the Left-Hand Path implodes in 3 outside-in warp rings & erupts onto +3.0" flanking ruin deck (✦ TELEPORT)',
    actorId: unitIdFor("fxs2", "south", 1),
    focusPoint: { x: 15.8, y: 15.5 },
    buildStepState: (seed) =>
      buildStation2VoidSpaceFold(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s2VoidSpaceFold
      ),
    kind: {
      type: "spell",
      spellId: "up_lefthandpath",
      destination: { x: 18.0, y: 19.0, z: 3.0 },
    },
  },
  {
    id: "fx_s3_searing_lance_ramp",
    subfactionGroup: "3. Searing Lance & Ramp Knockback",
    stationLabel: "Station 3",
    title: "Searing Lance & Ramp Knockback",
    expect:
      'Light of Samael occult beam slams [YT1] flush into the +3.0" Ramped Earthwork Bastion face (stopped by terrain)',
    actorId: unitIdFor("fxs3", "south", 1),
    focusTargetId: unitIdFor("fxs3", "north", 1),
    buildStepState: (seed) =>
      buildStation3SearingLanceRamp(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s3SearingLanceRamp
      ),
    kind: {
      type: "spell",
      spellId: "up_goetic_pride_lightofsamael",
      targetId: unitIdFor("fxs3", "north", 1),
    },
  },
  {
    id: "fx_s4_spire_dive_crit_cleave",
    subfactionGroup: '4. +5.0" Spire Dive Splat → 12+ Crit CLEAVE',
    stationLabel: "Station 4",
    title: '+5.0" Spire Diving Charge Splat → 12+ Crit CLEAVE',
    expect:
      'Part 1 fails Risky +5.0" Diving Charge (⚠ FAIL + 💀 OoA); Part 2 lands 12+ Critical Executioner\'s Axe CLEAVE kill',
    actorId: unitIdFor("fxs4", "south", 1),
    focusTargetId: unitIdFor("fxs4", "north", 1),
    buildStepState: (seed) =>
      buildStation4SpireDiveCritCleave(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s4SpireDiveCritCleave
      ),
    kind: {
      type: "stage_move",
      mode: "charge",
      chargeTargetId: unitIdFor("fxs4", "north", 1),
      destination: { x: 18.0, y: 20.1, z: 0 },
    },
    followUp: {
      actorId: unitIdFor("fxs4", "south", 2),
      label: "12+ Crit Executioner's Axe [YT2]",
      kind: {
        type: "melee",
        weaponId: "eq_executionersaxe",
        targetId: unitIdFor("fxs4", "north", 2),
      },
    },
  },
  {
    id: "fx_s5_flamethrower_cache",
    subfactionGroup: "5. Flamethrower Cache Demolition",
    stationLabel: "Station 5",
    title: "Flamethrower Cache Demolition",
    expect:
      "Layered Heavy Flamethrower fire stream cone torches & destroys 📦 CACHE 1 (scenario_hazard_fx)",
    actorId: unitIdFor("fxs5", "south", 1),
    focusPoint: { x: 18.0, y: 16.5 },
    buildStepState: (seed) =>
      buildStation5FlamethrowerCache(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s5FlamethrowerCache
      ),
    kind: {
      type: "shoot",
      weaponId: "eq_heavyflamethrower",
      targetScenarioMarkerId: "sr_cache_1",
    },
  },
  {
    id: "fx_s6_black_grail_bio_rush",
    subfactionGroup: "6. Black Grail Bio-Rush",
    stationLabel: "Station 6",
    title: "Black Grail Bio-Rush",
    expect:
      "Part 1 Broken Crown (+1 ☣ INFECT spore burst) + Plague Blade; Part 2 Bereaved Putrid Shotgun (blight + buckshotSpread) OoA",
    actorId: unitIdFor("fxs6", "south", 1),
    focusPoint: { x: 18.2, y: 17.8 },
    buildStepState: (seed) =>
      buildStation6BlackGrailBioRush(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s6BlackGrailBioRush
      ),
    kind: {
      type: "melee",
      weaponId: "eq_plagueblade",
      targetId: unitIdFor("fxs6", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("fxs6", "south", 2),
      label: "Putrid Shotgun [YT2]",
      kind: {
        type: "shoot",
        weaponId: "eq_putridshotgun",
        targetId: unitIdFor("fxs6", "north", 2),
      },
    },
  },
  {
    id: "fx_s7_holy_shrapnel_and_fumble",
    subfactionGroup: "7. Consecrated Shrapnel & Grenade FUMBLE",
    stationLabel: "Station 7",
    title: "Consecrated Bell-Shrapnel & Grenade FUMBLE",
    expect:
      "Part 1 Holy Grenade liturgical halo + golden bell-shrapnel; Part 2 deterministic 2 (FUMBLE) self-pop on Incendiary Grenades",
    actorId: unitIdFor("fxs7", "south", 1),
    focusPoint: { x: 18.8, y: 17.0 },
    buildStepState: (seed) =>
      buildStation7HolyShrapnelFumble(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s7HolyShrapnelFumble
      ),
    kind: {
      type: "shoot",
      weaponId: "eq_holygrenade",
      targetId: unitIdFor("fxs7", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("fxs7", "south", 2),
      label: "Incendiary Grenades FUMBLE [GT3]",
      kind: {
        type: "shoot",
        weaponId: "eq_incendiarygrenades",
        targetId: unitIdFor("fxs7", "north", 3),
      },
    },
  },
  {
    id: "fx_s8_murad_and_tormentor_yank",
    subfactionGroup: "8. Echoing Blast & Tormentor Chain Yank",
    stationLabel: "Station 8",
    title: "Concussive Echoing Blast & Barbed Tormentor Chain Yank",
    expect:
      'Part 1 M.U.R.A.D. Bombard concussive HE + Echoing Blast Down splash; Part 2 Tormentor Chain yanks [AZ1] up onto +2.0" ledge',
    actorId: unitIdFor("fxs8", "south", 1),
    focusPoint: { x: 18.8, y: 18.0 },
    buildStepState: (seed) =>
      buildStation8MuradTormentorYank(
        seed ?? FX_SHOWCASE_STATION_SEEDS.s8MuradTormentorYank
      ),
    kind: {
      type: "shoot",
      weaponId: "eq_muradbombard",
      targetId: unitIdFor("fxs8", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("fxs8", "north", 4),
      label: "Tormentor Chain Yank [AZ1]",
      kind: {
        type: "shoot",
        weaponId: "eq_tormentorchain",
        targetId: unitIdFor("fxs8", "south", 2),
      },
    },
  },
];

export function buildFxShowcase7fInitialBenchState(): MatchState {
  return buildStation1HellfireScatter(
    FX_SHOWCASE_STATION_SEEDS.s1HellfireScatter
  );
}
