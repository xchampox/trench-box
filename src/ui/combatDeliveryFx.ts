/**
 * Attack Delivery FX Classifier, Multi-Step Step-1 Nonce Deduplicator & `combat_scatter`
 * Two-Stage Choreography (`M7F.2a`).
 *
 * Lives strictly OUTSIDE `src/engine/` — inspects v1.1 weapons, keywords, spells,
 * special actions, and multi-step `pendingReaction` stages to emit 100% rules-agnostic
 * `CanvasAnimationSpec[]` descriptors for Primitives 8–15.
 *
 * Zero `MatchState` fields; zero side effects outside the transient nonce tracker.
 */

import {
  resolveLobbedBlastPhaseDurationsMs,
  SIN_SIPHON_LEAD_IN_MS,
  type CanvasAnimationSpec,
  type FxAttackAccents,
  type FxElementFilter,
  type Point3D,
} from "../engine/canvas/canvasAnimations";
import { resolveGroundPointElevationZ } from "../engine/combat";
import { getBaseRadiiInches } from "../engine/geometry";
import type {
  CombatLogEntry,
  MatchState,
  RulesetConstants,
  SerializedMatchAction,
  UnitProfile,
} from "../engine/types";
import {
  getPendingCombatLedgeFall,
  getPendingCombatPostDamage,
  getPendingCombatPreInjury,
  getPendingCombatScatter,
  parseWeaponKeywords,
  resolveAmmunitionConferredKeyword,
  type DeferredCombatFinalizationContext,
  type ParsedWeaponKeywords,
  type PendingCombatPreInjuryPayload,
  type PendingCombatScatterPayload,
} from "../rulesets/v1_0";

export interface CombatActionFxHint {
  type?: string;
  unitId?: string;
  targetUnitId?: string;
  targetScenarioMarkerId?: string;
  actionKey?: string;
  actionId?: string;
  sinDonorUnitIds?: readonly string[];
  beamChainHop?: boolean;
}

export interface CombatDeliveryTranslationResult {
  specs: CanvasAnimationSpec[];
  /** Arrival offset (ms at 1x) to apply to target outcome reactions (`down_shudder`, `ooa_decal`, `forced_skid_yank`, `airborne_arc`, and M7F.2b target impacts). */
  targetReactionDelayMs: number;
  /** Attacker ID associated with this combat delivery (so non-self reactions can be offset cleanly). */
  attackerId: string | null;
  /** True when the attack fumbled and hit the attacker themselves (attacker reactions should also be delayed). */
  isFumbleSelfHit: boolean;
  /** Unit IDs whose Sin dropped to fuel a Goetic/Occult cast (remote donors or caster self-spend) so M7F.2b never false-triggers `perversion_snuff`. */
  sinDonorUnitIds: readonly string[];
}

const REMOTE_SIN_WISP_BEAT_MS = SIN_SIPHON_LEAD_IN_MS;

const LITURGICAL_COMMAND_ACTION_IDS = new Set<string>([
  "ammunition_sacrament",
  "gift_of_the_sacrament",
  "laying_on_of_hands",
  "purifying_rite",
  "arise_and_be_healed",
  "treat",
  "school_of_medicine",
  "ilm_al_mizan",
  "god_is_with_us",
  "blessed_psalm",
  "away_serpents",
  "enforced_orthodoxy",
  "divine_judgement",
  "command_bereaved",
  "guidance",
  "musical_order",
  "banner_order",
]);

const OCCULT_NON_CAST_SPELL_ACTION_IDS = new Set<string>([
  "price_of_greed",
  "blood_frenzy",
  "break_vessel",
  "cast_slavemaster",
  "cast_left_hand_path",
]);

/**
 * Transient UI tracker for Step-1 multi-step combat FX nonces (`0` `MatchState` fields).
 *
 * Ensures:
 * - Multi-step attacks pausing on `combat_pre_injury`, `combat_ledge_fall`, or `combat_post_damage`
 *   emit Attack Delivery FX once on Step 1 and skip duplicate delivery replay on later commits.
 * - Interactive `combat_scatter` splits cleanly into Stage A (`outbound_to_aim`) and Stage B
 *   (`scatter_hop_and_detonate`), stamping the consumed nonce once detonation fires.
 * - Reset hooks (`clearAllAnimations()`, Undo/Redo, bench switch, Cancel) wipe all nonces cleanly.
 */
export class CombatStep1FxNonceTracker {
  private consumedStep1FxNonce: string | null = null;
  private scatterOutboundNonce: string | null = null;
  private trackedReactionIds = new Set<string>();
  private consumedSpecialChoiceReactionId: string | null = null;

  recordScatterOutbound(nonce: string, reactionId?: string | null): void {
    this.scatterOutboundNonce = nonce;
    if (reactionId) {
      this.trackedReactionIds.add(reactionId);
    }
  }

  hasScatterOutbound(nonce: string, reactionId?: string | null): boolean {
    if (this.scatterOutboundNonce === nonce) return true;
    return Boolean(reactionId && this.trackedReactionIds.has(reactionId));
  }

  recordStep1DeliveryConsumed(
    nonce: string,
    nextReactionId?: string | null
  ): void {
    this.consumedStep1FxNonce = nonce;
    this.scatterOutboundNonce = null;
    if (nextReactionId) {
      this.trackedReactionIds.add(nextReactionId);
    }
  }

  isStep1DeliveryConsumed(
    nonce: string | null,
    prevReactionId?: string | null
  ): boolean {
    if (
      nonce !== null &&
      this.consumedStep1FxNonce !== null &&
      this.consumedStep1FxNonce === nonce
    ) {
      return true;
    }
    if (prevReactionId && this.trackedReactionIds.has(prevReactionId)) {
      return true;
    }
    return false;
  }

  trackReactionChain(nextReactionId?: string | null): void {
    if (nextReactionId) {
      this.trackedReactionIds.add(nextReactionId);
    }
  }

  recordSpecialChoiceEmitted(reactionId: string): void {
    this.consumedSpecialChoiceReactionId = reactionId;
  }

  isSpecialChoiceConsumed(reactionId?: string | null): boolean {
    return Boolean(
      reactionId && this.consumedSpecialChoiceReactionId === reactionId
    );
  }

  finishSession(): void {
    this.consumedStep1FxNonce = null;
    this.scatterOutboundNonce = null;
    this.trackedReactionIds.clear();
  }

  clear(): void {
    this.finishSession();
    this.consumedSpecialChoiceReactionId = null;
  }

  getConsumedStep1FxNonce(): string | null {
    return this.consumedStep1FxNonce;
  }

  getScatterOutboundNonce(): string | null {
    return this.scatterOutboundNonce;
  }
}

export function buildCombatSessionNonce(
  turn: number,
  fin: Pick<
    DeferredCombatFinalizationContext,
    "attackerId" | "actionKey" | "subAttackIndex" | "targetUnitId" | "targetPoint"
  >
): string {
  const tgt = fin.targetUnitId
    ? `u:${fin.targetUnitId}`
    : fin.targetPoint
    ? `p:${fin.targetPoint.x.toFixed(1)},${fin.targetPoint.y.toFixed(1)}`
    : "none";
  return `t${turn}:${fin.attackerId}:${fin.actionKey}:s${fin.subAttackIndex}:${tgt}`;
}

function findProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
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

function resolveUnitPos(
  prev: MatchState,
  next: MatchState,
  unitId: string
): Point3D | null {
  const u = prev.units[unitId] ?? next.units[unitId];
  return u ? toPoint3D(u) : null;
}

function detectRemoteSinDonors(
  prev: MatchState,
  next: MatchState,
  attackerId: string,
  hintDonorIds?: readonly string[]
): { positions: Point3D[]; donorUnitIds: string[] } {
  const atkProf = findProfile(prev, attackerId) ?? findProfile(next, attackerId);
  const donors: Point3D[] = [];
  const donorUnitIds: string[] = [];
  const seen = new Set<string>();

  if (hintDonorIds) {
    for (const did of hintDonorIds) {
      if (seen.has(did)) continue;
      seen.add(did);
      donorUnitIds.push(did);
      if (did === attackerId) continue;
      const du = prev.units[did] ?? next.units[did];
      if (du) {
        donors.push(toPoint3D(du));
      }
    }
  }

  for (const [uid, prevU] of Object.entries(prev.units)) {
    if (seen.has(uid)) continue;
    const nextU = next.units[uid];
    if (!nextU) continue;
    const prof = findProfile(prev, uid) ?? findProfile(next, uid);
    if (atkProf && prof && prof.side !== atkProf.side) continue;
    const prevSin = prevU.markers.sin ?? 0;
    const nextSin = nextU.markers.sin ?? 0;
    if (nextSin < prevSin) {
      seen.add(uid);
      donorUnitIds.push(uid);
      if (uid !== attackerId) {
        donors.push(toPoint3D(prevU));
      }
    }
  }
  return { positions: donors, donorUnitIds };
}

function detectRemoteSinDonorPositions(
  prev: MatchState,
  next: MatchState,
  attackerId: string,
  hintDonorIds?: readonly string[]
): Point3D[] {
  return detectRemoteSinDonors(prev, next, attackerId, hintDonorIds).positions;
}

function isVolatileReactionCombatLog(entry: CombatLogEntry): boolean {
  const wLow = (entry.weaponOrSpellLabel ?? "").toLowerCase();
  const aLow = (entry.attackerLabel ?? "").toLowerCase();
  return wLow.includes("volatile reaction") || aLow.includes("ichor pit");
}

/**
 * Resolves a targeted `scenarioMarker` (e.g. Scenario VII Supply Cache) from
 * `next.scenarioMarkers ?? prev.scenarioMarkers` and `scenarioState.scenarioMarkers`
 * so attacks that destroy and remove a marker still animate cleanly to its coordinates.
 */
