import {
  localToWorld,
  normalizeDegrees,
  roundCoord,
} from "../../engine/geometry";
import { createBlankMatchState } from "../../engine/state";
import type {
  CombatLogEntry,
  DeploymentZone,
  MatchState,
  Point2D,
  RulesetConstants,
  ScenarioMarker,
  Side,
  SideControllerKind,
  TerrainPartRole,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  resolveCatalogModel,
  resolveKeywordRefFromLabel,
  v1_0Ruleset,
} from "./index";
import {
  buildStarterCatalogUnitLoadout,
  computeUnitWeregildAndStats,
  PAID_UNIT_ENTRY_UPGRADES,
  resolveCatalogEquipmentByIdOrName,
  resolveMergedFactionArmouryEntries,
  resolveUnitEffectiveFactionId,
  validateUnitLoadout,
} from "./loadoutRules";
import {
  CLAIM_NO_MANS_LAND_BASE_DEEDS,
  CLAIM_NO_MANS_LAND_SCENARIO,
} from "./scenarios/claimNoMansLand";
import { instantiateStarterWarbandPreset } from "./starterPresets";
import { TERRAIN_PREFABS_V1_1 } from "./terrainPrefabs";

export type ProvingGroundTourStepKind =
  | {
      type: "shoot";
      weaponId: string;
      targetId?: string;
      groundPoint?: { x: number; y: number; z: number };
      firingMode?: string;
    }
  | {
      type: "melee";
      weaponId?: string;
      targetId: string;
      firingMode?: string;
    }
  | {
      type: "spell";
      spellId: string;
      targetId?: string;
      groundPoint?: { x: number; y: number; z: number };
      destination?: { x: number; y: number; z: number };
      sinTier?: 1 | 2 | 3;
    }
  | {
      type: "special_action";
      actionId: string;
      targetId?: string;
    }
  | {
      type: "stage_move";
      mode: "move" | "dash" | "charge" | "retreat";
      destination: { x: number; y: number; z: number };
      chargeTargetId?: string;
      enableMoveLos?: boolean;
    }
  | {
      type: "inspect";
      openTab?: "inspector";
    };

export interface ProvingGroundTourStepSetup {
  /** Optional unit pose overrides seeded when arming this step directly or when unchained. */
  unitPositions?: Record<
    string,
    { x: number; y: number; z?: number; rot?: number }
  >;
  /** Optional status flags to add/remove on specific units (e.g. direct-jump `hidden_stealth`). */
  unitFlags?: Record<string, { add?: string[]; remove?: string[] }>;
}

export interface ProvingGroundTourStep {
  id: string;
  stationLabel: string;
  title: string;
  expect: string;
  actorId: string;
  focusTargetId?: string;
  focusPoint?: { x: number; y: number };
  chainFromPrevious?: boolean;
  setup?: ProvingGroundTourStepSetup;
  kind: ProvingGroundTourStepKind;
}

export interface ProvingGroundBenchSpec {
  id: string;
  title: string;
  subtitle: string;
  checklist: string[];
  tourSteps: ProvingGroundTourStep[];
  buildState: () => MatchState;
}

export interface ProvingGroundUnitPlacement {
  x: number;
  y: number;
  z?: number;
  rot?: number;
  markers?: Record<string, number>;
  flags?: string[];
  notes?: string;
  /**
   * Optional extra equipment IDs to attach to this bench unit (for targeted test rigs).
   * Validated via `validateUnitLoadout` + faction Armoury unless `allowIllegalTestRig: true`.
   */
  extraEquipmentIds?: string[];
  /**
   * Optional replacement equipment IDs for this bench unit (starter innate items remain kept).
   * Validated via `validateUnitLoadout` + faction Armoury unless `allowIllegalTestRig: true`.
   */
  overrideEquipmentIds?: string[];
  /**
   * Explicit opt-out allowing an intentionally illegal loadout / test rig on this bench unit.
   * Defaults to `false` (strict `validateUnitLoadout` + faction Armoury enforcement).
   */
  allowIllegalTestRig?: boolean;
}

export interface ProvingGroundPrefabPlacementOptions {
  idPrefix: string;
  center: Point2D;
  rotDeg?: number;
  label?: string;
  compoundId?: string;
  objectiveId?: string;
  locked?: boolean;
}

/**
 * Instantiates a registered v1.1 terrain prefab (`TERRAIN_PREFABS_V1_1`) at `(center, rotDeg)`
 * with deterministic IDs and optional `compoundId` / `objectiveId` wiring.
 */
