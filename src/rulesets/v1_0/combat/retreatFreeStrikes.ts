import {
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  roundCoord,
} from "../../../engine/geometry";
import {
  resolveSafeLedgeOrDisplacementLanding,
} from "../../../engine/matchLoop";
import { runForcedDisplacementPostHooks } from "./forcedDisplacement";
import type {
  CombatLogEntry,
  MatchState,
  RollLogEntry,
  RulesetConstants,
  Side,
} from "../../../engine/types";
import {
  getEngagedOpposingUnits,
  unitHasDisengage,
} from "../activationRules";
import {
  evaluatePrideBurningShameOnRetreat,
} from "../factions/courtPassives";
import { formatDiceRollBreakdown } from "../diceToastFormat";
import {
  evaluateBlackGrailRetreatMarkers,
  isEnemyBlockedFromFreeStrikeByUnstoppable,
} from "../factions/blackGrailPassives";
import {
  unitHasEireBerserker,
} from "../factions/newAntiochPassives";
import {
  unitHasActiveSacrificialLamb,
  unitHasGrandAnchorite,
  unitHasPilgrimBloodMarkerImmunity,
} from "../factions/trenchPilgrimsPassives";
import {
  isEnemyBlockedFromFreeStrikeByElitist,
  unitIsUnarmedAmmoMonk,
} from "../factions/mercenariesPassives";
import {
  findUnitProfile,
} from "./keywordsAndArmour";
import {
  type UnitCombatActionOption,
  extractUnitCombatActions,
} from "./actionExtractor";
import {
  type CombatAttackToggles,
  evaluateAttack,
} from "./previewAndOdds";
import {
  type PerTargetInjuryDecision,
  type UnitCombatStateDelta,
  type ExecutedCombatSubAttackPlan,
  executeCombatSubAttack,
} from "./subAttackExecutor";

/* ============================================================================
 * Deterministic Retreat Free Strike Execution (Rulebook pp. 9, 15, 18, 23, 27)
 * ========================================================================== */

export interface RetreatFreeStrikeStepSummary {
  strikerId: string;
  strikerCode: string;
  weaponLabel: string;
  swingsResolved: number;
  haltedRetreat: boolean;
  outcomeSummary: string;
}

export interface RetreatFreeStrikesResult {
  exemptReason: string | null;
  onRetreatNotes: string[];
  strikes: RetreatFreeStrikeStepSummary[];
  haltedByDownOrOoa: boolean;
  haltedReason: string | null;
  combatLogEntries: CombatLogEntry[];
  rollLogEntries: RollLogEntry[];
}

function clampAndAdjustDraftMarker(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  markerId: string,
  delta: number
): void {
  const u = draft.units[unitId];
  if (!u || delta === 0) return;
  const maxVal = ruleset.markerTypes.find((m) => m.id === markerId)?.max ?? 6;
  const next = Math.max(0, Math.min(maxVal, (u.markers[markerId] ?? 0) + delta));
  if (next === 0) {
    delete u.markers[markerId];
  } else {
    u.markers[markerId] = next;
  }
}

