import {
  areBaseAndPolygonOverlapping2D,
  baseSupportRadiusInWorldDir,
  computeUnitToPointLoS25D,
  distance2D,
  distanceToPolygonEdges,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  getTerrainFloorAtPoint,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  pointInPolygon,
  roundCoord,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  createMulberry32,
  isUnitQueuedAsReinforcement,
  nextDeterministicMatchRng,
  oppositeSide,
  rollD6WithRng,
  type ScenarioEndOfGameBonusResult,
  type ScenarioTurnEndScoringResult,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  MatchState,
  Point2D,
  RollLogEntry,
  RulesetCatalog,
  RulesetConstants,
  ScenarioBoardMarker,
  ScenarioCanvasExclusionDisc,
  ScenarioCanvasLegalZoneSpec,
  Side,
  UnitProfile,
} from "../../../engine/types";
import { collectUnitTraitTokens, getEngagedOpposingUnits } from "../activationRules";
import type { UnitCombatActionOption } from "../combat/actionExtractor";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import { v1_0Ruleset } from "../index";
import { resolveBaseArchetypeModelId } from "../loadoutRules";
import {
  appendEnvyPettyNobleIfEligible,
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  checkEnvyPettyNoble,
  claimGloriousDeedOnce,
  findProfileInState,
  getScenarioCustomData,
  readScenarioCustomData,
  recordSpecialInfiltratorUnit,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
} from "./infiltratorDeployment";
import type {
  RegisteredScenarioDescriptor,
  SupplyCacheRecord,
  SupplyRaidRuntimeData,
} from "./types";

/* ============================================================================
 * Scenario VII: Supply Raid (v1.1 Digital Rulebook pp. 89–90)
 * ========================================================================== */

export const SUPPLY_RAID_TOTAL_CACHES = 6;
export const SUPPLY_RAID_CACHE_RADIUS_INCHES = 0.5; // 25mm marker
export const SUPPLY_RAID_CACHE_HEIGHT_INCHES = 0.5;
export const SUPPLY_RAID_MIN_EDGE_DIST_INCHES = 6.0;
export const SUPPLY_RAID_MIN_CACHE_GAP_INCHES = 6.0;
export const SUPPLY_RAID_MIN_ATTACKER_DZ_DIST_INCHES = 12.0;
export const SUPPLY_RAID_IMPASSABLE_GAP_TIERS = [1.0, 0.25, 0.05] as const;
export const SUPPLY_RAID_DEFENDER_INITIAL_CAP = 6;

const NON_UNIT_DEPLOYABLE_NAMES = [
  "field shrine",
  "altar of torment",
  "armoured sanctum",
];

export function isSupplyRaidMatch(state: MatchState): boolean {
  return Boolean(
    state.scenarioState && state.matchConfig?.scenarioId === "supply_raid"
  );
}

/**
 * Rulebook pp. 51, 74, 89:
 * Counts Warband models for Attacker/Defender Force determination and 1 VP OoA tallies,
 * excluding non-unit DEPLOYABLE terrain items (`Field Shrine`, `Altar of Torment`,
 * `Armoured Sanctum`) while counting `Trench Companion` (p. 74).
 */
export function isCountableSupplyRaidModel(
  profile: UnitProfile,
  catalog: RulesetCatalog
): boolean {
  const baseArch = resolveBaseArchetypeModelId(catalog, profile);
  if (
    baseArch === "md_trenchcompanion" ||
    (profile.modelId ?? "").toLowerCase() === "md_trenchcompanion"
  ) {
    return true;
  }
  const lowName = (profile.name ?? "").toLowerCase();
  const lowType = (profile.unitType ?? "").toLowerCase();
  if (
    NON_UNIT_DEPLOYABLE_NAMES.some(
      (n) => lowName.includes(n) || lowType.includes(n)
    )
  ) {
    return false;
  }
  const hasDeployableKw = profile.keywords.some(
    (k) => k.trim().toUpperCase() === "DEPLOYABLE"
  );
  if (hasDeployableKw) return false;
  return true;
}

export function countSupplyRaidForceModels(
  state: MatchState,
  catalog: RulesetCatalog,
  side: Side
): number {
  return state.rosters[side].profiles.filter((p) =>
    isCountableSupplyRaidModel(p, catalog)
  ).length;
}

export function readSupplyRaidData(
  state: MatchState
): SupplyRaidRuntimeData | null {
  if (!state.scenarioState) return null;
  const cd = readScenarioCustomData(state);
  return cd.supplyRaid ?? null;
}

export function determineSupplyRaidRoles(
  state: MatchState,
  ruleset: RulesetConstants
): { attackerSide: Side; defenderSide: Side; rolesWereTied: boolean } {
  const sCount = countSupplyRaidForceModels(state, ruleset.catalog, "south");
  const nCount = countSupplyRaidForceModels(state, ruleset.catalog, "north");
  if (sCount > nCount) {
    return { attackerSide: "south", defenderSide: "north", rolesWereTied: false };
  }
  if (nCount > sCount) {
    return { attackerSide: "north", defenderSide: "south", rolesWereTied: false };
  }
  const rng = createMulberry32((state.matchConfig?.seed ?? 1) ^ 0x50a11d);
  const attackerSide: Side = rng() < 0.5 ? "south" : "north";
  return {
    attackerSide,
    defenderSide: oppositeSide(attackerSide),
    rolesWereTied: true,
  };
}

export function ensureSupplyRaidData(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): SupplyRaidRuntimeData {
  const cd = getScenarioCustomData(draft);
  if (!cd.supplyRaid) {
    const roles = determineSupplyRaidRoles(draft, ruleset);
    cd.supplyRaid = {
      attackerSide: roles.attackerSide,
      defenderSide: roles.defenderSide,
      rolesWereTied: roles.rolesWereTied,
      caches: [],
      destroyedCacheIdsByUnitId: {},
    };
  }
  return cd.supplyRaid;
}

export function toggleSupplyRaidTiedRoles(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): boolean {
  if (!isSupplyRaidMatch(draft)) return false;
  const sr = ensureSupplyRaidData(draft, ruleset);
  if (!sr.rolesWereTied) return false;
  const prevAtk = sr.attackerSide;
  sr.attackerSide = sr.defenderSide;
  sr.defenderSide = prevAtk;
  if (draft.scenarioState) {
    draft.scenarioState.activeDeedIds = resolveSupplyRaidDeeds(
      draft,
      ruleset
    ).map((d) => d.id);
  }
  syncSupplyRaidVisualsAndVp(draft, ruleset);
  return true;
}

export function resolveSupplyRaidDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  const sr = readSupplyRaidData(state) ?? determineSupplyRaidRoles(state, ruleset);
  const attackerSide = sr.attackerSide;
  const defenderSide = sr.defenderSide;

  const baseDeeds: GloriousDeedDef[] = [
    {
      id: "gd_daringraid",
      name: "Daring Raid",
      vp: 1,
      factionSpecificSide: attackerSide,
      summary:
        'Attacker only: A friendly model within 1" of an enemy model destroys a Supply Cache Marker.',
    },
    {
      id: "gd_holdyourground",
      name: "Hold Your Ground",
      vp: 1,
      summary: "First Warband to pass a Morale Check in this game.",
    },
    {
      id: "gd_rampage",
      name: "Rampage",
      vp: 1,
      factionSpecificSide: attackerSide,
      summary:
        "Attacker only: A single friendly model destroys 2 different Supply Cache Markers.",
    },
    {
      id: "gd_savethesupplies",
      name: "Save the Supplies!",
      vp: 1,
      factionSpecificSide: defenderSide,
      summary:
        "Defender only: 3 or more Supply Cache Markers remain intact at the end of the game.",
    },
    {
      id: "gd_stopthem",
      name: "Stop Them!",
      vp: 1,
      factionSpecificSide: defenderSide,
      summary:
        "Defender only: A friendly model takes an enemy Out of Action while the enemy is fully or partially within the Defender's Deployment Zone.",
    },
    {
      id: "gd_victoryordeath",
      name: "Victory or Death",
      vp: 0,
      summary: "Campaign end-of-game Deed (0 VP): Win the game.",
    },
  ];
  return appendEnvyPettyNobleIfEligible(baseDeeds, state, ruleset);
}

/* ============================================================================
 * Live Synced VP & Canvas Board Marker Presentation (Zero Double-Counting)
 * ========================================================================== */

