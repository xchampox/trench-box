export type Side = "south" | "north";

export interface Point2D {
  x: number;
  y: number;
}

export interface BoardConfig {
  width: number;
  height: number;
}

export interface DeploymentZone {
  id: string;
  side: Side;
  label: string;
  points: Point2D[];
}

export type ScenarioMarkerKind = "objective" | "interactable" | "relic";

export interface ScenarioMarker {
  id: string;
  label: string;
  kind: ScenarioMarkerKind;
  x: number;
  y: number;
  z: number;
  controlledBy: "neutral" | Side;
  carriedByUnitId?: string | null;
}

export type TerrainPartRole =
  | "footprint"
  | "floor"
  | "wall"
  | "window"
  | "doorway"
  | "breach"
  | "ladder"
  | "bank"
  | "trench_lane"
  | "cover"
  | "difficult"
  | "hazard"
  | "landmark"
  | "smoke";

export interface TerrainPiece {
  id: string;
  label: string;
  presetId: string;
  floorZ: number;
  blockingZ: number;
  /** Optional clear headroom ceiling below a suspended deck/bridge (`undefined` = solid earth/rock down to `-∞`). */
  undersideZ?: number;
  tags: string[];
  locked: boolean;
  points: Point2D[];
  compoundId?: string;
  compoundLabel?: string;
  partRole?: TerrainPartRole;
  objectiveId?: string;
}

export type BaseShape =
  | { kind: "round"; mm: number }
  | { kind: "oval"; widthMm: number; lengthMm: number };

export interface AuraSpec {
  radiusInches: number;
  label: string;
}

export type UnitAura = AuraSpec;

export interface UnitCombatStats {
  meleeDice: number | null;
  rangedDice: number | null;
  armour: number;
  costDucats?: number;
  costGlory?: number;
}

export interface UnitLoadoutEquipmentRef {
  id: string;
  name: string;
  type?: string;
  count?: number;
  abilityIds?: string[];
}

export interface UnitLoadoutEntryRef {
  id: string;
  name: string;
}

export interface UnitLoadout {
  equipment: UnitLoadoutEquipmentRef[];
  abilities: UnitLoadoutEntryRef[];
  upgrades: UnitLoadoutEntryRef[];
  advancements: UnitLoadoutEntryRef[];
  injuries: UnitLoadoutEntryRef[];
  keywords: UnitLoadoutEntryRef[];
}

export interface UnitProfile {
  id: string;
  code: string;
  name: string;
  unitType: string;
  unitTypeLabel?: string;
  modelId?: string;
  factionId?: string;
  sandboxLoadoutOverride?: boolean;
  side: Side;
  base: BaseShape;
  silhouetteHeight: number;
  move: number;
  fly: boolean;
  keywords: string[];
  auras: UnitAura[];
  stats?: UnitCombatStats;
  loadout?: UnitLoadout;
  /** Explicitly purchased unit-entry upgrade IDs (e.g. Corpse Candles, Auxilia Sorcerer, Light Skirmishers, Hellfire Spit). */
  purchasedUpgrades?: string[];
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  equipment?: string[];
  abilities?: string[];
  ducats?: number;
  glory?: number;
  /** Optional opaque pre-game/roster Fireteam pair metadata interpreted only by ruleset modules. */
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
}

export interface UnitState {
  x: number;
  y: number;
  z: number;
  rot: number;
  markers: Record<string, number>;
  flags: string[];
  notes?: string;
  oracleCloakUsedTurn?: number;
  boundAmmunition?: Record<string, string>;
  /** Optional opaque match-long disabled equipment IDs (interpreted only by ruleset modules). */
  disabledEquipmentIds?: string[];
  /** Optional rules-agnostic off-board container reference (unit ID of carrier currently holding this model). */
  stowedInUnitId?: string | null;
  /** Optional opaque Fireteam pairing fields interpreted only by ruleset modules. */
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
}

export interface BattlefieldPresenceUnitLike {
  deployed?: boolean;
  outOfAction?: boolean;
  flags?: readonly string[];
  stowedInUnitId?: string | null;
}

/**
 * Rules-agnostic battlefield presence predicate (`M8B.6`):
 * returns `true` iff a unit is deployed on the battlefield, not Out of Action
 * (via explicit `outOfAction`, `flags.includes("ooa")`, or any `nonBlocking` status flag),
 * and not stowed off-board inside a carrier (`stowedInUnitId`).
 */
export function isUnitOnBattlefield(
  unit: BattlefieldPresenceUnitLike | null | undefined,
  statusFlags?: readonly { id: string; nonBlocking?: boolean }[]
): boolean {
  if (!unit) return false;
  if (unit.deployed === false) return false;
  if (unit.outOfAction === true) return false;
  if (
    typeof unit.stowedInUnitId === "string" &&
    unit.stowedInUnitId.trim().length > 0
  ) {
    return false;
  }
  if (Array.isArray(unit.flags)) {
    if (statusFlags) {
      for (const def of statusFlags) {
        if (def.nonBlocking && unit.flags.includes(def.id)) {
          return false;
        }
      }
    }
    if (unit.flags.includes("ooa")) {
      return false;
    }
  }
  return true;
}

export type DiceRollMode = "action" | "injury" | "bloodbath";

export type ActionRollOutcome = "FAIL" | "SUCCESS" | "CRITICAL";

export type InjuryRollOutcome =
  | "NO_EFFECT"
  | "MINOR_HIT"
  | "DOWN"
  | "OUT_OF_ACTION";

export type RollOutcome = ActionRollOutcome | InjuryRollOutcome;

export interface RolledDie {
  value: number;
  kept: boolean;
}

