import {
  computeLoS25D,
  computeTerrainPiecesCentroid,
  distance2D,
  distanceToPolygonEdges,
  evaluateTargetCover25D,
  getTerrainFloorAtPoint,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  mmToInches,
  pointInPolygon,
  polygonCentroid,
} from "../../../engine/geometry";
import type {
  BaseShape,
  BattlefieldArchetypeId,
  BoardConfig,
  DeploymentZone,
  MatchSymmetryMode,
  Point2D,
  RulesetConstants,
  ScenarioMarker,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  bboxesOverlap,
  computeMinPolygonInteriorCornerDeg,
  computePointsBBox,
  findNonBridgeDistinctPieceOverlaps,
  getEnemyDzDirectionForY,
  isDeepCentralNmlY,
  isPolygonGapBelow,
  isRuinPolygonAntiWedgeValid,
  minPolygonGap,
  polygonSignedArea,
  polygonsInteriorOverlap,
} from "./organicVariation";
import { validateAllPlankBridges } from "./terrainFeatures";
import { auditDeploymentZonePlayability } from "./dzPopulation";

/* ============================================================================
 * Public Generator & Audit Types
 * ========================================================================== */

export type ScenarioMapLayout =
  | "claim_no_mans_land"
  | "hunt_for_heroes"
  | "the_high_ground"
  | "from_below"
  | "fields_of_glory";

export interface GenerateBattlefieldOptions {
  board?: BoardConfig;
  archetype?: BattlefieldArchetypeId;
  symmetry?: MatchSymmetryMode | string;
  seed?: number | string;
  /** Default true for Scenario 1 (*Claim No Man's Land*, p. 79); false for free standalone maps. */
  anchorClaimNoMansLandObjectives?: boolean;
  /** Optional v1.1 Scenario terrain layout preset (backward-compatible default: `'claim_no_mans_land'`). */
  scenarioLayout?: ScenarioMapLayout;
  /** Populate North & South Deployment Zones with tactical ruins, earthworks & cover (default true; false for Scenarios IV & X). */
  allowDeploymentZoneTerrain?: boolean;
  maxAttempts?: number;
  ruleset: RulesetConstants;
}

export interface ArchetypeQuotaSummary {
  ruinedBuildingsCount: number;
  ruinedBuildingsEquiv: number;
  dangerousEquiv: number;
  difficultEquiv: number;
  landmarksEquiv: number;
  raisedGroundEquiv: number;
  smokeEquiv: number;
  trenchesEquiv: number;
  linearCoverEquiv: number;
  bridgesCount: number;
}

export interface BattlefieldAuditReport {
  passed: boolean;
  elapsedMs: number;
  attemptsUsed: number;
  solidOverlapClean: boolean;
  outerEdgeMarginClean: boolean;
  trenchStepClean: boolean;
  noBowlingAlleys: boolean;
  southProtectedDzSlots: number;
  northProtectedDzSlots: number;
  southBlindDzSlots: number;
  northBlindDzSlots: number;
  saint60mmReachableObjectives: number;
  expectedObjectives: number;
  saint60mmDistinctCrossingRoutes: number;
  hasInfantryShortcutGaps: boolean;
  quotasMet: boolean;
  quotas: ArchetypeQuotaSummary;
  failures: string[];
}

export interface GeneratedBattlefieldResult {
  seed: number;
  effectiveSubSeed: number;
  board: BoardConfig;
  archetype: BattlefieldArchetypeId;
  symmetry: MatchSymmetryMode;
  deploymentZones: DeploymentZone[];
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
  audit: BattlefieldAuditReport;
}

export function computeArchetypeQuotaSummary(
  terrain: readonly TerrainPiece[]
): ArchetypeQuotaSummary {
  const groups = new Map<string, TerrainPiece[]>();
  for (const piece of terrain) {
    const netTag = piece.tags.find((t) => t.startsWith("trench_net_"));
    const key = piece.compoundId ?? netTag ?? piece.id;
    const list = groups.get(key) ?? [];
    list.push(piece);
    groups.set(key, list);
  }

  const out: ArchetypeQuotaSummary = {
    ruinedBuildingsCount: 0,
    ruinedBuildingsEquiv: 0,
    dangerousEquiv: 0,
    difficultEquiv: 0,
    landmarksEquiv: 0,
    raisedGroundEquiv: 0,
    smokeEquiv: 0,
    trenchesEquiv: 0,
    linearCoverEquiv: 0,
    bridgesCount: 0,
  };

  for (const parts of groups.values()) {
    const allPts = parts.flatMap((p) => p.points);
    const bb = computePointsBBox(allPts);
    const boxSpan = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY);
    let maxChord = boxSpan;
    if (allPts.length <= 28) {
      for (let i = 0; i < allPts.length; i++) {
        for (let j = i + 1; j < allPts.length; j++) {
          const d = distance2D(allPts[i], allPts[j]);
          if (d > maxChord) maxChord = d;
        }
      }
    }
    const weight = maxChord > 8.0 + 1e-4 ? 2 : 1;

    const allTags = new Set(parts.flatMap((p) => p.tags));
    const allRoles = new Set(
      parts
        .map((p) => p.partRole)
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
    );
    const labelSample = (
      parts[0].compoundLabel ?? parts[0].label
    ).toLowerCase();

    if (allTags.has("courtyard_plaza") || allTags.has("open_plaza")) {
      continue;
    }

    if (allTags.has("bridge")) {
      out.bridgesCount += 1;
      out.raisedGroundEquiv += weight;
      continue;
    }

    const isCompoundGroup = parts.length > 1 || Boolean(parts[0].compoundId);
    const isWatercourseCrossing =
      allTags.has("watercourse_crossing") ||
      allTags.has("ford") ||
      allTags.has("footbridge");
    const isTrenchGroup = allTags.has("trench") || allRoles.has("trench_lane");

    const isRuinBuilding =
      !isWatercourseCrossing &&
      !isTrenchGroup &&
      (allTags.has("ruined_building") ||
        (!allTags.has("high_ground") &&
          (Boolean(parts[0].objectiveId) ||
            allTags.has("stitched_building") ||
            allTags.has("pillbox") ||
            (isCompoundGroup &&
              (labelSample.includes("ruin") ||
                labelSample.includes("tower") ||
                labelSample.includes("sanctum") ||
                labelSample.includes("basilica") ||
                labelSample.includes("factory") ||
                labelSample.includes("cloister") ||
                labelSample.includes("bunker") ||
                labelSample.includes("pillbox") ||
                labelSample.includes("chapel") ||
                labelSample.includes("storefront") ||
                labelSample.includes("bastion") ||
                labelSample.includes("corridor") ||
                labelSample.includes("flatiron") ||
                (allRoles.has("footprint") &&
                  (allRoles.has("wall") || allRoles.has("floor"))))))));

    if (isRuinBuilding) {
      out.ruinedBuildingsCount += 1;
      out.ruinedBuildingsEquiv += weight;
      continue;
    }

    if (isTrenchGroup) {
      let trenchArea = 0;
      for (const tp of parts) {
        if (tp.tags.includes("trench") || tp.partRole === "trench_lane") {
          trenchArea += Math.abs(polygonSignedArea(tp.points));
        }
      }
      const approxRunInches = trenchArea / 2.85;
      const trenchWeight =
        parts.length > 1 && approxRunInches > 0
          ? Math.max(
              weight,
              approxRunInches > 8.0 + 1e-4
                ? Math.max(2, Math.floor(approxRunInches / 7.5))
                : 1
            )
          : weight;
      out.trenchesEquiv += trenchWeight;
      if (allTags.has("raised_ground")) {
        out.raisedGroundEquiv += 1;
      }
      continue;
    }

    if (allTags.has("smoke") || allRoles.has("smoke")) {
      out.smokeEquiv += weight;
      continue;
    }

    if (allTags.has("landmark") || allRoles.has("landmark")) {
      out.landmarksEquiv += weight;
      continue;
    }

    if (allTags.has("raised_ground")) {
      out.raisedGroundEquiv += weight;
      continue;
    }

    if (allTags.has("dangerous")) {
      out.dangerousEquiv += weight;
      if (allTags.has("difficult")) {
        out.difficultEquiv += weight;
      }
      continue;
    }

    if (allRoles.has("cover") || allRoles.has("wall")) {
      out.linearCoverEquiv += weight;
      continue;
    }

    if (allTags.has("difficult")) {
      out.difficultEquiv += weight;
      continue;
    }

    if (allTags.has("cover")) {
      out.linearCoverEquiv += weight;
    }
  }

  return out;
}

