import { isUnitNonBlocking } from "../../engine/geometry";
import type {
  JointActivationEndPolicy,
  MatchState,
  RulesetCatalog,
  RulesetConstants,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import { factionInheritsFrom } from "./index";
import {
  isUnitUpgradePurchased,
  resolveBaseArchetypeModelId,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import {
  isUnitAliveOnBoard,
  measureBaseEdgeDistanceInches,
} from "./passiveModifiers";
import {
  NEW_ANTIOCH_FACTION_IDS,
  unitIsRedBrigadeTrenchDog,
} from "./factions/newAntiochPassives";
import {
  IRON_SULTANATE_FACTION_IDS,
  unitHasEnslavedMind,
} from "./factions/ironSultanatePassives";
import {
  unitIsTrenchCompanion,
  unitIsUnarmedAmmoMonk,
} from "./factions/mercenariesPassives";

/* ============================================================================
 * Simultaneous Dual-Unit `FIRETEAM` & `Faithful Followers` Rules Engine (M8A.2)
 *
 * Single source of truth for all 7 paired rules in Trench Crusade v1.1 +
 * official v1.0.2 Red Brigade:
 *   1. Base New Antioch `New Antioch Fireteams` (cap 2, 0D) + `Concentrated Attack`
 *   2. Free State of Prussia `Expert Fireteams` (cap 3, 0D) + `Concentrated Attack`
 *   3. The Red Brigade `Loyal Hound` (+2 dog+handler pairs, +5D/model) + bidirectional `Concentrated Attack`
 *   4. `Mamluk Faris` `Sworn Brethren` (+1 pair with friendly `ELITE` in NA/Sultanate; asymmetric NA-only `Concentrated Attack`)
 *   5. `Trench Companion` `Loyal Beast` (+1 pair with owner across all 6 main factions, +1G; `Fierce Loyalty` Faction Keyword inheritance)
 *   6. Bank of Mammon `Plutocracy` (`sk_plutocracy`: +1 pair with non-`ELITE`; joint-only non-Risky rolls)
 *   7. `Mendelist Ammo Monk` `Faithful Followers` (dynamic <= 1.0" base-edge trigger, no `FIRETEAM` keyword, `independent_carry_on`)
 *
 * Strict acyclic module: imports ONLY `engine/types`, `engine/geometry`,
 * `./index`, `./loadoutRules`, `./passiveModifiers`, and faction leaves.
 * ========================================================================== */

export type FireteamPairKind =
  | "warband"
  | "loyal_hound"
  | "sworn_brethren"
  | "loyal_beast"
  | "plutocracy"
  | "killing_squad"
  | "enslaved_mind";

export type JointActivationRuleKind = FireteamPairKind | "faithful_followers";

export interface FireteamPairDefinition {
  fireteamId: string;
  unitAId: string;
  unitBId: string;
  kind: FireteamPairKind;
  label: string;
  extraDucats: number;
  extraGlory: number;
}

export interface SideFireteamSlotBudget {
  warbandCap: number;
  loyalHoundCap: number;
  swornBrethrenCap: number;
  loyalBeastCap: number;
  plutocracyCap: number;
  killingSquadCap: number;
  enslavedMindCap: number;
  totalMaxPairs: number;
}

export interface SideFireteamValidationResult {
  valid: boolean;
  pairs: FireteamPairDefinition[];
  violations: string[];
  extraDucats: number;
  extraGlory: number;
  budget: SideFireteamSlotBudget;
}

export interface EligibleJointPartnerSpec {
  partnerId: string;
  code: string;
  name: string;
  kind: JointActivationRuleKind;
  endPolicy: JointActivationEndPolicy;
  nonRiskyJointRolls: boolean;
  ruleLabel: string;
  badgeLabel: string;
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

function profileHasAnyToken(
  profile: UnitProfile,
  idTokens: readonly string[],
  nameTokens: readonly string[]
): boolean {
  const idSet = new Set(idTokens.map((x) => x.toLowerCase()));
  const nameSet = new Set(nameTokens.map((x) => normName(x)));
  const check = (id?: string, name?: string): boolean => {
    if (id && idSet.has(normId(id))) return true;
    if (name && nameSet.has(normName(name))) return true;
    return false;
  };
  for (const ab of profile.abilities ?? []) {
    if (check(ab, ab)) return true;
  }
  for (const up of profile.purchasedUpgrades ?? []) {
    if (check(up, up)) return true;
  }
  if (profile.loadout) {
    for (const ab of profile.loadout.abilities) if (check(ab.id, ab.name)) return true;
    for (const up of profile.loadout.upgrades) if (check(up.id, up.name)) return true;
    for (const adv of profile.loadout.advancements) if (check(adv.id, adv.name)) return true;
    for (const eq of profile.loadout.equipment) if (check(eq.id, eq.name)) return true;
  }
  return false;
}

export function unitHasPlutocracySkill(profile: UnitProfile): boolean {
  return profileHasAnyToken(
    profile,
    ["sk_plutocracy", "ab_plutocracy"],
    ["plutocracy"]
  );
}

export function unitIsMamlukFaris(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (normId(profile.modelId) === "md_mamlukfaris") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_mamlukfaris") {
    return true;
  }
  return false;
}

export function unitIsMendelistAmmoMonk(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return unitIsUnarmedAmmoMonk(profile, catalog);
}

export function unitHasLoyalHoundUpgrade(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && isUnitUpgradePurchased(profile, "ab_loyalhound", catalog)) {
    return true;
  }
  const purchased = profile.purchasedUpgrades ?? [];
  if (
    purchased.some((id) => {
      const low = normId(id);
      return low === "ab_loyalhound" || low === "up_loyalhound";
    })
  ) {
    return true;
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    const lid = normId(up.id);
    const lnm = normName(up.name);
    if (lid === "ab_loyalhound" || lid === "up_loyalhound" || lnm === "loyal hound") {
      return true;
    }
  }
  return false;
}

export function unitHasLoyalBeastUpgrade(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && isUnitUpgradePurchased(profile, "ab_loyalbeast", catalog)) {
    return true;
  }
  return profileHasAnyToken(
    profile,
    ["ab_loyalbeast", "up_loyalbeast"],
    ["loyal beast"]
  );
}

export function getWarbandBaseFireteamCap(
  catalog: RulesetCatalog,
  factionId?: string | null
): number {
  const fid = normId(factionId);
  if (!fid) return 0;
  if (fid === NEW_ANTIOCH_FACTION_IDS.prussia) return 3;
  if (factionInheritsFrom(catalog, fid, NEW_ANTIOCH_FACTION_IDS.base)) return 2;
  return 0;
}

