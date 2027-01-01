import {
  classifyActionTotal,
  describeDicePool,
  rollDicePool,
} from "./dice";
import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeBaseSupportAtElevation,
  computeLoS25D,
  distance2D,
  distanceToPolygonEdges,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  FLUSH_CONTACT_MARGIN_IN,
  getBaseRadiiInches,
  getPolygonEdgeOutwardNormal,
  getStackedWalkableFloorsAtPoint,
  getTerrainFloorAtPoint,
  getTopmostTerrainAtPoint,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  isSlopedRampPiece,
  isUnitNonBlocking,
  isUnitOutOfAction,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  mmToInches,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  resolveSlopedRampGradient,
  roundCoord,
  sampleBasePerimeter,
  sampleSlopedRampElevationAtPoint,
  signedPolygonArea2,
  type SlopedRampGradient,
  type UnitFootprint3D,
} from "./geometry";
import type { ScenarioEngineLifecycleHooks } from "./state";
import type {
  BaseShape,
  BattlefieldArchetypeId,
  BoardConfig,
  DeploymentZone,
  GloriousDeedDef,
  InfiltratorDeploymentMode,
  LedgeDropProximity,
  MatchConfig,
  MatchState,
  MovementRulesConfig,
  Point2D,
  RolledDie,
  RollLogEntry,
  RulesetConstants,
  ScenarioCanvasExclusionDisc,
  ScenarioCanvasLegalZoneSpec,
  ScenarioCanvasOverlaySpec,
  Side,
  StartOfTurnTaskRecord,
  TerrainPiece,
  UnitProfile,
} from "./types";

/* ============================================================================
 * Deterministic Seeded PRNG (mulberry32)
 * ========================================================================== */

export function hashSeedInput(seed: number | string): number {
  if (typeof seed === "number" && Number.isFinite(seed)) {
    return (Math.trunc(seed) >>> 0) || 1;
  }
  const str = String(seed).trim() || "1";
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

export function createMulberry32(seed: number | string): () => number {
  let a = hashSeedInput(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rollD6WithRng(rng: () => number): number {
  return Math.floor(rng() * 6) + 1;
}

export function oppositeSide(side: Side): Side {
  return side === "south" ? "north" : "south";
}

export function nextDeterministicMatchRng(
  draft: MatchState,
  salt = ""
): () => number {
  const nextCursor = Math.max(0, Math.trunc(draft.rngCursor ?? 0)) + 1;
  draft.rngCursor = nextCursor;
  const baseSeed = hashSeedInput(draft.matchConfig?.seed ?? 1);
  const saltHash = salt ? hashSeedInput(salt) : 0;
  const mixed =
    (baseSeed ^ Math.imul(nextCursor, 0x9e3779b1) ^ saltHash) >>> 0;
  return createMulberry32(mixed || 1);
}

export function isUnitInOffBoardReserve(
  state: Pick<MatchState, "offBoardReserves"> | null | undefined,
  unitId: string
): boolean {
  return Boolean(state?.offBoardReserves && state.offBoardReserves[unitId]);
}

export function getSideOffBoardReserveIds(
  state: Pick<MatchState, "offBoardReserves" | "units"> | null | undefined,
  side: Side,
  opts?: { readyAtTurn?: number }
): string[] {
  const reserves = state?.offBoardReserves;
  if (!reserves) return [];
  const out: string[] = [];
  for (const [uid, entry] of Object.entries(reserves)) {
    if (!entry || entry.side !== side) continue;
    if (state?.units?.[uid]) continue;
    if (typeof opts?.readyAtTurn === "number") {
      if (opts.readyAtTurn < entry.minTurn) continue;
      if (entry.blockedTurn === opts.readyAtTurn) continue;
    }
    out.push(uid);
  }
  return out;
}

export function hasUnactivatedUnitsForSide(
  state: MatchState,
  ruleset: RulesetConstants | undefined,
  side: Side
): boolean {
  const statusFlags = ruleset?.statusFlags ?? [{ id: "ooa", label: "OoA", nonBlocking: true }];
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u) continue;
    if (isUnitNonBlocking(u, statusFlags)) continue;
    if (!u.flags.includes("activated")) {
      return true;
    }
  }
  if (
    getSideOffBoardReserveIds(state, side, { readyAtTurn: state.turn }).length >
    0
  ) {
    return true;
  }
  return false;
}

/**
 * Returns the explicit side (`"south" | "north"`) currently awaited for the next
 * legal action or mid-action reaction interrupt, or `null` when in Blank Sandbox
 * (`scenarioState == null`) or once the match has reached `"game_over"`.
 */
export function getAwaitingSide(
  state: MatchState,
  ruleset?: RulesetConstants
): Side | null {
  if (state.interruptStack && state.interruptStack.length > 0) {
    const top = state.interruptStack[state.interruptStack.length - 1];
    if (top) return top.controllerSide;
  }
  if (state.pendingReaction) {
    return state.pendingReaction.awaitingSide;
  }
  const sc = state.scenarioState;
  if (!sc) return null;

  switch (sc.phase) {
    case "game_over":
      return null;
    case "terrain_review":
      return state.matchConfig?.terrainBuilderSide ?? "south";
    case "deployment_rolloff":
      return sc.dzRollOff?.chooserSide ?? "south";
    case "pre_deploy_markers":
      return sc.preDeployMarkers?.nextSide ?? "south";
    case "deployment":
      return sc.deployment?.nextSide ?? "south";
    case "post_deploy_secret": {
      const pds = sc.postDeploySecret;
      if (!pds) return "south";
      if (!pds.completedSides.south) return "south";
      if (!pds.completedSides.north) return "north";
      return null;
    }
    case "turn_start_reinforcements":
      return sc.turnStartReinforcements?.nextSide ?? "south";
    case "initiative": {
      const init = sc.initiative;
      if (!init) return "south";
      if (init.morpheanMindAvailable && !init.morpheanMindDecided) {
        return init.rawWinnerSide;
      }
      return init.winnerSide;
    }
    case "activation": {
      if (state.activeActivation) {
        const uid = state.activeActivation.unitId;
        if (state.rosters.south.profiles.some((p) => p.id === uid)) {
          return "south";
        }
        if (state.rosters.north.profiles.some((p) => p.id === uid)) {
          return "north";
        }
      }
      if (state.forcedNextActivation) {
        const fu = state.units[state.forcedNextActivation.unitId];
        const statusFlags = ruleset?.statusFlags ?? [
          { id: "ooa", label: "OoA", nonBlocking: true },
        ];
        if (
          fu &&
          !isUnitNonBlocking(fu, statusFlags) &&
          !fu.flags.includes("activated")
        ) {
          return state.forcedNextActivation.side;
        }
      }
      if (state.matchConfig?.provingGround) {
        return state.activeSide ?? "south";
      }
      const pref: Side = state.activeSide ?? "south";
      if (hasUnactivatedUnitsForSide(state, ruleset, pref)) return pref;
      const opp = oppositeSide(pref);
      if (hasUnactivatedUnitsForSide(state, ruleset, opp)) return opp;
      return sc.initiative?.winnerSide ?? pref;
    }
    case "morale": {
      const mp = sc.moralePhase;
      const initWinner: Side = sc.initiative?.winnerSide ?? "south";
      if (!mp) return initWinner;
      if (!mp.orderDecided && !mp.checkedSides.south && !mp.checkedSides.north) {
        return initWinner;
      }
      if (mp.orderFirstSide && !mp.checkedSides[mp.orderFirstSide]) {
        return mp.orderFirstSide;
      }
      if (!mp.checkedSides.south) return "south";
      if (!mp.checkedSides.north) return "north";
      return initWinner;
    }
    default:
      return null;
  }
}

/* ============================================================================
 * Rules-Agnostic Scenario Descriptor Contract
 * ========================================================================== */

export interface DeployableTerrainSpawnSpec {
  kind: "field_shrine" | "altar_of_torment";
  label: string;
  diameterMm: number;
  blockingZ: number;
  tags: string[];
}

export interface ClassifiedDeploymentUnit {
  isInfiltrator: boolean;
  isInsomniac: boolean;
  isParanoid: boolean;
  isShellShocked: boolean;
  isCompanionSubUnit: boolean;
  countsTowardDeploymentForceCount: boolean;
  moraleWeight: number;
  seedDugInOnOpen: boolean;
  seedDownOnDeploy: boolean;
  activatesMartyrdomPills: boolean;
  boundAmmunitionMap: Record<string, string>;
  spawnsDeployableTerrain: DeployableTerrainSpawnSpec[];
  initialMarkers: Record<string, number>;
}

export interface SpecialInfiltratorEnemyRepelZone {
  unitId: string;
  minGapInches: number;
  checkLoS: boolean;
}

export interface SpecialInfiltratorConstraints {
  ignoreEnemyLoS: boolean;
  enemyRepelZones: SpecialInfiltratorEnemyRepelZone[];
}

export interface EvaluatedObjectiveStatus {
  objectiveId: string;
  label: string;
  center: Point2D;
  radiusInches: number;
  footprintPolygons?: Point2D[][];
  southUnitIds: string[];
  northUnitIds: string[];
  controlledBy: "neutral" | "contested" | Side;
  vpValue: number;
  maxTopZ?: number;
}

export interface InfiltratorCandidateEvaluation {
  ok: boolean;
  z: number;
  rot: number;
  tier: "own_dz" | "normal_dz_plus_6" | "special_board_wide" | "illegal";
  deployedViaSpecialInfiltrator: boolean;
  reason?: string;
  statusPillText?: string;
}

export interface ScenarioTurnEndScoringResult {
  southVp: number;
  northVp: number;
  controlledObjectiveIds: { south: string[]; north: string[] };
  objectives: EvaluatedObjectiveStatus[];
}

export interface ScenarioEndOfGameBonusResult {
  southBonus: number;
  northBonus: number;
  summaryLines: string[];
}

export interface ScenarioMoraleSideInfo {
  side: Side;
  rosterName: string;
  startingMoraleCount: number;
  shrineCount: number;
  shrineStandingBonus: number;
  effectiveTotal: number;
  downWeight: number;
  ooaWeight: number;
  casualtiesWeight: number;
  threshold: number;
  thresholdMet: boolean;
  shaken: boolean;
  fled: boolean;
  hasProudDefiance: boolean;
  hasGreatBanner: boolean;
  hasStandingLeader: boolean;
  requiresMoraleCheck: boolean;
  diceMod: number;
  modifierBadges: string[];
}

export interface ScenarioDescriptor {
  id: string;
  name: string;
  summary: string;
  maxTurns: number;
  defaultArchetype: BattlefieldArchetypeId;
  allowedArchetypes?: readonly BattlefieldArchetypeId[];
  /** Rules-agnostic layout token forwarded by ruleset callers to map generation (never interpreted in `src/engine/`). */
  mapLayout?: string;
  anchorObjectives?: boolean;
  moraleEnabled?: boolean;
  requiresPostDeploySecret?: boolean;
  deferTableWipeUntilAfterReinforcements?: boolean;
  requiresPreDeployMarkers?: (state: MatchState) => boolean;
  initPreDeployMarkers?: (
    draft: MatchState,
    ruleset: RulesetConstants
  ) => {
    totalToPlace: number;
    firstSide: Side;
    markerKindLabel: string;
  } | null;
  validatePreDeployMarkerPlacement?: (
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side,
    point: Point2D
  ) => { ok: true; z: number } | { ok: false; reason: string };
  commitPreDeployMarkerPlacement?: (
    draft: MatchState,
    ruleset: RulesetConstants,
    side: Side,
    point: Point2D,
    z: number
  ) => { ok: true; markerId: string; label: string } | { ok: false; reason: string };
  findAutoPreDeployMarkerPlacement?: (
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side
  ) => Point2D | null;
  getPreDeployMarkerOverlayZone?: (
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side
  ) => {
    legalZone: ScenarioCanvasLegalZoneSpec | null;
    exclusionDiscs: ScenarioCanvasExclusionDisc[];
  };
  clampPreDeployMarkerCursor?: (
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side,
    cursorWorld: Point2D,
    opts?: { refereeOverride?: boolean }
  ) => {
    point: Point2D;
    z: number;
    valid: boolean;
    reason?: string | null;
    clamped: boolean;
    clampedFromWorld: Point2D | null;
    clampReasonPill: string | null;
    statusPillText: string | null;
  };
  computeInitialDeploymentCaps?: (
    draft: MatchState,
    ruleset: RulesetConstants
  ) => {
    south: number;
    north: number;
    rollEntries?: RollLogEntry[];
  } | null;
  computeInitialDeploymentModelWeight?: (
    state: MatchState,
    ruleset: RulesetConstants,
    profile: UnitProfile
  ) => number;
  onDeploymentZonesSwapped?: (
    draft: MatchState,
    ruleset: RulesetConstants
  ) => void;
  onTurnEnded?: (
    draft: MatchState,
    ruleset: RulesetConstants,
    completedTurn: number
  ) => void;
  onEarlyGameOver?: (
    draft: MatchState,
    ruleset: RulesetConstants
  ) => void;
  infiltratorMode: InfiltratorDeploymentMode;
  infiltratorNormalBandInches: number;
  specialObjectiveBufferInches?: number;
  noInfiltrateObjectiveRadiusInches?: number;
  specialTerrainExclusionTag?: string;
  specialTerrainExclusionBufferInches?: number;
  onMatchInitialized?(
    draft: MatchState,
    ruleset: RulesetConstants
  ): void;
  resolveActiveGloriousDeeds(
    state: MatchState,
    ruleset: RulesetConstants
  ): GloriousDeedDef[];
  classifyDeploymentUnit(
    state: MatchState,
    ruleset: RulesetConstants,
    profile: UnitProfile,
    opts?: {
      preferredAmmoBindings?: Record<string, string>;
      useMartyrdomPills?: boolean;
    }
  ): ClassifiedDeploymentUnit;
  findPairedCompanionToCoDeploy?(
    state: MatchState,
    ruleset: RulesetConstants,
    handlerProfile: UnitProfile
  ): UnitProfile | null;
  isPointOnOpenTerrainForDugIn(
    state: MatchState,
    ruleset: RulesetConstants,
    profile: UnitProfile,
    center: Point2D,
    rot: number,
    z: number
  ): boolean;
  getSpecialInfiltratorConstraints?(
    state: MatchState,
    ruleset: RulesetConstants,
    deployerProfile: UnitProfile
  ): SpecialInfiltratorConstraints;
  evaluateInfiltratorCandidate?(
    state: MatchState,
    ruleset: RulesetConstants,
    profile: UnitProfile,
    input: {
      x: number;
      y: number;
      z?: number;
      rot?: number;
      useNormalFallback?: boolean;
    }
  ): InfiltratorCandidateEvaluation;
  collectInfiltratorExclusionDiscs?: (
    state: MatchState,
    ruleset: RulesetConstants,
    profile: UnitProfile,
    opts?: {
      infiltratorMode?: InfiltratorDeploymentMode;
      useNormalFallback?: boolean;
    }
  ) => ScenarioCanvasExclusionDisc[];
  clampInfiltratorInteractivePose?: (
    state: MatchState,
    ruleset: RulesetConstants,
    profile: UnitProfile,
    cursorWorld: Point2D,
    opts?: {
      rot?: number;
      infiltratorMode?: InfiltratorDeploymentMode;
      infiltratorBandInches?: number;
      useNormalFallback?: boolean;
      refereeOverride?: boolean;
    }
  ) => {
    x: number;
    y: number;
    clamped: boolean;
    clampedFromWorld: Point2D | null;
    clampReasonPill: string | null;
    usedSafeHarbor: boolean;
  };
  validatePostDeploySelection?(
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side,
    selection: Record<string, unknown>
  ): { ok: true; normalized: Record<string, unknown> } | { ok: false; reason: string };
  applyPostDeploySelection?(
    draft: MatchState,
    ruleset: RulesetConstants,
    side: Side,
    selection: Record<string, unknown>
  ): void;
  countStandingForInitiative(
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side
  ): { count: number; excludedUnitIds: string[] };
  canSideUseMorpheanMind(
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side
  ): boolean;
  collectStartOfTurnTasks(
    state: MatchState,
    ruleset: RulesetConstants
  ): StartOfTurnTaskRecord[];
  evaluateObjectives(
    state: MatchState,
    ruleset: RulesetConstants
  ): EvaluatedObjectiveStatus[];
  evaluateTurnEndScoring?(
    state: MatchState,
    ruleset: RulesetConstants
  ): ScenarioTurnEndScoringResult;
  evaluateEndOfGameBonusVp?(
    draft: MatchState,
    ruleset: RulesetConstants
  ): ScenarioEndOfGameBonusResult;
  evaluateMorale(
    state: MatchState,
    ruleset: RulesetConstants,
    side: Side
  ): ScenarioMoraleSideInfo;
  onMoralePassed?(
    draft: MatchState,
    ruleset: RulesetConstants,
    side: Side
  ): void;
  buildLifecycleHooks(): ScenarioEngineLifecycleHooks;
}

/* ============================================================================
 * Zone & Footprint Legality Helpers
 * ========================================================================== */

function makeDeterministicId(prefix: string, turn: number, seq: number): string {
  return `${prefix}_t${turn}_s${seq}`;
}

export function isPointInsidePolygonOrOnEdge(
  pt: Point2D,
  polygon: Point2D[],
  eps = 1e-3
): boolean {
  if (polygon.length < 3) return false;
  if (pointInPolygon(pt, polygon)) return true;
  return distanceToPolygonEdges(pt, polygon) <= eps;
}

function buildStrictFootprintBoundaryPoints(footprint: {
  center: Point2D;
  rot: number;
  base: BaseShape;
}): Point2D[] {
  const { center, rot, base } = footprint;
  const supX = baseSupportRadiusInWorldDir(rot, base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, base, { x: 0, y: 1 });
  return [
    center,
    { x: center.x - supX, y: center.y },
    { x: center.x + supX, y: center.y },
    { x: center.x, y: center.y - supY },
    { x: center.x, y: center.y + supY },
    ...sampleBasePerimeter(center, rot, base, 64),
  ];
}

export function isBaseWhollyWithinZone(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  dz: DeploymentZone,
  board: { width: number; height: number }
): boolean {
  const pts = buildStrictFootprintBoundaryPoints(footprint);
  for (const p of pts) {
    if (
      p.x < -1e-3 ||
      p.x > board.width + 1e-3 ||
      p.y < -1e-3 ||
      p.y > board.height + 1e-3
    ) {
      return false;
    }
    if (!isPointInsidePolygonOrOnEdge(p, dz.points, 1.5e-3)) {
      return false;
    }
  }
  return true;
}

export function isBaseWhollyWithinExpandedZoneBand(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  dz: DeploymentZone,
  bandInches: number,
  board: { width: number; height: number },
  enemyDz?: DeploymentZone | null
): boolean {
  const pts = buildStrictFootprintBoundaryPoints(footprint);
  for (const p of pts) {
    if (
      p.x < -1e-3 ||
      p.x > board.width + 1e-3 ||
      p.y < -1e-3 ||
      p.y > board.height + 1e-3
    ) {
      return false;
    }
    const insideOwn = isPointInsidePolygonOrOnEdge(p, dz.points, 1.5e-3);
    if (!insideOwn) {
      const distToOwnEdge = distanceToPolygonEdges(p, dz.points);
      if (distToOwnEdge > bandInches + 1.5e-3) {
        return false;
      }
    }
    if (enemyDz && pointInPolygon(p, enemyDz.points)) {
      return false;
    }
  }
  return true;
}

/* ============================================================================
 * Match Initialization & Pre-Deployment Transitions
 * ========================================================================== */

export function countOnTableAliveUnitModels(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): number {
  let count = 0;
  for (const p of state.rosters[side].profiles) {
    const u = state.units[p.id];
    if (!u) continue;
    if (isUnitOutOfAction(u, ruleset.statusFlags)) continue;
    count += 1;
  }
  return count;
}

export function isUnitQueuedAsReinforcement(
  state: MatchState,
  unitId: string
): boolean {
  const q = state.scenarioState?.reinforcementQueueBySide;
  if (!q) return false;
  return q.south.includes(unitId) || q.north.includes(unitId);
}

export function getQueuedReinforcementIdsForSide(
  state: MatchState,
  side: Side
): string[] {
  const raw = state.scenarioState?.reinforcementQueueBySide?.[side];
  if (!Array.isArray(raw)) return [];
  return raw.filter((uid) => !state.units[uid]);
}

export function hasAnyQueuedReinforcements(state: MatchState): boolean {
  return (
    getQueuedReinforcementIdsForSide(state, "south").length > 0 ||
    getQueuedReinforcementIdsForSide(state, "north").length > 0
  );
}

export function getInitialDeploymentModelWeight(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  profile: UnitProfile
): number {
  const raw = descriptor.computeInitialDeploymentModelWeight?.(
    state,
    ruleset,
    profile
  );
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.round(raw)
    : 1;
}

export function getRemainingInitialDeploymentCapacity(
  state: MatchState,
  side: Side
): number | null {
  const dep = state.scenarioState?.deployment;
  if (!dep?.initialCapBySide) return null;
  const cap = dep.initialCapBySide[side];
  const used = dep.usedWeightBySide?.[side] ?? 0;
  return Math.max(0, cap - used);
}

/**
 * Rules-agnostic end-of-match cleanup: any unit still stowed off-board inside a carrier
 * when the match terminates is converted to `Out of Action` (`"ooa"`) and detached
 * BEFORE End-of-Game Scenario VPs, Marks, Kill Bounties, or Glorious Deeds evaluate.
 */
export function convertStowedUnitsToOoAOnMatchEnd(draft: MatchState): string[] {
  const converted: string[] = [];
  for (const [uid, u] of Object.entries(draft.units)) {
    if (!u || !u.stowedInUnitId) continue;
    delete u.stowedInUnitId;
    if (!u.flags.includes("ooa")) {
      u.flags.push("ooa");
    }
    converted.push(uid);
  }
  if (draft.offBoardReserves) {
    for (const [uid, entry] of Object.entries(draft.offBoardReserves)) {
      if (!entry) continue;
      if (!draft.units[uid]) {
        draft.units[uid] = {
          x: 0,
          y: 0,
          z: 0,
          rot: entry.side === "south" ? 0 : 180,
          markers: {},
          flags: ["ooa"],
        };
      } else if (!draft.units[uid].flags.includes("ooa")) {
        draft.units[uid].flags.push("ooa");
      }
      converted.push(uid);
    }
    delete draft.offBoardReserves;
  }
  return converted;
}

export function checkImmediateTableWipe(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor?: ScenarioDescriptor,
  opts?: {
    beforeTurnReinforcements?: boolean;
    afterReinforcementsResolved?: boolean;
  }
): boolean {
  if (draft.matchConfig?.provingGround) return false;
  const sc = draft.scenarioState;
  if (!sc) return false;
  if (
    sc.phase === "terrain_review" ||
    sc.phase === "deployment_rolloff" ||
    sc.phase === "pre_deploy_markers" ||
    sc.phase === "deployment" ||
    sc.phase === "post_deploy_secret" ||
    sc.phase === "game_over"
  ) {
    return false;
  }

  const southAlive = countOnTableAliveUnitModels(draft, ruleset, "south");
  const northAlive = countOnTableAliveUnitModels(draft, ruleset, "north");
  if (southAlive > 0 && northAlive > 0) return false;

  const isSideShieldedByReinforcements = (side: Side): boolean => {
    // Rules-agnostic off-board reserves shield their side from premature table-wipe
    // while they can still arrive on the current or a future turn.
    const reserves = getSideOffBoardReserveIds(draft, side);
    if (reserves.length > 0) {
      const canStillArrive = reserves.some((uid) => {
        const entry = draft.offBoardReserves?.[uid];
        if (!entry) return false;
        if (entry.minTurn > draft.maxTurns) return false;
        if (draft.turn < draft.maxTurns) return true;
        return entry.blockedTurn !== draft.turn;
      });
      if (canStillArrive) return true;
    }

    const deferEnabled = Boolean(
      descriptor?.deferTableWipeUntilAfterReinforcements ||
        draft.scenarioState?.deferTableWipeUntilAfterReinforcements
    );
    if (!deferEnabled) return false;
    const queued = getQueuedReinforcementIdsForSide(draft, side).length;
    if (queued <= 0) return false;
    if (opts?.afterReinforcementsResolved) return false;
    if (opts?.beforeTurnReinforcements) return true;
    return draft.turn < draft.maxTurns;
  };

  const southWiped =
    southAlive === 0 && !isSideShieldedByReinforcements("south");
  const northWiped =
    northAlive === 0 && !isSideShieldedByReinforcements("north");
  if (!southWiped && !northWiped) return false;

  convertStowedUnitsToOoAOnMatchEnd(draft);
  descriptor?.onEarlyGameOver?.(draft, ruleset);
  syncDeedsVp(draft, ruleset, descriptor);

  if (southWiped && northWiped) {
    sc.phase = "game_over";
    draft.activeActivation = null;
    draft.pendingReaction = null;
    delete draft.forcedNextActivation;
    delete draft.forcedFirstMoveCompulsion;
    sc.winner = {
      side: "draw",
      reason: "table_wipe",
      summary: "Mutual Annihilation — no models remain on the battlefield!",
    };
    return true;
  }

  const winningSide: Side = northWiped ? "south" : "north";
  const losingSide: Side = oppositeSide(winningSide);
  sc.phase = "game_over";
  draft.activeActivation = null;
  draft.pendingReaction = null;
  delete draft.forcedNextActivation;
  delete draft.forcedFirstMoveCompulsion;
  sc.winner = {
    side: winningSide,
    reason: "table_wipe",
    summary: `${draft.rosters[winningSide].name} wins immediately — ${draft.rosters[losingSide].name} has no models remaining on the battlefield!`,
  };
  return true;
}

export function syncDeedsVp(
  draft: MatchState,
  ruleset?: RulesetConstants,
  descriptor?: ScenarioDescriptor
): void {
  const sc = draft.scenarioState;
  if (!sc) return;
  const defs =
    descriptor && ruleset
      ? descriptor.resolveActiveGloriousDeeds(draft, ruleset)
      : [];
  const vpById = new Map(defs.map((d) => [d.id, d.vp]));
  let southDeeds = 0;
  let northDeeds = 0;
  for (const claim of Object.values(sc.claimedDeeds)) {
    const val =
      typeof claim.vp === "number" && Number.isFinite(claim.vp)
        ? claim.vp
        : vpById.get(claim.deedId) ?? 1;
    if (claim.side === "south") southDeeds += val;
    else if (claim.side === "north") northDeeds += val;
  }
  draft.deedsVp.south = southDeeds;
  draft.deedsVp.north = northDeeds;
}

export interface InitializeScenarioMatchInput {
  board?: { width: number; height: number };
  matchConfig: MatchConfig;
  terrain: TerrainPiece[];
  deploymentZones: DeploymentZone[];
  scenarioMarkers: MatchState["scenarioMarkers"];
  southRoster: { name: string; faction?: string; profiles: UnitProfile[] };
  northRoster: { name: string; faction?: string; profiles: UnitProfile[] };
  startInTerrainReview?: boolean;
}

export function initializeScenarioMatch(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  input: InitializeScenarioMatchInput
): void {
  if (input.board) {
    draft.board = {
      width: input.board.width,
      height: input.board.height,
    };
  }
  draft.turn = 1;
  draft.maxTurns = descriptor.maxTurns;
  draft.activeActivation = null;
  draft.pendingReaction = null;
  draft.actionLog = [];
  draft.rngCursor = 0;
  draft.vp = { south: 0, north: 0 };
  draft.deedsVp = { south: 0, north: 0 };
  draft.sideState = {
    south: { shaken: false },
    north: { shaken: false },
  };

  const lockNonReview = !input.startInTerrainReview;
  draft.terrain = input.terrain.map((t) => ({
    ...structuredClone(t),
    locked:
      lockNonReview || Boolean(t.objectiveId || t.tags.includes("indestructible"))
        ? true
        : Boolean(t.locked),
  }));
  draft.deploymentZones = structuredClone(input.deploymentZones);
  draft.scenarioMarkers = structuredClone(input.scenarioMarkers);

  draft.rosters = {
    south: {
      name: input.southRoster.name.trim() || "South Force",
      ...(input.southRoster.faction ? { faction: input.southRoster.faction } : {}),
      profiles: input.southRoster.profiles.map((p) => ({
        ...structuredClone(p),
        side: "south",
      })),
    },
    north: {
      name: input.northRoster.name.trim() || "North Force",
      ...(input.northRoster.faction ? { faction: input.northRoster.faction } : {}),
      profiles: input.northRoster.profiles.map((p) => ({
        ...structuredClone(p),
        side: "north",
      })),
    },
  };
  // All units start off-board on the pre-game Deployment Bench
  draft.units = {};
  draft.matchConfig = structuredClone(input.matchConfig);

  const activeDeeds = descriptor.resolveActiveGloriousDeeds(draft, ruleset);
  draft.scenarioState = {
    phase: input.startInTerrainReview ? "terrain_review" : "deployment_rolloff",
    ...(descriptor.deferTableWipeUntilAfterReinforcements
      ? { deferTableWipeUntilAfterReinforcements: true }
      : {}),
    startingMoraleCount: { south: 0, north: 0 },
    activeDeedIds: activeDeeds.map((d) => d.id),
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };

  descriptor.onMatchInitialized?.(draft, ruleset);

  if (!input.startInTerrainReview) {
    setupDzRollOff(draft);
  }
}

export function setupDzRollOff(
  draft: MatchState,
  manualRolls?: { south: number; north: number }
): void {
  const sc = draft.scenarioState;
  const cfg = draft.matchConfig;
  if (!sc || !cfg) return;

  for (const piece of draft.terrain) {
    piece.locked = true;
  }

  if (cfg.symmetry === "asymmetric" || cfg.terrainEditedManually) {
    const builder = cfg.terrainBuilderSide ?? "south";
    const nonBuilder = oppositeSide(builder);
    sc.phase = "deployment_rolloff";
    sc.dzRollOff = {
      southRoll: 0,
      northRoll: 0,
      chooserSide: nonBuilder,
      reason: "asymmetric_non_builder",
      resolved: false,
    };
    return;
  }

  const rng = createMulberry32(cfg.seed ^ 0x51a7e1);
  let sRoll = manualRolls?.south ?? rollD6WithRng(rng);
  let nRoll = manualRolls?.north ?? rollD6WithRng(rng);
  while (sRoll === nRoll && !manualRolls) {
    sRoll = rollD6WithRng(rng);
    nRoll = rollD6WithRng(rng);
  }
  const chooser: Side = sRoll >= nRoll ? "south" : "north";
  sc.phase = "deployment_rolloff";
  sc.dzRollOff = {
    southRoll: sRoll,
    northRoll: nRoll,
    chooserSide: chooser,
    reason: "rolloff",
    resolved: false,
  };
}

export function lockTerrainAndBeginDzRollOff(
  draft: MatchState,
  opts?: { editedManually?: boolean; builderSide?: Side }
): void {
  if (!draft.matchConfig || !draft.scenarioState) return;
  if (opts?.editedManually !== undefined) {
    draft.matchConfig.terrainEditedManually = Boolean(opts.editedManually);
  }
  if (opts?.builderSide) {
    draft.matchConfig.terrainBuilderSide = opts.builderSide;
  }
  setupDzRollOff(draft);
}

/**
 * Swaps which warband and controller occupies South DZ vs North DZ during pre-game
 * `deployment_rolloff` without advancing phase (also reused by `resolveDzChoiceAndStartDeployment`
 * when `swapSides: true`). Keeps DZ roll-off chooser identity, rolls, builder side, and active
 * Glorious Deeds synchronized with the swapped forces.
 */
export function swapDeploymentZoneSides(
  draft: MatchState,
  ruleset?: RulesetConstants,
  descriptor?: ScenarioDescriptor
): void {
  const prevSouth = structuredClone(draft.rosters.south);
  const prevNorth = structuredClone(draft.rosters.north);
  draft.rosters.south = {
    ...prevNorth,
    profiles: prevNorth.profiles.map((p) => ({ ...p, side: "south" })),
  };
  draft.rosters.north = {
    ...prevSouth,
    profiles: prevSouth.profiles.map((p) => ({ ...p, side: "north" })),
  };

  if (draft.matchConfig?.controllers) {
    const prevSouthCtrl = draft.matchConfig.controllers.south;
    draft.matchConfig.controllers = {
      south: draft.matchConfig.controllers.north,
      north: prevSouthCtrl,
    };
  }
  if (draft.matchConfig?.terrainBuilderSide) {
    draft.matchConfig.terrainBuilderSide = oppositeSide(
      draft.matchConfig.terrainBuilderSide
    );
  }
  if (draft.scenarioState?.dzRollOff) {
    const ro = draft.scenarioState.dzRollOff;
    const prevSouthRoll = ro.southRoll;
    ro.southRoll = ro.northRoll;
    ro.northRoll = prevSouthRoll;
    ro.chooserSide = oppositeSide(ro.chooserSide);
  }
  if (draft.scenarioState && ruleset && descriptor) {
    descriptor.onDeploymentZonesSwapped?.(draft, ruleset);
    draft.scenarioState.activeDeedIds = descriptor
      .resolveActiveGloriousDeeds(draft, ruleset)
      .map((d) => d.id);
  }
}

/* ============================================================================
 * Deployment Phase: Force Counts, Pre-Deploy Sacrifices, Waves & Placement
 * ========================================================================== */

export function countDeploymentForceModels(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side
): number {
  let count = 0;
  for (const p of state.rosters[side].profiles) {
    const cls = descriptor.classifyDeploymentUnit(state, ruleset, p);
    if (cls.countsTowardDeploymentForceCount) {
      count += 1;
    }
  }
  return count;
}

export function computeSnapshotStartingMoraleCount(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side
): number {
  let total = 0;
  for (const p of state.rosters[side].profiles) {
    if (
      !state.units[p.id] &&
      !isUnitQueuedAsReinforcement(state, p.id) &&
      !isUnitInOffBoardReserve(state, p.id)
    ) {
      continue;
    }
    const cls = descriptor.classifyDeploymentUnit(state, ruleset, p);
    total += Math.max(0, cls.moraleWeight);
  }
  return total;
}

export interface StartDeploymentOptions {
  swapSides?: boolean;
  tieWinnerSide?: Side;
  /** Pre-deployment Wretched sacrifices (Altar of Torment `Pain Engine`, Iron Maiden Flail `Crushed Inside`). */
  sacrificedUnitIds?: readonly string[];
}

export function beginDeploymentPhase(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  opts?: Pick<StartDeploymentOptions, "tieWinnerSide">
): void {
  const sc = draft.scenarioState;
  if (!sc) return;

  const southCount = countDeploymentForceModels(
    draft,
    ruleset,
    descriptor,
    "south"
  );
  const northCount = countDeploymentForceModels(
    draft,
    ruleset,
    descriptor,
    "north"
  );

  let firstSide: Side;
  if (southCount > northCount) {
    firstSide = "south";
  } else if (northCount > southCount) {
    firstSide = "north";
  } else if (opts?.tieWinnerSide) {
    firstSide = opts.tieWinnerSide;
  } else {
    const rng = createMulberry32((draft.matchConfig?.seed ?? 1) ^ 0xde9101);
    firstSide = rng() < 0.5 ? "south" : "north";
  }

  const capResult = descriptor.computeInitialDeploymentCaps?.(draft, ruleset) ?? null;
  if (capResult?.rollEntries && capResult.rollEntries.length > 0) {
    draft.rollLog = [...capResult.rollEntries, ...draft.rollLog].slice(0, 30);
  }

  sc.preDeployMarkers = null;
  sc.phase = "deployment";
  sc.reinforcementQueueBySide = { south: [], north: [] };
  sc.deployment = {
    wave: "standard",
    nextSide: firstSide,
    firstStandardSide: firstSide,
    lastStandardPlacerSide: null,
    infiltratorMode: descriptor.infiltratorMode,
    infiltratorBandInches: descriptor.infiltratorNormalBandInches,
    placedOrderUnitIds: [],
    ...(capResult
      ? {
          initialCapBySide: {
            south: capResult.south,
            north: capResult.north,
          },
          usedWeightBySide: { south: 0, north: 0 },
        }
      : {}),
  };

  autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, "south");
  autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, "north");
  advanceDeploymentPointerOrComplete(draft, ruleset, descriptor, null);
}

