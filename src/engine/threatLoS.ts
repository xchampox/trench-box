import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  getBaseRadiiInches,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  pointInPolygon,
  roundCoord,
} from "./geometry";
import type {
  EntitySelection,
  LoSStatus,
  LoSUnitOccluder25D,
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitState,
  UnitThreatProfileSpec,
} from "./types";

/* ============================================================================
 * 2.5D LoS-True Threat Visibility Sampler & Memoized Cache (Rules-Agnostic)
 * ----------------------------------------------------------------------------
 * Evaluates walkable surface points `(px, py, floorZ(px, py))` using `computeLoS25D`
 * with AABB terrain pre-filtering and early-exit enemy sorting. Zero faction/item IDs
 * live here — ruleset weapon/charge threat ranges are supplied via callback.
 * ========================================================================== */

/** 0 = blocked / out-of-range / unwalkable, 1 = PARTIAL (Cover), 2 = CLEAR */
export type ThreatCellVisibility = 0 | 1 | 2;

export interface ThreatVisibilityGrid {
  key: string;
  mode: "selected" | "all";
  boardWidth: number;
  boardHeight: number;
  cellSizeInches: number;
  cols: number;
  rows: number;
  /** Row-major Uint8Array (`row * cols + col`), where `row = 0` is South (`y = 0.5 * cellSize`). */
  cells: Uint8Array;
  /** Side of the threat source(s) rendered in this wash (`"south"` or `"north"`). */
  sourceSide: Side;
  /** Friendly viewer side for color-tinting (`sourceSide === viewerSide` -> cyan/amber, else red/amber). */
  viewerSide: Side;
  /** Populated in `selected` mode for outer max-range arc rendering. */
  subjectUnitId?: string;
  subjectPose?: { x: number; y: number; z: number; rot: number };
  maxThreatRangeInches?: number;
  threatKind?: "ranged" | "melee";
  rangeLabel?: string;
}

export interface ThreatSightline {
  fromUnitId: string;
  fromCode: string;
  fromSide: Side;
  toUnitId: string;
  toCode: string;
  fromPoint: Point2D;
  toPoint: Point2D;
  gap3D: number;
  losStatus: Exclude<LoSStatus, "BLOCKED">;
  rangeLabel: string;
  threatKind: "ranged" | "melee";
}

interface TerrainWithAabb {
  piece: TerrainPiece;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  isInfiniteHeight: boolean;
  isNonStandable: boolean;
  isImpassable: boolean;
}

const SAMPLE_INFANTRY_BASE_MM = 25;
const SAMPLE_INFANTRY_RADIUS_IN = (SAMPLE_INFANTRY_BASE_MM / 25.4) * 0.5; // ~0.492"
const SAMPLE_INFANTRY_HEIGHT_IN = 1.5;

const VIRTUAL_SAMPLE_PROFILE: UnitProfile = {
  id: "__threat_los_sample__",
  side: "north",
  code: "PT",
  name: "Sample Point",
  unitType: "infantry",
  base: { kind: "round", mm: SAMPLE_INFANTRY_BASE_MM },
  silhouetteHeight: SAMPLE_INFANTRY_HEIGHT_IN,
  move: 0,
  fly: false,
  keywords: [],
  auras: [],
};

const VIRTUAL_SAMPLE_BASE_STATE: UnitState = {
  x: 0,
  y: 0,
  z: 0,
  rot: 0,
  markers: {},
  flags: [],
};

function findUnitProfile(state: MatchState, unitId: string): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

/**
 * Resolves the friendly viewer side for `Threat: All` (enemy killzone) and friendly/enemy
 * tinting in `Threat: Selected`:
 * 1. In Human-vs-Bot matches, locks viewerSide to the Human side so All-Enemy Killzone
 *    always highlights Bot threat lanes.
 * 2. Otherwise follows activeActivation -> selected unit -> activeSide -> "south".
 */
export function resolveThreatViewerSide(
  state: MatchState,
  selection: EntitySelection
): Side {
  const ctrls = state.matchConfig?.controllers;
  if (ctrls) {
    const southHuman = ctrls.south === "human";
    const northHuman = ctrls.north === "human";
    if (southHuman && !northHuman) return "south";
    if (northHuman && !southHuman) return "north";
  }
  if (state.activeActivation) {
    const actProf = findUnitProfile(state, state.activeActivation.unitId);
    if (actProf) return actProf.side;
  }
  if (selection?.kind === "unit") {
    const selProf = findUnitProfile(state, selection.id);
    if (selProf) return selProf.side;
  }
  return state.activeSide ?? "south";
}

/**
 * Resolves the inspected unit for `Threat: Selected` mode:
 * prioritizes the explicitly selected unit (friendly OR enemy!) so clicking any enemy
 * inspects that enemy's 2.5D LoS & range, falling back to `activeActivation.unitId`.
 */
export function resolveSelectedThreatSubjectId(
  state: MatchState,
  selection: EntitySelection
): string | null {
  if (selection?.kind === "unit" && state.units[selection.id]) {
    return selection.id;
  }
  if (state.activeActivation && state.units[state.activeActivation.unitId]) {
    return state.activeActivation.unitId;
  }
  return null;
}

function buildTerrainAabbIndex(
  terrain: readonly TerrainPiece[],
  impassableTag: string,
  infiniteHeightTags: readonly string[]
): TerrainWithAabb[] {
  const infSet = new Set(infiniteHeightTags);
  const out: TerrainWithAabb[] = [];
  for (let i = 0; i < terrain.length; i++) {
    const piece = terrain[i];
    if (piece.points.length < 3) continue;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let j = 0; j < piece.points.length; j++) {
      const pt = piece.points[j];
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const isInfiniteHeight = piece.tags.some((t) => infSet.has(t));
    const isImpassable = Boolean(impassableTag && piece.tags.includes(impassableTag));
    const isNonStandable = isNonStandableBarrierPiece(piece);
    out.push({
      piece,
      minX,
      maxX,
      minY,
      maxY,
      isInfiniteHeight,
      isNonStandable,
      isImpassable,
    });
  }
  return out;
}

/**
 * Samples the topmost walkable surface elevation `floorZ` at `(px, py)`.
 * Returns `walkable: false` when `(px, py)` falls inside infinite-height smoke or
 * inside a solid non-standable wall/impassable footprint with no elevated deck above it.
 */
export function sampleWalkableSurfaceAtPoint(
  px: number,
  py: number,
  indexedTerrain: readonly TerrainWithAabb[]
): { walkable: boolean; floorZ: number } {
  const pt: Point2D = { x: px, y: py };
  let hasWalkable = false;
  let bestFloorZ = Number.NEGATIVE_INFINITY;
  let matchingBarriers: TerrainWithAabb[] | null = null;

  for (let i = 0; i < indexedTerrain.length; i++) {
    const item = indexedTerrain[i];
    if (px < item.minX || px > item.maxX || py < item.minY || py > item.maxY) {
      continue;
    }
    if (!pointInPolygon(pt, item.piece.points)) continue;

    if (item.isInfiniteHeight) {
      return { walkable: false, floorZ: 0 };
    }
    if (item.isImpassable || item.isNonStandable) {
      if (!matchingBarriers) matchingBarriers = [];
      matchingBarriers.push(item);
      continue;
    }
    if (!hasWalkable || item.piece.floorZ > bestFloorZ) {
      hasWalkable = true;
      bestFloorZ = item.piece.floorZ;
    }
  }

  const floorZ = hasWalkable ? bestFloorZ : 0;

  if (matchingBarriers) {
    for (let i = 0; i < matchingBarriers.length; i++) {
      const b = matchingBarriers[i].piece;
      const lowZ = b.undersideZ ?? Number.NEGATIVE_INFINITY;
      const topZ = Math.max(b.floorZ, b.blockingZ);
      // Solid barrier occupies the standing silhouette space at `floorZ`
      if (topZ > floorZ + 0.1 && lowZ < floorZ + SAMPLE_INFANTRY_HEIGHT_IN - 0.05) {
        return { walkable: false, floorZ };
      }
    }
  }

  return { walkable: true, floorZ };
}

