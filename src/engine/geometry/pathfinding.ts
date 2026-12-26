import type {
  BaseShape,
  BoardConfig,
  ClimbEvent,
  DangerousTerrainEvent,
  FallEvent,
  GapJumpEvent,
  MovementRulesConfig,
  Point2D,
  TerrainPiece,
} from "../types";
import {
  getBaseRadiiInches,
  localToWorld,
  worldToLocal,
  distance2D,
  pointAtDistanceAlongPolyline,
  baseSupportRadiusInWorldDir,
  type UnitFootprint3D,
  FLUSH_CONTACT_MARGIN_IN,
  type EnemyEngagementBufferSpec,
  signedPolygonArea2,
  getPolygonEdgeOutwardNormal,
  areBaseAndPolygonOverlapping2D,
  computeBasePolygonOverlapMTV,
  pointInPolygon,
  distanceToSegment,
  distanceToPolygonEdges,
  polygonCentroid,
  roundCoord,
  segmentToSegmentDistance,
  collectSegmentEdgeParamTs,
} from "./primitives";
import {
  isNonStandableBarrierPiece,
  doesPieceSolidMassOverlapUnitZ,
  doesImpassableOrBarrierBlockAtZ,
  resolveNonOverlappingPosition,
  getTopmostTerrainAtPoint,
  getStackedWalkableFloorsAtPoint,
} from "./elevationSupport";

export interface GroundObstacleRouteResult {
  points: Point2D[];
  routedAroundObstacle: boolean;
  gapTooNarrow: boolean;
}

/**
 * Fast 2D obstacle-avoiding visibility-graph A* router around `"impassable"` terrain polygons
 * inflated in the moving unit's normalized unit-circle space (`rotate(-rot) -> scale(1/rx, 1/ry)`).
 * Respects exact round diameter and rotated `30x60mm` oval cross-width along narrow alleys.
 */
