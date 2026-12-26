import {
  distance2D,
  getTerrainFloorAtPoint,
  isUnitNonBlocking,
  roundCoord,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
  type ScenarioEndOfGameBonusResult,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
} from "../../../engine/types";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import {
  appendEnvyPettyNobleIfEligible,
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  checkEnvyPettyNoble,
  claimGloriousDeedOnce,
  collectObjectiveGroups,
  evaluateStandardObjectives,
  findObjectiveContainingUnitPose,
  findProfileInState,
  getScenarioCustomData,
  isUnitPoseOnOrInObjective,
  recordSpecialInfiltratorUnit,
  revealSecretKey,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
} from "./infiltratorDeployment";
import type {
  HighGroundSecretSelection,
  RegisteredScenarioDescriptor,
} from "./types";

/* ============================================================================
 * Scenario XI: The High Ground (v1.1 Rulebook pp. 96–97)
 * ========================================================================== */

export const THE_HIGH_GROUND_BASE_DEEDS: readonly GloriousDeedDef[] = [
  {
    id: "gd_backtothemud",
    name: "Back to the Mud",
    vp: 1,
    summary:
      "A friendly model causes an enemy model standing on an Objective to Fall, and the Fall takes it Out of Action.",
  },
  {
    id: "gd_castleraider",
    name: "Castle Raider",
    vp: 1,
    summary:
      "A friendly model takes an enemy model on an Objective Out of Action with a Melee Attack carrying the Defended Obstacle modifier.",
  },
  {
    id: "gd_deathfromabove",
    name: "Death From Above",
    vp: 1,
    summary:
      "A friendly model takes an enemy model Out of Action with a Melee Attack with the Diving Charge modifier (in addition to the repeatable +1 VP kill tally).",
  },
  {
    id: "gd_downwithyou",
    name: "Down with You",
    vp: 1,
    summary:
      "A friendly model standing on an Objective takes an enemy model standing on a different, strictly taller Objective Out of Action with a Ranged Attack.",
  },
  {
    id: "gd_kingofthehill",
    name: "King of the Hill",
    vp: 1,
    summary:
      "A single friendly model has been on all 5 Objectives during the game.",
  },
];

export function resolveTheHighGroundDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  return appendEnvyPettyNobleIfEligible(
    THE_HIGH_GROUND_BASE_DEEDS,
    state,
    ruleset
  );
}

export function getHighGroundSecretForSide(
  state: MatchState,
  side: Side
): HighGroundSecretSelection | null {
  const raw = state.scenarioState?.postDeploySecret?.selections[side];
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<HighGroundSecretSelection>;
  if (
    typeof obj.priorityObjectiveId === "string" &&
    obj.priorityObjectiveId.trim()
  ) {
    return { priorityObjectiveId: obj.priorityObjectiveId.trim() };
  }
  return null;
}

/**
 * Deterministic Sparring Bot picker for Scenario XI (`Top Priority Objective`):
 * Picks the best-positioned Objective balancing closeness to own deployed units & elevation.
 */
export function chooseBotHighGroundSecret(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): HighGroundSecretSelection {
  const groups = collectObjectiveGroups(state);
  if (groups.length === 0) {
    return { priorityObjectiveId: "obj_3" };
  }
  const ownUnits = state.rosters[side].profiles
    .map((p) => state.units[p.id])
    .filter((u): u is NonNullable<typeof u> =>
      Boolean(u && !isUnitNonBlocking(u, ruleset.statusFlags))
    );

  let bestId = groups[0].objectiveId;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const g of groups) {
    const avgDist =
      ownUnits.length > 0
        ? ownUnits.reduce(
            (sum, u) => sum + distance2D({ x: u.x, y: u.y }, g.center),
            0
          ) / ownUnits.length
        : side === "south"
        ? g.center.y
        : state.board.height - g.center.y;
    const score = g.maxTopZ * 1.4 - avgDist * 0.45;
    if (
      score > bestScore + 1e-4 ||
      (Math.abs(score - bestScore) <= 1e-4 && g.objectiveId < bestId)
    ) {
      bestScore = score;
      bestId = g.objectiveId;
    }
  }
  return { priorityObjectiveId: bestId };
}