function collectRayCandidateTerrain(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padInches: number,
  indexedTerrain: readonly TerrainWithAabb[],
  scratch: TerrainPiece[]
): TerrainPiece[] {
  scratch.length = 0;
  const minX = (ax < bx ? ax : bx) - padInches;
  const maxX = (ax > bx ? ax : bx) + padInches;
  const minY = (ay < by ? ay : by) - padInches;
  const maxY = (ay > by ? ay : by) + padInches;

  for (let i = 0; i < indexedTerrain.length; i++) {
    const item = indexedTerrain[i];
    if (
      item.maxX < minX ||
      item.minX > maxX ||
      item.maxY < minY ||
      item.minY > maxY
    ) {
      continue;
    }
    scratch.push(item.piece);
  }
  return scratch;
}

function collectRayCandidateUnitOccluders(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padInches: number,
  occluders: readonly LoSUnitOccluder25D[],
  excludeIdA: string | null | undefined,
  excludeIdB: string | null | undefined,
  scratch: LoSUnitOccluder25D[]
): LoSUnitOccluder25D[] {
  scratch.length = 0;
  if (occluders.length === 0) return scratch;
  const minX = (ax < bx ? ax : bx) - padInches;
  const maxX = (ax > bx ? ax : bx) + padInches;
  const minY = (ay < by ? ay : by) - padInches;
  const maxY = (ay > by ? ay : by) + padInches;

  for (let i = 0; i < occluders.length; i++) {
    const u = occluders[i];
    if (u.id === excludeIdA || u.id === excludeIdB) continue;
    if (
      u.x + u.coreRadius < minX ||
      u.x - u.coreRadius > maxX ||
      u.y + u.coreRadius < minY ||
      u.y - u.coreRadius > maxY
    ) {
      continue;
    }
    scratch.push(u);
  }
  return scratch;
}

/**
 * Evaluates a single-model 2.5D LoS visibility grid over walkable surface points `(px, py, floorZ)`
 * within `maxThreatRangeInches` (`~1.0"` on 36x36, `~1.25"` on 48x48).
 */
export function buildSelectedThreatVisibilityGrid(input: {
  key: string;
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  poseOverride?: { x: number; y: number; z: number; rot: number } | null;
  excludeUnitId?: string | null;
  threatProfile: UnitThreatProfileSpec;
  viewerSide: Side;
  cellSizeOverride?: number;
}): ThreatVisibilityGrid | null {
  const {
    key,
    state,
    ruleset,
    unitId,
    poseOverride,
    excludeUnitId,
    threatProfile,
    viewerSide,
    cellSizeOverride,
  } = input;
  const profile = findUnitProfile(state, unitId);
  const rawState = state.units[unitId];
  if (!profile || !rawState || isUnitNonBlocking(rawState, ruleset.statusFlags)) {
    return null;
  }

  const maxRange = threatProfile.maxThreatRangeInches;
  if (!(maxRange > 0)) return null;

  const obsState: UnitState = poseOverride
    ? {
        ...rawState,
        x: roundCoord(poseOverride.x),
        y: roundCoord(poseOverride.y),
        z: roundCoord(poseOverride.z),
        rot: roundCoord(poseOverride.rot),
      }
    : rawState;

  const boardW = state.board.width;
  const boardH = state.board.height;
  const cellSize =
    cellSizeOverride ?? (Math.max(boardW, boardH) <= 38 ? 1.0 : 1.25);
  const cols = Math.max(1, Math.ceil(boardW / cellSize));
  const rows = Math.max(1, Math.ceil(boardH / cellSize));
  const cells = new Uint8Array(cols * rows);

  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const impassableTag = ruleset.movement?.impassableTag ?? "impassable";
  const indexedTerrain = buildTerrainAabbIndex(
    state.terrain,
    impassableTag,
    infTags
  );

  const obsRadii = getBaseRadiiInches(profile.base);
  const obsMaxR = Math.max(obsRadii.rx, obsRadii.ry);
  const rayPad = obsMaxR + SAMPLE_INFANTRY_RADIUS_IN + 0.15;
  const maxCenterDist = maxRange + obsMaxR + SAMPLE_INFANTRY_RADIUS_IN + 0.05;
  const maxCenterDistSq = maxCenterDist * maxCenterDist;

  // Tight grid loop bounds clamped to observer's max 2D reach
  const minCol = Math.max(0, Math.floor((obsState.x - maxCenterDist) / cellSize));
  const maxCol = Math.min(cols - 1, Math.ceil((obsState.x + maxCenterDist) / cellSize));
  const minRow = Math.max(0, Math.floor((obsState.y - maxCenterDist) / cellSize));
  const maxRow = Math.min(rows - 1, Math.ceil((obsState.y + maxCenterDist) / cellSize));

  const scratchTerrain: TerrainPiece[] = [];
  const scratchUnits: LoSUnitOccluder25D[] = [];
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    excludeUnitId ? [unitId, excludeUnitId] : [unitId]
  );
  const sampleTarget: UnitState = { ...VIRTUAL_SAMPLE_BASE_STATE };

  for (let row = minRow; row <= maxRow; row++) {
    const py = Math.min(boardH - 0.05, (row + 0.5) * cellSize);
    const dy = py - obsState.y;
    const dySq = dy * dy;
    const rowOffset = row * cols;

    for (let col = minCol; col <= maxCol; col++) {
      const px = Math.min(boardW - 0.05, (col + 0.5) * cellSize);
      const dx = px - obsState.x;
      const dist2DSq = dx * dx + dySq;
      if (dist2DSq > maxCenterDistSq) continue;

      const surf = sampleWalkableSurfaceAtPoint(px, py, indexedTerrain);
      if (!surf.walkable) continue;

      // Fast 3D lower-bound range cull before raycast
      const centerDist2D = Math.sqrt(dist2DSq);
      const approxGap2D = Math.max(
        0,
        centerDist2D - obsMaxR - SAMPLE_INFANTRY_RADIUS_IN
      );
      const dz = surf.floorZ - obsState.z;
      if (approxGap2D * approxGap2D + dz * dz > (maxRange + 0.05) * (maxRange + 0.05)) {
        continue;
      }

      const candTerrain = collectRayCandidateTerrain(
        obsState.x,
        obsState.y,
        px,
        py,
        rayPad,
        indexedTerrain,
        scratchTerrain
      );
      const candUnits = collectRayCandidateUnitOccluders(
        obsState.x,
        obsState.y,
        px,
        py,
        rayPad,
        unitOccluders,
        unitId,
        excludeUnitId,
        scratchUnits
      );

      // Fast path: open ground with zero intervening terrain or unit body-cores in ray AABB
      if (
        candTerrain.length === 0 &&
        candUnits.length === 0 &&
        Math.abs(surf.floorZ) < 1e-4 &&
        Math.abs(obsState.z) < 1e-4
      ) {
        if (approxGap2D <= maxRange + 1e-4) {
          cells[rowOffset + col] = 2;
        }
        continue;
      }

      sampleTarget.x = px;
      sampleTarget.y = py;
      sampleTarget.z = surf.floorZ;

      const los = computeLoS25D({
        observerProfile: profile,
        observerState: obsState,
        targetProfile: VIRTUAL_SAMPLE_PROFILE,
        targetState: sampleTarget,
        terrain: candTerrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: infTags,
        unitOccluders: candUnits,
      });

      if (los.status === "BLOCKED") continue;
      if (los.gap3D > maxRange + 1e-4) continue;
      cells[rowOffset + col] = los.status === "CLEAR" ? 2 : 1;
    }
  }

  return {
    key,
    mode: "selected",
    boardWidth: boardW,
    boardHeight: boardH,
    cellSizeInches: cellSize,
    cols,
    rows,
    cells,
    sourceSide: profile.side,
    viewerSide,
    subjectUnitId: profile.id,
    subjectPose: {
      x: obsState.x,
      y: obsState.y,
      z: obsState.z,
      rot: obsState.rot,
    },
    maxThreatRangeInches: maxRange,
    threatKind: threatProfile.threatKind,
    rangeLabel: threatProfile.rangeLabel,
  };
}