export function routeGroundPathAroundImpassable(input: {
  rawPoints: readonly Point2D[];
  rot: number;
  base: BaseShape;
  terrain: readonly TerrainPiece[];
  impassableTag: string;
  board?: BoardConfig;
  gapSqueezeRatio?: number;
  /** Optional vertical span(s) `[z, z + effHeight]` of the moving model so suspended upper-floor lintels (`undersideZ`) do not block `Z 0"` underpass doorways. */
  activeElevationsZ?: readonly number[];
  effHeight?: number;
}): GroundObstacleRouteResult {
  const { rawPoints, rot, base, terrain, impassableTag, board } = input;
  if (rawPoints.length < 2) {
    return {
      points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
    };
  }

  const activeZs = input.activeElevationsZ;
  const effH = input.effHeight;
  const walkableOverheadDecks =
    activeZs && activeZs.length > 0 && effH !== undefined
      ? terrain.filter(
          (d) =>
            d.points.length >= 3 &&
            !d.tags.includes("smoke") &&
            !d.tags.includes(impassableTag) &&
            !isNonStandableBarrierPiece(d) &&
            d.floorZ > 0.5
        )
      : [];
  const impassablePolys = terrain.filter((t) => {
    if (t.points.length < 3 || !t.tags.includes(impassableTag)) return false;
    if (activeZs && activeZs.length > 0 && effH !== undefined) {
      const pieceTopZ = Math.max(t.floorZ, t.blockingZ);
      const tCentroid = polygonCentroid(t.points);
      const coveringDeck = walkableOverheadDecks.find(
        (d) =>
          d.floorZ >= pieceTopZ - 0.05 && pointInPolygon(tCentroid, d.points)
      );
      if (
        coveringDeck &&
        activeZs.some((zVal) => Math.abs(zVal - coveringDeck.floorZ) <= 0.2)
      ) {
        return doesImpassableOrBarrierBlockAtZ(
          t,
          coveringDeck.floorZ,
          effH,
          impassableTag
        );
      }
      return activeZs.some((zVal) =>
        doesImpassableOrBarrierBlockAtZ(t, zVal, effH, impassableTag)
      );
    }
    return true;
  });
  if (impassablePolys.length === 0) {
    return {
      points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
    };
  }

  const { rx, ry } = getBaseRadiiInches(base);
  if (rx <= 0 || ry <= 0) {
    return {
      points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
    };
  }

  const baseMinorRadius = Math.min(rx, ry);
  const maxBaseRadius = Math.max(rx, ry);
  const squeezeRatio = Math.max(
    0.1,
    Math.min(1.0, input.gapSqueezeRatio ?? 1.0)
  );
  const canSqueeze = squeezeRatio < 1 - 1e-4;
  const squeezeClearRad = Math.max(
    1e-3,
    squeezeRatio * baseMinorRadius - 1.5e-3
  );

  const worldToTilde = (pt: Point2D): Point2D => {
    const loc = worldToLocal(pt, { x: 0, y: 0 }, rot);
    return { x: loc.x / rx, y: loc.y / ry };
  };

  const tildeToWorld = (tp: Point2D): Point2D =>
    localToWorld({ x: tp.x * rx, y: tp.y * ry }, { x: 0, y: 0 }, rot);

  const halfExtX = baseSupportRadiusInWorldDir(rot, base, { x: 1, y: 0 });
  const halfExtY = baseSupportRadiusInWorldDir(rot, base, { x: 0, y: 1 });

  const isWorldInBoard = (pt: Point2D): boolean => {
    if (!board) return true;
    return (
      pt.x >= halfExtX - 3e-3 &&
      pt.x <= board.width - halfExtX + 3e-3 &&
      pt.y >= halfExtY - 3e-3 &&
      pt.y <= board.height - halfExtY + 3e-3
    );
  };

  const tildeObstacles = impassablePolys.map((piece) => {
    const pts = piece.points.map(worldToTilde);
    const isCCW = signedPolygonArea2(pts) >= 0;
    let minU = Number.POSITIVE_INFINITY;
    let maxU = Number.NEGATIVE_INFINITY;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const p of pts) {
      if (p.x < minU) minU = p.x;
      if (p.x > maxU) maxU = p.x;
      if (p.y < minV) minV = p.y;
      if (p.y > maxV) maxV = p.y;
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const wp of piece.points) {
      if (wp.x < minX) minX = wp.x;
      if (wp.x > maxX) maxX = wp.x;
      if (wp.y < minY) minY = wp.y;
      if (wp.y > maxY) maxY = wp.y;
    }
    const worldCCW = signedPolygonArea2(piece.points) >= 0;
    return {
      piece,
      pts,
      isCCW,
      minU,
      maxU,
      minV,
      maxV,
      minX,
      maxX,
      minY,
      maxY,
      worldCCW,
    };
  });

  const CLEAR_RAD = 1 - 2.5e-3;

  const isWorldInBoardSqueeze = (pt: Point2D): boolean => {
    if (!board) return true;
    return (
      pt.x >= squeezeClearRad - 3e-3 &&
      pt.x <= board.width - squeezeClearRad + 3e-3 &&
      pt.y >= squeezeClearRad - 3e-3 &&
      pt.y <= board.height - squeezeClearRad + 3e-3
    );
  };

  const pointClearsWorldRadius = (wp: Point2D, minWorldRad: number): boolean => {
    for (const obs of tildeObstacles) {
      if (
        wp.x < obs.minX - minWorldRad ||
        wp.x > obs.maxX + minWorldRad ||
        wp.y < obs.minY - minWorldRad ||
        wp.y > obs.maxY + minWorldRad
      ) {
        continue;
      }
      if (pointInPolygon(wp, obs.piece.points)) return false;
      if (distanceToPolygonEdges(wp, obs.piece.points) < minWorldRad) {
        return false;
      }
    }
    return true;
  };

  const isPointInConfinedOpening = (wp: Point2D): boolean => {
    const confineRange = maxBaseRadius * 2 + squeezeClearRad + 0.15;
    let nearbyObsCount = 0;
    for (const obs of tildeObstacles) {
      if (
        wp.x < obs.minX - confineRange ||
        wp.x > obs.maxX + confineRange ||
        wp.y < obs.minY - confineRange ||
        wp.y > obs.maxY + confineRange
      ) {
        continue;
      }
      const d = distanceToPolygonEdges(wp, obs.piece.points);
      if (d <= confineRange) {
        nearbyObsCount += 1;
        if (nearbyObsCount >= 2) return true;

        // Also support a concave doorway/notch within a single polygon (two non-adjacent opposing edges)
        const wPts = obs.piece.points;
        if (wPts.length >= 5) {
          const closeNormals: Point2D[] = [];
          for (let i = 0; i < wPts.length; i++) {
            const a = wPts[i];
            const b = wPts[(i + 1) % wPts.length];
            if (distanceToSegment(wp, a, b) <= maxBaseRadius * 1.35) {
              closeNormals.push(getPolygonEdgeOutwardNormal(a, b, obs.worldCCW));
            }
          }
          for (let i = 0; i < closeNormals.length; i++) {
            for (let j = i + 1; j < closeNormals.length; j++) {
              if (
                closeNormals[i].x * closeNormals[j].x +
                  closeNormals[i].y * closeNormals[j].y <
                -0.25
              ) {
                return true;
              }
            }
          }
        }
      }
    }
    if (nearbyObsCount === 1 && board) {
      const distToBoardEdge = Math.min(
        wp.x,
        board.width - wp.x,
        wp.y,
        board.height - wp.y
      );
      if (distToBoardEdge <= maxBaseRadius * 2 + 0.1) {
        return true;
      }
    }
    return false;
  };

  const segmentClearsWorldSqueeze = (wU: Point2D, wV: Point2D): boolean => {
    if (!canSqueeze) return false;
    if (!isWorldInBoardSqueeze(wU) || !isWorldInBoardSqueeze(wV)) return false;

    const segMinX = Math.min(wU.x, wV.x) - squeezeClearRad;
    const segMaxX = Math.max(wU.x, wV.x) + squeezeClearRad;
    const segMinY = Math.min(wU.y, wV.y) - squeezeClearRad;
    const segMaxY = Math.max(wU.y, wV.y) + squeezeClearRad;

    for (const obs of tildeObstacles) {
      if (
        obs.maxX < segMinX ||
        obs.minX > segMaxX ||
        obs.maxY < segMinY ||
        obs.minY > segMaxY
      ) {
        continue;
      }
      const wPts = obs.piece.points;
      if (pointInPolygon(wU, wPts) || pointInPolygon(wV, wPts)) return false;
      for (let i = 0; i < wPts.length; i++) {
        const a = wPts[i];
        const b = wPts[(i + 1) % wPts.length];
        if (segmentToSegmentDistance(wU, wV, a, b) < squeezeClearRad) {
          return false;
        }
      }
    }

    // Ensure every sub-100%-clearance portion of the segment is genuinely passing through
    // a confined opening/gap rather than clipping an isolated obstacle's exterior corner!
    const segLen = distance2D(wU, wV);
    const steps = Math.max(4, Math.min(24, Math.ceil(segLen / Math.max(0.25, baseMinorRadius * 0.5))));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const wp = {
        x: wU.x + (wV.x - wU.x) * t,
        y: wU.y + (wV.y - wU.y) * t,
      };
      if (!pointClearsTilde(worldToTilde(wp), CLEAR_RAD)) {
        if (!isPointInConfinedOpening(wp)) {
          return false;
        }
      }
    }
    return true;
  };

  const pointClearsTilde = (tp: Point2D, minRad = CLEAR_RAD): boolean => {
    for (const obs of tildeObstacles) {
      if (
        tp.x < obs.minU - minRad ||
        tp.x > obs.maxU + minRad ||
        tp.y < obs.minV - minRad ||
        tp.y > obs.maxV + minRad
      ) {
        continue;
      }
      if (pointInPolygon(tp, obs.pts)) return false;
      if (distanceToPolygonEdges(tp, obs.pts) < minRad) return false;
    }
    return true;
  };

  const segmentClearsTilde = (
    u: Point2D,
    v: Point2D,
    minRad = CLEAR_RAD
  ): boolean => {
    const segMinU = Math.min(u.x, v.x) - minRad;
    const segMaxU = Math.max(u.x, v.x) + minRad;
    const segMinV = Math.min(u.y, v.y) - minRad;
    const segMaxV = Math.max(u.y, v.y) + minRad;

    for (const obs of tildeObstacles) {
      if (
        obs.maxU < segMinU ||
        obs.minU > segMaxU ||
        obs.maxV < segMinV ||
        obs.minV > segMaxV
      ) {
        continue;
      }
      if (pointInPolygon(u, obs.pts) || pointInPolygon(v, obs.pts)) {
        return false;
      }
      const pts = obs.pts;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (segmentToSegmentDistance(u, v, a, b) < minRad) {
          return false;
        }
      }
    }
    return true;
  };

  // Uninflated centerline ray check (detects narrow gaps between two obstacles vs hitting a single wall)
  const centerlinePiercesSingleImpassable = (
    wA: Point2D,
    wB: Point2D
  ): boolean => {
    for (const piece of impassablePolys) {
      const pts = piece.points;
      if (pointInPolygon(wA, pts) || pointInPolygon(wB, pts)) return true;
      const ts: number[] = [0, 1];
      for (let i = 0; i < pts.length; i++) {
        collectSegmentEdgeParamTs(wA, wB, pts[i], pts[(i + 1) % pts.length], ts);
      }
      if (ts.length > 2) {
        ts.sort((x, y) => x - y);
        for (let k = 0; k < ts.length - 1; k++) {
          if (ts[k + 1] - ts[k] > 1e-5) {
            const tm = (ts[k] + ts[k + 1]) * 0.5;
            const mid = {
              x: wA.x + (wB.x - wA.x) * tm,
              y: wA.y + (wB.y - wA.y) * tm,
            };
            if (pointInPolygon(mid, pts)) return true;
          }
        }
      }
    }
    return false;
  };

  // Pre-build corner-wrapping arc nodes around all impassable polygons once per drag evaluation
  const ARC_RAD = 1.024;
  const MAX_ARC_STEP = Math.PI / 8; // 22.5° -> chord sagitta clearance >= 1.0043 > 1.0
  let cachedObstacleNodes: { world: Point2D; tilde: Point2D }[] | null = null;

  const getObstacleNodes = (): { world: Point2D; tilde: Point2D }[] => {
    if (cachedObstacleNodes) return cachedObstacleNodes;
    const nodes: { world: Point2D; tilde: Point2D }[] = [];

    for (const obs of tildeObstacles) {
      const pts = obs.pts;
      const nPts = pts.length;
      for (let i = 0; i < nPts; i++) {
        const prev = pts[(i - 1 + nPts) % nPts];
        const curr = pts[i];
        const next = pts[(i + 1) % nPts];

        const nPrev = getPolygonEdgeOutwardNormal(prev, curr, obs.isCCW);
        const nNext = getPolygonEdgeOutwardNormal(curr, next, obs.isCCW);
        const a1 = Math.atan2(nPrev.y, nPrev.x);
        let a2 = Math.atan2(nNext.y, nNext.x);
        let diff = a2 - a1;
        while (diff <= -Math.PI) diff += Math.PI * 2;
        while (diff > Math.PI) diff -= Math.PI * 2;
        a2 = a1 + diff;

        const steps = Math.max(1, Math.ceil(Math.abs(diff) / MAX_ARC_STEP));
        for (let s = 0; s <= steps; s++) {
          const ang = a1 + (diff * s) / steps;
          const tp = {
            x: curr.x + Math.cos(ang) * ARC_RAD,
            y: curr.y + Math.sin(ang) * ARC_RAD,
          };
          if (!pointClearsTilde(tp, 0.9985)) continue;
          const wp = tildeToWorld(tp);
          if (!isWorldInBoard(wp)) continue;
          nodes.push({ world: wp, tilde: tp });
        }
      }
    }

    // Add v1.1 narrow-opening squeeze portal nodes (throat midpoint + entry/exit portals)
    // between pairs of impassable polygons separated by [2 * squeezeClearRad, 2 * maxBaseRadius + 0.25]
    if (canSqueeze) {
      const minGapW = squeezeClearRad * 2;
      const maxGapW = maxBaseRadius * 2 + 0.25;
      const pushPortalCandidate = (wp: Point2D, requireFullClear: boolean) => {
        if (requireFullClear) {
          if (!isWorldInBoard(wp)) return;
          const tp = worldToTilde(wp);
          if (!pointClearsTilde(tp, 0.9985)) return;
          nodes.push({ world: wp, tilde: tp });
        } else {
          if (!isWorldInBoardSqueeze(wp)) return;
          if (!pointClearsWorldRadius(wp, squeezeClearRad)) return;
          nodes.push({ world: wp, tilde: worldToTilde(wp) });
        }
      };

      for (let i = 0; i < tildeObstacles.length; i++) {
        const ptsA = tildeObstacles[i].piece.points;
        for (let j = i + 1; j < tildeObstacles.length; j++) {
          const ptsB = tildeObstacles[j].piece.points;
          if (
            tildeObstacles[j].minX > tildeObstacles[i].maxX + maxGapW ||
            tildeObstacles[j].maxX < tildeObstacles[i].minX - maxGapW ||
            tildeObstacles[j].minY > tildeObstacles[i].maxY + maxGapW ||
            tildeObstacles[j].maxY < tildeObstacles[i].minY - maxGapW
          ) {
            continue;
          }

          const addThroatPair = (pA: Point2D, pB: Point2D) => {
            const gapW = distance2D(pA, pB);
            if (gapW < minGapW || gapW > maxGapW) return;
            const mid = { x: (pA.x + pB.x) * 0.5, y: (pA.y + pB.y) * 0.5 };
            pushPortalCandidate(mid, false);
            const nx = (pB.x - pA.x) / gapW;
            const ny = (pB.y - pA.y) / gapW;
            // Tangent along gap channel is (-ny, nx)
            const tx = -ny;
            const ty = nx;
            for (const dist of [maxBaseRadius + 0.06, maxBaseRadius * 2 + 0.12]) {
              pushPortalCandidate({ x: mid.x + tx * dist, y: mid.y + ty * dist }, true);
              pushPortalCandidate({ x: mid.x - tx * dist, y: mid.y - ty * dist }, true);
              pushPortalCandidate({ x: mid.x + tx * dist, y: mid.y + ty * dist }, false);
              pushPortalCandidate({ x: mid.x - tx * dist, y: mid.y - ty * dist }, false);
            }
          };

          const projectOntoSegment = (
            p: Point2D,
            a: Point2D,
            b: Point2D
          ): Point2D => {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const lenSq = dx * dx + dy * dy;
            if (lenSq <= 1e-12) return { x: a.x, y: a.y };
            const t = Math.max(
              0,
              Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)
            );
            return { x: a.x + dx * t, y: a.y + dy * t };
          };

          for (const vA of ptsA) {
            for (let eb = 0; eb < ptsB.length; eb++) {
              const projB = projectOntoSegment(
                vA,
                ptsB[eb],
                ptsB[(eb + 1) % ptsB.length]
              );
              addThroatPair(vA, projB);
            }
          }
          for (const vB of ptsB) {
            for (let ea = 0; ea < ptsA.length; ea++) {
              const projA = projectOntoSegment(
                vB,
                ptsA[ea],
                ptsA[(ea + 1) % ptsA.length]
              );
              addThroatPair(projA, vB);
            }
          }
        }
      }
    }

    cachedObstacleNodes = nodes;
    return nodes;
  };

  const sanitizeEndpoint = (pt: Point2D, approach: Point2D): Point2D =>
    resolveNonOverlappingPosition({
      candidate: pt,
      rot,
      base,
      zEnd: 0,
      effHeight: 1.5,
      blockers: [],
      board,
      approachFrom: approach,
      terrain: impassablePolys,
      movementRules: {
        meleeRangeInches: 1,
        freeStepUpMaxInches: 1,
        trenchFreeExitMaxInches: 3,
        fallMinDropInches: 3,
        fallBonusDicePerInches: 3,
        maxChargeInches: 12,
        difficultTerrainMultiplier: 2,
        difficultTag: "difficult",
        impassableTag,
        freeClimbBaseWidth: true,
        maxLedgeOverhangRatio: 0.4,
        slowDashMoveInches: 3,
        slopeTags: ["slope", "ramp"],
        trenchTag: "trench",
      },
    });

  const routeSingleLeg = (
    rawStart: Point2D,
    rawGoal: Point2D
  ): { legPoints: Point2D[]; routed: boolean; narrowGap: boolean } => {
    const startW = pointClearsTilde(worldToTilde(rawStart))
      ? rawStart
      : sanitizeEndpoint(rawStart, rawGoal);
    const goalW = pointClearsTilde(worldToTilde(rawGoal))
      ? rawGoal
      : sanitizeEndpoint(rawGoal, startW);

    const startT = worldToTilde(startW);
    const goalT = worldToTilde(goalW);

    // Check if rawGoal was squeezed out of a narrow alley between 2+ distinct impassable polygons
    const rawGoalSqueezedByTwoObstacles = (() => {
      if (distance2D(rawGoal, goalW) <= 0.02) return false;
      if (impassablePolys.some((p) => pointInPolygon(rawGoal, p.points))) {
        return false;
      }
      let overlappingCount = 0;
      for (const p of impassablePolys) {
        if (
          areBaseAndPolygonOverlapping2D(
            { center: rawGoal, rot, base },
            p.points,
            1e-4
          )
        ) {
          overlappingCount += 1;
        }
      }
      return overlappingCount >= 2;
    })();

    if (
      segmentClearsTilde(startT, goalT) ||
      segmentClearsWorldSqueeze(startW, goalW)
    ) {
      return {
        legPoints: [startW, goalW],
        routed: false,
        narrowGap: rawGoalSqueezedByTwoObstacles,
      };
    }

    const directCenterlineClear = !centerlinePiercesSingleImpassable(
      startW,
      rawGoal
    );
    const obsNodes = getObstacleNodes();
    const allNodes: { world: Point2D; tilde: Point2D }[] = [
      { world: startW, tilde: startT },
      { world: goalW, tilde: goalT },
      ...obsNodes,
    ];
    const n = allNodes.length;

    const gCost = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
    const fCost = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
    const parent = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);

    gCost[0] = 0;
    fCost[0] = distance2D(startW, goalW);

    while (true) {
      let u = -1;
      let bestF = Number.POSITIVE_INFINITY;
      for (let i = 0; i < n; i++) {
        if (!closed[i] && fCost[i] < bestF) {
          bestF = fCost[i];
          u = i;
        }
      }
      if (u === -1 || u === 1) break;
      closed[u] = 1;

      const uNode = allNodes[u];
      for (let v = 1; v < n; v++) {
        if (closed[v]) continue;
        const vNode = allNodes[v];
        const edgeDist = distance2D(uNode.world, vNode.world);
        const tentativeG = gCost[u] + edgeDist;
        if (tentativeG >= gCost[v] - 1e-7) continue;

        if (
          !segmentClearsTilde(uNode.tilde, vNode.tilde) &&
          !segmentClearsWorldSqueeze(uNode.world, vNode.world)
        ) {
          continue;
        }

        gCost[v] = tentativeG;
        parent[v] = u;
        fCost[v] =
          tentativeG + (v === 1 ? 0 : distance2D(vNode.world, goalW));
      }
    }

    let squeezedThroughGap = false;
    if (parent[1] !== -1) {
      const path: Point2D[] = [];
      let cur = 1;
      while (cur !== -1) {
        const pIdx = parent[cur];
        if (
          pIdx !== -1 &&
          !segmentClearsTilde(allNodes[pIdx].tilde, allNodes[cur].tilde)
        ) {
          squeezedThroughGap = true;
        }
        path.push(allNodes[cur].world);
        cur = pIdx;
      }
      path.reverse();
      return {
        legPoints: path,
        routed: path.length > 2,
        narrowGap:
          (!squeezedThroughGap && directCenterlineClear) ||
          rawGoalSqueezedByTwoObstacles,
      };
    }

    // Goal is in an unreachable sealed region (e.g. cross-board wall with a narrow breach).
    // Advance from the closest reachable node along its ray toward rawGoal up to jaw contact!
    let bestReachIdx = 0;
    let minRemDist = distance2D(startW, rawGoal);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(gCost[i])) continue;
      const d = distance2D(allNodes[i].world, rawGoal);
      if (d < minRemDist) {
        minRemDist = d;
        bestReachIdx = i;
      }
    }

    const anchorNode = allNodes[bestReachIdx];
    const targetT = worldToTilde(rawGoal);
    let lo = 0;
    let hi = 1;
    for (let iter = 0; iter < 14; iter++) {
      const mid = (lo + hi) * 0.5;
      const candT = {
        x: anchorNode.tilde.x + (targetT.x - anchorNode.tilde.x) * mid,
        y: anchorNode.tilde.y + (targetT.y - anchorNode.tilde.y) * mid,
      };
      const candW = tildeToWorld(candT);
      if (
        isWorldInBoard(candW) &&
        pointClearsTilde(candT, 1.001) &&
        segmentClearsTilde(anchorNode.tilde, candT, CLEAR_RAD)
      ) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const jawStopW = tildeToWorld({
      x: anchorNode.tilde.x + (targetT.x - anchorNode.tilde.x) * lo,
      y: anchorNode.tilde.y + (targetT.y - anchorNode.tilde.y) * lo,
    });

    const partialPath: Point2D[] = [];
    let cur = bestReachIdx;
    while (cur !== -1) {
      partialPath.push(allNodes[cur].world);
      cur = parent[cur];
    }
    partialPath.reverse();
    if (distance2D(partialPath[partialPath.length - 1], jawStopW) > 1e-3) {
      partialPath.push(jawStopW);
    }

    return {
      legPoints:
        partialPath.length >= 2 ? partialPath : [startW, jawStopW],
      routed: partialPath.length > 2,
      narrowGap: true,
    };
  };

  const outPoints: Point2D[] = [{ x: rawPoints[0].x, y: rawPoints[0].y }];
  let anyRouted = false;
  let anyNarrowGap = false;

  for (let i = 0; i < rawPoints.length - 1; i++) {
    const legStart = outPoints[outPoints.length - 1];
    const legEnd = rawPoints[i + 1];
    if (distance2D(legStart, legEnd) <= 1e-6) continue;
    const res = routeSingleLeg(legStart, legEnd);
    if (res.routed) anyRouted = true;
    if (res.narrowGap) anyNarrowGap = true;
    for (let k = 1; k < res.legPoints.length; k++) {
      outPoints.push(res.legPoints[k]);
    }
  }

  if (outPoints.length === 1) {
    outPoints.push({ x: rawPoints[0].x, y: rawPoints[0].y });
  }

  return {
    points: outPoints,
    routedAroundObstacle: anyRouted,
    gapTooNarrow: anyNarrowGap,
  };
}

