import {
  buildTerrainFootprint,
  clampCenterToBaseFootprintReach2D,
  computeTerrainPiecesCentroid,
  getBaseRadiiInches,
  getCompoundGroupPieces,
  getEffectiveSilhouetteHeight,
  getTerrainFloorAtPoint,
  isUnitNonBlocking,
  localToWorld,
  measureBaseEdgeGap2D,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  resolveLandingPosition3D,
  resolveNonOverlappingPosition,
  rotatePolygonAroundCentroid,
  rotatePolygonAroundPivot,
  round2,
  roundCoord,
  translatePolygon,
  type UnitFootprint3D,
} from "./geometry";
import { resolveSafeLedgeOrDisplacementLanding } from "./matchLoop";
import type { ResolvedStuntOutcome } from "./stunts";
import type {
  ActionRollOutcome,
  ActiveActivationState,
  ActiveDragAllowanceMode,
  ActiveMovementSlot,
  AuraDisplayMode,
  BaseShape,
  BoardConfig,
  CanvasLabelMode,
  CanvasPickMode,
  CombatActionMode,
  CombatLogEntry,
  CombatTargetingState,
  DeploymentZone,
  DiceRollMode,
  DownStandDecision,
  EntitySelection,
  FireteamMemberEconomySnapshot,
  ForcedMoveConfig,
  InjuryRollOutcome,
  JointActivationEndPolicy,
  JointActivationState,
  JointActivationUnitResetSnapshot,
  LoSPair,
  MatchConfig,
  MatchState,
  MoveCapMode,
  Point2D,
  RolledDie,
  RollLogEntry,
  RollOutcome,
  RulesetConstants,
  SavedCheckpoint,
  ScenarioMarker,
  ScenarioMarkerKind,
  ScenarioRuntimeState,
  Side,
  SideControllerKind,
  SideWarbandState,
  ThreatDisplayMode,
  StagedMoveGhost,
  TerrainFootprintShape,
  TerrainPartRole,
  TerrainPiece,
  UnitAura,
  UnitCombatStats,
  UnitLoadout,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
  UnitProfile,
  UnitState,
} from "./types";

const AUTOSAVE_STORAGE_KEY = "trench_box.autosave.v1";
const CHECKPOINTS_STORAGE_KEY = "trench_box.checkpoints.v1";
const MAX_HISTORY_STEPS = 50;
const MAX_CHECKPOINT_SLOTS = 5;
export const MAX_ROLL_LOG_ENTRIES = 30;
export const MAX_COMBAT_LOG_ENTRIES = 40;

export type StoreChangeKind =
  | "init"
  | "mutation"
  | "undo"
  | "redo"
  | "clear"
  | "import"
  | "cancel_gesture";

export interface MutationOptions {
  /**
   * Defaults to true. Set false during intermediate pointermove drag frames
   * inside a `beginGesture()` / `commitGesture()` transaction.
   */
  commit?: boolean;
}

export interface SpawnUnitInput {
  side: Side;
  base: BaseShape;
  silhouetteHeight: number;
  code?: string;
  name?: string;
  unitType?: string;
  unitTypeLabel?: string;
  modelId?: string;
  factionId?: string;
  sandboxLoadoutOverride?: boolean;
  move?: number;
  fly?: boolean;
  auras?: UnitAura[];
  keywords?: string[];
  stats?: UnitCombatStats;
  loadout?: UnitLoadout;
  purchasedUpgrades?: string[];
  initialMarkers?: Record<string, number>;
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
  x?: number;
  y?: number;
  z?: number;
  rot?: number;
}

export type WarbandDeployMode = "replace_side" | "append";

export interface DeployWarbandUnitInput {
  code: string;
  name: string;
  unitType?: string;
  unitTypeLabel?: string;
  modelId?: string;
  factionId?: string;
  sandboxLoadoutOverride?: boolean;
  base: BaseShape;
  silhouetteHeight: number;
  move: number;
  fly: boolean;
  keywords?: string[];
  auras?: UnitAura[];
  stats?: UnitCombatStats;
  loadout?: UnitLoadout;
  purchasedUpgrades?: string[];
  initialMarkers?: Record<string, number>;
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
}

export interface DeployImportedWarbandInput {
  side: Side;
  warbandName?: string;
  faction?: string;
  mode: WarbandDeployMode;
  units: DeployWarbandUnitInput[];
}

export interface SpawnTerrainInput {
  presetId: string;
  shape?: TerrainFootprintShape;
  label?: string;
  points?: Point2D[];
  center?: Point2D;
}

export interface SpawnScenarioMarkerInput {
  label?: string;
  kind?: ScenarioMarkerKind;
  x?: number;
  y?: number;
  z?: number;
  controlledBy?: "neutral" | Side;
}

export interface ScenarioEngineLifecycleHooks {
  onUnitDeployed?: (ctx: {
    draft: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
    deployedViaSpecialInfiltrator: boolean;
  }) => void;
  onActivationStarted?: (ctx: {
    draft: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
  }) => void;
  onActivationEnded?: (ctx: {
    draft: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
  }) => void;
  onRiskyRollPassed?: (ctx: {
    draft: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
    sourceLabel?: string;
  }) => void;
  onUnitMoveCommitted?: (ctx: {
    draft: MatchState;
    before: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
    mode: ActiveDragAllowanceMode;
    spentInches: number;
    pathPoints?: readonly Point2D[];
  }) => void;
  onCombatSubAttackCommitted?: (ctx: {
    draft: MatchState;
    before: MatchState;
    ruleset: RulesetConstants;
    attackerId: string;
    actionMode: CombatActionMode;
    isMeleeAttack?: boolean;
    isTrueAttack?: boolean;
    unitDeltas: ReadonlyArray<{
      unitId: string;
      markerDeltas: Record<string, number>;
      addFlags: string[];
      removeFlags: string[];
    }>;
    combatLogEntry?: CombatLogEntry | null;
  }) => void;
  onUnitMarkersOrFlagsChanged?: (ctx: {
    draft: MatchState;
    before: MatchState;
    ruleset: RulesetConstants;
  }) => void;
}

export function isProtectedScenarioTerrainPiece(
  state: MatchState,
  piece: TerrainPiece
): boolean {
  if (!state.scenarioState) return false;
  if (state.scenarioState.phase === "terrain_review") {
    // Even during pre-game review, Objective buildings cannot be deleted or ungrouped (p. 79)
    return Boolean(piece.objectiveId || piece.tags.includes("indestructible"));
  }
  return Boolean(piece.objectiveId || piece.tags.includes("indestructible"));
}

function cloneMatchState(state: MatchState): MatchState {
  return structuredClone(state);
}

function statesEqual(a: MatchState, b: MatchState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function createBlankMatchState(
  ruleset: RulesetConstants,
  boardOverride?: BoardConfig
): MatchState {
  const defaultBoard =
    ruleset.boardSizes.find((b) => b.isDefault) ?? ruleset.boardSizes[0];
  const board: BoardConfig = boardOverride
    ? { width: boardOverride.width, height: boardOverride.height }
    : { width: defaultBoard.width, height: defaultBoard.height };

  return {
    schemaVersion: 1,
    rulesetId: ruleset.id,
    board,
    turn: 1,
    maxTurns: 6,
    activeSide: "south",
    sideState: {
      south: { shaken: false },
      north: { shaken: false },
    },
    activeActivation: null,
    jointActivation: null,
    vp: { south: 0, north: 0 },
    deedsVp: { south: 0, north: 0 },
    sidePools: { south: {}, north: {} },
    deploymentZones: [],
    terrain: [],
    scenarioMarkers: [],
    rosters: {
      south: { name: "South Force", profiles: [] },
      north: { name: "North Force", profiles: [] },
    },
    units: {},
    rollLog: [],
    combatLog: [],
    note: "",
  };
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isValidPoint2D(raw: unknown): raw is Point2D {
  if (!raw || typeof raw !== "object") return false;
  const p = raw as Partial<Point2D>;
  return isFiniteNumber(p.x) && isFiniteNumber(p.y);
}

function isValidBaseShape(raw: unknown): raw is BaseShape {
  if (!raw || typeof raw !== "object") return false;
  const b = raw as { kind?: unknown; mm?: unknown; widthMm?: unknown; lengthMm?: unknown };
  if (b.kind === "round") {
    return isFiniteNumber(b.mm) && b.mm > 0;
  }
  if (b.kind === "oval") {
    return (
      isFiniteNumber(b.widthMm) &&
      b.widthMm > 0 &&
      isFiniteNumber(b.lengthMm) &&
      b.lengthMm > 0
    );
  }
  return false;
}

const VALID_ACTION_OUTCOMES = new Set<ActionRollOutcome>([
  "FAIL",
  "SUCCESS",
  "CRITICAL",
]);

const VALID_INJURY_OUTCOMES = new Set<InjuryRollOutcome>([
  "NO_EFFECT",
  "MINOR_HIT",
  "DOWN",
  "OUT_OF_ACTION",
]);

const DEFAULT_OUTCOME_LABELS: Record<RollOutcome, string> = {
  FAIL: "Fail",
  SUCCESS: "Success",
  CRITICAL: "Critical",
  NO_EFFECT: "No Effect",
  MINOR_HIT: "Minor Hit",
  DOWN: "Down",
  OUT_OF_ACTION: "Out of Action",
};

function isValidRollOutcomeForMode(
  mode: DiceRollMode,
  outcome: unknown
): outcome is RollOutcome {
  if (typeof outcome !== "string") return false;
  if (mode === "action") {
    return VALID_ACTION_OUTCOMES.has(outcome as ActionRollOutcome);
  }
  return VALID_INJURY_OUTCOMES.has(outcome as InjuryRollOutcome);
}

function normalizeRollLogEntry(raw: unknown): RollLogEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const e = raw as Partial<RollLogEntry>;

  const mode = e.mode;
  if (mode !== "action" && mode !== "injury" && mode !== "bloodbath") {
    return null;
  }
  if (typeof e.id !== "string" || !e.id.trim()) return null;
  if (
    !isFiniteNumber(e.timestamp) ||
    !isFiniteNumber(e.turn) ||
    !isFiniteNumber(e.diceMod) ||
    !isFiniteNumber(e.armourMod) ||
    !isFiniteNumber(e.flatMod) ||
    !isFiniteNumber(e.keptSum) ||
    !isFiniteNumber(e.total)
  ) {
    return null;
  }
  if (!isValidRollOutcomeForMode(mode, e.outcome)) {
    return null;
  }
  if (!Array.isArray(e.allDice) || e.allDice.length === 0) {
    return null;
  }

  const allDice: RolledDie[] = [];
  for (const rawDie of e.allDice) {
    if (!rawDie || typeof rawDie !== "object") return null;
    const d = rawDie as Partial<RolledDie>;
    if (!isFiniteNumber(d.value) || typeof d.kept !== "boolean") return null;
    const face = Math.round(d.value);
    if (face < 1 || face > 6) return null;
    allDice.push({ value: face, kept: d.kept });
  }

  const actorLabel =
    typeof e.actorLabel === "string" && e.actorLabel.trim()
      ? e.actorLabel.trim().slice(0, 220)
      : "Table";
  const outcomeLabel =
    typeof e.outcomeLabel === "string" && e.outcomeLabel.trim()
      ? e.outcomeLabel.trim().slice(0, 40)
      : DEFAULT_OUTCOME_LABELS[e.outcome];

  return {
    id: e.id.trim(),
    timestamp: Math.round(e.timestamp),
    turn: Math.max(1, Math.round(e.turn)),
    mode,
    actorLabel,
    diceMod: Math.round(e.diceMod),
    armourMod: Math.round(e.armourMod),
    flatMod: Math.round(e.flatMod),
    allDice,
    ...(Array.isArray(e.fixedDieValues) && e.fixedDieValues.length > 0
      ? {
          fixedDieValues: e.fixedDieValues
            .filter((v): v is number => isFiniteNumber(v))
            .map((v) => Math.max(1, Math.min(6, Math.round(v)))),
        }
      : {}),
    keptSum: Math.round(e.keptSum),
    total: Math.round(e.total),
    outcome: e.outcome,
    outcomeLabel,
  };
}

function normalizeRollLog(rawList: unknown): RollLogEntry[] {
  if (!Array.isArray(rawList)) return [];
  const valid: RollLogEntry[] = [];
  for (const item of rawList) {
    const normalized = normalizeRollLogEntry(item);
    if (normalized) {
      valid.push(normalized);
      if (valid.length >= MAX_ROLL_LOG_ENTRIES) break;
    }
  }
  return valid;
}

function normalizeUnitCombatStats(raw: unknown): UnitCombatStats | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const s = raw as Partial<UnitCombatStats>;
  const meleeDice =
    s.meleeDice === null
      ? null
      : isFiniteNumber(s.meleeDice)
      ? Math.round(s.meleeDice)
      : null;
  const rangedDice =
    s.rangedDice === null
      ? null
      : isFiniteNumber(s.rangedDice)
      ? Math.round(s.rangedDice)
      : null;
  const armour = isFiniteNumber(s.armour) ? Math.round(s.armour) : 0;
  const out: UnitCombatStats = {
    meleeDice,
    rangedDice,
    armour,
  };
  if (isFiniteNumber(s.costDucats)) {
    out.costDucats = Math.max(0, Math.round(s.costDucats));
  }
  if (isFiniteNumber(s.costGlory)) {
    out.costGlory = Math.max(0, Math.round(s.costGlory));
  }
  return out;
}

function normalizeLoadoutEntryList(rawList: unknown): UnitLoadoutEntryRef[] {
  if (!Array.isArray(rawList)) return [];
  const out: UnitLoadoutEntryRef[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Partial<UnitLoadoutEntryRef>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!id && !name) continue;
    out.push({
      id: id || name,
      name: name || id,
    });
  }
  return out;
}

function normalizeLoadoutEquipmentList(
  rawList: unknown
): UnitLoadoutEquipmentRef[] {
  if (!Array.isArray(rawList)) return [];
  const out: UnitLoadoutEquipmentRef[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const eq = item as Partial<UnitLoadoutEquipmentRef>;
    const id = typeof eq.id === "string" ? eq.id.trim() : "";
    const name = typeof eq.name === "string" ? eq.name.trim() : "";
    if (!id && !name) continue;
    const normalized: UnitLoadoutEquipmentRef = {
      id: id || name,
      name: name || id,
    };
    if (typeof eq.type === "string" && eq.type.trim()) {
      normalized.type = eq.type.trim();
    }
    if (isFiniteNumber(eq.count) && Math.round(eq.count) > 1) {
      normalized.count = Math.round(eq.count);
    }
    if (Array.isArray(eq.abilityIds)) {
      const aids = eq.abilityIds
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim());
      if (aids.length > 0) {
        normalized.abilityIds = aids;
      }
    }
    out.push(normalized);
  }
  return out;
}

function normalizeUnitLoadout(raw: unknown): UnitLoadout | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const l = raw as Partial<UnitLoadout>;
  return {
    equipment: normalizeLoadoutEquipmentList(l.equipment),
    abilities: normalizeLoadoutEntryList(l.abilities),
    upgrades: normalizeLoadoutEntryList(l.upgrades),
    advancements: normalizeLoadoutEntryList(l.advancements),
    injuries: normalizeLoadoutEntryList(l.injuries),
    keywords: normalizeLoadoutEntryList(l.keywords),
  };
}

function getPolygonHorizontalSpanAtY(
  polygon: Point2D[],
  y: number,
  boardWidth: number,
  edgeMargin: number
): { minX: number; maxX: number } | null {
  if (polygon.length < 3) return null;
  const xs: number[] = [];
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const p1 = polygon[j];
    const p2 = polygon[i];
    if ((p1.y > y) !== (p2.y > y)) {
      const x = p1.x + ((y - p1.y) * (p2.x - p1.x)) / (p2.y - p1.y);
      xs.push(x);
    }
  }
  if (xs.length < 2) return null;
  xs.sort((a, b) => a - b);
  let bestMin = 0;
  let bestMax = 0;
  let bestLen = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const lo = Math.max(edgeMargin, xs[i] + 0.8);
    const hi = Math.min(boardWidth - edgeMargin, xs[i + 1] - 0.8);
    if (hi - lo > bestLen) {
      bestLen = hi - lo;
      bestMin = lo;
      bestMax = hi;
    }
  }
  return bestLen >= 1.0 ? { minX: bestMin, maxX: bestMax } : null;
}

