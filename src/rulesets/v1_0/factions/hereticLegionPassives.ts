import type {
  BaseShape,
  MatchState,
  Point2D,
  RulesetCatalog,
  RulesetConstants,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  factionInheritsFrom,
  resolveCanonicalEquipmentId,
  resolveCatalogFaction,
  resolveCatalogModel,
} from "../index";
import {
  isUnitUpgradePurchased,
  PAID_UNIT_UPGRADE_ID_SET,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  isUnitAliveOnBoard,
  measureBaseEdgeDistanceInches,
} from "../passiveModifiers";

/* ============================================================================
 * Heretic Legions & Heretic Naval Raiders Unified Leaf Module (Milestone 5H)
 *
 * Covers:
 * - Base Heretic Legions (v1.1)
 * - Trench Ghosts (v1.1)
 * - Knights of Avarice (v1.1)
 * - Heretic Naval Raiders (v1.1)
 * - The Drowned Choir (v1.1)
 * - The Leviathan Shoal (v1.1)
 * - Heretic Campaign Glory Items (Armour of Cobar, The Mark of Cain,
 *   Demonic Aura Grenade)
 *
 * Strict one-way leaf module: imports ONLY engine/types, ../index,
 * ../loadoutRules, and ../passiveModifiers.
 * ========================================================================== */

export const HERETIC_FACTION_IDS = {
  base: "fc_hereticlegion",
  trenchGhosts: "fc_hereticlegion_fv_trenchghosts",
  knightsOfAvarice: "fc_hereticlegion_fv_knightsofavarice",
  navalRaiders: "fc_hereticlegion_fv_hereticnavalraiders",
  drownedChoir: "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
  leviathanShoal: "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
} as const;

/* ============================================================================
 * Co-Located 3-Set Allowlists (Aggregated by trenchCompanion.ts)
 *
 * Strict All-or-Nothing Honesty:
 * Excluded from all 3 sets (stay honestly badged `⚠ v0.1`):
 * - Infernal Bomb / Gas Bombs (`eq_infernalbomb`, `eq_gasbombs` — D3" knockback v0.2)
 * - Infernal Mine (`ab_infernalmine`, `up_infernalmine` — mine marker/interrupt v0.2)
 * - Tormentor Chain (`eq_tormentorchain` — pull interaction v0.2)
 * - Sarcophagus Mine (`eq_sarcophagusmine` — Trigger interrupt detonation v0.2)
 * - Golden Calf Altar (`eq_goldencalfaltar` — Place Altar terrain spawning v0.2)
 * ========================================================================== */

export const HERETIC_SCRIPTED_IDS: readonly string[] = [
  // Base Heretic Legions & Naval Raiders Unit Abilities & Actions
  "ab_puppetmasteraction",
  "ab_puppetmaster",
  "ab_darkblessing",
  "ab_lawofhell",
  "ab_levitate",
  "ab_abioticlife",
  "ab_lopingdash",
  "ab_stealthgenerator",
  "ab_mistshrouded",
  "ab_unholyhymns",
  "ab_hideaction",
  "ab_hide",
  "ab_fadeaction",
  "ab_fade",
  "ab_abyssalarmour",
  "up_abyssalarmour",
  "ab_leviathanbell",
  "up_leviathanbell",
  // Base & Naval Raiders Scripted Gear + Heretic Glory Items
  "eq_unholytrinket",
  "eq_hellboundsoulcontract",
  "eq_blasphemousstaff",
  "eq_boardingaxe",
  "eq_sharktoothtalisman",
  "eq_armourofcobar",
  "eq_themarkofcain",
  "eq_demonicauragrenade",
  "eq_tartarusclaws",
  "eq_tarnishedarmour",
  // Trench Ghosts
  "ab_undeadhorror",
  "rl_undeadhorror",
  "ab_semicorporeal",
  "rl_semicorporeal",
  "ab_slowandcreeping",
  "rl_slowandcreeping",
  "ab_barbedwirebanshee",
  "rl_barbedwirebanshee",
  "eq_tankpalanquin",
  "up_tankpalanquin",
  "ab_bulkytank",
  // Knights of Avarice & Bank of Mammon Patron
  "sk_plutocracy",
  "ab_plutocracy",
  "ab_priceofgreedaction",
  "ab_priceofgreed",
  "rl_priceofgreed",
  "eq_coinhammer",
  "eq_standardofmammon",
  // Heretic Naval Raiders, The Drowned Choir & The Leviathan Shoal
  "rl_fastaslightning",
  "ab_fastaslightning",
  "ab_leviathalchorus",
  "up_leviathalchorus",
  "ab_dreadharmony",
  "rl_dreadharmony",
  "ab_mountingmadness",
  "rl_mountingmadness",
  "ab_awretchedchorus",
  "rl_awretchedchorus",
  "ab_feedingfrenzy",
  "rl_feedingfrenzy",
  "ab_chosensons",
  "rl_chosensons",
];

export const HERETIC_BAKED_IDS: readonly string[] = [
  // Pure keyword/stat Battlekit
  "eq_sacrificialblade",
  "eq_hulldrill",
  "eq_wreckerstorch",
  "eq_executionersaxe",
  "eq_infernalbrand",
  "eq_unholyrelic",
  "eq_chainsawmouth",
  "eq_shreddingclaws",
  // Paid stat/keyword upgrades & roster-composition rules
  "up_heretictrooper_hereticlegionnaire",
  "ab_hereticlegionnaires",
  "ab_hereticlegionnaire",
  "up_hereticraider_legionnaire",
  "ab_hereticraiderlegionnaires",
  "ab_hereticraiderlegionnaire",
  "up_infiltrator",
  "ab_unseenadvance",
  "up_unseenadvance",
  "rl_unseenadvance",
  "ab_chosenelite",
  "up_chosenelite",
  "rl_enemiesofall",
  "rl_lostsouls",
  "rl_infernalrivalry",
  "rl_mammonschosen",
  "rl_preservetheloot",
  "rl_gasbombs",
  "rl_asongwithinthedeep",
  "rl_tonopurposesavetheirown",
  "rl_chargeandrend",
  "rl_onlythestrongsurvive",
];

export const HERETIC_CAMPAIGN_IDS: readonly string[] = [
  "ab_chattel",
  "rl_chattel",
  "ab_artillerywitchbattery",
  "rl_artillerywitchbattery",
  "rl_corruptmerchants",
  "rl_goeticwarlocks",
  "rl_worshipmammon",
];

/* ============================================================================
 * Public Types
 * ========================================================================== */

export type HereticSpecialActionId =
  | "hide"
  | "fade"
  | "price_of_greed"
  | "blood_frenzy"
  | "puppet_master";

export interface HereticModifierTerm {
  label: string;
  value: number;
}

export interface HereticAuraMatch {
  unitId: string;
  code: string;
  name: string;
  gapInches: number;
  radiusInches: number;
  label: string;
}

export interface HereticInjuryResult {
  injuryTerms: HereticModifierTerm[];
  infernalStrikeDeadly: boolean;
  infernalBombDuckApplied: boolean;
}

export interface HereticAttackActionResult {
  terms: HereticModifierTerm[];
}

export interface HereticSpecialActionEligibility {
  eligible: boolean;
  reason?: string;
}

/* ============================================================================
 * Shared Internal Normalization, Geometry & Mercenary Exclusion Helpers
 * ========================================================================== */

