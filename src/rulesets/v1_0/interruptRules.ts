import {
  evaluateMovePath3D,
  getEffectiveSilhouetteHeight,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  roundCoord,
  type UnitFootprint3D,
} from "../../engine/geometry";
import {
  hasResolvedInterruptDedupKey,
  peekInterruptFrame,
} from "../../engine/interruptStack";
import type {
  EngineInterruptFrame,
  EngineInterruptOption,
  MatchState,
  Point2D,
  RolledDie,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import {
  isUnitAliveOnBoard,
  measureBaseEdgeDistanceInches,
} from "./passiveModifiers";
import { findOpposingAuraOfSinSaint } from "./factions/courtPassives";
import { unitHasSupremePontiffsCrucifix } from "./factions/newAntiochPassives";
import { isActiveJointActivationNonRisky } from "./fireteamRules";

/* ============================================================================
 * Acyclic Interrupt Coordinator (`M8B.1`)
 * ----------------------------------------------------------------------------
 * Single source of truth for v0.2 stack-based interrupts:
 *  1. `SKIRMISHER` pre-charge `D3"` evade & destination validation (p. 27)
 *  2. All 4 Post-Hit / Pre-Injury Hit-Swaps (`Bodyguard`, `Meat Shield`,
 *     `Secrets of Takwin`, `Cadre of Flesh` + `BLAST` Hag-first ordering)
 *  3. `Black Grail Shield` (`Power of the Black Grail`) pre-shot contest
 *  4. `Observer` `Eye of God` failed-roll re-roll & strict all-dice `1` trap
 *  5. `Blessed Icon` / `Unholy Trinket` *Talisman* Risky-fail activation savers
 *  6. `Piece of Silver` (`Luck of the Devil`) 3x fixed `6` pre-roll pool
 *
 * Strictly acyclic: imports ONLY `engine/*`, `./loadoutRules`,
 * `./passiveModifiers`, `./factions/*Passives`, and `./fireteamRules`.
 * ========================================================================== */

export const SILVER_DICE_POOL_KEY = "silverDice" as const;
export const PIECE_OF_SILVER_INITIAL_DICE = 3;

export type InterruptRuleTag =
  | "skirmisher_evade"
  | "hit_swap"
  | "black_grail_shield"
  | "eye_of_god"
  | "talisman_save";

export type HitSwapRuleKind =
  | "bodyguard"
  | "meat_shield"
  | "secrets_of_takwin"
  | "cadre_of_flesh";

export interface HitSwapCandidate {
  protectorId: string;
  protectorCode: string;
  protectorName: string;
  ruleKind: HitSwapRuleKind;
  ruleLabel: string;
  calloutText: string;
  gapInches: number;
}

export interface UnspentTalismanSpec {
  itemId: "eq_blessedicon" | "eq_unholytrinket";
  label: "Blessed Icon" | "Unholy Trinket";
  spentFlag: "blessed_icon_spent" | "unholy_trinket_spent";
}

function normId(raw: string | undefined | null): string {
  return (raw ?? "").trim().toLowerCase();
}

function normName(raw: string | undefined | null): string {
  return (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function profileHasAnyRuleToken(
  profile: UnitProfile,
  idTokens: readonly string[],
  nameTokens: readonly string[]
): boolean {
  const idSet = new Set(idTokens.map((x) => x.toLowerCase()));
  const nameSet = new Set(nameTokens.map((x) => normName(x)));
  const hit = (id?: string, name?: string): boolean => {
    if (id && idSet.has(normId(id))) return true;
    if (name && nameSet.has(normName(name))) return true;
    return false;
  };
  for (const eq of profile.equipment ?? []) if (hit(eq, eq)) return true;
  for (const ab of profile.abilities ?? []) if (hit(ab, ab)) return true;
  for (const up of profile.purchasedUpgrades ?? []) if (hit(up, up)) return true;
  if (profile.loadout) {
    for (const eq of profile.loadout.equipment) if (hit(eq.id, eq.name)) return true;
    for (const ab of profile.loadout.abilities) if (hit(ab.id, ab.name)) return true;
    for (const up of profile.loadout.upgrades) if (hit(up.id, up.name)) return true;
    for (const adv of profile.loadout.advancements) if (hit(adv.id, adv.name)) return true;
  }
  return false;
}

function findProfileById(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

/* ============================================================================
 * 1. `SKIRMISHER` Detection, Eligibility & `D3"` Evade Validation (p. 27)
 * ========================================================================== */

export function unitHasSkirmisherKeyword(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const factionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state ?? null, catalog, factionId, profile);
  return kws.has("SKIRMISHER");
}

export function canUnitSkirmisherEvade(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const profile = findProfileById(state, unitId);
  const uState = state.units[unitId];
  if (!profile || !uState) return false;
  if (!isUnitAliveOnBoard(uState, ruleset.statusFlags)) return false;
  // Rulebook p. 23: Down models cannot move unless falling or redeployed
  if (uState.flags.includes("down")) return false;
  if (!unitHasSkirmisherKeyword(state, ruleset.catalog, profile)) return false;

  // Rulebook p. 27: only when NOT within 1.0" of any enemy model
  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, uState, enemy, eu);
    if (gap <= meleeRange + 1e-4) {
      return false;
    }
  }
  return true;
}

export function buildSkirmisherDecideFrame(input: {
  frameId: string;
  dedupKey: string;
  chargerProfile: UnitProfile;
  targetProfile: UnitProfile;
  chargeAllowanceInches: number;
}): EngineInterruptFrame {
  const { frameId, dedupKey, chargerProfile, targetProfile, chargeAllowanceInches } =
    input;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: targetProfile.side,
    sourceUnitId: targetProfile.id,
    actorUnitId: chargerProfile.id,
    dedupKey,
    title: `SKIRMISHER Evade — [${targetProfile.code}] ${targetProfile.name}`,
    summary: `[${chargerProfile.code}] declared a Charge (${chargeAllowanceInches.toFixed(
      1
    )}" reach). Evade D3" (>1" from all enemies) before the Charge move, or hold ground?`,
    options: [
      {
        id: "evade_roll",
        label: '💨 Evade (Roll D3")',
        detail: 'Roll D3" and move >1" from all enemies (may create an Interposing Enemy).',
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "hold_ground",
        label: "Hold Ground",
        detail: "Decline evade and let the Charge proceed immediately.",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: targetProfile.id,
      rolledAllowanceInches: null,
      forbidEnemyEngagementZone: true,
      minEnemyClearanceInches: 1.0,
    },
    payload: {
      rule: "skirmisher_evade" satisfies InterruptRuleTag,
      phase: "decide",
      chargerId: chargerProfile.id,
      targetId: targetProfile.id,
      chargeAllowanceInches,
    },
  };
}

export function buildSkirmisherRepositionFrame(input: {
  frameId: string;
  dedupKey: string;
  chargerProfile: UnitProfile;
  targetProfile: UnitProfile;
  chargeAllowanceInches: number;
  rolledAllowanceInches: number;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    chargerProfile,
    targetProfile,
    chargeAllowanceInches,
    rolledAllowanceInches,
  } = input;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: targetProfile.side,
    sourceUnitId: targetProfile.id,
    actorUnitId: chargerProfile.id,
    dedupKey,
    title: `SKIRMISHER Evade (${rolledAllowanceInches}") — [${targetProfile.code}]`,
    summary: `Rolled D3 = ${rolledAllowanceInches}". Click or drag [${targetProfile.code}] on the board to a legal position up to ${rolledAllowanceInches}" away (>1" from all enemies), then Confirm Evade.`,
    options: [
      {
        id: "confirm_evade",
        label: `✓ Confirm Evade (≤${rolledAllowanceInches}")`,
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "stay_put",
        label: 'Stay Put (0")',
        detail: "Remain in current position if boxed in.",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: targetProfile.id,
      rolledAllowanceInches,
      forbidEnemyEngagementZone: true,
      minEnemyClearanceInches: 1.0,
    },
    payload: {
      rule: "skirmisher_evade" satisfies InterruptRuleTag,
      phase: "reposition",
      chargerId: chargerProfile.id,
      targetId: targetProfile.id,
      chargeAllowanceInches,
      rolledAllowanceInches,
    },
  };
}

export function validateSkirmisherEvadeDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  evadeUnitId: string,
  maxInches: number,
  dest: { x: number; y: number; z?: number; rot?: number }
): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  spentInches: number;
  reason: string | null;
} {
  const profile = findProfileById(state, evadeUnitId);
  const uState = state.units[evadeUnitId];
  if (!profile || !uState) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      spentInches: 0,
      reason: "Evading unit not found.",
    };
  }
  const rot = dest.rot ?? uState.rot;
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;

  const blockers: UnitFootprint3D[] = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === evadeUnitId) continue;
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      blockers.push({
        id: p.id,
        side: p.side,
        center: { x: u.x, y: u.y },
        rot: u.rot,
        base: p.base,
        z: u.z,
        effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
      });
    }
  }

  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const evalRes = evaluateMovePath3D({
    rawPoints: [
      { x: uState.x, y: uState.y },
      { x: dest.x, y: dest.y },
    ],
    startZ: uState.z,
    preferredTargetZ: typeof dest.z === "number" ? dest.z : undefined,
    rot,
    base: profile.base,
    effHeight: getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags),
    maxMove: maxInches,
    fly: Boolean(profile.fly),
    autoSnapZ: true,
    clampToMove: true,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    enemyEngagementBuffer: {
      opposingSide: enemySide,
      bufferInches: meleeRange,
    },
  });

  const finalPos: Point2D = {
    x: roundCoord(evalRes.landingPos.x),
    y: roundCoord(evalRes.landingPos.y),
  };
  const finalZ = roundCoord(evalRes.landingZ);
  const spent = roundCoord(evalRes.clampedEffectiveDist);

  if (evalRes.effectiveMoveDist > maxInches + 0.08) {
    return {
      ok: false,
      x: finalPos.x,
      y: finalPos.y,
      z: finalZ,
      rot,
      spentInches: spent,
      reason: `Destination exceeds D3" evade allowance (${maxInches}").`,
    };
  }

  // Strictly verify final base is > 1.0" from EVERY active enemy model
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: finalPos, rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, finalZ, eu.z);
    if (g3 <= meleeRange + 1e-3) {
      return {
        ok: false,
        x: finalPos.x,
        y: finalPos.y,
        z: finalZ,
        rot,
        spentInches: spent,
        reason: `Evade must finish > 1.0" from [${enemy.code}] (currently ${g3.toFixed(
          2
        )}").`,
      };
    }
  }

  // Ensure requested point wasn't heavily rejected/clamped onto an illegal spot
  if (Math.hypot(finalPos.x - dest.x, finalPos.y - dest.y) > 0.35) {
    return {
      ok: false,
      x: finalPos.x,
      y: finalPos.y,
      z: finalZ,
      rot,
      spentInches: spent,
      reason: 'Evade destination is blocked or exceeds D3" reach.',
    };
  }

  return {
    ok: true,
    x: finalPos.x,
    y: finalPos.y,
    z: finalZ,
    rot,
    spentInches: spent,
    reason: null,
  };
}

