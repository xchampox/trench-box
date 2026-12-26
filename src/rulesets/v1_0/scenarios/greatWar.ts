import { isUnitNonBlocking } from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  MatchState,
  RulesetConstants,
  UnitProfile,
} from "../../../engine/types";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import { resolveCatalogModel } from "../index";
import {
  computeUnitWeregildAndStats,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  findProfileInState,
  getScenarioCustomData,
  recordSpecialInfiltratorUnit,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
} from "./infiltratorDeployment";
import type { RegisteredScenarioDescriptor } from "./types";

/* ============================================================================
 * Scenario XII: Great War (v1.1 Rulebook p. 98)
 * ========================================================================== */

export interface GreatWarUnitBounty {
  ducats: number;
  glory: number;
  ducatsVp: number;
  gloryVp: number;
  vp: number;
}

/**
 * Computes a model's exact v1.1 Great War kill-cost VP bounty (Rulebook p. 98):
 * `Math.ceil(unitTotalDucats / 10) + unitTotalGlory * 3`, summing base/variant
 * model cost + equipped Battlekit/Glory Items (with faction armoury overrides)
 * + paid upgrades/skills/powers, cleanly reconciled with imported cost metadata.
 */
export function computeGreatWarUnitBounty(
  state: MatchState | null | undefined,
  ruleset: RulesetConstants,
  profile: UnitProfile
): GreatWarUnitBounty {
  const factionId = resolveUnitEffectiveFactionId(
    state ?? undefined,
    ruleset.catalog,
    profile
  );
  const catModel = resolveCatalogModel(ruleset.catalog, profile.modelId);
  const catalogMetrics = catModel
    ? computeUnitWeregildAndStats({
        state,
        ruleset,
        factionId,
        profile,
        recomputeFromCatalog: true,
      })
    : null;

  const explicitDucats =
    typeof profile.stats?.costDucats === "number" &&
    Number.isFinite(profile.stats.costDucats)
      ? Math.max(0, Math.round(profile.stats.costDucats))
      : typeof profile.ducats === "number" && Number.isFinite(profile.ducats)
      ? Math.max(0, Math.round(profile.ducats))
      : undefined;
  const explicitGlory =
    typeof profile.stats?.costGlory === "number" &&
    Number.isFinite(profile.stats.costGlory)
      ? Math.max(0, Math.round(profile.stats.costGlory))
      : typeof profile.glory === "number" && Number.isFinite(profile.glory)
      ? Math.max(0, Math.round(profile.glory))
      : undefined;

  let totalDucats: number;
  let totalGlory: number;

  if (catalogMetrics) {
    // Reconcile catalog computation with imported/explicit metadata:
    // - If profile has explicit exported costs, preserve higher campaign/custom totals while
    //   also capturing catalog equipment/upgrades added after import.
    totalDucats =
      explicitDucats !== undefined
        ? Math.max(catalogMetrics.costDucats, explicitDucats)
        : catalogMetrics.costDucats;
    totalGlory =
      explicitGlory !== undefined
        ? Math.max(catalogMetrics.costGlory, explicitGlory)
        : catalogMetrics.costGlory;
  } else {
    totalDucats = explicitDucats ?? 0;
    totalGlory = explicitGlory ?? 0;
  }

  const ducatsVp = totalDucats > 0 ? Math.ceil(totalDucats / 10) : 0;
  const gloryVp = totalGlory * 3;
  return {
    ducats: totalDucats,
    glory: totalGlory,
    ducatsVp,
    gloryVp,
    vp: ducatsVp + gloryVp,
  };
}

/**
 * Guard #3: Additively reconciles `Great War` enemy OoA kill-cost VPs into `draft.vp`
 * without ever double-counting or clobbering prior VPs. Tracks `awardedKillCostUnitIds`
 * so any enemy model transitioning to OoA (combat, fall, dangerous terrain, referee toggle)
 * awards `Math.ceil(ducats / 10) + glory * 3` VPs to its opponent exactly once.
 */