export function validateAndNormalizeMatchState(
  raw: unknown
): { ok: true; state: MatchState } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Root payload must be a JSON object." };
  }
  const s = raw as Record<string, unknown>;

  if (s.schemaVersion !== 1) {
    return {
      ok: false,
      error: `Unsupported or missing schemaVersion (expected 1, got ${JSON.stringify(
        s.schemaVersion
      )}).`,
    };
  }
  if (typeof s.rulesetId !== "string" || !s.rulesetId.trim()) {
    return { ok: false, error: "Missing valid string rulesetId." };
  }

  const boardRaw = s.board as Partial<BoardConfig> | undefined;
  if (
    !boardRaw ||
    typeof boardRaw !== "object" ||
    !isFiniteNumber(boardRaw.width) ||
    !isFiniteNumber(boardRaw.height) ||
    boardRaw.width <= 0 ||
    boardRaw.height <= 0
  ) {
    return {
      ok: false,
      error: "Invalid board dimensions (width and height must be positive numbers).",
    };
  }

  if (!Array.isArray(s.deploymentZones)) {
    return { ok: false, error: "deploymentZones must be an array." };
  }
  const deploymentZones: DeploymentZone[] = [];
  for (let i = 0; i < s.deploymentZones.length; i++) {
    const dz = s.deploymentZones[i] as Partial<DeploymentZone>;
    if (
      !dz ||
      typeof dz !== "object" ||
      typeof dz.id !== "string" ||
      (dz.side !== "south" && dz.side !== "north") ||
      typeof dz.label !== "string" ||
      !Array.isArray(dz.points) ||
      dz.points.length < 3 ||
      !dz.points.every(isValidPoint2D)
    ) {
      return {
        ok: false,
        error: `Invalid deploymentZone at index ${i}.`,
      };
    }
    deploymentZones.push({
      id: dz.id,
      side: dz.side,
      label: dz.label,
      points: dz.points.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) })),
    });
  }

  if (!Array.isArray(s.terrain)) {
    return { ok: false, error: "terrain must be an array." };
  }
  const validPartRoles = new Set<TerrainPartRole>([
    "footprint",
    "floor",
    "wall",
    "window",
    "doorway",
    "breach",
    "ladder",
    "bank",
    "trench_lane",
    "cover",
    "difficult",
    "hazard",
    "landmark",
    "smoke",
  ]);
  const terrain: TerrainPiece[] = [];
  for (let i = 0; i < s.terrain.length; i++) {
    const t = s.terrain[i] as Partial<TerrainPiece>;
    if (
      !t ||
      typeof t !== "object" ||
      typeof t.id !== "string" ||
      typeof t.label !== "string" ||
      typeof t.presetId !== "string" ||
      !isFiniteNumber(t.floorZ) ||
      !isFiniteNumber(t.blockingZ) ||
      !Array.isArray(t.points) ||
      t.points.length < 3 ||
      !t.points.every(isValidPoint2D)
    ) {
      return { ok: false, error: `Invalid terrain piece at index ${i}.` };
    }
    const cleanCompoundId =
      typeof t.compoundId === "string" && t.compoundId.trim()
        ? t.compoundId.trim()
        : undefined;
    const cleanCompoundLabel =
      typeof t.compoundLabel === "string" && t.compoundLabel.trim()
        ? t.compoundLabel.trim()
        : undefined;
    const cleanPartRole =
      typeof t.partRole === "string" &&
      validPartRoles.has(t.partRole as TerrainPartRole)
        ? (t.partRole as TerrainPartRole)
        : undefined;
    const cleanUndersideZ = isFiniteNumber(t.undersideZ)
      ? roundCoord(t.undersideZ)
      : undefined;
    const cleanObjectiveId =
      typeof t.objectiveId === "string" && t.objectiveId.trim()
        ? t.objectiveId.trim()
        : undefined;

    terrain.push({
      id: t.id,
      label: t.label,
      presetId: t.presetId,
      floorZ: roundCoord(t.floorZ),
      blockingZ: roundCoord(t.blockingZ),
      ...(cleanUndersideZ !== undefined ? { undersideZ: cleanUndersideZ } : {}),
      tags: Array.isArray(t.tags)
        ? t.tags.filter((tag): tag is string => typeof tag === "string")
        : [],
      locked: Boolean(t.locked),
      points: t.points.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) })),
      ...(cleanCompoundId ? { compoundId: cleanCompoundId } : {}),
      ...(cleanCompoundLabel ? { compoundLabel: cleanCompoundLabel } : {}),
      ...(cleanPartRole ? { partRole: cleanPartRole } : {}),
      ...(cleanObjectiveId ? { objectiveId: cleanObjectiveId } : {}),
    });
  }

  if (!Array.isArray(s.scenarioMarkers)) {
    return { ok: false, error: "scenarioMarkers must be an array." };
  }
  const scenarioMarkers: ScenarioMarker[] = [];
  for (let i = 0; i < s.scenarioMarkers.length; i++) {
    const m = s.scenarioMarkers[i] as Partial<ScenarioMarker>;
    const validKind =
      m?.kind === "objective" ||
      m?.kind === "interactable" ||
      m?.kind === "relic";
    const validCtrl =
      m?.controlledBy === "neutral" ||
      m?.controlledBy === "south" ||
      m?.controlledBy === "north";
    if (
      !m ||
      typeof m !== "object" ||
      typeof m.id !== "string" ||
      typeof m.label !== "string" ||
      !validKind ||
      !validCtrl ||
      !isFiniteNumber(m.x) ||
      !isFiniteNumber(m.y) ||
      !isFiniteNumber(m.z)
    ) {
      return { ok: false, error: `Invalid scenarioMarker at index ${i}.` };
    }
    scenarioMarkers.push({
      id: m.id,
      label: m.label,
      kind: m.kind!,
      x: roundCoord(m.x),
      y: roundCoord(m.y),
      z: roundCoord(m.z),
      controlledBy: m.controlledBy!,
      carriedByUnitId:
        typeof m.carriedByUnitId === "string" ? m.carriedByUnitId : null,
    });
  }

  const rostersRaw = s.rosters as
    | { south?: Record<string, unknown>; north?: Record<string, unknown> }
    | undefined;
  if (
    !rostersRaw ||
    typeof rostersRaw !== "object" ||
    !rostersRaw.south ||
    !rostersRaw.north ||
    !Array.isArray(rostersRaw.south.profiles) ||
    !Array.isArray(rostersRaw.north.profiles)
  ) {
    return {
      ok: false,
      error: "rosters.south.profiles and rosters.north.profiles must be arrays.",
    };
  }

  const parseProfiles = (
    rawList: unknown[],
    expectedSide: Side
  ): { ok: true; profiles: UnitProfile[] } | { ok: false; error: string } => {
    const out: UnitProfile[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const p = rawList[i] as Partial<UnitProfile>;
      if (
        !p ||
        typeof p !== "object" ||
        typeof p.id !== "string" ||
        typeof p.code !== "string" ||
        typeof p.name !== "string" ||
        !isValidBaseShape(p.base) ||
        !isFiniteNumber(p.silhouetteHeight) ||
        p.silhouetteHeight <= 0 ||
        !isFiniteNumber(p.move) ||
        p.move < 0
      ) {
        return {
          ok: false,
          error: `Invalid ${expectedSide} UnitProfile at index ${i}.`,
        };
      }
      const auras: UnitAura[] = Array.isArray(p.auras)
        ? p.auras
            .filter(
              (a): a is UnitAura =>
                Boolean(a) &&
                typeof a === "object" &&
                isFiniteNumber((a as UnitAura).radiusInches) &&
                (a as UnitAura).radiusInches > 0
            )
            .map((a) => ({
              radiusInches: roundCoord(a.radiusInches),
              label:
                typeof a.label === "string" && a.label.trim()
                  ? a.label
                  : `${roundCoord(a.radiusInches)}" Aura`,
            }))
        : [];

      const profile: UnitProfile = {
        id: p.id,
        code: p.code,
        name: p.name,
        unitType: typeof p.unitType === "string" ? p.unitType : "Trooper",
        side: expectedSide,
        base: structuredClone(p.base),
        silhouetteHeight: roundCoord(p.silhouetteHeight),
        move: roundCoord(p.move),
        fly: Boolean(p.fly),
        keywords: Array.isArray(p.keywords)
          ? p.keywords.filter((k): k is string => typeof k === "string")
          : [],
        auras,
      };
      if (typeof p.unitTypeLabel === "string" && p.unitTypeLabel.trim()) {
        profile.unitTypeLabel = p.unitTypeLabel.trim();
      }
      if (typeof p.modelId === "string" && p.modelId.trim()) {
        profile.modelId = p.modelId.trim();
      }
      if (typeof p.factionId === "string" && p.factionId.trim()) {
        profile.factionId = p.factionId.trim();
      }
      if (typeof p.sandboxLoadoutOverride === "boolean" && p.sandboxLoadoutOverride) {
        profile.sandboxLoadoutOverride = true;
      }
      if (typeof p.fireteamId === "string" && p.fireteamId.trim()) {
        profile.fireteamId = p.fireteamId.trim();
      }
      if (typeof p.fireteamPartnerId === "string" && p.fireteamPartnerId.trim()) {
        profile.fireteamPartnerId = p.fireteamPartnerId.trim();
      }
      if (typeof p.fireteamKind === "string" && p.fireteamKind.trim()) {
        profile.fireteamKind = p.fireteamKind.trim();
      }
      const normStats = normalizeUnitCombatStats(p.stats);
      if (normStats) {
        profile.stats = normStats;
      }
      const normLoadout = normalizeUnitLoadout(p.loadout);
      if (normLoadout) {
        profile.loadout = normLoadout;
      }
      if (Array.isArray(p.purchasedUpgrades)) {
        const cleanPurchased = Array.from(
          new Set(
            p.purchasedUpgrades
              .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
              .map((x) => x.trim().toLowerCase())
          )
        );
        if (cleanPurchased.length > 0) {
          profile.purchasedUpgrades = cleanPurchased;
        }
      }
      if (p.rangedDice !== undefined) profile.rangedDice = p.rangedDice;
      if (p.meleeDice !== undefined) profile.meleeDice = p.meleeDice;
      if (isFiniteNumber(p.armour)) profile.armour = p.armour;
      if (Array.isArray(p.equipment)) profile.equipment = [...p.equipment];
      if (Array.isArray(p.abilities)) profile.abilities = [...p.abilities];
      if (isFiniteNumber(p.ducats)) profile.ducats = p.ducats;
      if (isFiniteNumber(p.glory)) profile.glory = p.glory;

      out.push(profile);
    }
    return { ok: true, profiles: out };
  };

  const southParsed = parseProfiles(rostersRaw.south.profiles, "south");
  if (!southParsed.ok) return southParsed;
  const northParsed = parseProfiles(rostersRaw.north.profiles, "north");
  if (!northParsed.ok) return northParsed;

  if (!s.units || typeof s.units !== "object" || Array.isArray(s.units)) {
    return { ok: false, error: "units must be an object map." };
  }
  const units: Record<string, UnitState> = {};
  for (const [unitId, rawUnit] of Object.entries(
    s.units as Record<string, unknown>
  )) {
    if (!rawUnit || typeof rawUnit !== "object") {
      return { ok: false, error: `Invalid unit state for "${unitId}".` };
    }
    const u = rawUnit as Partial<UnitState>;
    if (
      !isFiniteNumber(u.x) ||
      !isFiniteNumber(u.y) ||
      !isFiniteNumber(u.z) ||
      !isFiniteNumber(u.rot)
    ) {
      return {
        ok: false,
        error: `Unit "${unitId}" must have numeric x, y, z, and rot.`,
      };
    }
    const markers: Record<string, number> = {};
    if (u.markers && typeof u.markers === "object") {
      for (const [mKey, mVal] of Object.entries(u.markers)) {
        if (isFiniteNumber(mVal) && mVal > 0) {
          markers[mKey] = Math.round(mVal);
        }
      }
    }
    const flags = Array.isArray(u.flags)
      ? Array.from(
          new Set(u.flags.filter((f): f is string => typeof f === "string"))
        )
      : [];

    const unitState: UnitState = {
      x: roundCoord(u.x),
      y: roundCoord(u.y),
      z: roundCoord(u.z),
      rot: roundCoord(normalizeDegrees(u.rot)),
      markers,
      flags,
    };
    if (typeof u.notes === "string" && u.notes.trim()) {
      unitState.notes = u.notes.trim();
    }
    if (isFiniteNumber(u.oracleCloakUsedTurn)) {
      unitState.oracleCloakUsedTurn = Math.max(1, Math.round(u.oracleCloakUsedTurn));
    }
    if (Array.isArray(u.disabledEquipmentIds)) {
      const disabled = Array.from(
        new Set(
          u.disabledEquipmentIds
            .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
            .map((d) => d.trim())
        )
      );
      if (disabled.length > 0) {
        unitState.disabledEquipmentIds = disabled;
      }
    }
    if (
      u.boundAmmunition &&
      typeof u.boundAmmunition === "object" &&
      !Array.isArray(u.boundAmmunition)
    ) {
      const bound: Record<string, string> = {};
      for (const [wk, av] of Object.entries(
        u.boundAmmunition as Record<string, unknown>
      )) {
        if (
          typeof wk === "string" &&
          wk.trim() &&
          typeof av === "string" &&
          av.trim()
        ) {
          bound[wk.trim()] = av.trim();
        }
      }
      if (Object.keys(bound).length > 0) {
        unitState.boundAmmunition = bound;
      }
    }
    if (typeof u.stowedInUnitId === "string" && u.stowedInUnitId.trim()) {
      const carrierId = u.stowedInUnitId.trim();
      if (carrierId !== unitId && !flags.includes("ooa")) {
        unitState.stowedInUnitId = carrierId;
      }
    }
    if (typeof u.fireteamId === "string" && u.fireteamId.trim()) {
      unitState.fireteamId = u.fireteamId.trim();
    }
    if (typeof u.fireteamPartnerId === "string" && u.fireteamPartnerId.trim()) {
      unitState.fireteamPartnerId = u.fireteamPartnerId.trim();
    }
    if (typeof u.fireteamKind === "string" && u.fireteamKind.trim()) {
      unitState.fireteamKind = u.fireteamKind.trim();
    }
    units[unitId] = unitState;
  }

  // Ensure stowedInUnitId references point to an existing carrier unit
  for (const [uid, u] of Object.entries(units)) {
    if (u.stowedInUnitId) {
      const carrier = units[u.stowedInUnitId];
      if (!carrier || u.stowedInUnitId === uid || u.flags.includes("ooa")) {
        delete u.stowedInUnitId;
      }
    }
  }

  // Ensure carriedByUnitId references exist in units
  for (const marker of scenarioMarkers) {
    if (marker.carriedByUnitId && !units[marker.carriedByUnitId]) {
      marker.carriedByUnitId = null;
    }
  }

  const parsePoolRecord = (rawPool: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (rawPool && typeof rawPool === "object" && !Array.isArray(rawPool)) {
      for (const [k, v] of Object.entries(rawPool as Record<string, unknown>)) {
        if (isFiniteNumber(v)) {
          out[k] = Math.max(0, Math.round(v));
        }
      }
    }
    return out;
  };

  const vpRaw = (s.vp ?? {}) as Partial<{ south: number; north: number }>;
  const deedsRaw = (s.deedsVp ?? {}) as Partial<{
    south: number;
    north: number;
  }>;
  const poolsRaw = (s.sidePools ?? {}) as Partial<{
    south: unknown;
    north: unknown;
  }>;

  const parseSideWarbandState = (rawSide: unknown): SideWarbandState => {
    if (!rawSide || typeof rawSide !== "object" || Array.isArray(rawSide)) {
      return { shaken: false };
    }
    const obj = rawSide as Partial<SideWarbandState>;
    const out: SideWarbandState = {
      shaken: Boolean(obj.shaken),
    };
    if (isFiniteNumber(obj.moraleCheckedTurn)) {
      out.moraleCheckedTurn = Math.max(1, Math.round(obj.moraleCheckedTurn));
    }
    if (typeof obj.fled === "boolean" && obj.fled) {
      out.fled = true;
    }
    return out;
  };

  const rawSideState = (s.sideState ?? {}) as {
    south?: unknown;
    north?: unknown;
  };
  const activeSide: Side = s.activeSide === "north" ? "north" : "south";

  const parseActiveActivation = (
    rawAct: unknown
  ): ActiveActivationState | null => {
    if (!rawAct || typeof rawAct !== "object" || Array.isArray(rawAct)) {
      return null;
    }
    const a = rawAct as Partial<ActiveActivationState>;
    if (typeof a.unitId !== "string" || !units[a.unitId]) {
      return null;
    }
    const validDownDecisions = new Set<DownStandDecision>([
      "pending",
      "stood_half",
      "stood_free",
      "stay_down",
    ]);
    const validSlots = new Set<ActiveMovementSlot>([
      "move",
      "charge",
      "retreat",
    ]);
    const validDragModes = new Set<ActiveDragAllowanceMode>([
      "idle",
      "move",
      "charge",
      "retreat",
      "dash",
    ]);

    const parsePose = (
      rawPose: unknown
    ): { x: number; y: number; rot: number } | null | undefined => {
      if (rawPose === null) return null;
      if (!rawPose || typeof rawPose !== "object" || Array.isArray(rawPose)) {
        return undefined;
      }
      const p = rawPose as { x?: unknown; y?: unknown; rot?: unknown };
      if (
        !isFiniteNumber(p.x) ||
        !isFiniteNumber(p.y) ||
        !isFiniteNumber(p.rot)
      ) {
        return undefined;
      }
      return {
        x: roundCoord(p.x),
        y: roundCoord(p.y),
        rot: roundCoord(normalizeDegrees(p.rot)),
      };
    };
    const moveStartPose = parsePose(a.moveStartPose);
    const dashStartPose = parsePose(a.dashStartPose);

    const parsePartnerSnapshot = (
      rawSnap: unknown
    ): FireteamMemberEconomySnapshot | null => {
      if (!rawSnap || typeof rawSnap !== "object" || Array.isArray(rawSnap)) {
        return null;
      }
      const ps = rawSnap as Partial<FireteamMemberEconomySnapshot>;
      if (typeof ps.unitId !== "string" || !units[ps.unitId]) return null;
      const pMovePose = parsePose(ps.moveStartPose);
      const pDashPose = parsePose(ps.dashStartPose);
      return {
        unitId: ps.unitId,
        ...(typeof ps.beganActivationDown === "boolean"
          ? { beganActivationDown: ps.beganActivationDown }
          : {}),
        downDecision: validDownDecisions.has(ps.downDecision as DownStandDecision)
          ? (ps.downDecision as DownStandDecision)
          : "stood_free",
        stoodUpFromDown: Boolean(ps.stoodUpFromDown),
        movementSlot: validSlots.has(ps.movementSlot as ActiveMovementSlot)
          ? (ps.movementSlot as ActiveMovementSlot)
          : null,
        moveAllowanceInches: isFiniteNumber(ps.moveAllowanceInches)
          ? Math.max(0, roundCoord(ps.moveAllowanceInches))
          : 0,
        moveUsedInches: isFiniteNumber(ps.moveUsedInches)
          ? Math.max(0, roundCoord(ps.moveUsedInches))
          : 0,
        ...(ps.moveActionClosed ? { moveActionClosed: true } : {}),
        ...(typeof ps.declaredChargeTargetId === "string" && units[ps.declaredChargeTargetId]
          ? { declaredChargeTargetId: ps.declaredChargeTargetId }
          : ps.declaredChargeTargetId === null
          ? { declaredChargeTargetId: null }
          : {}),
        ...(typeof ps.chargeSucceeded === "boolean"
          ? { chargeSucceeded: ps.chargeSucceeded }
          : ps.chargeSucceeded === null
          ? { chargeSucceeded: null }
          : {}),
        chargeTargetIds: Array.isArray(ps.chargeTargetIds)
          ? ps.chargeTargetIds.filter(
              (id): id is string => typeof id === "string" && Boolean(units[id])
            )
          : [],
        chargeBonusRoll: isFiniteNumber(ps.chargeBonusRoll)
          ? Math.round(ps.chargeBonusRoll)
          : null,
        dashAttempted: Boolean(ps.dashAttempted),
        dashPassed: Boolean(ps.dashPassed),
        dashFailedEndPending: Boolean(ps.dashFailedEndPending),
        dashAllowanceInches: isFiniteNumber(ps.dashAllowanceInches)
          ? Math.max(0, roundCoord(ps.dashAllowanceInches))
          : 0,
        dashUsedInches: isFiniteNumber(ps.dashUsedInches)
          ? Math.max(0, roundCoord(ps.dashUsedInches))
          : 0,
        ...(ps.dashActionClosed ? { dashActionClosed: true } : {}),
        activeDragMode: validDragModes.has(
          ps.activeDragMode as ActiveDragAllowanceMode
        )
          ? (ps.activeDragMode as ActiveDragAllowanceMode)
          : "idle",
        shootUsed: Boolean(ps.shootUsed),
        shootWasAssault: Boolean(ps.shootWasAssault),
        shootWasHeavy: Boolean(ps.shootWasHeavy),
        fightUsed: Boolean(ps.fightUsed),
        ...(Array.isArray(ps.fightWeaponsUsed)
          ? {
              fightWeaponsUsed: ps.fightWeaponsUsed.filter(
                (x): x is string => typeof x === "string"
              ),
            }
          : {}),
        spellsCastIds: Array.isArray(ps.spellsCastIds)
          ? ps.spellsCastIds.filter((x): x is string => typeof x === "string")
          : [],
        taediumRiskyPending: Boolean(ps.taediumRiskyPending),
        ...(ps.charmOfAcediaPending ? { charmOfAcediaPending: true } : {}),
        ...(ps.reloadEndPending ? { reloadEndPending: true } : {}),
        ...(ps.divingChargeBonusPending ? { divingChargeBonusPending: true } : {}),
        appliedTriggers: Array.isArray(ps.appliedTriggers)
          ? ps.appliedTriggers.filter((x): x is string => typeof x === "string")
          : [],
        ...(pMovePose !== undefined ? { moveStartPose: pMovePose } : {}),
        ...(pDashPose !== undefined ? { dashStartPose: pDashPose } : {}),
      };
    };

    const validPartnerId =
      typeof a.fireteamPartnerId === "string" && units[a.fireteamPartnerId]
        ? a.fireteamPartnerId
        : null;

    return {
      unitId: a.unitId,
      fireteamPartnerId: validPartnerId,
      ...(validPartnerId
        ? {
            fireteamPartnerSnapshot: parsePartnerSnapshot(
              a.fireteamPartnerSnapshot
            ),
          }
        : {}),
      ...(Array.isArray(a.jointHitTargetIds)
        ? {
            jointHitTargetIds: a.jointHitTargetIds.filter(
              (x): x is string => typeof x === "string"
            ),
          }
        : {}),
      ...(typeof a.beganActivationDown === "boolean"
        ? { beganActivationDown: a.beganActivationDown }
        : {}),
      refereeOverride: Boolean(a.refereeOverride),
      downDecision: validDownDecisions.has(a.downDecision as DownStandDecision)
        ? (a.downDecision as DownStandDecision)
        : "stood_free",
      stoodUpFromDown: Boolean(a.stoodUpFromDown),
      movementSlot: validSlots.has(a.movementSlot as ActiveMovementSlot)
        ? (a.movementSlot as ActiveMovementSlot)
        : null,
      moveAllowanceInches: isFiniteNumber(a.moveAllowanceInches)
        ? Math.max(0, roundCoord(a.moveAllowanceInches))
        : 0,
      moveUsedInches: isFiniteNumber(a.moveUsedInches)
        ? Math.max(0, roundCoord(a.moveUsedInches))
        : 0,
      ...(a.moveActionClosed ? { moveActionClosed: true } : {}),
      ...(typeof a.declaredChargeTargetId === "string" && units[a.declaredChargeTargetId]
        ? { declaredChargeTargetId: a.declaredChargeTargetId }
        : a.declaredChargeTargetId === null
        ? { declaredChargeTargetId: null }
        : {}),
      ...(typeof a.chargeSucceeded === "boolean"
        ? { chargeSucceeded: a.chargeSucceeded }
        : a.chargeSucceeded === null
        ? { chargeSucceeded: null }
        : {}),
      chargeTargetIds: Array.isArray(a.chargeTargetIds)
        ? a.chargeTargetIds.filter(
            (id): id is string => typeof id === "string" && Boolean(units[id])
          )
        : [],
      chargeBonusRoll: isFiniteNumber(a.chargeBonusRoll)
        ? Math.round(a.chargeBonusRoll)
        : null,
      dashAttempted: Boolean(a.dashAttempted),
      dashPassed: Boolean(a.dashPassed),
      dashFailedEndPending: Boolean(a.dashFailedEndPending),
      dashAllowanceInches: isFiniteNumber(a.dashAllowanceInches)
        ? Math.max(0, roundCoord(a.dashAllowanceInches))
        : 0,
      dashUsedInches: isFiniteNumber(a.dashUsedInches)
        ? Math.max(0, roundCoord(a.dashUsedInches))
        : 0,
      ...(a.dashActionClosed ? { dashActionClosed: true } : {}),
      activeDragMode: validDragModes.has(
        a.activeDragMode as ActiveDragAllowanceMode
      )
        ? (a.activeDragMode as ActiveDragAllowanceMode)
        : "idle",
      shootUsed: Boolean(a.shootUsed),
      shootWasAssault: Boolean(a.shootWasAssault),
      shootWasHeavy: Boolean(a.shootWasHeavy),
      fightUsed: Boolean(a.fightUsed),
      ...(Array.isArray(a.fightWeaponsUsed)
        ? {
            fightWeaponsUsed: a.fightWeaponsUsed.filter(
              (x): x is string => typeof x === "string"
            ),
          }
        : {}),
      spellsCastIds: Array.isArray(a.spellsCastIds)
        ? a.spellsCastIds.filter((x): x is string => typeof x === "string")
        : [],
      taediumRiskyPending: Boolean(a.taediumRiskyPending),
      ...(a.charmOfAcediaPending ? { charmOfAcediaPending: true } : {}),
      ...(a.reloadEndPending ? { reloadEndPending: true } : {}),
      ...(a.divingChargeBonusPending ? { divingChargeBonusPending: true } : {}),
      appliedTriggers: Array.isArray(a.appliedTriggers)
        ? a.appliedTriggers.filter((x): x is string => typeof x === "string")
        : [],
      ...(moveStartPose !== undefined ? { moveStartPose } : {}),
      ...(dashStartPose !== undefined ? { dashStartPose } : {}),
    };
  };

  const parsedMatchConfig: MatchConfig | undefined =
    s.matchConfig &&
    typeof s.matchConfig === "object" &&
    !Array.isArray(s.matchConfig) &&
    typeof (s.matchConfig as MatchConfig).scenarioId === "string" &&
    typeof (s.matchConfig as MatchConfig).scenarioName === "string" &&
    isFiniteNumber((s.matchConfig as MatchConfig).seed)
      ? structuredClone(s.matchConfig as MatchConfig)
      : undefined;

  const parsedScenarioState: ScenarioRuntimeState | undefined =
    s.scenarioState &&
    typeof s.scenarioState === "object" &&
    !Array.isArray(s.scenarioState) &&
    typeof (s.scenarioState as ScenarioRuntimeState).phase === "string"
      ? structuredClone(s.scenarioState as ScenarioRuntimeState)
      : undefined;

  const parsedForcedNextActivation =
    s.forcedNextActivation &&
    typeof s.forcedNextActivation === "object" &&
    !Array.isArray(s.forcedNextActivation) &&
    ((s.forcedNextActivation as { side?: unknown }).side === "south" ||
      (s.forcedNextActivation as { side?: unknown }).side === "north") &&
    typeof (s.forcedNextActivation as { unitId?: unknown }).unitId === "string" &&
    Boolean(units[(s.forcedNextActivation as { unitId: string }).unitId])
      ? {
          side: (s.forcedNextActivation as { side: Side }).side,
          unitId: (s.forcedNextActivation as { unitId: string }).unitId,
          ...((s.forcedNextActivation as { resumeSideAfter?: unknown }).resumeSideAfter ===
            "south" ||
          (s.forcedNextActivation as { resumeSideAfter?: unknown }).resumeSideAfter ===
            "north"
            ? {
                resumeSideAfter: (
                  s.forcedNextActivation as { resumeSideAfter: Side }
                ).resumeSideAfter,
              }
            : {}),
          ...(typeof (s.forcedNextActivation as { reason?: unknown }).reason ===
            "string" &&
          (s.forcedNextActivation as { reason: string }).reason.trim()
            ? {
                reason: (s.forcedNextActivation as { reason: string }).reason.trim(),
              }
            : {}),
        }
      : undefined;

  const parsedForcedFirstMoveCompulsion =
    s.forcedFirstMoveCompulsion &&
    typeof s.forcedFirstMoveCompulsion === "object" &&
    !Array.isArray(s.forcedFirstMoveCompulsion) &&
    ((s.forcedFirstMoveCompulsion as { targetSide?: unknown }).targetSide === "south" ||
      (s.forcedFirstMoveCompulsion as { targetSide?: unknown }).targetSide === "north") &&
    typeof (s.forcedFirstMoveCompulsion as { towardsUnitId?: unknown }).towardsUnitId ===
      "string" &&
    typeof (s.forcedFirstMoveCompulsion as { forbidAttackUnitId?: unknown })
      .forbidAttackUnitId === "string" &&
    isFiniteNumber((s.forcedFirstMoveCompulsion as { turn?: unknown }).turn)
      ? {
          targetSide: (s.forcedFirstMoveCompulsion as { targetSide: Side }).targetSide,
          towardsUnitId: (
            s.forcedFirstMoveCompulsion as { towardsUnitId: string }
          ).towardsUnitId,
          forbidAttackUnitId: (
            s.forcedFirstMoveCompulsion as { forbidAttackUnitId: string }
          ).forbidAttackUnitId,
          turn: Math.max(
            1,
            Math.round((s.forcedFirstMoveCompulsion as { turn: number }).turn)
          ),
          label:
            typeof (s.forcedFirstMoveCompulsion as { label?: unknown }).label ===
              "string" &&
            (s.forcedFirstMoveCompulsion as { label: string }).label.trim()
              ? (s.forcedFirstMoveCompulsion as { label: string }).label.trim()
              : "Compelled Move",
        }
      : undefined;

  const parsedPendingReaction =
    s.pendingReaction &&
    typeof s.pendingReaction === "object" &&
    !Array.isArray(s.pendingReaction) &&
    typeof (s.pendingReaction as { id?: unknown }).id === "string" &&
    typeof (s.pendingReaction as { kind?: unknown }).kind === "string" &&
    ((s.pendingReaction as { awaitingSide?: unknown }).awaitingSide === "south" ||
      (s.pendingReaction as { awaitingSide?: unknown }).awaitingSide === "north") &&
    typeof (s.pendingReaction as { actorUnitId?: unknown }).actorUnitId === "string"
      ? structuredClone(s.pendingReaction as NonNullable<MatchState["pendingReaction"]>)
      : undefined;

  const parsedInterruptStack = Array.isArray(s.interruptStack)
    ? (s.interruptStack
        .filter(
          (f): f is NonNullable<MatchState["interruptStack"]>[number] =>
            Boolean(f) &&
            typeof f === "object" &&
            !Array.isArray(f) &&
            typeof (f as { frameId?: unknown }).frameId === "string" &&
            typeof (f as { kind?: unknown }).kind === "string" &&
            ((f as { controllerSide?: unknown }).controllerSide === "south" ||
              (f as { controllerSide?: unknown }).controllerSide === "north") &&
            typeof (f as { sourceUnitId?: unknown }).sourceUnitId === "string" &&
            typeof (f as { dedupKey?: unknown }).dedupKey === "string" &&
            typeof (f as { title?: unknown }).title === "string" &&
            Array.isArray((f as { options?: unknown }).options)
        )
        .map((f) => structuredClone(f)))
    : undefined;

  const parsedResolvedInterruptDedupKeys = Array.isArray(
    s.resolvedInterruptDedupKeys
  )
    ? s.resolvedInterruptDedupKeys.filter(
        (k): k is string => typeof k === "string" && k.trim().length > 0
      )
    : undefined;

  let parsedOffBoardReserves: MatchState["offBoardReserves"];
  if (
    s.offBoardReserves &&
    typeof s.offBoardReserves === "object" &&
    !Array.isArray(s.offBoardReserves)
  ) {
    const validRosterIds = new Set([
      ...southParsed.profiles.map((p) => p.id),
      ...northParsed.profiles.map((p) => p.id),
    ]);
    const cleanedReserves: NonNullable<MatchState["offBoardReserves"]> = {};
    for (const [uid, rawEntry] of Object.entries(s.offBoardReserves)) {
      if (!validRosterIds.has(uid) || units[uid]) continue;
      if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as {
        side?: unknown;
        minTurn?: unknown;
        label?: unknown;
        blockedTurn?: unknown;
      };
      if (entry.side !== "south" && entry.side !== "north") continue;
      const minTurn = isFiniteNumber(entry.minTurn)
        ? Math.max(1, Math.trunc(entry.minTurn))
        : 2;
      const label =
        typeof entry.label === "string" && entry.label.trim()
          ? entry.label.trim()
          : "Reserve";
      cleanedReserves[uid] = {
        side: entry.side,
        minTurn,
        label,
        ...(isFiniteNumber(entry.blockedTurn)
          ? { blockedTurn: Math.max(1, Math.trunc(entry.blockedTurn)) }
          : {}),
      };
    }
    if (Object.keys(cleanedReserves).length > 0) {
      parsedOffBoardReserves = cleanedReserves;
    }
  }

  const parsedActionLog = Array.isArray(s.actionLog)
    ? (s.actionLog.filter(
        (a) =>
          Boolean(a) &&
          typeof a === "object" &&
          !Array.isArray(a) &&
          typeof (a as { type?: unknown }).type === "string" &&
          ((a as { side?: unknown }).side === "south" ||
            (a as { side?: unknown }).side === "north")
      ) as NonNullable<MatchState["actionLog"]>)
    : undefined;

  const parseJointActivation = (rawJoint: unknown): JointActivationState | null => {
    if (!rawJoint || typeof rawJoint !== "object" || Array.isArray(rawJoint)) {
      return null;
    }
    const j = rawJoint as Partial<JointActivationState>;
    if (
      !Array.isArray(j.unitIds) ||
      j.unitIds.length !== 2 ||
      typeof j.unitIds[0] !== "string" ||
      typeof j.unitIds[1] !== "string" ||
      !units[j.unitIds[0]] ||
      !units[j.unitIds[1]] ||
      j.unitIds[0] === j.unitIds[1]
    ) {
      return null;
    }
    const endPolicy: JointActivationEndPolicy =
      j.endPolicy === "independent_carry_on" ? "independent_carry_on" : "shared";
    const endedUnitIds = Array.isArray(j.endedUnitIds)
      ? Array.from(
          new Set(
            j.endedUnitIds.filter(
              (id): id is string =>
                typeof id === "string" &&
                (id === j.unitIds![0] || id === j.unitIds![1])
            )
          )
        )
      : [];
    const hitsInflictedByUnitId: Record<string, string[]> = {};
    if (
      j.hitsInflictedByUnitId &&
      typeof j.hitsInflictedByUnitId === "object" &&
      !Array.isArray(j.hitsInflictedByUnitId)
    ) {
      for (const [uid, rawList] of Object.entries(j.hitsInflictedByUnitId)) {
        if (!Array.isArray(rawList)) continue;
        hitsInflictedByUnitId[uid] = Array.from(
          new Set(rawList.filter((x): x is string => typeof x === "string" && x.trim().length > 0))
        );
      }
    }
    let preActivationSnapshots:
      | Record<string, JointActivationUnitResetSnapshot>
      | undefined;
    if (
      j.preActivationSnapshots &&
      typeof j.preActivationSnapshots === "object" &&
      !Array.isArray(j.preActivationSnapshots)
    ) {
      const snaps: Record<string, JointActivationUnitResetSnapshot> = {};
      for (const [uid, rawSnap] of Object.entries(j.preActivationSnapshots)) {
        if (!rawSnap || typeof rawSnap !== "object" || Array.isArray(rawSnap)) continue;
        const rs = rawSnap as Partial<JointActivationUnitResetSnapshot>;
        if (
          !isFiniteNumber(rs.x) ||
          !isFiniteNumber(rs.y) ||
          !isFiniteNumber(rs.z) ||
          !isFiniteNumber(rs.rot)
        ) {
          continue;
        }
        const m: Record<string, number> = {};
        if (rs.markers && typeof rs.markers === "object" && !Array.isArray(rs.markers)) {
          for (const [mk, mv] of Object.entries(rs.markers)) {
            if (isFiniteNumber(mv) && mv > 0) m[mk] = Math.round(mv);
          }
        }
        snaps[uid] = {
          x: roundCoord(rs.x),
          y: roundCoord(rs.y),
          z: roundCoord(rs.z),
          rot: roundCoord(normalizeDegrees(rs.rot)),
          markers: m,
          flags: Array.isArray(rs.flags)
            ? rs.flags.filter((f): f is string => typeof f === "string")
            : [],
        };
      }
      if (Object.keys(snaps).length > 0) {
        preActivationSnapshots = snaps;
      }
    }
    return {
      unitIds: [j.unitIds[0], j.unitIds[1]],
      endPolicy,
      endedUnitIds,
      hitsInflictedByUnitId,
      ...(j.nonRiskyJointRolls ? { nonRiskyJointRolls: true } : {}),
      ...(typeof j.ruleLabel === "string" && j.ruleLabel.trim()
        ? { ruleLabel: j.ruleLabel.trim() }
        : {}),
      ...(preActivationSnapshots ? { preActivationSnapshots } : {}),
    };
  };

  const parsedActiveActivation = parseActiveActivation(s.activeActivation);
  const parsedJointActivation = parsedActiveActivation
    ? parseJointActivation(s.jointActivation)
    : null;

  const normalized: MatchState = {
    schemaVersion: 1,
    rulesetId: s.rulesetId,
    board: {
      width: boardRaw.width,
      height: boardRaw.height,
    },
    turn: isFiniteNumber(s.turn) ? Math.max(1, Math.round(s.turn)) : 1,
    maxTurns: isFiniteNumber(s.maxTurns)
      ? Math.max(1, Math.round(s.maxTurns))
      : 6,
    activeSide,
    sideState: {
      south: parseSideWarbandState(rawSideState.south),
      north: parseSideWarbandState(rawSideState.north),
    },
    activeActivation: parsedActiveActivation,
    jointActivation: parsedJointActivation,
    ...(parsedForcedNextActivation
      ? { forcedNextActivation: parsedForcedNextActivation }
      : {}),
    ...(parsedForcedFirstMoveCompulsion
      ? { forcedFirstMoveCompulsion: parsedForcedFirstMoveCompulsion }
      : {}),
    ...(parsedPendingReaction ? { pendingReaction: parsedPendingReaction } : {}),
    ...(parsedInterruptStack && parsedInterruptStack.length > 0
      ? { interruptStack: parsedInterruptStack }
      : {}),
    ...(parsedResolvedInterruptDedupKeys &&
    parsedResolvedInterruptDedupKeys.length > 0
      ? { resolvedInterruptDedupKeys: parsedResolvedInterruptDedupKeys }
      : {}),
    ...(parsedOffBoardReserves
      ? { offBoardReserves: parsedOffBoardReserves }
      : {}),
    ...(parsedMatchConfig ? { matchConfig: parsedMatchConfig } : {}),
    ...(parsedScenarioState ? { scenarioState: parsedScenarioState } : {}),
    ...(isFiniteNumber(s.rngCursor)
      ? { rngCursor: Math.max(0, Math.trunc(s.rngCursor)) }
      : {}),
    vp: {
      south: isFiniteNumber(vpRaw.south)
        ? Math.max(0, Math.round(vpRaw.south))
        : 0,
      north: isFiniteNumber(vpRaw.north)
        ? Math.max(0, Math.round(vpRaw.north))
        : 0,
    },
    deedsVp: {
      south: isFiniteNumber(deedsRaw.south)
        ? Math.max(0, Math.round(deedsRaw.south))
        : 0,
      north: isFiniteNumber(deedsRaw.north)
        ? Math.max(0, Math.round(deedsRaw.north))
        : 0,
    },
    sidePools: {
      south: parsePoolRecord(poolsRaw.south),
      north: parsePoolRecord(poolsRaw.north),
    },
    deploymentZones,
    terrain,
    scenarioMarkers,
    rosters: {
      south: {
        name:
          typeof rostersRaw.south.name === "string" &&
          rostersRaw.south.name.trim()
            ? rostersRaw.south.name.trim()
            : "South Force",
        ...(typeof rostersRaw.south.faction === "string"
          ? { faction: rostersRaw.south.faction }
          : {}),
        profiles: southParsed.profiles,
      },
      north: {
        name:
          typeof rostersRaw.north.name === "string" &&
          rostersRaw.north.name.trim()
            ? rostersRaw.north.name.trim()
            : "North Force",
        ...(typeof rostersRaw.north.faction === "string"
          ? { faction: rostersRaw.north.faction }
          : {}),
        profiles: northParsed.profiles,
      },
    },
    units,
    rollLog: normalizeRollLog(s.rollLog),
    combatLog: Array.isArray(s.combatLog)
      ? (s.combatLog
          .filter(
            (e): e is CombatLogEntry =>
              Boolean(e) &&
              typeof e === "object" &&
              typeof (e as CombatLogEntry).id === "string" &&
              typeof (e as CombatLogEntry).attackerLabel === "string" &&
              Array.isArray((e as CombatLogEntry).targets)
          )
          .slice(0, MAX_COMBAT_LOG_ENTRIES) as CombatLogEntry[])
      : [],
    ...(parsedActionLog ? { actionLog: parsedActionLog } : {}),
    note: typeof s.note === "string" ? s.note : "",
  };

  return { ok: true, state: normalized };
}