export function unitIsTakwinHomunculusForFireteam(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  const raw = normId(profile.modelId);
  if (raw === "md_homunculus" || raw === "md_takwincreation_golem") return true;
  if (catalog && resolveBaseArchetypeModelId(catalog, profile) === "md_homunculus") {
    return true;
  }
  return false;
}

export function unitHasEnslavedMindHomunculus(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  return (
    unitIsTakwinHomunculusForFireteam(profile, catalog) &&
    unitHasEnslavedMind(profile, catalog)
  );
}

export function formatFireteamPairKindLabel(
  kind: FireteamPairKind | string | undefined,
  factionId?: string | null
): string {
  switch (kind) {
    case "loyal_hound":
      return "Loyal Hound";
    case "sworn_brethren":
      return "Sworn Brethren";
    case "loyal_beast":
      return "Loyal Beast";
    case "plutocracy":
      return "Plutocracy";
    case "killing_squad":
      return "Killing Squad";
    case "enslaved_mind":
      return "Enslaved Mind";
    case "warband":
    default:
      return normId(factionId) === NEW_ANTIOCH_FACTION_IDS.prussia
        ? "Expert Fireteam"
        : "Fireteam";
  }
}

export function formatFireteamShortTag(
  fireteamId: string | undefined | null,
  fireteamKind?: string | null
): string | null {
  if (!fireteamId) return null;
  const idxMatch = fireteamId.match(/(\d+)$/);
  const num = idxMatch ? idxMatch[1] : "";
  if (fireteamKind === "loyal_hound") return `🐕 FT${num || ""}`;
  if (fireteamKind === "sworn_brethren") return `⚔ FT${num || ""}`;
  if (fireteamKind === "loyal_beast") return `🐾 FT${num || ""}`;
  if (fireteamKind === "plutocracy") return `🪙 FT${num || ""}`;
  if (fireteamKind === "killing_squad") return `🗡 FT${num || ""}`;
  if (fireteamKind === "enslaved_mind") return `⚗ FT${num || ""}`;
  return num ? `FT${num}` : "FT";
}

function getEffectiveKeywordsForPairing(
  state: MatchState | undefined,
  catalog: RulesetCatalog,
  factionId: string | null | undefined,
  profile: UnitProfile
): Set<string> {
  const effFid =
    profile.factionId ??
    (state ? resolveUnitEffectiveFactionId(state, catalog, profile) : factionId) ??
    factionId ??
    null;
  return resolveEffectiveUnitKeywords(state, catalog, effFid, profile);
}

/**
 * Computes the available Fireteam slot caps for a side's roster across all
 * pre-game pairable rules (Rules 1–6). Rule 7 (`Faithful Followers`) requires
 * no pre-game pairing.
 */
export function computeSideFireteamSlotBudget(
  profiles: readonly UnitProfile[],
  catalog: RulesetCatalog,
  factionId?: string | null,
  state?: MatchState
): SideFireteamSlotBudget {
  const warbandCap = getWarbandBaseFireteamCap(catalog, factionId);

  let rbDogs = 0;
  let rbNonDogNa = 0;
  let mamlukCount = 0;
  let eliteCount = 0;
  let companionCount = 0;
  let nonDogOwnerCount = 0;
  let plutocracyCount = 0;
  let nonEliteCount = 0;
  let alamutEligibleCount = 0;
  let enslavedMindHomunculi = 0;

  const isRedBrigade = normId(factionId) === NEW_ANTIOCH_FACTION_IDS.redBrigade;
  const isAlamut = normId(factionId) === IRON_SULTANATE_FACTION_IDS.alamut;

  for (const p of profiles) {
    const kws = getEffectiveKeywordsForPairing(state, catalog, factionId, p);
    const isDog = unitIsRedBrigadeTrenchDog(p, catalog);
    const isComp = unitIsTrenchCompanion(p, catalog);
    const isMamluk = unitIsMamlukFaris(p, catalog);
    const isMerc = kws.has("MERCENARY");
    const isElite = kws.has("ELITE");

    if (isDog) rbDogs += 1;
    else if (!isComp && !isMerc && (kws.has("NEW ANTIOCH") || isRedBrigade)) {
      rbNonDogNa += 1;
    }

    if (isAlamut && !isComp && !isDog && !isMerc) {
      alamutEligibleCount += 1;
    }
    if (unitHasEnslavedMindHomunculus(p, catalog)) {
      enslavedMindHomunculi += 1;
    }

    if (isMamluk) mamlukCount += 1;
    if (isElite) eliteCount += 1;
    else nonEliteCount += 1;

    if (isComp) companionCount += 1;
    else if (!isDog) nonDogOwnerCount += 1;

    if (unitHasPlutocracySkill(p)) plutocracyCount += 1;
  }

  const loyalHoundCap = isRedBrigade ? Math.min(2, rbDogs, rbNonDogNa) : 0;
  const swornBrethrenCap =
    mamlukCount > 0 && eliteCount > 0 ? Math.min(mamlukCount, eliteCount) : 0;
  const loyalBeastCap =
    companionCount > 0 && nonDogOwnerCount > 0
      ? Math.min(companionCount, nonDogOwnerCount)
      : 0;
  const plutocracyCap =
    plutocracyCount > 0 && nonEliteCount > 0
      ? Math.min(plutocracyCount, nonEliteCount)
      : 0;
  const killingSquadCap = isAlamut && alamutEligibleCount >= 2 ? 1 : 0;
  const enslavedMindCap =
    enslavedMindHomunculi > 0 && profiles.length >= 2
      ? Math.min(enslavedMindHomunculi, Math.floor(profiles.length / 2))
      : 0;

  const totalMaxPairs =
    warbandCap +
    loyalHoundCap +
    swornBrethrenCap +
    loyalBeastCap +
    plutocracyCap +
    killingSquadCap +
    enslavedMindCap;

  return {
    warbandCap,
    loyalHoundCap,
    swornBrethrenCap,
    loyalBeastCap,
    plutocracyCap,
    killingSquadCap,
    enslavedMindCap,
    totalMaxPairs,
  };
}

export interface EvaluatedPairEligibility {
  eligible: boolean;
  kind: FireteamPairKind | null;
  label: string;
  extraDucats: number;
  extraGlory: number;
  reason?: string;
}

/**
 * Determines whether two distinct friendly models can legally form a Fireteam
 * under Rules 1–6, returning the matching rule kind and incremental unpaid cost.
 */
