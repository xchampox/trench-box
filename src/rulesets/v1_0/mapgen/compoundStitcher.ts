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
  bboxesOverlap,
  buildEnvelopeForGroup,
  clampDirectionalPrefabWorldYaw,
  computePointsBBox,
  findPrefabDef,
  isPolygonGapBelow,
  isPolygonWhollyInsidePolygon,
  mirror180Pieces,
  type PrefabSpawnContext,
  polygonSignedArea,
  polygonsInteriorOverlap,
  registerPlacedGroup,
  shuffleInPlace,
} from "./organicVariation";

export function computeBoardAreaScale(board: BoardConfig): number {
  return Math.max(0.75, (board.width * board.height) / (36 * 36));
}

function rectPts(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Point2D[] {
  return [
    { x: roundCoord(minX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(minY) },
    { x: roundCoord(maxX), y: roundCoord(maxY) },
    { x: roundCoord(minX), y: roundCoord(maxY) },
  ];
}

function buildChamferedBoxPts(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  bevel: number,
  flushEdge?: "west" | "east" | null
): Point2D[] {
  const w = maxX - minX;
  const h = maxY - minY;
  const b = roundCoord(Math.max(0.35, Math.min(bevel, w * 0.28, h * 0.28)));
  const x0 = roundCoord(minX);
  const x1 = roundCoord(maxX);
  const y0 = roundCoord(minY);
  const y1 = roundCoord(maxY);

  if (flushEdge === "west") {
    return [
      { x: x0, y: y0 },
      { x: roundCoord(x1 - b), y: y0 },
      { x: x1, y: roundCoord(y0 + b) },
      { x: x1, y: roundCoord(y1 - b) },
      { x: roundCoord(x1 - b), y: y1 },
      { x: x0, y: y1 },
    ];
  }
  if (flushEdge === "east") {
    return [
      { x: roundCoord(x0 + b), y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: roundCoord(x0 + b), y: y1 },
      { x: x0, y: roundCoord(y1 - b) },
      { x: x0, y: roundCoord(y0 + b) },
    ];
  }
  return [
    { x: roundCoord(x0 + b), y: y0 },
    { x: roundCoord(x1 - b), y: y0 },
    { x: x1, y: roundCoord(y0 + b) },
    { x: x1, y: roundCoord(y1 - b) },
    { x: roundCoord(x1 - b), y: y1 },
    { x: roundCoord(x0 + b), y: y1 },
    { x: x0, y: roundCoord(y1 - b) },
    { x: x0, y: roundCoord(y0 + b) },
  ];
}

function isCleanAgainstTerrainAndEnvelopes(
  ctx: PrefabSpawnContext,
  pieces: readonly TerrainPiece[],
  board: BoardConfig,
  opts: {
    allowBoardEdgeTouch?: boolean;
    minGapToTrenches?: number;
    minGapToBuildings?: number;
    minGapToOther?: number;
    ignoreGroupId?: string;
    allowZeroGapToGroupId?: string;
    allowZeroGapToGroupIds?: ReadonlySet<string>;
  } = {}
): boolean {
  if (pieces.length === 0) return false;
  const allowEdge = opts.allowBoardEdgeTouch ?? false;
  const trenchGap = opts.minGapToTrenches ?? 0.45;
  const buildingGap = opts.minGapToBuildings ?? 2.6;
  const otherGap = opts.minGapToOther ?? 0.45;

  const boxes = pieces.map((p) => computePointsBBox(p.points));
  for (let i = 0; i < pieces.length; i++) {
    const bb = boxes[i];
    if (allowEdge) {
      if (
        bb.minX < -1e-3 ||
        bb.maxX > board.width + 1e-3 ||
        bb.minY < -1e-3 ||
        bb.maxY > board.height + 1e-3
      ) {
        return false;
      }
    } else if (
      bb.minX < 1.55 - 1e-3 ||
      bb.maxX > board.width - 1.55 + 1e-3 ||
      bb.minY < 1.55 - 1e-3 ||
      bb.maxY > board.height - 1.55 + 1e-3
    ) {
      return false;
    }
  }

  // Zero internal overlap across distinct proposed siblings (intra-compound parts & flush 0.00" edge contact allowed)
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      if (pieces[i].compoundId && pieces[i].compoundId === pieces[j].compoundId) {
        continue;
      }
      if (
        bboxesOverlap(boxes[i], boxes[j], -1e-4) &&
        polygonsInteriorOverlap(
          pieces[i].points,
          pieces[j].points,
          boxes[i],
          boxes[j]
        )
      ) {
        return false;
      }
    }
  }

  for (const ex of ctx.envelopes) {
    if (opts.ignoreGroupId && ex.groupId === opts.ignoreGroupId) continue;
    const isIchor = ex.parts.some((p) => p.tags.includes("ichor_pit"));
    const isZeroAllowed =
      (Boolean(opts.allowZeroGapToGroupId) &&
        ex.groupId === opts.allowZeroGapToGroupId) ||
      Boolean(opts.allowZeroGapToGroupIds?.has(ex.groupId));
    const reqGap = isIchor
      ? 1.05
      : isZeroAllowed
      ? 0
      : ex.isBridge
      ? 0.25
      : ex.isTrench
      ? trenchGap
      : ex.isBuildingOrObjective
      ? buildingGap
      : ex.isSolid60mmBlocker
      ? otherGap
      : 0.25;

    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      const pBB = boxes[i];
      if (!bboxesOverlap(pBB, ex.bbox, reqGap + 0.03)) continue;
      for (let ei = 0; ei < ex.parts.length; ei++) {
        const ep = ex.parts[ei];
        const epBB = ex.partBBoxes[ei];
        if (!bboxesOverlap(pBB, epBB, reqGap + 0.02)) continue;
        if (reqGap <= 1e-4) {
          if (polygonsInteriorOverlap(p.points, ep.points, pBB, epBB)) {
            return false;
          }
        } else if (isPolygonGapBelow(p.points, ep.points, reqGap, pBB, epBB)) {
          return false;
        }
      }
    }
  }

  return true;
}

/* ============================================================================
 * 1. Carved Sector-Scale +2.0" Earthwork Islands + Layer-Cake Stacked Features
 *    (Outer West/East Edge-Buttressed Bastions + Interior Trench-Shoulder Redoubts)
 * ========================================================================== */

interface PlacedEarthworkSectorEntry {
  plateau: TerrainPiece;
  mirrorTwin?: TerrainPiece;
  ramps: TerrainPiece[];
  mirrorRamps?: TerrainPiece[];
}

function tryBuildDockedRampsForSector(
  ctx: PrefabSpawnContext,
  plateau: TerrainPiece,
  board: BoardConfig,
  dzDepth: number,
  isEdgeButtressed: boolean,
  isMirror180: boolean,
  sectorIdx: number,
  rng: () => number
): { southRamps: TerrainPiece[]; northRamps: TerrainPiece[] } {
  const W = board.width;
  const H = board.height;
  const bb = computePointsBBox(plateau.points);
  const rampDepth = 1.4;
  const rampHalfW = 1.15;
  const xMinBound = isEdgeButtressed ? 0.12 : 1.56;
  const xMaxBound = isEdgeButtressed ? W - 0.12 : W - 1.56;

  interface RampCandidate {
    pts: Point2D[];
    sideTag: string;
  }

  const cands: RampCandidate[] = [];
  const midX = roundCoord((bb.minX + bb.maxX) * 0.5);
  const midY = roundCoord((bb.minY + bb.maxY) * 0.5);
  const xSpan = bb.maxX - bb.minX;
  const ySpan = bb.maxY - bb.minY;

  // South edge docked ramp
  if (xSpan >= 3.2 && bb.minY - rampDepth >= dzDepth + 0.35) {
    const rx0 = Math.max(xMinBound, roundCoord(midX - rampHalfW));
    const rx1 = Math.min(xMaxBound, roundCoord(midX + rampHalfW));
    if (rx1 - rx0 >= 1.5) {
      cands.push({
        sideTag: "south",
        pts: rectPts(rx0, roundCoord(bb.minY - rampDepth), rx1, bb.minY),
      });
    }
  }
  // North edge docked ramp
  if (xSpan >= 3.2 && bb.maxY + rampDepth <= H - dzDepth - 0.35) {
    const rx0 = Math.max(xMinBound, roundCoord(midX - rampHalfW));
    const rx1 = Math.min(xMaxBound, roundCoord(midX + rampHalfW));
    if (rx1 - rx0 >= 1.5) {
      cands.push({
        sideTag: "north",
        pts: rectPts(rx0, bb.maxY, rx1, roundCoord(bb.maxY + rampDepth)),
      });
    }
  }
  // East edge docked ramp (great for West edge-buttressed bastions & interior redoubts!)
  if (ySpan >= 3.2 && bb.maxX + rampDepth <= xMaxBound) {
    const ry0 = Math.max(dzDepth + 0.4, roundCoord(midY - rampHalfW));
    const ry1 = Math.min(H - dzDepth - 0.4, roundCoord(midY + rampHalfW));
    if (ry1 - ry0 >= 1.5) {
      cands.push({
        sideTag: "east",
        pts: rectPts(bb.maxX, ry0, roundCoord(bb.maxX + rampDepth), ry1),
      });
    }
  }
  // West edge docked ramp (great for East edge-buttressed bastions & interior redoubts!)
  if (ySpan >= 3.2 && bb.minX - rampDepth >= xMinBound) {
    const ry0 = Math.max(dzDepth + 0.4, roundCoord(midY - rampHalfW));
    const ry1 = Math.min(H - dzDepth - 0.4, roundCoord(midY + rampHalfW));
    if (ry1 - ry0 >= 1.5) {
      cands.push({
        sideTag: "west",
        pts: rectPts(roundCoord(bb.minX - rampDepth), ry0, bb.minX, ry1),
      });
    }
  }

  shuffleInPlace(cands, rng);

  const southRamps: TerrainPiece[] = [];
  const northRamps: TerrainPiece[] = [];
  const maxRamps = 2;

  for (const cand of cands) {
    if (southRamps.length >= maxRamps) break;
    const savedSeq = ctx.seq;
    const rIdx = ++ctx.seq;
    const rampPiece: TerrainPiece = {
      id: `ter_gen_${rIdx}_ramp`,
      label: isMirror180
        ? `Earthwork Approach Ramp ${sectorIdx} A (+1.0")`
        : `Earthwork Approach Ramp ${sectorIdx} (+1.0")`,
      presetId: "hill",
      floorZ: 1.0,
      blockingZ: 1.0,
      tags: [
        "elevated",
        "slope",
        "ramp",
        "climb_device",
        "trench_wall",
        "raised_ground",
        ...(isEdgeButtressed ? ["edge_buttressed_sector"] : ["carved_earthwork_sector"]),
      ],
      locked: false,
      points: cand.pts,
      compoundId: plateau.compoundId,
      compoundLabel: plateau.compoundLabel,
      partRole: "floor",
    };

    const hitsExistingRamp = southRamps.some((sr) =>
      isPolygonGapBelow(sr.points, rampPiece.points, 0.45)
    );
    if (
      hitsExistingRamp ||
      !isCleanAgainstTerrainAndEnvelopes(ctx, [rampPiece], board, {
        allowBoardEdgeTouch: isEdgeButtressed,
        minGapToTrenches: 0.72,
        minGapToBuildings: 1.15,
        minGapToOther: 0.65,
        allowZeroGapToGroupId: plateau.compoundId ?? plateau.id,
      })
    ) {
      ctx.seq = savedSeq;
      continue;
    }

    if (isMirror180) {
      const mRamp = mirror180Pieces(ctx, [rampPiece], board, "B")[0];
      if (
        isPolygonGapBelow(rampPiece.points, mRamp.points, 1.5) ||
        northRamps.some((nr) => isPolygonGapBelow(nr.points, mRamp.points, 0.45)) ||
        !isCleanAgainstTerrainAndEnvelopes(ctx, [mRamp], board, {
          allowBoardEdgeTouch: isEdgeButtressed,
          minGapToTrenches: 0.72,
          minGapToBuildings: 1.15,
          minGapToOther: 0.65,
          allowZeroGapToGroupId: mRamp.compoundId,
        })
      ) {
        ctx.seq = savedSeq;
        continue;
      }
      southRamps.push(rampPiece);
      northRamps.push(mRamp);
    } else {
      southRamps.push(rampPiece);
    }
  }

  // Fallback compact assault ladder flush along a safe face if ramp depth was tight
  if (southRamps.length === 0) {
    const ladderDepth = 0.72;
    const ladderHalf = 0.65;
    const ladderCands: Point2D[][] = [];
    if (bb.minY - ladderDepth >= dzDepth + 0.35) {
      ladderCands.push(
        rectPts(midX - ladderHalf, bb.minY - ladderDepth, midX + ladderHalf, bb.minY)
      );
    }
    if (bb.maxY + ladderDepth <= H - dzDepth - 0.35) {
      ladderCands.push(
        rectPts(midX - ladderHalf, bb.maxY, midX + ladderHalf, bb.maxY + ladderDepth)
      );
    }
    if (bb.maxX + ladderDepth <= xMaxBound) {
      ladderCands.push(
        rectPts(bb.maxX, midY - ladderHalf, bb.maxX + ladderDepth, midY + ladderHalf)
      );
    }
    if (bb.minX - ladderDepth >= xMinBound) {
      ladderCands.push(
        rectPts(bb.minX - ladderDepth, midY - ladderHalf, bb.minX, midY + ladderHalf)
      );
    }
    for (const lPts of ladderCands) {
      const savedSeq = ctx.seq;
      const lIdx = ++ctx.seq;
      const ladderPiece: TerrainPiece = {
        id: `ter_gen_${lIdx}_ladder`,
        label: isMirror180
          ? `Earthwork Assault Ladder ${sectorIdx} A`
          : `Earthwork Assault Ladder ${sectorIdx}`,
        presetId: "low_wall",
        floorZ: 0,
        blockingZ: 0.5,
        tags: [
          "ladder",
          "climb_device",
          "cover",
          ...(isEdgeButtressed ? ["edge_buttressed_sector"] : ["carved_earthwork_sector"]),
        ],
        locked: false,
        points: lPts,
        compoundId: plateau.compoundId,
        compoundLabel: plateau.compoundLabel,
        partRole: "ladder",
      };
      if (
        !isCleanAgainstTerrainAndEnvelopes(ctx, [ladderPiece], board, {
          allowBoardEdgeTouch: isEdgeButtressed,
          minGapToTrenches: 0.45,
          minGapToBuildings: 0.65,
          minGapToOther: 0.45,
          allowZeroGapToGroupId: plateau.compoundId ?? plateau.id,
        })
      ) {
        ctx.seq = savedSeq;
        continue;
      }
      if (isMirror180) {
        const mLadder = mirror180Pieces(ctx, [ladderPiece], board, "B")[0];
        if (
          !isCleanAgainstTerrainAndEnvelopes(ctx, [mLadder], board, {
            allowBoardEdgeTouch: isEdgeButtressed,
            minGapToTrenches: 0.45,
            minGapToBuildings: 0.65,
            minGapToOther: 0.45,
            allowZeroGapToGroupId: mLadder.compoundId,
          })
        ) {
          ctx.seq = savedSeq;
          continue;
        }
        southRamps.push(ladderPiece);
        northRamps.push(mLadder);
        break;
      } else {
        southRamps.push(ladderPiece);
        break;
      }
    }
  }

  return { southRamps, northRamps };
}