export function instantiateProvingGroundPrefab(
  prefabId: string,
  opts: ProvingGroundPrefabPlacementOptions
): TerrainPiece[] {
  const prefab = TERRAIN_PREFABS_V1_1.find((p) => p.id === prefabId);
  if (!prefab) {
    throw new Error(`Proving Ground references missing terrain prefab "${prefabId}".`);
  }

  const rotDeg = normalizeDegrees(opts.rotDeg ?? 0);
  const baseName = opts.label?.trim() || prefab.shortLabel;
  const isCompound =
    prefab.isCompound || prefab.parts.length > 1 || Boolean(opts.compoundId);
  const compoundId = isCompound
    ? opts.compoundId ?? `cmp_${opts.idPrefix}`
    : undefined;

  return prefab.parts.map((part, idx) => {
    const worldPts = part.localPoints.map((lp) => {
      const wp = localToWorld(lp, opts.center, rotDeg);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    return {
      id: `${opts.idPrefix}_${part.partKey || idx + 1}`,
      label: isCompound ? `${baseName} • ${part.label}` : baseName,
      presetId: part.presetId,
      floorZ: roundCoord(part.floorZ),
      blockingZ: roundCoord(part.blockingZ),
      ...(part.undersideZ !== undefined
        ? { undersideZ: roundCoord(part.undersideZ) }
        : {}),
      tags: [...part.tags],
      locked: Boolean(opts.locked),
      points: worldPts,
      ...(compoundId ? { compoundId, compoundLabel: baseName } : {}),
      partRole: part.partRole,
      ...(opts.objectiveId ? { objectiveId: opts.objectiveId } : {}),
    };
  });
}

export function makeProvingGroundRectPoints(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Point2D[] {
  return [
    { x: roundCoord(minX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(maxY) },
    { x: roundCoord(minX), y: roundCoord(maxY) },
  ];
}

export function makeProvingGroundCustomPiece(input: {
  id: string;
  label: string;
  presetId: string;
  floorZ: number;
  blockingZ: number;
  undersideZ?: number;
  tags: string[];
  points: Point2D[];
  partRole?: TerrainPartRole;
  compoundId?: string;
  compoundLabel?: string;
  objectiveId?: string;
  locked?: boolean;
}): TerrainPiece {
  return {
    id: input.id,
    label: input.label,
    presetId: input.presetId,
    floorZ: roundCoord(input.floorZ),
    blockingZ: roundCoord(input.blockingZ),
    ...(input.undersideZ !== undefined
      ? { undersideZ: roundCoord(input.undersideZ) }
      : {}),
    tags: [...input.tags],
    locked: Boolean(input.locked),
    points: input.points.map((pt) => ({
      x: roundCoord(pt.x),
      y: roundCoord(pt.y),
    })),
    ...(input.partRole ? { partRole: input.partRole } : {}),
    ...(input.compoundId
      ? {
          compoundId: input.compoundId,
          compoundLabel: input.compoundLabel ?? input.label,
        }
      : {}),
    ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}),
  };
}

function buildProvingGroundGuideLog(
  benchId: string,
  checklist: readonly string[]
): CombatLogEntry[] {
  const baseTimestamp = 1700000000000;
  return checklist.map((line, idx) => {
    const colonIdx = line.indexOf(":");
    const heading =
      colonIdx > 0 ? line.slice(0, colonIdx).trim() : `Station ${idx + 1}`;
    const detail = colonIdx > 0 ? line.slice(colonIdx + 1).trim() : line;
    return {
      id: `pg_${benchId}_guide_${idx + 1}`,
      timestamp: baseTimestamp + idx,
      turn: 1,
      kind: "spell",
      attackerId: "proving_ground",
      attackerLabel: "[PROVING GROUND]",
      weaponOrSpellLabel: heading,
      targetLabel: detail,
      actionOutcome: "NO_ROLL",
      targets: [],
    };
  });
}

export interface BuildProvingGroundMatchInput {
  benchId: string;
  seed: number;
  board?: { width: number; height: number };
  southPresetId: string;
  northPresetId: string;
  southPlacements: Record<string, ProvingGroundUnitPlacement>;
  northPlacements: Record<string, ProvingGroundUnitPlacement>;
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
  checklist: readonly string[];
  note?: string;
  controllers?: {
    south: SideControllerKind;
    north: SideControllerKind;
  };
  ruleset?: RulesetConstants;
}

/**
 * Reusable Scenario 1 (`Claim No Man's Land`) Turn 1 Activation 1 state builder for
 * Proving Ground test benches (`south: "human"`, `north: "human"` by default, `provingGround: true`).
 */
export function buildProvingGroundMatchState(
  input: BuildProvingGroundMatchInput
): MatchState {
  const ruleset = input.ruleset ?? v1_0Ruleset;
  const board = input.board ?? { width: 36, height: 36 };
  const state = createBlankMatchState(ruleset, board);

  const southBuilt = instantiateStarterWarbandPreset(
    ruleset,
    input.southPresetId,
    "south",
    { deterministicIds: true }
  );
  const northBuilt = instantiateStarterWarbandPreset(
    ruleset,
    input.northPresetId,
    "north",
    { deterministicIds: true }
  );

  state.turn = 1;
  state.maxTurns = CLAIM_NO_MANS_LAND_SCENARIO.maxTurns;
  state.activeSide = "south";
  state.activeActivation = null;
  state.pendingReaction = null;
  state.rosters = {
    south: {
      name: southBuilt.name,
      faction: southBuilt.faction,
      profiles: southBuilt.profiles,
    },
    north: {
      name: northBuilt.name,
      faction: northBuilt.faction,
      profiles: northBuilt.profiles,
    },
  };

  const dzDepth = 6;
  const deploymentZones: DeploymentZone[] = [
    {
      id: `pg_${input.benchId}_dz_south`,
      side: "south",
      label: "South Deployment Zone",
      points: makeProvingGroundRectPoints(0, 0, board.width, dzDepth),
    },
    {
      id: `pg_${input.benchId}_dz_north`,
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
  state.scenarioMarkers = input.scenarioMarkers;

  const placedOrderUnitIds: string[] = [];
  const placeSide = (
    side: Side,
    placements: Record<string, ProvingGroundUnitPlacement>
  ): void => {
    for (const profile of state.rosters[side].profiles) {
      const spec = placements[profile.code];
      if (!spec) {
        throw new Error(
          `Proving Ground "${input.benchId}" missing placement for ${side} unit code "${profile.code}" (${profile.name}).`
        );
      }

      const effectiveFactionId =
        resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ??
        state.rosters[side].faction ??
        null;
      const catModel = resolveCatalogModel(ruleset.catalog, profile.modelId);

      // Apply optional per-unit bench equipment overrides / additions before loadout validation
      if (spec.overrideEquipmentIds || spec.extraEquipmentIds) {
        if (!profile.loadout) {
          profile.loadout = {
            equipment: [],
            abilities: [],
            upgrades: [],
            advancements: [],
            injuries: [],
            keywords: [],
          };
        }
        const pushEq = (eqId: string) => {
          const eq = resolveCatalogEquipmentByIdOrName(ruleset.catalog, eqId);
          if (!eq) {
            throw new Error(
              `Proving Ground "${input.benchId}" references missing equipment "${eqId}" on ${side} [${profile.code}].`
            );
          }
          const existing = profile.loadout!.equipment.find(
            (e) => e.id.toLowerCase() === eq.id.toLowerCase()
          );
          if (existing) {
            existing.count = (existing.count ?? 1) + 1;
          } else {
            profile.loadout!.equipment.push({
              id: eq.id,
              name: eq.name,
              count: 1,
              ...(eq.abilityIds ? { abilityIds: [...eq.abilityIds] } : {}),
            });
          }
        };

        if (spec.overrideEquipmentIds) {
          profile.loadout.equipment = [];
          for (const innateId of catModel?.innateEquipment ?? []) {
            const innEq = ruleset.catalog.equipment[innateId];
            if (innEq) {
              profile.loadout.equipment.push({
                id: innEq.id,
                name: innEq.name,
                count: 1,
              });
            }
          }
          for (const eqId of spec.overrideEquipmentIds) {
            pushEq(eqId);
          }
        }
        for (const eqId of spec.extraEquipmentIds ?? []) {
          pushEq(eqId);
        }

        const metrics = computeUnitWeregildAndStats({
          state,
          ruleset,
          factionId: effectiveFactionId,
          profile,
        });
        profile.keywords = [...metrics.keywords];
        profile.loadout.keywords = metrics.keywords
          .map((kw) => resolveKeywordRefFromLabel(ruleset.catalog, kw))
          .filter((k) => Boolean(k.name));
        profile.fly = metrics.fly;
        profile.auras = metrics.auras;
        profile.stats = {
          meleeDice: metrics.meleeDice,
          rangedDice: metrics.rangedDice,
          armour: metrics.armour,
          costDucats: metrics.costDucats,
          costGlory: metrics.costGlory,
        };
        profile.rangedDice = metrics.rangedDice;
        profile.meleeDice = metrics.meleeDice;
        profile.armour = metrics.armour;
        profile.ducats = metrics.costDucats;
        profile.glory = metrics.costGlory;
      }

      // Enforce v1.1 unit loadout & faction Armoury legality unless explicitly opted out
      if (spec.allowIllegalTestRig) {
        profile.sandboxLoadoutOverride = true;
      } else {
        const loadoutReport = validateUnitLoadout({
          state,
          catalog: ruleset.catalog,
          factionId: effectiveFactionId,
          profile,
          sandboxOverride: false,
        });
        const violations = [...loadoutReport.violations];

        if (effectiveFactionId) {
          const armById = new Map(
            resolveMergedFactionArmouryEntries(
              ruleset.catalog,
              effectiveFactionId
            ).map((a) => [a.itemId.toLowerCase(), a])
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
                `"${resolvedEq?.name ?? eqRef.name}" (${lowId}) is not in faction "${effectiveFactionId}" Armoury.`
              );
            }
          }
        }

        if (violations.length > 0) {
          throw new Error(
            `Proving Ground "${input.benchId}" rejected illegal loadout on ${side} [${profile.code}] ${profile.name} (${effectiveFactionId ?? "no-faction"}): ${violations.join("; ")} (set allowIllegalTestRig: true to opt out explicitly).`
          );
        }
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
      const unitState: UnitState = {
        x: roundCoord(spec.x),
        y: roundCoord(spec.y),
        z: roundCoord(spec.z ?? 0),
        rot: normalizeDegrees(spec.rot ?? (side === "south" ? 0 : 180)),
        markers: cleanMarkers,
        flags: [...(spec.flags ?? [])],
        ...(spec.notes ? { notes: spec.notes } : {}),
        ...(Object.keys(cls.boundAmmunitionMap).length > 0
          ? { boundAmmunition: { ...cls.boundAmmunitionMap } }
          : {}),
      };
      state.units[profile.id] = unitState;
      placedOrderUnitIds.push(profile.id);
    }
  };

  placeSide("south", input.southPlacements);
  placeSide("north", input.northPlacements);

  const southCount = state.rosters.south.profiles.length;
  const northCount = state.rosters.north.profiles.length;

  state.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: input.seed,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: input.controllers
      ? {
          south: input.controllers.south,
          north: input.controllers.north,
        }
      : {
          south: "human",
          north: "human",
        },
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
      south: southCount,
      north: northCount,
    },
    initiative: {
      turn: 1,
      standingCounts: {
        south: southCount,
        north: northCount,
      },
      tieBreakRoll: {
        south: 6,
        north: 2,
      },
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
    sideFirstActivationTaken: {
      south: false,
      north: false,
    },
    activeDeedIds: CLAIM_NO_MANS_LAND_BASE_DEEDS.map((d) => d.id),
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };

  state.combatLog = buildProvingGroundGuideLog(input.benchId, input.checklist);
  state.note = input.note ?? "";

  return state;
}

/* ============================================================================
 * Bench #1: Sloth & 6C Firing Range (`sloth_6c`)
 * ========================================================================== */

const SLOTH_6C_CHECKLIST: string[] = [
  'Station 1 (SW • x~5", y~5"): Activate [YF] Torpor Lash-Fiend behind the L-Ruin → ★ Actions → Torture (Torture Instrument) on [WR1] at 0.5" + Sloth Taedium Operandi.',
  'Station 2 (W • x~10", y~10"): Activate [HL] Stalker of Lethe (2 Sin) → Left-Hand Path 10"–20" upfield onto -2" Sunken Trench floor (test rim rejection) or Stone Wall (>1" from [HT1]).',
  'Station 3 (Center • x~18", y~18"): Activate [PR] Lord of Acedia on +3.0" OBJ 1 roof → stage Charge down onto 2-Blood TOUGH [HP] for 🦅 Diving Charge & 🛡 STRIP TOUGH % + steppers.',
  'Station 4A (E • x~27", y~10"): Activate 0-Sin [HK] Sloth Witch-Knight behind partial wall → drag 0"–6"/6"–12" ghost for Move LoS (L) onto Cover [CH] & [DC] + Blood Magic Sin donor chips.',
  'Station 4B (SE • 8 Sin Pool): Activate [SR] Somnolent Weaver (4 Sin + 2 [HL] + 2 [YF2] = 8 Sin) to test Shroud of Balak double-Burning Inferno & frontline-first Sin donor allocation.',
];

function buildSloth6cBenchState(): MatchState {
  const terrain: TerrainPiece[] = [
    // Station 1 — Solid 4.5" L-Ruin shield wall (blocks all North LoS onto Backline Torture)
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st1_courtyard",
      label: 'Station 1 L-Ruin • Courtyard (0")',
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover"],
      partRole: "footprint",
      compoundId: "pg_sloth_st1_lruin",
      compoundLabel: "Station 1 Backline L-Ruin",
      points: makeProvingGroundRectPoints(1.5, 2.2, 7.2, 7.2),
    }),
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st1_north_wall",
      label: 'Station 1 L-Ruin • North Shield Wall (4.5" Solid)',
      presetId: "landmark",
      floorZ: 4.5,
      blockingZ: 4.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      partRole: "wall",
      compoundId: "pg_sloth_st1_lruin",
      compoundLabel: "Station 1 Backline L-Ruin",
      points: makeProvingGroundRectPoints(1.5, 7.2, 8.0, 8.0),
    }),
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st1_east_wall",
      label: 'Station 1 L-Ruin • East Shield Wall (4.5" Solid)',
      presetId: "landmark",
      floorZ: 4.5,
      blockingZ: 4.5,
      tags: ["impassable", "blocking", "cover", "wall"],
      partRole: "wall",
      compoundId: "pg_sloth_st1_lruin",
      compoundLabel: "Station 1 Backline L-Ruin",
      points: makeProvingGroundRectPoints(7.2, 2.2, 8.0, 7.2),
    }),

    // Station 2 — Hunter Start Barricade (x~10", y~11"), -2" Sunken Trench (y~21.5"), Upfield Ruin Wall (y~25.8")
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "pg_sloth_st2_start_barricade",
      center: { x: 10.0, y: 11.0 },
      rotDeg: 0,
      label: "Hunter Staging Barricade",
    }),
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st2_sunken_trench",
      label: 'Station 2 Sunken Trench (-2.0" Floor)',
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: -2.0,
      tags: ["trench", "cover"],
      partRole: "trench_lane",
      points: makeProvingGroundRectPoints(7.0, 20.0, 13.0, 23.0),
    }),
    ...instantiateProvingGroundPrefab("ruined_stone_wall", {
      idPrefix: "pg_sloth_st2_upfield_wall",
      center: { x: 10.0, y: 25.8 },
      rotDeg: 0,
      label: "Upfield Ruin Wall",
    }),

    // Station 3 — Multi-piece Compound Objective Ruin (`ruin_l_corner`) with +3.0" mezzanine & polygon Objective outline
    ...instantiateProvingGroundPrefab("ruin_l_corner", {
      idPrefix: "pg_sloth_st3_obj1",
      center: { x: 18.0, y: 17.5 },
      rotDeg: 0,
      label: "OBJ 1 — Central Sanctum",
      compoundId: "pg_sloth_obj_1",
      objectiveId: "obj_1",
      locked: true,
    }),

    // Station 4 — Partial LoS wall in front of Witch Knight (x∈[23.8, 28.0], y∈[12.0, 13.0]) + North Chorister Cover Barricade
    makeProvingGroundCustomPiece({
      id: "pg_sloth_st4_peek_wall",
      label: 'East Sightline Peek Wall (3.5")',
      presetId: "blocker",
      floorZ: 3.5,
      blockingZ: 3.5,
      tags: ["cover", "blocking", "climbable", "wall", "non_standable"],
      partRole: "wall",
      points: makeProvingGroundRectPoints(23.8, 12.0, 28.0, 13.0),
    }),
    ...instantiateProvingGroundPrefab("sandbag_barricade", {
      idPrefix: "pg_sloth_st4_north_cover",
      center: { x: 27.0, y: 25.5 },
      rotDeg: 0,
      label: "Chorister Cover Barricade",
    }),
  ];

  const scenarioMarkers: ScenarioMarker[] = [
    {
      id: "obj_1",
      label: "OBJ 1 — Central Sanctum",
      kind: "objective",
      x: 18.0,
      y: 17.5,
      z: 0,
      controlledBy: "south",
    },
  ];

  return buildProvingGroundMatchState({
    benchId: "sloth_6c",
    seed: 6001,
    board: { width: 36, height: 36 },
    southPresetId: "court_sloth_800",
    northPresetId: "heretic_legion_800",
    terrain,
    scenarioMarkers,
    checklist: SLOTH_6C_CHECKLIST,
    note: "Proving Ground: Sloth & 6C Firing Range (4 non-overlapping tactical stations • 8 South Sin pool).",
    southPlacements: {
      // Station 1: Torturer Yoke (0 Sin) at 0.5" base-to-base from Wretched #1 behind L-Ruin wall
      YF: { x: 4.5, y: 5.0, z: 0, rot: 90 },
      WR1: { x: 6.12, y: 5.0, z: 0, rot: 270 },
      WR2: { x: 3.0, y: 3.3, z: 0, rot: 0 },

      // Station 2: Hunter (2 Sin) in contact (0.02") with South face of Staging Barricade (y=10.5)
      HL: { x: 10.0, y: 9.85, z: 0, rot: 0, markers: { sin: 2 } },

      // Station 3: Praetor perched on +3.0" mezzanine ledge (clear of walls, straight jump-down lane North)
      PR: { x: 18.9, y: 16.5, z: 3.0, rot: 0 },

      // Station 4: 0-Sin Witch Knight behind partial peek wall; 4-Sin Sorcerer & 2-Sin Sniper Yoke nearby (Pool = 8 Sin)
      HK: { x: 26.5, y: 10.0, z: 0, rot: 0 },
      SR: { x: 29.8, y: 8.5, z: 0, rot: 0, markers: { sin: 4 } },
      YF2: { x: 24.2, y: 8.2, z: 0, rot: 0, markers: { sin: 2 } },
    },
    northPlacements: {
      // Station 3 target: TOUGH Heretic Priest with 2 Blood Markers on z=0 ground below Praetor's +3.0" ledge
      HP: { x: 18.9, y: 20.6, z: 0, rot: 180, markers: { blood: 2 } },

      // Station 4 targets: Chorister in Cover behind low wall (y=25.5) + Death Commando on East flank
      CH: { x: 27.0, y: 27.0, z: 0, rot: 180 },
      DC: { x: 31.5, y: 25.5, z: 0, rot: 180 },

      // Station 2 target: Heretic Trooper upfield beyond Ruin Wall (>1" clearance from wall contact spots)
      HT1: { x: 10.0, y: 29.6, z: 0, rot: 180 },

      // Remaining North Heretic Legion roster cleanly spaced in North backline
      AHI: { x: 18.0, y: 31.5, z: 0, rot: 180 },
      HT2: { x: 5.5, y: 31.0, z: 0, rot: 180 },
      HT3: { x: 14.5, y: 33.0, z: 0, rot: 180 },
      HT4: { x: 32.0, y: 32.5, z: 0, rot: 180 },
    },
  });
}

