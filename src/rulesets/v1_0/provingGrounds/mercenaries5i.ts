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
  linkCustomBenchFireteamStates,
} from "./shared";

export const MERCENARIES_5I_CHECKLIST: string[] = [
  '1. Station 1 (West) — Sister of Saint Cosmas [SC] (25mm, -1 Arm): ★ Actions → Treat (+2D Expert Medic) on Down/2-Blood [YM1], plus Misericordia Finish the Fallen (+2 InjD total) vs Down mortal [HT1].',
  '2. Station 1 (West) — Witchburner [WB] (32mm, -2 Arm, Down): Dignified Conduct preserves full 6" Move when standing up (and blocks Dash/forced moves), while Elitist walks away from non-ELITE [HT2] with 0 Free Strikes, then ★ Actions → Divine Judgement (18" no-LoS through 3" solid wall) vs Fallen TOUGH [HP1] (OoA→Down without burning TOUGH + Found Guilty +1 Blood even on No Effect).',
  '3. Station 2 (South-Mid) — Mendelist Ammo Monk [AM] (25mm, Unarmed Lock): ★ Actions → Ammunition Sacrament (Risky 0D) on adjacent [YM2] → choose Cartridge of His Wrath (BLAST 2" + SHRAPNEL), then fire [YM2] Bolt Action Rifle into clustered [HT3]/[HT4].',
  '4. Station 2 (South-Mid) — Communicant Anti-Tank Hunter [ATH] (40mm, -1 Profile Armour): unarmed Iron Fists (CLEAVE 2, -1D Off-Hand on 2nd swing) vs [HT5].',
  '5. Station 3 (East) — Combat Biologist [CB] & Observer [OB]: Vivisector Pain Amplifier drops Crit threshold from 12+ to 8+ vs 4-Blood DEMONIC [HK1] (+1 Blessing via Prize Specimens on OoA); Observer [OB] applies Temporal Fugue (-1D incoming) and swings Spear of the Synod (1H Melee, BLOCK, CLEAVE 2).',
  '6. Station 3 (East) — Scripture Guardian [SG] (40mm, -2 Arm, GOLEM): Slow caps Dash at 3" (Move stays 6"); engaged Spoken Vengeful Scripture fires at <=1" [HT7] with no Shooting-into-Melee randomization and Unmaking (+3 InjMod normal / Crit IGNORE ARMOUR +3 extra InjD +6 InjMod vs 3-Blood target).',
  '7. Station 4 (North) — Mamluk Faris [MF], Goetic Warlock [GW], Sin Eater [SE] & Trench Companion [TC]: [MF] fires ASSAULT Jezzail (+1D Alchemical, Polearm + Trench Shield -3 Arm, Page 5 MERCENARY blocks NA Concentrated Attack despite Sworn Brethren Fireteam with [LT1]); [GW] casts 0-cost engaged Necrotic Gaze (doubles 2→4 Blood on [YM3] alongside Barbed Embrace & Disturbing Presence); [SE] swings Tenderiser Maul (Mulch: Crushing +2 InjMod vs Swinging multi-target on [YM4]/[YM5]); [TC] Hellbeast bites [YM6] with +1D FIRE (Agile +1D Dash & Pack Mentality Morale exclusion).',
];