export interface RollLogEntry {
  id: string;
  timestamp: number;
  turn: number;
  mode: DiceRollMode;
  actorLabel: string;
  diceMod: number;
  armourMod: number;
  flatMod: number;
  allDice: RolledDie[];
  /** Optional pre-rolled fixed die values substituted into the pool before rolling remaining dice. */
  fixedDieValues?: number[];
  keptSum: number;
  total: number;
  outcome: RollOutcome;
  outcomeLabel: string;
}

export interface CombatLogTargetSummary {
  unitId: string;
  code: string;
  name: string;
  isFriendlySplash?: boolean;
  isMeleeChainSplash?: boolean;
  injuryPoolDesc?: string;
  injuryDice?: RolledDie[];
  injuryFlatMod?: number;
  injuryTotal?: number;
  outcome: InjuryRollOutcome | "TAKEN_DOWN" | "BLOOD_ONLY";
  outcomeLabel: string;
  bloodPlaced: number;
  bloodSpent?: number;
  blessingSpent?: number;
  sinGainedByAttacker?: number;
  sinStrippedByOpponent?: number;
  usedBloodbath?: boolean;
  directAttackOoA?: boolean;
  fallCausedOoA?: boolean;
  ledgeCheck?: {
    rolledDice: RolledDie[];
    total: number;
    passed: boolean;
    dropInches?: number;
    fallInjuryDice?: RolledDie[];
    fallInjuryTotal?: number;
    fallOutcomeLabel?: string;
    relocatedTo?: { x: number; y: number; z: number };
  };
  forcedPullFall?: {
    dropInches: number;
    fallInjuryDice?: RolledDie[];
    fallInjuryTotal?: number;
    fallOutcomeLabel: string;
    immuneToFallInjury?: boolean;
  };
  /** Concise forced-displacement telemetry for combat logs & toasts (e.g. `Pushed 1.2" (stopped by terrain)`). */
  forcedMoveTelemetry?: string;
  notes: string[];
}

export interface CombatLogEntry {
  id: string;
  timestamp: number;
  turn: number;
  kind: "shoot" | "fight" | "free_strike" | "torture" | "spell";
  attackerId: string;
  attackerLabel: string;
  weaponOrSpellLabel: string;
  targetLabel: string;
  rangeInches?: number;
  subAttackIndex?: number;
  subAttackTotal?: number;
  meleeRedirectRoll?: {
    die: number;
    redirectedToUnitId: string | null;
    redirectedToLabel?: string | null;
    autoFailed: boolean;
  };
  actionPoolDesc?: string;
  actionDice?: RolledDie[];
  actionTotal?: number;
  actionOutcome?: ActionRollOutcome | "AUTO_SUCCESS" | "FUMBLE" | "NO_ROLL";
  isRangedAttack?: boolean;
  isMeleeAttack?: boolean;
  usedDivingCharge?: boolean;
  usedLongRangeModifier?: boolean;
  usedDefendedObstacle?: boolean;
  wasRiskyRoll?: boolean;
  scatterInfo?: {
    distanceInches: number;
    angleDeg: number;
    finalPoint: Point2D;
    blocked: boolean;
  };
  targets: CombatLogTargetSummary[];
  activationEndedReason?: string | null;
}

export interface RosterSide {
  name: string;
  faction?: string;
  profiles: UnitProfile[];
}

export interface SideWarbandState {
  shaken: boolean;
  moraleCheckedTurn?: number;
  fled?: boolean;
}

export type ActiveMovementSlot = "move" | "charge" | "retreat";

export type ActiveDragAllowanceMode =
  | "idle"
  | "move"
  | "charge"
  | "retreat"
  | "dash";

export type DownStandDecision =
  | "pending"
  | "stood_half"
  | "stood_free"
  | "stay_down";

export interface FireteamMemberEconomySnapshot {
  unitId: string;
  beganActivationDown?: boolean;
  downDecision: DownStandDecision;
  stoodUpFromDown: boolean;
  movementSlot: ActiveMovementSlot | null;
  moveAllowanceInches: number;
  moveUsedInches: number;
  moveActionClosed?: boolean;
  moveStartPose?: { x: number; y: number; rot: number } | null;
  declaredChargeTargetId?: string | null;
  chargeSucceeded?: boolean | null;
  chargeTargetIds: string[];
  chargeBonusRoll: number | null;
  dashAttempted: boolean;
  dashPassed: boolean;
  dashFailedEndPending: boolean;
  dashAllowanceInches: number;
  dashUsedInches: number;
  dashActionClosed?: boolean;
  dashStartPose?: { x: number; y: number; rot: number } | null;
  activeDragMode: ActiveDragAllowanceMode;
  shootUsed: boolean;
  shootWasAssault: boolean;
  shootWasHeavy: boolean;
  fightUsed: boolean;
  fightWeaponsUsed?: string[];
  spellsCastIds: string[];
  taediumRiskyPending: boolean;
  charmOfAcediaPending?: boolean;
  reloadEndPending?: boolean;
  divingChargeBonusPending?: boolean;
  appliedTriggers: string[];
}

export interface ActiveActivationState {
  unitId: string;
  fireteamPartnerId?: string | null;
  fireteamPartnerSnapshot?: FireteamMemberEconomySnapshot | null;
  jointHitTargetIds?: string[];
  beganActivationDown?: boolean;
  refereeOverride: boolean;
  downDecision: DownStandDecision;
  stoodUpFromDown: boolean;
  movementSlot: ActiveMovementSlot | null;
  moveAllowanceInches: number;
  moveUsedInches: number;
  moveActionClosed?: boolean;
  moveStartPose?: { x: number; y: number; rot: number } | null;
  declaredChargeTargetId?: string | null;
  chargeSucceeded?: boolean | null;
  chargeTargetIds: string[];
  chargeBonusRoll: number | null;
  dashAttempted: boolean;
  dashPassed: boolean;
  dashFailedEndPending: boolean;
  dashAllowanceInches: number;
  dashUsedInches: number;
  dashActionClosed?: boolean;
  dashStartPose?: { x: number; y: number; rot: number } | null;
  activeDragMode: ActiveDragAllowanceMode;
  shootUsed: boolean;
  shootWasAssault: boolean;
  shootWasHeavy: boolean;
  fightUsed: boolean;
  fightWeaponsUsed?: string[];
  spellsCastIds: string[];
  taediumRiskyPending: boolean;
  charmOfAcediaPending?: boolean;
  reloadEndPending?: boolean;
  divingChargeBonusPending?: boolean;
  appliedTriggers: string[];
}

