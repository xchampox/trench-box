import { isBaseEligibleForMaxDiameterMm, resolveTargetInjury } from "../../../engine/combat";
import {
  getEffectiveSilhouetteHeight,
  roundCoord,
  type UnitFootprint3D,
} from "../../../engine/geometry";
import { resolveSafeStraightLineDisplacement } from "../../../engine/matchLoop";
import type {
  CombatLogTargetSummary,
  MatchState,
  RollLogEntry,
  RulesetConstants,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import { executeV1FallingInjury } from "../stuntRules";
import { canUnitBeForcedMoved, resolveDefenderArmourSplit, unitHasStandfastArmour } from "./keywordsAndArmour";
import { unitHasActiveSacrificialLamb, unitHasPilgrimBloodMarkerImmunity } from "../factions/trenchPilgrimsPassives";
import { unitHasEireBerserker } from "../factions/newAntiochPassives";
import { resolveEffectiveUnitKeywords, resolveUnitEffectiveFactionId } from "../loadoutRules";

/* ============================================================================
 * Unified v1.1 Forced-Displacement Resolver (M8A.4)
 * ----------------------------------------------------------------------------
 * Single source of truth for all combat/spell straight-line knockbacks & pulls:
 *  - Centralized Forced-Move Immunity (`Witchburner` `Dignified Conduct`,
 *    `Cloak of the Morningstar` `Defiant Rebellion`).
 *  - Rulebook p. 23 `Down` movement lock (`allowWhenDown` defaults to `false`).
 *  - Optional base-size ceiling (`<= 40mm`).
 *  - Strict `resolveSafeStraightLineDisplacement` forward sweep with zero raw
 *    `x + dx * dist` bypasses, honoring `allowUpwardClimb`, `allowDownwardDrop`,
 *    and `forbidEnemyEngagementZone`.
 *  - Automatic `>= 3.0"` Falling Injury Roll parity + concise push/pull telemetry.
 * ========================================================================== */

export interface RulesetForcedDisplacementInput {
  state: MatchState;
  ruleset: RulesetConstants;
  targetProfile: UnitProfile;
  targetState: UnitState;
  /** True if the target is currently Down (prior to or as a result of this Injury Roll). */
  targetIsDown: boolean;
  /** Straight-line displacement distance in inches (already rolled, e.g., D6" or D3", or requested pull). */
  distanceInches: number;
  /** Direction relative to `originPoint`: push directly away, or pull directly toward. */
  direction: "push_away" | "pull_toward";
  /** Reference world point (attacker center or landed blast point). */
  originPoint: { x: number; y: number };
  /** Human-readable weapon/spell/ability label (e.g. `"Light of Samael"`). */
  sourceLabel: string;
  /** Optional base diameter ceiling in mm (e.g. `40` for Light of Samael / Tormentor Chain / Vivisector). */
  maxBaseDiameterMm?: number;
  /** Default `false` for knockbacks; `true` for pulls that permit Climbing (`Tormentor Chain`, `Lance of Asmoday`). */
  allowUpwardClimb?: boolean;
  /** Default `true`; set `false` when rules forbid Jumping Down (`Vivisector` `Inflict Pain`). */
  allowDownwardDrop?: boolean;
  /** Default `false`; set `true` when rules forbid entering within `1.0"` of enemy models (`Vivisector`). */
  forbidEnemyEngagementZone?: boolean;
  /** Default `false` (Rulebook p. 23 Down lock); `true` when rule says "even if it is Down". */
  allowWhenDown?: boolean;
  /** Optional pre-computed pull destination (e.g. from `computeStraightLinePullDestination`). */
  rawDestOverride?: { x: number; y: number; z: number };
  /** Deployed non-OoA unit blockers excluding the target. */
  blockers: readonly UnitFootprint3D[];
  /** Optional manual Falling Injury dice (for deterministic tests/UI overrides). */
  manualFallInjuryDice?: readonly number[] | null;
  rng: () => number;
}

export interface RulesetForcedDisplacementResult {
  attempted: boolean;
  immune: boolean;
  immuneReason: string | null;
  blockedByDown: boolean;
  blockedByBaseSize: boolean;
  moved: boolean;
  movedInches: number;
  haltedByObstacle: boolean;
  movedTo: { x: number; y: number; z: number } | null;
  peakZ: number;
  dropInches: number;
  fallMarkerDeltas: Record<string, number>;
  fallAddFlags: string[];
  fallRollLogEntries: RollLogEntry[];
  fallNotes: string[];
  fallSummary?: CombatLogTargetSummary["forcedPullFall"];
  /** Concise human-facing telemetry fragment for combat logs & toasts (e.g. `Pushed 1.2" (stopped by terrain)`). */
  telemetryTag: string | null;
  notes: string[];
}

function emptyResult(
  overrides?: Partial<RulesetForcedDisplacementResult>
): RulesetForcedDisplacementResult {
  return {
    attempted: false,
    immune: false,
    immuneReason: null,
    blockedByDown: false,
    blockedByBaseSize: false,
    moved: false,
    movedInches: 0,
    haltedByObstacle: false,
    movedTo: null,
    peakZ: 0,
    dropInches: 0,
    fallMarkerDeltas: {},
    fallAddFlags: [],
    fallRollLogEntries: [],
    fallNotes: [],
    telemetryTag: null,
    notes: [],
    ...overrides,
  };
}

/**
 * Resolves any v1.1 straight-line forced push or pull through one unified pipeline.
 */
export function resolveRulesetForcedDisplacement(
  input: RulesetForcedDisplacementInput
): RulesetForcedDisplacementResult {
  const {
    state,
    ruleset,
    targetProfile,
    targetState,
    targetIsDown,
    distanceInches,
    direction,
    originPoint,
    sourceLabel,
    maxBaseDiameterMm,
    allowUpwardClimb = false,
    allowDownwardDrop = true,
    forbidEnemyEngagementZone = false,
    allowWhenDown = false,
    rawDestOverride,
    blockers,
    manualFallInjuryDice,
    rng,
  } = input;

  if (distanceInches <= 1e-4) {
    return emptyResult({ peakZ: roundCoord(targetState.z) });
  }

  // 1. Base-size ceiling check (e.g. `<= 40mm` for Light of Samael, Tormentor Chain, Vivisector)
  if (
    maxBaseDiameterMm !== undefined &&
    !isBaseEligibleForMaxDiameterMm(targetProfile, maxBaseDiameterMm)
  ) {
    return emptyResult({
      attempted: true,
      blockedByBaseSize: true,
      peakZ: roundCoord(targetState.z),
    });
  }

  // 2. Centralized Forced-Move Immunity (`Witchburner` `Dignified Conduct` / `Cloak of the Morningstar` `Defiant Rebellion`)
  if (!canUnitBeForcedMoved(targetProfile, ruleset.catalog)) {
    return emptyResult({
      attempted: true,
      immune: true,
      immuneReason: "Forced move immune",
      peakZ: roundCoord(targetState.z),
      telemetryTag: "Forced move immune",
      notes: [`${sourceLabel}: [${targetProfile.code}] is immune to forced moves`],
    });
  }

  // 3. Rulebook p. 23 `Down` movement lock unless rule explicitly permits moving Down models
  if (targetIsDown && !allowWhenDown) {
    return emptyResult({
      attempted: true,
      blockedByDown: true,
      peakZ: roundCoord(targetState.z),
      notes: [`${sourceLabel}: forced move blocked ([${targetProfile.code}] is Down)`],
    });
  }

  // 4. Compute straight-line raw destination vector
  let rawDest: { x: number; y: number; z: number };
  if (rawDestOverride) {
    rawDest = { ...rawDestOverride };
  } else {
    const dx =
      direction === "push_away"
        ? targetState.x - originPoint.x
        : originPoint.x - targetState.x;
    const dy =
      direction === "push_away"
        ? targetState.y - originPoint.y
        : originPoint.y - targetState.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-4) {
      return emptyResult({
        attempted: true,
        peakZ: roundCoord(targetState.z),
      });
    }
    const travel =
      direction === "pull_toward" ? Math.min(distanceInches, len) : distanceInches;
    rawDest = {
      x: targetState.x + (dx / len) * travel,
      y: targetState.y + (dy / len) * travel,
      z: targetState.z,
    };
  }

  // 5. Execute strict engine straight-line sweep (blocks ladders, open_trench walls, sheer faces, barriers, unit bases)
  const swept = resolveSafeStraightLineDisplacement({
    start: { x: targetState.x, y: targetState.y, z: targetState.z },
    rawDest,
    rot: targetState.rot,
    base: targetProfile.base,
    effHeight: getEffectiveSilhouetteHeight(
      targetProfile,
      targetState,
      ruleset.statusFlags
    ),
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    allowUpwardClimb,
    allowDownwardDrop,
    forbidEnemyEngagementZone,
    moverSide: targetProfile.side,
  });

  const verb = direction === "pull_toward" ? "Pulled" : "Pushed";
  const verbLower = direction === "pull_toward" ? "pulled" : "pushed";
  const dirPhrase = direction === "pull_toward" ? "toward attacker" : "away";
  const stopSuffix = swept.haltedByObstacle ? " (stopped by terrain)" : "";

  if (swept.movedInches <= 1e-3) {
    const telemetryTag = swept.haltedByObstacle
      ? `${verb} 0.0" (stopped by terrain)`
      : null;
    const notes = swept.haltedByObstacle
      ? [`${sourceLabel}: ${verbLower} 0.0" ${dirPhrase} (stopped by terrain)`]
      : [];
    return emptyResult({
      attempted: true,
      haltedByObstacle: swept.haltedByObstacle,
      peakZ: swept.peakZ,
      telemetryTag,
      notes,
    });
  }

  const telemetryTag = `${verb} ${swept.movedInches.toFixed(1)}"${stopSuffix}`;
  const notes: string[] = [
    `${sourceLabel}: ${verbLower} ${swept.movedInches.toFixed(1)}" ${dirPhrase}${stopSuffix}`,
  ];

  // 6. RAW `>= 3.0"` Falling Injury Roll if displaced off an elevated surface
  const dropInches = roundCoord(
    Math.max(
      0,
      targetState.z - swept.z,
      swept.maxSingleDropInches,
      swept.totalDropFromPeakInches
    )
  );
  const fallMarkerDeltas: Record<string, number> = {};
  const fallAddFlags: string[] = [];
  const fallRollLogEntries: RollLogEntry[] = [];
  const fallNotes: string[] = [];
  let fallSummary: CombatLogTargetSummary["forcedPullFall"];

  if (dropInches >= ruleset.movement.fallMinDropInches - 1e-6) {
    const fallRes = executeV1FallingInjury(
      state,
      ruleset,
      targetProfile.id,
      {
        dropInches,
        fallLandingPos: { x: swept.x, y: swept.y },
        fallLandingZ: swept.z,
      },
      {
        manualInjuryDice: manualFallInjuryDice,
        rng,
      }
    );
    if (fallRes) {
      for (const [mk, mv] of Object.entries(fallRes.markerDeltas)) {
        fallMarkerDeltas[mk] = (fallMarkerDeltas[mk] ?? 0) + mv;
      }
      for (const f of fallRes.addFlags) {
        if (f && !fallAddFlags.includes(f)) fallAddFlags.push(f);
      }
      fallRollLogEntries.push(...fallRes.rollLogEntries);
      fallNotes.push(...fallRes.notes);
      notes.push(...fallRes.notes);
      fallSummary = {
        dropInches,
        fallInjuryDice:
          fallRes.injuryResult && fallRes.injuryResult.allDice.length > 0
            ? fallRes.injuryResult.allDice
            : undefined,
        fallInjuryTotal:
          fallRes.injuryResult && fallRes.injuryResult.allDice.length > 0
            ? fallRes.injuryResult.total
            : undefined,
        fallOutcomeLabel:
          fallRes.injuryResult?.outcomeLabel ?? "No Fall Injury Roll",
        immuneToFallInjury: fallRes.skippedRoll,
      };
    }
  }

  return {
    attempted: true,
    immune: false,
    immuneReason: null,
    blockedByDown: false,
    blockedByBaseSize: false,
    moved: true,
    movedInches: swept.movedInches,
    haltedByObstacle: swept.haltedByObstacle,
    movedTo: { x: swept.x, y: swept.y, z: swept.z },
    peakZ: swept.peakZ,
    dropInches,
    fallMarkerDeltas,
    fallAddFlags,
    fallRollLogEntries,
    fallNotes,
    fallSummary,
    telemetryTag,
    notes,
  };
}

