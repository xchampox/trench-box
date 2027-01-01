import type { DeployWarbandUnitInput } from "../engine/state";
import type {
  BaseShape,
  RulesetCatalog,
  RulesetConstants,
  UnitAura,
  UnitCombatStats,
  UnitLoadout,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
} from "../engine/types";
import {
  BLACK_GRAIL_BAKED_IDS,
  BLACK_GRAIL_CAMPAIGN_IDS,
  BLACK_GRAIL_SCRIPTED_IDS,
  CORE_GEAR_SCRIPTED_IDS,
  COURT_BAKED_IDS,
  COURT_CAMPAIGN_IDS,
  COURT_SCRIPTED_IDS,
  COURT_SIN_FACTION_IDS,
  HERETIC_BAKED_IDS,
  HERETIC_CAMPAIGN_IDS,
  HERETIC_SCRIPTED_IDS,
  IRON_SULTANATE_BAKED_IDS,
  IRON_SULTANATE_CAMPAIGN_IDS,
  IRON_SULTANATE_SCRIPTED_IDS,
  MERCENARIES_BAKED_IDS,
  MERCENARIES_CAMPAIGN_IDS,
  MERCENARIES_SCRIPTED_IDS,
  MERCENARIES_UNSCRIPTED_QUIP_IDS,
  MUSICAL_INSTRUMENT_SCRIPTED_IDS,
  NEW_ANTIOCH_BAKED_IDS,
  NEW_ANTIOCH_CAMPAIGN_IDS,
  NEW_ANTIOCH_SCRIPTED_IDS,
  PILGRIM_BAKED_IDS,
  PILGRIM_CAMPAIGN_IDS,
  PILGRIM_SCRIPTED_IDS,
  extractInitialKeywordMarkers,
  inferDefaultFireteamPairingsForRoster,
  isMercenaryCatalogModel,
  lookupBaseCatalogSilhouetteHeight,
  resolveCanonicalEquipmentId,
  resolveCatalogEquipment,
  resolveCatalogFaction,
  resolveCatalogModel,
  resolveCatalogUpgrade,
  resolveFactionFromNameHint,
  resolveModelBase,
  resolveUnitAuras,
  v1_0Catalog,
  type CourtDeadlySin,
} from "../rulesets/v1_0";

export type UnscriptedNoticeCategory =
  | "campaign_skill"
  | "battle_scar"
  | "exploration_loot"
  | "court_sin_spell"
  | "faction_mechanic"
  | "golem_formula";

export type UnscriptedQuipBucket =
  | "sultanate_assassins"
  | "court"
  | "black_grail"
  | "trench_pilgrims"
  | "heretic_legion"
  | "new_antioch"
  | "mercenaries"
  | "campaign_training"
  | "campaign_catchall";

export interface UnscriptedNotice {
  id: string;
  label: string;
  category: UnscriptedNoticeCategory;
  bucket: UnscriptedQuipBucket;
  banner: string;
  /** Specific missing-automation descriptor shown when expanding this item's row in RightSidebar. */
  descriptor: string;
  quip: string;
  /** True for post-battle / Exploration / roster-only rules requiring no in-match combat trigger. */
  isBookkeepingOnly?: boolean;
}

export const UNSCRIPTED_BASE_BANNER =
  "Base stats & weapons work — special rule skipped in v0.1";

export const UNSCRIPTED_DESCRIPTOR_BOOKKEEPING =
  "Campaign/Exploration bookkeeping rule — no in-match combat trigger needed";

export const UNSCRIPTED_DESCRIPTOR_GOETIC =
  "In-match Goetic power/trigger not automated in v0.1 — base stats & weapons work";

/* ============================================================================
 * Declarative Trench Companion Pre-Baked Stat Reconciliation (`TC_PREBAKED_DELTAS`)
 * ========================================================================== */

export type TcPrebakedStatTarget = "move" | "rangedDice" | "meleeDice" | "armour";

export type TcPrebakedReconcileStrategy =
  | "strip_prebaked_for_dynamic_evaluator"
  | "normalize_characteristic_once"
  | "replace_move_and_fly"
  | "reconcile_innate_and_equipped_armour";

export interface TcPrebakedDeltaRule {
  readonly id: string;
  readonly label: string;
  readonly stat: TcPrebakedStatTarget;
  readonly strategy: TcPrebakedReconcileStrategy;
  readonly delta?: number;
  readonly fixedMoveInches?: number;
  readonly fixedArmour?: number;
  readonly grantsFly?: boolean;
  readonly modelIds?: readonly string[];
  readonly factionIds?: readonly string[];
  readonly triggerTokenIds: readonly string[];
  readonly triggerTokenNames: readonly string[];
  readonly description: string;
}

/**
 * Single declarative source of truth for reconciling Trench Companion's pre-baked
 * exported model characteristics (`stat-move`, `stat-ranged`, `stat-melee`, `stat-armour`)
 * with Trench Box's live ruleset evaluators (`evaluateMove`, `evaluateAttack`, and
 * `resolveDefenderArmourSplit`) so no bonus or penalty is ever double-counted or dropped.
 */
export const TC_PREBAKED_DELTAS: readonly TcPrebakedDeltaRule[] = [
  {
    id: "restraining_muzzle_ranged",
    label: "Restraining Muzzle (Brought to Heel +1D Ranged)",
    stat: "rangedDice",
    strategy: "strip_prebaked_for_dynamic_evaluator",
    delta: 1,
    modelIds: ["md_yokefiend"],
    triggerTokenIds: ["eq_restrainingmuzzle"],
    triggerTokenNames: ["restraining muzzle"],
    description:
      "TC exports Muzzled Yoke Fiends with +1D pre-baked into stat-ranged; strip 1 pre-baked die so evaluateAttack applies Brought to Heel (+1D) exactly once.",
  },
  {
    id: "compound_eyes_helmet_ranged",
    label: "Compound Eyes Helmet (+1D Ranged)",
    stat: "rangedDice",
    strategy: "strip_prebaked_for_dynamic_evaluator",
    delta: 1,
    triggerTokenIds: ["eq_compoundeyeshelmet"],
    triggerTokenNames: ["compound eyes helmet"],
    description:
      "TC exports Compound Eyes Helmet wearers with +1D pre-baked into stat-ranged; strip 1 pre-baked die so evaluateAttack applies Compound Eyes Helmet (+1D) once.",
  },
  {
    id: "sloth_witch_knight_ranged",
    label: "Witch Knight (Sloth Hell Knight +1D Ranged)",
    stat: "rangedDice",
    strategy: "normalize_characteristic_once",
    delta: 1,
    modelIds: ["md_hellknight"],
    factionIds: [COURT_SIN_FACTION_IDS.sloth],
    triggerTokenIds: ["ab_witchknight", "rl_witchknight"],
    triggerTokenNames: ["witch knight"],
    description:
      "Ensures Sloth Hell Knights exported with 0D/omitted Ranged (and no Lost an Eye injury) normalize to +1D Ranged without double-dipping pre-baked +1D exports.",
  },
  {
    id: "anfarro_warriors_crown_melee",
    label: "Anfarro, Warrior's Crown (+1D Melee)",
    stat: "meleeDice",
    strategy: "normalize_characteristic_once",
    delta: 1,
    triggerTokenIds: ["eq_anfarrowarriorscrown"],
    triggerTokenNames: ["anfarro, warrior's crown", "anfarro warriors crown"],
    description:
      "Applies +1D Melee when stat-melee is omitted while preserving TC pre-baked stat-melee without double-dipping.",
  },
  {
    id: "red_brigade_attack_dog_melee",
    label: "Attack Dog (+1D Melee)",
    stat: "meleeDice",
    strategy: "normalize_characteristic_once",
    delta: 1,
    modelIds: ["md_trenchdogsoftheredbrigade"],
    triggerTokenIds: ["ab_attackdog"],
    triggerTokenNames: ["attack dog"],
    description:
      "Applies +1D Melee to Red Brigade Attack Dogs when stat-melee is omitted while keeping TC pre-baked +1D single-counted.",
  },
  {
    id: "locust_gait_move_fly",
    label: 'Locust Gait (6"/Flying)',
    stat: "move",
    strategy: "replace_move_and_fly",
    fixedMoveInches: 6,
    grantsFly: true,
    triggerTokenIds: ["eq_locustgait"],
    triggerTokenNames: ["locust gait"],
    description:
      'Replaces baseline Move with 6"/Flying when omitted or at <6" catalog baseline without double-dipping TC stat-move.',
  },
  {
    id: "craven_vassalage_move_fly",
    label: 'Craven Vassalage (6"/Flying, 50mm)',
    stat: "move",
    strategy: "replace_move_and_fly",
    fixedMoveInches: 6,
    grantsFly: true,
    triggerTokenIds: ["eq_cravenvassalage", "up_cravenvassalage"],
    triggerTokenNames: ["craven vassalage"],
    description:
      'Upgrades Hell Knight with Craven Vassalage to 6"/Flying (and 50mm base) without double-dipping TC stat-move.',
  },
  {
    id: "hellfly_host_move_fly",
    label: 'Hellfly Host (6"/Flying)',
    stat: "move",
    strategy: "replace_move_and_fly",
    fixedMoveInches: 6,
    grantsFly: true,
    triggerTokenIds: ["up_strain_hellflyhost", "up_hellflyhost"],
    triggerTokenNames: ["hellfly host"],
    description:
      'Replaces Thrall/Bereaved/Ravenous 5" baseline with 6"/Flying when omitted or unbaked without double-dipping TC stat-move.',
  },
  {
    id: "lust_desecrated_saint_profile",
    label: 'Lust Desecrated Saint (8"/Flying, -2 Armour)',
    stat: "move",
    strategy: "replace_move_and_fly",
    fixedMoveInches: 8,
    fixedArmour: -2,
    grantsFly: true,
    modelIds: ["md_desecratedsaint_lust", "md_desecratedsaint"],
    factionIds: [COURT_SIN_FACTION_IDS.lust],
    triggerTokenIds: ["ab_penetratinggaze", "ab_demonicaura_lust"],
    triggerTokenNames: ["penetrating gaze"],
    description:
      'Normalizes Flesh Divan of Lust Desecrated Saints to 8"/Flying and -2 fallback Armour without double-dipping TC stats.',
  },
  {
    id: "leg_wound_move",
    label: 'Leg Wound (-2" Move)',
    stat: "move",
    strategy: "normalize_characteristic_once",
    delta: -2,
    triggerTokenIds: ["in_leg", "in_legwound"],
    triggerTokenNames: ["leg wound"],
    description:
      'Applies -2" Move only when stat-move is omitted or at unbaked catalog baseline, never double-subtracting TC pre-baked stat-move (e.g. 4" Yeoman or 5" with +1" advancement).',
  },
  {
    id: "thunderbolt_of_alamut_move",
    label: 'Thunderbolt of Alamut (+2" Move)',
    stat: "move",
    strategy: "normalize_characteristic_once",
    delta: 2,
    triggerTokenIds: ["up_thunderboltofalamut"],
    triggerTokenNames: ["thunderbolt of alamut"],
    description:
      'Applies +2" Move only when stat-move is omitted or at unbaked catalog baseline, never double-adding to TC pre-baked 8" Assassin exports.',
  },
  {
    id: "unending_starvation_move",
    label: 'Unending Starvation (+1" Move)',
    stat: "move",
    strategy: "normalize_characteristic_once",
    delta: 1,
    triggerTokenIds: ["up_unendingstarvation", "up_strain_unendingstarvation"],
    triggerTokenNames: ["unending starvation"],
    description:
      'Applies +1" Move only when stat-move is omitted or at unbaked catalog baseline, never double-adding to TC pre-baked exports.',
  },
  {
    id: "standard_armour_reconcile",
    label: "Standard / Holy Icon Armour (-1 Armour & Innate -1 Profiles)",
    stat: "armour",
    strategy: "reconcile_innate_and_equipped_armour",
    delta: -1,
    modelIds: [
      "md_sisterofsaintcosmas",
      "md_combatbiologist",
      "md_combatmedic",
      "md_combatmedic_freestateofprussia",
      "md_observer",
      "md_communicantantitankhunter",
      "md_amalgam",
    ],
    triggerTokenIds: ["eq_standardarmour", "eq_holyiconarmour"],
    triggerTokenNames: ["standard armour", "standard armor", "holy icon armour"],
    description:
      "Populates -1 Armour when stat-armour is omitted and strips duplicate -1 innate+equipped double-bakes on Mercenary/Faction innate -1 profiles.",
  },
  {
    id: "reinforced_armour_reconcile",
    label: "Reinforced / Infernal Iron / Damascus / Fly / Tarnished Armour (-2 Armour & Innate -2 Profiles)",
    stat: "armour",
    strategy: "reconcile_innate_and_equipped_armour",
    delta: -2,
    modelIds: [
      "md_witchburner",
      "md_scriptureguardian",
      "md_goeticwarlock",
      "md_mamlukfaris",
      "md_sineater",
      "md_anointedheavyinfantry",
      "md_anointedhereticraiders",
      "md_hellknight",
      "md_pitlocust",
      "md_sipahi",
    ],
    triggerTokenIds: [
      "eq_reinforcedarmour",
      "eq_infernalironarmour",
      "eq_damascusarmour",
      "eq_armourofthefly",
      "eq_tarnishedarmour",
    ],
    triggerTokenNames: [
      "reinforced armour",
      "reinforced armor",
      "infernal iron armour",
      "damascus armour",
      "armour of the fly",
      "tarnished armour",
    ],
    description:
      "Populates -2 Armour when stat-armour is omitted and strips duplicate -2 innate+equipped double-bakes on Mercenary/Faction innate -2 profiles.",
  },
  {
    id: "engineer_body_armour_reconcile",
    label: "Engineer Body Armour (-2 Armour)",
    stat: "armour",
    strategy: "reconcile_innate_and_equipped_armour",
    delta: -2,
    modelIds: ["md_combatengineer", "md_combatengineer_freestateofprussia"],
    triggerTokenIds: ["eq_engineerbodyarmour"],
    triggerTokenNames: ["engineer body armour", "engineer body armor"],
    description:
      "Populates -2 Engineer Body Armour when stat-armour is omitted and strips duplicate -2 innate+equipped double-bakes (-4 -> -2).",
  },
  {
    id: "alchemist_armour_reconcile",
    label: "Alchemist Armour (-2 Armour)",
    stat: "armour",
    strategy: "reconcile_innate_and_equipped_armour",
    delta: -2,
    modelIds: ["md_jabireanalchemist"],
    triggerTokenIds: ["eq_alchemistarmour"],
    triggerTokenNames: ["alchemist armour", "alchemist armor"],
    description:
      "Populates -2 Alchemist Armour when stat-armour is omitted and keeps pre-baked -2 single-counted.",
  },
  {
    id: "machine_armour_reconcile",
    label: "Machine / Celtic Machine / Cobar / Ducal Winged Armour (-3 Armour & Innate -3 Profiles)",
    stat: "armour",
    strategy: "reconcile_innate_and_equipped_armour",
    delta: -3,
    modelIds: [
      "md_mechanisedheavyinfantry",
      "md_mechanisedheavyinfantry_alba",
      "md_mechanisedheavyinfantry_freestateofprussia",
      "md_anchoriteshrine",
      "md_anchoriteshrine_processionofthesacredaffliction",
      "md_anchoriteshrine_saintmethodius",
      "md_warwolfassaultbeast",
      "md_desecratedsaint",
    ],
    triggerTokenIds: [
      "eq_machinearmour",
      "eq_highlandmachinearmour",
      "up_machinearmour",
      "up_highlandmachinearmour",
      "eq_armourofcobar",
      "eq_ducalwingedarmour",
    ],
    triggerTokenNames: [
      "machine armour",
      "machine armor",
      "celtic machine armour",
      "celtic machine armor",
      "armour of cobar",
      "ducal winged armour",
    ],
    description:
      "Populates -3 Armour when stat-armour is omitted and clamps innate/equipped Machine Armour profiles at the -3 ruleset armour cap.",
  },
  {
    id: "shield_armour_reconcile",
    label: "Trench / Holy Icon / Fire / Black Grail Shield (-1 Armour)",
    stat: "armour",
    strategy: "reconcile_innate_and_equipped_armour",
    delta: -1,
    triggerTokenIds: [
      "eq_trenchshield",
      "eq_holyiconshield",
      "eq_fireshield",
      "eq_blackgrailshield",
    ],
    triggerTokenNames: [
      "trench shield",
      "holy icon shield",
      "fire shield",
      "black grail shield",
    ],
    description:
      "Combines -1 Shield modifier with suit/innate Armour when stat-armour is omitted while preventing innate+equipped double-dips.",
  },
];