/* ============================================================================
 * 3D Flying vs. Ground Sheer-Wall Climb / Fall Polyline Evaluator
 * ========================================================================== */

export interface EvaluateMovePath3DInput {
  rawPoints: Point2D[];
  startZ: number;
  rot: number;
  base: BaseShape;
  effHeight: number;
  maxMove: number;
  /** Effective Movement Characteristic for the current action (for `0.5 * Move` Gap Jump max span). */
  effectiveMoveCharacteristic?: number;
  /** When true, unladdered `>= fallMinDropInches` drops are traversed as a Sheer Climb Down (`|deltaZ|` cost + Risky Roll, 0 Fall). */
  preferClimbDown?: boolean;
  /** When true, keeps strictly roll-free safe path evaluation (never auto-switching safe-walkable gaps to Risky Gap Jumps). */
  disallowRiskyStunts?: boolean;
  /** Optional desired elevation tier when destination has 2+ stacked walkable floors (`[Alt]` floor switcher). */
  preferredTargetZ?: number | null;
  fly: boolean;
  ignoreDifficultTerrain?: boolean;
  ignoreClimbAndFall?: boolean;
  bypassLedgeBalance?: boolean;
  bypassObstacleRouting?: boolean;
  autoSnapZ: boolean;
  clampToMove: boolean;
  terrain: TerrainPiece[];
  movementRules: MovementRulesConfig;
  blockers?: readonly UnitFootprint3D[];
  board?: BoardConfig;
  enemyEngagementBuffer?: EnemyEngagementBufferSpec;
  footprintReachCap?: {
    startCenter: Point2D;
    startRot: number;
    maxReachInches: number;
  };
}