/* ============================================================================
 * Acyclic Post-Displacement Hazard Hook Registry (e.g. Scenario VIII Ichor Pits)
 * ----------------------------------------------------------------------------
 * Scenarios register downward into `combat/forcedDisplacement.ts` so `combat/*`
 * never imports `scenarios/*`, preserving 0 circular imports across `src/**`.
 * ========================================================================== */

export type ForcedDisplacementPostHook = (input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  movedUnitId: string;
  causedByUnitId: string | null;
  prevPose: { x: number; y: number; z: number; rot?: number };
}) => void;

const forcedDisplacementPostHooks = new Map<string, ForcedDisplacementPostHook>();

export function registerForcedDisplacementPostHook(
  id: string,
  hook: ForcedDisplacementPostHook
): void {
  forcedDisplacementPostHooks.set(id, hook);
}

export function runForcedDisplacementPostHooks(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  movedUnitId: string;
  causedByUnitId: string | null;
  prevPose: { x: number; y: number; z: number; rot?: number };
}): void {
  for (const hook of forcedDisplacementPostHooks.values()) {
    hook(input);
  }
}

/* ============================================================================
 * Iron Wall Kalkan `Othismos ACTION` Tandem-Sweep Push & Terrain-Slam (Sultanate p. 20)
 * ----------------------------------------------------------------------------
 * - Brazen Bull moves straight toward contacted `<= 40mm` enemy up to its
 *   Movement Characteristic, pushing the enemy directly ahead.
 * - Clamps tandem travel to `min(enemySweep, bullSweepWithEnemyCleared)` so a
 *   wider `60mm` Bull never clips into a `< 60mm` gap behind a smaller enemy
 *   (while permitting ledge pushes where the enemy drops off a ledge ahead of
 *   the Bull stopping at the ledge rim).
 * - Rolls terrain-slam Injury Roll ONLY when the pushed enemy itself halts
 *   against `> 0.5"` terrain at that clamped distance (never when stopped by
 *   another model or when halted early by the Bull's own footprint).
 * ========================================================================== */

