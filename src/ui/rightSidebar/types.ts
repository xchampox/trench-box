import { formatSignedInt } from "../../engine/dice";
import { formatBaseLabel } from "../../engine/geometry";
import type { BaseShape, RolledDie, RollLogEntry } from "../../engine/types";
import type { ToastTone } from "../toastManager";

export type RightSidebarTab = "inspector" | "match" | "dice_log";

export interface RightSidebarCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onOpenPasteModal: () => void;
  onLayoutResize?: () => void;
  onInspect3D?: (target: { kind: "terrain" | "marker"; id: string }) => void;
  onHoverPartnerUnit?: (
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ) => void;
}

export interface InheritedWarbandRuleEntry {
  id: string;
  name: string;
  rulesText: string;
  sourceFactionName: string;
}

export const STANDARD_TERRAIN_TAGS = [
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

export const QUICK_Z_PILLS = [-1, 0, 3, 4] as const;
export const QUICK_DICE_MOD_PILLS = [-2, -1, 0, 1, 2] as const;

export const STATUS_FLAG_ICONS: Readonly<Record<string, string>> = {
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

export const EXTRA_DISPLAY_STATUS_LABELS: Readonly<Record<string, string>> = {
  hidden_stealth: "Hidden",
  faded_stealth: "Faded",
  satchel_charge_spent: "Satchel Spent",
  rpg_spent: "RPG Spent",
  memento_mori_spent: "Memento Mori Spent",
  millstone_freed: 'Millstone Freed (+1" Move)',
  sacrificial_lamb_spent: "Sacrificial Lamb Spent",
};

export const INLINE_MARKER_SHORT_LABELS: Readonly<Record<string, string>> = {
  blood: "Blood",
  blessing: "Bless",
  sin: "Sin",
  infection: "Infection",
};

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

export function formatDiceModTag(mod: number): string {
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
      input.flatMod < 0 ? `${input.flatMod} Arm` : `+${input.flatMod} Flat`
    );
  }
  return `Inj ${total} [${faces}] (${parts.join(", ")})`;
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

export function getOutcomeBadgeClass(outcome: RollLogEntry["outcome"]): string {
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

export function setInputValueIfUnfocused(
  input: HTMLInputElement | null,
  nextValue: string
): void {
  if (!input) return;
  if (document.activeElement === input) return;
  if (input.value !== nextValue) {
    input.value = nextValue;
  }
}

export function bindBlurOnEnter(input: HTMLInputElement): void {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });
}

export function formatCompactBaseLabel(base: BaseShape): string {
  if (base.kind === "round") {
    return `${base.mm}mm`;
  }
  if (base.kind === "oval") {
    return `${base.widthMm}×${base.lengthMm}mm`;
  }
  return formatBaseLabel(base);
}

export function formatStatusFlagPillLabel(
  flagDef: { id: string; label: string; halvesHeight?: boolean },
  includeHalfHeight: boolean
): string {
  const icon = STATUS_FLAG_ICONS[flagDef.id] ?? "";
  const suffix = includeHalfHeight && flagDef.halvesHeight ? " (½H)" : "";
  return `${icon ? `${icon} ` : ""}${flagDef.label}${suffix}`;
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