/* ============================================================================
 * Bench #2: New Antioch, Prussia & Red Brigade Proving Ground (`new_antioch_5f`)
 * ========================================================================== */

const NEW_ANTIOCH_5F_CHECKLIST: string[] = [
  'Station 1 (SW • -2.0" Trench, x~7", y~12.5"): Base NA [CE] Combat Engineer (Engineer Body Armour -2, NEGATE SHRAPNEL, Ballistic Box -1 InjD, Fortify ACTION) vs North [N_SHRP] Frag Grenades (SHRAPNEL) & Anti-Materiel Rifle (IGNORE ARMOUR).',
  'Station 2 (Center-W • x~15", y~10–19"): Prussian [HPT] Hauptmann (Tank-Splitter Sword Melt Armour) vs armoured [N_ARM] (-2) & unarmoured [N_UNARM] (0), plus [STS] Stosstruppen (+4" Masters of the Grenade = 12" onto [N_TR3] & +1D Rapid Assault Dash).',
  'Station 3 (Center-E • +3.0" Roof, x~22.9", y~14.5"): [SP] Sniper Priest (2 Blood: Absolute Faith + Aim ACTION +2D Ranged) overlooking [N_TR2]; ground [LEC] Papal Lector (Supreme Pontiff\'s Crucifix + Arise and be Healed!) next to Down [HW] Abyssinian Holy Warrior (Shotel, Anfarro, Holy Water, Tabot).',
  'Station 4 (East • x~28–32", y~12–22"): Éire [BRS] Berserker (Shield legal, 0 Armour, 0 Blood) & [EC] Éire Cleric (Away Serpents! vs 50mm [N_WLF], no Onward aura), plus Red Brigade [CC] Crimson Communicant (2 Blood: Strength through Pain) & p.8 [DOG] Guard Dog.',
];

