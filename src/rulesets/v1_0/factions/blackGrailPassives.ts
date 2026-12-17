import type {
  BaseShape, MatchState, RulesetCatalog, RulesetConstants,
  Side, StatusFlagDef, UnitProfile, UnitState,
} from "../../../engine/types";
import { resolveCanonicalEquipmentId, resolveCatalogModel } from "../index";
import {
  isUnitUpgradePurchased, PAID_UNIT_UPGRADE_ID_SET,
  resolveEffectiveUnitKeywords, resolveUnitEffectiveFactionId,
} from "../loadoutRules";

/* Milestone 5D: One-way leaf module for Cult of the Black Grail, Dirge & Great Hunger v1.1 passives + allowlists. */

export const BLACK_GRAIL_SCRIPTED_IDS: readonly string[] = [
  "eq_plagueblade", "eq_beelzebubsaxe", "eq_putridshotgun", "eq_corruptionbelcher",
  "eq_infestedrifle", "eq_compoundeyeshelmet", "eq_brokencrown", "eq_urnofthebitterashes",
  "eq_pestilentfang", "eq_butcherbayonet", "eq_gluttonousarsenal",
  "ab_infectedproboscis", "ab_beelzebubstouch", "ab_crushingblows",
  "ab_diseasecarrier", "ab_frighteningspeed", "ab_teethandclaws",
  "ab_infestedcarcasses", "up_infestedcarcasses",
  "ab_maddeningbuzzing", "up_maddeningbuzzing", "ab_maddeningbuzz", "up_maddeningbuzz",
  "ab_overwhelminghorde", "ab_gluttonoushorde", "ab_corpulent",
  "ab_parasitehost", "ab_parasitictick", "ab_morewormthanman",
  "ab_pestilent", "ab_frenziedfollowers",
  "ab_gnashingandtearing", "ab_gnashingandwailing", "ab_plagueriddenflesh",
  "rl_terrifying", "ab_terrifying",
  "up_strain_rottencutters", "up_strain_tapewormthrong", "up_strain_hellflyhost",
  "up_strain_leechgrip", "up_strain_lockjawbite", "up_strain_papillalhide",
  "up_plagueknightrankplaguealmoner", "up_plagueknightrankofferocity",
];

export const BLACK_GRAIL_BAKED_IDS: readonly string[] = [
  "up_unendingstarvation", "up_strain_unendingstarvation",
  "up_plagueknightrankcompanionofthefly", "ab_plagueknightranks",
];

export const BLACK_GRAIL_CAMPAIGN_IDS: readonly string[] = [
  "up_plagueknightrankrottencross", "up_plagueknightrankbutcherking",
  "ab_curseoncreation", "rl_dishonoured", "rl_thebereaved", "rl_theexecutor",
  "rl_thefallen", "rl_hegemonslastblessing", "rl_thelost", "rl_butcherknights",
  "rl_cradleoffilth", "rl_excruciatinghunger", "rl_thegreatmaw", "rl_spawnofgluttony",
];

export interface BlackGrailModifierTerm { label: string; value: number; }
export interface BlackGrailStartTick {
  key: string; label: string; detail: string; unitId: string; markerId: "infection"; delta: number;
}
export interface BlackGrailInnateMeleeProfile { id: string; name: string; keywords: string[]; rulesText: string; }
export interface TargetInjuryMarkerPool {
  blood: number; infection: number; totalForBloodbath: number;
  bloodbathAvailable: boolean; maxExtraDice: number; effectiveEngineBloodPool: number;
}
export interface MarkerSpendSplit { bloodSpent: number; infectionSpent: number; }

const MM_PER_INCH = 25.4;
const normId = (raw: string): string => raw.trim().toLowerCase();
const normName = (raw: string): string =>
  raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "").replace(/[^a-z0-9]+/g, " ").trim();
