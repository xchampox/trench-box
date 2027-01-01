import {
  computeNetInjuryModifier,
  resolveCombatActionRoll,
  resolveTargetInjury,
  type ResolvedCombatActionRoll,
  type ResolvedTargetInjury,
} from "./combat";
import type {
  ClimbEvent,
  DangerousTerrainEvent,
  DiceRulesConfig,
  GapJumpEvent,
  LedgeDropProximity,
  MovementRulesConfig,
  Point2D,
  RollLogEntry,
} from "./types";

/* ============================================================================
 * Rules-Agnostic 3D Verticality & Environmental Stunt Resolution Engine
 * ----------------------------------------------------------------------------
 * ZERO hardcoded faction, warband, weapon, item, or skill names live here.
 * All ruleset traits (+1D Mountaineer/Athletic/Agile, FLYING fall immunity,
 * NEGATE DANGEROUS TERRAIN, DEMONIC/NEGATE FIRE, Armour/Tough/Golem) are
 * passed in as normalized descriptors.
 * ========================================================================== */

export interface EnvironmentalTargetDefenseSpec {
  targetCurrentBlood: number;
  targetCurrentBlessing: number;
  targetCurrentSin?: number;
  targetIsAlreadyDown: boolean;
  targetIsActiveInActivation: boolean;
  nonImperviousArmourMod: number;
  imperviousArmourMod: number;
  defenderReactionFlatMod?: number;
  manualFlatMod?: number;
  targetBlessingSpent?: number;
  useBloodbath?: boolean;
  extraBloodDiceSpent?: number;
  targetNegatesFire?: boolean;
  targetNegatesGas?: boolean;
  targetNegatesShrapnel?: boolean;
  targetIsGolem?: boolean;
  targetHasUnspentTough?: boolean;
  targetHasStandfast?: boolean;
  targetInSoporificSmog?: boolean;
  naamahriteMinorAsNoEffect?: boolean;
  oracleBeastCloakUsed?: boolean;
  perversionSinStripped?: number;
}

export type StuntKind =
  | "sheer_climb"
  | "gap_jump"
  | "falling_injury"
  | "diving_charge"
  | "ledge_knockdown"
  | "dangerous_terrain";

export interface ResolvedStuntOutcome {
  kind: StuntKind;
  passed: boolean;
  skippedRoll: boolean;
  actionRoll: ResolvedCombatActionRoll | null;
  injuryResult: ResolvedTargetInjury | null;
  relocateTo: { x: number; y: number; z: number } | null;
  clampedMoveSpentInches?: number;
  markerDeltas: Record<string, number>;
  /** Optional cross-unit marker deductions (e.g. warband Sin donor spending for pre-roll boost). */
  extraMarkerDeductions?: Array<{
    unitId: string;
    markerId: string;
    amount: number;
  }>;
  addFlags: string[];
  removeFlags: string[];
  setOracleCloakUsedTurn?: number;
  setsDivingChargeBonusPending: boolean;
  consumesCharmOfAcedia?: boolean;
  endsActivation: boolean;
  /** On Ledge Knockdown failure where the Fall itself knocked the standing unit Down before the triggering Down applied (+1 extra Blood for already-Down). */
  extraAlreadyDownBloodFromTrigger?: number;
  summary: string;
  notes: string[];
  rollLogEntries: RollLogEntry[];
}

function makeStuntRollId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

function addMarkerDelta(
  map: Record<string, number>,
  key: string,
  delta: number
): void {
  if (!Number.isFinite(delta) || delta === 0) return;
  const next = (map[key] ?? 0) + Math.round(delta);
  if (next === 0) {
    delete map[key];
  } else {
    map[key] = next;
  }
}

function pushUniqueFlag(flags: string[], flag: string): void {
  if (flag && !flags.includes(flag)) {
    flags.push(flag);
  }
}

function buildActionRollLogEntry(input: {
  turn: number;
  actorLabel: string;
  diceMod: number;
  actionRoll: ResolvedCombatActionRoll;
}): RollLogEntry | null {
  if (input.actionRoll.allDice.length === 0) return null;
  const outcome =
    input.actionRoll.outcome === "CRITICAL"
      ? "CRITICAL"
      : input.actionRoll.outcome === "SUCCESS"
      ? "SUCCESS"
      : "FAIL";
  const outcomeLabel =
    outcome === "CRITICAL"
      ? "Critical"
      : outcome === "SUCCESS"
      ? "Success"
      : "Fail";
  return {
    id: makeStuntRollId("stunt_act"),
    timestamp: Date.now(),
    turn: Math.max(1, Math.round(input.turn)),
    mode: "action",
    actorLabel: input.actorLabel.slice(0, 220),
    diceMod: Math.round(input.diceMod),
    armourMod: 0,
    flatMod: 0,
    allDice: input.actionRoll.allDice.map((d) => ({ ...d })),
    keptSum: input.actionRoll.keptSum,
    total: input.actionRoll.keptSum,
    outcome,
    outcomeLabel,
  };
}

function buildInjuryRollLogEntry(input: {
  turn: number;
  actorLabel: string;
  injury: ResolvedTargetInjury;
  armourMod: number;
  flatMod: number;
}): RollLogEntry | null {
  if (input.injury.allDice.length === 0) return null;
  const outcome =
    input.injury.finalOutcome === "OUT_OF_ACTION"
      ? "OUT_OF_ACTION"
      : input.injury.finalOutcome === "DOWN"
      ? "DOWN"
      : input.injury.finalOutcome === "MINOR_HIT"
      ? "MINOR_HIT"
      : "NO_EFFECT";
  return {
    id: makeStuntRollId("stunt_inj"),
    timestamp: Date.now(),
    turn: Math.max(1, Math.round(input.turn)),
    mode: input.injury.keepCount >= 3 ? "bloodbath" : "injury",
    actorLabel: input.actorLabel.slice(0, 220),
    diceMod: input.injury.totalInjuryDiceMod,
    armourMod: Math.round(input.armourMod),
    flatMod: Math.round(input.flatMod),
    allDice: input.injury.allDice.map((d) => ({ ...d })),
    keptSum: input.injury.keptSum,
    total: input.injury.total,
    outcome,
    outcomeLabel: input.injury.outcomeLabel,
  };
}