export function parseAndValidateMatchStateJson(
  rawJson: string
): { ok: true; state: MatchState } | { ok: false; error: string } {
  const trimmed = rawJson.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    return { ok: false, error: "JSON input is empty." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Malformed JSON";
    return { ok: false, error: `JSON Parse Error: ${msg}` };
  }
  return validateAndNormalizeMatchState(parsed);
}

export class EngineStore {
  private ruleset: RulesetConstants;
  private state: MatchState;
  private undoStack: MatchState[] = [];
  private redoStack: MatchState[] = [];
  private gestureSnapshot: MatchState | null = null;

  // Transient UI state (not serialized into MatchState)
  private selection: EntitySelection = null;
  private selectionFocusSeq = 0;
  private auraMode: AuraDisplayMode = "all";
  private auraModeManuallySet = false;
  private disabledAuraRadii = new Set<number>();
  private moveCapMode: MoveCapMode = "clamp";
  private autoSnapZ = true;
  private showMeleeRange = false;
  private threatMode: ThreatDisplayMode = "off";
  private showMoveLoS = true;
  private assistEnabled = true;
  private xrayToggled = false;
  private xrayMomentaryHeld = false;
  private legendOpen = false;
  private labelMode: CanvasLabelMode = "clean";
  private terrainSinglePartEditMode = false;
  private losPair: LoSPair | null = null;
  private losPinned = false;
  private forcedMoveConfig: ForcedMoveConfig = {
    active: false,
    mode: "push_pull",
  };
  private canvasPickMode: CanvasPickMode = null;
  private combatTargeting: CombatTargetingState | null = null;
  private stagedMove: StagedMoveGhost | null = null;
  private hoveredDeployUnitId: string | null = null;
  private highlightedObjectiveId: string | null = null;
  private refereeOverride = false;
  private checkpoints: SavedCheckpoint[] = [];
  private scenarioHooks: ScenarioEngineLifecycleHooks | null = null;
  private stateRevision = 0;
  private lastChangeKind: StoreChangeKind = "init";

  private listeners = new Set<() => void>();

  constructor(ruleset: RulesetConstants) {
    this.ruleset = ruleset;
    this.state = this.loadFromLocalStorage() ?? createBlankMatchState(ruleset);
    this.checkpoints = this.loadCheckpointsFromStorage();
    this.syncAutoAuraDeclutter();
  }

  /* ==========================================================================
   * Subscriptions & Read Accessors
   * ======================================================================== */

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  getRuleset(): RulesetConstants {
    return this.ruleset;
  }

  /** Monotonic revision incremented strictly on committed MatchState transitions (undo/redo/mutations). */
  getStateRevision(): number {
    return this.stateRevision;
  }

  /** Transient runtime classification of the latest store transition (zero MatchState fields). */
  getLastChangeKind(): StoreChangeKind {
    return this.lastChangeKind;
  }

  getState(): MatchState {
    return this.state;
  }

  getSelection(): EntitySelection {
    return this.selection;
  }

  getSelectionFocusSeq(): number {
    return this.selectionFocusSeq;
  }

  getAuraMode(): AuraDisplayMode {
    return this.auraMode;
  }

  getMoveCapMode(): MoveCapMode {
    return this.moveCapMode;
  }

  getAutoSnapZ(): boolean {
    return this.autoSnapZ;
  }

  getShowMeleeRange(): boolean {
    return this.showMeleeRange;
  }

  getThreatMode(): ThreatDisplayMode {
    return this.threatMode;
  }

  getShowThreatRings(): boolean {
    return this.threatMode !== "off";
  }

  getShowMoveLoS(): boolean {
    return this.showMoveLoS;
  }

  getStagedMove(): StagedMoveGhost | null {
    return this.stagedMove;
  }

  getAssistEnabled(): boolean {
    return this.assistEnabled;
  }

  isXRayActive(): boolean {
    return this.xrayToggled || this.xrayMomentaryHeld;
  }

  getXRayToggled(): boolean {
    return this.xrayToggled;
  }

  isLegendOpen(): boolean {
    return this.legendOpen;
  }

  getLabelMode(): CanvasLabelMode {
    return this.labelMode;
  }

  getTerrainSinglePartEditMode(): boolean {
    return this.terrainSinglePartEditMode;
  }

  getLoSPair(): LoSPair | null {
    return this.losPair;
  }

  getLoSPinned(): boolean {
    return this.losPinned;
  }

  getForcedMoveConfig(): ForcedMoveConfig {
    return this.forcedMoveConfig;
  }

  getCanvasPickMode(): CanvasPickMode {
    return this.canvasPickMode;
  }

  getCombatTargeting(): CombatTargetingState | null {
    return this.combatTargeting;
  }

  getHoveredDeployUnitId(): string | null {
    return this.hoveredDeployUnitId;
  }

  getHighlightedObjectiveId(): string | null {
    return this.highlightedObjectiveId;
  }

  getRefereeOverride(): boolean {
    return Boolean(
      this.refereeOverride || this.state.activeActivation?.refereeOverride
    );
  }

  getCheckpoints(): SavedCheckpoint[] {
    return this.checkpoints;
  }

  getMaxCheckpointSlots(): number {
    return MAX_CHECKPOINT_SLOTS;
  }

  isAuraRadiusEnabled(radiusInches: number): boolean {
    const key = roundCoord(radiusInches);
    return !this.disabledAuraRadii.has(key);
  }

  /**
   * Returns sorted unique positive aura radii currently present on active board tokens.
   */
  getActiveBoardAuraRadii(): number[] {
    const radiiSet = new Set<number>();
    const allProfiles = [
      ...this.state.rosters.south.profiles,
      ...this.state.rosters.north.profiles,
    ];
    for (const profile of allProfiles) {
      if (!this.state.units[profile.id]) continue;
      for (const aura of profile.auras) {
        if (aura.radiusInches > 0) {
          radiiSet.add(roundCoord(aura.radiusInches));
        }
      }
    }
    return Array.from(radiiSet).sort((a, b) => a - b);
  }

  findUnitProfile(unitId: string): UnitProfile | undefined {
    return (
      this.state.rosters.south.profiles.find((p) => p.id === unitId) ??
      this.state.rosters.north.profiles.find((p) => p.id === unitId)
    );
  }

  getNextUnitCode(side: Side): string {
    const prefix = side === "south" ? "S" : "N";
    const existingCodes = new Set(
      this.state.rosters[side].profiles.map((p) => p.code.toUpperCase())
    );
    let idx = 1;
    while (existingCodes.has(`${prefix}${idx}`)) {
      idx++;
    }
    return `${prefix}${idx}`;
  }

  getNextObjectiveLabel(): string {
    const existing = new Set(
      this.state.scenarioMarkers.map((m) => m.label.toUpperCase())
    );
    let idx = 1;
    while (existing.has(`O${idx}`)) {
      idx++;
    }
    return `O${idx}`;
  }

  /**
   * Builds active non-blocking (`!ooa`) 3D unit footprints from `draft` (optionally excluding `excludeUnitId`).
   */
  getActiveUnitFootprints(
    excludeUnitId?: string,
    draftState: MatchState = this.state
  ): UnitFootprint3D[] {
    const out: UnitFootprint3D[] = [];
    for (const p of [
      ...draftState.rosters.south.profiles,
      ...draftState.rosters.north.profiles,
    ]) {
      if (excludeUnitId && p.id === excludeUnitId) continue;
      const u = draftState.units[p.id];
      if (!u) continue;
      if (isUnitNonBlocking(u, this.ruleset.statusFlags)) continue;
      out.push({
        id: p.id,
        side: p.side,
        center: { x: u.x, y: u.y },
        rot: u.rot,
        base: p.base,
        z: u.z,
        effHeight: getEffectiveSilhouetteHeight(
          p,
          u,
          this.ruleset.statusFlags
        ),
      });
    }
    return out;
  }

  private sanitizeInitialMarkers(
    raw?: Record<string, number>
  ): Record<string, number> {
    const out: Record<string, number> = {};
    if (!raw) return out;
    for (const [markerId, val] of Object.entries(raw)) {
      if (typeof val !== "number" || !Number.isFinite(val)) continue;
      const def = this.ruleset.markerTypes.find((m) => m.id === markerId);
      const max = def?.max ?? 6;
      const clamped = Math.max(0, Math.min(max, Math.round(val)));
      if (clamped > 0) {
        out[markerId] = clamped;
      }
    }
    return out;
  }

  private resolveDraftUnitNonOverlap(
    draft: MatchState,
    unitId: string,
    approachFrom?: Point2D,
    opts?: { autoTerrainZ?: boolean; bypassLedgeBalance?: boolean }
  ): void {
    const u = draft.units[unitId];
    if (!u) return;
    if (isUnitNonBlocking(u, this.ruleset.statusFlags)) return;
    const profile =
      draft.rosters.south.profiles.find((p) => p.id === unitId) ??
      draft.rosters.north.profiles.find((p) => p.id === unitId);
    if (!profile) return;

    const effHeight = getEffectiveSilhouetteHeight(
      profile,
      u,
      this.ruleset.statusFlags
    );
    const blockers = this.getActiveUnitFootprints(unitId, draft);
    const isOverrideActive = Boolean(
      draft.activeActivation?.unitId === unitId &&
        draft.activeActivation.refereeOverride
    );

    if (opts?.autoTerrainZ) {
      const resolved3D = resolveLandingPosition3D({
        candidate: { x: u.x, y: u.y },
        rot: u.rot,
        base: profile.base,
        effHeight,
        terrain: draft.terrain,
        movementRules: this.ruleset.movement,
        blockers,
        board: draft.board,
        approachFrom,
        bypassLedgeBalance: opts.bypassLedgeBalance ?? isOverrideActive,
      });
      u.x = roundCoord(resolved3D.pos.x);
      u.y = roundCoord(resolved3D.pos.y);
      u.z = roundCoord(resolved3D.z);
    } else {
      const resolved = resolveNonOverlappingPosition({
        candidate: { x: u.x, y: u.y },
        rot: u.rot,
        base: profile.base,
        zEnd: u.z,
        effHeight,
        blockers,
        board: draft.board,
        approachFrom,
        terrain: draft.terrain,
        movementRules: this.ruleset.movement,
      });
      u.x = roundCoord(resolved.x);
      u.y = roundCoord(resolved.y);
    }

    for (const marker of draft.scenarioMarkers) {
      if (marker.carriedByUnitId === unitId) {
        marker.x = u.x;
        marker.y = u.y;
        marker.z = u.z;
      }
    }
  }

  /**
   * v1.1 Oval Anti-Pivot Rule: at the end of a normal Move or Dash, no point on an oval
   * model's final base footprint may finish further than its Movement/Dash allowance from
   * its starting base footprint (preventing 30x60mm pivot-stretching after or during moves).
   */
  private enforceActiveOvalAntiPivot(
    draft: MatchState,
    unitId: string,
    opts?: { autoTerrainZ?: boolean }
  ): void {
    if (this.forcedMoveConfig.active) return;
    const a = draft.activeActivation;
    if (!a || a.unitId !== unitId || a.refereeOverride) return;
    const u = draft.units[unitId];
    const profile =
      draft.rosters.south.profiles.find((p) => p.id === unitId) ??
      draft.rosters.north.profiles.find((p) => p.id === unitId);
    if (!u || !profile || profile.base.kind !== "oval") return;

    let startPose: { x: number; y: number; rot: number } | null | undefined =
      null;
    let reachCap = 0;

    if (
      a.activeDragMode === "dash" ||
      (a.dashPassed && a.dashStartPose && a.dashUsedInches > 1e-4)
    ) {
      startPose = a.dashStartPose;
      reachCap = a.dashAllowanceInches;
    } else if (
      a.activeDragMode !== "charge" &&
      a.activeDragMode !== "retreat" &&
      a.movementSlot !== "charge" &&
      a.movementSlot !== "retreat" &&
      (a.movementSlot === "move" ||
        a.activeDragMode === "move" ||
        a.moveUsedInches > 1e-4)
    ) {
      startPose = a.moveStartPose;
      reachCap = a.moveAllowanceInches;
    }

    if (!startPose || reachCap <= 0) return;

    const clampRes = clampCenterToBaseFootprintReach2D({
      startCenter: { x: startPose.x, y: startPose.y },
      startRot: startPose.rot,
      endCenter: { x: u.x, y: u.y },
      endRot: u.rot,
      base: profile.base,
      maxReachInches: reachCap,
    });

    if (clampRes.clamped) {
      u.x = roundCoord(clampRes.center.x);
      u.y = roundCoord(clampRes.center.y);
      this.resolveDraftUnitNonOverlap(
        draft,
        unitId,
        { x: startPose.x, y: startPose.y },
        opts
      );
    }
  }

  private syncAutoAuraDeclutter(): void {
    if (this.auraModeManuallySet) return;
    const activeCount = Object.keys(this.state.units).length;
    this.auraMode = activeCount > 8 ? "selected" : "all";
  }

  /* ==========================================================================
   * Persistence & 50-Step Undo / Redo Stack
   * ======================================================================== */

  private loadFromLocalStorage(): MatchState | null {
    try {
      const raw = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      const validated = validateAndNormalizeMatchState(parsed);
      if (validated.ok) {
        return validated.state;
      }
    } catch {
      // Ignore corrupt or unavailable localStorage
    }
    return null;
  }

  private saveToLocalStorage(): void {
    try {
      window.localStorage.setItem(
        AUTOSAVE_STORAGE_KEY,
        JSON.stringify(this.state)
      );
    } catch {
      // Ignore quota / storage errors silently
    }
  }