/**
 * Evaluates a unified All-Enemy 2.5D LoS Killzone Wash (`~1.25"–1.5"` grid).
 * Distance-sorts active non-OoA enemies per cell and early-exits on the first enemy
 * with `dist3D <= maxRange` and clear/partial `computeLoS25D`.
 */
export function buildAllEnemyKillzoneGrid(input: {
  key: string;
  state: MatchState;
  ruleset: RulesetConstants;
  viewerSide: Side;
  getThreatProfile: (unitId: string) => UnitThreatProfileSpec | null;
  excludeUnitId?: string | null;
  cellSizeOverride?: number;
}): ThreatVisibilityGrid {
  const {
    key,
    state,
    ruleset,
    viewerSide,
    getThreatProfile,
    excludeUnitId,
    cellSizeOverride,
  } = input;
  const enemySide: Side = viewerSide === "south" ? "north" : "south";
  const boardW = state.board.width;
  const boardH = state.board.height;
  const cellSize =
    cellSizeOverride ?? (Math.max(boardW, boardH) <= 38 ? 1.25 : 1.5);
  const cols = Math.max(1, Math.ceil(boardW / cellSize));
  const rows = Math.max(1, Math.ceil(boardH / cellSize));
  const cells = new Uint8Array(cols * rows);

  interface EnemyThreatEntry {
    profile: UnitProfile;
    uState: UnitState;
    maxRange: number;
    obsMaxR: number;
    maxCenterDistSq: number;
    rayPad: number;
  }

  const enemies: EnemyThreatEntry[] = [];
  for (const prof of state.rosters[enemySide].profiles) {
    const u = state.units[prof.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    const spec = getThreatProfile(prof.id);
    if (!spec || !(spec.maxThreatRangeInches > 0)) continue;
    const radii = getBaseRadiiInches(prof.base);
    const obsMaxR = Math.max(radii.rx, radii.ry);
    const maxCenter = spec.maxThreatRangeInches + obsMaxR + SAMPLE_INFANTRY_RADIUS_IN + 0.05;
    enemies.push({
      profile: prof,
      uState: u,
      maxRange: spec.maxThreatRangeInches,
      obsMaxR,
      maxCenterDistSq: maxCenter * maxCenter,
      rayPad: obsMaxR + SAMPLE_INFANTRY_RADIUS_IN + 0.15,
    });
  }

  if (enemies.length === 0) {
    return {
      key,
      mode: "all",
      boardWidth: boardW,
      boardHeight: boardH,
      cellSizeInches: cellSize,
      cols,
      rows,
      cells,
      sourceSide: enemySide,
      viewerSide,
    };
  }

  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const impassableTag = ruleset.movement?.impassableTag ?? "impassable";
  const indexedTerrain = buildTerrainAabbIndex(
    state.terrain,
    impassableTag,
    infTags
  );

  const scratchTerrain: TerrainPiece[] = [];
  const scratchUnits: LoSUnitOccluder25D[] = [];
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    excludeUnitId ? [excludeUnitId] : undefined
  );
  const sampleTarget: UnitState = { ...VIRTUAL_SAMPLE_BASE_STATE };
  const candidates: Array<{ enemy: EnemyThreatEntry; dist3DSq: number; approxGap2D: number }> = [];

  for (let row = 0; row < rows; row++) {
    const py = Math.min(boardH - 0.05, (row + 0.5) * cellSize);
    const rowOffset = row * cols;

    for (let col = 0; col < cols; col++) {
      const px = Math.min(boardW - 0.05, (col + 0.5) * cellSize);

      const surf = sampleWalkableSurfaceAtPoint(px, py, indexedTerrain);
      if (!surf.walkable) continue;

      candidates.length = 0;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        const dx = px - e.uState.x;
        const dy = py - e.uState.y;
        const d2Sq = dx * dx + dy * dy;
        if (d2Sq > e.maxCenterDistSq) continue;
        const d2 = Math.sqrt(d2Sq);
        const approxGap2D = Math.max(0, d2 - e.obsMaxR - SAMPLE_INFANTRY_RADIUS_IN);
        const dz = surf.floorZ - e.uState.z;
        const d3Sq = approxGap2D * approxGap2D + dz * dz;
        if (d3Sq > (e.maxRange + 0.05) * (e.maxRange + 0.05)) continue;
        candidates.push({ enemy: e, dist3DSq: d3Sq, approxGap2D });
      }

      if (candidates.length === 0) continue;
      if (candidates.length > 1) {
        candidates.sort((a, b) => a.dist3DSq - b.dist3DSq);
      }

      sampleTarget.x = px;
      sampleTarget.y = py;
      sampleTarget.z = surf.floorZ;

      for (let i = 0; i < candidates.length; i++) {
        const { enemy: e, approxGap2D } = candidates[i];
        const candTerrain = collectRayCandidateTerrain(
          e.uState.x,
          e.uState.y,
          px,
          py,
          e.rayPad,
          indexedTerrain,
          scratchTerrain
        );
        const candUnits = collectRayCandidateUnitOccluders(
          e.uState.x,
          e.uState.y,
          px,
          py,
          e.rayPad,
          unitOccluders,
          e.profile.id,
          excludeUnitId,
          scratchUnits
        );

        if (
          candTerrain.length === 0 &&
          candUnits.length === 0 &&
          Math.abs(surf.floorZ) < 1e-4 &&
          Math.abs(e.uState.z) < 1e-4
        ) {
          if (approxGap2D <= e.maxRange + 1e-4) {
            cells[rowOffset + col] = 2;
            break; // Early-exit on first clear threat!
          }
          continue;
        }

        const los = computeLoS25D({
          observerProfile: e.profile,
          observerState: e.uState,
          targetProfile: VIRTUAL_SAMPLE_PROFILE,
          targetState: sampleTarget,
          terrain: candTerrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: infTags,
          unitOccluders: candUnits,
        });

        if (los.status === "BLOCKED") continue;
        if (los.gap3D > e.maxRange + 1e-4) continue;

        cells[rowOffset + col] = los.status === "CLEAR" ? 2 : 1;
        break; // Early-exit on first clear/partial enemy threat!
      }
    }
  }

  return {
    key,
    mode: "all",
    boardWidth: boardW,
    boardHeight: boardH,
    cellSizeInches: cellSize,
    cols,
    rows,
    cells,
    sourceSide: enemySide,
    viewerSide,
  };
}