export function evaluatePairEligibility(
  unitA: UnitProfile,
  unitB: UnitProfile,
  catalog: RulesetCatalog,
  factionId?: string | null,
  state?: MatchState
): EvaluatedPairEligibility {
  if (unitA.id === unitB.id) {
    return {
      eligible: false,
      kind: null,
      label: "",
      extraDucats: 0,
      extraGlory: 0,
      reason: "A model cannot form a Fireteam with itself.",
    };
  }
  if (unitA.side !== unitB.side) {
    return {
      eligible: false,
      kind: null,
      label: "",
      extraDucats: 0,
      extraGlory: 0,
      reason: "Fireteam partners must belong to the same Warband.",
    };
  }

  const kwsA = getEffectiveKeywordsForPairing(state, catalog, factionId, unitA);
  const kwsB = getEffectiveKeywordsForPairing(state, catalog, factionId, unitB);

  const aIsDog = unitIsRedBrigadeTrenchDog(unitA, catalog);
  const bIsDog = unitIsRedBrigadeTrenchDog(unitB, catalog);
  const aIsComp = unitIsTrenchCompanion(unitA, catalog);
  const bIsComp = unitIsTrenchCompanion(unitB, catalog);
  const aIsMamluk = unitIsMamlukFaris(unitA, catalog);
  const bIsMamluk = unitIsMamlukFaris(unitB, catalog);
  const aHasPlut = unitHasPlutocracySkill(unitA);
  const bHasPlut = unitHasPlutocracySkill(unitB);
  const aIsEnslavedHom = unitHasEnslavedMindHomunculus(unitA, catalog);
  const bIsEnslavedHom = unitHasEnslavedMindHomunculus(unitB, catalog);

  // Rule 8: House of Wisdom `Enslaved Mind` (`up_alchemicalformulae_enslavedmind`, Sultanate p. 25)
  // Pairs THIS specific Takwin Homunculus with any 1 other model in the Warband (0 extra Ducats).
  if (aIsEnslavedHom || bIsEnslavedHom) {
    if (aIsDog || bIsDog || aIsComp || bIsComp) {
      return {
        eligible: false,
        kind: null,
        label: "",
        extraDucats: 0,
        extraGlory: 0,
        reason:
          "Trench Dogs/Companions require Loyal Hound or Loyal Beast to form a Fireteam.",
      };
    }
    return {
      eligible: true,
      kind: "enslaved_mind",
      label: "Enslaved Mind",
      extraDucats: 0,
      extraGlory: 0,
    };
  }

  // Rule 6: Bank of Mammon `Plutocracy` (+1 pair with 1 non-ELITE friendly model, 0D/0G)
  if ((aHasPlut && !kwsB.has("ELITE")) || (bHasPlut && !kwsA.has("ELITE"))) {
    return {
      eligible: true,
      kind: "plutocracy",
      label: "Plutocracy",
      extraDucats: 0,
      extraGlory: 0,
    };
  }

  // Rule 4: `Mamluk Faris` `Sworn Brethren` (+1 pair with 1 friendly ELITE in NA/Sultanate, 0D/0G)
  if ((aIsMamluk && kwsB.has("ELITE")) || (bIsMamluk && kwsA.has("ELITE"))) {
    return {
      eligible: true,
      kind: "sworn_brethren",
      label: "Sworn Brethren",
      extraDucats: 0,
      extraGlory: 0,
    };
  }

  // Rule 5: `Trench Companion` `Loyal Beast` (+1 pair with 1 non-dog owner, +1G unless already purchased)
  if ((aIsComp && !bIsComp && !bIsDog) || (bIsComp && !aIsComp && !aIsDog)) {
    const comp = aIsComp ? unitA : unitB;
    const alreadyPaid = unitHasLoyalBeastUpgrade(comp, catalog);
    return {
      eligible: true,
      kind: "loyal_beast",
      label: "Loyal Beast",
      extraDucats: 0,
      extraGlory: alreadyPaid ? 0 : 1,
    };
  }

  // Rule 3: The Red Brigade `Loyal Hound` (+2 dog+handler pairs, +5D per model unless already purchased)
  const isRedBrigade =
    normId(factionId) === NEW_ANTIOCH_FACTION_IDS.redBrigade ||
    normId(unitA.factionId) === NEW_ANTIOCH_FACTION_IDS.redBrigade ||
    normId(unitB.factionId) === NEW_ANTIOCH_FACTION_IDS.redBrigade;
  if (isRedBrigade && ((aIsDog && !bIsDog && !bIsComp) || (bIsDog && !aIsDog && !aIsComp))) {
    const handler = aIsDog ? unitB : unitA;
    const handlerKws = aIsDog ? kwsB : kwsA;
    if (handlerKws.has("MERCENARY")) {
      return {
        eligible: false,
        kind: null,
        label: "",
        extraDucats: 0,
        extraGlory: 0,
        reason: "Loyal Hound handler must be a non-MERCENARY New Antioch model.",
      };
    }
    const dog = aIsDog ? unitA : unitB;
    const extraD =
      (unitHasLoyalHoundUpgrade(dog, catalog) ? 0 : 5) +
      (unitHasLoyalHoundUpgrade(handler, catalog) ? 0 : 5);
    return {
      eligible: true,
      kind: "loyal_hound",
      label: "Loyal Hound",
      extraDucats: extraD,
      extraGlory: 0,
    };
  }

  // Rules 1 & 2: Base New Antioch (`New Antioch Fireteams`, cap 2) & Free State of Prussia (`Expert Fireteams`, cap 3)
  const warbandCap = getWarbandBaseFireteamCap(catalog, factionId);
  if (warbandCap > 0) {
    if (aIsDog || bIsDog || aIsComp || bIsComp) {
      return {
        eligible: false,
        kind: null,
        label: "",
        extraDucats: 0,
        extraGlory: 0,
        reason: "Trench Dogs/Companions require Loyal Hound or Loyal Beast to form a Fireteam.",
      };
    }
    if (kwsA.has("MERCENARY") || kwsB.has("MERCENARY")) {
      return {
        eligible: false,
        kind: null,
        label: "",
        extraDucats: 0,
        extraGlory: 0,
        reason: "Mercenaries cannot join standard New Antioch Warband Fireteams (Mercenaries p. 5).",
      };
    }
    return {
      eligible: true,
      kind: "warband",
      label: formatFireteamPairKindLabel("warband", factionId),
      extraDucats: 0,
      extraGlory: 0,
    };
  }

  // Rule 9: Assassins of Alamut `Killing Squad` (Sultanate p. 17):
  // 1 Fireteam of any 2 non-Mercenary models from the Warband at 0D (no Concentrated Attack).
  const isAlamut =
    normId(factionId) === IRON_SULTANATE_FACTION_IDS.alamut ||
    normId(unitA.factionId) === IRON_SULTANATE_FACTION_IDS.alamut ||
    normId(unitB.factionId) === IRON_SULTANATE_FACTION_IDS.alamut;
  if (isAlamut) {
    if (aIsDog || bIsDog || aIsComp || bIsComp) {
      return {
        eligible: false,
        kind: null,
        label: "",
        extraDucats: 0,
        extraGlory: 0,
        reason:
          "Trench Dogs/Companions require Loyal Hound or Loyal Beast to form a Fireteam.",
      };
    }
    if (kwsA.has("MERCENARY") || kwsB.has("MERCENARY")) {
      return {
        eligible: false,
        kind: null,
        label: "",
        extraDucats: 0,
        extraGlory: 0,
        reason:
          "Mercenaries cannot join an Assassins of Alamut Killing Squad Fireteam.",
      };
    }
    return {
      eligible: true,
      kind: "killing_squad",
      label: "Killing Squad",
      extraDucats: 0,
      extraGlory: 0,
    };
  }

  return {
    eligible: false,
    kind: null,
    label: "",
    extraDucats: 0,
    extraGlory: 0,
    reason: "No Fireteam pairing rule authorizes this pair.",
  };
}

