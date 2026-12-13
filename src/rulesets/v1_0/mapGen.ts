import {
  computeLoS25D,
  distanceToPolygonEdges,
  evaluateTargetCover25D,
  getTerrainFloorAtPoint,
  isBaseOnOrInUnifiedTerrain,
  isNonStandableBarrierPiece,
  localToWorld,
  mmToInches,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../../engine/geometry";
import type {
  BaseShape,
  BattlefieldArchetypeId,
  BoardConfig,
  DeploymentZone,
  MatchSymmetryMode,
  Point2D,
  RulesetConstants,
  ScenarioMarker,
  TerrainPiece,
} from "../../engine/types";
import {
  rectPts,
} from "./terrainPrefabs";
import {
  CENTRAL_SANCTUM_180_PREFAB,
  CENTRAL_OBJECTIVE_TEMPLATES_180,
  OUTER_OBJECTIVE_CANDIDATE_PREFABS_36,
  OUTER_OBJECTIVE_CANDIDATE_PREFABS_48,
} from "./mapgen/objectiveFloorplans";
import {
  normalizeSymmetryMode,
  type BBox2D,
  computePointsBBox,
  computeConvexHull2D,
  segmentsIntersectInclusive,
  isPolygonGapBelow,
  type PlacedFootprintEnvelope,
  type PrefabSpawnContext,
  findPrefabDef,
  buildPrefabPieces,
  registerPlacedGroup,
  shuffleInPlace,
  tryPlaceSymmetryAwarePrefab,
  scatterViaPoissonFreeSpace,
  createMulberry32,
  hashSeedInput,
  registerCustomPrefabResolver,
} from "./mapgen/organicVariation";
import {
  type GenerateBattlefieldOptions,
  type BattlefieldAuditReport,
  type GeneratedBattlefieldResult,
  computeArchetypeQuotaSummary,
  makeAuditDummyProfile,
  makeAuditDummyState,
  countDzStagingSlotsForSide,
  auditBattlefieldGoldenRules,
} from "./mapgen/goldenRulesAudit";
import {
  KITBASH_CRUCIFORM_180_PREFAB,
  KITBASH_MULTI_WING_PREFAB_IDS_BELFRY,
  KITBASH_MULTI_WING_PREFAB_IDS_STANDARD,
  applyCompoundRuinBattleDamage,
  buildSubtleOffAxisRotationTries,
  resolveKitbashPrefabById,
} from "./mapgen/kitbashRuins";
import {
  placeBridgePartnerUrbanStructure,
  placeInfantrySqueezeShortcuts,
  placeTacticalSatelliteClusters,
  populateStackedHilltopFeatures,
  snapBridgesBetweenElevatedStructures,
  tryBuildMeanderingWatercourse,
} from "./mapgen/terrainFeatures";
import {
  buildConnectedFrontlineTrenchNetwork,
  placeBentChevronEntrenchments,
} from "./mapgen/trenchNetwork";

registerCustomPrefabResolver(resolveKitbashPrefabById);

export * from "./mapgen/objectiveFloorplans";
export * from "./mapgen/organicVariation";
export * from "./mapgen/goldenRulesAudit";
export * from "./mapgen/kitbashRuins";
export * from "./mapgen/terrainFeatures";
export * from "./mapgen/trenchNetwork";

/* ============================================================================
 * Procedural Objective Building Selector, Macro-Topologies & Poisson Scatter
 * ========================================================================== */

function isOuterObjectiveCandidateValid(input: {
  pieces: readonly TerrainPiece[];
  markerPos: Point2D;
  isWestFlank: boolean;
  isSouthHalf: boolean;
  board: BoardConfig;
  dzDepth: number;
  existingEnvelopes: readonly PlacedFootprintEnvelope[];
}): boolean {
  const { pieces, markerPos, isWestFlank, isSouthHalf, board, existingEnvelopes } =
    input;
  const allPts = pieces.flatMap((p) => p.points);
  const bb = computePointsBBox(allPts);

  // 1. Preserve >= 2.72" outer 60mm flank corridor & >= 1.25" inner clearance toward center
  if (isWestFlank) {
    if (bb.minX < 2.72 || bb.maxX > board.width * 0.5 - 1.15) return false;
  } else {
    if (bb.maxX > board.width - 2.72 || bb.minX < board.width * 0.5 + 1.15) {
      return false;
    }
  }
  if (bb.minY < 2.2 || bb.maxY > board.height - 2.2) return false;
  if (isSouthHalf && bb.maxY > board.height * 0.5 - 2.2) return false;
  if (!isSouthHalf && bb.minY < board.height * 0.5 + 2.2) return false;

  // 2. Fast O(1) envelope separation check BEFORE base-disc sampling (>=2.5" between Objective Ruins so 60mm Saints pass freely between them!)
  const candHull = computeConvexHull2D(allPts);
  for (const ex of existingEnvelopes) {
    if (isPolygonGapBelow(candHull, ex.hull, 2.45, bb, ex.bbox)) {
      return false;
    }
  }

  // 3. White-cross Objective coordinate must be solidly covered (>50% for a 32mm base) & not buried inside an impassable pillar
  const hitsImpassableAtCross = pieces.some(
    (p) => p.tags.includes("impassable") && pointInPolygon(markerPos, p.points)
  );
  if (hitsImpassableAtCross) return false;

  const supportPieces = pieces.filter(
    (p) => p.partRole === "footprint" || p.partRole === "floor"
  );
  const footprintPieces = supportPieces.length > 0 ? supportPieces : pieces;

  const covers32mm = isBaseOnOrInUnifiedTerrain(
    { center: markerPos, rot: 0, base: { kind: "round", mm: 32 } },
    0,
    footprintPieces[0].id,
    footprintPieces,
    0.5
  );
  if (!covers32mm) return false;

  // 4. Fast 9-point probe verifying a non-climbing 60mm (2.36") ground model overlaps >50% of the 0" footprint
  const r60 = mmToInches(60) * 0.5;
  const base60: BaseShape = { kind: "round", mm: 60 };
  const solidGroundParts = pieces.filter(
    (p) =>
      (p.undersideZ === undefined || p.undersideZ < 3.0 - 1e-4) &&
      (p.tags.includes("impassable") ||
        (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) ||
        (p.floorZ > 1.0 + 1e-4 && !p.tags.includes("ladder")))
  );
  const cx = (bb.minX + bb.maxX) * 0.5;
  const cy = (bb.minY + bb.maxY) * 0.5;
  const probePts: Point2D[] = [
    { x: cx, y: cy },
    markerPos,
    { x: cx - 1.2, y: cy },
    { x: cx + 1.2, y: cy },
    { x: cx, y: cy - 1.1 },
    { x: cx, y: cy + 1.1 },
    { x: bb.minX + 1.25, y: cy },
    { x: bb.maxX - 1.25, y: cy },
    { x: cx, y: isSouthHalf ? bb.minY + 1.25 : bb.maxY - 1.25 },
  ];
  const entryDirs: readonly Point2D[] = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
    { x: 0.7071, y: 0.7071 },
    { x: -0.7071, y: 0.7071 },
    { x: 0.7071, y: -0.7071 },
    { x: -0.7071, y: -0.7071 },
  ];
  const isPtBlockedFor60mm = (p: Point2D): boolean => {
    if (
      p.x < r60 + 0.05 ||
      p.x > board.width - r60 - 0.05 ||
      p.y < r60 + 0.05 ||
      p.y > board.height - r60 - 0.05
    ) {
      return true;
    }
    return solidGroundParts.some(
      (sp) =>
        pointInPolygon(p, sp.points) ||
        distanceToPolygonEdges(p, sp.points) < r60 + 0.18
    );
  };

  let has60mmGroundSpot = false;
  for (const pt of probePts) {
    if (isPtBlockedFor60mm(pt)) continue;
    if (
      !isBaseOnOrInUnifiedTerrain(
        { center: pt, rot: 0, base: base60 },
        0,
        footprintPieces[0].id,
        footprintPieces,
        0.5
      )
    ) {
      continue;
    }
    // Verify a 60mm (2.36") ground base can actually walk IN from open ground outside the building (0.6" step matches BFS grid & never skips 0.45" walls)!
    const hasWalkInBreach = entryDirs.some((dir) => {
      for (const dist of [0.6, 1.2, 1.8, 2.4, 3.1, 3.9, 4.7]) {
        if (
          isPtBlockedFor60mm({
            x: pt.x + dir.x * dist,
            y: pt.y + dir.y * dist,
          })
        ) {
          return false;
        }
      }
      return true;
    });
    if (hasWalkInBreach) {
      has60mmGroundSpot = true;
      break;
    }
  }
  return has60mmGroundSpot;
}