const oppSideOf = (s: Side): Side => (s === "south" ? "north" : "south");
const findProfile = (st: MatchState, id: string): UnitProfile | undefined =>
  st.rosters.south.profiles.find((p) => p.id === id) ?? st.rosters.north.profiles.find((p) => p.id === id);

function dirRadiusIn(base: BaseShape, rotDeg: number, dx: number, dy: number): number {
  if (base.kind === "round") return (base.mm * 0.5) / MM_PER_INCH;
  const rx = (base.widthMm * 0.5) / MM_PER_INCH, ry = (base.lengthMm * 0.5) / MM_PER_INCH;
  if (Math.hypot(dx, dy) < 1e-9) return Math.min(rx, ry);
  const th = Math.atan2(dy, dx) - (rotDeg * Math.PI) / 180, d = Math.hypot(ry * Math.cos(th), rx * Math.sin(th));
  return d > 1e-9 ? (rx * ry) / d : Math.min(rx, ry);
}
function measureBaseEdgeInches(pA: UnitProfile, sA: UnitState, pB: UnitProfile, sB: UnitState): number {
  if (pA.id === pB.id) return 0;
  const dx = sB.x - sA.x, dy = sB.y - sA.y, dz = sB.z - sA.z;
  const g2 = Math.max(0, Math.hypot(dx, dy) - dirRadiusIn(pA.base, sA.rot, dx, dy) - dirRadiusIn(pB.base, sB.rot, -dx, -dy));
  return Math.abs(dz) < 1e-6 ? g2 : Math.hypot(g2, dz);
}
function isAlive(u: UnitState | undefined, flags: readonly StatusFlagDef[]): u is UnitState {
  if (!u || u.flags.includes("ooa")) return false;
  return !flags.some((f) => f.nonBlocking && u.flags.includes(f.id));
}

function collectTokens(profile: UnitProfile, catalog?: RulesetCatalog): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>(), names = new Set<string>();
  const push = (id?: string, name?: string) => {
    if (id) { const l = normId(id); if (l) { ids.add(l); names.add(normName(l)); } }
    if (name) { const n = normName(name); if (n) names.add(n); }
  };
  const cm = profile.modelId && catalog ? resolveCatalogModel(catalog, profile.modelId) : undefined;
  if (cm && catalog) {
    for (const aid of cm.abilityIds ?? []) if (!PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase()) || isUnitUpgradePurchased(profile, aid, catalog)) push(aid, catalog.abilities[aid]?.name);
    for (const eid of cm.innateEquipment ?? []) { const canon = resolveCanonicalEquipmentId(catalog, eid) ?? eid; push(eid, catalog.equipment[canon]?.name); push(canon); }
  }
  for (const ab of profile.abilities ?? []) push(ab, ab);
  for (const eq of profile.equipment ?? []) { const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq) ?? eq : eq; push(eq, eq); if (canon !== eq) push(canon); }
  for (const pid of profile.purchasedUpgrades ?? []) push(pid, pid);
  const l = profile.loadout;
  if (l) {
    for (const eq of l.equipment ?? []) {
      const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id : eq.id;
      push(eq.id, eq.name); if (canon !== eq.id) push(canon);
      for (const aid of eq.abilityIds ?? []) push(aid, catalog?.abilities[aid]?.name);
    }
    for (const ab of l.abilities ?? []) push(ab.id, ab.name);
    for (const up of l.upgrades ?? []) push(up.id, up.name);
  }
  return { ids, names };
}

function hasTok(p: UnitProfile, c: RulesetCatalog | undefined, ids: readonly string[], names: readonly string[]): boolean {
  const bag = collectTokens(p, c);
  return ids.some((id) => bag.ids.has(id)) || names.some((nm) => bag.names.has(nm));
}

