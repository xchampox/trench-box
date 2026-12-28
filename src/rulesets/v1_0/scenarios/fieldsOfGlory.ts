import {
  areBaseAndPolygonOverlapping2D,
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  distanceToPolygonEdges,
  isBaseInAreaTerrain,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInPolygon,
  sampleBasePerimeter,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  MatchState,
  RulesetConstants,
  TerrainPiece,
} from "../../../engine/types";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import { listTrenchRaiderEligibleSections } from "../mapGen";
import {
  appendEnvyPettyNobleIfEligible,
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  checkEnvyPettyNoble,
  claimGloriousDeedOnce,
  findProfileInState,
  getScenarioCustomData,
  isProfileEliteInMatch,
  isUnitOnDifficultOrDangerousTerrain,
  recordSpecialInfiltratorUnit,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
} from "./infiltratorDeployment";
import type { RegisteredScenarioDescriptor } from "./types";

/* ============================================================================
 * Scenario IX: Fields of Glory (v1.1 Rulebook p. 93)
 * ========================================================================== */

export const FIELDS_OF_GLORY_BASE_DEEDS: readonly GloriousDeedDef[] = [
  {
    id: "gd_deathfromabove",
    name: "Death From Above",
    vp: 1,
    summary:
      "A friendly model takes an enemy model Out of Action with a Melee Attack with the Diving Charge modifier (+1 VP).",
  },
  {
    id: "gd_elitehunter",
    name: "Elite Hunter",
    vp: 2,
    summary:
      "A single friendly model takes 2 enemy ELITE models Out of Action across the game (+1 VP + 1 bonus = 2 VP).",
  },
  {
    id: "gd_noescape",
    name: "No Escape",
    vp: 1,
    summary:
      "A friendly model completes a successful Charge against an enemy model it lacked Line of Sight to at the start of its Activation (+1 VP).",
  },
  {
    id: "gd_personalrevenge",
    name: "Personal Revenge",
    vp: 2,
    summary:
      "A friendly model uses a Bloodbath Roll to take an enemy model Out of Action that had previously taken a friendly model Out of Action earlier in the game (+1 VP + 1 bonus = 2 VP).",
  },
  {
    id: "gd_reaper",
    name: "Reaper",
    vp: 1,
    summary:
      "A single friendly model takes 3 enemy models Out of Action across the game (+1 VP).",
  },
  {
    id: "gd_riskitall",
    name: "Risk It All",
    vp: 2,
    summary:
      "A friendly model passes 2 Risky Success Rolls (≥7) in the same Activation (+1 VP + 1 bonus = 2 VP).",
  },
  {
    id: "gd_therealkiller",
    name: "The Real Killer",
    vp: 1,
    summary:
      "A friendly model takes an enemy model standing on DIFFICULT or DANGEROUS terrain Out of Action (+1 VP).",
  },
  {
    id: "gd_trenchraider",
    name: "Trench Raider",
    vp: 3,
    summary:
      'Capture a ≥6" trench section wholly within 8" of the enemy DZ (≥1 friendly model in the trench, 0 enemy models within 1") (+1 VP + 2 bonus = 3 VP).',
  },
];

export function resolveFieldsOfGloryDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  return appendEnvyPettyNobleIfEligible(
    FIELDS_OF_GLORY_BASE_DEEDS,
    state,
    ruleset
  );
}

function getDzDepthInches(state: MatchState): number {
  const southDz = state.deploymentZones.find((d) => d.side === "south");
  if (!southDz || southDz.points.length < 3) return 6;
  const minY = Math.min(...southDz.points.map((p) => p.y));
  const maxY = Math.max(...southDz.points.map((p) => p.y));
  return Math.max(4, Number((maxY - minY).toFixed(2)));
}

function isUnitInTrenchPieces(
  profile: { base: MatchState["rosters"]["south"]["profiles"][number]["base"] },
  u: { x: number; y: number; z: number; rot: number },
  pieces: readonly TerrainPiece[]
): boolean {
  const fp = { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base };
  for (const piece of pieces) {
    if (piece.points.length < 3) continue;
    if (Math.abs(u.z - piece.floorZ) > 0.6) continue;
    if (
      pointInPolygon(fp.center, piece.points) ||
      isBaseInAreaTerrain(fp, piece.points, 0.5)
    ) {
      return true;
    }
  }
  return false;
}

