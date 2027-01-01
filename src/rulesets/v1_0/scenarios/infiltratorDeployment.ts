import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  distance2D,
  distanceToPolygonEdges,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  getBaseRadiiInches,
  getTerrainFloorAtPoint,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
  normalizeDegrees,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
  sampleBasePerimeter,
} from "../../../engine/geometry";
import {
  clampPointToDeploymentBounds,
  doesFootprintTouchDangerousTerrain,
  isBaseWhollyWithinExpandedZoneBand,
  isBaseWhollyWithinZone,
  isFootprintCleanAgainstSunkenTrenches,
  oppositeSide,
  type ScenarioDescriptor,
  type SpecialInfiltratorConstraints,
} from "../../../engine/matchLoop";
import type {
  InfiltratorDeploymentMode,
  MatchState,
  Point2D,
  RulesetConstants,
  ScenarioCanvasExclusionDisc,
  UnitProfile,
} from "../../../engine/types";
import { collectUnitTraitTokens } from "../activationRules";
import {
  unitHasHallucinogenDisguise,
  unitHasSapperForwardPositions,
} from "../factions/ironSultanatePassives";
import { findBlockingEnemyGuardianForInfiltrator, unitHasGuardianTraining } from "../factions/mercenariesPassives";
import { unitHasRedBrigadeGuardDog } from "../factions/newAntiochPassives";
import {
  findBlockingEnemyInfiltratorExclusion16,
  unitHasBinoculars,
} from "../passiveModifiers";
import {
  classifyUnitForDeployment,
  collectObjectiveGroups,
  measureBaseRimDistanceToObjective2D,
} from "./deeds";
import type { InfiltratorDeploymentEvaluation } from "./types";

/* ============================================================================
 * Shared Anti-Infiltrator Repel Constraints (Binoculars 16", Guard Dog 16", Guardian 12")
 * ========================================================================== */

export function buildSpecialInfiltratorConstraints(
  state: MatchState,
  ruleset: RulesetConstants,
  deployerProfile: UnitProfile
): SpecialInfiltratorConstraints {
  const hasHallucinogenDisguise = unitHasHallucinogenDisguise(
    deployerProfile,
    ruleset.catalog
  );

  const oppSide = oppositeSide(deployerProfile.side);
  const enemyRepelZones: SpecialInfiltratorConstraints["enemyRepelZones"] = [];

  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;

    let minGap = 8.0;
    if (!hasHallucinogenDisguise) {
      const hasBinoculars = unitHasBinoculars(ep, ruleset.catalog);
      if (hasBinoculars) minGap = Math.max(minGap, 16.0);
      const isGuardianCompanion = unitHasGuardianTraining(ep, ruleset.catalog);
      if (isGuardianCompanion) minGap = Math.max(minGap, 12.0);
      const isRedBrigadeGuardDog = unitHasRedBrigadeGuardDog(ep, ruleset.catalog);
      if (isRedBrigadeGuardDog) minGap = Math.max(minGap, 16.0);
    }

    const isAntiInfil = !hasHallucinogenDisguise && minGap > 8.0;
    enemyRepelZones.push({
      unitId: ep.id,
      minGapInches: minGap,
      checkLoS: isAntiInfil ? false : !hasHallucinogenDisguise,
    });
  }

  return {
    ignoreEnemyLoS: hasHallucinogenDisguise,
    enemyRepelZones,
  };
}

/**
 * Sultanate Sapper `Forward Positions` (Sultanate p. 14):
 * Returns `true` when `footprint` touches a terrain piece with physical height >= 0.5"
 * above ground (explicitly excluding sunken `-2.0"` trenches and infinite-height smoke).
 */
export function isFootprintTouchingForwardPositionsTerrain(
  state: MatchState,
  ruleset: RulesetConstants,
  footprint: { center: Point2D; rot: number; base: UnitProfile["base"] }
): boolean {
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    // Exclude sunken trench floors (floorZ < -0.05 or trenchTag with no above-ground >= 0.5" structure)
    if (piece.floorZ < -0.05 || (piece.tags.includes(trenchTag) && piece.blockingZ < 0.5 - 1e-4)) {
      continue;
    }
    const physicalHeightAboveGround = Math.max(piece.floorZ, piece.blockingZ);
    if (physicalHeightAboveGround < 0.5 - 1e-4) continue;
    const dist = measureBaseRimDistanceToPolygon2D(footprint, piece.points);
    if (dist <= 0.06) {
      return true;
    }
  }
  return false;
}

/* ============================================================================
 * Shared Read-Only Three-Tier Stage-2 INFILTRATOR Deployment Evaluator
 * (`own_dz` -> `normal_dz_plus_6` -> `special_board_wide`)
 * ========================================================================== */

export function measureBaseRimDistanceToPolygon2D(
  footprint: { center: Point2D; rot: number; base: UnitProfile["base"] },
  poly: Point2D[]
): number {
  if (poly.length < 3) return 999;
  if (
    pointInPolygon(footprint.center, poly) ||
    areBaseAndPolygonOverlapping2D(footprint, poly, 0)
  ) {
    return 0;
  }
  const perim = sampleBasePerimeter(
    footprint.center,
    footprint.rot,
    footprint.base,
    32
  );
  let best = Number.POSITIVE_INFINITY;
  for (const pt of perim) {
    const d = distanceToPolygonEdges(pt, poly);
    if (d < best) best = d;
  }
  for (const v of poly) {
    for (const pt of perim) {
      const d = distance2D(v, pt);
      if (d < best) best = d;
    }
  }
  return Number.isFinite(best) ? best : 999;
}

export interface EvaluateInfiltratorDeploymentInput {
  state: MatchState;
  ruleset: RulesetConstants;
  profile: UnitProfile;
  x: number;
  y: number;
  z?: number;
  rot?: number;
  infiltratorMode: InfiltratorDeploymentMode;
  infiltratorBandInches?: number;
  specialObjectiveBufferInches?: number;
  specialExcludedTerrainTag?: string;
  specialExcludedTerrainBufferInches?: number;
  useNormalFallback?: boolean;
}

