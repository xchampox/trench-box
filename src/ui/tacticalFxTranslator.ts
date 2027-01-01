/**
 * Tactical FX Intent Translator (`M7F.1` + `M7F.2a` + `M7F.2b`) — lives strictly OUTSIDE `src/engine/`.
 *
 * Inspects `prev -> next` MatchState diffs, `actionLog.at(-1)`, `combatLog`, `rollLog`,
 * multi-step `pendingReaction` stages, status flags, abilities/spells, and optional
 * transient staged-move 3D waypoints to emit 100% rules-agnostic `CanvasAnimationSpec[]`
 * descriptors for `BattlefieldCanvas` across all 22 tactical FX primitives.
 *
 * Zero MatchState fields; zero side effects outside the optional transient nonce tracker.
 */

import {
  getDefaultSpecDurationMs,
  type CanvasAnimationSpec,
  type FloatingCalloutTone,
  type Point3D,
} from "../engine/canvas/canvasAnimations";
import { getBaseRadiiInches, pointInPolygon } from "../engine/geometry";
import type {
  ActiveDragAllowanceMode,
  CombatLogEntry,
  MatchState,
  RulesetConstants,
  SerializedMatchAction,
  UnitProfile,
  UnitState,
} from "../engine/types";
import {
  FADED_STEALTH_FLAG,
  HIDDEN_STEALTH_FLAG,
} from "../rulesets/v1_0/factions/hereticLegionPassives";
import {
  CombatStep1FxNonceTracker,
  buildCombatSessionNonce,
  resolveScenarioMarkerTargetPos,
  translateCombatDeliveryFx,
} from "./combatDeliveryFx";
import { translateEconomySurvivabilityAndHazardFx } from "./economyHazardFx";

export {
  CombatStep1FxNonceTracker,
  buildCombatSessionNonce,
  resolveScenarioMarkerTargetPos,
};

export interface StagedMoveFxHint {
  unitId: string;
  mode: ActiveDragAllowanceMode;
  waypoints: readonly Point3D[];
  hasGapJump?: boolean;
  isDivingCharge?: boolean;
}

export interface TacticalActionFxHint {
  type?: string;
  unitId?: string;
  targetUnitId?: string;
  targetScenarioMarkerId?: string;
  actionKey?: string;
  actionId?: string;
  isTrample?: boolean;
  isTeleport?: boolean;
  isPull?: boolean;
  isLedgeFall?: boolean;
  deployedViaSpecialInfiltrator?: boolean;
  sinDonorUnitIds?: readonly string[];
  beamChainHop?: boolean;
  isHealOrCleanse?: boolean;
  isPerversionSnuff?: boolean;
  isDangerousTerrain?: boolean;
  isVolatileReaction?: boolean;
  isPinOrFear?: boolean;
}

export interface TacticalFxTransitionInput {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  stagedMoveHint?: StagedMoveFxHint | null;
  actionHint?: TacticalActionFxHint | null;
  combatFxTracker?: CombatStep1FxNonceTracker | null;
}

const MOVE_EPSILON = 0.05;
const SWAP_MATCH_EPSILON = 0.35;
const STEEP_LEDGE_DROP_INCHES = 1.5;
const DIVING_DROP_INCHES = 3.0;

const TELEPORT_SPELL_TOKENS = [
  "up_lefthandpath",
  "left_hand_path",
  "left-hand path",
  "up_lawofhell",
  "law_of_hell",
  "law of hell",
  "up_shadowwalker",
  "shadow_walker",
  "shadow-walker",
  "up_covetedposition",
  "coveted_position",
  "coveted position",
  "up_goeticportal",
  "goetic_portal",
  "goetic portal",
  "temporal_assassin_redeploy",
  "temporal_slipstream",
  "time_slip",
  "secret_paths_arrival",
  "mirage",
  "teleport",
  "blink",
] as const;

const PULL_ABILITY_TOKENS = [
  "tormentor",
  "light_of_samael",
  "lightofsamael",
  "light of samael",
  "chain",
  "yank",
  "dragged forwards",
] as const;

function findProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function getBaseRadiusInchesForUnit(
  state: MatchState,
  unitId: string
): number {
  const prof = findProfile(state, unitId);
  if (!prof) return 0.63;
  const { rx, ry } = getBaseRadiiInches(prof.base);
  return Math.max(0.4, (rx + ry) * 0.5);
}

function unitHasFly(profile: UnitProfile | undefined): boolean {
  if (!profile) return false;
  if (profile.fly) return true;
  return (profile.keywords ?? []).some((kw) => {
    const up = kw.trim().toUpperCase();
    return up === "FLY" || up === "FLYING";
  });
}

function unitIsInfiltrator(profile: UnitProfile | undefined): boolean {
  if (!profile) return false;
  return (profile.keywords ?? []).some(
    (kw) => kw.trim().toUpperCase() === "INFILTRATOR"
  );
}

function isUnitOoA(u: UnitState | undefined): boolean {
  return Boolean(u?.flags.includes("ooa"));
}

function isUnitDown(
  u: UnitState | undefined,
  ruleset: RulesetConstants
): boolean {
  if (!u || isUnitOoA(u)) return false;
  if (u.flags.includes("down")) return true;
  return ruleset.statusFlags.some(
    (f) => f.halvesHeight && u.flags.includes(f.id)
  );
}

function hasStealthFlag(u: UnitState | undefined): boolean {
  if (!u) return false;
  return (
    u.flags.includes(HIDDEN_STEALTH_FLAG) ||
    u.flags.includes(FADED_STEALTH_FLAG)
  );
}

