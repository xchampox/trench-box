/**
 * Marker Economy, Survivability, Backlash & Scenario Hazard FX Translator (`M7F.2b`).
 *
 * Lives strictly OUTSIDE `src/engine/` — inspects `prev -> next` MatchState marker/flag/
 * scenario diffs, `combatLog`, `rollLog`, `actionLog.at(-1)`, and `pendingReaction` to emit
 * 100% rules-agnostic `CanvasAnimationSpec[]` descriptors for Primitives 16–22.
 *
 * Strictly disambiguates:
 * - Goetic `sinDonors` / spell-casting Sin spends vs `Perversion of God's Laws` Sin snuff-out.
 * - Offensive Blood/Infection dice & `Bloodbath` spends vs genuine heal/cleanse/absorb motes.
 * - Impact arrival timing (`delayMs = deliveryArrivalMs` on fast-path attacks vs `0` after
 *   Step-1 nonce consumption or on non-projectile triggers).
 *
 * Zero `MatchState` fields; zero side effects.
 */

import type {
  CanvasAnimationSpec,
  Point3D,
} from "../engine/canvas/canvasAnimations";
import { getBaseRadiiInches } from "../engine/geometry";
import type {
  CombatLogEntry,
  MatchState,
  RollLogEntry,
  RulesetConstants,
  SerializedMatchAction,
  UnitProfile,
  UnitState,
} from "../engine/types";

export interface EconomyHazardActionFxHint {
  type?: string;
  unitId?: string;
  targetUnitId?: string;
  targetScenarioMarkerId?: string;
  actionId?: string;
  sinDonorUnitIds?: readonly string[];
  isHealOrCleanse?: boolean;
  isPerversionSnuff?: boolean;
  isDangerousTerrain?: boolean;
  isVolatileReaction?: boolean;
  isPinOrFear?: boolean;
}

export interface EconomyHazardTranslationInput {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  lastAction: SerializedMatchAction | null;
  newCombatLogs: readonly CombatLogEntry[];
  deliveryArrivalMs: number;
  attackerId: string | null;
  isFumbleSelfHit: boolean;
  sinDonorUnitIds: readonly string[];
  actionHint?: EconomyHazardActionFxHint | null;
}

const HEAL_CLEANSE_ACTION_IDS = new Set<string>([
  "treat",
  "school_of_medicine",
  "laying_on_of_hands",
  "arise_and_be_healed",
  "purifying_rite",
  "ilm_al_mizan",
  "gift_of_the_sacrament",
  "blessed_psalm",
  "parasite_host",
  "infected_proboscis",
  "absorb",
  "eater_of_the_dead",
]);

const OFFENSIVE_SPEND_ACTION_IDS = new Set<string>([
  "command_bereaved",
  "break_vessel",
]);

const SCENARIO_FLARE_ACTION_IDS = new Set<string>([
  "scenario_take_sample",
  "scenario_trade_samples",
  "scenario_steal_samples",
  "scenario_secure_samples",
  "scenario_claim_reliquary",
]);

const HEAL_CLEANSE_NOTE_RE =
  /\b(parasite host|infected proboscis|absorb|eater of the dead|treat\b|medi-kit|school of medicine|laying on of hands|arise and be healed|purifying rite|gift of the sacrament|ilm al-m|cleanse|heal(?:ed|s|ing)?|regenerat)/i;

const SELF_SACRIFICE_NOTE_RE =
  /\b(self sacrifice|viscera cannon|holy diesel|blood magic|break vessel|overcharge|self-inflicted|sacrific)/i;

const THORNS_BACKLASH_NOTE_RE =
  /\b(plague-ridden flesh|infested carcasses|thorns|backlash|retaliat|contagion|acidic blood|barbed)/i;

const SIPHON_RETURN_NOTE_RE =
  /\b(infected proboscis|absorb\b|parasite host|eater of the dead|siphon)/i;

const PIN_FEAR_NOTE_RE =
  /\b(kneel before me|pinned|pin\b|stand-up lock|cannot stand up|shell-shocked|fear\b|suppressed)\b/i;

const IGNORE_FEAR_RE = /\b(ignore(?:s|d)?\s+fear|immune\s+to\s+fear)\b/i;

const RISKY_ROLL_LABEL_RE =
  /\b(dash|climb|jump|diving|taedium|risky|hide|fade|away serpents|arise and be healed|purifying rite|laying on of hands|treat\b|school of medicine|ilm al-m|dangerous)\b/i;

const DANGEROUS_TERRAIN_LABEL_RE = /•\s*dangerous\b|dangerous terrain/i;

const VOLATILE_REACTION_LABEL_RE = /volatile reaction|ichor pit/i;

