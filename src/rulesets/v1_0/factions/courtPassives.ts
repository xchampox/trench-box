import type {
  BaseShape, MatchState, RulesetCatalog, RulesetConstants,
  Side, StatusFlagDef, UnitProfile, UnitState,
} from "../../../engine/types";
import { resolveCanonicalEquipmentId, resolveCatalogModel } from "../index";
import {
  COURT_SIN_FACTION_IDS, isDesecratedSaintProfile, isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET, resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords, resolveUnitEffectiveFactionId,
} from "../loadoutRules";

/* Milestone 5B: One-way leaf module for Musical Instrument + Court (Base/Sloth/Pride/Wrath) passives & ticks. */

const MM_PER_INCH = 25.4;

export interface CourtModifierTerm { label: string; value: number; }
export interface CourtStartTick {
  key: "beacon_of_corruption" | "totemic_sin" | "pride_superior";
  label: string; detail: string; unitId: string; markerId: "sin"; delta: number;
}
export interface CourtEndTickTarget {
  unitId: string; code: string; name: string; gapInches: number;
  negatesFire: boolean; negateReason: string | null;
}
export interface CourtEndTickGroup {
  key: "searing_flames" | "oppressive_brilliance"; sourceLabel: string; targets: CourtEndTickTarget[];
}

interface CourtTokenBag { ids: Set<string>; names: Set<string>; }

const normId = (raw: string): string => raw.trim().toLowerCase();
const normName = (raw: string): string =>
  raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "").replace(/[^a-z0-9]+/g, " ").trim();

function directionalRadiusInches(base: BaseShape, rotDeg: number, dx: number, dy: number): number {
  if (base.kind === "round") return (base.mm * 0.5) / MM_PER_INCH;
  const rx = (base.widthMm * 0.5) / MM_PER_INCH;
  const ry = (base.lengthMm * 0.5) / MM_PER_INCH;
  if (Math.hypot(dx, dy) < 1e-9) return Math.min(rx, ry);
  const theta = Math.atan2(dy, dx) - (rotDeg * Math.PI) / 180;
  const denom = Math.hypot(ry * Math.cos(theta), rx * Math.sin(theta));
  return denom > 1e-9 ? (rx * ry) / denom : Math.min(rx, ry);
}

/** Base-edge-to-base-edge distance in inches (`Math.max(0, hypot(dx, dy) - rA - rB)` for round bases, 3D if Z differs). */
export function measureBaseEdgeDistanceInches(
  profileA: UnitProfile, stateA: UnitState, profileB: UnitProfile, stateB: UnitState
): number {
  if (profileA.id === profileB.id) return 0;
  const dx = stateB.x - stateA.x;
  const dy = stateB.y - stateA.y;
  const rA = directionalRadiusInches(profileA.base, stateA.rot, dx, dy);
  const rB = directionalRadiusInches(profileB.base, stateB.rot, -dx, -dy);
  const gap2D = Math.max(0, Math.hypot(dx, dy) - rA - rB);
  const dz = stateB.z - stateA.z;
  return Math.abs(dz) < 1e-6 ? gap2D : Math.hypot(gap2D, dz);
}

export function isWithinBaseEdgeInches(
  profileA: UnitProfile, stateA: UnitState, profileB: UnitProfile, stateB: UnitState, rangeInches: number
): boolean {
  return measureBaseEdgeDistanceInches(profileA, stateA, profileB, stateB) <= rangeInches + 1e-6;
}

export function isUnitAliveOnBoard(
  uState: UnitState | undefined, statusFlags: readonly StatusFlagDef[]
): uState is UnitState {
  if (!uState) return false;
  for (const f of statusFlags) if (f.nonBlocking && uState.flags.includes(f.id)) return false;
  return !uState.flags.includes("ooa");
}