function applyInjuryDeltasToOutcome(input: {
  injury: ResolvedTargetInjury;
  defense: EnvironmentalTargetDefenseSpec;
  currentTurn: number;
  markerDeltas: Record<string, number>;
  addFlags: string[];
}): { setOracleCloakUsedTurn?: number } {
  const { injury, defense, currentTurn, markerDeltas, addFlags } = input;
  if (injury.bloodSpentFromTarget > 0) {
    addMarkerDelta(markerDeltas, "blood", -injury.bloodSpentFromTarget);
  }
  if (injury.blessingSpentFromTarget > 0) {
    addMarkerDelta(markerDeltas, "blessing", -injury.blessingSpentFromTarget);
  }
  if (injury.perversionSinStripped > 0) {
    addMarkerDelta(markerDeltas, "sin", -injury.perversionSinStripped);
  }
  if (injury.finalBloodPlacedOnTarget > 0) {
    addMarkerDelta(markerDeltas, "blood", injury.finalBloodPlacedOnTarget);
  }
  if (defense.oracleBeastCloakUsed) {
    addMarkerDelta(markerDeltas, "sin", -3);
  }
  if (injury.spendsToughFlag) {
    pushUniqueFlag(addFlags, "tough_spent");
  }
  if (injury.appliesDownFlag) {
    pushUniqueFlag(addFlags, "down");
  }
  if (injury.appliesOoaFlag) {
    pushUniqueFlag(addFlags, "ooa");
  }
  return defense.oracleBeastCloakUsed
    ? { setOracleCloakUsedTurn: Math.max(1, Math.round(currentTurn)) }
    : {};
}

/* ============================================================================
 * 1. Falling & Jumping Down Injury Resolution (Rulebook pp. 20, 25)
 * ========================================================================== */

export interface ResolveFallingInjuryStuntInput {
  rulesetDice: DiceRulesConfig;
  movementRules: MovementRulesConfig;
  actorLabel: string;
  turn: number;
  dropInches: number;
  fallLandingPos?: Point2D;
  fallLandingZ?: number;
  spentInchesAtDrop?: number;
  immuneToFallInjury: boolean;
  /** e.g. -1 for Athletic / Four Paws */
  traitFallInjuryDiceMod?: number;
  manualInjuryDiceMod?: number;
  defense: EnvironmentalTargetDefenseSpec;
  manualInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export function resolveFallingInjuryStunt(
  input: ResolveFallingInjuryStuntInput
): ResolvedStuntOutcome {
  const {
    rulesetDice,
    movementRules,
    actorLabel,
    turn,
    dropInches,
    immuneToFallInjury,
    defense,
  } = input;

  if (dropInches < movementRules.fallMinDropInches - 1e-6) {
    return {
      kind: "falling_injury",
      passed: true,
      skippedRoll: true,
      actionRoll: null,
      injuryResult: null,
      relocateTo: null,
      markerDeltas: {},
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `Drop ${dropInches.toFixed(1)}" (< ${movementRules.fallMinDropInches}") — safe Open drop, no Falling Injury Roll.`,
      notes: [`Drop ${dropInches.toFixed(1)}" < ${movementRules.fallMinDropInches}": no roll required.`],
      rollLogEntries: [],
    };
  }

  if (immuneToFallInjury) {
    return {
      kind: "falling_injury",
      passed: true,
      skippedRoll: true,
      actionRoll: null,
      injuryResult: null,
      relocateTo: null,
      markerDeltas: {},
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `Drop ${dropInches.toFixed(1)}" — immune to Falling Injury (no roll).`,
      notes: [`Immune to Falling Injury on ${dropInches.toFixed(1)}" drop.`],
      rollLogEntries: [],
    };
  }

  const bonusDiv = Math.max(0.1, movementRules.fallBonusDicePerInches);
  const dropBonusDice = Math.floor((dropInches + 1e-6) / bonusDiv);
  const baseInjuryDiceMod =
    dropBonusDice +
    Math.round(input.traitFallInjuryDiceMod ?? 0) +
    Math.round(input.manualInjuryDiceMod ?? 0);

  const modBreakdown = computeNetInjuryModifier({
    rulesetDice,
    nonImperviousArmourMod: defense.nonImperviousArmourMod,
    imperviousArmourMod: defense.imperviousArmourMod,
    ignoreArmour: false,
    armourPiercingCount: 0,
    weaponFlatMod: 0,
    defenderReactionFlatMod: defense.defenderReactionFlatMod,
    manualFlatMod: defense.manualFlatMod,
  });

  const injury = resolveTargetInjury({
    rulesetDice,
    targetCurrentBlood: defense.targetCurrentBlood,
    targetCurrentBlessing: defense.targetCurrentBlessing,
    targetCurrentSin: defense.targetCurrentSin,
    targetIsAlreadyDown: defense.targetIsAlreadyDown,
    targetIsActiveInActivation: defense.targetIsActiveInActivation,
    useBloodbath: Boolean(defense.useBloodbath),
    extraBloodDiceSpent: defense.extraBloodDiceSpent ?? 0,
    targetBlessingSpent: defense.targetBlessingSpent ?? 0,
    baseInjuryDiceMod,
    netFlatMod: modBreakdown.netFlatMod,
    targetIsGolem: defense.targetIsGolem,
    targetHasUnspentTough: defense.targetHasUnspentTough,
    targetHasStandfast: defense.targetHasStandfast,
    targetInSoporificSmog: defense.targetInSoporificSmog,
    naamahriteMinorAsNoEffect: defense.naamahriteMinorAsNoEffect,
    oracleBeastCloakUsed: defense.oracleBeastCloakUsed,
    perversionSinStripped: defense.perversionSinStripped,
    manualInjuryDice: input.manualInjuryDice,
    rng: input.rng,
  });

  const markerDeltas: Record<string, number> = {};
  const addFlags: string[] = [];
  const cloakPatch = applyInjuryDeltasToOutcome({
    injury,
    defense,
    currentTurn: turn,
    markerDeltas,
    addFlags,
  });

  const stopsMoveAndActivation =
    injury.appliesDownFlag || injury.appliesOoaFlag || injury.endsTargetActivation;
  const endsActivation =
    defense.targetIsActiveInActivation &&
    (injury.appliesDownFlag || injury.appliesOoaFlag || injury.endsTargetActivation);
  if (endsActivation) {
    pushUniqueFlag(addFlags, "activated");
  }

  // Fix #2: If a mid-move >= 3.0" Jump Down Falling Injury results in Down or Out of Action,
  // clamp the unit at `fallLandingPos` right at the base of the drop!
  const relocateTo =
    stopsMoveAndActivation &&
    input.fallLandingPos &&
    typeof input.fallLandingZ === "number"
      ? {
          x: input.fallLandingPos.x,
          y: input.fallLandingPos.y,
          z: input.fallLandingZ,
        }
      : null;

  const rollLogEntries: RollLogEntry[] = [];
  const logEntry = buildInjuryRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • Fall (${dropInches.toFixed(1)}")`,
    injury,
    armourMod: modBreakdown.survivingArmourMod,
    flatMod:
      Math.round(defense.defenderReactionFlatMod ?? 0) +
      Math.round(defense.manualFlatMod ?? 0),
  });
  if (logEntry) rollLogEntries.push(logEntry);