function countSideOoAModels(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): number {
  const phase = state.scenarioState?.phase;
  const prePlay =
    phase === "terrain_review" ||
    phase === "deployment_rolloff" ||
    phase === "pre_deploy_markers" ||
    phase === "deployment";
  if (prePlay) return 0;

  let ooa = 0;
  for (const p of state.rosters[side].profiles) {
    if (!isCountableSupplyRaidModel(p, ruleset.catalog)) continue;
    const u = state.units[p.id];
    if (!u) {
      // Queued off-board Reinforcements are NOT Out of Action!
      if (!isUnitQueuedAsReinforcement(state, p.id)) {
        ooa += 1;
      }
      continue;
    }
    if (isUnitNonBlocking(u, ruleset.statusFlags)) {
      ooa += 1;
    }
  }
  return ooa;
}

export function syncSupplyRaidVisuals(draft: MatchState): void {
  const sc = draft.scenarioState;
  if (!sc || draft.matchConfig?.scenarioId !== "supply_raid") return;
  const sr = ensureSupplyRaidData(draft);
  const markers: ScenarioBoardMarker[] = sr.caches
    .filter((c) => c.intact)
    .map((c) => ({
      id: c.id,
      x: c.x,
      y: c.y,
      z: c.z,
      radiusInches: c.radiusInches,
      label: `📦 CACHE ${c.number}`,
      sublabel: "INTACT",
      count: c.number,
      tone: "amber",
    }));
  sc.scenarioMarkers = markers;
}

/**
 * Live idempotent VP sync (Rulebook p. 90):
 * - Attacker VP = `destroyedCaches * 1 + defenderModelsOoA * 1`
 * - Defender VP = `intactCaches * 2 + attackerModelsOoA * 1`
 * (Glorious Deeds VPs are tracked separately on `draft.deedsVp` via `syncDeedsVp`.)
 */
export function syncSupplyRaidVp(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): void {
  if (!isSupplyRaidMatch(draft)) return;
  const sr = ensureSupplyRaidData(draft, ruleset);
  const intactCount = sr.caches.filter((c) => c.intact).length;
  const destroyedCount = sr.caches.filter((c) => !c.intact).length;
  const defenderOoA = countSideOoAModels(draft, ruleset, sr.defenderSide);
  const attackerOoA = countSideOoAModels(draft, ruleset, sr.attackerSide);

  draft.vp[sr.attackerSide] = destroyedCount * 1 + defenderOoA * 1;
  draft.vp[sr.defenderSide] = intactCount * 2 + attackerOoA * 1;
}

export function syncSupplyRaidVisualsAndVp(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): void {
  syncSupplyRaidVisuals(draft);
  syncSupplyRaidVp(draft, ruleset);
}

/* ============================================================================
 * Supply Cache Placement Legality (Center-Point Consistent, Guardrail #3)
 * ========================================================================== */

function isPointInDz(pt: Point2D, dzPoints: Point2D[]): boolean {
  if (dzPoints.length < 3) return false;
  return pointInPolygon(pt, dzPoints) || distanceToPolygonEdges(pt, dzPoints) <= 1e-4;
}

export type SupplyCacheViolationKind =
  | "edge"
  | "cache_gap"
  | "attacker_dz"
  | "defender_dz_cap"
  | "impassable";

export type SupplyCachePlacementEvaluation =
  | {
      ok: true;
      z: number;
      violationKind: null;
      effectiveImpassableGap: number;
    }
  | {
      ok: false;
      reason: string;
      violationKind: SupplyCacheViolationKind;
      blockingCacheNumber?: number;
      blockingLabel?: string;
      effectiveImpassableGap: number;
    };

function validateSupplyCacheCenterAtImpassableGap(
  state: MatchState,
  ruleset: RulesetConstants,
  pt: Point2D,
  impassableGapInches: number
): SupplyCachePlacementEvaluation {
  const sr = readSupplyRaidData(state) ?? determineSupplyRaidRoles(state, ruleset);
  const existingCaches = readSupplyRaidData(state)?.caches ?? [];
  const W = state.board.width;
  const H = state.board.height;
  const cx = roundCoord(pt.x);
  const cy = roundCoord(pt.y);

  // (i) > 6.0" from all 4 outer battlefield edges (measured from center)
  if (
    cx <= SUPPLY_RAID_MIN_EDGE_DIST_INCHES + 1e-6 ||
    cx >= W - SUPPLY_RAID_MIN_EDGE_DIST_INCHES - 1e-6 ||
    cy <= SUPPLY_RAID_MIN_EDGE_DIST_INCHES + 1e-6 ||
    cy >= H - SUPPLY_RAID_MIN_EDGE_DIST_INCHES - 1e-6
  ) {
    return {
      ok: false,
      reason: 'Supply Cache must be placed >6.0" from all battlefield edges.',
      violationKind: "edge",
      effectiveImpassableGap: impassableGapInches,
    };
  }

  // (ii) > 6.0" from every already-placed Supply Cache Marker (center-to-center)
  for (const other of existingCaches) {
    const d = distance2D({ x: cx, y: cy }, other);
    if (d <= SUPPLY_RAID_MIN_CACHE_GAP_INCHES + 1e-6) {
      return {
        ok: false,
        reason: `Supply Cache must be >6.0" from ${other.label} (${d.toFixed(1)}").`,
        violationKind: "cache_gap",
        blockingCacheNumber: other.number,
        blockingLabel: other.label,
        effectiveImpassableGap: impassableGapInches,
      };
    }
  }

  // (v) 0 Supply Caches within <= 12.0" of Attacker's DZ (center to Attacker DZ)
  const attackerDz = state.deploymentZones.find(
    (d) => d.side === sr.attackerSide
  );
  if (attackerDz && attackerDz.points.length >= 3) {
    if (pointInPolygon({ x: cx, y: cy }, attackerDz.points)) {
      return {
        ok: false,
        reason:
          'Supply Cache cannot be placed inside or within 12.0" of the Attacker\'s Deployment Zone.',
        violationKind: "attacker_dz",
        effectiveImpassableGap: impassableGapInches,
      };
    }
    const distToAtkDz = distanceToPolygonEdges(
      { x: cx, y: cy },
      attackerDz.points
    );
    if (distToAtkDz <= SUPPLY_RAID_MIN_ATTACKER_DZ_DIST_INCHES + 1e-6) {
      return {
        ok: false,
        reason: `Supply Cache cannot be placed within 12.0" of Attacker's DZ (${distToAtkDz.toFixed(1)}").`,
        violationKind: "attacker_dz",
        effectiveImpassableGap: impassableGapInches,
      };
    }
  }

  // (iv) At most 1 Supply Cache inside Defender's DZ
  const defenderDz = state.deploymentZones.find(
    (d) => d.side === sr.defenderSide
  );
  if (defenderDz && defenderDz.points.length >= 3) {
    const candInDefDz = isPointInDz({ x: cx, y: cy }, defenderDz.points);
    if (candInDefDz) {
      const existingInDefDz = existingCaches.filter((c) =>
        isPointInDz(c, defenderDz.points)
      ).length;
      if (existingInDefDz >= 1) {
        return {
          ok: false,
          reason:
            "At most 1 Supply Cache Marker may be placed inside the Defender's Deployment Zone.",
          violationKind: "defender_dz_cap",
          effectiveImpassableGap: impassableGapInches,
        };
      }
    }
  }

  // (iii) > impassableGap from any impassable / non-standable terrain polygon
  // (walkable Ruined Building interiors & earthwork plateaus ARE legal!)
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const z = roundCoord(
    getTerrainFloorAtPoint({ x: cx, y: cy }, state.terrain, impassableTag)
  );
  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    if (piece.undersideZ !== undefined && z + 1.0 <= piece.undersideZ + 1e-4) {
      continue;
    }
    const isImp =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(piece, z, 1.0, impassableTag);
    const isBar =
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, z, 1.0);
    if (!isImp && !isBar) continue;
    if (pointInPolygon({ x: cx, y: cy }, piece.points)) {
      return {
        ok: false,
        reason: `Supply Cache cannot be placed inside impassable terrain (${piece.label}).`,
        violationKind: "impassable",
        blockingLabel: piece.label,
        effectiveImpassableGap: impassableGapInches,
      };
    }
    const edgeGap = distanceToPolygonEdges({ x: cx, y: cy }, piece.points);
    if (edgeGap <= impassableGapInches + 1e-6) {
      return {
        ok: false,
        reason: `Supply Cache must be >${impassableGapInches.toFixed(1)}" from impassable terrain (${piece.label}, ${edgeGap.toFixed(2)}").`,
        violationKind: "impassable",
        blockingLabel: piece.label,
        effectiveImpassableGap: impassableGapInches,
      };
    }
  }

  return { ok: true, z, violationKind: null, effectiveImpassableGap: impassableGapInches };
}

