import {
  distance2D,
  distanceToPolygonEdges,
  isNonStandableBarrierPiece,
  localToWorld,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../../../engine/geometry";
import type {
  BattlefieldArchetypeId,
  BoardConfig,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
} from "../../../engine/types";
import { ringPts } from "../terrainPrefabs";
import {
  areCandidatePiecesValidAgainstEnvelopes,
  type BBox2D,
  bboxGap,
  bboxesOverlap,
  buildEnvelopeForGroup,
  buildOrientedQuad,
  buildPrefabPieces,
  clampDirectionalPrefabWorldYaw,
  computePointsBBox,
  findPrefabDef,
  isDirectionalPrefabId,
  isPolygonGapBelow,
  isPolygonWhollyInsidePolygon,
  isSimpleNonSelfIntersectingPolygon,
  minPolygonGap,
  mirror180Pieces,
  type PrefabSpawnContext,
  polygonSignedArea,
  polygonsInteriorOverlap,
  registerPlacedGroup,
  segmentsIntersectInclusive,
  shuffleInPlace,
} from "./organicVariation";
import {
  applyCompoundRuinBattleDamage,
  buildSubtleOffAxisRotationTries,
} from "./kitbashRuins";

/* ============================================================================
 * 1. Strict Inter-Structure Bridge & Narrow Plank Catwalk Snapping
 *    (0 Self-Bridges, floorZ >= 2.5", span 2.0"-6.5", 2.5" & 1.35" widths)
 * ========================================================================== */

export interface ElevatedRimSample {
  structureKey: string;
  compoundId: string | null;
  objectiveId: string | null;
  deckId: string;
  floorZ: number;
  pt: Point2D;
  outNormal: Point2D;
}

export function resolveElevatedStructureKey(piece: TerrainPiece): string {
  return piece.compoundId ?? piece.id;
}

interface StructurePartEntry {
  piece: TerrainPiece;
  bb: BBox2D;
}

function buildStructurePartsIndex(
  terrain: readonly TerrainPiece[]
): Map<string, StructurePartEntry[]> {
  const map = new Map<string, StructurePartEntry[]>();
  for (const piece of terrain) {
    if (
      piece.points.length < 3 ||
      piece.tags.includes("bridge") ||
      piece.tags.includes("smoke")
    ) {
      continue;
    }
    const key = resolveElevatedStructureKey(piece);
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push({ piece, bb: computePointsBBox(piece.points) });
  }
  return map;
}

function isPointInsideStructureFootprint(
  pt: Point2D,
  parts: readonly StructurePartEntry[] | undefined
): boolean {
  if (!parts) return false;
  for (let i = 0; i < parts.length; i++) {
    const { piece, bb } = parts[i];
    if (
      pt.x >= bb.minX &&
      pt.x <= bb.maxX &&
      pt.y >= bb.minY &&
      pt.y <= bb.maxY &&
      pointInPolygon(pt, piece.points)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies that stepping outward `P + d * u` (`d in [0.15", span - 0.15"]`) along unit vector `u`
 * toward `Q` immediately exits `A`'s outer compound footprint and stays strictly outside both
 * `A`'s and `B`'s outer compound footprints (never crossing `A`'s or `B`'s interior courtyard void).
 */
export function isBridgeRayExteriorAndClean(
  pA: Point2D,
  pB: Point2D,
  structKeyA: string,
  structKeyB: string,
  structurePartsMap: ReadonlyMap<string, readonly StructurePartEntry[]>
): boolean {
  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const span = Math.hypot(dx, dy);
  if (span < 0.4) return false;
  const ux = dx / span;
  const uy = dy / span;

  const d0 = 0.06;
  const d1 = span - 0.06;
  if (d1 <= d0) return false;

  const rayStart = { x: pA.x + ux * d0, y: pA.y + uy * d0 };
  const rayEnd = { x: pA.x + ux * d1, y: pA.y + uy * d1 };
  const rayBB = computePointsBBox([rayStart, rayEnd]);

  const endpointGroups = [
    structurePartsMap.get(structKeyA),
    structurePartsMap.get(structKeyB),
  ];
  const steps = Math.max(4, Math.ceil((d1 - d0) / 0.22));

  for (const group of endpointGroups) {
    if (!group) continue;
    for (let g = 0; g < group.length; g++) {
      const { piece, bb } = group[g];
      if (!bboxesOverlap(rayBB, bb, 0.02)) continue;
      for (let s = 0; s <= steps; s++) {
        const d = d0 + ((d1 - d0) * s) / steps;
        const probe = { x: pA.x + ux * d, y: pA.y + uy * d };
        if (
          probe.x >= bb.minX &&
          probe.x <= bb.maxX &&
          probe.y >= bb.minY &&
          probe.y <= bb.maxY &&
          pointInPolygon(probe, piece.points)
        ) {
          return false;
        }
      }
      const pts = piece.points;
      for (let e = 0; e < pts.length; e++) {
        if (
          segmentsIntersectInclusive(
            rayStart,
            rayEnd,
            pts[e],
            pts[(e + 1) % pts.length],
            -1e-5
          )
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

export function collectOpenElevatedStructureRimSamples(
  terrain: readonly TerrainPiece[],
  onlyDeckPieces?: readonly TerrainPiece[]
): ElevatedRimSample[] {
  const sourceList = onlyDeckPieces ?? terrain;
  const decks = sourceList.filter(
    (p) =>
      p.points.length >= 3 &&
      p.floorZ >= 2.5 - 1e-4 &&
      p.floorZ <= 3.6 + 1e-4 &&
      !p.tags.includes("bridge") &&
      !p.tags.includes("impassable") &&
      !p.tags.includes("landmark") &&
      !isNonStandableBarrierPiece(p) &&
      (p.partRole === "floor" ||
        p.partRole === "bank" ||
        p.tags.includes("raised_ground"))
  );
  if (decks.length === 0) return [];

  const structurePartsMap = buildStructurePartsIndex(terrain);
  const blockersAboveDeck = terrain
    .filter(
      (p) =>
        !p.tags.includes("smoke") &&
        !p.tags.includes("bridge") &&
        (p.partRole === "ladder" ||
          p.tags.includes("ladder") ||
          p.tags.includes("hilltop_child") ||
          p.tags.includes("layer_cake_child") ||
          p.tags.includes("earthwork_rim_parapet") ||
          p.blockingZ > 2.55 ||
          p.floorZ > 2.55)
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));

  const samples: ElevatedRimSample[] = [];
  for (const deck of decks) {
    const isCCW = polygonSignedArea(deck.points) >= 0;
    const structureKey = resolveElevatedStructureKey(deck);
    const ownParts = structurePartsMap.get(structureKey);

    for (let i = 0; i < deck.points.length; i++) {
      const a = deck.points[i];
      const b = deck.points[(i + 1) % deck.points.length];
      const edgeLen = distance2D(a, b);
      if (edgeLen < 1.35) continue;

      const ux = (b.x - a.x) / edgeLen;
      const uy = (b.y - a.y) / edgeLen;
      const nx = isCCW ? uy : -uy;
      const ny = isCCW ? -ux : ux;

      const distStations: number[] = [edgeLen * 0.5];
      const usableSpan = edgeLen - 1.48;
      if (usableSpan >= 0.45) {
        const steps = Math.max(2, Math.ceil(usableSpan / 0.65));
        for (let s = 0; s <= steps; s++) {
          const d = 0.74 + (s / steps) * usableSpan;
          if (Math.abs(d - edgeLen * 0.5) >= 0.22) {
            distStations.push(d);
          }
        }
      }
      for (const distAlong of distStations) {
        const t = distAlong / edgeLen;
        const pt = {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
        };
        const probeOut15 = { x: pt.x + nx * 0.15, y: pt.y + ny * 0.15 };
        const probeOut35 = { x: pt.x + nx * 0.35, y: pt.y + ny * 0.35 };
        // HARD EXTERIOR GUARD: Stepping +0.15" outward must immediately exit the compound's outer footprint
        // (eliminating all inner courtyard balcony rims and internal co-elevated slab seams!).
        if (
          isPointInsideStructureFootprint(probeOut15, ownParts) ||
          isPointInsideStructureFootprint(probeOut35, ownParts)
        ) {
          continue;
        }

        const probeIn = { x: pt.x - nx * 0.25, y: pt.y - ny * 0.25 };
        const probeDeep = { x: pt.x - nx * 0.42, y: pt.y - ny * 0.42 };

        const blocked = blockersAboveDeck.some(({ piece: w, bb }) => {
          if (w.id === deck.id) return false;
          if (
            pt.x < bb.minX - 0.5 ||
            pt.x > bb.maxX + 0.5 ||
            pt.y < bb.minY - 0.5 ||
            pt.y > bb.maxY + 0.5
          ) {
            return false;
          }
          const isLadderOrHillChild =
            w.partRole === "ladder" ||
            w.tags.includes("ladder") ||
            w.tags.includes("hilltop_child") ||
            w.tags.includes("layer_cake_child") ||
            w.tags.includes("earthwork_rim_parapet");
          if (!isLadderOrHillChild) {
            // Supporting walls/floors capped at <= deck.floorZ + 0.05" (e.g. 2.95" collapsed upper bay wall) are flush below the +3.0" ledge
            const wTop = Math.max(w.floorZ, w.blockingZ);
            if (wTop <= deck.floorZ + 0.05) {
              return false;
            }
          }
          return (
            pointInPolygon(pt, w.points) ||
            pointInPolygon(probeOut15, w.points) ||
            pointInPolygon(probeIn, w.points) ||
            pointInPolygon(probeDeep, w.points) ||
            distanceToPolygonEdges(pt, w.points) < 0.48
          );
        });
        if (blocked) continue;

        samples.push({
          structureKey,
          compoundId: deck.compoundId ?? null,
          objectiveId: deck.objectiveId ?? null,
          deckId: deck.id,
          floorZ: deck.floorZ,
          pt,
          outNormal: { x: nx, y: ny },
        });
      }
    }
  }

  return samples;
}

export type BridgeVariantKind = "ramshackle_bridge" | "catwalk_plank_narrow";

function buildBridgeSpanPieces(
  ctx: PrefabSpawnContext,
  pStart: Point2D,
  pEnd: Point2D,
  bridgeFloorZ: number,
  variant: BridgeVariantKind,
  baseLabel: string
): TerrainPiece[] | null {
  const fz = roundCoord(bridgeFloorZ);
  if (variant === "ramshackle_bridge") {
    const quad = buildOrientedQuad(pStart, pEnd, 1.25, 0.0);
    if (!quad) return null;
    const idIdx = ++ctx.seq;
    return [
      {
        id: `ter_gen_${idIdx}_bridge`,
        label: baseLabel,
        presetId: "ruin",
        floorZ: fz,
        blockingZ: fz,
        undersideZ: roundCoord(fz - 0.25),
        tags: [
          "elevated",
          "climbable",
          "cover",
          "bridge",
          "plank",
          "bridge_standard",
        ],
        locked: false,
        points: quad,
        partRole: "floor",
      },
    ];
  }

  // `catwalk_plank_narrow`: 1.35"-wide infantry-only elevated shortcut (>50% support for 25-32mm, unstandable for 50-60mm)
  const plankQuad = buildOrientedQuad(pStart, pEnd, 0.675, 0.0);
  if (!plankQuad) return null;

  const dx = pEnd.x - pStart.x;
  const dy = pEnd.y - pStart.y;
  const len = Math.hypot(dx, dy);
  if (len < 1.2) return null;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const trim = 0.18;
  const cA = { x: pStart.x + ux * trim, y: pStart.y + uy * trim };
  const cB = { x: pEnd.x - ux * trim, y: pEnd.y - uy * trim };

  const buildSideRail = (nInner: number, nOuter: number): Point2D[] => [
    { x: roundCoord(cA.x + nx * nInner), y: roundCoord(cA.y + ny * nInner) },
    { x: roundCoord(cB.x + nx * nInner), y: roundCoord(cB.y + ny * nInner) },
    { x: roundCoord(cB.x + nx * nOuter), y: roundCoord(cB.y + ny * nOuter) },
    { x: roundCoord(cA.x + nx * nOuter), y: roundCoord(cA.y + ny * nOuter) },
  ];

  const idIdx = ++ctx.seq;
  const compoundId = `cmp_gen_${idIdx}_catwalk`;
  const underZ = roundCoord(fz - 0.15);
  const railTopZ = roundCoord(fz + 0.25);

  return [
    {
      id: `ter_gen_${idIdx}_1`,
      label: `${baseLabel} • Plank Deck (+${fz.toFixed(1)}")`,
      presetId: "ruin",
      floorZ: fz,
      blockingZ: fz,
      undersideZ: underZ,
      tags: [
        "elevated",
        "climbable",
        "bridge",
        "plank",
        "catwalk_narrow",
      ],
      locked: false,
      points: plankQuad,
      compoundId,
      compoundLabel: baseLabel,
      partRole: "floor",
    },
    {
      id: `ter_gen_${idIdx}_2`,
      label: `${baseLabel} • Left Toe-Rail`,
      presetId: "low_wall",
      floorZ: fz,
      blockingZ: railTopZ,
      undersideZ: underZ,
      tags: ["elevated", "bridge", "catwalk_narrow", "non_standable"],
      locked: false,
      points: buildSideRail(-0.675, -0.64),
      compoundId,
      compoundLabel: baseLabel,
      partRole: "cover",
    },
    {
      id: `ter_gen_${idIdx}_3`,
      label: `${baseLabel} • Right Toe-Rail`,
      presetId: "low_wall",
      floorZ: fz,
      blockingZ: railTopZ,
      undersideZ: underZ,
      tags: ["elevated", "bridge", "catwalk_narrow", "non_standable"],
      locked: false,
      points: buildSideRail(0.64, 0.675),
      compoundId,
      compoundLabel: baseLabel,
      partRole: "cover",
    },
  ];
}

function isBridgeGroupCollisionClean(
  bridgeParts: readonly TerrainPiece[],
  pRimA: Point2D,
  pRimB: Point2D,
  halfWidth: number,
  endpointStructA: string,
  endpointStructB: string,
  structurePartsMap: ReadonlyMap<string, readonly StructurePartEntry[]>,
  terrain: readonly TerrainPiece[],
  board: BoardConfig,
  terrainBBoxes?: readonly BBox2D[]
): boolean {
  const outerHull = bridgeParts[0].points;
  const bridgeBB = computePointsBBox(outerHull);
  if (
    bridgeBB.minX < 1.55 ||
    bridgeBB.maxX > board.width - 1.55 ||
    bridgeBB.minY < 1.55 ||
    bridgeBB.maxY > board.height - 1.55
  ) {
    return false;
  }

  // 1. Exterior Outward-Ray Check (d in [0.15", span - 0.15"] must stay strictly outside both compounds!)
  if (
    !isBridgeRayExteriorAndClean(
      pRimA,
      pRimB,
      endpointStructA,
      endpointStructB,
      structurePartsMap
    )
  ) {
    return false;
  }

  const dx = pRimB.x - pRimA.x;
  const dy = pRimB.y - pRimA.y;
  const span = Math.hypot(dx, dy);
  if (span < 1.2) return false;
  const ux = dx / span;
  const uy = dy / span;
  const nx = -uy;
  const ny = ux;

  // Also check left & right plank edges across [0.22", span - 0.22"] never enter A's or B's compound footprint/courtyard void
  for (const latSign of [-1, 1]) {
    const latOff = halfWidth * 0.92 * latSign;
    const pLatA = { x: pRimA.x + nx * latOff, y: pRimA.y + ny * latOff };
    const pLatB = { x: pRimB.x + nx * latOff, y: pRimB.y + ny * latOff };
    const d0 = 0.24;
    const d1 = span - 0.24;
    if (d1 > d0) {
      const partsA = structurePartsMap.get(endpointStructA);
      const partsB = structurePartsMap.get(endpointStructB);
      for (const frac of [0, 0.33, 0.67, 1]) {
        const d = d0 + (d1 - d0) * frac;
        const pt = { x: pLatA.x + ux * d, y: pLatA.y + uy * d };
        if (
          isPointInsideStructureFootprint(pt, partsA) ||
          isPointInsideStructureFootprint(pt, partsB)
        ) {
          return false;
        }
      }
    }
    void pLatB;
  }

  const bridgeTopFloorZ = bridgeParts[0].floorZ;

  // Verify landing lips (center + lateral shoulders) sit solidly on elevated walkable decks of A & B (never hanging over a 0" courtyard void)
  const hasElevatedDeckSupport = (
    pt: Point2D,
    structKey: string
  ): boolean => {
    const group = structurePartsMap.get(structKey);
    if (!group) return false;
    for (let i = 0; i < group.length; i++) {
      const { piece: p, bb } = group[i];
      if (
        p.floorZ < bridgeTopFloorZ - 0.2 ||
        p.tags.includes("impassable") ||
        isNonStandableBarrierPiece(p)
      ) {
        continue;
      }
      if (
        pt.x >= bb.minX &&
        pt.x <= bb.maxX &&
        pt.y >= bb.minY &&
        pt.y <= bb.maxY &&
        pointInPolygon(pt, p.points)
      ) {
        return true;
      }
    }
    return false;
  };

  for (const latMult of [0, -0.78, 0.78]) {
    const lat = halfWidth * latMult;
    const lipA = {
      x: pRimA.x - ux * 0.16 + nx * lat,
      y: pRimA.y - uy * 0.16 + ny * lat,
    };
    const lipB = {
      x: pRimB.x + ux * 0.16 + nx * lat,
      y: pRimB.y + uy * 0.16 + ny * lat,
    };
    if (
      !hasElevatedDeckSupport(lipA, endpointStructA) ||
      !hasElevatedDeckSupport(lipB, endpointStructB)
    ) {
      return false;
    }
  }

  // 2. Expanded plank + 0.45" landing clearance pads at P and Q
  const padStart = { x: pRimA.x - ux * 0.45, y: pRimA.y - uy * 0.45 };
  const padEnd = { x: pRimB.x + ux * 0.45, y: pRimB.y + uy * 0.45 };
  const clearancePoly = buildOrientedQuad(
    padStart,
    padEnd,
    halfWidth + 0.02,
    0.0
  );
  if (!clearancePoly) return false;
  const clearanceBB = computePointsBBox(clearancePoly);

  for (let i = 0; i < terrain.length; i++) {
    const ex = terrain[i];
    const exBB = terrainBBoxes ? terrainBBoxes[i] : computePointsBBox(ex.points);
    if (!bboxesOverlap(clearanceBB, exBB, 0.04)) continue;

    // Never allow the bridge plank polygon itself to overlap ANY wall, window, doorway, or impassable piece (even 2.95" support walls)
    const isAnyWallOrImpassable =
      ex.tags.includes("impassable") ||
      ex.partRole === "wall" ||
      ex.partRole === "window" ||
      ex.partRole === "doorway";
    if (
      isAnyWallOrImpassable &&
      bboxesOverlap(bridgeBB, exBB, -1e-4) &&
      polygonsInteriorOverlap(outerHull, ex.points, bridgeBB, exBB)
    ) {
      return false;
    }

    // Any wall, window, doorway lintel, parapet, ladder, hilltop child, bridge, smoke, or part with blockingZ > bridgeFloorZ + 0.05"
    // must NEVER intersect the bridge plank or its 0.45" landing clearance pads!
    const isBlockerAboveBridgeZ =
      ex.tags.includes("bridge") ||
      ex.tags.includes("smoke") ||
      ex.tags.includes("hilltop_child") ||
      ex.tags.includes("layer_cake_child") ||
      ex.tags.includes("earthwork_rim_parapet") ||
      ex.partRole === "ladder" ||
      ex.tags.includes("ladder") ||
      ex.blockingZ > bridgeTopFloorZ + 0.05 ||
      ex.floorZ > bridgeTopFloorZ + 0.05;

    if (isBlockerAboveBridgeZ) {
      if (
        polygonsInteriorOverlap(clearancePoly, ex.points, clearanceBB, exBB) ||
        isPolygonGapBelow(outerHull, ex.points, 0.03, bridgeBB, exBB)
      ) {
        return false;
      }
      continue;
    }

    if (!bboxesOverlap(bridgeBB, exBB, -1e-4)) continue;
    if (!polygonsInteriorOverlap(outerHull, ex.points, bridgeBB, exBB)) continue;

    const exStruct = resolveElevatedStructureKey(ex);
    const belongsToEndpoints =
      exStruct === endpointStructA || exStruct === endpointStructB;

    if (!belongsToEndpoints) {
      // Allow spanning high above standalone 0" flat area/trench terrain (mud, stream, crater, sunken trench) as long as blockingZ <= 1.0"
      if (
        ex.floorZ <= 0.5 &&
        ex.blockingZ <= 1.0 &&
        !ex.tags.includes("impassable") &&
        !ex.compoundId &&
        !ex.objectiveId
      ) {
        continue;
      }
      return false;
    }
  }

  return true;
}

export interface TwoAnchorBridgeValidationResult {
  valid: boolean;
  mode: "elevated_catwalk" | "trench_overpass" | "watercourse_footbridge" | "invalid";
  reason?: string;
  anchorA?: string;
  anchorB?: string;
  overlapAInches?: number;
  overlapBInches?: number;
}

function isWalkableElevatedAnchorDeck(p: TerrainPiece): boolean {
  return (
    p.points.length >= 3 &&
    p.floorZ >= 2.0 - 1e-4 &&
    !p.tags.includes("bridge") &&
    !p.tags.includes("smoke") &&
    !p.tags.includes("impassable") &&
    !p.tags.includes("landmark") &&
    !isNonStandableBarrierPiece(p) &&
    (p.partRole === "floor" ||
      p.partRole === "bank" ||
      p.tags.includes("raised_ground") ||
      p.tags.includes("elevated"))
  );
}

function computeBridgePrincipalSpan(pts: readonly Point2D[]): {
  centroid: Point2D;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  endA: Point2D;
  endB: Point2D;
  longSpan: number;
  shortSpan: number;
} | null {
  if (pts.length < 4) return null;
  const centroid = polygonCentroid(pts as Point2D[]);
  let bestLen = 0;
  let ux = 1;
  let uy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const d = distance2D(a, b);
    if (d > bestLen) {
      bestLen = d;
      ux = (b.x - a.x) / d;
      uy = (b.y - a.y) / d;
    }
  }
  if (bestLen < 0.25) return null;
  const nx = -uy;
  const ny = ux;
  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minN = Number.POSITIVE_INFINITY;
  let maxN = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    const dx = p.x - centroid.x;
    const dy = p.y - centroid.y;
    const u = dx * ux + dy * uy;
    const v = dx * nx + dy * ny;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minN) minN = v;
    if (v > maxN) maxN = v;
  }
  const longSpan = maxU - minU;
  const shortSpan = maxN - minN;
  if (longSpan < 0.5 || shortSpan < 0.2) return null;
  return {
    centroid,
    ux,
    uy,
    nx,
    ny,
    endA: { x: centroid.x + ux * minU, y: centroid.y + uy * minU },
    endB: { x: centroid.x + ux * maxU, y: centroid.y + uy * maxU },
    longSpan,
    shortSpan,
  };
}

/**
 * Deterministic Two-Anchor Span Check for all plank bridges, catwalks & footbridges:
 *  - Case A (Elevated Catwalk, `floorZ >= 2.0"`): Both short ends overlap two *distinct*
 *    walkable elevated roofs or `+2.0"` plateaus (`z >= 2.0"`) by `0.15"–0.60"`, bridging an
 *    open alley/chasm between them with `undersideZ >= 2.75"` (or matching lower deck).
 *  - Case B (Sunken Trench Overpass): Placed perpendicular across a `-2.0"` sunken trench
 *    spanning the full trench width with both short ends resting `>= 0.50"` on solid `z >= 0`
 *    ground on opposite banks.
 *  - Watercourse Footbridge (`footbridge` + `watercourse_crossing`): Crosses a watercourse
 *    with both short ends resting `>= 0.50"` onto opposite solid banks.
 */
export function validateTwoAnchorPlankBridge(
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[]
): TwoAnchorBridgeValidationResult {
  const spanInfo = computeBridgePrincipalSpan(piece.points);
  if (!spanInfo) {
    return { valid: false, mode: "invalid", reason: "Degenerate plank geometry." };
  }
  const { centroid, ux, uy, endA, endB, longSpan } = spanInfo;
  const selfGroupKey = resolveElevatedStructureKey(piece);

  // Case A: Elevated Catwalk (`floorZ >= 2.0"`)
  if (piece.floorZ >= 2.0 - 1e-4) {
    const elevatedDecks = allTerrain.filter(
      (p) =>
        p.id !== piece.id &&
        resolveElevatedStructureKey(p) !== selfGroupKey &&
        isWalkableElevatedAnchorDeck(p)
    );

    const findAnchorAndOverlap = (
      endPt: Point2D,
      inwardX: number,
      inwardY: number
    ): { deck: TerrainPiece; overlap: number } | null => {
      const tipProbe = {
        x: endPt.x + inwardX * 0.04,
        y: endPt.y + inwardY * 0.04,
      };
      // Prefer deck whose floorZ matches bridge floorZ most closely
      const matchingDecks = elevatedDecks
        .filter(
          (d) =>
            Math.abs(d.floorZ - piece.floorZ) <= 0.75 &&
            (pointInPolygon(tipProbe, d.points) ||
              distanceToPolygonEdges(tipProbe, d.points) <= 0.04)
        )
        .sort(
          (a, b) =>
            Math.abs(a.floorZ - piece.floorZ) - Math.abs(b.floorZ - piece.floorZ)
        );
      if (matchingDecks.length === 0) return null;
      const deck = matchingDecks[0];
      let maxIn = 0;
      const maxProbe = Math.min(longSpan * 0.45, 0.85);
      for (let d = 0.02; d <= maxProbe + 1e-4; d += 0.02) {
        const pt = { x: endPt.x + inwardX * d, y: endPt.y + inwardY * d };
        if (pointInPolygon(pt, deck.points)) {
          maxIn = d;
        } else if (maxIn > 0) {
          break;
        }
      }
      return { deck, overlap: roundCoord(maxIn) };
    };

    const resA = findAnchorAndOverlap(endA, ux, uy);
    const resB = findAnchorAndOverlap(endB, -ux, -uy);
    if (!resA || !resB) {
      return {
        valid: false,
        mode: "invalid",
        reason: "Elevated catwalk missing elevated anchor deck on one or both ends.",
      };
    }
    const keyA = resolveElevatedStructureKey(resA.deck);
    const keyB = resolveElevatedStructureKey(resB.deck);
    if (
      keyA === keyB ||
      (resA.deck.compoundId &&
        resB.deck.compoundId &&
        resA.deck.compoundId === resB.deck.compoundId) ||
      (resA.deck.objectiveId &&
        resB.deck.objectiveId &&
        resA.deck.objectiveId === resB.deck.objectiveId)
    ) {
      return {
        valid: false,
        mode: "invalid",
        reason: "Elevated catwalk self-bridges the same structure.",
      };
    }

    const lowerDeckZ = Math.min(resA.deck.floorZ, resB.deck.floorZ);
    const minUnderZ =
      lowerDeckZ >= 3.0 - 1e-4 ? 2.75 - 1e-3 : lowerDeckZ - 0.3;
    if (piece.undersideZ === undefined || piece.undersideZ < minUnderZ) {
      return {
        valid: false,
        mode: "invalid",
        reason: `Elevated catwalk undersideZ (${piece.undersideZ}) below required clearance (${minUnderZ.toFixed(2)}").`,
      };
    }

    if (
      resA.overlap < 0.14 ||
      resA.overlap > 0.62 ||
      resB.overlap < 0.14 ||
      resB.overlap > 0.62
    ) {
      return {
        valid: false,
        mode: "invalid",
        reason: `Elevated catwalk overlap (${resA.overlap}", ${resB.overlap}") outside 0.15"–0.60" band.`,
        anchorA: keyA,
        anchorB: keyB,
        overlapAInches: resA.overlap,
        overlapBInches: resB.overlap,
      };
    }

    // Center must bridge an open alley/chasm (strictly outside both anchor structures)
    const partsMap = buildStructurePartsIndex(allTerrain);
    if (
      isPointInsideStructureFootprint(centroid, partsMap.get(keyA)) ||
      isPointInsideStructureFootprint(centroid, partsMap.get(keyB))
    ) {
      return {
        valid: false,
        mode: "invalid",
        reason: "Elevated catwalk center does not span an open alley/chasm.",
      };
    }

    return {
      valid: true,
      mode: "elevated_catwalk",
      anchorA: keyA,
      anchorB: keyB,
      overlapAInches: resA.overlap,
      overlapBInches: resB.overlap,
    };
  }

  // Watercourse Footbridge (`footbridge` / `watercourse_crossing`)
  if (
    piece.tags.includes("footbridge") ||
    piece.tags.includes("watercourse_crossing")
  ) {
    const waterPieces = allTerrain.filter((p) => p.tags.includes("watercourse"));
    const solidBlockers = allTerrain.filter(
      (p) =>
        p.id !== piece.id &&
        resolveElevatedStructureKey(p) !== selfGroupKey &&
        (p.tags.includes("impassable") ||
          p.partRole === "wall" ||
          p.floorZ < -0.5)
    );
    const crossesWater = waterPieces.some(
      (w) =>
        distanceToPolygonEdges(centroid, w.points) <= 1.25 ||
        pointInPolygon(centroid, w.points)
    );
    if (!crossesWater) {
      return {
        valid: false,
        mode: "invalid",
        reason: "Watercourse footbridge does not span a watercourse.",
      };
    }
    const checkBank = (endPt: Point2D, inX: number, inY: number): boolean => {
      for (const d of [0.05, 0.25, 0.48]) {
        const pt = { x: endPt.x + inX * d, y: endPt.y + inY * d };
        if (waterPieces.some((w) => pointInPolygon(pt, w.points))) return false;
        if (solidBlockers.some((s) => pointInPolygon(pt, s.points))) return false;
      }
      return true;
    };
    if (!checkBank(endA, ux, uy) || !checkBank(endB, -ux, -uy)) {
      return {
        valid: false,
        mode: "invalid",
        reason: "Watercourse footbridge ends do not rest >= 0.5\" on opposite solid banks.",
      };
    }
    return { valid: true, mode: "watercourse_footbridge" };
  }

  // Case B: Sunken Trench Overpass (`floorZ < 2.0"` spanning a `-2.0"` sunken trench)
  const sunkenTrenches = allTerrain.filter(
    (p) =>
      p.id !== piece.id &&
      p.tags.includes("trench") &&
      p.floorZ <= -1.0 + 1e-3
  );
  const crossedTrench = sunkenTrenches.find((tr) =>
    pointInPolygon(centroid, tr.points)
  );
  if (!crossedTrench) {
    return {
      valid: false,
      mode: "invalid",
      reason: "Ground plank bridge does not span a -2.0\" sunken trench.",
    };
  }

  // Perpendicularity check against crossed trench run
  const trenchSpan = computeBridgePrincipalSpan(crossedTrench.points);
  if (trenchSpan) {
    const dotAxis = Math.abs(ux * trenchSpan.ux + uy * trenchSpan.uy);
    if (dotAxis > 0.5) {
      return {
        valid: false,
        mode: "invalid",
        reason: "Trench overpass plank is not perpendicular to sunken trench.",
      };
    }
  }

  const solidBlockers = allTerrain.filter(
    (p) =>
      p.id !== piece.id &&
      resolveElevatedStructureKey(p) !== selfGroupKey &&
      (p.tags.includes("impassable") ||
        p.partRole === "wall" ||
        (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0))
  );
  const measureBankRest = (endPt: Point2D, inX: number, inY: number): number => {
    let bankDepth = 0;
    const maxProbe = Math.min(longSpan * 0.45, 1.2);
    for (let d = 0.02; d <= maxProbe + 1e-4; d += 0.02) {
      const pt = { x: endPt.x + inX * d, y: endPt.y + inY * d };
      if (sunkenTrenches.some((tr) => pointInPolygon(pt, tr.points))) {
        break;
      }
      if (solidBlockers.some((sb) => pointInPolygon(pt, sb.points))) {
        return 0;
      }
      bankDepth = d;
    }
    return roundCoord(bankDepth);
  };
  const bankA = measureBankRest(endA, ux, uy);
  const bankB = measureBankRest(endB, -ux, -uy);
  if (bankA < 0.48 || bankB < 0.48) {
    return {
      valid: false,
      mode: "invalid",
      reason: `Trench overpass ends (${bankA}", ${bankB}") rest < 0.50" on solid z >= 0 banks.`,
      overlapAInches: bankA,
      overlapBInches: bankB,
    };
  }

  return {
    valid: true,
    mode: "trench_overpass",
    anchorA: crossedTrench.id,
    anchorB: crossedTrench.id,
    overlapAInches: bankA,
    overlapBInches: bankB,
  };
}

export function isPlankBridgeDeckPiece(piece: TerrainPiece): boolean {
  if (piece.partRole === "cover" || piece.tags.includes("non_standable")) {
    return false;
  }
  return (
    piece.tags.includes("bridge") ||
    piece.tags.includes("plank") ||
    piece.tags.includes("trench_overpass")
  );
}

export function validateAllPlankBridges(
  terrain: readonly TerrainPiece[]
): Array<{ piece: TerrainPiece; result: TwoAnchorBridgeValidationResult }> {
  const results: Array<{
    piece: TerrainPiece;
    result: TwoAnchorBridgeValidationResult;
  }> = [];
  for (const piece of terrain) {
    if (!isPlankBridgeDeckPiece(piece)) continue;
    results.push({
      piece,
      result: validateTwoAnchorPlankBridge(piece, terrain),
    });
  }
  return results;
}

export function pruneUnanchoredPlankBridges(ctx: PrefabSpawnContext): number {
  const invalidGroupKeys = new Set<string>();
  for (const piece of ctx.terrain) {
    if (!isPlankBridgeDeckPiece(piece)) continue;
    const check = validateTwoAnchorPlankBridge(piece, ctx.terrain);
    if (!check.valid) {
      invalidGroupKeys.add(resolveElevatedStructureKey(piece));
    }
  }
  if (invalidGroupKeys.size === 0) return 0;
  ctx.terrain = ctx.terrain.filter(
    (p) => !invalidGroupKeys.has(resolveElevatedStructureKey(p))
  );
  ctx.envelopes = ctx.envelopes.filter(
    (env) => !invalidGroupKeys.has(env.groupId)
  );
  return invalidGroupKeys.size;
}

/**
 * Snaps elevated bridges (`ramshackle_bridge` 2.5" wide and `catwalk_plank_narrow` 1.35" wide)
 * strictly between TWO SEPARATE elevated structures (`structureKeyA !== structureKeyB`,
 * `compoundIdA !== compoundIdB`, distinct `objectiveId`s, `floorZ >= 2.5"`, gap `2.0"–6.5"`).
 */
export function snapBridgesBetweenElevatedStructures(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  maxBridgesToAdd = 2
): number {
  if (maxBridgesToAdd <= 0) return 0;
  const samples = collectOpenElevatedStructureRimSamples(ctx.terrain);
  if (samples.length < 2) return 0;

  interface BridgeCandidate {
    a: ElevatedRimSample;
    b: ElevatedRimSample;
    span: number;
    pairKey: string;
    score: number;
  }

  const structurePartsMap = buildStructurePartsIndex(ctx.terrain);
  const candidates: BridgeCandidate[] = [];
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    for (let j = i + 1; j < samples.length; j++) {
      const b = samples[j];
      // HARD GUARD: Never self-bridge within the same compound, objective, or plateau!
      if (a.structureKey === b.structureKey) continue;
      if (a.compoundId && b.compoundId && a.compoundId === b.compoundId) {
        continue;
      }
      if (a.objectiveId && b.objectiveId && a.objectiveId === b.objectiveId) {
        continue;
      }
      if (Math.abs(a.floorZ - b.floorZ) > 0.65) continue;

      const dx = b.pt.x - a.pt.x;
      const dy = b.pt.y - a.pt.y;
      if (Math.abs(dx) > 7.5 || Math.abs(dy) > 7.5) continue;
      const span = Math.hypot(dx, dy);
      if (span < 2.0 || span > 7.5) continue;

      const ux = dx / span;
      const uy = dy / span;
      const dotA = a.outNormal.x * ux + a.outNormal.y * uy;
      const dotB = -(b.outNormal.x * ux + b.outNormal.y * uy);
      if (dotA < 0.32 || dotB < 0.32) continue;

      if (
        !isBridgeRayExteriorAndClean(
          a.pt,
          b.pt,
          a.structureKey,
          b.structureKey,
          structurePartsMap
        )
      ) {
        continue;
      }

      const pairKey =
        a.structureKey < b.structureKey
          ? `${a.structureKey}::${b.structureKey}`
          : `${b.structureKey}::${a.structureKey}`;

      candidates.push({
        a,
        b,
        span,
        pairKey,
        score: dotA + dotB - span * 0.12 + rng() * 0.35,
      });
    }
  }

  candidates.sort((x, y) => y.score - x.score);
  // Keep at most the top 4 best-aligned rays per structure pair so one blocked pair never starves other structure pairs!
  const perPairCounts = new Map<string, number>();
  const diverseCandidates: BridgeCandidate[] = [];
  for (const c of candidates) {
    const used = perPairCounts.get(c.pairKey) ?? 0;
    if (used >= 8) continue;
    perPairCounts.set(c.pairKey, used + 1);
    diverseCandidates.push(c);
  }

  const linkedPairs = new Set<string>();
  const bridgeMidpoints: Point2D[] = [];
  for (const ex of ctx.terrain) {
    if (ex.tags.includes("bridge") && ex.partRole === "floor") {
      bridgeMidpoints.push(polygonCentroid(ex.points));
    }
  }

  let addedCount = 0;
  let terrainBBoxes = ctx.terrain.map((p) => computePointsBBox(p.points));

  for (const enforceDistinctStructurePairs of [true, false]) {
    if (addedCount >= maxBridgesToAdd) break;
    let evalTries = 0;
    for (const cand of diverseCandidates) {
      if (addedCount >= maxBridgesToAdd || evalTries >= 72) break;
      if (enforceDistinctStructurePairs && linkedPairs.has(cand.pairKey)) {
        continue;
      }

      const mid = {
        x: (cand.a.pt.x + cand.b.pt.x) * 0.5,
        y: (cand.a.pt.y + cand.b.pt.y) * 0.5,
      };
      if (bridgeMidpoints.some((bm) => distance2D(bm, mid) < 2.8)) continue;
      evalTries += 1;

    const dx = cand.b.pt.x - cand.a.pt.x;
    const dy = cand.b.pt.y - cand.a.pt.y;
    const ux = dx / cand.span;
    const uy = dy / cand.span;
    const pStart = {
      x: cand.a.pt.x - ux * 0.18,
      y: cand.a.pt.y - uy * 0.18,
    };
    const pEnd = {
      x: cand.b.pt.x + ux * 0.18,
      y: cand.b.pt.y + uy * 0.18,
    };
    const bridgeFloorZ = roundCoord(Math.min(cand.a.floorZ, cand.b.floorZ));

    const preferNarrow =
      cand.span >= 5.1 || (addedCount >= 1 && rng() < 0.62) || rng() < 0.38;
    const variantOrder: BridgeVariantKind[] = preferNarrow
      ? ["catwalk_plank_narrow", "ramshackle_bridge"]
      : ["ramshackle_bridge", "catwalk_plank_narrow"];

    const crossesDeadCenter =
      Math.abs(mid.x - board.width * 0.5) < 0.25 &&
      Math.abs(mid.y - board.height * 0.5) < 0.25;

    for (const variant of variantOrder) {
      const savedSeq = ctx.seq;
      const baseTitle =
        variant === "ramshackle_bridge"
          ? `Ramshackle Bridge ${bridgeMidpoints.length + 1}`
          : `Narrow Plank Catwalk ${bridgeMidpoints.length + 1}`;
      const southParts = buildBridgeSpanPieces(
        ctx,
        pStart,
        pEnd,
        bridgeFloorZ,
        variant,
        symmetry === "rotational_180" && !crossesDeadCenter
          ? `${baseTitle} A`
          : baseTitle
      );
      if (!southParts) {
        ctx.seq = savedSeq;
        continue;
      }

      const halfW = variant === "ramshackle_bridge" ? 1.25 : 0.675;
      if (
        !isBridgeGroupCollisionClean(
          southParts,
          cand.a.pt,
          cand.b.pt,
          halfW,
          cand.a.structureKey,
          cand.b.structureKey,
          structurePartsMap,
          ctx.terrain,
          board,
          terrainBBoxes
        ) ||
        !validateTwoAnchorPlankBridge(southParts[0], ctx.terrain).valid
      ) {
        ctx.seq = savedSeq;
        continue;
      }

      if (symmetry === "rotational_180" && !crossesDeadCenter) {
        const northParts = mirror180Pieces(ctx, southParts, board, "B");
        if (
          polygonsInteriorOverlap(southParts[0].points, northParts[0].points)
        ) {
          ctx.seq = savedSeq;
          continue;
        }
        // Identify mirrored endpoint structures for North bridge validation
        const mRimA = {
          x: roundCoord(board.width - cand.a.pt.x),
          y: roundCoord(board.height - cand.a.pt.y),
        };
        const mRimB = {
          x: roundCoord(board.width - cand.b.pt.x),
          y: roundCoord(board.height - cand.b.pt.y),
        };
        const mStart = {
          x: board.width - pStart.x,
          y: board.height - pStart.y,
        };
        const mEnd = {
          x: board.width - pEnd.x,
          y: board.height - pEnd.y,
        };
        const findDeckAt = (pt: Point2D): TerrainPiece | undefined =>
          ctx.terrain.find((t, idx) => {
            if (
              t.floorZ < 2.4 ||
              t.tags.includes("bridge") ||
              t.tags.includes("impassable") ||
              isNonStandableBarrierPiece(t)
            ) {
              return false;
            }
            const bb = terrainBBoxes[idx];
            if (
              pt.x < bb.minX - 0.26 ||
              pt.x > bb.maxX + 0.26 ||
              pt.y < bb.minY - 0.26 ||
              pt.y > bb.maxY + 0.26
            ) {
              return false;
            }
            return (
              pointInPolygon(pt, t.points) ||
              distanceToPolygonEdges(pt, t.points) <= 0.25
            );
          });
        const mDeckA = findDeckAt(mStart);
        const mDeckB = findDeckAt(mEnd);
        if (
          !mDeckA ||
          !mDeckB ||
          resolveElevatedStructureKey(mDeckA) ===
            resolveElevatedStructureKey(mDeckB)
        ) {
          ctx.seq = savedSeq;
          continue;
        }
        if (
          !isBridgeGroupCollisionClean(
            northParts,
            mRimA,
            mRimB,
            halfW,
            resolveElevatedStructureKey(mDeckA),
            resolveElevatedStructureKey(mDeckB),
            structurePartsMap,
            ctx.terrain,
            board,
            terrainBBoxes
          ) ||
          !validateTwoAnchorPlankBridge(northParts[0], ctx.terrain).valid
        ) {
          ctx.seq = savedSeq;
          continue;
        }

        registerPlacedGroup(ctx, southParts);
        registerPlacedGroup(ctx, northParts);
        terrainBBoxes = ctx.terrain.map((p) => computePointsBBox(p.points));
        linkedPairs.add(cand.pairKey);
        const mKeyA = resolveElevatedStructureKey(mDeckA);
        const mKeyB = resolveElevatedStructureKey(mDeckB);
        linkedPairs.add(
          mKeyA < mKeyB ? `${mKeyA}::${mKeyB}` : `${mKeyB}::${mKeyA}`
        );
        bridgeMidpoints.push(mid, {
          x: board.width - mid.x,
          y: board.height - mid.y,
        });
        addedCount += 2;
        break;
      }

      registerPlacedGroup(ctx, southParts);
      terrainBBoxes = ctx.terrain.map((p) => computePointsBBox(p.points));
      linkedPairs.add(cand.pairKey);
      bridgeMidpoints.push(mid);
      addedCount += 1;
      break;
    }
    }
  }

  return addedCount;
}

/**
 * Places a compact urban ruin (or elevated plateau bastion) positioned `2.6"–5.3"` across from
 * an existing open `+3.0"` elevated rim so `snapBridgesBetweenElevatedStructures` always has
 * clean inter-building bridge targets in `decimated_ruins` (`36x36` & `48x48`) with 0 self-bridges.
 */
export function placeBridgePartnerUrbanStructure(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  archetype: BattlefieldArchetypeId,
  rng: () => number,
  prefabPool: readonly string[]
): boolean {
  const allRimSamples = collectOpenElevatedStructureRimSamples(ctx.terrain);
  if (allRimSamples.length === 0) return false;

  const halfFilter = (s: ElevatedRimSample): boolean =>
    symmetry === "rotational_180" ? s.pt.y <= board.height * 0.5 + 5.8 : true;

  // Prefer open rim samples whose outward normal projects into open NML street space (never into DZs or back into an envelope)
  const minNmlProbeY = Math.max(3.0, dzDepth + 1.9);
  const maxNmlProbeY = Math.min(board.height - 3.0, board.height - dzDepth - 1.9);
  const isOutwardRimClear = (s: ElevatedRimSample): boolean => {
    const px = s.pt.x + s.outNormal.x * 2.3;
    const py = s.pt.y + s.outNormal.y * 2.3;
    if (
      px < 3.2 ||
      px > board.width - 3.2 ||
      py < minNmlProbeY ||
      py > maxNmlProbeY
    ) {
      return false;
    }
    for (const env of ctx.envelopes) {
      if (
        px >= env.bbox.minX - 0.3 &&
        px <= env.bbox.maxX + 0.3 &&
        py >= env.bbox.minY - 0.3 &&
        py <= env.bbox.maxY + 0.3
      ) {
        return false;
      }
    }
    return true;
  };

  const filteredRims = allRimSamples.filter(halfFilter);
  const clearRims = shuffleInPlace(
    filteredRims.filter(isOutwardRimClear),
    rng
  );
  const otherRims = shuffleInPlace(
    filteredRims.filter((s) => !isOutwardRimClear(s)),
    rng
  );
  // Interleave clear rims round-robin by structureKey (prioritizing central Objective 3) so one building never hogs all 10 slots!
  const byStruct = new Map<string, ElevatedRimSample[]>();
  for (const s of [...clearRims, ...otherRims]) {
    const arr = byStruct.get(s.structureKey) ?? [];
    arr.push(s);
    byStruct.set(s.structureKey, arr);
  }
  const structLists = [...byStruct.entries()]
    .sort((a, b) => Number(b[0].includes("obj_3")) - Number(a[0].includes("obj_3")))
    .map(([, list]) => list);
  const rimSamples: ElevatedRimSample[] = [];
  let maxLen = 0;
  for (const l of structLists) if (l.length > maxLen) maxLen = l.length;
  for (let i = 0; i < maxLen; i++) {
    for (const l of structLists) {
      if (i < l.length) rimSamples.push(l[i]);
    }
  }
  if (rimSamples.length === 0) return false;

  // Prioritize compact elevated structures with wide wall-free +3.0" balcony/catwalk edges!
  // Exclude `bunker_armoured` from bridge-partner priority because its 2.95" perimeter walls ring its roof rim.
  const openRimPriorityOrder =
    board.width < 44
      ? [
          "ruin_sniper_tower",
          "ruin_l_corner",
          "ruin_boiler_corridor",
          "ruin_corner_storefront",
          "ruin_shattered_bastion",
          "ruin_flatiron_wedge",
          "earthwork_artillery_berm",
          "rocky_plateau",
        ]
      : [
          "ruin_boiler_corridor",
          "ruin_corner_storefront",
          "ruin_flatiron_wedge",
          "ruin_shattered_bastion",
          "earthwork_artillery_berm",
          "rocky_plateau",
          "ruin_sniper_tower",
          "ruin_l_corner",
        ];
  const poolSet = new Set(prefabPool);
  const topCompact = openRimPriorityOrder.filter((id) => poolSet.has(id));
  const restPool = prefabPool.filter(
    (id) => !topCompact.includes(id) && id !== "bunker_armoured"
  );
  const pool = [
    ...shuffleInPlace(topCompact.slice(0, 4), rng),
    ...topCompact.slice(4),
    ...shuffleInPlace(restPool, rng),
  ];

  const existingTerrainBBoxes = ctx.terrain.map((p) =>
    computePointsBBox(p.points)
  );
  const existingPartsMap = buildStructurePartsIndex(ctx.terrain);
  const objectiveBreaches = ctx.terrain
    .filter(
      (p) =>
        Boolean(p.objectiveId) &&
        (p.partRole === "breach" || p.tags.includes("aperture_breach_both"))
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));

  const existingBridgeMidpoints = ctx.terrain
    .filter((p) => p.tags.includes("bridge") && p.partRole === "floor")
    .map((p) => polygonCentroid(p.points));

  // Verifies that `candPieces` actually yields >= 1 collision-clean exterior elevated bridge to an existing distinct structure (>=2.8" clear of existing bridge midpoints)!
  const canSnapCleanBridgeToExisting = (
    candPieces: readonly TerrainPiece[]
  ): boolean => {
    const candBBoxes = candPieces.map((p) => computePointsBBox(p.points));
    const newRims = collectOpenElevatedStructureRimSamples(
      candPieces,
      candPieces
    );
    if (newRims.length === 0) return false;

    const candStructKey = resolveElevatedStructureKey(candPieces[0]);
    const combinedPartsMap = new Map(existingPartsMap);
    combinedPartsMap.set(
      candStructKey,
      candPieces.map((piece, idx) => ({ piece, bb: candBBoxes[idx] }))
    );
    const combinedTerrain = [...ctx.terrain, ...candPieces];
    const combinedBBoxes = [...existingTerrainBBoxes, ...candBBoxes];

    for (const nr of newRims) {
      for (const er of allRimSamples) {
        if (er.structureKey === nr.structureKey) continue;
        if (Math.abs(er.floorZ - nr.floorZ) > 0.65) continue;
        const newMid = {
          x: (er.pt.x + nr.pt.x) * 0.5,
          y: (er.pt.y + nr.pt.y) * 0.5,
        };
        if (
          existingBridgeMidpoints.some((bm) => distance2D(bm, newMid) < 2.82)
        ) {
          continue;
        }
        const dx = nr.pt.x - er.pt.x;
        const dy = nr.pt.y - er.pt.y;
        if (Math.abs(dx) > 7.5 || Math.abs(dy) > 7.5) continue;
        const d = Math.hypot(dx, dy);
        if (d < 2.0 || d > 7.5) continue;
        const ux = dx / d;
        const uy = dy / d;
        if (
          er.outNormal.x * ux + er.outNormal.y * uy < 0.32 ||
          -(nr.outNormal.x * ux + nr.outNormal.y * uy) < 0.32
        ) {
          continue;
        }
        if (
          !isBridgeRayExteriorAndClean(
            er.pt,
            nr.pt,
            er.structureKey,
            nr.structureKey,
            combinedPartsMap
          )
        ) {
          continue;
        }
        const pStart = { x: er.pt.x - ux * 0.18, y: er.pt.y - uy * 0.18 };
        const pEnd = { x: nr.pt.x + ux * 0.18, y: nr.pt.y + uy * 0.18 };
        const fz = roundCoord(Math.min(er.floorZ, nr.floorZ));
        const saved = ctx.seq;
        const testBridge = buildBridgeSpanPieces(
          ctx,
          pStart,
          pEnd,
          fz,
          "catwalk_plank_narrow",
          "Probe"
        );
        ctx.seq = saved;
        if (
          testBridge &&
          isBridgeGroupCollisionClean(
            testBridge,
            er.pt,
            nr.pt,
            0.675,
            er.structureKey,
            nr.structureKey,
            combinedPartsMap,
            combinedTerrain,
            board,
            combinedBBoxes
          ) &&
          validateTwoAnchorPlankBridge(testBridge[0], combinedTerrain).valid
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const instantiateDamagedAt = (
    damagedDef: ReturnType<typeof findPrefabDef>,
    center: Point2D,
    rotDeg: number
  ): TerrainPiece[] => {
    const instanceIdx = ++ctx.seq;
    const isCompound = damagedDef.isCompound || damagedDef.parts.length > 1;
    const compoundId = isCompound ? `cmp_gen_${instanceIdx}` : undefined;
    const baseName = `${damagedDef.shortLabel} ${instanceIdx}`;
    const effRot = clampDirectionalPrefabWorldYaw(
      damagedDef.id,
      center,
      rotDeg,
      board
    );
    return damagedDef.parts.map((part, pIdx) => ({
      id: `ter_gen_${instanceIdx}_${pIdx + 1}`,
      label: isCompound ? `${baseName} • ${part.label}` : baseName,
      presetId: part.presetId,
      floorZ: roundCoord(part.floorZ),
      blockingZ: roundCoord(part.blockingZ),
      ...(part.undersideZ !== undefined
        ? { undersideZ: roundCoord(part.undersideZ) }
        : {}),
      tags: [
        ...part.tags,
        `prefab_${damagedDef.id}`,
        ...(isDirectionalPrefabId(damagedDef.id) ? ["directional_terrain"] : []),
      ],
      locked: false,
      points: part.localPoints.map((lp) => {
        const wp = localToWorld(lp, center, effRot);
        return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
      }),
      ...(compoundId ? { compoundId, compoundLabel: baseName } : {}),
      partRole: part.partRole,
    }));
  };

  const buildingOpts = {
    buildingBufferInches: board.width < 44 ? 1.24 : 2.15,
    allowTightBuildingSatellite: true,
  };
  const breachesClearForCand = (pieces: readonly TerrainPiece[]): boolean => {
    const cHull = buildEnvelopeForGroup(pieces);
    for (const br of objectiveBreaches) {
      if (
        bboxesOverlap(cHull.bbox, br.bb, 1.55) &&
        isPolygonGapBelow(cHull.hull, br.piece.points, 1.55, cHull.bbox, br.bb)
      ) {
        return false;
      }
    }
    return true;
  };

  const tryCommitPlacement = (
    damagedDef: ReturnType<typeof findPrefabDef>,
    southPieces: TerrainPiece[],
    center: Point2D,
    rotDeg: number,
    savedSeq: number
  ): boolean => {
    if (
      !breachesClearForCand(southPieces) ||
      !areCandidatePiecesValidAgainstEnvelopes(
        ctx.envelopes,
        southPieces,
        board,
        dzDepth,
        buildingOpts
      )
    ) {
      ctx.seq = savedSeq;
      return false;
    }
    if (!canSnapCleanBridgeToExisting(southPieces)) {
      ctx.seq = savedSeq;
      return false;
    }

    if (symmetry === "asymmetric") {
      registerPlacedGroup(ctx, southPieces);
      return true;
    }

    if (symmetry === "rotational_180") {
      const northPieces = mirror180Pieces(ctx, southPieces, board, "B");
      const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup(southPieces)];
      if (
        !breachesClearForCand(northPieces) ||
        !areCandidatePiecesValidAgainstEnvelopes(
          tempEnv,
          northPieces,
          board,
          dzDepth,
          buildingOpts
        )
      ) {
        ctx.seq = savedSeq;
        return false;
      }
      registerPlacedGroup(ctx, southPieces);
      registerPlacedGroup(ctx, northPieces);
      return true;
    }

    // `quasi_symmetric`: try jittered mirror in opposite half (preserving battle-damaged exterior terrace bays!);
    // if blocked by asymmetric North Objective, accept South + independent opposite-half partner!
    const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup(southPieces)];
    for (const [jx, jy] of [
      [(rng() - 0.5) * 0.6, (rng() - 0.5) * 0.6],
      [0, 0],
      [-1.6, 0],
      [1.6, 0],
      [0, 1.6],
      [0, -1.6],
    ]) {
      const nx = roundCoord(
        Math.max(3.9, Math.min(board.width - 3.9, board.width - center.x + jx))
      );
      const ny = roundCoord(
        Math.max(3.45, Math.min(board.height - 3.45, board.height - center.y + jy))
      );
      const seqBeforeNorth = ctx.seq;
      const northPieces = instantiateDamagedAt(
        damagedDef,
        { x: nx, y: ny },
        normalizeDegrees(rotDeg + 180)
      );
      if (
        breachesClearForCand(northPieces) &&
        areCandidatePiecesValidAgainstEnvelopes(
          tempEnv,
          northPieces,
          board,
          dzDepth,
          buildingOpts
        ) &&
        canSnapCleanBridgeToExisting(northPieces)
      ) {
        registerPlacedGroup(ctx, southPieces);
        registerPlacedGroup(ctx, northPieces);
        return true;
      }
      ctx.seq = seqBeforeNorth;
    }

    // Commit verified South bridge partner and immediately seek an independent opposite-half partner
    registerPlacedGroup(ctx, southPieces);
    return true;
  };

  // Precompute battle-damaged prefab variants (plus their local exterior terrace outward normals) ONCE per call!
  const damagedPool = pool.slice(0, 6).map((pid) => {
    const damagedDef = applyCompoundRuinBattleDamage(findPrefabDef(pid), rng, {
      archetype,
    });
    const localOutNormals: Point2D[] = [];
    const fpParts = damagedDef.parts.filter((p) => p.partRole === "footprint");
    for (const part of damagedDef.parts) {
      if (
        part.floorZ < 2.5 ||
        (!part.tags.includes("exterior_terrace") &&
          !part.tags.includes("raised_ground") &&
          part.partRole !== "bank")
      ) {
        continue;
      }
      const isCCW = polygonSignedArea(part.localPoints) >= 0;
      for (let i = 0; i < part.localPoints.length; i++) {
        const a = part.localPoints[i];
        const b = part.localPoints[(i + 1) % part.localPoints.length];
        const len = distance2D(a, b);
        if (len < 1.45) continue;
        const nx = isCCW ? (b.y - a.y) / len : -(b.y - a.y) / len;
        const ny = isCCW ? -(b.x - a.x) / len : (b.x - a.x) / len;
        const midOut = {
          x: (a.x + b.x) * 0.5 + nx * 0.15,
          y: (a.y + b.y) * 0.5 + ny * 0.15,
        };
        if (!fpParts.some((fp) => pointInPolygon(midOut, fp.localPoints))) {
          localOutNormals.push({ x: nx, y: ny });
        }
      }
    }
    return { pid, damagedDef, localOutNormals };
  });

  const isFastBBoxCandidatePlausible = (
    center: Point2D,
    lbb: BBox2D,
    isRuinBuilding = true
  ): boolean => {
    const minX = center.x + lbb.minX;
    const maxX = center.x + lbb.maxX;
    const minY = center.y + lbb.minY;
    const maxY = center.y + lbb.maxY;
    const minAllowedY = isRuinBuilding ? Math.max(1.55, dzDepth + 0.38) : 1.55;
    const maxAllowedY = isRuinBuilding
      ? Math.min(board.height - 1.55, board.height - dzDepth - 0.38)
      : board.height - 1.55;
    if (
      minX < 1.55 ||
      maxX > board.width - 1.55 ||
      minY < minAllowedY ||
      maxY > maxAllowedY
    ) {
      return false;
    }
    const candBB: BBox2D = { minX, minY, maxX, maxY };
    for (const ex of ctx.envelopes) {
      const minPad = ex.isBuildingOrObjective
        ? board.width < 44
          ? 1.22
          : 2.1
        : 0.08;
      if (bboxesOverlap(candBB, ex.bbox, -0.2)) return false;
      if (ex.isBuildingOrObjective && bboxGap(candBB, ex.bbox) < minPad) {
        return false;
      }
    }
    return true;
  };

  const gapTries = shuffleInPlace(
    (board.width < 44 ? [2.05, 2.65, 3.35, 4.15] : [2.9, 4.2, 5.5]).map((g) =>
      roundCoord(g + (rng() - 0.5) * 0.36)
    ),
    rng
  );
  const latShifts = shuffleInPlace(
    [0, -1.65, 1.65, -2.85, 2.85].map((l) =>
      roundCoord(l + (rng() - 0.5) * 0.65)
    ),
    rng
  );

  for (const sample of rimSamples.slice(0, 14)) {
    const targetWorldAngle =
      (Math.atan2(-sample.outNormal.x, -sample.outNormal.y) * 180) / Math.PI;
    const snapOrtho = Math.round(targetWorldAngle / 90) * 90;
    const tangX = -sample.outNormal.y;
    const tangY = sample.outNormal.x;

    for (const { damagedDef, localOutNormals } of damagedPool) {
      const alignedRots: number[] = [];
      for (const ln of localOutNormals.slice(0, 2)) {
        // localToWorld rotates clockwise by rotDeg: worldAngle = localAngle + rotDeg
        const locAngle = (Math.atan2(ln.x, ln.y) * 180) / Math.PI;
        const rotExact = normalizeDegrees(
          Math.round((targetWorldAngle - locAngle) / 5) * 5
        );
        if (!alignedRots.some((r) => Math.abs(r - rotExact) < 6)) {
          alignedRots.push(rotExact);
        }
      }
      const rotTries =
        alignedRots.length > 0
          ? alignedRots
          : [
              buildSubtleOffAxisRotationTries(snapOrtho, rng, 0.45)[0],
              normalizeDegrees(snapOrtho + 90),
            ];

      for (const rotDeg of rotTries) {
        const rotPts = damagedDef.parts.flatMap((part) =>
          part.localPoints.map((lp) => localToWorld(lp, { x: 0, y: 0 }, rotDeg))
        );
        const lbb = computePointsBBox(rotPts);
        const halfTowardSample = Math.max(
          1.6,
          Math.abs(sample.outNormal.x) * ((lbb.maxX - lbb.minX) * 0.5) +
            Math.abs(sample.outNormal.y) * ((lbb.maxY - lbb.minY) * 0.5)
        );

        for (const gap of gapTries) {
          const dist = gap + halfTowardSample;
          for (const lat of latShifts) {
            const center = {
              x: roundCoord(
                sample.pt.x + sample.outNormal.x * dist + tangX * lat
              ),
              y: roundCoord(
                sample.pt.y + sample.outNormal.y * dist + tangY * lat
              ),
            };
            if (
              center.x < 3.6 ||
              center.x > board.width - 3.6 ||
              center.y < 3.35 ||
              center.y >
                (symmetry === "rotational_180"
                  ? board.height * 0.5 - 0.5
                  : board.height - 3.35)
            ) {
              continue;
            }
            if (
              !isFastBBoxCandidatePlausible(
                center,
                lbb,
                damagedDef.category === "ruined_buildings"
              )
            ) {
              continue;
            }
            const savedSeq = ctx.seq;
            const southPieces = instantiateDamagedAt(damagedDef, center, rotDeg);
            if (
              tryCommitPlacement(damagedDef, southPieces, center, rotDeg, savedSeq)
            ) {
              return true;
            }
          }
        }
      }
    }
  }

  // Fallback free-pocket search within bridge span of existing elevated rims
  const pocketPts: Point2D[] = [];
  const yMaxPocket =
    symmetry === "rotational_180" ? board.height * 0.5 - 1.0 : board.height - 3.6;
  for (let gy = 4.0; gy <= yMaxPocket + 1e-3; gy += 2.4) {
    for (let gx = 4.4; gx <= board.width - 4.4 + 1e-3; gx += 2.6) {
      const nearAnyRim = rimSamples.some(
        (s) => Math.hypot(s.pt.x - gx, s.pt.y - gy) <= 9.6
      );
      if (!nearAnyRim) continue;
      const insideEnv = ctx.envelopes.some(
        (env) =>
          gx >= env.bbox.minX - 1.5 &&
          gx <= env.bbox.maxX + 1.5 &&
          gy >= env.bbox.minY - 1.5 &&
          gy <= env.bbox.maxY + 1.5
      );
      if (insideEnv) continue;
      pocketPts.push({ x: roundCoord(gx), y: roundCoord(gy) });
    }
  }
  shuffleInPlace(pocketPts, rng);

  const preRotatedLBB = damagedPool.slice(0, 3).map((entry) => ({
    ...entry,
    rots: [0, 90, 180, 270].map((rotDeg) => ({
      rotDeg,
      lbb: computePointsBBox(
        entry.damagedDef.parts.flatMap((part) =>
          part.localPoints.map((lp) => localToWorld(lp, { x: 0, y: 0 }, rotDeg))
        )
      ),
    })),
  }));

  for (const pt of pocketPts.slice(0, 12)) {
    for (const { damagedDef, rots } of preRotatedLBB) {
      for (const { rotDeg, lbb } of rots) {
        if (
          !isFastBBoxCandidatePlausible(
            pt,
            lbb,
            damagedDef.category === "ruined_buildings"
          )
        ) {
          continue;
        }
        const savedSeq = ctx.seq;
        const southPieces = instantiateDamagedAt(damagedDef, pt, rotDeg);
        if (tryCommitPlacement(damagedDef, southPieces, pt, rotDeg, savedSeq)) {
          return true;
        }
      }
    }
  }

  return false;
}

/* ============================================================================
 * 2. Stacking Cover & Landmarks on Raised Ground (Rulebook v1.1 pp. 28, 30)
 * ========================================================================== */

type HilltopChildKind = "parapet" | "corner_l_wall" | "shrine_landmark";

function buildHilltopChildLocalPoints(kind: HilltopChildKind): {
  localPoints: Point2D[];
  relFloorZ: number;
  relBlockingZ: number;
  presetId: string;
  partRole: TerrainPiece["partRole"];
  label: string;
  tags: string[];
} {
  if (kind === "parapet") {
    return {
      localPoints: [
        { x: -1.15, y: -0.36 },
        { x: 1.15, y: -0.36 },
        { x: 1.15, y: 0.36 },
        { x: -1.15, y: 0.36 },
      ],
      relFloorZ: 1.0,
      relBlockingZ: 1.0,
      presetId: "low_wall",
      partRole: "cover",
      label: "Hilltop Sandbag Parapet",
      tags: ["elevated", "cover", "blocking", "non_standable", "hilltop_child"],
    };
  }
  if (kind === "corner_l_wall") {
    return {
      localPoints: [
        { x: -0.9, y: -0.8 },
        { x: -0.3, y: -0.8 },
        { x: -0.3, y: 0.2 },
        { x: 0.9, y: 0.2 },
        { x: 0.9, y: 0.8 },
        { x: -0.9, y: 0.8 },
      ],
      relFloorZ: 1.5,
      relBlockingZ: 1.5,
      presetId: "low_wall",
      partRole: "wall",
      label: "Hilltop Ruined L-Wall",
      tags: [
        "elevated",
        "cover",
        "blocking",
        "climbable",
        "wall",
        "non_standable",
        "hilltop_child",
      ],
    };
  }
  return {
    localPoints: ringPts(
      [0.72, 0.72, 0.72, 0.72, 0.72, 0.72, 0.72, 0.72],
      1,
      1
    ),
    relFloorZ: 3.0,
    relBlockingZ: 3.0,
    presetId: "landmark",
    partRole: "landmark",
    label: "Hilltop Waystone Shrine",
    tags: [
      "impassable",
      "blocking",
      "cover",
      "landmark",
      "elevated",
      "hilltop_child",
    ],
  };
}

/**
 * Places 1–2 stacked child pieces (sandbag parapets, corner L-walls, or shrine landmarks)
 * wholly inside `rocky_plateau` top polygons (`>= 0.6"` inset from all plateau cliff/ramp rims
 * and clear of ladders/ramps/bridges), setting `undersideZ = plateau.floorZ`,
 * `floorZ += plateau.floorZ`, `blockingZ += plateau.floorZ`, and appending them AFTER
 * their parent plateau in `ctx.terrain` so painter's order, +1D hilltop Cover, and LoS work natively.
 */
export function populateStackedHilltopFeatures(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  symmetry: MatchSymmetryMode,
  rng: () => number
): number {
  const plateaus = ctx.terrain.filter(
    (p) =>
      p.undersideZ === undefined &&
      p.floorZ >= 3.0 - 1e-4 &&
      p.tags.includes("raised_ground") &&
      p.partRole === "floor" &&
      !p.tags.includes("trench_wall") &&
      !p.tags.includes("high_ground") &&
      Math.abs(polygonSignedArea(p.points)) >= 14.0
  );
  if (plateaus.length === 0) return 0;

  const laddersAndBridges = ctx.terrain
    .filter(
      (p) =>
        p.partRole === "ladder" ||
        p.tags.includes("ladder") ||
        p.tags.includes("ramp") ||
        p.tags.includes("slope") ||
        p.tags.includes("rear_approach") ||
        p.tags.includes("bridge")
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));

  const existingHilltopCentroids = ctx.terrain
    .filter((p) => p.tags.includes("hilltop_child"))
    .map((p) => polygonCentroid(p.points));

  const processedIds = new Set<string>();
  let totalChildrenPlaced = 0;

  for (const plateau of plateaus) {
    if (processedIds.has(plateau.id)) continue;
    if (
      existingHilltopCentroids.some((hc) => pointInPolygon(hc, plateau.points))
    ) {
      processedIds.add(plateau.id);
      continue;
    }

    // In rotational_180, pair South plateau with its exact 180°-mirrored North twin
    let mirrorTwin: TerrainPiece | undefined;
    if (symmetry === "rotational_180") {
      const c = polygonCentroid(plateau.points);
      if (c.y > board.height * 0.5 + 0.25) {
        // Wait for South twin, or process if unpaired
        const hasSouthTwin = plateaus.some((other) => {
          if (other.id === plateau.id || processedIds.has(other.id)) {
            return false;
          }
          const oc = polygonCentroid(other.points);
          return (
            Math.hypot(oc.x - (board.width - c.x), oc.y - (board.height - c.y)) <
            0.35
          );
        });
        if (hasSouthTwin) continue;
      } else {
        mirrorTwin = plateaus.find((other) => {
          if (other.id === plateau.id) return false;
          const oc = polygonCentroid(other.points);
          return (
            Math.hypot(oc.x - (board.width - c.x), oc.y - (board.height - c.y)) <
            0.35
          );
        });
      }
    }

    processedIds.add(plateau.id);
    if (mirrorTwin) processedIds.add(mirrorTwin.id);

    const pCenter = polygonCentroid(plateau.points);
    const targetCount = rng() < 0.45 ? 2 : 1;
    const kindsPool: HilltopChildKind[] = shuffleInPlace(
      ["parapet", "corner_l_wall", "shrine_landmark"],
      rng
    );

    const candidateOffsets: Point2D[] = [
      { x: 0, y: 0.45 },
      { x: -0.55, y: 0.35 },
      { x: 0.55, y: 0.35 },
      { x: 0, y: -0.45 },
      { x: -0.65, y: -0.3 },
      { x: 0.65, y: -0.3 },
      { x: -0.85, y: 0.0 },
      { x: 0.85, y: 0.0 },
      { x: 0.0, y: 0.0 },
    ];
    shuffleInPlace(candidateOffsets, rng);

    const placedOnThisPlateau: TerrainPiece[] = [];

    for (const kind of kindsPool) {
      if (placedOnThisPlateau.length >= targetCount) break;
      const spec = buildHilltopChildLocalPoints(kind);
      const rotChoices = shuffleInPlace([0, 25, -25, 90, 45, -45, 180], rng);

      let placedThisKind = false;
      for (const off of candidateOffsets) {
        if (placedThisKind) break;
        const worldCenter = {
          x: roundCoord(pCenter.x + off.x),
          y: roundCoord(pCenter.y + off.y),
        };
        for (const rotDeg of rotTriesForHilltop(
          kind,
          rotChoices,
          worldCenter,
          board
        )) {
          const worldPts = spec.localPoints.map((lp) => {
            const wp = localToWorld(lp, worldCenter, rotDeg);
            return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
          });

          // 1. Must sit wholly inside plateau top polygon with >= 0.60" inset from cliff rims!
          if (!isPolygonWhollyInsidePolygon(worldPts, plateau.points, 0.6)) {
            continue;
          }

          // 2. Must stay >= 0.60" clear of ladders/ramps/bridges and >= 0.55" clear of sibling hilltop children
          const worldBB = computePointsBBox(worldPts);
          const hitsClimbOrBridge = laddersAndBridges.some(({ piece: lb, bb }) =>
            isPolygonGapBelow(worldPts, lb.points, 0.6, worldBB, bb)
          );
          if (hitsClimbOrBridge) continue;

          const hitsSibling = placedOnThisPlateau.some((sib) =>
            isPolygonGapBelow(worldPts, sib.points, 0.55, worldBB)
          );
          if (hitsSibling) continue;

          // 3. Ensure at least one 32mm (r=0.63") standing spot remains on the plateau top behind/beside the child!
          let hasStandingPerch = false;
          for (const probeR of [1.15, 1.42]) {
            if (hasStandingPerch) break;
            for (let ang = 0; ang < 8; ang++) {
              const theta = (ang / 8) * Math.PI * 2;
              const probe = {
                x: worldCenter.x + Math.cos(theta) * probeR,
                y: worldCenter.y + Math.sin(theta) * probeR,
              };
              if (
                pointInPolygon(probe, plateau.points) &&
                distanceToPolygonEdges(probe, plateau.points) >= 0.35 &&
                !pointInPolygon(probe, worldPts) &&
                distanceToPolygonEdges(probe, worldPts) >= 0.55 &&
                placedOnThisPlateau.every(
                  (sib) =>
                    !pointInPolygon(probe, sib.points) &&
                    distanceToPolygonEdges(probe, sib.points) >= 0.55
                )
              ) {
                hasStandingPerch = true;
                break;
              }
            }
          }
          if (!hasStandingPerch) continue;

          const idIdx = ++ctx.seq;
          const childPiece: TerrainPiece = {
            id: `ter_gen_${idIdx}_hilltop`,
            label: mirrorTwin ? `${spec.label} A` : spec.label,
            presetId: spec.presetId,
            floorZ: roundCoord(plateau.floorZ + spec.relFloorZ),
            blockingZ: roundCoord(plateau.floorZ + spec.relBlockingZ),
            undersideZ: roundCoord(plateau.floorZ),
            tags: [...spec.tags],
            locked: false,
            points: worldPts,
            partRole: spec.partRole,
          };

          if (mirrorTwin) {
            const mirroredChild = mirror180Pieces(
              ctx,
              [childPiece],
              board,
              "B"
            )[0];
            mirroredChild.undersideZ = roundCoord(mirrorTwin.floorZ);
            mirroredChild.floorZ = roundCoord(
              mirrorTwin.floorZ + spec.relFloorZ
            );
            mirroredChild.blockingZ = roundCoord(
              mirrorTwin.floorZ + spec.relBlockingZ
            );
            if (
              !isPolygonWhollyInsidePolygon(
                mirroredChild.points,
                mirrorTwin.points,
                0.58
              )
            ) {
              continue;
            }
            // Appended strictly AFTER both parent plateaus in ctx.terrain!
            ctx.terrain.push(childPiece);
            ctx.terrain.push(mirroredChild);
            placedOnThisPlateau.push(childPiece);
            totalChildrenPlaced += 2;
          } else {
            ctx.terrain.push(childPiece);
            placedOnThisPlateau.push(childPiece);
            totalChildrenPlaced += 1;
          }
          placedThisKind = true;
          break;
        }
      }
    }
  }

  return totalChildrenPlaced;
}

function rotTriesForHilltop(
  kind: HilltopChildKind,
  rotChoices: readonly number[],
  worldCenter: Point2D,
  board: BoardConfig
): number[] {
  if (kind === "shrine_landmark") {
    const faceNorth = worldCenter.y < board.height * 0.5 ? 0 : 180;
    return [faceNorth, ...rotChoices.filter((r) => r !== faceNorth)];
  }
  const refPrefab =
    kind === "parapet" ? "sandbag_barricade" : "cover_supply_strongpoint";
  const clampedSet: number[] = [];
  const baseFace = worldCenter.y <= board.height * 0.5 ? 0 : 180;
  for (const raw of [baseFace, ...rotChoices]) {
    const c = clampDirectionalPrefabWorldYaw(refPrefab, worldCenter, raw, board);
    if (!clampedSet.some((prev) => Math.abs(prev - c) < 4)) {
      clampedSet.push(c);
    }
  }
  return clampedSet;
}

/* ============================================================================
 * 3. Meandering Streams / Poisoned Rivers with Open Stone Fords & Footbridges
 *    (Rulebook v1.1 p. 30 — x=0..W inside NML, >=2 60mm Open Fords + Footbridge)
 * ========================================================================== */

function buildChannelRibbonPolygon(
  centerline: readonly Point2D[],
  halfWidths: readonly number[],
  yMinClamp: number,
  yMaxClamp: number,
  clampStartXToZero: boolean,
  clampEndXToWidth: number | null
): Point2D[] | null {
  if (centerline.length < 2) return null;
  const leftBank: Point2D[] = [];
  const rightBank: Point2D[] = [];

  for (let i = 0; i < centerline.length; i++) {
    const p = centerline[i];
    const prev = centerline[Math.max(0, i - 1)];
    const next = centerline[Math.min(centerline.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return null;
    const isEndStation = i === 0 || i === centerline.length - 1;
    const nx = isEndStation ? 0 : -dy / len;
    const ny = isEndStation ? 1 : dx / len;
    const hw = halfWidths[Math.min(i, halfWidths.length - 1)];

    let lx = roundCoord(p.x + nx * hw);
    let ly = roundCoord(Math.max(yMinClamp, Math.min(yMaxClamp, p.y + ny * hw)));
    let rx = roundCoord(p.x - nx * hw);
    let ry = roundCoord(Math.max(yMinClamp, Math.min(yMaxClamp, p.y - ny * hw)));

    if (i === 0 && clampStartXToZero) {
      lx = 0;
      rx = 0;
    } else if (i === centerline.length - 1 && clampEndXToWidth !== null) {
      lx = clampEndXToWidth;
      rx = clampEndXToWidth;
    }

    leftBank.push({ x: lx, y: ly });
    rightBank.push({ x: rx, y: ry });
  }

  const poly = [...rightBank, ...leftBank.reverse()];
  if (!isSimpleNonSelfIntersectingPolygon(poly, 0.25)) {
    return null;
  }
  return poly;
}

function samplePolylineSlice(
  evalCenterY: (x: number) => number,
  x0: number,
  x1: number,
  subdivisions: number
): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i <= subdivisions; i++) {
    const t = i / subdivisions;
    const x = roundCoord(x0 + (x1 - x0) * t);
    pts.push({ x, y: roundCoord(evalCenterY(x)) });
  }
  return pts;
}

function buildStoneFordPiece(
  ctx: PrefabSpawnContext,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
  halfWidth: number,
  yMinClamp: number,
  yMaxClamp: number,
  label: string
): TerrainPiece | null {
  const poly = buildChannelRibbonPolygon(
    [
      { x: xStart, y: yStart },
      { x: (xStart + xEnd) * 0.5, y: (yStart + yEnd) * 0.5 },
      { x: xEnd, y: yEnd },
    ],
    [halfWidth * 0.92, halfWidth * 0.96, halfWidth * 0.92],
    yMinClamp,
    yMaxClamp,
    false,
    null
  );
  if (!poly) return null;
  return {
    id: `ter_gen_${++ctx.seq}_ford`,
    label,
    presetId: "ruin",
    floorZ: 0,
    blockingZ: 0,
    tags: ["ford", "open_crossing", "watercourse_crossing"],
    locked: false,
    points: poly,
    partRole: "footprint",
  };
}

function buildTimberFootbridgePieces(
  ctx: PrefabSpawnContext,
  centerX: number,
  centerY: number,
  channelHalfWidth: number,
  label: string
): TerrainPiece[] {
  const idIdx = ++ctx.seq;
  const compoundId = `cmp_gen_${idIdx}_footbridge`;
  // Spans North-South across the East-West water channel: 1.4" clear walkable plank + twin 0.5" side rails!
  // Both short ends rest >= 0.52" onto solid ground on opposite banks of the watercourse.
  const halfSpanY = roundCoord(channelHalfWidth + 0.54);
  const plankHalfW = 0.7; // 1.4" clear walkable timber deck for 25-32mm infantry!
  const railThick = 0.22;

  const rect = (x0: number, y0: number, x1: number, y1: number): Point2D[] => [
    { x: roundCoord(x0), y: roundCoord(y0) },
    { x: roundCoord(x1), y: roundCoord(y0) },
    { x: roundCoord(x1), y: roundCoord(y1) },
    { x: roundCoord(x0), y: roundCoord(y1) },
  ];

  return [
    {
      id: `ter_gen_${idIdx}_1`,
      label: `${label} • Timber Plank (1.4" Open)`,
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["footbridge", "open_crossing", "watercourse_crossing", "plank"],
      locked: false,
      points: rect(
        centerX - plankHalfW,
        centerY - halfSpanY,
        centerX + plankHalfW,
        centerY + halfSpanY
      ),
      compoundId,
      compoundLabel: label,
      partRole: "floor",
    },
    {
      id: `ter_gen_${idIdx}_2`,
      label: `${label} • West Handrail (0.5")`,
      presetId: "low_wall",
      floorZ: 0.5,
      blockingZ: 0.5,
      tags: [
        "cover",
        "blocking",
        "non_standable",
        "footbridge",
        "watercourse_crossing",
      ],
      locked: false,
      points: rect(
        centerX - plankHalfW - railThick,
        centerY - halfSpanY + 0.12,
        centerX - plankHalfW,
        centerY + halfSpanY - 0.12
      ),
      compoundId,
      compoundLabel: label,
      partRole: "cover",
    },
    {
      id: `ter_gen_${idIdx}_3`,
      label: `${label} • East Handrail (0.5")`,
      presetId: "low_wall",
      floorZ: 0.5,
      blockingZ: 0.5,
      tags: [
        "cover",
        "blocking",
        "non_standable",
        "footbridge",
        "watercourse_crossing",
      ],
      compoundId,
      compoundLabel: label,
      locked: false,
      points: rect(
        centerX + plankHalfW,
        centerY - halfSpanY + 0.12,
        centerX + plankHalfW + railThick,
        centerY + halfSpanY - 0.12
      ),
      partRole: "cover",
    },
  ];
}

/**
 * Deterministically generates an edge-to-edge meandering Stream (`Difficult`, `2.2"–3.2"` wide)
 * or Poisoned/Mud River (`Dangerous`, `2.4"–3.4"` wide) on ~52% of `no_mans_land` seeds and ~25%
 * of `decimated_ruins` seeds, entering at `x = 0"` and exiting at `x = W` strictly inside No Man's Land
 * (`y in [dzDepth + 2.5", H - dzDepth - 2.5"]`), broken cleanly by `>= 2` `60mm`-passable `Open`
 * Stone Fords (`2.8"–3.4"` wide) plus an optional `1.4"` Timber Footbridge with `0.5"` side rails.
 */
export function tryBuildMeanderingWatercourse(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number
): boolean {
  if (archetype === "trench_lines") return false;
  const roll = rng();
  const threshold = archetype === "no_mans_land" ? 0.78 : 0.34;
  if (roll >= threshold) return false;

  const W = board.width;
  const H = board.height;
  const yNmlMin = dzDepth + 2.55;
  const yNmlMax = H - dzDepth - 2.55;
  if (yNmlMax - yNmlMin < 8.0) return false;

  const isPoisonedRiver = archetype === "no_mans_land" && rng() < 0.45;
  const compactBoard = W < 44;
  const baseWidth = isPoisonedRiver
    ? compactBoard
      ? 2.42 + rng() * 0.42 // 2.42"..2.84" on 36x36
      : 2.55 + rng() * 0.8 // 2.55"..3.35" on 48x48
    : compactBoard
    ? 2.22 + rng() * 0.48 // 2.22"..2.70" on 36x36
    : 2.4 + rng() * 0.75; // 2.40"..3.15" on 48x48
  const baseHalfW = baseWidth * 0.5;
  const fordWidth = 2.95 + rng() * 0.4; // 2.95" .. 3.35" (inside 2.8"-3.4" for 60mm Saints!)
  const includeFootbridge = rng() < 0.68;

  const waterPresetId = isPoisonedRiver ? "dangerous" : "difficult";
  const waterPartRole: TerrainPiece["partRole"] = isPoisonedRiver
    ? "hazard"
    : "difficult";
  const waterTags = isPoisonedRiver
    ? ["dangerous", "difficult", "dangerous_gas", "gas", "watercourse", "river"]
    : ["difficult", "watercourse", "stream"];
  const waterTitle = isPoisonedRiver ? "Poisoned Mud River" : "Meandering Stream";

  const isWaterGroupClean = (
    groups: readonly TerrainPiece[][],
    extraMinGap = 0.55
  ): boolean => {
    const flat = groups.flat();
    const flatBBoxes = flat.map((p) => computePointsBBox(p.points));
    for (let i = 0; i < flat.length; i++) {
      const p = flat[i];
      const bb = flatBBoxes[i];
      const isEdgeTouch = p.tags.includes("watercourse");
      const isFootbridge = p.tags.includes("footbridge");
      const minYBound = isFootbridge ? dzDepth + 2.05 : dzDepth + 2.5 - 1e-2;
      const maxYBound = isFootbridge
        ? H - dzDepth - 2.05
        : H - dzDepth - 2.5 + 1e-2;
      if (bb.minY < minYBound || bb.maxY > maxYBound) {
        return false;
      }
      if (isEdgeTouch) {
        if (bb.minX < -1e-2 || bb.maxX > W + 1e-2) return false;
      } else if (bb.minX < 1.55 || bb.maxX > W - 1.55) {
        return false;
      }
    }
    // Zero overlap among proposed groups
    const groupEntries = groups.map((g) =>
      g.map((p) => ({ p, bb: computePointsBBox(p.points) }))
    );
    for (let i = 0; i < groupEntries.length; i++) {
      for (let j = i + 1; j < groupEntries.length; j++) {
        for (const a of groupEntries[i]) {
          for (const b of groupEntries[j]) {
            if (polygonsInteriorOverlap(a.p.points, b.p.points, a.bb, b.bb)) {
              return false;
            }
          }
        }
      }
    }
    // Check against existing Objective envelopes (including >= 1.85" Objective ground entrance buffer for dangerous Poisoned Rivers!)
    for (const ex of ctx.envelopes) {
      if (isPoisonedRiver && ex.objectiveGroundEntranceIndices.length > 0) {
        for (const eIdx of ex.objectiveGroundEntranceIndices) {
          const entPart = ex.parts[eIdx];
          const entBB = ex.partBBoxes[eIdx];
          for (let i = 0; i < flat.length; i++) {
            const p = flat[i];
            if (!p.tags.includes("dangerous")) continue;
            const bb = flatBBoxes[i];
            if (!bboxesOverlap(bb, entBB, 1.9)) continue;
            if (isPolygonGapBelow(p.points, entPart.points, 1.85, bb, entBB)) {
              return false;
            }
          }
        }
      }
      for (let i = 0; i < flat.length; i++) {
        const p = flat[i];
        const bb = flatBBoxes[i];
        if (!bboxesOverlap(bb, ex.bbox, extraMinGap + 0.02)) continue;
        for (let ei = 0; ei < ex.parts.length; ei++) {
          if (
            isPolygonGapBelow(
              p.points,
              ex.parts[ei].points,
              extraMinGap,
              bb,
              ex.partBBoxes[ei]
            )
          ) {
            return false;
          }
        }
      }
    }
    return true;
  };

  const makeHalfWidths = (count: number, seedPhase: number): number[] => {
    const arr: number[] = [];
    for (let i = 0; i <= count; i++) {
      const ripple = 1.0 + 0.09 * Math.sin(seedPhase + i * 1.7);
      arr.push(roundCoord(baseHalfW * ripple));
    }
    return arr;
  };

  if (symmetry === "rotational_180") {
    // 180°-symmetric bifurcated island-fork watercourse around central Objective 3:
    // West Reach (x=0..xFord0) + East Reach (180° mirror, x=W-xFord0..W),
    // West Stone Ford (2.9"-3.4" Open) + East Stone Ford (180° mirror),
    // South Bend Channel (South of obj_3, optionally split by Timber Footbridge) + North Bend (180° mirror)!
    const phase = rng() * Math.PI * 2;
    const pHash = Math.abs(Math.floor(phase * 1000));
    const rotateArr = <T,>(arr: readonly T[], shift: number): T[] => {
      const k = ((shift % arr.length) + arr.length) % arr.length;
      return [...arr.slice(k), ...arr.slice(0, k)];
    };
    const edgeYOffsets = rotateArr([0.0, -0.9, 0.9, -1.5, 1.5], pHash);
    const bendYCandidates = rotateArr(
      H >= 44
        ? [dzDepth + 4.8, dzDepth + 5.8, dzDepth + 4.1]
        : [dzDepth + 4.7, dzDepth + 5.2, dzDepth + 4.35],
      pHash >> 2
    );
    const fordStartCandidates = rotateArr(
      W >= 44 ? [13.2, 14.2, 12.2] : [10.4, 10.9, 9.8],
      pHash >> 4
    );

    for (const bendY of bendYCandidates) {
      for (const xFord0 of fordStartCandidates) {
        for (const edgeOff of edgeYOffsets) {
          const savedSeq = ctx.seq;
          const yEntry = H * 0.5 + edgeOff;
          // Keep West reach near equator y ~ H*0.5 between obj_1 & obj_4, curving smoothly at u^3 into the x=[10.5..13.8] ford corridor!
          const yFordW = H * 0.5 - 1.35 + edgeOff * 0.25;
          const xFord1 = roundCoord(xFord0 + fordWidth);
          const seam = 0.08;

          // 1. West Outer Water Reach (x = 0 .. xFord0)
          const evalWestY = (x: number): number => {
            const u = x / Math.max(1, xFord0);
            const curve = u * u * u;
            return (
              yEntry * (1 - curve) +
              yFordW * curve +
              0.28 * Math.sin(u * Math.PI + phase)
            );
          };
          const westCenter = samplePolylineSlice(evalWestY, 0, xFord0, 5);
          const westPoly = buildChannelRibbonPolygon(
            westCenter,
            makeHalfWidths(5, phase),
            yNmlMin,
            yNmlMax,
            true,
            null
          );
          if (!westPoly) {
            ctx.seq = savedSeq;
            continue;
          }
          const westWater: TerrainPiece = {
            id: `ter_gen_${++ctx.seq}_water_w`,
            label: `${waterTitle} Reach A`,
            presetId: waterPresetId,
            floorZ: 0,
            blockingZ: 0,
            tags: [...waterTags],
            locked: false,
            points: westPoly,
            partRole: waterPartRole,
          };
          const eastWater = mirror180Pieces(ctx, [westWater], board, "B")[0];

          // 2. West & East 60mm-Passable Open Stone Fords
          const fordS = buildStoneFordPiece(
            ctx,
            roundCoord(xFord0 + seam),
            roundCoord(xFord1 - seam),
            (evalWestY(xFord0) + bendY) * 0.5,
            (evalWestY(xFord0) + bendY) * 0.5,
            baseHalfW,
            yNmlMin,
            yNmlMax,
            "Stone River Ford A"
          );
          if (!fordS) {
            ctx.seq = savedSeq;
            continue;
          }
          const fordN = mirror180Pieces(ctx, [fordS], board, "B")[0];

          // 3. South Bend Channel (x = xFord1 .. W - xFord1) + 180° North Bend Channel
          const xBendEnd = roundCoord(W - xFord1);
          if (xBendEnd - xFord1 < 3.4) {
            ctx.seq = savedSeq;
            continue;
          }
          const evalBendY = (x: number): number => {
            const u = (x - xFord1) / Math.max(1, xBendEnd - xFord1);
            return bendY - 0.35 * Math.sin(u * Math.PI);
          };

          const groups: TerrainPiece[][] = [
            [westWater],
            [eastWater],
            [fordS],
            [fordN],
          ];

          if (includeFootbridge && xBendEnd - xFord1 >= 6.4) {
            const midX = roundCoord(W * 0.5);
            const fbHalfGap = 0.98;
            const bendLeftPts = samplePolylineSlice(
              evalBendY,
              xFord1,
              roundCoord(midX - fbHalfGap),
              3
            );
            const bendRightPts = samplePolylineSlice(
              evalBendY,
              roundCoord(midX + fbHalfGap),
              xBendEnd,
              3
            );
            const polyL = buildChannelRibbonPolygon(
              bendLeftPts,
              makeHalfWidths(3, phase + 1.1),
              yNmlMin,
              yNmlMax,
              false,
              null
            );
            const polyR = buildChannelRibbonPolygon(
              bendRightPts,
              makeHalfWidths(3, phase + 2.2),
              yNmlMin,
              yNmlMax,
              false,
              null
            );
            if (!polyL || !polyR) {
              ctx.seq = savedSeq;
              continue;
            }
            const bendWaterL: TerrainPiece = {
              id: `ter_gen_${++ctx.seq}_water_bl`,
              label: `${waterTitle} Bend West A`,
              presetId: waterPresetId,
              floorZ: 0,
              blockingZ: 0,
              tags: [...waterTags],
              locked: false,
              points: polyL,
              partRole: waterPartRole,
            };
            const bendWaterR: TerrainPiece = {
              id: `ter_gen_${++ctx.seq}_water_br`,
              label: `${waterTitle} Bend East A`,
              presetId: waterPresetId,
              floorZ: 0,
              blockingZ: 0,
              tags: [...waterTags],
              locked: false,
              points: polyR,
              partRole: waterPartRole,
            };
            const fbS = buildTimberFootbridgePieces(
              ctx,
              midX,
              roundCoord(evalBendY(midX)),
              baseHalfW,
              "Timber Footbridge A"
            );
            groups.push(
              [bendWaterL],
              mirror180Pieces(ctx, [bendWaterL], board, "B"),
              [bendWaterR],
              mirror180Pieces(ctx, [bendWaterR], board, "B"),
              fbS,
              mirror180Pieces(ctx, fbS, board, "B")
            );
          } else {
            const bendPts = samplePolylineSlice(evalBendY, xFord1, xBendEnd, 5);
            const bendPoly = buildChannelRibbonPolygon(
              bendPts,
              makeHalfWidths(5, phase + 1.3),
              yNmlMin,
              yNmlMax,
              false,
              null
            );
            if (!bendPoly) {
              ctx.seq = savedSeq;
              continue;
            }
            const bendWaterS: TerrainPiece = {
              id: `ter_gen_${++ctx.seq}_water_bs`,
              label: `${waterTitle} Oxbow A`,
              presetId: waterPresetId,
              floorZ: 0,
              blockingZ: 0,
              tags: [...waterTags],
              locked: false,
              points: bendPoly,
              partRole: waterPartRole,
            };
            groups.push(
              [bendWaterS],
              mirror180Pieces(ctx, [bendWaterS], board, "B")
            );
          }

          if (!isWaterGroupClean(groups, 0.55)) {
            ctx.seq = savedSeq;
            continue;
          }

          for (const g of groups) {
            registerPlacedGroup(ctx, g);
          }
          return true;
        }
      }
    }

    return false;
  }

  // `quasi_symmetric` & `asymmetric`: Single continuous meandering West-to-East channel
  // broken into 3 water polygons by 2 wide 60mm Stone Fords (+ optional 1.4" Timber Footbridge)!
  const curveSouthFirst = rng() < 0.5;
  const bendOffsets = curveSouthFirst
    ? [
        dzDepth + 4.7,
        H - dzDepth - 4.7,
        dzDepth + 4.1,
        H - dzDepth - 4.1,
        dzDepth + 5.3,
      ]
    : [
        H - dzDepth - 4.7,
        dzDepth + 4.7,
        H - dzDepth - 4.1,
        dzDepth + 4.1,
        H - dzDepth - 5.3,
      ];
  const phase = rng() * Math.PI * 2;
  const westEdgeY = H * 0.5 + (rng() - 0.5) * 1.8;
  const eastEdgeY = H * 0.5 + (rng() - 0.5) * 1.8;
  const xFordW0 = roundCoord(W * (0.285 + rng() * 0.03));
  const xFordW1 = roundCoord(xFordW0 + fordWidth);
  const xFordE1 = roundCoord(W * (0.715 - rng() * 0.03));
  const xFordE0 = roundCoord(xFordE1 - fordWidth);

  for (const apexY of bendOffsets) {
    const savedSeq = ctx.seq;
    const evalY = (x: number): number => {
      const u = x / W;
      // Raised sin^4 central arch keeps outer flanks near y ~ H*0.5 (cleanly between SW/NW and SE/NE Objective Ruins)
      // while bending deeply past central Objective 3 in the middle third of the board!
      const s = Math.sin(u * Math.PI);
      const arch = s * s * s * s;
      const linearEnds = westEdgeY * (1 - u) + eastEdgeY * u;
      return (
        linearEnds * (1 - arch) +
        apexY * arch +
        0.28 * Math.sin(u * Math.PI * 3 + phase)
      );
    };

    const seam = 0.08;
    const w1Pts = samplePolylineSlice(evalY, 0, xFordW0, 4);
    const w3Pts = samplePolylineSlice(evalY, xFordE1, W, 4);
    const poly1 = buildChannelRibbonPolygon(
      w1Pts,
      makeHalfWidths(4, phase),
      yNmlMin,
      yNmlMax,
      true,
      null
    );
    const poly3 = buildChannelRibbonPolygon(
      w3Pts,
      makeHalfWidths(4, phase + 2.4),
      yNmlMin,
      yNmlMax,
      false,
      W
    );
    if (!poly1 || !poly3) {
      ctx.seq = savedSeq;
      continue;
    }

    const water1: TerrainPiece = {
      id: `ter_gen_${++ctx.seq}_water_1`,
      label: `${waterTitle} West Reach`,
      presetId: waterPresetId,
      floorZ: 0,
      blockingZ: 0,
      tags: [...waterTags],
      locked: false,
      points: poly1,
      partRole: waterPartRole,
    };
    const water3: TerrainPiece = {
      id: `ter_gen_${++ctx.seq}_water_3`,
      label: `${waterTitle} East Reach`,
      presetId: waterPresetId,
      floorZ: 0,
      blockingZ: 0,
      tags: [...waterTags],
      locked: false,
      points: poly3,
      partRole: waterPartRole,
    };

    const ford1 = buildStoneFordPiece(
      ctx,
      roundCoord(xFordW0 + seam),
      roundCoord(xFordW1 - seam),
      evalY(xFordW0),
      evalY(xFordW1),
      baseHalfW,
      yNmlMin,
      yNmlMax,
      "West Stone Ford"
    );
    const ford2 = buildStoneFordPiece(
      ctx,
      roundCoord(xFordE0 + seam),
      roundCoord(xFordE1 - seam),
      evalY(xFordE0),
      evalY(xFordE1),
      baseHalfW,
      yNmlMin,
      yNmlMax,
      "East Stone Ford"
    );
    if (!ford1 || !ford2) {
      ctx.seq = savedSeq;
      continue;
    }

    const groups: TerrainPiece[][] = [[water1], [ford1], [ford2], [water3]];

    if (includeFootbridge && xFordE0 - xFordW1 >= 6.2) {
      const midX = roundCoord((xFordW1 + xFordE0) * 0.5);
      const fbHalfGap = 0.98;
      const midLPts = samplePolylineSlice(
        evalY,
        xFordW1,
        roundCoord(midX - fbHalfGap),
        3
      );
      const midRPts = samplePolylineSlice(
        evalY,
        roundCoord(midX + fbHalfGap),
        xFordE0,
        3
      );
      const polyML = buildChannelRibbonPolygon(
        midLPts,
        makeHalfWidths(3, phase + 1.1),
        yNmlMin,
        yNmlMax,
        false,
        null
      );
      const polyMR = buildChannelRibbonPolygon(
        midRPts,
        makeHalfWidths(3, phase + 1.8),
        yNmlMin,
        yNmlMax,
        false,
        null
      );
      if (!polyML || !polyMR) {
        ctx.seq = savedSeq;
        continue;
      }
      groups.push(
        [
          {
            id: `ter_gen_${++ctx.seq}_water_2a`,
            label: `${waterTitle} Center-West Reach`,
            presetId: waterPresetId,
            floorZ: 0,
            blockingZ: 0,
            tags: [...waterTags],
            locked: false,
            points: polyML,
            partRole: waterPartRole,
          },
        ],
        [
          {
            id: `ter_gen_${++ctx.seq}_water_2b`,
            label: `${waterTitle} Center-East Reach`,
            presetId: waterPresetId,
            floorZ: 0,
            blockingZ: 0,
            tags: [...waterTags],
            locked: false,
            points: polyMR,
            partRole: waterPartRole,
          },
        ],
        buildTimberFootbridgePieces(
          ctx,
          midX,
          roundCoord(evalY(midX)),
          baseHalfW,
          "Timber Footbridge"
        )
      );
    } else {
      const w2Pts = samplePolylineSlice(evalY, xFordW1, xFordE0, 5);
      const poly2 = buildChannelRibbonPolygon(
        w2Pts,
        makeHalfWidths(5, phase + 1.2),
        yNmlMin,
        yNmlMax,
        false,
        null
      );
      if (!poly2) {
        ctx.seq = savedSeq;
        continue;
      }
      groups.push([
        {
          id: `ter_gen_${++ctx.seq}_water_2`,
          label: `${waterTitle} Center Reach`,
          presetId: waterPresetId,
          floorZ: 0,
          blockingZ: 0,
          tags: [...waterTags],
          locked: false,
          points: poly2,
          partRole: waterPartRole,
        },
      ]);
    }

    if (!isWaterGroupClean(groups, 0.55)) {
      ctx.seq = savedSeq;
      continue;
    }

    for (const g of groups) {
      registerPlacedGroup(ctx, g);
    }
    return true;
  }

  return false;
}

/* ============================================================================
 * 4. "Nature Abhors a Vacuum" Satellite Clumping & Infantry Squeeze Shortcuts
 * ========================================================================== */

interface SatelliteAnchorTarget {
  anchorGroupId: string;
  anchorParts: TerrainPiece[];
  pt: Point2D;
  outDir: Point2D;
  kind: "ruin_corner" | "landmark_hull" | "bridgehead_ford" | "hill_approach";
}

function collectSatelliteAnchors(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  symmetry: MatchSymmetryMode
): SatelliteAnchorTarget[] {
  const anchors: SatelliteAnchorTarget[] = [];
  const breachAndDoorPolys = ctx.terrain
    .filter(
      (p) =>
        p.partRole === "breach" ||
        p.partRole === "doorway" ||
        p.partRole === "ladder" ||
        p.tags.includes("aperture_breach_both") ||
        p.tags.includes("ladder")
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));
  const yLimit =
    symmetry === "asymmetric" ? board.height - 2.6 : board.height * 0.5 + 0.8;

  for (const env of ctx.envelopes) {
    if (env.isBridge || env.isTrench) continue;
    const c = polygonCentroid(env.hull);
    if (c.y > yLimit) continue;

    const isFord = env.parts.some(
      (p) => p.tags.includes("ford") || p.tags.includes("footbridge")
    );
    const isHill = env.parts.some((p) => p.tags.includes("raised_ground"));
    const isLandmark = env.parts.some((p) => p.tags.includes("landmark"));

    if (env.isBuildingOrObjective) {
      // Sample solid wall vertices away from breaches/doors/ladders
      const wallParts = env.parts.filter((p) => p.partRole === "wall");
      for (const wp of wallParts) {
        for (const v of wp.points) {
          const dx = v.x - c.x;
          const dy = v.y - c.y;
          const len = Math.hypot(dx, dy);
          if (len < 1.2) continue;
          const nearEntry = breachAndDoorPolys.some(
            ({ piece: bp, bb }) =>
              v.x >= bb.minX - 1.36 &&
              v.x <= bb.maxX + 1.36 &&
              v.y >= bb.minY - 1.36 &&
              v.y <= bb.maxY + 1.36 &&
              distanceToPolygonEdges(v, bp.points) < 1.35
          );
          if (nearEntry) continue;
          anchors.push({
            anchorGroupId: env.groupId,
            anchorParts: env.parts,
            pt: v,
            outDir: { x: dx / len, y: dy / len },
            kind: "ruin_corner",
          });
        }
      }
    } else if (isFord) {
      // Flank bridgehead positions East/West of the North-South ford roadway
      for (const sideSign of [-1, 1]) {
        const edgeX = sideSign < 0 ? env.bbox.minX : env.bbox.maxX;
        for (const ySign of [-1, 1]) {
          const edgeY = ySign < 0 ? env.bbox.minY : env.bbox.maxY;
          anchors.push({
            anchorGroupId: env.groupId,
            anchorParts: env.parts,
            pt: { x: edgeX, y: edgeY },
            outDir: { x: sideSign * 0.78, y: ySign * 0.62 },
            kind: "bridgehead_ford",
          });
        }
      }
    } else if (isHill || isLandmark) {
      for (let i = 0; i < env.hull.length; i += Math.max(1, Math.floor(env.hull.length / 4))) {
        const v = env.hull[i];
        const dx = v.x - c.x;
        const dy = v.y - c.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.6) continue;
        anchors.push({
          anchorGroupId: env.groupId,
          anchorParts: env.parts,
          pt: v,
          outDir: { x: dx / len, y: dy / len },
          kind: isHill ? "hill_approach" : "landmark_hull",
        });
      }
    }
  }

  return anchors;
}

function measureMinGapBetweenGroups(
  partsA: readonly TerrainPiece[],
  partsB: readonly TerrainPiece[],
  maxRelevantGap = 12.0
): number {
  let best = Number.POSITIVE_INFINITY;
  const boxesA = partsA.map((p) => computePointsBBox(p.points));
  const boxesB = partsB.map((p) => computePointsBBox(p.points));
  for (let i = 0; i < partsA.length; i++) {
    const bbA = boxesA[i];
    for (let j = 0; j < partsB.length; j++) {
      const bbB = boxesB[j];
      const lowerBound = bboxGap(bbA, bbB);
      if (lowerBound >= best || lowerBound > maxRelevantGap) continue;
      const g = minPolygonGap(partsA[i].points, partsB[j].points, bbA, bbB);
      if (g < best) {
        best = g;
        if (best <= 0) return 0;
      }
    }
  }
  return best;
}

/**
 * Anchors tactical satellites (`0.5"–1.8"` off ruin corners, tank hulls, ford bridgeheads,
 * and hill approaches) so 55–65% of small linear cover & difficult scatter clumps naturally
 * around macro features rather than floating in uniform empty-space Poisson voids.
 */
export function placeTacticalSatelliteClusters(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  request: {
    prefabPool: readonly string[];
    targetGroups: number;
  }
): number {
  if (request.targetGroups <= 0) return 0;
  const anchors = shuffleInPlace(
    collectSatelliteAnchors(ctx, board, symmetry),
    rng
  );
  if (anchors.length === 0) return 0;

  const breachPolys = ctx.terrain
    .filter(
      (p) =>
        p.partRole === "breach" ||
        p.tags.includes("aperture_breach_both") ||
        p.tags.includes("ford")
    )
    .map((p) => ({ piece: p, bb: computePointsBBox(p.points) }));

  const solidEnvelopes = ctx.envelopes.filter((ex) => ex.isSolid60mmBlocker);

  const usedAnchorCenters: Point2D[] = [];
  let placedGroups = 0;

  for (const anchor of anchors.slice(0, Math.min(12, request.targetGroups * 4 + 4))) {
    if (placedGroups >= request.targetGroups) break;
    if (usedAnchorCenters.some((u) => distance2D(u, anchor.pt) < 3.4)) {
      continue;
    }

    const prefabId =
      request.prefabPool[Math.floor(rng() * request.prefabPool.length)];
    const northPrefabId =
      request.prefabPool[Math.floor(rng() * request.prefabPool.length)];
    const baseTangentDeg =
      (Math.atan2(anchor.outDir.x, anchor.outDir.y) * 180) / Math.PI;
    const rotDeg = normalizeDegrees(
      Math.round((baseTangentDeg + (rng() < 0.5 ? 75 : -75)) / 15) * 15
    );

    // Bimodal Gap Rule: probe radial distances so actual polygon-to-anchor gap lands cleanly
    // in the intentional 1.60"-2.20" infantry shortcut alley band (zero 0.25"-1.2" dead cracks!)
    for (const distOut of [2.15, 2.55, 2.95]) {
      const candCenter = {
        x: roundCoord(anchor.pt.x + anchor.outDir.x * distOut),
        y: roundCoord(anchor.pt.y + anchor.outDir.y * distOut),
      };
      if (
        candCenter.x < 2.6 ||
        candCenter.x > board.width - 2.6 ||
        candCenter.y < 2.4 ||
        candCenter.y >
          (symmetry === "asymmetric"
            ? board.height - 2.4
            : board.height * 0.5 - 1.05) ||
        (isDirectionalPrefabId(prefabId) &&
          Math.abs(candCenter.y - board.height * 0.5) < 1.0)
      ) {
        continue;
      }

      const southRot = clampDirectionalPrefabWorldYaw(
        prefabId,
        candCenter,
        rotDeg,
        board
      );
      const savedSeq = ctx.seq;
      const southPieces = buildPrefabPieces(ctx, prefabId, {
        center: candCenter,
        rotDeg: southRot,
        extraTags: ["tactical_satellite"],
        rng,
      });

      const gapToAnchor = measureMinGapBetweenGroups(
        southPieces,
        anchor.anchorParts,
        2.25
      );
      if (gapToAnchor < 1.55 || gapToAnchor > 2.2) {
        ctx.seq = savedSeq;
        continue;
      }

      // Never block a 60mm breach mouth or Stone Ford roadway with a >1.0" barrier!
      const isTallBarrier = southPieces.some(
        (p) =>
          p.tags.includes("impassable") ||
          (isNonStandableBarrierPiece(p) && p.blockingZ > 1.05)
      );
      if (isTallBarrier) {
        const southBB = computePointsBBox(southPieces.flatMap((p) => p.points));
        const blocksBreachOrFord = breachPolys.some(
          (bp) =>
            bboxesOverlap(southBB, bp.bb, 2.6) &&
            southPieces.some((sp) =>
              isPolygonGapBelow(sp.points, bp.piece.points, 2.55)
            )
        );
        if (blocksBreachOrFord) {
          ctx.seq = savedSeq;
          continue;
        }
        // Keep >= 2.45" from any OTHER non-anchor solid blocker so 60mm advance lanes stay open!
        const chokesOtherBlocker = solidEnvelopes.some((ex) => {
          if (ex.groupId === anchor.anchorGroupId) return false;
          if (!bboxesOverlap(southBB, ex.bbox, 2.46)) return false;
          return measureMinGapBetweenGroups(southPieces, ex.parts, 2.46) < 2.45;
        });
        if (chokesOtherBlocker) {
          ctx.seq = savedSeq;
          continue;
        }
      }

      if (
        !areCandidatePiecesValidAgainstEnvelopes(
          ctx.envelopes,
          southPieces,
          board,
          dzDepth,
          {
            buildingBufferInches: 0.5,
            scatterBufferInches: 0.42,
            allowTightBuildingSatellite: true,
          }
        )
      ) {
        ctx.seq = savedSeq;
        continue;
      }

      if (symmetry === "asymmetric") {
        registerPlacedGroup(ctx, southPieces);
        usedAnchorCenters.push(anchor.pt);
        placedGroups += 1;
        break;
      }

      let northPieces: TerrainPiece[];
      if (symmetry === "rotational_180") {
        northPieces = mirror180Pieces(ctx, southPieces, board, "B");
      } else {
        const northCenter = {
          x: roundCoord(board.width - candCenter.x),
          y: roundCoord(board.height - candCenter.y),
        };
        const northRot = clampDirectionalPrefabWorldYaw(
          northPrefabId,
          northCenter,
          normalizeDegrees(southRot + 180),
          board
        );
        northPieces = buildPrefabPieces(ctx, northPrefabId, {
          center: northCenter,
          rotDeg: northRot,
          extraTags: ["tactical_satellite"],
          rng,
        });
      }

      const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup(southPieces)];
      if (
        !areCandidatePiecesValidAgainstEnvelopes(
          tempEnv,
          northPieces,
          board,
          dzDepth,
          {
            buildingBufferInches: 0.5,
            scatterBufferInches: 0.42,
            allowTightBuildingSatellite: true,
          }
        )
      ) {
        ctx.seq = savedSeq;
        continue;
      }

      registerPlacedGroup(ctx, southPieces);
      registerPlacedGroup(ctx, northPieces);
      usedAnchorCenters.push(anchor.pt);
      placedGroups += 1;
      break;
    }
  }

  return placedGroups;
}

/**
 * Intentionally places 1–2 secondary flank/alley Infantry Squeeze Shortcuts with
 * `0.85"–1.10"` (`22–28mm`) polygon-to-polygon clearance off an adjacent ruin solid wall
 * so `25–32mm` infantry can squeeze through (`>= 50%` base rule, v1.1 p. 19) where `60mm`
 * monsters cannot, while keeping primary `>= 2.6"` `60mm` advance corridors open.
 */
export function placeInfantrySqueezeShortcuts(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  maxShortcuts = 1
): number {
  const ruinCorners = shuffleInPlace(
    collectSatelliteAnchors(ctx, board, symmetry).filter(
      (a) =>
        a.kind === "ruin_corner" &&
        // Never pinch the outer 2.7" West/East 60mm flank corridors!
        a.pt.x >= 5.2 &&
        a.pt.x <= board.width - 5.2
    ),
    rng
  );
  if (ruinCorners.length === 0) return 0;

  const squeezePrefabs = [
    "desecrated_shrine",
    "cover_supply_strongpoint",
    "ruined_stone_wall",
  ];
  const breachPolys = ctx.terrain
    .filter(
      (p) =>
        p.partRole === "breach" ||
        p.partRole === "doorway" ||
        p.tags.includes("aperture_breach_both") ||
        p.tags.includes("ford")
    )
    .map((p) => ({ piece: p, bb: computePointsBBox(p.points) }));

  let placedShortcuts = 0;

  for (const anchor of ruinCorners.slice(0, 7)) {
    if (placedShortcuts >= maxShortcuts) break;
    const pid = squeezePrefabs[Math.floor(rng() * squeezePrefabs.length)];
    const rotChoices = [0, 90];

    for (const distOut of [2.45, 2.8, 3.15]) {
      if (placedShortcuts >= maxShortcuts) break;
      const candCenter = {
        x: roundCoord(anchor.pt.x + anchor.outDir.x * distOut),
        y: roundCoord(anchor.pt.y + anchor.outDir.y * distOut),
      };
      if (
        candCenter.x < 5.0 ||
        candCenter.x > board.width - 5.0 ||
        candCenter.y < 3.0 ||
        candCenter.y >
          (symmetry === "asymmetric"
            ? board.height - 3.0
            : board.height * 0.5 - 1.05) ||
        (isDirectionalPrefabId(pid) &&
          Math.abs(candCenter.y - board.height * 0.5) < 1.0)
      ) {
        continue;
      }

      for (const rawRotDeg of rotChoices) {
        const southRot = clampDirectionalPrefabWorldYaw(
          pid,
          candCenter,
          rawRotDeg,
          board
        );
        const savedSeq = ctx.seq;
        const southPieces = buildPrefabPieces(ctx, pid, {
          center: candCenter,
          rotDeg: southRot,
          extraTags: ["infantry_squeeze_pillar", "tactical_satellite"],
          rng,
        });

        // Bimodal Gap Rule: intentional 1.60"-2.15" infantry shortcut alley (25mm-40mm passable, 60mm blocked, 0 dead cracks!)
        const anchorSolidWalls = anchor.anchorParts.filter(
          (p) => p.partRole === "wall" || p.tags.includes("impassable")
        );
        const gapToSolidWall = measureMinGapBetweenGroups(
          southPieces,
          anchorSolidWalls,
          2.2
        );
        if (gapToSolidWall < 1.6 || gapToSolidWall > 2.15) {
          ctx.seq = savedSeq;
          continue;
        }
        const gapToAnyAnchorPart = measureMinGapBetweenGroups(
          southPieces,
          anchor.anchorParts,
          1.62
        );
        if (gapToAnyAnchorPart < 1.55) {
          ctx.seq = savedSeq;
          continue;
        }

        const southBB = computePointsBBox(southPieces.flatMap((p) => p.points));
        const blocksEntry = breachPolys.some(
          (bp) =>
            bboxesOverlap(southBB, bp.bb, 2.6) &&
            southPieces.some((sp) =>
              isPolygonGapBelow(sp.points, bp.piece.points, 2.55)
            )
        );
        if (blocksEntry) {
          ctx.seq = savedSeq;
          continue;
        }

        // Must stay >= 2.6" clear of all OTHER structures so the main 60mm advance lane outside the pillar stays wide open!
        const chokesOtherStructure = ctx.envelopes.some((ex) => {
          if (ex.groupId === anchor.anchorGroupId) return false;
          if (!bboxesOverlap(southBB, ex.bbox, 2.62)) return false;
          return measureMinGapBetweenGroups(southPieces, ex.parts, 2.62) < 2.6;
        });
        if (chokesOtherStructure) {
          ctx.seq = savedSeq;
          continue;
        }

        if (
          !areCandidatePiecesValidAgainstEnvelopes(
            ctx.envelopes,
            southPieces,
            board,
            dzDepth,
            {
              buildingBufferInches: 0.84,
              scatterBufferInches: 0.84,
              allowTightBuildingSatellite: true,
            }
          )
        ) {
          ctx.seq = savedSeq;
          continue;
        }

        if (symmetry === "asymmetric") {
          registerPlacedGroup(ctx, southPieces);
          placedShortcuts += 1;
          break;
        }

        const northCenter = {
          x: roundCoord(board.width - candCenter.x),
          y: roundCoord(board.height - candCenter.y),
        };
        const northPieces =
          symmetry === "rotational_180"
            ? mirror180Pieces(ctx, southPieces, board, "B")
            : buildPrefabPieces(ctx, pid, {
                center: northCenter,
                rotDeg: clampDirectionalPrefabWorldYaw(
                  pid,
                  northCenter,
                  normalizeDegrees(southRot + 180),
                  board
                ),
                extraTags: ["infantry_squeeze_pillar", "tactical_satellite"],
                rng,
              });

        const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup(southPieces)];
        if (
          !areCandidatePiecesValidAgainstEnvelopes(
            tempEnv,
            northPieces,
            board,
            dzDepth,
            {
              buildingBufferInches: 0.84,
              scatterBufferInches: 0.84,
              allowTightBuildingSatellite: true,
            }
          )
        ) {
          ctx.seq = savedSeq;
          continue;
        }

        registerPlacedGroup(ctx, southPieces);
        registerPlacedGroup(ctx, northPieces);
        placedShortcuts += 1;
        break;
      }
    }
  }

  return placedShortcuts;
}