const TC_ARMOUR_TOKEN_DELTAS: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  for (const rule of TC_PREBAKED_DELTAS) {
    if (
      rule.strategy === "reconcile_innate_and_equipped_armour" &&
      typeof rule.delta === "number"
    ) {
      for (const id of rule.triggerTokenIds) {
        map.set(id.toLowerCase(), rule.delta);
      }
      for (const nm of rule.triggerTokenNames) {
        map.set(nm.toLowerCase(), rule.delta);
      }
    }
  }
  return map;
})();

export interface ReconcileTcPrebakedModelInput {
  rawModelLower: string;
  modelName: string;
  matchedCatalogModel: RulesetCatalog["models"][string] | undefined;
  inferredFactionId?: string;
  rawMoveField: unknown;
  rawMeleeField: unknown;
  rawRangedField: unknown;
  rawArmourField: unknown;
  keywordRefs: readonly UnitLoadoutEntryRef[];
  equipment: readonly UnitLoadoutEquipmentRef[];
  abilities: readonly UnitLoadoutEntryRef[];
  upgrades: readonly UnitLoadoutEntryRef[];
  advancements: readonly UnitLoadoutEntryRef[];
  injuries: readonly UnitLoadoutEntryRef[];
  ruleset: RulesetConstants;
}

export interface ReconciledTcPrebakedModelStats {
  move: number;
  fly: boolean;
  meleeDice: number | null;
  rangedDice: number | null;
  armour: number;
  appliedRuleIds: string[];
}

function entryMatchesRuleTokens(
  entries: readonly { id: string; name: string }[],
  rule: TcPrebakedDeltaRule
): boolean {
  const idSet = new Set(rule.triggerTokenIds.map((t) => t.toLowerCase()));
  const nameSet = new Set(rule.triggerTokenNames.map((t) => t.toLowerCase()));
  return entries.some((e) => {
    const lid = e.id.trim().toLowerCase();
    const lnm = e.name
      .trim()
      .toLowerCase()
      .replace(/\s*\((?:x|×)\d+\)\s*$/i, "");
    return idSet.has(lid) || nameSet.has(lnm);
  });
}

function countMatchingStackedEntries(
  entries: readonly UnitLoadoutEntryRef[],
  matchIds: readonly string[],
  matchNamePrefix: RegExp
): number {
  const idSet = new Set(matchIds.map((s) => s.toLowerCase()));
  let count = 0;
  for (const entry of entries) {
    const low = entry.id.trim().toLowerCase();
    const nm = entry.name.trim().toLowerCase();
    if (idSet.has(low) || matchNamePrefix.test(nm)) {
      const mult = entry.name.match(/\((?:x|×)(\d+)\)/i);
      count += mult ? Math.max(1, Number.parseInt(mult[1], 10)) : 1;
    }
  }
  return count;
}

function resolveEquipmentArmourModifier(
  catalog: RulesetCatalog,
  rawId: string,
  rawName?: string
): number {
  const lowId = rawId.trim().toLowerCase();
  const canonId = (resolveCanonicalEquipmentId(catalog, lowId) ?? lowId).toLowerCase();
  const catEq = catalog.equipment[canonId] ?? catalog.equipment[lowId];
  if (catEq) {
    const cat = catEq.category.toLowerCase();
    if (cat === "armour" || cat === "shield") {
      const m = (catEq.keywords ?? [])
        .join(" ")
        .match(/([+-]?\d+)\s+INJURY\s+MODIFIER/i);
      if (m) {
        const val = Number.parseInt(m[1], 10);
        if (val < 0) return val;
      }
    }
  }
  const directById =
    TC_ARMOUR_TOKEN_DELTAS.get(canonId) ?? TC_ARMOUR_TOKEN_DELTAS.get(lowId);
  if (typeof directById === "number") return directById;
  if (rawName) {
    const directByName = TC_ARMOUR_TOKEN_DELTAS.get(rawName.trim().toLowerCase());
    if (typeof directByName === "number") return directByName;
  }
  return 0;
}

/**
 * Pure declarative reconciliation helper driven by `TC_PREBAKED_DELTAS`.
 */
export function reconcileTcPrebakedModelStats(
  input: ReconcileTcPrebakedModelInput
): ReconciledTcPrebakedModelStats {
  const {
    rawModelLower,
    modelName,
    matchedCatalogModel,
    inferredFactionId,
    rawMoveField,
    rawMeleeField,
    rawRangedField,
    rawArmourField,
    keywordRefs,
    equipment,
    abilities,
    upgrades,
    advancements,
    injuries,
    ruleset,
  } = input;

  const appliedRuleIds: string[] = [];
  const allEntries: { id: string; name: string }[] = [
    ...equipment,
    ...abilities,
    ...upgrades,
    ...advancements,
    ...injuries,
  ];
  const resolvedModelId = (matchedCatalogModel?.id ?? rawModelLower).toLowerCase();

  // 1. Move & Fly (`replace_move_and_fly` + `normalize_characteristic_once`)
  const locustRule = TC_PREBAKED_DELTAS.find((r) => r.id === "locust_gait_move_fly")!;
  const cravenRule = TC_PREBAKED_DELTAS.find((r) => r.id === "craven_vassalage_move_fly")!;
  const hellflyRule = TC_PREBAKED_DELTAS.find((r) => r.id === "hellfly_host_move_fly")!;
  const lustSaintRule = TC_PREBAKED_DELTAS.find(
    (r) => r.id === "lust_desecrated_saint_profile"
  )!;

  const carriesLocustGait = entryMatchesRuleTokens(equipment, locustRule);
  const carriesCravenVassalage = entryMatchesRuleTokens(allEntries, cravenRule);
  const carriesHellflyHost = entryMatchesRuleTokens(upgrades, hellflyRule);
  const carriesArmourOfTheFly = equipment.some(
    (e) =>
      e.id.trim().toLowerCase() === "eq_armourofthefly" ||
      /armour of the fly/i.test(e.name)
  );
  const isDesecratedSaintModel =
    rawModelLower.startsWith("md_desecratedsaint") ||
    resolvedModelId.startsWith("md_desecratedsaint") ||
    /\bdesecrated saint\b/i.test(modelName);
  const isLustSaintImport =
    rawModelLower === "md_desecratedsaint_lust" ||
    resolvedModelId === "md_desecratedsaint_lust" ||
    (isDesecratedSaintModel &&
      (inferredFactionId === COURT_SIN_FACTION_IDS.lust ||
        entryMatchesRuleTokens(abilities, lustSaintRule)));

  if (carriesLocustGait) appliedRuleIds.push(locustRule.id);
  if (carriesCravenVassalage) appliedRuleIds.push(cravenRule.id);
  if (carriesHellflyHost) appliedRuleIds.push(hellflyRule.id);
  if (isLustSaintImport) appliedRuleIds.push(lustSaintRule.id);

  const rawCatalogMove = isLustSaintImport
    ? 8
    : matchedCatalogModel?.movement ?? matchedCatalogModel?.defaultMove ?? 6;
  const hasSixInchFlyReplacement =
    !carriesArmourOfTheFly &&
    (carriesLocustGait || carriesCravenVassalage || carriesHellflyHost);
  const charBaseMove = carriesArmourOfTheFly
    ? Math.max(8, rawCatalogMove)
    : hasSixInchFlyReplacement
    ? Math.max(6, rawCatalogMove)
    : rawCatalogMove;
  const fallbackFly = Boolean(
    matchedCatalogModel?.fly ||
      carriesArmourOfTheFly ||
      carriesLocustGait ||
      carriesCravenVassalage ||
      carriesHellflyHost ||
      isLustSaintImport
  );

  const rawMoveMissing =
    rawMoveField === undefined ||
    rawMoveField === null ||
    (typeof rawMoveField === "string" && rawMoveField.trim() === "");

  const parsedMoveFly = parseMoveAndFly(
    rawMoveField,
    keywordRefs,
    charBaseMove,
    fallbackFly
  );
  let move =
    isLustSaintImport && parsedMoveFly.move === 6
      ? 8
      : carriesArmourOfTheFly && Math.abs(parsedMoveFly.move - rawCatalogMove) < 0.01
      ? Math.max(8, rawCatalogMove)
      : hasSixInchFlyReplacement && Math.abs(parsedMoveFly.move - rawCatalogMove) < 0.01
      ? Math.max(6, rawCatalogMove)
      : parsedMoveFly.move;
  const fly = parsedMoveFly.fly || fallbackFly;

  let netMoveCharDelta = 0;
  for (const rule of TC_PREBAKED_DELTAS) {
    if (rule.stat === "move" && rule.strategy === "normalize_characteristic_once") {
      if (entryMatchesRuleTokens(allEntries, rule)) {
        netMoveCharDelta += rule.delta ?? 0;
        appliedRuleIds.push(rule.id);
      }
    }
  }
  // Guard 1: apply unbaked Move deltas ONLY when stat-move was omitted or at unbaked catalog baseline
  if (
    netMoveCharDelta !== 0 &&
    (rawMoveMissing || Math.abs(move - charBaseMove) < 0.01)
  ) {
    move = Math.max(0, move + netMoveCharDelta);
  }

  // 2. Melee & Ranged Characteristic Reconciliation
  const rawMeleeOmitted = rawMeleeField === undefined;
  let meleeDice = parseNullableStatDice(rawMeleeField);
  let rangedDice = parseNullableStatDice(rawRangedField);

  const anfarroRule = TC_PREBAKED_DELTAS.find(
    (r) => r.id === "anfarro_warriors_crown_melee"
  )!;
  if (entryMatchesRuleTokens(equipment, anfarroRule)) {
    appliedRuleIds.push(anfarroRule.id);
    if (rawMeleeOmitted) {
      meleeDice = (matchedCatalogModel?.meleeDice ?? 0) + (anfarroRule.delta ?? 1);
    }
  }

  const attackDogRule = TC_PREBAKED_DELTAS.find(
    (r) => r.id === "red_brigade_attack_dog_melee"
  )!;
  if (
    (resolvedModelId === "md_trenchdogsoftheredbrigade" ||
      rawModelLower === "md_trenchdogsoftheredbrigade") &&
    entryMatchesRuleTokens(allEntries, attackDogRule)
  ) {
    appliedRuleIds.push(attackDogRule.id);
    if (rawMeleeOmitted) {
      meleeDice = (matchedCatalogModel?.meleeDice ?? 0) + (attackDogRule.delta ?? 1);
    }
  }

  const lostAnEyePenalty = countMatchingStackedEntries(
    injuries,
    ["in_lostaneye", "in_lostan"],
    /^lost an eye\b/
  );
  const rangedProficiencyBonus = countMatchingStackedEntries(
    advancements,
    ["sk_rangedproficiency", "sk_marksman"],
    /^ranged proficiency\b/
  );

  const muzzleRule = TC_PREBAKED_DELTAS.find(
    (r) => r.id === "restraining_muzzle_ranged"
  )!;
  const isYokeFiendImport =
    rawModelLower === "md_yokefiend" ||
    resolvedModelId === "md_yokefiend" ||
    /^yoke fiends?$/i.test(modelName.trim());
  if (isYokeFiendImport && entryMatchesRuleTokens(equipment, muzzleRule)) {
    appliedRuleIds.push(muzzleRule.id);
    if (rangedDice !== null) {
      const baseCatalogRanged = matchedCatalogModel?.rangedDice ?? 0;
      const expectedUnmuzzledRanged =
        baseCatalogRanged - lostAnEyePenalty + rangedProficiencyBonus;
      if (rangedDice > expectedUnmuzzledRanged) {
        rangedDice -= muzzleRule.delta ?? 1;
      }
    }
  }

  const compoundHelmetRule = TC_PREBAKED_DELTAS.find(
    (r) => r.id === "compound_eyes_helmet_ranged"
  )!;
  if (entryMatchesRuleTokens(equipment, compoundHelmetRule)) {
    appliedRuleIds.push(compoundHelmetRule.id);
    if (rangedDice !== null) {
      const hasCompanionOfFly = upgrades.some(
        (u) =>
          u.id.trim().toLowerCase() === "up_plagueknightrankcompanionofthefly" ||
          u.name.trim().toLowerCase() === "knight companion of the fly"
      );
      const meleeCat = matchedCatalogModel?.meleeDice ?? 0;
      const companionOnRanged =
        hasCompanionOfFly && (meleeDice ?? meleeCat) <= meleeCat ? 1 : 0;
      const baseCatalogRanged = matchedCatalogModel?.rangedDice ?? 0;
      const expectedUnhelmetedRanged =
        baseCatalogRanged -
        lostAnEyePenalty +
        rangedProficiencyBonus +
        companionOnRanged;
      if (rangedDice > expectedUnhelmetedRanged) {
        rangedDice -= compoundHelmetRule.delta ?? 1;
      }
    }
  }

  const witchKnightRule = TC_PREBAKED_DELTAS.find(
    (r) => r.id === "sloth_witch_knight_ranged"
  )!;
  const isHellKnightModel =
    resolvedModelId === "md_hellknight" || rawModelLower === "md_hellknight";
  if (
    isHellKnightModel &&
    (inferredFactionId === COURT_SIN_FACTION_IDS.sloth ||
      entryMatchesRuleTokens(abilities, witchKnightRule)) &&
    lostAnEyePenalty === 0 &&
    (rangedDice === null || rangedDice < 1)
  ) {
    appliedRuleIds.push(witchKnightRule.id);
    rangedDice = 1;
  }

  // 3. Innate & Equipped Armour Reconciliation (Standard/Reinforced/Machine/Engineer/Alchemist/Mercenary/Shield)
  const rawArmourMissing =
    rawArmourField === undefined ||
    rawArmourField === null ||
    rawArmourField === "";

  const innateEquipIds = new Set<string>(
    (matchedCatalogModel?.innateEquipment ?? []).map((id) =>
      (resolveCanonicalEquipmentId(ruleset.catalog, id) ?? id).toLowerCase()
    )
  );
  const equippedCanonIds = new Map<string, string>();
  for (const eq of equipment) {
    const canon = (
      resolveCanonicalEquipmentId(ruleset.catalog, eq.id) ?? eq.id.trim()
    ).toLowerCase();
    if (canon) {
      equippedCanonIds.set(canon, eq.name);
    }
  }
  for (const up of upgrades) {
    const lowUp = up.id.trim().toLowerCase();
    if (lowUp === "up_machinearmour" || lowUp === "up_highlandmachinearmour") {
      equippedCanonIds.set(lowUp, up.name);
    }
  }

  let intrinsicResidualArmour = isLustSaintImport
    ? -2
    : matchedCatalogModel?.armour ?? 0;
  let innateEquipArmourSum = 0;
  for (const innId of innateEquipIds) {
    const mod = resolveEquipmentArmourModifier(ruleset.catalog, innId);
    if (mod < 0) {
      innateEquipArmourSum += mod;
      intrinsicResidualArmour = Math.min(0, intrinsicResidualArmour - mod);
    }
  }
  if (
    isDesecratedSaintModel &&
    (innateEquipIds.has("eq_cloakofthemorningstar") ||
      equippedCanonIds.has("eq_cloakofthemorningstar"))
  ) {
    intrinsicResidualArmour = 0;
  }

  const activeEquipIds = new Set<string>([
    ...innateEquipIds,
    ...equippedCanonIds.keys(),
  ]);
  let gearArmourMod = 0;
  let explicitEquippedArmourMod = 0;
  for (const eqId of activeEquipIds) {
    const mod = resolveEquipmentArmourModifier(
      ruleset.catalog,
      eqId,
      equippedCanonIds.get(eqId)
    );
    if (mod < 0) {
      gearArmourMod += mod;
    }
  }
  for (const [eqId, eqName] of equippedCanonIds.entries()) {
    const mod = resolveEquipmentArmourModifier(ruleset.catalog, eqId, eqName);
    if (mod < 0) {
      explicitEquippedArmourMod += mod;
    }
  }
  if (
    isDesecratedSaintModel &&
    activeEquipIds.has("eq_cloakofthemorningstar") &&
    gearArmourMod === 0
  ) {
    const cloakEq = ruleset.catalog.equipment.eq_cloakofthemorningstar;
    const cm = `${(cloakEq?.keywords ?? []).join(" ")} ${
      cloakEq?.rulesText ?? ""
    }`.match(/(-?\d+)\s+INJURY\s+MODIFIER/i);
    if (cm) {
      gearArmourMod += Number.parseInt(cm[1], 10);
    }
  }

  for (const rule of TC_PREBAKED_DELTAS) {
    if (rule.strategy === "reconcile_innate_and_equipped_armour") {
      const modelMatch = Boolean(
        rule.modelIds?.some(
          (mid) => mid === resolvedModelId || mid === rawModelLower
        )
      );
      if (modelMatch || entryMatchesRuleTokens(allEntries, rule)) {
        appliedRuleIds.push(rule.id);
      }
    }
  }

  const expectedUncappedArmour = intrinsicResidualArmour + gearArmourMod;
  const expectedCappedArmour = Math.max(
    ruleset.dice.armourCap,
    expectedUncappedArmour
  );

  // Detect duplicate innate + equipped armour double-bake (e.g. -2 innate profile + -2 Engineer/Reinforced Armour = -4)
  const innateDoubleDipDelta =
    innateEquipArmourSum < 0
      ? innateEquipArmourSum
      : intrinsicResidualArmour < 0 && explicitEquippedArmourMod < 0
      ? Math.max(intrinsicResidualArmour, explicitEquippedArmourMod)
      : 0;

  let armour: number;
  if (rawArmourMissing) {
    armour = expectedCappedArmour;
  } else {
    const rawParsedArmour = parseStatArmour(rawArmourField);
    if (
      innateDoubleDipDelta < 0 &&
      rawParsedArmour === expectedUncappedArmour + innateDoubleDipDelta
    ) {
      armour = expectedCappedArmour;
    } else {
      armour = Math.max(ruleset.dice.armourCap, rawParsedArmour);
    }
  }

  return {
    move,
    fly,
    meleeDice,
    rangedDice,
    armour,
    appliedRuleIds,
  };
}

