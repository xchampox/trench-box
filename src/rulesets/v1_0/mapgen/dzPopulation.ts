import {
  distanceToPolygonEdges,
  isNonStandableBarrierPiece,
  localToWorld,
  normalizeDegrees,
  pointInPolygon,
  roundCoord,
} from "../../../engine/geometry";
import type {
  BattlefieldArchetypeId,
  BoardConfig,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
} from "../../../engine/types";
import { attachEarthworkRimParapets, computeBoardAreaScale } from "./compoundStitcher";
import {
  type BBox2D,
  bboxesOverlap,
  computePointsBBox,
  isPolygonGapBelow,
  mirror180Pieces,
  type PrefabSpawnContext,
  polygonSignedArea,
  registerPlacedGroup,
  shuffleInPlace,
  tryPlaceSymmetryAwarePrefab,
} from "./organicVariation";

/* ============================================================================
 * Deployment Zone Walkability, Rear-Edge Clearance & Exit-Lane Auditor
 * ========================================================================== */

export interface SideDzPlayabilityMetrics {
  walkableRatio: number;
  rearEdgeClearRatio: number;
  independentExitLanes: number;
}

export interface DzPlayabilityAuditReport {
  south: SideDzPlayabilityMetrics;
  north: SideDzPlayabilityMetrics;
}

function isDzBlockingPiece(p: TerrainPiece): boolean {
  if (p.tags.includes("smoke")) return false;
  if (p.tags.includes("dangerous")) return true;
  if (p.tags.includes("impassable")) return true;
  if (p.undersideZ !== undefined && p.undersideZ >= 2.5 - 1e-4) return false;
  if (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) return true;
  return false;
}

function isExitCorridorBlocker(p: TerrainPiece): boolean {
  if (p.tags.includes("smoke")) return false;
  if (p.tags.includes("dangerous")) return true;
  if (p.tags.includes("impassable")) return true;
  if (p.undersideZ !== undefined && p.undersideZ >= 2.5 - 1e-4) return false;
  if (isNonStandableBarrierPiece(p) && p.blockingZ > 1.0 + 1e-4) return true;
  // Sheer elevation > 1.0" without Open ramp/slope/ladder/trench_wall requires a Risky Climb
  if (
    p.floorZ > 1.0 + 1e-4 &&
    !p.tags.includes("trench") &&
    !p.tags.includes("trench_wall") &&
    !p.tags.includes("slope") &&
    !p.tags.includes("ramp") &&
    !p.tags.includes("ladder")
  ) {
    return true;
  }
  return false;
}

/**
 * Evaluates Deployment Zone playability for both South and North DZs:
 *  - `walkableRatio` (`>= 0.60`): fraction of DZ area free of impassable/dangerous/non-standable blockers.
 *  - `rearEdgeClearRatio` (`>= 0.50`): fraction of rear board-edge reinforcement strip (`y in [0.5, 1.5]` / `[H-1.5, H-0.5]`) clear.
 *  - `independentExitLanes` (`>= 2`): number of independent `>= 3.0"`-wide (`60mm`-base safe, `0` sheer Risky Climbs)
 *    clear corridors crossing `y = dzDepth` / `y = H - dzDepth` from inside the DZ into No Man's Land.
 */
