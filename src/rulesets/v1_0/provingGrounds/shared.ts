import {
  localToWorld,
  normalizeDegrees,
  roundCoord,
} from "../../../engine/geometry";
import { createBlankMatchState } from "../../../engine/state";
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
} from "../../../engine/types";
import {
  resolveCatalogModel,
  resolveKeywordRefFromLabel,
  v1_0Ruleset,
} from "../index";
import {
  buildStarterCatalogUnitLoadout,
  computeUnitWeregildAndStats,
  PAID_UNIT_ENTRY_UPGRADES,
  resolveCatalogEquipmentByIdOrName,
  resolveMergedFactionArmouryEntries,
  resolveUnitEffectiveFactionId,
  validateUnitLoadout,
} from "../loadoutRules";
import {
  CLAIM_NO_MANS_LAND_BASE_DEEDS,
  CLAIM_NO_MANS_LAND_SCENARIO,
} from "../scenarios/claimNoMansLand";
import { instantiateStarterWarbandPreset } from "../starterPresets";
import { TERRAIN_PREFABS_V1_1 } from "../terrainPrefabs";

export type ProvingGroundTourStepKind =
  | {
      type: "shoot";
      weaponId: string;
      targetId?: string;
      targetScenarioMarkerId?: string;
      groundPoint?: { x: number; y: number; z: number };
      firingMode?: string;
      preferBloodbath?: boolean;
    }
  | {
      type: "melee";
      weaponId?: string;
      targetId?: string;
      targetScenarioMarkerId?: string;
      firingMode?: string;
      preferBloodbath?: boolean;
    }
  | {
      type: "spell";
      spellId: string;
      targetId?: string;
      groundPoint?: { x: number; y: number; z: number };
      destination?: { x: number; y: number; z: number };
      sinTier?: 1 | 2 | 3;
      abductUnitId?: string;
      abductDestination?: { x: number; y: number; z?: number };
      commandMode?: "move" | "shoot" | "fight" | "sacrifice";
      commandTargetId?: string;
    }
  | {
      type: "special_action";
      actionId: string;
      targetId?: string;
      destination?: { x: number; y: number; z?: number };
      preferLedgeDrop?: boolean;
    }
  | {
      type: "stage_move";
      mode: "move" | "dash" | "charge" | "retreat";
      destination: { x: number; y: number; z: number };
      chargeTargetId?: string;
      enableMoveLos?: boolean;
    }
  | {
      type: "declare_charge";
      targetId: string;
      manualBonusDice?: number[];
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
  /** Optional marker count overrides seeded when arming this step (e.g. step-local Sin without mutating initial bench pool). */
  unitMarkers?: Record<string, Record<string, number>>;
}

export interface ProvingGroundTourStepFollowUp {
  /** Optional different actor for part 2+ (e.g. Step 6 switching from [YM1] to [ST1]). Defaults to `step.actorId`. */
  actorId?: string;
  /** Concise CTA label for this beat (e.g. "Fight [HT1]"). */
  label: string;
  /** Optional override for multi-step combat pause behavior on this follow-up beat. */
  interactiveMultiStep?: boolean;
  /** Optional auto-toggle for Step 2 Bloodbath on this beat (e.g. Concentrated Attack demo). */
  preferBloodbath?: boolean;
  kind: ProvingGroundTourStepKind;
}

export function getTourStepFollowUps(
  step: Pick<ProvingGroundTourStep, "followUp" | "followUps">
): ProvingGroundTourStepFollowUp[] {
  if (step.followUps && step.followUps.length > 0) {
    return [...step.followUps];
  }
  return step.followUp ? [step.followUp] : [];
}

export interface ProvingGroundTourStep {
  id: string;
  subfactionGroup: string;
  stationLabel: string;
  title: string;
  expect: string;
  actorId: string;
  /** Optional explicit joint activation partner unitId to pre-start alongside `actorId` (e.g. `Faithful Followers`). */
  jointPartnerId?: string | null;
  /** When true, forces solo pre-start even if `actorId` has a linked `fireteamPartnerId`. */
  startSolo?: boolean;
  focusTargetId?: string;
  focusPoint?: { x: number; y: number };
  chainFromPrevious?: boolean;
  setup?: ProvingGroundTourStepSetup;
  /**
   * Optional pure deterministic per-step `MatchState` snapshot builder.
   * When present, `BenchTourController` loads this step's self-contained state
   * (supporting multi-scenario / multi-phase steps including 0-unit `pre_deploy_markers`).
   */
  buildStepState?: (seed?: number) => MatchState;
  /**
   * Optional opt-in to keep multi-step combat pauses (e.g. interactive `combat_scatter`
   * Stage A -> Stage B) active instead of auto-draining in 1 Space press.
   */
  interactiveMultiStep?: boolean;
  kind: ProvingGroundTourStepKind;
  /** Optional part 2/2 combo action armed automatically after part 1/2 resolves (e.g. Scenarios Step 6 & Step 13). */
  followUp?: ProvingGroundTourStepFollowUp;
  /** Optional multi-beat follow-up chain (`M8B.6`) armed sequentially after Part 1 resolves. */
  followUps?: ProvingGroundTourStepFollowUp[];
}