/**
 * Extracts explicit Fireteam pairs from `UnitProfile` / `UnitState` metadata,
 * validating universal disjointness (*Rulebook p. 25*) and per-rule caps.
 */
export function validateSideFireteamPairings(
  profiles: readonly UnitProfile[],
  catalog: RulesetCatalog,
  factionId?: string | null,
  state?: MatchState
): SideFireteamValidationResult {
  const budget = computeSideFireteamSlotBudget(profiles, catalog, factionId, state);
  const violations: string[] = [];
  const pairs: FireteamPairDefinition[] = [];
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const seenUnitInPair = new Set<string>();

  // Gather candidate pairs from `fireteamPartnerId` or shared `fireteamId`
  const byFireteamId = new Map<string, string[]>();
  const rawPairTuples: Array<{ fireteamId: string; unitAId: string; unitBId: string }> = [];
  const seenPairEdge = new Set<string>();

  for (const p of profiles) {
    const uState = state?.units[p.id];
    const ftId = uState?.fireteamId ?? p.fireteamId;
    const partnerId = uState?.fireteamPartnerId ?? p.fireteamPartnerId;

    if (partnerId) {
      if (!byId.has(partnerId)) {
        violations.push(`[${p.code}] references missing Fireteam partner "${partnerId}".`);
        continue;
      }
      const edgeKey = [p.id, partnerId].sort().join("::");
      if (!seenPairEdge.has(edgeKey)) {
        seenPairEdge.add(edgeKey);
        rawPairTuples.push({
          fireteamId: ftId || `ft_${rawPairTuples.length + 1}`,
          unitAId: p.id,
          unitBId: partnerId,
        });
      }
    } else if (ftId) {
      const arr = byFireteamId.get(ftId) ?? [];
      arr.push(p.id);
      byFireteamId.set(ftId, arr);
    }
  }

  for (const [ftId, ids] of byFireteamId.entries()) {
    if (ids.length !== 2) {
      violations.push(
        `Fireteam "${ftId}" must contain exactly 2 models (found ${ids.length}).`
      );
      continue;
    }
    const edgeKey = [ids[0], ids[1]].sort().join("::");
    if (!seenPairEdge.has(edgeKey)) {
      seenPairEdge.add(edgeKey);
      rawPairTuples.push({ fireteamId: ftId, unitAId: ids[0], unitBId: ids[1] });
    }
  }

  const kindCounts: Record<FireteamPairKind, number> = {
    warband: 0,
    loyal_hound: 0,
    sworn_brethren: 0,
    loyal_beast: 0,
    plutocracy: 0,
    killing_squad: 0,
    enslaved_mind: 0,
  };
  let extraDucats = 0;
  let extraGlory = 0;

  for (const raw of rawPairTuples) {
    const pA = byId.get(raw.unitAId);
    const pB = byId.get(raw.unitBId);
    if (!pA || !pB) continue;

    // Universal Disjoint Pair Invariant (Rulebook p. 25)
    if (seenUnitInPair.has(pA.id)) {
      violations.push(`[${pA.code}] cannot be in more than 1 Fireteam (Rulebook p. 25).`);
      continue;
    }
    if (seenUnitInPair.has(pB.id)) {
      violations.push(`[${pB.code}] cannot be in more than 1 Fireteam (Rulebook p. 25).`);
      continue;
    }
    seenUnitInPair.add(pA.id);
    seenUnitInPair.add(pB.id);

    const elig = evaluatePairEligibility(pA, pB, catalog, factionId, state);
    if (!elig.eligible || !elig.kind) {
      violations.push(
        `Illegal Fireteam [${pA.code}] + [${pB.code}]: ${elig.reason ?? "ineligible pair"}.`
      );
      continue;
    }

    kindCounts[elig.kind] += 1;
    extraDucats += elig.extraDucats;
    extraGlory += elig.extraGlory;
    pairs.push({
      fireteamId: raw.fireteamId,
      unitAId: pA.id,
      unitBId: pB.id,
      kind: elig.kind,
      label: elig.label,
      extraDucats: elig.extraDucats,
      extraGlory: elig.extraGlory,
    });
  }

  if (kindCounts.warband > budget.warbandCap) {
    violations.push(
      `Warband Fireteams (${kindCounts.warband}) exceed cap of ${budget.warbandCap}.`
    );
  }
  if (kindCounts.loyal_hound > budget.loyalHoundCap) {
    violations.push(
      `Red Brigade Loyal Hound Fireteams (${kindCounts.loyal_hound}) exceed cap of ${budget.loyalHoundCap}.`
    );
  }
  if (kindCounts.sworn_brethren > budget.swornBrethrenCap) {
    violations.push(
      `Sworn Brethren Fireteams (${kindCounts.sworn_brethren}) exceed cap of ${budget.swornBrethrenCap}.`
    );
  }
  if (kindCounts.loyal_beast > budget.loyalBeastCap) {
    violations.push(
      `Loyal Beast Fireteams (${kindCounts.loyal_beast}) exceed cap of ${budget.loyalBeastCap}.`
    );
  }
  if (kindCounts.plutocracy > budget.plutocracyCap) {
    violations.push(
      `Plutocracy Fireteams (${kindCounts.plutocracy}) exceed cap of ${budget.plutocracyCap}.`
    );
  }
  if (kindCounts.killing_squad > budget.killingSquadCap) {
    violations.push(
      `Killing Squad Fireteams (${kindCounts.killing_squad}) exceed cap of ${budget.killingSquadCap}.`
    );
  }
  if (kindCounts.enslaved_mind > budget.enslavedMindCap) {
    violations.push(
      `Enslaved Mind Fireteams (${kindCounts.enslaved_mind}) exceed cap of ${budget.enslavedMindCap}.`
    );
  }

  return {
    valid: violations.length === 0,
    pairs,
    violations,
    extraDucats,
    extraGlory,
    budget,
  };
}

