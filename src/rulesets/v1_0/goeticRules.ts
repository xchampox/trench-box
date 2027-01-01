import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeBaseSupportAtElevation,
  computeLoS25D,
  doesImpassableOrBarrierBlockAtZ,
  getBaseRadiiInches,
  getEffectiveSilhouetteHeight,
  getStackedWalkableFloorsAtPoint,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  isUnitOutOfAction,
  isUnitStowed,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  roundCoord,
  type UnitFootprint3D,
} from "../../engine/geometry";
import {
  isFootprintCleanAgainstSunkenTrenches,
  resolveSafeLedgeOrDisplacementLanding,
} from "../../engine/matchLoop";
import type {
  BaseShape,
  MatchState,
  Point2D,
  RedeployOverlaySpec,
  RulesetCatalog,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../engine/types";
import {
  resolveCanonicalEquipmentId,
  resolveCatalogEquipment,
  resolveCatalogModel,
  resolveCatalogUpgrade,
} from "./index";
import {
  COURT_SIN_FACTION_IDS,
  detectFactionDeadlySin,
  isUnitEquipmentDisabled,
  resolveBaseArchetypeModelId,
  resolveCravenVassalagePledge,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "./loadoutRules";
import {
  isUnitAliveOnBoard,
  measureBaseEdgeDistanceInches,
} from "./passiveModifiers";
import {
  evaluateTargetWeregildStatus,
  findOpposingDisturbingPresenceWarlock,
} from "./factions/courtPassives";
import {
  isGoeticWarlockInHereticWarband,
  isHereticWretchedDonor,
} from "./factions/mercenariesPassives";

/* ============================================================================
 * Unified Acyclic Goetic Grimoire Coordinator (`M8B.3a`)
 * ----------------------------------------------------------------------------
 * Single source of truth for all 24 v1.1 Goetic Spells (23 live, `Undo Creation`
 * parked for `M8C.1`), alias normalization, per-Activation / per-Turn dedup,
 * `Brand of Moloch` free-max overrides, unified Court-SIN vs. Heretic-BLOOD
 * donor pools (+ off-board donor extension seam for `M8B.3b` `Sin Eater`),
 * `Bestial Skin Cloak`, `Horn of Luxuria`, `Coveted Position`, `What is Yours
 * is Mine`, `Greedy Hearts`, `Uncaring Gluttony`, and `Goetic Portal`.
 *
 * Strictly acyclic: imports ONLY `src/engine/*`, `./index`, `./loadoutRules`,
 * `./passiveModifiers`, `./factions/courtPassives`, and
 * `./factions/mercenariesPassives`. Never imported by `factions/*Passives.ts`.
 * ========================================================================== */

export type GoeticTimingBucket =
  | "pre_roll_or_move_toggle"
  | "reactive_interrupt"
  | "cast_spell_action";

export type GoeticCostSpec =
  | 0
  | 1
  | 2
  | 3
  | readonly [1, 2, 3]
  | readonly [2, 4, 6];

export interface GoeticSpellDefinition {
  id: string;
  name: string;
  aliases: readonly string[];
  nameAliases: readonly string[];
  costSpec: GoeticCostSpec;
  timingBucket: GoeticTimingBucket;
  usesCastSpellAction: boolean;
  repeatableInMoveAction?: boolean;
  oncePerTurn?: boolean;
  /** `false` only for `up_undocreation` (parked for M8C.1 dynamic terrain mutation). */
  implemented: boolean;
  usageHint?: string;
}

export const BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER =
  "brand_of_moloch_free_spell" as const;

export const GOETIC_SPELL_REGISTRY: readonly GoeticSpellDefinition[] = [
  // ---- Base Court (9) ----
  {
    id: "up_goetic_greed_blackheart",
    name: "Black Heart",
    aliases: [
      "up_goetic_greed_blackheart",
      "up_goetic_blackheart",
      "up_blackheart",
      "ab_blackheart",
    ],
    nameAliases: ["black heart"],
    costSpec: 1,
    timingBucket: "pre_roll_or_move_toggle",
    usesCastSpellAction: false,
    implemented: true,
    usageHint: "Toggle inside Shoot / Fight / Dash / Stunt / Action roll",
  },
  {
    id: "up_blessingoftheserpentmoon",
    name: "Blessing of the Serpent Moon",
    aliases: [
      "up_blessingoftheserpentmoon",
      "up_goetic_blessingoftheserpentmoon",
      "ab_blessingoftheserpentmoon",
    ],
    nameAliases: ["blessing of the serpent moon"],
    costSpec: [2, 4, 6],
    timingBucket: "reactive_interrupt",
    usesCastSpellAction: false,
    implemented: true,
    usageHint: "Reactive spell (pre-Injury -1/-2/-3 Mod)",
  },
  {
    id: "up_rainingblood",
    name: "Raining Blood",
    aliases: ["up_rainingblood", "up_goetic_rainingblood", "ab_rainingblood"],
    nameAliases: ["raining blood"],
    costSpec: [1, 2, 3],
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Use in Shoot / Fight panel",
  },
  {
    id: "up_slavemaster",
    name: "Slavemaster",
    aliases: ["up_slavemaster", "up_goetic_slavemaster", "ab_slavemaster"],
    nameAliases: ["slavemaster"],
    costSpec: 1,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Command friendly Yoke Fiend within 18\"",
  },
  {
    id: "up_goetic_burninginferno",
    name: "Burning Inferno",
    aliases: [
      "up_goetic_burninginferno",
      "up_burninginferno",
      "ab_burninginferno",
    ],
    nameAliases: ["burning inferno"],
    costSpec: [1, 2, 3],
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Use in Shoot / Cast Spell panel",
  },
  {
    id: "up_bloodmagic",
    name: "Blood Magic",
    aliases: ["up_bloodmagic", "up_goetic_bloodmagic", "ab_bloodmagic"],
    nameAliases: ["blood magic"],
    costSpec: 1,
    timingBucket: "reactive_interrupt",
    usesCastSpellAction: false,
    implemented: true,
    usageHint: "Toggle pre-Injury (+1 InjD to all attack Injury Rolls)",
  },
  {
    id: "up_lefthandpath",
    name: "Left-Hand Path",
    aliases: ["up_lefthandpath", "up_goetic_lefthandpath", "ab_lefthandpath"],
    nameAliases: ["left hand path"],
    costSpec: 2,
    timingBucket: "pre_roll_or_move_toggle",
    usesCastSpellAction: false,
    repeatableInMoveAction: true,
    implemented: true,
    usageHint: 'Use during Move / Dash (24" Teleport)',
  },
  {
    id: "up_oraclebeastcloak",
    name: "Oracle Beast Cloak",
    aliases: [
      "up_oraclebeastcloak",
      "up_goetic_oraclebeastcloak",
      "ab_oraclebeastcloak",
    ],
    nameAliases: ["oracle beast cloak"],
    costSpec: 3,
    timingBucket: "reactive_interrupt",
    usesCastSpellAction: false,
    oncePerTurn: true,
    implemented: true,
    usageHint: "Reactive spell (1/Turn post-Injury -> No Effect)",
  },
  {
    id: "up_shadowwalker",
    name: "Shadow-Walker",
    aliases: ["up_shadowwalker", "up_goetic_shadowwalker", "ab_shadowwalker"],
    nameAliases: ["shadow walker"],
    costSpec: 2,
    timingBucket: "pre_roll_or_move_toggle",
    usesCastSpellAction: false,
    implemented: true,
    usageHint: "Toggle before Retreat (0 Free Strikes • 2 Sin)",
  },

  // ---- Pride (2) ----
  {
    id: "up_goetic_pride_lightofsamael",
    name: "Light of Samael",
    aliases: [
      "up_goetic_pride_lightofsamael",
      "up_goetic_lightofsamael",
      "up_lightofsamael",
      "ab_lightofsamael",
    ],
    nameAliases: ["light of samael"],
    costSpec: 2,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Use in Shoot / Cast Spell panel",
  },
  {
    id: "up_goetic_pride_tooproudtofall",
    name: "Too Proud to Fall",
    aliases: [
      "up_goetic_pride_tooproudtofall",
      "up_goetic_tooproudtofall",
      "up_tooproudtofall",
      "ab_tooproudtofall",
    ],
    nameAliases: ["too proud to fall"],
    costSpec: 2,
    timingBucket: "reactive_interrupt",
    usesCastSpellAction: false,
    implemented: true,
    usageHint: "Reactive spell (ignore Down result)",
  },

  // ---- Greed (2) ----
  {
    id: "up_foolsreward",
    name: "Fool's Reward",
    aliases: [
      "up_foolsreward",
      "up_goetic_foolsreward",
      "up_goetic_greed_foolsreward",
      "ab_foolsreward",
    ],
    nameAliases: ["fool s reward", "fools reward"],
    costSpec: 1,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: 'Use in Shoot / Cast Spell panel (8" Flamethrower + Fill Pockets)',
  },
  {
    id: "up_greedyhearts",
    name: "Greedy Hearts",
    aliases: [
      "up_greedyhearts",
      "up_goetic_greedyhearts",
      "up_goetic_greed_greedyhearts",
      "ab_greedyhearts",
    ],
    nameAliases: ["greedy hearts"],
    costSpec: 1,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: 'Cast Spell: steal up to 6 markers within 3" (Weregild)',
  },

  // ---- Lust (2) ----
  {
    id: "up_calloftheflesh",
    name: "Call of the Flesh",
    aliases: [
      "up_calloftheflesh",
      "up_goetic_calloftheflesh",
      "up_goetic_lust_calloftheflesh",
      "ab_calloftheflesh",
    ],
    nameAliases: ["call of the flesh"],
    costSpec: 2,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Cast Spell: end Activation & compel next enemy activation",
  },
  {
    id: "up_exquisitepain",
    name: "Exquisite Pain",
    aliases: [
      "up_exquisitepain",
      "up_goetic_exquisitepain",
      "up_goetic_lust_exquisitepain",
      "ab_exquisitepain",
    ],
    nameAliases: ["exquisite pain"],
    costSpec: [1, 2, 3],
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Cast Spell: place 1–3 Blood on any model in LoS",
  },

  // ---- Envy (2) ----
  {
    id: "up_covetedposition",
    name: "Coveted Position",
    aliases: [
      "up_covetedposition",
      "up_goetic_covetedposition",
      "up_goetic_envy_covetedposition",
      "ab_covetedposition",
    ],
    nameAliases: ["coveted position"],
    costSpec: 2,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: 'Cast Spell: swap with isolated model ≤12" in LoS',
  },
  {
    id: "up_whatisyoursismine",
    name: "What is Yours is Mine",
    aliases: [
      "up_whatisyoursismine",
      "up_goetic_whatisyoursismine",
      "up_goetic_envy_whatisyoursismine",
      "ab_whatisyoursismine",
    ],
    nameAliases: ["what is yours is mine"],
    costSpec: [1, 2, 3],
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Cast Spell: transfer 1–3 Blood/Blessing/Sin from model in LoS",
  },

  // ---- Gluttony (1) ----
  {
    id: "up_uncaringgluttony",
    name: "Uncaring Gluttony",
    aliases: [
      "up_uncaringgluttony",
      "up_goetic_uncaringgluttony",
      "up_goetic_gluttony_uncaringgluttony",
      "ab_uncaringgluttony",
    ],
    nameAliases: ["uncaring gluttony"],
    costSpec: 2,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Cast Spell: disable 1 Equipment on an unactivated enemy",
  },

  // ---- Wrath (1 — Parked for M8C.1) ----
  {
    id: "up_undocreation",
    name: "Undo Creation",
    aliases: [
      "up_undocreation",
      "up_goetic_undocreation",
      "up_goetic_wrath_undocreation",
      "up_goetic_envy_undocreation",
      "ab_undocreation",
    ],
    nameAliases: ["undo creation"],
    costSpec: 3,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: false,
    usageHint: "⚠ v0.1 (queued for dynamic terrain M8C.1)",
  },

  // ---- Sloth (3) ----
  {
    id: "up_goetic_sloth_charmofacedia",
    name: "Charm of Acedia",
    aliases: [
      "up_goetic_sloth_charmofacedia",
      "up_goetic_charmofacedia",
      "up_charmofacedia",
      "ab_charmofacedia",
    ],
    nameAliases: ["charm of acedia"],
    costSpec: 1,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Cast Spell: next Success Roll auto-succeeds",
  },
  {
    id: "up_dispassionategaze",
    name: "Dispassionate Gaze",
    aliases: [
      "up_dispassionategaze",
      "up_goetic_dispassionategaze",
      "up_goetic_sloth_dispassionategaze",
      "ab_dispassionategaze",
    ],
    nameAliases: ["dispassionate gaze"],
    costSpec: 1,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Use in Shoot / Fight panel",
  },
  {
    id: "up_entropysarrow",
    name: "Entropy's Arrow",
    aliases: [
      "up_entropysarrow",
      "entropys_arrow",
      "ab_entropysarrow",
      "up_goetic_entropysarrow",
      "up_goetic_sloth_entropysarrow",
    ],
    nameAliases: ["entropy s arrow", "entropys arrow"],
    costSpec: 2,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: "Use via ⏳ Defer (2 Sin)",
  },

  // ---- Mercenaries: Goetic Warlock (2) ----
  {
    id: "up_necroticgaze",
    name: "Necrotic Gaze",
    aliases: ["up_necroticgaze", "ab_necroticgaze", "up_goetic_necroticgaze"],
    nameAliases: ["necrotic gaze"],
    costSpec: 0,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: 'Use in Shoot / Cast Spell panel (24" double Blood, Cost 0)',
  },
  {
    id: "up_goeticportal",
    name: "Goetic Portal",
    aliases: ["up_goeticportal", "ab_goeticportal", "up_goetic_goeticportal"],
    nameAliases: ["goetic portal"],
    costSpec: 2,
    timingBucket: "cast_spell_action",
    usesCastSpellAction: true,
    implemented: true,
    usageHint: 'Cast Spell: 6" center-to-center teleport + optional ≤32mm abduct',
  },
];

const GOETIC_DEF_BY_ID = new Map<string, GoeticSpellDefinition>();
const CANONICAL_ID_BY_ALIAS = new Map<string, string>();
const CANONICAL_ID_BY_NAME = new Map<string, string>();

for (const def of GOETIC_SPELL_REGISTRY) {
  GOETIC_DEF_BY_ID.set(def.id, def);
  CANONICAL_ID_BY_ALIAS.set(def.id, def.id);
  for (const a of def.aliases) {
    CANONICAL_ID_BY_ALIAS.set(a.trim().toLowerCase(), def.id);
  }
  for (const n of def.nameAliases) {
    CANONICAL_ID_BY_NAME.set(n.trim().toLowerCase(), def.id);
  }
}

export const NON_CAST_SPELL_ACTION_IDS: ReadonlySet<string> = new Set(
  GOETIC_SPELL_REGISTRY.filter((d) => !d.usesCastSpellAction).map((d) => d.id)
);

const INNATE_MODEL_SPELL_IDS: Readonly<Record<string, readonly string[]>> = {
  md_sorcerer: ["up_goetic_burninginferno"],
  md_hellknight: ["up_bloodmagic"],
  md_hunterofthelefthandpath: [
    "up_lefthandpath",
    "up_oraclebeastcloak",
    "up_shadowwalker",
  ],
  md_goeticwarlock: ["up_necroticgaze", "up_goeticportal"],
};

function normId(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

function normName(raw: string | null | undefined): string {
  return (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\((?:x|×)\d+\)\s*$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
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

function baseMaxMm(base: BaseShape): number {
  return base.kind === "round"
    ? base.mm
    : Math.max(base.widthMm, base.lengthMm);
}

export function getGoeticSpellDefinition(
  spellIdOrName: string | null | undefined,
  catalog?: RulesetCatalog
): GoeticSpellDefinition | null {
  const canonical = resolveCanonicalSpellId(spellIdOrName, catalog);
  if (!canonical) return null;
  return GOETIC_DEF_BY_ID.get(canonical) ?? null;
}

export function getCostSpecBounds(costSpec: GoeticCostSpec): {
  min: number;
  max: number;
  step: number;
  allowed: readonly number[];
} {
  if (typeof costSpec === "number") {
    return { min: costSpec, max: costSpec, step: 1, allowed: [costSpec] };
  }
  const min = costSpec[0];
  const max = costSpec[costSpec.length - 1];
  const step = costSpec.length >= 2 ? Math.max(1, costSpec[1] - costSpec[0]) : 1;
  return { min, max, step, allowed: costSpec };
}

/**
 * Resolves any legacy/TC/shorthand spell ID or normalized spell name to its canonical
 * catalog spell ID. Returns `null` for passive Goetic Abilities (`powerKind === "ability"`)
 * or non-spell entries.
 */
export function resolveCanonicalSpellId(
  rawIdOrName: string | null | undefined,
  catalog?: RulesetCatalog
): string | null {
  if (!rawIdOrName) return null;
  const trimmed = rawIdOrName.trim();
  if (!trimmed) return null;
  const low = normId(trimmed);

  const directAlias = CANONICAL_ID_BY_ALIAS.get(low);
  if (directAlias) return directAlias;

  const nName = normName(trimmed);
  const nameAlias = CANONICAL_ID_BY_NAME.get(nName);
  if (nameAlias) return nameAlias;

  if (catalog) {
    const catUp = resolveCatalogUpgrade(catalog, trimmed);
    if (catUp) {
      if (catUp.powerKind === "spell") {
        return CANONICAL_ID_BY_ALIAS.get(normId(catUp.id)) ?? normId(catUp.id);
      }
      return null;
    }
    const catAb = catalog.abilities[trimmed] ?? catalog.abilities[low];
    if (catAb) {
      if (catAb.powerKind === "spell") {
        return CANONICAL_ID_BY_ALIAS.get(normId(catAb.id)) ?? normId(catAb.id);
      }
      return null;
    }
    for (const entry of Object.values(catalog.upgrades)) {
      if (entry.powerKind === "spell" && normName(entry.name) === nName) {
        return CANONICAL_ID_BY_ALIAS.get(normId(entry.id)) ?? normId(entry.id);
      }
    }
  }
  return null;
}

export function spellUsesCastSpellAction(
  spellIdOrName: string,
  catalog?: RulesetCatalog
): boolean {
  const canonical =
    resolveCanonicalSpellId(spellIdOrName, catalog) ?? normId(spellIdOrName);
  const def = GOETIC_DEF_BY_ID.get(canonical);
  if (def) return def.usesCastSpellAction;
  if (NON_CAST_SPELL_ACTION_IDS.has(canonical)) return false;
  if (catalog) {
    const catEntry =
      resolveCatalogUpgrade(catalog, canonical) ?? catalog.abilities[canonical];
    if (catEntry && catEntry.powerKind === "spell") {
      return /cast\s+spell\s+action/i.test(catEntry.rulesText ?? "");
    }
  }
  return true;
}

export interface UnitKnownSpellSummary {
  id: string;
  name: string;
  costHint: number;
  maxCostHint: number;
  costStep: number;
  usageHint?: string;
  usesCastSpellAction: boolean;
  timingBucket?: GoeticTimingBucket;
  implemented?: boolean;
}

/**
 * Single source of truth for the Goetic Spells a unit knows:
 * 1. Innate Warband-Entry spells by archetype `modelId` + catalog `innatePowers`.
 * 2. Explicitly equipped / purchased spell upgrades & abilities (including Koraktor
 *    cross-Sin spells & Gifted Familiar unlocks).
 * 3. `Craven Vassalage` *Pledged to Moloch* bonus innate `Burning Inferno`.
 */
export function listUnitKnownSpells(
  profile: UnitProfile,
  catalog: RulesetCatalog
): UnitKnownSpellSummary[] {
  const out: UnitKnownSpellSummary[] = [];
  const seen = new Set<string>();

  const pushCanonicalSpell = (
    rawId: string | undefined,
    rawName?: string
  ): void => {
    const canonicalId =
      resolveCanonicalSpellId(rawId, catalog) ??
      resolveCanonicalSpellId(rawName, catalog);
    if (!canonicalId || seen.has(canonicalId)) return;

    const catEntry =
      resolveCatalogUpgrade(catalog, canonicalId) ??
      catalog.abilities[canonicalId];
    if (catEntry && catEntry.powerKind === "ability") return;

    seen.add(canonicalId);
    const regDef = GOETIC_DEF_BY_ID.get(canonicalId);
    const displayName = regDef?.name ?? catEntry?.name ?? rawName ?? canonicalId;

    let min = 1;
    let max = 1;
    let step = 1;
    if (regDef) {
      const b = getCostSpecBounds(regDef.costSpec);
      min = b.min;
      max = b.max;
      step = b.step;
    } else if (catEntry?.sinCost !== undefined && catEntry.sinCost !== null) {
      const s = String(catEntry.sinCost).trim();
      const rangeM = s.match(/^(\d+)\s*[-–]\s*(\d+)$/);
      if (rangeM) {
        min = Number.parseInt(rangeM[1], 10);
        max = Number.parseInt(rangeM[2], 10);
      } else {
        const single = Number.parseInt(s, 10);
        if (Number.isFinite(single)) {
          min = single;
          max = single;
        }
      }
    }

    const usesCastSpellAction = regDef
      ? regDef.usesCastSpellAction
      : spellUsesCastSpellAction(canonicalId, catalog);
    out.push({
      id: canonicalId,
      name: displayName,
      costHint: min,
      maxCostHint: max,
      costStep: step,
      ...(regDef?.usageHint ? { usageHint: regDef.usageHint } : {}),
      usesCastSpellAction,
      ...(regDef ? { timingBucket: regDef.timingBucket, implemented: regDef.implemented } : {}),
    });
  };

  if (profile.modelId && profile.modelId.trim().length > 0) {
    const catModel = resolveCatalogModel(catalog, profile.modelId);
    const archetypeId = normId(
      catModel?.replacesUnitId
        ? resolveCatalogModel(catalog, catModel.replacesUnitId)?.id ??
            catModel.replacesUnitId
        : catModel?.id ?? profile.modelId
    );
    if (INNATE_MODEL_SPELL_IDS[archetypeId]) {
      for (const pid of INNATE_MODEL_SPELL_IDS[archetypeId]) {
        pushCanonicalSpell(pid);
      }
    }
    for (const pid of catModel?.innatePowers ?? []) {
      pushCanonicalSpell(pid);
    }
  }

  for (const up of profile.loadout?.upgrades ?? []) {
    pushCanonicalSpell(up.id, up.name);
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    pushCanonicalSpell(ab.id, ab.name);
  }
  for (const pid of profile.purchasedUpgrades ?? []) {
    pushCanonicalSpell(pid);
  }
  for (const rawAb of profile.abilities ?? []) {
    pushCanonicalSpell(rawAb, rawAb);
  }

  if (resolveCravenVassalagePledge(profile, catalog) === "moloch") {
    pushCanonicalSpell("up_goetic_burninginferno");
  }

  return out;
}

export function unitKnowsSpell(
  profile: UnitProfile,
  catalog: RulesetCatalog,
  spellIdOrName: string
): boolean {
  const canonical =
    resolveCanonicalSpellId(spellIdOrName, catalog) ?? normId(spellIdOrName);
  return listUnitKnownSpells(profile, catalog).some((s) => s.id === canonical);
}

/**
 * Returns `true` when `profile` has ANY Goetic Power (Spell OR Ability, innate or purchased)
 * — used by High Cathedra of Pride's `Non Pavebo` donor exclusion (Court p. 17).
 */
export function unitHasAnyGoeticPower(
  profile: UnitProfile,
  catalog?: RulesetCatalog
): boolean {
  if (catalog && listUnitKnownSpells(profile, catalog).length > 0) return true;
  if (profile.modelId && catalog) {
    const cm = resolveCatalogModel(catalog, profile.modelId);
    if ((cm?.innatePowers?.length ?? 0) > 0) return true;
  }
  const isGoeticUpgrade = (id: string, name?: string): boolean => {
    const low = normId(id);
    if (
      low.startsWith("ab_demonicaura") ||
      low === "ab_auraofsin" ||
      low === "ab_totemic"
    ) {
      return false;
    }
    if (resolveCanonicalSpellId(low, catalog)) return true;
    if (catalog) {
      const up = resolveCatalogUpgrade(catalog, id);
      if (up) return up.powerKind === "spell" || up.powerKind === "ability";
      const ab = catalog.abilities[id] ?? catalog.abilities[low];
      if (ab) return ab.powerKind === "spell";
    }
    if (low.startsWith("up_goetic_") || low.startsWith("go_")) return true;
    if (name && resolveCanonicalSpellId(name, catalog)) return true;
    return false;
  };
  for (const up of profile.loadout?.upgrades ?? []) {
    if (isGoeticUpgrade(up.id, up.name)) return true;
  }
  for (const pid of profile.purchasedUpgrades ?? []) {
    if (isGoeticUpgrade(pid)) return true;
  }
  for (const ab of profile.loadout?.abilities ?? []) {
    if (isGoeticUpgrade(ab.id, ab.name)) return true;
  }
  for (const abName of profile.abilities ?? []) {
    if (isGoeticUpgrade(abName, abName)) return true;
  }
  return false;
}

/* ============================================================================
 * Equipment-Status Helpers (`Bestial Skin Cloak`, `Brand of Moloch`, `Horn of Luxuria`)
 * ========================================================================== */

function unitHasActiveEquipmentToken(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog,
  canonicalIds: readonly string[],
  normalizedNames: readonly string[]
): boolean {
  const idSet = new Set(canonicalIds.map((x) => x.toLowerCase()));
  const nameSet = new Set(normalizedNames.map((x) => normName(x)));

  const isDisabled = (rawId: string): boolean => {
    if (!uState) return false;
    return isUnitEquipmentDisabled(uState, rawId, catalog);
  };

  for (const eq of profile.loadout?.equipment ?? []) {
    const canon = normId(resolveCanonicalEquipmentId(catalog, eq.id) ?? eq.id);
    if (idSet.has(canon) || idSet.has(normId(eq.id)) || nameSet.has(normName(eq.name))) {
      if (!isDisabled(canon) && !isDisabled(eq.id)) return true;
    }
  }
  for (const rawEq of profile.equipment ?? []) {
    const canon = normId(resolveCanonicalEquipmentId(catalog, rawEq) ?? rawEq);
    if (idSet.has(canon) || idSet.has(normId(rawEq)) || nameSet.has(normName(rawEq))) {
      if (!isDisabled(canon) && !isDisabled(rawEq)) return true;
    }
  }
  return false;
}

export function unitHasActiveBestialSkinCloak(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  return unitHasActiveEquipmentToken(
    profile,
    uState,
    catalog,
    ["eq_bestialskincloak"],
    ["bestial skin cloak"]
  );
}

export function bestialSkinCloakTurnFlag(turn: number): string {
  return `bestial_skin_cloak_used_turn_${Math.max(1, Math.round(turn))}`;
}

/**
 * `Bestial Skin Cloak` (`Spirit of the Beast`, Rulebook p. 68):
 * Once per Turn — usable on active turn OR out-of-turn Melee Attacks (Retreat Free Strikes /
 * commanded Fights) if unspent this Turn and not chewed by `Uncaring Gluttony`.
 */
export function isBestialSkinCloakAvailableThisTurn(
  state: MatchState,
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  if (!uState || !unitHasActiveBestialSkinCloak(profile, uState, catalog)) {
    return false;
  }
  return !uState.flags.includes(bestialSkinCloakTurnFlag(state.turn));
}

export function markBestialSkinCloakUsedThisTurn(
  draft: MatchState,
  unitId: string
): void {
  const u = draft.units[unitId];
  if (!u) return;
  const flag = bestialSkinCloakTurnFlag(draft.turn);
  if (!u.flags.includes(flag)) {
    u.flags.push(flag);
  }
}

export function unitHasActiveBrandOfMoloch(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  return unitHasActiveEquipmentToken(
    profile,
    uState,
    catalog,
    ["eq_brandofmoloch"],
    ["brand of moloch"]
  );
}

export function findEligibleInfanticideWretchedTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string
): Array<{ unitId: string; code: string; name: string; gapInches: number }> {
  const caster = findProfileById(state, casterId);
  const cu = state.units[casterId];
  if (!caster || !cu || !isUnitAliveOnBoard(cu, ruleset.statusFlags)) return [];
  const kws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    resolveUnitEffectiveFactionId(state, ruleset.catalog, caster),
    caster
  );
  if (!kws.has("ELITE")) return [];
  if (!unitHasActiveBrandOfMoloch(caster, cu, ruleset.catalog)) return [];

  const out: Array<{ unitId: string; code: string; name: string; gapInches: number }> = [];
  for (const friend of state.rosters[caster.side].profiles) {
    if (friend.id === casterId) continue;
    const fu = state.units[friend.id];
    if (!fu || !isUnitAliveOnBoard(fu, ruleset.statusFlags)) continue;
    const baseId = resolveBaseArchetypeModelId(ruleset.catalog, friend);
    if (baseId !== "md_wretched" && normId(friend.modelId) !== "md_wretched") {
      continue;
    }
    const gap = roundCoord(measureBaseEdgeDistanceInches(caster, cu, friend, fu));
    if (gap <= 1.0 + 1e-4) {
      out.push({
        unitId: friend.id,
        code: friend.code,
        name: friend.name,
        gapInches: gap,
      });
    }
  }
  out.sort((a, b) => a.gapInches - b.gapInches || a.unitId.localeCompare(b.unitId));
  return out;
}

export function unitHasActiveHornOfLuxuria(
  profile: UnitProfile,
  uState: UnitState | undefined,
  catalog: RulesetCatalog
): boolean {
  if (
    unitHasActiveEquipmentToken(
      profile,
      uState,
      catalog,
      ["eq_hornofluxuria"],
      ["horn of luxuria"]
    )
  ) {
    return true;
  }
  // Legacy upgrade alias fallback (`up_hornofluxuria`) when not disabled
  const disabled = uState
    ? isUnitEquipmentDisabled(uState, "eq_hornofluxuria", catalog)
    : false;
  if (disabled) return false;
  return (profile.loadout?.upgrades ?? []).some(
    (up) => normId(up.id) === "up_hornofluxuria" || normName(up.name) === "horn of luxuria"
  );
}

/**
 * `Horn of Luxuria` (`Black Serenade`, Court p. 27):
 * Any model in a Flesh Divan of Lust Warband taking a `Dash ACTION` while a friendly
 * bearer with `Horn of Luxuria` is live on the battlefield may spend `1 SIN MARKER`
 * as if casting a Goetic Spell to add `+1 DICE` to the Dash Risky Success Roll.
 */
export function findLiveFriendlyHornOfLuxuriaBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  dashingProfile?: UnitProfile
): { unitId: string; code: string; name: string } | null {
  const effFid = dashingProfile
    ? resolveUnitEffectiveFactionId(state, ruleset.catalog, dashingProfile)
    : null;
  const sideFid =
    effFid ??
    (state.rosters[side].faction ? normId(state.rosters[side].faction) : null);
  const isLustSide =
    detectFactionDeadlySin(effFid) === "lust" ||
    sideFid === COURT_SIN_FACTION_IDS.lust ||
    /lust/i.test(state.rosters[side].faction ?? "") ||
    state.rosters[side].profiles.some(
      (p) =>
        detectFactionDeadlySin(
          resolveUnitEffectiveFactionId(state, ruleset.catalog, p)
        ) === "lust"
    );
  if (!isLustSide) return null;

  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;
    if (unitHasActiveHornOfLuxuria(p, u, ruleset.catalog)) {
      return { unitId: p.id, code: p.code, name: p.name };
    }
  }
  return null;
}

/**
 * `Horn of Luxuria` (`Rapt in Pleasure`, Court p. 27):
 * Enemy models without `ARTIFICIAL` that are `Down` within `4.0"` of an alive bearer
 * must pass a `Success Roll` to stand up.
 */
export function findOpposingRaptInPleasureBearer(
  state: MatchState,
  ruleset: RulesetConstants,
  downUnitId: string
): { unitId: string; code: string; name: string; gapInches: number } | null {
  const prof = findProfileById(state, downUnitId);
  const u = state.units[downUnitId];
  if (!prof || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) return null;
  const kws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    resolveUnitEffectiveFactionId(state, ruleset.catalog, prof),
    prof
  );
  if (kws.has("ARTIFICIAL")) return null;

  const oppSide: Side = prof.side === "south" ? "north" : "south";
  let best: { unitId: string; code: string; name: string; gapInches: number } | null =
    null;
  for (const opp of state.rosters[oppSide].profiles) {
    const ou = state.units[opp.id];
    if (!ou || !isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
    if (!unitHasActiveHornOfLuxuria(opp, ou, ruleset.catalog)) continue;
    const gap = roundCoord(measureBaseEdgeDistanceInches(prof, u, opp, ou));
    if (gap <= 4.0 + 1e-4 && (!best || gap < best.gapInches)) {
      best = { unitId: opp.id, code: opp.code, name: opp.name, gapInches: gap };
    }
  }
  return best;
}

/* ============================================================================
 * Brand of Moloch Free-Max & Per-Activation / Per-Turn Dedup
 * ========================================================================== */

export function hasBrandOfMolochFreeSpell(
  state: MatchState,
  casterId: string
): boolean {
  const act = state.activeActivation;
  if (!act || act.unitId !== casterId) return false;
  return act.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER);
}