/* --- Predicates --- */
export const unitHasDiseaseCarrier = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_diseasecarrier"], ["disease carrier"]);
export const unitHasBrokenCrown = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["eq_brokencrown"], ["broken crown"]);
export const unitHasUrnOfBitterAshes = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["eq_urnofthebitterashes"], ["urn of the bitter ashes", "urn of bitter ashes"]);
export const unitHasCompoundEyesHelmet = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["eq_compoundeyeshelmet"], ["compound eyes helmet"]);
export const unitHasFrighteningSpeed = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_frighteningspeed"], ["frightening speed"]);
export const unitHasFrenziedFollowers = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_frenziedfollowers"], ["frenzied followers"]);
export const unitHasOverwhelmingHorde = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_overwhelminghorde"], ["overwhelming horde"]);
export const unitHasGluttonousHorde = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_gluttonoushorde"], ["gluttonous horde"]);
export const unitHasCorpulent = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_corpulent"], ["corpulent"]);
export const unitHasParasiteHost = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_parasitehost", "ab_parasitictick"], ["parasite host"]);
export const unitHasMoreWormThanMan = (p: UnitProfile, c?: RulesetCatalog) =>
  normId(p.modelId ?? "") === "md_corpseguard_husk" || hasTok(p, c, ["ab_morewormthanman"], ["more worm than man"]);
export const unitHasInfectedProboscis = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_infectedproboscis"], ["infected proboscis"]);
export const unitHasBeelzebubsTouch = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_beelzebubstouch"], ["beelzebub s touch", "beelzebubs touch"]);
export const unitHasCrushingBlows = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_crushingblows"], ["crushing blows"]);
export const unitHasPestilent = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_pestilent"], ["pestilent"]);
export const unitHasGnashingAndTearing = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["ab_gnashingandtearing", "ab_gnashingandwailing"], ["gnashing and tearing"]);
export const unitHasTeethAndClaws = (p: UnitProfile, c?: RulesetCatalog) =>
  normId(p.modelId ?? "").startsWith("md_houndsoftheblackgrail") || hasTok(p, c, ["ab_teethandclaws"], ["teeth and claws", "teeth claws"]);
export const unitHasButcherBayonet = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["eq_butcherbayonet"], ["butcher bayonet"]);
export const unitHasPlagueAlmoner = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_plagueknightrankplaguealmoner"], ["plague almoner"]);
export const unitHasKnightOfTwinCleavers = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_plagueknightrankofferocity"], ["knight of twin cleavers"]);
export const unitHasRottenCutters = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_strain_rottencutters"], ["rotten cutters"]);
export const unitHasTapewormThrong = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_strain_tapewormthrong"], ["tapeworm throng"]);
export const unitHasHellflyHost = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_strain_hellflyhost"], ["hellfly host"]);
export const unitHasLeechGrip = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_strain_leechgrip"], ["leech grip"]);
export const unitHasLockjawBite = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_strain_lockjawbite"], ["lockjaw bite"]);
export const unitHasPapillalHide = (p: UnitProfile, c?: RulesetCatalog) => hasTok(p, c, ["up_strain_papillalhide"], ["papillal hide"]);
export const unitHasInfestedCarcasses = (p: UnitProfile, c?: RulesetCatalog) =>
  Boolean(c && isUnitUpgradePurchased(p, "ab_infestedcarcasses", c)) ||
  hasTok(p, c, ["ab_infestedcarcasses", "up_infestedcarcasses"], ["infested carcasses"]);
export const unitHasMaddeningBuzzing = (p: UnitProfile, c?: RulesetCatalog) =>
  Boolean(c && isUnitUpgradePurchased(p, "ab_maddeningbuzzing", c)) ||
  hasTok(p, c, ["ab_maddeningbuzzing", "up_maddeningbuzzing", "ab_maddeningbuzz", "up_maddeningbuzz"], ["maddening buzzing", "maddening buzz"]);