export type ProvingGroundBenchCategory =
  | "faction"
  | "scenarios"
  | "showcase"
  | "mechanics";

export interface ProvingGroundBenchSpec {
  id: string;
  title: string;
  subtitle: string;
  /** Defaults to `"faction"` when omitted; `"scenarios"` and `"showcase"` isolate non-faction benches from faction-count summaries. */
  benchCategory?: ProvingGroundBenchCategory;
  /** When true, `BenchTourController` preserves each station's curated deterministic seed in browser sessions unless `&seed=` is explicitly passed. */
  preserveDeterministicSeeds?: boolean;
  /** When true (e.g. `fx_showcase`), fits the entire board cleanly inside the viewport once and skips per-station camera pan/zoom jumps. */
  lockFullBoardCamera?: boolean;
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

export function buildProvingGroundGuideLog(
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

export interface CustomBenchUnitSpec {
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
  fireteamKind?: string;
}

export function buildCustomBenchUnitProfile(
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
      catalog.upgrades[upId] ??
      catalog.abilities[upId] ??
      catalog.advancements?.[upId] ??
      (paidDef ? { id: paidDef.id, name: paidDef.name } : undefined);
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
    ...(spec.fireteamKind ? { fireteamKind: spec.fireteamKind } : {}),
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
  profile.move = metrics.move;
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

/**
 * Resolves mutual `fireteamId` pairs across a Proving Ground side's `UnitProfile[]`
 * and synchronizes `fireteamId`, `fireteamPartnerId`, `fireteamKind`, and `FIRETEAM` keyword
 * onto both `UnitProfile` and `state.units[id]`.
 */
export function linkCustomBenchFireteamStates(
  state: MatchState,
  side: Side
): void {
  const profiles = state.rosters[side].profiles;
  const byFt = new Map<string, UnitProfile[]>();
  for (const p of profiles) {
    if (!p.fireteamId) continue;
    const list = byFt.get(p.fireteamId) ?? [];
    list.push(p);
    byFt.set(p.fireteamId, list);
  }
  for (const [ftId, members] of byFt.entries()) {
    if (members.length !== 2) continue;
    const [a, b] = members;
    const kind = a.fireteamKind ?? b.fireteamKind;
    for (const [self, partner] of [
      [a, b],
      [b, a],
    ] as const) {
      self.fireteamId = ftId;
      self.fireteamPartnerId = partner.id;
      if (kind) self.fireteamKind = kind;
      if (!self.keywords.includes("FIRETEAM")) {
        self.keywords.push("FIRETEAM");
      }
      const u = state.units[self.id];
      if (u) {
        u.fireteamId = ftId;
        u.fireteamPartnerId = partner.id;
        if (kind) u.fireteamKind = kind;
      }
    }
  }
}

/**
 * Strict v1.1 loadout + faction Armoury validator for all profiles on a Proving Ground
 * `MatchState` (reusing the exact contract enforced by `buildProvingGroundMatchState`).
 */
export function validateBenchRosterLoadouts(
  state: MatchState,
  ruleset: RulesetConstants,
  benchId: string,
  opts?: { allowlistedArmouryIds?: ReadonlySet<string> }
): void {
  for (const side of ["south", "north"] as const) {
    for (const profile of state.rosters[side].profiles) {
      if (profile.sandboxLoadoutOverride) continue;
      const effectiveFactionId =
        resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ??
        state.rosters[side].faction ??
        null;
      const catModel = resolveCatalogModel(ruleset.catalog, profile.modelId);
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
          if (opts?.allowlistedArmouryIds?.has(lowId)) continue;
          const isUniversalRulebookGloryItem =
            resolvedEq?.currency === "glory" &&
            resolvedEq?.sourcePdf === "Trench-Crusade-Digital-Rulebook.pdf";
          if (isUniversalRulebookGloryItem) continue;
          if (!armById.has(lowId)) {
            violations.push(
              `"${resolvedEq?.name ?? eqRef.name}" (${lowId}) is not in faction "${effectiveFactionId}" Armoury.`
            );
          }
        }
      }

      if (violations.length > 0) {
        throw new Error(
          `Proving Ground "${benchId}" rejected illegal loadout on ${side} [${profile.code}] ${profile.name} (${effectiveFactionId ?? "no-faction"}): ${violations.join("; ")}.`
        );
      }
    }
  }
}
