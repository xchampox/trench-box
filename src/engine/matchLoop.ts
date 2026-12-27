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
  computeLoS25D,
  distanceToPolygonEdges,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  getBaseRadiiInches,
  getTerrainFloorAtPoint,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  mmToInches,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
  sampleBasePerimeter,
} from "./geometry";
import type { ScenarioEngineLifecycleHooks } from "./state";
import type {
  BaseShape,
  BattlefieldArchetypeId,
  DeploymentZone,
  GloriousDeedDef,
  InfiltratorDeploymentMode,
  MatchConfig,
  MatchState,
  Point2D,
  RolledDie,
  RollLogEntry,
  RulesetConstants,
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
    case "deployment":
      return sc.deployment?.nextSide ?? "south";
    case "post_deploy_secret": {
      const pds = sc.postDeploySecret;
      if (!pds) return "south";
      if (!pds.completedSides.south) return "south";
      if (!pds.completedSides.north) return "north";
      return null;
    }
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
    if (isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    count += 1;
  }
  return count;
}

export function checkImmediateTableWipe(
  draft: MatchState,
  ruleset: RulesetConstants
): boolean {
  if (draft.matchConfig?.provingGround) return false;
  const sc = draft.scenarioState;
  if (!sc) return false;
  if (
    sc.phase === "terrain_review" ||
    sc.phase === "deployment_rolloff" ||
    sc.phase === "deployment" ||
    sc.phase === "post_deploy_secret" ||
    sc.phase === "game_over"
  ) {
    return false;
  }

  const southAlive = countOnTableAliveUnitModels(draft, ruleset, "south");
  const northAlive = countOnTableAliveUnitModels(draft, ruleset, "north");
  if (southAlive > 0 && northAlive > 0) return false;

  syncDeedsVp(draft, ruleset);

  if (southAlive === 0 && northAlive === 0) {
    sc.phase = "game_over";
    draft.activeActivation = null;
    draft.pendingReaction = null;
    sc.winner = {
      side: "draw",
      reason: "table_wipe",
      summary: "Mutual Annihilation — no models remain on the battlefield!",
    };
    return true;
  }

  const winningSide: Side = southAlive > 0 ? "south" : "north";
  const losingSide: Side = oppositeSide(winningSide);
  sc.phase = "game_over";
  draft.activeActivation = null;
  draft.pendingReaction = null;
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
    if (!state.units[p.id]) continue;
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

  sc.phase = "deployment";
  sc.deployment = {
    wave: "standard",
    nextSide: firstSide,
    firstStandardSide: firstSide,
    lastStandardPlacerSide: null,
    infiltratorMode: descriptor.infiltratorMode,
    infiltratorBandInches: descriptor.infiltratorNormalBandInches,
    placedOrderUnitIds: [],
  };

  advanceDeploymentPointerOrComplete(draft, ruleset, descriptor, null);
}