export interface OthismosPushResult {
  ok: boolean;
  reason?: string;
  immune?: boolean;
  movedInches: number;
  bullTo: { x: number; y: number; z: number };
  enemyTo: { x: number; y: number; z: number };
  haltedBy: "terrain" | "unit" | "board_edge" | "bull_blocked" | null;
  haltingTerrainLabel: string | null;
  terrainSlamTriggered: boolean;
  slamInjuryRollLog: RollLogEntry | null;
  slamOutcomeLabel: string | null;
  slamMarkerDeltas: Record<string, number>;
  slamAddFlags: string[];
  fallDropInches: number;
  fallSummary?: CombatLogTargetSummary["forcedPullFall"];
  fallRollLogEntries: RollLogEntry[];
  fallMarkerDeltas: Record<string, number>;
  fallAddFlags: string[];
  notes: string[];
}

export function resolveOthismosPush(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  bullProfile: UnitProfile;
  bullState: UnitState;
  enemyProfile: UnitProfile;
  enemyState: UnitState;
  maxMoveInches: number;
  blockersExcludingBoth: readonly UnitFootprint3D[];
  manualSlamInjuryDice?: readonly number[] | null;
  manualFallInjuryDice?: readonly number[] | null;
  rng: () => number;
}): OthismosPushResult {
  const {
    state,
    ruleset,
    bullProfile,
    bullState,
    enemyProfile,
    enemyState,
    maxMoveInches,
    blockersExcludingBoth,
    manualSlamInjuryDice,
    manualFallInjuryDice,
    rng,
  } = input;

  const baseEmpty = (
    overrides?: Partial<OthismosPushResult>
  ): OthismosPushResult => ({
    ok: true,
    movedInches: 0,
    bullTo: { x: bullState.x, y: bullState.y, z: bullState.z },
    enemyTo: { x: enemyState.x, y: enemyState.y, z: enemyState.z },
    haltedBy: null,
    haltingTerrainLabel: null,
    terrainSlamTriggered: false,
    slamInjuryRollLog: null,
    slamOutcomeLabel: null,
    slamMarkerDeltas: {},
    slamAddFlags: [],
    fallDropInches: 0,
    fallRollLogEntries: [],
    fallMarkerDeltas: {},
    fallAddFlags: [],
    notes: [],
    ...overrides,
  });

  if (!isBaseEligibleForMaxDiameterMm(enemyProfile, 40)) {
    return baseEmpty({
      ok: false,
      reason: `Othismos requires a contacted enemy on a ≤40mm base ([${enemyProfile.code}] is larger).`,
    });
  }
  if (!canUnitBeForcedMoved(enemyProfile, ruleset.catalog)) {
    return baseEmpty({
      immune: true,
      notes: [`Othismos: [${enemyProfile.code}] is immune to forced moves`],
    });
  }
  if (enemyState.flags.includes("down")) {
    return baseEmpty({
      ok: false,
      reason: `Othismos cannot move [${enemyProfile.code}] while Down (Rulebook p. 23).`,
    });
  }

  const dx = enemyState.x - bullState.x;
  const dy = enemyState.y - bullState.y;
  const sep = Math.hypot(dx, dy);
  if (sep <= 1e-4 || maxMoveInches <= 1e-4) {
    return baseEmpty({
      ok: false,
      reason: "Invalid Othismos push vector or 0\" Movement.",
    });
  }
  const ux = dx / sep;
  const uy = dy / sep;

  const enemyEffH = getEffectiveSilhouetteHeight(
    enemyProfile,
    enemyState,
    ruleset.statusFlags
  );
  const bullEffH = getEffectiveSilhouetteHeight(
    bullProfile,
    bullState,
    ruleset.statusFlags
  );

  // 1. Sweep pushed enemy straight forward up to Brazen Bull's Movement Characteristic
  const enemyRawDest = {
    x: enemyState.x + ux * maxMoveInches,
    y: enemyState.y + uy * maxMoveInches,
    z: enemyState.z,
  };
  const enemySweep = resolveSafeStraightLineDisplacement({
    start: { x: enemyState.x, y: enemyState.y, z: enemyState.z },
    rawDest: enemyRawDest,
    rot: enemyState.rot,
    base: enemyProfile.base,
    effHeight: enemyEffH,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers: blockersExcludingBoth,
    board: state.board,
    allowUpwardClimb: false,
    allowDownwardDrop: true,
    stopTerrainMinHeightInches: 0.5,
  });

  // 2. Sweep Brazen Bull straight forward with the pushed enemy cleared out of its blockers
  //    (`allowDownwardDrop: false` so pushing an enemy off a ledge keeps the Bull on the rim).
  const bullRawDest = {
    x: bullState.x + ux * maxMoveInches,
    y: bullState.y + uy * maxMoveInches,
    z: bullState.z,
  };
  const bullSweep = resolveSafeStraightLineDisplacement({
    start: { x: bullState.x, y: bullState.y, z: bullState.z },
    rawDest: bullRawDest,
    rot: bullState.rot,
    base: bullProfile.base,
    effHeight: bullEffH,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers: blockersExcludingBoth,
    board: state.board,
    allowUpwardClimb: false,
    allowDownwardDrop: false,
    stopTerrainMinHeightInches: 0.5,
  });

  // Special ledge push: if enemy dropped off a ledge (`enemySweep.z < bullState.z - 1.0`),
  // allow enemy to drop at its swept landing while Bull halts safely at `bullSweep`.
  const enemyDroppedOffLedge =
    enemySweep.z < bullState.z - 1.0 - 1e-4 &&
    enemySweep.maxSingleDropInches >= 1.0;

  let finalEnemy = enemySweep;
  let finalBull = bullSweep;
  let haltedBy: OthismosPushResult["haltedBy"] = null;
  let haltingTerrainLabel: string | null = null;
  let enemyActuallySlammedTerrain = false;

  if (enemyDroppedOffLedge) {
    // Bull travels at most up to its safe ledge stop (or enemySweep distance if shorter)
    if (bullSweep.movedInches > enemySweep.movedInches + 1e-3) {
      finalBull = resolveSafeStraightLineDisplacement({
        start: { x: bullState.x, y: bullState.y, z: bullState.z },
        rawDest: {
          x: bullState.x + ux * enemySweep.movedInches,
          y: bullState.y + uy * enemySweep.movedInches,
          z: bullState.z,
        },
        rot: bullState.rot,
        base: bullProfile.base,
        effHeight: bullEffH,
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: blockersExcludingBoth,
        board: state.board,
        allowUpwardClimb: false,
        allowDownwardDrop: false,
        stopTerrainMinHeightInches: 0.5,
      });
    }
    if (enemySweep.haltedBy === "terrain") {
      haltedBy = "terrain";
      haltingTerrainLabel = enemySweep.haltingTerrainLabel ?? "Terrain";
      enemyActuallySlammedTerrain = true;
    } else if (enemySweep.haltedBy === "unit") {
      haltedBy = "unit";
    }
  } else {
    // Standard 60mm Tandem-Sweep Clamp: `min(enemySweep, bullSweepWithEnemyCleared)`
    const clampedDist = Math.min(enemySweep.movedInches, bullSweep.movedInches);
    const bullClampedShorter =
      bullSweep.movedInches + 1e-3 < enemySweep.movedInches;

    if (bullClampedShorter) {
      // Wider 60mm Brazen Bull stopped before enemy reached any terrain/blocker
      finalEnemy = resolveSafeStraightLineDisplacement({
        start: { x: enemyState.x, y: enemyState.y, z: enemyState.z },
        rawDest: {
          x: enemyState.x + ux * clampedDist,
          y: enemyState.y + uy * clampedDist,
          z: enemyState.z,
        },
        rot: enemyState.rot,
        base: enemyProfile.base,
        effHeight: enemyEffH,
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: blockersExcludingBoth,
        board: state.board,
        allowUpwardClimb: false,
        allowDownwardDrop: true,
        stopTerrainMinHeightInches: 0.5,
      });
      haltedBy = "bull_blocked";
      haltingTerrainLabel = bullSweep.haltingTerrainLabel ?? null;
      enemyActuallySlammedTerrain = false;
    } else {
      if (bullSweep.movedInches > clampedDist + 1e-3) {
        finalBull = resolveSafeStraightLineDisplacement({
          start: { x: bullState.x, y: bullState.y, z: bullState.z },
          rawDest: {
            x: bullState.x + ux * clampedDist,
            y: bullState.y + uy * clampedDist,
            z: bullState.z,
          },
          rot: bullState.rot,
          base: bullProfile.base,
          effHeight: bullEffH,
          terrain: state.terrain,
          movementRules: ruleset.movement,
          blockers: blockersExcludingBoth,
          board: state.board,
          allowUpwardClimb: false,
          allowDownwardDrop: false,
          stopTerrainMinHeightInches: 0.5,
        });
      }
      if (enemySweep.haltedBy === "terrain") {
        haltedBy = "terrain";
        haltingTerrainLabel = enemySweep.haltingTerrainLabel ?? "Terrain";
        enemyActuallySlammedTerrain = true;
      } else if (enemySweep.haltedBy === "unit") {
        haltedBy = "unit";
      } else if (enemySweep.haltedBy === "board_edge") {
        haltedBy = "board_edge";
      }
    }
  }

  const notes: string[] = [
    `Othismos: pushed [${enemyProfile.code}] ${finalEnemy.movedInches.toFixed(1)}"${
      enemyActuallySlammedTerrain
        ? ` into ${haltingTerrainLabel ?? "terrain >0.5\""} (Injury Roll!)`
        : haltedBy === "unit"
        ? " (stopped by another model)"
        : haltedBy === "bull_blocked"
        ? " (Brazen Bull halted by obstacle)"
        : ""
    }`,
  ];

  // 3. Terrain-Slam Injury Roll ONLY when pushed enemy itself halted against >0.5" terrain
  let slamInjuryRollLog: RollLogEntry | null = null;
  let slamOutcomeLabel: string | null = null;
  const slamMarkerDeltas: Record<string, number> = {};
  const slamAddFlags: string[] = [];

  if (enemyActuallySlammedTerrain) {
    const enemyFactionId = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      enemyProfile
    );
    const enemyKws = resolveEffectiveUnitKeywords(
      state,
      ruleset.catalog,
      enemyFactionId,
      enemyProfile
    );
    const armourSplit = resolveDefenderArmourSplit(
      state,
      ruleset,
      enemyProfile
    );
    const isGolem = enemyKws.has("GOLEM");
    const hasUnspentTough =
      enemyKws.has("TOUGH") &&
      !isGolem &&
      !enemyState.flags.includes("tough_spent");
    const enemyEquipIds = new Set(
      (enemyProfile.loadout?.equipment ?? []).map((e) => e.id.toLowerCase())
    );
    const enemyEquipNames = new Set(
      (enemyProfile.loadout?.equipment ?? []).map((e) => e.name.toLowerCase().trim())
    );
    const standfast = unitHasStandfastArmour({
      ids: enemyEquipIds,
      names: enemyEquipNames,
    });
    const bloodImmune =
      unitHasEireBerserker(enemyProfile, ruleset.catalog) ||
      unitHasPilgrimBloodMarkerImmunity(enemyProfile, ruleset.catalog);

    const inj = resolveTargetInjury({
      rulesetDice: ruleset.dice,
      targetCurrentBlood: enemyState.markers.blood ?? 0,
      targetCurrentBlessing: enemyState.markers.blessing ?? 0,
      targetIsAlreadyDown: enemyState.flags.includes("down"),
      targetIsActiveInActivation: state.activeActivation?.unitId === enemyProfile.id,
      useBloodbath: false,
      extraBloodDiceSpent: 0,
      targetBlessingSpent: 0,
      baseInjuryDiceMod: 0,
      netFlatMod: armourSplit.totalArmourBeforeIgnore,
      targetIsGolem: isGolem,
      targetHasUnspentTough: hasUnspentTough,
      targetHasStandfast: standfast,
      manualInjuryDice: manualSlamInjuryDice,
      rng,
    });

    slamOutcomeLabel = inj.outcomeLabel;
    if (inj.allDice.length > 0) {
      slamInjuryRollLog = {
        id: `roll_othismos_${Date.now().toString(36)}_${Math.random()
          .toString(36)
          .slice(2, 6)}`,
        timestamp: Date.now(),
        turn: state.turn,
        mode: "injury",
        actorLabel: `[${bullProfile.code}] Othismos slam → [${enemyProfile.code}]`,
        diceMod: 0,
        armourMod: armourSplit.totalArmourBeforeIgnore,
        flatMod: 0,
        allDice: inj.allDice,
        keptSum: inj.keptSum,
        total: inj.total,
        outcome:
          inj.finalOutcome === "OUT_OF_ACTION"
            ? "OUT_OF_ACTION"
            : inj.finalOutcome === "DOWN" || inj.finalOutcome === "TAKEN_DOWN"
            ? "DOWN"
            : inj.finalOutcome === "MINOR_HIT"
            ? "MINOR_HIT"
            : "NO_EFFECT",
        outcomeLabel: inj.outcomeLabel,
      };
    }

    let bloodToAdd = bloodImmune ? 0 : inj.finalBloodPlacedOnTarget;
    if (
      bloodToAdd > 0 &&
      unitHasActiveSacrificialLamb(enemyProfile, enemyState, ruleset.catalog)
    ) {
      bloodToAdd = Math.max(0, bloodToAdd - 1);
      slamAddFlags.push("sacrificial_lamb_spent");
      notes.push(
        `Sacrificial Lamb (Warded by Blood): [${enemyProfile.code}] ignored first Blood Marker`
      );
    }
    if (bloodToAdd > 0) {
      slamMarkerDeltas.blood = bloodToAdd;
    }
    if (inj.spendsToughFlag) slamAddFlags.push("tough_spent");
    if (inj.finalOutcome === "OUT_OF_ACTION") {
      slamAddFlags.push("ooa");
    } else if (
      inj.finalOutcome === "DOWN" ||
      inj.finalOutcome === "TAKEN_DOWN"
    ) {
      slamAddFlags.push("down");
    }
    notes.push(`Othismos slam Injury: ${inj.outcomeLabel} (${inj.total})`);
  }

  // 4. Ledge-Drop Falling Injury Roll (`>= 3.0"`)
  const fallDropInches = roundCoord(
    Math.max(
      0,
      enemyState.z - finalEnemy.z,
      finalEnemy.maxSingleDropInches,
      finalEnemy.totalDropFromPeakInches
    )
  );
  const fallMarkerDeltas: Record<string, number> = {};
  const fallAddFlags: string[] = [];
  const fallRollLogEntries: RollLogEntry[] = [];
  let fallSummary: CombatLogTargetSummary["forcedPullFall"];

  if (
    fallDropInches >= ruleset.movement.fallMinDropInches - 1e-6 &&
    !slamAddFlags.includes("ooa")
  ) {
    const fallRes = executeV1FallingInjury(
      state,
      ruleset,
      enemyProfile.id,
      {
        dropInches: fallDropInches,
        fallLandingPos: { x: finalEnemy.x, y: finalEnemy.y },
        fallLandingZ: finalEnemy.z,
      },
      {
        manualInjuryDice: manualFallInjuryDice,
        rng,
      }
    );
    if (fallRes) {
      for (const [mk, mv] of Object.entries(fallRes.markerDeltas)) {
        fallMarkerDeltas[mk] = (fallMarkerDeltas[mk] ?? 0) + mv;
      }
      for (const f of fallRes.addFlags) {
        if (f && !fallAddFlags.includes(f)) fallAddFlags.push(f);
      }
      fallRollLogEntries.push(...fallRes.rollLogEntries);
      notes.push(...fallRes.notes);
      fallSummary = {
        dropInches: fallDropInches,
        fallInjuryDice:
          fallRes.injuryResult && fallRes.injuryResult.allDice.length > 0
            ? fallRes.injuryResult.allDice
            : undefined,
        fallInjuryTotal:
          fallRes.injuryResult && fallRes.injuryResult.allDice.length > 0
            ? fallRes.injuryResult.total
            : undefined,
        fallOutcomeLabel:
          fallRes.injuryResult?.outcomeLabel ?? "No Fall Injury Roll",
        immuneToFallInjury: fallRes.skippedRoll,
      };
    }
  }

  return {
    ok: true,
    movedInches: finalEnemy.movedInches,
    bullTo: { x: finalBull.x, y: finalBull.y, z: finalBull.z },
    enemyTo: { x: finalEnemy.x, y: finalEnemy.y, z: finalEnemy.z },
    haltedBy,
    haltingTerrainLabel,
    terrainSlamTriggered: enemyActuallySlammedTerrain,
    slamInjuryRollLog,
    slamOutcomeLabel,
    slamMarkerDeltas,
    slamAddFlags,
    fallDropInches,
    fallSummary,
    fallRollLogEntries,
    fallMarkerDeltas,
    fallAddFlags,
    notes,
  };
}