function hasAnySpotAtImpassableGap(
  state: MatchState,
  ruleset: RulesetConstants,
  gap: number
): boolean {
  const W = state.board.width;
  const H = state.board.height;
  for (let y = 6.5; y <= H - 6.5; y += 1.5) {
    for (let x = 6.5; x <= W - 6.5; x += 1.5) {
      if (
        validateSupplyCacheCenterAtImpassableGap(state, ruleset, { x, y }, gap)
          .ok
      ) {
        return true;
      }
    }
  }
  return false;
}

export function resolveEffectiveSupplyCacheImpassableGap(
  state: MatchState,
  ruleset: RulesetConstants
): number {
  for (const gap of SUPPLY_RAID_IMPASSABLE_GAP_TIERS) {
    if (hasAnySpotAtImpassableGap(state, ruleset, gap)) return gap;
  }
  return SUPPLY_RAID_IMPASSABLE_GAP_TIERS[
    SUPPLY_RAID_IMPASSABLE_GAP_TIERS.length - 1
  ];
}

/**
 * Shared zero-drift evaluator for Supply Cache placement (used identically by strict
 * `PLACE_SCENARIO_MARKER` packet validation, cached Marching-Squares legal-zone masking,
 * and non-referee interactive cursor collision clamping).
 */
export function evaluateScenarioMarkerPlacement(
  state: MatchState,
  ruleset: RulesetConstants,
  _side: Side,
  point: Point2D,
  opts?: { strictImpassableGap?: number }
): SupplyCachePlacementEvaluation {
  const strictGap =
    opts?.strictImpassableGap ??
    resolveEffectiveSupplyCacheImpassableGap(state, ruleset);
  return validateSupplyCacheCenterAtImpassableGap(
    state,
    ruleset,
    point,
    strictGap
  );
}

export function validateSupplyCachePlacement(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  point: Point2D,
  opts?: { strictImpassableGap?: number }
): { ok: true; z: number } | { ok: false; reason: string } {
  const ev = evaluateScenarioMarkerPlacement(state, ruleset, side, point, opts);
  return ev.ok ? { ok: true, z: ev.z } : { ok: false, reason: ev.reason };
}

/* ============================================================================
 * M7E.2 — Cached Supply Cache Legal-Placement Zone, Marching Squares & Clamper
 * ========================================================================== */

export interface CachedSupplyCacheLegalZone {
  cacheKey: string;
  effectiveImpassableGap: number;
  legalZone: ScenarioCanvasLegalZoneSpec;
  exclusionDiscs: ScenarioCanvasExclusionDisc[];
  /** Strictly valid bisected perimeter points (`evaluateScenarioMarkerPlacement === ok`). */
  boundaryPoints: Point2D[];
  hasAnyLegalSpot: boolean;
}

const supplyCacheZoneCache = new Map<string, CachedSupplyCacheLegalZone>();
let supplyCacheZoneBuildCount = 0;

export function getSupplyCacheZoneCacheBuildCount(): number {
  return supplyCacheZoneBuildCount;
}

export function clearSupplyCacheZoneCache(): void {
  supplyCacheZoneCache.clear();
  supplyCacheZoneBuildCount = 0;
}

function buildSupplyCacheTerrainSignature(state: MatchState): string {
  const parts: string[] = [String(state.terrain.length)];
  for (const t of state.terrain) {
    const p0 = t.points[0];
    const pLast = t.points[t.points.length - 1];
    parts.push(
      `${t.id}:${t.points.length}:${t.floorZ}:${t.blockingZ}:${p0 ? `${p0.x},${p0.y}` : ""}:${pLast ? `${pLast.x},${pLast.y}` : ""}`
    );
  }
  return parts.join("|");
}

function buildSupplyCacheZoneKey(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): string {
  const sr = readSupplyRaidData(state) ?? determineSupplyRaidRoles(state, ruleset);
  const caches = readSupplyRaidData(state)?.caches ?? [];
  const dzSig = state.deploymentZones
    .map(
      (d) =>
        `${d.side}:${d.points.map((p) => `${p.x},${p.y}`).join(";")}`
    )
    .join("/");
  const cacheSig = caches
    .map((c) => `${c.number}:${c.x},${c.y}:${c.intact ? 1 : 0}`)
    .join(";");
  return `${state.board.width}x${state.board.height}|${side}|${sr.attackerSide}|${sr.defenderSide}|${dzSig}|${caches.length}|${cacheSig}|${buildSupplyCacheTerrainSignature(state)}`;
}

// Marching Squares edge lookup table for 4-bit corner masks:
// bit 0 = SW (0,0), bit 1 = SE (1,0), bit 2 = NE (1,1), bit 3 = NW (0,1)
// Edge IDs: 0 = South (SW-SE), 1 = East (SE-NE), 2 = North (NE-NW), 3 = West (NW-SW)
const MS_EDGE_TABLE: ReadonlyArray<ReadonlyArray<[number, number]>> = [
  [], // 0
  [[3, 0]], // 1
  [[0, 1]], // 2
  [[3, 1]], // 3
  [[1, 2]], // 4
  [
    [3, 2],
    [0, 1],
  ], // 5
  [[0, 2]], // 6
  [[3, 2]], // 7
  [[2, 3]], // 8
  [[0, 2]], // 9
  [
    [0, 3],
    [1, 2],
  ], // 10
  [[1, 2]], // 11
  [[1, 3]], // 12
  [[0, 1]], // 13
  [[3, 0]], // 14
  [], // 15
];