  const notes = [
    `Falling ${dropInches.toFixed(1)}" (+${dropBonusDice} INJURY DICE${
      input.traitFallInjuryDiceMod
        ? `, trait ${input.traitFallInjuryDiceMod > 0 ? "+" : ""}${input.traitFallInjuryDiceMod}D`
        : ""
    }) → ${injury.total} (${injury.outcomeLabel})`,
    ...injury.notes,
  ];

  return {
    kind: "falling_injury",
    passed: !injury.appliesDownFlag && !injury.appliesOoaFlag,
    skippedRoll: false,
    actionRoll: null,
    injuryResult: injury,
    relocateTo,
    ...(relocateTo && typeof input.spentInchesAtDrop === "number"
      ? { clampedMoveSpentInches: input.spentInchesAtDrop }
      : {}),
    markerDeltas,
    addFlags,
    removeFlags: [],
    ...cloakPatch,
    setsDivingChargeBonusPending: false,
    endsActivation,
    summary: `Fall ${dropInches.toFixed(1)}": ${injury.outcomeLabel}${
      injury.finalBloodPlacedOnTarget > 0
        ? ` (+${injury.finalBloodPlacedOnTarget} Blood)`
        : ""
    }`,
    notes,
    rollLogEntries,
  };
}

/* ============================================================================
 * 2. Climbing Sheer Surfaces — Upward & Downward (Rulebook p. 19 & Fix #3)
 * ========================================================================== */

export interface ResolveSheerClimbStuntInput {
  rulesetDice: DiceRulesConfig;
  actorLabel: string;
  turn: number;
  climbEvent: ClimbEvent;
  actionDiceMod: number;
  autoSuccessByCharm?: boolean;
  autoPassClimbAndJump?: boolean;
  bloodSpentForAction?: number;
  blessingSpentForAction?: number;
  manualActionDice?: readonly number[] | null;
  fixedActionDieValues?: readonly number[] | null;
  rng?: () => number;
}

export function resolveSheerClimbStunt(
  input: ResolveSheerClimbStuntInput
): ResolvedStuntOutcome {
  const { rulesetDice, actorLabel, turn, climbEvent } = input;
  const dirLabel = climbEvent.direction === "down" ? "Climb Down" : "Sheer Climb";
  const markerDeltas: Record<string, number> = {};
  if (input.bloodSpentForAction && input.bloodSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blood", -input.bloodSpentForAction);
  }
  if (input.blessingSpentForAction && input.blessingSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blessing", -input.blessingSpentForAction);
  }

  if (input.autoPassClimbAndJump || climbEvent.requiresRiskyRoll === false) {
    return {
      kind: "sheer_climb",
      passed: true,
      skippedRoll: true,
      actionRoll: null,
      injuryResult: null,
      relocateTo: null,
      markerDeltas,
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `${dirLabel} ${climbEvent.climbHeight.toFixed(1)}" (${climbEvent.terrainLabel}) — automatic pass.`,
      notes: [`${dirLabel} ${climbEvent.climbHeight.toFixed(1)}" passed without Risky Roll.`],
      rollLogEntries: [],
    };
  }

  const actionRoll = resolveCombatActionRoll({
    rulesetDice,
    rollKind: input.autoSuccessByCharm ? "auto_success" : "2d6",
    diceMod: input.actionDiceMod,
    isRisky: !input.autoSuccessByCharm,
    canCrit: !input.autoSuccessByCharm,
    manualActionDice: input.manualActionDice,
    fixedActionDieValues: input.fixedActionDieValues,
    rng: input.rng,
  });

  const rollLogEntries: RollLogEntry[] = [];
  const logEntry = buildActionRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • ${dirLabel} (${climbEvent.climbHeight.toFixed(1)}")`,
    diceMod: input.actionDiceMod,
    actionRoll,
  });
  if (logEntry) rollLogEntries.push(logEntry);

  if (actionRoll.isHit) {
    return {
      kind: "sheer_climb",
      passed: true,
      skippedRoll: false,
      actionRoll,
      injuryResult: null,
      relocateTo: null,
      markerDeltas,
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `${dirLabel} ${climbEvent.climbHeight.toFixed(1)}" PASSED (${actionRoll.keptSum}).`,
      notes: [
        `${dirLabel} ${climbEvent.climbHeight.toFixed(1)}" (${climbEvent.terrainLabel}): rolled ${actionRoll.keptSum} → Success!`,
      ],
      rollLogEntries,
    };
  }

  // Fix #3: Failure stays at the starting side & starting elevation `z = startZ`
  // (wall base when climbing up, top ledge when climbing down — never causes a Fall!)
  const failPos = climbEvent.startSidePoint ?? climbEvent.wallBasePoint;
  const failZ =
    typeof climbEvent.startZ === "number"
      ? climbEvent.startZ
      : climbEvent.direction === "down"
      ? climbEvent.upperZ
      : climbEvent.lowerZ;

  return {
    kind: "sheer_climb",
    passed: false,
    skippedRoll: false,
    actionRoll,
    injuryResult: null,
    relocateTo: { x: failPos.x, y: failPos.y, z: failZ },
    clampedMoveSpentInches: climbEvent.spentInchesBeforeClimb ?? 0,
    markerDeltas,
    addFlags: ["activated"],
    removeFlags: [],
    setsDivingChargeBonusPending: false,
    endsActivation: true,
    summary: `${dirLabel} ${climbEvent.climbHeight.toFixed(1)}" FAILED (${actionRoll.keptSum}) — stops at Z ${failZ.toFixed(1)}" & ends Activation (no Fall).`,
    notes: [
      `${dirLabel} ${climbEvent.climbHeight.toFixed(1)}" (${climbEvent.terrainLabel}): rolled ${actionRoll.keptSum} → Fail! Model remains at starting elevation (Z ${failZ.toFixed(1)}") and ends Activation.`,
    ],
    rollLogEntries,
  };
}

/* ============================================================================
 * 3. Jumping Over Gaps (Rulebook p. 20)
 * ========================================================================== */

