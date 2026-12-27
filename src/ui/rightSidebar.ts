import {
  formatSignedInches,
  formatTerrainTagLabel,
  isInternalProceduralTerrainTag,
} from "../engine/canvas";
import {
  clampArmourMod,
  clampInt,
  describeDicePool,
  formatSignedInt,
  getArmourPillValues,
  MAX_DICE_MOD,
  MAX_FLAT_MOD,
  MIN_DICE_MOD,
  MIN_FLAT_MOD,
  rollDicePool,
} from "../engine/dice";
import {
  formatAuraRadiiInput,
  formatBaseLabel,
  getCompoundGroupPieces,
  getEffectiveSilhouetteHeight,
  getTopmostTerrainAtPoint,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  parseAuraRadiiInput,
  polygonCentroid,
} from "../engine/geometry";
import {
  MAX_COMBAT_LOG_ENTRIES,
  MAX_ROLL_LOG_ENTRIES,
  type EngineStore,
} from "../engine/state";
import type {
  BaseShape,
  CombatLogEntry,
  DiceRollMode,
  MatchState,
  RolledDie,
  RollLogEntry,
  RulesetCatalog,
  ScenarioMarkerKind,
  Side,
  UnitCombatStats,
  UnitLoadoutEntryRef,
  UnitProfile,
  UnitState,
} from "../engine/types";
import {
  classifyUnitUnscriptedNotices,
  type UnscriptedNotice,
} from "../importers/trenchCompanion";
import {
  computeGreatWarUnitBounty,
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  evaluateMove,
  isAmmunitionModifierKeyword,
  listSubfactionGrantedUnitAbilities,
  resolveBaseArchetypeModelId,
  resolveCatalogModel,
  resolveEffectiveEquipmentProfile,
  resolveEffectiveUnitKeywords,
  resolveEquipmentActionGrant,
  resolveEquipmentDetails,
  resolveKeywordRefFromLabel,
  resolveMergedFactionArmouryEntries,
  resolveRuleEntryDetails,
  resolveUnitEffectiveFactionId,
  resolveUnitToughStatus,
  shouldHideUndeadFortitude,
  stripTrailingArtistInitialToken,
  unitHasActiveSacrificialLamb,
  unitHasAnyGoeticPower,
} from "../rulesets/v1_0";
import {
  createDefaultLoadoutEditorUIState,
  mountUnitLoadoutEditor,
  type LoadoutEditorUIState,
} from "./loadoutEditor";

export type ToastTone = "info" | "success" | "warn" | "error";
export type RightSidebarTab = "inspector" | "match" | "dice_log";

export const TOAST_RESOLUTION_DURATION_MS = 10_000;
export const TOAST_UI_TOGGLE_DURATION_MS = 3400;
export const TOAST_HOVER_RESUME_MIN_MS = 2500;

/**
 * Classifies whether a toast message represents a combat, roll, stunt, dash,
 * morale, special-action, or post-roll branch choice outcome that deserves
 * the full `10_000ms` (`10s`) reading window.
 */
export function isResolutionOutcomeToastMessage(message?: string): boolean {
  if (!message) return false;
  return (
    /[🎲⚔★💨⚡🤖↩🩸☣✦🛡🔥]/u.test(message) ||
    /\b(?:D6|D3|Hit|Miss|Crit|Critical|Fumble|Down|Out of Action|OoA|Injury|Dash|Morale|Shaken|Climb|Jump|Fall|Retreat|Scatter|ACTION|Blessed Millstone|Knightly Code|Parasite Host|Viscera Cannon|Self Sacrifice|Ammunition Sacrament|Gift of the Sacrament|School of Medicine|Treat|Ilm al-M|Arise|Stand Up|Stood up|Removed|Blood|Infection|Blessing|Sin|Dropped|Kept|Applied|Chthonic Vessel|Purifying Rite|Blood Frenzy|Holy Diesel|Free Strike)\b/i.test(
      message
    ) ||
    /→/.test(message)
  );
}

/**
 * Toast dwell durations:
 * - Normal failed roll (`"warn"`, orange), Risky failed roll / error (`"error"`, crimson),
 *   and all combat/roll/stunt/dash/morale/special-action/post-roll-choice outcomes: `10_000ms` (`10s`).
 * - Brief non-roll UI toggle confirmations (`"info"` / `"success"`): `3400ms`.
 */
export function getToastDurationMs(
  tone: ToastTone,
  message?: string,
  opts?: { isResolution?: boolean }
): number {
  if (opts?.isResolution) return TOAST_RESOLUTION_DURATION_MS;
  if (tone === "warn" || tone === "error") return TOAST_RESOLUTION_DURATION_MS;
  if (isResolutionOutcomeToastMessage(message)) {
    return TOAST_RESOLUTION_DURATION_MS;
  }
  return TOAST_UI_TOGGLE_DURATION_MS;
}

export interface ManagedToastHandle {
  element: HTMLDivElement;
  durationMs: number;
  isPaused: () => boolean;
  isDismissed: () => boolean;
  dismiss: () => void;
}

/**
 * Mounts a hover-pausable, click-to-dismiss toast notification inside `container`.
 * - `mouseenter` pauses the dismiss countdown and preserves remaining dwell time.
 * - `mouseleave` resumes with `Math.max(2500, remainingMs)` grace window.
 * - `click` dismisses immediately without leaking pointer events to the canvas.
 */
export function mountHoverSafeToast(input: {
  container: HTMLElement;
  message: string;
  tone?: ToastTone;
  durationMs?: number;
  isResolution?: boolean;
  fadeMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): ManagedToastHandle {
  const tone: ToastTone = input.tone ?? "info";
  const durationMs =
    input.durationMs ??
    getToastDurationMs(tone, input.message, {
      isResolution: input.isResolution,
    });
  const fadeMs = input.fadeMs ?? 240;
  const now = input.now ?? (() => Date.now());
  const setTimer =
    input.setTimer ??
    ((fn: () => void, ms: number) =>
      typeof window !== "undefined"
        ? window.setTimeout(fn, ms)
        : setTimeout(fn, ms));
  const clearTimer =
    input.clearTimer ??
    ((handle: unknown) => {
      if (handle === null || handle === undefined) return;
      if (typeof window !== "undefined") {
        window.clearTimeout(handle as number);
      } else {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      }
    });

  const item = document.createElement("div");
  item.className = `toast-item toast toast-${tone}`;
  item.setAttribute("role", "status");
  item.setAttribute("data-toast-duration-ms", String(durationMs));
  item.setAttribute("title", "Hover to pause • Click to dismiss");
  item.textContent = input.message;
  input.container.appendChild(item);

  let remainingMs = durationMs;
  let startedAt = now();
  let paused = false;
  let dismissed = false;
  let dismissTimer: unknown = null;
  let removeTimer: unknown = null;

  const clearTimers = (): void => {
    if (dismissTimer !== null) {
      clearTimer(dismissTimer);
      dismissTimer = null;
    }
    if (removeTimer !== null) {
      clearTimer(removeTimer);
      removeTimer = null;
    }
  };

  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    paused = false;
    clearTimers();
    item.classList.remove("is-paused");
    item.classList.add("toast-fade");
    if (fadeMs <= 0) {
      item.remove();
    } else {
      removeTimer = setTimer(() => {
        removeTimer = null;
        item.remove();
      }, fadeMs);
    }
  };

  const schedule = (ms: number): void => {
    if (dismissed) return;
    if (dismissTimer !== null) {
      clearTimer(dismissTimer);
      dismissTimer = null;
    }
    startedAt = now();
    dismissTimer = setTimer(() => {
      dismissTimer = null;
      dismiss();
    }, ms);
  };

  item.addEventListener("mouseenter", () => {
    if (dismissed || paused) return;
    paused = true;
    if (dismissTimer !== null) {
      clearTimer(dismissTimer);
      dismissTimer = null;
    }
    const elapsed = Math.max(0, now() - startedAt);
    remainingMs = Math.max(0, remainingMs - elapsed);
    item.classList.add("is-paused");
  });

  item.addEventListener("mouseleave", () => {
    if (dismissed || !paused) return;
    paused = false;
    item.classList.remove("is-paused");
    const resumeMs = Math.max(TOAST_HOVER_RESUME_MIN_MS, remainingMs);
    remainingMs = resumeMs;
    schedule(resumeMs);
  });

  item.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
  });

  item.addEventListener("click", (e) => {
    e.stopPropagation();
    dismiss();
  });

  schedule(durationMs);

  return {
    element: item,
    durationMs,
    isPaused: () => paused,
    isDismissed: () => dismissed,
    dismiss,
  };
}

function inferSignedDiceModFromRoll(
  allDice?: readonly RolledDie[],
  poolDesc?: string,
  explicitMod?: number
): number {
  if (typeof explicitMod === "number" && Number.isFinite(explicitMod)) {
    return Math.round(explicitMod);
  }
  if (poolDesc) {
    const signedMatch = poolDesc.match(/([+-]\d+)\s*D(?:ICE)?\b/i);
    if (signedMatch) {
      return Number.parseInt(signedMatch[1], 10);
    }
    if (/\b0\s*D(?:ICE)?\b/i.test(poolDesc)) {
      return 0;
    }
  }
  if (allDice && allDice.length > 0) {
    const kept = allDice.filter((d) => d.kept).map((d) => d.value);
    const dropped = allDice.filter((d) => !d.kept).map((d) => d.value);
    if (dropped.length === 0) return 0;
    if (poolDesc && /lowest/i.test(poolDesc)) return -dropped.length;
    if (poolDesc && /highest/i.test(poolDesc)) return dropped.length;
    const minKept = kept.length > 0 ? Math.min(...kept) : 0;
    const maxDrop = Math.max(...dropped);
    return minKept >= maxDrop ? dropped.length : -dropped.length;
  }
  return 0;
}

function formatDiceModTag(mod: number): string {
  return mod > 0 ? `+${mod}D` : `${mod}D`;
}

/**
 * Formats a compact single-line action roll breakdown:
 * e.g. `Hit 9 [5,4,2] (+1D)`, `Miss 5 [3,2] (0D)`, `Crit 12 [6,6,3] (+1D)`.
 */
export function formatCompactActionRollSummary(input: {
  outcome?: string | null;
  total?: number;
  allDice?: readonly RolledDie[];
  diceMod?: number;
  poolDesc?: string;
}): string {
  const { outcome, allDice, poolDesc } = input;
  if (!allDice || allDice.length === 0) {
    if (outcome === "AUTO_SUCCESS") return "Auto-Hit";
    if (outcome === "NO_ROLL") return "Auto (No Roll)";
    return "";
  }
  const keptSum = allDice
    .filter((d) => d.kept)
    .reduce((sum, d) => sum + d.value, 0);
  const total = typeof input.total === "number" ? input.total : keptSum;
  const faces = allDice.map((d) => d.value).join(",");
  const mod = inferSignedDiceModFromRoll(allDice, poolDesc, input.diceMod);
  const word =
    outcome === "CRITICAL"
      ? "Crit"
      : outcome === "FAIL"
      ? "Miss"
      : outcome === "FUMBLE"
      ? "Fumble"
      : "Hit";
  return `${word} ${total} [${faces}] (${formatDiceModTag(mod)})`;
}

/**
 * Formats a compact single-line per-target Injury roll breakdown:
 * e.g. `Inj 5 [4,3,1] (-1D, -2 Arm)`, `Inj 8 [5,3] (0D)`.
 */
export function formatCompactInjuryRollSummary(input: {
  total?: number;
  allDice?: readonly RolledDie[];
  diceMod?: number;
  poolDesc?: string;
  flatMod?: number;
  armourMod?: number;
}): string {
  const { allDice, poolDesc } = input;
  if (!allDice || allDice.length === 0) return "";
  const keptSum = allDice
    .filter((d) => d.kept)
    .reduce((sum, d) => sum + d.value, 0);
  const total = typeof input.total === "number" ? input.total : keptSum;
  const faces = allDice.map((d) => d.value).join(",");
  const mod = inferSignedDiceModFromRoll(allDice, poolDesc, input.diceMod);
  const parts: string[] = [formatDiceModTag(mod)];
  if (typeof input.armourMod === "number" && input.armourMod !== 0) {
    parts.push(`${formatSignedInt(input.armourMod)} Arm`);
  } else if (typeof input.flatMod === "number" && input.flatMod !== 0) {
    parts.push(
      input.flatMod < 0
        ? `${input.flatMod} Arm`
        : `+${input.flatMod} Flat`
    );
  }
  return `Inj ${total} [${faces}] (${parts.join(", ")})`;
}

export interface RightSidebarCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onOpenPasteModal: () => void;
  onLayoutResize?: () => void;
}

const STANDARD_TERRAIN_TAGS = [
  "cover",
  "difficult",
  "dangerous",
  "dangerous_fire",
  "dangerous_gas",
  "dangerous_shrapnel",
  "mined",
  "trench",
  "trench_wall",
  "ladder",
  "raised_ground",
  "wall",
  "bridge",
  "slope",
  "impassable",
  "blocking",
  "smoke",
  "climbable",
  "elevated",
] as const;

const QUICK_Z_PILLS = [-1, 0, 3, 4] as const;
const QUICK_DICE_MOD_PILLS = [-2, -1, 0, 1, 2] as const;

const STATUS_FLAG_ICONS: Readonly<Record<string, string>> = {
  down: "↓",
  activated: "✓",
  tough_spent: "🛡",
  shaken: "⚠",
  dug_in: "⛏",
  martyrdom_pills: "💊",
  shell_shocked: "💥",
  deferred: "⏳",
  ooa: "💀",
  hidden_stealth: "👁",
  faded_stealth: "🌫",
  satchel_charge_spent: "💣",
  rpg_spent: "🚀",
  memento_mori_spent: "🛡",
  millstone_freed: "🪨",
  sacrificial_lamb_spent: "🐑",
  warded_by_blood: "🐑",
};

const EXTRA_DISPLAY_STATUS_LABELS: Readonly<Record<string, string>> = {
  hidden_stealth: "Hidden",
  faded_stealth: "Faded",
  satchel_charge_spent: "Satchel Spent",
  rpg_spent: "RPG Spent",
  memento_mori_spent: "Memento Mori Spent",
  millstone_freed: 'Millstone Freed (+1" Move)',
  sacrificial_lamb_spent: "Sacrificial Lamb Spent",
};

const INLINE_MARKER_SHORT_LABELS: Readonly<Record<string, string>> = {
  blood: "Blood",
  blessing: "Bless",
  sin: "Sin",
  infection: "Infection",
};

const TAXONOMY_UNIT_KEYWORDS: ReadonlySet<string> = new Set([
  "HERETIC",
  "SULTANATE",
  "NEW ANTIOCH",
  "PILGRIM",
  "THE COURT",
  "BLACK GRAIL",
  "MERCENARY",
  "ELITE",
  "LEADER",
  "UNPROMOTABLE",
  "LIMITED POTENTIAL",
  "✦ GOETIC",
]);

const UNSCRIPTED_UNIT_EFFECT_KEYWORDS: Readonly<Record<string, string>> = {
  SKIRMISHER:
    "SKIRMISHER (⚠ v0.1): Reactive skirmish reposition on enemy Charge is tracked manually in v0.1.",
  FIRETEAM:
    "FIRETEAM (⚠ v0.1): Concentrated Attack (3-Blood Bloodbath) is live; simultaneous dual-activation lands in v0.2.",
  MINED:
    "MINED (⚠ v0.1): Minefield trigger effects are tracked manually in v0.1.",
  DEPLOYABLE:
    "DEPLOYABLE (⚠ v0.1): Deployable battlefield emplacement rules are tracked manually in v0.1.",
};

const KEYWORD_GLOSSARY_TOOLTIPS: Readonly<Record<string, string>> = {
  TOUGH:
    "TOUGH: First Out of Action Injury result each game becomes Down instead (then TOUGH is spent).",
  STRONG:
    "STRONG: Ignores HEAVY penalties on weapons (implies NEGATE HEAVY) and may wield 1 HEAVY weapon in 1 hand.",
  "NEGATE HEAVY":
    "NEGATE HEAVY: Ignores HEAVY movement/shooting restrictions and Charge roll penalties.",
  DEMONIC:
    "DEMONIC: Immune to FIRE (implies NEGATE FIRE); Court DEMONIC models generate and spend SIN MARKERS.",
  FEAR: "FEAR: Opposing melee attacks suffer -1 DICE unless attacker has NEGATE FEAR (also grants NEGATE FEAR).",
  "NEGATE FEAR": "NEGATE FEAR: Immune to FEAR penalties in melee.",
  "NEGATE FIRE": "NEGATE FIRE: Ignores extra BLOOD MARKERS placed by FIRE attacks and hazards.",
  "NEGATE GAS": "NEGATE GAS: Ignores extra BLOOD MARKERS placed by GAS attacks and hazards.",
  "NEGATE SHRAPNEL":
    "NEGATE SHRAPNEL: Ignores extra BLOOD MARKERS placed by SHRAPNEL attacks and hazards.",
  "NEGATE DIFFICULT TERRAIN":
    "NEGATE DIFFICULT TERRAIN: Moves through Difficult Terrain without halving movement.",
  "NEGATE DANGEROUS TERRAIN":
    "NEGATE DANGEROUS TERRAIN: Ignores Dangerous Terrain hazard rolls.",
  "NEGATE CUMBERSOME":
    "NEGATE CUMBERSOME: Ignores CUMBERSOME two-hand/shield restrictions.",
  "NEGATE MINED": "NEGATE MINED: Safely traverses MINED terrain.",
  FLYING:
    "FLYING: Measures movement diagonally through the air and ignores ground obstacles and falling.",
  INFILTRATOR:
    'INFILTRATOR: May deploy anywhere on the battlefield outside 8" of enemy models.',
  "IGNORE OFF-HAND WEAPON":
    "IGNORE OFF-HAND WEAPON: Suffers no -1 DICE penalty when attacking with an Off-Hand melee weapon.",
  "IGNORE DEFENDED OBSTACLE":
    "IGNORE DEFENDED OBSTACLE: Suffers no -1 DICE melee penalty when charging across a Defended Obstacle.",
  "IGNORE COVER": "IGNORE COVER: Target does not receive -1 DICE from Cover.",
  "IGNORE LONG RANGE":
    "IGNORE LONG RANGE: Suffers no -1 DICE penalty at over half weapon range.",
  GOLEM:
    "GOLEM: Out of Action becomes Down unless caused by a Bloodbath; cannot remove Blood Markers or gain TOUGH.",
  ARTIFICIAL:
    "ARTIFICIAL: Artificial Takwin/construct model (eligible for 'Ilm al-Mīzān; cannot use Elixir of Al-Khidr).",
  CRITICAL: "CRITICAL: Critical Hit (12+) adds +2 INJURY DICE instead of +1.",
  DEADLY: "DEADLY: Rolls 3D6 on the Injury Table instead of 2D6.",
  CUMBERSOME: "CUMBERSOME: Requires both hands even if the bearer has STRONG.",
  HEAVY:
    "HEAVY: Cannot Move/Dash and Shoot in the same Activation (unless STRONG); limits Charge bonus to D3\".",
  ASSAULT:
    "ASSAULT: May Shoot and still Charge or Fight in the same Activation.",
  PISTOL:
    "PISTOL: May be fired as a Ranged Attack in Melee (within 1\") and counts as 1-Handed.",
  SHOTGUN:
    "SHOTGUN: Long Range imposes -1 INJURY DICE instead of -1 DICE to Hit.",
  SCATTER:
    'SCATTER: On a missed roll (not Fumble), scatters (7 - roll)" in a legal LoS direction chosen by the opponent.',
  FUMBLE:
    "FUMBLE: On a roll of 2 or less, the attack misfires and hits the attacker instead.",
  IMPERVIOUS:
    "IMPERVIOUS: Armour modifier cannot be bypassed by IGNORE ARMOUR.",
  "ARMOUR PIERCING":
    "ARMOUR PIERCING: Reduces target's effective negative Armour modifier by +1 (cannot go above 0).",
  "IGNORE ARMOUR":
    "IGNORE ARMOUR: Ignores target's non-IMPERVIOUS armour modifiers.",
  SHRAPNEL:
    "SHRAPNEL: Places +1 extra BLOOD MARKER after the Injury Roll (even on No Effect) unless target has NEGATE SHRAPNEL.",
  GAS: "GAS: Places +1 extra BLOOD MARKER after the Injury Roll (even on No Effect) unless target has NEGATE GAS.",
  FIRE: "FIRE: Places +1 extra BLOOD MARKER after the Injury Roll (even on No Effect) unless target has NEGATE FIRE.",
  RISKY:
    "RISKY: Failing this Success Roll immediately ends the model's Activation.",
  RELOAD:
    "RELOAD: Immediately ends the model's Activation after resolving this attack.",
  CONSUMABLE: "CONSUMABLE: Single-use Battlekit item.",
  LEADER: "LEADER: Friendly models may use this model's Leader aura/command rules.",
  ELITE: "ELITE: Elite Warband member (counts for Elite limits, Trauma, and ELITE-targeted rules).",
  UNPROMOTABLE: "UNPROMOTABLE: Cannot be promoted to ELITE in a campaign.",
  "LIMITED POTENTIAL":
    "LIMITED POTENTIAL: Campaign advancement restrictions apply.",
  MERCENARY:
    "MERCENARY: Hired mercenary; does not inherit Warband-wide special rules unless noted.",
  BLOCK: "BLOCK: Opposing melee attacks against this model suffer -1 DICE.",
  COVER: "COVER: Ranged attacks targeting this model suffer -1 DICE.",
  "SHIELD COMBO":
    "SHIELD COMBO: May be wielded alongside a Shield even if 2-Handed.",
  FLAMETHROWER:
    "FLAMETHROWER: Auto-hits without a Success Roll (FIRE, IGNORE ARMOUR).",
  "INFECTION MARKERS":
    "INFECTION MARKERS: Places growing INFECTION MARKERS instead of standard BLOOD MARKERS.",
};