export function resolveDzChoiceAndStartDeployment(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  opts?: StartDeploymentOptions
): void {
  const sc = draft.scenarioState;
  if (!sc) return;

  for (const piece of draft.terrain) {
    piece.locked = true;
  }

  if (opts?.swapSides) {
    swapDeploymentZoneSides(draft, ruleset, descriptor);
  }

  if (opts?.sacrificedUnitIds && opts.sacrificedUnitIds.length > 0) {
    const sacSet = new Set(opts.sacrificedUnitIds);
    draft.rosters.south.profiles = draft.rosters.south.profiles.filter(
      (p) => !sacSet.has(p.id)
    );
    draft.rosters.north.profiles = draft.rosters.north.profiles.filter(
      (p) => !sacSet.has(p.id)
    );
    for (const sid of sacSet) {
      delete draft.units[sid];
    }
  }

  // Re-evaluate active deeds after optional side swap
  sc.activeDeedIds = descriptor
    .resolveActiveGloriousDeeds(draft, ruleset)
    .map((d) => d.id);

  if (sc.dzRollOff) {
    sc.dzRollOff.resolved = true;
  }

  if (descriptor.requiresPreDeployMarkers?.(draft)) {
    const init = descriptor.initPreDeployMarkers?.(draft, ruleset);
    if (init && init.totalToPlace > 0) {
      sc.phase = "pre_deploy_markers";
      sc.preDeployMarkers = {
        totalToPlace: init.totalToPlace,
        placedCount: 0,
        nextSide: init.firstSide,
        firstSide: init.firstSide,
        markerKindLabel: init.markerKindLabel,
      };
      draft.activeSide = init.firstSide;
      return;
    }
  }

  beginDeploymentPhase(draft, ruleset, descriptor, opts);
}

export function placePreDeployScenarioMarker(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side,
  point: Point2D
): { ok: true; markerId: string; label: string; completed: boolean } | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  const pdm = sc?.preDeployMarkers;
  if (!sc || sc.phase !== "pre_deploy_markers" || !pdm) {
    return { ok: false, reason: "Match is not in the Pre-Deploy Markers phase." };
  }
  if (pdm.nextSide !== side) {
    return {
      ok: false,
      reason: `It is ${draft.rosters[pdm.nextSide].name}'s turn to place a ${pdm.markerKindLabel}.`,
    };
  }
  const cleanPt = { x: roundCoord(point.x), y: roundCoord(point.y) };
  if (descriptor.validatePreDeployMarkerPlacement) {
    const valid = descriptor.validatePreDeployMarkerPlacement(
      draft,
      ruleset,
      side,
      cleanPt
    );
    if (!valid.ok) return valid;
    const commit = descriptor.commitPreDeployMarkerPlacement?.(
      draft,
      ruleset,
      side,
      cleanPt,
      valid.z
    );
    if (!commit || !commit.ok) {
      return {
        ok: false,
        reason: commit?.reason ?? "Failed to place scenario marker.",
      };
    }
    pdm.placedCount += 1;
    const completed = pdm.placedCount >= pdm.totalToPlace;
    if (completed) {
      beginDeploymentPhase(draft, ruleset, descriptor);
    } else {
      pdm.nextSide = oppositeSide(side);
      draft.activeSide = pdm.nextSide;
    }
    return { ok: true, markerId: commit.markerId, label: commit.label, completed };
  }
  return { ok: false, reason: "Scenario does not support pre-deploy marker placement." };
}

export function autoPlaceRemainingPreDeployMarkers(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor
): { ok: true; placedMarkerIds: string[] } | { ok: false; reason: string } {
  const placedMarkerIds: string[] = [];
  let safety = 0;
  while (
    draft.scenarioState?.phase === "pre_deploy_markers" &&
    draft.scenarioState.preDeployMarkers &&
    safety < 24
  ) {
    safety += 1;
    const side = draft.scenarioState.preDeployMarkers.nextSide;
    const pt = descriptor.findAutoPreDeployMarkerPlacement?.(
      draft,
      ruleset,
      side
    );
    if (!pt) {
      return {
        ok: false,
        reason: `Could not find a legal placement for ${draft.scenarioState.preDeployMarkers.markerKindLabel}.`,
      };
    }
    const res = placePreDeployScenarioMarker(
      draft,
      ruleset,
      descriptor,
      side,
      pt
    );
    if (!res.ok) return res;
    placedMarkerIds.push(res.markerId);
  }
  return { ok: true, placedMarkerIds };
}

function autoQueueOverflowUnitsForSide(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side
): string[] {
  const sc = draft.scenarioState;
  const dep = sc?.deployment;
  if (!sc || !dep?.initialCapBySide) return [];
  if (!sc.reinforcementQueueBySide) {
    sc.reinforcementQueueBySide = { south: [], north: [] };
  }
  const remCap = getRemainingInitialDeploymentCapacity(draft, side);
  if (remCap === null) return [];

  const unqueued = draft.rosters[side].profiles.filter(
    (p) => !draft.units[p.id] && !isUnitQueuedAsReinforcement(draft, p.id)
  );
  if (unqueued.length === 0) return [];

  const anyFits = unqueued.some(
    (p) => getInitialDeploymentModelWeight(draft, ruleset, descriptor, p) <= remCap
  );
  if (anyFits) return [];

  const newlyQueued: string[] = [];
  for (const p of unqueued) {
    sc.reinforcementQueueBySide[side].push(p.id);
    newlyQueued.push(p.id);
  }
  return newlyQueued;
}

export function canSideManuallyQueueReinforcement(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side,
  unitId: string
): { ok: true } | { ok: false; reason: string } {
  const sc = state.scenarioState;
  const dep = sc?.deployment;
  if (!sc || sc.phase !== "deployment" || !dep?.initialCapBySide) {
    return {
      ok: false,
      reason: "Initial deployment reinforcement queue is not active.",
    };
  }
  const profile = state.rosters[side].profiles.find((p) => p.id === unitId);
  if (!profile) {
    return { ok: false, reason: "Unit does not belong to that Force." };
  }
  if (state.units[unitId]) {
    return { ok: false, reason: "Unit is already deployed." };
  }
  if (isUnitQueuedAsReinforcement(state, unitId)) {
    return { ok: false, reason: "Unit is already queued as a Reinforcement." };
  }
  const remCap = getRemainingInitialDeploymentCapacity(state, side) ?? 0;
  const unqueuedWeight = state.rosters[side].profiles
    .filter((p) => !state.units[p.id] && !isUnitQueuedAsReinforcement(state, p.id))
    .reduce(
      (sum, p) =>
        sum + getInitialDeploymentModelWeight(state, ruleset, descriptor, p),
      0
    );
  if (unqueuedWeight <= remCap) {
    return {
      ok: false,
      reason:
        "All remaining models fit inside your initial deployment cap — cannot hold models back.",
    };
  }
  return { ok: true };
}

export function queueUnitToReinforcements(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side,
  unitId: string
): { ok: true } | { ok: false; reason: string } {
  const check = canSideManuallyQueueReinforcement(
    draft,
    ruleset,
    descriptor,
    side,
    unitId
  );
  if (!check.ok) return check;
  const sc = draft.scenarioState!;
  if (!sc.reinforcementQueueBySide) {
    sc.reinforcementQueueBySide = { south: [], north: [] };
  }
  sc.reinforcementQueueBySide[side].push(unitId);
  autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, side);
  advanceDeploymentPointerOrComplete(draft, ruleset, descriptor, null);
  return { ok: true };
}

export function setUnitOffBoardReserveDuringDeployment(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  input: {
    unitId: string;
    side: Side;
    inReserve: boolean;
    minTurn?: number;
    label?: string;
  }
): { ok: true } | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  if (sc && sc.phase !== "deployment") {
    return {
      ok: false,
      reason: "Off-board reserves can only be toggled before deployment completes.",
    };
  }
  const profile = draft.rosters[input.side].profiles.find(
    (p) => p.id === input.unitId
  );
  if (!profile) {
    return { ok: false, reason: "Unit not found in roster." };
  }
  if (draft.units[input.unitId]) {
    return {
      ok: false,
      reason: "Unit is already deployed on the battlefield.",
    };
  }
  if (input.inReserve) {
    if (!draft.offBoardReserves) {
      draft.offBoardReserves = {};
    }
    draft.offBoardReserves[input.unitId] = {
      side: input.side,
      minTurn: Math.max(1, Math.trunc(input.minTurn ?? 2)),
      label: input.label?.trim() || "Reserve",
    };
    if (sc?.deployment) {
      advanceDeploymentPointerOrComplete(draft, ruleset, descriptor, null);
    }
  } else if (draft.offBoardReserves) {
    delete draft.offBoardReserves[input.unitId];
    if (Object.keys(draft.offBoardReserves).length === 0) {
      delete draft.offBoardReserves;
    }
    if (sc?.deployment) {
      advanceDeploymentPointerOrComplete(draft, ruleset, descriptor, null);
    }
  }
  return { ok: true };
}

export function listUndeployedWaveUnitsForSide(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side,
  wave: "standard" | "infiltrator"
): UnitProfile[] {
  const remCap = getRemainingInitialDeploymentCapacity(state, side);
  const undeployed = state.rosters[side].profiles.filter((p) => {
    if (state.units[p.id]) return false;
    if (isUnitInOffBoardReserve(state, p.id)) return false;
    if (isUnitQueuedAsReinforcement(state, p.id)) return false;
    if (
      remCap !== null &&
      getInitialDeploymentModelWeight(state, ruleset, descriptor, p) > remCap
    ) {
      return false;
    }
    return true;
  });
  if (undeployed.length === 0) return [];

  if (wave === "standard") {
    // v1.1 Rulebook pp. 26 & 77: INFILTRATOR (and deploy-after) models ALWAYS deploy last,
    // after ALL non-Infiltrator models from BOTH sides have been set up (both normal & special modes).
    const hasNonCompanionNonInfil = undeployed.some((p) => {
      const cls = descriptor.classifyDeploymentUnit(state, ruleset, p);
      return !cls.isInfiltrator && !cls.isCompanionSubUnit;
    });

    const standardPool = undeployed.filter((p) => {
      const cls = descriptor.classifyDeploymentUnit(state, ruleset, p);
      if (cls.isInfiltrator) return false;
      if (cls.isCompanionSubUnit && hasNonCompanionNonInfil) return false;
      return true;
    });

    // Rulebook p. 54 Insomniac: must always be the FIRST model deployed by its side
    const sideAlreadyDeployedAny = state.rosters[side].profiles.some((p) =>
      Boolean(state.units[p.id])
    );
    if (!sideAlreadyDeployedAny) {
      const insomniacs = standardPool.filter(
        (p) => descriptor.classifyDeploymentUnit(state, ruleset, p).isInsomniac
      );
      if (insomniacs.length > 0) {
        return insomniacs;
      }
    }
    return standardPool;
  }

  // Stage 2: Infiltrator wave (plus any orphaned companion sub-units if no infiltrators remain)
  const infils = undeployed.filter(
    (p) => descriptor.classifyDeploymentUnit(state, ruleset, p).isInfiltrator
  );
  if (infils.length > 0) return infils;
  return undeployed.filter(
    (p) => descriptor.classifyDeploymentUnit(state, ruleset, p).isCompanionSubUnit
  );
}

function advanceDeploymentPointerOrComplete(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  justPlacedBySide: Side | null
): void {
  const sc = draft.scenarioState;
  const dep = sc?.deployment;
  if (!sc || !dep) return;

  if (dep.wave === "standard") {
    if (justPlacedBySide) {
      dep.lastStandardPlacerSide = justPlacedBySide;
    }

    autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, "south");
    autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, "north");

    // If neither side has any undeployed non-Infiltrators remaining that fit within initial cap,
    // transition immediately to the Infiltrator wave!
    const hasAnyNonInfilLeft = (["south", "north"] as const).some(
      (s) =>
        listUndeployedWaveUnitsForSide(
          draft,
          ruleset,
          descriptor,
          s,
          "standard"
        ).length > 0
    );

    if (hasAnyNonInfilLeft) {
      const candidateNext = justPlacedBySide
        ? oppositeSide(justPlacedBySide)
        : dep.nextSide;
      const otherSide = oppositeSide(candidateNext);

      const candUnits = listUndeployedWaveUnitsForSide(
        draft,
        ruleset,
        descriptor,
        candidateNext,
        "standard"
      );
      if (candUnits.length > 0) {
        dep.nextSide = candidateNext;
        draft.activeSide = candidateNext;
        return;
      }

      const otherUnits = listUndeployedWaveUnitsForSide(
        draft,
        ruleset,
        descriptor,
        otherSide,
        "standard"
      );
      if (otherUnits.length > 0) {
        dep.nextSide = otherSide;
        draft.activeSide = otherSide;
        return;
      }
    }

    // Standard wave finished (or 0 standard models on both sides!) -> transition to Infiltrator wave
    dep.wave = "infiltrator";
    const firstInfilSide = dep.lastStandardPlacerSide
      ? oppositeSide(dep.lastStandardPlacerSide)
      : dep.firstStandardSide;
    dep.nextSide = firstInfilSide;
    justPlacedBySide = null;
  }

  if (dep.wave === "infiltrator") {
    autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, "south");
    autoQueueOverflowUnitsForSide(draft, ruleset, descriptor, "north");

    const candidateNext = justPlacedBySide
      ? oppositeSide(justPlacedBySide)
      : dep.nextSide;
    const otherSide = oppositeSide(candidateNext);

    const candInfil = listUndeployedWaveUnitsForSide(
      draft,
      ruleset,
      descriptor,
      candidateNext,
      "infiltrator"
    );
    if (candInfil.length > 0) {
      dep.nextSide = candidateNext;
      draft.activeSide = candidateNext;
      return;
    }

    const otherInfil = listUndeployedWaveUnitsForSide(
      draft,
      ruleset,
      descriptor,
      otherSide,
      "infiltrator"
    );
    if (otherInfil.length > 0) {
      dep.nextSide = otherSide;
      draft.activeSide = otherSide;
      return;
    }

    // All models deployed -> snapshot startingMoraleCount & enter Post-Deploy Secret Intel or Turn 1 Initiative!
    dep.wave = "complete";
    sc.startingMoraleCount = {
      south: computeSnapshotStartingMoraleCount(
        draft,
        ruleset,
        descriptor,
        "south"
      ),
      north: computeSnapshotStartingMoraleCount(
        draft,
        ruleset,
        descriptor,
        "north"
      ),
    };
    if (descriptor.requiresPostDeploySecret) {
      sc.phase = "post_deploy_secret";
      sc.postDeploySecret = {
        completedSides: { south: false, north: false },
        selections: { south: null, north: null },
        revealedKeys: [],
      };
      draft.activeSide = "south";
    } else {
      beginTurnInitiativePhase(draft, ruleset, descriptor);
    }
  }
}

export function commitScenarioPostDeployChoice(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side,
  selection: Record<string, unknown>
): { ok: true; bothCompleted: boolean } | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  if (!sc || sc.phase !== "post_deploy_secret") {
    return {
      ok: false,
      reason: "Match is not in the Post-Deployment Secret Intel phase.",
    };
  }
  if (!sc.postDeploySecret) {
    sc.postDeploySecret = {
      completedSides: { south: false, north: false },
      selections: { south: null, north: null },
      revealedKeys: [],
    };
  }
  const pds = sc.postDeploySecret;
  if (pds.completedSides[side]) {
    return {
      ok: false,
      reason: `${draft.rosters[side].name} has already locked their Secret Intel.`,
    };
  }

  let normalized = structuredClone(selection);
  if (descriptor.validatePostDeploySelection) {
    const check = descriptor.validatePostDeploySelection(
      draft,
      ruleset,
      side,
      selection
    );
    if (!check.ok) return check;
    normalized = check.normalized;
  }

  pds.selections[side] = normalized;
  pds.completedSides[side] = true;
  descriptor.applyPostDeploySelection?.(draft, ruleset, side, normalized);

  const bothCompleted = pds.completedSides.south && pds.completedSides.north;
  if (bothCompleted) {
    beginTurnInitiativePhase(draft, ruleset, descriptor);
  } else {
    draft.activeSide = pds.completedSides.south ? "north" : "south";
  }
  return { ok: true, bothCompleted };
}

export function getEligibleBenchUnitsForCurrentStep(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor
): { side: Side; wave: "standard" | "infiltrator"; units: UnitProfile[] } | null {
  const dep = state.scenarioState?.deployment;
  if (
    !state.scenarioState ||
    state.scenarioState.phase !== "deployment" ||
    !dep ||
    dep.wave === "complete"
  ) {
    return null;
  }
  return {
    side: dep.nextSide,
    wave: dep.wave,
    units: listUndeployedWaveUnitsForSide(
      state,
      ruleset,
      descriptor,
      dep.nextSide,
      dep.wave
    ),
  };
}

export interface ClampDeploymentBoundsOptions {
  rot?: number;
  /** True when the unit is an Infiltrator using the normal +band" extension outside its own DZ. */
  allowInfiltratorBand?: boolean;
  infiltratorBandInches?: number;
  /** True when the unit is an Infiltrator in "special" infiltration mode (free board placement). */
  allowAnywhereOnBoard?: boolean;
  /** When true (Referee Override / Shift bypass), skips DZ clamping and returns candidate untouched. */
  refereeOverride?: boolean;
}

/**
 * Rules-agnostic solid Deployment Zone collision clamp:
 * Hard-clamps a candidate `(x, y)` world position so the unit's full circular/oval base rim
 * collides with and slides flush along its legal deployment rectangle (inward-rounded to `roundCoord`
 * precision so `rimGap >= 0.00"` and the rim never crosses into No Man's Land).
 */
export function clampPointToDeploymentBounds(
  state: MatchState,
  profile: UnitProfile,
  candidate: Point2D,
  opts?: ClampDeploymentBoundsOptions
): Point2D {
  if (opts?.refereeOverride) {
    return { x: candidate.x, y: candidate.y };
  }

  const rot = normalizeDegrees(
    opts?.rot ?? (profile.side === "south" ? 0 : 180)
  );
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });

  let minX = 0;
  let maxX = state.board.width;
  let minY = 0;
  let maxY = state.board.height;

  const ownDz = state.deploymentZones.find((d) => d.side === profile.side);
  if (!opts?.allowAnywhereOnBoard && ownDz && ownDz.points.length >= 3) {
    const dzMinX = Math.min(...ownDz.points.map((p) => p.x));
    const dzMaxX = Math.max(...ownDz.points.map((p) => p.x));
    const dzMinY = Math.min(...ownDz.points.map((p) => p.y));
    const dzMaxY = Math.max(...ownDz.points.map((p) => p.y));

    const band =
      opts?.allowInfiltratorBand
        ? Math.max(
            0,
            opts.infiltratorBandInches ??
              state.scenarioState?.deployment?.infiltratorBandInches ??
              6
          )
        : 0;

    minX = Math.max(0, dzMinX);
    maxX = Math.min(state.board.width, dzMaxX);
    if (profile.side === "south") {
      minY = Math.max(0, dzMinY);
      maxY = Math.min(state.board.height, dzMaxY + band);
    } else {
      minY = Math.max(0, dzMinY - band);
      maxY = Math.min(state.board.height, dzMaxY);
    }
  }

  // Round bounds strictly inward to 0.001" (`roundCoord` grid) so the clamped base rim is guaranteed wholly inside
  const legalMinX = Math.ceil((minX + supX) * 1000) / 1000;
  const legalMaxX = Math.floor((maxX - supX) * 1000) / 1000;
  const legalMinY = Math.ceil((minY + supY) * 1000) / 1000;
  const legalMaxY = Math.floor((maxY - supY) * 1000) / 1000;

  const cx =
    legalMinX <= legalMaxX
      ? Math.max(legalMinX, Math.min(legalMaxX, candidate.x))
      : roundCoord((minX + maxX) * 0.5);
  const cy =
    legalMinY <= legalMaxY
      ? Math.max(legalMinY, Math.min(legalMaxY, candidate.y))
      : roundCoord((minY + maxY) * 0.5);

  return { x: roundCoord(cx), y: roundCoord(cy) };
}

export interface ValidateDeploymentPlacementInput {
  unitId: string;
  x: number;
  y: number;
  z?: number;
  rot?: number;
  useNormalFallback?: boolean;
  /** When true, skips turn-order check (e.g. re-dragging an already-placed unit during deployment). */
  ignoreTurnOrder?: boolean;
}