/**
 * Applies a validated list of disjoint Fireteam pairs directly onto a side's
 * `UnitProfile` array (writing `fireteamId`, `fireteamPartnerId`, `fireteamKind`,
 * and syncing `"FIRETEAM"` keyword presence).
 */
export function applyFireteamPairingsToProfiles(
  profiles: UnitProfile[],
  pairs: ReadonlyArray<{
    fireteamId: string;
    unitAId: string;
    unitBId: string;
    kind: FireteamPairKind;
  }>
): void {
  const byUnit = new Map<
    string,
    { fireteamId: string; partnerId: string; kind: FireteamPairKind }
  >();
  for (const pair of pairs) {
    if (pair.unitAId === pair.unitBId) continue;
    if (byUnit.has(pair.unitAId) || byUnit.has(pair.unitBId)) continue;
    byUnit.set(pair.unitAId, {
      fireteamId: pair.fireteamId,
      partnerId: pair.unitBId,
      kind: pair.kind,
    });
    byUnit.set(pair.unitBId, {
      fireteamId: pair.fireteamId,
      partnerId: pair.unitAId,
      kind: pair.kind,
    });
  }

  for (const p of profiles) {
    const info = byUnit.get(p.id);
    if (info) {
      p.fireteamId = info.fireteamId;
      p.fireteamPartnerId = info.partnerId;
      p.fireteamKind = info.kind;
      if (!p.keywords.some((k) => k.trim().toUpperCase() === "FIRETEAM")) {
        p.keywords.push("FIRETEAM");
      }
    } else {
      const hadPair = Boolean(p.fireteamId || p.fireteamPartnerId);
      delete p.fireteamId;
      delete p.fireteamPartnerId;
      delete p.fireteamKind;
      if (hadPair) {
        p.keywords = p.keywords.filter(
          (k) => k.trim().toUpperCase() !== "FIRETEAM"
        );
      }
    }
  }
}

/**
 * Deterministically infers valid disjoint Fireteam pairs from imported or
 * preset rosters without double-charging pre-baked Ducat/Glory costs.
 */
export function inferDefaultFireteamPairingsForRoster(
  profiles: readonly UnitProfile[],
  catalog: RulesetCatalog,
  factionId?: string | null
): FireteamPairDefinition[] {
  const budget = computeSideFireteamSlotBudget(profiles, catalog, factionId);
  if (budget.totalMaxPairs <= 0) return [];

  const paired = new Set<string>();
  const pairs: FireteamPairDefinition[] = [];
  const usedCounts: Record<FireteamPairKind, number> = {
    warband: 0,
    loyal_hound: 0,
    sworn_brethren: 0,
    loyal_beast: 0,
    plutocracy: 0,
    killing_squad: 0,
    enslaved_mind: 0,
  };
  let nextIdx = 1;

  const tryAddPair = (a: UnitProfile, b: UnitProfile, forcedId?: string): boolean => {
    if (a.id === b.id || paired.has(a.id) || paired.has(b.id)) return false;
    const elig = evaluatePairEligibility(a, b, catalog, factionId);
    if (!elig.eligible || !elig.kind) return false;
    const capMap: Record<FireteamPairKind, number> = {
      warband: budget.warbandCap,
      loyal_hound: budget.loyalHoundCap,
      sworn_brethren: budget.swornBrethrenCap,
      loyal_beast: budget.loyalBeastCap,
      plutocracy: budget.plutocracyCap,
      killing_squad: budget.killingSquadCap,
      enslaved_mind: budget.enslavedMindCap,
    };
    if (usedCounts[elig.kind] >= capMap[elig.kind]) return false;
    usedCounts[elig.kind] += 1;
    paired.add(a.id);
    paired.add(b.id);
    const ftId = forcedId || `ft_${nextIdx}`;
    nextIdx += 1;
    pairs.push({
      fireteamId: ftId,
      unitAId: a.id,
      unitBId: b.id,
      kind: elig.kind,
      label: elig.label,
      extraDucats: elig.extraDucats,
      extraGlory: elig.extraGlory,
    });
    return true;
  };

  const hasExplicitFtKw = (p: UnitProfile): boolean =>
    getEffectiveKeywordsForPairing(undefined, catalog, factionId, p).has("FIRETEAM");

  // 0. Preserve any valid explicit `fireteamPartnerId` / `fireteamId` pairs already on profiles
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const byFtId = new Map<string, UnitProfile[]>();
  for (const p of profiles) {
    if (p.fireteamPartnerId && byId.has(p.fireteamPartnerId)) {
      tryAddPair(p, byId.get(p.fireteamPartnerId)!, p.fireteamId);
    } else if (p.fireteamId) {
      const arr = byFtId.get(p.fireteamId) ?? [];
      arr.push(p);
      byFtId.set(p.fireteamId, arr);
    }
  }
  for (const [ftId, arr] of byFtId.entries()) {
    if (arr.length === 2) {
      tryAddPair(arr[0], arr[1], ftId);
    }
  }

  // 1. Bank of Mammon `Plutocracy` holder + non-ELITE partner
  for (const holder of profiles) {
    if (paired.has(holder.id) || !unitHasPlutocracySkill(holder)) continue;
    const candidates = profiles.filter(
      (cand) =>
        cand.id !== holder.id &&
        !paired.has(cand.id) &&
        !getEffectiveKeywordsForPairing(undefined, catalog, factionId, cand).has("ELITE")
    );
    const preferred =
      candidates.find((c) => hasExplicitFtKw(c)) ?? candidates[0];
    if (preferred) tryAddPair(holder, preferred);
  }

  // 2. `Mamluk Faris` `Sworn Brethren` + ELITE partner (when marked FIRETEAM or Sworn Brethren)
  for (const mamluk of profiles) {
    if (paired.has(mamluk.id) || !unitIsMamlukFaris(mamluk, catalog)) continue;
    if (!hasExplicitFtKw(mamluk)) continue;
    const elites = profiles.filter(
      (cand) =>
        cand.id !== mamluk.id &&
        !paired.has(cand.id) &&
        getEffectiveKeywordsForPairing(undefined, catalog, factionId, cand).has("ELITE")
    );
    const preferred = elites.find((c) => hasExplicitFtKw(c)) ?? elites[0];
    if (preferred) tryAddPair(mamluk, preferred);
  }

  // 3. `Trench Companion` `Loyal Beast` + owner (when Companion has Loyal Beast or FIRETEAM)
  for (const comp of profiles) {
    if (paired.has(comp.id) || !unitIsTrenchCompanion(comp, catalog)) continue;
    if (!unitHasLoyalBeastUpgrade(comp, catalog) && !hasExplicitFtKw(comp)) continue;
    const owners = profiles.filter(
      (cand) =>
        cand.id !== comp.id &&
        !paired.has(cand.id) &&
        !unitIsTrenchCompanion(cand, catalog) &&
        !unitIsRedBrigadeTrenchDog(cand, catalog)
    );
    const preferred =
      owners.find((c) =>
        profileHasAnyToken(c, ["eq_trenchcompanion"], ["trench companion"])
      ) ??
      owners.find((c) => hasExplicitFtKw(c)) ??
      owners[0];
    if (preferred) tryAddPair(comp, preferred);
  }

  // 4. Red Brigade `Loyal Hound` dog + non-dog NA handler
  if (normId(factionId) === NEW_ANTIOCH_FACTION_IDS.redBrigade) {
    for (const dog of profiles) {
      if (paired.has(dog.id) || !unitIsRedBrigadeTrenchDog(dog, catalog)) continue;
      if (!unitHasLoyalHoundUpgrade(dog, catalog) && !hasExplicitFtKw(dog)) continue;
      const handlers = profiles.filter(
        (cand) =>
          cand.id !== dog.id &&
          !paired.has(cand.id) &&
          !unitIsRedBrigadeTrenchDog(cand, catalog) &&
          !unitIsTrenchCompanion(cand, catalog) &&
          !getEffectiveKeywordsForPairing(undefined, catalog, factionId, cand).has("MERCENARY")
      );
      const preferred =
        handlers.find((c) => unitHasLoyalHoundUpgrade(c, catalog)) ??
        handlers.find((c) => hasExplicitFtKw(c)) ??
        handlers[0];
      if (preferred) tryAddPair(dog, preferred);
    }
  }

  // 5. House of Wisdom `Enslaved Mind` Homunculus + preferred FIRETEAM / Alchemist partner
  if (budget.enslavedMindCap > 0) {
    for (const hom of profiles) {
      if (paired.has(hom.id) || !unitHasEnslavedMindHomunculus(hom, catalog)) {
        continue;
      }
      const candidates = profiles.filter(
        (cand) =>
          cand.id !== hom.id &&
          !paired.has(cand.id) &&
          !unitIsTrenchCompanion(cand, catalog) &&
          !unitIsRedBrigadeTrenchDog(cand, catalog)
      );
      const preferred =
        candidates.find((c) => hasExplicitFtKw(c)) ??
        candidates.find(
          (c) =>
            resolveBaseArchetypeModelId(catalog, c) === "md_jabireanalchemist"
        ) ??
        candidates[0];
      if (preferred) tryAddPair(hom, preferred);
    }
  }

  // 6. Base New Antioch / Prussia Warband Fireteams & Assassins of Alamut `Killing Squad`
  if (budget.warbandCap > 0 || budget.killingSquadCap > 0) {
    const ftTagged = profiles.filter(
      (p) =>
        !paired.has(p.id) &&
        hasExplicitFtKw(p) &&
        !unitIsRedBrigadeTrenchDog(p, catalog) &&
        !unitIsTrenchCompanion(p, catalog) &&
        !getEffectiveKeywordsForPairing(undefined, catalog, factionId, p).has("MERCENARY")
    );
    for (let i = 0; i + 1 < ftTagged.length; i += 2) {
      tryAddPair(ftTagged[i], ftTagged[i + 1]);
    }
  }

  return pairs;
}