const MM_PER_INCH = 25.4;
const BASE_32MM_AREA_SQ_IN = Math.PI * (16 / MM_PER_INCH) * (16 / MM_PER_INCH);

function normId(raw: string | undefined | null): string {
  return (raw ?? "").trim().toLowerCase();
}

function normName(raw: string | undefined | null): string {
  return (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function oppSideOf(side: Side): Side {
  return side === "south" ? "north" : "south";
}

function findUnitProfile(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function collectTokens(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { ids: Set<string>; names: Set<string> } {
  const ids = new Set<string>();
  const names = new Set<string>();

  const push = (id?: string, name?: string) => {
    const lid = normId(id);
    if (lid) {
      ids.add(lid);
      names.add(normName(lid));
    }
    const nn = normName(name);
    if (nn) names.add(nn);
  };

  if (profile.modelId && catalog) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    if (catModel) {
      for (const aid of catModel.abilityIds ?? []) {
        if (
          PAID_UNIT_UPGRADE_ID_SET.has(aid.toLowerCase()) &&
          !isUnitUpgradePurchased(profile, aid, catalog)
        ) {
          continue;
        }
        push(aid, catalog.abilities[aid]?.name);
      }
      for (const eid of catModel.innateEquipment ?? []) {
        const canon = resolveCanonicalEquipmentId(catalog, eid) ?? eid;
        push(eid, catalog.equipment[canon]?.name);
        push(canon);
      }
    }
  }

  for (const ab of profile.abilities ?? []) push(ab, ab);
  for (const eq of profile.equipment ?? []) {
    const canon = catalog ? resolveCanonicalEquipmentId(catalog, eq) ?? eq : eq;
    push(eq, eq);
    if (canon !== eq) push(canon);
  }
  for (const upId of profile.purchasedUpgrades ?? []) push(upId, upId);

  const l = profile.loadout;
  if (l) {
    for (const ab of l.abilities ?? []) push(ab.id, ab.name);
    for (const up of l.upgrades ?? []) push(up.id, up.name);
    for (const eq of l.equipment ?? []) {
      const canon = catalog
        ? resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id
        : eq.id;
      push(eq.id, eq.name);
      if (canon !== eq.id) push(canon);
      for (const aid of eq.abilityIds ?? []) {
        push(aid, catalog?.abilities[aid]?.name);
      }
    }
  }

  return { ids, names };
}

function hasToken(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  targetIds: readonly string[],
  targetNames: readonly string[]
): boolean {
  const t = collectTokens(profile, catalog);
  for (const id of targetIds) {
    if (t.ids.has(id)) return true;
  }
  for (const nm of targetNames) {
    if (t.names.has(nm)) return true;
  }
  return false;
}

/**
 * Rulebook p. 26 / Mercenaries p. 5: Models with `MERCENARY` do NOT benefit from
 * warband-wide faction/variant special rules ("models in/from a [Faction] Warband").
 */
export function isHereticMercenaryUnit(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, catalog, effFid, profile);
  return kws.has("MERCENARY");
}

export function isNonMercenaryMemberOfHereticFaction(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile,
  targetFactionId: string,
  allowDescendants = false,
  rosterFactionFallback?: string
): boolean {
  if (isHereticMercenaryUnit(state, catalog, profile)) return false;
  const fallbackFid = rosterFactionFallback
    ? resolveCatalogFaction(catalog, rosterFactionFallback)?.id ??
      normId(rosterFactionFallback)
    : null;
  const effFid =
    resolveUnitEffectiveFactionId(state, catalog, profile) ?? fallbackFid;
  if (!effFid) return false;
  if (effFid === targetFactionId) return true;
  if (allowDescendants) {
    return factionInheritsFrom(catalog, effFid, targetFactionId);
  }
  return false;
}

function getBaseMaxRadiusInches(base: BaseShape): number {
  if (base.kind === "round") return (base.mm * 0.5) / MM_PER_INCH;
  return (Math.max(base.widthMm, base.lengthMm) * 0.5) / MM_PER_INCH;
}

export function getPolygonAreaSqInches(points: readonly Point2D[]): number {
  if (points.length < 3) return 0;
  let twiceArea = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    twiceArea += points[j].x * points[i].y - points[i].x * points[j].y;
  }
  return Math.abs(twiceArea) * 0.5;
}

function pointInPolygon2D(pt: Point2D, poly: readonly Point2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersects =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distPointToSegment2D(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distPointToPolygon2D(p: Point2D, poly: readonly Point2D[]): number {
  if (poly.length === 0) return Infinity;
  if (pointInPolygon2D(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = distPointToSegment2D(p, poly[j], poly[i]);
    if (d < best) best = d;
  }
  return best;
}

function segmentsIntersect2D(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
): boolean {
  const cross = (p: Point2D, q: Point2D, r: Point2D) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const onSeg = (p: Point2D, q: Point2D, r: Point2D) =>
    q.x >= Math.min(p.x, r.x) - 1e-6 &&
    q.x <= Math.max(p.x, r.x) + 1e-6 &&
    q.y >= Math.min(p.y, r.y) - 1e-6 &&
    q.y <= Math.max(p.y, r.y) + 1e-6;

  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);

  if (((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
      ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))) {
    return true;
  }
  if (Math.abs(d1) <= 1e-6 && onSeg(c, a, d)) return true;
  if (Math.abs(d2) <= 1e-6 && onSeg(c, b, d)) return true;
  if (Math.abs(d3) <= 1e-6 && onSeg(a, c, b)) return true;
  if (Math.abs(d4) <= 1e-6 && onSeg(a, d, b)) return true;
  return false;
}

function segmentIntersectsPolygon2D(
  a: Point2D,
  b: Point2D,
  poly: readonly Point2D[]
): boolean {
  if (poly.length < 3) return false;
  if (pointInPolygon2D(a, poly) || pointInPolygon2D(b, poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (segmentsIntersect2D(a, b, poly[j], poly[i])) return true;
  }
  return false;
}

export function isWaterTerrainPiece(piece: TerrainPiece): boolean {
  const hay = `${piece.presetId} ${piece.label} ${(piece.tags ?? []).join(" ")}`.toLowerCase();
  return /\b(water|stream|river|marsh|swamp|pool|pond|flooded|canal|shallows)\b/.test(
    hay
  );
}

export function isUnitTouchingTerrainPiece(
  profile: UnitProfile,
  unitState: Pick<UnitState, "x" | "y" | "z" | "rot">,
  piece: TerrainPiece,
  toleranceInches = 0.25
): boolean {
  const r = getBaseMaxRadiusInches(profile.base);
  const dist = distPointToPolygon2D({ x: unitState.x, y: unitState.y }, piece.points);
  return dist <= r + toleranceInches + 1e-4;
}

function terrainPieceHeightAboveUnit(
  piece: TerrainPiece,
  unitZ: number
): number {
  const pieceTop = Math.max(piece.blockingZ, piece.floorZ);
  return pieceTop - unitZ;
}

/* ============================================================================
 * 1. Base Heretic Legions, Naval Raiders & Glory Item Predicates
 * ========================================================================== */

export function unitHasHereticWretchedDarkBlessing(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (baseId === "md_wretchedheretic") return true;
  return hasToken(profile, catalog, ["ab_darkblessing"], ["dark blessing"]);
}

export function unitHasHereticLawOfHell(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (baseId === "md_wretchedheretic" || baseId === "md_wretched") return true;
  return hasToken(profile, catalog, ["ab_lawofhell"], ["law of hell"]);
}

/**
 * Heretic Wretched `Dark Blessing` (HL p. 11 / HNR p. 29):
 * When taken Out of Action, place 1 BLESSING MARKER (clamped to max 6) on the
 * nearest deployed non-OoA friendly model with both `ELITE` and `HERETIC` keywords.
 */
export function findDarkBlessingRecipient(
  state: MatchState,
  ruleset: RulesetConstants,
  deadWretchedProfile: UnitProfile,
  deadWretchedState: UnitState
): { unitId: string; code: string; name: string; gapInches: number } | null {
  if (!unitHasHereticWretchedDarkBlessing(deadWretchedProfile, ruleset.catalog)) {
    return null;
  }
  let best: { unitId: string; code: string; name: string; gapInches: number } | null = null;
  for (const fr of state.rosters[deadWretchedProfile.side].profiles) {
    if (fr.id === deadWretchedProfile.id) continue;
    const frState = state.units[fr.id];
    if (!isUnitAliveOnBoard(frState, ruleset.statusFlags)) continue;
    const fFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, fr);
    const fKws = resolveEffectiveUnitKeywords(state, ruleset.catalog, fFid, fr);
    if (!fKws.has("ELITE") || !fKws.has("HERETIC")) continue;
    const gap = measureBaseEdgeDistanceInches(
      deadWretchedProfile,
      deadWretchedState,
      fr,
      frState
    );
    if (!best || gap < best.gapInches - 1e-6) {
      best = { unitId: fr.id, code: fr.code, name: fr.name, gapInches: gap };
    }
  }
  return best;
}

/**
 * Heretic Wretched `Law of Hell` (HL p. 11 / HNR p. 29):
 * Returns true if an attack by a Wretched took an enemy `ELITE` model Out of Action.
 */
export function shouldTriggerLawOfHell(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  killedEnemyProfile: UnitProfile
): boolean {
  if (attackerProfile.side === killedEnemyProfile.side) return false;
  if (!unitHasHereticLawOfHell(attackerProfile, ruleset.catalog)) return false;
  const tFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    killedEnemyProfile
  );
  const tKws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    tFid,
    killedEnemyProfile
  );
  return tKws.has("ELITE");
}

/**
 * Removes a freed Wretched from the game (not counted as an OoA casualty) and
 * decrements its warband's Morale Check denominator.
 */
export function applyLawOfHellFreedomToDraft(
  draft: MatchState,
  wretchedId: string
): boolean {
  const prof = findUnitProfile(draft, wretchedId);
  if (!prof) return false;
  const side = prof.side;
  delete draft.units[wretchedId];
  draft.rosters[side].profiles = draft.rosters[side].profiles.filter(
    (p) => p.id !== wretchedId
  );
  if (draft.activeActivation?.unitId === wretchedId) {
    draft.activeActivation = null;
  }
  if (draft.scenarioState?.startingMoraleCount) {
    draft.scenarioState.startingMoraleCount[side] = Math.max(
      0,
      (draft.scenarioState.startingMoraleCount[side] ?? 1) - 1
    );
  }
  return true;
}

/**
 * `eq_hellboundsoulcontract` (`Fiery Exodus`, Rulebook p. 40):
 * When bearer is taken OoA, before removal, place 1 BLOOD MARKER on each live
 * enemy model within 1" base-edge that does not have NEGATE FIRE (DEMONIC confers NEGATE FIRE).
 */
export function unitHasHellboundSoulContract(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_hellboundsoulcontract"],
    ["hellbound soul contract"]
  );
}