export function validateDeploymentPlacement(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  input: ValidateDeploymentPlacementInput
):
  | {
      ok: true;
      z: number;
      rot: number;
      deployTier?: InfiltratorCandidateEvaluation["tier"];
      deployedViaSpecialInfiltrator?: boolean;
      statusPillText?: string;
    }
  | {
      ok: false;
      reason: string;
      statusPillText?: string;
    } {
  const sc = state.scenarioState;
  const dep = sc?.deployment;
  if (!sc || sc.phase !== "deployment" || !dep) {
    return { ok: false, reason: "Match is not in the Deployment phase." };
  }

  const profile =
    state.rosters.south.profiles.find((p) => p.id === input.unitId) ??
    state.rosters.north.profiles.find((p) => p.id === input.unitId);
  if (!profile) {
    return { ok: false, reason: "Unit is not in either Force roster." };
  }

  const cls = descriptor.classifyDeploymentUnit(state, ruleset, profile);
  if (!input.ignoreTurnOrder) {
    if (profile.side !== dep.nextSide) {
      return {
        ok: false,
        reason: `It is ${state.rosters[dep.nextSide].name}'s turn to deploy.`,
      };
    }
    if (dep.wave === "complete") {
      return { ok: false, reason: "Deployment is already complete." };
    }
    const eligible = listUndeployedWaveUnitsForSide(
      state,
      ruleset,
      descriptor,
      dep.nextSide,
      dep.wave
    );
    if (!eligible.some((u) => u.id === profile.id)) {
      if (dep.wave === "standard" && cls.isInfiltrator) {
        return {
          ok: false,
          reason:
            "INFILTRATORS deploy after all non-Infiltrator models are set up.",
        };
      }
      return {
        ok: false,
        reason:
          "Insomniac model must be deployed as the very first model in your Force.",
      };
    }
  }

  const rot = normalizeDegrees(
    input.rot ?? (profile.side === "south" ? 0 : 180)
  );
  const center = { x: roundCoord(input.x), y: roundCoord(input.y) };
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const z =
    typeof input.z === "number" && Number.isFinite(input.z)
      ? roundCoord(input.z)
      : roundCoord(getTerrainFloorAtPoint(center, state.terrain, impassableTag));

  const { rx, ry } = getBaseRadiiInches(profile.base);
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  if (
    center.x < supX - 1e-3 ||
    center.x > state.board.width - supX + 1e-3 ||
    center.y < supY - 1e-3 ||
    center.y > state.board.height - supY + 1e-3
  ) {
    return { ok: false, reason: "Base extends outside the battlefield edge." };
  }

  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];
  const candidateFootprint = { center, rot, base: profile.base };

  // Solid / impassable / non-standable barrier terrain collision check (smoke is 100% passable Open ground per p. 31)
  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    if (
      piece.undersideZ !== undefined &&
      z + profile.silhouetteHeight <= piece.undersideZ + 1e-4
    ) {
      continue;
    }

    const isImpassable =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(
        piece,
        z,
        profile.silhouetteHeight,
        impassableTag
      );
    const isBarrier =
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, z, profile.silhouetteHeight);
    const isSheerElevatedWall =
      piece.floorZ > z + freeStep + 1e-4 &&
      !piece.tags.some((t) => slopeTags.includes(t)) &&
      !piece.tags.includes("ladder");

    if (!isImpassable && !isBarrier && !isSheerElevatedWall) continue;

    if (pointInPolygon(center, piece.points)) {
      return {
        ok: false,
        reason: `Cannot deploy inside impassable/solid terrain (${piece.label}).`,
      };
    }
    if (areBaseAndPolygonOverlapping2D(candidateFootprint, piece.points, 1e-3)) {
      return {
        ok: false,
        reason: `Base clips impassable/solid terrain (${piece.label}).`,
      };
    }
  }

  // Unified sunken-trench rim-straddle guard (matches matchFuzzer & reinforcement/infiltrator validators)
  const trenchTag = ruleset.movement.trenchTag || "trench";
  if (
    !isFootprintCleanAgainstSunkenTrenches(
      candidateFootprint,
      z,
      state.terrain,
      trenchTag
    )
  ) {
    return {
      ok: false,
      reason: "Base straddles a sunken trench rim.",
    };
  }

  // Non-overlap with already-deployed units + Paranoid >8" friendly check
  for (const sideKey of ["south", "north"] as const) {
    for (const other of state.rosters[sideKey].profiles) {
      if (other.id === profile.id) continue;
      const ou = state.units[other.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      if (
        Math.abs(z - ou.z) < 2.0 &&
        areBasesOverlapping2D(
          { center, rot, base: profile.base },
          { center: { x: ou.x, y: ou.y }, rot: ou.rot, base: other.base }
        )
      ) {
        return {
          ok: false,
          reason: `Overlaps deployed model [${other.code}].`,
        };
      }

      if (other.side === profile.side) {
        const otherCls = descriptor.classifyDeploymentUnit(
          state,
          ruleset,
          other
        );
        if (cls.isParanoid || otherCls.isParanoid) {
          const gap2D = measureBaseEdgeGap2D(
            { center, rot, base: profile.base },
            { center: { x: ou.x, y: ou.y }, rot: ou.rot, base: other.base }
          ).gap2D;
          const gap3D = measureBaseEdgeGap3D(gap2D, z, ou.z);
          if (gap3D <= 8.0 + 1e-4) {
            return {
              ok: false,
              reason: `Paranoid: Cannot deploy within 8.0" of friendly model [${other.code}] (${gap3D.toFixed(1)}").`,
            };
          }
        }
      }
    }
  }

  const ownDz = state.deploymentZones.find((d) => d.side === profile.side);
  const enemyDz = state.deploymentZones.find(
    (d) => d.side === oppositeSide(profile.side)
  );
  if (!ownDz) {
    return { ok: true, z, rot };
  }

  const footprint = { center, rot, base: profile.base };
  const isInfilPlacement = cls.isInfiltrator;

  if (!isInfilPlacement) {
    if (!isBaseWhollyWithinZone(footprint, ownDz, state.board)) {
      return {
        ok: false,
        reason: `Model must be set up wholly within ${ownDz.label}.`,
      };
    }
    return {
      ok: true,
      z,
      rot,
      deployTier: "own_dz",
      deployedViaSpecialInfiltrator: false,
      statusPillText: "✓ Own DZ",
    };
  }

  // Delegate Stage-2 Infiltrator evaluation to the shared ruleset evaluator when provided
  if (descriptor.evaluateInfiltratorCandidate) {
    const ev = descriptor.evaluateInfiltratorCandidate(
      state,
      ruleset,
      profile,
      {
        x: center.x,
        y: center.y,
        z,
        rot,
        useNormalFallback:
          dep.infiltratorMode === "normal" ||
          input.useNormalFallback ||
          dep.wave === "standard",
      }
    );
    if (!ev.ok) {
      return {
        ok: false,
        reason: ev.reason ?? "Illegal Infiltrator placement.",
        ...(ev.statusPillText ? { statusPillText: ev.statusPillText } : {}),
      };
    }
    return {
      ok: true,
      z: ev.z,
      rot: ev.rot,
      deployTier: ev.tier,
      deployedViaSpecialInfiltrator: ev.deployedViaSpecialInfiltrator,
      ...(ev.statusPillText ? { statusPillText: ev.statusPillText } : {}),
    };
  }

  // Infiltrator placement: "normal" (DZ + 6.0") vs "special" (with DZ + 6.0" fallback per p. 26 & 77)
  const inNormalBand = isBaseWhollyWithinExpandedZoneBand(
    footprint,
    ownDz,
    dep.infiltratorBandInches,
    state.board,
    enemyDz
  );
  if (
    dep.infiltratorMode === "normal" ||
    input.useNormalFallback ||
    dep.wave === "standard"
  ) {
    if (!inNormalBand) {
      return {
        ok: false,
        reason: `Infiltrator must deploy wholly within own DZ or up to ${dep.infiltratorBandInches.toFixed(1)}" outside own DZ.`,
      };
    }
    return { ok: true, z, rot };
  }

  // Special infiltration mode: if wholly in own DZ (normal fallback), always legal!
  if (isBaseWhollyWithinZone(footprint, ownDz, state.board)) {
    return { ok: true, z, rot };
  }

  const special = descriptor.getSpecialInfiltratorConstraints?.(
    state,
    ruleset,
    profile
  ) ?? {
    ignoreEnemyLoS: false,
    enemyRepelZones: [],
  };

  const candState = {
    x: center.x,
    y: center.y,
    z,
    rot,
    markers: {},
    flags: [],
  };

  const oppSide = oppositeSide(profile.side);
  for (const enemyProf of state.rosters[oppSide].profiles) {
    const eu = state.units[enemyProf.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;

    const repel = special.enemyRepelZones.find(
      (r) => r.unitId === enemyProf.id
    );
    const minReqGap = repel?.minGapInches ?? 8.0;
    const gap2D = measureBaseEdgeGap2D(footprint, {
      center: { x: eu.x, y: eu.y },
      rot: eu.rot,
      base: enemyProf.base,
    }).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, z, eu.z);

    if (gap3D < minReqGap - 1e-4) {
      if (inNormalBand) {
        // Fallback to normal DZ+6" deployment per Rulebook pp. 26 & 77
        return { ok: true, z, rot };
      }
      return {
        ok: false,
        reason: `Special Infiltrator must be at least ${minReqGap.toFixed(1)}" from enemy [${enemyProf.code}] (${gap3D.toFixed(1)}").`,
      };
    }

    const mustHideLoS = !special.ignoreEnemyLoS && (repel?.checkLoS ?? true);
    if (mustHideLoS) {
      const los = computeLoS25D({
        observerProfile: enemyProf,
        observerState: eu,
        targetProfile: profile,
        targetState: candState,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        unitOccluders: collectMatchStateUnitLoSOccluders(
          state,
          ruleset.statusFlags,
          [enemyProf.id, profile.id]
        ),
      });
      if (los.status !== "BLOCKED") {
        if (inNormalBand) {
          return { ok: true, z, rot };
        }
        return {
          ok: false,
          reason: `Special Infiltrator cannot deploy in Line of Sight of enemy [${enemyProf.code}] (or fall back within ${dep.infiltratorBandInches}" of own DZ).`,
        };
      }
    }
  }

  if (
    descriptor.noInfiltrateObjectiveRadiusInches &&
    descriptor.noInfiltrateObjectiveRadiusInches > 0
  ) {
    const minObjGap = descriptor.noInfiltrateObjectiveRadiusInches;
    for (const marker of state.scenarioMarkers) {
      if (marker.kind !== "objective") continue;
      const dist =
        Math.hypot(center.x - marker.x, center.y - marker.y) -
        Math.max(rx, ry);
      if (dist < minObjGap - 1e-4) {
        if (inNormalBand) return { ok: true, z, rot };
        return {
          ok: false,
          reason: `Infiltrator cannot deploy within ${minObjGap}" of ${marker.label}.`,
        };
      }
    }
  }

  return { ok: true, z, rot };
}

function buildRegularOctagonTerrainPoints(
  center: Point2D,
  diameterMm: number
): Point2D[] {
  const r = mmToInches(diameterMm) * 0.5;
  const pts: Point2D[] = [];
  for (let i = 0; i < 8; i++) {
    const theta = (i / 8) * Math.PI * 2;
    pts.push({
      x: roundCoord(center.x + r * Math.cos(theta)),
      y: roundCoord(center.y + r * Math.sin(theta)),
    });
  }
  return pts;
}

export function doesFootprintTouchDangerousTerrain(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  terrain: readonly TerrainPiece[],
  dangerousTag = "dangerous"
): boolean {
  for (const piece of terrain) {
    if (piece.points.length < 3) continue;
    if (
      !piece.tags.includes(dangerousTag) &&
      !piece.tags.includes("mined")
    ) {
      continue;
    }
    if (
      pointInPolygon(footprint.center, piece.points) ||
      areBaseAndPolygonOverlapping2D(footprint, piece.points, 1e-3)
    ) {
      return true;
    }
  }
  return false;
}

interface UnifiedSunkenTrenchGroup {
  compoundId: string;
  floorZ: number;
  pieces: TerrainPiece[];
}

const SUNKEN_TRENCH_GROUP_CACHE = new WeakMap<
  readonly TerrainPiece[],
  {
    trenchTag: string;
    length: number;
    result: { sunkenPieces: TerrainPiece[]; groups: UnifiedSunkenTrenchGroup[] };
  }
>();

function buildUnifiedSunkenTrenchGroups(
  terrain: readonly TerrainPiece[],
  trenchTag = "trench"
): {
  sunkenPieces: TerrainPiece[];
  groups: UnifiedSunkenTrenchGroup[];
} {
  const cached = SUNKEN_TRENCH_GROUP_CACHE.get(terrain);
  if (cached && cached.trenchTag === trenchTag && cached.length === terrain.length) {
    return cached.result;
  }
  const sunkenPieces = terrain.filter(
    (p) =>
      p.points.length >= 3 &&
      !isNonStandableBarrierPiece(p) &&
      (p.floorZ < -0.05 || (p.tags.includes(trenchTag) && p.floorZ < -1e-3))
  );
  if (sunkenPieces.length === 0) {
    return { sunkenPieces: [], groups: [] };
  }

  const bboxes = sunkenPieces.map((p) => {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of p.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    return { minX, minY, maxX, maxY };
  });

  const n = sunkenPieces.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i++) {
    const pi = sunkenPieces[i];
    const bi = bboxes[i];
    const netTagsI = pi.tags.filter((t) => t.startsWith("trench_net_"));
    for (let j = i + 1; j < n; j++) {
      const pj = sunkenPieces[j];
      if (Math.abs(pi.floorZ - pj.floorZ) > 0.15) continue;

      const sameCompound = Boolean(
        pi.compoundId && pi.compoundId === pj.compoundId
      );
      const sameNetTag =
        netTagsI.length > 0 && netTagsI.some((t) => pj.tags.includes(t));
      if (sameCompound || sameNetTag) {
        unite(i, j);
        continue;
      }

      const bj = bboxes[j];
      if (
        bi.maxX + 0.06 < bj.minX ||
        bj.maxX + 0.06 < bi.minX ||
        bi.maxY + 0.06 < bj.minY ||
        bj.maxY + 0.06 < bi.minY
      ) {
        continue;
      }
      const touchesSeam =
        pi.points.some(
          (pt) =>
            pointInPolygon(pt, pj.points) ||
            distanceToPolygonEdges(pt, pj.points) <= 0.05
        ) ||
        pj.points.some(
          (pt) =>
            pointInPolygon(pt, pi.points) ||
            distanceToPolygonEdges(pt, pi.points) <= 0.05
        );
      if (touchesSeam) {
        unite(i, j);
      }
    }
  }

  const byRoot = new Map<number, TerrainPiece[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const arr = byRoot.get(r) ?? [];
    arr.push(sunkenPieces[i]);
    byRoot.set(r, arr);
  }

  const groups: UnifiedSunkenTrenchGroup[] = [];
  let gIdx = 0;
  for (const comp of byRoot.values()) {
    const compoundId = `__unified_trench_floor_${++gIdx}__`;
    const floorZ = comp[0].floorZ;
    groups.push({
      compoundId,
      floorZ,
      pieces: comp.map((p) => ({ ...p, compoundId })),
    });
  }
  const result = { sunkenPieces, groups };
  SUNKEN_TRENCH_GROUP_CACHE.set(terrain, {
    trenchTag,
    length: terrain.length,
    result,
  });
  return result;
}

export function isFootprintCleanAgainstSunkenTrenches(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  z: number,
  terrain: readonly TerrainPiece[],
  trenchTag = "trench"
): boolean {
  const { sunkenPieces, groups } = buildUnifiedSunkenTrenchGroups(
    terrain,
    trenchTag
  );
  return isDeploymentFootprintCleanAgainstSunkenTrenches(
    footprint,
    z,
    sunkenPieces,
    groups
  );
}

function isDeploymentFootprintCleanAgainstSunkenTrenches(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  z: number,
  sunkenPieces: readonly TerrainPiece[],
  unifiedGroups: readonly UnifiedSunkenTrenchGroup[]
): boolean {
  if (sunkenPieces.length === 0) return true;

  if (z < -0.05) {
    const group = unifiedGroups.find(
      (g) =>
        Math.abs(g.floorZ - z) <= 0.15 &&
        g.pieces.some((p) => pointInPolygon(footprint.center, p.points))
    );
    if (!group) return false;
    if (
      !isBaseOnOrInUnifiedTerrain(
        footprint,
        z,
        group.compoundId,
        group.pieces,
        0.95
      )
    ) {
      return false;
    }
    const groupPieceIds = new Set(group.pieces.map((p) => p.id));
    for (const tp of sunkenPieces) {
      if (groupPieceIds.has(tp.id)) continue;
      if (
        pointInPolygon(footprint.center, tp.points) ||
        areBaseAndPolygonOverlapping2D(footprint, tp.points, -0.005)
      ) {
        return false;
      }
    }
    return true;
  }

  // Ground (z = 0) or non-sunken elevation: full base footprint must have zero overlap with any sunken trench polygon
  for (const tp of sunkenPieces) {
    if (
      pointInPolygon(footprint.center, tp.points) ||
      areBaseAndPolygonOverlapping2D(footprint, tp.points, -0.005)
    ) {
      return false;
    }
  }
  return true;
}

export interface ResolveSafeLedgeOrDisplacementLandingInput {
  preferredPos: Point2D;
  preferredZ?: number;
  rot: number;
  base: BaseShape;
  effHeight: number;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  upperZ?: number;
  requireBelowUpperZ?: boolean;
  outwardDir?: Point2D;
  fallbackPos?: { x: number; y: number; z: number };
  maxSearchRadiusInches?: number;
}

/**
 * Shared rules-agnostic landing & displacement solver enforcing the unified
 * sunken-trench rim-straddle invariant (`isFootprintCleanAgainstSunkenTrenches`),
 * board bounds, unit base non-overlap, solid terrain/wall clearance, and full
 * standable surface support for any base size (`25mm`–`60mm` / oval).
 */
export function resolveSafeLedgeOrDisplacementLanding(
  input: ResolveSafeLedgeOrDisplacementLandingInput
): { x: number; y: number; z: number } {
  const {
    preferredPos,
    rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers = [],
    board,
    upperZ,
    requireBelowUpperZ = false,
    outwardDir,
    fallbackPos,
  } = input;

  const impassableTag = movementRules.impassableTag || "impassable";
  const trenchTag = movementRules.trenchTag || "trench";
  const freeStep = movementRules.freeStepUpMaxInches ?? 1.0;
  const slopeTags = movementRules.slopeTags ?? ["slope", "ramp"];
  const maxOverhang = Math.max(
    0,
    Math.min(1, movementRules.maxLedgeOverhangRatio ?? 0.4)
  );
  const minSupportRatio = 1 - maxOverhang;
  const { rx, ry } = getBaseRadiiInches(base);
  const maxR = Math.max(rx, ry);
  const supX = baseSupportRadiusInWorldDir(rot, base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, base, { x: 0, y: 1 });
  const maxSearchRadius = Math.max(2.5, input.maxSearchRadiusInches ?? 5.0);

  const clampPt = (pt: Point2D): Point2D =>
    board
      ? {
          x: roundCoord(
            Math.max(supX + 0.02, Math.min(board.width - supX - 0.02, pt.x))
          ),
          y: roundCoord(
            Math.max(supY + 0.02, Math.min(board.height - supY - 0.02, pt.y))
          ),
        }
      : { x: roundCoord(pt.x), y: roundCoord(pt.y) };

  const inBounds = (pt: Point2D): boolean =>
    !board ||
    (pt.x >= supX - 1e-3 &&
      pt.x <= board.width - supX + 1e-3 &&
      pt.y >= supY - 1e-3 &&
      pt.y <= board.height - supY + 1e-3);

  const lowerTerrain =
    upperZ !== undefined
      ? terrain.filter(
          (p) => p.tags.includes(impassableTag) || p.floorZ < upperZ - 0.05
        )
      : terrain;

  const { sunkenPieces, groups: unifiedSunkenGroups } =
    buildUnifiedSunkenTrenchGroups(terrain, trenchTag);

  const isCleanPose = (
    pt: Point2D,
    z: number,
    relaxedElevatedSupport = false
  ): boolean => {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(z)) {
      return false;
    }
    if (!inBounds(pt)) return false;

    const fp = { center: pt, rot, base };

    if (
      !isDeploymentFootprintCleanAgainstSunkenTrenches(
        fp,
        z,
        sunkenPieces,
        unifiedSunkenGroups
      )
    ) {
      return false;
    }

    for (const b of blockers) {
      if (Math.abs(b.z - z) >= 2.0) continue;
      if (
        areBasesOverlapping2D(fp, {
          center: b.center,
          rot: b.rot,
          base: b.base,
        })
      ) {
        return false;
      }
    }

    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (piece.tags.includes("smoke")) continue;
      if (
        piece.undersideZ !== undefined &&
        z + effHeight <= piece.undersideZ + 1e-4
      ) {
        continue;
      }
      const isImp =
        piece.tags.includes(impassableTag) &&
        doesImpassableOrBarrierBlockAtZ(piece, z, effHeight, impassableTag);
      const isBar =
        isNonStandableBarrierPiece(piece) &&
        doesPieceSolidMassOverlapUnitZ(piece, z, effHeight);
      const isSheer =
        !isSlopedRampPiece(piece, slopeTags) &&
        piece.floorZ > z + freeStep + 1e-4;
      if (!isImp && !isBar && !isSheer) continue;
      if (
        pointInPolygon(pt, piece.points) ||
        areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
      ) {
        return false;
      }
    }

    if (z > 0.05 && !relaxedElevatedSupport) {
      const sup = computeBaseSupportAtElevation(
        pt,
        rot,
        base,
        z,
        terrain,
        movementRules
      );
      if (sup.supportedRatio < minSupportRatio - 1e-3) {
        return false;
      }
    }

    return true;
  };

  const floorAt = (pt: Point2D, preferLower: boolean): number => {
    const src = preferLower && upperZ !== undefined ? lowerTerrain : terrain;
    return roundCoord(getTerrainFloorAtPoint(pt, src, impassableTag));
  };

  const basePt = clampPt(preferredPos);
  const initialZ =
    input.preferredZ !== undefined && Number.isFinite(input.preferredZ)
      ? roundCoord(input.preferredZ)
      : floorAt(basePt, requireBelowUpperZ);

  const strictBelowActive = Boolean(
    requireBelowUpperZ && upperZ !== undefined
  );

  // Fast path: preferred pose is already 100% clean and on a consistent floor
  if (
    (!strictBelowActive || initialZ < upperZ! - 1e-4) &&
    isCleanPose(basePt, initialZ)
  ) {
    const actualFloor = floorAt(basePt, strictBelowActive);
    if (
      initialZ < -0.05 ||
      Math.abs(actualFloor - initialZ) <= 0.25 ||
      getStackedWalkableFloorsAtPoint(basePt, effHeight, terrain, movementRules).some(
        (fz) => Math.abs(fz - initialZ) <= 0.25
      )
    ) {
      return { x: basePt.x, y: basePt.y, z: initialZ };
    }
  }

  const outLen = outwardDir ? Math.hypot(outwardDir.x, outwardDir.y) : 0;
  const baseAng =
    outwardDir && outLen > 1e-5
      ? Math.atan2(outwardDir.y / outLen, outwardDir.x / outLen)
      : 0;
  const unitOut =
    outwardDir && outLen > 1e-5
      ? { x: outwardDir.x / outLen, y: outwardDir.y / outLen }
      : { x: 1, y: 0 };

  const searchPass = (
    maxAllowedZ: number | null,
    searchRadius: number,
    relaxedElevatedSupport = false
  ): { x: number; y: number; z: number } | null => {
    let best = null as { x: number; y: number; z: number; score: number } | null;
    const preferLower =
      maxAllowedZ !== null && upperZ !== undefined && maxAllowedZ < upperZ;

    const tryCandidate = (rawPt: Point2D, forcedZ?: number): void => {
      const cand = clampPt(rawPt);
      const cz =
        forcedZ !== undefined ? roundCoord(forcedZ) : floorAt(cand, preferLower);
      if (maxAllowedZ !== null && cz > maxAllowedZ) return;
      if (!isCleanPose(cand, cz, relaxedElevatedSupport)) return;

      const d = distance2D(basePt, cand);
      const zMatchBonus =
        initialZ < -0.05 && cz < -0.05 && Math.abs(cz - initialZ) <= 0.15
          ? -0.35
          : 0;
      const score = d + zMatchBonus;
      if (!best || score < best.score - 1e-4) {
        best = { x: cand.x, y: cand.y, z: cz, score };
      }
    };

    tryCandidate(basePt);

    // Smart sunken-trench interior centroids & clean parapet-rim offsets
    if (sunkenPieces.length > 0) {
      const nearbySunken = sunkenPieces.filter(
        (p) =>
          pointInPolygon(basePt, p.points) ||
          distanceToPolygonEdges(basePt, p.points) <= maxR + 2.5
      );
      for (const sp of nearbySunken) {
        if (maxAllowedZ === null || sp.floorZ <= maxAllowedZ) {
          const cent = polygonCentroid(sp.points);
          if (distance2D(basePt, cent) <= searchRadius + 1.0) {
            tryCandidate(cent, sp.floorZ);
          }
        }
        const pts = sp.points;
        const isCCW = signedPolygonArea2(pts) >= 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const vx = b.x - a.x;
          const vy = b.y - a.y;
          const lenSq = vx * vx + vy * vy;
          if (lenSq <= 1e-10) continue;
          const nOut = getPolygonEdgeOutwardNormal(a, b, isCCW);
          const nIn = { x: -nOut.x, y: -nOut.y };
          const t = Math.max(
            0,
            Math.min(
              1,
              ((basePt.x - a.x) * vx + (basePt.y - a.y) * vy) / lenSq
            )
          );
          const proj = { x: a.x + t * vx, y: a.y + t * vy };
          if (distance2D(basePt, proj) > searchRadius + maxR) continue;
          const rIn = baseSupportRadiusInWorldDir(rot, base, nIn);
          const rOut = baseSupportRadiusInWorldDir(rot, base, nOut);
          for (const extra of [0.02, 0.15, 0.35]) {
            if (maxAllowedZ === null || sp.floorZ <= maxAllowedZ) {
              tryCandidate(
                {
                  x: proj.x + nIn.x * (rIn + FLUSH_CONTACT_MARGIN_IN + extra),
                  y: proj.y + nIn.y * (rIn + FLUSH_CONTACT_MARGIN_IN + extra),
                },
                sp.floorZ
              );
            }
            tryCandidate({
              x: proj.x + nOut.x * (rOut + FLUSH_CONTACT_MARGIN_IN + extra),
              y: proj.y + nOut.y * (rOut + FLUSH_CONTACT_MARGIN_IN + extra),
            });
          }
        }
      }
    }

    // Directional forward/lateral nudges along outwardDir
    for (const step of [0.15, 0.3, 0.5, 0.75, 1.0, 1.35, 1.75]) {
      if (step > searchRadius) break;
      for (const deg of [0, 20, -20, 45, -45, 90, -90, 180]) {
        const ang = baseAng + (deg * Math.PI) / 180;
        const cand = {
          x: basePt.x + Math.cos(ang) * step,
          y: basePt.y + Math.sin(ang) * step,
        };
        tryCandidate(cand);
        if (initialZ < -0.05) {
          tryCandidate(cand, initialZ);
        }
      }
    }

    // Concentric radial rings around basePt
    const radii: number[] = [];
    for (let r = 0.25; r <= searchRadius + 1e-4; r += r < 1.5 ? 0.25 : 0.45) {
      radii.push(Number(r.toFixed(3)));
    }
    const angleCount = 24;
    for (const rad of radii) {
      if (best && best.score + 0.35 < rad) break;
      for (let k = 0; k < angleCount; k++) {
        const stepIdx = k === 0 ? 0 : k % 2 === 1 ? (k + 1) / 2 : -k / 2;
        const ang = baseAng + (stepIdx / angleCount) * Math.PI * 2;
        const cand = {
          x: basePt.x + Math.cos(ang) * rad,
          y: basePt.y + Math.sin(ang) * rad,
        };
        tryCandidate(cand);
      }
    }

    return best ? { x: best.x, y: best.y, z: best.z } : null;
  };

  if (strictBelowActive) {
    const hitBelow = searchPass(upperZ! - 1e-4, maxSearchRadius, false);
    if (hitBelow) return hitBelow;
    const hitBelowRelaxed = searchPass(upperZ! - 1e-4, maxSearchRadius, true);
    if (hitBelowRelaxed) return hitBelowRelaxed;
  }

  const capZ = upperZ !== undefined ? upperZ + 0.05 : null;
  const hitAtOrBelow = searchPass(capZ, maxSearchRadius, false);
  if (hitAtOrBelow) return hitAtOrBelow;

  const hitWide = searchPass(null, Math.max(maxSearchRadius, 9.0), true);
  if (hitWide) return hitWide;

  if (fallbackPos) {
    const fbPt = clampPt({ x: fallbackPos.x, y: fallbackPos.y });
    const fbZ = roundCoord(fallbackPos.z);
    if (isCleanPose(fbPt, fbZ, true)) {
      return { x: fbPt.x, y: fbPt.y, z: fbZ };
    }
  }

  const emergencyPt = clampPt({
    x: basePt.x + unitOut.x * 0.01,
    y: basePt.y + unitOut.y * 0.01,
  });
  return { x: emergencyPt.x, y: emergencyPt.y, z: initialZ };
}