export function auditDeploymentZonePlayability(
  terrain: readonly TerrainPiece[],
  board: BoardConfig,
  dzDepth: number
): DzPlayabilityAuditReport {
  const W = board.width;
  const H = board.height;

  const dzBlockers: Array<{ piece: TerrainPiece; bb: BBox2D }> = [];
  const exitBlockers: Array<{ piece: TerrainPiece; bb: BBox2D }> = [];
  const southBandMaxY = dzDepth + 3.6;
  const northBandMinY = H - dzDepth - 3.6;
  for (let i = 0; i < terrain.length; i++) {
    const p = terrain[i];
    if (p.points.length < 3) continue;
    const isDzBlk = isDzBlockingPiece(p);
    const isExitBlk = isExitCorridorBlocker(p);
    if (!isDzBlk && !isExitBlk) continue;
    const bb = computePointsBBox(p.points);
    if (bb.minY > southBandMaxY && bb.maxY < northBandMinY) continue;
    if (isDzBlk && (bb.minY <= dzDepth + 0.6 || bb.maxY >= H - dzDepth - 0.6)) {
      dzBlockers.push({ piece: p, bb });
    }
    if (isExitBlk) exitBlockers.push({ piece: p, bb });
  }

  const hitsAny = (
    x: number,
    y: number,
    list: ReadonlyArray<{ piece: TerrainPiece; bb: BBox2D }>,
    pad = 0
  ): boolean => {
    const pt = { x, y };
    for (let i = 0; i < list.length; i++) {
      const { piece, bb } = list[i];
      if (
        x < bb.minX - pad ||
        x > bb.maxX + pad ||
        y < bb.minY - pad ||
        y > bb.maxY + pad
      ) {
        continue;
      }
      if (pointInPolygon(pt, piece.points)) return true;
      if (pad > 1e-4 && distanceToPolygonEdges(pt, piece.points) < pad) {
        return true;
      }
    }
    return false;
  };

  const evaluateSide = (isNorth: boolean): SideDzPlayabilityMetrics => {
    const yLo = isNorth ? H - dzDepth : 0;
    const yHi = isNorth ? H : dzDepth;

    // 1. Walkable DZ Area Ratio (1.0" grid inside [0.5, W - 0.5] x [yLo + 0.4, yHi - 0.4])
    let totalCells = 0;
    let walkableCells = 0;
    const step = 1.0;
    for (let y = yLo + 0.4; y <= yHi - 0.35; y += step) {
      for (let x = 0.5; x <= W - 0.45; x += step) {
        totalCells += 1;
        if (!hitsAny(x, y, dzBlockers, 0)) {
          walkableCells += 1;
        }
      }
    }
    const walkableRatio = totalCells > 0 ? walkableCells / totalCells : 1;

    // 2. Rear Board-Edge Reinforcement Clearance (y in [0.5, 1.5] for South, [H - 1.5, H - 0.5] for North)
    const rearY = isNorth ? H - 1.0 : 1.0;
    let rearTotal = 0;
    let rearClear = 0;
    for (let x = 1.0; x <= W - 1.0 + 1e-4; x += 0.75) {
      rearTotal += 1;
      if (!hitsAny(x, rearY, dzBlockers, 0.48)) {
        rearClear += 1;
      }
    }
    const rearEdgeClearRatio = rearTotal > 0 ? rearClear / rearTotal : 1;

    // 3. Independent >= 3.0"-wide 60mm Exit Lanes across y = dzDepth / y = H - dzDepth
    // Scan x in [1.5, W - 1.5] at 0.5" resolution; a point x is clear if the band
    // y in [lineY - 2.2, lineY + 2.2] has >= 1.5" half-width (3.0" total width) free of exitBlockers.
    const lineY = isNorth ? H - dzDepth : dzDepth;
    const sampleYs = [
      lineY - 2.0,
      lineY - 1.0,
      lineY,
      lineY + 1.0,
      lineY + 2.0,
    ].filter((y) => y >= 0.8 && y <= H - 0.8);

    const clearLaneCenters: number[] = [];
    for (let x = 1.6; x <= W - 1.6 + 1e-4; x += 0.5) {
      let laneClear = true;
      for (let yi = 0; yi < sampleYs.length; yi++) {
        if (hitsAny(x, sampleYs[yi], exitBlockers, 1.48)) {
          laneClear = false;
          break;
        }
      }
      if (laneClear) {
        clearLaneCenters.push(x);
      }
    }

    // Greedily count independent exit lanes separated by >= 3.0" center-to-center
    const chosenLanes: number[] = [];
    for (const cx of clearLaneCenters) {
      if (chosenLanes.every((prev) => Math.abs(cx - prev) >= 3.0 - 1e-3)) {
        chosenLanes.push(cx);
      }
    }

    return {
      walkableRatio: Number(walkableRatio.toFixed(4)),
      rearEdgeClearRatio: Number(rearEdgeClearRatio.toFixed(4)),
      independentExitLanes: chosenLanes.length,
    };
  };

  return {
    south: evaluateSide(false),
    north: evaluateSide(true),
  };
}

/* ============================================================================
 * Geometry Winding Guard & DZ Ramped Earthwork Cap Helpers (M7B.3)
 * ========================================================================== */

/**
 * Mirrors a local 2D polygon across the Y axis (`x -> -x`) AND reverses its
 * vertex order so CCW/CW polygon winding, outward wall normals, parapet
 * extrusions, and `pointInPolygon` checks remain 100% preserved.
 */
export function mirrorLocalPolygonX(pts: readonly Point2D[]): Point2D[] {
  return pts
    .map((p) => ({ x: roundCoord(-p.x), y: roundCoord(p.y) }))
    .reverse();
}

/**
 * Returns true if a terrain group represents a ramped raised earthwork slab
 * (such as `dz_earthwork`, `earthwork_artillery_berm`, or a ramped `earthwork_sector`).
 */
export function isRampedEarthworkGroup(parts: readonly TerrainPiece[]): boolean {
  if (parts.length === 0) return false;
  const hasRamp = parts.some(
    (p) => p.tags.includes("ramp") || p.tags.includes("slope")
  );
  if (!hasRamp) return false;
  return parts.some(
    (p) =>
      p.tags.includes("dz_earthwork") ||
      p.tags.includes("earthwork_sector") ||
      p.tags.includes("prefab_earthwork_artillery_berm") ||
      (p.tags.includes("raised_ground") &&
        !p.tags.includes("high_ground") &&
        !p.tags.includes("rocky_crag") &&
        !p.tags.includes("prefab_rocky_plateau"))
  );
}

/**
 * Counts distinct ramped raised earthwork groups overlapping the South DZ
 * (`y < dzDepth`) and North DZ (`y > board.height - dzDepth`).
 */
