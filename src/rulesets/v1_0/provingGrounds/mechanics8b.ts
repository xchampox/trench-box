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
import { FROM_BELOW_SCENARIO } from "../scenarios/fromBelow";
import type { RegisteredScenarioDescriptor } from "../scenarios/types";
import {
  buildCustomBenchUnitProfile,
  buildProvingGroundGuideLog,
  linkCustomBenchFireteamStates,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
  validateBenchRosterLoadouts,
  type CustomBenchUnitSpec,
  type ProvingGroundTourStep,
} from "./shared";

/* ============================================================================
 * Bench #10: v0.2 Tactical Mechanics (`mechanics_v0_2`)
 * 14 deterministic per-step micro-diorama stations across 5 groups covering
 * M8A (FIRETEAM + Forced Knockback / 3D Ramps) & M8B (Interrupts, Hijacks,
 * Goetic Grimoire, Sin Eater & Assassins of Alamut Timeline Suite).
 * ========================================================================== */

export const MECHANICS_8B_CHECKLIST: readonly string[] = [
  "1. New Antioch Fireteam & Concentrated Attack — Pre-linked Lieutenant + Shocktrooper pair with persistent #cbt-joint-partner-bar / B switch, partner locator, and 3-Blood standing Bloodbath at the 2-Marker floor.",
  "2. Faithful Followers & Cross-Partner Movement Closure — Trench Pilgrim + adjacent Mendelist Ammo Monk (<=1.0\") joint pre-start, Ammunition Sacrament, and independent_carry_on closure.",
  "3. Linear Knockback, Low-Toe open_slope Wedge & 3.0\" Ledge Drop — Brazen Bull Mobile Sultanate Grand Cannon pushing a target up an open_slope ramp and off a +3.0\" ledge alongside a Witchburner immunity model.",
  "4. Radial Splash Knockback into Scenario VIII Ichor Pit — Sea Hag Infernal Bomb radial push shoving a target into an ichor_pit for Volatile Reaction.",
  "5. SKIRMISHER D3\" Evade -> Mandatory Interposing Enemy Redirect — Declare Charge on an unengaged SKIRMISHER Azeb evading behind a Janissary ally to trigger Rulebook p. 27 redirect.",
  "6. Hit-Swaps (Bodyguard & BLAST Hag-First Cadre of Flesh) + Sacrificial Lamb — War Prophet (Sacrificial Lamb) + Communicant Bodyguard vs Matagot Hag (<=3.0\" Ravenous) BLAST Hag-first Cadre of Flesh.",
  "7. Black Grail Shield Contest, Piece of Silver [6] & Observer Eye of God — Silahdar Jezzail vs Plague Knight Black Grail Shield pre-shot contest with Piece of Silver (3/3) and Observer Eye of God.",
  "8. Brazen Bull Iron Wall Kalkan & Othismos Wall-Slam — Brazen Bull Othismos ACTION shoving a Grail Thrall into a >0.5\" Masonry Wall for immediate wall-slam Injury.",
  "9. Hold Your Fire!, Voice of God & Iscariot's Rope Unsummon — Turn-order lock, Observer friendly back-to-back chain, and between-action [Unsummon] chip.",
  "10. Out-of-Activation Commands (Slavemaster / Ruinous Gospel) & Puppet Master Ray — 18\" Yoke Fiend Slavemaster command via ✦ Spell drawer and Heretic Priest Puppet Master D6\" directional ray.",
  "11. Whip of God Morale Banking & Writ of Absolution Martyrdom Detonation — Castigator friendly melee kill banking +1D Morale + 8.0\" Words of Absolution 3.0\" SHRAPNEL blast.",
  "12. Unified Goetic Grimoire, Brand of Moloch & Goetic Portal — Sorcerer Infanticide FREE [MAX], Koraktor ✦ Spell drawer (Coveted Position / Exquisite Pain), and Goetic Warlock 6\" Portal <=32mm ledge abduction.",
  "13. Sin Eater Stomach Lifecycle — Devour the Guilty -> off-board stowed SIN donor -> Purge ACTION ledge-drop Fall.",
  "14. Assassins of Alamut Timeline Suite — Pre-linked Killing Squad (MA1+SA1), Master Assassin Bow of Alamut 40\" Temporal Slipstream blink, Sultanate Assassin Temporal Assassin split & Time Slip 6.0\" dodge blink.",
];

export const MECHANICS_8B_STATION_SEEDS = {
  s1FireteamConcentrated: 8422,
  s2FaithfulFollowers: 8402,
  s3RampKnockbackLedge: 8403,
  s4IchorPitRadialPush: 8404,
  s5SkirmisherRedirect: 8405,
  s6HitSwapsBlastHag: 8406,
  s7ShieldSilverEye: 8407,
  s8OthismosWallSlam: 8408,
  s9HijacksAndRope: 8409,
  s10OutOfActCommands: 8410,
  s11WhipAndMartyrdom: 8411,
  s12GrimoireBrandPortal: 8412,
  s13SinEaterStomach: 8414,
  s14AlamutTimelineSuite: 8415,
} as const;