export function unitNegatesFireForHereticRules(
  state: MatchState,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const fid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, catalog, fid, profile);
  if (kws.has("DEMONIC") || kws.has("NEGATE FIRE")) return true;
  if (hasToken(profile, catalog, ["eq_alchemistarmour", "eq_fireshield"], ["alchemist armour", "alchemist armor", "fire shield"])) {
    return true;
  }
  // Trench Ghosts Lost Souls strips innate Infernal Brand from Anointed Heavy Infantry
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  if (
    fid === HERETIC_FACTION_IDS.trenchGhosts &&
    baseId === "md_anointedheavyinfantry"
  ) {
    return false;
  }
  return hasToken(profile, catalog, ["eq_infernalbrand"], ["infernal brand"]);
}

export function findHellboundSoulContractVictims(
  state: MatchState,
  ruleset: RulesetConstants,
  deadBearerProfile: UnitProfile,
  deadBearerState: UnitState
): Array<{ unitId: string; code: string; name: string }> {
  if (!unitHasHellboundSoulContract(deadBearerProfile, ruleset.catalog)) {
    return [];
  }
  const oppSide = oppSideOf(deadBearerProfile.side);
  const victims: Array<{ unitId: string; code: string; name: string }> = [];
  for (const enemy of state.rosters[oppSide].profiles) {
    const enemyState = state.units[enemy.id];
    if (!isUnitAliveOnBoard(enemyState, ruleset.statusFlags)) continue;
    if (unitNegatesFireForHereticRules(state, ruleset.catalog, enemy)) continue;
    const gap = measureBaseEdgeDistanceInches(
      deadBearerProfile,
      deadBearerState,
      enemy,
      enemyState
    );
    if (gap <= 1.0 + 1e-4) {
      victims.push({ unitId: enemy.id, code: enemy.code, name: enemy.name });
    }
  }
  return victims;
}

/**
 * `eq_blasphemousstaff` (`Evil Power`, HL p. 7 / HNR p. 15):
 * +1 DICE to rolls taken for bearer APART FROM Dash ACTION, Ranged Attacks, and Melee Attacks.
 */
export function unitHasBlasphemousStaff(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_blasphemousstaff"],
    ["blasphemous staff"]
  );
}

export type BlasphemousStaffRollContext =
  | "dash"
  | "ranged_attack"
  | "melee_attack"
  | "injury"
  | "climb"
  | "jump"
  | "diving_charge"
  | "dangerous_terrain"
  | "ledge_save"
  | "special_action"
  | "retreat_test"
  | "mammon_charge_test"
  | "other_action_roll";

export function evaluateBlasphemousStaffRollBonus(
  profile: UnitProfile,
  catalog: RulesetCatalog | undefined,
  context: BlasphemousStaffRollContext
): { diceMod: number; badge: string | null } {
  if (!unitHasBlasphemousStaff(profile, catalog)) {
    return { diceMod: 0, badge: null };
  }
  if (
    context === "dash" ||
    context === "ranged_attack" ||
    context === "melee_attack" ||
    context === "injury"
  ) {
    return { diceMod: 0, badge: null };
  }
  return { diceMod: 1, badge: "🔮 Blasphemous Staff (Evil Power) +1D" };
}

/**
 * `eq_boardingaxe` (`Boarding`, HNR p. 15): +1 DICE to Climb Risky Success Rolls.
 */
export function unitHasBoardingAxe(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(profile, catalog, ["eq_boardingaxe"], ["boarding axe"]);
}

/**
 * `Levitate` (Artillery Witch HL p. 12, Sea Hag HNR p. 33) & `Leviathan Bell`
 * (Drowned Chorister +10D, HNR p. 25): skip Risky rolls on Climb/Jump and skip Falling Injury Rolls.
 */
export function unitHasLeviathanBell(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (baseId !== "md_drownedchorister") return false;
  return (
    isUnitUpgradePurchased(profile, "ab_leviathanbell", catalog) ||
    hasToken(profile, catalog, ["ab_leviathanbell", "up_leviathanbell"], ["leviathan bell"])
  );
}