/* ============================================================================
 * Live In-Match Joint Activation Eligibility, Non-Risky Rolls & Concentrated Attack
 * ========================================================================== */

function findUnitInState(
  state: MatchState,
  unitId: string
): { profile: UnitProfile; uState: UnitState } | null {
  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  const uState = profile ? state.units[profile.id] : undefined;
  return profile && uState ? { profile, uState } : null;
}

function isUnitLockedByMorpheanMindLocal(
  state: MatchState,
  unitId: string
): boolean {
  const init = state.scenarioState?.initiative;
  if (!init?.morpheanMindLockedUnitId) return false;
  if (init.morpheanMindLockedUnitId !== unitId) return false;
  const prof =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  if (!prof) return false;
  return !state.scenarioState?.sideFirstActivationTaken?.[prof.side];
}

/**
 * Resolves a unit's pre-paired `FIRETEAM` partner ID (if any).
 * Respects explicit `fireteamPartnerId` / `fireteamId` first, with a safe
 * backwards-compatible fallback for ad-hoc test states that only tag 2 units
 * with the `"FIRETEAM"` keyword.
 */
export function resolveUnitFireteamPartnerId(
  state: MatchState,
  catalog: RulesetCatalog,
  unitId: string
): { partnerId: string; kind: FireteamPairKind } | null {
  const found = findUnitInState(state, unitId);
  if (!found) return null;
  const { profile, uState } = found;
  const sideProfiles = state.rosters[profile.side].profiles;
  const factionId = state.rosters[profile.side].faction ?? profile.factionId;

  const explicitPartnerId = uState.fireteamPartnerId ?? profile.fireteamPartnerId;
  if (explicitPartnerId && explicitPartnerId !== unitId) {
    const partnerProf = sideProfiles.find((p) => p.id === explicitPartnerId);
    if (partnerProf) {
      const explicitKind = (uState.fireteamKind ??
        profile.fireteamKind) as FireteamPairKind | undefined;
      const inferredKind =
        explicitKind ??
        evaluatePairEligibility(profile, partnerProf, catalog, factionId, state)
          .kind ??
        "warband";
      return { partnerId: partnerProf.id, kind: inferredKind };
    }
  }

  const explicitFtId = uState.fireteamId ?? profile.fireteamId;
  if (explicitFtId) {
    const mate = sideProfiles.find(
      (p) =>
        p.id !== unitId &&
        (state.units[p.id]?.fireteamId ?? p.fireteamId) === explicitFtId
    );
    if (mate) {
      const explicitKind = (uState.fireteamKind ??
        profile.fireteamKind) as FireteamPairKind | undefined;
      const inferredKind =
        explicitKind ??
        evaluatePairEligibility(profile, mate, catalog, factionId, state).kind ??
        "warband";
      return { partnerId: mate.id, kind: inferredKind };
    }
  }

  return null;
}

/**
 * Lists all legally available simultaneous joint-activation partners for `unitId`
 * right now (both its pre-paired `FIRETEAM` partner under Rules 1–6 and any
 * adjacent `<= 1.0"` unactivated `Mendelist Ammo Monk` under Rule 7 `Faithful Followers`).
 */