/* ============================================================================
 * 2. All 4 Post-Hit / Pre-Injury Hit-Swaps (`Bodyguard`, `Meat Shield`,
 *    `Secrets of Takwin`, `Cadre of Flesh`)
 * ========================================================================== */

export function unitIsDesiccatedHusk(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (normId(profile.modelId) === "md_corpseguard_husk") return true;
  if (normName(profile.name).includes("desiccated husk")) return true;
  if (profileHasAnyRuleToken(profile, ["ab_morewormthanman"], ["more worm than man"])) {
    return true;
  }
  if (catalog) {
    const fid = normId(profile.factionId);
    if (
      fid.includes("greathunger") &&
      resolveBaseArchetypeModelId(catalog, profile) === "md_corpseguard"
    ) {
      return true;
    }
  }
  return false;
}

export function unitHasBodyguardAbility(
  profile: UnitProfile,
  catalog: RulesetCatalog
): { has: boolean; requiredTargetFactionKeyword: "PILGRIM" | "BLACK GRAIL" | null } {
  // Explicitly exclude Desiccated Husk (replaces Bodyguard with More Worm Than Man)
  if (unitIsDesiccatedHusk(profile, catalog)) {
    return { has: false, requiredTargetFactionKeyword: null };
  }
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const rawId = normId(profile.modelId);
  if (
    rawId === "md_communicant" ||
    rawId === "md_lazaristcommunicant" ||
    baseId === "md_communicant" ||
    baseId === "md_lazaristcommunicant"
  ) {
    return { has: true, requiredTargetFactionKeyword: "PILGRIM" };
  }
  if (rawId === "md_corpseguard" || baseId === "md_corpseguard") {
    return { has: true, requiredTargetFactionKeyword: "BLACK GRAIL" };
  }
  if (profileHasAnyRuleToken(profile, ["ab_bodyguard"], ["bodyguard"])) {
    const kws = resolveEffectiveUnitKeywords(null, catalog, profile.factionId ?? null, profile);
    if (kws.has("BLACK GRAIL")) {
      return { has: true, requiredTargetFactionKeyword: "BLACK GRAIL" };
    }
    return { has: true, requiredTargetFactionKeyword: "PILGRIM" };
  }
  return { has: false, requiredTargetFactionKeyword: null };
}

