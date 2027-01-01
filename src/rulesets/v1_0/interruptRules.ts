import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  computeUnitToPointLoS25D,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  evaluateMovePath3D,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  getTerrainFloorAtPoint,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  pointInPolygon,
  roundCoord,
  type UnitFootprint3D,
} from "../../engine/geometry";
import {
  computeReinforcementRailAnalysis,
  isFootprintCleanAgainstSunkenTrenches,
  validateReinforcementPlacement,
  type ScenarioDescriptor,
} from "../../engine/matchLoop";
import {
  hasResolvedInterruptDedupKey,
  peekInterruptFrame,
} from "../../engine/interruptStack";
import type {
  ClimbEvent,
  EngineInterruptFrame,
  EngineInterruptOption,
  FallEvent,
  ForcedNextActivationState,
  GapJumpEvent,
  MatchState,
  Point2D,
  RolledDie,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import { canUnitBeForcedMoved } from "./combat/keywordsAndArmour";
import {
  isUnitEquipmentDisabled,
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
import {
  canCastGoeticSpell,
  resolveGoeticFuelPool,
} from "./goeticRules";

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
  | "talisman_save"
  | "directional_forced_move"
  | "harrowing_assault"
  | "loudspeakers_move"
  | "ruinous_gospel_weapon"
  | "mocking_reflection_pick"
  | "serpent_moon"
  | "oracle_beast_cloak"
  | "too_proud_to_fall"
  | "fools_reward_pockets"
  | "flower_of_lytos"
  | "petals_of_blood_roses"
  | "astragaloi_bet"
  | "naamahrite_scourge"
  | "rend_the_world_pair"
  | "herodic_press_down"
  | "temporal_assassin_split"
  | "temporal_assassin_redeploy"
  | "time_slip"
  | "temporal_slipstream"
  | "secret_paths_arrival"
  | "rapid_redeploy";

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
  catalog?: RulesetCatalog
): UnspentTalismanSpec | null {
  if (!uState) return null;
  if (
    !uState.flags.includes("blessed_icon_spent") &&
    !isUnitEquipmentDisabled(uState, "eq_blessedicon", catalog) &&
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
    !isUnitEquipmentDisabled(uState, "eq_unholytrinket", catalog) &&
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

/* ============================================================================
 * 7. M8B.2: Turn-Order Hijack Validation & Self-Healing Helpers
 * ========================================================================== */

/**
 * Checks whether a model is currently eligible to be Activated this Turn
 * (alive on board, `!activated`, and not deferred by `Entropy's Arrow` while
 * non-deferred unactivated models remain on its side).
 */
export function isUnitEligibleForTurnHijack(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const profile = findProfileById(state, unitId);
  const u = state.units[unitId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return false;
  if (u.flags.includes("activated")) return false;
  if (u.flags.includes("deferred")) {
    const hasNonDef = state.rosters[profile.side].profiles.some((o) => {
      const ou = state.units[o.id];
      return (
        ou &&
        isUnitAliveOnBoard(ou, ruleset.statusFlags) &&
        !ou.flags.includes("activated") &&
        !ou.flags.includes("deferred")
      );
    });
    if (hasNonDef) return false;
  }
  return true;
}

/**
 * Returns the active `forcedNextActivation` lock ONLY if its target unit is still
 * alive on the board and unactivated; otherwise returns `null` (self-heal guard).
 */
export function resolveValidForcedNextActivation(
  state: MatchState,
  ruleset: RulesetConstants
): ForcedNextActivationState | null {
  const lock = state.forcedNextActivation;
  if (!lock) return null;
  const u = state.units[lock.unitId];
  const p = findProfileById(state, lock.unitId);
  if (!p || !u || p.side !== lock.side) return null;
  if (!isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;
  if (u.flags.includes("activated")) return null;
  return lock;
}

/**
 * Prunes any stale `forcedNextActivation` (e.g. locked target died or left board)
 * so the match can never deadlock.
 */
export function pruneStaleForcedNextActivation(
  draft: MatchState,
  ruleset: RulesetConstants
): ForcedNextActivationState | null {
  const valid = resolveValidForcedNextActivation(draft, ruleset);
  if (!valid && draft.forcedNextActivation) {
    delete draft.forcedNextActivation;
  }
  return valid;
}

/* ============================================================================
 * 8. M8B.2: Arbitrary-Direction Straight-Line Forced Move Solver
 *    (`Puppet Master` D6", `Parasite Grenades` 3", `Atonement Bell` D3")
 * ========================================================================== */

export interface DirectionalForcedMoveEvaluation {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  spentInches: number;
  freeStrikeEnemyIds: string[];
  sheerClimbEvent: ClimbEvent | null;
  gapJumpEvent: GapJumpEvent | null;
  fallEvent: FallEvent | null;
  reason: string | null;
}

function collectOtherActiveUnitBlockers(
  state: MatchState,
  ruleset: RulesetConstants,
  excludeUnitId: string
): UnitFootprint3D[] {
  const blockers: UnitFootprint3D[] = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === excludeUnitId) continue;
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
  return blockers;
}

export function evaluateDirectionalForcedMovePath(
  state: MatchState,
  ruleset: RulesetConstants,
  movedUnitId: string,
  maxInches: number,
  dest: { x: number; y: number; z?: number; rot?: number }
): DirectionalForcedMoveEvaluation {
  const profile = findProfileById(state, movedUnitId);
  const uState = state.units[movedUnitId];
  const fallback = (reason: string): DirectionalForcedMoveEvaluation => ({
    ok: false,
    x: uState?.x ?? dest.x,
    y: uState?.y ?? dest.y,
    z: uState?.z ?? dest.z ?? 0,
    rot: dest.rot ?? uState?.rot ?? 0,
    spentInches: 0,
    freeStrikeEnemyIds: [],
    sheerClimbEvent: null,
    gapJumpEvent: null,
    fallEvent: null,
    reason,
  });

  if (!profile || !uState || !isUnitAliveOnBoard(uState, ruleset.statusFlags)) {
    return fallback("Target unit is unavailable.");
  }
  if (uState.flags.includes("down")) {
    return fallback(`[${profile.code}] is Down and cannot be forced to move (Rulebook p. 23).`);
  }
  if (!canUnitBeForcedMoved(profile, ruleset.catalog)) {
    return fallback(`[${profile.code}] is immune to forced moves.`);
  }

  const dx = dest.x - uState.x;
  const dy = dest.y - uState.y;
  const rawDist = Math.hypot(dx, dy);
  const rot = dest.rot ?? uState.rot;
  if (rawDist <= 1e-3 || maxInches <= 1e-3) {
    return {
      ok: true,
      x: roundCoord(uState.x),
      y: roundCoord(uState.y),
      z: roundCoord(uState.z),
      rot: roundCoord(rot),
      spentInches: 0,
      freeStrikeEnemyIds: [],
      sheerClimbEvent: null,
      gapJumpEvent: null,
      fallEvent: null,
      reason: null,
    };
  }

  // Project strictly along straight line, clamping raw ray endpoint to maxInches
  const clampDist = Math.min(rawDist, maxInches);
  const targetPt: Point2D = {
    x: uState.x + (dx / rawDist) * clampDist,
    y: uState.y + (dy / rawDist) * clampDist,
  };

  const blockers = collectOtherActiveUnitBlockers(state, ruleset, movedUnitId);
  const evalRes = evaluateMovePath3D({
    rawPoints: [{ x: uState.x, y: uState.y }, targetPt],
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
    // Directional forced moves MAY enter <= 1.0" of enemy models (not charging)
    enemyEngagementBuffer: undefined,
  });

  const finalX = roundCoord(evalRes.landingPos.x);
  const finalY = roundCoord(evalRes.landingPos.y);
  const finalZ = roundCoord(evalRes.landingZ);
  const spent = roundCoord(evalRes.clampedEffectiveDist);

  // Detect enemies opposing the forced model whose 1.0" engagement zone is vacated
  // ("make a retreat move" -> triggers standard Rulebook p. 18 Free Strikes!)
  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  const freeStrikeEnemyIds: string[] = [];
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const startGap = measureBaseEdgeDistanceInches(profile, uState, enemy, eu);
    if (startGap > meleeRange + 1e-4) continue;
    const endGap2D = measureBaseEdgeGap2D(
      { center: { x: finalX, y: finalY }, rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const endGap3D = measureBaseEdgeGap3D(endGap2D, finalZ, eu.z);
    if (endGap3D > meleeRange + 1e-4) {
      freeStrikeEnemyIds.push(enemy.id);
    }
  }

  const sheerClimbEvent =
    evalRes.climbEvents.find(
      (c) => c.requiresRiskyRoll !== false && (c.edgeKind ?? "sheer") === "sheer"
    ) ?? null;
  const gapJumpEvent = evalRes.gapJumpEvents[0] ?? null;
  const fallEvent =
    evalRes.fallEvents.find(
      (f) => f.dropInches >= (ruleset.movement.fallMinDropInches ?? 3.0) - 1e-4
    ) ?? null;

  return {
    ok: true,
    x: finalX,
    y: finalY,
    z: finalZ,
    rot: roundCoord(rot),
    spentInches: spent,
    freeStrikeEnemyIds,
    sheerClimbEvent,
    gapJumpEvent,
    fallEvent,
    reason: null,
  };
}

export function buildDirectionalForcedMoveFrame(input: {
  frameId: string;
  dedupKey: string;
  controllerSide: Side;
  actorProfile: UnitProfile;
  movedProfile: UnitProfile;
  maxInches: number;
  sourceLabel: string;
  payload?: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    controllerSide,
    actorProfile,
    movedProfile,
    maxInches,
    sourceLabel,
    payload,
  } = input;
  const distStr = Number.isInteger(maxInches)
    ? `${maxInches}"`
    : `${maxInches.toFixed(1)}"`;
  return {
    frameId,
    kind: "directional_forced_move",
    controllerSide,
    sourceUnitId: movedProfile.id,
    actorUnitId: actorProfile.id,
    dedupKey,
    title: `${sourceLabel} (${distStr}) — Move [${movedProfile.code}] ${movedProfile.name}`,
    summary: `Click on the board to move [${movedProfile.code}] up to ${distStr} in a straight line in any direction (may enter ≤1" of enemies, Retreat triggering Free Strikes, Climb, Jump, or Jump Down), or Skip (0").`,
    options: [
      {
        id: "confirm_forced_move",
        label: `✓ Confirm Move (≤${distStr})`,
        detail: `Move [${movedProfile.code}] to the staged straight-line destination.`,
        tone: "primary",
        highlightUnitId: movedProfile.id,
      },
      {
        id: "skip_forced_move",
        label: 'Skip (0")',
        detail: `Leave [${movedProfile.code}] in place.`,
        tone: "secondary",
      },
    ],
    forcedMoveSpec: {
      movedUnitId: movedProfile.id,
      maxInches,
      allowClimb: true,
      allowJump: true,
      allowJumpDown: true,
      allowRetreat: true,
      allowEnterEnemyMelee: true,
      label: sourceLabel,
    },
    payload: {
      ...(payload ?? {}),
      rule: "directional_forced_move" satisfies InterruptRuleTag,
      movedUnitId: movedProfile.id,
      actorUnitId: actorProfile.id,
      maxInches,
      sourceLabel,
    },
  };
}

/* ============================================================================
 * 9. M8B.2: `Tartarus Claws` `Harrowing Assault` 3" Reposition Validator
 * ========================================================================== */

export function validateHarrowingAssaultDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerUnitId: string,
  excludedVictimId: string,
  dest: { x: number; y: number; z?: number; rot?: number }
): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  spentInches: number;
  adjacentOtherEnemyIds: string[];
  reason: string | null;
} {
  const profile = findProfileById(state, attackerUnitId);
  const uState = state.units[attackerUnitId];
  if (!profile || !uState || !isUnitAliveOnBoard(uState, ruleset.statusFlags)) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      spentInches: 0,
      adjacentOtherEnemyIds: [],
      reason: "Attacker unavailable.",
    };
  }
  const rot = dest.rot ?? uState.rot;
  const blockers = collectOtherActiveUnitBlockers(state, ruleset, attackerUnitId);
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
    maxMove: 3.0,
    fly: Boolean(profile.fly),
    autoSnapZ: true,
    clampToMove: true,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    // Harrowing Assault permits entering <= 1.0" of another enemy without Free Strikes
    enemyEngagementBuffer: undefined,
  });

  const finalPos: Point2D = {
    x: roundCoord(evalRes.landingPos.x),
    y: roundCoord(evalRes.landingPos.y),
  };
  const finalZ = roundCoord(evalRes.landingZ);
  const spent = roundCoord(evalRes.clampedEffectiveDist);

  if (evalRes.effectiveMoveDist > 3.0 + 0.08) {
    return {
      ok: false,
      x: finalPos.x,
      y: finalPos.y,
      z: finalZ,
      rot: roundCoord(rot),
      spentInches: spent,
      adjacentOtherEnemyIds: [],
      reason: 'Destination exceeds 3.0" Harrowing Assault move.',
    };
  }
  if (Math.hypot(finalPos.x - dest.x, finalPos.y - dest.y) > 0.35) {
    return {
      ok: false,
      x: finalPos.x,
      y: finalPos.y,
      z: finalZ,
      rot: roundCoord(rot),
      spentInches: spent,
      adjacentOtherEnemyIds: [],
      reason: 'Harrowing Assault destination is blocked or exceeds 3.0" reach.',
    };
  }

  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  const adjacentOtherEnemyIds: string[] = [];
  for (const enemy of state.rosters[enemySide].profiles) {
    if (enemy.id === excludedVictimId) continue;
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: finalPos, rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, finalZ, eu.z);
    if (g3 <= meleeRange + 1e-3) {
      adjacentOtherEnemyIds.push(enemy.id);
    }
  }

  return {
    ok: true,
    x: finalPos.x,
    y: finalPos.y,
    z: finalZ,
    rot: roundCoord(rot),
    spentInches: spent,
    adjacentOtherEnemyIds,
    reason: null,
  };
}