export function resolveEffectiveGoeticSpellCost(input: {
  state: MatchState;
  casterId: string;
  spellId: string;
  requestedTier?: number;
  catalog?: RulesetCatalog;
}): {
  effectiveCost: number;
  resolvedTier: number;
  freeByBrandOfMoloch: boolean;
} {
  const def = getGoeticSpellDefinition(input.spellId, input.catalog);
  const bounds = def
    ? getCostSpecBounds(def.costSpec)
    : { min: 1, max: 1, step: 1, allowed: [1] };
  const freeByMoloch = hasBrandOfMolochFreeSpell(input.state, input.casterId);
  if (freeByMoloch) {
    return {
      effectiveCost: 0,
      resolvedTier: bounds.max,
      freeByBrandOfMoloch: true,
    };
  }
  const req =
    typeof input.requestedTier === "number" && Number.isFinite(input.requestedTier)
      ? Math.round(input.requestedTier)
      : bounds.min;
  // Snap to closest valid allowed tier (handles [2, 4, 6] and [1, 2, 3])
  let chosen = bounds.allowed[0];
  for (const val of bounds.allowed) {
    if (val <= req) chosen = val;
  }
  return {
    effectiveCost: chosen,
    resolvedTier: chosen,
    freeByBrandOfMoloch: false,
  };
}

