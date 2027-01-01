import {
  evaluateTargetCover25D,
  isUnitNonBlocking,
  isUnitOutOfAction,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
  type ScenarioEndOfGameBonusResult,
  type ScenarioTurnEndScoringResult,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../../../engine/types";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import {
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  appendEnvyPettyNobleIfEligible,
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  checkEnvyPettyNoble,
  claimGloriousDeedOnce,
  collectObjectiveGroups,
  evaluateStandardObjectives,
  findProfileInState,
  getScenarioCustomData,
  isProfileEliteInMatch,
  isUnitInEnemyDeploymentZone,
  isUnitWithin1InchOfObjective,
  recordSpecialInfiltratorUnit,
  revealSecretKey,
  wasUnitDeployedViaSpecialInfiltrator,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
} from "./infiltratorDeployment";
import type {
  HuntForHeroesSecretSelection,
  RegisteredScenarioDescriptor,
} from "./types";

/* ============================================================================
 * Scenario II: Hunt for Heroes (v1.1 Rulebook p. 80)
 * ========================================================================== */

export const HUNT_FOR_HEROES_BASE_DEEDS: readonly GloriousDeedDef[] = [
  {
    id: "gd_deathfromabove",
    name: "Death From Above",
    vp: 1,
    summary:
      "A friendly model takes an enemy model Out of Action with a Melee Attack with the Diving Charge modifier.",
  },
  {
    id: "gd_highriskhighreward",
    name: "High Risk, High Reward",
    vp: 1,
    summary:
      "Your secret Asset takes an enemy Mark Out of Action (auto-reveals Asset & Marks).",
  },
  {
    id: "gd_killtheirleaders",
    name: "Kill their Leaders",
    vp: 1,
    summary:
      "Take all of your enemy Marks Out of Action (auto-reveals Marks).",
  },
  {
    id: "gd_linebreaker",
    name: "Linebreaker",
    vp: 1,
    summary:
      "Your secret Asset (that did not deploy using Special Infiltrator rules) ends its Activation in the enemy Deployment Zone (auto-reveals Asset).",
  },
  {
    id: "gd_sharpshooter",
    name: "Sharpshooter",
    vp: 1,
    summary:
      "A friendly model in Cover takes an enemy ELITE model Out of Action directly with a Ranged Attack carrying the Long Range modifier.",
  },
];

export function resolveHuntForHeroesDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  return appendEnvyPettyNobleIfEligible(
    HUNT_FOR_HEROES_BASE_DEEDS,
    state,
    ruleset
  );
}

export function getHuntForHeroesSecretForSide(
  state: MatchState,
  side: Side
): HuntForHeroesSecretSelection | null {
  const raw = state.scenarioState?.postDeploySecret?.selections[side];
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<HuntForHeroesSecretSelection>;
  const assetUnitId =
    typeof obj.assetUnitId === "string" && obj.assetUnitId.trim()
      ? obj.assetUnitId
      : null;
  const markUnitIds = Array.isArray(obj.markUnitIds)
    ? obj.markUnitIds.filter((x): x is string => typeof x === "string")
    : [];
  return { assetUnitId, markUnitIds };
}

export function listDeployedElitesForSide(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): UnitProfile[] {
  const out: UnitProfile[] = [];
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    if (isProfileEliteInMatch(state, ruleset, p)) {
      out.push(p);
    }
  }
  return out;
}

/**
 * Deterministic Sparring Bot secret picker for Scenario II (`Marks & Assets`):
 * - Friendly Asset: highest-cost/toughest deployed friendly ELITE (prefers non-Infiltrator / higher armour & cost).
 * - Enemy Marks: up to 3 highest-value/exposed deployed enemy ELITEs.
 */