function recordObjectiveVisitForUnitPose(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  samplePos?: { x: number; y: number; z: number; rot: number }
): void {
  const sc = draft.scenarioState;
  if (!sc) return;
  const prof = findProfileInState(draft, unitId);
  const liveU = draft.units[unitId];
  const pose = samplePos ?? liveU;
  if (!prof || !pose) return;
  if (liveU && isUnitNonBlocking(liveU, ruleset.statusFlags)) return;

  const groups = collectObjectiveGroups(draft);
  if (groups.length === 0) return;

  const fp = {
    center: { x: pose.x, y: pose.y },
    rot: pose.rot,
    base: prof.base,
  };

  const cd = getScenarioCustomData(draft);
  if (!cd.visitedObjectivesByUnit) cd.visitedObjectivesByUnit = {};
  const visited = new Set(cd.visitedObjectivesByUnit[unitId] ?? []);
  let changed = false;

  for (const g of groups) {
    if (visited.has(g.objectiveId)) continue;
    if (isUnitPoseOnOrInObjective(fp, pose.z, g)) {
      visited.add(g.objectiveId);
      changed = true;
    }
  }

  if (changed) {
    cd.visitedObjectivesByUnit[unitId] = [...visited];
    if (
      !sc.claimedDeeds.gd_kingofthehill &&
      groups.length >= 5 &&
      groups.every((g) => visited.has(g.objectiveId))
    ) {
      const activeDeeds = resolveTheHighGroundDeeds(draft, ruleset);
      claimGloriousDeedOnce(
        draft,
        ruleset,
        activeDeeds,
        "gd_kingofthehill",
        prof.side,
        { id: prof.id, label: `[${prof.code}] ${prof.name}` }
      );
    }
  }
}

/**
 * Guard #4 (`King of the Hill`): samples traversed move/dash/charge/retreat path
 * waypoints + intermediate segment points so crossing over an Objective registers
 * the visit immediately without requiring the unit to end its turn there.
 */
function recordObjectiveVisitsAlongPath(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  pathPoints: readonly Point2D[]
): void {
  const u = draft.units[unitId];
  if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) return;
  const impassableTag = ruleset.movement.impassableTag || "impassable";

  for (let i = 0; i < pathPoints.length; i++) {
    const a = pathPoints[i];
    const zA = roundCoord(getTerrainFloorAtPoint(a, draft.terrain, impassableTag));
    recordObjectiveVisitForUnitPose(draft, ruleset, unitId, {
      x: a.x,
      y: a.y,
      z: zA,
      rot: u.rot,
    });
    if (i + 1 < pathPoints.length) {
      const b = pathPoints[i + 1];
      const segLen = distance2D(a, b);
      const steps = Math.max(1, Math.min(16, Math.ceil(segLen / 1.25)));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const pt = {
          x: roundCoord(a.x + (b.x - a.x) * t),
          y: roundCoord(a.y + (b.y - a.y) * t),
        };
        const zPt = roundCoord(
          getTerrainFloorAtPoint(pt, draft.terrain, impassableTag)
        );
        recordObjectiveVisitForUnitPose(draft, ruleset, unitId, {
          x: pt.x,
          y: pt.y,
          z: zPt,
          rot: u.rot,
        });
      }
    }
  }
  recordObjectiveVisitForUnitPose(draft, ruleset, unitId, u);
}

function evaluateHighGroundEndOfGameBonus(
  draft: MatchState,
  ruleset: RulesetConstants
): ScenarioEndOfGameBonusResult {
  revealSecretKey(draft, "south:priority");
  revealSecretKey(draft, "north:priority");

  const southPick = getHighGroundSecretForSide(draft, "south")?.priorityObjectiveId ?? null;
  const northPick = getHighGroundSecretForSide(draft, "north")?.priorityObjectiveId ?? null;
  const objectives = evaluateStandardObjectives(draft, ruleset, {
    vpPerControlled: 2,
    useHighestZOverride: true,
  });
  const byId = new Map(objectives.map((o) => [o.objectiveId, o]));

  let southBonus = 0;
  let northBonus = 0;
  const summaryLines: string[] = [];

  for (const side of ["south", "north"] as const) {
    const ownPick = side === "south" ? southPick : northPick;
    const oppPick = side === "south" ? northPick : southPick;
    let sideBonus = 0;
    const notes: string[] = [];

    if (ownPick && byId.get(ownPick)?.controlledBy === side) {
      sideBonus += 3;
      notes.push(`+3 VP own Priority (${byId.get(ownPick)?.label ?? ownPick})`);
    }
    if (oppPick && byId.get(oppPick)?.controlledBy === side) {
      sideBonus += 3;
      notes.push(`+3 VP enemy Priority (${byId.get(oppPick)?.label ?? oppPick})`);
    }
    if (side === "south") southBonus += sideBonus;
    else northBonus += sideBonus;

    if (notes.length > 0) {
      summaryLines.push(`${draft.rosters[side].name}: ${notes.join(" + ")}`);
    }
  }

  const cd = getScenarioCustomData(draft);
  cd.endOfGameBonusVp = { south: southBonus, north: northBonus };
  cd.endOfGameSummaryLines = summaryLines;

  return { southBonus, northBonus, summaryLines };
}

function buildTheHighGroundLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, ruleset, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
      recordObjectiveVisitForUnitPose(draft, ruleset, unitId);
    },

    onActivationStarted: ({ draft, ruleset, unitId }) => {
      recordObjectiveVisitForUnitPose(draft, ruleset, unitId);
    },

    onActivationEnded: ({ draft, ruleset, unitId }) => {
      recordObjectiveVisitForUnitPose(draft, ruleset, unitId);
    },

    onUnitMoveCommitted: ({ draft, before, ruleset, unitId, pathPoints }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      const beforeU = before.units[unitId];
      const afterU = draft.units[unitId];
      const pts: Point2D[] =
        pathPoints && pathPoints.length > 0
          ? [...pathPoints]
          : [
              ...(beforeU ? [{ x: beforeU.x, y: beforeU.y }] : []),
              ...(afterU ? [{ x: afterU.x, y: afterU.y }] : []),
            ];
      recordObjectiveVisitsAlongPath(draft, ruleset, unitId, pts);
    },

    onCombatSubAttackCommitted: ({
      draft,
      before,
      ruleset,
      attackerId,
      actionMode,
      isMeleeAttack,
      isTrueAttack,
      unitDeltas,
      combatLogEntry,
    }) => {
      const sc = draft.scenarioState;
      if (!sc) return;

      const attackerProf = findProfileInState(draft, attackerId);
      if (!attackerProf) return;
      const attackerSide = attackerProf.side;
      const oppSide = oppositeSide(attackerSide);
      const unitLabel = `[${attackerProf.code}] ${attackerProf.name}`;
      const activeDeeds = resolveTheHighGroundDeeds(draft, ruleset);
      const cd = getScenarioCustomData(draft);

      const effectiveIsMelee =
        typeof combatLogEntry?.isMeleeAttack === "boolean"
          ? combatLogEntry.isMeleeAttack
          : typeof isMeleeAttack === "boolean"
          ? isMeleeAttack
          : actionMode === "fight" || actionMode === "free_strike";
      const effectiveIsRanged =
        typeof combatLogEntry?.isRangedAttack === "boolean"
          ? combatLogEntry.isRangedAttack
          : actionMode === "shoot";
      const effectiveIsAttack =
        typeof isTrueAttack === "boolean"
          ? isTrueAttack
          : actionMode === "shoot" ||
            actionMode === "fight" ||
            actionMode === "free_strike" ||
            (actionMode === "spell" &&
              combatLogEntry?.actionOutcome !== "NO_ROLL");

      const usedDivingCharge = Boolean(
        combatLogEntry?.usedDivingCharge ||
          (effectiveIsMelee &&
            before.activeActivation?.unitId === attackerId &&
            before.activeActivation.divingChargeBonusPending)
      );
      const usedDefendedObstacle = Boolean(
        combatLogEntry?.usedDefendedObstacle
      );

      const beforeAttacker = before.units[attackerId] ?? draft.units[attackerId];
      const attackerBeforeObj = beforeAttacker
        ? findObjectiveContainingUnitPose(before, attackerProf, beforeAttacker)
        : null;

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
              fallCausedOoA: Boolean(
                t.fallCausedOoA ||
                  t.ledgeCheck?.fallOutcomeLabel === "Out of Action" ||
                  t.forcedPullFall?.fallOutcomeLabel === "Out of Action"
              ),
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
              directAttackOoA:
                d.addFlags.includes("ooa") &&
                !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
              fallCausedOoA: Boolean(
                d.addFlags.includes("ooa") &&
                  (d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly
              ),
            }))
      ).map((rec) => {
        const bt = before.units[rec.unitId];
        const at = draft.units[rec.unitId];
        return {
          ...rec,
          wasOoA: bt ? isUnitNonBlocking(bt, ruleset.statusFlags) : false,
          isNowOoA: at ? isUnitNonBlocking(at, ruleset.statusFlags) : true,
        };
      });

      for (const tRec of targetRecords) {
        const targetProf = draft.rosters[oppSide].profiles.find(
          (p) => p.id === tRec.unitId
        );
        if (!targetProf) continue;

        const beforeTarget = before.units[targetProf.id];
        const targetBeforeObj = beforeTarget
          ? findObjectiveContainingUnitPose(before, targetProf, beforeTarget)
          : null;

        // 1. Repeatable +1 VP Diving Charge kill tally + Death From Above Deed
        if (
          effectiveIsMelee &&
          usedDivingCharge &&
          !tRec.wasOoA &&
          tRec.directAttackOoA
        ) {
          draft.vp[attackerSide] += 1;
          if (!cd.divingChargeVp) cd.divingChargeVp = { south: 0, north: 0 };
          cd.divingChargeVp[attackerSide] += 1;

          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_deathfromabove",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 2. Back to the Mud: enemy on an Objective Falls and the Fall takes it OoA
        if (
          !tRec.wasOoA &&
          tRec.isNowOoA &&
          tRec.fallCausedOoA &&
          targetBeforeObj
        ) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_backtothemud",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 3. Castle Raider: Melee kill vs enemy on an Objective with active Defended Obstacle modifier
        if (
          effectiveIsMelee &&
          usedDefendedObstacle &&
          !tRec.wasOoA &&
          tRec.directAttackOoA &&
          targetBeforeObj
        ) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_castleraider",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 4. Down with You: Ranged kill by friendly on an Objective against enemy on a different, strictly taller Objective
        if (
          effectiveIsRanged &&
          !tRec.wasOoA &&
          tRec.directAttackOoA &&
          attackerBeforeObj &&
          targetBeforeObj &&
          targetBeforeObj.objectiveId !== attackerBeforeObj.objectiveId &&
          targetBeforeObj.maxTopZ > attackerBeforeObj.maxTopZ + 0.05
        ) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_downwithyou",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }
      }

      // Check King of the Hill if any unit moved/pushed onto an Objective
      recordObjectiveVisitForUnitPose(draft, ruleset, attackerId);
      for (const d of unitDeltas) {
        recordObjectiveVisitForUnitPose(draft, ruleset, d.unitId);
      }

      applyLawOfHellIfTriggered(
        draft,
        ruleset,
        attackerProf,
        effectiveIsAttack,
        targetRecords
      );
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },

    onUnitMarkersOrFlagsChanged: ({ draft, before, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      const activeDeeds = resolveTheHighGroundDeeds(draft, ruleset);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },
  };
}