export function evaluateInfiltratorDeployment(
  input: EvaluateInfiltratorDeploymentInput
): InfiltratorDeploymentEvaluation {
  const { state, ruleset, profile } = input;
  const rot = normalizeDegrees(
    input.rot ?? (profile.side === "south" ? 0 : 180)
  );
  const center: Point2D = { x: roundCoord(input.x), y: roundCoord(input.y) };
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const z =
    typeof input.z === "number" && Number.isFinite(input.z)
      ? roundCoord(input.z)
      : roundCoord(getTerrainFloorAtPoint(center, state.terrain, impassableTag));

  const illegal = (
    reason: string,
    statusPillText: string
  ): InfiltratorDeploymentEvaluation => ({
    ok: false,
    z,
    rot,
    tier: "illegal",
    deployedViaSpecialInfiltrator: false,
    reason,
    statusPillText,
  });

  // 1. Universal Board-Edge Bounds Check
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  if (
    center.x < supX - 1e-3 ||
    center.x > state.board.width - supX + 1e-3 ||
    center.y < supY - 1e-3 ||
    center.y > state.board.height - supY + 1e-3
  ) {
    return illegal(
      "Base extends outside the battlefield edge.",
      "✗ Outside Board"
    );
  }

  const footprint = { center, rot, base: profile.base };
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];

  // 2. Walkable Non-IMPASSABLE Terrain & Non-Standable Barrier Check
  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    if (
      piece.undersideZ !== undefined &&
      z + profile.silhouetteHeight <= piece.undersideZ + 1e-4
    ) {
      continue;
    }

    const isImpassable =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(
        piece,
        z,
        profile.silhouetteHeight,
        impassableTag
      );
    const isBarrier =
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, z, profile.silhouetteHeight);
    const isSheerElevatedWall =
      piece.floorZ > z + freeStep + 1e-4 &&
      !piece.tags.some((t) => slopeTags.includes(t)) &&
      !piece.tags.includes("ladder");

    if (!isImpassable && !isBarrier && !isSheerElevatedWall) continue;

    if (
      pointInPolygon(center, piece.points) ||
      areBaseAndPolygonOverlapping2D(footprint, piece.points, 1e-3)
    ) {
      return illegal(
        `Cannot deploy on/clipping impassable terrain (${piece.label}).`,
        "✗ Impassable Terrain"
      );
    }
  }

  // 3. Clean Against -2" Sunken Trench Walls
  if (!isFootprintCleanAgainstSunkenTrenches(footprint, z, state.terrain, trenchTag)) {
    return illegal(
      "Base straddles a sunken trench wall.",
      "✗ Trench Wall Clip"
    );
  }

  // 4. Non-Overlap With Deployed Non-OoA Units + Paranoid >8" Friendly Check
  const cls = classifyUnitForDeployment(state, ruleset, profile);
  for (const sideKey of ["south", "north"] as const) {
    for (const other of state.rosters[sideKey].profiles) {
      if (other.id === profile.id) continue;
      const ou = state.units[other.id];
      if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
      if (
        Math.abs(z - ou.z) < 2.0 &&
        areBasesOverlapping2D(footprint, {
          center: { x: ou.x, y: ou.y },
          rot: ou.rot,
          base: other.base,
        })
      ) {
        return illegal(
          `Overlaps deployed model [${other.code}].`,
          `✗ Overlaps [${other.code}]`
        );
      }

      if (other.side === profile.side) {
        const otherCls = classifyUnitForDeployment(state, ruleset, other);
        if (cls.isParanoid || otherCls.isParanoid) {
          const gap2D = measureBaseEdgeGap2D(footprint, {
            center: { x: ou.x, y: ou.y },
            rot: ou.rot,
            base: other.base,
          }).gap2D;
          const gap3D = measureBaseEdgeGap3D(gap2D, z, ou.z);
          if (gap3D <= 8.0 + 1e-4) {
            return illegal(
              `Paranoid: Cannot deploy within 8.0" of friendly [${other.code}] (${gap3D.toFixed(1)}").`,
              `✗ Paranoid <8" [${other.code}]`
            );
          }
        }
      }
    }
  }

  const ownDz = state.deploymentZones.find((d) => d.side === profile.side);
  const enemyDz = state.deploymentZones.find(
    (d) => d.side === oppositeSide(profile.side)
  );
  if (!ownDz) {
    return {
      ok: true,
      z,
      rot,
      tier: "own_dz",
      deployedViaSpecialInfiltrator: false,
      statusPillText: "✓ Own DZ",
    };
  }

  // 5. TIER 1: `own_dz` (Safe Harbor)
  // Always legal regardless of anti-Infiltrator bubbles, enemy LoS, >=8" spacing, or Objective buffers.
  if (isBaseWhollyWithinZone(footprint, ownDz, state.board)) {
    return {
      ok: true,
      z,
      rot,
      tier: "own_dz",
      deployedViaSpecialInfiltrator: false,
      statusPillText: "✓ Own DZ",
    };
  }

  const hasHallucinogenDisguise = unitHasHallucinogenDisguise(
    profile,
    ruleset.catalog
  );
  const effTokens = collectUnitTraitTokens(
    profile,
    ruleset.catalog,
    state.rosters[profile.side].faction
  );
  const hasInfiltratorKw =
    (profile.keywords ?? []).some((k) => k.trim().toUpperCase() === "INFILTRATOR") ||
    effTokens.ids.has("up_infiltrator") ||
    effTokens.ids.has("ab_assassinacolytes") ||
    Boolean(
      (
        state.scenarioState?.customData as
          | { cartographyInfiltratorIds?: Record<string, string[]> }
          | undefined
      )?.cartographyInfiltratorIds?.[profile.side]?.includes(profile.id)
    );
  const isSapperForwardPositionsOnly =
    unitHasSapperForwardPositions(profile, ruleset.catalog) &&
    !hasInfiltratorKw &&
    !hasHallucinogenDisguise;

  // 5b. `Hallucinogen Disguise` (Assassins of Alamut p. 17):
  // Deploying via INFILTRATOR ignores ALL other Infiltrator restrictions (enemy LoS,
  // Guard Dogs, Binoculars, Guardian, +6" band, Objective/terrain buffers) — ONLY >= 8.0" from enemies!
  if (hasHallucinogenDisguise) {
    const oppSide = oppositeSide(profile.side);
    for (const enemyProf of state.rosters[oppSide].profiles) {
      const eu = state.units[enemyProf.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const gap2D = measureBaseEdgeGap2D(footprint, {
        center: { x: eu.x, y: eu.y },
        rot: eu.rot,
        base: enemyProf.base,
      }).gap2D;
      const gap3D = measureBaseEdgeGap3D(gap2D, z, eu.z);
      if (gap3D < 8.0 - 1e-6) {
        return illegal(
          `Hallucinogen Disguise must deploy ≥8.0" from enemy [${enemyProf.code}] (${gap3D.toFixed(1)}").`,
          `✗ <8" from [${enemyProf.code}]`
        );
      }
    }
    return {
      ok: true,
      z,
      rot,
      tier: "special_board_wide",
      deployedViaSpecialInfiltrator: true,
      statusPillText: '✓ Hallucinogen Disguise (≥8")',
    };
  }

  // 5c. `Sultanate Sapper` `Forward Positions` (Sultanate p. 14):
  // Up to 6.0" outside Own DZ AND in contact with a terrain piece >= 0.5" high above ground.
  if (isSapperForwardPositionsOnly) {
    const inSapperBand = isBaseWhollyWithinExpandedZoneBand(
      footprint,
      ownDz,
      6.0,
      state.board,
      enemyDz
    );
    if (!inSapperBand) {
      return illegal(
        'Forward Positions: Sultanate Sapper must deploy within Own DZ or up to 6" outside Own DZ.',
        '✗ Outside +6" DZ'
      );
    }
    if (!isFootprintTouchingForwardPositionsTerrain(state, ruleset, footprint)) {
      return illegal(
        'Forward Positions: Outside Own DZ, Sultanate Sapper must touch terrain ≥0.5" high.',
        '✗ Must Touch ≥0.5" Terrain'
      );
    }
    return {
      ok: true,
      z,
      rot,
      tier: "normal_dz_plus_6",
      deployedViaSpecialInfiltrator: false,
      statusPillText: '✓ Forward Positions (+6" Terrain)',
    };
  }

  // Unified Anti-Infiltrator Exclusion Check (16" Binoculars / Guard Dog, 12" Trench Companion Guardian)
  // Applies everywhere outside Own DZ (both Tier 2 `normal_dz_plus_6` and Tier 3 `special_board_wide`).
  const block16 = findBlockingEnemyInfiltratorExclusion16(
    state,
    ruleset,
    profile,
    { x: center.x, y: center.y, z, rot },
    (ep, cat) => (unitHasRedBrigadeGuardDog(ep, cat) ? "Guard Dog" : null)
  );
  const block12 = findBlockingEnemyGuardianForInfiltrator(
    state,
    ruleset,
    profile.side,
    center.x,
    center.y,
    z,
    profile.base
  );

  const bandInches = input.infiltratorBandInches ?? 6.0;
  const inNormalBand = isBaseWhollyWithinExpandedZoneBand(
    footprint,
    ownDz,
    bandInches,
    state.board,
    enemyDz
  );

  // 6. TIER 2: `normal_dz_plus_6`
  // Does NOT require out-of-LoS or >=8" enemy spacing and ignores Scenario II/XI Objective buffers;
  // blocked ONLY by enemy anti-Infiltrator bubbles (16" Binoculars/Guard Dog, 12" Guardian).
  if (inNormalBand) {
    if (block16) {
      return illegal(
        `Blocked by enemy ${block16.sourceLabel} [${block16.code}] (${block16.gapInches.toFixed(1)}" ≤ 16.0" Anti-Infiltrator).`,
        "✗ Anti-Infiltrator"
      );
    }
    if (block12) {
      return illegal(
        `Blocked by enemy Guardian [${block12.code}] (${block12.gapInches.toFixed(1)}" ≤ 12.0" Anti-Infiltrator).`,
        "✗ Anti-Infiltrator"
      );
    }
    return {
      ok: true,
      z,
      rot,
      tier: "normal_dz_plus_6",
      deployedViaSpecialInfiltrator: false,
      statusPillText: `✓ Normal (+${bandInches.toFixed(0)}" DZ)`,
    };
  }

  // If scenario only allows normal (+6" DZ) infiltrators or fallback forced, reject outside band
  if (input.infiltratorMode !== "special" || input.useNormalFallback) {
    return illegal(
      `Infiltrator must deploy wholly within Own DZ or up to ${bandInches.toFixed(0)}" outside Own DZ.`,
      `✗ Outside +${bandInches.toFixed(0)}" DZ`
    );
  }

  // 7. TIER 3: `special_board_wide` (Scenario allows special Infiltrator rules)
  if (block16) {
    return illegal(
      `Blocked by enemy ${block16.sourceLabel} [${block16.code}] (${block16.gapInches.toFixed(1)}" ≤ 16.0" Anti-Infiltrator).`,
      "✗ Anti-Infiltrator"
    );
  }
  if (block12) {
    return illegal(
      `Blocked by enemy Guardian [${block12.code}] (${block12.gapInches.toFixed(1)}" ≤ 12.0" Anti-Infiltrator).`,
      "✗ Anti-Infiltrator"
    );
  }

  const constraints = buildSpecialInfiltratorConstraints(
    state,
    ruleset,
    profile
  );
  const oppSide = oppositeSide(profile.side);
  const candState = {
    x: center.x,
    y: center.y,
    z,
    rot,
    markers: {},
    flags: [],
  };

  // 7a. >= 8.0" base-rim to base-rim from ALL deployed non-OoA enemies
  for (const enemyProf of state.rosters[oppSide].profiles) {
    const eu = state.units[enemyProf.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
    const gap2D = measureBaseEdgeGap2D(footprint, {
      center: { x: eu.x, y: eu.y },
      rot: eu.rot,
      base: enemyProf.base,
    }).gap2D;
    const gap3D = measureBaseEdgeGap3D(gap2D, z, eu.z);
    if (gap3D < 8.0 - 1e-6) {
      return illegal(
        `Special Infiltrator must be ≥8.0" from enemy [${enemyProf.code}] (${gap3D.toFixed(1)}").`,
        `✗ <8" from [${enemyProf.code}]`
      );
    }
  }

  // 7b. Out of 2.5D LoS of ALL deployed non-OoA enemies (unless Hallucinogen Disguise)
  if (!constraints.ignoreEnemyLoS) {
    const unitOccluders = collectMatchStateUnitLoSOccluders(
      state,
      ruleset.statusFlags,
      [profile.id]
    );
    for (const enemyProf of state.rosters[oppSide].profiles) {
      const eu = state.units[enemyProf.id];
      if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;
      const filteredOccluders = unitOccluders.filter(
        (o) => o.id !== enemyProf.id
      );
      const los = computeLoS25D({
        observerProfile: enemyProf,
        observerState: eu,
        targetProfile: profile,
        targetState: candState,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        infiniteHeightTags: ruleset.los?.infiniteHeightTags,
        unitOccluders: filteredOccluders,
      });
      if (los.status !== "BLOCKED") {
        return illegal(
          `Visible to enemy [${enemyProf.code}] — Special Infiltrators must deploy out of Line of Sight.`,
          `✗ Visible to [${enemyProf.code}]`
        );
      }
    }
  }

  // 7c. Outside Scenario Objective Buffer (8" in Hunt for Heroes, 3" in The High Ground)
  const objBuf = input.specialObjectiveBufferInches ?? 0;
  if (objBuf > 0) {
    const objGroups = collectObjectiveGroups(state);
    for (const g of objGroups) {
      const dist = measureBaseRimDistanceToObjective2D(footprint, g);
      if (dist <= objBuf + 1e-6) {
        return illegal(
          `Special Infiltrator cannot deploy within ${objBuf}" of ${g.label} (${dist.toFixed(1)}").`,
          `✗ <${objBuf}" from Objective`
        );
      }
    }
  }

  // 7d. Outside Scenario Special Excluded Terrain Buffer (e.g. 6.0" from Ichor Pits in From Below, Rulebook pp. 15, 91)
  // `"within 6""` includes exact `6.0"` (`dist <= buffer + 1e-6`).
  const exclTag = input.specialExcludedTerrainTag;
  const exclBuf = input.specialExcludedTerrainBufferInches ?? 0;
  if (exclTag && exclBuf > 0) {
    for (const piece of state.terrain) {
      if (piece.points.length < 3 || !piece.tags.includes(exclTag)) continue;
      const dist = measureBaseRimDistanceToPolygon2D(footprint, piece.points);
      if (dist <= exclBuf + 1e-6) {
        return illegal(
          `Special Infiltrator cannot deploy within ${exclBuf}" of ${piece.label} (${dist.toFixed(1)}").`,
          `✗ ≤${exclBuf}" from ${piece.label}`
        );
      }
    }
  }

  return {
    ok: true,
    z,
    rot,
    tier: "special_board_wide",
    deployedViaSpecialInfiltrator: true,
    statusPillText: '✓ Infiltrate (Hidden, ≥8")',
  };
}

/* ============================================================================
 * Deterministic Covert Stage-2 Candidate Scanner (Auto-Deploy & Sparring Bot)
 * ========================================================================== */

export interface BestInfiltratorSpotResult {
  x: number;
  y: number;
  z: number;
  rot: number;
  tier: "own_dz" | "normal_dz_plus_6" | "special_board_wide";
  deployedViaSpecialInfiltrator: boolean;
}

export function findBestSpecialInfiltratorPlacement(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ScenarioDescriptor,
  profile: UnitProfile
): BestInfiltratorSpotResult | null {
  const dep = state.scenarioState?.deployment;
  const infilMode: InfiltratorDeploymentMode =
    dep?.infiltratorMode ?? descriptor.infiltratorMode;
  const bandInches =
    dep?.infiltratorBandInches ?? descriptor.infiltratorNormalBandInches ?? 6.0;
  const objBuf =
    descriptor.specialObjectiveBufferInches ??
    descriptor.noInfiltrateObjectiveRadiusInches ??
    0;
  const exclTag = descriptor.specialTerrainExclusionTag;
  const exclBuf = descriptor.specialTerrainExclusionBufferInches ?? 0;
  const defaultRot = profile.side === "south" ? 0 : 180;
  const bw = state.board.width;
  const bh = state.board.height;
  const dangerousTag = ruleset.movement.dangerousTag ?? "dangerous";
  const objGroups = collectObjectiveGroups(state);
  const exclPieces =
    exclTag && exclBuf > 0
      ? state.terrain.filter(
          (t) => t.points.length >= 3 && t.tags.includes(exclTag)
        )
      : [];

  const hasHallucinogenDisguise = unitHasHallucinogenDisguise(
    profile,
    ruleset.catalog
  );
  // 1. If special_allowed (or Hallucinogen Disguise), deterministically scan covert midfield & objective-adjacent spots first!
  if (infilMode === "special" || hasHallucinogenDisguise) {
    const midCandidates: Point2D[] = [];
    // Rings just outside Objective buffers (or near midfield if 0 objectives)
    const ringRadius = objBuf > 0 ? objBuf + 1.25 : 2.5;
    for (const g of objGroups) {
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const cx = roundCoord(g.center.x + Math.cos(ang) * (g.radiusInches + ringRadius));
        const cy = roundCoord(g.center.y + Math.sin(ang) * (g.radiusInches + ringRadius));
        if (cx >= 1.4 && cx <= bw - 1.4 && cy >= 1.4 && cy <= bh - 1.4) {
          midCandidates.push({ x: cx, y: cy });
        }
      }
    }
    for (const piece of exclPieces) {
      const c = polygonCentroid(piece.points);
      const maxR = Math.max(
        2.0,
        ...piece.points.map((pt) => distance2D(c, pt))
      );
      const rRing = maxR + exclBuf + 1.15;
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const cx = roundCoord(c.x + Math.cos(ang) * rRing);
        const cy = roundCoord(c.y + Math.sin(ang) * rRing);
        if (cx >= 1.4 && cx <= bw - 1.4 && cy >= 1.4 && cy <= bh - 1.4) {
          midCandidates.push({ x: cx, y: cy });
        }
      }
    }
    // Coarse deterministic midfield grid spanning No Man's Land (fast, <100 samples)
    const yStart = profile.side === "south" ? bh * 0.68 : bh * 0.32;
    const yEnd = profile.side === "south" ? bh * 0.25 : bh * 0.75;
    const yStep = profile.side === "south" ? -2.2 : 2.2;
    for (
      let y = yStart;
      profile.side === "south" ? y >= yEnd : y <= yEnd;
      y += yStep
    ) {
      for (let x = 2.5; x <= bw - 2.5; x += 2.5) {
        midCandidates.push({ x: roundCoord(x), y: roundCoord(y) });
      }
    }

    let bestSpecial: (BestInfiltratorSpotResult & { score: number }) | null = null;
    for (const cand of midCandidates) {
      const ev = evaluateInfiltratorDeployment({
        state,
        ruleset,
        profile,
        x: cand.x,
        y: cand.y,
        rot: defaultRot,
        infiltratorMode: "special",
        infiltratorBandInches: bandInches,
        specialObjectiveBufferInches: objBuf,
        specialExcludedTerrainTag: exclTag,
        specialExcludedTerrainBufferInches: exclBuf,
      });
      if (!ev.ok || ev.tier !== "special_board_wide") continue;
      if (
        doesFootprintTouchDangerousTerrain(
          { center: cand, rot: ev.rot, base: profile.base },
          state.terrain,
          dangerousTag
        )
      ) {
        continue;
      }

      // Score: favor forward midfield & closeness to an Objective (without violating buffer)
      let score =
        profile.side === "south" ? cand.y * 0.15 : (bh - cand.y) * 0.15;
      if (objGroups.length > 0) {
        const minObjDist = Math.min(
          ...objGroups.map((g) => distance2D(cand, g.center))
        );
        score += Math.max(0, 12 - minObjDist * 0.5);
      }
      if (!bestSpecial || score > bestSpecial.score + 1e-4) {
        bestSpecial = {
          x: cand.x,
          y: cand.y,
          z: ev.z,
          rot: ev.rot,
          tier: "special_board_wide",
          deployedViaSpecialInfiltrator: true,
          score,
        };
      }
    }

    if (bestSpecial) {
      return {
        x: bestSpecial.x,
        y: bestSpecial.y,
        z: bestSpecial.z,
        rot: bestSpecial.rot,
        tier: "special_board_wide",
        deployedViaSpecialInfiltrator: true,
      };
    }
  }

  // 2. Fallback scan: `normal_dz_plus_6`, then `own_dz` Safe Harbor
  const ownDz = state.deploymentZones.find((d) => d.side === profile.side);
  const dzMinY = ownDz
    ? Math.min(...ownDz.points.map((p) => p.y))
    : profile.side === "south"
    ? 0
    : bh - 6;
  const dzMaxY = ownDz
    ? Math.max(...ownDz.points.map((p) => p.y))
    : profile.side === "south"
    ? 6
    : bh;

  const yRows: number[] = [];
  if (profile.side === "south") {
    for (let y = dzMaxY + bandInches - 0.9; y >= dzMinY + 0.8; y -= 1.1) {
      yRows.push(roundCoord(y));
    }
  } else {
    for (let y = dzMinY - bandInches + 0.9; y <= dzMaxY - 0.8; y += 1.1) {
      yRows.push(roundCoord(y));
    }
  }

  for (const avoidDangerous of [true, false]) {
    for (const cy of yRows) {
      for (let gx = 1.4; gx <= bw - 1.4 + 1e-4; gx += 1.2) {
        const cx = roundCoord(gx);
        const ev = evaluateInfiltratorDeployment({
          state,
          ruleset,
          profile,
          x: cx,
          y: cy,
          rot: defaultRot,
          infiltratorMode: "normal",
          infiltratorBandInches: bandInches,
          specialObjectiveBufferInches: objBuf,
          useNormalFallback: true,
        });
        if (!ev.ok || ev.tier === "illegal") continue;
        if (
          avoidDangerous &&
          doesFootprintTouchDangerousTerrain(
            { center: { x: cx, y: cy }, rot: ev.rot, base: profile.base },
            state.terrain,
            dangerousTag
          )
        ) {
          continue;
        }
        return {
          x: cx,
          y: cy,
          z: ev.z,
          rot: ev.rot,
          tier: ev.tier,
          deployedViaSpecialInfiltrator: false,
        };
      }
    }
  }

  return null;
}