export function chooseBotHuntForHeroesSecret(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): HuntForHeroesSecretSelection {
  const friendlyElites = listDeployedElitesForSide(state, ruleset, side);
  const enemyElites = listDeployedElitesForSide(
    state,
    ruleset,
    oppositeSide(side)
  );

  const scoreFriendlyAsset = (p: UnitProfile): number => {
    const cost = (p.stats?.costDucats ?? p.ducats ?? 60) + (p.stats?.costGlory ?? p.glory ?? 0) * 30;
    const armour = Math.abs(p.stats?.armour ?? p.armour ?? 0);
    const tough = p.keywords.includes("TOUGH") ? 45 : 0;
    const specialInfilPenalty = wasUnitDeployedViaSpecialInfiltrator(state, p.id) ? -25 : 0;
    return cost + armour * 20 + tough + specialInfilPenalty;
  };

  const sortedFriendly = [...friendlyElites].sort(
    (a, b) => scoreFriendlyAsset(b) - scoreFriendlyAsset(a) || a.id.localeCompare(b.id)
  );
  const assetUnitId = sortedFriendly[0]?.id ?? null;

  const scoreEnemyMark = (p: UnitProfile): number => {
    const cost = (p.stats?.costDucats ?? p.ducats ?? 60) + (p.stats?.costGlory ?? p.glory ?? 0) * 30;
    const armour = Math.abs(p.stats?.armour ?? p.armour ?? 0);
    const u = state.units[p.id];
    const forwardBonus = u
      ? side === "south"
        ? (state.board.height - u.y) * 1.5
        : u.y * 1.5
      : 0;
    return cost - armour * 12 + forwardBonus;
  };

  const sortedEnemy = [...enemyElites].sort(
    (a, b) => scoreEnemyMark(b) - scoreEnemyMark(a) || a.id.localeCompare(b.id)
  );
  const markCount = Math.min(3, sortedEnemy.length);
  const markUnitIds = sortedEnemy.slice(0, markCount).map((p) => p.id);

  return { assetUnitId, markUnitIds };
}

export interface HuntForHeroesEliteForceModel {
  index: number;
  profile: UnitProfile;
  ducats: number;
  glory: number;
  benched: boolean;
}

/**
 * Enforces Scenario II (*Hunt for Heroes*, Rulebook p. 80) mandatory `ELITE`
 * inclusion: automatically promotes as many benched `ELITE` models as permitted
 * by the active Ducat Threshold and Field Strength caps, swapping out the
 * lowest-cost / last non-`ELITE` active troops when needed.
 */