export function buildHarrowingAssaultFrame(input: {
  frameId: string;
  dedupKey: string;
  attackerProfile: UnitProfile;
  victimProfile: UnitProfile;
}): EngineInterruptFrame {
  const { frameId, dedupKey, attackerProfile, victimProfile } = input;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: attackerProfile.side,
    sourceUnitId: attackerProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Harrowing Assault (3") — [${attackerProfile.code}] ${attackerProfile.name}`,
    summary: `Tartarus Claws took [${victimProfile.code}] Down/OoA! Move [${attackerProfile.code}] up to 3" without Free Strikes — ending ≤1" of another enemy grants a bonus Fight ACTION against it.`,
    options: [
      {
        id: "confirm_harrowing",
        label: '✓ Confirm 3" Assault Move',
        detail: 'Move to staged spot (≤3", 0 Free Strikes). Ending ≤1" of another enemy grants a bonus Fight!',
        tone: "primary",
        highlightUnitId: attackerProfile.id,
      },
      {
        id: "skip_harrowing",
        label: "Skip",
        detail: "Remain in current position (does not consume Harrowing Assault if skipped).",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: attackerProfile.id,
      rolledAllowanceInches: 3,
      forbidEnemyEngagementZone: false,
      minEnemyClearanceInches: 0,
      mode: "harrowing_assault",
    },
    payload: {
      rule: "harrowing_assault" satisfies InterruptRuleTag,
      attackerId: attackerProfile.id,
      victimId: victimProfile.id,
    },
  };
}

/* ============================================================================
 * 10. M8B.2: `Loudspeakers` 3" Forced-Charge Chorus Validator & Optimal Step
 * ========================================================================== */

export function findNearestVisibleEnemyForUnit(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { enemyProfile: UnitProfile; gapInches: number } | null {
  const profile = findProfileById(state, unitId);
  const uState = state.units[unitId];
  if (!profile || !uState || !isUnitAliveOnBoard(uState, ruleset.statusFlags)) {
    return null;
  }
  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const unitOccluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
  let best: { enemyProfile: UnitProfile; gapInches: number } | null = null;
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const los = computeLoS25D({
      observerProfile: profile,
      observerState: uState,
      targetProfile: enemy,
      targetState: eu,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags ?? ["infinite_height"],
      unitOccluders,
    });
    if (los.status === "BLOCKED") continue;
    const gap = measureBaseEdgeDistanceInches(profile, uState, enemy, eu);
    if (!best || gap < best.gapInches - 1e-4) {
      best = { enemyProfile: enemy, gapInches: roundCoord(gap) };
    }
  }
  return best;
}

export function computeOptimalLoudspeakersDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  moverUnitId: string
): {
  x: number;
  y: number;
  z: number;
  rot: number;
  spentInches: number;
  enteredEnemyMelee: boolean;
  nearestVisibleEnemyId: string | null;
} | null {
  const profile = findProfileById(state, moverUnitId);
  const uState = state.units[moverUnitId];
  if (!profile || !uState || !isUnitAliveOnBoard(uState, ruleset.statusFlags)) {
    return null;
  }
  if (uState.flags.includes("down") || !canUnitBeForcedMoved(profile, ruleset.catalog)) {
    return null;
  }
  const nearest = findNearestVisibleEnemyForUnit(state, ruleset, moverUnitId);
  const blockers = collectOtherActiveUnitBlockers(state, ruleset, moverUnitId);
  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;

  let targetPt: Point2D;
  if (nearest) {
    const eu = state.units[nearest.enemyProfile.id]!;
    const dx = eu.x - uState.x;
    const dy = eu.y - uState.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-4) {
      return {
        x: roundCoord(uState.x),
        y: roundCoord(uState.y),
        z: roundCoord(uState.z),
        rot: roundCoord(uState.rot),
        spentInches: 0,
        enteredEnemyMelee: nearest.gapInches <= meleeRange + 1e-3,
        nearestVisibleEnemyId: nearest.enemyProfile.id,
      };
    }
    const step = Math.min(3.0, len);
    targetPt = {
      x: uState.x + (dx / len) * step,
      y: uState.y + (dy / len) * step,
    };
  } else {
    // Advance 3" toward center/enemy side when no enemy is visible
    const dirY = profile.side === "south" ? 1 : -1;
    targetPt = { x: uState.x, y: uState.y + dirY * 3.0 };
  }

  const evalRes = evaluateMovePath3D({
    rawPoints: [{ x: uState.x, y: uState.y }, targetPt],
    startZ: uState.z,
    rot: uState.rot,
    base: profile.base,
    effHeight: getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags),
    maxMove: 3.0,
    fly: Boolean(profile.fly),
    autoSnapZ: true,
    clampToMove: true,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    enemyEngagementBuffer: undefined,
  });

  const finalPos: Point2D = {
    x: roundCoord(evalRes.landingPos.x),
    y: roundCoord(evalRes.landingPos.y),
  };
  const finalZ = roundCoord(evalRes.landingZ);

  let enteredEnemyMelee = false;
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: finalPos, rot: uState.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    if (measureBaseEdgeGap3D(g2, finalZ, eu.z) <= meleeRange + 1e-3) {
      enteredEnemyMelee = true;
      break;
    }
  }

  return {
    x: finalPos.x,
    y: finalPos.y,
    z: finalZ,
    rot: roundCoord(uState.rot),
    spentInches: roundCoord(evalRes.clampedEffectiveDist),
    enteredEnemyMelee,
    nearestVisibleEnemyId: nearest?.enemyProfile.id ?? null,
  };
}

export function validateLoudspeakersMoveDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  moverUnitId: string,
  nearestVisibleEnemyId: string | null,
  dest: { x: number; y: number; z?: number; rot?: number }
): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  spentInches: number;
  enteredEnemyMelee: boolean;
  reason: string | null;
} {
  const profile = findProfileById(state, moverUnitId);
  const uState = state.units[moverUnitId];
  if (!profile || !uState || !isUnitAliveOnBoard(uState, ruleset.statusFlags)) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      spentInches: 0,
      enteredEnemyMelee: false,
      reason: "Unit unavailable.",
    };
  }
  const rot = dest.rot ?? uState.rot;
  const blockers = collectOtherActiveUnitBlockers(state, ruleset, moverUnitId);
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
    maxMove: 3.0,
    fly: Boolean(profile.fly),
    autoSnapZ: true,
    clampToMove: true,
    terrain: state.terrain,
    movementRules: ruleset.movement,
    blockers,
    board: state.board,
    enemyEngagementBuffer: undefined,
  });

  const finalPos: Point2D = {
    x: roundCoord(evalRes.landingPos.x),
    y: roundCoord(evalRes.landingPos.y),
  };
  const finalZ = roundCoord(evalRes.landingZ);
  const spent = roundCoord(evalRes.clampedEffectiveDist);

  if (evalRes.effectiveMoveDist > 3.0 + 0.08) {
    return {
      ok: false,
      x: finalPos.x,
      y: finalPos.y,
      z: finalZ,
      rot: roundCoord(rot),
      spentInches: spent,
      enteredEnemyMelee: false,
      reason: 'Loudspeakers move cannot exceed 3.0".',
    };
  }

  if (nearestVisibleEnemyId && spent > 0.05) {
    const enemyProf = findProfileById(state, nearestVisibleEnemyId);
    const enemyU = state.units[nearestVisibleEnemyId];
    if (enemyProf && enemyU && isUnitAliveOnBoard(enemyU, ruleset.statusFlags)) {
      const startGap = measureBaseEdgeDistanceInches(profile, uState, enemyProf, enemyU);
      const endGap2 = measureBaseEdgeGap2D(
        { center: finalPos, rot, base: profile.base },
        { center: { x: enemyU.x, y: enemyU.y }, rot: enemyU.rot, base: enemyProf.base }
      ).gap2D;
      const endGap = measureBaseEdgeGap3D(endGap2, finalZ, enemyU.z);
      const optimal = computeOptimalLoudspeakersDestination(state, ruleset, moverUnitId);
      let optGap = startGap;
      if (optimal) {
        const og2 = measureBaseEdgeGap2D(
          { center: { x: optimal.x, y: optimal.y }, rot: optimal.rot, base: profile.base },
          { center: { x: enemyU.x, y: enemyU.y }, rot: enemyU.rot, base: enemyProf.base }
        ).gap2D;
        optGap = measureBaseEdgeGap3D(og2, optimal.z, enemyU.z);
      }
      if (endGap > startGap - 0.05 || endGap > optGap + 0.35) {
        return {
          ok: false,
          x: finalPos.x,
          y: finalPos.y,
          z: finalZ,
          rot: roundCoord(rot),
          spentInches: spent,
          enteredEnemyMelee: false,
          reason: `Loudspeakers: must finish as close as possible to nearest visible enemy [${enemyProf.code}].`,
        };
      }
    }
  }

  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  let enteredEnemyMelee = false;
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: finalPos, rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    if (measureBaseEdgeGap3D(g2, finalZ, eu.z) <= meleeRange + 1e-3) {
      enteredEnemyMelee = true;
      break;
    }
  }

  return {
    ok: true,
    x: finalPos.x,
    y: finalPos.y,
    z: finalZ,
    rot: roundCoord(rot),
    spentInches: spent,
    enteredEnemyMelee,
    reason: null,
  };
}

export function buildLoudspeakersMoveFrame(input: {
  frameId: string;
  dedupKey: string;
  prophetProfile: UnitProfile;
  moverProfile: UnitProfile;
  nearestVisibleEnemy: UnitProfile | null;
}): EngineInterruptFrame {
  const { frameId, dedupKey, prophetProfile, moverProfile, nearestVisibleEnemy } =
    input;
  const targetNote = nearestVisibleEnemy
    ? `Must end as close as possible to nearest visible enemy [${nearestVisibleEnemy.code}] (may enter ≤1" counting as charging).`
    : `No enemies visible — may move freely up to 3" or Skip.`;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: moverProfile.side,
    sourceUnitId: moverProfile.id,
    actorUnitId: prophetProfile.id,
    commandedUnitId: moverProfile.id,
    dedupKey,
    title: `Loudspeakers (3") — [${moverProfile.code}] ${moverProfile.name}`,
    summary: `[${prophetProfile.code}] blared Loudspeakers! ${targetNote}`,
    options: [
      {
        id: "auto_advance_loudspeakers",
        label: nearestVisibleEnemy
          ? `📢 Advance 3" → [${nearestVisibleEnemy.code}]`
          : '✓ Confirm 3" Move',
        detail: nearestVisibleEnemy
          ? `Move [${moverProfile.code}] up to 3" directly toward [${nearestVisibleEnemy.code}].`
          : `Move [${moverProfile.code}] to the staged spot (≤3").`,
        tone: "primary",
        highlightUnitId: moverProfile.id,
      },
      {
        id: "confirm_loudspeakers",
        label: '✓ Confirm Staged Spot',
        detail: `Move [${moverProfile.code}] to your clicked board destination.`,
        tone: "secondary",
        highlightUnitId: moverProfile.id,
      },
      {
        id: "skip_loudspeakers",
        label: 'Stay Put (0")',
        detail: `Leave [${moverProfile.code}] in place.`,
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: moverProfile.id,
      rolledAllowanceInches: 3,
      forbidEnemyEngagementZone: false,
      minEnemyClearanceInches: 0,
      mode: "loudspeakers",
    },
    payload: {
      rule: "loudspeakers_move" satisfies InterruptRuleTag,
      prophetId: prophetProfile.id,
      moverUnitId: moverProfile.id,
      nearestVisibleEnemyId: nearestVisibleEnemy?.id ?? null,
    },
  };
}

/* ============================================================================
 * 11. Goetic Reactive Interrupts (`M8B.3a`):
 *     - `Blessing of the Serpent Moon` (pre-Injury `-1/-2/-3 INJURY MODIFIER`)
 *     - `Oracle Beast Cloak` (post-Injury `-> No Effect`, 1/Turn, blocked by Bestial Cloak)
 *     - `Too Proud to Fall` (post-`Down` -> remain standing & keep Activation alive)
 *     - `Fool's Reward` (`Fill Pockets` opponent repeat loop)
 * ========================================================================== */

export function canOfferSerpentMoonInterrupt(
  state: MatchState,
  ruleset: RulesetConstants,
  defenderId: string,
  dedupKey: string
): {
  canOffer: boolean;
  maxAffordableSin: 0 | 2 | 4 | 6;
  freeByBrandOfMoloch: boolean;
  fuelKind: "sin" | "blood";
} {
  if (hasResolvedInterruptDedupKey(state, dedupKey)) {
    return { canOffer: false, maxAffordableSin: 0, freeByBrandOfMoloch: false, fuelKind: "sin" };
  }
  const check = canCastGoeticSpell(
    state,
    ruleset,
    defenderId,
    "up_blessingoftheserpentmoon",
    { requestedTier: 2 }
  );
  if (!check.canCast) {
    return {
      canOffer: false,
      maxAffordableSin: 0,
      freeByBrandOfMoloch: false,
      fuelKind: check.fuelKind,
    };
  }
  if (check.freeByBrandOfMoloch) {
    return {
      canOffer: true,
      maxAffordableSin: 6,
      freeByBrandOfMoloch: true,
      fuelKind: check.fuelKind,
    };
  }
  const maxSin: 0 | 2 | 4 | 6 =
    check.totalAvailableFuel >= 6
      ? 6
      : check.totalAvailableFuel >= 4
      ? 4
      : check.totalAvailableFuel >= 2
      ? 2
      : 0;
  return {
    canOffer: maxSin >= 2,
    maxAffordableSin: maxSin,
    freeByBrandOfMoloch: false,
    fuelKind: check.fuelKind,
  };
}

export function buildSerpentMoonInterruptFrame(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  frameId: string;
  dedupKey: string;
  defenderProfile: UnitProfile;
  sourceLabel: string;
  maxAffordableSin: 2 | 4 | 6;
  freeByBrandOfMoloch: boolean;
  fuelKind: "sin" | "blood";
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    defenderProfile,
    sourceLabel,
    maxAffordableSin,
    freeByBrandOfMoloch,
    fuelKind,
    payload,
  } = input;
  const fuelWord = fuelKind === "blood" ? "Blood" : "Sin";
  const options: EngineInterruptOption[] = [];
  const costByOptionId: Record<string, number> = { skip: 0 };

  if (freeByBrandOfMoloch) {
    options.push({
      id: "serpent_6",
      label: "🌙 Serpent Moon −3 Injury Mod (FREE MAX • Brand of Moloch)",
      detail: "Brand of Moloch casts Blessing of the Serpent Moon at maximum tier (-3 INJURY MODIFIER) for 0 cost.",
      tone: "primary",
      highlightUnitId: defenderProfile.id,
    });
    costByOptionId.serpent_6 = 0;
  } else {
    if (maxAffordableSin >= 6) {
      options.push({
        id: "serpent_6",
        label: `🌙 −3 Injury Mod (6 ${fuelWord})`,
        detail: `Spend 6 ${fuelWord} for −3 INJURY MODIFIER (unaffected by IGNORE ARMOUR; total −Mod cap −3).`,
        tone: "primary",
        highlightUnitId: defenderProfile.id,
      });
      costByOptionId.serpent_6 = 6;
    }
    if (maxAffordableSin >= 4) {
      options.push({
        id: "serpent_4",
        label: `🌙 −2 Injury Mod (4 ${fuelWord})`,
        detail: `Spend 4 ${fuelWord} for −2 INJURY MODIFIER (unaffected by IGNORE ARMOUR).`,
        tone: "primary",
        highlightUnitId: defenderProfile.id,
      });
      costByOptionId.serpent_4 = 4;
    }
    options.push({
      id: "serpent_2",
      label: `🌙 −1 Injury Mod (2 ${fuelWord})`,
      detail: `Spend 2 ${fuelWord} for −1 INJURY MODIFIER (unaffected by IGNORE ARMOUR).`,
      tone: "primary",
      highlightUnitId: defenderProfile.id,
    });
    costByOptionId.serpent_2 = 2;
  }

  options.push({
    id: "skip",
    label: "Skip",
    detail: `Do not cast Blessing of the Serpent Moon; roll Injury normally.`,
    tone: "secondary",
  });

  return {
    frameId,
    kind: "custom_choice",
    controllerSide: defenderProfile.side,
    sourceUnitId: defenderProfile.id,
    dedupKey,
    title: `Blessing of the Serpent Moon — [${defenderProfile.code}] ${defenderProfile.name}`,
    summary: `Incoming Injury Roll (${sourceLabel}) on [${defenderProfile.code}]. Cast Blessing of the Serpent Moon for −1/−2/−3 INJURY MODIFIER?`,
    options,
    donorSpec: {
      casterId: defenderProfile.id,
      side: defenderProfile.side,
      fuelKind,
      costByOptionId,
      freeByOverride: freeByBrandOfMoloch,
      overrideLabel: freeByBrandOfMoloch ? "Brand of Moloch FREE [MAX]" : undefined,
    },
    payload: {
      ...payload,
      rule: "serpent_moon" satisfies InterruptRuleTag,
      defenderId: defenderProfile.id,
      maxAffordableSin,
      freeByBrandOfMoloch,
    },
  };
}