interface BuildMechanicsStationInput {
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
  sidePools?: { south?: Record<string, number>; north?: Record<string, number> };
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

function buildMechanicsStationState(
  input: BuildMechanicsStationInput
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
  const placeList = (side: Side, specs: CustomBenchUnitSpec[]) => {
    const profs = state.rosters[side].profiles;
    specs.forEach((spec, idx) => {
      const p = profs[idx];
      if (!p) return;
      const cls = descriptor.classifyDeploymentUnit(state, ruleset, p);
      const mergedMarkers: Record<string, number> = {
        ...(cls.initialMarkers ?? {}),
        ...(spec.markers ?? {}),
      };
      const cleanMarkers: Record<string, number> = {};
      for (const [k, v] of Object.entries(mergedMarkers)) {
        if (typeof v === "number" && v > 0) cleanMarkers[k] = Math.round(v);
      }
      state.units[p.id] = {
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
      placedOrderUnitIds.push(p.id);
    });
  };
  placeList("south", input.southUnits);
  placeList("north", input.northUnits);
  linkCustomBenchFireteamStates(state, "south");
  linkCustomBenchFireteamStates(state, "north");

  if (input.sidePools?.south) {
    state.sidePools.south = { ...state.sidePools.south, ...input.sidePools.south };
  }
  if (input.sidePools?.north) {
    state.sidePools.north = { ...state.sidePools.north, ...input.sidePools.north };
  }

  state.matchConfig = {
    scenarioId: descriptor.id,
    scenarioName: descriptor.name,
    seed: input.seed,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: true,
  };

  const southCount = southProfiles.length;
  const northCount = northProfiles.length;
  const sc: ScenarioRuntimeState = {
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
    startingMoraleCount: { south: southCount, north: northCount },
    initiative: {
      turn: 1,
      standingCounts: { south: southCount, north: northCount },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: false,
      morpheanMindDecided: true,
      morpheanMindGivenBySide: null,
      morpheanMindLockedUnitId: null,
      pendingStartOfTurnTasks: [],
      decisionMade: true,
      firstActivationSide: "south",
    },
    sideFirstActivationTaken: { south: false, north: false },
    activeDeedIds: [],
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  input.configureScenarioState?.(state, sc);
  state.scenarioState = sc;
  state.combatLog = buildProvingGroundGuideLog("mechanics_v0_2", MECHANICS_8B_CHECKLIST);
  state.note = input.note;
  return state;
}

/* ============================================================================
 * 12 Per-Step Micro-Diorama Builders Across 5 Groups
 * ========================================================================== */

function buildStep1FireteamState(seed: number = MECHANICS_8B_STATION_SEEDS.s1FireteamConcentrated): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s1",
    seed,
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Strike Team",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Garrison",
    southUnits: [
      {
        code: "LT1",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_submachinegun"],
        x: 15.5,
        y: 13.0,
        fireteamId: "ft_1",
        fireteamKind: "warband",
      },
      {
        code: "ST1",
        name: "Shocktrooper",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 19.5,
        y: 13.0,
        fireteamId: "ft_1",
        fireteamKind: "warband",
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_standardarmour"],
        x: 17.5,
        y: 21.0,
        markers: { blood: 3 },
      },
    ],
    terrain: [],
    note: "Station 1: New Antioch Fireteam & Concentrated Attack (3-Blood standing Bloodbath).",
  });
}

function buildStep2FaithfulFollowersState(seed: number = MECHANICS_8B_STATION_SEEDS.s2FaithfulFollowers): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s2",
    seed,
    southFactionId: "fc_trenchpilgrim",
    southRosterName: "Pilgrim Procession",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Outpost",
    southUnits: [
      {
        code: "TP1",
        name: "Trench Pilgrim",
        modelId: "md_trenchpilgrim",
        factionId: "fc_trenchpilgrim",
        equipmentIds: ["eq_boltactionrifle"],
        x: 17.0,
        y: 13.0,
      },
      {
        code: "AM1",
        name: "Mendelist Ammo Monk",
        modelId: "md_mendelistammomonk",
        factionId: "fc_trenchpilgrim",
        equipmentIds: [],
        x: 18.6,
        y: 13.0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 17.5,
        y: 22.0,
      },
    ],
    terrain: [],
    note: "Station 2: Faithful Followers (<=1\" dynamic joint activation) & Ammunition Sacrament.",
  });
}

function buildStep3RampKnockbackState(seed: number = MECHANICS_8B_STATION_SEEDS.s3RampKnockbackLedge): MatchState {
  const terrain: TerrainPiece[] = [
    {
      ...makeProvingGroundCustomPiece({
        id: "m8b_s3_ramp",
        label: "Earthwork Approach Ramp",
        presetId: "ramp",
        floorZ: 3.0,
        blockingZ: 3.0,
        tags: ["slope", "ramp", "elevated"],
        points: makeProvingGroundRectPoints(14.5, 19.2, 21.5, 22.5),
      }),
      compoundId: "m8b_s3_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      partRole: "bank",
    },
    {
      ...makeProvingGroundCustomPiece({
        id: "m8b_s3_deck",
        label: '+3.0" Bastion Plateau',
        presetId: "raised_platform",
        floorZ: 3.0,
        blockingZ: 3.0,
        tags: ["elevated"],
        points: makeProvingGroundRectPoints(14.5, 22.5, 21.5, 26.0),
      }),
      compoundId: "m8b_s3_bastion",
      compoundLabel: "Ramped Earthwork Bastion",
      partRole: "floor",
    },
  ];
  return buildMechanicsStationState({
    stepKey: "m8b_s3",
    seed,
    southFactionId: "fc_ironsultanate_fv_defendersoftheironwall",
    southRosterName: "Iron Wall Battery",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Vanguard",
    southUnits: [
      {
        code: "BB1",
        name: "Brazen Bull",
        modelId: "md_brazenbull",
        factionId: "fc_ironsultanate_fv_defendersoftheironwall",
        equipmentIds: ["eq_mobilesultanategrandcannon"],
        x: 18.0,
        y: 12.5,
      },
    ],
    northUnits: [
      {
        code: "YM1",
        name: "Yeoman",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 18.2,
        z: 0,
      },
      {
        code: "WB1",
        name: "Witchburner",
        modelId: "md_witchburner",
        factionId: "fc_newantioch",
        equipmentIds: [],
        x: 24.0,
        y: 19.5,
      },
    ],
    terrain,
    note: 'Station 3: Mobile Grand Cannon knockback up an open_slope ramp & off +3.0" ledge + Witchburner immunity.',
  });
}