function resolveKeywordGlossaryTooltip(raw: string): string {
  const cleaned = stripTrailingArtistInitialToken(raw).trim();
  const up = cleaned.toUpperCase();
  if (UNSCRIPTED_UNIT_EFFECT_KEYWORDS[up]) {
    return UNSCRIPTED_UNIT_EFFECT_KEYWORDS[up];
  }
  if (KEYWORD_GLOSSARY_TOOLTIPS[up]) {
    return KEYWORD_GLOSSARY_TOOLTIPS[up];
  }
  if (/^BLAST\s+\d/i.test(up)) {
    return `${cleaned}: Hits all models within the blast radius (and friendlies within 1" of hit enemies).`;
  }
  if (/^REGENERATE\s+\d/i.test(up)) {
    return `${cleaned}: Removes that many BLOOD MARKERS at the start of this model's Activation.`;
  }
  if (/^AUTOMATIC\s+\d/i.test(up)) {
    return `${cleaned}: Makes multiple sequential Ranged Attacks in one Shoot ACTION.`;
  }
  if (/^CLEAVE\s+\d/i.test(up)) {
    return `${cleaned}: Makes multiple sequential Melee Attacks in one Fight ACTION.`;
  }
  if (/^BLESSED\s*\(?\d/i.test(up)) {
    return `${cleaned}: Starts the game with BLESSING MARKER(s).`;
  }
  if (/^AMMUNITION\s*\(/i.test(up)) {
    return `${cleaned}: Confers this weapon modifier when loaded into an eligible Ranged Weapon.`;
  }
  return `${cleaned} keyword`;
}

type PlayModeBattlekitBucket =
  | "Ranged"
  | "Melee"
  | "Grenades"
  | "Armour & Shields"
  | "Equipment";

const PLAY_MODE_BATTLEKIT_ORDER: readonly PlayModeBattlekitBucket[] = [
  "Ranged",
  "Melee",
  "Grenades",
  "Armour & Shields",
  "Equipment",
];

function classifyPlayModeBattlekitBucket(det: {
  category: string;
  name: string;
  rangeLabel: string | null;
}): PlayModeBattlekitBucket {
  const cat = det.category.trim().toLowerCase();
  if (cat === "grenade" || /\bgrenade\b/i.test(det.name)) return "Grenades";
  if (
    cat === "armour" ||
    cat === "armor" ||
    cat === "shield" ||
    /\b(armour|armor|shield|buckler)\b/i.test(det.name)
  ) {
    return "Armour & Shields";
  }
  if (cat === "ranged") return "Ranged";
  if (cat === "melee") return "Melee";
  if (det.rangeLabel && det.rangeLabel.toLowerCase() !== "melee") {
    return "Ranged";
  }
  if (det.rangeLabel && det.rangeLabel.toLowerCase() === "melee") {
    return "Melee";
  }
  return "Equipment";
}

function isDummyGoeticPowerPlaceholder(ref: UnitLoadoutEntryRef): boolean {
  const lowId = ref.id.trim().toLowerCase();
  if (lowId === "ab_goeticpower" || lowId === "ab_goeticpowers") return true;
  const normName = ref.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return normName === "goetic power" || normName === "goetic powers";
}

export interface InheritedWarbandRuleEntry {
  id: string;
  name: string;
  rulesText: string;
  sourceFactionName: string;
}

function normalizeRuleDedupeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\baction\b/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

/**
 * Resolves active inherited warband/variant rules that apply to a non-`MERCENARY` unit so
 * warband-wide mechanics (`Fast as Lightning`, `Mounting Madness`, `A Wretched Chorus`,
 * `Feeding Frenzy`, `Chosen Sons`, `Undead Horror`, `Semi-corporeal`, `Slow and Creeping`,
 * `Preserve the Loot`, `Masters of the Grenade`, Court Chair passives, Black Grail, Sultanate,
 * and New Antioch variant rules) are visibly badged `Warband` in `RightSidebar` and deduplicated
 * against the unit's own `abilities` & `upgrades`.
 */
export function resolveUnitInheritedWarbandRules(
  state: MatchState,
  catalog: RulesetCatalog,
  profile: UnitProfile
): InheritedWarbandRuleEntry[] {
  const effectiveFactionId = resolveUnitEffectiveFactionId(
    state,
    catalog,
    profile
  );
  if (!effectiveFactionId) return [];

  const effKws = resolveEffectiveUnitKeywords(
    state,
    catalog,
    effectiveFactionId,
    profile
  );
  if (effKws.has("MERCENARY")) return [];

  const baseModelId = (
    resolveBaseArchetypeModelId(catalog, profile) ?? ""
  ).toLowerCase();
  const rawModelId = (profile.modelId ?? "").toLowerCase();
  const eqIds = new Set(
    (profile.loadout?.equipment ?? []).map((e) => e.id.toLowerCase())
  );
  const upIds = new Set([
    ...(profile.loadout?.upgrades ?? []).map((u) => u.id.toLowerCase()),
    ...(profile.purchasedUpgrades ?? []).map((u) => u.toLowerCase()),
  ]);

  // Build faction lineage from child variant -> parent faction(s)
  const factionChain: string[] = [];
  let cursor: string | undefined = effectiveFactionId;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    factionChain.push(cursor);
    const fDef = catalog.factions[cursor] as
      | { parentId?: string; extends?: string }
      | undefined;
    cursor = fDef?.parentId ?? fDef?.extends;
  }
  const hasFactionInChain = (fid: string): boolean =>
    factionChain.includes(fid);

  // Dedupe against unit's own listed abilities & upgrades
  const existingKeys = new Set<string>();
  for (const ab of profile.loadout?.abilities ?? []) {
    existingKeys.add(normalizeRuleDedupeKey(ab.name));
    existingKeys.add(normalizeRuleDedupeKey(ab.id.replace(/^ab_/, "")));
  }
  for (const up of profile.loadout?.upgrades ?? []) {
    existingKeys.add(normalizeRuleDedupeKey(up.name));
    existingKeys.add(normalizeRuleDedupeKey(up.id.replace(/^(up|ab)_/, "")));
  }

  const lookupFactionRule = (
    fid: string,
    ruleName: string,
    fallbackText: string
  ): InheritedWarbandRuleEntry => {
    const fDef = catalog.factions[fid];
    const targetKey = normalizeRuleDedupeKey(ruleName);
    const found = (fDef?.specialRules ?? []).find(
      (r) => normalizeRuleDedupeKey(r.name) === targetKey
    );
    return {
      id: `warband:${fid}:${targetKey}`,
      name: found?.name ?? ruleName,
      rulesText: (found?.rulesText ?? "").trim() || fallbackText,
      sourceFactionName: fDef?.name ?? fid,
    };
  };

  const results: InheritedWarbandRuleEntry[] = [];
  const emittedKeys = new Set<string>();
  const addRule = (fid: string, ruleName: string, fallbackText: string) => {
    const k = normalizeRuleDedupeKey(ruleName);
    if (!k || existingKeys.has(k) || emittedKeys.has(k)) return;
    emittedKeys.add(k);
    results.push(lookupFactionRule(fid, ruleName, fallbackText));
  };

  // --- Heretic Legions & Naval Raiders variants (5H) ---
  if (hasFactionInChain("fc_hereticlegion_fv_hereticnavalraiders")) {
    addRule(
      "fc_hereticlegion_fv_hereticnavalraiders",
      "Fast as Lightning",
      "All models in a Heretic Naval Raiders warband gain +1 DICE on Dash ACTIONs."
    );
  }
  if (
    hasFactionInChain(
      "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir"
    )
  ) {
    if (
      baseModelId === "md_hereticchorister" ||
      rawModelId === "md_drownedchorister"
    ) {
      addRule(
        "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
        "Mounting Madness",
        'Drowned Choir Choristers project Unholy Hymns out to 12" instead of 8".'
      );
    }
    if (
      baseModelId === "md_wretchedheretic" ||
      rawModelId.includes("wretched")
    ) {
      addRule(
        "fc_hereticlegion_fv_hereticnavalraiders_fv_thedrownedchoir",
        "A Wretched Chorus",
        "Drowned Choir Wretched benefit from the choir's abyssal chorus rules."
      );
    }
  }
  if (
    hasFactionInChain(
      "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal"
    )
  ) {
    addRule(
      "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
      "Feeding Frenzy",
      "Models gain +1 DICE (or +2 DICE for Anointed) on Melee Attacks against Bloodied enemies."
    );
    if (
      baseModelId === "md_anointedheavyinfantry" ||
      rawModelId === "md_anointedhereticraiders"
    ) {
      addRule(
        "fc_hereticlegion_fv_hereticnavalraiders_fv_theleviathanshoal",
        "Chosen Sons",
        "Leviathan Shoal Anointed gain enhanced Feeding Frenzy (+2 DICE) and shoal blessings."
      );
    }
  }
  if (hasFactionInChain("fc_hereticlegion_fv_trenchghosts")) {
    addRule(
      "fc_hereticlegion_fv_trenchghosts",
      "Undead Horror",
      "Gains FEAR, ignores Difficult Terrain, and is immune to FEAR and GAS."
    );
    addRule(
      "fc_hereticlegion_fv_trenchghosts",
      "Semi-corporeal",
      "Enemy attacks suffer -1 Injury Dice unless they have FIRE, SHRAPNEL, or ignore Semi-corporeal."
    );
    addRule(
      "fc_hereticlegion_fv_trenchghosts",
      "Slow and Creeping",
      'Trench Ghost models have a 3" Dash allowance instead of full Movement.'
    );
    if (baseModelId === "md_anointedheavyinfantry") {
      addRule(
        "fc_hereticlegion_fv_trenchghosts",
        "Lost Souls",
        "Trench Ghost Anointed do not gain NEGATE FIRE from Infernal Brand."
      );
    }
  }
  if (hasFactionInChain("fc_hereticlegion_fv_knightsofavarice")) {
    if (eqIds.has("eq_grenadelauncher")) {
      addRule(
        "fc_hereticlegion_fv_knightsofavarice",
        "Preserve the Loot",
        "Grenade Launchers fire GAS munitions instead of SHRAPNEL."
      );
    }
    if (baseModelId === "md_hereticpriest") {
      addRule(
        "fc_hereticlegion_fv_knightsofavarice",
        "Price of Greed",
        'Price of Greed ACTION (12", LoS, RISKY): deals an Injury Roll boosted by the target\'s Armour.'
      );
    }
  }

  // --- Trench Pilgrims & Procession of the Sacred Affliction variants (5G) ---
  if (hasFactionInChain("fc_trenchpilgrim_fv_cavalcadeofthetenthplague")) {
    addRule(
      "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
      "Favour of the Lord",
      "At the start of each Turn, place 1 BLESSING MARKER on a deployed non-Mercenary model from this Warband."
    );
    if (
      baseModelId === "md_warprophet" ||
      rawModelId === "md_warprophet_tenthplague"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_cavalcadeofthetenthplague",
        "Day of His Wrath",
        'Replaces Laying on of Hands with Day of His Wrath ACTION (3", RISKY, IGNORE ARMOUR; +1 Injury Dice on Crit).'
      );
    }
  }
  if (hasFactionInChain("fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius")) {
    if (
      baseModelId === "md_anchoriteshrine" ||
      rawModelId === "md_anchoriteshrine_saintmethodius"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
        "Anchorite Cloister",
        "Anchorite Shrines in Saint Methodius are exempt from PILGRIM Zealous Dash forced movement."
      );
    }
  }
  if (
    hasFactionInChain("fc_trenchpilgrim_fv_processionofthesacredaffliction")
  ) {
    addRule(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction",
      "Punishing Millstones",
      "Non-Mercenary models add +1 extra INJURY DICE on Melee Attacks against Down targets (stacking with core +1D vs Down)."
    );
  }
  if (
    hasFactionInChain(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus"
    )
  ) {
    addRule(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      "Sacred Code",
      "Non-Mercenary models in Knights of Saint Lazarus cannot voluntarily take a Retreat ACTION."
    );
  }
  if (
    hasFactionInChain(
      "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock"
    )
  ) {
    if (
      baseModelId === "md_lazaristcommunicant" ||
      rawModelId === "md_lazaristcommunicant"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
        "Shepherds and Lambs / Guidance",
        'Loses ELITE; activating >6" from all friendly Lazarist Castigators converts all Success Rolls that Activation into Risky Rolls.'
      );
    }
    if (
      baseModelId === "md_ecclesiasticprisoner" ||
      rawModelId === "md_ecclesiasticprisoner_processionofthesacredaffliction"
    ) {
      addRule(
        "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_processionoftheblessedflock",
        "Flagellant Flock",
        "Gains -1 DICE Ranged Characteristic and expanded scavenged Battlekit access."
      );
    }
  }

  // --- New Antioch, Prussia, Abyssinia, Alba, Éire, Papal, Red Brigade (5F) ---
  if (hasFactionInChain("fc_newantioch_fv_freestateofprussia")) {
    addRule(
      "fc_newantioch_fv_freestateofprussia",
      "Masters of the Grenade",
      'All Prussian models add +4" to the range of Grenades.'
    );
    if (upIds.has("ab_rapidassault")) {
      addRule(
        "fc_newantioch_fv_freestateofprussia",
        "Rapid Assault",
        "Gains +1 DICE on Dash ACTIONs."
      );
    }
    addRule(
      "fc_newantioch_fv_freestateofprussia",
      "Expert Fireteams",
      "Prussian warbands field up to three Fireteams using Concentrated Attack."
    );
  } else if (hasFactionInChain("fc_newantioch")) {
    addRule(
      "fc_newantioch",
      "Concentrated Attack",
      "Fireteam partners attacking the same target may convert Blood Markers into a Bloodbath on 3 Blood."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_expeditionaryforcesofabyssinia")) {
    addRule(
      "fc_newantioch_fv_expeditionaryforcesofabyssinia",
      "Short-Range Marksmanship",
      "Abyssinian models gain bonuses on short-range Shooting."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_kingdomofalbaassaultdetachment")) {
    addRule(
      "fc_newantioch_fv_kingdomofalbaassaultdetachment",
      "Rampant Charge",
      'Alba models gain Charge bonuses and +1" / improved melee assault momentum.'
    );
    if (eqIds.has("eq_machinearmour")) {
      addRule(
        "fc_newantioch_fv_kingdomofalbaassaultdetachment",
        "Celtic Machine Armour",
        'Machine Armour rolls D6" instead of D3" on Charges.'
      );
    }
  }
  if (hasFactionInChain("fc_newantioch_fv_eirerangers")) {
    addRule(
      "fc_newantioch_fv_eirerangers",
      "Strong in Faith",
      "Éire Rangers stand firm in Faith and skirmish in loose formation."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_papalstatesinterventionforce")) {
    addRule(
      "fc_newantioch_fv_papalstatesinterventionforce",
      "Supreme Blessing",
      "Papal States warbands receive enhanced Blessing Marker support."
    );
  }
  if (hasFactionInChain("fc_newantioch_fv_theredbrigade")) {
    addRule(
      "fc_newantioch_fv_theredbrigade",
      "Remember the Fallen",
      "Red Brigade fighters draw resolve from fallen comrades and refuse to yield."
    );
  }

  // --- Court of the Seven-Headed Serpent Chair Passives (5B / 5C) ---
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.sloth)) {
    if (effKws.has("DEMONIC")) {
      addRule(
        COURT_SIN_FACTION_IDS.sloth,
        "Taedium Operandi",
        "Once per Activation, gain +2 Sin (ELITE) or +1 Sin (non-ELITE) to make the next normal Success Roll RISKY."
      );
    }
    addRule(
      COURT_SIN_FACTION_IDS.sloth,
      "Morphean Mind",
      "Warband may concede Initiative to lock an opposing model from activating first."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.pride)) {
    addRule(
      COURT_SIN_FACTION_IDS.pride,
      "Burning Shame",
      "Pride warband models fight with haughty precision and benefit from Proud Standard."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.wrath)) {
    addRule(
      COURT_SIN_FACTION_IDS.wrath,
      "Exterminans Omnium",
      "Wrath warband models channel fury into relentless melee charges and attacks."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.greed)) {
    addRule(
      COURT_SIN_FACTION_IDS.greed,
      "The Prince of Greed",
      "Greed warband models exploit wealth and Sin advantages against foes."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.lust)) {
    addRule(
      COURT_SIN_FACTION_IDS.lust,
      "Vetiti Voluptas",
      "Lust warband models revel in forbidden excess and heightened combat agility."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.envy)) {
    addRule(
      COURT_SIN_FACTION_IDS.envy,
      "Envious Eyes",
      "Envy warband models gain bonuses when targeting more expensive or ELITE foes."
    );
  }
  if (hasFactionInChain(COURT_SIN_FACTION_IDS.gluttony)) {
    addRule(
      COURT_SIN_FACTION_IDS.gluttony,
      "Overindulgence",
      "Gluttony warband models consume excess Blood and Sin markers."
    );
  }

  // --- Black Grail Variants (5D) ---
  if (hasFactionInChain("fc_cultoftheblackgrail_fv_dirgeofthelosthegemon")) {
    addRule(
      "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
      "Hegemon's Will",
      "Dirge warband models follow the fallen Hegemon's mournful commands."
    );
  }
  if (hasFactionInChain("fc_cultoftheblackgrail_fv_thegreathunger")) {
    addRule(
      "fc_cultoftheblackgrail_fv_thegreathunger",
      "Eternal Appetence",
      "Great Hunger models gain ferocious melee bonuses driven by endless hunger."
    );
  }

  // --- Iron Sultanate Variants (5E) ---
  if (hasFactionInChain("fc_ironsultanate_fv_assassinsofalamut")) {
    addRule(
      "fc_ironsultanate_fv_assassinsofalamut",
      "Art of Assassination",
      "Assassins of Alamut excel in stealth, blades, and decisive strikes."
    );
  }
  if (hasFactionInChain("fc_ironsultanate_fv_defendersoftheironwall")) {
    addRule(
      "fc_ironsultanate_fv_defendersoftheironwall",
      "Marksmanship of the Iron Wall",
      "Defenders of the Iron Wall gain +2 DICE from Elevated Positions when Shooting."
    );
  }
  if (hasFactionInChain("fc_ironsultanate_fv_houseofwisdom")) {
    addRule(
      "fc_ironsultanate_fv_houseofwisdom",
      "Secrets of the House of Wisdom",
      "House of Wisdom warbands deploy alchemical relics and Takwin creations."
    );
  }

  return results;
}

export class RightSidebar {
  private root: HTMLElement;
  private store: EngineStore;
  private callbacks: RightSidebarCallbacks;

  private activeTab: RightSidebarTab = "inspector";
  private lastAutoSwitchedSelectionKey = "none";
  private lastAutoSwitchedFocusSeq = -1;
  private shadeToggleBtn!: HTMLButtonElement;
  private shadeChevronEl!: HTMLSpanElement;
  private shadeBodyEl!: HTMLDivElement;
  private drawerScrollEl!: HTMLDivElement;

  // 1. Entity Inspector state
  private inspectorCardHeadEl!: HTMLDivElement;
  private inspectorBodyEl!: HTMLDivElement;
  private inspectorBadgeEl!: HTMLSpanElement;
  private renderedEntityKey = "";
  private renderedUnitLoadoutKey = "";
  private loadoutUiState: LoadoutEditorUIState =
    createDefaultLoadoutEditorUIState();
  private lastSandboxModeIsMatch: boolean | null = null;
  private sandboxDrawerOpen = true;
  private battlekitDrawerOpen = true;
  private campaignDrawerOpen = false;
  private flagsDrawerOpen = false;
  private lastFlagsUnitId: string | null = null;
  private renderedCarrierUnitIdsKey = "";
  private renderedTerrainTagsKey = "";

  // 3. Match Tracker elements
  private turnLabelEl!: HTMLSpanElement;
  private turnPrevBtn!: HTMLButtonElement;
  private turnNextBtn!: HTMLButtonElement;
  private advanceTurnBtn!: HTMLButtonElement;
  private southNameInput!: HTMLInputElement;
  private northNameInput!: HTMLInputElement;
  private southVpValEl!: HTMLSpanElement;
  private northVpValEl!: HTMLSpanElement;
  private southDeedsValEl!: HTMLSpanElement;
  private northDeedsValEl!: HTMLSpanElement;
  private southUnitCountEl!: HTMLDivElement;
  private northUnitCountEl!: HTMLDivElement;
  private southBoardMarkersEl!: HTMLDivElement;
  private northBoardMarkersEl!: HTMLDivElement;
  private poolKeyInput!: HTMLInputElement;
  private poolsListEl!: HTMLDivElement;
  private matchNoteInput!: HTMLInputElement;

  // 4. Save / Bridge elements
  private ckptNameInput!: HTMLInputElement;
  private ckptSaveBtn!: HTMLButtonElement;
  private ckptListEl!: HTMLDivElement;
  private importFileInput!: HTMLInputElement;

  // 5. Dice & Bloodbath Tray elements & transient UI modifier state
  private diceMode: DiceRollMode = "action";
  private diceMod = 0;
  private armourMod = 0;
  private flatMod = 0;