function applyCombatUnitDeltaToDraft(
  draft: MatchState,
  ruleset: RulesetConstants,
  delta: UnitCombatStateDelta
): void {
  const u = draft.units[delta.unitId];
  if (!u) return;
  for (const [markerId, amount] of Object.entries(delta.markerDeltas)) {
    clampAndAdjustDraftMarker(draft, ruleset, delta.unitId, markerId, Number(amount));
  }
  const flagSet = new Set(u.flags);
  for (const f of delta.removeFlags) flagSet.delete(f);
  for (const f of delta.addFlags) flagSet.add(f);
  if (flagSet.has("ooa")) flagSet.delete("down");
  u.flags = [...flagSet];
  if (delta.movedTo) {
    const prevPose = { x: u.x, y: u.y, z: u.z, rot: u.rot };
    const prof = findUnitProfile(draft, delta.unitId);
    if (prof && !isUnitNonBlocking(u, ruleset.statusFlags)) {
      const prevZ = u.z;
      const blockers = [
        ...draft.rosters.south.profiles,
        ...draft.rosters.north.profiles,
      ]
        .filter((p) => p.id !== delta.unitId)
        .map((p) => ({ p, s: draft.units[p.id] }))
        .filter(
          (x): x is { p: typeof x.p; s: NonNullable<typeof x.s> } =>
            Boolean(x.s) && !isUnitNonBlocking(x.s, ruleset.statusFlags)
        )
        .map(({ p, s }) => ({
          id: p.id,
          side: p.side,
          center: { x: s.x, y: s.y },
          rot: s.rot,
          base: p.base,
          z: s.z,
          effHeight: getEffectiveSilhouetteHeight(p, s, ruleset.statusFlags),
        }));
      const safe = resolveSafeLedgeOrDisplacementLanding({
        preferredPos: { x: delta.movedTo.x, y: delta.movedTo.y },
        preferredZ: delta.movedTo.z,
        rot: u.rot,
        base: prof.base,
        effHeight: getEffectiveSilhouetteHeight(prof, u, ruleset.statusFlags),
        terrain: draft.terrain,
        movementRules: ruleset.movement,
        blockers,
        board: draft.board,
        upperZ: prevZ,
        requireBelowUpperZ: delta.movedTo.z < prevZ - 0.05,
        fallbackPos: { x: u.x, y: u.y, z: prevZ },
      });
      u.x = roundCoord(safe.x);
      u.y = roundCoord(safe.y);
      u.z = roundCoord(safe.z);
    } else {
      u.x = roundCoord(delta.movedTo.x);
      u.y = roundCoord(delta.movedTo.y);
      u.z = roundCoord(delta.movedTo.z);
    }
    if (
      Math.hypot(u.x - prevPose.x, u.y - prevPose.y, u.z - prevPose.z) > 1e-4
    ) {
      runForcedDisplacementPostHooks({
        draft,
        ruleset,
        movedUnitId: delta.unitId,
        causedByUnitId: delta.forcedMovedByUnitId ?? null,
        prevPose,
      });
    }
  }
}

/**
 * Selects the single best eligible Free Strike weapon for `strikerId` against `retreatingUnitId`:
 * - Prefers 1 best legal Melee Weapon / innate unarmed attack (applying `CLEAVE (X)`, no Off-Hand).
 * - Only if no legal Melee attack exists, picks 1 best `PISTOL` making a single `<= 1"` Ranged Attack
 *   (ignoring `AUTOMATIC (X)` per Rulebook p. 27).
 */
export function selectBestFreeStrikeAction(
  state: MatchState,
  ruleset: RulesetConstants,
  strikerId: string,
  retreatingUnitId: string
): UnitCombatActionOption | null {
  const rawOptions = extractUnitCombatActions(state, ruleset, strikerId, {
    freeStrikeOnly: true,
  }).filter((a) => a.enabled && !a.isAtonementBell);
  if (rawOptions.length === 0) return null;

  const legalScored: Array<{
    action: UnitCombatActionOption;
    isMelee: boolean;
    score: number;
  }> = [];

  for (const action of rawOptions) {
    const preview = evaluateAttack({
      state,
      ruleset,
      attackerId: strikerId,
      action,
      targetUnitId: retreatingUnitId,
      subAttackIndex: 0,
    });
    if (!preview || !preview.legality.legal) continue;
    const odds = preview.odds;
    const expectedThreatPerSwing = odds
      ? odds.outOfActionProb * 3.0 +
        odds.downProb * 1.5 +
        odds.minorHitProb * 0.5 +
        odds.action.hitProb * 0.1
      : 0.1;
    const swings = action.isPistolInMelee ? 1 : Math.max(1, action.subAttackCount);
    const isRangedPistolDual =
      action.parsed.hasPistol &&
      ruleset.catalog.equipment[action.sourceId]?.category === "ranged";
    legalScored.push({
      action,
      isMelee:
        action.isMeleeAttack && !action.isPistolInMelee && !isRangedPistolDual,
      score: expectedThreatPerSwing * swings,
    });
  }

  if (legalScored.length === 0) return null;
  const meleePool = legalScored.filter((c) => c.isMelee);
  const pool =
    meleePool.length > 0
      ? meleePool
      : legalScored.filter((c) => c.action.isPistolInMelee);
  if (pool.length === 0) return null;

  pool.sort(
    (a, b) =>
      b.score - a.score ||
      b.action.subAttackCount - a.action.subAttackCount ||
      a.action.actionKey.localeCompare(b.action.actionKey)
  );
  return pool[0].action;
}