export type BattlefieldArchetypeId =
  | "no_mans_land"
  | "decimated_ruins"
  | "trench_lines";

export type MatchSymmetryMode =
  | "rotational_180"
  | "quasi_symmetric"
  | "asymmetric";

export type InfiltratorDeploymentMode = "normal" | "special";

export type MatchPhase =
  | "terrain_review"
  | "deployment_rolloff"
  | "pre_deploy_markers"
  | "deployment"
  | "post_deploy_secret"
  | "initiative"
  | "turn_start_reinforcements"
  | "activation"
  | "morale"
  | "game_over";

export type SideControllerKind = "human" | "ai";

export interface MatchConfig {
  scenarioId: string;
  scenarioName: string;
  seed: number;
  archetype: BattlefieldArchetypeId;
  symmetry: MatchSymmetryMode;
  controllers?: {
    south: SideControllerKind;
    north: SideControllerKind;
  };
  terrainBuilderSide?: Side;
  terrainEditedManually?: boolean;
  provingGround?: boolean;
}

export interface GloriousDeedDef {
  id: string;
  name: string;
  vp: number;
  summary: string;
  factionSpecificSide?: Side | null;
}

export interface GloriousDeedClaimRecord {
  deedId: string;
  deedName: string;
  side: Side;
  turn: number;
  vp?: number;
  unitId?: string;
  unitLabel?: string;
}

export interface StartOfTurnTaskRecord {
  id: string;
  side: Side;
  unitId?: string;
  label: string;
  detail: string;
  resolved: boolean;
}

export interface ScenarioTurnHistoryEntry {
  turn: number;
  objectiveVpAwarded: { south: number; north: number };
  controlledObjectiveIds: { south: string[]; north: string[] };
}

export interface ScenarioPostDeploySecretState {
  completedSides: { south: boolean; north: boolean };
  selections: {
    south: Record<string, unknown> | null;
    north: Record<string, unknown> | null;
  };
  revealedKeys: string[];
}

export type ScenarioPresentationTone = "amber" | "crimson" | "teal" | "muted";

export interface ScenarioBoardMarker {
  id: string;
  x: number;
  y: number;
  z: number;
  radiusInches: number;
  label: string;
  sublabel?: string;
  count?: number;
  tone?: ScenarioPresentationTone;
}

export interface ScenarioTerrainBadge {
  label: string;
  sublabel?: string;
  tone?: ScenarioPresentationTone;
}

export interface ScenarioUnitCounter {
  label: string;
  count: number;
  tone?: "amber" | "teal";
}

export interface ScenarioPreDeployMarkersState {
  totalToPlace: number;
  placedCount: number;
  nextSide: Side;
  firstSide: Side;
  markerKindLabel: string;
}

export interface ScenarioTurnStartReinforcementsState {
  turn: number;
  rollOff: { south: number; north: number };
  winnerSide: Side;
  waveLimit: number;
  nextSide: Side;
  deployedThisTurn: { south: number; north: number };
  skippedSides: { south: boolean; north: boolean };
}

export interface ScenarioRuntimeState {
  phase: MatchPhase;
  dzRollOff?: {
    southRoll: number;
    northRoll: number;
    chooserSide: Side;
    reason: "rolloff" | "asymmetric_non_builder";
    resolved: boolean;
  };
  preDeployMarkers?: ScenarioPreDeployMarkersState | null;
  deployment?: {
    wave: "standard" | "infiltrator" | "complete";
    nextSide: Side;
    firstStandardSide: Side;
    lastStandardPlacerSide?: Side | null;
    infiltratorMode: InfiltratorDeploymentMode;
    infiltratorBandInches: number;
    placedOrderUnitIds: string[];
    initialCapBySide?: { south: number; north: number } | null;
    usedWeightBySide?: { south: number; north: number };
  };
  reinforcementQueueBySide?: { south: string[]; north: string[] };
  turnStartReinforcements?: ScenarioTurnStartReinforcementsState | null;
  deferTableWipeUntilAfterReinforcements?: boolean;
  postDeploySecret?: ScenarioPostDeploySecretState | null;
  customData?: Record<string, unknown>;
  scenarioMarkers?: ScenarioBoardMarker[];
  terrainBadges?: Record<string, ScenarioTerrainBadge>;
  unitScenarioCounters?: Record<string, ScenarioUnitCounter>;
  startingMoraleCount: { south: number; north: number };
  initiative?: {
    turn: number;
    standingCounts: { south: number; north: number };
    tieBreakRoll?: { south: number; north: number } | null;
    rawWinnerSide: Side;
    winnerSide: Side;
    morpheanMindAvailable?: boolean;
    morpheanMindDecided?: boolean;
    morpheanMindGivenBySide?: Side | null;
    morpheanMindLockedUnitId?: string | null;
    pendingStartOfTurnTasks: StartOfTurnTaskRecord[];
    decisionMade: boolean;
    firstActivationSide?: Side | null;
  };
  sideFirstActivationTaken?: { south: boolean; north: boolean };
  moralePhase?: {
    turn: number;
    orderFirstSide?: Side | null;
    orderDecided?: boolean;
    checkedSides: { south: boolean; north: boolean };
    passedSides: { south: boolean; north: boolean };
    turnScored: boolean;
  };
  activeDeedIds?: string[];
  claimedDeeds: Record<string, GloriousDeedClaimRecord>;
  turnMeleeKillsByUnit: Record<string, string[]>;
  turnHistory: ScenarioTurnHistoryEntry[];
  winner?: {
    side: Side | "draw";
    reason: "vp" | "table_wipe" | "opponent_fled" | "opponent_retreated";
    summary: string;
  } | null;
}