export function unitHasHereticLevitate(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (baseId === "md_artillerywitch" || baseId === "md_seahag") return true;
  if (unitHasLeviathanBell(profile, catalog)) return true;
  return hasToken(profile, catalog, ["ab_levitate"], ["levitate"]);
}

/**
 * Death Commando (`Stealth Generator`, HL p. 9) & Abyssal Commando (`Mist-Shrouded`, HNR p. 23):
 * -1 DICE to Ranged Attacks targeting this model.
 */
export function unitHasDeathOrAbyssalStealth(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): { active: boolean; label: string } {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (
    baseId === "md_abyssalcommando" ||
    hasToken(profile, catalog, ["ab_mistshrouded"], ["mist shrouded"])
  ) {
    return { active: true, label: "Mist-Shrouded (Target)" };
  }
  if (
    baseId === "md_hereticdeathcommando" ||
    hasToken(profile, catalog, ["ab_stealthgenerator"], ["stealth generator"])
  ) {
    return { active: true, label: "Stealth Generator (Target)" };
  }
  return { active: false, label: "" };
}

/**
 * Abyssal Commando `Abyssal Armour` (+5D Reinforced Armour upgrade, HNR p. 22):
 * Counts water terrain as Open terrain; when touching water larger than a 32mm base,
 * gains Cover and Fade ACTION eligibility.
 */
export function unitHasAbyssalArmour(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (baseId !== "md_abyssalcommando") return false;
  const hasReinforced = hasToken(
    profile,
    catalog,
    ["eq_reinforcedarmour"],
    ["reinforced armour", "reinforced armor"]
  );
  if (!hasReinforced) return false;
  return (
    isUnitUpgradePurchased(profile, "ab_abyssalarmour", catalog) ||
    hasToken(profile, catalog, ["ab_abyssalarmour", "up_abyssalarmour"], ["abyssal armour", "abyssal armor"])
  );
}

export function unitHasAbyssalArmourWaterCover(
  state: MatchState,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile,
  unitState: Pick<UnitState, "x" | "y" | "z" | "rot">
): boolean {
  if (!unitHasAbyssalArmour(profile, catalog)) return false;
  for (const piece of state.terrain) {
    if (!isWaterTerrainPiece(piece)) continue;
    if (getPolygonAreaSqInches(piece.points) <= BASE_32MM_AREA_SQ_IN + 1e-4) {
      continue;
    }
    if (isUnitTouchingTerrainPiece(profile, unitState, piece, 0.25)) {
      return true;
    }
  }
  return false;
}

export function unitHasHideAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  return (
    baseId === "md_hereticdeathcommando" ||
    hasToken(profile, catalog, ["ab_hideaction", "ab_hide"], ["hide action", "hide"])
  );
}

export function unitHasFadeAction(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  return (
    baseId === "md_abyssalcommando" ||
    hasToken(profile, catalog, ["ab_fadeaction", "ab_fade"], ["fade action", "fade"])
  );
}

export function checkHideOrFadeTerrainEligibility(
  state: MatchState,
  catalog: RulesetCatalog | undefined,
  profile: UnitProfile,
  unitState: UnitState,
  actionId: "hide" | "fade"
): HereticSpecialActionEligibility {
  if (actionId === "hide") {
    if (!unitHasHideAction(profile, catalog)) {
      return { eligible: false, reason: "Unit does not have Hide ACTION." };
    }
    const touchingHalfInch = state.terrain.some(
      (piece) =>
        terrainPieceHeightAboveUnit(piece, unitState.z) >= 0.5 - 1e-4 &&
        isUnitTouchingTerrainPiece(profile, unitState, piece, 0.25)
    );
    if (!touchingHalfInch) {
      return {
        eligible: false,
        reason: 'Hide ACTION requires touching a terrain piece at least 0.5" tall.',
      };
    }
    return { eligible: true };
  }

  // Fade ACTION (Abyssal Commando)
  if (!unitHasFadeAction(profile, catalog)) {
    return { eligible: false, reason: "Unit does not have Fade ACTION." };
  }
  const hasAbyssal = unitHasAbyssalArmour(profile, catalog);
  const touchingValid = state.terrain.some((piece) => {
    if (!isUnitTouchingTerrainPiece(profile, unitState, piece, 0.25)) {
      return false;
    }
    if (terrainPieceHeightAboveUnit(piece, unitState.z) >= 0.5 - 1e-4) {
      return true;
    }
    if (isWaterTerrainPiece(piece)) {
      if (hasAbyssal) {
        return getPolygonAreaSqInches(piece.points) > BASE_32MM_AREA_SQ_IN + 1e-4;
      }
      return true;
    }
    return false;
  });
  if (!touchingValid) {
    return {
      eligible: false,
      reason: 'Fade ACTION requires touching water terrain or a terrain piece at least 0.5" tall.',
    };
  }
  return { eligible: true };
}

export const HIDDEN_STEALTH_FLAG = "hidden_stealth";
export const FADED_STEALTH_FLAG = "faded_stealth";
export const STEALTH_FLAGS: readonly string[] = [
  HIDDEN_STEALTH_FLAG,
  FADED_STEALTH_FLAG,
];

export function unitHasStealthFlag(
  uState: Pick<UnitState, "flags"> | undefined | null
): boolean {
  if (!uState) return false;
  return STEALTH_FLAGS.some((f) => uState.flags.includes(f));
}

export function stripStealthFlags(flags: readonly string[]): string[] {
  return flags.filter((f) => !STEALTH_FLAGS.includes(f));
}

export function isUnitCurrentlyHiddenOrFaded(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): boolean {
  if (!unitHasStealthFlag(targetState)) return false;
  // Auto-breaks if unit is Out of Action / non-blocking
  if (
    targetState.flags.includes("ooa") ||
    ruleset.statusFlags.some((f) => f.nonBlocking && targetState.flags.includes(f.id))
  ) {
    return false;
  }
  // Auto-breaks if any live enemy is within 1.5" base-edge
  const oppSide = oppSideOf(targetProfile.side);
  for (const enemy of state.rosters[oppSide].profiles) {
    const enemyState = state.units[enemy.id];
    if (!isUnitAliveOnBoard(enemyState, ruleset.statusFlags)) continue;
    const gap = measureBaseEdgeDistanceInches(
      targetProfile,
      targetState,
      enemy,
      enemyState
    );
    if (gap <= 1.5 + 1e-4) return false;
  }
  return true;
}

/**
 * Single source of truth for clearing `hidden_stealth` / `faded_stealth`:
 * - Any stealth unit that is Out of Action / non-blocking
 * - Any stealth unit that moved (`prevPositions` map compared against current position)
 * - Any stealth unit that has a live enemy within `1.5"` base-edge
 */