export interface ResolveGapJumpStuntInput {
  rulesetDice: DiceRulesConfig;
  movementRules: MovementRulesConfig;
  actorLabel: string;
  turn: number;
  gapEvent: GapJumpEvent;
  actionDiceMod: number;
  autoSuccessByCharm?: boolean;
  autoPassClimbAndJump?: boolean;
  immuneToFallInjury: boolean;
  traitFallInjuryDiceMod?: number;
  manualInjuryDiceMod?: number;
  /** Opponent chooses which edge of the gap the model falls from on a failed Jump. */
  failedFallSide?: "takeoff" | "landing";
  bloodSpentForAction?: number;
  blessingSpentForAction?: number;
  extraMarkerDeductions?: ReadonlyArray<{
    unitId: string;
    markerId: string;
    amount: number;
  }>;
  defense: EnvironmentalTargetDefenseSpec;
  manualActionDice?: readonly number[] | null;
  fixedActionDieValues?: readonly number[] | null;
  manualFallInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export function resolveGapJumpStunt(
  input: ResolveGapJumpStuntInput
): ResolvedStuntOutcome {
  const { rulesetDice, movementRules, actorLabel, turn, gapEvent, defense } =
    input;
  const markerDeltas: Record<string, number> = {};
  if (input.bloodSpentForAction && input.bloodSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blood", -input.bloodSpentForAction);
  }
  if (input.blessingSpentForAction && input.blessingSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blessing", -input.blessingSpentForAction);
  }

  if (input.autoPassClimbAndJump) {
    return {
      kind: "gap_jump",
      passed: true,
      skippedRoll: true,
      actionRoll: null,
      injuryResult: null,
      relocateTo: null,
      markerDeltas,
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `Jump ${gapEvent.gapWidthInches.toFixed(1)}" Gap — automatic pass.`,
      notes: [`Gap Jump (${gapEvent.gapWidthInches.toFixed(1)}") passed automatically.`],
      rollLogEntries: [],
    };
  }

  const actionRoll = resolveCombatActionRoll({
    rulesetDice,
    rollKind: input.autoSuccessByCharm ? "auto_success" : "2d6",
    diceMod: input.actionDiceMod,
    isRisky: !input.autoSuccessByCharm,
    canCrit: !input.autoSuccessByCharm,
    manualActionDice: input.manualActionDice,
    fixedActionDieValues: input.fixedActionDieValues,
    rng: input.rng,
  });

  const rollLogEntries: RollLogEntry[] = [];
  const actLog = buildActionRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • Gap Jump (${gapEvent.gapWidthInches.toFixed(1)}")`,
    diceMod: input.actionDiceMod,
    actionRoll,
  });
  if (actLog) rollLogEntries.push(actLog);

  if (actionRoll.isHit) {
    // Success! If zTakeoff - zLanding >= fallMinDropInches, resolve Jumping Down Falling Injury on landing before continuing
    if (gapEvent.dropOnLandingInches >= movementRules.fallMinDropInches - 1e-6) {
      const adjustedDefense: EnvironmentalTargetDefenseSpec = {
        ...defense,
        targetCurrentBlood: Math.max(
          0,
          defense.targetCurrentBlood + (markerDeltas.blood ?? 0)
        ),
        targetCurrentBlessing: Math.max(
          0,
          defense.targetCurrentBlessing + (markerDeltas.blessing ?? 0)
        ),
      };
      const landingFall = resolveFallingInjuryStunt({
        rulesetDice,
        movementRules,
        actorLabel,
        turn,
        dropInches: gapEvent.dropOnLandingInches,
        fallLandingPos: gapEvent.landingPos,
        fallLandingZ: gapEvent.zLanding,
        spentInchesAtDrop:
          gapEvent.spentInchesAtTakeoff + gapEvent.totalJumpCostInches,
        immuneToFallInjury: input.immuneToFallInjury,
        traitFallInjuryDiceMod: input.traitFallInjuryDiceMod,
        manualInjuryDiceMod: input.manualInjuryDiceMod,
        defense: adjustedDefense,
        manualInjuryDice: input.manualFallInjuryDice,
        rng: input.rng,
      });
      for (const [k, v] of Object.entries(landingFall.markerDeltas)) {
        addMarkerDelta(markerDeltas, k, v);
      }
      return {
        kind: "gap_jump",
        passed: true,
        skippedRoll: false,
        actionRoll,
        injuryResult: landingFall.injuryResult,
        relocateTo: landingFall.relocateTo,
        ...(landingFall.clampedMoveSpentInches !== undefined
          ? { clampedMoveSpentInches: landingFall.clampedMoveSpentInches }
          : {}),
        markerDeltas,
        addFlags: [...landingFall.addFlags],
        removeFlags: [],
        ...(landingFall.setOracleCloakUsedTurn
          ? { setOracleCloakUsedTurn: landingFall.setOracleCloakUsedTurn }
          : {}),
        setsDivingChargeBonusPending: false,
        endsActivation: landingFall.endsActivation,
        summary: `Gap Jump ${gapEvent.gapWidthInches.toFixed(1)}" PASSED (${actionRoll.keptSum}) → ${landingFall.summary}`,
        notes: [
          `Gap Jump ${gapEvent.gapWidthInches.toFixed(1)}": rolled ${actionRoll.keptSum} → Success!`,
          ...landingFall.notes,
        ],
        rollLogEntries: [...rollLogEntries, ...landingFall.rollLogEntries],
      };
    }

    return {
      kind: "gap_jump",
      passed: true,
      skippedRoll: false,
      actionRoll,
      injuryResult: null,
      relocateTo: null,
      markerDeltas,
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `Gap Jump ${gapEvent.gapWidthInches.toFixed(1)}" PASSED (${actionRoll.keptSum}).`,
      notes: [
        `Gap Jump ${gapEvent.gapWidthInches.toFixed(1)}": rolled ${actionRoll.keptSum} → Success!`,
      ],
      rollLogEntries,
    };
  }

  // Failed Gap Jump: opponent chooses takeoff vs far landing edge to Fall from, then immediately end Activation
  const sideChosen = input.failedFallSide === "landing" ? "landing" : "takeoff";
  const fallSpec =
    sideChosen === "landing"
      ? gapEvent.landingFallLanding
      : gapEvent.takeoffFallLanding;
  const edgeLabel = sideChosen === "landing" ? "far landing edge" : "takeoff edge";

  const adjustedDefense: EnvironmentalTargetDefenseSpec = {
    ...defense,
    targetCurrentBlood: Math.max(
      0,
      defense.targetCurrentBlood + (markerDeltas.blood ?? 0)
    ),
    targetCurrentBlessing: Math.max(
      0,
      defense.targetCurrentBlessing + (markerDeltas.blessing ?? 0)
    ),
  };

  const fallOutcome = resolveFallingInjuryStunt({
    rulesetDice,
    movementRules,
    actorLabel,
    turn,
    dropInches: fallSpec.dropInches,
    fallLandingPos: fallSpec.pos,
    fallLandingZ: fallSpec.z,
    spentInchesAtDrop: gapEvent.spentInchesAtTakeoff,
    immuneToFallInjury: input.immuneToFallInjury,
    traitFallInjuryDiceMod: input.traitFallInjuryDiceMod,
    manualInjuryDiceMod: input.manualInjuryDiceMod,
    defense: adjustedDefense,
    manualInjuryDice: input.manualFallInjuryDice,
    rng: input.rng,
  });