export function resolveScenarioMarkerTargetPos(input: {
  prev: MatchState;
  next: MatchState;
  markerId?: string | null;
  targetLabel?: string | null;
}): { pos: Point3D; radiusInches: number } | null {
  const { prev, next, markerId, targetLabel } = input;

  const findInState = (
    st: MatchState
  ): { pos: Point3D; radiusInches: number } | null => {
    const boardMarkers = st.scenarioState?.scenarioMarkers ?? [];
    const rawMarkers = st.scenarioMarkers ?? [];
    if (markerId) {
      const bm = boardMarkers.find((m) => m.id === markerId);
      if (bm) {
        return {
          pos: { x: bm.x, y: bm.y, z: bm.z },
          radiusInches: bm.radiusInches ?? 0.65,
        };
      }
      const rm = rawMarkers.find((m) => m.id === markerId);
      if (rm) {
        return { pos: { x: rm.x, y: rm.y, z: rm.z }, radiusInches: 0.65 };
      }
    }
    if (targetLabel) {
      const norm = targetLabel.trim().toLowerCase();
      const bm = boardMarkers.find((m) => {
        const ml = m.label.trim().toLowerCase();
        return ml === norm || norm.includes(ml) || ml.includes(norm);
      });
      if (bm) {
        return {
          pos: { x: bm.x, y: bm.y, z: bm.z },
          radiusInches: bm.radiusInches ?? 0.65,
        };
      }
      const rm = rawMarkers.find((m) => {
        const ml = m.label.trim().toLowerCase();
        return ml === norm || norm.includes(ml) || ml.includes(norm);
      });
      if (rm) {
        return { pos: { x: rm.x, y: rm.y, z: rm.z }, radiusInches: 0.65 };
      }
    }
    return null;
  };

  // Prefer next, fallback to prev when destroyed & removed
  const direct = findInState(next) ?? findInState(prev);
  if (direct) return direct;

  // Fallback: detect any scenario marker present in prev that was removed in next
  const nextBoardIds = new Set(
    (next.scenarioState?.scenarioMarkers ?? []).map((m) => m.id)
  );
  for (const pm of prev.scenarioState?.scenarioMarkers ?? []) {
    if (!nextBoardIds.has(pm.id)) {
      return {
        pos: { x: pm.x, y: pm.y, z: pm.z },
        radiusInches: pm.radiusInches ?? 0.65,
      };
    }
  }
  const nextRawIds = new Set((next.scenarioMarkers ?? []).map((m) => m.id));
  for (const pm of prev.scenarioMarkers ?? []) {
    if (!nextRawIds.has(pm.id)) {
      return { pos: { x: pm.x, y: pm.y, z: pm.z }, radiusInches: 0.65 };
    }
  }

  return null;
}

interface ResolvedActionFxMeta {
  sourceId: string;
  slotKey: string;
  category: string;
  keywords: string[];
  parsed: ParsedWeaponKeywords;
  isMeleeAttack: boolean;
  isGasCenserCloud: boolean;
  isMuradBombard: boolean;
  isVomitus: boolean;
  isBurningInferno: boolean;
  isTrampleAction: boolean;
  isCrushingBlows: boolean;
  isHeavyShotgun: boolean;
  isSubmachineGun: boolean;
  canAutocannonFullAuto: boolean;
  canPuntGunOvercharge: boolean;
}

const BLIGHT_BIO_PROFILE_IDS = new Set<string>([
  "eq_parasitegrenades",
  "eq_infestedrifle",
  "eq_visceracannon",
  "eq_locustspitter",
  "eq_vomitus",
  "eq_putridshotgun",
]);

const SACRED_CONSECRATED_PROFILE_IDS = new Set<string>([
  "eq_holygrenade",
  "eq_vengefulscripture",
  "eq_warcross",
  "eq_wrathfulcherubface",
  "eq_donkeysjawbone",
]);

const OCCULT_PROFILE_IDS = new Set<string>([
  "eq_demonicauragrenade",
  "eq_bowoflethe",
]);

const BUCKSHOT_SHRAPNEL_IDS = new Set<string>([
  "eq_blunderbuss",
  "eq_40boreringgun",
  "eq_alaybozan",
  "eq_puntgun",
  "eq_fiendboundgatlinggun",
]);

const CHAIN_TETHER_IDS = new Set<string>([
  "eq_tormentorchain",
  "up_lanceofasmoday",
  "eq_lanceofasmoday",
]);

const EXPLICIT_NON_BLAST_FLASK_GRENADE_IDS = new Set<string>([
  "eq_incendiarygrenades",
  "eq_molotovcocktail",
  "eq_parasitegrenades",
]);

const LIQUID_FIRE_WEAPON_IDS = new Set<string>([
  "eq_incendiarygrenades",
  "eq_molotovcocktail",
]);

function extractSourceIdFromActionKey(actionKey?: string | null): string {
  if (!actionKey) return "";
  const parts = actionKey.split(":");
  if (parts.length >= 2 && parts[1]) {
    const raw = parts[1].trim().toLowerCase();
    const hashIdx = raw.indexOf("#");
    return hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  }
  const hashIdx = actionKey.indexOf("#");
  return (hashIdx >= 0 ? actionKey.slice(0, hashIdx) : actionKey)
    .trim()
    .toLowerCase();
}

function extractSlotKeyFromActionKey(actionKey?: string | null): string {
  if (!actionKey) return "";
  const parts = actionKey.split(":");
  if (parts.length >= 2 && parts[1]) {
    return parts[1].trim().toLowerCase();
  }
  return actionKey.trim().toLowerCase();
}

function resolveActionFxMeta(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerId: string,
  actionKind: "shoot" | "fight" | "free_strike" | "torture" | "spell",
  actionKey?: string | null,
  explicitSourceId?: string | null,
  weaponOrSpellLabel?: string | null
): ResolvedActionFxMeta {
  const labelLow = (weaponOrSpellLabel ?? "").trim().toLowerCase();
  const slotKey = extractSlotKeyFromActionKey(actionKey);
  let sourceId =
    (explicitSourceId ?? "").trim().toLowerCase() ||
    extractSourceIdFromActionKey(actionKey);

  let eqEntry = sourceId ? ruleset.catalog.equipment[sourceId] : undefined;

  const normLabel = (s: string): string =>
    s.trim().toLowerCase().replace(/[\s\-_]+/g, " ");
  const labelNorm = normLabel(labelLow);

  if (!eqEntry && labelLow) {
    const prof = findProfile(state, attackerId);
    const eqRefs = prof?.loadout?.equipment ?? [];
    for (const ref of eqRefs) {
      const refId = ref.id.trim().toLowerCase();
      const refName = ref.name.trim().toLowerCase();
      const refNorm = normLabel(refName);
      if (
        refName === labelLow ||
        labelLow.includes(refName) ||
        refNorm === labelNorm ||
        labelNorm.includes(refNorm)
      ) {
        sourceId = refId;
        eqEntry = ruleset.catalog.equipment[refId];
        if (eqEntry) break;
      }
    }
  }
  if (!eqEntry && labelLow) {
    for (const [id, item] of Object.entries(ruleset.catalog.equipment)) {
      const nameLow = item.name.trim().toLowerCase();
      if (nameLow === labelLow || normLabel(nameLow) === labelNorm) {
        sourceId = id.toLowerCase();
        eqEntry = item;
        break;
      }
    }
  }

  const rawKeywords = eqEntry
    ? [...(eqEntry.keywords ?? []), ...(eqEntry.modifiers ?? [])]
    : [];
  const parsed = parseWeaponKeywords(rawKeywords);
  const category = (eqEntry?.category ?? "").trim().toLowerCase();
  const isMeleeAttack =
    actionKind === "fight" ||
    actionKind === "free_strike" ||
    actionKind === "torture" ||
    category === "melee";

  return {
    sourceId,
    slotKey,
    category,
    keywords: rawKeywords,
    parsed,
    isMeleeAttack,
    isGasCenserCloud:
      sourceId === "eq_gascenser" ||
      labelLow.includes("gas censer") ||
      labelLow.includes("cloud of gas"),
    isMuradBombard:
      sourceId === "eq_muradbombard" ||
      labelLow.includes("m.u.r.a.d") ||
      labelLow.includes("murad") ||
      labelLow.includes("echoing blast"),
    isVomitus:
      sourceId === "eq_vomitus" ||
      labelLow.includes("vomitus") ||
      labelLow.includes("torrent of bile"),
    isBurningInferno:
      sourceId === "up_goetic_burninginferno" ||
      labelLow.includes("burning inferno"),
    isTrampleAction:
      sourceId === "ab_trampleaction" || labelLow.includes("trample"),
    isCrushingBlows:
      sourceId === "ab_crushingblows" || labelLow.includes("crushing blows"),
    isHeavyShotgun:
      sourceId === "eq_heavyshotgun" || labelLow.includes("heavy shotgun"),
    isSubmachineGun:
      sourceId === "eq_submachinegun" || labelLow.includes("submachine gun"),
    canAutocannonFullAuto:
      sourceId === "eq_autocannon" || labelLow.includes("autocannon"),
    canPuntGunOvercharge:
      sourceId === "eq_puntgun" || labelLow.includes("punt gun"),
  };
}

export interface ResolvedCombatAttackFxFilter {
  element: FxElementFilter;
  accents?: FxAttackAccents;
}

function resolveBoundAmmoIdsForWeapon(
  state: MatchState,
  attackerId: string,
  sourceId: string,
  slotKey: string
): string[] {
  const out = new Set<string>();
  const u = state.units[attackerId];
  const bound = u?.boundAmmunition;
  if (bound) {
    if (slotKey && typeof bound[slotKey] === "string" && bound[slotKey]) {
      out.add(bound[slotKey].trim().toLowerCase());
    }
    if (sourceId && typeof bound[sourceId] === "string" && bound[sourceId]) {
      out.add(bound[sourceId].trim().toLowerCase());
    }
    for (const [k, v] of Object.entries(bound)) {
      if (!v) continue;
      const kLow = k.trim().toLowerCase();
      const baseK = kLow.includes("#") ? kLow.slice(0, kLow.indexOf("#")) : kLow;
      if (sourceId && baseK === sourceId) {
        out.add(v.trim().toLowerCase());
      }
    }
  }
  return Array.from(out);
}

/**
 * Resolves Trench Crusade v1.1 weapon/spell keywords, active `AMMUNITION (...)` grants,
 * rolled combat outcomes/notes, and special profiles into rules-agnostic `FxElementFilter`
 * + `FxAttackAccents` descriptors strictly outside `src/engine/`.
 */