export function canCastDistinctSpell(
  spellsCastIds: readonly string[],
  spellIdOrName: string,
  hasShroudOfBalak: boolean,
  refereeOverride = false
): {
  allowed: boolean;
  currentCount: number;
  maxAllowed: number;
  lockReason: string | null;
} {
  const key = resolveCanonicalSpellId(spellIdOrName) ?? normId(spellIdOrName);
  // v1.1 Court p. 13: Left-Hand Path can be cast multiple times during a single Move/Dash ACTION
  if (key === "up_lefthandpath") {
    const lhpCount = spellsCastIds.filter(
      (s) => (resolveCanonicalSpellId(s) ?? normId(s)) === "up_lefthandpath"
    ).length;
    return {
      allowed: true,
      currentCount: lhpCount,
      maxAllowed: 99,
      lockReason: null,
    };
  }

  const allCounts = new Map<string, number>();
  const actionCounts = new Map<string, number>();
  for (const s of spellsCastIds) {
    const k = resolveCanonicalSpellId(s) ?? normId(s);
    if (k === "up_lefthandpath") continue;
    allCounts.set(k, (allCounts.get(k) ?? 0) + 1);
    if (spellUsesCastSpellAction(k)) {
      actionCounts.set(k, (actionCounts.get(k) ?? 0) + 1);
    }
  }
  const currentCount = allCounts.get(key) ?? 0;

  if (!spellUsesCastSpellAction(key)) {
    const allowed = refereeOverride || currentCount < 1;
    return {
      allowed,
      currentCount,
      maxAllowed: 1,
      lockReason: allowed ? null : "Max 1 cast of each spell per activation.",
    };
  }

  const totalActionCasts = Array.from(actionCounts.values()).reduce(
    (a, b) => a + b,
    0
  );

  if (!hasShroudOfBalak) {
    const allowed = refereeOverride || currentCount < 1;
    return {
      allowed,
      currentCount,
      maxAllowed: 1,
      lockReason: allowed ? null : "Max 1 cast of each spell per activation.",
    };
  }

  // v1.1 Shroud of Balak (Court p. 42)
  const hasDoubleCastAnySpell = Array.from(actionCounts.values()).some(
    (c) => c >= 2
  );

  if (!refereeOverride && hasDoubleCastAnySpell) {
    return {
      allowed: false,
      currentCount,
      maxAllowed: currentCount >= 2 ? 2 : 0,
      lockReason:
        "Shroud of Balak: no further Cast Spell Actions allowed after double-casting.",
    };
  }

  if (key === "up_entropysarrow" || key === "up_calloftheflesh") {
    const allowed = refereeOverride || currentCount < 1;
    return {
      allowed,
      currentCount,
      maxAllowed: 1,
      lockReason: allowed ? null : "Max 1 cast of each spell per activation.",
    };
  }

  if (currentCount === 0) {
    return {
      allowed: true,
      currentCount: 0,
      maxAllowed: totalActionCasts === 0 ? 2 : 1,
      lockReason: null,
    };
  }
  if (currentCount === 1 && totalActionCasts === 1) {
    return { allowed: true, currentCount: 1, maxAllowed: 2, lockReason: null };
  }
  if (refereeOverride) {
    return { allowed: true, currentCount, maxAllowed: 2, lockReason: null };
  }
  return {
    allowed: false,
    currentCount,
    maxAllowed: 1,
    lockReason:
      totalActionCasts > 1
        ? "Shroud of Balak: double-cast requires casting the same spell as your 1st and 2nd Cast Spell Actions."
        : "Max 1 cast of each spell per activation.",
  };
}

export function getReactiveSpellTriggerKey(
  casterId: string,
  canonicalSpellId: string
): string {
  return `goetic_reactive:${casterId}:${canonicalSpellId}`;
}

/* ============================================================================
 * Unified Fuel Pool & Donor Pipeline (`SIN` vs. Heretic `BLOOD` + Off-Board Hook)
 * ========================================================================== */

export interface SinBatteryCandidate {
  unitId: string;
  code: string;
  name: string;
  sinCount: number;
  isSelf: boolean;
  /** Marker pool paid by this donor (`"sin"` for Court; `"blood"` for Heretic Goetic Warlock). */
  markerId?: "sin" | "blood";
  /** Optional donor kind for UI hints & off-board seams (`M8B.3b` Sin Eater). */
  donorSource?: "friendly_demonic" | "friendly_lust" | "friendly_wretched" | "enemy_blood" | "stowed_offboard";
}

export interface SinDonorCandidate extends SinBatteryCandidate {
  nearestEnemyDist: number;
  hasGoeticPowers: boolean;
}

export interface SinDeductionEntry {
  unitId: string;
  amount: number;
  markerId?: "sin" | "blood";
}

export type ExtraGoeticDonorProvider = (input: {
  state: MatchState;
  ruleset: RulesetConstants;
  side: Side;
  casterId?: string;
  fuelKind: "sin" | "blood";
}) => SinDonorCandidate[];

export type ExtraGoeticDonorSpender = (input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  entry: SinDeductionEntry;
}) => boolean;

const extraDonorProviders: ExtraGoeticDonorProvider[] = [];
const extraDonorSpenders: ExtraGoeticDonorSpender[] = [];

/**
 * Extension seam reserved for `M8B.3b` (`Sin Eater` off-board stowed victims & `Altar of Torment`)
 * so off-board `SIN`/`BLOOD` donors plug straight into `resolveGoeticFuelPool` and `spendGoeticSpellCost`.
 */
