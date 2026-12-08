import {
  buildTerrainFootprint,
  normalizeDegrees,
  rotatePolygonAroundCentroid,
  roundCoord,
  translatePolygon,
} from "./geometry";
import type {
  AuraDisplayMode,
  BaseShape,
  BoardConfig,
  DeploymentZone,
  EntitySelection,
  MatchState,
  MoveCapMode,
  Point2D,
  RulesetConstants,
  ScenarioMarker,
  ScenarioMarkerKind,
  Side,
  TerrainFootprintShape,
  TerrainPiece,
  UnitAura,
  UnitProfile,
} from "./types";

const AUTOSAVE_STORAGE_KEY = "trench_box.autosave.v1";
const MAX_HISTORY_STEPS = 50;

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
  move?: number;
  fly?: boolean;
  auras?: UnitAura[];
  keywords?: string[];
  x?: number;
  y?: number;
  z?: number;
  rot?: number;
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
    note: "",
  };
}

function isValidSavedMatchState(raw: unknown): raw is MatchState {
  if (!raw || typeof raw !== "object") return false;
  const s = raw as Partial<MatchState>;
  return (
    s.schemaVersion === 1 &&
    typeof s.rulesetId === "string" &&
    Boolean(s.board) &&
    typeof s.board?.width === "number" &&
    typeof s.board?.height === "number" &&
    Array.isArray(s.deploymentZones) &&
    Array.isArray(s.terrain) &&
    Array.isArray(s.scenarioMarkers) &&
    Boolean(s.rosters?.south) &&
    Array.isArray(s.rosters?.south?.profiles) &&
    Boolean(s.rosters?.north) &&
    Array.isArray(s.rosters?.north?.profiles) &&
    Boolean(s.units) &&
    typeof s.units === "object"
  );
}

export class EngineStore {
  private ruleset: RulesetConstants;
  private state: MatchState;
  private undoStack: MatchState[] = [];
  private redoStack: MatchState[] = [];
  private gestureSnapshot: MatchState | null = null;

  // Transient UI state (not serialized into MatchState)
  private selection: EntitySelection = null;
  private auraMode: AuraDisplayMode = "all";
  private disabledAuraRadii = new Set<number>();
  private moveCapMode: MoveCapMode = "clamp";

  private listeners = new Set<() => void>();

