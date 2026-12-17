import type {
  MatchState, RulesetCatalog, RulesetConstants, Side, UnitProfile, UnitState,
} from "../../../engine/types";
import { resolveCatalogEquipment } from "../index";
import {
  computeUnitWeregildAndStats, COURT_SIN_FACTION_IDS, detectFactionDeadlySin,
  isDesecratedSaintProfile, resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords, resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  hasUnitToken, isUnitAliveOnBoard, isWithinBaseEdgeInches, measureBaseEdgeDistanceInches,
  type CourtModifierTerm,
} from "./courtPassives";

/* Milestone 5C: One-way leaf module for Court Greed, Lust, Envy & Gluttony v1.1 rules + co-located allowlists. */

export const COURT_OTHER_SINS_SCRIPTED_IDS: readonly string[] = [
  "ab_amasswealth", "ab_demonicaura_greed", "rl_avaritianaudit", "ab_greedy", "eq_queensbones",
  "ab_lustful", "ab_penetratinggaze", "ab_demonicaura_lust", "eq_spoilsoflust", "rl_potestasnegata",
  "rl_conspicuousconsumption", "eq_tawdryfinery", "rl_omniadevoranda", "rl_starvingmassesindolentelites",
  "ab_gluttonous", "up_bellyofthebeast", "up_goetic_bellyofthebeast", "up_goetic_gluttony_bellyofthebeast",
  "up_eateroftheflesh", "up_goetic_eateroftheflesh", "up_goetic_gluttony_eateroftheflesh",
  "eq_jawedbascinet", "eq_meatycleaver",
];

export const COURT_OTHER_SINS_CAMPAIGN_IDS: readonly string[] = [
  "eq_esausbargain", "rl_mammonitetradenetwork", "rl_theprinceofgreed", "rl_enviouseyes",
];

export interface UnitDucatValuation { totalDucats: number; hasDucatCost: boolean; }
export interface TargetWeregildStatus {
  totalDucats: number; hasDucatCost: boolean; baseThreshold: number; effectiveThreshold: number;
  halvedBySaint: { unitId: string; code: string; name: string; gapInches: number } | null;
  atOrAboveThreshold: boolean;
}
export interface CourtOtherSinsStartTick {
  key: "amass_wealth_blessing" | "spoils_of_lust_blood";
  label: string; detail: string; unitId: string; markerId: "blessing" | "blood"; delta: number;
}
export interface CourtStartOfTurnTick {
  key: string; side: Side; unitId: string; markerId: "sin"; delta: number; label: string; detail: string;
}

const oppSideOf = (s: Side): Side => (s === "south" ? "north" : "south");
const findProfile = (st: MatchState, id: string): UnitProfile | undefined =>
  st.rosters.south.profiles.find((p) => p.id === id) ?? st.rosters.north.profiles.find((p) => p.id === id);
const baseDiameterMm = (p: UnitProfile): number =>
  p.base.kind === "round" ? p.base.mm : Math.min(p.base.widthMm, p.base.lengthMm);
const hasMuzzle = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_restrainingmuzzle"], ["restraining muzzle"]);
const hasSinYoke = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile, fid: string, id: string, nm: string) =>
  !hasMuzzle(p, c) && (hasUnitToken(p, c, [id], [nm]) ||
    (resolveBaseArchetypeModelId(c, p) === "md_yokefiend" && resolveUnitEffectiveFactionId(s, c, p) === fid));

/* --- Sub-Faction & Trait Predicates --- */
export const unitHasAmassWealth = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  hasUnitToken(p, c, ["ab_amasswealth", "ab_demonicaura_greed"], ["amass wealth"]) ||
  (isDesecratedSaintProfile(c, p) && resolveUnitEffectiveFactionId(s, c, p) === COURT_SIN_FACTION_IDS.greed);