export function countDzRampedEarthworksBySide(
  terrain: readonly TerrainPiece[],
  board: BoardConfig,
  dzDepth: number
): { south: number; north: number } {
  const groups = new Map<string, TerrainPiece[]>();
  for (const p of terrain) {
    if (p.points.length < 3) continue;
    const key = p.compoundId ?? p.id;
    const arr = groups.get(key) ?? [];
    arr.push(p);
    groups.set(key, arr);
  }
  let south = 0;
  let north = 0;
  for (const parts of groups.values()) {
    if (!isRampedEarthworkGroup(parts)) continue;
    const allPts = parts.flatMap((p) => p.points);
    const bb = computePointsBBox(allPts);
    if (bb.minY < dzDepth - 0.1) south += 1;
    if (bb.maxY > board.height - dzDepth + 0.1) north += 1;
  }
  return { south, north };
}

/* ============================================================================
 * Compact Turn-0 Balcony-Deployable DZ Ruin & Raised Earthwork Builders
 * ========================================================================== */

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

function chamferRectPts(
  halfW: number,
  halfH: number,
  chamfer: number
): Point2D[] {
  const c = Math.max(0.25, Math.min(chamfer, halfW * 0.4, halfH * 0.4));
  return [
    { x: roundCoord(-halfW + c), y: roundCoord(-halfH) },
    { x: roundCoord(halfW - c), y: roundCoord(-halfH) },
    { x: roundCoord(halfW), y: roundCoord(-halfH + c) },
    { x: roundCoord(halfW), y: roundCoord(halfH - c) },
    { x: roundCoord(halfW - c), y: roundCoord(halfH) },
    { x: roundCoord(-halfW + c), y: roundCoord(halfH) },
    { x: roundCoord(-halfW), y: roundCoord(halfH - c) },
    { x: roundCoord(-halfW), y: roundCoord(-halfH + c) },
  ];
}

/**
 * Compact `4.4" × 3.8"` (or `4.8" × 3.8"` courtyard) DZ Ruined Building:
 *  - Local `+Y` faces the enemy Deployment Zone (solid `5.2"` front-corner L-wall shields Turn-1 LoS).
 *  - Local `-Y` faces the friendly rear edge (100% open ground entry + `+3.0"` balcony extending down
 *    to `y = -1.75"`, keeping `>= 1.5"` clear walkable `0"` interior and `+3.0"` balcony depth wholly
 *    inside `y <= dzDepth` even when straddling the `6"` DZ line!).
 *  - All corners `>= 90°`, footprint width `>= 3.8"` (`>= 2.4"` Anti-Wedge clean).
 */