export function registerExtraGoeticDonorHook(
  provider: ExtraGoeticDonorProvider,
  spender?: ExtraGoeticDonorSpender
): () => void {
  extraDonorProviders.push(provider);
  if (spender) extraDonorSpenders.push(spender);
  return () => {
    const pIdx = extraDonorProviders.indexOf(provider);
    if (pIdx >= 0) extraDonorProviders.splice(pIdx, 1);
    if (spender) {
      const sIdx = extraDonorSpenders.indexOf(spender);
      if (sIdx >= 0) extraDonorSpenders.splice(sIdx, 1);
    }
  };
}

/**
 * Built-in M8B.3b off-board Goetic donor hook for stowed models (e.g. inside a Sin Eater,
 * Mercenaries p. 14): `BLOOD MARKERS` and `SIN MARKERS` on a devoured model can be removed
 * to pay the cost of Goetic Spells, obeying Court `SIN` vs. Heretic Warlock `BLOOD` fuel rules.
 */
registerExtraGoeticDonorHook(({ state, ruleset, side, casterId, fuelKind }) => {
  const out: SinDonorCandidate[] = [];
  const casterProfile = casterId ? findProfileById(state, casterId) : undefined;
  const casterFid = casterProfile
    ? resolveUnitEffectiveFactionId(state, ruleset.catalog, casterProfile)
    : null;
  const deadlySin = casterFid
    ? detectFactionDeadlySin(casterFid)
    : detectSideDeadlySinLocal(state, ruleset.catalog, side);
  const isPride = deadlySin === "pride";

  for (const unitSide of ["south", "north"] as const) {
    for (const p of state.rosters[unitSide].profiles) {
      const u = state.units[p.id];
      if (!u || !isUnitStowed(u) || isUnitOutOfAction(u, ruleset.statusFlags)) {
        continue;
      }
      const carrierId = u.stowedInUnitId!;
      const carrierProf = findProfileById(state, carrierId);
      const carrierU = state.units[carrierId];
      if (!carrierProf || !carrierU || isUnitOutOfAction(carrierU, ruleset.statusFlags)) {
        continue;
      }

      if (fuelKind === "sin") {
        const sinCount = Math.max(0, Math.round(u.markers.sin ?? 0));
        if (sinCount <= 0) continue;
        // Court casters can draw SIN from any model stowed inside a friendly carrier,
        // or from their own friendly DEMONIC/Lust model stowed inside an enemy carrier.
        const carrierIsFriendly = carrierProf.side === side;
        const stowedIsFriendly = p.side === side;
        if (!carrierIsFriendly && !stowedIsFriendly) continue;
        const hasGoetic = unitHasAnyGoeticPower(p, ruleset.catalog);
        if (isPride && stowedIsFriendly && casterId && p.id !== casterId && hasGoetic) {
          continue;
        }
        out.push({
          unitId: p.id,
          code: p.code,
          name: `${p.name} (in [${carrierProf.code}])`,
          sinCount,
          isSelf: false,
          markerId: "sin",
          donorSource: "stowed_offboard",
          nearestEnemyDist: 0,
          hasGoeticPowers: hasGoetic,
        });
      } else {
        // Heretic Goetic Warlock (`fuelKind: "blood"`): stowed enemy models OR stowed friendly Wretched
        const bloodCount = Math.max(0, Math.round(u.markers.blood ?? 0));
        if (bloodCount <= 0) continue;
        const isEnemyStowed = p.side !== side;
        const isFriendlyWretchedStowed =
          p.side === side && isHereticWretchedDonor(ruleset.catalog, p);
        if (!isEnemyStowed && !isFriendlyWretchedStowed) continue;
        out.push({
          unitId: p.id,
          code: p.code,
          name: `${p.name} (in [${carrierProf.code}])`,
          sinCount: bloodCount,
          isSelf: false,
          markerId: "blood",
          donorSource: "stowed_offboard",
          nearestEnemyDist: 0,
          hasGoeticPowers: false,
        });
      }
    }
  }
  return out;
});

function detectSideDeadlySinLocal(
  state: MatchState,
  catalog: RulesetCatalog,
  side: Side
): ReturnType<typeof detectFactionDeadlySin> {
  const fStr = state.rosters[side].faction;
  const direct = detectFactionDeadlySin(fStr);
  if (direct) return direct;
  for (const p of state.rosters[side].profiles) {
    const s = detectFactionDeadlySin(resolveUnitEffectiveFactionId(state, catalog, p));
    if (s) return s;
  }
  return null;
}

function sideHasVetitiVoluptasLocal(
  state: MatchState,
  catalog: RulesetCatalog,
  side: Side,
  casterProfile?: UnitProfile
): boolean {
  const casterFid = casterProfile
    ? resolveUnitEffectiveFactionId(state, catalog, casterProfile)
    : null;
  if (detectFactionDeadlySin(casterFid) === "lust") return true;
  if (detectSideDeadlySinLocal(state, catalog, side) === "lust") return true;
  return /lust/i.test(state.rosters[side].faction ?? "");
}

function unitIsDemonicLocal(
  state: MatchState,
  catalog: RulesetCatalog,
  profile: UnitProfile
): boolean {
  const kws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    resolveUnitEffectiveFactionId(state, catalog, profile),
    profile
  );
  return kws.has("DEMONIC");
}

export interface GoeticFuelPoolResult {
  fuelKind: "sin" | "blood";
  totalAvailable: number;
  donors: SinDonorCandidate[];
}

/**
 * Unified donor pool resolver supporting:
 * - Court & Sin Variants (`SIN MARKERS` on live friendly `DEMONIC` models; Pride `Non Pavebo`
 *   excludes other Goetic-power models; Lust `Vetiti Voluptas` includes non-`DEMONIC` friendlies).
 * - Heretic Legions & Variants `Goetic Warlock` (`BLOOD MARKERS` on friendly `Wretched` FIRST,
 *   excluding friendly Wretched within `1.0"` of an opposing `Goetic Warlock` per `Disturbing Presence`,
 *   then live enemy models with `excludePrimaryTargetId` pushed last so default auto-pick doesn't
 *   strip Injury Blood off the attack's primary target).
 * - Extensible off-board donor hooks (`M8B.3b` `Sin Eater` stowed models).
 */
export function resolveGoeticFuelPool(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId?: string,
  opts?: { excludePrimaryTargetId?: string | null }
): GoeticFuelPoolResult {
  const casterProfile = casterId ? findProfileById(state, casterId) : undefined;
  const isHereticWarlock = Boolean(
    casterProfile &&
      isGoeticWarlockInHereticWarband(state, ruleset.catalog, casterProfile)
  );
  const fuelKind: "sin" | "blood" = isHereticWarlock ? "blood" : "sin";
  const oppSide: Side = side === "south" ? "north" : "south";

  const liveEnemies: { x: number; y: number; z: number }[] = [];
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    liveEnemies.push({ x: eu.x, y: eu.y, z: eu.z });
  }

  const measureNearestEnemy = (u: UnitState | undefined): number => {
    if (!u || liveEnemies.length === 0) return 999;
    let best = 999;
    for (const e of liveEnemies) {
      const d = Math.hypot(u.x - e.x, u.y - e.y, u.z - e.z);
      if (d < best) best = d;
    }
    return roundCoord(best);
  };

  if (isHereticWarlock) {
    const wretchedDonors: SinDonorCandidate[] = [];
    const enemyDonors: SinDonorCandidate[] = [];

    // 1. Friendly Wretched FIRST — excluding any friendly Wretched within 1.0" of an OPPOSING Goetic Warlock
    //    (Mercenaries p. 13 Disturbing Presence: opponent cannot remove BLOOD from models they own within 1" of enemy Warlock).
    for (const fp of state.rosters[side].profiles) {
      const fu = state.units[fp.id];
      if (!fu || isUnitNonBlocking(fu, ruleset.statusFlags)) continue;
      if (!isHereticWretchedDonor(ruleset.catalog, fp)) continue;
      const blood = fu.markers.blood ?? 0;
      if (blood <= 0) continue;
      if (findOpposingDisturbingPresenceWarlock(state, ruleset, fp.id)) {
        continue;
      }
      wretchedDonors.push({
        unitId: fp.id,
        code: fp.code,
        name: fp.name,
        sinCount: blood,
        isSelf: false,
        markerId: "blood",
        donorSource: "friendly_wretched",
        nearestEnemyDist: measureNearestEnemy(fu),
        hasGoeticPowers: false,
      });
    }
    wretchedDonors.sort(
      (a, b) =>
        b.sinCount - a.sinCount ||
        a.nearestEnemyDist - b.nearestEnemyDist ||
        a.unitId.localeCompare(b.unitId)
    );

    // 2. Enemy models (removing Blood from enemy models is NOT blocked by your own Warlock's Disturbing Presence;
    //    skip/deprioritize `excludePrimaryTargetId` so default FIFO doesn't strip Injury Blood off the attack target).
    const primaryTargetId = opts?.excludePrimaryTargetId ?? null;
    for (const ep of state.rosters[oppSide].profiles) {
      const eu = state.units[ep.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const blood = eu.markers.blood ?? 0;
      if (blood <= 0) continue;
      enemyDonors.push({
        unitId: ep.id,
        code: ep.code,
        name: ep.name,
        sinCount: blood,
        isSelf: false,
        markerId: "blood",
        donorSource: "enemy_blood",
        nearestEnemyDist: 0,
        hasGoeticPowers: false,
      });
    }
    enemyDonors.sort((a, b) => {
      const aPrimary = primaryTargetId && a.unitId === primaryTargetId ? 1 : 0;
      const bPrimary = primaryTargetId && b.unitId === primaryTargetId ? 1 : 0;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      return b.sinCount - a.sinCount || a.unitId.localeCompare(b.unitId);
    });

    const extras = extraDonorProviders.flatMap((fn) =>
      fn({ state, ruleset, side, casterId, fuelKind })
    );
    const donors = [...wretchedDonors, ...enemyDonors, ...extras];
    const totalAvailable = donors.reduce((s, d) => s + d.sinCount, 0);
    return { fuelKind, totalAvailable, donors };
  }

  // Court & Sin Variants (`SIN MARKERS`)
  const casterFid = casterProfile
    ? resolveUnitEffectiveFactionId(state, ruleset.catalog, casterProfile)
    : null;
  const deadlySin = casterFid
    ? detectFactionDeadlySin(casterFid)
    : detectSideDeadlySinLocal(state, ruleset.catalog, side);
  const isLust =
    deadlySin === "lust" ||
    sideHasVetitiVoluptasLocal(state, ruleset.catalog, side, casterProfile);
  const isPride = deadlySin === "pride";

  const donors: SinDonorCandidate[] = [];
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    const sinCount = u.markers.sin ?? 0;
    if (sinCount <= 0) continue;

    const hasGoetic = unitHasAnyGoeticPower(p, ruleset.catalog);
    // Pride `Non Pavebo` (Court p. 17): cannot spend SIN from OTHER friendly models with Goetic Powers
    if (isPride && casterId && p.id !== casterId && hasGoetic) {
      continue;
    }

    const isDemonic = unitIsDemonicLocal(state, ruleset.catalog, p);
    const eligible = p.id === casterId || isLust || isDemonic;
    if (!eligible) continue;

    donors.push({
      unitId: p.id,
      code: p.code,
      name: p.name,
      sinCount,
      isSelf: p.id === casterId,
      markerId: "sin",
      donorSource: isDemonic ? "friendly_demonic" : "friendly_lust",
      nearestEnemyDist: measureNearestEnemy(u),
      hasGoeticPowers: hasGoetic,
    });
  }

  donors.sort(
    (a, b) =>
      a.nearestEnemyDist - b.nearestEnemyDist ||
      b.sinCount - a.sinCount ||
      Number(b.isSelf) - Number(a.isSelf) ||
      a.unitId.localeCompare(b.unitId)
  );

  const extras = extraDonorProviders.flatMap((fn) =>
    fn({ state, ruleset, side, casterId, fuelKind })
  );
  const allDonors = [...donors, ...extras];
  const totalAvailable = allDonors.reduce((s, d) => s + d.sinCount, 0);
  return { fuelKind, totalAvailable, donors: allDonors };
}

export function getEligibleSinBatteries(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId?: string,
  opts?: { excludePrimaryTargetId?: string | null }
): SinBatteryCandidate[] {
  const pool = resolveGoeticFuelPool(state, ruleset, side, casterId, opts);
  if (pool.fuelKind === "blood") {
    return pool.donors.map((d) => ({
      unitId: d.unitId,
      code: d.code,
      name: d.name,
      sinCount: d.sinCount,
      isSelf: d.isSelf,
      markerId: d.markerId,
      donorSource: d.donorSource,
    }));
  }
  return [...pool.donors]
    .sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || b.sinCount - a.sinCount)
    .map((d) => ({
      unitId: d.unitId,
      code: d.code,
      name: d.name,
      sinCount: d.sinCount,
      isSelf: d.isSelf,
      markerId: d.markerId,
      donorSource: d.donorSource,
    }));
}

export function getEligibleSinDonors(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId?: string,
  opts?: { excludePrimaryTargetId?: string | null }
): SinDonorCandidate[] {
  return resolveGoeticFuelPool(state, ruleset, side, casterId, opts).donors;
}