export const UNSCRIPTED_DESCRIPTOR_IN_MATCH =
  "In-match aura/trigger not automated in v0.1 — base stats & weapons work";

/**
 * Set 1 (Explicit Allowlist): ONLY rules whose full v1.1 in-match behavior is 100% automated.
 * Explicitly excludes partial/unscripted items (`eq_vengefulscripture`, `eq_plagueblade`,
 * `eq_blackspotrifle`, `eq_bestialskincloak`, `eq_ruinouspernach`, `in_handwound`,
 * `sk_standfirm`, `sk_hardasnails`, `sk_sixthsense`, `up_goetic_slavemaster`,
 * `up_goetic_wrath_chargeofhatred`, etc.).
 */
export const FULLY_SCRIPTED_IN_MATCH_IDS: ReadonlySet<string> = new Set([
  // Fully automated cross-faction & non-Court/Grail/Sultanate abilities
  "ab_abioticlife",
  "ab_absolutefaith",
  "ab_agile",
  "ab_artificialbody",
  "ab_artificiallife",
  "ab_assaultdrill",
  "ab_auxiliasorcerer",
  "ab_bulky",
  "ab_bulkytank",
  "ab_celticbulk",
  "ab_corpsecandles",
  "ab_darkblessing",
  "ab_fourpaws",
  "ab_levitate",
  "ab_lightskirmishers",
  "ab_lopingdash",
  "ab_mountaineer",
  "ab_notofthisearth",
  "ab_onwardchristiansoldiers",
  "ab_plagueriddenflesh",
  "ab_scriptureguardian_slow",
  "ab_shadowwalker",
  "ab_shockcharge",
  "ab_slow",
  "ab_slowandcreeping",
  "ab_stealthgenerator",
  "ab_undeadfortitude",
  "ab_undeadhorror",
  "ab_unholyhymns",

  // Fully automated cross-faction upgrades
  "up_shadowwalker",
  "up_goetic_shadowwalker",
  "up_alchemicalformulae_regenerativetissue",
  "up_machinearmour",
  "up_highlandmachinearmour",
  "up_tankpalanquin",
  "up_troopflag",
  "up_corpsecandles",
  "up_auxiliasorcerer",
  "up_lightskirmishers",

  // Fully automated trauma scars (Milestone 5A)
  "in_chestwound",
  "in_chest",
  "in_legwound",
  "in_leg",
  "in_severenervedamage",
  "in_severe",

  // Fully automated campaign advancement skills
  "sk_assassinate",
  "sk_athletic",
  "sk_davidandgoliath",
  "sk_dodge",
  "sk_eyesofthefly",
  "sk_headshot",
  "sk_hunter",
  "sk_knightoftheflies",
  "sk_nimble",
  "sk_notofthisearth",
  "sk_parry",
  "sk_regicidal",
  "sk_relentlesscharge",
  "sk_sadistic",
  "sk_shadowstalker",
  "sk_shadowwalker",
  "sk_sharpeyes",
  "sk_snipersnest",
  "sk_sprinter",
  "sk_strengthofsamson",

  // Fully automated special-rule Battlekit / Glory items
  "eq_alchemistarmour",
  "eq_apollyonsember",
  "eq_automaticrifle",
  "eq_submachinegun",
  "eq_heavyshotgun",
  "eq_sniperrifle",
  "eq_sniperscope",
  "eq_silencedpistol",
  "eq_flail",
  "eq_lessermarkofcain",
  "eq_lockofsamsonshair",
  "eq_incendiarygrenades",
  "eq_satchelcharge",
  "eq_misericordia",
  "eq_antitankhammer",
  "eq_machinearmour",
  "eq_highlandmachinearmour",
  "eq_ducalwingedarmour",
  "eq_graildevotee",
  "eq_tankpalanquin",
  "eq_heavyballisticshield",
  "eq_shovel",
  "eq_chthonicvessel",
  "eq_saintsreliquary",
  "eq_martyrdompills",
  "eq_troopflag",
  "eq_catherinewheel",
  "eq_damascusarmour",
  "eq_bayonet",
  "eq_alchemicalammunition",
  "eq_corrosiveammunition",
  "eq_incendiaryammunition",
  "eq_contractincendiaryammunition",
  "eq_mamlukgreatsword",
  "eq_spearofthesynod",
  "eq_unarmed_nopenalty",
  "sk_silveredtongue",
  "sk_ruinousgospelaction",
  "ab_ruinousgospel",
  ...CORE_GEAR_SCRIPTED_IDS,
  ...MUSICAL_INSTRUMENT_SCRIPTED_IDS,
  ...COURT_SCRIPTED_IDS,
  ...BLACK_GRAIL_SCRIPTED_IDS,
  ...IRON_SULTANATE_SCRIPTED_IDS,
  ...NEW_ANTIOCH_SCRIPTED_IDS,
  ...HERETIC_SCRIPTED_IDS,
  ...PILGRIM_SCRIPTED_IDS,
  ...MERCENARIES_SCRIPTED_IDS,
]);

/**
 * Set 2 (Explicit Allowlist): Rules whose entire v1.1 effect is already baked into exported
 * `stat-*` or `keywords[]` — emit NO `⚠ v0.1` badge.
 * Intentionally excludes injuries/skills with unscripted in-match triggers
 * (`in_severenervedamage`, `in_chestwound`, `in_handwound`, `in_legwound`, `sk_sprinter`, `sk_strengthofsamson`).
 */
export const PURE_STAT_OR_KEYWORD_BAKED_IDS: ReadonlySet<string> = new Set([
  "sk_meleeproficiency",
  "sk_rangedproficiency",
  "in_lostaneye",
  "in_lostan",
  "in_muscledamage",
  "in_muscle",
  "in_lostarm",
  "in_lost",
  "in_headwound",
  "in_head",
  "in_hardened",
  "in_fullrecovery",
  "up_swissguard",
  "up_alchemicalformulae_hawkeyes",
  "up_alchemicalformulae_inhumanstrength",
  "up_alchemicalformulae_terrifyingappearance",
  "up_alchemicalformulae_sealofsolomon",
  "up_alchemicalformulae_enslavedmind",
  "up_alchemicalformulae_humanhands",
  "up_alchemicalformulae_massivesize",
  "up_alchemicalformulae_wings",
  "up_alchemicalformulae_twoheads",
  // Pure keyword/meta carriers
  "ab_strong",
  "ab_amalgamstrong",
  "ab_tough",
  "ab_assaultbeast",
  "ab_troopflag",
  "rl_slow",
  "rl_undeadhorror",
  ...COURT_BAKED_IDS,
  ...BLACK_GRAIL_BAKED_IDS,
  ...IRON_SULTANATE_BAKED_IDS,
  ...NEW_ANTIOCH_BAKED_IDS,
  ...HERETIC_BAKED_IDS,
  ...PILGRIM_BAKED_IDS,
  ...MERCENARIES_BAKED_IDS,
]);

/**
 * Set 3 (Explicit Allowlist): Post-battle / Exploration / roster-only bookkeeping rules
 * with no in-match combat trigger needed (labeled as Campaign bookkeeping, NOT broken automation).
 */