/* --- Unarmed / Innate Melee Profiles & Extra Melee Keywords --- */
export function resolveBlackGrailInnateMeleeProfile(
  p: UnitProfile, c: RulesetCatalog | undefined, chargedThisActivation: boolean
): BlackGrailInnateMeleeProfile | null {
  if (unitHasInfectedProboscis(p, c)) return { id: "ab_infectedproboscis", name: "Infected Proboscis", keywords: ["INFECTION MARKERS"], rulesText: "Unarmed Melee with INFECTION MARKERS; removes 1 Blood from Herald on placing Infection." };
  if (unitHasPestilent(p, c)) return { id: "ab_pestilent", name: "Pestilent Claws", keywords: ["INFECTION MARKERS", "CRITICAL"], rulesText: "Unarmed Melee with INFECTION MARKERS and CRITICAL (+1 extra Infection)." };
  if (unitHasGnashingAndTearing(p, c)) {
    const cl = chargedThisActivation ? "CLEAVE 3" : "CLEAVE 2";
    return { id: "ab_gnashingandtearing", name: "Gnashing and Tearing", keywords: ["+1 INJURY DICE", "INFECTION MARKERS", cl], rulesText: `Unarmed Melee with +1 INJURY DICE, INFECTION MARKERS, and ${cl}.` };
  }
  if (unitHasGluttonousHorde(p, c)) return { id: "ab_gluttonoushorde", name: "Gluttonous Horde", keywords: ["CRITICAL"], rulesText: "Unarmed Melee with CRITICAL (+1D per other friendly model within 3\")." };
  if (unitHasOverwhelmingHorde(p, c)) return { id: "ab_overwhelminghorde", name: "Overwhelming Horde", keywords: [], rulesText: "Unarmed Melee (+1D per other friendly model within 3\")." };
  if (unitHasTeethAndClaws(p, c)) return { id: "ab_teethandclaws", name: "Teeth & Claws", keywords: [], rulesText: "Penalty-free unarmed Melee Attack." };
  return null;
}

export function collectBlackGrailExtraMeleeKeywords(p: UnitProfile, c: RulesetCatalog | undefined, itemId: string): string[] {
  const kws: string[] = [];
  if (unitHasInfestedCarcasses(p, c) || normId(itemId) === "eq_gluttonousarsenal") kws.push("INFECTION MARKERS");
  if (unitHasMoreWormThanMan(p, c)) kws.push("CRITICAL");
  if (unitHasRottenCutters(p, c)) kws.push("CLEAVE 2");
  if (unitHasKnightOfTwinCleavers(p, c)) kws.push("SHRAPNEL");
  return kws;
}

export const attackInflictsInfectionMarkers = (srcId: string, hasInfKw: boolean, isCrit: boolean): boolean =>
  hasInfKw || (normId(srcId) === "eq_infestedrifle" && isCrit);
export const isPestilentFangMeleeAttack = (srcId: string, isMelee: boolean): boolean =>
  isMelee && normId(srcId) === "eq_pestilentfang";

/* --- Activation-Start Ticks & Retreat Triggers --- */
export function evaluateBlackGrailActivationStartTicks(state: MatchState, ruleset: RulesetConstants, unitId: string): BlackGrailStartTick[] {
  const profile = findProfile(state, unitId), u = state.units[unitId];
  if (!profile || !isAlive(u, ruleset.statusFlags)) return [];
  const oppSide = oppSideOf(profile.side), out: BlackGrailStartTick[] = [];
  const hound = findNearestMatch(state, ruleset, oppSide, profile, u, 1.0, (o) => unitHasDiseaseCarrier(o, ruleset.catalog));
  if (hound) out.push({ key: "disease_carrier", unitId, markerId: "infection", delta: 1, label: `+1 Infection (Disease Carrier ≤1" [${hound.code}])`, detail: `Activated within 1" of enemy Grail Hound [${hound.code}] ${hound.name}.` });
  if (unitHasBrokenCrown(profile, ruleset.catalog)) {
    for (const opp of state.rosters[oppSide].profiles) {
      const os = state.units[opp.id];
      if (!isAlive(os, ruleset.statusFlags) || measureBaseEdgeInches(profile, u, opp, os) > 1.0 + 1e-6) continue;
      out.push({ key: `broken_crown_${opp.id}`, unitId: opp.id, markerId: "infection", delta: 1, label: `+1 Infection → [${opp.code}] (Broken Crown ≤1")`, detail: `Locus of Despair placed 1 Infection Marker on enemy [${opp.code}] ${opp.name} within 1".` });
    }
  }
  return out;
}