export function unitHasMeatShieldAbility(profile: UnitProfile): boolean {
  return profileHasAnyRuleToken(
    profile,
    ["up_meatshield", "ab_meatshield", "up_goetic_envy_meatshield"],
    ["meat shield"]
  );
}

export function unitHasSecretsOfTakwinAbility(profile: UnitProfile): boolean {
  return profileHasAnyRuleToken(
    profile,
    [
      "up_alchemicalformulae_secretsoftakwin",
      "up_secretsoftakwin",
      "ab_secretsoftakwin",
    ],
    ["secrets of takwin"]
  );
}

export function unitIsTakwinHomunculus(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  return (
    rawId === "md_homunculus" ||
    baseId === "md_homunculus" ||
    rawId === "md_takwincreation_golem"
  );
}

export function unitIsWretchedOfTheCourt(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  return rawId === "md_wretched" || baseId === "md_wretched";
}

export function unitIsMatagotHag(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  return (
    rawId === "md_matagothag" ||
    baseId === "md_matagothag" ||
    profileHasAnyRuleToken(profile, ["ab_cadreofflesh"], ["cadre of flesh"])
  );
}

export function unitIsRavenous(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  return (
    rawId === "md_ravenous" ||
    baseId === "md_ravenous" ||
    rawId === "md_grailthrall_cradle_hunger" ||
    baseId === "md_grailthrall_cradle_hunger"
  );
}