interface CustomBenchUnitSpec {
  code: string;
  name: string;
  modelId: string;
  factionId: string;
  equipmentIds: string[];
  upgradeIds?: string[];
  x: number;
  y: number;
  z?: number;
  rot?: number;
  markers?: Record<string, number>;
  flags?: string[];
  fireteamId?: string;
}

function buildCustomBenchUnitProfile(
  ruleset: RulesetConstants,
  benchId: string,
  side: Side,
  idx: number,
  spec: CustomBenchUnitSpec
): UnitProfile {
  const catalog = ruleset.catalog;
  const model = resolveCatalogModel(catalog, spec.modelId);
  if (!model) {
    throw new Error(
      `Proving Ground "${benchId}" references missing model "${spec.modelId}".`
    );
  }
  const loadout = buildStarterCatalogUnitLoadout(catalog, model, spec.factionId);
  for (const eqId of spec.equipmentIds) {
    const eq = resolveCatalogEquipmentByIdOrName(catalog, eqId);
    if (!eq) {
      throw new Error(
        `Proving Ground "${benchId}" references missing equipment "${eqId}" on [${spec.code}].`
      );
    }
    const existing = loadout.equipment.find(
      (e) => e.id.toLowerCase() === eq.id.toLowerCase()
    );
    if (existing) {
      existing.count = (existing.count ?? 1) + 1;
    } else {
      loadout.equipment.push({
        id: eq.id,
        name: eq.name,
        count: 1,
        ...(eq.abilityIds ? { abilityIds: [...eq.abilityIds] } : {}),
      });
    }
  }

  const METHODIUS_ANCHORITE_RANGED_IDS = new Set([
    "eq_antimaterielrifle",
    "eq_autocannon",
    "eq_gascenser",
    "eq_heavyflamethrower",
    "eq_puntgun",
    "eq_trenchmortar",
  ]);
  if (
    model.id.toLowerCase() === "md_anchoriteshrine_saintmethodius" &&
    loadout.equipment.some((e) =>
      METHODIUS_ANCHORITE_RANGED_IDS.has(e.id.toLowerCase())
    )
  ) {
    loadout.equipment = loadout.equipment.filter(
      (e) => e.id.toLowerCase() !== "eq_catherinewheel"
    );
  }

  const purchasedUpgrades: string[] = [];
  for (const upId of spec.upgradeIds ?? []) {
    const paidDef = PAID_UNIT_ENTRY_UPGRADES.find(
      (u) => u.id.toLowerCase() === upId.toLowerCase()
    );
    const catUp =
      catalog.upgrades[upId] ?? catalog.abilities[upId] ?? (paidDef ? { id: paidDef.id, name: paidDef.name } : undefined);
    if (!catUp) {
      throw new Error(
        `Proving Ground "${benchId}" references missing upgrade "${upId}" on [${spec.code}].`
      );
    }
    if (!loadout.upgrades.some((u) => u.id.toLowerCase() === catUp.id.toLowerCase())) {
      loadout.upgrades.push({ id: catUp.id, name: catUp.name });
    }
    if (paidDef && !purchasedUpgrades.includes(paidDef.id)) {
      purchasedUpgrades.push(paidDef.id);
    }
  }

  const baseShape = structuredClone(model.base);
  if (
    baseShape.kind === "round" &&
    baseShape.mm < 50 &&
    loadout.equipment.some((e) => e.id.toLowerCase() === "eq_tankpalanquin")
  ) {
    baseShape.mm = 50;
  }
  if (
    baseShape.kind === "round" &&
    baseShape.mm < 40 &&
    purchasedUpgrades.some((u) => u.toLowerCase() === "ab_leviathalchorus")
  ) {
    baseShape.mm = 40;
  }
  const isPilgrimBaseFor32 =
    model.id === "md_trenchpilgrim" || model.id === "md_leperpilgrims";
  if (
    baseShape.kind === "round" &&
    baseShape.mm < 32 &&
    ((isPilgrimBaseFor32 &&
      purchasedUpgrades.some((u) => u.toLowerCase() === "ab_zealotstrength")) ||
      purchasedUpgrades.some((u) => u.toLowerCase() === "ab_wrathofgod"))
  ) {
    baseShape.mm = 32;
  }

  const profile: UnitProfile = {
    id: `pg_${benchId}_${side}_${idx + 1}`,
    code: spec.code,
    name: spec.name,
    unitType: model.name,
    unitTypeLabel: model.name,
    modelId: model.id,
    factionId: spec.factionId,
    side,
    base: baseShape,
    silhouetteHeight: model.silhouetteHeight ?? 1.5,
    move: model.defaultMove ?? model.movement ?? 6,
    fly: Boolean(model.fly),
    keywords: [...(model.keywords ?? [])],
    auras: [],
    loadout,
    ...(purchasedUpgrades.length > 0 ? { purchasedUpgrades } : {}),
    ...(spec.fireteamId ? { fireteamId: spec.fireteamId } : {}),
  };

  const metrics = computeUnitWeregildAndStats({
    state: null,
    ruleset,
    factionId: spec.factionId,
    profile,
  });
  profile.keywords = [...metrics.keywords];
  profile.loadout!.keywords = metrics.keywords
    .map((kw) => resolveKeywordRefFromLabel(catalog, kw))
    .filter((k) => Boolean(k.name));
  profile.fly = metrics.fly;
  profile.auras = metrics.auras;
  profile.stats = {
    meleeDice: metrics.meleeDice,
    rangedDice: metrics.rangedDice,
    armour: metrics.armour,
    costDucats: metrics.costDucats,
    costGlory: metrics.costGlory,
  };
  profile.rangedDice = metrics.rangedDice;
  profile.meleeDice = metrics.meleeDice;
  profile.armour = metrics.armour;
  profile.ducats = metrics.costDucats;
  profile.glory = metrics.costGlory;
  return profile;
}