/**
 * Sanitizes a `LedgeDropProximity` landing pose through the unified
 * sunken-trench rim-straddle & standable-surface solver, recalculating
 * `dropInches` & `bonusInjuryDice` against the actual legal landing `z`.
 * Returns `null` if no legal drop `> freeStepUpMaxInches` exists.
 */
export function sanitizeLedgeDropOffLanding(input: {
  ledge: LedgeDropProximity | null;
  unitPos: { x: number; y: number; z: number; rot: number };
  base: BaseShape;
  effHeight: number;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
}): LedgeDropProximity | null {
  const { ledge, unitPos, base, effHeight, terrain, movementRules, blockers, board } = input;
  if (!ledge) return null;
  const safe = resolveSafeLedgeOrDisplacementLanding({
    preferredPos: ledge.fallLandingPos,
    preferredZ: ledge.fallLandingZ,
    rot: unitPos.rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers,
    board,
    upperZ: unitPos.z,
    requireBelowUpperZ: true,
    outwardDir: ledge.outwardNormal,
    fallbackPos: { x: unitPos.x, y: unitPos.y, z: unitPos.z },
  });
  const dropInches = roundCoord(Math.max(0, unitPos.z - safe.z));
  const freeStep = movementRules.freeStepUpMaxInches ?? 1.0;
  if (dropInches <= freeStep + 1e-4) {
    return null;
  }
  const bonusDiv = Math.max(0.1, movementRules.fallBonusDicePerInches);
  const bonusInjuryDice =
    dropInches >= movementRules.fallMinDropInches - 1e-6
      ? Math.floor((dropInches + 1e-6) / bonusDiv)
      : 0;
  return {
    ...ledge,
    fallLandingPos: { x: roundCoord(safe.x), y: roundCoord(safe.y) },
    fallLandingZ: roundCoord(safe.z),
    dropInches,
    bonusInjuryDice,
  };
}

export type StraightLineHaltCause =
  | "terrain"
  | "unit"
  | "board_edge"
  | "engagement"
  | null;

export interface StraightLineDisplacementResult {
  x: number;
  y: number;
  z: number;
  movedInches: number;
  peakZ: number;
  maxSingleDropInches: number;
  totalDropFromPeakInches: number;
  haltedByObstacle: boolean;
  haltedBy?: StraightLineHaltCause;
  haltingTerrainLabel?: string | null;
}

/**
 * Rules-agnostic ramp-aware forward sweep for straight-line forced displacements (push/pull):
 * - Sweeps forward from `d = 0` to `maxDist` in fine `<= 0.05"` increments tracking `currentFloorZ` and `peakZ`.
 * - Halts flush before leaving board bounds, intersecting `Impassable` / non-standable barriers,
 *   or overlapping another deployed non-OoA unit's base.
 * - Traverses `open_slope` ramps and low step-ups (`ΔZ <= freeStepUpMaxInches`) smoothly; when
 *   `!allowUpwardClimb` (default `false` for knockbacks/pushes), halts flush before sheer non-slope
 *   upward faces (`ΔZ > +1.0"`) so models never tunnel across walls/earthwork wings to open ground behind.
 * - Permits downward drops (`ΔZ < 0`) into trenches/pits or off the far crest of a ramp/deck,
 *   reporting `peakZ`, `maxSingleDropInches`, and `totalDropFromPeakInches` for RAW Falling checks.
 * - Constrains rim-straddle & ledge-overhang sanitization strictly within `[0, maxReachableDist]`
 *   so rim clamping never nudges a model forward through a halting wall.
 */
export function resolveSafeStraightLineDisplacement(input: {
  start: { x: number; y: number; z: number };
  rawDest: { x: number; y: number; z: number };
  rot: number;
  base: BaseShape;
  effHeight: number;
  terrain: readonly TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  /** Default `false` for pushes/knockbacks; set `true` only when rules explicitly allow climbing during a pull. */
  allowUpwardClimb?: boolean;
  /** Default `true`; set `false` when rules forbid Jumping Down / dropping off ledges (`ΔZ < -freeStep`). */
  allowDownwardDrop?: boolean;
  /** Default `false`; set `true` when rules forbid entering within `1.0"` of an enemy model. */
  forbidEnemyEngagementZone?: boolean;
  /** Side of the displaced unit (used when `forbidEnemyEngagementZone === true`). */
  moverSide?: Side;
  /** Optional custom enemy engagement buffer in inches (defaults to `movementRules.meleeRangeInches ?? 1.0`). */
  enemyEngagementBufferInches?: number;
  /** Optional minimum terrain obstacle height above current floor that halts displacement (e.g. `0.5"` for bull-rush slams). */
  stopTerrainMinHeightInches?: number;
}): StraightLineDisplacementResult {
  const {
    start,
    rawDest,
    rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers = [],
    board,
    allowUpwardClimb = false,
    allowDownwardDrop = true,
    forbidEnemyEngagementZone = false,
    moverSide,
    enemyEngagementBufferInches,
    stopTerrainMinHeightInches,
  } = input;
  const trenchTag = movementRules.trenchTag || "trench";
  const impassableTag = movementRules.impassableTag || "impassable";
  const slopeTags = movementRules.slopeTags ?? ["slope", "ramp"];
  const freeStep = movementRules.freeStepUpMaxInches ?? 1.0;
  const effectiveUpwardStopThreshold =
    typeof stopTerrainMinHeightInches === "number" &&
    Number.isFinite(stopTerrainMinHeightInches)
      ? Math.min(freeStep, stopTerrainMinHeightInches)
      : freeStep;
  const meleeBuffer =
    enemyEngagementBufferInches ?? movementRules.meleeRangeInches ?? 1.0;
  const minSupportRatio = Math.max(
    0.05,
    1 - (movementRules.maxLedgeOverhangRatio ?? 0.35)
  );

  const dx = rawDest.x - start.x;
  const dy = rawDest.y - start.y;
  const maxDist = Math.hypot(dx, dy);
  if (maxDist <= 1e-4) {
    return {
      x: roundCoord(start.x),
      y: roundCoord(start.y),
      z: roundCoord(start.z),
      movedInches: 0,
      peakZ: roundCoord(start.z),
      maxSingleDropInches: 0,
      totalDropFromPeakInches: 0,
      haltedByObstacle: false,
    };
  }

  const ux = dx / maxDist;
  const uy = dy / maxDist;
  const rX = baseSupportRadiusInWorldDir(rot, base, { x: 1, y: 0 });
  const rY = baseSupportRadiusInWorldDir(rot, base, { x: 0, y: 1 });

  // Strict open_slope classifier: excludes ladders, stairs, climb_device ladders, and barriers
  const isSlopePiece = (piece: TerrainPiece | null | undefined): boolean =>
    Boolean(
      piece &&
        isSlopedRampPiece(piece, slopeTags) &&
        !(
          piece.tags.includes("climb_device") &&
          !piece.tags.includes("slope") &&
          !piece.tags.includes("rear_approach") &&
          piece.presetId !== "ramp"
        )
    );

  // Precompute continuous 2.5D linear elevation gradients for all genuine open_slope ramps
  const rampGradientById = new Map<string, SlopedRampGradient>();
  for (const piece of terrain) {
    if (!isSlopePiece(piece)) continue;
    const grad = resolveSlopedRampGradient(piece, terrain, impassableTag);
    if (grad && grad.highZ > grad.lowZ + 0.15) {
      rampGradientById.set(piece.id, grad);
    }
  }

  const isInsideBoard = (pt: Point2D): boolean => {
    if (!board) return true;
    return (
      pt.x >= rX - 1e-4 &&
      pt.x <= board.width - rX + 1e-4 &&
      pt.y >= rY - 1e-4 &&
      pt.y <= board.height - rY + 1e-4
    );
  };

  // Track enemies the displaced unit already started engaged with (e.g., melee knockback)
  // so it may legally exit their 1.0" zone while still blocked from entering ANY other enemy's 1.0" zone.
  const initialEngagedEnemyGaps = new Map<string, number>();
  if (forbidEnemyEngagementZone && moverSide) {
    const startFp = { center: { x: start.x, y: start.y }, rot, base };
    for (const b of blockers) {
      if (b.side === moverSide) continue;
      const g2 = measureBaseEdgeGap2D(startFp, b).gap2D;
      const g3 = measureBaseEdgeGap3D(g2, start.z, b.z);
      if (g3 <= meleeBuffer + 1e-4) {
        initialEngagedEnemyGaps.set(b.id, g3);
      }
    }
  }

  const overlapsUnitBlocker = (pt: Point2D, zVal: number): boolean => {
    const fp = { center: pt, rot, base };
    for (const b of blockers) {
      if (Math.abs(b.z - zVal) >= 2.0) continue;
      if (
        areBasesOverlapping2D(fp, {
          center: b.center,
          rot: b.rot,
          base: b.base,
        })
      ) {
        return true;
      }
    }
    return false;
  };

  const violatesEnemyEngagementZone = (
    pt: Point2D,
    zVal: number,
    prevEngagedGaps: ReadonlyMap<string, number>
  ): { violated: boolean; nextEngagedGaps: Map<string, number> } => {
    const nextGaps = new Map<string, number>();
    if (!forbidEnemyEngagementZone || !moverSide) {
      return { violated: false, nextEngagedGaps: nextGaps };
    }
    const fp = { center: pt, rot, base };
    for (const b of blockers) {
      if (b.side === moverSide) continue;
      const g2 = measureBaseEdgeGap2D(fp, b).gap2D;
      const g3 = measureBaseEdgeGap3D(g2, zVal, b.z);
      if (g3 <= meleeBuffer + 1e-4) {
        const prevGap = prevEngagedGaps.get(b.id);
        // Only legal if already engaged with this enemy AND moving away (not closer)
        if (prevGap === undefined || g3 < prevGap - 1e-4) {
          return { violated: true, nextEngagedGaps: nextGaps };
        }
        nextGaps.set(b.id, g3);
      }
    }
    return { violated: false, nextEngagedGaps: nextGaps };
  };

  const findBlockingImpassableOrBarrier = (
    pt: Point2D,
    zVal: number
  ): TerrainPiece | null => {
    const fp = { center: pt, rot, base };
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (piece.tags.includes("smoke")) continue;
      if (
        piece.undersideZ !== undefined &&
        zVal + effHeight <= piece.undersideZ + 1e-4
      ) {
        continue;
      }
      const isImp =
        piece.tags.includes(impassableTag) &&
        doesImpassableOrBarrierBlockAtZ(piece, zVal, effHeight, impassableTag);
      const isBar =
        isNonStandableBarrierPiece(piece) &&
        doesPieceSolidMassOverlapUnitZ(piece, zVal, effHeight);
      const isLowStopTerrain =
        typeof stopTerrainMinHeightInches === "number" &&
        Number.isFinite(stopTerrainMinHeightInches) &&
        Math.max(piece.blockingZ, piece.floorZ) - zVal >
          stopTerrainMinHeightInches + 1e-4 &&
        (piece.blockingZ - piece.floorZ > stopTerrainMinHeightInches + 1e-4 ||
          piece.floorZ - zVal > stopTerrainMinHeightInches + 1e-4) &&
        !isSlopePiece(piece);
      if (!isImp && !isBar && !isLowStopTerrain) continue;
      if (
        pointInPolygon(pt, piece.points) ||
        areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
      ) {
        // Ignore the piece the unit is already standing on top of when checking low-stop terrain
        if (
          isLowStopTerrain &&
          !isImp &&
          !isBar &&
          piece.floorZ <= zVal + 1e-3 &&
          piece.blockingZ <= zVal + stopTerrainMinHeightInches! + 1e-4
        ) {
          continue;
        }
        return piece;
      }
    }
    return null;
  };

  const overlapsImpassableOrBarrier = (pt: Point2D, zVal: number): boolean =>
    findBlockingImpassableOrBarrier(pt, zVal) !== null;

  // Evaluates whether stepping from `(curZ, curRampId)` to `pt` is legally traversable
  // and returns `{ ok, nextZ, nextRampId, nextExiting, nextEngagedGaps, haltCause, haltTerrainLabel }`
  // without ever tunneling across sheer walls, ladders, open_trench walls, or tall ramp side cheeks.
  const evaluateSweepStep = (
    pt: Point2D,
    curZ: number,
    curRampId: string | null,
    exitingHighPieces: ReadonlySet<string>,
    engagedGaps: ReadonlyMap<string, number>
  ): {
    ok: boolean;
    nextZ: number;
    nextRampId: string | null;
    nextExiting: Set<string>;
    nextEngagedGaps: Map<string, number>;
    haltCause: StraightLineHaltCause;
    haltTerrainLabel: string | null;
  } => {
    const failRes = (
      haltCause: StraightLineHaltCause = "terrain",
      haltTerrainLabel: string | null = null
    ) => ({
      ok: false,
      nextZ: curZ,
      nextRampId: curRampId,
      nextExiting: new Set(exitingHighPieces),
      nextEngagedGaps: new Map(engagedGaps),
      haltCause,
      haltTerrainLabel,
    });

    if (!isInsideBoard(pt)) return failRes("board_edge", null);

    const stackedFloors = getStackedWalkableFloorsAtPoint(
      pt,
      effHeight,
      terrain,
      movementRules
    );
    const candTop = getTopmostTerrainAtPoint(pt, terrain, {
      ignoreTag: impassableTag,
    });
    const fp = { center: pt, rot, base };

    const candCenterSlopeGrad =
      candTop && isSlopePiece(candTop)
        ? rampGradientById.get(candTop.id) ?? null
        : null;
    const curRampGrad = curRampId ? rampGradientById.get(curRampId) ?? null : null;

    // Determine continuous surface elevation at `pt`
    let nextZ: number;
    let nextRampId: string | null = null;

    if (candTop && candCenterSlopeGrad) {
      // Genuine continuous open_slope ramp: sample exact linear elevation along upslope grade
      const rampZ = sampleSlopedRampElevationAtPoint(
        pt,
        candTop,
        terrain,
        candCenterSlopeGrad,
        impassableTag
      );
      if (allowUpwardClimb || rampZ <= curZ + freeStep + 1e-4) {
        nextZ = rampZ;
        nextRampId = candTop.id;
      } else {
        // Entered high side/crest of a sloped ramp with discrete ΔZ > +1.0"
        return failRes();
      }
    } else if (stackedFloors.length === 0) {
      nextZ = roundCoord(getTerrainFloorAtPoint(pt, terrain, impassableTag));
    } else if (allowUpwardClimb) {
      // Climb-capable forced displacement: take highest walkable floor
      nextZ = roundCoord(stackedFloors[stackedFloors.length - 1]);
    } else {
      // Knockback/push (`allowUpwardClimb === false`):
      // Allow ONLY floors within `<= curZ + freeStep` (zero discrete upward step > +1.0"!).
      // If ascending a continuous open_slope ramp that reached its docked crest piece,
      // `curZ` is already within `<= freeStep` of `crest.floorZ`, so it transitions smoothly!
      const atOrBelow = stackedFloors.filter(
        (fz) => fz <= curZ + freeStep + 1e-4
      );
      if (atOrBelow.length > 0) {
        nextZ = roundCoord(atOrBelow[atOrBelow.length - 1]);
      } else {
        nextZ = roundCoord(stackedFloors[0]);
      }
    }

    // Block EVERY discrete upward elevation step `ΔZ > effectiveUpwardStopThreshold` when `!allowUpwardClimb`
    // (including open_trench walls, +3" ledges, and 🪜 LADDER / climbable faces!)
    const deltaZ = nextZ - curZ;
    if (!allowUpwardClimb && deltaZ > effectiveUpwardStopThreshold + 1e-4) {
      return failRes("terrain", candTop?.label ?? "Elevated Terrain");
    }

    // Block downward drops `ΔZ < -1.0"` when `allowDownwardDrop === false`
    if (!allowDownwardDrop && deltaZ < -freeStep - 1e-4) {
      return failRes("terrain", candTop?.label ?? "Ledge");
    }

    // Check impassable / non-standable barriers at both transition elevations
    const blockingTerrainCur = findBlockingImpassableOrBarrier(pt, curZ);
    if (blockingTerrainCur) {
      return failRes("terrain", blockingTerrainCur.label);
    }
    if (Math.abs(nextZ - curZ) > 1e-3) {
      const blockingTerrainNext = findBlockingImpassableOrBarrier(pt, nextZ);
      if (blockingTerrainNext) {
        return failRes("terrain", blockingTerrainNext.label);
      }
    }

    // Track elevated decks being exited during a downward drop so the base's trailing
    // rim can clear the ledge without tripping the front-face sheer-wall guard.
    const nextExiting = new Set<string>();
    for (const piece of terrain) {
      if (piece.points.length < 3 || piece.tags.includes("smoke")) continue;
      const overlaps =
        pointInPolygon(pt, piece.points) ||
        areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3);
      if (!overlaps) continue;
      if (exitingHighPieces.has(piece.id)) {
        nextExiting.add(piece.id);
      } else if (
        nextZ < curZ - 1e-4 &&
        piece.floorZ <= curZ + freeStep + 1e-4 &&
        piece.floorZ > nextZ + freeStep + 1e-4
      ) {
        nextExiting.add(piece.id);
      }
    }

    // Check sheer elevated faces & ladders overlapping the base perimeter when `!allowUpwardClimb`
    // (stops the base `0.00"` flush against +3" ledges, ladders, open_trench walls, and tall ramp cheeks).
    if (!allowUpwardClimb) {
      const effectiveFloorForClearance = Math.max(curZ, nextZ);
      const closestPointOnPolyEdge = (
        query: Point2D,
        poly: readonly Point2D[]
      ): Point2D => {
        let bestPt = poly[0];
        let bestDistSq = Number.POSITIVE_INFINITY;
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];
          const abx = b.x - a.x;
          const aby = b.y - a.y;
          const lenSq = abx * abx + aby * aby;
          const t =
            lenSq > 1e-9
              ? Math.max(
                  0,
                  Math.min(1, ((query.x - a.x) * abx + (query.y - a.y) * aby) / lenSq)
                )
              : 0;
          const cx = a.x + abx * t;
          const cy = a.y + aby * t;
          const dSq = (query.x - cx) * (query.x - cx) + (query.y - cy) * (query.y - cy);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestPt = { x: cx, y: cy };
          }
        }
        return bestPt;
      };
      for (const piece of terrain) {
        if (piece.points.length < 3) continue;
        if (piece.tags.includes("smoke")) continue;
        if (nextExiting.has(piece.id)) continue;
        if (
          piece.undersideZ !== undefined &&
          effectiveFloorForClearance + effHeight <= piece.undersideZ + 1e-4
        ) {
          continue;
        }

        const rampGrad = rampGradientById.get(piece.id);
        if (rampGrad) {
          // For an open_slope ramp, only block if the base is colliding with a sheer high edge
          // (`surfaceZ > effectiveFloor + freeStep`), NOT when entering smoothly from its low/toe grade.
          if (
            pointInPolygon(pt, piece.points) ||
            areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
          ) {
            const probePt = pointInPolygon(pt, piece.points)
              ? pt
              : closestPointOnPolyEdge(pt, piece.points);
            const edgeSurfaceZ = sampleSlopedRampElevationAtPoint(
              probePt,
              piece,
              terrain,
              rampGrad,
              impassableTag
            );
            // Allow smooth entry when entering from the low/toe grade or already ascending this ramp
            if (
              nextRampId !== piece.id &&
              curRampId !== piece.id &&
              edgeSurfaceZ > effectiveFloorForClearance + freeStep + 1e-4
            ) {
              return failRes();
            }
          }
          continue;
        }

        const pieceRise = piece.floorZ - effectiveFloorForClearance;
        if (pieceRise <= effectiveUpwardStopThreshold + 1e-4) continue;

        // If the unit is already ascending a continuous open_slope ramp whose crest docks flush
        // to this piece, allow leading rim overhang onto the crest while climbing upslope.
        if (
          (nextRampId !== null || curRampId !== null) &&
          ((nextRampId && rampGradientById.get(nextRampId)?.crestPieceId === piece.id) ||
            (curRampGrad && curRampGrad.crestPieceId === piece.id))
        ) {
          const activeGrad =
            (nextRampId ? rampGradientById.get(nextRampId) : null) ?? curRampGrad;
          if (
            activeGrad &&
            (effectiveFloorForClearance >= piece.floorZ - freeStep - 0.35 ||
              (ux * activeGrad.upslope.x + uy * activeGrad.upslope.y > 0.25 &&
                effectiveFloorForClearance >= activeGrad.lowZ + (activeGrad.highZ - activeGrad.lowZ) * 0.25))
          ) {
            continue;
          }
        }

        if (
          pointInPolygon(pt, piece.points) ||
          areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
        ) {
          return failRes("terrain", piece.label);
        }
      }
    }

    // Check unit base collisions at nextZ
    if (overlapsUnitBlocker(pt, nextZ)) {
      return failRes("unit", null);
    }

    // Check enemy 1.0" engagement zone prohibition
    const engCheck = violatesEnemyEngagementZone(pt, nextZ, engagedGaps);
    if (engCheck.violated) {
      return failRes("engagement", null);
    }

    return {
      ok: true,
      nextZ,
      nextRampId,
      nextExiting,
      nextEngagedGaps: engCheck.nextEngagedGaps,
      haltCause: null,
      haltTerrainLabel: null,
    };
  };

  const isCleanRestingPose = (
    pt: Point2D,
    zVal: number,
    engagedGaps: ReadonlyMap<string, number>
  ): boolean => {
    if (!isInsideBoard(pt)) return false;
    if (overlapsImpassableOrBarrier(pt, zVal)) return false;
    if (overlapsUnitBlocker(pt, zVal)) return false;
    if (violatesEnemyEngagementZone(pt, zVal, engagedGaps).violated) {
      return false;
    }
    if (
      !isFootprintCleanAgainstSunkenTrenches(
        { center: pt, rot, base },
        zVal,
        terrain,
        trenchTag
      )
    ) {
      return false;
    }
    if (zVal > 0.05) {
      // Standing on a continuous sloped ramp itself is always supported
      const topAtRest = getTopmostTerrainAtPoint(pt, terrain, {
        ignoreTag: impassableTag,
      });
      if (!topAtRest || !rampGradientById.has(topAtRest.id)) {
        const sup = computeBaseSupportAtElevation(
          pt,
          rot,
          base,
          zVal,
          terrain,
          movementRules
        );
        if (sup.supportedRatio < minSupportRatio - 1e-3) {
          return false;
        }
      }
    }
    return true;
  };

  const startTop = getTopmostTerrainAtPoint(start, terrain, {
    ignoreTag: impassableTag,
  });
  let curZ = roundCoord(start.z);
  let curRampId: string | null =
    startTop && rampGradientById.has(startTop.id) ? startTop.id : null;
  let curExiting = new Set<string>();
  let curEngagedGaps = new Map<string, number>(initialEngagedEnemyGaps);
  let peakZ = curZ;
  let maxSingleDropInches = 0;

  interface SweepSample {
    d: number;
    x: number;
    y: number;
    z: number;
    peakZ: number;
    maxSingleDropInches: number;
    engagedGaps: Map<string, number>;
  }

  const samples: SweepSample[] = [
    {
      d: 0,
      x: roundCoord(start.x),
      y: roundCoord(start.y),
      z: curZ,
      peakZ,
      maxSingleDropInches: 0,
      engagedGaps: new Map(curEngagedGaps),
    },
  ];

  const stepInches = 0.05;
  const totalSteps = Math.max(1, Math.ceil(maxDist / stepInches));
  let haltedByObstacle = false;
  let haltedBy: StraightLineHaltCause = null;
  let haltingTerrainLabel: string | null = null;
  let lastValidD = 0;
  let lastValidZ = curZ;
  let lastValidRampId = curRampId;
  let lastValidExiting = curExiting;
  let lastValidEngagedGaps = curEngagedGaps;

  for (let i = 1; i <= totalSteps; i++) {
    const d = i === totalSteps ? maxDist : (maxDist * i) / totalSteps;
    const cand: Point2D = {
      x: start.x + ux * d,
      y: start.y + uy * d,
    };
    const res = evaluateSweepStep(
      cand,
      curZ,
      curRampId,
      curExiting,
      curEngagedGaps
    );
    if (!res.ok) {
      haltedByObstacle = true;
      haltedBy = res.haltCause;
      haltingTerrainLabel = res.haltTerrainLabel;
      // Bisect between `lastValidD` and `d` to halt `0.00"` flush against the obstacle face
      let lo = lastValidD;
      let hi = d;
      let loZ = lastValidZ;
      let loRampId = lastValidRampId;
      let loExiting = lastValidExiting;
      let loEngaged = lastValidEngagedGaps;
      for (let iter = 0; iter < 8; iter++) {
        const mid = (lo + hi) * 0.5;
        const midPt: Point2D = {
          x: start.x + ux * mid,
          y: start.y + uy * mid,
        };
        const midRes = evaluateSweepStep(
          midPt,
          loZ,
          loRampId,
          loExiting,
          loEngaged
        );
        if (midRes.ok) {
          lo = mid;
          if (midRes.nextZ < loZ - 1e-4) {
            maxSingleDropInches = Math.max(
              maxSingleDropInches,
              loZ - midRes.nextZ
            );
          }
          loZ = midRes.nextZ;
          loRampId = midRes.nextRampId;
          loExiting = midRes.nextExiting;
          loEngaged = midRes.nextEngagedGaps;
          peakZ = Math.max(peakZ, loZ);
        } else {
          hi = mid;
        }
      }
      if (lo > lastValidD + 1e-4) {
        samples.push({
          d: lo,
          x: roundCoord(start.x + ux * lo),
          y: roundCoord(start.y + uy * lo),
          z: roundCoord(loZ),
          peakZ: roundCoord(peakZ),
          maxSingleDropInches: roundCoord(maxSingleDropInches),
          engagedGaps: new Map(loEngaged),
        });
      }
      break;
    }

    if (res.nextZ < curZ - 1e-4) {
      maxSingleDropInches = Math.max(maxSingleDropInches, curZ - res.nextZ);
    }
    curZ = res.nextZ;
    curRampId = res.nextRampId;
    curExiting = res.nextExiting;
    curEngagedGaps = res.nextEngagedGaps;
    peakZ = Math.max(peakZ, curZ);
    lastValidD = d;
    lastValidZ = curZ;
    lastValidRampId = curRampId;
    lastValidExiting = curExiting;
    lastValidEngagedGaps = curEngagedGaps;
    samples.push({
      d,
      x: roundCoord(cand.x),
      y: roundCoord(cand.y),
      z: roundCoord(curZ),
      peakZ: roundCoord(peakZ),
      maxSingleDropInches: roundCoord(maxSingleDropInches),
      engagedGaps: new Map(curEngagedGaps),
    });
  }

  // Constrained rim-straddle & ledge-overhang sanitization strictly within `[0, maxReachableDist]`
  // (never nudges forward past the halting obstacle!).
  let chosen: SweepSample = samples[samples.length - 1];
  if (
    !isCleanRestingPose({ x: chosen.x, y: chosen.y }, chosen.z, chosen.engagedGaps)
  ) {
    let foundClean: SweepSample | null = null;
    for (let idx = samples.length - 2; idx >= 0; idx--) {
      const s = samples[idx];
      if (isCleanRestingPose({ x: s.x, y: s.y }, s.z, s.engagedGaps)) {
        foundClean = s;
        break;
      }
    }
    chosen = foundClean ?? samples[0];
  }

  const totalDropFromPeakInches = roundCoord(Math.max(0, chosen.peakZ - chosen.z));
  const finalMaxDrop = roundCoord(
    Math.max(chosen.maxSingleDropInches, totalDropFromPeakInches)
  );
  return {
    x: roundCoord(chosen.x),
    y: roundCoord(chosen.y),
    z: roundCoord(chosen.z),
    movedInches: roundCoord(distance2D(start, chosen)),
    peakZ: roundCoord(chosen.peakZ),
    maxSingleDropInches: finalMaxDrop,
    totalDropFromPeakInches,
    haltedByObstacle,
    haltedBy,
    haltingTerrainLabel,
  };
}