/* ============================================================================
 * Directional Threat-Facing Alignment & 12" Per-DZ Staging Evaluators
 * ========================================================================== */

export interface DirectionalAlignmentEntry {
  groupId: string;
  label: string;
  prefabKind: string;
  centroid: Point2D;
  worldForward: Point2D;
  toEnemyDzDir: Point2D;
  dot: number;
  minRequiredDot: number;
  inCentralNml: boolean;
  passed: boolean;
}

function normalizeVec(x: number, y: number): Point2D | null {
  const len = Math.hypot(x, y);
  if (len < 1e-5) return null;
  return { x: x / len, y: y / len };
}

function computeSharedSeamForwardNormal(
  rearPts: readonly Point2D[],
  frontPts: readonly Point2D[]
): Point2D | null {
  const cRear = polygonCentroid(rearPts as Point2D[]);
  const cFront = polygonCentroid(frontPts as Point2D[]);
  const fallback = normalizeVec(cFront.x - cRear.x, cFront.y - cRear.y);

  let bestEdgeVec: Point2D | null = null;
  let bestLen = 0;
  for (let i = 0; i < frontPts.length; i++) {
    const a = frontPts[i];
    const b = frontPts[(i + 1) % frontPts.length];
    const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    if (distanceToPolygonEdges(mid, rearPts as Point2D[]) <= 0.06) {
      const len = distance2D(a, b);
      if (len > bestLen) {
        bestLen = len;
        bestEdgeVec = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      }
    }
  }
  if (!bestEdgeVec) return fallback;
  const n1 = { x: -bestEdgeVec.y, y: bestEdgeVec.x };
  const n2 = { x: bestEdgeVec.y, y: -bestEdgeVec.x };
  if (!fallback) return n1;
  return n1.x * fallback.x + n1.y * fallback.y >= 0 ? n1 : n2;
}

function computeLongestEdgeOutwardNormal(pts: readonly Point2D[]): Point2D | null {
  if (pts.length < 3) return null;
  const isCCW = polygonSignedArea(pts) >= 0;
  let bestLen = 0;
  let bestNormal: Point2D | null = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = distance2D(a, b);
    if (len > bestLen) {
      bestLen = len;
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      bestNormal = isCCW ? { x: uy, y: -ux } : { x: -uy, y: ux };
    }
  }
  return bestNormal;
}

function computePrincipalSpanAxis(pts: readonly Point2D[]): Point2D | null {
  if (pts.length < 3) return null;
  let sumLen = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = distance2D(a, b);
    cx += (a.x + b.x) * 0.5 * len;
    cy += (a.y + b.y) * 0.5 * len;
    sumLen += len;
  }
  if (sumLen < 1e-5) return null;
  cx /= sumLen;
  cy /= sumLen;

  let covXX = 0;
  let covXY = 0;
  let covYY = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = distance2D(a, b);
    const ax = a.x - cx;
    const ay = a.y - cy;
    const bx = b.x - cx;
    const by = b.y - cy;
    covXX += (len / 3) * (ax * ax + ax * bx + bx * bx);
    covYY += (len / 3) * (ay * ay + ay * by + by * by);
    covXY += (len / 6) * (2 * ax * ay + ax * by + bx * ay + 2 * bx * by);
  }
  const theta = 0.5 * Math.atan2(2 * covXY, covXX - covYY);
  return { x: Math.cos(theta), y: Math.sin(theta) };
}

/**
 * Geometrically evaluates two-zone threat-facing alignment across all directional prefabs
 * (`artillery_berm`, `rocky_plateau`, `supply_strongpoint`, `crescent_sandbags`, `bunker_armoured`,
 * linear sandbags/walls/tank traps/barbed wire, hilltop parapets/L-walls) and `trench_parapet`s.
 */
export function evaluateDirectionalTerrainAlignment(
  terrain: readonly TerrainPiece[],
  board: BoardConfig,
  dzDepth: number
): DirectionalAlignmentEntry[] {
  const entries: DirectionalAlignmentEntry[] = [];
  const trenchPolys = terrain.filter((p) => p.tags.includes("trench"));

  const groups = new Map<string, TerrainPiece[]>();
  for (const p of terrain) {
    if (p.tags.includes("trench_parapet")) {
      groups.set(p.id, [p]);
      continue;
    }
    const key = p.compoundId ?? p.id;
    const arr = groups.get(key) ?? [];
    arr.push(p);
    groups.set(key, arr);
  }

  for (const [groupId, parts] of groups.entries()) {
    const allTags = new Set(parts.flatMap((p) => p.tags));
    const label = parts[0].compoundLabel ?? parts[0].label;
    const centroid = computeTerrainPiecesCentroid(parts);
    const toEnemyDzDir = getEnemyDzDirectionForY(centroid.y, board.height);
    const within5OfDz =
      centroid.y <= dzDepth + 5.0 ||
      centroid.y >= board.height - dzDepth - 5.0;
    const inCentralNml = !within5OfDz && isDeepCentralNmlY(centroid.y, board.height);
    const minRequiredDot = inCentralNml ? 0.55 : 0.82;

    let worldForward: Point2D | null = null;
    let prefabKind = "";

    if (allTags.has("trench_parapet")) {
      prefabKind = "trench_parapet";
      const pts = parts[0].points;
      const axis = computePrincipalSpanAxis(pts);
      if (axis) {
        const n1 = { x: -axis.y, y: axis.x };
        const n2 = { x: axis.y, y: -axis.x };
        let adjTrench: TerrainPiece | null = null;
        let bestGap = Number.POSITIVE_INFINITY;
        for (const tp of trenchPolys) {
          const g = minPolygonGap(pts, tp.points);
          if (g < bestGap) {
            bestGap = g;
            adjTrench = tp;
          }
        }
        if (adjTrench && bestGap <= 0.25) {
          const probe1 = {
            x: centroid.x - n1.x * 0.45,
            y: centroid.y - n1.y * 0.45,
          };
          const probe2 = {
            x: centroid.x - n2.x * 0.45,
            y: centroid.y - n2.y * 0.45,
          };
          const d1 = pointInPolygon(probe1, adjTrench.points)
            ? 0
            : distanceToPolygonEdges(probe1, adjTrench.points);
          const d2 = pointInPolygon(probe2, adjTrench.points)
            ? 0
            : distanceToPolygonEdges(probe2, adjTrench.points);
          worldForward = d1 <= d2 ? n1 : n2;
        }
      }
    } else if (
      allTags.has("prefab_earthwork_artillery_berm") ||
      label.toLowerCase().includes("artillery earthwork berm") ||
      label.toLowerCase().includes("artillery berm")
    ) {
      prefabKind = "earthwork_artillery_berm";
      const ramp = parts.find(
        (p) =>
          p.tags.includes("ramp") ||
          p.tags.includes("slope") ||
          p.floorZ < 2.2
      );
      const crest = parts.find((p) => p.floorZ >= 2.5);
      if (ramp && crest) {
        worldForward = computeSharedSeamForwardNormal(ramp.points, crest.points);
      }
    } else if (
      allTags.has("prefab_rocky_plateau") ||
      label.toLowerCase().includes("rocky plateau")
    ) {
      const rear = parts.find(
        (p) => p.tags.includes("rear_approach") || p.floorZ < 2.5
      );
      const crest = parts.find((p) => p.floorZ >= 3.0);
      if (rear && crest) {
        prefabKind = "rocky_plateau";
        worldForward = computeSharedSeamForwardNormal(rear.points, crest.points);
      }
    } else if (
      allTags.has("prefab_cover_supply_strongpoint") ||
      label.toLowerCase().includes("supply strongpoint")
    ) {
      prefabKind = "cover_supply_strongpoint";
      const wall =
        parts.find((p) => p.partRole === "wall" || p.floorZ >= 1.4) ?? parts[0];
      worldForward = computeLongestEdgeOutwardNormal(wall.points);
    } else if (
      allTags.has("prefab_cover_crescent_sandbags") ||
      label.toLowerCase().includes("crescent sandbag")
    ) {
      prefabKind = "cover_crescent_sandbags";
      const pts = parts[0].points;
      let bestDist = 0;
      let wingMid: Point2D | null = null;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const d = distance2D(pts[i], pts[j]);
          if (d > bestDist) {
            bestDist = d;
            wingMid = {
              x: (pts[i].x + pts[j].x) * 0.5,
              y: (pts[i].y + pts[j].y) * 0.5,
            };
          }
        }
      }
      if (wingMid) {
        worldForward = normalizeVec(
          centroid.x - wingMid.x,
          centroid.y - wingMid.y
        );
      }
    } else if (
      allTags.has("prefab_bunker_armoured") &&
      !parts[0].objectiveId
    ) {
      prefabKind = "bunker_armoured";
      const door = parts.find((p) => p.partRole === "doorway");
      const fp = parts.find((p) => p.partRole === "footprint") ?? parts[0];
      if (door) {
        const dc = polygonCentroid(door.points);
        const fc = polygonCentroid(fp.points);
        worldForward = normalizeVec(fc.x - dc.x, fc.y - dc.y);
      }
    } else if (
      allTags.has("prefab_sandbag_barricade") ||
      allTags.has("prefab_ruined_stone_wall") ||
      allTags.has("prefab_high_curtain_wall") ||
      allTags.has("prefab_cover_tank_traps") ||
      allTags.has("prefab_barbed_wire_roll") ||
      (allTags.has("hilltop_child") && label.toLowerCase().includes("parapet"))
    ) {
      prefabKind = allTags.has("prefab_cover_tank_traps")
        ? "cover_tank_traps"
        : allTags.has("prefab_barbed_wire_roll")
        ? "barbed_wire_roll"
        : "linear_barricade";
      const axis = computePrincipalSpanAxis(parts[0].points);
      if (axis) {
        const n1 = { x: -axis.y, y: axis.x };
        const n2 = { x: axis.y, y: -axis.x };
        worldForward =
          n1.x * toEnemyDzDir.x + n1.y * toEnemyDzDir.y >= 0 ? n1 : n2;
      }
    } else if (
      allTags.has("hilltop_child") &&
      label.toLowerCase().includes("l-wall")
    ) {
      prefabKind = "hilltop_l_wall";
      worldForward = computeLongestEdgeOutwardNormal(parts[0].points);
    }

    if (!worldForward || !prefabKind) continue;
    const dot = Number(
      (
        worldForward.x * toEnemyDzDir.x +
        worldForward.y * toEnemyDzDir.y
      ).toFixed(4)
    );
    entries.push({
      groupId,
      label,
      prefabKind,
      centroid,
      worldForward,
      toEnemyDzDir,
      dot,
      minRequiredDot,
      inCentralNml,
      passed: dot >= minRequiredDot - 1e-3,
    });
  }

  return entries;
}