function buildNewAntioch5fBenchState(): MatchState {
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
      x: 31.8,
      y: 13.0,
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
      name: "New Antioch 5F Coalition (NA / Prussia / Abyssinia / Papal / Eire / Red Brigade)",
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

/* ============================================================================
 * Bench #3: Heretic Legions & Naval Raiders Proving Ground (`heretic_5h`)
 * ========================================================================== */

const HERETIC_5H_CHECKLIST: string[] = [
  'Station 1 (Base Heretics — -2.0" Trench & Cover Wall): Wretched [WR] Dark Blessing/Law of Hell, Trooper [HT] Hellbound Soul Contract, Death Commando [DC] Hide + Stealth Generator, Priest [PRI] Binoculars 16" & Blasphemous Staff.',
  'Station 2 (+3.0" Roof & Trench Ghosts): Artillery Witch [AW] Levitate + Infernal Strike/Duck vs [N_DUCK], Tank Palanquin [PAL] +3" virtual elevation / D3" Charge / Standfast / 3" Dash, Barbed Wire Banshee [BWB] +1 InjD aura, Lost Souls Anointed [TGA] (no NEGATE FIRE).',
  'Station 3 (Knights of Avarice): Priest [AVP] Price of Greed & Standard of Mammon pinning Down [N_DN], Anointed [AVA] Gas Grenade Launcher & Coin Hammer.',
  'Station 4 (Naval Raiders, Drowned Choir & Leviathan Shoal): Abyssal Commando [ABY] water Cover/Open/Fade, Raider [NRR] Fast as Lightning / Boarding Axe / Shark Tooth Talisman, Leviathal Chorus [LCH] Dread Harmony + 12" Mounting Madness [DCH] + Wretched Chorus [DWR], Leviathan Shoal Anointed [LSA] Feeding Frenzy (+2D) & Chosen Sons.',
];

function buildHeretic5hBenchState(): MatchState {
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
    // Station 3: Knights of Avarice
    {
      code: "AVP",
      name: "Avarice Priest (Greed + Standard)",
      modelId: "md_hereticpriest_avarice",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      equipmentIds: ["eq_standardofmammon", "eq_pistol", "eq_sword", "eq_standardarmour"],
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

const TRENCH_PILGRIMS_5G_CHECKLIST: readonly string[] = [
  'Station 1 (Base Pilgrims & Glory): War Prophet [WP] in -2" Trench (Memento Mori, Laying on of Hands, Trenchant Galero, Holy Grenade vs [DL1]), Castigator [CG] (Enforced Orthodoxy + 6" Path of Righteousness), Punt Gun Pilgrim [PG] touching Martyr Penitent [MP] (Overcharge + Pills contrast), & Stigmatic Nun [SN] on +3" Roof (REGENERATE 1 -> Blessed Stigmata + Agile Diving Charge).',
  'Station 2 (Cavalcade of the Tenth Plague): Prophet [TPW] within 3" of [HT2] (Day of His Wrath IGNORE ARMOUR), Hyssop Weave Nun [HYN] (Purifying Rite Blessing pass), & Sacrificial Lamb Pilgrim [SLP] (Warded by Blood).',
  'Station 3 (Saint Methodius Anchorites): [AS1] (Autocannon Full Auto + Sacred Geometry + Piston Legs Grind to Dust vs Down [HT3]), [AS2] (Trench Mortar 6"-36" High Trajectory + Grand Anchorite Impossible to Stop vs [HT5] + Holy Diesel Engine), & [AS3] (Gas Censer 6" Cloud of Gas + Wrathful Cherub Face Cower Before The Lord vs [HT4]).',
  'Station 4 (Sacred Affliction, Saint Lazarus & Blessed Flock): Lazarist Prophet [LP] (Gift of the Sacrament + Holy Icon Armour IMPERVIOUS), Wrath of God [WOG] (Blood-immune + Holy Icon Shield + Penitent\'s Phylactery vs [HT7]), Blessed Millstone [BM] (5" -> 7" Move unburden vs Down [HT6]), Leper-Knight [LK] (Knightly Code + Sacred Code vs ELITE [HP1]), & unguided Blessed Flock Communicant [BFC] (Guidance >6" Risky, non-ELITE).',
];

function buildTrenchPilgrims5gBenchState(): MatchState {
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

/* ============================================================================
 * Guided Proving Ground Tour Steps (`M5G.1` Space-Driven Firing Range Queue)
 * ========================================================================== */

const SLOTH_6C_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "sloth_torture",
    stationLabel: "Station 1",
    title: "[YF] Torture → [WR1]",
    expect: "★ Actions → Torture: +1/+2 Sin & Down (spends Fight slot)",
    actorId: "preset_south_court_sloth_800_5",
    focusTargetId: "preset_south_court_sloth_800_7",
    kind: {
      type: "special_action",
      actionId: "torture",
      targetId: "preset_south_court_sloth_800_7",
    },
  },
  {
    id: "sloth_lhp_trench",
    stationLabel: "Station 2",
    title: "[HL] Left-Hand Path → -2.0\" Trench",
    expect: "−2 Sin teleport 10\"–24\" onto -2.0\" sunken floor",
    actorId: "preset_south_court_sloth_800_4",
    focusPoint: { x: 10.0, y: 21.5 },
    kind: {
      type: "spell",
      spellId: "up_lefthandpath",
      destination: { x: 10.0, y: 21.5, z: -2.0 },
    },
  },
  {
    id: "sloth_diving_charge",
    stationLabel: "Station 3",
    title: "[PR] +3.0\" Roof Diving Charge → [HP]",
    expect: "Diving Charge landing roll (+1D melee) onto 2-Blood TOUGH [HP]",
    actorId: "preset_south_court_sloth_800_1",
    focusTargetId: "preset_north_heretic_legion_800_1",
    kind: {
      type: "stage_move",
      mode: "charge",
      destination: { x: 18.9, y: 18.95, z: 0 },
      chargeTargetId: "preset_north_heretic_legion_800_1",
    },
  },
  {
    id: "sloth_strip_tough",
    stationLabel: "Station 3",
    title: "[PR] Malebranche Sword → TOUGH [HP]",
    expect: "STRIP TOUGH % odds & injury steppers on 2-Blood target",
    actorId: "preset_south_court_sloth_800_1",
    focusTargetId: "preset_north_heretic_legion_800_1",
    chainFromPrevious: true,
    setup: {
      unitPositions: {
        preset_south_court_sloth_800_1: { x: 18.9, y: 18.95, z: 0 },
      },
      unitFlags: {
        preset_south_court_sloth_800_1: { remove: ["down"] },
      },
    },
    kind: {
      type: "melee",
      weaponId: "eq_malebranchesword",
      targetId: "preset_north_heretic_legion_800_1",
    },
  },
  {
    id: "sloth_move_los",
    stationLabel: "Station 4A",
    title: "[HK] Move Ghost → Live Move LoS",
    expect: "Live 2.5D sightlines clear partial wall onto Cover [CH] & [DC]",
    actorId: "preset_south_court_sloth_800_3",
    focusTargetId: "preset_north_heretic_legion_800_3",
    kind: {
      type: "stage_move",
      mode: "move",
      destination: { x: 29.2, y: 12.2, z: 0 },
      enableMoveLos: true,
    },
  },
  {
    id: "sloth_burning_inferno",
    stationLabel: "Station 4B",
    title: "[SR] Burning Inferno (3 Sin) → [DC]",
    expect: "IGNORE ARMOUR direct hit + frontline-first sinDonorChips",
    actorId: "preset_south_court_sloth_800_2",
    focusTargetId: "preset_north_heretic_legion_800_2",
    kind: {
      type: "spell",
      spellId: "up_goetic_burninginferno",
      targetId: "preset_north_heretic_legion_800_2",
      sinTier: 3,
    },
  },
];

const NEW_ANTIOCH_5F_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "na5f_shrapnel_pit",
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
    id: "na5f_hpt_armoured",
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
    stationLabel: "Station 2",
    title: "[STS] Frag Grenades → 10.0\" [N_TR3]",
    expect: "12\" Prussian Masters of the Grenade range + Ignore Long Range",
    actorId: "pg_new_antioch_5f_south_3",
    focusTargetId: "pg_new_antioch_5f_north_4",
    kind: {
      type: "shoot",
      weaponId: "eq_grenades",
      targetId: "pg_new_antioch_5f_north_4",
    },
  },
  {
    id: "na5f_sp_aim",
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
    id: "na5f_ec_serpents",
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
    id: "na5f_cc_melee",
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
    stationLabel: "Station 4",
    title: "[DOG] Inspect 16\" Guard Dog Bubble",
    expect: "16\" anti-Infiltrator aura ring + Four Paws / Teeth & Claws",
    actorId: "pg_new_antioch_5f_south_10",
    kind: {
      type: "inspect",
      openTab: "inspector",
    },
  },
];

