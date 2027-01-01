import type {
  ActionRollOutcome,
  DiceRollMode,
  DiceRulesConfig,
  InjuryRollOutcome,
  RolledDie,
  RollLogEntry,
} from "./types";

export const MIN_DICE_MOD = -6;
export const MAX_DICE_MOD = 6;
export const MIN_FLAT_MOD = -5;
export const MAX_FLAT_MOD = 5;

export interface RollDiceInput {
  rulesetDice: DiceRulesConfig;
  mode: DiceRollMode;
  diceMod: number;
  armourMod?: number;
  flatMod?: number;
  /** Optional Critical threshold override for Attack rolls only (e.g. `11` under Pride `Proud Standard`). */
  critTargetOverride?: number;
  /** Optional fixed die faces (1..6) substituted into the pool before rolling remaining dice (action rolls only). */
  fixedDieValues?: readonly number[];
  turn: number;
  actorLabel: string;
  rng?: () => number;
}

export interface DicePoolDescription {
  keepCount: number;
  poolSize: number;
  keepDirection: "highest" | "lowest";
  diceMod: number;
  summaryText: string;
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function formatSignedInt(value: number): string {
  const n = Math.round(value);
  return n > 0 ? `+${n}` : `${n}`;
}

export function getBaseKeepCount(mode: DiceRollMode): number {
  return mode === "bloodbath" ? 3 : 2;
}

/**
 * Clamps armour modifier strictly against `rulesetDice.armourCap` (no hardcoded cap).
 */
export function clampArmourMod(
  armourMod: number,
  rulesetDice: DiceRulesConfig
): number {
  const minArmour = -Math.abs(Math.round(rulesetDice.armourCap));
  return clampInt(armourMod, minArmour, 0);
}

/**
 * Generates quick Armour pill values `[0, -1, ..., armourCap]` strictly from `rulesetDice.armourCap`.
 */
export function getArmourPillValues(rulesetDice: DiceRulesConfig): number[] {
  const maxSteps = Math.abs(Math.round(rulesetDice.armourCap));
  const pills: number[] = [];
  for (let i = 0; i <= maxSteps; i++) {
    pills.push(i === 0 ? 0 : -i);
  }
  return pills;
}

export function describeDicePool(
  mode: DiceRollMode,
  rawDiceMod: number
): DicePoolDescription {
  const diceMod = clampInt(rawDiceMod, MIN_DICE_MOD, MAX_DICE_MOD);
  const keepCount = getBaseKeepCount(mode);
  const poolSize = keepCount + Math.abs(diceMod);
  const keepDirection = diceMod >= 0 ? "highest" : "lowest";

  let summaryText: string;
  if (diceMod === 0) {
    summaryText = `0 DICE → Roll ${poolSize}d6, keep ${keepCount}`;
  } else if (diceMod > 0) {
    summaryText = `+${diceMod} DICE → Roll ${poolSize}d6, keep ${keepCount} highest`;
  } else {
    summaryText = `${diceMod} DICE → Roll ${poolSize}d6, keep ${keepCount} lowest`;
  }

  return {
    keepCount,
    poolSize,
    keepDirection,
    diceMod,
    summaryText,
  };
}

export function classifyActionTotal(
  total: number,
  rulesetDice: DiceRulesConfig,
  critTargetOverride?: number
): { outcome: ActionRollOutcome; outcomeLabel: string } {
  const critTarget = critTargetOverride ?? rulesetDice.critTarget;
  if (total >= critTarget) {
    return { outcome: "CRITICAL", outcomeLabel: "Critical" };
  }
  if (total >= rulesetDice.successTarget) {
    return { outcome: "SUCCESS", outcomeLabel: "Success" };
  }
  return { outcome: "FAIL", outcomeLabel: "Fail" };
}

export function classifyInjuryTotal(
  total: number,
  rulesetDice: DiceRulesConfig
): { outcome: InjuryRollOutcome; outcomeLabel: string } {
  const { noEffectMax, minorMax, downMax } = rulesetDice.injuryBrackets;
  if (total <= noEffectMax) {
    return { outcome: "NO_EFFECT", outcomeLabel: "No Effect" };
  }
  if (total <= minorMax) {
    return { outcome: "MINOR_HIT", outcomeLabel: "Minor Hit" };
  }
  if (total <= downMax) {
    return { outcome: "DOWN", outcomeLabel: "Down" };
  }
  return { outcome: "OUT_OF_ACTION", outcomeLabel: "Out of Action" };
}

function makeRollId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `roll_${Date.now().toString(36)}_${rand}`;
}

function rollSingleD6(rng: () => number): number {
  const r = rng();
  const face = Math.floor(r * 6) + 1;
  return Math.max(1, Math.min(6, face));
}

/**
 * Pure ruleset-driven 2D6 / 3D6 Bloodbath pool roller.
 * Reads all classification thresholds and armour cap strictly from `input.rulesetDice`.
 */
export function rollDicePool(input: RollDiceInput): RollLogEntry {
  const { rulesetDice, mode } = input;
  const diceMod = clampInt(input.diceMod, MIN_DICE_MOD, MAX_DICE_MOD);
  const flatMod = clampInt(input.flatMod ?? 0, MIN_FLAT_MOD, MAX_FLAT_MOD);
  const armourMod =
    mode === "action"
      ? 0
      : clampArmourMod(input.armourMod ?? 0, rulesetDice);

  const keepCount = getBaseKeepCount(mode);
  const poolSize = keepCount + Math.abs(diceMod);
  const rng = input.rng ?? Math.random;

  const rolledValues: number[] = [];
  const appliedFixed: number[] = [];
  if (mode === "action" && input.fixedDieValues && input.fixedDieValues.length > 0) {
    for (const rawFix of input.fixedDieValues) {
      if (appliedFixed.length >= poolSize) break;
      if (typeof rawFix === "number" && Number.isFinite(rawFix)) {
        const clamped = clampInt(rawFix, 1, 6);
        appliedFixed.push(clamped);
        rolledValues.push(clamped);
      }
    }
  }
  while (rolledValues.length < poolSize) {
    rolledValues.push(rollSingleD6(rng));
  }

  // Sort indices descending when keeping highest (diceMod >= 0), or ascending when keeping lowest (diceMod < 0)
  const indices = rolledValues.map((_, idx) => idx);
  if (diceMod >= 0) {
    indices.sort((a, b) => rolledValues[b] - rolledValues[a] || a - b);
  } else {
    indices.sort((a, b) => rolledValues[a] - rolledValues[b] || a - b);
  }

  const allDice: RolledDie[] = indices.map((origIdx, rank) => ({
    value: rolledValues[origIdx],
    kept: rank < keepCount,
  }));

  const keptSum = allDice.reduce(
    (sum, die) => (die.kept ? sum + die.value : sum),
    0
  );
  const total = keptSum + armourMod + flatMod;

  const { outcome, outcomeLabel } =
    mode === "action"
      ? classifyActionTotal(total, rulesetDice, input.critTargetOverride)
      : classifyInjuryTotal(total, rulesetDice);

  const turn = Number.isFinite(input.turn)
    ? Math.max(1, Math.round(input.turn))
    : 1;
  const actorLabel = (input.actorLabel ?? "").trim().slice(0, 220) || "Table";

  return {
    id: makeRollId(),
    timestamp: Date.now(),
    turn,
    mode,
    actorLabel,
    diceMod,
    armourMod,
    flatMod,
    allDice,
    ...(appliedFixed.length > 0 ? { fixedDieValues: appliedFixed } : {}),
    keptSum,
    total,
    outcome,
    outcomeLabel,
  };
}
