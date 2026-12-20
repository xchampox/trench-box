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
  makeProvingGroundRectPoints,
  makeProvingGroundCustomPiece,
  buildProvingGroundGuideLog,
  type CustomBenchUnitSpec,
  buildCustomBenchUnitProfile,
} from "./shared";

export const TRENCH_PILGRIMS_5G_CHECKLIST: readonly string[] = [
  'Station 1 (Base Pilgrims & Glory): War Prophet [WP] in -2" Trench (Memento Mori, Laying on of Hands, Trenchant Galero, Holy Grenade vs [DL1]), Castigator [CG] (Enforced Orthodoxy + 6" Path of Righteousness), Punt Gun Pilgrim [PG] touching Martyr Penitent [MP] (Overcharge + Pills contrast), & Stigmatic Nun [SN] on +3" Roof (REGENERATE 1 -> Blessed Stigmata + Agile Diving Charge).',
  'Station 2 (Cavalcade of the Tenth Plague): Prophet [TPW] within 3" of [HT2] (Day of His Wrath IGNORE ARMOUR), Hyssop Weave Nun [HYN] (Purifying Rite Blessing pass), & Sacrificial Lamb Pilgrim [SLP] (Warded by Blood).',
  'Station 3 (Saint Methodius Anchorites): [AS1] (Autocannon Full Auto + Sacred Geometry + Piston Legs Grind to Dust vs Down [HT3]), [AS2] (Trench Mortar 6"-36" High Trajectory + Grand Anchorite Impossible to Stop vs [HT5] + Holy Diesel Engine), & [AS3] (Gas Censer 6" Cloud of Gas + Wrathful Cherub Face Cower Before The Lord vs [HT4]).',
  'Station 4 (Sacred Affliction, Saint Lazarus & Blessed Flock): Lazarist Prophet [LP] (Gift of the Sacrament + Holy Icon Armour IMPERVIOUS), Wrath of God [WOG] (Blood-immune + Holy Icon Shield + Penitent\'s Phylactery vs [HT7]), Blessed Millstone [BM] (5" -> 7" Move unburden vs Down [HT6]), Leper-Knight [LK] (Knightly Code + Sacred Code vs ELITE [HP1]), & unguided Blessed Flock Communicant [BFC] (Guidance >6" Risky, non-ELITE).',
];