export function getCachedSupplyCacheLegalZone(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): CachedSupplyCacheLegalZone {
  const key = buildSupplyCacheZoneKey(state, ruleset, side);
  const hit = supplyCacheZoneCache.get(key);
  if (hit) return hit;

  supplyCacheZoneBuildCount += 1;
  const W = state.board.width;
  const H = state.board.height;
  const sr = readSupplyRaidData(state) ?? determineSupplyRaidRoles(state, ruleset);
  const existingCaches = readSupplyRaidData(state)?.caches ?? [];
  const strictGap = resolveEffectiveSupplyCacheImpassableGap(state, ruleset);

  const step = 0.5;
  const cols = Math.max(1, Math.round(W / step));
  const rows = Math.max(1, Math.round(H / step));
  const stride = cols + 1;
  const validNodes = new Uint8Array((cols + 1) * (rows + 1));

  const isPtValid = (pt: Point2D): boolean =>
    validateSupplyCacheCenterAtImpassableGap(state, ruleset, pt, strictGap).ok;

  const minIx = Math.max(0, Math.floor(SUPPLY_RAID_MIN_EDGE_DIST_INCHES / step));
  const maxIx = Math.min(
    cols,
    Math.ceil((W - SUPPLY_RAID_MIN_EDGE_DIST_INCHES) / step)
  );
  const minIy = Math.max(0, Math.floor(SUPPLY_RAID_MIN_EDGE_DIST_INCHES / step));
  const maxIy = Math.min(
    rows,
    Math.ceil((H - SUPPLY_RAID_MIN_EDGE_DIST_INCHES) / step)
  );

  for (let iy = minIy; iy <= maxIy; iy++) {
    const y = roundCoord(iy * step);
    if (
      y <= SUPPLY_RAID_MIN_EDGE_DIST_INCHES + 1e-6 ||
      y >= H - SUPPLY_RAID_MIN_EDGE_DIST_INCHES - 1e-6
    ) {
      continue;
    }
    for (let ix = minIx; ix <= maxIx; ix++) {
      const x = roundCoord(ix * step);
      if (
        x <= SUPPLY_RAID_MIN_EDGE_DIST_INCHES + 1e-6 ||
        x >= W - SUPPLY_RAID_MIN_EDGE_DIST_INCHES - 1e-6
      ) {
        continue;
      }
      if (isPtValid({ x, y })) {
        validNodes[iy * stride + ix] = 1;
      }
    }
  }

  // 1. Merged horizontal scanline fill rectangles (fast 60fps rendering)
  const fillRects: ScenarioCanvasLegalZoneSpec["fillRects"] = [];
  for (let iy = minIy; iy < maxIy; iy++) {
    const cy = roundCoord((iy + 0.5) * step);
    let runStartIx = -1;
    for (let ix = minIx; ix <= maxIx; ix++) {
      let cellValid = false;
      if (ix < maxIx) {
        const sw = validNodes[iy * stride + ix];
        const se = validNodes[iy * stride + ix + 1];
        const ne = validNodes[(iy + 1) * stride + ix + 1];
        const nw = validNodes[(iy + 1) * stride + ix];
        const cornerSum = sw + se + ne + nw;
        if (cornerSum === 4) {
          cellValid = true;
        } else if (cornerSum > 0) {
          cellValid = isPtValid({ x: roundCoord((ix + 0.5) * step), y: cy });
        }
      }
      if (cellValid && runStartIx < 0) {
        runStartIx = ix;
      } else if (!cellValid && runStartIx >= 0) {
        fillRects.push({
          x: roundCoord(runStartIx * step),
          y: roundCoord(iy * step),
          w: roundCoord((ix - runStartIx) * step),
          h: step,
        });
        runStartIx = -1;
      }
    }
  }

  // 2. Marching-Squares perimeter contour segments + bisected strictly valid boundary points
  const contourSegments: Array<{ p1: Point2D; p2: Point2D }> = [];
  const boundaryPoints: Point2D[] = [];
  const boundaryKeySet = new Set<string>();

  const pushValidBoundaryPt = (pt: Point2D): void => {
    const rx = roundCoord(pt.x);
    const ry = roundCoord(pt.y);
    const k = `${Math.round(rx * 20)},${Math.round(ry * 20)}`;
    if (boundaryKeySet.has(k)) return;
    boundaryKeySet.add(k);
    boundaryPoints.push({ x: rx, y: ry });
  };

  const bisectEdge = (okPt: Point2D, badPt: Point2D): Point2D => {
    let loX = okPt.x;
    let loY = okPt.y;
    let hiX = badPt.x;
    let hiY = badPt.y;
    for (let iter = 0; iter < 5; iter++) {
      const mx = roundCoord((loX + hiX) * 0.5);
      const my = roundCoord((loY + hiY) * 0.5);
      if (isPtValid({ x: mx, y: my })) {
        loX = mx;
        loY = my;
      } else {
        hiX = mx;
        hiY = my;
      }
    }
    return { x: roundCoord(loX), y: roundCoord(loY) };
  };

  // Bisect horizontal & vertical transition edges once
  const hEdgeCache = new Map<number, Point2D>();
  const vEdgeCache = new Map<number, Point2D>();

  const getHEdgePt = (ix: number, iy: number): Point2D => {
    const keyNum = iy * stride + ix;
    const cached = hEdgeCache.get(keyNum);
    if (cached) return cached;
    const vA = validNodes[iy * stride + ix] === 1;
    const pA = { x: roundCoord(ix * step), y: roundCoord(iy * step) };
    const pB = { x: roundCoord((ix + 1) * step), y: roundCoord(iy * step) };
    const bPt = vA ? bisectEdge(pA, pB) : bisectEdge(pB, pA);
    hEdgeCache.set(keyNum, bPt);
    pushValidBoundaryPt(bPt);
    return bPt;
  };

  const getVEdgePt = (ix: number, iy: number): Point2D => {
    const keyNum = iy * stride + ix;
    const cached = vEdgeCache.get(keyNum);
    if (cached) return cached;
    const vA = validNodes[iy * stride + ix] === 1;
    const pA = { x: roundCoord(ix * step), y: roundCoord(iy * step) };
    const pB = { x: roundCoord(ix * step), y: roundCoord((iy + 1) * step) };
    const bPt = vA ? bisectEdge(pA, pB) : bisectEdge(pB, pA);
    vEdgeCache.set(keyNum, bPt);
    pushValidBoundaryPt(bPt);
    return bPt;
  };

  for (let iy = Math.max(0, minIy - 1); iy < Math.min(rows, maxIy + 1); iy++) {
    for (let ix = Math.max(0, minIx - 1); ix < Math.min(cols, maxIx + 1); ix++) {
      const sw = validNodes[iy * stride + ix];
      const se = validNodes[iy * stride + ix + 1];
      const ne = validNodes[(iy + 1) * stride + ix + 1];
      const nw = validNodes[(iy + 1) * stride + ix];
      const mask = sw | (se << 1) | (ne << 2) | (nw << 3);
      const pairs = MS_EDGE_TABLE[mask];
      if (!pairs || pairs.length === 0) continue;

      const edgePt = (e: number): Point2D => {
        if (e === 0) return getHEdgePt(ix, iy);
        if (e === 1) return getVEdgePt(ix + 1, iy);
        if (e === 2) return getHEdgePt(ix, iy + 1);
        return getVEdgePt(ix, iy);
      };

      for (const [eA, eB] of pairs) {
        contourSegments.push({ p1: edgePt(eA), p2: edgePt(eB) });
      }
    }
  }

  // Supplement with crisp verified points around each placed Cache's 6.02" rim
  for (const c of existingCaches) {
    const r = SUPPLY_RAID_MIN_CACHE_GAP_INCHES + 0.025;
    for (let k = 0; k < 36; k++) {
      const ang = (k / 36) * Math.PI * 2;
      const cand = {
        x: roundCoord(c.x + Math.cos(ang) * r),
        y: roundCoord(c.y + Math.sin(ang) * r),
      };
      if (isPtValid(cand)) {
        pushValidBoundaryPt(cand);
      }
    }
  }

  // Fallback: if all nodes inside a very tiny legal pocket had 0 transition edges, capture valid nodes directly
  if (boundaryPoints.length === 0) {
    for (let iy = minIy; iy <= maxIy; iy++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        if (validNodes[iy * stride + ix] === 1) {
          pushValidBoundaryPt({ x: roundCoord(ix * step), y: roundCoord(iy * step) });
        }
      }
    }
  }

  // 3. 6.0" Exclusion Rings around already-placed Supply Caches
  const exclusionDiscs: ScenarioCanvasExclusionDisc[] = existingCaches.map(
    (c) => ({
      id: `cache_excl_${c.id}`,
      center: { x: c.x, y: c.y },
      radiusInches: SUPPLY_RAID_MIN_CACHE_GAP_INCHES,
      label: `CACHE ${c.number} >6.0"`,
      sourceCode: `CACHE ${c.number}`,
      auraInches: SUPPLY_RAID_MIN_CACHE_GAP_INCHES,
      tone: "marker_buffer",
    })
  );

  const result: CachedSupplyCacheLegalZone = {
    cacheKey: key,
    effectiveImpassableGap: strictGap,
    legalZone: {
      fillRects,
      contourSegments,
      tone: side === sr.defenderSide ? "emerald" : "amber",
    },
    exclusionDiscs,
    boundaryPoints,
    hasAnyLegalSpot: boundaryPoints.length > 0 || fillRects.length > 0,
  };

  // Bounded LRU cache (max 4 entries)
  if (supplyCacheZoneCache.size >= 4) {
    const oldestKey = supplyCacheZoneCache.keys().next().value;
    if (oldestKey !== undefined) supplyCacheZoneCache.delete(oldestKey);
  }
  supplyCacheZoneCache.set(key, result);
  return result;
}

export interface SupplyCacheCursorClampResult {
  point: Point2D;
  z: number;
  valid: boolean;
  reason: string | null;
  clamped: boolean;
  clampedFromWorld: Point2D | null;
  clampReasonPill: string | null;
  statusPillText: string | null;
}

function formatSupplyCacheClampPill(
  ev: Extract<SupplyCachePlacementEvaluation, { ok: false }>
): string {
  switch (ev.violationKind) {
    case "cache_gap":
      return `🛡 Clamped: >6.0" from CACHE ${ev.blockingCacheNumber ?? "?"}`;
    case "attacker_dz":
      return '🛡 Clamped: >12.0" Attacker DZ';
    case "defender_dz_cap":
      return "🛡 Clamped: Defender DZ (1/1)";
    case "edge":
      return '🛡 Clamped: >6.0" Edge';
    case "impassable":
      return `🛡 Clamped: >${ev.effectiveImpassableGap.toFixed(1)}" Impassable`;
  }
}

/**
 * Non-referee interactive cursor collision clamping for Supply Cache placement:
 * - Returns raw cursor untouched (`✓ Legal Cache Spot`) if already strictly valid.
 * - Whenever raw cursor lies outside the legal zone (board margin, 12" Attacker DZ,
 *   locked Defender DZ 1/1, 1" Impassable buffer, or 6.0" placed Cache ring — including
 *   compound multi-exclusion corners), projects onto the nearest strictly valid boundary
 *   point passing `evaluateScenarioMarkerPlacement`.
 * - Falls back to an unplaced invalid cursor ONLY if zero legal placement area exists.
 */