export interface SerializedMatchAction {
  type: string;
  side: Side;
  [key: string]: unknown;
}

export interface PendingMatchReaction {
  id: string;
  kind: string;
  awaitingSide: Side;
  actorUnitId: string;
  targetUnitId?: string | null;
  payload: Record<string, unknown>;
}

export type EngineInterruptKind =
  | "evade_reposition"
  | "directional_forced_move"
  | "command_action"
  | "target_redirect"
  | "pre_roll_contest"
  | "post_roll_reroll"
  | "activation_save"
  | "custom_choice";

export interface EngineInterruptOption {
  id: string;
  label: string;
  detail?: string;
  tone?: "primary" | "secondary" | "danger";
  highlightUnitId?: string | null;
  disabled?: boolean;
}

export interface EngineInterruptEvadeSpec {
  evadeUnitId: string;
  rolledAllowanceInches: number | null;
  forbidEnemyEngagementZone: boolean;
  minEnemyClearanceInches: number;
  mode?: string;
  anchorUnitId?: string | null;
  maxCenterToCenterInches?: number | null;
  edgeArrival?: boolean;
  deployAnywhereInScenarioMode?: boolean;
}

export interface EngineInterruptForcedMoveSpec {
  movedUnitId: string;
  maxInches: number;
  allowClimb: boolean;
  allowJump: boolean;
  allowJumpDown: boolean;
  allowRetreat: boolean;
  allowEnterEnemyMelee: boolean;
  label: string;
}

export interface EngineInterruptDonorSpec {
  casterId: string;
  side: Side;
  fuelKind: "sin" | "blood";
  costByOptionId: Record<string, number>;
  freeByOverride?: boolean;
  overrideLabel?: string;
}

export interface EngineInterruptFrame {
  frameId: string;
  kind: EngineInterruptKind;
  controllerSide: Side;
  sourceUnitId: string;
  actorUnitId?: string;
  commandedUnitId?: string | null;
  dedupKey: string;
  title: string;
  summary: string;
  options: EngineInterruptOption[];
  evadeSpec?: EngineInterruptEvadeSpec | null;
  forcedMoveSpec?: EngineInterruptForcedMoveSpec | null;
  supportsMarkerSpend?: boolean;
  donorSpec?: EngineInterruptDonorSpec | null;
  payload?: Record<string, unknown>;
}

export interface ForcedNextActivationState {
  side: Side;
  unitId: string;
  resumeSideAfter?: Side;
  reason?: string;
}

export interface ForcedFirstMoveCompulsionState {
  targetSide: Side;
  towardsUnitId: string;
  forbidAttackUnitId: string;
  turn: number;
  label: string;
}

export type JointActivationEndPolicy = "shared" | "independent_carry_on";

export interface JointActivationUnitResetSnapshot {
  x: number;
  y: number;
  z: number;
  rot: number;
  markers: Record<string, number>;
  flags: string[];
}

export interface JointActivationState {
  unitIds: [string, string];
  endPolicy: JointActivationEndPolicy;
  endedUnitIds: string[];
  hitsInflictedByUnitId: Record<string, string[]>;
  nonRiskyJointRolls?: boolean;
  ruleLabel?: string;
  preActivationSnapshots?: Record<string, JointActivationUnitResetSnapshot>;
}

export interface OffBoardReserveEntry {
  side: Side;
  minTurn: number;
  label: string;
  blockedTurn?: number | null;
}

export interface MatchState {
  schemaVersion: 1;
  rulesetId: string;
  board: BoardConfig;
  turn: number;
  maxTurns: number;
  activeSide?: Side;
  sideState?: {
    south: SideWarbandState;
    north: SideWarbandState;
  };
  activeActivation?: ActiveActivationState | null;
  jointActivation?: JointActivationState | null;
  forcedNextActivation?: ForcedNextActivationState | null;
  forcedFirstMoveCompulsion?: ForcedFirstMoveCompulsionState | null;
  pendingReaction?: PendingMatchReaction | null;
  interruptStack?: EngineInterruptFrame[];
  resolvedInterruptDedupKeys?: string[];
  offBoardReserves?: Record<string, OffBoardReserveEntry>;
  matchConfig?: MatchConfig | null;
  scenarioState?: ScenarioRuntimeState | null;
  rngCursor?: number;
  vp: { south: number; north: number };
  deedsVp: { south: number; north: number };
  sidePools: { south: Record<string, number>; north: Record<string, number> };
  deploymentZones: DeploymentZone[];
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
  rosters: {
    south: RosterSide;
    north: RosterSide;
  };
  units: Record<string, UnitState>;
  rollLog: RollLogEntry[];
  combatLog?: CombatLogEntry[];
  actionLog?: SerializedMatchAction[];
  note: string;
}

/* ============================================================================
 * Swappable Ruleset Interfaces (never hardcoded in engine logic)
 * ========================================================================== */

export interface BoardSizePreset {
  id: string;
  label: string;
  width: number;
  height: number;
  isDefault?: boolean;
}

export interface BaseCatalogEntry {
  id: string;
  label: string;
  base: BaseShape;
  silhouetteHeight: number;
}

export interface MarkerTypeDef {
  id: string;
  label: string;
  color: string;
  max: number;
}

export interface StatusFlagDef {
  id: string;
  label: string;
  halvesHeight?: boolean;
  nonBlocking?: boolean;
}

export interface TerrainPresetDef {
  id: string;
  label: string;
  floorZ: number;
  blockingZ: number;
  defaultShape?: TerrainFootprintShape;
  tags: string[];
}