/**
 * Great Hunger p. 12 (`Cadre of Flesh`): when a `BLAST` attack hits a Matagot Hag
 * alongside other models, resolve the Matagot Hag's Injury Roll before any other
 * models hit by the blast.
 */
export function sortBlastHitUnitIdsForCadreOfFlesh<T extends { unitId: string }>(
  state: MatchState,
  catalog: RulesetCatalog,
  slots: readonly T[]
): T[] {
  if (slots.length <= 1) return [...slots];
  const hags: T[] = [];
  const rest: T[] = [];
  for (const slot of slots) {
    const prof = findProfileById(state, slot.unitId);
    if (prof && unitIsMatagotHag(prof, catalog)) {
      hags.push(slot);
    } else {
      rest.push(slot);
    }
  }
  return [...hags, ...rest];
}

export function collectHitSwapCandidates(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  targetUnitId: string;
  isBlastAttack: boolean;
  isMultiModelAttack: boolean;
}): HitSwapCandidate[] {
  const { state, ruleset, targetUnitId, isBlastAttack, isMultiModelAttack } = input;
  const targetProf = findProfileById(state, targetUnitId);
  const targetState = state.units[targetUnitId];
  if (!targetProf || !targetState) return [];
  if (!isUnitAliveOnBoard(targetState, ruleset.statusFlags)) return [];

  // Desecrated Saint `Aura of Sin` (Court p. 15): enemy models within 6" do not count
  // friendly models as friendly for abilities.
  const targetBlockedByAuraOfSin = Boolean(
    findOpposingAuraOfSinSaint(state, ruleset, targetUnitId)
  );

  const targetFactionId = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    targetProf
  );
  const targetKws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    targetFactionId,
    targetProf
  );

  const hasMeatShield = unitHasMeatShieldAbility(targetProf);
  const hasSecretsOfTakwin = unitHasSecretsOfTakwinAbility(targetProf);
  const isHag = unitIsMatagotHag(targetProf, ruleset.catalog);

  const candidates: HitSwapCandidate[] = [];
  const seenProtectorIds = new Set<string>();
  const friendlies = state.rosters[targetProf.side].profiles;

  for (const ally of friendlies) {
    if (ally.id === targetUnitId) continue;
    const allyState = state.units[ally.id];
    if (!allyState || !isUnitAliveOnBoard(allyState, ruleset.statusFlags)) continue;

    // Aura of Sin check on both sides of the friendly link
    const allyBlockedByAuraOfSin =
      targetBlockedByAuraOfSin ||
      Boolean(findOpposingAuraOfSinSaint(state, ruleset, ally.id));
    if (allyBlockedByAuraOfSin) continue;

    const gap = roundCoord(
      measureBaseEdgeDistanceInches(targetProf, targetState, ally, allyState)
    );

    // 1. Bodyguard (<= 1.0", blocked on multi-model / BLAST attacks)
    if (!isMultiModelAttack && !isBlastAttack && gap <= 1.0 + 1e-4) {
      const bg = unitHasBodyguardAbility(ally, ruleset.catalog);
      if (bg.has && bg.requiredTargetFactionKeyword) {
        if (targetKws.has(bg.requiredTargetFactionKeyword)) {
          if (!seenProtectorIds.has(ally.id)) {
            seenProtectorIds.add(ally.id);
            candidates.push({
              protectorId: ally.id,
              protectorCode: ally.code,
              protectorName: ally.name,
              ruleKind: "bodyguard",
              ruleLabel: "Bodyguard",
              calloutText: "🛡 BODYGUARD",
              gapInches: gap,
            });
            continue;
          }
        }
      }
    }

    // 2. Meat Shield (<= 1.0" friendly Wretched of the Court, blocked on multi-model / BLAST)
    if (
      hasMeatShield &&
      !isMultiModelAttack &&
      !isBlastAttack &&
      gap <= 1.0 + 1e-4 &&
      unitIsWretchedOfTheCourt(ally, ruleset.catalog)
    ) {
      if (!seenProtectorIds.has(ally.id)) {
        seenProtectorIds.add(ally.id);
        candidates.push({
          protectorId: ally.id,
          protectorCode: ally.code,
          protectorName: ally.name,
          ruleKind: "meat_shield",
          ruleLabel: "Meat Shield",
          calloutText: "🛡 MEAT SHIELD",
          gapInches: gap,
        });
        continue;
      }
    }

    // 3. Secrets of Takwin (<= 1.0" friendly Takwin Homunculus, blocked on BLAST)
    if (
      hasSecretsOfTakwin &&
      !isBlastAttack &&
      gap <= 1.0 + 1e-4 &&
      unitIsTakwinHomunculus(ally, ruleset.catalog)
    ) {
      if (!seenProtectorIds.has(ally.id)) {
        seenProtectorIds.add(ally.id);
        candidates.push({
          protectorId: ally.id,
          protectorCode: ally.code,
          protectorName: ally.name,
          ruleKind: "secrets_of_takwin",
          ruleLabel: "Secrets of Takwin",
          calloutText: "🛡 TAKWIN",
          gapInches: gap,
        });
        continue;
      }
    }

    // 4. Cadre of Flesh (Matagot Hag within <= 3.0" of friendly Ravenous — PERMITTED on BLAST!)
    if (
      isHag &&
      gap <= 3.0 + 1e-4 &&
      unitIsRavenous(ally, ruleset.catalog)
    ) {
      if (!seenProtectorIds.has(ally.id)) {
        seenProtectorIds.add(ally.id);
        candidates.push({
          protectorId: ally.id,
          protectorCode: ally.code,
          protectorName: ally.name,
          ruleKind: "cadre_of_flesh",
          ruleLabel: "Cadre of Flesh",
          calloutText: "🛡 CADRE OF FLESH",
          gapInches: gap,
        });
      }
    }
  }

  candidates.sort((a, b) => a.gapInches - b.gapInches || a.protectorId.localeCompare(b.protectorId));
  return candidates;
}