export function planFrontlineFirstSinDeductions(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId: string,
  sinNeeded: number,
  opts?: { excludePrimaryTargetId?: string | null }
): {
  fuelKind: "sin" | "blood";
  totalAvailable: number;
  canAfford: boolean;
  donors: SinDonorCandidate[];
  deductions: SinDeductionEntry[];
} {
  const pool = resolveGoeticFuelPool(state, ruleset, side, casterId, opts);
  const needed = Math.max(0, Math.round(sinNeeded));
  if (needed <= 0) {
    return {
      fuelKind: pool.fuelKind,
      totalAvailable: pool.totalAvailable,
      canAfford: true,
      donors: pool.donors,
      deductions: [],
    };
  }
  if (pool.totalAvailable < needed) {
    return {
      fuelKind: pool.fuelKind,
      totalAvailable: pool.totalAvailable,
      canAfford: false,
      donors: pool.donors,
      deductions: [],
    };
  }
  let rem = needed;
  const deductions: SinDeductionEntry[] = [];
  for (const d of pool.donors) {
    if (rem <= 0) break;
    const take = Math.min(rem, d.sinCount);
    if (take > 0) {
      deductions.push({
        unitId: d.unitId,
        amount: take,
        ...(d.markerId === "blood" ? { markerId: "blood" as const } : {}),
      });
      rem -= take;
    }
  }
  return {
    fuelKind: pool.fuelKind,
    totalAvailable: pool.totalAvailable,
    canAfford: rem === 0,
    donors: pool.donors,
    deductions,
  };
}

export function validateSinDeductions(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  casterId: string,
  requiredCost: number,
  deductions: readonly SinDeductionEntry[]
): { ok: boolean; reason?: string; deductions: SinDeductionEntry[] } {
  const needed = Math.max(0, Math.round(requiredCost));
  if (needed <= 0) return { ok: true, deductions: [] };

  const pool = resolveGoeticFuelPool(state, ruleset, side, casterId);
  const byId = new Map(pool.donors.map((d) => [d.unitId, d]));
  const totalsByUnit = new Map<string, number>();

  for (const entry of deductions) {
    const amt = Math.round(entry.amount);
    if (amt <= 0) continue;
    const donor = byId.get(entry.unitId);
    if (!donor) {
      return {
        ok: false,
        reason:
          pool.fuelKind === "blood"
            ? `Model "${entry.unitId}" is not an eligible Blood donor for Goetic Magick.`
            : `Model "${entry.unitId}" is not an eligible Sin donor for this spell.`,
        deductions: [],
      };
    }
    const nextAmt = (totalsByUnit.get(entry.unitId) ?? 0) + amt;
    if (nextAmt > donor.sinCount) {
      return {
        ok: false,
        reason: `[${donor.code}] only has ${donor.sinCount} ${
          pool.fuelKind === "blood" ? "Blood" : "Sin"
        } available.`,
        deductions: [],
      };
    }
    totalsByUnit.set(entry.unitId, nextAmt);
  }

  let total = 0;
  const normalized: SinDeductionEntry[] = [];
  for (const [unitId, amount] of totalsByUnit.entries()) {
    const donor = byId.get(unitId)!;
    total += amount;
    normalized.push({
      unitId,
      amount,
      ...(donor.markerId === "blood" ? { markerId: "blood" as const } : {}),
    });
  }

  if (total !== needed) {
    return {
      ok: false,
      reason: `Expected ${needed} ${
        pool.fuelKind === "blood" ? "Blood" : "Sin"
      } allocated, got ${total}.`,
      deductions: [],
    };
  }
  return { ok: true, deductions: normalized };
}

/**
 * Checks whether `casterId` can legally cast `spellIdOrName` right now (knowledge,
 * implementation status, per-Activation / per-Turn dedup, `Bestial Skin Cloak` lock on
 * `Oracle Beast Cloak`, and fuel affordability including `Brand of Moloch` free-max).
 */
export function canCastGoeticSpell(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string,
  spellIdOrName: string,
  opts?: {
    requestedTier?: number;
    hasShroudOfBalak?: boolean;
    refereeOverride?: boolean;
    excludePrimaryTargetId?: string | null;
    ignoreActivationActionCastLock?: boolean;
    skipKnowledgeCheck?: boolean;
  }
): {
  canCast: boolean;
  reason: string | null;
  canonicalSpellId: string | null;
  fuelKind: "sin" | "blood";
  effectiveCost: number;
  resolvedTier: number;
  freeByBrandOfMoloch: boolean;
  totalAvailableFuel: number;
  donors: SinDonorCandidate[];
} {
  const empty = (reason: string, canonical: string | null = null) => ({
    canCast: false,
    reason,
    canonicalSpellId: canonical,
    fuelKind: "sin" as const,
    effectiveCost: 0,
    resolvedTier: 0,
    freeByBrandOfMoloch: false,
    totalAvailableFuel: 0,
    donors: [] as SinDonorCandidate[],
  });

  const profile = findProfileById(state, casterId);
  const u = state.units[casterId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) {
    return empty("Spellcaster is not alive on the battlefield.");
  }
  const canonical = resolveCanonicalSpellId(spellIdOrName, ruleset.catalog);
  if (!canonical) {
    return empty(`Unknown Goetic Spell "${spellIdOrName}".`);
  }
  const def = GOETIC_DEF_BY_ID.get(canonical);
  if (def && !def.implemented) {
    return empty(`${def.name} is queued for M8C.1 (dynamic terrain).`, canonical);
  }
  if (!opts?.skipKnowledgeCheck && !unitKnowsSpell(profile, ruleset.catalog, canonical)) {
    return empty(`[${profile.code}] does not know ${def?.name ?? canonical}.`, canonical);
  }

  // Oracle Beast Cloak: once per Turn + hard-blocked if carrying active Bestial Skin Cloak (Rulebook p. 68)
  if (canonical === "up_oraclebeastcloak") {
    if (unitHasActiveBestialSkinCloak(profile, u, ruleset.catalog)) {
      return empty(
        "Bestial Skin Cloak blocks casting Oracle Beast Cloak (Rulebook p. 68).",
        canonical
      );
    }
    if (u.oracleCloakUsedTurn === state.turn) {
      return empty(
        "Oracle Beast Cloak already cast this Turn (once per Turn).",
        canonical
      );
    }
  }

  const override = Boolean(opts?.refereeOverride ?? state.activeActivation?.refereeOverride);
  const act = state.activeActivation;

  // Per-Activation dedup
  if (act && act.unitId === casterId) {
    const hasShroud =
      opts?.hasShroudOfBalak ??
      unitHasActiveEquipmentToken(
        profile,
        u,
        ruleset.catalog,
        ["eq_shroudofbalak"],
        ["shroud of balak"]
      );
    const dedup = canCastDistinctSpell(
      act.spellsCastIds,
      canonical,
      hasShroud,
      override
    );
    if (!dedup.allowed && !opts?.ignoreActivationActionCastLock) {
      return empty(dedup.lockReason ?? "Spell already cast this Activation.", canonical);
    }
  } else if (act && def?.timingBucket === "reactive_interrupt" && !override) {
    // Reactive interrupt during another model's Activation (Court p. 6: max 1/Activation)
    const reactiveKey = getReactiveSpellTriggerKey(casterId, canonical);
    if (act.appliedTriggers.includes(reactiveKey)) {
      return empty(
        `${def.name} already cast during this Activation.`,
        canonical
      );
    }
  }

  const costEval = resolveEffectiveGoeticSpellCost({
    state,
    casterId,
    spellId: canonical,
    requestedTier: opts?.requestedTier,
    catalog: ruleset.catalog,
  });
  const pool = resolveGoeticFuelPool(state, ruleset, profile.side, casterId, {
    excludePrimaryTargetId: opts?.excludePrimaryTargetId,
  });

  if (pool.totalAvailable < costEval.effectiveCost) {
    return {
      canCast: false,
      reason: `Requires ${costEval.effectiveCost} ${
        pool.fuelKind === "blood" ? "Blood" : "Sin"
      } (${pool.totalAvailable} available).`,
      canonicalSpellId: canonical,
      fuelKind: pool.fuelKind,
      effectiveCost: costEval.effectiveCost,
      resolvedTier: costEval.resolvedTier,
      freeByBrandOfMoloch: costEval.freeByBrandOfMoloch,
      totalAvailableFuel: pool.totalAvailable,
      donors: pool.donors,
    };
  }

  return {
    canCast: true,
    reason: null,
    canonicalSpellId: canonical,
    fuelKind: pool.fuelKind,
    effectiveCost: costEval.effectiveCost,
    resolvedTier: costEval.resolvedTier,
    freeByBrandOfMoloch: costEval.freeByBrandOfMoloch,
    totalAvailableFuel: pool.totalAvailable,
    donors: pool.donors,
  };
}

/**
 * Unified Goetic Spell cost payment & cast-tracking mutator.
 * - Handles `Brand of Moloch` free-max (`0` fuel deducted, consumes `brand_of_moloch_free_spell`).
 * - Deducts `SIN` (Court) or `BLOOD` (Heretic Goetic Warlock) using explicit `donorDeductions`
 *   if provided, or FIFO `planFrontlineFirstSinDeductions` otherwise.
 * - Supports off-board donor hooks (`M8B.3b`).
 * - Records `spellsCastIds` (when active caster) or `goetic_reactive:<casterId>:<spellId>`
 *   (when reactive during opponent Activation) and `oracleCloakUsedTurn` for `Oracle Beast Cloak`.
 */
export function spendGoeticSpellCost(input: {
  draft: MatchState;
  ruleset: RulesetConstants;
  casterId: string;
  spellId: string;
  requestedTier?: number;
  donorDeductions?: readonly SinDeductionEntry[];
  excludePrimaryTargetId?: string | null;
  skipRecordSpellCast?: boolean;
  /** Allows non-spell Goetic-fuel rules like `Horn of Luxuria` *Black Serenade* (1 Sin). */
  customCostOverride?: number;
}): {
  ok: boolean;
  reason?: string;
  fuelKind: "sin" | "blood";
  costPaid: number;
  resolvedTier: number;
  freeByBrandOfMoloch: boolean;
  deductionsApplied: SinDeductionEntry[];
} {
  const { draft, ruleset, casterId, spellId } = input;
  const profile = findProfileById(draft, casterId);
  if (!profile) {
    return {
      ok: false,
      reason: "Spellcaster not found.",
      fuelKind: "sin",
      costPaid: 0,
      resolvedTier: 0,
      freeByBrandOfMoloch: false,
      deductionsApplied: [],
    };
  }

  const canonical =
    resolveCanonicalSpellId(spellId, ruleset.catalog) ?? normId(spellId);

  let effectiveCost: number;
  let resolvedTier: number;
  let freeByMoloch = false;

  if (typeof input.customCostOverride === "number") {
    effectiveCost = Math.max(0, Math.round(input.customCostOverride));
    resolvedTier = effectiveCost;
  } else {
    const costEval = resolveEffectiveGoeticSpellCost({
      state: draft,
      casterId,
      spellId: canonical,
      requestedTier: input.requestedTier,
      catalog: ruleset.catalog,
    });
    effectiveCost = costEval.effectiveCost;
    resolvedTier = costEval.resolvedTier;
    freeByMoloch = costEval.freeByBrandOfMoloch;
  }

  const pool = resolveGoeticFuelPool(draft, ruleset, profile.side, casterId, {
    excludePrimaryTargetId: input.excludePrimaryTargetId,
  });

  let appliedDeductions: SinDeductionEntry[] = [];

  if (effectiveCost > 0) {
    if (input.donorDeductions && input.donorDeductions.length > 0) {
      const check = validateSinDeductions(
        draft,
        ruleset,
        profile.side,
        casterId,
        effectiveCost,
        input.donorDeductions
      );
      if (!check.ok) {
        return {
          ok: false,
          reason: check.reason ?? "Invalid Goetic fuel donor allocation.",
          fuelKind: pool.fuelKind,
          costPaid: 0,
          resolvedTier,
          freeByBrandOfMoloch: false,
          deductionsApplied: [],
        };
      }
      appliedDeductions = check.deductions;
    } else {
      const plan = planFrontlineFirstSinDeductions(
        draft,
        ruleset,
        profile.side,
        casterId,
        effectiveCost,
        { excludePrimaryTargetId: input.excludePrimaryTargetId }
      );
      if (!plan.canAfford) {
        return {
          ok: false,
          reason: `Insufficient ${
            pool.fuelKind === "blood" ? "Blood" : "Sin"
          } (requires ${effectiveCost}, ${plan.totalAvailable} available).`,
          fuelKind: pool.fuelKind,
          costPaid: 0,
          resolvedTier,
          freeByBrandOfMoloch: false,
          deductionsApplied: [],
        };
      }
      appliedDeductions = plan.deductions;
    }

    for (const d of appliedDeductions) {
      let handledByExtra = false;
      for (const spender of extraDonorSpenders) {
        if (spender({ draft, ruleset, entry: d })) {
          handledByExtra = true;
          break;
        }
      }
      if (handledByExtra) continue;
      const u = draft.units[d.unitId];
      if (!u) continue;
      const markerKey = d.markerId ?? pool.fuelKind;
      const cur = Math.max(0, Math.round(u.markers[markerKey] ?? 0));
      const next = Math.max(0, cur - d.amount);
      if (next > 0) {
        u.markers[markerKey] = next;
      } else {
        delete u.markers[markerKey];
      }
    }
  }

  // Consume Brand of Moloch free-spell flag if used
  if (freeByMoloch && draft.activeActivation?.unitId === casterId) {
    draft.activeActivation.appliedTriggers =
      draft.activeActivation.appliedTriggers.filter(
        (t) => t !== BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER
      );
  }

  // Record cast dedup tracking
  if (!input.skipRecordSpellCast && typeof input.customCostOverride !== "number") {
    if (draft.activeActivation?.unitId === casterId) {
      draft.activeActivation.spellsCastIds.push(canonical);
    } else if (draft.activeActivation) {
      const rKey = getReactiveSpellTriggerKey(casterId, canonical);
      if (!draft.activeActivation.appliedTriggers.includes(rKey)) {
        draft.activeActivation.appliedTriggers.push(rKey);
      }
    }
    if (canonical === "up_oraclebeastcloak" && draft.units[casterId]) {
      draft.units[casterId].oracleCloakUsedTurn = draft.turn;
    }
  }

  return {
    ok: true,
    fuelKind: pool.fuelKind,
    costPaid: effectiveCost,
    resolvedTier,
    freeByBrandOfMoloch: freeByMoloch,
    deductionsApplied: appliedDeductions,
  };
}

