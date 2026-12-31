import { isBaseEligibleForMaxDiameterMm } from "../../../engine/combat";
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
import { canUnitBeForcedMoved } from "./keywordsAndArmour";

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