export function listUndeployedWaveUnitsForSide(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  side: Side,
  wave: "standard" | "infiltrator"
): UnitProfile[] {
  const undeployed = state.rosters[side].profiles.filter(
    (p) => !state.units[p.id]
  );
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

    // If neither side has any undeployed non-Infiltrators remaining (0-standard edge case
    // or all standard models deployed), transition immediately to the Infiltrator wave!
    const hasAnyNonInfilLeft = (["south", "north"] as const).some((s) =>
      draft.rosters[s].profiles.some((p) => {
        if (draft.units[p.id]) return false;
        const cls = descriptor.classifyDeploymentUnit(draft, ruleset, p);
        return !cls.isInfiltrator && !cls.isCompanionSubUnit;
      })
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

  const cls = descriptor.classifyDeploymentUnit(draft, ruleset, profile, {
    preferredAmmoBindings: input.preferredAmmoBindings,
    useMartyrdomPills: input.useMartyrdomPills,
  });

  const flags: string[] = [];
  if (
    cls.seedDugInOnOpen &&
    descriptor.isPointOnOpenTerrainForDugIn(
      draft,
      ruleset,
      profile,
      { x: roundCoord(input.x), y: roundCoord(input.y) },
      valid.rot,
      valid.z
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
      typeof input.manualShellShockDie === "number" &&
      input.manualShellShockDie >= 1 &&
      input.manualShellShockDie <= 6
        ? Math.round(input.manualShellShockDie)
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
    x: roundCoord(input.x),
    y: roundCoord(input.y),
    z: valid.z,
    rot: valid.rot,
    markers,
    flags,
    ...(Object.keys(cls.boundAmmunitionMap).length > 0
      ? { boundAmmunition: { ...cls.boundAmmunitionMap } }
      : {}),
  };
  draft.scenarioState.deployment.placedOrderUnitIds.push(profile.id);
  descriptor.buildLifecycleHooks().onUnitDeployed?.({
    draft,
    ruleset,
    unitId: profile.id,
    deployedViaSpecialInfiltrator: Boolean(valid.deployedViaSpecialInfiltrator),
  });

  // Spawn deployable terrain Battlekit (Field Shrine / Altar of Torment) wholly in own DZ
  for (const spec of cls.spawnsDeployableTerrain) {
    const baseShape: BaseShape = { kind: "round", mm: spec.diameterMm };
    const spot =
      input.deployableOverridePos ??
      findLegalNearbyDzSpotForDeployable(
        draft,
        ruleset,
        profile.side,
        { x: roundCoord(input.x), y: roundCoord(input.y) },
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

  // Co-deploy paired Trench Companion (*Pack Mentality*)
  const coDeployedUnitIds: string[] = [];
  const companion = descriptor.findPairedCompanionToCoDeploy?.(
    draft,
    ruleset,
    profile
  );
  if (companion && !draft.units[companion.id]) {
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
    const compCls = descriptor.classifyDeploymentUnit(draft, ruleset, companion);
    const compMarkers: Record<string, number> = {};
    for (const [mk, mv] of Object.entries(compCls.initialMarkers)) {
      if (mv > 0) compMarkers[mk] = mv;
    }
    draft.units[companion.id] = {
      x: roundCoord(compSpot.x),
      y: roundCoord(compSpot.y),
      z: compFloorZ,
      rot: valid.rot,
      markers: compMarkers,
      flags: [],
    };
    draft.scenarioState.deployment.placedOrderUnitIds.push(companion.id);
    coDeployedUnitIds.push(companion.id);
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

  if (checkImmediateTableWipe(draft, ruleset)) return;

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
    countOnTableAliveUnitModels(draft, ruleset, oppositeSide(rawWinner)) > 0;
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
  if (checkImmediateTableWipe(draft, ruleset)) return;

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
    syncDeedsVp(draft, ruleset);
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
    syncDeedsVp(draft, ruleset);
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
    syncDeedsVp(draft, ruleset);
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
  for (const u of Object.values(draft.units)) {
    u.flags = u.flags.filter((f) => f !== "activated" && f !== "deferred");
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
  draft.turn += 1;
  draft.activeActivation = null;
  for (const u of Object.values(draft.units)) {
    u.flags = u.flags.filter((f) => f !== "activated" && f !== "deferred");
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
  }
): ScenarioCanvasOverlaySpec | null {
  const sc = state.scenarioState;
  if (!sc || !descriptor) return null;

  const findProfile = (uid: string | null | undefined): UnitProfile | undefined => {
    if (!uid) return undefined;
    return (
      state.rosters.south.profiles.find((p) => p.id === uid) ??
      state.rosters.north.profiles.find((p) => p.id === uid)
    );
  };

  const guideLines: ScenarioCanvasOverlaySpec["guideLines"] = [];
  if (sc.phase === "deployment" && sc.deployment) {
    const band = sc.deployment.infiltratorBandInches;
    if (band > 0) {
      const showBandForSide = new Set<Side>();
      if (sc.deployment.wave === "infiltrator") {
        showBandForSide.add(sc.deployment.nextSide);
      }
      const focusUnitIds = [
        pickMode?.kind === "deploy_unit" ? pickMode.unitId : null,
        opts?.hoveredDeployUnitId ?? null,
        opts?.selectedUnitId ?? null,
      ];
      for (const uid of focusUnitIds) {
        const prof = findProfile(uid);
        if (!prof) continue;
        // Show +6" Infiltrator boundary line whenever an Infiltrator is armed, hovered, or selected for placement
        const isArmedOrHovered =
          uid === (pickMode?.kind === "deploy_unit" ? pickMode.unitId : null) ||
          uid === opts?.hoveredDeployUnitId;
        if (!isArmedOrHovered && state.units[prof.id]) continue;
        const cls = descriptor.classifyDeploymentUnit(state, ruleset, prof);
        if (cls.isInfiltrator) {
          showBandForSide.add(prof.side);
        }
      }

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
      const clampedWorld = clampPointToDeploymentBounds(
        state,
        profile,
        cursorWorld,
        {
          rot,
          allowInfiltratorBand: cls.isInfiltrator && useNormalFallback,
          infiltratorBandInches: sc.deployment?.infiltratorBandInches ?? 6,
          allowAnywhereOnBoard,
          refereeOverride: Boolean(state.activeActivation?.refereeOverride),
        }
      );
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
        dzRimContact: allowAnywhereOnBoard ? null : dzRimContact,
      };
    }
  }

  const evaluatedObjs = descriptor.evaluateObjectives(state, ruleset);
  const objectives: ScenarioCanvasOverlaySpec["objectives"] = evaluatedObjs.map(
    (obj) => ({
      objectiveId: obj.objectiveId,
      center: obj.center,
      radiusInches: obj.radiusInches,
      ...(obj.footprintPolygons ? { footprintPolygons: obj.footprintPolygons } : {}),
      controlledBy: obj.controlledBy,
      southCount: obj.southUnitIds.length,
      northCount: obj.northUnitIds.length,
      label: obj.label,
      ...(obj.maxTopZ !== undefined ? { maxTopZ: obj.maxTopZ } : {}),
      ...(opts?.highlightedObjectiveId === obj.objectiveId
        ? { highlighted: true, badgeNote: "★ PRIORITY" }
        : {}),
    })
  );

  return {
    guideLines,
    deployGhost,
    objectives,
  };
}