export function canOfferOracleBeastCloakInterrupt(
  state: MatchState,
  ruleset: RulesetConstants,
  defenderId: string,
  injuryOutcome: string,
  dedupKey: string
): {
  canOffer: boolean;
  freeByBrandOfMoloch: boolean;
  fuelKind: "sin" | "blood";
} {
  // Never nag on No Effect (Court p. 13)
  if (injuryOutcome === "NO_EFFECT") {
    return { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" };
  }
  if (hasResolvedInterruptDedupKey(state, dedupKey)) {
    return { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" };
  }
  const check = canCastGoeticSpell(
    state,
    ruleset,
    defenderId,
    "up_oraclebeastcloak"
  );
  return {
    canOffer: check.canCast,
    freeByBrandOfMoloch: check.freeByBrandOfMoloch,
    fuelKind: check.fuelKind,
  };
}

export function buildOracleBeastCloakInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  defenderProfile: UnitProfile;
  injurySummaryLabel: string;
  freeByBrandOfMoloch: boolean;
  fuelKind: "sin" | "blood";
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    defenderProfile,
    injurySummaryLabel,
    freeByBrandOfMoloch,
    fuelKind,
    payload,
  } = input;
  const fuelWord = fuelKind === "blood" ? "Blood" : "Sin";
  const costLabel = freeByBrandOfMoloch ? "FREE • Brand of Moloch" : `3 ${fuelWord}`;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: defenderProfile.side,
    sourceUnitId: defenderProfile.id,
    dedupKey,
    title: `Oracle Beast Cloak — [${defenderProfile.code}] ${defenderProfile.name}`,
    summary: `[${defenderProfile.code}] suffered ${injurySummaryLabel}. Cast Oracle Beast Cloak (once per Turn) to change this Injury Roll to No Effect?`,
    options: [
      {
        id: "cast_oracle_cloak",
        label: `🔮 Cast Oracle Beast Cloak (${costLabel}) → No Effect`,
        detail: "Changes this Injury Roll result to No Effect (once per Turn; keyword riders still evaluate).",
        tone: "primary",
        highlightUnitId: defenderProfile.id,
      },
      {
        id: "accept_injury",
        label: "Accept Result",
        detail: `Apply ${injurySummaryLabel} normally.`,
        tone: "secondary",
      },
    ],
    donorSpec: {
      casterId: defenderProfile.id,
      side: defenderProfile.side,
      fuelKind,
      costByOptionId: {
        cast_oracle_cloak: freeByBrandOfMoloch ? 0 : 3,
        accept_injury: 0,
      },
      freeByOverride: freeByBrandOfMoloch,
      overrideLabel: freeByBrandOfMoloch ? "Brand of Moloch FREE" : undefined,
    },
    payload: {
      ...payload,
      rule: "oracle_beast_cloak" satisfies InterruptRuleTag,
      defenderId: defenderProfile.id,
      injurySummaryLabel,
      freeByBrandOfMoloch,
    },
  };
}

export function canOfferTooProudToFallInterrupt(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  dedupKey: string
): {
  canOffer: boolean;
  freeByBrandOfMoloch: boolean;
  fuelKind: "sin" | "blood";
} {
  if (hasResolvedInterruptDedupKey(state, dedupKey)) {
    return { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" };
  }
  const u = state.units[unitId];
  if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { canOffer: false, freeByBrandOfMoloch: false, fuelKind: "sin" };
  }
  const check = canCastGoeticSpell(
    state,
    ruleset,
    unitId,
    "up_goetic_pride_tooproudtofall"
  );
  return {
    canOffer: check.canCast,
    freeByBrandOfMoloch: check.freeByBrandOfMoloch,
    fuelKind: check.fuelKind,
  };
}

export function buildTooProudToFallInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  defenderProfile: UnitProfile;
  sourceLabel: string;
  freeByBrandOfMoloch: boolean;
  fuelKind: "sin" | "blood";
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    defenderProfile,
    sourceLabel,
    freeByBrandOfMoloch,
    fuelKind,
    payload,
  } = input;
  const fuelWord = fuelKind === "blood" ? "Blood" : "Sin";
  const costLabel = freeByBrandOfMoloch ? "FREE • Brand of Moloch" : `2 ${fuelWord}`;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: defenderProfile.side,
    sourceUnitId: defenderProfile.id,
    dedupKey,
    title: `Too Proud to Fall — [${defenderProfile.code}] ${defenderProfile.name}`,
    summary: `[${defenderProfile.code}] was taken Down (${sourceLabel}). Cast Too Proud to Fall to ignore the Down result and remain standing (keeping Blood/TOUGH effects)?`,
    options: [
      {
        id: "cast_too_proud",
        label: `👑 Cast Too Proud to Fall (${costLabel}) — Stay Standing`,
        detail: "Remain standing (and preserve Activation if currently active).",
        tone: "primary",
        highlightUnitId: defenderProfile.id,
      },
      {
        id: "fall_down",
        label: "Fall Down",
        detail: "Accept the Down result.",
        tone: "secondary",
      },
    ],
    donorSpec: {
      casterId: defenderProfile.id,
      side: defenderProfile.side,
      fuelKind,
      costByOptionId: {
        cast_too_proud: freeByBrandOfMoloch ? 0 : 2,
        fall_down: 0,
      },
      freeByOverride: freeByBrandOfMoloch,
      overrideLabel: freeByBrandOfMoloch ? "Brand of Moloch FREE" : undefined,
    },
    payload: {
      ...payload,
      rule: "too_proud_to_fall" satisfies InterruptRuleTag,
      defenderId: defenderProfile.id,
      freeByBrandOfMoloch,
    },
  };
}

export function buildFoolsRewardPocketsInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  casterProfile: UnitProfile;
  targetProfile: UnitProfile;
  priorFills: number;
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const { frameId, dedupKey, casterProfile, targetProfile, priorFills, payload } =
    input;
  const nextDucats = 10 + 5 * Math.max(0, Math.round(priorFills));
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: targetProfile.side,
    sourceUnitId: targetProfile.id,
    actorUnitId: casterProfile.id,
    dedupKey,
    title: `Fool's Reward — Fill Pockets? [${targetProfile.code}]`,
    summary: `[${targetProfile.code}] survived Fool's Reward from [${casterProfile.code}]! Fill Pockets for +${nextDucats} Ducats (and suffer another 8" FLAMETHROWER, SHRAPNEL attack) or Decline?`,
    options: [
      {
        id: "fill_pockets",
        label: `💰 Fill Pockets (+${nextDucats}D & Take Hit)`,
        detail: `Gain +${nextDucats} Ducats to Strongbox, then [${casterProfile.code}] immediately makes another Fool's Reward attack.`,
        tone: "danger",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "decline_pockets",
        label: "Decline (End Spell)",
        detail: "Take no more Ducats and end Fool's Reward.",
        tone: "secondary",
      },
    ],
    payload: {
      ...payload,
      rule: "fools_reward_pockets" satisfies InterruptRuleTag,
      casterId: casterProfile.id,
      targetId: targetProfile.id,
      priorFills,
      nextDucats,
    },
  };
}

export function getInterruptPoolSummaryForUI(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string,
  side: Side
) {
  return resolveGoeticFuelPool(state, ruleset, side, casterId);
}

/* ============================================================================
 * M8B.3b: Court Active Battlekit Interrupt Builders & Geometry Helpers
 * (`Flower of Lytos`, `Petals of Blood Roses`, `Astrágaloi`,
 *  `Naamahrite Scourge`, `Spear of Apollyon`, `Herodic Hammer` Press Down)
 * ========================================================================== */

export function buildFlowerOfLytosInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  chargerProfile: UnitProfile;
  targetProfile: UnitProfile;
  rolledChargeBonus: number;
  targetPullMaxInches: number;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    chargerProfile,
    targetProfile,
    rolledChargeBonus,
    targetPullMaxInches,
  } = input;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: chargerProfile.side,
    sourceUnitId: chargerProfile.id,
    actorUnitId: chargerProfile.id,
    dedupKey,
    title: `Flower of Lytos — [${chargerProfile.code}] ${chargerProfile.name}`,
    summary: `Rolled Charge Bonus +${rolledChargeBonus}". Consume Flower of Lytos to stay put and pull [${targetProfile.code}] up to ${targetPullMaxInches.toFixed(1)}" toward [${chargerProfile.code}] (still counts as charging)?`,
    options: [
      {
        id: "use_flower_of_lytos",
        label: `🌸 Use Flower of Lytos (Pull [${targetProfile.code}] ≤${targetPullMaxInches.toFixed(1)}")`,
        detail: `Consumes Flower of Lytos; [${targetProfile.code}] makes a forced charge move toward [${chargerProfile.code}].`,
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "normal_charge",
        label: "Normal Charge Move",
        detail: "Keep Flower of Lytos for later and move normally.",
        tone: "secondary",
      },
    ],
    payload: {
      rule: "flower_of_lytos" satisfies InterruptRuleTag,
      chargerId: chargerProfile.id,
      targetId: targetProfile.id,
      rolledChargeBonus,
      targetPullMaxInches,
    },
  };
}

export interface PetalsShiftCandidateEval {
  ok: boolean;
  point: { x: number; y: number; z: number };
  distInches: number;
  reason: string | null;
}

/**
 * Validates a `Petals of Blood Roses` shifted BLAST center point:
 * - Must be on the board and at exact `shiftDistInches` (±0.15") from `currentBlastCenter`.
 * - Must have 2.5D Line of Sight to the original target of the attack (`originalTargetUnitId` or `originalTargetPoint`).
 */