interface TrenchSpineDeployCandidate {
  x: number;
  y: number;
  tangentRotDeg?: number;
}

function collectDzTrenchSpineCandidates(
  sunkenPieces: readonly TerrainPiece[],
  dzMinY: number,
  dzMaxY: number,
  boardWidth: number,
  side: Side,
  preferFlanksFirst: boolean
): TrenchSpineDeployCandidate[] {
  const raw: TrenchSpineDeployCandidate[] = [];
  const yLo = dzMinY + 0.55;
  const yHi = dzMaxY - 0.55;
  const xLo = 0.85;
  const xHi = boardWidth - 0.85;

  const pushIfInBand = (x: number, y: number, tangentRotDeg?: number): void => {
    const rx = roundCoord(x);
    const ry = roundCoord(y);
    if (rx < xLo || rx > xHi || ry < yLo || ry > yHi) return;
    raw.push({ x: rx, y: ry, tangentRotDeg });
  };

  for (const tp of sunkenPieces) {
    const pts = tp.points;
    if (pts.length < 3) continue;
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    if (maxY < dzMinY - 0.25 || minY > dzMaxY + 0.25) continue;

    const c = polygonCentroid(pts);
    if (pts.length === 4) {
      const m01 = {
        x: (pts[0].x + pts[1].x) * 0.5,
        y: (pts[0].y + pts[1].y) * 0.5,
      };
      const m23 = {
        x: (pts[2].x + pts[3].x) * 0.5,
        y: (pts[2].y + pts[3].y) * 0.5,
      };
      const m12 = {
        x: (pts[1].x + pts[2].x) * 0.5,
        y: (pts[1].y + pts[2].y) * 0.5,
      };
      const m30 = {
        x: (pts[3].x + pts[0].x) * 0.5,
        y: (pts[3].y + pts[0].y) * 0.5,
      };
      const dA = Math.hypot(m23.x - m01.x, m23.y - m01.y);
      const dB = Math.hypot(m30.x - m12.x, m30.y - m12.y);
      const [spineA, spineB] = dA >= dB ? [m01, m23] : [m12, m30];
      const tangentRotDeg = normalizeDegrees(
        (Math.atan2(spineB.x - spineA.x, spineB.y - spineA.y) * 180) / Math.PI
      );
      for (const t of [0.5, 0.32, 0.68, 0.16, 0.84, 0.0, 1.0]) {
        pushIfInBand(
          spineA.x + (spineB.x - spineA.x) * t,
          spineA.y + (spineB.y - spineA.y) * t,
          tangentRotDeg
        );
      }
    } else {
      pushIfInBand(c.x, c.y);
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        pushIfInBand(c.x * 0.55 + mx * 0.45, c.y * 0.55 + my * 0.45);
      }
    }
  }

  const deduped: TrenchSpineDeployCandidate[] = [];
  for (const cand of raw) {
    if (
      !deduped.some(
        (ex) => Math.hypot(ex.x - cand.x, ex.y - cand.y) < 0.22
      )
    ) {
      deduped.push(cand);
    }
  }

  const midX = boardWidth * 0.5;
  deduped.sort((a, b) => {
    if (preferFlanksFirst) {
      const fa = Math.min(a.x, boardWidth - a.x);
      const fb = Math.min(b.x, boardWidth - b.x);
      if (Math.abs(fa - fb) > 0.25) return fa - fb;
    } else {
      const ca = Math.abs(a.x - midX);
      const cb = Math.abs(b.x - midX);
      if (Math.abs(ca - cb) > 2.5) return ca - cb;
    }
    return side === "south" ? b.y - a.y : a.y - b.y;
  });

  return deduped;
}

function findLegalNearbyDzSpotForDeployable(
  draft: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  anchor: Point2D,
  base: BaseShape
): Point2D {
  const ownDz = draft.deploymentZones.find((d) => d.side === side);
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const { sunkenPieces, groups: unifiedSunkenGroups } =
    buildUnifiedSunkenTrenchGroups(draft.terrain, trenchTag);

  const candidateOffsets: Point2D[] = [];
  for (let ring = 1; ring <= 12; ring++) {
    const dist = 1.35 + ring * 0.65;
    for (let k = 0; k < 20; k++) {
      const ang = (k / 20) * Math.PI * 2;
      candidateOffsets.push({
        x: roundCoord(anchor.x + Math.cos(ang) * dist),
        y: roundCoord(anchor.y + Math.sin(ang) * dist),
      });
    }
  }

  // Include unified frontline trench bay centerlines + fine 0.45" fallback sweep across own DZ
  if (ownDz) {
    const minY = Math.min(...ownDz.points.map((p) => p.y));
    const maxY = Math.max(...ownDz.points.map((p) => p.y));
    for (const sp of collectDzTrenchSpineCandidates(
      sunkenPieces,
      minY,
      maxY,
      draft.board.width,
      side,
      false
    )) {
      candidateOffsets.push({ x: sp.x, y: sp.y });
    }
    const { rx, ry } = getBaseRadiiInches(base);
    const pad = Math.max(0.6, Math.min(rx, ry) + 0.05);
    const yVals: number[] = [];
    for (let gy = minY + pad; gy <= maxY - pad + 1e-4; gy += 0.45) {
      yVals.push(roundCoord(gy));
    }
    if (side === "south") yVals.reverse();
    for (const gy of yVals) {
      for (let gx = pad; gx <= draft.board.width - pad + 1e-4; gx += 0.45) {
        candidateOffsets.push({ x: roundCoord(gx), y: gy });
      }
    }
  }

  const defaultRot = side === "south" ? 0 : 180;
  for (const allowElevatedFallback of [false, true]) {
    for (const avoidDangerous of [true, false]) {
      for (const cand of candidateOffsets) {
        const candFootprint = { center: cand, rot: defaultRot, base };
        if (
          ownDz &&
          !isBaseWhollyWithinZone(candFootprint, ownDz, draft.board)
        ) {
          continue;
        }
        if (
          avoidDangerous &&
          doesFootprintTouchDangerousTerrain(
            candFootprint,
            draft.terrain,
            ruleset.movement.dangerousTag ?? "dangerous"
          )
        ) {
          continue;
        }
        const candZ = roundCoord(
          getTerrainFloorAtPoint(cand, draft.terrain, impassableTag)
        );
        if (!allowElevatedFallback && candZ > 0.05) continue;
        if (
          !isDeploymentFootprintCleanAgainstSunkenTrenches(
            candFootprint,
            candZ,
            sunkenPieces,
            unifiedSunkenGroups
          )
        ) {
          continue;
        }
        const hitsImpassable = draft.terrain.some((t) => {
          if (t.points.length < 3) return false;
          if (t.tags.some((tag) => infTags.has(tag))) return false;
          if (t.undersideZ !== undefined && candZ + 2.0 <= t.undersideZ + 1e-4) {
            return false;
          }
          const blocksSpot =
            (t.tags.includes(impassableTag) &&
              doesImpassableOrBarrierBlockAtZ(t, candZ, 2.0, impassableTag)) ||
            (isNonStandableBarrierPiece(t) &&
              doesPieceSolidMassOverlapUnitZ(t, candZ, 2.0)) ||
            (t.floorZ > candZ + freeStep + 1e-4 &&
              !t.tags.includes("slope") &&
              !t.tags.includes("ramp") &&
              !t.tags.includes("ladder"));
          if (!blocksSpot) return false;
          return areBaseAndPolygonOverlapping2D(candFootprint, t.points, 1e-3);
        });
        if (hitsImpassable) continue;

        let hitsUnit = false;
        for (const p of [
          ...draft.rosters.south.profiles,
          ...draft.rosters.north.profiles,
        ]) {
          const u = draft.units[p.id];
          if (!u) continue;
          if (
            Math.abs(candZ - u.z) < 2.0 &&
            areBasesOverlapping2D(
              candFootprint,
              { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base }
            )
          ) {
            hitsUnit = true;
            break;
          }
        }
        if (!hitsUnit) return cand;
      }
    }
  }

  return ownDz ? polygonCentroid(ownDz.points) : anchor;
}

export interface DeployBenchUnitInput {
  unitId: string;
  x: number;
  y: number;
  z?: number;
  rot?: number;
  useNormalFallback?: boolean;
  preferredAmmoBindings?: Record<string, string>;
  useMartyrdomPills?: boolean;
  manualShellShockDie?: number;
  deployableOverridePos?: Point2D;
}

export interface InstantiateDeployedUnitOptions {
  x: number;
  y: number;
  z: number;
  rot: number;
  deployedViaSpecialInfiltrator?: boolean;
  preferredAmmoBindings?: Record<string, string>;
  useMartyrdomPills?: boolean;
  manualShellShockDie?: number;
  deployableOverridePos?: Point2D;
}

/**
 * Shared unit-instantiation helper used by BOTH initial `"deployment"` (`deployUnitFromBench`)
 * and Turn-start `"turn_start_reinforcements"` (`deployReinforcementUnit`) so first-time deployment
 * effects (`BLESSED (X)`, `Cruel Helmet` `Down`, `Shell-shocked`, `Martyrdom Pills`, `AMMUNITION`
 * bindings, `Shovel` `Dug In`, deployable terrain) apply identically to arriving reinforcements.
 */
export function instantiateDeployedUnitOnDraft(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  profile: UnitProfile,
  opts: InstantiateDeployedUnitOptions
): void {
  const cls = descriptor.classifyDeploymentUnit(draft, ruleset, profile, {
    preferredAmmoBindings: opts.preferredAmmoBindings,
    useMartyrdomPills: opts.useMartyrdomPills,
  });

  const flags: string[] = [];
  if (
    cls.seedDugInOnOpen &&
    descriptor.isPointOnOpenTerrainForDugIn(
      draft,
      ruleset,
      profile,
      { x: roundCoord(opts.x), y: roundCoord(opts.y) },
      opts.rot,
      opts.z
    )
  ) {
    flags.push("dug_in");
  }
  if (cls.seedDownOnDeploy && !flags.includes("down")) {
    flags.push("down");
  }
  if (cls.activatesMartyrdomPills && !flags.includes("martyrdom_pills")) {
    flags.push("martyrdom_pills");
  }

  if (cls.isShellShocked) {
    const rng = createMulberry32(
      (draft.matchConfig?.seed ?? 1) ^
        hashSeedInput(`${profile.id}_shellshock`)
    );
    const die =
      typeof opts.manualShellShockDie === "number" &&
      opts.manualShellShockDie >= 1 &&
      opts.manualShellShockDie <= 6
        ? Math.round(opts.manualShellShockDie)
        : rollD6WithRng(rng);
    if (die <= 2 && !flags.includes("shell_shocked")) {
      flags.push("shell_shocked");
    }
    const logEntry: RollLogEntry = {
      id: makeDeterministicId("roll_ss", draft.turn, draft.rollLog.length + 1),
      timestamp: Date.now(),
      turn: draft.turn,
      mode: "action",
      actorLabel: `[${profile.code}] ${profile.name} (Shell-shocked D6: ${die})`,
      diceMod: 0,
      armourMod: 0,
      flatMod: 0,
      allDice: [{ value: die, kept: true }],
      keptSum: die,
      total: die,
      outcome: die <= 2 ? "FAIL" : "SUCCESS",
      outcomeLabel: die <= 2 ? "Shell-shocked (-1D)" : "Steady",
    };
    draft.rollLog = [logEntry, ...draft.rollLog].slice(0, 30);
  }

  const markers: Record<string, number> = {};
  for (const [mk, mv] of Object.entries(cls.initialMarkers)) {
    if (mv > 0) markers[mk] = mv;
  }

  draft.units[profile.id] = {
    x: roundCoord(opts.x),
    y: roundCoord(opts.y),
    z: opts.z,
    rot: opts.rot,
    markers,
    flags,
    ...(Object.keys(cls.boundAmmunitionMap).length > 0
      ? { boundAmmunition: { ...cls.boundAmmunitionMap } }
      : {}),
    ...(profile.fireteamId ? { fireteamId: profile.fireteamId } : {}),
    ...(profile.fireteamPartnerId
      ? { fireteamPartnerId: profile.fireteamPartnerId }
      : {}),
    ...(profile.fireteamKind ? { fireteamKind: profile.fireteamKind } : {}),
  };

  descriptor.buildLifecycleHooks().onUnitDeployed?.({
    draft,
    ruleset,
    unitId: profile.id,
    deployedViaSpecialInfiltrator: Boolean(opts.deployedViaSpecialInfiltrator),
  });

  // Spawn deployable terrain Battlekit (Field Shrine / Altar of Torment) wholly in own DZ
  for (const spec of cls.spawnsDeployableTerrain) {
    const baseShape: BaseShape = { kind: "round", mm: spec.diameterMm };
    const spot =
      opts.deployableOverridePos ??
      findLegalNearbyDzSpotForDeployable(
        draft,
        ruleset,
        profile.side,
        { x: roundCoord(opts.x), y: roundCoord(opts.y) },
        baseShape
      );
    const floorZ = roundCoord(
      getTerrainFloorAtPoint(spot, draft.terrain, "impassable")
    );
    draft.terrain.push({
      id: makeDeterministicId(spec.kind, draft.turn, draft.terrain.length + 1),
      label: `${draft.rosters[profile.side].name} ${spec.label}`,
      presetId: "landmark",
      floorZ: roundCoord(floorZ + spec.blockingZ),
      blockingZ: roundCoord(floorZ + spec.blockingZ),
      tags: [...spec.tags, `owner_${profile.side}`, "targetable_terrain"],
      locked: true,
      points: buildRegularOctagonTerrainPoints(spot, spec.diameterMm),
      partRole: "landmark",
    });
  }
}

export function deployUnitFromBench(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  input: DeployBenchUnitInput
): { ok: true; coDeployedUnitIds: string[] } | { ok: false; reason: string } {
  const valid = validateDeploymentPlacement(draft, ruleset, descriptor, input);
  if (!valid.ok) return valid;

  const profile =
    draft.rosters.south.profiles.find((p) => p.id === input.unitId) ??
    draft.rosters.north.profiles.find((p) => p.id === input.unitId);
  if (!profile || !draft.scenarioState?.deployment) {
    return { ok: false, reason: "Unit or deployment state missing." };
  }

  instantiateDeployedUnitOnDraft(draft, ruleset, descriptor, profile, {
    x: input.x,
    y: input.y,
    z: valid.z,
    rot: valid.rot,
    deployedViaSpecialInfiltrator: Boolean(valid.deployedViaSpecialInfiltrator),
    preferredAmmoBindings: input.preferredAmmoBindings,
    useMartyrdomPills: input.useMartyrdomPills,
    manualShellShockDie: input.manualShellShockDie,
    deployableOverridePos: input.deployableOverridePos,
  });

  const dep = draft.scenarioState.deployment;
  dep.placedOrderUnitIds.push(profile.id);
  if (dep.initialCapBySide) {
    if (!dep.usedWeightBySide) {
      dep.usedWeightBySide = { south: 0, north: 0 };
    }
    dep.usedWeightBySide[profile.side] += getInitialDeploymentModelWeight(
      draft,
      ruleset,
      descriptor,
      profile
    );
  }

  // Co-deploy paired Trench Companion (*Pack Mentality*) if it fits within any initial deployment cap
  const coDeployedUnitIds: string[] = [];
  const companion = descriptor.findPairedCompanionToCoDeploy?.(
    draft,
    ruleset,
    profile
  );
  if (
    companion &&
    !draft.units[companion.id] &&
    !isUnitQueuedAsReinforcement(draft, companion.id)
  ) {
    const remCap = getRemainingInitialDeploymentCapacity(draft, profile.side);
    const compWeight = getInitialDeploymentModelWeight(
      draft,
      ruleset,
      descriptor,
      companion
    );
    if (remCap === null || compWeight <= remCap) {
      const compSpot = findLegalNearbyDzSpotForDeployable(
        draft,
        ruleset,
        profile.side,
        { x: roundCoord(input.x), y: roundCoord(input.y) },
        companion.base
      );
      const compFloorZ = roundCoord(
        getTerrainFloorAtPoint(compSpot, draft.terrain, "impassable")
      );
      instantiateDeployedUnitOnDraft(draft, ruleset, descriptor, companion, {
        x: compSpot.x,
        y: compSpot.y,
        z: compFloorZ,
        rot: valid.rot,
      });
      dep.placedOrderUnitIds.push(companion.id);
      if (dep.initialCapBySide && dep.usedWeightBySide) {
        dep.usedWeightBySide[profile.side] += compWeight;
      }
      coDeployedUnitIds.push(companion.id);
    }
  }

  advanceDeploymentPointerOrComplete(draft, ruleset, descriptor, profile.side);
  return { ok: true, coDeployedUnitIds };
}

export function autoDeployRemainingUnits(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor
): string[] {
  const placed: string[] = [];
  let safety = 0;
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const dangerousTag = ruleset.movement.dangerousTag ?? "dangerous";

  while (
    draft.scenarioState?.phase === "deployment" &&
    draft.scenarioState.deployment &&
    draft.scenarioState.deployment.wave !== "complete" &&
    safety < 80
  ) {
    safety += 1;
    const step = getEligibleBenchUnitsForCurrentStep(draft, ruleset, descriptor);
    if (!step || step.units.length === 0) break;

    const { sunkenPieces, groups: unifiedSunkenGroups } =
      buildUnifiedSunkenTrenchGroups(draft.terrain, trenchTag);

    // Deploy Paranoid units first if available on this step so >8" spacing is effortless,
    // hold Infiltrators for Wave 2 in "special" scenarios when non-Infiltrators remain,
    // and deploy larger bases before smaller bases so 50mm/60mm/oval footprints claim spacious trench bays first
    const holdInfilForSpecial =
      draft.scenarioState.deployment.infiltratorMode === "special" &&
      step.wave === "standard";
    const sorted = [...step.units].sort((a, b) => {
      const ca = descriptor.classifyDeploymentUnit(draft, ruleset, a);
      const cb = descriptor.classifyDeploymentUnit(draft, ruleset, b);
      if (holdInfilForSpecial && ca.isInfiltrator !== cb.isInfiltrator) {
        return ca.isInfiltrator ? 1 : -1;
      }
      if (ca.isParanoid !== cb.isParanoid) return ca.isParanoid ? -1 : 1;
      const ra = getBaseRadiiInches(a.base);
      const rb = getBaseRadiiInches(b.base);
      const maxA = Math.max(ra.rx, ra.ry);
      const maxB = Math.max(rb.rx, rb.ry);
      if (Math.abs(maxB - maxA) > 1e-3) return maxB - maxA;
      return 0;
    });
    const unit = sorted[0];
    const cls = descriptor.classifyDeploymentUnit(draft, ruleset, unit);
    const isInfilUnit = cls.isInfiltrator;
    const ownDz = draft.deploymentZones.find((d) => d.side === unit.side);
    const bw = draft.board.width;
    const bh = draft.board.height;
    const dzMinY = ownDz
      ? Math.min(...ownDz.points.map((p) => p.y))
      : unit.side === "south"
      ? 0
      : bh - 6;
    const dzMaxY = ownDz
      ? Math.max(...ownDz.points.map((p) => p.y))
      : unit.side === "south"
      ? 6
      : bh;

    const defaultRot = unit.side === "south" ? 0 : 180;
    const band = isInfilUnit
      ? draft.scenarioState.deployment.infiltratorBandInches
      : 0;
    const yCandidates: number[] = [];
    if (unit.side === "south") {
      if (isInfilUnit) {
        yCandidates.push(
          dzMaxY + Math.max(1.5, band - 1.6),
          dzMaxY + 2.2,
          dzMaxY - 1.8,
          (dzMinY + dzMaxY) * 0.5,
          dzMinY + 1.4
        );
      } else {
        yCandidates.push(
          dzMaxY - 1.4,
          dzMaxY - 2.1,
          (dzMinY + dzMaxY) * 0.5,
          dzMinY + 2.1,
          dzMinY + 1.4,
          dzMinY + 1.05
        );
      }
    } else {
      if (isInfilUnit) {
        yCandidates.push(
          dzMinY - Math.max(1.5, band - 1.6),
          dzMinY - 2.2,
          dzMinY + 1.8,
          (dzMinY + dzMaxY) * 0.5,
          dzMaxY - 1.4
        );
      } else {
        yCandidates.push(
          dzMinY + 1.4,
          dzMinY + 2.1,
          (dzMinY + dzMaxY) * 0.5,
          dzMaxY - 2.1,
          dzMaxY - 1.4,
          dzMaxY - 1.05
        );
      }
    }

    const xCandidates: number[] = cls.isParanoid
      ? [2.5, bw - 2.5, bw * 0.5, 9.0, bw - 9.0]
      : [];
    for (let k = 0; k <= 18; k++) {
      const frac =
        k % 2 === 0 ? 0.5 + (k / 36) * 0.88 : 0.5 - ((k + 1) / 36) * 0.88;
      const x = roundCoord(Math.max(1.4, Math.min(bw - 1.4, frac * bw)));
      if (!xCandidates.includes(x)) xCandidates.push(x);
    }

    const primaryCandidates: TrenchSpineDeployCandidate[] = [];
    const dzTrenchSpines = collectDzTrenchSpineCandidates(
      sunkenPieces,
      dzMinY,
      dzMaxY,
      bw,
      unit.side,
      cls.isParanoid
    );
    if (!isInfilUnit) {
      primaryCandidates.push(...dzTrenchSpines);
    }
    for (const cy of yCandidates) {
      for (const cx of xCandidates) {
        primaryCandidates.push({ x: roundCoord(cx), y: roundCoord(cy) });
      }
    }
    if (isInfilUnit) {
      primaryCandidates.push(...dzTrenchSpines);
    }

    const buildRotTries = (tangentRotDeg?: number): number[] => {
      if (unit.base.kind === "round") return [defaultRot];
      const out: number[] = [];
      const addRot = (deg: number): void => {
        const nDeg = normalizeDegrees(deg);
        if (!out.some((r) => Math.abs(r - nDeg) < 1)) out.push(nDeg);
      };
      if (tangentRotDeg !== undefined) {
        addRot(tangentRotDeg);
        addRot(tangentRotDeg + 180);
      }
      addRot(defaultRot);
      addRot(defaultRot + 90);
      return out;
    };

    const defaultUseNormalFallback =
      step.wave === "infiltrator" &&
      draft.scenarioState.deployment.infiltratorMode === "normal";

    let bestSpot: {
      x: number;
      y: number;
      rot: number;
      useNormalFallback: boolean;
    } | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;

    for (const cand of primaryCandidates) {
      for (const tryRot of buildRotTries(cand.tangentRotDeg)) {
        const res = validateDeploymentPlacement(draft, ruleset, descriptor, {
          unitId: unit.id,
          x: cand.x,
          y: cand.y,
          rot: tryRot,
          useNormalFallback: defaultUseNormalFallback,
        });
        if (!res.ok) continue;

        const footprint = {
          center: { x: cand.x, y: cand.y },
          rot: res.rot,
          base: unit.base,
        };
        if (
          !isDeploymentFootprintCleanAgainstSunkenTrenches(
            footprint,
            res.z,
            sunkenPieces,
            unifiedSunkenGroups
          )
        ) {
          continue;
        }
        if (
          doesFootprintTouchDangerousTerrain(
            footprint,
            draft.terrain,
            dangerousTag
          )
        ) {
          continue;
        }

        let score = 0;
        if (
          cls.seedDugInOnOpen &&
          descriptor.isPointOnOpenTerrainForDugIn(
            draft,
            ruleset,
            unit,
            footprint.center,
            res.rot,
            res.z
          )
        ) {
          score += 12;
        }
        if (res.z < -0.1) {
          score += 6;
        } else if (Math.abs(res.z) < 0.05) {
          score += 4;
        } else {
          score -= 20;
        }
        if (score > bestScore) {
          bestScore = score;
          bestSpot = {
            x: cand.x,
            y: cand.y,
            rot: res.rot,
            useNormalFallback: defaultUseNormalFallback,
          };
          if (score >= 12 || (!cls.seedDugInOnOpen && score >= 6)) break;
        }
      }
      if (
        bestSpot &&
        (bestScore >= 12 || (!cls.seedDugInOnOpen && bestScore >= 6))
      ) {
        break;
      }
    }

    if (!bestSpot) {
      // Fine (0.42" x 0.45") DZ + trench-spine scan (strictly enforcing zero trench-rim straddle on EVERY pass)
      const { rx, ry } = getBaseRadiiInches(unit.base);
      const minPad = Math.max(0.55, Math.min(rx, ry) + 0.04);
      const yGrid: number[] = [];
      for (let gy = dzMinY + minPad; gy <= dzMaxY - minPad + 1e-4; gy += 0.42) {
        yGrid.push(roundCoord(gy));
      }
      if (unit.side === "south") yGrid.reverse();

      const xRaw: number[] = [];
      for (let gx = minPad; gx <= bw - minPad + 1e-4; gx += 0.45) {
        xRaw.push(roundCoord(gx));
      }
      const midX = bw * 0.5;
      xRaw.sort((a, b) =>
        cls.isParanoid
          ? Math.min(a, bw - a) - Math.min(b, bw - b)
          : Math.abs(a - midX) - Math.abs(b - midX)
      );

      const fineCandidates: TrenchSpineDeployCandidate[] = [...dzTrenchSpines];
      for (const gy of yGrid) {
        for (const gx of xRaw) {
          fineCandidates.push({ x: gx, y: gy });
        }
      }

      const fallbackRotTries =
        unit.base.kind === "round"
          ? [defaultRot]
          : [
              defaultRot,
              normalizeDegrees(defaultRot + 90),
              normalizeDegrees(defaultRot + 45),
              normalizeDegrees(defaultRot + 135),
            ];

      for (const allowElevatedZ of [false, true]) {
        for (const avoidDangerous of [true, false]) {
          for (const cand of fineCandidates) {
            const rots =
              cand.tangentRotDeg !== undefined && unit.base.kind === "oval"
                ? [cand.tangentRotDeg, ...fallbackRotTries]
                : fallbackRotTries;
            for (const tryRot of rots) {
              const res = validateDeploymentPlacement(
                draft,
                ruleset,
                descriptor,
                {
                  unitId: unit.id,
                  x: cand.x,
                  y: cand.y,
                  rot: tryRot,
                  useNormalFallback: true,
                }
              );
              if (!res.ok) continue;
              if (!allowElevatedZ && res.z > 0.05) continue;

              const footprint = {
                center: { x: cand.x, y: cand.y },
                rot: res.rot,
                base: unit.base,
              };
              if (
                !isDeploymentFootprintCleanAgainstSunkenTrenches(
                  footprint,
                  res.z,
                  sunkenPieces,
                  unifiedSunkenGroups
                )
              ) {
                continue;
              }
              if (
                avoidDangerous &&
                doesFootprintTouchDangerousTerrain(
                  footprint,
                  draft.terrain,
                  dangerousTag
                )
              ) {
                continue;
              }
              bestSpot = {
                x: cand.x,
                y: cand.y,
                rot: res.rot,
                useNormalFallback: true,
              };
              break;
            }
            if (bestSpot) break;
          }
          if (bestSpot) break;
        }
        if (bestSpot) break;
      }
    }

    if (!bestSpot) break;
    const depRes = deployUnitFromBench(draft, ruleset, descriptor, {
      unitId: unit.id,
      x: bestSpot.x,
      y: bestSpot.y,
      rot: bestSpot.rot,
      useNormalFallback: bestSpot.useNormalFallback,
    });
    if (!depRes.ok) break;
    placed.push(unit.id, ...depRes.coDeployedUnitIds);
  }

  return placed;
}