export function enforceHuntForHeroesMandatoryElites(input: {
  models: ReadonlyArray<HuntForHeroesEliteForceModel>;
  ruleset: RulesetConstants;
  factionId?: string;
  ducatLimit?: number | null;
  fieldStrengthLimit?: number | null;
}): {
  benchedByIndex: Record<number, boolean>;
  promotedIndices: number[];
  swappedOutIndices: number[];
  allEligibleElitesFielded: boolean;
  totalElites: number;
  fieldedElites: number;
} {
  const { models, ruleset, factionId } = input;
  const ducatCap =
    typeof input.ducatLimit === "number" && input.ducatLimit > 0
      ? input.ducatLimit
      : Number.POSITIVE_INFINITY;
  const fieldCap =
    typeof input.fieldStrengthLimit === "number" && input.fieldStrengthLimit > 0
      ? input.fieldStrengthLimit
      : Number.POSITIVE_INFINITY;

  const isEliteModel = (m: HuntForHeroesEliteForceModel): boolean => {
    const effFid = m.profile.factionId ?? factionId ?? null;
    const kws = resolveEffectiveUnitKeywords(
      undefined,
      ruleset.catalog,
      effFid,
      m.profile
    );
    return kws.has("ELITE");
  };
  const isLeaderModel = (m: HuntForHeroesEliteForceModel): boolean => {
    const effFid = m.profile.factionId ?? factionId ?? null;
    const kws = resolveEffectiveUnitKeywords(
      undefined,
      ruleset.catalog,
      effFid,
      m.profile
    );
    return kws.has("LEADER");
  };

  const benchedByIndex: Record<number, boolean> = {};
  for (const m of models) {
    benchedByIndex[m.index] = Boolean(m.benched);
  }

  const promotedIndices: number[] = [];
  const swappedOutIndices: number[] = [];

  const benchedElites = models
    .filter((m) => benchedByIndex[m.index] && isEliteModel(m))
    .sort((a, b) => {
      const leadDiff = Number(isLeaderModel(b)) - Number(isLeaderModel(a));
      if (leadDiff !== 0) return leadDiff;
      if (a.ducats !== b.ducats) return a.ducats - b.ducats;
      return a.index - b.index;
    });

  const activeMetrics = () => {
    let count = 0;
    let ducats = 0;
    for (const m of models) {
      if (!benchedByIndex[m.index]) {
        count += 1;
        ducats += m.ducats;
      }
    }
    return { count, ducats };
  };

  for (const elite of benchedElites) {
    const cur = activeMetrics();
    if (cur.count + 1 <= fieldCap && cur.ducats + elite.ducats <= ducatCap) {
      benchedByIndex[elite.index] = false;
      promotedIndices.push(elite.index);
      continue;
    }

    // Try swapping out lowest-cost / last non-ELITE active troops until this ELITE fits
    const activeNonElites = models
      .filter((m) => !benchedByIndex[m.index] && !isEliteModel(m))
      .sort((a, b) => {
        if (a.ducats !== b.ducats) return a.ducats - b.ducats;
        return b.index - a.index;
      });

    let testCount = cur.count;
    let testDucats = cur.ducats;
    const toSwap: number[] = [];
    for (const troop of activeNonElites) {
      toSwap.push(troop.index);
      testCount -= 1;
      testDucats -= troop.ducats;
      if (
        testCount + 1 <= fieldCap &&
        testDucats + elite.ducats <= ducatCap
      ) {
        break;
      }
    }

    if (
      toSwap.length > 0 &&
      testCount + 1 <= fieldCap &&
      testDucats + elite.ducats <= ducatCap
    ) {
      for (const idx of toSwap) {
        benchedByIndex[idx] = true;
        swappedOutIndices.push(idx);
      }
      benchedByIndex[elite.index] = false;
      promotedIndices.push(elite.index);
    }
  }

  const totalElites = models.filter((m) => isEliteModel(m)).length;
  const fieldedElites = models.filter(
    (m) => !benchedByIndex[m.index] && isEliteModel(m)
  ).length;
  const remainingBenchedElites = models.filter(
    (m) => benchedByIndex[m.index] && isEliteModel(m)
  );
  const curFinal = activeMetrics();
  const hasAnyActiveNonElite = models.some(
    (m) => !benchedByIndex[m.index] && !isEliteModel(m)
  );
  const canFitAnyMoreElite = remainingBenchedElites.some((e) => {
    if (
      curFinal.count + 1 <= fieldCap &&
      curFinal.ducats + e.ducats <= ducatCap
    ) {
      return true;
    }
    if (!hasAnyActiveNonElite) return false;
    const removableDucats = models
      .filter((m) => !benchedByIndex[m.index] && !isEliteModel(m))
      .reduce((s, m) => s + m.ducats, 0);
    const removableCount = models.filter(
      (m) => !benchedByIndex[m.index] && !isEliteModel(m)
    ).length;
    return (
      curFinal.count - removableCount + 1 <= fieldCap &&
      curFinal.ducats - removableDucats + e.ducats <= ducatCap
    );
  });

  return {
    benchedByIndex,
    promotedIndices,
    swappedOutIndices,
    allEligibleElitesFielded: !canFitAnyMoreElite,
    totalElites,
    fieldedElites,
  };
}

/**
 * Checks whether an Active unit may be demoted (`Active -> Bench`) in Scenario II
 * (*Hunt for Heroes*, Rulebook p. 80). `ELITE` models are locked Active whenever
 * any non-`ELITE` model is still Active.
 */