export function buildMercenaries5iBenchState(): MatchState {
  const ruleset = v1_0Ruleset;
  const benchId = "mercenaries_5i";
  const board = { width: 48, height: 48 };
  const state = createBlankMatchState(ruleset);
  state.board = { ...board };
  state.turn = 1;
  state.activeSide = "south";

  const terrain: TerrainPiece[] = [
    // Station 1: Solid 3.0" Chapel Ruin Wall blocking LoS between Witchburner [WB] and Heretic Priest [HP1]
    makeProvingGroundCustomPiece({
      id: "pg_5i_wall_west",
      label: 'Chapel Ruin Wall (3" Solid)',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 3.0,
      tags: ["blocking", "solid", "cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(8.5, 19.5, 13.5, 20.5),
    }),
    // Station 2: Sunken -2.0" Mercenary Trench (blockingZ: -2.0!)
    makeProvingGroundCustomPiece({
      id: "pg_5i_trench_south",
      label: 'Sunken Trench (-2")',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(19.0, 5.0, 25.0, 9.0),
    }),
    // Station 2/3: Low 1.0" Cover Barricade
    makeProvingGroundCustomPiece({
      id: "pg_5i_cover_mid",
      label: 'Sandbag Barricade (1")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 1.0,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(24.5, 24.0, 28.5, 25.0),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_5i_west",
      label: "OBJ W",
      kind: "objective",
      x: 11.0,
      y: 23.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5i_mid",
      label: "OBJ C",
      kind: "objective",
      x: 24.0,
      y: 28.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5i_east",
      label: "OBJ E",
      kind: "objective",
      x: 38.0,
      y: 25.0,
      z: 0,
      controlledBy: "neutral",
    },
  ];

  const southSpecs: CustomBenchUnitSpec[] = [
    // Station 1 — Sister of Saint Cosmas & Witchburner
    {
      code: "SC",
      name: "Sister of Saint Cosmas",
      modelId: "md_sisterofsaintcosmas",
      factionId: "fc_trenchpilgrim",
      equipmentIds: [],
      x: 6.0,
      y: 14.0,
      z: 0,
    },
    {
      code: "YM1",
      name: "Wounded Yeoman",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 6.0,
      y: 12.2,
      z: 0,
      flags: ["down"],
      markers: { blood: 2 },
    },
    {
      code: "WB",
      name: "Witchburner",
      modelId: "md_witchburner",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: [],
      x: 11.0,
      y: 15.0,
      z: 0,
      flags: ["down"],
    },
    // Station 2 — Mendelist Ammo Monk & Communicant Anti-Tank Hunter
    {
      code: "AM",
      name: "Mendelist Ammo Monk",
      modelId: "md_mendelistammomonk",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: [],
      x: 20.0,
      y: 14.0,
      z: 0,
    },
    {
      code: "YM2",
      name: "Yeoman Rifleman",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 21.6,
      y: 14.0,
      z: 0,
    },
    {
      code: "ATH",
      name: "Communicant Anti-Tank Hunter",
      modelId: "md_communicantantitankhunter",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: [],
      x: 26.0,
      y: 14.0,
      z: 0,
    },
    // Station 3 — Combat Biologist, Observer & Scripture Guardian
    {
      code: "CB",
      name: "Combat Biologist",
      modelId: "md_combatbiologist",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: [],
      x: 34.0,
      y: 15.0,
      z: 0,
    },
    {
      code: "OB",
      name: "Observer",
      modelId: "md_observer",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: [],
      x: 38.5,
      y: 15.0,
      z: 0,
    },
    {
      code: "SG",
      name: "Scripture Guardian",
      modelId: "md_scriptureguardian",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_greatsword"],
      x: 43.0,
      y: 15.0,
      z: 0,
    },
    // Station 4 — Mamluk Faris + NA Lieutenant (Sworn Brethren) & Targets for Warlock/Sin Eater/Hellbeast
    {
      code: "MF",
      name: "Mamluk Faris (Shield Combo)",
      modelId: "md_mamlukfaris",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_polearm", "eq_trenchshield"],
      fireteamId: "ft_sworn",
      fireteamKind: "mamluk_sworn_brethren",
      x: 16.0,
      y: 34.0,
      z: 0,
    },
    {
      code: "LT1",
      name: "NA Lieutenant (Sworn Brethren)",
      modelId: "md_lieutenant",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_sword"],
      fireteamId: "ft_sworn",
      fireteamKind: "mamluk_sworn_brethren",
      x: 13.8,
      y: 34.0,
      z: 0,
    },
    {
      code: "YM3",
      name: "Yeoman (Warlock Victim)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 26.0,
      y: 36.1,
      z: 0,
      markers: { blood: 2 },
    },
    {
      code: "YM4",
      name: "Yeoman (Sin Eater Target A)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 32.8,
      y: 36.4,
      z: 0,
    },
    {
      code: "YM5",
      name: "Yeoman (Sin Eater Target B)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 35.2,
      y: 36.4,
      z: 0,
    },
    {
      code: "YM6",
      name: "Yeoman (Hellbeast Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 41.0,
      y: 36.4,
      z: 0,
    },
  ];

  const northSpecs: CustomBenchUnitSpec[] = [
    // Station 1 Targets
    {
      code: "HT1",
      name: "Heretic Trooper (Down Mortal)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 6.0,
      y: 15.6,
      z: 0,
      flags: ["down"],
    },
    {
      code: "HT2",
      name: "Heretic Trooper (Non-ELITE)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 12.6,
      y: 15.0,
      z: 0,
    },
    {
      code: "HP1",
      name: "Heretic Priest (No-LoS TOUGH)",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle", "eq_sword"],
      x: 11.0,
      y: 26.0,
      z: 0,
    },
    // Station 2 Targets
    {
      code: "HT3",
      name: "Heretic Trooper (Blast Primary)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 21.6,
      y: 22.5,
      z: 0,
    },
    {
      code: "HT4",
      name: "Heretic Trooper (Blast Splash)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 23.0,
      y: 22.5,
      z: 0,
    },
    {
      code: "HT5",
      name: "Heretic Trooper (Iron Fists Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 26.0,
      y: 15.8,
      z: 0,
    },
    // Station 3 Targets
    {
      code: "HK1",
      name: "Hell Knight (4-Blood DEMONIC)",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_greatsword"],
      x: 34.0,
      y: 17.0,
      z: 0,
      markers: { blood: 4 },
    },
    {
      code: "HT6",
      name: "Heretic Trooper (Observer Duelist)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 38.5,
      y: 16.8,
      z: 0,
    },
    {
      code: "HT7",
      name: "Heretic Trooper (3-Blood Unmaking)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
      x: 43.0,
      y: 16.9,
      z: 0,
      markers: { blood: 3 },
    },
    // Station 4 — Mamluk Target + Fallen Mercenaries & Hellbeast Companion
    {
      code: "HT8",
      name: "Heretic Trooper (Mamluk Target)",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
      x: 16.0,
      y: 41.0,
      z: 0,
      markers: { blood: 1 },
    },
    {
      code: "GW",
      name: "Goetic Warlock",
      modelId: "md_goeticwarlock",
      factionId: "fc_hereticlegion",
      equipmentIds: [],
      x: 26.0,
      y: 38.0,
      z: 0,
    },
    {
      code: "SE",
      name: "Sin Eater",
      modelId: "md_sineater",
      factionId: "fc_hereticlegion",
      equipmentIds: [],
      fireteamId: "ft_loyal_beast",
      fireteamKind: "trench_companion_loyal_beast",
      x: 34.0,
      y: 38.0,
      z: 0,
    },
    {
      code: "TC",
      name: "Trench Companion (Hellbeast)",
      modelId: "md_trenchcompanion",
      factionId: "fc_hereticlegion",
      equipmentIds: [],
      upgradeIds: ["ab_hellbeast"],
      fireteamId: "ft_loyal_beast",
      fireteamKind: "trench_companion_loyal_beast",
      x: 41.0,
      y: 38.0,
      z: 0,
    },
  ];

  const southProfiles = southSpecs.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "south", idx, spec)
  );
  const northProfiles = northSpecs.map((spec, idx) =>
    buildCustomBenchUnitProfile(ruleset, benchId, "north", idx, spec)
  );

  state.rosters = {
    south: {
      name: "Faithful Mercenaries & New Antioch (M5I)",
      faction: "fc_principalityofnewantioch",
      profiles: southProfiles,
    },
    north: {
      name: "Fallen Mercenaries, Hellbeast & Heretics (M5I)",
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

  const MAMLUK_INNATE_KIT_ALLOWED = new Set([
    "eq_polearm",
    "eq_trenchshield",
    "eq_mamlukgreatsword",
    "eq_greatsword",
    "eq_pistol",
    "eq_sword",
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
        if (
          innateEqSet.has(lowId) ||
          (catModel?.id === "md_mamlukfaris" && MAMLUK_INNATE_KIT_ALLOWED.has(lowId))
        ) {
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
  linkCustomBenchFireteamStates(state, "south");
  linkCustomBenchFireteamStates(state, "north");

  state.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 5901,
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
    MERCENARIES_5I_CHECKLIST
  );
  state.note =
    "Proving Ground: Milestone 5I Mercenaries Compendium & 1G Trench Companion Range (Sister of Saint Cosmas, Witchburner, Mendelist Ammo Monk, Communicant Anti-Tank Hunter, Combat Biologist, Observer, Scripture Guardian, Mamluk Faris, Goetic Warlock, Sin Eater & Trench Companion).";

  return state;
}

export const MERCENARIES_5I_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "m5i_sc_treat",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 1",
    title: "[SC] ★ Actions → Treat (Expert Medic +2D) → [YM1]",
    expect: "+2D Risky Treat on Down/2-Blood [YM1]; Down mortal [HT1] adjacent for Finish the Fallen",
    actorId: "pg_mercenaries_5i_south_1",
    focusTargetId: "pg_mercenaries_5i_south_2",
    kind: {
      type: "special_action",
      actionId: "treat",
      targetId: "pg_mercenaries_5i_south_2",
    },
  },
  {
    id: "m5i_wb_elitist_move",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 1",
    title: "[WB] Stand Up Full 6\" & Elitist Walk-Away Past [HT2]",
    expect: "Dignified Conduct full 6\" stand-up Move; Elitist ignores non-ELITE [HT2] with 0 Free Strikes",
    actorId: "pg_mercenaries_5i_south_3",
    focusTargetId: "pg_mercenaries_5i_north_2",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 11.0, y: 10.0, z: 0 },
    },
  },
  {
    id: "m5i_wb_divine_judgement",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 1",
    title: "[WB] ★ Actions → Divine Judgement (18\" No-LoS) → [HP1]",
    expect: "Fires through 3\" solid wall (no LoS, FIRE/IGNORE COVER/LONG RANGE), OoA→Down (TOUGH kept) + Found Guilty +1 Blood",
    actorId: "pg_mercenaries_5i_south_3",
    focusTargetId: "pg_mercenaries_5i_north_3",
    chainFromPrevious: true,
    setup: {
      unitPositions: {
        pg_mercenaries_5i_south_3: { x: 11.0, y: 10.0, z: 0 },
      },
      unitFlags: {
        pg_mercenaries_5i_south_3: { remove: ["down"] },
      },
    },
    kind: {
      type: "special_action",
      actionId: "divine_judgement",
      targetId: "pg_mercenaries_5i_north_3",
    },
  },
  {
    id: "m5i_am_sacrament",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 2",
    title: "[AM] ★ Actions → Ammunition Sacrament → [YM2] (Faithful Followers)",
    expect: "≤1\" Faithful Followers joint activation w/ [YM2]; Risky 0D Success Roll grants Cartridge of His Wrath (BLAST 2\" + SHRAPNEL)",
    actorId: "pg_mercenaries_5i_south_4",
    focusTargetId: "pg_mercenaries_5i_south_5",
    kind: {
      type: "special_action",
      actionId: "ammunition_sacrament",
      targetId: "pg_mercenaries_5i_south_5",
    },
  },
  {
    id: "m5i_ym2_wrath_shoot",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 2",
    title: "[YM2] Bolt Action Rifle (Cartridge of His Wrath) → [HT3]",
    expect: "Blessed rifle gains BLAST 2\" + SHRAPNEL, splashing adjacent [HT4]",
    actorId: "pg_mercenaries_5i_south_5",
    focusTargetId: "pg_mercenaries_5i_north_4",
    chainFromPrevious: true,
    setup: {
      unitFlags: {
        pg_mercenaries_5i_south_5: { add: ["ammo_sacrament_wrath"] },
      },
    },
    kind: {
      type: "shoot",
      weaponId: "eq_boltactionrifle",
      targetId: "pg_mercenaries_5i_north_4",
    },
  },
  {
    id: "m5i_ath_ironfists",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 2",
    title: "[ATH] Iron Fists (CLEAVE 2, -1D 2nd Swing) → [HT5]",
    expect: "Unarmed +1D CLEAVE 2 melee; 2nd swing applies -1D Off-Hand modifier",
    actorId: "pg_mercenaries_5i_south_6",
    focusTargetId: "pg_mercenaries_5i_north_6",
    kind: {
      type: "melee",
      weaponId: "ab_ironfists",
      targetId: "pg_mercenaries_5i_north_6",
    },
  },
  {
    id: "m5i_cb_vivisector",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 3",
    title: "[CB] Vivisector (Pain Amplifier Crit 8+) → [HK1]",
    expect: "4 Blood on DEMONIC [HK1] lowers Crit from 12+ to 8+; OoA grants +1 Blessing via Prize Specimens",
    actorId: "pg_mercenaries_5i_south_7",
    focusTargetId: "pg_mercenaries_5i_north_7",
    kind: {
      type: "melee",
      weaponId: "eq_vivisector",
      targetId: "pg_mercenaries_5i_north_7",
    },
  },
  {
    id: "m5i_ob_temporal",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 3",
    title: "[HT6] Fight → Observer [OB] (Temporal Fugue -1D)",
    expect: "-1D Temporal Fugue penalty targeting [OB] (who carries 1H Melee Spear of the Synod CLEAVE 2)",
    actorId: "pg_mercenaries_5i_north_8",
    focusTargetId: "pg_mercenaries_5i_south_8",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_mercenaries_5i_south_8",
    },
  },
  {
    id: "m5i_mf_jezzail",
    subfactionGroup: "Faithful Mercenaries",
    stationLabel: "Station 4",
    title: "[MF] ASSAULT Jezzail (Shield Combo -3 Arm) → [HT8]",
    expect: "Alchemical +1D, ASSAULT & Shield Combo (-3 Arm); Page 5 MERCENARY blocks NA Concentrated Attack despite Sworn Brethren Fireteam",
    actorId: "pg_mercenaries_5i_south_10",
    focusTargetId: "pg_mercenaries_5i_north_10",
    kind: {
      type: "shoot",
      weaponId: "eq_jezzail",
      targetId: "pg_mercenaries_5i_north_10",
    },
  },
  {
    id: "m5i_sg_slow_dash",
    subfactionGroup: "Cross-Faction Mercenaries",
    stationLabel: "Station 3",
    title: "[SG] Slow 3\" Dash Preview & Confirm",
    expect: "Slow treats Movement as 3\" during Dash ACTION while normal Move/Charge remain 6\"",
    actorId: "pg_mercenaries_5i_south_9",
    setup: {
      unitPositions: {
        pg_mercenaries_5i_north_9: { x: 43.0, y: 19.0, z: 0 },
      },
    },
    kind: {
      type: "stage_move",
      mode: "dash",
      destination: { x: 43.0, y: 12.5, z: 0 },
    },
  },
  {
    id: "m5i_sg_vengeful",
    subfactionGroup: "Cross-Faction Mercenaries",
    stationLabel: "Station 3",
    title: "[SG] Engaged Spoken Vengeful Scripture (Unmaking) → [HT7]",
    expect: "Fires within 1\" with no Shooting-into-Melee randomization; 3-Blood Unmaking (+3 InjMod / Crit IGNORE ARMOUR +3 InjD +6 InjMod)",
    actorId: "pg_mercenaries_5i_south_9",
    focusTargetId: "pg_mercenaries_5i_north_9",
    kind: {
      type: "shoot",
      weaponId: "eq_vengefulscripture",
      targetId: "pg_mercenaries_5i_north_9",
    },
  },
  {
    id: "m5i_gw_necrotic",
    subfactionGroup: "Fallen Mercenaries",
    stationLabel: "Station 4",
    title: "[GW] ✦ Spell → Necrotic Gaze (0 Cost, Engaged) → [YM3]",
    expect: "24\" LoS engaged spell (0 Cost, no randomization) skips Injury Roll and doubles 2→4 Blood; Barbed Embrace & Disturbing Presence active",
    actorId: "pg_mercenaries_5i_north_11",
    focusTargetId: "pg_mercenaries_5i_south_12",
    kind: {
      type: "spell",
      spellId: "up_necroticgaze",
      targetId: "pg_mercenaries_5i_south_12",
    },
  },
  {
    id: "m5i_se_maul",
    subfactionGroup: "Fallen Mercenaries",
    stationLabel: "Station 4",
    title: "[SE] Tenderiser Maul (Mulch: Swinging Blow) → [YM4] & [YM5]",
    expect: "Swinging Blow resolves sequential +1 InjMod melee attacks against each engaged enemy (toggle Crushing Blow for +2 InjMod single-target)",
    actorId: "pg_mercenaries_5i_north_12",
    focusTargetId: "pg_mercenaries_5i_south_13",
    kind: {
      type: "melee",
      weaponId: "eq_tenderisermaul",
      targetId: "pg_mercenaries_5i_south_13",
      firingMode: "swinging",
    },
  },
  {
    id: "m5i_tc_hellbeast",
    subfactionGroup: "Deployable Companions",
    stationLabel: "Station 4",
    title: "[TC] Trench Companion Hellbeast (+1D FIRE Bite & Loyal Beast FT)",
    expect: "Inherits HERETIC (Fierce Loyalty), Loyal Beast Fireteam w/ [SE], excluded from Morale (Pack Mentality), Agile +1D Dash & Hellbeast +1D FIRE melee",
    actorId: "pg_mercenaries_5i_north_13",
    focusTargetId: "pg_mercenaries_5i_south_15",
    kind: {
      type: "melee",
      weaponId: "ab_teethandclaws",
      targetId: "pg_mercenaries_5i_south_15",
    },
  },
];