function collectCourtTokens(profile: UnitProfile, catalog?: RulesetCatalog): CourtTokenBag {
  const ids = new Set<string>();
  const names = new Set<string>();
  const push = (id?: string, name?: string) => {
    if (id) {
      const low = normId(id);
      if (low) {
        ids.add(low);
        if (low.startsWith("up_goetic_")) {
          ids.add(low.replace(/^up_goetic_(?:(?:sloth|pride|lust|wrath|envy|gluttony|greed)_)?/, "up_"));
          ids.add(low.replace(/^up_goetic_/, "up_"));
        }
        names.add(normName(low));
      }
    }
    if (name) {
      const n = normName(name);
      if (n) names.add(n);
    }
  };
  if (profile.modelId && catalog) {
    const cm = resolveCatalogModel(catalog, profile.modelId);
    if (cm) {
      push(cm.id, cm.name);
      for (const aid of cm.abilityIds ?? []) {
        if (PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase()) && !isUnitUpgradePurchased(profile, aid, catalog)) continue;
        push(aid, catalog.abilities[aid]?.name);
      }
      for (const pid of cm.innatePowers ?? []) push(pid, catalog.upgrades[pid]?.name ?? catalog.abilities[pid]?.name);
      for (const eid of cm.innateEquipment ?? []) {
        const canon = resolveCanonicalEquipmentId(catalog, eid) ?? eid;
        push(eid, catalog.equipment[canon]?.name);
        push(canon);
      }
    }
  }
  for (const kw of profile.keywords ?? []) push(kw, kw);
  for (const ab of profile.abilities ?? []) push(ab, ab);
  for (const eq of profile.equipment ?? []) {
    const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq) ?? eq : eq;
    push(eq, eq);
    if (canon !== eq) push(canon);
  }
  const l = profile.loadout;
  if (l) {
    for (const eq of l.equipment ?? []) {
      const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id : eq.id;
      push(eq.id, eq.name);
      if (canon !== eq.id) push(canon);
      for (const aid of eq.abilityIds ?? []) push(aid, catalog?.abilities[aid]?.name);
    }
    for (const ab of l.abilities ?? []) push(ab.id, ab.name);
    for (const up of l.upgrades ?? []) push(up.id, up.name);
    for (const kw of l.keywords ?? []) push(kw.id, kw.name);
  }
  return { ids, names };
}

export function hasUnitToken(
  profile: UnitProfile, catalog: RulesetCatalog | undefined, ids: readonly string[], names: readonly string[]
): boolean {
  const bag = collectCourtTokens(profile, catalog);
  for (const id of ids) if (bag.ids.has(id)) return true;
  for (const nm of names) if (bag.names.has(nm)) return true;
  return false;
}

const findUnitProfileById = (state: MatchState, unitId: string): UnitProfile | undefined =>
  state.rosters.south.profiles.find((p) => p.id === unitId) ??
  state.rosters.north.profiles.find((p) => p.id === unitId);

/* --- Unit Ability / Equipment / Sub-Faction Predicates --- */
export const unitHasBeaconOfCorruptionPassive = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["ab_beaconofcorruption"], ["beacon of corruption"]);
export const unitHasTotemicPassive = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["ab_totemic"], ["totemic"]);
export const unitHasCrownOfHellfirePassive = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_crownofhellfire", "ab_searingflames"], ["crown of hellfire", "searing flames"]);
export const unitHasMusicalInstrumentPassive = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_musicalinstrument", "ab_fanfare", "ab_angelicfanfare"], ["musical instrument", "fanfare", "angelic fanfare"]);
export const unitHasAnnihilator = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  Boolean(c && isDesecratedSaintProfile(c, p)) || hasUnitToken(p, c, ["ab_annihilator"], ["annihilator"]);
export const unitHasShroudOfBalakPassive = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_shroudofbalak", "up_shroudofbalak"], ["shroud of balak"]);
export const unitHasGloriousLight = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_gloriouslight", "ab_gloriouslight"], ["glorious light"]);
export const unitHasInfernalChallenge = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["up_infernalchallenge", "up_goetic_infernalchallenge"], ["infernal challenge"]);
export const unitHasProudDefiance = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["up_prouddefiance", "up_goetic_prouddefiance", "up_goetic_pride_prouddefiance"], ["proud defiance"]);
export const unitHasLocustGait = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_locustgait"], ["locust gait"]);

export function unitIsWrathPitLocust(state: MatchState | null, catalog: RulesetCatalog, profile: UnitProfile): boolean {
  if (resolveBaseArchetypeModelId(catalog, profile) !== "md_pitlocust") return false;
  return resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.wrath ||
    hasUnitToken(profile, catalog, ["ab_poisonstingers_wrath"], []);
}

export function unitHasHellfireSpit(profile: UnitProfile, catalog: RulesetCatalog): boolean {
  return resolveBaseArchetypeModelId(catalog, profile) === "md_pitlocust" &&
    isUnitUpgradePurchased(profile, "ab_hellfirespit", catalog);
}

export function unitHasSeethingHeat(state: MatchState | null, catalog: RulesetCatalog, profile: UnitProfile): boolean {
  return hasUnitToken(profile, catalog, ["ab_seethingheat", "ab_demonicaura_wrath"], ["seething heat"]) ||
    (isDesecratedSaintProfile(catalog, profile) &&
      resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.wrath);
}