function hasFortifyFlag(u: UnitState | undefined): boolean {
  if (!u) return false;
  return u.flags.includes("dug_in") || u.flags.includes("fortified");
}

function dist2D(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function toPoint3D(u: { x: number; y: number; z: number }): Point3D {
  return { x: u.x, y: u.y, z: u.z };
}

function getNewlyAppendedAction(
  prev: MatchState,
  next: MatchState
): SerializedMatchAction | null {
  const prevLen = prev.actionLog?.length ?? 0;
  const nextLog = next.actionLog;
  if (!nextLog || nextLog.length <= prevLen) return null;
  return nextLog[nextLog.length - 1] ?? null;
}

function getNewCombatLogs(
  prev: MatchState,
  next: MatchState
): CombatLogEntry[] {
  const nextLogs = next.combatLog ?? [];
  if (nextLogs.length === 0) return [];
  const prevTopId = prev.combatLog?.[0]?.id ?? null;
  const out: CombatLogEntry[] = [];
  for (const entry of nextLogs) {
    if (entry.id === prevTopId) break;
    out.push(entry);
  }
  return out;
}

function textMatchesAny(
  raw: string | undefined | null,
  tokens: readonly string[]
): boolean {
  if (!raw) return false;
  const low = raw.toLowerCase();
  return tokens.some((tok) => low.includes(tok));
}

function detectNewlyAddedSpells(prev: MatchState, next: MatchState): string[] {
  const prevSpells = new Set(prev.activeActivation?.spellsCastIds ?? []);
  const nextSpells = next.activeActivation?.spellsCastIds ?? [];
  return nextSpells.filter((id) => !prevSpells.has(id));
}

function isBulkBoardResetOrLoad(
  prev: MatchState,
  next: MatchState,
  lastAction: SerializedMatchAction | null
): boolean {
  if (
    prev.matchConfig?.seed !== undefined &&
    next.matchConfig?.seed !== undefined &&
    prev.matchConfig.seed !== next.matchConfig.seed
  ) {
    return true;
  }
  if (
    prev.matchConfig?.scenarioId !== next.matchConfig?.scenarioId &&
    Object.keys(next.units).length >= 2
  ) {
    return true;
  }
  const prevCount = Object.keys(prev.units).length;
  const nextCount = Object.keys(next.units).length;
  const isDeployAction =
    lastAction?.type === "deploy_unit" ||
    lastAction?.type === "deploy_reinforcement_unit" ||
    lastAction?.type === "auto_deploy_remaining" ||
    lastAction?.type === "auto_deploy_reinforcements";
  // Initial Instant Clash / Bench / Save load populates many units at once without a deploy packet
  if (prevCount === 0 && nextCount >= 3 && !isDeployAction) {
    return true;
  }
  return false;
}

function resolveChargeTargetWorld(
  prev: MatchState,
  next: MatchState,
  chargerId: string,
  endPos: Point3D,
  prevPos: Point3D,
  actionHint?: TacticalActionFxHint | null
): Point3D {
  const candidateIds: string[] = [];
  if (actionHint?.targetUnitId) candidateIds.push(actionHint.targetUnitId);
  if (next.activeActivation?.declaredChargeTargetId) {
    candidateIds.push(next.activeActivation.declaredChargeTargetId);
  }
  if (prev.activeActivation?.declaredChargeTargetId) {
    candidateIds.push(prev.activeActivation.declaredChargeTargetId);
  }
  for (const tid of next.activeActivation?.chargeTargetIds ?? []) {
    candidateIds.push(tid);
  }
  for (const tid of prev.activeActivation?.chargeTargetIds ?? []) {
    candidateIds.push(tid);
  }

  for (const tid of candidateIds) {
    const tu = next.units[tid] ?? prev.units[tid];
    if (tu && tid !== chargerId) {
      return toPoint3D(tu);
    }
  }

  // Fallback: closest opposing deployed unit within 2.5" of landing
  const chargerProf = findProfile(next, chargerId) ?? findProfile(prev, chargerId);
  if (chargerProf) {
    const oppSide = chargerProf.side === "south" ? "north" : "south";
    let bestU: UnitState | null = null;
    let bestD = 2.5;
    for (const ep of next.rosters[oppSide].profiles) {
      const eu = next.units[ep.id];
      if (!eu || isUnitOoA(eu)) continue;
      const d = dist2D(endPos, eu);
      if (d < bestD) {
        bestD = d;
        bestU = eu;
      }
    }
    if (bestU) return toPoint3D(bestU);
  }

  // Extrapolate slightly past landing along movement vector
  const dx = endPos.x - prevPos.x;
  const dy = endPos.y - prevPos.y;
  const len = Math.hypot(dx, dy);
  if (len > 1e-4) {
    return {
      x: endPos.x + (dx / len) * 0.75,
      y: endPos.y + (dy / len) * 0.75,
      z: endPos.z,
    };
  }
  return { x: endPos.x, y: endPos.y + 0.75, z: endPos.z };
}

function formatCombatLogSearchText(entry: CombatLogEntry): string {
  const targetNotes = (entry.targets ?? [])
    .map((t) => (t.notes ?? []).join(" "))
    .join(" ");
  return `${entry.weaponOrSpellLabel ?? ""} ${entry.targetLabel ?? ""} ${targetNotes}`;
}

function detectTrampleFx(
  prev: MatchState,
  next: MatchState,
  lastAction: SerializedMatchAction | null,
  newCombatLogs: readonly CombatLogEntry[],
  actionHint?: TacticalActionFxHint | null
): { actorId: string; from: Point3D; to: Point3D } | null {
  const newTriggers = (next.activeActivation?.appliedTriggers ?? []).filter(
    (t) => !(prev.activeActivation?.appliedTriggers ?? []).includes(t)
  );
  const trampleTriggerAdded = newTriggers.includes("special_action:trample");
  const trampleActionLog =
    (lastAction?.type === "declare_attack" &&
      typeof lastAction.actionKey === "string" &&
      lastAction.actionKey.toLowerCase().includes("trample")) ||
    (lastAction?.type === "unit_special_action" &&
      typeof lastAction.actionId === "string" &&
      lastAction.actionId.toLowerCase().includes("trample"));
  const trampleCombatLog = newCombatLogs.find((entry) =>
    formatCombatLogSearchText(entry).toLowerCase().includes("trample")
  );

  if (
    !actionHint?.isTrample &&
    !trampleTriggerAdded &&
    !trampleActionLog &&
    !trampleCombatLog
  ) {
    return null;
  }

  const actorId =
    actionHint?.unitId ??
    trampleCombatLog?.attackerId ??
    (typeof lastAction?.unitId === "string" ? lastAction.unitId : null) ??
    next.activeActivation?.unitId ??
    prev.activeActivation?.unitId ??
    null;
  if (!actorId) return null;

  const prevActor = prev.units[actorId];
  const nextActor = next.units[actorId];
  if (!prevActor && !nextActor) return null;

  const from = toPoint3D(prevActor ?? nextActor!);
  let to: Point3D | null = null;
  if (prevActor && nextActor && dist2D(prevActor, nextActor) > MOVE_EPSILON) {
    to = toPoint3D(nextActor);
  } else {
    const targetId =
      actionHint?.targetUnitId ??
      (typeof lastAction?.targetUnitId === "string"
        ? lastAction.targetUnitId
        : null);
    const tgtU = targetId ? next.units[targetId] ?? prev.units[targetId] : null;
    if (tgtU) {
      to = toPoint3D(tgtU);
    } else if (nextActor) {
      // Short forward wake along facing direction
      const rad = ((nextActor.rot - 90) * Math.PI) / 180;
      to = {
        x: nextActor.x + Math.cos(rad) * 1.2,
        y: nextActor.y - Math.sin(rad) * 1.2,
        z: nextActor.z,
      };
    }
  }
  if (!to) return null;
  return { actorId, from, to };
}

/**
 * Pure `prev -> next` tactical FX translator producing rules-agnostic `CanvasAnimationSpec[]`
 * across all 7 M7F.1 motion & posture primitives.
 */
export function translateMatchStateTransitionToFx(
  input: TacticalFxTransitionInput
): CanvasAnimationSpec[] {
  const { prev, next, ruleset, stagedMoveHint, actionHint, combatFxTracker } =
    input;
  const lastAction = getNewlyAppendedAction(prev, next);
  if (isBulkBoardResetOrLoad(prev, next, lastAction)) {
    combatFxTracker?.clear();
    return [];
  }

  const specs: CanvasAnimationSpec[] = [];
  const newCombatLogs = getNewCombatLogs(prev, next);
  const newSpells = detectNewlyAddedSpells(prev, next);

  // =========================================================================
  // M7F.2a Attack Delivery Primitives (8–15), Step-1 Nonce Dedup & Scatter Split
  // =========================================================================
  const delivery = translateCombatDeliveryFx({
    prev,
    next,
    ruleset,
    lastAction,
    newCombatLogs,
    actionHint,
    combatFxTracker,
  });
  for (const dSpec of delivery.specs) {
    specs.push(dSpec);
  }
  const reactionDelayMs = delivery.targetReactionDelayMs;
  const shouldDelayUnitReaction = (uid: string): boolean => {
    if (reactionDelayMs <= 0) return false;
    if (!delivery.attackerId) return true;
    return uid !== delivery.attackerId || delivery.isFumbleSelfHit;
  };

  // Gather all moved units present in both prev and next
  interface MovedUnitEntry {
    unitId: string;
    prevU: UnitState;
    nextU: UnitState;
    distXY: number;
    deltaZ: number;
  }
  const movedUnits: MovedUnitEntry[] = [];
  for (const [unitId, nextU] of Object.entries(next.units)) {
    const prevU = prev.units[unitId];
    if (!prevU) continue;
    const dXY = dist2D(prevU, nextU);
    const dZ = nextU.z - prevU.z;
    if (dXY > MOVE_EPSILON || Math.abs(dZ) > MOVE_EPSILON) {
      movedUnits.push({ unitId, prevU, nextU, distXY: dXY, deltaZ: dZ });
    }
  }

  const handledMovedIds = new Set<string>();

  // Determine the acting / voluntary moving unit ID (if any)
  const lastActionType = lastAction?.type ?? actionHint?.type ?? null;
  const lastActionUnitId =
    (typeof lastAction?.unitId === "string" ? lastAction.unitId : null) ??
    actionHint?.unitId ??
    null;
  const activeUnitId =
    stagedMoveHint?.unitId ??
    lastActionUnitId ??
    newCombatLogs[0]?.attackerId ??
    next.activeActivation?.unitId ??
    prev.activeActivation?.unitId ??
    null;

  // =========================================================================
  // Primitive 4: Void/Mirage Blink & Swap (`void_blink_swap`, ~220ms)
  // =========================================================================
  // 4a. Twin position swap detection (`A <-> B` in the same transition)
  for (let i = 0; i < movedUnits.length; i++) {
    const a = movedUnits[i];
    if (handledMovedIds.has(a.unitId)) continue;
    for (let j = i + 1; j < movedUnits.length; j++) {
      const b = movedUnits[j];
      if (handledMovedIds.has(b.unitId)) continue;
      const aToB = dist2D(a.prevU, b.nextU) <= SWAP_MATCH_EPSILON;
      const bToA = dist2D(b.prevU, a.nextU) <= SWAP_MATCH_EPSILON;
      if (aToB && bToA && a.distXY > SWAP_MATCH_EPSILON) {
        specs.push({
          kind: "void_blink_swap",
          unitId: a.unitId,
          from: toPoint3D(a.prevU),
          to: toPoint3D(a.nextU),
          partnerUnitId: b.unitId,
          partnerFrom: toPoint3D(b.prevU),
          partnerTo: toPoint3D(b.nextU),
          baseRadiusInches: getBaseRadiusInchesForUnit(next, a.unitId),
        });
        handledMovedIds.add(a.unitId);
        handledMovedIds.add(b.unitId);
        break;
      }
    }
  }

  const prevTopIntRule = String(
    prev.interruptStack?.[prev.interruptStack.length - 1]?.payload?.rule ?? ""
  );
  const isInterruptBlinkTransition =
    lastActionType === "resolve_interrupt" &&
    (prevTopIntRule === "temporal_assassin_redeploy" ||
      prevTopIntRule === "temporal_slipstream" ||
      prevTopIntRule === "time_slip" ||
      prevTopIntRule === "secret_paths_arrival");

  // 4b. Single-unit teleport/blink (`Left-Hand Path`, `Law of Hell`, `Shadow-Walker`, `Alamut Time Slip / Slipstream / Temporal Assassin`, `Forced Move: teleport`)
  const isTeleportTransition =
    lastActionType === "cast_left_hand_path" ||
    isInterruptBlinkTransition ||
    Boolean(actionHint?.isTeleport) ||
    newSpells.some((sid) => textMatchesAny(sid, TELEPORT_SPELL_TOKENS)) ||
    textMatchesAny(actionHint?.actionId, TELEPORT_SPELL_TOKENS) ||
    textMatchesAny(actionHint?.actionKey, TELEPORT_SPELL_TOKENS) ||
    (typeof lastAction?.actionId === "string" &&
      textMatchesAny(lastAction.actionId, TELEPORT_SPELL_TOKENS)) ||
    newCombatLogs.some((c) =>
      textMatchesAny(formatCombatLogSearchText(c), TELEPORT_SPELL_TOKENS)
    );

  if (isTeleportTransition) {
    const siphonSpec = specs.find((s) => s.kind === "sin_siphon");
    const teleportDelayMs = siphonSpec
      ? (siphonSpec.delayMs ?? 0) + getDefaultSpecDurationMs(siphonSpec)
      : 0;
    for (const m of movedUnits) {
      if (handledMovedIds.has(m.unitId)) continue;
      if (!activeUnitId || m.unitId === activeUnitId || movedUnits.length === 1) {
        specs.push({
          kind: "void_blink_swap",
          unitId: m.unitId,
          from: toPoint3D(m.prevU),
          to: toPoint3D(m.nextU),
          baseRadiusInches: getBaseRadiusInchesForUnit(next, m.unitId),
          ...(teleportDelayMs > 0 ? { delayMs: teleportDelayMs } : {}),
        });
        handledMovedIds.add(m.unitId);
      }
    }
  }

  // 4c. Law of Hell freed removal (unit removed from both units and roster profiles without OoA)
  for (const [unitId, prevU] of Object.entries(prev.units)) {
    if (next.units[unitId]) continue;
    if (isUnitOoA(prevU)) continue;
    const stillInRoster = Boolean(findProfile(next, unitId));
    if (!stillInRoster && findProfile(prev, unitId)) {
      specs.push({
        kind: "void_blink_swap",
        unitId,
        from: toPoint3D(prevU),
        to: toPoint3D(prevU),
        vanishOnly: true,
        baseRadiusInches: getBaseRadiusInchesForUnit(prev, unitId),
      });
    }
  }

  // =========================================================================
  // Primitive 2b: Trample Ground Wake (`impact_lunge`, variant: "trample_wake")
  // =========================================================================
  const trampleInfo = detectTrampleFx(
    prev,
    next,
    lastAction,
    newCombatLogs,
    actionHint
  );
  if (trampleInfo) {
    specs.push({
      kind: "impact_lunge",
      variant: "trample_wake",
      unitId: trampleInfo.actorId,
      from: trampleInfo.from,
      to: trampleInfo.to,
      baseRadiusInches: getBaseRadiusInchesForUnit(next, trampleInfo.actorId),
    });
  }

  // =========================================================================
  // Classify Remaining Moved Units: Primitives 3, 2a, 5, 1
  // =========================================================================
  const isLedgeFallAction =
    lastActionType === "resolve_ledge_fall" ||
    Boolean(actionHint?.isLedgeFall) ||
    prev.pendingReaction?.kind === "combat_ledge_fall";
  const isGapJumpReaction = prev.pendingReaction?.kind === "gap_jump_landing";
  const isAttackOrSpecialDisplacement =
    lastActionType === "declare_attack" ||
    lastActionType === "unit_special_action" ||
    lastActionType === "resolve_combat_post_damage" ||
    newCombatLogs.length > 0;
  const pullTextSignal =
    Boolean(actionHint?.isPull) ||
    (lastAction && "tormentorPullInches" in lastAction && Number(lastAction.tormentorPullInches ?? 0) > 0) ||
    textMatchesAny(actionHint?.actionKey, PULL_ABILITY_TOKENS) ||
    textMatchesAny(actionHint?.actionId, PULL_ABILITY_TOKENS) ||
    newCombatLogs.some((c) =>
      textMatchesAny(formatCombatLogSearchText(c), PULL_ABILITY_TOKENS)
    );

  for (const m of movedUnits) {
    if (handledMovedIds.has(m.unitId)) continue;

    const prof = findProfile(next, m.unitId) ?? findProfile(prev, m.unitId);
    const radiusInches = getBaseRadiusInchesForUnit(next, m.unitId);
    const prevPos = toPoint3D(m.prevU);
    const nextPos = toPoint3D(m.nextU);
    const dropInches = m.prevU.z - m.nextU.z;

    const isVoluntaryActor =
      stagedMoveHint?.unitId === m.unitId ||
      (lastActionType === "move_unit" && lastActionUnitId === m.unitId) ||
      (lastActionType === "cast_slavemaster" &&
        typeof lastAction?.yokeFiendId === "string" &&
        lastAction.yokeFiendId === m.unitId) ||
      (!isAttackOrSpecialDisplacement &&
        (activeUnitId === null || activeUnitId === m.unitId));

    const isChargeMove =
      stagedMoveHint?.mode === "charge" ||
      (lastActionType === "move_unit" &&
        lastAction?.mode === "charge" &&
        lastActionUnitId === m.unitId) ||
      (isVoluntaryActor &&
        (next.activeActivation?.unitId === m.unitId &&
          (next.activeActivation.movementSlot === "charge" ||
            prev.activeActivation?.activeDragMode === "charge" ||
            next.activeActivation.activeDragMode === "charge")));

    const isDivingCharge =
      Boolean(stagedMoveHint?.isDivingCharge) ||
      Boolean(
        next.activeActivation?.unitId === m.unitId &&
          next.activeActivation.divingChargeBonusPending &&
          !prev.activeActivation?.divingChargeBonusPending
      ) ||
      (isChargeMove && dropInches >= DIVING_DROP_INCHES - 1e-4);

    const isGapJump =
      Boolean(stagedMoveHint?.unitId === m.unitId && stagedMoveHint.hasGapJump) ||
      (isGapJumpReaction && prev.pendingReaction?.actorUnitId === m.unitId);

    // -----------------------------------------------------------------------
    // Primitive 3: Airborne Arc (`airborne_arc`, ~260ms)
    // -----------------------------------------------------------------------
    const isSteepDrop = dropInches >= STEEP_LEDGE_DROP_INCHES - 1e-4;
    const isLedgeFallForUnit =
      isLedgeFallAction &&
      (prev.pendingReaction?.targetUnitId === m.unitId ||
        prev.pendingReaction?.actorUnitId === m.unitId ||
        dropInches >= 0.5);
    const isFlyingVoluntaryMove = isVoluntaryActor && unitHasFly(prof);

    if (
      isLedgeFallForUnit ||
      isDivingCharge ||
      isGapJump ||
      isSteepDrop ||
      isFlyingVoluntaryMove
    ) {
      const heavyLanding = Boolean(
        isLedgeFallForUnit ||
          isDivingCharge ||
          isGapJumpReaction ||
          dropInches >= DIVING_DROP_INCHES - 1e-4
      );
      specs.push({
        kind: "airborne_arc",
        unitId: m.unitId,
        from: prevPos,
        to: nextPos,
        peakLiftPx: heavyLanding ? 26 : 18,
        heavyLanding,
        baseRadiusInches: radiusInches,
        ...(shouldDelayUnitReaction(m.unitId)
          ? { delayMs: reactionDelayMs }
          : {}),
      });
      handledMovedIds.add(m.unitId);
      continue;
    }

    // -----------------------------------------------------------------------
    // Primitive 5: Forced Skid & Chain-Yank (`forced_skid_yank`, ~220ms)
    // -----------------------------------------------------------------------
    const isForcedDisplacement =
      !isVoluntaryActor ||
      actionHint?.isPull !== undefined ||
      (isAttackOrSpecialDisplacement && m.unitId !== activeUnitId);

    if (isForcedDisplacement) {
      const actorId =
        activeUnitId && activeUnitId !== m.unitId
          ? activeUnitId
          : lastActionUnitId && lastActionUnitId !== m.unitId
          ? lastActionUnitId
          : null;
      const actorU = actorId ? next.units[actorId] ?? prev.units[actorId] : null;
      const actorWorld = actorU ? toPoint3D(actorU) : undefined;

      let mode: "pull" | "push" = "push";
      if (actionHint?.isPull === true || pullTextSignal) {
        mode = "pull";
      } else if (actionHint?.isPull === false) {
        mode = "push";
      } else if (actorWorld) {
        const beforeDist = dist2D(actorWorld, prevPos);
        const afterDist = dist2D(actorWorld, nextPos);
        if (afterDist < beforeDist - 0.05) {
          mode = "pull";
        }
      }

      specs.push({
        kind: "forced_skid_yank",
        unitId: m.unitId,
        mode,
        from: prevPos,
        to: nextPos,
        ...(actorWorld ? { actorWorld } : {}),
        baseRadiusInches: radiusInches,
        ...(shouldDelayUnitReaction(m.unitId)
          ? { delayMs: reactionDelayMs }
          : {}),
      });
      handledMovedIds.add(m.unitId);
      continue;
    }

    // Build 3D waypoints (staged waypoints if present, else [prevPos, nextPos])
    const waypoints: Point3D[] =
      stagedMoveHint &&
      stagedMoveHint.unitId === m.unitId &&
      stagedMoveHint.waypoints.length >= 2
        ? stagedMoveHint.waypoints.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z }))
        : [prevPos, nextPos];

    // -----------------------------------------------------------------------
    // Primitive 2a: Grounded Charge Impact Lunge (`impact_lunge`, "charge_bump")
    // -----------------------------------------------------------------------
    if (isChargeMove) {
      const targetWorld = resolveChargeTargetWorld(
        prev,
        next,
        m.unitId,
        nextPos,
        prevPos,
        actionHint
      );
      specs.push({
        kind: "impact_lunge",
        variant: "charge_bump",
        unitId: m.unitId,
        waypoints,
        targetWorld,
        baseRadiusInches: radiusInches,
      });
      handledMovedIds.add(m.unitId);
      continue;
    }

    // -----------------------------------------------------------------------
    // Primitive 1: Ground Slide (`ground_slide`, ~220ms)
    // -----------------------------------------------------------------------
    specs.push({
      kind: "ground_slide",
      unitId: m.unitId,
      waypoints,
      baseRadiusInches: radiusInches,
    });
    handledMovedIds.add(m.unitId);
  }

  // =========================================================================
  // Primitive 6: Stealth Veil & Dig-In Fortify (`stealth_fortify`, ~280ms)
  // =========================================================================
  for (const [unitId, nextU] of Object.entries(next.units)) {
    const prevU = prev.units[unitId];
    if (!prevU) continue;
    const radiusInches = getBaseRadiusInchesForUnit(next, unitId);
    const pos = toPoint3D(nextU);

    const prevStealth = hasStealthFlag(prevU);
    const nextStealth = hasStealthFlag(nextU);
    if (!prevStealth && nextStealth && !isUnitOoA(nextU)) {
      specs.push({
        kind: "stealth_fortify",
        unitId,
        worldPos: pos,
        variant: "stealth_veil",
        baseRadiusInches: radiusInches,
      });
    } else if (prevStealth && !nextStealth && !isUnitOoA(nextU)) {
      specs.push({
        kind: "stealth_fortify",
        unitId,
        worldPos: pos,
        variant: "stealth_break",
        baseRadiusInches: radiusInches,
      });
    }

    const prevFort = hasFortifyFlag(prevU);
    const nextFort = hasFortifyFlag(nextU);
    if (!prevFort && nextFort && !isUnitOoA(nextU)) {
      specs.push({
        kind: "stealth_fortify",
        unitId,
        worldPos: pos,
        variant: "fortify_ticks",
        baseRadiusInches: radiusInches,
      });
    }
  }

  // =========================================================================
  // Primitive 7: Posture & Presence (`posture_presence`)
  // =========================================================================
  // 7a. Down Shudder (`~240ms`) & 7b. Standalone World-Coord OoA Decal (`~400ms`)
  for (const [unitId, prevU] of Object.entries(prev.units)) {
    const nextU = next.units[unitId];
    const radiusInches = getBaseRadiusInchesForUnit(prev, unitId);
    const prof = findProfile(prev, unitId) ?? findProfile(next, unitId);
    const prevOoA = isUnitOoA(prevU);
    const nextOoA = isUnitOoA(nextU);

    if (!prevOoA && nextOoA) {
      // Independent world-coord OoA decal at (prev.x, prev.y, prev.z)
      // Carries `side` & `unitCode` so delayed fast-path kills hold a pre-impact token silhouette until startMs.
      specs.push({
        kind: "posture_presence",
        variant: "ooa_decal",
        worldPos: toPoint3D(prevU),
        unitRadiusInches: radiusInches,
        baseRadiusInches: radiusInches,
        ...(prof ? { side: prof.side, unitCode: prof.code } : {}),
        ...(shouldDelayUnitReaction(unitId)
          ? { delayMs: reactionDelayMs }
          : {}),
      });
      continue;
    }

    if (nextU && !nextOoA) {
      const prevDown = isUnitDown(prevU, ruleset);
      const nextDown = isUnitDown(nextU, ruleset);
      if (!prevDown && nextDown) {
        const atkU =
          delivery.attackerId && delivery.attackerId !== unitId
            ? prev.units[delivery.attackerId] ?? next.units[delivery.attackerId]
            : undefined;
        specs.push({
          kind: "posture_presence",
          variant: "down_shudder",
          unitId,
          worldPos: toPoint3D(nextU),
          ...(atkU ? { fromPos: toPoint3D(atkU) } : {}),
          unitRadiusInches: radiusInches,
          baseRadiusInches: radiusInches,
          ...(shouldDelayUnitReaction(unitId)
            ? { delayMs: reactionDelayMs }
            : {}),
        });
      }
    }
  }

  // 7c. Deployment & Stage-2 Infiltrator Unveil (`~280ms`)
  for (const [unitId, nextU] of Object.entries(next.units)) {
    if (prev.units[unitId]) continue;
    const prof = findProfile(next, unitId);
    const radiusInches = getBaseRadiusInchesForUnit(next, unitId);

    const ownDz = prof
      ? next.deploymentZones.find((d) => d.side === prof.side)
      : undefined;
    const insideOwnDz = Boolean(
      ownDz && pointInPolygon({ x: nextU.x, y: nextU.y }, ownDz.points)
    );
    const depBefore = prev.scenarioState?.deployment;
    const isSpecialInfilPacket =
      lastAction?.type === "deploy_unit" &&
      lastAction.unitId === unitId &&
      lastAction.useNormalFallback === false &&
      (depBefore?.wave === "infiltrator" || unitIsInfiltrator(prof));
    const isStage2InfilByPosition =
      depBefore?.wave === "infiltrator" &&
      unitIsInfiltrator(prof) &&
      !insideOwnDz;
    const isSpecialInfiltratorUnveil = Boolean(
      actionHint?.deployedViaSpecialInfiltrator ||
        isSpecialInfilPacket ||
        isStage2InfilByPosition
    );

    specs.push({
      kind: "posture_presence",
      variant: isSpecialInfiltratorUnveil ? "infiltrator_unveil" : "deploy_pulse",
      unitId,
      worldPos: toPoint3D(nextU),
      baseRadiusInches: radiusInches,
    });
  }

  // =========================================================================
  // M7F.2b Marker Economy, Survivability, Backlash & Scenario Hazards (16–22)
  // =========================================================================
  // When a MOVE / DASH / CHARGE commit triggers a marker delta (e.g. Pustulent Followers
  // placing +1 Infection on an adjacent enemy upon Dash arrival), sync delayMs to the
  // acting unit's in-flight motion duration so the burst & callout fire on touchdown.
  let moveArrivalDelayMs = 0;
  if (reactionDelayMs <= 0 && newCombatLogs.length === 0) {
    for (const sp of specs) {
      if (
        sp.kind === "ground_slide" ||
        sp.kind === "airborne_arc" ||
        (sp.kind === "impact_lunge" && sp.variant === "charge_bump")
      ) {
        moveArrivalDelayMs = Math.max(
          moveArrivalDelayMs,
          getDefaultSpecDurationMs(sp)
        );
      }
    }
  }
  const effectiveEconomyDelayMs =
    reactionDelayMs > 0 ? reactionDelayMs : moveArrivalDelayMs;

  const economyHazardSpecs = translateEconomySurvivabilityAndHazardFx({
    prev,
    next,
    ruleset,
    lastAction,
    newCombatLogs,
    deliveryArrivalMs: effectiveEconomyDelayMs,
    attackerId: delivery.attackerId,
    isFumbleSelfHit: delivery.isFumbleSelfHit,
    sinDonorUnitIds: delivery.sinDonorUnitIds,
    actionHint,
  });
  for (const eSpec of economyHazardSpecs) {
    specs.push(eSpec);
  }

  // =========================================================================
  // M7F.3 Compact Rising Grimdark Micro-Callouts (`floating_callout`, max 3/unit)
  // =========================================================================
  interface CalloutCandidate {
    entityKey: string;
    priority: number;
    x: number;
    y: number;
    z: number;
    label: string;
    tone: FloatingCalloutTone;
    unitRadiusInches: number;
    delayMs: number;
  }
  const calloutBuckets = new Map<string, CalloutCandidate[]>();
  const pushCallout = (cand: CalloutCandidate): void => {
    const list = calloutBuckets.get(cand.entityKey) ?? [];
    if (list.some((existing) => existing.tone === cand.tone)) return;
    list.push(cand);
    calloutBuckets.set(cand.entityKey, list);
  };
  const entityKeyForPoint = (pos: Point3D, unitId?: string): string =>
    unitId
      ? `u:${unitId}`
      : `p:${pos.x.toFixed(1)},${pos.y.toFixed(1)}`;
  const hasCombatFumbleForUnit = new Set<string>(
    newCombatLogs
      .filter((c) => c.actionOutcome === "FUMBLE")
      .map((c) => c.attackerId)
  );

  // Critical Hit callouts from newly committed combat logs
  for (const entry of newCombatLogs) {
    if (entry.actionOutcome !== "CRITICAL") continue;
    const critTargets =
      entry.targets.length > 0
        ? entry.targets.map((t) => t.unitId)
        : typeof lastAction?.targetUnitId === "string"
        ? [lastAction.targetUnitId]
        : actionHint?.targetUnitId
        ? [actionHint.targetUnitId]
        : [];
    for (const tid of critTargets) {
      const tu = next.units[tid] ?? prev.units[tid];
      if (!tu) continue;
      pushCallout({
        entityKey: entityKeyForPoint(tu, tid),
        priority: 4,
        x: tu.x,
        y: tu.y,
        z: tu.z,
        label: "⚔ CRIT",
        tone: "crit",
        unitRadiusInches: getBaseRadiusInchesForUnit(prev, tid),
        delayMs: shouldDelayUnitReaction(tid) ? reactionDelayMs : 0,
      });
    }
  }

  // Derive callouts from emitted reaction/economy/hazard specs (automatically inherits delayMs & disambiguation!)
  for (const sp of specs) {
    if (sp.kind === "posture_presence" && sp.variant === "ooa_decal") {
      // Try matching the unit that just transitioned to OoA at this coordinate so callouts stack cleanly
      let matchedUid: string | undefined;
      for (const [uid, prevU] of Object.entries(prev.units)) {
        if (!isUnitOoA(prevU) && isUnitOoA(next.units[uid])) {
          if (dist2D(prevU, sp.worldPos) <= 0.05) {
            matchedUid = uid;
            break;
          }
        }
      }
      pushCallout({
        entityKey: entityKeyForPoint(sp.worldPos, matchedUid),
        priority: 1,
        x: sp.worldPos.x,
        y: sp.worldPos.y,
        z: sp.worldPos.z,
        label: "☠ OOA",
        tone: "ooa",
        unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
        delayMs: sp.delayMs ?? 0,
      });
    } else if (sp.kind === "posture_presence" && sp.variant === "down_shudder") {
      pushCallout({
        entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
        priority: 5,
        x: sp.worldPos.x,
        y: sp.worldPos.y,
        z: sp.worldPos.z,
        label: "↓ DOWN",
        tone: "down",
        unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
        delayMs: sp.delayMs ?? 0,
      });
    } else if (sp.kind === "survivability_fx") {
      if (sp.variant === "tough_shatter") {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 2,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: "💔 TOUGH!",
          tone: "tough",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      } else {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 6,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: "🛡 ARMOUR",
          tone: "armour",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      }
    } else if (sp.kind === "blood_fx") {
      if (sp.variant === "bloodbath") {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 3,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: "🩸 BLOODBATH",
          tone: "bloodbath",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      } else {
        const gain = Math.max(1, Math.round(sp.intensity ?? 1));
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 7,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: `+${gain} 🩸`,
          tone: "blood",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      }
    } else if (sp.kind === "void_blink_swap" && !sp.vanishOnly) {
      const arrivalDelayMs = (sp.delayMs ?? 0) + 640;
      pushCallout({
        entityKey: entityKeyForPoint(sp.to, sp.unitId),
        priority: 4,
        x: sp.to.x,
        y: sp.to.y,
        z: sp.to.z,
        label: "✦ TELEPORT",
        tone: "teleport",
        unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
        delayMs: arrivalDelayMs,
      });
      if (sp.partnerUnitId && sp.partnerTo) {
        pushCallout({
          entityKey: entityKeyForPoint(sp.partnerTo, sp.partnerUnitId),
          priority: 4,
          x: sp.partnerTo.x,
          y: sp.partnerTo.y,
          z: sp.partnerTo.z,
          label: "✦ TELEPORT",
          tone: "teleport",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: arrivalDelayMs,
        });
      }
    } else if (sp.kind === "infection_fx") {
      const gain = Math.max(1, Math.round(sp.intensity ?? 1));
      pushCallout({
        entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
        priority: 8,
        x: sp.worldPos.x,
        y: sp.worldPos.y,
        z: sp.worldPos.z,
        label: `+${gain} ☣ INFECT`,
        tone: "infection",
        unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
        delayMs: sp.delayMs ?? 0,
      });
    } else if (sp.kind === "sin_fx") {
      const amt = Math.max(1, Math.round(sp.intensity ?? 1));
      if (sp.variant === "ember_gain") {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 9,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: `+${amt} 🔥 SIN`,
          tone: "sin",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      } else {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 9,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: `💨 -${amt} SIN`,
          tone: "sin_snuff",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      }
    } else if (sp.kind === "blessing_cleanse_fx") {
      if (sp.variant === "blessing_glint") {
        const amt = Math.max(1, Math.round(sp.intensity ?? 1));
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 10,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: `+${amt} ✦ BLESS`,
          tone: "blessing",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      } else {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 10,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: "✦ CLEANSE",
          tone: "cleanse",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      }
    } else if (sp.kind === "setback_backlash_fx") {
      if (sp.variant === "fumble_smoke") {
        const isFumble = Boolean(sp.unitId && hasCombatFumbleForUnit.has(sp.unitId));
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 11,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: isFumble ? "⚠ FUMBLE" : "⚠ FAIL",
          tone: "fumble",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      } else if (sp.variant === "iron_chain_pin") {
        pushCallout({
          entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
          priority: 12,
          x: sp.worldPos.x,
          y: sp.worldPos.y,
          z: sp.worldPos.z,
          label: "⛓ PINNED",
          tone: "fear",
          unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
          delayMs: sp.delayMs ?? 0,
        });
      }
    } else if (
      sp.kind === "scenario_hazard_fx" &&
      (sp.variant === "dangerous_terrain_sparks" ||
        sp.variant === "volatile_ichor_splash")
    ) {
      pushCallout({
        entityKey: entityKeyForPoint(sp.worldPos, sp.unitId),
        priority: 13,
        x: sp.worldPos.x,
        y: sp.worldPos.y,
        z: sp.worldPos.z,
        label: "⚠ HAZARD",
        tone: "hazard",
        unitRadiusInches: sp.unitRadiusInches ?? sp.baseRadiusInches ?? 0.63,
        delayMs: sp.delayMs ?? 0,
      });
    }
  }

  for (const list of calloutBuckets.values()) {
    list.sort((a, b) => a.priority - b.priority);
    const top = list.slice(0, 3);
    for (let idx = 0; idx < top.length; idx++) {
      const c = top[idx];
      specs.push({
        kind: "floating_callout",
        x: c.x,
        y: c.y,
        z: c.z,
        label: c.label,
        tone: c.tone,
        stackIndex: idx,
        unitRadiusInches: c.unitRadiusInches,
        ...(c.delayMs > 0 ? { delayMs: c.delayMs } : {}),
      });
    }
  }

  return specs;
}