/* ============================================================================
 * Spatial Validators for `Coveted Position` & `Goetic Portal`
 * ========================================================================== */

function resolveStandableLandingZ(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  pos: Point2D,
  rot: number,
  explicitZ?: number | null
): number {
  const floors = getStackedWalkableFloorsAtPoint(
    pos,
    profile.silhouetteHeight,
    state.terrain,
    ruleset.movement
  );
  if (typeof explicitZ === "number" && Number.isFinite(explicitZ)) {
    return roundCoord(explicitZ);
  }
  if (floors.length === 0) return 0;
  const maxOverhang = ruleset.movement.maxLedgeOverhangRatio ?? 0.35;
  for (let i = floors.length - 1; i >= 0; i--) {
    const z = floors[i];
    if (Math.abs(z) <= 1e-4) return 0;
    const sup = computeBaseSupportAtElevation(
      pos,
      rot,
      profile.base,
      z,
      state.terrain,
      ruleset.movement
    );
    if (sup.overhangRatio <= maxOverhang + 1e-3) return roundCoord(z);
  }
  return roundCoord(floors[0]);
}

function checkUnitPlacementLegality(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  profile: UnitProfile;
  uState: UnitState;
  destPos: { x: number; y: number; z: number };
  ignoreUnitIds?: ReadonlySet<string>;
  allowUnsupportedLedgeDrop?: boolean;
}): { ok: boolean; reason: string | null } {
  const { state, ruleset, unitId, profile, uState, destPos } = input;
  const rot = normalizeDegrees(uState.rot);
  const footprint = { center: { x: destPos.x, y: destPos.y }, rot, base: profile.base };
  const effHeight = getEffectiveSilhouetteHeight(profile, uState, ruleset.statusFlags);

  // 1. Board bounds
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  if (
    destPos.x < supX - 1e-3 ||
    destPos.x > state.board.width - supX + 1e-3 ||
    destPos.y < supY - 1e-3 ||
    destPos.y > state.board.height - supY + 1e-3
  ) {
    return { ok: false, reason: "Destination is outside battlefield bounds." };
  }

  // 2. Impassable / wall / non-standable barrier interior overlap
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? [];
  for (const piece of state.terrain) {
    const isImpassable =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(piece, destPos.z, effHeight, impassableTag);
    const isBarrier =
      isNonStandableBarrierPiece(piece) &&
      doesImpassableOrBarrierBlockAtZ(piece, destPos.z, effHeight, impassableTag);
    const isSolidAbove =
      piece.floorZ > destPos.z + freeStep + 1e-4 &&
      (piece.undersideZ === undefined ||
        destPos.z + effHeight > piece.undersideZ + 1e-4) &&
      !piece.tags.includes("ladder") &&
      !piece.tags.some((t) => slopeTags.includes(t));

    if (
      (isImpassable || isBarrier || isSolidAbove) &&
      areBaseAndPolygonOverlapping2D(footprint, piece.points)
    ) {
      return { ok: false, reason: `Overlaps impassable terrain (${piece.label}).` };
    }
  }

  // 3. Sunken trench rim & elevated floor support (relaxed only for Goetic Portal ledge drop)
  if (!input.allowUnsupportedLedgeDrop) {
    if (
      !isFootprintCleanAgainstSunkenTrenches(
        footprint,
        destPos.z,
        state.terrain,
        ruleset.movement.trenchTag
      )
    ) {
      return { ok: false, reason: "Cannot straddle a sunken trench rim." };
    }
    if (destPos.z > 0.05) {
      const sup = computeBaseSupportAtElevation(
        { x: destPos.x, y: destPos.y },
        rot,
        profile.base,
        destPos.z,
        state.terrain,
        ruleset.movement
      );
      const maxOverhang = ruleset.movement.maxLedgeOverhangRatio ?? 0.35;
      if (sup.overhangRatio > maxOverhang + 1e-3) {
        return { ok: false, reason: "Insufficient elevated floor support (>35% overhang)." };
      }
    }
  }

  // 4. Other live units overlap
  for (const s of ["south", "north"] as const) {
    for (const op of state.rosters[s].profiles) {
      if (op.id === unitId || input.ignoreUnitIds?.has(op.id)) continue;
      const ou = state.units[op.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      const otherH = getEffectiveSilhouetteHeight(op, ou, ruleset.statusFlags);
      const zOverlap =
        destPos.z < ou.z + otherH - 1e-4 && ou.z < destPos.z + effHeight - 1e-4;
      if (!zOverlap) continue;
      if (
        areBasesOverlapping2D(footprint, {
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: op.base,
        })
      ) {
        return { ok: false, reason: `Overlaps [${op.code}] ${op.name}.` };
      }
    }
  }

  return { ok: true, reason: null };
}

export interface CovetedPositionTargetInfo {
  unitId: string;
  code: string;
  name: string;
  side: Side;
  gapInches: number;
  swapFits: boolean;
  blockedReason: string | null;
}

/**
 * `Coveted Position` (Envy, Court p. 29):
 * Lists live models (friend or foe, excl. self) within `12.0"` base-to-base, in 2.5D LoS,
 * and strictly `> 1.0"` from ALL other live models.
 */
export function listCovetedPositionTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string
): CovetedPositionTargetInfo[] {
  const caster = findProfileById(state, casterId);
  const cu = state.units[casterId];
  if (!caster || !cu || !isUnitAliveOnBoard(cu, ruleset.statusFlags)) return [];

  const unitOccluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
  const out: CovetedPositionTargetInfo[] = [];

  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === casterId) continue;
      const u = state.units[p.id];
      if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;

      const gap = roundCoord(measureBaseEdgeDistanceInches(caster, cu, p, u));
      if (gap > 12.0 + 1e-4) continue;

      const los = computeLoS25D({
        observerProfile: caster,
        observerState: cu,
        targetProfile: p,
        targetState: u,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders,
      });
      if (los.status === "BLOCKED") continue;

      // Target must be > 1.0" away from ALL other live models (including the caster)
      let isolated = true;
      for (const os of ["south", "north"] as const) {
        for (const op of state.rosters[os].profiles) {
          if (op.id === p.id) continue;
          const ou = state.units[op.id];
          if (!ou || !isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
          if (measureBaseEdgeDistanceInches(p, u, op, ou) <= 1.0 + 1e-4) {
            isolated = false;
            break;
          }
        }
        if (!isolated) break;
      }
      if (!isolated) continue;

      const fit = validateCovetedPositionSwap(state, ruleset, casterId, p.id);
      out.push({
        unitId: p.id,
        code: p.code,
        name: p.name,
        side: p.side,
        gapInches: gap,
        swapFits: fit.swapFits,
        blockedReason: fit.blockedReason,
      });
    }
  }

  out.sort((a, b) => a.gapInches - b.gapInches || a.unitId.localeCompare(b.unitId));
  return out;
}

export function validateCovetedPositionSwap(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string,
  targetId: string
): {
  eligibleTarget: boolean;
  swapFits: boolean;
  blockedReason: string | null;
  casterDest: { x: number; y: number; z: number } | null;
  targetDest: { x: number; y: number; z: number } | null;
} {
  const caster = findProfileById(state, casterId);
  const cu = state.units[casterId];
  const target = findProfileById(state, targetId);
  const tu = state.units[targetId];
  if (
    !caster ||
    !cu ||
    !target ||
    !tu ||
    casterId === targetId ||
    !isUnitAliveOnBoard(cu, ruleset.statusFlags) ||
    !isUnitAliveOnBoard(tu, ruleset.statusFlags)
  ) {
    return {
      eligibleTarget: false,
      swapFits: false,
      blockedReason: "Target not found or not alive.",
      casterDest: null,
      targetDest: null,
    };
  }

  const gap = measureBaseEdgeDistanceInches(caster, cu, target, tu);
  if (gap > 12.0 + 1e-4) {
    return {
      eligibleTarget: false,
      swapFits: false,
      blockedReason: `Target is out of 12.0" range (${gap.toFixed(1)}").`,
      casterDest: null,
      targetDest: null,
    };
  }
  const unitOccluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
  const los = computeLoS25D({
    observerProfile: caster,
    observerState: cu,
    targetProfile: target,
    targetState: tu,
    terrain: state.terrain,
    statusFlags: ruleset.statusFlags,
    infiniteHeightTags: ruleset.los?.infiniteHeightTags,
    unitOccluders,
  });
  if (los.status === "BLOCKED") {
    return {
      eligibleTarget: false,
      swapFits: false,
      blockedReason: "Target is not in Line of Sight.",
      casterDest: null,
      targetDest: null,
    };
  }

  // Strictly > 1.0" away from all other models
  for (const os of ["south", "north"] as const) {
    for (const op of state.rosters[os].profiles) {
      if (op.id === targetId) continue;
      const ou = state.units[op.id];
      if (!ou || !isUnitAliveOnBoard(ou, ruleset.statusFlags)) continue;
      if (measureBaseEdgeDistanceInches(target, tu, op, ou) <= 1.0 + 1e-4) {
        return {
          eligibleTarget: false,
          swapFits: false,
          blockedReason: `Target must be >1.0" from all other models ([${op.code}] is ≤1.0").`,
          casterDest: null,
          targetDest: null,
        };
      }
    }
  }

  const casterDest = {
    x: roundCoord(tu.x),
    y: roundCoord(tu.y),
    z: resolveStandableLandingZ(state, ruleset, caster, { x: tu.x, y: tu.y }, cu.rot, tu.z),
  };
  const targetDest = {
    x: roundCoord(cu.x),
    y: roundCoord(cu.y),
    z: resolveStandableLandingZ(state, ruleset, target, { x: cu.x, y: cu.y }, tu.rot, cu.z),
  };

  const ignoreBoth = new Set([casterId, targetId]);
  const checkA = checkUnitPlacementLegality({
    state,
    ruleset,
    unitId: casterId,
    profile: caster,
    uState: cu,
    destPos: casterDest,
    ignoreUnitIds: ignoreBoth,
  });
  if (!checkA.ok) {
    return {
      eligibleTarget: true,
      swapFits: false,
      blockedReason: `Caster cannot fit at [${target.code}]'s spot: ${checkA.reason}`,
      casterDest,
      targetDest,
    };
  }

  const checkB = checkUnitPlacementLegality({
    state,
    ruleset,
    unitId: targetId,
    profile: target,
    uState: tu,
    destPos: targetDest,
    ignoreUnitIds: ignoreBoth,
  });
  if (!checkB.ok) {
    return {
      eligibleTarget: true,
      swapFits: false,
      blockedReason: `[${target.code}] cannot fit at caster's spot: ${checkB.reason}`,
      casterDest,
      targetDest,
    };
  }

  return {
    eligibleTarget: true,
    swapFits: true,
    blockedReason: null,
    casterDest,
    targetDest,
  };
}

export function buildCovetedPositionOverlaySpec(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  casterId: string;
}): RedeployOverlaySpec | null {
  const { state, ruleset, casterId } = input;
  const caster = findProfileById(state, casterId);
  const cu = state.units[casterId];
  if (!caster || !cu) return null;
  const { rx, ry } = getBaseRadiiInches(caster.base);
  const targets = listCovetedPositionTargets(state, ruleset, casterId);
  return {
    unitId: casterId,
    originCenter: { x: cu.x, y: cu.y },
    originZ: cu.z,
    rangeRadiusFromOriginCenterInches: roundCoord(12.0 + Math.max(rx, ry)),
    rangeLabel: '🌀 12.0" Coveted Position',
    highlightTerrainIds: [],
    highlightUnitIds: targets.map((t) => t.unitId),
    ghost: null,
  };
}

/* ============================================================================
 * `What is Yours is Mine` (Envy, Court p. 29) & `Greedy Hearts` (Greed, Court p. 21)
 * ========================================================================== */

export type TransferableMarkerKind = "blood" | "blessing" | "sin" | "infection";

export interface MarkerTransferEligibility {
  unitId: string;
  code: string;
  name: string;
  side: Side;
  available: Record<TransferableMarkerKind, number>;
  bloodBlockedReason: string | null;
}

function isFriendlyGolemBloodRemovalBlocked(
  state: MatchState,
  catalog: RulesetCatalog,
  casterSide: Side,
  targetProf: UnitProfile
): boolean {
  if (targetProf.side !== casterSide) return false;
  const kws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    resolveUnitEffectiveFactionId(state, catalog, targetProf),
    targetProf
  );
  return kws.has("GOLEM");
}