export interface DzStagingSummary {
  southStagingCount: number;
  northStagingCount: number;
  southDeployableRatio: number;
  northDeployableRatio: number;
}

/**
 * Counts independent non-hazardous, non-trench staging pieces inside South and North DZs
 * alongside each DZ's deployable area ratio (`>= 0.75` required).
 */
export function evaluatePerDzStagingAndDeployability(
  terrain: readonly TerrainPiece[],
  board: BoardConfig,
  dzDepth: number
): DzStagingSummary {
  const dzArea = Math.max(1, board.width * dzDepth);
  let southBlockedArea = 0;
  let northBlockedArea = 0;

  const groups = new Map<string, TerrainPiece[]>();
  for (const p of terrain) {
    if (p.tags.includes("smoke")) continue;
    const isSolidNonDeployable =
      p.tags.includes("impassable") ||
      isNonStandableBarrierPiece(p) ||
      (p.floorZ > 1.05 &&
        !p.tags.includes("slope") &&
        !p.tags.includes("ramp") &&
        !p.tags.includes("rear_approach") &&
        !p.tags.includes("ladder"));
    if (isSolidNonDeployable) {
      const c = polygonCentroid(p.points);
      const area = Math.abs(polygonSignedArea(p.points));
      if (c.y < dzDepth) southBlockedArea += area;
      else if (c.y > board.height - dzDepth) northBlockedArea += area;
    }

    if (
      p.tags.includes("trench") ||
      p.tags.includes("trench_parapet") ||
      p.tags.includes("hilltop_child") ||
      p.tags.includes("watercourse") ||
      p.tags.includes("watercourse_crossing") ||
      p.tags.includes("bridge")
    ) {
      continue;
    }
    const key = p.compoundId ?? p.id;
    const arr = groups.get(key) ?? [];
    arr.push(p);
    groups.set(key, arr);
  }

  let southStagingCount = 0;
  let northStagingCount = 0;

  for (const parts of groups.values()) {
    if (parts.some((p) => p.tags.includes("dangerous") || Boolean(p.objectiveId))) {
      continue;
    }
    const hasStagingCoverOrBlock = parts.some(
      (p) =>
        p.tags.includes("cover") ||
        p.blockingZ >= 0.8 ||
        p.floorZ >= 1.0
    );
    if (!hasStagingCoverOrBlock) continue;

    const bb = computePointsBBox(parts.flatMap((p) => p.points));
    const c = computeTerrainPiecesCentroid(parts);
    if (c.y <= dzDepth - 0.35 && bb.maxY <= dzDepth + 0.35) {
      southStagingCount += 1;
    } else if (
      c.y >= board.height - dzDepth + 0.35 &&
      bb.minY >= board.height - dzDepth - 0.35
    ) {
      northStagingCount += 1;
    }
  }

  return {
    southStagingCount,
    northStagingCount,
    southDeployableRatio: Math.max(0, 1 - southBlockedArea / dzArea),
    northDeployableRatio: Math.max(0, 1 - northBlockedArea / dzArea),
  };
}

/* ============================================================================
 * Engine-Verified Golden Rules Audit (< 50ms)
 * ========================================================================== */