/**
 * Computes crisp `computeLoS25D` sightlines from a `Selected` unit to all live opposing
 * models that are visible (`CLEAR` / `PARTIAL`) and within `threatProfile.maxThreatRangeInches`.
 */
export function computeSelectedThreatSightlines(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  poseOverride?: { x: number; y: number; z: number; rot: number } | null;
  threatProfile: UnitThreatProfileSpec;
}): ThreatSightline[] {
  const { state, ruleset, unitId, poseOverride, threatProfile } = input;
  const obsProf = findUnitProfile(state, unitId);
  const rawObs = state.units[unitId];
  if (!obsProf || !rawObs || isUnitNonBlocking(rawObs, ruleset.statusFlags)) {
    return [];
  }
  const obsState: UnitState = poseOverride
    ? {
        ...rawObs,
        x: roundCoord(poseOverride.x),
        y: roundCoord(poseOverride.y),
        z: roundCoord(poseOverride.z),
        rot: roundCoord(poseOverride.rot),
      }
    : rawObs;

  const oppSide: Side = obsProf.side === "south" ? "north" : "south";
  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const maxRange = threatProfile.maxThreatRangeInches;
  const allOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [obsProf.id]
  );
  const out: ThreatSightline[] = [];

  for (const tgtProf of state.rosters[oppSide].profiles) {
    const tgtState = state.units[tgtProf.id];
    if (!tgtState || isUnitNonBlocking(tgtState, ruleset.statusFlags)) continue;

    const los = computeLoS25D({
      observerProfile: obsProf,
      observerState: obsState,
      targetProfile: tgtProf,
      targetState: tgtState,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: infTags,
      unitOccluders: allOccluders,
    });
    if (los.status === "BLOCKED") continue;
    if (los.gap3D > maxRange + 1e-4) continue;

    out.push({
      fromUnitId: obsProf.id,
      fromCode: obsProf.code,
      fromSide: obsProf.side,
      toUnitId: tgtProf.id,
      toCode: tgtProf.code,
      fromPoint: los.p1,
      toPoint: los.p2,
      gap3D: roundCoord(los.gap3D),
      losStatus: los.status,
      rangeLabel: threatProfile.rangeLabel,
      threatKind: threatProfile.threatKind,
    });
  }

  return out;
}

/**
 * Computes live incoming 2.5D enemy overwatch lines in `Threat: All` mode targeting a
 * friendly unit or its active staged/dragged ghost pose (`moveStop` / `scoutStop`).
 * Only emits lines from active non-OoA enemies with real 2.5D LoS + weapon range.
 */
export function computeIncomingOverwatchLines(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  targetUnitId: string;
  targetPoseOverride?: { x: number; y: number; z: number; rot: number } | null;
  getThreatProfile: (unitId: string) => UnitThreatProfileSpec | null;
}): ThreatSightline[] {
  const { state, ruleset, targetUnitId, targetPoseOverride, getThreatProfile } =
    input;
  const tgtProf = findUnitProfile(state, targetUnitId);
  const rawTgt = state.units[targetUnitId];
  if (!tgtProf || !rawTgt || isUnitNonBlocking(rawTgt, ruleset.statusFlags)) {
    return [];
  }

  const tgtState: UnitState = targetPoseOverride
    ? {
        ...rawTgt,
        x: roundCoord(targetPoseOverride.x),
        y: roundCoord(targetPoseOverride.y),
        z: roundCoord(targetPoseOverride.z),
        rot: roundCoord(targetPoseOverride.rot),
      }
    : rawTgt;

  const enemySide: Side = tgtProf.side === "south" ? "north" : "south";
  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const allOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    [tgtProf.id]
  );
  const out: ThreatSightline[] = [];

  for (const enemyProf of state.rosters[enemySide].profiles) {
    const enemyState = state.units[enemyProf.id];
    if (!enemyState || isUnitNonBlocking(enemyState, ruleset.statusFlags)) {
      continue;
    }
    const spec = getThreatProfile(enemyProf.id);
    if (!spec || !(spec.maxThreatRangeInches > 0)) continue;

    const los = computeLoS25D({
      observerProfile: enemyProf,
      observerState: enemyState,
      targetProfile: tgtProf,
      targetState: tgtState,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: infTags,
      unitOccluders: allOccluders,
    });
    if (los.status === "BLOCKED") continue;
    if (los.gap3D > spec.maxThreatRangeInches + 1e-4) continue;

    out.push({
      fromUnitId: enemyProf.id,
      fromCode: enemyProf.code,
      fromSide: enemyProf.side,
      toUnitId: tgtProf.id,
      toCode: tgtProf.code,
      fromPoint: los.p1,
      toPoint: los.p2,
      gap3D: roundCoord(los.gap3D),
      losStatus: los.status,
      rangeLabel: spec.rangeLabel,
      threatKind: spec.threatKind,
    });
  }

  return out;
}

export interface ThreatUnitContour {
  key: string;
  unitId: string;
  unitCode: string;
  unitSide: Side;
  pose: { x: number; y: number; z: number; rot: number };
  maxThreatRangeInches: number;
  threatKind: "ranged" | "melee";
  rangeLabel: string;
  boardWidth: number;
  boardHeight: number;
  /** Closed world-space contour polygon loops (outer boundaries + interior shadow cutouts). */
  loops: Point2D[][];
  /** Representative world-space perimeter point for compact `[CODE]` badge placement. */
  labelAnchor: Point2D | null;
}