export function clampSupplyCacheCursor(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  cursorWorld: Point2D,
  opts?: { refereeOverride?: boolean }
): SupplyCacheCursorClampResult {
  const rawPt: Point2D = {
    x: roundCoord(cursorWorld.x),
    y: roundCoord(cursorWorld.y),
  };
  const zone = getCachedSupplyCacheLegalZone(state, ruleset, side);
  const rawEval = validateSupplyCacheCenterAtImpassableGap(
    state,
    ruleset,
    rawPt,
    zone.effectiveImpassableGap
  );

  if (opts?.refereeOverride) {
    return {
      point: rawPt,
      z: rawEval.ok ? rawEval.z : 0,
      valid: rawEval.ok,
      reason: rawEval.ok ? null : rawEval.reason,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      statusPillText: rawEval.ok ? "✓ Legal Cache Spot" : null,
    };
  }

  if (rawEval.ok) {
    return {
      point: rawPt,
      z: rawEval.z,
      valid: true,
      reason: null,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      statusPillText: "✓ Legal Cache Spot",
    };
  }

  // Build fast analytical boundary projections directly from `rawPt` so smooth borders slide without grid stair-stepping
  const sr = readSupplyRaidData(state) ?? determineSupplyRaidRoles(state, ruleset);
  const existingCaches = readSupplyRaidData(state)?.caches ?? [];
  const W = state.board.width;
  const H = state.board.height;
  const edgeMin = SUPPLY_RAID_MIN_EDGE_DIST_INCHES + 0.02;

  const analyticalCandidates: Point2D[] = [];
  // 1. Edge clamp
  analyticalCandidates.push({
    x: roundCoord(Math.max(edgeMin, Math.min(W - edgeMin, rawPt.x))),
    y: roundCoord(Math.max(edgeMin, Math.min(H - edgeMin, rawPt.y))),
  });
  // 2. Attacker DZ + 12.02" border projection
  const atkDz = state.deploymentZones.find((d) => d.side === sr.attackerSide);
  if (atkDz && atkDz.points.length >= 3) {
    const atkMinY = Math.min(...atkDz.points.map((p) => p.y));
    const atkMaxY = Math.max(...atkDz.points.map((p) => p.y));
    const projY =
      sr.attackerSide === "south"
        ? atkMaxY + SUPPLY_RAID_MIN_ATTACKER_DZ_DIST_INCHES + 0.02
        : atkMinY - SUPPLY_RAID_MIN_ATTACKER_DZ_DIST_INCHES - 0.02;
    analyticalCandidates.push({
      x: roundCoord(Math.max(edgeMin, Math.min(W - edgeMin, rawPt.x))),
      y: roundCoord(Math.max(edgeMin, Math.min(H - edgeMin, projY))),
    });
  }
  // 3. Defender DZ locked edge projection
  const defDz = state.deploymentZones.find((d) => d.side === sr.defenderSide);
  if (defDz && defDz.points.length >= 3) {
    const defMinY = Math.min(...defDz.points.map((p) => p.y));
    const defMaxY = Math.max(...defDz.points.map((p) => p.y));
    const projY =
      sr.defenderSide === "south" ? defMaxY + 0.02 : defMinY - 0.02;
    analyticalCandidates.push({
      x: roundCoord(Math.max(edgeMin, Math.min(W - edgeMin, rawPt.x))),
      y: roundCoord(Math.max(edgeMin, Math.min(H - edgeMin, projY))),
    });
  }
  // 4. Radial projection onto violated Cache's 6.02" rim
  for (const c of existingCaches) {
    const dx = rawPt.x - c.x;
    const dy = rawPt.y - c.y;
    const d = Math.hypot(dx, dy);
    if (d <= SUPPLY_RAID_MIN_CACHE_GAP_INCHES + 0.1) {
      const ux = d > 1e-5 ? dx / d : 1;
      const uy = d > 1e-5 ? dy / d : 0;
      const r = SUPPLY_RAID_MIN_CACHE_GAP_INCHES + 0.02;
      analyticalCandidates.push({
        x: roundCoord(c.x + ux * r),
        y: roundCoord(c.y + uy * r),
      });
    }
  }

  let bestPt: Point2D | null = null;
  let bestZ = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const cand of analyticalCandidates) {
    const dist = distance2D(cand, rawPt);
    if (dist >= bestDist - 1e-4) continue;
    const ev = validateSupplyCacheCenterAtImpassableGap(
      state,
      ruleset,
      cand,
      zone.effectiveImpassableGap
    );
    if (ev.ok) {
      bestPt = cand;
      bestZ = ev.z;
      bestDist = dist;
    }
  }

  // Compare against pre-refined strictly valid Marching-Squares boundary points (handles compound ruin + cache corners!)
  for (const bPt of zone.boundaryPoints) {
    const dist = distance2D(bPt, rawPt);
    if (dist >= bestDist - 1e-4) continue;
    bestDist = dist;
    bestPt = bPt;
  }

  if (bestPt) {
    const finalCheck = validateSupplyCacheCenterAtImpassableGap(
      state,
      ruleset,
      bestPt,
      zone.effectiveImpassableGap
    );
    if (finalCheck.ok) {
      bestZ = finalCheck.z;
      return {
        point: bestPt,
        z: bestZ,
        valid: true,
        reason: null,
        clamped: true,
        clampedFromWorld: rawPt,
        clampReasonPill: formatSupplyCacheClampPill(rawEval),
        statusPillText: "✓ Legal Cache Spot",
      };
    }
  }

  // Zero legal placement area exists anywhere on the board
  return {
    point: rawPt,
    z: 0,
    valid: false,
    reason: rawEval.reason,
    clamped: false,
    clampedFromWorld: null,
    clampReasonPill: null,
    statusPillText: null,
  };
}

export function findAutoSupplyCachePlacement(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): Point2D | null {
  const sr = readSupplyRaidData(state) ?? determineSupplyRaidRoles(state, ruleset);
  const isDefender = side === sr.defenderSide;
  const W = state.board.width;
  const H = state.board.height;
  const defDz = state.deploymentZones.find((d) => d.side === sr.defenderSide);
  const atkDz = state.deploymentZones.find((d) => d.side === sr.attackerSide);
  const defGoalY = sr.defenderSide === "south" ? 0 : H;
  const atkGoalY = sr.attackerSide === "south" ? 0 : H;

  for (const gap of SUPPLY_RAID_IMPASSABLE_GAP_TIERS) {
    let best: { pt: Point2D; score: number } | null = null;
    for (let y = 6.5; y <= H - 6.5; y += 1.25) {
      for (let x = 6.5; x <= W - 6.5; x += 1.25) {
        const pt = { x: roundCoord(x), y: roundCoord(y) };
        const check = validateSupplyCacheCenterAtImpassableGap(
          state,
          ruleset,
          pt,
          gap
        );
        if (!check.ok) continue;

        let score = 0;
        if (isDefender) {
          // Defender wants Caches deep near Defender DZ (and 1 inside Defender DZ if legal)
          const distDef = Math.abs(pt.y - defGoalY);
          score -= distDef * 1.2;
          if (defDz && isPointInDz(pt, defDz.points)) score += 6.0;
          // Prefer Caches tucked near cover/ruin interiors
          const nearCover = state.terrain.some(
            (t) =>
              t.points.length >= 3 &&
              (t.tags.includes("cover") || t.partRole === "floor") &&
              distanceToPolygonEdges(pt, t.points) <= 1.5
          );
          if (nearCover) score += 2.0;
        } else {
          // Attacker wants Caches as far forward toward Attacker DZ and exposed in open ground as legal
          const distAtk = Math.abs(pt.y - atkGoalY);
          score -= distAtk * 1.3;
          if (atkDz) {
            score -= distanceToPolygonEdges(pt, atkDz.points) * 0.4;
          }
          const inOpen = !state.terrain.some(
            (t) => t.points.length >= 3 && pointInPolygon(pt, t.points)
          );
          if (inOpen) score += 1.5;
        }
        // Slight horizontal spread preference
        score -= Math.abs(pt.x - W * 0.5) * 0.04;

        if (!best || score > best.score + 1e-4) {
          best = { pt, score };
        }
      }
    }
    if (best) return best.pt;
  }
  return null;
}