export function evaluateBlackGrailRetreatMarkers(
  state: MatchState, ruleset: RulesetConstants, retreatingUnitId: string
): { bloodDelta: number; infectionDelta: number; notes: string[] } {
  const profile = findProfile(state, retreatingUnitId), u = state.units[retreatingUnitId];
  if (!profile || !isAlive(u, ruleset.statusFlags)) return { bloodDelta: 0, infectionDelta: 0, notes: [] };
  let bloodDelta = 0, infectionDelta = 0;
  const notes: string[] = [];
  for (const opp of state.rosters[oppSideOf(profile.side)].profiles) {
    const os = state.units[opp.id];
    if (!isAlive(os, ruleset.statusFlags) || measureBaseEdgeInches(profile, u, opp, os) > 1.0 + 1e-6) continue;
    if (unitHasLeechGrip(opp, ruleset.catalog)) { bloodDelta += 1; notes.push(`Leech Grip ([${opp.code}]): +1 Blood`); }
    if (unitHasLockjawBite(opp, ruleset.catalog)) { infectionDelta += 1; notes.push(`Lockjaw Bite ([${opp.code}]): +1 Infection`); }
  }
  return { bloodDelta, infectionDelta, notes };
}

/* --- Radial Auras, Baked-Stat Guard & Combat/Dash Modifiers --- */
function findNearestMatch(
  state: MatchState, ruleset: RulesetConstants, side: Side, refProfile: UnitProfile, refState: UnitState,
  radius: number, pred: (p: UnitProfile, u: UnitState) => boolean
): { unitId: string; code: string; name: string; gapInches: number } | null {
  let best: { unitId: string; code: string; name: string; gapInches: number } | null = null;
  for (const cand of state.rosters[side].profiles) {
    const cs = state.units[cand.id];
    if (!isAlive(cs, ruleset.statusFlags) || !pred(cand, cs)) continue;
    const gap = measureBaseEdgeInches(refProfile, refState, cand, cs);
    if (gap <= radius + 1e-6 && (!best || gap < best.gapInches)) best = { unitId: cand.id, code: cand.code, name: cand.name, gapInches: gap };
  }
  return best;
}

export function findOpposingMaddeningBuzzingBearer(state: MatchState, ruleset: RulesetConstants, unitId: string) {
  const p = findProfile(state, unitId), u = state.units[unitId];
  return p && isAlive(u, ruleset.statusFlags) ? findNearestMatch(state, ruleset, oppSideOf(p.side), p, u, 8.0, (o) => unitHasMaddeningBuzzing(o, ruleset.catalog)) : null;
}

export function findFriendlyButcherBayonetBearer(state: MatchState, ruleset: RulesetConstants, unitId: string) {
  const p = findProfile(state, unitId), u = state.units[unitId];
  return p && isAlive(u, ruleset.statusFlags) ? findNearestMatch(state, ruleset, p.side, p, u, 3.0, (f) => unitHasButcherBayonet(f, ruleset.catalog)) : null;
}

export function evaluateBlackGrailDashModifiers(state: MatchState, ruleset: RulesetConstants, unitId: string): { diceMod: number; badges: string[] } {
  const p = findProfile(state, unitId), u = state.units[unitId];
  if (!p || !isAlive(u, ruleset.statusFlags)) return { diceMod: 0, badges: [] };
  let diceMod = 0;
  const badges: string[] = [];
  if (unitHasFrighteningSpeed(p, ruleset.catalog)) { diceMod += 1; badges.push("🐕 Frightening Speed +1D"); }
  const hag = findNearestMatch(state, ruleset, p.side, p, u, 8.0, (f) => unitHasFrenziedFollowers(f, ruleset.catalog));
  if (hag) { diceMod += 1; badges.push(`🪰 Frenzied Followers (≤8" [${hag.code}]) +1D`); }
  return { diceMod, badges };
}