function fnv1aFeed(hash: number, text: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Computes a deterministic signature over board dimensions and blocking/elevated/smoke
 * terrain geometry so pose-keyed threat caches invalidate ONLY when terrain geometry
 * actually changes (and NEVER on unrelated `stateRevision` mutations).
 */
export function computeBlockingTerrainSignature(
  state: MatchState,
  ruleset: RulesetConstants
): string {
  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const impassableTag = ruleset.movement?.impassableTag ?? "impassable";
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const header = `${roundCoord(state.board.width)}x${roundCoord(
    state.board.height
  )}|${impassableTag}|${infTags.join(",")}|${state.terrain.length}`;
  h1 = fnv1aFeed(h1, header);
  h2 = fnv1aFeed(h2, header);

  for (let i = 0; i < state.terrain.length; i++) {
    const piece = state.terrain[i];
    if (piece.points.length < 3) continue;
    const part = `|${piece.id}:${roundCoord(piece.floorZ)}:${roundCoord(
      piece.blockingZ
    )}:${piece.undersideZ === undefined ? "n" : roundCoord(piece.undersideZ)}:${
      piece.tags.join(",")
    }:`;
    h1 = fnv1aFeed(h1, part);
    h2 = fnv1aFeed(h2, part);
    for (let j = 0; j < piece.points.length; j++) {
      const pt = piece.points[j];
      const coord = `${Math.round(pt.x * 100)},${Math.round(pt.y * 100)};`;
      h1 = fnv1aFeed(h1, coord);
      h2 = fnv1aFeed(h2, coord);
    }
  }
  return `${roundCoord(state.board.width)}x${roundCoord(state.board.height)}_${
    state.terrain.length
  }_${h1.toString(16)}_${h2.toString(16)}`;
}

function formatBaseKey(base: UnitProfile["base"]): string {
  return base.kind === "round"
    ? `r${base.mm}`
    : `o${base.widthMm}x${base.lengthMm}`;
}

/**
 * Computes a deterministic hash over deployed non-OoA unit body-core poses (`x, y, z, coreRadius, bodyHeight`),
 * excluding `excludeUnitIds` (observer + any actively moving/ghosting unit during `stagedMove` drags),
 * and optionally scoped to occluders within `rangeScope` of an observer.
 */
export function computeBlockingUnitOccludersSignature(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  excludeUnitIds?: ReadonlySet<string> | readonly string[];
  rangeScope?: { x: number; y: number; maxRadiusInches: number } | null;
}): string {
  const occluders = collectMatchStateUnitLoSOccluders(
    input.state,
    input.ruleset.statusFlags,
    input.excludeUnitIds
  );
  if (occluders.length === 0) return "u0";
  const scope = input.rangeScope;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let count = 0;
  for (let i = 0; i < occluders.length; i++) {
    const u = occluders[i];
    if (scope) {
      const dx = u.x - scope.x;
      const dy = u.y - scope.y;
      const lim = scope.maxRadiusInches + u.coreRadius + 1.0;
      if (dx * dx + dy * dy > lim * lim) continue;
    }
    count += 1;
    const part = `|${u.id}:${Math.round(u.x * 100)},${Math.round(
      u.y * 100
    )},${Math.round(u.z * 100)}:${Math.round(u.coreRadius * 1000)}:${Math.round(
      u.bodyHeight * 100
    )}`;
    h1 = fnv1aFeed(h1, part);
    h2 = fnv1aFeed(h2, part);
  }
  return `u${count}_${h1.toString(16)}_${h2.toString(16)}`;
}

export function computeUnitThreatPoseKey(input: {
  terrainSig: string;
  unitOccludersSig?: string;
  profile: UnitProfile;
  pose: { x: number; y: number; z: number; rot: number };
  threatProfile: UnitThreatProfileSpec;
  cellSizeTag: string;
}): string {
  const {
    terrainSig,
    unitOccludersSig = "u0",
    profile,
    pose,
    threatProfile,
    cellSizeTag,
  } = input;
  const px = roundCoord(pose.x).toFixed(2);
  const py = roundCoord(pose.y).toFixed(2);
  const pz = roundCoord(pose.z).toFixed(2);
  const elevated = pose.z > 0.1 ? 1 : 0;
  const rotKey =
    profile.base.kind === "round" ? "0" : Math.round(pose.rot).toString();
  const maxR = roundCoord(threatProfile.maxThreatRangeInches).toFixed(2);
  return `${terrainSig}|${unitOccludersSig}|${profile.id}|${px}|${py}|${pz}|e${elevated}|r${rotKey}|${maxR}|${threatProfile.threatKind}|${formatBaseKey(
    profile.base
  )}|h${roundCoord(profile.silhouetteHeight).toFixed(2)}|${cellSizeTag}`;
}

function polygonSignedArea(loop: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function simplifyClosedLoop(loop: readonly Point2D[]): Point2D[] {
  if (loop.length < 3) return [];
  // Deduplicate consecutive near-identical points
  const dedup: Point2D[] = [];
  for (let i = 0; i < loop.length; i++) {
    const pt = loop[i];
    const prev = dedup.length > 0 ? dedup[dedup.length - 1] : null;
    if (
      !prev ||
      Math.abs(pt.x - prev.x) > 1e-4 ||
      Math.abs(pt.y - prev.y) > 1e-4
    ) {
      dedup.push(pt);
    }
  }
  if (
    dedup.length >= 2 &&
    Math.abs(dedup[0].x - dedup[dedup.length - 1].x) <= 1e-4 &&
    Math.abs(dedup[0].y - dedup[dedup.length - 1].y) <= 1e-4
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return [];

  // Drop strictly collinear intermediate vertices along straight wall/board edges
  const out: Point2D[] = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const prev = dedup[(i - 1 + n) % n];
    const cur = dedup[i];
    const next = dedup[(i + 1) % n];
    const ux = cur.x - prev.x;
    const uy = cur.y - prev.y;
    const vx = next.x - cur.x;
    const vy = next.y - cur.y;
    const cross = Math.abs(ux * vy - uy * vx);
    const lenProd = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (lenProd > 1e-6 && cross / lenProd < 1e-3) {
      continue;
    }
    out.push(cur);
  }
  return out.length >= 3 ? out : dedup;
}

/**
 * Extracts closed world-space vector contour loops (`iso = 0`) from a padded 2D scalar
 * field using 16-case Marching Squares with saddle disambiguation and collinear simplification.
 */
export function extractMarchingSquaresLoops(input: {
  xs: readonly number[];
  ys: readonly number[];
  field: Float32Array;
  cols: number;
  rows: number;
  boardWidth: number;
  boardHeight: number;
}): Point2D[][] {
  const { xs, ys, field, cols, rows, boardWidth, boardHeight } = input;
  const segments: Array<[Point2D, Point2D]> = [];

  const interp = (a: number, b: number, va: number, vb: number): number => {
    const denom = va - vb;
    if (Math.abs(denom) < 1e-9) return (a + b) * 0.5;
    const t = Math.max(0.001, Math.min(0.999, va / denom));
    return a + t * (b - a);
  };

  for (let row = 0; row < rows - 1; row++) {
    const y0 = ys[row];
    const y1 = ys[row + 1];
    const r0 = row * cols;
    const r1 = (row + 1) * cols;

    for (let col = 0; col < cols - 1; col++) {
      const vBL = field[r0 + col];
      const vBR = field[r0 + col + 1];
      const vTR = field[r1 + col + 1];
      const vTL = field[r1 + col];

      const mask =
        (vBL > 0 ? 1 : 0) |
        (vBR > 0 ? 2 : 0) |
        (vTR > 0 ? 4 : 0) |
        (vTL > 0 ? 8 : 0);
      if (mask === 0 || mask === 15) continue;

      const x0 = xs[col];
      const x1 = xs[col + 1];

      const e0 = (): Point2D => ({ x: interp(x0, x1, vBL, vBR), y: y0 });
      const e1 = (): Point2D => ({ x: x1, y: interp(y0, y1, vBR, vTR) });
      const e2 = (): Point2D => ({ x: interp(x0, x1, vTL, vTR), y: y1 });
      const e3 = (): Point2D => ({ x: x0, y: interp(y0, y1, vBL, vTL) });

      switch (mask) {
        case 1:
          segments.push([e0(), e3()]);
          break;
        case 2:
          segments.push([e1(), e0()]);
          break;
        case 3:
          segments.push([e1(), e3()]);
          break;
        case 4:
          segments.push([e2(), e1()]);
          break;
        case 5: {
          const vC = (vBL + vBR + vTR + vTL) * 0.25;
          if (vC > 0) {
            segments.push([e2(), e3()]);
            segments.push([e0(), e1()]);
          } else {
            segments.push([e0(), e3()]);
            segments.push([e2(), e1()]);
          }
          break;
        }
        case 6:
          segments.push([e2(), e0()]);
          break;
        case 7:
          segments.push([e2(), e3()]);
          break;
        case 8:
          segments.push([e3(), e2()]);
          break;
        case 9:
          segments.push([e0(), e2()]);
          break;
        case 10: {
          const vC = (vBL + vBR + vTR + vTL) * 0.25;
          if (vC > 0) {
            segments.push([e3(), e0()]);
            segments.push([e1(), e2()]);
          } else {
            segments.push([e1(), e0()]);
            segments.push([e3(), e2()]);
          }
          break;
        }
        case 11:
          segments.push([e1(), e2()]);
          break;
        case 12:
          segments.push([e3(), e1()]);
          break;
        case 13:
          segments.push([e0(), e1()]);
          break;
        case 14:
          segments.push([e3(), e0()]);
          break;
      }
    }
  }

  if (segments.length === 0) return [];

  const keyOf = (pt: Point2D): string =>
    `${Math.round(pt.x * 1000)},${Math.round(pt.y * 1000)}`;

  const outgoing = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const k = keyOf(segments[i][0]);
    const list = outgoing.get(k);
    if (list) list.push(i);
    else outgoing.set(k, [i]);
  }

  const used = new Uint8Array(segments.length);
  const loops: Point2D[][] = [];

  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;
    const rawLoop: Point2D[] = [segments[startIdx][0], segments[startIdx][1]];
    const startKey = keyOf(segments[startIdx][0]);
    let curKey = keyOf(segments[startIdx][1]);

    let guard = 0;
    while (curKey !== startKey && guard <= segments.length) {
      guard += 1;
      const candidates = outgoing.get(curKey);
      if (!candidates) break;
      let nextIdx = -1;
      for (let i = 0; i < candidates.length; i++) {
        if (!used[candidates[i]]) {
          nextIdx = candidates[i];
          break;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      const nextPt = segments[nextIdx][1];
      rawLoop.push(nextPt);
      curKey = keyOf(nextPt);
    }

    const clamped = rawLoop.map((pt) => ({
      x: Math.max(0, Math.min(boardWidth, pt.x)),
      y: Math.max(0, Math.min(boardHeight, pt.y)),
    }));
    const simplified = simplifyClosedLoop(clamped);
    if (simplified.length >= 3 && Math.abs(polygonSignedArea(simplified)) >= 0.12) {
      loops.push(simplified);
    }
  }

  return loops;
}

function selectContourLabelAnchor(
  loops: readonly Point2D[][],
  obsX: number,
  obsY: number,
  boardW: number,
  boardH: number
): Point2D | null {
  if (loops.length === 0) return null;
  let bestLoop = loops[0];
  let bestAbsArea = Math.abs(polygonSignedArea(bestLoop));
  for (let i = 1; i < loops.length; i++) {
    const a = Math.abs(polygonSignedArea(loops[i]));
    if (a > bestAbsArea) {
      bestAbsArea = a;
      bestLoop = loops[i];
    }
  }

  // Pick a perimeter point on the main loop facing toward the board center, inset safely from board rim
  const targetX = boardW * 0.5;
  const targetY = boardH * 0.5;
  const dirX = targetX - obsX;
  const dirY = targetY - obsY;
  const dirLen = Math.hypot(dirX, dirY);
  const ux = dirLen > 1e-4 ? dirX / dirLen : 0;
  const uy = dirLen > 1e-4 ? dirY / dirLen : -1;

  let bestPt: Point2D | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const pt of bestLoop) {
    const edgeMargin = Math.min(pt.x, boardW - pt.x, pt.y, boardH - pt.y);
    const dx = pt.x - obsX;
    const dy = pt.y - obsY;
    const distFromObs = Math.hypot(dx, dy);
    if (distFromObs < 1.2) continue;
    const forwardProj = dx * ux + dy * uy;
    const score =
      forwardProj * 1.4 -
      Math.hypot(pt.x - targetX, pt.y - targetY) * 0.45 +
      Math.min(2.0, edgeMargin) * 2.5;
    if (score > bestScore) {
      bestScore = score;
      bestPt = pt;
    }
  }
  return bestPt ?? bestLoop[0] ?? null;
}