/* ============================================================================
 * M7E.2 — Collidable Anti-Infiltrator Exclusion Discs & Interactive Cursor Clamping
 * ========================================================================== */

interface InternalExclusionConstraint {
  disc: ScenarioCanvasExclusionDisc;
  /** Center-to-center minimum distance required for the deploying unit's center. */
  minCenterDistInches: number;
  kind: "enemy_anti_infiltrator" | "enemy_proximity" | "objective" | "terrain";
  enemyProfile?: UnitProfile;
  enemyState?: { x: number; y: number; z: number; rot: number };
  objectiveGroup?: ReturnType<typeof collectObjectiveGroups>[number];
  terrainPiece?: MatchState["terrain"][number];
  bufferInches: number;
}

export interface CollectInfiltratorExclusionDiscsOptions {
  infiltratorMode?: InfiltratorDeploymentMode;
  useNormalFallback?: boolean;
  specialObjectiveBufferInches?: number;
  specialExcludedTerrainTag?: string;
  specialExcludedTerrainBufferInches?: number;
}

function collectInternalInfiltratorExclusions(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  opts?: CollectInfiltratorExclusionDiscsOptions
): InternalExclusionConstraint[] {
  const hasHallucinogenDisguise = unitHasHallucinogenDisguise(
    profile,
    ruleset.catalog
  );
  const mode =
    opts?.infiltratorMode ??
    state.scenarioState?.deployment?.infiltratorMode ??
    "normal";
  const useNormalFallback =
    !hasHallucinogenDisguise &&
    (opts?.useNormalFallback ??
      (mode === "normal" || state.scenarioState?.deployment?.wave === "standard"));
  const isSpecialBoardWide =
    hasHallucinogenDisguise || (mode === "special" && !useNormalFallback);

  const { rx: uRx, ry: uRy } = getBaseRadiiInches(profile.base);
  const unitR = Math.max(uRx, uRy);
  const oppSide = oppositeSide(profile.side);
  const constraints: InternalExclusionConstraint[] = [];

  for (const ep of state.rosters[oppSide].profiles) {
    const eu = state.units[ep.id];
    if (!eu || isUnitNonBlocking(eu, ruleset.statusFlags)) continue;

    const { rx: eRx, ry: eRy } = getBaseRadiiInches(ep.base);
    const enemyR = Math.max(eRx, eRy);

    const hasBino = !hasHallucinogenDisguise && unitHasBinoculars(ep, ruleset.catalog);
    const hasGuardDog =
      !hasHallucinogenDisguise && unitHasRedBrigadeGuardDog(ep, ruleset.catalog);
    const hasGuardian =
      !hasHallucinogenDisguise && unitHasGuardianTraining(ep, ruleset.catalog);

    let antiAura = 0;
    if (hasBino || hasGuardDog) antiAura = Math.max(antiAura, 16.0);
    if (hasGuardian) antiAura = Math.max(antiAura, 12.0);

    if (antiAura > 0) {
      constraints.push({
        disc: {
          id: `anti_infil_${ep.id}`,
          center: { x: eu.x, y: eu.y },
          radiusInches: roundCoord(enemyR + antiAura),
          label: `[${ep.code}] +${antiAura}"`,
          sourceCode: ep.code,
          auraInches: antiAura,
          tone: "anti_infiltrator",
        },
        minCenterDistInches: enemyR + antiAura + unitR + 0.02,
        kind: "enemy_anti_infiltrator",
        enemyProfile: ep,
        enemyState: eu,
        bufferInches: antiAura,
      });
    } else if (isSpecialBoardWide) {
      constraints.push({
        disc: {
          id: `enemy_prox_${ep.id}`,
          center: { x: eu.x, y: eu.y },
          radiusInches: roundCoord(enemyR + 8.0),
          label: `[${ep.code}] +8"`,
          sourceCode: ep.code,
          auraInches: 8.0,
          tone: "enemy_proximity",
        },
        minCenterDistInches: enemyR + 8.0 + unitR + 0.02,
        kind: "enemy_proximity",
        enemyProfile: ep,
        enemyState: eu,
        bufferInches: 8.0,
      });
    }
  }

  if (isSpecialBoardWide && !hasHallucinogenDisguise) {
    const objBuf = opts?.specialObjectiveBufferInches ?? 0;
    if (objBuf > 0) {
      for (const g of collectObjectiveGroups(state)) {
        const visualR = roundCoord(g.radiusInches + objBuf);
        constraints.push({
          disc: {
            id: `obj_buf_${g.objectiveId}`,
            center: g.center,
            radiusInches: visualR,
            label: `${g.label} +${objBuf}"`,
            auraInches: objBuf,
            tone: "scenario_buffer",
          },
          minCenterDistInches: g.maxVertexDist + objBuf + unitR + 0.02,
          kind: "objective",
          objectiveGroup: g,
          bufferInches: objBuf,
        });
      }
    }

    const exclTag = opts?.specialExcludedTerrainTag;
    const exclBuf = opts?.specialExcludedTerrainBufferInches ?? 0;
    if (exclTag && exclBuf > 0) {
      for (const piece of state.terrain) {
        if (piece.points.length < 3 || !piece.tags.includes(exclTag)) continue;
        const c = polygonCentroid(piece.points);
        const maxR = Math.max(
          0.5,
          ...piece.points.map((pt) => distance2D(c, pt))
        );
        constraints.push({
          disc: {
            id: `terr_buf_${piece.id}`,
            center: c,
            radiusInches: roundCoord(maxR + exclBuf),
            label: `${piece.label} +${exclBuf}"`,
            auraInches: exclBuf,
            tone: "scenario_buffer",
          },
          minCenterDistInches: maxR + exclBuf + unitR + 0.02,
          kind: "terrain",
          terrainPiece: piece,
          bufferInches: exclBuf,
        });
      }
    }
  }

  return constraints;
}