  for (const [k, v] of Object.entries(fallOutcome.markerDeltas)) {
    addMarkerDelta(markerDeltas, k, v);
  }
  const addFlags = [...fallOutcome.addFlags];
  pushUniqueFlag(addFlags, "activated");

  return {
    kind: "gap_jump",
    passed: false,
    skippedRoll: false,
    actionRoll,
    injuryResult: fallOutcome.injuryResult,
    relocateTo: { x: fallSpec.pos.x, y: fallSpec.pos.y, z: fallSpec.z },
    clampedMoveSpentInches: gapEvent.spentInchesAtTakeoff,
    markerDeltas,
    addFlags,
    removeFlags: [],
    ...(fallOutcome.setOracleCloakUsedTurn
      ? { setOracleCloakUsedTurn: fallOutcome.setOracleCloakUsedTurn }
      : {}),
    setsDivingChargeBonusPending: false,
    endsActivation: true,
    summary: `Gap Jump ${gapEvent.gapWidthInches.toFixed(1)}" FAILED (${actionRoll.keptSum}) → Fell ${fallSpec.dropInches.toFixed(1)}" from ${edgeLabel} (${fallOutcome.injuryResult?.outcomeLabel ?? "No Fall Roll"}).`,
    notes: [
      `Gap Jump ${gapEvent.gapWidthInches.toFixed(1)}": rolled ${actionRoll.keptSum} → Fail! Opponent chose Fall from ${edgeLabel}.`,
      ...fallOutcome.notes,
    ],
    rollLogEntries: [...rollLogEntries, ...fallOutcome.rollLogEntries],
  };
}

/* ============================================================================
 * 4. Diving Charge (Rulebook pp. 10, 21, 22 & Fix #5)
 * ========================================================================== */

export interface ResolveDivingChargeStuntInput {
  rulesetDice: DiceRulesConfig;
  movementRules: MovementRulesConfig;
  actorLabel: string;
  turn: number;
  dropInches: number;
  landingPos: Point2D;
  landingZ: number;
  spentInchesAtLanding?: number;
  actionDiceMod: number;
  /** Optional auto-success hook (e.g. Charm of Acedia active on the unit's next Success/Risky Roll). */
  autoSuccessByCharm?: boolean;
  /** Perched FLYING chargers may opt into Diving Charge; on Failure they suffer Down + End Activation while skipping the Falling Injury Roll (Fix #5). */
  immuneToFallInjury: boolean;
  traitFallInjuryDiceMod?: number;
  manualInjuryDiceMod?: number;
  bloodSpentForAction?: number;
  blessingSpentForAction?: number;
  extraMarkerDeductions?: ReadonlyArray<{
    unitId: string;
    markerId: string;
    amount: number;
  }>;
  defense: EnvironmentalTargetDefenseSpec;
  manualActionDice?: readonly number[] | null;
  fixedActionDieValues?: readonly number[] | null;
  manualFallInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export function resolveDivingChargeStunt(
  input: ResolveDivingChargeStuntInput
): ResolvedStuntOutcome {
  const { rulesetDice, movementRules, actorLabel, turn, dropInches, defense } =
    input;
  const markerDeltas: Record<string, number> = {};
  if (input.bloodSpentForAction && input.bloodSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blood", -input.bloodSpentForAction);
  }
  if (input.blessingSpentForAction && input.blessingSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blessing", -input.blessingSpentForAction);
  }

  const actionRoll = resolveCombatActionRoll({
    rulesetDice,
    rollKind: input.autoSuccessByCharm ? "auto_success" : "2d6",
    diceMod: input.actionDiceMod,
    isRisky: !input.autoSuccessByCharm,
    canCrit: !input.autoSuccessByCharm,
    manualActionDice: input.manualActionDice,
    fixedActionDieValues: input.fixedActionDieValues,
    rng: input.rng,
  });

  const rollLogEntries: RollLogEntry[] = [];
  const actLog = buildActionRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • Diving Charge (-${dropInches.toFixed(1)}")`,
    diceMod: input.actionDiceMod,
    actionRoll,
  });
  if (actLog) rollLogEntries.push(actLog);

  const landingCoords = {
    x: input.landingPos.x,
    y: input.landingPos.y,
    z: input.landingZ,
  };

  const extraMarkerDeductions =
    input.extraMarkerDeductions && input.extraMarkerDeductions.length > 0
      ? input.extraMarkerDeductions
          .filter((d) => Number.isFinite(d.amount) && d.amount > 0)
          .map((d) => ({
            unitId: d.unitId,
            markerId: d.markerId,
            amount: Math.round(d.amount),
          }))
      : undefined;

  if (actionRoll.isHit) {
    return {
      kind: "diving_charge",
      passed: true,
      skippedRoll: false,
      actionRoll,
      injuryResult: null,
      relocateTo: landingCoords,
      ...(typeof input.spentInchesAtLanding === "number"
        ? { clampedMoveSpentInches: input.spentInchesAtLanding }
        : {}),
      markerDeltas,
      ...(extraMarkerDeductions ? { extraMarkerDeductions } : {}),
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: true,
      ...(input.autoSuccessByCharm ? { consumesCharmOfAcedia: true } : {}),
      endsActivation: false,
      summary: input.autoSuccessByCharm
        ? `Diving Charge (-${dropInches.toFixed(1)}") AUTO-PASSED (Charm of Acedia) → Skips Fall Injury & grants +1 DICE to next Melee Attack!`
        : `Diving Charge (-${dropInches.toFixed(1)}") PASSED (${actionRoll.keptSum}) → Skips Fall Injury & grants +1 DICE to next Melee Attack!`,
      notes: [
        `Diving Charge (-${dropInches.toFixed(1)}"): rolled ${actionRoll.keptSum} → Success! Falling Injury skipped; +1 DICE armed for next Melee Attack this Activation.`,
      ],
      rollLogEntries,
    };
  }

  // Failure (Rulebook p. 22):
  // 1) Model is immediately taken Down (+1 Blood if standing, +2 Blood if already Down, + "down" + Activation ends)
  // 2) AND must THEN take a Falling Injury Roll while already Down (so rolling 7-8 Down deals +2 more Blood!), unless FLYING/Levitate!
  const addFlags: string[] = ["down", "activated"];
  const rawTakenDownBlood = defense.targetIsAlreadyDown ? 2 : 1;
  const availSin = Math.max(0, Math.round(defense.targetCurrentSin ?? 0));
  const pervOnTakenDown = Math.max(
    0,
    Math.min(
      rawTakenDownBlood,
      availSin,
      Math.round(defense.perversionSinStripped ?? 0)
    )
  );
  const downStepBloodPlaced = rawTakenDownBlood - pervOnTakenDown;
  if (pervOnTakenDown > 0) {
    addMarkerDelta(markerDeltas, "sin", -pervOnTakenDown);
  }
  if (downStepBloodPlaced > 0) {
    addMarkerDelta(markerDeltas, "blood", downStepBloodPlaced);
  }