export function isCompoundEyesRangedStatBaked(profile: UnitProfile, catalog: RulesetCatalog, currentRangedStat: number | null): boolean {
  if (currentRangedStat === null || !unitHasCompoundEyesHelmet(profile, catalog)) return false;
  const cm = resolveCatalogModel(catalog, profile.modelId);
  let injPen = 0, advBonus = 0;
  for (const inj of profile.loadout?.injuries ?? []) {
    const l = normId(inj.id);
    if (l === "in_lostaneye" || l === "in_lostan" || /^lost an eye\b/i.test(inj.name)) {
      const m = inj.name.match(/\((?:x|×)(\d+)\)/i);
      injPen += m ? Math.max(1, Number.parseInt(m[1], 10)) : 1;
    }
  }
  for (const adv of profile.loadout?.advancements ?? []) {
    const l = normId(adv.id);
    if (l === "sk_rangedproficiency" || l === "sk_marksman" || /^ranged proficiency\b/i.test(adv.name)) {
      const m = adv.name.match(/\((?:x|×)(\d+)\)/i);
      advBonus += m ? Math.max(1, Number.parseInt(m[1], 10)) : 1;
    }
  }
  const hasCompanionFly = hasTok(profile, catalog, ["up_plagueknightrankcompanionofthefly"], ["knight companion of the fly"]);
  const meleeCat = cm?.meleeDice ?? 0;
  const companionOnRanged = hasCompanionFly && (profile.stats?.meleeDice ?? profile.meleeDice ?? meleeCat) <= meleeCat ? 1 : 0;
  return currentRangedStat > (cm?.rangedDice ?? 0) - injPen + advBonus + companionOnRanged;
}

export function evaluateBlackGrailAttackActionModifiers(input: {
  state: MatchState; ruleset: RulesetConstants;
  attackerProfile: UnitProfile; attackerState: UnitState;
  targetProfile: UnitProfile | null; targetState: UnitState | null;
  isRangedAttack: boolean; isMeleeAttack: boolean; isTorture: boolean;
  isLongRange: boolean; attackerBaseRangedStat?: number | null;
}): { terms: BlackGrailModifierTerm[]; stripBakedCompoundEyesFromBaseStat: boolean } {
  const { state, ruleset, attackerProfile, attackerState, targetProfile, targetState, isRangedAttack, isMeleeAttack, isTorture, isLongRange } = input;
  const terms: BlackGrailModifierTerm[] = [];
  let stripBakedCompoundEyesFromBaseStat = false;
  if (isRangedAttack && unitHasCompoundEyesHelmet(attackerProfile, ruleset.catalog)) {
    stripBakedCompoundEyesFromBaseStat = isCompoundEyesRangedStatBaked(attackerProfile, ruleset.catalog, input.attackerBaseRangedStat ?? null);
    terms.push({ label: "Compound Eyes Helmet", value: 1 });
  }
  if (isRangedAttack && targetProfile && targetState) {
    const urnBearer =
      findNearestMatch(state, ruleset, "south", targetProfile, targetState, 3.0, (m) => unitHasUrnOfBitterAshes(m, ruleset.catalog)) ??
      findNearestMatch(state, ruleset, "north", targetProfile, targetState, 3.0, (m) => unitHasUrnOfBitterAshes(m, ruleset.catalog));
    if (urnBearer) terms.push({ label: `Urn of Bitter Ashes (≤3" [${urnBearer.code}])`, value: -1 });
    if (!isLongRange && unitHasTapewormThrong(targetProfile, ruleset.catalog)) {
      const atkKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, resolveUnitEffectiveFactionId(state, ruleset.catalog, attackerProfile), attackerProfile);
      if (!atkKws.has("NEGATE FEAR")) terms.push({ label: "Tapeworm Throng (Short Range)", value: -1 });
    }
  }
  if (isMeleeAttack && !isTorture && (unitHasOverwhelmingHorde(attackerProfile, ruleset.catalog) || unitHasGluttonousHorde(attackerProfile, ruleset.catalog))) {
    let allies = 0;
    for (const f of state.rosters[attackerProfile.side].profiles) {
      if (f.id === attackerProfile.id) continue;
      const fs = state.units[f.id];
      if (isAlive(fs, ruleset.statusFlags) && measureBaseEdgeInches(attackerProfile, attackerState, f, fs) <= 3.0 + 1e-6) allies += 1;
    }
    if (allies > 0) {
      const nm = unitHasGluttonousHorde(attackerProfile, ruleset.catalog) ? "Gluttonous Horde" : "Overwhelming Horde";
      terms.push({ label: `${nm} (${allies} ${allies === 1 ? "ally" : "allies"} ≤3")`, value: allies });
    }
  }
  return { terms, stripBakedCompoundEyesFromBaseStat };
}