export function clearBrokenStealthFlagsOnDraft(
  draft: MatchState,
  ruleset: RulesetConstants,
  opts?: {
    prevPositions?: ReadonlyMap<string, { x: number; y: number; z: number }>;
    movedUnitIds?: readonly string[];
  }
): string[] {
  const revealed: string[] = [];
  const movedSet = new Set(opts?.movedUnitIds ?? []);
  if (opts?.prevPositions) {
    for (const [uid, prev] of opts.prevPositions.entries()) {
      const cur = draft.units[uid];
      if (!cur) continue;
      if (
        Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z) > 0.01
      ) {
        movedSet.add(uid);
      }
    }
  }
  for (const side of ["south", "north"] as const) {
    const oppSide = oppSideOf(side);
    for (const p of draft.rosters[side].profiles) {
      const u = draft.units[p.id];
      if (!u || !unitHasStealthFlag(u)) continue;
      if (
        u.flags.includes("ooa") ||
        ruleset.statusFlags.some((f) => f.nonBlocking && u.flags.includes(f.id))
      ) {
        u.flags = stripStealthFlags(u.flags);
        revealed.push(p.id);
        continue;
      }
      if (movedSet.has(p.id)) {
        u.flags = stripStealthFlags(u.flags);
        revealed.push(p.id);
        continue;
      }
      for (const ep of draft.rosters[oppSide].profiles) {
        const eu = draft.units[ep.id];
        if (!isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
        if (measureBaseEdgeDistanceInches(p, u, ep, eu) <= 1.5 + 1e-4) {
          u.flags = stripStealthFlags(u.flags);
          revealed.push(p.id);
          break;
        }
      }
    }
  }
  return revealed;
}

/**
 * `eq_sharktoothtalisman` (`Blood Frenzy`, HNR p. 17):
 * Once per game during Activation, if any OTHER model (friend or foe) within 1"
 * has 1+ BLOOD MARKERS, gain +1 DICE to Melee Attack Success Rolls for rest of Activation.
 */
export function unitHasSharkToothTalisman(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_sharktoothtalisman"],
    ["shark tooth talisman"]
  );
}

export function checkSharkToothBloodFrenzyEligibility(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): HereticSpecialActionEligibility {
  const p = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!p || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) {
    return { eligible: false, reason: "Unit unavailable." };
  }
  if (!unitHasSharkToothTalisman(p, ruleset.catalog)) {
    return { eligible: false, reason: "Unit does not carry a Shark Tooth Talisman." };
  }
  if (u.flags.includes("shark_tooth_spent")) {
    return { eligible: false, reason: "Shark Tooth Talisman (Consumable) was already used this game." };
  }
  for (const side of ["south", "north"] as const) {
    for (const other of state.rosters[side].profiles) {
      if (other.id === p.id) continue;
      const ou = state.units[other.id];
      if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
      if ((ou.markers.blood ?? 0) < 1) continue;
      if (measureBaseEdgeDistanceInches(p, u, other, ou) <= 1.0 + 1e-4) {
        return { eligible: true };
      }
    }
  }
  return {
    eligible: false,
    reason: 'Blood Frenzy requires another model (friend or foe) within 1" with 1+ BLOOD MARKERS.',
  };
}

/**
 * Heretic Glory Items (Rulebook pp. 67, 69, 73):
 * - `eq_armourofcobar`: Lead to Death (+1 Blessing on another friendly OoA), Weight of Sins (-1D Dash, no Shield)
 * - `eq_themarkofcain`: Retribution (when an ACTION places N Blood on bearer, place N Blood on actor)
 */
export function unitHasArmourOfCobar(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_armourofcobar"],
    ["armour of cobar", "armor of cobar"]
  );
}

export function findFriendlyArmourOfCobarBearers(
  state: MatchState,
  ruleset: RulesetConstants,
  deadUnitSide: Side,
  deadUnitId: string
): Array<{ unitId: string; code: string; name: string }> {
  const out: Array<{ unitId: string; code: string; name: string }> = [];
  for (const p of state.rosters[deadUnitSide].profiles) {
    if (p.id === deadUnitId) continue;
    const u = state.units[p.id];
    if (!isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;
    if (unitHasArmourOfCobar(p, ruleset.catalog)) {
      out.push({ unitId: p.id, code: p.code, name: p.name });
    }
  }
  return out;
}

export function unitHasTheMarkOfCain(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_themarkofcain"],
    ["the mark of cain", "mark of cain"]
  );
}

/**
 * `eq_infernalbomb` `Duck` (HL p. 12 / HNR p. 34):
 * -1 INJURY DICE if hit model is in contact with terrain >=0.5" tall lying between
 * the model and the target/impact point.
 */
export function doesInfernalBombDuckApply(
  state: MatchState,
  targetProfile: UnitProfile,
  targetState: UnitState,
  impactPoint: Point2D
): boolean {
  const targetPt: Point2D = { x: targetState.x, y: targetState.y };
  // If impact is directly on the target's center (direct hit at same point), no terrain lies between
  if (Math.hypot(impactPoint.x - targetPt.x, impactPoint.y - targetPt.y) < 1e-4) {
    // Still check if target is touching >=0.5" terrain in contact — wait: "lies in between it and the target point"
    // requires positive separation from impact point to target center.
    return false;
  }
  for (const piece of state.terrain) {
    if (terrainPieceHeightAboveUnit(piece, targetState.z) < 0.5 - 1e-4) {
      continue;
    }
    if (!isUnitTouchingTerrainPiece(targetProfile, targetState, piece, 0.25)) {
      continue;
    }
    if (segmentIntersectsPolygon2D(impactPoint, targetPt, piece.points)) {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * 2. Trench Ghosts Variant Rules (HL p. 14)
 * ========================================================================== */

export function unitIsTrenchGhostsNonMercenary(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile,
  rosterFactionFallback?: string
): boolean {
  return isNonMercenaryMemberOfHereticFaction(
    state,
    catalog,
    profile,
    HERETIC_FACTION_IDS.trenchGhosts,
    false,
    rosterFactionFallback
  );
}

export function unitHasSlowAndCreeping(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile,
  rosterFactionFallback?: string
): boolean {
  if (
    unitIsTrenchGhostsNonMercenary(state, catalog, profile, rosterFactionFallback)
  ) {
    return true;
  }
  if (isHereticMercenaryUnit(state, catalog, profile)) return false;
  return hasToken(
    profile,
    catalog,
    ["ab_slowandcreeping", "rl_slowandcreeping"],
    ["slow and creeping"]
  );
}

export function unitHasBarbedWireBanshee(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  if (rawId === "md_barbedwirebanshee") return true;
  return hasToken(
    profile,
    catalog,
    ["ab_barbedwirebanshee", "rl_barbedwirebanshee"],
    ["barbed wire banshee"]
  );
}

export function findOpposingBarbedWireBanshee(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): HereticAuraMatch | null {
  const oppSide = oppSideOf(targetProfile.side);
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitHasBarbedWireBanshee(opp, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(targetProfile, targetState, opp, ou);
    if (gap <= 8.0 + 1e-4) {
      return {
        unitId: opp.id,
        code: opp.code,
        name: opp.name,
        gapInches: gap,
        radiusInches: 8.0,
        label: "Barbed Wire Banshee",
      };
    }
  }
  return null;
}

export function unitHasTankPalanquin(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_tankpalanquin", "up_tankpalanquin", "ab_bulkytank"],
    ["tank palanquin"]
  );
}

/**
 * `eq_tankpalanquin` `Death From On High` (HL p. 14):
 * Adds +3.0" virtual elevation when determining if the attacker receives Elevated Position (+1D Ranged).
 */
export function getTankPalanquinVirtualElevationBonus(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): number {
  return unitHasTankPalanquin(profile, catalog) ? 3.0 : 0.0;
}

/* ============================================================================
 * 3. Knights of Avarice Variant Rules (HL pp. 15-16)
 * ========================================================================== */

export function unitHasPriceOfGreedAction(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const rawId = normId(profile.modelId);
  if (rawId === "md_hereticpriest_avarice") return true;
  if (
    hasToken(
      profile,
      catalog,
      ["ab_priceofgreedaction", "ab_priceofgreed"],
      ["price of greed", "price of greed action"]
    )
  ) {
    return true;
  }
  const baseId = resolveBaseArchetypeModelId(catalog, profile);
  const fid = resolveUnitEffectiveFactionId(state, catalog, profile);
  return (
    baseId === "md_hereticpriest" &&
    fid === HERETIC_FACTION_IDS.knightsOfAvarice
  );
}

export function unitHasCoinHammerWeapon(
  weaponId: string,
  weaponName?: string
): boolean {
  return (
    normId(weaponId) === "eq_coinhammer" ||
    normName(weaponName) === "coin hammer"
  );
}

export function unitHasStandardOfMammon(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_standardofmammon"],
    ["standard of mammon"]
  );
}

/**
 * `eq_standardofmammon` `Kneel Before Me` (HL p. 16):
 * Finds a live enemy bearer of Standard of Mammon within 1.0" base-edge.
 * - Prevents enemy Down models from standing up.
 * - Forces enemy models finishing a Charge within 1.0" to pass a Success Roll or fall Down.
 */
export function findOpposingStandardOfMammonBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitProfile: UnitProfile,
  unitState: Pick<UnitState, "x" | "y" | "z" | "rot">
): HereticAuraMatch | null {
  const oppSide = oppSideOf(unitProfile.side);
  const virtualState: UnitState = {
    x: unitState.x,
    y: unitState.y,
    z: unitState.z,
    rot: unitState.rot,
    markers: {},
    flags: [],
  };
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitHasStandardOfMammon(opp, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(unitProfile, virtualState, opp, ou);
    if (gap <= 1.0 + 1e-4) {
      return {
        unitId: opp.id,
        code: opp.code,
        name: opp.name,
        gapInches: gap,
        radiusInches: 1.0,
        label: "Standard of Mammon",
      };
    }
  }
  return null;
}