export function listEligibleJointActivationPartners(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): EligibleJointPartnerSpec[] {
  const found = findUnitInState(state, unitId);
  if (!found) return [];
  const { profile, uState } = found;
  if (!isUnitAliveOnBoard(uState, ruleset.statusFlags)) return [];

  const catalog = ruleset.catalog;
  const sideProfiles = state.rosters[profile.side].profiles;
  const factionId = state.rosters[profile.side].faction ?? profile.factionId;
  const results: EligibleJointPartnerSpec[] = [];
  const addedIds = new Set<string>();

  const isPartnerReady = (partnerProf: UnitProfile): UnitState | null => {
    if (partnerProf.id === unitId || partnerProf.side !== profile.side) return null;
    const pu = state.units[partnerProf.id];
    if (!isUnitAliveOnBoard(pu, ruleset.statusFlags)) return null;
    if (pu.flags.includes("activated")) return null;
    if (isUnitLockedByMorpheanMindLocal(state, partnerProf.id)) return null;
    return pu;
  };

  // 1. Explicit pre-paired FIRETEAM partner (Rules 1–6)
  const explicitPair = resolveUnitFireteamPartnerId(state, catalog, unitId);
  if (explicitPair) {
    const partnerProf = sideProfiles.find((p) => p.id === explicitPair.partnerId);
    const pu = partnerProf ? isPartnerReady(partnerProf) : null;
    if (partnerProf && pu) {
      const kwsSelf = getEffectiveKeywordsForPairing(state, catalog, factionId, profile);
      const kwsPartner = getEffectiveKeywordsForPairing(state, catalog, factionId, partnerProf);
      const isPlutocracy =
        explicitPair.kind === "plutocracy" ||
        (unitHasPlutocracySkill(profile) && !kwsPartner.has("ELITE")) ||
        (unitHasPlutocracySkill(partnerProf) && !kwsSelf.has("ELITE"));
      const ruleLabel = isPlutocracy
        ? "Plutocracy Fireteam"
        : `${formatFireteamPairKindLabel(explicitPair.kind, factionId)}`;
      const ftTag = formatFireteamShortTag(
        uState.fireteamId ?? profile.fireteamId,
        explicitPair.kind
      );
      results.push({
        partnerId: partnerProf.id,
        code: partnerProf.code,
        name: partnerProf.name,
        kind: isPlutocracy ? "plutocracy" : explicitPair.kind,
        endPolicy: "shared",
        nonRiskyJointRolls: isPlutocracy,
        ruleLabel,
        badgeLabel: ftTag ? `🔗 ${ftTag}` : "🔗 FT",
      });
      addedIds.add(partnerProf.id);
    }
  } else {
    // Backwards-compatible fallback: if a test/sandbox unit has `FIRETEAM` keyword without explicit `fireteamId`
    const selfKws = getEffectiveKeywordsForPairing(state, catalog, factionId, profile);
    if (selfKws.has("FIRETEAM")) {
      for (const partnerProf of sideProfiles) {
        if (addedIds.has(partnerProf.id)) continue;
        const pu = isPartnerReady(partnerProf);
        if (!pu) continue;
        // Skip models explicitly paired to someone else
        const pExplicit = resolveUnitFireteamPartnerId(state, catalog, partnerProf.id);
        if (pExplicit && pExplicit.partnerId !== unitId) continue;
        const pKws = getEffectiveKeywordsForPairing(state, catalog, factionId, partnerProf);
        if (!pKws.has("FIRETEAM")) continue;
        const elig = evaluatePairEligibility(profile, partnerProf, catalog, factionId, state);
        const kind: FireteamPairKind = elig.kind ?? "warband";
        const isPlutocracy =
          kind === "plutocracy" ||
          (unitHasPlutocracySkill(profile) && !pKws.has("ELITE")) ||
          (unitHasPlutocracySkill(partnerProf) && !selfKws.has("ELITE"));
        results.push({
          partnerId: partnerProf.id,
          code: partnerProf.code,
          name: partnerProf.name,
          kind: isPlutocracy ? "plutocracy" : kind,
          endPolicy: "shared",
          nonRiskyJointRolls: isPlutocracy,
          ruleLabel: isPlutocracy
            ? "Plutocracy Fireteam"
            : formatFireteamPairKindLabel(kind, factionId),
          badgeLabel: "🔗 FT",
        });
        addedIds.add(partnerProf.id);
      }
    }
  }

  // 2. Dynamic `Mendelist Ammo Monk` `Faithful Followers` (Rule 7, Mercenaries p. 7)
  // No pre-game pairing required, no FIRETEAM keyword granted, <= 1.0" base-edge, independent_carry_on!
  const selfIsMonk = unitIsMendelistAmmoMonk(profile, catalog);
  for (const partnerProf of sideProfiles) {
    if (addedIds.has(partnerProf.id)) continue;
    const pu = isPartnerReady(partnerProf);
    if (!pu) continue;
    const partnerIsMonk = unitIsMendelistAmmoMonk(partnerProf, catalog);
    if (selfIsMonk === partnerIsMonk) continue; // exactly one must be the Ammo Monk
    const gap = measureBaseEdgeDistanceInches(profile, uState, partnerProf, pu);
    if (gap <= 1.0 + 1e-4) {
      results.push({
        partnerId: partnerProf.id,
        code: partnerProf.code,
        name: partnerProf.name,
        kind: "faithful_followers",
        endPolicy: "independent_carry_on",
        nonRiskyJointRolls: false,
        ruleLabel: "Faithful Followers",
        badgeLabel: "🙏 Faithful Followers",
      });
      addedIds.add(partnerProf.id);
    }
  }

  return results;
}

/**
 * Single-source validator for starting or attaching a simultaneous joint activation
 * between `unitId` and `partnerId`.
 */