export function canDemoteHuntForHeroesUnit(input: {
  models: ReadonlyArray<{
    index: number;
    profile: UnitProfile;
    benched: boolean;
  }>;
  index: number;
  ruleset: RulesetConstants;
  factionId?: string;
}): { allowed: boolean; reason: string | null } {
  const { models, index, ruleset, factionId } = input;
  const target = models.find((m) => m.index === index);
  if (!target || target.benched) {
    return { allowed: true, reason: null };
  }
  const isElite = (p: UnitProfile): boolean => {
    const effFid = p.factionId ?? factionId ?? null;
    const kws = resolveEffectiveUnitKeywords(
      undefined,
      ruleset.catalog,
      effFid,
      p
    );
    return kws.has("ELITE");
  };
  if (!isElite(target.profile)) {
    return { allowed: true, reason: null };
  }
  const hasOtherActiveNonElite = models.some(
    (m) => m.index !== index && !m.benched && !isElite(m.profile)
  );
  if (hasOtherActiveNonElite) {
    return {
      allowed: false,
      reason:
        "Scenario II (Rulebook p. 80): ELITE models must be fielded ahead of non-ELITE troops.",
    };
  }
  return { allowed: true, reason: null };
}

/**
 * Non-blocking PreGameSetupPanel roster notice for Scenario II (Rulebook p. 80):
 * Warns when a side has benched an ELITE model while fielding a non-ELITE model
 * or while under its Field Strength cap (default 10 for 700D / 12 for 800D+).
 */
export function checkHuntForHeroesEliteRosterWarning(input: {
  models: ReadonlyArray<{ profile: UnitProfile; benched: boolean }>;
  ruleset: RulesetConstants;
  factionId?: string;
  fieldStrengthCap?: number;
}): { warn: boolean; benchedEliteCodes: string[]; message: string | null } {
  const { models, ruleset, factionId } = input;
  const checkElite = (p: UnitProfile): boolean => {
    const effFid = p.factionId ?? factionId ?? null;
    const kws = resolveEffectiveUnitKeywords(undefined, ruleset.catalog, effFid, p);
    return kws.has("ELITE");
  };

  const benchedElites = models.filter((m) => m.benched && checkElite(m.profile));
  if (benchedElites.length === 0) {
    return { warn: false, benchedEliteCodes: [], message: null };
  }
  const activeModels = models.filter((m) => !m.benched);
  const hasActiveNonElite = activeModels.some((m) => !checkElite(m.profile));
  const cap = input.fieldStrengthCap ?? 12;
  const underCap = activeModels.length < cap;

  if (hasActiveNonElite || underCap) {
    return {
      warn: true,
      benchedEliteCodes: benchedElites.map((m) => m.profile.code),
      message: "⚠ Scenario II requires fielding as many ELITE models as possible",
    };
  }
  return { warn: false, benchedEliteCodes: [], message: null };
}

function evaluateHuntForHeroesTurnScoring(
  state: MatchState,
  ruleset: RulesetConstants
): ScenarioTurnEndScoringResult {
  const groups = collectObjectiveGroups(state);
  const objectives = evaluateStandardObjectives(state, ruleset, {
    vpPerControlled: 1,
    useHighestZOverride: false,
  });

  let southVp = 0;
  let northVp = 0;
  const southControlled: string[] = [];
  const northControlled: string[] = [];

  for (let i = 0; i < objectives.length; i++) {
    const obj = objectives[i];
    const group = groups.find((g) => g.objectiveId === obj.objectiveId);

    // +1 VP per Objective controlled
    if (obj.controlledBy === "south") {
      southVp += 1;
      southControlled.push(obj.objectiveId);
    } else if (obj.controlledBy === "north") {
      northVp += 1;
      northControlled.push(obj.objectiveId);
    }

    // +1 VP per Objective within 1" of >= 1 friendly non-OoA model
    if (group) {
      for (const side of ["south", "north"] as const) {
        const hasNearby = state.rosters[side].profiles.some((p) => {
          const u = state.units[p.id];
          if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) return false;
          return isUnitWithin1InchOfObjective(p, u, group);
        });
        if (hasNearby) {
          if (side === "south") southVp += 1;
          else northVp += 1;
        }
      }
    }
  }

  return {
    southVp,
    northVp,
    controlledObjectiveIds: { south: southControlled, north: northControlled },
    objectives,
  };
}