export function resolveCombatAttackFxFilter(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  actionMeta: ResolvedActionFxMeta;
  actionKind: "shoot" | "fight" | "free_strike" | "torture" | "spell";
  sourceId?: string | null;
  actionKey?: string | null;
  label: string;
  actionOutcome?: string | null;
  blastRadiusInches?: number;
  combatNotes?: readonly string[];
  usedBloodbath?: boolean;
  actionPoolDesc?: string | null;
}): ResolvedCombatAttackFxFilter {
  const {
    state,
    ruleset,
    attackerId,
    actionMeta,
    actionKind,
    actionKey,
    label,
    actionOutcome,
    blastRadiusInches = 0,
    combatNotes = [],
    usedBloodbath = false,
    actionPoolDesc,
  } = input;

  const sourceId = (input.sourceId ?? actionMeta.sourceId ?? "").trim().toLowerCase();
  const labelLow = label.trim().toLowerCase();
  const notesText = [...combatNotes, actionPoolDesc ?? ""].join(" ").toLowerCase();
  const combinedText = `${labelLow} ${notesText}`;
  const parsed = actionMeta.parsed;
  const isMelee =
    actionKind === "fight" ||
    actionKind === "free_strike" ||
    actionKind === "torture" ||
    actionMeta.isMeleeAttack;
  const isSpell = actionKind === "spell" || sourceId.startsWith("up_");
  const isChainWeapon =
    CHAIN_TETHER_IDS.has(sourceId) ||
    /\b(tormentor chain|lance of asmoday)\b/i.test(labelLow);

  // Active bound AMMUNITION (...) keywords for this weapon
  const boundAmmoIds = resolveBoundAmmoIdsForWeapon(
    state,
    attackerId,
    sourceId,
    actionMeta.slotKey
  );
  const ammoKeywords = new Set<string>();
  for (const ammoId of boundAmmoIds) {
    const conferred = resolveAmmunitionConferredKeyword(ruleset.catalog, ammoId);
    if (conferred) {
      ammoKeywords.add(conferred.keyword.trim().toUpperCase());
    }
  }

  // Priority #1: FIRE (checks actual FIRE / incendiary / inferno — NEVER FLAMETHROWER alone,
  // so Black Grail Corruption Belcher `eq_corruptionbelcher` with FLAMETHROWER + GAS resolves to "gas"!)
  const hasFire =
    parsed.hasFire ||
    ammoKeywords.has("FIRE") ||
    boundAmmoIds.includes("eq_incendiaryammunition") ||
    boundAmmoIds.includes("eq_contractincendiaryammunition") ||
    actionMeta.isBurningInferno ||
    sourceId === "eq_incendiarygrenades" ||
    sourceId === "eq_molotovcocktail" ||
    /\b(incendiary ammo|apollyon'?s ember|alchemical fire|burning inferno|infernal bomb|incendiary grenade|molotov|hellfire)\b/i.test(
      combinedText
    );

  // Priority #2: GAS
  const hasGas =
    parsed.hasGas ||
    ammoKeywords.has("GAS") ||
    sourceId === "eq_gasgrenades" ||
    sourceId === "eq_serpentassaultgun" ||
    sourceId === "eq_gascenser" ||
    sourceId === "eq_corruptionbelcher" ||
    /\b(gas grenade|gas censer|serpent assault gun|corruption belcher|cloud of gas|miasma)\b/i.test(
      labelLow
    );

  // Priority #3: BLIGHT (`INFECTION MARKERS` or Black Grail bio-profiles)
  const hasBlight =
    parsed.hasInfectionMarkers ||
    BLIGHT_BIO_PROFILE_IDS.has(sourceId) ||
    /\b(parasite grenade|infested rifle|viscera cannon|locust spitter|vomitus|putrid shotgun|torrent of bile)\b/i.test(
      labelLow
    );

  // Priority #4: SACRED (Faithful consecrated profiles)
  const hasSacred =
    SACRED_CONSECRATED_PROFILE_IDS.has(sourceId) ||
    /\b(holy grenade|vengeful scripture|war cross|warcross|wrathful cherub|donkey'?s jawbone)\b/i.test(
      labelLow
    );

  // Priority #5: SHRAPNEL
  const hasShrapnel =
    parsed.hasShrapnel ||
    ammoKeywords.has("SHRAPNEL") ||
    /\b(frag grenade|shrapnel)\b/i.test(labelLow);

  // Priority #6: OCCULT (Goetic spells / Demonic Aura Grenade / Bow of Lethe)
  const hasOccult =
    isSpell ||
    OCCULT_PROFILE_IDS.has(sourceId) ||
    /\b(demonic aura grenade|bow of lethe)\b/i.test(labelLow);

  let element: FxElementFilter = "kinetic";
  if (hasFire) {
    element = "fire";
  } else if (hasGas) {
    element = "gas";
  } else if (hasBlight) {
    element = "blight";
  } else if (hasSacred) {
    element = "sacred";
  } else if (hasShrapnel) {
    element = "shrapnel";
  } else if (hasOccult) {
    element = "occult";
  }

  // Stackable Accents
  const accents: FxAttackAccents = {};

  // Dual golden bell-shrapnel rays on consecrated SHRAPNEL profiles (e.g. Holy Grenade)
  if (element === "sacred" && hasShrapnel) {
    accents.shrapnelSplinters = true;
  }

  // buckshotSpread: SHOTGUN or non-blast ranged SHRAPNEL scatterguns (never chain weapons)
  const isBuckshotSpread =
    !isMelee &&
    !isChainWeapon &&
    (parsed.hasShotgun ||
      actionMeta.isHeavyShotgun ||
      (blastRadiusInches <= 0 &&
        (BUCKSHOT_SHRAPNEL_IDS.has(sourceId) ||
          (parsed.hasShrapnel && actionMeta.category === "ranged"))) ||
      /\b(shotgun|blunderbuss|40-bore|40 bore|alaybozan|punt gun|fiendbound gatling|scattergun)\b/i.test(
        labelLow
      ));
  if (isBuckshotSpread && blastRadiusInches <= 0) {
    accents.buckshotSpread = true;
  }

  // armourPiercing: ARMOUR PIERCING / effective IGNORE ARMOUR (incl. AP/Corrosive Ammo,
  // 3-Sin Burning Inferno direct/base hit, Surgical Strike, Sniper Crit Bull's Eye, Headshot, Liquid Fire on Crit, Despatch)
  const spellSinTierMatch = (actionKey ?? "").match(/:(\d+)$/);
  const spellSinTier = spellSinTierMatch ? Number.parseInt(spellSinTierMatch[1], 10) : 0;
  const is3SinBurningInferno =
    actionMeta.isBurningInferno &&
    (spellSinTier >= 3 ||
      blastRadiusInches >= 3 ||
      /\b3[\s-]*sin\b/i.test(combinedText));
  const hasApAmmo =
    boundAmmoIds.includes("eq_armourpiercingbullets") ||
    boundAmmoIds.includes("eq_corrosiveammunition") ||
    ammoKeywords.has("IGNORE ARMOUR") ||
    Array.from(ammoKeywords).some((k) => k.startsWith("ARMOUR PIERCING"));
  const isLiquidFireCrit =
    actionOutcome === "CRITICAL" &&
    (LIQUID_FIRE_WEAPON_IDS.has(sourceId) || /\bliquid fire\b/i.test(combinedText));
  const hasArmourPiercing =
    parsed.armourPiercingCount > 0 ||
    parsed.hasIgnoreArmour ||
    hasApAmmo ||
    is3SinBurningInferno ||
    isLiquidFireCrit ||
    /\b(ignore armour|armour piercing|ap bullets|corrosive ammo|surgical strike|bull'?s eye|headshot|despatch)\b/i.test(
      combinedText
    );
  if (hasArmourPiercing) {
    accents.armourPiercing = true;
  }

  // heavyCaliber: HEAVY, DEADLY, Bloodbath, or >= +2 weapon Injury Dice/Modifier
  const hasHeavyCaliber =
    parsed.hasHeavy ||
    parsed.hasDeadly ||
    usedBloodbath ||
    parsed.injuryDiceMod >= 2 ||
    parsed.flatInjuryMod >= 2 ||
    /\b(bloodbath|deadly)\b/i.test(notesText);
  if (hasHeavyCaliber) {
    accents.heavyCaliber = true;
  }

  // criticalHit: strictly when rolled hit outcome is CRITICAL (12+)
  if (actionOutcome === "CRITICAL") {
    accents.criticalHit = true;
    if (parsed.hasCritical) {
      accents.criticalWeapon = true;
    }
  }

  // cleaveSweep: CLEAVE or Swinging Blow
  const hasCleaveSweep =
    parsed.cleaveCount > 1 ||
    actionMeta.isCrushingBlows ||
    /\b(cleave|swinging blow|crushing blows)\b/i.test(combinedText);
  if (hasCleaveSweep) {
    accents.cleaveSweep = true;
  }

  // chainTether: Tormentor Chain / Lance of Asmoday
  if (isChainWeapon) {
    accents.chainTether = true;
  }

  // tracerGlow: Tracer Bullets / Alchemical Ammunition
  const hasTracerGlow =
    boundAmmoIds.includes("eq_tracerbullets") ||
    boundAmmoIds.includes("eq_alchemicalammunition") ||
    /\b(tracer bullets|alchemical ammo|alchemical ammunition)\b/i.test(combinedText);
  if (hasTracerGlow) {
    accents.tracerGlow = true;
  }

  return {
    element,
    ...(Object.keys(accents).length > 0 ? { accents } : {}),
  };
}

function isNonBlastThrownFlaskGrenade(
  actionMeta: ResolvedActionFxMeta,
  sourceIdLow: string,
  labelLow: string
): boolean {
  if (EXPLICIT_NON_BLAST_FLASK_GRENADE_IDS.has(sourceIdLow)) {
    return true;
  }
  if (
    /\b(incendiary grenade|molotov cocktail|parasite grenade)\b/i.test(labelLow)
  ) {
    return true;
  }
  // Gate generic category === "grenade" strictly on FUMBLE so solid thrown weapons
  // like Warcross (`eq_warcross`) and Jaws of Iron (`eq_jawsofiron`) stay on ballistic_tracer.
  const isGrenadeCategory =
    actionMeta.category === "grenade" ||
    actionMeta.keywords.some((k) => k.trim().toUpperCase() === "GRENADE");
  return isGrenadeCategory && actionMeta.parsed.hasFumble;
}

function isMuradBombardSignal(
  meta: ResolvedActionFxMeta,
  sourceIdLow: string,
  labelLow: string
): boolean {
  return Boolean(
    meta.isMuradBombard ||
      sourceIdLow === "eq_muradbombard" ||
      labelLow.includes("m.u.r.a.d") ||
      labelLow.includes("murad") ||
      labelLow.includes("echoing blast")
  );
}