export function check60mmSaintAdvanceLanes(
  board: BoardConfig,
  dzDepth: number,
  terrain: readonly TerrainPiece[],
  objectiveIds: readonly string[]
): {
  reachableObjectives: number;
  distinctCrossingRoutes: number;
  hasInfantryShortcutGaps: boolean;
} {
  const step = 0.6;
  const r60 = mmToInches(60) * 0.5; // ~1.1811"
  const base60: BaseShape = { kind: "round", mm: 60 };
  const cols = Math.floor(board.width / step) + 1;
  const rows = Math.floor(board.height / step) + 1;

  const blockingPieces = terrain.filter((p) => {
    if (p.tags.includes("smoke")) return false;
    if (p.undersideZ !== undefined && p.undersideZ >= 3.0 - 1e-4) return false;
    if (p.tags.includes("impassable")) return true;
    if (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) return true;
    if (
      p.floorZ > 1.0 + 1e-4 &&
      !p.tags.includes("trench") &&
      !p.tags.includes("trench_wall") &&
      !p.tags.includes("slope") &&
      !p.tags.includes("ladder")
    ) {
      return true;
    }
    return false;
  });

  const blockerBBoxes = blockingPieces.map((p) => ({
    piece: p,
    bb: computePointsBBox(p.points),
  }));

  const passable = new Uint8Array(cols * rows);
  const rInnerMin = Math.max(0, Math.ceil((r60 - 1e-3) / step));
  const rInnerMax = Math.min(rows - 1, Math.floor((board.height - r60 + 1e-3) / step));
  const cInnerMin = Math.max(0, Math.ceil((r60 - 1e-3) / step));
  const cInnerMax = Math.min(cols - 1, Math.floor((board.width - r60 + 1e-3) / step));
  for (let r = rInnerMin; r <= rInnerMax; r++) {
    const rowOff = r * cols;
    for (let c = cInnerMin; c <= cInnerMax; c++) {
      passable[rowOff + c] = 1;
    }
  }
  for (let i = 0; i < blockerBBoxes.length; i++) {
    const { piece, bb } = blockerBBoxes[i];
    const c0 = Math.max(cInnerMin, Math.ceil((bb.minX - r60) / step));
    const c1 = Math.min(cInnerMax, Math.floor((bb.maxX + r60) / step));
    const r0 = Math.max(rInnerMin, Math.ceil((bb.minY - r60) / step));
    const r1 = Math.min(rInnerMax, Math.floor((bb.maxY + r60) / step));
    for (let r = r0; r <= r1; r++) {
      const y = r * step;
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c++) {
        const idx = rowOff + c;
        if (!passable[idx]) continue;
        const x = c * step;
        const pt = { x, y };
        const insideBBox =
          x >= bb.minX && x <= bb.maxX && y >= bb.minY && y <= bb.maxY;
        if (
          (insideBBox && pointInPolygon(pt, piece.points)) ||
          distanceToPolygonEdges(pt, piece.points) < r60 - 1e-3
        ) {
          passable[idx] = 0;
        }
      }
    }
  }

  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const;

  const runBfs = (
    masked: Uint8Array | null
  ): { visited: Uint8Array; northGoalIdx: number; parent: Int32Array } => {
    const visited = new Uint8Array(cols * rows);
    const parent = new Int32Array(cols * rows).fill(-1);
    const queue = new Int32Array(cols * rows);
    let head = 0;
    let tail = 0;

    const maxSouthRow = Math.min(
      rows - 1,
      Math.floor(Math.max(r60 + 0.5, dzDepth - r60) / step)
    );
    for (let r = 0; r <= maxSouthRow; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        if (passable[idx] && (!masked || !masked[idx])) {
          visited[idx] = 1;
          queue[tail++] = idx;
        }
      }
    }

    const minNorthRow = Math.max(
      0,
      Math.ceil((board.height - dzDepth + r60) / step)
    );
    let northGoalIdx = -1;

    while (head < tail) {
      const cur = queue[head++];
      const cr = Math.floor(cur / cols);
      const cc = cur % cols;
      if (cr >= minNorthRow && northGoalIdx < 0) {
        northGoalIdx = cur;
      }
      for (const [dr, dc] of dirs) {
        const nr = cr + dr;
        const nc = cc + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nIdx = nr * cols + nc;
        if (visited[nIdx] || !passable[nIdx] || (masked && masked[nIdx])) {
          continue;
        }
        visited[nIdx] = 1;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }

    return { visited, northGoalIdx, parent };
  };

  const firstPass = runBfs(null);
  let distinctCrossingRoutes = 0;
  if (firstPass.northGoalIdx >= 0) {
    distinctCrossingRoutes = 1;
    const mask = new Uint8Array(cols * rows);
    const maskRadiusCells = Math.ceil(2.6 / step);
    const minBandRow = Math.ceil((dzDepth + 2.5) / step);
    const maxBandRow = Math.floor((board.height - dzDepth - 2.5) / step);

    let trace = firstPass.northGoalIdx;
    while (trace >= 0) {
      const tr = Math.floor(trace / cols);
      const tc = trace % cols;
      if (tr >= minBandRow && tr <= maxBandRow) {
        for (let rr = tr - maskRadiusCells; rr <= tr + maskRadiusCells; rr++) {
          if (rr < 0 || rr >= rows) continue;
          for (
            let cc = tc - maskRadiusCells;
            cc <= tc + maskRadiusCells;
            cc++
          ) {
            if (cc < 0 || cc >= cols) continue;
            mask[rr * cols + cc] = 1;
          }
        }
      }
      trace = firstPass.parent[trace];
    }

    const secondPass = runBfs(mask);
    if (secondPass.northGoalIdx >= 0) {
      distinctCrossingRoutes = 2;
    }
  }

  let reachableObjectives = 0;
  for (const objId of objectiveIds) {
    const objPieces = terrain.filter((p) => p.objectiveId === objId);
    if (objPieces.length === 0) continue;
    const objSupportPieces = objPieces.filter(
      (p) =>
        p.partRole === "footprint" ||
        p.partRole === "floor" ||
        p.partRole === "ladder"
    );
    const evalObjPieces =
      objSupportPieces.length > 0 ? objSupportPieces : objPieces;
    const repPieceId = evalObjPieces[0].id;
    const bb = computePointsBBox(evalObjPieces.flatMap((p) => p.points));
    // Any round disc with >50% area inside `objPieces` MUST have its center inside `bb`!
    const cMin = Math.max(0, Math.ceil(bb.minX / step));
    const cMax = Math.min(cols - 1, Math.floor(bb.maxX / step));
    const rMin = Math.max(0, Math.ceil(bb.minY / step));
    const rMax = Math.min(rows - 1, Math.floor(bb.maxY / step));

    let reached = false;
    // Check center cell first for instant O(1) hit before scanning bbox grid
    const midC = Math.max(0, Math.min(cols - 1, Math.round(((bb.minX + bb.maxX) * 0.5) / step)));
    const midR = Math.max(0, Math.min(rows - 1, Math.round(((bb.minY + bb.maxY) * 0.5) / step)));
    if (firstPass.visited[midR * cols + midC]) {
      const center = { x: midC * step, y: midR * step };
      const z = getTerrainFloorAtPoint(center, evalObjPieces, "impassable");
      if (
        isBaseOnOrInUnifiedTerrain(
          { center, rot: 0, base: base60 },
          z,
          repPieceId,
          evalObjPieces,
          0.5
        )
      ) {
        reached = true;
      }
    }
    for (let r = rMin; r <= rMax && !reached; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const idx = r * cols + c;
        if (!firstPass.visited[idx]) continue;
        const center = { x: c * step, y: r * step };
        const z = getTerrainFloorAtPoint(center, evalObjPieces, "impassable");
        if (
          isBaseOnOrInUnifiedTerrain(
            { center, rot: 0, base: base60 },
            z,
            repPieceId,
            evalObjPieces,
            0.5
          )
        ) {
          reached = true;
          break;
        }
      }
    }
    if (reached) {
      reachableObjectives += 1;
    }
  }

  const hasDoorwayOrCatwalkGap = terrain.some(
    (p) =>
      p.partRole === "doorway" ||
      p.tags.includes("aperture_door_ground") ||
      p.tags.includes("catwalk_narrow") ||
      p.tags.includes("infantry_squeeze_pillar")
  );
  let hasTightGap = hasDoorwayOrCatwalkGap;
  if (!hasTightGap) {
    for (let i = 0; i < blockerBBoxes.length && !hasTightGap; i++) {
      const entryA = blockerBBoxes[i];
      for (let j = i + 1; j < blockerBBoxes.length; j++) {
        const entryB = blockerBBoxes[j];
        const a = entryA.piece;
        const b = entryB.piece;
        if (a.compoundId && a.compoundId === b.compoundId) continue;
        if (!bboxesOverlap(entryA.bb, entryB.bb, 2.35)) continue;
        const g = minPolygonGap(a.points, b.points, entryA.bb, entryB.bb);
        if (g >= 0.85 && g <= 2.32) {
          hasTightGap = true;
          break;
        }
      }
    }
  }

  return {
    reachableObjectives,
    distinctCrossingRoutes,
    hasInfantryShortcutGaps: hasTightGap,
  };
}

export function makeAuditDummyProfile(
  id: string,
  side: Side,
  mm: number,
  height: number
): UnitProfile {
  return {
    id,
    code: id.toUpperCase(),
    name: id,
    unitType: "Trooper",
    side,
    base: { kind: "round", mm },
    silhouetteHeight: height,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
  };
}

export function makeAuditDummyState(
  x: number,
  y: number,
  z: number,
  side: Side
): UnitState {
  return {
    x,
    y,
    z,
    rot: side === "south" ? 0 : 180,
    markers: {},
    flags: [],
  };
}