/**
 * `What is Yours is Mine` (Envy, Court p. 29):
 * Any model (friend or foe, excl. self) in 2.5D LoS (board-wide).
 * Transfers `blood | blessing | sin` ONLY (strictly NEVER `infection`).
 * Respects friendly `GOLEM` Blood-removal ban & opposing `Disturbing Presence`
 * strictly when removing `BLOOD` from a friendly model owned by the caster.
 */
export function listWhatIsYoursIsMineTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string
): MarkerTransferEligibility[] {
  const caster = findProfileById(state, casterId);
  const cu = state.units[casterId];
  if (!caster || !cu || !isUnitAliveOnBoard(cu, ruleset.statusFlags)) return [];

  const occluders = collectMatchStateUnitLoSOccluders(state, ruleset.statusFlags);
  const out: MarkerTransferEligibility[] = [];

  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === casterId) continue;
      const u = state.units[p.id];
      if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;

      const los = computeLoS25D({
        observerProfile: caster,
        observerState: cu,
        targetProfile: p,
        targetState: u,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders: occluders,
      });
      if (los.status === "BLOCKED") continue;

      let bloodBlockedReason: string | null = null;
      if (isFriendlyGolemBloodRemovalBlocked(state, ruleset.catalog, caster.side, p)) {
        bloodBlockedReason = "Friendly GOLEM cannot have Blood Markers removed.";
      } else if (p.side === caster.side) {
        const dp = findOpposingDisturbingPresenceWarlock(state, ruleset, p.id);
        if (dp) {
          bloodBlockedReason = `Disturbing Presence ([${dp.code}] ≤1") blocks removing Blood from friendly models.`;
        }
      }

      const blood = bloodBlockedReason ? 0 : Math.max(0, Math.round(u.markers.blood ?? 0));
      const blessing = Math.max(0, Math.round(u.markers.blessing ?? 0));
      const sin = Math.max(0, Math.round(u.markers.sin ?? 0));

      if (blood + blessing + sin <= 0) continue;
      out.push({
        unitId: p.id,
        code: p.code,
        name: p.name,
        side: p.side,
        available: { blood, blessing, sin, infection: 0 },
        bloodBlockedReason,
      });
    }
  }
  return out;
}

/**
 * `Greedy Hearts` (Greed, Court p. 21):
 * Models (friend or foe, excl. self) within `3.0"` base-edge that meet or exceed the live
 * Weregild Threshold via `evaluateTargetWeregildStatus` (pure-Glory models with
 * `hasDucatCost === false` are strictly excluded!). May remove up to `6` markers of
 * `{ blood, blessing, infection, sin }` in any combination and place them on the caster.
 */
export function collectGreedyHeartsEligibleDonors(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string
): MarkerTransferEligibility[] {
  const caster = findProfileById(state, casterId);
  const cu = state.units[casterId];
  if (!caster || !cu || !isUnitAliveOnBoard(cu, ruleset.statusFlags)) return [];

  const out: MarkerTransferEligibility[] = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === casterId) continue;
      const u = state.units[p.id];
      if (!u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) continue;

      const gap = measureBaseEdgeDistanceInches(caster, cu, p, u);
      if (gap > 3.0 + 1e-4) continue;

      // Precision Guard #2: reuse `evaluateTargetWeregildStatus` (respects Amass Wealth halving
      // AND treats pure-Glory models with `hasDucatCost === false` as neither above nor below -> false).
      const weregild = evaluateTargetWeregildStatus(state, ruleset, p, u);
      if (!weregild.hasDucatCost || !weregild.atOrAboveThreshold) continue;

      let bloodBlockedReason: string | null = null;
      if (isFriendlyGolemBloodRemovalBlocked(state, ruleset.catalog, caster.side, p)) {
        bloodBlockedReason = "Friendly GOLEM cannot have Blood Markers removed.";
      } else if (p.side === caster.side) {
        const dp = findOpposingDisturbingPresenceWarlock(state, ruleset, p.id);
        if (dp) {
          bloodBlockedReason = `Disturbing Presence ([${dp.code}] ≤1") blocks removing Blood from friendly models.`;
        }
      }

      const blood = bloodBlockedReason ? 0 : Math.max(0, Math.round(u.markers.blood ?? 0));
      const blessing = Math.max(0, Math.round(u.markers.blessing ?? 0));
      const sin = Math.max(0, Math.round(u.markers.sin ?? 0));
      const infection = Math.max(0, Math.round(u.markers.infection ?? 0));
      if (blood + blessing + sin + infection <= 0) continue;

      out.push({
        unitId: p.id,
        code: p.code,
        name: p.name,
        side: p.side,
        available: { blood, blessing, sin, infection },
        bloodBlockedReason,
      });
    }
  }
  return out;
}

/* ============================================================================
 * `Uncaring Gluttony` (Gluttony, Court p. 33) — Strict `Equipment`-Only Filter
 * ========================================================================== */

export interface UncaringGluttonyTarget {
  unitId: string;
  code: string;
  name: string;
  eligibleEquipment: Array<{ id: string; name: string }>;
}

const SPENT_CONSUMABLE_FLAG_BY_EQ_ID: Readonly<Record<string, string>> = {
  eq_chthonicvessel: "chthonic_vessel_spent",
  eq_blessedicon: "blessed_icon_spent",
  eq_unholytrinket: "unholy_trinket_spent",
  eq_sacrificiallamb: "sacrificial_lamb_spent",
  eq_martyrdomdevice: "martyrdom_device_spent",
  eq_minenhelm: "minenhelm_spent",
  eq_smokescreen: "smokescreen_spent",
  eq_elixirofalkhidr: "elixir_spent",
  eq_stolensentimentality: "stolen_sentimentality_spent",
  eq_floweroflotos: "flower_of_lytos_spent",
  eq_floweroflytos: "flower_of_lytos_spent",
  eq_iscariotsrope: "iscariots_rope_spent",
};

function isDeployableEquipmentUnavailableToChew(
  state: MatchState,
  u: UnitState,
  eqId: string
): boolean {
  const low = normId(eqId);
  // Deployed-on-board flags ("no longer considered to be carrying it", Precision Guard #4)
  if (
    u.flags.includes(`${low}_deployed`) ||
    u.flags.includes(`deployed_${low}`) ||
    u.flags.includes(`deployed:${low}`) ||
    u.flags.includes("deployable_deployed")
  ) {
    return true;
  }
  // Check if a matching deployed terrain piece / marker exists on the battlefield
  for (const t of state.terrain) {
    const tagHit =
      t.tags.includes(low) ||
      (t.presetId && normId(t.presetId) === low) ||
      (low === "eq_altaroftorment" && t.tags.includes("altar_of_torment")) ||
      (low === "eq_armouredsanctum" && t.tags.includes("armoured_sanctum"));
    if (!tagHit) continue;
    // Already set up on the battlefield -> no longer carried; also verify >1.0" distance
    return true;
  }
  return false;
}

/**
 * `Uncaring Gluttony` (Gluttony, Court p. 33):
 * Pick 1 unactivated enemy model (board-wide, no LoS required) and 1 piece of Equipment
 * strictly of Type `Equipment` (excluding Weapons, Grenades, Armour, Shields, `Special`,
 * already-chewed items, spent `CONSUMABLE`s, and deployed / `> 1.0"` `DEPLOYABLE`s).
 */
export function listUncaringGluttonyTargets(
  state: MatchState,
  ruleset: RulesetConstants,
  casterId: string
): UncaringGluttonyTarget[] {
  const caster = findProfileById(state, casterId);
  if (!caster) return [];
  const oppSide: Side = caster.side === "south" ? "north" : "south";
  const out: UncaringGluttonyTarget[] = [];

  for (const enemy of state.rosters[oppSide].profiles) {
    const eu = state.units[enemy.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    if (eu.flags.includes("activated")) continue;

    const seen = new Set<string>();
    const eligibleEquipment: Array<{ id: string; name: string }> = [];

    const inspectEq = (rawId: string, rawName?: string): void => {
      const canon = normId(resolveCanonicalEquipmentId(ruleset.catalog, rawId) ?? rawId);
      if (!canon || seen.has(canon)) return;
      if (isUnitEquipmentDisabled(eu, canon, ruleset.catalog)) return;

      const catEq = resolveCatalogEquipment(ruleset.catalog, canon);
      if (!catEq) return;

      // Strict Type === "Equipment" check (never Weapons, Grenades, Armour, Shields, Special)
      const isStrictEquipment =
        catEq.category === "equipment" &&
        (!catEq.equipType || catEq.equipType.toLowerCase() === "equipment");
      if (!isStrictEquipment) return;

      const kws = new Set((catEq.keywords ?? []).map((k) => k.trim().toUpperCase()));
      // Exclude spent CONSUMABLE items
      if (kws.has("CONSUMABLE")) {
        const spentFlag = SPENT_CONSUMABLE_FLAG_BY_EQ_ID[canon];
        if (
          (spentFlag && eu.flags.includes(spentFlag)) ||
          eu.flags.includes(`${canon}_spent`)
        ) {
          return;
        }
      }
      // Precision Guard #4: Exclude DEPLOYABLE items already deployed on board or > 1.0" away
      if (
        kws.has("DEPLOYABLE") ||
        isDeployableEquipmentUnavailableToChew(state, eu, canon)
      ) {
        if (isDeployableEquipmentUnavailableToChew(state, eu, canon)) {
          return;
        }
      }

      seen.add(canon);
      eligibleEquipment.push({ id: canon, name: catEq.name || rawName || canon });
    };

    for (const eq of enemy.loadout?.equipment ?? []) {
      inspectEq(eq.id, eq.name);
    }
    for (const eq of enemy.equipment ?? []) {
      inspectEq(eq);
    }

    if (eligibleEquipment.length > 0) {
      out.push({
        unitId: enemy.id,
        code: enemy.code,
        name: enemy.name,
        eligibleEquipment,
      });
    }
  }

  return out;
}

/* ============================================================================
 * `Goetic Portal` (`up_goeticportal`, Cost 2, Mercenaries p. 13)
 * ========================================================================== */

export const GOETIC_PORTAL_RANGE_INCHES = 6.0;

export interface GoeticPortalWarlockValidation {
  valid: boolean;
  reason: string | null;
  destPos: { x: number; y: number; z: number };
  centerDistanceInches: number;
}

export function validateGoeticPortalWarlockDestination(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  warlockId: string;
  candidatePos: Point2D;
  explicitZ?: number | null;
}): GoeticPortalWarlockValidation {
  const { state, ruleset, warlockId, candidatePos } = input;
  const profile = findProfileById(state, warlockId);
  const u = state.units[warlockId];
  if (!profile || !u || !isUnitAliveOnBoard(u, ruleset.statusFlags)) {
    return {
      valid: false,
      reason: "Goetic Warlock not found on board.",
      destPos: { x: candidatePos.x, y: candidatePos.y, z: 0 },
      centerDistanceInches: 0,
    };
  }
  const destX = roundCoord(candidatePos.x);
  const destY = roundCoord(candidatePos.y);
  const destZ = resolveStandableLandingZ(
    state,
    ruleset,
    profile,
    { x: destX, y: destY },
    u.rot,
    input.explicitZ
  );
  const destPos = { x: destX, y: destY, z: destZ };
  const centerDist = roundCoord(
    Math.hypot(destX - u.x, destY - u.y, destZ - u.z)
  );
  if (centerDist > GOETIC_PORTAL_RANGE_INCHES + 1e-4) {
    return {
      valid: false,
      reason: `Exceeds 6.0" center-to-center range (${centerDist.toFixed(2)}").`,
      destPos,
      centerDistanceInches: centerDist,
    };
  }

  const check = checkUnitPlacementLegality({
    state,
    ruleset,
    unitId: warlockId,
    profile,
    uState: u,
    destPos,
  });
  return {
    valid: check.ok,
    reason: check.reason,
    destPos,
    centerDistanceInches: centerDist,
  };
}

export interface GoeticPortalAbductCandidate {
  unitId: string;
  code: string;
  name: string;
  baseMm: number;
  gapInches: number;
}

/**
 * Lists live enemy models on a `<= 32mm` base currently within `1.0"` base-edge
 * of the Goetic Warlock's original position (eligible for optional abduction).
 */
export function listGoeticPortalAbductableEnemies(
  state: MatchState,
  ruleset: RulesetConstants,
  warlockId: string
): GoeticPortalAbductCandidate[] {
  const warlock = findProfileById(state, warlockId);
  const wu = state.units[warlockId];
  if (!warlock || !wu || !isUnitAliveOnBoard(wu, ruleset.statusFlags)) return [];
  const oppSide: Side = warlock.side === "south" ? "north" : "south";
  const out: GoeticPortalAbductCandidate[] = [];

  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || !isUnitAliveOnBoard(eu, ruleset.statusFlags)) continue;
    const mm = baseMaxMm(ep.base);
    if (mm > 32 + 1e-4) continue;
    const gap = roundCoord(measureBaseEdgeDistanceInches(warlock, wu, ep, eu));
    if (gap <= 1.0 + 1e-4) {
      out.push({
        unitId: ep.id,
        code: ep.code,
        name: ep.name,
        baseMm: mm,
        gapInches: gap,
      });
    }
  }
  out.sort((a, b) => a.gapInches - b.gapInches || a.unitId.localeCompare(b.unitId));
  return out;
}