export function buildHitSwapInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  weaponLabel: string;
  isCritical: boolean;
  candidates: readonly HitSwapCandidate[];
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    attackerProfile,
    targetProfile,
    weaponLabel,
    isCritical,
    candidates,
    payload,
  } = input;

  const options: EngineInterruptOption[] = candidates.map((c) => ({
    id: `redirect:${c.protectorId}`,
    label: `🛡 Redirect to [${c.protectorCode}] ${c.protectorName} (${c.ruleLabel})`,
    detail: `${c.gapInches.toFixed(1)}" away — [${c.protectorCode}] takes the Injury Roll instead.`,
    tone: "primary",
    highlightUnitId: c.protectorId,
  }));
  options.push({
    id: "keep_target",
    label: `Keep Hit on [${targetProfile.code}]`,
    detail: `Resolve the Injury Roll on [${targetProfile.code}] normally.`,
    tone: "secondary",
    highlightUnitId: targetProfile.id,
  });

  return {
    frameId,
    kind: "target_redirect",
    controllerSide: targetProfile.side,
    sourceUnitId: targetProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Redirect Hit? — [${targetProfile.code}] ${targetProfile.name}`,
    summary: `[${attackerProfile.code}] ${isCritical ? "critically " : ""}hit [${targetProfile.code}] with ${weaponLabel}. Redirect the Injury Roll to a nearby protector?`,
    options,
    payload: {
      ...payload,
      rule: "hit_swap" satisfies InterruptRuleTag,
      candidates,
    },
  };
}

/* ============================================================================
 * 3. `Black Grail Shield` (`Power of the Black Grail`, Black Grail p. 8)
 * ========================================================================== */

export function unitHasBlackGrailShield(
  profile: UnitProfile,
  _catalog?: RulesetCatalog
): boolean {
  return profileHasAnyRuleToken(
    profile,
    ["eq_blackgrailshield"],
    ["black grail shield"]
  );
}

export function buildBlackGrailShieldInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  attackerProfile: UnitProfile;
  defenderProfile: UnitProfile;
  defenderIsDown: boolean;
  weaponLabel: string;
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    attackerProfile,
    defenderProfile,
    defenderIsDown,
    weaponLabel,
    payload,
  } = input;

  return {
    frameId,
    kind: "pre_roll_contest",
    controllerSide: defenderProfile.side,
    sourceUnitId: defenderProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Black Grail Shield — [${defenderProfile.code}] ${defenderProfile.name}`,
    summary: `[${attackerProfile.code}] targeted [${defenderProfile.code}] with ${weaponLabel}. Roll Power of the Black Grail${
      defenderIsDown ? " (-1D Down)" : ""
    }: 7–11 imposes -2 DICE; 12+ makes the shot auto-miss.`,
    supportsMarkerSpend: true,
    options: [
      {
        id: "roll_shield",
        label: "🛡 Roll Power of the Black Grail",
        detail: "2D6 Success Roll: 7–11 → -2 DICE on shot; 12+ → automatic Miss.",
        tone: "primary",
        highlightUnitId: defenderProfile.id,
      },
    ],
    payload: {
      ...payload,
      rule: "black_grail_shield" satisfies InterruptRuleTag,
      defenderIsDown,
    },
  };
}