function instantiatePrefabDefPieces(
  ctx: PrefabSpawnContext,
  prefab: ReturnType<typeof findPrefabDef>,
  opts: {
    center: Point2D;
    rotDeg: number;
    label?: string;
    objectiveId?: string;
    compoundIdOverride?: string;
    enforceCenter180Board?: BoardConfig;
  }
): TerrainPiece[] {
  const rot = normalizeDegrees(opts.rotDeg);
  const instanceIdx = ++ctx.seq;
  const baseName =
    opts.label?.trim() || `${prefab.shortLabel} ${instanceIdx}`;
  const isCompound = prefab.isCompound || prefab.parts.length > 1;
  const compoundId = isCompound
    ? opts.compoundIdOverride ?? `cmp_gen_${instanceIdx}`
    : undefined;

  const pieces: TerrainPiece[] = prefab.parts.map((part, pIdx) => {
    const worldPts = part.localPoints.map((lp) => {
      const wp = localToWorld(lp, opts.center, rot);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    const tagSet = new Set<string>([
      ...part.tags,
      ...(opts.objectiveId ? ["objective", "indestructible"] : []),
    ]);
    return {
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label: isCompound ? `${baseName} • ${part.label}` : baseName,
      presetId: part.presetId,
      floorZ: roundCoord(part.floorZ),
      blockingZ: roundCoord(part.blockingZ),
      ...(part.undersideZ !== undefined
        ? { undersideZ: roundCoord(part.undersideZ) }
        : {}),
      tags: [...tagSet],
      locked: false,
      points: worldPts,
      ...(compoundId ? { compoundId, compoundLabel: baseName } : {}),
      partRole: part.partRole,
      ...(opts.objectiveId ? { objectiveId: opts.objectiveId } : {}),
    };
  });

  if (opts.enforceCenter180Board) {
    const W = opts.enforceCenter180Board.width;
    const H = opts.enforceCenter180Board.height;
    // Eliminate any 0.01" tie-break drift between 180°-paired parts after off-axis rotation
    const paired = new Set<number>();
    for (let i = 0; i < pieces.length; i++) {
      if (paired.has(i)) continue;
      const pA = pieces[i];
      const cA = polygonCentroid(pA.points);
      const targetCx = W - cA.x;
      const targetCy = H - cA.y;
      if (Math.hypot(cA.x - targetCx, cA.y - targetCy) < 0.08) {
        // Self-symmetric central part (e.g. courtyard footprint or central rubble): snap opposite vertices
        const n = pA.points.length;
        if (n % 2 === 0) {
          const half = n / 2;
          for (let k = 0; k < half; k++) {
            pA.points[k + half] = {
              x: roundCoord(W - pA.points[k].x),
              y: roundCoord(H - pA.points[k].y),
            };
          }
        }
        paired.add(i);
        continue;
      }
      for (let j = i + 1; j < pieces.length; j++) {
        if (paired.has(j)) continue;
        const pB = pieces[j];
        if (
          Math.abs(pA.floorZ - pB.floorZ) > 1e-3 ||
          Math.abs(pA.blockingZ - pB.blockingZ) > 1e-3 ||
          pA.points.length !== pB.points.length
        ) {
          continue;
        }
        const cB = polygonCentroid(pB.points);
        if (Math.hypot(cB.x - targetCx, cB.y - targetCy) < 0.12) {
          pB.points = pA.points.map((pt) => ({
            x: roundCoord(W - pt.x),
            y: roundCoord(H - pt.y),
          }));
          paired.add(i);
          paired.add(j);
          break;
        }
      }
    }
  }

  return pieces;
}

function mirror180ObjectivePieces(
  ctx: PrefabSpawnContext,
  sourcePieces: readonly TerrainPiece[],
  board: BoardConfig,
  targetObjId: string,
  targetLabel: string
): TerrainPiece[] {
  const W = board.width;
  const H = board.height;
  const instanceIdx = ++ctx.seq;
  const compoundId = `cmp_${targetObjId}`;

  return sourcePieces.map((src, pIdx) => {
    const mirroredPts = src.points.map((pt) => ({
      x: roundCoord(W - pt.x),
      y: roundCoord(H - pt.y),
    }));
    const partSubLabel = src.label.includes("•")
      ? src.label.split("•").slice(1).join("•").trim()
      : "";
    return {
      ...src,
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label: partSubLabel ? `${targetLabel} • ${partSubLabel}` : targetLabel,
      points: mirroredPts,
      compoundId,
      compoundLabel: targetLabel,
      objectiveId: targetObjId,
    };
  });
}

function selectOuterObjectivePlacement(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  rng: () => number,
  spec: {
    objId: string;
    ruinLabel: string;
    markerPos: Point2D;
    isWestFlank: boolean;
    isSouthHalf: boolean;
    excludePrefabId?: string;
    preferHighTrenchSalient?: boolean;
  }
): { prefabId: string; rotDeg: number; center: Point2D; pieces: TerrainPiece[] } {
  const preferHighSalient = Boolean(spec.preferHighTrenchSalient);
  const baseOuterPool =
    board.width >= 44
      ? OUTER_OBJECTIVE_CANDIDATE_PREFABS_48
      : OUTER_OBJECTIVE_CANDIDATE_PREFABS_36;
  const belfryExtras =
    archetype === "decimated_ruins"
      ? KITBASH_MULTI_WING_PREFAB_IDS_BELFRY.map((prefabId) => ({
          prefabId,
          validSouthRots: [0, 90, 180, 270] as const,
        }))
      : [];
  const pool = shuffleInPlace(
    [...belfryExtras, ...baseOuterPool].filter(
      (c) => !spec.excludePrefabId || c.prefabId !== spec.excludePrefabId
    ),
    rng
  );

  const savedSeq = ctx.seq;
  for (const entry of pool) {
    const rawPrefab = findPrefabDef(entry.prefabId);
    const prefab = applyCompoundRuinBattleDamage(rawPrefab, rng, {
      archetype,
    });
    const rots = shuffleInPlace([...entry.validSouthRots], rng);
    for (const baseRot of rots) {
      const orthoRot = spec.isSouthHalf
        ? baseRot
        : normalizeDegrees(baseRot + 180);
      const rotCandidates = buildSubtleOffAxisRotationTries(
        orthoRot,
        rng,
        0.74
      ).slice(0, 2);

      for (const rotDeg of rotCandidates) {
        // Compute exact rotated local bounding box once so we only test centers inside valid flank & equator bounds!
        const rotLocalPts = prefab.parts.flatMap((part) =>
          part.localPoints.map((lp) => localToWorld(lp, { x: 0, y: 0 }, rotDeg))
        );
        const lbb = computePointsBBox(rotLocalPts);
        const innerXMargin =
          archetype === "trench_lines"
            ? board.width >= 44
              ? 5.4
              : 7.25
            : 1.25;
        const dzFrontYMargin =
          archetype === "trench_lines"
            ? dzDepth + (board.width >= 44 ? 4.35 + (preferHighSalient ? 0.9 : 0) : 4.25 + (preferHighSalient ? 0.35 : 0))
            : 2.25;
        const equatorYMargin = 2.22;
        const markerInsetY = 0.55;
        const minCenterX = Math.max(
          spec.markerPos.x - lbb.maxX + 0.55,
          spec.isWestFlank
            ? 2.75 - lbb.minX
            : board.width * 0.5 + innerXMargin - lbb.minX
        );
        const maxCenterX = Math.min(
          spec.markerPos.x - lbb.minX - 0.55,
          spec.isWestFlank
            ? board.width * 0.5 - innerXMargin - lbb.maxX
            : board.width - 2.75 - lbb.maxX
        );
        const minCenterY = Math.max(
          spec.markerPos.y - lbb.maxY + markerInsetY,
          spec.isSouthHalf
            ? dzFrontYMargin - lbb.minY
            : board.height * 0.5 + equatorYMargin - lbb.minY
        );
        const maxCenterY = Math.min(
          spec.markerPos.y - lbb.minY - markerInsetY,
          spec.isSouthHalf
            ? board.height * 0.5 - equatorYMargin - lbb.maxY
            : board.height - dzFrontYMargin - lbb.maxY
        );
        if (minCenterX > maxCenterX + 1e-3 || minCenterY > maxCenterY + 1e-3) {
          continue;
        }

        for (let attempt = 0; attempt < 3; attempt++) {
          const tx = rng();
          const ty = rng();
          const center = {
            x: roundCoord(
              minCenterX + tx * Math.max(0, maxCenterX - minCenterX)
            ),
            y: roundCoord(
              minCenterY + ty * Math.max(0, maxCenterY - minCenterY)
            ),
          };
          ctx.seq = savedSeq;
          const pieces = instantiatePrefabDefPieces(ctx, prefab, {
            center,
            rotDeg,
            label: spec.ruinLabel,
            objectiveId: spec.objId,
            compoundIdOverride: `cmp_${spec.objId}`,
          });
          if (
            isOuterObjectiveCandidateValid({
              pieces,
              markerPos: spec.markerPos,
              isWestFlank: spec.isWestFlank,
              isSouthHalf: spec.isSouthHalf,
              board,
              dzDepth,
              existingEnvelopes: ctx.envelopes,
            })
          ) {
            return { prefabId: entry.prefabId, rotDeg, center, pieces };
          }
        }
      }
    }
  }

  // Guaranteed safe inward-offset fallback
  ctx.seq = savedSeq;
  const isCompactTrenchLines =
    archetype === "trench_lines" && board.width < 44;
  const fallbackPrefabId = isCompactTrenchLines
    ? "ruin_chapel_apse"
    : CENTRAL_SANCTUM_180_PREFAB.id;
  const fallbackYShift =
    archetype === "trench_lines"
      ? preferHighSalient
        ? spec.isSouthHalf
          ? 1.15
          : -1.15
        : spec.isSouthHalf
        ? 0.35
        : -0.35
      : 0;
  const fallbackXEdge = isCompactTrenchLines
    ? roundCoord((preferHighSalient ? 6.05 : 5.55) + rng() * 0.45)
    : 7.4;
  const fallbackCenter = {
    x: spec.isWestFlank ? fallbackXEdge : board.width - fallbackXEdge,
    y: roundCoord(spec.markerPos.y + fallbackYShift),
  };
  const fallbackRot = isCompactTrenchLines
    ? spec.isWestFlank
      ? 0
      : 180
    : spec.isSouthHalf
    ? 0
    : 180;
  const pieces = buildPrefabPieces(ctx, fallbackPrefabId, {
    center: fallbackCenter,
    rotDeg: fallbackRot,
    label: spec.ruinLabel,
    objectiveId: spec.objId,
    compoundIdOverride: `cmp_${spec.objId}`,
  });
  return {
    prefabId: fallbackPrefabId,
    rotDeg: fallbackRot,
    center: fallbackCenter,
    pieces,
  };
}

/* ============================================================================
 * Audit-Guided Dynamic Sightline Closure (Zero Fixed Stencil Coordinates!)
 * ========================================================================== */

function closeOpenSightCorridorsAndStagingGaps(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  ruleset: RulesetConstants,
  rng: () => number
): void {
  const W = board.width;
  const H = board.height;

  interface LosEntry {
    piece: TerrainPiece;
    bb: BBox2D;
  }

  const getLosEntries = (): LosEntry[] => {
    const out: LosEntry[] = [];
    for (const p of ctx.terrain) {
      if (
        p.tags.includes("smoke") ||
        p.blockingZ > 0.05 ||
        Math.abs(p.floorZ) > 0.05 ||
        p.undersideZ !== undefined
      ) {
        out.push({ piece: p, bb: computePointsBBox(p.points) });
      }
    }
    return out;
  };

  const ySouthProbe = Math.max(1.2, dzDepth - 1.0);
  const yNorthProbe = Math.min(H - 1.2, H - dzDepth + 1.0);

  // Fast AABB-culled vertical ray check along the exact 32mm base-edge gap segment (ySouth+0.63" .. yNorth-0.63")
  const isVerticalColClear = (
    colX: number,
    entries: readonly LosEntry[]
  ): boolean => {
    const p1 = { x: colX, y: ySouthProbe + 0.63 };
    const p2 = { x: colX, y: yNorthProbe - 0.63 };
    for (let k = 0; k < entries.length; k++) {
      const { piece, bb } = entries[k];
      if (colX < bb.minX - 0.02 || colX > bb.maxX + 0.02) continue;
      if (piece.undersideZ !== undefined && !piece.tags.includes("smoke")) {
        continue;
      }
      if (!piece.tags.includes("smoke") && piece.blockingZ < 1.55) {
        continue;
      }
      if (
        (p1.y >= bb.minY && p1.y <= bb.maxY && pointInPolygon(p1, piece.points)) ||
        (p2.y >= bb.minY && p2.y <= bb.maxY && pointInPolygon(p2, piece.points))
      ) {
        return false;
      }
      const pts = piece.points;
      for (let i = 0; i < pts.length; i++) {
        if (
          segmentsIntersectInclusive(
            p1,
            p2,
            pts[i],
            pts[(i + 1) % pts.length],
            1e-5
          )
        ) {
          return false;
        }
      }
    }
    return true;
  };

  const obsSouth32 = makeAuditDummyProfile("obs_s", "south", 32, 1.5);
  const obsNorth32 = makeAuditDummyProfile("obs_n", "north", 32, 1.5);

  // Exact fast check matching auditBattlefieldGoldenRules 100% (pre-filtering local ray & cover bbox)
  const isColumnProtectedFast = (
    colX: number,
    entries: readonly LosEntry[]
  ): boolean => {
    const sPos = makeAuditDummyState(colX, ySouthProbe, 0, "south");
    const nPos = makeAuditDummyState(colX, yNorthProbe, 0, "north");
    if (!isVerticalColClear(colX, entries)) {
      const colPieces: TerrainPiece[] = [];
      for (let i = 0; i < entries.length; i++) {
        const { piece, bb } = entries[i];
        if (colX + 0.75 >= bb.minX && colX - 0.75 <= bb.maxX) {
          colPieces.push(piece);
        }
      }
      const los = computeLoS25D({
        observerProfile: obsSouth32,
        observerState: sPos,
        targetProfile: obsNorth32,
        targetState: nPos,
        terrain: colPieces,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      });
      if (los.status !== "CLEAR") return true;
    }
    const nearProbeCover: TerrainPiece[] = [];
    for (let i = 0; i < entries.length; i++) {
      const { piece: p, bb } = entries[i];
      if (p.tags.includes("smoke") || !p.tags.includes("cover") || p.blockingZ < 0.8) {
        continue;
      }
      if (colX + 3.0 < bb.minX || colX - 3.0 > bb.maxX) continue;
      const nearSouth = ySouthProbe + 2.2 >= bb.minY && ySouthProbe - 2.2 <= bb.maxY;
      const nearNorth = yNorthProbe + 2.2 >= bb.minY && yNorthProbe - 2.2 <= bb.maxY;
      if (nearSouth || nearNorth) {
        nearProbeCover.push(p);
      }
    }
    if (nearProbeCover.length === 0) return false;
    if (
      evaluateTargetCover25D({
        observerProfile: obsNorth32,
        observerState: nPos,
        targetProfile: obsSouth32,
        targetState: sPos,
        terrain: nearProbeCover,
        statusFlags: ruleset.statusFlags,
      }).hasCover
    ) {
      return true;
    }
    return evaluateTargetCover25D({
      observerProfile: obsSouth32,
      observerState: sPos,
      targetProfile: obsNorth32,
      targetState: nPos,
      terrain: nearProbeCover,
      statusFlags: ruleset.statusFlags,
    }).hasCover;
  };

  let losSnap = getLosEntries();
  const openColumns: number[] = [];
  for (let x = 2.0; x <= W - 2.0 + 1e-4; x += 2.0) {
    if (!isColumnProtectedFast(x, losSnap)) {
      openColumns.push(x);
    }
  }

  shuffleInPlace(openColumns, rng);

  // Close open sightline columns with NML Smoke Banks (strictly inside y in [dzDepth+2", H-dzDepth-2"]),
  // 3.5" High Curtain Walls, 4.5" Shrines, or flush DZ-apron Sandbag Cover!
  for (const colX of openColumns) {
    losSnap = getLosEntries();
    if (isColumnProtectedFast(colX, losSnap)) continue;

    const isOuterFlankCol = colX <= 4.6 || colX >= W - 4.6;
    const canUseEquator = Math.abs(colX - W * 0.5) >= 2.95;
    const maxNmlY = canUseEquator ? H * 0.5 : H * 0.5 - 2.0;
    const candidateTries: Array<{
      prefabId: string;
      x: number;
      y: number;
      rot: number;
    }> = [];

    const smokeRots = [-35, -20, 15, 30, 45, -45, 0];
    if (isOuterFlankCol) {
      // Vertical/steeply-angled drifting smoke plumes (rot ~80°-90° aligns narrow ry=1.25" East-West so x=[1.9", 4.6"] clears 1.55" margin AND blocks colX=2.0" & 4.0"!)
      const flankDiagRots = [90, -82, 82, -76, 76];
      for (let t = 0; t < 4; t++) {
        const baseY =
          dzDepth +
          4.2 +
          (t / 3) * Math.max(1.0, maxNmlY - 0.8 - (dzDepth + 4.2)) +
          (rng() - 0.5) * 0.65;
        const nmlY = roundCoord(t % 2 === 1 ? H - baseY : baseY);
        const rawX = (colX < W * 0.5 ? 3.28 : W - 3.28) + (rng() - 0.5) * 0.22;
        const cx = roundCoord(Math.max(3.15, Math.min(W - 3.15, rawX)));
        candidateTries.push({
          prefabId: "thick_smoke_bank",
          x: cx,
          y: nmlY,
          rot: flankDiagRots[(t + Math.floor(rng() * 2)) % flankDiagRots.length],
        });
      }
      for (let t = 0; t < 2; t++) {
        const baseY =
          dzDepth +
          3.9 +
          t * Math.max(1.0, maxNmlY - 1.2 - (dzDepth + 3.9)) +
          (rng() - 0.5) * 0.6;
        const nmlY = roundCoord(t === 1 ? H - baseY : baseY);
        const rawX = (colX < W * 0.5 ? 4.65 : W - 4.65) + (rng() - 0.5) * 0.5;
        const cx = roundCoord(rawX);
        candidateTries.push({
          prefabId: "thick_smoke_bank",
          x: cx,
          y: nmlY,
          rot: [-18, 18][t % 2],
        });
      }
      shuffleInPlace(candidateTries, rng);
      // 1.0" Open-cross DZ-apron linear cover (jittered in X/Y/rot so consecutive seeds never share exact centroids!)
      for (const apronDy of [1.02, 0.72, -0.88]) {
        const ay = roundCoord(ySouthProbe + apronDy + (rng() - 0.5) * 0.16);
        if (ay < 2.2) continue;
        for (const [pid, fx] of [
          ["cover_crescent_sandbags", 4.1],
          ["sandbag_barricade", 4.65],
          ["sandbag_barricade", 5.15],
        ] as const) {
          const baseSx = colX < W * 0.5 ? fx : W - fx;
          const sx = roundCoord(
            Math.max(3.95, Math.min(W - 3.95, baseSx + (rng() - 0.5) * 0.45))
          );
          if (Math.abs(sx - colX) > 3.2) continue;
          candidateTries.push({
            prefabId: pid,
            x: sx,
            y: ay,
            rot: [-8, 0, 8][Math.floor(rng() * 3)],
          });
        }
      }
    } else {
      for (let t = 0; t < 6; t++) {
        const yStart = dzDepth + 3.6;
        const yEnd = Math.max(yStart + 0.6, maxNmlY - 0.9);
        const southY =
          yStart +
          ((t % 3) / 2) * (yEnd - yStart) +
          (rng() - 0.5) * 0.75;
        // Alternate South NML and North NML (`H - southY`) so asymmetric SW/SE Objective widths never trap a column!
        const nmlY = roundCoord(
          Math.max(
            dzDepth + 3.4,
            Math.min(H - dzDepth - 3.4, t >= 3 ? H - southY : southY)
          )
        );
        const rot = smokeRots[(t + Math.floor(rng() * smokeRots.length)) % smokeRots.length];
        const cx = roundCoord(
          Math.max(4.5, Math.min(W - 4.5, colX + (rng() - 0.5) * 0.9))
        );
        candidateTries.push({
          prefabId: "thick_smoke_bank",
          x: cx,
          y: nmlY,
          rot,
        });
      }
      const solidBlockerPool = [
        "desecrated_shrine",
        "landmark_wrecked_tank",
        "high_curtain_wall",
        "earthwork_artillery_berm",
        "landmark_felled_statue",
      ];
      for (let t = 0; t < 3; t++) {
        const basePocketY =
          ySouthProbe +
          1.85 +
          (t / 2) * Math.max(1.8, H * 0.5 - 1.4 - (ySouthProbe + 1.85)) +
          (rng() - 0.5) * 0.6;
        const pocketY = roundCoord(t === 2 ? H - basePocketY : basePocketY);
        const pid = solidBlockerPool[(t + Math.floor(rng() * 2)) % solidBlockerPool.length];
        const cx = roundCoord(
          Math.max(4.5, Math.min(W - 4.5, colX + (rng() - 0.5) * 0.65))
        );
        candidateTries.push({
          prefabId: pid,
          x: cx,
          y: pocketY,
          rot: [-20, 0, 20][t % 3],
        });
      }
      shuffleInPlace(candidateTries, rng);
      const apronCoverPool = [
        "cover_crescent_sandbags",
        "sandbag_barricade",
      ];
      for (const apronDy of [1.02, 0.72, -0.88]) {
        const ay = roundCoord(ySouthProbe + apronDy + (rng() - 0.5) * 0.16);
        if (ay < 2.2) continue;
        for (const dxSlide of [0, -1.05, 1.05, -1.65, 1.65]) {
          const sx = roundCoord(
            Math.max(4.4, Math.min(W - 4.4, colX + dxSlide + (rng() - 0.5) * 0.35))
          );
          if (Math.abs(sx - colX) > 2.35) continue;
          candidateTries.push({
            prefabId:
              apronCoverPool[
                (Math.abs(Math.round(dxSlide * 10)) + Math.floor(rng() * 2)) %
                  apronCoverPool.length
              ],
            x: sx,
            y: ay,
            rot: [-12, 0, 12][Math.floor(rng() * 3)],
          });
        }
      }
      // North-apron mirror fallback for rotational_180 / quasi_symmetric if South apron at colX is occupied by a trench/landmark!
      for (const northDy of [-1.02, -0.72, 0.88]) {
        const ny = roundCoord(yNorthProbe + northDy + (rng() - 0.5) * 0.16);
        if (ny > H - 2.2) continue;
        const sx = roundCoord(
          Math.max(4.5, Math.min(W - 4.5, colX + (rng() - 0.5) * 0.55))
        );
        candidateTries.push({
          prefabId: "cover_crescent_sandbags",
          x: sx,
          y: ny,
          rot: normalizeDegrees(180 + [-10, 0, 10][Math.floor(rng() * 3)]),
        });
      }
    }

    const isLowBufferSightPrefab = (pid: string): boolean =>
      pid === "thick_smoke_bank" ||
      pid === "sandbag_barricade" ||
      pid === "cover_crescent_sandbags";

    const tryCandidateList = (
      symMode: MatchSymmetryMode,
      flipToNorth = false
    ): boolean => {
      for (const tr of candidateTries) {
        const savedTerrainLen = ctx.terrain.length;
        const savedEnvLen = ctx.envelopes.length;
        const savedSeq = ctx.seq;
        const ty = flipToNorth ? roundCoord(H - tr.y) : tr.y;
        const lowBuf = isLowBufferSightPrefab(tr.prefabId) ? 0.08 : undefined;
        if (
          tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symMode, rng, {
            southPrefabId: tr.prefabId,
            northPrefabId:
              tr.prefabId === "sandbag_barricade"
                ? "ruined_stone_wall"
                : tr.prefabId === "cover_crescent_sandbags"
                ? "sandbag_barricade"
                : tr.prefabId,
            center: { x: tr.x, y: ty },
            rotDeg: tr.rot,
            buildingBufferInches: lowBuf,
            scatterBufferInches: lowBuf,
          })
        ) {
          if (isColumnProtectedFast(colX, getLosEntries())) {
            return true;
          }
          ctx.terrain.length = savedTerrainLen;
          ctx.envelopes.length = savedEnvLen;
          ctx.seq = savedSeq;
        }
      }
      return false;
    };

    let placed = tryCandidateList(symmetry, false);
    if (!placed && symmetry !== "rotational_180") {
      placed =
        tryCandidateList("asymmetric", false) ||
        tryCandidateList("asymmetric", true);
    }
    if (!placed) {
      // Compact South & North DZ-apron micro-pocket fallback (0.03" buffer, 0 overlap)
      const fallbackRots = isOuterFlankCol ? [0] : [0, 30, -30, 55, -55];
      const baseFx = isOuterFlankCol
        ? colX < W * 0.5
          ? 4.02
          : W - 4.02
        : Math.max(4.02, Math.min(W - 4.02, colX));
      for (const flipNorth of [false, true]) {
        if (placed) break;
        if (flipNorth && symmetry === "rotational_180") continue;
        for (const rot of fallbackRots) {
          if (placed) break;
          for (const dxOff of isOuterFlankCol ? [0, 0.7] : [0, -0.85, 0.85]) {
            if (placed) break;
            const fx = roundCoord(
              Math.max(3.95, Math.min(W - 3.95, baseFx + dxOff))
            );
            for (const dy of [0.98, 0.7, 1.18, -0.88, -1.55, 2.35]) {
              const cy = roundCoord(
                flipNorth ? yNorthProbe - dy : ySouthProbe + dy
              );
              if (cy < 2.2 || cy > H - 2.2) continue;
              const savedTerrainLen = ctx.terrain.length;
              const savedEnvLen = ctx.envelopes.length;
              const savedSeq = ctx.seq;
              const mode: MatchSymmetryMode =
                symmetry === "rotational_180" ? "rotational_180" : "asymmetric";
              if (
                tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
                  southPrefabId: "cover_crescent_sandbags",
                  center: { x: fx, y: cy },
                  rotDeg: flipNorth ? normalizeDegrees(rot + 180) : rot,
                  buildingBufferInches: 0.03,
                  scatterBufferInches: 0.03,
                })
              ) {
                if (isColumnProtectedFast(colX, getLosEntries())) {
                  placed = true;
                  break;
                }
                ctx.terrain.length = savedTerrainLen;
                ctx.envelopes.length = savedEnvLen;
                ctx.seq = savedSeq;
              }
            }
          }
        }
      }
    }
  }

  // Ensure >= 8 protected DZ staging slots on both South and North DZs (Golden Rule #3, p. 29)
  // by placing 1-3 DZ-frontage sandbag/crescent cover barricades if diagonal sightlines left a DZ under-protected.
  for (let guardPass = 0; guardPass < 3; guardPass++) {
    const curLos = getLosEntries().map((e) => e.piece);
    const southProtected = countDzStagingSlotsForSide(
      "south",
      board,
      dzDepth,
      ctx.terrain,
      curLos,
      ruleset
    ).protectedSlots;
    const northProtected = countDzStagingSlotsForSide(
      "north",
      board,
      dzDepth,
      ctx.terrain,
      curLos,
      ruleset
    ).protectedSlots;
    if (southProtected >= 8 && northProtected >= 8) {
      break;
    }
    const needNorthOnly =
      southProtected >= 8 &&
      northProtected < 8 &&
      symmetry !== "rotational_180";
    const needNorthUnder180 =
      southProtected >= 8 &&
      northProtected < 8 &&
      symmetry === "rotational_180";

    // Audit probes cells at x = 2.0 + k * 2.6 (k = 0..10 -> West-biased on 36x36).
    // Under rotational_180, placing South at `W - cx` puts its 180° North mirror directly in front of North's `cx` cells!
    const rawAuditCols: number[] = [];
    for (let k = 1; k <= 10; k++) {
      const gx = 2.0 + k * 2.6;
      if (gx <= W - 3.6) {
        rawAuditCols.push(needNorthUnder180 ? W - gx : gx);
      }
    }
    shuffleInPlace(rawAuditCols, rng);
    const xCandidates = [
      ...rawAuditCols,
      4.1,
      6.2,
      W * 0.5,
      W - 6.2,
      W - 4.1,
    ];
    // Place barricade at dzDepth - 0.14..0.24 so bb.minY sits 0.86"-0.96" in front of row-0 (dzDepth - 1.4):
    // strictly inside `localCoverTerrain` (<= 1.1") AND outside 32mm/40mm `hitsSolidDisc` (>= 0.79")!
    const yOffsets = [
      dzDepth - 0.14,
      dzDepth - 0.24,
      dzDepth + 0.02,
      Math.max(2.35, dzDepth * 0.5 + 0.92),
    ];
    let addedBarricade = false;
    for (const bufTry of [0.05, 0.02] as const) {
      if (addedBarricade) break;
      for (const pid of ["cover_crescent_sandbags", "sandbag_barricade"] as const) {
        if (addedBarricade) break;
        for (const cxRaw of xCandidates) {
          if (addedBarricade) break;
          const cx = roundCoord(
            Math.max(3.85, Math.min(W - 3.85, cxRaw + (rng() - 0.5) * 0.35))
          );
          for (const baseY of yOffsets) {
            const cy = roundCoord(needNorthOnly ? H - baseY : baseY);
            const mode: MatchSymmetryMode = needNorthOnly
              ? "asymmetric"
              : symmetry;
            if (
              tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
                southPrefabId: pid,
                northPrefabId:
                  pid === "sandbag_barricade" ? "cover_crescent_sandbags" : pid,
                center: { x: cx, y: cy },
                rotDeg: [-12, 0, 12][Math.floor(rng() * 3)],
                buildingBufferInches: bufTry,
                scatterBufferInches: bufTry,
              }) ||
              (mode === "quasi_symmetric" &&
                tryPlaceSymmetryAwarePrefab(
                  ctx,
                  board,
                  dzDepth,
                  "asymmetric",
                  rng,
                  {
                    southPrefabId: pid,
                    center: { x: cx, y: cy },
                    rotDeg: [-12, 0, 12][Math.floor(rng() * 3)],
                    buildingBufferInches: bufTry,
                    scatterBufferInches: bufTry,
                  }
                ))
            ) {
              addedBarricade = true;
              break;
            }
          }
        }
      }
    }
    if (!addedBarricade) break;
  }
}