function buildStep4IchorPitKnockbackState(seed: number = MECHANICS_8B_STATION_SEEDS.s4IchorPitRadialPush): MatchState {
  const terrain: TerrainPiece[] = [
    makeProvingGroundCustomPiece({
      id: "m8b_s4_pit",
      label: "Ichor Pit",
      presetId: "ichor_pit",
      floorZ: 0,
      blockingZ: 0,
      tags: ["difficult", "ichor_pit", "indestructible"],
      points: makeProvingGroundRectPoints(16.0, 21.0, 20.0, 25.0),
    }),
  ];
  return buildMechanicsStationState({
    stepKey: "m8b_s4",
    descriptor: FROM_BELOW_SCENARIO,
    seed,
    southFactionId: "fc_hereticlegion_fv_hereticnavalraiders",
    southRosterName: "Naval Raiders",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Scouts",
    southUnits: [
      {
        code: "SH1",
        name: "Sea Hag",
        modelId: "md_seahag",
        factionId: "fc_hereticlegion_fv_hereticnavalraiders",
        equipmentIds: ["eq_infernalbomb"],
        x: 18.0,
        y: 12.0,
      },
    ],
    northUnits: [
      {
        code: "YM1",
        name: "Yeoman",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 19.5,
      },
    ],
    terrain,
    note: "Station 4: Sea Hag Infernal Bomb radial knockback into Scenario VIII Ichor Pit.",
  });
}

function buildStep5SkirmisherRedirectState(seed: number = MECHANICS_8B_STATION_SEEDS.s5SkirmisherRedirect): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s5",
    seed,
    southFactionId: "fc_hereticlegion",
    southRosterName: "Heretic Assault",
    northFactionId: "fc_ironsultanate",
    northRosterName: "Sultanate Skirmish Line",
    southUnits: [
      {
        code: "HP1",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_sword"],
        x: 18.0,
        y: 13.0,
      },
    ],
    northUnits: [
      {
        code: "AZ1",
        name: "Azeb Skirmisher",
        modelId: "md_azeb",
        factionId: "fc_ironsultanate",
        equipmentIds: ["eq_jezzail"],
        upgradeIds: ["ab_lightskirmishers"],
        x: 18.0,
        y: 19.5,
      },
      {
        code: "JN1",
        name: "Janissary Screen",
        modelId: "md_janissaries",
        factionId: "fc_ironsultanate",
        equipmentIds: ["eq_jezzail"],
        x: 20.0,
        y: 20.2,
      },
    ],
    terrain: [],
    note: 'Station 5: SKIRMISHER D3" Evade behind friendly screen -> mandatory Interposing Enemy redirect.',
  });
}

function buildStep6HitSwapsState(seed: number = MECHANICS_8B_STATION_SEEDS.s6HitSwapsBlastHag): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s6",
    seed,
    southFactionId: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
    southRosterName: "Cavalcade of the Tenth Plague",
    northFactionId: "fc_cultoftheblackgrail_fv_thegreathunger",
    northRosterName: "Great Hunger Cadre",
    southUnits: [
      {
        code: "WP1",
        name: "War Prophet",
        modelId: "md_warprophet",
        factionId: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
        equipmentIds: ["eq_holygrenade", "eq_sacrificiallamb"],
        x: 18.0,
        y: 14.0,
      },
      {
        code: "CM1",
        name: "Communicant Bodyguard",
        modelId: "md_communicant",
        factionId: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
        equipmentIds: ["eq_greatsword"],
        x: 19.8,
        y: 14.0,
      },
    ],
    northUnits: [
      {
        code: "MH1",
        name: "Matagot Hag",
        modelId: "md_matagothag",
        factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
        equipmentIds: [],
        x: 18.0,
        y: 20.5,
      },
      {
        code: "RV1",
        name: "Ravenous",
        modelId: "md_ravenous",
        factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
        equipmentIds: [],
        x: 20.3,
        y: 20.5,
      },
    ],
    terrain: [],
    note: 'Station 6: BLAST Hag-First Cadre of Flesh (<=3.0"), Communicant Bodyguard & Sacrificial Lamb.',
  });
}

function buildStep7ShieldSilverEyeState(seed: number = MECHANICS_8B_STATION_SEEDS.s7ShieldSilverEye): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s7",
    seed,
    southFactionId: "fc_ironsultanate_fv_defendersoftheironwall",
    southRosterName: "Iron Wall Vanguard",
    northFactionId: "fc_cultoftheblackgrail",
    northRosterName: "Black Grail Cohort",
    southUnits: [
      {
        code: "SL1",
        name: "Silahdar",
        modelId: "md_silahdar",
        factionId: "fc_ironsultanate_fv_defendersoftheironwall",
        equipmentIds: ["eq_jezzail", "eq_pieceofsilver"],
        x: 14.0,
        y: 13.0,
      },
      {
        code: "OB1",
        name: "Observer",
        modelId: "md_observer",
        factionId: "fc_ironsultanate_fv_defendersoftheironwall",
        equipmentIds: [],
        x: 17.5,
        y: 13.0,
      },
    ],
    northUnits: [
      {
        code: "PK1",
        name: "Plague Knight",
        modelId: "md_plagueknight",
        factionId: "fc_cultoftheblackgrail",
        equipmentIds: ["eq_blackgrailshield", "eq_pistol"],
        x: 14.0,
        y: 22.0,
      },
    ],
    terrain: [],
    sidePools: { south: { silverDice: 3 } },
    note: "Station 7: Black Grail Shield pre-shot contest, Piece of Silver [6] (3/3) & Observer Eye of God.",
  });
}