  private diceTrayCardEl!: HTMLElement;
  private diceActorBadgeEl!: HTMLSpanElement;
  private diceThresholdsHintEl!: HTMLDivElement;
  private diceModDecBtn!: HTMLButtonElement;
  private diceModIncBtn!: HTMLButtonElement;
  private diceModValEl!: HTMLElement;
  private dicePoolDescEl!: HTMLDivElement;
  private diceArmourBlockEl!: HTMLDivElement;
  private flatModDecBtn!: HTMLButtonElement;
  private flatModIncBtn!: HTMLButtonElement;
  private flatModValEl!: HTMLElement;
  private diceRollBtn!: HTMLButtonElement;
  private diceResetBtn!: HTMLButtonElement;
  private diceLatestEl!: HTMLDivElement;
  private diceHistoryCountEl!: HTMLSpanElement;
  private diceClearLogBtn!: HTMLButtonElement;
  private diceHistoryListEl!: HTMLDivElement;
  private combatLogCountEl!: HTMLSpanElement;
  private combatLogClearBtn!: HTMLButtonElement;
  private combatLogListEl!: HTMLDivElement;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks: RightSidebarCallbacks
  ) {
    this.root = container;
    this.store = store;
    this.callbacks = callbacks;

    this.buildDOM();
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private buildDOM(): void {
    const ruleset = this.store.getRuleset();
    const poolPresetBtns = ruleset.markerTypes
      .map(
        (m) =>
          `<button type="button" class="mini-chip" data-add-pool-preset="${escapeHtml(
            m.label
          )}" title="Add ${escapeHtml(m.label)} pool counter">+${escapeHtml(
            m.label
          )}</button>`
      )
      .join("");

    const quickDicePillsHtml = QUICK_DICE_MOD_PILLS.map(
      (mod) =>
        `<button type="button" class="mini-chip dice-quick-pill" data-dice-quick-mod="${mod}">${formatSignedInt(
          mod
        )}</button>`
    ).join("");

    const armourPillsHtml = getArmourPillValues(ruleset.dice)
      .map(
        (arm) =>
          `<button type="button" class="mini-chip dice-armour-pill" data-dice-armour="${arm}">${
            arm === 0 ? "0" : `${arm}`
          }</button>`
      )
      .join("");

    this.root.innerHTML = `
      <button
        type="button"
        id="right-sidebar-shade-toggle"
        class="dock-shade-header dock-shade-header-right"
        aria-expanded="true"
        aria-controls="right-sidebar-body"
        title="Collapse / Expand Tactical Inspector"
      >
        <span class="dock-shade-chevron" aria-hidden="true">▾</span>
        <span class="dock-shade-title">TACTICAL INSPECTOR</span>
        <span class="dock-shade-icon" aria-hidden="true">◨</span>
      </button>

      <div id="right-sidebar-body" class="dock-shade-body">
        <div class="drawer-header rs-tabbed-header">
          <div class="rs-tabs-bar" role="tablist" aria-label="Sidebar Views">
            <button type="button" class="rs-tab-btn active" role="tab" aria-selected="true" data-rs-tab="inspector">
              Inspector
            </button>
            <button type="button" class="rs-tab-btn" role="tab" aria-selected="false" data-rs-tab="match">
              Match &amp; Saves
            </button>
            <button type="button" class="rs-tab-btn" role="tab" aria-selected="false" data-rs-tab="dice_log">
              Dice &amp; Log
            </button>
          </div>
        </div>

        <div class="drawer-scroll">
        <!-- TAB 1: INSPECTOR -->
        <div id="rs-tab-inspector" class="rs-tab-pane">
          <section class="panel-card rs-inspector-card">
            <div id="rs-inspector-card-head" class="card-head-row">
              <h3 class="card-title">Entity Inspector</h3>
              <span id="rs-inspector-kind-badge" class="rs-kind-badge">BOARD</span>
            </div>
            <div id="rs-inspector-body" class="rs-inspector-body"></div>
          </section>
        </div>

        <!-- TAB 2: MATCH & SAVES -->
        <div id="rs-tab-match" class="rs-tab-pane hidden">
          <!-- MATCH TRACKER -->
          <section class="panel-card">
            <div class="card-head-row">
              <h3 class="card-title">Match Tracker</h3>
              <div class="stepper-inline">
                <button type="button" id="rs-turn-prev" class="step-btn" title="Previous Turn">−</button>
                <span id="rs-turn-label" class="turn-readout">Turn 1 / 6</span>
                <button type="button" id="rs-turn-next" class="step-btn" title="Increment Turn">+</button>
              </div>
            </div>

            <button type="button" id="rs-next-turn-clear" class="action-btn brass-btn compact-btn full-width">
              ⏭ Next Turn &amp; Clear Activated / Deferred
            </button>

            <div class="tracker-sides-grid">
              <!-- SOUTH -->
              <div class="tracker-side-box side-box-south">
                <input type="text" id="rs-south-name" class="field-input compact-input side-name-south" maxlength="36" aria-label="South Force Name" />
                <div id="rs-south-unit-count" class="side-roster-count">0 Active</div>
                <div class="vp-row">
                  <span>VP</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-vp-step="south:-1">−</button>
                    <strong id="rs-south-vp">0</strong>
                    <button type="button" class="step-btn" data-vp-step="south:1">+</button>
                  </div>
                </div>
                <div class="vp-row">
                  <span>Deeds</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-deeds-step="south:-1">−</button>
                    <strong id="rs-south-deeds">0</strong>
                    <button type="button" class="step-btn" data-deeds-step="south:1">+</button>
                  </div>
                </div>
                <div id="rs-south-board-markers" class="side-board-markers"></div>
              </div>

              <!-- NORTH -->
              <div class="tracker-side-box side-box-north">
                <input type="text" id="rs-north-name" class="field-input compact-input side-name-north" maxlength="36" aria-label="North Force Name" />
                <div id="rs-north-unit-count" class="side-roster-count">0 Active</div>
                <div class="vp-row">
                  <span>VP</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-vp-step="north:-1">−</button>
                    <strong id="rs-north-vp">0</strong>
                    <button type="button" class="step-btn" data-vp-step="north:1">+</button>
                  </div>
                </div>
                <div class="vp-row">
                  <span>Deeds</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-deeds-step="north:-1">−</button>
                    <strong id="rs-north-deeds">0</strong>
                    <button type="button" class="step-btn" data-deeds-step="north:1">+</button>
                  </div>
                </div>
                <div id="rs-north-board-markers" class="side-board-markers"></div>
              </div>
            </div>

            <details class="collapsible-sub">
              <summary>Side Resource Pools</summary>
              <div class="sub-body">
                <div class="chip-wrap">${poolPresetBtns}</div>
                <div class="btn-row">
                  <input type="text" id="rs-pool-key-input" class="field-input compact-input" maxlength="24" placeholder="Custom pool (e.g. Glory)" />
                  <button type="button" id="rs-pool-add-btn" class="action-btn secondary-btn compact-btn">+ Add</button>
                </div>
                <div id="rs-pools-list" class="pools-list"></div>
              </div>
            </details>

            <div>
              <label class="field-label" for="rs-match-note">Turn / Match Note</label>
              <input type="text" id="rs-match-note" class="field-input compact-input" maxlength="240" placeholder="1-line tactical note..." />
            </div>
          </section>

          <!-- CHECKPOINTS, FILE I/O & CLIPBOARD BRIDGE -->
          <section class="panel-card">
            <h3 class="card-title">Save &amp; State Bridge</h3>

            <div class="field-label">Named Checkpoints (Max 5 Slots)</div>
            <div class="btn-row">
              <input type="text" id="rs-ckpt-name" class="field-input compact-input" maxlength="36" placeholder="Checkpoint label..." />
              <button type="button" id="rs-ckpt-save" class="action-btn primary-btn compact-btn">
                Save (0/5)
              </button>
            </div>
            <div id="rs-ckpt-list" class="ckpt-list"></div>

            <div class="card-sep"></div>

            <div class="field-label">Match File (.tc-match.json)</div>
            <div class="grid-2col">
              <button type="button" id="rs-export-file" class="action-btn secondary-btn compact-btn">
                ⬇ Export File
              </button>
              <button type="button" id="rs-import-file-btn" class="action-btn secondary-btn compact-btn">
                ⬆ Import File
              </button>
            </div>
            <input type="file" id="rs-import-file-input" class="hidden" accept=".json,.tc-match.json,application/json" />

            <div class="card-sep"></div>

            <div class="field-label">Clipboard STATE Bridge</div>
            <div class="grid-2col">
              <button type="button" id="rs-copy-state" class="action-btn brass-btn compact-btn" title="Copy compact STATE JSON (x/y/z rounded to 2 decimals, rot integer degrees)">
                📋 Copy STATE
              </button>
              <button type="button" id="rs-paste-state" class="action-btn secondary-btn compact-btn" title="Paste and validate STATE JSON (Undoable via Ctrl+Z)">
                📥 Paste STATE
              </button>
            </div>
          </section>
        </div>

        <!-- TAB 3: DICE & LOG -->
        <div id="rs-tab-dice-log" class="rs-tab-pane hidden">
          <!-- RULESET-DRIVEN 2D6 QUICK DICE & BLOODBATH TRAY -->
          <section class="panel-card dice-tray-card">
            <div class="card-head-row">
              <h3 class="card-title">2D6 Quick Dice Tray</h3>
              <span id="rs-dice-actor-badge" class="rs-kind-badge dice-actor-badge" title="Active roll actor / pair">Table</span>
            </div>

            <div class="segmented-group full-seg dice-mode-tabs" role="tablist" aria-label="Dice Roll Mode">
              <button type="button" class="seg-btn" data-dice-mode="action">Action 2D6</button>
              <button type="button" class="seg-btn" data-dice-mode="injury">Injury 2D6</button>
              <button type="button" class="seg-btn dice-tab-bloodbath" data-dice-mode="bloodbath">Bloodbath 3D6</button>
            </div>
            <div id="rs-dice-thresholds-hint" class="dice-thresholds-hint"></div>

            <div class="dice-mod-section">
              <div class="dice-control-head">
                <span class="field-label no-margin">±DICE Pool (${MIN_DICE_MOD}..+${MAX_DICE_MOD})</span>
                <div class="stepper-inline">
                  <button type="button" id="rs-dice-mod-dec" class="step-btn" title="Remove 1 Die (−1 DICE)">−</button>
                  <strong id="rs-dice-mod-val" class="dice-mod-readout">0 DICE</strong>
                  <button type="button" id="rs-dice-mod-inc" class="step-btn" title="Add 1 Die (+1 DICE)">+</button>
                </div>
              </div>
              <div class="dice-quick-pills-row">${quickDicePillsHtml}</div>
              <div id="rs-dice-pool-desc" class="dice-pool-desc"></div>
            </div>

            <div id="rs-dice-armour-block" class="dice-armour-block hidden">
              <div class="dice-control-head">
                <span class="field-label no-margin">Target Armour (Cap ${formatSignedInt(
                  ruleset.dice.armourCap
                )})</span>
              </div>
              <div class="dice-armour-pills-row">${armourPillsHtml}</div>
            </div>

            <div class="dice-flat-row">
              <div class="dice-flat-labels">
                <span class="field-label no-margin">Flat Mod (${MIN_FLAT_MOD}..+${MAX_FLAT_MOD})</span>
                <span class="rs-micro-hint">Weapon / ability bonus</span>
              </div>
              <div class="stepper-inline">
                <button type="button" id="rs-flat-mod-dec" class="step-btn" title="Decrease Flat Modifier">−</button>
                <strong id="rs-flat-mod-val" class="dice-flat-readout">0</strong>
                <button type="button" id="rs-flat-mod-inc" class="step-btn" title="Increase Flat Modifier">+</button>
              </div>
            </div>

            <div class="dice-action-row">
              <button type="button" id="rs-dice-roll-btn" class="action-btn dice-roll-btn">
                🎲 ROLL 2D6
              </button>
              <button type="button" id="rs-dice-reset-btn" class="action-btn ghost-btn compact-btn" title="Reset ±DICE, Armour, and Flat modifiers to 0">
                Reset Mods (0)
              </button>
            </div>

            <div id="rs-dice-latest" class="dice-latest-banner"></div>
          </section>

          <!-- RECENT ROLL & COMBAT LOG -->
          <section class="panel-card dice-log-card">
            <div class="card-head-row">
              <h3 class="card-title">Roll &amp; Combat Log</h3>
            </div>

            <div class="dice-history-head">
              <span id="rs-combat-log-count" class="field-label no-margin">Combat Log (0/${MAX_COMBAT_LOG_ENTRIES})</span>
              <button type="button" id="rs-combat-clear-log" class="mini-btn danger-mini" title="Clear combat log (Undoable via Ctrl+Z)">
                Clear
              </button>
            </div>
            <div id="rs-combat-log-list" class="roll-history-list"></div>

            <div class="card-sep"></div>

            <div class="dice-history-head">
              <span id="rs-dice-history-count" class="field-label no-margin">Roll History (0/${MAX_ROLL_LOG_ENTRIES})</span>
              <button type="button" id="rs-dice-clear-log" class="mini-btn danger-mini" title="Clear roll history (Undoable via Ctrl+Z)">
                Clear
              </button>
            </div>
            <div id="rs-dice-history-list" class="roll-history-list"></div>
          </section>
        </div>
      </div>
      </div>
    `;

    this.shadeToggleBtn = this.root.querySelector<HTMLButtonElement>(
      "#right-sidebar-shade-toggle"
    )!;
    this.shadeChevronEl = this.shadeToggleBtn.querySelector<HTMLSpanElement>(
      ".dock-shade-chevron"
    )!;
    this.shadeBodyEl =
      this.root.querySelector<HTMLDivElement>("#right-sidebar-body")!;
    this.drawerScrollEl =
      this.root.querySelector<HTMLDivElement>(".drawer-scroll")!;

    // Query references
    this.inspectorCardHeadEl = this.root.querySelector<HTMLDivElement>(
      "#rs-inspector-card-head"
    )!;
    this.inspectorBodyEl =
      this.root.querySelector<HTMLDivElement>("#rs-inspector-body")!;
    this.inspectorBadgeEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-inspector-kind-badge"
    )!;

    this.turnLabelEl =
      this.root.querySelector<HTMLSpanElement>("#rs-turn-label")!;
    this.turnPrevBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-turn-prev")!;
    this.turnNextBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-turn-next")!;
    this.advanceTurnBtn = this.root.querySelector<HTMLButtonElement>(
      "#rs-next-turn-clear"
    )!;
    this.southNameInput =
      this.root.querySelector<HTMLInputElement>("#rs-south-name")!;
    this.northNameInput =
      this.root.querySelector<HTMLInputElement>("#rs-north-name")!;
    this.southVpValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-south-vp")!;
    this.northVpValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-north-vp")!;
    this.southDeedsValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-south-deeds")!;
    this.northDeedsValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-north-deeds")!;
    this.southUnitCountEl = this.root.querySelector<HTMLDivElement>(
      "#rs-south-unit-count"
    )!;
    this.northUnitCountEl = this.root.querySelector<HTMLDivElement>(
      "#rs-north-unit-count"
    )!;
    this.southBoardMarkersEl = this.root.querySelector<HTMLDivElement>(
      "#rs-south-board-markers"
    )!;
    this.northBoardMarkersEl = this.root.querySelector<HTMLDivElement>(
      "#rs-north-board-markers"
    )!;
    this.poolKeyInput =
      this.root.querySelector<HTMLInputElement>("#rs-pool-key-input")!;
    this.poolsListEl =
      this.root.querySelector<HTMLDivElement>("#rs-pools-list")!;
    this.matchNoteInput =
      this.root.querySelector<HTMLInputElement>("#rs-match-note")!;

    this.ckptNameInput =
      this.root.querySelector<HTMLInputElement>("#rs-ckpt-name")!;
    this.ckptSaveBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-ckpt-save")!;
    this.ckptListEl =
      this.root.querySelector<HTMLDivElement>("#rs-ckpt-list")!;
    this.importFileInput = this.root.querySelector<HTMLInputElement>(
      "#rs-import-file-input"
    )!;

    this.diceTrayCardEl =
      this.root.querySelector<HTMLElement>(".dice-tray-card")!;
    this.diceActorBadgeEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-dice-actor-badge"
    )!;
    this.diceThresholdsHintEl = this.root.querySelector<HTMLDivElement>(
      "#rs-dice-thresholds-hint"
    )!;
    this.diceModDecBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-dice-mod-dec")!;
    this.diceModIncBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-dice-mod-inc")!;
    this.diceModValEl =
      this.root.querySelector<HTMLElement>("#rs-dice-mod-val")!;
    this.dicePoolDescEl =
      this.root.querySelector<HTMLDivElement>("#rs-dice-pool-desc")!;
    this.diceArmourBlockEl = this.root.querySelector<HTMLDivElement>(
      "#rs-dice-armour-block"
    )!;
    this.flatModDecBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-flat-mod-dec")!;
    this.flatModIncBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-flat-mod-inc")!;
    this.flatModValEl =
      this.root.querySelector<HTMLElement>("#rs-flat-mod-val")!;
    this.diceRollBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-dice-roll-btn")!;
    this.diceResetBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-dice-reset-btn")!;
    this.diceLatestEl =
      this.root.querySelector<HTMLDivElement>("#rs-dice-latest")!;
    this.diceHistoryCountEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-dice-history-count"
    )!;
    this.diceClearLogBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-dice-clear-log")!;
    this.diceHistoryListEl = this.root.querySelector<HTMLDivElement>(
      "#rs-dice-history-list"
    )!;
    this.combatLogCountEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-combat-log-count"
    )!;
    this.combatLogClearBtn = this.root.querySelector<HTMLButtonElement>(
      "#rs-combat-clear-log"
    )!;
    this.combatLogListEl = this.root.querySelector<HTMLDivElement>(
      "#rs-combat-log-list"
    )!;

    this.combatLogClearBtn.addEventListener("click", () => {
      this.store.clearCombatLog();
    });

    this.bindStaticEvents();
  }

  isCollapsed(): boolean {
    return this.root.classList.contains("collapsed");
  }

  getActiveTab(): RightSidebarTab {
    return this.activeTab;
  }

  private syncShadeHeader(): void {
    const collapsed = this.isCollapsed();
    this.shadeToggleBtn.setAttribute(
      "aria-expanded",
      collapsed ? "false" : "true"
    );
    this.shadeChevronEl.textContent = collapsed ? "▴" : "▾";
    this.shadeBodyEl.classList.toggle("is-shaded", collapsed);
  }

  private notifyLayoutResize(): void {
    this.callbacks.onLayoutResize?.();
    if (typeof window !== "undefined") {
      if (typeof window.dispatchEvent === "function") {
        const ev =
          typeof Event !== "undefined"
            ? new Event("resize")
            : ({ type: "resize" } as Event);
        window.dispatchEvent(ev);
      }
      window.requestAnimationFrame?.(() => {
        this.callbacks.onLayoutResize?.();
      });
    }
  }

  setCollapsed(
    collapsed: boolean,
    opts?: { suppressCallbacks?: boolean }
  ): void {
    const changed = this.isCollapsed() !== collapsed;
    this.root.classList.toggle("collapsed", collapsed);
    this.syncShadeHeader();
    if (changed && !opts?.suppressCallbacks) {
      this.notifyLayoutResize();
    }
  }

  toggleCollapsed(): void {
    this.setCollapsed(!this.isCollapsed());
  }

  setActiveTab(tab: RightSidebarTab, opts?: { expand?: boolean }): void {
    if (opts?.expand !== false && this.isCollapsed()) {
      this.setCollapsed(false);
    }
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.root
      .querySelectorAll<HTMLButtonElement>("[data-rs-tab]")
      .forEach((btn) => {
        const isCurrent = btn.dataset.rsTab === tab;
        btn.classList.toggle("active", isCurrent);
        btn.setAttribute("aria-selected", isCurrent ? "true" : "false");
      });

    this.root
      .querySelector<HTMLDivElement>("#rs-tab-inspector")
      ?.classList.toggle("hidden", tab !== "inspector");
    this.root
      .querySelector<HTMLDivElement>("#rs-tab-match")
      ?.classList.toggle("hidden", tab !== "match");
    this.root
      .querySelector<HTMLDivElement>("#rs-tab-dice-log")
      ?.classList.toggle("hidden", tab !== "dice_log");

    if (this.drawerScrollEl) {
      this.drawerScrollEl.scrollTop = 0;
    }
  }

  private bindStaticEvents(): void {
    this.shadeToggleBtn.addEventListener("click", () => {
      this.toggleCollapsed();
    });

    // 1-Click Top Sidebar Tabs
    this.root
      .querySelectorAll<HTMLButtonElement>("[data-rs-tab]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextTab = btn.dataset.rsTab as RightSidebarTab;
          if (
            nextTab === "inspector" ||
            nextTab === "match" ||
            nextTab === "dice_log"
          ) {
            this.setActiveTab(nextTab);
          }
        });
      });

    // Match Tracker controls
    this.turnPrevBtn.addEventListener("click", () => {
      const t = this.store.getState().turn;
      if (t > 1) {
        this.store.updateMatchMeta({ turn: t - 1 });
      }
    });

    this.turnNextBtn.addEventListener("click", () => {
      this.store.updateMatchMeta({ turn: this.store.getState().turn + 1 });
    });

    this.advanceTurnBtn.addEventListener("click", () => {
      this.store.advanceTurnAndClearActivated();
      this.callbacks.onToast(
        `Advanced to Turn ${this.store.getState().turn} & cleared Activated flags.`,
        "info"
      );
    });

    bindBlurOnEnter(this.southNameInput);
    this.southNameInput.addEventListener("change", () => {
      this.store.updateMatchMeta({
        rosterNames: { south: this.southNameInput.value },
      });
    });

    bindBlurOnEnter(this.northNameInput);
    this.northNameInput.addEventListener("change", () => {
      this.store.updateMatchMeta({
        rosterNames: { north: this.northNameInput.value },
      });
    });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-vp-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [side, deltaStr] = (btn.dataset.vpStep ?? "").split(":");
          const delta = Number(deltaStr);
          const s = this.store.getState();
          if (side === "south") {
            this.store.updateMatchMeta({
              vp: { south: Math.max(0, s.vp.south + delta) },
            });
          } else if (side === "north") {
            this.store.updateMatchMeta({
              vp: { north: Math.max(0, s.vp.north + delta) },
            });
          }
        });
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-deeds-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [side, deltaStr] = (btn.dataset.deedsStep ?? "").split(":");
          const delta = Number(deltaStr);
          const s = this.store.getState();
          if (side === "south") {
            this.store.updateMatchMeta({
              deedsVp: { south: Math.max(0, s.deedsVp.south + delta) },
            });
          } else if (side === "north") {
            this.store.updateMatchMeta({
              deedsVp: { north: Math.max(0, s.deedsVp.north + delta) },
            });
          }
        });
      });

    const addPoolForBothSides = (rawKey: string): void => {
      const key = rawKey.trim();
      if (!key) return;
      const s = this.store.getState();
      if (!(key in s.sidePools.south)) {
        this.store.setSidePoolValue("south", key, 0);
      }
      if (!(key in s.sidePools.north)) {
        this.store.setSidePoolValue("north", key, 0);
      }
    };

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-add-pool-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          addPoolForBothSides(btn.dataset.addPoolPreset ?? "");
        });
      });

    bindBlurOnEnter(this.poolKeyInput);
    this.root
      .querySelector<HTMLButtonElement>("#rs-pool-add-btn")!
      .addEventListener("click", () => {
        addPoolForBothSides(this.poolKeyInput.value);
        this.poolKeyInput.value = "";
      });

    bindBlurOnEnter(this.matchNoteInput);
    this.matchNoteInput.addEventListener("change", () => {
      this.store.updateMatchMeta({ note: this.matchNoteInput.value });
    });

    // Save / Bridge controls
    bindBlurOnEnter(this.ckptNameInput);
    this.ckptSaveBtn.addEventListener("click", () => {
      const res = this.store.saveCheckpoint(this.ckptNameInput.value);
      if (!res.ok) {
        this.callbacks.onToast(res.error, "error");
        return;
      }
      this.ckptNameInput.value = "";
      this.callbacks.onToast(
        `Saved checkpoint "${res.slot.name}".`,
        "success"
      );
    });

    this.root
      .querySelector<HTMLButtonElement>("#rs-export-file")!
      .addEventListener("click", () => this.handleExportMatchFile());

    this.root
      .querySelector<HTMLButtonElement>("#rs-import-file-btn")!
      .addEventListener("click", () => this.importFileInput.click());

    this.importFileInput.addEventListener("change", () => {
      void this.handleImportMatchFile();
    });

    this.root
      .querySelector<HTMLButtonElement>("#rs-copy-state")!
      .addEventListener("click", () => {
        void this.handleCopyStateJson();
      });

    this.root
      .querySelector<HTMLButtonElement>("#rs-paste-state")!
      .addEventListener("click", () => {
        this.callbacks.onOpenPasteModal();
      });

    // 5. Dice & Bloodbath Tray controls
    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-mode]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextMode = btn.dataset.diceMode as DiceRollMode;
          if (
            nextMode === "action" ||
            nextMode === "injury" ||
            nextMode === "bloodbath"
          ) {
            this.diceMode = nextMode;
            this.syncDiceTray();
          }
        });
      });

    this.diceModDecBtn.addEventListener("click", () => {
      this.diceMod = clampInt(this.diceMod - 1, MIN_DICE_MOD, MAX_DICE_MOD);
      this.syncDiceTray();
    });

    this.diceModIncBtn.addEventListener("click", () => {
      this.diceMod = clampInt(this.diceMod + 1, MIN_DICE_MOD, MAX_DICE_MOD);
      this.syncDiceTray();
    });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-quick-mod]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = Number(btn.dataset.diceQuickMod ?? "0");
          this.diceMod = clampInt(val, MIN_DICE_MOD, MAX_DICE_MOD);
          this.syncDiceTray();
        });
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-armour]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = Number(btn.dataset.diceArmour ?? "0");
          this.armourMod = clampArmourMod(val, this.store.getRuleset().dice);
          this.syncDiceTray();
        });
      });

    this.flatModDecBtn.addEventListener("click", () => {
      this.flatMod = clampInt(this.flatMod - 1, MIN_FLAT_MOD, MAX_FLAT_MOD);
      this.syncDiceTray();
    });

    this.flatModIncBtn.addEventListener("click", () => {
      this.flatMod = clampInt(this.flatMod + 1, MIN_FLAT_MOD, MAX_FLAT_MOD);
      this.syncDiceTray();
    });

    this.diceResetBtn.addEventListener("click", () => {
      this.diceMod = 0;
      this.armourMod = 0;
      this.flatMod = 0;
      this.syncDiceTray();
    });

    this.diceRollBtn.addEventListener("click", () => {
      this.handleExecuteRoll();
    });

    this.diceClearLogBtn.addEventListener("click", () => {
      if (this.store.getState().rollLog.length === 0) return;
      this.store.clearRollLog();
      this.callbacks.onToast(
        "Cleared roll history (press Ctrl+Z to undo).",
        "info"
      );
    });
  }

  /* ==========================================================================
   * Store Synchronization
   * ======================================================================== */

  private syncFromStore(): void {
    this.syncShadeHeader();
    const sel = this.store.getSelection();
    const selKey = sel ? `${sel.kind}:${sel.id}` : "none";
    const focusSeq = this.store.getSelectionFocusSeq();
    if (
      selKey !== this.lastAutoSwitchedSelectionKey ||
      focusSeq !== this.lastAutoSwitchedFocusSeq
    ) {
      this.lastAutoSwitchedSelectionKey = selKey;
      this.lastAutoSwitchedFocusSeq = focusSeq;
      if (sel !== null && this.activeTab !== "inspector") {
        this.setActiveTab("inspector", { expand: false });
      }
    }

    this.syncEntityInspector();
    this.syncMatchTracker();
    this.syncCheckpoints();
    this.syncDiceTray();
  }

  private getAllBoardUnits(): UnitProfile[] {
    const state = this.store.getState();
    return [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ].filter((p) => Boolean(state.units[p.id]));
  }

  /* ==========================================================================
   * 1. Entity Inspector Card (Focus-Safe Incremental DOM Updates)
   * ======================================================================== */

  private syncSandboxModeDefault(): boolean {
    const isActiveMatch = this.store.getState().matchConfig != null;
    if (this.lastSandboxModeIsMatch !== isActiveMatch) {
      this.lastSandboxModeIsMatch = isActiveMatch;
      this.sandboxDrawerOpen = !isActiveMatch;
      this.campaignDrawerOpen = !isActiveMatch;
      return true;
    }
    return false;
  }

  private applySandboxDrawerOpenState(
    unitId: string,
    open: boolean,
    opts?: { scrollToLoadout?: boolean }
  ): void {
    this.sandboxDrawerOpen = open;
    const drawerEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      "#ui-sandbox-drawer"
    );
    const toggleBtn = this.inspectorBodyEl.querySelector<HTMLButtonElement>(
      "#ui-sandbox-drawer-toggle"
    );
    const chevEl = this.inspectorBodyEl.querySelector<HTMLSpanElement>(
      ".rs-sandbox-drawer-chev"
    );
    const bodyEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-sandbox-drawer-body"
    );
    const loadoutMountEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-loadout-editor-mount"
    );

    if (drawerEl) {
      drawerEl.setAttribute("data-open", open ? "true" : "false");
      drawerEl.classList.toggle("is-open", open);
    }
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    }
    if (chevEl) {
      chevEl.textContent = open ? "▾" : "▸";
    }
    if (bodyEl) {
      bodyEl.classList.toggle("hidden", !open);
    }

    if (loadoutMountEl) {
      if (open) {
        if (loadoutMountEl.children.length === 0) {
          mountUnitLoadoutEditor(
            loadoutMountEl,
            this.store,
            unitId,
            this.loadoutUiState,
            (msg, tone) => this.callbacks.onToast(msg, tone)
          );
        }
      } else {
        loadoutMountEl.innerHTML = "";
      }
    }

    if (open && opts?.scrollToLoadout) {
      (loadoutMountEl ?? drawerEl)?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }

  private syncEntityInspector(): void {
    const state = this.store.getState();
    const sel = this.store.getSelection();
    const sandboxModeChanged = this.syncSandboxModeDefault();

    this.inspectorCardHeadEl.classList.toggle(
      "hidden",
      sel?.kind === "unit"
    );

    if (!sel) {
      this.inspectorBadgeEl.textContent = "BOARD";
      this.renderedEntityKey = "none";
      const unitCount = this.getAllBoardUnits().length;
      const carriedRows = state.scenarioMarkers
        .filter((m) => Boolean(m.carriedByUnitId))
        .map((m) => {
          const carrier = m.carriedByUnitId
            ? this.store.findUnitProfile(m.carriedByUnitId)
            : undefined;
          return `<button type="button" class="mini-chip" data-jump-marker="${escapeHtml(
            m.id
          )}">⊕ ${escapeHtml(m.label)} (${
            carrier ? escapeHtml(carrier.code) : "carried"
          })</button>`;
        })
        .join("");

      this.inspectorBodyEl.innerHTML = `
        <div class="rs-empty">Click any token, terrain piece, DZ, or marker to inspect.</div>
        <div class="rs-stat-grid">
          <div><span>Board</span><strong>${state.board.width}" × ${state.board.height}"</strong></div>
          <div><span>Tokens</span><strong>${unitCount}</strong></div>
          <div><span>Terrain</span><strong>${state.terrain.length}</strong></div>
          <div><span>Markers</span><strong>${state.scenarioMarkers.length}</strong></div>
        </div>
        ${
          carriedRows
            ? `<div class="field-label">Carried Markers</div><div class="chip-wrap">${carriedRows}</div>`
            : ""
        }
      `;
      this.inspectorBodyEl
        .querySelectorAll<HTMLButtonElement>("[data-jump-marker]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const mid = btn.dataset.jumpMarker;
            if (mid) this.store.selectEntity({ kind: "marker", id: mid });
          });
        });
      return;
    }

    const nextKey = `${sel.kind}:${sel.id}`;

    if (sel.kind === "unit") {
      const profile = this.store.findUnitProfile(sel.id);
      if (!profile) return;
      const u = state.units[sel.id] ?? null;
      const isDeployed = Boolean(u);
      const unitDomKey = `${nextKey}:${isDeployed ? "board" : "bench"}`;

      if (this.lastFlagsUnitId !== profile.id) {
        this.lastFlagsUnitId = profile.id;
        this.flagsDrawerOpen = false;
      }

      this.inspectorBadgeEl.textContent = isDeployed
        ? `${profile.side.toUpperCase()} UNIT`
        : `${profile.side.toUpperCase()} • BENCH`;
      const loadoutKey = JSON.stringify({
        fid: profile.factionId ?? state.rosters[profile.side].faction ?? "",
        sb: Boolean(profile.sandboxLoadoutOverride),
        ld: profile.loadout ?? null,
        pu: profile.purchasedUpgrades ?? [],
        st: profile.stats ?? null,
        kw: profile.keywords,
      });
      if (
        this.renderedEntityKey !== unitDomKey ||
        this.renderedUnitLoadoutKey !== loadoutKey
      ) {
        this.renderedEntityKey = unitDomKey;
        this.renderedUnitLoadoutKey = loadoutKey;
        this.buildUnitInspectorDOM(profile.id, isDeployed);
      } else if (sandboxModeChanged) {
        this.applySandboxDrawerOpenState(profile.id, this.sandboxDrawerOpen);
      }
      this.updateUnitInspectorValues(profile, u);
      return;
    }

    if (sel.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === sel.id);
      if (!piece) return;

      const groupPieces = getCompoundGroupPieces(piece.id, state.terrain);
      const isCompound = groupPieces.length > 1 && Boolean(piece.compoundId);
      this.inspectorBadgeEl.textContent = isCompound
        ? piece.locked
          ? "COMPOUND 🔒"
          : "COMPOUND"
        : piece.locked
        ? "TERRAIN 🔒"
        : "TERRAIN";
      const allTags = Array.from(
        new Set([...STANDARD_TERRAIN_TAGS, ...piece.tags])
      );
      const tagsKey = [
        allTags.join("|"),
        piece.compoundId ?? "",
        groupPieces.map((p) => p.id).join(","),
        this.store.getTerrainSinglePartEditMode() ? "single" : "group",
      ].join("::");
      if (
        this.renderedEntityKey !== nextKey ||
        this.renderedTerrainTagsKey !== tagsKey
      ) {
        this.renderedEntityKey = nextKey;
        this.renderedTerrainTagsKey = tagsKey;
        this.buildTerrainInspectorDOM(piece.id, allTags);
      }
      this.updateTerrainInspectorValues(piece.id);
      return;
    }

    if (sel.kind === "marker") {
      const marker = state.scenarioMarkers.find((m) => m.id === sel.id);
      if (!marker) return;

      this.inspectorBadgeEl.textContent = "MARKER";
      const units = this.getAllBoardUnits();
      const unitsKey = units.map((u) => `${u.id}:${u.code}:${u.name}`).join("|");
      if (
        this.renderedEntityKey !== nextKey ||
        this.renderedCarrierUnitIdsKey !== unitsKey
      ) {
        this.renderedEntityKey = nextKey;
        this.renderedCarrierUnitIdsKey = unitsKey;
        this.buildMarkerInspectorDOM(marker.id, units);
      }
      this.updateMarkerInspectorValues(marker.id);
      return;
    }

    if (sel.kind === "dz") {
      const dz = state.deploymentZones.find((d) => d.id === sel.id);
      if (!dz) return;

      this.inspectorBadgeEl.textContent = "DEPLOY ZONE";
      if (this.renderedEntityKey !== nextKey) {
        this.renderedEntityKey = nextKey;
        this.buildDzInspectorDOM(dz.id);
      }
      this.updateDzInspectorValues(dz.id);
    }
  }

  private extractEffectiveStats(profile: UnitProfile): UnitCombatStats | null {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const effectiveFid = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      profile
    );
    const isSlothHellKnight =
      resolveBaseArchetypeModelId(ruleset.catalog, profile) ===
        "md_hellknight" && effectiveFid === COURT_SIN_FACTION_IDS.sloth;

    if (profile.stats) {
      if (isSlothHellKnight && (profile.stats.rangedDice ?? 0) < 1) {
        return {
          ...profile.stats,
          rangedDice: 1,
        };
      }
      return profile.stats;
    }
    if (
      profile.rangedDice !== undefined ||
      profile.meleeDice !== undefined ||
      typeof profile.armour === "number" ||
      typeof profile.ducats === "number" ||
      typeof profile.glory === "number"
    ) {
      const baseRng = profile.rangedDice ?? null;
      return {
        rangedDice:
          isSlothHellKnight && (baseRng ?? 0) < 1 ? 1 : baseRng,
        meleeDice: profile.meleeDice ?? null,
        armour: profile.armour ?? 0,
        costDucats: profile.ducats,
        costGlory: profile.glory,
      };
    }
    if (profile.modelId) {
      const metrics = computeUnitWeregildAndStats({
        state,
        ruleset,
        factionId: effectiveFid,
        profile,
      });
      return {
        rangedDice: metrics.rangedDice,
        meleeDice: metrics.meleeDice,
        armour: metrics.armour,
        costDucats: metrics.costDucats,
        costGlory: metrics.costGlory,
      };
    }
    return null;
  }

  private flashAndRevealDiceTray(): void {
    this.setActiveTab("dice_log");
    this.diceTrayCardEl.classList.remove("prefill-flash");
    void this.diceTrayCardEl.offsetWidth;
    this.diceTrayCardEl.classList.add("prefill-flash");
    this.diceTrayCardEl.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  }

  private buildUnitDatasheetParts(profile: UnitProfile): {
    combatProfileHtml: string;
    battlekitHtml: string;
    abilitiesHtml: string;
    campaignHtml: string;
    keywordsHtml: string;
    keywordRules: { name: string; rulesText: string }[];
  } {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const { catalog } = ruleset;
    const stats = this.extractEffectiveStats(profile);
    const loadout = profile.loadout;
    const effectiveFid = resolveUnitEffectiveFactionId(state, catalog, profile);
    const unscriptedNotices = classifyUnitUnscriptedNotices({
      loadout,
      factionId: effectiveFid,
      catalog,
    });
    const unscriptedByKey = new Map<string, UnscriptedNotice>();
    for (const notice of unscriptedNotices) {
      unscriptedByKey.set(notice.id.toLowerCase(), notice);
      unscriptedByKey.set(notice.label.toLowerCase(), notice);
    }
    const findUnscriptedNotice = (
      id: string,
      name: string
    ): UnscriptedNotice | undefined =>
      unscriptedByKey.get(id.trim().toLowerCase()) ??
      unscriptedByKey.get(name.trim().toLowerCase());

    const renderUnscriptedNoteHtml = (notice?: UnscriptedNotice): string =>
      notice
        ? notice.isBookkeepingOnly
          ? `<div class="ds-unscripted-callout"><div class="unscripted-base-banner">${escapeHtml(
              notice.descriptor
            )}</div></div>`
          : `<div class="ds-unscripted-callout"><div class="unscripted-base-banner">${escapeHtml(
              notice.descriptor || notice.banner
            )}</div><div class="unscripted-quip">“${escapeHtml(
              notice.quip
            )}”</div></div>`
        : "";

    const equipment = loadout?.equipment ?? [];
    const abilities = loadout?.abilities ?? [];
    const upgrades = loadout?.upgrades ?? [];
    const advancements = loadout?.advancements ?? [];
    const injuries = loadout?.injuries ?? [];

    let keywordRefs: UnitLoadoutEntryRef[] = loadout?.keywords ?? [];
    if (keywordRefs.length === 0 && profile.keywords.length > 0) {
      keywordRefs = profile.keywords
        .map((k) => resolveKeywordRefFromLabel(catalog, k))
        .filter((k) => Boolean(k.name));
    }

    // 1. 4-Tile Clickable Combat Profile Grid (MOVE | RANGED | MELEE | ARMOUR)
    const rangedVal = stats?.rangedDice ?? null;
    const meleeVal = stats?.meleeDice ?? null;
    const armourVal = stats?.armour ?? 0;
    const moveEval = evaluateMove(state, profile.id, {
      ruleset,
      intent: "move",
      stoodUpFromDown: false,
      isDownOrStayingDown: false,
    });
    const effectiveMoveVal = moveEval.standardAllowanceInches;
    const effectiveFly = Boolean(
      profile.fly ||
        keywordRefs.some((k) => k.name.trim().toUpperCase() === "FLYING")
    );
    const baseMoveVal = moveEval.baseCatalogMoveInches;
    const moveTileTooltip =
      moveEval.moveModifiers.length > 0 ||
      Math.abs(effectiveMoveVal - baseMoveVal) > 1e-4
        ? `Base ${baseMoveVal}" • ${moveEval.moveModifiers
            .map((m) => m.label)
            .join(" • ")}`
        : effectiveFly
        ? `Flying Movement (Base ${baseMoveVal}")`
        : `Infantry Movement (Base ${baseMoveVal}")`;

    const rangedHtml =
      rangedVal !== null
        ? `
          <button
            type="button"
            class="ds-stat-tile ds-stat-btn"
            data-prefill-action="ranged:${rangedVal}"
            title="Send to Dice & Log — Pre-fill Action 2D6 (${formatSignedInt(
              rangedVal
            )} DICE)"
          >
            <span class="ds-stat-lbl">Ranged</span>
            <strong>${formatSignedInt(rangedVal)}D</strong>
          </button>
        `
        : `
          <div class="ds-stat-tile ds-stat-na" title="No Ranged Attack characteristic">
            <span class="ds-stat-lbl">Ranged</span>
            <strong>—</strong>
          </div>
        `;

    const meleeHtml =
      meleeVal !== null
        ? `
          <button
            type="button"
            class="ds-stat-tile ds-stat-btn"
            data-prefill-action="melee:${meleeVal}"
            title="Send to Dice & Log — Pre-fill Action 2D6 (${formatSignedInt(
              meleeVal
            )} DICE)"
          >
            <span class="ds-stat-lbl">Melee</span>
            <strong>${formatSignedInt(meleeVal)}D</strong>
          </button>
        `
        : `
          <div class="ds-stat-tile ds-stat-na" title="No Melee Attack characteristic">
            <span class="ds-stat-lbl">Melee</span>
            <strong>—</strong>
          </div>
        `;

    const armourHtml = `
      <button
        type="button"
        class="ds-stat-tile ds-stat-btn ds-armour-btn"
        data-prefill-armour="${armourVal}"
        title="Send to Dice & Log — Pre-fill Injury / Bloodbath Target Armour (${armourVal})"
      >
        <span class="ds-stat-lbl">Armour</span>
        <strong>${armourVal}</strong>
      </button>
    `;

    const combatProfileHtml = `
      <div class="ds-combat-block" data-ds-section="combat-profile">
        <div class="ds-combat-head">
          <span class="field-label no-margin">Combat Profile</span>
          <span class="ds-combat-hint">Click stat → Dice</span>
        </div>
        <div class="ds-stats-grid">
          <div class="ds-stat-tile" id="ui-ds-move-tile" title="${escapeHtml(
            moveTileTooltip
          )}">
            <span class="ds-stat-lbl">Move</span>
            <strong id="ui-ds-move-val">${effectiveMoveVal}"${
      effectiveFly ? " FLY" : ""
    }</strong>
          </div>
          ${rangedHtml}
          ${meleeHtml}
          ${armourHtml}
        </div>
      </div>
    `;

    // 2. Play-Mode Grouped Collapsible Battlekit (N) Section
    const mergedArm = resolveMergedFactionArmouryEntries(catalog, effectiveFid);
    const armById = new Map(mergedArm.map((a) => [a.itemId.toLowerCase(), a]));
    const isRefereeOverride = Boolean(state.activeActivation?.refereeOverride);
    const hideTopEditKitBtn = state.matchConfig != null && !isRefereeOverride;

    const bucketedRows = new Map<PlayModeBattlekitBucket, string[]>();
    for (const b of PLAY_MODE_BATTLEKIT_ORDER) bucketedRows.set(b, []);

    for (const ref of equipment) {
      const det = resolveEquipmentDetails(catalog, ref);
      const effEq = resolveEffectiveEquipmentProfile(
        catalog,
        effectiveFid,
        profile,
        ref.id,
        armById.get(ref.id.trim().toLowerCase()),
        ref.name
      );
      const unscripted = findUnscriptedNotice(ref.id, ref.name);
      const countBadge =
        (ref.count ?? 1) > 1
          ? `<span class="ds-count-badge" title="Carrying ${ref.count} copies">×${ref.count}</span>`
          : "";
      let slotBadgeHtml = "";
      let slotBadgeLabel = "";
      if (det.rangeLabel) {
        slotBadgeLabel = det.rangeLabel;
        slotBadgeHtml = `<span class="ds-range-pill">${escapeHtml(
          det.rangeLabel
        )}</span>`;
      } else if (
        det.category === "armour" ||
        det.category === "shield" ||
        /\b(armour|armor|shield)\b/i.test(det.name)
      ) {
        slotBadgeLabel =
          det.category === "shield" || /\bshield\b/i.test(det.name)
            ? "Shield"
            : "Armour";
        slotBadgeHtml = `<span class="ds-slot-pill ds-slot-armour">${slotBadgeLabel}</span>`;
      } else {
        slotBadgeLabel = "Gear";
        slotBadgeHtml = `<span class="ds-slot-pill ds-slot-gear">Gear</span>`;
      }
      const auraBadge = det.aura
        ? `<span class="ds-aura-badge">◎ ${det.aura.radiusInches}"</span>`
        : "";
      const actionGrant = resolveEquipmentActionGrant(ref.id, det.name);
      const actionGrantBadge = actionGrant
        ? `<span class="ds-grant-pill tone-${actionGrant.tone}" data-ds-gear-grant="${escapeHtml(
            actionGrant.pillLabel
          )}" title="${escapeHtml(actionGrant.tooltip)}">${escapeHtml(
            actionGrant.pillLabel
          )}</span>`
        : "";
      const rawModifiers = effEq?.modifiers?.length
        ? effEq.modifiers
        : det.modifiers;
      const slotUpper = slotBadgeLabel.toUpperCase();
      const seenMods = new Set<string>();
      const dedupedMods: string[] = [];
      for (const m of rawModifiers) {
        const trimmed = stripTrailingArtistInitialToken(m);
        if (!trimmed) continue;
        const up = trimmed.toUpperCase();
        if (up === slotUpper) continue;
        if (slotUpper === "ARMOUR" && (up === "ARMOUR" || up === "ARMOR")) continue;
        if (slotUpper === "SHIELD" && up === "SHIELD") continue;
        if (slotUpper === "GEAR" && (up === "GEAR" || up === "EQUIPMENT")) continue;
        if (seenMods.has(up)) continue;
        seenMods.add(up);
        dedupedMods.push(trimmed);
      }
      const modPills = dedupedMods
        .map(
          (m) =>
            `<span class="ds-mod-pill" title="${escapeHtml(
              resolveKeywordGlossaryTooltip(m)
            )}">${escapeHtml(m)}</span>`
        )
        .join("");
      const unscriptedMini = unscripted
        ? unscripted.isBookkeepingOnly
          ? `<span class="ds-mod-pill ds-bookkeeping-badge" title="${escapeHtml(
              unscripted.descriptor
            )}">📋 Campaign</span>`
          : `<span class="unscripted-pill ds-mini-unscripted ds-row-v01-badge" title="${escapeHtml(
              `${unscripted.descriptor} — ${unscripted.quip}`
            )}">⚠ v0.1</span>`
        : "";
      const rulesBody =
        det.rulesText ||
        "Standard battlekit equipment (no additional special rules text).";

      const rowHtml = `
        <div class="ds-item-card ds-kit-row" data-ds-expandable>
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            ${countBadge}
            ${slotBadgeHtml}
            ${actionGrantBadge}
            ${auraBadge}
            ${modPills}
            ${unscriptedMini}
          </button>
          <div class="ds-item-rules hidden">${escapeHtml(
            rulesBody
          )}${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `;
      const bucket = classifyPlayModeBattlekitBucket(det);
      bucketedRows.get(bucket)!.push(rowHtml);
    }

    const eqRowsHtml =
      equipment.length === 0
        ? `<div class="rs-micro-hint ds-empty-inline">No Battlekit equipped.</div>`
        : PLAY_MODE_BATTLEKIT_ORDER.filter(
            (b) => (bucketedRows.get(b)?.length ?? 0) > 0
          )
            .map(
              (b) => `
                <div class="ds-kit-group" data-ds-kit-group="${escapeHtml(b)}">
                  <div class="ds-kit-group-head">${escapeHtml(b)}</div>
                  ${bucketedRows.get(b)!.join("")}
                </div>
              `
            )
            .join("");

    const battlekitHtml = `
      <div class="ds-section-block ds-battlekit-block" data-ds-section="battlekit" data-open="${
        this.battlekitDrawerOpen ? "true" : "false"
      }">
        <div class="ds-section-bar">
          <button
            type="button"
            id="ui-ds-battlekit-toggle"
            class="ds-section-collapse-btn"
            aria-expanded="${this.battlekitDrawerOpen ? "true" : "false"}"
          >
            <span class="ds-section-chev" id="ui-ds-battlekit-chev">${
              this.battlekitDrawerOpen ? "▾" : "▸"
            }</span>
            <span class="field-label no-margin">Battlekit (${equipment.length})</span>
          </button>
          <button
            type="button"
            id="ui-ds-edit-kit-btn"
            class="mini-btn ds-edit-kit-btn${hideTopEditKitBtn ? " hidden" : ""}"
            data-ds-edit-kit
            title="Expand Sandbox & Armoury Editor to edit weapons, armour, and upgrades"
          >
            ✎ Edit Kit
          </button>
        </div>
        <div id="ui-ds-battlekit-body" class="ds-items-stack ds-battlekit-list${
          this.battlekitDrawerOpen ? "" : " hidden"
        }">${eqRowsHtml}</div>
      </div>
    `;

    // 3. Individual Expandable Rows for Abilities & Goetic vs. Collapsible 📋 Campaign (K)
    const abilityRows: string[] = [];
    const campaignRows: string[] = [];
    const pushFeatureRow = (rowHtml: string, notice?: UnscriptedNotice): void => {
      if (notice?.isBookkeepingOnly) {
        campaignRows.push(rowHtml);
      } else {
        abilityRows.push(rowHtml);
      }
    };

    const renderV01Badge = (notice?: UnscriptedNotice): string =>
      notice
        ? notice.isBookkeepingOnly
          ? `<span class="ds-mod-pill ds-bookkeeping-badge" title="${escapeHtml(
              notice.descriptor
            )}">📋 Campaign</span>`
          : `<span class="unscripted-pill ds-mini-unscripted ds-row-v01-badge" title="${escapeHtml(
              `${notice.descriptor} — ${notice.quip}`
            )}">⚠ v0.1</span>`
        : "";

    const subfactionGrantedAbilities = listSubfactionGrantedUnitAbilities(
      state,
      catalog,
      profile
    );
    const replacedAbilityIds = new Set<string>();
    const replacedAbilityNames = new Set<string>();
    for (const granted of subfactionGrantedAbilities) {
      for (const rid of granted.replacesIds ?? []) {
        replacedAbilityIds.add(rid.trim().toLowerCase());
      }
      for (const rname of granted.replacesNames ?? []) {
        replacedAbilityNames.add(normalizeRuleDedupeKey(rname));
      }
    }
    const hideUndeadFortitude = shouldHideUndeadFortitude(profile, catalog);
    const renderedAbilityKeys = new Set<string>();

    for (const ref of abilities) {
      if (isDummyGoeticPowerPlaceholder(ref)) continue;
      const lowId = ref.id.trim().toLowerCase();
      const normKey = normalizeRuleDedupeKey(ref.name);
      if (
        hideUndeadFortitude &&
        (lowId === "ab_undeadfortitude" || normKey === "undeadfortitude")
      ) {
        continue;
      }
      if (
        replacedAbilityIds.has(lowId) ||
        (normKey && replacedAbilityNames.has(normKey))
      ) {
        continue;
      }
      renderedAbilityKeys.add(lowId);
      if (normKey) renderedAbilityKeys.add(normKey);
      const unscripted = findUnscriptedNotice(ref.id, ref.name);
      const det = resolveRuleEntryDetails(catalog, "abilities", ref);
      const auraBadge = det.aura
        ? `<span class="ds-aura-badge">◎ ${det.aura.radiusInches}" ${escapeHtml(
            det.aura.label
          )}</span>`
        : "";
      const summaryText = det.rulesText || "Special unit ability.";
      pushFeatureRow(`
        <div class="ds-item-card ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            ${auraBadge}
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `, unscripted);
    }

    for (const granted of subfactionGrantedAbilities) {
      const lowId = granted.id.trim().toLowerCase();
      const normKey = normalizeRuleDedupeKey(granted.name);
      if (
        renderedAbilityKeys.has(lowId) ||
        (normKey && renderedAbilityKeys.has(normKey))
      ) {
        continue;
      }
      renderedAbilityKeys.add(lowId);
      if (normKey) renderedAbilityKeys.add(normKey);
      const syntheticNotice: UnscriptedNotice | undefined = granted.scripted
        ? undefined
        : {
            id: granted.id,
            label: granted.name,
            category: "faction_mechanic",
            bucket: effectiveFid?.includes("blackgrail") ? "black_grail" : "court",
            descriptor:
              granted.unscriptedNote ||
              "Partial or unscripted subfaction ability — track manually in v0.1.",
            banner: "Tracked manually in v0.1.",
            quip: "Enforce this rule at the table while v0.1 stays transparent.",
            isBookkeepingOnly: false,
          };
      const catalogUnscripted = granted.scripted
        ? undefined
        : findUnscriptedNotice(granted.id, granted.name) ?? syntheticNotice;
      abilityRows.push(`
        <div class="ds-item-card ds-slim-row ${
          catalogUnscripted && !catalogUnscripted.isBookkeepingOnly
            ? "ds-item-unscripted"
            : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(granted.id)}" data-ds-subfaction-ability="true">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              granted.name
            )}">${escapeHtml(granted.name)}</strong>
            ${renderV01Badge(catalogUnscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            granted.rulesText
          )}</div>${renderUnscriptedNoteHtml(catalogUnscripted)}</div>
        </div>
      `);
    }

    for (const ref of upgrades) {
      if (isDummyGoeticPowerPlaceholder(ref)) continue;
      const unscripted = findUnscriptedNotice(ref.id, ref.name);
      const det = resolveRuleEntryDetails(catalog, "upgrades", ref);
      const isGoetic =
        ref.id.toLowerCase().includes("goetic") ||
        unscripted?.category === "court_sin_spell";
      const tagLabel = isGoetic ? "GOETIC" : "UPGRADE";
      const auraBadge = det.aura
        ? `<span class="ds-aura-badge">◎ ${det.aura.radiusInches}" ${escapeHtml(
            det.aura.label
          )}</span>`
        : "";
      const summaryText =
        det.rulesText ||
        (isGoetic ? "Goetic power / spell." : "Unit upgrade.");
      pushFeatureRow(`
        <div class="ds-item-card ds-item-upgrade ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            <span class="ds-upgrade-tag">${tagLabel}</span>
            ${auraBadge}
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `, unscripted);
    }

    for (const ref of advancements) {
      const unscripted = findUnscriptedNotice(ref.id, ref.name);
      const det = resolveRuleEntryDetails(catalog, "advancements", ref);
      const summaryText = det.rulesText || "Campaign advancement skill.";
      pushFeatureRow(`
        <div class="ds-item-card ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            <span class="ds-adv-tag">SKILL</span>
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `, unscripted);
    }

    for (const ref of injuries) {
      const unscripted = findUnscriptedNotice(ref.id, ref.name);
      const det = resolveRuleEntryDetails(catalog, "injuries", ref);
      const summaryText =
        det.rulesText || "Campaign trauma / permanent battle scar.";
      pushFeatureRow(`
        <div class="ds-item-card ds-item-injury ds-slim-row ${
          unscripted && !unscripted.isBookkeepingOnly ? "ds-item-unscripted" : ""
        }" data-ds-expandable data-ds-row-id="${escapeHtml(ref.id)}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              det.name
            )}">${escapeHtml(det.name)}</strong>
            <span class="ds-injury-tag">SCAR</span>
            ${renderV01Badge(unscripted)}
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            summaryText
          )}</div>${renderUnscriptedNoteHtml(unscripted)}</div>
        </div>
      `, unscripted);
    }

    const inheritedWarbandRules = resolveUnitInheritedWarbandRules(
      state,
      catalog,
      profile
    );
    for (const wbRule of inheritedWarbandRules) {
      abilityRows.push(`
        <div class="ds-item-card ds-item-warband ds-slim-row" data-ds-expandable data-ds-row-id="${escapeHtml(
          wbRule.id
        )}">
          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">
            <span class="ds-chevron">▸</span>
            <strong class="ds-item-name" title="${escapeHtml(
              `${wbRule.name} (${wbRule.sourceFactionName})`
            )}">${escapeHtml(wbRule.name)}</strong>
            <span class="ds-warband-tag" title="Inherited from ${escapeHtml(
              wbRule.sourceFactionName
            )}">Warband</span>
          </button>
          <div class="ds-item-rules hidden"><div class="ds-rule-summary">${escapeHtml(
            wbRule.rulesText
          )}</div></div>
        </div>
      `);
    }

    const abilitiesHtml =
      abilityRows.length > 0
        ? `
          <div class="ds-section-block ds-abilities-block" data-ds-section="abilities">
            <div class="ds-section-bar">
              <span class="field-label no-margin">Abilities &amp; Goetic</span>
            </div>
            <div class="ds-items-stack">${abilityRows.join("")}</div>
          </div>
        `
        : "";

    const campaignHtml =
      campaignRows.length > 0
        ? `
          <div class="ds-section-block ds-campaign-drawer" data-ds-section="campaign" data-open="${
            this.campaignDrawerOpen ? "true" : "false"
          }">
            <div class="ds-section-bar">
              <button
                type="button"
                id="ui-ds-campaign-toggle"
                class="ds-section-collapse-btn"
                aria-expanded="${this.campaignDrawerOpen ? "true" : "false"}"
              >
                <span class="ds-section-chev" id="ui-ds-campaign-chev">${
                  this.campaignDrawerOpen ? "▾" : "▸"
                }</span>
                <span class="field-label no-margin">📋 Campaign (${campaignRows.length})</span>
              </button>
            </div>
            <div id="ui-ds-campaign-body" class="ds-items-stack${
              this.campaignDrawerOpen ? "" : " hidden"
            }">${campaignRows.join("")}</div>
          </div>
        `
        : "";

    // 4. Above-the-Fold Keywords & Survivability Block (Live 🛡 TOUGH + Two Strictly Deduplicated Tiers)
    const keywordRules: { name: string; rulesText: string }[] = [];
    const catModelForGoetic = resolveCatalogModel(catalog, profile.modelId);
    const hasGoeticUnitTag =
      unitHasAnyGoeticPower(profile, catalog) ||
      (catModelForGoetic?.goeticSlots ?? 0) > 0;

    const uNow = state.units[profile.id] ?? null;
    const toughRes = resolveUnitToughStatus(
      state,
      catalog,
      effectiveFid,
      profile,
      uNow
    );
    const effectiveUnitKws = resolveEffectiveUnitKeywords(
      state,
      catalog,
      effectiveFid,
      profile
    );

    const combatTierChips: string[] = [];
    const taxonomyTierChips: string[] = [];
    const seenKwKeys = new Set<string>();

    // Live 🛡 TOUGH pill sits first in the Combat/Survivability tier
    if (toughRes.status !== "none") {
      seenKwKeys.add("TOUGH");
      const toughIdx = keywordRules.length;
      const toughSourceNote =
        toughRes.sources.length > 0 ? ` (${toughRes.sources.join(", ")})` : "";
      const toughRuleText =
        toughRes.status === "blocked"
          ? `${toughRes.blockerReason ?? "TOUGH is blocked on this model."}${toughSourceNote}`
          : toughRes.status === "spent"
          ? `TOUGH save already spent this game${toughSourceNote}. The model still retains the TOUGH Keyword for rules such as Mubarizun and Infernal Challenge.`
          : `First Out of Action result on the Injury Table is treated as Down instead${toughSourceNote}.`;
      keywordRules.push({
        name:
          toughRes.status === "spent"
            ? "🛡 TOUGH (SPENT)"
            : toughRes.status === "blocked"
            ? "🛡 TOUGH (BLOCKED)"
            : "🛡 TOUGH",
        rulesText: toughRuleText,
      });
      const toughLabel =
        toughRes.status === "spent"
          ? "🛡 TOUGH (SPENT)"
          : toughRes.status === "blocked"
          ? "🛡 TOUGH (BLOCKED)"
          : "🛡 TOUGH";
      combatTierChips.push(
        `<button type="button" id="ui-ds-tough-pill" class="ds-tough-pill is-${
          toughRes.status
        }" data-tough-state="${toughRes.status}" data-ds-kw="${toughIdx}" title="${escapeHtml(
          toughRuleText
        )}">${escapeHtml(toughLabel)}</button>`
      );
    }

    // Collect merged, cleaned unit keywords (zero AMMUNITION leaks, stripped PDF artist initials)
    const mergedUnitKwLabels: Array<{ raw: string; ref?: UnitLoadoutEntryRef }> =
      [];
    for (const ref of keywordRefs) {
      mergedUnitKwLabels.push({ raw: ref.name, ref });
    }
    for (const effKw of effectiveUnitKws) {
      mergedUnitKwLabels.push({ raw: effKw });
    }
    // Implied combat immunities: STRONG -> NEGATE HEAVY, DEMONIC -> NEGATE FIRE
    if (effectiveUnitKws.has("STRONG") && !effectiveUnitKws.has("NEGATE HEAVY")) {
      mergedUnitKwLabels.push({ raw: "NEGATE HEAVY" });
    }
    if (effectiveUnitKws.has("DEMONIC") && !effectiveUnitKws.has("NEGATE FIRE")) {
      mergedUnitKwLabels.push({ raw: "NEGATE FIRE" });
    }

    for (const item of mergedUnitKwLabels) {
      const cleaned = stripTrailingArtistInitialToken(item.raw);
      if (!cleaned) continue;
      if (isAmmunitionModifierKeyword(cleaned)) continue;
      const upper = cleaned.toUpperCase();
      if (seenKwKeys.has(upper)) continue;
      seenKwKeys.add(upper);

      const det = item.ref
        ? resolveRuleEntryDetails(catalog, "keywords", {
            ...item.ref,
            name: cleaned,
          })
        : resolveRuleEntryDetails(
            catalog,
            "keywords",
            resolveKeywordRefFromLabel(catalog, cleaned)
          );
      const displayName = stripTrailingArtistInitialToken(det.name || cleaned);
      const glossaryTip = resolveKeywordGlossaryTooltip(displayName);
      const idx = keywordRules.length;
      keywordRules.push({
        name: displayName,
        rulesText: det.rulesText || glossaryTip,
      });

      const isTaxonomy = TAXONOMY_UNIT_KEYWORDS.has(upper);
      const unscriptedTip = UNSCRIPTED_UNIT_EFFECT_KEYWORDS[upper];
      const v01Span = unscriptedTip
        ? `<span class="ds-kw-v01-tag" title="${escapeHtml(
            unscriptedTip
          )}">⚠ v0.1</span>`
        : "";
      const chipHtml = `<button type="button" class="ds-kw-chip ${
        isTaxonomy ? "is-taxonomy" : "is-combat"
      }" data-ds-kw="${idx}" data-ds-kw-tier="${
        isTaxonomy ? "taxonomy" : "combat"
      }" title="${escapeHtml(glossaryTip)}">${escapeHtml(
        displayName
      )}${v01Span}</button>`;
      if (isTaxonomy) {
        taxonomyTierChips.push(chipHtml);
      } else {
        combatTierChips.push(chipHtml);
      }
    }

    if (hasGoeticUnitTag && !seenKwKeys.has("✦ GOETIC")) {
      seenKwKeys.add("✦ GOETIC");
      const goeticIdx = keywordRules.length;
      const slotNote =
        (catModelForGoetic?.goeticSlots ?? 0) > 0
          ? ` (up to ${catModelForGoetic!.goeticSlots} purchasable Goetic Power slots)`
          : "";
      keywordRules.push({
        name: "✦ GOETIC",
        rulesText: `This model wields Goetic Powers / Spells${slotNote}, spending SIN MARKERS from eligible friendly DEMONIC models to cast spells.`,
      });
      taxonomyTierChips.push(
        `<button type="button" class="ds-kw-chip ds-kw-goetic is-taxonomy" data-ds-kw="${goeticIdx}" data-ds-kw-tier="taxonomy" data-ds-goetic-tag="true" title="Unit wields Goetic Powers / Spells">✦ GOETIC</button>`
      );
    }

    let keywordsHtml = "";
    if (combatTierChips.length > 0 || taxonomyTierChips.length > 0) {
      keywordsHtml = `
        <div class="ds-section-block ds-keywords-block" data-ds-section="keywords">
          <div class="ds-section-bar">
            <span class="field-label no-margin">Keywords &amp; Survivability</span>
          </div>
          ${
            combatTierChips.length > 0
              ? `<div class="chip-wrap ds-kw-wrap ds-kw-tier-combat">${combatTierChips.join(
                  ""
                )}</div>`
              : ""
          }
          ${
            taxonomyTierChips.length > 0
              ? `<div class="chip-wrap ds-kw-wrap ds-kw-tier-taxonomy">${taxonomyTierChips.join(
                  ""
                )}</div>`
              : ""
          }
          <div id="ui-ds-kw-drawer" class="ds-kw-drawer hidden"></div>
        </div>
      `;
    }

    return {
      combatProfileHtml,
      battlekitHtml,
      abilitiesHtml,
      campaignHtml,
      keywordsHtml,
      keywordRules,
    };
  }

  private buildUnitInspectorDOM(unitId: string, isDeployed = true): void {
    const ruleset = this.store.getRuleset();
    const profile = this.store.findUnitProfile(unitId);

    const quickZPillsHtml = QUICK_Z_PILLS.map(
      (zVal) =>
        `<button type="button" class="mini-chip" data-unit-quick-z="${zVal}">${formatSignedInches(
          zVal
        )}</button>`
    ).join("");

    // Inline compact marker pills (Blood, Bless, conditional Sin & Infection)
    const inlineMarkersHtml = ruleset.markerTypes
      .map((m) => {
        const shortLbl = INLINE_MARKER_SHORT_LABELS[m.id] ?? m.label;
        const isFactionConditional = m.id === "sin" || m.id === "infection";
        return `
          <div
            class="ds-inline-marker ${isFactionConditional ? "hidden" : ""}"
            data-inline-marker="${escapeHtml(m.id)}"
            title="${escapeHtml(m.label)} Markers"
          >
            <span class="marker-dot" style="background:${escapeHtml(m.color)}"></span>
            <span class="ds-im-name">${escapeHtml(shortLbl)}</span>
            <div class="stepper-inline">
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:-1">−</button>
              <strong class="marker-val" data-marker-val="${escapeHtml(
                m.id
              )}">0</strong>
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:1">+</button>
            </div>
          </div>
        `;
      })
      .join("");

    // Hidden 0-count faction markers accessible inside `+ Flags ▾` drawer
    const drawerFactionMarkersHtml = ruleset.markerTypes
      .filter((m) => m.id === "sin" || m.id === "infection")
      .map(
        (m) => `
          <div class="marker-stepper-row" data-drawer-marker="${escapeHtml(
            m.id
          )}">
            <span class="marker-dot" style="background:${escapeHtml(m.color)}"></span>
            <span class="marker-name">${escapeHtml(m.label)}</span>
            <div class="stepper-inline">
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:-1">−</button>
              <strong class="marker-val" data-marker-val="${escapeHtml(
                m.id
              )}">0</strong>
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:1">+</button>
            </div>
          </div>
        `
      )
      .join("");

    const flagChipsHtml = ruleset.statusFlags
      .map(
        (f) => `
          <button type="button" class="flag-chip" data-flag-toggle="${escapeHtml(
            f.id
          )}">
            ${escapeHtml(formatStatusFlagPillLabel(f, true))}
          </button>
        `
      )
      .join("");

    const datasheet = profile
      ? this.buildUnitDatasheetParts(profile)
      : {
          combatProfileHtml: "",
          battlekitHtml: "",
          abilitiesHtml: "",
          campaignHtml: "",
          keywordsHtml: "",
          keywordRules: [],
        };

    const markersAndStatusHtml = isDeployed
      ? `
        <div class="ds-markers-status-block" data-ds-section="markers-status">
          <div class="ds-inline-markers" id="ui-unit-inline-markers">${inlineMarkersHtml}</div>
          <div class="ds-status-strip" id="ui-unit-status-strip">
            <div class="ds-active-flags-wrap" id="ui-unit-active-flags"></div>
            <button
              type="button"
              id="ui-unit-flags-toggle"
              class="mini-chip ds-flags-toggle-btn"
              aria-expanded="${this.flagsDrawerOpen ? "true" : "false"}"
              title="Toggle full status flags and faction markers"
            >
              ${this.flagsDrawerOpen ? "+ Flags ▴" : "+ Flags ▾"}
            </button>
          </div>
          <div
            id="ui-unit-flags-drawer"
            class="ds-flags-drawer ${this.flagsDrawerOpen ? "" : "hidden"}"
          >
            <div id="ui-unit-drawer-markers-wrap" class="ds-drawer-markers-wrap">
              <div class="field-label">Faction Markers</div>
              <div class="markers-grid">${drawerFactionMarkersHtml}</div>
            </div>
            <div class="field-label">Status Flags</div>
            <div class="chip-wrap">${flagChipsHtml}</div>
          </div>
          <div id="ui-unit-carried-wrap" class="hidden"></div>
        </div>
      `
      : "";

    const elevationControlsHtml = isDeployed
      ? `
        <div class="rs-sandbox-subblock">
          <div class="field-label">Elevation Z (Unrestricted)</div>
          <div class="z-control-row">
            <button type="button" id="ui-unit-z-dec" class="step-btn wide-step">−0.5"</button>
            <input type="number" id="ui-unit-z" class="field-input compact-input text-center" step="0.25" min="-24" max="36" />
            <button type="button" id="ui-unit-z-inc" class="step-btn wide-step">+0.5"</button>
          </div>
          <div class="chip-wrap">${quickZPillsHtml}</div>
          <button type="button" id="ui-unit-snap-z" class="action-btn secondary-btn compact-btn full-width">
            ⬇ Snap z to Terrain
          </button>
        </div>
      `
      : "";

    const sandboxFieldsHtml = `
      <div class="grid-2col align-center-row">
        <div>
          <label class="field-label" for="ui-unit-move">Move (in)</label>
          <input type="number" id="ui-unit-move" class="field-input compact-input" min="0" max="48" step="0.5" />
        </div>
        <label class="checkbox-row fly-checkbox">
          <input type="checkbox" id="ui-unit-fly" />
          <span>Fly</span>
        </label>
      </div>

      <div class="grid-2col align-center-row">
        <div>
          <label class="field-label" for="ui-unit-sil">Silhouette (in)</label>
          <input type="number" id="ui-unit-sil" class="field-input compact-input" min="0.25" max="24" step="0.25" />
        </div>
        <div class="eff-height-box" id="ui-unit-eff-height">Eff: 1.5"</div>
      </div>

      <div>
        <label class="field-label" for="ui-unit-auras">Base-Edge Auras (in, comma-sep)</label>
        <input type="text" id="ui-unit-auras" class="field-input compact-input" placeholder="e.g. 6, 8" />
      </div>
      ${
        isDeployed
          ? `
        <div>
          <label class="field-label" for="ui-unit-notes">Unit Notes</label>
          <input type="text" id="ui-unit-notes" class="field-input compact-input" maxlength="140" placeholder="Equipment / status note..." />
        </div>
      `
          : ""
      }
    `;

    const drawerIsOpen = this.sandboxDrawerOpen;

    this.inspectorBodyEl.innerHTML = `
      <!-- 1. COMPACT IDENTITY HEADER -->
      <div class="ds-id-header" data-ds-section="identity">
        <div class="ds-id-top">
          <span class="ds-code-pill" id="ui-ds-code">[${escapeHtml(
            profile?.code ?? ""
          )}]</span>
          <strong class="ds-unit-name" id="ui-ds-name" title="${escapeHtml(
            profile?.name ?? ""
          )}">${escapeHtml(profile?.name ?? "")}</strong>
          <div class="ds-id-badges" id="ui-ds-badges"></div>
        </div>
        <div class="rs-submeta ds-subtitle" id="ui-unit-submeta"></div>
        <div id="ui-unit-acting-context" class="rs-acting-context hidden"></div>
        ${
          isDeployed
            ? `<div id="ui-unit-melee-prox" class="ds-engaged-strip hidden"></div>`
            : ""
        }
      </div>

      <!-- 2. 4-TILE CLICKABLE COMBAT PROFILE GRID -->
      ${datasheet.combatProfileHtml}

      <!-- 3. INLINE MARKERS + ACTIVE STATUS & + FLAGS STRIP -->
      ${markersAndStatusHtml}

      <!-- 4. ABOVE-THE-FOLD KEYWORDS & SURVIVABILITY (LIVE 🛡 TOUGH + TIERED PILLS) -->
      ${datasheet.keywordsHtml}

      <!-- 5. PLAY-MODE GROUPED COLLAPSIBLE BATTLEKIT (N) -->
      ${datasheet.battlekitHtml}

      <!-- 6. ACTIVE ABILITIES & GOETIC + COLLAPSIBLE 📋 CAMPAIGN (K) -->
      ${datasheet.abilitiesHtml}
      ${datasheet.campaignHtml}

      <!-- 6. COLLAPSIBLE BOTTOM SANDBOX & ARMOURY EDITOR DRAWER -->
      <section
        id="ui-sandbox-drawer"
        class="rs-sandbox-drawer ${drawerIsOpen ? "is-open" : ""}"
        data-sandbox-drawer
        data-open="${drawerIsOpen ? "true" : "false"}"
      >
        <button
          type="button"
          id="ui-sandbox-drawer-toggle"
          class="rs-sandbox-drawer-toggle"
          aria-expanded="${drawerIsOpen ? "true" : "false"}"
        >
          <span class="rs-sandbox-drawer-title">🔧 Sandbox &amp; Armoury Editor</span>
          <span class="rs-sandbox-drawer-chev">${drawerIsOpen ? "▾" : "▸"}</span>
        </button>
        <div
          id="ui-sandbox-drawer-body"
          class="rs-sandbox-drawer-body ${drawerIsOpen ? "" : "hidden"}"
        >
          <div class="grid-code-name">
            <div>
              <label class="field-label" for="ui-unit-code">Code</label>
              <input type="text" id="ui-unit-code" class="field-input compact-input" maxlength="8" />
            </div>
            <div>
              <label class="field-label" for="ui-unit-name">Name</label>
              <input type="text" id="ui-unit-name" class="field-input compact-input" maxlength="180" />
            </div>
          </div>

          ${elevationControlsHtml}

          <div id="ui-unit-loadout-editor-mount"></div>

          <details class="collapsible-sub rs-sandbox-profile-details">
            <summary>Sandbox Profile &amp; Notes</summary>
            <div class="sub-body">${sandboxFieldsHtml}</div>
          </details>
        </div>
      </section>
    `;

    const codeIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-code"
    )!;
    const nameIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-name"
    )!;
    const moveIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-move"
    )!;
    const flyIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-fly"
    )!;
    const silIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-sil"
    )!;
    const aurasIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-auras"
    )!;
    const zIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-z");
    const notesIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-notes"
    );

    for (const el of [codeIn, nameIn, moveIn, silIn, aurasIn, zIn, notesIn]) {
      if (el) bindBlurOnEnter(el);
    }

    codeIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, { code: codeIn.value });
    });
    nameIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, { name: nameIn.value });
    });
    moveIn.addEventListener("change", () => {
      const val = Number.parseFloat(moveIn.value);
      if (Number.isFinite(val)) {
        this.store.updateUnitProfile(unitId, { move: val });
      }
    });
    flyIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, { fly: flyIn.checked });
    });
    silIn.addEventListener("change", () => {
      const val = Number.parseFloat(silIn.value);
      if (Number.isFinite(val) && val > 0) {
        this.store.updateUnitProfile(unitId, { silhouetteHeight: val });
      }
    });
    aurasIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, {
        auras: parseAuraRadiiInput(aurasIn.value),
      });
    });

    zIn?.addEventListener("change", () => {
      const val = Number.parseFloat(zIn.value);
      if (Number.isFinite(val)) {
        this.store.updateUnitState(unitId, { z: val });
      }
    });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-unit-z-dec")
      ?.addEventListener("click", () => {
        const cur = this.store.getState().units[unitId]?.z ?? 0;
        this.store.updateUnitState(unitId, { z: cur - 0.5 });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-unit-z-inc")
      ?.addEventListener("click", () => {
        const cur = this.store.getState().units[unitId]?.z ?? 0;
        this.store.updateUnitState(unitId, { z: cur + 0.5 });
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-unit-quick-z]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const zVal = Number.parseFloat(btn.dataset.unitQuickZ ?? "0");
          if (Number.isFinite(zVal)) {
            this.store.updateUnitState(unitId, { z: zVal });
          }
        });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-unit-snap-z")
      ?.addEventListener("click", () => {
        this.store.snapUnitZToTerrain(unitId);
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-marker-delta]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [mId, dStr] = (btn.dataset.markerDelta ?? "").split(":");
          const delta = Number(dStr);
          if (mId && Number.isFinite(delta)) {
            this.store.adjustUnitMarker(unitId, mId, delta);
          }
        });
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-flag-toggle]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const fId = btn.dataset.flagToggle;
          if (fId) {
            this.store.toggleUnitFlag(unitId, fId);
            if (fId === "millstone_freed") {
              this.syncActiveActivationMoveAllowancesForUnit(unitId);
            }
          }
        });
      });

    // `+ Flags ▾` drawer toggle
    const flagsToggleBtn = this.inspectorBodyEl.querySelector<HTMLButtonElement>(
      "#ui-unit-flags-toggle"
    );
    const flagsDrawerEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-flags-drawer"
    );
    flagsToggleBtn?.addEventListener("click", () => {
      this.flagsDrawerOpen = !this.flagsDrawerOpen;
      flagsDrawerEl?.classList.toggle("hidden", !this.flagsDrawerOpen);
      flagsToggleBtn.textContent = this.flagsDrawerOpen
        ? "+ Flags ▴"
        : "+ Flags ▾";
      flagsToggleBtn.setAttribute(
        "aria-expanded",
        this.flagsDrawerOpen ? "true" : "false"
      );
    });

    notesIn?.addEventListener("change", () => {
      this.store.updateUnitState(unitId, { notes: notesIn.value });
    });

    // 1-Click Dice & Log Pre-Fill handlers (no auto-roll)
    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-prefill-action]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [kind, rawMod] = (btn.dataset.prefillAction ?? "").split(":");
          const modVal = Number(rawMod);
          if (!Number.isFinite(modVal)) return;
          this.diceMode = "action";
          this.diceMod = clampInt(modVal, MIN_DICE_MOD, MAX_DICE_MOD);
          this.syncDiceTray();
          this.flashAndRevealDiceTray();
          const curProfile = this.store.findUnitProfile(unitId);
          const statName = kind === "ranged" ? "Ranged" : "Melee";
          this.callbacks.onToast(
            `Pre-filled Action 2D6 (${formatSignedInt(
              this.diceMod
            )} DICE) from [${curProfile?.code ?? ""}] ${statName}.`,
            "info"
          );
        });
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-prefill-armour]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const armVal = Number(btn.dataset.prefillArmour ?? "0");
          if (!Number.isFinite(armVal)) return;
          if (this.diceMode === "action") {
            this.diceMode = "injury";
          }
          this.armourMod = clampArmourMod(
            armVal,
            this.store.getRuleset().dice
          );
          this.syncDiceTray();
          this.flashAndRevealDiceTray();
          const curProfile = this.store.findUnitProfile(unitId);
          const modeLabel =
            this.diceMode === "bloodbath" ? "Bloodbath 3D6" : "Injury 2D6";
          this.callbacks.onToast(
            `Pre-filled ${modeLabel} (Target Armour ${this.armourMod}) from [${
              curProfile?.code ?? ""
            }].`,
            "info"
          );
        });
      });

    // Collapsible `🔧 Sandbox & Armoury Editor` toggle + `✎ Edit Kit` jump button
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-sandbox-drawer-toggle")
      ?.addEventListener("click", () => {
        this.applySandboxDrawerOpenState(unitId, !this.sandboxDrawerOpen);
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-ds-edit-kit-btn")
      ?.addEventListener("click", () => {
        this.loadoutUiState.isOpen = true;
        this.applySandboxDrawerOpenState(unitId, true, {
          scrollToLoadout: true,
        });
      });

    // Collapsible Battlekit (N) & 📋 Campaign (K) section toggles
    const battlekitToggleBtn =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>(
        "#ui-ds-battlekit-toggle"
      );
    const battlekitBodyEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-ds-battlekit-body"
    );
    const battlekitChevEl = this.inspectorBodyEl.querySelector<HTMLSpanElement>(
      "#ui-ds-battlekit-chev"
    );
    battlekitToggleBtn?.addEventListener("click", () => {
      this.battlekitDrawerOpen = !this.battlekitDrawerOpen;
      battlekitBodyEl?.classList.toggle("hidden", !this.battlekitDrawerOpen);
      battlekitToggleBtn.setAttribute(
        "aria-expanded",
        this.battlekitDrawerOpen ? "true" : "false"
      );
      if (battlekitChevEl) {
        battlekitChevEl.textContent = this.battlekitDrawerOpen ? "▾" : "▸";
      }
      const sec = battlekitToggleBtn.closest("[data-ds-section='battlekit']");
      sec?.setAttribute("data-open", this.battlekitDrawerOpen ? "true" : "false");
    });

    const campaignToggleBtn =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>(
        "#ui-ds-campaign-toggle"
      );
    const campaignBodyEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-ds-campaign-body"
    );
    const campaignChevEl = this.inspectorBodyEl.querySelector<HTMLSpanElement>(
      "#ui-ds-campaign-chev"
    );
    campaignToggleBtn?.addEventListener("click", () => {
      this.campaignDrawerOpen = !this.campaignDrawerOpen;
      campaignBodyEl?.classList.toggle("hidden", !this.campaignDrawerOpen);
      campaignToggleBtn.setAttribute(
        "aria-expanded",
        this.campaignDrawerOpen ? "true" : "false"
      );
      if (campaignChevEl) {
        campaignChevEl.textContent = this.campaignDrawerOpen ? "▾" : "▸";
      }
      const sec = campaignToggleBtn.closest("[data-ds-section='campaign']");
      sec?.setAttribute("data-open", this.campaignDrawerOpen ? "true" : "false");
    });

    // Mount Loadout Editor ONLY when Sandbox drawer is open (zero duplicate weapon list when collapsed!)
    if (this.sandboxDrawerOpen) {
      const loadoutMountEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
        "#ui-unit-loadout-editor-mount"
      );
      if (loadoutMountEl) {
        mountUnitLoadoutEditor(
          loadoutMountEl,
          this.store,
          unitId,
          this.loadoutUiState,
          (msg, tone) => this.callbacks.onToast(msg, tone)
        );
      }
    }

    // Datasheet expandable item drawers (Battlekit + all Abilities / Powers / Skills / Scars)
    this.inspectorBodyEl
      .querySelectorAll<HTMLDivElement>("[data-ds-expandable]")
      .forEach((card) => {
        const toggleBtn = card.querySelector<HTMLButtonElement>(
          ".ds-item-toggle"
        );
        const rulesEl = card.querySelector<HTMLDivElement>(".ds-item-rules");
        const chevEl = card.querySelector<HTMLSpanElement>(".ds-chevron");
        if (!toggleBtn || !rulesEl) return;

        toggleBtn.addEventListener("click", () => {
          const willOpen = rulesEl.classList.contains("hidden");
          rulesEl.classList.toggle("hidden", !willOpen);
          card.classList.toggle("expanded", willOpen);
          toggleBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
          if (chevEl) {
            chevEl.textContent = willOpen ? "▾" : "▸";
          }
        });
      });

    // Keyword chip live glossary drawer
    const kwDrawerEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-ds-kw-drawer"
    );
    const kwChips = this.inspectorBodyEl.querySelectorAll<HTMLButtonElement>(
      "[data-ds-kw]"
    );
    if (kwDrawerEl && kwChips.length > 0) {
      let activeKwIdx: number | null = null;
      kwChips.forEach((chip) => {
        chip.addEventListener("click", () => {
          const idx = Number(chip.dataset.dsKw);
          const kwEntry = datasheet.keywordRules[idx];
          if (!kwEntry) return;

          if (activeKwIdx === idx) {
            activeKwIdx = null;
            kwChips.forEach((c) => c.classList.remove("active"));
            kwDrawerEl.classList.add("hidden");
            kwDrawerEl.innerHTML = "";
            return;
          }

          activeKwIdx = idx;
          kwChips.forEach((c) =>
            c.classList.toggle("active", Number(c.dataset.dsKw) === idx)
          );
          kwDrawerEl.innerHTML = `
            <div class="ds-kw-drawer-title">${escapeHtml(kwEntry.name)}</div>
            <div class="ds-kw-drawer-text">${escapeHtml(kwEntry.rulesText)}</div>
          `;
          kwDrawerEl.classList.remove("hidden");
        });
      });
    }
  }

  private syncActiveActivationMoveAllowancesForUnit(unitId: string): void {
    const curState = this.store.getState();
    const act = curState.activeActivation;
    if (!act || act.unitId !== unitId) return;
    const curRuleset = this.store.getRuleset();
    const moveEval = evaluateMove(curState, unitId, {
      ruleset: curRuleset,
      intent: "move",
    });
    this.store.updateActiveActivation({
      ...(act.movementSlot !== "charge"
        ? { moveAllowanceInches: moveEval.standardAllowanceInches }
        : {}),
      dashAllowanceInches: moveEval.dashAllowanceInches,
    });
  }

  private updateUnitInspectorValues(
    profile: UnitProfile,
    u: { x: number; y: number; z: number; rot: number; markers: Record<string, number>; flags: string[]; notes?: string } | null
  ): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const stats = this.extractEffectiveStats(profile);
    const effectiveFid = resolveUnitEffectiveFactionId(
      state,
      ruleset.catalog,
      profile
    );

    // 1. Compact Identity Header
    const codeDisplayEl =
      this.inspectorBodyEl.querySelector<HTMLSpanElement>("#ui-ds-code");
    if (codeDisplayEl) {
      codeDisplayEl.textContent = `[${profile.code}]`;
    }
    const nameDisplayEl =
      this.inspectorBodyEl.querySelector<HTMLElement>("#ui-ds-name");
    if (nameDisplayEl) {
      nameDisplayEl.textContent = profile.name;
      nameDisplayEl.title = `[${profile.code}] ${profile.name}`;
    }
    const badgesEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-ds-badges");
    if (badgesEl) {
      const sideCls =
        profile.side === "south" ? "side-south" : "side-north";
      const sideBadge = `<span class="ds-side-badge ${sideCls}">${profile.side.toUpperCase()}</span>`;
      const benchBadge = !u
        ? `<span class="rs-bench-pill">BENCH</span>`
        : "";
      const campaignBadge = isCampaignUnitOrRoster(state, profile)
        ? `<span class="ds-campaign-badge" title="Campaign Warband / Veteran Unit">★ Campaign</span>`
        : "";
      const greatWarBountyBadge =
        state.matchConfig?.scenarioId === "great_war"
          ? (() => {
              const b = computeGreatWarUnitBounty(state, ruleset, profile);
              const tip = `Great War Bounty: ⌈${b.ducats}D / 10⌉ (${b.ducatsVp}) + ${b.glory}G × 3 (${b.gloryVp}) = ${b.vp} VP when taken Out of Action`;
              return `<span class="ds-bounty-pill" data-great-war-bounty-vp="${b.vp}" title="${escapeHtml(
                tip
              )}">🏆 ${b.vp} VP</span>`;
            })()
          : "";
      const scenarioCounter =
        state.scenarioState?.unitScenarioCounters?.[profile.id];
      const ichorSamplesBadge =
        state.matchConfig?.scenarioId === "from_below" &&
        scenarioCounter &&
        scenarioCounter.count > 0
          ? `<span class="ds-bounty-pill" data-ichor-samples="${scenarioCounter.count}" title="Carried Ichor Sample Markers (1 VP each when secured at North/South DZ rear long edge; dropped on Out of Action)">🧪 Ichor Samples: ${scenarioCounter.count}</span>`
          : "";
      badgesEl.innerHTML = `${sideBadge}${greatWarBountyBadge}${ichorSamplesBadge}${campaignBadge}${benchBadge}`;
    }

    const submetaEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-submeta"
    );
    if (submetaEl) {
      const arch = (profile.unitTypeLabel ?? profile.unitType ?? "").trim();
      const baseStr = formatCompactBaseLabel(profile.base);
      const zStr = u ? `Z ${formatSignedInches(u.z)}` : "Undeployed";
      const ducats = stats?.costDucats ?? profile.ducats ?? 0;
      const glory = stats?.costGlory ?? profile.glory ?? 0;
      const costParts: string[] = [];
      if (ducats > 0) costParts.push(`${ducats}D`);
      if (glory > 0) costParts.push(`${glory}G`);
      const costStr = costParts.join(" / ");

      const parts = [
        arch || null,
        baseStr,
        zStr,
        costStr || null,
      ].filter(Boolean) as string[];
      const compactSub = parts.join(" • ");
      const fullTooltip = u
        ? `${compactSub} • Pos (${u.x.toFixed(2)}", ${u.y.toFixed(
            2
          )}") • Facing ${Math.round(u.rot)}°`
        : `${compactSub} • Bench`;
      submetaEl.textContent = compactSub;
      submetaEl.title = fullTooltip;
    }

    const actingCtxEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-acting-context"
    );
    if (actingCtxEl) {
      const act = state.activeActivation;
      const ct = this.store.getCombatTargeting();
      const chips: string[] = [];

      if (act && act.unitId !== profile.id) {
        const actingProfile = this.store.findUnitProfile(act.unitId);
        if (actingProfile) {
          chips.push(
            `<button type="button" class="mini-chip active" data-rs-focus-unit="${escapeHtml(
              actingProfile.id
            )}" title="Click to inspect currently activating unit [${escapeHtml(
              actingProfile.code
            )}] ${escapeHtml(actingProfile.name)}">↩ Acting: ▶ [${escapeHtml(
              actingProfile.code
            )}]</button>`
          );
        }
      }
      if (ct && ct.attackerId !== profile.id && ct.attackerId !== act?.unitId) {
        const atkProfile = this.store.findUnitProfile(ct.attackerId);
        if (atkProfile) {
          chips.push(
            `<button type="button" class="mini-chip active" data-rs-focus-unit="${escapeHtml(
              atkProfile.id
            )}" title="Click to inspect current attacker [${escapeHtml(
              atkProfile.code
            )}] ${escapeHtml(atkProfile.name)}">↩ Attacker: ⚔ [${escapeHtml(
              atkProfile.code
            )}]</button>`
          );
        }
      }

      if (chips.length > 0) {
        actingCtxEl.classList.remove("hidden");
        actingCtxEl.innerHTML = `<span class="rs-micro-hint">Inspecting [${escapeHtml(
          profile.code
        )}]</span>${chips.join("")}`;
        actingCtxEl
          .querySelectorAll<HTMLButtonElement>("[data-rs-focus-unit]")
          .forEach((btn) => {
            btn.addEventListener("click", () => {
              const uid = btn.dataset.rsFocusUnit;
              if (uid) {
                this.store.selectEntity(
                  { kind: "unit", id: uid },
                  { forceFocus: true }
                );
              }
            });
          });
      } else {
        actingCtxEl.classList.add("hidden");
        actingCtxEl.innerHTML = "";
      }
    }

    // Conditional Engaged <= 1" pill (hidden completely when clear / OoA)
    const meleeBoxEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-melee-prox"
    );
    if (meleeBoxEl && u) {
      const meleeRange = ruleset.movement.meleeRangeInches;
      if (isUnitNonBlocking(u, ruleset.statusFlags)) {
        meleeBoxEl.classList.add("hidden");
        meleeBoxEl.innerHTML = "";
      } else {
        const others = this.store.getActiveUnitFootprints(profile.id);
        const nearby: {
          id: string;
          code: string;
          name: string;
          opposing: boolean;
          gap3D: number;
        }[] = [];

        for (const other of others) {
          const gap2D = measureBaseEdgeGap2D(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
            other
          ).gap2D;
          const gap3D = measureBaseEdgeGap3D(gap2D, u.z, other.z);
          if (gap3D <= meleeRange + 1e-4) {
            const pOther = this.store.findUnitProfile(other.id);
            nearby.push({
              id: other.id,
              code: pOther?.code ?? other.id,
              name: pOther?.name ?? "Unit",
              opposing: other.side !== profile.side,
              gap3D,
            });
          }
        }

        nearby.sort(
          (a, b) =>
            Number(b.opposing) - Number(a.opposing) || a.gap3D - b.gap3D
        );

        if (nearby.length === 0) {
          meleeBoxEl.classList.add("hidden");
          meleeBoxEl.innerHTML = "";
        } else {
          const hasOpposing = nearby.some((n) => n.opposing);
          const prefixLabel = hasOpposing
            ? `⚔ Engaged ≤${meleeRange}":`
            : `Adjacent ≤${meleeRange}":`;
          meleeBoxEl.classList.remove("hidden");
          meleeBoxEl.classList.toggle("is-engaged", hasOpposing);
          meleeBoxEl.innerHTML = `
            <span class="ds-engaged-lbl">${escapeHtml(prefixLabel)}</span>
            ${nearby
              .map((item) => {
                const distStr =
                  item.gap3D <= 0.02 ? `0.00"` : `${item.gap3D.toFixed(2)}"`;
                const cls = item.opposing
                  ? "melee-prox-pill opposing"
                  : "melee-prox-pill friendly";
                return `<button type="button" class="${cls}" data-jump-unit="${escapeHtml(
                  item.id
                )}" title="${escapeHtml(
                  `[${item.code}] ${item.name} (${distStr})`
                )}">[${escapeHtml(item.code)}]</button>`;
              })
              .join("")}
          `;

          meleeBoxEl
            .querySelectorAll<HTMLButtonElement>("[data-jump-unit]")
            .forEach((btn) => {
              btn.addEventListener("click", () => {
                const targetId = btn.dataset.jumpUnit;
                if (targetId) {
                  this.store.selectEntity({ kind: "unit", id: targetId });
                }
              });
            });
        }
      }
    }

    const nameInEl =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-name");
    if (nameInEl) {
      nameInEl.title = profile.name;
    }

    const dsMoveValEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      "#ui-ds-move-val"
    );
    if (dsMoveValEl) {
      const curState = this.store.getState();
      const curRuleset = this.store.getRuleset();
      const moveEval = evaluateMove(curState, profile.id, {
        ruleset: curRuleset,
        intent: "move",
        stoodUpFromDown: false,
        isDownOrStayingDown: false,
      });
      const effMoveVal = moveEval.standardAllowanceInches;
      const effFly = Boolean(
        profile.fly ||
          (profile.keywords ?? []).some((k) => k.trim().toUpperCase() === "FLYING") ||
          (profile.loadout?.keywords ?? []).some(
            (k) => k.name.trim().toUpperCase() === "FLYING"
          )
      );
      dsMoveValEl.textContent = `${effMoveVal}"${effFly ? " FLY" : ""}`;
      const moveTileEl = this.inspectorBodyEl.querySelector<HTMLElement>(
        "#ui-ds-move-tile"
      );
      if (moveTileEl) {
        const baseMoveVal = moveEval.baseCatalogMoveInches;
        moveTileEl.title =
          moveEval.moveModifiers.length > 0 ||
          Math.abs(effMoveVal - baseMoveVal) > 1e-4
            ? `Base ${baseMoveVal}" • ${moveEval.moveModifiers
                .map((m) => m.label)
                .join(" • ")}`
            : effFly
            ? `Flying Movement (Base ${baseMoveVal}")`
            : `Infantry Movement (Base ${baseMoveVal}")`;
      }
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-code"),
      profile.code
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-name"),
      profile.name
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-move"),
      `${profile.move}`
    );
    const flyIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-fly");
    if (flyIn) flyIn.checked = profile.fly;

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-sil"),
      `${profile.silhouetteHeight}`
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-auras"),
      formatAuraRadiiInput(profile.auras)
    );

    if (!u) {
      const effEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
        "#ui-unit-eff-height"
      );
      if (effEl) {
        effEl.textContent = `Eff: ${profile.silhouetteHeight}"`;
        effEl.classList.remove("halved");
      }
      return;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-z"),
      `${u.z}`
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-notes"),
      u.notes ?? ""
    );

    const effH = getEffectiveSilhouetteHeight(profile, u, ruleset.statusFlags);
    const isHalved = Math.abs(effH - profile.silhouetteHeight) > 1e-4;
    const effEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-eff-height"
    );
    if (effEl) {
      effEl.textContent = isHalved
        ? `Eff: ${effH}" (½ Height)`
        : `Eff: ${effH}"`;
      effEl.classList.toggle("halved", isHalved);
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-unit-quick-z]")
      .forEach((btn) => {
        const zVal = Number.parseFloat(btn.dataset.unitQuickZ ?? "NaN");
        btn.classList.toggle("active", Math.abs(u.z - zVal) < 1e-4);
      });

    const impassableTag = ruleset.movement.impassableTag || "impassable";
    const underPiece = getTopmostTerrainAtPoint(
      { x: u.x, y: u.y },
      state.terrain,
      { ignoreTag: impassableTag }
    );
    const snapTargetZ = underPiece ? underPiece.floorZ : 0;
    const snapBtn =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>("#ui-unit-snap-z");
    if (snapBtn) {
      const where = underPiece ? underPiece.label : "Ground";
      snapBtn.textContent = `⬇ Snap z to Terrain (${formatSignedInches(
        snapTargetZ
      )} ${where})`;
    }

    // Inline vs drawer visibility for conditional faction markers (Sin, Infection)
    const showSinInline =
      (u.markers.sin ?? 0) > 0 ||
      isCourtOrGoeticContext(state, profile, effectiveFid);
    const showInfInline =
      (u.markers.infection ?? 0) > 0 ||
      isBlackGrailContext(state, profile, effectiveFid);

    const sinInlineEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      '[data-inline-marker="sin"]'
    );
    const sinDrawerEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      '[data-drawer-marker="sin"]'
    );
    sinInlineEl?.classList.toggle("hidden", !showSinInline);
    sinDrawerEl?.classList.toggle("hidden", showSinInline);

    const infInlineEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      '[data-inline-marker="infection"]'
    );
    const infDrawerEl = this.inspectorBodyEl.querySelector<HTMLElement>(
      '[data-drawer-marker="infection"]'
    );
    infInlineEl?.classList.toggle("hidden", !showInfInline);
    infDrawerEl?.classList.toggle("hidden", showInfInline);

    const drawerMarkersWrap =
      this.inspectorBodyEl.querySelector<HTMLDivElement>(
        "#ui-unit-drawer-markers-wrap"
      );
    if (drawerMarkersWrap) {
      drawerMarkersWrap.classList.toggle(
        "hidden",
        showSinInline && showInfInline
      );
    }

    for (const m of ruleset.markerTypes) {
      const count = u.markers[m.id] ?? 0;
      this.inspectorBodyEl
        .querySelectorAll<HTMLElement>(`[data-marker-val="${m.id}"]`)
        .forEach((valEl) => {
          valEl.textContent = `${count}`;
          valEl.classList.toggle("nonzero", count > 0);
        });
      this.inspectorBodyEl
        .querySelectorAll<HTMLButtonElement>(`[data-marker-delta="${m.id}:-1"]`)
        .forEach((decBtn) => {
          decBtn.disabled = count <= 0;
        });
      this.inspectorBodyEl
        .querySelectorAll<HTMLButtonElement>(`[data-marker-delta="${m.id}:1"]`)
        .forEach((incBtn) => {
          incBtn.disabled = count >= m.max;
        });
    }

    // Active-only status pills strip (clickable to toggle off) + full 9-flag grid state
    const activeFlagsWrap = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-active-flags"
    );
    if (activeFlagsWrap) {
      const activeDefs = [
        ...ruleset.statusFlags.filter((f) => u.flags.includes(f.id)),
        ...u.flags
          .filter(
            (fid) =>
              fid in EXTRA_DISPLAY_STATUS_LABELS &&
              !ruleset.statusFlags.some((f) => f.id === fid)
          )
          .map((fid) => ({
            id: fid,
            label: EXTRA_DISPLAY_STATUS_LABELS[fid]!,
            halvesHeight: false,
          })),
      ];
      const wardedChipHtml = unitHasActiveSacrificialLamb(
        profile,
        u,
        ruleset.catalog
      )
        ? `<span class="ds-active-flag-pill flag-id-warded_by_blood" title="Sacrificial Lamb (Warded by Blood): ignores first 1 Blood Marker placed this match">🐑 Warded by Blood</span>`
        : "";
      activeFlagsWrap.innerHTML =
        wardedChipHtml +
        activeDefs
          .map(
            (f) =>
              `<button type="button" class="ds-active-flag-pill flag-id-${escapeHtml(
                f.id
              )}" data-active-flag-off="${escapeHtml(
                f.id
              )}" title="Click to clear ${escapeHtml(f.label)}">${escapeHtml(
                formatStatusFlagPillLabel(f, false)
              )}</button>`
          )
          .join("");
      activeFlagsWrap
        .querySelectorAll<HTMLButtonElement>("[data-active-flag-off]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const fId = btn.dataset.activeFlagOff;
            if (fId) {
              this.store.toggleUnitFlag(profile.id, fId);
              if (fId === "millstone_freed") {
                this.syncActiveActivationMoveAllowancesForUnit(profile.id);
              }
            }
          });
        });
    }

    const editKitBtnEl = this.inspectorBodyEl.querySelector<HTMLButtonElement>(
      "#ui-ds-edit-kit-btn"
    );
    if (editKitBtnEl) {
      const hideTopEdit =
        state.matchConfig != null && !state.activeActivation?.refereeOverride;
      editKitBtnEl.classList.toggle("hidden", hideTopEdit);
    }

    const toughPillEl =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>("#ui-ds-tough-pill");
    if (toughPillEl) {
      const liveTough = resolveUnitToughStatus(
        state,
        ruleset.catalog,
        effectiveFid,
        profile,
        u as UnitState | null
      );
      if (liveTough.status !== "none") {
        toughPillEl.setAttribute("data-tough-state", liveTough.status);
        toughPillEl.classList.remove("is-ready", "is-spent", "is-blocked");
        toughPillEl.classList.add(`is-${liveTough.status}`);
        toughPillEl.textContent =
          liveTough.status === "spent"
            ? "🛡 TOUGH (SPENT)"
            : liveTough.status === "blocked"
            ? "🛡 TOUGH (BLOCKED)"
            : "🛡 TOUGH";
        const srcNote =
          liveTough.sources.length > 0
            ? ` (${liveTough.sources.join(", ")})`
            : "";
        toughPillEl.title =
          liveTough.status === "blocked"
            ? `${liveTough.blockerReason ?? "TOUGH is blocked on this model."}${srcNote}`
            : liveTough.status === "spent"
            ? `TOUGH save already spent this game${srcNote}. The model still retains the TOUGH Keyword for rules such as Mubarizun and Infernal Challenge.`
            : `First Out of Action result on the Injury Table is treated as Down instead${srcNote}.`;
      }
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-flag-toggle]")
      .forEach((btn) => {
        const fId = btn.dataset.flagToggle ?? "";
        btn.classList.toggle("active", u.flags.includes(fId));
      });

    const carriedWrap = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-carried-wrap"
    );
    if (carriedWrap) {
      const carried = state.scenarioMarkers.filter(
        (m) => m.carriedByUnitId === profile.id
      );
      if (carried.length === 0) {
        carriedWrap.classList.add("hidden");
        carriedWrap.innerHTML = "";
      } else {
        carriedWrap.classList.remove("hidden");
        carriedWrap.innerHTML = `
          <div class="field-label">Carrying Marker</div>
          <div class="chip-wrap">
            ${carried
              .map(
                (m) =>
                  `<button type="button" class="mini-chip active" data-inspect-carried="${escapeHtml(
                    m.id
                  )}">⊕ ${escapeHtml(m.label)} (Inspect)</button>`
              )
              .join("")}
          </div>
        `;
        carriedWrap
          .querySelectorAll<HTMLButtonElement>("[data-inspect-carried]")
          .forEach((btn) => {
            btn.addEventListener("click", () => {
              const mid = btn.dataset.inspectCarried;
              if (mid) this.store.selectEntity({ kind: "marker", id: mid });
            });
          });
      }
    }
  }

  private buildTerrainInspectorDOM(terrainId: string, allTags: string[]): void {
    const state = this.store.getState();
    const piece = state.terrain.find((t) => t.id === terrainId);
    const groupPieces = getCompoundGroupPieces(terrainId, state.terrain);
    const isCompound = Boolean(piece?.compoundId && groupPieces.length > 1);
    const singlePartMode = this.store.getTerrainSinglePartEditMode();

    const showInternalTags = Boolean(
      this.store.getRefereeOverride() || singlePartMode
    );
    const visibleTags = allTags.filter(
      (tag) => showInternalTags || !isInternalProceduralTerrainTag(tag)
    );
    const tagChipsHtml = visibleTags
      .map(
        (tag) =>
          `<button type="button" class="flag-chip" data-terr-tag="${escapeHtml(
            tag
          )}">${escapeHtml(formatTerrainTagLabel(tag))}</button>`
      )
      .join("");

    const compoundSectionHtml = isCompound
      ? `
        <div class="rs-acting-context" style="display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong>🏛 Compound Group (${groupPieces.length} parts)</strong>
            <button type="button" id="ui-terr-part-mode" class="mini-chip ${
              singlePartMode ? "active" : ""
            }" title="Toggle Unified Group transform vs Single Sub-Part vertex/move editing">
              ${singlePartMode ? "🔧 Single Part Mode" : "🔗 Unified Group Mode"}
            </button>
          </div>
          <div class="grid-code-name" style="grid-template-columns:1fr auto">
            <input type="text" id="ui-terr-compound-label" class="field-input compact-input" maxlength="48" placeholder="Compound group label..." />
            <button type="button" id="ui-terr-ungroup" class="action-btn ghost-btn compact-btn" title="Detach all sub-parts into standalone terrain polygons">
              Ungroup
            </button>
          </div>
          <select id="ui-terr-part-select" class="field-input compact-select" title="Inspect a specific sub-part of this compound piece">
            ${groupPieces
              .map(
                (gp) =>
                  `<option value="${escapeHtml(gp.id)}" ${
                    gp.id === terrainId ? "selected" : ""
                  }>${escapeHtml(gp.label)} (Floor ${formatSignedInches(
                    gp.floorZ
                  )} / Block ${formatSignedInches(gp.blockingZ)})</option>`
              )
              .join("")}
          </select>
        </div>
      `
      : "";

    this.inspectorBodyEl.innerHTML = `
      ${compoundSectionHtml}
      <div class="rs-submeta" id="ui-terr-submeta"></div>

      <div>
        <label class="field-label" for="ui-terr-label">${
          isCompound ? "Sub-Part Label" : "Label"
        }</label>
        <input type="text" id="ui-terr-label" class="field-input compact-input" maxlength="52" />
      </div>

      <div class="grid-2col">
        <div>
          <label class="field-label" for="ui-terr-floor">Floor Z (in)</label>
          <div class="z-control-row">
            <button type="button" class="step-btn" id="ui-terr-floor-dec">−</button>
            <input type="number" id="ui-terr-floor" class="field-input compact-input text-center" step="0.5" min="-24" max="36" />
            <button type="button" class="step-btn" id="ui-terr-floor-inc">+</button>
          </div>
        </div>
        <div>
          <label class="field-label" for="ui-terr-block">Blocking Z (in)</label>
          <div class="z-control-row">
            <button type="button" class="step-btn" id="ui-terr-block-dec">−</button>
            <input type="number" id="ui-terr-block" class="field-input compact-input text-center" step="0.5" min="-24" max="36" />
            <button type="button" class="step-btn" id="ui-terr-block-inc">+</button>
          </div>
        </div>
      </div>

      <div>
        <div class="field-label">Transform (${
          isCompound && !singlePartMode ? "Entire Compound Group" : "Selected Piece"
        })</div>
        <div class="btn-row">
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="-45">−45°</button>
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="-15">−15°</button>
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="15">+15°</button>
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="45">+45°</button>
          <button type="button" id="ui-terr-dup-btn" class="action-btn brass-btn compact-btn" title="Duplicate ${
            isCompound && !singlePartMode ? "entire compound group" : "piece"
          }">
            ⧉ Dup
          </button>
        </div>
      </div>

      <button type="button" id="ui-terr-lock-btn" class="action-btn secondary-btn compact-btn full-width">
        Lock Piece
      </button>

      <div class="field-label">Semantic Tags ${
        isCompound ? "(Sub-Part)" : ""
      }</div>
      <div class="chip-wrap">${tagChipsHtml}</div>
    `;

    const labelIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-label"
    )!;
    const floorIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-floor"
    )!;
    const blockIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-block"
    )!;
    const compoundLabelIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-compound-label"
    );

    for (const el of [labelIn, floorIn, blockIn]) {
      bindBlurOnEnter(el);
    }
    if (compoundLabelIn && piece?.compoundId) {
      bindBlurOnEnter(compoundLabelIn);
      compoundLabelIn.addEventListener("change", () => {
        this.store.updateCompoundTerrainLabel(terrainId, compoundLabelIn.value);
      });
    }

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-part-mode")
      ?.addEventListener("click", () => {
        const nextSingle = this.store.toggleTerrainSinglePartEditMode();
        this.callbacks.onToast(
          nextSingle
            ? "Single-Part Edit Mode ON: drag/reshape individual sub-parts."
            : "Unified Compound Group Mode ON: move/rotate/delete entire structure together.",
          "info"
        );
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-ungroup")
      ?.addEventListener("click", () => {
        this.store.ungroupCompoundTerrain(terrainId);
        this.callbacks.onToast(
          "Ungrouped compound terrain into standalone polygons (Ctrl+Z to undo).",
          "info"
        );
      });

    this.inspectorBodyEl
      .querySelector<HTMLSelectElement>("#ui-terr-part-select")
      ?.addEventListener("change", (e) => {
        const nextId = (e.target as HTMLSelectElement).value;
        if (nextId) {
          this.store.selectEntity({ kind: "terrain", id: nextId });
        }
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-terr-rot]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const deg = Number(btn.dataset.terrRot ?? "0");
          if (Number.isFinite(deg) && deg !== 0) {
            this.store.rotateTerrain(terrainId, deg);
          }
        });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-dup-btn")
      ?.addEventListener("click", () => {
        const dup = this.store.duplicateTerrain(terrainId);
        if (dup.length > 0) {
          this.callbacks.onToast(
            `Duplicated ${dup.length > 1 ? `compound group (${dup.length} parts)` : "terrain piece"}.`,
            "info"
          );
        }
      });

    labelIn.addEventListener("change", () => {
      this.store.updateTerrainPiece(terrainId, { label: labelIn.value });
    });
    floorIn.addEventListener("change", () => {
      const val = Number.parseFloat(floorIn.value);
      if (Number.isFinite(val)) {
        this.store.updateTerrainPiece(terrainId, { floorZ: val });
      }
    });
    blockIn.addEventListener("change", () => {
      const val = Number.parseFloat(blockIn.value);
      if (Number.isFinite(val)) {
        this.store.updateTerrainPiece(terrainId, { blockingZ: val });
      }
    });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-floor-dec")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p) this.store.updateTerrainPiece(terrainId, { floorZ: p.floorZ - 0.5 });
      });
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-floor-inc")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p) this.store.updateTerrainPiece(terrainId, { floorZ: p.floorZ + 0.5 });
      });
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-block-dec")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p)
          this.store.updateTerrainPiece(terrainId, {
            blockingZ: p.blockingZ - 0.5,
          });
      });
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-block-inc")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p)
          this.store.updateTerrainPiece(terrainId, {
            blockingZ: p.blockingZ + 0.5,
          });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-lock-btn")!
      .addEventListener("click", () => {
        this.store.toggleTerrainLock(terrainId);
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-terr-tag]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const tag = btn.dataset.terrTag;
          if (tag) this.store.toggleTerrainTag(terrainId, tag);
        });
      });
  }

  private updateTerrainInspectorValues(terrainId: string): void {
    const state = this.store.getState();
    const piece = state.terrain.find((t) => t.id === terrainId);
    if (!piece) return;

    const groupPieces = getCompoundGroupPieces(terrainId, state.terrain);
    const isCompound = Boolean(piece.compoundId && groupPieces.length > 1);
    const singlePartMode = this.store.getTerrainSinglePartEditMode();

    const c = polygonCentroid(piece.points);
    const subEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-terr-submeta");
    if (subEl) {
      const roleBit = piece.partRole ? ` • Role: ${piece.partRole}` : "";
      subEl.textContent = `Preset: ${piece.presetId}${roleBit} • Centroid (${c.x.toFixed(
        1
      )}", ${c.y.toFixed(1)}") • ${piece.points.length} vertices`;
    }

    if (isCompound) {
      setInputValueIfUnfocused(
        this.inspectorBodyEl.querySelector<HTMLInputElement>(
          "#ui-terr-compound-label"
        ),
        piece.compoundLabel ?? piece.label
      );
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-label"),
      piece.label
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-floor"),
      `${piece.floorZ}`
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-block"),
      `${piece.blockingZ}`
    );

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-terr-rot]")
      .forEach((btn) => {
        btn.disabled = piece.locked;
      });

    const lockBtn =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>("#ui-terr-lock-btn");
    if (lockBtn) {
      const noun =
        isCompound && !singlePartMode ? "Compound Group" : "Terrain Piece";
      lockBtn.textContent = piece.locked
        ? `🔓 Unlock ${noun}`
        : `🔒 Lock ${noun}`;
      lockBtn.classList.toggle("brass-btn", piece.locked);
      lockBtn.classList.toggle("secondary-btn", !piece.locked);
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-terr-tag]")
      .forEach((btn) => {
        const tag = btn.dataset.terrTag ?? "";
        btn.classList.toggle("active", piece.tags.includes(tag));
      });
  }

  private buildMarkerInspectorDOM(
    markerId: string,
    units: UnitProfile[]
  ): void {
    const carrierOpts = [
      `<option value="">— None (On Ground) —</option>`,
      ...units.map(
        (u) =>
          `<option value="${escapeHtml(u.id)}">[${escapeHtml(
            u.code
          )}] ${escapeHtml(u.name)} (${u.side.toUpperCase()})</option>`
      ),
    ].join("");

    this.inspectorBodyEl.innerHTML = `
      <div class="rs-submeta" id="ui-mk-submeta"></div>

      <div class="grid-2col">
        <div>
          <label class="field-label" for="ui-mk-label">Label</label>
          <input type="text" id="ui-mk-label" class="field-input compact-input" maxlength="20" />
        </div>
        <div>
          <label class="field-label" for="ui-mk-kind">Kind</label>
          <select id="ui-mk-kind" class="field-input compact-select">
            <option value="objective">Objective</option>
            <option value="interactable">Interactable</option>
            <option value="relic">Relic</option>
          </select>
        </div>
      </div>

      <div>
        <div class="field-label">Controlled By</div>
        <div class="segmented-group full-seg">
          <button type="button" class="seg-btn" data-mk-ctrl="neutral">Neutral</button>
          <button type="button" class="seg-btn" data-mk-ctrl="south">South</button>
          <button type="button" class="seg-btn" data-mk-ctrl="north">North</button>
        </div>
      </div>

      <div>
        <label class="field-label" for="ui-mk-z">Elevation Z (in)</label>
        <div class="z-control-row">
          <button type="button" class="step-btn wide-step" id="ui-mk-z-dec">−0.5"</button>
          <input type="number" id="ui-mk-z" class="field-input compact-input text-center" step="0.25" min="-24" max="36" />
          <button type="button" class="step-btn wide-step" id="ui-mk-z-inc">+0.5"</button>
        </div>
      </div>

      <div>
        <label class="field-label" for="ui-mk-carrier">Carrier Token</label>
        <select id="ui-mk-carrier" class="field-input compact-select">
          ${carrierOpts}
        </select>
      </div>
    `;

    const labelIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-label")!;
    const kindSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-kind")!;
    const zIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-z")!;
    const carrierSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-carrier")!;

    bindBlurOnEnter(labelIn);
    bindBlurOnEnter(zIn);

    labelIn.addEventListener("change", () => {
      this.store.updateScenarioMarker(markerId, { label: labelIn.value });
    });

    kindSel.addEventListener("change", () => {
      this.store.updateScenarioMarker(markerId, {
        kind: kindSel.value as ScenarioMarkerKind,
      });
    });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-mk-ctrl]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const ctrl = btn.dataset.mkCtrl as "neutral" | Side;
          this.store.updateScenarioMarker(markerId, { controlledBy: ctrl });
        });
      });

    zIn.addEventListener("change", () => {
      const val = Number.parseFloat(zIn.value);
      if (Number.isFinite(val)) {
        this.store.updateScenarioMarker(markerId, { z: val });
      }
    });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-mk-z-dec")!
      .addEventListener("click", () => {
        const m = this.store
          .getState()
          .scenarioMarkers.find((x) => x.id === markerId);
        if (m) this.store.updateScenarioMarker(markerId, { z: m.z - 0.5 });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-mk-z-inc")!
      .addEventListener("click", () => {
        const m = this.store
          .getState()
          .scenarioMarkers.find((x) => x.id === markerId);
        if (m) this.store.updateScenarioMarker(markerId, { z: m.z + 0.5 });
      });

    carrierSel.addEventListener("change", () => {
      this.store.updateScenarioMarker(markerId, {
        carriedByUnitId: carrierSel.value || null,
      });
    });
  }

  private updateMarkerInspectorValues(markerId: string): void {
    const marker = this.store
      .getState()
      .scenarioMarkers.find((m) => m.id === markerId);
    if (!marker) return;

    const subEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-mk-submeta");
    if (subEl) {
      subEl.textContent = `Position (${marker.x.toFixed(2)}", ${marker.y.toFixed(
        2
      )}") • Z ${formatSignedInches(marker.z)}`;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-label"),
      marker.label
    );
    const kindSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-kind");
    if (kindSel && kindSel.value !== marker.kind) {
      kindSel.value = marker.kind;
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-mk-ctrl]")
      .forEach((btn) => {
        btn.classList.toggle(
          "active",
          btn.dataset.mkCtrl === marker.controlledBy
        );
      });

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-z"),
      `${marker.z}`
    );

    const carrierSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-carrier");
    if (carrierSel) {
      const targetVal = marker.carriedByUnitId ?? "";
      if (carrierSel.value !== targetVal) {
        carrierSel.value = targetVal;
      }
    }
  }

  private buildDzInspectorDOM(dzId: string): void {
    this.inspectorBodyEl.innerHTML = `
      <div class="rs-submeta" id="ui-dz-submeta"></div>
      <div>
        <label class="field-label" for="ui-dz-label">Label</label>
        <input type="text" id="ui-dz-label" class="field-input compact-input" maxlength="40" />
      </div>
      <div>
        <div class="field-label">Side</div>
        <div class="segmented-group full-seg">
          <button type="button" class="seg-btn" data-dz-side="south">South</button>
          <button type="button" class="seg-btn" data-dz-side="north">North</button>
        </div>
      </div>
    `;

    const labelIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-dz-label")!;
    bindBlurOnEnter(labelIn);
    labelIn.addEventListener("change", () => {
      this.store.updateDeploymentZone(dzId, { label: labelIn.value });
    });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-dz-side]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.dzSide as Side;
          this.store.updateDeploymentZone(dzId, { side });
        });
      });
  }

  private updateDzInspectorValues(dzId: string): void {
    const dz = this.store
      .getState()
      .deploymentZones.find((d) => d.id === dzId);
    if (!dz) return;

    const subEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-dz-submeta");
    if (subEl) {
      subEl.textContent = `${dz.points.length} polygon vertices (drag handles on board)`;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-dz-label"),
      dz.label
    );

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-dz-side]")
      .forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.dzSide === dz.side);
      });
  }

  /* ==========================================================================
   * 2. Match Tracker Card
   * ======================================================================== */

  private syncMatchTracker(): void {
    const state = this.store.getState();

    this.turnLabelEl.textContent = `Turn ${state.turn} / ${state.maxTurns}`;
    this.turnPrevBtn.disabled = state.turn <= 1;

    setInputValueIfUnfocused(this.southNameInput, state.rosters.south.name);
    setInputValueIfUnfocused(this.northNameInput, state.rosters.north.name);

    const ruleset = this.store.getRuleset();
    this.southVpValEl.textContent = `${state.vp.south}`;
    this.northVpValEl.textContent = `${state.vp.north}`;
    this.southDeedsValEl.textContent = `${state.deedsVp.south}`;
    this.northDeedsValEl.textContent = `${state.deedsVp.north}`;

    // Live per-side active unit counts & Board Marker totals summed across non-OoA units
    const renderSideBoardMarkers = (
      side: Side,
      countEl: HTMLDivElement,
      markersEl: HTMLDivElement
    ): void => {
      const profiles = state.rosters[side].profiles.filter((p) =>
        Boolean(state.units[p.id])
      );
      const activeProfiles = profiles.filter(
        (p) => !isUnitNonBlocking(state.units[p.id], ruleset.statusFlags)
      );
      countEl.textContent =
        profiles.length === 0
          ? "0 Models"
          : `${activeProfiles.length}/${profiles.length} Active`;

      const totals = new Map<string, number>();
      for (const mDef of ruleset.markerTypes) {
        let sum = 0;
        for (const p of activeProfiles) {
          sum += state.units[p.id]?.markers[mDef.id] ?? 0;
        }
        totals.set(mDef.id, sum);
      }

      markersEl.innerHTML = ruleset.markerTypes
        .map((mDef) => {
          const sum = totals.get(mDef.id) ?? 0;
          const activeCls = sum > 0 ? "nonzero" : "zero";
          return `
            <span
              class="board-marker-pill ${activeCls}"
              title="Live ${escapeHtml(mDef.label)} markers across active ${side} units: ${sum}"
            >
              <span class="bm-dot" style="background:${escapeHtml(mDef.color)}"></span>
              <span class="bm-short">${escapeHtml(mDef.label.slice(0, 3))}</span>
              <strong>${sum}</strong>
            </span>
          `;
        })
        .join("");
    };

    renderSideBoardMarkers(
      "south",
      this.southUnitCountEl,
      this.southBoardMarkersEl
    );
    renderSideBoardMarkers(
      "north",
      this.northUnitCountEl,
      this.northBoardMarkersEl
    );

    setInputValueIfUnfocused(this.matchNoteInput, state.note);

    const allKeys = Array.from(
      new Set([
        ...Object.keys(state.sidePools.south),
        ...Object.keys(state.sidePools.north),
      ])
    );

    if (allKeys.length === 0) {
      this.poolsListEl.innerHTML = `<div class="rs-micro-hint">No active side pool counters. Click a preset or add one above.</div>`;
    } else {
      this.poolsListEl.innerHTML = allKeys
        .map((key) => {
          const sVal = state.sidePools.south[key] ?? 0;
          const nVal = state.sidePools.north[key] ?? 0;
          return `
            <div class="pool-row">
              <div class="pool-row-head">
                <strong>${escapeHtml(key)}</strong>
                <button type="button" class="pool-del-btn" data-del-pool="${escapeHtml(
                  key
                )}" title="Remove ${escapeHtml(key)} pool">✕</button>
              </div>
              <div class="grid-2col">
                <div class="pool-side-cell south-tint">
                  <span>S</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-pool-step="south:${escapeHtml(
                      key
                    )}:-1">−</button>
                    <strong>${sVal}</strong>
                    <button type="button" class="step-btn" data-pool-step="south:${escapeHtml(
                      key
                    )}:1">+</button>
                  </div>
                </div>
                <div class="pool-side-cell north-tint">
                  <span>N</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-pool-step="north:${escapeHtml(
                      key
                    )}:-1">−</button>
                    <strong>${nVal}</strong>
                    <button type="button" class="step-btn" data-pool-step="north:${escapeHtml(
                      key
                    )}:1">+</button>
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join("");

      this.poolsListEl
        .querySelectorAll<HTMLButtonElement>("[data-pool-step]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const raw = btn.dataset.poolStep ?? "";
            const firstColon = raw.indexOf(":");
            const lastColon = raw.lastIndexOf(":");
            if (firstColon <= 0 || lastColon <= firstColon) return;
            const side = raw.slice(0, firstColon) as Side;
            const key = raw.slice(firstColon + 1, lastColon);
            const delta = Number(raw.slice(lastColon + 1));
            if ((side === "south" || side === "north") && key) {
              this.store.adjustSidePoolValue(side, key, delta);
            }
          });
        });

      this.poolsListEl
        .querySelectorAll<HTMLButtonElement>("[data-del-pool]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const key = btn.dataset.delPool;
            if (!key) return;
            this.store.deleteSidePoolKey("south", key);
            this.store.deleteSidePoolKey("north", key);
          });
        });
    }
  }

  /* ==========================================================================
   * 4. Checkpoints, .tc-match.json I/O & Clipboard Bridge
   * ======================================================================== */

  private syncCheckpoints(): void {
    const slots = this.store.getCheckpoints();
    const maxSlots = this.store.getMaxCheckpointSlots();

    this.ckptSaveBtn.textContent = `Save (${slots.length}/${maxSlots})`;
    this.ckptSaveBtn.disabled = slots.length >= maxSlots;

    if (slots.length === 0) {
      this.ckptListEl.innerHTML = `<div class="rs-micro-hint">No saved checkpoints yet.</div>`;
      return;
    }

    this.ckptListEl.innerHTML = slots
      .map((slot) => {
        const timeStr = new Date(slot.savedAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        return `
          <div class="ckpt-row">
            <div class="ckpt-meta">
              <strong>${escapeHtml(slot.name)}</strong>
              <span>T${slot.turn} • ${slot.unitCount}u • ${escapeHtml(
          timeStr
        )}</span>
            </div>
            <div class="ckpt-actions">
              <button type="button" class="mini-btn primary-mini" data-ckpt-load="${escapeHtml(
                slot.id
              )}" title="Load Checkpoint (Undoable)">Load</button>
              <button type="button" class="mini-btn" data-ckpt-overwrite="${escapeHtml(
                slot.id
              )}" title="Overwrite with current board">Save</button>
              <button type="button" class="mini-btn danger-mini" data-ckpt-del="${escapeHtml(
                slot.id
              )}" title="Delete Slot">✕</button>
            </div>
          </div>
        `;
      })
      .join("");

    this.ckptListEl
      .querySelectorAll<HTMLButtonElement>("[data-ckpt-load]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ckptLoad;
          if (id && this.store.loadCheckpoint(id)) {
            this.callbacks.onToast(
              "Loaded checkpoint (press Ctrl+Z to undo).",
              "success"
            );
          }
        });
      });

    this.ckptListEl
      .querySelectorAll<HTMLButtonElement>("[data-ckpt-overwrite]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ckptOverwrite;
          if (!id) return;
          const res = this.store.saveCheckpoint(
            this.ckptNameInput.value || undefined,
            id
          );
          if (res.ok) {
            this.ckptNameInput.value = "";
            this.callbacks.onToast(
              `Updated checkpoint "${res.slot.name}".`,
              "success"
            );
          }
        });
      });

    this.ckptListEl
      .querySelectorAll<HTMLButtonElement>("[data-ckpt-del]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ckptDel;
          if (id && this.store.deleteCheckpoint(id)) {
            this.callbacks.onToast("Deleted checkpoint slot.", "info");
          }
        });
      });
  }

  private handleExportMatchFile(): void {
    const json = this.store.serializePrettyMatchJson();
    const turn = this.store.getState().turn;
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `trench-box-turn-${turn}.tc-match.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    this.callbacks.onToast(
      `Exported trench-box-turn-${turn}.tc-match.json`,
      "success"
    );
  }

  private async handleImportMatchFile(): Promise<void> {
    const file = this.importFileInput.files?.[0];
    this.importFileInput.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const res = this.store.importMatchStateJson(text);
      if (!res.ok) {
        this.callbacks.onToast(`Import failed: ${res.error}`, "error");
        return;
      }
      this.callbacks.onToast(
        `Imported "${file.name}" (press Ctrl+Z to undo).`,
        "success"
      );
    } catch {
      this.callbacks.onToast("Failed to read selected file.", "error");
    }
  }

  private async handleCopyStateJson(): Promise<void> {
    const json = this.store.serializeCompactStateJson();
    try {
      await navigator.clipboard.writeText(json);
      this.callbacks.onToast(
        "Copied compact STATE JSON to clipboard.",
        "success"
      );
    } catch {
      // Fallback copy via temporary textarea
      const ta = document.createElement("textarea");
      ta.value = json;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (ok) {
        this.callbacks.onToast(
          "Copied compact STATE JSON to clipboard.",
          "success"
        );
      } else {
        this.callbacks.onToast(
          "Clipboard access blocked by browser.",
          "error"
        );
      }
    }
  }

  /* ==========================================================================
   * 5. Ruleset-Driven Dice & Bloodbath Tray (M1 Pass 3)
   * ======================================================================== */

  private resolveRollActorContext(): {
    actorLabel: string;
    badgeText: string;
  } {
    const state = this.store.getState();
    const sel = this.store.getSelection();
    const pair = this.store.getLoSPair();

    const formatFull = (p: UnitProfile): string => `[${p.code}] ${p.name}`;

    if (pair) {
      const obs = this.store.findUnitProfile(pair.observerId);
      const tgt = this.store.findUnitProfile(pair.targetId);
      const obsValid = Boolean(obs && state.units[pair.observerId]);
      const tgtValid = Boolean(tgt && state.units[pair.targetId]);
      const unrelatedUnitSelected =
        sel?.kind === "unit" &&
        sel.id !== pair.observerId &&
        sel.id !== pair.targetId;

      if (obsValid && tgtValid && obs && tgt && !unrelatedUnitSelected) {
        return {
          actorLabel: `${formatFull(obs)} -> ${formatFull(tgt)}`,
          badgeText: `${obs.code} → ${tgt.code}`,
        };
      }
    }

    if (sel?.kind === "unit" && state.units[sel.id]) {
      const unit = this.store.findUnitProfile(sel.id);
      if (unit) {
        return {
          actorLabel: formatFull(unit),
          badgeText: `[${unit.code}] ${unit.name}`,
        };
      }
    }

    return {
      actorLabel: "Table",
      badgeText: "Table",
    };
  }

  private handleExecuteRoll(): void {
    const state = this.store.getState();
    const rulesetDice = this.store.getRuleset().dice;
    const { actorLabel } = this.resolveRollActorContext();

    const entry = rollDicePool({
      rulesetDice,
      mode: this.diceMode,
      diceMod: this.diceMod,
      armourMod: this.diceMode === "action" ? 0 : this.armourMod,
      flatMod: this.flatMod,
      turn: state.turn,
      actorLabel,
    });

    this.store.recordRoll(entry);
  }

  private syncDiceTray(): void {
    const state = this.store.getState();
    const diceCfg = this.store.getRuleset().dice;
    const { actorLabel, badgeText } = this.resolveRollActorContext();

    this.diceActorBadgeEl.textContent = badgeText;
    this.diceActorBadgeEl.title = `Roll Actor Context: ${actorLabel}`;

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-mode]")
      .forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.diceMode === this.diceMode);
      });

    if (this.diceMode === "action") {
      const sel = this.store.getSelection();
      const selProfile =
        sel?.kind === "unit" ? this.store.findUnitProfile(sel.id) : undefined;
      const sideShaken = Boolean(
        selProfile && state.sideState?.[selProfile.side]?.shaken
      );
      const taediumRisky = Boolean(
        selProfile &&
          state.activeActivation?.unitId === selProfile.id &&
          state.activeActivation.taediumRiskyPending
      );
      const riskySuffix = taediumRisky
        ? " • ⚡ RISKY (Taedium Operandi)"
        : sideShaken
        ? " • ⚠ RISKY (Warband Shaken)"
        : "";
      this.diceThresholdsHintEl.textContent = `Target ${diceCfg.successTarget}+ Success • ${diceCfg.critTarget}+ Critical${riskySuffix}`;
    } else {
      const b = diceCfg.injuryBrackets;
      this.diceThresholdsHintEl.textContent = `≤${b.noEffectMax} No Effect • ${
        b.noEffectMax + 1
      }–${b.minorMax} Minor • ${b.minorMax + 1}–${b.downMax} Down • ${
        b.downMax + 1
      }+ OoA`;
    }

    const poolDesc = describeDicePool(this.diceMode, this.diceMod);
    this.diceModValEl.textContent = `${formatSignedInt(this.diceMod)} DICE`;
    this.diceModValEl.classList.toggle("mod-pos", this.diceMod > 0);
    this.diceModValEl.classList.toggle("mod-neg", this.diceMod < 0);
    this.diceModDecBtn.disabled = this.diceMod <= MIN_DICE_MOD;
    this.diceModIncBtn.disabled = this.diceMod >= MAX_DICE_MOD;

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-dice-quick-mod]")
      .forEach((btn) => {
        const val = Number(btn.dataset.diceQuickMod ?? "NaN");
        btn.classList.toggle("active", val === this.diceMod);
      });

    this.dicePoolDescEl.textContent = poolDesc.summaryText;
    this.dicePoolDescEl.classList.toggle("pool-pos", this.diceMod > 0);
    this.dicePoolDescEl.classList.toggle("pool-neg", this.diceMod < 0);

    const showArmour = this.diceMode !== "action";
    this.diceArmourBlockEl.classList.toggle("hidden", !showArmour);
    if (showArmour) {
      this.root
        .querySelectorAll<HTMLButtonElement>("[data-dice-armour]")
        .forEach((btn) => {
          const val = Number(btn.dataset.diceArmour ?? "NaN");
          btn.classList.toggle("active", val === this.armourMod);
        });
    }

    this.flatModValEl.textContent = formatSignedInt(this.flatMod);
    this.flatModValEl.classList.toggle("mod-pos", this.flatMod > 0);
    this.flatModValEl.classList.toggle("mod-neg", this.flatMod < 0);
    this.flatModDecBtn.disabled = this.flatMod <= MIN_FLAT_MOD;
    this.flatModIncBtn.disabled = this.flatMod >= MAX_FLAT_MOD;

    const modeActionTag =
      this.diceMode === "action"
        ? "ACTION"
        : this.diceMode === "injury"
        ? "INJURY"
        : "BLOODBATH";
    this.diceRollBtn.textContent = `🎲 ROLL ${modeActionTag} (${poolDesc.poolSize}D6)`;
    this.diceRollBtn.classList.toggle(
      "bloodbath-roll",
      this.diceMode === "bloodbath"
    );

    this.diceResetBtn.disabled =
      this.diceMod === 0 && this.armourMod === 0 && this.flatMod === 0;

    this.renderLatestRollBanner(state.rollLog[0] ?? null);
    this.renderRollHistoryList(state.rollLog);
    this.renderCombatLogList(state.combatLog ?? []);
  }

  private renderCombatLogList(entries: CombatLogEntry[]): void {
    this.combatLogCountEl.textContent = `Combat Log (${entries.length}/${MAX_COMBAT_LOG_ENTRIES})`;
    this.combatLogClearBtn.disabled = entries.length === 0;

    if (entries.length === 0) {
      this.combatLogListEl.innerHTML = `<div class="rs-micro-hint">No combat attacks resolved yet.</div>`;
      return;
    }

    this.combatLogListEl.innerHTML = entries
      .map((entry) => {
        const subBadge =
          entry.subAttackTotal && entry.subAttackTotal > 1
            ? ` [${entry.subAttackIndex}/${entry.subAttackTotal}]`
            : "";
        const outBadge = entry.actionOutcome ?? "HIT";
        const outCls =
          outBadge === "CRITICAL"
            ? "outcome-critical"
            : outBadge === "SUCCESS" ||
              outBadge === "AUTO_SUCCESS" ||
              outBadge === "NO_ROLL"
            ? "outcome-success"
            : "outcome-fail";
        const actionBreakdown = formatCompactActionRollSummary({
          outcome: entry.actionOutcome,
          total: entry.actionTotal,
          allDice: entry.actionDice,
          poolDesc: entry.actionPoolDesc,
        });
        const tgtLines = entry.targets
          .map((t) => {
            const splash = t.isMeleeChainSplash
              ? " [1\" Chain]"
              : t.isFriendlySplash
              ? " [Friendly]"
              : "";
            const bld =
              t.bloodPlaced > 0 ? ` (+${t.bloodPlaced} Blood)` : "";
            const sinNote = t.sinGainedByAttacker
              ? ` (+${t.sinGainedByAttacker} Sin)`
              : t.sinStrippedByOpponent
              ? ` (-${t.sinStrippedByOpponent} Sin)`
              : "";
            const injBreakdown = formatCompactInjuryRollSummary({
              total: t.injuryTotal,
              allDice: t.injuryDice,
              poolDesc: t.injuryPoolDesc,
              flatMod: t.injuryFlatMod,
            });
            const injNote = injBreakdown ? ` — ${injBreakdown}` : "";
            const ledgeNote = t.ledgeCheck
              ? t.ledgeCheck.passed
                ? ` [Ledge Save: Held]`
                : ` [Ledge Fall -${(t.ledgeCheck.dropInches ?? 3).toFixed(1)}"${
                    t.ledgeCheck.fallOutcomeLabel
                      ? `: ${t.ledgeCheck.fallOutcomeLabel}`
                      : ""
                  }]`
              : "";
            const pullFallNote = t.forcedPullFall
              ? ` [Pulled Off -${t.forcedPullFall.dropInches.toFixed(1)}"${
                  t.forcedPullFall.fallOutcomeLabel
                    ? `: ${t.forcedPullFall.fallOutcomeLabel}`
                    : ""
                }]`
              : "";
            return `<div class="cbt-log-tgt">↳ <strong>[${escapeHtml(
              t.code
            )}]</strong>${escapeHtml(splash)}: <strong>${escapeHtml(
              t.outcomeLabel
            )}</strong>${escapeHtml(bld)}${escapeHtml(sinNote)}${escapeHtml(
              injNote
            )}${escapeHtml(ledgeNote)}${escapeHtml(pullFallNote)}</div>`;
          })
          .join("");

        return `
          <div class="roll-hist-row">
            <div class="roll-hist-top">
              <span class="roll-hist-turn">T${entry.turn}</span>
              <span class="roll-hist-actor" title="${escapeHtml(
                `${entry.attackerLabel} • ${entry.weaponOrSpellLabel} → ${entry.targetLabel}`
              )}">${escapeHtml(entry.attackerLabel)} • ${escapeHtml(
          entry.weaponOrSpellLabel
        )}${escapeHtml(subBadge)}</span>
              <span class="outcome-badge compact ${outCls}">${escapeHtml(
          outBadge
        )}</span>
            </div>
            <div class="roll-hist-bottom">
              <span>→ ${escapeHtml(entry.targetLabel)}${
          entry.rangeInches !== undefined
            ? ` (${entry.rangeInches.toFixed(1)}")`
            : ""
        }${actionBreakdown ? ` · ${escapeHtml(actionBreakdown)}` : ""}</span>
            </div>
            ${tgtLines}
          </div>
        `;
      })
      .join("");
  }

  private renderLatestRollBanner(latest: RollLogEntry | null): void {
    if (!latest) {
      this.diceLatestEl.innerHTML = `
        <div class="dice-latest-empty">
          No rolls yet — set pool &amp; modifiers above and click <strong>ROLL</strong>.
        </div>
      `;
      return;
    }

    const modeBadgeLabel = formatRollLogModeLabel(latest, false);
    const modeClass = getRollLogModeBadgeClass(latest);
    const outcomeClass = getOutcomeBadgeClass(latest.outcome);

    const diceTilesHtml = latest.allDice
      .map((die) => {
        if (die.kept) {
          const sixClass = die.value === 6 ? " die-six" : "";
          return `<div class="die-tile kept${sixClass}" title="Kept d6: ${die.value}"><span>${die.value}</span></div>`;
        }
        return `<div class="die-tile dropped" title="Dropped d6: ${die.value}"><span>${die.value}</span></div>`;
      })
      .join("");

    const keptFaces = latest.allDice
      .filter((d) => d.kept)
      .map((d) => d.value);
    const mathParts: string[] = [
      `Kept (${keptFaces.join(" + ")}) = ${latest.keptSum}`,
    ];
    if (latest.mode !== "action" && latest.armourMod !== 0) {
      mathParts.push(`Arm ${formatSignedInt(latest.armourMod)}`);
    }
    if (latest.flatMod !== 0) {
      mathParts.push(`Flat ${formatSignedInt(latest.flatMod)}`);
    }

    this.diceLatestEl.innerHTML = `
      <div class="dice-latest-head">
        <div class="dice-latest-meta">
          <span class="roll-mode-pill ${modeClass}">${modeBadgeLabel}</span>
          <span class="dice-latest-actor" title="${escapeHtml(
            `Turn ${latest.turn} • ${latest.actorLabel}`
          )}">T${latest.turn} • ${escapeHtml(latest.actorLabel)}</span>
        </div>
        <span class="outcome-badge ${outcomeClass}">${escapeHtml(
          latest.outcomeLabel
        )}</span>
      </div>

      <div class="dice-tiles-row">
        ${diceTilesHtml}
      </div>

      <div class="dice-math-row">
        <span class="dice-math-expr">${escapeHtml(mathParts.join(" · "))}</span>
        <span class="dice-math-total">Total <strong>${latest.total}</strong></span>
      </div>
    `;
  }

  private renderRollHistoryList(rollLog: RollLogEntry[]): void {
    this.diceHistoryCountEl.textContent = `Roll History (${rollLog.length}/${MAX_ROLL_LOG_ENTRIES})`;
    this.diceClearLogBtn.disabled = rollLog.length === 0;

    if (rollLog.length === 0) {
      this.diceHistoryListEl.innerHTML = `<div class="rs-micro-hint">Roll history is empty.</div>`;
      return;
    }

    this.diceHistoryListEl.innerHTML = rollLog
      .map((entry) => {
        const shortMode = formatRollLogModeLabel(entry, true);
        const modeClass = getRollLogModeBadgeClass(entry);
        const outcomeClass = getOutcomeBadgeClass(entry.outcome);

        const keptStr = entry.allDice
          .filter((d) => d.kept)
          .map((d) => d.value)
          .join(", ");
        const droppedVals = entry.allDice
          .filter((d) => !d.kept)
          .map((d) => d.value);
        const droppedHtml =
          droppedVals.length > 0
            ? ` <span class="hist-dropped" title="Dropped dice">${droppedVals.join(
                ", "
              )}</span>`
            : "";

        const modTags: string[] = [formatDiceModTag(entry.diceMod)];
        if (entry.mode !== "action" && entry.armourMod !== 0) {
          modTags.push(`${formatSignedInt(entry.armourMod)} Arm`);
        }
        if (entry.flatMod !== 0) {
          modTags.push(`${formatSignedInt(entry.flatMod)} Flat`);
        }
        const modsHtml = `<span class="hist-mods">(${escapeHtml(
          modTags.join(", ")
        )})</span>`;

        return `
          <div class="roll-hist-row">
            <div class="roll-hist-top">
              <span class="roll-hist-turn">T${entry.turn}</span>
              <span class="roll-mode-pill compact ${modeClass}">${shortMode}</span>
              <span class="roll-hist-actor" title="${escapeHtml(
                entry.actorLabel
              )}">${escapeHtml(entry.actorLabel)}</span>
              <span class="outcome-badge compact ${outcomeClass}">${escapeHtml(
                entry.outcomeLabel
              )}</span>
            </div>
            <div class="roll-hist-bottom">
              <span class="hist-dice">[${keptStr}]${droppedHtml}</span>
              ${modsHtml}
              <span class="hist-total">= <strong>${entry.total}</strong></span>
            </div>
          </div>
        `;
      })
      .join("");
  }
}

export function formatRollLogModeLabel(
  entry: Pick<RollLogEntry, "mode" | "allDice">,
  compact = false
): string {
  const keptCount = entry.allDice.filter((d) => d.kept).length;
  if (entry.mode === "action") {
    return compact ? "ACT" : "ACTION 2D6";
  }
  if (entry.mode === "bloodbath") {
    if (keptCount >= 4) return "BLOODBATH 4D6";
    if (keptCount === 2) return compact ? "BB 2D6" : "BLOODBATH 2D6";
    return "BLOODBATH 3D6";
  }
  if (keptCount >= 3) {
    return "DEADLY 3D6";
  }
  if (keptCount === 1) {
    return compact ? "INJ 1D6" : "INJURY 1D6";
  }
  return compact ? "INJ" : "INJURY 2D6";
}

export function getRollLogModeBadgeClass(
  entry: Pick<RollLogEntry, "mode" | "allDice">
): string {
  if (entry.mode === "bloodbath") return "roll-mode-bloodbath";
  const keptCount = entry.allDice.filter((d) => d.kept).length;
  if (entry.mode === "injury" && keptCount >= 3) return "roll-mode-deadly";
  return "roll-mode-std";
}

function getOutcomeBadgeClass(outcome: RollLogEntry["outcome"]): string {
  switch (outcome) {
    case "CRITICAL":
      return "outcome-critical";
    case "SUCCESS":
      return "outcome-success";
    case "FAIL":
      return "outcome-fail";
    case "NO_EFFECT":
      return "outcome-no-effect";
    case "MINOR_HIT":
      return "outcome-minor";
    case "DOWN":
      return "outcome-down";
    case "OUT_OF_ACTION":
      return "outcome-ooa";
  }
}

function setInputValueIfUnfocused(
  input: HTMLInputElement | null,
  nextValue: string
): void {
  if (!input) return;
  if (document.activeElement === input) return;
  if (input.value !== nextValue) {
    input.value = nextValue;
  }
}

function bindBlurOnEnter(input: HTMLInputElement): void {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });
}

function formatCompactBaseLabel(base: BaseShape): string {
  if (base.kind === "round") {
    return `${base.mm}mm`;
  }
  if (base.kind === "oval") {
    return `${base.widthMm}×${base.lengthMm}mm`;
  }
  return formatBaseLabel(base);
}

function formatStatusFlagPillLabel(
  flagDef: { id: string; label: string; halvesHeight?: boolean },
  includeHalfHeight: boolean
): string {
  const icon = STATUS_FLAG_ICONS[flagDef.id] ?? "";
  const suffix = includeHalfHeight && flagDef.halvesHeight ? " (½H)" : "";
  return `${icon ? `${icon} ` : ""}${flagDef.label}${suffix}`;
}

function isCampaignUnitOrRoster(
  state: MatchState,
  profile: UnitProfile
): boolean {
  if (
    (profile.loadout?.advancements?.length ?? 0) > 0 ||
    (profile.loadout?.injuries?.length ?? 0) > 0
  ) {
    return true;
  }
  if (state.matchConfig?.provingGround) {
    return false;
  }
  const roster = state.rosters[profile.side];
  if (!roster) return false;
  if (
    roster.profiles.some(
      (p) =>
        (p.loadout?.advancements?.length ?? 0) > 0 ||
        (p.loadout?.injuries?.length ?? 0) > 0
    )
  ) {
    return true;
  }
  let totalDucats = 0;
  let totalGlory = 0;
  for (const p of roster.profiles) {
    totalDucats += p.stats?.costDucats ?? p.ducats ?? 0;
    totalGlory += p.stats?.costGlory ?? p.glory ?? 0;
  }
  return totalDucats > 800 || totalGlory > 6;
}

function isCourtOrGoeticContext(
  state: MatchState,
  profile: UnitProfile,
  effectiveFid: string | null
): boolean {
  const fids = [
    effectiveFid ?? "",
    state.rosters.south.faction ?? "",
    state.rosters.north.faction ?? "",
  ];
  if (fids.some((f) => f.toLowerCase().includes("courtofthesevenheadedserpent"))) {
    return true;
  }
  if (
    profile.keywords.some((k) => {
      const up = k.trim().toUpperCase();
      return up === "DEMONIC" || up === "GOETIC" || up === "COURT";
    })
  ) {
    return true;
  }
  if (
    (profile.loadout?.upgrades ?? []).some((u) =>
      u.id.toLowerCase().includes("goetic")
    )
  ) {
    return true;
  }
  return false;
}

function isBlackGrailContext(
  state: MatchState,
  profile: UnitProfile,
  effectiveFid: string | null
): boolean {
  const fids = [
    effectiveFid ?? "",
    state.rosters.south.faction ?? "",
    state.rosters.north.faction ?? "",
  ];
  if (fids.some((f) => f.toLowerCase().includes("cultoftheblackgrail"))) {
    return true;
  }
  return profile.keywords.some((k) => {
    const up = k.trim().toUpperCase();
    return up === "BLACK GRAIL" || up === "INFECTED";
  });
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