/* ============================================================================
 * 4. `Observer` `Eye of God` (`ab_eyeofgod`, Mercenaries p. 10)
 * ========================================================================== */

export function unitHasEyeOfGod(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (normId(profile.modelId) === "md_observer") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_observer") {
    return true;
  }
  return profileHasAnyRuleToken(profile, ["ab_eyeofgod"], ["eye of god"]);
}

export function canOfferEyeOfGodReroll(
  state: MatchState,
  profile: UnitProfile,
  rollTxId: string,
  catalog?: RulesetCatalog
): boolean {
  if (!unitHasEyeOfGod(profile, catalog)) return false;
  const dedupKey = `reroll:${rollTxId}`;
  return !hasResolvedInterruptDedupKey(state, dedupKey);
}

/**
 * Mercenaries p. 10 (`Eye of God`): inspect EVERY re-rolled die in the `xD6` pool
 * (not just the 2 kept dice). If ANY die shows `1`, the roll is a Failure, the
 * Observer is taken Down, and its Activation immediately ends.
 */
export function didEyeOfGodRerollTriggerOne(
  allDice: readonly RolledDie[]
): boolean {
  return allDice.some((d) => d.value === 1);
}

export function buildEyeOfGodInterruptFrame(input: {
  frameId: string;
  rollTxId: string;
  observerProfile: UnitProfile;
  rollLabel: string;
  failedTotal: number;
  poolSummary: string;
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    rollTxId,
    observerProfile,
    rollLabel,
    failedTotal,
    poolSummary,
    payload,
  } = input;
  return {
    frameId,
    kind: "post_roll_reroll",
    controllerSide: observerProfile.side,
    sourceUnitId: observerProfile.id,
    actorUnitId: observerProfile.id,
    dedupKey: `reroll:${rollTxId}`,
    title: `Eye of God Re-roll? — [${observerProfile.code}] ${observerProfile.name}`,
    summary: `Failed ${rollLabel} (rolled ${failedTotal}, ${poolSummary}). Re-roll all dice? Warning: if ANY re-rolled die shows 1, the roll fails, [${observerProfile.code}] goes Down, and Activation ends immediately.`,
    options: [
      {
        id: "reroll_eye_of_god",
        label: "👁 Re-roll All Dice (Eye of God)",
        detail: "Re-roll full pool once. Any 1 on any die forces Fail + Down + End Activation.",
        tone: "primary",
        highlightUnitId: observerProfile.id,
      },
      {
        id: "keep_failure",
        label: "Keep Failure",
        detail: "Accept the failed roll without risking going Down.",
        tone: "secondary",
      },
    ],
    payload: {
      ...payload,
      rule: "eye_of_god" satisfies InterruptRuleTag,
      rollTxId,
    },
  };
}