function buildStep8OthismosWallSlamState(seed: number = MECHANICS_8B_STATION_SEEDS.s8OthismosWallSlam): MatchState {
  const terrain: TerrainPiece[] = [
    makeProvingGroundCustomPiece({
      id: "m8b_s8_wall",
      label: "Masonry Wall",
      presetId: "low_wall",
      floorZ: 0,
      blockingZ: 1.5,
      tags: ["impassable", "blocking", "cover"],
      points: makeProvingGroundRectPoints(16.0, 22.0, 20.0, 23.0),
    }),
  ];
  return buildMechanicsStationState({
    stepKey: "m8b_s8_othismos",
    seed,
    southFactionId: "fc_ironsultanate_fv_defendersoftheironwall",
    southRosterName: "Iron Wall Vanguard",
    northFactionId: "fc_cultoftheblackgrail",
    northRosterName: "Black Grail Cohort",
    southUnits: [
      {
        code: "BB1",
        name: "Brazen Bull",
        modelId: "md_brazenbull",
        factionId: "fc_ironsultanate_fv_defendersoftheironwall",
        equipmentIds: ["eq_ironwallkalkan"],
        x: 18.0,
        y: 18.0,
      },
    ],
    northUnits: [
      {
        code: "GT1",
        name: "Grail Thrall",
        modelId: "md_grailthrall",
        factionId: "fc_cultoftheblackgrail",
        equipmentIds: [],
        x: 18.0,
        y: 19.7,
      },
    ],
    terrain,
    allowlistedArmouryIds: new Set(["eq_ironwallkalkan"]),
    note: 'Station 8: Brazen Bull Iron Wall Kalkan & Othismos ACTION wall-slam Injury (>0.5" Masonry Wall).',
  });
}

function buildStep9HijacksAndRopeState(seed: number = MECHANICS_8B_STATION_SEEDS.s9HijacksAndRope): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s8",
    seed,
    southFactionId: "fc_newantioch",
    southRosterName: "Antioch Command",
    northFactionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
    northRosterName: "Silk Bed of Sloth",
    southUnits: [
      {
        code: "LT1",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_submachinegun"],
        x: 16.0,
        y: 13.0,
      },
      {
        code: "OB1",
        name: "Observer",
        modelId: "md_observer",
        factionId: "fc_newantioch",
        equipmentIds: [],
        x: 20.0,
        y: 13.0,
      },
      {
        code: "ST1",
        name: "Shocktrooper",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 23.0,
        y: 13.0,
      },
    ],
    northUnits: [
      {
        code: "PR1",
        name: "Praetor",
        modelId: "md_praetor",
        factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        equipmentIds: ["eq_iscariotsrope", "eq_sword"],
        x: 18.0,
        y: 21.0,
      },
      {
        code: "YF1",
        name: "Yoke Fiend",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        equipmentIds: ["eq_arquebus"],
        x: 22.0,
        y: 21.0,
      },
    ],
    terrain: [],
    allowlistedArmouryIds: new Set(["eq_iscariotsrope"]),
    note: "Station 8: Hold Your Fire!, Observer Voice of God back-to-back hijack & Iscariot's Rope Unsummon.",
  });
}

function buildStep10OutOfActCommandsState(seed: number = MECHANICS_8B_STATION_SEEDS.s10OutOfActCommands): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s9",
    seed,
    southFactionId: "fc_courtofthesevenheadedserpent",
    southRosterName: "Court Taskmasters",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Warband",
    southUnits: [
      {
        code: "PR1",
        name: "Praetor",
        modelId: "md_praetor",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_sword"],
        upgradeIds: ["up_slavemaster"],
        x: 15.0,
        y: 12.0,
        markers: { sin: 2 },
      },
      {
        code: "YF1",
        name: "Yoke Fiend",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent",
        equipmentIds: ["eq_arquebus"],
        x: 21.0,
        y: 14.0,
      },
    ],
    northUnits: [
      {
        code: "HP1",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_sword"],
        x: 18.0,
        y: 22.0,
      },
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_sword"],
        x: 21.0,
        y: 20.5,
      },
    ],
    terrain: [],
    note: 'Station 9: Out-of-activation Slavemaster (18" Yoke Fiend command) & Puppet Master D6" ray.',
  });
}

function buildStep11WhipAndMartyrdomState(seed: number = MECHANICS_8B_STATION_SEEDS.s11WhipAndMartyrdom): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s10",
    seed,
    southFactionId: "fc_trenchpilgrim",
    southRosterName: "Martyr Procession",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Trench Line",
    southUnits: [
      {
        code: "CS1",
        name: "Castigator",
        modelId: "md_castigator",
        factionId: "fc_trenchpilgrim",
        equipmentIds: ["eq_greatsword"],
        x: 15.0,
        y: 14.0,
      },
      {
        code: "WP1",
        name: "War Prophet",
        modelId: "md_warprophet",
        factionId: "fc_trenchpilgrim",
        equipmentIds: ["eq_writofabsolution", "eq_sword"],
        x: 18.5,
        y: 14.0,
      },
      {
        code: "EP1",
        name: "Ecclesiastic Prisoner",
        modelId: "md_ecclesiasticprisoner",
        factionId: "fc_trenchpilgrim",
        equipmentIds: ["eq_martyrdomdevice"],
        x: 16.3,
        y: 14.0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 17.0,
        y: 16.2,
      },
      {
        code: "AH1",
        name: "Anointed Infantry",
        modelId: "md_anointedheavyinfantry",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 20.0,
        y: 22.0,
      },
    ],
    terrain: [],
    allowlistedArmouryIds: new Set(["eq_martyrdomdevice"]),
    note: 'Station 10: Whip of God Morale banking & Writ of Absolution 8" Words of Absolution detonation.',
  });
}