export function evaluatePetalsBlastShiftPoint(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  currentBlastCenter: { x: number; y: number; z: number };
  shiftDistInches: number;
  candidate: { x: number; y: number; z?: number };
  originalTargetUnitId?: string | null;
  originalTargetPoint?: { x: number; y: number; z: number } | null;
}): PetalsShiftCandidateEval {
  const {
    state,
    ruleset,
    currentBlastCenter,
    shiftDistInches,
    candidate,
    originalTargetUnitId,
    originalTargetPoint,
  } = input;
  const x = roundCoord(candidate.x);
  const y = roundCoord(candidate.y);
  const z =
    typeof candidate.z === "number" && Number.isFinite(candidate.z)
      ? roundCoord(candidate.z)
      : roundCoord(
          getTerrainFloorAtPoint(
            { x, y },
            state.terrain,
            ruleset.movement.impassableTag || "impassable"
          )
        );
  const pt = { x, y, z };
  const dist2D = Math.hypot(x - currentBlastCenter.x, y - currentBlastCenter.y);
  if (x < 0 || x > state.board.width || y < 0 || y > state.board.height) {
    return {
      ok: false,
      point: pt,
      distInches: roundCoord(dist2D),
      reason: "Shifted BLAST point lies off the battlefield.",
    };
  }
  if (Math.abs(dist2D - shiftDistInches) > 0.15) {
    return {
      ok: false,
      point: pt,
      distInches: roundCoord(dist2D),
      reason: `Must be exactly ${shiftDistInches}" from current BLAST center (got ${dist2D.toFixed(2)}").`,
    };
  }

  // Reject points buried inside solid impassable terrain (cannot place BLAST center inside a solid wall)
  const impTag = ruleset.movement.impassableTag || "impassable";
  for (const piece of state.terrain) {
    if (
      piece.tags.includes(impTag) &&
      piece.points.length >= 3 &&
      z < piece.blockingZ - 1e-4 &&
      pointInPolygon({ x, y }, piece.points)
    ) {
      return {
        ok: false,
        point: pt,
        distInches: roundCoord(dist2D),
        reason: "Cannot place shifted BLAST center inside impassable terrain.",
      };
    }
  }

  // Verify 2.5D LoS between chosen point and the original target of the attack
  const origProf = originalTargetUnitId
    ? findProfileById(state, originalTargetUnitId)
    : undefined;
  const origState = originalTargetUnitId
    ? state.units[originalTargetUnitId]
    : undefined;
  const excludeIds: string[] = originalTargetUnitId ? [originalTargetUnitId] : [];
  // Exclude any model whose base contains the shifted BLAST point (Pride p. 19 explicitly allows targeting a model's base)
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (excludeIds.includes(p.id)) continue;
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const rad = Math.max(
        getBaseRadiiInches(p.base).rx,
        getBaseRadiiInches(p.base).ry
      );
      if (Math.hypot(x - u.x, y - u.y) <= rad + 0.05) {
        excludeIds.push(p.id);
      }
    }
  }
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    excludeIds
  );

  if (origProf && origState && !isUnitNonBlocking(origState, ruleset.statusFlags)) {
    const los = computeUnitToPointLoS25D({
      observerProfile: origProf,
      observerState: origState,
      targetPoint: { x, y, z },
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      unitOccluders,
    });
    if (los.status === "BLOCKED") {
      return {
        ok: false,
        point: pt,
        distInches: roundCoord(dist2D),
        reason: `No 2.5D Line of Sight between shifted point and original target [${origProf.code}].`,
      };
    }
    return { ok: true, point: pt, distInches: roundCoord(dist2D), reason: null };
  }

  // Ground-point original target fallback: probe LoS from originalTargetPoint to candidate point
  const refPt = originalTargetPoint ?? currentBlastCenter;
  const probeProfile: UnitProfile = {
    id: "__petals_probe__",
    code: "PRB",
    name: "Probe",
    unitType: "Probe",
    side: "south",
    base: { kind: "round", mm: 25 },
    silhouetteHeight: 0.5,
    move: 0,
    fly: false,
    keywords: [],
    auras: [],
  };
  const probeState: UnitState = {
    x: refPt.x,
    y: refPt.y,
    z: refPt.z,
    rot: 0,
    markers: {},
    flags: [],
  };
  const los = computeUnitToPointLoS25D({
    observerProfile: probeProfile,
    observerState: probeState,
    targetPoint: { x, y, z },
    terrain: state.terrain,
    statusFlags: ruleset.statusFlags,
    infiniteHeightTags: ruleset.los?.infiniteHeightTags,
    unitOccluders,
  });
  if (los.status === "BLOCKED") {
    return {
      ok: false,
      point: pt,
      distInches: roundCoord(dist2D),
      reason: "No 2.5D Line of Sight between shifted point and original target point.",
    };
  }
  return { ok: true, point: pt, distInches: roundCoord(dist2D), reason: null };
}

/**
 * Samples 36 bearings on the exact `shiftDistInches` ring around `currentBlastCenter`
 * and picks the legal point with LoS to the original target that minimizes friendly hits
 * and maximizes enemy hits (`null` if zero legal points exist -> attack misses!).
 */
export function findBestPetalsBlastShiftPoint(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  defenderSide: Side;
  currentBlastCenter: { x: number; y: number; z: number };
  shiftDistInches: number;
  blastRadiusInches: number;
  originalTargetUnitId?: string | null;
  originalTargetPoint?: { x: number; y: number; z: number } | null;
}): {
  bestPoint: { x: number; y: number; z: number } | null;
  legalPoints: Array<{ x: number; y: number; z: number }>;
} {
  const {
    state,
    ruleset,
    defenderSide,
    currentBlastCenter,
    shiftDistInches,
    blastRadiusInches,
    originalTargetUnitId,
    originalTargetPoint,
  } = input;

  const legalPoints: Array<{ x: number; y: number; z: number }> = [];
  let bestPoint: { x: number; y: number; z: number } | null = null;
  let bestScore = -Infinity;

  const steps = 36;
  for (let i = 0; i < steps; i++) {
    const ang = (i / steps) * Math.PI * 2;
    const cx = roundCoord(currentBlastCenter.x + Math.cos(ang) * shiftDistInches);
    const cy = roundCoord(currentBlastCenter.y + Math.sin(ang) * shiftDistInches);
    const ev = evaluatePetalsBlastShiftPoint({
      state,
      ruleset,
      currentBlastCenter,
      shiftDistInches,
      candidate: { x: cx, y: cy },
      originalTargetUnitId,
      originalTargetPoint,
    });
    if (!ev.ok) continue;
    legalPoints.push(ev.point);

    // Score: heavily avoid hitting own models (especially DEMONIC/ELITE), reward splashing enemy models
    let score = 0;
    for (const s of ["south", "north"] as const) {
      for (const p of state.rosters[s].profiles) {
        const u = state.units[p.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
        const rad =
          p.base.kind === "round"
            ? (p.base.mm * 0.5) / 25.4
            : Math.max(p.base.widthMm, p.base.lengthMm) * 0.5 / 25.4;
        const gap = Math.max(
          0,
          Math.hypot(u.x - ev.point.x, u.y - ev.point.y) - rad
        );
        const gap3D = Math.hypot(gap, u.z - ev.point.z);
        if (gap3D <= blastRadiusInches + 1e-4) {
          if (p.side === defenderSide) {
            score -= 100;
          } else {
            score += 40;
          }
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestPoint = ev.point;
    }
  }

  return { bestPoint, legalPoints };
}

export function buildPetalsOfBloodRosesDecideFrame(input: {
  frameId: string;
  dedupKey: string;
  defenderSide: Side;
  bearerProfile: UnitProfile;
  attackerProfile: UnitProfile;
  weaponLabel: string;
  blastRadiusInches: number;
  protectedDemonicCodes: readonly string[];
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    defenderSide,
    bearerProfile,
    attackerProfile,
    weaponLabel,
    blastRadiusInches,
    protectedDemonicCodes,
    payload,
  } = input;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: defenderSide,
    sourceUnitId: bearerProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Petals of Blood Roses — [${bearerProfile.code}] ${bearerProfile.name}`,
    summary: `[${attackerProfile.code}]'s ${weaponLabel} (BLAST ${blastRadiusInches}") hits DEMONIC ally ${protectedDemonicCodes.join(", ")} within 3" of [${bearerProfile.code}]. Roll 1D6" to shift the BLAST center?`,
    options: [
      {
        id: "use_petals",
        label: '🌹 Shift BLAST 1D6" (Petals of Blood Roses)',
        detail: 'Roll 1D6" and move the BLAST center exactly that distance (with LoS to original target; misses if impossible).',
        tone: "primary",
        highlightUnitId: bearerProfile.id,
      },
      {
        id: "decline_petals",
        label: "Decline",
        detail: "Leave BLAST center where it landed.",
        tone: "secondary",
      },
    ],
    payload: {
      ...payload,
      rule: "petals_of_blood_roses" satisfies InterruptRuleTag,
      phase: "decide",
      bearerId: bearerProfile.id,
      defenderSide,
      blastRadiusInches,
    },
  };
}

export function buildPetalsOfBloodRosesPlaceFrame(input: {
  frameId: string;
  dedupKey: string;
  defenderSide: Side;
  bearerProfile: UnitProfile;
  attackerProfile: UnitProfile;
  rolledShiftInches: number;
  blastRadiusInches: number;
  bestPoint: { x: number; y: number; z: number };
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    defenderSide,
    bearerProfile,
    attackerProfile,
    rolledShiftInches,
    blastRadiusInches,
    bestPoint,
    payload,
  } = input;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: defenderSide,
    sourceUnitId: bearerProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Petals of Blood Roses — Shift BLAST ${rolledShiftInches}"`,
    summary: `Rolled 1D6 = ${rolledShiftInches}". Click a point on the ${rolledShiftInches}" ring (with LoS to original target) or confirm optimal safe shift (${bestPoint.x.toFixed(1)}, ${bestPoint.y.toFixed(1)}).`,
    options: [
      {
        id: "confirm_shift",
        label: `🌹 Shift BLAST ${rolledShiftInches}" → (${bestPoint.x.toFixed(1)}, ${bestPoint.y.toFixed(1)})`,
        detail: `Moves BLAST ${blastRadiusInches}" center exactly ${rolledShiftInches}" and recomputes all hits.`,
        tone: "primary",
        highlightUnitId: bearerProfile.id,
      },
    ],
    payload: {
      ...payload,
      rule: "petals_of_blood_roses" satisfies InterruptRuleTag,
      phase: "place",
      bearerId: bearerProfile.id,
      defenderSide,
      rolledShiftInches,
      blastRadiusInches,
      defaultShiftPoint: bestPoint,
    },
  };
}

export function buildAstragaloiBetInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  actorProfile: UnitProfile;
  targetProfile: UnitProfile;
}): EngineInterruptFrame {
  const { frameId, dedupKey, actorProfile, targetProfile } = input;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: targetProfile.side,
    sourceUnitId: actorProfile.id,
    actorUnitId: actorProfile.id,
    dedupKey,
    title: `Astrágaloi (Tempt Fate) — Bet for [${targetProfile.code}]`,
    summary: `[${actorProfile.code}] targets [${targetProfile.code}] with Tempt Fate! Place your mandatory 2D6 bet:`,
    options: [
      {
        id: "bet_under_7",
        label: "🎲 Less than 7 (2–6)",
        detail: "Correct: +1 Sin on caster. Wrong: +1 Sin & target Down.",
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "bet_exact_7",
        label: "🎲 Exactly 7",
        detail: "Correct: +1 Blessing on target (0 Sin). Wrong: +3 Sin & target Down.",
        tone: "danger",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "bet_over_7",
        label: "🎲 More than 7 (8–12)",
        detail: "Correct: +1 Sin on caster. Wrong: +1 Sin & target Down.",
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
    ],
    payload: {
      rule: "astragaloi_bet" satisfies InterruptRuleTag,
      actorId: actorProfile.id,
      targetId: targetProfile.id,
    },
  };
}

export function buildNaamahriteScourgeInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const { frameId, dedupKey, attackerProfile, targetProfile, payload } = input;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: targetProfile.side,
    sourceUnitId: targetProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Naamahrite Scourge — As the Tyrant Made Us [${targetProfile.code}]`,
    summary: `[${attackerProfile.code}] hit [${targetProfile.code}] with Naamahrite Scourge! Choose:`,
    options: [
      {
        id: "ignore_armour",
        label: "⚔ Add IGNORE ARMOUR (Minor Hit → No Effect)",
        detail: "This Injury Roll gains IGNORE ARMOUR, and Minor Hit counts as No Effect.",
        tone: "danger",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "grant_sin",
        label: `😈 Grant +1 SIN to [${attackerProfile.code}]`,
        detail: `Keep normal Armour & Minor Hit, and place +1 SIN MARKER on [${attackerProfile.code}].`,
        tone: "primary",
        highlightUnitId: attackerProfile.id,
      },
    ],
    payload: {
      ...payload,
      rule: "naamahrite_scourge" satisfies InterruptRuleTag,
      attackerId: attackerProfile.id,
      targetId: targetProfile.id,
    },
  };
}

export function buildHerodicPressDownInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  actionKey: string;
}): EngineInterruptFrame {
  const { frameId, dedupKey, attackerProfile, targetProfile, actionKey } = input;
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: attackerProfile.side,
    sourceUnitId: attackerProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Herodic Hammer (Press Down) — [${attackerProfile.code}]`,
    summary: `[${targetProfile.code}] (non-ELITE ≤32mm) survived Herodic Hammer! Immediately make a 2nd Melee Attack against [${targetProfile.code}]?`,
    options: [
      {
        id: "press_down_attack",
        label: `🔨 Press Down — Bonus Melee Attack vs [${targetProfile.code}]`,
        detail: "Immediate 2nd Herodic Hammer attack against the same target (does not generate a 3rd).",
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "decline_press_down",
        label: "Decline",
        detail: "Do not make the bonus attack.",
        tone: "secondary",
      },
    ],
    payload: {
      rule: "herodic_press_down" satisfies InterruptRuleTag,
      attackerId: attackerProfile.id,
      targetId: targetProfile.id,
      actionKey,
    },
  };
}

export function buildRendTheWorldPairInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  actorProfile: UnitProfile;
  rolledDice: readonly number[];
  touchedModels: ReadonlyArray<{
    unitId: string;
    code: string;
    name: string;
    isSelf: boolean;
    isFriendly: boolean;
  }>;
  optimalPairings: ReadonlyArray<{ unitId: string; dieIndex: number; dieValue: number }>;
  payload: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    actorProfile,
    rolledDice,
    touchedModels,
    optimalPairings,
    payload,
  } = input;
  const codeById = new Map(touchedModels.map((m) => [m.unitId, m.code]));
  const optimalSummary = optimalPairings
    .map((p) => `[${codeById.get(p.unitId) ?? p.unitId}] +${p.dieValue}🩸`)
    .join(" · ");

  const options: EngineInterruptOption[] = [
    {
      id: "pair_optimal",
      label: `⚡ Apply Optimal Pairing (${optimalSummary})`,
      detail: "Assigns lowest rolled D6 to wielder and highest rolled D6s to enemy models.",
      tone: "primary",
      highlightUnitId: actorProfile.id,
    },
  ];

  // If 2+ pairings with distinct dice values, offer reversed pairing option for full player agency
  if (optimalPairings.length >= 2) {
    const revDice = [...optimalPairings.map((p) => ({ dieIndex: p.dieIndex, dieValue: p.dieValue }))].reverse();
    const altPairings = optimalPairings.map((p, idx) => ({
      unitId: p.unitId,
      dieIndex: revDice[idx]!.dieIndex,
      dieValue: revDice[idx]!.dieValue,
    }));
    const altSummary = altPairings
      .map((p) => `[${codeById.get(p.unitId) ?? p.unitId}] +${p.dieValue}🩸`)
      .join(" · ");
    if (altSummary !== optimalSummary) {
      options.push({
        id: "pair_alt",
        label: `Alternate Pairing (${altSummary})`,
        detail: "Assign swapped dice across the touched models (keeping >=1 die on wielder).",
        tone: "secondary",
        highlightUnitId: actorProfile.id,
      });
    }
  }

  return {
    frameId,
    kind: "custom_choice",
    controllerSide: actorProfile.side,
    sourceUnitId: actorProfile.id,
    actorUnitId: actorProfile.id,
    dedupKey,
    title: `Spear of Apollyon (Rend the World) — Assign ${rolledDice.length}D6`,
    summary: `Rolled [${rolledDice.join(", ")}] across ${touchedModels.length} touched model(s). Assign 1 die per model (at least 1 die must pair with [${actorProfile.code}]):`,
    options,
    payload: {
      ...payload,
      rule: "rend_the_world_pair" satisfies InterruptRuleTag,
      actorId: actorProfile.id,
      rolledDice: [...rolledDice],
      touchedModels: touchedModels.map((m) => ({ ...m })),
      optimalPairings: optimalPairings.map((p) => ({ ...p })),
    },
  };
}

/* ============================================================================
 * M8B.4 — Assassins of Alamut & Iron Sultanate Timeline / Teleport Interrupts
 * ========================================================================== */

function validateStandableRedeployPose(
  state: MatchState,
  ruleset: RulesetConstants,
  unitProfile: UnitProfile,
  dest: { x: number; y: number; z?: number; rot?: number }
): { ok: true; x: number; y: number; z: number; rot: number } | { ok: false; reason: string } {
  const rot = normalizeDegrees(
    typeof dest.rot === "number"
      ? dest.rot
      : state.units[unitProfile.id]?.rot ?? (unitProfile.side === "south" ? 0 : 180)
  );
  const center: Point2D = { x: roundCoord(dest.x), y: roundCoord(dest.y) };
  const supX = baseSupportRadiusInWorldDir(rot, unitProfile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, unitProfile.base, { x: 0, y: 1 });
  if (
    center.x < supX - 1e-3 ||
    center.x > state.board.width - supX + 1e-3 ||
    center.y < supY - 1e-3 ||
    center.y > state.board.height - supY + 1e-3
  ) {
    return { ok: false, reason: "Destination extends outside the battlefield edge." };
  }

  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const z =
    typeof dest.z === "number" && Number.isFinite(dest.z)
      ? roundCoord(dest.z)
      : roundCoord(getTerrainFloorAtPoint(center, state.terrain, impassableTag));
  const footprint = { center, rot, base: unitProfile.base };
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];
  const effHeight = state.units[unitProfile.id]
    ? getEffectiveSilhouetteHeight(unitProfile, state.units[unitProfile.id]!, ruleset.statusFlags)
    : unitProfile.silhouetteHeight;

  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    if (
      piece.undersideZ !== undefined &&
      z + effHeight <= piece.undersideZ + 1e-4
    ) {
      continue;
    }
    const isImp =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(piece, z, effHeight, impassableTag);
    const isBar =
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, z, effHeight);
    const isSheer =
      piece.floorZ > z + freeStep + 1e-4 &&
      !piece.tags.some((t) => slopeTags.includes(t)) &&
      !piece.tags.includes("ladder");
    if (!isImp && !isBar && !isSheer) continue;
    if (
      pointInPolygon(center, piece.points) ||
      areBaseAndPolygonOverlapping2D(footprint, piece.points, 1e-3)
    ) {
      return {
        ok: false,
        reason: `Destination clips impassable/solid terrain (${piece.label}).`,
      };
    }
  }

  if (!isFootprintCleanAgainstSunkenTrenches(footprint, z, state.terrain, trenchTag)) {
    return { ok: false, reason: "Destination straddles a sunken trench wall." };
  }

  for (const sideKey of ["south", "north"] as const) {
    for (const other of state.rosters[sideKey].profiles) {
      if (other.id === unitProfile.id) continue;
      const ou = state.units[other.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      if (
        Math.abs(z - ou.z) < 2.0 &&
        areBasesOverlapping2D(footprint, {
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: other.base,
        })
      ) {
        return { ok: false, reason: `Destination overlaps [${other.code}].` };
      }
    }
  }

  return { ok: true, x: center.x, y: center.y, z, rot };
}

/**
 * Shared validator for `Temporal Assassin` (Target 2 redeploy) and `Bow of Alamut`
 * (*Temporal Slipstream*): legal standable non-overlapping pose within `<= 1.0"` of `anchorUnitId`.
 */
export function validateTargetRingRedeployDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  anchorUnitId: string,
  dest: { x: number; y: number; z?: number; rot?: number },
  maxGapInches = 1.0
): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  gapInches: number;
  reason: string | null;
} {
  const profile = findProfileById(state, unitId);
  const anchorProf = findProfileById(state, anchorUnitId);
  const anchorState = state.units[anchorUnitId];
  if (!profile || !anchorProf || !anchorState || isUnitNonBlocking(anchorState, ruleset.statusFlags)) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      gapInches: 99,
      reason: "Anchor model is no longer active on the battlefield.",
    };
  }
  const stand = validateStandableRedeployPose(state, ruleset, profile, dest);
  if (!stand.ok) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      gapInches: 99,
      reason: stand.reason,
    };
  }
  const gap2D = measureBaseEdgeGap2D(
    { center: { x: stand.x, y: stand.y }, rot: stand.rot, base: profile.base },
    { center: { x: anchorState.x, y: anchorState.y }, rot: anchorState.rot, base: anchorProf.base }
  ).gap2D;
  const gap3D = roundCoord(measureBaseEdgeGap3D(gap2D, stand.z, anchorState.z));
  if (gap3D > maxGapInches + 1e-3) {
    return {
      ok: false,
      x: stand.x,
      y: stand.y,
      z: stand.z,
      rot: stand.rot,
      gapInches: gap3D,
      reason: `Must redeploy within ${maxGapInches.toFixed(1)}" of [${anchorProf.code}] (currently ${gap3D.toFixed(2)}").`,
    };
  }
  return {
    ok: true,
    x: stand.x,
    y: stand.y,
    z: stand.z,
    rot: stand.rot,
    gapInches: gap3D,
    reason: null,
  };
}