export function countDzStagingSlotsForSide(
  side: Side,
  board: BoardConfig,
  dzDepth: number,
  terrain: TerrainPiece[],
  losTerrain: TerrainPiece[],
  ruleset: RulesetConstants
): { protectedSlots: number; blindSlots: number } {
  const oppSide: Side = side === "south" ? "north" : "south";
  const oppY =
    oppSide === "south"
      ? Math.max(1.2, dzDepth - 0.9)
      : Math.min(board.height - 1.2, board.height - dzDepth + 0.9);
  const oppObservers: { profile: UnitProfile; state: UnitState }[] = [];
  const obsStep = Math.max(7.5, (board.width - 6.0) / 4);
  for (let ox = 3.0; ox <= board.width - 3.0 + 1e-4; ox += obsStep) {
    const oz = getTerrainFloorAtPoint({ x: ox, y: oppY }, terrain, "impassable");
    oppObservers.push({
      profile: makeAuditDummyProfile(`e_${ox}`, oppSide, 32, 1.5),
      state: makeAuditDummyState(ox, oppY, oz, oppSide),
    });
  }

  const baseSchedule = [60, 50, 40, 40, 32, 32, 32, 32, 32, 32];
  const yRows =
    side === "south"
      ? [dzDepth - 1.4, Math.max(1.4, dzDepth * 0.5), 1.45]
      : [
          board.height - dzDepth + 1.4,
          Math.min(board.height - 1.4, board.height - dzDepth * 0.5),
          board.height - 1.45,
        ];

  const testProf32 = makeAuditDummyProfile(`st_${side}`, side, 32, 1.5);
  const losBBoxes = losTerrain.map((piece) => ({
    piece,
    bb: computePointsBBox(piece.points),
  }));
  const solidPointObstacles = terrain
    .filter(
      (t) =>
        !t.tags.includes("smoke") &&
        (t.tags.includes("impassable") || t.blockingZ > 1.0)
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  const solidDiscObstacles = terrain
    .filter(
      (t) =>
        !t.tags.includes("smoke") &&
        (t.tags.includes("impassable") ||
          (isNonStandableBarrierPiece(t) && t.blockingZ > 1.0))
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));

  const candidateCells: {
    pt: Point2D;
    blind: boolean;
    protected: boolean;
  }[] = [];

  for (const cy of yRows) {
    if (candidateCells.length >= 11) break;
    for (let cx = 2.0; cx <= board.width - 2.0 + 1e-4; cx += 2.6) {
      if (candidateCells.length >= 11) break;
      const pt = { x: cx, y: cy };
      const hitsSolidPoint = solidPointObstacles.some(
        ({ piece: t, bb }) =>
          cx >= bb.minX &&
          cx <= bb.maxX &&
          cy >= bb.minY &&
          cy <= bb.maxY &&
          pointInPolygon(pt, t.points)
      );
      if (hitsSolidPoint) continue;

      const cz = getTerrainFloorAtPoint(pt, terrain, "impassable");
      const candState = makeAuditDummyState(cx, cy, cz, side);
      const localCoverTerrain: TerrainPiece[] = [];
      for (let i = 0; i < losBBoxes.length; i++) {
        const { piece: t, bb } = losBBoxes[i];
        if (t.tags.includes("smoke") || !t.tags.includes("cover")) continue;
        if (
          cx + 1.1 >= bb.minX &&
          cx - 1.1 <= bb.maxX &&
          cy + 1.1 >= bb.minY &&
          cy - 1.1 <= bb.maxY
        ) {
          localCoverTerrain.push(t);
        }
      }

      let allBlocked = true;
      let allProtected = true;
      for (const obs of oppObservers) {
        const minRayX = Math.min(obs.state.x, cx) - 0.75;
        const maxRayX = Math.max(obs.state.x, cx) + 0.75;
        const rdx = cx - obs.state.x;
        const rdy = cy - obs.state.y;
        const rInvLen = 1 / Math.max(1e-6, Math.hypot(rdx, rdy));
        const rnx = -rdy * rInvLen;
        const rny = rdx * rInvLen;
        const absNx = Math.abs(rnx);
        const absNy = Math.abs(rny);

        const rayTerrain: TerrainPiece[] = [];
        for (let i = 0; i < losBBoxes.length; i++) {
          const { piece, bb } = losBBoxes[i];
          if (bb.maxX < minRayX || bb.minX > maxRayX) continue;
          const bx = (bb.minX + bb.maxX) * 0.5;
          const by = (bb.minY + bb.maxY) * 0.5;
          const hw = (bb.maxX - bb.minX) * 0.5 + 0.72;
          const hh = (bb.maxY - bb.minY) * 0.5 + 0.72;
          if (
            Math.abs((bx - obs.state.x) * rnx + (by - obs.state.y) * rny) <=
            hw * absNx + hh * absNy
          ) {
            rayTerrain.push(piece);
          }
        }
        const los = computeLoS25D({
          observerProfile: obs.profile,
          observerState: obs.state,
          targetProfile: testProf32,
          targetState: candState,
          terrain: rayTerrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        });
        if (los.status !== "BLOCKED") {
          allBlocked = false;
          if (localCoverTerrain.length === 0) {
            allProtected = false;
            break;
          }
          const cov = evaluateTargetCover25D({
            observerProfile: obs.profile,
            observerState: obs.state,
            targetProfile: testProf32,
            targetState: candState,
            terrain: localCoverTerrain,
            statusFlags: ruleset.statusFlags,
            los,
          });
          if (!cov.hasCover) {
            allProtected = false;
            break;
          }
        }
      }

      if (allBlocked || allProtected) {
        candidateCells.push({
          pt,
          blind: allBlocked,
          protected: allProtected,
        });
      }
    }
  }

  candidateCells.sort((a, b) => Number(b.blind) - Number(a.blind));

  const placed: { center: Point2D; radius: number; blind: boolean }[] = [];
  for (const mm of baseSchedule) {
    const r = mmToInches(mm) * 0.5;
    for (const cell of candidateCells) {
      const overlapsExisting = placed.some(
        (ex) => distance2D(ex.center, cell.pt) < ex.radius + r + 0.05
      );
      if (overlapsExisting) continue;
      const hitsSolidDisc = solidDiscObstacles.some(
        ({ piece: t, bb }) =>
          cell.pt.x >= bb.minX - r &&
          cell.pt.x <= bb.maxX + r &&
          cell.pt.y >= bb.minY - r &&
          cell.pt.y <= bb.maxY + r &&
          (pointInPolygon(cell.pt, t.points) ||
            distanceToPolygonEdges(cell.pt, t.points) < r - 0.02)
      );
      if (hitsSolidDisc) continue;

      placed.push({ center: cell.pt, radius: r, blind: cell.blind });
      break;
    }
  }

  return {
    protectedSlots: placed.length,
    blindSlots: placed.filter((p) => p.blind).length,
  };
}

