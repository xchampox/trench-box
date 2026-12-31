import type {
  ClimbEdgeKind,
  ClimbEvent,
  DangerousTerrainEvent,
  FallEvent,
  GapJumpEvent,
  Point2D,
  TerrainPiece,
} from "../types";
import {
  getBaseRadiiInches,
  distance2D,
  totalPolylineLength,
  pointAtDistanceAlongPolyline,
  baseSupportRadiusInWorldDir,
  FLUSH_CONTACT_MARGIN_IN,
  areBaseAndPolygonOverlapping2D,
  pointInPolygon,
  polygonCentroid,
  distanceToSegment,
  distanceToPolygonEdges,
  roundCoord,
  signedPolygonArea2,
  collectSegmentEdgeParamTs,
} from "./primitives";
import {
  isNonStandableBarrierPiece,
  doesPieceSolidMassOverlapUnitZ,
  doesImpassableOrBarrierBlockAtZ,
  resolveNonOverlappingPosition,
  getTopmostTerrainAtPoint,
  getTerrainFloorAtPoint,
  getStackedWalkableFloorsAtPoint,
  isBaseInAreaTerrain,
  measureMaxBaseFootprintReach2D,
  clampCenterToBaseFootprintReach2D,
  resolveLandingPosition3D,
  extractDangerousTerrainRiders,
  detectDangerousTerrainAtPosition,
  solveFlatSurfaceBelowLedgeEdge,
} from "./elevationSupport";
import {
  routeGroundPathAroundImpassable,
  type EvaluateMovePath3DInput,
  type EvaluatedMovePath3D,
  slicePolylineByTerrain,
  computeWallBasePoint,
} from "./pathfinding";

/**
 * Pure ruleset-driven 3D Flying vs. Ground Sheer-Wall Climb / Drop / Obstacle-Routing evaluator.
 * Reads all vertical thresholds, overhang ratios, and terrain tags strictly from `input.movementRules`.
 */