function inferBlastRadiusFromLabel(labelLow: string): number {
  const m = labelLow.match(/blast\s*(\d+(?:\.\d+)?)\s*"?/i);
  if (m) {
    const val = Number.parseFloat(m[1]);
    if (Number.isFinite(val) && val > 0) return val;
  }
  if (
    labelLow.includes("infernal bomb") ||
    labelLow.includes("m.u.r.a.d") ||
    labelLow.includes("murad") ||
    labelLow.includes("satchel charge") ||
    labelLow.includes("trench mortar") ||
    labelLow.includes("gas grenade") ||
    labelLow.includes("demonic aura grenade")
  ) {
    return 3;
  }
  if (labelLow.includes("burning inferno")) {
    if (labelLow.includes("3 sin")) return 3;
    if (labelLow.includes("2 sin")) return 2;
    return 1;
  }
  if (
    labelLow.includes("frag grenade") ||
    labelLow.includes("holy grenade")
  ) {
    return 2;
  }
  return 0;
}

function buildAttackDeliverySpecs(input: {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  actionMeta: ResolvedActionFxMeta;
  actionKind: "shoot" | "fight" | "free_strike" | "torture" | "spell";
  sourceId?: string | null;
  actionKey?: string | null;
  label: string;
  actionOutcome?: string | null;
  subAttackTotal?: number;
  targetUnitIds: readonly string[];
  targetPoint?: Point3D | null;
  targetScenarioMarkerId?: string | null;
  targetLabel?: string | null;
  scatterInfo?: {
    originPoint: Point3D;
    landedPoint: Point3D;
    blastRadiusInches?: number;
    blocked?: boolean;
  } | null;
  overrideBlastRadiusInches?: number;
  donorPositions: readonly Point3D[];
  beamChainHop?: boolean;
  combatNotes?: readonly string[];
  usedBloodbath?: boolean;
  actionPoolDesc?: string | null;
}): { specs: CanvasAnimationSpec[]; deliveryArrivalMs: number } {
  const {
    prev,
    next,
    ruleset,
    attackerId,
    actionMeta,
    actionKind,
    actionKey,
    label,
    actionOutcome,
    subAttackTotal,
    targetUnitIds,
    targetPoint,
    targetScenarioMarkerId,
    targetLabel,
    scatterInfo,
    donorPositions,
    beamChainHop,
    combatNotes,
    usedBloodbath,
    actionPoolDesc,
  } = input;

  const attackerPos = resolveUnitPos(prev, next, attackerId);
  if (!attackerPos) return { specs: [], deliveryArrivalMs: 0 };
  const attackerRadius = getBaseRadiusInches(prev, attackerId);

  const sourceIdLow = (input.sourceId ?? actionMeta.sourceId ?? "").toLowerCase();
  const labelLow = label.toLowerCase();
  const kws = new Set<string>(
    actionMeta.keywords.map((k) => k.trim().toUpperCase())
  );
  const parsed = actionMeta.parsed;
  const isFumble = actionOutcome === "FUMBLE";

  // Resolve target world positions (units -> explicit point -> scenario marker -> facing fallback)
  const resolvedTargets: Array<{
    unitId?: string;
    pos: Point3D;
    baseRadiusInches: number;
  }> = [];
  for (const tid of targetUnitIds) {
    if (tid === attackerId && !isFumble) continue;
    const p = resolveUnitPos(prev, next, tid);
    if (p) {
      resolvedTargets.push({
        unitId: tid,
        pos: p,
        baseRadiusInches: getBaseRadiusInches(prev, tid),
      });
    }
  }
  if (resolvedTargets.length === 0 && targetPoint) {
    resolvedTargets.push({ pos: targetPoint, baseRadiusInches: 0.6 });
  }
  if (resolvedTargets.length === 0) {
    const markerTarget = resolveScenarioMarkerTargetPos({
      prev,
      next,
      markerId: targetScenarioMarkerId,
      targetLabel,
    });
    if (markerTarget) {
      resolvedTargets.push({
        pos: markerTarget.pos,
        baseRadiusInches: markerTarget.radiusInches,
      });
    }
  }
  // Fallback for missed attacks committed via commitExternalCombatResult (targets: [], no actionLog):
  // parse unit `[CODE]` / name or ground `(x, y)` from CombatLogEntry.targetLabel.
  if (resolvedTargets.length === 0 && targetLabel) {
    const trimmed = targetLabel.trim();
    const codeMatch = trimmed.match(/^\[([^\]]+)\]/);
    const allProfiles = [
      ...prev.rosters.south.profiles,
      ...prev.rosters.north.profiles,
    ];
    let matchedProf: UnitProfile | undefined;
    if (codeMatch) {
      const codeNorm = codeMatch[1].trim().toLowerCase();
      matchedProf = allProfiles.find(
        (p) => p.id !== attackerId && p.code.trim().toLowerCase() === codeNorm
      );
    }
    if (!matchedProf) {
      const lowLabel = trimmed.toLowerCase();
      matchedProf = allProfiles.find(
        (p) =>
          p.id !== attackerId &&
          (p.name.trim().toLowerCase() === lowLabel ||
            lowLabel.includes(p.name.trim().toLowerCase()))
      );
    }
    if (matchedProf) {
      const p = resolveUnitPos(prev, next, matchedProf.id);
      if (p) {
        resolvedTargets.push({
          unitId: matchedProf.id,
          pos: p,
          baseRadiusInches: getBaseRadiusInches(prev, matchedProf.id),
        });
      }
    } else {
      const ptMatch = trimmed.match(
        /\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/
      );
      if (ptMatch) {
        const px = Number.parseFloat(ptMatch[1]);
        const py = Number.parseFloat(ptMatch[2]);
        if (Number.isFinite(px) && Number.isFinite(py)) {
          resolvedTargets.push({
            pos: {
              x: px,
              y: py,
              z: resolveGroundPointElevationZ(
                { x: px, y: py },
                next.terrain,
                input.ruleset.los
              ),
            },
            baseRadiusInches: 0.6,
          });
        }
      }
    }
  }

  const primaryTarget = resolvedTargets[0] ?? null;
  const isMiss = actionOutcome === "FAIL" || isFumble;
  const isSpell =
    actionKind === "spell" ||
    sourceIdLow.startsWith("up_");

  // Compute effective BLAST radius
  const blastRadiusInches = Math.max(
    input.overrideBlastRadiusInches ?? 0,
    scatterInfo?.blastRadiusInches ?? 0,
    parsed.blastRadiusInches,
    inferBlastRadiusFromLabel(labelLow)
  );

  // Resolve rules-agnostic elemental filter & stackable modifier accents
  const filter = resolveCombatAttackFxFilter({
    state: prev,
    ruleset,
    attackerId,
    actionMeta,
    actionKind,
    sourceId: sourceIdLow,
    actionKey,
    label,
    actionOutcome,
    blastRadiusInches,
    combatNotes,
    usedBloodbath,
    actionPoolDesc,
  });

  // -------------------------------------------------------------------------
  // Primitive 12: Self-Centered 360° Origin Nova (`Gas Censer`)
  // -------------------------------------------------------------------------
  if (actionMeta.isGasCenserCloud) {
    return {
      specs: [
        {
          kind: "origin_nova",
          element: filter.element === "kinetic" ? "gas" : filter.element,
          ...(filter.accents ? { accents: filter.accents } : {}),
          origin: attackerPos,
          radiusInches: 6.0,
          baseRadiusInches: attackerRadius,
        },
      ],
      deliveryArrivalMs: 65,
    };
  }

  // -------------------------------------------------------------------------
  // Primitive 14: Occult / Goetic Cast + Remote DEMONIC Sin-Donor Wisps
  // (Composes cleanly with Primitive 11 `lobbed_blast` on spells like `Burning Inferno`!)
  // -------------------------------------------------------------------------
  if (isSpell) {
    const hasRemoteDonors = donorPositions.length > 0;
    const siphonLeadInMs = hasRemoteDonors ? REMOTE_SIN_WISP_BEAT_MS : 0;
    const isBlastSpell =
      blastRadiusInches > 0 || actionMeta.isBurningInferno;

    const specs: CanvasAnimationSpec[] = [];
    if (hasRemoteDonors) {
      specs.push({
        kind: "sin_siphon",
        casterPos: attackerPos,
        casterBaseRadiusInches: attackerRadius,
        donorPositions,
        durationMs: SIN_SIPHON_LEAD_IN_MS,
        delayMs: 0,
      });
    }

    if (isBlastSpell) {
      const aimPt = isFumble
        ? attackerPos
        : scatterInfo?.originPoint ??
          targetPoint ??
          primaryTarget?.pos ??
          attackerPos;
      const landedPt = isFumble
        ? attackerPos
        : scatterInfo?.landedPoint ?? aimPt;
      const effBlast = Math.max(1, blastRadiusInches);
      const phases = resolveLobbedBlastPhaseDurationsMs({
        phase: "full_lob_and_detonate",
        from: attackerPos,
        aimPoint: aimPt,
        landedPoint: landedPt,
      });
      specs.push(
        {
          kind: "occult_cast",
          element: filter.element,
          ...(filter.accents ? { accents: filter.accents } : {}),
          casterPos: attackerPos,
          casterBaseRadiusInches: attackerRadius,
          donorPositions: hasRemoteDonors ? donorPositions : undefined,
          ...(hasRemoteDonors ? { skipInlineDonorSiphon: true } : {}),
          suppressOutboundHex: true,
          delayMs: siphonLeadInMs,
        },
        {
          kind: "lobbed_blast",
          phase: "full_lob_and_detonate",
          element: filter.element,
          ...(filter.accents ? { accents: filter.accents } : {}),
          from: attackerPos,
          aimPoint: aimPt,
          landedPoint: landedPt,
          blastRadiusInches: effBlast,
          delayMs: siphonLeadInMs,
        }
      );
      return { specs, deliveryArrivalMs: siphonLeadInMs + phases.arrivalMs };
    }

    const targetPositions = resolvedTargets.map((t) => t.pos);
    specs.push({
      kind: "occult_cast",
      element: filter.element,
      ...(filter.accents ? { accents: filter.accents } : {}),
      casterPos: attackerPos,
      casterBaseRadiusInches: attackerRadius,
      donorPositions: hasRemoteDonors ? donorPositions : undefined,
      ...(hasRemoteDonors ? { skipInlineDonorSiphon: true } : {}),
      targetPositions: targetPositions.length > 0 ? targetPositions : undefined,
      suppressOutboundHex: false,
      delayMs: siphonLeadInMs,
    });
    return {
      specs,
      deliveryArrivalMs:
        targetPositions.length > 0
          ? siphonLeadInMs + 240
          : siphonLeadInMs + 100,
    };
  }

  // -------------------------------------------------------------------------
  // Primitive 10: Piercing 1mm Beam & Chain-Hop (`Vomitus` 8" line & multi-hop beams)
  // -------------------------------------------------------------------------
  if (
    actionMeta.isVomitus ||
    labelLow.includes("piercing beam") ||
    beamChainHop
  ) {
    const segments: Array<{ from: Point3D; to: Point3D }> = [];
    if (beamChainHop && resolvedTargets.length >= 2) {
      let prevPt = attackerPos;
      for (const rt of resolvedTargets) {
        segments.push({ from: prevPt, to: rt.pos });
        prevPt = rt.pos;
      }
    } else {
      // Straight 8" piercing ray through farthest target or aim point
      let farPt = primaryTarget?.pos ?? targetPoint ?? null;
      let farDist = farPt
        ? Math.hypot(farPt.x - attackerPos.x, farPt.y - attackerPos.y)
        : 0;
      for (const rt of resolvedTargets) {
        const d = Math.hypot(rt.pos.x - attackerPos.x, rt.pos.y - attackerPos.y);
        if (d > farDist) {
          farDist = d;
          farPt = rt.pos;
        }
      }
      if (farPt) {
        const dx = farPt.x - attackerPos.x;
        const dy = farPt.y - attackerPos.y;
        const len = Math.max(0.1, Math.hypot(dx, dy));
        const rayLen = Math.max(len, 8.0);
        segments.push({
          from: attackerPos,
          to: {
            x: attackerPos.x + (dx / len) * rayLen,
            y: attackerPos.y + (dy / len) * rayLen,
            z: farPt.z,
          },
        });
      }
    }
    if (segments.length > 0) {
      const isBile =
        actionMeta.isVomitus ||
        labelLow.includes("bile") ||
        parsed.hasGas ||
        parsed.hasInfectionMarkers;
      return {
        specs: [
          {
            kind: "piercing_beam",
            tone: isBile ? "blight" : "sulfur",
            element: filter.element,
            ...(filter.accents ? { accents: filter.accents } : {}),
            segments,
            piercedTargets: resolvedTargets.map((rt) => ({
              pos: rt.pos,
              baseRadiusInches: rt.baseRadiusInches,
            })),
          },
        ],
        deliveryArrivalMs: 95,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Primitive 9: FLAMETHROWER / FIRE / GAS Stream Cone
  // -------------------------------------------------------------------------
  const isStreamCone =
    parsed.hasFlamethrower ||
    kws.has("FLAMETHROWER") ||
    /\b(flamethrower|flamer|hellfire spit|putrid stream|belcher|sprayer)\b/i.test(
      labelLow
    );
  if (isStreamCone && primaryTarget) {
    const streamElement =
      filter.element === "kinetic"
        ? parsed.hasGas || /\b(gas|putrid|bile|miasma|plague|belcher)\b/i.test(labelLow)
          ? "gas"
          : "fire"
        : filter.element;
    return {
      specs: [
        {
          kind: "stream_cone",
          element: streamElement,
          ...(filter.accents ? { accents: filter.accents } : {}),
          from: attackerPos,
          to: isFumble ? attackerPos : primaryTarget.pos,
          fromBaseRadiusInches: attackerRadius,
          toBaseRadiusInches: primaryTarget.baseRadiusInches,
        },
      ],
      deliveryArrivalMs: 125,
    };
  }

  // -------------------------------------------------------------------------
  // Primitive 11: Lobbed BLAST, SCATTER & Non-BLAST Thrown Flask/Explosive Grenades
  // -------------------------------------------------------------------------
  const isNonBlastThrownGrenade =
    blastRadiusInches <= 0 &&
    isNonBlastThrownFlaskGrenade(actionMeta, sourceIdLow, labelLow);
  if (blastRadiusInches > 0 || isNonBlastThrownGrenade) {
    if (scatterInfo?.blocked && !isFumble) {
      // Scatter blocked (0 legal LoS points): miss without detonation
      return { specs: [], deliveryArrivalMs: 0 };
    }
    const aimPt = isFumble
      ? attackerPos
      : scatterInfo?.originPoint ??
        targetPoint ??
        primaryTarget?.pos ??
        attackerPos;
    const landedPt = isFumble
      ? attackerPos
      : scatterInfo?.landedPoint ?? aimPt;
    const murad = isMuradBombardSignal(actionMeta, sourceIdLow, labelLow);
    const effBlastRadius =
      blastRadiusInches > 0
        ? blastRadiusInches
        : Number(
            (
              (isFumble
                ? attackerRadius
                : primaryTarget?.baseRadiusInches ?? attackerRadius) * 1.15
            ).toFixed(2)
          );
    const secondaryRippleRadiusInches = murad
      ? Math.max(effBlastRadius + 0.9, 3.9)
      : undefined;
    const phases = resolveLobbedBlastPhaseDurationsMs({
      phase: "full_lob_and_detonate",
      from: attackerPos,
      aimPoint: aimPt,
      landedPoint: landedPt,
    });

    return {
      specs: [
        {
          kind: "lobbed_blast",
          phase: "full_lob_and_detonate",
          element: filter.element,
          ...(filter.accents ? { accents: filter.accents } : {}),
          from: attackerPos,
          aimPoint: aimPt,
          landedPoint: landedPt,
          blastRadiusInches: effBlastRadius,
          ...(secondaryRippleRadiusInches
            ? { secondaryRippleRadiusInches }
            : {}),
        },
      ],
      deliveryArrivalMs: phases.arrivalMs,
    };
  }

  // -------------------------------------------------------------------------
  // Primitive 13: Melee Clash (`Fight`, `Free Strike`, `Torture`, melee marker strike)
  // -------------------------------------------------------------------------
  const isMelee =
    actionKind === "fight" ||
    actionKind === "free_strike" ||
    actionKind === "torture" ||
    actionMeta.isMeleeAttack;

  if (isMelee) {
    // Trample already emits dedicated `impact_lunge` `trample_wake` ground wake
    if (actionMeta.isTrampleAction) {
      return { specs: [], deliveryArrivalMs: 60 };
    }
    const tgt = primaryTarget;
    if (!tgt) return { specs: [], deliveryArrivalMs: 0 };

    const isCleave =
      Boolean(filter.accents?.cleaveSweep) ||
      parsed.cleaveCount > 1 ||
      actionMeta.isCrushingBlows ||
      labelLow.includes("crushing blows") ||
      labelLow.includes("cleave") ||
      labelLow.includes("swinging") ||
      resolvedTargets.length > 1;
    const isHeavyOrCrit =
      parsed.hasHeavy ||
      parsed.hasCritical ||
      actionOutcome === "CRITICAL" ||
      /\b(heavy|greatsword|greataxe|greathammer|great hammer|great sword|anti-tank hammer|tenderiser maul|sledge)\b/i.test(
        labelLow
      );
    const variant: "standard" | "cleave_crescent" | "heavy_critical" = isCleave
      ? "cleave_crescent"
      : isHeavyOrCrit
      ? "heavy_critical"
      : "standard";

    const extraTargets =
      resolvedTargets.length > 1
        ? resolvedTargets.slice(1).map((t) => t.pos)
        : undefined;

    return {
      specs: [
        {
          kind: "melee_clash",
          variant,
          outcome: isMiss ? "miss" : "hit",
          element: filter.element,
          ...(filter.accents ? { accents: filter.accents } : {}),
          attackerUnitId: attackerId,
          from: attackerPos,
          to: tgt.pos,
          ...(extraTargets ? { extraTargets } : {}),
          fromBaseRadiusInches: attackerRadius,
          toBaseRadiusInches: tgt.baseRadiusInches,
        },
      ],
      deliveryArrivalMs: 60,
    };
  }

  // -------------------------------------------------------------------------
  // Primitive 8: Ballistic Tracer (`single` | `automatic_burst` | `shotgun_fan`)
  // -------------------------------------------------------------------------
  if (primaryTarget || isFumble) {
    const isShotgun =
      Boolean(filter.accents?.buckshotSpread) ||
      parsed.hasShotgun ||
      actionMeta.isHeavyShotgun ||
      /\b(shotgun|punt gun|blunderbuss|scattergun)\b/i.test(labelLow);
    const isAutoBurst =
      parsed.automaticCount > 1 ||
      (subAttackTotal ?? 1) > 1 ||
      actionMeta.isSubmachineGun ||
      actionMeta.canAutocannonFullAuto ||
      /\b(automatic|submachine|machine gun|autocannon|rotary|gatling|burst)\b/i.test(
        labelLow
      );
    const variant: "single" | "automatic_burst" | "shotgun_fan" = isShotgun
      ? "shotgun_fan"
      : isAutoBurst
      ? "automatic_burst"
      : "single";

    return {
      specs: [
        {
          kind: "ballistic_tracer",
          variant,
          outcome: isMiss ? "miss" : "hit",
          element: filter.element,
          ...(filter.accents ? { accents: filter.accents } : {}),
          from: attackerPos,
          to: isFumble ? attackerPos : primaryTarget!.pos,
          fromBaseRadiusInches: attackerRadius,
          toBaseRadiusInches: isFumble
            ? attackerRadius
            : primaryTarget!.baseRadiusInches,
        },
      ],
      deliveryArrivalMs:
        variant === "automatic_burst"
          ? 125
          : variant === "shotgun_fan"
          ? 110
          : 95,
    };
  }

  return { specs: [], deliveryArrivalMs: 0 };
}

function buildPendingScatterStageAFx(input: {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  payload: PendingCombatScatterPayload;
  actionHint?: CombatActionFxHint | null;
}): CanvasAnimationSpec[] {
  const { prev, next, ruleset, payload, actionHint } = input;
  const fin = payload.finalization;
  const attackerPos = resolveUnitPos(prev, next, fin.attackerId);
  if (!attackerPos) return [];

  const actionMeta = resolveActionFxMeta(
    prev,
    ruleset,
    fin.attackerId,
    fin.actionMode,
    fin.actionKey,
    fin.sourceId,
    fin.shortLabel
  );
  const labelLow = fin.shortLabel.toLowerCase();
  const sourceIdLow = fin.sourceId.toLowerCase();
  const isSpell = fin.actionMode === "spell" || sourceIdLow.startsWith("up_");
  const donorPositions = isSpell
    ? detectRemoteSinDonorPositions(
        prev,
        next,
        fin.attackerId,
        actionHint?.sinDonorUnitIds
      )
    : [];
  const hasRemoteDonors = donorPositions.length > 0;
  const siphonLeadInMs = hasRemoteDonors ? REMOTE_SIN_WISP_BEAT_MS : 0;
  const murad = isMuradBombardSignal(actionMeta, sourceIdLow, labelLow);
  const filter = resolveCombatAttackFxFilter({
    state: prev,
    ruleset,
    attackerId: fin.attackerId,
    actionMeta,
    actionKind: fin.actionMode,
    sourceId: sourceIdLow,
    actionKey: fin.actionKey,
    label: fin.shortLabel,
    actionOutcome: fin.actionOutcome,
    blastRadiusInches: payload.blastRadiusInches,
  });

  const specs: CanvasAnimationSpec[] = [];
  if (hasRemoteDonors) {
    specs.push({
      kind: "sin_siphon",
      casterPos: attackerPos,
      casterBaseRadiusInches: getBaseRadiusInches(prev, fin.attackerId),
      donorPositions,
      durationMs: SIN_SIPHON_LEAD_IN_MS,
      delayMs: 0,
    });
  }
  if (isSpell) {
    specs.push({
      kind: "occult_cast",
      element: filter.element,
      ...(filter.accents ? { accents: filter.accents } : {}),
      casterPos: attackerPos,
      casterBaseRadiusInches: getBaseRadiusInches(prev, fin.attackerId),
      donorPositions: hasRemoteDonors ? donorPositions : undefined,
      ...(hasRemoteDonors ? { skipInlineDonorSiphon: true } : {}),
      suppressOutboundHex: true,
      delayMs: siphonLeadInMs,
    });
  }
  specs.push({
    kind: "lobbed_blast",
    phase: "outbound_to_aim",
    element: filter.element,
    ...(filter.accents ? { accents: filter.accents } : {}),
    from: attackerPos,
    aimPoint: payload.originPoint,
    blastRadiusInches: Math.max(1, payload.blastRadiusInches),
    ...(murad
      ? { secondaryRippleRadiusInches: Math.max(payload.blastRadiusInches + 0.9, 3.9) }
      : {}),
    delayMs: siphonLeadInMs,
  });
  return specs;
}

function buildPendingScatterStageBFx(input: {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  prevScatter: PendingCombatScatterPayload;
  landedPoint: Point3D;
}): { specs: CanvasAnimationSpec[]; arrivalMs: number } {
  const { prev, ruleset, prevScatter, landedPoint } = input;
  const fin = prevScatter.finalization;
  const actionMeta = resolveActionFxMeta(
    prev,
    ruleset,
    fin.attackerId,
    fin.actionMode,
    fin.actionKey,
    fin.sourceId,
    fin.shortLabel
  );
  const labelLow = fin.shortLabel.toLowerCase();
  const sourceIdLow = fin.sourceId.toLowerCase();
  const murad = isMuradBombardSignal(actionMeta, sourceIdLow, labelLow);
  const filter = resolveCombatAttackFxFilter({
    state: prev,
    ruleset,
    attackerId: fin.attackerId,
    actionMeta,
    actionKind: fin.actionMode,
    sourceId: sourceIdLow,
    actionKey: fin.actionKey,
    label: fin.shortLabel,
    actionOutcome: fin.actionOutcome,
    blastRadiusInches: prevScatter.blastRadiusInches,
  });
  const phases = resolveLobbedBlastPhaseDurationsMs({
    phase: "scatter_hop_and_detonate",
    from: prevScatter.originPoint,
    aimPoint: prevScatter.originPoint,
    landedPoint,
  });

  return {
    specs: [
      {
        kind: "lobbed_blast",
        phase: "scatter_hop_and_detonate",
        element: filter.element,
        ...(filter.accents ? { accents: filter.accents } : {}),
        from: prevScatter.originPoint,
        aimPoint: prevScatter.originPoint,
        landedPoint,
        blastRadiusInches: Math.max(1, prevScatter.blastRadiusInches),
        ...(murad
          ? {
              secondaryRippleRadiusInches: Math.max(
                prevScatter.blastRadiusInches + 0.9,
                3.9
              ),
            }
          : {}),
        delayMs: 0,
      },
    ],
    arrivalMs: phases.arrivalMs,
  };
}

function buildPreInjuryStep1Fx(input: {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  payload: PendingCombatPreInjuryPayload;
  actionHint?: CombatActionFxHint | null;
}): CanvasAnimationSpec[] {
  const { prev, next, ruleset, payload, actionHint } = input;
  const fin = payload.finalization;
  const actionMeta = resolveActionFxMeta(
    prev,
    ruleset,
    fin.attackerId,
    fin.actionMode,
    fin.actionKey,
    fin.sourceId,
    fin.shortLabel
  );
  const targetIds = payload.hitSlots.map((hs) => hs.unitId);
  if (targetIds.length === 0 && fin.effectiveTargetUnitId) {
    targetIds.push(fin.effectiveTargetUnitId);
  } else if (targetIds.length === 0 && fin.targetUnitId) {
    targetIds.push(fin.targetUnitId);
  }

  const donorPositions =
    fin.actionMode === "spell" || fin.sourceId.toLowerCase().startsWith("up_")
      ? detectRemoteSinDonorPositions(
          prev,
          next,
          fin.attackerId,
          actionHint?.sinDonorUnitIds
        )
      : [];

  let scatterInfo: {
    originPoint: Point3D;
    landedPoint: Point3D;
    blastRadiusInches?: number;
    blocked?: boolean;
  } | null = null;
  if (payload.blastOutcome) {
    const center = payload.blastOutcome.blastCenter;
    if (center) {
      const zCenter = resolveGroundPointElevationZ(
        center,
        next.terrain,
        ruleset.los
      );
      const origPt =
        fin.targetPoint ??
        (fin.effectiveTargetUnitId
          ? resolveUnitPos(prev, next, fin.effectiveTargetUnitId)
          : null) ??
        { x: center.x, y: center.y, z: zCenter };
      scatterInfo = {
        originPoint: origPt,
        landedPoint: { x: center.x, y: center.y, z: zCenter },
        blastRadiusInches: actionMeta.parsed.blastRadiusInches,
        blocked: payload.blastOutcome.scatterBlockedOrOffBoard,
      };
    } else if (payload.blastOutcome.scatterBlockedOrOffBoard) {
      const origPt =
        fin.targetPoint ??
        (fin.effectiveTargetUnitId
          ? resolveUnitPos(prev, next, fin.effectiveTargetUnitId)
          : null) ??
        resolveUnitPos(prev, next, fin.attackerId) ?? { x: 0, y: 0, z: 0 };
      scatterInfo = {
        originPoint: origPt,
        landedPoint: origPt,
        blastRadiusInches: actionMeta.parsed.blastRadiusInches,
        blocked: true,
      };
    }
  }

  return buildAttackDeliverySpecs({
    prev,
    next,
    ruleset,
    attackerId: fin.attackerId,
    actionMeta,
    actionKind: fin.actionMode,
    sourceId: fin.sourceId,
    actionKey: fin.actionKey,
    label: fin.shortLabel,
    actionOutcome: fin.actionOutcome,
    subAttackTotal: fin.subAttackTotal,
    targetUnitIds: targetIds,
    targetPoint: fin.targetPoint,
    scatterInfo,
    donorPositions,
    beamChainHop: actionHint?.beamChainHop,
  }).specs;
}

function collectLiturgicalRecipientPositions(
  prev: MatchState,
  next: MatchState,
  actorId: string,
  explicitTargetId?: string | null
): Point3D[] {
  const actorProf = findProfile(prev, actorId) ?? findProfile(next, actorId);
  const out: Point3D[] = [];
  const seen = new Set<string>([actorId]);

  if (explicitTargetId && !seen.has(explicitTargetId)) {
    const p = resolveUnitPos(prev, next, explicitTargetId);
    if (p) {
      seen.add(explicitTargetId);
      out.push(p);
    }
  }

  for (const [uid, nextU] of Object.entries(next.units)) {
    if (seen.has(uid)) continue;
    const prevU = prev.units[uid];
    if (!prevU) continue;
    const prof = findProfile(next, uid);
    if (actorProf && prof && prof.side !== actorProf.side) continue;
    const blessingGained = (nextU.markers.blessing ?? 0) > (prevU.markers.blessing ?? 0);
    const bloodRemoved = (nextU.markers.blood ?? 0) < (prevU.markers.blood ?? 0);
    const infRemoved = (nextU.markers.infection ?? 0) < (prevU.markers.infection ?? 0);
    const stoodUp = prevU.flags.includes("down") && !nextU.flags.includes("down");
    const ammoBound =
      Object.keys(nextU.boundAmmunition ?? {}).length >
      Object.keys(prevU.boundAmmunition ?? {}).length;
    if (blessingGained || bloodRemoved || infRemoved || stoodUp || ammoBound) {
      seen.add(uid);
      out.push(toPoint3D(nextU));
    }
  }
  return out;
}

function translateSpecialAndAuraDeliveryFx(input: {
  prev: MatchState;
  next: MatchState;
  lastAction: SerializedMatchAction | null;
  actionHint?: CombatActionFxHint | null;
  tracker?: CombatStep1FxNonceTracker | null;
}): CombatDeliveryTranslationResult {
  const { prev, next, lastAction, actionHint, tracker } = input;
  const specs: CanvasAnimationSpec[] = [];
  let targetReactionDelayMs = 0;
  let attackerId: string | null = null;

  const lastType = lastAction?.type ?? actionHint?.type ?? null;
  const rawActionId =
    (typeof lastAction?.actionId === "string" ? lastAction.actionId : null) ??
    actionHint?.actionId ??
    null;
  const actionId = rawActionId ? rawActionId.trim().toLowerCase() : null;
  const actorId =
    (typeof lastAction?.unitId === "string" ? lastAction.unitId : null) ??
    actionHint?.unitId ??
    next.pendingReaction?.actorUnitId ??
    next.activeActivation?.unitId ??
    prev.activeActivation?.unitId ??
    null;

  // 1. Self-centered Origin Nova triggers (`Day of His Wrath`, `Crown of Hellfire` / `searing_flames`,
  // `Oppressive Brilliance`, `Broken Crown`, `Disease Carrier`)
  const prevTriggers = new Set(prev.activeActivation?.appliedTriggers ?? []);
  const newTriggers = (next.activeActivation?.appliedTriggers ?? []).filter(
    (t) => !prevTriggers.has(t)
  );

  const novaCandidates: Array<{
    element: "gas" | "radiant" | "hellfire" | "blight";
    radiusInches: number;
    originId: string;
  }> = [];

  if (actorId) {
    if (actionId === "day_of_his_wrath") {
      novaCandidates.push({
        element: "radiant",
        radiusInches: 3.0,
        originId: actorId,
      });
    } else if (
      actionId === "crown_of_hellfire" ||
      actionId === "searing_flames" ||
      newTriggers.includes("searing_flames")
    ) {
      novaCandidates.push({
        element: "hellfire",
        radiusInches: 2.0,
        originId: actorId,
      });
    } else if (
      actionId === "oppressive_brilliance" ||
      newTriggers.includes("oppressive_brilliance")
    ) {
      novaCandidates.push({
        element: "radiant",
        radiusInches: 3.0,
        originId: actorId,
      });
    } else if (
      actionId === "broken_crown" ||
      newTriggers.some((t) => t.startsWith("broken_crown_"))
    ) {
      novaCandidates.push({
        element: "blight",
        radiusInches: 2.0,
        originId: actorId,
      });
    } else if (
      actionId === "disease_carrier" ||
      newTriggers.includes("disease_carrier")
    ) {
      novaCandidates.push({
        element: "blight",
        radiusInches: 2.0,
        originId: actorId,
      });
    }
  }

  for (const nc of novaCandidates) {
    const pos = resolveUnitPos(prev, next, nc.originId);
    if (!pos) continue;
    specs.push({
      kind: "origin_nova",
      element: nc.element,
      origin: pos,
      radiusInches: nc.radiusInches,
      baseRadiusInches: getBaseRadiusInches(prev, nc.originId),
    });
    attackerId = nc.originId;
    targetReactionDelayMs = Math.max(targetReactionDelayMs, 65);
  }
  if (specs.length > 0) {
    return {
      specs,
      targetReactionDelayMs,
      attackerId,
      isFumbleSelfHit: false,
      sinDonorUnitIds: [],
    };
  }

  // 2. Non-Cast-Spell Occult/Goetic Abilities (`cast_left_hand_path`, `cast_slavemaster`, `price_of_greed`, `break_vessel`)
  if (
    actorId &&
    ((lastType && OCCULT_NON_CAST_SPELL_ACTION_IDS.has(lastType)) ||
      (actionId && OCCULT_NON_CAST_SPELL_ACTION_IDS.has(actionId)))
  ) {
    const casterPos = resolveUnitPos(prev, next, actorId);
    if (casterPos) {
      const donorInfo = detectRemoteSinDonors(
        prev,
        next,
        actorId,
        actionHint?.sinDonorUnitIds
      );
      const donorPositions = donorInfo.positions;
      const explicitTargetId =
        (typeof lastAction?.targetUnitId === "string"
          ? lastAction.targetUnitId
          : null) ??
        (typeof lastAction?.yokeFiendId === "string"
          ? lastAction.yokeFiendId
          : null) ??
        actionHint?.targetUnitId ??
        null;
      const targetPositions: Point3D[] = [];
      if (explicitTargetId && explicitTargetId !== actorId) {
        const tp = resolveUnitPos(prev, next, explicitTargetId);
        if (tp) targetPositions.push(tp);
      }
      const hasRemoteDonors = donorPositions.length > 0;
      const siphonLeadInMs = hasRemoteDonors ? REMOTE_SIN_WISP_BEAT_MS : 0;
      if (hasRemoteDonors) {
        specs.push({
          kind: "sin_siphon",
          casterPos,
          casterBaseRadiusInches: getBaseRadiusInches(prev, actorId),
          donorPositions,
          durationMs: SIN_SIPHON_LEAD_IN_MS,
          delayMs: 0,
        });
      }
      specs.push({
        kind: "occult_cast",
        casterPos,
        casterBaseRadiusInches: getBaseRadiusInches(prev, actorId),
        donorPositions: hasRemoteDonors ? donorPositions : undefined,
        ...(hasRemoteDonors ? { skipInlineDonorSiphon: true } : {}),
        targetPositions: targetPositions.length > 0 ? targetPositions : undefined,
        suppressOutboundHex: false,
        delayMs: siphonLeadInMs,
      });
      return {
        specs,
        targetReactionDelayMs: siphonLeadInMs + 95,
        attackerId: actorId,
        isFumbleSelfHit: false,
        sinDonorUnitIds: donorInfo.donorUnitIds,
      };
    }
  }

  // 3. Primitive 15: Liturgical / Command Tarnished-Gold Rosette Ripple
  const isSpecialChoiceResolve = lastType === "resolve_special_choice";
  if (
    isSpecialChoiceResolve &&
    prev.pendingReaction?.kind === "special_action_choice" &&
    tracker?.isSpecialChoiceConsumed(prev.pendingReaction.id)
  ) {
    return {
      specs: [],
      targetReactionDelayMs: 0,
      attackerId: null,
      isFumbleSelfHit: false,
      sinDonorUnitIds: [],
    };
  }

  const triggeredGuidance =
    newTriggers.includes("guidance_guided") || actionId === "guidance";
  const isLiturgicalAction =
    Boolean(actionId && LITURGICAL_COMMAND_ACTION_IDS.has(actionId)) ||
    triggeredGuidance ||
    (isSpecialChoiceResolve &&
      prev.pendingReaction?.kind === "special_action_choice" &&
      typeof prev.pendingReaction.payload?.actionId === "string" &&
      LITURGICAL_COMMAND_ACTION_IDS.has(
        prev.pendingReaction.payload.actionId.toLowerCase()
      ));

  if (isLiturgicalAction && actorId) {
    const actorPos = resolveUnitPos(prev, next, actorId);
    if (actorPos) {
      const explicitTargetId =
        (typeof lastAction?.targetUnitId === "string"
          ? lastAction.targetUnitId
          : null) ??
        actionHint?.targetUnitId ??
        next.pendingReaction?.targetUnitId ??
        prev.pendingReaction?.targetUnitId ??
        null;
      const recipientPositions = collectLiturgicalRecipientPositions(
        prev,
        next,
        actorId,
        explicitTargetId
      );
      specs.push({
        kind: "liturgical_command",
        actorPos,
        actorBaseRadiusInches: getBaseRadiusInches(prev, actorId),
        recipientPositions:
          recipientPositions.length > 0 ? recipientPositions : undefined,
      });
      if (next.pendingReaction?.kind === "special_action_choice") {
        tracker?.recordSpecialChoiceEmitted(next.pendingReaction.id);
      }
      return {
        specs,
        targetReactionDelayMs: 0,
        attackerId: actorId,
        isFumbleSelfHit: false,
        sinDonorUnitIds: [],
      };
    }
  }

  return {
    specs: [],
    targetReactionDelayMs: 0,
    attackerId: null,
    isFumbleSelfHit: false,
    sinDonorUnitIds: [],
  };
}

/**
 * Translates combat attacks, multi-step pauses (`combat_scatter`, `combat_pre_injury`,
 * `combat_ledge_fall`, `combat_post_damage`), direct `scenarioMarker` attacks, Goetic
 * casts, self-origin novas, and liturgical/command actions into Primitives 8–15 with
 * Step-1 nonce deduplication and arrival timing sync.
 */
export function translateCombatDeliveryFx(input: {
  prev: MatchState;
  next: MatchState;
  ruleset: RulesetConstants;
  lastAction: SerializedMatchAction | null;
  newCombatLogs: readonly CombatLogEntry[];
  actionHint?: CombatActionFxHint | null;
  combatFxTracker?: CombatStep1FxNonceTracker | null;
}): CombatDeliveryTranslationResult {
  const {
    prev,
    next,
    ruleset,
    lastAction,
    newCombatLogs,
    actionHint,
    combatFxTracker,
  } = input;

  const prevScatter = getPendingCombatScatter(prev);
  const nextScatter = getPendingCombatScatter(next);
  const prevPreInj = getPendingCombatPreInjury(prev);
  const nextPreInj = getPendingCombatPreInjury(next);
  const prevLedge = getPendingCombatLedgeFall(prev);
  const nextLedge = getPendingCombatLedgeFall(next);
  const prevPost = getPendingCombatPostDamage(prev);
  const nextPost = getPendingCombatPostDamage(next);

  // =========================================================================
  // Case A: Interactive `combat_scatter` Stage A (Step 1 pauses on scatter)
  // =========================================================================
  if (!prevScatter && nextScatter) {
    const fin = nextScatter.payload.finalization;
    const nonce = buildCombatSessionNonce(next.turn, fin);
    const isSpell = fin.actionMode === "spell" || fin.sourceId.toLowerCase().startsWith("up_");
    const donorIds = isSpell
      ? detectRemoteSinDonors(prev, next, fin.attackerId, actionHint?.sinDonorUnitIds).donorUnitIds
      : [];
    const specs = buildPendingScatterStageAFx({
      prev,
      next,
      ruleset,
      payload: nextScatter.payload,
      actionHint,
    });
    combatFxTracker?.recordScatterOutbound(nonce, nextScatter.reactionId);
    return {
      specs,
      targetReactionDelayMs: 0,
      attackerId: fin.attackerId,
      isFumbleSelfHit: false,
      sinDonorUnitIds: donorIds,
    };
  }

  // =========================================================================
  // Case B: Interactive `combat_scatter` Stage B (`P_0 -> P_s` hop & detonate)
  // =========================================================================
  if (prevScatter && !nextScatter) {
    const fin = prevScatter.payload.finalization;
    const nonce = buildCombatSessionNonce(prev.turn, fin);

    // Resolve landed point P_s from nextPreInj blastOutcome or newly committed CombatLogEntry
    let landedPoint: Point3D | null = null;
    let scatterBlocked = false;
    if (nextPreInj?.payload.blastOutcome) {
      const c = nextPreInj.payload.blastOutcome.blastCenter;
      scatterBlocked = Boolean(
        nextPreInj.payload.blastOutcome.scatterBlockedOrOffBoard || !c
      );
      if (c) {
        landedPoint = {
          x: c.x,
          y: c.y,
          z: resolveGroundPointElevationZ(c, next.terrain, ruleset.los),
        };
      }
    } else if (newCombatLogs[0]?.scatterInfo) {
      const si = newCombatLogs[0].scatterInfo;
      scatterBlocked = Boolean(si.blocked);
      landedPoint = {
        x: si.finalPoint.x,
        y: si.finalPoint.y,
        z: resolveGroundPointElevationZ(si.finalPoint, next.terrain, ruleset.los),
      };
    }

    const nextMultiStepRxId =
      nextPreInj?.reactionId ??
      nextLedge?.reactionId ??
      nextPost?.reactionId ??
      null;

    if (scatterBlocked || !landedPoint) {
      if (nextMultiStepRxId) {
        combatFxTracker?.recordStep1DeliveryConsumed(nonce, nextMultiStepRxId);
      } else {
        combatFxTracker?.finishSession();
      }
      return {
        specs: [],
        targetReactionDelayMs: 0,
        attackerId: fin.attackerId,
        isFumbleSelfHit: false,
        sinDonorUnitIds: [],
      };
    }

    const builtB = buildPendingScatterStageBFx({
      prev,
      next,
      ruleset,
      prevScatter: prevScatter.payload,
      landedPoint,
    });

    if (nextMultiStepRxId) {
      combatFxTracker?.recordStep1DeliveryConsumed(nonce, nextMultiStepRxId);
    } else {
      combatFxTracker?.finishSession();
    }

    return {
      specs: builtB.specs,
      targetReactionDelayMs: nextPreInj ? 0 : builtB.arrivalMs,
      attackerId: fin.attackerId,
      isFumbleSelfHit: false,
      sinDonorUnitIds: [],
    };
  }

  // =========================================================================
  // Case C: Step 1 pauses directly on Step 2 (`combat_pre_injury`)
  // =========================================================================
  if (!prevPreInj && !prevLedge && !prevPost && nextPreInj) {
    const fin = nextPreInj.payload.finalization;
    const nonce = buildCombatSessionNonce(next.turn, fin);
    const isSpell = fin.actionMode === "spell" || fin.sourceId.toLowerCase().startsWith("up_");
    const donorIds = isSpell
      ? detectRemoteSinDonors(prev, next, fin.attackerId, actionHint?.sinDonorUnitIds).donorUnitIds
      : [];
    const specs = buildPreInjuryStep1Fx({
      prev,
      next,
      ruleset,
      payload: nextPreInj.payload,
      actionHint,
    });
    combatFxTracker?.recordStep1DeliveryConsumed(nonce, nextPreInj.reactionId);
    return {
      specs,
      targetReactionDelayMs: 0,
      attackerId: fin.attackerId,
      isFumbleSelfHit: fin.actionOutcome === "FUMBLE",
      sinDonorUnitIds: donorIds,
    };
  }

  // =========================================================================
  // Case D: Continuation / Final Commit from `combat_pre_injury`,
  // `combat_ledge_fall`, or `combat_post_damage` -> Step-1 Nonce Dedup!
  // =========================================================================
  const prevMultiStep = prevPreInj ?? prevLedge ?? prevPost;
  if (prevMultiStep) {
    const fin = prevMultiStep.payload.finalization;
    const nonce = buildCombatSessionNonce(prev.turn, fin);
    const nextMultiStepRxId =
      nextLedge?.reactionId ?? nextPost?.reactionId ?? null;

    // Even when called statelessly without a tracker, transitioning out of
    // combat_pre_injury / combat_ledge_fall / combat_post_damage is ALWAYS a
    // post-Step-1 continuation whose delivery FX already fired on Step 1!
    const alreadyConsumed = combatFxTracker
      ? combatFxTracker.isStep1DeliveryConsumed(nonce, prevMultiStep.reactionId) ||
        true
      : true;

    if (nextMultiStepRxId) {
      combatFxTracker?.trackReactionChain(nextMultiStepRxId);
    } else {
      combatFxTracker?.finishSession();
    }

    if (alreadyConsumed) {
      const donorIds = detectRemoteSinDonors(
        prev,
        next,
        fin.attackerId,
        actionHint?.sinDonorUnitIds
      ).donorUnitIds;
      return {
        specs: [],
        targetReactionDelayMs: 0,
        attackerId: fin.attackerId,
        isFumbleSelfHit: false,
        sinDonorUnitIds: donorIds,
      };
    }
  }

  // =========================================================================
  // Case E: Fast-Path Combat Commit (1-Click Attack, Direct Scenario Marker
  // Attack, Retreat Free Strike, Torture, Cast Spell, Sparring Bot Packet,
  // OR Step-1 that auto-drained Step 2 directly into ledge_fall/post_damage)
  // =========================================================================
  const combatDeliveryLogs = newCombatLogs.filter(
    (entry) => !isVolatileReactionCombatLog(entry)
  );
  if (combatDeliveryLogs.length > 0) {
    const allSpecs: CanvasAnimationSpec[] = [];
    const allSinDonorIds = new Set<string>();
    let maxArrivalMs = 0;
    let firstAttackerId: string | null = null;
    let anyFumbleSelfHit = false;

    for (const entry of combatDeliveryLogs) {
      firstAttackerId = firstAttackerId ?? entry.attackerId;
      if (entry.actionOutcome === "FUMBLE") {
        anyFumbleSelfHit = true;
      }

      const actionKeyHint =
        (typeof lastAction?.actionKey === "string"
          ? lastAction.actionKey
          : null) ??
        actionHint?.actionKey ??
        nextLedge?.payload.finalization.actionKey ??
        nextPost?.payload.finalization.actionKey ??
        null;

      const actionMeta = resolveActionFxMeta(
        prev,
        ruleset,
        entry.attackerId,
        entry.kind,
        actionKeyHint,
        null,
        entry.weaponOrSpellLabel
      );

      const targetIds = entry.targets.map((t) => t.unitId);
      if (targetIds.length === 0) {
        const fallbackTargetId =
          (typeof lastAction?.targetUnitId === "string"
            ? lastAction.targetUnitId
            : null) ??
          actionHint?.targetUnitId ??
          entry.meleeRedirectRoll?.redirectedToUnitId ??
          null;
        if (fallbackTargetId) {
          targetIds.push(fallbackTargetId);
        }
      }

      const markerIdHint =
        (typeof lastAction?.targetScenarioMarkerId === "string"
          ? lastAction.targetScenarioMarkerId
          : null) ??
        actionHint?.targetScenarioMarkerId ??
        null;

      const targetPointHint: Point3D | null =
        lastAction &&
        typeof lastAction.targetPoint === "object" &&
        lastAction.targetPoint !== null &&
        typeof (lastAction.targetPoint as { x?: unknown }).x === "number" &&
        typeof (lastAction.targetPoint as { y?: unknown }).y === "number"
          ? {
              x: (lastAction.targetPoint as { x: number }).x,
              y: (lastAction.targetPoint as { y: number }).y,
              z:
                typeof (lastAction.targetPoint as { z?: unknown }).z === "number"
                  ? (lastAction.targetPoint as { z: number }).z
                  : resolveGroundPointElevationZ(
                      lastAction.targetPoint as { x: number; y: number },
                      next.terrain,
                      ruleset.los
                    ),
            }
          : null;

      let scatterInfo: {
        originPoint: Point3D;
        landedPoint: Point3D;
        blastRadiusInches?: number;
        blocked?: boolean;
      } | null = null;
      if (entry.scatterInfo) {
        const landedZ = resolveGroundPointElevationZ(
          entry.scatterInfo.finalPoint,
          next.terrain,
          ruleset.los
        );
        const origPt =
          targetPointHint ??
          (targetIds[0] ? resolveUnitPos(prev, next, targetIds[0]) : null) ?? {
            x: entry.scatterInfo.finalPoint.x,
            y: entry.scatterInfo.finalPoint.y,
            z: landedZ,
          };
        scatterInfo = {
          originPoint: origPt,
          landedPoint: {
            x: entry.scatterInfo.finalPoint.x,
            y: entry.scatterInfo.finalPoint.y,
            z: landedZ,
          },
          blastRadiusInches: actionMeta.parsed.blastRadiusInches,
          blocked: entry.scatterInfo.blocked,
        };
      }

      const isSpellEntry = entry.kind === "spell";
      const donorInfo = detectRemoteSinDonors(
        prev,
        next,
        entry.attackerId,
        actionHint?.sinDonorUnitIds
      );
      if (isSpellEntry) {
        for (const did of donorInfo.donorUnitIds) {
          allSinDonorIds.add(did);
        }
      } else {
        // Also track friendly Sin donors spent on Blood Magic / Black Heart during non-spell attacks
        const atkProf =
          findProfile(prev, entry.attackerId) ?? findProfile(next, entry.attackerId);
        const targetIdSet = new Set(entry.targets.map((t) => t.unitId));
        for (const did of donorInfo.donorUnitIds) {
          if (targetIdSet.has(did)) continue;
          const dp = findProfile(prev, did) ?? findProfile(next, did);
          if (!atkProf || !dp || dp.side === atkProf.side) {
            allSinDonorIds.add(did);
          }
        }
      }
      const donorPositions = isSpellEntry ? donorInfo.positions : [];

      const isPuntOvercharge = Boolean(
        actionMeta.canPuntGunOvercharge &&
          (entry.weaponOrSpellLabel.toLowerCase().includes("overcharge") ||
            Boolean(
              (lastAction?.toggles as { usePuntGunOvercharge?: boolean } | undefined)
                ?.usePuntGunOvercharge
            ))
      );

      const entryNotes = entry.targets.flatMap((t) => [
        ...(t.notes ?? []),
        t.injuryPoolDesc ?? "",
      ]);
      const entryUsedBloodbath = entry.targets.some((t) => Boolean(t.usedBloodbath));

      const built = buildAttackDeliverySpecs({
        prev,
        next,
        ruleset,
        attackerId: entry.attackerId,
        actionMeta,
        actionKind: entry.kind,
        sourceId: actionMeta.sourceId || null,
        actionKey: actionKeyHint,
        label: entry.weaponOrSpellLabel,
        actionOutcome: entry.actionOutcome ?? null,
        subAttackTotal: entry.subAttackTotal,
        targetUnitIds: targetIds,
        targetPoint: targetPointHint,
        targetScenarioMarkerId: markerIdHint,
        targetLabel: entry.targetLabel,
        scatterInfo,
        overrideBlastRadiusInches: isPuntOvercharge ? 3 : undefined,
        donorPositions,
        beamChainHop: actionHint?.beamChainHop,
        combatNotes: entryNotes,
        usedBloodbath: entryUsedBloodbath,
        actionPoolDesc: entry.actionPoolDesc ?? null,
      });
      allSpecs.push(...built.specs);
      maxArrivalMs = Math.max(maxArrivalMs, built.deliveryArrivalMs);
    }

    // If Step 1 auto-drained Step 2 directly into `combat_ledge_fall` or `combat_post_damage`,
    // record the consumed Step-1 nonce so resolving Step 2B/3 won't replay delivery FX!
    const nextDeferred = nextLedge ?? nextPost;
    if (nextDeferred) {
      const nonce = buildCombatSessionNonce(
        next.turn,
        nextDeferred.payload.finalization
      );
      combatFxTracker?.recordStep1DeliveryConsumed(
        nonce,
        nextDeferred.reactionId
      );
    }

    return {
      specs: allSpecs,
      targetReactionDelayMs: maxArrivalMs,
      attackerId: firstAttackerId,
      isFumbleSelfHit: anyFumbleSelfHit,
      sinDonorUnitIds: Array.from(allSinDonorIds),
    };
  }

  // =========================================================================
  // Case F: Non-CombatLog Special Actions, Activation-Start Novas,
  // Occult Non-Cast-Spell Abilities, and Liturgical/Command Rosettes
  // =========================================================================
  return translateSpecialAndAuraDeliveryFx({
    prev,
    next,
    lastAction,
    actionHint,
    tracker: combatFxTracker,
  });
}