export const unitHasAvaritianAudit = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  resolveUnitEffectiveFactionId(s, c, p) === COURT_SIN_FACTION_IDS.greed || hasUnitToken(p, c, ["rl_avaritianaudit"], ["avaritian audit"]);
export const unitHasGreedy = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  hasSinYoke(s, c, p, COURT_SIN_FACTION_IDS.greed, "ab_greedy", "greedy");
export const unitHasQueensBones = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_queensbones"], ["queen s bones", "queens bones"]);
export const unitHasLustful = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  hasSinYoke(s, c, p, COURT_SIN_FACTION_IDS.lust, "ab_lustful", "lustful");
export const unitHasPenetratingGaze = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  hasUnitToken(p, c, ["ab_penetratinggaze", "ab_demonicaura_lust"], ["penetrating gaze"]) ||
  (isDesecratedSaintProfile(c, p) && resolveUnitEffectiveFactionId(s, c, p) === COURT_SIN_FACTION_IDS.lust);
export const unitHasSpoilsOfLust = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_spoilsoflust"], ["spoils of lust"]);
export const unitIsEnvyHellKnight = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  resolveBaseArchetypeModelId(c, p) === "md_hellknight" && resolveUnitEffectiveFactionId(s, c, p) === COURT_SIN_FACTION_IDS.envy;
export const unitHasPotestasNegata = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  resolveUnitEffectiveFactionId(s, c, p) === COURT_SIN_FACTION_IDS.envy || hasUnitToken(p, c, ["rl_potestasnegata"], ["potestas negata"]);
export const unitHasTawdryFinery = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_tawdryfinery"], ["tawdry finery"]);
export const unitHasOmniaDevoranda = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  resolveUnitEffectiveFactionId(s, c, p) === COURT_SIN_FACTION_IDS.gluttony || hasUnitToken(p, c, ["rl_omniadevoranda"], ["omnia devoranda"]);
export const unitHasGluttonous = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  hasSinYoke(s, c, p, COURT_SIN_FACTION_IDS.gluttony, "ab_gluttonous", "gluttonous");
export const unitHasBellyOfTheBeast = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["up_bellyofthebeast", "up_goetic_bellyofthebeast", "up_goetic_gluttony_bellyofthebeast"], ["belly of the beast"]);
export const unitHasEaterOfTheFlesh = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["up_eateroftheflesh", "up_goetic_eateroftheflesh", "up_goetic_gluttony_eateroftheflesh"], ["eater of the flesh"]);
export const unitHasJawedBascinet = (p: UnitProfile, c?: RulesetCatalog): boolean =>
  hasUnitToken(p, c, ["eq_jawedbascinet"], ["jawed bascinet"]);

export function warbandHasVetitiVoluptas(state: MatchState, catalog: RulesetCatalog, side: Side, caster?: UnitProfile): boolean {
  const isLustUnit = (p: UnitProfile) =>
    detectFactionDeadlySin(resolveUnitEffectiveFactionId(state, catalog, p)) === "lust" ||
    hasUnitToken(p, catalog, ["rl_vetitivoluptas"], ["vetiti voluptas"]);
  return (caster ? isLustUnit(caster) : false) || detectFactionDeadlySin(state.rosters[side].faction) === "lust" ||
    state.rosters[side].profiles.some(isLustUnit);
}