function buildStep12GrimoireBrandPortalState(seed: number = MECHANICS_8B_STATION_SEEDS.s12GrimoireBrandPortal): MatchState {
  const terrain: TerrainPiece[] = [
    makeProvingGroundCustomPiece({
      id: "m8b_s12_ledge",
      label: '+3.0" Ruin Balcony',
      presetId: "raised_platform",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated"],
      points: makeProvingGroundRectPoints(21.0, 17.0, 27.0, 23.0),
    }),
  ];
  return buildMechanicsStationState({
    stepKey: "m8b_s11",
    seed,
    southFactionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
    southRosterName: "Black Klismos of Envy",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Warlock Cell",
    southUnits: [
      {
        code: "SR1",
        name: "Sorcerer",
        modelId: "md_sorcerer",
        factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
        equipmentIds: ["eq_koraktorthegreattomeofhell", "eq_brandofmoloch"],
        upgradeIds: ["up_covetedposition", "up_exquisitepain"],
        x: 14.0,
        y: 13.0,
        markers: { sin: 2 },
      },
      {
        code: "WR1",
        name: "Wretched",
        modelId: "md_wretched",
        factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
        equipmentIds: [],
        x: 15.5,
        y: 13.0,
      },
      {
        code: "WR2",
        name: "Wretched (Ledge Prey)",
        modelId: "md_wretched",
        factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
        equipmentIds: [],
        x: 23.7,
        y: 19.5,
        z: 3.0,
        markers: { blood: 2 },
      },
    ],
    northUnits: [
      {
        code: "GW1",
        name: "Goetic Warlock",
        modelId: "md_goeticwarlock",
        factionId: "fc_hereticlegion",
        equipmentIds: [],
        x: 22.2,
        y: 19.5,
        z: 3.0,
        markers: { blood: 2 },
      },
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 19.5,
        y: 18.5,
        markers: { blood: 2 },
      },
    ],
    terrain,
    allowlistedArmouryIds: new Set(["eq_brandofmoloch"]),
    note: 'Station 12: Koraktor Grimoire, Brand of Moloch Infanticide FREE [MAX], ✦ Spell drawer & Goetic Portal.',
  });
}

function buildStep13SinEaterStomachState(seed: number = MECHANICS_8B_STATION_SEEDS.s13SinEaterStomach): MatchState {
  const terrain: TerrainPiece[] = [
    makeProvingGroundCustomPiece({
      id: "m8b_s13_ledge",
      label: '+3.0" Ruin Balcony',
      presetId: "raised_platform",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated"],
      points: makeProvingGroundRectPoints(15.0, 17.0, 21.0, 23.0),
    }),
  ];
  return buildMechanicsStationState({
    stepKey: "m8b_s13_sineater",
    seed,
    southFactionId: "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
    southRosterName: "Hungering Throne of Gluttony",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Patrol",
    southUnits: [
      {
        code: "SE1",
        name: "Sin Eater",
        modelId: "md_sineater",
        factionId: "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
        equipmentIds: [],
        x: 20.1,
        y: 18.4,
        z: 3.0,
        markers: { sin: 1 },
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.4,
        y: 18.4,
        z: 3.0,
        markers: { blood: 2 },
      },
    ],
    terrain,
    note: 'Station 13: Sin Eater Devour the Guilty -> off-board stowed SIN donor -> Purge ACTION +3.0" ledge drop.',
  });
}

function buildStep14AlamutTimelineState(seed: number = MECHANICS_8B_STATION_SEEDS.s14AlamutTimelineSuite): MatchState {
  return buildMechanicsStationState({
    stepKey: "m8b_s12",
    seed,
    southFactionId: "fc_ironsultanate_fv_assassinsofalamut",
    southRosterName: "Fida'i of Alamut",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Target Cell",
    southUnits: [
      {
        code: "MA1",
        name: "Master Assassin",
        modelId: "md_masterassassin",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        equipmentIds: ["eq_bowofalamut", "eq_goldenkhanjar"],
        upgradeIds: ["up_thunderboltofalamut"],
        x: 13.0,
        y: 10.0,
        fireteamId: "ft_1",
        fireteamKind: "killing_squad",
      },
      {
        code: "SA1",
        name: "Sultanate Assassin",
        modelId: "md_sultanateassassin",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        equipmentIds: ["eq_goldenkhanjar", "eq_assassinsdagger"],
        upgradeIds: ["up_mirageoftime"],
        x: 20.0,
        y: 13.0,
        fireteamId: "ft_1",
        fireteamKind: "killing_squad",
      },
      {
        code: "DV1",
        name: "Dervish",
        modelId: "md_dervish",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        equipmentIds: ["eq_sword", "eq_sword"],
        x: 24.0,
        y: 12.0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper 1",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 19.0,
        y: 18.5,
      },
      {
        code: "HT2",
        name: "Heretic Trooper 2",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 23.0,
        y: 18.5,
      },
      {
        code: "HP1",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 13.0,
        y: 25.0,
      },
    ],
    terrain: [],
    note: 'Station 12: Master Assassin Bow of Alamut 40" Temporal Slipstream + Sultanate Assassin Temporal Assassin split & Time Slip.',
  });
}

export function buildMechanics8bInitialBenchState(): MatchState {
  return buildStep1FireteamState();
}