/* ============================================================================
 * Destroying Supply Caches (HEAVY Ranged / Any Melee, 0 Fake UnitState)
 * ========================================================================== */

/**
 * Checks whether the **weapon profile itself** carries the raw `"HEAVY"` keyword,
 * even if the wielding model has `STRONG` or `NEGATE HEAVY`!
 */
export function weaponProfileHasHeavyKeyword(
  action: Pick<UnitCombatActionOption, "sourceId" | "parsed" | "keywords">,
  catalog: RulesetCatalog
): boolean {
  if (action.parsed.hasHeavy) return true;
  if (action.keywords.some((k) => k.trim().toUpperCase() === "HEAVY")) {
    return true;
  }
  const eq = catalog.equipment[action.sourceId.trim().toLowerCase()];
  if (!eq) return false;
  return [...(eq.keywords ?? []), ...(eq.modifiers ?? [])].some(
    (k) => k.trim().toUpperCase() === "HEAVY"
  );
}

export function measureUnitRimToSupplyCacheRim2D(
  profile: UnitProfile,
  pose: { x: number; y: number; rot: number },
  cache: Pick<SupplyCacheRecord, "x" | "y" | "radiusInches">
): number {
  const dx = cache.x - pose.x;
  const dy = cache.y - pose.y;
  const centerDist = Math.hypot(dx, dy);
  const dir =
    centerDist > 1e-6 ? { x: dx / centerDist, y: dy / centerDist } : { x: 1, y: 0 };
  const unitR = baseSupportRadiusInWorldDir(pose.rot, profile.base, dir);
  return Math.max(0, centerDist - unitR - cache.radiusInches);
}

export function hasAttackableSupplyCacheInMelee(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  if (!isSupplyRaidMatch(state)) return false;
  const sr = readSupplyRaidData(state);
  const prof = findProfileInState(state, unitId);
  const u = state.units[unitId];
  if (!sr || !prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return false;
  }
  if (prof.side !== sr.attackerSide) return false;
  const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;

  for (const cache of sr.caches) {
    if (!cache.intact) continue;
    if (Math.abs(u.z - cache.z) > 1.0 + 1e-4) continue;
    if (measureUnitRimToSupplyCacheRim2D(prof, u, cache) <= meleeRange + 1e-4) {
      return true;
    }
  }
  return false;
}

export function validateSupplyCacheAttackTarget(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  cacheId: string;
}):
  | {
      ok: true;
      cache: SupplyCacheRecord;
      distanceInches: number;
      isLongRange: boolean;
      isElevatedPosition: boolean;
    }
  | { ok: false; reason: string } {
  const { state, ruleset, attackerId, action, cacheId } = input;
  if (!isSupplyRaidMatch(state)) {
    return {
      ok: false,
      reason: "Supply Cache targeting is only active in Supply Raid.",
    };
  }
  const sr = readSupplyRaidData(state);
  const prof = findProfileInState(state, attackerId);
  const u = state.units[attackerId];
  if (!sr || !prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { ok: false, reason: "Attacker unavailable." };
  }
  if (prof.side !== sr.attackerSide) {
    return {
      ok: false,
      reason: "Only the Attacker may attack and destroy Supply Caches.",
    };
  }
  const cache = sr.caches.find((c) => c.id === cacheId);
  if (!cache || !cache.intact) {
    return { ok: false, reason: "Supply Cache is already destroyed or missing." };
  }

  const distRim = roundCoord(measureUnitRimToSupplyCacheRim2D(prof, u, cache));

  if (action.isMeleeAttack) {
    const meleeRange = ruleset.movement.meleeRangeInches ?? 1.0;
    if (Math.abs(u.z - cache.z) > 1.0 + 1e-4) {
      return {
        ok: false,
        reason: `${cache.label} is on a different vertical level (ΔZ ${Math.abs(u.z - cache.z).toFixed(1)}").`,
      };
    }
    if (distRim > meleeRange + 1e-4) {
      return {
        ok: false,
        reason: `${cache.label} is outside 1" Melee reach (${distRim.toFixed(1)}").`,
      };
    }
    const los = computeUnitToPointLoS25D({
      observerProfile: prof,
      observerState: u,
      targetPoint: {
        x: cache.x,
        y: cache.y,
        z: cache.z + SUPPLY_RAID_CACHE_HEIGHT_INCHES,
      },
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
    });
    if (los.status === "BLOCKED") {
      return {
        ok: false,
        reason: `No 2.5D Line of Sight to ${cache.label}.`,
      };
    }
    return {
      ok: true,
      cache,
      distanceInches: distRim,
      isLongRange: false,
      isElevatedPosition: false,
    };
  }

  if (action.isRangedAttack) {
    if (!weaponProfileHasHeavyKeyword(action, ruleset.catalog)) {
      return {
        ok: false,
        reason:
          "Only Ranged Attacks with the HEAVY Keyword (or Melee Attacks) can target Supply Caches.",
      };
    }
    const engaged = getEngagedOpposingUnits(state, ruleset, attackerId);
    if (engaged.length > 0) {
      return {
        ok: false,
        reason: 'Engaged ≤1" in Melee — cannot make a Ranged Attack against a Supply Cache.',
      };
    }
    const maxRange =
      typeof action.rangeInches === "number" ? action.rangeInches : 0;
    if (distRim > maxRange + 1e-4) {
      return {
        ok: false,
        reason: `${cache.label} is out of range (${distRim.toFixed(1)}" > ${maxRange}").`,
      };
    }
    if (
      typeof action.minRangeInches === "number" &&
      distRim < action.minRangeInches - 1e-4
    ) {
      return {
        ok: false,
        reason: `${cache.label} is inside minimum range (${distRim.toFixed(1)}" < ${action.minRangeInches}").`,
      };
    }
    if (action.requiresLoS) {
      const los = computeUnitToPointLoS25D({
        observerProfile: prof,
        observerState: u,
        targetPoint: {
          x: cache.x,
          y: cache.y,
          z: cache.z + SUPPLY_RAID_CACHE_HEIGHT_INCHES,
        },
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      });
      if (los.status === "BLOCKED") {
        return {
          ok: false,
          reason: `Line of Sight to ${cache.label} is BLOCKED.`,
        };
      }
    }
    const isLongRange = maxRange > 0 && distRim > maxRange * 0.5 + 1e-4;
    const elevMin = ruleset.los?.elevatedAdvantageInches ?? 3.0;
    const isElevatedPosition = u.z - cache.z >= elevMin - 1e-4;
    return {
      ok: true,
      cache,
      distanceInches: distRim,
      isLongRange,
      isElevatedPosition,
    };
  }

  return {
    ok: false,
    reason:
      "Only Ranged Attacks with the HEAVY Keyword or Melee Attacks can destroy Supply Caches.",
  };
}

export function listAttackableSupplyCachesForUnit(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerId: string,
  action: UnitCombatActionOption
): Array<{
  cache: SupplyCacheRecord;
  distanceInches: number;
  isLongRange: boolean;
  isElevatedPosition: boolean;
}> {
  if (!isSupplyRaidMatch(state)) return [];
  const sr = readSupplyRaidData(state);
  if (!sr) return [];
  const out: Array<{
    cache: SupplyCacheRecord;
    distanceInches: number;
    isLongRange: boolean;
    isElevatedPosition: boolean;
  }> = [];
  for (const cache of sr.caches) {
    if (!cache.intact) continue;
    const res = validateSupplyCacheAttackTarget({
      state,
      ruleset,
      attackerId,
      action,
      cacheId: cache.id,
    });
    if (res.ok) {
      out.push({
        cache: res.cache,
        distanceInches: res.distanceInches,
        isLongRange: res.isLongRange,
        isElevatedPosition: res.isElevatedPosition,
      });
    }
  }
  out.sort((a, b) => a.distanceInches - b.distanceInches || a.cache.number - b.cache.number);
  return out;
}

/**
 * Destroys an intact Supply Cache Marker upon a successful HEAVY Ranged or Melee Attack,
 * credits Attacker Deeds (`Daring Raid`, `Rampage`), and live-syncs Supply Raid VPs.
 */