export function reconcileGreatWarKillVps(
  draft: MatchState,
  ruleset: RulesetConstants
): void {
  const sc = draft.scenarioState;
  if (!sc) return;
  const cd = getScenarioCustomData(draft);
  const awarded = new Set(cd.awardedKillCostUnitIds ?? []);
  if (!cd.killCostVp) cd.killCostVp = { south: 0, north: 0 };

  let changed = false;
  for (const victimSide of ["south", "north"] as const) {
    const scorerSide = oppositeSide(victimSide);
    for (const prof of draft.rosters[victimSide].profiles) {
      if (awarded.has(prof.id)) continue;
      const u = draft.units[prof.id];
      // Note: Undeployed bench units (`!u`) before/during deployment are NOT OoA;
      // Law of Hell removes the Wretched from `rosters[side].profiles`, so freed Wretched are skipped.
      if (!u || !isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const bounty = computeGreatWarUnitBounty(draft, ruleset, prof);
      awarded.add(prof.id);
      cd.killCostVp[scorerSide] += bounty.vp;
      draft.vp[scorerSide] += bounty.vp;
      changed = true;
    }
  }

  if (changed) {
    cd.awardedKillCostUnitIds = [...awarded];
  }
}

function buildGreatWarLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
    },

    onUnitMoveCommitted: ({ draft, ruleset, unitId }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      reconcileGreatWarKillVps(draft, ruleset);
    },

    onCombatSubAttackCommitted: ({
      draft,
      before,
      ruleset,
      attackerId,
      actionMode,
      isTrueAttack,
      unitDeltas,
      combatLogEntry,
    }) => {
      const sc = draft.scenarioState;
      if (!sc) return;
      const attackerProf = findProfileInState(draft, attackerId);
      const effectiveIsAttack =
        typeof isTrueAttack === "boolean"
          ? isTrueAttack
          : actionMode === "shoot" ||
            actionMode === "fight" ||
            actionMode === "free_strike" ||
            (actionMode === "spell" &&
              combatLogEntry?.actionOutcome !== "NO_ROLL");

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({ unitId: t.unitId }))
          : unitDeltas.map((d) => ({ unitId: d.unitId }))
      ).map((rec) => {
        const bt = before.units[rec.unitId];
        const at = draft.units[rec.unitId];
        return {
          unitId: rec.unitId,
          wasOoA: bt ? isUnitNonBlocking(bt, ruleset.statusFlags) : false,
          isNowOoA: at ? isUnitNonBlocking(at, ruleset.statusFlags) : true,
        };
      });

      if (attackerProf) {
        applyLawOfHellIfTriggered(
          draft,
          ruleset,
          attackerProf,
          effectiveIsAttack,
          targetRecords
        );
      }
      reconcileGreatWarKillVps(draft, ruleset);
      checkImmediateTableWipe(draft, ruleset);
    },

    onUnitMarkersOrFlagsChanged: ({ draft, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      reconcileGreatWarKillVps(draft, ruleset);
      checkImmediateTableWipe(draft, ruleset);
    },
  };
}

export function createGreatWarScenario(): RegisteredScenarioDescriptor {
  return {
    id: "great_war",
    name: "XII. Great War",
    shortTitle: "Great War",
    rulesSummaryLine:
      "5 Turns • Any Archetype • 0 Objectives • To the Death! (No Morale) • 0 Deeds • Kill-Cost VPs",
    summary:
      "5 Turns • Any Battlefield Archetype • 0 Objectives • To the Death! (0 Morale Checks, no Flee) • 0 Glorious Deeds • Score ⌈Ducats/10⌉ + Glory×3 VP for every enemy model taken Out of Action.",
    maxTurns: 5,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land", "decimated_ruins", "trench_lines"],
    mapLayout: "claim_no_mans_land",
    anchorObjectives: false,
    moraleEnabled: false,
    requiresPostDeploySecret: false,
    infiltratorMode: "special",
    infiltratorNormalBandInches: 6.0,

    ...buildSharedDescriptorMethods({
      moraleEnabled: false,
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

    // Guard #4: Zero Glorious Deeds in Great War — even Black Klismos of Envy gets []!
    resolveActiveGloriousDeeds: () => [],

    evaluateObjectives: () => [],

    evaluateTurnEndScoring: () => ({
      southVp: 0,
      northVp: 0,
      controlledObjectiveIds: { south: [], north: [] },
      objectives: [],
    }),

    evaluateEndOfGameBonusVp: (draft, ruleset) => {
      reconcileGreatWarKillVps(draft, ruleset);
      return { southBonus: 0, northBonus: 0, summaryLines: [] };
    },

    buildLifecycleHooks: () => buildGreatWarLifecycleHooks(),
  };
}

export const GREAT_WAR_SCENARIO: RegisteredScenarioDescriptor =
  createGreatWarScenario();
