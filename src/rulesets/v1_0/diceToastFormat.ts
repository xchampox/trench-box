import type { RolledDie } from "../../engine/types";

export interface DiceRollBreakdownInput {
  allDice?: readonly RolledDie[];
  diceRolled?: readonly number[];
  /** Optional fixed die values substituted pre-roll (e.g. Piece of Silver `[6]`). */
  fixedDieValues?: readonly number[];
  netDiceDiff?: number;
  poolDesc?: string;
  total?: number;
  /** Optional action outcome (`"NO_ROLL"`, `"AUTO_SUCCESS"`, etc.) for roll-free outcomes. */
  outcome?: string | null;
  /** Optional explicit mode ("normal" | "deadly" | "bloodbath" | "action" | "injury"). */
  mode?: "normal" | "deadly" | "bloodbath" | "action" | "injury";
}

/**
 * Formats a human-readable hit outcome label for toast roll summaries,
 * matching `.combat-hud-log` parity (`"NO_ROLL"` -> `"Auto (No Roll)"`).
 */
export function formatToastActionOutcome(
  outcome?: string | null,
  fallback = "OK"
): string {
  if (!outcome) return fallback;
  switch (outcome.trim().toUpperCase()) {
    case "NO_ROLL":
      return "Auto (No Roll)";
    case "AUTO_SUCCESS":
    case "AUTO_HIT":
      return "Auto-Hit";
    case "BLOOD_ONLY":
      return "🩸 +1 Blood";
    case "INFECTION_ONLY":
      return "☣ +1 Infection";
    case "SIN_ONLY":
      return "😈 +1 Sin";
    case "NO_EFFECT":
      return "No Effect";
    case "MINOR_HIT":
      return "Minor Hit";
    case "DOWN":
    case "TAKEN_DOWN":
      return "Down";
    case "OUT_OF_ACTION":
      return "Out of Action";
    default:
      return outcome;
  }
}

function inferSignedDiceMod(
  allDice?: readonly RolledDie[],
  poolDesc?: string,
  explicitDiff?: number
): number {
  if (typeof explicitDiff === "number" && Number.isFinite(explicitDiff)) {
    return Math.round(explicitDiff);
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

/**
 * Shared rolled `XD6` die-face breakdown formatter for all user-facing roll toasts
 * (Combat Hit / Miss / Scatter / Fumble / Injury, `★ Actions`, Risky `Dash`,
 * Stunts / Climb / Jump / Diving Charge, Retreat Free Strikes, and Morale).
 *
 * Examples:
 * - `2D6 [1, 2] → 3`
 * - `3D6 (+1D) [5, 3, 1] → 8`
 * - `3D6 (-1D) [6, 4, 2] → 6`
 * - `3D6 Deadly [6, 5, 2] → 13`
 * - `4D6 Bloodbath (+1D) [6, 5, 4, 2] → 15`
 */
export function formatDiceRollBreakdown(input: DiceRollBreakdownInput): string {
  const faces: number[] =
    input.allDice && input.allDice.length > 0
      ? input.allDice.map((d) => d.value)
      : input.diceRolled && input.diceRolled.length > 0
      ? [...input.diceRolled]
      : [];

  if (faces.length === 0) {
    if (input.outcome === "NO_ROLL") return "Auto (No Roll)";
    if (input.outcome === "AUTO_SUCCESS") return "Auto-Hit";
    return "";
  }

  const keptCount =
    input.allDice && input.allDice.length > 0
      ? input.allDice.filter((d) => d.kept).length
      : faces.length;
  const keptSum =
    input.allDice && input.allDice.length > 0
      ? input.allDice
          .filter((d) => d.kept)
          .reduce((sum, d) => sum + d.value, 0)
      : faces.reduce((sum, v) => sum + v, 0);

  const total =
    typeof input.total === "number" && Number.isFinite(input.total)
      ? Math.round(input.total)
      : keptSum;

  const netDiff = inferSignedDiceMod(
    input.allDice,
    input.poolDesc,
    input.netDiceDiff
  );
  const isDeadly =
    input.mode === "deadly" ||
    Boolean(input.poolDesc && /\bdeadly\b/i.test(input.poolDesc));
  const isBloodbath =
    !isDeadly &&
    (input.mode === "bloodbath" ||
      Boolean(input.poolDesc && /\bbloodbath\b/i.test(input.poolDesc)) ||
      (keptCount >= 3 && input.mode === "injury"));

  const tags: string[] = [];
  if (isDeadly) tags.push("Deadly");
  else if (isBloodbath) tags.push("Bloodbath");
  if (netDiff !== 0) {
    tags.push(`(${netDiff > 0 ? `+${netDiff}` : `${netDiff}`}D)`);
  }

  const tagSuffix = tags.length > 0 ? ` ${tags.join(" ")}` : "";
  const silverSuffix =
    input.fixedDieValues && input.fixedDieValues.includes(6)
      ? " [🪙 Silver 6]"
      : "";
  return `${faces.length}D6${tagSuffix} [${faces.join(", ")}] → ${total}${silverSuffix}`;
}