export function unitHasOppressiveBrilliance(state: MatchState | null, catalog: RulesetCatalog, profile: UnitProfile): boolean {
  return hasUnitToken(profile, catalog, ["ab_oppressivebrilliance", "ab_demonicaura_pride"], ["oppressive brilliance"]) ||
    (isDesecratedSaintProfile(catalog, profile) &&
      resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.pride);
}

export function unitHasExterminansOmnium(state: MatchState | null, catalog: RulesetCatalog, profile: UnitProfile): boolean {
  return resolveUnitEffectiveFactionId(state, catalog, profile) === COURT_SIN_FACTION_IDS.wrath ||
    hasUnitToken(profile, catalog, ["rl_exterminansomnium", "ab_exterminansomnium"], ["exterminans omnium"]);
}

export function unitEffectiveNegatesFire(
  state: MatchState | null, catalog: RulesetCatalog, profile: UnitProfile
): { negates: boolean; reason: string | null } {
  const kws = resolveEffectiveUnitKeywords(state, catalog, resolveUnitEffectiveFactionId(state, catalog, profile), profile);
  if (kws.has("NEGATE FIRE")) return { negates: true, reason: "NEGATE FIRE" };
  if (kws.has("DEMONIC")) return { negates: true, reason: "DEMONIC" };
  return { negates: false, reason: null };
}

/* --- Per-Turn Activation Guard & Automatic Activation / End-Activation Ticks --- */

/** True if `unitId` already triggered `start_activation` in the current Turn (blocks Proving Ground re-select Sin farming). */
export function hasUnitTriggeredStartActivationThisTurn(state: MatchState, unitId: string): boolean {
  const log = state.actionLog ?? [];
  for (let i = log.length - 1; i >= 0; i--) {
    const pkt = log[i];
    if (pkt.type === "end_turn" || pkt.type === "score_turn_objectives") break;
    if (pkt.type === "start_activation" && pkt.unitId === unitId) return true;
  }
  return false;
}

export function evaluateCourtActivationStartTicks(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  isWretched: (p: UnitProfile) => boolean;
  isPrideSuperiorCarrier: (p: UnitProfile) => boolean;
  hasLoS?: (observerId: string, targetId: string) => boolean;
}): CourtStartTick[] {
  const { state, ruleset, unitId, isWretched, isPrideSuperiorCarrier, hasLoS } = input;
  const profile = findUnitProfileById(state, unitId);
  const u = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return [];

  const out: CourtStartTick[] = [];
  const fid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const effKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, fid, profile);

  if (unitHasBeaconOfCorruptionPassive(profile, ruleset.catalog)) {
    out.push({
      key: "beacon_of_corruption",
      label: "+1 Sin (Beacon of Corruption)",
      detail: "Place 1 Sin Marker on this unit at start of activation.",
      unitId,
      markerId: "sin",
      delta: 1,
    });
  }

  // Totemic (Court p. 15; Core Rulebook pp. 12 & 15 "friendly models" / "within" includes self):
  if (effKws.has("DEMONIC")) {
    const saint = state.rosters[profile.side].profiles.find((f) => {
      const fs = state.units[f.id];
      return isUnitAliveOnBoard(fs, ruleset.statusFlags) &&
        unitHasTotemicPassive(f, ruleset.catalog) &&
        isWithinBaseEdgeInches(profile, u, f, fs, 1.0);
    });
    if (saint) {
      out.push({
        key: "totemic_sin",
        label: `+1 Sin (Totemic ≤1" [${saint.code}])`,
        detail: `Activated DEMONIC unit within 1" of [${saint.code}] ${saint.name}.`,
        unitId,
        markerId: "sin",
        delta: 1,
      });
    }
  }

  if (isPrideSuperiorCarrier(profile)) {
    let best: { profile: UnitProfile; gap: number } | null = null;
    for (const checkSide of ["south", "north"] as const) {
      for (const other of state.rosters[checkSide].profiles) {
        if (other.id === unitId) continue;
        const oState = state.units[other.id];
        if (!isUnitAliveOnBoard(oState, ruleset.statusFlags) || !isWretched(other)) continue;
        const gap = measureBaseEdgeDistanceInches(profile, u, other, oState);
        if (gap > 18.0 + 1e-6 || (hasLoS && !hasLoS(unitId, other.id))) continue;
        if (!best || gap < best.gap) best = { profile: other, gap };
      }
    }
    if (best) {
      out.push({
        key: "pride_superior",
        label: `+1 Sin (Superior ≤18" LoS [${best.profile.code}])`,
        detail: `Pride Praetor/Sorcerer within 18" and in LoS of Wretched [${best.profile.code}] ${best.profile.name} (${best.gap.toFixed(1)}").`,
        unitId,
        markerId: "sin",
        delta: 1,
      });
    }
  }
  return out;
}

