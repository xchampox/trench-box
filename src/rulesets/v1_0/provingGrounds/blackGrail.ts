import {
  normalizeDegrees,
  roundCoord,
} from "../../../engine/geometry";
import { createBlankMatchState } from "../../../engine/state";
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
  type CustomBenchUnitSpec,
  type ProvingGroundTourStep,
  buildCustomBenchUnitProfile,
  buildProvingGroundGuideLog,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
} from "./shared";

/* ============================================================================
 * Bench #2: Cult of the Black Grail, Dirge & Great Hunger Range (`black_grail_5d`)
 * Sequenced into 3 strictly contiguous `subfactionGroup` blocks:
 *   1. The Cult of the Black Grail (`fc_cultoftheblackgrail`)
 *   2. Dirge of the Lost Hegemon (`fc_cultoftheblackgrail_fv_dirgeofthelosthegemon`)
 *   3. The Great Hunger (`fc_cultoftheblackgrail_fv_thegreathunger`)
 * ========================================================================== */

export const BLACK_GRAIL_5D_CHECKLIST: readonly string[] = [
  'Station 1 (SW • Base Black Grail): [Y4] activates with 1 Infection ≤1" of Grail Hound [GH] (The Infection Spreads + Disease Carrier), [LT] Lord of Tumours in -2" Trench (Beelzebub\'s Axe + Beelzebub\'s Touch), [HB] Herald (Putrid Shotgun + Compound Eyes Helmet +1D), [GT1] Grail Thrall (Overwhelming Horde ≤3"), & [AM] Amalgam (Trample vs Down [Y5], Corpulent -2 InjD & Unstoppable vs ≤32mm).',
  'Station 2 (NW • Dirge of the Lost Hegemon): [EX] Executor activates ≤1" of [Y6] (Broken Crown Locus of Despair +1 Infection + Plague Blade), [BR] Bereaved with Hellfly Host (FLYING, strips Undead Fortitude) fires Infested Rifle at [Y7], & [Y7] fires back into [EX]\'s ≤3" Urn of the Bitter Ashes (-1D Ranged).',
  'Station 3 (East • The Great Hunger): [MH] Matagot Hag (Pestilent unarmed CRITICAL + extra Infection & 8" Frenzied Followers Dash aura for [RV2]), [RV1] Ravenous (Gluttonous Horde + Rotten Cutters CLEAVE 2), [DH] Desiccated Husk (More Worm Than Man blocking non-Bloodbath Infection spend), [BK1] Butcher Knight (Black Spot Rifle + Butcher Bayonet Hack and Hew 11+ Crit + Knight of Twin Cleavers SHRAPNEL), & [GG] Gregori Gula Charge into Gnashing and Tearing (CLEAVE 2 → CLEAVE 3).',
];

const BLACK_GRAIL_SUBFACTION_ARMOURY_ALLOWLIST = new Set([
  // Dirge of the Lost Hegemon v1.1 Armoury
  "eq_brokencrown",
  "eq_urnofthebitterashes",
  // The Great Hunger v1.0.2 Armoury
  "eq_blackspotrifle",
  "eq_butcherbayonet",
  "eq_cupoffilth",
  "eq_foetidpalanquin",
  "eq_pestilentfang",
  "eq_vomitus",
]);