export function createTheHighGroundScenario(): RegisteredScenarioDescriptor {
  return {
    id: "the_high_ground",
    name: "XI. The High Ground",
    shortTitle: "The High Ground",
    rulesSummaryLine:
      '5 Turns • 5 Elevated ≥5" Objectives (Highest-Z Control) • Special Infiltrators (>3" Obj) • Secret Priority Obj (+3/+3 VP) & Diving Charge +1 VP',
    summary:
      '5 Turns • 5 Elevated High Ground Objectives (highest-Z control override, +2 VP/turn) • Repeatable +1 VP Diving Charge kills • Special Infiltrators (>3" from Objectives) • Secret Top Priority Objective (+3/+3 VP) • 5 Deeds.',
    maxTurns: 5,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land", "decimated_ruins"],
    mapLayout: "the_high_ground",
    anchorObjectives: true,
    moraleEnabled: true,
    requiresPostDeploySecret: true,
    infiltratorMode: "special",
    infiltratorNormalBandInches: 6.0,
    specialObjectiveBufferInches: 3.0,
    noInfiltrateObjectiveRadiusInches: 3.0,

    ...buildSharedDescriptorMethods({
      moraleEnabled: true,
      getSpecialInfiltratorConstraints: buildSpecialInfiltratorConstraints,
      evaluateInfiltratorCandidate: (state, ruleset, profile, input) =>
        evaluateInfiltratorDeployment({
          state,
          ruleset,
          profile,
          x: input.x,
          y: input.y,
          z: input.z,
          rot: input.rot,
          infiltratorMode: "special",
          infiltratorBandInches: 6.0,
          specialObjectiveBufferInches: 3.0,
          useNormalFallback: input.useNormalFallback,
        }),
    }),

    validatePostDeploySelection: (state, _ruleset, _side, rawSelection) => {
      const groups = collectObjectiveGroups(state);
      const rawId =
        typeof rawSelection.priorityObjectiveId === "string"
          ? rawSelection.priorityObjectiveId.trim()
          : "";
      if (!rawId || !groups.some((g) => g.objectiveId === rawId)) {
        return {
          ok: false,
          reason: "Select 1 of the 5 High Ground Objectives as your Top Priority Objective.",
        };
      }
      return {
        ok: true,
        normalized: { priorityObjectiveId: rawId },
      };
    },

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveTheHighGroundDeeds(state, ruleset),

    evaluateObjectives: (state, ruleset) =>
      evaluateStandardObjectives(state, ruleset, {
        vpPerControlled: 2,
        useHighestZOverride: true,
      }),

    evaluateEndOfGameBonusVp: (draft, ruleset) =>
      evaluateHighGroundEndOfGameBonus(draft, ruleset),

    buildLifecycleHooks: () => buildTheHighGroundLifecycleHooks(),
  };
}

export const THE_HIGH_GROUND_SCENARIO: RegisteredScenarioDescriptor =
  createTheHighGroundScenario();