  const notes: string[] = [
    `Diving Charge (-${dropInches.toFixed(1)}"): rolled ${actionRoll.keptSum} → Fail! Model is immediately Taken Down (+${downStepBloodPlaced} Blood) and ends Activation.`,
  ];

  const remainingPervBudget = Math.max(
    0,
    Math.round(defense.perversionSinStripped ?? 0) - pervOnTakenDown
  );
  const alreadyDownDefense: EnvironmentalTargetDefenseSpec = {
    ...defense,
    targetIsAlreadyDown: true,
    targetCurrentBlood: Math.max(
      0,
      defense.targetCurrentBlood + (markerDeltas.blood ?? 0)
    ),
    targetCurrentBlessing: Math.max(
      0,
      defense.targetCurrentBlessing + (markerDeltas.blessing ?? 0)
    ),
    targetCurrentSin: Math.max(0, availSin - pervOnTakenDown),
    perversionSinStripped: remainingPervBudget,
  };

  const fallOutcome = resolveFallingInjuryStunt({
    rulesetDice,
    movementRules,
    actorLabel,
    turn,
    dropInches,
    fallLandingPos: input.landingPos,
    fallLandingZ: input.landingZ,
    spentInchesAtDrop: input.spentInchesAtLanding,
    immuneToFallInjury: input.immuneToFallInjury,
    traitFallInjuryDiceMod: input.traitFallInjuryDiceMod,
    manualInjuryDiceMod: input.manualInjuryDiceMod,
    defense: alreadyDownDefense,
    manualInjuryDice: input.manualFallInjuryDice,
    rng: input.rng,
  });

  for (const [k, v] of Object.entries(fallOutcome.markerDeltas)) {
    addMarkerDelta(markerDeltas, k, v);
  }
  for (const f of fallOutcome.addFlags) {
    pushUniqueFlag(addFlags, f);
  }
  notes.push(...fallOutcome.notes);

  return {
    kind: "diving_charge",
    passed: false,
    skippedRoll: false,
    actionRoll,
    injuryResult: fallOutcome.injuryResult,
    relocateTo: landingCoords,
    ...(typeof input.spentInchesAtLanding === "number"
      ? { clampedMoveSpentInches: input.spentInchesAtLanding }
      : {}),
    markerDeltas,
    ...(extraMarkerDeductions ? { extraMarkerDeductions } : {}),
    addFlags,
    removeFlags: [],
    ...(fallOutcome.setOracleCloakUsedTurn
      ? { setOracleCloakUsedTurn: fallOutcome.setOracleCloakUsedTurn }
      : {}),
    setsDivingChargeBonusPending: false,
    endsActivation: true,
    summary: input.immuneToFallInjury
      ? `Diving Charge (-${dropInches.toFixed(1)}") FAILED (${actionRoll.keptSum}) → Taken Down (FLYING skips Fall Injury)`
      : `Diving Charge (-${dropInches.toFixed(1)}") FAILED (${actionRoll.keptSum}) → Taken Down + ${fallOutcome.summary}`,
    notes,
    rollLogEntries: [...rollLogEntries, ...fallOutcome.rollLogEntries],
  };
}

/* ============================================================================
 * 5. Ledge Knockdown Fall Check (Rulebook p. 23 & Fix #6)
 * ========================================================================== */

export interface ResolveLedgeKnockdownStuntInput {
  rulesetDice: DiceRulesConfig;
  movementRules: MovementRulesConfig;
  actorLabel: string;
  turn: number;
  ledge: LedgeDropProximity;
  /** Evaluated BEFORE the triggering Down state applies (so standing models do NOT suffer -1D Down penalty). */
  actionDiceMod: number;
  immuneToFallInjury: boolean;
  traitFallInjuryDiceMod?: number;
  manualFallInjuryDiceMod?: number;
  bloodSpentForSave?: number;
  blessingSpentForSave?: number;
  /**
   * When true (standalone mode), also applies the triggering Taken Down (+1 Blood if standing after Fall,
   * +2 Blood if Fall itself knocked the model Down). When false (embedded inside `executeCombatSubAttack`
   * which already computed the triggering attack's Down injury), returns only the Fall's deltas plus
   * `extraAlreadyDownBloodFromTrigger = 1` if the Fall itself knocked the model Down first!
   */
  applyTriggeringDownDirectly?: boolean;
  defenseBeforeTriggeringDown: EnvironmentalTargetDefenseSpec;
  manualLedgeSaveDice?: readonly number[] | null;
  manualFallInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export function resolveLedgeKnockdownStunt(
  input: ResolveLedgeKnockdownStuntInput
): ResolvedStuntOutcome {
  const {
    rulesetDice,
    movementRules,
    actorLabel,
    turn,
    ledge,
    defenseBeforeTriggeringDown,
  } = input;

  const markerDeltas: Record<string, number> = {};
  if (input.bloodSpentForSave && input.bloodSpentForSave > 0) {
    addMarkerDelta(markerDeltas, "blood", -input.bloodSpentForSave);
  }
  if (input.blessingSpentForSave && input.blessingSpentForSave > 0) {
    addMarkerDelta(markerDeltas, "blessing", -input.blessingSpentForSave);
  }

  const actionRoll = resolveCombatActionRoll({
    rulesetDice,
    rollKind: "2d6",
    diceMod: input.actionDiceMod,
    isRisky: false,
    canCrit: true,
    manualActionDice: input.manualLedgeSaveDice,
    rng: input.rng,
  });

  const rollLogEntries: RollLogEntry[] = [];
  const saveLog = buildActionRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • Ledge Fall Check (${ledge.gapToLedgeInches.toFixed(2)}" to edge)`,
    diceMod: input.actionDiceMod,
    actionRoll,
  });
  if (saveLog) rollLogEntries.push(saveLog);

  const addFlags: string[] = [];