export interface EvaluatedMovePath3D {
  landingPos: Point2D;
  landingZ: number;
  desiredEndZ: number;
  horizLength: number;
  effectiveMoveDist: number;
  clampedEffectiveDist: number;
  totalClimbCost: number;
  isClamped: boolean;
  clampedAtWallBase: boolean;
  shortClimbHeight: number | null;
  overshoot: number;
  clampedPath: Point2D[];
  overshootPath: Point2D[];
  routedPath: Point2D[];
  routedAroundObstacle: boolean;
  gapTooNarrow: boolean;
  clampedToLedge: boolean;
  droppedFromThinLedge: boolean;
  climbEvents: ClimbEvent[];
  fallEvents: FallEvent[];
  previewClimbEvents: ClimbEvent[];
  previewFallEvents: FallEvent[];
  openClimbEvents: ClimbEvent[];
  previewOpenClimbEvents: ClimbEvent[];
  gapJumpEvents: GapJumpEvent[];
  previewGapJumpEvents: GapJumpEvent[];
  dangerousTerrainEvents: DangerousTerrainEvent[];
  traversedHazardTags: string[];
  traversedDifficultPenalty: boolean;
  clampedByEngagementBuffer: boolean;
  /** Valid stacked walkable elevations at destination (`length >= 2` enables `[Alt]` floor switching). */
  availableTargetFloors: number[];
}

