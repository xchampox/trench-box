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
  TerrainPrefabDef,
} from "../../engine/types";
import {
  rectPts,
} from "./terrainPrefabs";
import {
  FORTIFICATION_PREFABS,
  HIGH_GROUND_CENTRAL_PREFAB_IDS,
  HIGH_GROUND_OUTER_PREFAB_POOL,
  isEarthworkBastionHighGroundPrefabId,
} from "./prefabs/fortificationPrefabs";
import {
  CENTRAL_OBJECTIVE_TEMPLATES_180,
  EXTENDED_CENTERPIECE_TEMPLATES_180,
  EXTENDED_CENTERPIECE_TEMPLATES_ASYM,
  OUTER_OBJECTIVE_CANDIDATE_PREFABS_36,
  OUTER_OBJECTIVE_CANDIDATE_PREFABS_48,
} from "./mapgen/objectiveFloorplans";
import {
  normalizeSymmetryMode,
  type BBox2D,
  bboxesOverlap,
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
  type ScenarioMapLayout,
  computeArchetypeQuotaSummary,
  makeAuditDummyProfile,
  makeAuditDummyState,
  countDzStagingSlotsForSide,
  evaluateDirectionalTerrainAlignment,
  evaluatePerDzStagingAndDeployability,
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
  pruneUnanchoredPlankBridges,
  snapBridgesBetweenElevatedStructures,
  tryBuildMeanderingWatercourse,
} from "./mapgen/terrainFeatures";
import {
  buildConnectedFrontlineTrenchNetwork,
  listTrenchRaiderEligibleSections,
  placeBentChevronEntrenchments,
  placeFieldsOfGloryTrenchRaiderSections,
} from "./mapgen/trenchNetwork";
import {
  computeBoardAreaScale,
  placeEdgeButtressedEarthworkSectors,
  stitchCompoundBlocksAndSatellites,
} from "./mapgen/compoundStitcher";
import {
  auditDeploymentZonePlayability,
  countDzRampedEarthworksBySide,
  populateDeploymentZones,
} from "./mapgen/dzPopulation";

const COMPACT_RAISED_PREFAB_SPECS: Record<
  string,
  { baseId: "earthwork_artillery_berm" | "rocky_plateau"; scale: number }
> = {
  compact_artillery_berm_76: {
    baseId: "earthwork_artillery_berm",
    scale: 0.76,
  },
  compact_rocky_plateau_74: {
    baseId: "rocky_plateau",
    scale: 0.74,
  },
  compact_artillery_berm_60: {
    baseId: "earthwork_artillery_berm",
    scale: 0.56,
  },
};

const compactRaisedPrefabCache = new Map<string, TerrainPrefabDef>();

function resolveCompactRaisedPrefabById(
  id: string
): TerrainPrefabDef | undefined {
  const spec = COMPACT_RAISED_PREFAB_SPECS[id];
  if (!spec) return undefined;
  const cached = compactRaisedPrefabCache.get(id);
  if (cached) return cached;
  const base = FORTIFICATION_PREFABS.find((p) => p.id === spec.baseId);
  if (!base) return undefined;
  const canonicalTag = `prefab_${spec.baseId}`;
  const scaled: TerrainPrefabDef = {
    ...base,
    id,
    parts: base.parts.map((part) => ({
      ...part,
      tags: part.tags.includes(canonicalTag)
        ? [...part.tags]
        : [...part.tags, canonicalTag],
      localPoints: part.localPoints.map((pt) => ({
        x: roundCoord(pt.x * spec.scale),
        y: roundCoord(pt.y * spec.scale),
      })),
    })),
  };
  compactRaisedPrefabCache.set(id, scaled);
  return scaled;
}

registerCustomPrefabResolver(
  (id) => resolveCompactRaisedPrefabById(id) ?? resolveKitbashPrefabById(id)
);

export * from "./mapgen/objectiveFloorplans";
export * from "./mapgen/organicVariation";
export * from "./mapgen/goldenRulesAudit";
export * from "./mapgen/kitbashRuins";
export * from "./mapgen/terrainFeatures";
export * from "./mapgen/trenchNetwork";
export * from "./mapgen/compoundStitcher";
export * from "./mapgen/dzPopulation";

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
  archetype?: BattlefieldArchetypeId;
  existingEnvelopes: readonly PlacedFootprintEnvelope[];
}): boolean {
  const {
    pieces,
    markerPos,
    isWestFlank,
    isSouthHalf,
    board,
    dzDepth,
    archetype,
    existingEnvelopes,
  } = input;
  const allPts = pieces.flatMap((p) => p.points);
  const bb = computePointsBBox(allPts);

  // 1. Preserve >= 2.72" outer 60mm flank corridor, strict NML exclusion out of DZs, & >= 1.15" inner clearance toward center
  if (isWestFlank) {
    if (bb.minX < 2.72 || bb.maxX > board.width * 0.5 - 1.15) return false;
  } else {
    if (bb.maxX > board.width - 2.72 || bb.minX < board.width * 0.5 + 1.15) {
      return false;
    }
  }
  const minNmlY = Math.max(2.2, dzDepth + 0.38);
  if (bb.minY < minNmlY || bb.maxY > board.height - minNmlY) return false;
  if (isSouthHalf && bb.maxY > board.height * 0.5 - 2.15) return false;
  if (!isSouthHalf && bb.minY < board.height * 0.5 + 2.15) return false;

  // 2. Fast O(1) envelope separation check BEFORE base-disc sampling (extra corridor room on trench_lines for cross-NML communication saps!)
  const minObjGap =
    archetype === "trench_lines"
      ? board.width >= 44
        ? 3.85
        : 3.18
      : 2.45;
  const candHull = computeConvexHull2D(allPts);
  for (const ex of existingEnvelopes) {
    if (isPolygonGapBelow(candHull, ex.hull, minObjGap, bb, ex.bbox)) {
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
  const rawCandidates = [...belfryExtras, ...baseOuterPool].filter(
    (c) => !spec.excludePrefabId || c.prefabId !== spec.excludePrefabId
  );
  // Prioritize multi-wing kitbash Objective floorplans first so flank Objectives (OBJ 1,2,4,5) spawn as rotated multi-wing ruins
  const kitbashFirst = shuffleInPlace(
    rawCandidates.filter((c) => c.prefabId.startsWith("kitbash_")),
    rng
  );
  const standardFallback = shuffleInPlace(
    rawCandidates.filter((c) => !c.prefabId.startsWith("kitbash_")),
    rng
  );
  const pool = [...kitbashFirst, ...standardFallback];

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
        0.96
      ).slice(0, 3);

      for (const rotDeg of rotCandidates) {
        // Compute exact rotated local bounding box once so we only test centers inside valid flank & equator bounds!
        const rotLocalPts = prefab.parts.flatMap((part) =>
          part.localPoints.map((lp) => localToWorld(lp, { x: 0, y: 0 }, rotDeg))
        );
        const lbb = computePointsBBox(rotLocalPts);
        const innerXMargin =
          archetype === "trench_lines"
            ? board.width >= 44
              ? 5.8
              : 7.05
            : 1.25;
        const dzFrontYMargin = Math.max(
          2.25,
          dzDepth +
            (archetype === "trench_lines"
              ? 0.65 + (preferHighSalient ? 0.2 : 0)
              : 0.45)
        );
        const equatorYMargin =
          archetype === "trench_lines" && board.width < 44 ? 2.42 : 2.18;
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
              archetype,
              existingEnvelopes: ctx.envelopes,
            })
          ) {
            return { prefabId: entry.prefabId, rotDeg, center, pieces };
          }
        }
      }
    }
  }

  // Guaranteed safe off-axis multi-wing kitbash fallback strictly inside No Man's Land
  ctx.seq = savedSeq;
  const fallbackPrefabId = "kitbash_ruin_l_wing_v0";
  const fallbackXEdge = board.width < 44 ? 6.15 : 6.85;
  const fallbackCenter = {
    x: spec.isWestFlank ? fallbackXEdge : board.width - fallbackXEdge,
    y: roundCoord(spec.markerPos.y),
  };
  const fallbackSkew = spec.isWestFlank ? 11 : -11;
  const fallbackRot = normalizeDegrees(
    (spec.isSouthHalf ? 0 : 180) + fallbackSkew
  );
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

/**
 * Strictly prevents floating linear sandbag/stone/curtain bumper strips from spawning
 * along the South or North Deployment Zone boundary lines (`|y - dzDepth| <= 1.35"`).
 */
function wouldCreateCollinearDzWallRow(
  existingTerrain: readonly TerrainPiece[],
  candCenterY: number,
  prefabId: string,
  board: BoardConfig,
  dzDepth: number,
  rotDeg: number
): boolean {
  const isLinearDzWall =
    prefabId === "sandbag_barricade" ||
    prefabId === "ruined_stone_wall" ||
    prefabId === "high_curtain_wall" ||
    prefabId === "cover_crescent_sandbags";
  if (!isLinearDzWall) return false;

  const nearSouthLine = Math.abs(candCenterY - dzDepth) <= 1.35;
  const nearNorthLine = Math.abs(candCenterY - (board.height - dzDepth)) <= 1.35;
  if (nearSouthLine || nearNorthLine) {
    return true;
  }

  void existingTerrain;
  void rotDeg;
  return false;
}