/* ============================================================================
 * Procedural Battlefield Candidate Builder
 * ========================================================================== */

function buildSingleCandidateBattlefield(
  board: BoardConfig,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  subSeed: number,
  anchorObjectives: boolean,
  ruleset: RulesetConstants,
  trenchTopologyVariant = 0,
  allowEarlyQuotaAbort = false
): {
  deploymentZones: DeploymentZone[];
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
} {
  const rng = createMulberry32(subSeed);
  const W = board.width;
  const H = board.height;
  const dzDepth = (H - 24) / 2;

  const deploymentZones: DeploymentZone[] = [
    {
      id: "dz_south",
      side: "south",
      label: `South Deployment (${dzDepth}")`,
      points: rectPts(0, 0, W, dzDepth),
    },
    {
      id: "dz_north",
      side: "north",
      label: `North Deployment (${dzDepth}")`,
      points: rectPts(0, H - dzDepth, W, H),
    },
  ];

  const ctx: PrefabSpawnContext = { seq: 0, terrain: [], envelopes: [] };
  const scenarioMarkers: ScenarioMarker[] = [];

  // Advance seed RNG once to preserve deterministic topology stream, then select central Objective template (0..4)
  rng();
  const centralPool = [
    ...CENTRAL_OBJECTIVE_TEMPLATES_180,
    KITBASH_CRUCIFORM_180_PREFAB,
  ];
  const rawCentralTemplate =
    centralPool[Math.floor(rng() * centralPool.length)];
  const centralTemplate = applyCompoundRuinBattleDamage(
    rawCentralTemplate,
    rng,
    {
      symmetric180: symmetry === "rotational_180",
      archetype,
    }
  );
  const centralRotChoices = [0, 90, 180, 270] as const;
  const baseCentralRot =
    centralRotChoices[Math.floor(rng() * centralRotChoices.length)];
  const centralRot = buildSubtleOffAxisRotationTries(
    baseCentralRot,
    rng,
    archetype === "trench_lines" && W < 44 ? 0.18 : 0.68
  )[0];

  const preferHighTrenchSalient =
    archetype === "trench_lines" && trenchTopologyVariant % 2 === 1;

  // 1. Anchor Scenario 1 (*Claim No Man's Land*, p. 79) 5 Objective Ruined Buildings
  //    with kitbashed multi-wing floorplans, battle-damage mutations, subtle ±8°-16° skew, and ±1.5"-2.2" centroid jitter!
  if (anchorObjectives) {
    const jitterSpanX =
      archetype === "trench_lines" && W < 44 ? 0 : 2.4;
    const midJitterX =
      symmetry === "rotational_180" ? 0 : roundCoord((rng() - 0.5) * jitterSpanX);
    const jitterSpanY =
      archetype === "trench_lines" && W < 44 ? 0.5 : 2.0;
    const midJitterY =
      symmetry === "rotational_180" ? 0 : roundCoord((rng() - 0.5) * jitterSpanY);
    const midPieces = instantiatePrefabDefPieces(ctx, centralTemplate, {
      center: { x: W * 0.5 + midJitterX, y: H * 0.5 + midJitterY },
      rotDeg: centralRot,
      label: "Objective 3 Ruin (Center)",
      objectiveId: "obj_3",
      compoundIdOverride: "cmp_obj_3",
      enforceCenter180Board: symmetry === "rotational_180" ? board : undefined,
    });
    registerPlacedGroup(ctx, midPieces);

    const swPlaced = selectOuterObjectivePlacement(
      ctx,
      board,
      dzDepth,
      archetype,
      rng,
      {
        objId: "obj_1",
        ruinLabel: "Objective 1 Ruin (SW)",
        markerPos: { x: 6, y: dzDepth + 6 },
        isWestFlank: true,
        isSouthHalf: true,
        preferHighTrenchSalient,
      }
    );
    registerPlacedGroup(ctx, swPlaced.pieces);

    if (symmetry === "rotational_180") {
      const nePieces = mirror180ObjectivePieces(
        ctx,
        swPlaced.pieces,
        board,
        "obj_5",
        "Objective 5 Ruin (NE)"
      );
      registerPlacedGroup(ctx, nePieces);
    } else {
      const nePlaced = selectOuterObjectivePlacement(
        ctx,
        board,
        dzDepth,
        archetype,
        rng,
        {
          objId: "obj_5",
          ruinLabel: "Objective 5 Ruin (NE)",
          markerPos: { x: W - 6, y: H - dzDepth - 6 },
          isWestFlank: false,
          isSouthHalf: false,
          excludePrefabId:
            symmetry === "quasi_symmetric" ? swPlaced.prefabId : undefined,
          preferHighTrenchSalient,
        }
      );
      registerPlacedGroup(ctx, nePlaced.pieces);
    }

    const sePlaced = selectOuterObjectivePlacement(
      ctx,
      board,
      dzDepth,
      archetype,
      rng,
      {
        objId: "obj_2",
        ruinLabel: "Objective 2 Ruin (SE)",
        markerPos: { x: W - 6, y: dzDepth + 6 },
        isWestFlank: false,
        isSouthHalf: true,
        excludePrefabId: swPlaced.prefabId,
        preferHighTrenchSalient,
      }
    );
    registerPlacedGroup(ctx, sePlaced.pieces);

    if (symmetry === "rotational_180") {
      const nwPieces = mirror180ObjectivePieces(
        ctx,
        sePlaced.pieces,
        board,
        "obj_4",
        "Objective 4 Ruin (NW)"
      );
      registerPlacedGroup(ctx, nwPieces);
    } else {
      const nwPlaced = selectOuterObjectivePlacement(
        ctx,
        board,
        dzDepth,
        archetype,
        rng,
        {
          objId: "obj_4",
          ruinLabel: "Objective 4 Ruin (NW)",
          markerPos: { x: 6, y: H - dzDepth - 6 },
          isWestFlank: true,
          isSouthHalf: false,
          excludePrefabId:
            symmetry === "quasi_symmetric" ? sePlaced.prefabId : undefined,
          preferHighTrenchSalient,
        }
      );
      registerPlacedGroup(ctx, nwPlaced.pieces);
    }

    const fixedMarkers: Array<{ id: string; label: string; x: number; y: number }> = [
      { id: "obj_1", label: "Objective 1 (SW)", x: 6, y: dzDepth + 6 },
      { id: "obj_2", label: "Objective 2 (SE)", x: W - 6, y: dzDepth + 6 },
      { id: "obj_3", label: "Objective 3 (Center)", x: W * 0.5, y: H * 0.5 },
      { id: "obj_4", label: "Objective 4 (NW)", x: 6, y: H - dzDepth - 6 },
      { id: "obj_5", label: "Objective 5 (NE)", x: W - 6, y: H - dzDepth - 6 },
    ];
    for (const m of fixedMarkers) {
      const z = roundCoord(
        getTerrainFloorAtPoint({ x: m.x, y: m.y }, ctx.terrain, "impassable")
      );
      scenarioMarkers.push({
        id: m.id,
        label: m.label,
        kind: "objective",
        x: roundCoord(m.x),
        y: roundCoord(m.y),
        z,
        controlledBy: "neutral",
        carriedByUnitId: null,
      });
    }
  } else {
    // Non-scenario standalone map: varied ruins via battle-damaged central template + Poisson-sampled outer ruins
    const midPieces = instantiatePrefabDefPieces(ctx, centralTemplate, {
      center: { x: W * 0.5, y: H * 0.5 },
      rotDeg: centralRot,
      enforceCenter180Board: symmetry === "rotational_180" ? board : undefined,
    });
    registerPlacedGroup(ctx, midPieces);
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        ...KITBASH_MULTI_WING_PREFAB_IDS_STANDARD,
        ...(archetype === "decimated_ruins"
          ? KITBASH_MULTI_WING_PREFAB_IDS_BELFRY
          : []),
        "ruin_chapel_apse",
        "ruin_corner_storefront",
        "ruin_shattered_bastion",
        "ruin_boiler_corridor",
        "ruin_flatiron_wedge",
        "ruin_l_corner",
        "ruin_sniper_tower",
        "bunker_armoured",
        "ruin_u_breached",
      ],
      targetPairsOrCount: symmetry === "asymmetric" ? 3 : 2,
      xMin: 6.0,
      xMax: W - 6.0,
      yMin: dzDepth + 3.5,
      yMax: H * 0.5 - 2.2,
      minPoissonDist: 8.2,
      rotChoicesDeg: [0, 90, 180, 270],
    });
  }

  // 1.5. On `no_mans_land`, carve meandering edge-to-edge Stream / Poisoned River FIRST (~53% of seeds, strictly inside NML)
  //      so its segments & crossings cleanly contribute toward `difficultEquiv` / `dangerousEquiv`.
  //      (On `decimated_ruins`, place mandatory urban bridge partners & elevated skybridges FIRST so watercourses never starve bridges!)
  if (archetype === "no_mans_land") {
    tryBuildMeanderingWatercourse(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng
    );
  }

  // 2A. Archetype Mandatory Structural & Area Quotas FIRST (BEFORE sightline fillers or optional decorative satellites!)
  const pairTarget = symmetry === "asymmetric" ? 2 : 1;
  const compactUrbanRuinPool = [
    ...KITBASH_MULTI_WING_PREFAB_IDS_BELFRY,
    ...KITBASH_MULTI_WING_PREFAB_IDS_STANDARD,
    "ruin_boiler_corridor",
    "ruin_corner_storefront",
    "ruin_shattered_bastion",
    "ruin_flatiron_wedge",
    "ruin_chapel_apse",
    "ruin_sniper_tower",
    "bunker_armoured",
    "ruin_l_corner",
  ];
  const compactBridgeRuinOnlyPool = [
    "ruin_boiler_corridor",
    "ruin_corner_storefront",
    "ruin_flatiron_wedge",
    "ruin_shattered_bastion",
    "ruin_chapel_apse",
    "ruin_sniper_tower",
    "ruin_l_corner",
  ];
  const compactBridgePartnerPool = [
    ...compactBridgeRuinOnlyPool,
    "earthwork_artillery_berm",
    "trench_revetment_block",
    "rocky_plateau",
  ];
  const landmarkPool = [
    "desecrated_shrine",
    "landmark_wrecked_tank",
    "landmark_felled_statue",
  ];
  const difficultPool = [
    "shell_crater",
    "rubble_field",
    "difficult_mud_shellscrape",
    "shallow_stream_ford",
  ];
  const linearCoverPool = [
    "cover_crescent_sandbags",
    "cover_supply_strongpoint",
    "cover_tank_traps",
    "sandbag_barricade",
    "ruined_stone_wall",
  ];
  const satelliteCoverAndRubblePool = [
    "cover_crescent_sandbags",
    "cover_supply_strongpoint",
    "cover_tank_traps",
    "sandbag_barricade",
    "rubble_field",
    "shell_crater",
  ];
  const nmlHazardYMin = dzDepth + 2.4;
  const nmlHazardYMax =
    symmetry === "asymmetric" ? H - dzDepth - 2.4 : H * 0.5 - 0.2;

  if (archetype === "trench_lines") {
    const trenchBuilt = buildConnectedFrontlineTrenchNetwork(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      preferHighTrenchSalient
    );
    if (!trenchBuilt && allowEarlyQuotaAbort) {
      return { deploymentZones, terrain: ctx.terrain, scenarioMarkers };
    }
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: ["earthwork_artillery_berm", "rocky_plateau"],
      targetPairsOrCount: 1,
      xMin: 4.2,
      xMax: W - 4.2,
      yMin: 3.4,
      yMax: symmetry === "asymmetric" ? H - 3.4 : H * 0.5 - 0.8,
      minPoissonDist: 5.2,
      rotChoicesDeg: [-30, -15, 0, 15, 30],
    });
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: landmarkPool,
      targetPairsOrCount: symmetry === "asymmetric" ? 2 : 1,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: 3.2,
      yMax: symmetry === "asymmetric" ? H - 3.2 : H * 0.5 - 0.5,
      minPoissonDist: 3.8,
    });
  } else if (archetype === "decimated_ruins") {
    // Place bridge-partner urban ruins 2.0"-7.5" across from open +3.0" rims FIRST while street space is 100% open!
    let urbanAdded = placeBridgePartnerUrbanStructure(
      ctx,
      board,
      dzDepth,
      symmetry,
      archetype,
      rng,
      compactBridgeRuinOnlyPool
    )
      ? 1
      : 0;

    if (computeArchetypeQuotaSummary(ctx.terrain).ruinedBuildingsCount < 6) {
      urbanAdded += scatterViaPoissonFreeSpace(
        ctx,
        board,
        dzDepth,
        symmetry,
        rng,
        {
          prefabPool: compactBridgeRuinOnlyPool,
          targetPairsOrCount: 1,
          xMin: 4.0,
          xMax: W - 4.0,
          yMin: 3.55,
          yMax: symmetry === "asymmetric" ? H - 3.55 : H * 0.5 - 1.1,
          minPoissonDist: 4.8,
          rotChoicesDeg: [0, 90, 180, 270],
        }
      );
    }

    // Snap inter-building +3.0" Ramshackle Bridges & Narrow Plank Catwalks (0 self-bridges!)
    snapBridgesBetweenElevatedStructures(ctx, board, symmetry, rng, 2);

    let earlyQuotas = computeArchetypeQuotaSummary(ctx.terrain);
    if (
      symmetry !== "rotational_180" &&
      (earlyQuotas.ruinedBuildingsCount < 6 || earlyQuotas.bridgesCount < 2)
    ) {
      if (
        placeBridgePartnerUrbanStructure(
          ctx,
          board,
          dzDepth,
          "asymmetric",
          archetype,
          rng,
          compactBridgeRuinOnlyPool
        )
      ) {
        urbanAdded += 1;
        if (earlyQuotas.bridgesCount < 2) {
          snapBridgesBetweenElevatedStructures(
            ctx,
            board,
            symmetry,
            rng,
            2 - earlyQuotas.bridgesCount
          );
        }
        earlyQuotas = computeArchetypeQuotaSummary(ctx.terrain);
      }
    }

    // Guarantee >= 2 inter-building bridges right now BEFORE optional rivers, smoke, or satellites consume pockets!
    for (
      let bridgeGuard = 0;
      bridgeGuard < 2 && earlyQuotas.bridgesCount < 2;
      bridgeGuard++
    ) {
      const poolForGuard =
        earlyQuotas.ruinedBuildingsCount < 6
          ? compactBridgeRuinOnlyPool
          : compactBridgePartnerPool;
      const partnerAdded =
        placeBridgePartnerUrbanStructure(
          ctx,
          board,
          dzDepth,
          symmetry,
          archetype,
          rng,
          poolForGuard
        ) ||
        (symmetry !== "rotational_180" &&
          placeBridgePartnerUrbanStructure(
            ctx,
            board,
            dzDepth,
            "asymmetric",
            archetype,
            rng,
            poolForGuard
          ));
      if (!partnerAdded) break;
      snapBridgesBetweenElevatedStructures(
        ctx,
        board,
        symmetry,
        rng,
        2 - earlyQuotas.bridgesCount
      );
      earlyQuotas = computeArchetypeQuotaSummary(ctx.terrain);
    }

    // Optional urban canal / meandering stream (~25% of decimated_ruins seeds) AFTER elevated bridge partners are secured
    tryBuildMeanderingWatercourse(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng
    );

    // Urban 3-4-segment bent chevron / sap entrenchment (>= 0.8" clear of DZs, Objectives & watercourses)
    placeBentChevronEntrenchments(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      1
    );
  } else {
    // `no_mans_land` — Continuous Mitered Chevron/Sap Entrenchments, Raised Ground & Landmarks FIRST!
    // 1) Continuous 3-4-segment bent chevron / sap entrenchments (7"-11" total run, chamfered terminal ends, >= 0.8" clear of DZs, Objectives & watercourses)
    placeBentChevronEntrenchments(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      pairTarget
    );

    // 2) Raised ground (`rocky_plateau` + berms/revetments)
    let raisedPlaced = 0;
    if (rng() < 0.78) {
      raisedPlaced += scatterViaPoissonFreeSpace(
        ctx,
        board,
        dzDepth,
        symmetry,
        rng,
        {
          prefabPool: ["rocky_plateau"],
          targetPairsOrCount: 1,
          xMin: 4.5,
          xMax: W - 4.5,
          yMin: 3.7,
          yMax: symmetry === "asymmetric" ? H - 3.7 : H * 0.5 - 1.0,
          minPoissonDist: 5.2,
          rotChoicesDeg: [-30, -15, 0, 15, 30, 45],
        }
      );
    }
    if (raisedPlaced < pairTarget) {
      raisedPlaced += scatterViaPoissonFreeSpace(
        ctx,
        board,
        dzDepth,
        symmetry,
        rng,
        {
          prefabPool: [
            "rocky_plateau",
            "earthwork_artillery_berm",
            "trench_revetment_block",
          ],
          targetPairsOrCount: pairTarget - raisedPlaced,
          xMin: 4.4,
          xMax: W - 4.4,
          yMin: 3.6,
          yMax: symmetry === "asymmetric" ? H - 3.6 : H * 0.5 - 0.9,
          minPoissonDist: 4.8,
          rotChoicesDeg: [-30, -15, 0, 15, 30],
        }
      );
    }

    // 3) Stack 1-2 hilltop cover/landmark child pieces wholly inside placed `rocky_plateau`s
    populateStackedHilltopFeatures(ctx, board, symmetry, rng);

    // 4) Mandatory Landmarks (>= 2 equiv)
    const preLandmarkQuotas = computeArchetypeQuotaSummary(ctx.terrain);
    if (preLandmarkQuotas.landmarksEquiv < 2) {
      const needLmGroups =
        symmetry === "asymmetric"
          ? 2 - preLandmarkQuotas.landmarksEquiv
          : 1;
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: landmarkPool,
        targetPairsOrCount: needLmGroups,
        xMin: 3.3,
        xMax: W - 3.3,
        yMin: 3.0,
        yMax: symmetry === "asymmetric" ? H - 3.0 : H * 0.5 - 0.4,
        minPoissonDist: 3.6,
      });
    }
  }

  // Also stack hilltop children if `decimated_ruins` or `trench_lines` placed a `rocky_plateau`
  if (archetype !== "no_mans_land") {
    populateStackedHilltopFeatures(ctx, board, symmetry, rng);
  }

  // 2B. Dynamic Sightline Closure & DZ Staging Protection BEFORE 0" ground area scatter litters DZ aprons!
  closeOpenSightCorridorsAndStagingGaps(
    ctx,
    board,
    dzDepth,
    symmetry,
    ruleset,
    rng
  );

  // 2C. Mandatory 0" Area & Linear Cover Scatter (Dangerous, Difficult, Linear Cover)
  if (archetype === "trench_lines" || archetype === "no_mans_land") {
    const curQ = computeArchetypeQuotaSummary(ctx.terrain);
    const hazardGroupsWanted =
      curQ.dangerousEquiv >= 2
        ? 1
        : symmetry === "asymmetric"
        ? Math.max(1, 2 - curQ.dangerousEquiv)
        : 1;
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "barbed_wire_roll",
        "burning_hellfire_crater",
        "mustard_gas_bog",
      ],
      targetPairsOrCount: hazardGroupsWanted,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: nmlHazardYMin,
      yMax: Math.max(nmlHazardYMin + 0.5, nmlHazardYMax),
      minPoissonDist: 3.4,
    });
    if (curQ.difficultEquiv < 2) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: difficultPool,
        targetPairsOrCount:
          symmetry === "asymmetric" ? 2 - curQ.difficultEquiv : 1,
        xMin: 3.2,
        xMax: W - 3.2,
        yMin: 2.8,
        yMax: symmetry === "asymmetric" ? H - 2.8 : H * 0.5 + 0.5,
        minPoissonDist: 3.5,
      });
    }
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: linearCoverPool,
      targetPairsOrCount: 1,
      xMin: 3.6,
      xMax: W - 3.6,
      yMin: 3.0,
      yMax: symmetry === "asymmetric" ? H - 3.0 : H * 0.5 - 0.5,
      minPoissonDist: 4.2,
    });
  } else {
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "rubble_field",
        "shell_crater",
        "difficult_mud_shellscrape",
      ],
      targetPairsOrCount: pairTarget,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: 2.8,
      yMax: symmetry === "asymmetric" ? H - 2.8 : H * 0.5 + 0.5,
      minPoissonDist: 3.6,
    });
    const curQ = computeArchetypeQuotaSummary(ctx.terrain);
    if (curQ.linearCoverEquiv < 2) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: linearCoverPool,
        targetPairsOrCount:
          symmetry === "asymmetric" ? 2 - curQ.linearCoverEquiv : 1,
        xMin: 3.6,
        xMax: W - 3.6,
        yMin: 2.6,
        yMax: symmetry === "asymmetric" ? H - 2.6 : H * 0.5 - 0.5,
        minPoissonDist: 3.8,
      });
    }
  }

  // 3. Mandatory Shuffled-Pocket Quota Top-Up Guard (strictly BEFORE optional decorative satellites & squeeze pillars!)
  const SOFT_AREA_OR_LOW_COVER_IDS = new Set<string>([
    "thick_smoke_bank",
    "shell_crater",
    "rubble_field",
    "difficult_mud_shellscrape",
    "shallow_stream_ford",
    "barbed_wire_roll",
    "burning_hellfire_crater",
    "mustard_gas_bog",
    "cover_crescent_sandbags",
    "sandbag_barricade",
  ]);

  const topUpInFreeGridPocket = (
    prefabIds: readonly string[],
    neededEquivCount: number,
    yLow: number,
    yHigh: number,
    rots: readonly number[] = [0, 15, -15, 90]
  ): void => {
    if (neededEquivCount <= 0) return;
    const rawGridPts: Point2D[] = [];
    const yMaxScan = symmetry === "quasi_symmetric" ? H - yLow : yHigh;
    for (let gy = yLow; gy <= yHigh + 1e-3; gy += 1.45) {
      for (let gx = 2.85; gx <= W - 2.85 + 1e-3; gx += 1.8) {
        const insideCore = ctx.envelopes.some(
          (env) =>
            !env.isBridge &&
            gx > env.bbox.minX + 0.35 &&
            gx < env.bbox.maxX - 0.35 &&
            gy > env.bbox.minY + 0.35 &&
            gy < env.bbox.maxY - 0.35
        );
        if (!insideCore) {
          const jx = Math.max(2.6, Math.min(W - 2.6, gx + (rng() - 0.5) * 0.7));
          const jy = Math.max(yLow, Math.min(yHigh, gy + (rng() - 0.5) * 0.55));
          rawGridPts.push({ x: roundCoord(jx), y: roundCoord(jy) });
        }
      }
    }
    if (symmetry === "quasi_symmetric" && yMaxScan > yHigh + 0.5) {
      for (let gy = H * 0.5 + 0.8; gy <= yMaxScan + 1e-3; gy += 1.8) {
        for (let gx = 2.85; gx <= W - 2.85 + 1e-3; gx += 2.2) {
          const insideCore = ctx.envelopes.some(
            (env) =>
              !env.isBridge &&
              gx > env.bbox.minX + 0.35 &&
              gx < env.bbox.maxX - 0.35 &&
              gy > env.bbox.minY + 0.35 &&
              gy < env.bbox.maxY - 0.35
          );
          if (!insideCore) {
            rawGridPts.push({ x: roundCoord(gx), y: roundCoord(gy) });
          }
        }
      }
    }
    if (yHigh >= H * 0.5 - 0.05) {
      for (const gx of [3.1, 4.08, 6.4, W * 0.5, W - 6.4, W - 4.08, W - 3.1]) {
        rawGridPts.push({ x: roundCoord(gx), y: roundCoord(H * 0.5) });
      }
    }
    shuffleInPlace(rawGridPts, rng);
    const rotSlice = rots.slice(0, 3);
    let addedEquiv = 0;
    let pickStep = 0;

    for (const scatterBuf of [0.24, 0.12]) {
      if (addedEquiv >= neededEquivCount) break;
      for (const pt of rawGridPts) {
        if (addedEquiv >= neededEquivCount) break;
        const pid = prefabIds[pickStep % prefabIds.length];
        const isSoft = SOFT_AREA_OR_LOW_COVER_IDS.has(pid);
        const bldgBuf = isSoft
          ? scatterBuf
          : scatterBuf < 0.2
          ? 0.55
          : undefined;
        for (const rot of rotSlice) {
          if (
            pt.y <= yHigh + 0.05 &&
            tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symmetry, rng, {
              southPrefabId: pid,
              center: pt,
              rotDeg: rot,
              buildingBufferInches: bldgBuf,
              scatterBufferInches: scatterBuf,
            })
          ) {
            const isCenterSingle =
              Math.abs(pt.x - W * 0.5) < 0.15 && Math.abs(pt.y - H * 0.5) < 0.15;
            addedEquiv +=
              symmetry === "asymmetric" || isCenterSingle ? 1 : 2;
            pickStep += 1;
            break;
          }
          if (
            symmetry === "quasi_symmetric" &&
            tryPlaceSymmetryAwarePrefab(
              ctx,
              board,
              dzDepth,
              "asymmetric",
              rng,
              {
                southPrefabId: pid,
                center: pt,
                rotDeg: rot,
                buildingBufferInches: bldgBuf,
                scatterBufferInches: scatterBuf,
              }
            )
          ) {
            addedEquiv += 1;
            pickStep += 1;
            break;
          }
        }
      }
    }
  };

  let quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
  const yTopSearchMax = symmetry === "asymmetric" ? H - 2.6 : H * 0.5 - 0.4;

  if (archetype === "no_mans_land" && quotasNow.trenchesEquiv < 2) {
    placeBentChevronEntrenchments(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      1
    );
    quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
  }

  if (archetype === "no_mans_land" || archetype === "trench_lines") {
    if (
      archetype === "no_mans_land" &&
      !anchorObjectives &&
      quotasNow.ruinedBuildingsCount < 2
    ) {
      topUpInFreeGridPocket(
        ["ruin_corner_storefront", "ruin_boiler_corridor", "ruin_flatiron_wedge"],
        2 - quotasNow.ruinedBuildingsCount,
        3.6,
        yTopSearchMax,
        [0, 90, 180]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (archetype === "no_mans_land" && quotasNow.trenchesEquiv < 2) {
      placeBentChevronEntrenchments(
        ctx,
        board,
        dzDepth,
        archetype,
        symmetry,
        rng,
        2 - quotasNow.trenchesEquiv
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
      if (quotasNow.trenchesEquiv < 2) {
        topUpInFreeGridPocket(
          ["emplacement_mortar_pit"],
          2 - quotasNow.trenchesEquiv,
          dzDepth + 1.2,
          yTopSearchMax,
          [-15, 0, 15]
        );
        quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
      }
    }
    if (archetype === "no_mans_land" && quotasNow.raisedGroundEquiv < 2) {
      topUpInFreeGridPocket(
        ["earthwork_artillery_berm", "trench_revetment_block", "rocky_plateau"],
        2 - quotasNow.raisedGroundEquiv,
        3.4,
        yTopSearchMax,
        [-15, 0, 15]
      );
      populateStackedHilltopFeatures(ctx, board, symmetry, rng);
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.landmarksEquiv < 2) {
      topUpInFreeGridPocket(
        ["desecrated_shrine", "landmark_felled_statue", "landmark_wrecked_tank"],
        2 - quotasNow.landmarksEquiv,
        2.6,
        yTopSearchMax,
        [0, 15, -15]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.dangerousEquiv < 2) {
      topUpInFreeGridPocket(
        ["barbed_wire_roll", "burning_hellfire_crater", "mustard_gas_bog"],
        2 - quotasNow.dangerousEquiv,
        dzDepth + 1.5,
        symmetry === "asymmetric" ? H - dzDepth - 1.5 : H * 0.5 - 0.3,
        [0, 90, 30]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.difficultEquiv < 2) {
      topUpInFreeGridPocket(
        [
          "shell_crater",
          "difficult_mud_shellscrape",
          "rubble_field",
          "shallow_stream_ford",
        ],
        2 - quotasNow.difficultEquiv,
        2.5,
        yTopSearchMax
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.smokeEquiv < 2) {
      topUpInFreeGridPocket(
        ["thick_smoke_bank"],
        2 - quotasNow.smokeEquiv,
        dzDepth + 3.25,
        symmetry === "asymmetric" ? H - dzDepth - 3.25 : H * 0.5,
        [90, 0, -25]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
  }

  if (archetype === "trench_lines" && quotasNow.trenchesEquiv < 4) {
    placeBentChevronEntrenchments(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      1
    );
    quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
  }

  if (archetype === "decimated_ruins") {
    if (quotasNow.ruinedBuildingsCount < 6) {
      const needRuins = 6 - quotasNow.ruinedBuildingsCount;
      for (let r = 0; r < needRuins; r++) {
        if (computeArchetypeQuotaSummary(ctx.terrain).ruinedBuildingsCount >= 6) {
          break;
        }
        if (
          !placeBridgePartnerUrbanStructure(
            ctx,
            board,
            dzDepth,
            symmetry,
            archetype,
            rng,
            compactUrbanRuinPool
          )
        ) {
          topUpInFreeGridPocket(
            [
              "ruin_boiler_corridor",
              "ruin_corner_storefront",
              "ruin_flatiron_wedge",
              "ruin_shattered_bastion",
            ],
            6 - computeArchetypeQuotaSummary(ctx.terrain).ruinedBuildingsCount,
            3.65,
            yTopSearchMax,
            [0, 90, 180]
          );
          break;
        }
      }
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.bridgesCount < 2) {
      snapBridgesBetweenElevatedStructures(
        ctx,
        board,
        symmetry,
        rng,
        2 - quotasNow.bridgesCount
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    for (
      let bridgeGuard = 0;
      bridgeGuard < 1 && quotasNow.bridgesCount < 2;
      bridgeGuard++
    ) {
      const addedPartner =
        placeBridgePartnerUrbanStructure(
          ctx,
          board,
          dzDepth,
          symmetry,
          archetype,
          rng,
          compactBridgePartnerPool
        ) ||
        (symmetry !== "rotational_180" &&
          placeBridgePartnerUrbanStructure(
            ctx,
            board,
            dzDepth,
            "asymmetric",
            archetype,
            rng,
            compactBridgePartnerPool
          ));
      if (!addedPartner) {
        topUpInFreeGridPocket(
          ["earthwork_artillery_berm", "trench_revetment_block", "rocky_plateau"],
          2,
          3.65,
          yTopSearchMax,
          [0, 90, 180]
        );
      }
      snapBridgesBetweenElevatedStructures(
        ctx,
        board,
        symmetry,
        rng,
        2 - quotasNow.bridgesCount
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.difficultEquiv < 2) {
      topUpInFreeGridPocket(
        ["shell_crater", "difficult_mud_shellscrape", "rubble_field"],
        2 - quotasNow.difficultEquiv,
        2.6,
        yTopSearchMax
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.linearCoverEquiv < 2) {
      topUpInFreeGridPocket(
        [
          "cover_crescent_sandbags",
          "sandbag_barricade",
          "cover_supply_strongpoint",
          "ruined_stone_wall",
        ],
        2 - quotasNow.linearCoverEquiv,
        2.6,
        yTopSearchMax,
        [-15, 0, 15]
      );
    }
  }

  // 4. Optional Decorative Tactical Satellites & 0.85"-1.10" Infantry Squeeze Shortcuts LAST
  //    (Consumes remaining free street/flank pockets without ever starving mandatory archetype quotas!)
  placeInfantrySqueezeShortcuts(
    ctx,
    board,
    dzDepth,
    symmetry,
    rng,
    symmetry === "asymmetric" ? 2 : 1
  );

  const satTarget =
    archetype === "decimated_ruins"
      ? symmetry === "asymmetric"
        ? 3
        : 2
      : symmetry === "asymmetric"
      ? 2
      : 1;
  placeTacticalSatelliteClusters(ctx, board, dzDepth, symmetry, rng, {
    prefabPool: satelliteCoverAndRubblePool,
    targetGroups: satTarget,
  });

  return {
    deploymentZones,
    terrain: ctx.terrain,
    scenarioMarkers,
  };
}

/* ============================================================================
 * Main Entrypoint: Engine-Verified v1.1 Battlefield Generator
 * ========================================================================== */

export function generateVerifiedBattlefield(
  opts: GenerateBattlefieldOptions
): GeneratedBattlefieldResult {
  const startPerf = performance.now();
  const board: BoardConfig = opts.board
    ? { width: opts.board.width, height: opts.board.height }
    : { width: 36, height: 36 };
  const archetype: BattlefieldArchetypeId = opts.archetype ?? "no_mans_land";
  const symmetry = normalizeSymmetryMode(opts.symmetry);
  const baseSeed = hashSeedInput(opts.seed ?? 101);
  const anchorObjectives = opts.anchorClaimNoMansLandObjectives ?? true;
  const expectedObjectives = anchorObjectives ? 5 : 0;

  const maxAttempts = opts.maxAttempts ?? 10;
  let bestResult: {
    subSeed: number;
    deploymentZones: DeploymentZone[];
    terrain: TerrainPiece[];
    scenarioMarkers: ScenarioMarker[];
    audit: BattlefieldAuditReport;
  } | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const subSeed =
      attempt === 1
        ? baseSeed
        : (baseSeed + Math.imul(attempt - 1, 0x9e3779b9)) >>> 0;

    const seedParityBase =
      typeof opts.seed === "number"
        ? Math.abs(Math.trunc(opts.seed))
        : baseSeed;
    const built = buildSingleCandidateBattlefield(
      board,
      archetype,
      symmetry,
      subSeed,
      anchorObjectives,
      opts.ruleset,
      seedParityBase % 2,
      attempt < maxAttempts
    );
    if (attempt < maxAttempts) {
      const quickQ = computeArchetypeQuotaSummary(built.terrain);
      const quickQuotaFail =
        (archetype === "trench_lines" && quickQ.trenchesEquiv < 4) ||
        (archetype === "decimated_ruins" &&
          (quickQ.ruinedBuildingsCount < 6 || quickQ.bridgesCount < 2)) ||
        (archetype === "no_mans_land" && quickQ.trenchesEquiv < 2);
      if (quickQuotaFail) {
        continue;
      }
    }
    const audit = auditBattlefieldGoldenRules({
      board,
      archetype,
      terrain: built.terrain,
      deploymentZones: built.deploymentZones,
      ruleset: opts.ruleset,
      expectedObjectives,
      attemptsUsed: attempt,
    });
    audit.elapsedMs = Number((performance.now() - startPerf).toFixed(2));

    if (audit.passed) {
      return {
        seed: baseSeed,
        effectiveSubSeed: subSeed,
        board,
        archetype,
        symmetry,
        deploymentZones: built.deploymentZones,
        terrain: built.terrain,
        scenarioMarkers: built.scenarioMarkers,
        audit,
      };
    }

    if (
      !bestResult ||
      audit.failures.length < bestResult.audit.failures.length
    ) {
      bestResult = {
        subSeed,
        ...built,
        audit,
      };
    }
  }

  const fallback = bestResult!;
  fallback.audit.elapsedMs = Number((performance.now() - startPerf).toFixed(2));
  return {
    seed: baseSeed,
    effectiveSubSeed: fallback.subSeed,
    board,
    archetype,
    symmetry,
    deploymentZones: fallback.deploymentZones,
    terrain: fallback.terrain,
    scenarioMarkers: fallback.scenarioMarkers,
    audit: fallback.audit,
  };
}