export type TerrainPrefabCategory =
  | "ruined_buildings"
  | "trenches_raised"
  | "linear_cover"
  | "difficult_terrain"
  | "dangerous_terrain"
  | "landmarks_smoke";

export interface TerrainPrefabPartDef {
  partKey: string;
  label: string;
  presetId: string;
  partRole: TerrainPartRole;
  floorZ: number;
  blockingZ: number;
  undersideZ?: number;
  tags: string[];
  /** Local coordinates in inches relative to prefab center (0, 0) (+x East, +y North). */
  localPoints: Point2D[];
}

export interface TerrainPrefabDef {
  id: string;
  label: string;
  shortLabel: string;
  category: TerrainPrefabCategory;
  categoryLabel: string;
  summary: string;
  isCompound: boolean;
  parts: TerrainPrefabPartDef[];
}

export interface DiceRulesConfig {
  successTarget: number;
  critTarget: number;
  armourCap: number;
  injuryBrackets: {
    noEffectMax: number;
    minorMax: number;
    downMax: number;
  };
}

export interface MovementRulesConfig {
  meleeRangeInches: number;
  freeStepUpMaxInches: number;
  trenchFreeExitMaxInches: number;
  fallMinDropInches: number;
  fallBonusDicePerInches: number;
  maxChargeInches: number;
  difficultTerrainMultiplier: number;
  difficultTag: string;
  impassableTag: string;
  freeClimbBaseWidth: boolean;
  maxLedgeOverhangRatio: number;
  areaTerrainMinOverlapRatio?: number;
  gapSqueezeRatio?: number;
  slowDashMoveInches: number;
  slopeTags: string[];
  trenchTag: string;
  trenchWallTags?: string[];
  climbingDeviceTags?: string[];
  raisedGroundTag?: string;
  steepRaisedGroundMinInches?: number;
  gapJumpMinDepthInches?: number;
  gapJumpMaxMoveRatio?: number;
  divingChargeMinDropInches?: number;
  ledgeFallProximityInches?: number;
  dangerousTag?: string;
}

export interface MoraleRulesConfig {
  casualtyThresholdRatio: number;
}

export interface LoSRulesConfig {
  infiniteHeightTags: string[];
  coverTag: string;
  coverContactToleranceInches: number;
  coverContactEpsilonInches?: number;
  coverMinHeightInches: number;
  elevatedAdvantageInches: number;
}

export type EquipmentRange = number | "melee" | null;
export type RulesCurrency = "ducats" | "glory";

export interface CatalogArmouryUnitOverride {
  forUnits: string[];
  cost?: number | null;
  currency?: RulesCurrency | null;
  addedKeywords?: string[];
  notes?: string;
}

export interface CatalogArmouryEntry {
  itemId: string;
  name: string;
  category: string;
  cost: number | null;
  currency: RulesCurrency | null;
  costRange?: string;
  limit?: number | null;
  stipulations: string[];
  addedKeywords?: string[];
  unitOverrides?: CatalogArmouryUnitOverride[];
  overrideNotes?: string;
}

export interface CatalogGlobalBattlekitRule {
  ifHasKeyword: string;
  addKeywords: string[];
  notes?: string;
}

export interface CatalogFactionSpecialRule {
  name: string;
  rulesText: string;
}

export interface CatalogModelVariantOverride {
  cost?: number | null;
  currency?: RulesCurrency | null;
  limit?: string | null;
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number | null;
  goeticSlots?: number | null;
  addedAbilities?: string[];
  addedKeywords?: string[];
  notes?: string;
}

export interface CatalogFactionDef {
  id: string;
  name: string;
  parentId?: string;
  extends?: string;
  rulesVersion?: string;
  sourcePdf?: string;
  excludedUnitIds?: string[];
  promotedMercenaryIds?: string[];
  disallowMercenaries?: boolean;
  providesFullRoster?: boolean;
  specialRules?: CatalogFactionSpecialRule[];
  armoury?: CatalogArmouryEntry[];
  globalBattlekitRules?: CatalogGlobalBattlekitRule[];
}

export interface CatalogModelDef {
  id: string;
  name: string;
  factionId?: string;
  replacesUnitId?: string;
  isMercenary?: boolean;
  availableToFactionIds?: string[];
  base: BaseShape;
  silhouetteHeight?: number;
  defaultMove?: number;
  movement?: number;
  movementType?: "infantry" | "flying";
  fly?: boolean;
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  cost?: number | null;
  currency?: RulesCurrency | null;
  limit?: string | null;
  keywords?: string[];
  abilityIds?: string[];
  innateEquipment?: string[];
  innatePowers?: string[];
  goeticSlots?: number;
  rulesVersion?: string;
  sourcePdf?: string;
  variantOverrides?: Record<string, CatalogModelVariantOverride>;
}

export interface CatalogEquipmentDef {
  id: string;
  name: string;
  category: string;
  equipType?: string | null;
  type?: string | null;
  hands?: number | null;
  rangeInches: EquipmentRange;
  range?: string | null;
  meleeCapable?: boolean;
  modifiers: string[];
  keywords?: string[];
  specialRules?: string[];
  stipulations?: string[];
  cost?: number | null;
  currency?: RulesCurrency | null;
  limit?: number | null;
  rulesText: string;
  abilityIds?: string[];
  aura?: AuraSpec;
  rulesVersion?: string;
  sourcePdf?: string;
}

export interface CatalogSinScalingTier {
  keywords: string[];
  conditionalKeywords?: string[];
  notes?: string;
}

export interface CatalogRuleEntry {
  id: string;
  name: string;
  rulesText: string;
  factionId?: string;
  aura?: AuraSpec;
  powerKind?: "spell" | "ability" | "upgrade";
  cost?: number | null;
  currency?: RulesCurrency | null;
  sinCost?: string | null;
  stipulations?: string[];
  sinScaling?: Record<string, CatalogSinScalingTier>;
  rulesVersion?: string;
  sourcePdf?: string;
}