function evaluateHuntForHeroesEndOfGameBonus(
  draft: MatchState,
  ruleset: RulesetConstants
): ScenarioEndOfGameBonusResult {
  const summaryLines: string[] = [];
  let southBonus = 0;
  let northBonus = 0;

  for (const side of ["south", "north"] as const) {
    revealSecretKey(draft, `${side}:asset`);
    revealSecretKey(draft, `${side}:marks`);
    const secret = getHuntForHeroesSecretForSide(draft, side);
    if (!secret) continue;

    let sideBonus = 0;
    const oppSide = oppositeSide(side);
    let marksKilled = 0;
    for (const markId of secret.markUnitIds) {
      const mu = draft.units[markId];
      const markProf = draft.rosters[oppSide].profiles.find(
        (p) => p.id === markId
      );
      if (markProf && (!mu || isUnitOutOfAction(mu, ruleset.statusFlags))) {
        marksKilled += 1;
      }
    }
    if (marksKilled > 0) {
      sideBonus += marksKilled * 2;
    }

    let assetSurvived = false;
    if (secret.assetUnitId) {
      const au = draft.units[secret.assetUnitId];
      if (au && !isUnitOutOfAction(au, ruleset.statusFlags)) {
        assetSurvived = true;
        sideBonus += 3;
      }
    }

    if (side === "south") southBonus += sideBonus;
    else northBonus += sideBonus;

    summaryLines.push(
      `${draft.rosters[side].name}: +${marksKilled * 2} VP (${marksKilled} Mark${
        marksKilled === 1 ? "" : "s"
      } OoA)${assetSurvived ? " + 3 VP (Asset Survived)" : ""}`
    );
  }

  const cd = getScenarioCustomData(draft);
  cd.endOfGameBonusVp = { south: southBonus, north: northBonus };
  cd.endOfGameSummaryLines = summaryLines;

  return { southBonus, northBonus, summaryLines };
}