export const evaluateBlackGrailInjuryModifiers = (targetProfile: UnitProfile, catalog?: RulesetCatalog): BlackGrailModifierTerm[] =>
  unitHasCorpulent(targetProfile, catalog) ? [{ label: "Corpulent", value: -2 }] : [];
export const getBlackGrailBloodbathDiscount = (attackerProfile: UnitProfile, catalog?: RulesetCatalog): number =>
  unitHasPlagueAlmoner(attackerProfile, catalog) ? 1 : 0;

/* --- Blood + Infection Combined Spending & More Worm Than Man Enforcement --- */
export function getOpponentSpendableSuccessRollMax(profile: UnitProfile, uState: UnitState, catalog?: RulesetCatalog): number {
  const blood = Math.max(0, Math.round(uState.markers.blood ?? 0));
  const inf = Math.max(0, Math.round(uState.markers.infection ?? 0));
  return unitHasMoreWormThanMan(profile, catalog) ? blood : blood + inf;
}

export function splitOpponentSuccessRollSpend(
  profile: UnitProfile, uState: UnitState, catalog: RulesetCatalog | undefined, spent: number
): MarkerSpendSplit {
  const req = Math.max(0, Math.round(spent)), blood = Math.max(0, Math.round(uState.markers.blood ?? 0));
  const inf = unitHasMoreWormThanMan(profile, catalog) ? 0 : Math.max(0, Math.round(uState.markers.infection ?? 0));
  const bloodSpent = Math.min(blood, req);
  return { bloodSpent, infectionSpent: Math.min(inf, Math.max(0, req - bloodSpent)) };
}

export function getTargetInjuryMarkerPool(
  profile: UnitProfile, uState: UnitState, catalog: RulesetCatalog | undefined, bbCost: number, useBloodbath: boolean
): TargetInjuryMarkerPool {
  const blood = Math.max(0, Math.round(uState.markers.blood ?? 0));
  const infection = Math.max(0, Math.round(uState.markers.infection ?? 0));
  const totalForBloodbath = blood + infection, bloodbathAvailable = totalForBloodbath >= bbCost;
  const moreWorm = unitHasMoreWormThanMan(profile, catalog);
  if (useBloodbath && bloodbathAvailable) {
    if (moreWorm) {
      const remBlood = Math.max(0, blood - Math.max(0, bbCost - Math.min(infection, bbCost)));
      return { blood, infection, totalForBloodbath, bloodbathAvailable, maxExtraDice: remBlood, effectiveEngineBloodPool: bbCost + remBlood };
    }
    return { blood, infection, totalForBloodbath, bloodbathAvailable, maxExtraDice: Math.max(0, totalForBloodbath - bbCost), effectiveEngineBloodPool: totalForBloodbath };
  }
  const pool = moreWorm ? blood : totalForBloodbath;
  return { blood, infection, totalForBloodbath, bloodbathAvailable, maxExtraDice: pool, effectiveEngineBloodPool: pool };
}