export const CAMPAIGN_BOOKKEEPING_ONLY_IDS: ReadonlySet<string> = new Set([
  "sk_scavenger",
  "sk_badcompany",
  "sk_friendsinhighplaces",
  "sk_champion",
  "sk_seek",
  "sk_quartermaster",
  "sk_veteran",
  "sk_mentor",
  "sk_patron",
  "sk_merchant",
  "sk_relicseeker",
  "sk_explorer",
  "sk_scout",
  "eq_hallowedanchorite",
  "eq_knighthood",
  "eq_battlefieldtitle",
  "eq_trenchdog",
  "eq_fieldhospital",
  "eq_resurrectionengine",
  "eq_salvagegolem",
  "up_plagueknightrankbutcherking",
  "in_captured",
  "in_robbed",
  "in_minor",
  "in_minorwound",
  "in_expensive",
  "in_expensivetreatment",
  "in_dark",
  "in_darkmemory",
  "in_bitter",
  "in_bitterlessons",
  "in_prominent",
  "in_facialscar",
  ...COURT_CAMPAIGN_IDS,
  ...BLACK_GRAIL_CAMPAIGN_IDS,
  ...IRON_SULTANATE_CAMPAIGN_IDS,
  ...NEW_ANTIOCH_CAMPAIGN_IDS,
  ...HERETIC_CAMPAIGN_IDS,
  ...PILGRIM_CAMPAIGN_IDS,
  ...MERCENARIES_CAMPAIGN_IDS,
]);

const CAMPAIGN_BOOKKEEPING_ONLY_NAMES = new Set([
  "scavenger",
  "friends in high places",
  "bad company",
  "champion",
  "minor wound",
  "expensive treatment",
  "dark memory",
  "bitter lessons",
  "prominent scar",
  "facial scar",
  "captured",
  "robbed",
  "knighthood",
  "battlefield title",
  "trench companion ownership",
  "hallowed anchorite",
  "seek",
  "relic seeker",
  "quartermaster",
  "esau's bargain",
  "mammonite trade network",
  "the prince of greed",
  "envious eyes",
]);

/**
 * Special-rule Battlekit items whose catalog `rulesText` may currently be empty from PDF extraction,
 * ensuring they still wear `⚠ v0.1` instead of being mistaken for plain keyword-only gear.
 */
const SPECIAL_RULE_EQUIPMENT_WITHOUT_RULES_TEXT = new Set([
  "eq_boardingaxe",
  "eq_sharktoothtalisman",
  "eq_bellsofwarding",
  "eq_blessedmillstone",
  "eq_bloodcloak",
  "eq_communicantcross",
  "eq_holyrelic",
  "eq_ironcapirote",
  "eq_penitentsphylactery",
  "eq_raggedvestments",
  "eq_unholyrelic",
  "eq_wreckerstorch",
]);

export function resolveUnscriptedDescriptor(
  id: string,
  label: string,
  category: UnscriptedNoticeCategory
): string {
  const lowId = id.trim().toLowerCase();
  const cleanName = label
    .trim()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
    .toLowerCase();
  if (
    category === "exploration_loot" ||
    CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(lowId) ||
    CAMPAIGN_BOOKKEEPING_ONLY_NAMES.has(cleanName)
  ) {
    return UNSCRIPTED_DESCRIPTOR_BOOKKEEPING;
  }
  if (category === "court_sin_spell") {
    return UNSCRIPTED_DESCRIPTOR_GOETIC;
  }
  return UNSCRIPTED_DESCRIPTOR_IN_MATCH;
}

export const UNSCRIPTED_LORE_QUIPS: Readonly<Record<UnscriptedQuipBucket, string>> = {
  sultanate_assassins:
    "Quarantined for timeline stability until v0.2 — Ctrl+Z refuses to negotiate with the Old Man of the Mountain.",
  court:
    "Infernal bureaucracy deadlock — the other five chairs are still arguing over turn priority (v0.2).",
  black_grail:
    "Sealed under browser biohazard protocols — Beelzebub's soup needs extra state hooks in v0.2.",
  trench_pilgrims:
    "Explosive martyrdom and friendly-fire morale beatings temporarily suspended by Synod HR until v0.2.",
  heretic_legion:
    "Hijacking the opponent's pathfinding nodes violates browser Geneva Conventions — exorcism scheduled for v0.2.",
  new_antioch:
    "Paperwork stalled in the Duke's War Office — standard-issue rifle still shoots fine (v0.2).",
  mercenaries:
    "Glory cheque cleared — extra-dimensional stomach and turn-hijack paperwork pending in v0.2.",
  campaign_training:
    "Veteran campaign training exceeds v0.1 referee pay grade — base profile active.",
  campaign_catchall:
    "Mid-campaign trauma exceeds v0.1 referee pay grade — base profile active.",
};

export function getFactionUnscriptedQuipBucket(
  factionId?: string | null
): UnscriptedQuipBucket {
  const low = (factionId ?? "").trim().toLowerCase();
  if (!low) return "campaign_catchall";
  if (low.includes("ironsultanate") || low.includes("alamut")) {
    return "sultanate_assassins";
  }
  if (low.includes("courtofthesevenheadedserpent")) {
    return "court";
  }
  if (low.includes("blackgrail") || low.includes("greathunger")) {
    return "black_grail";
  }
  if (low.includes("trenchpilgrim") || low.includes("sacredaffliction")) {
    return "trench_pilgrims";
  }
  if (low.includes("heretic")) {
    return "heretic_legion";
  }
  if (low.includes("newantioch") || low.includes("papal") || low.includes("prussia")) {
    return "new_antioch";
  }
  return "campaign_catchall";
}

function isSpecialRuleEquipment(
  canonId: string,
  catalog: RulesetCatalog
): boolean {
  if (SPECIAL_RULE_EQUIPMENT_WITHOUT_RULES_TEXT.has(canonId)) return true;
  const catEq = resolveCatalogEquipment(catalog, canonId);
  if (!catEq) {
    // Unknown / custom / uncatalogued equipment defaults to special-rule so nothing slips silently
    return true;
  }
  const allKws = [...(catEq.keywords ?? []), ...(catEq.modifiers ?? [])].map((k) =>
    k.trim().toUpperCase()
  );
  if (allKws.some((k) => k.includes("INFECTION"))) {
    return true;
  }
  const rt = (catEq.rulesText ?? "").trim();
  if (rt.length > 3) {
    return true;
  }
  if ((catEq.specialRules ?? []).some((sr) => sr.trim().length > 3)) {
    return true;
  }
  return false;
}