export function findBestLegalTargetRingSpot(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  anchorUnitId: string,
  maxGapInches = 1.0
): { x: number; y: number; z: number; rot: number } | null {
  const profile = findProfileById(state, unitId);
  const uState = state.units[unitId];
  const anchorProf = findProfileById(state, anchorUnitId);
  const anchorState = state.units[anchorUnitId];
  if (!profile || !anchorProf || !anchorState || isUnitNonBlocking(anchorState, ruleset.statusFlags)) {
    return null;
  }
  const uR = Math.max(getBaseRadiiInches(profile.base).rx, getBaseRadiiInches(profile.base).ry);
  const aR = Math.max(getBaseRadiiInches(anchorProf.base).rx, getBaseRadiiInches(anchorProf.base).ry);
  const baseAngle = uState
    ? Math.atan2(uState.y - anchorState.y, uState.x - anchorState.x)
    : profile.side === "south"
    ? -Math.PI * 0.5
    : Math.PI * 0.5;
  const ringOffsets = [0.05, 0.35, 0.7, 0.92];
  for (const offset of ringOffsets) {
    const r = uR + aR + Math.min(maxGapInches - 0.02, offset);
    for (let k = 0; k < 24; k++) {
      const step = k === 0 ? 0 : k % 2 === 1 ? Math.ceil(k / 2) : -Math.ceil(k / 2);
      const ang = baseAngle + (step * Math.PI * 2) / 24;
      const cx = roundCoord(anchorState.x + Math.cos(ang) * r);
      const cy = roundCoord(anchorState.y + Math.sin(ang) * r);
      const check = validateTargetRingRedeployDestination(
        state,
        ruleset,
        unitId,
        anchorUnitId,
        { x: cx, y: cy, z: anchorState.z, rot: uState?.rot },
        maxGapInches
      );
      if (check.ok) {
        return { x: check.x, y: check.y, z: check.z, rot: check.rot };
      }
      const checkAutoZ = validateTargetRingRedeployDestination(
        state,
        ruleset,
        unitId,
        anchorUnitId,
        { x: cx, y: cy, rot: uState?.rot },
        maxGapInches
      );
      if (checkAutoZ.ok) {
        return { x: checkAutoZ.x, y: checkAutoZ.y, z: checkAutoZ.z, rot: checkAutoZ.rot };
      }
    }
  }
  return null;
}

/**
 * `Time Slip` (Sultanate p. 13):
 * Legal standable non-overlapping pose within `<= 6.0"` center-to-center of current
 * position and strictly `> 1.0"` away from all live enemy models.
 */
export function validateTimeSlipDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  assassinId: string,
  dest: { x: number; y: number; z?: number; rot?: number }
): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  centerDistInches: number;
  reason: string | null;
} {
  const profile = findProfileById(state, assassinId);
  const uState = state.units[assassinId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      centerDistInches: 99,
      reason: "Assassin is no longer active on the battlefield.",
    };
  }
  const stand = validateStandableRedeployPose(state, ruleset, profile, dest);
  if (!stand.ok) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      centerDistInches: 99,
      reason: stand.reason,
    };
  }
  const centerDist = roundCoord(Math.hypot(stand.x - uState.x, stand.y - uState.y));
  if (centerDist > 6.0 + 1e-3) {
    return {
      ok: false,
      x: stand.x,
      y: stand.y,
      z: stand.z,
      rot: stand.rot,
      centerDistInches: centerDist,
      reason: `Time Slip must finish ≤6.0" center-to-center (currently ${centerDist.toFixed(2)}").`,
    };
  }
  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
  for (const enemy of state.rosters[enemySide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      { center: { x: stand.x, y: stand.y }, rot: stand.rot, base: profile.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: enemy.base }
    ).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, stand.z, eu.z);
    if (g3 <= meleeRange + 1e-3) {
      return {
        ok: false,
        x: stand.x,
        y: stand.y,
        z: stand.z,
        rot: stand.rot,
        centerDistInches: centerDist,
        reason: `Time Slip must finish >1.0" from [${enemy.code}] (currently ${g3.toFixed(2)}").`,
      };
    }
  }
  return {
    ok: true,
    x: stand.x,
    y: stand.y,
    z: stand.z,
    rot: stand.rot,
    centerDistInches: centerDist,
    reason: null,
  };
}

export function findBestTimeSlipSpot(
  state: MatchState,
  ruleset: RulesetConstants,
  assassinId: string,
  avoidPoint?: { x: number; y: number } | null
): { x: number; y: number; z: number; rot: number } | null {
  const profile = findProfileById(state, assassinId);
  const uState = state.units[assassinId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) return null;
  const enemySide: Side = profile.side === "south" ? "north" : "south";
  const awayFrom = avoidPoint ?? (() => {
    let best: { x: number; y: number; d: number } | null = null;
    for (const ep of state.rosters[enemySide].profiles) {
      const eu = state.units[ep.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const d = Math.hypot(eu.x - uState.x, eu.y - uState.y);
      if (!best || d < best.d) best = { x: eu.x, y: eu.y, d };
    }
    return best ? { x: best.x, y: best.y } : { x: uState.x, y: profile.side === "south" ? uState.y + 4 : uState.y - 4 };
  })();

  const baseAngle = Math.atan2(uState.y - awayFrom.y, uState.x - awayFrom.x);
  let bestSpot: { x: number; y: number; z: number; rot: number; score: number } | null = null;
  for (const r of [5.8, 4.5, 3.2, 2.0]) {
    for (let k = 0; k < 24; k++) {
      const ang = baseAngle + (k * Math.PI * 2) / 24;
      const cx = roundCoord(uState.x + Math.cos(ang) * r);
      const cy = roundCoord(uState.y + Math.sin(ang) * r);
      const ev = validateTimeSlipDestination(state, ruleset, assassinId, {
        x: cx,
        y: cy,
        rot: uState.rot,
      });
      if (!ev.ok) continue;
      const distFromAvoid = Math.hypot(ev.x - awayFrom.x, ev.y - awayFrom.y);
      const score = distFromAvoid + ev.centerDistInches * 0.25;
      if (!bestSpot || score > bestSpot.score) {
        bestSpot = { x: ev.x, y: ev.y, z: ev.z, rot: ev.rot, score };
      }
    }
    if (bestSpot) break;
  }
  return bestSpot
    ? { x: bestSpot.x, y: bestSpot.y, z: bestSpot.z, rot: bestSpot.rot }
    : null;
}

export function buildTemporalAssassinSplitFrame(input: {
  frameId: string;
  dedupKey: string;
  assassinProfile: UnitProfile;
  primaryTargetProfile: UnitProfile;
  chargeAllowanceInches: number;
  secondTargetCandidates: ReadonlyArray<{
    targetId: string;
    code: string;
    name: string;
    gap3D: number;
  }>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    assassinProfile,
    primaryTargetProfile,
    chargeAllowanceInches,
    secondTargetCandidates,
  } = input;
  const options: EngineInterruptOption[] = secondTargetCandidates.map((c) => ({
    id: `split:${c.targetId}`,
    label: `⏳ Split Through Time → [${primaryTargetProfile.code}] then [${c.code}]`,
    detail: `Charge [${primaryTargetProfile.code}] (${chargeAllowanceInches.toFixed(
      1
    )}" reach), Fight with 1 Melee Weapon, blink ≤1" to [${c.code}] (${c.gap3D.toFixed(
      1
    )}" away) & Fight again.`,
    tone: "primary",
    highlightUnitId: c.targetId,
  }));
  options.push({
    id: "standard_charge",
    label: `Standard Single-Target Charge → [${primaryTargetProfile.code}]`,
    detail: "Decline Temporal Assassin split and Charge normally.",
    tone: "secondary",
    highlightUnitId: primaryTargetProfile.id,
  });
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: assassinProfile.side,
    sourceUnitId: assassinProfile.id,
    actorUnitId: assassinProfile.id,
    dedupKey,
    title: `Temporal Assassin — Split Through Time? ([${assassinProfile.code}])`,
    summary: `Rolled Charge reach ${chargeAllowanceInches.toFixed(
      1
    )}" vs [${primaryTargetProfile.code}]. Pick a 2nd enemy within 12" & LoS to strike in parallel timelines (neither target interposes), or Charge normally.`,
    options,
    payload: {
      rule: "temporal_assassin_split" satisfies InterruptRuleTag,
      assassinId: assassinProfile.id,
      primaryTargetId: primaryTargetProfile.id,
      chargeAllowanceInches,
      secondTargetIds: secondTargetCandidates.map((c) => c.targetId),
    },
  };
}

export function buildTemporalAssassinRedeployFrame(input: {
  frameId: string;
  dedupKey: string;
  assassinProfile: UnitProfile;
  target2Profile: UnitProfile;
  weaponId: string;
  weaponSlotKey?: string;
}): EngineInterruptFrame {
  const { frameId, dedupKey, assassinProfile, target2Profile, weaponId, weaponSlotKey } = input;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: assassinProfile.side,
    sourceUnitId: assassinProfile.id,
    actorUnitId: assassinProfile.id,
    dedupKey,
    title: `Temporal Assassin — Blink to [${target2Profile.code}] (≤1")`,
    summary: `Click within 1.0" of [${target2Profile.code}] ${target2Profile.name} to redeploy [${assassinProfile.code}] and resolve the 2nd Fight ACTION with the same Melee Weapon.`,
    options: [
      {
        id: "confirm_evade",
        label: `⏳ Blink to ≤1" of [${target2Profile.code}] & Fight`,
        detail: "Redeploy within 1.0\" of Target 2 and immediately unlock the 2nd Fight ACTION.",
        tone: "primary",
        highlightUnitId: target2Profile.id,
      },
      {
        id: "skip_redeploy",
        label: "Skip 2nd Timeline",
        detail: "Remain in current position and lock Fight for this Activation.",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: assassinProfile.id,
      rolledAllowanceInches: 1.0,
      forbidEnemyEngagementZone: false,
      minEnemyClearanceInches: 0,
      mode: "temporal_assassin_redeploy",
      anchorUnitId: target2Profile.id,
    },
    payload: {
      rule: "temporal_assassin_redeploy" satisfies InterruptRuleTag,
      assassinId: assassinProfile.id,
      target2Id: target2Profile.id,
      weaponId,
      weaponSlotKey: weaponSlotKey ?? "",
    },
  };
}