export function evaluateCourtEndActivationTicks(
  state: MatchState, ruleset: RulesetConstants, unitId: string
): CourtEndTickGroup[] {
  const profile = findUnitProfileById(state, unitId);
  const u = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return [];

  const oppSide: Side = profile.side === "south" ? "north" : "south";
  const collectEnemies = (radius: number, checkFire: boolean): CourtEndTickTarget[] => {
    const targets: CourtEndTickTarget[] = [];
    for (const opp of state.rosters[oppSide].profiles) {
      const ou = state.units[opp.id];
      if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
      const gap = measureBaseEdgeDistanceInches(profile, u, opp, ou);
      if (gap > radius + 1e-6) continue;
      const nf = checkFire ? unitEffectiveNegatesFire(state, ruleset.catalog, opp) : { negates: false, reason: null };
      targets.push({ unitId: opp.id, code: opp.code, name: opp.name, gapInches: gap, negatesFire: nf.negates, negateReason: nf.reason });
    }
    return targets;
  };

  const groups: CourtEndTickGroup[] = [];
  if (unitHasCrownOfHellfirePassive(profile, ruleset.catalog)) {
    const targets = collectEnemies(1.0, true);
    if (targets.length > 0) groups.push({ key: "searing_flames", sourceLabel: "Crown of Hellfire (Searing Flames)", targets });
  }
  if (unitHasOppressiveBrilliance(state, ruleset.catalog, profile)) {
    const targets = collectEnemies(8.0, false);
    if (targets.length > 0) groups.push({ key: "oppressive_brilliance", sourceLabel: "Oppressive Brilliance", targets });
  }
  return groups;
}

/* --- Musical Instrument, Seething Heat & Exterminans Omnium Hooks --- */

function findNearestFriendlyMatch(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  maxRadiusInches: number,
  predicate: (friend: UnitProfile, fState: UnitState) => boolean
): { unitId: string; code: string; name: string; side: Side; gapInches: number } | null {
  const profile = findUnitProfileById(state, unitId);
  const u = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;
  let best: { unitId: string; code: string; name: string; side: Side; gapInches: number } | null = null;
  for (const friend of state.rosters[profile.side].profiles) {
    const fState = state.units[friend.id];
    if (!isUnitAliveOnBoard(fState, ruleset.statusFlags) || !predicate(friend, fState)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, friend, fState);
    if (gap <= maxRadiusInches + 1e-6 && (!best || gap < best.gapInches)) {
      best = { unitId: friend.id, code: friend.code, name: friend.name, side: friend.side, gapInches: gap };
    }
  }
  return best;
}

export const findNearbyMusicalInstrumentCarrier = (
  state: MatchState, ruleset: RulesetConstants, unitId: string, maxRadiusInches = 4.0
) => findNearestFriendlyMatch(
  state, ruleset, unitId, maxRadiusInches,
  (f, fs) => !fs.flags.includes("down") && unitHasMusicalInstrumentPassive(f, ruleset.catalog)
);

export const findNearbySeethingHeatSaint = (
  state: MatchState, ruleset: RulesetConstants, unitId: string, maxRadiusInches = 8.0
) => findNearestFriendlyMatch(
  state, ruleset, unitId, maxRadiusInches,
  (f) => unitHasSeethingHeat(state, ruleset.catalog, f)
);

export function evaluateCourtMeleeAttackModifiers(
  state: MatchState, ruleset: RulesetConstants, attackerProfile: UnitProfile
): CourtModifierTerm[] {
  const seething = findNearbySeethingHeatSaint(state, ruleset, attackerProfile.id);
  return seething ? [{ label: `Seething Heat (≤8" [${seething.code}])`, value: 1 }] : [];
}

/** Exterminans Omnium (Wrath p. 37): +1 Sin (capped at 6 by caller) on Wrath DEMONIC attacker when FIRE causes an enemy Injury Roll. */
export function evaluateExterminansOmniumSinGain(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  attackerKws: ReadonlySet<string>;
  targetSide: Side;
  attackHasFire: boolean;
  madeInjuryRoll: boolean;
}): number {
  if (!input.madeInjuryRoll || !input.attackHasFire || input.targetSide === input.attackerProfile.side) return 0;
  if (!input.attackerKws.has("DEMONIC") || !unitHasExterminansOmnium(input.state, input.catalog, input.attackerProfile)) return 0;
  return 1;
}