export function buildCompactDzRuinPieces(
  ctx: PrefabSpawnContext,
  center: Point2D,
  rotDeg: number,
  variant: "corner" | "courtyard" | "mini",
  label: string,
  mirrorX: boolean
): TerrainPiece[] {
  const idx = ++ctx.seq;
  const compoundId = `cmp_gen_${idx}_dzruin`;
  const rot = normalizeDegrees(rotDeg);
  const halfW = variant === "courtyard" ? 2.4 : variant === "mini" ? 1.8 : 2.15;
  const halfH = variant === "mini" ? 1.6 : 1.85; // 3.2"–3.7" total depth (fits inside y in [1.65", 5.55"] or straddles y=6")

  const mapPts = (pts: readonly Point2D[]): Point2D[] => {
    const localPts = mirrorX ? mirrorLocalPolygonX(pts) : pts;
    const mapped = localPts.map((p) => {
      const wp = localToWorld(p, center, rot);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    return polygonSignedArea(mapped) >= 0 ? mapped : [...mapped].reverse();
  };

  // Solid front-facing L-wall along +Y (enemy side) and one flank edge (`x = -halfW`), thickness 0.42"
  const frontWallPts = mapPts([
    { x: -halfW, y: halfH - 0.42 },
    { x: halfW, y: halfH - 0.42 },
    { x: halfW, y: halfH },
    { x: -halfW, y: halfH },
  ]);
  const flankWallPts = mapPts([
    { x: -halfW, y: -halfH + 0.35 },
    { x: -halfW + 0.42, y: -halfH + 0.35 },
    { x: -halfW + 0.42, y: halfH - 0.42 },
    { x: -halfW, y: halfH - 0.42 },
  ]);

  // Sleek walkable +3.0" rear corner loft (`1.56" × 1.65"` -> >= 1.55" depth wholly inside DZ for Turn-0
  // 25mm–32mm balcony deployment!), while leaving >= 65% of the 0" ground floor open behind the 5.2" front
  // curtain wall so staging models enjoy full blind LoS cover on the ground floor too!
  const deckMinX = -halfW + 0.42;
  const deckMaxX = Math.min(halfW - 0.8, -halfW + 1.98);
  const deckPts = mapPts(rectPts(deckMinX, -halfH + 0.1, deckMaxX, -halfH + 1.75));

  // Open 0"->+3.0" interior assault ladder along the balcony's open inner edge
  const ladderPts = mapPts(rectPts(deckMaxX, -1.25, deckMaxX + 0.62, -0.05));

  // Optional low front window sill / rubble cover in the open ground courtyard half (`x > deckMaxX`)
  const parts: TerrainPiece[] = [
    {
      id: `ter_gen_${idx}_1`,
      label: `${label} • Ground Floor (0")`,
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["cover", "dz_terrain", "dz_ruin", "ruined_building"],
      locked: false,
      points: mapPts(rectPts(-halfW, -halfH, halfW, halfH)),
      compoundId,
      compoundLabel: label,
      partRole: "footprint",
    },
    {
      id: `ter_gen_${idx}_2`,
      label: `${label} • Upper Balcony (+3.0")`,
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: [
        "elevated",
        "climbable",
        "cover",
        "dz_terrain",
        "dz_ruin",
        "ruined_building",
      ],
      locked: false,
      points: deckPts,
      compoundId,
      compoundLabel: label,
      partRole: "floor",
    },
    {
      id: `ter_gen_${idx}_3`,
      label: `${label} • Front Curtain Wall (5.2" Solid)`,
      presetId: "landmark",
      floorZ: 5.2,
      blockingZ: 5.2,
      tags: [
        "impassable",
        "blocking",
        "cover",
        "wall",
        "dz_terrain",
        "dz_ruin",
        "ruined_building",
      ],
      locked: false,
      points: frontWallPts,
      compoundId,
      compoundLabel: label,
      partRole: "wall",
    },
    {
      id: `ter_gen_${idx}_4`,
      label: `${label} • Flank Wall (5.0" Solid)`,
      presetId: "landmark",
      floorZ: 5.0,
      blockingZ: 5.0,
      tags: [
        "impassable",
        "blocking",
        "cover",
        "wall",
        "dz_terrain",
        "dz_ruin",
        "ruined_building",
      ],
      locked: false,
      points: flankWallPts,
      compoundId,
      compoundLabel: label,
      partRole: "wall",
    },
    {
      id: `ter_gen_${idx}_5`,
      label: `${label} • Interior Stairs (0"→+3" Open)`,
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0.5,
      tags: ["ladder", "stairs", "climb_device", "cover", "dz_terrain", "dz_ruin"],
      locked: false,
      points: ladderPts,
      compoundId,
      compoundLabel: label,
      partRole: "ladder",
    },
  ];

  return parts;
}

function buildCompactDzEarthworkPieces(
  ctx: PrefabSpawnContext,
  center: Point2D,
  isNorth: boolean,
  label: string
): { plateau: TerrainPiece; ramp: TerrainPiece } {
  const idx = ++ctx.seq;
  const compoundId = `cmp_gen_${idx}_dzearth`;
  const halfW = 1.85; // 3.7" wide
  const halfH = 1.15; // 2.3" deep (compact so DZ staging slots stay >= 8 while still giving elevated +2.0" cover!)
  const rot = isNorth ? 180 : 0;

  const toWorld = (pts: readonly Point2D[]): Point2D[] => {
    const out = pts.map((p) => {
      const wp = localToWorld(p, center, rot);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    });
    return polygonSignedArea(out) >= 0 ? out : [...out].reverse();
  };

  const plateau: TerrainPiece = {
    id: `ter_gen_${idx}_1`,
    label: `${label} (+2.0")`,
    presetId: "ruin",
    floorZ: 2.0,
    blockingZ: 2.0,
    tags: [
      "elevated",
      "cover",
      "blocking",
      "trench_wall",
      "raised_ground",
      "dz_terrain",
      "dz_earthwork",
    ],
    locked: false,
    points: toWorld(chamferRectPts(halfW, halfH, 0.45)),
    compoundId,
    compoundLabel: label,
    partRole: "bank",
  };

  // Docked Open ramp on the rear/inner flank (`x in [halfW, halfW + 1.05]` or rear)
  // Place ramp on the inner side facing toward board center X so it never clips the y=1.55 outer margin!
  const rampOnRight = center.x < 18;
  const rampLocal = rampOnRight
    ? rectPts(halfW, -0.85, halfW + 1.05, 0.85)
    : rectPts(-halfW - 1.05, -0.85, -halfW, 0.85);
  const ramp: TerrainPiece = {
    id: `ter_gen_${idx}_2`,
    label: `${label} • Approach Ramp (+1.0")`,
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
      "dz_terrain",
      "dz_earthwork",
    ],
    locked: false,
    points: toWorld(rampLocal),
    compoundId,
    compoundLabel: label,
    partRole: "floor",
  };

  return { plateau, ramp };
}

/* ============================================================================
 * Main Deployment Zone Populator (Rulebook pp. 29, 32, 77)
 * ========================================================================== */

export function populateDeploymentZones(
  ctx: PrefabSpawnContext,
  board: BoardConfig,
  dzDepth: number,
  archetype: BattlefieldArchetypeId,
  symmetry: MatchSymmetryMode,
  rng: () => number,
  opts?: {
    scenarioLayout?: string;
  }
): {
  dzRuinsPlaced: number;
  dzEarthworksPlaced: number;
  dzCoverPlaced: number;
} {
  const W = board.width;
  const H = board.height;
  const areaScale = computeBoardAreaScale(board);
  const isFromBelow4In = dzDepth <= 4.5;
  const isMirror180 = symmetry === "rotational_180";

  let dzRuinsPlaced = 0;
  let dzEarthworksPlaced = 0;
  let dzCoverPlaced = 0;

  const isPlayabilityStillHealthy = (): boolean => {
    const rep = auditDeploymentZonePlayability(ctx.terrain, board, dzDepth);
    return (
      rep.south.walkableRatio >= 0.62 &&
      rep.north.walkableRatio >= 0.62 &&
      rep.south.rearEdgeClearRatio >= 0.52 &&
      rep.north.rearEdgeClearRatio >= 0.52 &&
      rep.south.independentExitLanes >= 2 &&
      rep.north.independentExitLanes >= 2
    );
  };

  const isCleanDzPlacement = (
    pieces: readonly TerrainPiece[],
    minBuildingGap: number,
    minTrenchGap: number,
    minOtherGap: number
  ): boolean => {
    if (pieces.length === 0) return false;
    const boxes = pieces.map((p) => computePointsBBox(p.points));
    for (let i = 0; i < boxes.length; i++) {
      const bb = boxes[i];
      if (
        bb.minX < 1.58 ||
        bb.maxX > W - 1.58 ||
        bb.minY < 1.58 ||
        bb.maxY > H - 1.58
      ) {
        return false;
      }
    }
    for (const ex of ctx.envelopes) {
      const isIchor = ex.parts.some((p) => p.tags.includes("ichor_pit"));
      const reqGap = isIchor
        ? 1.05
        : ex.isTrench
        ? minTrenchGap
        : ex.isBuildingOrObjective
        ? minBuildingGap
        : ex.isSolid60mmBlocker
        ? minOtherGap
        : 0.35;
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        const pBB = boxes[i];
        if (!bboxesOverlap(pBB, ex.bbox, reqGap + 0.03)) continue;
        for (let ei = 0; ei < ex.parts.length; ei++) {
          const epBB = ex.partBBoxes[ei];
          if (!bboxesOverlap(pBB, epBB, reqGap + 0.02)) continue;
          if (isPolygonGapBelow(p.points, ex.parts[ei].points, reqGap, pBB, epBB)) {
            return false;
          }
        }
      }
    }
    return true;
  };

  // Compute organic continuous X-flank anchors across [4.4, W - 4.4] so exit lanes stay wide open
  // and consecutive seeds never repeat fixed DZ slot centroids!
  const buildFlankXSlots = (): number[] => {
    const slotCount = W >= 44 ? 7 : 6;
    const minX = 4.6;
    const maxX = W - 4.6;
    const bandW = (maxX - minX) / slotCount;
    const phaseShift = (rng() - 0.5) * bandW * 0.9;
    const out: number[] = [];
    for (let i = 0; i < slotCount; i++) {
      const base = minX + (i + 0.5) * bandW + phaseShift;
      const jitter = (rng() - 0.5) * bandW * 0.85;
      out.push(roundCoord(Math.max(4.4, Math.min(W - 4.4, base + jitter))));
    }
    return shuffleInPlace(out, rng);
  };

  const commitDzPiecesWithGuard = (
    southPieces: TerrainPiece[],
    northPieces: TerrainPiece[] | null,
    onCommitted?: (s: TerrainPiece[], n: TerrainPiece[] | null) => void
  ): boolean => {
    const savedLen = ctx.terrain.length;
    const savedEnv = ctx.envelopes.length;
    const savedSeq = ctx.seq;

    registerPlacedGroup(ctx, southPieces);
    if (northPieces && northPieces.length > 0) {
      registerPlacedGroup(ctx, northPieces);
    }

    if (!isPlayabilityStillHealthy()) {
      ctx.terrain.length = savedLen;
      ctx.envelopes.length = savedEnv;
      ctx.seq = savedSeq;
      return false;
    }

    if (onCommitted) {
      onCommitted(southPieces, northPieces);
    }
    return true;
  };

  // --------------------------------------------------------------------------
  // 1. DZ Ruined Buildings (`no_mans_land` & `decimated_ruins`; optional 1 compact corner ruin on `trench_lines`)
  // --------------------------------------------------------------------------
  const targetRuinsPerDz = isFromBelow4In
    ? 1
    : archetype === "decimated_ruins"
    ? Math.max(2, Math.min(3, Math.round(2 * Math.sqrt(areaScale))))
    : archetype === "no_mans_land"
    ? W >= 44
      ? 2
      : 1
    : 1; // trench_lines gets 1 rear/flank dugout ruin or pillbox

  const tryPlaceDzRuinForSide = (
    isNorth: boolean,
    slotX: number,
    indexLabel: number
  ): boolean => {
    const savedSeq = ctx.seq;
    // Choose wholly-inside DZ (`cy = dzDepth - 2.15`) OR straddling `y = dzDepth` (`cy = dzDepth - 0.95`,
    // keeping `>= 1.6"` of ground interior & `+3.0"` balcony wholly inside `y <= dzDepth`!).
    // For `from_below` (`dzDepth = 4`), straddle forward at `cy = 3.55` (`y in [1.70", 5.40"]` -> `2.3"` inside DZ!).
    const baseYChoices = isFromBelow4In
      ? [3.55, 3.7]
      : dzDepth >= 10
      ? [dzDepth - 2.6, dzDepth - 1.15, dzDepth - 4.4]
      : [dzDepth - 2.15, dzDepth - 1.95, dzDepth - 2.35, dzDepth - 1.05];
    const yOffsets = shuffleInPlace([...baseYChoices], rng);
    const primaryVariant: "corner" | "courtyard" =
      archetype === "decimated_ruins" && !isFromBelow4In && rng() < 0.55
        ? "courtyard"
        : "corner";
    const mirrorX = rng() < 0.5;
    const baseFace = isNorth ? 180 : 0;
    // Keep L-corner shield walls angled toward enemy LoS/flanks (South: 0°/90°/270°, North: 180°/270°/90°)
    // so Turn-1 DZ staging protection stays >= 8 while covering all 4 cardinals + ±12°–15° bombed-street skews.
    const sideCardinals = shuffleInPlace(
      [normalizeDegrees(baseFace + 90), normalizeDegrees(baseFace + 270)],
      rng
    );
    const skewChoices = [-15, -13, -12, 12, 13, 15];
    const pickedSkew =
      rng() < 0.65
        ? skewChoices[Math.floor(rng() * skewChoices.length)]
        : 0;
    const preferFlankCardinal = rng() < 0.42;
    const primaryCardinal = preferFlankCardinal ? sideCardinals[0] : baseFace;
    const rotTries = [
      normalizeDegrees(primaryCardinal + pickedSkew),
      preferFlankCardinal ? baseFace : sideCardinals[0],
      sideCardinals[1],
      baseFace,
    ];

    for (const variant of [primaryVariant, "mini" as const]) {
      for (const candRot of rotTries) {
        for (const rawSouthY of yOffsets) {
          const cy = roundCoord(isNorth ? H - rawSouthY : rawSouthY);
          const cx = roundCoord(Math.max(4.0, Math.min(W - 4.0, slotX)));
          ctx.seq = savedSeq;
          const cand = buildCompactDzRuinPieces(
            ctx,
            { x: cx, y: cy },
            candRot,
            variant,
            isMirror180
              ? `Staging Ruin ${indexLabel} A`
              : `${isNorth ? "North" : "South"} Staging Ruin ${indexLabel}`,
            mirrorX
          );
          if (!isCleanDzPlacement(cand, 1.65, 0.95, 1.55)) {
            ctx.seq = savedSeq;
            continue;
          }
          if (isMirror180) {
            const mCand = mirror180Pieces(ctx, cand, board, "B");
            if (
              !isCleanDzPlacement(mCand, 1.65, 0.95, 1.55) ||
              cand.some((a) =>
                mCand.some((b) => isPolygonGapBelow(a.points, b.points, 2.75))
              )
            ) {
              ctx.seq = savedSeq;
              continue;
            }
            if (commitDzPiecesWithGuard(cand, mCand)) {
              dzRuinsPlaced += 2;
              return true;
            }
          } else if (commitDzPiecesWithGuard(cand, null)) {
            dzRuinsPlaced += 1;
            return true;
          }
          ctx.seq = savedSeq;
        }
      }
    }
    return false;
  };

  if (archetype !== "trench_lines" || dzDepth >= 6) {
    const southXSlots = buildFlankXSlots();
    let placedSouthRuins = 0;
    for (const sx of southXSlots) {
      if (placedSouthRuins >= targetRuinsPerDz) break;
      if (tryPlaceDzRuinForSide(false, sx, placedSouthRuins + 1)) {
        placedSouthRuins += 1;
      }
    }
    // Deterministic fallback scan across full DZ width so no_mans_land & decimated_ruins ALWAYS get >= 1 DZ Ruin
    if (placedSouthRuins === 0 && archetype !== "trench_lines") {
      const fallbackXs =
        W >= 44
          ? [4.6, 10.0, 15.5, 21.0, 27.0, 32.5, 38.0, 43.4]
          : [4.2, 7.6, 11.2, 14.8, 18.0, 21.2, 24.8, 28.4, 31.8];
      for (const fx of fallbackXs) {
        const savedSeq = ctx.seq;
        const cy = roundCoord(isFromBelow4In ? 3.55 : Math.max(3.25, dzDepth - 2.65));
        const fbMirror = rng() < 0.5;
        const fbRot = normalizeDegrees([0, 90, 270, 12, -12][Math.floor(rng() * 5)]);
        const cand = buildCompactDzRuinPieces(
          ctx,
          { x: fx, y: cy },
          fbRot,
          "mini",
          isMirror180 ? "Staging Ruin 1 A" : "South Staging Ruin 1",
          fbMirror
        );
        if (!isCleanDzPlacement(cand, 1.35, 0.9, 1.3)) {
          ctx.seq = savedSeq;
          continue;
        }
        if (isMirror180) {
          const mCand = mirror180Pieces(ctx, cand, board, "B");
          if (
            !isCleanDzPlacement(mCand, 1.35, 0.9, 1.3) ||
            cand.some((a) =>
              mCand.some((b) => isPolygonGapBelow(a.points, b.points, 2.75))
            )
          ) {
            ctx.seq = savedSeq;
            continue;
          }
          if (commitDzPiecesWithGuard(cand, mCand)) {
            dzRuinsPlaced += 2;
            placedSouthRuins += 1;
            break;
          }
        } else if (commitDzPiecesWithGuard(cand, null)) {
          dzRuinsPlaced += 1;
          placedSouthRuins += 1;
          break;
        }
        ctx.seq = savedSeq;
      }
    }
    if (!isMirror180) {
      const northXSlots = buildFlankXSlots();
      let placedNorthRuins = 0;
      for (const nx of northXSlots) {
        if (placedNorthRuins >= targetRuinsPerDz) break;
        if (tryPlaceDzRuinForSide(true, nx, placedNorthRuins + 1)) {
          placedNorthRuins += 1;
        }
      }
      if (placedNorthRuins === 0 && archetype !== "trench_lines") {
        const fallbackXs =
          W >= 44
            ? [4.6, 10.0, 15.5, 21.0, 27.0, 32.5, 38.0, 43.4]
            : [4.2, 7.6, 11.2, 14.8, 18.0, 21.2, 24.8, 28.4, 31.8];
        for (const fx of fallbackXs) {
          const savedSeq = ctx.seq;
          const cy = roundCoord(
            H - (isFromBelow4In ? 3.55 : Math.max(3.25, dzDepth - 2.65))
          );
          const fbMirror = rng() < 0.5;
          const fbRot = normalizeDegrees(
            180 + [0, 90, 270, 12, -12][Math.floor(rng() * 5)]
          );
          const cand = buildCompactDzRuinPieces(
            ctx,
            { x: fx, y: cy },
            fbRot,
            "mini",
            "North Staging Ruin 1",
            fbMirror
          );
          if (!isCleanDzPlacement(cand, 1.35, 0.9, 1.3)) {
            ctx.seq = savedSeq;
            continue;
          }
          if (commitDzPiecesWithGuard(cand, null)) {
            dzRuinsPlaced += 1;
            placedNorthRuins += 1;
            break;
          }
          ctx.seq = savedSeq;
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. Ramped Flank/Rear +2.0" DZ Earthwork Redoubt (with Segmented +0.8" Rim Parapet)
  // --------------------------------------------------------------------------
  if (!isFromBelow4In) {
    const tryPlaceDzEarthworkForSide = (
      isNorth: boolean,
      indexLabel: number
    ): boolean => {
      const xSlots = shuffleInPlace(
        (W >= 44
          ? [6.2, 14.8, 24.0, 33.2, 41.8]
          : [5.2, 10.6, 17.5, 25.4, 30.8]
        ).map((x) =>
          roundCoord(Math.max(4.4, Math.min(W - 4.4, x + (rng() - 0.5) * 3.4)))
        ),
        rng
      );
      const yTries =
        dzDepth >= 10
          ? [3.4, 5.0, 7.2]
          : archetype === "trench_lines"
          ? [3.15, 3.35]
          : [3.2, 3.45];

      for (const sx of xSlots) {
        for (const rawSouthY of yTries) {
          const cx = roundCoord(
            Math.max(4.5, Math.min(W - 4.5, sx + (rng() - 0.5) * 1.4))
          );
          const cy = roundCoord(isNorth ? H - rawSouthY : rawSouthY);
          const savedSeq = ctx.seq;
          const built = buildCompactDzEarthworkPieces(
            ctx,
            { x: cx, y: cy },
            isNorth,
            isMirror180
              ? `Staging Earthwork ${indexLabel} A`
              : `${isNorth ? "North" : "South"} Staging Earthwork ${indexLabel}`
          );
          const southGroup = [built.plateau, built.ramp];
          if (!isCleanDzPlacement(southGroup, 2.65, 0.95, 1.65)) {
            ctx.seq = savedSeq;
            continue;
          }

          if (isMirror180) {
            const mGroup = mirror180Pieces(ctx, southGroup, board, "B");
            if (
              !isCleanDzPlacement(mGroup, 2.65, 0.95, 1.65) ||
              southGroup.some((a) =>
                mGroup.some((b) => isPolygonGapBelow(a.points, b.points, 2.65))
              )
            ) {
              ctx.seq = savedSeq;
              continue;
            }
            const ok = commitDzPiecesWithGuard(southGroup, mGroup, () => {
              attachEarthworkRimParapets(
                ctx,
                {
                  plateau: built.plateau,
                  mirrorTwin: mGroup[0],
                  ramps: [built.ramp],
                  mirrorRamps: [mGroup[1]],
                },
                board,
                rng,
                { maxEdges: 2 }
              );
            });
            if (ok) {
              dzEarthworksPlaced += 2;
              return true;
            }
          } else {
            const ok = commitDzPiecesWithGuard(southGroup, null, () => {
              attachEarthworkRimParapets(
                ctx,
                {
                  plateau: built.plateau,
                  ramps: [built.ramp],
                },
                board,
                rng,
                { maxEdges: 2 }
              );
            });
            if (ok) {
              dzEarthworksPlaced += 1;
              return true;
            }
          }
          ctx.seq = savedSeq;
        }
      }
      return false;
    };

    // M7B.3 Cap: at most `<= 1` ramped raised earthwork per Deployment Zone!
    const existingDzEarths = countDzRampedEarthworksBySide(
      ctx.terrain,
      board,
      dzDepth
    );
    if (isMirror180) {
      if (existingDzEarths.south === 0 && existingDzEarths.north === 0) {
        tryPlaceDzEarthworkForSide(false, 1);
      }
    } else {
      if (existingDzEarths.south === 0) {
        tryPlaceDzEarthworkForSide(false, 1);
      }
      const afterSouth = countDzRampedEarthworksBySide(
        ctx.terrain,
        board,
        dzDepth
      );
      if (afterSouth.north === 0) {
        tryPlaceDzEarthworkForSide(true, 1);
      }
    }
  }

  // --------------------------------------------------------------------------
  // 3. Organic DZ Cover & Rubble (`2–4` per DZ on NML/DR, `1–2` on Trench Lines)
  //    Strictly NO floating horizontal sandbag strips on the y = dzDepth boundary!
  // --------------------------------------------------------------------------
  const dzCoverTargetPerSide = isFromBelow4In
    ? 2
    : archetype === "trench_lines"
    ? W >= 44
      ? 2
      : 2
    : W >= 44
    ? 4
    : rng() < 0.55
    ? 3
    : 2;

  const dzCoverPool = [
    "cover_crescent_sandbags",
    "cover_supply_strongpoint",
    "sandbag_barricade",
    "ruined_stone_wall",
    "shell_crater",
    "rubble_field",
    "cover_tank_traps",
    "desecrated_shrine",
  ];

  const tryScatterDzCoverForSide = (
    isNorth: boolean,
    targetCount: number,
    mode: MatchSymmetryMode
  ): number => {
    let added = 0;
    const yLo = isFromBelow4In ? 2.25 : 2.35;
    // Stay strictly clear of the y = dzDepth horizontal bumper band (<= dzDepth - 1.55")
    const yHi = Math.max(yLo + 0.3, dzDepth - 1.55);
    const xCands: number[] = [];
    for (let x = 3.8; x <= W - 3.8 + 1e-4; x += 2.6) {
      xCands.push(roundCoord(x + (rng() - 0.5) * 1.1));
    }
    shuffleInPlace(xCands, rng);

    for (let attempt = 0; attempt < xCands.length && added < targetCount; attempt++) {
      const cx = Math.max(3.4, Math.min(W - 3.4, xCands[attempt]));
      const rawSouthY = roundCoord(yLo + rng() * Math.max(0.2, yHi - yLo));
      const cy = roundCoord(isNorth ? H - rawSouthY : rawSouthY);
      // Guarantee at least 1 directional sandbag cover piece per side before drawing randomly from the full pool
      const pid =
        added === 0
          ? rng() < 0.6
            ? "cover_crescent_sandbags"
            : "sandbag_barricade"
          : dzCoverPool[Math.floor(rng() * dzCoverPool.length)];
      // Use threat-facing yaw within ±22° (passes evaluateDirectionalTerrainAlignment dot >= 0.82!)
      const rot = normalizeDegrees(
        (isNorth ? 180 : 0) + [-18, -10, 0, 10, 18][Math.floor(rng() * 5)]
      );

      const savedLen = ctx.terrain.length;
      const savedEnv = ctx.envelopes.length;
      const savedSeq = ctx.seq;

      const placed = tryPlaceSymmetryAwarePrefab(ctx, board, dzDepth, mode, rng, {
        southPrefabId: pid,
        northPrefabId:
          dzCoverPool[Math.floor(rng() * dzCoverPool.length)],
        center: { x: cx, y: cy },
        rotDeg: rot,
        buildingBufferInches: 1.55,
        scatterBufferInches: 0.45,
        allowInDz: true,
        extraTags: ["dz_terrain"],
      });
      if (!placed) continue;

      if (!isPlayabilityStillHealthy()) {
        ctx.terrain.length = savedLen;
        ctx.envelopes.length = savedEnv;
        ctx.seq = savedSeq;
        continue;
      }
      added += 1;
      dzCoverPlaced += mode === "asymmetric" ? 1 : 2;
    }
    return added;
  };

  if (isMirror180) {
    tryScatterDzCoverForSide(false, dzCoverTargetPerSide, "rotational_180");
  } else {
    tryScatterDzCoverForSide(false, dzCoverTargetPerSide, "asymmetric");
    tryScatterDzCoverForSide(true, dzCoverTargetPerSide, "asymmetric");
  }

  void opts;
  return {
    dzRuinsPlaced,
    dzEarthworksPlaced,
    dzCoverPlaced,
  };
}