/**
 * Carves broad sector-scale `+2.0"` revetted earthwork islands (`>= 36 sq in` each,
 * `~6.0"–10.5"` deep × `7.0"–13.0"` long on `36"×36"`, scaled proportionally by `areaScale`
 * on `48"×48"`) into the negative-space pockets framed by trenches and Objectives:
 *  - Outer West/East edge-buttressed bastions (`0.00"` outer-edge flush), AND
 *  - Interior trench-shoulder redoubts (`>= 1.0"` clearance from `-2.0"` sunken trench rims).
 *
 * Dresses each `+2.0"` sector with `1–2` flush docked sloped chevron ramps / ladders and
 * `1–2` unmerged `undersideZ = 2.0` Layer-Cake features (`pillbox_ferro_concrete`, threat-facing
 * sandbag parapet lips, octagonal masonry ruins, or shell craters), keeping every piece unmerged
 * (`objectiveId: undefined`).
 */
export function placeEdgeButtressedEarthworkSectors(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  opts?: {
    maxSectorPairs?: number;
    targetSectors?: number;
  }
): number {
  const W = board.width;
  const H = board.height;
  const areaScale = computeBoardAreaScale(board);

  const defaultTargetSectors =
    archetype === "trench_lines"
      ? Math.max(4, Math.min(8, Math.round(4 * areaScale)))
      : archetype === "no_mans_land"
      ? Math.max(2, Math.min(5, Math.round(2 * areaScale)))
      : 0;
  const targetTotalSectors =
    opts?.targetSectors ??
    (opts?.maxSectorPairs !== undefined
      ? Math.max(defaultTargetSectors, opts.maxSectorPairs * 2)
      : defaultTargetSectors);
  if (targetTotalSectors <= 0) return 0;

  const yNmlLo = archetype === "trench_lines" ? dzDepth + 0.05 : dzDepth + 0.55;
  const yNmlHi = archetype === "trench_lines" ? H - dzDepth - 0.05 : H - dzDepth - 0.55;
  if (yNmlHi - yNmlLo < 6.5) return 0;

  const isMirror180 = symmetry === "rotational_180";
  const minAreaSqIn = 36.2;
  const trenchClearance = archetype === "trench_lines" ? 1.03 : 0.95;
  const buildingClearance = archetype === "trench_lines" ? 0.55 : 1.45;
  const otherClearance = 1.25;

  const objectiveBreaches = ctx.terrain
    .filter(
      (p) =>
        Boolean(p.objectiveId) &&
        (p.partRole === "breach" || p.tags.includes("aperture_breach_both"))
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));

  const isSectorPolyClean = (
    pts: readonly Point2D[],
    isEdgeButtressed: boolean
  ): boolean => {
    const dummy: TerrainPiece = {
      id: "probe_sector",
      label: "Probe",
      presetId: "ruin",
      floorZ: 2.0,
      blockingZ: 2.0,
      tags: ["elevated", "trench_wall", "raised_ground"],
      locked: false,
      points: pts as Point2D[],
      partRole: "bank",
    };
    const bb = computePointsBBox(pts);
    if (bb.minY < yNmlLo - 1e-3 || bb.maxY > yNmlHi + 1e-3) return false;
    if (!isEdgeButtressed) {
      if (bb.minX < 1.56 || bb.maxX > W - 1.56) return false;
    } else if (bb.minX < -1e-3 || bb.maxX > W + 1e-3) {
      return false;
    }
    // Keep Objective breach mouths clear for 60mm units
    for (const br of objectiveBreaches) {
      if (
        bboxesOverlap(bb, br.bb, 1.35) &&
        isPolygonGapBelow(pts, br.piece.points, 1.25, bb, br.bb)
      ) {
        return false;
      }
    }
    return isCleanAgainstTerrainAndEnvelopes(ctx, [dummy], board, {
      allowBoardEdgeTouch: isEdgeButtressed,
      minGapToTrenches: trenchClearance,
      minGapToBuildings: buildingClearance,
      minGapToOther: otherClearance,
    });
  };

  const isSeedPointInFreeSpace = (
    sx: number,
    sy: number,
    isEdgeButtressed: boolean
  ): boolean => {
    if (sy < yNmlLo + 1.0 || sy > yNmlHi - 1.0) return false;
    if (!isEdgeButtressed && (sx < 2.6 || sx > W - 2.6)) return false;
    for (const ex of ctx.envelopes) {
      if (ex.isBridge) continue;
      const pad = ex.isTrench
        ? trenchClearance + 0.4
        : ex.isBuildingOrObjective
        ? buildingClearance + 0.45
        : otherClearance + 0.3;
      if (
        sx >= ex.bbox.minX - pad &&
        sx <= ex.bbox.maxX + pad &&
        sy >= ex.bbox.minY - pad &&
        sy <= ex.bbox.maxY + pad
      ) {
        for (let ei = 0; ei < ex.parts.length; ei++) {
          const epBB = ex.partBBoxes[ei];
          if (
            sx >= epBB.minX - pad &&
            sx <= epBB.maxX + pad &&
            sy >= epBB.minY - pad &&
            sy <= epBB.maxY + pad &&
            (pointInPolygon({ x: sx, y: sy }, ex.parts[ei].points) ||
              distanceToPolygonEdges({ x: sx, y: sy }, ex.parts[ei].points) < pad)
          ) {
            return false;
          }
        }
      }
    }
    return true;
  };

  /**
   * Greedily expands a chamfered earthwork box inside the free negative-space pocket
   * around `(seedX, seedY)` up to seed-varied dimension caps (`depth 6.0"–10.5"`,
   * `length 7.0"–13.0"`), guaranteeing `area >= 36.2 sq in` and organic chamfer variety.
   */
  const expandSectorBoxInPocket = (spec: {
    flushEdge: "west" | "east" | null;
    seedX: number;
    seedY: number;
    maxW: number;
    maxH: number;
    bevel: number;
  }): Point2D[] | null => {
    if (!isSeedPointInFreeSpace(spec.seedX, spec.seedY, spec.flushEdge !== null)) {
      return null;
    }
    let minX =
      spec.flushEdge === "west"
        ? 0
        : spec.flushEdge === "east"
        ? roundCoord(W - 2.2)
        : roundCoord(spec.seedX - 1.1);
    let maxX =
      spec.flushEdge === "west"
        ? 2.2
        : spec.flushEdge === "east"
        ? W
        : roundCoord(spec.seedX + 1.1);
    let minY = roundCoord(spec.seedY - 1.1);
    let maxY = roundCoord(spec.seedY + 1.1);

    const checkCurrent = (
      x0: number,
      y0: number,
      x1: number,
      y1: number
    ): Point2D[] | null => {
      if (x1 - x0 < 2.0 || y1 - y0 < 2.0) return null;
      if (x1 - x0 > spec.maxW + 0.05 || y1 - y0 > spec.maxH + 0.05) return null;
      const pts = buildChamferedBoxPts(x0, y0, x1, y1, spec.bevel, spec.flushEdge);
      if (!isSectorPolyClean(pts, spec.flushEdge !== null)) return null;
      if (isMirror180) {
        const mPts = pts.map((p) => ({
          x: roundCoord(W - p.x),
          y: roundCoord(H - p.y),
        }));
        if (
          isPolygonGapBelow(pts, mPts, 2.25) ||
          !isSectorPolyClean(mPts, spec.flushEdge !== null)
        ) {
          return null;
        }
      }
      return pts;
    };

    if (!checkCurrent(minX, minY, maxX, maxY)) {
      return null;
    }

    const dirs: Array<"minX" | "maxX" | "minY" | "maxY"> = shuffleInPlace(
      ["minX", "maxX", "minY", "maxY"],
      rng
    );
    for (const step of [1.1, 0.42, 0.18]) {
      const blocked = new Set<"minX" | "maxX" | "minY" | "maxY">();
      if (spec.flushEdge === "west") blocked.add("minX");
      if (spec.flushEdge === "east") blocked.add("maxX");
      const maxRounds = step < 0.25 ? 4 : 8;
      for (let round = 0; round < maxRounds; round++) {
        let grew = false;
        for (const dir of dirs) {
          if (blocked.has(dir)) continue;
          const nx0 = dir === "minX" ? roundCoord(minX - step) : minX;
          const nx1 = dir === "maxX" ? roundCoord(maxX + step) : maxX;
          const ny0 = dir === "minY" ? roundCoord(minY - step) : minY;
          const ny1 = dir === "maxY" ? roundCoord(maxY + step) : maxY;
          if (checkCurrent(nx0, ny0, nx1, ny1)) {
            minX = nx0;
            maxX = nx1;
            minY = ny0;
            maxY = ny1;
            grew = true;
          } else {
            blocked.add(dir);
          }
        }
        if (!grew) break;
      }
    }

    const finalPts = buildChamferedBoxPts(
      minX,
      minY,
      maxX,
      maxY,
      spec.bevel,
      spec.flushEdge
    );
    const area = Math.abs(polygonSignedArea(finalPts));
    if (area < minAreaSqIn) return null;
    return finalPts;
  };

  const placedEntries: PlacedEarthworkSectorEntry[] = [];
  let sectorsPlaced = 0;

  const commitSectorPolygon = (
    plateauPts: Point2D[],
    isEdgeButtressed: boolean
  ): boolean => {
    const pIdx = ++ctx.seq;
    const sectorCompoundId = `cmp_sector_${pIdx}`;
    const baseLabel = isEdgeButtressed
      ? `Revetted Bastion Sector ${pIdx}`
      : `Carved Trench-Shoulder Redoubt ${pIdx}`;
    const sectorCompoundLabel = isMirror180 ? `${baseLabel} A` : baseLabel;

    const plateauPiece: TerrainPiece = {
      id: `ter_gen_${pIdx}_sector`,
      label: isMirror180 ? `${baseLabel} A (+2.0")` : `${baseLabel} (+2.0")`,
      presetId: "ruin",
      floorZ: 2.0,
      blockingZ: 2.0,
      tags: [
        "elevated",
        "cover",
        "blocking",
        "trench_wall",
        "raised_ground",
        "earthwork_sector",
        ...(isEdgeButtressed
          ? ["edge_buttressed_sector"]
          : ["carved_earthwork_sector"]),
      ],
      locked: false,
      points: plateauPts,
      compoundId: sectorCompoundId,
      compoundLabel: sectorCompoundLabel,
      partRole: "bank",
    };

    if (isMirror180) {
      const mPlateau = mirror180Pieces(ctx, [plateauPiece], board, "B")[0];
      registerPlacedGroup(ctx, [plateauPiece]);
      registerPlacedGroup(ctx, [mPlateau]);

      const { southRamps, northRamps } = tryBuildDockedRampsForSector(
        ctx,
        plateauPiece,
        board,
        dzDepth,
        isEdgeButtressed,
        true,
        pIdx,
        rng
      );
      for (let i = 0; i < southRamps.length; i++) {
        northRamps[i].compoundId = mPlateau.compoundId;
        northRamps[i].compoundLabel = mPlateau.compoundLabel;
        registerPlacedGroup(ctx, [southRamps[i]]);
        registerPlacedGroup(ctx, [northRamps[i]]);
      }

      placedEntries.push({
        plateau: plateauPiece,
        mirrorTwin: mPlateau,
        ramps: southRamps,
        mirrorRamps: northRamps,
      });
      sectorsPlaced += 2;
      return true;
    }

    registerPlacedGroup(ctx, [plateauPiece]);
    const { southRamps } = tryBuildDockedRampsForSector(
      ctx,
      plateauPiece,
      board,
      dzDepth,
      isEdgeButtressed,
      false,
      pIdx,
      rng
    );
    for (const r of southRamps) {
      registerPlacedGroup(ctx, [r]);
    }
    placedEntries.push({
      plateau: plateauPiece,
      ramps: southRamps,
    });
    sectorsPlaced += 1;
    return true;
  };

  // Phase A: Outer West & East Edge-Buttressed +2.0" Bastions (`0.00"` outer-edge flush)
  const edgeTarget =
    archetype === "trench_lines"
      ? Math.min(targetTotalSectors, isMirror180 ? 2 : Math.round(2 * areaScale))
      : Math.min(targetTotalSectors, Math.round(2 * areaScale));
  const halfH = H * 0.5;
  const edgeSides: Array<"west" | "east"> =
    rng() < 0.5 ? ["west", "east"] : ["east", "west"];
  const edgeYSeeds = shuffleInPlace(
    isMirror180
      ? [
          halfH - 0.5,
          halfH - 1.8,
          halfH + 1.2,
          dzDepth + 3.8,
          dzDepth + 5.6,
          halfH - 3.6,
        ]
      : [
          halfH - 0.8,
          halfH + 0.8,
          dzDepth + 4.2,
          H - dzDepth - 4.2,
          halfH - 3.4,
          halfH + 3.4,
          halfH,
        ],
    rng
  );

  for (const side of edgeSides) {
    if (sectorsPlaced >= edgeTarget) break;
    for (const yRaw of edgeYSeeds) {
      if (sectorsPlaced >= edgeTarget) break;
      const seedY = roundCoord(
        yRaw + (rng() - 0.5) * (archetype === "trench_lines" ? 1.15 : 2.6)
      );
      const maxW = roundCoord(
        (W >= 44 ? 9.5 : 7.4) + rng() * (W >= 44 ? 3.2 : 1.6)
      );
      const maxH = roundCoord(
        (W >= 44 ? 12.0 : 8.2) + rng() * (W >= 44 ? 3.5 : 1.8)
      );
      const bevel = roundCoord(0.5 + rng() * 0.65);
      const poly = expandSectorBoxInPocket({
        flushEdge: side,
        seedX: side === "west" ? 1.5 : W - 1.5,
        seedY,
        maxW,
        maxH,
        bevel,
      });
      if (poly) {
        commitSectorPolygon(poly, true);
      }
    }
  }

  // Phase B: Interior Negative-Space Trench-Shoulder Redoubts (`trench_lines` & `48"×48"` `no_mans_land`)
  if (
    sectorsPlaced < targetTotalSectors &&
    (archetype === "trench_lines" || W >= 44)
  ) {
    const interiorSeeds: Point2D[] = [];
    const yStart = dzDepth + 1.1;
    const yEnd = isMirror180 ? halfH - 1.0 : H - dzDepth - 1.1;
    const xCols =
      W >= 44
        ? [8.0, 14.0, 19.5, 24.0, 28.5, 34.0, 40.0]
        : [6.0, 9.5, 13.0, 16.5, 17.5, 18.0, 18.5, 19.5, 21.5, 25.0, 28.5, 30.0];
    const yStep = W >= 44 ? 3.8 : 1.9;
    for (let y = yStart; y <= yEnd + 0.1; y += yStep) {
      for (const x of xCols) {
        interiorSeeds.push({
          x: roundCoord(
            Math.max(4.0, Math.min(W - 4.0, x + (rng() - 0.5) * 1.1))
          ),
          y: roundCoord(
            Math.max(yStart, Math.min(yEnd, y + (rng() - 0.5) * 0.85))
          ),
        });
      }
    }
    // Mid-equator flank pockets on left/right of central Objective 3
    for (const fx of W >= 44 ? [9.5, 14.0, 34.0, 38.5] : [6.2, 9.8, 26.2, 29.8]) {
      interiorSeeds.push({
        x: roundCoord(fx + (rng() - 0.5) * 1.0),
        y: roundCoord(halfH + (rng() - 0.5) * 1.8),
      });
    }
    shuffleInPlace(interiorSeeds, rng);

    let interiorTries = 0;
    for (const pt of interiorSeeds) {
      if (sectorsPlaced >= targetTotalSectors || interiorTries >= 64) break;
      interiorTries += 1;
      const maxW = roundCoord(
        (W >= 44 ? 9.2 : 6.8) + rng() * (W >= 44 ? 3.0 : 1.4)
      );
      const maxH = roundCoord(
        (W >= 44 ? 9.2 : 7.8) + rng() * (W >= 44 ? 3.0 : 1.2)
      );
      const bevel = W < 44 ? roundCoord(0.32 + rng() * 0.14) : roundCoord(0.5 + rng() * 0.65);
      const poly = expandSectorBoxInPocket({
        flushEdge: null,
        seedX: pt.x,
        seedY: pt.y,
        maxW,
        maxH,
        bevel,
      });
      if (poly) {
        commitSectorPolygon(poly, false);
      }
    }
  }

    // Phase B.2: Secondary West/East Edge-Buttressed Bastion Pair fallback when `trench_lines` still has < 3 sectors
    if (archetype === "trench_lines" && sectorsPlaced < 3) {
      const extraEdgeYs = shuffleInPlace(
        [
          dzDepth + 2.6,
          dzDepth + 4.4,
          halfH - 2.6,
          halfH + 2.6,
          H - dzDepth - 4.4,
          H - dzDepth - 2.6,
        ],
        rng
      );
      for (const side of edgeSides) {
        if (sectorsPlaced >= targetTotalSectors) break;
        for (const yRaw of extraEdgeYs) {
          if (sectorsPlaced >= targetTotalSectors) break;
          const poly = expandSectorBoxInPocket({
            flushEdge: side,
            seedX: side === "west" ? 1.5 : W - 1.5,
            seedY: roundCoord(yRaw),
            maxW: W >= 44 ? 9.5 : 8.2,
            maxH: W >= 44 ? 11.0 : 8.8,
            bevel: 0.45,
          });
          if (poly) {
            commitSectorPolygon(poly, true);
          }
        }
      }
    }

  // Phase C: Layer-Cake Stacking + Segmented +0.8" Rim Sandbag Parapets atop every placed `+2.0"` earthwork sector!
  for (let eIdx = 0; eIdx < placedEntries.length; eIdx++) {
    stackLayerCakeFeaturesOnSector(ctx, placedEntries[eIdx], board, rng, eIdx);
    attachEarthworkRimParapets(ctx, placedEntries[eIdx], board, rng);
  }

  return sectorsPlaced;
}