const HERETIC_5H_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "h5h_dc_hide",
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
    stationLabel: "Station 3",
    title: "[AVP] Price of Greed → Armoured [N_MHI]",
    expect: "Adds target's Armour (-2) as +2 InjD bonus",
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
    id: "h5h_lsa_frenzy",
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

const TRENCH_PILGRIMS_5G_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "tp5g_wp_holygrenade",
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

const MERCENARIES_5I_CHECKLIST: string[] = [
  '1. Station 1 (West) — Sister of Saint Cosmas [SC] (25mm, -1 Arm): ★ Actions → Treat (+2D Expert Medic) on Down/2-Blood [YM1], plus Misericordia Finish the Fallen (+2 InjD total) vs Down mortal [HT1].',
  '2. Station 1 (West) — Witchburner [WB] (32mm, -2 Arm, Down): Dignified Conduct preserves full 6" Move when standing up (and blocks Dash/forced moves), while Elitist walks away from non-ELITE [HT2] with 0 Free Strikes, then ★ Actions → Divine Judgement (18" no-LoS through 3" solid wall) vs Fallen TOUGH [HP1] (OoA→Down without burning TOUGH + Found Guilty +1 Blood even on No Effect).',
  '3. Station 2 (South-Mid) — Mendelist Ammo Monk [AM] (25mm, Unarmed Lock): ★ Actions → Ammunition Sacrament (Risky 0D) on adjacent [YM2] → choose Cartridge of His Wrath (BLAST 2" + SHRAPNEL), then fire [YM2] Bolt Action Rifle into clustered [HT3]/[HT4].',
  '4. Station 2 (South-Mid) — Communicant Anti-Tank Hunter [ATH] (40mm, -1 Profile Armour): unarmed Iron Fists (CLEAVE 2, -1D Off-Hand on 2nd swing) vs [HT5].',
  '5. Station 3 (East) — Combat Biologist [CB] & Observer [OB]: Vivisector Pain Amplifier drops Crit threshold from 12+ to 8+ vs 4-Blood DEMONIC [HK1] (+1 Blessing via Prize Specimens on OoA); Observer [OB] applies Temporal Fugue (-1D incoming) and swings Spear of the Synod (1H Melee, BLOCK, CLEAVE 2).',
  '6. Station 3 (East) — Scripture Guardian [SG] (40mm, -2 Arm, GOLEM): Slow caps Dash at 3" (Move stays 6"); engaged Spoken Vengeful Scripture fires at <=1" [HT7] with no Shooting-into-Melee randomization and Unmaking (+3 InjMod normal / Crit IGNORE ARMOUR +3 extra InjD +6 InjMod vs 3-Blood target).',
  '7. Station 4 (North) — Mamluk Faris [MF], Goetic Warlock [GW], Sin Eater [SE] & Trench Companion [TC]: [MF] fires ASSAULT Jezzail (+1D Alchemical, Polearm + Trench Shield -3 Arm, Page 5 MERCENARY blocks NA Concentrated Attack despite Sworn Brethren Fireteam with [LT1]); [GW] casts 0-cost engaged Necrotic Gaze (doubles 2→4 Blood on [YM3] alongside Barbed Embrace & Disturbing Presence); [SE] swings Tenderiser Maul (Mulch: Crushing +2 InjMod vs Swinging multi-target on [YM4]/[YM5]); [TC] Hellbeast bites [YM6] with +1D FIRE (Agile +1D Dash & Pack Mentality Morale exclusion).',
];