/* ============================================================================
 * Turn-Start D3 Reinforcements (Rulebook pp. 81, 90)
 * ========================================================================== */

export const REINFORCEMENT_EDGE_CONTACT_TOLERANCE_INCHES = 0.25;
export const REINFORCEMENT_MIN_ENEMY_GAP_INCHES = 8.0;

export function collectAllBoardEdgeSegments(
  state: MatchState
): Array<{ p1: Point2D; p2: Point2D; edge: "south" | "north" | "west" | "east" }> {
  const W = state.board.width;
  const H = state.board.height;
  return [
    { p1: { x: 0, y: 0 }, p2: { x: W, y: 0 }, edge: "south" },
    { p1: { x: 0, y: H }, p2: { x: W, y: H }, edge: "north" },
    { p1: { x: 0, y: 0 }, p2: { x: 0, y: H }, edge: "west" },
    { p1: { x: W, y: 0 }, p2: { x: W, y: H }, edge: "east" },
  ];
}

export function collectDzOuterEdgeSegments(
  state: MatchState,
  side: Side
): Array<{ p1: Point2D; p2: Point2D; edge: "south" | "north" | "west" | "east" }> {
  const W = state.board.width;
  const H = state.board.height;
  const ownDz = state.deploymentZones.find((d) => d.side === side);
  const minX = ownDz ? Math.min(...ownDz.points.map((p) => p.x)) : 0;
  const maxX = ownDz ? Math.max(...ownDz.points.map((p) => p.x)) : W;
  const minY = ownDz
    ? Math.min(...ownDz.points.map((p) => p.y))
    : side === "south"
    ? 0
    : H - 6;
  const maxY = ownDz
    ? Math.max(...ownDz.points.map((p) => p.y))
    : side === "south"
    ? 6
    : H;

  const segs: Array<{
    p1: Point2D;
    p2: Point2D;
    edge: "south" | "north" | "west" | "east";
  }> = [];

  if (minY <= 0.05) {
    segs.push({
      p1: { x: Math.max(0, minX), y: 0 },
      p2: { x: Math.min(W, maxX), y: 0 },
      edge: "south",
    });
  }
  if (maxY >= H - 0.05) {
    segs.push({
      p1: { x: Math.max(0, minX), y: H },
      p2: { x: Math.min(W, maxX), y: H },
      edge: "north",
    });
  }
  if (minX <= 0.05) {
    segs.push({
      p1: { x: 0, y: Math.max(0, minY) },
      p2: { x: 0, y: Math.min(H, maxY) },
      edge: "west",
    });
  }
  if (maxX >= W - 0.05) {
    segs.push({
      p1: { x: W, y: Math.max(0, minY) },
      p2: { x: W, y: Math.min(H, maxY) },
      edge: "east",
    });
  }
  return segs;
}

/**
 * Clamps a candidate reinforcement coordinate flush against the nearest outer
 * battlefield edge belonging to `profile.side`'s Deployment Zone.
 */
export function clampPointToReinforcementEdge(
  state: MatchState,
  profile: UnitProfile,
  candidate: Point2D,
  rotOverride?: number,
  options?: { allFourEdges?: boolean }
): Point2D {
  const rot = normalizeDegrees(
    rotOverride ?? (profile.side === "south" ? 0 : 180)
  );
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  const W = state.board.width;
  const H = state.board.height;
  const allFourEdges = Boolean(options?.allFourEdges);
  const ownDz = allFourEdges
    ? undefined
    : state.deploymentZones.find((d) => d.side === profile.side);
  const dzMinX = ownDz ? Math.min(...ownDz.points.map((p) => p.x)) : 0;
  const dzMaxX = ownDz ? Math.max(...ownDz.points.map((p) => p.x)) : W;
  const dzMinY = allFourEdges
    ? 0
    : ownDz
    ? Math.min(...ownDz.points.map((p) => p.y))
    : profile.side === "south"
    ? 0
    : H - 6;
  const dzMaxY = allFourEdges
    ? H
    : ownDz
    ? Math.max(...ownDz.points.map((p) => p.y))
    : profile.side === "south"
    ? 6
    : H;

  const minLegalX = Math.ceil((Math.max(0, dzMinX) + supX) * 1000) / 1000;
  const maxLegalX = Math.floor((Math.min(W, dzMaxX) - supX) * 1000) / 1000;
  const minLegalY = Math.ceil((Math.max(0, dzMinY) + supY) * 1000) / 1000;
  const maxLegalY = Math.floor((Math.min(H, dzMaxY) - supY) * 1000) / 1000;

  const cx =
    minLegalX <= maxLegalX
      ? Math.max(minLegalX, Math.min(maxLegalX, candidate.x))
      : roundCoord((dzMinX + dzMaxX) * 0.5);
  const cy =
    minLegalY <= maxLegalY
      ? Math.max(minLegalY, Math.min(maxLegalY, candidate.y))
      : roundCoord((dzMinY + dzMaxY) * 0.5);

  const projections: Point2D[] = [];
  const segs = allFourEdges
    ? collectAllBoardEdgeSegments(state)
    : collectDzOuterEdgeSegments(state, profile.side);
  for (const seg of segs) {
    if (seg.edge === "south") projections.push({ x: roundCoord(cx), y: roundCoord(minLegalY) });
    else if (seg.edge === "north") projections.push({ x: roundCoord(cx), y: roundCoord(maxLegalY) });
    else if (seg.edge === "west") projections.push({ x: roundCoord(minLegalX), y: roundCoord(cy) });
    else if (seg.edge === "east") projections.push({ x: roundCoord(maxLegalX), y: roundCoord(cy) });
  }
  if (projections.length === 0) return { x: roundCoord(cx), y: roundCoord(cy) };

  let best = projections[0];
  let bestDist = Math.hypot(best.x - candidate.x, best.y - candidate.y);
  for (let i = 1; i < projections.length; i++) {
    const d = Math.hypot(
      projections[i].x - candidate.x,
      projections[i].y - candidate.y
    );
    if (d < bestDist) {
      bestDist = d;
      best = projections[i];
    }
  }
  return best;
}

export interface ReinforcementRailSegment {
  p1: Point2D;
  p2: Point2D;
  edge: "south" | "north" | "west" | "east";
}

export interface ReinforcementRailAnalysis {
  /** Visual legal emerald segments projected cleanly onto the outer DZ battlefield edge. */
  legalSegments: ReinforcementRailSegment[];
  /** Visual blocked red segments projected cleanly onto the outer DZ battlefield edge. */
  blockedSegments: ReinforcementRailSegment[];
  /** Legal 1D center-point rail segments inset by `r_unit` used for exact cursor clamping. */
  legalCenterSegments: ReinforcementRailSegment[];
  /** Enemy `> 8.0"` exclusion rings whose bubble intersects or approaches within `4.0"` of the active DZ edge. */
  exclusionDiscs: ScenarioCanvasExclusionDisc[];
  hasAnyLegalSpot: boolean;
}

function pointToSegmentDist2D(pt: Point2D, a: Point2D, b: Point2D): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  const t =
    lenSq <= 1e-9
      ? 0
      : Math.max(
          0,
          Math.min(1, ((pt.x - a.x) * abx + (pt.y - a.y) * aby) / lenSq)
        );
  return Math.hypot(pt.x - (a.x + abx * t), pt.y - (a.y + aby * t));
}

function projectPointOntoSegment2D(
  pt: Point2D,
  a: Point2D,
  b: Point2D
): { point: Point2D; t: number; dist: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  const t =
    lenSq <= 1e-9
      ? 0
      : Math.max(
          0,
          Math.min(1, ((pt.x - a.x) * abx + (pt.y - a.y) * aby) / lenSq)
        );
  const px = a.x + abx * t;
  const py = a.y + aby * t;
  return {
    point: { x: roundCoord(px), y: roundCoord(py) },
    t,
    dist: Math.hypot(pt.x - px, pt.y - py),
  };
}

/**
 * Partitions a Reinforcements unit's 1D DZ battlefield-edge placement rail into
 * bright emerald legal intervals vs. dimmed red blocked intervals (Rulebook pp. 81, 90)
 * and collects enemy `> 8.0"` exclusion rings approaching the active DZ edge.
 */
export function computeReinforcementRailAnalysis(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor | null | undefined,
  profile: UnitProfile,
  rotOverride?: number,
  options?: { allFourEdges?: boolean }
): ReinforcementRailAnalysis {
  const rot = normalizeDegrees(
    rotOverride ?? (profile.side === "south" ? 0 : 180)
  );
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  const { rx: uRx, ry: uRy } = getBaseRadiiInches(profile.base);
  const unitR = Math.max(uRx, uRy);
  const W = state.board.width;
  const H = state.board.height;
  const allFourEdges = Boolean(options?.allFourEdges);
  const ownDz = allFourEdges
    ? undefined
    : state.deploymentZones.find((d) => d.side === profile.side);
  const dzMinX = ownDz ? Math.min(...ownDz.points.map((p) => p.x)) : 0;
  const dzMaxX = ownDz ? Math.max(...ownDz.points.map((p) => p.x)) : W;
  const dzMinY = allFourEdges
    ? 0
    : ownDz
    ? Math.min(...ownDz.points.map((p) => p.y))
    : profile.side === "south"
    ? 0
    : H - 6;
  const dzMaxY = allFourEdges
    ? H
    : ownDz
    ? Math.max(...ownDz.points.map((p) => p.y))
    : profile.side === "south"
    ? 6
    : H;

  const minLegalX = Math.ceil((Math.max(0, dzMinX) + supX) * 1000) / 1000;
  const maxLegalX = Math.floor((Math.min(W, dzMaxX) - supX) * 1000) / 1000;
  const minLegalY = Math.ceil((Math.max(0, dzMinY) + supY) * 1000) / 1000;
  const maxLegalY = Math.floor((Math.min(H, dzMaxY) - supY) * 1000) / 1000;

  const outerSegs = allFourEdges
    ? collectAllBoardEdgeSegments(state)
    : collectDzOuterEdgeSegments(state, profile.side);
  const oppSide = oppositeSide(profile.side);

  // Collect enemy >8.0" exclusion discs within 4.0" of any DZ outer edge segment
  const exclusionDiscs: ScenarioCanvasExclusionDisc[] = [];
  const enemyDiscsForRail: Array<{ center: Point2D; blockR: number }> = [];
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const { rx: eRx, ry: eRy } = getBaseRadiiInches(ep.base);
    const enemyR = Math.max(eRx, eRy);
    const visualR = roundCoord(enemyR + REINFORCEMENT_MIN_ENEMY_GAP_INCHES);
    enemyDiscsForRail.push({
      center: { x: eu.x, y: eu.y },
      blockR: enemyR + REINFORCEMENT_MIN_ENEMY_GAP_INCHES + unitR,
    });
    const nearDzEdge = outerSegs.some(
      (s) =>
        pointToSegmentDist2D({ x: eu.x, y: eu.y }, s.p1, s.p2) <=
        visualR + 4.0 + 1e-4
    );
    if (nearDzEdge) {
      exclusionDiscs.push({
        id: `reinforce_8_${ep.id}`,
        center: { x: eu.x, y: eu.y },
        radiusInches: visualR,
        label: `[${ep.code}] >8.0"`,
        sourceCode: ep.code,
        auraInches: REINFORCEMENT_MIN_ENEMY_GAP_INCHES,
        tone: "enemy_proximity",
      });
    }
  }

  const legalSegments: ReinforcementRailSegment[] = [];
  const blockedSegments: ReinforcementRailSegment[] = [];
  const legalCenterSegments: ReinforcementRailSegment[] = [];

  // Precompute static obstacle, deployed unit, and Paranoid state ONCE so 1D rail analysis runs in <2ms at 60fps
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];
  const selfCls = descriptor
    ? descriptor.classifyDeploymentUnit(state, ruleset, profile)
    : { isParanoid: false };

  const deployedUnits: Array<{
    profile: UnitProfile;
    u: NonNullable<MatchState["units"][string]>;
    isEnemy: boolean;
    isParanoid: boolean;
  }> = [];
  for (const sideKey of ["south", "north"] as const) {
    for (const other of state.rosters[sideKey].profiles) {
      if (other.id === profile.id) continue;
      const ou = state.units[other.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      const isEnemy = sideKey === oppSide;
      const isParanoid =
        !isEnemy &&
        Boolean(
          selfCls.isParanoid ||
            descriptor?.classifyDeploymentUnit(state, ruleset, other).isParanoid
        );
      deployedUnits.push({ profile: other, u: ou, isEnemy, isParanoid });
    }
  }

  const isCenterLegal = (pt: Point2D): boolean => {
    const center = { x: roundCoord(pt.x), y: roundCoord(pt.y) };
    if (
      center.x < supX - 1e-3 ||
      center.x > W - supX + 1e-3 ||
      center.y < supY - 1e-3 ||
      center.y > H - supY + 1e-3
    ) {
      return false;
    }
    const fp = { center, rot, base: profile.base };
    if (ownDz && !isBaseWhollyWithinZone(fp, ownDz, state.board)) {
      return false;
    }
    const z = roundCoord(
      getTerrainFloorAtPoint(center, state.terrain, impassableTag)
    );
    for (const piece of state.terrain) {
      if (piece.points.length < 3) continue;
      if (piece.tags.some((t) => infTags.has(t))) continue;
      if (
        piece.undersideZ !== undefined &&
        z + profile.silhouetteHeight <= piece.undersideZ + 1e-4
      ) {
        continue;
      }
      const isImp =
        piece.tags.includes(impassableTag) &&
        doesImpassableOrBarrierBlockAtZ(
          piece,
          z,
          profile.silhouetteHeight,
          impassableTag
        );
      const isBar =
        isNonStandableBarrierPiece(piece) &&
        doesPieceSolidMassOverlapUnitZ(piece, z, profile.silhouetteHeight);
      const isSheer =
        piece.floorZ > z + freeStep + 1e-4 &&
        !piece.tags.some((t) => slopeTags.includes(t)) &&
        !piece.tags.includes("ladder");
      if (!isImp && !isBar && !isSheer) continue;
      if (
        pointInPolygon(center, piece.points) ||
        areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
      ) {
        return false;
      }
    }
    if (!isFootprintCleanAgainstSunkenTrenches(fp, z, state.terrain, trenchTag)) {
      return false;
    }
    for (const d of deployedUnits) {
      const otherFp = {
        center: { x: d.u.x, y: d.u.y },
        rot: d.u.rot,
        base: d.profile.base,
      };
      if (Math.abs(z - d.u.z) < 2.0 && areBasesOverlapping2D(fp, otherFp)) {
        return false;
      }
      if (d.isEnemy || d.isParanoid) {
        const g2 = measureBaseEdgeGap2D(fp, otherFp).gap2D;
        const g3 = measureBaseEdgeGap3D(g2, z, d.u.z);
        if (g3 <= REINFORCEMENT_MIN_ENEMY_GAP_INCHES + 1e-4) {
          return false;
        }
      }
    }
    return true;
  };

  const toOuterEdgePoint = (
    pt: Point2D,
    edge: "south" | "north" | "west" | "east"
  ): Point2D => {
    if (edge === "south") return { x: roundCoord(pt.x), y: 0 };
    if (edge === "north") return { x: roundCoord(pt.x), y: H };
    if (edge === "west") return { x: 0, y: roundCoord(pt.y) };
    return { x: W, y: roundCoord(pt.y) };
  };

  for (const seg of outerSegs) {
    let railP1: Point2D;
    let railP2: Point2D;
    if (seg.edge === "south") {
      if (minLegalX > maxLegalX) continue;
      railP1 = { x: minLegalX, y: minLegalY };
      railP2 = { x: maxLegalX, y: minLegalY };
    } else if (seg.edge === "north") {
      if (minLegalX > maxLegalX) continue;
      railP1 = { x: minLegalX, y: maxLegalY };
      railP2 = { x: maxLegalX, y: maxLegalY };
    } else if (seg.edge === "west") {
      if (minLegalY > maxLegalY) continue;
      railP1 = { x: minLegalX, y: minLegalY };
      railP2 = { x: minLegalX, y: maxLegalY };
    } else {
      if (minLegalY > maxLegalY) continue;
      railP1 = { x: maxLegalX, y: minLegalY };
      railP2 = { x: maxLegalX, y: maxLegalY };
    }

    const dx = railP2.x - railP1.x;
    const dy = railP2.y - railP1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) {
      const ok = isCenterLegal(railP1);
      const outPt = toOuterEdgePoint(railP1, seg.edge);
      if (ok) {
        legalCenterSegments.push({ p1: railP1, p2: railP1, edge: seg.edge });
        legalSegments.push({ p1: outPt, p2: outPt, edge: seg.edge });
      } else {
        blockedSegments.push({ p1: outPt, p2: outPt, edge: seg.edge });
      }
      continue;
    }

    // Build sorted sample parameters: uniform 0.18" grid + exact enemy disc-rail intersections
    const ts: number[] = [0, 1];
    const stepCount = Math.max(8, Math.ceil(len / 0.18));
    for (let i = 1; i < stepCount; i++) {
      ts.push(i / stepCount);
    }
    const ux = dx / len;
    const uy = dy / len;
    for (const ed of enemyDiscsForRail) {
      const fx = railP1.x - ed.center.x;
      const fy = railP1.y - ed.center.y;
      const b = 2 * (fx * ux + fy * uy);
      const c = fx * fx + fy * fy - ed.blockR * ed.blockR;
      const disc = b * b - 4 * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        for (const sDist of [(-b - sq) * 0.5, (-b + sq) * 0.5]) {
          for (const eps of [-0.02, 0.02]) {
            const t = (sDist + eps) / len;
            if (t > 0 && t < 1) ts.push(t);
          }
        }
      }
    }
    ts.sort((a, b) => a - b);

    const uniqueTs: number[] = [ts[0]];
    for (let i = 1; i < ts.length; i++) {
      if (ts[i] - uniqueTs[uniqueTs.length - 1] > 1e-4) {
        uniqueTs.push(ts[i]);
      }
    }

    const ptAt = (t: number): Point2D => ({
      x: roundCoord(railP1.x + dx * t),
      y: roundCoord(railP1.y + dy * t),
    });

    const bisectTransition = (
      tA: number,
      okA: boolean,
      tB: number
    ): number => {
      let lo = tA;
      let hi = tB;
      for (let iter = 0; iter < 6; iter++) {
        const mid = (lo + hi) * 0.5;
        if (isCenterLegal(ptAt(mid)) === okA) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return okA ? lo : hi;
    };

    let runStartT = uniqueTs[0];
    let runOk = isCenterLegal(ptAt(runStartT));
    for (let i = 1; i < uniqueTs.length; i++) {
      const curT = uniqueTs[i];
      const curOk = isCenterLegal(ptAt(curT));
      if (curOk !== runOk) {
        const splitT = bisectTransition(uniqueTs[i - 1], runOk, curT);
        const aPt = ptAt(runStartT);
        const bPt = ptAt(splitT);
        if (runOk) {
          legalCenterSegments.push({ p1: aPt, p2: bPt, edge: seg.edge });
          legalSegments.push({
            p1: toOuterEdgePoint(aPt, seg.edge),
            p2: toOuterEdgePoint(bPt, seg.edge),
            edge: seg.edge,
          });
        } else {
          blockedSegments.push({
            p1: toOuterEdgePoint(aPt, seg.edge),
            p2: toOuterEdgePoint(bPt, seg.edge),
            edge: seg.edge,
          });
        }
        runStartT = splitT;
        runOk = curOk;
      }
    }
    const endA = ptAt(runStartT);
    const endB = ptAt(1);
    if (runOk) {
      legalCenterSegments.push({ p1: endA, p2: endB, edge: seg.edge });
      legalSegments.push({
        p1: toOuterEdgePoint(endA, seg.edge),
        p2: toOuterEdgePoint(endB, seg.edge),
        edge: seg.edge,
      });
    } else {
      blockedSegments.push({
        p1: toOuterEdgePoint(endA, seg.edge),
        p2: toOuterEdgePoint(endB, seg.edge),
        edge: seg.edge,
      });
    }
  }

  return {
    legalSegments,
    blockedSegments,
    legalCenterSegments,
    exclusionDiscs,
    hasAnyLegalSpot: legalCenterSegments.length > 0,
  };
}

export interface ReinforcementCursorClampResult {
  x: number;
  y: number;
  z: number;
  valid: boolean;
  reason: string | null;
  clamped: boolean;
  clampedFromWorld: Point2D | null;
  clampReasonPill: string | null;
  hasLegalSpot: boolean;
}

/**
 * 1D DZ-edge rail collision clamper for Turn-Start Reinforcements (`Rulebook pp. 81, 90`):
 * - Projects non-referee hover/click coordinates onto the nearest strictly valid point inside
 *   a legal emerald interval along the active unit's DZ battlefield-edge rail.
 * - Falls back to an unplaced invalid cursor ONLY if `100%` of the DZ-edge rail has zero legal intervals.
 */
export function clampReinforcementCursorToLegalRail(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor | null | undefined,
  profile: UnitProfile,
  cursorWorld: Point2D,
  opts?: {
    rot?: number;
    refereeOverride?: boolean;
    analysis?: ReinforcementRailAnalysis;
    allFourEdges?: boolean;
  }
): ReinforcementCursorClampResult {
  const rot = normalizeDegrees(
    opts?.rot ?? (profile.side === "south" ? 0 : 180)
  );
  const allFourEdges = Boolean(opts?.allFourEdges);
  const rawRailPt = clampPointToReinforcementEdge(
    state,
    profile,
    cursorWorld,
    rot,
    { allFourEdges }
  );

  if (opts?.refereeOverride) {
    const check = validateReinforcementPlacement(state, ruleset, descriptor, {
      unitId: profile.id,
      x: rawRailPt.x,
      y: rawRailPt.y,
      rot,
      ignoreTurnOrder: true,
      clampFlushToEdge: true,
      allFourEdges,
    });
    return {
      x: check.ok ? check.x : rawRailPt.x,
      y: check.ok ? check.y : rawRailPt.y,
      z: check.ok ? check.z : 0,
      valid: check.ok,
      reason: check.ok ? null : check.reason,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      hasLegalSpot: check.ok,
    };
  }

  const rawCheck = validateReinforcementPlacement(state, ruleset, descriptor, {
    unitId: profile.id,
    x: rawRailPt.x,
    y: rawRailPt.y,
    rot,
    ignoreTurnOrder: true,
    clampFlushToEdge: true,
    allFourEdges,
  });
  if (rawCheck.ok) {
    return {
      x: rawCheck.x,
      y: rawCheck.y,
      z: rawCheck.z,
      valid: true,
      reason: null,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      hasLegalSpot: true,
    };
  }

  const analysis =
    opts?.analysis ??
    computeReinforcementRailAnalysis(state, ruleset, descriptor, profile, rot, {
      allFourEdges,
    });

  if (!analysis.hasAnyLegalSpot || analysis.legalCenterSegments.length === 0) {
    return {
      x: rawRailPt.x,
      y: rawRailPt.y,
      z: 0,
      valid: false,
      reason: rawCheck.reason,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      hasLegalSpot: false,
    };
  }

  let bestLegal: { x: number; y: number; z: number; dist: number } | null = null;
  for (const seg of analysis.legalCenterSegments) {
    const proj = projectPointOntoSegment2D(cursorWorld, seg.p1, seg.p2);
    const segLen = Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y);
    const tryPoints: Point2D[] = [proj.point];
    if (segLen > 0.04) {
      const inwardT = Math.min(0.45, 0.02 / segLen);
      const tSafe = Math.max(inwardT, Math.min(1 - inwardT, proj.t));
      tryPoints.push({
        x: roundCoord(seg.p1.x + (seg.p2.x - seg.p1.x) * tSafe),
        y: roundCoord(seg.p1.y + (seg.p2.y - seg.p1.y) * tSafe),
      });
      tryPoints.push({
        x: roundCoord((seg.p1.x + seg.p2.x) * 0.5),
        y: roundCoord((seg.p1.y + seg.p2.y) * 0.5),
      });
    }
    for (const cand of tryPoints) {
      const dist = Math.hypot(cand.x - cursorWorld.x, cand.y - cursorWorld.y);
      if (bestLegal && dist >= bestLegal.dist - 1e-4) continue;
      const ev = validateReinforcementPlacement(state, ruleset, descriptor, {
        unitId: profile.id,
        x: cand.x,
        y: cand.y,
        rot,
        ignoreTurnOrder: true,
        clampFlushToEdge: true,
        allFourEdges,
      });
      if (ev.ok) {
        bestLegal = { x: ev.x, y: ev.y, z: ev.z, dist };
        break;
      }
    }
  }

  if (!bestLegal) {
    return {
      x: rawRailPt.x,
      y: rawRailPt.y,
      z: 0,
      valid: false,
      reason: rawCheck.reason,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      hasLegalSpot: false,
    };
  }

  // Identify closest blocking enemy model within <= 8.0" of `rawRailPt` for self-explanatory pill text
  const oppSide = oppositeSide(profile.side);
  const rawZ = roundCoord(
    getTerrainFloorAtPoint(
      rawRailPt,
      state.terrain,
      ruleset.movement.impassableTag || "impassable"
    )
  );
  const rawFp = { center: rawRailPt, rot, base: profile.base };
  let blockingEnemyCode: string | null = null;
  let closestEnemyGap = Number.POSITIVE_INFINITY;
  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const g2 = measureBaseEdgeGap2D(rawFp, {
      center: { x: eu.x, y: eu.y },
      rot: eu.rot,
      base: ep.base,
    }).gap2D;
    const g3 = measureBaseEdgeGap3D(g2, rawZ, eu.z);
    if (g3 <= REINFORCEMENT_MIN_ENEMY_GAP_INCHES + 1e-4 && g3 < closestEnemyGap) {
      closestEnemyGap = g3;
      blockingEnemyCode = ep.code;
    }
  }

  return {
    x: bestLegal.x,
    y: bestLegal.y,
    z: bestLegal.z,
    valid: true,
    reason: null,
    clamped: true,
    clampedFromWorld: {
      x: roundCoord(cursorWorld.x),
      y: roundCoord(cursorWorld.y),
    },
    clampReasonPill: blockingEnemyCode
      ? `🛡 Clamped >8.0" from [${blockingEnemyCode}]`
      : "🛡 Clamped to Legal DZ Edge",
    hasLegalSpot: true,
  };
}

export interface ValidateReinforcementPlacementInput {
  unitId: string;
  x: number;
  y: number;
  z?: number;
  rot?: number;
  ignoreTurnOrder?: boolean;
  clampFlushToEdge?: boolean;
  allFourEdges?: boolean;
}

