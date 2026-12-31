import {
  normalizeDegrees,
  roundCoord,
} from "../../../engine/geometry";
import {
  createBlankMatchState,
} from "../../../engine/state";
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
import {
  CLAIM_NO_MANS_LAND_BASE_DEEDS,
  CLAIM_NO_MANS_LAND_SCENARIO,
} from "../scenarios/claimNoMansLand";
import {
  type ProvingGroundTourStep,
  instantiateProvingGroundPrefab,
  makeProvingGroundRectPoints,
  makeProvingGroundCustomPiece,
  buildProvingGroundGuideLog,
  type CustomBenchUnitSpec,
  buildCustomBenchUnitProfile,
  linkCustomBenchFireteamStates,
} from "./shared";

/* ============================================================================
 * Bench #3: Heretic Legions & Naval Raiders Proving Ground (`heretic_5h`)
 * ========================================================================== */

export const HERETIC_5H_CHECKLIST: string[] = [
  'Station 1 (Base Heretics — -2.0" Trench & Cover Wall): Wretched [WR] Dark Blessing/Law of Hell, Trooper [HT] Hellbound Soul Contract, Death Commando [DC] Hide + Stealth Generator, Priest [PRI] Binoculars 16" & Blasphemous Staff.',
  'Station 2 (+3.0" Roof & Trench Ghosts): Artillery Witch [AW] Levitate + Infernal Strike/Duck vs [N_DUCK], Tank Palanquin [PAL] +3" virtual elevation / D3" Charge / Standfast / 3" Dash, Barbed Wire Banshee [BWB] +1 InjD aura, Lost Souls Anointed [TGA] (no NEGATE FIRE).',
  'Station 3 (Knights of Avarice): Priest [AVP] Price of Greed & Standard of Mammon pinning Down [N_DN], Anointed [AVA] Gas Grenade Launcher & Coin Hammer.',
  'Station 4 (Naval Raiders, Drowned Choir & Leviathan Shoal): Abyssal Commando [ABY] water Cover/Open/Fade, Raider [NRR] Fast as Lightning / Boarding Axe / Shark Tooth Talisman, Leviathal Chorus [LCH] Dread Harmony + 12" Mounting Madness [DCH] + Wretched Chorus [DWR], Leviathan Shoal Anointed [LSA] Feeding Frenzy (+2D) & Chosen Sons.',
];