export interface GoeticPortalAbductValidation {
  valid: boolean;
  reason: string | null;
  placementPos: { x: number; y: number; z: number };
  finalLandingPos: { x: number; y: number; z: number };
  dropInches: number;
  triggersFallInjury: boolean;
}

/**
 * Validates optional `<= 32mm` enemy abduction placement within `1.0"` base-edge of the
 * Warlock's NEW position. Explicitly permits placing the enemy over a ledge/drop so it
 * falls vertically to the lower floor and resolves Falling Injury (`>= 3.0"` drop)!
 */
export function validateGoeticPortalAbducteeDestination(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  warlockId: string;
  warlockNewPos: { x: number; y: number; z: number };
  abductUnitId: string;
  candidatePos: Point2D;
}): GoeticPortalAbductValidation {
  const { state, ruleset, warlockId, warlockNewPos, abductUnitId, candidatePos } =
    input;
  const warlock = findProfileById(state, warlockId);
  const wu = state.units[warlockId];
  const abduct = findProfileById(state, abductUnitId);
  const au = state.units[abductUnitId];

  const failOut = (reason: string): GoeticPortalAbductValidation => ({
    valid: false,
    reason,
    placementPos: { x: candidatePos.x, y: candidatePos.y, z: warlockNewPos.z },
    finalLandingPos: { x: candidatePos.x, y: candidatePos.y, z: warlockNewPos.z },
    dropInches: 0,
    triggersFallInjury: false,
  });

  if (!warlock || !wu || !abduct || !au) {
    return failOut("Warlock or abducted enemy missing.");
  }
  if (baseMaxMm(abduct.base) > 32 + 1e-4) {
    return failOut("Goetic Portal can only abduct enemy models on ≤32mm bases.");
  }

  const px = roundCoord(candidatePos.x);
  const py = roundCoord(candidatePos.y);
  const rot = normalizeDegrees(au.rot);

  // Measure horizontal gap to Warlock's NEW pose (cannot overlap Warlock, must be <= 1.0" edge-to-edge)
  const warlockFootprint = {
    center: { x: warlockNewPos.x, y: warlockNewPos.y },
    rot: wu.rot,
    base: warlock.base,
  };
  const abductFootprint = {
    center: { x: px, y: py },
    rot,
    base: abduct.base,
  };
  if (areBasesOverlapping2D(warlockFootprint, abductFootprint)) {
    return failOut("Abducted enemy cannot overlap the Goetic Warlock's new base.");
  }
  const gap2D = measureBaseEdgeGap2D(warlockFootprint, abductFootprint).gap2D;
  if (gap2D > 1.0 + 1e-4) {
    return failOut(`Must place abducted enemy within 1.0" of Warlock (${gap2D.toFixed(2)}").`);
  }

  // Determine placement elevation: if supported at Warlock's Z, stays at Warlock's Z;
  // if placed off an elevated ledge (>35% overhang at warlockNewPos.z), drops vertically!
  const maxOverhang = ruleset.movement.maxLedgeOverhangRatio ?? 0.35;
  let placementZ = warlockNewPos.z;
  let finalZ = warlockNewPos.z;
  let dropInches = 0;

  const floorsHere = getStackedWalkableFloorsAtPoint(
    { x: px, y: py },
    abduct.silhouetteHeight,
    state.terrain,
    ruleset.movement
  );
  const lowestOrBelowFloor = floorsHere
    .filter((fz) => fz <= warlockNewPos.z + 0.05)
    .sort((a, b) => b - a);
  const topFloorAtOrBelow = lowestOrBelowFloor[0] ?? 0;

  if (warlockNewPos.z > 0.05) {
    const supAtWarlockZ = computeBaseSupportAtElevation(
      { x: px, y: py },
      rot,
      abduct.base,
      warlockNewPos.z,
      state.terrain,
      ruleset.movement
    );
    if (supAtWarlockZ.overhangRatio > maxOverhang + 1e-3) {
      // Placed over a ledge/drop! Drops to the floor below.
      finalZ = roundCoord(
        topFloorAtOrBelow < warlockNewPos.z - 0.05 ? topFloorAtOrBelow : 0
      );
      dropInches = roundCoord(Math.max(0, warlockNewPos.z - finalZ));
    } else {
      finalZ = roundCoord(warlockNewPos.z);
    }
  } else {
    finalZ = roundCoord(topFloorAtOrBelow);
    placementZ = finalZ;
    if (warlockNewPos.z - finalZ > 0.05) {
      dropInches = roundCoord(warlockNewPos.z - finalZ);
    }
  }

  // Check legality at the drop/landing elevation (ignoring Warlock's OLD position; checking Warlock's NEW position already done above)
  const check = checkUnitPlacementLegality({
    state,
    ruleset,
    unitId: abductUnitId,
    profile: abduct,
    uState: au,
    destPos: { x: px, y: py, z: finalZ },
    ignoreUnitIds: new Set([warlockId]),
    allowUnsupportedLedgeDrop: dropInches > 0.05,
  });
  if (!check.ok) {
    return failOut(check.reason ?? "Illegal abducted enemy landing spot.");
  }

  let finalLandingPos = { x: px, y: py, z: finalZ };
  if (dropInches > 0.05) {
    // Sanitize final drop landing against sunken trench rims / lower blockers
    const blockers: UnitFootprint3D[] = [];
    for (const s of ["south", "north"] as const) {
      for (const op of state.rosters[s].profiles) {
        if (op.id === abductUnitId) continue;
        const ou = state.units[op.id];
        if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
        const pose =
          op.id === warlockId
            ? warlockNewPos
            : { x: ou.x, y: ou.y, z: ou.z };
        blockers.push({
          id: op.id,
          side: op.side,
          center: { x: pose.x, y: pose.y },
          rot: ou.rot,
          base: op.base,
          z: pose.z,
          effHeight: getEffectiveSilhouetteHeight(op, ou, ruleset.statusFlags),
        });
      }
    }
    const safe = resolveSafeLedgeOrDisplacementLanding({
      preferredPos: { x: px, y: py },
      preferredZ: finalZ,
      rot,
      base: abduct.base,
      effHeight: getEffectiveSilhouetteHeight(abduct, au, ruleset.statusFlags),
      terrain: state.terrain,
      movementRules: ruleset.movement,
      blockers,
      board: state.board,
      upperZ: warlockNewPos.z,
      requireBelowUpperZ: true,
      fallbackPos: { x: px, y: py, z: finalZ },
    });
    finalLandingPos = {
      x: roundCoord(safe.x),
      y: roundCoord(safe.y),
      z: roundCoord(safe.z),
    };
    dropInches = roundCoord(Math.max(0, warlockNewPos.z - finalLandingPos.z));
  }

  // Verify 3D distance at initial placement <= 1.0"
  const gap3D = measureBaseEdgeGap3D(gap2D, warlockNewPos.z, placementZ);
  if (gap3D > 1.0 + 1e-4) {
    return failOut(`Must place abducted enemy within 1.0" of Warlock.`);
  }

  return {
    valid: true,
    reason: null,
    placementPos: { x: px, y: py, z: placementZ },
    finalLandingPos,
    dropInches,
    triggersFallInjury: dropInches >= (ruleset.movement.fallMinDropInches ?? 3.0) - 1e-4,
  };
}

/**
 * Finds a legal automatic `1.0"` placement around `warlockNewPos` for an abducted enemy
 * (preferring ledge-drop spots if a `>= 3.0"` drop exists for tactical Bot play, otherwise clean ground).
 */
export function findBestGoeticPortalAbductPlacement(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  warlockId: string;
  warlockNewPos: { x: number; y: number; z: number };
  abductUnitId: string;
  preferLedgeDrop?: boolean;
}): GoeticPortalAbductValidation | null {
  const { state, ruleset, warlockId, warlockNewPos, abductUnitId } = input;
  const warlock = findProfileById(state, warlockId);
  const abduct = findProfileById(state, abductUnitId);
  if (!warlock || !abduct) return null;

  const wR = Math.max(
    getBaseRadiiInches(warlock.base).rx,
    getBaseRadiiInches(warlock.base).ry
  );
  const aR = Math.max(
    getBaseRadiiInches(abduct.base).rx,
    getBaseRadiiInches(abduct.base).ry
  );
  const minDist = wR + aR + 0.06;
  const maxDist = wR + aR + 0.94;
  const radii = [minDist, (minDist + maxDist) * 0.5, maxDist];

  let best: GoeticPortalAbductValidation | null = null;
  let bestScore = -Infinity;
  for (let deg = 0; deg < 360; deg += 22.5) {
    const rad = (deg * Math.PI) / 180;
    for (const r of radii) {
      const cand = {
        x: roundCoord(warlockNewPos.x + Math.cos(rad) * r),
        y: roundCoord(warlockNewPos.y + Math.sin(rad) * r),
      };
      const ev = validateGoeticPortalAbducteeDestination({
        state,
        ruleset,
        warlockId,
        warlockNewPos,
        abductUnitId,
        candidatePos: cand,
      });
      if (!ev.valid) continue;
      const score =
        (input.preferLedgeDrop && ev.triggersFallInjury ? 100 + ev.dropInches * 10 : 0) -
        r;
      if (score > bestScore) {
        bestScore = score;
        best = ev;
      }
    }
  }
  return best;
}

/**
 * Builds the rules-agnostic `RedeployOverlaySpec` for `<canvas>` staging of `Goetic Portal`
 * (Stage 1: `6.0"` center-to-center Warlock landing; Stage 2: `1.0"` abducted enemy landing w/ ledge-fall cue).
 */
export function buildGoeticPortalOverlaySpec(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  warlockId: string;
  stage: "warlock" | "abduct";
  warlockNewPos?: { x: number; y: number; z: number } | null;
  abductUnitId?: string | null;
  cursorWorld: Point2D | null;
}): RedeployOverlaySpec | null {
  const { state, ruleset, warlockId, stage, cursorWorld } = input;
  const warlock = findProfileById(state, warlockId);
  const wu = state.units[warlockId];
  if (!warlock || !wu) return null;

  if (stage === "abduct" && input.warlockNewPos && input.abductUnitId) {
    const abduct = findProfileById(state, input.abductUnitId);
    const au = state.units[input.abductUnitId];
    if (!abduct || !au) return null;
    const wR = Math.max(
      getBaseRadiiInches(warlock.base).rx,
      getBaseRadiiInches(warlock.base).ry
    );
    const aR = Math.max(
      getBaseRadiiInches(abduct.base).rx,
      getBaseRadiiInches(abduct.base).ry
    );
    let ghost: RedeployOverlaySpec["ghost"] = null;
    if (cursorWorld) {
      const check = validateGoeticPortalAbducteeDestination({
        state,
        ruleset,
        warlockId,
        warlockNewPos: input.warlockNewPos,
        abductUnitId: input.abductUnitId,
        candidatePos: cursorWorld,
      });
      const fallTag = check.triggersFallInjury
        ? ` • ⚠ FALL ${check.dropInches.toFixed(1)}"!`
        : check.dropInches > 0.05
        ? ` • ↓ Drop ${check.dropInches.toFixed(1)}"`
        : "";
      ghost = {
        center: { x: check.finalLandingPos.x, y: check.finalLandingPos.y },
        z: check.finalLandingPos.z,
        rot: au.rot,
        base: abduct.base,
        side: abduct.side,
        code: abduct.code,
        valid: check.valid,
        badgeText: check.valid
          ? `✓ Drop [${abduct.code}]${fallTag}`
          : `⛔ ${check.reason ?? "Illegal placement"}`,
      };
    }
    return {
      unitId: input.abductUnitId,
      originCenter: { x: input.warlockNewPos.x, y: input.warlockNewPos.y },
      originZ: input.warlockNewPos.z,
      rangeRadiusFromOriginCenterInches: roundCoord(wR + 1.0 + aR),
      rangeLabel: `🌀 Place Abducted [${abduct.code}] ≤1.0"`,
      highlightTerrainIds: [],
      highlightUnitIds: [input.abductUnitId],
      ghost,
    };
  }

  let ghost: RedeployOverlaySpec["ghost"] = null;
  if (cursorWorld) {
    const check = validateGoeticPortalWarlockDestination({
      state,
      ruleset,
      warlockId,
      candidatePos: cursorWorld,
    });
    ghost = {
      center: { x: check.destPos.x, y: check.destPos.y },
      z: check.destPos.z,
      rot: wu.rot,
      base: warlock.base,
      side: warlock.side,
      code: warlock.code,
      valid: check.valid,
      badgeText: check.valid
        ? `✓ Portal ${check.centerDistanceInches.toFixed(1)}"${
            check.destPos.z !== 0
              ? ` (Z ${check.destPos.z > 0 ? "+" : ""}${check.destPos.z.toFixed(1)}")`
              : ""
          }`
        : `⛔ ${check.reason ?? "Illegal destination"}`,
    };
  }

  const abductables = listGoeticPortalAbductableEnemies(state, ruleset, warlockId);
  return {
    unitId: warlockId,
    originCenter: { x: wu.x, y: wu.y },
    originZ: wu.z,
    rangeRadiusFromOriginCenterInches: GOETIC_PORTAL_RANGE_INCHES,
    rangeLabel: '🌀 6.0" Goetic Portal',
    highlightTerrainIds: [],
    highlightUnitIds: abductables.map((a) => a.unitId),
    ghost,
  };
}