export interface PolylineTerrainInterval {
  sStart: number;
  sEnd: number;
  pStart: Point2D;
  pEnd: Point2D;
  segDir: Point2D;
  terrainPiece: TerrainPiece | null;
  floorZ: number;
  overImpassable: boolean;
  isBarrierVault?: boolean;
}

export interface SliceLayerStickyContext {
  startZ: number;
  effHeight: number;
  baseMaxRadius: number;
  movementRules: MovementRulesConfig;
  preferredTargetZ?: number | null;
  targetGoalPoint?: Point2D;
}

export function slicePolylineByTerrain(
  rawPoints: Point2D[],
  terrain: TerrainPiece[],
  impassableTag: string,
  layerCtx?: SliceLayerStickyContext
): PolylineTerrainInterval[] {
  const findMatchingFloorPieceAt = (
    pt: Point2D,
    chosenZ: number
  ): TerrainPiece | null => {
    for (let i = terrain.length - 1; i >= 0; i--) {
      const piece = terrain[i];
      if (piece.points.length < 3) continue;
      if (piece.tags.includes(impassableTag)) continue;
      if (isNonStandableBarrierPiece(piece)) continue;
      if (!pointInPolygon(pt, piece.points)) continue;
      if (Math.abs(piece.floorZ - chosenZ) <= 0.1) {
        return piece;
      }
    }
    return null;
  };

  const findTopBlockingBarrierAt = (
    pt: Point2D,
    curZ: number,
    effH: number
  ): TerrainPiece | null => {
    for (let i = terrain.length - 1; i >= 0; i--) {
      const piece = terrain[i];
      if (piece.points.length < 3) continue;
      if (piece.tags.includes(impassableTag)) continue;
      if (!isNonStandableBarrierPiece(piece)) continue;
      if (!doesPieceSolidMassOverlapUnitZ(piece, curZ, effH)) continue;
      if (pointInPolygon(pt, piece.points)) {
        return piece;
      }
    }
    return null;
  };

  const goalStackedFloors =
    layerCtx && layerCtx.targetGoalPoint
      ? getStackedWalkableFloorsAtPoint(
          layerCtx.targetGoalPoint,
          layerCtx.effHeight,
          terrain,
          layerCtx.movementRules
        )
      : null;

  const chooseLayerFloorAt = (
    midPt: Point2D,
    entryPt: Point2D,
    runningZ: number
  ): {
    floorZ: number;
    terrainPiece: TerrainPiece | null;
    overImpassable: boolean;
    isBarrierVault: boolean;
    nextRunningZ: number;
  } => {
    if (!layerCtx) {
      const walkablePiece = getTopmostTerrainAtPoint(midPt, terrain, {
        ignoreTag: impassableTag,
      });
      const rawTop = getTopmostTerrainAtPoint(midPt, terrain);
      const overImpassable = Boolean(
        rawTop && rawTop.tags.includes(impassableTag)
      );
      const fz = walkablePiece ? walkablePiece.floorZ : 0;
      return {
        floorZ: fz,
        terrainPiece: walkablePiece,
        overImpassable,
        isBarrierVault: false,
        nextRunningZ: fz,
      };
    }

    const { effHeight, movementRules, preferredTargetZ, baseMaxRadius } =
      layerCtx;
    const freeStep = movementRules.freeStepUpMaxInches;
    const climbingDeviceTags = movementRules.climbingDeviceTags ?? [
      "ladder",
      "stairs",
      "ramp",
      "climb_device",
    ];

    // Check impassable blocking at a given elevation
    const checkImpassableAtZ = (zCheck: number): boolean => {
      for (let i = terrain.length - 1; i >= 0; i--) {
        const p = terrain[i];
        if (p.points.length < 3 || !p.tags.includes(impassableTag)) continue;
        if (!doesImpassableOrBarrierBlockAtZ(p, zCheck, effHeight, impassableTag)) {
          continue;
        }
        if (pointInPolygon(midPt, p.points)) {
          return true;
        }
      }
      return false;
    };

    const overImpassableAtRunningZ = checkImpassableAtZ(runningZ);

    // Check non-impassable structural barrier (sandbag, stone/curtain wall, window sill, parapet)
    const barrier = !overImpassableAtRunningZ
      ? findTopBlockingBarrierAt(midPt, runningZ, effHeight)
      : null;
    if (barrier) {
      const crestZ = Math.max(barrier.floorZ, barrier.blockingZ);
      const nextRunZ =
        crestZ > runningZ + freeStep + 1e-5 ? crestZ : runningZ;
      return {
        floorZ: crestZ,
        terrainPiece: barrier,
        overImpassable: false,
        isBarrierVault: true,
        nextRunningZ: nextRunZ,
      };
    }

    const floors = getStackedWalkableFloorsAtPoint(
      midPt,
      effHeight,
      terrain,
      movementRules
    );
    let chosenZ = runningZ;
    if (floors.length === 1) {
      chosenZ = floors[0];
    } else if (floors.length >= 2) {
      const prefMatch =
        preferredTargetZ !== null && preferredTargetZ !== undefined
          ? floors.find((f) => Math.abs(f - preferredTargetZ) <= 0.2)
          : undefined;
      const goalAlsoHasPref =
        prefMatch !== undefined &&
        (!goalStackedFloors ||
          goalStackedFloors.some((gf) => Math.abs(gf - prefMatch) <= 0.2));

      if (prefMatch !== undefined && goalAlsoHasPref) {
        chosenZ = prefMatch;
      } else {
        // Check if entering across an Open-climb ladder/stairs/ramp connecting runningZ to a higher stacked floor
        const maxReach = Math.max(0.55, baseMaxRadius + 0.25);
        let ladderTargetZ: number | undefined;
        for (const fUp of floors) {
          if (fUp <= runningZ + freeStep + 1e-4) continue;
          const hasDevice = terrain.some((dev) => {
            if (dev.points.length < 3) return false;
            if (!dev.tags.some((t) => climbingDeviceTags.includes(t))) {
              return false;
            }
            if (dev.floorZ < runningZ - 0.55 || dev.floorZ > fUp + 0.55) {
              return false;
            }
            const d = pointInPolygon(entryPt, dev.points)
              ? 0
              : distanceToPolygonEdges(entryPt, dev.points);
            return d <= maxReach + 1e-4;
          });
          if (hasDevice) {
            ladderTargetZ = fUp;
            break;
          }
        }

        if (ladderTargetZ !== undefined) {
          chosenZ = ladderTargetZ;
        } else {
          const sticky = floors.find(
            (f) => Math.abs(f - runningZ) <= freeStep + 1e-4
          );
          if (sticky !== undefined) {
            chosenZ = sticky;
          } else {
            chosenZ = floors.reduce((best, f) =>
              Math.abs(f - runningZ) < Math.abs(best - runningZ) ? f : best
            );
          }
        }
      }
    }

    const overImpassable =
      Math.abs(chosenZ - runningZ) <= 1e-4
        ? overImpassableAtRunningZ
        : checkImpassableAtZ(chosenZ);

    return {
      floorZ: chosenZ,
      terrainPiece: findMatchingFloorPieceAt(midPt, chosenZ),
      overImpassable,
      isBarrierVault: false,
      nextRunningZ: chosenZ,
    };
  };

  if (rawPoints.length === 0) return [];
  if (rawPoints.length === 1) {
    const p = rawPoints[0];
    const picked = chooseLayerFloorAt(p, p, layerCtx ? layerCtx.startZ : 0);
    return [
      {
        sStart: 0,
        sEnd: 0,
        pStart: p,
        pEnd: p,
        segDir: { x: 0, y: 1 },
        terrainPiece: picked.terrainPiece,
        floorZ: picked.floorZ,
        overImpassable: picked.overImpassable,
        isBarrierVault: picked.isBarrierVault,
      },
    ];
  }

  const intervals: PolylineTerrainInterval[] = [];
  let cumS = 0;
  let runningZ = layerCtx ? layerCtx.startZ : 0;

  for (let segIdx = 0; segIdx < rawPoints.length - 1; segIdx++) {
    const a = rawPoints[segIdx];
    const b = rawPoints[segIdx + 1];
    const segLen = distance2D(a, b);
    if (segLen <= 1e-7) continue;

    const segDir = { x: (b.x - a.x) / segLen, y: (b.y - a.y) / segLen };
    const rawTs: number[] = [0, 1];
    for (const piece of terrain) {
      const pts = piece.points;
      if (pts.length < 3) continue;
      for (let i = 0; i < pts.length; i++) {
        collectSegmentEdgeParamTs(a, b, pts[i], pts[(i + 1) % pts.length], rawTs);
      }
    }
    rawTs.sort((t1, t2) => t1 - t2);
    const uniqueTs: number[] = [];
    for (const t of rawTs) {
      if (
        uniqueTs.length === 0 ||
        t - uniqueTs[uniqueTs.length - 1] > 1e-6
      ) {
        uniqueTs.push(t);
      }
    }
    if (uniqueTs[uniqueTs.length - 1] < 1 - 1e-6) {
      uniqueTs.push(1);
    } else {
      uniqueTs[uniqueTs.length - 1] = 1;
    }

    for (let k = 0; k < uniqueTs.length - 1; k++) {
      const t0 = uniqueTs[k];
      const t1 = uniqueTs[k + 1];
      const ds = (t1 - t0) * segLen;
      if (ds <= 1e-6) continue;

      const tMid = (t0 + t1) * 0.5;
      const midPt: Point2D = {
        x: a.x + (b.x - a.x) * tMid,
        y: a.y + (b.y - a.y) * tMid,
      };
      const pStart: Point2D = {
        x: a.x + (b.x - a.x) * t0,
        y: a.y + (b.y - a.y) * t0,
      };
      const pEnd: Point2D = {
        x: a.x + (b.x - a.x) * t1,
        y: a.y + (b.y - a.y) * t1,
      };
      const picked = chooseLayerFloorAt(midPt, pStart, runningZ);
      runningZ = picked.nextRunningZ;

      const prev = intervals[intervals.length - 1];
      if (
        prev &&
        (prev.terrainPiece?.id ?? null) === (picked.terrainPiece?.id ?? null) &&
        Math.abs(prev.floorZ - picked.floorZ) < 1e-6 &&
        prev.overImpassable === picked.overImpassable &&
        Boolean(prev.isBarrierVault) === picked.isBarrierVault &&
        Math.abs(prev.segDir.x - segDir.x) < 1e-4 &&
        Math.abs(prev.segDir.y - segDir.y) < 1e-4
      ) {
        prev.sEnd = cumS + t1 * segLen;
        prev.pEnd = pEnd;
        prev.segDir = segDir;
      } else {
        intervals.push({
          sStart: cumS + t0 * segLen,
          sEnd: cumS + t1 * segLen,
          pStart,
          pEnd,
          segDir,
          terrainPiece: picked.terrainPiece,
          floorZ: picked.floorZ,
          overImpassable: picked.overImpassable,
          isBarrierVault: picked.isBarrierVault,
        });
      }
    }

    cumS += segLen;
  }

  if (intervals.length === 0) {
    const p = rawPoints[0];
    const picked = chooseLayerFloorAt(p, p, layerCtx ? layerCtx.startZ : 0);
    intervals.push({
      sStart: 0,
      sEnd: 0,
      pStart: p,
      pEnd: p,
      segDir: { x: 0, y: 1 },
      terrainPiece: picked.terrainPiece,
      floorZ: picked.floorZ,
      overImpassable: picked.overImpassable,
      isBarrierVault: picked.isBarrierVault,
    });
  }

  return intervals;
}