/**
 * Builds crisp world-space 2.5D LoS vector contour loops for a single unit using
 * sub-inch marching-squares interpolation clipped cleanly to board bounds and max weapon range.
 */
export function buildUnitThreatContour(input: {
  key: string;
  state: MatchState;
  ruleset: RulesetConstants;
  unitId: string;
  poseOverride?: { x: number; y: number; z: number; rot: number } | null;
  excludeUnitId?: string | null;
  threatProfile: UnitThreatProfileSpec;
  cellSizeOverride?: number;
}): ThreatUnitContour | null {
  const {
    key,
    state,
    ruleset,
    unitId,
    poseOverride,
    excludeUnitId,
    threatProfile,
    cellSizeOverride,
  } = input;
  const profile = findUnitProfile(state, unitId);
  const rawState = state.units[unitId];
  if (!profile || !rawState || isUnitNonBlocking(rawState, ruleset.statusFlags)) {
    return null;
  }

  const maxRange = threatProfile.maxThreatRangeInches;
  if (!(maxRange > 0)) return null;

  const obsState: UnitState = poseOverride
    ? {
        ...rawState,
        x: roundCoord(poseOverride.x),
        y: roundCoord(poseOverride.y),
        z: roundCoord(poseOverride.z),
        rot: roundCoord(poseOverride.rot),
      }
    : rawState;

  const boardW = state.board.width;
  const boardH = state.board.height;
  const step =
    cellSizeOverride ??
    (maxRange <= 12 ? 0.5 : maxRange <= 28 ? 0.75 : 1.0);

  const infTags = ruleset.los?.infiniteHeightTags ?? ["smoke"];
  const impassableTag = ruleset.movement?.impassableTag ?? "impassable";
  const indexedTerrain = buildTerrainAabbIndex(
    state.terrain,
    impassableTag,
    infTags
  );

  const obsRadii = getBaseRadiiInches(profile.base);
  const obsMaxR = Math.max(obsRadii.rx, obsRadii.ry);
  const rayPad = obsMaxR + SAMPLE_INFANTRY_RADIUS_IN + 0.15;
  const maxCenterDist = maxRange + obsMaxR + SAMPLE_INFANTRY_RADIUS_IN + step;
  const maxCenterDistSq = maxCenterDist * maxCenterDist;

  const minX = Math.max(0, Math.floor((obsState.x - maxCenterDist) / step) * step);
  const maxX = Math.min(boardW, Math.ceil((obsState.x + maxCenterDist) / step) * step);
  const minY = Math.max(0, Math.floor((obsState.y - maxCenterDist) / step) * step);
  const maxY = Math.min(boardH, Math.ceil((obsState.y + maxCenterDist) / step) * step);

  const innerXs: number[] = [];
  for (let x = minX; x < maxX - 1e-4; x += step) {
    innerXs.push(Number(x.toFixed(4)));
  }
  innerXs.push(Number(maxX.toFixed(4)));

  const innerYs: number[] = [];
  for (let y = minY; y < maxY - 1e-4; y += step) {
    innerYs.push(Number(y.toFixed(4)));
  }
  innerYs.push(Number(maxY.toFixed(4)));

  // Pad by 1 outside ring (-1.0) so all visible contours close cleanly on the exact board edges
  const xs = [
    innerXs[0] - 0.002,
    ...innerXs,
    innerXs[innerXs.length - 1] + 0.002,
  ];
  const ys = [
    innerYs[0] - 0.002,
    ...innerYs,
    innerYs[innerYs.length - 1] + 0.002,
  ];
  const cols = xs.length;
  const rows = ys.length;
  const field = new Float32Array(cols * rows);
  field.fill(-1.0);

  const scratchTerrain: TerrainPiece[] = [];
  const scratchUnits: LoSUnitOccluder25D[] = [];
  const unitOccluders = collectMatchStateUnitLoSOccluders(
    state,
    ruleset.statusFlags,
    excludeUnitId ? [unitId, excludeUnitId] : [unitId]
  );
  const sampleTarget: UnitState = { ...VIRTUAL_SAMPLE_BASE_STATE };

  for (let iy = 0; iy < innerYs.length; iy++) {
    const rawY = innerYs[iy];
    const py = Math.max(0.02, Math.min(boardH - 0.02, rawY));
    const dy = py - obsState.y;
    const dySq = dy * dy;
    const rowOff = (iy + 1) * cols;

    for (let ix = 0; ix < innerXs.length; ix++) {
      const rawX = innerXs[ix];
      const px = Math.max(0.02, Math.min(boardW - 0.02, rawX));
      const dx = px - obsState.x;
      const dist2DSq = dx * dx + dySq;
      if (dist2DSq > maxCenterDistSq) continue;

      const surf = sampleWalkableSurfaceAtPoint(px, py, indexedTerrain);
      if (!surf.walkable) {
        field[rowOff + ix + 1] = -0.5;
        continue;
      }

      const centerDist2D = Math.sqrt(dist2DSq);
      const approxGap2D = Math.max(
        0,
        centerDist2D - obsMaxR - SAMPLE_INFANTRY_RADIUS_IN
      );
      const dz = surf.floorZ - obsState.z;
      const approxGap3D = Math.hypot(approxGap2D, dz);
      if (approxGap3D > maxRange + step * 1.35) continue;

      const candTerrain = collectRayCandidateTerrain(
        obsState.x,
        obsState.y,
        px,
        py,
        rayPad,
        indexedTerrain,
        scratchTerrain
      );
      const candUnits = collectRayCandidateUnitOccluders(
        obsState.x,
        obsState.y,
        px,
        py,
        rayPad,
        unitOccluders,
        unitId,
        excludeUnitId,
        scratchUnits
      );

      if (
        candTerrain.length === 0 &&
        candUnits.length === 0 &&
        Math.abs(surf.floorZ) < 1e-4 &&
        Math.abs(obsState.z) < 1e-4
      ) {
        const margin = maxRange - approxGap2D;
        field[rowOff + ix + 1] =
          margin >= 0
            ? Math.max(0.05, Math.min(1.0, margin / step))
            : Math.max(-1.0, Math.min(-0.05, margin / step));
        continue;
      }

      sampleTarget.x = px;
      sampleTarget.y = py;
      sampleTarget.z = surf.floorZ;

      const los = computeLoS25D({
        observerProfile: profile,
        observerState: obsState,
        targetProfile: VIRTUAL_SAMPLE_PROFILE,
        targetState: sampleTarget,
        terrain: candTerrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: infTags,
        unitOccluders: candUnits,
      });

      if (los.status === "BLOCKED") {
        field[rowOff + ix + 1] = -0.5;
        continue;
      }

      const margin = maxRange - los.gap3D;
      field[rowOff + ix + 1] =
        margin >= 0
          ? Math.max(0.05, Math.min(1.0, margin / step))
          : Math.max(-1.0, Math.min(-0.05, margin / step));
    }
  }

  const loops = extractMarchingSquaresLoops({
    xs,
    ys,
    field,
    cols,
    rows,
    boardWidth: boardW,
    boardHeight: boardH,
  });

  return {
    key,
    unitId: profile.id,
    unitCode: profile.code,
    unitSide: profile.side,
    pose: {
      x: obsState.x,
      y: obsState.y,
      z: obsState.z,
      rot: obsState.rot,
    },
    maxThreatRangeInches: maxRange,
    threatKind: threatProfile.threatKind,
    rangeLabel: threatProfile.rangeLabel,
    boardWidth: boardW,
    boardHeight: boardH,
    loops,
    labelAnchor: selectContourLabelAnchor(
      loops,
      obsState.x,
      obsState.y,
      boardW,
      boardH
    ),
  };
}

