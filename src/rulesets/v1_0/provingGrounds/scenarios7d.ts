import { normalizeDegrees, roundCoord } from "../../../engine/geometry";
import { createBlankMatchState } from "../../../engine/state";
import type {
  BattlefieldArchetypeId,
  DeploymentZone,
  MatchPhase,
  MatchState,
  ScenarioMarker,
  ScenarioRuntimeState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../../../engine/types";
import { v1_0Ruleset } from "../index";
import { CLAIM_NO_MANS_LAND_SCENARIO } from "../scenarios/claimNoMansLand";
import { FIELDS_OF_GLORY_SCENARIO } from "../scenarios/fieldsOfGlory";
import {
  ensureFromBelowData,
  FROM_BELOW_SCENARIO,
  syncFromBelowVisuals,
} from "../scenarios/fromBelow";
import { GREAT_WAR_SCENARIO } from "../scenarios/greatWar";
import { HUNT_FOR_HEROES_SCENARIO } from "../scenarios/huntForHeroes";
import {
  ensureRelicHuntData,
  RELIC_HUNT_SCENARIO,
  syncRelicHuntVisuals,
} from "../scenarios/relicHunt";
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
 * Bench #8: Core Scenarios (8/12) Guided Proving Ground (`scenarios_v1_1`)
 * 8 contiguous scenario groups (I, II, III, VII, VIII, IX, XI, XII) • 14 steps
 * Every step builds a pure, self-contained deterministic `MatchState` snapshot.
 * ========================================================================== */

export const SCENARIOS_7D_CHECKLIST: string[] = [
  '1. I. Claim No Man\'s Land — Stage-2 Normal-Only Infiltrator (+6" band) vs 16" Binoculars bubble & own-DZ Safe Harbor.',
  '2. I. Claim No Man\'s Land — Turn 4 On/In Ruined Building Objective control (2 VP requires >50% overlap, beating enemy within 1" outside).',
  '3. II. Hunt for Heroes — Post-Deploy Secret Intel (Priority-0 Marks & Assets bar with ★ PRIORITY hover glow).',
  '4. II. Hunt for Heroes — Enemy Mark kill (+2 VP end bonus) & Directional Cover Long-Range Sharpshooter (+1 VP).',
  '5. III. Relic Hunt — Turn-Start D3 Reinforcements on glowing green DZ outer edges with >8" enemy flank screen & To the Death!.',
  '6. III. Relic Hunt — Claim Reliquary ACTION (2D6 7+, T1–T3 4 VP cap & timed removal pips) + +3.5" ledge-fall Protect the Relic.',
  '7. VII. Supply Raid — Pre-Deploy Alternating Supply Caches (5/6 placed, 0 units deployed) with live green/red cursor validation.',
  '8. VII. Supply Raid — Destroying Supply Caches via raw-HEAVY Shoot (STRONG wielder) & unengaged Fight vs non-HEAVY Shoot rejection.',
  '9. VIII. From Below — 0.20" Ichor Pit contact, Take Sample (+1 Blood Volatile Reaction) & live 🧪 Pit Contact (Volatile) drag cue.',
  '10. VIII. From Below — Steal Samples from Down enemy + North rear long-edge Secure Samples (Ichor Frenzy & Vial Thief vs rejected side edge).',
  '11. IX. Fields of Glory — Weighted 8-Deed tracker & +3 VP Trench Raider in a -2.0" sunken trench wholly within 8" of enemy DZ.',
  '12. XI. The High Ground — Varied 5.0"–7.5" High Ground layout & Priority-0 Secret Top Priority Objective (+3/+3 VP).',
  '13. XI. The High Ground — Highest-Z Control override (+7.5" Belfry Crown vs +2.5" Nave) & repeatable +1 VP Diving Charge + King of the Hill.',
  '14. XII. Great War — To the Death! (0 Morale), 0 Deeds (even with Envy present) & Ducat/Glory Kill Bounty (🏆 X VP in Inspector).',
];

interface ScenarioStepUnitSpec extends CustomBenchUnitSpec {
  /** Defaults to `true`; set `false` for undeployed Deployment / Reinforcement / Pre-Deploy units. */
  deployed?: boolean;
}

interface BuildScenarioStepInput {
  stepKey: string;
  descriptor: RegisteredScenarioDescriptor;
  seed: number;
  board?: { width: number; height: number };
  dzDepth?: number;
  archetype?: BattlefieldArchetypeId;
  turn?: number;
  phase: MatchPhase;
  southFactionId: string;
  southRosterName: string;
  northFactionId: string;
  northRosterName: string;
  southUnits: ScenarioStepUnitSpec[];
  northUnits: ScenarioStepUnitSpec[];
  terrain: TerrainPiece[];
  scenarioMarkers?: ScenarioMarker[];
  note: string;
  configureScenarioState?: (
    state: MatchState,
    sc: ScenarioRuntimeState
  ) => void;
}

function unitIdFor(stepKey: string, side: Side, oneBasedIdx: number): string {
  return `pg_${stepKey}_${side}_${oneBasedIdx}`;
}

function buildScenarioStepState(input: BuildScenarioStepInput): MatchState {
  const ruleset = v1_0Ruleset;
  const board = input.board ?? { width: 36, height: 36 };
  const dzDepth = input.dzDepth ?? (board.height >= 48 ? 12 : 6);
  const state = createBlankMatchState(ruleset, board);

  state.turn = input.turn ?? 1;
  state.maxTurns = input.descriptor.maxTurns;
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

  validateBenchRosterLoadouts(state, ruleset, input.stepKey);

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
  const deployList = (
    side: Side,
    specs: ScenarioStepUnitSpec[],
    profiles: UnitProfile[]
  ): void => {
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      if (spec.deployed === false) continue;
      const prof = profiles[i];
      const cls = input.descriptor.classifyDeploymentUnit(state, ruleset, prof);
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

  deployList("south", input.southUnits, southProfiles);
  deployList("north", input.northUnits, northProfiles);

  state.matchConfig = {
    scenarioId: input.descriptor.id,
    scenarioName: input.descriptor.name,
    seed: input.seed,
    archetype: input.archetype ?? input.descriptor.defaultArchetype,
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
  const isPostDeployment =
    input.phase === "post_deploy_secret" ||
    input.phase === "initiative" ||
    input.phase === "turn_start_reinforcements" ||
    input.phase === "activation" ||
    input.phase === "morale" ||
    input.phase === "game_over";

  const scenarioState: ScenarioRuntimeState = {
    phase: input.phase,
    dzRollOff: {
      southRoll: 6,
      northRoll: 2,
      chooserSide: "south",
      reason: "rolloff",
      resolved: true,
    },
    deployment: {
      wave: isPostDeployment ? "complete" : "standard",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: input.descriptor.infiltratorMode ?? "normal",
      infiltratorBandInches: input.descriptor.infiltratorNormalBandInches ?? 6,
      placedOrderUnitIds,
    },
    startingMoraleCount: {
      south: southCount,
      north: northCount,
    },
    ...(input.phase === "activation" || input.phase === "turn_start_reinforcements"
      ? {
          initiative: {
            turn: state.turn,
            standingCounts: {
              south: southProfiles.filter((p) => Boolean(state.units[p.id])).length,
              north: northProfiles.filter((p) => Boolean(state.units[p.id])).length,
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
        }
      : {}),
    sideFirstActivationTaken: { south: false, north: false },
    activeDeedIds: input.descriptor
      .resolveActiveGloriousDeeds(state, ruleset)
      .map((d) => d.id),
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };

  state.scenarioState = scenarioState;
  input.configureScenarioState?.(state, scenarioState);

  // Re-sync activeDeedIds if configureScenarioState mutated scenario customData (e.g. Supply Raid roles)
  scenarioState.activeDeedIds = input.descriptor
    .resolveActiveGloriousDeeds(state, ruleset)
    .map((d) => d.id);

  state.combatLog = buildProvingGroundGuideLog(
    "scenarios_v1_1",
    SCENARIOS_7D_CHECKLIST
  );
  state.note = input.note;
  return state;
}

/* ============================================================================
 * 14 Per-Step Pure Snapshot Builders
 * ========================================================================== */

// Step 1 — I. Claim No Man's Land: Stage-2 Normal-Only Infiltrator vs 16" Binoculars
function buildStep01CnmlInfiltrator(seed = 7401): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s01_obj1",
      center: { x: 18.0, y: 27.5 },
      rotDeg: 0,
      label: "OBJ 1 — North Ruin",
      compoundId: "sc7d_s01_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "sc7d_s01_barricade",
      center: { x: 8.5, y: 14.5 },
      rotDeg: 0,
      label: "Midfield Barricade",
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s01",
    descriptor: CLAIM_NO_MANS_LAND_SCENARIO,
    seed,
    phase: "deployment",
    southFactionId: "fc_hereticlegion",
    southRosterName: "Heretic Infiltrator Detachment",
    northFactionId: "fc_newantioch",
    northRosterName: "New Antioch Overwatch Patrol",
    terrain,
    scenarioMarkers: [
      {
        id: "obj_1",
        label: "OBJ 1 — North Ruin",
        kind: "objective",
        x: 18.0,
        y: 27.5,
        z: 0,
        controlledBy: "neutral",
      },
    ],
    southUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 9.0,
        y: 3.0,
        z: 0,
        rot: 0,
      },
      {
        code: "DC",
        name: "Death Commando (Stage-2 Infiltrator)",
        modelId: "md_hereticdeathcommando",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_tartarusclaws", "eq_gasgrenades"],
        x: 18.0,
        y: 9.0,
        z: 0,
        rot: 0,
        deployed: false,
      },
    ],
    northUnits: [
      {
        code: "LT",
        name: "Lieutenant Spotter (16\" Binoculars)",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_binoculars", "eq_boltactionrifle", "eq_sword"],
        x: 18.0,
        y: 19.5,
        z: 0,
        rot: 180,
      },
      {
        code: "YM1",
        name: "Yeoman Sentry",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 26.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 1 (I. Claim No Man\'s Land): Stage-2 Death Commando [DC] armed to deploy. Scenario I enforces Normal +6" band (Tier-3 board-wide blocked) while North [LT] 16" Binoculars blocks center +6" band without blocking South own-DZ Safe Harbor.',
    configureScenarioState: (_state, sc) => {
      if (sc.deployment) {
        sc.deployment.wave = "infiltrator";
        sc.deployment.nextSide = "south";
        sc.deployment.infiltratorMode = "normal";
        sc.deployment.infiltratorBandInches = 6;
      }
    },
  });
}

// Step 2 — I. Claim No Man's Land: On/In Ruined Building Control (Turn 4)
function buildStep02CnmlRuinControl(seed = 7402): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s02_obj1",
      center: { x: 18.0, y: 18.0 },
      rotDeg: 0,
      label: "OBJ 1 — Central Ruined Building",
      compoundId: "sc7d_s02_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s02",
    descriptor: CLAIM_NO_MANS_LAND_SCENARIO,
    seed,
    turn: 4,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Vanguard",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Legion",
    terrain,
    scenarioMarkers: [
      {
        id: "obj_1",
        label: "OBJ 1 — Central Ruined Building",
        kind: "objective",
        x: 18.0,
        y: 18.0,
        z: 0,
        controlledBy: "neutral",
      },
    ],
    southUnits: [
      {
        code: "YM1",
        name: "Yeoman Breacher",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 19.5,
        y: 22.0,
        z: 0,
        rot: 180,
      },
      {
        code: "LT",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_sword"],
        x: 10.0,
        y: 4.0,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper (Outside 1\")",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 22.4,
        y: 19.5,
        z: 0,
        rot: 270,
      },
      {
        code: "HP",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 26.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 2 (I. Claim No Man\'s Land — Turn 4): North [HT1] stands within 1" OUTSIDE OBJ 1 (0 control). Move [YM1] inside OBJ 1 (>50% footprint overlap) to seize 2 VP control.',
  });
}

// Step 3 — II. Hunt for Heroes: Post-Deploy Secret Intel (Marks & Assets)
function buildStep03HfhSecretIntel(seed = 7403): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s03_obj1",
      center: { x: 7.5, y: 18.0 },
      rotDeg: 0,
      label: "OBJ 1 — West Ruin",
      compoundId: "sc7d_s03_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s03_obj2",
      center: { x: 18.0, y: 18.0 },
      rotDeg: 180,
      label: "OBJ 2 — Center Ruin",
      compoundId: "sc7d_s03_obj_2",
      objectiveId: "obj_2",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s03_obj3",
      center: { x: 28.5, y: 18.0 },
      rotDeg: 0,
      label: "OBJ 3 — East Ruin",
      compoundId: "sc7d_s03_obj_3",
      objectiveId: "obj_3",
      locked: true,
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s03",
    descriptor: HUNT_FOR_HEROES_SCENARIO,
    seed,
    phase: "post_deploy_secret",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Hunter Squad",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Cabal",
    terrain,
    scenarioMarkers: [
      { id: "obj_1", label: "OBJ 1 — West Ruin", kind: "objective", x: 7.5, y: 18.0, z: 0, controlledBy: "neutral" },
      { id: "obj_2", label: "OBJ 2 — Center Ruin", kind: "objective", x: 18.0, y: 18.0, z: 0, controlledBy: "neutral" },
      { id: "obj_3", label: "OBJ 3 — East Ruin", kind: "objective", x: 28.5, y: 18.0, z: 0, controlledBy: "neutral" },
    ],
    southUnits: [
      {
        code: "LT",
        name: "Lieutenant Vance (ELITE)",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_automaticrifle", "eq_sword", "eq_standardarmour"],
        x: 11.5,
        y: 4.0,
        z: 0,
        rot: 0,
      },
      {
        code: "SP",
        name: "Sniper Priest Jude (ELITE)",
        modelId: "md_sniperpriest",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sniperrifle", "eq_trenchknife"],
        x: 24.5,
        y: 4.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM1",
        name: "Yeoman Trooper",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 3.5,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HP",
        name: "Heretic Priest (ELITE)",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_sacrificialblade"],
        x: 10.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
      {
        code: "DC",
        name: "Death Commando (ELITE)",
        modelId: "md_hereticdeathcommando",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_tartarusclaws"],
        x: 18.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
      {
        code: "CH",
        name: "Heretic Chorister (ELITE)",
        modelId: "md_hereticchorister",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_sacrificialblade"],
        x: 26.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
    ],
    note: "Step 3 (II. Hunt for Heroes): Priority-0 Secret Intel bar active. Select 1 Friendly Asset + 2 Enemy Marks (hover ELITEs for ★ PRIORITY glow) and lock Secret Intel.",
    configureScenarioState: (_state, sc) => {
      sc.postDeploySecret = {
        completedSides: { south: false, north: false },
        selections: { south: null, north: null },
        revealedKeys: [],
      };
    },
  });
}

// Step 4 — II. Hunt for Heroes: Mark Kill & Directional Cover Sharpshooter
function buildStep04HfhMarkSharpshooter(seed = 7404): MatchState {
  const terrain: TerrainPiece[] = [
    // Low +0.75" Cover Wall directly North of Sniper Priest (base contact <= 0.5" along target LoS)
    makeProvingGroundCustomPiece({
      id: "sc7d_s04_sniper_cover",
      label: 'Sniper Cover Parapet (+0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(16.0, 4.75, 20.0, 5.15),
    }),
    // Objective Ruin placed East of North Mark (HP within 1.0" of obj_2, sightline x=18 stays 100% clear)
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s04_obj2",
      center: { x: 22.8, y: 30.2 },
      rotDeg: 0,
      label: "OBJ 2 — North Ruin",
      compoundId: "sc7d_s04_obj_2",
      objectiveId: "obj_2",
      locked: true,
    }),
  ];

  const ltId = unitIdFor("sc7d_s04", "south", 2);
  const hpId = unitIdFor("sc7d_s04", "north", 1);
  const chId = unitIdFor("sc7d_s04", "north", 2);

  return buildScenarioStepState({
    stepKey: "sc7d_s04",
    descriptor: HUNT_FOR_HEROES_SCENARIO,
    seed,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Marksmen",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Cabal",
    terrain,
    scenarioMarkers: [
      {
        id: "obj_2",
        label: "OBJ 2 — North Ruin",
        kind: "objective",
        x: 22.8,
        y: 30.2,
        z: 0,
        controlledBy: "neutral",
      },
    ],
    southUnits: [
      {
        code: "SP",
        name: "Sniper Priest (In Cover, Long Range)",
        modelId: "md_sniperpriest",
        factionId: "fc_newantioch",
        // No eq_sniperscope so >24" triggers Long Range modifier required by Sharpshooter
        equipmentIds: ["eq_sniperrifle", "eq_trenchknife"],
        x: 18.0,
        y: 4.2,
        z: 0,
        rot: 0,
      },
      {
        code: "LT",
        name: "Lieutenant Vance (Friendly Asset)",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_sword"],
        x: 9.0,
        y: 4.0,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HP",
        name: "Heretic Priest (Enemy Mark, TOUGH Spent)",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 18.0,
        y: 30.2,
        z: 0,
        rot: 180,
        flags: ["down", "tough_spent"],
        markers: { blood: 3 },
      },
      {
        code: "CH",
        name: "Heretic Chorister (ELITE)",
        modelId: "md_hereticchorister",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_sacrificialblade"],
        x: 30.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 4 (II. Hunt for Heroes): [SP] sits in base contact behind +0.75" Cover aiming at Long Range (~24.9" > 24") onto Down/3-Blood/TOUGH-spent Enemy Mark [HP] within 1" of OBJ 2 — killing [HP] claims +2 VP live Deeds (Sharpshooter + Kill their Leaders) & +2 EoG Mark VP.',
    configureScenarioState: (_state, sc) => {
      sc.postDeploySecret = {
        completedSides: { south: true, north: true },
        selections: {
          south: { assetUnitId: ltId, markUnitIds: [hpId] },
          north: { assetUnitId: chId, markUnitIds: [ltId] },
        },
        revealedKeys: [],
      };
    },
  });
}

// Step 5 — III. Relic Hunt: Turn-Start D3 Reinforcements & >8" Enemy Screen
function buildStep05RhReinforcements(seed = 7405): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "sc7d_s05_barricade_w",
      center: { x: 11.0, y: 15.0 },
      rotDeg: 0,
      label: "West Relic Barricade",
    }),
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "sc7d_s05_barricade_e",
      center: { x: 25.0, y: 21.0 },
      rotDeg: 0,
      label: "East Relic Barricade",
    }),
  ];

  const mhiId = unitIdFor("sc7d_s05", "south", 5);
  const ym5Id = unitIdFor("sc7d_s05", "south", 6);
  const ht2Id = unitIdFor("sc7d_s05", "north", 3);

  return buildScenarioStepState({
    stepKey: "sc7d_s05",
    descriptor: RELIC_HUNT_SCENARIO,
    seed,
    turn: 2,
    phase: "turn_start_reinforcements",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Relic Expedition",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Raiders",
    terrain,
    southUnits: [
      {
        code: "YM1",
        name: "Yeoman Alpha",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 15.0,
        y: 12.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM2",
        name: "Yeoman Bravo",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 21.0,
        y: 12.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM3",
        name: "Yeoman Charlie",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 26.0,
        y: 10.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM4",
        name: "Yeoman Delta",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 8.5,
        z: 0,
        rot: 0,
      },
      {
        code: "MHI",
        name: "Mechanised Heavy (40mm Reinforcement)",
        modelId: "md_mechanisedheavyinfantry",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_heavyshotgun", "eq_trenchclub"],
        x: 24.0,
        y: 0.8,
        z: 0,
        rot: 0,
        deployed: false,
      },
      {
        code: "YM5",
        name: "Yeoman Reserve (25mm Reinforcement)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 28.0,
        y: 0.5,
        z: 0,
        rot: 0,
        deployed: false,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Flank Screener (<8\" West DZ)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 6.0,
        y: 6.2,
        z: 0,
        rot: 180,
      },
      {
        code: "HP",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 22.0,
        y: 28.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HT2",
        name: "Heretic Reinforcement Reserve",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 20.0,
        y: 35.5,
        z: 0,
        rot: 180,
        deployed: false,
      },
    ],
    note: 'Step 5 (III. Relic Hunt): Turn 2 D3 Reinforcements (waveLimit = 2, To the Death!). North [HT1] screens <8" of West DZ flank — deploy queued 40mm [MHI] & 25mm [YM5] flush onto the glowing green Center/East DZ edge.',
    configureScenarioState: (state, sc) => {
      sc.deferTableWipeUntilAfterReinforcements = true;
      sc.reinforcementQueueBySide = {
        south: [mhiId, ym5Id],
        north: [ht2Id],
      };
      sc.turnStartReinforcements = {
        turn: 2,
        rollOff: { south: 5, north: 2 },
        winnerSide: "south",
        waveLimit: 2,
        nextSide: "south",
        deployedThisTurn: { south: 0, north: 0 },
        skippedSides: { south: false, north: false },
      };
      ensureRelicHuntData(state, v1_0Ruleset);
      syncRelicHuntVisuals(state);
    },
  });
}