export function buildBlackGrail5dBenchState(): MatchState {
  const ruleset = v1_0Ruleset;
  const benchId = "black_grail_5d";
  const board = { width: 48, height: 48 };
  const state = createBlankMatchState(ruleset, board);

  const terrain: TerrainPiece[] = [
    // Station 1: Sunken -2.0" Black Grail Trench (blockingZ strictly -2.0)
    makeProvingGroundCustomPiece({
      id: "pg_5d_trench_sw",
      label: 'Plague Trench (-2")',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(3.0, 10.0, 10.0, 14.0),
    }),
    // Station 1/2: Low >=0.6" Ruined Cover Wall
    makeProvingGroundCustomPiece({
      id: "pg_5d_cover_west",
      label: 'Blighted Parapet (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(13.5, 22.0, 17.5, 22.8),
    }),
    // Station 3: Low >=0.6" Bone Barricade separating Great Hunger lanes
    makeProvingGroundCustomPiece({
      id: "pg_5d_cover_east",
      label: 'Ossuary Barricade (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(34.0, 27.5, 38.5, 28.3),
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_5d_west",
      label: "OBJ W",
      kind: "objective",
      x: 12.0,
      y: 24.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5d_mid",
      label: "OBJ C",
      kind: "objective",
      x: 24.0,
      y: 24.0,
      z: 0,
      controlledBy: "neutral",
    },
    {
      id: "obj_5d_east",
      label: "OBJ E",
      kind: "objective",
      x: 38.0,
      y: 24.0,
      z: 0,
      controlledBy: "neutral",
    },
  ];

  const southSpecs: CustomBenchUnitSpec[] = [
    // =========================================================================
    // Group 1 — The Cult of the Black Grail (`fc_cultoftheblackgrail`)
    // =========================================================================
    {
      code: "LT",
      name: "Lord of Tumours (Beelzebub's Axe)",
      modelId: "md_lordoftumors",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_beelzebubsaxe", "eq_standardarmour"],
      x: 5.5,
      y: 12.0,
      z: -2.0,
      rot: 90,
    },
    {
      code: "CG",
      name: "Corpse Guard (Parasite Host)",
      modelId: "md_corpseguard",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_plagueblade", "eq_standardarmour"],
      x: 11.5,
      y: 11.5,
      z: 0,
      markers: { infection: 1, blood: 1 },
    },
    {
      code: "HB",
      name: "Herald of Beelzebub (Compound Eyes)",
      modelId: "md_heraldofbeelzebub",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_putridshotgun", "eq_compoundeyeshelmet"],
      x: 15.5,
      y: 11.5,
      z: 0,
      markers: { blood: 1 },
    },
    {
      code: "GH",
      name: "Grail Hound (Disease Carrier)",
      modelId: "md_houndsoftheblackgrail",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: [],
      upgradeIds: ["ab_infestedcarcasses"],
      x: 20.0,
      y: 10.5,
      z: 0,
      rot: 0,
    },
    {
      code: "GT1",
      name: "Grail Thrall (Overwhelming Horde)",
      modelId: "md_grailthrall",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: [],
      x: 24.5,
      y: 10.5,
      z: 0,
    },
    {
      code: "GT2",
      name: "Grail Thrall (Horde Support)",
      modelId: "md_grailthrall",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: [],
      x: 25.9,
      y: 10.0,
      z: 0,
    },
    {
      code: "AM",
      name: "Amalgam (Trample / Corpulent / Unstoppable)",
      modelId: "md_amalgam",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: [],
      x: 6.0,
      y: 24.5,
      z: 0,
      markers: { blood: 2 },
      flags: ["tough_spent"],
    },

    // =========================================================================
    // Group 2 — Dirge of the Lost Hegemon (`fc_cultoftheblackgrail_fv_dirgeofthelosthegemon`)
    // =========================================================================
    {
      code: "EX",
      name: "Executor (Broken Crown / Urn)",
      modelId: "md_plagueknight_executor",
      factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
      equipmentIds: [
        "eq_standardarmour",
        "eq_putridshotgun",
        "eq_plagueblade",
        "eq_brokencrown",
        "eq_urnofthebitterashes",
      ],
      x: 17.5,
      y: 31.5,
      z: 0,
    },
    {
      code: "BR",
      name: "Bereaved (Infested Rifle / Hellfly Host)",
      modelId: "md_grailthrall_bereaved",
      factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
      equipmentIds: ["eq_infestedrifle"],
      upgradeIds: ["up_strain_hellflyhost"],
      x: 19.8,
      y: 31.5,
      z: 0,
    },

    // =========================================================================
    // Group 3 — The Great Hunger (`fc_cultoftheblackgrail_fv_thegreathunger`)
    // Isolated >8" from Base Grail & Dirge so Frenzied Followers (8") &
    // Butcher Bayonet Hack and Hew (3") never cross-talk.
    // =========================================================================
    {
      code: "MH",
      name: "Matagot Hag (Pestilent / Frenzied Followers)",
      modelId: "md_matagothag",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: ["eq_foetidpalanquin"],
      x: 36.0,
      y: 10.5,
      z: 0,
    },
    {
      code: "RV1",
      name: "Ravenous (Rotten Cutters / Papillal Hide)",
      modelId: "md_ravenous",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: [],
      upgradeIds: ["up_strain_rottencutters", "up_strain_papillalhide"],
      x: 39.5,
      y: 10.5,
      z: 0,
    },
    {
      code: "RV2",
      name: "Ravenous (Frenzied Runner)",
      modelId: "md_ravenous",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: [],
      upgradeIds: ["up_strain_tapewormthrong"],
      x: 41.8,
      y: 9.0,
      z: 0,
    },
    {
      code: "DH",
      name: "Desiccated Husk (More Worm Than Man)",
      modelId: "md_corpseguard_husk",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: ["eq_plagueblade", "eq_standardarmour"],
      x: 36.0,
      y: 22.0,
      z: 0,
      markers: { infection: 3 },
    },
    {
      code: "BK1",
      name: "Butcher Knight (Bayonet / Twin Cleavers)",
      modelId: "md_plagueknight_butcherknight",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: [
        "eq_standardarmour",
        "eq_blackspotrifle",
        "eq_butcherbayonet",
      ],
      upgradeIds: ["up_plagueknightrankofferocity"],
      x: 42.0,
      y: 24.0,
      z: 0,
    },
    {
      code: "GG",
      name: "Gregori Gula (Gnashing & Tearing)",
      modelId: "md_gregorigula",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: [],
      x: 37.5,
      y: 34.0,
      z: 0,
    },
  ];

  const northSpecs: CustomBenchUnitSpec[] = [
    // Station 1 targets
    {
      code: "Y1",
      name: "Yeoman (Trench Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub", "eq_standardarmour"],
      x: 7.4,
      y: 12.0,
      z: -2.0,
      rot: 270,
    },
    {
      code: "Y2",
      name: "Yeoman (Corpse Guard Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 11.5,
      y: 13.0,
      z: 0,
    },
    {
      code: "Y3",
      name: "Yeoman (Putrid Shotgun Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      x: 15.5,
      y: 18.5,
      z: 0,
    },
    {
      code: "Y4",
      name: "Yeoman (1-Infection Disease Carrier)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 21.5,
      y: 10.5,
      z: 0,
      rot: 270,
      markers: { infection: 1 },
    },
    {
      code: "Y4B",
      name: "Yeoman (Overwhelming Horde Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 24.5,
      y: 12.0,
      z: 0,
    },
    {
      code: "Y5",
      name: "Yeoman (Down Target • ≤32mm Unstoppable)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub", "eq_standardarmour"],
      x: 6.0,
      y: 26.6,
      z: 0,
      flags: ["down"],
    },
    // Station 2 targets (Dirge)
    {
      code: "Y6",
      name: "Yeoman (Broken Crown <=1\")",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 17.5,
      y: 33.1,
      z: 0,
    },
    {
      code: "Y7",
      name: "Yeoman (Urn / Bereaved Duelist)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_standardarmour"],
      x: 19.8,
      y: 40.5,
      z: 0,
    },
    // Station 3 targets (Great Hunger)
    {
      code: "Y8",
      name: "Yeoman (Matagot Hag Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 36.0,
      y: 12.6,
      z: 0,
    },
    {
      code: "Y9",
      name: "Yeoman (Ravenous Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub", "eq_standardarmour"],
      x: 39.5,
      y: 12.0,
      z: 0,
    },
    {
      code: "Y10",
      name: "Yeoman (More Worm Attacker)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 36.0,
      y: 23.6,
      z: 0,
    },
    {
      code: "Y11",
      name: "Yeoman (Butcher Knight Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub"],
      x: 42.0,
      y: 25.8,
      z: 0,
    },
    {
      code: "Y12",
      name: "Yeoman (Gregori Charge Target)",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_trenchclub", "eq_standardarmour"],
      x: 37.5,
      y: 39.5,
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
      name: "The Cult of the Black Grail Compendium (5D)",
      faction: "fc_cultoftheblackgrail",
      profiles: southProfiles,
    },
    north: {
      name: "New Antioch Targets (5D)",
      faction: "fc_principalityofnewantioch",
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
      points: makeProvingGroundRectPoints(
        0,
        board.height - 6,
        board.width,
        board.height
      ),
    },
  ];
  state.terrain = terrain;
  state.scenarioMarkers = scenarioMarkers;

  const placedOrderUnitIds: string[] = [];
  const validateAndPlace = (
    side: Side,
    profiles: UnitProfile[],
    specs: CustomBenchUnitSpec[]
  ) => {
    for (let i = 0; i < profiles.length; i += 1) {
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
          BLACK_GRAIL_SUBFACTION_ARMOURY_ALLOWLIST.has(lowId)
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
        if (typeof v === "number" && v > 0) {
          cleanMarkers[k] = Math.round(v);
        }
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
    seed: 5401,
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
      south: southProfiles.length,
      north: northProfiles.length,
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
    BLACK_GRAIL_5D_CHECKLIST
  );
  state.note =
    "Proving Ground: Cult of the Black Grail, Dirge of the Lost Hegemon & The Great Hunger Range (The Infection Spreads, Disease Carrier, Beelzebub's Touch, Compound Eyes, Overwhelming Horde, Amalgam Trample/Unstoppable, Broken Crown, Urn of Bitter Ashes, Hellfly Host, Matagot Hag Pestilent/Frenzied Followers, Rotten Cutters, More Worm Than Man, Butcher Bayonet Hack & Hew, and Gregori Gula CLEAVE 3 Charge).";

  return state;
}