export interface RetreatFreeStrikeQueueItem {
  strikerId: string;
  strikerCode: string;
  strikerName: string;
  actionKey: string;
  weaponLabel: string;
  subAttackIndex: number;
  subAttackTotal: number;
}

export interface PendingRetreatFreeStrikePayload {
  retreatingUnitId: string;
  retreatingSide: Side;
  destination: { x: number; y: number; z: number; rot: number };
  preferClimbDown?: boolean;
  onRetreatHooksApplied: boolean;
  onRetreatNotes: string[];
  strikesQueue: RetreatFreeStrikeQueueItem[];
  currentIndex: number;
  anyRollMade: boolean;
  resolvedSummaries: string[];
}

export interface PendingRetreatFreeStrikeInfo {
  reactionId: string;
  awaitingSide: Side;
  retreatingUnitId: string;
  retreatingSide: Side;
  destination: { x: number; y: number; z: number; rot: number };
  preferClimbDown?: boolean;
  onRetreatHooksApplied: boolean;
  onRetreatNotes: string[];
  strikesQueue: RetreatFreeStrikeQueueItem[];
  currentIndex: number;
  totalStrikes: number;
  currentStrike: RetreatFreeStrikeQueueItem | null;
  anyRollMade: boolean;
  resolvedSummaries: string[];
}

export function getPendingRetreatFreeStrike(
  state: MatchState
): PendingRetreatFreeStrikeInfo | null {
  const rx = state.pendingReaction;
  if (!rx || rx.kind !== "retreat_free_strike" || !rx.payload) return null;
  const p = rx.payload as Partial<PendingRetreatFreeStrikePayload>;
  if (
    typeof p.retreatingUnitId !== "string" ||
    (p.retreatingSide !== "south" && p.retreatingSide !== "north") ||
    !p.destination ||
    typeof p.destination.x !== "number" ||
    typeof p.destination.y !== "number" ||
    !Array.isArray(p.strikesQueue)
  ) {
    return null;
  }
  const strikesQueue = p.strikesQueue.filter(
    (s): s is RetreatFreeStrikeQueueItem =>
      Boolean(
        s &&
          typeof s === "object" &&
          typeof s.strikerId === "string" &&
          typeof s.actionKey === "string"
      )
  );
  const currentIndex =
    typeof p.currentIndex === "number" && Number.isFinite(p.currentIndex)
      ? Math.max(0, Math.trunc(p.currentIndex))
      : 0;
  return {
    reactionId: rx.id,
    awaitingSide: rx.awaitingSide,
    retreatingUnitId: p.retreatingUnitId,
    retreatingSide: p.retreatingSide,
    destination: {
      x: p.destination.x,
      y: p.destination.y,
      z: typeof p.destination.z === "number" ? p.destination.z : 0,
      rot: typeof p.destination.rot === "number" ? p.destination.rot : 0,
    },
    preferClimbDown: Boolean(p.preferClimbDown),
    onRetreatHooksApplied: Boolean(p.onRetreatHooksApplied),
    onRetreatNotes: Array.isArray(p.onRetreatNotes)
      ? p.onRetreatNotes.filter((n): n is string => typeof n === "string")
      : [],
    strikesQueue,
    currentIndex,
    totalStrikes: strikesQueue.length,
    currentStrike: strikesQueue[currentIndex] ?? null,
    anyRollMade: Boolean(p.anyRollMade),
    resolvedSummaries: Array.isArray(p.resolvedSummaries)
      ? p.resolvedSummaries.filter((n): n is string => typeof n === "string")
      : [],
  };
}

/**
 * Applies one-time on-retreat hooks (`Leech Grip` / `Lockjaw Bite`, Pride `Burning Shame`)
 * to `draft` and returns human-readable notes. Call exactly once per Retreat execution.
 */