function buildHuntForHeroesLifecycleHooks(): ScenarioEngineLifecycleHooks {
  const checkKillTheirLeaders = (
    draft: MatchState,
    ruleset: RulesetConstants,
    activeDeeds: readonly GloriousDeedDef[],
    creditSide: Side,
    creditUnit?: { id: string; label: string }
  ): void => {
    const sc = draft.scenarioState;
    if (!sc || sc.claimedDeeds.gd_killtheirleaders) return;
    const secret = getHuntForHeroesSecretForSide(draft, creditSide);
    if (!secret || secret.markUnitIds.length === 0) return;

    const allMarksOoA = secret.markUnitIds.every((mid) => {
      const mu = draft.units[mid];
      return !mu || isUnitOutOfAction(mu, ruleset.statusFlags);
    });
    if (!allMarksOoA) return;

    revealSecretKey(draft, `${creditSide}:marks`);
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_killtheirleaders",
      creditSide,
      creditUnit
    );
  };

  return {
    onUnitDeployed: ({ draft, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
    },

    onUnitMoveCommitted: ({ draft, ruleset, unitId }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
    },

    onActivationEnded: ({ draft, ruleset, unitId }) => {
      const sc = draft.scenarioState;
      if (!sc || sc.claimedDeeds.gd_linebreaker) return;
      const prof = findProfileInState(draft, unitId);
      const u = draft.units[unitId];
      if (!prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) return;

      const secret = getHuntForHeroesSecretForSide(draft, prof.side);
      if (!secret || secret.assetUnitId !== unitId) return;
      // Rulebook p. 80: Asset must NOT have deployed using Infiltrator special rules
      if (wasUnitDeployedViaSpecialInfiltrator(draft, unitId)) return;

      if (!isUnitInEnemyDeploymentZone(draft, prof, u)) return;

      revealSecretKey(draft, `${prof.side}:asset`);
      const activeDeeds = resolveHuntForHeroesDeeds(draft, ruleset);
      claimGloriousDeedOnce(
        draft,
        ruleset,
        activeDeeds,
        "gd_linebreaker",
        prof.side,
        { id: prof.id, label: `[${prof.code}] ${prof.name}` }
      );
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
      const activeDeeds = resolveHuntForHeroesDeeds(draft, ruleset);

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
      const usedLongRangeModifier = Boolean(
        combatLogEntry?.usedLongRangeModifier
      );

      const beforeAttacker = before.units[attackerId] ?? draft.units[attackerId];
      const attackerSecret = getHuntForHeroesSecretForSide(draft, attackerSide);

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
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

      for (const tRec of targetRecords) {
        const targetProf = draft.rosters[oppSide].profiles.find(
          (p) => p.id === tRec.unitId
        );
        if (!targetProf) continue;

        // 1. Death From Above (Melee Attack with Diving Charge modifier takes enemy OoA)
        if (
          effectiveIsMelee &&
          usedDivingCharge &&
          !tRec.wasOoA &&
          tRec.directAttackOoA
        ) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_deathfromabove",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 2. High Risk, High Reward (Friendly Asset takes enemy Mark OoA -> auto-reveals Asset & Marks)
        if (
          !tRec.wasOoA &&
          tRec.isNowOoA &&
          attackerSecret &&
          attackerSecret.assetUnitId === attackerId &&
          attackerSecret.markUnitIds.includes(targetProf.id)
        ) {
          revealSecretKey(draft, `${attackerSide}:asset`);
          revealSecretKey(draft, `${attackerSide}:marks`);
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_highriskhighreward",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 3. Kill their Leaders (all enemy Marks OoA -> auto-reveals Marks)
        if (!tRec.wasOoA && tRec.isNowOoA) {
          checkKillTheirLeaders(draft, ruleset, activeDeeds, attackerSide, {
            id: attackerId,
            label: unitLabel,
          });
        }

        // 4. Sharpshooter (Attacker in Cover takes enemy ELITE OoA directly with Ranged Attack carrying Long Range modifier)
        if (
          effectiveIsRanged &&
          usedLongRangeModifier &&
          !tRec.wasOoA &&
          tRec.directAttackOoA &&
          isProfileEliteInMatch(draft, ruleset, targetProf) &&
          beforeAttacker
        ) {
          const beforeTarget =
            before.units[targetProf.id] ?? draft.units[targetProf.id];
          if (beforeTarget) {
            // Guard #4: Directional Cover evaluated for the ATTACKER relative to the TARGET (+ dug_in / COVER)
            const attackerCover = evaluateTargetCover25D({
              observerProfile: targetProf,
              observerState: beforeTarget,
              targetProfile: attackerProf,
              targetState: beforeAttacker,
              terrain: before.terrain,
              statusFlags: ruleset.statusFlags,
              allowDugIn: true,
              contactToleranceInches:
                ruleset.los?.coverContactToleranceInches ??
                ruleset.los?.coverContactEpsilonInches ??
                0.5,
              minHeightInches: ruleset.los?.coverMinHeightInches ?? 0.5,
              infiniteHeightTags: ruleset.los?.infiniteHeightTags,
            });
            const attackerEffFid = resolveUnitEffectiveFactionId(
              before,
              ruleset.catalog,
              attackerProf
            );
            const attackerKws = resolveEffectiveUnitKeywords(
              before,
              ruleset.catalog,
              attackerEffFid,
              attackerProf
            );
            const attackerInCover =
              attackerCover.hasCover ||
              beforeAttacker.flags.includes("dug_in") ||
              attackerKws.has("COVER");
            if (attackerInCover) {
              claimGloriousDeedOnce(
                draft,
                ruleset,
                activeDeeds,
                "gd_sharpshooter",
                attackerSide,
                { id: attackerId, label: unitLabel }
              );
            }
          }
        }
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
      const activeDeeds = resolveHuntForHeroesDeeds(draft, ruleset);
      for (const side of ["south", "north"] as const) {
        checkKillTheirLeaders(draft, ruleset, activeDeeds, side);
      }
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
    },
  };
}

export function createHuntForHeroesScenario(): RegisteredScenarioDescriptor {
  return {
    id: "hunt_for_heroes",
    name: "II. Hunt for Heroes",
    shortTitle: "Hunt for Heroes",
    rulesSummaryLine:
      '5 Turns • 3 Objectives (+1 within 1" / +1 Control) • Special Infiltrators (>8" Obj) • Secret Marks & Asset',
    summary:
      '5 Turns • 3 Ruined Building Objectives (+1 VP within 1" + +1 VP control per Turn) • Special Infiltrators (>8" from Objectives) • Secret Marks (+2 VP each OoA) & Asset (+3 VP survival) • 5 Deeds.',
    maxTurns: 5,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land"],
    mapLayout: "hunt_for_heroes",
    anchorObjectives: true,
    moraleEnabled: true,
    requiresPostDeploySecret: true,
    infiltratorMode: "special",
    infiltratorNormalBandInches: 6.0,
    specialObjectiveBufferInches: 8.0,
    noInfiltrateObjectiveRadiusInches: 8.0,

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
          specialObjectiveBufferInches: 8.0,
          useNormalFallback: input.useNormalFallback,
        }),
    }),

    validatePostDeploySelection: (state, ruleset, side, rawSelection) => {
      const friendlyElites = listDeployedElitesForSide(state, ruleset, side);
      const enemyElites = listDeployedElitesForSide(
        state,
        ruleset,
        oppositeSide(side)
      );

      const rawAsset =
        typeof rawSelection.assetUnitId === "string" &&
        rawSelection.assetUnitId.trim()
          ? rawSelection.assetUnitId.trim()
          : null;
      const rawMarks = Array.isArray(rawSelection.markUnitIds)
        ? Array.from(
            new Set(
              rawSelection.markUnitIds.filter(
                (x): x is string => typeof x === "string" && x.trim().length > 0
              )
            )
          )
        : [];

      if (friendlyElites.length === 0) {
        if (rawAsset !== null) {
          return {
            ok: false,
            reason: "No deployed friendly ELITE models available for Asset.",
          };
        }
      } else {
        if (!rawAsset || !friendlyElites.some((p) => p.id === rawAsset)) {
          return {
            ok: false,
            reason: "Select 1 deployed friendly ELITE model as your Asset.",
          };
        }
      }

      if (enemyElites.length === 0) {
        if (rawMarks.length > 0) {
          return {
            ok: false,
            reason: "No deployed enemy ELITE models available for Marks.",
          };
        }
      } else {
        const maxMarks = Math.min(3, enemyElites.length);
        if (rawMarks.length < 1 || rawMarks.length > maxMarks) {
          return {
            ok: false,
            reason: `Select between 1 and ${maxMarks} deployed enemy ELITE model${
              maxMarks === 1 ? "" : "s"
            } as Marks.`,
          };
        }
        for (const mid of rawMarks) {
          if (!enemyElites.some((p) => p.id === mid)) {
            return {
              ok: false,
              reason: `Invalid enemy Mark "${mid}" (must be a deployed enemy ELITE).`,
            };
          }
        }
      }

      return {
        ok: true,
        normalized: {
          assetUnitId: rawAsset,
          markUnitIds: rawMarks,
        },
      };
    },

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveHuntForHeroesDeeds(state, ruleset),

    evaluateObjectives: (state, ruleset) =>
      evaluateStandardObjectives(state, ruleset, {
        vpPerControlled: 1,
        useHighestZOverride: false,
      }),

    evaluateTurnEndScoring: (state, ruleset) =>
      evaluateHuntForHeroesTurnScoring(state, ruleset),

    evaluateEndOfGameBonusVp: (draft, ruleset) =>
      evaluateHuntForHeroesEndOfGameBonus(draft, ruleset),

    buildLifecycleHooks: () => buildHuntForHeroesLifecycleHooks(),
  };
}

export const HUNT_FOR_HEROES_SCENARIO: RegisteredScenarioDescriptor =
  createHuntForHeroesScenario();
