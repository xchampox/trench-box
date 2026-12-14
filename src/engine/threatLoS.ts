import {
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

      // Fast path: open ground with zero intervening terrain in ray AABB
      if (candTerrain.length === 0 && Math.abs(surf.floorZ) < 1e-4 && Math.abs(obsState.z) < 1e-4) {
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
  cellSizeOverride?: number;
}): ThreatVisibilityGrid {
  const {
    key,
    state,
    ruleset,
    viewerSide,
    getThreatProfile,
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

        if (
          candTerrain.length === 0 &&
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

/**
 * Memoized cache for `Threat: Selected` and `Threat: All` 2.5D LoS grids,
 * keyed strictly on `(stateRevision, unit.id, round(x,2), round(y,2), round(z,2), maxThreatRange)`
 * and `(stateRevision, viewerSide)` so pan/zoom redraws do zero raycasting.
 */
export class ThreatLoSCache {
  private selectedKey = "";
  private selectedGrid: ThreatVisibilityGrid | null = null;
  private allKey = "";
  private allGrid: ThreatVisibilityGrid | null = null;

  public selectedBuilds = 0;
  public selectedCacheHits = 0;
  public allBuilds = 0;
  public allCacheHits = 0;

  getSelectedGrid(input: {
    stateRevision: number;
    state: MatchState;
    ruleset: RulesetConstants;
    unitId: string;
    poseOverride?: { x: number; y: number; z: number; rot: number } | null;
    threatProfile: UnitThreatProfileSpec;
    viewerSide: Side;
    cellSizeOverride?: number;
  }): { grid: ThreatVisibilityGrid | null; fromCache: boolean } {
    const rawU = input.state.units[input.unitId];
    if (!rawU) return { grid: null, fromCache: false };
    const px = roundCoord(input.poseOverride?.x ?? rawU.x);
    const py = roundCoord(input.poseOverride?.y ?? rawU.y);
    const pz = roundCoord(input.poseOverride?.z ?? rawU.z);
    const maxR = roundCoord(input.threatProfile.maxThreatRangeInches);
    const key = `sel|${input.stateRevision}|${input.unitId}|${px.toFixed(
      2
    )}|${py.toFixed(2)}|${pz.toFixed(2)}|${maxR.toFixed(2)}|${
      input.viewerSide
    }|${input.cellSizeOverride ?? "auto"}`;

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
    stateRevision: number;
    state: MatchState;
    ruleset: RulesetConstants;
    viewerSide: Side;
    getThreatProfile: (unitId: string) => UnitThreatProfileSpec | null;
    cellSizeOverride?: number;
  }): { grid: ThreatVisibilityGrid; fromCache: boolean } {
    const key = `all|${input.stateRevision}|${input.viewerSide}|${
      input.cellSizeOverride ?? "auto"
    }`;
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
  }
}