function buildMercenaries5iBenchState(): MatchState {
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

const MERCENARIES_5I_TOUR_STEPS: ProvingGroundTourStep[] = [
  {
    id: "m5i_sc_treat",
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
    stationLabel: "Station 2",
    title: "[AM] ★ Actions → Ammunition Sacrament → [YM2]",
    expect: "Risky 0D Success Roll → post-roll choice grants Cartridge of His Wrath (BLAST 2\" + SHRAPNEL)",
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
    id: "m5i_sg_slow_dash",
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
    id: "m5i_mf_jezzail",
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
    id: "m5i_gw_necrotic",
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
    stationLabel: "Station 4",
    title: "[TC] Trench Companion Hellbeast (+1D FIRE Bite) → [YM6]",
    expect: "Inherits HERETIC (Fierce Loyalty), excluded from Morale (Pack Mentality), Agile +1D Dash & Hellbeast +1D FIRE melee",
    actorId: "pg_mercenaries_5i_north_13",
    focusTargetId: "pg_mercenaries_5i_south_15",
    kind: {
      type: "melee",
      weaponId: "ab_teethandclaws",
      targetId: "pg_mercenaries_5i_south_15",
    },
  },
];

export const PROVING_GROUND_BENCHES: readonly ProvingGroundBenchSpec[] = [
  {
    id: "sloth_6c",
    title: "Sloth & 6C Firing Range",
    subtitle:
      'Turn 1 Act 1 • Silk Bed of Sloth (8 Sin) vs Heretic Legion • 4 Tactical Stations (Torture, Left-Hand Path, +3" Diving Charge/TOUGH, Move LoS & Sin Donors)',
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
