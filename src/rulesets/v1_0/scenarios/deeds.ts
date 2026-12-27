import {
  areBaseAndPolygonOverlapping2D,
  computeTerrainPiecesCentroid,
  distance2D,
  distanceToPolygonEdges,
  extractUnifiedTerrainOutlinePolygons,
  isBaseInAreaTerrain,
  isBaseOnOrInUnifiedTerrain,
  isUnitNonBlocking,
  pointInPolygon,
  sampleBasePerimeter,
} from "../../../engine/geometry";
import {
  doesFootprintTouchDangerousTerrain,
  oppositeSide,
  syncDeedsVp,
  type ClassifiedDeploymentUnit,
  type EvaluatedObjectiveStatus,
  type ScenarioDescriptor,
  type ScenarioMoraleSideInfo,
} from "../../../engine/matchLoop";
import type {
  BaseShape,
  GloriousDeedDef,
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import {
  collectUnitTraitTokens,
  detectSideDeadlySin,
  evaluateSideMoraleStatus,
} from "../activationRules";
import {
  isWeaponEligibleForAmmunition,
  resolveAmmunitionConferredKeyword,
} from "../combatRules";
import { unitIsEligibleForMartyrdomPills } from "../factions/trenchPilgrimsPassives";
import {
  extractInitialKeywordMarkers,
  resolveCatalogModel,
} from "../index";
import {
  resolveBaseArchetypeModelId,
  resolveCatalogEquipmentByIdOrName,
  resolveEffectiveUnitKeywords,
  resolveUnitEffectiveFactionId,
} from "../loadoutRules";
import type {
  ObjectiveTerrainGroup,
  ScenarioCustomRuntimeData,
} from "./types";

/* ============================================================================
 * Scenario Runtime Custom Data Helpers (JSON-Serializable, Undo-Safe)
 * ========================================================================== */

export function getScenarioCustomData(
  draft: MatchState
): ScenarioCustomRuntimeData {
  if (!draft.scenarioState) return {};
  if (
    !draft.scenarioState.customData ||
    typeof draft.scenarioState.customData !== "object"
  ) {
    draft.scenarioState.customData = {};
  }
  return draft.scenarioState.customData as ScenarioCustomRuntimeData;
}

export function readScenarioCustomData(
  state: MatchState
): ScenarioCustomRuntimeData {
  const raw = state.scenarioState?.customData;
  if (!raw || typeof raw !== "object") return {};
  return raw as ScenarioCustomRuntimeData;
}

export function recordSpecialInfiltratorUnit(
  draft: MatchState,
  unitId: string,
  deployedViaSpecialInfiltrator: boolean
): void {
  if (!draft.scenarioState) return;
  const cd = getScenarioCustomData(draft);
  const prev = new Set(cd.deployedViaSpecialInfiltratorIds ?? []);
  if (deployedViaSpecialInfiltrator) prev.add(unitId);
  else prev.delete(unitId);
  cd.deployedViaSpecialInfiltratorIds = [...prev];
}

export function wasUnitDeployedViaSpecialInfiltrator(
  state: MatchState,
  unitId: string
): boolean {
  const cd = readScenarioCustomData(state);
  return Boolean(cd.deployedViaSpecialInfiltratorIds?.includes(unitId));
}

export function revealSecretKey(draft: MatchState, key: string): void {
  const pds = draft.scenarioState?.postDeploySecret;
  if (!pds) return;
  if (!pds.revealedKeys.includes(key)) {
    pds.revealedKeys.push(key);
  }
}

export function isSecretKeyRevealed(state: MatchState, key: string): boolean {
  const pds = state.scenarioState?.postDeploySecret;
  if (!pds) return false;
  return pds.revealedKeys.includes(key);
}

/* ============================================================================
 * Shared Glorious Deed Helpers (Envy Petty Noble + Claim-Once)
 * ========================================================================== */

export const ENVY_PETTY_NOBLE_DEED: GloriousDeedDef = {
  id: "gd_pettynoble",
  name: "Petty Noble (Envy)",
  vp: 1,
  summary:
    "Black Klismos of Envy (with 2+ Hell Knights): A 6th SIN MARKER is placed next to a friendly Hell Knight.",
};

export function findSideEligibleForEnvyPettyNoble(
  state: MatchState,
  ruleset: RulesetConstants
): { south: boolean; north: boolean } {
  const checkSide = (side: Side): boolean => {
    const roster = state.rosters[side];
    const isEnvy =
      roster.faction ===
        "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy" ||
      detectSideDeadlySin(state, ruleset, side) === "envy";
    if (!isEnvy) return false;
    let hellKnights = 0;
    for (const p of roster.profiles) {
      if (resolveBaseArchetypeModelId(ruleset.catalog, p) === "md_hellknight") {
        hellKnights += 1;
      }
    }
    return hellKnights >= 2;
  };
  return {
    south: checkSide("south"),
    north: checkSide("north"),
  };
}

export function appendEnvyPettyNobleIfEligible(
  baseDeeds: readonly GloriousDeedDef[],
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  const list: GloriousDeedDef[] = baseDeeds.map((d) => ({ ...d }));
  const envy = findSideEligibleForEnvyPettyNoble(state, ruleset);
  if (envy.south || envy.north) {
    list.push({
      ...ENVY_PETTY_NOBLE_DEED,
      factionSpecificSide:
        envy.south && !envy.north
          ? "south"
          : envy.north && !envy.south
          ? "north"
          : null,
    });
  }
  return list;
}

export function claimGloriousDeedOnce(
  draft: MatchState,
  ruleset: RulesetConstants,
  activeDeeds: readonly GloriousDeedDef[],
  deedId: string,
  side: Side,
  unit?: { id: string; label: string }
): boolean {
  const sc = draft.scenarioState;
  if (!sc) return false;
  if (sc.claimedDeeds[deedId]) return false;

  const def = activeDeeds.find((d) => d.id === deedId);
  if (!def) return false;
  if (def.factionSpecificSide && def.factionSpecificSide !== side) {
    return false;
  }

  sc.claimedDeeds[deedId] = {
    deedId,
    deedName: def.name,
    side,
    turn: draft.turn,
    vp: def.vp,
    ...(unit ? { unitId: unit.id, unitLabel: unit.label } : {}),
  };
  syncDeedsVp(draft, ruleset);
  return true;
}

export function checkEnvyPettyNoble(
  draft: MatchState,
  before: MatchState,
  ruleset: RulesetConstants,
  activeDeeds: readonly GloriousDeedDef[]
): void {
  if (!draft.scenarioState || draft.scenarioState.claimedDeeds.gd_pettynoble) {
    return;
  }
  if (!activeDeeds.some((d) => d.id === "gd_pettynoble")) return;
  const envySides = findSideEligibleForEnvyPettyNoble(draft, ruleset);
  if (!envySides.south && !envySides.north) return;

  for (const side of ["south", "north"] as const) {
    if (!envySides[side]) continue;
    for (const p of draft.rosters[side].profiles) {
      if (resolveBaseArchetypeModelId(ruleset.catalog, p) !== "md_hellknight") {
        continue;
      }
      const curSin = draft.units[p.id]?.markers.sin ?? 0;
      const prevSin = before.units[p.id]?.markers.sin ?? 0;
      if (prevSin < 6 && curSin === 6) {
        claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_pettynoble", side, {
          id: p.id,
          label: `[${p.code}] ${p.name}`,
        });
        return;
      }
    }
  }
}