export function destroySupplyCacheOnHit(
  draft: MatchState,
  ruleset: RulesetConstants,
  attackerId: string,
  cacheId: string
): { ok: true; cacheLabel: string } | { ok: false; reason: string } {
  if (!isSupplyRaidMatch(draft)) {
    return { ok: false, reason: "Not in Supply Raid." };
  }
  const sr = ensureSupplyRaidData(draft, ruleset);
  const cache = sr.caches.find((c) => c.id === cacheId && c.intact);
  if (!cache) {
    return { ok: false, reason: "Supply Cache is already destroyed." };
  }
  const atkProf = findProfileInState(draft, attackerId);
  const atkU = draft.units[attackerId];
  if (!atkProf || !atkU || atkProf.side !== sr.attackerSide) {
    return { ok: false, reason: "Only Attacker models can destroy Supply Caches." };
  }

  cache.intact = false;
  cache.destroyedByUnitId = attackerId;
  cache.destroyedTurn = draft.turn;

  const activeDeeds = resolveSupplyRaidDeeds(draft, ruleset);
  const unitLabel = `[${atkProf.code}] ${atkProf.name}`;

  // 1. Rampage (Attacker only): single friendly model destroys 2 different Supply Caches
  const prevIds = new Set(sr.destroyedCacheIdsByUnitId[attackerId] ?? []);
  prevIds.add(cache.id);
  sr.destroyedCacheIdsByUnitId[attackerId] = [...prevIds];
  if (prevIds.size >= 2) {
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_rampage",
      sr.attackerSide,
      { id: attackerId, label: unitLabel }
    );
  }

  // 2. Daring Raid (Attacker only): friendly model destroys a Supply Cache while <= 1" of a deployed non-OoA enemy
  const defProfiles = draft.rosters[sr.defenderSide].profiles;
  const nearEnemy = defProfiles.some((ep) => {
    const eu = draft.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) return false;
    const g2 = measureBaseEdgeGap2D(
      { center: { x: atkU.x, y: atkU.y }, rot: atkU.rot, base: atkProf.base },
      { center: { x: eu.x, y: eu.y }, rot: eu.rot, base: ep.base }
    ).gap2D;
    return measureBaseEdgeGap3D(g2, atkU.z, eu.z) <= 1.0 + 1e-4;
  });
  if (nearEnemy) {
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_daringraid",
      sr.attackerSide,
      { id: attackerId, label: unitLabel }
    );
  }

  syncSupplyRaidVisualsAndVp(draft, ruleset);
  return { ok: true, cacheLabel: cache.label };
}

/* ============================================================================
 * End-of-Game / Early-Game-Over & Lifecycle Hooks
 * ========================================================================== */

function evaluateSaveTheSuppliesDeed(
  draft: MatchState,
  ruleset: RulesetConstants
): void {
  const sr = ensureSupplyRaidData(draft, ruleset);
  const intactCount = sr.caches.filter((c) => c.intact).length;
  if (intactCount >= 3) {
    const activeDeeds = resolveSupplyRaidDeeds(draft, ruleset);
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_savethesupplies",
      sr.defenderSide
    );
  }
}

function evaluateSupplyRaidTurnScoring(): ScenarioTurnEndScoringResult {
  // VPs are synced live and idempotently (0 end-of-turn double-counting)
  return {
    southVp: 0,
    northVp: 0,
    controlledObjectiveIds: { south: [], north: [] },
    objectives: [],
  };
}

function evaluateSupplyRaidEndOfGameBonus(
  draft: MatchState,
  ruleset: RulesetConstants
): ScenarioEndOfGameBonusResult {
  syncSupplyRaidVisualsAndVp(draft, ruleset);
  evaluateSaveTheSuppliesDeed(draft, ruleset);

  const sr = ensureSupplyRaidData(draft, ruleset);
  const intactCount = sr.caches.filter((c) => c.intact).length;
  const destroyedCount = sr.caches.filter((c) => !c.intact).length;

  const southTotal = draft.vp.south + draft.deedsVp.south;
  const northTotal = draft.vp.north + draft.deedsVp.north;
  const activeDeeds = resolveSupplyRaidDeeds(draft, ruleset);
  if (southTotal > northTotal) {
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_victoryordeath", "south");
  } else if (northTotal > southTotal) {
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_victoryordeath", "north");
  }

  const summaryLines = [
    `Attacker (${draft.rosters[sr.attackerSide].name}): ${destroyedCount} Caches destroyed (+${destroyedCount} VP) + Enemy OoA`,
    `Defender (${draft.rosters[sr.defenderSide].name}): ${intactCount} Caches intact (+${intactCount * 2} VP) + Enemy OoA`,
  ];
  const cd = getScenarioCustomData(draft);
  cd.endOfGameBonusVp = { south: 0, north: 0 };
  cd.endOfGameSummaryLines = summaryLines;

  return { southBonus: 0, northBonus: 0, summaryLines };
}

function buildSupplyRaidLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, ruleset, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
      syncSupplyRaidVisualsAndVp(draft, ruleset);
    },

    onUnitMoveCommitted: ({ draft, ruleset, unitId }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      syncSupplyRaidVp(draft, ruleset);
    },

    onCombatSubAttackCommitted: ({
      draft,
      before,
      ruleset,
      attackerId,
      actionMode,
      isTrueAttack,
      unitDeltas,
      combatLogEntry,
    }) => {
      const sc = draft.scenarioState;
      if (!sc) return;
      const sr = ensureSupplyRaidData(draft, ruleset);
      const attackerProf = findProfileInState(draft, attackerId);
      if (!attackerProf) {
        syncSupplyRaidVp(draft, ruleset);
        return;
      }

      const attackerSide = attackerProf.side;
      const oppSide = oppositeSide(attackerSide);
      const unitLabel = `[${attackerProf.code}] ${attackerProf.name}`;
      const activeDeeds = resolveSupplyRaidDeeds(draft, ruleset);

      const weaponOrSpellLabel = combatLogEntry?.weaponOrSpellLabel ?? "";
      const isNonAttackSpell =
        actionMode === "spell" &&
        /raining blood|dispassionate gaze/i.test(weaponOrSpellLabel);
      const effectiveIsAttack =
        typeof isTrueAttack === "boolean"
          ? isTrueAttack
          : actionMode === "shoot" ||
            actionMode === "fight" ||
            actionMode === "free_strike" ||
            (actionMode === "spell" &&
              !isNonAttackSpell &&
              combatLogEntry?.actionOutcome !== "NO_ROLL");

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
              fallCausedOoA: Boolean(t.fallCausedOoA),
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
              directAttackOoA:
                d.addFlags.includes("ooa") &&
                !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
              fallCausedOoA:
                d.addFlags.includes("ooa") &&
                Boolean(
                  (d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly
                ),
            }))
      ).map((rec) => {
        const bt = before.units[rec.unitId];
        const at = draft.units[rec.unitId];
        return {
          ...rec,
          wasOoA: bt ? isUnitNonBlocking(bt, ruleset.statusFlags) : false,
          isNowOoA: at ? isUnitNonBlocking(at, ruleset.statusFlags) : true,
        };
      });

      // Stop Them! (Defender only): Defender takes enemy OoA while enemy base is fully or partially inside Defender's DZ
      if (attackerSide === sr.defenderSide) {
        const defDz = draft.deploymentZones.find(
          (d) => d.side === sr.defenderSide
        );
        if (defDz && defDz.points.length >= 3) {
          for (const tRec of targetRecords) {
            if (tRec.wasOoA) continue;
            const causedOoA =
              tRec.directAttackOoA || tRec.fallCausedOoA || tRec.isNowOoA;
            if (!causedOoA) continue;
            const targetProf = draft.rosters[oppSide].profiles.find(
              (p) => p.id === tRec.unitId
            );
            const beforePose = before.units[tRec.unitId];
            if (!targetProf || !beforePose) continue;
            const fp = {
              center: { x: beforePose.x, y: beforePose.y },
              rot: beforePose.rot,
              base: targetProf.base,
            };
            const overlapsDefDz =
              pointInPolygon(fp.center, defDz.points) ||
              areBaseAndPolygonOverlapping2D(fp, defDz.points, 0);
            if (overlapsDefDz) {
              claimGloriousDeedOnce(
                draft,
                ruleset,
                activeDeeds,
                "gd_stopthem",
                sr.defenderSide,
                { id: attackerId, label: unitLabel }
              );
              break;
            }
          }
        }
      }

      applyLawOfHellIfTriggered(
        draft,
        ruleset,
        attackerProf,
        effectiveIsAttack,
        targetRecords
      );
      syncSupplyRaidVp(draft, ruleset);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset, SUPPLY_RAID_SCENARIO);
      if (draft.scenarioState?.phase === "game_over" && draft.scenarioState.winner) {
        const wSide = draft.scenarioState.winner.side;
        if (wSide === "south" || wSide === "north") {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_victoryordeath",
            wSide
          );
        }
      }
    },

    onUnitMarkersOrFlagsChanged: ({ draft, before, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      syncSupplyRaidVp(draft, ruleset);
      const activeDeeds = resolveSupplyRaidDeeds(draft, ruleset);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset, SUPPLY_RAID_SCENARIO);
      if (draft.scenarioState?.phase === "game_over" && draft.scenarioState.winner) {
        const wSide = draft.scenarioState.winner.side;
        if (wSide === "south" || wSide === "north") {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_victoryordeath",
            wSide
          );
        }
      }
    },
  };
}