export function unitIsGluttonyWarbandMember(s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean {
  const fid = resolveUnitEffectiveFactionId(s, c, p);
  const isGlut = fid === COURT_SIN_FACTION_IDS.gluttony ||
    hasUnitToken(p, c, ["rl_starvingmassesindolentelites"], ["starving masses indolent elites"]);
  return isGlut && !resolveEffectiveUnitKeywords(s, c, fid, p).has("MERCENARY");
}
export const unitHasGluttonyStarvingDash = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  unitIsGluttonyWarbandMember(s, c, p) && !resolveEffectiveUnitKeywords(s, c, resolveUnitEffectiveFactionId(s, c, p), p).has("ELITE");
export const unitHasGluttonyIndolentElite = (s: MatchState | null, c: RulesetCatalog, p: UnitProfile): boolean =>
  unitIsGluttonyWarbandMember(s, c, p) && resolveEffectiveUnitKeywords(s, c, resolveUnitEffectiveFactionId(s, c, p), p).has("ELITE");

/* --- Ducat Valuation & Weregild Threshold (Greed pp. 20-21) --- */
export const getBaseWeregildThreshold = (turn: number): number => {
  const t = Math.max(1, Math.floor(turn || 1));
  return t === 1 ? 100 : t === 2 ? 80 : t === 3 ? 60 : 40;
};

export function computeUnitDucatValuation(
  state: MatchState | null | undefined, ruleset: RulesetConstants, profile: UnitProfile
): UnitDucatValuation {
  const fid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  let catalogDucats = computeUnitWeregildAndStats({ state, ruleset, factionId: fid, profile }).costDucats;
  if (!(profile.loadout?.equipment?.length) && profile.equipment?.length) {
    for (const eqRaw of profile.equipment) {
      const catEq = resolveCatalogEquipment(ruleset.catalog, eqRaw);
      if (catEq && catEq.currency !== "glory" && typeof catEq.cost === "number" && catEq.cost > 0) catalogDucats += Math.round(catEq.cost);
    }
  }
  const explicitRaw = profile.stats?.costDucats ?? profile.ducats;
  const explicitDucats = typeof explicitRaw === "number" && Number.isFinite(explicitRaw) ? Math.max(0, Math.round(explicitRaw)) : 0;
  const totalDucats = Math.max(catalogDucats, explicitDucats);
  return { totalDucats, hasDucatCost: totalDucats > 0 };
}

function findNearestSideMatch(
  state: MatchState, ruleset: RulesetConstants, side: Side, refProfile: UnitProfile, refState: UnitState,
  maxRange: number, pred: (p: UnitProfile, u: UnitState) => boolean
): { unitId: string; code: string; name: string; gapInches: number } | null {
  let best: { unitId: string; code: string; name: string; gapInches: number } | null = null;
  for (const cand of state.rosters[side].profiles) {
    const cs = state.units[cand.id];
    if (!isUnitAliveOnBoard(cs, ruleset.statusFlags) || !pred(cand, cs)) continue;
    const gap = measureBaseEdgeDistanceInches(refProfile, refState, cand, cs);
    if (gap <= maxRange + 1e-6 && (!best || gap < best.gapInches)) {
      best = { unitId: cand.id, code: cand.code, name: cand.name, gapInches: gap };
    }
  }
  return best;
}

export const findAmassWealthHalvingSaint = (s: MatchState, r: RulesetConstants, tp: UnitProfile, ts: UnitState) =>
  findNearestSideMatch(s, r, oppSideOf(tp.side), tp, ts, 8.0, (o) => unitHasAmassWealth(s, r.catalog, o));
export const findOpposingPenetratingGazeSaint = (s: MatchState, r: RulesetConstants, tp: UnitProfile, ts: UnitState) =>
  findNearestSideMatch(s, r, oppSideOf(tp.side), tp, ts, 4.0, (o) => unitHasPenetratingGaze(s, r.catalog, o));

export function evaluateTargetWeregildStatus(
  state: MatchState, ruleset: RulesetConstants, targetProfile: UnitProfile, targetState: UnitState
): TargetWeregildStatus {
  const val = computeUnitDucatValuation(state, ruleset, targetProfile);
  const baseThreshold = getBaseWeregildThreshold(state.turn);
  const halvedBySaint = findAmassWealthHalvingSaint(state, ruleset, targetProfile, targetState);
  const effectiveThreshold = halvedBySaint ? Math.floor(baseThreshold / 2) : baseThreshold;
  return {
    totalDucats: val.totalDucats, hasDucatCost: val.hasDucatCost, baseThreshold, effectiveThreshold, halvedBySaint,
    atOrAboveThreshold: val.hasDucatCost && val.totalDucats >= effectiveThreshold,
  };
}

/* --- Activation-Start & Turn-Start Ticks --- */
export function evaluateCourtOtherSinsPreTotemicStartTicks(state: MatchState, ruleset: RulesetConstants, unitId: string): CourtOtherSinsStartTick[] {
  const p = findProfile(state, unitId);
  const u = state.units[unitId];
  if (!p || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return [];
  const combined = (u.markers.blood ?? 0) + (u.markers.blessing ?? 0) + (u.markers.infection ?? 0) + (u.markers.sin ?? 0);
  if (combined < 3) return [];
  const saint = findNearestSideMatch(state, ruleset, p.side, p, u, 8.0, (f) => unitHasAmassWealth(state, ruleset.catalog, f));
  return saint ? [{
    key: "amass_wealth_blessing", label: `+1 Blessing (Amass Wealth ≤8" [${saint.code}])`,
    detail: `Activated with ${combined} combined markers within 8" of Greed Saint [${saint.code}] (before Totemic).`,
    unitId, markerId: "blessing", delta: 1,
  }] : [];
}

export function evaluateCourtOtherSinsPostTotemicStartTicks(state: MatchState, ruleset: RulesetConstants, unitId: string): CourtOtherSinsStartTick[] {
  const p = findProfile(state, unitId);
  const u = state.units[unitId];
  if (!p || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return [];
  const bearer = findNearestSideMatch(state, ruleset, oppSideOf(p.side), p, u, 1.0, (o) => unitHasSpoilsOfLust(o, ruleset.catalog));
  return bearer ? [{
    key: "spoils_of_lust_blood", label: `+1 Blood (Spoils of Lust ≤1" [${bearer.code}])`,
    detail: `Activated within 1" of enemy [${bearer.code}] carrying Spoils of Lust.`,
    unitId, markerId: "blood", delta: 1,
  }] : [];
}

export function evaluateJawedBascinetRegenerateAmount(state: MatchState, ruleset: RulesetConstants, unitId: string): number {
  const p = findProfile(state, unitId);
  const u = state.units[unitId];
  if (!p || !isUnitAliveOnBoard(u, ruleset.statusFlags) || !unitHasJawedBascinet(p, ruleset.catalog)) return 0;
  return findNearestSideMatch(state, ruleset, oppSideOf(p.side), p, u, 1.0, () => true) ? 3 : 0;
}

export function evaluateCourtStartOfTurnTicks(state: MatchState, ruleset: RulesetConstants): CourtStartOfTurnTick[] {
  const out: CourtStartOfTurnTick[] = [];
  for (const side of ["south", "north"] as const) {
    const live = state.rosters[side].profiles.filter((p) => isUnitAliveOnBoard(state.units[p.id], ruleset.statusFlags));
    const envyKnights = live.filter((p) => unitIsEnvyHellKnight(state, ruleset.catalog, p));
    if (envyKnights.length > 0) {
      let best = envyKnights[0];
      let bestSin = state.units[best.id]?.markers.sin ?? 0;
      for (let i = 1; i < envyKnights.length; i++) {
        const s = state.units[envyKnights[i].id]?.markers.sin ?? 0;
        if (s < bestSin) { best = envyKnights[i]; bestSin = s; }
      }
      out.push({
        key: `court_sot_envy_${side}_t${state.turn}`, side, unitId: best.id, markerId: "sin", delta: 1,
        label: `+1 Sin (Envy Hell Knight [${best.code}])`,
        detail: `Turn ${state.turn} start: fewest-Sin Envy Hell Knight [${best.code}] gains +1 Sin.`,
      });
    }
    const isGlut = detectFactionDeadlySin(state.rosters[side].faction) === "gluttony" ||
      live.some((p) => resolveUnitEffectiveFactionId(state, ruleset.catalog, p) === COURT_SIN_FACTION_IDS.gluttony);
    if (state.turn === 1 && isGlut && live.length > 0) {
      const tawdry = live.find((p) => unitHasTawdryFinery(p, ruleset.catalog));
      let chosen = tawdry ?? live[0];
      if (!tawdry) {
        let bestD = -1;
        for (const p of live) {
          const d = computeUnitDucatValuation(state, ruleset, p).totalDucats;
          if (d > bestD) { bestD = d; chosen = p; }
        }
      }
      out.push({
        key: `court_sot_gluttony_${side}_t1`, side, unitId: chosen.id, markerId: "sin", delta: 2,
        label: `+2 Sin (Conspicuous Consumption [${chosen.code}])`,
        detail: tawdry
          ? `Turn 1 Conspicuous Consumption: Tawdry Finery bearer [${chosen.code}] gains +2 Sin.`
          : `Turn 1 Conspicuous Consumption: highest Ducat model [${chosen.code}] gains +2 Sin.`,
      });
    }
  }
  return out;
}

/* --- Success Roll, Attack, Dash, Retreat & Injury Modifiers --- */
export function isOutnumberedByOpposingLustfulYokeFiends(
  state: MatchState, ruleset: RulesetConstants, actorProfile: UnitProfile, actorState: UnitState
): boolean {
  let oppYokes = 0;
  let hasLustful = false;
  for (const opp of state.rosters[oppSideOf(actorProfile.side)].profiles) {
    const os = state.units[opp.id];
    if (!isUnitAliveOnBoard(os, ruleset.statusFlags) || !isWithinBaseEdgeInches(actorProfile, actorState, opp, os, 1.0)) continue;
    if (resolveBaseArchetypeModelId(ruleset.catalog, opp) === "md_yokefiend") {
      oppYokes += 1;
      if (unitHasLustful(state, ruleset.catalog, opp)) hasLustful = true;
    }
  }
  if (!hasLustful || oppYokes <= 0) return false;
  let otherAllies = 0;
  for (const fr of state.rosters[actorProfile.side].profiles) {
    if (fr.id === actorProfile.id) continue;
    const fs = state.units[fr.id];
    if (isUnitAliveOnBoard(fs, ruleset.statusFlags) && isWithinBaseEdgeInches(actorProfile, actorState, fr, fs, 1.0)) otherAllies += 1;
  }
  return oppYokes > otherAllies;
}

export const evaluateCourtOtherSinsSuccessRollPenalty = (
  state: MatchState, ruleset: RulesetConstants, actorProfile: UnitProfile, actorState: UnitState
): CourtModifierTerm | null =>
  isOutnumberedByOpposingLustfulYokeFiends(state, ruleset, actorProfile, actorState)
    ? { label: 'Lustful (Yoke Fiends ≤1")', value: -1 } : null;

export function evaluateCourtOtherSinsAttackActionModifiers(input: {
  state: MatchState; ruleset: RulesetConstants; attackerProfile: UnitProfile; attackerState: UnitState;
  targetProfile: UnitProfile | null; targetState: UnitState | null;
  isRangedAttack: boolean; isMeleeAttack: boolean; isTorture: boolean;
}): CourtModifierTerm[] {
  const { state, ruleset, attackerProfile, attackerState, targetProfile, targetState, isRangedAttack, isMeleeAttack, isTorture } = input;
  const terms: CourtModifierTerm[] = [];
  const lustPen = evaluateCourtOtherSinsSuccessRollPenalty(state, ruleset, attackerProfile, attackerState);
  if (lustPen) terms.push(lustPen);
  if (!(isRangedAttack || (isMeleeAttack && !isTorture))) return terms;
  if (unitHasGreedy(state, ruleset.catalog, attackerProfile) &&
      findNearestSideMatch(state, ruleset, attackerProfile.side, attackerProfile, attackerState, 3.0, (f) => f.id !== attackerProfile.id)) {
    terms.push({ label: 'Greedy (Friendly ≤3")', value: -1 });
  }
  if (targetProfile && targetState && targetProfile.side !== attackerProfile.side) {
    const qb = findNearestSideMatch(state, ruleset, attackerProfile.side, attackerProfile, attackerState, 1.0, (f) => unitHasQueensBones(f, ruleset.catalog));
    if (qb && evaluateTargetWeregildStatus(state, ruleset, targetProfile, targetState).atOrAboveThreshold) {
      terms.push({ label: `Queen's Bones (≤1" [${qb.code}])`, value: 1 });
    }
  }
  if (unitIsEnvyHellKnight(state, ruleset.catalog, attackerProfile) && (attackerState.markers.sin ?? 0) >= 3) {
    terms.push({ label: "Envious Fury (3+ Sin)", value: 1 });
  }
  if (isRangedAttack && targetProfile && targetState) {
    const tf = findNearestSideMatch(state, ruleset, targetProfile.side, targetProfile, targetState, 3.0, (f) => unitHasTawdryFinery(f, ruleset.catalog));
    if (tf) terms.push({ label: `Tawdry Finery (≤3" [${tf.code}])`, value: -1 });
  }
  return terms;
}

export function evaluateCourtOtherSinsDashModifiers(state: MatchState, ruleset: RulesetConstants, unitId: string): { diceMod: number; badges: string[] } {
  const p = findProfile(state, unitId);
  const u = state.units[unitId];
  if (!p || !u) return { diceMod: 0, badges: [] };
  let diceMod = 0;
  const badges: string[] = [];
  if (unitHasGluttonyStarvingDash(state, ruleset.catalog, p)) { diceMod += 1; badges.push("🍖 Starving Masses +1D"); }
  if (isOutnumberedByOpposingLustfulYokeFiends(state, ruleset, p, u)) { diceMod -= 1; badges.push('💋 Lustful (Yoke Fiends ≤1") −1D'); }
  return { diceMod, badges };
}

export function findGluttonousRetreatBlocker(state: MatchState, ruleset: RulesetConstants, unitId: string): { unitId: string; code: string; name: string } | null {
  const p = findProfile(state, unitId);
  const u = state.units[unitId];
  if (!p || !isUnitAliveOnBoard(u, ruleset.statusFlags) || !unitHasGluttonous(state, ruleset.catalog, p)) return null;
  const m = findNearestSideMatch(state, ruleset, oppSideOf(p.side), p, u, 1.0, (_o, os) => (os.markers.blood ?? 0) >= 1);
  return m ? { unitId: m.unitId, code: m.code, name: m.name } : null;
}

export function evaluateCourtOtherSinsMeleeInjuryModifiers(input: {
  state: MatchState; ruleset: RulesetConstants; attackerProfile: UnitProfile; targetProfile: UnitProfile;
  targetState: UnitState; isMeleeAttack: boolean; isTorture: boolean; targetIsDown: boolean;
}): { injuryTerms: CourtModifierTerm[]; extraArmourPiercing: number } {
  const { state, ruleset, attackerProfile, targetProfile, targetState, isMeleeAttack, isTorture, targetIsDown } = input;
  const injuryTerms: CourtModifierTerm[] = [];
  let extraArmourPiercing = 0;
  if (!isMeleeAttack || isTorture) return { injuryTerms, extraArmourPiercing };
  if (unitHasGreedy(state, ruleset.catalog, attackerProfile) && targetProfile.side !== attackerProfile.side &&
      evaluateTargetWeregildStatus(state, ruleset, targetProfile, targetState).atOrAboveThreshold) extraArmourPiercing += 1;
  if (unitHasGluttonous(state, ruleset.catalog, attackerProfile)) {
    const smaller = baseDiameterMm(targetProfile) < baseDiameterMm(attackerProfile);
    if (targetIsDown || smaller) injuryTerms.push({ label: smaller ? "Gluttonous (Smaller Base)" : "Gluttonous (Target Down)", value: 1 });
  }
  return { injuryTerms, extraArmourPiercing };
}

/* --- Post-Hit / Sin / Blood Combat Triggers --- */
export const isAvaritianAuditActiveForAttacker = (
  state: MatchState, catalog: RulesetCatalog, attackerProfile: UnitProfile, attackerKws: ReadonlySet<string>, actionMode: string
): boolean =>
  actionMode !== "free_strike" && actionMode !== "torture" &&
  (!state.activeActivation || state.activeActivation.unitId === attackerProfile.id) &&
  attackerKws.has("DEMONIC") && unitHasAvaritianAudit(state, catalog, attackerProfile);

export function evaluatePotestasNegataSinRecipients(input: {
  state: MatchState; ruleset: RulesetConstants; attackerProfile: UnitProfile; attackerState: UnitState;
  targetSide: Side; targetTakenDownOrOoa: boolean;
}): string[] {
  const { state, ruleset, attackerProfile, attackerState, targetSide, targetTakenDownOrOoa } = input;
  if (!targetTakenDownOrOoa || targetSide === attackerProfile.side || !unitHasPotestasNegata(state, ruleset.catalog, attackerProfile)) return [];
  const ids: string[] = [];
  for (const fr of state.rosters[attackerProfile.side].profiles) {
    if (fr.id === attackerProfile.id) continue;
    const fs = state.units[fr.id];
    if (!isUnitAliveOnBoard(fs, ruleset.statusFlags)) continue;
    const fKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, resolveUnitEffectiveFactionId(state, ruleset.catalog, fr), fr);
    if (fKws.has("DEMONIC") && isWithinBaseEdgeInches(attackerProfile, attackerState, fr, fs, 6.0)) ids.push(fr.id);
  }
  return ids;
}

export const evaluateOmniaDevorandaMeleeDownSinGain = (input: {
  state: MatchState; catalog: RulesetCatalog; attackerProfile: UnitProfile; attackerKws: ReadonlySet<string>;
  isMeleeAttack: boolean; isTorture: boolean; targetIsDown: boolean;
}): number =>
  input.isMeleeAttack && !input.isTorture && input.targetIsDown && input.attackerKws.has("DEMONIC") &&
  unitHasOmniaDevoranda(input.state, input.catalog, input.attackerProfile) &&
  !(input.state.activeActivation?.unitId === input.attackerProfile.id &&
    input.state.activeActivation.appliedTriggers.includes("omnia_devoranda_melee_down")) ? 1 : 0;

export const evaluateOmniaDevorandaDownSinGain = (input: {
  state: MatchState; catalog: RulesetCatalog; attackerProfile: UnitProfile; attackerKws: ReadonlySet<string>;
  targetId: string; wasStandingBefore: boolean; targetTakenDown: boolean;
}): number =>
  input.wasStandingBefore && input.targetTakenDown && input.targetId !== input.attackerProfile.id &&
  input.attackerKws.has("DEMONIC") && unitHasOmniaDevoranda(input.state, input.catalog, input.attackerProfile) ? 1 : 0;

export const evaluateBellyOfTheBeastBloodRetaliation = (input: {
  catalog: RulesetCatalog; attackerId: string; targetProfile: UnitProfile;
  isMeleeAttack: boolean; isTorture: boolean; bloodPlacedOnTarget: number;
}): number =>
  input.isMeleeAttack && !input.isTorture && input.bloodPlacedOnTarget > 0 &&
  input.targetProfile.id !== input.attackerId && unitHasBellyOfTheBeast(input.targetProfile, input.catalog) ? 1 : 0;

export const evaluateEaterOfTheFleshBloodHeal = (input: {
  catalog: RulesetCatalog; attackerProfile: UnitProfile; attackerKws: ReadonlySet<string>;
  targetId: string; targetKws: ReadonlySet<string>; isMeleeAttack: boolean; isTorture: boolean;
  bloodPlacedOnTarget: number; targetTakenOoa: boolean; attackerCurrentBlood: number;
}): number =>
  !input.isMeleeAttack || input.isTorture || input.targetId === input.attackerProfile.id ||
  input.attackerCurrentBlood <= 0 || input.attackerKws.has("GOLEM") ||
  !unitHasEaterOfTheFlesh(input.attackerProfile, input.catalog) ||
  input.targetKws.has("BLACK GRAIL") || input.targetKws.has("DEMONIC")
    ? 0 : Math.min(input.attackerCurrentBlood, input.targetTakenOoa ? 3 : Math.max(0, Math.round(input.bloodPlacedOnTarget)));