/**
 * Queries a sampled grid's visibility value at world coordinates `(wx, wy)`.
 * Useful for both inspection and deterministic headless tests.
 */
export function sampleThreatGridAtWorld(
  grid: ThreatVisibilityGrid,
  wx: number,
  wy: number
): ThreatCellVisibility {
  const col = Math.max(
    0,
    Math.min(grid.cols - 1, Math.floor(wx / grid.cellSizeInches))
  );
  const row = Math.max(
    0,
    Math.min(grid.rows - 1, Math.floor(wy / grid.cellSizeInches))
  );
  return (grid.cells[row * grid.cols + col] ?? 0) as ThreatCellVisibility;
}

const MAX_UNIT_CONTOUR_CACHE_ENTRIES = 96;

/**
 * Pose-keyed memoized cache for `Threat: Selected` and `Threat: All` 2.5D LoS visibility grids
 * and crisp world-space vector contour borders.
 * Keyed strictly on rounded unit pose + threat spec `(x, y, z, maxRange, elevated)` and blocking
 * terrain geometry signature (NEVER `stateRevision`), so `stagedMove` ghost drags, `Taedium`
 * toggles, Sin chip clicks, and pan/zoom redraws incur ZERO raycast recomputations.
 */
export class ThreatLoSCache {
  private selectedKey = "";
  private selectedGrid: ThreatVisibilityGrid | null = null;
  private allKey = "";
  private allGrid: ThreatVisibilityGrid | null = null;
  private unitContours = new Map<string, ThreatUnitContour>();

  public selectedBuilds = 0;
  public selectedCacheHits = 0;
  public allBuilds = 0;
  public allCacheHits = 0;
  public unitContourBuilds = 0;
  public unitContourCacheHits = 0;

  getUnitThreatContour(input: {
    state: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
    poseOverride?: { x: number; y: number; z: number; rot: number } | null;
    excludeUnitId?: string | null;
    threatProfile: UnitThreatProfileSpec;
    cellSizeOverride?: number;
    terrainSig?: string;
  }): { contour: ThreatUnitContour | null; fromCache: boolean } {
    const profile = findUnitProfile(input.state, input.unitId);
    const rawU = input.state.units[input.unitId];
    if (!profile || !rawU || isUnitNonBlocking(rawU, input.ruleset.statusFlags)) {
      return { contour: null, fromCache: false };
    }
    const pose = {
      x: roundCoord(input.poseOverride?.x ?? rawU.x),
      y: roundCoord(input.poseOverride?.y ?? rawU.y),
      z: roundCoord(input.poseOverride?.z ?? rawU.z),
      rot: roundCoord(input.poseOverride?.rot ?? rawU.rot),
    };
    const terrainSig =
      input.terrainSig ??
      computeBlockingTerrainSignature(input.state, input.ruleset);
    const obsRadii = getBaseRadiiInches(profile.base);
    const obsMaxR = Math.max(obsRadii.rx, obsRadii.ry);
    const unitOccludersSig = computeBlockingUnitOccludersSignature({
      state: input.state,
      ruleset: input.ruleset,
      excludeUnitIds: input.excludeUnitId
        ? [input.unitId, input.excludeUnitId]
        : [input.unitId],
      rangeScope: {
        x: pose.x,
        y: pose.y,
        maxRadiusInches:
          input.threatProfile.maxThreatRangeInches +
          obsMaxR +
          SAMPLE_INFANTRY_RADIUS_IN,
      },
    });
    const key = computeUnitThreatPoseKey({
      terrainSig,
      unitOccludersSig,
      profile,
      pose,
      threatProfile: input.threatProfile,
      cellSizeTag: String(input.cellSizeOverride ?? "auto"),
    });

    const cached = this.unitContours.get(key);
    if (cached) {
      this.unitContourCacheHits += 1;
      return { contour: cached, fromCache: true };
    }

    const built = buildUnitThreatContour({
      key,
      state: input.state,
      ruleset: input.ruleset,
      unitId: input.unitId,
      poseOverride: input.poseOverride,
      excludeUnitId: input.excludeUnitId,
      threatProfile: input.threatProfile,
      cellSizeOverride: input.cellSizeOverride,
    });
    if (!built) return { contour: null, fromCache: false };

    if (this.unitContours.size >= MAX_UNIT_CONTOUR_CACHE_ENTRIES) {
      const oldestKey = this.unitContours.keys().next().value;
      if (oldestKey !== undefined) {
        this.unitContours.delete(oldestKey);
      }
    }
    this.unitContours.set(key, built);
    this.unitContourBuilds += 1;
    return { contour: built, fromCache: false };
  }