export function evaluateMovePath3D(
  input: EvaluateMovePath3DInput
): EvaluatedMovePath3D {
  const {
    rawPoints,
    startZ,
    rot,
    base,
    effHeight,
    maxMove,
    fly,
    ignoreDifficultTerrain = false,
    ignoreClimbAndFall = false,
    bypassLedgeBalance = false,
    bypassObstacleRouting = false,
    autoSnapZ,
    clampToMove,
    terrain,
    movementRules,
    blockers,
    board,
    enemyEngagementBuffer,
    footprintReachCap,
  } = input;

  if (rawPoints.length === 0) {
    return {
      landingPos: { x: 0, y: 0 },
      landingZ: startZ,
      desiredEndZ: startZ,
      horizLength: 0,
      effectiveMoveDist: 0,
      clampedEffectiveDist: 0,
      totalClimbCost: 0,
      isClamped: false,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: 0,
      clampedPath: [],
      overshootPath: [],
      routedPath: [],
      routedAroundObstacle: false,
      gapTooNarrow: false,
      clampedToLedge: false,
      droppedFromThinLedge: false,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      openClimbEvents: [],
      previewOpenClimbEvents: [],
      gapJumpEvents: [],
      previewGapJumpEvents: [],
      dangerousTerrainEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: false,
      availableTargetFloors: [startZ],
    };
  }

  const impassableTag = movementRules.impassableTag || "impassable";
  const freeClimbBaseWidth = movementRules.freeClimbBaseWidth ?? true;
  const gapSqueezeRatio = movementRules.gapSqueezeRatio ?? 0.5;
  const minAreaOverlap = movementRules.areaTerrainMinOverlapRatio ?? 0.5;
  const startPos = rawPoints[0];
  const rawDesiredPos = rawPoints[rawPoints.length - 1];
  const cap = Math.max(0, maxMove);
  // Rulebook p. 17: No part of a model's base may finish further horizontally from its move start
  // than its movement budget (prevents large 50mm/60mm bases from gaining net reach off shallow climbs).
  const effectiveReachCap =
    footprintReachCap ??
    (clampToMove
      ? { startCenter: startPos, startRot: rot, maxReachInches: cap }
      : undefined);

  const { rx: baseRx, ry: baseRy } = getBaseRadiiInches(base);
  const baseMaxR = Math.max(baseRx, baseRy);
  const baseArea = Math.PI * baseRx * baseRy;

  const overlapsAnyRestingBarrierAt = (pt: Point2D, zVal: number): boolean =>
    terrain.some((p) => {
      if (p.points.length < 3) return false;
      if (!p.tags.includes(impassableTag) && !isNonStandableBarrierPiece(p)) {
        return false;
      }
      if (!doesImpassableOrBarrierBlockAtZ(p, zVal, effHeight, impassableTag)) {
        return false;
      }
      return areBaseAndPolygonOverlapping2D(
        { center: pt, rot, base },
        p.points,
        1e-4
      );
    });

  const isCursorInsideNonStandableBarrierAt = (
    pt: Point2D,
    zVal: number
  ): boolean =>
    terrain.some((p) => {
      if (p.points.length < 3) return false;
      if (!p.tags.includes(impassableTag) && !isNonStandableBarrierPiece(p)) {
        return false;
      }
      if (!doesImpassableOrBarrierBlockAtZ(p, zVal, effHeight, impassableTag)) {
        return false;
      }
      return pointInPolygon(pt, p.points);
    });

  const backOffGoalBeforeNearBarrierFace = (
    legStart: Point2D,
    goalPt: Point2D,
    zVal: number
  ): Point2D => {
    if (!isCursorInsideNonStandableBarrierAt(goalPt, zVal)) {
      return goalPt;
    }
    const legLen = distance2D(legStart, goalPt);
    if (legLen <= 1e-5) return goalPt;
    const steps = Math.max(8, Math.ceil(legLen / 0.05));
    let tPrev = 1;
    for (let k = steps - 1; k >= 0; k--) {
      const t = k / steps;
      const cand = {
        x: legStart.x + (goalPt.x - legStart.x) * t,
        y: legStart.y + (goalPt.y - legStart.y) * t,
      };
      if (!overlapsAnyRestingBarrierAt(cand, zVal)) {
        let lo = t;
        let hi = tPrev;
        for (let iter = 0; iter < 12; iter++) {
          const mid = (lo + hi) * 0.5;
          const midPt = {
            x: legStart.x + (goalPt.x - legStart.x) * mid,
            y: legStart.y + (goalPt.y - legStart.y) * mid,
          };
          if (!overlapsAnyRestingBarrierAt(midPt, zVal)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        return {
          x: legStart.x + (goalPt.x - legStart.x) * lo,
          y: legStart.y + (goalPt.y - legStart.y) * lo,
        };
      }
      tPrev = t;
    }
    return legStart;
  };

  const polygonAreaAbs = (pts: readonly Point2D[]): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) * 0.5;
  };

  const isFootprintInTerrain = (
    center: Point2D,
    piece: TerrainPiece | null,
    forMinedContact = false
  ): boolean => {
    if (!piece || piece.points.length < 3) return false;
    if (isBaseInAreaTerrain({ center, rot, base }, piece.points, minAreaOverlap)) {
      return true;
    }
    if (
      forMinedContact &&
      piece.tags.includes("mined") &&
      polygonAreaAbs(piece.points) <= 0.5 * baseArea + 1e-6
    ) {
      return areBaseAndPolygonOverlapping2D(
        { center, rot, base },
        piece.points,
        1e-5
      );
    }
    return false;
  };

  const collectLandingHazardsAt = (
    pos: Point2D,
    zVal: number,
    includeDifficult: boolean
  ): string[] => {
    const tags = new Set<string>();
    for (const piece of terrain) {
      if (piece.tags.includes(impassableTag)) continue;
      if (
        Math.abs(piece.floorZ - zVal) >
        movementRules.freeStepUpMaxInches + 1e-4
      ) {
        continue;
      }
      if (
        includeDifficult &&
        piece.tags.includes(movementRules.difficultTag || "difficult") &&
        isFootprintInTerrain(pos, piece, false)
      ) {
        tags.add(movementRules.difficultTag || "difficult");
      }
      if (
        piece.tags.includes("dangerous") &&
        isFootprintInTerrain(pos, piece, false)
      ) {
        tags.add("dangerous");
      }
      if (
        piece.tags.includes("mined") &&
        isFootprintInTerrain(pos, piece, true)
      ) {
        tags.add("mined");
      }
    }
    return [...tags];
  };

  const overlapsAnyImpassable = (pt: Point2D, zVal = startZ): boolean =>
    overlapsAnyRestingBarrierAt(pt, zVal);

  const resolveFixedZLanding = (
    pt: Point2D,
    zVal: number
  ): { pos: Point2D; pushedByBuffer: boolean } => {
    const resolvedWithBuffer = resolveNonOverlappingPosition({
      candidate: pt,
      rot,
      base,
      zEnd: zVal,
      effHeight,
      blockers: blockers ?? [],
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      terrain,
      movementRules,
    });
    let pushedByBuffer = false;
    if (enemyEngagementBuffer) {
      const resolvedNoBuffer = resolveNonOverlappingPosition({
        candidate: pt,
        rot,
        base,
        zEnd: zVal,
        effHeight,
        blockers: blockers ?? [],
        board,
        approachFrom: startPos,
        terrain,
        movementRules,
      });
      pushedByBuffer =
        distance2D(resolvedWithBuffer, resolvedNoBuffer) > 5e-3;
    }
    return {
      pos: {
        x: roundCoord(resolvedWithBuffer.x),
        y: roundCoord(resolvedWithBuffer.y),
      },
      pushedByBuffer,
    };
  };

  // 1. Auto-Z OFF: pure horizontal 2D movement at fixed startZ (with obstacle routing for non-flying ground moves)
  if (!autoSnapZ) {
    const routeRes =
      !fly && !ignoreClimbAndFall && !bypassObstacleRouting
        ? routeGroundPathAroundImpassable({
            rawPoints,
            rot,
            base,
            terrain,
            impassableTag,
            board,
            gapSqueezeRatio,
            activeElevationsZ: [startZ],
            effHeight,
          })
        : {
            points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
            routedAroundObstacle: false,
            gapTooNarrow: false,
          };
    const pathPts = routeRes.points;
    const horizLength = totalPolylineLength(pathPts);
    const polyClamp = pointAtDistanceAlongPolyline(pathPts, cap);
    let activelyClamped = clampToMove && polyClamp.isClamped;
    const rawTarget = activelyClamped
      ? polyClamp.point
      : pathPts[pathPts.length - 1];
    let { pos: landingPos, pushedByBuffer } = resolveFixedZLanding(
      rawTarget,
      startZ
    );
    if (clampToMove && footprintReachCap) {
      const reachRes = clampCenterToBaseFootprintReach2D({
        startCenter: footprintReachCap.startCenter,
        startRot: footprintReachCap.startRot,
        endCenter: landingPos,
        endRot: rot,
        base,
        maxReachInches: footprintReachCap.maxReachInches,
      });
      if (reachRes.clamped) {
        activelyClamped = true;
        const fixedReach = resolveFixedZLanding(reachRes.center, startZ);
        landingPos = fixedReach.pos;
        pushedByBuffer = pushedByBuffer || fixedReach.pushedByBuffer;
      }
    }
    const clampedPath = activelyClamped
      ? [...polyClamp.clampedPath.slice(0, -1), { x: landingPos.x, y: landingPos.y }]
      : [...pathPts.slice(0, -1), { x: landingPos.x, y: landingPos.y }];
    return {
      landingPos,
      landingZ: startZ,
      desiredEndZ: startZ,
      horizLength,
      effectiveMoveDist: horizLength,
      clampedEffectiveDist: activelyClamped
        ? polyClamp.clampedLength
        : horizLength,
      totalClimbCost: 0,
      isClamped: activelyClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: activelyClamped ? polyClamp.overshoot : 0,
      clampedPath,
      overshootPath: activelyClamped ? polyClamp.overshootPath : [],
      routedPath: pathPts,
      routedAroundObstacle: routeRes.routedAroundObstacle,
      gapTooNarrow: routeRes.gapTooNarrow,
      clampedToLedge: false,
      droppedFromThinLedge: false,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      openClimbEvents: [],
      previewOpenClimbEvents: [],
      gapJumpEvents: [],
      previewGapJumpEvents: [],
      dangerousTerrainEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: pushedByBuffer,
      availableTargetFloors: [startZ],
    };
  }

  // 1.5. TELEPORT / FORCED IGNORE CLIMB & DIFFICULT (`ignoreClimbAndFall === true`)
  if (ignoreClimbAndFall) {
    const availableTargetFloors = getStackedWalkableFloorsAtPoint(
      rawDesiredPos,
      effHeight,
      terrain,
      movementRules
    );
    const horizLength = totalPolylineLength(rawPoints);
    const polyClamp = pointAtDistanceAlongPolyline(rawPoints, cap);
    const activelyClamped = clampToMove && polyClamp.isClamped;
    const rawTarget = activelyClamped ? polyClamp.point : rawDesiredPos;
    const resolved3D = resolveLandingPosition3D({
      candidate: rawTarget,
      rot,
      base,
      effHeight,
      terrain,
      movementRules,
      blockers,
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      bypassLedgeBalance,
      preferredTargetZ: input.preferredTargetZ ?? null,
    });
    const desired3D = activelyClamped
      ? resolveLandingPosition3D({
          candidate: rawDesiredPos,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
          approachFrom: startPos,
          enemyEngagementBuffer,
          bypassLedgeBalance,
          preferredTargetZ: input.preferredTargetZ ?? null,
        })
      : resolved3D;
    const clampedPath = activelyClamped
      ? polyClamp.clampedPath
      : [...rawPoints.slice(0, -1), resolved3D.pos];

    return {
      landingPos: resolved3D.pos,
      landingZ: resolved3D.z,
      desiredEndZ: desired3D.z,
      horizLength,
      effectiveMoveDist: horizLength,
      clampedEffectiveDist: activelyClamped
        ? polyClamp.clampedLength
        : totalPolylineLength(clampedPath),
      totalClimbCost: 0,
      isClamped: activelyClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: activelyClamped ? polyClamp.overshoot : 0,
      clampedPath,
      overshootPath: activelyClamped ? polyClamp.overshootPath : [],
      routedPath: rawPoints.map((p) => ({ x: p.x, y: p.y })),
      routedAroundObstacle: false,
      gapTooNarrow: false,
      clampedToLedge: resolved3D.clampedToLedge,
      droppedFromThinLedge: resolved3D.droppedFromThinLedge,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      openClimbEvents: [],
      previewOpenClimbEvents: [],
      gapJumpEvents: [],
      previewGapJumpEvents: [],
      dangerousTerrainEvents: [],
      traversedHazardTags: [],
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: resolved3D.pushedByBuffer,
      availableTargetFloors,
    };
  }

  // 2. FLYING (`fly === true`): ignores mid-path ground obstacle detours, enforces legal destination landing
  //    and true 3D diagonal hypotenuse between actual start (x0, y0, startZ) and actual landing (xEnd, yEnd, zEnd).
  if (fly) {
    const flyAvailableFloors = getStackedWalkableFloorsAtPoint(
      rawDesiredPos,
      effHeight,
      terrain,
      movementRules
    );
    const flyTargetLayerZ =
      input.preferredTargetZ !== null &&
      input.preferredTargetZ !== undefined &&
      flyAvailableFloors.some(
        (f) => Math.abs(f - input.preferredTargetZ!) <= 0.2
      )
        ? flyAvailableFloors.find(
            (f) => Math.abs(f - input.preferredTargetZ!) <= 0.2
          )!
        : flyAvailableFloors.length >= 2 &&
          flyAvailableFloors.some(
            (f) =>
              Math.abs(f - startZ) <= movementRules.freeStepUpMaxInches + 1e-4
          )
        ? flyAvailableFloors.find(
            (f) =>
              Math.abs(f - startZ) <= movementRules.freeStepUpMaxInches + 1e-4
          )!
        : flyAvailableFloors.length > 0
        ? flyAvailableFloors[flyAvailableFloors.length - 1]
        : startZ;
    const flyPrevAnchor =
      rawPoints.length >= 2 ? rawPoints[rawPoints.length - 2] : startPos;
    const flySafeGoal = backOffGoalBeforeNearBarrierFace(
      flyPrevAnchor,
      rawDesiredPos,
      flyTargetLayerZ
    );

    const desired3D = resolveLandingPosition3D({
      candidate: flySafeGoal,
      rot,
      base,
      effHeight,
      terrain,
      movementRules,
      blockers,
      board,
      approachFrom: flyPrevAnchor,
      enemyEngagementBuffer,
      bypassLedgeBalance,
      preferredTargetZ: flyTargetLayerZ,
    });

    const flyPoints = [
      ...rawPoints.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
      desired3D.pos,
    ];
    const horizLength = totalPolylineLength(flyPoints);
    const effectiveMoveDist = Math.hypot(horizLength, desired3D.z - startZ);
    const activelyClamped = clampToMove && effectiveMoveDist > cap + 1e-6;

    if (!activelyClamped) {
      let resolvedFly = desired3D;
      let reachWasClamped = false;
      if (clampToMove && footprintReachCap) {
        const reachRes = clampCenterToBaseFootprintReach2D({
          startCenter: footprintReachCap.startCenter,
          startRot: footprintReachCap.startRot,
          endCenter: desired3D.pos,
          endRot: rot,
          base,
          maxReachInches: footprintReachCap.maxReachInches,
        });
        if (reachRes.clamped) {
          reachWasClamped = true;
          resolvedFly = resolveLandingPosition3D({
            candidate: reachRes.center,
            rot,
            base,
            effHeight,
            terrain,
            movementRules,
            blockers,
            board,
            approachFrom: startPos,
            enemyEngagementBuffer,
            bypassLedgeBalance,
            preferredTargetZ: flyTargetLayerZ,
          });
        }
      }
      const finalFlyPos: Point2D = {
        x: roundCoord(resolvedFly.pos.x),
        y: roundCoord(resolvedFly.pos.y),
      };
      const finalClampedPath = [...flyPoints.slice(0, -1), finalFlyPos];
      const clampedEff = reachWasClamped
        ? Math.hypot(totalPolylineLength(finalClampedPath), resolvedFly.z - startZ)
        : effectiveMoveDist;
      const flyHazards = collectLandingHazardsAt(
        finalFlyPos,
        resolvedFly.z,
        false
      );
      const movedWhileFlying =
        horizLength > 1e-5 || Math.abs(resolvedFly.z - startZ) > 1e-5;
      const flyLandingDanger = movedWhileFlying
        ? detectDangerousTerrainAtPosition({
            pos: finalFlyPos,
            z: resolvedFly.z,
            rot,
            base,
            terrain,
            movementRules,
          })
        : null;
      return {
        landingPos: finalFlyPos,
        landingZ: resolvedFly.z,
        desiredEndZ: desired3D.z,
        horizLength,
        effectiveMoveDist,
        clampedEffectiveDist: clampedEff,
        totalClimbCost: 0,
        isClamped: reachWasClamped,
        clampedAtWallBase: false,
        shortClimbHeight: null,
        overshoot: reachWasClamped
          ? Math.max(0, effectiveMoveDist - clampedEff)
          : 0,
        clampedPath: finalClampedPath,
        overshootPath: reachWasClamped ? [finalFlyPos, desired3D.pos] : [],
        routedPath: flyPoints,
        routedAroundObstacle: false,
        gapTooNarrow: false,
        clampedToLedge: resolvedFly.clampedToLedge,
        droppedFromThinLedge: resolvedFly.droppedFromThinLedge,
        climbEvents: [],
        fallEvents: [],
        previewClimbEvents: [],
        previewFallEvents: [],
        openClimbEvents: [],
        previewOpenClimbEvents: [],
        gapJumpEvents: [],
        previewGapJumpEvents: [],
        dangerousTerrainEvents: flyLandingDanger
          ? [{ ...flyLandingDanger, spentInchesAtEntry: roundCoord(clampedEff) }]
          : [],
        traversedHazardTags: flyHazards,
        traversedDifficultPenalty: false,
        clampedByEngagementBuffer: resolvedFly.pushedByBuffer,
        availableTargetFloors: flyAvailableFloors,
      };
    }

    const intervals = slicePolylineByTerrain(flyPoints, terrain, impassableTag, {
      startZ,
      effHeight,
      baseMaxRadius: baseMaxR,
      movementRules,
      preferredTargetZ: flyTargetLayerZ,
      targetGoalPoint: desired3D.pos,
    });
    let bestS = 0;
    for (const iv of intervals) {
      if (iv.overImpassable || iv.isBarrierVault) {
        // Cannot end a clamped flight perched atop an impassable or non-standable barrier; back off to outer rim
        const preRad = baseSupportRadiusInWorldDir(rot, base, iv.segDir);
        const preS = Math.max(0, iv.sStart - preRad - FLUSH_CONTACT_MARGIN_IN);
        const prePt = pointAtDistanceAlongPolyline(flyPoints, preS).point;
        const preZ = getTerrainFloorAtPoint(prePt, terrain, impassableTag);
        if (
          Math.hypot(preS, preZ - startZ) <= cap + 1e-6 &&
          preS >= bestS &&
          !overlapsAnyImpassable(prePt, preZ)
        ) {
          bestS = preS;
        }
        continue;
      }
      const dz = Math.abs(iv.floorZ - startZ);
      if (dz <= cap + 1e-6) {
        const maxHorizOnFloor = Math.sqrt(Math.max(0, cap * cap - dz * dz));
        if (maxHorizOnFloor >= iv.sStart - 1e-6) {
          const candS = Math.min(iv.sEnd, maxHorizOnFloor);
          const candPt = pointAtDistanceAlongPolyline(flyPoints, candS).point;
          if (!overlapsAnyImpassable(candPt, iv.floorZ)) {
            if (candS >= bestS) {
              bestS = candS;
            }
          } else {
            // Search within [iv.sStart, candS] in case iv.sStart is clear and candS encroached on an upcoming rim
            const startPt = pointAtDistanceAlongPolyline(
              flyPoints,
              iv.sStart
            ).point;
            if (!overlapsAnyImpassable(startPt, iv.floorZ)) {
              let lo = iv.sStart;
              let hi = candS;
              for (let iter = 0; iter < 14; iter++) {
                const mid = (lo + hi) * 0.5;
                const midPt = pointAtDistanceAlongPolyline(flyPoints, mid).point;
                if (!overlapsAnyImpassable(midPt, iv.floorZ)) {
                  lo = mid;
                } else {
                  hi = mid;
                }
              }
              if (lo >= bestS) {
                bestS = lo;
              }
            }
          }
        }
      }
    }

    const split = pointAtDistanceAlongPolyline(flyPoints, bestS);
    let clamped3D = resolveLandingPosition3D({
      candidate: split.point,
      rot,
      base,
      effHeight,
      terrain,
      movementRules,
      blockers,
      board,
      approachFrom: startPos,
      enemyEngagementBuffer,
      bypassLedgeBalance,
      preferredTargetZ: flyTargetLayerZ,
    });
    if (clampToMove && footprintReachCap) {
      const reachRes = clampCenterToBaseFootprintReach2D({
        startCenter: footprintReachCap.startCenter,
        startRot: footprintReachCap.startRot,
        endCenter: clamped3D.pos,
        endRot: rot,
        base,
        maxReachInches: footprintReachCap.maxReachInches,
      });
      if (reachRes.clamped) {
        clamped3D = resolveLandingPosition3D({
          candidate: reachRes.center,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
          approachFrom: startPos,
          enemyEngagementBuffer,
          bypassLedgeBalance,
          preferredTargetZ: flyTargetLayerZ,
        });
      }
    }
    const finalClampedFlyPos: Point2D = {
      x: roundCoord(clamped3D.pos.x),
      y: roundCoord(clamped3D.pos.y),
    };
    const landedPath = [
      ...split.clampedPath.slice(0, -1),
      finalClampedFlyPos,
    ];
    const landedHoriz = totalPolylineLength(landedPath);
    const clampedEff = Math.min(
      cap,
      Math.hypot(landedHoriz, clamped3D.z - startZ)
    );
    const clampedFlyHazards = collectLandingHazardsAt(
      finalClampedFlyPos,
      clamped3D.z,
      false
    );
    const movedClampedFly =
      landedHoriz > 1e-5 || Math.abs(clamped3D.z - startZ) > 1e-5;
    const clampedFlyDanger = movedClampedFly
      ? detectDangerousTerrainAtPosition({
          pos: finalClampedFlyPos,
          z: clamped3D.z,
          rot,
          base,
          terrain,
          movementRules,
        })
      : null;

    return {
      landingPos: finalClampedFlyPos,
      landingZ: clamped3D.z,
      desiredEndZ: desired3D.z,
      horizLength,
      effectiveMoveDist,
      clampedEffectiveDist: clampedEff,
      totalClimbCost: 0,
      isClamped: true,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: Math.max(0, effectiveMoveDist - clampedEff),
      clampedPath: landedPath,
      overshootPath: split.overshootPath,
      routedPath: flyPoints,
      routedAroundObstacle: false,
      gapTooNarrow: false,
      clampedToLedge: clamped3D.clampedToLedge,
      droppedFromThinLedge: clamped3D.droppedFromThinLedge,
      climbEvents: [],
      fallEvents: [],
      previewClimbEvents: [],
      previewFallEvents: [],
      openClimbEvents: [],
      previewOpenClimbEvents: [],
      gapJumpEvents: [],
      previewGapJumpEvents: [],
      dangerousTerrainEvents: clampedFlyDanger
        ? [{ ...clampedFlyDanger, spentInchesAtEntry: roundCoord(clampedEff) }]
        : [],
      traversedHazardTags: clampedFlyHazards,
      traversedDifficultPenalty: false,
      clampedByEngagementBuffer: clamped3D.pushedByBuffer,
      availableTargetFloors: flyAvailableFloors,
    };
  }

  // 3. GROUND (`fly === false`, Auto-Z ON):
  //    a) Route around `"impassable"` terrain polygons (with 50% base-width mid-move gap squeeze, unless `bypassObstacleRouting`,
  //       allowing direct leaps over sunken jumpable chasms whose crossing width <= `0.5 * effectiveMoveCharacteristic`).
  //    b) Pre-resolve desired 3D landing (`40%` ledge overhang / thin-fence drop / solid walls) so unstandable
  //       `0.5"` fences drop cleanly to `0"` ground without charging false climb costs.
  //    c) Evaluate arc-length intervals with Open Ladders/Trenches, Sheer Climbs (up & optional down), Gap Jumps, and Dangerous Entry events.
  const effMoveCharacteristic = Math.max(
    0,
    input.effectiveMoveCharacteristic ?? maxMove
  );
  const gapJumpMinDepth = movementRules.gapJumpMinDepthInches ?? 1.0;
  const maxGapJumpWidth = Math.max(
    0,
    (movementRules.gapJumpMaxMoveRatio ?? 0.5) * effMoveCharacteristic
  );
  const preferClimbDown = Boolean(input.preferClimbDown);
  const climbingDeviceTags = movementRules.climbingDeviceTags ?? [
    "ladder",
    "stairs",
    "ramp",
    "climb_device",
  ];
  const trenchWallTags = movementRules.trenchWallTags ?? [
    movementRules.trenchTag || "trench",
    "trench_wall",
  ];
  const dangerousTag = movementRules.dangerousTag || "dangerous";

  const endFloorPreviewZ = getTerrainFloorAtPoint(
    rawDesiredPos,
    terrain,
    impassableTag
  );
  const minDirectLedgeZ = Math.min(startZ, endFloorPreviewZ);
  const terrainForRouting =
    !bypassObstacleRouting && maxGapJumpWidth > 1e-4 && rawPoints.length >= 2
      ? terrain.filter((piece) => {
          if (!piece.tags.includes(impassableTag) || piece.points.length < 3) {
            return true;
          }
          // Only sunken chasm pits strictly >= gapJumpMinDepth below both ledges with non-blocking tops can be jumped directly
          if (
            piece.floorZ > minDirectLedgeZ - gapJumpMinDepth + 1e-5 ||
            piece.blockingZ > minDirectLedgeZ + 1e-4
          ) {
            return true;
          }
          if (
            pointInPolygon(startPos, piece.points) ||
            pointInPolygon(rawDesiredPos, piece.points)
          ) {
            return true;
          }
          let maxCrossSpan = 0;
          for (let sIdx = 0; sIdx < rawPoints.length - 1; sIdx++) {
            const pA = rawPoints[sIdx];
            const pB = rawPoints[sIdx + 1];
            const segL = distance2D(pA, pB);
            if (segL <= 1e-6) continue;
            const ts: number[] = [];
            for (let eIdx = 0; eIdx < piece.points.length; eIdx++) {
              collectSegmentEdgeParamTs(
                pA,
                pB,
                piece.points[eIdx],
                piece.points[(eIdx + 1) % piece.points.length],
                ts
              );
            }
            if (ts.length >= 2) {
              ts.sort((a, b) => a - b);
              const span = (ts[ts.length - 1] - ts[0]) * segL;
              if (span > maxCrossSpan) maxCrossSpan = span;
            }
          }
          return !(maxCrossSpan > 1e-5 && maxCrossSpan <= maxGapJumpWidth + 1e-4);
        })
      : terrain;

  const rawGoalFloorsForRouting = getStackedWalkableFloorsAtPoint(
    rawDesiredPos,
    effHeight,
    terrain,
    movementRules
  );
  const routeTargetLayerZ =
    input.preferredTargetZ !== null &&
    input.preferredTargetZ !== undefined &&
    rawGoalFloorsForRouting.some(
      (f) => Math.abs(f - input.preferredTargetZ!) <= 0.2
    )
      ? rawGoalFloorsForRouting.find(
          (f) => Math.abs(f - input.preferredTargetZ!) <= 0.2
        )!
      : rawGoalFloorsForRouting.length > 0
      ? rawGoalFloorsForRouting.reduce((best, f) =>
          Math.abs(f - startZ) < Math.abs(best - startZ) ? f : best
        )
      : endFloorPreviewZ;

  const initialRoute = !bypassObstacleRouting
    ? routeGroundPathAroundImpassable({
        rawPoints,
        rot,
        base,
        terrain: terrainForRouting,
        impassableTag,
        board,
        gapSqueezeRatio,
        activeElevationsZ:
          Math.abs(routeTargetLayerZ - startZ) > 0.05
            ? [startZ, routeTargetLayerZ]
            : [startZ],
        effHeight,
      })
    : {
        points: rawPoints.map((p) => ({ x: p.x, y: p.y })),
        routedAroundObstacle: false,
        gapTooNarrow: false,
      };

  const preApproach =
    initialRoute.points.length >= 2
      ? initialRoute.points[initialRoute.points.length - 2]
      : startPos;

  // Determine layer-sticky destination floor across `initialRoute.points` (respecting ladders & `[Alt]` preferredTargetZ)
  const rawRouteEnd = initialRoute.points[initialRoute.points.length - 1];
  const previewIntervals = slicePolylineByTerrain(
    initialRoute.points,
    terrain,
    impassableTag,
    {
      startZ,
      effHeight,
      baseMaxRadius: baseMaxR,
      movementRules,
      preferredTargetZ: input.preferredTargetZ ?? null,
      targetGoalPoint: rawDesiredPos,
    }
  );
  let stickyPreviewEndZ = startZ;
  for (let pIdx = previewIntervals.length - 1; pIdx >= 0; pIdx--) {
    if (!previewIntervals[pIdx].isBarrierVault) {
      stickyPreviewEndZ = previewIntervals[pIdx].floorZ;
      break;
    }
  }
  let availableTargetFloors = getStackedWalkableFloorsAtPoint(
    rawDesiredPos,
    effHeight,
    terrain,
    movementRules
  );
  const chosenGroundTargetLayerZ =
    input.preferredTargetZ !== null &&
    input.preferredTargetZ !== undefined &&
    availableTargetFloors.some(
      (f) => Math.abs(f - input.preferredTargetZ!) <= 0.2
    )
      ? availableTargetFloors.find(
          (f) => Math.abs(f - input.preferredTargetZ!) <= 0.2
        )!
      : stickyPreviewEndZ;

  // If the cursor ended directly inside a parapet, window sill, or linear wall (without crossing clear onto a far floor),
  // back off along the final approach leg to clamp 0.00" flush against the near face.
  const safeGroundGoal = backOffGoalBeforeNearBarrierFace(
    preApproach,
    rawRouteEnd,
    chosenGroundTargetLayerZ
  );

  const desired3D = resolveLandingPosition3D({
    candidate: safeGroundGoal,
    rot,
    base,
    effHeight,
    terrain,
    movementRules,
    blockers,
    board,
    approachFrom: preApproach,
    enemyEngagementBuffer,
    bypassLedgeBalance,
    preferredTargetZ: chosenGroundTargetLayerZ,
  });
  if (availableTargetFloors.length < 2) {
    const landedFloors = getStackedWalkableFloorsAtPoint(
      desired3D.pos,
      effHeight,
      terrain,
      movementRules
    );
    if (landedFloors.length >= 2) {
      availableTargetFloors = landedFloors;
    }
  }

  const routedPoints: Point2D[] = [
    ...initialRoute.points.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
    desired3D.pos,
  ];
  const horizLength = totalPolylineLength(routedPoints);
  const desiredEndZ = desired3D.z;
  const intervals = slicePolylineByTerrain(routedPoints, terrain, impassableTag, {
    startZ,
    effHeight,
    baseMaxRadius: baseMaxR,
    movementRules,
    preferredTargetZ: chosenGroundTargetLayerZ,
    targetGoalPoint: desired3D.pos,
  });

  const diffTag = movementRules.difficultTag || "difficult";
  const diffMult = Math.max(1, movementRules.difficultTerrainMultiplier || 2.0);
  const initialStartTerrain = getTopmostTerrainAtPoint(startPos, terrain, {
    ignoreTag: impassableTag,
  });
  const baseStartHazards = collectLandingHazardsAt(startPos, startZ, true);
  const exemptEnemyIds = enemyEngagementBuffer?.exemptUnitIds
    ? new Set(enemyEngagementBuffer.exemptUnitIds)
    : null;

  const isSlopeTerrain = (piece: TerrainPiece | null): boolean =>
    Boolean(
      piece &&
        piece.tags.some((t) => movementRules.slopeTags.includes(t))
    );

  const intervalEntersAreaTerrain = (
    s0: number,
    s1: number,
    piece: TerrainPiece | null,
    forMined = false
  ): boolean => {
    if (!piece || piece.points.length < 3) return false;
    const endS = Math.max(s0, s1);
    const span = endS - s0;
    const steps = Math.max(2, Math.min(8, Math.ceil(span / 0.25) + 1));
    for (let k = 0; k <= steps; k++) {
      const s = steps === 0 ? s0 : s0 + (span * k) / steps;
      const pt = pointAtDistanceAlongPolyline(routedPoints, s).point;
      if (isFootprintInTerrain(pt, piece, forMined)) {
        return true;
      }
    }
    return false;
  };

  const findNearbyClimbingDevice = (
    crossPt: Point2D,
    lowerZ: number,
    upperZ: number
  ): TerrainPiece | null => {
    const maxReach = Math.max(0.55, Math.max(baseRx, baseRy) + 0.25);
    let bestDev: TerrainPiece | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const piece of terrain) {
      if (piece.points.length < 3) continue;
      if (!piece.tags.some((t) => climbingDeviceTags.includes(t))) continue;
      if (piece.floorZ < lowerZ - 0.55 || piece.floorZ > upperZ + 0.55) continue;
      const d = pointInPolygon(crossPt, piece.points)
        ? 0
        : distanceToPolygonEdges(crossPt, piece.points);
      if (d <= maxReach + 1e-4 && d < bestDist) {
        bestDist = d;
        bestDev = piece;
      }
    }
    return bestDev;
  };

  const hasTrenchWallTransition = (
    fromZ: number,
    fromTerrain: TerrainPiece | null,
    toZ: number,
    toTerrain: TerrainPiece | null
  ): boolean => {
    const absDelta = Math.abs(toZ - fromZ);
    if (absDelta > movementRules.trenchFreeExitMaxInches + 1e-6) return false;
    const fromHasTrenchWall = Boolean(
      fromTerrain &&
        (fromTerrain.tags.includes("trench_wall") ||
          (toZ > fromZ &&
            fromTerrain.tags.some((t) => trenchWallTags.includes(t))))
    );
    const toHasTrenchWall = Boolean(
      toTerrain &&
        (toTerrain.tags.includes("trench_wall") ||
          (toZ < fromZ &&
            toTerrain.tags.some((t) => trenchWallTags.includes(t))))
    );
    return fromHasTrenchWall || toHasTrenchWall;
  };

  const classifyVerticalTransition = (
    fromZ: number,
    fromTerrain: TerrainPiece | null,
    toZ: number,
    toTerrain: TerrainPiece | null,
    crossPt: Point2D
  ): {
    edgeKind: "open_step" | ClimbEdgeKind;
    verticalCost: number;
    riskyClimb: boolean;
    causesFall: boolean;
    device: TerrainPiece | null;
  } => {
    const deltaZ = toZ - fromZ;
    const absDelta = Math.abs(deltaZ);

    const fromSlope = isSlopeTerrain(fromTerrain);
    const toSlope = isSlopeTerrain(toTerrain);
    if (
      (deltaZ > 1e-5 &&
        (toSlope ||
          (fromSlope &&
            absDelta <= movementRules.trenchFreeExitMaxInches + 1e-6))) ||
      (deltaZ < -1e-5 && (fromSlope || toSlope))
    ) {
      return {
        edgeKind: "open_slope",
        verticalCost: 0,
        riskyClimb: false,
        causesFall: false,
        device: null,
      };
    }

    if (absDelta <= movementRules.freeStepUpMaxInches + 1e-6) {
      return {
        edgeKind: "open_step",
        verticalCost: 0,
        riskyClimb: false,
        causesFall: false,
        device: null,
      };
    }

    const device = findNearbyClimbingDevice(
      crossPt,
      Math.min(fromZ, toZ),
      Math.max(fromZ, toZ)
    );
    if (device) {
      const devIsSlope = isSlopeTerrain(device);
      if (devIsSlope) {
        return {
          edgeKind: "open_slope",
          verticalCost: 0,
          riskyClimb: false,
          causesFall: false,
          device,
        };
      }
      // Ladders/stairs: ascending charges +ΔZ (0 Risky roll); descending < 3.0" is free Jump Down (0 cost),
      // while descending >= 3.0" uses the ladder (ΔZ cost, 0 Fall Injury Roll).
      const ladderVertCost =
        deltaZ > 0 || absDelta >= movementRules.fallMinDropInches - 1e-6
          ? absDelta
          : 0;
      return {
        edgeKind: "open_ladder",
        verticalCost: ladderVertCost,
        riskyClimb: false,
        causesFall: false,
        device,
      };
    }

    if (hasTrenchWallTransition(fromZ, fromTerrain, toZ, toTerrain)) {
      // RAW v1.1 pp. 17, 19-20:
      // - Ascending trench walls (1.0" < ΔZ <= 3.0"): Open terrain (0 Risky rolls), paying verticalCost = ΔZ.
      // - Descending trench walls (-3.0" < ΔZ < 0", or <= 3.0" trench): free Jump Down (verticalCost = 0, 0 Fall).
      return {
        edgeKind: "open_trench",
        verticalCost: deltaZ > 0 ? absDelta : 0,
        riskyClimb: false,
        causesFall: false,
        device: null,
      };
    }

    if (deltaZ > 0) {
      return {
        edgeKind: "sheer",
        verticalCost: absDelta,
        riskyClimb: true,
        causesFall: false,
        device: null,
      };
    }

    if (preferClimbDown && absDelta >= movementRules.fallMinDropInches - 1e-6) {
      return {
        edgeKind: "sheer",
        verticalCost: absDelta,
        riskyClimb: true,
        causesFall: false,
        device: null,
      };
    }

    return {
      edgeKind: "sheer",
      verticalCost: 0,
      riskyClimb: false,
      causesFall: absDelta >= movementRules.fallMinDropInches - 1e-6,
      device: null,
    };
  };

  const isGapFloorOccupiedByBlocker = (
    segA: Point2D,
    segB: Point2D,
    floorZ: number
  ): boolean => {
    if (!blockers || blockers.length === 0) return false;
    for (const b of blockers) {
      if (Math.abs(b.z - floorZ) >= 2.0 - 1e-4) continue;
      const bRadii = getBaseRadiiInches(b.base);
      const bMaxR = Math.max(bRadii.rx, bRadii.ry);
      const extraEngBuf =
        enemyEngagementBuffer &&
        b.side === enemyEngagementBuffer.opposingSide &&
        (!exemptEnemyIds || !exemptEnemyIds.has(b.id))
          ? enemyEngagementBuffer.bufferInches
          : 0;
      const clearance = baseMaxR + bMaxR + extraEngBuf;
      if (distanceToSegment(b.center, segA, segB) < clearance - 1e-3) {
        return true;
      }
    }
    return false;
  };

  interface GroundSimResult {
    effectiveMoveDist: number;
    totalClimbCost: number;
    traversedDifficultPenalty: boolean;
    climbEvents: ClimbEvent[];
    fallEvents: FallEvent[];
    previewClimbEvents: ClimbEvent[];
    previewFallEvents: FallEvent[];
    openClimbEvents: ClimbEvent[];
    previewOpenClimbEvents: ClimbEvent[];
    gapJumpEvents: GapJumpEvent[];
    previewGapJumpEvents: GapJumpEvent[];
    airborneArcSpans: { s0: number; s1: number }[];
    hazardSet: Set<string>;
    hasClamped: boolean;
    clampedAtWallBase: boolean;
    shortClimbHeight: number | null;
    clampArcS: number;
    rawClampPoint: Point2D;
    rawClampZ: number;
    clampedEffectiveDist: number;
    sawSkippedSafeWalkableGap: boolean;
  }

  const simulateGroundIntervals = (
    skipSafeWalkableGapJumps: boolean
  ): GroundSimResult => {
    let cumEffective = 0;
    let totalClimbCost = 0;
    let prevZ = startZ;
    let prevTerrain = initialStartTerrain;
    let traversedDifficultPenalty = false;

    const climbEvents: ClimbEvent[] = [];
    const fallEvents: FallEvent[] = [];
    const previewClimbEvents: ClimbEvent[] = [];
    const previewFallEvents: FallEvent[] = [];
    const openClimbEvents: ClimbEvent[] = [];
    const previewOpenClimbEvents: ClimbEvent[] = [];
    const gapJumpEvents: GapJumpEvent[] = [];
    const previewGapJumpEvents: GapJumpEvent[] = [];
    const airborneArcSpans: { s0: number; s1: number }[] = [];
    const hazardSet = new Set<string>(baseStartHazards);

    let hasClamped = false;
    let clampedAtWallBase = false;
    let shortClimbHeight: number | null = null;
    let clampArcS = horizLength;
    let rawClampPoint: Point2D = desired3D.pos;
    let rawClampZ = desiredEndZ;
    let clampedEffectiveDist = 0;
    let sawSkippedSafeWalkableGap = false;
    let consumedSlopeRiseAtIntervalIdx = -1;

    // Detect whether interval `idx` (`zTakeoff`) leaps across depression intervals `[idx + 1 .. k - 1]` onto `intervals[k]` (`zLanding`)
    const detectGapCrossingFromInterval = (
      idx: number,
      zTakeoff: number,
      takeoffTerrain: TerrainPiece | null
    ): {
      landingIdx: number;
      gapWidth: number;
      minDepressionZ: number;
      depthInches: number;
      isTinyFreeCrack: boolean;
      jumpDir: Point2D;
      baseWidthInDir: number;
    } | null => {
      const ivTakeoff = intervals[idx];
      if (ivTakeoff.overImpassable) return null;

      for (let k = idx + 2; k < intervals.length; k++) {
        const ivLand = intervals[k];
        if (ivLand.overImpassable) continue;

        const zLanding = ivLand.floorZ;
        const minLedgeZ = Math.min(zTakeoff, zLanding);
        const pTakeoff = ivTakeoff.pEnd;
        const pLanding = ivLand.pStart;
        const chordDist = distance2D(pTakeoff, pLanding);
        const arcGap = Math.max(0, ivLand.sStart - ivTakeoff.sEnd);
        const gapWidth = Math.max(chordDist, arcGap);
        if (gapWidth <= 1e-5) continue;

        // Every intermediate interval must be a depression >= gapJumpMinDepth below both ledges
        let allDepressed = true;
        let minDepZ = Number.POSITIVE_INFINITY;
        let hasHazardOrObstacleInGap = false;
        let hasDifficultInGap = false;

        for (let j = idx + 1; j < k; j++) {
          const midIv = intervals[j];
          const midPt = {
            x: (midIv.pStart.x + midIv.pEnd.x) * 0.5,
            y: (midIv.pStart.y + midIv.pEnd.y) * 0.5,
          };
          const rawTop = getTopmostTerrainAtPoint(midPt, terrain);
          const effFloorZ =
            midIv.overImpassable && rawTop ? rawTop.floorZ : midIv.floorZ;
          const effBlockZ =
            midIv.overImpassable && rawTop ? rawTop.blockingZ : midIv.floorZ;

          if (
            effFloorZ > minLedgeZ - gapJumpMinDepth + 1e-5 ||
            effBlockZ > minLedgeZ + 1e-4
          ) {
            allDepressed = false;
            break;
          }
          if (effFloorZ < minDepZ) minDepZ = effFloorZ;
          if (
            midIv.overImpassable ||
            midIv.isBarrierVault ||
            (midIv.terrainPiece &&
              (midIv.terrainPiece.tags.includes(dangerousTag) ||
                midIv.terrainPiece.tags.includes("mined"))) ||
            isGapFloorOccupiedByBlocker(midIv.pStart, midIv.pEnd, effFloorZ)
          ) {
            hasHazardOrObstacleInGap = true;
          }
          if (
            !ignoreDifficultTerrain &&
            midIv.terrainPiece &&
            midIv.terrainPiece.tags.includes(diffTag) &&
            diffMult > 1 + 1e-6
          ) {
            hasDifficultInGap = true;
          }
        }

        if (!allDepressed) break;

        // Check vertical transitions along the walk-through path `[idx -> idx+1 -> ... -> k]`
        let walkHasRiskyOrFall = false;
        let walkHasVerticalCost = false;
        if (!hasHazardOrObstacleInGap) {
          let walkPrevZ = zTakeoff;
          let walkPrevTerrain = takeoffTerrain;
          for (let j = idx + 1; j <= k; j++) {
            const stepIv = intervals[j];
            if (Math.abs(stepIv.floorZ - walkPrevZ) > 1e-5) {
              const stepTrans = classifyVerticalTransition(
                walkPrevZ,
                walkPrevTerrain,
                stepIv.floorZ,
                stepIv.terrainPiece,
                stepIv.pStart
              );
              if (stepTrans.riskyClimb || stepTrans.causesFall) {
                walkHasRiskyOrFall = true;
                break;
              }
              if (
                stepTrans.verticalCost > 1e-6 ||
                (stepTrans.edgeKind === "open_slope" &&
                  stepIv.floorZ > walkPrevZ + 1e-5)
              ) {
                walkHasVerticalCost = true;
              }
            }
            walkPrevZ = stepIv.floorZ;
            walkPrevTerrain = stepIv.terrainPiece;
          }
        }

        const isSafeWalkable = !hasHazardOrObstacleInGap && !walkHasRiskyOrFall;
        const walkHasCostPenalty = walkHasVerticalCost || hasDifficultInGap;

        // If walking through is already 100% free Open terrain (0 vertical/difficult cost, 0 rolls), never jump!
        if (isSafeWalkable && !walkHasCostPenalty) {
          return null;
        }

        const jumpDir =
          chordDist > 1e-6
            ? {
                x: (pLanding.x - pTakeoff.x) / chordDist,
                y: (pLanding.y - pTakeoff.y) / chordDist,
              }
            : ivTakeoff.segDir;
        const baseWidthInDir =
          2 * baseSupportRadiusInWorldDir(rot, base, jumpDir);

        if (gapWidth < baseWidthInDir - 1e-4) {
          return {
            landingIdx: k,
            gapWidth,
            minDepressionZ: minDepZ,
            depthInches: minLedgeZ - minDepZ,
            isTinyFreeCrack: true,
            jumpDir,
            baseWidthInDir,
          };
        }

        if (gapWidth <= maxGapJumpWidth + 1e-4) {
          // Safe Walk-Through Priority (Rulebook p. 20):
          // On Pass 1 (`skipSafeWalkableGapJumps`), prefer roll-free walk-through across safe open trenches;
          // if the destination exceeds safe walk-through budget, Pass 2 re-enables Risky Gap Jump.
          if (isSafeWalkable && skipSafeWalkableGapJumps) {
            sawSkippedSafeWalkableGap = true;
            return null;
          }
          return {
            landingIdx: k,
            gapWidth,
            minDepressionZ: minDepZ,
            depthInches: minLedgeZ - minDepZ,
            isTinyFreeCrack: false,
            jumpDir,
            baseWidthInDir,
          };
        }

        return null;
      }

      return null;
    };

    let pendingFreeRoofEndS = 0;

    for (let i = 0; i < intervals.length; i++) {
      const iv = intervals[i];
      const isFreeStepBarrierVault = Boolean(
        iv.isBarrierVault &&
          iv.floorZ >= prevZ - 1e-6 &&
          iv.floorZ - prevZ <= movementRules.freeStepUpMaxInches + 1e-6
      );
      const isThinUnstandableDropLip = Boolean(
        !iv.isBarrierVault &&
          !isSlopeTerrain(iv.terrainPiece) &&
          iv.floorZ < prevZ - 1e-5 &&
          i + 1 < intervals.length &&
          intervals[i + 1].floorZ < iv.floorZ - 1e-5 &&
          iv.sEnd - iv.sStart <
            2 * baseSupportRadiusInWorldDir(rot, base, iv.segDir) - 1e-4
      );
      const skipIntermediateZ =
        isFreeStepBarrierVault || isThinUnstandableDropLip;
      const nextZ = skipIntermediateZ ? prevZ : iv.floorZ;
      const nextTerrain = skipIntermediateZ ? prevTerrain : iv.terrainPiece;

      let activeSlopeAscent: {
        riseZ: number;
        lowerZ: number;
        upperZ: number;
        terrain: TerrainPiece | null;
      } | null = null;

      if (Math.abs(nextZ - prevZ) > 1e-5 && (i > 0 || iv.sEnd > 1e-6)) {
        const deltaZ = nextZ - prevZ;
        const trans = classifyVerticalTransition(
          prevZ,
          prevTerrain,
          nextZ,
          nextTerrain,
          iv.pStart
        );

        if (deltaZ > 0) {
          if (trans.edgeKind === "open_slope") {
            if (i === consumedSlopeRiseAtIntervalIdx) {
              // Rise already integrated continuously over the preceding bridging ramp interval
            } else if (isSlopeTerrain(nextTerrain)) {
              const nextAfter =
                i + 1 < intervals.length ? intervals[i + 1] : null;
              const isBridgingRamp = Boolean(
                nextAfter &&
                  !nextAfter.overImpassable &&
                  !nextAfter.isBarrierVault &&
                  !isSlopeTerrain(nextAfter.terrainPiece) &&
                  nextAfter.floorZ > nextZ + 1e-5 &&
                  nextAfter.floorZ - nextZ <=
                    movementRules.trenchFreeExitMaxInches + 1e-6
              );
              const rampTopZ = isBridgingRamp ? nextAfter!.floorZ : nextZ;
              const rampRiseZ = rampTopZ - prevZ;
              if (isBridgingRamp) {
                consumedSlopeRiseAtIntervalIdx = i + 1;
              }
              activeSlopeAscent = {
                riseZ: rampRiseZ,
                lowerZ: prevZ,
                upperZ: rampTopZ,
                terrain: nextTerrain,
              };
            } else {
              // Model started on a slope/ramp piece (or clipped a nearby ramp device) and stepped up onto a higher deck
              const prevIv = i > 0 ? intervals[i - 1] : null;
              const dxPrev =
                isSlopeTerrain(prevTerrain) && prevIv
                  ? Math.max(0, prevIv.sEnd - prevIv.sStart)
                  : 0;
              const slopeExtraCost =
                dxPrev > 1e-5 ? Math.hypot(dxPrev, deltaZ) - dxPrev : deltaZ;
              const rampEv: ClimbEvent = {
                climbHeight: roundCoord(deltaZ),
                verticalCost: roundCoord(slopeExtraCost),
                wallBasePoint: {
                  x: roundCoord(iv.pStart.x),
                  y: roundCoord(iv.pStart.y),
                },
                fullLedgePoint: {
                  x: roundCoord(iv.pStart.x),
                  y: roundCoord(iv.pStart.y),
                },
                lowerZ: prevZ,
                upperZ: nextZ,
                terrainId:
                  trans.device?.id ?? prevTerrain?.id ?? nextTerrain?.id ?? null,
                terrainLabel:
                  trans.device?.label ??
                  prevTerrain?.label ??
                  nextTerrain?.label ??
                  "Sloped Ramp",
                direction: "up",
                startZ: prevZ,
                endZ: nextZ,
                startSidePoint: {
                  x: roundCoord(iv.pStart.x),
                  y: roundCoord(iv.pStart.y),
                },
                endSidePoint: {
                  x: roundCoord(iv.pStart.x),
                  y: roundCoord(iv.pStart.y),
                },
                spentInchesBeforeClimb: roundCoord(cumEffective),
                edgeKind: "open_slope",
                requiresRiskyRoll: false,
              };
              if (slopeExtraCost > 1e-5) {
                previewOpenClimbEvents.push(rampEv);
                totalClimbCost += slopeExtraCost;
                if (
                  clampToMove &&
                  !hasClamped &&
                  cumEffective + slopeExtraCost > cap + 1e-6
                ) {
                  hasClamped = true;
                  clampedAtWallBase = true;
                  shortClimbHeight = roundCoord(deltaZ);
                  clampArcS = Math.max(0, iv.sStart);
                  rawClampPoint = pointAtDistanceAlongPolyline(
                    routedPoints,
                    clampArcS
                  ).point;
                  rawClampZ = prevZ;
                  clampedEffectiveDist = cumEffective;
                }
                cumEffective += slopeExtraCost;
                if (!hasClamped) {
                  openClimbEvents.push(rampEv);
                }
              }
            }
          } else if (trans.riskyClimb || trans.verticalCost > 1e-6) {
            const wallBase = computeWallBasePoint(
              routedPoints,
              iv.sStart,
              iv.pStart,
              iv.segDir,
              nextTerrain,
              prevZ,
              rot,
              base,
              effHeight,
              terrain,
              movementRules,
              blockers,
              board
            );
            const fullLedgeArcS = Math.min(
              horizLength,
              iv.sStart + wallBase.dirRadius
            );
            const fullLedgePt = pointAtDistanceAlongPolyline(
              routedPoints,
              fullLedgeArcS
            ).point;
            const roundedLedgePt = {
              x: roundCoord(fullLedgePt.x),
              y: roundCoord(fullLedgePt.y),
            };

            const climbEv: ClimbEvent = {
              climbHeight: roundCoord(deltaZ),
              verticalCost: roundCoord(trans.verticalCost),
              wallBasePoint: wallBase.point,
              fullLedgePoint: roundedLedgePt,
              lowerZ: prevZ,
              upperZ: nextZ,
              terrainId:
                trans.device?.id ?? nextTerrain?.id ?? prevTerrain?.id ?? null,
              terrainLabel:
                trans.device?.label ??
                nextTerrain?.label ??
                (prevTerrain ? `${prevTerrain.label} Parapet` : "Sheer Wall"),
              direction: "up",
              startZ: prevZ,
              endZ: nextZ,
              startSidePoint: wallBase.point,
              endSidePoint: roundedLedgePt,
              spentInchesBeforeClimb: roundCoord(cumEffective),
              edgeKind:
                trans.edgeKind === "open_ladder" ||
                trans.edgeKind === "open_trench"
                  ? trans.edgeKind
                  : "sheer",
              requiresRiskyRoll: trans.riskyClimb,
            };

            if (trans.riskyClimb) {
              previewClimbEvents.push(climbEv);
            } else {
              previewOpenClimbEvents.push(climbEv);
            }

            if (trans.verticalCost > 1e-6) {
              totalClimbCost += trans.verticalCost;
              if (freeClimbBaseWidth) {
                pendingFreeRoofEndS = Math.max(
                  pendingFreeRoofEndS,
                  iv.sStart + wallBase.dirRadius
                );
              }

              if (
                clampToMove &&
                !hasClamped &&
                cumEffective + trans.verticalCost > cap + 1e-6
              ) {
                hasClamped = true;
                clampedAtWallBase = true;
                shortClimbHeight = roundCoord(trans.verticalCost);
                clampArcS = wallBase.backoffArcS;
                rawClampPoint = wallBase.point;
                rawClampZ = prevZ;
                clampedEffectiveDist = cumEffective;
              }

              cumEffective += trans.verticalCost;
            }

            if (!hasClamped) {
              if (trans.riskyClimb) {
                climbEvents.push(climbEv);
              } else {
                openClimbEvents.push(climbEv);
              }
            }
          }
        } else {
          // Downward transition
          pendingFreeRoofEndS = 0;
          const drop = prevZ - nextZ;
          const dirRad = baseSupportRadiusInWorldDir(rot, base, iv.segDir);
          const topBackoffS = Math.max(0, iv.sStart - dirRad);
          const rawTopLedgePt = pointAtDistanceAlongPolyline(
            routedPoints,
            topBackoffS
          ).point;
          const topLedgePos = {
            x: roundCoord(rawTopLedgePt.x),
            y: roundCoord(rawTopLedgePt.y),
          };
          const bottomAdvanceS = Math.min(
            horizLength,
            iv.sStart + dirRad + FLUSH_CONTACT_MARGIN_IN
          );
          const rawBottomCand = pointAtDistanceAlongPolyline(
            routedPoints,
            bottomAdvanceS
          ).point;
          const relBottom = resolveNonOverlappingPosition({
            candidate: rawBottomCand,
            rot,
            base,
            zEnd: nextZ,
            effHeight,
            blockers: blockers ?? [],
            board,
            approachFrom: iv.pStart,
            terrain,
            movementRules,
          });
          const fallLandingPos = {
            x: roundCoord(relBottom.x),
            y: roundCoord(relBottom.y),
          };

          if (trans.riskyClimb) {
            // Explicit Sheer Climb Down (`preferClimbDown === true` on unladdered >= 3.0" drop)
            const downClimbEv: ClimbEvent = {
              climbHeight: roundCoord(drop),
              verticalCost: roundCoord(trans.verticalCost),
              wallBasePoint: fallLandingPos,
              fullLedgePoint: topLedgePos,
              lowerZ: nextZ,
              upperZ: prevZ,
              terrainId: prevTerrain?.id ?? nextTerrain?.id ?? null,
              terrainLabel: prevTerrain?.label ?? "Sheer Ledge",
              direction: "down",
              startZ: prevZ,
              endZ: nextZ,
              startSidePoint: topLedgePos,
              endSidePoint: fallLandingPos,
              spentInchesBeforeClimb: roundCoord(cumEffective),
              edgeKind: "sheer",
              requiresRiskyRoll: true,
            };
            previewClimbEvents.push(downClimbEv);
            totalClimbCost += trans.verticalCost;

            if (freeClimbBaseWidth) {
              pendingFreeRoofEndS = Math.max(
                pendingFreeRoofEndS,
                iv.sStart + dirRad
              );
            }

            if (
              clampToMove &&
              !hasClamped &&
              cumEffective + trans.verticalCost > cap + 1e-6
            ) {
              hasClamped = true;
              clampedAtWallBase = true;
              shortClimbHeight = roundCoord(trans.verticalCost);
              clampArcS = topBackoffS;
              rawClampPoint = topLedgePos;
              rawClampZ = prevZ;
              clampedEffectiveDist = cumEffective;
            }

            cumEffective += trans.verticalCost;
            if (!hasClamped) {
              climbEvents.push(downClimbEv);
            }
          } else if (trans.edgeKind === "open_ladder") {
            // Only charge/record paid downward ladder descent (>= 3.0" avoiding Fall).
            // Free < 3.0" Jump Down charges 0" and emits 0 openClimbEvents!
            if (trans.verticalCost > 1e-6) {
              const openDownEv: ClimbEvent = {
                climbHeight: roundCoord(drop),
                verticalCost: roundCoord(trans.verticalCost),
                wallBasePoint: fallLandingPos,
                fullLedgePoint: topLedgePos,
                lowerZ: nextZ,
                upperZ: prevZ,
                terrainId:
                  trans.device?.id ?? prevTerrain?.id ?? nextTerrain?.id ?? null,
                terrainLabel:
                  trans.device?.label ?? prevTerrain?.label ?? "Open Descent",
                direction: "down",
                startZ: prevZ,
                endZ: nextZ,
                startSidePoint: topLedgePos,
                endSidePoint: fallLandingPos,
                spentInchesBeforeClimb: roundCoord(cumEffective),
                edgeKind: "open_ladder",
                requiresRiskyRoll: false,
              };
              previewOpenClimbEvents.push(openDownEv);
              totalClimbCost += trans.verticalCost;
              if (freeClimbBaseWidth) {
                pendingFreeRoofEndS = Math.max(
                  pendingFreeRoofEndS,
                  iv.sStart + dirRad
                );
              }
              if (
                clampToMove &&
                !hasClamped &&
                cumEffective + trans.verticalCost > cap + 1e-6
              ) {
                hasClamped = true;
                clampedAtWallBase = true;
                shortClimbHeight = roundCoord(trans.verticalCost);
                clampArcS = topBackoffS;
                rawClampPoint = topLedgePos;
                rawClampZ = prevZ;
                clampedEffectiveDist = cumEffective;
              }
              cumEffective += trans.verticalCost;
              if (!hasClamped) {
                openClimbEvents.push(openDownEv);
              }
            }
          } else if (
            trans.edgeKind === "open_trench" ||
            trans.edgeKind === "open_slope"
          ) {
            // Free < 3.0" Jump Down into trench or descending ramp: 0" vertical cost, 0 Fall, 0 openClimbEvents.
          } else if (trans.causesFall) {
            const bonusDiv = Math.max(0.1, movementRules.fallBonusDicePerInches);
            const fallEv: FallEvent = {
              dropInches: roundCoord(drop),
              bonusInjuryDice: Math.floor((drop + 1e-6) / bonusDiv),
              fromZ: prevZ,
              toZ: nextZ,
              ...(prevTerrain ? { fromTerrainLabel: prevTerrain.label } : {}),
              topLedgePos,
              fallLandingPos,
              fallLandingZ: nextZ,
              spentInchesAtDrop: roundCoord(cumEffective),
              canClimbDown: !clampToMove || cumEffective + drop <= cap + 1e-6,
            };
            previewFallEvents.push(fallEv);
            if (!hasClamped) {
              fallEvents.push(fallEv);
            }
          }
        }

        prevZ = nextZ;
        prevTerrain = nextTerrain;
      }

      // Check if `iv` ends at a jumpable gap `[iv.sEnd .. intervals[k].sStart]`
      const gapCrossing = detectGapCrossingFromInterval(i, prevZ, prevTerrain);

      // Determine paid horizontal arc span `[paidStartS, paidEndS]` on this interval:
      //  - After an upward sheer/ladder/trench climb or gap jump (`freeClimbBaseWidth`), `[iv.sStart, min(iv.sEnd, pendingFreeRoofEndS)]`
      //    is the free `0.00"` ledge placement zone up to `fullLedgePoint` (`+R`).
      //  - Before an upcoming vertical climb (`verticalCost > 0`) or gap jump, approach ends at flush outer
      //    contact `s_edge - R_dir`.
      let paidStartS = freeClimbBaseWidth
        ? Math.min(iv.sEnd, Math.max(iv.sStart, pendingFreeRoofEndS))
        : iv.sStart;
      let paidEndS = iv.sEnd;

      if (gapCrossing && !gapCrossing.isTinyFreeCrack && freeClimbBaseWidth) {
        const takeoffDirRad = baseSupportRadiusInWorldDir(
          rot,
          base,
          gapCrossing.jumpDir
        );
        const rawTakeoffS = iv.sEnd - takeoffDirRad;
        const takeoffContactS =
          rawTakeoffS <= 2.5e-3 ? 0 : Math.max(iv.sStart, rawTakeoffS);
        paidEndS = Math.min(paidEndS, takeoffContactS);
      } else if (
        freeClimbBaseWidth &&
        !gapCrossing &&
        i + 1 < intervals.length
      ) {
        const nextIv = intervals[i + 1];
        if (Math.abs(nextIv.floorZ - nextZ) > 1e-5) {
          const upcoming = classifyVerticalTransition(
            nextZ,
            nextTerrain,
            nextIv.floorZ,
            nextIv.terrainPiece,
            nextIv.pStart
          );
          if (upcoming.verticalCost > 1e-6) {
            const approachDirRad = baseSupportRadiusInWorldDir(
              rot,
              base,
              nextIv.segDir
            );
            const rawContactS = nextIv.sStart - approachDirRad;
            const contactS =
              rawContactS <= 2.5e-3 ? 0 : Math.max(iv.sStart, rawContactS);
            paidEndS = Math.min(paidEndS, contactS);
          }
        }
      }

      const ds = Math.max(0, paidEndS - paidStartS);
      const rawIntervalLen = Math.max(0, iv.sEnd - iv.sStart);
      const wasClampedBeforeInterval = hasClamped;
      const isDifficultInterval = Boolean(
        !ignoreDifficultTerrain &&
          rawIntervalLen > 1e-6 &&
          nextTerrain &&
          nextTerrain.tags.includes(diffTag) &&
          diffMult > 1 + 1e-6 &&
          intervalEntersAreaTerrain(iv.sStart, iv.sEnd, nextTerrain, false)
      );
      const baseMult = isDifficultInterval && ds > 1e-6 ? diffMult : 1.0;

      // Ascending `open_slope`: true 3D Euclidean slope length sqrt(Δxy^2 + Δz^2) (never Δxy + Δz)
      let slopeFactor = 1.0;
      let segCost = ds * baseMult;
      if (activeSlopeAscent && activeSlopeAscent.riseZ > 1e-5) {
        if (ds > 1e-5) {
          const slope3D = Math.hypot(ds, activeSlopeAscent.riseZ);
          slopeFactor = slope3D / ds;
          segCost = ds * slopeFactor * baseMult;
        } else {
          // Zero horizontal travel on ramp edge: degenerates cleanly to vertical riseZ
          segCost = activeSlopeAscent.riseZ * baseMult;
        }
      }
      const segMult = slopeFactor * baseMult;

      if (clampToMove && !hasClamped && cumEffective + segCost > cap + 1e-6) {
        const remainAllowance = Math.max(0, cap - cumEffective);
        const remainHoriz = segMult > 1e-6 ? remainAllowance / segMult : 0;
        clampArcS = paidStartS + remainHoriz;
        rawClampPoint = pointAtDistanceAlongPolyline(
          routedPoints,
          clampArcS
        ).point;
        rawClampZ = iv.floorZ;
        clampedEffectiveDist = cap;
        hasClamped = true;
      }

      if (activeSlopeAscent && activeSlopeAscent.riseZ > 1e-5) {
        const fullSlopeExtra =
          ds > 1e-5
            ? Math.hypot(ds, activeSlopeAscent.riseZ) - ds
            : activeSlopeAscent.riseZ;
        if (fullSlopeExtra > 1e-5) {
          totalClimbCost += fullSlopeExtra;
          const rampEv: ClimbEvent = {
            climbHeight: roundCoord(activeSlopeAscent.riseZ),
            verticalCost: roundCoord(fullSlopeExtra),
            wallBasePoint: {
              x: roundCoord(iv.pStart.x),
              y: roundCoord(iv.pStart.y),
            },
            fullLedgePoint: {
              x: roundCoord(iv.pEnd.x),
              y: roundCoord(iv.pEnd.y),
            },
            lowerZ: activeSlopeAscent.lowerZ,
            upperZ: activeSlopeAscent.upperZ,
            terrainId: activeSlopeAscent.terrain?.id ?? null,
            terrainLabel: activeSlopeAscent.terrain?.label ?? "Sloped Ramp",
            direction: "up",
            startZ: activeSlopeAscent.lowerZ,
            endZ: activeSlopeAscent.upperZ,
            startSidePoint: {
              x: roundCoord(iv.pStart.x),
              y: roundCoord(iv.pStart.y),
            },
            endSidePoint: {
              x: roundCoord(iv.pEnd.x),
              y: roundCoord(iv.pEnd.y),
            },
            spentInchesBeforeClimb: roundCoord(cumEffective),
            edgeKind: "open_slope",
            requiresRiskyRoll: false,
          };
          previewOpenClimbEvents.push(rampEv);
          if (!wasClampedBeforeInterval) {
            openClimbEvents.push(rampEv);
          }
        }
      }

      if (!wasClampedBeforeInterval && nextTerrain) {
        const traversedEndS = hasClamped
          ? Math.min(iv.sEnd, clampArcS)
          : iv.sEnd;
        if (traversedEndS >= iv.sStart - 1e-6) {
          const traversedPaidLen =
            Math.min(paidEndS, traversedEndS) - paidStartS;
          if (
            isDifficultInterval &&
            traversedPaidLen > 1e-6 &&
            intervalEntersAreaTerrain(
              iv.sStart,
              traversedEndS,
              nextTerrain,
              false
            )
          ) {
            traversedDifficultPenalty = true;
            hazardSet.add(diffTag);
          }
          if (
            nextTerrain.tags.includes(dangerousTag) &&
            intervalEntersAreaTerrain(
              iv.sStart,
              traversedEndS,
              nextTerrain,
              false
            )
          ) {
            hazardSet.add("dangerous");
          }
          if (
            nextTerrain.tags.includes("mined") &&
            intervalEntersAreaTerrain(
              iv.sStart,
              traversedEndS,
              nextTerrain,
              true
            )
          ) {
            hazardSet.add("mined");
          }
        }
      }

      cumEffective += segCost;
      if (iv.sEnd >= pendingFreeRoofEndS - 1e-6) {
        pendingFreeRoofEndS = 0;
      }

      // Execute Gap Crossing (if detected from end of `iv` to start of `intervals[gapCrossing.landingIdx]`)
      if (gapCrossing) {
        const ivLand = intervals[gapCrossing.landingIdx];
        const zTakeoff = prevZ;
        const zLanding = ivLand.floorZ;
        const upwardDeltaZ = Math.max(0, zLanding - zTakeoff);
        const dropOnLanding = Math.max(0, zTakeoff - zLanding);

        if (gapCrossing.isTinyFreeCrack) {
          // Gaps narrower than the model's base are crossed freely as Open terrain
          const crackCost = gapCrossing.gapWidth + upwardDeltaZ;
          if (
            clampToMove &&
            !hasClamped &&
            cumEffective + crackCost > cap + 1e-6
          ) {
            const takeoffDirRad = baseSupportRadiusInWorldDir(
              rot,
              base,
              gapCrossing.jumpDir
            );
            const backoffS = Math.max(iv.sStart, iv.sEnd - takeoffDirRad);
            hasClamped = true;
            clampedAtWallBase = true;
            clampArcS = backoffS;
            rawClampPoint = pointAtDistanceAlongPolyline(
              routedPoints,
              backoffS
            ).point;
            rawClampZ = zTakeoff;
            clampedEffectiveDist = cumEffective;
          } else if (!hasClamped) {
            airborneArcSpans.push({ s0: iv.sEnd, s1: ivLand.sStart });
          }
          cumEffective += crackCost;
          prevZ = zLanding;
          prevTerrain = ivLand.terrainPiece;
          i = gapCrossing.landingIdx - 1;
          continue;
        }

        const takeoffDirRad = baseSupportRadiusInWorldDir(
          rot,
          base,
          gapCrossing.jumpDir
        );
        const rawTakeoffS = iv.sEnd - takeoffDirRad;
        const takeoffArcS =
          rawTakeoffS <= 2.5e-3 ? 0 : Math.max(iv.sStart, rawTakeoffS);
        const rawTakeoffPt = pointAtDistanceAlongPolyline(
          routedPoints,
          takeoffArcS
        ).point;
        const takeoffStandPos = {
          x: roundCoord(rawTakeoffPt.x),
          y: roundCoord(rawTakeoffPt.y),
        };

        const landingDirRad = baseSupportRadiusInWorldDir(
          rot,
          base,
          gapCrossing.jumpDir
        );
        const landingStableS = Math.min(
          horizLength,
          ivLand.sStart + (freeClimbBaseWidth ? landingDirRad : 0)
        );
        const rawLandingPt = pointAtDistanceAlongPolyline(
          routedPoints,
          landingStableS
        ).point;
        const landingPosOnFarLedge = {
          x: roundCoord(rawLandingPt.x),
          y: roundCoord(rawLandingPt.y),
        };

        const takeoffFallLanding = solveFlatSurfaceBelowLedgeEdge({
          edgePoint: iv.pEnd,
          outwardDir: gapCrossing.jumpDir,
          upperZ: zTakeoff,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
        });
        const landingFallLanding = solveFlatSurfaceBelowLedgeEdge({
          edgePoint: ivLand.pStart,
          outwardDir: { x: -gapCrossing.jumpDir.x, y: -gapCrossing.jumpDir.y },
          upperZ: zLanding,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
        });

        const totalJumpCost = gapCrossing.gapWidth + upwardDeltaZ;
        if (upwardDeltaZ > 1e-6) {
          totalClimbCost += upwardDeltaZ;
        }

        const gapEv: GapJumpEvent = {
          gapWidthInches: roundCoord(gapCrossing.gapWidth),
          depthInches: roundCoord(gapCrossing.depthInches),
          upwardDeltaZ: roundCoord(upwardDeltaZ),
          dropOnLandingInches: roundCoord(dropOnLanding),
          totalJumpCostInches: roundCoord(totalJumpCost),
          spentInchesAtTakeoff: roundCoord(cumEffective),
          takeoffEdgePoint: {
            x: roundCoord(iv.pEnd.x),
            y: roundCoord(iv.pEnd.y),
          },
          landingEdgePoint: {
            x: roundCoord(ivLand.pStart.x),
            y: roundCoord(ivLand.pStart.y),
          },
          takeoffStandPos,
          landingPos: landingPosOnFarLedge,
          zTakeoff,
          zLanding,
          ...(prevTerrain ? { fromTerrainLabel: prevTerrain.label } : {}),
          ...(ivLand.terrainPiece
            ? { toTerrainLabel: ivLand.terrainPiece.label }
            : {}),
          takeoffFallLanding,
          landingFallLanding,
        };
        previewGapJumpEvents.push(gapEv);

        if (dropOnLanding >= movementRules.fallMinDropInches - 1e-6) {
          const bonusDiv = Math.max(0.1, movementRules.fallBonusDicePerInches);
          const jumpFallEv: FallEvent = {
            dropInches: roundCoord(dropOnLanding),
            bonusInjuryDice: Math.floor((dropOnLanding + 1e-6) / bonusDiv),
            fromZ: zTakeoff,
            toZ: zLanding,
            ...(prevTerrain ? { fromTerrainLabel: prevTerrain.label } : {}),
            topLedgePos: takeoffStandPos,
            fallLandingPos: landingPosOnFarLedge,
            fallLandingZ: zLanding,
            spentInchesAtDrop: roundCoord(cumEffective + totalJumpCost),
            canClimbDown: false,
          };
          previewFallEvents.push(jumpFallEv);
          if (
            !(
              clampToMove &&
              !hasClamped &&
              cumEffective + totalJumpCost > cap + 1e-6
            ) &&
            !hasClamped
          ) {
            fallEvents.push(jumpFallEv);
          }
        }

        if (
          clampToMove &&
          !hasClamped &&
          cumEffective + totalJumpCost > cap + 1e-6
        ) {
          hasClamped = true;
          clampedAtWallBase = true;
          shortClimbHeight =
            upwardDeltaZ > 1e-6 ? roundCoord(upwardDeltaZ) : null;
          clampArcS = takeoffArcS;
          rawClampPoint = takeoffStandPos;
          rawClampZ = zTakeoff;
          clampedEffectiveDist = cumEffective;
        }

        cumEffective += totalJumpCost;
        if (!hasClamped) {
          gapJumpEvents.push(gapEv);
          airborneArcSpans.push({ s0: iv.sEnd, s1: ivLand.sStart });
        }
        if (freeClimbBaseWidth) {
          pendingFreeRoofEndS = Math.max(
            pendingFreeRoofEndS,
            ivLand.sStart + landingDirRad
          );
        }
        prevZ = zLanding;
        prevTerrain = ivLand.terrainPiece;
        i = gapCrossing.landingIdx - 1;
      }
    }

    return {
      effectiveMoveDist: cumEffective,
      totalClimbCost,
      traversedDifficultPenalty,
      climbEvents,
      fallEvents,
      previewClimbEvents,
      previewFallEvents,
      openClimbEvents,
      previewOpenClimbEvents,
      gapJumpEvents,
      previewGapJumpEvents,
      airborneArcSpans,
      hazardSet,
      hasClamped,
      clampedAtWallBase,
      shortClimbHeight,
      clampArcS,
      rawClampPoint,
      rawClampZ,
      clampedEffectiveDist,
      sawSkippedSafeWalkableGap,
    };
  };

  // Pass 1: Default to roll-free Safe Walk-Through across open walkable trenches/gaps.
  // Pass 2: Automatically switch to Risky Gap Jump when safe walk-through exceeds budget and a legal jump extends reach!
  const safeSim = simulateGroundIntervals(true);
  let chosenSim = safeSim;
  if (
    !input.disallowRiskyStunts &&
    safeSim.sawSkippedSafeWalkableGap &&
    (safeSim.hasClamped || safeSim.effectiveMoveDist > cap + 1e-6)
  ) {
    const jumpSim = simulateGroundIntervals(false);
    const jumpReachesGoal =
      !jumpSim.hasClamped && jumpSim.effectiveMoveDist <= cap + 1e-6;
    const jumpExtendsClampedReach =
      clampToMove &&
      jumpSim.gapJumpEvents.length > 0 &&
      (safeSim.clampedAtWallBase ||
        jumpSim.clampArcS > safeSim.clampArcS + 0.05);
    if (
      jumpSim.gapJumpEvents.length > 0 &&
      (jumpReachesGoal || jumpExtendsClampedReach)
    ) {
      chosenSim = jumpSim;
    }
  }

  const {
    effectiveMoveDist,
    totalClimbCost,
    traversedDifficultPenalty,
    climbEvents,
    fallEvents,
    previewClimbEvents,
    previewFallEvents,
    openClimbEvents,
    previewOpenClimbEvents,
    gapJumpEvents,
    previewGapJumpEvents,
    airborneArcSpans,
    hazardSet,
    hasClamped,
    clampedAtWallBase,
    shortClimbHeight,
  } = chosenSim;
  let { clampArcS, rawClampPoint, rawClampZ, clampedEffectiveDist } = chosenSim;

  // Detect strict `<= 50% -> > 50%` Dangerous Terrain ground entry along actual traversed path (max 1 per move; never triggered merely by walking OUT of a Dangerous piece started in, nor while airborne over a gap)
  const detectFirstGroundDangerousEntry = (
    actualPath: Point2D[],
    finalZ: number,
    totalSpent: number
  ): DangerousTerrainEvent[] => {
    const dangerousPieces = terrain.filter(
      (p) =>
        p.points.length >= 3 &&
        !p.tags.includes(impassableTag) &&
        p.tags.includes(dangerousTag)
    );
    if (dangerousPieces.length === 0 || actualPath.length < 2) return [];
    const pathLen = totalPolylineLength(actualPath);
    if (pathLen <= 1e-5) return [];

    const isAirborneAtArc = (s: number): boolean =>
      airborneArcSpans.some((sp) => s > sp.s0 + 1e-5 && s < sp.s1 - 1e-5);

    const isInsidePieceAt = (pt: Point2D, zVal: number, piece: TerrainPiece): boolean =>
      Math.abs(piece.floorZ - zVal) <= movementRules.freeStepUpMaxInches + 1e-4 &&
      isFootprintInTerrain(pt, piece, false);

    const prevInside = new Map<string, boolean>();
    for (const piece of dangerousPieces) {
      prevInside.set(piece.id, isInsidePieceAt(startPos, startZ, piece));
    }

    const step = 0.1;
    const samples = Math.max(2, Math.ceil(pathLen / step));
    let prevS = 0;

    for (let k = 1; k <= samples; k++) {
      const s = (pathLen * k) / samples;
      if (isAirborneAtArc(s)) {
        prevS = s;
        continue;
      }
      const pt = pointAtDistanceAlongPolyline(actualPath, s).point;
      const zAtS =
        k === samples
          ? finalZ
          : getTerrainFloorAtPoint(pt, terrain, impassableTag);

      for (const piece of dangerousPieces) {
        const wasIn = prevInside.get(piece.id) ?? false;
        const nowIn = isInsidePieceAt(pt, zAtS, piece);
        if (!wasIn && nowIn) {
          let lo = isAirborneAtArc(prevS) ? s : prevS;
          let hi = s;
          for (let iter = 0; iter < 8; iter++) {
            const mid = (lo + hi) * 0.5;
            const midPt = pointAtDistanceAlongPolyline(actualPath, mid).point;
            const midZ = getTerrainFloorAtPoint(midPt, terrain, impassableTag);
            if (isInsidePieceAt(midPt, midZ, piece)) {
              hi = mid;
            } else {
              lo = mid;
            }
          }
          const entryPt = pointAtDistanceAlongPolyline(actualPath, hi).point;
          const entryZ =
            k === samples && hi >= pathLen - 1e-4
              ? finalZ
              : getTerrainFloorAtPoint(entryPt, terrain, impassableTag);
          const riders = extractDangerousTerrainRiders(piece);
          const approxSpent =
            pathLen > 1e-6 ? totalSpent * Math.min(1, hi / pathLen) : totalSpent;
          return [
            {
              terrainId: piece.id,
              terrainLabel: piece.compoundLabel
                ? `${piece.compoundLabel} (${piece.label})`
                : piece.label,
              entryPos: { x: roundCoord(entryPt.x), y: roundCoord(entryPt.y) },
              entryZ: roundCoord(entryZ),
              spentInchesAtEntry: roundCoord(approxSpent),
              ...riders,
            },
          ];
        }
        prevInside.set(piece.id, nowIn);
      }
      prevS = s;
    }

    return [];
  };

  if (!hasClamped) {
    let resolvedUnclamped = desired3D;
    let reachWasClamped = false;
    let reachOvershoot = 0;
    if (clampToMove && effectiveReachCap) {
      const rawReach = measureMaxBaseFootprintReach2D(
        {
          center: effectiveReachCap.startCenter,
          rot: effectiveReachCap.startRot,
          base,
        },
        { center: desired3D.pos, rot, base }
      );
      const reachRes = clampCenterToBaseFootprintReach2D({
        startCenter: effectiveReachCap.startCenter,
        startRot: effectiveReachCap.startRot,
        endCenter: desired3D.pos,
        endRot: rot,
        base,
        maxReachInches: effectiveReachCap.maxReachInches,
      });
      if (reachRes.clamped) {
        reachWasClamped = true;
        reachOvershoot = Math.max(0, rawReach - effectiveReachCap.maxReachInches);
        resolvedUnclamped = resolveLandingPosition3D({
          candidate: reachRes.center,
          rot,
          base,
          effHeight,
          terrain,
          movementRules,
          blockers,
          board,
          approachFrom: startPos,
          enemyEngagementBuffer,
          bypassLedgeBalance,
          preferredTargetZ: chosenGroundTargetLayerZ,
        });
      }
    }

    const finalLanding: Point2D = {
      x: roundCoord(resolvedUnclamped.pos.x),
      y: roundCoord(resolvedUnclamped.pos.y),
    };
    for (const tag of collectLandingHazardsAt(
      finalLanding,
      resolvedUnclamped.z,
      !ignoreDifficultTerrain
    )) {
      hazardSet.add(tag);
    }
    const finalClampedPath = [
      ...routedPoints.slice(0, -1).map((p) => ({ x: p.x, y: p.y })),
      finalLanding,
    ];
    const clampedEff = reachWasClamped
      ? Math.min(cap, effectiveMoveDist, totalPolylineLength(finalClampedPath))
      : effectiveMoveDist;
    const dangerousTerrainEvents = detectFirstGroundDangerousEntry(
      finalClampedPath,
      resolvedUnclamped.z,
      clampedEff
    );
    return {
      landingPos: finalLanding,
      landingZ: resolvedUnclamped.z,
      desiredEndZ,
      horizLength,
      effectiveMoveDist,
      clampedEffectiveDist: clampedEff,
      totalClimbCost,
      isClamped: reachWasClamped,
      clampedAtWallBase: false,
      shortClimbHeight: null,
      overshoot: reachWasClamped
        ? Math.max(0, effectiveMoveDist - clampedEff, reachOvershoot)
        : 0,
      clampedPath: finalClampedPath,
      overshootPath: reachWasClamped ? [finalLanding, desired3D.pos] : [],
      routedPath: routedPoints,
      routedAroundObstacle: initialRoute.routedAroundObstacle,
      gapTooNarrow: initialRoute.gapTooNarrow,
      clampedToLedge: resolvedUnclamped.clampedToLedge,
      droppedFromThinLedge: resolvedUnclamped.droppedFromThinLedge,
      climbEvents,
      fallEvents,
      previewClimbEvents,
      previewFallEvents,
      openClimbEvents,
      previewOpenClimbEvents,
      gapJumpEvents,
      previewGapJumpEvents,
      dangerousTerrainEvents,
      traversedHazardTags: [...hazardSet],
      traversedDifficultPenalty,
      clampedByEngagementBuffer: resolvedUnclamped.pushedByBuffer,
      availableTargetFloors,
    };
  }

  let resolvedClamp = clampedAtWallBase
    ? {
        pos: rawClampPoint,
        z: rawClampZ,
        pushedByBuffer: false,
        clampedToLedge: false,
        droppedFromThinLedge: false,
      }
    : resolveLandingPosition3D({
        candidate: rawClampPoint,
        rot,
        base,
        effHeight,
        terrain,
        movementRules,
        blockers,
        board,
        approachFrom: startPos,
        enemyEngagementBuffer,
        bypassLedgeBalance,
        preferredTargetZ: rawClampZ,
      });

  // Mid-squeeze / mid-vault destination check: if clamping stopped inside a 50% narrow doorway gap
  // or overlapping a non-standable barrier (parapet, window sill, sandbag, linear wall), back off along
  // routedPoints to flush near-face contact.
  const rawClampOverlapsNonStandable = terrain.some(
    (p) =>
      p.points.length >= 3 &&
      !p.tags.includes(impassableTag) &&
      isNonStandableBarrierPiece(p) &&
      doesPieceSolidMassOverlapUnitZ(p, rawClampZ, effHeight) &&
      areBaseAndPolygonOverlapping2D(
        { center: rawClampPoint, rot, base },
        p.points,
        1e-4
      )
  );
  if (
    !clampedAtWallBase &&
    (overlapsAnyImpassable(resolvedClamp.pos, resolvedClamp.z) ||
      rawClampOverlapsNonStandable)
  ) {
    const step = 0.1;
    let sPrev = clampArcS;
    let sFound: number | null = null;
    for (let s = clampArcS - step; s >= -step + 1e-6; s -= step) {
      const sClamped = Math.max(0, s);
      const pt = pointAtDistanceAlongPolyline(routedPoints, sClamped).point;
      if (!overlapsAnyImpassable(pt, rawClampZ)) {
        let lo = sClamped;
        let hi = sPrev;
        for (let iter = 0; iter < 12; iter++) {
          const mid = (lo + hi) * 0.5;
          const midPt = pointAtDistanceAlongPolyline(routedPoints, mid).point;
          if (!overlapsAnyImpassable(midPt, rawClampZ)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        sFound = lo;
        break;
      }
      sPrev = sClamped;
      if (sClamped <= 0) break;
    }
    if (sFound !== null) {
      const arcDelta = Math.max(0, clampArcS - sFound);
      clampArcS = sFound;
      rawClampPoint = pointAtDistanceAlongPolyline(routedPoints, clampArcS).point;
      clampedEffectiveDist = Math.max(0, clampedEffectiveDist - arcDelta);
      resolvedClamp = resolveLandingPosition3D({
        candidate: rawClampPoint,
        rot,
        base,
        effHeight,
        terrain,
        movementRules,
        blockers,
        board,
        approachFrom: startPos,
        enemyEngagementBuffer,
        bypassLedgeBalance,
        preferredTargetZ: rawClampZ,
      });
    }
  }

  if (clampToMove && effectiveReachCap) {
    const reachRes = clampCenterToBaseFootprintReach2D({
      startCenter: effectiveReachCap.startCenter,
      startRot: effectiveReachCap.startRot,
      endCenter: resolvedClamp.pos,
      endRot: rot,
      base,
      maxReachInches: effectiveReachCap.maxReachInches,
    });
    if (reachRes.clamped) {
      resolvedClamp = resolveLandingPosition3D({
        candidate: reachRes.center,
        rot,
        base,
        effHeight,
        terrain,
        movementRules,
        blockers,
        board,
        approachFrom: startPos,
        enemyEngagementBuffer,
        bypassLedgeBalance,
        preferredTargetZ: rawClampZ,
      });
    }
  }

  const split = pointAtDistanceAlongPolyline(routedPoints, clampArcS);
  const landingPos: Point2D = {
    x: roundCoord(resolvedClamp.pos.x),
    y: roundCoord(resolvedClamp.pos.y),
  };
  const landingZ = resolvedClamp.z;
  for (const tag of collectLandingHazardsAt(
    landingPos,
    landingZ,
    !ignoreDifficultTerrain
  )) {
    hazardSet.add(tag);
  }

  const clampedPath =
    split.clampedPath.length > 0
      ? [
          ...split.clampedPath.slice(0, -1),
          { x: landingPos.x, y: landingPos.y },
        ]
      : [{ x: landingPos.x, y: landingPos.y }];
  const overshootPath =
    split.overshootPath.length > 0
      ? [{ x: landingPos.x, y: landingPos.y }, ...split.overshootPath.slice(1)]
      : split.overshootPath;

  const dangerousTerrainEvents = detectFirstGroundDangerousEntry(
    clampedPath,
    landingZ,
    clampedEffectiveDist
  );

  return {
    landingPos,
    landingZ,
    desiredEndZ,
    horizLength,
    effectiveMoveDist,
    clampedEffectiveDist,
    totalClimbCost,
    isClamped: true,
    clampedAtWallBase,
    shortClimbHeight,
    overshoot: Math.max(0, effectiveMoveDist - clampedEffectiveDist),
    clampedPath,
    overshootPath,
    routedPath: routedPoints,
    routedAroundObstacle: initialRoute.routedAroundObstacle,
    gapTooNarrow: initialRoute.gapTooNarrow,
    clampedToLedge: resolvedClamp.clampedToLedge,
    droppedFromThinLedge: resolvedClamp.droppedFromThinLedge,
    climbEvents,
    fallEvents,
    previewClimbEvents,
    previewFallEvents,
    openClimbEvents,
    previewOpenClimbEvents,
    gapJumpEvents,
    previewGapJumpEvents,
    dangerousTerrainEvents,
    traversedHazardTags: [...hazardSet],
    traversedDifficultPenalty,
    clampedByEngagementBuffer: resolvedClamp.pushedByBuffer,
    availableTargetFloors,
  };
}

/* ============================================================================
 * 2.5D Vertical Line-of-Sight Raycasting
 * ========================================================================== */

/* ============================================================================
 * Rules-Agnostic 2.5D Sloped Ramp (`open_slope`) Gradient & Elevation Helpers
 * ========================================================================== */

export interface SlopedRampGradient {
  lowZ: number;
  highZ: number;
  upslope: Point2D;
  centroid: Point2D;
  minProj: number;
  maxProj: number;
  span: number;
  crestPieceId: string | null;
  crestEdgeIndex: number;
}

/**
 * Rules-agnostic detector for gradual walkable `open_slope` / ramp pieces.
 * Strictly excludes ladders, stairs, non-standable barriers, impassable blocks, and smoke.
 */
export function isSlopedRampPiece(
  piece: TerrainPiece | null | undefined,
  slopeTags: readonly string[] = ["slope", "ramp"]
): boolean {
  if (!piece || piece.points.length < 3) return false;
  if (
    piece.partRole === "ladder" ||
    piece.tags.includes("ladder") ||
    piece.tags.includes("stairs") ||
    piece.tags.includes("smoke") ||
    piece.tags.includes("impassable") ||
    piece.tags.includes("non_standable") ||
    isNonStandableBarrierPiece(piece)
  ) {
    return false;
  }
  return (
    piece.tags.includes("rear_approach") ||
    piece.presetId === "ramp" ||
    piece.tags.some((t) => slopeTags.includes(t))
  );
}

function areRampPolygonsAdjacent(
  ptsA: Point2D[],
  ptsB: Point2D[],
  tol = 0.35
): boolean {
  if (ptsA.length < 3 || ptsB.length < 3) return false;
  for (const pt of ptsA) {
    if (pointInPolygon(pt, ptsB) || distanceToPolygonEdges(pt, ptsB) <= tol) {
      return true;
    }
  }
  for (const pt of ptsB) {
    if (pointInPolygon(pt, ptsA) || distanceToPolygonEdges(pt, ptsA) <= tol) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the exact 2.5D linear elevation gradient (`lowZ -> highZ` along unit `upslope`)
 * for a walkable sloped ramp piece docked to an elevated deck or spanning two elevations.
 * Shared by straight-line displacement sweeps (`matchLoop.ts`) and 3D wedge extrusion (`pieceInspector3d.ts`).
 */
export function resolveSlopedRampGradient(
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[],
  impassableTag = "impassable"
): SlopedRampGradient | null {
  const pts = piece.points;
  const n = pts.length;
  if (n < 3) return null;

  const rampCentroid = polygonCentroid(pts);
  const polyArea = (p: readonly Point2D[]): number =>
    Math.abs(signedPolygonArea2(p)) * 0.5;

  const findBestCrest = (sameCompoundOnly: boolean): TerrainPiece | null => {
    let best: TerrainPiece | null = null;
    let bestArea = -1;
    for (const other of allTerrain) {
      if (other.id === piece.id || other.points.length < 3) continue;
      if (
        other.tags.includes("smoke") ||
        other.tags.includes(impassableTag) ||
        isNonStandableBarrierPiece(other)
      ) {
        continue;
      }
      if (other.partRole === "ladder" || other.tags.includes("ladder")) continue;
      if (sameCompoundOnly) {
        if (!piece.compoundId || other.compoundId !== piece.compoundId) continue;
      } else if (isSlopedRampPiece(other)) {
        continue;
      }
      if (other.floorZ < Math.max(0.25, piece.floorZ - 0.15)) continue;
      if (!areRampPolygonsAdjacent(pts, other.points, 0.35)) continue;

      const area = polyArea(other.points);
      if (!best) {
        best = other;
        bestArea = area;
        continue;
      }
      const dz = other.floorZ - best.floorZ;
      if (dz > 1e-4 || (Math.abs(dz) <= 1e-4 && area > bestArea + 1e-4)) {
        best = other;
        bestArea = area;
      }
    }
    return best;
  };

  const crestPiece = findBestCrest(true) ?? findBestCrest(false);

  let upslope: Point2D = { x: 0, y: 1 };
  let crestEdgeIndex = -1;

  if (crestPiece) {
    const crestCentroid = polygonCentroid(crestPiece.points);
    const toCrestX = crestCentroid.x - rampCentroid.x;
    const toCrestY = crestCentroid.y - rampCentroid.y;
    const toCrestLen = Math.hypot(toCrestX, toCrestY);

    let bestDist = Number.POSITIVE_INFINITY;
    let bestScore = -1;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const eLen = Math.hypot(ex, ey);
      if (eLen <= 1e-5) continue;

      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      const dist = pointInPolygon(mid, crestPiece.points)
        ? 0
        : distanceToPolygonEdges(mid, crestPiece.points);

      let nx = -ey / eLen;
      let ny = ex / eLen;
      let dotCrest = nx * toCrestX + ny * toCrestY;
      if (dotCrest < 0) {
        nx = -nx;
        ny = -ny;
        dotCrest = -dotCrest;
      } else if (Math.abs(dotCrest) <= 1e-9) {
        const toMidX = mid.x - rampCentroid.x;
        const toMidY = mid.y - rampCentroid.y;
        if (nx * toMidX + ny * toMidY < 0) {
          nx = -nx;
          ny = -ny;
        }
      }
      const align = toCrestLen > 1e-5 ? Math.max(0.05, dotCrest / toCrestLen) : 1;
      const score = eLen * align;
      if (
        dist < bestDist - 1e-3 ||
        (Math.abs(dist - bestDist) <= 1e-3 && score > bestScore)
      ) {
        bestDist = dist;
        bestScore = score;
        upslope = { x: nx, y: ny };
        crestEdgeIndex = i;
      }
    }
  } else {
    let longestLen = 0;
    let bestA = pts[0];
    let bestB = pts[1 % n];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const eLen = distance2D(a, b);
      if (eLen > longestLen) {
        longestLen = eLen;
        bestA = a;
        bestB = b;
      }
    }
    if (longestLen > 1e-5) {
      let nx = -(bestB.y - bestA.y) / longestLen;
      let ny = (bestB.x - bestA.x) / longestLen;
      if (ny < -1e-4 || (Math.abs(ny) <= 1e-4 && nx < 0)) {
        nx = -nx;
        ny = -ny;
      }
      upslope = { x: nx, y: ny };
    }
  }

  let minProj = Number.POSITIVE_INFINITY;
  let maxProj = Number.NEGATIVE_INFINITY;
  for (const pt of pts) {
    const p = (pt.x - rampCentroid.x) * upslope.x + (pt.y - rampCentroid.y) * upslope.y;
    if (p < minProj) minProj = p;
    if (p > maxProj) maxProj = p;
  }
  const span = Math.max(1e-4, maxProj - minProj);

  const highZ = crestPiece
    ? roundCoord(Math.max(crestPiece.floorZ, piece.floorZ))
    : roundCoord(Math.max(piece.floorZ, piece.blockingZ));

  let toeSumX = 0;
  let toeSumY = 0;
  let toeCount = 0;
  for (const pt of pts) {
    const p = (pt.x - rampCentroid.x) * upslope.x + (pt.y - rampCentroid.y) * upslope.y;
    if (p <= minProj + span * 0.2) {
      toeSumX += pt.x;
      toeSumY += pt.y;
      toeCount += 1;
    }
  }
  const toeAnchor: Point2D =
    toeCount > 0
      ? { x: toeSumX / toeCount, y: toeSumY / toeCount }
      : {
          x: rampCentroid.x + upslope.x * minProj,
          y: rampCentroid.y + upslope.y * minProj,
        };
  const toeProbe: Point2D = {
    x: toeAnchor.x - upslope.x * 0.18,
    y: toeAnchor.y - upslope.y * 0.18,
  };
  const terrainWithoutSelf = allTerrain.filter((p) => p.id !== piece.id);
  const toeGroundZ = roundCoord(
    getTerrainFloorAtPoint(toeProbe, terrainWithoutSelf, impassableTag)
  );

  let lowZ: number;
  if (toeGroundZ < highZ - 0.15) {
    lowZ = toeGroundZ;
  } else if (piece.floorZ < highZ - 0.15) {
    lowZ = roundCoord(piece.floorZ);
  } else {
    lowZ = Math.min(0, highZ);
  }

  return {
    lowZ: roundCoord(lowZ),
    highZ: roundCoord(highZ),
    upslope,
    centroid: rampCentroid,
    minProj,
    maxProj,
    span,
    crestPieceId: crestPiece?.id ?? null,
    crestEdgeIndex,
  };
}

/**
 * Evaluates exact linear surface elevation `Z(pt)` on a sloped ramp piece using `resolveSlopedRampGradient`.
 */
export function sampleSlopedRampElevationAtPoint(
  pt: Point2D,
  piece: TerrainPiece,
  allTerrain: readonly TerrainPiece[],
  gradOverride?: SlopedRampGradient | null,
  impassableTag = "impassable"
): number {
  const grad =
    gradOverride !== undefined
      ? gradOverride
      : resolveSlopedRampGradient(piece, allTerrain, impassableTag);
  if (!grad || grad.highZ <= grad.lowZ + 1e-4) {
    return roundCoord(piece.floorZ);
  }
  const proj =
    (pt.x - grad.centroid.x) * grad.upslope.x +
    (pt.y - grad.centroid.y) * grad.upslope.y;
  const t = Math.max(0, Math.min(1, (proj - grad.minProj) / grad.span));
  return roundCoord(grad.lowZ + (grad.highZ - grad.lowZ) * t);
}