  if (actionRoll.isHit) {
    if (input.applyTriggeringDownDirectly) {
      const bloodFromDown = defenseBeforeTriggeringDown.targetIsAlreadyDown ? 2 : 1;
      addMarkerDelta(markerDeltas, "blood", bloodFromDown);
      pushUniqueFlag(addFlags, "down");
      if (defenseBeforeTriggeringDown.targetIsActiveInActivation) {
        pushUniqueFlag(addFlags, "activated");
      }
    }
    return {
      kind: "ledge_knockdown",
      passed: true,
      skippedRoll: false,
      actionRoll,
      injuryResult: null,
      relocateTo: null,
      markerDeltas,
      addFlags,
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation:
        Boolean(input.applyTriggeringDownDirectly) &&
        defenseBeforeTriggeringDown.targetIsActiveInActivation,
      extraAlreadyDownBloodFromTrigger: 0,
      summary: `Ledge Check PASSED (${actionRoll.keptSum}) — Taken Down in place on ledge.`,
      notes: [
        `Ledge Fall Check (${ledge.gapToLedgeInches.toFixed(2)}" from ${
          ledge.fromTerrainLabel ?? "ledge"
        }): rolled ${actionRoll.keptSum} → Success! Stays on ledge and is Taken Down.`,
      ],
      rollLogEntries,
    };
  }

  // Failed Ledge Check (Rulebook p. 23):
  // Model Falls from the nearest ledge to the flat surface below FIRST (resolving >= 3.0" Falling Injury while still standing!),
  // and is THEN Taken Down (unless the Fall took it Out of Action).
  const relocateTo = {
    x: ledge.fallLandingPos.x,
    y: ledge.fallLandingPos.y,
    z: ledge.fallLandingZ,
  };

  const preFallDefense: EnvironmentalTargetDefenseSpec = {
    ...defenseBeforeTriggeringDown,
    targetCurrentBlood: Math.max(
      0,
      defenseBeforeTriggeringDown.targetCurrentBlood + (markerDeltas.blood ?? 0)
    ),
    targetCurrentBlessing: Math.max(
      0,
      defenseBeforeTriggeringDown.targetCurrentBlessing +
        (markerDeltas.blessing ?? 0)
    ),
  };

  const fallOutcome = resolveFallingInjuryStunt({
    rulesetDice,
    movementRules,
    actorLabel,
    turn,
    dropInches: ledge.dropInches,
    fallLandingPos: ledge.fallLandingPos,
    fallLandingZ: ledge.fallLandingZ,
    immuneToFallInjury: input.immuneToFallInjury,
    traitFallInjuryDiceMod: input.traitFallInjuryDiceMod,
    manualInjuryDiceMod: input.manualFallInjuryDiceMod,
    defense: preFallDefense,
    manualInjuryDice: input.manualFallInjuryDice,
    rng: input.rng,
  });

  for (const [k, v] of Object.entries(fallOutcome.markerDeltas)) {
    addMarkerDelta(markerDeltas, k, v);
  }
  for (const f of fallOutcome.addFlags) {
    pushUniqueFlag(addFlags, f);
  }

  const fallCausedOoa = Boolean(fallOutcome.injuryResult?.appliesOoaFlag);
  const fallKnockedDown = Boolean(fallOutcome.injuryResult?.appliesDownFlag);
  let extraAlreadyDownBloodFromTrigger = 0;

  if (!fallCausedOoa) {
    if (input.applyTriggeringDownDirectly) {
      const wasDownNow =
        defenseBeforeTriggeringDown.targetIsAlreadyDown || fallKnockedDown;
      addMarkerDelta(markerDeltas, "blood", wasDownNow ? 2 : 1);
      pushUniqueFlag(addFlags, "down");
      if (defenseBeforeTriggeringDown.targetIsActiveInActivation) {
        pushUniqueFlag(addFlags, "activated");
      }
    } else if (
      fallKnockedDown &&
      !defenseBeforeTriggeringDown.targetIsAlreadyDown
    ) {
      // Embedded combat caller already adds +1 Blood & "down" for a standing target being Taken Down;
      // because the Fall knocked the target Down FIRST, being "then taken Down" deals +2 Blood (+1 extra)!
      extraAlreadyDownBloodFromTrigger = 1;
    }
  }

  const notes: string[] = [
    `Ledge Fall Check (${ledge.gapToLedgeInches.toFixed(2)}" from ${
      ledge.fromTerrainLabel ?? "ledge"
    }): rolled ${actionRoll.keptSum} → Fail! Falls ${ledge.dropInches.toFixed(1)}" to Z ${ledge.fallLandingZ.toFixed(1)}" before Taking Down.`,
    ...fallOutcome.notes,
  ];
  if (!fallCausedOoa && fallKnockedDown) {
    notes.push(
      "Fall knocked model Down first → subsequent Taken Down inflicts +2 Blood (already Down)!"
    );
  }

  return {
    kind: "ledge_knockdown",
    passed: false,
    skippedRoll: false,
    actionRoll,
    injuryResult: fallOutcome.injuryResult,
    relocateTo,
    markerDeltas,
    addFlags,
    removeFlags: [],
    ...(fallOutcome.setOracleCloakUsedTurn
      ? { setOracleCloakUsedTurn: fallOutcome.setOracleCloakUsedTurn }
      : {}),
    setsDivingChargeBonusPending: false,
    endsActivation:
      fallOutcome.endsActivation ||
      (Boolean(input.applyTriggeringDownDirectly) &&
        defenseBeforeTriggeringDown.targetIsActiveInActivation),
    extraAlreadyDownBloodFromTrigger,
    summary: `Ledge Check FAILED (${actionRoll.keptSum}) → Fell ${ledge.dropInches.toFixed(1)}" (${
      fallOutcome.injuryResult?.outcomeLabel ?? "No Fall Roll"
    })${fallCausedOoa ? "" : " & Taken Down"}.`,
    notes,
    rollLogEntries: [...rollLogEntries, ...fallOutcome.rollLogEntries],
  };
}

/* ============================================================================
 * 6. Dangerous Terrain Runtime Check (Rulebook p. 25 & Fix #2)
 * ========================================================================== */

export interface ResolveDangerousTerrainStuntInput {
  rulesetDice: DiceRulesConfig;
  actorLabel: string;
  turn: number;
  hazard: DangerousTerrainEvent;
  triggerPhase: "activation_start" | "move_entry";
  actionDiceMod: number;
  negatesDangerousTerrain: boolean;
  manualInjuryDiceMod?: number;
  bloodSpentForAction?: number;
  blessingSpentForAction?: number;
  autoSuccessByCharm?: boolean;
  defense: EnvironmentalTargetDefenseSpec;
  manualActionDice?: readonly number[] | null;
  fixedActionDieValues?: readonly number[] | null;
  manualInjuryDice?: readonly number[] | null;
  rng?: () => number;
}