export function validateReinforcementPlacement(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor | null | undefined,
  input: ValidateReinforcementPlacementInput
):
  | { ok: true; x: number; y: number; z: number; rot: number }
  | { ok: false; reason: string } {
  const allFourEdges = Boolean(input.allFourEdges);
  const sc = state.scenarioState;
  const tsr = sc?.turnStartReinforcements;
  if (!allFourEdges && (!sc || sc.phase !== "turn_start_reinforcements" || !tsr)) {
    return {
      ok: false,
      reason: "Match is not in the Turn-Start Reinforcements phase.",
    };
  }

  const profile =
    state.rosters.south.profiles.find((p) => p.id === input.unitId) ??
    state.rosters.north.profiles.find((p) => p.id === input.unitId);
  if (!profile) {
    return { ok: false, reason: "Unit is not in either Force roster." };
  }
  if (state.units[profile.id]) {
    return { ok: false, reason: "Unit is already deployed on the battlefield." };
  }
  if (!allFourEdges) {
    const queued = getQueuedReinforcementIdsForSide(state, profile.side);
    if (!queued.includes(profile.id)) {
      return {
        ok: false,
        reason: "Unit is not in the Reinforcements queue.",
      };
    }
    if (!input.ignoreTurnOrder && tsr) {
      if (tsr.nextSide !== profile.side) {
        return {
          ok: false,
          reason: `It is ${state.rosters[tsr.nextSide].name}'s turn to deploy a Reinforcement.`,
        };
      }
      if (tsr.deployedThisTurn[profile.side] >= tsr.waveLimit) {
        return {
          ok: false,
          reason: `${state.rosters[profile.side].name} has already deployed the Turn ${state.turn} Reinforcement limit (${tsr.waveLimit}).`,
        };
      }
    }
  }

  const rot = normalizeDegrees(
    input.rot ?? (profile.side === "south" ? 0 : 180)
  );
  const rawCenter: Point2D = { x: roundCoord(input.x), y: roundCoord(input.y) };
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  const W = state.board.width;
  const H = state.board.height;

  // Check outer battlefield edge contact within 0.25" tolerance BEFORE optional flush clamp
  const ownDz = allFourEdges
    ? undefined
    : state.deploymentZones.find((d) => d.side === profile.side);
  const edgeSegs = allFourEdges
    ? collectAllBoardEdgeSegments(state)
    : collectDzOuterEdgeSegments(state, profile.side);
  let touchesOuterDzEdge = false;
  for (const seg of edgeSegs) {
    if (
      seg.edge === "south" &&
      rawCenter.y - supY <= REINFORCEMENT_EDGE_CONTACT_TOLERANCE_INCHES + 1e-6 &&
      rawCenter.x >= seg.p1.x - 1e-3 &&
      rawCenter.x <= seg.p2.x + 1e-3
    ) {
      touchesOuterDzEdge = true;
      break;
    }
    if (
      seg.edge === "north" &&
      H - (rawCenter.y + supY) <=
        REINFORCEMENT_EDGE_CONTACT_TOLERANCE_INCHES + 1e-6 &&
      rawCenter.x >= seg.p1.x - 1e-3 &&
      rawCenter.x <= seg.p2.x + 1e-3
    ) {
      touchesOuterDzEdge = true;
      break;
    }
    if (
      seg.edge === "west" &&
      rawCenter.x - supX <= REINFORCEMENT_EDGE_CONTACT_TOLERANCE_INCHES + 1e-6 &&
      rawCenter.y >= seg.p1.y - 1e-3 &&
      rawCenter.y <= seg.p2.y + 1e-3
    ) {
      touchesOuterDzEdge = true;
      break;
    }
    if (
      seg.edge === "east" &&
      W - (rawCenter.x + supX) <=
        REINFORCEMENT_EDGE_CONTACT_TOLERANCE_INCHES + 1e-6 &&
      rawCenter.y >= seg.p1.y - 1e-3 &&
      rawCenter.y <= seg.p2.y + 1e-3
    ) {
      touchesOuterDzEdge = true;
      break;
    }
  }
  if (!touchesOuterDzEdge && !input.clampFlushToEdge) {
    return {
      ok: false,
      reason: allFourEdges
        ? "Unit must arrive in contact with a battlefield edge."
        : "Reinforcement must be deployed touching an outer battlefield edge of your Deployment Zone.",
    };
  }

  const center =
    input.clampFlushToEdge !== false
      ? clampPointToReinforcementEdge(state, profile, rawCenter, rot, {
          allFourEdges,
        })
      : rawCenter;

  if (
    center.x < supX - 1e-3 ||
    center.x > W - supX + 1e-3 ||
    center.y < supY - 1e-3 ||
    center.y > H - supY + 1e-3
  ) {
    return { ok: false, reason: "Base extends outside the battlefield edge." };
  }

  const footprint = { center, rot, base: profile.base };
  if (ownDz && !isBaseWhollyWithinZone(footprint, ownDz, state.board)) {
    return {
      ok: false,
      reason: `Reinforcement must be wholly within ${ownDz.label}.`,
    };
  }

  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const z =
    typeof input.z === "number" && Number.isFinite(input.z)
      ? roundCoord(input.z)
      : roundCoord(getTerrainFloorAtPoint(center, state.terrain, impassableTag));

  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];
  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    if (
      piece.undersideZ !== undefined &&
      z + profile.silhouetteHeight <= piece.undersideZ + 1e-4
    ) {
      continue;
    }
    const isImpassable =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(
        piece,
        z,
        profile.silhouetteHeight,
        impassableTag
      );
    const isBarrier =
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, z, profile.silhouetteHeight);
    const isSheerElevatedWall =
      piece.floorZ > z + freeStep + 1e-4 &&
      !piece.tags.some((t) => slopeTags.includes(t)) &&
      !piece.tags.includes("ladder");
    if (!isImpassable && !isBarrier && !isSheerElevatedWall) continue;
    if (
      pointInPolygon(center, piece.points) ||
      areBaseAndPolygonOverlapping2D(footprint, piece.points, 1e-3)
    ) {
      return {
        ok: false,
        reason: `Cannot deploy Reinforcement inside impassable/solid terrain (${piece.label}).`,
      };
    }
  }

  if (!isFootprintCleanAgainstSunkenTrenches(footprint, z, state.terrain, trenchTag)) {
    return {
      ok: false,
      reason: "Reinforcement base straddles a sunken trench wall.",
    };
  }

  // Non-overlap with deployed models + > 8.0" from all deployed non-OoA enemy models
  const cls = descriptor
    ? descriptor.classifyDeploymentUnit(state, ruleset, profile)
    : { isParanoid: false };
  const oppSide = oppositeSide(profile.side);
  for (const sideKey of ["south", "north"] as const) {
    for (const other of state.rosters[sideKey].profiles) {
      if (other.id === profile.id) continue;
      const ou = state.units[other.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      if (
        Math.abs(z - ou.z) < 2.0 &&
        areBasesOverlapping2D(footprint, {
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: other.base,
        })
      ) {
        return {
          ok: false,
          reason: `Overlaps deployed model [${other.code}].`,
        };
      }
      if (sideKey === oppSide) {
        const gap2D = measureBaseEdgeGap2D(footprint, {
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: other.base,
        }).gap2D;
        const gap3D = measureBaseEdgeGap3D(gap2D, z, ou.z);
        if (!(gap3D > REINFORCEMENT_MIN_ENEMY_GAP_INCHES - 1e-6)) {
          return {
            ok: false,
            reason: `Reinforcement must be >8.0" from enemy [${other.code}] (${gap3D.toFixed(1)}").`,
          };
        }
      } else {
        const otherCls = descriptor
          ? descriptor.classifyDeploymentUnit(state, ruleset, other)
          : { isParanoid: false };
        if (cls.isParanoid || otherCls.isParanoid) {
          const gap2D = measureBaseEdgeGap2D(footprint, {
            center: { x: ou.x, y: ou.y },
            rot: ou.rot,
            base: other.base,
          }).gap2D;
          const gap3D = measureBaseEdgeGap3D(gap2D, z, ou.z);
          if (gap3D <= 8.0 + 1e-4) {
            return {
              ok: false,
              reason: `Paranoid: Cannot deploy within 8.0" of friendly [${other.code}] (${gap3D.toFixed(1)}").`,
            };
          }
        }
      }
    }
  }

  return { ok: true, x: center.x, y: center.y, z, rot };
}

export function findLegalReinforcementSpot(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  profile: UnitProfile,
  opts?: { preferNearPoint?: Point2D | null }
): { x: number; y: number; z: number; rot: number } | null {
  const defaultRot = profile.side === "south" ? 0 : 180;
  const rotTries =
    profile.base.kind === "round"
      ? [defaultRot]
      : [defaultRot, normalizeDegrees(defaultRot + 90)];
  const edgeSegs = collectDzOuterEdgeSegments(state, profile.side);
  const dangerousTag = ruleset.movement.dangerousTag ?? "dangerous";

  for (const step of [0.6, 0.25]) {
    for (const avoidDangerous of [true, false]) {
      let best: {
        x: number;
        y: number;
        z: number;
        rot: number;
        score: number;
      } | null = null;
      for (const tryRot of rotTries) {
        for (const seg of edgeSegs) {
          const segLen = Math.hypot(
            seg.p2.x - seg.p1.x,
            seg.p2.y - seg.p1.y
          );
          const steps = Math.max(2, Math.ceil(segLen / step));
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const rawPt: Point2D = {
              x: seg.p1.x + (seg.p2.x - seg.p1.x) * t,
              y: seg.p1.y + (seg.p2.y - seg.p1.y) * t,
            };
            const clamped = clampPointToReinforcementEdge(
              state,
              profile,
              rawPt,
              tryRot
            );
            const res = validateReinforcementPlacement(
              state,
              ruleset,
              descriptor,
              {
                unitId: profile.id,
                x: clamped.x,
                y: clamped.y,
                rot: tryRot,
                ignoreTurnOrder: true,
                clampFlushToEdge: true,
              }
            );
            if (!res.ok) continue;
            if (
              avoidDangerous &&
              doesFootprintTouchDangerousTerrain(
                { center: { x: res.x, y: res.y }, rot: res.rot, base: profile.base },
                state.terrain,
                dangerousTag
              )
            ) {
              continue;
            }
            let score = 0;
            if (opts?.preferNearPoint) {
              score -= Math.hypot(
                res.x - opts.preferNearPoint.x,
                res.y - opts.preferNearPoint.y
              );
            } else {
              // Favor central rear edge slightly
              score -= Math.abs(res.x - state.board.width * 0.5) * 0.05;
            }
            if (seg.edge === "west" || seg.edge === "east") {
              score += 0.35; // Slight bonus for forward flank entry when clear
            }
            if (!best || score > best.score + 1e-4) {
              best = { x: res.x, y: res.y, z: res.z, rot: res.rot, score };
            }
          }
        }
      }
      if (best) return { x: best.x, y: best.y, z: best.z, rot: best.rot };
    }
  }
  return null;
}

export function listPlaceableReinforcementUnitsForSide(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side
): UnitProfile[] {
  const tsr = state.scenarioState?.turnStartReinforcements;
  if (!tsr || tsr.deployedThisTurn[side] >= tsr.waveLimit) return [];
  const queuedIds = getQueuedReinforcementIdsForSide(state, side);
  const out: UnitProfile[] = [];
  for (const uid of queuedIds) {
    const prof = state.rosters[side].profiles.find((p) => p.id === uid);
    if (!prof) continue;
    if (findLegalReinforcementSpot(state, ruleset, descriptor, prof)) {
      out.push(prof);
    }
  }
  return out;
}

function advanceTurnReinforcementsPointerOrFinish(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  justPlacedBySide: Side | null
): void {
  const sc = draft.scenarioState;
  const tsr = sc?.turnStartReinforcements;
  if (!sc || !tsr) return;

  const candidateFirst: Side = justPlacedBySide
    ? oppositeSide(justPlacedBySide)
    : tsr.nextSide;
  const candidateSecond: Side = oppositeSide(candidateFirst);

  for (const cand of [candidateFirst, candidateSecond]) {
    if (tsr.skippedSides[cand]) continue;
    if (tsr.deployedThisTurn[cand] >= tsr.waveLimit) {
      tsr.skippedSides[cand] = true;
      continue;
    }
    const placeable = listPlaceableReinforcementUnitsForSide(
      draft,
      ruleset,
      descriptor,
      cand
    );
    if (placeable.length > 0) {
      tsr.nextSide = cand;
      draft.activeSide = cand;
      return;
    }
    tsr.skippedSides[cand] = true;
  }

  // Wave complete (both sides reached waveLimit, emptied queue, or had 0 legal >8" edge spots)
  sc.turnStartReinforcements = null;
  if (
    checkImmediateTableWipe(draft, ruleset, descriptor, {
      afterReinforcementsResolved: true,
    })
  ) {
    return;
  }
  sc.phase = "initiative";
  draft.activeSide = sc.initiative?.winnerSide ?? "south";
}

export function beginTurnStartReinforcementsPhase(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  opts?: { manualRollOff?: { south: number; north: number }; manualD3?: number }
): void {
  const sc = draft.scenarioState;
  if (!sc || !hasAnyQueuedReinforcements(draft)) return;

  const rng = nextDeterministicMatchRng(draft, `reinf_t${draft.turn}`);
  let sRoll = opts?.manualRollOff?.south ?? rollD6WithRng(rng);
  let nRoll = opts?.manualRollOff?.north ?? rollD6WithRng(rng);
  while (sRoll === nRoll && !opts?.manualRollOff) {
    sRoll = rollD6WithRng(rng);
    nRoll = rollD6WithRng(rng);
  }
  const winnerSide: Side = sRoll >= nRoll ? "south" : "north";
  const rawD6ForD3 =
    typeof opts?.manualD3 === "number" && opts.manualD3 >= 1 && opts.manualD3 <= 3
      ? opts.manualD3 * 2
      : rollD6WithRng(rng);
  const waveLimit =
    typeof opts?.manualD3 === "number" && opts.manualD3 >= 1 && opts.manualD3 <= 3
      ? Math.round(opts.manualD3)
      : Math.ceil(rawD6ForD3 / 2);

  const rollLogEntry: RollLogEntry = {
    id: makeDeterministicId("roll_reinf", draft.turn, draft.rollLog.length + 1),
    timestamp: Date.now(),
    turn: draft.turn,
    mode: "action",
    actorLabel: `Turn ${draft.turn} Reinforcements Roll-Off (S:${sRoll} vs N:${nRoll} → ${draft.rosters[winnerSide].name} wins, D3 = ${waveLimit})`,
    diceMod: 0,
    armourMod: 0,
    flatMod: 0,
    allDice: [
      { value: sRoll, kept: winnerSide === "south" },
      { value: nRoll, kept: winnerSide === "north" },
      { value: rawD6ForD3, kept: true },
    ],
    keptSum: waveLimit,
    total: waveLimit,
    outcome: "SUCCESS",
    outcomeLabel: `${waveLimit} Model${waveLimit === 1 ? "" : "s"}/Side`,
  };
  draft.rollLog = [rollLogEntry, ...draft.rollLog].slice(0, 30);

  sc.phase = "turn_start_reinforcements";
  sc.turnStartReinforcements = {
    turn: draft.turn,
    rollOff: { south: sRoll, north: nRoll },
    winnerSide,
    waveLimit,
    nextSide: winnerSide,
    deployedThisTurn: { south: 0, north: 0 },
    skippedSides: { south: false, north: false },
  };
  draft.activeSide = winnerSide;

  advanceTurnReinforcementsPointerOrFinish(draft, ruleset, descriptor, null);
}

export interface DeployReinforcementUnitInput {
  unitId: string;
  x: number;
  y: number;
  z?: number;
  rot?: number;
  preferredAmmoBindings?: Record<string, string>;
  useMartyrdomPills?: boolean;
  manualShellShockDie?: number;
}

export function deployReinforcementUnit(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  input: DeployReinforcementUnitInput
): { ok: true; x: number; y: number; z: number } | { ok: false; reason: string } {
  const valid = validateReinforcementPlacement(draft, ruleset, descriptor, {
    ...input,
    clampFlushToEdge: true,
  });
  if (!valid.ok) return valid;

  const profile =
    draft.rosters.south.profiles.find((p) => p.id === input.unitId) ??
    draft.rosters.north.profiles.find((p) => p.id === input.unitId);
  const sc = draft.scenarioState;
  const tsr = sc?.turnStartReinforcements;
  if (!profile || !sc || !tsr) {
    return { ok: false, reason: "Reinforcement state or unit profile missing." };
  }

  instantiateDeployedUnitOnDraft(draft, ruleset, descriptor, profile, {
    x: valid.x,
    y: valid.y,
    z: valid.z,
    rot: valid.rot,
    deployedViaSpecialInfiltrator: false,
    preferredAmmoBindings: input.preferredAmmoBindings,
    useMartyrdomPills: input.useMartyrdomPills,
    manualShellShockDie: input.manualShellShockDie,
  });

  if (sc.reinforcementQueueBySide) {
    sc.reinforcementQueueBySide[profile.side] = sc.reinforcementQueueBySide[
      profile.side
    ].filter((id) => id !== profile.id);
  }
  tsr.deployedThisTurn[profile.side] += 1;

  advanceTurnReinforcementsPointerOrFinish(
    draft,
    ruleset,
    descriptor,
    profile.side
  );
  return { ok: true, x: valid.x, y: valid.y, z: valid.z };
}

export function autoDeployTurnReinforcements(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor
): string[] {
  const placed: string[] = [];
  let safety = 0;
  while (
    draft.scenarioState?.phase === "turn_start_reinforcements" &&
    draft.scenarioState.turnStartReinforcements &&
    safety < 24
  ) {
    safety += 1;
    const side = draft.scenarioState.turnStartReinforcements.nextSide;
    const placeable = listPlaceableReinforcementUnitsForSide(
      draft,
      ruleset,
      descriptor,
      side
    );
    if (placeable.length === 0) {
      advanceTurnReinforcementsPointerOrFinish(draft, ruleset, descriptor, side);
      continue;
    }
    const unit = placeable[0];
    const spot = findLegalReinforcementSpot(draft, ruleset, descriptor, unit);
    if (!spot) {
      advanceTurnReinforcementsPointerOrFinish(draft, ruleset, descriptor, side);
      continue;
    }
    const res = deployReinforcementUnit(draft, ruleset, descriptor, {
      unitId: unit.id,
      x: spot.x,
      y: spot.y,
      z: spot.z,
      rot: spot.rot,
    });
    if (!res.ok) break;
    placed.push(unit.id);
  }
  return placed;
}

/* ============================================================================
 * Initiative Phase, Morphean Mind & Start-of-Turn Tasks
 * ========================================================================== */

export function beginTurnInitiativePhase(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  opts?: { manualTieRoll?: { south: number; north: number } }
): void {
  const sc = draft.scenarioState;
  if (!sc) return;

  if (
    checkImmediateTableWipe(draft, ruleset, descriptor, {
      beforeTurnReinforcements: true,
    })
  ) {
    return;
  }

  const southInit = descriptor.countStandingForInitiative(
    draft,
    ruleset,
    "south"
  );
  const northInit = descriptor.countStandingForInitiative(
    draft,
    ruleset,
    "north"
  );

  let rawWinner: Side;
  let tieBreakRoll: { south: number; north: number } | null = null;

  if (southInit.count < northInit.count) {
    rawWinner = "south";
  } else if (northInit.count < southInit.count) {
    rawWinner = "north";
  } else {
    const rng = createMulberry32(
      (draft.matchConfig?.seed ?? 1) ^ (draft.turn * 0x9e3779)
    );
    let sRoll = opts?.manualTieRoll?.south ?? rollD6WithRng(rng);
    let nRoll = opts?.manualTieRoll?.north ?? rollD6WithRng(rng);
    while (sRoll === nRoll && !opts?.manualTieRoll) {
      sRoll = rollD6WithRng(rng);
      nRoll = rollD6WithRng(rng);
    }
    tieBreakRoll = { south: sRoll, north: nRoll };
    rawWinner = sRoll >= nRoll ? "south" : "north";
  }

  const oppHasModels =
    countOnTableAliveUnitModels(draft, ruleset, oppositeSide(rawWinner)) > 0 ||
    getQueuedReinforcementIdsForSide(draft, oppositeSide(rawWinner)).length > 0;
  const morpheanAvailable =
    oppHasModels &&
    descriptor.canSideUseMorpheanMind(draft, ruleset, rawWinner);

  const tasks = descriptor.collectStartOfTurnTasks(draft, ruleset);

  sc.phase = "initiative";
  sc.sideFirstActivationTaken = { south: false, north: false };
  sc.turnMeleeKillsByUnit = {};
  sc.initiative = {
    turn: draft.turn,
    standingCounts: { south: southInit.count, north: northInit.count },
    tieBreakRoll,
    rawWinnerSide: rawWinner,
    winnerSide: rawWinner,
    morpheanMindAvailable: morpheanAvailable,
    morpheanMindDecided: !morpheanAvailable,
    morpheanMindGivenBySide: null,
    morpheanMindLockedUnitId: null,
    pendingStartOfTurnTasks: tasks,
    decisionMade: false,
    firstActivationSide: null,
  };
  draft.activeSide = rawWinner;

  if (hasAnyQueuedReinforcements(draft)) {
    beginTurnStartReinforcementsPhase(draft, ruleset, descriptor);
  }
}

/**
 * Resolves Sloth's `Morphean Mind` *before* Start-of-Turn tasks and the 1st/2nd activation choice.
 * Giving Initiative makes the opponent the Initiative holder for the rest of the Turn
 * (ordering simultaneous tasks and choosing 1st/2nd activation) and prevents `lockedEnemyUnitId`
 * from being the opponent's first activation this Turn.
 */
export function applyMorpheanMindDecision(
  draft: MatchState,
  ruleset: RulesetConstants,
  decision: { giveInitiative: boolean; lockedEnemyUnitId?: string | null }
): { ok: true } | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  const init = sc?.initiative;
  if (!sc || sc.phase !== "initiative" || !init) {
    return { ok: false, reason: "Not in the Initiative Phase." };
  }
  if (!init.morpheanMindAvailable) {
    return {
      ok: false,
      reason: "Morphean Mind is not available for the Initiative winner.",
    };
  }

  if (!decision.giveInitiative) {
    init.winnerSide = init.rawWinnerSide;
    init.morpheanMindDecided = true;
    init.morpheanMindGivenBySide = null;
    init.morpheanMindLockedUnitId = null;
    draft.activeSide = init.winnerSide;
    return { ok: true };
  }

  const oppSide = oppositeSide(init.rawWinnerSide);
  const targetId = decision.lockedEnemyUnitId ?? "";
  const targetProf = draft.rosters[oppSide].profiles.find(
    (p) => p.id === targetId
  );
  const targetUnit = targetId ? draft.units[targetId] : undefined;
  if (
    !targetProf ||
    !targetUnit ||
    isUnitNonBlocking(targetUnit, ruleset.statusFlags)
  ) {
    return {
      ok: false,
      reason: "Choose an active opposing model on the battlefield to lock.",
    };
  }

  init.winnerSide = oppSide;
  init.morpheanMindDecided = true;
  init.morpheanMindGivenBySide = init.rawWinnerSide;
  init.morpheanMindLockedUnitId = targetId;
  draft.activeSide = oppSide;
  return { ok: true };
}

export function resolveStartOfTurnTask(
  draft: MatchState,
  taskId: string
): void {
  const init = draft.scenarioState?.initiative;
  if (!init) return;
  if (init.morpheanMindAvailable && !init.morpheanMindDecided) {
    init.morpheanMindDecided = true;
  }
  const task = init.pendingStartOfTurnTasks.find((t) => t.id === taskId);
  if (task) {
    task.resolved = true;
  }
}

export function chooseFirstActivationSide(
  draft: MatchState,
  firstSide: Side
): { ok: true } | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  const init = sc?.initiative;
  if (!sc || sc.phase !== "initiative" || !init) {
    return { ok: false, reason: "Not in the Initiative Phase." };
  }
  if (init.morpheanMindAvailable && !init.morpheanMindDecided) {
    init.morpheanMindDecided = true;
  }
  for (const task of init.pendingStartOfTurnTasks) {
    task.resolved = true;
  }
  init.decisionMade = true;
  init.firstActivationSide = firstSide;
  draft.activeSide = firstSide;
  sc.phase = "activation";
  return { ok: true };
}

export function isUnitLockedByMorpheanMind(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): { locked: boolean; reason: string | null } {
  const sc = state.scenarioState;
  const lockedId = sc?.initiative?.morpheanMindLockedUnitId;
  if (!sc || sc.phase !== "activation" || !lockedId || lockedId !== unitId) {
    return { locked: false, reason: null };
  }

  const profile =
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId);
  if (!profile) return { locked: false, reason: null };

  // Has this side already begun/taken its first activation this Turn?
  if (sc.sideFirstActivationTaken?.[profile.side]) {
    return { locked: false, reason: null };
  }

  // Auto-release ONLY if this model is that side's sole unactivated non-OoA model on the battlefield
  let unactivatedOnSide = 0;
  for (const p of state.rosters[profile.side].profiles) {
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    if (!u.flags.includes("activated")) {
      unactivatedOnSide += 1;
    }
  }
  if (unactivatedOnSide <= 1) {
    return { locked: false, reason: null };
  }

  return {
    locked: true,
    reason:
      "Morphean Mind: Cannot be the first model your Warband activates this Turn.",
  };
}

/* ============================================================================
 * Morale Phase & End-of-Turn Objective VP Scoring
 * ========================================================================== */

export function beginMoralePhase(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor
): void {
  const sc = draft.scenarioState;
  if (!sc) return;

  draft.activeActivation = null;
  delete draft.forcedNextActivation;
  delete draft.forcedFirstMoveCompulsion;
  if (checkImmediateTableWipe(draft, ruleset, descriptor)) return;

  const moraleDisabled = descriptor.moraleEnabled === false;
  const sMorale = moraleDisabled
    ? null
    : descriptor.evaluateMorale(draft, ruleset, "south");
  const nMorale = moraleDisabled
    ? null
    : descriptor.evaluateMorale(draft, ruleset, "north");
  const southNeeds = Boolean(sMorale?.requiresMoraleCheck);
  const northNeeds = Boolean(nMorale?.requiresMoraleCheck);
  const bothNeed = southNeeds && northNeeds;

  sc.phase = "morale";
  sc.moralePhase = {
    turn: draft.turn,
    orderFirstSide: bothNeed
      ? null
      : southNeeds
      ? "south"
      : northNeeds
      ? "north"
      : sc.initiative?.winnerSide ?? "south",
    orderDecided: !bothNeed,
    checkedSides: {
      south: !southNeeds,
      north: !northNeeds,
    },
    passedSides: { south: false, north: false },
    turnScored: false,
  };
  const nextAwaiting = getAwaitingSide(draft, ruleset);
  if (nextAwaiting) {
    draft.activeSide = nextAwaiting;
  }
}

export function chooseSimultaneousMoraleOrder(
  draft: MatchState,
  firstSide: Side
): { ok: true } | { ok: false; reason: string } {
  const mp = draft.scenarioState?.moralePhase;
  if (!draft.scenarioState || draft.scenarioState.phase !== "morale" || !mp) {
    return { ok: false, reason: "Not in the Morale Phase." };
  }
  mp.orderFirstSide = firstSide;
  mp.orderDecided = true;
  draft.activeSide = firstSide;
  return { ok: true };
}

export interface ResolveSideMoraleInput {
  side: Side;
  mode:
    | "roll"
    | "manual_dice"
    | "sound_retreat"
    | "great_banner_pass"
    | "great_banner_flee";
  manualDice?: readonly number[];
  fixedDieValues?: readonly number[];
  diceModOverride?: number;
}