export function buildTrenchPilgrims5gBenchState(): MatchState {
  const ruleset = v1_0Ruleset;
  const benchId = "trench_pilgrims_5g";
  const board = { width: 36, height: 36 };
  const state = createBlankMatchState(ruleset, board);

  const terrain: TerrainPiece[] = [
    // Station 1: Sunken -2.0" Pilgrim Trench (blockingZ: -2.0!)
    makeProvingGroundCustomPiece({
      id: "pg_5g_trench_west",
      label: 'Pilgrim Trench (-2")',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(2.0, 12.0, 10.0, 16.0),
    }),
    // Station 1: +3.0" Chapel Roof for Stigmatic Nun Agile Diving Charge
    makeProvingGroundCustomPiece({
      id: "pg_5g_roof_west",
      label: 'Chapel Roof (+3")',
      presetId: "ruin_roof",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "climbable", "blocking", "solid"],
      points: makeProvingGroundRectPoints(2.0, 4.0, 8.0, 10.0),
    }),
    // Station 2/3: Low >=0.5" Sandbag Parapet
    makeProvingGroundCustomPiece({
      id: "pg_5g_wall_mid",
      label: 'Sandbag Parapet (0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(15.0, 16.5, 21.0, 17.5),
    }),
    // Station 4: Reliquary Cover Wall
    makeProvingGroundCustomPiece({
      id: "pg_5g_wall_east",
      label: 'Reliquary Wall (1.5")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 1.5,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(25.0, 18.0, 30.0, 19.0),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_5g_west",
      label: "OBJ W",
      kind: "objective",
      x: 6.0,
      y: 18.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5g_mid",
      label: "OBJ C",
      kind: "objective",
      x: 18.0,
      y: 18.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5g_east",
      label: "OBJ E",
      kind: "objective",
      x: 30.0,
      y: 18.0,
      z: 0,
      controlledBy: "neutral",
    },
  ];

  const southSpecs: CustomBenchUnitSpec[] = [
    // Station 1 — Base Trench Pilgrims & Glory
    {
      code: "WP",
      name: "War Prophet (Memento / Galero)",
      modelId: "md_warprophet",
      factionId: "fc_trenchpilgrim",
      equipmentIds: [
        "eq_boltactionrifle",
        "eq_sword",
        "eq_standardarmour",
        "eq_trenchantgalero",
        "eq_holygrenade",
      ],
      x: 4.0,
      y: 14.0,
      z: -2.0,
      markers: { blood: 1 },
    },
    {
      code: "CG",
      name: "Castigator (Path / Orthodoxy)",
      modelId: "md_castigator",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_boltactionrifle", "eq_flail", "eq_standardarmour"],
      x: 7.5,
      y: 14.0,
      z: -2.0,
    },
    {
      code: "PG",
      name: "Trench Pilgrim (Punt Gun + Pills)",
      modelId: "md_trenchpilgrim",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_puntgun", "eq_trenchclub", "eq_martyrdompills"],
      x: 9.0,
      y: 10.0,
      z: 0,
      flags: ["martyrdom_pills"],
    },
    {
      code: "MP",
      name: "Martyr Penitent (Pills Immune)",
      modelId: "md_trenchpilgrim",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_flail", "eq_martyrdompills"],
      upgradeIds: ["ab_martyrpenitent"],
      x: 10.0,
      y: 10.0,
      z: 0,
    },
    {
      code: "SN",
      name: "Stigmatic Nun (Roof Stigmata)",
      modelId: "md_stigmaticnun",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_pistol", "eq_sword", "eq_warcross"],
      x: 5.0,
      y: 7.0,
      z: 3.0,
      markers: { blood: 2 },
    },
    // Station 2 — Cavalcade of the Tenth Plague
    {
      code: "TPW",
      name: "Tenth Plague Prophet (Wrath)",
      modelId: "md_warprophet_tenthplague",
      factionId: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      equipmentIds: ["eq_pistol", "eq_sword", "eq_standardarmour"],
      x: 14.5,
      y: 19.5,
      z: 0,
    },
    {
      code: "HYN",
      name: "Hyssop Nun (Purifying Rite)",
      modelId: "md_stigmaticnun",
      factionId: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      equipmentIds: ["eq_pistol", "eq_sword", "eq_hyssopweave"],
      x: 14.5,
      y: 13.5,
      z: 0,
      markers: { blessing: 2 },
    },
    {
      code: "SLP",
      name: "Sacrificial Lamb Pilgrim",
      modelId: "md_trenchpilgrim",
      factionId: "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub", "eq_sacrificiallamb"],
      x: 17.5,
      y: 13.5,
      z: 0,
    },
    // Station 3 — War Pilgrimage of Saint Methodius Anchorites
    {
      code: "AS1",
      name: "Anchorite #1 (Autocannon / Piston)",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
      equipmentIds: ["eq_autocannon", "eq_sacredgeometry", "eq_pistonlegs"],
      x: 20.5,
      y: 20.5,
      z: 0,
    },
    {
      code: "AS2",
      name: "Anchorite #2 (Mortar / Grand / Diesel)",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
      equipmentIds: [
        "eq_trenchmortar",
        "eq_grandanchorite",
        "eq_holydieselengine",
      ],
      x: 22.0,
      y: 10.0,
      z: 0,
    },
    {
      code: "AS3",
      name: "Anchorite #3 (Gas Censer / Cherub)",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
      equipmentIds: ["eq_gascenser", "eq_wrathfulcherubface"],
      x: 23.5,
      y: 20.5,
      z: 0,
    },
    // Station 4 — Sacred Affliction, Knights of Saint Lazarus & Blessed Flock
    {
      code: "LP",
      name: "Lazarist Prophet (Sacrament / Icon)",
      modelId: "md_lazaristprophet",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
      equipmentIds: ["eq_shotgun", "eq_sword", "eq_holyiconarmour"],
      x: 28.0,
      y: 14.0,
      z: 0,
      markers: { infection: 2, blood: 1 },
    },
    {
      code: "WOG",
      name: "Leper-Pilgrim (Wrath / Phylactery)",
      modelId: "md_leperpilgrims",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
      equipmentIds: [
        "eq_flail",
        "eq_holyiconshield",
        "eq_penitentsphylactery",
      ],
      upgradeIds: ["ab_wrathofgod"],
      x: 28.5,
      y: 22.0,
      z: 0,
    },
    {
      code: "BM",
      name: "Leper-Pilgrim (Blessed Millstone)",
      modelId: "md_leperpilgrims",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
      equipmentIds: ["eq_flail", "eq_blessedmillstone"],
      x: 31.0,
      y: 22.0,
      z: 0,
    },
    {
      code: "LK",
      name: "Leper-Knight (Knightly / Sacred Code)",
      modelId: "md_leperknight",
      factionId:
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      equipmentIds: ["eq_greatsword", "eq_raggedvestments"],
      x: 33.0,
      y: 22.0,
      z: 0,
      markers: { blood: 1 },
    },
    {
      code: "BFC",
      name: "Blessed Flock Communicant (Unguided)",
      modelId: "md_lazaristcommunicant",
      factionId:
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
      equipmentIds: ["eq_greatsword"],
      x: 32.5,
      y: 9.0,
      z: 0,
    },
  ];

  const northSpecs: CustomBenchUnitSpec[] = [
    {
      code: "DL1",
      name: "Hell Knight (DEMONIC Target)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_hellblade"],
      x: 5.0,
      y: 18.0,
      z: 0,
    },
    {
      code: "HT1",
      name: "Heretic Trooper (Down Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchknife"],
      x: 9.5,
      y: 7.0,
      z: 0,
      flags: ["down"],
    },
    {
      code: "HT2",
      name: "Heretic Trooper (Day of His Wrath)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 14.5,
      y: 22.0,
      z: 0,
    },
    {
      code: "HT3",
      name: "Heretic Trooper (Down Grind Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 20.5,
      y: 22.6,
      z: 0,
      flags: ["down"],
    },
    {
      code: "HT4",
      name: "Heretic Trooper (Cherub Victim)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 23.5,
      y: 22.6,
      z: 0,
    },
    {
      code: "HT5",
      name: "Heretic Trooper (Engaged Grand AS2)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 22.0,
      y: 12.1,
      z: 0,
    },
    {
      code: "HT7",
      name: "Heretic Trooper (Phylactery Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 28.5,
      y: 23.9,
      z: 0,
    },
    {
      code: "HT6",
      name: "Heretic Trooper (Down Millstone)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 31.0,
      y: 23.8,
      z: 0,
      flags: ["down"],
      markers: { blood: 2 },
    },
    {
      code: "HP1",
      name: "Heretic Priest (ELITE Target)",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_sword", "eq_standardarmour"],
      x: 33.0,
      y: 24.0,
      z: 0,
    },
  ];

  const southProfiles = southSpecs.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "south", idx, spec)
  );
  const northProfiles = northSpecs.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "north", idx, spec)
  );

  state.turn = 1;
  state.maxTurns = CLAIM_NO_MANS_LAND_SCENARIO.maxTurns;
  state.activeSide = "south";
  state.activeActivation = null;
  state.pendingReaction = null;
  state.rosters = {
    south: {
      name: "Pilgrim Procession (M5G)",
      faction: "fc_trenchpilgrim",
      profiles: southProfiles,
    },
    north: {
      name: "Heretic & Court Targets (M5G)",
      faction: "fc_hereticlegion",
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

  const CAMPAIGN_GLORY_ALLOWED = new Set([
    "eq_trenchantgalero",
    "eq_holygrenade",
  ]);
  const placedOrderUnitIds: string[] = [];
  const validateAndPlace = (
    side: Side,
    profiles: UnitProfile[],
    specs: CustomBenchUnitSpec[]
  ) => {
    for (let i = 0; i < profiles.length; i++) {
      const profile = profiles[i];
      const spec = specs[i];
      const report = validateUnitLoadout({
        state,
        catalog: ruleset.catalog,
        factionId: spec.factionId,
        profile,
        sandboxOverride: false,
      });
      const violations = [...report.violations];
      const catModel = resolveCatalogModel(ruleset.catalog, profile.modelId);
      const armById = new Map(
        resolveMergedFactionArmouryEntries(ruleset.catalog, spec.factionId).map(
          (a) => [a.itemId.toLowerCase(), a]
        )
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
        if (innateEqSet.has(lowId) || CAMPAIGN_GLORY_ALLOWED.has(lowId)) {
          continue;
        }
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

  state.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5701,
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
  state.combatLog = buildProvingGroundGuideLog(
    benchId,
    TRENCH_PILGRIMS_5G_CHECKLIST
  );
  state.note =
    "Proving Ground: Milestone 5G Trench Pilgrims & Procession of the Sacred Affliction Range (Base Pilgrims, Cavalcade of the Tenth Plague, War Pilgrimage of Saint Methodius, Sacred Affliction, Knights of Saint Lazarus & Blessed Flock).";

  return state;
}


export const TRENCH_PILGRIMS_5G_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "tp5g_wp_holygrenade",
    subfactionGroup: "Trench Pilgrims",
    stationLabel: "Station 1",
    title: "[WP] -2.0\" Trench Holy Grenade → DEMONIC [DL1]",
    expect: "+1 InjD vs DEMONIC + Trenchant Galero",
    actorId: "pg_trench_pilgrims_5g_south_1",
    focusTargetId: "pg_trench_pilgrims_5g_north_1",
    kind: {
      type: "shoot",
      weaponId: "eq_holygrenade",
      targetId: "pg_trench_pilgrims_5g_north_1",
    },
  },
  {
    id: "tp5g_wp_laying_hands",
    subfactionGroup: "Trench Pilgrims",
    stationLabel: "Station 1",
    title: "[WP] ★ Actions → Laying on of Hands",
    expect: "Removes 1 Blood (3 on Crit) on self or friendly within 6\"",
    actorId: "pg_trench_pilgrims_5g_south_1",
    focusTargetId: "pg_trench_pilgrims_5g_south_1",
    kind: {
      type: "special_action",
      actionId: "laying_on_of_hands",
      targetId: "pg_trench_pilgrims_5g_south_1",
    },
  },
  {
    id: "tp5g_cg_orthodoxy",
    subfactionGroup: "Trench Pilgrims",
    stationLabel: "Station 1",
    title: "[CG] ★ Actions → Enforced Orthodoxy",
    expect: "Triggers +1D stand-up aura (Path of Righteousness 6\")",
    actorId: "pg_trench_pilgrims_5g_south_2",
    kind: {
      type: "special_action",
      actionId: "enforced_orthodoxy",
    },
  },
  {
    id: "tp5g_pg_puntgun_oc",
    subfactionGroup: "Trench Pilgrims",
    stationLabel: "Station 1",
    title: "[PG] Punt Gun Overcharge → [DL1]",
    expect: "BLAST 3\", +1 self-Blood, ends Activation (braced by [MP])",
    actorId: "pg_trench_pilgrims_5g_south_3",
    focusTargetId: "pg_trench_pilgrims_5g_north_1",
    kind: {
      type: "shoot",
      weaponId: "eq_puntgun",
      targetId: "pg_trench_pilgrims_5g_north_1",
      firingMode: "overcharge",
    },
  },
  {
    id: "tp5g_sn_diving_charge",
    subfactionGroup: "Trench Pilgrims",
    stationLabel: "Station 1",
    title: "[SN] +3.0\" Roof Diving Charge → [HT1]",
    expect: "REGENERATE 1 → Blessed Stigmata + Agile +1D Diving Charge",
    actorId: "pg_trench_pilgrims_5g_south_5",
    focusTargetId: "pg_trench_pilgrims_5g_north_2",
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 8.51, y: 7.0, z: 0 },
      chargeTargetId: "pg_trench_pilgrims_5g_north_2",
    },
  },
  {
    id: "tp5g_tpw_wrath",
    subfactionGroup: "Cavalcade of the Tenth Plague",
    stationLabel: "Station 2",
    title: "[TPW] ★ Actions → Day of His Wrath → [HT2]",
    expect: "3\" IGNORE ARMOUR Tenth Plague smite on [HT2]",
    actorId: "pg_trench_pilgrims_5g_south_6",
    focusTargetId: "pg_trench_pilgrims_5g_north_3",
    kind: {
      type: "special_action",
      actionId: "day_of_his_wrath",
      targetId: "pg_trench_pilgrims_5g_north_3",
    },
  },
  {
    id: "tp5g_hyn_purifying",
    subfactionGroup: "Cavalcade of the Tenth Plague",
    stationLabel: "Station 2",
    title: "[HYN] ★ Actions → Purifying Rite → [SLP]",
    expect: "Passes Blessing Marker onto Warded by Blood [SLP]",
    actorId: "pg_trench_pilgrims_5g_south_7",
    focusTargetId: "pg_trench_pilgrims_5g_south_8",
    kind: {
      type: "special_action",
      actionId: "purifying_rite",
      targetId: "pg_trench_pilgrims_5g_south_8",
    },
  },
  {
    id: "tp5g_as1_autocannon",
    subfactionGroup: "War Pilgrimage of Saint Methodius",
    stationLabel: "Station 3",
    title: "[AS1] Autocannon Full Auto → [HT2]",
    expect: "AUTOMATIC 5, RISKY, RELOAD + Sacred Geometry +1D",
    actorId: "pg_trench_pilgrims_5g_south_9",
    focusTargetId: "pg_trench_pilgrims_5g_north_3",
    setup: {
      unitPositions: {
        pg_trench_pilgrims_5g_south_9: { x: 20.5, y: 19.3, z: 0 },
      },
    },
    kind: {
      type: "shoot",
      weaponId: "eq_autocannon",
      targetId: "pg_trench_pilgrims_5g_north_3",
      firingMode: "full_auto",
    },
  },
  {
    id: "tp5g_as1_grind",
    subfactionGroup: "War Pilgrimage of Saint Methodius",
    stationLabel: "Station 3",
    title: "[AS1] ★ Actions → Grind to Dust → Down [HT3]",
    expect: "Piston Legs stomp vs engaged Down [HT3]",
    actorId: "pg_trench_pilgrims_5g_south_9",
    focusTargetId: "pg_trench_pilgrims_5g_north_4",
    kind: {
      type: "special_action",
      actionId: "grind_to_dust",
      targetId: "pg_trench_pilgrims_5g_north_4",
    },
  },
  {
    id: "tp5g_as2_grand_move",
    subfactionGroup: "War Pilgrimage of Saint Methodius",
    stationLabel: "Station 3",
    title: "[AS2] Grand Anchorite Engaged Move",
    expect: "Impossible to Stop breaks engagement from [HT5] with no Free Strike",
    actorId: "pg_trench_pilgrims_5g_south_10",
    focusTargetId: "pg_trench_pilgrims_5g_north_6",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 22.0, y: 8.5, z: 0 },
    },
  },
  {
    id: "tp5g_as2_mortar",
    subfactionGroup: "War Pilgrimage of Saint Methodius",
    stationLabel: "Station 3",
    title: "[AS2] Trench Mortar → [HT2]",
    expect: "≥6\" valid High Trajectory shot outside <6\" deadzone",
    actorId: "pg_trench_pilgrims_5g_south_10",
    focusTargetId: "pg_trench_pilgrims_5g_north_3",
    chainFromPrevious: true,
    setup: {
      unitPositions: {
        pg_trench_pilgrims_5g_south_10: { x: 22.0, y: 8.5, z: 0 },
      },
    },
    kind: {
      type: "shoot",
      weaponId: "eq_trenchmortar",
      targetId: "pg_trench_pilgrims_5g_north_3",
    },
  },
  {
    id: "tp5g_as3_gascenser",
    subfactionGroup: "War Pilgrimage of Saint Methodius",
    stationLabel: "Station 3",
    title: "[AS3] Gas Censer Cloud of Gas",
    expect: "6\" no-roll AoE hits all models regardless of LoS",
    actorId: "pg_trench_pilgrims_5g_south_11",
    focusTargetId: "pg_trench_pilgrims_5g_north_5",
    setup: {
      unitPositions: {
        pg_trench_pilgrims_5g_south_11: { x: 23.5, y: 19.3, z: 0 },
      },
    },
    kind: {
      type: "shoot",
      weaponId: "eq_gascenser",
      targetId: "pg_trench_pilgrims_5g_north_5",
      firingMode: "cloud_of_gas",
    },
  },
  {
    id: "tp5g_ht4_cherub_inspect",
    subfactionGroup: "War Pilgrimage of Saint Methodius",
    stationLabel: "Station 3",
    title: "[HT4] Inspect Wrathful Cherub Face Lock",
    expect: "Cower Before The Lord: no Risky actions, mandatory Retreat",
    actorId: "pg_trench_pilgrims_5g_north_5",
    focusTargetId: "pg_trench_pilgrims_5g_south_11",
    kind: {
      type: "inspect",
      openTab: "inspector",
    },
  },
  {
    id: "tp5g_lp_sacrament",
    subfactionGroup: "Procession of the Sacred Affliction",
    stationLabel: "Station 4",
    title: "[LP] ★ Actions → Gift of the Sacrament",
    expect: "Post-roll choice: removes 1/3 Blood or 1/3 Infection on self/ally within 6\"",
    actorId: "pg_trench_pilgrims_5g_south_12",
    focusTargetId: "pg_trench_pilgrims_5g_south_12",
    kind: {
      type: "special_action",
      actionId: "gift_of_the_sacrament",
      targetId: "pg_trench_pilgrims_5g_south_12",
    },
  },
  {
    id: "tp5g_bm_millstone",
    subfactionGroup: "Procession of the Sacred Affliction",
    stationLabel: "Station 4",
    title: "[BM] Blessed Millstone Flail → Down [HT6]",
    expect: "5\" → 7\" Move unburden when killing Down [HT6]",
    actorId: "pg_trench_pilgrims_5g_south_14",
    focusTargetId: "pg_trench_pilgrims_5g_north_8",
    kind: {
      type: "melee",
      weaponId: "eq_flail",
      targetId: "pg_trench_pilgrims_5g_north_8",
    },
  },
  {
    id: "tp5g_lk_knightly",
    subfactionGroup: "The Knights of Saint Lazarus",
    stationLabel: "Station 4",
    title: "[LK] Great Sword → ELITE [HP1]",
    expect: "Knightly Code vs ELITE + Sacred Code no-Retreat",
    actorId: "pg_trench_pilgrims_5g_south_15",
    focusTargetId: "pg_trench_pilgrims_5g_north_9",
    kind: {
      type: "melee",
      weaponId: "eq_greatsword",
      targetId: "pg_trench_pilgrims_5g_north_9",
    },
  },
  {
    id: "tp5g_bfc_guidance_inspect",
    subfactionGroup: "Procession of the Blessed Flock",
    stationLabel: "Station 4",
    title: "[BFC] Inspect Unguided Guidance >6\" Pill",
    expect: "⚠ RISKY ROLLS (Guidance >6\") badge on unguided Communicant",
    actorId: "pg_trench_pilgrims_5g_south_16",
    kind: {
      type: "inspect",
      openTab: "inspector",
    },
  },
];