export function buildTemporalSlipstreamFrame(input: {
  frameId: string;
  dedupKey: string;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
}): EngineInterruptFrame {
  const { frameId, dedupKey, attackerProfile, targetProfile } = input;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: attackerProfile.side,
    sourceUnitId: attackerProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Bow of Alamut — Temporal Slipstream (≤1" of [${targetProfile.code}])`,
    summary: `Blood placed on surviving [${targetProfile.code}]! Click a legal spot within 1.0" of [${targetProfile.code}] to blink through the slipstream, or Stay Put.`,
    options: [
      {
        id: "confirm_evade",
        label: `🏹 Slipstream Blink (≤1" of [${targetProfile.code}])`,
        detail: "Redeploy within 1.0\" of the wounded target ignoring distance and obstacles.",
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "stay_put",
        label: "Stay Put",
        detail: "Keep current firing position.",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: attackerProfile.id,
      rolledAllowanceInches: 1.0,
      forbidEnemyEngagementZone: false,
      minEnemyClearanceInches: 0,
      mode: "temporal_slipstream",
      anchorUnitId: targetProfile.id,
    },
    payload: {
      rule: "temporal_slipstream" satisfies InterruptRuleTag,
      attackerId: attackerProfile.id,
      targetId: targetProfile.id,
    },
  };
}

export function buildTimeSlipInterruptFrame(input: {
  frameId: string;
  dedupKey: string;
  assassinProfile: UnitProfile;
  attackerProfile: UnitProfile;
  weaponLabel: string;
  isRetreatFreeStrike?: boolean;
  isPostScatter?: boolean;
  payload?: Record<string, unknown>;
}): EngineInterruptFrame {
  const {
    frameId,
    dedupKey,
    assassinProfile,
    attackerProfile,
    weaponLabel,
    isRetreatFreeStrike,
    isPostScatter,
    payload,
  } = input;
  const contextNote = isPostScatter
    ? " Attack scattered — blink ≤6\" (>1\" from all enemies) BEFORE BLAST hits are determined!"
    : isRetreatFreeStrike
    ? " Failed Retreat Free Strike — blinking ≤6\" (>1\" from all enemies) immediately ends the retreat move!"
    : " Click a legal spot ≤6.0\" center-to-center (>1.0\" from all enemies) or Stay Put.";
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: assassinProfile.side,
    sourceUnitId: assassinProfile.id,
    actorUnitId: attackerProfile.id,
    dedupKey,
    title: `Time Slip — [${assassinProfile.code}] ${assassinProfile.name}`,
    summary: `[${attackerProfile.code}] missed [${assassinProfile.code}] with ${weaponLabel}.${contextNote}`,
    options: [
      {
        id: "confirm_evade",
        label: '⏳ Time Slip (Redeploy ≤6")',
        detail: isRetreatFreeStrike
          ? 'Blink ≤6.0" (>1" from all enemies) and end the retreat move immediately.'
          : 'Blink ≤6.0" center-to-center (>1.0" from all enemies; 0 Free Strikes).',
        tone: "primary",
        highlightUnitId: assassinProfile.id,
      },
      {
        id: "stay_put",
        label: "Stay Put",
        detail: isPostScatter
          ? "Remain in place and resolve BLAST hits normally."
          : isRetreatFreeStrike
          ? "Continue the staged retreat normally."
          : "Decline Time Slip and remain in place.",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: assassinProfile.id,
      rolledAllowanceInches: 6.0,
      maxCenterToCenterInches: 6.0,
      forbidEnemyEngagementZone: true,
      minEnemyClearanceInches: 1.0,
      mode: "time_slip",
    },
    payload: {
      ...(payload ?? {}),
      rule: "time_slip" satisfies InterruptRuleTag,
      assassinId: assassinProfile.id,
      attackerId: attackerProfile.id,
      isRetreatFreeStrike: Boolean(isRetreatFreeStrike),
      isPostScatter: Boolean(isPostScatter),
    },
  };
}

export function validateSecretPathsArrivalDestination(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor | null | undefined,
  assassinId: string,
  dest: { x: number; y: number; z?: number; rot?: number }
): {
  ok: boolean;
  x: number;
  y: number;
  z: number;
  rot: number;
  reason: string | null;
} {
  const res = validateReinforcementPlacement(state, ruleset, descriptor, {
    unitId: assassinId,
    x: dest.x,
    y: dest.y,
    z: dest.z,
    rot: dest.rot,
    ignoreTurnOrder: true,
    clampFlushToEdge: true,
    allFourEdges: true,
  });
  if (!res.ok) {
    return {
      ok: false,
      x: dest.x,
      y: dest.y,
      z: dest.z ?? 0,
      rot: dest.rot ?? 0,
      reason: res.reason,
    };
  }
  return {
    ok: true,
    x: res.x,
    y: res.y,
    z: res.z,
    rot: res.rot,
    reason: null,
  };
}

export function findBestSecretPathsArrivalSpot(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor | null | undefined,
  assassinProfile: UnitProfile
): { x: number; y: number; z: number; rot: number } | null {
  const analysis = computeReinforcementRailAnalysis(
    state,
    ruleset,
    descriptor,
    assassinProfile,
    undefined,
    { allFourEdges: true }
  );
  if (!analysis.hasAnyLegalSpot || analysis.legalCenterSegments.length === 0) {
    return null;
  }
  const rot = assassinProfile.side === "south" ? 0 : 180;
  // Prefer forward/flank edges (West/East or enemy edge) with largest clearance
  const sortedSegs = [...analysis.legalCenterSegments].sort((a, b) => {
    const lenA = Math.hypot(a.p2.x - a.p1.x, a.p2.y - a.p1.y);
    const lenB = Math.hypot(b.p2.x - b.p1.x, b.p2.y - b.p1.y);
    return lenB - lenA;
  });
  for (const seg of sortedSegs) {
    const mid = {
      x: roundCoord((seg.p1.x + seg.p2.x) * 0.5),
      y: roundCoord((seg.p1.y + seg.p2.y) * 0.5),
    };
    const ev = validateSecretPathsArrivalDestination(
      state,
      ruleset,
      descriptor,
      assassinProfile.id,
      { x: mid.x, y: mid.y, rot }
    );
    if (ev.ok) return { x: ev.x, y: ev.y, z: ev.z, rot: ev.rot };
    const evStart = validateSecretPathsArrivalDestination(
      state,
      ruleset,
      descriptor,
      assassinProfile.id,
      { x: seg.p1.x, y: seg.p1.y, rot }
    );
    if (evStart.ok) return { x: evStart.x, y: evStart.y, z: evStart.z, rot: evStart.rot };
  }
  return null;
}

export function buildSecretPathsArrivalFrame(input: {
  frameId: string;
  dedupKey: string;
  assassinProfile: UnitProfile;
  hasAnyLegalEdgeSpot: boolean;
}): EngineInterruptFrame {
  const { frameId, dedupKey, assassinProfile, hasAnyLegalEdgeSpot } = input;
  const options: EngineInterruptOption[] = [];
  if (hasAnyLegalEdgeSpot) {
    options.push({
      id: "confirm_evade",
      label: '🌑 Arrive on Battlefield Edge (>8" from Enemies)',
      detail:
        "Deploy in contact with any legal N/S/E/W edge (>8.0\" from all enemies) and continue Activation normally.",
      tone: "primary",
      highlightUnitId: assassinProfile.id,
    });
  } else {
    options.push({
      id: "cannot_arrive_pass",
      label: "Cannot Arrive (All Edges Blocked)",
      detail:
        "No battlefield edge point is >8.0\" from all enemies right now. Remain in Secret Paths reserve until next Turn.",
      tone: "secondary",
    });
  }
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: assassinProfile.side,
    sourceUnitId: assassinProfile.id,
    actorUnitId: assassinProfile.id,
    dedupKey,
    title: `Secret Paths Arrival — [${assassinProfile.code}] ${assassinProfile.name}`,
    summary: hasAnyLegalEdgeSpot
      ? `Click any green battlefield edge segment (North/South/East/West, >8.0" from all enemies) to deploy [${assassinProfile.code}] and immediately begin its Activation.`
      : `All 4 battlefield edges are currently blocked within 8.0" of enemy models. Pass arrival for this Turn to remain in reserve.`,
    options,
    evadeSpec: {
      evadeUnitId: assassinProfile.id,
      rolledAllowanceInches: hasAnyLegalEdgeSpot ? 99 : null,
      forbidEnemyEngagementZone: true,
      minEnemyClearanceInches: 8.0,
      mode: "secret_paths_arrival",
      edgeArrival: true,
    },
    payload: {
      rule: "secret_paths_arrival" satisfies InterruptRuleTag,
      assassinId: assassinProfile.id,
      hasAnyLegalEdgeSpot,
    },
  };
}

export function buildRapidRedeployPickUnitFrame(input: {
  frameId: string;
  dedupKey: string;
  silahdarProfile: UnitProfile;
  eligibleUnits: ReadonlyArray<{ id: string; code: string; name: string }>;
}): EngineInterruptFrame {
  const { frameId, dedupKey, silahdarProfile, eligibleUnits } = input;
  const options: EngineInterruptOption[] = eligibleUnits.map((u) => ({
    id: `pick:${u.id}`,
    label: `🔁 Redeploy [${u.code}] ${u.name}`,
    detail: `Move [${u.code}] to any legal standard deployment spot before Infiltrators deploy.`,
    tone: "primary",
    highlightUnitId: u.id,
  }));
  options.push({
    id: "skip_rapid_redeploy",
    label: "Skip Rapid Redeployment",
    detail: "Keep all models in their current deployed positions.",
    tone: "secondary",
  });
  return {
    frameId,
    kind: "custom_choice",
    controllerSide: silahdarProfile.side,
    sourceUnitId: silahdarProfile.id,
    actorUnitId: silahdarProfile.id,
    dedupKey,
    title: `Silahdar Rapid Redeployment — [${silahdarProfile.code}]`,
    summary:
      "Both warbands finished standard deployment (before Infiltrators). Pick 1 friendly model to redeploy inside your Deployment Zone, or Skip.",
    options,
    payload: {
      rule: "rapid_redeploy" satisfies InterruptRuleTag,
      phase: "pick_unit",
      silahdarId: silahdarProfile.id,
    },
  };
}

export function buildRapidRedeployPlaceFrame(input: {
  frameId: string;
  dedupKey: string;
  silahdarProfile: UnitProfile;
  targetProfile: UnitProfile;
}): EngineInterruptFrame {
  const { frameId, dedupKey, silahdarProfile, targetProfile } = input;
  return {
    frameId,
    kind: "evade_reposition",
    controllerSide: silahdarProfile.side,
    sourceUnitId: targetProfile.id,
    actorUnitId: silahdarProfile.id,
    dedupKey,
    title: `Rapid Redeployment — Place [${targetProfile.code}]`,
    summary: `Click any legal spot in your Deployment Zone to redeploy [${targetProfile.code}] ${targetProfile.name}, or Cancel.`,
    options: [
      {
        id: "confirm_evade",
        label: `✓ Confirm Redeploy [${targetProfile.code}]`,
        tone: "primary",
        highlightUnitId: targetProfile.id,
      },
      {
        id: "skip_rapid_redeploy",
        label: "Keep Current Position",
        tone: "secondary",
      },
    ],
    evadeSpec: {
      evadeUnitId: targetProfile.id,
      rolledAllowanceInches: 99,
      forbidEnemyEngagementZone: false,
      minEnemyClearanceInches: 0,
      mode: "rapid_redeploy",
      deployAnywhereInScenarioMode: true,
    },
    payload: {
      rule: "rapid_redeploy" satisfies InterruptRuleTag,
      phase: "place",
      silahdarId: silahdarProfile.id,
      targetUnitId: targetProfile.id,
    },
  };
}