export function applyRetreatOnLeaveHooks(
  draft: MatchState,
  ruleset: RulesetConstants,
  retreatingUnitId: string
): string[] {
  const retreatingProfile = findUnitProfile(draft, retreatingUnitId);
  const retreatingState = draft.units[retreatingUnitId];
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return [];
  }

  const onRetreatNotes: string[] = [];
  const retreatGrail = evaluateBlackGrailRetreatMarkers(
    draft,
    ruleset,
    retreatingUnitId
  );
  if (
    retreatGrail.bloodDelta > 0 &&
    !unitHasEireBerserker(retreatingProfile, ruleset.catalog) &&
    !unitHasPilgrimBloodMarkerImmunity(retreatingProfile, ruleset.catalog)
  ) {
    let effBlood = retreatGrail.bloodDelta;
    if (
      unitHasActiveSacrificialLamb(
        retreatingProfile,
        retreatingState,
        ruleset.catalog
      )
    ) {
      if (!retreatingState.flags.includes("sacrificial_lamb_spent")) {
        retreatingState.flags.push("sacrificial_lamb_spent");
      }
      effBlood = Math.max(0, effBlood - 1);
      onRetreatNotes.push(
        "Warded by Blood (Sacrificial Lamb): ignored first 1 Blood Marker"
      );
    }
    if (effBlood > 0) {
      clampAndAdjustDraftMarker(
        draft,
        ruleset,
        retreatingUnitId,
        "blood",
        effBlood
      );
    }
  }
  if (retreatGrail.infectionDelta > 0) {
    clampAndAdjustDraftMarker(
      draft,
      ruleset,
      retreatingUnitId,
      "infection",
      retreatGrail.infectionDelta
    );
  }
  onRetreatNotes.push(...retreatGrail.notes);

  const burningShame = evaluatePrideBurningShameOnRetreat(
    draft,
    ruleset,
    retreatingUnitId
  );
  if (burningShame) {
    clampAndAdjustDraftMarker(
      draft,
      ruleset,
      burningShame.recipientUnitId,
      "blessing",
      1
    );
    onRetreatNotes.push(burningShame.note);
  }
  return onRetreatNotes;
}

/**
 * Pure read-only collector of all eligible Retreat Free Strike swings (including `CLEAVE X`
 * multi-swings such as `Iron Fists` or `Champion`, and single-shot `PISTOL`s) from enemies
 * within `<= 1"` of `retreatingUnitId`. Returns `strikesQueue: []` when `0` enemies can strike.
 */
export function collectEligibleRetreatFreeStrikes(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  retreatingUnitId: string;
  shadowWalkerActive?: boolean;
}): {
  exemptReason: string | null;
  strikesQueue: RetreatFreeStrikeQueueItem[];
} {
  const { state, ruleset, retreatingUnitId, shadowWalkerActive } = input;
  const retreatingProfile = findUnitProfile(state, retreatingUnitId);
  const retreatingState = state.units[retreatingUnitId];
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return { exemptReason: null, strikesQueue: [] };
  }

  const hasActiveShadowWalker = Boolean(
    shadowWalkerActive ||
      (state.activeActivation?.unitId === retreatingUnitId &&
        state.activeActivation.spellsCastIds.includes("up_shadowwalker"))
  );
  if (unitHasDisengage(retreatingProfile, ruleset.catalog)) {
    return { exemptReason: "Disengage (no Free Strikes)", strikesQueue: [] };
  }
  if (hasActiveShadowWalker) {
    return { exemptReason: "Shadow-Walker (no Free Strikes)", strikesQueue: [] };
  }
  if (unitHasGrandAnchorite(retreatingProfile, ruleset.catalog)) {
    return {
      exemptReason: "Impossible to Stop (Grand Anchorite — no Free Strikes)",
      strikesQueue: [],
    };
  }
  if (
    state.activeActivation?.unitId === retreatingUnitId &&
    state.activeActivation.appliedTriggers.includes("slashing_attack_active")
  ) {
    return {
      exemptReason: "Slashing Attack (Assassin's Dagger — no Free Strikes)",
      strikesQueue: [],
    };
  }

  const engagedEnemies = getEngagedOpposingUnits(
    state,
    ruleset,
    retreatingUnitId
  );
  const strikesQueue: RetreatFreeStrikeQueueItem[] = [];

  for (const enemy of engagedEnemies) {
    const eu = state.units[enemy.unitId];
    const ep = findUnitProfile(state, enemy.unitId);
    if (!eu || !ep || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    if (
      isEnemyBlockedFromFreeStrikeByUnstoppable(
        ep,
        retreatingProfile,
        ruleset.catalog
      ) ||
      isEnemyBlockedFromFreeStrikeByElitist(
        retreatingProfile,
        ep,
        state,
        ruleset.catalog
      ) ||
      unitIsUnarmedAmmoMonk(ep, ruleset.catalog)
    ) {
      continue;
    }

    const bestAction = selectBestFreeStrikeAction(
      state,
      ruleset,
      ep.id,
      retreatingUnitId
    );
    if (!bestAction) continue;

    // PISTOL free strike is strictly 1 single Ranged Attack (Rulebook p. 27, ignoring AUTOMATIC X);
    // Melee weapon free strike applies CLEAVE (X) swings (Rulebook p. 18), never Multiple Melee Weapons.
    const totalSwings = bestAction.isPistolInMelee
      ? 1
      : Math.max(1, bestAction.subAttackCount);
    for (let subIdx = 1; subIdx <= totalSwings; subIdx++) {
      strikesQueue.push({
        strikerId: ep.id,
        strikerCode: ep.code,
        strikerName: ep.name,
        actionKey: bestAction.actionKey,
        weaponLabel: bestAction.shortLabel,
        subAttackIndex: subIdx,
        subAttackTotal: totalSwings,
      });
    }
  }

  return { exemptReason: null, strikesQueue };
}