export function collectInfiltratorExclusionDiscs(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  opts?: CollectInfiltratorExclusionDiscsOptions
): ScenarioCanvasExclusionDisc[] {
  return collectInternalInfiltratorExclusions(state, ruleset, profile, opts).map(
    (c) => c.disc
  );
}

export interface InfiltratorCursorClampInput {
  state: MatchState;
  ruleset: RulesetConstants;
  profile: UnitProfile;
  cursorWorld: Point2D;
  rot?: number;
  infiltratorMode?: InfiltratorDeploymentMode;
  infiltratorBandInches?: number;
  specialObjectiveBufferInches?: number;
  specialExcludedTerrainTag?: string;
  specialExcludedTerrainBufferInches?: number;
  useNormalFallback?: boolean;
  refereeOverride?: boolean;
}

export interface InfiltratorCursorClampResult {
  x: number;
  y: number;
  clamped: boolean;
  clampedFromWorld: Point2D | null;
  clampReasonPill: string | null;
  usedSafeHarbor: boolean;
}

function circleCircleIntersections(
  c1: Point2D,
  r1: number,
  c2: Point2D,
  r2: number
): Point2D[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-5 || d > r1 + r2 + 1e-5 || d < Math.abs(r1 - r2) - 1e-5) {
    return [];
  }
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(hSq);
  const mx = c1.x + (a * dx) / d;
  const my = c1.y + (a * dy) / d;
  if (h <= 1e-5) {
    return [{ x: mx, y: my }];
  }
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return [
    { x: mx + rx, y: my + ry },
    { x: mx - rx, y: my - ry },
  ];
}