  constructor(ruleset: RulesetConstants) {
    this.ruleset = ruleset;
    this.state = this.loadFromLocalStorage() ?? createBlankMatchState(ruleset);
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

  getState(): MatchState {
    return this.state;
  }

  getSelection(): EntitySelection {
    return this.selection;
  }

  getAuraMode(): AuraDisplayMode {
    return this.auraMode;
  }

  getMoveCapMode(): MoveCapMode {
    return this.moveCapMode;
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

  /* ==========================================================================
   * Persistence & 50-Step Undo / Redo Stack
   * ======================================================================== */

  private loadFromLocalStorage(): MatchState | null {
    try {
      const raw = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (isValidSavedMatchState(parsed)) {
        return parsed;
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

    mutator(this.state);

    if (shouldCommit && before) {
      if (!statesEqual(before, this.state)) {
        this.pushUndoSnapshot(before);
        this.saveToLocalStorage();
      }
    }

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
      this.pushUndoSnapshot(before);
      this.saveToLocalStorage();
      this.emit();
    }
  }

  cancelGesture(): void {
    if (!this.gestureSnapshot) return;
    this.state = this.gestureSnapshot;
    this.gestureSnapshot = null;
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
    this.validateSelectionExists();
    this.saveToLocalStorage();
    this.emit();
  }

  private validateSelectionExists(): void {
    if (!this.selection) return;
    const { kind, id } = this.selection;
    let exists = false;
    if (kind === "unit") {
      exists = Boolean(this.state.units[id] && this.findUnitProfile(id));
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

  /* ==========================================================================
   * View & Aura Controls
   * ======================================================================== */

  selectEntity(selection: EntitySelection): void {
    const same =
      this.selection?.kind === selection?.kind &&
      this.selection?.id === selection?.id;
    if (same) return;
    this.selection = selection;
    this.validateSelectionExists();
    this.emit();
  }

  setAuraMode(mode: AuraDisplayMode): void {
    if (this.auraMode === mode) return;
    this.auraMode = mode;
    this.emit();
  }

  setMoveCapMode(mode: MoveCapMode): void {
    if (this.moveCapMode === mode) return;
    this.moveCapMode = mode;
    this.emit();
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
    this.disabledAuraRadii.clear();
    this.mutate((draft) => {
      Object.assign(draft, blank);
    });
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

    const profile: UnitProfile = {
      id,
      code,
      name,
      unitType: input.unitType?.trim() || "Trooper",
      side: input.side,
      base: structuredClone(input.base),
      silhouetteHeight: input.silhouetteHeight,
      move: typeof input.move === "number" && !Number.isNaN(input.move) ? input.move : 6,
      fly: Boolean(input.fly),
      keywords: input.keywords ? [...input.keywords] : [],
      auras: input.auras ? input.auras.map((a) => ({ ...a })) : [],
    };

    this.mutate((draft) => {
      draft.rosters[input.side].profiles.push(profile);
      draft.units[id] = {
        x: input.x ?? defaultX,
        y: input.y ?? defaultY,
        z: input.z ?? 0,
        rot: normalizeDegrees(input.rot ?? defaultRot),
        markers: {},
        flags: [],
      };
    });

    this.selectEntity({ kind: "unit", id });
    return id;
  }

  moveUnit(
    unitId: string,
    x: number,
    y: number,
    opts?: MutationOptions
  ): void {
    if (!this.state.units[unitId]) return;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      u.x = roundCoord(x);
      u.y = roundCoord(y);
    }, opts);
  }

  rotateUnit(
    unitId: string,
    deltaDeg: number,
    opts?: MutationOptions
  ): void {
    if (!this.state.units[unitId]) return;
    this.mutate((draft) => {
      const u = draft.units[unitId];
      if (!u) return;
      u.rot = roundCoord(normalizeDegrees(u.rot + deltaDeg));
    }, opts);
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
      for (const marker of draft.scenarioMarkers) {
        if (marker.carriedByUnitId === unitId) {
          marker.carriedByUnitId = null;
        }
      }
    });
  }

  /* ==========================================================================
   * Terrain Actions
   * ======================================================================== */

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
      : buildTerrainFootprint(input.shape ?? "box_6x6", center);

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
    const piece = this.state.terrain.find((t) => t.id === terrainId);
    if (!piece || piece.locked) return;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;

    this.mutate((draft) => {
      const target = draft.terrain.find((t) => t.id === terrainId);
      if (!target || target.locked) return;
      target.points = translatePolygon(target.points, dx, dy);
    }, opts);
  }

  rotateTerrain(
    terrainId: string,
    deltaDeg: number,
    opts?: MutationOptions
  ): void {
    const piece = this.state.terrain.find((t) => t.id === terrainId);
    if (!piece || piece.locked) return;

    this.mutate((draft) => {
      const target = draft.terrain.find((t) => t.id === terrainId);
      if (!target || target.locked) return;
      target.points = rotatePolygonAroundCentroid(target.points, deltaDeg);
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
    if (!this.state.terrain.some((t) => t.id === terrainId)) return;
    this.mutate((draft) => {
      const target = draft.terrain.find((t) => t.id === terrainId);
      if (target) {
        target.locked = !target.locked;
      }
    });
  }

  setAllTerrainLocked(locked: boolean): void {
    if (this.state.terrain.length === 0) return;
    if (this.state.terrain.every((t) => t.locked === locked)) return;
    this.mutate((draft) => {
      for (const piece of draft.terrain) {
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
    const piece = this.state.terrain.find((t) => t.id === terrainId);
    if (!piece || piece.locked) return;
    this.mutate((draft) => {
      draft.terrain = draft.terrain.filter((t) => t.id !== terrainId);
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
      marker.x = roundCoord(x);
      marker.y = roundCoord(y);
    }, opts);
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
   * Selection Deletion Helper
   * ======================================================================== */

  canDeleteSelection(): boolean {
    if (!this.selection) return false;
    if (this.selection.kind === "terrain") {
      const piece = this.state.terrain.find((t) => t.id === this.selection?.id);
      return Boolean(piece && !piece.locked);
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
      if (!piece || piece.locked) return false;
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