export function unitCarriesGoldenCalfAltar(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_goldencalfaltar"],
    ["golden calf altar"]
  );
}

/**
 * Carried `eq_goldencalfaltar` (`Illusions`, HL p. 16):
 * Enemy models treat terrain within 3.0" of a live Golden Calf Altar bearer as
 * Difficult Terrain even if they have `FLYING` (or `NEGATE DIFFICULT TERRAIN` — check FLYING specifically!).
 * Returns matching enemy bearer if the mover's position or path segment enters within 3.0" base-edge.
 */
export function findOpposingGoldenCalfAltarForMover(
  state: MatchState,
  ruleset: RulesetConstants,
  moverProfile: UnitProfile,
  moverPos: Pick<UnitState, "x" | "y" | "z" | "rot">,
  fromPos?: Pick<UnitState, "x" | "y" | "z" | "rot">
): HereticAuraMatch | null {
  const oppSide = oppSideOf(moverProfile.side);
  const moverR = getBaseMaxRadiusInches(moverProfile.base);
  const toPt: Point2D = { x: moverPos.x, y: moverPos.y };
  const fromPt: Point2D = fromPos ? { x: fromPos.x, y: fromPos.y } : toPt;

  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitCarriesGoldenCalfAltar(opp, ruleset.catalog)) continue;
    const oppR = getBaseMaxRadiusInches(opp.base);
    const centerDist2D = distPointToSegment2D({ x: ou.x, y: ou.y }, fromPt, toPt);
    const gap2D = Math.max(0, centerDist2D - moverR - oppR);
    const dz = Math.min(
      Math.abs(moverPos.z - ou.z),
      fromPos ? Math.abs(fromPos.z - ou.z) : Math.abs(moverPos.z - ou.z)
    );
    const gap3D = Math.abs(dz) < 1e-6 ? gap2D : Math.hypot(gap2D, dz);
    if (gap3D <= 3.0 + 1e-4) {
      return {
        unitId: opp.id,
        code: opp.code,
        name: opp.name,
        gapInches: Number(gap3D.toFixed(2)),
        radiusInches: 3.0,
        label: "Golden Calf Altar (Illusions)",
      };
    }
  }
  return null;
}

/**
 * Synthesizes virtual circular `difficult` terrain polygons (12-gon approximation) around
 * enemy Golden Calf Altar carriers so engine path evaluators / move previews count movement
 * through the 3.0" Illusions aura as Difficult Terrain even for FLYING units.
 */
export function buildGoldenCalfAltarDifficultTerrainOverlays(
  state: MatchState,
  ruleset: RulesetConstants,
  moverSide: Side
): TerrainPiece[] {
  const oppSide = oppSideOf(moverSide);
  const overlays: TerrainPiece[] = [];
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitCarriesGoldenCalfAltar(opp, ruleset.catalog)) continue;
    const r = getBaseMaxRadiusInches(opp.base) + 3.0;
    const pts: Point2D[] = [];
    const segs = 16;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push({ x: ou.x + Math.cos(a) * r, y: ou.y + Math.sin(a) * r });
    }
    overlays.push({
      id: `__golden_calf_aura_${opp.id}`,
      label: `Golden Calf Altar Illusions (${opp.code})`,
      presetId: "difficult",
      floorZ: ou.z,
      blockingZ: ou.z,
      tags: ["difficult", "golden_calf_illusions"],
      locked: true,
      points: pts,
    });
  }
  return overlays;
}

/* ============================================================================
 * 4. Heretic Naval Raiders, The Drowned Choir & The Leviathan Shoal
 * ========================================================================== */

export function unitHasFastAsLightning(
  state: MatchState | null | undefined,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  if (isHereticMercenaryUnit(state, catalog, profile)) return false;
  if (
    isNonMercenaryMemberOfHereticFaction(
      state,
      catalog,
      profile,
      HERETIC_FACTION_IDS.navalRaiders,
      true
    )
  ) {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["rl_fastaslightning", "ab_fastaslightning"],
    ["fast as lightning"]
  );
}

export function unitHasLeviathalChorus(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  if (baseId !== "md_drownedchorister") return false;
  return (
    isUnitUpgradePurchased(profile, "ab_leviathalchorus", catalog) ||
    hasToken(
      profile,
      catalog,
      ["ab_leviathalchorus", "up_leviathalchorus", "ab_dreadharmony"],
      ["leviathal chorus", "dread harmony"]
    )
  );
}

export function unitIsDrownedChorister(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const baseId = catalog ? resolveBaseArchetypeModelId(catalog, profile) : normId(profile.modelId);
  return baseId === "md_drownedchorister";
}

/**
 * The Drowned Choir `Dread Harmony` (HNR p. 36):
 * All Success Rolls made by enemy models within 8.0" of a live Leviathal Chorus
 * become Risky Success Rolls (replaces Unholy Hymns on that model).
 */
export function findOpposingDreadHarmonyBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): HereticAuraMatch | null {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;
  const oppSide = oppSideOf(profile.side);
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitHasLeviathalChorus(opp, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, opp, ou);
    if (gap <= 8.0 + 1e-4) {
      return {
        unitId: opp.id,
        code: opp.code,
        name: opp.name,
        gapInches: gap,
        radiusInches: 8.0,
        label: "Dread Harmony",
      };
    }
  }
  return null;
}