export function validateJointActivationPair(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  partnerId: string
): { ok: true; spec: EligibleJointPartnerSpec } | { ok: false; reason: string } {
  if (!partnerId || partnerId === unitId) {
    return { ok: false, reason: "Joint activation requires two distinct friendly models." };
  }
  const actor = findUnitInState(state, unitId);
  const partner = findUnitInState(state, partnerId);
  if (!actor || !partner) {
    return { ok: false, reason: "Joint activation partner is not on the battlefield." };
  }
  if (actor.profile.side !== partner.profile.side) {
    return { ok: false, reason: "Joint activation partner must be on the same side." };
  }
  if (
    isUnitNonBlocking(partner.uState, ruleset.statusFlags) ||
    partner.uState.flags.includes("activated")
  ) {
    return { ok: false, reason: `[${partner.profile.code}] is not available to activate.` };
  }
  if (isUnitLockedByMorpheanMindLocal(state, partnerId)) {
    return { ok: false, reason: `[${partner.profile.code}] is locked by Morphean Mind.` };
  }

  const eligible = listEligibleJointActivationPartners(state, ruleset, unitId);
  const match = eligible.find((e) => e.partnerId === partnerId);
  if (match) {
    return { ok: true, spec: match };
  }

  // In pure free-form Sandbox (no scenarioState), allow arbitrary same-side joint activation testing
  if (!state.scenarioState) {
    return {
      ok: true,
      spec: {
        partnerId,
        code: partner.profile.code,
        name: partner.profile.name,
        kind: "warband",
        endPolicy: "shared",
        nonRiskyJointRolls: false,
        ruleLabel: "Fireteam",
        badgeLabel: "🔗 FT",
      },
    };
  }

  // Helpful rejection reason
  const oneIsMonk =
    unitIsMendelistAmmoMonk(actor.profile, ruleset.catalog) !==
    unitIsMendelistAmmoMonk(partner.profile, ruleset.catalog);
  if (oneIsMonk) {
    return {
      ok: false,
      reason: `Faithful Followers requires [${partner.profile.code}] to be within 1" of [${actor.profile.code}].`,
    };
  }

  return {
    ok: false,
    reason: `[${actor.profile.code}] and [${partner.profile.code}] are not paired in the same Fireteam.`,
  };
}

/**
 * Bank of Mammon `Plutocracy` (Rulebook p. 46):
 * Returns `true` STRICTLY when `unitId` is currently taking a simultaneous joint
 * activation with `nonRiskyJointRolls === true` (NEVER during a solo activation!).
 */
export function isActiveJointActivationNonRisky(
  state: MatchState,
  unitId: string
): boolean {
  const joint = state.jointActivation;
  if (!joint || !joint.nonRiskyJointRolls || !state.activeActivation) {
    return false;
  }
  return joint.unitIds.includes(unitId);
}

/**
 * Returns the other partner's ID during an active simultaneous joint activation
 * (even if `fireteamPartnerId` was cleared on `independent_carry_on`, falls back to `jointActivation`).
 */
export function getActiveJointPartnerId(
  state: MatchState,
  unitId: string
): string | null {
  const act = state.activeActivation;
  if (act && act.unitId === unitId && act.fireteamPartnerId) {
    return act.fireteamPartnerId;
  }
  const joint = state.jointActivation;
  if (joint && joint.unitIds.includes(unitId)) {
    return joint.unitIds[0] === unitId ? joint.unitIds[1] : joint.unitIds[0];
  }
  return null;
}

/**
 * Returns `true` if `partnerId` inflicted at least 1 hit on `targetId` earlier
 * during the current simultaneous joint activation.
 */
export function didJointPartnerHitTargetEarlier(
  state: MatchState,
  attackerId: string,
  targetId: string
): boolean {
  const act = state.activeActivation;
  if (!act || act.unitId !== attackerId) return false;
  const partnerId = getActiveJointPartnerId(state, attackerId);
  if (!partnerId) return false;
  if (
    state.jointActivation?.hitsInflictedByUnitId[partnerId]?.includes(targetId)
  ) {
    return true;
  }
  return (act.jointHitTargetIds ?? []).includes(`${partnerId}:${targetId}`);
}

/**
 * Single-source `Concentrated Attack` evaluator (NA Compendium p. 6, Prussia p. 11,
 * Red Brigade p. 8, Mercenaries pp. 5 & 12, Rulebook pp. 22 & 74):
 *
 * Returns `true` when:
 * 1. `attackerProfile` is currently acting in a simultaneous `FIRETEAM` (`endPolicy === "shared"`,
 *    NOT `Faithful Followers`),
 * 2. Its co-activating partner already hit `targetId` earlier in this same joint Activation,
 * 3. `target` is standing (`!targetIsDown`),
 * 4. `attackerProfile` has `FIRETEAM`, does NOT have `MERCENARY` (so `Mamluk Faris` cannot
 *    use `Concentrated Attack`, while its New Antioch `ELITE` partner CAN), and belongs to
 *    a `NEW ANTIOCH` force / carries the `NEW ANTIOCH` Faction Keyword (including Red Brigade
 *    Trench Dogs and `Trench Companion` via `Fierce Loyalty` in New Antioch warbands).
 */
export function canUnitUseConcentratedAttack(input: {
  state: MatchState;
  catalog: RulesetCatalog;
  attackerProfile: UnitProfile;
  targetId: string;
  targetIsDown: boolean;
}): boolean {
  const { state, catalog, attackerProfile, targetId, targetIsDown } = input;
  if (targetIsDown) return false;
  const act = state.activeActivation;
  if (!act || act.unitId !== attackerProfile.id) return false;
  if (state.jointActivation && state.jointActivation.endPolicy !== "shared") {
    return false;
  }
  if (!didJointPartnerHitTargetEarlier(state, attackerProfile.id, targetId)) {
    return false;
  }
  const attackerFactionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
    attackerProfile
  );
  const attackerKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    attackerFactionId,
    attackerProfile
  );
  if (!attackerKws.has("FIRETEAM")) return false;
  if (attackerKws.has("MERCENARY")) return false;
  return (
    attackerKws.has("NEW ANTIOCH") ||
    factionInheritsFrom(catalog, attackerFactionId, NEW_ANTIOCH_FACTION_IDS.base)
  );
}

/**
 * Additional Patron Skill Bloodbath Marker discounts (Rulebook pp. 45, 49) that
 * stack with `Concentrated Attack` / `Martyrdom Pills` down to the Rulebook p. 22
 * 2-Marker minimum floor (`getBloodbathMarkerCost` clamps at `Math.max(2, ...)`).
 */
export function getPatronBloodbathDiscount(input: {
  attackerProfile: UnitProfile;
  targetState: UnitState;
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
}): number {
  let discount = 0;
  if (
    input.isRangedAttack &&
    profileHasAnyToken(input.attackerProfile, ["sk_sniperschool"], ["sniper school"])
  ) {
    discount += 1;
  }
  if (
    input.isMeleeAttack &&
    profileHasAnyToken(
      input.attackerProfile,
      ["sk_specialassaulttraining"],
      ["special assault training"]
    )
  ) {
    discount += 1;
  }
  if (
    input.isMeleeAttack &&
    (input.targetState.markers.infection ?? 0) > 0 &&
    profileHasAnyToken(
      input.attackerProfile,
      ["sk_feastondisease"],
      ["feast on disease"]
    )
  ) {
    discount += 1;
  }
  return discount;
}
