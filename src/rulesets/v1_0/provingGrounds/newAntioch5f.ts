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
 * Bench #2: New Antioch, Prussia & Red Brigade Proving Ground (`new_antioch_5f`)
 * ========================================================================== */

export const NEW_ANTIOCH_5F_CHECKLIST: string[] = [
  'Station 1 (SW • -2.0" Trench, x~7", y~12.5"): Base NA [CE] Combat Engineer (Engineer Body Armour -2, NEGATE SHRAPNEL, Ballistic Box -1 InjD, Fortify ACTION) vs North [N_SHRP] Frag Grenades (SHRAPNEL) & Anti-Materiel Rifle (IGNORE ARMOUR).',
  'Station 2 (Center-W • x~15", y~10–19"): Prussian [HPT] Hauptmann (Tank-Splitter Sword Melt Armour) vs armoured [N_ARM] (-2) & unarmoured [N_UNARM] (0), plus [STS] Stosstruppen (+4" Masters of the Grenade = 12" onto [N_TR3] & +1D Rapid Assault Dash).',
  'Station 3 (Center-E • +3.0" Roof, x~22.9", y~14.5"): [SP] Sniper Priest (2 Blood: Absolute Faith + Aim ACTION +2D Ranged) overlooking [N_TR2]; ground [LEC] Papal Lector (Supreme Pontiff\'s Crucifix + Arise and be Healed!) next to Down [HW] Abyssinian Holy Warrior (Shotel, Anfarro, Holy Water, Tabot).',
  'Station 4 (East • x~28–32", y~12–22"): Éire [BRS] Berserker (Shield legal, 0 Armour, 0 Blood) & [EC] Éire Cleric (Away Serpents! vs 50mm [N_WLF], no Onward aura), plus Red Brigade [CC] Crimson Communicant (2 Blood: Strength through Pain) & p.8 [DOG] Guard Dog.',
  'Station 5 (NW • x~8–14", y~27–33"): Kingdom of Alba [ALB] Shock Trooper (Reiver Legacy 1H Lochaber Axe + Rampant Charge IGNORE DEFENDED OBSTACLE across +0.75" wall vs [N_ALB]) & [AMH] Mechanized Heavy (Celtic Machine Armour D6" Charge + Melee-focused +1D vs [N_ALB2]).',
];