export interface RulesetCatalog {
  rulesetId: string;
  factions: Record<string, CatalogFactionDef>;
  models: Record<string, CatalogModelDef>;
  equipment: Record<string, CatalogEquipmentDef>;
  abilities: Record<string, CatalogRuleEntry>;
  upgrades: Record<string, CatalogRuleEntry>;
  advancements: Record<string, CatalogRuleEntry>;
  injuries: Record<string, CatalogRuleEntry>;
  keywords: Record<string, CatalogRuleEntry>;
}

export interface RulesetConstants {
  id: string;
  label: string;
  boardSizes: BoardSizePreset[];
  baseCatalog: BaseCatalogEntry[];
  markerTypes: MarkerTypeDef[];
  statusFlags: StatusFlagDef[];
  terrainPresets: TerrainPresetDef[];
  terrainPrefabs?: TerrainPrefabDef[];
  dice: DiceRulesConfig;
  movement: MovementRulesConfig;
  morale: MoraleRulesConfig;
  los?: LoSRulesConfig;
  catalog: RulesetCatalog;
}

/* ============================================================================
 * 3D Movement, Climb / Fall Events & Melee Engagement Types
 * ========================================================================== */

export type ClimbEdgeKind = "sheer" | "open_ladder" | "open_trench" | "open_slope";

export interface ClimbEvent {
  climbHeight: number;
  /** Paid vertical movement cost added by this climb (`=== climbHeight` for vertical climbs; `sqrt(dx^2+dz^2)-dx` for ascending ramps). */
  verticalCost?: number;
  wallBasePoint: Point2D;
  fullLedgePoint?: Point2D;
  lowerZ: number;
  upperZ: number;
  terrainId: string | null;
  terrainLabel: string;
  direction?: "up" | "down";
  startZ?: number;
  endZ?: number;
  startSidePoint?: Point2D;
  endSidePoint?: Point2D;
  spentInchesBeforeClimb?: number;
  edgeKind?: ClimbEdgeKind;
  requiresRiskyRoll?: boolean;
}

export interface FallEvent {
  dropInches: number;
  bonusInjuryDice: number;
  fromZ: number;
  toZ: number;
  fromTerrainLabel?: string;
  topLedgePos?: Point2D;
  fallLandingPos?: Point2D;
  fallLandingZ?: number;
  spentInchesAtDrop?: number;
  canClimbDown?: boolean;
}

export interface GapJumpFallLandingSpec {
  pos: Point2D;
  z: number;
  dropInches: number;
  bonusInjuryDice: number;
}

export interface GapJumpEvent {
  gapWidthInches: number;
  depthInches: number;
  upwardDeltaZ: number;
  dropOnLandingInches: number;
  totalJumpCostInches: number;
  spentInchesAtTakeoff: number;
  takeoffEdgePoint: Point2D;
  landingEdgePoint: Point2D;
  takeoffStandPos: Point2D;
  landingPos: Point2D;
  zTakeoff: number;
  zLanding: number;
  fromTerrainLabel?: string;
  toTerrainLabel?: string;
  takeoffFallLanding: GapJumpFallLandingSpec;
  landingFallLanding: GapJumpFallLandingSpec;
}

export interface DangerousTerrainEvent {
  terrainId: string;
  terrainLabel: string;
  entryPos: Point2D;
  entryZ: number;
  spentInchesAtEntry: number;
  hasFire: boolean;
  hasGas: boolean;
  hasShrapnel: boolean;
}

export interface LedgeDropProximity {
  withinThreshold: boolean;
  gapToLedgeInches: number;
  ledgeEdgePoint: Point2D;
  outwardNormal: Point2D;
  fromZ: number;
  fromTerrainId: string | null;
  fromTerrainLabel: string | null;
  fallLandingPos: Point2D;
  fallLandingZ: number;
  dropInches: number;
  bonusInjuryDice: number;
}

export interface MeleeEngagementPair {
  unitAId: string;
  unitBId: string;
  opposing: boolean;
  gap2D: number;
  gap3D: number;
  pointA: Point2D;
  pointB: Point2D;
}

/* ============================================================================
 * Transient UI / Viewport State
 * ========================================================================== */

export type EntityKind = "unit" | "terrain" | "marker" | "dz";

export interface SelectedEntity {
  kind: EntityKind;
  id: string;
}

export type EntitySelection = SelectedEntity | null;

export type AuraDisplayMode = "all" | "selected" | "off";

export type MoveCapMode = "clamp" | "free";

export type ForcedMoveKind = "push_pull" | "teleport";

export interface ForcedMoveConfig {
  active: boolean;
  mode: ForcedMoveKind;
}

export type CombatActionMode =
  | "shoot"
  | "fight"
  | "free_strike"
  | "torture"
  | "spell";

export type CombatActionMenuGroup =
  | "shoot"
  | "fight"
  | "free_strike"
  | "spell"
  | "all";

export interface CombatTargetingState {
  attackerId: string;
  actionMode: CombatActionMode;
  actionKey: string;
  menuGroup?: CombatActionMenuGroup;
  isOffHand?: boolean;
  sinCost?: number;
  sinDeductions?: { unitId: string; amount: number }[];
  groundTargetMode?: boolean;
  lockedTargetUnitId?: string | null;
  lockedTargetPoint?: { x: number; y: number; z: number } | null;
  lockedTargetMarkerId?: string | null;
  lockedExtraTargetIds?: string[];
  subAttackIndex?: number;
  subAttackTotal?: number;
  previousTargetId?: string | null;
  lockedSameTargetId?: string | null;
  excruciateActive?: boolean;
}