export function createSupplyRaidScenario(): RegisteredScenarioDescriptor {
  return {
    id: "supply_raid",
    name: "VII. Supply Raid",
    shortTitle: "Supply Raid",
    rulesSummaryLine:
      '4 Turns • Attacker (6+D3) vs Defender (6) • 6 Supply Caches • D3 Reinforcements • Special Infiltrators • 6 Deeds',
    summary:
      '4 Turns • No Man\'s Land or Decimated Ruins • Larger Warband is Attacker (6+D3 initial cap) vs Defender (6 initial cap); excess arrive via Turn-start D3 Reinforcements • Alternate placing 6 Supply Caches before deployment • Attacker destroys Caches with HEAVY Ranged or Melee Attacks (1 VP/destroyed, 2 VP/intact for Defender, 1 VP/enemy OoA) • 6 Deeds.',
    maxTurns: 4,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land", "decimated_ruins"],
    anchorObjectives: false,
    moraleEnabled: true,
    requiresPostDeploySecret: false,
    deferTableWipeUntilAfterReinforcements: true,
    requiresPreDeployMarkers: () => true,
    infiltratorMode: "special",
    infiltratorNormalBandInches: 6.0,

    ...buildSharedDescriptorMethods({
      moraleEnabled: true,
      getSpecialInfiltratorConstraints: buildSpecialInfiltratorConstraints,
      evaluateInfiltratorCandidate: (state, ruleset, profile, input) =>
        evaluateInfiltratorDeployment({
          state,
          ruleset,
          profile,
          x: input.x,
          y: input.y,
          z: input.z,
          rot: input.rot,
          infiltratorMode: "special",
          infiltratorBandInches: 6.0,
          useNormalFallback: input.useNormalFallback,
        }),
    }),

    onMatchInitialized: (draft, ruleset) => {
      // Strip any phantom objective tags/markers so only the 6 Supply Caches appear
      for (const piece of draft.terrain) {
        if (piece.objectiveId) {
          delete piece.objectiveId;
        }
      }
      draft.scenarioMarkers = draft.scenarioMarkers.filter(
        (m) => m.kind !== "objective"
      );
      const sr = ensureSupplyRaidData(draft, ruleset);
      // Re-sync roles from final rosters in case rosters were replaced
      const roles = determineSupplyRaidRoles(draft, ruleset);
      sr.attackerSide = roles.attackerSide;
      sr.defenderSide = roles.defenderSide;
      sr.rolesWereTied = roles.rolesWereTied;
      if (draft.scenarioState) {
        draft.scenarioState.activeDeedIds = resolveSupplyRaidDeeds(
          draft,
          ruleset
        ).map((d) => d.id);
      }
      syncSupplyRaidVisualsAndVp(draft, ruleset);
    },

    onDeploymentZonesSwapped: (draft, ruleset) => {
      const sr = ensureSupplyRaidData(draft, ruleset);
      const prevAtk = sr.attackerSide;
      sr.attackerSide = sr.defenderSide;
      sr.defenderSide = prevAtk;
      syncSupplyRaidVisualsAndVp(draft, ruleset);
    },

    initPreDeployMarkers: (draft, ruleset) => {
      const sr = ensureSupplyRaidData(draft, ruleset);
      sr.caches = [];
      syncSupplyRaidVisualsAndVp(draft, ruleset);
      return {
        totalToPlace: SUPPLY_RAID_TOTAL_CACHES,
        firstSide: sr.defenderSide,
        markerKindLabel: "Supply Cache",
      };
    },

    validatePreDeployMarkerPlacement: (state, ruleset, side, point) =>
      validateSupplyCachePlacement(state, ruleset, side, point),

    commitPreDeployMarkerPlacement: (draft, ruleset, side, point, z) => {
      const sr = ensureSupplyRaidData(draft, ruleset);
      const num = sr.caches.length + 1;
      const cache: SupplyCacheRecord = {
        id: `cache_${num}`,
        number: num,
        label: `Supply Cache ${num}`,
        x: roundCoord(point.x),
        y: roundCoord(point.y),
        z: roundCoord(z),
        radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES,
        placedBySide: side,
        intact: true,
        destroyedByUnitId: null,
        destroyedTurn: null,
      };
      sr.caches.push(cache);
      syncSupplyRaidVisualsAndVp(draft, ruleset);
      return { ok: true, markerId: cache.id, label: cache.label };
    },

    findAutoPreDeployMarkerPlacement: (state, ruleset, side) =>
      findAutoSupplyCachePlacement(state, ruleset, side),

    getPreDeployMarkerOverlayZone: (state, ruleset, side) => {
      const cached = getCachedSupplyCacheLegalZone(state, ruleset, side);
      return {
        legalZone: cached.legalZone,
        exclusionDiscs: cached.exclusionDiscs,
      };
    },

    clampPreDeployMarkerCursor: (state, ruleset, side, cursorWorld, opts) =>
      clampSupplyCacheCursor(state, ruleset, side, cursorWorld, opts),

    computeInitialDeploymentCaps: (draft, ruleset) => {
      const sr = ensureSupplyRaidData(draft, ruleset);
      const rng = nextDeterministicMatchRng(draft, "supply_raid_atk_cap");
      const rawD6 = rollD6WithRng(rng);
      const d3 = Math.ceil(rawD6 / 2);
      sr.attackerCapRollD3 = d3;
      const atkCap = 6 + d3;
      const defCap = SUPPLY_RAID_DEFENDER_INITIAL_CAP;
      const rollEntry: RollLogEntry = {
        id: `roll_sr_cap_t${draft.turn}_s${draft.rollLog.length + 1}`,
        timestamp: Date.now(),
        turn: draft.turn,
        mode: "action",
        actorLabel: `${draft.rosters[sr.attackerSide].name} (Attacker Initial Cap: 6 + D3 = ${atkCap})`,
        diceMod: 0,
        armourMod: 0,
        flatMod: 6,
        allDice: [{ value: rawD6, kept: true }],
        keptSum: d3,
        total: atkCap,
        outcome: "SUCCESS",
        outcomeLabel: `${atkCap} Models`,
      };
      return {
        south: sr.attackerSide === "south" ? atkCap : defCap,
        north: sr.attackerSide === "north" ? atkCap : defCap,
        rollEntries: [rollEntry],
      };
    },

    onTurnEnded: (draft, ruleset) => {
      syncSupplyRaidVisualsAndVp(draft, ruleset);
    },

    onMoralePassed: (draft, ruleset, side) => {
      const activeDeeds = resolveSupplyRaidDeeds(draft, ruleset);
      const leader = draft.rosters[side].profiles.find((p) => {
        const u = draft.units[p.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) return false;
        const tokens = collectUnitTraitTokens(
          p,
          ruleset.catalog,
          draft.rosters[side].faction
        );
        return (
          p.keywords.includes("LEADER") ||
          tokens.names.has("leader")
        );
      });
      claimGloriousDeedOnce(
        draft,
        ruleset,
        activeDeeds,
        "gd_holdyourground",
        side,
        leader ? { id: leader.id, label: `[${leader.code}] ${leader.name}` } : undefined
      );
    },

    onEarlyGameOver: (draft, ruleset) => {
      syncSupplyRaidVisualsAndVp(draft, ruleset);
      evaluateSaveTheSuppliesDeed(draft, ruleset);
    },

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveSupplyRaidDeeds(state, ruleset),

    evaluateObjectives: () => [],

    evaluateTurnEndScoring: () => evaluateSupplyRaidTurnScoring(),

    evaluateEndOfGameBonusVp: (draft, ruleset) =>
      evaluateSupplyRaidEndOfGameBonus(draft, ruleset),

    buildLifecycleHooks: () => buildSupplyRaidLifecycleHooks(),
  };
}

export const SUPPLY_RAID_SCENARIO: RegisteredScenarioDescriptor =
  createSupplyRaidScenario();