export function applyLawOfHellIfTriggered(
  draft: MatchState,
  ruleset: RulesetConstants,
  attackerProf: UnitProfile,
  effectiveIsAttack: boolean,
  targetRecords: ReadonlyArray<{ unitId: string; wasOoA: boolean; isNowOoA: boolean }>
): boolean {
  const attackerSide = attackerProf.side;
  const oppSide = oppositeSide(attackerSide);
  const attackerBaseId = resolveBaseArchetypeModelId(
    ruleset.catalog,
    attackerProf
  );
  const attackerTokens = collectUnitTraitTokens(
    attackerProf,
    ruleset.catalog,
    draft.rosters[attackerSide].faction
  );
  const attackerHasLawOfHell =
    attackerBaseId === "md_wretched" ||
    attackerBaseId === "md_wretchedheretic" ||
    attackerTokens.ids.has("ab_lawofhell") ||
    attackerTokens.names.has("law of hell");
  if (!attackerHasLawOfHell || !effectiveIsAttack) return false;

  let freed = false;
  for (const rec of targetRecords) {
    if (rec.wasOoA || !rec.isNowOoA) continue;
    const tp = draft.rosters[oppSide].profiles.find((p) => p.id === rec.unitId);
    if (!tp) continue;
    const tFid = resolveUnitEffectiveFactionId(draft, ruleset.catalog, tp);
    const tKws = resolveEffectiveUnitKeywords(draft, ruleset.catalog, tFid, tp);
    if (tKws.has("ELITE")) {
      freed = true;
      break;
    }
  }
  if (!freed) return false;

  delete draft.units[attackerProf.id];
  draft.rosters[attackerSide].profiles = draft.rosters[
    attackerSide
  ].profiles.filter((p) => p.id !== attackerProf.id);
  if (draft.activeActivation?.unitId === attackerProf.id) {
    draft.activeActivation = null;
  }
  if (draft.scenarioState) {
    draft.scenarioState.startingMoraleCount[attackerSide] = Math.max(
      0,
      (draft.scenarioState.startingMoraleCount[attackerSide] ?? 1) - 1
    );
  }
  return true;
}