const PIN_SUPPRESSION_FLAGS = [
  "pinned",
  "fear_pinned",
  "kneel_pinned",
  "shell_shocked",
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

function getAllProfiles(state: MatchState): UnitProfile[] {
  return [...state.rosters.south.profiles, ...state.rosters.north.profiles];
}

function getBaseRadiusInches(state: MatchState, unitId: string): number {
  const prof = findProfile(state, unitId);
  if (!prof) return 0.63;
  const { rx, ry } = getBaseRadiiInches(prof.base);
  return Math.max(0.4, (rx + ry) * 0.5);
}

function toPoint3D(u: { x: number; y: number; z?: number }): Point3D {
  return { x: u.x, y: u.y, z: u.z ?? 0 };
}

function unitHasDemonic(profile: UnitProfile | undefined): boolean {
  if (!profile) return false;
  return (profile.keywords ?? []).some(
    (k) => k.trim().toUpperCase() === "DEMONIC"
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

function isUnitToughSpent(u: UnitState | undefined): boolean {
  if (!u) return false;
  if (u.flags.includes("tough_spent") || u.flags.includes("tough_used")) {
    return true;
  }
  return Boolean((u as { toughUsed?: boolean }).toughUsed);
}

function getNewRollLogs(prev: MatchState, next: MatchState): RollLogEntry[] {
  const nextLogs = next.rollLog ?? [];
  if (nextLogs.length === 0) return [];
  const prevTopId = prev.rollLog?.[0]?.id ?? null;
  const out: RollLogEntry[] = [];
  for (const entry of nextLogs) {
    if (entry.id === prevTopId) break;
    out.push(entry);
  }
  return out;
}

function resolveUnitIdFromActorLabel(
  state: MatchState,
  actorLabel: string
): string | null {
  const codeMatch = actorLabel.match(/\[([^\]]+)\]/);
  const profiles = getAllProfiles(state);
  if (codeMatch) {
    const codeNorm = codeMatch[1].trim().toLowerCase();
    const byCode = profiles.find(
      (p) => p.code.trim().toLowerCase() === codeNorm
    );
    if (byCode) return byCode.id;
  }
  const low = actorLabel.toLowerCase();
  const byName = profiles.find((p) => low.includes(p.name.trim().toLowerCase()));
  return byName?.id ?? null;
}

function getEffectiveActionId(
  prev: MatchState,
  lastAction: SerializedMatchAction | null,
  actionHint?: EconomyHazardActionFxHint | null
): string | null {
  const raw =
    (typeof lastAction?.actionId === "string" ? lastAction.actionId : null) ??
    actionHint?.actionId ??
    (prev.pendingReaction?.kind === "special_action_choice" &&
    typeof prev.pendingReaction.payload?.actionId === "string"
      ? prev.pendingReaction.payload.actionId
      : null);
  return raw ? raw.trim().toLowerCase() : null;
}

function isVolatileCombatLogEntry(entry: CombatLogEntry): boolean {
  return (
    VOLATILE_REACTION_LABEL_RE.test(entry.weaponOrSpellLabel ?? "") ||
    VOLATILE_REACTION_LABEL_RE.test(entry.attackerLabel ?? "")
  );
}

function extractExplicitSinDeductionIds(
  lastAction: SerializedMatchAction | null
): string[] {
  const out: string[] = [];
  if (!lastAction) return out;
  const raw = lastAction.sinDeductions;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { unitId?: unknown }).unitId === "string"
      ) {
        out.push((item as { unitId: string }).unitId);
      }
    }
  }
  return out;
}