/**
 * Non-referee interactive cursor collision clamping for `INFILTRATOR` deployment:
 * - Preserves `own_dz` Safe Harbor (`Rulebook pp. 39, 74`): hovering inside `own_dz`
 *   is NEVER pushed out of enemy anti-Infiltrator bubbles (`Binoculars 16"`, `Guard Dog 16"`,
 *   `Guardian 12"`).
 * - Outside `own_dz`, projects any cursor inside an active exclusion disc onto the nearest
 *   legal boundary point, comparing exclusion rim projections against the nearest legal
 *   `own_dz` Safe Harbor boundary point and picking whichever is closer to the raw cursor.
 * - Headless `evaluateInfiltratorDeployment` remains strictly un-clamped for raw `DEPLOY_UNIT` packets.
 */
export function clampInfiltratorDeploymentCursor(
  input: InfiltratorCursorClampInput
): InfiltratorCursorClampResult {
  const { state, ruleset, profile, cursorWorld } = input;
  const rot = normalizeDegrees(
    input.rot ?? (profile.side === "south" ? 0 : 180)
  );
  if (input.refereeOverride) {
    return {
      x: roundCoord(cursorWorld.x),
      y: roundCoord(cursorWorld.y),
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      usedSafeHarbor: false,
    };
  }

  const hasHallucinogenDisguise = unitHasHallucinogenDisguise(
    profile,
    ruleset.catalog
  );
  const infiltratorMode: InfiltratorDeploymentMode =
    input.infiltratorMode ??
    state.scenarioState?.deployment?.infiltratorMode ??
    "normal";
  const useNormalFallback =
    !hasHallucinogenDisguise &&
    (input.useNormalFallback ??
      (infiltratorMode === "normal" ||
        state.scenarioState?.deployment?.wave === "standard"));
  const bandInches =
    input.infiltratorBandInches ??
    state.scenarioState?.deployment?.infiltratorBandInches ??
    6.0;
  const allowAnywhereOnBoard =
    hasHallucinogenDisguise ||
    (infiltratorMode === "special" && !useNormalFallback);

  const boardClamped = clampPointToDeploymentBounds(
    state,
    profile,
    cursorWorld,
    {
      rot,
      allowInfiltratorBand: !allowAnywhereOnBoard,
      infiltratorBandInches: bandInches,
      allowAnywhereOnBoard,
    }
  );

  const ownDz = state.deploymentZones.find((d) => d.side === profile.side);
  const clampedFp = { center: boardClamped, rot, base: profile.base };

  // 1. Own DZ Safe Harbor: never push a cursor wholly inside `own_dz` out of anti-Infiltrator bubbles
  if (ownDz && isBaseWhollyWithinZone(clampedFp, ownDz, state.board)) {
    return {
      x: boardClamped.x,
      y: boardClamped.y,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      usedSafeHarbor: true,
    };
  }

  const exclusions = collectInternalInfiltratorExclusions(
    state,
    ruleset,
    profile,
    {
      infiltratorMode,
      useNormalFallback,
      specialObjectiveBufferInches: input.specialObjectiveBufferInches,
      specialExcludedTerrainTag: input.specialExcludedTerrainTag,
      specialExcludedTerrainBufferInches: input.specialExcludedTerrainBufferInches,
    }
  );
  if (exclusions.length === 0) {
    return {
      x: boardClamped.x,
      y: boardClamped.y,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      usedSafeHarbor: false,
    };
  }

  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const slopeTags = ruleset.movement.slopeTags ?? ["slope", "ramp"];

  const evalConstraintViolationDepth = (
    pt: Point2D,
    z: number,
    c: InternalExclusionConstraint
  ): number => {
    const fp = { center: pt, rot, base: profile.base };
    if (
      (c.kind === "enemy_anti_infiltrator" || c.kind === "enemy_proximity") &&
      c.enemyProfile &&
      c.enemyState
    ) {
      const gap2D = measureBaseEdgeGap2D(fp, {
        center: { x: c.enemyState.x, y: c.enemyState.y },
        rot: c.enemyState.rot,
        base: c.enemyProfile.base,
      }).gap2D;
      const gap3D = measureBaseEdgeGap3D(gap2D, z, c.enemyState.z);
      if (c.kind === "enemy_anti_infiltrator") {
        return gap3D <= c.bufferInches + 1e-4
          ? c.bufferInches - gap3D + 0.01
          : 0;
      }
      return gap3D < c.bufferInches - 1e-6 ? c.bufferInches - gap3D + 0.01 : 0;
    }
    if (c.kind === "objective" && c.objectiveGroup) {
      const dist = measureBaseRimDistanceToObjective2D(fp, c.objectiveGroup);
      return dist <= c.bufferInches + 1e-6 ? c.bufferInches - dist + 0.01 : 0;
    }
    if (c.kind === "terrain" && c.terrainPiece) {
      const dist = measureBaseRimDistanceToPolygon2D(fp, c.terrainPiece.points);
      return dist <= c.bufferInches + 1e-6 ? c.bufferInches - dist + 0.01 : 0;
    }
    return 0;
  };

  const candZAtCursor = roundCoord(
    getTerrainFloorAtPoint(boardClamped, state.terrain, impassableTag)
  );
  const violatedAtCursor: Array<{
    constraint: InternalExclusionConstraint;
    depth: number;
  }> = [];
  for (const c of exclusions) {
    const depth = evalConstraintViolationDepth(boardClamped, candZAtCursor, c);
    if (depth > 0) {
      violatedAtCursor.push({ constraint: c, depth });
    }
  }

  if (violatedAtCursor.length === 0) {
    return {
      x: boardClamped.x,
      y: boardClamped.y,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      usedSafeHarbor: false,
    };
  }

  // Primary violated disc for pill copy (prefer anti-Infiltrator bubbles first, then deepest penetration)
  violatedAtCursor.sort((a, b) => {
    const aPri = a.constraint.kind === "enemy_anti_infiltrator" ? 0 : 1;
    const bPri = b.constraint.kind === "enemy_anti_infiltrator" ? 0 : 1;
    if (aPri !== bPri) return aPri - bPri;
    return b.depth - a.depth;
  });
  const primaryViolated = violatedAtCursor[0].constraint;

  // Compute legal outer bounding box
  const supX = baseSupportRadiusInWorldDir(rot, profile.base, { x: 1, y: 0 });
  const supY = baseSupportRadiusInWorldDir(rot, profile.base, { x: 0, y: 1 });
  let boxMinX = 0;
  let boxMaxX = state.board.width;
  let boxMinY = 0;
  let boxMaxY = state.board.height;
  if (!allowAnywhereOnBoard && ownDz && ownDz.points.length >= 3) {
    const dzMinX = Math.min(...ownDz.points.map((p) => p.x));
    const dzMaxX = Math.max(...ownDz.points.map((p) => p.x));
    const dzMinY = Math.min(...ownDz.points.map((p) => p.y));
    const dzMaxY = Math.max(...ownDz.points.map((p) => p.y));
    boxMinX = Math.max(0, dzMinX);
    boxMaxX = Math.min(state.board.width, dzMaxX);
    if (profile.side === "south") {
      boxMinY = Math.max(0, dzMinY);
      boxMaxY = Math.min(state.board.height, dzMaxY + bandInches);
    } else {
      boxMinY = Math.max(0, dzMinY - bandInches);
      boxMaxY = Math.min(state.board.height, dzMaxY);
    }
  }
  const legalMinX = Math.ceil((boxMinX + supX) * 1000) / 1000;
  const legalMaxX = Math.floor((boxMaxX - supX) * 1000) / 1000;
  const legalMinY = Math.ceil((boxMinY + supY) * 1000) / 1000;
  const legalMaxY = Math.floor((boxMaxY - supY) * 1000) / 1000;

  const clampToBox = (pt: Point2D): Point2D => ({
    x: roundCoord(
      legalMinX <= legalMaxX
        ? Math.max(legalMinX, Math.min(legalMaxX, pt.x))
        : (boxMinX + boxMaxX) * 0.5
    ),
    y: roundCoord(
      legalMinY <= legalMaxY
        ? Math.max(legalMinY, Math.min(legalMaxY, pt.y))
        : (boxMinY + boxMaxY) * 0.5
    ),
  });

  const isPhysicallyClearOfTerrainAndBases = (pt: Point2D, z: number): boolean => {
    const fp = { center: pt, rot, base: profile.base };
    for (const piece of state.terrain) {
      if (piece.points.length < 3) continue;
      if (piece.tags.some((t) => infTags.has(t))) continue;
      if (
        piece.undersideZ !== undefined &&
        z + profile.silhouetteHeight <= piece.undersideZ + 1e-4
      ) {
        continue;
      }
      const isImp =
        piece.tags.includes(impassableTag) &&
        doesImpassableOrBarrierBlockAtZ(
          piece,
          z,
          profile.silhouetteHeight,
          impassableTag
        );
      const isBar =
        isNonStandableBarrierPiece(piece) &&
        doesPieceSolidMassOverlapUnitZ(piece, z, profile.silhouetteHeight);
      const isSheer =
        piece.floorZ > z + freeStep + 1e-4 &&
        !piece.tags.some((t) => slopeTags.includes(t)) &&
        !piece.tags.includes("ladder");
      if (!isImp && !isBar && !isSheer) continue;
      if (
        pointInPolygon(pt, piece.points) ||
        areBaseAndPolygonOverlapping2D(fp, piece.points, 1e-3)
      ) {
        return false;
      }
    }
    if (!isFootprintCleanAgainstSunkenTrenches(fp, z, state.terrain, trenchTag)) {
      return false;
    }
    for (const sideKey of ["south", "north"] as const) {
      for (const other of state.rosters[sideKey].profiles) {
        if (other.id === profile.id) continue;
        const ou = state.units[other.id];
        if (!ou || isUnitNonBlocking(ou, ruleset.statusFlags)) continue;
        if (
          Math.abs(z - ou.z) < 2.0 &&
          areBasesOverlapping2D(fp, {
            center: { x: ou.x, y: ou.y },
            rot: ou.rot,
            base: other.base,
          })
        ) {
          return false;
        }
      }
    }
    return true;
  };

  const rawCandidates: Point2D[] = [];
  const pushCand = (pt: Point2D): void => {
    const c = clampToBox(pt);
    if (
      rawCandidates.some(
        (ex) => Math.hypot(ex.x - c.x, ex.y - c.y) < 0.03
      )
    ) {
      return;
    }
    rawCandidates.push(c);
  };

  // (a1) Iterative multi-disc projection starting from `boardClamped`
  {
    let cur = { x: boardClamped.x, y: boardClamped.y };
    for (let iter = 0; iter < 16; iter++) {
      let pushed = false;
      for (const c of exclusions) {
        const dx = cur.x - c.disc.center.x;
        const dy = cur.y - c.disc.center.y;
        const d = Math.hypot(dx, dy);
        if (d < c.minCenterDistInches) {
          const ux =
            d > 1e-5 ? dx / d : 0;
          const uy =
            d > 1e-5 ? dy / d : profile.side === "south" ? -1 : 1;
          cur = clampToBox({
            x: c.disc.center.x + ux * (c.minCenterDistInches + 0.01),
            y: c.disc.center.y + uy * (c.minCenterDistInches + 0.01),
          });
          pushed = true;
        }
      }
      if (!pushed) break;
    }
    pushCand(cur);
  }

  // (a2) Direct radial & angular rim fans around every violated disc + boundary line intersections
  const fanDegs = [
    0, -8, 8, -16, 16, -26, 26, -38, 38, -52, 52, -70, 70, -90, 90, -115, 115,
    -145, 145, 180,
  ];
  for (const v of violatedAtCursor) {
    const c = v.constraint;
    const baseAng = Math.atan2(
      cursorWorld.y - c.disc.center.y,
      cursorWorld.x - c.disc.center.x
    );
    const r = c.minCenterDistInches + 0.015;
    for (const deg of fanDegs) {
      const ang = baseAng + (deg * Math.PI) / 180;
      pushCand({
        x: c.disc.center.x + Math.cos(ang) * r,
        y: c.disc.center.y + Math.sin(ang) * r,
      });
    }
    // Circle intersections with horizontal/vertical legal box lines (e.g. exact corner where 16" rim meets +6" line!)
    for (const ly of [legalMinY, legalMaxY]) {
      const dy = ly - c.disc.center.y;
      if (Math.abs(dy) <= r) {
        const dx = Math.sqrt(Math.max(0, r * r - dy * dy));
        pushCand({ x: c.disc.center.x + dx, y: ly });
        pushCand({ x: c.disc.center.x - dx, y: ly });
      }
    }
    for (const lx of [legalMinX, legalMaxX]) {
      const dx = lx - c.disc.center.x;
      if (Math.abs(dx) <= r) {
        const dy = Math.sqrt(Math.max(0, r * r - dx * dx));
        pushCand({ x: lx, y: c.disc.center.y + dy });
        pushCand({ x: lx, y: c.disc.center.y - dy });
      }
    }
  }

  // (a3) Circle-circle intersections between pairs of exclusion discs
  for (let i = 0; i < exclusions.length; i++) {
    for (let j = i + 1; j < exclusions.length; j++) {
      const pts = circleCircleIntersections(
        exclusions[i].disc.center,
        exclusions[i].minCenterDistInches + 0.015,
        exclusions[j].disc.center,
        exclusions[j].minCenterDistInches + 0.015
      );
      for (const pt of pts) pushCand(pt);
    }
  }

  // Evaluate Pool A candidates
  let bestRimStrict: { pt: Point2D; dist: number } | null = null;
  let bestRimDiscClear: { pt: Point2D; dist: number } | null = null;
  for (const cand of rawCandidates) {
    const dist = distance2D(cand, cursorWorld);
    const ev = evaluateInfiltratorDeployment({
      state,
      ruleset,
      profile,
      x: cand.x,
      y: cand.y,
      rot,
      infiltratorMode,
      infiltratorBandInches: bandInches,
      specialObjectiveBufferInches: input.specialObjectiveBufferInches,
      specialExcludedTerrainTag: input.specialExcludedTerrainTag,
      specialExcludedTerrainBufferInches:
        input.specialExcludedTerrainBufferInches,
      useNormalFallback,
    });
    if (ev.ok && ev.tier !== "own_dz") {
      if (!bestRimStrict || dist < bestRimStrict.dist - 1e-4) {
        bestRimStrict = { pt: cand, dist };
      }
      continue;
    }
    if (allowAnywhereOnBoard) {
      const cz = roundCoord(
        getTerrainFloorAtPoint(cand, state.terrain, impassableTag)
      );
      const hitsAnyExclusion = exclusions.some(
        (c) => evalConstraintViolationDepth(cand, cz, c) > 0
      );
      if (!hitsAnyExclusion && isPhysicallyClearOfTerrainAndBases(cand, cz)) {
        if (!bestRimDiscClear || dist < bestRimDiscClear.dist - 1e-4) {
          bestRimDiscClear = { pt: cand, dist };
        }
      }
    }
  }

  // (b) Nearest legal `own_dz` Safe Harbor boundary point
  let bestSafeHarbor: { pt: Point2D; dist: number } | null = null;
  if (ownDz && ownDz.points.length >= 3) {
    const dzMinX = Math.min(...ownDz.points.map((p) => p.x));
    const dzMaxX = Math.max(...ownDz.points.map((p) => p.x));
    const dzMinY = Math.min(...ownDz.points.map((p) => p.y));
    const dzMaxY = Math.max(...ownDz.points.map((p) => p.y));
    const dzLegalMinX = Math.ceil((Math.max(0, dzMinX) + supX) * 1000) / 1000;
    const dzLegalMaxX =
      Math.floor((Math.min(state.board.width, dzMaxX) - supX) * 1000) / 1000;
    const dzLegalMinY = Math.ceil((Math.max(0, dzMinY) + supY) * 1000) / 1000;
    const dzLegalMaxY =
      Math.floor((Math.min(state.board.height, dzMaxY) - supY) * 1000) / 1000;
    const baseX =
      dzLegalMinX <= dzLegalMaxX
        ? Math.max(dzLegalMinX, Math.min(dzLegalMaxX, cursorWorld.x))
        : (dzMinX + dzMaxX) * 0.5;
    const edgeY = profile.side === "south" ? dzLegalMaxY : dzLegalMinY;
    const inwardSign = profile.side === "south" ? -1 : 1;

    for (const dyIn of [0, 0.35, 0.75, 1.35]) {
      const cy = roundCoord(
        Math.max(dzLegalMinY, Math.min(dzLegalMaxY, edgeY + inwardSign * dyIn))
      );
      for (const dxOff of [0, -0.5, 0.5, -1.0, 1.0, -1.8, 1.8, -2.8, 2.8]) {
        const cx = roundCoord(
          Math.max(dzLegalMinX, Math.min(dzLegalMaxX, baseX + dxOff))
        );
        const cand = { x: cx, y: cy };
        const dist = distance2D(cand, cursorWorld);
        if (bestSafeHarbor && dist >= bestSafeHarbor.dist - 1e-4) continue;
        const ev = evaluateInfiltratorDeployment({
          state,
          ruleset,
          profile,
          x: cand.x,
          y: cand.y,
          rot,
          infiltratorMode,
          infiltratorBandInches: bandInches,
          specialObjectiveBufferInches: input.specialObjectiveBufferInches,
          specialExcludedTerrainTag: input.specialExcludedTerrainTag,
          specialExcludedTerrainBufferInches:
            input.specialExcludedTerrainBufferInches,
          useNormalFallback,
        });
        if (ev.ok && ev.tier === "own_dz") {
          bestSafeHarbor = { pt: cand, dist };
        }
      }
    }
  }

  // Pick closest legal candidate between (a) Exclusion Rim and (b) Own DZ Safe Harbor
  let chosenPt: Point2D | null = null;
  let usedSafeHarbor = false;

  if (bestRimStrict && bestSafeHarbor) {
    if (bestSafeHarbor.dist < bestRimStrict.dist - 1e-4) {
      chosenPt = bestSafeHarbor.pt;
      usedSafeHarbor = true;
    } else {
      chosenPt = bestRimStrict.pt;
    }
  } else if (bestRimStrict) {
    chosenPt = bestRimStrict.pt;
  } else if (bestSafeHarbor && bestRimDiscClear) {
    if (
      !allowAnywhereOnBoard ||
      bestSafeHarbor.dist <= bestRimDiscClear.dist + 1.5
    ) {
      chosenPt = bestSafeHarbor.pt;
      usedSafeHarbor = true;
    } else {
      chosenPt = bestRimDiscClear.pt;
    }
  } else if (bestSafeHarbor) {
    chosenPt = bestSafeHarbor.pt;
    usedSafeHarbor = true;
  } else if (bestRimDiscClear) {
    chosenPt = bestRimDiscClear.pt;
  }

  if (!chosenPt) {
    return {
      x: boardClamped.x,
      y: boardClamped.y,
      clamped: false,
      clampedFromWorld: null,
      clampReasonPill: null,
      usedSafeHarbor: false,
    };
  }

  const clampReasonPill = usedSafeHarbor
    ? "🛡 Safe Harbor (Own DZ)"
    : primaryViolated.disc.sourceCode && primaryViolated.disc.auraInches
    ? `🛡 Clamped: [${primaryViolated.disc.sourceCode}] +${primaryViolated.disc.auraInches}"`
    : `🛡 Clamped: ${primaryViolated.disc.label}`;

  return {
    x: chosenPt.x,
    y: chosenPt.y,
    clamped: true,
    clampedFromWorld: {
      x: roundCoord(cursorWorld.x),
      y: roundCoord(cursorWorld.y),
    },
    clampReasonPill,
    usedSafeHarbor,
  };
}