// Step 6 — III. Relic Hunt: Claim Reliquary ACTION & Ledge-Fall Protect the Relic
function buildStep06RhClaimAndLedge(seed = 7406): MatchState {
  const terrain: TerrainPiece[] = [
    // Elevated +3.5" Relic Dais supporting Reliquary 5 & ledge-fall Protect the Relic rig
    makeProvingGroundCustomPiece({
      id: "sc7d_s06_relic_dais",
      label: 'Elevated Relic Dais (+3.5")',
      presetId: "hill",
      floorZ: 3.5,
      blockingZ: 3.5,
      tags: ["elevated", "climbable", "cover", "blocking"],
      partRole: "floor",
      points: makeProvingGroundRectPoints(9.5, 15.5, 14.5, 20.5),
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s06",
    descriptor: RELIC_HUNT_SCENARIO,
    seed,
    turn: 1,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Relic Hunters",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Defenders",
    terrain,
    southUnits: [
      {
        code: "YM1",
        name: "Yeoman Reliquary Claimant",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 6.0,
        y: 10.6,
        z: 0,
        rot: 0,
      },
      {
        code: "ST1",
        name: "Shocktrooper (Ledge Knockdown)",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sword", "eq_trenchclub"],
        x: 12.0,
        y: 18.2,
        z: 3.5,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Priest (Standing on +3.5\" Ledge near REL 5)",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
        x: 12.0,
        y: 19.65,
        z: 3.5,
        rot: 180,
        flags: [],
        markers: { blood: 3 },
      },
      {
        code: "HT2",
        name: "Heretic Backline",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 28.0,
        y: 31.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 6 (III. Relic Hunt): [YM1] is within 1.0" of ⛪ REL 1 (T1 expiry) ready for ★ Actions → Claim Reliquary (2D6 7+, 4 VP/turn cap T1–T3), while [ST1] faces standing TOUGH-Ready 3-Blood [HT1] at the +3.5" ledge within 1.0" of ⛪ REL 5 — knocking [HT1] Down triggers interactive ⚠ LEDGE CHECK → +3.5" Fall → Protect the Relic Deed.',
    configureScenarioState: (state, sc) => {
      sc.deferTableWipeUntilAfterReinforcements = true;
      ensureRelicHuntData(state, v1_0Ruleset);
      syncRelicHuntVisuals(state);
    },
  });
}

// Step 7 — VII. Supply Raid: Pre-Deploy Alternating Supply Caches (5/6 Placed, 0 Units Deployed)
function buildStep07SrPreDeployCaches(seed = 7407): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "sc7d_s07_ruin_w",
      center: { x: 14.0, y: 31.5 },
      rotDeg: 0,
      label: "West Supply Ruin",
    }),
    ...instantiateProvingGroundPrefab("desecrated_shrine", {
      idPrefix: "sc7d_s07_shrine_e",
      center: { x: 30.0, y: 31.0 },
      rotDeg: 0,
      label: "Impassable Shrine (>1\" Cache Gap)",
    }),
  ];

  // 48"x48" board with 12" DZs so Defender DZ (y∈[36,48]) legally accommodates 1 Cache (>6" from y=48 edge)
  return buildScenarioStepState({
    stepKey: "sc7d_s07",
    descriptor: SUPPLY_RAID_SCENARIO,
    seed,
    board: { width: 48, height: 48 },
    dzDepth: 12,
    phase: "pre_deploy_markers",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Raiders (Attacker)",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Garrison (Defender)",
    terrain,
    southUnits: [
      { code: "LT", name: "Lieutenant", modelId: "md_lieutenant", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle", "eq_sword"], x: 10, y: 4, deployed: false },
      { code: "MHI", name: "Mechanised Heavy", modelId: "md_mechanisedheavyinfantry", factionId: "fc_newantioch", equipmentIds: ["eq_heavyflamethrower", "eq_trenchclub"], x: 14, y: 4, deployed: false },
      { code: "YM1", name: "Yeoman 1", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"], x: 18, y: 4, deployed: false },
      { code: "YM2", name: "Yeoman 2", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"], x: 22, y: 4, deployed: false },
      { code: "YM3", name: "Yeoman 3", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"], x: 26, y: 4, deployed: false },
      { code: "YM4", name: "Yeoman 4", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"], x: 30, y: 4, deployed: false },
      { code: "YM5", name: "Yeoman 5", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"], x: 34, y: 4, deployed: false },
    ],
    northUnits: [
      { code: "HP", name: "Heretic Priest", modelId: "md_hereticpriest", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"], x: 16, y: 44, deployed: false },
      { code: "HT1", name: "Heretic Trooper 1", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"], x: 20, y: 44, deployed: false },
      { code: "HT2", name: "Heretic Trooper 2", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"], x: 24, y: 44, deployed: false },
      { code: "HT3", name: "Heretic Trooper 3", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"], x: 28, y: 44, deployed: false },
      { code: "HT4", name: "Heretic Trooper 4", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_boltactionrifle"], x: 32, y: 44, deployed: false },
    ],
    note: 'Step 7 (VII. Supply Raid — Pre-Deploy): 5/6 Supply Caches placed (0 units deployed; 1 Cache already in Defender North DZ). Move cursor to verify live green/red validation (>6" edges/Caches, >1" Impassable, <=1 Defender DZ, >12" Attacker DZ) and click to place Cache 6 into Deployment.',
    configureScenarioState: (state, sc) => {
      sc.preDeployMarkers = {
        totalToPlace: 6,
        placedCount: 5,
        nextSide: "south",
        firstSide: "north",
        markerKindLabel: "Supply Cache",
      };
      const sr = ensureSupplyRaidData(state, v1_0Ruleset);
      sr.attackerSide = "south";
      sr.defenderSide = "north";
      sr.rolesWereTied = false;
      sr.caches = [
        { id: "cache_1", number: 1, label: "Supply Cache 1", x: 12.0, y: 39.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
        { id: "cache_2", number: 2, label: "Supply Cache 2", x: 12.0, y: 26.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "south", intact: true },
        { id: "cache_3", number: 3, label: "Supply Cache 3", x: 23.0, y: 35.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
        { id: "cache_4", number: 4, label: "Supply Cache 4", x: 38.0, y: 26.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "south", intact: true },
        { id: "cache_5", number: 5, label: "Supply Cache 5", x: 38.0, y: 35.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
      ];
      syncSupplyRaidVisualsAndVp(state, v1_0Ruleset);
    },
  });
}

// Step 8 — VII. Supply Raid: Destroying Supply Caches (Raw HEAVY Shoot & Unengaged Fight)
function buildStep08SrDestroyCaches(seed = 7408): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "sc7d_s08_cover",
      center: { x: 14.5, y: 18.0 },
      rotDeg: 90,
      label: "Depot Barricade",
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s08",
    descriptor: SUPPLY_RAID_SCENARIO,
    seed,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Raiders (Attacker)",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Garrison (Defender)",
    terrain,
    southUnits: [
      {
        code: "MHI",
        name: "Mechanised Heavy (STRONG + HEAVY Flamer)",
        modelId: "md_mechanisedheavyinfantry",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_heavyflamethrower", "eq_trenchclub"],
        x: 9.5,
        y: 15.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM1",
        name: "Yeoman Rifleman (Non-HEAVY Shoot Blocked)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 12.8,
        y: 15.0,
        z: 0,
        rot: 0,
      },
      {
        code: "ST1",
        name: "Shocktrooper (Unengaged Fight vs Cache 2)",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sword", "eq_trenchclub"],
        x: 18.0,
        y: 20.6,
        z: 0,
        rot: 0,
      },
      {
        code: "ST2",
        name: "Shocktrooper (Daring Raid vs Cache 3)",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sword", "eq_trenchclub"],
        x: 26.0,
        y: 20.6,
        z: 0,
        rot: 0,
      },
      {
        code: "YM2",
        name: "Yeoman Reserve A",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 8.0,
        y: 4.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM3",
        name: "Yeoman Reserve B",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        x: 16.0,
        y: 4.0,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Guard (<=1\" of ST2 on Cache 3)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
        x: 27.4,
        y: 20.6,
        z: 0,
        rot: 270,
      },
      {
        code: "HP",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 18.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HT2",
        name: "Heretic Trooper A",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 10.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HT3",
        name: "Heretic Trooper B",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 26.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 8 (VII. Supply Raid): STRONG [MHI] fires raw-HEAVY Heavy Flamethrower directly at 📦 CACHE 1 (destroys on Hit, 0 Injury Roll, live VP 0/12 → 1/10). Non-HEAVY [YM1] cannot target Caches, while unengaged [ST1] unlocks Fight vs CACHE 2 & [ST2] qualifies for Daring Raid on CACHE 3.',
    configureScenarioState: (state) => {
      const sr = ensureSupplyRaidData(state, v1_0Ruleset);
      sr.attackerSide = "south";
      sr.defenderSide = "north";
      sr.rolesWereTied = false;
      sr.caches = [
        { id: "cache_1", number: 1, label: "Supply Cache 1", x: 9.5, y: 21.5, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "south", intact: true },
        { id: "cache_2", number: 2, label: "Supply Cache 2", x: 18.0, y: 22.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
        { id: "cache_3", number: 3, label: "Supply Cache 3", x: 26.0, y: 22.0, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
        { id: "cache_4", number: 4, label: "Supply Cache 4", x: 9.5, y: 28.5, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
        { id: "cache_5", number: 5, label: "Supply Cache 5", x: 18.0, y: 28.5, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "south", intact: true },
        { id: "cache_6", number: 6, label: "Supply Cache 6", x: 26.5, y: 28.5, z: 0, radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES, placedBySide: "north", intact: true },
      ];
      syncSupplyRaidVisualsAndVp(state, v1_0Ruleset);
    },
  });
}

// Step 9 — VIII. From Below: 0.25" Pit Contact, Take Sample, Volatile Reaction & Drag Cue
function buildStep09FbPitContactVolatile(seed = 7409): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("ichor_pit", {
      idPrefix: "sc7d_s09_pit_1",
      center: { x: 18.0, y: 18.0 },
      label: "Central Ichor Pit",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("ichor_pit", {
      idPrefix: "sc7d_s09_pit_2",
      center: { x: 8.5, y: 18.0 },
      label: "West Ichor Pit",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("ichor_pit", {
      idPrefix: "sc7d_s09_pit_3",
      center: { x: 27.5, y: 18.0 },
      label: "East Ichor Pit",
      locked: true,
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s09",
    descriptor: FROM_BELOW_SCENARIO,
    seed,
    dzDepth: 4,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Extraction Team",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Harvesters",
    terrain,
    southUnits: [
      {
        code: "YM1",
        name: "Yeoman Sampler (0.20\" Pit Rim)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        // Pit 1 south edge is y = 18.0 - 2.26 = 15.74; 25mm R = 0.492 -> rim at 15.542 -> gap = 0.198" <= 0.25"
        x: 18.0,
        y: 15.05,
        z: 0,
        rot: 0,
      },
      {
        code: "LT",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_sword"],
        x: 10.0,
        y: 2.5,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 33.5,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 9 (VIII. From Below): [YM1] stands 0.20" from Central Ichor Pit (🧪 6/6 • VOLATILE). Take Sample is enabled (Secure Samples muted w/ lock reason), applies +1 Blood Volatile Reaction, and dragging shows 🧪 Pit Contact (Volatile) within <=0.25".',
    configureScenarioState: (state) => {
      ensureFromBelowData(state);
      syncFromBelowVisuals(state, v1_0Ruleset);
    },
  });
}

// Step 10 — VIII. From Below: Steal Samples vs Down Enemy & Rear-Edge Secure
function buildStep10FbStealAndSecure(seed = 7410): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("ichor_pit", {
      idPrefix: "sc7d_s10_pit_1",
      center: { x: 8.5, y: 18.0 },
      label: "West Ichor Pit",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("ichor_pit", {
      idPrefix: "sc7d_s10_pit_2",
      center: { x: 18.0, y: 18.0 },
      label: "Central Ichor Pit",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("ichor_pit", {
      idPrefix: "sc7d_s10_pit_3",
      center: { x: 27.5, y: 18.0 },
      label: "East Ichor Pit",
      locked: true,
    }),
  ];

  const runnerId = unitIdFor("sc7d_s10", "south", 2);
  const sideEdgeId = unitIdFor("sc7d_s10", "south", 3);
  const downEnemyId = unitIdFor("sc7d_s10", "north", 1);

  return buildScenarioStepState({
    stepKey: "sc7d_s10",
    descriptor: FROM_BELOW_SCENARIO,
    seed,
    dzDepth: 4,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Extraction Team",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Harvesters",
    terrain,
    southUnits: [
      {
        code: "ST1",
        name: "Shocktrooper Thief (0.20\" Contact)",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sword", "eq_trenchclub"],
        x: 14.0,
        y: 24.0,
        z: 0,
        rot: 0,
      },
      {
        code: "YM1",
        name: "Yeoman Runner (North Rear Long Edge)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        // Wholly inside North 4" DZ (y∈[32,36]) touching rear long edge y=36 (36 - (35.4 + 0.492) = 0.108" <= 0.25")
        x: 24.0,
        y: 35.4,
        z: 0,
        rot: 0,
      },
      {
        code: "YM2",
        name: "Yeoman (Short West Edge — Rejected)",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        // Touching x=0 short side edge inside North DZ, NOT y=36 rear long edge
        x: 0.55,
        y: 33.8,
        z: 0,
        rot: 270,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Down Heretic Carrier (🧪2)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
        // Gap to ST1 (14.0, 24.0) = 1.18 - 0.984 = 0.196" <= 0.25"
        x: 14.0,
        y: 25.18,
        z: 0,
        rot: 180,
        flags: ["down"],
      },
      {
        code: "HP",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 31.0,
        y: 33.5,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 10 (VIII. From Below): [ST1] steals 🧪2 from Down [HT1] at 0.20" contact (with stolen provenance); [YM1] at North rear long edge (y=36") scores Secure Samples + Ichor Frenzy + Vial Thief while [YM2] on short side edge (x=0") is rejected.',
    configureScenarioState: (state) => {
      const fb = ensureFromBelowData(state);
      fb.carriedSamplesByUnitId[downEnemyId] = 2;
      fb.carriedSamplesByUnitId[runnerId] = 2;
      fb.stolenCarriedByUnitId[runnerId] = 1;
      fb.carriedSamplesByUnitId[sideEdgeId] = 1;
      syncFromBelowVisuals(state, v1_0Ruleset);
    },
  });
}

// Step 11 — IX. Fields of Glory: Weighted Deeds & +3 VP Trench Raider
function buildStep11FogTrenchRaider(seed = 7411): MatchState {
  const terrain: TerrainPiece[] = [
    // Eligible north_band -2.0" sunken trench: 8.0" long (>=6"), y∈[23.5, 26.5] wholly within 8" of North 6" DZ (y∈[30,36])
    makeProvingGroundCustomPiece({
      id: "sc7d_s11_north_trench",
      label: 'North Assault Trench (-2.0" Floor, Trench Raider Target)',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(14.0, 23.5, 22.0, 26.5),
    }),
    makeProvingGroundCustomPiece({
      id: "sc7d_s11_south_trench",
      label: 'South Reserve Trench (-2.0" Floor)',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(14.0, 9.5, 22.0, 12.5),
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s11",
    descriptor: FIELDS_OF_GLORY_SCENARIO,
    seed,
    archetype: "trench_lines",
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Trench Raiders",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Trench Line",
    terrain,
    southUnits: [
      {
        code: "ST1",
        name: "Shocktrooper Trench Raider",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_submachinegun", "eq_sword"],
        x: 18.0,
        y: 22.3,
        z: 0,
        rot: 0,
      },
      {
        code: "LT",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_sword"],
        x: 18.0,
        y: 11.0,
        z: -2.0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 18.0,
        y: 32.0,
        z: 0,
        rot: 180,
      },
      {
        code: "HP",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 26.0,
        y: 32.5,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 11 (IX. Fields of Glory): Confirm [ST1]\'s staged Move into the -2.0" sunken trench wholly within 8.0" of North DZ (0 enemies within 1") to claim +3 VP Trench Raider in the weighted 8-Deed tracker.',
  });
}

function buildHighGroundFiveObjectivesTerrain(prefix: string): {
  terrain: TerrainPiece[];
  markers: ScenarioMarker[];
} {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("high_ground_fortified_butte_5", {
      idPrefix: `${prefix}_obj1`,
      center: { x: 8.5, y: 10.5 },
      label: 'OBJ 1 — Fortified Butte (+5.0")',
      compoundId: `${prefix}_cmp_1`,
      objectiveId: "obj_1",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("high_ground_watchtower_6", {
      idPrefix: `${prefix}_obj2`,
      center: { x: 27.5, y: 10.5 },
      label: 'OBJ 2 — Watchtower (+6.0")',
      compoundId: `${prefix}_cmp_2`,
      objectiveId: "obj_2",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("high_ground_belltower_ruin_7_5", {
      idPrefix: `${prefix}_obj3`,
      center: { x: 18.0, y: 18.0 },
      label: 'OBJ 3 — Gothic Belltower (+7.5")',
      compoundId: `${prefix}_cmp_3`,
      objectiveId: "obj_3",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("high_ground_rocky_crag_5", {
      idPrefix: `${prefix}_obj4`,
      center: { x: 8.5, y: 25.5 },
      label: 'OBJ 4 — West Crag (+5.0")',
      compoundId: `${prefix}_cmp_4`,
      objectiveId: "obj_4",
      locked: true,
    }),
    ...instantiateProvingGroundPrefab("high_ground_rocky_crag_6_5", {
      idPrefix: `${prefix}_obj5`,
      center: { x: 27.5, y: 25.5 },
      label: 'OBJ 5 — East Crag (+6.5")',
      compoundId: `${prefix}_cmp_5`,
      objectiveId: "obj_5",
      locked: true,
    }),
  ];

  const markers: ScenarioMarker[] = [
    { id: "obj_1", label: 'OBJ 1 (+5.0")', kind: "objective", x: 8.5, y: 10.5, z: 5.0, controlledBy: "neutral" },
    { id: "obj_2", label: 'OBJ 2 (+6.0")', kind: "objective", x: 27.5, y: 10.5, z: 6.0, controlledBy: "neutral" },
    { id: "obj_3", label: 'OBJ 3 (+7.5")', kind: "objective", x: 18.0, y: 18.0, z: 7.5, controlledBy: "neutral" },
    { id: "obj_4", label: 'OBJ 4 (+5.0")', kind: "objective", x: 8.5, y: 25.5, z: 5.0, controlledBy: "neutral" },
    { id: "obj_5", label: 'OBJ 5 (+6.5")', kind: "objective", x: 27.5, y: 25.5, z: 6.5, controlledBy: "neutral" },
  ];

  return { terrain, markers };
}

// Step 12 — XI. The High Ground: Top Priority Secret Objective
function buildStep12HgTopPrioritySecret(seed = 7412): MatchState {
  const { terrain, markers } = buildHighGroundFiveObjectivesTerrain("sc7d_s12");
  return buildScenarioStepState({
    stepKey: "sc7d_s12",
    descriptor: THE_HIGH_GROUND_SCENARIO,
    seed,
    phase: "post_deploy_secret",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Stormers",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Garrison",
    terrain,
    scenarioMarkers: markers,
    southUnits: [
      {
        code: "LT",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_sword"],
        x: 14.0,
        y: 3.5,
        z: 0,
        rot: 0,
      },
      {
        code: "ST1",
        name: "Shocktrooper",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sword", "eq_trenchclub"],
        x: 22.0,
        y: 3.5,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HP",
        name: "Heretic Priest",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
        x: 14.0,
        y: 32.5,
        z: 0,
        rot: 180,
      },
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 22.0,
        y: 32.5,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 12 (XI. The High Ground): Varied 5.0"–7.5" High Ground layout (Gothic Belltower centerpiece + Butte, Watchtower & Crags). Lock secret Top Priority Objective (+3/+3 VP) in Priority-0 CombatPanel.',
    configureScenarioState: (_state, sc) => {
      sc.postDeploySecret = {
        completedSides: { south: false, north: false },
        selections: { south: null, north: null },
        revealedKeys: [],
      };
    },
  });
}

// Step 13 — XI. The High Ground: Highest-Z Control Override & +1 VP Diving Charge
function buildStep13HgHighestZDivingCharge(seed = 7413): MatchState {
  const { terrain, markers } = buildHighGroundFiveObjectivesTerrain("sc7d_s13");
  const strikerId = unitIdFor("sc7d_s13", "south", 1);

  return buildScenarioStepState({
    stepKey: "sc7d_s13",
    descriptor: THE_HIGH_GROUND_SCENARIO,
    seed,
    phase: "activation",
    southFactionId: "fc_newantioch",
    southRosterName: "New Antioch Stormers",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic Garrison",
    terrain,
    scenarioMarkers: markers,
    southUnits: [
      {
        code: "ST1",
        name: "Shocktrooper (+7.5\" Belfry Diver)",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_sword", "eq_trenchclub"],
        // Centered on +7.5" Belfry Crown of OBJ 3
        x: 18.0,
        y: 18.0,
        z: 7.5,
        rot: 0,
      },
      {
        code: "LT",
        name: "Lieutenant",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_sword"],
        x: 14.0,
        y: 3.5,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HT1",
        name: "Wounded Heretic (+2.5\" Nave Tier)",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
        // Standing on +2.5" Nave tier of OBJ 3 (clear of +5.0" choir y<=19.95 & North stairs x∈[17.1,18.9])
        x: 15.5,
        y: 20.65,
        z: 2.5,
        rot: 180,
        flags: ["down"],
        markers: { blood: 3 },
      },
      {
        code: "HT2",
        name: "Heretic Backline",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 24.0,
        y: 32.5,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 13 (XI. The High Ground): [ST1] on +7.5" Belfry Crown out-controls [HT1] on +2.5" Nave via Highest-Z override (and holds 4/5 Objectives for King of the Hill). Confirm 5.0" Diving Charge drop onto [HT1] for repeatable +1 VP & Death From Above.',
    configureScenarioState: (_state, sc) => {
      sc.postDeploySecret = {
        completedSides: { south: true, north: true },
        selections: {
          south: { priorityObjectiveId: "obj_3" },
          north: { priorityObjectiveId: "obj_3" },
        },
        revealedKeys: [],
      };
      sc.customData = {
        visitedObjectivesByUnit: {
          [strikerId]: ["obj_1", "obj_2", "obj_4", "obj_5"],
        },
      };
    },
  });
}

// Step 14 — XII. Great War: To the Death!, 0 Deeds & Ducat/Glory Bounty Kill
function buildStep14GwBountyKill(seed = 7414): MatchState {
  const terrain: TerrainPiece[] = [
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "sc7d_s14_barricade",
      center: { x: 11.0, y: 18.0 },
      rotDeg: 0,
      label: "No Man's Land Barricade",
    }),
  ];

  return buildScenarioStepState({
    stepKey: "sc7d_s14",
    descriptor: GREAT_WAR_SCENARIO,
    seed,
    phase: "activation",
    southFactionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
    southRosterName: "Black Klismos of Envy (0 Deeds)",
    northFactionId: "fc_hereticlegion",
    northRosterName: "Heretic High Command",
    terrain,
    southUnits: [
      {
        code: "EHK",
        name: "Envy Hell Knight (0 Deeds in Great War)",
        modelId: "md_hellknight",
        factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
        equipmentIds: ["eq_hellblade", "eq_trenchshield", "eq_combathelmet"],
        x: 18.0,
        y: 17.0,
        z: 0,
        rot: 0,
      },
    ],
    northUnits: [
      {
        code: "HP",
        name: "High-Glory Heretic Priest (TOUGH Spent)",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: [
          "eq_automaticrifle",
          "eq_sacrificialblade",
          "eq_reinforcedarmour",
          "eq_combathelmet",
        ],
        // 40mm R=0.787 + 32mm R=0.630 = 1.417; center dist 1.85 -> rim gap 0.433" <= 1.0"
        x: 18.0,
        y: 18.85,
        z: 0,
        rot: 180,
        flags: ["down", "tough_spent"],
        markers: { blood: 3 },
      },
      {
        code: "HT1",
        name: "Heretic Trooper",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_boltactionrifle"],
        x: 26.0,
        y: 31.0,
        z: 0,
        rot: 180,
      },
    ],
    note: 'Step 14 (XII. Great War): To the Death! (0 Morale) & 0 Deeds (even with Black Klismos of Envy present). Select [HP] to inspect 🏆 X VP bounty (ceil(ducats/10) + glory*3), then strike with [EHK] Hellblade to score the kill bounty.',
  });
}

/* ============================================================================
 * 14 Contiguous Tour Steps across 8 Scenarios (I, II, III, VII, VIII, IX, XI, XII)
 * ========================================================================== */

export const SCENARIOS_7D_TOUR_STEPS: ProvingGroundTourStep[] = [
  // 1. I. Claim No Man's Land (2 steps)
  {
    id: "sc7d_01_cnml_infiltrator_binocs",
    subfactionGroup: "I. Claim No Man's Land",
    stationLabel: "Scenario I • Deployment",
    title: 'Stage-2 Normal-Only Infiltrator vs 16" Binoculars',
    expect:
      'Normal +6" band active (Tier-3 blocked); [LT] 16" Binoculars blocks center +6" while South own-DZ Safe Harbor stays green.',
    actorId: unitIdFor("sc7d_s01", "south", 2),
    focusPoint: { x: 18.0, y: 11.0 },
    buildStepState: buildStep01CnmlInfiltrator,
    kind: { type: "inspect" },
  },
  {
    id: "sc7d_02_cnml_ruin_control",
    subfactionGroup: "I. Claim No Man's Land",
    stationLabel: "Scenario I • Turn 4 Control",
    title: "On/In Ruined Building Control (Turn 4)",
    expect:
      'Move [YM1] inside OBJ 1 (>50% footprint overlap) to beat [HT1] standing 1" outside on z=0 ground and seize 2 VP.',
    actorId: unitIdFor("sc7d_s02", "south", 1),
    focusPoint: { x: 19.5, y: 19.5 },
    buildStepState: buildStep02CnmlRuinControl,
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 19.5, y: 19.5, z: 0 },
    },
  },

  // 2. II. Hunt for Heroes (2 steps)
  {
    id: "sc7d_03_hfh_secret_intel",
    subfactionGroup: "II. Hunt for Heroes",
    stationLabel: "Scenario II • Secret Intel",
    title: "Post-Deploy Secret Intel: Marks & Assets",
    expect:
      "Priority-0 CombatPanel active: pick 1–3 Enemy Marks (+2 EoG VP each; all needed for Kill their Leaders) & 1 Friendly Asset (live 🛡 ASSET / 🎯 MARK canvas highlights) to lock masked TurnHud Intel chips.",
    actorId: "",
    focusPoint: { x: 18.0, y: 18.0 },
    buildStepState: buildStep03HfhSecretIntel,
    kind: { type: "inspect" },
  },
  {
    id: "sc7d_04_hfh_mark_sharpshooter",
    subfactionGroup: "II. Hunt for Heroes",
    stationLabel: "Scenario II • Mark & Sharpshooter",
    title: "Mark Kill & Directional Cover Sharpshooter",
    expect:
      'Fire [SP] Sniper Rifle from +0.75" Cover at Long Range (>24") into Down/3-Blood Mark [HP] (TOUGH spent) for +2 VP live Deeds (Sharpshooter + Kill their Leaders) & +2 EoG Mark VP.',
    actorId: unitIdFor("sc7d_s04", "south", 1),
    focusTargetId: unitIdFor("sc7d_s04", "north", 1),
    buildStepState: buildStep04HfhMarkSharpshooter,
    kind: {
      type: "shoot",
      weaponId: "eq_sniperrifle",
      targetId: unitIdFor("sc7d_s04", "north", 1),
    },
  },

  // 3. III. Relic Hunt (2 steps)
  {
    id: "sc7d_05_rh_reinforcements_screen",
    subfactionGroup: "III. Relic Hunt",
    stationLabel: "Scenario III • Reinforcements",
    title: 'Turn-Start D3 Reinforcements & >8" Enemy Screen',
    expect:
      'To the Death! active, D3 waveLimit=2; [HT1] screens <8" West DZ flank — drop queued 40mm [MHI] & 25mm [YM5] flush on East/Center DZ edge.',
    actorId: unitIdFor("sc7d_s05", "south", 5),
    focusPoint: { x: 16.0, y: 4.5 },
    buildStepState: buildStep05RhReinforcements,
    kind: { type: "inspect" },
  },
  {
    id: "sc7d_06_rh_claim_and_ledge_protect",
    subfactionGroup: "III. Relic Hunt",
    stationLabel: "Scenario III • Claim & Ledge",
    title: "Claim Reliquary ACTION & Ledge-Fall Protect the Relic",
    expect:
      '(1/2) Execute ★ Actions → Claim Reliquary (2D6 7+, 4 VP/turn cap T1–T3) on ⛪ REL 1; (2/2) Fight standing TOUGH-Ready [HT1] at the +3.5" ledge near ⛪ REL 5 for interactive ⚠ LEDGE CHECK → Fall → Protect the Relic.',
    actorId: unitIdFor("sc7d_s06", "south", 1),
    focusPoint: { x: 9.0, y: 14.5 },
    buildStepState: buildStep06RhClaimAndLedge,
    kind: {
      type: "special_action",
      actionId: "scenario_claim_reliquary",
    },
    followUp: {
      actorId: unitIdFor("sc7d_s06", "south", 2),
      label: "Fight [HT1]",
      kind: {
        type: "melee",
        weaponId: "eq_sword",
        targetId: unitIdFor("sc7d_s06", "north", 1),
      },
    },
  },

  // 4. VII. Supply Raid (2 steps)
  {
    id: "sc7d_07_sr_pre_deploy_caches",
    subfactionGroup: "VII. Supply Raid",
    stationLabel: "Scenario VII • Pre-Deploy Caches",
    title: "Pre-Deploy Alternating Supply Caches (5/6 Placed)",
    expect:
      '0 units deployed; move cursor to verify live green/red rules (>6" edges/Caches, >1" Impassable, <=1 Defender DZ, >12" Attacker DZ) & click Cache 6.',
    actorId: "",
    focusPoint: { x: 24.0, y: 31.0 },
    buildStepState: buildStep07SrPreDeployCaches,
    kind: { type: "inspect" },
  },
  {
    id: "sc7d_08_sr_destroy_caches",
    subfactionGroup: "VII. Supply Raid",
    stationLabel: "Scenario VII • Cache Destruction",
    title: "Destroying Supply Caches: Raw HEAVY Shoot & Unengaged Fight",
    expect:
      "STRONG [MHI] Heavy Flamethrower destroys 📦 CACHE 1 on Hit (0 Injury Roll, VP 0/12 → 1/10); non-HEAVY [YM1] blocked; [ST1] unlocks unengaged Fight.",
    actorId: unitIdFor("sc7d_s08", "south", 1),
    focusPoint: { x: 14.0, y: 19.0 },
    buildStepState: buildStep08SrDestroyCaches,
    kind: {
      type: "shoot",
      weaponId: "eq_heavyflamethrower",
      targetScenarioMarkerId: "cache_1",
    },
  },

  // 5. VIII. From Below (2 steps)
  {
    id: "sc7d_09_fb_pit_contact_volatile",
    subfactionGroup: "VIII. From Below",
    stationLabel: "Scenario VIII • Pit & Volatile",
    title: '0.25" Pit Contact, Take Sample, Volatile Reaction & Drag Cue',
    expect:
      'At 0.20" rim contact, ★ Actions → Take Sample scoops 1 Sample (+1 Blood Volatile Reaction); drag away to watch 🧪 Pit Contact (Volatile) clear >0.25".',
    actorId: unitIdFor("sc7d_s09", "south", 1),
    focusPoint: { x: 18.0, y: 16.5 },
    buildStepState: buildStep09FbPitContactVolatile,
    kind: {
      type: "special_action",
      actionId: "scenario_take_sample",
    },
  },
  {
    id: "sc7d_10_fb_steal_and_rear_secure",
    subfactionGroup: "VIII. From Below",
    stationLabel: "Scenario VIII • Steal & Secure",
    title: "Steal Samples vs Down Enemy & Rear-Edge Secure",
    expect:
      'Steal 🧪2 from Down [HT1] at 0.20" contact; [YM1] at North rear long edge (y=36") scores Secure Samples + Ichor Frenzy + Vial Thief ([YM2] side edge rejected).',
    actorId: unitIdFor("sc7d_s10", "south", 1),
    focusTargetId: unitIdFor("sc7d_s10", "north", 1),
    buildStepState: buildStep10FbStealAndSecure,
    kind: {
      type: "special_action",
      actionId: "scenario_steal_samples",
      targetId: unitIdFor("sc7d_s10", "north", 1),
    },
  },

  // 6. IX. Fields of Glory (1 step)
  {
    id: "sc7d_11_fog_trench_raider",
    subfactionGroup: "IX. Fields of Glory",
    stationLabel: "Scenario IX • Trench Raider",
    title: "Weighted Deeds & +3 VP Trench Raider",
    expect:
      'Move [ST1] into the -2.0" sunken trench wholly within 8.0" of North DZ (0 enemies within 1") to claim +3 VP Trench Raider in the 8-Deed tracker.',
    actorId: unitIdFor("sc7d_s11", "south", 1),
    focusPoint: { x: 18.0, y: 24.5 },
    buildStepState: buildStep11FogTrenchRaider,
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 18.0, y: 25.0, z: -2.0 },
    },
  },

  // 7. XI. The High Ground (2 steps)
  {
    id: "sc7d_12_hg_top_priority_secret",
    subfactionGroup: "XI. The High Ground",
    stationLabel: "Scenario XI • Priority Objective",
    title: "Top Priority Secret Objective (+3/+3 VP)",
    expect:
      'Varied 5.0"–7.5" High Ground layout (Gothic Belltower center + outer Butte/Watchtower/Crags); lock secret Top Priority Objective in Priority-0 CombatPanel.',
    actorId: "",
    focusPoint: { x: 18.0, y: 18.0 },
    buildStepState: buildStep12HgTopPrioritySecret,
    kind: { type: "inspect" },
  },
  {
    id: "sc7d_13_hg_highest_z_diving_charge",
    subfactionGroup: "XI. The High Ground",
    stationLabel: "Scenario XI • Diving Charge",
    title: "Highest-Z Control Override & +1 VP Diving Charge",
    expect:
      '(1/2) +7.5" [ST1] out-controls +2.5" [HT1] on OBJ 3 (5/5 King of the Hill) — confirm 5.0" Diving Charge drop; (2/2) Fight [HT1] with +1D Diving Charge for repeatable +1 VP & Death From Above.',
    actorId: unitIdFor("sc7d_s13", "south", 1),
    focusTargetId: unitIdFor("sc7d_s13", "north", 1),
    buildStepState: buildStep13HgHighestZDivingCharge,
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 16.8, y: 20.65, z: 2.5 },
      chargeTargetId: unitIdFor("sc7d_s13", "north", 1),
    },
    followUp: {
      actorId: unitIdFor("sc7d_s13", "south", 1),
      label: "Fight [HT1]",
      kind: {
        type: "melee",
        weaponId: "eq_sword",
        targetId: unitIdFor("sc7d_s13", "north", 1),
      },
    },
  },

  // 8. XII. Great War (1 step)
  {
    id: "sc7d_14_gw_bounty_kill_no_deeds",
    subfactionGroup: "XII. Great War",
    stationLabel: "Scenario XII • Kill Bounty",
    title: "To the Death!, 0 Deeds & Ducat/Glory Bounty Kill",
    expect:
      "0 Morale & 0 Deeds (Envy Petty Noble suppressed); high-Glory [HP] (TOUGH spent) shows 🏆 X VP bounty in Inspector & awards ceil(ducats/10)+glory*3 on kill.",
    actorId: unitIdFor("sc7d_s14", "south", 1),
    focusTargetId: unitIdFor("sc7d_s14", "north", 1),
    buildStepState: buildStep14GwBountyKill,
    kind: {
      type: "melee",
      weaponId: "eq_hellblade",
      targetId: unitIdFor("sc7d_s14", "north", 1),
    },
  },
];

/** Default initial state for `scenarios_v1_1` (Step 1 snapshot). */
export function buildScenarios7dInitialBenchState(): MatchState {
  return buildStep01CnmlInfiltrator(7401);
}
