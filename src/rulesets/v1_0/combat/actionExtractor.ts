import {
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../../../engine/geometry";
import type {
  CombatActionMenuGroup,
  CombatActionMode,
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  canCastDistinctSpell,
  countActivationActionsTaken,
  getEngagedOpposingUnits,
  getFriendlyTortureTargets,
  getTemporalAssassinActivationState,
  hasAttackableScenarioMarkerInMelee,
  listUnitKnownSpells,
  planFrontlineFirstSinDeductions,
  unitHasShroudOfBalak,
  unitHasSlothful,
} from "../activationRules";
import {
  hasBrandOfMolochFreeSpell,
  resolveEffectiveGoeticSpellCost,
} from "../goeticRules";
import {
  resolveCatalogModel,
} from "../index";
import {
  computeUnitWeregildAndStats,
  resolveBaseArchetypeModelId,
  resolveEffectiveEquipmentProfile,
  resolveMergedFactionArmouryEntries,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import {
  unitHasApollyonsEmber,
  unitHasChampion,
  unitHasTrampleAction,
} from "../passiveModifiers";
import {
  isHerodicHammerWeapon,
  isLyingKnifeWeapon,
  unitHasActiveUsurpersSawWire,
  unitHasAnnihilator,
  unitHasHellfireSpit,
  unitIsWrathPitLocust,
} from "../factions/courtPassives";
import {
  collectBlackGrailExtraMeleeKeywords,
  isParasiteGrenadesWeapon,
  resolveBlackGrailInnateMeleeProfile,
  unitHasCrushingBlows,
} from "../factions/blackGrailPassives";
import {
  getHomunculusAdditionalArmShootUsage,
  isMartialProwessGreatSword,
  isMartialProwessJezzail,
  resolveIronSultanateInnateMeleeProfile,
  resolveUnboundSultanateJezzailAmmoId,
  unitHasHomunculusAdditionalArmMultiFight,
  unitHasHomunculusAdditionalArmMultiShoot,
  unitHasMartialProwess,
} from "../factions/ironSultanatePassives";
import {
  getPrussiaGrenadeRangeBonus,
  isAtonementBellWeapon,
  resolveNewAntiochInnateMeleeProfile,
  unitCannotFireEquippedGrenades,
  unitHasAssaultDrill,
  unitHasBattlefieldDemolition,
  unitHasGunslinger,
  unitHasReiverLegacy,
} from "../factions/newAntiochPassives";
import { isTartarusClawsWeapon } from "../factions/hereticLegionPassives";
import {
  evaluatePuntGunOverchargeEligibility,
  getTrenchMortarMinRangeInches,
  isAutocannonWeapon,
  isGasCenserWeapon,
  isPuntGunWeapon,
  unitHasFeebleFlailingInfo,
  unitHasWhipOfGod,
} from "../factions/trenchPilgrimsPassives";
import {
  getActiveAmmoSacrament,
  isTenderiserMaulWeapon,
  isVengefulScriptureWeapon,
  isVivisectorWeapon,
  resolveMercenaryInnateMeleeProfile,
  unitIsUnarmedAmmoMonk,
  weaponEligibleForCartridgeOfHisWrath,
} from "../factions/mercenariesPassives";
import {
  findUnitProfile,
  resolveAmmunitionConferredKeyword,
  type ParsedWeaponKeywords,
  parseWeaponKeywords,
} from "./keywordsAndArmour";

/* ============================================================================
 * Unit Combat Action Extractor (Shoot, Fight, Free Strike, Torture, Goetic Spells)
 * ========================================================================== */

export interface AppliedAmmunitionInfo {
  ammoId: string;
  chipLabel: string;
  conferredKeyword: string;
  addedActionDiceMod: number;
  addedArmourPiercing: number;
  addedFire: boolean;
  addedCritical: boolean;
}

export interface UnitCombatActionOption {
  actionKey: string;
  actionMode: CombatActionMode;
  sourceId: string;
  slotKey: string;
  label: string;
  shortLabel: string;
  /** Equipment or ability name granting a non-weapon / special combat action (rendered as `via <sourceLabel>`). */
  sourceLabel?: string;
  category: "ranged" | "melee" | "grenade" | "spell" | "torture" | "unarmed";
  isRangedAttack: boolean;
  isMeleeAttack: boolean;
  isPistolInMelee: boolean;
  isGrenade: boolean;
  isOffHand: boolean;
  rangeInches: number | "melee";
  rangeDisplay: string;
  requiresLoS: boolean;
  allowGroundPointTarget: boolean;
  rollKind: "2d6" | "auto_success" | "no_roll";
  keywords: string[];
  parsed: ParsedWeaponKeywords;
  /** Explicit AMMUNITION item attribution when a bound/auto-resolved ammo modifies this weapon. */
  appliedAmmo?: AppliedAmmunitionInfo | null;
  rulesText: string;
  /** Multi-attack / multi-target traits */
  subAttackCount: number;
  focusedFireSameTargetOnly: boolean;
  automaticSpreadInches: number | null;
  maxTargetsCount: number;
  /** Special weapon / spell flags */
  sinCostFixed?: number;
  sinCostMin?: number;
  sinCostMax?: number;
  canExcruciate?: boolean;
  canPuntGunOvercharge?: boolean;
  puntGunOverchargeEligible?: boolean;
  puntGunOverchargeReason?: string | null;
  canAutocannonFullAuto?: boolean;
  isGasCenserCloud?: boolean;
  minRangeInches?: number;
  isBowOfLethe?: boolean;
  isOphidianRifle?: boolean;
  isHeadtaker?: boolean;
  isDesidianMatchlock?: boolean;
  isHeavyShotgun?: boolean;
  isTormentorChain?: boolean;
  isTortureInstrument?: boolean;
  isDemonicAuraGrenade?: boolean;
  isInfernalBomb?: boolean;
  isMuradBombard?: boolean;
  isIncendiaryGrenade?: boolean;
  isSniperRifle?: boolean;
  isMisericordia?: boolean;
  isAntiTankHammer?: boolean;
  isIronMaidenFlail?: boolean;
  isNaamahriteScourge?: boolean;
  isHerodicHammer?: boolean;
  isLyingKnife?: boolean;
  isUsurpersSawWire?: boolean;
  isPressDownFollowUp?: boolean;
  isLanceOfAsmoday?: boolean;
  isSilencedPistol?: boolean;
  isSubmachineGun?: boolean;
  isBurningInferno?: boolean;
  isRainingBlood?: boolean;
  isDispassionateGaze?: boolean;
  isCharmOfAcedia?: boolean;
  isLightOfSamael?: boolean;
  isFoolsReward?: boolean;
  /** True when `Brand of Moloch` (`Infanticide ACTION`) waives this spell's fuel cost (forcing max tier on variable spells). */
  freeByBrandOfMoloch?: boolean;
  isSatchelCharge?: boolean;
  isRocketPropelledGrenade?: boolean;
  isSultanateGrandCannon?: boolean;
  isVomitus?: boolean;
  isVisceraCannon?: boolean;
  isCrushingBlows?: boolean;
  isTrampleAction?: boolean;
  isVengefulScripture?: boolean;
  isVivisector?: boolean;
  isTenderiserMaul?: boolean;
  isNecroticGaze?: boolean;
  isIronFists?: boolean;
  isAtonementBell?: boolean;
  isParasiteGrenades?: boolean;
  isTartarusClaws?: boolean;
  /** True when Campaign Skill `Champion` (Rulebook p. 56) granted `CLEAVE 2` to this Melee Weapon (-1D on 2nd swing). */
  championGrantedCleave?: boolean;
  /** Availability within current activation */
  enabled: boolean;
  disabledReason: string | null;
}

export function planDefaultSinDeductions(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId: string,
  sinNeeded: number,
  opts?: { excludePrimaryTargetId?: string | null }
): {
  totalAvailable: number;
  canAfford: boolean;
  deductions: { unitId: string; amount: number; markerId?: "sin" | "blood" }[];
} {
  const plan = planFrontlineFirstSinDeductions(
    state,
    ruleset,
    side,
    casterId,
    sinNeeded,
    opts
  );
  return {
    totalAvailable: plan.totalAvailable,
    canAfford: plan.canAfford,
    deductions: plan.deductions,
  };
}

/**
 * Filters a unit's extracted combat actions strictly for the active menu group:
 * - `"shoot"`: Ranged Shoot actions ONLY (never `torture`, `fight`, or `spell`)
 * - `"fight"`: Melee Fight actions ONLY (`Torture ACTION` is a distinct named `ACTION` under `★ Actions`)
 * - `"free_strike"`: Free Strike actions ONLY
 * - `"spell"`: Cast Spell actions ONLY
 * - `"all"`: All actions (Sandbox / generic Attack)
 */
export function filterCombatActionsForMenuGroup(
  actions: readonly UnitCombatActionOption[],
  menuGroup: CombatActionMenuGroup
): UnitCombatActionOption[] {
  switch (menuGroup) {
    case "shoot":
      return actions.filter((a) => a.actionMode === "shoot");
    case "fight":
      return actions.filter((a) => a.actionMode === "fight" && !a.isTrampleAction);
    case "free_strike":
      return actions.filter((a) => a.actionMode === "free_strike");
    case "spell":
      return actions.filter((a) => a.actionMode === "spell");
    case "all":
    default:
      return [...actions];
  }
}

function isUnitTouchingFriendlyModel(
  state: MatchState,
  ruleset: RulesetConstants,
  unitProfile: UnitProfile,
  unitState: UnitState
): boolean {
  for (const f of state.rosters[unitProfile.side].profiles) {
    if (f.id === unitProfile.id) continue;
    const fs = state.units[f.id];
    if (!fs || isUnitNonBlocking(fs, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(
      {
        center: { x: unitState.x, y: unitState.y },
        rot: unitState.rot,
        base: unitProfile.base,
      },
      { center: { x: fs.x, y: fs.y }, rot: fs.rot, base: f.base }
    );
    const g3 = measureBaseEdgeGap3D(g2.gap2D, unitState.z, fs.z);
    if (g3 <= 0.08) return true;
  }
  return false;
}

export function buildStateWithPendingSinDeltas(
  state: MatchState,
  ruleset: RulesetConstants,
  deltaMap: ReadonlyMap<string, { markerDeltas: Record<string, number> }>
): MatchState {
  const maxSin = ruleset.markerTypes.find((m) => m.id === "sin")?.max ?? 6;
  let changed = false;
  const nextUnits: Record<string, UnitState> = { ...state.units };
  for (const [uid, delta] of deltaMap.entries()) {
    const dSin = delta.markerDeltas.sin ?? 0;
    if (!dSin || !nextUnits[uid]) continue;
    const cur = nextUnits[uid].markers.sin ?? 0;
    const nextSin = Math.max(0, Math.min(maxSin, Math.round(cur + dSin)));
    const nextMarkers = { ...nextUnits[uid].markers };
    if (nextSin <= 0) delete nextMarkers.sin;
    else nextMarkers.sin = nextSin;
    nextUnits[uid] = {
      ...nextUnits[uid],
      markers: nextMarkers,
    };
    changed = true;
  }
  return changed ? { ...state, units: nextUnits } : state;
}

export const AUTO_SEQ_TRIGGER_PREFIX = "auto_seq:";

export interface ActiveAutomaticSequenceState {
  actionKey: string;
  nextSubAttackIndex: number;
  subAttackTotal: number;
  previousTargetUnitId: string | null;
  previousTargetPos: { x: number; y: number; z: number } | null;
}

/**
 * Parses an ongoing `AUTOMATIC N` multi-shot ranged continuation token stored inside
 * existing `ActiveActivationState.appliedTriggers` (`0` new `MatchState` fields).
 * Format: `auto_seq:<actionKey>|<nextSubIdx>|<subTotal>|<prevTargetId>|<x>|<y>|<z>`.
 */
export function parseActiveAutomaticSequence(
  appliedTriggers?: readonly string[] | null
): ActiveAutomaticSequenceState | null {
  if (!appliedTriggers || appliedTriggers.length === 0) return null;
  for (let i = appliedTriggers.length - 1; i >= 0; i--) {
    const raw = appliedTriggers[i];
    if (!raw || !raw.startsWith(AUTO_SEQ_TRIGGER_PREFIX)) continue;
    const parts = raw.slice(AUTO_SEQ_TRIGGER_PREFIX.length).split("|");
    const actionKey = parts[0] ?? "";
    const nextSubAttackIndex = Number.parseInt(parts[1] ?? "", 10);
    const subAttackTotal = Number.parseInt(parts[2] ?? "", 10);
    if (
      !actionKey ||
      !Number.isFinite(nextSubAttackIndex) ||
      !Number.isFinite(subAttackTotal) ||
      nextSubAttackIndex < 2 ||
      nextSubAttackIndex > subAttackTotal
    ) {
      continue;
    }
    const prevId = parts[3] ? parts[3] : null;
    const px = Number.parseFloat(parts[4] ?? "");
    const py = Number.parseFloat(parts[5] ?? "");
    const pz = Number.parseFloat(parts[6] ?? "");
    const previousTargetPos =
      Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)
        ? { x: px, y: py, z: pz }
        : null;
    return {
      actionKey,
      nextSubAttackIndex,
      subAttackTotal,
      previousTargetUnitId: prevId,
      previousTargetPos,
    };
  }
  return null;
}

export function formatActiveAutomaticSequenceTrigger(
  seq: ActiveAutomaticSequenceState
): string {
  const posPart = seq.previousTargetPos
    ? `${seq.previousTargetPos.x.toFixed(2)}|${seq.previousTargetPos.y.toFixed(2)}|${seq.previousTargetPos.z.toFixed(2)}`
    : "||";
  return `${AUTO_SEQ_TRIGGER_PREFIX}${seq.actionKey}|${seq.nextSubAttackIndex}|${seq.subAttackTotal}|${seq.previousTargetUnitId ?? ""}|${posPart}`;
}

export function clearAutomaticSequenceTriggers(appliedTriggers: string[]): void {
  for (let i = appliedTriggers.length - 1; i >= 0; i--) {
    if (appliedTriggers[i]?.startsWith(AUTO_SEQ_TRIGGER_PREFIX)) {
      appliedTriggers.splice(i, 1);
    }
  }
}

export function extractUnitCombatActions(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: {
    freeStrikeOnly?: boolean;
    ignoreActivationLocks?: boolean;
    /** Keeps an ongoing AUTOMATIC / CLEAVE weapon enabled across sub-attacks 2..N */
    activeSequenceActionKey?: string;
  }
): UnitCombatActionOption[] {
  const profile = findUnitProfile(state, unitId);
  const uState = state.units[unitId];
  if (!profile || !uState || isUnitNonBlocking(uState, ruleset.statusFlags)) {
    return [];
  }

  const { catalog } = ruleset;
  // Mendelist Ammo Monk (Mercenaries p. 7): carries no weapons and cannot attack or make Free Strikes
  if (unitIsUnarmedAmmoMonk(profile, catalog)) {
    return [];
  }
  const factionId = resolveUnitEffectiveFactionId(state, catalog, profile);
  const metrics = computeUnitWeregildAndStats({
    state,
    ruleset,
    factionId,
    profile,
  });
  const unitKws = new Set(metrics.keywords);
  const baseModelId = resolveBaseArchetypeModelId(catalog, profile);
  const isSaint = unitHasAnnihilator(profile, catalog);
  const hasStrong = unitKws.has("STRONG") || unitKws.has("NEGATE HEAVY");

  const act =
    state.activeActivation?.unitId === unitId ? state.activeActivation : null;
  const refereeOverride = Boolean(
    opts?.ignoreActivationLocks || act?.refereeOverride
  );
  const freeStrikeOnly = Boolean(opts?.freeStrikeOnly);
  const isSlothful = unitHasSlothful(state, catalog, profile);
  const slothfulCapReached = Boolean(
    !refereeOverride &&
      act &&
      isSlothful &&
      countActivationActionsTaken(act) >= 2
  );
  const slothfulCapReason =
    "Slothful: Yoke Fiend cannot take more than 2 ACTIONS per Activation.";

  const engagedEnemies = getEngagedOpposingUnits(state, ruleset, unitId);
  const isEngaged = engagedEnemies.length > 0;
  const hasMeleeMarkerTarget = hasAttackableScenarioMarkerInMelee(
    state,
    ruleset,
    unitId
  );

  // Gather active equipment instances (starter innate + loadout.equipment)
  const mergedArm = resolveMergedFactionArmouryEntries(catalog, factionId);
  const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));
  const catModel = resolveCatalogModel(catalog, profile.modelId);

  interface EquippedInstance {
    slotKey: string;
    eqId: string;
    name: string;
    category: string;
    rangeInches: number | "melee" | null;
    rangeLabel: string;
    meleeCapable: boolean;
    keywords: string[];
    rulesText: string;
  }

  const equipped: EquippedInstance[] = [];
  const seenInnate = new Set<string>();

  const chargedThisActivation = Boolean(
    act &&
      act.unitId === unitId &&
      act.movementSlot === "charge" &&
      act.chargeSucceeded !== false
  );
  const bgInnateMelee = resolveBlackGrailInnateMeleeProfile(
    profile,
    catalog,
    chargedThisActivation
  );
  const sultanInnateMelee = resolveIronSultanateInnateMeleeProfile(
    profile,
    catalog
  );
  const newAntiochInnateMelee = resolveNewAntiochInnateMeleeProfile(
    profile,
    catalog
  );

  const hasRealMeleeWeapon = (profile.loadout?.equipment ?? []).some((ref) => {
    const lid = ref.id.trim().toLowerCase();
    if (lid === "eq_unarmed_nopenalty") return false;
    const eq = catalog.equipment[lid];
    return Boolean(eq && (eq.category.toLowerCase() === "melee" || eq.meleeCapable));
  });

  for (let idx = 0; idx < (profile.loadout?.equipment ?? []).length; idx++) {
    const ref = profile.loadout!.equipment[idx];
    const lowId = ref.id.trim().toLowerCase();
    // Ignore synthetic Trench Companion unarmed stub on Pit Locust, bespoke Black Grail innate melee profiles,
    // or a Homunculus carrying real Melee Weapons (Compendium p. 25: cannot use Pummelling Blows if armed with Melee Weapons)
    if (
      lowId === "eq_unarmed_nopenalty" &&
      (baseModelId === "md_pitlocust" ||
        bgInnateMelee !== null ||
        newAntiochInnateMelee !== null ||
        (sultanInnateMelee !== null && hasRealMeleeWeapon))
    ) {
      continue;
    }
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      ref.id,
      armById.get(lowId),
      ref.name
    );
    if (!res) continue;
    if (res.isStarterInnate) seenInnate.add(res.eq.id.toLowerCase());
    const count = Math.max(1, Math.round(ref.count ?? 1));
    const copies = res.eq.category === "grenade" ? 1 : count;
    for (let c = 0; c < copies; c++) {
      equipped.push({
        slotKey: `${res.eq.id}#${idx}_${c}`,
        eqId: res.eq.id,
        name: copies > 1 ? `${res.eq.name} #${c + 1}` : res.eq.name,
        category: res.eq.category.toLowerCase(),
        rangeInches: res.eq.rangeInches,
        rangeLabel:
          res.eq.range ??
          (typeof res.eq.rangeInches === "number"
            ? `${res.eq.rangeInches}"`
            : "Melee"),
        meleeCapable: Boolean(
          res.eq.meleeCapable || res.eq.category.toLowerCase() === "melee"
        ),
        keywords: res.keywords,
        rulesText: res.eq.rulesText,
      });
    }
  }

  const isMethodiusAnchoriteSwapped =
    factionId === "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius" &&
    (resolveBaseArchetypeModelId(catalog, profile) === "md_anchoriteshrine" ||
      (profile.modelId?.trim().toLowerCase() ?? "") ===
        "md_anchoriteshrine_saintmethodius") &&
    equipped.some((e) => {
      const lid = e.eqId.toLowerCase();
      return (
        lid === "eq_antimaterielrifle" ||
        lid === "eq_autocannon" ||
        lid === "eq_gascenser" ||
        lid === "eq_heavyflamethrower" ||
        lid === "eq_puntgun" ||
        lid === "eq_trenchmortar"
      );
    });

  for (const innId of catModel?.innateEquipment ?? []) {
    if (seenInnate.has(innId.toLowerCase())) continue;
    if (isMethodiusAnchoriteSwapped && innId.toLowerCase() === "eq_catherinewheel") {
      continue;
    }
    const res = resolveEffectiveEquipmentProfile(
      catalog,
      factionId,
      profile,
      innId,
      armById.get(innId.toLowerCase())
    );
    if (!res) continue;
    equipped.push({
      slotKey: `${res.eq.id}#innate`,
      eqId: res.eq.id,
      name: res.eq.name,
      category: res.eq.category.toLowerCase(),
      rangeInches: res.eq.rangeInches,
      rangeLabel:
        res.eq.range ??
        (typeof res.eq.rangeInches === "number"
          ? `${res.eq.rangeInches}"`
          : "Melee"),
      meleeCapable: Boolean(
        res.eq.meleeCapable || res.eq.category.toLowerCase() === "melee"
      ),
      keywords: res.keywords,
      rulesText: res.eq.rulesText,
    });
  }

  const actions: UnitCombatActionOption[] = [];
  const boundAmmoMap = uState.boundAmmunition ?? {};

  // Martial Prowess (Mamluk Faris / Sipahi, Mercenaries p. 12):
  // Great Sword loses HEAVY; Jezzail gains ASSAULT and SHIELD COMBO.
  if (unitHasMartialProwess(profile, catalog)) {
    for (const item of equipped) {
      if (isMartialProwessGreatSword(item.eqId, item.name)) {
        item.keywords = item.keywords.filter(
          (k) => k.trim().toUpperCase() !== "HEAVY"
        );
      }
      if (isMartialProwessJezzail(item.eqId, item.name)) {
        if (!item.keywords.some((k) => k.trim().toUpperCase() === "ASSAULT")) {
          item.keywords = [...item.keywords, "ASSAULT"];
        }
        if (
          !item.keywords.some((k) => k.trim().toUpperCase() === "SHIELD COMBO")
        ) {
          item.keywords = [...item.keywords, "SHIELD COMBO"];
        }
      }
    }
  }

  // New Antioch / Alba / Combat Engineer HEAVY exemptions + Prussia Masters of the Grenade + Gunslinger:
  const hasAssaultDrillOrReiver =
    unitHasAssaultDrill(state, catalog, profile) ||
    unitHasReiverLegacy(state, catalog, profile);
  const hasBattlefieldDemo = unitHasBattlefieldDemolition(state, catalog, profile);
  const prussiaGrenadeBonus = getPrussiaGrenadeRangeBonus(state, catalog, profile);
  const hasGunslinger = unitHasGunslinger(profile, catalog);
  let ignoredOneMeleeHeavy = false;
  let ignoredOneSatchelHeavy = false;

  for (const item of equipped) {
    const lowItemId = item.eqId.toLowerCase();
    const isItemHeavy = item.keywords.some((k) => k.trim().toUpperCase() === "HEAVY");
    if (
      hasAssaultDrillOrReiver &&
      isItemHeavy &&
      !ignoredOneMeleeHeavy &&
      (item.meleeCapable || item.category === "melee")
    ) {
      item.keywords = item.keywords.filter(
        (k) => k.trim().toUpperCase() !== "HEAVY"
      );
      ignoredOneMeleeHeavy = true;
    }
    if (
      hasBattlefieldDemo &&
      isItemHeavy &&
      !ignoredOneSatchelHeavy &&
      lowItemId === "eq_satchelcharge"
    ) {
      item.keywords = item.keywords.filter(
        (k) => k.trim().toUpperCase() !== "HEAVY"
      );
      ignoredOneSatchelHeavy = true;
    }
    if (
      prussiaGrenadeBonus > 0 &&
      item.category === "grenade" &&
      typeof item.rangeInches === "number"
    ) {
      item.rangeInches += prussiaGrenadeBonus;
      item.rangeLabel = `${item.rangeInches}"`;
    }
    if (
      hasGunslinger &&
      item.keywords.some((k) => k.trim().toUpperCase() === "PISTOL")
    ) {
      if (!item.keywords.some((k) => k.trim().toUpperCase() === "ASSAULT")) {
        item.keywords = [...item.keywords, "ASSAULT"];
      }
      if (
        !item.keywords.some(
          (k) => k.trim().toUpperCase() === "IGNORE OFF-HAND WEAPON"
        )
      ) {
        item.keywords = [...item.keywords, "IGNORE OFF-HAND WEAPON"];
      }
    }
  }

  const getWeaponKeywordsWithBoundAmmo = (item: {
    slotKey: string;
    eqId: string;
    name: string;
    keywords: string[];
  }): {
    keywords: string[];
    ammoBadge: string | null;
    appliedAmmo: AppliedAmmunitionInfo | null;
  } => {
    const ammoId =
      boundAmmoMap[item.slotKey] ??
      boundAmmoMap[item.eqId] ??
      boundAmmoMap[item.eqId.toLowerCase()] ??
      resolveUnboundSultanateJezzailAmmoId(
        profile,
        uState,
        item.eqId,
        item.slotKey,
        catalog
      );
    if (!ammoId) {
      return { keywords: item.keywords, ammoBadge: null, appliedAmmo: null };
    }
    const conferred = resolveAmmunitionConferredKeyword(catalog, ammoId);
    if (!conferred) {
      return { keywords: item.keywords, ammoBadge: null, appliedAmmo: null };
    }
    const alreadyPresent = item.keywords.includes(conferred.keyword);
    const mergedKeywords = alreadyPresent
      ? item.keywords
      : [...item.keywords, conferred.keyword];
    const baseParsed = parseWeaponKeywords(item.keywords);
    const mergedParsed = parseWeaponKeywords(mergedKeywords);
    const appliedAmmo: AppliedAmmunitionInfo = {
      ammoId: conferred.ammoId,
      chipLabel: conferred.chipLabel,
      conferredKeyword: conferred.keyword,
      addedActionDiceMod: mergedParsed.actionDiceMod - baseParsed.actionDiceMod,
      addedArmourPiercing:
        mergedParsed.armourPiercingCount - baseParsed.armourPiercingCount,
      addedFire: !baseParsed.hasFire && mergedParsed.hasFire,
      addedCritical: !baseParsed.hasCritical && mergedParsed.hasCritical,
    };
    if (alreadyPresent) {
      return {
        keywords: item.keywords,
        ammoBadge: conferred.label,
        appliedAmmo,
      };
    }
    return {
      keywords: mergedKeywords,
      ammoBadge: `${conferred.label}: ${conferred.keyword}`,
      appliedAmmo,
    };
  };

  // -------------------------------------------------------------------------
  // 1. RANGED (`Shoot`) ACTIONS
  // -------------------------------------------------------------------------
  const isAutoHitNoRollRangedItem = (item: EquippedInstance): boolean => {
    const lid = item.eqId.toLowerCase();
    return (
      lid === "eq_vomitus" ||
      isGasCenserWeapon(lid) ||
      item.keywords.some((k) => k.trim().toUpperCase() === "FLAMETHROWER")
    );
  };
  if (
    !freeStrikeOnly &&
    (metrics.rangedDice !== null ||
      equipped.some(
        (item) =>
          typeof item.rangeInches === "number" &&
          isAutoHitNoRollRangedItem(item)
      ))
  ) {
    const rangedItems = equipped.filter(
      (item) =>
        typeof item.rangeInches === "number" &&
        (metrics.rangedDice !== null || isAutoHitNoRollRangedItem(item)) &&
        !(item.category === "grenade" && unitCannotFireEquippedGrenades(profile, catalog))
    );
    const hasAdditionalArmMultiShoot =
      unitHasHomunculusAdditionalArmMultiShoot(profile, catalog);
    const additionalArmShootUsage = hasAdditionalArmMultiShoot
      ? getHomunculusAdditionalArmShootUsage(
          state,
          unitId,
          rangedItems.map((it) => ({ slotKey: it.slotKey, name: it.name }))
        )
      : null;

    // Gunslinger (Rulebook p. 56; Red Brigade Lieutenant +5D): with 2 PISTOL weapons, may Shoot with both
    const pistolRangedSlots = hasGunslinger
      ? rangedItems.filter((it) =>
          it.keywords.some((k) => k.trim().toUpperCase() === "PISTOL")
        )
      : [];
    const gunslingerUsedPistolSlots = new Set<string>(
      (act?.appliedTriggers ?? [])
        .filter((t) => t.startsWith("gunslinger_pistol_shoot:"))
        .map((t) => t.slice("gunslinger_pistol_shoot:".length))
    );
    const gunslingerHasDualPistols = hasGunslinger && pistolRangedSlots.length >= 2;

    for (const item of rangedItems) {
      if (typeof item.rangeInches !== "number") continue;
      const lowId = item.eqId.toLowerCase();
      const withAmmo = getWeaponKeywordsWithBoundAmmo(item);
      const activeSacrament = getActiveAmmoSacrament(uState);
      const isRangedWeaponCategory = item.category === "ranged";
      const effectiveKeywords = [...withAmmo.keywords];
      let sacramentBadge: string | null = null;
      if (activeSacrament === "guided" && isRangedWeaponCategory) {
        if (!effectiveKeywords.some((k) => k.trim().toUpperCase() === "IGNORE COVER")) {
          effectiveKeywords.push("IGNORE COVER");
        }
        if (!effectiveKeywords.some((k) => k.trim().toUpperCase() === "IGNORE LONG RANGE")) {
          effectiveKeywords.push("IGNORE LONG RANGE");
        }
        sacramentBadge = "Guided Path";
      } else if (
        activeSacrament === "wrath" &&
        weaponEligibleForCartridgeOfHisWrath(effectiveKeywords, isRangedWeaponCategory)
      ) {
        effectiveKeywords.push('BLAST 2"');
        if (!effectiveKeywords.some((k) => k.trim().toUpperCase() === "SHRAPNEL")) {
          effectiveKeywords.push("SHRAPNEL");
        }
        sacramentBadge = 'Cartridge of Wrath (BLAST 2")';
      } else if (activeSacrament === "echo" && isRangedWeaponCategory) {
        sacramentBadge = "Echo of Word (+1 InjD)";
      }
      const parsed = parseWeaponKeywords(effectiveKeywords);
      const isGrenade = item.category === "grenade";
      const isFocusedFire =
        lowId === "eq_automaticrifle" ||
        /focused fire/i.test(item.rulesText);
      const canExcruciate =
        lowId === "eq_fiendboundgatlinggun" &&
        (hasStrong ||
          isUnitTouchingFriendlyModel(state, ruleset, profile, uState));
      const canPuntGunOvercharge = isPuntGunWeapon(lowId);
      const puntOverchargeCheck = canPuntGunOvercharge
        ? evaluatePuntGunOverchargeEligibility(state, ruleset, profile, uState)
        : null;
      const canAutocannonFullAuto = isAutocannonWeapon(lowId);
      const isGasCenserCloud = isGasCenserWeapon(lowId);
      const minRangeInches = getTrenchMortarMinRangeInches(lowId);

      const actionKey = `shoot:${item.slotKey}`;
      const isOngoingSequence = opts?.activeSequenceActionKey === actionKey;
      const smgSecondAvailable =
        lowId === "eq_submachinegun" &&
        (act?.appliedTriggers ?? []).includes("smg_first_burst_used") &&
        !(act?.appliedTriggers ?? []).includes("smg_second_burst_used");
      const additionalArmSlotAlreadyUsed = Boolean(
        additionalArmShootUsage?.usedSlotKeys.has(item.slotKey)
      );
      const additionalArmSecondAvailable = Boolean(
        hasAdditionalArmMultiShoot &&
          additionalArmShootUsage &&
          additionalArmShootUsage.usedCount < 2 &&
          !additionalArmSlotAlreadyUsed
      );
      const gunslingerSecondPistolAvailable = Boolean(
        gunslingerHasDualPistols &&
          parsed.hasPistol &&
          gunslingerUsedPistolSlots.size === 1 &&
          !gunslingerUsedPistolSlots.has(item.slotKey)
      );

      let enabled = true;
      let disabledReason: string | null = null;
      const isSatchelCharge = lowId === "eq_satchelcharge";
      const isRocketPropelledGrenade = lowId === "eq_rocketpropelledgrenade";
      const isSultanateGrandCannon =
        lowId === "eq_sultanategrandcannon" ||
        lowId === "eq_mobilesultanategrandcannon" ||
        /sultanate\s+grand\s+cannon/i.test(item.name);

      if (!act?.refereeOverride && isSatchelCharge && uState.flags.includes("satchel_charge_spent")) {
        enabled = false;
        disabledReason = "Satchel Charge has already been expended this match.";
      } else if (!act?.refereeOverride && isRocketPropelledGrenade && uState.flags.includes("rpg_spent")) {
        enabled = false;
        disabledReason =
          "Rocket-Propelled Grenade has already been expended this match.";
      } else if (!refereeOverride) {
        if (isEngaged && lowId !== "eq_vengefulscripture") {
          enabled = false;
          disabledReason = 'Cannot Shoot while engaged within 1" of an enemy.';
        } else if (act) {
          if (act.reloadEndPending || act.dashFailedEndPending) {
            enabled = false;
            disabledReason = "Activation has ended.";
          } else if (
            !isOngoingSequence &&
            act.shootUsed &&
            !smgSecondAvailable &&
            !additionalArmSecondAvailable &&
            !gunslingerSecondPistolAvailable
          ) {
            enabled = false;
            disabledReason = additionalArmSlotAlreadyUsed
              ? "This Ranged Weapon already fired during this Shoot ACTION (Additional Arm)."
              : hasAdditionalArmMultiShoot &&
                additionalArmShootUsage &&
                additionalArmShootUsage.usedCount >= 2
              ? "Shoot ACTION complete (Additional Arm 2/2 Ranged Weapons used)."
              : "Shoot ACTION already taken this Activation.";
          } else if (
            slothfulCapReached &&
            !isOngoingSequence &&
            !smgSecondAvailable &&
            !additionalArmSecondAvailable &&
            !gunslingerSecondPistolAvailable
          ) {
            enabled = false;
            disabledReason = slothfulCapReason;
          } else if (
            (act.movementSlot === "charge" || act.fightUsed) &&
            !parsed.hasAssault
          ) {
            enabled = false;
            disabledReason =
              "Requires ASSAULT to Shoot in the same Activation as Charge or Fight.";
          } else if (
            parsed.hasHeavy &&
            !hasStrong &&
            (act.movementSlot !== null || act.dashAttempted)
          ) {
            enabled = false;
            disabledReason =
              "HEAVY weapon cannot Shoot in the same Activation as moving/dashing (without STRONG).";
          }
        }
      }

      const labelBadges = [withAmmo.ammoBadge, sacramentBadge].filter(Boolean);
      actions.push({
        actionKey,
        actionMode: "shoot",
        sourceId: item.eqId,
        slotKey: item.slotKey,
        label:
          labelBadges.length > 0
            ? `${item.name} [${labelBadges.join(" • ")}] (${item.rangeInches}")`
            : `${item.name} (${item.rangeInches}")`,
        shortLabel: item.name,
        category: isGrenade ? "grenade" : "ranged",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade,
        isOffHand: false,
        rangeInches: item.rangeInches,
        rangeDisplay:
          minRangeInches > 0
            ? `${minRangeInches}"–${item.rangeInches}"`
            : isGasCenserCloud
            ? `${item.rangeInches}" Cloud (No LoS)`
            : `${item.rangeInches}"`,
        requiresLoS: !isGasCenserCloud,
        allowGroundPointTarget:
          !isGrenade &&
          !isGasCenserCloud &&
          (parsed.blastRadiusInches > 0 ||
            canPuntGunOvercharge ||
            lowId === "eq_vomitus"),
        rollKind: isGasCenserCloud
          ? "no_roll"
          : parsed.hasFlamethrower || lowId === "eq_vomitus"
          ? "auto_success"
          : "2d6",
        keywords: effectiveKeywords,
        parsed,
        ...(withAmmo.appliedAmmo ? { appliedAmmo: withAmmo.appliedAmmo } : {}),
        rulesText: item.rulesText,
        subAttackCount: parsed.automaticCount,
        focusedFireSameTargetOnly: isFocusedFire,
        automaticSpreadInches: parsed.automaticCount > 1 ? 6 : null,
        maxTargetsCount: 1,
        canExcruciate,
        canPuntGunOvercharge,
        puntGunOverchargeEligible: puntOverchargeCheck?.eligible,
        puntGunOverchargeReason: puntOverchargeCheck?.reason,
        canAutocannonFullAuto,
        isGasCenserCloud,
        ...(minRangeInches > 0 ? { minRangeInches } : {}),
        isBowOfLethe: lowId === "eq_bowoflethe",
        isOphidianRifle: lowId === "eq_ophidianrifle",
        isDesidianMatchlock: lowId === "eq_desidianmatchlock",
        isHeavyShotgun: lowId === "eq_heavyshotgun",
        isTormentorChain: lowId === "eq_tormentorchain",
        isDemonicAuraGrenade: lowId === "eq_demonicauragrenade",
        isInfernalBomb: lowId === "eq_infernalbomb",
        isMuradBombard: lowId === "eq_muradbombard",
        isIncendiaryGrenade: lowId === "eq_incendiarygrenades",
        isParasiteGrenades: isParasiteGrenadesWeapon(item.eqId, item.name),
        isSniperRifle: lowId === "eq_sniperrifle",
        isSilencedPistol: lowId === "eq_silencedpistol",
        isSubmachineGun: lowId === "eq_submachinegun",
        isLanceOfAsmoday: lowId === "eq_lanceofasmoday",
        isSatchelCharge,
        isRocketPropelledGrenade,
        isSultanateGrandCannon,
        isVomitus: lowId === "eq_vomitus",
        isVisceraCannon: lowId === "eq_visceracannon",
        isVengefulScripture: isVengefulScriptureWeapon(lowId, item.name),
        enabled,
        disabledReason,
      });
    }

    // Fix #3: Wrath Pit Locust purchased `Hellfire Spit` (`4"`, ASSAULT, FIRE, FLAMETHROWER at 2+ Sin)
    if (unitHasHellfireSpit(profile, catalog)) {
      const kws = ["ASSAULT", "FIRE", "FLAMETHROWER"];
      const parsed = parseWeaponKeywords(kws);
      const ownSin = uState.markers.sin ?? 0;
      let enabled = true;
      let disabledReason: string | null = null;

      const hfActionKey = "shoot:ab_hellfirespit";
      const hfOngoing = opts?.activeSequenceActionKey === hfActionKey;
      if (!refereeOverride) {
        if (ownSin < 2) {
          enabled = false;
          disabledReason = `Hellfire Spit requires 2+ SIN MARKERS next to this Pit Locust (has ${ownSin}).`;
        } else if (isEngaged) {
          enabled = false;
          disabledReason = 'Cannot Shoot while engaged within 1" of an enemy.';
        } else if (!hfOngoing && act?.shootUsed) {
          enabled = false;
          disabledReason = "Shoot ACTION already taken this Activation.";
        }
      }

      actions.push({
        actionKey: "shoot:ab_hellfirespit",
        actionMode: "shoot",
        sourceId: "ab_hellfirespit",
        slotKey: "ab_hellfirespit",
        label: 'Hellfire Spit (4")',
        shortLabel: "Hellfire Spit",
        sourceLabel: "Hellfire Spit Ability",
        category: "ranged",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 4,
        rangeDisplay: '4"',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "auto_success",
        keywords: kws,
        parsed,
        rulesText:
          'If this Pit Locust has 2+ SIN MARKERS, make a 4" Ranged Attack (ASSAULT, FIRE, FLAMETHROWER).',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        enabled,
        disabledReason,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 2. MELEE (`Fight` & `Free Strike`) + `PISTOL` IN MELEE + `Torture ACTION`
  // -------------------------------------------------------------------------
  const mode: CombatActionMode = freeStrikeOnly ? "free_strike" : "fight";
  const usedSlotList = act?.fightWeaponsUsed ?? [];
  const usedSlots = new Set(usedSlotList);

  // Determine how many melee weapon slots can still swing in this Fight Action:
  // - Free Strike: 1 weapon total
  // - Desecrated Saint (`Annihilator`): 1 separate Fight Action per equipped Melee Weapon (no Off-Hand)
  // - Standard model: Primary weapon + optional 2nd Off-Hand 1H weapon (max 2 slots unless Shovel replaces all)
  const meleeCandidates = equipped.filter(
    (e) =>
      e.meleeCapable ||
      parseWeaponKeywords(e.keywords).hasPistol ||
      e.eqId.toLowerCase() === "eq_shovel" ||
      e.eqId.toLowerCase() === "eq_maridshovel" ||
      isAtonementBellWeapon(e.eqId, e.name)
  );

  // Add Pit Locust innate `Insectile Stingers` (Fix #3: Wrath swaps SHRAPNEL -> FIRE)
  if (baseModelId === "md_pitlocust") {
    const isWrath = unitIsWrathPitLocust(state, catalog, profile);
    meleeCandidates.push({
      slotKey: "ab_insectilestingers#innate",
      eqId: "ab_insectilestingers",
      name: isWrath
        ? "Insectile Stingers (Wrath)"
        : "Insectile Stingers",
      category: "melee",
      rangeInches: "melee",
      rangeLabel: "Melee",
      meleeCapable: true,
      keywords: isWrath ? ["CLEAVE 2", "FIRE"] : ["CLEAVE 2", "SHRAPNEL"],
      rulesText: isWrath
        ? "CLEAVE 2, FIRE (Wrath replaces SHRAPNEL with FIRE)."
        : "CLEAVE 2, SHRAPNEL.",
    });
  }

  // Add Mercenary/Companion (including Hellbeast), Black Grail / Great Hunger, Takwin Homunculus, or Red Brigade Trench Dog innate penalty-free melee profiles when no Melee Weapon is equipped
  const mercInnateMelee = resolveMercenaryInnateMeleeProfile(state, catalog, profile);
  const innateUnarmedMelee =
    mercInnateMelee ?? bgInnateMelee ?? sultanInnateMelee ?? newAntiochInnateMelee;
  if (innateUnarmedMelee && !meleeCandidates.some((e) => e.meleeCapable)) {
    meleeCandidates.push({
      slotKey: `${innateUnarmedMelee.id}#innate`,
      eqId: innateUnarmedMelee.id,
      name: innateUnarmedMelee.name,
      category: "melee",
      rangeInches: "melee",
      rangeLabel: "Melee",
      meleeCapable: true,
      keywords: [...innateUnarmedMelee.keywords],
      rulesText: innateUnarmedMelee.rulesText,
    });
  }

  // Lord of Tumours / Great Maw `Crushing Blows` (Grail p. 10):
  // Exclusive alternative Fight choice (`CLEAVE 2` unarmed Melee Attack INSTEAD OF equipped Melee Weapons).
  if (unitHasCrushingBlows(profile, catalog)) {
    meleeCandidates.push({
      slotKey: "ab_crushingblows#innate",
      eqId: "ab_crushingblows",
      name: "Crushing Blows",
      category: "melee",
      rangeInches: "melee",
      rangeLabel: "Melee",
      meleeCapable: true,
      keywords: ["CLEAVE 2"],
      rulesText:
        "CLEAVE 2 unarmed Melee Attack usable instead of equipped Melee Weapons (exclusive Fight mode; never Off-Hand).",
    });
  }

  const checkMeleeSlotAvailability = (
    slotKey: string,
    isShovel: boolean,
    candidateActionKey: string
  ): { enabled: boolean; reason: string | null; isOffHand: boolean } => {
    const isCrushingBlows = slotKey === "ab_crushingblows#innate";
    if (
      act &&
      act.unitId === unitId &&
      act.movementSlot === "charge" &&
      act.chargeSucceeded === false &&
      !refereeOverride &&
      !freeStrikeOnly
    ) {
      return {
        enabled: false,
        reason: 'Charge failed (did not reach ≤1" of declared target) — cannot Fight.',
        isOffHand: false,
      };
    }
    const hasFriendlyWhipOfGodTarget =
      !freeStrikeOnly &&
      unitHasWhipOfGod(profile, catalog) &&
      state.rosters[profile.side].profiles.some((ally) => {
        if (ally.id === profile.id) return false;
        const au = state.units[ally.id];
        if (!au || isUnitNonBlocking(au, ruleset.statusFlags)) return false;
        const g2 = measureBaseEdgeGap2D(
          { center: { x: uState.x, y: uState.y }, rot: uState.rot, base: profile.base },
          { center: { x: au.x, y: au.y }, rot: au.rot, base: ally.base }
        ).gap2D;
        return (
          measureBaseEdgeGap3D(g2, uState.z, au.z) <=
          (ruleset.movement.meleeRangeInches ?? 1.0) + 1e-4
        );
      });
    if (
      !isEngaged &&
      !hasMeleeMarkerTarget &&
      !hasFriendlyWhipOfGodTarget &&
      !refereeOverride
    ) {
      return {
        enabled: false,
        reason: 'No opposing model within 1" melee reach.',
        isOffHand: false,
      };
    }
    if (freeStrikeOnly || refereeOverride || !act) {
      return { enabled: true, reason: null, isOffHand: false };
    }
    if (act.reloadEndPending || act.dashFailedEndPending) {
      return {
        enabled: false,
        reason: "Activation has ended.",
        isOffHand: false,
      };
    }
    if (
      slothfulCapReached &&
      !act.fightUsed &&
      opts?.activeSequenceActionKey !== candidateActionKey
    ) {
      return {
        enabled: false,
        reason: slothfulCapReason,
        isOffHand: false,
      };
    }
    if (act.shootUsed && !act.shootWasAssault) {
      return {
        enabled: false,
        reason: "Cannot Fight after a non-ASSAULT Shoot ACTION.",
        isOffHand: false,
      };
    }
    if (opts?.activeSequenceActionKey === candidateActionKey) {
      if (isCrushingBlows) {
        return { enabled: true, reason: null, isOffHand: false };
      }
      const idx = usedSlotList.indexOf(slotKey);
      return {
        enabled: true,
        reason: null,
        isOffHand: !isSaint && idx === 1,
      };
    }
    if (
      usedSlots.has("torture") ||
      act.appliedTriggers.includes("special_action:torture")
    ) {
      return {
        enabled: false,
        reason: "Fight slot already spent on Torture ACTION this Activation.",
        isOffHand: false,
      };
    }
    // Exclude Trample ACTION & Torture ACTION slots from standard Fight weapon slot budget & Off-Hand count
    const regularFightUsedSlots = [...usedSlots].filter(
      (s) => s !== "ab_trampleaction#0" && s !== "torture"
    );
    if (usedSlots.has("ab_crushingblows#innate")) {
      return {
        enabled: false,
        reason: isCrushingBlows
          ? "Crushing Blows already completed this Activation."
          : "Crushing Blows replaces equipped Melee Weapons for this Fight ACTION.",
        isOffHand: false,
      };
    }
    if (isCrushingBlows) {
      if (regularFightUsedSlots.length > 0) {
        return {
          enabled: false,
          reason:
            "Crushing Blows must be used instead of equipped Melee Weapons.",
          isOffHand: false,
        };
      }
      return { enabled: true, reason: null, isOffHand: false };
    }
    const temporalState = getTemporalAssassinActivationState(act);
    if (temporalState.completed) {
      return {
        enabled: false,
        reason: "Temporal Assassin completed — cannot Fight again this Activation.",
        isOffHand: false,
      };
    }
    if (temporalState.phase2Active) {
      const matchesLockedWeapon =
        (temporalState.weaponSlotKey && temporalState.weaponSlotKey === slotKey) ||
        (temporalState.weaponId &&
          slotKey.toLowerCase().startsWith(temporalState.weaponId.toLowerCase()));
      if (!matchesLockedWeapon) {
        return {
          enabled: false,
          reason:
            "Temporal Assassin Fight 2 must use the exact same Melee Weapon chosen for Fight 1.",
          isOffHand: false,
        };
      }
      return { enabled: true, reason: null, isOffHand: false };
    }
    if (temporalState.active) {
      if (regularFightUsedSlots.length > 0 && !usedSlots.has(slotKey)) {
        return {
          enabled: false,
          reason:
            "Temporal Assassin uses 1 chosen Melee Weapon per Fight (no Off-Hand 2nd weapon).",
          isOffHand: false,
        };
      }
      if (usedSlots.has(slotKey)) {
        return {
          enabled: false,
          reason: "Temporal Assassin Fight 1 weapon already used.",
          isOffHand: false,
        };
      }
      return { enabled: true, reason: null, isOffHand: false };
    }
    if (usedSlots.has(slotKey)) {
      return {
        enabled: false,
        reason: "This weapon has already attacked in Fight this Activation.",
        isOffHand: false,
      };
    }
    if (
      usedSlots.has("eq_shovel_used") ||
      (isShovel && regularFightUsedSlots.length > 0)
    ) {
      return {
        enabled: false,
        reason: "Shovel replaces all other Melee Weapons in Fight.",
        isOffHand: false,
      };
    }
    if (isSaint) {
      // Annihilator: 1 separate Fight Action per equipped Melee Weapon, never Off-Hand
      return { enabled: true, reason: null, isOffHand: false };
    }
    const hasAdditionalArmMulti = unitHasHomunculusAdditionalArmMultiFight(
      profile,
      catalog
    );
    const maxFightSlots = hasAdditionalArmMulti
      ? Math.max(2, meleeCandidates.length)
      : 2;
    if (regularFightUsedSlots.length >= maxFightSlots) {
      const hasHarrowingBonus = Boolean(
        act?.appliedTriggers.some((t) =>
          t.startsWith("harrowing_assault_bonus_fight:")
        )
      );
      if (hasHarrowingBonus) {
        return { enabled: true, reason: null, isOffHand: false };
      }
      return {
        enabled: false,
        reason: "Fight ACTION complete (Primary + Off-Hand used).",
        isOffHand: true,
      };
    }
    return {
      enabled: true,
      reason: null,
      isOffHand: hasAdditionalArmMulti
        ? maxFightSlots > 1 && regularFightUsedSlots.length === maxFightSlots - 1
        : regularFightUsedSlots.length === 1,
    };
  };

  let addedAnyMeleeOption = false;
  const attackerHasApollyonsEmber = unitHasApollyonsEmber(profile, catalog);
  const attackerHasChampion = unitHasChampion(profile, catalog);

  for (const item of meleeCandidates) {
    const lowId = item.eqId.toLowerCase();
    const isShovel = lowId === "eq_shovel";
    const isMaridShovel = lowId === "eq_maridshovel";
    const baseParsed = parseWeaponKeywords(item.keywords);
    const meleeActionKey = `${mode}:melee:${item.slotKey}`;
    const slotAvail = checkMeleeSlotAvailability(
      isShovel ? "eq_shovel_used" : item.slotKey,
      isShovel,
      meleeActionKey
    );

    // A) Melee Swing (for melee weapons, Shovel, Marid Shovel [Trench Club], Atonement Bell [Off-Hand], and dual-purpose `12"/Melee` weapons)
    if (
      (item.meleeCapable ||
        isShovel ||
        isMaridShovel ||
        isAtonementBellWeapon(item.eqId, item.name)) &&
      metrics.meleeDice !== null
    ) {
      addedAnyMeleeOption = true;
      let effectiveKws = isMaridShovel ? [] : [...item.keywords];
      // Flail/Scourge `Unwieldy`: loses `+1 DICE` when used Off-Hand!
      if (
        slotAvail.isOffHand &&
        (lowId === "eq_flail" || /unwieldy/i.test(item.rulesText))
      ) {
        effectiveKws = effectiveKws.filter(
          (k) => k.trim().toUpperCase() !== "+1 DICE"
        );
      }
      if (
        attackerHasApollyonsEmber &&
        !effectiveKws.some((k) => k.trim().toUpperCase() === "FIRE")
      ) {
        effectiveKws.push("FIRE");
      }
      for (const bgKw of collectBlackGrailExtraMeleeKeywords(
        profile,
        catalog,
        item.eqId
      )) {
        if (!effectiveKws.some((k) => k.trim().toUpperCase() === bgKw.toUpperCase())) {
          effectiveKws.push(bgKw);
        }
      }
      if (
        lowId === "eq_unarmed_nopenalty" &&
        sultanInnateMelee &&
        sultanInnateMelee.keywords.length > 0
      ) {
        for (const sKw of sultanInnateMelee.keywords) {
          if (!effectiveKws.some((k) => k.trim().toUpperCase() === sKw.toUpperCase())) {
            effectiveKws.push(sKw);
          }
        }
      }
      // Campaign Skill `Champion` (Rulebook p. 56): Melee Weapons without CLEAVE gain CLEAVE 2 (-1D on 2nd swing)
      const isTrueMeleeWeapon =
        item.category === "melee" &&
        !item.slotKey.endsWith("#innate") &&
        !lowId.startsWith("eq_unarmed");
      const alreadyHasCleave = effectiveKws.some((k) =>
        /^CLEAVE\b/i.test(k.trim())
      );
      const championGrantedCleave =
        attackerHasChampion && isTrueMeleeWeapon && !alreadyHasCleave;
      if (championGrantedCleave) {
        effectiveKws.push("CLEAVE 2");
      }
      const parsed = parseWeaponKeywords(effectiveKws);

      const isCrushingBlowsItem = lowId === "ab_crushingblows";
      const isAtonementBellItem = isAtonementBellWeapon(item.eqId, item.name);
      const isTartarusClawsItem = isTartarusClawsWeapon(item.eqId, item.name);
      // Red Brigade p. 10 (`Atonement Bell` — Channelled Sorrow):
      // Off-Hand melee attack ONLY; cannot be used for a Retreat Free Strike!
      let finalMeleeEnabled = slotAvail.enabled;
      let finalMeleeDisabledReason = slotAvail.reason;
      if (isAtonementBellItem && opts?.freeStrikeOnly) {
        finalMeleeEnabled = false;
        finalMeleeDisabledReason =
          "Channelled Sorrow: Atonement Bell cannot be used for a Retreat Free Strike.";
      } else if (
        isAtonementBellItem &&
        !refereeOverride &&
        !opts?.ignoreActivationLocks &&
        !slotAvail.isOffHand
      ) {
        finalMeleeEnabled = false;
        finalMeleeDisabledReason =
          "Channelled Sorrow: Atonement Bell can only be used as an Off-Hand Melee Attack (make Primary Melee Attack first).";
      }
      const meleeSourceLabel = isCrushingBlowsItem
        ? "Crushing Blows Ability"
        : lowId === "ab_insectilestingers"
        ? "Pit Locust Innate"
        : item.slotKey.endsWith("#innate")
        ? "Innate Ability"
        : lowId === "eq_tortureinstrument"
        ? "Torture Instrument"
        : undefined;
      actions.push({
        actionKey: meleeActionKey,
        actionMode: mode,
        sourceId: item.eqId,
        slotKey: isShovel ? "eq_shovel_used" : item.slotKey,
        label: isCrushingBlowsItem
          ? "Crushing Blows (CLEAVE 2 — Instead of Weapons)"
          : slotAvail.isOffHand
          ? `${item.name} [Off-Hand]`
          : baseParsed.hasPistol && item.category === "ranged"
          ? `${item.name} [Melee Club]`
          : item.name,
        shortLabel: item.name,
        ...(meleeSourceLabel ? { sourceLabel: meleeSourceLabel } : {}),
        category: "melee",
        isRangedAttack: false,
        isMeleeAttack: true,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: isCrushingBlowsItem ? false : slotAvail.isOffHand,
        rangeInches: "melee",
        rangeDisplay: 'Melee (1")',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: effectiveKws,
        parsed,
        rulesText: item.rulesText,
        subAttackCount: parsed.cleaveCount,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        isCrushingBlows: isCrushingBlowsItem,
        isHeadtaker: lowId === "eq_headtaker",
        isDesidianMatchlock: lowId === "eq_desidianmatchlock",
        isTortureInstrument: lowId === "eq_tortureinstrument",
        isMisericordia: lowId === "eq_misericordia",
        isAntiTankHammer: lowId === "eq_antitankhammer",
        isIronMaidenFlail: lowId === "eq_ironmaidenflail",
        isNaamahriteScourge: lowId === "eq_naamahritescourge",
        isHerodicHammer: isHerodicHammerWeapon(lowId, item.name),
        isLyingKnife: isLyingKnifeWeapon(lowId, item.name),
        isVivisector: isVivisectorWeapon(lowId, item.name),
        isTenderiserMaul: isTenderiserMaulWeapon(lowId, item.name),
        isIronFists: lowId === "ab_ironfists",
        isAtonementBell: isAtonementBellItem,
        isTartarusClaws: isTartarusClawsItem,
        championGrantedCleave,
        enabled: finalMeleeEnabled,
        disabledReason: finalMeleeDisabledReason,
      });
    }

    // B) Fix #6: `PISTOL` used in `Fight` or `Free Strike` makes a SINGLE RANGED ATTACK (`Ranged` stat, no `FEAR`)
    if (baseParsed.hasPistol && metrics.rangedDice !== null) {
      addedAnyMeleeOption = true;
      const withAmmo = getWeaponKeywordsWithBoundAmmo(item);
      const pistolParsed = parseWeaponKeywords(withAmmo.keywords);
      const pistolActionKey = `${mode}:pistol:${item.slotKey}`;
      const pistolAvail = checkMeleeSlotAvailability(
        item.slotKey,
        false,
        pistolActionKey
      );
      actions.push({
        actionKey: pistolActionKey,
        actionMode: mode,
        sourceId: item.eqId,
        slotKey: item.slotKey,
        label: pistolAvail.isOffHand
          ? `${item.name} [PISTOL Shot ≤1", Off-Hand]`
          : `${item.name} [PISTOL Shot ≤1"]`,
        shortLabel: `${item.name} (Pistol)`,
        category: "ranged",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: true,
        isGrenade: false,
        isOffHand: pistolAvail.isOffHand,
        rangeInches: ruleset.movement.meleeRangeInches,
        rangeDisplay: '≤1" Ranged (PISTOL)',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: withAmmo.keywords,
        parsed: { ...pistolParsed, automaticCount: 1, cleaveCount: 1 },
        ...(withAmmo.appliedAmmo ? { appliedAmmo: withAmmo.appliedAmmo } : {}),
        rulesText: item.rulesText,
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        isDesidianMatchlock: lowId === "eq_desidianmatchlock",
        isSilencedPistol: lowId === "eq_silencedpistol",
        enabled: pistolAvail.enabled,
        disabledReason: pistolAvail.reason,
      });
    }
  }

  // Unarmed Fallback when no melee weapons exist
  if (!addedAnyMeleeOption && metrics.meleeDice !== null) {
    const feebleInfo = unitHasFeebleFlailingInfo(profile, catalog);
    const unarmedKws = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? attackerHasApollyonsEmber
          ? ["FIRE"]
          : []
        : attackerHasApollyonsEmber
        ? ["-1 DICE", "FIRE"]
        : ["-1 DICE"]
      : attackerHasApollyonsEmber
      ? ["-1 DICE", "-1 INJURY DICE", "FIRE"]
      : ["-1 DICE", "-1 INJURY DICE"];
    for (const bgKw of collectBlackGrailExtraMeleeKeywords(
      profile,
      catalog,
      "unarmed"
    )) {
      if (!unarmedKws.some((k) => k.trim().toUpperCase() === bgKw.toUpperCase())) {
        unarmedKws.push(bgKw);
      }
    }
    const unarmedKey = `${mode}:unarmed`;
    const slotAvail = checkMeleeSlotAvailability("unarmed#0", false, unarmedKey);
    const unarmedLabel = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? "Minenhelm Slam (Unarmed)"
        : "Feeble Flailing (Unarmed, -1D)"
      : "Unarmed Strike (-1D / -1 InjD)";
    const unarmedShortLabel = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? "Minenhelm Slam"
        : "Feeble Flailing"
      : "Unarmed";
    const unarmedRules = feebleInfo.hasFeebleFlailing
      ? feebleInfo.hasMinenhelmSlam
        ? "Minenhelm Slam: unarmed Melee Attack with no Feeble Flailing -1 DICE penalty."
        : "Feeble Flailing: unarmed Melee Attack (-1 DICE on Success Roll)."
      : "Unarmed Melee Attack (-1 DICE, -1 INJURY DICE).";
    if (!slotAvail.isOffHand) {
      actions.push({
        actionKey: unarmedKey,
        actionMode: mode,
        sourceId: "unarmed",
        slotKey: "unarmed#0",
        label: unarmedLabel,
        shortLabel: unarmedShortLabel,
        category: "unarmed",
        isRangedAttack: false,
        isMeleeAttack: true,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: "melee",
        rangeDisplay: 'Melee (1")',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: unarmedKws,
        parsed: parseWeaponKeywords(unarmedKws),
        rulesText: unarmedRules,
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        enabled: slotAvail.enabled,
        disabledReason: slotAvail.reason,
      });
    }
  }

  // Trample ACTION (Brazen Bull, Sultanate p. 16 & Amalgam, Black Grail p. 16):
  // Once per Activation, unarmed Melee Attack with IGNORE ARMOUR targeting a Down enemy within 1".
  if (
    !freeStrikeOnly &&
    unitHasTrampleAction(profile, catalog) &&
    metrics.meleeDice !== null
  ) {
    const trampleSlotKey = "ab_trampleaction#0";
    const trampleAlreadyUsed = Boolean(
      usedSlots.has(trampleSlotKey) ||
        act?.appliedTriggers.includes("special_action:trample")
    );
    const hasDownEngagedEnemy = getEngagedOpposingUnits(
      state,
      ruleset,
      unitId
    ).some((e) => state.units[e.unitId]?.flags.includes("down"));
    let trampleEnabled = true;
    let trampleReason: string | null = null;

    if (!refereeOverride) {
      if (act && (act.reloadEndPending || act.dashFailedEndPending)) {
        trampleEnabled = false;
        trampleReason = "Activation has ended.";
      } else if (slothfulCapReached) {
        trampleEnabled = false;
        trampleReason = slothfulCapReason;
      } else if (trampleAlreadyUsed) {
        trampleEnabled = false;
        trampleReason = "Trample ACTION already taken this Activation.";
      } else if (!hasDownEngagedEnemy) {
        trampleEnabled = false;
        trampleReason = 'Requires a Down enemy within ≤1".';
      }
    }

    const trampleKeywords = ["IGNORE ARMOUR"];
    actions.push({
      actionKey: "fight:trample:ab_trampleaction#0",
      actionMode: "fight",
      sourceId: "ab_trampleaction",
      slotKey: trampleSlotKey,
      label: 'Trample ACTION (Down Enemy ≤1", IGNORE ARMOUR)',
      shortLabel: "Trample",
      sourceLabel: "Trample Ability",
      category: "melee",
      isRangedAttack: false,
      isMeleeAttack: true,
      isPistolInMelee: false,
      isGrenade: false,
      isOffHand: false,
      rangeInches: "melee",
      rangeDisplay: 'Down Enemy ≤1"',
      requiresLoS: true,
      allowGroundPointTarget: false,
      rollKind: "2d6",
      keywords: trampleKeywords,
      parsed: parseWeaponKeywords(trampleKeywords),
      rulesText:
        'Once per Activation, make an unarmed Melee Attack with IGNORE ARMOUR targeting an enemy model within 1" that is Down.',
      subAttackCount: 1,
      focusedFireSameTargetOnly: false,
      automaticSpreadInches: null,
      maxTargetsCount: 1,
      isTrampleAction: true,
      enabled: trampleEnabled,
      disabledReason: trampleReason,
    });
  }

  // M8B.3b: Envy `Usurper's Saw-Wire` (`De-Coronate ACTION`, Court p. 31):
  // Once per game during Fight instead of Melee Weapons: +2 INJURY DICE vs ELITE or base >= attacker; +2 SIN on OoA.
  if (
    !freeStrikeOnly &&
    unitHasActiveUsurpersSawWire(profile, uState, catalog) &&
    metrics.meleeDice !== null
  ) {
    const sawSlotKey = "eq_usurperssawwire#0";
    const sawAlreadySpent = Boolean(uState.flags.includes("usurpers_sawwire_spent"));
    const otherMeleeUsed = usedSlots.size > 0;
    let sawEnabled = true;
    let sawReason: string | null = null;
    if (!refereeOverride) {
      if (act && (act.reloadEndPending || act.dashFailedEndPending)) {
        sawEnabled = false;
        sawReason = "Activation has ended.";
      } else if (slothfulCapReached) {
        sawEnabled = false;
        sawReason = slothfulCapReason;
      } else if (sawAlreadySpent) {
        sawEnabled = false;
        sawReason = "Usurper's Saw-Wire De-Coronate already used this game (once/game).";
      } else if (act?.fightUsed || otherMeleeUsed) {
        sawEnabled = false;
        sawReason = "De-Coronate replaces Melee Weapons during Fight (cannot combine with other weapons).";
      } else if (
        act &&
        act.unitId === unitId &&
        act.movementSlot === "charge" &&
        act.chargeSucceeded === false
      ) {
        sawEnabled = false;
        sawReason = "Failed Charge: cannot take Fight ACTION this Activation.";
      }
    }
    actions.push({
      actionKey: "fight:decoronate:eq_usurperssawwire#0",
      actionMode: "fight",
      sourceId: "eq_usurperssawwire",
      slotKey: sawSlotKey,
      label: "De-Coronate (Usurper's Saw-Wire • Once/Game, +2 InjD vs ELITE/≥Base)",
      shortLabel: "De-Coronate (Saw-Wire)",
      sourceLabel: "Usurper's Saw-Wire",
      category: "melee",
      isRangedAttack: false,
      isMeleeAttack: true,
      isPistolInMelee: false,
      isGrenade: false,
      isOffHand: false,
      rangeInches: "melee",
      rangeDisplay: 'Melee (1")',
      requiresLoS: true,
      allowGroundPointTarget: false,
      rollKind: "2d6",
      keywords: [],
      parsed: parseWeaponKeywords([]),
      rulesText:
        "Once/game Fight (replaces Melee Weapons): +2 INJURY DICE vs ELITE or base >= attacker; +2 SIN on attacker if target taken Out of Action.",
      subAttackCount: 1,
      focusedFireSameTargetOnly: false,
      automaticSpreadInches: null,
      maxTargetsCount: 1,
      isUsurpersSawWire: true,
      enabled: sawEnabled,
      disabledReason: sawReason,
    });
  }

  // Torture ACTION (friendly non-DEMONIC within 1" — routed via ★ Actions, consumes Fight slot per Court p. 9)
  if (
    !freeStrikeOnly &&
    equipped.some((e) => e.eqId.toLowerCase() === "eq_tortureinstrument") &&
    metrics.meleeDice !== null
  ) {
    const friendlyTortureTargets = getFriendlyTortureTargets(
      state,
      ruleset,
      unitId
    );
    const tortureAlreadyTaken = Boolean(
      act &&
        (act.appliedTriggers.includes("special_action:torture") ||
          usedSlots.has("torture"))
    );
    const fightAlreadySpent = Boolean(act?.fightUsed);
    const lockedByNonAssaultShoot = Boolean(
      act?.shootUsed && !act.shootWasAssault
    );
    let tortureEnabled = true;
    let tortureReason: string | null = null;

    if (!refereeOverride) {
      if (act && (act.reloadEndPending || act.dashFailedEndPending)) {
        tortureEnabled = false;
        tortureReason = "Activation has ended.";
      } else if (tortureAlreadyTaken) {
        tortureEnabled = false;
        tortureReason = "Torture ACTION already taken this Activation.";
      } else if (fightAlreadySpent) {
        tortureEnabled = false;
        tortureReason =
          "Fight ACTION already taken this Activation (Torture replaces Fight).";
      } else if (lockedByNonAssaultShoot) {
        tortureEnabled = false;
        tortureReason =
          "Cannot take Torture ACTION after a non-ASSAULT Shoot ACTION (replaces Fight).";
      } else if (slothfulCapReached) {
        tortureEnabled = false;
        tortureReason = slothfulCapReason;
      } else if (friendlyTortureTargets.length === 0) {
        tortureEnabled = false;
        tortureReason = 'No live friendly non-DEMONIC model within ≤1".';
      }
    }

    actions.push({
      actionKey: "torture:eq_tortureinstrument",
      actionMode: "torture",
      sourceId: "eq_tortureinstrument",
      slotKey: "torture",
      label: 'Torture Instrument (Friendly non-DEMONIC ≤1" → +1 Sin & Down)',
      shortLabel: "Torture Instrument",
      sourceLabel: "Torture Instrument",
      category: "torture",
      isRangedAttack: false,
      isMeleeAttack: true,
      isPistolInMelee: false,
      isGrenade: false,
      isOffHand: false,
      rangeInches: "melee",
      rangeDisplay: 'Friendly ≤1"',
      requiresLoS: true,
      allowGroundPointTarget: false,
      rollKind: "2d6",
      keywords: [],
      parsed: parseWeaponKeywords([]),
      rulesText:
        'Target a friendly non-DEMONIC model within 1". On Success/Crit: place 1 SIN MARKER on attacker and target is taken Down (no Injury Roll).',
      subAttackCount: 1,
      focusedFireSameTargetOnly: false,
      automaticSpreadInches: null,
      maxTargetsCount: 1,
      isTortureInstrument: true,
      enabled: tortureEnabled,
      disabledReason: tortureReason,
    });
  }

  // -------------------------------------------------------------------------
  // 3. OFFENSIVE & SELF-BUFF COMBAT GOETIC SPELLS (`Cast Spell`)
  // -------------------------------------------------------------------------
  if (!freeStrikeOnly) {
    const knownSpellIds = new Set(
      listUnitKnownSpells(profile, catalog).map((sp) => sp.id)
    );
    const hasPower = (id: string, _nameNorm: string): boolean =>
      knownSpellIds.has(id);

    const hasShroud = unitHasShroudOfBalak(profile, catalog);
    const checkSpellEnabled = (
      spellId: string,
      sinNeeded: number,
      needsRangedStat = false,
      candidateActionKey?: string
    ): { enabled: boolean; reason: string | null } => {
      if (needsRangedStat && metrics.rangedDice === null) {
        return {
          enabled: false,
          reason: "Caster has no Ranged characteristic.",
        };
      }
      if (needsRangedStat && isEngaged && !refereeOverride) {
        return {
          enabled: false,
          reason: 'Cannot make a Ranged Spell Attack while engaged within 1".',
        };
      }
      if (
        !refereeOverride &&
        act &&
        (!candidateActionKey || opts?.activeSequenceActionKey !== candidateActionKey)
      ) {
        if (slothfulCapReached) {
          return {
            enabled: false,
            reason: slothfulCapReason,
          };
        }
        const castCheck = canCastDistinctSpell(
          act.spellsCastIds,
          spellId,
          hasShroud,
          refereeOverride
        );
        if (!castCheck.allowed) {
          return {
            enabled: false,
            reason:
              castCheck.lockReason ??
              "This spell was already cast this Activation.",
          };
        }
      }
      const freeByMoloch = hasBrandOfMolochFreeSpell(state, unitId);
      const costEval = resolveEffectiveGoeticSpellCost({
        state,
        casterId: unitId,
        spellId,
        requestedTier: sinNeeded,
        catalog,
      });
      if (freeByMoloch && costEval.resolvedTier !== sinNeeded && sinNeeded > 0) {
        return {
          enabled: false,
          reason: `Brand of Moloch: variable spells automatically cast at maximum tier (${costEval.resolvedTier}) for FREE.`,
        };
      }
      const effNeeded = freeByMoloch ? 0 : sinNeeded;
      const sinPlan = planDefaultSinDeductions(
        state,
        ruleset,
        profile.side,
        unitId,
        effNeeded
      );
      if (!sinPlan.canAfford) {
        return {
          enabled: false,
          reason: `Requires ${effNeeded} SIN MARKER(S) (${sinPlan.totalAvailable} available).`,
        };
      }
      return { enabled: true, reason: null };
    };

    const molochFreeActive = hasBrandOfMolochFreeSpell(state, unitId);

    // Burning Inferno (1, 2, or 3 Sin — FREE Tier 3 under Brand of Moloch)
    if (hasPower("up_goetic_burninginferno", "burning inferno")) {
      for (const tier of [1, 2, 3] as const) {
        const kws =
          tier === 1
            ? ['BLAST 1"', "FIRE", "SCATTER"]
            : tier === 2
            ? ["ARMOUR PIERCING", 'BLAST 2"', "FIRE", "SCATTER"]
            : ["ARMOUR PIERCING", 'BLAST 3"', "FIRE", "SCATTER"];
        const avail = checkSpellEnabled("up_goetic_burninginferno", tier, true);
        const isFreeTier = molochFreeActive && tier === 3;
        actions.push({
          actionKey: `spell:up_goetic_burninginferno:${tier}`,
          actionMode: "spell",
          sourceId: "up_goetic_burninginferno",
          slotKey: `up_goetic_burninginferno:${tier}`,
          label: isFreeTier
            ? `Burning Inferno (FREE MAX — BLAST 3")`
            : `Burning Inferno (${tier} Sin — BLAST ${tier}")`,
          shortLabel: isFreeTier
            ? "Burning Inferno (FREE MAX)"
            : `Burning Inferno (${tier} Sin)`,
          category: "spell",
          isRangedAttack: true,
          isMeleeAttack: false,
          isPistolInMelee: false,
          isGrenade: false,
          isOffHand: false,
          rangeInches: 36,
          rangeDisplay: '36"',
          requiresLoS: true,
          allowGroundPointTarget: true,
          rollKind: "2d6",
          keywords: kws,
          parsed: parseWeaponKeywords(kws),
          rulesText:
            tier === 3
              ? '36" Ranged Spell (ARMOUR PIERCING, BLAST 3", FIRE, SCATTER; IGNORE ARMOUR on directly hit target or model whose base the target point scatters onto).'
              : `36" Ranged Spell (${kws.join(", ")}).`,
          subAttackCount: 1,
          focusedFireSameTargetOnly: false,
          automaticSpreadInches: null,
          maxTargetsCount: 1,
          sinCostFixed: tier,
          sinCostMin: 1,
          sinCostMax: 3,
          ...(isFreeTier ? { freeByBrandOfMoloch: true } : {}),
          isBurningInferno: true,
          enabled: avail.enabled,
          disabledReason: avail.reason,
        });
      }
    }

    // Raining Blood (1-3 Sin, 18", No LoS, No Roll — FREE Tier 3 under Brand of Moloch)
    if (hasPower("up_rainingblood", "raining blood")) {
      for (const tier of [1, 2, 3] as const) {
        const avail = checkSpellEnabled("up_rainingblood", tier, false);
        const isFreeTier = molochFreeActive && tier === 3;
        actions.push({
          actionKey: `spell:up_rainingblood:${tier}`,
          actionMode: "spell",
          sourceId: "up_rainingblood",
          slotKey: `up_rainingblood:${tier}`,
          label: isFreeTier
            ? `Raining Blood (FREE MAX — up to 3 Targets ≤18", No LoS)`
            : `Raining Blood (${tier} Sin — ${tier} Target${tier > 1 ? "s" : ""} ≤18", No LoS)`,
          shortLabel: isFreeTier
            ? "Raining Blood (FREE MAX)"
            : `Raining Blood (${tier} Sin)`,
          category: "spell",
          isRangedAttack: false,
          isMeleeAttack: false,
          isPistolInMelee: false,
          isGrenade: false,
          isOffHand: false,
          rangeInches: 18,
          rangeDisplay: '18" (No LoS)',
          requiresLoS: false,
          allowGroundPointTarget: false,
          rollKind: "no_roll",
          keywords: [],
          parsed: parseWeaponKeywords([]),
          rulesText: `Target up to ${tier} enemy model(s) within 18" (no LoS required): place 1 BLOOD MARKER on each.`,
          subAttackCount: 1,
          focusedFireSameTargetOnly: false,
          automaticSpreadInches: null,
          maxTargetsCount: tier,
          sinCostFixed: tier,
          sinCostMin: 1,
          sinCostMax: 3,
          ...(isFreeTier ? { freeByBrandOfMoloch: true } : {}),
          isRainingBlood: true,
          enabled: avail.enabled,
          disabledReason: avail.reason,
        });
      }
    }

    // Dispassionate Gaze (1 Sin, 12", LoS, No Roll: 1 Blood, or 2 if target already Activated)
    if (hasPower("up_dispassionategaze", "dispassionate gaze")) {
      const avail = checkSpellEnabled("up_dispassionategaze", 1, false);
      actions.push({
        actionKey: "spell:up_dispassionategaze:1",
        actionMode: "spell",
        sourceId: "up_dispassionategaze",
        slotKey: "up_dispassionategaze:1",
        label: 'Dispassionate Gaze (1 Sin — 12" LoS, 1–2 Blood)',
        shortLabel: "Dispassionate Gaze",
        category: "spell",
        isRangedAttack: false,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 12,
        rangeDisplay: '12" LoS',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "no_roll",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          'Target 1 enemy model within 12" and LoS: place 1 BLOOD MARKER (or 2 if target has already Activated this Turn).',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 1,
        ...(molochFreeActive ? { freeByBrandOfMoloch: true } : {}),
        isDispassionateGaze: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }

    // Charm of Acedia (1 Sin self-buff: next Success Roll this Activation is auto-Success)
    if (hasPower("up_goetic_sloth_charmofacedia", "charm of acedia")) {
      const avail = checkSpellEnabled(
        "up_goetic_sloth_charmofacedia",
        1,
        false
      );
      actions.push({
        actionKey: "spell:up_goetic_sloth_charmofacedia:1",
        actionMode: "spell",
        sourceId: "up_goetic_sloth_charmofacedia",
        slotKey: "up_goetic_sloth_charmofacedia:1",
        label: "Charm of Acedia (1 Sin — Next Roll Auto-Success)",
        shortLabel: "Charm of Acedia",
        category: "spell",
        isRangedAttack: false,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 0,
        rangeDisplay: "Self",
        requiresLoS: false,
        allowGroundPointTarget: false,
        rollKind: "no_roll",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          "Next Success Roll or Risky Success Roll made for this spellcaster this Activation is automatically a Success.",
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 0,
        sinCostFixed: 1,
        ...(molochFreeActive ? { freeByBrandOfMoloch: true } : {}),
        isCharmOfAcedia: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }

    // Light of Samael (2 Sin, 24" LoS, No Roll -> direct Injury Roll + D6" straight-line push if <=40mm)
    if (hasPower("up_goetic_pride_lightofsamael", "light of samael")) {
      const avail = checkSpellEnabled("up_goetic_pride_lightofsamael", 2, false);
      actions.push({
        actionKey: "spell:up_goetic_pride_lightofsamael:2",
        actionMode: "spell",
        sourceId: "up_goetic_pride_lightofsamael",
        slotKey: "up_goetic_pride_lightofsamael:2",
        label: 'Light of Samael (2 Sin — 24" LoS Injury + D6" Push)',
        shortLabel: "Light of Samael",
        category: "spell",
        isRangedAttack: false,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 24,
        rangeDisplay: '24" LoS',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "no_roll",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          'Pick an enemy within 24" in LoS: roll an Injury Roll; if not OoA and <=40mm base, push D6" directly away.',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 2,
        ...(molochFreeActive ? { freeByBrandOfMoloch: true } : {}),
        isLightOfSamael: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }
    // Greed `Fool's Reward` (Cost 1, 8" FLAMETHROWER, SHRAPNEL + Fill Pockets repeat loop, Court p. 21)
    if (hasPower("up_foolsreward", "fool's reward")) {
      const avail = checkSpellEnabled("up_foolsreward", 1, true);
      const kws = ["FLAMETHROWER", "SHRAPNEL"];
      actions.push({
        actionKey: "spell:up_foolsreward:1",
        actionMode: "spell",
        sourceId: "up_foolsreward",
        slotKey: "up_foolsreward:1",
        label: molochFreeActive
          ? 'Fool\'s Reward (FREE — 8" FLAMETHROWER, SHRAPNEL)'
          : 'Fool\'s Reward (1 Sin — 8" FLAMETHROWER, SHRAPNEL)',
        shortLabel: "Fool's Reward",
        category: "spell",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 8,
        rangeDisplay: '8"',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "auto_success",
        keywords: kws,
        parsed: parseWeaponKeywords(kws),
        rulesText:
          '8" Ranged Spell (FLAMETHROWER, SHRAPNEL). If target survives, opponent may Fill Pockets (+10D/+15D/+20D...) to trigger another Fool\'s Reward attack until they decline or go OoA.',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 1,
        ...(molochFreeActive ? { freeByBrandOfMoloch: true } : {}),
        isFoolsReward: true,
        enabled: avail.enabled,
        disabledReason: avail.reason,
      });
    }

    // Goetic Warlock `Necrotic Gaze` (Cost 0, 24" LoS Ranged Attack, friend or foe, usable while engaged without randomisation, doubles Blood max 6 or +1 if 0)
    if (hasPower("up_necroticgaze", "necrotic gaze")) {
      const avail = checkSpellEnabled("up_necroticgaze", 0, false);
      const rangedMissing = metrics.rangedDice === null;
      actions.push({
        actionKey: "spell:up_necroticgaze:0",
        actionMode: "spell",
        sourceId: "up_necroticgaze",
        slotKey: "up_necroticgaze:0",
        label: 'Necrotic Gaze (0 Cost — 24" LoS, Double Blood)',
        shortLabel: "Necrotic Gaze",
        category: "spell",
        isRangedAttack: true,
        isMeleeAttack: false,
        isPistolInMelee: false,
        isGrenade: false,
        isOffHand: false,
        rangeInches: 24,
        rangeDisplay: '24" LoS',
        requiresLoS: true,
        allowGroundPointTarget: false,
        rollKind: "2d6",
        keywords: [],
        parsed: parseWeaponKeywords([]),
        rulesText:
          'Cost 0 Cast Spell ACTION: 24" Ranged Attack targeting any model (friend or foe), usable while engaged without randomisation. On Hit, skip Injury Roll and double target BLOOD MARKERS (max 6), or place 1 if at 0.',
        subAttackCount: 1,
        focusedFireSameTargetOnly: false,
        automaticSpreadInches: null,
        maxTargetsCount: 1,
        sinCostFixed: 0,
        isNecroticGaze: true,
        enabled: rangedMissing ? false : avail.enabled,
        disabledReason: rangedMissing
          ? "Caster has no Ranged characteristic."
          : avail.reason,
      });
    }
  }

  return actions;
}