/* ============================================================================
 * 5. `Blessed Icon` / `Unholy Trinket` *Talisman* & `Supreme Pontiff's Crucifix`
 * ========================================================================== */

export function getUnitUnspentTalisman(
  profile: UnitProfile,
  uState: UnitState | undefined,
  _catalog?: RulesetCatalog
): UnspentTalismanSpec | null {
  if (!uState) return null;
  if (
    !uState.flags.includes("blessed_icon_spent") &&
    profileHasAnyRuleToken(profile, ["eq_blessedicon"], ["blessed icon"])
  ) {
    return {
      itemId: "eq_blessedicon",
      label: "Blessed Icon",
      spentFlag: "blessed_icon_spent",
    };
  }
  if (
    !uState.flags.includes("unholy_trinket_spent") &&
    profileHasAnyRuleToken(profile, ["eq_unholytrinket"], ["unholy trinket"])
  ) {
    return {
      itemId: "eq_unholytrinket",
      label: "Unholy Trinket",
      spentFlag: "unholy_trinket_spent",
    };
  }
  return null;
}

export function canOfferTalismanActivationSave(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  uState: UnitState | undefined
): UnspentTalismanSpec | null {
  if (!uState || !isUnitAliveOnBoard(uState, ruleset.statusFlags)) return null;
  if (uState.flags.includes("down")) return null;
  if (unitHasSupremePontiffsCrucifix(profile, ruleset.catalog)) return null;
  if (isActiveJointActivationNonRisky(state, profile.id)) return null;
  return getUnitUnspentTalisman(profile, uState, ruleset.catalog);
}

export function buildTalismanInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  actorProfile: UnitProfile;
  talisman: UnspentTalismanSpec;
  failedRollLabel: string;
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const { frameId, dedupKey, actorProfile, talisman, failedRollLabel, payload } =
    input;
  return {
    frameId,
    kind: "activation_save",
    controllerSide: actorProfile.side,
    sourceUnitId: actorProfile.id,
    actorUnitId: actorProfile.id,
    dedupKey,
    title: `${talisman.label} (Talisman) — [${actorProfile.code}]`,
    summary: `[${actorProfile.code}] failed Risky ${failedRollLabel}. Consume ${talisman.label} (once/game) so the roll stays a Failure but Activation does NOT end?`,
    options: [
      {
        id: "use_talisman",
        label: `✨ Use ${talisman.label} — Keep Activation`,
        detail: "Consumable (once/game): roll remains Failure, Activation continues.",
        tone: "primary",
        highlightUnitId: actorProfile.id,
      },
      {
        id: "let_end",
        label: "Let Activation End",
        detail: `Save ${talisman.label} for later and end Activation now.`,
        tone: "secondary",
      },
    ],
    payload: {
      ...payload,
      rule: "talisman_save" satisfies InterruptRuleTag,
      talisman,
      failedRollLabel,
    },
  };
}

/* ============================================================================
 * 6. `Piece of Silver` (`Luck of the Devil`, Rulebook p. 72)
 *    Stored rules-agnostically in `state.sidePools[side]["silverDice"]`.
 * ========================================================================== */