/* ============================================================================
 * Shared Unit Profile Helpers
 * ========================================================================== */

export function findProfileInState(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

export function isProfileEliteInMatch(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile
): boolean {
  const fid = resolveUnitEffectiveFactionId(state, ruleset.catalog, profile);
  const kws = resolveEffectiveUnitKeywords(state, ruleset.catalog, fid, profile);
  return kws.has("ELITE");
}

/* ============================================================================
 * Shared Objective Geometry, Multi-Tier Elevation & 1" Proximity Evaluators
 * ========================================================================== */

export function collectObjectiveGroups(
  state: MatchState
): ObjectiveTerrainGroup[] {
  const objIds: string[] = [];
  for (const m of state.scenarioMarkers) {
    if (m.kind === "objective" && !objIds.includes(m.id)) {
      objIds.push(m.id);
    }
  }
  for (const t of state.terrain) {
    if (t.objectiveId && !objIds.includes(t.objectiveId)) {
      objIds.push(t.objectiveId);
    }
  }

  const out: ObjectiveTerrainGroup[] = [];
  for (const objId of objIds) {
    const marker = state.scenarioMarkers.find((m) => m.id === objId);
    let pieces = state.terrain.filter((t) => t.objectiveId === objId);
    if (pieces.length === 0 && marker) {
      const covering = state.terrain.find(
        (t) =>
          t.points.length >= 3 &&
          distance2D(
            { x: marker.x, y: marker.y },
            computeTerrainPiecesCentroid([t])
          ) < 4.5
      );
      if (covering) {
        pieces = covering.compoundId
          ? state.terrain.filter((t) => t.compoundId === covering.compoundId)
          : [covering];
      }
    }

    const center: Point2D =
      pieces.length > 0
        ? computeTerrainPiecesCentroid(pieces)
        : marker
        ? { x: marker.x, y: marker.y }
        : { x: state.board.width * 0.5, y: state.board.height * 0.5 };

    let maxVertexDist = 3.2;
    let radiusInches = 3.2;
    let maxTopZ = marker?.z ?? 0;
    if (pieces.length > 0) {
      let maxD = 2.5;
      let peakStandableZ = Number.NEGATIVE_INFINITY;
      let peakFallbackZ = Number.NEGATIVE_INFINITY;
      for (const p of pieces) {
        const isStandableSurface =
          !p.tags.includes("impassable") &&
          !p.tags.includes("non_standable") &&
          p.partRole !== "wall" &&
          p.partRole !== "cover" &&
          p.partRole !== "window" &&
          p.partRole !== "doorway";
        if (isStandableSurface && p.floorZ > peakStandableZ) {
          peakStandableZ = p.floorZ;
        }
        const tz = Math.max(p.floorZ, p.blockingZ);
        if (tz > peakFallbackZ) peakFallbackZ = tz;
        for (const pt of p.points) {
          const d = distance2D(center, pt);
          if (d > maxD) maxD = d;
        }
      }
      maxVertexDist = maxD;
      radiusInches = Number((maxD * 0.85).toFixed(2));
      const resolvedPeakZ = Number.isFinite(peakStandableZ)
        ? peakStandableZ
        : peakFallbackZ;
      maxTopZ = Number.isFinite(resolvedPeakZ)
        ? Number(resolvedPeakZ.toFixed(2))
        : 0;
    }

    const groupKey =
      pieces[0]?.objectiveId ?? pieces[0]?.compoundId ?? pieces[0]?.id ?? objId;
    const footprintPolygons =
      pieces.length > 0
        ? extractUnifiedTerrainOutlinePolygons(groupKey, pieces)
        : [];

    out.push({
      objectiveId: objId,
      label: marker?.label ?? pieces[0]?.compoundLabel ?? objId.toUpperCase(),
      center,
      radiusInches,
      maxVertexDist,
      maxTopZ,
      pieces,
      footprintPolygons,
    });
  }

  return out;
}

export function isUnitPoseOnOrInObjective(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  unitZ: number,
  group: ObjectiveTerrainGroup
): boolean {
  if (group.pieces.length === 0) {
    return distance2D(footprint.center, group.center) <= 1.25;
  }
  const groupKey =
    group.pieces[0].objectiveId ??
    group.pieces[0].compoundId ??
    group.pieces[0].id;
  return isBaseOnOrInUnifiedTerrain(
    footprint,
    unitZ,
    groupKey,
    group.pieces,
    0.5
  );
}

/**
 * Shortest 2D distance from a model's circular/oval base rim to any polygon
 * belonging to an Objective terrain group (returns `0` if overlapping/inside).
 */
export function measureBaseRimDistanceToObjective2D(
  footprint: { center: Point2D; rot: number; base: BaseShape },
  group: ObjectiveTerrainGroup
): number {
  const polys =
    group.pieces.length > 0
      ? group.pieces.filter((p) => p.points.length >= 3).map((p) => p.points)
      : [];

  if (polys.length === 0) {
    const perim = sampleBasePerimeter(
      footprint.center,
      footprint.rot,
      footprint.base,
      32
    );
    let minD = distance2D(footprint.center, group.center);
    for (const pt of perim) {
      const d = distance2D(pt, group.center);
      if (d < minD) minD = d;
    }
    return minD;
  }

  for (const poly of polys) {
    if (
      pointInPolygon(footprint.center, poly) ||
      areBaseAndPolygonOverlapping2D(footprint, poly, 0)
    ) {
      return 0;
    }
  }

  const perim = sampleBasePerimeter(
    footprint.center,
    footprint.rot,
    footprint.base,
    32
  );
  let best = Number.POSITIVE_INFINITY;
  for (const poly of polys) {
    for (const pt of perim) {
      const d = distanceToPolygonEdges(pt, poly);
      if (d < best) best = d;
    }
    // Also check polygon vertices to base rim for sharp corners
    for (const v of poly) {
      for (const pt of perim) {
        const d = distance2D(v, pt);
        if (d < best) best = d;
      }
    }
  }
  return Number.isFinite(best) ? best : 999;
}

export function isUnitWithin1InchOfObjective(
  profile: UnitProfile,
  uState: Pick<UnitState, "x" | "y" | "z" | "rot">,
  group: ObjectiveTerrainGroup
): boolean {
  const fp = {
    center: { x: uState.x, y: uState.y },
    rot: uState.rot,
    base: profile.base,
  };
  if (isUnitPoseOnOrInObjective(fp, uState.z, group)) return true;
  return measureBaseRimDistanceToObjective2D(fp, group) <= 1.0 + 1e-4;
}

export function findObjectiveContainingUnitPose(
  state: MatchState,
  profile: UnitProfile,
  uState: Pick<UnitState, "x" | "y" | "z" | "rot">
): ObjectiveTerrainGroup | null {
  const groups = collectObjectiveGroups(state);
  const fp = {
    center: { x: uState.x, y: uState.y },
    rot: uState.rot,
    base: profile.base,
  };
  for (const g of groups) {
    if (isUnitPoseOnOrInObjective(fp, uState.z, g)) {
      return g;
    }
  }
  return null;
}

export function evaluateStandardObjectives(
  state: MatchState,
  ruleset: RulesetConstants,
  opts?: {
    vpPerControlled?: number;
    useHighestZOverride?: boolean;
  }
): EvaluatedObjectiveStatus[] {
  const vpValue = opts?.vpPerControlled ?? 2;
  const useHighestZ = Boolean(opts?.useHighestZOverride);
  const groups = collectObjectiveGroups(state);
  const out: EvaluatedObjectiveStatus[] = [];

  for (const g of groups) {
    const southUnitIds: string[] = [];
    const northUnitIds: string[] = [];
    let southMaxZ = Number.NEGATIVE_INFINITY;
    let northMaxZ = Number.NEGATIVE_INFINITY;

    const cullRadius = g.maxVertexDist + 2.0;
    for (const side of ["south", "north"] as const) {
      for (const prof of state.rosters[side].profiles) {
        const u = state.units[prof.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
        if (distance2D({ x: u.x, y: u.y }, g.center) > cullRadius) continue;
        const onObj = isUnitPoseOnOrInObjective(
          { center: { x: u.x, y: u.y }, rot: u.rot, base: prof.base },
          u.z,
          g
        );
        if (onObj) {
          if (side === "south") {
            southUnitIds.push(prof.id);
            if (u.z > southMaxZ) southMaxZ = u.z;
          } else {
            northUnitIds.push(prof.id);
            if (u.z > northMaxZ) northMaxZ = u.z;
          }
        }
      }
    }

    let controlledBy: EvaluatedObjectiveStatus["controlledBy"] = "neutral";
    if (southUnitIds.length > 0 && northUnitIds.length === 0) {
      controlledBy = "south";
    } else if (northUnitIds.length > 0 && southUnitIds.length === 0) {
      controlledBy = "north";
    } else if (southUnitIds.length > 0 && northUnitIds.length > 0) {
      if (useHighestZ && southMaxZ > northMaxZ + 0.05) {
        controlledBy = "south";
      } else if (useHighestZ && northMaxZ > southMaxZ + 0.05) {
        controlledBy = "north";
      } else if (southUnitIds.length > northUnitIds.length) {
        controlledBy = "south";
      } else if (northUnitIds.length > southUnitIds.length) {
        controlledBy = "north";
      } else {
        controlledBy = "contested";
      }
    }

    out.push({
      objectiveId: g.objectiveId,
      label: g.label,
      center: g.center,
      radiusInches: g.radiusInches,
      footprintPolygons: g.footprintPolygons,
      southUnitIds,
      northUnitIds,
      controlledBy,
      vpValue,
      maxTopZ: g.maxTopZ,
    });
  }

  return out;
}

export function isUnitOnDifficultOrDangerousTerrain(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  uState: Pick<UnitState, "x" | "y" | "z" | "rot">
): boolean {
  const fp = {
    center: { x: uState.x, y: uState.y },
    rot: uState.rot,
    base: profile.base,
  };
  const dangerousTag = ruleset.movement.dangerousTag ?? "dangerous";
  if (doesFootprintTouchDangerousTerrain(fp, state.terrain, dangerousTag)) {
    return true;
  }
  const difficultTag = ruleset.movement.difficultTag || "difficult";
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const freeStep = ruleset.movement.freeStepUpMaxInches ?? 1.0;
  const minOverlap = ruleset.movement.areaTerrainMinOverlapRatio ?? 0.5;
  return state.terrain.some(
    (piece) =>
      piece.points.length >= 3 &&
      !piece.tags.includes(impassableTag) &&
      (piece.tags.includes(difficultTag) || piece.tags.includes(dangerousTag)) &&
      Math.abs(piece.floorZ - uState.z) <= freeStep + 0.25 &&
      (isBaseInAreaTerrain(fp, piece.points, minOverlap) ||
        pointInPolygon(fp.center, piece.points))
  );
}

export function isUnitInEnemyDeploymentZone(
  state: MatchState,
  profile: UnitProfile,
  uState: Pick<UnitState, "x" | "y" | "z" | "rot">
): boolean {
  const enemyDz = state.deploymentZones.find(
    (d) => d.side === oppositeSide(profile.side)
  );
  if (!enemyDz || enemyDz.points.length < 3) return false;
  const fp = {
    center: { x: uState.x, y: uState.y },
    rot: uState.rot,
    base: profile.base,
  };
  return (
    pointInPolygon(fp.center, enemyDz.points) ||
    isBaseInAreaTerrain(fp, enemyDz.points, 0.5)
  );
}

/* ============================================================================
 * Shared Unit Deployment Classifier, Initiative & Morale Adapters
 * ========================================================================== */

function resolveUnitAutoAmmunitionBindings(
  ruleset: RulesetConstants,
  profile: UnitProfile,
  preferred?: Record<string, string>
): Record<string, string> {
  const { catalog } = ruleset;
  const catModel = resolveCatalogModel(catalog, profile.modelId);
  const allEquipIds: string[] = [];
  for (const eqRef of profile.loadout?.equipment ?? []) {
    const res = resolveCatalogEquipmentByIdOrName(
      catalog,
      eqRef.id,
      eqRef.name
    );
    const id = (res?.id ?? eqRef.id).toLowerCase();
    const cnt = Math.max(1, Math.round(eqRef.count ?? 1));
    for (let c = 0; c < cnt; c++) {
      allEquipIds.push(id);
    }
  }
  for (const innId of catModel?.innateEquipment ?? []) {
    if (!allEquipIds.includes(innId.toLowerCase())) {
      allEquipIds.push(innId.toLowerCase());
    }
  }

  const ammoItems = allEquipIds.filter(
    (id) => resolveAmmunitionConferredKeyword(catalog, id) !== null
  );
  if (ammoItems.length === 0) return {};

  const candidateWeapons = Array.from(
    new Set(
      allEquipIds.filter(
        (id) => resolveAmmunitionConferredKeyword(catalog, id) === null
      )
    )
  );

  const bound: Record<string, string> = {};
  const usedWeapons = new Set<string>();

  for (const ammoId of ammoItems) {
    let chosenWeapon: string | null = null;
    if (preferred) {
      for (const [wKey, aVal] of Object.entries(preferred)) {
        const wClean = wKey.toLowerCase().split("#")[0];
        if (
          aVal.toLowerCase() === ammoId &&
          !usedWeapons.has(wClean) &&
          candidateWeapons.includes(wClean) &&
          isWeaponEligibleForAmmunition(catalog, wClean, ammoId)
        ) {
          chosenWeapon = wClean;
          break;
        }
      }
    }
    if (!chosenWeapon) {
      for (const wId of candidateWeapons) {
        if (usedWeapons.has(wId)) continue;
        if (isWeaponEligibleForAmmunition(catalog, wId, ammoId)) {
          chosenWeapon = wId;
          break;
        }
      }
    }
    if (chosenWeapon) {
      bound[chosenWeapon] = ammoId;
      usedWeapons.add(chosenWeapon);
    }
  }
  return bound;
}

export function classifyUnitForDeployment(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  opts?: {
    preferredAmmoBindings?: Record<string, string>;
    useMartyrdomPills?: boolean;
  }
): ClassifiedDeploymentUnit {
  const { catalog } = ruleset;
  const effFid = resolveUnitEffectiveFactionId(state, catalog, profile);
  const tokens = collectUnitTraitTokens(profile, catalog, effFid ?? undefined);
  const effKws = resolveEffectiveUnitKeywords(state, catalog, effFid, profile);
  const baseArchetype = resolveBaseArchetypeModelId(catalog, profile);

  const isInsomniac =
    tokens.ids.has("in_insomniac") || tokens.names.has("insomniac");
  const isInfiltrator =
    !isInsomniac &&
    (effKws.has("INFILTRATOR") ||
      tokens.ids.has("ab_forwardpositions") ||
      tokens.names.has("forward positions"));
  const isParanoid =
    tokens.ids.has("in_paranoid") || tokens.names.has("paranoid");
  const isShellShocked =
    tokens.ids.has("in_shellshocked") ||
    tokens.names.has("shell shocked") ||
    tokens.names.has("shell-shocked");

  const isCompanionSubUnit =
    baseArchetype === "md_trenchcompanion" ||
    (profile.modelId ?? "").toLowerCase() === "md_trenchcompanion";

  const isNotOfThisEarth =
    tokens.ids.has("sk_notofthisearth") ||
    tokens.ids.has("ab_notofthisearth") ||
    tokens.names.has("not of this earth");

  const moraleWeight = isCompanionSubUnit ? 0 : isNotOfThisEarth ? 2 : 1;

  const seedDugInOnOpen =
    tokens.ids.has("eq_shovel") ||
    tokens.ids.has("eq_maridshovel") ||
    tokens.ids.has("eq_engineerbodyarmourandashovelthathastheinnatekeyword") ||
    tokens.names.has("shovel") ||
    tokens.names.has("marid shovel");

  const seedDownOnDeploy =
    tokens.ids.has("eq_cruelhelmet") || tokens.names.has("cruel helmet");

  const hasMartyrdomPillsItem =
    tokens.ids.has("eq_martyrdompills") || tokens.names.has("martyrdom pills");
  const activatesMartyrdomPills =
    hasMartyrdomPillsItem &&
    (opts?.useMartyrdomPills ?? true) &&
    unitIsEligibleForMartyrdomPills(profile, ruleset.catalog);

  const boundAmmunitionMap = resolveUnitAutoAmmunitionBindings(
    ruleset,
    profile,
    opts?.preferredAmmoBindings
  );

  const spawnsDeployableTerrain: ClassifiedDeploymentUnit["spawnsDeployableTerrain"] =
    [];
  if (tokens.ids.has("eq_fieldshrine") || tokens.names.has("field shrine")) {
    spawnsDeployableTerrain.push({
      kind: "field_shrine",
      label: "Field Shrine",
      diameterMm: 40,
      blockingZ: 1.0,
      tags: ["impassable", "blocking", "cover", "field_shrine"],
    });
  }
  if (
    tokens.ids.has("eq_altaroftorment") ||
    tokens.names.has("altar of torment")
  ) {
    spawnsDeployableTerrain.push({
      kind: "altar_of_torment",
      label: "Altar of Torment",
      diameterMm: 60,
      blockingZ: 1.5,
      tags: ["impassable", "blocking", "cover", "altar_of_torment"],
    });
  }

  const initialMarkers = extractInitialKeywordMarkers([...effKws], ruleset);

  return {
    isInfiltrator,
    isInsomniac,
    isParanoid,
    isShellShocked,
    isCompanionSubUnit,
    countsTowardDeploymentForceCount: true,
    moraleWeight,
    seedDugInOnOpen,
    seedDownOnDeploy,
    activatesMartyrdomPills,
    boundAmmunitionMap,
    spawnsDeployableTerrain,
    initialMarkers,
  };
}

export function findPairedCompanionToCoDeploy(
  state: MatchState,
  ruleset: RulesetConstants,
  handlerProfile: UnitProfile
): UnitProfile | null {
  const side = handlerProfile.side;
  const handlerTokens = collectUnitTraitTokens(
    handlerProfile,
    ruleset.catalog,
    state.rosters[side].faction
  );
  const handlerIsCompanion =
    resolveBaseArchetypeModelId(ruleset.catalog, handlerProfile) ===
    "md_trenchcompanion";
  if (handlerIsCompanion) return null;

  const undeployedDogs = state.rosters[side].profiles.filter(
    (p) =>
      !state.units[p.id] &&
      p.id !== handlerProfile.id &&
      resolveBaseArchetypeModelId(ruleset.catalog, p) === "md_trenchcompanion"
  );
  if (undeployedDogs.length === 0) return null;

  if (
    handlerTokens.ids.has("eq_trenchcompanion") ||
    handlerTokens.names.has("trench companion") ||
    (handlerProfile.keywords.includes("FIRETEAM") &&
      undeployedDogs.some((d) => d.keywords.includes("FIRETEAM")))
  ) {
    return (
      undeployedDogs.find((d) => d.keywords.includes("FIRETEAM")) ??
      undeployedDogs[0]
    );
  }

  const effFid = resolveUnitEffectiveFactionId(
    state,
    ruleset.catalog,
    handlerProfile
  );
  const effKws = resolveEffectiveUnitKeywords(
    state,
    ruleset.catalog,
    effFid,
    handlerProfile
  );
  const remainingOtherStd = state.rosters[handlerProfile.side].profiles.filter(
    (p) => {
      if (p.id === handlerProfile.id || state.units[p.id]) return false;
      const c = classifyUnitForDeployment(state, ruleset, p);
      return !c.isInfiltrator && !c.isCompanionSubUnit;
    }
  );
  if (effKws.has("LEADER") || remainingOtherStd.length === 0) {
    return undeployedDogs[0];
  }
  return null;
}

export function checkPointIsOpenTerrainForDugIn(
  state: MatchState,
  ruleset: RulesetConstants,
  profile: UnitProfile,
  center: Point2D,
  rot: number,
  z: number
): boolean {
  const minOverlap = ruleset.movement.areaTerrainMinOverlapRatio ?? 0.5;
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const difficultTag = ruleset.movement.difficultTag || "difficult";
  const dangerousTag = ruleset.movement.dangerousTag || "dangerous";
  const freeStep = ruleset.movement.freeStepUpMaxInches;
  const footprint = { center, rot, base: profile.base };

  const inNonOpenTerrain = state.terrain.some(
    (piece) =>
      !piece.tags.includes(impassableTag) &&
      Math.abs(piece.floorZ - z) <= freeStep + 1e-4 &&
      (piece.tags.includes(difficultTag) || piece.tags.includes(dangerousTag)) &&
      isBaseInAreaTerrain(footprint, piece.points, minOverlap)
  );
  return !inNonOpenTerrain;
}

export function countStandingForInitiative(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): { count: number; excludedUnitIds: string[] } {
  const roster = state.rosters[side];
  let count = 0;
  const excludedUnitIds: string[] = [];

  for (const p of roster.profiles) {
    const u = state.units[p.id];
    if (!u) continue;
    if (isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    if (u.flags.includes("down")) continue;

    const tokens = collectUnitTraitTokens(p, ruleset.catalog, roster.faction);
    if (
      tokens.ids.has("sk_notofthisearth") ||
      tokens.ids.has("ab_notofthisearth") ||
      tokens.names.has("not of this earth")
    ) {
      excludedUnitIds.push(p.id);
      continue;
    }
    count += 1;
  }

  return { count, excludedUnitIds };
}

export function canSideUseMorpheanMind(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side
): boolean {
  const roster = state.rosters[side];
  if (
    roster.faction ===
    "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
  ) {
    return true;
  }
  return detectSideDeadlySin(state, ruleset, side) === "sloth";
}

export function evaluateScenarioMorale(
  state: MatchState,
  ruleset: RulesetConstants,
  side: Side,
  moraleEnabled = true
): ScenarioMoraleSideInfo {
  const ev = evaluateSideMoraleStatus(state, ruleset, side);
  return {
    side,
    rosterName: ev.rosterName,
    startingMoraleCount: ev.startingMoraleCount,
    shrineCount: ev.shrineCount,
    shrineStandingBonus: ev.shrineStandingBonus,
    effectiveTotal: ev.effectiveTotal,
    downWeight: ev.downCount,
    ooaWeight: ev.ooaCount,
    casualtiesWeight: ev.casualties,
    threshold: ev.threshold,
    thresholdMet: moraleEnabled ? ev.thresholdMet : false,
    shaken: moraleEnabled ? ev.shaken : false,
    fled: moraleEnabled ? ev.fled : false,
    hasProudDefiance: ev.hasProudDefiance,
    hasGreatBanner: ev.hasGreatBanner,
    hasStandingLeader: ev.hasStandingLeader,
    requiresMoraleCheck: moraleEnabled ? ev.requiresMoraleCheck : false,
    diceMod: ev.suggestedDiceMod,
    modifierBadges: moraleEnabled ? ev.modifierBadges : ["To the Death!"],
  };
}

export function buildSharedDescriptorMethods(opts: {
  moraleEnabled: boolean;
  evaluateInfiltratorCandidate: NonNullable<
    ScenarioDescriptor["evaluateInfiltratorCandidate"]
  >;
  getSpecialInfiltratorConstraints: NonNullable<
    ScenarioDescriptor["getSpecialInfiltratorConstraints"]
  >;
}): Pick<
  ScenarioDescriptor,
  | "classifyDeploymentUnit"
  | "findPairedCompanionToCoDeploy"
  | "isPointOnOpenTerrainForDugIn"
  | "getSpecialInfiltratorConstraints"
  | "evaluateInfiltratorCandidate"
  | "countStandingForInitiative"
  | "canSideUseMorpheanMind"
  | "collectStartOfTurnTasks"
  | "evaluateMorale"
> {
  return {
    classifyDeploymentUnit: (state, ruleset, profile, deployOpts) =>
      classifyUnitForDeployment(state, ruleset, profile, deployOpts),
    findPairedCompanionToCoDeploy: (state, ruleset, handlerProfile) =>
      findPairedCompanionToCoDeploy(state, ruleset, handlerProfile),
    isPointOnOpenTerrainForDugIn: (state, ruleset, profile, center, rot, z) =>
      checkPointIsOpenTerrainForDugIn(state, ruleset, profile, center, rot, z),
    getSpecialInfiltratorConstraints: opts.getSpecialInfiltratorConstraints,
    evaluateInfiltratorCandidate: opts.evaluateInfiltratorCandidate,
    countStandingForInitiative: (state, ruleset, side) =>
      countStandingForInitiative(state, ruleset, side),
    canSideUseMorpheanMind: (state, ruleset, side) =>
      canSideUseMorpheanMind(state, ruleset, side),
    collectStartOfTurnTasks: () => [],
    evaluateMorale: (state, ruleset, side) =>
      evaluateScenarioMorale(state, ruleset, side, opts.moraleEnabled),
  };
}