export const MECHANICS_8B_TOUR_STEPS: ProvingGroundTourStep[] = [
  // Group 1 — Dual-Unit FIRETEAM (M8A.2–M8A.3)
  {
    id: "m8b_step_01_fireteam_concentrated",
    subfactionGroup: "Dual-Unit FIRETEAM (M8A.2–M8A.3)",
    stationLabel: "Step 1 • New Antioch Fireteam & Concentrated Attack",
    title: "New Antioch Fireteam & Concentrated Attack",
    expect:
      "Pre-linked [LT1]+[ST1] Fireteam starts jointly: fire with [LT1], switch partner via B or persistent #cbt-joint-partner-bar, and unlock 3-Blood standing Bloodbath (2-Marker floor).",
    actorId: unitIdFor("m8b_s1", "south", 1),
    focusTargetId: unitIdFor("m8b_s1", "north", 1),
    buildStepState: buildStep1FireteamState,
    interactiveMultiStep: true,
    kind: {
      type: "shoot",
      weaponId: "eq_submachinegun",
      targetId: unitIdFor("m8b_s1", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("m8b_s1", "south", 2),
      label: "[ST1] Concentrated Attack Bloodbath",
      interactiveMultiStep: true,
      preferBloodbath: true,
      kind: {
        type: "shoot",
        weaponId: "eq_boltactionrifle",
        targetId: unitIdFor("m8b_s1", "north", 1),
        preferBloodbath: true,
      },
    },
  },
  {
    id: "m8b_step_02_faithful_followers",
    subfactionGroup: "Dual-Unit FIRETEAM (M8A.2–M8A.3)",
    stationLabel: "Step 2 • Faithful Followers & Cross-Partner Closure",
    title: "Faithful Followers & Cross-Partner Movement Closure",
    expect:
      'Trench Pilgrim [TP1] + adjacent Mendelist Ammo Monk [AM1] (<=1.0") pre-start jointly via Faithful Followers (independent_carry_on) and apply Ammunition Sacrament.',
    actorId: unitIdFor("m8b_s2", "south", 2),
    jointPartnerId: unitIdFor("m8b_s2", "south", 1),
    focusTargetId: unitIdFor("m8b_s2", "south", 1),
    buildStepState: buildStep2FaithfulFollowersState,
    interactiveMultiStep: true,
    kind: {
      type: "special_action",
      actionId: "ammunition_sacrament",
      targetId: unitIdFor("m8b_s2", "south", 1),
    },
    followUp: {
      actorId: unitIdFor("m8b_s2", "south", 1),
      label: "[TP1] Shoot w/ Sacrament",
      interactiveMultiStep: true,
      kind: {
        type: "shoot",
        weaponId: "eq_boltactionrifle",
        targetId: unitIdFor("m8b_s2", "north", 1),
      },
    },
  },

  // Group 2 — Forced Knockback, 3D Ramps & Outer-Rim Contours (M8A.4)
  {
    id: "m8b_step_03_ramp_knockback",
    subfactionGroup: "Forced Knockback, 3D Ramps & Contours (M8A.4)",
    stationLabel: 'Step 3 • Linear Knockback, open_slope Wedge & 3.0" Drop',
    title: 'Linear Knockback, Low-Toe open_slope Wedge & 3.0" Ledge Drop',
    expect:
      'Brazen Bull [BB1] fires Mobile Sultanate Grand Cannon pushing [YM1] up the open_slope wedge toward the +3.0" cliff (while [WB1] Witchburner demonstrates immunity).',
    actorId: unitIdFor("m8b_s3", "south", 1),
    focusTargetId: unitIdFor("m8b_s3", "north", 1),
    buildStepState: buildStep3RampKnockbackState,
    interactiveMultiStep: true,
    kind: {
      type: "shoot",
      weaponId: "eq_mobilesultanategrandcannon",
      targetId: unitIdFor("m8b_s3", "north", 1),
    },
  },
  {
    id: "m8b_step_04_ichor_pit_push",
    subfactionGroup: "Forced Knockback, 3D Ramps & Contours (M8A.4)",
    stationLabel: "Step 4 • Radial Splash Knockback into Ichor Pit",
    title: "Radial Splash Knockback into Scenario VIII Ichor Pit",
    expect:
      "Sea Hag [SH1] lobs Infernal Bomb at [YM1], shoving the survivor radially into the Scenario VIII Ichor Pit to trigger Volatile Reaction.",
    actorId: unitIdFor("m8b_s4", "south", 1),
    focusTargetId: unitIdFor("m8b_s4", "north", 1),
    buildStepState: buildStep4IchorPitKnockbackState,
    interactiveMultiStep: true,
    kind: {
      type: "shoot",
      weaponId: "eq_infernalbomb",
      targetId: unitIdFor("m8b_s4", "north", 1),
    },
  },

  // Group 3 — Core Charge, Hit-Swap & Shield/Roll Interrupts (M8B.1)
  {
    id: "m8b_step_05_skirmisher_redirect",
    subfactionGroup: "Core Charge, Hit-Swap & Shield Interrupts (M8B.1)",
    stationLabel: 'Step 5 • SKIRMISHER D3" Evade -> Interposing Redirect',
    title: 'SKIRMISHER D3" Evade -> Mandatory Interposing Enemy Redirect',
    expect:
      'Heretic Priest [HP1] declares Charge on unengaged SKIRMISHER [AZ1], immediately pausing on [AZ1]\'s D3" Evade interrupt to slip behind [JN1] and force a Rulebook p. 27 redirect.',
    actorId: unitIdFor("m8b_s5", "south", 1),
    focusTargetId: unitIdFor("m8b_s5", "north", 1),
    buildStepState: buildStep5SkirmisherRedirectState,
    interactiveMultiStep: true,
    kind: {
      type: "declare_charge",
      targetId: unitIdFor("m8b_s5", "north", 1),
    },
  },
  {
    id: "m8b_step_06_hit_swaps_blast",
    subfactionGroup: "Core Charge, Hit-Swap & Shield Interrupts (M8B.1)",
    stationLabel: "Step 6 • Bodyguard, BLAST Cadre of Flesh & Sacrificial Lamb",
    title: "Hit-Swaps (Bodyguard & BLAST Hag-First Cadre of Flesh) + Sacrificial Lamb",
    expect:
      'War Prophet [WP1] throws BLAST Holy Grenade hitting [MH1] Matagot Hag first, pausing on Cadre of Flesh (<=3.0" redirect to [RV1]); [CM1] guards [WP1] with Bodyguard + Sacrificial Lamb.',
    actorId: unitIdFor("m8b_s6", "south", 1),
    focusTargetId: unitIdFor("m8b_s6", "north", 1),
    buildStepState: buildStep6HitSwapsState,
    interactiveMultiStep: true,
    kind: {
      type: "shoot",
      weaponId: "eq_holygrenade",
      targetId: unitIdFor("m8b_s6", "north", 1),
    },
  },
  {
    id: "m8b_step_07_shield_silver_eye",
    subfactionGroup: "Core Charge, Hit-Swap & Shield Interrupts (M8B.1)",
    stationLabel: "Step 7 • Black Grail Shield, Piece of Silver & Eye of God",
    title: "Black Grail Shield Contest, Piece of Silver [6] & Observer Eye of God",
    expect:
      "Silahdar [SL1] (with 🪙 Silver 6 pool 3/3) fires Jezzail at Plague Knight [PK1], pausing on Black Grail Shield pre-shot contest alongside Observer [OB1] Eye of God.",
    actorId: unitIdFor("m8b_s7", "south", 1),
    focusTargetId: unitIdFor("m8b_s7", "north", 1),
    buildStepState: buildStep7ShieldSilverEyeState,
    interactiveMultiStep: true,
    kind: {
      type: "shoot",
      weaponId: "eq_jezzail",
      targetId: unitIdFor("m8b_s7", "north", 1),
    },
  },
  {
    id: "m8b_step_08_othismos_wall_slam",
    subfactionGroup: "Core Charge, Hit-Swap & Shield Interrupts (M8B.1)",
    stationLabel: "Step 8 • Brazen Bull Iron Wall Kalkan & Othismos Wall-Slam",
    title: 'Brazen Bull Iron Wall Kalkan & Othismos >0.5" Wall-Slam',
    expect:
      'Brazen Bull [BB1] executes Othismos ACTION pushing Grail Thrall [GT1] into the >0.5" Masonry Wall to trigger immediate wall-slam Injury.',
    actorId: unitIdFor("m8b_s8_othismos", "south", 1),
    focusTargetId: unitIdFor("m8b_s8_othismos", "north", 1),
    buildStepState: buildStep8OthismosWallSlamState,
    interactiveMultiStep: true,
    kind: {
      type: "special_action",
      actionId: "othismos",
      targetId: unitIdFor("m8b_s8_othismos", "north", 1),
    },
  },

  // Group 4 — Turn Hijacks, Out-of-Activation Commands & Pilgrim Martyrdom (M8B.2)
  {
    id: "m8b_step_09_hijacks_rope",
    subfactionGroup: "Turn Hijacks, Commands & Martyrdom (M8B.2)",
    stationLabel: "Step 9 • Hold Your Fire!, Voice of God & Iscariot's Rope",
    title: "Hold Your Fire!, Voice of God & Iscariot's Rope Unsummon",
    expect:
      "Lieutenant [LT1] triggers roll-free Hold Your Fire! to lock North's next Activation onto [PR1], then [PR1] carries out the hijacked activation; [OB1] carries Voice of God & [PR1] carries Iscariot's Rope.",
    actorId: unitIdFor("m8b_s8", "south", 1),
    focusTargetId: unitIdFor("m8b_s8", "north", 1),
    buildStepState: buildStep9HijacksAndRopeState,
    kind: {
      type: "special_action",
      actionId: "hold_your_fire",
      targetId: unitIdFor("m8b_s8", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("m8b_s8", "north", 1),
      label: "[PR1] Hijacked Move",
      kind: {
        type: "stage_move",
        mode: "move",
        destination: { x: 18.0, y: 18.0, z: 0 },
      },
    },
  },
  {
    id: "m8b_step_10_out_of_act_commands",
    subfactionGroup: "Turn Hijacks, Commands & Martyrdom (M8B.2)",
    stationLabel: "Step 10 • Slavemaster & Puppet Master Directional Ray",
    title: "Out-of-Activation Commands (Slavemaster) & Puppet Master D6\" Ray",
    expect:
      'Heretic Priest [HP1] casts Puppet Master on [YF1] to stage a D6" directional forced-move ray on <canvas>, then South Praetor [PR1] casts Slavemaster to command [YF1] to shoot [HT1] out of activation.',
    actorId: unitIdFor("m8b_s9", "north", 1),
    focusTargetId: unitIdFor("m8b_s9", "south", 2),
    buildStepState: buildStep10OutOfActCommandsState,
    interactiveMultiStep: true,
    kind: {
      type: "special_action",
      actionId: "puppet_master",
      targetId: unitIdFor("m8b_s9", "south", 2),
    },
    followUp: {
      actorId: unitIdFor("m8b_s9", "south", 1),
      label: "[PR1] Slavemaster → [YF1] Shoot",
      interactiveMultiStep: true,
      kind: {
        type: "spell",
        spellId: "up_slavemaster",
        targetId: unitIdFor("m8b_s9", "south", 2),
        commandMode: "shoot",
        commandTargetId: unitIdFor("m8b_s9", "north", 2),
      },
    },
  },
  {
    id: "m8b_step_11_whip_martyrdom",
    subfactionGroup: "Turn Hijacks, Commands & Martyrdom (M8B.2)",
    stationLabel: "Step 11 • Whip of God Morale Banking & Writ of Absolution",
    title: "Whip of God Morale Banking & Writ of Absolution Martyrdom Detonation",
    expect:
      'Castigator [CS1] strikes friendly [EP1] via Whip of God to bank +1D Morale, then War Prophet [WP1] detonates the 8" Words of Absolution 3.0" SHRAPNEL blast.',
    actorId: unitIdFor("m8b_s10", "south", 1),
    focusTargetId: unitIdFor("m8b_s10", "south", 3),
    buildStepState: buildStep11WhipAndMartyrdomState,
    interactiveMultiStep: true,
    kind: {
      type: "melee",
      weaponId: "eq_greatsword",
      targetId: unitIdFor("m8b_s10", "south", 3),
    },
    followUp: {
      actorId: unitIdFor("m8b_s10", "south", 2),
      label: "[WP1] Words of Absolution",
      kind: {
        type: "special_action",
        actionId: "words_of_absolution",
        targetId: unitIdFor("m8b_s10", "south", 3),
      },
    },
  },

  // Group 5 — Unified Goetic Grimoire, Sin Eater & Assassins of Alamut (M8B.3–M8B.4)
  {
    id: "m8b_step_12_grimoire_brand_portal",
    subfactionGroup: "Goetic Grimoire, Sin Eater & Alamut (M8B.3–M8B.4)",
    stationLabel: "Step 12 • Koraktor Grimoire, Brand of Moloch & Goetic Portal",
    title: "Unified Goetic Grimoire, Brand of Moloch FREE [MAX] & Goetic Portal",
    expect:
      'Sorcerer [SR1] sacrifices [WR1] via Infanticide to arm Brand of Moloch FREE [MAX] for Exquisite Pain, then Goetic Warlock [GW1] teleports via Goetic Portal abducting [WR2] off the +3.0" ledge for Fall Injury.',
    actorId: unitIdFor("m8b_s11", "south", 1),
    focusTargetId: unitIdFor("m8b_s11", "south", 2),
    buildStepState: buildStep12GrimoireBrandPortalState,
    kind: {
      type: "special_action",
      actionId: "infanticide",
      targetId: unitIdFor("m8b_s11", "south", 2),
    },
    followUps: [
      {
        actorId: unitIdFor("m8b_s11", "south", 1),
        label: "[SR1] Exquisite Pain (FREE)",
        kind: {
          type: "spell",
          spellId: "up_exquisitepain",
          targetId: unitIdFor("m8b_s11", "north", 2),
          sinTier: 3,
        },
      },
      {
        actorId: unitIdFor("m8b_s11", "north", 1),
        label: "[GW1] Goetic Portal Ledge Abduct",
        kind: {
          type: "spell",
          spellId: "up_goeticportal",
          destination: { x: 22.5, y: 17.8, z: 3.0 },
          abductUnitId: unitIdFor("m8b_s11", "south", 3),
          abductDestination: { x: 22.5, y: 16.0, z: 0 },
        },
      },
    ],
  },
  {
    id: "m8b_step_13_sineater_stomach",
    subfactionGroup: "Goetic Grimoire, Sin Eater & Alamut (M8B.3–M8B.4)",
    stationLabel: "Step 13 • Sin Eater Devour, Stowed Donor & Purge Ledge Drop",
    title: 'Sin Eater Stomach Lifecycle — Devour, Stowed Donor & +3.0" Purge Drop',
    expect:
      'Sin Eater [SE1] activates Devour the Guilty to swallow [HT1] off-board ([HT1] vanishes from <canvas>!), then stages Purge ACTION to drop [HT1] +3.0" off the balcony for Fall Injury.',
    actorId: unitIdFor("m8b_s13_sineater", "south", 1),
    focusTargetId: unitIdFor("m8b_s13_sineater", "north", 1),
    buildStepState: buildStep13SinEaterStomachState,
    kind: {
      type: "special_action",
      actionId: "devour_the_guilty",
      targetId: unitIdFor("m8b_s13_sineater", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("m8b_s13_sineater", "south", 1),
      label: '[SE1] Purge +3.0" Ledge Drop',
      kind: {
        type: "special_action",
        actionId: "purge",
        destination: { x: 21.8, y: 18.4, z: 0 },
        preferLedgeDrop: true,
      },
    },
  },
  {
    id: "m8b_step_14_alamut_timeline",
    subfactionGroup: "Goetic Grimoire, Sin Eater & Alamut (M8B.3–M8B.4)",
    stationLabel: "Step 14 • Assassins of Alamut Timeline Suite (Killing Squad)",
    title: "Assassins of Alamut Timeline Suite (Slipstream, Temporal Assassin & Time Slip)",
    expect:
      'Pre-linked Killing Squad [MA1]+[SA1] starts jointly: Master Assassin [MA1] fires 40" Bow of Alamut triggering Temporal Slipstream (<=1" blink on Blood), then switches to [SA1] to Declare Charge on [HT1].',
    actorId: unitIdFor("m8b_s12", "south", 1),
    focusTargetId: unitIdFor("m8b_s12", "north", 3),
    buildStepState: buildStep14AlamutTimelineState,
    interactiveMultiStep: true,
    kind: {
      type: "shoot",
      weaponId: "eq_bowofalamut",
      targetId: unitIdFor("m8b_s12", "north", 3),
    },
    followUp: {
      actorId: unitIdFor("m8b_s12", "south", 2),
      label: "[SA1] Declare Charge [HT1]",
      interactiveMultiStep: true,
      kind: {
        type: "declare_charge",
        targetId: unitIdFor("m8b_s12", "north", 1),
      },
    },
  },
];