function isUnitWithin1InchOfTrenchPieces(
  profile: { base: MatchState["rosters"]["south"]["profiles"][number]["base"] },
  u: { x: number; y: number; z: number; rot: number },
  pieces: readonly TerrainPiece[]
): boolean {
  const fp = { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base };
  for (const piece of pieces) {
    if (piece.points.length < 3) continue;
    if (
      pointInPolygon(fp.center, piece.points) ||
      areBaseAndPolygonOverlapping2D(fp, piece.points, 0)
    ) {
      return true;
    }
    const perim = sampleBasePerimeter(fp.center, fp.rot, fp.base, 24);
    for (const pt of perim) {
      if (distanceToPolygonEdges(pt, piece.points) <= 1.0 + 1e-4) {
        return true;
      }
    }
  }
  return false;
}

function evaluateTrenchRaiderDeed(
  draft: MatchState,
  ruleset: RulesetConstants,
  activeDeeds: readonly GloriousDeedDef[]
): void {
  const sc = draft.scenarioState;
  if (!sc || sc.claimedDeeds.gd_trenchraider) return;

  const dzDepth = getDzDepthInches(draft);
  const eligibleSections = listTrenchRaiderEligibleSections(
    draft.terrain,
    dzDepth,
    draft.board.height
  );
  if (eligibleSections.length === 0) return;

  const pieceById = new Map(draft.terrain.map((t) => [t.id, t]));

  for (const side of ["south", "north"] as const) {
    const oppSide = oppositeSide(side);
    // South captures sections wholly within 8" of North DZ (`north_band`);
    // North captures sections wholly within 8" of South DZ (`south_band`).
    const targetBand = side === "south" ? "north_band" : "south_band";
    const sideSections = eligibleSections.filter(
      (s) => s.band === targetBand && s.lengthInches >= 6.0 - 1e-2
    );
    for (const sec of sideSections) {
      const secPieces = sec.pieceIds
        .map((id) => pieceById.get(id))
        .filter((p): p is TerrainPiece => Boolean(p));
      if (secPieces.length === 0) continue;

      let occupyingFriendly: { id: string; label: string } | null = null;
      for (const fp of draft.rosters[side].profiles) {
        const fu = draft.units[fp.id];
        if (!fu || isUnitNonBlocking(fu, ruleset.statusFlags)) continue;
        if (isUnitInTrenchPieces(fp, fu, secPieces)) {
          occupyingFriendly = { id: fp.id, label: `[${fp.code}] ${fp.name}` };
          break;
        }
      }
      if (!occupyingFriendly) continue;

      const enemyWithin1 = draft.rosters[oppSide].profiles.some((ep) => {
        const eu = draft.units[ep.id];
        if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) return false;
        return isUnitWithin1InchOfTrenchPieces(ep, eu, secPieces);
      });
      if (enemyWithin1) continue;

      claimGloriousDeedOnce(
        draft,
        ruleset,
        activeDeeds,
        "gd_trenchraider",
        side,
        occupyingFriendly
      );
      return;
    }
  }
}

function recordRiskyPassForUnit(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): void {
  const sc = draft.scenarioState;
  if (!sc || sc.claimedDeeds.gd_riskitall) return;
  const prof = findProfileInState(draft, unitId);
  if (!prof) return;
  const cd = getScenarioCustomData(draft);
  const prev = cd.activationRiskyPasses;
  const count = prev && prev.unitId === unitId ? prev.count + 1 : 1;
  cd.activationRiskyPasses = { unitId, count };
  if (count >= 2) {
    const activeDeeds = resolveFieldsOfGloryDeeds(draft, ruleset);
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_riskitall",
      prof.side,
      { id: prof.id, label: `[${prof.code}] ${prof.name}` }
    );
  }
}

function buildFieldsOfGloryLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
    },

    onActivationStarted: ({ draft, ruleset, unitId }) => {
      const sc = draft.scenarioState;
      if (!sc) return;
      const prof = findProfileInState(draft, unitId);
      const u = draft.units[unitId];
      if (!prof || !u) return;

      const cd = getScenarioCustomData(draft);
      cd.activationRiskyPasses = { unitId, count: 0 };
      cd.countedRiskyCombatLogIds = [];

      // Snapshot 2.5D LoS visibility at Activation start for `No Escape`
      const oppSide = oppositeSide(prof.side);
      const visibleIds: string[] = [];
      const occluders = collectMatchStateUnitLoSOccluders(
        draft,
        ruleset.statusFlags,
        [unitId]
      );
      for (const ep of draft.rosters[oppSide].profiles) {
        const eu = draft.units[ep.id];
        if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
        const los = computeLoS25D({
          observerProfile: prof,
          observerState: u,
          targetProfile: ep,
          targetState: eu,
          terrain: draft.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: occluders.filter((o) => o.id !== ep.id),
        });
        if (los.status !== "BLOCKED") {
          visibleIds.push(ep.id);
        }
      }
      if (!cd.activationStartVisibleEnemyIds) {
        cd.activationStartVisibleEnemyIds = {};
      }
      cd.activationStartVisibleEnemyIds[unitId] = visibleIds;
    },

    onRiskyRollPassed: ({ draft, ruleset, unitId }) => {
      recordRiskyPassForUnit(draft, ruleset, unitId);
    },

    onUnitMoveCommitted: ({ draft, ruleset, unitId, mode }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      const sc = draft.scenarioState;
      if (!sc) return;

      const activeDeeds = resolveFieldsOfGloryDeeds(draft, ruleset);
      const act = draft.activeActivation;
      const isChargeMove =
        mode === "charge" ||
        (act?.unitId === unitId && act.movementSlot === "charge");

      if (
        isChargeMove &&
        act?.chargeSucceeded !== false &&
        !sc.claimedDeeds.gd_noescape
      ) {
        const chargerProf = findProfileInState(draft, unitId);
        const chargerState = draft.units[unitId];
        if (chargerProf && chargerState && !isUnitNonBlocking(chargerState, ruleset.statusFlags)) {
          const cd = getScenarioCustomData(draft);
          const visibleAtStart = new Set(
            cd.activationStartVisibleEnemyIds?.[unitId] ?? []
          );
          const meleeRange = ruleset.movement.meleeRangeInches;
          const oppSide = oppositeSide(chargerProf.side);
          const declaredTargets =
            act?.unitId === unitId && act.chargeTargetIds.length > 0
              ? act.chargeTargetIds
              : draft.rosters[oppSide].profiles.map((p) => p.id);

          for (const tid of declaredTargets) {
            if (visibleAtStart.has(tid)) continue;
            const ep = draft.rosters[oppSide].profiles.find((p) => p.id === tid);
            const eu = ep ? draft.units[ep.id] : undefined;
            if (!ep || !eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
            const gap2D = measureBaseEdgeGap2D(
              {
                center: { x: chargerState.x, y: chargerState.y },
                rot: chargerState.rot,
                base: chargerProf.base,
              },
              { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
            ).gap2D;
            const gap3D = measureBaseEdgeGap3D(gap2D, chargerState.z, eu.z);
            if (gap3D <= meleeRange + 1e-4) {
              claimGloriousDeedOnce(
                draft,
                ruleset,
                activeDeeds,
                "gd_noescape",
                chargerProf.side,
                {
                  id: chargerProf.id,
                  label: `[${chargerProf.code}] ${chargerProf.name}`,
                }
              );
              break;
            }
          }
        }
      }

      evaluateTrenchRaiderDeed(draft, ruleset, activeDeeds);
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
      const activeDeeds = resolveFieldsOfGloryDeeds(draft, ruleset);
      const cd = getScenarioCustomData(draft);

      // Risk It All: passed Risky combat attack roll (deduplicated across multi-step commits by log ID)
      if (
        combatLogEntry?.wasRiskyRoll &&
        (combatLogEntry.actionOutcome === "SUCCESS" ||
          combatLogEntry.actionOutcome === "CRITICAL")
      ) {
        const logId = combatLogEntry.id;
        const seen = cd.countedRiskyCombatLogIds ?? [];
        if (!logId || !seen.includes(logId)) {
          if (logId) {
            cd.countedRiskyCombatLogIds = [...seen, logId];
          }
          recordRiskyPassForUnit(draft, ruleset, attackerId);
        }
      }

      const effectiveIsMelee =
        typeof combatLogEntry?.isMeleeAttack === "boolean"
          ? combatLogEntry.isMeleeAttack
          : typeof isMeleeAttack === "boolean"
          ? isMeleeAttack
          : actionMode === "fight" || actionMode === "free_strike";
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

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              usedBloodbath: Boolean(t.usedBloodbath),
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
              usedBloodbath: false,
              directAttackOoA:
                d.addFlags.includes("ooa") &&
                !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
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

      const priorKillers = new Set(cd.unitIdsThatKilledOpponent ?? []);

      for (const tRec of targetRecords) {
        const targetProf = draft.rosters[oppSide].profiles.find(
          (p) => p.id === tRec.unitId
        );
        if (!targetProf) continue;

        if (!tRec.wasOoA && tRec.isNowOoA) {
          // Track cumulative kills across the game for Reaper (3 kills) & Elite Hunter (2 ELITE kills)
          if (!cd.gameKillsByUnit) cd.gameKillsByUnit = {};
          const kills = cd.gameKillsByUnit[attackerId] ?? [];
          if (!kills.includes(targetProf.id)) {
            kills.push(targetProf.id);
            cd.gameKillsByUnit[attackerId] = kills;
          }
          if (kills.length >= 3) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_reaper",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }

          if (isProfileEliteInMatch(draft, ruleset, targetProf)) {
            if (!cd.gameEliteKillsByUnit) cd.gameEliteKillsByUnit = {};
            const eliteKills = cd.gameEliteKillsByUnit[attackerId] ?? [];
            if (!eliteKills.includes(targetProf.id)) {
              eliteKills.push(targetProf.id);
              cd.gameEliteKillsByUnit[attackerId] = eliteKills;
            }
            if (eliteKills.length >= 2) {
              claimGloriousDeedOnce(
                draft,
                ruleset,
                activeDeeds,
                "gd_elitehunter",
                attackerSide,
                { id: attackerId, label: unitLabel }
              );
            }
          }

          // Death From Above
          if (effectiveIsMelee && usedDivingCharge && tRec.directAttackOoA) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_deathfromabove",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }

          // Personal Revenge: Bloodbath Roll takes OoA an enemy that killed a friendly earlier
          if (
            tRec.usedBloodbath &&
            tRec.directAttackOoA &&
            priorKillers.has(targetProf.id)
          ) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_personalrevenge",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }

          // The Real Killer: enemy was standing on DIFFICULT or DANGEROUS terrain
          const beforeTarget = before.units[targetProf.id];
          if (
            beforeTarget &&
            isUnitOnDifficultOrDangerousTerrain(
              before,
              ruleset,
              targetProf,
              beforeTarget
            )
          ) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_therealkiller",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }

          // Record attacker as having killed an opponent (for future Personal Revenge checks)
          priorKillers.add(attackerId);
        }
      }

      cd.unitIdsThatKilledOpponent = [...priorKillers];

      applyLawOfHellIfTriggered(
        draft,
        ruleset,
        attackerProf,
        effectiveIsAttack,
        targetRecords
      );
      evaluateTrenchRaiderDeed(draft, ruleset, activeDeeds);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },

    onUnitMarkersOrFlagsChanged: ({ draft, before, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      const activeDeeds = resolveFieldsOfGloryDeeds(draft, ruleset);
      evaluateTrenchRaiderDeed(draft, ruleset, activeDeeds);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },
  };
}

export function createFieldsOfGloryScenario(): RegisteredScenarioDescriptor {
  return {
    id: "fields_of_glory",
    name: "IX. Fields of Glory",
    shortTitle: "Fields of Glory",
    rulesSummaryLine:
      "4 Turns • Trench Lines • 0 Objectives • Special Infiltrators • 8 Weighted Deeds (up to +3 VP Trench Raider)",
    summary:
      "4 Turns • Trench Lines • 0 Objectives • Special Infiltrators • Pure Glorious Deeds scoring (8 Deeds: +1 VP base, +2 VP Elite Hunter/Personal Revenge/Risk It All, +3 VP Trench Raider).",
    maxTurns: 4,
    defaultArchetype: "trench_lines",
    allowedArchetypes: ["trench_lines"],
    mapLayout: "fields_of_glory",
    anchorObjectives: false,
    moraleEnabled: true,
    requiresPostDeploySecret: false,
    infiltratorMode: "special",
    infiltratorNormalBandInches: 6.0,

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
          specialObjectiveBufferInches: 0,
          useNormalFallback: input.useNormalFallback,
        }),
    }),

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveFieldsOfGloryDeeds(state, ruleset),

    evaluateObjectives: () => [],

    evaluateTurnEndScoring: () => ({
      southVp: 0,
      northVp: 0,
      controlledObjectiveIds: { south: [], north: [] },
      objectives: [],
    }),

    buildLifecycleHooks: () => buildFieldsOfGloryLifecycleHooks(),
  };
}

export const FIELDS_OF_GLORY_SCENARIO: RegisteredScenarioDescriptor =
  createFieldsOfGloryScenario();