export function resolveSideMoraleCheck(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  input: ResolveSideMoraleInput
): {
  ok: true;
  passed: boolean;
  shaken: boolean;
  fled: boolean;
  rollEntry?: RollLogEntry;
} | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  const mp = sc?.moralePhase;
  if (!sc || sc.phase !== "morale" || !mp) {
    return { ok: false, reason: "Not in the Morale Phase." };
  }
  if (descriptor.moraleEnabled === false) {
    return {
      ok: false,
      reason: "To the Death! — Morale Checks and Fleeing are disabled in this scenario.",
    };
  }

  const { side } = input;
  const otherSide = oppositeSide(side);

  // Enforce Initiative-holder simultaneous morale ordering when both sides must roll
  if (
    !mp.orderDecided &&
    !mp.checkedSides.south &&
    !mp.checkedSides.north
  ) {
    mp.orderFirstSide = side;
    mp.orderDecided = true;
  } else if (
    mp.orderDecided &&
    mp.orderFirstSide === otherSide &&
    !mp.checkedSides[otherSide]
  ) {
    return {
      ok: false,
      reason: `${draft.rosters[otherSide].name} must resolve their Morale Check first (ordered by Initiative holder).`,
    };
  }

  const info = descriptor.evaluateMorale(draft, ruleset, side);
  if (!draft.sideState) {
    draft.sideState = {
      south: { shaken: false },
      north: { shaken: false },
    };
  }
  const sideSt = draft.sideState[side];

  if (input.mode === "sound_retreat") {
    sideSt.fled = true;
    sideSt.moraleCheckedTurn = draft.turn;
    mp.checkedSides[side] = true;
    convertStowedUnitsToOoAOnMatchEnd(draft);
    descriptor.onEarlyGameOver?.(draft, ruleset);
    syncDeedsVp(draft, ruleset, descriptor);
    sc.phase = "game_over";
    sc.winner = {
      side: otherSide,
      reason: "opponent_retreated",
      summary: `${draft.rosters[otherSide].name} wins — ${draft.rosters[side].name} sounded the retreat!`,
    };
    return { ok: true, passed: false, shaken: sideSt.shaken, fled: true };
  }

  if (input.mode === "great_banner_pass") {
    if (!info.hasGreatBanner) {
      return {
        ok: false,
        reason: "No Great Banner of New Antioch on the battlefield.",
      };
    }
    sideSt.shaken = false;
    sideSt.moraleCheckedTurn = draft.turn;
    mp.checkedSides[side] = true;
    mp.passedSides[side] = true;
    descriptor.onMoralePassed?.(draft, ruleset, side);
    syncDeedsVp(draft, ruleset);
    return { ok: true, passed: true, shaken: false, fled: false };
  }

  if (input.mode === "great_banner_flee") {
    if (!info.hasGreatBanner) {
      return {
        ok: false,
        reason: "No Great Banner of New Antioch on the battlefield.",
      };
    }
    sideSt.fled = true;
    sideSt.moraleCheckedTurn = draft.turn;
    mp.checkedSides[side] = true;
    convertStowedUnitsToOoAOnMatchEnd(draft);
    descriptor.onEarlyGameOver?.(draft, ruleset);
    syncDeedsVp(draft, ruleset, descriptor);
    sc.phase = "game_over";
    sc.winner = {
      side: otherSide,
      reason: "opponent_fled",
      summary: `${draft.rosters[otherSide].name} wins — ${draft.rosters[side].name} chose to flee under Rally to the Flag!`,
    };
    return { ok: true, passed: false, shaken: sideSt.shaken, fled: true };
  }

  if (info.hasProudDefiance) {
    mp.checkedSides[side] = true;
    return { ok: true, passed: true, shaken: false, fled: false };
  }

  const diceMod =
    typeof input.diceModOverride === "number"
      ? Math.round(input.diceModOverride)
      : info.diceMod;
  const poolDesc = describeDicePool("action", diceMod);

  let rollEntry: RollLogEntry;
  if (input.mode === "manual_dice") {
    const rawFaces = (input.manualDice ?? []).map((v) => Math.round(v));
    if (
      rawFaces.length !== poolDesc.poolSize ||
      rawFaces.some((f) => f < 1 || f > 6)
    ) {
      return {
        ok: false,
        reason: `Provide exactly ${poolDesc.poolSize} physical D6 value(s) between 1 and 6.`,
      };
    }
    const indexed = rawFaces.map((value, idx) => ({ value, idx }));
    const sorted = [...indexed].sort((a, b) =>
      poolDesc.keepDirection === "highest"
        ? b.value - a.value || a.idx - b.idx
        : a.value - b.value || a.idx - b.idx
    );
    const keptSet = new Set(
      sorted.slice(0, poolDesc.keepCount).map((item) => item.idx)
    );
    const allDice: RolledDie[] = indexed.map((item) => ({
      value: item.value,
      kept: keptSet.has(item.idx),
    }));
    const keptSum = allDice
      .filter((d) => d.kept)
      .reduce((acc, d) => acc + d.value, 0);
    const classified = classifyActionTotal(keptSum, ruleset.dice);
    rollEntry = {
      id: makeDeterministicId("roll_mor", draft.turn, draft.rollLog.length + 1),
      timestamp: Date.now(),
      turn: draft.turn,
      mode: "action",
      actorLabel: `${draft.rosters[side].name} (Morale Check — Physical Dice)`,
      diceMod,
      armourMod: 0,
      flatMod: 0,
      allDice,
      keptSum,
      total: keptSum,
      outcome: classified.outcome,
      outcomeLabel: classified.outcomeLabel,
    };
  } else {
    const rng = createMulberry32(
      (draft.matchConfig?.seed ?? 1) ^
        hashSeedInput(`morale_${side}_t${draft.turn}_${draft.rollLog.length}`)
    );
    rollEntry = rollDicePool({
      rulesetDice: ruleset.dice,
      mode: "action",
      diceMod,
      fixedDieValues: input.fixedDieValues,
      turn: draft.turn,
      actorLabel: `${draft.rosters[side].name} (Morale Check)`,
      rng,
    });
  }

  draft.rollLog = [rollEntry, ...draft.rollLog].slice(0, 30);
  const passed = rollEntry.outcome !== "FAIL";
  const wasShaken = Boolean(sideSt.shaken);
  sideSt.moraleCheckedTurn = draft.turn;
  mp.checkedSides[side] = true;

  if (passed) {
    sideSt.shaken = false;
    mp.passedSides[side] = true;
    descriptor.onMoralePassed?.(draft, ruleset, side);
    syncDeedsVp(draft, ruleset);
    const nextAw = getAwaitingSide(draft, ruleset);
    if (nextAw) draft.activeSide = nextAw;
    return {
      ok: true,
      passed: true,
      shaken: false,
      fled: false,
      rollEntry,
    };
  }

  // Failed Morale Check
  if (wasShaken) {
    sideSt.fled = true;
    convertStowedUnitsToOoAOnMatchEnd(draft);
    descriptor.onEarlyGameOver?.(draft, ruleset);
    syncDeedsVp(draft, ruleset, descriptor);
    sc.phase = "game_over";
    sc.winner = {
      side: otherSide,
      reason: "opponent_fled",
      summary: `${draft.rosters[otherSide].name} wins immediately — ${draft.rosters[side].name} failed a Morale Check while Shaken and fled the battlefield!`,
    };
    return {
      ok: true,
      passed: false,
      shaken: true,
      fled: true,
      rollEntry,
    };
  }

  sideSt.shaken = true;
  const nextAwShaken = getAwaitingSide(draft, ruleset);
  if (nextAwShaken) draft.activeSide = nextAwShaken;
  return {
    ok: true,
    passed: false,
    shaken: true,
    fled: false,
    rollEntry,
  };
}

/**
 * Advances a Proving Ground bench to the next Turn, resetting per-turn activation flags/counters
 * and keeping `phase === "activation"` indefinitely (no Turn-4 `game_over` lock).
 */
export function advanceProvingGroundTurn(
  draft: MatchState
): { ok: true; turn: number } | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  if (!draft.matchConfig?.provingGround || !sc) {
    return { ok: false, reason: "Not in a Proving Ground match." };
  }
  draft.turn = Math.max(1, draft.turn + 1);
  draft.activeActivation = null;
  draft.pendingReaction = null;
  delete draft.forcedNextActivation;
  delete draft.forcedFirstMoveCompulsion;
  for (const u of Object.values(draft.units)) {
    u.flags = u.flags.filter(
      (f) =>
        f !== "activated" &&
        f !== "deferred" &&
        !f.startsWith("forbid_attack_target:")
    );
  }
  sc.phase = "activation";
  if (sc.sideFirstActivationTaken) {
    sc.sideFirstActivationTaken = { south: false, north: false };
  }
  sc.turnMeleeKillsByUnit = {};
  return { ok: true, turn: draft.turn };
}

export function scoreTurnObjectivesAndAdvance(
  draft: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor
): {
  ok: true;
  awardedVp: { south: number; north: number };
  gameEnded: boolean;
} | { ok: false; reason: string } {
  const sc = draft.scenarioState;
  const mp = sc?.moralePhase;
  if (!sc || sc.phase !== "morale" || !mp) {
    return { ok: false, reason: "Not in the Morale Phase." };
  }
  if (!mp.checkedSides.south || !mp.checkedSides.north) {
    return {
      ok: false,
      reason: "Resolve all required Morale Checks before End-of-Turn VP scoring.",
    };
  }

  const turnScoring = descriptor.evaluateTurnEndScoring
    ? descriptor.evaluateTurnEndScoring(draft, ruleset)
    : (() => {
        const objs = descriptor.evaluateObjectives(draft, ruleset);
        let sVp = 0;
        let nVp = 0;
        const sIds: string[] = [];
        const nIds: string[] = [];
        for (const obj of objs) {
          if (obj.controlledBy === "south") {
            sVp += obj.vpValue;
            sIds.push(obj.objectiveId);
          } else if (obj.controlledBy === "north") {
            nVp += obj.vpValue;
            nIds.push(obj.objectiveId);
          }
        }
        return {
          southVp: sVp,
          northVp: nVp,
          controlledObjectiveIds: { south: sIds, north: nIds },
          objectives: objs,
        };
      })();

  const southAward = turnScoring.southVp;
  const northAward = turnScoring.northVp;
  const southObjIds = turnScoring.controlledObjectiveIds.south;
  const northObjIds = turnScoring.controlledObjectiveIds.north;

  for (const obj of turnScoring.objectives) {
    const marker = draft.scenarioMarkers.find(
      (m) => m.id === obj.objectiveId || m.label === obj.label
    );
    if (marker) {
      marker.controlledBy =
        obj.controlledBy === "south" || obj.controlledBy === "north"
          ? obj.controlledBy
          : "neutral";
    }
  }

  draft.vp.south += southAward;
  draft.vp.north += northAward;
  mp.turnScored = true;
  sc.turnHistory.push({
    turn: draft.turn,
    objectiveVpAwarded: { south: southAward, north: northAward },
    controlledObjectiveIds: { south: southObjIds, north: northObjIds },
  });

  syncDeedsVp(draft, ruleset, descriptor);

  if (draft.matchConfig?.provingGround) {
    advanceProvingGroundTurn(draft);
    return {
      ok: true,
      awardedVp: { south: southAward, north: northAward },
      gameEnded: false,
    };
  }

  if (draft.turn >= draft.maxTurns) {
    // Convert any still-stowed off-board units to Out of Action BEFORE End-of-Game scoring
    convertStowedUnitsToOoAOnMatchEnd(draft);
    // Score final-turn VPs FIRST (already added above), then End-of-Game VPs (Rulebook p. 78)
    const endBonus = descriptor.evaluateEndOfGameBonusVp?.(draft, ruleset);
    if (endBonus) {
      draft.vp.south += endBonus.southBonus;
      draft.vp.north += endBonus.northBonus;
    }
    syncDeedsVp(draft, ruleset, descriptor);

    const southTotal = draft.vp.south + draft.deedsVp.south;
    const northTotal = draft.vp.north + draft.deedsVp.north;
    sc.phase = "game_over";
    if (southTotal > northTotal) {
      sc.winner = {
        side: "south",
        reason: "vp",
        summary: `${draft.rosters.south.name} wins ${southTotal} VP to ${northTotal} VP (${draft.vp.south} Scenario + ${draft.deedsVp.south} Deeds vs ${draft.vp.north} Scenario + ${draft.deedsVp.north} Deeds)!`,
      };
    } else if (northTotal > southTotal) {
      sc.winner = {
        side: "north",
        reason: "vp",
        summary: `${draft.rosters.north.name} wins ${northTotal} VP to ${southTotal} VP (${draft.vp.north} Scenario + ${draft.deedsVp.north} Deeds vs ${draft.vp.south} Scenario + ${draft.deedsVp.south} Deeds)!`,
      };
    } else {
      sc.winner = {
        side: "draw",
        reason: "vp",
        summary: `Draw at ${southTotal} VP — ${northTotal} VP after ${draft.maxTurns} Turns!`,
      };
    }
    return {
      ok: true,
      awardedVp: { south: southAward, north: northAward },
      gameEnded: true,
    };
  }

  // Advance to next Turn
  descriptor.onTurnEnded?.(draft, ruleset, draft.turn);
  draft.turn += 1;
  draft.activeActivation = null;
  delete draft.forcedNextActivation;
  delete draft.forcedFirstMoveCompulsion;
  for (const u of Object.values(draft.units)) {
    u.flags = u.flags.filter(
      (f) =>
        f !== "activated" &&
        f !== "deferred" &&
        !f.startsWith("forbid_attack_target:")
    );
  }
  beginTurnInitiativePhase(draft, ruleset, descriptor);
  return {
    ok: true,
    awardedVp: { south: southAward, north: northAward },
    gameEnded: false,
  };
}

/* ============================================================================
 * Rules-Agnostic Canvas Scenario Overlay Builder
 * ========================================================================== */

export function buildScenarioCanvasOverlaySpec(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor | null,
  pickMode: MatchState extends never ? never : import("./types").CanvasPickMode,
  cursorWorld: Point2D | null,
  opts?: {
    hoveredDeployUnitId?: string | null;
    selectedUnitId?: string | null;
    highlightedObjectiveId?: string | null;
    unitHighlights?: import("./types").ScenarioCanvasUnitHighlight[];
    objectiveHighlightBadges?: Readonly<
      Record<string, { badgeNote: string; highlighted: boolean }>
    >;
    stagedReinforcementGhost?: {
      unitId: string;
      x: number;
      y: number;
      z: number;
      rot: number;
    } | null;
    refereeOverride?: boolean;
  }
): ScenarioCanvasOverlaySpec | null {
  const sc = state.scenarioState;
  if (!sc || !descriptor) return null;
  const isReferee = Boolean(
    opts?.refereeOverride ?? state.activeActivation?.refereeOverride
  );

  const findProfile = (uid: string | null | undefined): UnitProfile | undefined => {
    if (!uid) return undefined;
    return (
      state.rosters.south.profiles.find((p) => p.id === uid) ??
      state.rosters.north.profiles.find((p) => p.id === uid)
    );
  };

  const guideLines: ScenarioCanvasOverlaySpec["guideLines"] = [];
  const exclusionDiscs: ScenarioCanvasExclusionDisc[] = [];
  let legalPlacementZone: ScenarioCanvasLegalZoneSpec | null = null;

  if (sc.phase === "deployment" && sc.deployment) {
    const band = sc.deployment.infiltratorBandInches;
    let focusInfiltratorProfile: UnitProfile | null = null;
    const focusUnitIds = [
      pickMode?.kind === "deploy_unit" ? pickMode.unitId : null,
      opts?.hoveredDeployUnitId ?? null,
      opts?.selectedUnitId ?? null,
    ];
    const showBandForSide = new Set<Side>();
    if (sc.deployment.wave === "infiltrator") {
      showBandForSide.add(sc.deployment.nextSide);
    }
    for (const uid of focusUnitIds) {
      const prof = findProfile(uid);
      if (!prof) continue;
      const isArmedOrHovered =
        uid === (pickMode?.kind === "deploy_unit" ? pickMode.unitId : null) ||
        uid === opts?.hoveredDeployUnitId;
      if (!isArmedOrHovered && state.units[prof.id]) continue;
      const cls = descriptor.classifyDeploymentUnit(state, ruleset, prof);
      if (cls.isInfiltrator) {
        showBandForSide.add(prof.side);
        if (!focusInfiltratorProfile) focusInfiltratorProfile = prof;
      }
    }

    if (band > 0) {
      for (const dz of state.deploymentZones) {
        if (!showBandForSide.has(dz.side)) continue;
        const minY = Math.min(...dz.points.map((p) => p.y));
        const maxY = Math.max(...dz.points.map((p) => p.y));
        const guideY = dz.side === "south" ? maxY + band : minY - band;
        if (guideY > 0.5 && guideY < state.board.height - 0.5) {
          guideLines.push({
            p1: { x: 0, y: roundCoord(guideY) },
            p2: { x: state.board.width, y: roundCoord(guideY) },
            side: dz.side,
            label: `${
              dz.side === "south" ? "▼ SOUTH" : "▲ NORTH"
            } +${band.toFixed(0)}" INFILTRATOR DZ`,
          });
        }
      }
    }

    // Collect active anti-Infiltrator & Stage-2 proximity/buffer discs whenever an Infiltrator is in focus
    if (focusInfiltratorProfile && descriptor.collectInfiltratorExclusionDiscs) {
      const useNormalFallback =
        sc.deployment.infiltratorMode === "normal" ||
        sc.deployment.wave === "standard";
      const discs = descriptor.collectInfiltratorExclusionDiscs(
        state,
        ruleset,
        focusInfiltratorProfile,
        {
          infiltratorMode: sc.deployment.infiltratorMode,
          useNormalFallback,
        }
      );
      exclusionDiscs.push(...discs);
    }
  }

  let deployGhost: ScenarioCanvasOverlaySpec["deployGhost"] = null;
  if (
    sc.phase === "deployment" &&
    pickMode?.kind === "deploy_unit" &&
    cursorWorld
  ) {
    const profile = findProfile(pickMode.unitId);
    if (profile) {
      const cls = descriptor.classifyDeploymentUnit(state, ruleset, profile);
      const useNormalFallback =
        sc.deployment?.infiltratorMode === "normal" ||
        sc.deployment?.wave === "standard";
      const rot = profile.side === "south" ? 0 : 180;
      const allowAnywhereOnBoard =
        cls.isInfiltrator &&
        sc.deployment?.infiltratorMode === "special" &&
        sc.deployment?.wave === "infiltrator";

      let clampedWorld: Point2D;
      let clampedFromWorld: Point2D | null = null;
      let clampReasonPill: string | null = null;

      if (
        cls.isInfiltrator &&
        !isReferee &&
        descriptor.clampInfiltratorInteractivePose
      ) {
        const res = descriptor.clampInfiltratorInteractivePose(
          state,
          ruleset,
          profile,
          cursorWorld,
          {
            rot,
            infiltratorMode: sc.deployment?.infiltratorMode,
            infiltratorBandInches: sc.deployment?.infiltratorBandInches ?? 6,
            useNormalFallback,
            refereeOverride: isReferee,
          }
        );
        clampedWorld = { x: res.x, y: res.y };
        clampedFromWorld = res.clamped ? res.clampedFromWorld : null;
        clampReasonPill = res.clamped ? res.clampReasonPill : null;
      } else {
        clampedWorld = clampPointToDeploymentBounds(
          state,
          profile,
          cursorWorld,
          {
            rot,
            allowInfiltratorBand: cls.isInfiltrator && useNormalFallback,
            infiltratorBandInches: sc.deployment?.infiltratorBandInches ?? 6,
            allowAnywhereOnBoard,
            refereeOverride: isReferee,
          }
        );
      }

      const check = validateDeploymentPlacement(state, ruleset, descriptor, {
        unitId: profile.id,
        x: clampedWorld.x,
        y: clampedWorld.y,
        rot,
        useNormalFallback,
      });
      const impassableTag = ruleset.movement.impassableTag || "impassable";
      const candZ = check.ok
        ? check.z
        : roundCoord(
            getTerrainFloorAtPoint(clampedWorld, state.terrain, impassableTag)
          );
      const willBeDugIn =
        cls.seedDugInOnOpen &&
        descriptor.isPointOnOpenTerrainForDugIn(
          state,
          ruleset,
          profile,
          clampedWorld,
          rot,
          candZ
        );

      let dzRimContact: NonNullable<
        ScenarioCanvasOverlaySpec["deployGhost"]
      >["dzRimContact"] = null;
      const ownDz = state.deploymentZones.find((d) => d.side === profile.side);
      if (ownDz && ownDz.points.length >= 3) {
        const minDzY = Math.min(...ownDz.points.map((p) => p.y));
        const maxDzY = Math.max(...ownDz.points.map((p) => p.y));
        const band =
          cls.isInfiltrator && useNormalFallback
            ? sc.deployment?.infiltratorBandInches ?? 6
            : 0;
        const boundaryY =
          profile.side === "south" ? maxDzY + band : minDzY - band;
        const supY = baseSupportRadiusInWorldDir(rot, profile.base, {
          x: 0,
          y: 1,
        });
        const rimGap =
          profile.side === "south"
            ? boundaryY - (clampedWorld.y + supY)
            : clampedWorld.y - supY - boundaryY;
        dzRimContact = {
          boundaryPoint: {
            x: roundCoord(
              Math.max(0, Math.min(state.board.width, clampedWorld.x))
            ),
            y: roundCoord(boundaryY),
          },
          gapInches: roundCoord(Math.max(0, rimGap)),
          bandLabel:
            band > 0 ? `+${band.toFixed(0)}" INFIL LINE` : "DZ LINE",
        };
      }

      deployGhost = {
        unitId: profile.id,
        center: { x: clampedWorld.x, y: clampedWorld.y },
        z: candZ,
        rot,
        base: profile.base,
        side: profile.side,
        code: profile.code,
        valid: check.ok,
        reason: check.ok ? null : check.reason,
        deployTier: check.ok ? check.deployTier : "illegal",
        statusPillText: check.statusPillText ?? null,
        isInfiltrator: cls.isInfiltrator,
        willBeDugIn,
        clampedFromWorld,
        clampReasonPill,
        dzRimContact: allowAnywhereOnBoard ? null : dzRimContact,
      };
    }
  }

  let preDeployMarkerGhost: ScenarioCanvasOverlaySpec["preDeployMarkerGhost"] =
    null;
  if (sc.phase === "pre_deploy_markers" && sc.preDeployMarkers) {
    const activeMarkerSide =
      pickMode?.kind === "place_scenario_marker"
        ? pickMode.side
        : sc.preDeployMarkers.nextSide;
    const zoneData = descriptor.getPreDeployMarkerOverlayZone?.(
      state,
      ruleset,
      activeMarkerSide
    );
    if (zoneData) {
      legalPlacementZone = zoneData.legalZone;
      exclusionDiscs.push(...zoneData.exclusionDiscs);
    }
    if (pickMode?.kind === "place_scenario_marker" && cursorWorld) {
      if (descriptor.clampPreDeployMarkerCursor) {
        const clamped = descriptor.clampPreDeployMarkerCursor(
          state,
          ruleset,
          pickMode.side,
          cursorWorld,
          { refereeOverride: isReferee }
        );
        preDeployMarkerGhost = {
          center: clamped.point,
          z: clamped.z,
          radiusInches: pickMode.radiusInches,
          label: pickMode.label,
          valid: clamped.valid,
          reason: clamped.reason ?? null,
          clampedFromWorld: clamped.clamped ? clamped.clampedFromWorld : null,
          clampReasonPill: clamped.clamped ? clamped.clampReasonPill : null,
          statusPillText: clamped.statusPillText ?? null,
        };
      } else {
        const cleanPt = {
          x: roundCoord(cursorWorld.x),
          y: roundCoord(cursorWorld.y),
        };
        const valid = descriptor.validatePreDeployMarkerPlacement?.(
          state,
          ruleset,
          pickMode.side,
          cleanPt
        ) ?? { ok: true as const, z: 0 };
        preDeployMarkerGhost = {
          center: cleanPt,
          z: valid.ok ? valid.z : 0,
          radiusInches: pickMode.radiusInches,
          label: pickMode.label,
          valid: valid.ok,
          reason: valid.ok ? null : valid.reason,
        };
      }
    }
  }

  const reinforcementEdgeBands: NonNullable<
    ScenarioCanvasOverlaySpec["reinforcementEdgeBands"]
  > = [];
  if (sc.phase === "turn_start_reinforcements" && sc.turnStartReinforcements) {
    const side = sc.turnStartReinforcements.nextSide;
    const segs = collectDzOuterEdgeSegments(state, side);
    const activeReinforceProfile =
      (pickMode?.kind === "deploy_reinforcement"
        ? findProfile(pickMode.unitId)
        : undefined) ??
      listPlaceableReinforcementUnitsForSide(state, ruleset, descriptor, side)[0] ??
      null;

    const railAnalysis = activeReinforceProfile
      ? computeReinforcementRailAnalysis(
          state,
          ruleset,
          descriptor,
          activeReinforceProfile
        )
      : null;

    if (railAnalysis) {
      exclusionDiscs.push(...railAnalysis.exclusionDiscs);
    }

    if (segs.length > 0) {
      reinforcementEdgeBands.push({
        side,
        segments: segs.map((s) => ({ p1: s.p1, p2: s.p2 })),
        ...(railAnalysis
          ? {
              legalSegments: railAnalysis.legalSegments.map((s) => ({
                p1: s.p1,
                p2: s.p2,
              })),
              blockedSegments: railAnalysis.blockedSegments.map((s) => ({
                p1: s.p1,
                p2: s.p2,
              })),
            }
          : {}),
      });
    }

    if (pickMode?.kind === "deploy_reinforcement") {
      const profile = findProfile(pickMode.unitId);
      const staged =
        opts?.stagedReinforcementGhost &&
        opts.stagedReinforcementGhost.unitId === pickMode.unitId
          ? opts.stagedReinforcementGhost
          : null;
      if (profile && staged) {
        deployGhost = {
          unitId: profile.id,
          center: { x: staged.x, y: staged.y },
          z: staged.z,
          rot: staged.rot,
          base: profile.base,
          side: profile.side,
          code: profile.code,
          valid: true,
          isStaged: true,
          reason: null,
          statusPillText: `✓ Staged [${profile.code}] — Click Ghost / Enter to Confirm`,
        };
      } else if (profile && cursorWorld) {
        const rot = profile.side === "south" ? 0 : 180;
        const clampedRes = clampReinforcementCursorToLegalRail(
          state,
          ruleset,
          descriptor,
          profile,
          cursorWorld,
          {
            rot,
            refereeOverride: isReferee,
            analysis:
              railAnalysis && activeReinforceProfile?.id === profile.id
                ? railAnalysis
                : undefined,
          }
        );
        deployGhost = {
          unitId: profile.id,
          center: { x: clampedRes.x, y: clampedRes.y },
          z: clampedRes.z,
          rot,
          base: profile.base,
          side: profile.side,
          code: profile.code,
          valid: clampedRes.valid,
          reason: clampedRes.valid ? null : clampedRes.reason,
          clampedFromWorld: clampedRes.clamped
            ? clampedRes.clampedFromWorld
            : null,
          clampReasonPill: clampedRes.clamped
            ? clampedRes.clampReasonPill
            : null,
          statusPillText: clampedRes.valid
            ? `✓ Reinforce [${profile.code}] (Edge, >8")`
            : `✗ ${clampedRes.reason ?? "No legal DZ edge slot"}`,
        };
      }
    }
  } else {
    const topInt =
      state.interruptStack && state.interruptStack.length > 0
        ? state.interruptStack[state.interruptStack.length - 1]
        : null;
    if (topInt?.evadeSpec?.edgeArrival) {
      const arrivalProfile = findProfile(topInt.evadeSpec.evadeUnitId);
      if (arrivalProfile) {
        const segs = collectAllBoardEdgeSegments(state);
        const railAnalysis = computeReinforcementRailAnalysis(
          state,
          ruleset,
          descriptor,
          arrivalProfile,
          undefined,
          { allFourEdges: true }
        );
        exclusionDiscs.push(...railAnalysis.exclusionDiscs);
        reinforcementEdgeBands.push({
          side: arrivalProfile.side,
          segments: segs.map((s) => ({ p1: s.p1, p2: s.p2 })),
          legalSegments: railAnalysis.legalSegments.map((s) => ({
            p1: s.p1,
            p2: s.p2,
          })),
          blockedSegments: railAnalysis.blockedSegments.map((s) => ({
            p1: s.p1,
            p2: s.p2,
          })),
        });
      }
    }
  }

  const evaluatedObjs = descriptor.evaluateObjectives(state, ruleset);
  const objectives: ScenarioCanvasOverlaySpec["objectives"] = evaluatedObjs.map(
    (obj) => {
      const extHighlight = opts?.objectiveHighlightBadges?.[obj.objectiveId];
      const isDirectHover = opts?.highlightedObjectiveId === obj.objectiveId;
      const highlighted = Boolean(isDirectHover || extHighlight?.highlighted);
      const badgeNote = isDirectHover
        ? extHighlight?.badgeNote ?? "★ PRIORITY"
        : extHighlight?.badgeNote;
      return {
        objectiveId: obj.objectiveId,
        center: obj.center,
        radiusInches: obj.radiusInches,
        ...(obj.footprintPolygons
          ? { footprintPolygons: obj.footprintPolygons }
          : {}),
        controlledBy: obj.controlledBy,
        southCount: obj.southUnitIds.length,
        northCount: obj.northUnitIds.length,
        label: obj.label,
        ...(obj.maxTopZ !== undefined ? { maxTopZ: obj.maxTopZ } : {}),
        ...(highlighted ? { highlighted: true } : {}),
        ...(badgeNote ? { badgeNote } : {}),
      };
    }
  );

  return {
    guideLines,
    deployGhost,
    preDeployMarkerGhost,
    reinforcementEdgeBands,
    exclusionDiscs,
    legalPlacementZone,
    ...(opts?.unitHighlights && opts.unitHighlights.length > 0
      ? { unitHighlights: opts.unitHighlights }
      : {}),
    objectives,
  };
}