export function auditBattlefieldGoldenRules(input: {
  board: BoardConfig;
  archetype: BattlefieldArchetypeId;
  terrain: TerrainPiece[];
  deploymentZones: DeploymentZone[];
  ruleset: RulesetConstants;
  expectedObjectives?: number;
  scenarioLayout?: ScenarioMapLayout;
  allowDeploymentZoneTerrain?: boolean;
  dzDepthOverride?: number;
  elapsedMs?: number;
  attemptsUsed?: number;
}): BattlefieldAuditReport {
  const { board, archetype, terrain, ruleset } = input;
  const scenarioLayout: ScenarioMapLayout =
    input.scenarioLayout ?? "claim_no_mans_land";
  const allowDzTerrain = input.allowDeploymentZoneTerrain ?? true;
  const expectedObjectives = input.expectedObjectives ?? 5;
  const dzDepth = input.dzDepthOverride ?? (board.height - 24) / 2;
  const failures: string[] = [];

  // 1. Strict Zero Inter-Piece Polygon Overlap + >=1.5" Outer Edge Clearance + NML Smoke Bounds
  const distinctOverlaps = findNonBridgeDistinctPieceOverlaps(terrain);
  const solidOverlapClean = distinctOverlaps.length === 0;
  let outerEdgeMarginClean = true;
  let smokeInNmlClean = true;

  for (const p of terrain) {
    const isEdgeButtressed = p.tags.includes("edge_buttressed_sector");
    const isEdgeToEdgeChannel =
      p.tags.includes("trench") || p.tags.includes("watercourse");
    if (isEdgeButtressed) {
      for (const pt of p.points) {
        if (
          pt.x < -1e-2 ||
          pt.x > board.width + 1e-2 ||
          pt.y < -1e-2 ||
          pt.y > board.height + 1e-2
        ) {
          outerEdgeMarginClean = false;
          break;
        }
      }
    } else if (isEdgeToEdgeChannel) {
      for (const pt of p.points) {
        if (
          pt.x < -1e-2 ||
          pt.x > board.width + 1e-2 ||
          pt.y < 1.5 - 1e-2 ||
          pt.y > board.height - 1.5 + 1e-2
        ) {
          outerEdgeMarginClean = false;
          break;
        }
      }
    } else {
      for (const pt of p.points) {
        if (
          pt.x < 1.5 - 1e-2 ||
          pt.x > board.width - 1.5 + 1e-2 ||
          pt.y < 1.5 - 1e-2 ||
          pt.y > board.height - 1.5 + 1e-2
        ) {
          outerEdgeMarginClean = false;
          break;
        }
      }
    }
    if (p.tags.includes("smoke")) {
      for (const pt of p.points) {
        if (
          pt.y < dzDepth + 2.0 - 1e-2 ||
          pt.y > board.height - dzDepth - 2.0 + 1e-2
        ) {
          smokeInNmlClean = false;
          break;
        }
      }
    }
  }

  // 1B. Strict Zero Self-Bridges (every elevated bridge must link two distinct structures/compounds)
  const elevatedStructures = terrain
    .filter(
      (p) =>
        p.floorZ >= 2.4 &&
        !p.tags.includes("bridge") &&
        !p.tags.includes("impassable") &&
        !isNonStandableBarrierPiece(p)
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  const bridgeFloors = terrain.filter(
    (p) => p.tags.includes("bridge") && p.partRole === "floor"
  );
  const nonBridgeEntries = terrain
    .filter((p) => !p.tags.includes("bridge") && !p.tags.includes("smoke"))
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  let selfBridgesCount = 0;
  let wallPiercingBridgesCount = 0;
  for (const br of bridgeFloors) {
    const brBB = computePointsBBox(br.points);
    const linkedStructs = new Set<string>();
    const linkedObjectives = new Set<string>();
    for (const { piece: st, bb: stBB } of elevatedStructures) {
      if (
        isPolygonGapBelow(br.points, st.points, 0.35 + 1e-4, brBB, stBB)
      ) {
        linkedStructs.add(st.compoundId ?? st.id);
        if (st.objectiveId) linkedObjectives.add(st.objectiveId);
      }
    }
    if (
      linkedStructs.size < 2 ||
      (linkedObjectives.size === 1 && linkedStructs.size < 2)
    ) {
      selfBridgesCount += 1;
    }

    // Verify 0 wall intersections (blockingZ > br.floorZ + 0.05") and 0 interior courtyard crossings
    let pierced = false;
    for (const { piece: ex, bb: exBB } of nonBridgeEntries) {
      if (!bboxesOverlap(brBB, exBB, -1e-4)) continue;
      if (!polygonsInteriorOverlap(br.points, ex.points, brBB, exBB)) continue;
      if (
        ex.blockingZ > br.floorZ + 0.05 ||
        ex.floorZ > br.floorZ + 0.05 ||
        ex.partRole === "ladder" ||
        ex.tags.includes("ladder")
      ) {
        pierced = true;
        break;
      }
    }
    if (!pierced && br.points.length >= 4) {
      // Midpoint of bridge span must sit strictly outside every linked endpoint compound footprint
      const midX =
        br.points.reduce((acc, p) => acc + p.x, 0) / br.points.length;
      const midY =
        br.points.reduce((acc, p) => acc + p.y, 0) / br.points.length;
      const midPt = { x: midX, y: midY };
      for (const { piece: ex, bb: exBB } of nonBridgeEntries) {
        const key = ex.compoundId ?? ex.id;
        if (!linkedStructs.has(key)) continue;
        if (
          midX >= exBB.minX &&
          midX <= exBB.maxX &&
          midY >= exBB.minY &&
          midY <= exBB.maxY &&
          pointInPolygon(midPt, ex.points)
        ) {
          pierced = true;
          break;
        }
      }
    }
    if (pierced) {
      wallPiercingBridgesCount += 1;
    }
  }
  if (selfBridgesCount > 0) {
    failures.push(
      `Detected ${selfBridgesCount} self-bridging or unanchored elevated bridge(s).`
    );
  }
  if (wallPiercingBridgesCount > 0) {
    failures.push(
      `Detected ${wallPiercingBridgesCount} wall-piercing or courtyard-crossing elevated bridge(s).`
    );
  }
  const plankChecks = validateAllPlankBridges(terrain);
  const invalidPlanks = plankChecks.filter((entry) => !entry.result.valid);
  if (invalidPlanks.length > 0) {
    failures.push(
      `Detected ${invalidPlanks.length} plank bridge(s) failing Two-Anchor Span Check (${invalidPlanks[0].piece.label}: ${invalidPlanks[0].result.reason}).`
    );
  }
  if (!solidOverlapClean) {
    failures.push(
      `Detected ${distinctOverlaps.length} overlapping non-bridge terrain polygon pair(s).`
    );
  }
  if (!outerEdgeMarginClean) {
    failures.push(
      'Non-trench terrain encroaches within < 1.5" of outer table edge.'
    );
  }
  if (!smokeInNmlClean) {
    failures.push(
      'Thick Smoke Bank encroaches outside No Man\'s Land sightline band.'
    );
  }

  // 2. Trench-to-bank step <= 3.0"
  let trenchStepClean = true;
  const trenchLanes = terrain
    .filter((p) => p.tags.includes("trench"))
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  const raisedBanks = terrain
    .filter(
      (p) =>
        p.floorZ > 0.5 &&
        (p.partRole === "bank" || p.tags.includes("trench_wall"))
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  for (const { piece: lane, bb: laneBB } of trenchLanes) {
    for (const { piece: bank, bb: bankBB } of raisedBanks) {
      if (bank.floorZ - lane.floorZ <= 3.0 + 1e-3) continue;
      if (isPolygonGapBelow(lane.points, bank.points, 0.25 + 1e-4, laneBB, bankBB)) {
        trenchStepClean = false;
        break;
      }
    }
    if (!trenchStepClean) break;
  }
  if (!trenchStepClean) {
    failures.push(
      'Trench-to-bank elevation step exceeds 3.0" Open Trench Wall limit.'
    );
  }

  // 3. DZ Blind-Staging & Anti-Bowling-Alley Audit via computeLoS25D (Golden Rule #3, p. 29)
  // Pre-filter to LoS-relevant pieces (skipping 0"/0" flat footprints & breach markers) for 2x faster raycasting
  const losTerrain = terrain.filter(
    (p) =>
      p.tags.includes("smoke") ||
      p.blockingZ > 0.05 ||
      Math.abs(p.floorZ) > 0.05 ||
      p.undersideZ !== undefined
  );
  const losEntries = losTerrain.map((piece) => ({
    piece,
    bb: computePointsBBox(piece.points),
  }));
  const obsSouth32 = makeAuditDummyProfile("obs_s", "south", 32, 1.5);
  const obsNorth32 = makeAuditDummyProfile("obs_n", "north", 32, 1.5);

  let openCoastToCoastColumns = 0;
  for (let x = 2.0; x <= board.width - 2.0 + 1e-4; x += 2.0) {
    const sPos = makeAuditDummyState(
      x,
      Math.max(1.2, dzDepth - 1.0),
      0,
      "south"
    );
    const nPos = makeAuditDummyState(
      x,
      Math.min(board.height - 1.2, board.height - dzDepth + 1.0),
      0,
      "north"
    );
    const colTerrain: TerrainPiece[] = [];
    for (let i = 0; i < losEntries.length; i++) {
      const { piece, bb } = losEntries[i];
      if (x + 0.75 >= bb.minX && x - 0.75 <= bb.maxX) {
        colTerrain.push(piece);
      }
    }
    const los = computeLoS25D({
      observerProfile: obsSouth32,
      observerState: sPos,
      targetProfile: obsNorth32,
      targetState: nPos,
      terrain: colTerrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
    });
    if (los.status === "CLEAR") {
      const localNorthCov: TerrainPiece[] = [];
      for (let i = 0; i < losEntries.length; i++) {
        const { piece: t, bb } = losEntries[i];
        if (t.tags.includes("smoke") || !t.tags.includes("cover")) continue;
        if (
          x + 1.1 >= bb.minX &&
          x - 1.1 <= bb.maxX &&
          nPos.y + 1.1 >= bb.minY &&
          nPos.y - 1.1 <= bb.maxY
        ) {
          localNorthCov.push(t);
        }
      }
      const covN =
        localNorthCov.length > 0 &&
        evaluateTargetCover25D({
          observerProfile: obsSouth32,
          observerState: sPos,
          targetProfile: obsNorth32,
          targetState: nPos,
          terrain: localNorthCov,
          statusFlags: ruleset.statusFlags,
        }).hasCover;
      const localSouthCov: TerrainPiece[] = [];
      if (!covN) {
        for (let i = 0; i < losEntries.length; i++) {
          const { piece: t, bb } = losEntries[i];
          if (t.tags.includes("smoke") || !t.tags.includes("cover")) continue;
          if (
            x + 1.1 >= bb.minX &&
            x - 1.1 <= bb.maxX &&
            sPos.y + 1.1 >= bb.minY &&
            sPos.y - 1.1 <= bb.maxY
          ) {
            localSouthCov.push(t);
          }
        }
      }
      const covS =
        !covN &&
        localSouthCov.length > 0 &&
        evaluateTargetCover25D({
          observerProfile: obsNorth32,
          observerState: nPos,
          targetProfile: obsSouth32,
          targetState: sPos,
          terrain: localSouthCov,
          statusFlags: ruleset.statusFlags,
        }).hasCover;
      if (!covN && !covS) {
        openCoastToCoastColumns += 1;
      }
    }
  }
  const noBowlingAlleys = openCoastToCoastColumns === 0;
  if (!noBowlingAlleys) {
    failures.push(
      `Found ${openCoastToCoastColumns} raw coast-to-coast 0" DZ-to-DZ bowling alley column(s).`
    );
  }

  const southDzAudit = countDzStagingSlotsForSide(
    "south",
    board,
    dzDepth,
    terrain,
    losTerrain,
    ruleset
  );
  const northDzAudit = countDzStagingSlotsForSide(
    "north",
    board,
    dzDepth,
    terrain,
    losTerrain,
    ruleset
  );
  if (southDzAudit.protectedSlots < 8 || northDzAudit.protectedSlots < 8) {
    failures.push(
      `Insufficient DZ staging protection (South=${southDzAudit.protectedSlots}, North=${northDzAudit.protectedSlots}, need >= 8).`
    );
  }

  // 4. 60mm Saint / Anchorite Advance Lanes & Objective Reachability (Golden Rule #4, p. 29)
  const objectiveIds = Array.from(
    new Set(
      terrain
        .map((p) => p.objectiveId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const bfsAudit = check60mmSaintAdvanceLanes(
    board,
    dzDepth,
    terrain,
    objectiveIds
  );
  if (bfsAudit.reachableObjectives < expectedObjectives) {
    failures.push(
      `60mm ground model only reaches ${bfsAudit.reachableObjectives}/${expectedObjectives} Objective buildings.`
    );
  }
  if (bfsAudit.distinctCrossingRoutes < 2) {
    failures.push(
      `60mm ground model only has ${bfsAudit.distinctCrossingRoutes}/2 distinct DZ-to-DZ advance routes.`
    );
  }

  // 5. Archetype Quotas & Pass-A Playability Guardrails (Rulebook pp. 19, 29-32)
  const quotas = computeArchetypeQuotaSummary(terrain);
  let quotasMet = true;

  // 5A. 36x36 Smoke Cap (<= 3 on 36x36, <= 5 on 48x48)
  const smokePiecesCount = terrain.filter((p) => p.tags.includes("smoke")).length;
  const maxAllowedSmoke = board.width < 44 ? 3 : 5;
  if (smokePiecesCount > maxAllowedSmoke) {
    failures.push(
      `Smoke cloud count (${smokePiecesCount}) exceeds board cap (${maxAllowedSmoke}).`
    );
  }

  // 5B. DZ Cleanliness (0 dangerous terrain, 0 ruined buildings/legacy giant dugouts in DZs; sunken Open trenches allowed)
  const dangerousEntries = terrain
    .filter((p) => p.tags.includes("dangerous"))
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  for (const { piece, bb } of dangerousEntries) {
    if (bb.minY < dzDepth + 0.5 - 1e-2 || bb.maxY > board.height - dzDepth - 0.5 + 1e-2) {
      failures.push(`Dangerous terrain "${piece.label}" encroached into Deployment Zone.`);
      break;
    }
  }

  // 5C. >= 1.8" Objective Ground Entrance Hazard Buffer
  const objectiveGroundEntrances = terrain
    .filter(
      (p) =>
        Boolean(p.objectiveId) &&
        (p.partRole === "breach" ||
          p.partRole === "doorway" ||
          p.tags.includes("aperture_breach_both") ||
          p.tags.includes("aperture_door_ground") ||
          ((p.partRole === "ladder" || p.tags.includes("ladder")) &&
            p.floorZ <= 0.55))
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  for (const dEnt of dangerousEntries) {
    let entranceViolated = false;
    for (const oEnt of objectiveGroundEntrances) {
      if (!bboxesOverlap(dEnt.bb, oEnt.bb, 1.82)) continue;
      if (isPolygonGapBelow(dEnt.piece.points, oEnt.piece.points, 1.8 - 1e-3, dEnt.bb, oEnt.bb)) {
        failures.push(
          `Dangerous terrain "${dEnt.piece.label}" sits within < 1.8" of Objective entrance "${oEnt.piece.label}".`
        );
        entranceViolated = true;
        break;
      }
    }
    if (entranceViolated) break;
  }

  // 5D. Two-Zone Threat-Facing Directional Alignment
  const dirReport = evaluateDirectionalTerrainAlignment(terrain, board, dzDepth);
  const badDirectional = dirReport.filter((e) => !e.passed);
  if (badDirectional.length > 0) {
    failures.push(
      `Directional terrain misaligned (${badDirectional[0].label}: dot=${badDirectional[0].dot} < ${badDirectional[0].minRequiredDot}).`
    );
  }

  // 5E. Anti-Wedge Ruin Guard (>= 75° interior corners & >= 2.4" footprint width; Objective buildings outside DZs; DZ buildings allowed when allowDeploymentZoneTerrain !== false)
  for (const p of terrain) {
    const isRuinSurface =
      (p.partRole === "footprint" || p.partRole === "floor") &&
      !p.tags.includes("bridge") &&
      !p.tags.includes("watercourse_crossing") &&
      !p.tags.includes("ford") &&
      !p.tags.includes("footbridge") &&
      !p.tags.includes("raised_ground") &&
      !p.tags.includes("landmark") &&
      !p.tags.includes("high_ground") &&
      Boolean(p.compoundId || p.objectiveId);
    if (!isRuinSurface) continue;
    const bb = computePointsBBox(p.points);
    const isAllowedDzRuin =
      allowDzTerrain &&
      !p.objectiveId &&
      (p.tags.includes("dz_terrain") || p.tags.includes("dz_ruin"));
    if (
      !isAllowedDzRuin &&
      (bb.minY < dzDepth - 1e-2 || bb.maxY > board.height - dzDepth + 1e-2)
    ) {
      failures.push(`Ruin building part "${p.label}" encroached into Deployment Zone.`);
      break;
    }
    const minCorner = computeMinPolygonInteriorCornerDeg(p.points);
    if (minCorner < 75 - 0.15) {
      failures.push(
        `Ruin polygon "${p.label}" has acute wedge corner (${minCorner.toFixed(1)}° < 75°).`
      );
      break;
    }
    if (
      p.partRole === "footprint" &&
      !isRuinPolygonAntiWedgeValid(p.points, {
        minCornerDeg: 74.85,
        minWidthInches: 2.4,
      })
    ) {
      failures.push(`Ruin footprint "${p.label}" violates >= 2.4" minimum interior width.`);
      break;
    }
  }

  // 5E2. Deployment Zone Playability & allowDeploymentZoneTerrain enforcement
  if (!allowDzTerrain) {
    for (const p of terrain) {
      if (p.tags.includes("trench") || p.tags.includes("trench_parapet")) {
        continue;
      }
      const bb = computePointsBBox(p.points);
      if (bb.minY < dzDepth - 1e-2 || bb.maxY > board.height - dzDepth + 1e-2) {
        failures.push(
          `Terrain "${p.label}" encroached into Deployment Zone while allowDeploymentZoneTerrain is false.`
        );
        break;
      }
    }
  } else {
    const dzPlay = auditDeploymentZonePlayability(terrain, board, dzDepth);
    if (dzPlay.south.walkableRatio < 0.6 || dzPlay.north.walkableRatio < 0.6) {
      failures.push(
        `DZ walkable area below 60% (South=${(dzPlay.south.walkableRatio * 100).toFixed(1)}%, North=${(dzPlay.north.walkableRatio * 100).toFixed(1)}%).`
      );
    }
    if (
      dzPlay.south.rearEdgeClearRatio < 0.5 ||
      dzPlay.north.rearEdgeClearRatio < 0.5
    ) {
      failures.push(
        `DZ rear-edge clearance below 50% (South=${(dzPlay.south.rearEdgeClearRatio * 100).toFixed(1)}%, North=${(dzPlay.north.rearEdgeClearRatio * 100).toFixed(1)}%).`
      );
    }
    if (
      dzPlay.south.independentExitLanes < 2 ||
      dzPlay.north.independentExitLanes < 2
    ) {
      failures.push(
        `DZ independent >=3.0" exit lanes below 2 (South=${dzPlay.south.independentExitLanes}, North=${dzPlay.north.independentExitLanes}).`
      );
    }
  }

  // 5F. 12" Per-DZ Staging Minimums (>= 2 non-hazardous staging pieces in BOTH North & South 12" DZs, >= 75% deployable)
  if (dzDepth >= 10 && allowDzTerrain) {
    const dzStaging = evaluatePerDzStagingAndDeployability(terrain, board, dzDepth);
    if (dzStaging.southStagingCount < 2 || dzStaging.northStagingCount < 2) {
      failures.push(
        `Insufficient 12" DZ staging pieces (South=${dzStaging.southStagingCount}, North=${dzStaging.northStagingCount}, need >= 2 each).`
      );
    }
    if (
      dzStaging.southDeployableRatio < 0.75 ||
      dzStaging.northDeployableRatio < 0.75
    ) {
      failures.push(
        `12" DZ deployable ratio below 75% (South=${(dzStaging.southDeployableRatio * 100).toFixed(1)}%, North=${(dzStaging.northDeployableRatio * 100).toFixed(1)}%).`
      );
    }
  }

  // 5G. Anti-Clumped NML Trenches on no_mans_land & decimated_ruins
  if (
    (archetype === "no_mans_land" || archetype === "decimated_ruins") &&
    scenarioLayout !== "the_high_ground" &&
    scenarioLayout !== "from_below" &&
    expectedObjectives >= 5
  ) {
    const nmlTrenchNets = new Map<string, TerrainPiece[]>();
    for (const p of terrain) {
      if (!p.tags.includes("trench")) continue;
      const netTag = p.tags.find((t) => t.startsWith("trench_net_")) ?? p.id;
      const arr = nmlTrenchNets.get(netTag) ?? [];
      arr.push(p);
      nmlTrenchNets.set(netTag, arr);
    }
    const nmlCentroids = [...nmlTrenchNets.values()].map((pts) =>
      computeTerrainPiecesCentroid(pts)
    );
    const minNmlTrenches =
      archetype === "no_mans_land"
        ? board.width >= 44
          ? 3
          : 2
        : board.width >= 44
        ? 2
        : 1;
    if (nmlCentroids.length < minNmlTrenches) {
      quotasMet = false;
      failures.push(
        `Expected >= ${minNmlTrenches} standalone NML trenches on ${archetype}, got ${nmlCentroids.length}.`
      );
    }
    if (nmlCentroids.length >= 2) {
      const hasSouth = nmlCentroids.some((c) => c.y < board.height * 0.5);
      const hasNorth = nmlCentroids.some((c) => c.y > board.height * 0.5);
      if (!hasSouth || !hasNorth) {
        failures.push(
          `Standalone NML trenches failed North/South NML split (centroids=${JSON.stringify(nmlCentroids)}).`
        );
      }
      for (let i = 0; i < nmlCentroids.length; i++) {
        for (let j = i + 1; j < nmlCentroids.length; j++) {
          const sep = distance2D(nmlCentroids[i], nmlCentroids[j]);
          if (sep < 8.0 - 1e-2) {
            failures.push(
              `Standalone NML trenches clumped within ${sep.toFixed(2)}" (< 8.0").`
            );
          }
        }
      }
    }
  }

  if (scenarioLayout === "from_below") {
    const ichorPits = terrain.filter((p) => p.tags.includes("ichor_pit"));
    if (ichorPits.length !== 3) {
      failures.push(`From Below requires 3 Ichor Pits, found ${ichorPits.length}.`);
    } else {
      for (const pit of ichorPits) {
        const pitBB = computePointsBBox(pit.points);
        for (const other of terrain) {
          if (other.id === pit.id) continue;
          const oBB = computePointsBBox(other.points);
          if (isPolygonGapBelow(pit.points, other.points, 1.0 - 1e-2, pitBB, oBB)) {
            failures.push(
              `Terrain "${other.label}" violates >= 1.0" clearance around Ichor Pit "${pit.label}".`
            );
            break;
          }
        }
      }
    }
  } else if (scenarioLayout === "the_high_ground") {
    const objGroups = new Map<string, TerrainPiece[]>();
    for (const p of terrain) {
      if (!p.objectiveId) continue;
      const arr = objGroups.get(p.objectiveId) ?? [];
      arr.push(p);
      objGroups.set(p.objectiveId, arr);
    }
    if (objGroups.size !== 5) {
      failures.push(
        `The High Ground requires 5 High Ground Objectives, found ${objGroups.size}.`
      );
    }
  }

  if (archetype === "no_mans_land") {
    const reqRuins =
      scenarioLayout === "the_high_ground" || scenarioLayout === "from_below"
        ? 0
        : scenarioLayout === "hunt_for_heroes"
        ? 3
        : expectedObjectives >= 5
        ? 5
        : 2;
    if (
      quotas.ruinedBuildingsCount < reqRuins ||
      quotas.dangerousEquiv < 2 ||
      quotas.difficultEquiv < 2 ||
      quotas.landmarksEquiv < 2 ||
      quotas.raisedGroundEquiv < 2 ||
      quotas.smokeEquiv < 2 ||
      quotas.trenchesEquiv < (scenarioLayout === "from_below" ? 1 : 2)
    ) {
      quotasMet = false;
      failures.push(`No Man's Land quotas unmet: ${JSON.stringify(quotas)}`);
    }
  } else if (archetype === "decimated_ruins") {
    const reqUrbanTrenchEquiv =
      scenarioLayout === "from_below" || scenarioLayout === "the_high_ground"
        ? 0
        : board.width >= 44
        ? 2
        : 1;
    const reqUrbanRuins =
      scenarioLayout === "from_below" ? 2 : 6;
    const reqUrbanBridges =
      scenarioLayout === "the_high_ground" || scenarioLayout === "from_below"
        ? 0
        : 2;
    if (
      quotas.ruinedBuildingsCount < reqUrbanRuins ||
      quotas.bridgesCount < reqUrbanBridges ||
      quotas.difficultEquiv < 2 ||
      quotas.linearCoverEquiv < 2 ||
      quotas.smokeEquiv < 1 ||
      quotas.trenchesEquiv < reqUrbanTrenchEquiv
    ) {
      quotasMet = false;
      failures.push(`Decimated Ruins quotas unmet: ${JSON.stringify(quotas)}`);
    }
  } else if (archetype === "trench_lines") {
    const sunkenTrenches = terrain.filter(
      (t) => t.tags.includes("trench") && t.floorZ < -0.5
    );
    const minTx =
      sunkenTrenches.length > 0
        ? Math.min(...sunkenTrenches.flatMap((t) => t.points.map((p) => p.x)))
        : 999;
    const maxTx =
      sunkenTrenches.length > 0
        ? Math.max(...sunkenTrenches.flatMap((t) => t.points.map((p) => p.x)))
        : -999;
    const hasCrossNmlSap = sunkenTrenches.some((t) =>
      t.tags.includes("communication_sap")
    );
    const distinctNmlBranches = new Set(
      sunkenTrenches.flatMap((t) =>
        t.tags.filter((tag) => tag.startsWith("nml_branch_"))
      )
    );
    const hasSouthDzFrontline = sunkenTrenches.some(
      (t) => polygonCentroid(t.points).y < dzDepth - 0.5
    );
    const hasNorthDzFrontline = sunkenTrenches.some(
      (t) => polygonCentroid(t.points).y > board.height - dzDepth + 0.5
    );
    const needFullConnectedNetwork = scenarioLayout !== "from_below";
    if (
      quotas.trenchesEquiv < (needFullConnectedNetwork ? 4 : 2) ||
      (needFullConnectedNetwork &&
        (minTx > 0.05 ||
          maxTx < board.width - 0.05 ||
          !hasCrossNmlSap ||
          distinctNmlBranches.size < 2 ||
          !hasSouthDzFrontline ||
          !hasNorthDzFrontline)) ||
      quotas.dangerousEquiv < 2 ||
      quotas.difficultEquiv < 2 ||
      quotas.smokeEquiv < 2 ||
      quotas.landmarksEquiv < 2
    ) {
      quotasMet = false;
      failures.push(`Trench Lines quotas unmet: ${JSON.stringify(quotas)}`);
    }
  }

  return {
    passed: failures.length === 0,
    elapsedMs: input.elapsedMs ?? 0,
    attemptsUsed: input.attemptsUsed ?? 1,
    solidOverlapClean,
    outerEdgeMarginClean,
    trenchStepClean,
    noBowlingAlleys,
    southProtectedDzSlots: southDzAudit.protectedSlots,
    northProtectedDzSlots: northDzAudit.protectedSlots,
    southBlindDzSlots: southDzAudit.blindSlots,
    northBlindDzSlots: northDzAudit.blindSlots,
    saint60mmReachableObjectives: bfsAudit.reachableObjectives,
    expectedObjectives,
    saint60mmDistinctCrossingRoutes: bfsAudit.distinctCrossingRoutes,
    hasInfantryShortcutGaps: bfsAudit.hasInfantryShortcutGaps,
    quotasMet,
    quotas,
    failures,
  };
}