export const BLACK_GRAIL_5D_TOUR_STEPS: ProvingGroundTourStep[] = [
  // 1. The Cult of the Black Grail
  {
    id: "bg_infection_spreads_disease_carrier",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[Y4] Activate ≤1\" of Grail Hound [GH] → Infection Spreads + Disease Carrier",
    expect: "Activation-first The Infection Spreads (1→2) + Disease Carrier (≤1\" [GH], +1→3 Infection) fire before melee",
    actorId: "pg_black_grail_5d_north_4",
    focusTargetId: "pg_black_grail_5d_south_4",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_black_grail_5d_south_4",
    },
  },
  {
    id: "bg_lord_beelzebubs_touch",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[LT] Beelzebub's Axe (−2\" Trench) → [Y1] (Beelzebub's Touch)",
    expect: "+2 INJURY DICE, INFECTION MARKERS & Beelzebub's Touch (+1 extra Infection on Blood/Infection hit)",
    actorId: "pg_black_grail_5d_south_1",
    focusTargetId: "pg_black_grail_5d_north_1",
    kind: {
      type: "melee",
      weaponId: "eq_beelzebubsaxe",
      targetId: "pg_black_grail_5d_north_1",
    },
  },
  {
    id: "bg_corpse_guard_parasite_host",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[CG] Plague Blade → [Y2] (Parasite Host Self-Heal)",
    expect: "Plague Blade places INFECTION MARKERS; Parasite Host removes 1 Infection/Blood from [CG] on dealing injury",
    actorId: "pg_black_grail_5d_south_2",
    focusTargetId: "pg_black_grail_5d_north_2",
    kind: {
      type: "melee",
      weaponId: "eq_plagueblade",
      targetId: "pg_black_grail_5d_north_2",
    },
  },
  {
    id: "bg_herald_putrid_compound",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[HB] Putrid Shotgun (Compound Eyes +1D) → [Y3]",
    expect: "Compound Eyes Helmet adds +1D Ranged to Putrid Shotgun (+1D, ASSAULT, SHOTGUN, INFECTION MARKERS)",
    actorId: "pg_black_grail_5d_south_3",
    focusTargetId: "pg_black_grail_5d_north_3",
    kind: {
      type: "shoot",
      weaponId: "eq_putridshotgun",
      targetId: "pg_black_grail_5d_north_3",
    },
  },
  {
    id: "bg_thrall_overwhelming_horde",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[GT1] Overwhelming Horde (+1D per Ally ≤3\") → [Y4B]",
    expect: "Nearby Grail Thrall [GT2] within 3\" grants +1D Melee to [GT1]'s Overwhelming Horde unarmed attack",
    actorId: "pg_black_grail_5d_south_5",
    focusTargetId: "pg_black_grail_5d_north_5",
    kind: {
      type: "melee",
      weaponId: "ab_overwhelminghorde",
      targetId: "pg_black_grail_5d_north_5",
    },
  },
  {
    id: "bg_amalgam_trample",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[AM] ★ Actions → Trample ACTION (IGNORE ARMOUR) → Down [Y5]",
    expect: "Amalgam Trample ACTION routes via ★ Actions (usable alongside Fight), targeting any Down enemy with IGNORE ARMOUR",
    actorId: "pg_black_grail_5d_south_7",
    focusTargetId: "pg_black_grail_5d_north_6",
    kind: {
      type: "special_action",
      actionId: "trample",
      targetId: "pg_black_grail_5d_north_6",
    },
  },
  {
    id: "bg_amalgam_unstoppable_move",
    subfactionGroup: "The Cult of the Black Grail",
    stationLabel: "Station 1",
    title: "[AM] Unstoppable Walk-Away From ≤32mm [Y5]",
    expect: "Unstoppable lets Amalgam take a normal Move out of engagement with ≤32mm [Y5] with 0 Free Strikes",
    actorId: "pg_black_grail_5d_south_7",
    focusTargetId: "pg_black_grail_5d_north_6",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 6.0, y: 20.5, z: 0 },
    },
  },

  // 2. Dirge of the Lost Hegemon
  {
    id: "dirge_executor_broken_crown",
    subfactionGroup: "Dirge of the Lost Hegemon",
    stationLabel: "Station 2",
    title: "[EX] Executor Broken Crown (≤1\" [Y6]) + Plague Blade",
    expect: "Broken Crown Locus of Despair places +1 Infection on adjacent [Y6] at activation start before Plague Blade melee",
    actorId: "pg_black_grail_5d_south_8",
    focusTargetId: "pg_black_grail_5d_north_7",
    kind: {
      type: "melee",
      weaponId: "eq_plagueblade",
      targetId: "pg_black_grail_5d_north_7",
    },
  },
  {
    id: "dirge_bereaved_infested_rifle",
    subfactionGroup: "Dirge of the Lost Hegemon",
    stationLabel: "Station 2",
    title: "[BR] Bereaved Infested Rifle (Hellfly Host FLYING) → [Y7]",
    expect: "+0D Ranged Bereaved fires ARMOUR PIERCING Infested Rifle (Crit places INFECTION MARKERS; Hellfly Host FLYING)",
    actorId: "pg_black_grail_5d_south_9",
    focusTargetId: "pg_black_grail_5d_north_8",
    kind: {
      type: "shoot",
      weaponId: "eq_infestedrifle",
      targetId: "pg_black_grail_5d_north_8",
    },
  },
  {
    id: "dirge_urn_bitter_ashes",
    subfactionGroup: "Dirge of the Lost Hegemon",
    stationLabel: "Station 2",
    title: "[Y7] Shoot → [BR] Inside [EX] ≤3\" Urn of Bitter Ashes",
    expect: "Executor's Urn of the Bitter Ashes imposes −1D Ranged within 3\"; Hellfly Host strips Undead Fortitude on [BR]",
    actorId: "pg_black_grail_5d_north_8",
    focusTargetId: "pg_black_grail_5d_south_9",
    kind: {
      type: "shoot",
      weaponId: "eq_boltactionrifle",
      targetId: "pg_black_grail_5d_south_9",
    },
  },

  // 3. The Great Hunger
  {
    id: "gh_matagot_hag_pestilent",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[MH] Matagot Hag Pestilent Claws → [Y8]",
    expect: "Unarmed Pestilent melee carries INFECTION MARKERS, CRITICAL & +1 extra Infection on hit",
    actorId: "pg_black_grail_5d_south_10",
    focusTargetId: "pg_black_grail_5d_north_9",
    kind: {
      type: "melee",
      weaponId: "ab_pestilent",
      targetId: "pg_black_grail_5d_north_9",
    },
  },
  {
    id: "gh_ravenous_frenzied_dash",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[RV2] Ravenous Dash ≤8\" of Matagot Hag [MH] (Frenzied Followers)",
    expect: "Frenzied Followers grants +1D to Dash Risky Success Roll within 8\" of [MH]",
    actorId: "pg_black_grail_5d_south_12",
    focusTargetId: "pg_black_grail_5d_south_10",
    kind: {
      type: "stage_move",
      mode: "dash",
      destination: { x: 44.8, y: 9.0, z: 0 },
    },
  },
  {
    id: "gh_ravenous_gluttonous_cutters",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[RV1] Ravenous Gluttonous Horde + Rotten Cutters → [Y9]",
    expect: "Gluttonous Horde (+2D from [MH] & [RV2] ≤3\", CRITICAL) + Rotten Cutters Strain (CLEAVE 2)",
    actorId: "pg_black_grail_5d_south_11",
    focusTargetId: "pg_black_grail_5d_north_10",
    kind: {
      type: "melee",
      weaponId: "ab_gluttonoushorde",
      targetId: "pg_black_grail_5d_north_10",
    },
  },
  {
    id: "gh_husk_more_worm_than_man",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[Y10] Fight → 3-Infection Desiccated Husk [DH] (More Worm Than Man)",
    expect: "More Worm Than Man blocks opponent from spending [DH]'s 3 Infection Markers for non-Bloodbath Injury dice",
    actorId: "pg_black_grail_5d_north_11",
    focusTargetId: "pg_black_grail_5d_south_13",
    kind: {
      type: "melee",
      weaponId: "eq_trenchclub",
      targetId: "pg_black_grail_5d_south_13",
    },
  },
  {
    id: "gh_butcher_knight_hack_hew",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[BK1] Butcher Bayonet (Hack & Hew 11+ Crit + SHRAPNEL) → [Y11]",
    expect: "Butcher Bayonet lowers friendly Melee Crit to 11+ within 3\"; Knight of Twin Cleavers adds SHRAPNEL",
    actorId: "pg_black_grail_5d_south_14",
    focusTargetId: "pg_black_grail_5d_north_12",
    kind: {
      type: "melee",
      weaponId: "eq_butcherbayonet",
      targetId: "pg_black_grail_5d_north_12",
    },
  },
  {
    id: "gh_gregori_charge",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[GG] Gregori Gula Charge → [Y12] (Primes CLEAVE 3)",
    expect: "9\" Move Charge into [Y12] primes Gnashing and Tearing upgrade from CLEAVE 2 to CLEAVE 3",
    actorId: "pg_black_grail_5d_south_15",
    focusTargetId: "pg_black_grail_5d_north_13",
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 37.5, y: 37.5, z: 0 },
      chargeTargetId: "pg_black_grail_5d_north_13",
    },
  },
  {
    id: "gh_gregori_gnashing_cleave3",
    subfactionGroup: "The Great Hunger",
    stationLabel: "Station 3",
    title: "[GG] Gnashing and Tearing (CLEAVE 3 on Charge) → [Y12]",
    expect: "Unarmed Gnashing and Tearing gains +1 INJURY DICE, INFECTION MARKERS & CLEAVE 3 (Plague-Ridden Flesh −2 InjD)",
    actorId: "pg_black_grail_5d_south_15",
    focusTargetId: "pg_black_grail_5d_north_13",
    chainFromPrevious: true,
    setup: {
      unitPositions: {
        pg_black_grail_5d_south_15: { x: 37.5, y: 37.5, z: 0 },
      },
    },
    kind: {
      type: "melee",
      weaponId: "ab_gnashingandtearing",
      targetId: "pg_black_grail_5d_north_13",
    },
  },
];