export function buildNewAntioch5fBenchState(): MatchState {
  const ruleset = v1_0Ruleset;
  const benchId = "new_antioch_5f";
  const board = { width: 36, height: 36 };
  const state = createBlankMatchState(ruleset, board);

  const terrain: TerrainPiece[] = [
    // Station 1 — -2.0" Sunken Trench for Base NA Combat Engineer
    makeProvingGroundCustomPiece({
      id: "pg_na5f_st1_sunken_trench",
      label: 'Station 1 Engineer Trench (-2.0" Floor)',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(4.0, 11.0, 10.0, 14.0),
    }),
    // Station 2 — Low sandbag cover flanking the Prussia assault lane
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "pg_na5f_st2_barricade",
      center: { x: 11.8, y: 15.0 },
      rotDeg: 90,
      label: "Prussia Breach Barricade",
    }),
    // Station 3 — +3.0" Elevated Sniper Roof (`ruin_l_corner`)
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "pg_na5f_st3_roof",
      center: { x: 22.0, y: 15.5 },
      rotDeg: 0,
      label: 'OBJ 1 — Sniper Bastion (+3.0" Roof)',
      compoundId: "pg_na5f_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),
    // Station 5 — Low +0.75" Defended Obstacle Wall for Kingdom of Alba Rampant Charge / Lochaber Axe
    makeProvingGroundCustomPiece({
      id: "pg_na5f_st5_alba_wall",
      label: 'Station 5 Alba Defended Obstacle (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(6.5, 29.0, 11.0, 29.4),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_1",
      label: "OBJ 1 — Sniper Bastion",
      kind: "objective",
      x: 22.0,
      y: 15.5,
      z: 0,
      controlledBy: "south",
    },
  ];

  const southSpecs: CustomBenchUnitSpec[] = [
    // Station 1: Base NA Combat Engineer in -2.0" Trench
    {
      code: "CE",
      name: "Combat Engineer Brandt",
      modelId: "md_combatengineer",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_submachinegun", "eq_satchelcharge"],
      x: 7.0,
      y: 12.5,
      z: -2.0,
      rot: 0,
    },
    // Station 2: Prussian Hauptmann (Tank-Splitter + Rapid Assault) & Stosstruppen (+4" Grenades)
    {
      code: "HPT",
      name: "Hauptmann von Falken",
      modelId: "md_hauptmann",
      factionId: "fc_newantioch_fv_freestateofprussia",
      equipmentIds: ["eq_tanksplittersword", "eq_reinforcedarmour", "eq_combathelmet"],
      upgradeIds: ["ab_rapidassault"],
      fireteamId: "ft_1",
      fireteamKind: "prussia_expert",
      x: 15.0,
      y: 17.5,
      z: 0,
      rot: 0,
    },
    {
      code: "STS",
      name: "Stosstruppen Grenadier",
      modelId: "md_stosstruppen",
      factionId: "fc_newantioch_fv_freestateofprussia",
      equipmentIds: ["eq_grenades", "eq_submachinegun", "eq_trenchclub"],
      upgradeIds: ["ab_rapidassault"],
      fireteamId: "ft_1",
      fireteamKind: "prussia_expert",
      x: 15.5,
      y: 10.5,
      z: 0,
      rot: 0,
    },
    // Station 3: Sniper Priest (+3.0" roof) + Papal Lector (Crucifix) + Down Abyssinian Holy Warrior
    {
      code: "SP",
      name: "Sniper Priest Cassian",
      modelId: "md_sniperpriest",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sniperrifle", "eq_trenchknife"],
      x: 22.9,
      y: 14.5,
      z: 3.0,
      rot: 0,
      markers: { blood: 2 },
    },
    {
      code: "LEC",
      name: "Papal Lector Severinus",
      modelId: "md_trenchcleric_lector",
      factionId: "fc_newantioch_fv_papalstatesinterventionforce",
      equipmentIds: [
        "eq_supremepontiffscrucifix",
        "eq_semiautomaticrifle",
        "eq_trenchclub",
        "eq_standardarmour",
      ],
      x: 20.2,
      y: 9.5,
      z: 0,
      rot: 0,
    },
    {
      code: "HW",
      name: "Abyssinian Holy Warrior",
      modelId: "md_holywarrior",
      factionId: "fc_newantioch_fv_expeditionaryforcesofabyssinia",
      equipmentIds: [
        "eq_shotel",
        "eq_anfarrowarriorscrown",
        "eq_holywateroflalibela",
        "eq_tabot",
        "eq_standardarmour",
      ],
      x: 22.2,
      y: 9.5,
      z: 0,
      rot: 0,
      markers: { blood: 2, blessing: 1 },
      flags: ["down", "holy_water_lalibela"],
    },
    // Station 4: Éire Berserker & Cleric + Red Brigade Crimson Communicant & p.8 Guard Dog
    {
      code: "BRS",
      name: "Eire Berserker Fionn",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch_fv_eirerangers",
      equipmentIds: ["eq_sword", "eq_trenchshield", "eq_grenades"],
      upgradeIds: ["ab_berserker"],
      x: 28.5,
      y: 16.0,
      z: 0,
      rot: 0,
    },
    {
      code: "EC",
      name: "Eire Cleric Padraig",
      modelId: "md_trenchcleric_eire",
      factionId: "fc_newantioch_fv_eirerangers",
      equipmentIds: ["eq_semiautomaticrifle", "eq_trenchclub", "eq_standardarmour"],
      x: 28.5,
      y: 12.2,
      z: 0,
      rot: 0,
    },
    {
      code: "CC",
      name: "Crimson Communicant",
      modelId: "md_crimsoncommunicant",
      factionId: "fc_newantioch_fv_theredbrigade",
      equipmentIds: ["eq_greatsword", "eq_standardarmour"],
      fireteamId: "ft_2",
      fireteamKind: "red_brigade_loyal_hound",
      x: 31.8,
      y: 16.5,
      z: 0,
      rot: 0,
      markers: { blood: 2 },
    },
    {
      code: "DOG",
      name: "Red Brigade Guard Dog",
      modelId: "md_trenchdogsoftheredbrigade",
      factionId: "fc_newantioch_fv_theredbrigade",
      equipmentIds: ["eq_grenades"],
      upgradeIds: ["ab_guarddog"],
      fireteamId: "ft_2",
      fireteamKind: "red_brigade_loyal_hound",
      x: 31.8,
      y: 13.0,
      z: 0,
      rot: 0,
    },
    // Station 5: Kingdom of Alba Assault Detachment (Reiver Legacy Lochaber Axe + Celtic Machine Armour)
    {
      code: "ALB",
      name: "Alba Shock Trooper (Lochaber Axe)",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch_fv_kingdomofalbaassaultdetachment",
      equipmentIds: ["eq_lochaberaxe", "eq_trenchclub", "eq_standardarmour"],
      x: 8.5,
      y: 28.4,
      z: 0,
      rot: 0,
    },
    {
      code: "AMH",
      name: "Alba Mechanized Heavy (Celtic Armour)",
      modelId: "md_mechanisedheavyinfantry",
      factionId: "fc_newantioch_fv_kingdomofalbaassaultdetachment",
      equipmentIds: ["eq_machinearmour", "eq_greatsword"],
      x: 14.0,
      y: 27.5,
      z: 0,
      rot: 0,
    },
  ];

  const northSpecs: CustomBenchUnitSpec[] = [
    // Station 1 opposing SHRAPNEL + IGNORE ARMOUR test rig at northern trench lip (clear pit LoS onto -2.0" [CE])
    {
      code: "N_SHRP",
      name: "Heretic Bombardier Anointed",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_antimaterielrifle", "eq_grenades"],
      x: 7.0,
      y: 14.9,
      z: 0,
      rot: 180,
    },
    // Station 2 Melt Armour targets: Armoured (-2) & Unarmoured (0) + 11" Grenade target
    {
      code: "N_ARM",
      name: "Armoured Anointed (-2)",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_greatsword", "eq_submachinegun"],
      x: 13.8,
      y: 18.8,
      z: 0,
      rot: 180,
    },
    {
      code: "N_UNARM",
      name: "Unarmoured Heretic (0)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 16.2,
      y: 18.8,
      z: 0,
      rot: 180,
    },
    {
      code: "N_TR3",
      name: "Heretic Grenade Target (11\")",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchknife"],
      x: 15.5,
      y: 21.5,
      z: 0,
      rot: 180,
    },
    // Station 3 Sniper Priest target
    {
      code: "N_TR2",
      name: "Heretic Overwatch Target",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 22.9,
      y: 25.0,
      z: 0,
      rot: 180,
    },
    // Station 4 50mm Away Serpents! target + Chorister target
    {
      code: "N_WLF",
      name: "War Wolf Assault Beast (50mm)",
      modelId: "md_warwolfassaultbeast",
      factionId: "fc_hereticlegion",
      equipmentIds: [],
      x: 28.5,
      y: 22.0,
      z: 0,
      rot: 180,
    },
    {
      code: "N_CH",
      name: "Heretic Chorister",
      modelId: "md_hereticchorister",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_sacrificialblade", "eq_standardarmour"],
      x: 31.8,
      y: 18.5,
      z: 0,
      rot: 180,
    },
    // Station 3 Abyssinia Shotel target (Trench Shield + Standard Armour = -2; Shotel bypasses Shield to -1)
    {
      code: "N_SHD",
      name: "Heretic Shieldbearer (Shotel Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchshield", "eq_standardarmour", "eq_trenchclub"],
      x: 22.2,
      y: 11.15,
      z: 0,
      rot: 180,
    },
    // Station 5 Kingdom of Alba targets (Defended Obstacle & Celtic Machine Armour Charge)
    {
      code: "N_ALB",
      name: "Heretic Wall Defender (Alba Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 8.5,
      y: 29.95,
      z: 0,
      rot: 180,
    },
    {
      code: "N_ALB2",
      name: "Heretic Trooper (Celtic Charge Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
      x: 14.0,
      y: 32.5,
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
      name: "New Antioch 5F Coalition (NA / Abyssinia / Papal / Eire / Prussia / Alba / Red Brigade)",
      faction: "fc_newantioch",
      profiles: southProfiles,
    },
    north: {
      name: "Heretic Legion Opposing Force",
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
    seed: 5601,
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
  state.combatLog = buildProvingGroundGuideLog(benchId, NEW_ANTIOCH_5F_CHECKLIST);
  state.note =
    "Proving Ground: Milestone 5F New Antioch, Prussia & Red Brigade Range (4 stations: -2\" Engineer Trench, Melt Armour & +4\" Grenades, +3\" Sniper Roof & Crucifix/Healers, Eire & Red Brigade).";

  return state;
}