export function splitTargetInjuryMarkerSpend(
  profile: UnitProfile, uState: UnitState, catalog: RulesetCatalog | undefined,
  totalSpent: number, usedBloodbath: boolean, bbCost: number
): MarkerSpendSplit {
  const req = Math.max(0, Math.round(totalSpent)), blood = Math.max(0, Math.round(uState.markers.blood ?? 0)), inf = Math.max(0, Math.round(uState.markers.infection ?? 0));
  if (req <= 0) return { bloodSpent: 0, infectionSpent: 0 };
  if (unitHasMoreWormThanMan(profile, catalog)) {
    if (usedBloodbath) {
      const infForBb = Math.min(inf, bbCost, req);
      return { bloodSpent: Math.min(blood, Math.max(0, req - infForBb)), infectionSpent: infForBb };
    }
    return { bloodSpent: Math.min(blood, req), infectionSpent: 0 };
  }
  const bloodSpent = Math.min(blood, req);
  return { bloodSpent, infectionSpent: Math.min(inf, Math.max(0, req - bloodSpent)) };
}

/* --- Post-Injury Melee Hooks --- */
export function evaluateBlackGrailPostInjuryHooks(input: {
  catalog?: RulesetCatalog; attackerProfile: UnitProfile; attackerCurrentBlood: number; attackerCurrentInfection: number;
  isMeleeAttack: boolean; isTorture: boolean; actionSourceId: string; bloodPlaced: number; infectionPlaced: number;
}): { extraTargetInfection: number; attackerBloodHeal: number; attackerInfectionHeal: number; notes: string[] } {
  const { catalog, attackerProfile, isMeleeAttack, isTorture, actionSourceId, bloodPlaced, infectionPlaced } = input;
  if (!isMeleeAttack || isTorture) return { extraTargetInfection: 0, attackerBloodHeal: 0, attackerInfectionHeal: 0, notes: [] };
  let extraTargetInfection = 0, attackerBloodHeal = 0, attackerInfectionHeal = 0;
  const notes: string[] = [];
  if ((bloodPlaced > 0 || infectionPlaced > 0) && unitHasBeelzebubsTouch(attackerProfile, catalog)) { extraTargetInfection += 1; notes.push("Beelzebub's Touch: +1 extra Infection Marker"); }
  if (infectionPlaced > 0 && unitHasPestilent(attackerProfile, catalog)) { extraTargetInfection += 1; notes.push("Pestilent: +1 extra Infection Marker"); }
  if (bloodPlaced > 0 && isPestilentFangMeleeAttack(actionSourceId, isMeleeAttack)) { extraTargetInfection += 1; notes.push("Pestilent Fang (Gnashing Blow): +1 Infection Marker"); }
  const totalInfPlaced = infectionPlaced + extraTargetInfection;
  let remBlood = Math.max(0, Math.round(input.attackerCurrentBlood)), remInf = Math.max(0, Math.round(input.attackerCurrentInfection));
  if (totalInfPlaced > 0 && remBlood > 0 && unitHasInfectedProboscis(attackerProfile, catalog)) { attackerBloodHeal += 1; remBlood -= 1; notes.push("Infected Proboscis: −1 Blood on Herald"); }
  if ((bloodPlaced > 0 || totalInfPlaced > 0) && unitHasParasiteHost(attackerProfile, catalog)) {
    if (remInf > 0) { attackerInfectionHeal += 1; remInf -= 1; notes.push("Parasite Host: −1 Infection on Corpse Guard"); }
    else if (remBlood > 0) { attackerBloodHeal += 1; remBlood -= 1; notes.push("Parasite Host: −1 Blood on Corpse Guard"); }
  }
  return { extraTargetInfection, attackerBloodHeal, attackerInfectionHeal, notes };
}