  getAllEnemyThreatContours(input: {
    state: MatchState;
    ruleset: RulesetConstants;
    viewerSide: Side;
    getThreatProfile: (unitId: string) => UnitThreatProfileSpec | null;
    excludeUnitId?: string | null;
    cellSizeOverride?: number;
  }): {
    contours: ThreatUnitContour[];
    builds: number;
    cacheHits: number;
    fromCache: boolean;
  } {
    const {
      state,
      ruleset,
      viewerSide,
      getThreatProfile,
      excludeUnitId,
      cellSizeOverride,
    } = input;
    const enemySide: Side = viewerSide === "south" ? "north" : "south";
    const terrainSig = computeBlockingTerrainSignature(state, ruleset);
    const contours: ThreatUnitContour[] = [];
    let builds = 0;
    let cacheHits = 0;

    for (const prof of state.rosters[enemySide].profiles) {
      const u = state.units[prof.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      const spec = getThreatProfile(prof.id);
      if (!spec || !(spec.maxThreatRangeInches > 0)) continue;
      const res = this.getUnitThreatContour({
        state,
        ruleset,
        unitId: prof.id,
        excludeUnitId,
        threatProfile: spec,
        cellSizeOverride,
        terrainSig,
      });
      if (res.contour) {
        contours.push(res.contour);
      }
      if (res.fromCache) cacheHits += 1;
      else builds += 1;
    }

    const fromCache = builds === 0;
    if (fromCache) this.allCacheHits += 1;
    else this.allBuilds += 1;
    return { contours, builds, cacheHits, fromCache };
  }

  getSelectedGrid(input: {
    stateRevision?: number;
    state: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
    poseOverride?: { x: number; y: number; z: number; rot: number } | null;
    excludeUnitId?: string | null;
    threatProfile: UnitThreatProfileSpec;
    viewerSide: Side;
    cellSizeOverride?: number;
  }): { grid: ThreatVisibilityGrid | null; fromCache: boolean } {
    const profile = findUnitProfile(input.state, input.unitId);
    const rawU = input.state.units[input.unitId];
    if (!profile || !rawU) return { grid: null, fromCache: false };
    const terrainSig = computeBlockingTerrainSignature(
      input.state,
      input.ruleset
    );
    const pose = {
      x: roundCoord(input.poseOverride?.x ?? rawU.x),
      y: roundCoord(input.poseOverride?.y ?? rawU.y),
      z: roundCoord(input.poseOverride?.z ?? rawU.z),
      rot: roundCoord(input.poseOverride?.rot ?? rawU.rot),
    };
    const obsRadii = getBaseRadiiInches(profile.base);
    const obsMaxR = Math.max(obsRadii.rx, obsRadii.ry);
    const unitOccludersSig = computeBlockingUnitOccludersSignature({
      state: input.state,
      ruleset: input.ruleset,
      excludeUnitIds: input.excludeUnitId
        ? [input.unitId, input.excludeUnitId]
        : [input.unitId],
      rangeScope: {
        x: pose.x,
        y: pose.y,
        maxRadiusInches:
          input.threatProfile.maxThreatRangeInches +
          obsMaxR +
          SAMPLE_INFANTRY_RADIUS_IN,
      },
    });
    const poseKey = computeUnitThreatPoseKey({
      terrainSig,
      unitOccludersSig,
      profile,
      pose,
      threatProfile: input.threatProfile,
      cellSizeTag: String(input.cellSizeOverride ?? "auto"),
    });
    const key = `sel|${poseKey}|${input.viewerSide}`;

    if (this.selectedGrid && this.selectedKey === key) {
      this.selectedCacheHits += 1;
      return { grid: this.selectedGrid, fromCache: true };
    }

    const built = buildSelectedThreatVisibilityGrid({
      ...input,
      key,
    });
    this.selectedKey = key;
    this.selectedGrid = built;
    this.selectedBuilds += 1;
    return { grid: built, fromCache: false };
  }

  getAllEnemyKillzoneGrid(input: {
    stateRevision?: number;
    state: MatchState;
    ruleset: RulesetConstants;
    viewerSide: Side;
    getThreatProfile: (unitId: string) => UnitThreatProfileSpec | null;
    excludeUnitId?: string | null;
    cellSizeOverride?: number;
  }): { grid: ThreatVisibilityGrid; fromCache: boolean } {
    const enemySide: Side = input.viewerSide === "south" ? "north" : "south";
    const terrainSig = computeBlockingTerrainSignature(
      input.state,
      input.ruleset
    );
    const unitOccludersSig = computeBlockingUnitOccludersSignature({
      state: input.state,
      ruleset: input.ruleset,
      excludeUnitIds: input.excludeUnitId ? [input.excludeUnitId] : undefined,
    });
    const enemyPoseParts: string[] = [];
    for (const prof of input.state.rosters[enemySide].profiles) {
      const u = input.state.units[prof.id];
      if (!u || isUnitNonBlocking(u, input.ruleset.statusFlags)) continue;
      const spec = input.getThreatProfile(prof.id);
      if (!spec || !(spec.maxThreatRangeInches > 0)) continue;
      enemyPoseParts.push(
        `${prof.id}@${roundCoord(u.x).toFixed(2)},${roundCoord(u.y).toFixed(
          2
        )},${roundCoord(u.z).toFixed(2)}:${roundCoord(
          spec.maxThreatRangeInches
        ).toFixed(2)}:${u.z > 0.1 ? 1 : 0}`
      );
    }
    const key = `all|${terrainSig}|${unitOccludersSig}|${input.viewerSide}|${
      input.cellSizeOverride ?? "auto"
    }|${enemyPoseParts.join(";")}`;
    if (this.allGrid && this.allKey === key) {
      this.allCacheHits += 1;
      return { grid: this.allGrid, fromCache: true };
    }

    const built = buildAllEnemyKillzoneGrid({
      ...input,
      key,
    });
    this.allKey = key;
    this.allGrid = built;
    this.allBuilds += 1;
    return { grid: built, fromCache: false };
  }

  clear(): void {
    this.selectedKey = "";
    this.selectedGrid = null;
    this.allKey = "";
    this.allGrid = null;
    this.unitContours.clear();
  }
}