export const NEW_ANTIOCH_5F_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "na5f_shrapnel_pit",
    subfactionGroup: "Principality of New Antioch",
    stationLabel: "Station 1",
    title: "[N_SHRP] Frag Grenades → -2.0\" [CE]",
    expect: "Clear north-lip pit LoS, NEGATE SHRAPNEL + Ballistic Box (-1 InjD)",
    actorId: "pg_new_antioch_5f_north_1",
    focusTargetId: "pg_new_antioch_5f_south_1",
    kind: {
      type: "shoot",
      weaponId: "eq_grenades",
      targetId: "pg_new_antioch_5f_south_1",
    },
  },
  {
    id: "na5f_amr_pit",
    subfactionGroup: "Principality of New Antioch",
    stationLabel: "Station 1",
    title: "[N_SHRP] Anti-Materiel Rifle → [CE]",
    expect: "IGNORE ARMOUR bypasses Engineer Body Armour (-2)",
    actorId: "pg_new_antioch_5f_north_1",
    focusTargetId: "pg_new_antioch_5f_south_1",
    kind: {
      type: "shoot",
      weaponId: "eq_antimaterielrifle",
      targetId: "pg_new_antioch_5f_south_1",
    },
  },
  {
    id: "na5f_sp_aim",
    subfactionGroup: "Principality of New Antioch",
    stationLabel: "Station 3",
    title: "[SP] +3.0\" Roof Aim ACTION",
    expect: "Absolute Faith ignores 2-Blood penalty, grants +2D Ranged",
    actorId: "pg_new_antioch_5f_south_4",
    focusTargetId: "pg_new_antioch_5f_north_5",
    kind: {
      type: "special_action",
      actionId: "aim",
    },
  },
  {
    id: "na5f_lec_heal",
    subfactionGroup: "Papal States Intervention Force",
    stationLabel: "Station 3",
    title: "[LEC] Arise and be Healed! → Down [HW]",
    expect: "Papal Lector Crucifix heal & stand-up action on Down [HW]",
    actorId: "pg_new_antioch_5f_south_5",
    focusTargetId: "pg_new_antioch_5f_south_6",
    kind: {
      type: "special_action",
      actionId: "arise_and_be_healed",
      targetId: "pg_new_antioch_5f_south_6",
    },
  },
  {
    id: "na5f_hw_blessed_psalm",
    subfactionGroup: "Expeditionary Forces of Abyssinia",
    stationLabel: "Station 3",
    title: "[HW] ★ Actions → Blessed Psalm → [LEC]",
    expect: "Roll-less Holy Warrior Blessed Psalm transfers 1 Blessing Marker to friendly [LEC]",
    actorId: "pg_new_antioch_5f_south_6",
    focusTargetId: "pg_new_antioch_5f_south_5",
    setup: {
      unitFlags: {
        pg_new_antioch_5f_south_6: { remove: ["down"] },
      },
    },
    kind: {
      type: "special_action",
      actionId: "blessed_psalm",
      targetId: "pg_new_antioch_5f_south_5",
    },
  },
  {
    id: "na5f_hw_shotel_shield",
    subfactionGroup: "Expeditionary Forces of Abyssinia",
    stationLabel: "Station 3",
    title: "[HW] Shotel → Shielded [N_SHD] (Bypass Shield)",
    expect: "Shotel ignores Trench Shield −1 Armour (−2 → −1) on [N_SHD] alongside Anfarro & Tabot",
    actorId: "pg_new_antioch_5f_south_6",
    focusTargetId: "pg_new_antioch_5f_north_8",
    setup: {
      unitFlags: {
        pg_new_antioch_5f_south_6: { remove: ["down"] },
      },
    },
    kind: {
      type: "melee",
      weaponId: "eq_shotel",
      targetId: "pg_new_antioch_5f_north_8",
    },
  },
  {
    id: "na5f_ec_serpents",
    subfactionGroup: "Éire Rangers",
    stationLabel: "Station 4",
    title: "[EC] Away Serpents! → 50mm [N_WLF]",
    expect: "Éire Cleric pushes/repels 50mm War Wolf (no Onward aura)",
    actorId: "pg_new_antioch_5f_south_8",
    focusTargetId: "pg_new_antioch_5f_north_6",
    kind: {
      type: "special_action",
      actionId: "away_serpents",
      targetId: "pg_new_antioch_5f_north_6",
    },
  },
  {
    id: "na5f_hpt_armoured",
    subfactionGroup: "Free State of Prussia",
    stationLabel: "Station 2",
    title: "[HPT] Tank-Splitter Sword → Armoured [N_ARM]",
    expect: "Melt Armour (Set 6) ~54% Kill vs -2 Armour",
    actorId: "pg_new_antioch_5f_south_2",
    focusTargetId: "pg_new_antioch_5f_north_2",
    kind: {
      type: "melee",
      weaponId: "eq_tanksplittersword",
      targetId: "pg_new_antioch_5f_north_2",
    },
  },
  {
    id: "na5f_hpt_unarmoured",
    subfactionGroup: "Free State of Prussia",
    stationLabel: "Station 2",
    title: "[HPT] Tank-Splitter Sword → Unarmoured [N_UNARM]",
    expect: "~51% Kill contrast (no Melt Armour Set 6 bonus)",
    actorId: "pg_new_antioch_5f_south_2",
    focusTargetId: "pg_new_antioch_5f_north_3",
    kind: {
      type: "melee",
      weaponId: "eq_tanksplittersword",
      targetId: "pg_new_antioch_5f_north_3",
    },
  },
  {
    id: "na5f_sts_grenades",
    subfactionGroup: "Free State of Prussia",
    stationLabel: "Station 2",
    title: "[STS] Frag Grenades → 10.0\" [N_TR3]",
    expect: "12\" Prussian Masters of the Grenade + Ignore Long Range (🔗 FT1 Expert Fireteam w/ [HPT] for Concentrated Attack)",
    actorId: "pg_new_antioch_5f_south_3",
    focusTargetId: "pg_new_antioch_5f_north_4",
    kind: {
      type: "shoot",
      weaponId: "eq_grenades",
      targetId: "pg_new_antioch_5f_north_4",
    },
  },
  {
    id: "na5f_alba_lochaber_melee",
    subfactionGroup: "Kingdom of Alba Assault Detachment",
    stationLabel: "Station 5",
    title: "[ALB] Lochaber Axe → Wall Defender [N_ALB] (Reiver + Rampant)",
    expect: "Reiver Legacy wields 2H HEAVY Lochaber Axe (+2 InjD, CRITICAL) 1-handed; Rampant Charge ignores Defended Obstacle",
    actorId: "pg_new_antioch_5f_south_11",
    focusTargetId: "pg_new_antioch_5f_north_9",
    kind: {
      type: "melee",
      weaponId: "eq_lochaberaxe",
      targetId: "pg_new_antioch_5f_north_9",
    },
  },
  {
    id: "na5f_alba_celtic_charge",
    subfactionGroup: "Kingdom of Alba Assault Detachment",
    stationLabel: "Station 5",
    title: "[AMH] Celtic Machine Armour Charge → [N_ALB2]",
    expect: "Celtic Machine Armour rolls D6\" Charge Bonus instead of D3\" Bulky (+1D Melee-focused)",
    actorId: "pg_new_antioch_5f_south_12",
    focusTargetId: "pg_new_antioch_5f_north_10",
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 14.0, y: 30.8, z: 0 },
      chargeTargetId: "pg_new_antioch_5f_north_10",
    },
  },
  {
    id: "na5f_cc_melee",
    subfactionGroup: "The Red Brigade",
    stationLabel: "Station 4",
    title: "[CC] Great Sword → [N_CH]",
    expect: "Strength through Pain +2D Melee from 2 Blood Markers",
    actorId: "pg_new_antioch_5f_south_9",
    focusTargetId: "pg_new_antioch_5f_north_7",
    kind: {
      type: "melee",
      weaponId: "eq_greatsword",
      targetId: "pg_new_antioch_5f_north_7",
    },
  },
  {
    id: "na5f_dog_inspect",
    subfactionGroup: "The Red Brigade",
    stationLabel: "Station 4",
    title: "[DOG] Inspect 16\" Guard Dog Bubble & Loyal Hound FT2",
    expect: "16\" anti-Infiltrator aura + Four Paws / Teeth & Claws + 🔗 FT2 Loyal Hound Fireteam w/ [CC] (bidirectional Concentrated Attack)",
    actorId: "pg_new_antioch_5f_south_10",
    kind: {
      type: "inspect",
      openTab: "inspector",
    },
  },
];