export function computeWallBasePoint(
  pathPoints: Point2D[],
  sCross: number,
  pCross: Point2D,
  incomingDir: Point2D,
  upperPiece: TerrainPiece | null,
  lowerZ: number,
  rot: number,
  base: BaseShape,
  effHeight: number,
  terrain: TerrainPiece[],
  movementRules: MovementRulesConfig,
  blockers?: readonly UnitFootprint3D[],
  board?: BoardConfig
): { point: Point2D; backoffArcS: number; dirRadius: number } {
  const dirRadius = baseSupportRadiusInWorldDir(rot, base, incomingDir);
  const rawBackoffS = sCross - dirRadius;
  const backoffArcS = rawBackoffS <= 2.5e-3 ? 0 : Math.max(0, rawBackoffS);
  let cand = pointAtDistanceAlongPolyline(pathPoints, backoffArcS).point;

  if (
    upperPiece &&
    areBaseAndPolygonOverlapping2D(
      { center: cand, rot, base },
      upperPiece.points,
      1e-5
    )
  ) {
    const mtv = computeBasePolygonOverlapMTV(
      { center: cand, rot, base },
      upperPiece.points,
      pathPoints[0]
    );
    if (mtv) {
      cand = { x: cand.x + mtv.x, y: cand.y + mtv.y };
    }
  } else if (upperPiece && pointInPolygon(cand, upperPiece.points)) {
    cand = {
      x: pCross.x - incomingDir.x * (dirRadius + FLUSH_CONTACT_MARGIN_IN),
      y: pCross.y - incomingDir.y * (dirRadius + FLUSH_CONTACT_MARGIN_IN),
    };
  }

  cand = resolveNonOverlappingPosition({
    candidate: cand,
    rot,
    base,
    zEnd: lowerZ,
    effHeight,
    blockers: blockers ?? [],
    board,
    approachFrom: pathPoints[0],
    terrain,
    movementRules,
  });

  return {
    point: { x: roundCoord(cand.x), y: roundCoord(cand.y) },
    backoffArcS,
    dirRadius,
  };
}

export * from "./movePath3d";