export function translateEconomySurvivabilityAndHazardFx(
  input: EconomyHazardTranslationInput
): CanvasAnimationSpec[] {
  const {
    prev,
    next,
    ruleset,
    lastAction,
    newCombatLogs,
    deliveryArrivalMs,
    attackerId,
    isFumbleSelfHit,
    sinDonorUnitIds,
    actionHint,
  } = input;

  const specs: CanvasAnimationSpec[] = [];
  const newRollLogs = getNewRollLogs(prev, next);
  const lastActionType = lastAction?.type ?? actionHint?.type ?? null;
  const actionId = getEffectiveActionId(prev, lastAction, actionHint);
  const prevTriggers = new Set(prev.activeActivation?.appliedTriggers ?? []);
  const newTriggers = (next.activeActivation?.appliedTriggers ?? []).filter(
    (t) => !prevTriggers.has(t)
  );
  const activeUnitId =
    (typeof lastAction?.unitId === "string" ? lastAction.unitId : null) ??
    actionHint?.unitId ??
    attackerId ??
    next.activeActivation?.unitId ??
    prev.activeActivation?.unitId ??
    null;

  const shouldDelayTargetImpact = (uid: string): boolean => {
    if (deliveryArrivalMs <= 0) return false;
    if (!attackerId) return true;
    return uid !== attackerId || isFumbleSelfHit;
  };
  const impactDelayFor = (uid: string): number =>
    shouldDelayTargetImpact(uid) ? deliveryArrivalMs : 0;
  const withDelay = (ms: number): { delayMs?: number } =>
    ms > 0 ? { delayMs: ms } : {};

  // Collect all Sin donor / spell-caster spender unit IDs so they NEVER trigger `perversion_snuff`
  const excludedSinSpenderIds = new Set<string>(sinDonorUnitIds);
  for (const did of actionHint?.sinDonorUnitIds ?? []) {
    excludedSinSpenderIds.add(did);
  }
  for (const did of extractExplicitSinDeductionIds(lastAction)) {
    excludedSinSpenderIds.add(did);
  }
  const hasSpellOrOccultAction =
    newCombatLogs.some((c) => c.kind === "spell" && !isVolatileCombatLogEntry(c)) ||
    lastActionType === "cast_left_hand_path" ||
    lastActionType === "cast_slavemaster" ||
    actionId === "price_of_greed" ||
    actionId === "break_vessel" ||
    actionId === "blood_frenzy" ||
    Boolean(
      (lastAction?.toggles as { useBloodMagic?: boolean } | undefined)
        ?.useBloodMagic
    );
  if (hasSpellOrOccultAction && activeUnitId) {
    excludedSinSpenderIds.add(activeUnitId);
    // Any friendly unit whose Sin dropped during a spell/Blood Magic transition is a Goetic donor
    const actorProf =
      findProfile(prev, activeUnitId) ?? findProfile(next, activeUnitId);
    if (actorProf) {
      for (const [uid, prevU] of Object.entries(prev.units)) {
        const nextU = next.units[uid];
        if (!nextU) continue;
        if ((nextU.markers.sin ?? 0) < (prevU.markers.sin ?? 0)) {
          const p = findProfile(prev, uid) ?? findProfile(next, uid);
          if (p && p.side === actorProf.side) {
            excludedSinSpenderIds.add(uid);
          }
        }
      }
    }
  }

  // Index combat log target records by unitId
  interface TargetCombatRecord {
    entry: CombatLogEntry;
    target: CombatLogEntry["targets"][number];
  }
  const combatTargetRecords = new Map<string, TargetCombatRecord[]>();
  const allCombatNotes: string[] = [];
  for (const entry of newCombatLogs) {
    for (const t of entry.targets) {
      const list = combatTargetRecords.get(t.unitId) ?? [];
      list.push({ entry, target: t });
      combatTargetRecords.set(t.unitId, list);
      for (const n of t.notes ?? []) {
        allCombatNotes.push(n);
      }
    }
  }

  // Detect Bloodbath victims & Bloodbath spent counts
  const bloodbathUnits = new Map<
    string,
    { intensity: number; fromPos?: Point3D }
  >();
  for (const entry of newCombatLogs) {
    const atkU = prev.units[entry.attackerId] ?? next.units[entry.attackerId];
    const fromPos = atkU ? toPoint3D(atkU) : undefined;
    for (const t of entry.targets) {
      const prevU = prev.units[t.unitId];
      const nextU = next.units[t.unitId];
      const markerDrop =
        prevU && nextU
          ? Math.max(0, (prevU.markers.blood ?? 0) - (nextU.markers.blood ?? 0)) +
            Math.max(
              0,
              (prevU.markers.infection ?? 0) - (nextU.markers.infection ?? 0)
            )
          : 0;
      const isBb =
        Boolean(t.usedBloodbath) ||
        (t.injuryPoolDesc ?? "").toLowerCase().includes("bloodbath") ||
        (t.notes ?? []).some((n) => /\bbloodbath\b/i.test(n));
      if (isBb) {
        const intensity = Math.max(
          3,
          Math.min(6, Math.max(t.bloodSpent ?? 0, markerDrop, 3))
        );
        bloodbathUnits.set(t.unitId, { intensity, fromPos });
      }
    }
  }
  for (const r of newRollLogs) {
    if (r.mode === "bloodbath") {
      const uid = resolveUnitIdFromActorLabel(next, r.actorLabel);
      if (uid && !bloodbathUnits.has(uid)) {
        const prevU = prev.units[uid];
        const nextU = next.units[uid];
        const drop =
          prevU && nextU
            ? Math.max(
                0,
                (prevU.markers.blood ?? 0) - (nextU.markers.blood ?? 0)
              )
            : 3;
        bloodbathUnits.set(uid, {
          intensity: Math.max(3, Math.min(6, drop || 3)),
        });
      }
    }
  }

  // Identify offensive Blood/Infection spends so they NEVER false-trigger `cleanse_motes`
  const offensivelySpentMarkerUnits = new Set<string>();
  for (const uid of bloodbathUnits.keys()) {
    offensivelySpentMarkerUnits.add(uid);
  }
  for (const [uid, recs] of combatTargetRecords.entries()) {
    for (const { target } of recs) {
      if ((target.bloodSpent ?? 0) > 0 || target.usedBloodbath) {
        offensivelySpentMarkerUnits.add(uid);
      }
    }
  }

  const isHealCleanseTransition = (uid: string): boolean => {
    if (offensivelySpentMarkerUnits.has(uid)) return false;
    if (actionId && OFFENSIVE_SPEND_ACTION_IDS.has(actionId)) return false;
    if (actionHint?.isHealOrCleanse) return true;
    if (actionId && HEAL_CLEANSE_ACTION_IDS.has(actionId)) return true;
    if (
      lastActionType === "resolve_combat_post_damage" ||
      prev.pendingReaction?.kind === "combat_post_damage"
    ) {
      // Step 3 Parasite Host removes Blood/Infection from attacker
      return true;
    }
    if (
      newTriggers.some((tr) =>
        /\b(treat|heal|cleanse|purifying|laying_on_of_hands|arise_and_be_healed|school_of_medicine|ilm_al_mizan|gift_of_the_sacrament|parasite_host|regenerat)/i.test(
          tr
        )
      )
    ) {
      return true;
    }
    // Check combat notes for Parasite Host / Infected Proboscis / Absorb / Eater of the Dead
    if (allCombatNotes.some((n) => HEAL_CLEANSE_NOTE_RE.test(n))) {
      // Ensure this unit is NOT an opponent whose markers were spent for -1D/+1D
      const isTargetOfNonHealSpend = combatTargetRecords
        .get(uid)
        ?.some((r) => (r.target.bloodSpent ?? 0) > 0 || r.target.usedBloodbath);
      if (!isTargetOfNonHealSpend) {
        return true;
      }
    }
    return false;
  };

  // =========================================================================
  // Primitives 16–20: Per-Unit Marker Economy & Survivability State Diffs
  // =========================================================================
  const toughShatteredUnits = new Set<string>();
  const armourDeflectedUnits = new Set<string>();
  const cleansedUnits = new Set<string>();

  for (const [unitId, prevU] of Object.entries(prev.units)) {
    const nextU = next.units[unitId];
    const effectiveU = nextU ?? prevU;
    const worldPos = toPoint3D(effectiveU);
    const baseRadiusInches = getBaseRadiusInches(prev, unitId);
    const prof = findProfile(prev, unitId) ?? findProfile(next, unitId);
    const delayMs = impactDelayFor(unitId);

    const prevBlood = prevU.markers.blood ?? 0;
    const nextBlood = nextU ? nextU.markers.blood ?? 0 : prevBlood;
    const prevInf = prevU.markers.infection ?? 0;
    const nextInf = nextU ? nextU.markers.infection ?? 0 : prevInf;
    const prevSin = prevU.markers.sin ?? 0;
    const nextSin = nextU ? nextU.markers.sin ?? 0 : prevSin;
    const prevBless = prevU.markers.blessing ?? 0;
    const nextBless = nextU ? nextU.markers.blessing ?? 0 : prevBless;

    const targetRecs = combatTargetRecords.get(unitId) ?? [];
    const primaryAtkPos = (() => {
      const aid = targetRecs[0]?.entry.attackerId ?? attackerId;
      if (!aid || aid === unitId) return undefined;
      const au = prev.units[aid] ?? next.units[aid];
      return au ? toPoint3D(au) : undefined;
    })();

    // Track which marker kinds already got a full FX burst on this unit so any
    // remaining marker count changes (e.g. spends/decreases `[4] -> [1]`) still pop the rim badge!
    const poppedMarkerKinds = new Set<"blood" | "infection" | "sin" | "blessing">();

    // -----------------------------------------------------------------------
    // Primitive 16: Blood Splatter & 3–6 Bloodbath Burst (`blood_fx`)
    // -----------------------------------------------------------------------
    const bbInfo = bloodbathUnits.get(unitId);
    if (bbInfo) {
      poppedMarkerKinds.add("blood");
      specs.push({
        kind: "blood_fx",
        variant: "bloodbath",
        unitId,
        worldPos,
        intensity: bbInfo.intensity,
        ...(bbInfo.fromPos ?? primaryAtkPos
          ? { fromPos: bbInfo.fromPos ?? primaryAtkPos }
          : {}),
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(delayMs),
      });
    } else if (nextBlood > prevBlood) {
      poppedMarkerKinds.add("blood");
      specs.push({
        kind: "blood_fx",
        variant: "splatter",
        unitId,
        worldPos,
        intensity: nextBlood - prevBlood,
        ...(primaryAtkPos ? { fromPos: primaryAtkPos } : {}),
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(delayMs),
      });
    }

    // -----------------------------------------------------------------------
    // Primitive 17: Infection Spore Puff & Putrid Drip (`infection_fx`)
    // -----------------------------------------------------------------------
    if (nextInf > prevInf) {
      poppedMarkerKinds.add("infection");
      specs.push({
        kind: "infection_fx",
        unitId,
        worldPos,
        intensity: nextInf - prevInf,
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(delayMs),
      });
    }

    // -----------------------------------------------------------------------
    // Primitive 18: Sin Ember & Perversion of God's Laws Gray Snuff (`sin_fx`)
    // -----------------------------------------------------------------------
    if (nextSin > prevSin) {
      poppedMarkerKinds.add("sin");
      specs.push({
        kind: "sin_fx",
        variant: "ember_gain",
        unitId,
        worldPos,
        intensity: nextSin - prevSin,
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(targetRecs.length > 0 || !attackerId ? delayMs : 0),
      });
    } else if (nextSin < prevSin) {
      const explicitPerversion =
        Boolean(actionHint?.isPerversionSnuff) ||
        targetRecs.some(
          (r) =>
            (r.target.sinStrippedByOpponent ?? 0) > 0 ||
            (r.target.notes ?? []).some((n) => /\bperversion\b/i.test(n))
        );
      const demonicVictimUnderAttack =
        !excludedSinSpenderIds.has(unitId) &&
        unitHasDemonic(prof) &&
        (targetRecs.length > 0 ||
          (lastActionType === "declare_attack" && unitId !== attackerId) ||
          lastActionType === "resolve_combat_pre_injury");
      if (explicitPerversion || demonicVictimUnderAttack) {
        poppedMarkerKinds.add("sin");
        specs.push({
          kind: "sin_fx",
          variant: "perversion_snuff",
          unitId,
          worldPos,
          intensity: prevSin - nextSin,
          unitRadiusInches: baseRadiusInches,
          baseRadiusInches,
          ...withDelay(delayMs),
        });
      }
    }

    // -----------------------------------------------------------------------
    // Primitive 19: Blessing Glint & Heal / Cleanse Motes (`blessing_cleanse_fx`)
    // -----------------------------------------------------------------------
    if (nextBless > prevBless) {
      poppedMarkerKinds.add("blessing");
      specs.push({
        kind: "blessing_cleanse_fx",
        variant: "blessing_glint",
        unitId,
        worldPos,
        intensity: nextBless - prevBless,
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(!attackerId ? delayMs : 0),
      });
    }
    const lostBloodOrInf = nextBlood < prevBlood || nextInf < prevInf;
    if (lostBloodOrInf && isHealCleanseTransition(unitId)) {
      const totalCleansed =
        Math.max(0, prevBlood - nextBlood) + Math.max(0, prevInf - nextInf);
      cleansedUnits.add(unitId);
      specs.push({
        kind: "blessing_cleanse_fx",
        variant: "cleanse_motes",
        unitId,
        worldPos,
        intensity: Math.max(1, totalCleansed),
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(
          newCombatLogs.length > 0 && deliveryArrivalMs > 0
            ? deliveryArrivalMs
            : 0
        ),
      });
    }

    // Emit lightweight marker_badge_pop for any marker count change (`!=`) not already covered above
    const markerPairs: Array<["blood" | "infection" | "sin" | "blessing", number, number]> = [
      ["blood", prevBlood, nextBlood],
      ["infection", prevInf, nextInf],
      ["sin", prevSin, nextSin],
      ["blessing", prevBless, nextBless],
    ];
    for (const [mKind, beforeVal, afterVal] of markerPairs) {
      if (beforeVal !== afterVal && !poppedMarkerKinds.has(mKind)) {
        specs.push({
          kind: "marker_badge_pop",
          unitId,
          markerKind: mKind,
          ...withDelay(
            mKind === "sin" && excludedSinSpenderIds.has(unitId) ? 0 : delayMs
          ),
        });
      }
    }

    // -----------------------------------------------------------------------
    // Primitive 20b: TOUGH Shatter Shield Burst (`survivability_fx`, "tough_shatter")
    // -----------------------------------------------------------------------
    const prevTough = isUnitToughSpent(prevU);
    const nextTough = isUnitToughSpent(nextU);
    if (!prevTough && nextTough) {
      toughShatteredUnits.add(unitId);
      specs.push({
        kind: "survivability_fx",
        variant: "tough_shatter",
        unitId,
        worldPos,
        ...(primaryAtkPos ? { fromPos: primaryAtkPos } : {}),
        unitRadiusInches: baseRadiusInches,
        baseRadiusInches,
        ...withDelay(delayMs),
      });
    }
  }

  // -------------------------------------------------------------------------
  // Primitive 20a: No Effect Armour Deflect Clang (`survivability_fx`, "armour_deflect")
  // -------------------------------------------------------------------------
  for (const entry of newCombatLogs) {
    if (entry.actionOutcome === "FAIL" || entry.actionOutcome === "FUMBLE") {
      continue;
    }
    const atkU = prev.units[entry.attackerId] ?? next.units[entry.attackerId];
    const fromPos = atkU ? toPoint3D(atkU) : undefined;
    for (const t of entry.targets) {
      if (armourDeflectedUnits.has(t.unitId)) continue;
      if (String(t.outcome).toUpperCase() !== "NO_EFFECT") continue;
      const prevU = prev.units[t.unitId];
      const nextU = next.units[t.unitId];
      if (!prevU && !nextU) continue;
      const becameDown =
        !isUnitDown(prevU, ruleset) && isUnitDown(nextU, ruleset);
      const becameOoA = !isUnitOoA(prevU) && isUnitOoA(nextU);
      const poppedTough = toughShatteredUnits.has(t.unitId);
      if (becameDown || becameOoA || poppedTough) continue;

      const tgtRadius = getBaseRadiusInches(prev, t.unitId);
      armourDeflectedUnits.add(t.unitId);
      specs.push({
        kind: "survivability_fx",
        variant: "armour_deflect",
        unitId: t.unitId,
        worldPos: toPoint3D(nextU ?? prevU!),
        ...(fromPos ? { fromPos } : {}),
        unitRadiusInches: tgtRadius,
        baseRadiusInches: tgtRadius,
        ...withDelay(impactDelayFor(t.unitId)),
      });
    }
  }

  // =========================================================================
  // Primitive 21: FUMBLE/Risky-Fail Smoke, FEAR/Kneel Pin & Backlash Arc
  // =========================================================================
  const fumbleSmokeUnits = new Set<string>();
  const emitFumbleSmoke = (uid: string | null): void => {
    if (!uid || fumbleSmokeUnits.has(uid)) return;
    const u = next.units[uid] ?? prev.units[uid];
    if (!u) return;
    fumbleSmokeUnits.add(uid);
    specs.push({
      kind: "setback_backlash_fx",
      variant: "fumble_smoke",
      unitId: uid,
      worldPos: toPoint3D(u),
      baseRadiusInches: getBaseRadiusInches(next, uid),
    });
  };

  // 21a-1. Combat FUMBLE or failed Risky Combat Roll
  for (const entry of newCombatLogs) {
    if (entry.actionOutcome === "FUMBLE") {
      emitFumbleSmoke(entry.attackerId);
    } else if (
      entry.actionOutcome === "FAIL" &&
      (entry.wasRiskyRoll ||
        /\brisky\b/i.test(entry.activationEndedReason ?? ""))
    ) {
      emitFumbleSmoke(entry.attackerId);
    }
  }
  // 21a-2. Failed Dash / Risky activation end
  if (
    !prev.activeActivation?.dashFailedEndPending &&
    next.activeActivation?.dashFailedEndPending
  ) {
    emitFumbleSmoke(next.activeActivation.unitId);
  }
  if (
    lastActionType === "attempt_dash" &&
    ((next.activeActivation?.dashAttempted &&
      !next.activeActivation?.dashPassed) ||
      newRollLogs.some((r) => r.mode === "action" && r.outcome === "FAIL"))
  ) {
    emitFumbleSmoke(activeUnitId);
  }
  // 21a-3. Failed Risky stunt / Taedium / special action rolls from rollLog
  const taediumConsumed = Boolean(
    prev.activeActivation?.taediumRiskyPending &&
      !next.activeActivation?.taediumRiskyPending
  );
  for (const r of newRollLogs) {
    if (r.mode !== "action" || r.outcome !== "FAIL") continue;
    // Kneel Before Me is an involuntary defensive check, not a Risky action misfire
    if (/kneel before me/i.test(r.actorLabel)) continue;
    const isRiskyRollLog =
      RISKY_ROLL_LABEL_RE.test(r.actorLabel) ||
      taediumConsumed ||
      lastActionType === "resolve_stunt" ||
      lastActionType === "unit_special_action";
    if (isRiskyRollLog) {
      emitFumbleSmoke(resolveUnitIdFromActorLabel(next, r.actorLabel) ?? activeUnitId);
    }
  }

  // 21b. FEAR / Kneel Before Me Iron-Chain Pin (`iron_chain_pin`)
  const pinnedUnits = new Set<string>();
  const emitIronChainPin = (uid: string | null, delayMs = 0): void => {
    if (!uid || pinnedUnits.has(uid)) return;
    const u = next.units[uid] ?? prev.units[uid];
    if (!u) return;
    pinnedUnits.add(uid);
    specs.push({
      kind: "setback_backlash_fx",
      variant: "iron_chain_pin",
      unitId: uid,
      worldPos: toPoint3D(u),
      baseRadiusInches: getBaseRadiusInches(next, uid),
      ...withDelay(delayMs),
    });
  };

  // Kneel Before Me rollLog FAIL
  for (const r of newRollLogs) {
    if (/kneel before me/i.test(r.actorLabel) && r.outcome === "FAIL") {
      emitIronChainPin(
        resolveUnitIdFromActorLabel(next, r.actorLabel) ?? activeUnitId,
        0
      );
    }
  }
  // Newly gained pin/FEAR suppression flags
  for (const [uid, nextU] of Object.entries(next.units)) {
    const prevU = prev.units[uid];
    if (!prevU) continue;
    const gainedPinFlag = PIN_SUPPRESSION_FLAGS.some(
      (f) => !prevU.flags.includes(f) && nextU.flags.includes(f)
    );
    if (gainedPinFlag) {
      emitIronChainPin(uid, impactDelayFor(uid));
    }
  }
  // Combat log target notes applying Kneel Before Me / Pin / FEAR suppression
  for (const entry of newCombatLogs) {
    for (const t of entry.targets) {
      const hasPinNote = (t.notes ?? []).some(
        (n) => PIN_FEAR_NOTE_RE.test(n) && !IGNORE_FEAR_RE.test(n)
      );
      if (hasPinNote) {
        emitIronChainPin(t.unitId, impactDelayFor(t.unitId));
      }
    }
  }
  if (actionHint?.isPinOrFear) {
    emitIronChainPin(
      actionHint.targetUnitId ?? activeUnitId,
      actionHint.targetUnitId ? impactDelayFor(actionHint.targetUnitId) : 0
    );
  }

  // 21c. Reactive Thorns / Self-Sacrifice / Siphon Backlash Arc (`backlash_arc`)
  const backlashKeys = new Set<string>();
  const emitBacklashArc = (opts: {
    unitId: string;
    from: Point3D;
    to: Point3D;
    tone: "crimson" | "blight" | "ember";
    delayMs?: number;
  }): void => {
    const key = `${opts.unitId}:${opts.from.x.toFixed(1)},${opts.from.y.toFixed(1)}->${opts.to.x.toFixed(1)},${opts.to.y.toFixed(1)}:${opts.tone}`;
    if (backlashKeys.has(key)) return;
    backlashKeys.add(key);
    specs.push({
      kind: "setback_backlash_fx",
      variant: "backlash_arc",
      unitId: opts.unitId,
      worldPos: opts.to,
      from: opts.from,
      to: opts.to,
      tone: opts.tone,
      baseRadiusInches: getBaseRadiusInches(next, opts.unitId),
      ...withDelay(opts.delayMs ?? 0),
    });
  };

  // 21c-1. Combat-driven reactive thorns, self-sacrifice, and siphon return arcs
  for (const entry of newCombatLogs) {
    if (isVolatileCombatLogEntry(entry)) continue;
    const aid = entry.attackerId;
    const prevAtk = prev.units[aid];
    const nextAtk = next.units[aid];
    const atkPos = nextAtk
      ? toPoint3D(nextAtk)
      : prevAtk
      ? toPoint3D(prevAtk)
      : null;
    if (!atkPos || !prevAtk || !nextAtk) continue;

    const atkBloodDelta =
      (nextAtk.markers.blood ?? 0) - (prevAtk.markers.blood ?? 0);
    const atkInfDelta =
      (nextAtk.markers.infection ?? 0) - (prevAtk.markers.infection ?? 0);
    const entryNotes = entry.targets.flatMap((t) => t.notes ?? []);
    const primaryTgtId = entry.targets[0]?.unitId ?? null;
    const primaryTgtU = primaryTgtId
      ? prev.units[primaryTgtId] ?? next.units[primaryTgtId]
      : null;
    const primaryTgtPos = primaryTgtU ? toPoint3D(primaryTgtU) : null;
    const attackDelay = deliveryArrivalMs > 0 ? deliveryArrivalMs : 0;

    // Self-sacrifice costs (`Self Sacrifice`, `Viscera Cannon`, `Blood Magic`, `Holy Diesel`)
    const hasSelfSacrificeNote =
      entryNotes.some((n) => SELF_SACRIFICE_NOTE_RE.test(n)) ||
      SELF_SACRIFICE_NOTE_RE.test(entry.weaponOrSpellLabel ?? "") ||
      Boolean(
        (lastAction?.toggles as { useBloodMagic?: boolean } | undefined)
          ?.useBloodMagic
      );

    if (
      entry.actionOutcome !== "FUMBLE" &&
      (atkBloodDelta > 0 || atkInfDelta > 0)
    ) {
      if (hasSelfSacrificeNote && !entryNotes.some((n) => THORNS_BACKLASH_NOTE_RE.test(n))) {
        emitBacklashArc({
          unitId: aid,
          from: atkPos,
          to: atkPos,
          tone: atkInfDelta > 0 ? "blight" : "ember",
          delayMs: attackDelay,
        });
      } else if (primaryTgtPos && primaryTgtId !== aid) {
        // Reactive thorns / contagion backlash from victim back to attacker
        emitBacklashArc({
          unitId: aid,
          from: primaryTgtPos,
          to: atkPos,
          tone: atkInfDelta > 0 ? "blight" : "crimson",
          delayMs: attackDelay,
        });
      }
    } else if (
      hasSelfSacrificeNote &&
      (Boolean(
        (lastAction?.toggles as { useBloodMagic?: boolean } | undefined)
          ?.useBloodMagic
      ) ||
        entryNotes.some((n) => /\bblood magic\b/i.test(n)))
    ) {
      emitBacklashArc({
        unitId: aid,
        from: atkPos,
        to: atkPos,
        tone: "crimson",
        delayMs: 0,
      });
    }

    // Melee blood-siphon return arc (`Infected Proboscis`, `Absorb`, `Parasite Host`, `Eater of the Dead`)
    if (entryNotes.some((n) => SIPHON_RETURN_NOTE_RE.test(n)) && primaryTgtPos) {
      for (const healedId of cleansedUnits) {
        if (healedId === primaryTgtId) continue;
        const hu = next.units[healedId] ?? prev.units[healedId];
        if (!hu) continue;
        const isBlightSiphon = entryNotes.some((n) =>
          /infected proboscis|parasite host/i.test(n)
        );
        emitBacklashArc({
          unitId: healedId,
          from: primaryTgtPos,
          to: toPoint3D(hu),
          tone: isBlightSiphon ? "blight" : "crimson",
          delayMs: attackDelay,
        });
      }
    }
  }

  // 21c-2. Standalone self-sacrifice (Holy Diesel Dash, Break Vessel, Step-3 Viscera Self Sacrifice)
  const isHolyDieselSelfBurn =
    (lastActionType === "attempt_dash" &&
      Boolean((lastAction as { useHolyDieselBoost?: boolean }).useHolyDieselBoost)) ||
    actionId === "holy_diesel_boost" ||
    actionId === "break_vessel";
  if (isHolyDieselSelfBurn && activeUnitId) {
    const prevU = prev.units[activeUnitId];
    const nextU = next.units[activeUnitId];
    if (
      prevU &&
      nextU &&
      ((nextU.markers.blood ?? 0) > (prevU.markers.blood ?? 0) ||
        actionId === "break_vessel")
    ) {
      const pos = toPoint3D(nextU);
      emitBacklashArc({
        unitId: activeUnitId,
        from: pos,
        to: pos,
        tone: actionId === "break_vessel" ? "crimson" : "ember",
        delayMs: 0,
      });
    }
  }
  if (
    (lastActionType === "resolve_combat_post_damage" ||
      prev.pendingReaction?.kind === "combat_post_damage") &&
    activeUnitId
  ) {
    const prevU = prev.units[activeUnitId];
    const nextU = next.units[activeUnitId];
    if (prevU && nextU && (nextU.markers.blood ?? 0) > (prevU.markers.blood ?? 0)) {
      const pos = toPoint3D(nextU);
      emitBacklashArc({
        unitId: activeUnitId,
        from: pos,
        to: pos,
        tone: "ember",
        delayMs: 0,
      });
    }
  }

  // =========================================================================
  // Primitive 22: Scenario Flares, Supply Cache Splinter, Volatile Ichor & Dangerous Terrain
  // =========================================================================

  // 22a. Scenario Pickup / Trade / Steal / Secure / Claim Reliquary / PLACE_SCENARIO_MARKER (`scenario_flare`)
  const flaredKeys = new Set<string>();
  const emitScenarioFlare = (opts: {
    worldPos: Point3D;
    unitId?: string;
    handoffFrom?: Point3D;
    handoffTo?: Point3D;
    baseRadiusInches?: number;
  }): void => {
    const key = opts.unitId
      ? `u:${opts.unitId}`
      : `p:${opts.worldPos.x.toFixed(1)},${opts.worldPos.y.toFixed(1)}`;
    if (flaredKeys.has(key)) return;
    flaredKeys.add(key);
    specs.push({
      kind: "scenario_hazard_fx",
      variant: "scenario_flare",
      worldPos: opts.worldPos,
      ...(opts.unitId ? { unitId: opts.unitId } : {}),
      ...(opts.handoffFrom ? { handoffFrom: opts.handoffFrom } : {}),
      ...(opts.handoffTo ? { handoffTo: opts.handoffTo } : {}),
      baseRadiusInches: opts.baseRadiusInches ?? 0.65,
    });
  };

  // Explicit scenario ★ Actions
  if (actionId && SCENARIO_FLARE_ACTION_IDS.has(actionId) && activeUnitId) {
    const actorU = next.units[activeUnitId] ?? prev.units[activeUnitId];
    const targetId =
      (typeof lastAction?.targetUnitId === "string"
        ? lastAction.targetUnitId
        : null) ??
      actionHint?.targetUnitId ??
      prev.pendingReaction?.targetUnitId ??
      null;
    const targetU = targetId
      ? next.units[targetId] ?? prev.units[targetId]
      : null;

    if (actorU) {
      if (actionId === "scenario_trade_samples" && targetU) {
        emitScenarioFlare({
          worldPos: toPoint3D(targetU),
          unitId: targetId ?? undefined,
          handoffFrom: toPoint3D(actorU),
          handoffTo: toPoint3D(targetU),
          baseRadiusInches: getBaseRadiusInches(next, targetId ?? activeUnitId),
        });
      } else if (actionId === "scenario_steal_samples" && targetU) {
        emitScenarioFlare({
          worldPos: toPoint3D(actorU),
          unitId: activeUnitId,
          handoffFrom: toPoint3D(targetU),
          handoffTo: toPoint3D(actorU),
          baseRadiusInches: getBaseRadiusInches(next, activeUnitId),
        });
      } else {
        emitScenarioFlare({
          worldPos: toPoint3D(actorU),
          unitId: activeUnitId,
          baseRadiusInches: getBaseRadiusInches(next, activeUnitId),
        });
      }
    }
  }

  // PLACE_SCENARIO_MARKER / newly added board scenario markers
  const prevBoardMarkerIds = new Set(
    (prev.scenarioState?.scenarioMarkers ?? []).map((m) => m.id)
  );
  if (
    lastActionType === "place_scenario_marker" ||
    lastActionType === "auto_place_scenario_markers"
  ) {
    for (const nm of next.scenarioState?.scenarioMarkers ?? []) {
      if (!prevBoardMarkerIds.has(nm.id)) {
        emitScenarioFlare({
          worldPos: { x: nm.x, y: nm.y, z: nm.z },
          baseRadiusInches: nm.radiusInches ?? 0.65,
        });
      }
    }
    const prevRawIds = new Set((prev.scenarioMarkers ?? []).map((m) => m.id));
    for (const nm of next.scenarioMarkers ?? []) {
      if (!prevRawIds.has(nm.id)) {
        emitScenarioFlare({
          worldPos: { x: nm.x, y: nm.y, z: nm.z },
          baseRadiusInches: 0.65,
        });
      }
    }
  }

  // State-diff `unitScenarioCounters` gains & handoffs (works even without actionLog)
  const prevCounters = prev.scenarioState?.unitScenarioCounters ?? {};
  const nextCounters = next.scenarioState?.unitScenarioCounters ?? {};
  const counterGainers: string[] = [];
  const counterLosers: string[] = [];
  for (const uid of new Set([
    ...Object.keys(prevCounters),
    ...Object.keys(nextCounters),
  ])) {
    const pCount = prevCounters[uid]?.count ?? 0;
    const nCount = nextCounters[uid]?.count ?? 0;
    if (nCount > pCount) counterGainers.push(uid);
    else if (nCount < pCount) counterLosers.push(uid);
  }
  for (const gid of counterGainers) {
    const gu = next.units[gid] ?? prev.units[gid];
    if (!gu) continue;
    const loserId = counterLosers.find((lid) => lid !== gid) ?? null;
    const lu = loserId ? next.units[loserId] ?? prev.units[loserId] : null;
    emitScenarioFlare({
      worldPos: toPoint3D(gu),
      unitId: gid,
      ...(lu ? { handoffFrom: toPoint3D(lu), handoffTo: toPoint3D(gu) } : {}),
      baseRadiusInches: getBaseRadiusInches(next, gid),
    });
  }
  // Carrier relic pickup diff (`scenarioMarkers[*].carriedByUnitId`)
  for (const nm of next.scenarioMarkers ?? []) {
    if (!nm.carriedByUnitId) continue;
    const pm = (prev.scenarioMarkers ?? []).find((m) => m.id === nm.id);
    if (pm?.carriedByUnitId !== nm.carriedByUnitId) {
      const cu = next.units[nm.carriedByUnitId] ?? prev.units[nm.carriedByUnitId];
      if (cu) {
        const prevCarrier = pm?.carriedByUnitId
          ? next.units[pm.carriedByUnitId] ?? prev.units[pm.carriedByUnitId]
          : null;
        emitScenarioFlare({
          worldPos: toPoint3D(cu),
          unitId: nm.carriedByUnitId,
          ...(prevCarrier
            ? { handoffFrom: toPoint3D(prevCarrier), handoffTo: toPoint3D(cu) }
            : {}),
          baseRadiusInches: getBaseRadiusInches(next, nm.carriedByUnitId),
        });
      }
    }
  }

  // 22b. Destroyed Supply Cache / Destructible Marker Splinter Pop (`cache_splinter_pop`)
  const sameTurn = prev.turn === next.turn;
  const poppedMarkerIds = new Set<string>();
  const isAttackOrDestructionContext =
    newCombatLogs.length > 0 ||
    lastActionType === "declare_attack" ||
    Boolean(
      typeof lastAction?.targetScenarioMarkerId === "string" ||
        actionHint?.targetScenarioMarkerId
    );
  const isPickupOnlyTransition =
    actionId === "scenario_take_sample" ||
    actionId === "scenario_claim_reliquary" ||
    counterGainers.length > 0;

  if (sameTurn) {
    const nextBoardMarkerIds = new Set(
      (next.scenarioState?.scenarioMarkers ?? []).map((m) => m.id)
    );
    for (const pm of prev.scenarioState?.scenarioMarkers ?? []) {
      if (nextBoardMarkerIds.has(pm.id) || poppedMarkerIds.has(pm.id)) continue;
      const isDestructibleLabel = /\b(cache|supply|crate|destruct)/i.test(
        `${pm.id} ${pm.label}`
      );
      const isExplicitTarget =
        lastAction?.targetScenarioMarkerId === pm.id ||
        actionHint?.targetScenarioMarkerId === pm.id;
      if (
        isExplicitTarget ||
        isDestructibleLabel ||
        (isAttackOrDestructionContext && !isPickupOnlyTransition)
      ) {
        poppedMarkerIds.add(pm.id);
        specs.push({
          kind: "scenario_hazard_fx",
          variant: "cache_splinter_pop",
          worldPos: { x: pm.x, y: pm.y, z: pm.z },
          baseRadiusInches: pm.radiusInches ?? 0.65,
          ...withDelay(deliveryArrivalMs > 0 ? deliveryArrivalMs : 0),
        });
      }
    }

    const nextRawMarkerIds = new Set((next.scenarioMarkers ?? []).map((m) => m.id));
    for (const pm of prev.scenarioMarkers ?? []) {
      if (nextRawMarkerIds.has(pm.id) || poppedMarkerIds.has(pm.id)) continue;
      if (pm.carriedByUnitId) continue;
      const isDestructibleLabel = /\b(cache|supply|crate|destruct)/i.test(
        `${pm.id} ${pm.label}`
      );
      const isExplicitTarget =
        lastAction?.targetScenarioMarkerId === pm.id ||
        actionHint?.targetScenarioMarkerId === pm.id;
      if (
        isExplicitTarget ||
        isDestructibleLabel ||
        (isAttackOrDestructionContext && !isPickupOnlyTransition)
      ) {
        poppedMarkerIds.add(pm.id);
        specs.push({
          kind: "scenario_hazard_fx",
          variant: "cache_splinter_pop",
          worldPos: { x: pm.x, y: pm.y, z: pm.z },
          baseRadiusInches: 0.65,
          ...withDelay(deliveryArrivalMs > 0 ? deliveryArrivalMs : 0),
        });
      }
    }
  }

  // 22c. Scenario VIII Ichor Pit Volatile Reaction Splash (`volatile_ichor_splash`)
  const volatileSplashUnits = new Set<string>();
  const emitVolatileSplash = (uid: string | null, delayMs = 0): void => {
    if (!uid || volatileSplashUnits.has(uid)) return;
    const u = next.units[uid] ?? prev.units[uid];
    if (!u) return;
    volatileSplashUnits.add(uid);
    specs.push({
      kind: "scenario_hazard_fx",
      variant: "volatile_ichor_splash",
      unitId: uid,
      worldPos: toPoint3D(u),
      baseRadiusInches: getBaseRadiusInches(next, uid),
      ...withDelay(delayMs),
    });
  };

  for (const entry of newCombatLogs) {
    if (!isVolatileCombatLogEntry(entry)) continue;
    const isForcedMoveVolatile = /forced move/i.test(entry.weaponOrSpellLabel);
    const delay = isForcedMoveVolatile && deliveryArrivalMs > 0 ? deliveryArrivalMs : 0;
    if (entry.targets.length > 0) {
      for (const t of entry.targets) {
        emitVolatileSplash(t.unitId, delay);
      }
    } else {
      emitVolatileSplash(entry.attackerId, delay);
    }
  }
  for (const r of newRollLogs) {
    if (VOLATILE_REACTION_LABEL_RE.test(r.actorLabel)) {
      emitVolatileSplash(
        resolveUnitIdFromActorLabel(next, r.actorLabel) ?? activeUnitId,
        0
      );
    }
  }
  if (newTriggers.some((t) => t.startsWith("volatile_done:"))) {
    emitVolatileSplash(next.activeActivation?.unitId ?? activeUnitId, 0);
  }
  if (actionHint?.isVolatileReaction) {
    emitVolatileSplash(actionHint.targetUnitId ?? activeUnitId, 0);
  }

  // 22d. DANGEROUS TERRAIN Wire / Ember Sparks (`dangerous_terrain_sparks`)
  const dangerousTerrainUnits = new Set<string>();
  const emitDangerousSparks = (
    uid: string | null,
    hazardTone: "wire" | "fire" | "gas" = "wire"
  ): void => {
    if (!uid || dangerousTerrainUnits.has(uid)) return;
    const u = next.units[uid] ?? prev.units[uid];
    if (!u) return;
    dangerousTerrainUnits.add(uid);
    specs.push({
      kind: "scenario_hazard_fx",
      variant: "dangerous_terrain_sparks",
      unitId: uid,
      worldPos: toPoint3D(u),
      hazardTone,
      baseRadiusInches: getBaseRadiusInches(next, uid),
    });
  };

  for (const r of newRollLogs) {
    if (DANGEROUS_TERRAIN_LABEL_RE.test(r.actorLabel)) {
      const tone: "wire" | "fire" | "gas" = /\(fire\)/i.test(r.actorLabel)
        ? "fire"
        : /\(gas\)/i.test(r.actorLabel)
        ? "gas"
        : "wire";
      emitDangerousSparks(
        resolveUnitIdFromActorLabel(next, r.actorLabel) ?? activeUnitId,
        tone
      );
    }
  }
  if (newTriggers.some((t) => /dangerous_terrain/i.test(t))) {
    emitDangerousSparks(next.activeActivation?.unitId ?? activeUnitId, "wire");
  }
  if (
    (lastActionType === "resolve_stunt" &&
      lastAction?.stuntKind === "dangerous_terrain") ||
    prev.pendingReaction?.kind === "dangerous_terrain"
  ) {
    const uid =
      (typeof lastAction?.unitId === "string" ? lastAction.unitId : null) ??
      prev.pendingReaction?.actorUnitId ??
      activeUnitId;
    emitDangerousSparks(uid, "wire");
  }
  if (actionHint?.isDangerousTerrain) {
    emitDangerousSparks(actionHint.unitId ?? activeUnitId, "wire");
  }

  return specs;
}