export type CanvasPickMode =
  | { kind: "los_target"; observerId: string }
  | { kind: "charge_target"; chargerId: string }
  | {
      kind: "place_scenario_marker";
      side: Side;
      label: string;
      radiusInches: number;
    }
  | {
      kind: "deploy_unit";
      unitId: string;
      side: Side;
      allowInfiltrateBand: boolean;
    }
  | {
      kind: "deploy_reinforcement";
      unitId: string;
      side: Side;
    }
  | {
      kind: "redeploy_point";
      unitId: string;
      maxRangeInches: number;
      label: string;
    }
  | null;

export interface RedeployOverlaySpec {
  unitId: string;
  originCenter: Point2D;
  originZ: number;
  /** Center-to-center circle radius corresponding to base-to-base max range (`originRadius + maxRange + unitRadius`). */
  rangeRadiusFromOriginCenterInches: number;
  rangeLabel: string;
  highlightTerrainIds: string[];
  highlightUnitIds?: string[];
  ghost: {
    center: Point2D;
    z: number;
    rot: number;
    base: BaseShape;
    side: Side;
    code: string;
    valid: boolean;
    badgeText: string;
    contactTerrainLabel?: string | null;
  } | null;
}

export interface ScenarioCanvasGuideLine {
  p1: Point2D;
  p2: Point2D;
  side: Side;
  label: string;
}

export interface ScenarioCanvasDeployGhost {
  unitId?: string;
  center: Point2D;
  z?: number;
  rot: number;
  base: BaseShape;
  side: Side;
  code: string;
  valid: boolean;
  reason?: string | null;
  deployTier?: "own_dz" | "normal_dz_plus_6" | "special_board_wide" | "illegal";
  statusPillText?: string | null;
  isInfiltrator?: boolean;
  isStaged?: boolean;
  willBeDugIn?: boolean;
  clampedFromWorld?: Point2D | null;
  clampReasonPill?: string | null;
  dzRimContact?: {
    boundaryPoint: Point2D;
    gapInches: number;
    bandLabel: string;
  } | null;
}

export interface ScenarioCanvasObjectiveOverlay {
  objectiveId: string;
  center: Point2D;
  radiusInches: number;
  /** Exact union boundary polygon(s) of the Objective terrain footprint evaluated for >50% control. */
  footprintPolygons?: Point2D[][];
  controlledBy: "neutral" | "contested" | Side;
  southCount: number;
  northCount: number;
  label: string;
  maxTopZ?: number;
  highlighted?: boolean;
  badgeNote?: string | null;
}

export interface ScenarioCanvasPreDeployMarkerGhost {
  center: Point2D;
  z: number;
  radiusInches: number;
  label: string;
  valid: boolean;
  reason?: string | null;
  clampedFromWorld?: Point2D | null;
  clampReasonPill?: string | null;
  statusPillText?: string | null;
}

export interface ScenarioCanvasExclusionDisc {
  id: string;
  center: Point2D;
  /** Visual ring radius in world inches from `center` (e.g. `r_source + auraInches` or fixed marker radius). */
  radiusInches: number;
  label: string;
  sourceCode?: string;
  auraInches?: number;
  tone: "anti_infiltrator" | "enemy_proximity" | "scenario_buffer" | "marker_buffer";
}

export interface ScenarioCanvasLegalZoneSpec {
  /** Merged horizontal scanline rectangles in world inches for fast 60fps legal-zone tinting. */
  fillRects: Array<{ x: number; y: number; w: number; h: number }>;
  /** Marching-Squares perimeter segments in world inches for crisp dashed outline. */
  contourSegments: Array<{ p1: Point2D; p2: Point2D }>;
  tone?: "emerald" | "amber";
}

export interface ScenarioCanvasReinforcementEdgeBand {
  side: Side;
  segments: Array<{ p1: Point2D; p2: Point2D }>;
  legalSegments?: Array<{ p1: Point2D; p2: Point2D }>;
  blockedSegments?: Array<{ p1: Point2D; p2: Point2D }>;
}

export interface ScenarioCanvasUnitHighlight {
  unitId: string;
  tone: "emerald_gold" | "crimson" | "amber";
  badgeText: string;
  ringStyle?: "solid" | "crosshair";
}

export interface ScenarioCanvasOverlaySpec {
  guideLines: ScenarioCanvasGuideLine[];
  deployGhost?: ScenarioCanvasDeployGhost | null;
  preDeployMarkerGhost?: ScenarioCanvasPreDeployMarkerGhost | null;
  reinforcementEdgeBands?: ScenarioCanvasReinforcementEdgeBand[];
  exclusionDiscs?: ScenarioCanvasExclusionDisc[];
  legalPlacementZone?: ScenarioCanvasLegalZoneSpec | null;
  unitHighlights?: ScenarioCanvasUnitHighlight[];
  objectives: ScenarioCanvasObjectiveOverlay[];
}

export interface BotActionPreviewOverlaySpec {
  side: Side;
  actionType: string;
  label: string;
  reason: string;
  actorUnitId?: string | null;
  ghostPose?: {
    unitId: string;
    x: number;
    y: number;
    z: number;
    rot: number;
    isDeploy?: boolean;
  } | null;
  pathPoints?: Point2D[];
  attackLine?: {
    from: Point2D;
    to: Point2D;
    targetUnitId?: string | null;
    tone: "attack" | "spell" | "charge" | "reaction";
    blastRadiusInches?: number | null;
  } | null;
  highlightUnitIds?: string[];
}