/**
 * Resolves a Chorister's effective `Unholy Hymns` radius (0" if Barbed Wire Banshee
 * or Leviathal Chorus replaced Unholy Hymns; 12.0" for a Drowned Chorister in The Drowned Choir
 * with Mounting Madness while within 8.0" of another friendly Drowned Chorister / Leviathal Chorus;
 * 8.0" otherwise).
 */
export function resolveChoristerUnholyHymnsRadiusInches(
  state: MatchState,
  ruleset: RulesetConstants,
  choristerProfile: UnitProfile,
  choristerState: UnitState
): number {
  if (!isUnitAliveOnBoard(choristerState, ruleset.statusFlags)) return 0;
  // Replaced by Barbed Wire Banshee or Leviathal Chorus
  if (unitHasBarbedWireBanshee(choristerProfile, ruleset.catalog)) return 0;
  if (unitHasLeviathalChorus(choristerProfile, ruleset.catalog)) return 0;

  const baseId = resolveBaseArchetypeModelId(ruleset.catalog, choristerProfile);
  const hasUnholy =
    baseId === "md_hereticchorister" ||
    baseId === "md_drownedchorister" ||
    hasToken(choristerProfile, ruleset.catalog, ["ab_unholyhymns"], ["unholy hymns"]);
  if (!hasUnholy) return 0;

  // Mounting Madness (The Drowned Choir, HNR p. 36): +4" (8" -> 12") if within 8" of another friendly Drowned Chorister or Leviathal Chorus
  const effFid = resolveUnitEffectiveFactionId(state, ruleset.catalog, choristerProfile);
  if (
    baseId === "md_drownedchorister" &&
    effFid === HERETIC_FACTION_IDS.drownedChoir
  ) {
    for (const friend of state.rosters[choristerProfile.side].profiles) {
      if (friend.id === choristerProfile.id) continue;
      const fu = state.units[friend.id];
      if (!isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
      if (!unitIsDrownedChorister(friend, ruleset.catalog)) continue;
      const gap = measureBaseEdgeDistanceInches(
        choristerProfile,
        choristerState,
        friend,
        fu
      );
      if (gap <= 8.0 + 1e-4) {
        return 12.0;
      }
    }
  }
  return 8.0;
}

export function findOpposingUnholyHymnsBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): HereticAuraMatch | null {
  const profile = findUnitProfile(state, unitId);
  const u = state.units[unitId];
  if (!profile || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;
  const oppSide = oppSideOf(profile.side);
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    const radius = resolveChoristerUnholyHymnsRadiusInches(state, ruleset, opp, ou);
    if (radius <= 0) continue;
    const gap = measureBaseEdgeDistanceInches(profile, u, opp, ou);
    if (gap <= radius + 1e-4) {
      return {
        unitId: opp.id,
        code: opp.code,
        name: opp.name,
        gapInches: gap,
        radiusInches: radius,
        label: radius > 8.0 ? 'Unholy Hymns (Mounting Madness ≤12")' : 'Unholy Hymns (≤8")',
      };
    }
  }
  return null;
}

/**
 * The Drowned Choir `A Wretched Chorus` (HNR p. 36):
 * Wretched in Drowned Choir within 8.0" of any friendly live Drowned Chorister
 * or Leviathal Chorus have +1 DICE Melee instead of +0 DICE.
 */
export function evaluateWretchedChorusMeleeBonus(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  attackerState: UnitState
): HereticModifierTerm | null {
  const baseId = resolveBaseArchetypeModelId(ruleset.catalog, attackerProfile);
  if (baseId !== "md_wretchedheretic") return null;
  const effFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attackerProfile
  );
  if (effFid !== HERETIC_FACTION_IDS.drownedChoir) return null;

  for (const friend of state.rosters[attackerProfile.side].profiles) {
    if (friend.id === attackerProfile.id) continue;
    const fu = state.units[friend.id];
    if (!isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
    if (!unitIsDrownedChorister(friend, ruleset.catalog)) continue;
    const gap = measureBaseEdgeDistanceInches(
      attackerProfile,
      attackerState,
      friend,
      fu
    );
    if (gap <= 8.0 + 1e-4) {
      return { label: "A Wretched Chorus (≤8\" Chorister)", value: 1 };
    }
  }
  return null;
}

/**
 * The Leviathan Shoal `Feeding Frenzy` (HNR p. 38):
 * +1 DICE to Melee Attack Success Rolls for non-Mercenary Leviathan Shoal models
 * per OTHER live model (friend or foe) within 1.0" of the attacker with 1+ BLOOD MARKERS,
 * capped at +3 DICE.
 */
export function evaluateFeedingFrenzyMeleeBonus(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  attackerState: UnitState
): HereticModifierTerm | null {
  if (
    !isNonMercenaryMemberOfHereticFaction(
      state,
      ruleset.catalog,
      attackerProfile,
      HERETIC_FACTION_IDS.leviathanShoal
    )
  ) {
    return null;
  }
  let bloodiedCount = 0;
  for (const side of ["south", "north"] as const) {
    for (const other of state.rosters[side].profiles) {
      if (other.id === attackerProfile.id) continue;
      const ou = state.units[other.id];
      if (!isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
      if ((ou.markers.blood ?? 0) < 1) continue;
      const gap = measureBaseEdgeDistanceInches(
        attackerProfile,
        attackerState,
        other,
        ou
      );
      if (gap <= 1.0 + 1e-4) {
        bloodiedCount += 1;
      }
    }
  }
  const bonus = Math.min(3, bloodiedCount);
  if (bonus <= 0) return null;
  return {
    label: `Feeding Frenzy (${bonus} bloodied ≤1")`,
    value: bonus,
  };
}

/**
 * The Leviathan Shoal `Chosen Sons` (HNR p. 38):
 * First time an Anointed Heretic Raider in Leviathan Shoal takes an enemy OoA with
 * a Melee Attack, it gains `TOUGH` for the rest of the game (`chosen_sons_tough` flag).
 */
export function shouldTriggerChosenSonsTough(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerProfile: UnitProfile,
  attackerState: UnitState,
  killedTargetProfile: UnitProfile,
  isMeleeAttack: boolean
): boolean {
  if (!isMeleeAttack) return false;
  if (attackerProfile.side === killedTargetProfile.side) return false;
  if (attackerState.flags.includes("chosen_sons_tough")) return false;
  const baseId = resolveBaseArchetypeModelId(ruleset.catalog, attackerProfile);
  if (baseId !== "md_anointedhereticraiders") return false;
  const effFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    attackerProfile
  );
  return effFid === HERETIC_FACTION_IDS.leviathanShoal;
}

/* ============================================================================
 * 5. Unified Evaluators (Combat Action, Injury, Dash, Climb/Stunts)
 * ========================================================================== */

export function evaluateHereticAttackActionModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  attackerState: UnitState;
  targetProfile: UnitProfile | null;
  targetState: UnitState | null;
  actionMode: string;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isTorture: boolean;
}): HereticAttackActionResult {
  const terms: HereticModifierTerm[] = [];
  const { state, ruleset, attackerProfile, attackerState, targetProfile } = input;
  const { catalog } = ruleset;
  const isTrueMelee = input.isMeleeAttack && !input.isTorture;

  // 1. Death Commando `Stealth Generator` & Abyssal Commando `Mist-Shrouded` (-1D to Ranged Attacks targeting them)
  if (input.isRangedAttack && targetProfile) {
    const stealth = unitHasDeathOrAbyssalStealth(targetProfile, catalog);
    if (stealth.active) {
      terms.push({ label: stealth.label, value: -1 });
    }
  }

  // 2. Trench Ghosts `Slow and Creeping` (-1D on Free Strikes against Retreating enemy)
  if (
    input.actionMode === "free_strike" &&
    unitHasSlowAndCreeping(state, catalog, attackerProfile)
  ) {
    terms.push({ label: "Slow and Creeping (Free Strike)", value: -1 });
  }

  if (isTrueMelee) {
    // 3. The Drowned Choir `A Wretched Chorus` (+1D Melee within 8" of friendly Chorister / Leviathal Chorus)
    const chorusTerm = evaluateWretchedChorusMeleeBonus(
      state,
      ruleset,
      attackerProfile,
      attackerState
    );
    if (chorusTerm) terms.push(chorusTerm);

    // 4. The Leviathan Shoal `Feeding Frenzy` (+1D Melee per other bloodied model <=1", max +3D)
    const frenzyTerm = evaluateFeedingFrenzyMeleeBonus(
      state,
      ruleset,
      attackerProfile,
      attackerState
    );
    if (frenzyTerm) terms.push(frenzyTerm);

    // 5. Shark Tooth Talisman `Blood Frenzy` (+1D Melee for rest of Activation)
    if (
      state.activeActivation?.unitId === attackerProfile.id &&
      state.activeActivation.appliedTriggers.includes("blood_frenzy_active")
    ) {
      terms.push({ label: "Blood Frenzy (Shark Tooth Talisman)", value: 1 });
    }
  }

  return { terms };
}

export function evaluateHereticInjuryModifiers(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerProfile: UnitProfile;
  targetProfile: UnitProfile;
  targetState: UnitState;
  isRangedAttack: boolean;
  isInfernalBomb?: boolean;
  getsDirectOrScatterBaseBonus?: boolean;
  impactPoint?: Point2D | null;
}): HereticInjuryResult {
  const { state, ruleset, targetProfile, targetState } = input;
  const injuryTerms: HereticModifierTerm[] = [];

  // 1. Trench Ghosts `Semi-corporeal` (HL p. 14): -1 INJURY DICE vs Ranged Attacks on non-Mercenary Trench Ghosts
  if (
    input.isRangedAttack &&
    unitIsTrenchGhostsNonMercenary(state, ruleset.catalog, targetProfile)
  ) {
    injuryTerms.push({ label: "Semi-corporeal (vs Ranged)", value: -1 });
  }

  // 2. Barbed Wire Banshee (HL p. 14): +1 INJURY DICE on Injury Rolls for enemy models within 8"
  const banshee = findOpposingBarbedWireBanshee(
    state,
    ruleset,
    targetProfile,
    targetState
  );
  if (banshee) {
    injuryTerms.push({
      label: `Barbed Wire Banshee ([${banshee.code}] ≤8")`,
      value: 1,
    });
  }

  // 3. Infernal Bomb partial combat hooks (`Infernal Strike` DEADLY on direct/base-scatter + `Duck` -1 InjD)
  const infernalStrikeDeadly = Boolean(
    input.isInfernalBomb && input.getsDirectOrScatterBaseBonus
  );
  let infernalBombDuckApplied = false;
  if (input.isInfernalBomb && input.impactPoint) {
    if (
      doesInfernalBombDuckApply(
        state,
        targetProfile,
        targetState,
        input.impactPoint
      )
    ) {
      infernalBombDuckApplied = true;
      injuryTerms.push({ label: "Duck (Infernal Bomb Cover)", value: -1 });
    }
  }

  return {
    injuryTerms,
    infernalStrikeDeadly,
    infernalBombDuckApplied,
  };
}

export function evaluateHereticDashModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { diceMod: number; badges: string[] } {
  const profile = findUnitProfile(state, unitId);
  if (!profile) return { diceMod: 0, badges: [] };
  let diceMod = 0;
  const badges: string[] = [];

  if (unitHasFastAsLightning(state, ruleset.catalog, profile)) {
    diceMod += 1;
    badges.push("⚡ Fast as Lightning +1D");
  }
  if (unitHasArmourOfCobar(profile, ruleset.catalog)) {
    diceMod -= 1;
    badges.push("⚖ Weight of Sins (Armour of Cobar) −1D");
  }
  return { diceMod, badges };
}

export function evaluateHereticEnvironmentalInjuryModifiers(
  state: MatchState,
  ruleset: RulesetConstants,
  targetProfile: UnitProfile,
  targetState: UnitState
): { injuryDiceMod: number; badges: string[] } {
  const banshee = findOpposingBarbedWireBanshee(
    state,
    ruleset,
    targetProfile,
    targetState
  );
  if (!banshee) return { injuryDiceMod: 0, badges: [] };
  return {
    injuryDiceMod: 1,
    badges: [`Barbed Wire Banshee ([${banshee.code}] ≤8") +1 InjD`],
  };
}

/**
 * Helper for `Price of Greed ACTION` (Knights of Avarice, HL p. 15):
 * Computes the extra +1 INJURY DICE bonus from each `-1 INJURY MODIFIER` applying to target.
 * E.g. net negative armour/injury modifier of -2 yields +2 INJURY DICE (while the -2 flat modifier still applies).
 */
export function computePriceOfGreedInjuryDiceBonus(
  targetArmourFlatMod: number,
  isCriticalSuccess: boolean
): number {
  const negModBonus = Math.max(0, Math.round(-Math.min(0, targetArmourFlatMod)));
  return negModBonus + (isCriticalSuccess ? 1 : 0);
}

/**
 * Checks whether `unit_special_action` ID belongs to Heretic Legions / Naval Raiders.
 */
export function isHereticSpecialActionId(
  actionId: string
): actionId is HereticSpecialActionId {
  return (
    actionId === "hide" ||
    actionId === "fade" ||
    actionId === "price_of_greed" ||
    actionId === "blood_frenzy" ||
    actionId === "puppet_master"
  );
}

/* ============================================================================
 * M8B.2: Puppet Master, Tartarus Claws & Tarnished Armour (`Target of Wrath`)
 * ========================================================================== */

/**
 * Heretic Legions p. 8 / Naval Raiders (`Puppet Master ACTION`):
 * Available on Heretic Priest (`md_hereticpriest`) & Heretic Captain (`md_hereticcaptain`),
 * explicitly EXCLUDED on Knights of Avarice `md_hereticpriest_avarice` (replaced by `Price of Greed`).
 */
export function unitHasPuppetMasterAction(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const rawId = normId(profile.modelId);
  if (rawId === "md_hereticpriest_avarice") return false;
  if (rawId === "md_hereticpriest" || rawId === "md_hereticcaptain") {
    return true;
  }
  return hasToken(
    profile,
    catalog,
    ["ab_puppetmasteraction", "ab_puppetmaster"],
    ["puppet master", "puppet master action"]
  );
}

export function isTartarusClawsWeapon(
  sourceId: string | undefined | null,
  weaponName?: string | null
): boolean {
  const sid = normId(sourceId);
  if (sid === "eq_tartarusclaws") return true;
  return normName(weaponName) === "tartarus claws";
}

export function unitHasTartarusClaws(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_tartarusclaws"],
    ["tartarus claws"]
  );
}

export function unitHasTarnishedArmour(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  return hasToken(
    profile,
    catalog,
    ["eq_tarnishedarmour"],
    ["tarnished armour", "tarnished armor"]
  );
}