export function resolveDangerousTerrainStunt(
  input: ResolveDangerousTerrainStuntInput
): ResolvedStuntOutcome {
  const { rulesetDice, actorLabel, turn, hazard, defense } = input;
  const riderTag = hazard.hasFire
    ? " (FIRE)"
    : hazard.hasGas
    ? " (GAS)"
    : hazard.hasShrapnel
    ? " (SHRAPNEL)"
    : "";

  if (input.negatesDangerousTerrain) {
    return {
      kind: "dangerous_terrain",
      passed: true,
      skippedRoll: true,
      actionRoll: null,
      injuryResult: null,
      relocateTo: null,
      markerDeltas: {},
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `Dangerous Terrain${riderTag} (${hazard.terrainLabel}) — negated (no roll).`,
      notes: [`NEGATE DANGEROUS TERRAIN: ignored ${hazard.terrainLabel}.`],
      rollLogEntries: [],
    };
  }

  const markerDeltas: Record<string, number> = {};
  if (input.bloodSpentForAction && input.bloodSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blood", -input.bloodSpentForAction);
  }
  if (input.blessingSpentForAction && input.blessingSpentForAction > 0) {
    addMarkerDelta(markerDeltas, "blessing", -input.blessingSpentForAction);
  }

  const actionRoll = resolveCombatActionRoll({
    rulesetDice,
    rollKind: input.autoSuccessByCharm ? "auto_success" : "2d6",
    diceMod: input.actionDiceMod,
    isRisky: !input.autoSuccessByCharm,
    canCrit: !input.autoSuccessByCharm,
    manualActionDice: input.manualActionDice,
    fixedActionDieValues: input.fixedActionDieValues,
    rng: input.rng,
  });

  const rollLogEntries: RollLogEntry[] = [];
  const actLog = buildActionRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • Dangerous${riderTag} (${hazard.terrainLabel})`,
    diceMod: input.actionDiceMod,
    actionRoll,
  });
  if (actLog) rollLogEntries.push(actLog);

  if (actionRoll.isHit) {
    return {
      kind: "dangerous_terrain",
      passed: true,
      skippedRoll: false,
      actionRoll,
      injuryResult: null,
      relocateTo: null,
      markerDeltas,
      addFlags: [],
      removeFlags: [],
      setsDivingChargeBonusPending: false,
      endsActivation: false,
      summary: `Dangerous Terrain${riderTag} (${hazard.terrainLabel}) PASSED (${actionRoll.keptSum}).`,
      notes: [
        `Dangerous Terrain${riderTag} (${hazard.terrainLabel}): rolled ${actionRoll.keptSum} → Success!`,
      ],
      rollLogEntries,
    };
  }

  // Failed Dangerous Terrain Risky Roll:
  // Clamp to `entryPos` if triggered during movement (Fix #2), resolve Injury Roll with FIRE/GAS/SHRAPNEL riders, and end Activation!
  const modBreakdown = computeNetInjuryModifier({
    rulesetDice,
    nonImperviousArmourMod: defense.nonImperviousArmourMod,
    imperviousArmourMod: defense.imperviousArmourMod,
    ignoreArmour: false,
    armourPiercingCount: 0,
    weaponFlatMod: 0,
    defenderReactionFlatMod: defense.defenderReactionFlatMod,
    manualFlatMod: defense.manualFlatMod,
  });

  const adjustedCurrentBlood = Math.max(
    0,
    defense.targetCurrentBlood + (markerDeltas.blood ?? 0)
  );
  const adjustedCurrentBlessing = Math.max(
    0,
    defense.targetCurrentBlessing + (markerDeltas.blessing ?? 0)
  );

  const injury = resolveTargetInjury({
    rulesetDice,
    targetCurrentBlood: adjustedCurrentBlood,
    targetCurrentBlessing: adjustedCurrentBlessing,
    targetCurrentSin: defense.targetCurrentSin,
    targetIsAlreadyDown: defense.targetIsAlreadyDown,
    targetIsActiveInActivation: true,
    useBloodbath: Boolean(defense.useBloodbath),
    extraBloodDiceSpent: defense.extraBloodDiceSpent ?? 0,
    targetBlessingSpent: defense.targetBlessingSpent ?? 0,
    baseInjuryDiceMod: Math.round(input.manualInjuryDiceMod ?? 0),
    netFlatMod: modBreakdown.netFlatMod,
    hasFire: hazard.hasFire,
    hasGas: hazard.hasGas,
    hasShrapnel: hazard.hasShrapnel,
    targetNegatesFire: defense.targetNegatesFire,
    targetNegatesGas: defense.targetNegatesGas,
    targetNegatesShrapnel: defense.targetNegatesShrapnel,
    targetIsGolem: defense.targetIsGolem,
    targetHasUnspentTough: defense.targetHasUnspentTough,
    targetHasStandfast: defense.targetHasStandfast,
    targetInSoporificSmog: defense.targetInSoporificSmog,
    naamahriteMinorAsNoEffect: defense.naamahriteMinorAsNoEffect,
    oracleBeastCloakUsed: defense.oracleBeastCloakUsed,
    perversionSinStripped: defense.perversionSinStripped,
    manualInjuryDice: input.manualInjuryDice,
    rng: input.rng,
  });

  const addFlags: string[] = ["activated"];
  const cloakPatch = applyInjuryDeltasToOutcome({
    injury,
    defense,
    currentTurn: turn,
    markerDeltas,
    addFlags,
  });

  const injLog = buildInjuryRollLogEntry({
    turn,
    actorLabel: `${actorLabel} • Dangerous${riderTag} Injury`,
    injury,
    armourMod: modBreakdown.survivingArmourMod,
    flatMod:
      Math.round(defense.defenderReactionFlatMod ?? 0) +
      Math.round(defense.manualFlatMod ?? 0),
  });
  if (injLog) rollLogEntries.push(injLog);

  const relocateTo =
    input.triggerPhase === "move_entry"
      ? {
          x: hazard.entryPos.x,
          y: hazard.entryPos.y,
          z: hazard.entryZ,
        }
      : null;

  return {
    kind: "dangerous_terrain",
    passed: false,
    skippedRoll: false,
    actionRoll,
    injuryResult: injury,
    relocateTo,
    ...(relocateTo ? { clampedMoveSpentInches: hazard.spentInchesAtEntry } : {}),
    markerDeltas,
    addFlags,
    removeFlags: [],
    ...cloakPatch,
    setsDivingChargeBonusPending: false,
    endsActivation: true,
    summary: `Dangerous Terrain${riderTag} FAILED (${actionRoll.keptSum}) → ${injury.outcomeLabel}${
      injury.finalBloodPlacedOnTarget > 0
        ? ` (+${injury.finalBloodPlacedOnTarget} Blood)`
        : ""
    } & Activation Ended.`,
    notes: [
      `Dangerous Terrain${riderTag} (${hazard.terrainLabel}): rolled ${actionRoll.keptSum} → Fail! Activation ends.`,
      ...injury.notes,
    ],
    rollLogEntries,
  };
}