function closeOpenSightCorridorsAndStagingGaps(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  ruleset: RulesetConstants,
  rng: () => number,
  allowDzTerrain = true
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
    const localSouthCov: TerrainPiece[] = [];
    const localNorthCov: TerrainPiece[] = [];
    for (let i = 0; i < entries.length; i++) {
      const { piece: p, bb } = entries[i];
      if (p.tags.includes("smoke") || !p.tags.includes("cover")) {
        continue;
      }
      if (colX + 1.1 < bb.minX || colX - 1.1 > bb.maxX) continue;
      if (ySouthProbe + 1.1 >= bb.minY && ySouthProbe - 1.1 <= bb.maxY) {
        localSouthCov.push(p);
      }
      if (yNorthProbe + 1.1 >= bb.minY && yNorthProbe - 1.1 <= bb.maxY) {
        localNorthCov.push(p);
      }
    }
    if (
      localNorthCov.length > 0 &&
      evaluateTargetCover25D({
        observerProfile: obsSouth32,
        observerState: sPos,
        targetProfile: obsNorth32,
        targetState: nPos,
        terrain: localNorthCov,
        statusFlags: ruleset.statusFlags,
      }).hasCover
    ) {
      return true;
    }
    return (
      localSouthCov.length > 0 &&
      evaluateTargetCover25D({
        observerProfile: obsNorth32,
        observerState: nPos,
        targetProfile: obsSouth32,
        targetState: sPos,
        terrain: localSouthCov,
        statusFlags: ruleset.statusFlags,
      }).hasCover
    );
  };

  let losSnap = getLosEntries();
  const openColumns: number[] = [];
  for (let x = 2.0; x <= W - 2.0 + 1e-4; x += 2.0) {
    if (!isColumnProtectedFast(x, losSnap)) {
      openColumns.push(x);
    }
  }

  shuffleInPlace(openColumns, rng);
  // Process interior NML corridors BEFORE outer flank columns so outer flanks never consume the 36x36 <=3 smoke cap
  // when an interior sap corridor (e.g. trench_lines x=10..12 / 24..26) needs a smoke plume!
  const interiorCols = openColumns.filter((x) => x > 4.6 && x < W - 4.6);
  const outerFlankCols = openColumns.filter((x) => x <= 4.6 || x >= W - 4.6);
  const orderedOpenColumns = [...interiorCols, ...outerFlankCols];

  // Close open sightline columns with NML Smoke Banks (strictly inside y in [dzDepth+2", H-dzDepth-2"]),
  // 3.5" High Curtain Walls, 4.5" Shrines, or flush DZ-apron Sandbag Cover!
  for (const colX of orderedOpenColumns) {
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
      // Mid-NML solid flank blockers (between SW & NW / SE & NE Objectives) so outer flank columns close cleanly even when 36x36 <=3 smoke cap is full!
      for (const midYOff of [-2.35, -1.45, 1.45, 2.35]) {
        const my = roundCoord(H * 0.5 + midYOff + (rng() - 0.5) * 0.25);
        for (const [pid, fx] of [
          ["desecrated_shrine", 3.1],
          ["landmark_felled_statue", 3.35],
          ["landmark_wrecked_tank", 3.55],
        ] as const) {
          const sx = roundCoord(
            colX < W * 0.5
              ? fx + (rng() - 0.5) * 0.2
              : W - fx + (rng() - 0.5) * 0.2
          );
          candidateTries.push({
            prefabId: pid,
            x: sx,
            y: my,
            rot: [-12, 0, 12][Math.floor(rng() * 3)],
          });
        }
      }
      // Organic L-wall strongpoint or deep-DZ angled cover (never horizontal bumper strips on y = dzDepth!)
      if (allowDzTerrain) {
        for (const apronDy of [-1.45, -1.95, 2.15]) {
          const ay = roundCoord(ySouthProbe + apronDy + (rng() - 0.5) * 0.14);
          if (ay < 2.2) continue;
          const sx = roundCoord(
            Math.max(
              3.85,
              Math.min(
                W - 3.85,
                (colX < W * 0.5 ? 4.25 : W - 4.25) + (rng() - 0.5) * 0.35
              )
            )
          );
          if (Math.abs(sx - colX) > 3.0) continue;
          candidateTries.push({
            prefabId: "cover_supply_strongpoint",
            x: sx,
            y: ay,
            rot: [-18, -10, 10, 18][Math.floor(rng() * 4)],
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
      for (let t = 0; t < 5; t++) {
        const basePocketY =
          t >= 3
            ? H * 0.5 - (t === 3 ? 1.45 : 2.55) + (rng() - 0.5) * 0.35
            : ySouthProbe +
              1.85 +
              (t / 2) * Math.max(1.8, H * 0.5 - 1.4 - (ySouthProbe + 1.85)) +
              (rng() - 0.5) * 0.6;
        const pocketY = roundCoord(t === 2 ? H - basePocketY : basePocketY);
        const pid = solidBlockerPool[(t + Math.floor(rng() * 2)) % solidBlockerPool.length];
        const dxSlide = t === 4 ? (rng() < 0.5 ? -1.15 : 1.15) : (rng() - 0.5) * 0.65;
        const cx = roundCoord(
          Math.max(4.2, Math.min(W - 4.2, colX + dxSlide))
        );
        candidateTries.push({
          prefabId: pid,
          x: cx,
          y: pocketY,
          rot: [-20, 0, 20][t % 3],
        });
      }
      shuffleInPlace(candidateTries, rng);
      if (allowDzTerrain) {
        // Organic L-wall strongpoint deeper inside DZ or deeper inside NML (never floating DZ-line sandbag bumpers!)
        for (const apronDy of [-1.45, -1.95, 2.35]) {
          const ay = roundCoord(ySouthProbe + apronDy + (rng() - 0.5) * 0.16);
          if (ay < 2.2) continue;
          for (const dxSlide of [0, -1.05, 1.05]) {
            const sx = roundCoord(
              Math.max(4.0, Math.min(W - 4.0, colX + dxSlide + (rng() - 0.5) * 0.35))
            );
            if (Math.abs(sx - colX) > 2.35) continue;
            candidateTries.push({
              prefabId: "cover_supply_strongpoint",
              x: sx,
              y: ay,
              rot: [-18, -10, 10, 18][Math.floor(rng() * 4)],
            });
          }
        }
      }
    }

    const maxSmokeClouds = W < 44 ? 3 : 5;
    const countSmokeClouds = (): number =>
      ctx.terrain.filter((p) => p.tags.includes("smoke")).length;

    const isLowBufferSightPrefab = (pid: string): boolean =>
      pid === "thick_smoke_bank" ||
      pid === "sandbag_barricade" ||
      pid === "cover_crescent_sandbags";

    const tryCandidateList = (
      symMode: MatchSymmetryMode,
      flipToNorth = false
    ): boolean => {
      for (const tr of candidateTries) {
        if (tr.prefabId === "thick_smoke_bank") {
          const isCenterSmoke =
            Math.abs(tr.x - W * 0.5) < 0.15 && Math.abs(tr.y - H * 0.5) < 0.15;
          const smokeAdd =
            symMode === "asymmetric" || isCenterSmoke ? 1 : 2;
          if (countSmokeClouds() + smokeAdd > maxSmokeClouds) {
            continue;
          }
        }
        const savedTerrainLen = ctx.terrain.length;
        const savedEnvLen = ctx.envelopes.length;
        const savedSeq = ctx.seq;
        const ty = flipToNorth ? roundCoord(H - tr.y) : tr.y;
        if (tr.prefabId === "earthwork_artillery_berm") {
          const dzEarths = countDzRampedEarthworksBySide(
            ctx.terrain,
            board,
            dzDepth
          );
          const nearSouthDz = ty < dzDepth + 2.1;
          const nearNorthDz = ty > H - dzDepth - 2.1;
          if (
            (nearSouthDz && dzEarths.south >= 1) ||
            (nearNorthDz && dzEarths.north >= 1) ||
            (symMode !== "asymmetric" &&
              (nearSouthDz || nearNorthDz) &&
              (dzEarths.south >= 1 || dzEarths.north >= 1))
          ) {
            continue;
          }
        }
        if (
          wouldCreateCollinearDzWallRow(
            ctx.terrain,
            ty,
            tr.prefabId,
            board,
            dzDepth,
            tr.rot
          )
        ) {
          continue;
        }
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
            allowDeploymentZoneTerrain: allowDzTerrain,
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
    if (!placed && allowDzTerrain) {
      // Compact organic L-wall strongpoint fallback inside DZ / NML (strictly clear of y = dzDepth bumper band!)
      const fallbackPrefabs = ["cover_supply_strongpoint"] as const;
      const fallbackRots = [-18, 0, 18];
      for (const fbPid of fallbackPrefabs) {
        if (placed) break;
        const minFlankX = 3.85;
        const baseFx = isOuterFlankCol
          ? colX < W * 0.5
            ? minFlankX
            : W - minFlankX
          : Math.max(minFlankX, Math.min(W - minFlankX, colX));
        for (const flipNorth of [false, true]) {
          if (placed) break;
          if (flipNorth && symmetry === "rotational_180") continue;
          for (const rot of fallbackRots) {
            if (placed) break;
            for (const dxOff of isOuterFlankCol ? [0, 0.55] : [0, -0.85, 0.85]) {
              if (placed) break;
              const fx = roundCoord(
                Math.max(minFlankX - 0.05, Math.min(W - (minFlankX - 0.05), baseFx + dxOff))
              );
              for (const dy of [-1.45, -1.95, 2.35, 3.15]) {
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
                    southPrefabId: fbPid,
                    center: { x: fx, y: cy },
                    rotDeg: flipNorth ? normalizeDegrees(rot + 180) : rot,
                    buildingBufferInches: 0.03,
                    scatterBufferInches: 0.03,
                    allowDeploymentZoneTerrain: allowDzTerrain,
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
      // Final mid-NML shrine/statue/wall fallback if DZ apron is occupied (e.g. firebay hub / sap mouth)
      if (!placed) {
        const mode: MatchSymmetryMode =
          symmetry === "rotational_180" ? "rotational_180" : "asymmetric";
        const xTries = isOuterFlankCol
          ? [roundCoord(colX < W * 0.5 ? 3.05 : W - 3.05)]
          : [
              roundCoord(colX),
              roundCoord(Math.max(3.5, colX - 0.55)),
              roundCoord(Math.min(W - 3.5, colX + 0.55)),
              roundCoord(Math.max(3.5, colX - 1.15)),
              roundCoord(Math.min(W - 3.5, colX + 1.15)),
              roundCoord(Math.max(4.2, colX - 1.75)),
              roundCoord(Math.min(W - 4.2, colX + 1.75)),
              roundCoord(Math.max(4.8, colX - 2.25)),
              roundCoord(Math.min(W - 4.8, colX + 2.25)),
            ];
        const yTries = [
          roundCoord(H * 0.5),
          roundCoord(H * 0.5 - 0.85),
          roundCoord(H * 0.5 - 1.55),
          roundCoord(H * 0.5 - 2.45),
          roundCoord(dzDepth + 2.15),
          roundCoord(dzDepth + 3.65),
          roundCoord(H * 0.5 + 0.85),
          roundCoord(H - dzDepth - 2.15),
          roundCoord(H - dzDepth - 3.65),
        ];
        const nmlBlockerIds = isOuterFlankCol
          ? (["desecrated_shrine"] as const)
          : ([
              "landmark_wrecked_tank",
              "landmark_felled_statue",
              "desecrated_shrine",
              "high_curtain_wall",
            ] as const);
        for (const blkId of nmlBlockerIds) {
          if (placed) break;
          for (const fx of xTries) {
            if (placed) break;
            if (
              Math.abs(fx - colX) > 1.85 &&
              blkId !== "high_curtain_wall" &&
              blkId !== "landmark_wrecked_tank" &&
              blkId !== "landmark_felled_statue"
            ) {
              continue;
            }
            for (const my of yTries) {
              if (blkId === "high_curtain_wall" && Math.abs(my - H * 0.5) < 0.95) {
                continue;
              }
              const savedTerrainLen = ctx.terrain.length;
              const savedEnvLen = ctx.envelopes.length;
              const savedSeq = ctx.seq;
              if (
                tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
                  southPrefabId: blkId,
                  center: { x: fx, y: my },
                  rotDeg: 0,
                  buildingBufferInches: 0.05,
                  scatterBufferInches: 0.05,
                  allowDeploymentZoneTerrain: allowDzTerrain,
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
  // by placing 1-6 DZ-frontage organic cover barricades if diagonal sightlines left a DZ under-protected.
  for (let guardPass = 0; guardPass < 6; guardPass++) {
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

    // Audit probes cells at x = 2.0 + k * 2.6 (k = 0..12 -> West-biased on 36x36).
    // Under rotational_180, placing South at `W - cx` puts its 180° North mirror directly in front of North's `cx` cells!
    const rawAuditCols: number[] = [];
    for (let k = 0; k <= 12; k++) {
      const gx = 2.0 + k * 2.6;
      if (gx <= W - 2.0 + 1e-4) {
        const targetX = needNorthUnder180 ? W - gx : gx;
        rawAuditCols.push(Math.max(3.85, Math.min(W - 3.85, targetX)));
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
    // Prefer NML frontage (`dzDepth + 1.75..3.55`, strictly clear of the `|y - dzDepth| <= 1.35"`
    // floating bumper ban AND zero impact on DZ walkable/rear-edge/exit playability) so a single
    // barricade screens all 3 DZ staging rows (`dzDepth-1.4`, `dzDepth/2`, `1.45`) simultaneously,
    // falling back to staggered interior DZ pockets only when needed.
    const yOffsets = allowDzTerrain
      ? [
          dzDepth + 1.75,
          dzDepth + 2.65,
          dzDepth + 3.55,
          Math.max(2.35, dzDepth - 1.75),
          Math.max(2.35, dzDepth - 2.35),
          Math.max(2.35, dzDepth - 0.95),
        ]
      : [dzDepth + 1.75, dzDepth + 2.65, dzDepth + 3.55, dzDepth + 4.25];
    let addedBarricade = false;
    let stagingChecksThisPass = 0;
    const maxChecksThisPass = 26;
    for (const bufTry of [0.05, 0.02] as const) {
      if (addedBarricade || stagingChecksThisPass >= maxChecksThisPass) break;
      for (const pid of [
        "cover_supply_strongpoint",
        "desecrated_shrine",
        "cover_crescent_sandbags",
        "high_curtain_wall",
        "sandbag_barricade",
      ] as const) {
        if (addedBarricade || stagingChecksThisPass >= maxChecksThisPass) break;
        const bldgBufForPid =
          pid === "desecrated_shrine" || pid === "high_curtain_wall"
            ? bufTry === 0.02
              ? 1.65
              : 2.65
            : bufTry;
        for (const cxRaw of xCandidates) {
          if (addedBarricade || stagingChecksThisPass >= maxChecksThisPass) break;
          const cx = roundCoord(
            Math.max(3.85, Math.min(W - 3.85, cxRaw + (rng() - 0.5) * 0.35))
          );
          for (const baseY of yOffsets) {
            if (addedBarricade || stagingChecksThisPass >= maxChecksThisPass) break;
            const cy = roundCoord(needNorthOnly ? H - baseY : baseY);
            const rotChoice = [-22, -14, 14, 22][Math.floor(rng() * 4)];
            if (
              wouldCreateCollinearDzWallRow(
                ctx.terrain,
                cy,
                pid,
                board,
                dzDepth,
                rotChoice
              )
            ) {
              continue;
            }
            const mode: MatchSymmetryMode = needNorthOnly
              ? "asymmetric"
              : symmetry;
            const savedLen = ctx.terrain.length;
            const savedEnv = ctx.envelopes.length;
            const savedSeq = ctx.seq;
            if (
              tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
                southPrefabId: pid,
                northPrefabId: pid,
                center: { x: cx, y: cy },
                rotDeg: rotChoice,
                buildingBufferInches: bldgBufForPid,
                scatterBufferInches: bufTry,
                allowInDz: allowDzTerrain,
                allowDeploymentZoneTerrain: allowDzTerrain,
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
                    rotDeg: rotChoice,
                    buildingBufferInches: bldgBufForPid,
                    scatterBufferInches: bufTry,
                    allowInDz: allowDzTerrain,
                    allowDeploymentZoneTerrain: allowDzTerrain,
                  }
                ))
            ) {
              stagingChecksThisPass += 1;
              if (allowDzTerrain && baseY < dzDepth) {
                const dp = auditDeploymentZonePlayability(
                  ctx.terrain,
                  board,
                  dzDepth
                );
                if (
                  dp.south.walkableRatio < 0.6 ||
                  dp.north.walkableRatio < 0.6 ||
                  dp.south.rearEdgeClearRatio < 0.5 ||
                  dp.north.rearEdgeClearRatio < 0.5 ||
                  dp.south.independentExitLanes < 2 ||
                  dp.north.independentExitLanes < 2
                ) {
                  ctx.terrain.length = savedLen;
                  ctx.envelopes.length = savedEnv;
                  ctx.seq = savedSeq;
                  continue;
                }
              }
              const nextLos = getLosEntries().map((e) => e.piece);
              const nextSouth = countDzStagingSlotsForSide(
                "south",
                board,
                dzDepth,
                ctx.terrain,
                nextLos,
                ruleset
              ).protectedSlots;
              const nextNorth = countDzStagingSlotsForSide(
                "north",
                board,
                dzDepth,
                ctx.terrain,
                nextLos,
                ruleset
              ).protectedSlots;
              const improvedTarget =
                (southProtected < 8 && nextSouth > southProtected && nextNorth >= Math.min(8, northProtected)) ||
                (northProtected < 8 && nextNorth > northProtected && nextSouth >= Math.min(8, southProtected));
              if (improvedTarget) {
                addedBarricade = true;
                break;
              }
              ctx.terrain.length = savedLen;
              ctx.envelopes.length = savedEnv;
              ctx.seq = savedSeq;
            }
          }
        }
      }
    }
    if (!addedBarricade) break;
  }
}

/**
 * Guarantees `2–3` non-hazardous, non-trench staging pieces inside EACH `12"` Deployment Zone
 * (both South DZ and North DZ independently, even in `asymmetric` mode using distinct prefabs
 * and staggered flank bands so neither DZ ever rolls empty), while preserving `>= 78%` (`>= 75%`)
 * deployable DZ area.
 */
function ensureTwelveInchPerDzStaging(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number
): void {
  if (dzDepth < 10) return;
  const W = board.width;
  const H = board.height;

  const baseStagingPool =
    archetype === "trench_lines"
      ? [
          "cover_supply_strongpoint",
          "cover_crescent_sandbags",
          "sandbag_barricade",
          "ruined_stone_wall",
          "desecrated_shrine",
          "landmark_wrecked_tank",
          "earthwork_artillery_berm",
        ]
      : [
          "earthwork_artillery_berm",
          "cover_supply_strongpoint",
          "cover_crescent_sandbags",
          "sandbag_barricade",
          "ruined_stone_wall",
          "high_curtain_wall",
          "desecrated_shrine",
          "landmark_wrecked_tank",
        ];

  const southYMin = archetype === "trench_lines" ? 2.85 : 3.6;
  const southYMax = archetype === "trench_lines" ? 5.15 : dzDepth - 2.35;
  const flankBands: Array<[number, number]> = [
    [5.8, W * 0.31],
    [W * 0.38, W * 0.62],
    [W * 0.69, W - 5.8],
  ];

  const targetSouth = rng() < 0.52 ? 2 : 3;
  const targetNorth =
    symmetry === "asymmetric" ? (rng() < 0.52 ? 2 : 3) : targetSouth;

  const buildSideCandidates = (isNorth: boolean): Point2D[] => {
    const bands = shuffleInPlace([...flankBands], rng);
    const pts: Point2D[] = [];
    for (let pass = 0; pass < 4; pass++) {
      for (const [bxMin, bxMax] of bands) {
        const cx = roundCoord(bxMin + rng() * Math.max(0.5, bxMax - bxMin));
        const rawSouthY =
          southYMin + rng() * Math.max(0.4, southYMax - southYMin);
        const cy = roundCoord(isNorth ? H - rawSouthY : rawSouthY);
        pts.push({ x: cx, y: cy });
      }
    }
    return pts;
  };

  if (symmetry !== "asymmetric") {
    const pairedPool = shuffleInPlace([...baseStagingPool], rng);
    const northAltPool = shuffleInPlace([...baseStagingPool], rng);
    const candPts = buildSideCandidates(false);
    let pickIdx = 0;
    for (const buf of [0.22, 0.08] as const) {
      let snap = evaluatePerDzStagingAndDeployability(ctx.terrain, board, dzDepth);
      if (
        snap.southStagingCount >= targetSouth &&
        snap.northStagingCount >= targetNorth
      ) {
        break;
      }
      for (const pt of candPts) {
        snap = evaluatePerDzStagingAndDeployability(ctx.terrain, board, dzDepth);
        if (
          snap.southStagingCount >= targetSouth &&
          snap.northStagingCount >= targetNorth
        ) {
          break;
        }
        for (let k = 0; k < pairedPool.length; k++) {
          const sPid = pairedPool[(pickIdx + k) % pairedPool.length];
          const nPid =
            symmetry === "quasi_symmetric"
              ? northAltPool[(pickIdx + k + 1) % northAltPool.length]
              : sPid;
          const savedLen = ctx.terrain.length;
          const savedEnv = ctx.envelopes.length;
          const savedSeq = ctx.seq;
          const rot = [-20, -10, 0, 10, 20][Math.floor(rng() * 5)];
          if (
            tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symmetry, rng, {
              southPrefabId: sPid,
              northPrefabId: nPid,
              center: pt,
              rotDeg: rot,
              buildingBufferInches: buf,
              scatterBufferInches: buf,
            })
          ) {
            const dzEarthsAfter = countDzRampedEarthworksBySide(
              ctx.terrain,
              board,
              dzDepth
            );
            const after = evaluatePerDzStagingAndDeployability(
              ctx.terrain,
              board,
              dzDepth
            );
            if (
              dzEarthsAfter.south <= 1 &&
              dzEarthsAfter.north <= 1 &&
              after.southDeployableRatio >= 0.78 &&
              after.northDeployableRatio >= 0.78 &&
              after.southStagingCount > snap.southStagingCount &&
              after.northStagingCount > snap.northStagingCount
            ) {
              pickIdx += 1;
              break;
            }
            ctx.terrain.length = savedLen;
            ctx.envelopes.length = savedEnv;
            ctx.seq = savedSeq;
          }
        }
      }
    }
  }

  // Independent per-DZ pass for `asymmetric` (and safety top-up for `quasi_symmetric` if one side fell short of 2)
  if (symmetry !== "rotational_180") {
    const southPool = shuffleInPlace([...baseStagingPool], rng);
    const usedSouthPrefabs = new Set<string>();

    const topUpSingleDz = (isNorth: boolean, minWanted: number): void => {
      const sidePool = isNorth
        ? [
            ...shuffleInPlace(
              baseStagingPool.filter((id) => !usedSouthPrefabs.has(id)),
              rng
            ),
            ...shuffleInPlace(
              baseStagingPool.filter((id) => usedSouthPrefabs.has(id)),
              rng
            ),
          ]
        : southPool;
      const candPts = buildSideCandidates(isNorth);
      let pickIdx = 0;

      for (const buf of [0.22, 0.08, 0.04] as const) {
        let snap = evaluatePerDzStagingAndDeployability(
          ctx.terrain,
          board,
          dzDepth
        );
        const curCount = isNorth
          ? snap.northStagingCount
          : snap.southStagingCount;
        if (curCount >= minWanted) break;

        for (const pt of candPts) {
          snap = evaluatePerDzStagingAndDeployability(
            ctx.terrain,
            board,
            dzDepth
          );
          const countNow = isNorth
            ? snap.northStagingCount
            : snap.southStagingCount;
          if (countNow >= minWanted) break;

          for (let k = 0; k < sidePool.length; k++) {
            const pid = sidePool[(pickIdx + k) % sidePool.length];
            if (pid === "earthwork_artillery_berm") {
              const dzEarths = countDzRampedEarthworksBySide(
                ctx.terrain,
                board,
                dzDepth
              );
              if ((isNorth ? dzEarths.north : dzEarths.south) >= 1) {
                continue;
              }
            }
            const savedLen = ctx.terrain.length;
            const savedEnv = ctx.envelopes.length;
            const savedSeq = ctx.seq;
            const baseRot = isNorth ? 180 : 0;
            const rot = normalizeDegrees(
              baseRot + [-22, -10, 0, 10, 22][Math.floor(rng() * 5)]
            );
            if (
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
                  buildingBufferInches: buf,
                  scatterBufferInches: buf,
                }
              )
            ) {
              const after = evaluatePerDzStagingAndDeployability(
                ctx.terrain,
                board,
                dzDepth
              );
              const afterCount = isNorth
                ? after.northStagingCount
                : after.southStagingCount;
              const afterRatio = isNorth
                ? after.northDeployableRatio
                : after.southDeployableRatio;
              if (afterRatio >= 0.78 && afterCount > countNow) {
                if (!isNorth) usedSouthPrefabs.add(pid);
                pickIdx += 1;
                break;
              }
              ctx.terrain.length = savedLen;
              ctx.envelopes.length = savedEnv;
              ctx.seq = savedSeq;
            }
          }
        }
      }
    };

    topUpSingleDz(false, symmetry === "asymmetric" ? targetSouth : 2);
    topUpSingleDz(true, symmetry === "asymmetric" ? targetNorth : 2);
  }
}

/* ============================================================================
 * Quota-First Raised Ground Fallback for Tight 36x36 `trench_lines` NML Pockets
 * ========================================================================== */

function ensureTrenchLinesRaisedGroundQuota(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  deploymentZones: DeploymentZone[],
  ruleset: RulesetConstants,
  expectedObjectives: number,
  rng: () => number
): boolean {
  if (computeArchetypeQuotaSummary(ctx.terrain).raisedGroundEquiv >= 1) {
    return true;
  }
  const W = board.width;
  const H = board.height;
  const halfH = H * 0.5;
  const yLow = dzDepth + 1.85;
  const ySouthHigh = halfH - 1.45;
  const yNorthLow = halfH + 1.45;
  const yHigh = H - dzDepth - 1.85;

  const isPocketSeedFree = (gx: number, gy: number): boolean =>
    !ctx.envelopes.some(
      (env) =>
        !env.isBridge &&
        gx > env.bbox.minX - 0.35 &&
        gx < env.bbox.maxX + 0.35 &&
        gy > env.bbox.minY - 0.35 &&
        gy < env.bbox.maxY + 0.35
    );

  const apronCandidates: Point2D[] = [];
  // 1. Offset central-South (and central-North in asymmetric) NML aprons so adjacent space stays open for landmarks & hazards
  for (const cy of [
    dzDepth + 2.55,
    dzDepth + 3.1,
    dzDepth + 3.65,
    dzDepth + 4.15,
  ]) {
    if (cy > ySouthHigh) continue;
    for (const cx of [
      W * 0.5 - 2.35,
      W * 0.5 + 2.35,
      W * 0.5 - 1.35,
      W * 0.5 + 1.35,
      W * 0.5,
    ]) {
      const jx = roundCoord(cx + (rng() - 0.5) * 0.45);
      const jy = roundCoord(cy + (rng() - 0.5) * 0.3);
      if (isPocketSeedFree(jx, jy)) {
        apronCandidates.push({ x: jx, y: jy });
      }
      if (symmetry === "asymmetric") {
        const ny = roundCoord(H - jy);
        if (ny >= yNorthLow && ny <= yHigh && isPocketSeedFree(jx, ny)) {
          apronCandidates.push({ x: jx, y: ny });
        }
      }
    }
  }
  const flankCandidates: Point2D[] = [];
  // 2. Open outer flank NML pockets (between Objectives 1/4 or 2/5)
  for (const cy of [
    halfH - 2.4,
    halfH - 1.55,
    ...(symmetry === "asymmetric" ? [halfH + 1.55, halfH + 2.4] : []),
  ]) {
    if (cy < yLow || cy > yHigh) continue;
    for (const cx of [4.2, 5.8, 7.5, W - 7.5, W - 5.8, W - 4.2]) {
      const jx = roundCoord(cx + (rng() - 0.5) * 0.4);
      const jy = roundCoord(cy + (rng() - 0.5) * 0.3);
      if (isPocketSeedFree(jx, jy)) {
        flankCandidates.push({ x: jx, y: jy });
      }
    }
  }
  shuffleInPlace(apronCandidates, rng);
  shuffleInPlace(flankCandidates, rng);
  const priorityCandidates: Point2D[] =
    symmetry === "rotational_180" && W < 44
      ? [...flankCandidates, ...apronCandidates]
      : [...apronCandidates, ...flankCandidates];

  const gridCandidates: Point2D[] = [];
  const yScanMax = symmetry === "asymmetric" ? yHigh : ySouthHigh;
  for (let gy = yLow; gy <= yScanMax + 1e-3; gy += 1.55) {
    if (Math.abs(gy - halfH) < 1.35) continue;
    for (let gx = 3.8; gx <= W - 3.8 + 1e-3; gx += 1.9) {
      if (isPocketSeedFree(gx, gy)) {
        gridCandidates.push({
          x: roundCoord(
            Math.max(3.6, Math.min(W - 3.6, gx + (rng() - 0.5) * 0.45))
          ),
          y: roundCoord(gy),
        });
      }
    }
  }
  if (symmetry === "quasi_symmetric") {
    for (let gy = yNorthLow; gy <= yHigh + 1e-3; gy += 1.75) {
      for (let gx = 3.8; gx <= W - 3.8 + 1e-3; gx += 2.1) {
        if (isPocketSeedFree(gx, gy)) {
          gridCandidates.push({ x: roundCoord(gx), y: roundCoord(gy) });
        }
      }
    }
  }

  shuffleInPlace(gridCandidates, rng);
  const allPts = [...priorityCandidates, ...gridCandidates].slice(0, 14);

  const tiers: Array<{
    prefabIds: readonly string[];
    bldgBuf: number | undefined;
    scatBuf: number;
    preferSingleOnQuasi: boolean;
    allowQuasiSingle: boolean;
    needsLaneAudit: boolean;
  }> =
    W < 44
      ? [
          {
            prefabIds: [
              "compact_artillery_berm_60",
              "compact_artillery_berm_76",
              "compact_rocky_plateau_74",
            ],
            bldgBuf: 2.42,
            scatBuf: 0.36,
            preferSingleOnQuasi: true,
            allowQuasiSingle: true,
            needsLaneAudit: false,
          },
          {
            prefabIds: [
              "compact_artillery_berm_60",
              "compact_artillery_berm_76",
              "compact_rocky_plateau_74",
            ],
            bldgBuf: 1.45,
            scatBuf: 0.3,
            preferSingleOnQuasi: true,
            allowQuasiSingle: true,
            needsLaneAudit: false,
          },
        ]
      : [
          {
            prefabIds:
              rng() < 0.5
                ? ["earthwork_artillery_berm", "rocky_plateau"]
                : ["rocky_plateau", "earthwork_artillery_berm"],
            bldgBuf: 1.75,
            scatBuf: 0.38,
            preferSingleOnQuasi: true,
            allowQuasiSingle: true,
            needsLaneAudit: false,
          },
          {
            prefabIds: [
              "compact_artillery_berm_76",
              "compact_artillery_berm_60",
            ],
            bldgBuf: 1.45,
            scatBuf: 0.32,
            preferSingleOnQuasi: true,
            allowQuasiSingle: true,
            needsLaneAudit: false,
          },
        ];

  const yawOffsets = [0, -15, 15];
  let laneAuditsUsed = 0;

  const verifyRaisedPlacementClean = (
    addedPieces: TerrainPiece[],
    needsLaneAudit: boolean
  ): boolean => {
    const dirEntries = evaluateDirectionalTerrainAlignment(
      addedPieces,
      board,
      dzDepth
    );
    if (!dirEntries.every((e) => e.passed)) {
      return false;
    }
    if (!needsLaneAudit) {
      return true;
    }
    laneAuditsUsed += 1;
    const qa = auditBattlefieldGoldenRules({
      board,
      archetype: "trench_lines",
      terrain: ctx.terrain,
      deploymentZones,
      ruleset,
      expectedObjectives,
    });
    return (
      qa.solidOverlapClean &&
      qa.outerEdgeMarginClean &&
      qa.trenchStepClean &&
      qa.saint60mmReachableObjectives >= expectedObjectives &&
      qa.saint60mmDistinctCrossingRoutes >= 2 &&
      qa.southProtectedDzSlots >= 8 &&
      qa.northProtectedDzSlots >= 8
    );
  };

  for (const tier of tiers) {
    for (const pt of allPts) {
      for (const pid of tier.prefabIds) {
        for (const yaw of yawOffsets) {
          const rotForPt =
            pt.y > halfH ? normalizeDegrees(180 + yaw) : normalizeDegrees(yaw);
          const modesToTry: MatchSymmetryMode[] =
            pt.y <= ySouthHigh + 0.05
              ? tier.preferSingleOnQuasi && symmetry === "quasi_symmetric"
                ? ["asymmetric"]
                : tier.allowQuasiSingle && symmetry === "quasi_symmetric"
                ? ["quasi_symmetric", "asymmetric"]
                : [symmetry]
              : symmetry === "asymmetric" ||
                (tier.allowQuasiSingle && symmetry === "quasi_symmetric")
              ? ["asymmetric"]
              : [];

          for (const mode of modesToTry) {
            const prevTerrainLen = ctx.terrain.length;
            const prevEnvLen = ctx.envelopes.length;
            const prevSeq = ctx.seq;

            if (
              tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
                southPrefabId: pid,
                center: pt,
                rotDeg: mode === "asymmetric" ? rotForPt : normalizeDegrees(yaw),
                buildingBufferInches: tier.bldgBuf,
                scatterBufferInches: tier.scatBuf,
              })
            ) {
              const added = ctx.terrain.slice(prevTerrainLen);
              if (verifyRaisedPlacementClean(added, tier.needsLaneAudit)) {
                return true;
              }
              ctx.terrain.length = prevTerrainLen;
              ctx.envelopes.length = prevEnvLen;
              ctx.seq = prevSeq;
              if (laneAuditsUsed >= 1) break;
            }
          }
          if (laneAuditsUsed >= 1) break;
        }
        if (laneAuditsUsed >= 1) break;
      }
      if (laneAuditsUsed >= 1) break;
    }
  }
  return computeArchetypeQuotaSummary(ctx.terrain).raisedGroundEquiv >= 1;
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
  allowEarlyQuotaAbort = false,
  attemptNumber = 1,
  scenarioLayout: ScenarioMapLayout = "claim_no_mans_land",
  allowDzTerrain = true,
  preferHighTrenchSalientParity?: boolean
): {
  deploymentZones: DeploymentZone[];
  terrain: TerrainPiece[];
  scenarioMarkers: ScenarioMarker[];
} {
  const rng = createMulberry32(subSeed);
  const W = board.width;
  const H = board.height;
  // Scenario VIII (*From Below*, p. 91) uses 28" NML gap (4" DZs on 36"x36"); all others use 24" NML gap (6" DZs).
  const dzDepth =
    scenarioLayout === "from_below" ? (H - 28) / 2 : (H - 24) / 2;
  const relaxOptional = attemptNumber >= 4;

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

  const countStandaloneNmlTrenches = (): number => {
    const nets = new Set<string>();
    for (const p of ctx.terrain) {
      if (!p.tags.includes("trench") || p.tags.includes("frontline_dz_trench")) {
        continue;
      }
      const net = p.tags.find((t) => t.startsWith("trench_net_")) ?? p.id;
      if (net === "trench_net_1" && p.tags.includes("communication_sap")) {
        continue;
      }
      nets.add(net);
    }
    return nets.size;
  };

  // Advance seed RNG once to preserve deterministic topology stream, then select varied central Objective template
  rng();
  const centralPool =
    archetype === "trench_lines" && W < 44
      ? [
          ...CENTRAL_OBJECTIVE_TEMPLATES_180,
          ...(symmetry !== "rotational_180"
            ? EXTENDED_CENTERPIECE_TEMPLATES_ASYM
            : []),
        ]
      : [
          ...CENTRAL_OBJECTIVE_TEMPLATES_180,
          KITBASH_CRUCIFORM_180_PREFAB,
          ...EXTENDED_CENTERPIECE_TEMPLATES_180,
          ...(symmetry !== "rotational_180"
            ? EXTENDED_CENTERPIECE_TEMPLATES_ASYM
            : []),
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
    0.92
  )[0];

  const instantiateJitteredCenterpiece = (opts: {
    label?: string;
    objectiveId?: string;
    compoundIdOverride?: string;
    requireMidpointCover: boolean;
  }): TerrainPiece[] => {
    const midPt = { x: roundCoord(W * 0.5), y: roundCoord(H * 0.5) };
    if (symmetry === "rotational_180") {
      return instantiatePrefabDefPieces(ctx, centralTemplate, {
        center: midPt,
        rotDeg: centralRot,
        label: opts.label,
        objectiveId: opts.objectiveId,
        compoundIdOverride: opts.compoundIdOverride,
        enforceCenter180Board: board,
      });
    }
    const maxJitterX = archetype === "trench_lines" && W < 44 ? 1.5 : 2.3;
    const maxJitterY = archetype === "trench_lines" && W < 44 ? 1.5 : 2.2;
    const savedSeq = ctx.seq;
    for (let jTry = 0; jTry < 5; jTry++) {
      const scale = jTry === 4 ? 0 : Math.max(0.35, 1 - jTry * 0.22);
      const jx =
        jTry === 4
          ? 0
          : roundCoord((rng() < 0.5 ? -1 : 1) * (1.2 + rng() * (maxJitterX - 1.2)) * scale);
      const jy =
        jTry === 4
          ? 0
          : roundCoord((rng() < 0.5 ? -1 : 1) * (1.0 + rng() * (maxJitterY - 1.0)) * scale);
      ctx.seq = savedSeq;
      const cand = instantiatePrefabDefPieces(ctx, centralTemplate, {
        center: { x: roundCoord(W * 0.5 + jx), y: roundCoord(H * 0.5 + jy) },
        rotDeg: centralRot,
        label: opts.label,
        objectiveId: opts.objectiveId,
        compoundIdOverride: opts.compoundIdOverride,
      });
      if (!opts.requireMidpointCover) return cand;
      const hitsImp = cand.some(
        (p) => p.tags.includes("impassable") && pointInPolygon(midPt, p.points)
      );
      if (hitsImp) continue;
      const supports = cand.filter(
        (p) => p.partRole === "footprint" || p.partRole === "floor"
      );
      const coverSet = supports.length > 0 ? supports : cand;
      if (
        isBaseOnOrInUnifiedTerrain(
          { center: midPt, rot: 0, base: { kind: "round", mm: 32 } },
          0,
          coverSet[0].id,
          coverSet,
          0.5
        )
      ) {
        return cand;
      }
    }
    ctx.seq = savedSeq;
    return instantiatePrefabDefPieces(ctx, centralTemplate, {
      center: midPt,
      rotDeg: centralRot,
      label: opts.label,
      objectiveId: opts.objectiveId,
      compoundIdOverride: opts.compoundIdOverride,
    });
  };

  const preferHighTrenchSalient =
    archetype === "trench_lines" &&
    (preferHighTrenchSalientParity !== undefined
      ? preferHighTrenchSalientParity
      : trenchTopologyVariant % 2 === 1);

  // 1. Anchor Scenario Layout Objectives / Scenario Terrain FIRST!
  if (scenarioLayout === "from_below") {
    // Scenario VIII (*From Below*, p. 91): 3 Ichor Pits (<=5.0" circular DIFFICULT TERRAIN)
    // placed FIRST at (W/2 - 9, H/2), (W/2, H/2), (W/2 + 9, H/2) with >= 1.0" clearance from all terrain!
    const pitPositions: Array<{ id: string; label: string; x: number; y: number }> = [
      { id: "ichor_pit_1", label: "West Ichor Pit", x: roundCoord(W * 0.5 - 9), y: roundCoord(H * 0.5) },
      { id: "ichor_pit_2", label: "Central Ichor Pit", x: roundCoord(W * 0.5), y: roundCoord(H * 0.5) },
      { id: "ichor_pit_3", label: "East Ichor Pit", x: roundCoord(W * 0.5 + 9), y: roundCoord(H * 0.5) },
    ];
    for (const pit of pitPositions) {
      const pitPieces = buildPrefabPieces(ctx, "ichor_pit", {
        center: { x: pit.x, y: pit.y },
        rotDeg: 0,
        label: pit.label,
      });
      registerPlacedGroup(ctx, pitPieces);
      scenarioMarkers.push({
        id: pit.id,
        label: pit.label,
        kind: "objective",
        x: pit.x,
        y: pit.y,
        z: 0,
        controlledBy: "neutral",
        carriedByUnitId: null,
      });
    }
    // Add 2-4 non-objective ruins/pillboxes in South & North NML aprons clear of the 3 Ichor Pits
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "pillbox_ferro_concrete",
        "ruin_corner_storefront",
        "ruin_chapel_apse",
        "ruin_flatiron_wedge",
      ],
      targetPairsOrCount: symmetry === "asymmetric" ? 3 : 2,
      xMin: 4.4,
      xMax: W - 4.4,
      yMin: dzDepth + 3.2,
      yMax: H * 0.5 - 4.6,
      minPoissonDist: 6.4,
      rotChoicesDeg: [0, 90, 180, 270],
    });
  } else if (scenarioLayout === "the_high_ground") {
    // Scenario XI (*The High Ground*, pp. 96-97): 5 stepped High Ground Objective pieces >= 5.0" tall
    // drawn from the expanded 8-prefab architectural & natural pool, covering the 5 canonical white-cross
    // coordinates with deterministic rotation & bounded ±1.5"-2.5" jitter + hard geometric fallback clamp.
    const centerMarker = { x: roundCoord(W * 0.5), y: roundCoord(H * 0.5) };
    const swMarker = { x: 8, y: roundCoord(dzDepth + 8) };
    const seMarker = { x: roundCoord(W - 8), y: roundCoord(dzDepth + 8) };
    const nwMarker = { x: 8, y: roundCoord(H - dzDepth - 8) };
    const neMarker = { x: roundCoord(W - 8), y: roundCoord(H - dzDepth - 8) };

    // 1. Central Objective (`obj_3`) strictly tallest (7.5"):
    //    - `decimated_ruins`: architectural Ruined Building centers ONLY (`0` Earthwork Bastions).
    //    - `no_mans_land`: predominantly architectural Ruined Buildings (~83%), trimming the
    //      concentric brown `high_ground_citadel_spire_7_5` to ~17% (~15%-20%) while preserving
    //      the <= 1 Earthwork Bastion per board cap.
    let earthworkBastionUsed = 0;
    const archCentralIds = HIGH_GROUND_CENTRAL_PREFAB_IDS.filter(
      (id) => !isEarthworkBastionHighGroundPrefabId(id)
    );
    const centerPrefabId =
      archetype === "decimated_ruins"
        ? archCentralIds[Math.floor(rng() * archCentralIds.length)]
        : rng() < 0.83
        ? archCentralIds[Math.floor(rng() * archCentralIds.length)]
        : HIGH_GROUND_CENTRAL_PREFAB_IDS[0];
    if (isEarthworkBastionHighGroundPrefabId(centerPrefabId)) {
      earthworkBastionUsed += 1;
    }
    const centerPrefabShortLabel = findPrefabDef(centerPrefabId).shortLabel;
    const centerRot = centralRotChoices[Math.floor(rng() * 4)];

    const validateHgCandidate = (
      pieces: readonly TerrainPiece[],
      markerPt: Point2D,
      existingGroups: ReadonlyArray<readonly TerrainPiece[]>
    ): boolean => {
      const allPts = pieces.flatMap((p) => p.points);
      const bb = computePointsBBox(allPts);
      if (
        bb.minX < 1.6 ||
        bb.maxX > W - 1.6 ||
        bb.minY < dzDepth + 0.25 ||
        bb.maxY > H - dzDepth - 0.25
      ) {
        return false;
      }
      const hitsImp = pieces.some(
        (p) => p.tags.includes("impassable") && pointInPolygon(markerPt, p.points)
      );
      if (hitsImp) return false;
      const supports = pieces.filter(
        (p) =>
          (p.partRole === "footprint" || p.partRole === "floor") &&
          !p.tags.includes("impassable") &&
          !p.tags.includes("non_standable")
      );
      const coverSet = supports.length > 0 ? supports : pieces;
      if (
        !isBaseOnOrInUnifiedTerrain(
          { center: markerPt, rot: 0, base: { kind: "round", mm: 32 } },
          coverSet[0].floorZ,
          coverSet[0].id,
          coverSet,
          0.5
        )
      ) {
        return false;
      }
      for (const exGroup of existingGroups) {
        for (const a of pieces) {
          const aBB = computePointsBBox(a.points);
          for (const b of exGroup) {
            const bBB = computePointsBBox(b.points);
            if (isPolygonGapBelow(a.points, b.points, 3.02, aBB, bBB)) {
              return false;
            }
          }
        }
      }
      return true;
    };

    const placedHgGroups: TerrainPiece[][] = [];

    // Place central 7.5" peak (exact center for rotational_180; bounded jitter for quasi/asym with hard clamp)
    let centerPieces: TerrainPiece[] | null = null;
    const centerSavedSeq = ctx.seq;
    const centerTries = symmetry === "rotational_180" ? 1 : 6;
    for (let t = 0; t < centerTries; t++) {
      const cJitterX = W >= 44 ? 3.2 : 1.0;
      const cJitterY = W >= 44 ? 2.8 : 0.9;
      const jx =
        symmetry === "rotational_180" || t === centerTries - 1
          ? 0
          : roundCoord((rng() - 0.5) * cJitterX);
      const jy =
        symmetry === "rotational_180" || t === centerTries - 1
          ? 0
          : roundCoord((rng() - 0.5) * cJitterY);
      ctx.seq = centerSavedSeq;
      const cand = buildPrefabPieces(ctx, centerPrefabId, {
        center: {
          x: roundCoord(centerMarker.x + jx),
          y: roundCoord(centerMarker.y + jy),
        },
        rotDeg: centerRot,
        label: `Objective 3 ${centerPrefabShortLabel}`,
        objectiveId: "obj_3",
        compoundIdOverride: "cmp_obj_3",
      });
      if (validateHgCandidate(cand, centerMarker, placedHgGroups)) {
        centerPieces = cand;
        break;
      }
    }
    if (!centerPieces) {
      ctx.seq = centerSavedSeq;
      centerPieces = buildPrefabPieces(ctx, centerPrefabId, {
        center: centerMarker,
        rotDeg: centerRot,
        label: 'Objective 3 High Ground (+7.5")',
        objectiveId: "obj_3",
        compoundIdOverride: "cmp_obj_3",
      });
    }
    registerPlacedGroup(ctx, centerPieces);
    placedHgGroups.push(centerPieces);

    // 2. Select outer 4 High Ground prefabs across 5.0", 5.5", 6.0", 6.5":
    //    - `decimated_ruins`: architectural Ruined Buildings ONLY (`0` Earthwork Bastion, `0` rocky_crag).
    //    - `no_mans_land`: cap Earthwork Bastions to `<= 1` across ALL 5 Objectives (`0` on mirrored flanks
    //      under `rotational_180` so a mirrored flank pair never spawns 2 brown earthwork cones).
    const getEligibleOuterPool = () =>
      HIGH_GROUND_OUTER_PREFAB_POOL.filter((e) => {
        if (archetype === "decimated_ruins") {
          return (
            e.kind === "architectural" &&
            !isEarthworkBastionHighGroundPrefabId(e.id)
          );
        }
        if (
          isEarthworkBastionHighGroundPrefabId(e.id) &&
          (symmetry === "rotational_180" || earthworkBastionUsed >= 1)
        ) {
          return false;
        }
        return true;
      });

    const pickOuterDef = (
      predicate: (e: (typeof HIGH_GROUND_OUTER_PREFAB_POOL)[number]) => boolean,
      excludeIds: ReadonlySet<string> = new Set()
    ): (typeof HIGH_GROUND_OUTER_PREFAB_POOL)[number] => {
      const eligible = getEligibleOuterPool();
      const tierMatches = eligible.filter(predicate);
      const basePool = tierMatches.length > 0 ? tierMatches : eligible;
      const filtered = basePool.filter((e) => !excludeIds.has(e.id));
      const src = filtered.length > 0 ? filtered : basePool;
      const chosen = src[Math.floor(rng() * src.length)];
      if (isEarthworkBastionHighGroundPrefabId(chosen.id)) {
        earthworkBastionUsed += 1;
      }
      return chosen;
    };

    let swDef = pickOuterDef((e) => e.peakZ <= 5.5);
    let seDef = pickOuterDef((e) => e.peakZ >= 6.0, new Set([swDef.id]));
    let nwDef = seDef;
    let neDef = swDef;
    if (rng() < 0.5) {
      [swDef, seDef] = [seDef, swDef];
      nwDef = seDef;
      neDef = swDef;
    }
    if (symmetry === "quasi_symmetric") {
      // Preserve North/South elevation parity while varying prefabs across all 4 outer slots!
      nwDef = pickOuterDef(
        (e) => Math.abs(e.peakZ - seDef.peakZ) <= 0.55,
        new Set([seDef.id, swDef.id])
      );
      neDef = pickOuterDef(
        (e) => Math.abs(e.peakZ - swDef.peakZ) <= 0.55,
        new Set([swDef.id, nwDef.id])
      );
    } else if (symmetry === "asymmetric") {
      // Free variation across outer height tiers (5.0", 5.5"/6.0", 6.0", 6.5") while honoring Earthwork cap!
      const tierPredicates: Array<
        (e: (typeof HIGH_GROUND_OUTER_PREFAB_POOL)[number]) => boolean
      > =
        archetype === "decimated_ruins"
          ? [
              (e) => e.peakZ === 5.0,
              (e) => e.peakZ === 6.0,
              (e) => e.peakZ === 6.0,
              (e) => e.peakZ === 6.5,
            ]
          : [
              (e) => e.peakZ === 5.0,
              (e) => e.peakZ === 5.5 || e.peakZ === 6.0,
              (e) => e.peakZ === 6.0,
              (e) => e.peakZ === 6.5,
            ];
      const usedAsym = new Set<string>();
      const rawPicks = tierPredicates.map((pred) => {
        const picked = pickOuterDef(pred, usedAsym);
        usedAsym.add(picked.id);
        return picked;
      });
      const picks = shuffleInPlace(rawPicks, rng);
      [swDef, seDef, nwDef, neDef] = picks;
    }

    const placeSingleOuterHg = (spec: {
      objId: string;
      def: (typeof HIGH_GROUND_OUTER_PREFAB_POOL)[number];
      marker: Point2D;
      defaultCenter: Point2D;
      isSouth: boolean;
      mirrorSource?: TerrainPiece[];
      mirrorLabel?: string;
    }): TerrainPiece[] => {
      if (spec.mirrorSource && symmetry === "rotational_180") {
        const mirrored = mirror180ObjectivePieces(
          ctx,
          spec.mirrorSource,
          board,
          spec.objId,
          spec.mirrorLabel ?? `Objective ${spec.objId}`
        );
        if (validateHgCandidate(mirrored, spec.marker, placedHgGroups)) {
          return mirrored;
        }
      }
      const savedSeq = ctx.seq;
      const tryPrefabForSlot = (
        prefabIdToUse: string,
        useJitter: boolean
      ): TerrainPiece[] | null => {
        const prefabDef = findPrefabDef(prefabIdToUse);
        const labelStr = `${spec.objId.toUpperCase().replace("_", " ")} ${prefabDef.shortLabel}`;
        const rots = shuffleInPlace([...centralRotChoices], rng);
        const isWest = spec.marker.x < W * 0.5;
        const outX = isWest ? -1 : 1;
        const outY = spec.isSouth ? -1 : 1;

        for (const rotDeg of rots) {
          const jitterTries: Point2D[] = [];
          if (useJitter) {
            const maxSouthCenterY = H * 0.5 - 4.8;
            const minNorthCenterY = H * 0.5 + 4.8;
            for (let k = 0; k < 5; k++) {
              const jx = (rng() - 0.5) * 3.4;
              const jy = (rng() - 0.5) * 3.2;
              const rawY = spec.marker.y + jy;
              const clampedY = spec.isSouth
                ? Math.min(maxSouthCenterY, rawY)
                : Math.max(minNorthCenterY, rawY);
              jitterTries.push({
                x: roundCoord(spec.marker.x + jx),
                y: roundCoord(clampedY),
              });
            }
          }
          // Outward-biased safe anchors that keep canonical marker inside footprint while maximizing center gap
          jitterTries.push(
            spec.defaultCenter,
            spec.marker,
            {
              x: roundCoord(spec.marker.x + outX * 0.8),
              y: roundCoord(spec.marker.y + outY * 0.8),
            },
            {
              x: roundCoord(spec.marker.x + outX * 1.25),
              y: roundCoord(spec.marker.y + outY * 0.45),
            },
            {
              x: roundCoord(spec.marker.x + outX * 0.45),
              y: roundCoord(spec.marker.y + outY * 1.25),
            },
            {
              x: roundCoord(spec.marker.x + outX * 1.4),
              y: roundCoord(spec.marker.y + outY * 1.15),
            },
            {
              x: roundCoord(spec.marker.x + outX * 1.65),
              y: roundCoord(spec.marker.y + outY * 1.55),
            },
            {
              x: roundCoord(spec.marker.x + outX * 1.85),
              y: roundCoord(spec.marker.y + outY * 0.9),
            }
          );

          for (const candCenter of jitterTries) {
            ctx.seq = savedSeq;
            const cand = buildPrefabPieces(ctx, prefabIdToUse, {
              center: candCenter,
              rotDeg,
              label: labelStr,
              objectiveId: spec.objId,
              compoundIdOverride: `cmp_${spec.objId}`,
            });
            if (validateHgCandidate(cand, spec.marker, placedHgGroups)) {
              if (symmetry === "rotational_180") {
                // Ensure its 180° twin will ALSO be >= 3.0" clear of `cand` and existing groups
                const mPts = cand.map((p) =>
                  p.points.map((pt) => ({
                    x: roundCoord(W - pt.x),
                    y: roundCoord(H - pt.y),
                  }))
                );
                let mirrorClear = true;
                for (let i = 0; i < cand.length && mirrorClear; i++) {
                  for (let j = 0; j < mPts.length; j++) {
                    if (isPolygonGapBelow(cand[i].points, mPts[j], 3.02)) {
                      mirrorClear = false;
                      break;
                    }
                  }
                }
                if (!mirrorClear) continue;
              }
              return cand;
            }
          }
        }
        return null;
      };

      const primaryPlaced = tryPrefabForSlot(spec.def.id, true);
      if (primaryPlaced) return primaryPlaced;

      // Compact non-Earthwork High Ground fallback matching height tier (strictly validated >= 3.02" from all existing Objectives!)
      const fallbackOrder =
        archetype === "decimated_ruins"
          ? spec.def.peakZ >= 6.0
            ? [
                "high_ground_cloister_hall_6",
                "high_ground_scaffolded_ruin_6",
                "high_ground_corner_tenement_5",
              ]
            : [
                "high_ground_corner_tenement_5",
                "high_ground_cloister_hall_6",
                "high_ground_scaffolded_ruin_6",
              ]
          : spec.def.peakZ >= 6.0
          ? [
              "high_ground_cloister_hall_6",
              "high_ground_scaffolded_ruin_6",
              "high_ground_corner_tenement_5",
              "high_ground_rocky_crag_5",
            ]
          : [
              "high_ground_corner_tenement_5",
              "high_ground_rocky_crag_5",
              "high_ground_cloister_hall_6",
              "high_ground_scaffolded_ruin_6",
            ];
      for (const fbId of fallbackOrder) {
        const fbPlaced = tryPrefabForSlot(fbId, false);
        if (fbPlaced) return fbPlaced;
      }

      // Final deterministic non-Earthwork fallback clamp
      ctx.seq = savedSeq;
      const finalFallbackId = "high_ground_corner_tenement_5";
      const fallbackDef = findPrefabDef(finalFallbackId);
      return buildPrefabPieces(ctx, finalFallbackId, {
        center: spec.defaultCenter,
        rotDeg: spec.isSouth ? 0 : 180,
        label: `${spec.objId.toUpperCase().replace("_", " ")} ${fallbackDef.shortLabel}`,
        objectiveId: spec.objId,
        compoundIdOverride: `cmp_${spec.objId}`,
      });
    };

    const swDefault = { x: 6.8, y: roundCoord(dzDepth + 6.0) };
    const seDefault = { x: roundCoord(W - 6.8), y: roundCoord(dzDepth + 6.0) };
    const nwDefault = { x: 6.8, y: roundCoord(H - dzDepth - 6.0) };
    const neDefault = { x: roundCoord(W - 6.8), y: roundCoord(H - dzDepth - 6.0) };

    const swHigh = placeSingleOuterHg({
      objId: "obj_1",
      def: swDef,
      marker: swMarker,
      defaultCenter: swDefault,
      isSouth: true,
    });
    registerPlacedGroup(ctx, swHigh);
    placedHgGroups.push(swHigh);

    const neHigh = placeSingleOuterHg({
      objId: "obj_5",
      def: neDef,
      marker: neMarker,
      defaultCenter: neDefault,
      isSouth: false,
      mirrorSource: swHigh,
      mirrorLabel: `OBJ 5 ${findPrefabDef(neDef.id).shortLabel}`,
    });
    registerPlacedGroup(ctx, neHigh);
    placedHgGroups.push(neHigh);

    const seHigh = placeSingleOuterHg({
      objId: "obj_2",
      def: seDef,
      marker: seMarker,
      defaultCenter: seDefault,
      isSouth: true,
    });
    registerPlacedGroup(ctx, seHigh);
    placedHgGroups.push(seHigh);

    const nwHigh = placeSingleOuterHg({
      objId: "obj_4",
      def: nwDef,
      marker: nwMarker,
      defaultCenter: nwDefault,
      isSouth: false,
      mirrorSource: seHigh,
      mirrorLabel: `OBJ 4 ${findPrefabDef(nwDef.id).shortLabel}`,
    });
    registerPlacedGroup(ctx, nwHigh);
    placedHgGroups.push(nwHigh);

    const hgMarkers = [
      { id: "obj_1", label: "High Ground 1 (SW)", x: swMarker.x, y: swMarker.y },
      { id: "obj_2", label: "High Ground 2 (SE)", x: seMarker.x, y: seMarker.y },
      { id: "obj_3", label: 'High Ground 3 (Center 7.5")', x: centerMarker.x, y: centerMarker.y },
      { id: "obj_4", label: "High Ground 4 (NW)", x: nwMarker.x, y: nwMarker.y },
      { id: "obj_5", label: "High Ground 5 (NE)", x: neMarker.x, y: neMarker.y },
    ];
    for (const m of hgMarkers) {
      const z = roundCoord(
        getTerrainFloorAtPoint({ x: m.x, y: m.y }, ctx.terrain, "impassable")
      );
      scenarioMarkers.push({
        id: m.id,
        label: m.label,
        kind: "objective",
        x: m.x,
        y: m.y,
        z,
        controlledBy: "neutral",
        carriedByUnitId: null,
      });
    }

    if (archetype === "no_mans_land") {
      // M7B.3 (Rulebook p. 32): Spawn 2-3 regular 1-2 story non-Objective Ruined Buildings
      // (`objectiveId: undefined`, z=0 ground walls/breaches + 1 story +3.0" loft) in No Man's Land
      // flanking/between the 5 High Ground Objectives.
      // - `rotational_180`: 1 exact 180°-mirrored pair (2 buildings on 36"×36", up to 2 pairs = 4 on 48"×48").
      // - `quasi_symmetric` / `asymmetric`: 2-3 buildings on 36"×36", up to 4 on 48"×48".
      // - Bounded <= 16 candidate attempts per building, >= 2.6" from Objectives & map edges, >= 1.0" from trenches.
      const nmlRuinPool = [
        "ruin_flatiron_wedge",
        "ruin_chapel_apse",
        "ruin_boiler_corridor",
        "ruin_corner_storefront",
        "ruin_shattered_bastion",
        "ruin_l_corner",
      ];
      const nmlAreaScale = computeBoardAreaScale(board);
      const targetNmlRuins =
        symmetry === "rotational_180"
          ? W >= 44 && nmlAreaScale >= 1.5
            ? 4
            : 2
          : W >= 44
          ? 4
          : 3;

      const buildSouthNmlSpots = (): Point2D[] =>
        W >= 44
          ? [
              { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 3.2) },
              { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 4.4) },
              { x: roundCoord(W * 0.5 - 6.8), y: roundCoord(dzDepth + 4.6) },
              { x: roundCoord(W * 0.5 + 6.8), y: roundCoord(dzDepth + 4.6) },
              { x: roundCoord(W * 0.5 - 9.2), y: roundCoord(H * 0.5 - 1.5) },
              { x: roundCoord(W * 0.5 + 9.2), y: roundCoord(H * 0.5 - 1.5) },
              { x: roundCoord(W * 0.5 - 5.2), y: roundCoord(dzDepth + 3.4) },
              { x: roundCoord(W * 0.5 + 5.2), y: roundCoord(dzDepth + 3.4) },
              { x: roundCoord(W * 0.5 - 10.5), y: roundCoord(H * 0.5) },
              { x: roundCoord(W * 0.5 + 10.5), y: roundCoord(H * 0.5) },
            ]
          : [
              { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 2.9) },
              { x: roundCoord(W * 0.5 - 1.4), y: roundCoord(dzDepth + 2.95) },
              { x: roundCoord(W * 0.5 + 1.4), y: roundCoord(dzDepth + 2.95) },
              { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 3.35) },
              { x: roundCoord(W * 0.5 - 2.6), y: roundCoord(dzDepth + 2.9) },
              { x: roundCoord(W * 0.5 + 2.6), y: roundCoord(dzDepth + 2.9) },
              { x: roundCoord(W * 0.5 - 3.4), y: roundCoord(dzDepth + 2.95) },
              { x: roundCoord(W * 0.5 + 3.4), y: roundCoord(dzDepth + 2.95) },
              { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 2.65) },
              { x: roundCoord(W * 0.5 - 4.2), y: roundCoord(dzDepth + 3.05) },
              { x: roundCoord(W * 0.5 + 4.2), y: roundCoord(dzDepth + 3.05) },
            ];

      const checkNmlRuinEdgeAndBounds = (
        pieces: readonly TerrainPiece[]
      ): boolean => {
        for (const p of pieces) {
          const bb = computePointsBBox(p.points);
          if (
            bb.minX < 2.6 - 1e-3 ||
            bb.maxX > W - 2.6 + 1e-3 ||
            bb.minY < Math.max(2.6, dzDepth + 0.35) - 1e-3 ||
            bb.maxY > Math.min(H - 2.6, H - dzDepth - 0.35) + 1e-3
          ) {
            return false;
          }
        }
        return true;
      };

      const trySpawnNmlHighGroundRuin = (
        spot: Point2D,
        prefabId: string,
        northPrefabId: string,
        rotDeg: number,
        mode: MatchSymmetryMode
      ): boolean => {
        // Never attempt to place over central High Ground Objective `(W/2, H/2)`
        if (
          Math.abs(spot.x - W * 0.5) < 3.5 &&
          Math.abs(spot.y - H * 0.5) < 3.5
        ) {
          return false;
        }
        const savedLen = ctx.terrain.length;
        const savedEnv = ctx.envelopes.length;
        const savedSeq = ctx.seq;
        const placed = tryPlaceSymmetryAwarePrefab(
          ctx,
          board,
          dzDepth,
          mode,
          rng,
          {
            southPrefabId: prefabId,
            northPrefabId,
            center: spot,
            rotDeg,
            buildingBufferInches: 2.6,
            scatterBufferInches: 1.05,
            extraTags: ["ruined_building"],
          }
        );
        if (!placed) return false;
        const addedPieces = ctx.terrain.slice(savedLen);
        if (!checkNmlRuinEdgeAndBounds(addedPieces)) {
          ctx.terrain.length = savedLen;
          ctx.envelopes.length = savedEnv;
          ctx.seq = savedSeq;
          return false;
        }
        return true;
      };

      let nmlRuinsPlaced = 0;
      const southSpots = shuffleInPlace(buildSouthNmlSpots(), rng);
      const northSpots = shuffleInPlace(
        buildSouthNmlSpots().map((pt) => ({
          x: roundCoord(W - pt.x),
          y: roundCoord(H - pt.y),
        })),
        rng
      );

      if (symmetry === "rotational_180") {
        const pairGoal = Math.floor(targetNmlRuins / 2);
        for (let pIdx = 0; pIdx < pairGoal; pIdx++) {
          let attempts = 0;
          let placedPair = false;
          const orderedPids = shuffleInPlace([...nmlRuinPool], rng);
          for (const spot of southSpots) {
            if (placedPair || attempts >= 16) break;
            const pid = orderedPids[attempts % orderedPids.length];
            const rotCandidates =
              pid === "ruin_boiler_corridor"
                ? [90, 270]
                : [0, 180, 90, 270];
            const rot =
              rotCandidates[Math.floor(rng() * rotCandidates.length)];
            attempts += 1;
            if (
              trySpawnNmlHighGroundRuin(
                spot,
                pid,
                pid,
                rot,
                "rotational_180"
              )
            ) {
              nmlRuinsPlaced += 2;
              placedPair = true;
            }
          }
          if (!placedPair && nmlRuinsPlaced < 2) {
            // Compact deterministic fallback for guaranteed 180° pair
            const compactTries: Array<{ pid: string; rot: number; spot: Point2D }> = [
              { pid: "ruin_boiler_corridor", rot: 90, spot: { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 2.85) } },
              { pid: "ruin_flatiron_wedge", rot: 0, spot: { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 2.95) } },
              { pid: "ruin_chapel_apse", rot: 0, spot: { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 2.95) } },
              { pid: "ruin_boiler_corridor", rot: 90, spot: { x: roundCoord(W * 0.5 - 1.5), y: roundCoord(dzDepth + 2.85) } },
              { pid: "ruin_boiler_corridor", rot: 90, spot: { x: roundCoord(W * 0.5 + 1.5), y: roundCoord(dzDepth + 2.85) } },
            ];
            for (const fb of compactTries) {
              if (
                trySpawnNmlHighGroundRuin(
                  fb.spot,
                  fb.pid,
                  fb.pid,
                  fb.rot,
                  "rotational_180"
                )
              ) {
                nmlRuinsPlaced += 2;
                break;
              }
            }
          }
        }
      } else {
        // `quasi_symmetric` & `asymmetric`: place alternating South & North NML ruins up to target (2-3 on 36"×36", 3-4 on 48"×48")
        const combinedSpots: Point2D[] = [];
        const maxLen = Math.max(southSpots.length, northSpots.length);
        for (let i = 0; i < maxLen; i++) {
          if (i < southSpots.length) combinedSpots.push(southSpots[i]);
          if (i < northSpots.length) combinedSpots.push(northSpots[i]);
        }
        let nextHalf: "south" | "north" = rng() < 0.5 ? "south" : "north";
        for (let slot = 0; slot < targetNmlRuins; slot++) {
          const halfSpots =
            nextHalf === "south" ? southSpots : northSpots;
          const orderedPids = shuffleInPlace([...nmlRuinPool], rng);
          let attempts = 0;
          let placedSlot = false;
          for (const spot of halfSpots) {
            if (placedSlot || attempts >= 16) break;
            const pid = orderedPids[attempts % orderedPids.length];
            const rotCandidates =
              pid === "ruin_boiler_corridor"
                ? [90, 270]
                : [0, 180, 90, 270];
            const rot =
              rotCandidates[Math.floor(rng() * rotCandidates.length)];
            attempts += 1;
            if (
              trySpawnNmlHighGroundRuin(spot, pid, pid, rot, "asymmetric")
            ) {
              nmlRuinsPlaced += 1;
              placedSlot = true;
            }
          }
          if (!placedSlot && nmlRuinsPlaced < 2) {
            const fallbackHalfY =
              nextHalf === "south"
                ? roundCoord(dzDepth + 2.85)
                : roundCoord(H - dzDepth - 2.85);
            const compactTries: Array<{ pid: string; rot: number; x: number }> = [
              { pid: "ruin_boiler_corridor", rot: 90, x: roundCoord(W * 0.5) },
              { pid: "ruin_flatiron_wedge", rot: 0, x: roundCoord(W * 0.5) },
              { pid: "ruin_chapel_apse", rot: 0, x: roundCoord(W * 0.5) },
              { pid: "ruin_boiler_corridor", rot: 90, x: roundCoord(W * 0.5 - 2.2) },
              { pid: "ruin_boiler_corridor", rot: 90, x: roundCoord(W * 0.5 + 2.2) },
            ];
            for (const fb of compactTries) {
              if (
                trySpawnNmlHighGroundRuin(
                  { x: fb.x, y: fallbackHalfY },
                  fb.pid,
                  fb.pid,
                  fb.rot,
                  "asymmetric"
                )
              ) {
                nmlRuinsPlaced += 1;
                placedSlot = true;
                break;
              }
            }
          }
          nextHalf = nextHalf === "south" ? "north" : "south";
        }
        void combinedSpots;
      }
    }

    // Micro-Guardrail #3: In `the_high_ground` + `decimated_ruins`, spawn >= 2 non-Objective midfield
    // Ruined Buildings in No Man's Land around the 5 High Ground Objectives so `ruinedBuildingsCount >= 6`
    // reflects dense urban midfield ruins rather than only DZ ruins + Objective towers!
    if (archetype === "decimated_ruins") {
      const hgUrbanPool = [
        "ruin_sniper_tower",
        "ruin_l_corner",
        "ruin_corner_storefront",
        "ruin_boiler_corridor",
        "ruin_flatiron_wedge",
        "ruin_chapel_apse",
        "pillbox_ferro_concrete",
      ];
      // Target the open North/South midfield corridors `(W/2, dzDepth + 2.4..4.4)` plus flank aprons
      const hgUrbanSpots: Point2D[] = shuffleInPlace(
        [
          { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 2.5) },
          { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 3.2) },
          { x: roundCoord(W * 0.5 - 3.6), y: roundCoord(dzDepth + 2.7) },
          { x: roundCoord(W * 0.5 + 3.6), y: roundCoord(dzDepth + 2.7) },
          { x: roundCoord(W * 0.5 - 5.2), y: roundCoord(dzDepth + 2.6) },
          { x: roundCoord(W * 0.5 + 5.2), y: roundCoord(dzDepth + 2.6) },
          { x: roundCoord(W * 0.5), y: roundCoord(dzDepth + 4.0) },
          { x: roundCoord(W * 0.28), y: roundCoord(H * 0.5) },
          { x: roundCoord(W * 0.72), y: roundCoord(H * 0.5) },
          ...(symmetry !== "rotational_180"
            ? [
                { x: roundCoord(W * 0.5), y: roundCoord(H - dzDepth - 2.5) },
                { x: roundCoord(W * 0.5), y: roundCoord(H - dzDepth - 3.2) },
                { x: roundCoord(W * 0.5 - 3.6), y: roundCoord(H - dzDepth - 2.7) },
                { x: roundCoord(W * 0.5 + 3.6), y: roundCoord(H - dzDepth - 2.7) },
              ]
            : []),
        ],
        rng
      );
      let midfieldRuinsAdded = 0;
      for (const spot of hgUrbanSpots) {
        if (midfieldRuinsAdded >= 2) break;
        const pid = hgUrbanPool[Math.floor(rng() * hgUrbanPool.length)];
        const rot = centralRotChoices[Math.floor(rng() * 4)];
        if (
          tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symmetry, rng, {
            southPrefabId: pid,
            northPrefabId: hgUrbanPool[Math.floor(rng() * hgUrbanPool.length)],
            center: spot,
            rotDeg: rot,
            buildingBufferInches: 1.65,
            scatterBufferInches: 1.2,
            extraTags: ["ruined_building"],
          })
        ) {
          midfieldRuinsAdded += symmetry === "asymmetric" ? 1 : 2;
        }
      }
      if (midfieldRuinsAdded < 2) {
        for (const compactPid of ["ruin_sniper_tower", "pillbox_ferro_concrete", "ruin_l_corner"]) {
          if (midfieldRuinsAdded >= 2) break;
          for (const spot of hgUrbanSpots) {
            if (midfieldRuinsAdded >= 2) break;
            if (
              tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symmetry, rng, {
                southPrefabId: compactPid,
                northPrefabId: compactPid,
                center: spot,
                rotDeg: centralRotChoices[Math.floor(rng() * 4)],
                buildingBufferInches: 1.55,
                scatterBufferInches: 0.9,
                extraTags: ["ruined_building"],
              })
            ) {
              midfieldRuinsAdded += symmetry === "asymmetric" ? 1 : 2;
            }
          }
        }
      }
    }
  } else if (scenarioLayout === "hunt_for_heroes") {
    // Scenario II (*Hunt for Heroes*, p. 80): 3 Ruined Building Objective anchors (Midpoint + 2 diagonal flanks)
    // plus non-objective stitched compounds & pillboxes.
    const midPieces = instantiateJitteredCenterpiece({
      label: "Objective 2 Ruin (Center)",
      objectiveId: "obj_2",
      compoundIdOverride: "cmp_obj_2",
      requireMidpointCover: true,
    });
    registerPlacedGroup(ctx, midPieces);

    const swMarker = { x: 7, y: roundCoord(dzDepth + 4) };
    const neMarker = { x: roundCoord(W - 7), y: roundCoord(H - dzDepth - 4) };
    const swPlaced = selectOuterObjectivePlacement(
      ctx,
      board,
      dzDepth,
      archetype,
      rng,
      {
        objId: "obj_1",
        ruinLabel: "Objective 1 Ruin (SW)",
        markerPos: swMarker,
        isWestFlank: true,
        isSouthHalf: true,
      }
    );
    registerPlacedGroup(ctx, swPlaced.pieces);

    if (symmetry === "rotational_180") {
      const nePieces = mirror180ObjectivePieces(
        ctx,
        swPlaced.pieces,
        board,
        "obj_3",
        "Objective 3 Ruin (NE)"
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
          objId: "obj_3",
          ruinLabel: "Objective 3 Ruin (NE)",
          markerPos: neMarker,
          isWestFlank: false,
          isSouthHalf: false,
          excludePrefabId:
            symmetry === "quasi_symmetric" ? swPlaced.prefabId : undefined,
        }
      );
      registerPlacedGroup(ctx, nePlaced.pieces);
    }

    const hhMarkers = [
      { id: "obj_1", label: "Objective 1 (SW)", x: swMarker.x, y: swMarker.y },
      { id: "obj_2", label: "Objective 2 (Center)", x: roundCoord(W * 0.5), y: roundCoord(H * 0.5) },
      { id: "obj_3", label: "Objective 3 (NE)", x: neMarker.x, y: neMarker.y },
    ];
    for (const m of hhMarkers) {
      const z = roundCoord(
        getTerrainFloorAtPoint({ x: m.x, y: m.y }, ctx.terrain, "impassable")
      );
      scenarioMarkers.push({
        id: m.id,
        label: m.label,
        kind: "objective",
        x: m.x,
        y: m.y,
        z,
        controlledBy: "neutral",
        carriedByUnitId: null,
      });
    }

    // Place 2 non-objective flank ruins in the opposite SE/NW quadrants so Hunt for Heroes feels dense!
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: [
        "ruin_corner_storefront",
        "ruin_chapel_apse",
        "ruin_flatiron_wedge",
        "pillbox_ferro_concrete",
      ],
      targetPairsOrCount: symmetry === "asymmetric" ? 2 : 1,
      xMin: W - 12.0,
      xMax: W - 4.2,
      yMin: dzDepth + 3.4,
      yMax: H * 0.5 - 2.4,
      minPoissonDist: 6.0,
      rotChoicesDeg: [0, 90, 180, 270],
    });
  } else if (scenarioLayout === "fields_of_glory") {
    // Scenario IX (*Fields of Glory*, p. 93): Trench Lines battlefield with dedicated Trench Raider
    // sections (>=6" long wholly within 8" of each 6" DZ) + central & flank non-objective ruins.
    const midPieces = instantiateJitteredCenterpiece({
      label: "Central Ruin Strongpoint",
      requireMidpointCover: false,
    });
    registerPlacedGroup(ctx, midPieces);
  } else if (anchorObjectives) {
    const midPieces = instantiateJitteredCenterpiece({
      label: "Objective 3 Ruin (Center)",
      objectiveId: "obj_3",
      compoundIdOverride: "cmp_obj_3",
      requireMidpointCover: true,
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
    const midPieces = instantiateJitteredCenterpiece({
      requireMidpointCover: false,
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
  const areaScale = computeBoardAreaScale(board);
  const pairTarget =
    W >= 44
      ? symmetry === "asymmetric"
        ? Math.round(2.2 * areaScale)
        : Math.max(2, Math.round(1.4 * areaScale))
      : symmetry === "asymmetric"
      ? 2
      : 1;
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
    "rocky_plateau",
  ];
  const landmarkPool = [
    "desecrated_shrine",
    "landmark_wrecked_tank",
    "landmark_felled_statue",
  ];
  const difficultPool =
    W < 44
      ? archetype === "trench_lines"
        ? ["shell_crater", "difficult_mud_shellscrape", "rubble_field"]
        : ["shell_crater", "rubble_field"]
      : ["shell_crater", "rubble_field", "difficult_mud_shellscrape"];
  const linearCoverPool = [
    "cover_crescent_sandbags",
    "cover_supply_strongpoint",
    "cover_tank_traps",
    "sandbag_barricade",
    "ruined_stone_wall",
  ];
  const satelliteCoverAndRubblePool =
    W < 44
      ? [
          "cover_crescent_sandbags",
          "cover_supply_strongpoint",
          "cover_tank_traps",
          "sandbag_barricade",
        ]
      : [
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
  const nmlRuinYMin = dzDepth + 3.45;
  const nmlRuinYMax =
    symmetry === "asymmetric" ? H - dzDepth - 3.45 : H * 0.5 - 1.1;

  if (archetype === "trench_lines") {
    if (scenarioLayout === "from_below") {
      // In Scenario VIII (*From Below*), 3 Ichor Pits sit across y=18 with strict >= 1.0" clearance;
      // route NML trenches cleanly in South & North aprons around the pits!
      placeBentChevronEntrenchments(
        ctx,
        board,
        dzDepth,
        archetype,
        symmetry,
        rng,
        symmetry === "asymmetric" ? 3 : 2,
        { relaxParapets: relaxOptional }
      );
    } else {
      const trenchBuilt = buildConnectedFrontlineTrenchNetwork(
        ctx,
        board,
        dzDepth,
        symmetry,
        rng,
        preferHighTrenchSalient,
        trenchTopologyVariant
      );
      if (!trenchBuilt && allowEarlyQuotaAbort) {
        return { deploymentZones, terrain: ctx.terrain, scenarioMarkers };
      }
      if (scenarioLayout === "fields_of_glory") {
        placeFieldsOfGloryTrenchRaiderSections(ctx, board, dzDepth, symmetry, rng);
      }
    }
    // 0.5) Carved Sector-Scale +2.0" Earthwork Islands (3–5 on 36"×36", scaled by areaScale on 48"×48") + Layer-Cake Stacked Features!
    placeEdgeButtressedEarthworkSectors(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      { targetSectors: Math.max(4, Math.min(8, Math.round(4 * areaScale))) }
    );
    // 1) Quota-First Raised Ground (>= 1) BEFORE landmarks, optional scatter, and smoke
    if (W >= 44) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: ["earthwork_artillery_berm", "rocky_plateau"],
        targetPairsOrCount: symmetry === "asymmetric" ? 2 : 1,
        xMin: 4.2,
        xMax: W - 4.2,
        yMin: dzDepth + 2.2,
        yMax: symmetry === "asymmetric" ? H - dzDepth - 2.2 : H * 0.5 - 1.1,
        minPoissonDist: 5.2,
        rotChoicesDeg: [-28, -15, 0, 15, 28],
      });
    }
    if (computeArchetypeQuotaSummary(ctx.terrain).raisedGroundEquiv < 1) {
      ensureTrenchLinesRaisedGroundQuota(
        ctx,
        board,
        dzDepth,
        symmetry,
        deploymentZones,
        ruleset,
        anchorObjectives ? 5 : 0,
        createMulberry32((subSeed ^ 0x2f91b4c7) >>> 0)
      );
    }
    const postTrenchRaisedQ = computeArchetypeQuotaSummary(ctx.terrain);
    if (
      allowEarlyQuotaAbort &&
      (postTrenchRaisedQ.trenchesEquiv < 4 ||
        postTrenchRaisedQ.raisedGroundEquiv < 1)
    ) {
      return { deploymentZones, terrain: ctx.terrain, scenarioMarkers };
    }
    // 2) Quota-First Linear Cover on 36x36 `trench_lines` BEFORE landmarks, optional scatter, and smoke
    if (W < 44 && postTrenchRaisedQ.linearCoverEquiv < 2) {
      scatterViaPoissonFreeSpace(
        ctx,
        board,
        dzDepth,
        symmetry,
        createMulberry32((subSeed ^ 0x41c9e2b3) >>> 0),
        {
          prefabPool: ["cover_crescent_sandbags", "sandbag_barricade"],
          targetPairsOrCount: 1,
          xMin: 3.6,
          xMax: W - 3.6,
          yMin: dzDepth + 1.8,
          yMax: symmetry === "asymmetric" ? H - dzDepth - 1.8 : H * 0.5 - 1.1,
          minPoissonDist: 4.2,
          rotChoicesDeg: [-28, -14, 0, 14, 28],
        }
      );
    }
    // 3) Mandatory Landmarks (>= 2 equiv)
    const lmYLo = !allowDzTerrain || W >= 44 ? dzDepth + 1.5 : 3.2;
    scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: landmarkPool,
      targetPairsOrCount: pairTarget,
      xMin: 3.4,
      xMax: W - 3.4,
      yMin: lmYLo,
      yMax: symmetry === "asymmetric" ? H - lmYLo : H * 0.5 - 0.5,
      minPoissonDist: 3.8,
      allowDeploymentZoneTerrain: allowDzTerrain,
    });
  } else if (archetype === "decimated_ruins") {
    // Place bridge-partner urban ruins 2.0"-7.5" across from open +3.0" rims FIRST while street space is 100% open!
    // In asymmetric mode, place 2 independent bridge partners (1 pair in symmetric modes) so >=2 bridges snap immediately!
    const initialPartnersTarget = symmetry === "asymmetric" ? 2 : 1;
    for (let pIdx = 0; pIdx < initialPartnersTarget; pIdx++) {
      placeBridgePartnerUrbanStructure(
        ctx,
        board,
        dzDepth,
        symmetry,
        archetype,
        rng,
        compactBridgeRuinOnlyPool
      );
    }

    if (computeArchetypeQuotaSummary(ctx.terrain).ruinedBuildingsCount < 6) {
      scatterViaPoissonFreeSpace(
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
          yMin: nmlRuinYMin,
          yMax: Math.max(nmlRuinYMin + 0.8, nmlRuinYMax),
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

    // Guarantee >= 2 inter-building bridges right now BEFORE trenches, rivers, smoke, or satellites consume pockets!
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

    // Allow post-stitching courtyard wings & roof-to-roof catwalks to supply remaining bridges/ruins
    if (allowEarlyQuotaAbort && earlyQuotas.ruinedBuildingsCount < 5) {
      return { deploymentZones, terrain: ctx.terrain, scenarioMarkers };
    }

    // Extra anti-clumped NML duckboard trenches (1-2 on 36x36, 2-3 on 48x48; whenever >=2, split across South & North NML with >=8" separation)
    const urbanTrenchTarget =
      W >= 44
        ? symmetry === "asymmetric"
          ? rng() < 0.5
            ? 2
            : 3
          : 1
        : symmetry === "asymmetric"
        ? attemptNumber >= 3
          ? 1
          : 2
        : 1;
    placeBentChevronEntrenchments(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      urbanTrenchTarget,
      { relaxParapets: relaxOptional }
    );

    const requiredUrbanNmlTrenches = W >= 44 ? 2 : 1;
    let curUrbanTrenches = countStandaloneNmlTrenches();
    if (curUrbanTrenches < requiredUrbanNmlTrenches && !relaxOptional) {
      const rem = requiredUrbanNmlTrenches - curUrbanTrenches;
      placeBentChevronEntrenchments(
        ctx,
        board,
        dzDepth,
        archetype,
        symmetry,
        rng,
        symmetry === "asymmetric" ? rem : Math.ceil(rem * 0.5),
        { relaxParapets: true }
      );
      curUrbanTrenches = countStandaloneNmlTrenches();
    }
    if (
      curUrbanTrenches < requiredUrbanNmlTrenches &&
      symmetry === "quasi_symmetric"
    ) {
      placeBentChevronEntrenchments(
        ctx,
        board,
        dzDepth,
        archetype,
        "asymmetric",
        rng,
        requiredUrbanNmlTrenches - curUrbanTrenches,
        { relaxParapets: true }
      );
    }

    // Optional urban canal / meandering stream (~25% of decimated_ruins seeds) AFTER bridges & NML trenches are secured
    if (!relaxOptional) {
      tryBuildMeanderingWatercourse(
        ctx,
        board,
        dzDepth,
        archetype,
        symmetry,
        rng
      );
    }
  } else {
    // `no_mans_land` — Anti-clumped 3-4-segment duckboard NML trenches (2-3 on 36x36, 3-4 on 48x48), Raised Ground & Landmarks FIRST!
    const nmlTrenchTarget =
      W >= 44
        ? symmetry === "asymmetric"
          ? rng() < 0.5
            ? 3
            : 4
          : 2
        : symmetry === "asymmetric"
        ? rng() < 0.5
          ? 2
          : 3
        : 1;
    placeBentChevronEntrenchments(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      nmlTrenchTarget,
      {
        relaxParapets: relaxOptional,
        ...(scenarioLayout === "the_high_ground"
          ? { minBuildingGap: 1.02 }
          : {}),
      }
    );

    // 2) Raised ground (`rocky_plateau` with rear approach + `earthwork_artillery_berm`)
    const raisedYLo = !allowDzTerrain ? dzDepth + 2.2 : 3.7;
    let raisedPlaced = 0;
    if (rng() < 0.84) {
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
          yMin: raisedYLo,
          yMax: symmetry === "asymmetric" ? H - raisedYLo : H * 0.5 - 1.1,
          minPoissonDist: 5.2,
          rotChoicesDeg: [-28, -15, 0, 15, 28, 42],
          allowDeploymentZoneTerrain: allowDzTerrain,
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
          prefabPool: ["rocky_plateau", "earthwork_artillery_berm"],
          targetPairsOrCount: pairTarget - raisedPlaced,
          xMin: 4.4,
          xMax: W - 4.4,
          yMin: dzDepth + 2.1,
          yMax:
            symmetry === "asymmetric"
              ? H - dzDepth - 2.1
              : H * 0.5 - 1.1,
          minPoissonDist: 4.8,
          rotChoicesDeg: [-28, -15, 0, 15, 28],
          allowDeploymentZoneTerrain: false,
        }
      );
    }

    // Also place broad carved +2.0" earthwork bastions + Layer-Cake features on No Man's Land (scaled by areaScale)!
    placeEdgeButtressedEarthworkSectors(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng,
      { targetSectors: Math.max(2, Math.min(5, Math.round(2 * areaScale))) }
    );

    // 3) Stack 1-2 hilltop cover/landmark child pieces wholly inside placed `rocky_plateau`s
    populateStackedHilltopFeatures(ctx, board, symmetry, rng);

    // 4) Mandatory Landmarks (>= 2 equiv on 36x36, scaled by areaScale on 48x48)
    const landmarkMin = Math.max(3, Math.round(2.6 * areaScale));
    const preLandmarkQuotas = computeArchetypeQuotaSummary(ctx.terrain);
    if (preLandmarkQuotas.landmarksEquiv < landmarkMin) {
      const needLmGroups =
        symmetry === "asymmetric"
          ? landmarkMin - preLandmarkQuotas.landmarksEquiv
          : Math.ceil((landmarkMin - preLandmarkQuotas.landmarksEquiv) * 0.5);
      const nmlLmYLo =
        !allowDzTerrain || scenarioLayout === "the_high_ground"
          ? dzDepth + 1.5
          : 3.0;
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: landmarkPool,
        targetPairsOrCount: needLmGroups,
        xMin: 3.3,
        xMax: W - 3.3,
        yMin: nmlLmYLo,
        yMax: symmetry === "asymmetric" ? H - nmlLmYLo : H * 0.5 - 0.4,
        minPoissonDist: 3.4,
        allowDeploymentZoneTerrain: allowDzTerrain,
      });
    }
  }

  // Also stack hilltop children if `decimated_ruins` or `trench_lines` placed a `rocky_plateau`
  if (archetype !== "no_mans_land") {
    populateStackedHilltopFeatures(ctx, board, symmetry, rng);
  }

  // 2A.5. Inward-Facing Courtyard / Cloister Compounds, Visible OPEN Plaza Skirts &
  //       Non-Objective Flank Compounds (scaled proportionally by areaScale on 48"×48")
  if (scenarioLayout !== "the_high_ground") {
    stitchCompoundBlocksAndSatellites(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      createMulberry32((subSeed ^ 0x6b2f91d3) >>> 0)
    );
    // Snap roof-to-roof +3.0" plank catwalks across newly stitched opposing courtyard wings!
    if (archetype === "decimated_ruins") {
      const targetBridges = Math.max(2, Math.round(2 * areaScale));
      const curBridges = computeArchetypeQuotaSummary(ctx.terrain).bridgesCount;
      if (curBridges < targetBridges + 1) {
        snapBridgesBetweenElevatedStructures(
          ctx,
          board,
          symmetry,
          rng,
          Math.max(1, targetBridges + 1 - curBridges)
        );
      }
    }
  }

  // 2A.6. Populated Deployment Zones (Rulebook pp. 29, 32, 77; skipped when allowDeploymentZoneTerrain === false)
  //       Runs BEFORE dynamic sightline closure so DZ ruins & earthworks naturally screen Turn-1 LoS!
  if (allowDzTerrain) {
    populateDeploymentZones(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      createMulberry32((subSeed ^ 0x3d8a19c5) >>> 0),
      { scenarioLayout }
    );
  }

  // 2B. Dynamic Sightline Closure & DZ Staging Protection BEFORE 0" ground area scatter litters DZ aprons!
  closeOpenSightCorridorsAndStagingGaps(
    ctx,
    board,
    dzDepth,
    symmetry,
    ruleset,
    rng,
    allowDzTerrain
  );

  // 2C. Mandatory +25-33% Richer Midfield 0" Area & Linear Cover Scatter (scaled by areaScale on 48"×48")
  const scaledDiffTarget = Math.max(3, Math.round(2.7 * areaScale));
  const scaledHazTarget = Math.max(2, Math.round(2.4 * areaScale));
  const scaledLinCoverTarget = Math.max(3, Math.round(2.7 * areaScale));
  if (archetype === "trench_lines" || archetype === "no_mans_land") {
    const curQ = computeArchetypeQuotaSummary(ctx.terrain);
    const hazardGroupsWanted =
      curQ.dangerousEquiv >= scaledHazTarget
        ? W >= 44
          ? 1
          : 0
        : symmetry === "asymmetric"
        ? Math.max(1, scaledHazTarget - curQ.dangerousEquiv)
        : Math.max(1, Math.ceil((scaledHazTarget - curQ.dangerousEquiv) * 0.5));
    if (hazardGroupsWanted > 0) {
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
    }
    if (curQ.difficultEquiv < scaledDiffTarget) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: difficultPool,
        targetPairsOrCount:
          symmetry === "asymmetric"
            ? scaledDiffTarget - curQ.difficultEquiv
            : Math.max(1, Math.ceil((scaledDiffTarget - curQ.difficultEquiv) * 0.5)),
        xMin: 3.2,
        xMax: W - 3.2,
        yMin: dzDepth + 0.8,
        yMax: symmetry === "asymmetric" ? H - dzDepth - 0.8 : H * 0.5 + 0.5,
        minPoissonDist: 3.5,
      });
    }
    if (!(archetype === "trench_lines" && W < 44 && curQ.linearCoverEquiv >= 3)) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: linearCoverPool,
        targetPairsOrCount:
          W >= 44
            ? symmetry === "asymmetric"
              ? Math.max(4, scaledLinCoverTarget)
              : Math.max(2, Math.ceil(scaledLinCoverTarget * 0.55))
            : symmetry === "asymmetric"
            ? 2
            : 2,
        xMin: 3.6,
        xMax: W - 3.6,
        yMin: dzDepth + 1.8,
        yMax: symmetry === "asymmetric" ? H - dzDepth - 1.8 : H * 0.5 - 1.1,
        minPoissonDist: 3.8,
        rotChoicesDeg: [-45, -25, 0, 25, 45],
        allowDeploymentZoneTerrain: allowDzTerrain,
      });
    }
  } else {
    const preDiffQ = computeArchetypeQuotaSummary(ctx.terrain);
    const diffNeeded = Math.max(0, scaledDiffTarget - preDiffQ.difficultEquiv);
    if (diffNeeded > 0) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: difficultPool,
        targetPairsOrCount:
          symmetry === "asymmetric" ? diffNeeded : Math.ceil(diffNeeded * 0.5),
        xMin: 3.4,
        xMax: W - 3.4,
        yMin: dzDepth + 0.8,
        yMax: symmetry === "asymmetric" ? H - dzDepth - 0.8 : H * 0.5 + 0.5,
        minPoissonDist: 3.8,
      });
    }
    const curQ = computeArchetypeQuotaSummary(ctx.terrain);
    if (curQ.linearCoverEquiv < scaledLinCoverTarget) {
      scatterViaPoissonFreeSpace(ctx, board, dzDepth, symmetry, rng, {
        prefabPool: linearCoverPool,
        targetPairsOrCount:
          symmetry === "asymmetric"
            ? scaledLinCoverTarget - curQ.linearCoverEquiv
            : Math.ceil((scaledLinCoverTarget - curQ.linearCoverEquiv) * 0.5),
        xMin: 3.6,
        xMax: W - 3.6,
        yMin: dzDepth + 1.6,
        yMax: symmetry === "asymmetric" ? H - dzDepth - 1.6 : H * 0.5 - 1.1,
        minPoissonDist: 3.8,
        rotChoicesDeg: [-42, -22, 0, 22, 42],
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
    const effYLow = !allowDzTerrain ? Math.max(yLow, dzDepth + 1.35) : yLow;
    const effYHigh = !allowDzTerrain ? Math.min(yHigh, H - dzDepth - 1.35) : yHigh;
    const rawGridPts: Point2D[] = [];
    const yMaxScan = symmetry === "quasi_symmetric" ? H - effYLow : effYHigh;
    for (let gy = effYLow; gy <= effYHigh + 1e-3; gy += 1.45) {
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
          const jy = Math.max(effYLow, Math.min(effYHigh, gy + (rng() - 0.5) * 0.55));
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

    const maxSmokeClouds = W < 44 ? 3 : 5;
    for (const scatterBuf of [0.24, 0.12, 0.06]) {
      if (addedEquiv >= neededEquivCount) break;
      for (const pt of rawGridPts) {
        if (addedEquiv >= neededEquivCount) break;
        const isCenterCandidate =
          Math.abs(pt.x - W * 0.5) < 0.15 && Math.abs(pt.y - H * 0.5) < 0.15;
        let placedAtPt = false;
        for (let k = 0; k < prefabIds.length && !placedAtPt; k++) {
          const pid = prefabIds[(pickStep + k) % prefabIds.length];
          if (pid === "thick_smoke_bank") {
            const curSmoke = ctx.terrain.filter((p) =>
              p.tags.includes("smoke")
            ).length;
            const smokeAdd =
              symmetry === "asymmetric" || isCenterCandidate ? 1 : 2;
            if (curSmoke + smokeAdd > maxSmokeClouds) {
              if (
                symmetry !== "rotational_180" &&
                curSmoke + 1 <= maxSmokeClouds &&
                isCenterCandidate
              ) {
                // allow center single
              } else if (
                symmetry === "quasi_symmetric" &&
                curSmoke + 1 <= maxSmokeClouds
              ) {
                // fall through to asymmetric single below
              } else {
                continue;
              }
            }
          }
          const isSoft = SOFT_AREA_OR_LOW_COVER_IDS.has(pid);
          const bldgBuf = isSoft
            ? scatterBuf
            : scatterBuf < 0.2
            ? 0.55
            : undefined;
          for (const rot of rotSlice) {
            if (
              wouldCreateCollinearDzWallRow(
                ctx.terrain,
                pt.y,
                pid,
                board,
                dzDepth,
                rot
              )
            ) {
              continue;
            }
            const canTryPrimary =
              pid !== "thick_smoke_bank" ||
              ctx.terrain.filter((p) => p.tags.includes("smoke")).length +
                (symmetry === "asymmetric" || isCenterCandidate ? 1 : 2) <=
                maxSmokeClouds;
            if (
              canTryPrimary &&
              pt.y <= yHigh + 0.05 &&
              tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, symmetry, rng, {
                southPrefabId: pid,
                center: pt,
                rotDeg: rot,
                buildingBufferInches: bldgBuf,
                scatterBufferInches: scatterBuf,
                allowDeploymentZoneTerrain: allowDzTerrain,
              })
            ) {
              addedEquiv +=
                symmetry === "asymmetric" || isCenterCandidate ? 1 : 2;
              pickStep += 1;
              placedAtPt = true;
              break;
            }
            const canTryAsymSingle =
              pid !== "thick_smoke_bank" ||
              ctx.terrain.filter((p) => p.tags.includes("smoke")).length + 1 <=
                maxSmokeClouds;
            if (
              canTryAsymSingle &&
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
                  allowDeploymentZoneTerrain: allowDzTerrain,
                }
              )
            ) {
              addedEquiv += 1;
              pickStep += 1;
              placedAtPt = true;
              break;
            }
          }
        }
      }
    }
  };

  let quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
  const yTopSearchMax =
    symmetry === "asymmetric" ? H - dzDepth - 1.2 : H * 0.5 - 1.1;

  const minNmlTrenchCount =
    archetype === "no_mans_land"
      ? W >= 44
        ? 3
        : 2
      : archetype === "decimated_ruins"
      ? W >= 44
        ? 2
        : attemptNumber >= 3
        ? 1
        : 2
      : 0;
  if (minNmlTrenchCount > 0) {
    const curTrenches = countStandaloneNmlTrenches();
    if (curTrenches < minNmlTrenchCount) {
      const rem = minNmlTrenchCount - curTrenches;
      placeBentChevronEntrenchments(
        ctx,
        board,
        dzDepth,
        archetype,
        symmetry,
        rng,
        symmetry === "asymmetric" ? rem : Math.ceil(rem * 0.5),
        { relaxParapets: true }
      );
      const hardMinNmlTrenches =
        archetype === "no_mans_land"
          ? W >= 44
            ? 3
            : 2
          : W >= 44
          ? 2
          : 1;
      const afterSymTrenches = countStandaloneNmlTrenches();
      if (
        symmetry === "quasi_symmetric" &&
        afterSymTrenches < hardMinNmlTrenches
      ) {
        placeBentChevronEntrenchments(
          ctx,
          board,
          dzDepth,
          archetype,
          "asymmetric",
          rng,
          hardMinNmlTrenches - afterSymTrenches,
          { relaxParapets: true }
        );
      }
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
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
        nmlRuinYMin,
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
        2 - quotasNow.trenchesEquiv,
        {
          relaxParapets: true,
          ...(scenarioLayout === "the_high_ground"
            ? { minBuildingGap: 1.02 }
            : {}),
        }
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
      if (symmetry === "quasi_symmetric" && quotasNow.trenchesEquiv < 2) {
        placeBentChevronEntrenchments(
          ctx,
          board,
          dzDepth,
          archetype,
          "asymmetric",
          rng,
          2 - quotasNow.trenchesEquiv,
          {
            relaxParapets: true,
            ...(scenarioLayout === "the_high_ground"
              ? { minBuildingGap: 1.02 }
              : {}),
          }
        );
        quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
      }
    }
    if (archetype === "trench_lines" && quotasNow.raisedGroundEquiv < 1) {
      ensureTrenchLinesRaisedGroundQuota(
        ctx,
        board,
        dzDepth,
        symmetry,
        deploymentZones,
        ruleset,
        anchorObjectives ? 5 : 0,
        createMulberry32((subSeed ^ 0x7a3d51e9) >>> 0)
      );
      populateStackedHilltopFeatures(ctx, board, symmetry, rng);
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (archetype === "trench_lines" && quotasNow.linearCoverEquiv < 2) {
      topUpInFreeGridPocket(
        linearCoverPool,
        2 - quotasNow.linearCoverEquiv,
        dzDepth + 1.6,
        yTopSearchMax,
        [-15, 0, 15]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (archetype === "no_mans_land" && quotasNow.raisedGroundEquiv < 2) {
      topUpInFreeGridPocket(
        [
          "earthwork_artillery_berm",
          "rocky_plateau",
          "compact_artillery_berm_76",
          "compact_rocky_plateau_74",
        ],
        2 - quotasNow.raisedGroundEquiv,
        dzDepth + 2.1,
        yTopSearchMax,
        [-15, 0, 15, 90, -90]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
      if (quotasNow.raisedGroundEquiv < 2) {
        ensureTrenchLinesRaisedGroundQuota(
          ctx,
          board,
          dzDepth,
          symmetry,
          deploymentZones,
          ruleset,
          anchorObjectives ? 5 : 0,
          createMulberry32((subSeed ^ 0x7b4c21e3) >>> 0)
        );
      }
      populateStackedHilltopFeatures(ctx, board, symmetry, rng);
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.landmarksEquiv < 2) {
      topUpInFreeGridPocket(
        ["desecrated_shrine", "landmark_felled_statue", "landmark_wrecked_tank"],
        2 - quotasNow.landmarksEquiv,
        2.8,
        yTopSearchMax,
        [0, 15, -15]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.dangerousEquiv < 2) {
      topUpInFreeGridPocket(
        ["barbed_wire_roll", "burning_hellfire_crater", "mustard_gas_bog"],
        2 - quotasNow.dangerousEquiv,
        dzDepth + 1.45,
        symmetry === "asymmetric" ? H - dzDepth - 1.45 : H * 0.5,
        [0, -18, 18]
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    if (quotasNow.difficultEquiv < 2) {
      topUpInFreeGridPocket(
        difficultPool,
        2 - quotasNow.difficultEquiv,
        dzDepth + 0.8,
        yTopSearchMax
      );
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    const minSmokeTarget = W < 44 ? 2 : 3;
    if (quotasNow.smokeEquiv < minSmokeTarget) {
      topUpInFreeGridPocket(
        ["thick_smoke_bank"],
        minSmokeTarget - quotasNow.smokeEquiv,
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
      1,
      { relaxParapets: relaxOptional }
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
            nmlRuinYMin,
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
          ["earthwork_artillery_berm", "rocky_plateau"],
          2,
          dzDepth + 2.1,
          yTopSearchMax,
          [-15, 0, 15]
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
        difficultPool,
        2 - quotasNow.difficultEquiv,
        dzDepth + 0.8,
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
      quotasNow = computeArchetypeQuotaSummary(ctx.terrain);
    }
    // Verify Smoke spawns in ALL 3 archetypes (Rulebook pp. 31-32): guarantee >= 1 NML Smoke Bank in decimated_ruins!
    if (quotasNow.smokeEquiv < 1) {
      topUpInFreeGridPocket(
        ["thick_smoke_bank"],
        1,
        dzDepth + 3.25,
        symmetry === "asymmetric" ? H - dzDepth - 3.25 : H * 0.5,
        [90, 0, -25]
      );
    }
  }

  if (
    allowEarlyQuotaAbort &&
    archetype === "trench_lines" &&
    (quotasNow.trenchesEquiv < 4 ||
      quotasNow.raisedGroundEquiv < 1 ||
      quotasNow.landmarksEquiv < 2 ||
      quotasNow.linearCoverEquiv < 2)
  ) {
    return { deploymentZones, terrain: ctx.terrain, scenarioMarkers };
  }

  // 3B. Independent Per-DZ Staging Guarantee on 12" Deployment Zones (`48"×48"`)
  //     (2-3 non-hazardous staging pieces in BOTH South DZ and North DZ even in `asymmetric` mode, >= 75% deployable)
  if (dzDepth >= 10 && allowDzTerrain) {
    ensureTwelveInchPerDzStaging(
      ctx,
      board,
      dzDepth,
      archetype,
      symmetry,
      rng
    );
  }

  // 4. Optional Decorative Tactical Satellites & 0.85"-1.10" Infantry Squeeze Shortcuts LAST
  //    (Relaxed automatically on attempt >= 4 per Stop-Loss Rule so crowded seeds converge fast!)
  if (!relaxOptional) {
    placeInfantrySqueezeShortcuts(
      ctx,
      board,
      dzDepth,
      symmetry,
      rng,
      symmetry === "asymmetric" ? 2 : 1
    );
  }

  const baseSatTarget =
    archetype === "decimated_ruins"
      ? symmetry === "asymmetric"
        ? 4
        : 3
      : symmetry === "asymmetric"
      ? 3
      : 2;
  const satTarget = relaxOptional
    ? Math.max(0, Math.floor(baseSatTarget * 0.5))
    : Math.max(baseSatTarget, Math.round(baseSatTarget * areaScale));
  if (satTarget > 0) {
    placeTacticalSatelliteClusters(ctx, board, dzDepth, symmetry, rng, {
      prefabPool: satelliteCoverAndRubblePool,
      targetGroups: satTarget,
    });
  }

  // 5. Final Deterministic Non-Overlapping Bowling-Alley Closer (post-trenches, scatter, smoke & satellites)
  //    Uses an isolated deterministic sub-PRNG so zero-open-column maps retain 100% identical RNG streams.
  closeRemainingBowlingAlleyColumns(
    ctx,
    board,
    dzDepth,
    archetype,
    symmetry,
    ruleset,
    anchorObjectives ? 5 : 0,
    createMulberry32((subSeed ^ 0x5bf03635) >>> 0),
    allowDzTerrain
  );

  // 6. Final Strict Two-Anchor Plank-Bridge Prune Pass (0 orphaned or single-ended planks!)
  pruneUnanchoredPlankBridges(ctx);

  return {
    deploymentZones,
    terrain: ctx.terrain,
    scenarioMarkers,
  };
}

/**
 * Post-scatter deterministic non-overlapping bowling-alley closer:
 * Scans the exact `X = 2, 4, ..., W - 2` columns evaluated by `auditBattlefieldGoldenRules`:
 *  1. First tries compact, threat-facing (`dot >= 0.82` / `>= 0.55`) solid LoS/cover breakers
 *     (compact sap-elbow sandbag parapet, crescent sandbags, sandbag barricade, shrine monument,
 *     supply strongpoint, stone wall) in the largest open `Y` pockets along `colX`, verifying
 *     `0` polygon overlaps and `>= 2` `60mm` BFS lanes + all Objectives reachable.
 *  2. Falls back to a compact non-overlapping `thick_smoke_bank` (`100%` Open for `60mm` BFS +
 *     `100%` `0"` LoS blocker) — or relocates an existing redundant smoke cloud/pair whose `X`
 *     column is already blocked by an Objective ruin so `36"×36"` stays strictly `<= 3` smoke clouds.
 */
function closeRemainingBowlingAlleyColumns(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  ruleset: RulesetConstants,
  expectedObjectives: number,
  rng: () => number,
  allowDzTerrain = true
): void {
  const W = board.width;
  const H = board.height;
  const ySouthProbe = Math.max(1.2, dzDepth - 1.0);
  const yNorthProbe = Math.min(H - 1.2, H - dzDepth + 1.0);
  const obsSouth32 = makeAuditDummyProfile("obs_s", "south", 32, 1.5);
  const obsNorth32 = makeAuditDummyProfile("obs_n", "north", 32, 1.5);
  const maxSmokeCap = W < 44 ? 3 : 5;
  const cachedBBoxes = new WeakMap<TerrainPiece, BBox2D>();
  const getCachedPieceBBox = (p: TerrainPiece): BBox2D => {
    let bb = cachedBBoxes.get(p);
    if (!bb) {
      bb = computePointsBBox(p.points);
      cachedBBoxes.set(p, bb);
    }
    return bb;
  };

  const isAuditColumnProtected = (
    colX: number,
    terrainList: readonly TerrainPiece[] = ctx.terrain
  ): boolean => {
    const sPos = makeAuditDummyState(colX, ySouthProbe, 0, "south");
    const nPos = makeAuditDummyState(colX, yNorthProbe, 0, "north");
    const colTerrain: TerrainPiece[] = [];
    const localNorthCov: TerrainPiece[] = [];
    const localSouthCov: TerrainPiece[] = [];

    for (let i = 0; i < terrainList.length; i++) {
      const p = terrainList[i];
      if (
        !p.tags.includes("smoke") &&
        p.blockingZ <= 0.05 &&
        Math.abs(p.floorZ) <= 0.05 &&
        p.undersideZ === undefined
      ) {
        continue;
      }
      const bb = getCachedPieceBBox(p);
      if (colX + 0.75 >= bb.minX && colX - 0.75 <= bb.maxX) {
        colTerrain.push(p);
      }
      if (!p.tags.includes("smoke") && p.tags.includes("cover")) {
        if (colX + 1.1 >= bb.minX && colX - 1.1 <= bb.maxX) {
          if (yNorthProbe + 1.1 >= bb.minY && yNorthProbe - 1.1 <= bb.maxY) {
            localNorthCov.push(p);
          }
          if (ySouthProbe + 1.1 >= bb.minY && ySouthProbe - 1.1 <= bb.maxY) {
            localSouthCov.push(p);
          }
        }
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
    if (los.status !== "CLEAR") return true;

    if (
      localNorthCov.length > 0 &&
      evaluateTargetCover25D({
        observerProfile: obsSouth32,
        observerState: sPos,
        targetProfile: obsNorth32,
        targetState: nPos,
        terrain: localNorthCov,
        statusFlags: ruleset.statusFlags,
      }).hasCover
    ) {
      return true;
    }
    if (
      localSouthCov.length > 0 &&
      evaluateTargetCover25D({
        observerProfile: obsNorth32,
        observerState: nPos,
        targetProfile: obsSouth32,
        targetState: sPos,
        terrain: localSouthCov,
        statusFlags: ruleset.statusFlags,
      }).hasCover
    ) {
      return true;
    }
    return false;
  };

  const listOpenColumns = (
    terrainList: readonly TerrainPiece[] = ctx.terrain
  ): number[] => {
    const out: number[] = [];
    for (let x = 2.0; x <= W - 2.0 + 1e-4; x += 2.0) {
      if (!isAuditColumnProtected(x, terrainList)) {
        out.push(roundCoord(x));
      }
    }
    return out;
  };

  const initialOpen = listOpenColumns();
  const minSmokeNeeded =
    archetype === "trench_lines" || archetype === "no_mans_land" ? 2 : 1;
  const minDangerousNeeded =
    archetype === "trench_lines" || archetype === "no_mans_land" ? 2 : 0;
  const minLandmarksNeeded =
    archetype === "trench_lines" || archetype === "no_mans_land" ? 2 : 0;
  const minDifficultNeeded = 2;
  const preQuotas = computeArchetypeQuotaSummary(ctx.terrain);
  const curSmokeStart = ctx.terrain.filter((p) => p.tags.includes("smoke")).length;
  if (
    initialOpen.length === 0 &&
    curSmokeStart >= minSmokeNeeded &&
    preQuotas.dangerousEquiv >= minDangerousNeeded &&
    preQuotas.landmarksEquiv >= minLandmarksNeeded &&
    preQuotas.difficultEquiv >= minDifficultNeeded
  ) {
    return;
  }

  const interiorOpen = initialOpen.filter((x) => x > 4.6 && x < W - 4.6);
  const outerOpen = initialOpen.filter((x) => x <= 4.6 || x >= W - 4.6);
  const orderedOpen = [...interiorOpen, ...outerOpen];
  const dummyDz: DeploymentZone[] = [
    {
      id: "dz_south",
      side: "south",
      label: "South",
      points: rectPts(0, 0, W, dzDepth),
    },
    {
      id: "dz_north",
      side: "north",
      label: "North",
      points: rectPts(0, H - dzDepth, W, H),
    },
  ];

  const isPieceListCleanNonOverlapping = (
    pieces: readonly TerrainPiece[],
    minEdgeGap = 0.04
  ): boolean => {
    for (const cand of pieces) {
      const cBB = computePointsBBox(cand.points);
      const isSmoke = cand.tags.includes("smoke");
      const minYAllowed = isSmoke
        ? dzDepth + 2.05
        : !allowDzTerrain
        ? dzDepth + 0.25
        : 1.56;
      const maxYAllowed = isSmoke
        ? H - dzDepth - 2.05
        : !allowDzTerrain
        ? H - dzDepth - 0.25
        : H - 1.56;
      for (const pt of cand.points) {
        if (
          pt.x < 1.56 ||
          pt.x > W - 1.56 ||
          pt.y < minYAllowed ||
          pt.y > maxYAllowed
        ) {
          return false;
        }
      }
      const candIsSolidBlocker =
        !isSmoke &&
        (cand.tags.includes("impassable") ||
          (isNonStandableBarrierPiece(cand) && cand.blockingZ > 1.0 + 1e-4) ||
          (cand.floorZ > 1.0 + 1e-4 &&
            !cand.tags.includes("slope") &&
            !cand.tags.includes("ramp") &&
            !cand.tags.includes("ladder")));
      for (const ex of ctx.terrain) {
        if (ex.tags.includes("bridge")) continue;
        const exBB = getCachedPieceBBox(ex);
        if (!bboxesOverlap(cBB, exBB, Math.max(minEdgeGap, 1.32))) continue;
        const exIsSolidBlocker =
          !ex.tags.includes("smoke") &&
          !ex.tags.includes("trench") &&
          !ex.tags.includes("trench_parapet") &&
          !ex.tags.includes("hilltop_child") &&
          !ex.tags.includes("layer_cake_child") &&
          (ex.tags.includes("impassable") ||
            (isNonStandableBarrierPiece(ex) && ex.blockingZ > 1.0 + 1e-4) ||
            (ex.floorZ > 1.0 + 1e-4 &&
              !ex.tags.includes("slope") &&
              !ex.tags.includes("ramp") &&
              !ex.tags.includes("ladder")));
        const effGap = ex.tags.includes("ichor_pit")
          ? Math.max(minEdgeGap, 1.05)
          : candIsSolidBlocker && exIsSolidBlocker
          ? Math.max(minEdgeGap, 1.28)
          : minEdgeGap;
        if (!bboxesOverlap(cBB, exBB, effGap + 0.02)) continue;
        if (isPolygonGapBelow(cand.points, ex.points, effGap, cBB, exBB)) {
          return false;
        }
      }
    }
    if (pieces.length === 2) {
      const bb0 = computePointsBBox(pieces[0].points);
      const bb1 = computePointsBBox(pieces[1].points);
      if (isPolygonGapBelow(pieces[0].points, pieces[1].points, minEdgeGap, bb0, bb1)) {
        return false;
      }
    }
    if (pieces.some((p) => p.tags.includes("smoke"))) {
      // Enforce <= 2 smoke banks within |avgY - H/2| < 2.15" (anti-row constraint)
      const allSmokes = [
        ...ctx.terrain.filter((p) => p.tags.includes("smoke")),
        ...pieces.filter((p) => p.tags.includes("smoke")),
      ];
      let eqCount = 0;
      for (const sm of allSmokes) {
        const avgY =
          sm.points.reduce((acc, p) => acc + p.y, 0) / sm.points.length;
        if (Math.abs(avgY - H * 0.5) < 2.2) eqCount += 1;
      }
      if (eqCount > 2) return false;
    }
    return true;
  };

  const findOpenYPocketsAtX = (probeX: number): Array<{ yMid: number; span: number }> => {
    const stepY = 0.45;
    const freeYs: number[] = [];
    for (let y = 2.4; y <= H - 2.4 + 1e-3; y += stepY) {
      const pt = { x: probeX, y };
      const hitS = ctx.envelopes.some(
        (env) =>
          !env.isBridge &&
          probeX >= env.bbox.minX - 0.25 &&
          probeX <= env.bbox.maxX + 0.25 &&
          y >= env.bbox.minY - 0.25 &&
          y <= env.bbox.maxY + 0.25 &&
          env.parts.some(
            (ep) =>
              pointInPolygon(pt, ep.points) ||
              distanceToPolygonEdges(pt, ep.points) < 0.25
          )
      );
      if (hitS) continue;
      if (symmetry === "rotational_180") {
        const mPt = { x: W - probeX, y: H - y };
        const hitN = ctx.envelopes.some(
          (env) =>
            !env.isBridge &&
            mPt.x >= env.bbox.minX - 0.25 &&
            mPt.x <= env.bbox.maxX + 0.25 &&
            mPt.y >= env.bbox.minY - 0.25 &&
            mPt.y <= env.bbox.maxY + 0.25 &&
            env.parts.some(
              (ep) =>
                pointInPolygon(mPt, ep.points) ||
                distanceToPolygonEdges(mPt, ep.points) < 0.25
            )
        );
        if (hitN) continue;
      }
      freeYs.push(y);
    }

    const pockets: Array<{ yMid: number; span: number }> = [];
    let i = 0;
    while (i < freeYs.length) {
      let j = i;
      while (j + 1 < freeYs.length && freeYs[j + 1] - freeYs[j] <= stepY + 0.05) {
        j += 1;
      }
      const yA = freeYs[i];
      const yB = freeYs[j];
      const span = yB - yA + stepY;
      if (span >= 0.85) {
        pockets.push({ yMid: roundCoord((yA + yB) * 0.5), span });
        if (span >= 3.2) {
          pockets.push({
            yMid: roundCoord(yA + (yB - yA) * 0.3),
            span: span * 0.85,
          });
          pockets.push({
            yMid: roundCoord(yA + (yB - yA) * 0.7),
            span: span * 0.85,
          });
        }
      }
      i = j + 1;
    }
    // Prefer NML pockets first (sorted by largest open Y span descending), then DZ-apron cover pockets
    pockets.sort((a, b) => {
      const aInNml = a.yMid > dzDepth + 0.6 && a.yMid < H - dzDepth - 0.6 ? 1 : 0;
      const bInNml = b.yMid > dzDepth + 0.6 && b.yMid < H - dzDepth - 0.6 ? 1 : 0;
      if (aInNml !== bInNml) return bInNml - aInNml;
      return b.span - a.span;
    });
    return pockets;
  };

  const makeCompactSandbagParapetPair = (
    center: Point2D,
    halfSpanX: number,
    yawOffsetDeg: number,
    include180Mirror: boolean
  ): TerrainPiece[] => {
    const isNorth = center.y > H * 0.5;
    const rot = normalizeDegrees((isNorth ? 180 : 0) + yawOffsetDeg);
    const localRect = rectPts(-halfSpanX, -0.32, halfSpanX, 0.32);
    const ptsA = localRect.map((lp) => {
      const wp = localToWorld(lp, center, rot);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    const idxA = ++ctx.seq;
    const pieceA: TerrainPiece = {
      id: `ter_gen_${idxA}_1`,
      label: include180Mirror
        ? `Sap-Elbow Sandbag Parapet ${idxA} A`
        : `Sap-Elbow Sandbag Parapet ${idxA}`,
      presetId: "low_wall",
      partRole: "cover",
      floorZ: 1.0,
      blockingZ: 1.0,
      tags: [
        "cover",
        "blocking",
        "non_standable",
        "prefab_sandbag_barricade",
        "directional_terrain",
      ],
      locked: false,
      points: ptsA,
    };
    if (!include180Mirror) return [pieceA];
    const idxB = ++ctx.seq;
    const pieceB: TerrainPiece = {
      ...pieceA,
      id: `ter_gen_${idxB}_1`,
      label: `Sap-Elbow Sandbag Parapet ${idxA} B`,
      points: ptsA.map((pt) => ({
        x: roundCoord(W - pt.x),
        y: roundCoord(H - pt.y),
      })),
    };
    return [pieceA, pieceB];
  };

  const makeCompactOrganicSmokePair = (
    center: Point2D,
    rx: number,
    ry: number,
    rotDeg: number,
    include180Mirror: boolean
  ): TerrainPiece[] => {
    const verts = 14;
    const ph0 = rng() * Math.PI * 2;
    const ph1 = rng() * Math.PI * 2;
    const localPts: Point2D[] = [];
    for (let k = 0; k < verts; k++) {
      const theta = (k / verts) * Math.PI * 2;
      const harm =
        1.0 + 0.1 * Math.cos(theta + ph0) + 0.12 * Math.sin(3 * theta + ph1);
      localPts.push({
        x: roundCoord(rx * harm * Math.cos(theta)),
        y: roundCoord(ry * harm * Math.sin(theta)),
      });
    }
    const ptsA = localPts.map((lp) => {
      const wp = localToWorld(lp, center, rotDeg);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    const idxA = ++ctx.seq;
    const pieceA: TerrainPiece = {
      id: `ter_gen_${idxA}_1`,
      label: include180Mirror
        ? `Thick Smoke Bank ${idxA} A`
        : `Thick Smoke Bank ${idxA}`,
      presetId: "low_wall",
      partRole: "smoke",
      floorZ: 0,
      blockingZ: 99,
      tags: ["smoke", "prefab_thick_smoke_bank"],
      locked: false,
      points: ptsA,
    };
    if (!include180Mirror) return [pieceA];
    const idxB = ++ctx.seq;
    const pieceB: TerrainPiece = {
      ...pieceA,
      id: `ter_gen_${idxB}_1`,
      label: `Thick Smoke Bank ${idxA} B`,
      points: ptsA.map((pt) => ({
        x: roundCoord(W - pt.x),
        y: roundCoord(H - pt.y),
      })),
    };
    return [pieceA, pieceB];
  };

  const verifyPlacementPreservesLanesAndCloses = (
    targetCols: readonly number[],
    check60mmLanes: boolean
  ): boolean => {
    for (const c of targetCols) {
      if (!isAuditColumnProtected(c)) return false;
    }
    if (!check60mmLanes) return true;
    const quickAudit = auditBattlefieldGoldenRules({
      board,
      archetype,
      terrain: ctx.terrain,
      deploymentZones: dummyDz,
      ruleset,
      expectedObjectives,
    });
    return (
      quickAudit.solidOverlapClean &&
      quickAudit.outerEdgeMarginClean &&
      quickAudit.saint60mmReachableObjectives >= expectedObjectives &&
      quickAudit.saint60mmDistinctCrossingRoutes >= 2 &&
      quickAudit.southProtectedDzSlots >= 8 &&
      quickAudit.northProtectedDzSlots >= 8
    );
  };

  const handledCols = new Set<number>();

  for (const colX of orderedOpen) {
    if (handledCols.has(colX)) continue;
    if (isAuditColumnProtected(colX)) {
      handledCols.add(colX);
      continue;
    }
    const mirrorColX = roundCoord(W - colX);
    const targetCols =
      symmetry === "rotational_180" && Math.abs(mirrorColX - colX) > 0.1
        ? [colX, mirrorColX]
        : [colX];
    for (const tc of targetCols) handledCols.add(tc);

    const isOuterFlank = colX <= 4.6 || colX >= W - 4.6;
    const xProbeList = isOuterFlank
      ? [
          roundCoord(colX < W * 0.5 ? 3.25 : W - 3.25),
          roundCoord(colX < W * 0.5 ? 4.05 : W - 4.05),
          roundCoord(colX < W * 0.5 ? 4.65 : W - 4.65),
        ]
      : [
          colX,
          roundCoord(Math.max(2.6, colX - 0.35)),
          roundCoord(Math.min(W - 2.6, colX + 0.35)),
          roundCoord(Math.max(2.6, colX - 0.75)),
          roundCoord(Math.min(W - 2.6, colX + 0.75)),
        ];

    const densePocketCenters: Point2D[] = [];
    const seenDenseKeys = new Set<string>();
    const pushDenseCenter = (x: number, y: number): void => {
      const key = `${Math.round(x * 4)}_${Math.round(y * 2)}`;
      if (seenDenseKeys.has(key)) return;
      seenDenseKeys.add(key);
      densePocketCenters.push({ x, y });
    };
    for (const px of xProbeList) {
      for (const pk of findOpenYPocketsAtX(px)) {
        pushDenseCenter(px, pk.yMid);
      }
      for (const extraY of [
        roundCoord(H * 0.5 - 1.15),
        roundCoord(H * 0.5 + 1.15),
        roundCoord(H * 0.5),
        roundCoord(dzDepth + 1.1),
        roundCoord(H - dzDepth - 1.1),
        roundCoord(ySouthProbe + 0.88),
        roundCoord(ySouthProbe - 0.88),
        roundCoord(yNorthProbe - 0.88),
      ]) {
        pushDenseCenter(px, extraY);
      }
    }
    const candidateCenters = densePocketCenters.slice(0, 14);

    let closed = false;
    const symModesToTry: MatchSymmetryMode[] =
      symmetry === "rotational_180"
        ? ["rotational_180"]
        : symmetry === "quasi_symmetric"
        ? ["quasi_symmetric", "asymmetric"]
        : ["asymmetric"];

    // 2.1A: Try 100% 60mm-BFS-passable 1.0" threat-facing cover/LoS breakers FIRST
    //       (standard crescent/sandbag prefabs + compact sap-elbow sandbag parapets in tight pockets)
    for (const mode of symModesToTry) {
      if (closed) break;
      for (const pid of ["cover_crescent_sandbags", "sandbag_barricade"] as const) {
        if (closed) break;
        for (const pt of candidateCenters) {
          // A 1.0" breaker closes the column either in central NML [dzDepth+8.0, H-dzDepth-8.0],
          // on the center column when mirrored across H/2, or on the DZ apron within 1.2" of sPos/nPos!
          const closesAt1In =
            Math.abs(colX - W * 0.5) <= 0.5 ||
            (pt.y >= dzDepth + 8.0 && pt.y <= H - dzDepth - 8.0) ||
            Math.abs(pt.y - ySouthProbe) <= 1.2 ||
            Math.abs(pt.y - yNorthProbe) <= 1.2;
          if (!closesAt1In) continue;

          const savedLen = ctx.terrain.length;
          const savedEnv = ctx.envelopes.length;
          const savedSeq = ctx.seq;
          const rotTry = [-22, -16, 16, 22][Math.floor(rng() * 4)];
          if (
            wouldCreateCollinearDzWallRow(
              ctx.terrain,
              pt.y,
              pid,
              board,
              dzDepth,
              rotTry
            )
          ) {
            continue;
          }
          if (
            tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
              southPrefabId: pid,
              center: pt,
              rotDeg: rotTry,
              buildingBufferInches: 0.04,
              scatterBufferInches: 0.04,
              allowDeploymentZoneTerrain: allowDzTerrain,
            })
          ) {
            if (verifyPlacementPreservesLanesAndCloses(targetCols, false)) {
              closed = true;
              break;
            }
            ctx.terrain.length = savedLen;
            ctx.envelopes.length = savedEnv;
            ctx.seq = savedSeq;
          }
        }
      }
    }

    // Compact sap-elbow sandbag parapet (1.16"-3.1" x 0.56", 1.0" Z -> 100% 60mm passable, dot >= 0.96 >= 0.82; strictly clear of y = dzDepth bumper band!)
    if (!closed) {
      const include180 = symmetry === "rotational_180";
      for (const halfSpan of [1.55, 1.18, 0.86, 0.58]) {
        if (closed) break;
        for (const pt of densePocketCenters) {
          if (Math.abs(pt.y - H * 0.5) < 0.65) continue;
          if (
            Math.abs(pt.y - dzDepth) <= 1.35 ||
            Math.abs(pt.y - (H - dzDepth)) <= 1.35
          ) {
            continue;
          }
          if (!allowDzTerrain && (pt.y < dzDepth + 0.4 || pt.y > H - dzDepth - 0.4)) {
            continue;
          }
          if (Math.abs(pt.x - colX) > halfSpan - 0.08) continue;
          const closesAt1In =
            Math.abs(colX - W * 0.5) <= 0.5 ||
            (pt.y >= dzDepth + 8.0 && pt.y <= H - dzDepth - 8.0) ||
            Math.abs(pt.y - ySouthProbe) <= 1.15 ||
            Math.abs(pt.y - yNorthProbe) <= 1.15;
          if (!closesAt1In) continue;

          const savedLen = ctx.terrain.length;
          const savedEnv = ctx.envelopes.length;
          const savedSeq = ctx.seq;
          const yaw = halfSpan <= 0.7 ? 0 : [-8, 0, 8][Math.floor(rng() * 3)];
          const pieces = makeCompactSandbagParapetPair(
            pt,
            halfSpan,
            yaw,
            include180
          );
          if (isPieceListCleanNonOverlapping(pieces, 0.03)) {
            for (const p of pieces) registerPlacedGroup(ctx, [p]);
            if (verifyPlacementPreservesLanesAndCloses(targetCols, false)) {
              closed = true;
              break;
            }
            ctx.terrain.length = savedLen;
            ctx.envelopes.length = savedEnv;
          }
          ctx.seq = savedSeq;
        }
      }
    }

    // 2.1B: Try tall >= 1.5" solid monuments / walls (blocks LoS at ANY NML Y!), strictly verifying >= 2 60mm BFS lanes!
    if (!closed) {
      const solidPrefabs = [
        "desecrated_shrine",
        "cover_supply_strongpoint",
        "ruined_stone_wall",
      ] as const;
      const nmlCenters = candidateCenters
        .filter((pt) => pt.y >= dzDepth + 0.6 && pt.y <= H - dzDepth - 0.6)
        .slice(0, 5);
      for (const mode of symModesToTry) {
        if (closed) break;
        for (const pid of solidPrefabs) {
          if (closed) break;
          for (const pt of nmlCenters) {
            const savedLen = ctx.terrain.length;
            const savedEnv = ctx.envelopes.length;
            const savedSeq = ctx.seq;
            if (
              tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
                southPrefabId: pid,
                center: pt,
                rotDeg: [-12, 0, 12][Math.floor(rng() * 3)],
                buildingBufferInches: 0.05,
                scatterBufferInches: 0.05,
                allowDeploymentZoneTerrain: allowDzTerrain,
              })
            ) {
              if (verifyPlacementPreservesLanesAndCloses(targetCols, true)) {
                closed = true;
                break;
              }
              ctx.terrain.length = savedLen;
              ctx.envelopes.length = savedEnv;
              ctx.seq = savedSeq;
            }
          }
        }
      }
    }

    // 2.2: Non-overlapping `thick_smoke_bank` (100% 60mm passable + infinite-Z 0" LoS blocker),
    //      relocating a redundant Objective-shadowed smoke cloud/pair if the board smoke cap is full!
    if (!closed) {
      const include180 = symmetry === "rotational_180";
      const smokeAddCount = include180 ? 2 : 1;
      const smokeCenters = densePocketCenters.filter(
        (pt) => pt.y >= dzDepth + 3.15 && pt.y <= H - dzDepth - 3.15
      );

      const tryInsertSmokeAtOpenPocket = (): boolean => {
        // First try standard prefab, then compact organic multi-lobe smoke plumes for tight trench-to-ruin gaps
        const smokeSizes: ReadonlyArray<readonly [number, number, number]> = [
          [2.15, 1.15, 90],
          [1.85, 1.05, 90],
          [1.55, 0.95, 90],
          [1.65, 0.95, 0],
          [1.25, 0.78, 90],
          [1.05, 0.68, 90],
        ];
        for (const [rx, ry, baseRot] of smokeSizes) {
          for (const pt of smokeCenters) {
            if (Math.abs(pt.x - colX) > (baseRot === 90 ? ry + 0.35 : rx + 0.35)) {
              continue;
            }
            const savedLen = ctx.terrain.length;
            const savedEnv = ctx.envelopes.length;
            const savedSeq = ctx.seq;
            const rot = baseRot + [-12, 0, 12][Math.floor(rng() * 3)];
            const pieces = makeCompactOrganicSmokePair(
              pt,
              rx,
              ry,
              rot,
              include180
            );
            if (isPieceListCleanNonOverlapping(pieces, 0.04)) {
              for (const p of pieces) registerPlacedGroup(ctx, [p]);
              if (verifyPlacementPreservesLanesAndCloses(targetCols, false)) {
                return true;
              }
              ctx.terrain.length = savedLen;
              ctx.envelopes.length = savedEnv;
            }
            ctx.seq = savedSeq;
          }
        }
        return false;
      };

      const curSmokePieces = ctx.terrain.filter((p) => p.tags.includes("smoke"));
      if (curSmokePieces.length + smokeAddCount <= maxSmokeCap) {
        closed = tryInsertSmokeAtOpenPocket();
      } else {
        // Relocate an existing redundant smoke cloud (or 180°-mirrored pair) whose X column is already blocked!
        const beforeOpenCount = listOpenColumns().length;
        const candidateRemovals: TerrainPiece[][] = [];
        if (include180) {
          const usedIds = new Set<string>();
          for (const sm of curSmokePieces) {
            if (usedIds.has(sm.id)) continue;
            const cA = polygonCentroid(sm.points);
            const partner = curSmokePieces.find((o) => {
              if (o.id === sm.id || usedIds.has(o.id)) return false;
              const cB = polygonCentroid(o.points);
              return Math.hypot(cB.x - (W - cA.x), cB.y - (H - cA.y)) < 0.25;
            });
            if (partner) {
              usedIds.add(sm.id);
              usedIds.add(partner.id);
              candidateRemovals.push([sm, partner]);
            }
          }
        } else {
          for (const sm of curSmokePieces) {
            candidateRemovals.push([sm]);
          }
        }

        for (const remGroup of candidateRemovals) {
          const remIds = new Set(remGroup.map((p) => p.id));
          const withoutTerrain = ctx.terrain.filter((p) => !remIds.has(p.id));
          const newlyOpenedCols = listOpenColumns(withoutTerrain).filter(
            (oc) => !targetCols.includes(oc)
          );
          const snapTerrain = [...ctx.terrain];
          const snapEnvs = [...ctx.envelopes];
          const snapSeq = ctx.seq;

          ctx.terrain = withoutTerrain;
          ctx.envelopes = ctx.envelopes.filter(
            (env) => !env.parts.some((p) => remIds.has(p.id))
          );

          // If removing an outer-flank smoke cloud/pair opened its column, cover that outer flank with a 1.0" sandbag barricade first!
          let outerReplacementOk = true;
          if (newlyOpenedCols.length > 0) {
            const remCenter = polygonCentroid(remGroup[0].points);
            const repMode: MatchSymmetryMode = include180
              ? "rotational_180"
              : "asymmetric";
            let replaced = false;
            for (const repY of [
              roundCoord(H * 0.5 - 1.1),
              roundCoord(remCenter.y),
            ]) {
              if (Math.abs(repY - H * 0.5) < 0.75) continue;
              if (
                Math.abs(repY - dzDepth) <= 1.35 ||
                Math.abs(repY - (H - dzDepth)) <= 1.35
              ) {
                continue;
              }
              const repX = roundCoord(
                Math.max(4.05, Math.min(W - 4.05, remCenter.x))
              );
              if (
                tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, repMode, rng, {
                  southPrefabId: "cover_supply_strongpoint",
                  center: { x: repX, y: repY },
                  rotDeg: 0,
                  buildingBufferInches: 0.04,
                  scatterBufferInches: 0.04,
                  allowDeploymentZoneTerrain: allowDzTerrain,
                })
              ) {
                if (newlyOpenedCols.every((oc) => isAuditColumnProtected(oc))) {
                  replaced = true;
                  break;
                }
              }
            }
            if (!replaced) {
              outerReplacementOk = false;
            }
          }

          if (
            outerReplacementOk &&
            tryInsertSmokeAtOpenPocket() &&
            listOpenColumns().length < beforeOpenCount
          ) {
            closed = true;
            break;
          }

          ctx.terrain = snapTerrain;
          ctx.envelopes = snapEnvs;
          ctx.seq = snapSeq;
        }
      }
    }
  }

  // Compact NML smoke quota top-up safety net if standard 5.0"x2.8" smoke was too wide for crowded 36x36 trench pockets
  if (minSmokeNeeded > 0) {
    let curSmokes = ctx.terrain.filter((p) => p.tags.includes("smoke")).length;
    if (curSmokes < minSmokeNeeded && curSmokes < maxSmokeCap) {
      const include180 = symmetry === "rotational_180";
      const addStep = include180 ? 2 : 1;
      const pocketProbes: Point2D[] = [];
      for (const px of [3.2, 4.1, 8.2, 12.0, 15.5, W * 0.5, W - 15.5, W - 12.0, W - 8.2, W - 4.1, W - 3.2]) {
        for (const pk of findOpenYPocketsAtX(roundCoord(px))) {
          if (pk.yMid >= dzDepth + 3.2 && pk.yMid <= H - dzDepth - 3.2) {
            pocketProbes.push({ x: roundCoord(px), y: pk.yMid });
          }
        }
      }
      shuffleInPlace(pocketProbes, rng);
      for (const [rx, ry, baseRot] of [
        [1.85, 1.05, 90],
        [1.55, 0.95, 90],
        [1.55, 0.92, 0],
        [1.35, 0.86, 90],
      ] as const) {
        if (curSmokes >= minSmokeNeeded || curSmokes + addStep > maxSmokeCap) {
          break;
        }
        for (const pt of pocketProbes) {
          if (curSmokes >= minSmokeNeeded || curSmokes + addStep > maxSmokeCap) {
            break;
          }
          const savedSeq = ctx.seq;
          const pieces = makeCompactOrganicSmokePair(
            pt,
            rx,
            ry,
            baseRot + [-10, 0, 10][Math.floor(rng() * 3)],
            include180
          );
          if (isPieceListCleanNonOverlapping(pieces, 0.05)) {
            for (const p of pieces) registerPlacedGroup(ctx, [p]);
            curSmokes += pieces.length;
          } else {
            ctx.seq = savedSeq;
          }
        }
      }
    }
  }

  // Compact Difficult Shellscrape Crater safety net if 4.0"-6.0" difficult prefabs couldn't squeeze into crowded 36x36 pockets
  let postDiffEquiv = computeArchetypeQuotaSummary(ctx.terrain).difficultEquiv;
  if (postDiffEquiv < minDifficultNeeded) {
    const include180 = symmetry === "rotational_180";
    const diffProbes: Point2D[] = [];
    for (const px of [3.3, 4.4, 8.0, 12.2, 15.5, W * 0.5, W - 15.5, W - 12.2, W - 8.0, W - 4.4]) {
      for (const pk of findOpenYPocketsAtX(roundCoord(px))) {
        if (pk.yMid >= dzDepth + 1.2 && pk.yMid <= H - dzDepth - 1.2) {
          diffProbes.push({ x: roundCoord(px), y: pk.yMid });
        }
      }
    }
    shuffleInPlace(diffProbes, rng);
    for (const rad of [1.35, 1.12] as const) {
      if (postDiffEquiv >= minDifficultNeeded) break;
      for (const pt of diffProbes) {
        if (postDiffEquiv >= minDifficultNeeded) break;
        if (include180 && Math.hypot(pt.x - W * 0.5, pt.y - H * 0.5) < rad + 0.4) {
          continue;
        }
        const savedSeq = ctx.seq;
        const verts = 10;
        const ptsA: Point2D[] = [];
        for (let k = 0; k < verts; k++) {
          const th = (k / verts) * Math.PI * 2;
          const r = rad * (0.92 + (k % 2 === 0 ? 0.12 : 0.02));
          ptsA.push({
            x: roundCoord(pt.x + r * Math.cos(th)),
            y: roundCoord(pt.y + r * Math.sin(th)),
          });
        }
        const idxA = ++ctx.seq;
        const craterA: TerrainPiece = {
          id: `ter_gen_${idxA}_1`,
          label: include180 ? `Shell Crater ${idxA} A` : `Shell Crater ${idxA}`,
          presetId: "difficult",
          partRole: "difficult",
          floorZ: 0,
          blockingZ: 0.5,
          tags: ["difficult", "cover", "prefab_shell_crater"],
          locked: false,
          points: ptsA,
        };
        const pieces: TerrainPiece[] = [craterA];
        if (include180) {
          const idxB = ++ctx.seq;
          pieces.push({
            ...craterA,
            id: `ter_gen_${idxB}_1`,
            label: `Shell Crater ${idxA} B`,
            points: ptsA.map((p) => ({
              x: roundCoord(W - p.x),
              y: roundCoord(H - p.y),
            })),
          });
        }
        if (isPieceListCleanNonOverlapping(pieces, 0.05)) {
          for (const p of pieces) registerPlacedGroup(ctx, [p]);
          postDiffEquiv += pieces.length;
        } else {
          ctx.seq = savedSeq;
        }
      }
    }
  }

  // Compact Burning Hellfire Crater safety net if 4.5"-6.0" dangerous hazards couldn't fit into crowded 36x36 NML pockets
  let postDangEquiv = computeArchetypeQuotaSummary(ctx.terrain).dangerousEquiv;
  if (minDangerousNeeded > 0 && postDangEquiv < minDangerousNeeded) {
    const include180 = symmetry === "rotational_180";
    const objEntrances = ctx.terrain.filter(
      (p) =>
        Boolean(p.objectiveId) &&
        (p.partRole === "breach" ||
          p.partRole === "doorway" ||
          p.tags.includes("aperture_breach_both") ||
          p.tags.includes("aperture_door_ground") ||
          ((p.partRole === "ladder" || p.tags.includes("ladder")) &&
            p.floorZ <= 0.55))
    );
    const hazProbes: Point2D[] = [];
    for (const px of [3.3, 4.3, 8.2, 12.2, 15.6, W * 0.5, W - 15.6, W - 12.2, W - 8.2, W - 4.3]) {
      for (const pk of findOpenYPocketsAtX(roundCoord(px))) {
        if (pk.yMid >= dzDepth + 2.6 && pk.yMid <= H - dzDepth - 2.6) {
          hazProbes.push({ x: roundCoord(px), y: pk.yMid });
        }
      }
    }
    shuffleInPlace(hazProbes, rng);
    for (const rad of [1.35, 1.1] as const) {
      if (postDangEquiv >= minDangerousNeeded) break;
      for (const pt of hazProbes) {
        if (postDangEquiv >= minDangerousNeeded) break;
        if (include180 && Math.hypot(pt.x - W * 0.5, pt.y - H * 0.5) < rad + 0.4) {
          continue;
        }
        const savedSeq = ctx.seq;
        const verts = 10;
        const ptsA: Point2D[] = [];
        for (let k = 0; k < verts; k++) {
          const th = (k / verts) * Math.PI * 2;
          const r = rad * (0.92 + (k % 2 === 0 ? 0.12 : 0.02));
          ptsA.push({
            x: roundCoord(pt.x + r * Math.cos(th)),
            y: roundCoord(pt.y + r * Math.sin(th)),
          });
        }
        if (
          ptsA.some(
            (p) => p.y < dzDepth + 1.05 || p.y > H - dzDepth - 1.05
          )
        ) {
          continue;
        }
        const idxA = ++ctx.seq;
        const hazA: TerrainPiece = {
          id: `ter_gen_${idxA}_1`,
          label: include180
            ? `Burning Hellfire Crater ${idxA} A`
            : `Burning Hellfire Crater ${idxA}`,
          presetId: "dangerous",
          partRole: "hazard",
          floorZ: 0,
          blockingZ: 0.5,
          tags: [
            "dangerous",
            "dangerous_fire",
            "fire",
            "cover",
            "prefab_burning_hellfire_crater",
          ],
          locked: false,
          points: ptsA,
        };
        const pieces: TerrainPiece[] = [hazA];
        if (include180) {
          const idxB = ++ctx.seq;
          pieces.push({
            ...hazA,
            id: `ter_gen_${idxB}_1`,
            label: `Burning Hellfire Crater ${idxA} B`,
            points: ptsA.map((p) => ({
              x: roundCoord(W - p.x),
              y: roundCoord(H - p.y),
            })),
          });
        }
        const clearsEntrances = pieces.every((cand) => {
          const cBB = computePointsBBox(cand.points);
          return objEntrances.every((ent) => {
            const eBB = computePointsBBox(ent.points);
            return !isPolygonGapBelow(cand.points, ent.points, 1.86, cBB, eBB);
          });
        });
        if (clearsEntrances && isPieceListCleanNonOverlapping(pieces, 0.05)) {
          for (const p of pieces) registerPlacedGroup(ctx, [p]);
          postDangEquiv += pieces.length;
        } else {
          ctx.seq = savedSeq;
        }
      }
    }
  }

  // Layer-Cake Dangerous Crater fallback atop broad +2.0" carved earthwork sectors if 36x36 ground NML is full
  if (minDangerousNeeded > 0 && postDangEquiv < minDangerousNeeded) {
    const include180 = symmetry === "rotational_180";
    const objEntrances = ctx.terrain.filter(
      (p) =>
        Boolean(p.objectiveId) &&
        (p.partRole === "breach" ||
          p.partRole === "doorway" ||
          p.tags.includes("aperture_breach_both") ||
          p.tags.includes("aperture_door_ground") ||
          ((p.partRole === "ladder" || p.tags.includes("ladder")) &&
            p.floorZ <= 0.55))
    );
    const plateaus = ctx.terrain.filter(
      (p) =>
        p.tags.includes("earthwork_sector") &&
        p.partRole === "bank" &&
        p.floorZ >= 1.5
    );
    const existingChildren = ctx.terrain.filter(
      (p) => p.tags.includes("layer_cake_child") || p.tags.includes("hilltop_child")
    );
    for (const pl of plateaus) {
      if (postDangEquiv >= minDangerousNeeded) break;
      const pCenter = polygonCentroid(pl.points);
      if (
        include180 &&
        (pCenter.y > H * 0.5 + 0.5 ||
          (Math.abs(pCenter.y - H * 0.5) <= 0.5 && pCenter.x > W * 0.5))
      ) {
        continue;
      }
      const bb = computePointsBBox(pl.points);
      const pw = bb.maxX - bb.minX;
      const ph = bb.maxY - bb.minY;
      const offsets: Point2D[] = [
        { x: 0, y: ph * 0.34 },
        { x: 0, y: -ph * 0.34 },
        { x: 0, y: ph * 0.26 },
        { x: 0, y: -ph * 0.26 },
        { x: -pw * 0.22, y: -ph * 0.22 },
        { x: pw * 0.22, y: ph * 0.22 },
        { x: -pw * 0.22, y: ph * 0.22 },
        { x: pw * 0.22, y: -ph * 0.22 },
        { x: pw * 0.18, y: 0 },
        { x: -pw * 0.18, y: 0 },
        { x: 0, y: ph * 0.22 },
        { x: 0, y: -ph * 0.22 },
        { x: 0, y: 0 },
      ];
      for (const off of offsets) {
        if (postDangEquiv >= minDangerousNeeded) break;
        const cx = roundCoord(pCenter.x + off.x);
        const cy = roundCoord(pCenter.y + off.y);
        if (cy < dzDepth + 1.35 || cy > H - dzDepth - 1.35) continue;
        const rad = 0.6;
        const verts = 10;
        const ptsA: Point2D[] = [];
        for (let k = 0; k < verts; k++) {
          const th = (k / verts) * Math.PI * 2;
          const r = rad * (0.94 + (k % 2 === 0 ? 0.08 : 0.0));
          ptsA.push({
            x: roundCoord(cx + r * Math.cos(th)),
            y: roundCoord(cy + r * Math.sin(th)),
          });
        }
        const isEdge = pl.tags.includes("edge_buttressed_sector");
        if (
          ptsA.some(
            (p) =>
              p.y < dzDepth + 0.65 ||
              p.y > H - dzDepth - 0.65 ||
              (!isEdge && (p.x < 1.56 || p.x > W - 1.56))
          )
        ) {
          continue;
        }
        const insidePl = ptsA.every(
          (p) =>
            pointInPolygon(p, pl.points) &&
            distanceToPolygonEdges(p, pl.points) >= 0.12
        );
        if (!insidePl) continue;
        const hitsChild = existingChildren.some((ch) =>
          isPolygonGapBelow(
            ptsA,
            ch.points,
            ch.tags.includes("earthwork_rim_parapet") ? 0.08 : 0.22
          )
        );
        if (hitsChild) continue;
        const hitsEnt = objEntrances.some((ent) =>
          isPolygonGapBelow(ptsA, ent.points, 1.86)
        );
        if (hitsEnt) continue;

        const savedSeq = ctx.seq;
        const idxA = ++ctx.seq;
        const hazA: TerrainPiece = {
          id: `ter_gen_${idxA}_layercake_fire`,
          label: include180
            ? `Earthwork Hellfire Crater ${idxA} A`
            : `Earthwork Hellfire Crater ${idxA}`,
          presetId: "dangerous",
          partRole: "hazard",
          floorZ: roundCoord(pl.floorZ),
          blockingZ: roundCoord(pl.floorZ + 0.5),
          undersideZ: roundCoord(pl.floorZ),
          tags: [
            "elevated",
            "dangerous",
            "dangerous_fire",
            "fire",
            "cover",
            "layer_cake_child",
            ...(isEdge ? ["edge_buttressed_sector"] : ["carved_earthwork_sector"]),
          ],
          locked: false,
          points: ptsA,
        };
        if (include180) {
          const mPl = plateaus.find((other) => {
            if (other.id === pl.id) return false;
            const oc = polygonCentroid(other.points);
            return Math.hypot(oc.x - (W - pCenter.x), oc.y - (H - pCenter.y)) < 0.35;
          });
          if (!mPl) {
            ctx.seq = savedSeq;
            continue;
          }
          const idxB = ++ctx.seq;
          const ptsB = ptsA.map((p) => ({
            x: roundCoord(W - p.x),
            y: roundCoord(H - p.y),
          }));
          if (
            existingChildren.some((ch) => isPolygonGapBelow(ptsB, ch.points, 0.35)) ||
            objEntrances.some((ent) => isPolygonGapBelow(ptsB, ent.points, 1.86))
          ) {
            ctx.seq = savedSeq;
            continue;
          }
          const hazB: TerrainPiece = {
            ...hazA,
            id: `ter_gen_${idxB}_layercake_fire`,
            label: `Earthwork Hellfire Crater ${idxA} B`,
            points: ptsB,
          };
          ctx.terrain.push(hazA, hazB);
          existingChildren.push(hazA, hazB);
          postDangEquiv += 2;
        } else {
          ctx.terrain.push(hazA);
          existingChildren.push(hazA);
          postDangEquiv += 1;
        }
        break;
      }
    }
  }

  // Layer-Cake Landmark Plinth fallback atop broad +2.0" carved earthwork sectors if ground NML is packed
  let postLandmarksEquiv = computeArchetypeQuotaSummary(ctx.terrain).landmarksEquiv;
  if (minLandmarksNeeded > 0 && postLandmarksEquiv < minLandmarksNeeded) {
    const include180 = symmetry === "rotational_180";
    const plateaus = ctx.terrain.filter(
      (p) =>
        p.tags.includes("earthwork_sector") &&
        p.partRole === "bank" &&
        p.floorZ >= 1.5
    );
    const existingChildren = ctx.terrain.filter(
      (p) => p.tags.includes("layer_cake_child") || p.tags.includes("hilltop_child")
    );
    for (const pl of plateaus) {
      if (postLandmarksEquiv >= minLandmarksNeeded) break;
      const pCenter = polygonCentroid(pl.points);
      if (
        include180 &&
        (pCenter.y > H * 0.5 + 0.5 ||
          (Math.abs(pCenter.y - H * 0.5) <= 0.5 && pCenter.x > W * 0.5))
      ) {
        continue;
      }
      const bb = computePointsBBox(pl.points);
      const pw = bb.maxX - bb.minX;
      const ph = bb.maxY - bb.minY;
      const offsets: Point2D[] = [
        { x: 0, y: ph * 0.34 },
        { x: 0, y: -ph * 0.34 },
        { x: 0, y: ph * 0.26 },
        { x: 0, y: -ph * 0.26 },
        { x: -pw * 0.22, y: ph * 0.22 },
        { x: pw * 0.22, y: -ph * 0.22 },
        { x: -pw * 0.22, y: -ph * 0.22 },
        { x: pw * 0.22, y: ph * 0.22 },
        { x: pw * 0.18, y: 0 },
        { x: -pw * 0.18, y: 0 },
        { x: 0, y: ph * 0.22 },
        { x: 0, y: -ph * 0.22 },
        { x: 0, y: 0 },
      ];
      for (const off of offsets) {
        if (postLandmarksEquiv >= minLandmarksNeeded) break;
        const cx = roundCoord(pCenter.x + off.x);
        const cy = roundCoord(pCenter.y + off.y);
        const rad = 0.56;
        const ptsA: Point2D[] = [];
        for (let k = 0; k < 8; k++) {
          const th = (k / 8) * Math.PI * 2;
          ptsA.push({
            x: roundCoord(cx + rad * Math.cos(th)),
            y: roundCoord(cy + rad * Math.sin(th)),
          });
        }
        const isEdge = pl.tags.includes("edge_buttressed_sector");
        if (
          ptsA.some(
            (p) =>
              p.y < dzDepth + 0.65 ||
              p.y > H - dzDepth - 0.65 ||
              (!isEdge && (p.x < 1.56 || p.x > W - 1.56))
          )
        ) {
          continue;
        }
        const insidePl = ptsA.every(
          (p) =>
            pointInPolygon(p, pl.points) &&
            distanceToPolygonEdges(p, pl.points) >= 0.12
        );
        if (!insidePl) continue;
        if (
          existingChildren.some((ch) =>
            isPolygonGapBelow(
              ptsA,
              ch.points,
              ch.tags.includes("earthwork_rim_parapet") ? 0.08 : 0.22
            )
          )
        ) {
          continue;
        }
        const savedSeq = ctx.seq;
        const idxA = ++ctx.seq;
        const lmA: TerrainPiece = {
          id: `ter_gen_${idxA}_layercake_shrine`,
          label: include180
            ? `Earthwork Desecrated Shrine ${idxA} A`
            : `Earthwork Desecrated Shrine ${idxA}`,
          presetId: "landmark",
          partRole: "landmark",
          floorZ: roundCoord(pl.floorZ + 2.2),
          blockingZ: roundCoord(pl.floorZ + 2.2),
          undersideZ: roundCoord(pl.floorZ),
          tags: [
            "elevated",
            "impassable",
            "blocking",
            "cover",
            "landmark",
            "layer_cake_child",
            ...(isEdge ? ["edge_buttressed_sector"] : ["carved_earthwork_sector"]),
          ],
          locked: false,
          points: ptsA,
        };
        if (include180) {
          const mPl = plateaus.find((other) => {
            if (other.id === pl.id) return false;
            const oc = polygonCentroid(other.points);
            return Math.hypot(oc.x - (W - pCenter.x), oc.y - (H - pCenter.y)) < 0.35;
          });
          if (!mPl) {
            ctx.seq = savedSeq;
            continue;
          }
          const idxB = ++ctx.seq;
          const ptsB = ptsA.map((p) => ({
            x: roundCoord(W - p.x),
            y: roundCoord(H - p.y),
          }));
          if (existingChildren.some((ch) => isPolygonGapBelow(ptsB, ch.points, 0.35))) {
            ctx.seq = savedSeq;
            continue;
          }
          const lmB: TerrainPiece = {
            ...lmA,
            id: `ter_gen_${idxB}_layercake_shrine`,
            label: `Earthwork Desecrated Shrine ${idxA} B`,
            points: ptsB,
          };
          ctx.terrain.push(lmA, lmB);
          existingChildren.push(lmA, lmB);
          postLandmarksEquiv += 2;
        } else {
          ctx.terrain.push(lmA);
          existingChildren.push(lmA);
          postLandmarksEquiv += 1;
        }
        break;
      }
    }
  }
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
  const scenarioLayout: ScenarioMapLayout =
    opts.scenarioLayout ?? "claim_no_mans_land";
  const archetype: BattlefieldArchetypeId =
    opts.archetype ??
    (scenarioLayout === "fields_of_glory" ? "trench_lines" : "no_mans_land");
  const symmetry = normalizeSymmetryMode(opts.symmetry);
  const baseSeed = hashSeedInput(opts.seed ?? 101);
  const anchorObjectives =
    scenarioLayout === "claim_no_mans_land"
      ? opts.anchorClaimNoMansLandObjectives ?? true
      : scenarioLayout === "hunt_for_heroes" ||
        scenarioLayout === "the_high_ground";
  const expectedObjectives =
    scenarioLayout === "hunt_for_heroes"
      ? 3
      : scenarioLayout === "the_high_ground"
      ? 5
      : scenarioLayout === "from_below" || scenarioLayout === "fields_of_glory"
      ? 0
      : anchorObjectives
      ? 5
      : 0;
  const dzDepthOverride =
    scenarioLayout === "from_below" ? (board.height - 28) / 2 : undefined;
  const allowDzTerrain = opts.allowDeploymentZoneTerrain ?? true;

  const maxAttempts =
    opts.maxAttempts ??
    (archetype === "decimated_ruins" ? 16 : archetype === "no_mans_land" ? 12 : 10);
  let bestResult: {
    subSeed: number;
    deploymentZones: DeploymentZone[];
    terrain: TerrainPiece[];
    scenarioMarkers: ScenarioMarker[];
    audit: BattlefieldAuditReport;
  } | null = null;
  let bestPassedFallback: {
    subSeed: number;
    deploymentZones: DeploymentZone[];
    terrain: TerrainPiece[];
    scenarioMarkers: ScenarioMarker[];
    audit: BattlefieldAuditReport;
    sectorCount: number;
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
      seedParityBase % 5,
      attempt < maxAttempts && scenarioLayout === "claim_no_mans_land",
      attempt,
      scenarioLayout,
      allowDzTerrain,
      seedParityBase % 2 === 1
    );
    if (attempt < maxAttempts) {
      const quickQ = computeArchetypeQuotaSummary(built.terrain);
      let standaloneNmlTrenches = 0;
      if (archetype === "no_mans_land" || archetype === "decimated_ruins") {
        const nets = new Set<string>();
        for (const p of built.terrain) {
          if (p.tags.includes("trench")) {
            nets.add(p.tags.find((t) => t.startsWith("trench_net_")) ?? p.id);
          }
        }
        standaloneNmlTrenches = nets.size;
      }
      const reqNmlTrenches =
        scenarioLayout !== "claim_no_mans_land" || !anchorObjectives
          ? 0
          : archetype === "no_mans_land"
          ? board.width >= 44
            ? 3
            : 2
          : archetype === "decimated_ruins"
          ? board.width >= 44
            ? 2
            : 1
          : 0;
      const dzDepth = dzDepthOverride ?? (board.height - 24) / 2;
      const dzStagingFail =
        allowDzTerrain &&
        dzDepth >= 10 &&
        (() => {
          const s = evaluatePerDzStagingAndDeployability(
            built.terrain,
            board,
            dzDepth
          );
          return (
            s.southStagingCount < 2 ||
            s.northStagingCount < 2 ||
            s.southDeployableRatio < 0.75 ||
            s.northDeployableRatio < 0.75
          );
        })();
      const dzPlayabilityFail =
        allowDzTerrain &&
        (() => {
          const dp = auditDeploymentZonePlayability(
            built.terrain,
            board,
            dzDepth
          );
          return (
            dp.south.walkableRatio < 0.6 ||
            dp.north.walkableRatio < 0.6 ||
            dp.south.rearEdgeClearRatio < 0.5 ||
            dp.north.rearEdgeClearRatio < 0.5 ||
            dp.south.independentExitLanes < 2 ||
            dp.north.independentExitLanes < 2
          );
        })();
      const fieldsOfGloryFail =
        scenarioLayout === "fields_of_glory" &&
        (() => {
          const secs = listTrenchRaiderEligibleSections(
            built.terrain,
            dzDepth,
            board.height
          );
          return (
            !secs.some((s) => s.band === "south_band") ||
            !secs.some((s) => s.band === "north_band")
          );
        })();
      const quickQuotaFail =
        dzStagingFail ||
        dzPlayabilityFail ||
        fieldsOfGloryFail ||
        (reqNmlTrenches > 0 && standaloneNmlTrenches < reqNmlTrenches) ||
        (archetype === "trench_lines" &&
          (quickQ.trenchesEquiv < (scenarioLayout === "from_below" ? 2 : 4) ||
            quickQ.raisedGroundEquiv < 1 ||
            quickQ.linearCoverEquiv < 2 ||
            quickQ.dangerousEquiv < 2 ||
            quickQ.difficultEquiv < 2 ||
            quickQ.smokeEquiv < 2 ||
            quickQ.landmarksEquiv < 2)) ||
        (archetype === "decimated_ruins" &&
          scenarioLayout === "claim_no_mans_land" &&
          (quickQ.ruinedBuildingsCount < 8 ||
            quickQ.bridgesCount < 2 ||
            quickQ.difficultEquiv < 2 ||
            quickQ.linearCoverEquiv < 2 ||
            quickQ.smokeEquiv < 1 ||
            quickQ.trenchesEquiv < (board.width >= 44 ? 2 : 1) ||
            !built.terrain.some((p) => p.tags.includes("courtyard_plaza")))) ||
        (archetype === "no_mans_land" &&
          (quickQ.trenchesEquiv < (scenarioLayout === "from_below" ? 1 : 2) ||
            quickQ.dangerousEquiv < 2 ||
            quickQ.difficultEquiv < 2 ||
            quickQ.landmarksEquiv < 2 ||
            quickQ.raisedGroundEquiv < 2 ||
            quickQ.smokeEquiv < 2));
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
      scenarioLayout,
      allowDeploymentZoneTerrain: allowDzTerrain,
      dzDepthOverride,
      attemptsUsed: attempt,
    });
    audit.elapsedMs = Number((performance.now() - startPerf).toFixed(2));

    if (audit.passed) {
      const trenchSectorCount =
        archetype === "trench_lines" && scenarioLayout !== "from_below"
          ? built.terrain.filter(
              (p) =>
                p.tags.includes("earthwork_sector") &&
                p.partRole === "bank" &&
                p.floorZ >= 2.0 - 1e-3
            ).length
          : 3;
      if (
        archetype === "trench_lines" &&
        scenarioLayout !== "from_below" &&
        trenchSectorCount < 3 &&
        attempt < maxAttempts
      ) {
        if (
          !bestPassedFallback ||
          trenchSectorCount > bestPassedFallback.sectorCount
        ) {
          bestPassedFallback = {
            subSeed,
            ...built,
            audit,
            sectorCount: trenchSectorCount,
          };
        }
        continue;
      }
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

  const fallback = bestPassedFallback ?? bestResult!;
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

/** Backward-compatible alias for `generateVerifiedBattlefield` supporting `scenarioLayout`. */
export const generateMap = generateVerifiedBattlefield;