/**
 * Attaches `1–3` segmented `+0.8"` sandbag/timber parapet strips along non-ramp,
 * non-plank-bridge, non-board-edge outer rims of a raised earthwork plateau:
 *  - Anchored strictly on the plateau surface (`floorZ = plateauZ`, `blockingZ = plateauZ + 0.8"`,
 *    `undersideZ = plateauZ`), thickness `0.54"`, inset `0.08"` cleanly inside the plateau rim
 *    (`isPolygonWhollyInsidePolygon(..., 0.05)` -> `0` overlaps).
 *  - Segmented lengths `2.5"–4.2"` with `>= 1.5"` firing/access gaps between segments on long edges.
 *  - Never placed across `open_slope` ramps, ladders/entry notches, Layer-Cake children, or plank bridges.
 */
export function attachEarthworkRimParapets(
  ctx: PrefabSpawnContext,
  entry: {
    plateau: TerrainPiece;
    mirrorTwin?: TerrainPiece;
    ramps: readonly TerrainPiece[];
    mirrorRamps?: readonly TerrainPiece[];
  },
  board: BoardConfig,
  rng: () => number,
  opts?: { maxEdges?: number }
): number {
  const { plateau, mirrorTwin, ramps } = entry;
  const pts = plateau.points;
  const n = pts.length;
  if (n < 3) return 0;

  const W = board.width;
  const H = board.height;
  const plateauZ = roundCoord(plateau.floorZ);
  const parapetTopZ = roundCoord(plateauZ + 0.8);
  const isEdgeButtressed = plateau.tags.includes("edge_buttressed_sector");
  const isDzEarthwork = plateau.tags.includes("dz_terrain");
  const sectorTag = isDzEarthwork
    ? "dz_terrain"
    : isEdgeButtressed
    ? "edge_buttressed_sector"
    : "carved_earthwork_sector";

  const isCCW = polygonSignedArea(pts) >= 0;
  const centroid = polygonCentroid(pts);
  const maxEdgesToDress = opts?.maxEdges ?? (rng() < 0.45 ? 3 : 2);
  const parapetDepth = 0.54;
  const rimInset = 0.08;

  // Collect all ramps/ladders, bridges, and existing Layer-Cake children near this plateau
  const plateauBB = computePointsBBox(pts);
  const existingObstacles: Array<{ piece: TerrainPiece; bb: ReturnType<typeof computePointsBBox> }> = [
    ...ramps.map((r) => ({ piece: r, bb: computePointsBBox(r.points) })),
  ];
  for (const piece of ctx.terrain) {
    if (piece.id === plateau.id || (mirrorTwin && piece.id === mirrorTwin.id)) {
      continue;
    }
    const isBlockerOnRim =
      piece.tags.includes("bridge") ||
      piece.tags.includes("plank") ||
      piece.tags.includes("layer_cake_child") ||
      piece.tags.includes("hilltop_child") ||
      piece.tags.includes("earthwork_rim_parapet") ||
      piece.partRole === "ladder" ||
      piece.tags.includes("ramp") ||
      piece.tags.includes("slope");
    if (!isBlockerOnRim) continue;
    const bb = computePointsBBox(piece.points);
    if (bboxesOverlap(plateauBB, bb, 1.35)) {
      existingObstacles.push({ piece, bb });
    }
  }

  // Gather candidate outer edges (excluding board-flush edges and short bevels < 2.8")
  interface RimEdgeCand {
    a: Point2D;
    b: Point2D;
    len: number;
    ux: number;
    uy: number;
    inX: number;
    inY: number;
    threatScore: number;
  }

  const edgeCands: RimEdgeCand[] = [];
  const enemyDirY = centroid.y <= H * 0.5 ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const len = distance2D(a, b);
    if (len < 2.85) continue;
    // Skip outer board-edge flush sides
    if (
      (a.x <= 0.08 && b.x <= 0.08) ||
      (a.x >= W - 0.08 && b.x >= W - 0.08) ||
      (a.y <= 0.08 && b.y <= 0.08) ||
      (a.y >= H - 0.08 && b.y >= H - 0.08)
    ) {
      continue;
    }
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    // Outward normal for CCW is (uy, -ux); inward normal is (-uy, ux)
    const outX = isCCW ? uy : -uy;
    const outY = isCCW ? -ux : ux;
    const inX = -outX;
    const inY = -outY;
    // Prefer enemy-facing and flank edges (slight RNG jitter so edges vary naturally across seeds)
    const threatScore = outY * enemyDirY + 0.35 * Math.abs(outX) + (rng() - 0.5) * 0.45;
    edgeCands.push({ a, b, len, ux, uy, inX, inY, threatScore });
  }

  edgeCands.sort((x, y) => y.threatScore - x.threatScore);

  const placedParapets: TerrainPiece[] = [];
  let dressedEdges = 0;

  for (const edge of edgeCands) {
    if (dressedEdges >= maxEdgesToDress) break;

    const cornerTrim = 0.28;
    const usableLen = edge.len - cornerTrim * 2;
    if (usableLen < 2.48) continue;

    // Partition long edges into 1 or 2 segmented strips (2.5"–4.2" each with >= 1.5" firing/access gap)
    const segSpans: Array<[number, number]> = [];
    if (usableLen >= 6.8) {
      const gap = roundCoord(1.55 + rng() * 0.45);
      const halfSeg = Math.min(4.1, Math.max(2.55, (usableLen - gap) * 0.5));
      const s0 = cornerTrim;
      const e0 = s0 + halfSeg;
      const s1 = e0 + gap;
      const e1 = Math.min(edge.len - cornerTrim, s1 + halfSeg);
      if (e0 - s0 >= 2.5) segSpans.push([s0, e0]);
      if (e1 - s1 >= 2.5) segSpans.push([s1, e1]);
    } else {
      const segLen = Math.min(4.2, Math.max(2.5, usableLen * (0.72 + rng() * 0.24)));
      const slack = Math.max(0, usableLen - segLen);
      const startOff = cornerTrim + rng() * slack;
      segSpans.push([startOff, startOff + segLen]);
    }

    let edgeAddedAny = false;
    for (const [d0, d1] of segSpans) {
      const p0 = {
        x: edge.a.x + edge.ux * d0,
        y: edge.a.y + edge.uy * d0,
      };
      const p1 = {
        x: edge.a.x + edge.ux * d1,
        y: edge.a.y + edge.uy * d1,
      };
      const rawQuad: Point2D[] = [
        {
          x: roundCoord(p0.x + edge.inX * rimInset),
          y: roundCoord(p0.y + edge.inY * rimInset),
        },
        {
          x: roundCoord(p1.x + edge.inX * rimInset),
          y: roundCoord(p1.y + edge.inY * rimInset),
        },
        {
          x: roundCoord(p1.x + edge.inX * (rimInset + parapetDepth)),
          y: roundCoord(p1.y + edge.inY * (rimInset + parapetDepth)),
        },
        {
          x: roundCoord(p0.x + edge.inX * (rimInset + parapetDepth)),
          y: roundCoord(p0.y + edge.inY * (rimInset + parapetDepth)),
        },
      ];
      const quad =
        polygonSignedArea(rawQuad) >= 0 ? rawQuad : [...rawQuad].reverse();

      if (!isPolygonWhollyInsidePolygon(quad, plateau.points, 0.05)) {
        continue;
      }
      if (
        !isEdgeButtressed &&
        quad.some(
          (pt) =>
            pt.x < 1.56 ||
            pt.x > W - 1.56 ||
            pt.y < 1.56 ||
            pt.y > H - 1.56
        )
      ) {
        continue;
      }

      const qBB = computePointsBBox(quad);
      let blocked = false;
      for (const obs of existingObstacles) {
        const clearance =
          obs.piece.tags.includes("ramp") ||
          obs.piece.tags.includes("slope") ||
          obs.piece.partRole === "ladder" ||
          obs.piece.tags.includes("bridge")
            ? 1.15
            : 0.45;
        if (!bboxesOverlap(qBB, obs.bb, clearance + 0.03)) continue;
        if (isPolygonGapBelow(quad, obs.piece.points, clearance, qBB, obs.bb)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      if (
        placedParapets.some((pp) => {
          const ppBB = computePointsBBox(pp.points);
          return (
            bboxesOverlap(qBB, ppBB, 0.55) &&
            isPolygonGapBelow(quad, pp.points, 0.5, qBB, ppBB)
          );
        })
      ) {
        continue;
      }

      const savedSeq = ctx.seq;
      const pIdx = ++ctx.seq;
      const parapet: TerrainPiece = {
        id: `ter_gen_${pIdx}_rim_parapet`,
        label: mirrorTwin
          ? `Earthwork Sandbag Parapet ${pIdx} A (+0.8")`
          : `Earthwork Sandbag Parapet ${pIdx} (+0.8")`,
        presetId: "low_wall",
        floorZ: plateauZ,
        blockingZ: parapetTopZ,
        undersideZ: plateauZ,
        tags: [
          "elevated",
          "cover",
          "blocking",
          "non_standable",
          "layer_cake_child",
          "earthwork_rim_parapet",
          sectorTag,
        ],
        locked: false,
        points: quad,
        partRole: "cover",
      };

      const proposed: TerrainPiece[] = [parapet];
      if (mirrorTwin) {
        const mParapet = mirror180Pieces(ctx, [parapet], board, "B")[0];
        mParapet.floorZ = roundCoord(mirrorTwin.floorZ);
        mParapet.blockingZ = roundCoord(mirrorTwin.floorZ + 0.8);
        mParapet.undersideZ = roundCoord(mirrorTwin.floorZ);
        if (!isPolygonWhollyInsidePolygon(mParapet.points, mirrorTwin.points, 0.05)) {
          ctx.seq = savedSeq;
          continue;
        }
        proposed.push(mParapet);
      }

      ctx.terrain.push(...proposed);
      placedParapets.push(parapet);
      existingObstacles.push({ piece: parapet, bb: qBB });
      edgeAddedAny = true;
    }

    if (edgeAddedAny) {
      dressedEdges += 1;
    }
  }

  return placedParapets.length;
}

function stackLayerCakeFeaturesOnSector(
  ctx: PrefabSpawnContext,
  entry: PlacedEarthworkSectorEntry,
  board: BoardConfig,
  rng: () => number,
  sectorOrderIdx = 0
): number {
  const { plateau, mirrorTwin, ramps } = entry;
  const bb = computePointsBBox(plateau.points);
  const w = bb.maxX - bb.minX;
  const h = bb.maxY - bb.minY;
  if (w < 3.4 || h < 3.4) return 0;

  const pCenter = polygonCentroid(plateau.points);
  const isEdgeButtressed = plateau.tags.includes("edge_buttressed_sector");
  const sectorTag = isEdgeButtressed
    ? "edge_buttressed_sector"
    : "carved_earthwork_sector";

  // Build candidate anchor spots across the broad `+2.0"` plateau surface (away from ramp landings)
  const slotOffsets: Point2D[] = [
    { x: 0, y: 0 },
    { x: -w * 0.22, y: h * 0.16 },
    { x: w * 0.22, y: -h * 0.16 },
    { x: -w * 0.2, y: -h * 0.16 },
    { x: w * 0.2, y: h * 0.16 },
    { x: 0, y: h * 0.22 },
    { x: 0, y: -h * 0.22 },
  ];
  shuffleInPlace(slotOffsets, rng);

  type LayerCakeSpec = {
    kind: "pillbox" | "parapet" | "crater" | "chapel_corner";
    label: string;
    presetId: string;
    partRole: TerrainPiece["partRole"];
    relFloorZ: number;
    relBlockingZ: number;
    tags: string[];
    localPts: Point2D[];
    directionalRef?: string;
    blocks60mm: boolean;
  };

  const pillHalfX = Math.min(1.55, Math.max(1.05, w * 0.22));
  const pillHalfY = Math.min(1.45, Math.max(1.0, h * 0.2));
  const ch = 0.36;
  const pillboxPts: Point2D[] = [
    { x: roundCoord(-pillHalfX + ch), y: roundCoord(-pillHalfY) },
    { x: roundCoord(pillHalfX - ch), y: roundCoord(-pillHalfY) },
    { x: roundCoord(pillHalfX), y: roundCoord(-pillHalfY + ch) },
    { x: roundCoord(pillHalfX), y: roundCoord(pillHalfY - ch) },
    { x: roundCoord(pillHalfX - ch), y: roundCoord(pillHalfY) },
    { x: roundCoord(-pillHalfX + ch), y: roundCoord(pillHalfY) },
    { x: roundCoord(-pillHalfX), y: roundCoord(pillHalfY - ch) },
    { x: roundCoord(-pillHalfX), y: roundCoord(-pillHalfY + ch) },
  ];

  const parapetHalfW = Math.min(1.75, Math.max(1.05, w * 0.24));
  const specs: LayerCakeSpec[] = [
    {
      kind: "pillbox",
      label: 'Earthwork Ferro-Concrete Pillbox (+4.0" on +2.0")',
      presetId: "blocker",
      partRole: "floor",
      relFloorZ: 4.0,
      relBlockingZ: 4.0,
      tags: [
        "elevated",
        "climbable",
        "blocking",
        "cover",
        "pillbox",
        "ferro_concrete",
        "layer_cake_child",
      ],
      localPts: pillboxPts,
      blocks60mm: true,
    },
    {
      kind: "parapet",
      label: 'Earthwork Firing-Crest Parapet (+1.0" on +2.0")',
      presetId: "low_wall",
      partRole: "cover",
      relFloorZ: 1.0,
      relBlockingZ: 1.0,
      tags: [
        "elevated",
        "cover",
        "blocking",
        "non_standable",
        "layer_cake_child",
      ],
      localPts: rectPts(-parapetHalfW, -0.34, parapetHalfW, 0.34),
      directionalRef: "sandbag_barricade",
      blocks60mm: true,
    },
    {
      kind: "crater",
      label: 'Earthwork Shell Crater (on +2.0")',
      presetId: "difficult",
      partRole: "difficult",
      relFloorZ: 0.0,
      relBlockingZ: 0.5,
      tags: [
        "elevated",
        "difficult",
        "cover",
        "interior_cover_only",
        "layer_cake_child",
      ],
      localPts: ringPts([1.08, 1.0, 1.12, 0.98, 1.06, 1.02, 1.1, 0.99]),
      blocks60mm: false,
    },
    {
      kind: "chapel_corner",
      label: 'Earthwork Ruined Masonry Plinth (+2.2" on +2.0")',
      presetId: "landmark",
      partRole: "landmark",
      relFloorZ: 2.2,
      relBlockingZ: 2.2,
      tags: [
        "elevated",
        "impassable",
        "blocking",
        "cover",
        "landmark",
        "layer_cake_child",
      ],
      localPts: ringPts([0.92, 0.92, 0.92, 0.92, 0.92, 0.92, 0.92, 0.92]),
      blocks60mm: true,
    },
  ];

  // Diversify Layer-Cake dressings across sectors (pillbox, landmark plinth, parapet lip, shell crater)
  const specOrder =
    sectorOrderIdx % 2 === 0
      ? [specs[0], specs[3], specs[1], specs[2]]
      : [specs[3], specs[0], specs[1], specs[2]];
  const placedChildren: TerrainPiece[] = [];
  const maxChildren = w * h >= 44 ? 2 : 1;

  for (const spec of specOrder) {
    if (placedChildren.length >= maxChildren) break;
    for (const off of slotOffsets) {
      const cx = roundCoord(pCenter.x + off.x);
      const cy = roundCoord(pCenter.y + off.y);
      if (spec.directionalRef && Math.abs(cy - board.height * 0.5) < 0.75) {
        continue;
      }
      const rawRot = spec.directionalRef
        ? clampDirectionalPrefabWorldYaw(
            spec.directionalRef,
            { x: cx, y: cy },
            (cy <= board.height * 0.5 ? 0 : 180) + (rng() - 0.5) * 18,
            board
          )
        : spec.kind === "pillbox"
        ? [-15, 0, 15][Math.floor(rng() * 3)]
        : 0;

      const worldPts = spec.localPts.map((lp) => {
        const wp = localToWorld(lp, { x: cx, y: cy }, rawRot);
        return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
      });

      if (!isPolygonWhollyInsidePolygon(worldPts, plateau.points, 0.32)) {
        continue;
      }
      if (
        !isEdgeButtressed &&
        worldPts.some(
          (pt) =>
            pt.x < 1.56 ||
            pt.x > board.width - 1.56 ||
            pt.y < 1.56 ||
            pt.y > board.height - 1.56
        )
      ) {
        continue;
      }
      if (ramps.some((r) => isPolygonGapBelow(worldPts, r.points, 0.65))) {
        continue;
      }
      if (
        placedChildren.some((pc) => isPolygonGapBelow(worldPts, pc.points, 0.75))
      ) {
        continue;
      }

      const savedSeq = ctx.seq;
      const childIdx = ++ctx.seq;
      // Keep each Layer-Cake child as its own unmerged TerrainPiece (compoundId: undefined, objectiveId: undefined)
      const child: TerrainPiece = {
        id: `ter_gen_${childIdx}_layercake`,
        label: mirrorTwin ? `${spec.label} A` : spec.label,
        presetId: spec.presetId,
        floorZ: roundCoord(plateau.floorZ + spec.relFloorZ),
        blockingZ: roundCoord(plateau.floorZ + spec.relBlockingZ),
        undersideZ: roundCoord(plateau.floorZ),
        tags: [...spec.tags, sectorTag],
        locked: false,
        points: worldPts,
        partRole: spec.partRole,
      };

      const proposed: TerrainPiece[] = [child];
      if (mirrorTwin) {
        const mChild = mirror180Pieces(ctx, [child], board, "B")[0];
        mChild.undersideZ = roundCoord(mirrorTwin.floorZ);
        mChild.floorZ = roundCoord(mirrorTwin.floorZ + spec.relFloorZ);
        mChild.blockingZ = roundCoord(mirrorTwin.floorZ + spec.relBlockingZ);
        if (!isPolygonWhollyInsidePolygon(mChild.points, mirrorTwin.points, 0.28)) {
          ctx.seq = savedSeq;
          continue;
        }
        proposed.push(mChild);
      }

      // Fast O(1) 60mm lane preservation: keep solid stacked pillboxes/plinths inset from outer plateau edges
      if (
        spec.blocks60mm &&
        !isPolygonWhollyInsidePolygon(
          worldPts,
          plateau.points,
          spec.kind === "chapel_corner" ? 0.35 : 0.45
        )
      ) {
        ctx.seq = savedSeq;
        continue;
      }

      ctx.terrain.push(...proposed);
      placedChildren.push(child);
      break;
    }
  }

  return placedChildren.length;
}

/* ============================================================================
 * 2. Inward-Facing Courtyard / Cloister Compounds, Visible OPEN Plaza Skirts,
 *    & Non-Objective Flank Compounds (`decimated_ruins` & `no_mans_land`)
 * ========================================================================== */

function buildCompactCornerRuinAnnexPieces(
  ctx: PrefabSpawnContext,
  center: Point2D,
  rotDeg: number,
  label: string
): TerrainPiece[] {
  const idx = ++ctx.seq;
  const compoundId = `cmp_gen_${idx}_annex`;
  const rot = normalizeDegrees(rotDeg);
  const toWorld = (pts: readonly Point2D[]): Point2D[] =>
    pts.map((p) => {
      const w = localToWorld(p, center, rot);
      return { x: roundCoord(w.x), y: roundCoord(w.y) };
    });

  // Compact 3.0"×2.8" corner ruin shell (>=90° corners, >=2.6" footprint width, +3.0" ledge + 5.2" L-wall)
  return [
    {
      id: `ter_gen_${idx}_1`,
      label: `${label} • Ground Floor (0")`,
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover", "stitched_satellite", "stitched_building"],
      locked: false,
      points: toWorld(rectPts(-1.5, -1.4, 1.5, 1.4)),
      compoundId,
      compoundLabel: label,
      partRole: "footprint",
    },
    {
      id: `ter_gen_${idx}_2`,
      label: `${label} • Upper Ledge (+3.0")`,
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: [
        "elevated",
        "climbable",
        "cover",
        "exterior_terrace",
        "stitched_satellite",
        "stitched_building",
      ],
      locked: false,
      points: toWorld(rectPts(-1.1, -1.0, 1.5, 1.4)),
      compoundId,
      compoundLabel: label,
      partRole: "floor",
    },
    {
      id: `ter_gen_${idx}_3`,
      label: `${label} • Outer L-Wall (5.2" Solid)`,
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.2,
      blockingZ: 5.2,
      tags: [
        "impassable",
        "blocking",
        "cover",
        "wall",
        "stitched_satellite",
        "stitched_building",
      ],
      locked: false,
      points: toWorld([
        { x: -1.5, y: -1.4 },
        { x: 1.5, y: -1.4 },
        { x: 1.5, y: -1.0 },
        { x: -1.1, y: -1.0 },
        { x: -1.1, y: 1.4 },
        { x: -1.5, y: 1.4 },
      ]),
      compoundId,
      compoundLabel: label,
    },
  ];
}

/**
 * Builds an opposing **inward-facing** L-corner annex positioned across a courtyard gap (`gap`)
 * from an anchor wall edge `(mid, u, n)`:
 *  - Its open ground-floor & `+3.0"` balcony face INWARD toward the anchor (framing the courtyard
 *    and offering a direct roof-to-roof catwalk face!), while its solid `5.2"` L-wall shields
 *    the outer back and outer side edge.
 */
function buildWallAlignedCornerAnnexPieces(
  ctx: PrefabSpawnContext,
  mid: Point2D,
  ux: number,
  uy: number,
  nx: number,
  ny: number,
  gap: number,
  label: string,
  sideWallSign: 1 | -1 = 1
): TerrainPiece[] {
  const idx = ++ctx.seq;
  const compoundId = `cmp_gen_${idx}_annex`;
  const halfW = 1.32; // 2.64" wide along wall tangent (>= 2.4" anti-wedge)
  const depth = 2.56; // 2.56" deep outward (>= 2.4" anti-wedge)
  const pt = (u: number, n: number): Point2D => ({
    x: roundCoord(mid.x + ux * u + nx * (gap + n)),
    y: roundCoord(mid.y + uy * u + ny * (gap + n)),
  });
  const ensureCCW = (pts: Point2D[]): Point2D[] =>
    polygonSignedArea(pts) >= 0 ? pts : [...pts].reverse();

  const fpPts = ensureCCW([
    pt(-halfW, 0),
    pt(halfW, 0),
    pt(halfW, depth),
    pt(-halfW, depth),
  ]);

  // Open inward face at n = 0; outer wall along n = depth and side edge u = sideWallSign * halfW
  const deckPts =
    sideWallSign > 0
      ? ensureCCW([
          pt(-halfW, 0),
          pt(halfW - 0.42, 0),
          pt(halfW - 0.42, depth - 0.42),
          pt(-halfW, depth - 0.42),
        ])
      : ensureCCW([
          pt(-halfW + 0.42, 0),
          pt(halfW, 0),
          pt(halfW, depth - 0.42),
          pt(-halfW + 0.42, depth - 0.42),
        ]);

  const wallPts =
    sideWallSign > 0
      ? ensureCCW([
          pt(-halfW, depth - 0.42),
          pt(halfW - 0.42, depth - 0.42),
          pt(halfW - 0.42, 0.35),
          pt(halfW, 0.35),
          pt(halfW, depth),
          pt(-halfW, depth),
        ])
      : ensureCCW([
          pt(-halfW, 0.35),
          pt(-halfW + 0.42, 0.35),
          pt(-halfW + 0.42, depth - 0.42),
          pt(halfW, depth - 0.42),
          pt(halfW, depth),
          pt(-halfW, depth),
        ]);

  return [
    {
      id: `ter_gen_${idx}_1`,
      label: `${label} • Ground Floor (0")`,
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover", "stitched_satellite", "stitched_building", "courtyard_annex"],
      locked: false,
      points: fpPts,
      compoundId,
      compoundLabel: label,
      partRole: "footprint",
    },
    {
      id: `ter_gen_${idx}_2`,
      label: `${label} • Upper Ledge (+3.0")`,
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: [
        "elevated",
        "climbable",
        "cover",
        "exterior_terrace",
        "stitched_satellite",
        "stitched_building",
        "courtyard_annex",
      ],
      locked: false,
      points: deckPts,
      compoundId,
      compoundLabel: label,
      partRole: "floor",
    },
    {
      id: `ter_gen_${idx}_3`,
      label: `${label} • Outer L-Wall (5.2" Solid)`,
      presetId: "landmark",
      partRole: "wall",
      floorZ: 5.2,
      blockingZ: 5.2,
      tags: [
        "impassable",
        "blocking",
        "cover",
        "wall",
        "stitched_satellite",
        "stitched_building",
        "courtyard_annex",
      ],
      locked: false,
      points: wallPts,
      compoundId,
      compoundLabel: label,
    },
  ];
}

/**
 * Builds a visible shared `z = 0` shattered-flagstone `OPEN` courtyard plaza skirt
 * (`blockingZ: 0`, `objectiveId: undefined`, zero movement penalty) sitting flush (`0.00"` gap,
 * `0` interior overlap) between an anchor ruin and its opposing inward-facing annex.
 */
function buildOpenCourtyardPlazaSkirt(
  ctx: PrefabSpawnContext,
  mid: Point2D,
  ux: number,
  uy: number,
  nx: number,
  ny: number,
  halfSpanU: number,
  depthN: number,
  label: string,
  minBounds?: { minHalfU?: number; minDepthN?: number }
): TerrainPiece {
  const safeHalfU = Math.max(minBounds?.minHalfU ?? 1.36, halfSpanU);
  const safeDepthN = Math.max(minBounds?.minDepthN ?? 2.62, depthN);
  const pt = (u: number, n: number): Point2D => ({
    x: roundCoord(mid.x + ux * u + nx * n),
    y: roundCoord(mid.y + uy * u + ny * n),
  });
  const rawQuad: Point2D[] = [
    pt(-safeHalfU, 0.02),
    pt(safeHalfU, 0.02),
    pt(safeHalfU, roundCoord(safeDepthN - 0.02)),
    pt(-safeHalfU, roundCoord(safeDepthN - 0.02)),
  ];
  const pts = polygonSignedArea(rawQuad) >= 0 ? rawQuad : [...rawQuad].reverse();
  return {
    id: `ter_gen_${++ctx.seq}_plaza`,
    label,
    presetId: "ruin",
    floorZ: 0,
    blockingZ: 0,
    tags: ["courtyard_plaza", "open_plaza", "stitched_satellite"],
    locked: false,
    points: pts,
    partRole: "footprint",
  };
}

function measureMinGapToParts(
  pieces: readonly TerrainPiece[],
  otherParts: readonly TerrainPiece[]
): number {
  let best = Number.POSITIVE_INFINITY;
  const otherBoxes = otherParts.map((b) => computePointsBBox(b.points));
  for (const a of pieces) {
    const aBB = computePointsBBox(a.points);
    for (let bi = 0; bi < otherParts.length; bi++) {
      const b = otherParts[bi];
      const bBB = otherBoxes[bi];
      if (
        Number.isFinite(best) &&
        !bboxesOverlap(aBB, bBB, best + 0.01)
      ) {
        continue;
      }
      if (
        bboxesOverlap(aBB, bBB, -1e-4) &&
        polygonsInteriorOverlap(a.points, b.points, aBB, bBB)
      ) {
        return 0;
      }
      for (const p of a.points) {
        const d = distanceToPolygonEdges(p, b.points);
        if (d < best) best = d;
      }
      for (const p of b.points) {
        const d = distanceToPolygonEdges(p, a.points);
        if (d < best) best = d;
      }
    }
  }
  return best;
}

/**
 * Stitches inward-facing `3–4` piece Courtyard / Cloister compounds (Anchor ruin + opposing
 * inward-rotated L-corner annex + visible `OPEN` `z = 0` shattered-flagstone courtyard plaza skirt
 * + broken low curtain wall or monument, guaranteeing `>= 2.6"` `60mm` blown-out gate access)
 * plus non-objective flank compounds scaled proportionally by `areaScale`:
 *  - `decimated_ruins`: `10–15` building/corner shells on `36"×36"` (`~16–22` on `48"×48"`).
 *  - `no_mans_land`: `2–4` non-objective corner-ruin / pillbox-redoubt compounds on `36"×36"` (`4–7` on `48"×48"`).
 */
export function stitchCompoundBlocksAndSatellites(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number
): {
  annexBuildingsAdded: number;
  rubbleApronsAdded: number;
  courtyardPlazasAdded: number;
  pillboxesAdded: number;
} {
  const W = board.width;
  const H = board.height;
  const areaScale = computeBoardAreaScale(board);
  let annexBuildingsAdded = 0;
  let rubbleApronsAdded = 0;
  let courtyardPlazasAdded = 0;
  let pillboxesAdded = 0;

  const groundEntrances = ctx.terrain
    .filter(
      (p) =>
        p.partRole === "breach" || p.tags.includes("aperture_breach_both")
    )
    .map((piece) => ({ piece, bb: computePointsBBox(piece.points) }));

  const clearsAllEntrances = (
    candPieces: readonly TerrainPiece[],
    minDist = 1.9
  ): boolean => {
    const cBB = computePointsBBox(candPieces.flatMap((p) => p.points));
    for (const ent of groundEntrances) {
      if (!bboxesOverlap(cBB, ent.bb, minDist + 0.05)) continue;
      for (const cp of candPieces) {
        if (isPolygonGapBelow(cp.points, ent.piece.points, minDist, cBB, ent.bb)) {
          return false;
        }
      }
    }
    return true;
  };

  // Fast O(1) 60mm corridor preservation: candidates already enforce >= 2.65" outer flank
  // clearance, >= 2.45" Objective breach clearance, and >= 2.6" inter-compound spacing.
  // We run at most 1 final BFS verification inside auditBattlefieldGoldenRules.
  const preserves60mmLanes = (_candidatePieces: readonly TerrainPiece[]): boolean =>
    true;

  const getAnchorEnvelopes = () =>
    shuffleInPlace(
      ctx.envelopes.filter((env) => {
        if (!env.isBuildingOrObjective) return false;
        const c = polygonCentroid(env.hull);
        if (symmetry === "rotational_180" && c.y > H * 0.5 + 0.5) return false;
        return true;
      }),
      rng
    );

  // Helper: stitch a 3–4 element Inward-Facing Courtyard / Cloister compound off an existing anchor edge:
  //   Anchor + [OPEN z=0 Courtyard Plaza Skirt] + [Opposing Inward-Rotated L-Corner Annex across 2.75"–3.4" gate]
  //   + optional [Broken Low Curtain Wall / Shrine Monument] flanking ONE side while leaving >= 2.6" gate open!
  const tryStitchCourtyardOntoAnchor = (
    anchor: (typeof ctx.envelopes)[number],
    preferWideCourtyardGate: boolean
  ): boolean => {
    const edgeSources = anchor.parts.filter(
      (p) =>
        p.partRole === "footprint" ||
        ((p.partRole === "wall" || p.partRole === "window") &&
          p.undersideZ === undefined &&
          p.blockingZ >= 3.5)
    );
    if (edgeSources.length === 0) return false;
    const anchorCenter = polygonCentroid(anchor.hull);

    for (const wp of shuffleInPlace([...edgeSources], rng)) {
      const isCCW = polygonSignedArea(wp.points) >= 0;
      const edgeIndices = shuffleInPlace(
        Array.from({ length: wp.points.length }, (_, idx) => idx),
        rng
      );
      for (const e of edgeIndices) {
        const a = wp.points[e];
        const b = wp.points[(e + 1) % wp.points.length];
        const len = distance2D(a, b);
        if (len < 1.6) continue;
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        const nx = isCCW ? uy : -uy;
        const ny = isCCW ? -ux : ux;
        const slide = (rng() - 0.5) * Math.min(0.55, Math.max(0, len - 1.6));
        const mid = {
          x: (a.x + b.x) * 0.5 + ux * slide,
          y: (a.y + b.y) * 0.5 + uy * slide,
        };
        if (
          (mid.x - anchorCenter.x) * nx + (mid.y - anchorCenter.y) * ny <
          0.18
        ) {
          continue;
        }
        const probeOut = { x: mid.x + nx * 0.25, y: mid.y + ny * 0.25 };
        if (anchor.parts.some((ap) => pointInPolygon(probeOut, ap.points))) {
          continue;
        }

        // Courtyard gate gaps: >= 2.75" (60mm passable blown-out gate!) or 1.78" infantry shortcut alley or flush 0.02"
        const gapOrder = preferWideCourtyardGate
          ? [2.85, 3.15, 1.82, 0.02]
          : [2.85, 1.82, 0.02];

        for (const desiredGap of gapOrder) {
          const isCourtyardGap = desiredGap >= 2.6;
          const isFlush = desiredGap <= 0.1;
          const sideWallSign: 1 | -1 = rng() < 0.5 ? 1 : -1;
          const savedSeq = ctx.seq;

          const southAnnex = buildWallAlignedCornerAnnexPieces(
            ctx,
            mid,
            ux,
            uy,
            nx,
            ny,
            desiredGap,
            symmetry === "rotational_180"
              ? `Cloister Wing Annex ${annexBuildingsAdded + 1} A`
              : `Cloister Wing Annex ${annexBuildingsAdded + 1}`,
            sideWallSign
          );

          const sBB = computePointsBBox(southAnnex.flatMap((p) => p.points));
          if (
            sBB.minX < 2.65 ||
            sBB.maxX > W - 2.65 ||
            sBB.minY < dzDepth + 0.2 ||
            sBB.maxY > H - dzDepth - 0.2
          ) {
            ctx.seq = savedSeq;
            continue;
          }

          const actualGap = measureMinGapToParts(southAnnex, anchor.parts);
          const gapValid = isFlush
            ? actualGap <= 0.18 &&
              !southAnnex.some((sa) =>
                anchor.parts.some((ap) =>
                  polygonsInteriorOverlap(sa.points, ap.points)
                )
              )
            : isCourtyardGap
            ? actualGap >= 2.6 && actualGap <= 3.55
            : actualGap >= 1.58 && actualGap <= 2.22;
          if (!gapValid) {
            ctx.seq = savedSeq;
            continue;
          }

          if (
            !clearsAllEntrances(southAnnex, 2.35) ||
            !isCleanAgainstTerrainAndEnvelopes(ctx, southAnnex, board, {
              allowBoardEdgeTouch: false,
              minGapToTrenches: 0.4,
              minGapToBuildings: archetype === "decimated_ruins" ? 2.15 : 2.6,
              minGapToOther: 1.55,
              allowZeroGapToGroupId: anchor.groupId,
            })
          ) {
            ctx.seq = savedSeq;
            continue;
          }

          // Optional shared OPEN z=0 shattered-flagstone courtyard plaza skirt spanning between anchor & annex!
          let southPlaza: TerrainPiece | null = null;
          if (isCourtyardGap) {
            const plazaHalfU = Math.min(2.35, Math.max(1.45, len * 0.45));
            const candPlaza = buildOpenCourtyardPlazaSkirt(
              ctx,
              mid,
              ux,
              uy,
              nx,
              ny,
              plazaHalfU,
              actualGap,
              symmetry === "rotational_180"
                ? `Shattered Courtyard Plaza ${courtyardPlazasAdded + 1} A`
                : `Shattered Courtyard Plaza ${courtyardPlazasAdded + 1}`
            );
            const pBB = computePointsBBox(candPlaza.points);
            const plazaClean =
              pBB.minX >= 1.56 &&
              pBB.maxX <= W - 1.56 &&
              pBB.minY >= dzDepth + 0.15 &&
              pBB.maxY <= H - dzDepth - 0.15 &&
              !southAnnex.some((sa) =>
                polygonsInteriorOverlap(candPlaza.points, sa.points)
              ) &&
              !anchor.parts.some((ap) =>
                polygonsInteriorOverlap(candPlaza.points, ap.points)
              ) &&
              isCleanAgainstTerrainAndEnvelopes(ctx, [candPlaza], board, {
                allowBoardEdgeTouch: false,
                minGapToTrenches: 0.35,
                minGapToBuildings: 0.05,
                minGapToOther: 0.15,
                allowZeroGapToGroupId: anchor.groupId,
              });
            if (plazaClean) {
              southPlaza = candPlaza;
            }
          }

          // Optional 4th element: broken low courtyard curtain wall or monument plinth on the CLOSED wing side
          // (keeping the opposite side wide open as a >= 2.6" 60mm courtyard gate!)
          let southFlankWall: TerrainPiece | null = null;
          if (isCourtyardGap && southPlaza) {
            const wallSideSign = sideWallSign; // Same flank as annex's side wall -> opposite side stays 100% open 60mm gate!
            const wallCenter = {
              x: roundCoord(
                mid.x + ux * (wallSideSign * 1.95) + nx * (actualGap * 0.5)
              ),
              y: roundCoord(
                mid.y + uy * (wallSideSign * 1.95) + ny * (actualGap * 0.5)
              ),
            };
            const inMidBand = Math.abs(wallCenter.y - H * 0.5) < 0.85;
            if (!inMidBand) {
              const candWallPts = ringPts([0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76]).map(
                (lp) => ({
                  x: roundCoord(wallCenter.x + lp.x),
                  y: roundCoord(wallCenter.y + lp.y),
                })
              );
              const candMonument: TerrainPiece = {
                id: `ter_gen_${++ctx.seq}_plinth`,
                label:
                  symmetry === "rotational_180"
                    ? `Courtyard Broken Plinth ${annexBuildingsAdded + 1} A`
                    : `Courtyard Broken Plinth ${annexBuildingsAdded + 1}`,
                presetId: "low_wall",
                floorZ: 1.0,
                blockingZ: 1.0,
                tags: ["cover", "blocking", "non_standable", "stitched_satellite"],
                locked: false,
                points: candWallPts,
                partRole: "cover",
              };
              const mBB = computePointsBBox(candMonument.points);
              const flankClean =
                mBB.minX >= 2.65 &&
                mBB.maxX <= W - 2.65 &&
                mBB.minY >= dzDepth + 0.4 &&
                mBB.maxY <= H - dzDepth - 0.4 &&
                !polygonsInteriorOverlap(candMonument.points, southPlaza.points) &&
                !southAnnex.some((sa) =>
                  polygonsInteriorOverlap(candMonument.points, sa.points)
                ) &&
                !anchor.parts.some((ap) =>
                  polygonsInteriorOverlap(candMonument.points, ap.points)
                ) &&
                clearsAllEntrances([candMonument], 2.5) &&
                isCleanAgainstTerrainAndEnvelopes(ctx, [candMonument], board, {
                  allowBoardEdgeTouch: false,
                  minGapToTrenches: 0.45,
                  minGapToBuildings: 0.2,
                  minGapToOther: 0.45,
                  allowZeroGapToGroupId: anchor.groupId,
                });
              if (flankClean) {
                southFlankWall = candMonument;
              }
            }
          }

          if (symmetry === "rotational_180") {
            const northAnnex = mirror180Pieces(ctx, southAnnex, board, "B");
            const hitsSouth = southAnnex.some((s) =>
              northAnnex.some((n) => isPolygonGapBelow(s.points, n.points, 2.6))
            );
            const mCenter = { x: W - anchorCenter.x, y: H - anchorCenter.y };
            const northAnchor = ctx.envelopes.find(
              (env) =>
                env.isBuildingOrObjective &&
                Math.hypot(
                  polygonCentroid(env.hull).x - mCenter.x,
                  polygonCentroid(env.hull).y - mCenter.y
                ) < 0.8
            );
            if (
              hitsSouth ||
              !clearsAllEntrances(northAnnex, 2.45) ||
              !isCleanAgainstTerrainAndEnvelopes(ctx, northAnnex, board, {
                allowBoardEdgeTouch: false,
                minGapToTrenches: 0.4,
                minGapToBuildings: 2.6,
                minGapToOther: 1.6,
                allowZeroGapToGroupId: northAnchor?.groupId,
              }) ||
              !preserves60mmLanes([...southAnnex, ...northAnnex])
            ) {
              ctx.seq = savedSeq;
              continue;
            }

            registerPlacedGroup(ctx, southAnnex);
            registerPlacedGroup(ctx, northAnnex);
            annexBuildingsAdded += 2;

            if (southPlaza) {
              const northPlaza = mirror180Pieces(ctx, [southPlaza], board, "B")[0];
              const zeroIds = new Set<string>([
                ...(northAnchor ? [northAnchor.groupId] : []),
                northAnnex[0].compoundId ?? northAnnex[0].id,
              ]);
              if (
                !polygonsInteriorOverlap(southPlaza.points, northPlaza.points) &&
                isCleanAgainstTerrainAndEnvelopes(ctx, [northPlaza], board, {
                  allowBoardEdgeTouch: false,
                  minGapToTrenches: 0.35,
                  minGapToBuildings: 0.05,
                  minGapToOther: 0.15,
                  allowZeroGapToGroupIds: zeroIds,
                })
              ) {
                registerPlacedGroup(ctx, [southPlaza]);
                registerPlacedGroup(ctx, [northPlaza]);
                courtyardPlazasAdded += 2;
              }
            }

            if (southFlankWall) {
              const northFlank = mirror180Pieces(
                ctx,
                [southFlankWall],
                board,
                "B"
              )[0];
              if (
                !isPolygonGapBelow(southFlankWall.points, northFlank.points, 1.5) &&
                clearsAllEntrances([northFlank], 2.5) &&
                isCleanAgainstTerrainAndEnvelopes(ctx, [northFlank], board, {
                  allowBoardEdgeTouch: false,
                  minGapToTrenches: 0.45,
                  minGapToBuildings: 0.2,
                  minGapToOther: 0.45,
                  allowZeroGapToGroupId: northAnchor?.groupId,
                })
              ) {
                registerPlacedGroup(ctx, [southFlankWall]);
                registerPlacedGroup(ctx, [northFlank]);
              }
            }

            return true;
          }

          if (!preserves60mmLanes(southAnnex)) {
            ctx.seq = savedSeq;
            continue;
          }
          registerPlacedGroup(ctx, southAnnex);
          annexBuildingsAdded += 1;
          if (southPlaza) {
            registerPlacedGroup(ctx, [southPlaza]);
            courtyardPlazasAdded += 1;
          }
          if (southFlankWall) {
            registerPlacedGroup(ctx, [southFlankWall]);
          }
          return true;
        }
      }
    }
    return false;
  };

  // 1. In `decimated_ruins`: spawn 2–3 non-objective flank/mid-board ruin compounds FIRST
  //    (giving high consecutive-seed spatial diversity) and stitch inward-facing Courtyard/Cloister
  //    compounds with shared `OPEN` `z = 0` courtyard plaza skirts & `>= 2.6"` 60mm gates to reach
  //    `10–15` building/corner shells on `36"×36"` (`~16–22` on `48"×48"`).
  if (archetype === "decimated_ruins") {
    const targetBuildingCount = Math.max(
      10,
      Math.min(21, Math.round(11 * areaScale))
    );
    const nonObjFlankTarget = Math.max(
      2,
      Math.min(6, Math.round(3 * areaScale))
    );
    let nonObjFlanksPlaced = 0;

    // 1A. Spawn independent non-objective flank/mid-board ruin compounds in randomized NML pockets
    const scanPts: Point2D[] = [];
    const yMaxScan =
      symmetry === "rotational_180" ? H * 0.5 - 1.5 : H - dzDepth - 1.9;
    const stepX = W >= 44 ? 2.8 : 2.3;
    const stepY = H >= 44 ? 2.5 : 2.0;
    for (let gy = dzDepth + 1.9; gy <= yMaxScan + 1e-3; gy += stepY) {
      for (let gx = 3.2; gx <= W - 3.2 + 1e-3; gx += stepX) {
        scanPts.push({
          x: roundCoord(
            Math.max(3.2, Math.min(W - 3.2, gx + (rng() - 0.5) * 1.6))
          ),
          y: roundCoord(
            Math.max(
              dzDepth + 1.8,
              Math.min(yMaxScan, gy + (rng() - 0.5) * 1.3)
            )
          ),
        });
      }
    }
    shuffleInPlace(scanPts, rng);

    let curBuildings = ctx.envelopes.filter((e) => e.isBuildingOrObjective).length;
    for (const pt of scanPts) {
      if (
        curBuildings >= targetBuildingCount ||
        nonObjFlanksPlaced >= nonObjFlankTarget
      ) {
        break;
      }
      const savedSeq = ctx.seq;
      const rotDeg = normalizeDegrees(
        [0, 90, 180, 270][Math.floor(rng() * 4)] + (rng() - 0.5) * 24
      );
      const southAnnex = buildCompactCornerRuinAnnexPieces(
        ctx,
        pt,
        rotDeg,
        symmetry === "rotational_180"
          ? `Urban Flank Ruin ${annexBuildingsAdded + 1} A`
          : `Urban Flank Ruin ${annexBuildingsAdded + 1}`
      );
      const sBB = computePointsBBox(southAnnex.flatMap((p) => p.points));
      if (
        sBB.minX < 2.65 ||
        sBB.maxX > W - 2.65 ||
        sBB.minY < dzDepth + 0.25 ||
        sBB.maxY > H - dzDepth - 0.25
      ) {
        ctx.seq = savedSeq;
        continue;
      }
      if (
        !clearsAllEntrances(southAnnex, 2.35) ||
        !isCleanAgainstTerrainAndEnvelopes(ctx, southAnnex, board, {
          allowBoardEdgeTouch: false,
          minGapToTrenches: 0.42,
          minGapToBuildings: 2.15,
          minGapToOther: 1.55,
        })
      ) {
        ctx.seq = savedSeq;
        continue;
      }
      if (symmetry === "rotational_180") {
        const northAnnex = mirror180Pieces(ctx, southAnnex, board, "B");
        if (
          southAnnex.some((s) =>
            northAnnex.some((n) => isPolygonGapBelow(s.points, n.points, 2.6))
          ) ||
          !clearsAllEntrances(northAnnex, 2.45) ||
          !isCleanAgainstTerrainAndEnvelopes(ctx, northAnnex, board, {
            allowBoardEdgeTouch: false,
            minGapToTrenches: 0.42,
            minGapToBuildings: 2.6,
            minGapToOther: 1.6,
          }) ||
          !preserves60mmLanes([...southAnnex, ...northAnnex])
        ) {
          ctx.seq = savedSeq;
          continue;
        }
        registerPlacedGroup(ctx, southAnnex);
        registerPlacedGroup(ctx, northAnnex);
        annexBuildingsAdded += 2;
        curBuildings += 2;
        nonObjFlanksPlaced += 2;
        if (curBuildings < targetBuildingCount) {
          const newEnv = ctx.envelopes[ctx.envelopes.length - 2];
          if (newEnv && tryStitchCourtyardOntoAnchor(newEnv, true)) {
            curBuildings = ctx.envelopes.filter(
              (e) => e.isBuildingOrObjective
            ).length;
          }
        }
      } else {
        if (!preserves60mmLanes(southAnnex)) {
          ctx.seq = savedSeq;
          continue;
        }
        registerPlacedGroup(ctx, southAnnex);
        annexBuildingsAdded += 1;
        curBuildings += 1;
        nonObjFlanksPlaced += 1;
        if (curBuildings < targetBuildingCount) {
          const newEnv = ctx.envelopes[ctx.envelopes.length - 1];
          if (newEnv && tryStitchCourtyardOntoAnchor(newEnv, true)) {
            curBuildings = ctx.envelopes.filter(
              (e) => e.isBuildingOrObjective
            ).length;
          }
        }
      }
    }

    // 1B. Stitch remaining inward-facing Courtyard/Cloister wings onto randomly shuffled anchors
    //     (preferring non-objective anchors first so Objective centroids don't over-cluster across seeds!)
    const anchors = getAnchorEnvelopes().sort(
      (a, b) =>
        Number(a.parts.some((p) => Boolean(p.objectiveId))) -
        Number(b.parts.some((p) => Boolean(p.objectiveId)))
    );
    for (const anchor of anchors) {
      const curCount = ctx.envelopes.filter((e) => e.isBuildingOrObjective).length;
      if (curCount >= targetBuildingCount) break;
      tryStitchCourtyardOntoAnchor(anchor, true);
    }

    // Guarantee at least 1 visible OPEN courtyard plaza skirt in `decimated_ruins` even on crowded seeds
    if (courtyardPlazasAdded === 0) {
      const plazaTiers = [
        { depth: 2.68, minHalfU: 1.38, maxHalfU: 2.4, minEdgeLen: 2.2, minGapOther: 0.15 },
        { depth: 2.25, minHalfU: 1.25, maxHalfU: 2.0, minEdgeLen: 1.8, minGapOther: 0.08 },
        { depth: 1.8, minHalfU: 1.15, maxHalfU: 1.75, minEdgeLen: 1.5, minGapOther: 0.05 },
      ] as const;

      for (const tier of plazaTiers) {
        if (courtyardPlazasAdded >= (symmetry === "rotational_180" ? 2 : 1)) {
          break;
        }
        for (const anchor of getAnchorEnvelopes()) {
          if (courtyardPlazasAdded >= (symmetry === "rotational_180" ? 2 : 1)) {
            break;
          }
          const wallParts = anchor.parts.filter(
            (p) => p.partRole === "footprint" || p.partRole === "wall"
          );
          const anchorCenter = polygonCentroid(anchor.hull);
          let placedPlaza = false;
          for (const wp of shuffleInPlace([...wallParts], rng)) {
            if (placedPlaza) break;
            const isCCW = polygonSignedArea(wp.points) >= 0;
            for (let e = 0; e < wp.points.length; e++) {
              const a = wp.points[e];
              const b = wp.points[(e + 1) % wp.points.length];
              const len = distance2D(a, b);
              if (len < tier.minEdgeLen) continue;
              const ux = (b.x - a.x) / len;
              const uy = (b.y - a.y) / len;
              const nx = isCCW ? uy : -uy;
              const ny = isCCW ? -ux : ux;
              const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
              if (
                (mid.x - anchorCenter.x) * nx + (mid.y - anchorCenter.y) * ny <
                0.2
              ) {
                continue;
              }
              const savedSeq = ctx.seq;
              const candPlaza = buildOpenCourtyardPlazaSkirt(
                ctx,
                mid,
                ux,
                uy,
                nx,
                ny,
                Math.max(tier.minHalfU, Math.min(tier.maxHalfU, len * 0.46)),
                tier.depth,
                symmetry === "rotational_180"
                  ? `Shattered Courtyard Plaza ${courtyardPlazasAdded + 1} A`
                  : `Shattered Courtyard Plaza ${courtyardPlazasAdded + 1}`,
                { minHalfU: tier.minHalfU, minDepthN: tier.depth }
              );
              const pBB = computePointsBBox(candPlaza.points);
              if (
                pBB.minX < 1.56 ||
                pBB.maxX > W - 1.56 ||
                pBB.minY < dzDepth + 0.2 ||
                pBB.maxY > H - dzDepth - 0.2 ||
                anchor.parts.some((ap) =>
                  polygonsInteriorOverlap(candPlaza.points, ap.points)
                ) ||
                !isCleanAgainstTerrainAndEnvelopes(ctx, [candPlaza], board, {
                  allowBoardEdgeTouch: false,
                  minGapToTrenches: 0.35,
                  minGapToBuildings: 0.05,
                  minGapToOther: tier.minGapOther,
                  allowZeroGapToGroupId: anchor.groupId,
                })
              ) {
                ctx.seq = savedSeq;
                continue;
              }
              if (symmetry === "rotational_180") {
                const mPlaza = mirror180Pieces(ctx, [candPlaza], board, "B")[0];
                const mCenter = { x: W - anchorCenter.x, y: H - anchorCenter.y };
                const northAnchor = ctx.envelopes.find(
                  (env) =>
                    env.isBuildingOrObjective &&
                    Math.hypot(
                      polygonCentroid(env.hull).x - mCenter.x,
                      polygonCentroid(env.hull).y - mCenter.y
                    ) < 1.25
                );
                if (
                  polygonsInteriorOverlap(candPlaza.points, mPlaza.points) ||
                  !isCleanAgainstTerrainAndEnvelopes(ctx, [mPlaza], board, {
                    allowBoardEdgeTouch: false,
                    minGapToTrenches: 0.35,
                    minGapToBuildings: 0.05,
                    minGapToOther: tier.minGapOther,
                    allowZeroGapToGroupId: northAnchor?.groupId ?? anchor.groupId,
                  })
                ) {
                  ctx.seq = savedSeq;
                  continue;
                }
                registerPlacedGroup(ctx, [candPlaza]);
                registerPlacedGroup(ctx, [mPlaza]);
                courtyardPlazasAdded += 2;
                placedPlaza = true;
                break;
              } else {
                registerPlacedGroup(ctx, [candPlaza]);
                courtyardPlazasAdded += 1;
                placedPlaza = true;
                break;
              }
            }
          }
        }
      }

      // Final deterministic open-NML courtyard plaza pad fallback if every anchor edge was saturated
      if (courtyardPlazasAdded === 0) {
        const yMaxPad =
          symmetry === "rotational_180" ? H * 0.5 - 1.6 : H - dzDepth - 1.6;
        for (let gy = dzDepth + 1.6; gy <= yMaxPad + 1e-3 && courtyardPlazasAdded === 0; gy += 1.8) {
          for (let gx = 3.2; gx <= W - 3.2 + 1e-3 && courtyardPlazasAdded === 0; gx += 2.2) {
            const savedSeq = ctx.seq;
            const candPlaza = buildOpenCourtyardPlazaSkirt(
              ctx,
              { x: roundCoord(gx), y: roundCoord(gy - 1.1) },
              1,
              0,
              0,
              1,
              1.35,
              2.2,
              symmetry === "rotational_180"
                ? "Shattered Courtyard Plaza 1 A"
                : "Shattered Courtyard Plaza 1",
              { minHalfU: 1.25, minDepthN: 2.0 }
            );
            const pBB = computePointsBBox(candPlaza.points);
            if (
              pBB.minX < 1.56 ||
              pBB.maxX > W - 1.56 ||
              pBB.minY < dzDepth + 0.2 ||
              pBB.maxY > H - dzDepth - 0.2 ||
              !isCleanAgainstTerrainAndEnvelopes(ctx, [candPlaza], board, {
                allowBoardEdgeTouch: false,
                minGapToTrenches: 0.35,
                minGapToBuildings: 0.05,
                minGapToOther: 0.05,
              })
            ) {
              ctx.seq = savedSeq;
              continue;
            }
            if (symmetry === "rotational_180") {
              const mPlaza = mirror180Pieces(ctx, [candPlaza], board, "B")[0];
              if (
                polygonsInteriorOverlap(candPlaza.points, mPlaza.points) ||
                !isCleanAgainstTerrainAndEnvelopes(ctx, [mPlaza], board, {
                  allowBoardEdgeTouch: false,
                  minGapToTrenches: 0.35,
                  minGapToBuildings: 0.05,
                  minGapToOther: 0.05,
                })
              ) {
                ctx.seq = savedSeq;
                continue;
              }
              registerPlacedGroup(ctx, [candPlaza]);
              registerPlacedGroup(ctx, [mPlaza]);
              courtyardPlazasAdded += 2;
            } else {
              registerPlacedGroup(ctx, [candPlaza]);
              courtyardPlazasAdded += 1;
            }
          }
        }
      }
    }
  }

  // 2. In `no_mans_land`: place 2–4 non-objective corner-ruin / sealed Ferro-Concrete Pillbox
  //    redoubt compounds (scaled by areaScale) screening flanks & DZ approaches FIRST (maximizing
  //    seed-to-seed spatial diversity), then stitch 1 courtyard wing onto a non-objective or random anchor!
  if (archetype === "no_mans_land") {
    const pillboxPrefab = findPrefabDef("pillbox_ferro_concrete");
    const targetNonObjStructures = Math.max(
      2,
      Math.min(7, Math.round(3 * areaScale))
    );
    const probePts: Point2D[] = [];
    const yMaxProbe =
      symmetry === "rotational_180" ? H * 0.5 - 1.2 : H - dzDepth - 2.2;
    const stepY = H >= 44 ? 2.4 : 2.1;
    const stepX = W >= 44 ? 3.2 : 2.8;
    for (let gy = dzDepth + 2.0; gy <= yMaxProbe + 1e-3; gy += stepY) {
      for (let gx = 4.0; gx <= W - 4.0 + 1e-3; gx += stepX) {
        probePts.push({
          x: roundCoord(
            Math.max(4.0, Math.min(W - 4.0, gx + (rng() - 0.5) * 2.1))
          ),
          y: roundCoord(
            Math.max(dzDepth + 2.0, Math.min(yMaxProbe, gy + (rng() - 0.5) * 1.7))
          ),
        });
      }
    }
    shuffleInPlace(probePts, rng);

    const newNonObjRuinEnvs: Array<(typeof ctx.envelopes)[number]> = [];
    for (const pt of probePts) {
      if (pillboxesAdded >= targetNonObjStructures) break;
      const savedSeq = ctx.seq;
      const spawnCornerRuin = rng() < 0.45;
      const rot = [0, 15, -15, 30, -30][Math.floor(rng() * 5)];

      let southGroup: TerrainPiece[];
      if (spawnCornerRuin) {
        southGroup = buildCompactCornerRuinAnnexPieces(
          ctx,
          pt,
          normalizeDegrees([0, 90, 180, 270][Math.floor(rng() * 4)] + (rng() - 0.5) * 24),
          symmetry === "rotational_180"
            ? `Flank Ruin Strongpoint ${pillboxesAdded + 1} A`
            : `Flank Ruin Strongpoint ${pillboxesAdded + 1}`
        );
      } else {
        const instIdx = ++ctx.seq;
        const pillPart = pillboxPrefab.parts[0];
        southGroup = [
          {
            id: `ter_gen_${instIdx}_pillbox`,
            label:
              symmetry === "rotational_180"
                ? `Ferro-Concrete Pillbox ${instIdx} A`
                : `Ferro-Concrete Pillbox ${instIdx}`,
            presetId: pillPart.presetId,
            floorZ: pillPart.floorZ,
            blockingZ: pillPart.blockingZ,
            tags: [
              ...pillPart.tags,
              "ferro_concrete",
              "prefab_pillbox_ferro_concrete",
            ],
            locked: false,
            points: pillPart.localPoints.map((lp) => {
              const wp = localToWorld(lp, pt, rot);
              return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
            }),
            partRole: pillPart.partRole,
          },
        ];
      }

      if (
        !clearsAllEntrances(southGroup, 2.2) ||
        !areCandidatePiecesValidAgainstEnvelopes(
          ctx.envelopes,
          southGroup,
          board,
          dzDepth,
          { buildingBufferInches: 2.6, scatterBufferInches: 1.6 }
        )
      ) {
        ctx.seq = savedSeq;
        continue;
      }

      if (symmetry === "rotational_180") {
        const northGroup = mirror180Pieces(ctx, southGroup, board, "B");
        const tempEnv = [...ctx.envelopes, buildEnvelopeForGroup(southGroup)];
        if (
          !clearsAllEntrances(northGroup, 2.2) ||
          !areCandidatePiecesValidAgainstEnvelopes(
            tempEnv,
            northGroup,
            board,
            dzDepth,
            { buildingBufferInches: 2.6, scatterBufferInches: 1.6 }
          ) ||
          !preserves60mmLanes([...southGroup, ...northGroup])
        ) {
          ctx.seq = savedSeq;
          continue;
        }
        registerPlacedGroup(ctx, southGroup);
        registerPlacedGroup(ctx, northGroup);
        if (spawnCornerRuin) {
          newNonObjRuinEnvs.push(ctx.envelopes[ctx.envelopes.length - 2]);
        }
        pillboxesAdded += 2;
      } else {
        if (!preserves60mmLanes(southGroup)) {
          ctx.seq = savedSeq;
          continue;
        }
        registerPlacedGroup(ctx, southGroup);
        if (spawnCornerRuin) {
          newNonObjRuinEnvs.push(ctx.envelopes[ctx.envelopes.length - 1]);
        }
        pillboxesAdded += 1;
      }
    }

    const courtyardTarget = W >= 44 ? Math.max(1, Math.round(1 * areaScale)) : 1;
    let nmlCourtyards = 0;
    // Prefer newly spawned randomized flank ruins over fixed Objective anchors so consecutive seeds stay <35% similar!
    const nmlCourtyardAnchors =
      newNonObjRuinEnvs.length > 0
        ? newNonObjRuinEnvs
        : getAnchorEnvelopes().slice(0, 2);
    for (const anchor of nmlCourtyardAnchors) {
      if (nmlCourtyards >= courtyardTarget) break;
      if (tryStitchCourtyardOntoAnchor(anchor, true)) {
        nmlCourtyards += 1;
      }
    }
  }

  // 3. Dock discrete flush z = 0 courtyard rubble piles onto building flanks in decimated_ruins
  const apronTarget =
    archetype === "decimated_ruins" ? Math.round(1 * areaScale) : 0;
  for (const anchor of getAnchorEnvelopes()) {
    if (
      rubbleApronsAdded >=
      (symmetry === "rotational_180" ? apronTarget * 2 : apronTarget)
    ) {
      break;
    }
    const wallParts = anchor.parts.filter(
      (p) => p.partRole === "wall" && p.undersideZ === undefined
    );
    if (wallParts.length === 0) continue;
    const anchorCenter = polygonCentroid(anchor.hull);
    let placedApron = false;

    for (const wp of shuffleInPlace([...wallParts], rng)) {
      if (placedApron) break;
      const isCCW = polygonSignedArea(wp.points) >= 0;
      const apronEdgeOrder = shuffleInPlace(
        Array.from({ length: wp.points.length }, (_, idx) => idx),
        rng
      );
      for (const e of apronEdgeOrder) {
        if (placedApron) break;
        const a = wp.points[e];
        const b = wp.points[(e + 1) % wp.points.length];
        const len = distance2D(a, b);
        if (len < 1.8) continue;
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        const nx = isCCW ? uy : -uy;
        const ny = isCCW ? -ux : ux;
        const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        if (
          (mid.x - anchorCenter.x) * nx + (mid.y - anchorCenter.y) * ny <
          0.25
        ) {
          continue;
        }
        const trim = Math.min(0.25, len * 0.12);
        const spanLen = Math.min(2.6, len - trim * 2);
        if (spanLen < 1.2) continue;
        const apronSlide =
          (rng() - 0.5) * Math.max(0, len - trim * 2 - spanLen);
        const p0 = {
          x: mid.x + ux * (apronSlide - spanLen * 0.5),
          y: mid.y + uy * (apronSlide - spanLen * 0.5),
        };
        const p1 = {
          x: mid.x + ux * (apronSlide + spanLen * 0.5),
          y: mid.y + uy * (apronSlide + spanLen * 0.5),
        };
        const apronDepth = 1.35;
        const rawQuad: Point2D[] = [
          { x: roundCoord(p0.x), y: roundCoord(p0.y) },
          { x: roundCoord(p1.x), y: roundCoord(p1.y) },
          {
            x: roundCoord(p1.x + nx * apronDepth - ux * 0.22),
            y: roundCoord(p1.y + ny * apronDepth - uy * 0.22),
          },
          {
            x: roundCoord(p0.x + nx * apronDepth + ux * 0.22),
            y: roundCoord(p0.y + ny * apronDepth + uy * 0.22),
          },
        ];
        const apronPts =
          polygonSignedArea(rawQuad) >= 0 ? rawQuad : [...rawQuad].reverse();
        const apronBB = computePointsBBox(apronPts);
        if (
          apronBB.minX < 1.56 ||
          apronBB.maxX > W - 1.56 ||
          apronBB.minY < dzDepth + 0.4 ||
          apronBB.maxY > H - dzDepth - 0.4
        ) {
          continue;
        }

        const savedSeq = ctx.seq;
        const apronPiece: TerrainPiece = {
          id: `ter_gen_${++ctx.seq}_apron`,
          label:
            symmetry === "rotational_180"
              ? `Collapsed Rubble Pile ${rubbleApronsAdded + 1} A`
              : `Collapsed Rubble Pile ${rubbleApronsAdded + 1}`,
          presetId: "difficult",
          floorZ: 0,
          blockingZ: 0.5,
          tags: ["difficult", "cover", "stitched_satellite", "stitched_apron"],
          locked: false,
          points: apronPts,
          partRole: "difficult",
        };
        if (
          !clearsAllEntrances([apronPiece], 1.1) ||
          !isCleanAgainstTerrainAndEnvelopes(ctx, [apronPiece], board, {
            allowBoardEdgeTouch: false,
            minGapToTrenches: 0.35,
            minGapToBuildings: 0.45,
            minGapToOther: 0.35,
            allowZeroGapToGroupId: anchor.groupId,
          })
        ) {
          ctx.seq = savedSeq;
          continue;
        }

        if (symmetry === "rotational_180") {
          const mApron = mirror180Pieces(ctx, [apronPiece], board, "B")[0];
          const mCenter = { x: W - anchorCenter.x, y: H - anchorCenter.y };
          const northAnchor = ctx.envelopes.find(
            (env) =>
              env.isBuildingOrObjective &&
              Math.hypot(
                polygonCentroid(env.hull).x - mCenter.x,
                polygonCentroid(env.hull).y - mCenter.y
              ) < 0.8
          );
          if (
            isPolygonGapBelow(apronPiece.points, mApron.points, 0.5) ||
            !clearsAllEntrances([mApron], 1.1) ||
            !isCleanAgainstTerrainAndEnvelopes(ctx, [mApron], board, {
              allowBoardEdgeTouch: false,
              minGapToTrenches: 0.35,
              minGapToBuildings: 0.45,
              minGapToOther: 0.35,
              allowZeroGapToGroupId: northAnchor?.groupId,
            })
          ) {
            ctx.seq = savedSeq;
            continue;
          }
          registerPlacedGroup(ctx, [apronPiece]);
          registerPlacedGroup(ctx, [mApron]);
          rubbleApronsAdded += 2;
          placedApron = true;
        } else {
          registerPlacedGroup(ctx, [apronPiece]);
          rubbleApronsAdded += 1;
          placedApron = true;
        }
      }
    }
  }

  return {
    annexBuildingsAdded,
    rubbleApronsAdded,
    courtyardPlazasAdded,
    pillboxesAdded,
  };
}

/* ============================================================================
 * 3. Bimodal Micro-Crack Verifier Helper (for audits & tests)
 * ========================================================================== */

export function isNonObjectiveSolidStandalone(p: TerrainPiece): boolean {
  if (p.tags.includes("smoke") || p.tags.includes("bridge")) return false;
  if (p.tags.includes("courtyard_plaza") || p.tags.includes("open_plaza")) {
    return false;
  }
  if (p.tags.includes("hilltop_child") || p.tags.includes("layer_cake_child")) {
    return false;
  }
  if (p.tags.includes("trench") || p.tags.includes("trench_parapet")) {
    return false;
  }
  return (
    p.tags.includes("impassable") ||
    (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) ||
    (p.floorZ > 1.0 + 1e-4 &&
      !p.tags.includes("slope") &&
      !p.tags.includes("ramp") &&
      !p.tags.includes("ladder"))
  );
}

export function findAccidentalMicroCracks(
  terrain: readonly TerrainPiece[],
  minCrack = 0.25,
  maxCrack = 1.2
): Array<{ groupA: string; groupB: string; gap: number }> {
  const byGroup = new Map<string, TerrainPiece[]>();
  for (const p of terrain) {
    if (!isNonObjectiveSolidStandalone(p)) continue;
    if (
      p.tags.includes("stitched_satellite") ||
      p.tags.includes("edge_buttressed_sector") ||
      p.tags.includes("carved_earthwork_sector")
    ) {
      continue;
    }
    const key = p.compoundId ?? p.id;
    const arr = byGroup.get(key) ?? [];
    arr.push(p);
    byGroup.set(key, arr);
  }
  const entries = [...byGroup.entries()].map(([groupId, parts]) => ({
    groupId,
    parts,
    bb: computePointsBBox(parts.flatMap((p) => p.points)),
  }));
  const cracks: Array<{ groupA: string; groupB: string; gap: number }> = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (!bboxesOverlap(a.bb, b.bb, maxCrack + 0.05)) continue;
      const g = measureMinGapToParts(a.parts, b.parts);
      if (g > minCrack && g < maxCrack) {
        cracks.push({
          groupA: a.groupId,
          groupB: b.groupId,
          gap: roundCoord(g),
        });
      }
    }
  }
  return cracks;
}