export interface ResolveSingleRetreatFreeStrikeResult {
  ok: boolean;
  reason?: string;
  haltedByDownOrOoa: boolean;
  haltedReason: string | null;
  outcomeSummary: string;
  action: UnitCombatActionOption | null;
  plan: ExecutedCombatSubAttackPlan | null;
}

/**
 * Resolves a single queued Retreat Free Strike swing against `retreatingUnitId`, mutating `draft`
 * in place with full attacker/target marker spends, Bloodbath, manual modifiers, and physical dice.
 */
export function resolveSingleRetreatFreeStrike(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  retreatingUnitId: string;
  strike: RetreatFreeStrikeQueueItem;
  toggles?: CombatAttackToggles;
  manualActionDice?: number[] | null;
  manualInjuryDice?: number[] | null;
  rng?: () => number;
}): ResolveSingleRetreatFreeStrikeResult {
  const { draft, ruleset, retreatingUnitId, strike, toggles, manualActionDice, manualInjuryDice, rng } =
    input;
  const retreatingProfile = findUnitProfile(draft, retreatingUnitId);
  const retreatingState = draft.units[retreatingUnitId];
  const ep = findUnitProfile(draft, strike.strikerId);
  const eu = draft.units[strike.strikerId];
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return {
      ok: false,
      reason: "Retreating model is no longer active on the battlefield.",
      haltedByDownOrOoa: true,
      haltedReason: null,
      outcomeSummary: "Out of Action",
      action: null,
      plan: null,
    };
  }
  if (!ep || !eu || isUnitNonBlocking(eu, ruleset.statusFlags)) {
    return {
      ok: false,
      reason: "Striker is no longer active on the battlefield.",
      haltedByDownOrOoa: false,
      haltedReason: null,
      outcomeSummary: "Skipped",
      action: null,
      plan: null,
    };
  }

  const fsActions = extractUnitCombatActions(draft, ruleset, ep.id, {
    freeStrikeOnly: true,
  });
  const action =
    fsActions.find((a) => a.actionKey === strike.actionKey && a.enabled) ??
    selectBestFreeStrikeAction(draft, ruleset, ep.id, retreatingUnitId);
  if (!action) {
    return {
      ok: false,
      reason: `[${ep.code}] has no legal Free Strike action.`,
      haltedByDownOrOoa: false,
      haltedReason: null,
      outcomeSummary: "Skipped",
      action: null,
      plan: null,
    };
  }

  const perTargetDecisions: Record<string, PerTargetInjuryDecision> = {
    [retreatingUnitId]: {
      useBloodbath: toggles?.useBloodbath,
      extraBloodDiceSpent:
        toggles?.extraBloodDiceSpent ?? toggles?.spendTargetBlood,
      targetBlessingSpent:
        toggles?.targetBlessingSpent ?? toggles?.spendTargetBlessings,
      manualInjuryDiceMod: toggles?.manualInjuryDiceMod,
      manualFlatInjuryMod:
        toggles?.manualFlatInjuryMod ?? toggles?.manualInjuryFlatMod,
      ...(manualInjuryDice ? { manualInjuryDice } : {}),
    },
  };

  const fsPlan = executeCombatSubAttack({
    state: draft,
    ruleset,
    attackerId: ep.id,
    action,
    targetUnitId: retreatingUnitId,
    toggles,
    perTargetDecisions,
    manualActionDice: manualActionDice ?? undefined,
    subAttackIndex: strike.subAttackIndex,
    subAttackTotal: strike.subAttackTotal,
    rng,
  });

  if (!fsPlan.legal) {
    return {
      ok: false,
      reason: fsPlan.illegalReason ?? "Free Strike is not legal.",
      haltedByDownOrOoa: false,
      haltedReason: null,
      outcomeSummary: "Illegal",
      action,
      plan: fsPlan,
    };
  }

  for (const delta of fsPlan.unitDeltas) {
    applyCombatUnitDeltaToDraft(draft, ruleset, delta);
  }
  if (fsPlan.combatLogEntry) {
    draft.combatLog = [
      fsPlan.combatLogEntry,
      ...(draft.combatLog ?? []),
    ].slice(0, 40);
  }
  if (fsPlan.rollLogEntries.length > 0) {
    draft.rollLog = [...fsPlan.rollLogEntries, ...draft.rollLog].slice(0, 30);
  }

  const tgtEntry = fsPlan.combatLogEntry.targets[0];
  const tgtOutcome = tgtEntry?.outcomeLabel;
  const actDiceStr = fsPlan.combatLogEntry.actionDice?.length
    ? formatDiceRollBreakdown({
        allDice: fsPlan.combatLogEntry.actionDice,
        poolDesc: fsPlan.combatLogEntry.actionPoolDesc,
        total: fsPlan.combatLogEntry.actionTotal,
        mode: "action",
      })
    : "";
  const injDiceStr = tgtEntry?.injuryDice?.length
    ? formatDiceRollBreakdown({
        allDice: tgtEntry.injuryDice,
        poolDesc: tgtEntry.injuryPoolDesc,
        total: tgtEntry.injuryTotal,
        mode: "injury",
      })
    : "";
  const diceDetail = [actDiceStr, injDiceStr ? `Inj ${injDiceStr}` : ""]
    .filter(Boolean)
    .join(" | ");
  const baseOutcome =
    tgtOutcome ?? fsPlan.combatLogEntry.actionOutcome ?? "Miss";
  const outcomeSummary = diceDetail
    ? `${baseOutcome} (${diceDetail})`
    : baseOutcome;

  const curRet = draft.units[retreatingUnitId];
  const haltedByDownOrOoa = Boolean(
    !curRet ||
      curRet.flags.includes("down") ||
      isUnitNonBlocking(curRet, ruleset.statusFlags)
  );
  const statusWord =
    !curRet || isUnitNonBlocking(curRet, ruleset.statusFlags)
      ? "Out of Action"
      : "Down";
  const haltedReason = haltedByDownOrOoa
    ? `[${ep.code}] Free Strike (${action.shortLabel}${
        diceDetail ? ` • ${diceDetail}` : ""
      }) took [${retreatingProfile.code}] ${statusWord} — Retreat halted & Activation ended.`
    : null;

  return {
    ok: true,
    haltedByDownOrOoa,
    haltedReason,
    outcomeSummary,
    action,
    plan: fsPlan,
  };
}