export interface UnitSpatialOverlaySpec {
  /** Remaining Move / Charge / Retreat contour radius outward from base edge (null to hide). */
  innerMoveRadiusInches: number | null;
  innerMoveLabel?: string;
  innerMoveTone?: "move" | "charge" | "retreat";
  /** Combined Move + Dash potential radius outward from base edge (null to hide). */
  outerDashRadiusInches: number | null;
  outerDashLabel?: string;
  /** Max melee threat reach outward from base edge when Threat (T) is active. */
  threatRadiusInches: number | null;
  threatLabel?: string;
  /** Effective maxMove allowance for an active drag gesture, plus rules-agnostic flags. */
  activeDragAllowance?: {
    maxMoveInches: number;
    effectiveMoveCharacteristicInches?: number;
    modeLabel: string;
    ignoreDifficultTerrain: boolean;
    ignoreClimbAndFall: boolean;
    suppressFreeStrikes: boolean;
    enforceEnemyEngagementBuffer: boolean;
    exemptEnemyTargetIds?: readonly string[];
    requireEndDisengaged: boolean;
    /** Optional rules-agnostic terrain override (e.g. dynamic Difficult Terrain auras or water-cost stripping). */
    effectiveTerrain?: readonly TerrainPiece[];
  };
}

export type TerrainFootprintShape =
  | "box_6x6"
  | "l_ruin_8x5"
  | "strip_8x2_5"
  | "wire_6x1_5"
  | "crater_4";

export interface LoSPair {
  observerId: string;
  targetId: string;
}

export type CanvasLabelMode = "clean" | "tactical" | "full";

export type ThreatDisplayMode = "off" | "selected" | "all";

export interface UnitThreatProfileSpec {
  unitId: string;
  maxThreatRangeInches: number;
  threatKind: "ranged" | "melee";
  rangeLabel: string;
}

export type LoSStatus = "CLEAR" | "PARTIAL" | "BLOCKED";

export interface LoSSuspendedSlab25D {
  bottomZ: number;
  topZ: number;
  terrainId: string;
  label: string;
}

export interface LoSUnitOccluder25D {
  id: string;
  code: string;
  side?: Side;
  x: number;
  y: number;
  z: number;
  /** Opaque body-core radius in inches (`baseRadius * 0.5`, torso mass excluding base rim/weapons). */
  coreRadius: number;
  /** Effective vertical body height in inches (standing `silhouetteHeight` or halved when `down`). */
  bodyHeight: number;
}

export interface LoSUnitBodySpan25D {
  bottomZ: number;
  topZ: number;
  unitId: string;
  code: string;
  side?: Side;
}

export interface LoSInterval25D {
  dStart: number;
  dEnd: number;
  floorZ: number;
  obstacleTop: number;
  terrainId: string | null;
  label: string;
  /** Optional suspended hollow decks/bridges `[bottomZ, topZ]` overhead on this interval. */
  slabs?: LoSSuspendedSlab25D[];
  /** Optional interposing deployed unit body-core vertical spans `[z, z + bodyHeight]` on this interval. */
  unitBodies?: LoSUnitBodySpan25D[];
}

export interface LoSRaySample25D {
  targetZ: number;
  clear: boolean;
  clipDist: number | null;
  clipZ: number | null;
}

export interface LoSResult25D {
  observerId: string;
  targetId: string;
  p1: Point2D;
  p2: Point2D;
  horizGap: number;
  gap3D: number;
  z1: number;
  h1: number;
  eyeZ: number;
  z2: number;
  h2: number;
  minVisibleTargetZ: number;
  status: LoSStatus;
  intervals: LoSInterval25D[];
  topRay: LoSRaySample25D;
  midRay: LoSRaySample25D;
  baseRay: LoSRaySample25D;
}

export type MoveLoSOriginStage = "move" | "dash" | "beyond_dash";

export interface MoveLoSSightlineTarget {
  targetUnitId: string;
  targetCode: string;
  fromPoint: Point2D;
  toPoint: Point2D;
  horizGap: number;
  gap3D: number;
  losStatus: "CLEAR" | "PARTIAL";
  bestActionLabel: string;
  maxRangeInches: number;
  /** Solid line when Short Range (<= range/2) OR weapon/spell ignores Long Range; dashed when Long Range (-1D). */
  isSolidLine: boolean;
  isLongRange: boolean;
  ignoresLongRange: boolean;
  hasCover: boolean;
  coverEffect: "none" | "penalty" | "inverted" | "ignored";
  hasElevatedBonus: boolean;
}

export interface MoveLoSSightlineResult {
  unitId: string;
  originStage: MoveLoSOriginStage;
  originPos: { x: number; y: number; z: number; rot: number };
  maxWeaponRangeInches: number;
  targets: MoveLoSSightlineTarget[];
}

export interface StagedMoveGhost {
  unitId: string;
  startPos: Point2D;
  startZ: number;
  startRot: number;
  desiredRot: number;
  waypoints: Point2D[];
  desiredPos: Point2D;
  preferredTargetZ: number | null;
  startedEngaged: boolean;
  initialEngagedEnemyIds: string[];
  dragMode: ActiveDragAllowanceMode;
  modeLabel: string;
  usedAtStageStart: number;
  maxMoveInches: number;
  combinedMoveDashInches: number | null;
  effectiveMoveCharacteristicInches: number;
  ignoreDifficultTerrain: boolean;
  ignoreClimbAndFall: boolean;
  suppressFreeStrikes: boolean;
  enforceEnemyEngagementBuffer: boolean;
  exemptEnemyTargetIds?: readonly string[];
  requireEndDisengaged: boolean;
  /** Optional rules-agnostic terrain override carried from `activeDragAllowance.effectiveTerrain`. */
  effectiveTerrain?: readonly TerrainPiece[];
  /** True when the clamped Move leg was committed and the remaining tail is pre-staged awaiting Dash (Risky) pass. */
  awaitingDashUnlock?: boolean;
  /** Optional player preference for Diving Charge when staging a >=3.0" charge drop into melee (defaults true). */
  preferDivingCharge?: boolean;
}

export interface SavedCheckpoint {
  id: string;
  name: string;
  savedAt: number;
  turn: number;
  unitCount: number;
  state: MatchState;
}