export function unitHasPieceOfSilver(
  profile: UnitProfile,
  _catalog?: RulesetCatalog
): boolean {
  return profileHasAnyRuleToken(profile, ["eq_pieceofsilver"], ["piece of silver"]);
}

export function sideHasPieceOfSilverBearerInRoster(
  state: MatchState,
  side: Side
): boolean {
  return state.rosters[side].profiles.some((p) => unitHasPieceOfSilver(p));
}

export function sideHasAlivePieceOfSilverBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): boolean {
  for (const p of state.rosters[side].profiles) {
    if (!unitHasPieceOfSilver(p)) continue;
    const u = state.units[p.id];
    // Undeployed (pre-deployment/reinforcement) bearer still counts until taken Out of Action
    if (!u) return true;
    if (!isUnitNonBlocking(u, ruleset.statusFlags)) return true;
  }
  return false;
}

export function initPieceOfSilverPoolsForState(
  state: MatchState,
  ruleset: RulesetConstants
): void {
  for (const side of ["south", "north"] as const) {
    if (sideHasAlivePieceOfSilverBearer(state, ruleset, side)) {
      state.sidePools[side][SILVER_DICE_POOL_KEY] = PIECE_OF_SILVER_INITIAL_DICE;
    } else if (state.sidePools[side][SILVER_DICE_POOL_KEY] !== undefined) {
      delete state.sidePools[side][SILVER_DICE_POOL_KEY];
    }
  }
}

export function getSilverDiceRemaining(
  state: MatchState,
  side: Side,
  ruleset?: RulesetConstants
): number {
  const raw = state.sidePools?.[side]?.[SILVER_DICE_POOL_KEY];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // If bearer is on board and already OoA, immediately report 0
    if (ruleset && !sideHasAlivePieceOfSilverBearer(state, ruleset, side)) {
      return 0;
    }
    return Math.max(0, Math.round(raw));
  }
  // Lazy sandbox / Proving Ground initialization when pool was never initialized explicitly
  if (
    ruleset &&
    sideHasPieceOfSilverBearerInRoster(state, side) &&
    sideHasAlivePieceOfSilverBearer(state, ruleset, side)
  ) {
    return PIECE_OF_SILVER_INITIAL_DICE;
  }
  return 0;
}

export function getSilverDiceRemainingBySide(
  state: MatchState,
  ruleset?: RulesetConstants
): { south: number; north: number } {
  return {
    south: getSilverDiceRemaining(state, "south", ruleset),
    north: getSilverDiceRemaining(state, "north", ruleset),
  };
}

/**
 * Consumes 1 Silver Die for `side` if available (returns `true` if consumed, `false` otherwise).
 * Callers MUST NOT invoke this for Injury Rolls, Bloodbath Rolls, or Roll-Offs (Rulebook pp. 16, 72).
 */
export function consumeSilverDieForSide(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): boolean {
  const avail = getSilverDiceRemaining(state, side, ruleset);
  if (avail <= 0) return false;
  state.sidePools[side][SILVER_DICE_POOL_KEY] = avail - 1;
  return true;
}

/**
 * Rulebook p. 72: if the model with the Piece of Silver is taken Out of Action,
 * any remaining Silver Dice are immediately discarded (`0`).
 * Returns the sides whose remaining Silver Dice were wiped.
 */
export function syncPieceOfSilverPoolOnUnitOoA(
  state: MatchState,
  ruleset: RulesetConstants
): Side[] {
  const wiped: Side[] = [];
  for (const side of ["south", "north"] as const) {
    if (!sideHasPieceOfSilverBearerInRoster(state, side)) continue;
    const alive = sideHasAlivePieceOfSilverBearer(state, ruleset, side);
    if (!alive) {
      const prev = state.sidePools[side][SILVER_DICE_POOL_KEY];
      if (prev === undefined || prev > 0) {
        state.sidePools[side][SILVER_DICE_POOL_KEY] = 0;
        if (prev === undefined || prev > 0) {
          wiped.push(side);
        }
      }
    }
  }
  return wiped;
}

export function getActiveInterruptFrame(
  state: MatchState
): EngineInterruptFrame | null {
  return peekInterruptFrame(state);
}