  private pushUndoSnapshot(snapshot: MatchState): void {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > MAX_HISTORY_STEPS) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.stateRevision += 1;
  }

  /**
   * Replaces the entire MatchState atomically (e.g. from pure `applyMatchAction` packets),
   * recording a single Undo snapshot (`Ctrl+Z` compatible), incrementing `stateRevision`,
   * and auto-saving to localStorage.
   */
  replaceMatchState(nextState: MatchState): boolean {
    this.gestureSnapshot = null;
    const before = cloneMatchState(this.state);
    const cleanNext = cloneMatchState(nextState);
    if (statesEqual(before, cleanNext)) {
      return false;
    }
    const prevPhase = before.scenarioState?.phase ?? null;
    const prevActiveUnitId = before.activeActivation?.unitId ?? null;
    const prevActiveSide = before.activeSide ?? null;
    this.state = cleanNext;
    const nextPhase = this.state.scenarioState?.phase ?? null;
    const nextActiveUnitId = this.state.activeActivation?.unitId ?? null;
    const nextActiveSide = this.state.activeSide ?? null;
    if (
      nextPhase !== prevPhase ||
      nextActiveUnitId !== prevActiveUnitId ||
      nextActiveSide !== prevActiveSide
    ) {
      this.combatTargeting = null;
      this.stagedMove = null;
      if (nextPhase !== "deployment") {
        this.hoveredDeployUnitId = null;
      }
      if (nextPhase !== "post_deploy_secret") {
        this.highlightedObjectiveId = null;
      }
    }
    if (nextActiveUnitId && nextActiveUnitId !== prevActiveUnitId) {
      this.selection = { kind: "unit", id: nextActiveUnitId };
      this.selectionFocusSeq += 1;
    }
    this.lastChangeKind = "mutation";
    this.pushUndoSnapshot(before);
    this.syncAutoAuraDeclutter();
    this.validateSelectionExists();
    this.saveToLocalStorage();
    this.emit();
    return true;
  }

  /**
   * Commits an externally computed combat state transition (e.g. multi-step combat or
   * interactive ledge-fall check), invoking registered rules-agnostic scenario lifecycle
   * hooks (`onCombatSubAttackCommitted`, `onActivationEnded`, `onUnitMarkersOrFlagsChanged`)
   * inside the same atomic Undo snapshot.
   */
  commitExternalCombatResult(
    nextState: MatchState,
    hookCtx?: {
      attackerId: string;
      actionMode: "shoot" | "fight" | "free_strike" | "torture" | "spell";
      isMeleeAttack?: boolean;
      isTrueAttack?: boolean;
      unitDeltas?: readonly {
        unitId: string;
        markerDeltas: Record<string, number>;
        addFlags: string[];
        removeFlags: string[];
        movedTo?: { x: number; y: number; z: number };
      }[];
      combatLogEntry?: CombatLogEntry | null;
      activationEndedUnitId?: string | null;
    }
  ): boolean {
    const before = cloneMatchState(this.state);
    const draft = cloneMatchState(nextState);
    if (draft.scenarioState && this.scenarioHooks) {
      if (hookCtx?.combatLogEntry) {
        this.scenarioHooks.onCombatSubAttackCommitted?.({
          draft,
          before,
          ruleset: this.ruleset,
          attackerId: hookCtx.attackerId,
          actionMode: hookCtx.actionMode,
          isMeleeAttack: hookCtx.isMeleeAttack,
          isTrueAttack: hookCtx.isTrueAttack,
          unitDeltas: hookCtx.unitDeltas ?? [],
          combatLogEntry: hookCtx.combatLogEntry,
        });
      }
      if (hookCtx?.activationEndedUnitId) {
        this.scenarioHooks.onActivationEnded?.({
          draft,
          ruleset: this.ruleset,
          unitId: hookCtx.activationEndedUnitId,
        });
      }
      this.scenarioHooks.onUnitMarkersOrFlagsChanged?.({
        draft,
        before,
        ruleset: this.ruleset,
      });
    }
    return this.replaceMatchState(draft);
  }

  /**
   * Switches a match side between `"human"` and `"ai"` controller mid-match (Undoable).
   */
  setSideController(side: Side, controller: SideControllerKind): void {
    this.mutate((draft) => {
      if (!draft.matchConfig) return;
      const cur = draft.matchConfig.controllers ?? {
        south: "human",
        north: "human",
      };
      draft.matchConfig.controllers = {
        south: cur.south,
        north: cur.north,
        [side]: controller,
      };
    });
  }

  registerScenarioHooks(hooks: ScenarioEngineLifecycleHooks | null): void {
    this.scenarioHooks = hooks;
  }

  /**
   * Public centralized mutation entrypoint for structured scenario/match phase transitions.
   * Commits inside a single 50-step Undo snapshot and auto-saves to localStorage.
   */
  applyMatchStateMutation(
    mutator: (draft: MatchState) => void,
    opts?: MutationOptions
  ): void {
    this.mutate(mutator, opts);
  }

  /**
   * Executes a centralized mutation on `this.state`.
   * When `opts.commit` is true (default), records a single Undo snapshot and auto-saves.
   */
  private mutate(
    mutator: (draft: MatchState) => void,
    opts?: MutationOptions
  ): void {
    const shouldCommit = opts?.commit ?? true;
    const before = shouldCommit ? cloneMatchState(this.state) : null;
    const prevPhase = this.state.scenarioState?.phase ?? null;
    const prevActiveUnitId = this.state.activeActivation?.unitId ?? null;
    const prevActiveSide = this.state.activeSide ?? null;

    mutator(this.state);

    if (shouldCommit && this.scenarioHooks?.onUnitMarkersOrFlagsChanged && this.state.scenarioState) {
      this.scenarioHooks.onUnitMarkersOrFlagsChanged({
        draft: this.state,
        before: before ?? this.state,
        ruleset: this.ruleset,
      });
    }

    const nextPhase = this.state.scenarioState?.phase ?? null;
    const nextActiveUnitId = this.state.activeActivation?.unitId ?? null;
    const nextActiveSide = this.state.activeSide ?? null;
    if (
      nextPhase !== prevPhase ||
      nextActiveUnitId !== prevActiveUnitId ||
      nextActiveSide !== prevActiveSide
    ) {
      this.combatTargeting = null;
      this.stagedMove = null;
      if (nextPhase !== "deployment") {
        this.hoveredDeployUnitId = null;
      }
      if (nextPhase !== "post_deploy_secret") {
        this.highlightedObjectiveId = null;
      }
    }
    if (nextActiveUnitId && nextActiveUnitId !== prevActiveUnitId) {
      this.selection = { kind: "unit", id: nextActiveUnitId };
      this.selectionFocusSeq += 1;
    }

    if (shouldCommit && before) {
      if (!statesEqual(before, this.state)) {
        this.lastChangeKind = "mutation";
        this.pushUndoSnapshot(before);
        this.saveToLocalStorage();
      }
    }

    this.syncAutoAuraDeclutter();
    this.validateSelectionExists();
    this.emit();
  }

  /**
   * Opens a continuous pointer gesture (such as dragging a token or polygon vertex).
   * Intermediate mutations should pass `{ commit: false }`, followed by `commitGesture()` on `pointerup`.
   */
  beginGesture(): void {
    if (!this.gestureSnapshot) {
      this.gestureSnapshot = cloneMatchState(this.state);
    }
  }

  commitGesture(): void {
    if (!this.gestureSnapshot) return;
    const before = this.gestureSnapshot;
    this.gestureSnapshot = null;

    if (!statesEqual(before, this.state)) {
      this.lastChangeKind = "mutation";
      this.pushUndoSnapshot(before);
      this.saveToLocalStorage();
      this.emit();
    }
  }

  cancelGesture(): void {
    if (!this.gestureSnapshot) return;
    this.state = this.gestureSnapshot;
    this.gestureSnapshot = null;
    this.stateRevision += 1;
    this.lastChangeKind = "cancel_gesture";
    this.validateSelectionExists();
    this.emit();
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getUndoCount(): number {
    return this.undoStack.length;
  }

  getRedoCount(): number {
    return this.redoStack.length;
  }

  undo(): void {
    this.gestureSnapshot = null;
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(cloneMatchState(this.state));
    if (this.redoStack.length > MAX_HISTORY_STEPS) {
      this.redoStack.shift();
    }
    this.state = prev;
    this.stateRevision += 1;
    this.lastChangeKind = "undo";
    this.syncAutoAuraDeclutter();
    this.validateSelectionExists();
    this.saveToLocalStorage();
    this.emit();
  }

  redo(): void {
    this.gestureSnapshot = null;
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(cloneMatchState(this.state));
    if (this.undoStack.length > MAX_HISTORY_STEPS) {
      this.undoStack.shift();
    }
    this.state = next;
    this.stateRevision += 1;
    this.lastChangeKind = "redo";
    this.syncAutoAuraDeclutter();
    this.validateSelectionExists();
    this.saveToLocalStorage();
    this.emit();
  }

  private validateSelectionExists(): void {
    if (this.selection) {
      const { kind, id } = this.selection;
      let exists = false;
      if (kind === "unit") {
        // Retain unit selection for undeployed roster units on the Deployment Bench as well as deployed board tokens
        exists = Boolean(this.findUnitProfile(id));
      } else if (kind === "terrain") {
        exists = this.state.terrain.some((t) => t.id === id);
      } else if (kind === "marker") {
        exists = this.state.scenarioMarkers.some((m) => m.id === id);
      } else if (kind === "dz") {
        exists = this.state.deploymentZones.some((d) => d.id === id);
      }
      if (!exists) {
        this.selection = null;
      }
    }

    if (this.losPair) {
      const { observerId, targetId } = this.losPair;
      const obsValid = Boolean(
        this.state.units[observerId] && this.findUnitProfile(observerId)
      );
      const tgtValid = Boolean(
        this.state.units[targetId] && this.findUnitProfile(targetId)
      );
      if (!obsValid || !tgtValid || observerId === targetId) {
        this.losPair = null;
        this.losPinned = false;
      }
    }

    if (this.state.activeActivation) {
      const actId = this.state.activeActivation.unitId;
      const actUnit = this.state.units[actId];
      if (
        !actUnit ||
        !this.findUnitProfile(actId) ||
        isUnitNonBlocking(actUnit, this.ruleset.statusFlags)
      ) {
        this.state.activeActivation = null;
        this.state.jointActivation = null;
      } else if (this.state.activeActivation.fireteamPartnerId) {
        const partnerId = this.state.activeActivation.fireteamPartnerId;
        const pUnit = this.state.units[partnerId];
        if (
          !pUnit ||
          !this.findUnitProfile(partnerId) ||
          isUnitNonBlocking(pUnit, this.ruleset.statusFlags)
        ) {
          this.state.activeActivation.fireteamPartnerId = null;
          this.state.activeActivation.fireteamPartnerSnapshot = null;
        }
      }
    } else if (this.state.jointActivation) {
      this.state.jointActivation = null;
    }

    if (this.canvasPickMode) {
      if (this.canvasPickMode.kind === "deploy_unit") {
        if (!this.findUnitProfile(this.canvasPickMode.unitId)) {
          this.canvasPickMode = null;
        }
      } else if (this.canvasPickMode.kind === "redeploy_point") {
        if (
          !this.state.units[this.canvasPickMode.unitId] ||
          !this.findUnitProfile(this.canvasPickMode.unitId)
        ) {
          this.canvasPickMode = null;
        }
      } else if (this.canvasPickMode.kind === "place_scenario_marker") {
        if (this.state.scenarioState?.phase !== "pre_deploy_markers") {
          this.canvasPickMode = null;
        }
      } else if (this.canvasPickMode.kind === "deploy_reinforcement") {
        if (
          this.state.scenarioState?.phase !== "turn_start_reinforcements" ||
          !this.findUnitProfile(this.canvasPickMode.unitId)
        ) {
          this.canvasPickMode = null;
        }
      } else {
        const actorId =
          this.canvasPickMode.kind === "los_target"
            ? this.canvasPickMode.observerId
            : this.canvasPickMode.chargerId;
        if (!this.state.units[actorId] || !this.findUnitProfile(actorId)) {
          this.canvasPickMode = null;
        }
      }
    }

    if (this.combatTargeting) {
      const atkUnit = this.state.units[this.combatTargeting.attackerId];
      if (
        !atkUnit ||
        !this.findUnitProfile(this.combatTargeting.attackerId) ||
        isUnitNonBlocking(atkUnit, this.ruleset.statusFlags)
      ) {
        this.combatTargeting = null;
      }
    }

    if (this.stagedMove) {
      const st = this.stagedMove;
      const act = this.state.activeActivation;
      const u = this.state.units[st.unitId];
      const prof = this.findUnitProfile(st.unitId);
      const validPhase =
        Boolean(this.state.matchConfig) &&
        this.state.scenarioState?.phase === "activation";
      const overrideOn = Boolean(this.refereeOverride || act?.refereeOverride);
      const matchesActor =
        Boolean(act) &&
        (act!.unitId === st.unitId || act!.fireteamPartnerId === st.unitId);
      const isHumanSide = Boolean(
        prof && this.state.matchConfig?.controllers?.[prof.side] !== "ai"
      );
      const unitMovedExternally =
        !u ||
        Math.hypot(u.x - st.startPos.x, u.y - st.startPos.y) > 0.05 ||
        Math.abs(u.z - st.startZ) > 0.1;
      if (
        !validPhase ||
        !act ||
        overrideOn ||
        this.forcedMoveConfig.active ||
        !matchesActor ||
        !isHumanSide ||
        act.dashFailedEndPending ||
        act.reloadEndPending ||
        !u ||
        !prof ||
        isUnitNonBlocking(u, this.ruleset.statusFlags) ||
        unitMovedExternally
      ) {
        this.stagedMove = null;
      }
    }
  }

  /* ==========================================================================
   * View & Aura Controls
   * ======================================================================== */

  selectEntity(
    selection: EntitySelection,
    opts?: { forceFocus?: boolean; preservePickMode?: boolean }
  ): void {
    const same =
      this.selection?.kind === selection?.kind &&
      this.selection?.id === selection?.id;
    if (same) {
      if (opts?.forceFocus && selection !== null) {
        this.selectionFocusSeq += 1;
        this.emit();
      }
      return;
    }
    this.selection = selection;
    if (selection !== null) {
      this.selectionFocusSeq += 1;
    }
    if (!this.state.activeActivation) {
      this.forcedMoveConfig = { ...this.forcedMoveConfig, active: false };
    }
    if (!opts?.preservePickMode) {
      this.canvasPickMode = null;
    }
    this.validateSelectionExists();
    this.emit();
  }

  selectUnit(
    unitId: string | null,
    opts?: { forceFocus?: boolean; preservePickMode?: boolean }
  ): void {
    this.selectEntity(unitId ? { kind: "unit", id: unitId } : null, opts);
  }

  setAuraMode(mode: AuraDisplayMode, manual = false): void {
    if (manual) {
      this.auraModeManuallySet = true;
    }
    if (this.auraMode === mode) return;
    this.auraMode = mode;
    this.emit();
  }

  setMoveCapMode(mode: MoveCapMode): void {
    if (this.moveCapMode === mode) return;
    this.moveCapMode = mode;
    this.emit();
  }

  setAutoSnapZ(enabled: boolean): void {
    if (this.autoSnapZ === enabled) return;
    this.autoSnapZ = enabled;
    this.emit();
  }

  toggleAutoSnapZ(): void {
    this.autoSnapZ = !this.autoSnapZ;
    this.emit();
  }

  setShowMeleeRange(enabled: boolean): void {
    if (this.showMeleeRange === enabled) return;
    this.showMeleeRange = enabled;
    this.emit();
  }

  toggleShowMeleeRange(): void {
    this.showMeleeRange = !this.showMeleeRange;
    this.emit();
  }

  setThreatMode(mode: ThreatDisplayMode): void {
    if (this.threatMode === mode) return;
    this.threatMode = mode;
    this.emit();
  }

  cycleThreatMode(): ThreatDisplayMode {
    const order: readonly ThreatDisplayMode[] = ["off", "selected", "all"];
    const next = order[(order.indexOf(this.threatMode) + 1) % order.length];
    this.threatMode = next;
    this.emit();
    return next;
  }

  setShowThreatRings(enabled: boolean): void {
    this.setThreatMode(enabled ? "all" : "off");
  }

  toggleShowThreatRings(): void {
    this.cycleThreatMode();
  }

  setShowMoveLoS(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.showMoveLoS === next) return;
    this.showMoveLoS = next;
    this.emit();
  }

  toggleShowMoveLoS(): boolean {
    this.showMoveLoS = !this.showMoveLoS;
    this.emit();
    return this.showMoveLoS;
  }

  setStagedMove(staged: StagedMoveGhost | null): void {
    this.stagedMove = staged ? structuredClone(staged) : null;
    this.validateSelectionExists();
    this.emit();
  }

  clearStagedMove(): boolean {
    if (!this.stagedMove) return false;
    this.stagedMove = null;
    this.emit();
    return true;
  }

  setForcedMoveConfig(patch: Partial<ForcedMoveConfig>): void {
    const next: ForcedMoveConfig = {
      active: patch.active ?? this.forcedMoveConfig.active,
      mode: patch.mode ?? this.forcedMoveConfig.mode,
    };
    if (
      next.active === this.forcedMoveConfig.active &&
      next.mode === this.forcedMoveConfig.mode
    ) {
      return;
    }
    this.forcedMoveConfig = next;
    if (next.active) {
      this.stagedMove = null;
    }
    this.emit();
  }

  setCanvasPickMode(mode: CanvasPickMode): void {
    this.canvasPickMode = mode;
    this.emit();
  }

  clearCanvasPickMode(): void {
    if (!this.canvasPickMode) return;
    this.canvasPickMode = null;
    this.emit();
  }

  setCombatTargeting(targeting: CombatTargetingState | null): void {
    this.combatTargeting = targeting ? structuredClone(targeting) : null;
    if (targeting) {
      this.canvasPickMode = null;
      this.stagedMove = null;
    }
    this.validateSelectionExists();
    this.emit();
  }

  patchCombatTargeting(patch: Partial<CombatTargetingState>): void {
    if (!this.combatTargeting) return;
    this.combatTargeting = {
      ...this.combatTargeting,
      ...structuredClone(patch),
    };
    this.emit();
  }

  clearCombatTargeting(): void {
    if (!this.combatTargeting) return;
    this.combatTargeting = null;
    this.emit();
  }

  setHoveredDeployUnitId(unitId: string | null): void {
    const next = unitId || null;
    if (this.hoveredDeployUnitId === next) return;
    this.hoveredDeployUnitId = next;
    this.emit();
  }

  setHighlightedObjectiveId(objectiveId: string | null): void {
    const next = objectiveId && objectiveId.trim() ? objectiveId.trim() : null;
    if (this.highlightedObjectiveId === next) return;
    this.highlightedObjectiveId = next;
    this.emit();
  }

  setRefereeOverride(enabled: boolean): void {
    const next = Boolean(enabled);
    const activeChanged =
      Boolean(this.state.activeActivation) &&
      Boolean(this.state.activeActivation?.refereeOverride) !== next;
    if (this.refereeOverride === next && !activeChanged) return;
    this.refereeOverride = next;
    if (next) {
      this.stagedMove = null;
    }
    if (this.state.activeActivation) {
      this.mutate((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.refereeOverride = next;
        }
      });
    } else {
      this.emit();
    }
  }

  toggleRefereeOverride(): boolean {
    const next = !this.getRefereeOverride();
    this.setRefereeOverride(next);
    return next;
  }

  setXRayToggled(enabled: boolean): void {
    if (this.xrayToggled === enabled) return;
    this.xrayToggled = enabled;
    this.emit();
  }

  toggleXRay(): boolean {
    this.xrayToggled = !this.xrayToggled;
    this.emit();
    return this.xrayToggled;
  }

  setXRayMomentary(held: boolean): void {
    if (this.xrayMomentaryHeld === held) return;
    this.xrayMomentaryHeld = held;
    this.emit();
  }

  setLegendOpen(open: boolean): void {
    if (this.legendOpen === open) return;
    this.legendOpen = open;
    this.emit();
  }

  toggleLegend(): boolean {
    this.legendOpen = !this.legendOpen;
    this.emit();
    return this.legendOpen;
  }

  setLabelMode(mode: CanvasLabelMode): void {
    if (this.labelMode === mode) return;
    this.labelMode = mode;
    this.emit();
  }

  cycleLabelMode(): CanvasLabelMode {
    const order: CanvasLabelMode[] = ["clean", "tactical", "full"];
    const idx = order.indexOf(this.labelMode);
    this.labelMode = order[(idx + 1) % order.length];
    this.emit();
    return this.labelMode;
  }

  setTerrainSinglePartEditMode(enabled: boolean): void {
    if (this.terrainSinglePartEditMode === enabled) return;
    this.terrainSinglePartEditMode = enabled;
    this.emit();
  }

  toggleTerrainSinglePartEditMode(): boolean {
    this.terrainSinglePartEditMode = !this.terrainSinglePartEditMode;
    this.emit();
    return this.terrainSinglePartEditMode;
  }

  setAssistEnabled(enabled: boolean): void {
    if (this.assistEnabled === enabled) return;
    this.assistEnabled = enabled;
    this.emit();
  }

  toggleAssistEnabled(): void {
    this.assistEnabled = !this.assistEnabled;
    this.emit();
  }

  setLoSPair(pair: LoSPair | null): void {
    if (!pair) {
      if (!this.losPair) return;
      this.losPair = null;
      this.emit();
      return;
    }
    if (pair.observerId === pair.targetId) return;
    const obsValid = Boolean(
      this.state.units[pair.observerId] &&
        this.findUnitProfile(pair.observerId)
    );
    const tgtValid = Boolean(
      this.state.units[pair.targetId] && this.findUnitProfile(pair.targetId)
    );
    if (!obsValid || !tgtValid) return;

    if (
      this.losPair?.observerId === pair.observerId &&
      this.losPair?.targetId === pair.targetId
    ) {
      return;
    }
    this.losPair = {
      observerId: pair.observerId,
      targetId: pair.targetId,
    };
    this.emit();
  }

  swapLoSPair(): void {
    if (!this.losPair) return;
    const prevObs = this.losPair.observerId;
    const prevTgt = this.losPair.targetId;
    this.losPair = {
      observerId: prevTgt,
      targetId: prevObs,
    };
    if (this.selection?.kind === "unit" && this.selection.id === prevObs) {
      this.selection = { kind: "unit", id: prevTgt };
    }
    this.emit();
  }

  clearLoSPair(): void {
    this.losPinned = false;
    this.setLoSPair(null);
  }

  setLoSPinned(pinned: boolean): void {
    if (this.losPinned === pinned) return;
    this.losPinned = pinned;
    this.emit();
  }

  toggleLoSPinned(): void {
    this.losPinned = !this.losPinned;
    this.emit();
  }

  /**
   * Auto-dismisses any active LoS ray when `losPinned === false`.
   * Returns `true` if an unpinned sightline was cleared.
   */
  dismissUnpinnedLoS(): boolean {
    if (!this.losPair || this.losPinned) return false;
    this.losPair = null;
    this.emit();
    return true;
  }

  toggleAuraRadiusFilter(radiusInches: number): void {
    const key = roundCoord(radiusInches);
    if (this.disabledAuraRadii.has(key)) {
      this.disabledAuraRadii.delete(key);
    } else {
      this.disabledAuraRadii.add(key);
    }
    this.emit();
  }

  /* ==========================================================================
   * Board Setup & Lifecycle Actions
   * ======================================================================== */

  setBoardSize(width: number, height: number): void {
    if (
      this.state.board.width === width &&
      this.state.board.height === height
    ) {
      return;
    }
    this.mutate((draft) => {
      draft.board = { width, height };
    });
  }

  clearTable(): void {
    const currentBoard = { ...this.state.board };
    const blank = createBlankMatchState(this.ruleset, currentBoard);
    this.selection = null;
    this.losPair = null;
    this.losPinned = false;
    this.forcedMoveConfig = { active: false, mode: "push_pull" };
    this.canvasPickMode = null;
    this.hoveredDeployUnitId = null;
    this.highlightedObjectiveId = null;
    this.disabledAuraRadii.clear();
    const before = cloneMatchState(this.state);
    this.mutate(
      (draft) => {
        delete draft.matchConfig;
        delete draft.scenarioState;
        delete draft.pendingReaction;
        delete draft.rngCursor;
        delete draft.actionLog;
        Object.assign(draft, blank);
      },
      { commit: false }
    );
    if (!statesEqual(before, this.state)) {
      this.lastChangeKind = "clear";
      this.pushUndoSnapshot(before);
      this.saveToLocalStorage();
      this.emit();
    }
  }

  /* ==========================================================================
   * Unit Actions
   * ======================================================================== */

  spawnUnit(input: SpawnUnitInput): string {
    const id = makeId("unit");
    const code = input.code?.trim() || this.getNextUnitCode(input.side);
    const defaultName =
      input.side === "south" ? `South Unit ${code}` : `North Unit ${code}`;
    const name = input.name?.trim() || defaultName;

    // Place cleanly inside that side's board zone with slight stagger to avoid stacking
    const sideCount = this.state.rosters[input.side].profiles.length;
    const colOffset = ((sideCount % 7) - 3) * 2.5;
    const rowOffset = Math.floor(sideCount / 7) * 2.5;
    const defaultX = roundCoord(
      Math.max(2, Math.min(this.state.board.width - 2, this.state.board.width / 2 + colOffset))
    );
    const defaultY =
      input.side === "south"
        ? roundCoord(Math.min(this.state.board.height - 2, 6 + rowOffset))
        : roundCoord(Math.max(2, this.state.board.height - 6 - rowOffset));
    const defaultRot = input.side === "south" ? 0 : 180;

    const unitTypeClean =
      input.unitType?.trim() || input.unitTypeLabel?.trim() || "Trooper";
    const profile: UnitProfile = {
      id,
      code,
      name,
      unitType: unitTypeClean,
      ...(input.unitTypeLabel?.trim()
        ? { unitTypeLabel: input.unitTypeLabel.trim() }
        : {}),
      ...(input.modelId?.trim() ? { modelId: input.modelId.trim() } : {}),
      ...(input.factionId?.trim() ? { factionId: input.factionId.trim() } : {}),
      ...(input.sandboxLoadoutOverride ? { sandboxLoadoutOverride: true } : {}),
      side: input.side,
      base: structuredClone(input.base),
      silhouetteHeight: input.silhouetteHeight,
      move: typeof input.move === "number" && !Number.isNaN(input.move) ? input.move : 6,
      fly: Boolean(input.fly),
      keywords: input.keywords ? [...input.keywords] : [],
      auras: input.auras ? input.auras.map((a) => ({ ...a })) : [],
      ...(input.stats
        ? {
            stats: structuredClone(input.stats),
            rangedDice: input.stats.rangedDice,
            meleeDice: input.stats.meleeDice,
            armour: input.stats.armour,
            ...(input.stats.costDucats !== undefined
              ? { ducats: input.stats.costDucats }
              : {}),
            ...(input.stats.costGlory !== undefined
              ? { glory: input.stats.costGlory }
              : {}),
          }
        : {}),
      ...(input.loadout ? { loadout: structuredClone(input.loadout) } : {}),
      ...(input.purchasedUpgrades && input.purchasedUpgrades.length > 0
        ? { purchasedUpgrades: [...input.purchasedUpgrades] }
        : {}),
      ...(input.fireteamId?.trim() ? { fireteamId: input.fireteamId.trim() } : {}),
      ...(input.fireteamPartnerId?.trim()
        ? { fireteamPartnerId: input.fireteamPartnerId.trim() }
        : {}),
      ...(input.fireteamKind?.trim()
        ? { fireteamKind: input.fireteamKind.trim() }
        : {}),
    };

    const spawnX = input.x ?? defaultX;
    const spawnY = input.y ?? defaultY;
    const impassableTag = this.ruleset.movement.impassableTag || "impassable";
    const spawnZ =
      input.z ??
      (this.autoSnapZ
        ? roundCoord(
            getTerrainFloorAtPoint(
              { x: spawnX, y: spawnY },
              this.state.terrain,
              impassableTag
            )
          )
        : 0);

    const initialMarkers = this.sanitizeInitialMarkers(input.initialMarkers);

    this.mutate((draft) => {
      draft.rosters[input.side].profiles.push(profile);
      draft.units[id] = {
        x: spawnX,
        y: spawnY,
        z: spawnZ,
        rot: normalizeDegrees(input.rot ?? defaultRot),
        markers: initialMarkers,
        flags: [],
        ...(profile.fireteamId ? { fireteamId: profile.fireteamId } : {}),
        ...(profile.fireteamPartnerId
          ? { fireteamPartnerId: profile.fireteamPartnerId }
          : {}),
        ...(profile.fireteamKind ? { fireteamKind: profile.fireteamKind } : {}),
      };
      this.resolveDraftUnitNonOverlap(draft, id, undefined, {
        autoTerrainZ: input.z === undefined && this.autoSnapZ,
      });
    });

    this.selectEntity({ kind: "unit", id });
    return id;
  }

  /**
   * Centralized single-commit action for deploying an imported warband onto `side`.
   * Updates `rosters[side].name`, replaces or appends units in a neat non-overlapping
   * 1–2 rank formation inside `side`'s Deployment Zone (if present, else y = 6" for
   * South facing 0° North, or y = board.height - 6" for North facing 180° South),
   * and records ONE Undo snapshot.
   */
  deployImportedWarband(input: DeployImportedWarbandInput): string[] {
    const { side, mode, units } = input;
    const deployedIds: string[] = [];

    this.mutate((draft) => {
      const cleanWarbandName = input.warbandName?.trim();
      if (cleanWarbandName) {
        draft.rosters[side].name = cleanWarbandName.slice(0, 36);
      }
      if (typeof input.faction === "string" && input.faction.trim()) {
        draft.rosters[side].faction = input.faction.trim();
      }

      if (mode === "replace_side") {
        const removedIds = new Set(
          draft.rosters[side].profiles.map((p) => p.id)
        );
        draft.rosters[side].profiles = [];
        for (const oldId of removedIds) {
          delete draft.units[oldId];
        }
        for (const marker of draft.scenarioMarkers) {
          if (marker.carriedByUnitId && removedIds.has(marker.carriedByUnitId)) {
            marker.carriedByUnitId = null;
          }
        }
      }

      if (units.length === 0) {
        return;
      }

      const boardW = draft.board.width;
      const boardH = draft.board.height;
      const facingRot = side === "south" ? 0 : 180;
      const edgeMargin = 1.6;

      // Track existing unit codes & placed footprints on the board
      const usedCodes = new Set<string>(
        [
          ...draft.rosters.south.profiles,
          ...draft.rosters.north.profiles,
        ].map((p) => p.code.toUpperCase())
      );

      const placedFootprints: {
        center: Point2D;
        rot: number;
        base: BaseShape;
      }[] = [];
      for (const p of [
        ...draft.rosters.south.profiles,
        ...draft.rosters.north.profiles,
      ]) {
        const uState = draft.units[p.id];
        if (uState) {
          placedFootprints.push({
            center: { x: uState.x, y: uState.y },
            rot: uState.rot,
            base: p.base,
          });
        }
      }

      // Determine deployment zone & candidate rank Y lines
      const sideDz =
        draft.deploymentZones.find((dz) => dz.side === side) ?? null;

      let primarySpanMinX = Math.min(2.5, boardW / 2);
      let primarySpanMaxX = Math.max(primarySpanMinX, boardW - 2.5);
      let rankYs: number[] = [];

      if (sideDz && sideDz.points.length >= 3) {
        const rawMinY = Math.max(
          edgeMargin,
          Math.min(...sideDz.points.map((p) => p.y))
        );
        const rawMaxY = Math.min(
          boardH - edgeMargin,
          Math.max(...sideDz.points.map((p) => p.y))
        );
        const rawMinX = Math.max(
          edgeMargin,
          Math.min(...sideDz.points.map((p) => p.x))
        );
        const rawMaxX = Math.min(
          boardW - edgeMargin,
          Math.max(...sideDz.points.map((p) => p.x))
        );
        primarySpanMinX = rawMinX;
        primarySpanMaxX = Math.max(rawMinX + 1, rawMaxX);

        const dzDepth = Math.max(0.5, rawMaxY - rawMinY);
        const clampDzY = (y: number): number =>
          Math.max(
            rawMinY + Math.min(1.5, dzDepth * 0.25),
            Math.min(rawMaxY - Math.min(1.5, dzDepth * 0.25), y)
          );

        if (side === "south") {
          const y1 = clampDzY(rawMinY + dzDepth * 0.65);
          const y2 = clampDzY(y1 - 3.1);
          const y3 = clampDzY(y2 - 2.9);
          rankYs = [y1, y2, y3];
        } else {
          const y1 = clampDzY(rawMaxY - dzDepth * 0.65);
          const y2 = clampDzY(y1 + 3.1);
          const y3 = clampDzY(y2 + 2.9);
          rankYs = [y1, y2, y3];
        }
      } else {
        if (side === "south") {
          const y1 = Math.min(boardH - edgeMargin, 6);
          const y2 = Math.max(edgeMargin, y1 - 3.0);
          const y3 = Math.min(boardH - edgeMargin, y1 + 3.0);
          rankYs = [y1, y2, y3];
        } else {
          const y1 = Math.max(edgeMargin, boardH - 6);
          const y2 = Math.min(boardH - edgeMargin, y1 + 3.0);
          const y3 = Math.max(edgeMargin, y1 - 3.0);
          rankYs = [y1, y2, y3];
        }
      }

      const spanAtY = (y: number): { minX: number; maxX: number } => {
        if (sideDz) {
          const scanned = getPolygonHorizontalSpanAtY(
            sideDz.points,
            y,
            boardW,
            edgeMargin
          );
          if (scanned) return scanned;
        }
        return { minX: primarySpanMinX, maxX: primarySpanMaxX };
      };

      const preferredGapX = 0.95;
      const radiiList = units.map((u) => getBaseRadiiInches(u.base));
      const rank1Span = spanAtY(rankYs[0]);
      const usableW1 = Math.max(4, rank1Span.maxX - rank1Span.minX);
      const totalBaseWidths = radiiList.reduce((sum, r) => sum + 2 * r.rx, 0);
      const widthInSingleRank =
        totalBaseWidths + Math.max(0, units.length - 1) * preferredGapX;

      const numRanks =
        units.length <= 8 && widthInSingleRank <= usableW1
          ? 1
          : widthInSingleRank <= usableW1 * 2.15
          ? 2
          : 3;

      // Split units cleanly across 1–2 (or 3 for huge 24+ rosters) balanced ranks
      const ranks: number[][] = [];
      let cursorIdx = 0;
      for (let r = 0; r < numRanks; r++) {
        const remaining = units.length - cursorIdx;
        const ranksLeft = numRanks - r;
        const take = Math.ceil(remaining / ranksLeft);
        if (take <= 0) break;
        const slice: number[] = [];
        for (let k = 0; k < take; k++) {
          slice.push(cursorIdx++);
        }
        ranks.push(slice);
      }

      const desiredPositions: Point2D[] = new Array(units.length);
      for (let rIdx = 0; rIdx < ranks.length; rIdx++) {
        const indices = ranks[rIdx];
        const y = rankYs[Math.min(rIdx, rankYs.length - 1)];
        const span = spanAtY(y);
        const availW = Math.max(2, span.maxX - span.minX);
        const sumDiameters = indices.reduce(
          (acc, idx) => acc + 2 * radiiList[idx].rx,
          0
        );
        const gapsCount = Math.max(1, indices.length - 1);
        const fitGap =
          indices.length > 1
            ? Math.max(
                0.25,
                Math.min(preferredGapX, (availW - sumDiameters) / gapsCount)
              )
            : 0;
        const rowTotalW =
          sumDiameters + Math.max(0, indices.length - 1) * fitGap;
        const spanCenter = (span.minX + span.maxX) * 0.5;
        let xCursor = spanCenter - rowTotalW * 0.5;

        for (const uIdx of indices) {
          const rx = radiiList[uIdx].rx;
          let px = Math.max(
            edgeMargin + rx,
            Math.min(boardW - edgeMargin - rx, xCursor + rx)
          );
          let py = y;
          xCursor += 2 * rx + fitGap;

          if (sideDz && !pointInPolygon({ x: px, y: py }, sideDz.points)) {
            const centroid = polygonCentroid(sideDz.points);
            for (let step = 1; step <= 8; step++) {
              const t = step / 8;
              const cand = {
                x: px + (centroid.x - px) * t,
                y: py + (centroid.y - py) * t,
              };
              if (pointInPolygon(cand, sideDz.points)) {
                px = cand.x;
                py = cand.y;
                break;
              }
            }
          }
          desiredPositions[uIdx] = { x: px, y: py };
        }
      }

      const ensureNonOverlappingPos = (
        desired: Point2D,
        base: BaseShape
      ): Point2D => {
        const { rx, ry } = getBaseRadiiInches(base);
        const minX = edgeMargin + rx;
        const maxX = Math.max(minX, boardW - edgeMargin - rx);
        const minY = edgeMargin + ry;
        const maxY = Math.max(minY, boardH - edgeMargin - ry);
        const clampPt = (pt: Point2D): Point2D => ({
          x: Math.max(minX, Math.min(maxX, pt.x)),
          y: Math.max(minY, Math.min(maxY, pt.y)),
        });

        const isFree = (pt: Point2D): boolean => {
          for (const other of placedFootprints) {
            const gap = measureBaseEdgeGap2D(
              { center: pt, rot: facingRot, base },
              other,
              48
            ).gap2D;
            if (gap < 0.15) return false;
          }
          return true;
        };

        const initial = clampPt(desired);
        if (isFree(initial)) return initial;

        const dirY = side === "south" ? 1 : -1;
        for (let ring = 1; ring <= 14; ring++) {
          const radius = ring * 1.35;
          const samples = 12;
          for (let s = 0; s < samples; s++) {
            const angle = (s / samples) * Math.PI * 2;
            const cand = clampPt({
              x: initial.x + Math.cos(angle) * radius,
              y: initial.y + Math.sin(angle) * radius * dirY,
            });
            if (sideDz && ring <= 8 && !pointInPolygon(cand, sideDz.points)) {
              continue;
            }
            if (isFree(cand)) return cand;
          }
        }
        return initial;
      };

      const resolveUniqueCode = (rawCode: string): string => {
        const cleaned = rawCode.trim().slice(0, 8) || (side === "south" ? "S" : "N");
        if (!usedCodes.has(cleaned.toUpperCase())) {
          usedCodes.add(cleaned.toUpperCase());
          return cleaned;
        }
        const stem = cleaned.replace(/\d+$/, "") || cleaned;
        let idx = 1;
        while (usedCodes.has(`${stem}${idx}`.toUpperCase())) {
          idx++;
        }
        const unique = `${stem}${idx}`.slice(0, 8);
        usedCodes.add(unique.toUpperCase());
        return unique;
      };

      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        const id = makeId("unit");
        const code = resolveUniqueCode(u.code);
        const typeClean =
          u.unitType?.trim() || u.unitTypeLabel?.trim() || "Trooper";
        const nameClean = u.name.trim() || typeClean;
        const pos = ensureNonOverlappingPos(
          desiredPositions[i] ?? { x: boardW / 2, y: rankYs[0] },
          u.base
        );
        const impassableTag =
          this.ruleset.movement.impassableTag || "impassable";
        const z = this.autoSnapZ
          ? roundCoord(
              getTerrainFloorAtPoint(pos, draft.terrain, impassableTag)
            )
          : 0;

        const profile: UnitProfile = {
          id,
          code,
          name: nameClean.slice(0, 180),
          unitType: typeClean,
          ...(u.unitTypeLabel?.trim()
            ? { unitTypeLabel: u.unitTypeLabel.trim() }
            : {}),
          ...(u.modelId?.trim() ? { modelId: u.modelId.trim() } : {}),
          ...(u.factionId?.trim()
            ? { factionId: u.factionId.trim() }
            : typeof input.faction === "string" && input.faction.trim()
            ? { factionId: input.faction.trim() }
            : {}),
          ...(u.sandboxLoadoutOverride ? { sandboxLoadoutOverride: true } : {}),
          side,
          base: structuredClone(u.base),
          silhouetteHeight: roundCoord(u.silhouetteHeight),
          move: roundCoord(Math.max(0, u.move)),
          fly: Boolean(u.fly),
          keywords: u.keywords ? [...u.keywords] : [],
          auras: u.auras
            ? u.auras.map((a) => ({
                radiusInches: roundCoord(a.radiusInches),
                label: a.label,
              }))
            : [],
          ...(u.stats ? { stats: structuredClone(u.stats) } : {}),
          ...(u.loadout ? { loadout: structuredClone(u.loadout) } : {}),
          ...(u.purchasedUpgrades && u.purchasedUpgrades.length > 0
            ? { purchasedUpgrades: [...u.purchasedUpgrades] }
            : {}),
          ...(u.fireteamId?.trim() ? { fireteamId: u.fireteamId.trim() } : {}),
          ...(u.fireteamPartnerId?.trim()
            ? { fireteamPartnerId: u.fireteamPartnerId.trim() }
            : {}),
          ...(u.fireteamKind?.trim()
            ? { fireteamKind: u.fireteamKind.trim() }
            : {}),
        };

        draft.rosters[side].profiles.push(profile);
        draft.units[id] = {
          x: roundCoord(pos.x),
          y: roundCoord(pos.y),
          z,
          rot: facingRot,
          markers: this.sanitizeInitialMarkers(u.initialMarkers),
          flags: [],
          ...(profile.fireteamId ? { fireteamId: profile.fireteamId } : {}),
          ...(profile.fireteamPartnerId
            ? { fireteamPartnerId: profile.fireteamPartnerId }
            : {}),
          ...(profile.fireteamKind ? { fireteamKind: profile.fireteamKind } : {}),
        };
        this.resolveDraftUnitNonOverlap(draft, id, undefined, {
          autoTerrainZ: this.autoSnapZ,
        });
        placedFootprints.push({
          center: { x: draft.units[id].x, y: draft.units[id].y },
          rot: facingRot,
          base: profile.base,
        });
        deployedIds.push(id);
      }

      // Resolve any mutual `fireteamId` pair linkages among freshly deployed units so `fireteamPartnerId` points to live IDs
      const byFireteam = new Map<string, string[]>();
      for (const did of deployedIds) {
        const p = draft.rosters[side].profiles.find((x) => x.id === did);
        if (p?.fireteamId) {
          const arr = byFireteam.get(p.fireteamId) ?? [];
          arr.push(did);
          byFireteam.set(p.fireteamId, arr);
        }
      }
      for (const ids of byFireteam.values()) {
        if (ids.length !== 2) continue;
        const [aId, bId] = ids;
        const pA = draft.rosters[side].profiles.find((x) => x.id === aId);
        const pB = draft.rosters[side].profiles.find((x) => x.id === bId);
        if (pA && pB) {
          pA.fireteamPartnerId = bId;
          pB.fireteamPartnerId = aId;
          if (draft.units[aId]) draft.units[aId].fireteamPartnerId = bId;
          if (draft.units[bId]) draft.units[bId].fireteamPartnerId = aId;
        }
      }
    });

    if (deployedIds.length > 0) {
      this.selectEntity({ kind: "unit", id: deployedIds[0] });
    }
    return deployedIds;
  }

  moveUnit(
    unitId: string,
    x: number,
    y: number,
    opts?: MutationOptions & { z?: number; approachFrom?: Point2D }
  ): void {
    const existing = this.state.units[unitId];
    if (!existing) return;
    const prevPos: Point2D = opts?.approachFrom ?? {
      x: existing.x,
      y: existing.y,
    };
    const prevZ = existing.z;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      u.x = roundCoord(x);
      u.y = roundCoord(y);
      if (typeof opts?.z === "number" && Number.isFinite(opts.z)) {
        u.z = roundCoord(opts.z);
      }
      this.resolveDraftUnitNonOverlap(draft, unitId, prevPos);
      if (
        (opts?.commit ?? true) &&
        draft.scenarioState?.phase !== "deployment" &&
        Math.hypot(u.x - prevPos.x, u.y - prevPos.y, u.z - prevZ) >= 0.01 &&
        u.flags.includes("dug_in")
      ) {
        u.flags = u.flags.filter((f) => f !== "dug_in");
      }
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === unitId) {
          marker.x = u.x;
          marker.y = u.y;
          marker.z = u.z;
        }
      }
    }, opts);
  }

  snapUnitZToTerrain(unitId: string, opts?: MutationOptions): void {
    const current = this.state.units[unitId];
    if (!current) return;
    const impassableTag = this.ruleset.movement.impassableTag || "impassable";
    const targetZ = roundCoord(
      getTerrainFloorAtPoint(
        { x: current.x, y: current.y },
        this.state.terrain,
        impassableTag
      )
    );
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      u.z = targetZ;
      this.resolveDraftUnitNonOverlap(draft, unitId, undefined, {
        autoTerrainZ: true,
      });
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === unitId) {
          marker.x = u.x;
          marker.y = u.y;
          marker.z = u.z;
        }
      }
    }, opts);
  }

  updateUnitProfile(
    unitId: string,
    patch: Partial<
      Pick<
        UnitProfile,
        "code" | "name" | "move" | "fly" | "silhouetteHeight" | "auras"
      >
    >
  ): void {
    if (!this.findUnitProfile(unitId)) return;
    this.mutate((draft) => {
      const p =
        draft.rosters.south.profiles.find((item) => item.id === unitId) ??
        draft.rosters.north.profiles.find((item) => item.id === unitId);
      if (!p) return;

      if (typeof patch.code === "string" && patch.code.trim()) {
        p.code = patch.code.trim().slice(0, 8);
      }
      if (typeof patch.name === "string" && patch.name.trim()) {
        p.name = patch.name.trim().slice(0, 180);
      }
      if (typeof patch.move === "number" && Number.isFinite(patch.move)) {
        p.move = roundCoord(Math.max(0, Math.min(48, patch.move)));
      }
      if (typeof patch.fly === "boolean") {
        p.fly = patch.fly;
      }
      if (
        typeof patch.silhouetteHeight === "number" &&
        Number.isFinite(patch.silhouetteHeight)
      ) {
        p.silhouetteHeight = roundCoord(
          Math.max(0.25, Math.min(24, patch.silhouetteHeight))
        );
      }
      if (Array.isArray(patch.auras)) {
        p.auras = patch.auras.map((a) => ({
          radiusInches: roundCoord(a.radiusInches),
          label: a.label,
        }));
      }
    });
  }

  /**
   * Single-snapshot atomic update for the On-the-Fly Unit Loadout / Battlekit / Goetic Editor.
   */
  updateUnitLoadout(
    unitId: string,
    patch: {
      factionId?: string | null;
      sandboxLoadoutOverride?: boolean;
      loadout?: UnitLoadout;
      purchasedUpgrades?: string[];
      stats?: UnitCombatStats;
      keywords?: string[];
      auras?: UnitAura[];
      fly?: boolean;
      base?: BaseShape;
    }
  ): void {
    if (!this.findUnitProfile(unitId)) return;
    this.mutate((draft) => {
      const p =
        draft.rosters.south.profiles.find((item) => item.id === unitId) ??
        draft.rosters.north.profiles.find((item) => item.id === unitId);
      if (!p) return;

      if (patch.factionId !== undefined) {
        const cleanFid = patch.factionId?.trim();
        if (cleanFid) p.factionId = cleanFid;
        else delete p.factionId;
      }
      if (patch.sandboxLoadoutOverride !== undefined) {
        if (patch.sandboxLoadoutOverride) p.sandboxLoadoutOverride = true;
        else delete p.sandboxLoadoutOverride;
      }
      if (patch.loadout !== undefined) {
        p.loadout = structuredClone(patch.loadout);
      }
      if (patch.purchasedUpgrades !== undefined) {
        const cleanPurchased = Array.from(
          new Set(
            patch.purchasedUpgrades
              .map((x) => x.trim().toLowerCase())
              .filter(Boolean)
          )
        );
        if (cleanPurchased.length > 0) {
          p.purchasedUpgrades = cleanPurchased;
        } else {
          delete p.purchasedUpgrades;
        }
      }
      if (patch.stats !== undefined) {
        p.stats = structuredClone(patch.stats);
        p.rangedDice = patch.stats.rangedDice;
        p.meleeDice = patch.stats.meleeDice;
        p.armour = patch.stats.armour;
        if (patch.stats.costDucats !== undefined) {
          p.ducats = patch.stats.costDucats;
        }
        if (patch.stats.costGlory !== undefined) {
          p.glory = patch.stats.costGlory;
        }
      }
      if (patch.keywords !== undefined) {
        p.keywords = [...patch.keywords];
      }
      if (patch.auras !== undefined) {
        p.auras = patch.auras.map((a) => ({
          radiusInches: roundCoord(a.radiusInches),
          label: a.label,
        }));
      }
      if (typeof patch.fly === "boolean") {
        p.fly = patch.fly;
      }
      if (patch.base && isValidBaseShape(patch.base)) {
        p.base = structuredClone(patch.base);
        if (draft.units[unitId]) {
          this.resolveDraftUnitNonOverlap(draft, unitId);
        }
      }
    });
  }

  updateUnitState(
    unitId: string,
    patch: Partial<Pick<UnitState, "z" | "rot" | "notes">>
  ): void {
    if (!this.state.units[unitId]) return;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      if (typeof patch.z === "number" && Number.isFinite(patch.z)) {
        u.z = roundCoord(Math.max(-24, Math.min(36, patch.z)));
      }
      if (typeof patch.rot === "number" && Number.isFinite(patch.rot)) {
        u.rot = roundCoord(normalizeDegrees(patch.rot));
      }
      if (patch.z !== undefined || patch.rot !== undefined) {
        this.resolveDraftUnitNonOverlap(draft, unitId);
      }
      if (patch.rot !== undefined) {
        this.enforceActiveOvalAntiPivot(draft, unitId);
      }
      if (patch.notes !== undefined) {
        const trimmed = patch.notes.trim();
        if (trimmed) {
          u.notes = trimmed;
        } else {
          delete u.notes;
        }
      }
    });
  }

  setUnitMarker(unitId: string, markerId: string, value: number): void {
    if (!this.state.units[unitId]) return;
    const def = this.ruleset.markerTypes.find((m) => m.id === markerId);
    const max = def?.max ?? 6;
    const clamped = Math.max(0, Math.min(max, Math.round(value)));

    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      if (clamped <= 0) {
        delete u.markers[markerId];
      } else {
        u.markers[markerId] = clamped;
      }
    });
  }

  adjustUnitMarker(unitId: string, markerId: string, delta: number): void {
    const u = this.state.units[unitId];
    if (!u) return;
    const current = u.markers[markerId] ?? 0;
    this.setUnitMarker(unitId, markerId, current + delta);
  }

  toggleUnitFlag(unitId: string, flagId: string): void {
    if (!this.state.units[unitId]) return;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      const idx = u.flags.indexOf(flagId);
      if (idx >= 0) {
        u.flags.splice(idx, 1);
      } else {
        u.flags.push(flagId);
      }
      this.resolveDraftUnitNonOverlap(draft, unitId);
    });
  }

  rotateUnit(
    unitId: string,
    deltaDeg: number,
    opts?: MutationOptions
  ): void {
    if (!this.state.units[unitId]) return;
    const impassableTag = this.ruleset.movement.impassableTag || "impassable";
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      const floorAtPos = getTerrainFloorAtPoint(
        { x: u.x, y: u.y },
        draft.terrain,
        impassableTag
      );
      const shouldAutoZ =
        this.autoSnapZ && Math.abs(u.z - floorAtPos) <= 2e-3;
      u.rot = roundCoord(normalizeDegrees(u.rot + deltaDeg));
      this.resolveDraftUnitNonOverlap(draft, unitId, undefined, {
        autoTerrainZ: shouldAutoZ,
      });
      this.enforceActiveOvalAntiPivot(draft, unitId, {
        autoTerrainZ: shouldAutoZ,
      });
    }, opts);
  }

  /**
   * Single-commit relocation + flag addition (e.g. failed Sheer Climb fallback to wall base + Activated).
   */
  relocateUnitWithFlags(
    unitId: string,
    pos: { x: number; y: number; z: number },
    addFlags: readonly string[]
  ): void {
    if (!this.state.units[unitId]) return;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      const prev = { x: u.x, y: u.y };
      const prevZ = u.z;
      u.x = roundCoord(pos.x);
      u.y = roundCoord(pos.y);
      u.z = roundCoord(pos.z);
      if (
        draft.scenarioState?.phase !== "deployment" &&
        Math.hypot(u.x - prev.x, u.y - prev.y, u.z - prevZ) >= 0.01
      ) {
        u.flags = u.flags.filter((f) => f !== "dug_in");
      }
      for (const flag of addFlags) {
        if (flag && !u.flags.includes(flag)) {
          u.flags.push(flag);
        }
      }
      if (
        addFlags.includes("activated") &&
        (draft.activeActivation?.unitId === unitId ||
          draft.activeActivation?.fireteamPartnerId === unitId)
      ) {
        this.endOrCarryOnJointActivationInDraft(draft, unitId);
      }
      this.resolveDraftUnitNonOverlap(draft, unitId, prev);
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === unitId) {
          marker.x = u.x;
          marker.y = u.y;
          marker.z = u.z;
        }
      }
    });
  }

  /**
   * Single-commit marker delta + flag addition (e.g. applying a Fall Injury roll outcome on explicit user click).
   */
  applyUnitOutcomePatch(
    unitId: string,
    patch: {
      markerDeltas?: Record<string, number>;
      addFlags?: readonly string[];
    }
  ): void {
    if (!this.state.units[unitId]) return;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      if (patch.markerDeltas) {
        for (const [markerId, delta] of Object.entries(patch.markerDeltas)) {
          if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0) {
            continue;
          }
          const def = this.ruleset.markerTypes.find((m) => m.id === markerId);
          const max = def?.max ?? 6;
          const next = Math.max(
            0,
            Math.min(max, Math.round((u.markers[markerId] ?? 0) + delta))
          );
          if (next <= 0) {
            delete u.markers[markerId];
          } else {
            u.markers[markerId] = next;
          }
        }
      }
      if (patch.addFlags) {
        for (const flag of patch.addFlags) {
          if (flag && !u.flags.includes(flag)) {
            u.flags.push(flag);
          }
        }
      }
      this.resolveDraftUnitNonOverlap(draft, unitId);
    });
  }

  deleteUnit(unitId: string): void {
    if (!this.state.units[unitId] && !this.findUnitProfile(unitId)) return;
    this.mutate((draft) => {
      draft.rosters.south.profiles = draft.rosters.south.profiles.filter(
        (p) => p.id !== unitId
      );
      draft.rosters.north.profiles = draft.rosters.north.profiles.filter(
        (p) => p.id !== unitId
      );
      delete draft.units[unitId];
      for (const other of Object.values(draft.units)) {
        if (other && other.stowedInUnitId === unitId) {
          delete other.stowedInUnitId;
        }
      }
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === unitId) {
          marker.carriedByUnitId = null;
        }
      }
    });
  }

  /* ==========================================================================
   * Terrain Actions (Standalone Polygons & Multi-Part Compound v1.1 Prefabs)
   * ======================================================================== */

  private getEditableTerrainTargetPieces(
    terrainList: TerrainPiece[],
    terrainId: string
  ): TerrainPiece[] {
    const target = terrainList.find((t) => t.id === terrainId);
    if (!target) return [];
    if (!this.terrainSinglePartEditMode && target.compoundId) {
      return terrainList.filter((t) => t.compoundId === target.compoundId);
    }
    return [target];
  }

  /**
   * Spawns a single-part or multi-part compound v1.1 terrain prefab (`this.ruleset.terrainPrefabs`)
   * in one atomic Undo snapshot, linking child parts via `compoundId` & `compoundLabel`.
   */
  spawnTerrainPrefab(
    prefabId: string,
    opts?: { center?: Point2D; rotDeg?: number; label?: string }
  ): string[] {
    const prefab = this.ruleset.terrainPrefabs?.find((p) => p.id === prefabId);
    if (!prefab) {
      const fallbackId = this.spawnTerrain({
        presetId: prefabId,
        center: opts?.center,
        label: opts?.label,
      });
      return [fallbackId];
    }

    const existingCompoundKeys = new Set<string>();
    let logicalCount = 0;
    for (const t of this.state.terrain) {
      if (t.compoundId) {
        if (!existingCompoundKeys.has(t.compoundId)) {
          existingCompoundKeys.add(t.compoundId);
          logicalCount += 1;
        }
      } else {
        logicalCount += 1;
      }
    }

    const staggerX = ((logicalCount % 5) - 2) * 4.5;
    const staggerY = ((Math.floor(logicalCount / 5) % 3) - 1) * 4.5;
    const center: Point2D = opts?.center ?? {
      x: roundCoord(this.state.board.width / 2 + staggerX),
      y: roundCoord(this.state.board.height / 2 + staggerY),
    };
    const rotDeg = normalizeDegrees(opts?.rotDeg ?? 0);

    const existingSamePrefab = new Set<string>();
    for (const t of this.state.terrain) {
      if (t.compoundLabel?.startsWith(prefab.shortLabel)) {
        existingSamePrefab.add(t.compoundId ?? t.id);
      } else if (!t.compoundId && t.label.startsWith(prefab.shortLabel)) {
        existingSamePrefab.add(t.id);
      }
    }
    const instanceNum = existingSamePrefab.size + 1;
    const baseName =
      opts?.label?.trim() || `${prefab.shortLabel} ${instanceNum}`;
    const isCompound = prefab.isCompound || prefab.parts.length > 1;
    const compoundId = isCompound ? makeId("cmp") : undefined;

    const spawnedPieces: TerrainPiece[] = prefab.parts.map((part) => {
      const id = makeId("terrain");
      const worldPts = part.localPoints.map((lp) => {
        const wp = localToWorld(lp, center, rotDeg);
        return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
      });
      return {
        id,
        label: isCompound ? `${baseName} • ${part.label}` : baseName,
        presetId: part.presetId,
        floorZ: roundCoord(part.floorZ),
        blockingZ: roundCoord(part.blockingZ),
        ...(part.undersideZ !== undefined
          ? { undersideZ: roundCoord(part.undersideZ) }
          : {}),
        tags: [...part.tags],
        locked: false,
        points: worldPts,
        ...(compoundId ? { compoundId, compoundLabel: baseName } : {}),
        partRole: part.partRole,
      };
    });

    if (spawnedPieces.length === 0) return [];

    this.mutate((draft) => {
      draft.terrain.push(...spawnedPieces);
    });

    // Prefer selecting an elevated deck or main body part first so its summary shows cleanly in Inspector
    const preferredSelect =
      spawnedPieces.find((p) => p.partRole === "floor") ?? spawnedPieces[0];
    this.selectEntity({ kind: "terrain", id: preferredSelect.id });
    return spawnedPieces.map((p) => p.id);
  }

  spawnTerrain(input: SpawnTerrainInput): string {
    const preset =
      this.ruleset.terrainPresets.find((p) => p.id === input.presetId) ??
      this.ruleset.terrainPresets[0];

    const id = makeId("terrain");
    const count = this.state.terrain.length;
    const staggerX = ((count % 5) - 2) * 3.5;
    const staggerY = (Math.floor(count / 5) % 3 - 1) * 3.5;
    const center: Point2D = input.center ?? {
      x: roundCoord(this.state.board.width / 2 + staggerX),
      y: roundCoord(this.state.board.height / 2 + staggerY),
    };

    const points = input.points
      ? input.points.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }))
      : buildTerrainFootprint(
          input.shape ?? preset.defaultShape ?? "box_6x6",
          center
        );

    const samePresetCount =
      this.state.terrain.filter((t) => t.presetId === preset.id).length + 1;
    const label =
      input.label?.trim() || `${preset.label} ${samePresetCount}`;

    const piece: TerrainPiece = {
      id,
      label,
      presetId: preset.id,
      floorZ: preset.floorZ,
      blockingZ: preset.blockingZ,
      tags: [...preset.tags],
      locked: false,
      points,
    };

    this.mutate((draft) => {
      draft.terrain.push(piece);
    });

    this.selectEntity({ kind: "terrain", id });
    return id;
  }

  moveTerrain(
    terrainId: string,
    dx: number,
    dy: number,
    opts?: MutationOptions
  ): void {
    const group = this.getEditableTerrainTargetPieces(
      this.state.terrain,
      terrainId
    );
    if (group.length === 0 || group.some((p) => p.locked)) return;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;

    this.mutate((draft) => {
      const targets = this.getEditableTerrainTargetPieces(
        draft.terrain,
        terrainId
      );
      if (targets.length === 0 || targets.some((p) => p.locked)) return;
      for (const target of targets) {
        target.points = translatePolygon(target.points, dx, dy);
      }
    }, opts);
  }

  rotateTerrain(
    terrainId: string,
    deltaDeg: number,
    opts?: MutationOptions
  ): void {
    const group = this.getEditableTerrainTargetPieces(
      this.state.terrain,
      terrainId
    );
    if (group.length === 0 || group.some((p) => p.locked)) return;

    this.mutate((draft) => {
      const targets = this.getEditableTerrainTargetPieces(
        draft.terrain,
        terrainId
      );
      if (targets.length === 0 || targets.some((p) => p.locked)) return;
      if (targets.length === 1) {
        targets[0].points = rotatePolygonAroundCentroid(
          targets[0].points,
          deltaDeg
        );
      } else {
        const pivot = computeTerrainPiecesCentroid(targets);
        for (const target of targets) {
          target.points = rotatePolygonAroundPivot(
            target.points,
            pivot,
            deltaDeg
          );
        }
      }
    }, opts);
  }

  moveTerrainVertex(
    terrainId: string,
    vertexIndex: number,
    x: number,
    y: number,
    opts?: MutationOptions
  ): void {
    const piece = this.state.terrain.find((t) => t.id === terrainId);
    if (!piece || piece.locked || !piece.points[vertexIndex]) return;

    this.mutate((draft) => {
      const target = draft.terrain.find((t) => t.id === terrainId);
      if (!target || target.locked || !target.points[vertexIndex]) return;
      target.points[vertexIndex] = { x: roundCoord(x), y: roundCoord(y) };
    }, opts);
  }

  toggleTerrainLock(terrainId: string): void {
    const piece = this.state.terrain.find((t) => t.id === terrainId);
    if (!piece) return;
    if (
      piece.locked &&
      this.state.scenarioState &&
      this.state.scenarioState.phase !== "terrain_review" &&
      isProtectedScenarioTerrainPiece(this.state, piece)
    ) {
      return;
    }
    const nextLocked = !piece.locked;
    this.mutate((draft) => {
      const targets = this.getEditableTerrainTargetPieces(
        draft.terrain,
        terrainId
      );
      for (const target of targets) {
        if (
          !nextLocked &&
          draft.scenarioState &&
          draft.scenarioState.phase !== "terrain_review" &&
          isProtectedScenarioTerrainPiece(draft, target)
        ) {
          continue;
        }
        target.locked = nextLocked;
      }
    });
  }

  duplicateTerrain(terrainId: string, offset?: Point2D): string[] {
    const sourcePieces = this.getEditableTerrainTargetPieces(
      this.state.terrain,
      terrainId
    );
    if (sourcePieces.length === 0) return [];

    const dx = offset?.x ?? 2.5;
    const dy = offset?.y ?? 2.5;
    const isCompoundGroup =
      sourcePieces.length > 1 ||
      Boolean(sourcePieces[0].compoundId && !this.terrainSinglePartEditMode);
    const newCompoundId = isCompoundGroup ? makeId("cmp") : undefined;
    const baseCompoundLabel = sourcePieces[0].compoundLabel
      ? `${sourcePieces[0].compoundLabel} Copy`.slice(0, 44)
      : undefined;

    const clones: TerrainPiece[] = sourcePieces.map((src) => ({
      ...structuredClone(src),
      id: makeId("terrain"),
      locked: false,
      label: isCompoundGroup ? src.label : `${src.label} Copy`.slice(0, 44),
      points: translatePolygon(src.points, dx, dy),
      ...(newCompoundId
        ? {
            compoundId: newCompoundId,
            compoundLabel: baseCompoundLabel ?? `${src.label} Copy`,
          }
        : { compoundId: undefined, compoundLabel: undefined }),
    }));
    for (const c of clones) {
      if (!newCompoundId) {
        delete c.compoundId;
        delete c.compoundLabel;
      }
    }

    this.mutate((draft) => {
      draft.terrain.push(...clones);
    });

    const preferred =
      clones.find((p) => p.partRole === "floor") ?? clones[0];
    this.selectEntity({ kind: "terrain", id: preferred.id });
    return clones.map((c) => c.id);
  }

  ungroupCompoundTerrain(terrainIdOrCompoundId: string): void {
    const group = getCompoundGroupPieces(
      terrainIdOrCompoundId,
      this.state.terrain
    );
    if (group.length === 0 || !group[0].compoundId) return;
    if (group.some((p) => isProtectedScenarioTerrainPiece(this.state, p))) {
      return;
    }
    const targetCompoundId = group[0].compoundId;

    this.mutate((draft) => {
      for (const piece of draft.terrain) {
        if (piece.compoundId === targetCompoundId) {
          delete piece.compoundId;
          delete piece.compoundLabel;
        }
      }
    });
  }

  updateCompoundTerrainLabel(terrainId: string, nextLabel: string): void {
    const clean = nextLabel.trim().slice(0, 44);
    if (!clean) return;
    const piece = this.state.terrain.find((t) => t.id === terrainId);
    if (!piece) return;

    this.mutate((draft) => {
      if (piece.compoundId && !this.terrainSinglePartEditMode) {
        for (const sib of draft.terrain) {
          if (sib.compoundId === piece.compoundId) {
            const oldPrefix = sib.compoundLabel ? `${sib.compoundLabel} • ` : "";
            const partSuffix =
              oldPrefix && sib.label.startsWith(oldPrefix)
                ? sib.label.slice(oldPrefix.length)
                : sib.label;
            sib.compoundLabel = clean;
            sib.label = `${clean} • ${partSuffix}`.slice(0, 64);
          }
        }
      } else {
        const target = draft.terrain.find((t) => t.id === terrainId);
        if (target) target.label = clean;
      }
    });
  }

  updateTerrainPiece(
    terrainId: string,
    patch: Partial<
      Pick<TerrainPiece, "label" | "floorZ" | "blockingZ" | "locked" | "tags">
    >
  ): void {
    if (!this.state.terrain.some((t) => t.id === terrainId)) return;
    this.mutate((draft) => {
      const target = draft.terrain.find((t) => t.id === terrainId);
      if (!target) return;
      if (typeof patch.label === "string" && patch.label.trim()) {
        target.label = patch.label.trim().slice(0, 40);
      }
      if (typeof patch.floorZ === "number" && Number.isFinite(patch.floorZ)) {
        target.floorZ = roundCoord(Math.max(-24, Math.min(36, patch.floorZ)));
      }
      if (
        typeof patch.blockingZ === "number" &&
        Number.isFinite(patch.blockingZ)
      ) {
        target.blockingZ = roundCoord(
          Math.max(-24, Math.min(36, patch.blockingZ))
        );
      }
      if (typeof patch.locked === "boolean") {
        target.locked = patch.locked;
      }
      if (Array.isArray(patch.tags)) {
        target.tags = Array.from(
          new Set(patch.tags.map((t) => t.trim()).filter(Boolean))
        );
      }
    });
  }

  toggleTerrainTag(terrainId: string, tag: string): void {
    const clean = tag.trim();
    if (!clean || !this.state.terrain.some((t) => t.id === terrainId)) return;
    this.mutate((draft) => {
      const target = draft.terrain.find((t) => t.id === terrainId);
      if (!target) return;
      const idx = target.tags.indexOf(clean);
      if (idx >= 0) {
        target.tags.splice(idx, 1);
      } else {
        target.tags.push(clean);
      }
    });
  }

  setAllTerrainLocked(locked: boolean): void {
    if (this.state.terrain.length === 0) return;
    if (this.state.terrain.every((t) => t.locked === locked)) return;
    this.mutate((draft) => {
      for (const piece of draft.terrain) {
        if (
          !locked &&
          draft.scenarioState &&
          draft.scenarioState.phase !== "terrain_review" &&
          isProtectedScenarioTerrainPiece(draft, piece)
        ) {
          continue;
        }
        piece.locked = locked;
      }
    });
  }

  areAllTerrainLocked(): boolean {
    return (
      this.state.terrain.length > 0 &&
      this.state.terrain.every((t) => t.locked)
    );
  }

  deleteTerrain(terrainId: string): void {
    const group = this.getEditableTerrainTargetPieces(
      this.state.terrain,
      terrainId
    );
    if (
      group.length === 0 ||
      group.some(
        (p) => p.locked || isProtectedScenarioTerrainPiece(this.state, p)
      )
    ) {
      return;
    }
    const removeIds = new Set(group.map((p) => p.id));
    this.mutate((draft) => {
      draft.terrain = draft.terrain.filter((t) => !removeIds.has(t.id));
    });
  }

  /* ==========================================================================
   * Deployment Zone Actions
   * ======================================================================== */

  spawnDeploymentZone(
    zone: Omit<DeploymentZone, "id"> & { id?: string }
  ): string {
    const id = zone.id ?? makeId("dz");
    this.mutate((draft) => {
      draft.deploymentZones.push({
        id,
        side: zone.side,
        label: zone.label,
        points: zone.points.map((p) => ({
          x: roundCoord(p.x),
          y: roundCoord(p.y),
        })),
      });
    });
    this.selectEntity({ kind: "dz", id });
    return id;
  }

  spawnStandardDeploymentStrips(depthInches = 12): void {
    const w = this.state.board.width;
    const h = this.state.board.height;
    const d = Math.min(depthInches, h / 2);

    const southZone: DeploymentZone = {
      id: makeId("dz_south"),
      side: "south",
      label: `South Deployment (${d}")`,
      points: [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: d },
        { x: 0, y: d },
      ],
    };

    const northZone: DeploymentZone = {
      id: makeId("dz_north"),
      side: "north",
      label: `North Deployment (${d}")`,
      points: [
        { x: 0, y: h - d },
        { x: w, y: h - d },
        { x: w, y: h },
        { x: 0, y: h },
      ],
    };

    this.mutate((draft) => {
      draft.deploymentZones = [southZone, northZone];
    });
  }

  moveDeploymentZone(
    dzId: string,
    dx: number,
    dy: number,
    opts?: MutationOptions
  ): void {
    if (!this.state.deploymentZones.some((d) => d.id === dzId)) return;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
    this.mutate((draft) => {
      const dz = draft.deploymentZones.find((d) => d.id === dzId);
      if (!dz) return;
      dz.points = translatePolygon(dz.points, dx, dy);
    }, opts);
  }

  moveDeploymentZoneVertex(
    dzId: string,
    vertexIndex: number,
    x: number,
    y: number,
    opts?: MutationOptions
  ): void {
    const dz = this.state.deploymentZones.find((d) => d.id === dzId);
    if (!dz || !dz.points[vertexIndex]) return;
    this.mutate((draft) => {
      const target = draft.deploymentZones.find((d) => d.id === dzId);
      if (!target || !target.points[vertexIndex]) return;
      target.points[vertexIndex] = { x: roundCoord(x), y: roundCoord(y) };
    }, opts);
  }

  deleteDeploymentZone(dzId: string): void {
    if (!this.state.deploymentZones.some((d) => d.id === dzId)) return;
    this.mutate((draft) => {
      draft.deploymentZones = draft.deploymentZones.filter(
        (d) => d.id !== dzId
      );
    });
  }

  clearDeploymentZones(): void {
    if (this.state.deploymentZones.length === 0) return;
    this.mutate((draft) => {
      draft.deploymentZones = [];
    });
  }

  updateDeploymentZone(
    dzId: string,
    patch: Partial<Pick<DeploymentZone, "label" | "side">>
  ): void {
    if (!this.state.deploymentZones.some((d) => d.id === dzId)) return;
    this.mutate((draft) => {
      const dz = draft.deploymentZones.find((d) => d.id === dzId);
      if (!dz) return;
      if (typeof patch.label === "string" && patch.label.trim()) {
        dz.label = patch.label.trim().slice(0, 40);
      }
      if (patch.side === "south" || patch.side === "north") {
        dz.side = patch.side;
      }
    });
  }

  /* ==========================================================================
   * Scenario Marker Actions
   * ======================================================================== */

  spawnScenarioMarker(input?: SpawnScenarioMarkerInput): string {
    const id = makeId("obj");
    const label = input?.label?.trim() || this.getNextObjectiveLabel();
    const count = this.state.scenarioMarkers.length;
    const offsetX = ((count % 5) - 2) * 4;

    const marker: ScenarioMarker = {
      id,
      label,
      kind: input?.kind ?? "objective",
      x: roundCoord(
        input?.x ??
          Math.max(
            2,
            Math.min(
              this.state.board.width - 2,
              this.state.board.width / 2 + offsetX
            )
          )
      ),
      y: roundCoord(input?.y ?? this.state.board.height / 2),
      z: input?.z ?? 0,
      controlledBy: input?.controlledBy ?? "neutral",
      carriedByUnitId: null,
    };

    this.mutate((draft) => {
      draft.scenarioMarkers.push(marker);
    });

    this.selectEntity({ kind: "marker", id });
    return id;
  }

  moveScenarioMarker(
    markerId: string,
    x: number,
    y: number,
    opts?: MutationOptions
  ): void {
    if (!this.state.scenarioMarkers.some((m) => m.id === markerId)) return;
    this.mutate((draft) => {
      const marker = draft.scenarioMarkers.find((m) => m.id === markerId);
      if (!marker) return;
      const nextX = roundCoord(x);
      const nextY = roundCoord(y);
      if (marker.carriedByUnitId) {
        const carrier = draft.units[marker.carriedByUnitId];
        if (
          !carrier ||
          Math.abs(carrier.x - nextX) > 1e-3 ||
          Math.abs(carrier.y - nextY) > 1e-3
        ) {
          marker.carriedByUnitId = null;
        }
      }
      marker.x = nextX;
      marker.y = nextY;
    }, opts);
  }

  updateScenarioMarker(
    markerId: string,
    patch: Partial<
      Pick<
        ScenarioMarker,
        "label" | "kind" | "controlledBy" | "z" | "carriedByUnitId"
      >
    >
  ): void {
    if (!this.state.scenarioMarkers.some((m) => m.id === markerId)) return;
    this.mutate((draft) => {
      const marker = draft.scenarioMarkers.find((m) => m.id === markerId);
      if (!marker) return;

      if (typeof patch.label === "string" && patch.label.trim()) {
        marker.label = patch.label.trim().slice(0, 20);
      }
      if (
        patch.kind === "objective" ||
        patch.kind === "interactable" ||
        patch.kind === "relic"
      ) {
        marker.kind = patch.kind;
      }
      if (
        patch.controlledBy === "neutral" ||
        patch.controlledBy === "south" ||
        patch.controlledBy === "north"
      ) {
        marker.controlledBy = patch.controlledBy;
      }
      if (typeof patch.z === "number" && Number.isFinite(patch.z)) {
        marker.z = roundCoord(Math.max(-24, Math.min(36, patch.z)));
      }
      if (patch.carriedByUnitId !== undefined) {
        const nextCarrierId =
          patch.carriedByUnitId && draft.units[patch.carriedByUnitId]
            ? patch.carriedByUnitId
            : null;
        marker.carriedByUnitId = nextCarrierId;
        if (nextCarrierId) {
          const carrier = draft.units[nextCarrierId];
          if (carrier) {
            marker.x = carrier.x;
            marker.y = carrier.y;
            marker.z = carrier.z;
          }
        }
      }
    });
  }

  deleteScenarioMarker(markerId: string): void {
    if (!this.state.scenarioMarkers.some((m) => m.id === markerId)) return;
    this.mutate((draft) => {
      draft.scenarioMarkers = draft.scenarioMarkers.filter(
        (m) => m.id !== markerId
      );
    });
  }

  /* ==========================================================================
   * Match Metadata & Side Resource Pool Actions
   * ======================================================================== */

  updateMatchMeta(patch: {
    turn?: number;
    maxTurns?: number;
    note?: string;
    vp?: Partial<{ south: number; north: number }>;
    deedsVp?: Partial<{ south: number; north: number }>;
    rosterNames?: Partial<{ south: string; north: string }>;
  }): void {
    this.mutate((draft) => {
      if (typeof patch.turn === "number" && Number.isFinite(patch.turn)) {
        draft.turn = Math.max(1, Math.min(99, Math.round(patch.turn)));
      }
      if (
        typeof patch.maxTurns === "number" &&
        Number.isFinite(patch.maxTurns)
      ) {
        draft.maxTurns = Math.max(1, Math.min(99, Math.round(patch.maxTurns)));
      }
      if (typeof patch.note === "string") {
        draft.note = patch.note.slice(0, 240);
      }
      if (patch.vp) {
        if (
          typeof patch.vp.south === "number" &&
          Number.isFinite(patch.vp.south)
        ) {
          draft.vp.south = Math.max(0, Math.round(patch.vp.south));
        }
        if (
          typeof patch.vp.north === "number" &&
          Number.isFinite(patch.vp.north)
        ) {
          draft.vp.north = Math.max(0, Math.round(patch.vp.north));
        }
      }
      if (patch.deedsVp) {
        if (
          typeof patch.deedsVp.south === "number" &&
          Number.isFinite(patch.deedsVp.south)
        ) {
          draft.deedsVp.south = Math.max(0, Math.round(patch.deedsVp.south));
        }
        if (
          typeof patch.deedsVp.north === "number" &&
          Number.isFinite(patch.deedsVp.north)
        ) {
          draft.deedsVp.north = Math.max(0, Math.round(patch.deedsVp.north));
        }
      }
      if (patch.rosterNames) {
        if (
          typeof patch.rosterNames.south === "string" &&
          patch.rosterNames.south.trim()
        ) {
          draft.rosters.south.name = patch.rosterNames.south.trim().slice(0, 36);
        }
        if (
          typeof patch.rosterNames.north === "string" &&
          patch.rosterNames.north.trim()
        ) {
          draft.rosters.north.name = patch.rosterNames.north.trim().slice(0, 36);
        }
      }
    });
  }

  advanceTurnAndClearActivated(): void {
    this.forcedMoveConfig = { active: false, mode: this.forcedMoveConfig.mode };
    this.canvasPickMode = null;
    this.combatTargeting = null;
    this.stagedMove = null;
    this.mutate((draft) => {
      draft.turn = Math.max(1, draft.turn + 1);
      draft.activeActivation = null;
      draft.jointActivation = null;
      for (const u of Object.values(draft.units)) {
        u.flags = u.flags.filter((f) => f !== "activated" && f !== "deferred");
      }
      if (draft.matchConfig?.provingGround && draft.scenarioState) {
        draft.pendingReaction = null;
        draft.scenarioState.phase = "activation";
        if (draft.scenarioState.sideFirstActivationTaken) {
          draft.scenarioState.sideFirstActivationTaken = {
            south: false,
            north: false,
          };
        }
        draft.scenarioState.turnMeleeKillsByUnit = {};
        draft.actionLog = [
          ...(draft.actionLog ?? []),
          {
            type: "end_turn",
            side: draft.activeSide ?? "south",
          },
        ];
      }
    });
  }

  /* ==========================================================================
   * Turn Economy, Morale & Unit Activation Actions (Rules-Agnostic Store)
   * ======================================================================== */

  private syncActiveSideAfterActivationEnd(
    draft: MatchState,
    actorSide: Side,
    explicitNextSide?: Side
  ): void {
    if (explicitNextSide) {
      draft.activeSide = explicitNextSide;
      return;
    }
    if (draft.matchConfig?.provingGround) {
      draft.activeSide = actorSide;
      return;
    }
    const oppSide: Side = actorSide === "south" ? "north" : "south";
    if (this.sideHasUnactivatedUnits(draft, oppSide)) {
      draft.activeSide = oppSide;
    } else {
      draft.activeSide = actorSide;
    }
  }

  setActiveSide(side: Side): void {
    if (this.state.activeSide === side) return;
    this.mutate((draft) => {
      draft.activeSide = side;
    });
  }

  setSideWarbandState(side: Side, patch: Partial<SideWarbandState>): void {
    this.mutate((draft) => {
      if (!draft.sideState) {
        draft.sideState = {
          south: { shaken: false },
          north: { shaken: false },
        };
      }
      const target = draft.sideState[side];
      if (typeof patch.shaken === "boolean") {
        target.shaken = patch.shaken;
      }
      if (typeof patch.moraleCheckedTurn === "number") {
        target.moraleCheckedTurn = Math.max(
          1,
          Math.round(patch.moraleCheckedTurn)
        );
      }
      if (typeof patch.fled === "boolean") {
        if (patch.fled) {
          target.fled = true;
        } else {
          delete target.fled;
        }
      }
    });
  }

  private sideHasUnactivatedUnits(draft: MatchState, side: Side): boolean {
    for (const p of draft.rosters[side].profiles) {
      const u = draft.units[p.id];
      if (!u || isUnitNonBlocking(u, this.ruleset.statusFlags)) continue;
      if (!u.flags.includes("activated")) {
        return true;
      }
    }
    return false;
  }

  /**
   * Rules-agnostic helper: captures a unit's pose, markers, and flags prior to activation
   * so Referee Reset Activation can restore both partners cleanly.
   */
  private captureJointUnitResetSnapshot(
    u: UnitState
  ): JointActivationUnitResetSnapshot {
    return {
      x: roundCoord(u.x),
      y: roundCoord(u.y),
      z: roundCoord(u.z),
      rot: roundCoord(normalizeDegrees(u.rot)),
      markers: { ...u.markers },
      flags: [...u.flags],
    };
  }

  /**
   * Rules-agnostic RAW non-BG3 cross-partner movement closure:
   * once the currently focused partner commits a move, stunt, or attack, any
   * in-progress movement on the other partner's saved snapshot closes immediately.
   */
  private closePartnerSnapshotMovement(
    act: ActiveActivationState | null | undefined
  ): void {
    const snap = act?.fireteamPartnerSnapshot;
    if (!snap) return;
    if (snap.movementSlot !== null && snap.moveUsedInches > 1e-4) {
      snap.moveActionClosed = true;
    }
    if (snap.dashAttempted && snap.dashPassed) {
      snap.dashActionClosed = true;
    }
  }

  /**
   * Rules-agnostic joint hit recorder: keeps `jointActivation.hitsInflictedByUnitId`
   * and `activeActivation.jointHitTargetIds` strictly synchronized.
   */
  private recordJointHitsOnDraft(
    draft: MatchState,
    attackerId: string,
    targetIds: readonly string[]
  ): void {
    const act = draft.activeActivation;
    if (!act || targetIds.length === 0) return;
    if (act.fireteamPartnerId) {
      const jointList = act.jointHitTargetIds ?? [];
      for (const tid of targetIds) {
        const key = `${attackerId}:${tid}`;
        if (!jointList.includes(key)) {
          jointList.push(key);
        }
      }
      act.jointHitTargetIds = jointList;
    }
    if (draft.jointActivation && draft.jointActivation.unitIds.includes(attackerId)) {
      const prev = draft.jointActivation.hitsInflictedByUnitId[attackerId] ?? [];
      const next = [...prev];
      for (const tid of targetIds) {
        if (!next.includes(tid)) {
          next.push(tid);
        }
      }
      draft.jointActivation.hitsInflictedByUnitId[attackerId] = next;
    }
  }

  /**
   * Rules-agnostic end-of-activation handler honoring `jointActivation.endPolicy`:
   * - `"shared"` (default): ends BOTH partners, clears `activeActivation` & `jointActivation`, passes priority.
   * - `"independent_carry_on"`: ends ONLY `endingUnitId`, appends to `endedUnitIds`, and
   *   promotes the surviving un-ended partner to `activeActivation` until both have ended.
   */
  private endOrCarryOnJointActivationInDraft(
    draft: MatchState,
    endingUnitId: string,
    opts?: {
      forceEndBoth?: boolean;
      explicitNextSide?: Side;
    }
  ): { carriedOnUnitId: string | null; endedUnitIds: string[] } {
    const act = draft.activeActivation;
    const joint = draft.jointActivation;
    const actorProfile =
      draft.rosters.south.profiles.find((p) => p.id === endingUnitId) ??
      draft.rosters.north.profiles.find((p) => p.id === endingUnitId);
    const actorSide: Side = actorProfile?.side ?? draft.activeSide ?? "south";

    const isIndependent =
      !opts?.forceEndBoth &&
      Boolean(joint && joint.endPolicy === "independent_carry_on");

    if (isIndependent && act && joint) {
      const otherId =
        act.unitId === endingUnitId
          ? act.fireteamPartnerId ?? null
          : act.unitId;
      const uEnding = draft.units[endingUnitId];
      if (uEnding) {
        uEnding.flags = uEnding.flags.filter((f) => f !== "deferred");
        if (!uEnding.flags.includes("activated")) {
          uEnding.flags.push("activated");
        }
      }
      if (!joint.endedUnitIds.includes(endingUnitId)) {
        joint.endedUnitIds = [...joint.endedUnitIds, endingUnitId];
      }
      if (draft.scenarioState && this.scenarioHooks?.onActivationEnded) {
        this.scenarioHooks.onActivationEnded({
          draft,
          ruleset: this.ruleset,
          unitId: endingUnitId,
        });
      }

      const otherU = otherId ? draft.units[otherId] : undefined;
      const otherCanCarryOn = Boolean(
        otherId &&
          otherU &&
          !isUnitNonBlocking(otherU, this.ruleset.statusFlags) &&
          !otherU.flags.includes("activated") &&
          !joint.endedUnitIds.includes(otherId)
      );

      if (otherCanCarryOn && otherId && otherU) {
        if (act.unitId === endingUnitId) {
          const snap = act.fireteamPartnerSnapshot;
          const otherProf =
            draft.rosters.south.profiles.find((p) => p.id === otherId) ??
            draft.rosters.north.profiles.find((p) => p.id === otherId);
          const pDown = otherU.flags.includes("down");
          const incoming: FireteamMemberEconomySnapshot =
            snap && snap.unitId === otherId
              ? structuredClone(snap)
              : {
                  unitId: otherId,
                  beganActivationDown: pDown,
                  downDecision: pDown ? "pending" : "stood_free",
                  stoodUpFromDown: false,
                  movementSlot: null,
                  moveAllowanceInches: pDown ? 0 : otherProf?.move ?? 6,
                  moveUsedInches: 0,
                  chargeTargetIds: [],
                  chargeBonusRoll: null,
                  dashAttempted: false,
                  dashPassed: false,
                  dashFailedEndPending: false,
                  dashAllowanceInches: pDown ? 0 : otherProf?.move ?? 6,
                  dashUsedInches: 0,
                  activeDragMode: "idle",
                  shootUsed: false,
                  shootWasAssault: false,
                  shootWasHeavy: false,
                  fightUsed: false,
                  spellsCastIds: [],
                  taediumRiskyPending: false,
                  appliedTriggers: [],
                  moveStartPose: {
                    x: roundCoord(otherU.x),
                    y: roundCoord(otherU.y),
                    rot: roundCoord(normalizeDegrees(otherU.rot)),
                  },
                  dashStartPose: null,
                };
          draft.activeActivation = {
            ...incoming,
            fireteamPartnerId: null,
            fireteamPartnerSnapshot: null,
            jointHitTargetIds: [...(act.jointHitTargetIds ?? [])],
            refereeOverride: act.refereeOverride,
            activeDragMode: "idle",
          };
        } else {
          // The off-focus partner ended; keep focused actor active with partner cleared
          act.fireteamPartnerId = null;
          act.fireteamPartnerSnapshot = null;
        }
        return { carriedOnUnitId: otherId, endedUnitIds: [endingUnitId] };
      }

      // Both partners have now ended
      draft.activeActivation = null;
      draft.jointActivation = null;
      if (draft.scenarioState?.sideFirstActivationTaken) {
        draft.scenarioState.sideFirstActivationTaken[actorSide] = true;
      }
      this.syncActiveSideAfterActivationEnd(draft, actorSide, opts?.explicitNextSide);
      return { carriedOnUnitId: null, endedUnitIds: [endingUnitId] };
    }

    // Shared (or solo) termination: mark all un-ended units in the active pair activated
    const rawIds = new Set<string>([endingUnitId]);
    if (act) {
      rawIds.add(act.unitId);
      if (act.fireteamPartnerId) rawIds.add(act.fireteamPartnerId);
    }
    if (joint) {
      for (const id of joint.unitIds) {
        if (!joint.endedUnitIds.includes(id)) rawIds.add(id);
      }
    }
    const newlyEndedIds = [...rawIds].filter((id) => Boolean(draft.units[id]));
    for (const doneId of newlyEndedIds) {
      const uDone = draft.units[doneId];
      if (!uDone) continue;
      uDone.flags = uDone.flags.filter((f) => f !== "deferred");
      if (!uDone.flags.includes("activated")) {
        uDone.flags.push("activated");
      }
    }
    draft.activeActivation = null;
    draft.jointActivation = null;
    if (draft.scenarioState && this.scenarioHooks?.onActivationEnded) {
      for (const doneId of newlyEndedIds) {
        this.scenarioHooks.onActivationEnded({
          draft,
          ruleset: this.ruleset,
          unitId: doneId,
        });
      }
    }
    if (draft.scenarioState?.sideFirstActivationTaken) {
      draft.scenarioState.sideFirstActivationTaken[actorSide] = true;
    }
    this.syncActiveSideAfterActivationEnd(draft, actorSide, opts?.explicitNextSide);
    return { carriedOnUnitId: null, endedUnitIds: newlyEndedIds };
  }

  /**
   * Updates rules-agnostic Fireteam pair metadata across `rosters[side].profiles`
   * and any deployed `units[id]` entries in one atomic Undo snapshot.
   */
  setSideFireteamPairings(
    side: Side,
    pairs: ReadonlyArray<{
      fireteamId: string;
      unitAId: string;
      unitBId: string;
      fireteamKind?: string;
    }>
  ): void {
    this.mutate((draft) => {
      const pairByUnit = new Map<
        string,
        { fireteamId: string; partnerId: string; fireteamKind?: string }
      >();
      for (const pair of pairs) {
        if (!pair.fireteamId || !pair.unitAId || !pair.unitBId) continue;
        if (pair.unitAId === pair.unitBId) continue;
        if (pairByUnit.has(pair.unitAId) || pairByUnit.has(pair.unitBId)) continue;
        pairByUnit.set(pair.unitAId, {
          fireteamId: pair.fireteamId,
          partnerId: pair.unitBId,
          fireteamKind: pair.fireteamKind,
        });
        pairByUnit.set(pair.unitBId, {
          fireteamId: pair.fireteamId,
          partnerId: pair.unitAId,
          fireteamKind: pair.fireteamKind,
        });
      }

      for (const prof of draft.rosters[side].profiles) {
        const assigned = pairByUnit.get(prof.id);
        const u = draft.units[prof.id];
        if (assigned) {
          prof.fireteamId = assigned.fireteamId;
          prof.fireteamPartnerId = assigned.partnerId;
          if (assigned.fireteamKind) {
            prof.fireteamKind = assigned.fireteamKind;
          } else {
            delete prof.fireteamKind;
          }
          if (u) {
            u.fireteamId = assigned.fireteamId;
            u.fireteamPartnerId = assigned.partnerId;
            if (assigned.fireteamKind) {
              u.fireteamKind = assigned.fireteamKind;
            } else {
              delete u.fireteamKind;
            }
          }
        } else {
          delete prof.fireteamId;
          delete prof.fireteamPartnerId;
          delete prof.fireteamKind;
          if (u) {
            delete u.fireteamId;
            delete u.fireteamPartnerId;
            delete u.fireteamKind;
          }
        }
      }
    });
  }

  startUnitActivation(input: {
    unitId: string;
    fireteamPartnerId?: string | null;
    jointPartnerUnitId?: string | null;
    jointEndPolicy?: JointActivationEndPolicy;
    jointNonRiskyRolls?: boolean;
    jointRuleLabel?: string;
    moveAllowanceInches: number;
    dashAllowanceInches: number;
    isStartingDown?: boolean;
    partnerMoveAllowanceInches?: number;
    partnerDashAllowanceInches?: number;
    partnerIsStartingDown?: boolean;
  }): void {
    const profile = this.findUnitProfile(input.unitId);
    const u = this.state.units[input.unitId];
    if (!profile || !u || isUnitNonBlocking(u, this.ruleset.statusFlags)) {
      return;
    }

    const startingDown =
      input.isStartingDown ?? u.flags.includes("down");
    const requestedPartnerId =
      input.jointPartnerUnitId ?? input.fireteamPartnerId ?? null;
    const validPartner =
      requestedPartnerId &&
      requestedPartnerId !== input.unitId &&
      this.state.units[requestedPartnerId] &&
      !isUnitNonBlocking(
        this.state.units[requestedPartnerId],
        this.ruleset.statusFlags
      ) &&
      this.findUnitProfile(requestedPartnerId)?.side === profile.side
        ? requestedPartnerId
        : null;

    let partnerSnapshot: FireteamMemberEconomySnapshot | null = null;
    if (validPartner) {
      const pu = this.state.units[validPartner]!;
      const pProfile = this.findUnitProfile(validPartner)!;
      const pDown = input.partnerIsStartingDown ?? pu.flags.includes("down");
      const pMoveAllow =
        input.partnerMoveAllowanceInches ?? (pDown ? 0 : pProfile.move);
      const pDashAllow =
        input.partnerDashAllowanceInches ?? (pDown ? 0 : pProfile.move);
      partnerSnapshot = {
        unitId: validPartner,
        beganActivationDown: pDown,
        downDecision: pDown ? "pending" : "stood_free",
        stoodUpFromDown: false,
        movementSlot: null,
        moveAllowanceInches: pDown ? 0 : Math.max(0, roundCoord(pMoveAllow)),
        moveUsedInches: 0,
        moveActionClosed: false,
        chargeTargetIds: [],
        chargeBonusRoll: null,
        dashAttempted: false,
        dashPassed: false,
        dashFailedEndPending: false,
        dashAllowanceInches: pDown ? 0 : Math.max(0, roundCoord(pDashAllow)),
        dashUsedInches: 0,
        dashActionClosed: false,
        activeDragMode: "idle",
        shootUsed: false,
        shootWasAssault: false,
        shootWasHeavy: false,
        fightUsed: false,
        spellsCastIds: [],
        taediumRiskyPending: false,
        appliedTriggers: [],
        moveStartPose: {
          x: roundCoord(pu.x),
          y: roundCoord(pu.y),
          rot: roundCoord(normalizeDegrees(pu.rot)),
        },
        dashStartPose: null,
      };
    }

    this.forcedMoveConfig = { active: false, mode: this.forcedMoveConfig.mode };
    this.canvasPickMode = null;
    this.combatTargeting = null;
    this.selection = { kind: "unit", id: input.unitId };

    this.mutate((draft) => {
      draft.activeSide = profile.side;
      if (draft.scenarioState?.sideFirstActivationTaken) {
        draft.scenarioState.sideFirstActivationTaken[profile.side] = true;
      }
      if (draft.matchConfig) {
        draft.actionLog = [
          ...(draft.actionLog ?? []),
          {
            type: "start_activation",
            side: profile.side,
            unitId: input.unitId,
            ...(validPartner ? { fireteamPartnerId: validPartner } : {}),
          },
        ];
      }
      draft.activeActivation = {
        unitId: input.unitId,
        fireteamPartnerId: validPartner,
        ...(partnerSnapshot ? { fireteamPartnerSnapshot: partnerSnapshot } : {}),
        ...(validPartner ? { jointHitTargetIds: [] } : {}),
        beganActivationDown: startingDown,
        refereeOverride: this.refereeOverride,
        downDecision: startingDown ? "pending" : "stood_free",
        stoodUpFromDown: false,
        movementSlot: null,
        moveAllowanceInches: startingDown
          ? 0
          : Math.max(0, roundCoord(input.moveAllowanceInches)),
        moveUsedInches: 0,
        moveActionClosed: false,
        chargeTargetIds: [],
        chargeBonusRoll: null,
        dashAttempted: false,
        dashPassed: false,
        dashFailedEndPending: false,
        dashAllowanceInches: startingDown
          ? 0
          : Math.max(0, roundCoord(input.dashAllowanceInches)),
        dashUsedInches: 0,
        dashActionClosed: false,
        activeDragMode: "idle",
        shootUsed: false,
        shootWasAssault: false,
        shootWasHeavy: false,
        fightUsed: false,
        spellsCastIds: [],
        taediumRiskyPending: false,
        appliedTriggers: [],
        moveStartPose: {
          x: roundCoord(u.x),
          y: roundCoord(u.y),
          rot: roundCoord(normalizeDegrees(u.rot)),
        },
        dashStartPose: null,
      };
      if (validPartner) {
        const draftU = draft.units[input.unitId]!;
        const draftPU = draft.units[validPartner]!;
        draft.jointActivation = {
          unitIds: [input.unitId, validPartner],
          endPolicy: input.jointEndPolicy ?? "shared",
          endedUnitIds: [],
          hitsInflictedByUnitId: {
            [input.unitId]: [],
            [validPartner]: [],
          },
          ...(input.jointNonRiskyRolls ? { nonRiskyJointRolls: true } : {}),
          ...(input.jointRuleLabel ? { ruleLabel: input.jointRuleLabel } : {}),
          preActivationSnapshots: {
            [input.unitId]: this.captureJointUnitResetSnapshot(draftU),
            [validPartner]: this.captureJointUnitResetSnapshot(draftPU),
          },
        };
      } else {
        draft.jointActivation = null;
      }
      if (draft.scenarioState && this.scenarioHooks?.onActivationStarted) {
        this.scenarioHooks.onActivationStarted({
          draft,
          ruleset: this.ruleset,
          unitId: input.unitId,
        });
        if (validPartner) {
          this.scenarioHooks.onActivationStarted({
            draft,
            ruleset: this.ruleset,
            unitId: validPartner,
          });
        }
      }
    });
  }

  /**
   * Upgrades a fresh, untouched solo activation (0 distance moved, 0 actions/stunts/spells taken)
   * into a simultaneous joint activation with `partnerUnitId`.
   */
  joinPartnerActivation(input: {
    partnerUnitId: string;
    jointEndPolicy?: JointActivationEndPolicy;
    jointNonRiskyRolls?: boolean;
    jointRuleLabel?: string;
    partnerMoveAllowanceInches?: number;
    partnerDashAllowanceInches?: number;
    partnerIsStartingDown?: boolean;
  }): boolean {
    const act = this.state.activeActivation;
    if (!act || act.fireteamPartnerId || this.state.jointActivation || this.state.pendingReaction) {
      return false;
    }
    const isUntouched =
      act.movementSlot === null &&
      act.moveUsedInches < 1e-4 &&
      !act.dashAttempted &&
      act.dashUsedInches < 1e-4 &&
      !act.shootUsed &&
      !act.fightUsed &&
      act.spellsCastIds.length === 0;
    if (!isUntouched) return false;

    const actorProfile = this.findUnitProfile(act.unitId);
    const partnerProfile = this.findUnitProfile(input.partnerUnitId);
    const partnerU = this.state.units[input.partnerUnitId];
    const actorU = this.state.units[act.unitId];
    if (
      !actorProfile ||
      !actorU ||
      !partnerProfile ||
      !partnerU ||
      partnerProfile.id === actorProfile.id ||
      partnerProfile.side !== actorProfile.side ||
      isUnitNonBlocking(partnerU, this.ruleset.statusFlags) ||
      partnerU.flags.includes("activated")
    ) {
      return false;
    }

    const pDown = input.partnerIsStartingDown ?? partnerU.flags.includes("down");
    const pMoveAllow =
      input.partnerMoveAllowanceInches ?? (pDown ? 0 : partnerProfile.move);
    const pDashAllow =
      input.partnerDashAllowanceInches ?? (pDown ? 0 : partnerProfile.move);
    const partnerSnapshot: FireteamMemberEconomySnapshot = {
      unitId: partnerProfile.id,
      beganActivationDown: pDown,
      downDecision: pDown ? "pending" : "stood_free",
      stoodUpFromDown: false,
      movementSlot: null,
      moveAllowanceInches: pDown ? 0 : Math.max(0, roundCoord(pMoveAllow)),
      moveUsedInches: 0,
      moveActionClosed: false,
      chargeTargetIds: [],
      chargeBonusRoll: null,
      dashAttempted: false,
      dashPassed: false,
      dashFailedEndPending: false,
      dashAllowanceInches: pDown ? 0 : Math.max(0, roundCoord(pDashAllow)),
      dashUsedInches: 0,
      dashActionClosed: false,
      activeDragMode: "idle",
      shootUsed: false,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: false,
      spellsCastIds: [],
      taediumRiskyPending: false,
      appliedTriggers: [],
      moveStartPose: {
        x: roundCoord(partnerU.x),
        y: roundCoord(partnerU.y),
        rot: roundCoord(normalizeDegrees(partnerU.rot)),
      },
      dashStartPose: null,
    };

    this.mutate((draft) => {
      if (!draft.activeActivation) return;
      draft.activeActivation.fireteamPartnerId = partnerProfile.id;
      draft.activeActivation.fireteamPartnerSnapshot = partnerSnapshot;
      draft.activeActivation.jointHitTargetIds = [];
      draft.jointActivation = {
        unitIds: [act.unitId, partnerProfile.id],
        endPolicy: input.jointEndPolicy ?? "shared",
        endedUnitIds: [],
        hitsInflictedByUnitId: {
          [act.unitId]: [],
          [partnerProfile.id]: [],
        },
        ...(input.jointNonRiskyRolls ? { nonRiskyJointRolls: true } : {}),
        ...(input.jointRuleLabel ? { ruleLabel: input.jointRuleLabel } : {}),
        preActivationSnapshots: {
          [act.unitId]: this.captureJointUnitResetSnapshot(draft.units[act.unitId]!),
          [partnerProfile.id]: this.captureJointUnitResetSnapshot(
            draft.units[partnerProfile.id]!
          ),
        },
      };
      if (draft.scenarioState && this.scenarioHooks?.onActivationStarted) {
        this.scenarioHooks.onActivationStarted({
          draft,
          ruleset: this.ruleset,
          unitId: partnerProfile.id,
        });
      }
    });
    return true;
  }

  /**
   * Freely switches the currently acting member within a simultaneous joint activation,
   * preserving each member's personal movement/action usage and shared hit tracking.
   * Never switches while `state.pendingReaction` is open or when the partner has already ended.
   */
  switchFireteamActiveMember(targetUnitId?: string): boolean {
    const act = this.state.activeActivation;
    if (!act || !act.fireteamPartnerId || this.state.pendingReaction) return false;
    const partnerId = act.fireteamPartnerId;
    if (targetUnitId && targetUnitId !== partnerId) return false;
    if (this.state.jointActivation?.endedUnitIds.includes(partnerId)) {
      return false;
    }
    const partnerUnit = this.state.units[partnerId];
    const partnerProfile = this.findUnitProfile(partnerId);
    if (
      !partnerUnit ||
      !partnerProfile ||
      isUnitNonBlocking(partnerUnit, this.ruleset.statusFlags) ||
      partnerUnit.flags.includes("activated")
    ) {
      return false;
    }
    // Never switch into a partner that was knocked Down during this joint activation
    if (
      partnerUnit.flags.includes("down") &&
      act.fireteamPartnerSnapshot &&
      !act.fireteamPartnerSnapshot.beganActivationDown
    ) {
      return false;
    }

    this.forcedMoveConfig = { active: false, mode: this.forcedMoveConfig.mode };
    this.canvasPickMode = null;
    this.combatTargeting = null;
    this.selection = { kind: "unit", id: partnerId };

    this.mutate((draft) => {
      const a = draft.activeActivation;
      if (!a || !a.fireteamPartnerId) return;
      const oldActorId = a.unitId;
      const newActorId = a.fireteamPartnerId;
      const newActorUnit = draft.units[newActorId];
      const newActorProfile = this.findUnitProfile(newActorId);
      if (!newActorUnit || !newActorProfile) return;

      const savedOldSnapshot: FireteamMemberEconomySnapshot = {
        unitId: oldActorId,
        beganActivationDown: a.beganActivationDown,
        downDecision: a.downDecision,
        stoodUpFromDown: a.stoodUpFromDown,
        movementSlot: a.movementSlot,
        moveAllowanceInches: a.moveAllowanceInches,
        moveUsedInches: a.moveUsedInches,
        ...(a.moveActionClosed ? { moveActionClosed: true } : {}),
        moveStartPose: a.moveStartPose ? { ...a.moveStartPose } : null,
        ...(a.declaredChargeTargetId !== undefined
          ? { declaredChargeTargetId: a.declaredChargeTargetId }
          : {}),
        ...(a.chargeSucceeded !== undefined
          ? { chargeSucceeded: a.chargeSucceeded }
          : {}),
        chargeTargetIds: [...a.chargeTargetIds],
        chargeBonusRoll: a.chargeBonusRoll,
        dashAttempted: a.dashAttempted,
        dashPassed: a.dashPassed,
        dashFailedEndPending: a.dashFailedEndPending,
        dashAllowanceInches: a.dashAllowanceInches,
        dashUsedInches: a.dashUsedInches,
        ...(a.dashActionClosed ? { dashActionClosed: true } : {}),
        dashStartPose: a.dashStartPose ? { ...a.dashStartPose } : null,
        activeDragMode: "idle",
        shootUsed: a.shootUsed,
        shootWasAssault: a.shootWasAssault,
        shootWasHeavy: a.shootWasHeavy,
        fightUsed: a.fightUsed,
        ...(a.fightWeaponsUsed ? { fightWeaponsUsed: [...a.fightWeaponsUsed] } : {}),
        spellsCastIds: [...a.spellsCastIds],
        taediumRiskyPending: a.taediumRiskyPending,
        ...(a.charmOfAcediaPending ? { charmOfAcediaPending: true } : {}),
        ...(a.reloadEndPending ? { reloadEndPending: true } : {}),
        ...(a.divingChargeBonusPending ? { divingChargeBonusPending: true } : {}),
        appliedTriggers: [...a.appliedTriggers],
      };

      const pDown = newActorUnit.flags.includes("down");
      const incoming: FireteamMemberEconomySnapshot =
        a.fireteamPartnerSnapshot && a.fireteamPartnerSnapshot.unitId === newActorId
          ? structuredClone(a.fireteamPartnerSnapshot)
          : {
              unitId: newActorId,
              beganActivationDown: pDown,
              downDecision: pDown ? "pending" : "stood_free",
              stoodUpFromDown: false,
              movementSlot: null,
              moveAllowanceInches: pDown ? 0 : newActorProfile.move,
              moveUsedInches: 0,
              chargeTargetIds: [],
              chargeBonusRoll: null,
              dashAttempted: false,
              dashPassed: false,
              dashFailedEndPending: false,
              dashAllowanceInches: pDown ? 0 : newActorProfile.move,
              dashUsedInches: 0,
              activeDragMode: "idle",
              shootUsed: false,
              shootWasAssault: false,
              shootWasHeavy: false,
              fightUsed: false,
              spellsCastIds: [],
              taediumRiskyPending: false,
              appliedTriggers: [],
              moveStartPose: {
                x: roundCoord(newActorUnit.x),
                y: roundCoord(newActorUnit.y),
                rot: roundCoord(normalizeDegrees(newActorUnit.rot)),
              },
              dashStartPose: null,
            };

      draft.activeActivation = {
        unitId: newActorId,
        fireteamPartnerId: oldActorId,
        fireteamPartnerSnapshot: savedOldSnapshot,
        jointHitTargetIds: [...(a.jointHitTargetIds ?? [])],
        beganActivationDown: incoming.beganActivationDown,
        refereeOverride: a.refereeOverride,
        downDecision: incoming.downDecision,
        stoodUpFromDown: incoming.stoodUpFromDown,
        movementSlot: incoming.movementSlot,
        moveAllowanceInches: incoming.moveAllowanceInches,
        moveUsedInches: incoming.moveUsedInches,
        ...(incoming.moveActionClosed ? { moveActionClosed: true } : {}),
        moveStartPose: incoming.moveStartPose ?? {
          x: roundCoord(newActorUnit.x),
          y: roundCoord(newActorUnit.y),
          rot: roundCoord(normalizeDegrees(newActorUnit.rot)),
        },
        ...(incoming.declaredChargeTargetId !== undefined
          ? { declaredChargeTargetId: incoming.declaredChargeTargetId }
          : {}),
        ...(incoming.chargeSucceeded !== undefined
          ? { chargeSucceeded: incoming.chargeSucceeded }
          : {}),
        chargeTargetIds: [...incoming.chargeTargetIds],
        chargeBonusRoll: incoming.chargeBonusRoll,
        dashAttempted: incoming.dashAttempted,
        dashPassed: incoming.dashPassed,
        dashFailedEndPending: incoming.dashFailedEndPending,
        dashAllowanceInches: incoming.dashAllowanceInches,
        dashUsedInches: incoming.dashUsedInches,
        ...(incoming.dashActionClosed ? { dashActionClosed: true } : {}),
        dashStartPose: incoming.dashStartPose ?? null,
        activeDragMode: "idle",
        shootUsed: incoming.shootUsed,
        shootWasAssault: incoming.shootWasAssault,
        shootWasHeavy: incoming.shootWasHeavy,
        fightUsed: incoming.fightUsed,
        ...(incoming.fightWeaponsUsed
          ? { fightWeaponsUsed: [...incoming.fightWeaponsUsed] }
          : {}),
        spellsCastIds: [...incoming.spellsCastIds],
        taediumRiskyPending: incoming.taediumRiskyPending,
        ...(incoming.charmOfAcediaPending ? { charmOfAcediaPending: true } : {}),
        ...(incoming.reloadEndPending ? { reloadEndPending: true } : {}),
        ...(incoming.divingChargeBonusPending
          ? { divingChargeBonusPending: true }
          : {}),
        appliedTriggers: [...incoming.appliedTriggers],
      };
    });

    return true;
  }

  switchJointActiveUnit(targetUnitId: string): boolean {
    return this.switchFireteamActiveMember(targetUnitId);
  }

  resolveActivationDownStand(
    decision: "stood_half" | "stood_free" | "stay_down",
    allowances: { moveAllowanceInches: number; dashAllowanceInches: number }
  ): void {
    const act = this.state.activeActivation;
    if (!act) return;

    this.mutate((draft) => {
      const a = draft.activeActivation;
      if (!a) return;
      const u = draft.units[a.unitId];
      if (!u) return;

      a.downDecision = decision;
      if (decision === "stood_half" || decision === "stood_free") {
        u.flags = u.flags.filter((f) => f !== "down");
        a.stoodUpFromDown = decision === "stood_half";
        a.moveAllowanceInches = Math.max(
          0,
          roundCoord(allowances.moveAllowanceInches)
        );
        a.dashAllowanceInches = Math.max(
          0,
          roundCoord(allowances.dashAllowanceInches)
        );
        this.resolveDraftUnitNonOverlap(draft, a.unitId);
        a.moveStartPose = {
          x: roundCoord(u.x),
          y: roundCoord(u.y),
          rot: roundCoord(normalizeDegrees(u.rot)),
        };
      } else {
        if (!u.flags.includes("down")) {
          u.flags.push("down");
        }
        a.stoodUpFromDown = false;
        a.moveAllowanceInches = 0;
        a.dashAllowanceInches = 0;
      }
    });
  }

  updateActiveActivation(
    patch: Partial<ActiveActivationState>,
    opts?: MutationOptions
  ): void {
    if (!this.state.activeActivation) return;
    const shouldNotifyDashRiskyPass =
      opts?.commit !== false &&
      patch.dashPassed === true &&
      !this.state.activeActivation.dashPassed;
    this.mutate((draft) => {
      const a = draft.activeActivation;
      if (!a) return;
      const u = draft.units[a.unitId];
      Object.assign(a, patch);
      if (
        shouldNotifyDashRiskyPass &&
        draft.scenarioState &&
        this.scenarioHooks?.onRiskyRollPassed
      ) {
        this.scenarioHooks.onRiskyRollPassed({
          draft,
          ruleset: this.ruleset,
          unitId: a.unitId,
          sourceLabel: "Dash",
        });
      }
      if (u) {
        if (
          (patch.movementSlot === "move" || patch.activeDragMode === "move") &&
          patch.moveStartPose === undefined &&
          !a.moveStartPose &&
          a.moveUsedInches <= 1e-4
        ) {
          a.moveStartPose = {
            x: roundCoord(u.x),
            y: roundCoord(u.y),
            rot: roundCoord(normalizeDegrees(u.rot)),
          };
        }
        if (
          (patch.dashPassed === true || patch.activeDragMode === "dash") &&
          patch.dashStartPose === undefined &&
          !a.dashStartPose &&
          a.dashUsedInches <= 1e-4
        ) {
          a.dashStartPose = {
            x: roundCoord(u.x),
            y: roundCoord(u.y),
            rot: roundCoord(normalizeDegrees(u.rot)),
          };
        }
      }
    }, opts);
  }

  /**
   * Atomically commits final unit coordinates `(x, y, z)` AND increments
   * `moveUsedInches` (or `dashUsedInches`) on `activeActivation` in ONE single Undo snapshot.
   * Consumes any open `gestureSnapshot` from `beginGesture()` without rolling back
   * uncommitted drag coordinates or re-clamping against newly spent movement.
   */
  commitActivatedUnitMove(input: {
    unitId: string;
    x: number;
    y: number;
    z?: number;
    rot?: number;
    spentInches: number;
    usedAtDragStart?: number;
    mode?: ActiveDragAllowanceMode;
    approachFrom?: Point2D;
    pathPoints?: readonly Point2D[];
    chargeSucceeded?: boolean | null;
    chargeEngagedEnemyIds?: readonly string[];
  }): void {
    const existing = this.state.units[input.unitId];
    if (!existing) {
      this.cancelGesture();
      return;
    }

    const before = this.gestureSnapshot ?? cloneMatchState(this.state);
    this.gestureSnapshot = null;

    const beforeUnit = before.units[input.unitId] ?? existing;
    const prevPos: Point2D = input.approachFrom ?? {
      x: beforeUnit.x,
      y: beforeUnit.y,
    };

    const u = this.state.units[input.unitId];
    if (u) {
      u.x = roundCoord(input.x);
      u.y = roundCoord(input.y);
      if (typeof input.z === "number" && Number.isFinite(input.z)) {
        u.z = roundCoord(input.z);
      }
      if (typeof input.rot === "number" && Number.isFinite(input.rot)) {
        u.rot = roundCoord(normalizeDegrees(input.rot));
      }
      this.resolveDraftUnitNonOverlap(this.state, input.unitId, prevPos);
      for (const marker of this.state.scenarioMarkers) {
        if (marker.carriedByUnitId === input.unitId) {
          marker.x = u.x;
          marker.y = u.y;
          marker.z = u.z;
        }
      }
    }

    const landedUnit = this.state.units[input.unitId];
    const disp3D = landedUnit
      ? Math.hypot(
          landedUnit.x - beforeUnit.x,
          landedUnit.y - beforeUnit.y,
          landedUnit.z - beforeUnit.z
        )
      : 0;
    const effectiveSpent =
      disp3D < 0.01 || input.spentInches < 0.01
        ? 0
        : roundCoord(input.spentInches);

    if (disp3D < 0.01 && effectiveSpent === 0) {
      // Blocked or zero-distance (<0.01") drag: restore clean pre-drag state and spend 0"
      this.state = before;
      this.validateSelectionExists();
      this.emit();
      return;
    }

    if (
      landedUnit &&
      disp3D >= 0.01 &&
      this.state.scenarioState?.phase !== "deployment" &&
      landedUnit.flags.includes("dug_in")
    ) {
      landedUnit.flags = landedUnit.flags.filter((f) => f !== "dug_in");
    }

    let usedMoveMode: ActiveDragAllowanceMode = input.mode ?? "move";
    if (!this.forcedMoveConfig.active && effectiveSpent >= 0.01) {
      const a = this.state.activeActivation;
      if (a && a.unitId === input.unitId) {
        const effectiveMode = input.mode ?? a.activeDragMode;
        usedMoveMode = effectiveMode;
        if (effectiveMode === "dash") {
          const baseUsed =
            typeof input.usedAtDragStart === "number" &&
            Number.isFinite(input.usedAtDragStart)
              ? input.usedAtDragStart
              : before.activeActivation?.unitId === input.unitId
              ? before.activeActivation.dashUsedInches
              : a.dashUsedInches;
          if (!a.dashStartPose && baseUsed <= 1e-4) {
            a.dashStartPose = {
              x: roundCoord(beforeUnit.x),
              y: roundCoord(beforeUnit.y),
              rot: roundCoord(normalizeDegrees(beforeUnit.rot)),
            };
          }
          a.activeDragMode = "dash";
          a.dashUsedInches = roundCoord(Math.max(0, baseUsed + effectiveSpent));
          if (a.moveUsedInches > 1e-4) {
            a.moveActionClosed = true;
          }
        } else {
          const baseUsed =
            typeof input.usedAtDragStart === "number" &&
            Number.isFinite(input.usedAtDragStart)
              ? input.usedAtDragStart
              : before.activeActivation?.unitId === input.unitId
              ? before.activeActivation.moveUsedInches
              : a.moveUsedInches;
          if (!a.moveStartPose && baseUsed <= 1e-4) {
            a.moveStartPose = {
              x: roundCoord(beforeUnit.x),
              y: roundCoord(beforeUnit.y),
              rot: roundCoord(normalizeDegrees(beforeUnit.rot)),
            };
          }
          if (a.movementSlot === null) {
            a.movementSlot =
              effectiveMode === "charge"
                ? "charge"
                : effectiveMode === "retreat"
                ? "retreat"
                : "move";
          }
          if (a.activeDragMode === "idle") {
            a.activeDragMode = a.movementSlot;
          }
          a.moveUsedInches = roundCoord(Math.max(0, baseUsed + effectiveSpent));
          if (a.dashAttempted && a.dashPassed) {
            a.dashActionClosed = true;
          }
          if (a.movementSlot === "charge") {
            if (typeof input.chargeSucceeded === "boolean") {
              a.chargeSucceeded = input.chargeSucceeded;
            }
            if (
              input.chargeEngagedEnemyIds &&
              input.chargeEngagedEnemyIds.length > 0
            ) {
              const merged = new Set<string>(a.chargeTargetIds);
              for (const eid of input.chargeEngagedEnemyIds) {
                merged.add(eid);
              }
              a.chargeTargetIds = [...merged];
            }
          }
        }
        this.closePartnerSnapshotMovement(a);
        this.enforceActiveOvalAntiPivot(this.state, input.unitId);
      }
    }

    if (this.state.scenarioState && this.scenarioHooks) {
      const traversedPath: Point2D[] =
        input.pathPoints && input.pathPoints.length > 0
          ? [...input.pathPoints]
          : [
              { x: beforeUnit.x, y: beforeUnit.y },
              ...(this.stagedMove?.unitId === input.unitId
                ? this.stagedMove.waypoints.map((wp) => ({ x: wp.x, y: wp.y }))
                : []),
              ...(landedUnit ? [{ x: landedUnit.x, y: landedUnit.y }] : []),
            ];
      this.scenarioHooks.onUnitMoveCommitted?.({
        draft: this.state,
        before,
        ruleset: this.ruleset,
        unitId: input.unitId,
        mode: usedMoveMode,
        spentInches: effectiveSpent,
        pathPoints: traversedPath,
      });
      this.scenarioHooks.onUnitMarkersOrFlagsChanged?.({
        draft: this.state,
        before,
        ruleset: this.ruleset,
      });
    }

    if (!statesEqual(before, this.state)) {
      this.lastChangeKind = "mutation";
      this.pushUndoSnapshot(before);
      this.saveToLocalStorage();
    }

    this.syncAutoAuraDeclutter();
    this.validateSelectionExists();
    this.emit();
  }

  recordActivationMovementSpent(
    unitId: string,
    spentInches: number,
    opts?: MutationOptions
  ): void {
    if (this.forcedMoveConfig.active) return;
    const act = this.state.activeActivation;
    if (!act || act.unitId !== unitId || spentInches <= 1e-4) return;

    this.mutate((draft) => {
      const a = draft.activeActivation;
      if (!a || a.unitId !== unitId) return;
      if (a.activeDragMode === "dash") {
        a.dashUsedInches = roundCoord(
          Math.max(0, a.dashUsedInches + spentInches)
        );
      } else {
        if (a.movementSlot === null) {
          a.movementSlot =
            a.activeDragMode === "charge"
              ? "charge"
              : a.activeDragMode === "retreat"
              ? "retreat"
              : "move";
        }
        a.moveUsedInches = roundCoord(
          Math.max(0, a.moveUsedInches + spentInches)
        );
      }
    }, opts);
  }

  applyActivationTrigger(input: {
    triggerKey?: string;
    unitPatches?: {
      unitId: string;
      markerDeltas?: Record<string, number>;
      addFlags?: readonly string[];
      removeFlags?: readonly string[];
    }[];
    activationPatch?: Partial<ActiveActivationState>;
  }): void {
    this.mutate((draft) => {
      for (const up of input.unitPatches ?? []) {
        const u = draft.units[up.unitId];
        if (!u) continue;
        if (up.markerDeltas) {
          for (const [markerId, delta] of Object.entries(up.markerDeltas)) {
            if (!isFiniteNumber(delta) || delta === 0) continue;
            const def = this.ruleset.markerTypes.find((m) => m.id === markerId);
            const max = def?.max ?? 6;
            const next = Math.max(
              0,
              Math.min(max, Math.round((u.markers[markerId] ?? 0) + delta))
            );
            if (next <= 0) {
              delete u.markers[markerId];
            } else {
              u.markers[markerId] = next;
            }
          }
        }
        if (up.removeFlags) {
          const rem = new Set(up.removeFlags);
          u.flags = u.flags.filter((f) => !rem.has(f));
        }
        if (up.addFlags) {
          for (const flag of up.addFlags) {
            if (flag && !u.flags.includes(flag)) {
              u.flags.push(flag);
            }
          }
        }
      }

      if (draft.activeActivation) {
        if (
          input.triggerKey &&
          !draft.activeActivation.appliedTriggers.includes(input.triggerKey)
        ) {
          draft.activeActivation.appliedTriggers.push(input.triggerKey);
        }
        if (input.activationPatch) {
          Object.assign(draft.activeActivation, input.activationPatch);
        }
      }
    });
  }

  castActivationSpell(input: {
    spellId: string;
    deductions?: { unitId: string; markerId: string; amount: number }[];
    activationPatch?: Partial<ActiveActivationState>;
  }): void {
    const cleanSpell = input.spellId.trim();
    if (!cleanSpell || !this.state.activeActivation) return;

    this.mutate((draft) => {
      const a = draft.activeActivation;
      if (!a) return;
      for (const ded of input.deductions ?? []) {
        if (!isFiniteNumber(ded.amount) || ded.amount <= 0) continue;
        const u = draft.units[ded.unitId];
        if (!u) continue;
        const cur = u.markers[ded.markerId] ?? 0;
        const next = Math.max(0, cur - Math.round(ded.amount));
        if (next <= 0) {
          delete u.markers[ded.markerId];
        } else {
          u.markers[ded.markerId] = next;
        }
      }
      a.spellsCastIds.push(cleanSpell);
      if (input.activationPatch) {
        Object.assign(a, input.activationPatch);
      }
    });
  }

  /**
   * Rules-agnostic atomic mid-Move/Dash redeploy (e.g. teleport spell during a Move or Dash ACTION):
   * - Single Ctrl+Z Undo snapshot covering marker deductions, spell cast log, relocation `{ x, y, z }`,
   *   and preserving remaining Move/Dash movement allowance (`budget - preRedeploySpentInches`).
   */
  redeployActivatedUnit(input: {
    unitId: string;
    x: number;
    y: number;
    z: number;
    rot?: number;
    spellId: string;
    actionKind: "move" | "dash";
    preRedeploySpentInches?: number;
    deductions?: { unitId: string; markerId: string; amount: number }[];
  }): void {
    const act = this.state.activeActivation;
    const uCur = this.state.units[input.unitId];
    if (!act || act.unitId !== input.unitId || !uCur) return;

    this.canvasPickMode = null;
    this.stagedMove = null;
    this.lastChangeKind = "mutation";

    this.mutate((draft) => {
      const a = draft.activeActivation;
      const u = draft.units[input.unitId];
      if (!a || a.unitId !== input.unitId || !u) return;

      for (const ded of input.deductions ?? []) {
        if (!isFiniteNumber(ded.amount) || ded.amount <= 0) continue;
        const du = draft.units[ded.unitId];
        if (!du) continue;
        const cur = du.markers[ded.markerId] ?? 0;
        const next = Math.max(0, cur - Math.round(ded.amount));
        if (next <= 0) delete du.markers[ded.markerId];
        else du.markers[ded.markerId] = next;
      }

      const nextX = roundCoord(input.x);
      const nextY = roundCoord(input.y);
      const nextZ = roundCoord(input.z);
      const nextRot = roundCoord(normalizeDegrees(input.rot ?? u.rot));
      const moved =
        Math.hypot(nextX - u.x, nextY - u.y, nextZ - u.z) >= 0.01;

      u.x = nextX;
      u.y = nextY;
      u.z = nextZ;
      u.rot = nextRot;
      if (moved && u.flags.includes("dug_in")) {
        u.flags = u.flags.filter((f) => f !== "dug_in");
      }
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === input.unitId) {
          marker.x = u.x;
          marker.y = u.y;
          marker.z = u.z;
        }
      }

      const cleanSpell = input.spellId.trim();
      if (cleanSpell) {
        a.spellsCastIds.push(cleanSpell);
      }

      const preSpent = Math.max(0, roundCoord(input.preRedeploySpentInches ?? 0));
      if (input.actionKind === "dash") {
        a.activeDragMode = "dash";
        a.dashUsedInches = roundCoord(
          Math.min(a.dashAllowanceInches, a.dashUsedInches + preSpent)
        );
        a.dashStartPose = { x: nextX, y: nextY, rot: nextRot };
      } else {
        a.movementSlot = "move";
        a.activeDragMode = "move";
        a.moveUsedInches = roundCoord(
          Math.min(a.moveAllowanceInches, a.moveUsedInches + preSpent)
        );
        a.moveStartPose = { x: nextX, y: nextY, rot: nextRot };
      }
    });
  }

  setStagedMovePreferDivingCharge(prefer: boolean): void {
    if (!this.stagedMove) return;
    if (this.stagedMove.preferDivingCharge === prefer) return;
    this.stagedMove = { ...this.stagedMove, preferDivingCharge: prefer };
    this.emit();
  }

  deferActiveUnit(input?: {
    deduction?: { unitId: string; markerId: string; amount: number };
    nextSide?: Side;
  }): void {
    const act = this.state.activeActivation;
    if (!act) return;
    const actorProfile = this.findUnitProfile(act.unitId);

    this.forcedMoveConfig = { active: false, mode: this.forcedMoveConfig.mode };
    this.canvasPickMode = null;
    this.combatTargeting = null;

    this.mutate((draft) => {
      if (input?.deduction && input.deduction.amount > 0) {
        const uDed = draft.units[input.deduction.unitId];
        if (uDed) {
          const cur = uDed.markers[input.deduction.markerId] ?? 0;
          const next = Math.max(0, cur - Math.round(input.deduction.amount));
          if (next <= 0) delete uDed.markers[input.deduction.markerId];
          else uDed.markers[input.deduction.markerId] = next;
        }
      }

      const uActor = draft.units[act.unitId];
      if (uActor && !uActor.flags.includes("deferred")) {
        uActor.flags.push("deferred");
      }
      draft.activeActivation = null;
      draft.jointActivation = null;

      if (input?.nextSide || actorProfile) {
        this.syncActiveSideAfterActivationEnd(
          draft,
          actorProfile?.side ?? draft.activeSide ?? "south",
          input?.nextSide
        );
      }
    });
  }

  endUnitActivation(input?: {
    unitId?: string;
    enemyBloodUnitIds?: readonly string[];
    nextSide?: Side;
    endBoth?: boolean;
  }): void {
    const targetId = input?.unitId ?? this.state.activeActivation?.unitId;
    if (!targetId || !this.state.units[targetId]) return;
    const actorProfile = this.findUnitProfile(targetId);

    this.forcedMoveConfig = { active: false, mode: this.forcedMoveConfig.mode };
    this.canvasPickMode = null;
    this.combatTargeting = null;

    let carriedOnId: string | null = null;
    this.mutate((draft) => {
      const bloodDef = this.ruleset.markerTypes.find((m) => m.id === "blood");
      const bloodMax = bloodDef?.max ?? 6;
      for (const enemyId of input?.enemyBloodUnitIds ?? []) {
        const eu = draft.units[enemyId];
        if (!eu) continue;
        const nextBlood = Math.min(bloodMax, (eu.markers.blood ?? 0) + 1);
        eu.markers.blood = nextBlood;
      }

      if (
        draft.activeActivation?.unitId === targetId ||
        draft.activeActivation?.fireteamPartnerId === targetId
      ) {
        const res = this.endOrCarryOnJointActivationInDraft(draft, targetId, {
          forceEndBoth: input?.endBoth,
          explicitNextSide: input?.nextSide,
        });
        carriedOnId = res.carriedOnUnitId;
      } else {
        const uDone = draft.units[targetId];
        if (uDone) {
          uDone.flags = uDone.flags.filter((f) => f !== "deferred");
          if (!uDone.flags.includes("activated")) {
            uDone.flags.push("activated");
          }
        }
        if (draft.scenarioState && this.scenarioHooks?.onActivationEnded) {
          this.scenarioHooks.onActivationEnded({
            draft,
            ruleset: this.ruleset,
            unitId: targetId,
          });
        }
        if (actorProfile && draft.scenarioState?.sideFirstActivationTaken) {
          draft.scenarioState.sideFirstActivationTaken[actorProfile.side] = true;
        }
        if (input?.nextSide || actorProfile) {
          this.syncActiveSideAfterActivationEnd(
            draft,
            actorProfile?.side ?? draft.activeSide ?? "south",
            input?.nextSide
          );
        }
      }

      if (draft.matchConfig && actorProfile) {
        draft.actionLog = [
          ...(draft.actionLog ?? []),
          {
            type: "end_activation",
            side: actorProfile.side,
            unitId: targetId,
          },
        ];
      }
    });

    if (carriedOnId) {
      this.selection = { kind: "unit", id: carriedOnId };
      this.emit();
    }
  }

  cancelActiveActivation(): void {
    if (!this.state.activeActivation) return;
    this.canvasPickMode = null;
    this.combatTargeting = null;
    this.mutate((draft) => {
      draft.activeActivation = null;
      draft.jointActivation = null;
    });
  }

  setSidePoolValue(side: Side, key: string, value: number): void {
    const cleanKey = key.trim().slice(0, 24);
    if (!cleanKey) return;
    const clamped = Math.max(0, Math.round(value));
    this.mutate((draft) => {
      draft.sidePools[side][cleanKey] = clamped;
    });
  }

  adjustSidePoolValue(side: Side, key: string, delta: number): void {
    const current = this.state.sidePools[side][key] ?? 0;
    this.setSidePoolValue(side, key, current + delta);
  }

  deleteSidePoolKey(side: Side, key: string): void {
    if (!(key in this.state.sidePools[side])) return;
    this.mutate((draft) => {
      delete draft.sidePools[side][key];
    });
  }

  /* ==========================================================================
   * Dice Roll History Actions
   * ======================================================================== */

  recordRoll(entry: RollLogEntry): void {
    const normalized = normalizeRollLogEntry(entry);
    if (!normalized) return;
    this.mutate((draft) => {
      draft.rollLog = [normalized, ...draft.rollLog].slice(
        0,
        MAX_ROLL_LOG_ENTRIES
      );
    });
  }

  clearRollLog(): void {
    if (this.state.rollLog.length === 0) return;
    this.mutate((draft) => {
      draft.rollLog = [];
    });
  }

  /**
   * Commits a resolved 3D Verticality or Dangerous Terrain Stunt (Sheer Climb, Gap Jump,
   * Falling Injury, Diving Charge, Ledge Knockdown, or Dangerous Terrain) in ONE atomic Undo snapshot.
   */
  commitStuntOutcome(
    unitId: string,
    outcome: ResolvedStuntOutcome,
    opts?: {
      triggerKey?: string;
      usedAtMoveStart?: number;
      extraMarkerDeductions?: ReadonlyArray<{
        unitId: string;
        markerId: string;
        amount: number;
      }>;
    }
  ): void {
    const actorProfile = this.findUnitProfile(unitId);
    if (!actorProfile || !this.state.units[unitId]) return;

    if (outcome.endsActivation) {
      this.forcedMoveConfig = {
        active: false,
        mode: this.forcedMoveConfig.mode,
      };
      this.canvasPickMode = null;
      this.combatTargeting = null;
    }

    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;

      const allExtraDeductions = [
        ...(outcome.extraMarkerDeductions ?? []),
        ...(opts?.extraMarkerDeductions ?? []),
      ];
      for (const ded of allExtraDeductions) {
        if (!isFiniteNumber(ded.amount) || ded.amount <= 0) continue;
        const du = draft.units[ded.unitId];
        if (!du) continue;
        const cur = du.markers[ded.markerId] ?? 0;
        const next = Math.max(0, cur - Math.round(ded.amount));
        if (next <= 0) delete du.markers[ded.markerId];
        else du.markers[ded.markerId] = next;
      }

      for (const [markerId, dVal] of Object.entries(outcome.markerDeltas)) {
        if (!isFiniteNumber(dVal) || dVal === 0) continue;
        const def = this.ruleset.markerTypes.find((m) => m.id === markerId);
        const max = def?.max ?? 6;
        const next = Math.max(
          0,
          Math.min(max, Math.round((u.markers[markerId] ?? 0) + dVal))
        );
        if (next <= 0) delete u.markers[markerId];
        else u.markers[markerId] = next;
      }

      if (outcome.removeFlags.length > 0) {
        const remSet = new Set(outcome.removeFlags);
        u.flags = u.flags.filter((f) => !remSet.has(f));
      }
      for (const addF of outcome.addFlags) {
        if (addF && !u.flags.includes(addF)) {
          u.flags.push(addF);
        }
      }

      if (isFiniteNumber(outcome.setOracleCloakUsedTurn)) {
        u.oracleCloakUsedTurn = Math.max(
          1,
          Math.round(outcome.setOracleCloakUsedTurn)
        );
      }

      if (outcome.relocateTo) {
        const prevPos = { x: u.x, y: u.y };
        const prevZ = u.z;
        const prof =
          draft.rosters.south.profiles.find((p) => p.id === unitId) ??
          draft.rosters.north.profiles.find((p) => p.id === unitId);
        if (prof && !isUnitNonBlocking(u, this.ruleset.statusFlags)) {
          const safe = resolveSafeLedgeOrDisplacementLanding({
            preferredPos: { x: outcome.relocateTo.x, y: outcome.relocateTo.y },
            preferredZ: outcome.relocateTo.z,
            rot: u.rot,
            base: prof.base,
            effHeight: getEffectiveSilhouetteHeight(
              prof,
              u,
              this.ruleset.statusFlags
            ),
            terrain: draft.terrain,
            movementRules: this.ruleset.movement,
            blockers: this.getActiveUnitFootprints(unitId, draft),
            board: draft.board,
            upperZ: prevZ,
            requireBelowUpperZ: outcome.relocateTo.z < prevZ - 0.05,
            fallbackPos: { x: prevPos.x, y: prevPos.y, z: prevZ },
          });
          u.x = roundCoord(safe.x);
          u.y = roundCoord(safe.y);
          u.z = roundCoord(safe.z);
        } else {
          u.x = roundCoord(outcome.relocateTo.x);
          u.y = roundCoord(outcome.relocateTo.y);
          u.z = roundCoord(outcome.relocateTo.z);
          this.resolveDraftUnitNonOverlap(draft, unitId, prevPos);
        }
        if (
          draft.scenarioState?.phase !== "deployment" &&
          Math.hypot(u.x - prevPos.x, u.y - prevPos.y, u.z - prevZ) >= 0.01 &&
          u.flags.includes("dug_in")
        ) {
          u.flags = u.flags.filter((f) => f !== "dug_in");
        }
        for (const marker of draft.scenarioMarkers) {
          if (marker.carriedByUnitId === unitId) {
            marker.x = u.x;
            marker.y = u.y;
            marker.z = u.z;
          }
        }
      }

      const act = draft.activeActivation;
      if (act && act.unitId === unitId) {
        if (
          typeof outcome.clampedMoveSpentInches === "number" &&
          typeof opts?.usedAtMoveStart === "number"
        ) {
          const nextSpent = roundCoord(
            Math.max(0, opts.usedAtMoveStart + outcome.clampedMoveSpentInches)
          );
          if (act.activeDragMode === "dash") {
            act.dashUsedInches = nextSpent;
          } else {
            act.moveUsedInches = nextSpent;
          }
        }
        if (outcome.setsDivingChargeBonusPending) {
          act.divingChargeBonusPending = true;
        }
        if (
          outcome.passed &&
          !outcome.skippedRoll &&
          (outcome.kind === "sheer_climb" ||
            outcome.kind === "gap_jump" ||
            outcome.kind === "diving_charge") &&
          draft.scenarioState &&
          this.scenarioHooks?.onRiskyRollPassed
        ) {
          this.scenarioHooks.onRiskyRollPassed({
            draft,
            ruleset: this.ruleset,
            unitId,
            sourceLabel:
              outcome.kind === "diving_charge"
                ? "Diving Charge"
                : outcome.kind === "gap_jump"
                ? "Gap Jump"
                : "Climb",
          });
        }
        if (outcome.consumesCharmOfAcedia) {
          act.charmOfAcediaPending = false;
        }
        if (
          opts?.triggerKey &&
          !act.appliedTriggers.includes(opts.triggerKey)
        ) {
          act.appliedTriggers.push(opts.triggerKey);
        }
        this.closePartnerSnapshotMovement(act);
        if (outcome.endsActivation) {
          this.endOrCarryOnJointActivationInDraft(draft, unitId);
        }
      }

      if (outcome.rollLogEntries.length > 0) {
        const validRolls: RollLogEntry[] = [];
        for (const r of outcome.rollLogEntries) {
          const norm = normalizeRollLogEntry(r);
          if (norm) validRolls.push(norm);
        }
        if (validRolls.length > 0) {
          draft.rollLog = [...validRolls.reverse(), ...draft.rollLog].slice(
            0,
            MAX_ROLL_LOG_ENTRIES
          );
        }
      }
    });
  }

  /**
   * Commits a single resolved combat sub-attack (Shoot, Fight, Free Strike, Torture, or Spell)
   * as ONE Undo snapshot — updating markers, Down/OoA/Tough flags, forced pulls, activation
   * weapon slots / RELOAD / RISKY termination, Combat Log, and Roll Log atomically.
   */
  commitCombatSubAttack(input: {
    attackerId: string;
    actionMode: CombatActionMode;
    weaponSlotKey?: string;
    spellId?: string;
    isAssaultWeapon?: boolean;
    isHeavyWeapon?: boolean;
    isSubmachineGun?: boolean;
    isSubmachineGunSecondBurst?: boolean;
    alsoSpellsCastIds?: readonly string[];
    subAttackIndex?: number;
    unitDeltas: ReadonlyArray<{
      unitId: string;
      markerDeltas: Record<string, number>;
      addFlags: string[];
      removeFlags: string[];
      setOracleCloakUsedTurn?: number;
      movedTo?: { x: number; y: number; z: number };
    }>;
    setsCharmOfAcediaPending?: boolean;
    consumesCharmOfAcedia?: boolean;
    consumesTaediumRisky?: boolean;
    consumesDivingChargeBonus?: boolean;
    marksReloadEndAfterSequence?: boolean;
    endsAttackerActivation?: boolean;
    removedTerrainIds?: readonly string[];
    isMeleeAttack?: boolean;
    isTrueAttack?: boolean;
    combatLogEntry?: CombatLogEntry | null;
    rollLogEntries?: readonly RollLogEntry[];
  }): void {
    const attackerProfile = this.findUnitProfile(input.attackerId);
    if (!attackerProfile || !this.state.units[input.attackerId]) return;
    const beforeSnapshot = cloneMatchState(this.state);

    this.mutate((draft) => {
      if (input.removedTerrainIds && input.removedTerrainIds.length > 0) {
        const remSet = new Set(input.removedTerrainIds);
        draft.terrain = draft.terrain.filter(
          (t) => !remSet.has(t.id) || isProtectedScenarioTerrainPiece(draft, t)
        );
      }

      // 1. Apply unit marker, flag, Oracle Cloak cooldown, and forced-pull position deltas
      for (const delta of input.unitDeltas) {
        const u = draft.units[delta.unitId];
        if (!u) continue;

        for (const [markerId, dVal] of Object.entries(delta.markerDeltas)) {
          if (!isFiniteNumber(dVal) || dVal === 0) continue;
          const def = this.ruleset.markerTypes.find((m) => m.id === markerId);
          const max = def?.max ?? 6;
          const next = Math.max(
            0,
            Math.min(max, Math.round((u.markers[markerId] ?? 0) + dVal))
          );
          if (next <= 0) delete u.markers[markerId];
          else u.markers[markerId] = next;
        }

        if (delta.removeFlags.length > 0) {
          const remSet = new Set(delta.removeFlags);
          u.flags = u.flags.filter((f) => !remSet.has(f));
        }
        for (const addF of delta.addFlags) {
          if (addF && !u.flags.includes(addF)) {
            u.flags.push(addF);
          }
        }

        if (isFiniteNumber(delta.setOracleCloakUsedTurn)) {
          u.oracleCloakUsedTurn = Math.max(
            1,
            Math.round(delta.setOracleCloakUsedTurn)
          );
        }

        if (delta.movedTo) {
          const prevPos = { x: u.x, y: u.y };
          const prevZ = u.z;
          const prof =
            draft.rosters.south.profiles.find((p) => p.id === delta.unitId) ??
            draft.rosters.north.profiles.find((p) => p.id === delta.unitId);
          if (prof && !isUnitNonBlocking(u, this.ruleset.statusFlags)) {
            const safe = resolveSafeLedgeOrDisplacementLanding({
              preferredPos: { x: delta.movedTo.x, y: delta.movedTo.y },
              preferredZ: delta.movedTo.z,
              rot: u.rot,
              base: prof.base,
              effHeight: getEffectiveSilhouetteHeight(
                prof,
                u,
                this.ruleset.statusFlags
              ),
              terrain: draft.terrain,
              movementRules: this.ruleset.movement,
              blockers: this.getActiveUnitFootprints(delta.unitId, draft),
              board: draft.board,
              upperZ: prevZ,
              requireBelowUpperZ: delta.movedTo.z < prevZ - 0.05,
              fallbackPos: { x: prevPos.x, y: prevPos.y, z: prevZ },
            });
            u.x = roundCoord(safe.x);
            u.y = roundCoord(safe.y);
            u.z = roundCoord(safe.z);
          } else {
            u.x = roundCoord(delta.movedTo.x);
            u.y = roundCoord(delta.movedTo.y);
            u.z = roundCoord(delta.movedTo.z);
            this.resolveDraftUnitNonOverlap(draft, delta.unitId, prevPos);
          }
          for (const marker of draft.scenarioMarkers) {
            if (marker.carriedByUnitId === delta.unitId) {
              marker.x = u.x;
              marker.y = u.y;
              marker.z = u.z;
            }
          }
        }

        // If either member of the active activation (or solo active unit) was knocked Down or OoA, honor endPolicy
        if (
          draft.activeActivation &&
          (draft.activeActivation.unitId === delta.unitId ||
            draft.activeActivation.fireteamPartnerId === delta.unitId) &&
          (delta.addFlags.includes("down") || delta.addFlags.includes("ooa"))
        ) {
          this.endOrCarryOnJointActivationInDraft(draft, delta.unitId);
        }
      }

      // 2. Update active activation tracking if the attacker is the active unit
      const act = draft.activeActivation;
      if (act && act.unitId === input.attackerId) {
        this.closePartnerSnapshotMovement(act);
        // Track hits landed by this joint member for Concentrated Attack
        if (
          (act.fireteamPartnerId || draft.jointActivation) &&
          input.combatLogEntry &&
          (input.combatLogEntry.actionOutcome === "SUCCESS" ||
            input.combatLogEntry.actionOutcome === "CRITICAL" ||
            input.combatLogEntry.actionOutcome === "AUTO_SUCCESS")
        ) {
          this.recordJointHitsOnDraft(
            draft,
            input.attackerId,
            input.combatLogEntry.targets.map((t) => t.unitId)
          );
        }
        const isFirstSubAttack = (input.subAttackIndex ?? 1) <= 1;
        if (input.actionMode === "shoot") {
          if (isFirstSubAttack) {
            if (!act.shootUsed && input.isSubmachineGun) {
              if (!act.appliedTriggers.includes("smg_first_burst_used")) {
                act.appliedTriggers.push("smg_first_burst_used");
              }
            } else if (act.shootUsed && input.isSubmachineGunSecondBurst) {
              if (!act.appliedTriggers.includes("smg_second_burst_used")) {
                act.appliedTriggers.push("smg_second_burst_used");
              }
            }
          }
          act.shootUsed = true;
          act.shootWasAssault = Boolean(input.isAssaultWeapon);
          act.shootWasHeavy = Boolean(input.isHeavyWeapon);
        } else if (input.actionMode === "fight") {
          act.fightUsed = true;
          const prevUsed = act.fightWeaponsUsed ?? [];
          if (
            input.weaponSlotKey &&
            !prevUsed.includes(input.weaponSlotKey)
          ) {
            act.fightWeaponsUsed = [...prevUsed, input.weaponSlotKey];
          }
        } else if (input.actionMode === "torture") {
          act.fightUsed = true;
          const prevUsed = act.fightWeaponsUsed ?? [];
          if (!prevUsed.includes("torture")) {
            act.fightWeaponsUsed = [...prevUsed, "torture"];
          }
        } else if (input.actionMode === "spell" && input.spellId) {
          if (isFirstSubAttack) {
            act.spellsCastIds.push(input.spellId);
          }
        }
        for (const extraSpellId of input.alsoSpellsCastIds ?? []) {
          if (extraSpellId && isFirstSubAttack) {
            act.spellsCastIds.push(extraSpellId);
          }
        }

        if (input.setsCharmOfAcediaPending) {
          act.charmOfAcediaPending = true;
        } else if (input.consumesCharmOfAcedia) {
          act.charmOfAcediaPending = false;
        }

        if (input.consumesTaediumRisky) {
          act.taediumRiskyPending = false;
          if (!act.appliedTriggers.includes("taedium_operandi")) {
            act.appliedTriggers.push("taedium_operandi");
          }
        }

        if (
          input.consumesDivingChargeBonus ||
          (input.actionMode === "fight" &&
            input.isMeleeAttack !== false &&
            act.divingChargeBonusPending)
        ) {
          act.divingChargeBonusPending = false;
        }

        if (input.marksReloadEndAfterSequence) {
          act.reloadEndPending = true;
        }

        if (input.endsAttackerActivation) {
          this.endOrCarryOnJointActivationInDraft(draft, input.attackerId);
        }
      }

      // 3. Prepend Combat Log & Roll Log entries
      if (input.combatLogEntry) {
        const prevCombatLog = draft.combatLog ?? [];
        draft.combatLog = [
          structuredClone(input.combatLogEntry),
          ...prevCombatLog,
        ].slice(0, MAX_COMBAT_LOG_ENTRIES);
      }

      if (input.rollLogEntries && input.rollLogEntries.length > 0) {
        const validRolls: RollLogEntry[] = [];
        for (const r of input.rollLogEntries) {
          const norm = normalizeRollLogEntry(r);
          if (norm) validRolls.push(norm);
        }
        if (validRolls.length > 0) {
          draft.rollLog = [...validRolls.reverse(), ...draft.rollLog].slice(
            0,
            MAX_ROLL_LOG_ENTRIES
          );
        }
      }

      if (draft.scenarioState && this.scenarioHooks?.onCombatSubAttackCommitted) {
        this.scenarioHooks.onCombatSubAttackCommitted({
          draft,
          before: beforeSnapshot,
          ruleset: this.ruleset,
          attackerId: input.attackerId,
          actionMode: input.actionMode,
          isMeleeAttack: input.isMeleeAttack,
          isTrueAttack: input.isTrueAttack,
          unitDeltas: input.unitDeltas,
          combatLogEntry: input.combatLogEntry,
        });
      }
    });
  }

  clearCombatLog(): void {
    if (!this.state.combatLog || this.state.combatLog.length === 0) return;
    this.mutate((draft) => {
      draft.combatLog = [];
    });
  }

  /* ==========================================================================
   * Named Checkpoints (5 Slots), .tc-match.json File I/O & Clipboard Bridge
   * ======================================================================== */

  private loadCheckpointsFromStorage(): SavedCheckpoint[] {
    try {
      const raw = window.localStorage.getItem(CHECKPOINTS_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const valid: SavedCheckpoint[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const slot = item as Partial<SavedCheckpoint>;
        const validated = validateAndNormalizeMatchState(slot.state);
        if (
          typeof slot.id === "string" &&
          typeof slot.name === "string" &&
          typeof slot.savedAt === "number" &&
          validated.ok
        ) {
          valid.push({
            id: slot.id,
            name: slot.name,
            savedAt: slot.savedAt,
            turn: validated.state.turn,
            unitCount: Object.keys(validated.state.units).length,
            state: validated.state,
          });
        }
        if (valid.length >= MAX_CHECKPOINT_SLOTS) break;
      }
      return valid;
    } catch {
      return [];
    }
  }

  private saveCheckpointsToStorage(): void {
    try {
      window.localStorage.setItem(
        CHECKPOINTS_STORAGE_KEY,
        JSON.stringify(this.checkpoints)
      );
    } catch {
      // Ignore storage quota errors silently
    }
  }

  saveCheckpoint(
    name?: string,
    overwriteId?: string
  ): { ok: true; slot: SavedCheckpoint } | { ok: false; error: string } {
    const unitCount = Object.keys(this.state.units).length;
    const snapshot = cloneMatchState(this.state);

    if (overwriteId) {
      const existing = this.checkpoints.find((c) => c.id === overwriteId);
      if (!existing) {
        return { ok: false, error: "Target checkpoint slot not found." };
      }
      if (name && name.trim()) {
        existing.name = name.trim().slice(0, 36);
      }
      existing.savedAt = Date.now();
      existing.turn = this.state.turn;
      existing.unitCount = unitCount;
      existing.state = snapshot;
      this.saveCheckpointsToStorage();
      this.emit();
      return { ok: true, slot: existing };
    }

    if (this.checkpoints.length >= MAX_CHECKPOINT_SLOTS) {
      return {
        ok: false,
        error: `All ${MAX_CHECKPOINT_SLOTS} checkpoint slots are full. Overwrite or delete a slot first.`,
      };
    }

    const defaultLabel = `Turn ${this.state.turn} (${
      this.checkpoints.length + 1
    })`;
    const slot: SavedCheckpoint = {
      id: makeId("ckpt"),
      name: (name?.trim() || defaultLabel).slice(0, 36),
      savedAt: Date.now(),
      turn: this.state.turn,
      unitCount,
      state: snapshot,
    };

    this.checkpoints.push(slot);
    this.saveCheckpointsToStorage();
    this.emit();
    return { ok: true, slot };
  }

  loadCheckpoint(checkpointId: string): boolean {
    const slot = this.checkpoints.find((c) => c.id === checkpointId);
    if (!slot) return false;
    this.applyImportedMatchState(slot.state);
    return true;
  }

  deleteCheckpoint(checkpointId: string): boolean {
    const beforeLen = this.checkpoints.length;
    this.checkpoints = this.checkpoints.filter((c) => c.id !== checkpointId);
    if (this.checkpoints.length === beforeLen) return false;
    this.saveCheckpointsToStorage();
    this.emit();
    return true;
  }

  parseMatchStateJson(
    rawJson: string
  ): { ok: true; state: MatchState } | { ok: false; error: string } {
    return parseAndValidateMatchStateJson(rawJson);
  }

  /**
   * Applies an imported/pasted/checkpoint MatchState onto the centralized store
   * and pushes the previous board state onto the 50-step Undo stack so Ctrl+Z
   * immediately reverts any load or paste.
   */
  applyImportedMatchState(nextState: MatchState): void {
    this.gestureSnapshot = null;
    const before = cloneMatchState(this.state);
    const clean = cloneMatchState(nextState);
    this.mutate(
      (draft) => {
        Object.assign(draft, clean);
      },
      { commit: false }
    );
    if (!statesEqual(before, this.state)) {
      this.lastChangeKind = "import";
      this.pushUndoSnapshot(before);
      this.saveToLocalStorage();
      this.emit();
    }
  }

  importMatchStateJson(
    rawJson: string
  ): { ok: true } | { ok: false; error: string } {
    const validated = this.parseMatchStateJson(rawJson);
    if (!validated.ok) {
      return validated;
    }
    this.applyImportedMatchState(validated.state);
    return { ok: true };
  }

  /**
   * Pretty-printed JSON for `.tc-match.json` file download.
   */
  serializePrettyMatchJson(): string {
    return JSON.stringify(this.state, null, 2);
  }

  /**
   * Compact Clipboard Bridge `STATE` JSON rounding all `x, y, z` coordinates
   * to 2 decimal places and all unit `rot` values to integer degrees.
   */
  serializeCompactStateJson(): string {
    const compact = cloneMatchState(this.state);

    for (const dz of compact.deploymentZones) {
      dz.points = dz.points.map((p) => ({
        x: round2(p.x),
        y: round2(p.y),
      }));
    }

    for (const piece of compact.terrain) {
      piece.floorZ = round2(piece.floorZ);
      piece.blockingZ = round2(piece.blockingZ);
      piece.points = piece.points.map((p) => ({
        x: round2(p.x),
        y: round2(p.y),
      }));
    }

    for (const marker of compact.scenarioMarkers) {
      marker.x = round2(marker.x);
      marker.y = round2(marker.y);
      marker.z = round2(marker.z);
    }

    for (const u of Object.values(compact.units)) {
      u.x = round2(u.x);
      u.y = round2(u.y);
      u.z = round2(u.z);
      u.rot = Math.round(normalizeDegrees(u.rot)) % 360;
    }

    return JSON.stringify(compact);
  }

  /* ==========================================================================
   * Selection Deletion Helper
   * ======================================================================== */

  canDeleteSelection(): boolean {
    if (!this.selection) return false;
    if (this.selection.kind === "terrain") {
      const piece = this.state.terrain.find((t) => t.id === this.selection?.id);
      return Boolean(
        piece &&
          !piece.locked &&
          !isProtectedScenarioTerrainPiece(this.state, piece)
      );
    }
    return true;
  }

  deleteSelectedEntity(): boolean {
    if (!this.selection) return false;
    const { kind, id } = this.selection;
    if (kind === "unit") {
      this.deleteUnit(id);
      return true;
    }
    if (kind === "terrain") {
      const piece = this.state.terrain.find((t) => t.id === id);
      if (
        !piece ||
        piece.locked ||
        isProtectedScenarioTerrainPiece(this.state, piece)
      ) {
        return false;
      }
      this.deleteTerrain(id);
      return true;
    }
    if (kind === "marker") {
      this.deleteScenarioMarker(id);
      return true;
    }
    if (kind === "dz") {
      this.deleteDeploymentZone(id);
      return true;
    }
    return false;
  }
}