export function buildHeretic5hBenchState(): MatchState {
  const ruleset = v1_0Ruleset;
  const benchId = "heretic_5h";
  const board = { width: 36, height: 36 };
  const state = createBlankMatchState(ruleset, board);

  const terrain: TerrainPiece[] = [
    // Station 1 — -2.0" Sunken Trench for Wretched + >=0.5" Cover Wall for Hide & Infernal Bomb Duck
    makeProvingGroundCustomPiece({
      id: "pg_h5h_st1_sunken_trench",
      label: 'Station 1 Heretic Trench (-2.0" Floor)',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(3.5, 11.0, 9.5, 14.0),
    }),
    makeProvingGroundCustomPiece({
      id: "pg_h5h_st1_cover_wall",
      label: 'Station 1 Sandbag Cover Wall (+0.6")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.6,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(3.5, 16.3, 6.8, 16.8),
    }),
    makeProvingGroundCustomPiece({
      id: "pg_h5h_st1_duck_cover_wall",
      label: 'Station 1 Yeoman Duck Cover Wall (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(3.8, 18.7, 7.2, 19.2),
    }),
    // Station 2 — +3.0" Elevated Roof for Artillery Witch Levitate & Infernal Bomb
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "pg_h5h_st2_roof",
      center: { x: 14.5, y: 14.5 },
      rotDeg: 0,
      label: 'OBJ 1 — Witch Bastion (+3.0" Roof)',
      compoundId: "pg_h5h_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),
    // Station 3 — Water Marsh (> 32mm base area) for Abyssal Armour Open/Cover/Fade
    makeProvingGroundCustomPiece({
      id: "pg_h5h_st3_water_marsh",
      label: "Station 3 Abyssal Tide Marsh (Water / Difficult)",
      presetId: "water_marsh",
      floorZ: 0,
      blockingZ: 0,
      tags: ["difficult", "water"],
      partRole: "difficult",
      points: makeProvingGroundRectPoints(21.5, 10.2, 25.5, 13.2),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_1",
      label: "OBJ 1 — Witch Bastion",
      kind: "objective",
      x: 14.5,
      y: 14.5,
      z: 0,
      controlledBy: "south",
    },
  ];

  const southSpecs: CustomBenchUnitSpec[] = [
    // Station 1: Base Heretics
    {
      code: "WR",
      name: "Wretched of the Legions",
      modelId: "md_wretchedheretic",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchknife"],
      x: 6.0,
      y: 12.5,
      z: -2.0,
      rot: 0,
    },
    {
      code: "DC",
      name: "Death Commando Shade",
      modelId: "md_hereticdeathcommando",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_silencedpistol", "eq_gasgrenades", "eq_sword"],
      x: 5.0,
      y: 15.6,
      z: 0,
      rot: 0,
    },
    {
      code: "HT",
      name: "Hellbound Heretic Trooper",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_semiautomaticrifle", "eq_hellboundsoulcontract"],
      x: 8.6,
      y: 16.5,
      z: 0,
      rot: 0,
    },
    {
      code: "PRI",
      name: "Heretic Priest (Binoculars + Staff)",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_binoculars", "eq_blasphemousstaff", "eq_semiautomaticrifle"],
      x: 8.5,
      y: 8.8,
      z: 0,
      rot: 0,
    },
    // Station 2: Artillery Witch (+3" Roof) & Trench Ghosts
    {
      code: "AW",
      name: "Artillery Witch",
      modelId: "md_artillerywitch",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchknife"],
      x: 15.4,
      y: 13.5,
      z: 3.0,
      rot: 0,
    },
    {
      code: "PAL",
      name: "Trench Ghost Priest (Tank Palanquin)",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion_fv_trenchghosts",
      equipmentIds: ["eq_tankpalanquin", "eq_semiautomaticrifle", "eq_greatsword"],
      x: 18.0,
      y: 10.5,
      z: 0,
      rot: 0,
    },
    {
      code: "BWB",
      name: "Barbed Wire Banshee",
      modelId: "md_barbedwirebanshee",
      factionId: "fc_hereticlegion_fv_trenchghosts",
      equipmentIds: ["eq_sword", "eq_standardarmour"],
      x: 18.4,
      y: 16.2,
      z: 0,
      rot: 0,
    },
    {
      code: "TGA",
      name: "Trench Ghost Anointed (Lost Souls)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion_fv_trenchghosts",
      equipmentIds: ["eq_greatsword"],
      x: 15.5,
      y: 18.5,
      z: 0,
      rot: 0,
    },
    // Station 3: Knights of Avarice (Plutocracy Fireteam: [AVP] + non-ELITE [AVA])
    {
      code: "AVP",
      name: "Avarice Priest (Greed + Standard)",
      modelId: "md_hereticpriest_avarice",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      equipmentIds: ["eq_standardofmammon", "eq_pistol", "eq_sword", "eq_standardarmour"],
      upgradeIds: ["sk_plutocracy"],
      fireteamId: "ft_1",
      fireteamKind: "mammon_plutocracy",
      x: 21.0,
      y: 16.5,
      z: 0,
      rot: 0,
    },
    {
      code: "AVA",
      name: "Avarice Anointed (Coin + Gas GL)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      equipmentIds: ["eq_coinhammer", "eq_grenadelauncher"],
      fireteamId: "ft_1",
      fireteamKind: "mammon_plutocracy",
      x: 21.0,
      y: 19.0,
      z: 0,
      rot: 0,
    },
    // Station 4: Naval Raiders, Drowned Choir & Leviathan Shoal
    {
      code: "ABY",
      name: "Abyssal Commando (Abyssal Armour)",
      modelId: "md_abyssalcommando",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders",
      equipmentIds: ["eq_reinforcedarmour", "eq_hulldrill", "eq_silencedpistol"],
      upgradeIds: ["ab_abyssalarmour"],
      x: 23.5,
      y: 11.7,
      z: 0,
      rot: 0,
    },
    {
      code: "NRR",
      name: "Heretic Raider (Axe + Shark Tooth)",
      modelId: "md_hereticraiders",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders",
      equipmentIds: ["eq_boardingaxe", "eq_sharktoothtalisman", "eq_submachinegun"],
      x: 25.6,
      y: 15.8,
      z: 0,
      rot: 0,
    },
    {
      code: "LCH",
      name: "Leviathal Chorus (40mm Dread Harmony)",
      modelId: "md_drownedchorister",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
      equipmentIds: ["eq_sacrificialblade", "eq_standardarmour"],
      upgradeIds: ["ab_leviathalchorus", "ab_leviathanbell"],
      x: 28.0,
      y: 12.2,
      z: 0,
      rot: 0,
    },
    {
      code: "DCH",
      name: "Drowned Chorister (12\" Mounting Madness)",
      modelId: "md_drownedchorister",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
      equipmentIds: ["eq_sword", "eq_standardarmour"],
      x: 29.8,
      y: 14.5,
      z: 0,
      rot: 0,
    },
    {
      code: "DWR",
      name: "Drowned Choir Wretched",
      modelId: "md_wretchedheretic_hereticnavalraiders",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
      equipmentIds: ["eq_trenchclub"],
      x: 29.8,
      y: 11.2,
      z: 0,
      rot: 0,
    },
    {
      code: "LSA",
      name: "Leviathan Shoal Anointed (Frenzy + Chosen)",
      modelId: "md_anointedhereticraiders",
      factionId: "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
      equipmentIds: ["eq_sacrificialblade", "eq_sword"],
      x: 32.2,
      y: 16.5,
      z: 0,
      rot: 0,
    },
  ];

  const northSpecs: CustomBenchUnitSpec[] = [
    {
      code: "N_DUCK",
      name: "New Antioch Yeoman (Duck Cover)",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 5.0,
      y: 19.7,
      z: 0,
      rot: 180,
    },
    {
      code: "N_LT",
      name: "New Antioch Lieutenant (ELITE -2)",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_sword", "eq_reinforcedarmour"],
      x: 8.6,
      y: 18.0,
      z: 0,
      rot: 180,
    },
    {
      code: "N_MHI",
      name: "Mechanised Heavy Infantry (-2)",
      modelId: "md_mechanisedheavyinfantry",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_machinearmour", "eq_greatsword"],
      x: 21.0,
      y: 22.0,
      z: 0,
      rot: 180,
    },
    {
      code: "N_DN",
      name: "Shock Trooper (Pinned Down)",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword", "eq_trenchclub"],
      x: 22.6,
      y: 16.5,
      z: 0,
      rot: 180,
      flags: ["down"],
    },
    {
      code: "N_BLD3",
      name: "Bloodied Yeoman (Shark Tooth)",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 25.6,
      y: 17.3,
      z: 0,
      rot: 180,
      markers: { blood: 1 },
    },
    {
      code: "N_BLD1",
      name: "Bloodied Yeoman #1 (Frenzy)",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 32.2,
      y: 18.0,
      z: 0,
      rot: 180,
      markers: { blood: 2 },
    },
    {
      code: "N_BLD2",
      name: "Bloodied Yeoman #2 (Frenzy)",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchknife"],
      x: 33.7,
      y: 16.5,
      z: 0,
      rot: 180,
      markers: { blood: 2 },
    },
    {
      code: "N_CHOIR",
      name: "Yeoman (Drowned Choir Target)",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 29.8,
      y: 9.7,
      z: 0,
      rot: 180,
    },
  ];

  const southProfiles = southSpecs.map((s, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "south", idx, s)
  );
  const northProfiles = northSpecs.map((s, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "north", idx, s)
  );

  state.turn = 1;
  state.maxTurns = CLAIM_NO_MANS_LAND_SCENARIO.maxTurns;
  state.activeSide = "south";
  state.activeActivation = null;
  state.pendingReaction = null;
  state.rosters = {
    south: {
      name: "Heretic 5H Coalition (Base / Ghosts / Avarice / Naval / Choir / Shoal)",
      faction: "fc_hereticlegion",
      profiles: southProfiles,
    },
    north: {
      name: "New Antioch Opposing Force",
      faction: "fc_newantioch",
      profiles: northProfiles,
    },
  };
  state.deploymentZones = [
    {
      id: `pg_${benchId}_dz_south`,
      side: "south",
      label: "South Deployment Zone",
      points: makeProvingGroundRectPoints(0, 0, board.width, 6),
    },
    {
      id: `pg_${benchId}_dz_north`,
      side: "north",
      label: "North Deployment Zone",
      points: makeProvingGroundRectPoints(0, board.height - 6, board.width, board.height),
    },
  ];
  state.terrain = terrain;
  state.scenarioMarkers = scenarioMarkers;

  const placedOrderUnitIds: string[] = [];
  const validateAndPlace = (
    side: Side,
    profiles: UnitProfile[],
    specs: CustomBenchUnitSpec[]
  ): void => {
    for (let i = 0; i < profiles.length; i++) {
      const profile = profiles[i];
      const spec = specs[i];
      const loadoutReport = validateUnitLoadout({
        state,
        catalog: ruleset.catalog,
        factionId: spec.factionId,
        profile,
        sandboxOverride: false,
      });
      const violations = [...loadoutReport.violations];
      const catModel = resolveCatalogModel(ruleset.catalog, profile.modelId);
      const armById = new Map(
        resolveMergedFactionArmouryEntries(ruleset.catalog, spec.factionId).map((a) => [
          a.itemId.toLowerCase(),
          a,
        ])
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
          `Proving Ground "${benchId}" rejected illegal loadout on ${side} [${profile.code}] ${profile.name} (${spec.factionId}): ${violations.join("; ")}`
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
      placedOrderUnitIds.push(profile.id);
    }
  };

  validateAndPlace("south", southProfiles, southSpecs);
  validateAndPlace("north", northProfiles, northSpecs);
  linkCustomBenchFireteamStates(state, "south");
  linkCustomBenchFireteamStates(state, "north");

  state.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5801,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: true,
  };
  state.scenarioState = {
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
    startingMoraleCount: {
      south: southProfiles.filter((p) => p.modelId !== "md_trenchcompanion").length,
      north: northProfiles.filter((p) => p.modelId !== "md_trenchcompanion").length,
    },
    initiative: {
      turn: 1,
      standingCounts: {
        south: southProfiles.length,
        north: northProfiles.length,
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
    activeDeedIds: CLAIM_NO_MANS_LAND_BASE_DEEDS.map((d) => d.id),
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  state.combatLog = buildProvingGroundGuideLog(benchId, HERETIC_5H_CHECKLIST);
  state.note =
    "Proving Ground: Milestone 5H Heretic Legions & Naval Raiders Range (Base Heretics, Trench Ghosts, Knights of Avarice, Naval Raiders, Drowned Choir & Leviathan Shoal).";

  return state;
}


export const HERETIC_5H_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "h5h_dc_hide",
    subfactionGroup: "Heretic Legions",
    stationLabel: "Station 1",
    title: "[DC] ★ Actions → Hide",
    expect: "Grants [HID] hidden_stealth badge behind +0.6\" Cover wall (still hit by BLAST)",
    actorId: "pg_heretic_5h_south_2",
    focusTargetId: "pg_heretic_5h_north_1",
    kind: {
      type: "special_action",
      actionId: "hide",
    },
  },
  {
    id: "h5h_duck_reveal",
    subfactionGroup: "Heretic Legions",
    stationLabel: "Station 1",
    title: "[N_DUCK] Move ≤1.5\" → Reveal [DC]",
    expect: "Approaching within ≤1.5\" clears [HID] stealth flag on [DC]",
    actorId: "pg_heretic_5h_north_1",
    focusTargetId: "pg_heretic_5h_south_2",
    chainFromPrevious: true,
    setup: {
      unitFlags: {
        pg_heretic_5h_south_2: { add: ["hidden_stealth"] },
      },
    },
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 6.3, y: 17.4, z: 0 },
    },
  },
  {
    id: "h5h_nlt_retreat",
    subfactionGroup: "Heretic Legions",
    stationLabel: "Station 1",
    title: "[N_LT] Engaged Auto-Retreat >1\" from [HT]",
    expect: "Staged Retreat + 💀 FREE STRIKE warning from engaged [HT]",
    actorId: "pg_heretic_5h_north_2",
    focusTargetId: "pg_heretic_5h_south_3",
    kind: {
      type: "stage_move",
      mode: "retreat",
      destination: { x: 8.6, y: 20.5, z: 0 },
    },
  },
  {
    id: "h5h_aw_levitate",
    subfactionGroup: "Heretic Legions",
    stationLabel: "Station 2",
    title: "[AW] +3.0\" Roof Move Drop (Levitate)",
    expect: "Levitate skips 3.0\" Fall Injury roll onto z=0 ground",
    actorId: "pg_heretic_5h_south_5",
    focusPoint: { x: 14.2, y: 17.8 },
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 14.2, y: 17.8, z: 0 },
    },
  },
  {
    id: "h5h_aw_direct",
    subfactionGroup: "Heretic Legions",
    stationLabel: "Station 2",
    title: "[AW] Infernal Bomb Direct → [N_MHI]",
    expect: "Direct hit triggers Infernal Strike (DEADLY 3D6)",
    actorId: "pg_heretic_5h_south_5",
    focusTargetId: "pg_heretic_5h_north_3",
    kind: {
      type: "shoot",
      weaponId: "eq_infernalbomb",
      targetId: "pg_heretic_5h_north_3",
    },
  },
  {
    id: "h5h_aw_duck_splash",
    subfactionGroup: "Heretic Legions",
    stationLabel: "Station 2",
    title: "[AW] Infernal Bomb ⊕ Ground Splash → [N_DUCK]",
    expect: "3\" splash across cover wall triggers Duck (-1 InjD) on [N_DUCK]",
    actorId: "pg_heretic_5h_south_5",
    focusTargetId: "pg_heretic_5h_north_1",
    setup: {
      unitPositions: {
        pg_heretic_5h_south_5: { x: 14.2, y: 17.8, z: 0 },
      },
    },
    kind: {
      type: "shoot",
      weaponId: "eq_infernalbomb",
      groundPoint: { x: 5.0, y: 17.6, z: 0 },
    },
  },
  {
    id: "h5h_pal_dash",
    subfactionGroup: "Trench Ghosts",
    stationLabel: "Station 2",
    title: "[PAL] Tank Palanquin Dash Stage",
    expect: "3.0\" Slow and Creeping Dash + [▲+1D] virtual elevation",
    actorId: "pg_heretic_5h_south_6",
    focusPoint: { x: 19.0, y: 12.8 },
    kind: {
      type: "stage_move",
      mode: "dash",
      destination: { x: 19.0, y: 12.8, z: 0 },
    },
  },
  {
    id: "h5h_avp_greed",
    subfactionGroup: "Knights of Avarice",
    stationLabel: "Station 3",
    title: "[AVP] Price of Greed → Armoured [N_MHI] (Plutocracy FT1)",
    expect: "Adds target's Armour (-2) as +2 InjD; joint activation w/ non-ELITE [AVA] makes Risky Rolls non-Risky via Plutocracy",
    actorId: "pg_heretic_5h_south_9",
    focusTargetId: "pg_heretic_5h_north_3",
    kind: {
      type: "special_action",
      actionId: "price_of_greed",
      targetId: "pg_heretic_5h_north_3",
    },
  },
  {
    id: "h5h_ndn_pinned",
    subfactionGroup: "Knights of Avarice",
    stationLabel: "Station 3",
    title: "[N_DN] Inspect Kneel Before Me Pin",
    expect: "↓ STARTING DOWN · ⛔ Pinned Down (Standard of Mammon ≤1\")",
    actorId: "pg_heretic_5h_north_4",
    focusTargetId: "pg_heretic_5h_south_9",
    kind: {
      type: "inspect",
      openTab: "inspector",
    },
  },
  {
    id: "h5h_aby_fade",
    subfactionGroup: "Heretic Naval Raiders",
    stationLabel: "Station 4",
    title: "[ABY] ★ Actions → Fade in Abyssal Tide Marsh",
    expect: "Abyssal Armour grants Fade (+1D RISKY) in Water terrain → [FAD] faded_stealth",
    actorId: "pg_heretic_5h_south_11",
    focusPoint: { x: 23.5, y: 11.7 },
    kind: {
      type: "special_action",
      actionId: "fade",
    },
  },
  {
    id: "h5h_nrr_shark_axe",
    subfactionGroup: "Heretic Naval Raiders",
    stationLabel: "Station 4",
    title: "[NRR] ★ Actions → Blood Frenzy (Shark Tooth Talisman)",
    expect: "Roll-less Consumable grants +1D Melee for rest of Activation near Bloodied [N_BLD3]",
    actorId: "pg_heretic_5h_south_12",
    focusTargetId: "pg_heretic_5h_north_5",
    kind: {
      type: "special_action",
      actionId: "blood_frenzy",
    },
  },
  {
    id: "h5h_dwr_chorus_melee",
    subfactionGroup: "The Drowned Choir",
    stationLabel: "Station 4",
    title: "[DWR] Trench Club → [N_CHOIR] (A Wretched Chorus +1D)",
    expect: "Within 8\" of [DCH]/[LCH] triggers A Wretched Chorus (+1D Melee)",
    actorId: "pg_heretic_5h_south_15",
    focusTargetId: "pg_heretic_5h_north_8",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_heretic_5h_north_8",
    },
  },
  {
    id: "h5h_nchoir_dread_hymns",
    subfactionGroup: "The Drowned Choir",
    stationLabel: "Station 4",
    title: "[N_CHOIR] Fight → [DWR] (Dread Harmony + 12\" Mounting Madness)",
    expect: "Leviathal Chorus [LCH] ≤8\" forces Risky roll (Dread Harmony) + [DCH] 12\" Unholy Hymns −1D",
    actorId: "pg_heretic_5h_north_8",
    focusTargetId: "pg_heretic_5h_south_15",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_heretic_5h_south_15",
    },
  },
  {
    id: "h5h_lsa_frenzy",
    subfactionGroup: "The Leviathan Shoal",
    stationLabel: "Station 4",
    title: "[LSA] Sacrificial Blade → [N_BLD2]",
    expect: "Feeding Frenzy +2D, Warband datasheet rows & [LCH] Dread Harmony",
    actorId: "pg_heretic_5h_south_16",
    focusTargetId: "pg_heretic_5h_north_7",
    kind: {
      type: "melee",
      weaponId: "eq_sacrificialblade",
      targetId: "pg_heretic_5h_north_7",
    },
  },
];