/**
 * Deterministically resolves on-retreat hooks (`Leech Grip` / `Lockjaw Bite`, Pride `Burning Shame`)
 * and sequential Free Strikes from all eligible enemies within `1"` (and LoS) of `retreatingUnitId`.
 * Mutates `draft` in place and halts immediately (leaving `retreatingUnitId` unmoved) if any strike
 * takes the retreating model `Down` or `Out of Action` (Rulebook pp. 9, 15, 18, 23, 27).
 */
export function executeRetreatFreeStrikes(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  retreatingUnitId: string;
  shadowWalkerActive?: boolean;
  rngFactory?: (salt: string) => () => number;
}): RetreatFreeStrikesResult {
  const { draft, ruleset, retreatingUnitId, shadowWalkerActive, rngFactory } =
    input;
  const retreatingProfile = findUnitProfile(draft, retreatingUnitId);
  const retreatingState = draft.units[retreatingUnitId];
  const empty: RetreatFreeStrikesResult = {
    exemptReason: null,
    onRetreatNotes: [],
    strikes: [],
    haltedByDownOrOoa: false,
    haltedReason: null,
    combatLogEntries: [],
    rollLogEntries: [],
  };
  if (
    !retreatingProfile ||
    !retreatingState ||
    isUnitNonBlocking(retreatingState, ruleset.statusFlags)
  ) {
    return empty;
  }

  // 1. Preserve on-retreat hooks before Free Strikes:
  //    - Black Grail / Great Hunger (`Leech Grip` +1 Blood, `Lockjaw Bite` +1 Infection)
  //    - High Cathedra of Pride (`Burning Shame` +1 Blessing to opponent)
  const onRetreatNotes = applyRetreatOnLeaveHooks(
    draft,
    ruleset,
    retreatingUnitId
  );

  // 2. Collect eligible Free Strike queue (honoring Disengage, Shadow-Walker, Grand Anchorite, Unstoppable, Elitist, Ammo Monk)
  const collected = collectEligibleRetreatFreeStrikes({
    state: draft,
    ruleset,
    retreatingUnitId,
    shadowWalkerActive,
  });
  if (collected.exemptReason) {
    return {
      ...empty,
      exemptReason: collected.exemptReason,
      onRetreatNotes,
    };
  }

  // 3. Sequentially resolve all queued Free Strikes
  const strikeSummaryByStriker = new Map<
    string,
    {
      strikerId: string;
      strikerCode: string;
      weaponLabel: string;
      swingsResolved: number;
      haltedRetreat: boolean;
      outcomes: string[];
    }
  >();
  const combatLogEntries: CombatLogEntry[] = [];
  const rollLogEntries: RollLogEntry[] = [];
  let haltedByDownOrOoa = false;
  let haltedReason: string | null = null;

  for (const item of collected.strikesQueue) {
    const rng = rngFactory
      ? rngFactory(`freestrike_${item.strikerId}_s${item.subAttackIndex}`)
      : Math.random;
    const res = resolveSingleRetreatFreeStrike({
      draft,
      ruleset,
      retreatingUnitId,
      strike: item,
      rng,
    });
    if (!res.ok || !res.plan) continue;

    if (res.plan.combatLogEntry) {
      combatLogEntries.push(res.plan.combatLogEntry);
    }
    if (res.plan.rollLogEntries.length > 0) {
      rollLogEntries.push(...res.plan.rollLogEntries);
    }

    let rec = strikeSummaryByStriker.get(item.strikerId);
    if (!rec) {
      rec = {
        strikerId: item.strikerId,
        strikerCode: item.strikerCode,
        weaponLabel: item.weaponLabel,
        swingsResolved: 0,
        haltedRetreat: false,
        outcomes: [],
      };
      strikeSummaryByStriker.set(item.strikerId, rec);
    }
    rec.swingsResolved += 1;
    rec.outcomes.push(res.outcomeSummary);
    if (res.haltedByDownOrOoa) {
      rec.haltedRetreat = true;
      haltedByDownOrOoa = true;
      haltedReason = res.haltedReason;
      break;
    }
  }

  const strikes: RetreatFreeStrikeStepSummary[] = [
    ...strikeSummaryByStriker.values(),
  ].map((r) => ({
    strikerId: r.strikerId,
    strikerCode: r.strikerCode,
    weaponLabel: r.weaponLabel,
    swingsResolved: r.swingsResolved,
    haltedRetreat: r.haltedRetreat,
    outcomeSummary: r.outcomes.join(", "),
  }));

  return {
    exemptReason: null,
    onRetreatNotes,
    strikes,
    haltedByDownOrOoa,
    haltedReason,
    combatLogEntries,
    rollLogEntries,
  };
}