export function classifyUnitUnscriptedNotices(input: {
  loadout?: UnitLoadout | null;
  factionId?: string | null;
  catalog?: RulesetCatalog;
}): UnscriptedNotice[] {
  const loadout = input.loadout;
  if (!loadout) return [];

  const catalog = input.catalog ?? v1_0Catalog;
  const factionBucket = getFactionUnscriptedQuipBucket(input.factionId);
  const seen = new Set<string>();
  const out: UnscriptedNotice[] = [];

  const push = (
    id: string,
    label: string,
    category: UnscriptedNoticeCategory,
    bucket: UnscriptedQuipBucket,
    isBookkeepingOnly = false
  ) => {
    const key = `${category}::${id.trim().toLowerCase() || label.trim().toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const resolvedId = id.trim() || label.trim();
    const resolvedLabel = label.trim() || id.trim();
    out.push({
      id: resolvedId,
      label: resolvedLabel,
      category,
      bucket,
      banner: UNSCRIPTED_BASE_BANNER,
      descriptor: isBookkeepingOnly
        ? UNSCRIPTED_DESCRIPTOR_BOOKKEEPING
        : resolveUnscriptedDescriptor(resolvedId, resolvedLabel, category),
      quip: UNSCRIPTED_LORE_QUIPS[bucket],
      ...(isBookkeepingOnly ? { isBookkeepingOnly: true } : {}),
    });
  };

  const resolveAllowlistState = (
    rawId: string,
    rawName: string
  ): "allow" | "bookkeeping" | "unscripted" => {
    const low = rawId.trim().toLowerCase();
    const cleanName = rawName
      .trim()
      .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
      .toLowerCase();
    if (
      FULLY_SCRIPTED_IN_MATCH_IDS.has(low) ||
      PURE_STAT_OR_KEYWORD_BAKED_IDS.has(low) ||
      cleanName === "full recovery" ||
      cleanName === "goetic power"
    ) {
      return "allow";
    }
    if (
      CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(low) ||
      CAMPAIGN_BOOKKEEPING_ONLY_NAMES.has(cleanName)
    ) {
      return "bookkeeping";
    }
    return "unscripted";
  };

  const nonTraumaFactionBucket: UnscriptedQuipBucket =
    factionBucket === "campaign_catchall" ? "campaign_training" : factionBucket;

  // 1. Campaign Advancements (Skills) — default to ⚠ v0.1 unless allowlisted (positive training quip, never trauma)
  for (const adv of loadout.advancements ?? []) {
    const st = resolveAllowlistState(adv.id, adv.name);
    if (st === "allow") continue;
    push(
      adv.id,
      adv.name,
      "campaign_skill",
      "campaign_training",
      st === "bookkeeping"
    );
  }

  // 2. Campaign Injuries (Battle Scars) — default to ⚠ v0.1 unless allowlisted (trauma quip)
  for (const inj of loadout.injuries ?? []) {
    const low = inj.id.trim().toLowerCase();
    const normLow = low.startsWith("ij_") ? `in_${low.slice(3)}` : low;
    const st = resolveAllowlistState(normLow, inj.name);
    if (st === "allow") continue;
    push(
      inj.id,
      inj.name,
      "battle_scar",
      "campaign_catchall",
      st === "bookkeeping"
    );
  }

  // 3. Equipment (Special-Rule Items & Exploration Bookkeeping) — default special-rule items to ⚠ v0.1 unless allowlisted
  for (const eq of loadout.equipment ?? []) {
    const rawLow = eq.id.trim().toLowerCase();
    const canonLow = (
      resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id
    )
      .trim()
      .toLowerCase();
    const st =
      resolveAllowlistState(canonLow, eq.name) !== "unscripted"
        ? resolveAllowlistState(canonLow, eq.name)
        : resolveAllowlistState(rawLow, eq.name);
    if (st === "allow") continue;
    if (st === "bookkeeping") {
      push(eq.id, eq.name, "exploration_loot", "campaign_training", true);
      continue;
    }
    if (!isSpecialRuleEquipment(canonLow, catalog)) continue;
    const catEq = resolveCatalogEquipment(catalog, canonLow);
    const hasInfection = [
      ...(catEq?.keywords ?? []),
      ...(catEq?.modifiers ?? []),
    ].some((k) => k.toUpperCase().includes("INFECTION"));
    const eqBucket: UnscriptedQuipBucket = MERCENARIES_UNSCRIPTED_QUIP_IDS.has(canonLow) ||
      MERCENARIES_UNSCRIPTED_QUIP_IDS.has(rawLow)
      ? "mercenaries"
      : hasInfection
      ? "black_grail"
      : nonTraumaFactionBucket;
    push(eq.id, eq.name, "faction_mechanic", eqBucket, false);
  }

  // 4. Upgrades (Goetic Powers, Strains, Alchemical Formulae, Faction Upgrades) — default to ⚠ v0.1 unless allowlisted
  for (const up of loadout.upgrades ?? []) {
    const rawLow = up.id.trim().toLowerCase();
    const resolvedUp = resolveCatalogUpgrade(catalog, up.id);
    const canonLow = (resolvedUp?.id ?? up.id).trim().toLowerCase();
    const st =
      resolveAllowlistState(rawLow, up.name) !== "unscripted"
        ? resolveAllowlistState(rawLow, up.name)
        : resolveAllowlistState(canonLow, up.name);
    if (st === "allow") continue;
    if (st === "bookkeeping") {
      push(up.id, up.name, "exploration_loot", "campaign_training", true);
      continue;
    }
    if (
      MERCENARIES_UNSCRIPTED_QUIP_IDS.has(rawLow) ||
      MERCENARIES_UNSCRIPTED_QUIP_IDS.has(canonLow)
    ) {
      push(
        up.id,
        up.name,
        resolvedUp?.powerKind === "spell" ? "court_sin_spell" : "faction_mechanic",
        "mercenaries",
        false
      );
    } else if (
      rawLow.startsWith("up_goetic_") ||
      rawLow.startsWith("go_") ||
      resolvedUp?.powerKind === "spell" ||
      (resolvedUp?.factionId ?? "").startsWith("fc_courtofthesevenheadedserpent")
    ) {
      push(up.id, up.name, "court_sin_spell", "court", false);
    } else if (rawLow.startsWith("up_alchemicalformulae_")) {
      push(
        up.id,
        up.name,
        "golem_formula",
        factionBucket === "sultanate_assassins"
          ? "sultanate_assassins"
          : "campaign_training",
        false
      );
    } else if (
      rawLow.startsWith("up_strain_") ||
      rawLow.startsWith("up_plagueknightrank")
    ) {
      push(up.id, up.name, "faction_mechanic", "black_grail", false);
    } else {
      push(up.id, up.name, "faction_mechanic", nonTraumaFactionBucket, false);
    }
  }

  // 5. Abilities — default EVERY unallowlisted ability to ⚠ v0.1 so none fail silently
  for (const ab of loadout.abilities ?? []) {
    const st = resolveAllowlistState(ab.id, ab.name);
    if (st === "allow") continue;
    if (st === "bookkeeping") {
      push(ab.id, ab.name, "exploration_loot", "campaign_training", true);
      continue;
    }
    const low = ab.id.trim().toLowerCase();
    if (MERCENARIES_UNSCRIPTED_QUIP_IDS.has(low)) {
      push(ab.id, ab.name, "faction_mechanic", "mercenaries", false);
      continue;
    }
    const isCourtAb =
      low === "ab_wrathful" ||
      low === "ab_chargeofhatred" ||
      low === "ab_auraofsin" ||
      factionBucket === "court";
    push(
      ab.id,
      ab.name,
      isCourtAb ? "court_sin_spell" : "faction_mechanic",
      isCourtAb ? "court" : nonTraumaFactionBucket,
      false
    );
  }

  return out;
}

export type ReserveResolutionStatus =
  | "exact"
  | "auto_matched"
  | "ambiguous_spillover"
  | "unmatched_spillover";

export interface ReserveStatusSummary {
  activeCount: number;
  benchedCount: number;
  totalCount: number;
  fieldedDucats: number;
  fieldedGlory: number;
  benchedDucats: number;
  benchedGlory: number;
  exportedDucatRating?: number;
  exportedGloryRating?: number;
  overageDucats: number;
  overageGlory: number;
  matchesAutoBench: boolean;
  hasAutoBench: boolean;
  tone: "ok" | "warn" | "err" | "info" | "none";
  statusText: string;
}

export interface StagedWarbandModel {
  stagingIndex: number;
  checked: boolean;
  autoBenched: boolean;
  rawCustomName: string;
  code: string;
  codeManuallyEdited: boolean;
  customName: string;
  modelId: string;
  modelName: string;
  base: BaseShape;
  silhouetteHeight: number;
  explicitSilhouetteHeight?: number;
  move: number;
  fly: boolean;
  auras: UnitAura[];
  keywords: string[];
  initialMarkers: Record<string, number>;
  stats: UnitCombatStats;
  loadout: UnitLoadout;
  unscriptedNotices: UnscriptedNotice[];
  fireteamId?: string;
  fireteamPartnerIndex?: number;
  fireteamKind?: string;
}

export interface ParsedTrenchCompanionWarband {
  warbandId: string;
  warbandUrl?: string;
  warbandName: string;
  inferredFactionId?: string;
  inferredFactionName?: string;
  isCampaignRoster: boolean;
  ducatBank: number;
  gloryBank: number;
  ducatRating: number;
  gloryRating: number;
  totalModelDucats: number;
  totalModelGlory: number;
  spilloverDucats: number;
  spilloverGlory: number;
  reserveResolution: ReserveResolutionStatus;
  autoBenchedCount: number;
  unscriptedNoticeCount: number;
  models: StagedWarbandModel[];
}

export type ParseWarbandResult =
  | { ok: true; warband: ParsedTrenchCompanionWarband }
  | { ok: false; error: string; isMatchStatePayload?: boolean };

const CODE_STOP_WORDS = new Set([
  "OF",
  "THE",
  "AND",
  "A",
  "AN",
  "IN",
  "ON",
  "AT",
  "TO",
  "FOR",
  "WITH",
  "BY",
  "FROM",
]);

const MACHINE_ARMOUR_IDS = new Set([
  "eq_machinearmour",
  "eq_highlandmachinearmour",
  "up_machinearmour",
  "up_highlandmachinearmour",
]);

const MACHINE_ARMOUR_NAMES = new Set([
  "machine armour",
  "machine armor",
  "celtic machine armour",
  "celtic machine armor",
]);

function normalizeAsciiAlphaNumWords(raw: string): string[] {
  const ascii = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .toUpperCase();
  return ascii.split(/[^A-Z0-9]+/).filter((w) => w.length > 0);
}

/**
 * Derives a clean 2–3 character uppercase alphanumeric stem from a custom model name,
 * capping strictly to at most the first 2–3 content-word initials even on 100–130 char lore names:
 * - 1 word: first 2 chars ("Wretched" -> "WR", "''Sniper''" -> "SN")
 * - 2 content words: 2 initials ("Big Boss" -> "BB", "S******er" -> "SE")
 * - 3+ content words: 3 initials ("Desecrated Saint of Sloth" -> "DSS", 128-char lore name -> 3 chars)
 */
export function deriveTokenCodeStem(
  customName: string,
  fallbackModelName = "Unit"
): string {
  const extract = (input: string): string | null => {
    const words = normalizeAsciiAlphaNumWords(input);
    if (words.length === 0) return null;
    if (words.length === 1) {
      return words[0].length >= 2 ? words[0].slice(0, 2) : words[0];
    }
    const filtered = words.filter((w) => !CODE_STOP_WORDS.has(w));
    const chosen = filtered.length >= 2 ? filtered : words;
    if (chosen.length >= 3) {
      return `${chosen[0][0]}${chosen[1][0]}${chosen[2][0]}`;
    }
    return `${chosen[0][0]}${chosen[1][0]}`;
  };

  const primary = extract(customName);
  const secondary = extract(fallbackModelName);

  if (primary && primary.length >= 2) {
    return primary.slice(0, 3);
  }
  if (primary && primary.length === 1) {
    const pad = secondary && secondary.length > 0 ? secondary[0] : "U";
    return `${primary}${pad}`.slice(0, 3);
  }
  if (secondary && secondary.length >= 2) {
    return secondary.slice(0, 3);
  }
  return "UN";
}

/**
 * Generates clean, unique 2–3 character alphanumeric token codes across a roster batch,
 * numbering duplicates cleanly ("WR1", "WR2", "DS1", "DS2") while keeping unique stems short
 * ("BB", "SN", "DSS") and avoiding collisions with `existingBoardCodes`.
 */
export function generateSmartTokenCodes(
  items: readonly { name: string; modelName: string }[],
  existingBoardCodes?: Iterable<string>
): string[] {
  const used = new Set<string>();
  if (existingBoardCodes) {
    for (const c of existingBoardCodes) {
      const clean = c.trim().toUpperCase();
      if (clean) used.add(clean);
    }
  }

  const stems = items.map((item) =>
    deriveTokenCodeStem(item.name, item.modelName)
  );
  const prefixBatchCounts = new Map<string, number>();
  const stemBatchCounts = new Map<string, number>();
  for (const stem of stems) {
    stemBatchCounts.set(stem, (stemBatchCounts.get(stem) ?? 0) + 1);
    const pref = stem.slice(0, 2);
    prefixBatchCounts.set(pref, (prefixBatchCounts.get(pref) ?? 0) + 1);
  }

  const nextNumByPrefix = new Map<string, number>();
  const codes: string[] = [];

  for (const stem of stems) {
    const isDuplicateInBatch = (stemBatchCounts.get(stem) ?? 0) > 1;
    if (!isDuplicateInBatch && !used.has(stem)) {
      used.add(stem);
      codes.push(stem.slice(0, 3));
      continue;
    }

    const numPrefix = stem.slice(0, 2);
    let n = nextNumByPrefix.get(numPrefix) ?? 1;
    while (used.has(`${numPrefix}${n}`)) {
      n++;
    }
    const numbered = `${numPrefix}${n}`;
    used.add(numbered);
    nextNumByPrefix.set(numPrefix, n + 1);
    codes.push(numbered);
  }

  return codes;
}

/**
 * Recomputes token codes for all unedited staged models against a fresh set of
 * `existingBoardCodes` (e.g. when toggling Target Side or Replace vs Append mode),
 * preserving any codes the user manually customized.
 */
export function refreshAutoStagedCodes(
  models: StagedWarbandModel[],
  existingBoardCodes: Iterable<string>
): void {
  const reserved = new Set<string>();
  for (const c of existingBoardCodes) {
    const clean = c.trim().toUpperCase();
    if (clean) reserved.add(clean);
  }
  for (const m of models) {
    if (m.codeManuallyEdited && m.code.trim()) {
      reserved.add(m.code.trim().toUpperCase());
    }
  }

  const autoModels = models.filter((m) => !m.codeManuallyEdited);
  const freshCodes = generateSmartTokenCodes(
    autoModels.map((m) => ({ name: m.customName, modelName: m.modelName })),
    reserved
  );
  for (let i = 0; i < autoModels.length; i++) {
    autoModels[i].code = freshCodes[i];
  }
}

function parseNonNegInt(raw: unknown, fallback = 0): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  if (typeof raw === "string" && raw.trim()) {
    const n = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return fallback;
}

/**
 * Parses Trench Companion dice stats ("+3", "-1", "0", "-", null) into `number | null`.
 */
export function parseNullableStatDice(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed === "-" ||
      trimmed === "–" ||
      trimmed === "—" ||
      /^n\/?a$/i.test(trimmed)
    ) {
      return null;
    }
    const m = trimmed.match(/^[+-]?\d+/);
    if (m) {
      const parsed = Number.parseInt(m[0], 10);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

export function parseStatArmour(raw: unknown): number {
  const parsed = parseNullableStatDice(raw);
  return parsed ?? 0;
}

/**
 * Parses Trench Companion `"stat-move"` (e.g. `"8\"/Flying"`, `"6\"/Infantry"`)
 * combined with model keywords (`"kw_flying"` / `"FLYING"`) into `{ move, fly }`.
 */
export function parseMoveAndFly(
  rawStatMove: unknown,
  keywords: readonly UnitLoadoutEntryRef[],
  fallbackMove = 6,
  fallbackFly = false
): { move: number; fly: boolean } {
  let move = fallbackMove;
  let moveStr = "";

  if (typeof rawStatMove === "number" && Number.isFinite(rawStatMove)) {
    move = Math.max(0, rawStatMove);
  } else if (typeof rawStatMove === "string") {
    moveStr = rawStatMove.trim();
    const numMatch = moveStr.match(/\d+(?:\.\d+)?/);
    if (numMatch) {
      const val = Number.parseFloat(numMatch[0]);
      if (Number.isFinite(val) && val >= 0) {
        move = val;
      }
    }
  }

  const hasMoveFlying = /flying/i.test(moveStr);
  const hasExplicitInfantry = /infantry/i.test(moveStr);
  const hasKeywordFlying = keywords.some((kw) => {
    const idLower = kw.id.toLowerCase();
    const nameUpper = kw.name.toUpperCase();
    return (
      idLower === "kw_flying" ||
      idLower === "gl_flying" ||
      nameUpper === "FLYING" ||
      nameUpper === "FLY"
    );
  });

  const fly =
    hasMoveFlying ||
    hasKeywordFlying ||
    (!moveStr && !hasExplicitInfantry && fallbackFly);

  return { move, fly };
}

function parseEntryRefArray(
  rawArr: unknown,
  idKey: string,
  nameKey: string,
  options?: { preserveDuplicateCounts?: boolean; normalizePrefix?: "injury" | "keyword" }
): UnitLoadoutEntryRef[] {
  if (!Array.isArray(rawArr)) return [];

  const grouped = new Map<
    string,
    { id: string; baseName: string; count: number }
  >();

  for (const rawItem of rawArr) {
    let rawId = "";
    let rawName = "";

    if (typeof rawItem === "string") {
      rawName = rawItem.trim();
      rawId = rawName;
    } else if (rawItem && typeof rawItem === "object") {
      const rec = rawItem as Record<string, unknown>;
      rawId = typeof rec[idKey] === "string" ? (rec[idKey] as string).trim() : "";
      rawName =
        typeof rec[nameKey] === "string" ? (rec[nameKey] as string).trim() : "";
    }

    if (!rawId && !rawName) continue;

    if (options?.normalizePrefix === "injury" && rawId.toLowerCase().startsWith("ij_")) {
      rawId = `in_${rawId.slice(3)}`;
    } else if (
      options?.normalizePrefix === "keyword" &&
      rawId.toLowerCase().startsWith("gl_")
    ) {
      rawId = `kw_${rawId.slice(3)}`;
    }

    const id = rawId || rawName;
    const baseName = rawName || rawId;
    const dedupeKey = (rawId || rawName).toLowerCase();

    const existing = grouped.get(dedupeKey);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(dedupeKey, { id, baseName, count: 1 });
    }
  }

  const out: UnitLoadoutEntryRef[] = [];
  for (const item of grouped.values()) {
    const displayName =
      options?.preserveDuplicateCounts && item.count > 1
        ? `${item.baseName} (×${item.count})`
        : item.baseName;
    out.push({
      id: item.id,
      name: displayName,
    });
  }
  return out;
}

function parseEquipmentArray(
  rawArr: unknown,
  catalog: RulesetCatalog
): {
  equipment: UnitLoadoutEquipmentRef[];
  auraTokens: string[];
} {
  if (!Array.isArray(rawArr)) {
    return { equipment: [], auraTokens: [] };
  }

  const auraTokens: string[] = [];
  const grouped = new Map<
    string,
    {
      id: string;
      name: string;
      type?: string;
      count: number;
      abilityIds: Set<string>;
    }
  >();

  for (const rawItem of rawArr) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const rec = rawItem as Record<string, unknown>;

    const rawId =
      typeof rec["equipment-id"] === "string"
        ? (rec["equipment-id"] as string).trim()
        : "";
    const rawName =
      typeof rec["equipment-name"] === "string"
        ? (rec["equipment-name"] as string).trim()
        : "";
    const rawType =
      typeof rec["equipment-type"] === "string"
        ? (rec["equipment-type"] as string).trim()
        : "";

    if (!rawId && !rawName) continue;

    let normalizedRawId = rawId;
    const rawIdLow = rawId.toLowerCase();
    const rawNameLow = rawName.toLowerCase();
    if (rawIdLow === "eq_semiautomaticriflebayonetlug") {
      normalizedRawId = "eq_semiautomaticrifle";
    } else if (rawIdLow === "eq_gasmaskhellboundsoul") {
      normalizedRawId = rawNameLow.includes("hellbound")
        ? "eq_hellboundsoulcontract"
        : "eq_gasmask";
    } else if (rawIdLow === "eq_contractincendiaryammunition") {
      normalizedRawId =
        rawNameLow.includes("hellbound") && !rawNameLow.includes("incendiary")
          ? "eq_hellboundsoulcontract"
          : "eq_incendiaryammunition";
    }

    const canonicalId = normalizedRawId
      ? resolveCanonicalEquipmentId(catalog, normalizedRawId) ?? normalizedRawId
      : "";

    if (rawId) auraTokens.push(rawId);
    if (canonicalId && canonicalId !== rawId) auraTokens.push(canonicalId);
    if (rawName) auraTokens.push(rawName);

    const abilityIds = new Set<string>();
    const rawEqAbilities = rec["equipment-abilities"];
    if (Array.isArray(rawEqAbilities)) {
      for (const rawAb of rawEqAbilities) {
        if (!rawAb || typeof rawAb !== "object") continue;
        const abRec = rawAb as Record<string, unknown>;
        const abId =
          typeof abRec["ability-id"] === "string"
            ? (abRec["ability-id"] as string).trim()
            : "";
        const abName =
          typeof abRec["ability-name"] === "string"
            ? (abRec["ability-name"] as string).trim()
            : "";
        if (abId) {
          abilityIds.add(abId);
          auraTokens.push(abId);
        }
        if (abName) {
          auraTokens.push(abName);
        }
      }
    }

    const id = canonicalId || rawName;
    const name = rawName || id;
    const groupKey = (canonicalId || rawName).toLowerCase();

    const existing = grouped.get(groupKey);
    if (existing) {
      existing.count += 1;
      for (const aid of abilityIds) {
        existing.abilityIds.add(aid);
      }
      if (!existing.type && rawType) {
        existing.type = rawType;
      }
    } else {
      grouped.set(groupKey, {
        id,
        name,
        ...(rawType ? { type: rawType } : {}),
        count: 1,
        abilityIds,
      });
    }
  }

  const equipment: UnitLoadoutEquipmentRef[] = [];
  for (const item of grouped.values()) {
    const entry: UnitLoadoutEquipmentRef = {
      id: item.id,
      name: item.name,
    };
    if (item.type) {
      entry.type = item.type;
    }
    if (item.count > 1) {
      entry.count = item.count;
    }
    if (item.abilityIds.size > 0) {
      entry.abilityIds = [...item.abilityIds];
    }
    equipment.push(entry);
  }

  return { equipment, auraTokens };
}

function hasMachineArmourUpgrade(
  equipment: readonly UnitLoadoutEquipmentRef[],
  upgrades: readonly UnitLoadoutEntryRef[]
): boolean {
  for (const eq of equipment) {
    if (
      MACHINE_ARMOUR_IDS.has(eq.id.toLowerCase()) ||
      MACHINE_ARMOUR_NAMES.has(eq.name.toLowerCase())
    ) {
      return true;
    }
  }
  for (const up of upgrades) {
    if (
      MACHINE_ARMOUR_IDS.has(up.id.toLowerCase()) ||
      MACHINE_ARMOUR_NAMES.has(up.name.toLowerCase())
    ) {
      return true;
    }
  }
  return false;
}

function extractRawKeywordInputs(
  rawArr: unknown,
  fallbackKeywords?: readonly string[]
): (string | { id?: string; name?: string })[] {
  if (Array.isArray(rawArr) && rawArr.length > 0) {
    const out: (string | { id?: string; name?: string })[] = [];
    for (const item of rawArr) {
      if (typeof item === "string") {
        out.push(item);
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const id =
          typeof rec["keyword-id"] === "string"
            ? (rec["keyword-id"] as string).trim()
            : "";
        const name =
          typeof rec["keyword-name"] === "string"
            ? (rec["keyword-name"] as string).trim()
            : "";
        if (id || name) out.push({ id, name });
      }
    }
    return out;
  }
  return fallbackKeywords ? [...fallbackKeywords] : [];
}

/**
 * Parses and validates a raw Trench Companion warband JSON string 1-to-1 into
 * staged warband models ready for pre-deploy inspection.
 */
export function parseTrenchCompanionWarband(
  rawJson: string,
  ruleset: RulesetConstants,
  existingBoardCodes?: Iterable<string>
): ParseWarbandResult {
  const trimmed = rawJson.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    return {
      ok: false,
      error:
        "JSON input is empty. Export/copy a warband JSON from Trench Companion and paste it here.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON syntax";
    return {
      ok: false,
      error: `Malformed JSON: ${msg}`,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      error: "Expected a JSON object exported from Trench Companion.",
    };
  }

  const root = parsed as Record<string, unknown>;

  // Guard against accidentally pasting a Trench Box MatchState / STATE JSON payload
  if (
    ("rosters" in root && "units" in root && "board" in root) ||
    (root.schemaVersion === 1 && !Array.isArray(root.models))
  ) {
    return {
      ok: false,
      isMatchStatePayload: true,
      error:
        "This looks like a Trench Box Match State (.tc-match.json / STATE) rather than a Trench Companion warband export. Use 'Paste STATE' or 'Import File' in Card 4 (Save & State Bridge) to load a match save.",
    };
  }

  if (!Array.isArray(root.models)) {
    return {
      ok: false,
      error:
        "Unrecognized JSON payload: missing top-level \"models\" array from Trench Companion warband export.",
    };
  }

  if (root.models.length === 0) {
    return {
      ok: false,
      error: "This Trench Companion warband export contains 0 models.",
    };
  }

  const warbandId =
    typeof root["warband-id"] === "string" && root["warband-id"].trim()
      ? (root["warband-id"] as string).trim()
      : typeof root["warband-id"] === "number" &&
          Number.isFinite(root["warband-id"])
        ? String(root["warband-id"])
        : "tc_warband";
  const warbandUrl =
    typeof root["warband-url"] === "string" && root["warband-url"].trim()
      ? (root["warband-url"] as string).trim()
      : undefined;
  const warbandName =
    typeof root["warband-name"] === "string" && root["warband-name"].trim()
      ? (root["warband-name"] as string).trim()
      : "Imported Warband";

  const ducatBank = parseNonNegInt(root["ducat-bank"], 0);
  const gloryBank = parseNonNegInt(root["glory-bank"], 0);
  const ducatRating = parseNonNegInt(root["ducat-rating"], 0);
  const gloryRating = parseNonNegInt(root["glory-rating"], 0);

  const explicitRootFactionId =
    typeof root["faction-id"] === "string" && root["faction-id"].trim()
      ? resolveCatalogFaction(ruleset.catalog, root["faction-id"])?.id
      : undefined;

  const factionTally = new Map<string, number>();
  const fallbackFactionTally = new Map<string, number>();
  const subfactionTally = new Map<string, number>();
  const draftModels: Omit<StagedWarbandModel, "code" | "unscriptedNotices">[] = [];

  const bumpSubfactionIfVariant = (fid: string | undefined | null) => {
    if (!fid) return;
    const fDef = ruleset.catalog.factions[fid];
    if (fDef && (fDef.extends || fDef.parentId)) {
      subfactionTally.set(fDef.id, (subfactionTally.get(fDef.id) ?? 0) + 1);
    }
  };

  const inspectTokenForSubfaction = (rawId: string | undefined) => {
    if (!rawId) return;
    const low = rawId.trim().toLowerCase();
    if (!low) return;
    if (
      low === "rl_marksmanshipoftheironwall" ||
      low === "rl_siegejezzailteams" ||
      low === "md_yuzbasicaptain_mv_silahdar" ||
      low === "md_janissaries_mv_officer" ||
      low === "md_mamlukfaris_mv_sipahi"
    ) {
      bumpSubfactionIfVariant("fc_ironsultanate_fv_defendersoftheironwall");
      return;
    }
    if (
      low === "ab_leviathalchorus" ||
      low === "up_leviathalchorus" ||
      low === "ab_dreadharmony" ||
      low === "rl_dreadharmony" ||
      low === "rl_mountingmadness" ||
      low === "rl_awretchedchorus"
    ) {
      bumpSubfactionIfVariant("fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir");
      return;
    }
    if (
      low === "rl_feedingfrenzy" ||
      low === "rl_chosensons" ||
      low === "rl_chargeandrend" ||
      low === "rl_onlythestrongsurvive" ||
      low === "ab_chosenelite"
    ) {
      bumpSubfactionIfVariant("fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal");
      return;
    }
    if (
      low === "eq_sarcophagusmine" ||
      low === "eq_tankpalanquin" ||
      low === "md_barbedwirebanshee" ||
      low === "ab_barbedwirebanshee" ||
      low === "ab_slowandcreeping" ||
      low === "rl_undeadhorror" ||
      low === "rl_semicorporeal"
    ) {
      bumpSubfactionIfVariant("fc_hereticlegion_fv_trenchghosts");
      return;
    }
    if (
      low === "eq_coinhammer" ||
      low === "eq_goldencalfaltar" ||
      low === "eq_standardofmammon" ||
      low === "eq_tarnishedarmour" ||
      low === "eq_gasbombs" ||
      low === "md_hereticpriest_avarice" ||
      low === "md_artillerywitch_gaswitch" ||
      low === "ab_priceofgreedaction" ||
      low === "ab_priceofgreed"
    ) {
      bumpSubfactionIfVariant("fc_hereticlegion_fv_knightsofavarice");
      return;
    }
    if (low === "rl_fastaslightning") {
      bumpSubfactionIfVariant("fc_hereticlegion_fv_hereticnavalraiders");
      return;
    }
    if (
      low === "eq_shroudofbalak" ||
      low === "up_shroudofbalak" ||
      low === "ab_witchknight" ||
      low === "up_dispassionategaze" ||
      low === "up_goetic_sloth_dispassionategaze" ||
      low === "ab_taediumoperandi"
    ) {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.sloth);
      return;
    }
    if (low === "eq_gloriouslight") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.pride);
      return;
    }
    if (low === "eq_naamahritescourge") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.lust);
      return;
    }
    if (low === "eq_ironmaidenflail" || low === "up_eateroftheflesh") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.gluttony);
      return;
    }
    if (low === "ab_hellfirespit" || low === "up_hellfirespit") {
      bumpSubfactionIfVariant(COURT_SIN_FACTION_IDS.wrath);
      return;
    }
    for (const [sin, fid] of Object.entries(COURT_SIN_FACTION_IDS) as Array<
      [CourtDeadlySin, string]
    >) {
      if (
        low === `md_desecratedsaint_${sin}` ||
        low === `ab_demonicaura_${sin}` ||
        low.startsWith(`up_goetic_${sin}_`)
      ) {
        bumpSubfactionIfVariant(fid);
        return;
      }
    }
    const catUp = resolveCatalogUpgrade(ruleset.catalog, low);
    if (catUp?.factionId) {
      bumpSubfactionIfVariant(catUp.factionId);
    }
  };

  for (let idx = 0; idx < root.models.length; idx++) {
    const rawModel = root.models[idx];
    if (!rawModel || typeof rawModel !== "object" || Array.isArray(rawModel)) {
      return {
        ok: false,
        error: `Invalid model object at models[${idx}].`,
      };
    }

    const m = rawModel as Record<string, unknown>;
    const rawModelId =
      typeof m["model-id"] === "string" ? (m["model-id"] as string).trim() : "";
    const catalogDirect = rawModelId
      ? resolveCatalogModel(ruleset.catalog, rawModelId)
      : undefined;

    const rawModelName =
      typeof m["model-name"] === "string"
        ? (m["model-name"] as string).trim()
        : "";
    const modelName =
      rawModelName || catalogDirect?.name || rawModelId || `Model ${idx + 1}`;

    const rawCustomName =
      typeof m.name === "string" ? (m.name as string).trim() : "";
    const customName = rawCustomName || modelName;

    // Resolve official v1.0 base & silhouette height
    const resolvedBase = resolveModelBase(rawModelId, modelName, ruleset.id);
    const matchedCatalogModel =
      catalogDirect ??
      (resolvedBase.matchedModelId
        ? ruleset.catalog.models[resolvedBase.matchedModelId]
        : undefined);

    const rawModelLower = rawModelId.toLowerCase();
    const isCrossFactionAlly =
      rawModelLower === "md_takwincreation_golem" ||
      Boolean(matchedCatalogModel && isMercenaryCatalogModel(matchedCatalogModel));

    if (matchedCatalogModel?.factionId) {
      const fid = matchedCatalogModel.factionId;
      if (isCrossFactionAlly) {
        fallbackFactionTally.set(fid, (fallbackFactionTally.get(fid) ?? 0) + 1);
      } else {
        factionTally.set(fid, (factionTally.get(fid) ?? 0) + 1);
        bumpSubfactionIfVariant(fid);
      }
    }
    if (!isCrossFactionAlly) {
      inspectTokenForSubfaction(rawModelId);
    }

    // Parse equipment, abilities, upgrades, advancements, injuries, keywords
    const { equipment, auraTokens: eqAuraTokens } = parseEquipmentArray(
      m.equipment,
      ruleset.catalog
    );
    const abilities = parseEntryRefArray(
      m.abilities,
      "ability-id",
      "ability-name"
    ).map((ab) => {
      if (
        ab.id.trim().toLowerCase() === "ab_rapidredeployment" &&
        /^martyr?dom\s+dog$/i.test(ab.name.trim())
      ) {
        return { ...ab, name: "Rapid Redeployment" };
      }
      return ab;
    });
    const upgrades = parseEntryRefArray(
      m.upgrades,
      "upgrade-id",
      "upgrade-name"
    );
    const advancements = parseEntryRefArray(
      m.advancements,
      "advancement-id",
      "advancement-name",
      { preserveDuplicateCounts: true }
    );
    const injuries = parseEntryRefArray(
      m.injuries,
      "injury-id",
      "injury-name",
      { preserveDuplicateCounts: true, normalizePrefix: "injury" }
    );
    const keywordRefs = parseEntryRefArray(
      m.keywords,
      "keyword-id",
      "keyword-name",
      { normalizePrefix: "keyword" }
    );

    if (!isCrossFactionAlly) {
      for (const eq of equipment) inspectTokenForSubfaction(eq.id);
      for (const ab of abilities) inspectTokenForSubfaction(ab.id);
      for (const up of upgrades) inspectTokenForSubfaction(up.id);
    }

    // Edge-case check: Machine Armour upgrades <40mm round bases to 40mm round
    let base: BaseShape = resolvedBase.base;
    const explicitSilhouetteHeight =
      matchedCatalogModel?.silhouetteHeight ??
      resolvedBase.explicitSilhouetteHeight;
    if (
      base.kind === "round" &&
      base.mm < 40 &&
      hasMachineArmourUpgrade(equipment, upgrades)
    ) {
      base = { kind: "round", mm: 40 };
    }
    if (
      base.kind === "round" &&
      base.mm < 50 &&
      (equipment.some(
        (eq) =>
          eq.id.toLowerCase() === "eq_tankpalanquin" ||
          eq.name.toLowerCase() === "tank palanquin" ||
          eq.id.toLowerCase() === "eq_cravenvassalage" ||
          eq.name.toLowerCase().includes("craven vassalage")
      ) ||
        upgrades.some(
          (up) =>
            up.id.toLowerCase() === "up_tankpalanquin" ||
            up.name.toLowerCase() === "tank palanquin" ||
            up.id.toLowerCase() === "up_cravenvassalage" ||
            up.name.toLowerCase().includes("craven vassalage")
        ))
    ) {
      base = { kind: "round", mm: 50 };
    }
    if (
      base.kind === "round" &&
      base.mm < 40 &&
      (upgrades.some(
        (up) =>
          up.id.toLowerCase() === "ab_leviathalchorus" ||
          up.id.toLowerCase() === "up_leviathalchorus" ||
          up.name.toLowerCase() === "leviathal chorus"
      ) ||
        abilities.some(
          (ab) =>
            ab.id.toLowerCase() === "ab_leviathalchorus" ||
            ab.name.toLowerCase() === "leviathal chorus"
        ))
    ) {
      base = { kind: "round", mm: 40 };
    }
    const isPilgrimBaseForZealot32 =
      rawModelLower === "md_trenchpilgrim" ||
      rawModelLower === "md_leperpilgrims" ||
      matchedCatalogModel?.id === "md_trenchpilgrim" ||
      matchedCatalogModel?.id === "md_leperpilgrims";
    if (
      base.kind === "round" &&
      base.mm < 32 &&
      ((isPilgrimBaseForZealot32 &&
        upgrades.some(
          (up) =>
            up.id.toLowerCase() === "ab_zealotstrength" ||
            up.id.toLowerCase() === "up_zealotstrength" ||
            up.name.toLowerCase() === "zealot strength"
        )) ||
        upgrades.some(
          (up) =>
            up.id.toLowerCase() === "ab_wrathofgod" ||
            up.id.toLowerCase() === "up_wrathofgod" ||
            up.name.toLowerCase() === "wrath of god"
        ) ||
        abilities.some(
          (ab) =>
            ab.id.toLowerCase() === "ab_wrathofgod" ||
            ab.name.toLowerCase() === "wrath of god"
        ))
    ) {
      base = { kind: "round", mm: 32 };
    }
    const silhouetteHeight =
      explicitSilhouetteHeight ??
      lookupBaseCatalogSilhouetteHeight(base, ruleset.baseCatalog);

    // Seed initial Blessing markers from kw_blessed_N / BLESSED N keywords
    const initialMarkers = extractInitialKeywordMarkers(
      extractRawKeywordInputs(m.keywords, matchedCatalogModel?.keywords),
      ruleset
    );

    // Reconcile Move, Fly, Ranged, Melee & Armour through declarative `TC_PREBAKED_DELTAS`
    const reconciledStats = reconcileTcPrebakedModelStats({
      rawModelLower,
      modelName,
      matchedCatalogModel,
      inferredFactionId: explicitRootFactionId,
      rawMoveField: m["stat-move"],
      rawMeleeField: m["stat-melee"],
      rawRangedField: m["stat-ranged"],
      rawArmourField: m["stat-armour"],
      keywordRefs,
      equipment,
      abilities,
      upgrades,
      advancements,
      injuries,
      ruleset,
    });
    const { move, fly, meleeDice, rangedDice, armour } = reconciledStats;

    const costObj =
      m.cost && typeof m.cost === "object" && !Array.isArray(m.cost)
        ? (m.cost as Record<string, unknown>)
        : {};
    const costDucats = parseNonNegInt(costObj.ducats, 0);
    const costGlory = parseNonNegInt(costObj.glory, 0);

    // Resolve deduplicated persistent board auras across all IDs + trimmed names
    const auraLookupTokens: string[] = [];
    if (rawModelId) auraLookupTokens.push(rawModelId);
    if (resolvedBase.matchedModelId) {
      auraLookupTokens.push(resolvedBase.matchedModelId);
    }
    auraLookupTokens.push(...eqAuraTokens);
    for (const entry of abilities) {
      if (entry.id) auraLookupTokens.push(entry.id);
      if (entry.name) auraLookupTokens.push(entry.name);
    }
    for (const entry of upgrades) {
      if (entry.id) auraLookupTokens.push(entry.id);
      if (entry.name) auraLookupTokens.push(entry.name);
    }
    for (const entry of advancements) {
      if (entry.id) auraLookupTokens.push(entry.id);
      if (entry.name) auraLookupTokens.push(entry.name);
    }
    const auras = resolveUnitAuras(auraLookupTokens, ruleset.id);

    const keywordLabelSet = new Set<string>();
    for (const k of keywordRefs) {
      const idLow = k.id.trim().toLowerCase();
      if (idLow === "kw_ignoremodifieroff-hand_weapon") {
        keywordLabelSet.add("IGNORE OFF-HAND WEAPON");
        continue;
      }
      const upper = k.name.trim().toUpperCase();
      if (!upper) continue;
      if (/\bTHIS\s+TOUGH\b/.test(upper) || /^TOUGH\s+VP$/.test(upper)) {
        keywordLabelSet.add("TOUGH");
      } else {
        keywordLabelSet.add(upper);
      }
    }
    if (fly) {
      keywordLabelSet.add("FLYING");
    }
    const hasInfiltratorUpgrade = upgrades.some(
      (u) =>
        u.id.trim().toLowerCase() === "up_infiltrator" ||
        u.name.trim().toLowerCase() === "infiltrator"
    );
    const hasSaintsReliquaryEq = equipment.some(
      (eq) =>
        eq.id.trim().toLowerCase() === "eq_saintsreliquary" ||
        eq.name.trim().toLowerCase() === "saint's reliquary" ||
        eq.name.trim().toLowerCase() === "saints reliquary"
    );
    if (hasInfiltratorUpgrade && !hasSaintsReliquaryEq) {
      keywordLabelSet.add("INFILTRATOR");
    }
    const keywordLabels = [...keywordLabelSet];

    draftModels.push({
      stagingIndex: idx,
      checked: true,
      autoBenched: false,
      rawCustomName,
      codeManuallyEdited: false,
      customName,
      modelId: rawModelId || resolvedBase.matchedModelId || "",
      modelName,
      base,
      silhouetteHeight,
      ...(explicitSilhouetteHeight !== undefined
        ? { explicitSilhouetteHeight }
        : {}),
      move,
      fly,
      auras,
      keywords: keywordLabels,
      initialMarkers,
      stats: {
        meleeDice,
        rangedDice,
        armour,
        costDucats,
        costGlory,
      },
      loadout: {
        equipment,
        abilities,
        upgrades,
        advancements,
        injuries,
        keywords: keywordRefs,
      },
    });
  }

  const codes = generateSmartTokenCodes(
    draftModels.map((m) => ({ name: m.customName, modelName: m.modelName })),
    existingBoardCodes
  );

  let inferredFactionId: string | undefined;

  // 1. Check explicit root faction / subfaction / variant fields first
  for (const key of [
    "subfaction-id",
    "variant-id",
    "subfaction",
    "variant",
    "faction-id",
    "faction",
  ]) {
    const rawVal = root[key];
    if (typeof rawVal === "string" && rawVal.trim()) {
      const resolved =
        resolveCatalogFaction(ruleset.catalog, rawVal.trim())?.id ??
        resolveFactionFromNameHint(ruleset.catalog, rawVal.trim());
      if (resolved) {
        inferredFactionId = resolved;
        break;
      }
    }
  }

  // 2. Tally base faction across models (preferring non-mercenary/non-golem parent models)
  const effectiveFactionTally =
    factionTally.size > 0 ? factionTally : fallbackFactionTally;
  let bestBaseFid: string | undefined;
  let bestTally = 0;
  for (const [fid, count] of effectiveFactionTally.entries()) {
    const fDef = ruleset.catalog.factions[fid];
    const rootFid = fDef?.extends ?? fDef?.parentId ?? fid;
    const rootCount =
      (effectiveFactionTally.get(rootFid) ?? 0) + (rootFid !== fid ? count : 0);
    if (count > bestTally || (rootFid === fid && rootCount > bestTally)) {
      bestTally = Math.max(count, rootFid === fid ? rootCount : count);
      bestBaseFid = rootFid;
    }
  }

  // 3. Check warband name hint for a specific subfaction variant
  if (!inferredFactionId || !ruleset.catalog.factions[inferredFactionId]?.extends) {
    const fromWarbandName = resolveFactionFromNameHint(
      ruleset.catalog,
      warbandName
    );
    if (fromWarbandName) {
      const fDef = ruleset.catalog.factions[fromWarbandName];
      if (
        !inferredFactionId ||
        (fDef &&
          (fDef.extends === (inferredFactionId ?? bestBaseFid) ||
            fDef.parentId === (inferredFactionId ?? bestBaseFid)))
      ) {
        inferredFactionId = fromWarbandName;
      }
    }
  }

  // 4. Prefer a detected subfaction variant (e.g. Defenders of the Iron Wall, Naval Raiders, Silk Bed of Sloth) over its parent base faction
  if (!inferredFactionId || !ruleset.catalog.factions[inferredFactionId]?.extends) {
    const parentTarget = inferredFactionId ?? bestBaseFid;
    let bestSubFid: string | undefined;
    let bestSubCount = 0;
    for (const [sfid, count] of subfactionTally.entries()) {
      const sfDef = ruleset.catalog.factions[sfid];
      if (
        !parentTarget ||
        sfid === parentTarget ||
        sfDef?.extends === parentTarget ||
        sfDef?.parentId === parentTarget
      ) {
        if (count > bestSubCount) {
          bestSubCount = count;
          bestSubFid = sfid;
        }
      }
    }
    if (bestSubFid) {
      inferredFactionId = bestSubFid;
    }
  }

  if (!inferredFactionId) {
    inferredFactionId = bestBaseFid;
  }

  const stagedModels: StagedWarbandModel[] = draftModels.map((m, idx) => ({
    ...m,
    code: codes[idx],
    unscriptedNotices: classifyUnitUnscriptedNotices({
      loadout: m.loadout,
      factionId: inferredFactionId,
      catalog: ruleset.catalog,
    }),
  }));

  // 4.5. Deterministic Fireteam auto-pairing (Rules 1–6: FIRETEAM, Loyal Hound, Sworn Brethren, Loyal Beast, Plutocracy)
  // Parses any explicit JSON `fireteam` / `fireteam-id` indicators and infers valid disjoint pairs without double-charging costs.
  {
    const rawModelsArr = Array.isArray(root.models)
      ? (root.models as Record<string, unknown>[])
      : [];
    const tempProfiles = stagedModels.map((sm, idx) => {
      const rawRec = rawModelsArr[idx];
      const rawFt =
        rawRec && typeof rawRec === "object"
          ? (rawRec["fireteam-id"] ??
              rawRec["fireteamId"] ??
              rawRec["fireteam"])
          : undefined;
      const explicitFtId =
        typeof rawFt === "string" && rawFt.trim()
          ? rawFt.trim()
          : typeof rawFt === "number" && Number.isFinite(rawFt)
          ? `ft_${Math.round(rawFt)}`
          : undefined;
      return {
        id: `imp_${idx}`,
        code: sm.code,
        name: sm.customName,
        unitType: sm.modelName,
        modelId: sm.modelId || undefined,
        factionId: inferredFactionId,
        side: "south" as const,
        base: sm.base,
        silhouetteHeight: sm.silhouetteHeight,
        move: sm.move,
        fly: sm.fly,
        keywords: [...sm.keywords],
        auras: sm.auras,
        stats: sm.stats,
        loadout: sm.loadout,
        ...(explicitFtId ? { fireteamId: explicitFtId } : {}),
      };
    });
    const inferredPairs = inferDefaultFireteamPairingsForRoster(
      tempProfiles,
      ruleset.catalog,
      inferredFactionId
    );
    for (const pair of inferredPairs) {
      const idxA = Number(pair.unitAId.slice(4));
      const idxB = Number(pair.unitBId.slice(4));
      if (
        Number.isInteger(idxA) &&
        Number.isInteger(idxB) &&
        stagedModels[idxA] &&
        stagedModels[idxB]
      ) {
        stagedModels[idxA].fireteamId = pair.fireteamId;
        stagedModels[idxA].fireteamPartnerIndex = idxB;
        stagedModels[idxA].fireteamKind = pair.kind;
        stagedModels[idxB].fireteamId = pair.fireteamId;
        stagedModels[idxB].fireteamPartnerIndex = idxA;
        stagedModels[idxB].fireteamKind = pair.kind;
        if (!stagedModels[idxA].keywords.some((k) => k.toUpperCase() === "FIRETEAM")) {
          stagedModels[idxA].keywords.push("FIRETEAM");
        }
        if (!stagedModels[idxB].keywords.some((k) => k.toUpperCase() === "FIRETEAM")) {
          stagedModels[idxB].keywords.push("FIRETEAM");
        }
      }
    }
  }

  // 5. Re-apply faction-dependent `TC_PREBAKED_DELTAS` rules (e.g. inferred Sloth `Witch Knight` when warband faction was inferred from roster tokens rather than explicit `faction-id`)
  if (inferredFactionId === COURT_SIN_FACTION_IDS.sloth) {
    const witchKnightRule = TC_PREBAKED_DELTAS.find(
      (r) => r.id === "sloth_witch_knight_ranged"
    )!;
    for (const sm of stagedModels) {
      const lostEye = countMatchingStackedEntries(
        sm.loadout.injuries,
        ["in_lostaneye", "in_lostan"],
        /^lost an eye\b/
      );
      if (
        witchKnightRule.modelIds?.includes(sm.modelId.toLowerCase()) &&
        lostEye === 0 &&
        (sm.stats.rangedDice === null || sm.stats.rangedDice < 1)
      ) {
        sm.stats.rangedDice = witchKnightRule.delta ?? 1;
      }
    }
  }

  const isCampaignRoster =
    ducatRating > 800 ||
    gloryRating > 6 ||
    stagedModels.some(
      (m) =>
        m.loadout.advancements.length > 0 || m.loadout.injuries.length > 0
    );

  const reserveResult = reconcileCampaignReserves(stagedModels, {
    exportedDucatRating: ducatRating,
    exportedGloryRating: gloryRating,
    isCampaignRoster,
  });

  const unscriptedNoticeCount = stagedModels.reduce(
    (sum, m) =>
      sum + m.unscriptedNotices.filter((n) => !n.isBookkeepingOnly).length,
    0
  );

  const inferredFactionName = inferredFactionId
    ? resolveCatalogFaction(ruleset.catalog, inferredFactionId)?.name
    : undefined;

  return {
    ok: true,
    warband: {
      warbandId,
      ...(warbandUrl ? { warbandUrl } : {}),
      warbandName,
      ...(inferredFactionId ? { inferredFactionId } : {}),
      ...(inferredFactionName ? { inferredFactionName } : {}),
      isCampaignRoster,
      ducatBank,
      gloryBank,
      ducatRating,
      gloryRating,
      totalModelDucats: reserveResult.totalModelDucats,
      totalModelGlory: reserveResult.totalModelGlory,
      spilloverDucats: reserveResult.spilloverDucats,
      spilloverGlory: reserveResult.spilloverGlory,
      reserveResolution: reserveResult.reserveResolution,
      autoBenchedCount: reserveResult.autoBenchedCount,
      unscriptedNoticeCount,
      models: stagedModels,
    },
  };
}

export function isLeaderModel(model: {
  keywords?: readonly string[];
  loadout?: UnitLoadout;
}): boolean {
  if (model.keywords?.some((k) => k.trim().toUpperCase() === "LEADER")) {
    return true;
  }
  if (
    model.loadout?.keywords?.some((k) => {
      const idLow = k.id.trim().toLowerCase();
      const nameUp = k.name.trim().toUpperCase();
      return (
        idLow === "kw_leader" || idLow === "gl_leader" || nameUp === "LEADER"
      );
    })
  ) {
    return true;
  }
  return false;
}

function isGenericModelName(rawCustomName: string, modelName: string): boolean {
  const trimmed = rawCustomName.trim();
  if (!trimmed) return true;
  return trimmed.toLowerCase() === modelName.trim().toLowerCase();
}

export function buildModelDatasheetSignature(model: {
  modelId: string;
  modelName: string;
  stats: UnitCombatStats;
  loadout: UnitLoadout;
}): string {
  const modelKey = (model.modelId || model.modelName).trim().toLowerCase();
  const ducats = model.stats.costDucats ?? 0;
  const glory = model.stats.costGlory ?? 0;
  const eqKey = model.loadout.equipment
    .map((e) => `${(e.id || e.name).trim().toLowerCase()}#${e.count ?? 1}`)
    .sort()
    .join(",");
  const upKey = model.loadout.upgrades
    .map((u) => (u.id || u.name).trim().toLowerCase())
    .sort()
    .join(",");
  const advKey = model.loadout.advancements
    .map((a) => {
      const mult = a.name.match(/\((?:x|×)(\d+)\)\s*$/i);
      return `${(a.id || a.name).trim().toLowerCase()}#${mult ? mult[1] : "1"}`;
    })
    .sort()
    .join(",");
  const injKey = model.loadout.injuries
    .map((i) => {
      const mult = i.name.match(/\((?:x|×)(\d+)\)\s*$/i);
      return `${(i.id || i.name).trim().toLowerCase()}#${mult ? mult[1] : "1"}`;
    })
    .sort()
    .join(",");
  return `${modelKey}|${ducats}D|${glory}G|eq:${eqKey}|up:${upKey}|adv:${advKey}|inj:${injKey}`;
}

export interface ReserveReconciliationResult {
  totalModelDucats: number;
  totalModelGlory: number;
  spilloverDucats: number;
  spilloverGlory: number;
  reserveResolution: ReserveResolutionStatus;
  autoBenchedCount: number;
}

/**
 * Unambiguous datasheet-grouped reserve spillover solver:
 * Trench Companion exports Active + Reserves flat in `models[]` while setting
 * `ducat-rating` / `glory-rating` to the exact sum of Active models.
 * Auto-benches ONLY when exactly 1 distinct datasheet-signature multiset matches
 * `(spilloverDucats, spilloverGlory)` among non-LEADER candidates (<= 20).
 */
export function reconcileCampaignReserves(
  models: StagedWarbandModel[],
  options: {
    exportedDucatRating: number;
    exportedGloryRating: number;
    isCampaignRoster: boolean;
  }
): ReserveReconciliationResult {
  let totalModelDucats = 0;
  let totalModelGlory = 0;
  for (const m of models) {
    m.autoBenched = false;
    m.checked = true;
    totalModelDucats += m.stats.costDucats ?? 0;
    totalModelGlory += m.stats.costGlory ?? 0;
  }

  const hasExportedRating =
    options.exportedDucatRating > 0 || options.exportedGloryRating > 0;
  if (!hasExportedRating) {
    return {
      totalModelDucats,
      totalModelGlory,
      spilloverDucats: 0,
      spilloverGlory: 0,
      reserveResolution: "exact",
      autoBenchedCount: 0,
    };
  }

  const spilloverDucats = totalModelDucats - options.exportedDucatRating;
  const spilloverGlory = totalModelGlory - options.exportedGloryRating;

  if (spilloverDucats <= 0 && spilloverGlory <= 0) {
    return {
      totalModelDucats,
      totalModelGlory,
      spilloverDucats,
      spilloverGlory,
      reserveResolution: "exact",
      autoBenchedCount: 0,
    };
  }

  if (spilloverDucats < 0 || spilloverGlory < 0) {
    return {
      totalModelDucats,
      totalModelGlory,
      spilloverDucats,
      spilloverGlory,
      reserveResolution: "unmatched_spillover",
      autoBenchedCount: 0,
    };
  }

  const candidates = models.filter((m) => !isLeaderModel(m));
  if (candidates.length === 0) {
    return {
      totalModelDucats,
      totalModelGlory,
      spilloverDucats,
      spilloverGlory,
      reserveResolution: "unmatched_spillover",
      autoBenchedCount: 0,
    };
  }
  if (candidates.length > 20) {
    return {
      totalModelDucats,
      totalModelGlory,
      spilloverDucats,
      spilloverGlory,
      reserveResolution: "ambiguous_spillover",
      autoBenchedCount: 0,
    };
  }

  // Group non-LEADER candidates by datasheet signature
  interface DatasheetGroup {
    signature: string;
    ducats: number;
    glory: number;
    models: StagedWarbandModel[];
  }
  const groupMap = new Map<string, DatasheetGroup>();
  for (const m of candidates) {
    const sig = buildModelDatasheetSignature(m);
    const existing = groupMap.get(sig);
    if (existing) {
      existing.models.push(m);
    } else {
      groupMap.set(sig, {
        signature: sig,
        ducats: m.stats.costDucats ?? 0,
        glory: m.stats.costGlory ?? 0,
        models: [m],
      });
    }
  }

  // Sort groups by descending cost for fast branch-and-bound pruning
  const groups = [...groupMap.values()].sort(
    (a, b) => b.ducats + b.glory * 1000 - (a.ducats + a.glory * 1000)
  );

  // Precompute suffix upper bounds for pruning
  const suffixMaxD = new Array<number>(groups.length + 1).fill(0);
  const suffixMaxG = new Array<number>(groups.length + 1).fill(0);
  for (let i = groups.length - 1; i >= 0; i--) {
    suffixMaxD[i] = suffixMaxD[i + 1] + groups[i].ducats * groups[i].models.length;
    suffixMaxG[i] = suffixMaxG[i + 1] + groups[i].glory * groups[i].models.length;
  }

  const solutions: number[][] = [];
  const currentCounts = new Array<number>(groups.length).fill(0);

  const dfs = (idx: number, runD: number, runG: number): void => {
    if (solutions.length >= 2) return;
    if (runD > spilloverDucats || runG > spilloverGlory) return;
    if (
      runD + suffixMaxD[idx] < spilloverDucats ||
      runG + suffixMaxG[idx] < spilloverGlory
    ) {
      return;
    }
    if (idx === groups.length) {
      if (runD === spilloverDucats && runG === spilloverGlory) {
        solutions.push([...currentCounts]);
      }
      return;
    }

    const g = groups[idx];
    const maxKByD =
      g.ducats > 0
        ? Math.floor((spilloverDucats - runD) / g.ducats)
        : g.models.length;
    const maxKByG =
      g.glory > 0
        ? Math.floor((spilloverGlory - runG) / g.glory)
        : g.models.length;
    const maxK = Math.min(g.models.length, maxKByD, maxKByG);

    for (let k = 0; k <= maxK; k++) {
      currentCounts[idx] = k;
      dfs(idx + 1, runD + k * g.ducats, runG + k * g.glory);
      if (solutions.length >= 2) return;
    }
    currentCounts[idx] = 0;
  };

  dfs(0, 0, 0);

  if (solutions.length === 1) {
    const chosenCounts = solutions[0];
    const totalChosen = chosenCounts.reduce((sum, k) => sum + k, 0);
    // Safety guard: never auto-bench 100% of models
    if (totalChosen > 0 && totalChosen < models.length) {
      let autoBenchedCount = 0;
      for (let i = 0; i < groups.length; i++) {
        const k = chosenCounts[i];
        if (k <= 0) continue;
        // Prefer generic/default names first, then higher original models[] index (later hires)
        const ranked = [...groups[i].models].sort((a, b) => {
          const aGen = isGenericModelName(a.rawCustomName, a.modelName) ? 1 : 0;
          const bGen = isGenericModelName(b.rawCustomName, b.modelName) ? 1 : 0;
          if (aGen !== bGen) return bGen - aGen;
          return b.stagingIndex - a.stagingIndex;
        });
        for (let j = 0; j < k; j++) {
          ranked[j].autoBenched = true;
          ranked[j].checked = false;
          autoBenchedCount += 1;
        }
      }
      return {
        totalModelDucats,
        totalModelGlory,
        spilloverDucats,
        spilloverGlory,
        reserveResolution: "auto_matched",
        autoBenchedCount,
      };
    }
  }

  return {
    totalModelDucats,
    totalModelGlory,
    spilloverDucats,
    spilloverGlory,
    reserveResolution:
      solutions.length >= 2 ? "ambiguous_spillover" : "unmatched_spillover",
    autoBenchedCount: 0,
  };
}

function formatReserveCostDelta(ducats: number, glory: number): string {
  const parts: string[] = [];
  if (ducats > 0) parts.push(`+${ducats}D`);
  if (glory > 0) parts.push(`+${glory}G`);
  return parts.length > 0 ? parts.join(" / ") : "0D";
}

export function computeReserveStatusSummary(input: {
  models: readonly {
    ducats: number;
    glory: number;
    benched: boolean;
    autoBenched: boolean;
  }[];
  exportedDucatRating?: number;
  exportedGloryRating?: number;
  reserveResolution?: ReserveResolutionStatus;
}): ReserveStatusSummary {
  const totalCount = input.models.length;
  let activeCount = 0;
  let benchedCount = 0;
  let fieldedDucats = 0;
  let fieldedGlory = 0;
  let benchedDucats = 0;
  let benchedGlory = 0;
  let hasAutoBench = false;
  let matchesAutoBench = true;

  for (const m of input.models) {
    if (m.autoBenched) hasAutoBench = true;
    if (m.benched !== m.autoBenched) matchesAutoBench = false;
    if (m.benched) {
      benchedCount += 1;
      benchedDucats += m.ducats;
      benchedGlory += m.glory;
    } else {
      activeCount += 1;
      fieldedDucats += m.ducats;
      fieldedGlory += m.glory;
    }
  }

  const hasExportedRating =
    (input.exportedDucatRating ?? 0) > 0 || (input.exportedGloryRating ?? 0) > 0;
  const expD = hasExportedRating ? (input.exportedDucatRating ?? 0) : undefined;
  const expG = hasExportedRating ? (input.exportedGloryRating ?? 0) : undefined;
  const overageDucats = expD !== undefined ? fieldedDucats - expD : 0;
  const overageGlory = expG !== undefined ? fieldedGlory - expG : 0;

  let tone: ReserveStatusSummary["tone"] = "none";
  let statusText = "";

  if (activeCount === 0) {
    tone = "err";
    statusText = "⚠ 0 Active models — click at least 1 unit to field";
  } else if (hasExportedRating && (overageDucats > 0 || overageGlory > 0)) {
    tone = "warn";
    statusText = `⚠ ${formatReserveCostDelta(
      overageDucats,
      overageGlory
    )} over exported rating — click reserve units to bench`;
  } else if (
    hasExportedRating &&
    input.reserveResolution === "auto_matched" &&
    matchesAutoBench &&
    benchedCount > 0
  ) {
    tone = "ok";
    const resWord = benchedCount === 1 ? "reserve" : "reserves";
    statusText = `✓ Auto-benched ${benchedCount} ${resWord} (${formatReserveCostDelta(
      benchedDucats,
      benchedGlory
    )}) to match rating — click any unit to swap`;
  } else if (
    hasExportedRating &&
    overageDucats === 0 &&
    overageGlory === 0 &&
    benchedCount > 0
  ) {
    tone = "ok";
    const resWord = benchedCount === 1 ? "reserve" : "reserves";
    statusText = `✓ Matches exported rating (${benchedCount} ${resWord} benched) — click any unit to swap`;
  } else if (benchedCount > 0) {
    tone = "info";
    const unitWord = benchedCount === 1 ? "unit" : "units";
    statusText = `${benchedCount} ${unitWord} benched — click any unit to swap`;
  }

  return {
    activeCount,
    benchedCount,
    totalCount,
    fieldedDucats,
    fieldedGlory,
    benchedDucats,
    benchedGlory,
    ...(expD !== undefined ? { exportedDucatRating: expD } : {}),
    ...(expG !== undefined ? { exportedGloryRating: expG } : {}),
    overageDucats,
    overageGlory,
    matchesAutoBench,
    hasAutoBench,
    tone,
    statusText,
  };
}

export function stagedModelToDeployUnit(
  model: StagedWarbandModel
): DeployWarbandUnitInput {
  return {
    code: model.code.trim() || deriveTokenCodeStem(model.customName, model.modelName),
    name: model.customName,
    unitType: model.modelName,
    unitTypeLabel: model.modelName,
    ...(model.modelId ? { modelId: model.modelId } : {}),
    base: structuredClone(model.base),
    silhouetteHeight: model.silhouetteHeight,
    move: model.move,
    fly: model.fly,
    keywords: [...model.keywords],
    auras: model.auras.map((a) => ({ ...a })),
    ...(Object.keys(model.initialMarkers).length > 0
      ? { initialMarkers: { ...model.initialMarkers } }
      : {}),
    stats: structuredClone(model.stats),
    loadout: structuredClone(model.loadout),
    ...(model.fireteamId ? { fireteamId: model.fireteamId } : {}),
    ...(model.fireteamKind ? { fireteamKind: model.fireteamKind } : {}),
  };
}
