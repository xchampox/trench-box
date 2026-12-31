import {
  baseSupportRadiusInWorldDir,
  distance2D,
  getEffectiveSilhouetteHeight,
  isBaseInAreaTerrain,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  polygonCentroid,
  roundCoord,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  isBaseWhollyWithinZone,
  nextDeterministicMatchRng,
  oppositeSide,
  resolveSafeLedgeOrDisplacementLanding,
  type ScenarioEndOfGameBonusResult,
  type ScenarioTurnEndScoringResult,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  CombatLogEntry,
  DeploymentZone,
  GloriousDeedDef,
  MatchState,
  Point2D,
  RulesetConstants,
  ScenarioBoardMarker,
  ScenarioTerrainBadge,
  ScenarioUnitCounter,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../../../engine/types";
import { registerForcedDisplacementPostHook } from "../combat/forcedDisplacement";
import { formatDiceRollBreakdown } from "../diceToastFormat";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import { unitHasEireBerserker } from "../factions/newAntiochPassives";
import {
  unitHasActiveSacrificialLamb,
  unitHasPilgrimBloodMarkerImmunity,
} from "../factions/trenchPilgrimsPassives";
import { v1_0Ruleset } from "../index";
import { executeV1VolatileReactionInjury } from "../stuntRules";
import {
  appendEnvyPettyNobleIfEligible,
  applyLawOfHellIfTriggered,
  buildSharedDescriptorMethods,
  checkEnvyPettyNoble,
  claimGloriousDeedOnce,
  findProfileInState,
  getScenarioCustomData,
  readScenarioCustomData,
  recordSpecialInfiltratorUnit,
} from "./deeds";
import {
  buildSpecialInfiltratorConstraints,
  evaluateInfiltratorDeployment,
  measureBaseRimDistanceToPolygon2D,
} from "./infiltratorDeployment";
import type {
  FromBelowGroundDrop,
  FromBelowRuntimeData,
  RegisteredScenarioDescriptor,
} from "./types";

/* ============================================================================
 * Scenario VIII: From Below (v1.1 Digital Rulebook pp. 91–92)
 * ========================================================================== */

export const FROM_BELOW_PIT_INITIAL_SAMPLES = 6;
export const SCENARIO_CONTACT_TOLERANCE_INCHES = 0.25;
export const FROM_BELOW_PIT_CONTACT_TOLERANCE_INCHES =
  SCENARIO_CONTACT_TOLERANCE_INCHES;
export const FROM_BELOW_BASE_CONTACT_TOLERANCE_INCHES =
  SCENARIO_CONTACT_TOLERANCE_INCHES;
export const FROM_BELOW_DZ_EDGE_CONTACT_TOLERANCE_INCHES =
  SCENARIO_CONTACT_TOLERANCE_INCHES;
export const FROM_BELOW_GROUND_DROP_RADIUS_INCHES = 0.5;
export const FROM_BELOW_GROUND_DROP_MERGE_DIST_INCHES = 0.6;
export const FROM_BELOW_INFILTRATOR_PIT_BUFFER_INCHES = 6.0;

export const FROM_BELOW_BASE_DEEDS: readonly GloriousDeedDef[] = [
  {
    id: "gd_forscience",
    name: "For Science",
    vp: 1,
    summary:
      "A single friendly model cumulatively secures at least 3 Ichor Sample Markers across the game.",
  },
  {
    id: "gd_ichorfrenzy",
    name: "Ichor Frenzy",
    vp: 1,
    summary:
      "A friendly model secures at least 1 Ichor Sample Marker while wholly within the enemy Deployment Zone.",
  },
  {
    id: "gd_sadisticwretch",
    name: "Sadistic Wretch",
    vp: 1,
    summary:
      "A friendly model causes an enemy model to be taken Out of Action by forcing it to move into a non-empty Ichor Pit.",
  },
  {
    id: "gd_splashback",
    name: "Splash Back",
    vp: 1,
    summary:
      "A friendly model that started its Activation inside an Ichor Pit (>50% base overlap) directly takes an enemy model Out of Action with a Melee Attack.",
  },
  {
    id: "gd_vialthief",
    name: "Vial Thief",
    vp: 1,
    summary:
      "A friendly model completes Steal Samples ACTION from a Down enemy and later secures at least 1 of those stolen samples via Secure Samples ACTION.",
  },
  {
    id: "gd_victoryordeath",
    name: "Victory or Death",
    vp: 0,
    summary:
      "Campaign end-of-game Deed (0 VP): Win the game.",
  },
];

export function resolveFromBelowDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  return appendEnvyPettyNobleIfEligible(FROM_BELOW_BASE_DEEDS, state, ruleset);
}

/* ============================================================================
 * Runtime Data & Rules-Agnostic Presentation Sync (Undo-Safe)
 * ========================================================================== */

export function isFromBelowMatch(state: MatchState): boolean {
  return Boolean(
    state.scenarioState && state.matchConfig?.scenarioId === "from_below"
  );
}

export function listIchorPitPieces(state: MatchState): TerrainPiece[] {
  return state.terrain.filter(
    (t) => t.points.length >= 3 && t.tags.includes("ichor_pit")
  );
}

export function readFromBelowData(
  state: MatchState
): FromBelowRuntimeData | null {
  if (!state.scenarioState) return null;
  const cd = readScenarioCustomData(state);
  return cd.fromBelow ?? null;
}

export function ensureFromBelowData(draft: MatchState): FromBelowRuntimeData {
  const cd = getScenarioCustomData(draft);
  if (!cd.fromBelow) {
    const pitSamplesByTerrainId: Record<string, number> = {};
    for (const pit of listIchorPitPieces(draft)) {
      pitSamplesByTerrainId[pit.id] = FROM_BELOW_PIT_INITIAL_SAMPLES;
    }
    cd.fromBelow = {
      pitSamplesByTerrainId,
      carriedSamplesByUnitId: {},
      stolenCarriedByUnitId: {},
      groundDrops: [],
      securedSamples: { south: 0, north: 0 },
      cumulativeSecuredByUnitId: {},
      activationStartedInsidePitUnitId: null,
      volatileInvocationSeq: 0,
      nextDropSeq: 1,
    };
  } else {
    // Ensure any newly present ichor_pit piece has an initialized counter
    for (const pit of listIchorPitPieces(draft)) {
      if (typeof cd.fromBelow.pitSamplesByTerrainId[pit.id] !== "number") {
        cd.fromBelow.pitSamplesByTerrainId[pit.id] =
          FROM_BELOW_PIT_INITIAL_SAMPLES;
      }
    }
  }
  return cd.fromBelow;
}

export function getUnitCarriedIchorSamples(
  state: MatchState,
  unitId: string
): number {
  const fb = readFromBelowData(state);
  return Math.max(0, Math.round(fb?.carriedSamplesByUnitId[unitId] ?? 0));
}

/**
 * Projects `FromBelowRuntimeData` into the rules-agnostic presentation fields on
 * `draft.scenarioState` (`terrainBadges`, `scenarioMarkers`, `unitScenarioCounters`)
 * so canvas rendering and `Ctrl+Z` Undo/Redo stay 100% deterministic.
 */
export function syncFromBelowVisuals(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): void {
  const sc = draft.scenarioState;
  if (!sc || draft.matchConfig?.scenarioId !== "from_below") return;
  const fb = ensureFromBelowData(draft);

  const terrainBadges: Record<string, ScenarioTerrainBadge> = {};
  for (const pit of listIchorPitPieces(draft)) {
    const rem = Math.max(
      0,
      Math.round(
        fb.pitSamplesByTerrainId[pit.id] ?? FROM_BELOW_PIT_INITIAL_SAMPLES
      )
    );
    terrainBadges[pit.id] =
      rem > 0
        ? {
            label: `🧪 ${rem}/${FROM_BELOW_PIT_INITIAL_SAMPLES}`,
            sublabel: "VOLATILE",
            tone: rem <= 2 ? "crimson" : "amber",
          }
        : {
            label: `🧪 0/${FROM_BELOW_PIT_INITIAL_SAMPLES}`,
            sublabel: "DEPLETED",
            tone: "muted",
          };
  }
  sc.terrainBadges = terrainBadges;

  const boardMarkers: ScenarioBoardMarker[] = fb.groundDrops
    .filter((d) => d.count > 0)
    .map((d) => ({
      id: d.id,
      x: d.x,
      y: d.y,
      z: d.z,
      radiusInches: FROM_BELOW_GROUND_DROP_RADIUS_INCHES,
      label: d.count === 1 ? "🧪 Sample" : `🧪 ×${d.count}`,
      count: d.count,
      tone: "amber",
    }));
  sc.scenarioMarkers = boardMarkers;

  const unitCounters: Record<string, ScenarioUnitCounter> = {};
  for (const [uid, count] of Object.entries(fb.carriedSamplesByUnitId)) {
    if (count <= 0) continue;
    const u = draft.units[uid];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    unitCounters[uid] = {
      label: `🧪${count}`,
      count,
      tone: "amber",
    };
  }
  sc.unitScenarioCounters = unitCounters;
}

/* ============================================================================
 * Spatial Contact, Inside-Pit & DZ Rear Long-Edge Evaluators
 * ========================================================================== */

export function isPoseContactingIchorPit(
  profile: UnitProfile,
  pose: { x: number; y: number; z: number; rot: number },
  pit: TerrainPiece,
  tolerance = FROM_BELOW_PIT_CONTACT_TOLERANCE_INCHES
): boolean {
  if (pit.points.length < 3) return false;
  if (Math.abs(pose.z - pit.floorZ) > 1.0 + 1e-4) return false;
  const dist = measureBaseRimDistanceToPolygon2D(
    { center: { x: pose.x, y: pose.y }, rot: pose.rot, base: profile.base },
    pit.points
  );
  return dist <= tolerance + 1e-6;
}

export function findContactedIchorPits(
  state: MatchState,
  unitId: string,
  opts?: {
    nonEmptyOnly?: boolean;
    poseOverride?: { x: number; y: number; z: number; rot: number };
  }
): TerrainPiece[] {
  const prof = findProfileInState(state, unitId);
  const u = opts?.poseOverride ?? state.units[unitId];
  if (!prof || !u) return [];
  const fb = readFromBelowData(state);
  const out: TerrainPiece[] = [];
  for (const pit of listIchorPitPieces(state)) {
    if (opts?.nonEmptyOnly) {
      const rem = fb
        ? fb.pitSamplesByTerrainId[pit.id] ?? FROM_BELOW_PIT_INITIAL_SAMPLES
        : FROM_BELOW_PIT_INITIAL_SAMPLES;
      if (rem <= 0) continue;
    }
    if (isPoseContactingIchorPit(prof, u, pit)) {
      out.push(pit);
    }
  }
  return out;
}

/**
 * Rulebook p. 19 ("in" terrain = more than half of base within the boundary):
 * strictly distinct from mere external rim contact! Checks across ANY Ichor Pit
 * (`nonEmptyOnly: false`) for `Splash Back` (p. 92).
 */
export function isUnitInsideAnyIchorPit(
  state: MatchState,
  unitId: string,
  poseOverride?: { x: number; y: number; z: number; rot: number }
): boolean {
  const prof = findProfileInState(state, unitId);
  const u = poseOverride ?? state.units[unitId];
  if (!prof || !u) return false;
  const fp = {
    center: { x: u.x, y: u.y },
    rot: u.rot,
    base: prof.base,
  };
  for (const pit of listIchorPitPieces(state)) {
    if (Math.abs(u.z - pit.floorZ) > 1.0 + 1e-4) continue;
    if (isBaseInAreaTerrain(fp, pit.points, 0.5)) {
      return true;
    }
  }
  return false;
}

export function findContactedGroundDrops(
  state: MatchState,
  unitId: string,
  poseOverride?: { x: number; y: number; z: number; rot: number }
): FromBelowGroundDrop[] {
  const prof = findProfileInState(state, unitId);
  const u = poseOverride ?? state.units[unitId];
  const fb = readFromBelowData(state);
  if (!prof || !u || !fb) return [];
  const out: FromBelowGroundDrop[] = [];
  for (const drop of fb.groundDrops) {
    if (drop.count <= 0) continue;
    if (Math.abs(u.z - drop.z) > 1.0 + 1e-4) continue;
    const dx = drop.x - u.x;
    const dy = drop.y - u.y;
    const dist = Math.hypot(dx, dy);
    const dir =
      dist > 1e-6 ? { x: dx / dist, y: dy / dist } : { x: 1, y: 0 };
    const unitRadius = baseSupportRadiusInWorldDir(u.rot, prof.base, dir);
    if (
      dist <=
      unitRadius +
        FROM_BELOW_GROUND_DROP_RADIUS_INCHES +
        FROM_BELOW_PIT_CONTACT_TOLERANCE_INCHES +
        1e-6
    ) {
      out.push(drop);
    }
  }
  return out;
}

export function findBaseContactUnits(
  state: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  sideFilter: "friendly" | "enemy"
): Array<{ profile: UnitProfile; uState: UnitState; gap2D: number }> {
  const actorProf = findProfileInState(state, unitId);
  const actorU = state.units[unitId];
  if (!actorProf || !actorU) return [];
  const targetSide: Side =
    sideFilter === "friendly" ? actorProf.side : oppositeSide(actorProf.side);
  const out: Array<{ profile: UnitProfile; uState: UnitState; gap2D: number }> =
    [];
  for (const p of state.rosters[targetSide].profiles) {
    if (p.id === unitId) continue;
    const u = state.units[p.id];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
    if (Math.abs(actorU.z - u.z) > 1.0 + 1e-4) continue;
    const gap2D = measureBaseEdgeGap2D(
      { center: { x: actorU.x, y: actorU.y }, rot: actorU.rot, base: actorProf.base },
      { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base }
    ).gap2D;
    if (gap2D <= FROM_BELOW_BASE_CONTACT_TOLERANCE_INCHES + 1e-6) {
      out.push({ profile: p, uState: u, gap2D });
    }
  }
  out.sort((a, b) => a.gap2D - b.gap2D || a.profile.code.localeCompare(b.profile.code));
  return out;
}

export const findUnitsInBaseContact = findBaseContactUnits;

/**
 * Live move-preview contact cue for Scenario VIII (*From Below*):
 * returns a crisp amber ghost badge + pit-rim highlight whenever the dragged ghost pose
 * is within `0.25"` of a non-empty Ichor Pit, clearing immediately once `> 0.25"` away.
 */
export function evaluateFromBelowDragContactCue(
  state: MatchState,
  unitId: string,
  pose: { x: number; y: number; z: number; rot: number }
): {
  ghostBadge: { text: string; tone: "amber" };
  highlightTerrainIds: string[];
  highlightTone: "amber";
} | null {
  if (!isFromBelowMatch(state)) return null;
  const nonEmptyPits = findContactedIchorPits(state, unitId, {
    nonEmptyOnly: true,
    poseOverride: pose,
  });
  if (nonEmptyPits.length === 0) return null;
  return {
    ghostBadge: {
      text: "🧪 Pit Contact (Volatile)",
      tone: "amber",
    },
    highlightTerrainIds: nonEmptyPits.map((p) => p.id),
    highlightTone: "amber",
  };
}

/**
 * Checks whether a model's base is in contact with the **longest edge of the battlefield
 * in a Deployment Zone** (Rulebook p. 91):
 * - Dynamically inspects `state.deploymentZones` so both default (`south` at `y = 0`,
 *   `north` at `y = board.height`) and swapped DZs work seamlessly on `36"` and `48"` boards.
 * - Strictly REJECTS the short `4"` West/East side edges (`x = 0` or `x = board.width`)
 *   unless the base is ALSO touching the `y = 0` or `y = board.height` rear long edge!
 */
export function findTouchedDzRearLongEdge(
  state: MatchState,
  profile: UnitProfile,
  pose: { x: number; y: number; z: number; rot: number }
): { dz: DeploymentZone; edgeY: number; isEnemyDz: boolean } | null {
  const H = state.board.height;
  const tol = FROM_BELOW_DZ_EDGE_CONTACT_TOLERANCE_INCHES;
  const supX = baseSupportRadiusInWorldDir(pose.rot, profile.base, {
    x: 1,
    y: 0,
  });
  const supY = baseSupportRadiusInWorldDir(pose.rot, profile.base, {
    x: 0,
    y: 1,
  });

  for (const dz of state.deploymentZones) {
    if (dz.points.length < 3) continue;
    const xs = dz.points.map((p) => p.x);
    const ys = dz.points.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    const withinX =
      pose.x + supX >= minX - tol && pose.x - supX <= maxX + tol;
    if (!withinX) continue;

    // Long edge at y = 0 (South rear board edge by default)
    if (minY <= 0.05 && pose.y - supY <= tol + 1e-6 && pose.y <= maxY + supY + tol) {
      return {
        dz,
        edgeY: 0,
        isEnemyDz: dz.side !== profile.side,
      };
    }

    // Long edge at y = board.height (North rear board edge by default)
    if (
      maxY >= H - 0.05 &&
      H - (pose.y + supY) <= tol + 1e-6 &&
      pose.y >= minY - supY - tol
    ) {
      return {
        dz,
        edgeY: H,
        isEnemyDz: dz.side !== profile.side,
      };
    }
  }
  return null;
}

export function isUnitTouchingDzRearLongEdge(
  state: MatchState,
  unitId: string,
  poseOverride?: { x: number; y: number; z: number; rot: number }
): boolean {
  const prof = findProfileInState(state, unitId);
  const u = poseOverride ?? state.units[unitId];
  if (!prof || !u) return false;
  return findTouchedDzRearLongEdge(state, prof, u) !== null;
}

export function isUnitWhollyWithinEnemyDzForIchorFrenzy(
  state: MatchState,
  profile: UnitProfile,
  pose: { x: number; y: number; rot: number }
): boolean {
  const enemyDz = state.deploymentZones.find(
    (d) => d.side === oppositeSide(profile.side)
  );
  if (!enemyDz || enemyDz.points.length < 3) return false;
  return isBaseWhollyWithinZone(
    { center: { x: pose.x, y: pose.y }, rot: pose.rot, base: profile.base },
    enemyDz,
    state.board
  );
}

/* ============================================================================
 * Volatile Reaction — Per-Invocation Action Blood & Environmental Injury Rolls
 * ========================================================================== */

function placeVolatileBloodMarkerOnUnit(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): boolean {
  const u = draft.units[unitId];
  const prof = findProfileInState(draft, unitId);
  if (!u || !prof || isUnitNonBlocking(u, ruleset.statusFlags)) return false;

  if (
    unitHasEireBerserker(prof, ruleset.catalog) ||
    unitHasPilgrimBloodMarkerImmunity(prof, ruleset.catalog)
  ) {
    return false;
  }
  if (unitHasActiveSacrificialLamb(prof, u, ruleset.catalog)) {
    if (!u.flags.includes("sacrificial_lamb_spent")) {
      u.flags.push("sacrificial_lamb_spent");
    }
    return false;
  }

  const maxBlood =
    ruleset.markerTypes.find((m) => m.id === "blood")?.max ?? 6;
  const cur = u.markers.blood ?? 0;
  if (cur >= maxBlood) return false;
  u.markers.blood = Math.min(maxBlood, cur + 1);
  return true;
}

/**
 * Allocates a fresh per-invocation Volatile Reaction key for a top-level ACTION
 * (Micro-Guardrail #2: distinct invocations of legal 2nd Shoot / Cast Spell ACTIONs
 * each get their own key, while multi-swing/sub-attack continuations reuse the same key).
 */
export function nextVolatileActionInvocationKey(
  draft: MatchState,
  actionKind: string
): string {
  const fb = ensureFromBelowData(draft);
  const seq = (fb.volatileInvocationSeq ?? 0) + 1;
  fb.volatileInvocationSeq = seq;
  return `${actionKind}#${seq}`;
}

/**
 * Checks at ACTION start/declaration whether the acting model is in contact with
 * any non-empty Ichor Pit (`samplesRemaining >= 1`). If so, arms `volatile_armed:<key>`
 * on `draft.activeActivation.appliedTriggers` (or returns `true` for immediate use).
 */
export function armVolatileReactionForAction(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  actionKey: string
): boolean {
  if (!isFromBelowMatch(draft)) return false;
  const u = draft.units[unitId];
  if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) return false;

  const act =
    draft.activeActivation?.unitId === unitId ? draft.activeActivation : null;
  const doneToken = `volatile_done:${actionKey}`;
  const armedToken = `volatile_armed:${actionKey}`;
  if (act?.appliedTriggers.includes(doneToken)) return false;
  if (act?.appliedTriggers.includes(armedToken)) return true;

  const nonEmptyPits = findContactedIchorPits(draft, unitId, {
    nonEmptyOnly: true,
  });
  if (nonEmptyPits.length === 0) return false;

  if (act && !act.appliedTriggers.includes(armedToken)) {
    act.appliedTriggers.push(armedToken);
  }
  return true;
}

/**
 * Resolves an armed Volatile Reaction ACTION trigger immediately after that ACTION
 * finishes resolving: places +1 BLOOD MARKER on the acting model if still alive.
 */
export function resolveArmedVolatileReactionBlood(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  actionKey: string,
  forceArmed = false
): { applied: boolean; note: string | null } {
  if (!isFromBelowMatch(draft)) return { applied: false, note: null };
  const act =
    draft.activeActivation?.unitId === unitId ? draft.activeActivation : null;
  const armedToken = `volatile_armed:${actionKey}`;
  const doneToken = `volatile_done:${actionKey}`;

  if (act?.appliedTriggers.includes(doneToken)) {
    return { applied: false, note: null };
  }
  const wasArmed = forceArmed || Boolean(act?.appliedTriggers.includes(armedToken));
  if (!wasArmed) return { applied: false, note: null };

  if (act) {
    act.appliedTriggers = act.appliedTriggers.filter((t) => t !== armedToken);
    if (!act.appliedTriggers.includes(doneToken)) {
      act.appliedTriggers.push(doneToken);
    }
  }

  const u = draft.units[unitId];
  const prof = findProfileInState(draft, unitId);
  if (!u || !prof || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { applied: false, note: null };
  }

  const placed = placeVolatileBloodMarkerOnUnit(draft, ruleset, unitId);
  return {
    applied: placed,
    note: placed
      ? `🧪 Volatile Reaction: +1 Blood on [${prof.code}]`
      : `🧪 Volatile Reaction triggered on [${prof.code}] (Blood capped/ignored)`,
  };
}

/**
 * Micro-Guardrail #2: Flushes ALL still-armed `volatile_armed:*` ACTION triggers
 * BEFORE `finishActiveActivation` / `onActivationEnded` runs on early-ending ACTIONs
 * (`FUMBLE` / self-`Down`, `RELOAD`, failed Risky rolls, 0"-move Dash).
 */
export function flushAllArmedVolatileReactionBlood(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string
): string[] {
  if (!isFromBelowMatch(draft)) return [];
  const act =
    draft.activeActivation?.unitId === unitId ? draft.activeActivation : null;
  if (!act) return [];

  const armedKeys = act.appliedTriggers
    .filter((t) => t.startsWith("volatile_armed:"))
    .map((t) => t.slice("volatile_armed:".length));
  const notes: string[] = [];
  for (const key of armedKeys) {
    const res = resolveArmedVolatileReactionBlood(draft, ruleset, unitId, key);
    if (res.note) notes.push(res.note);
  }
  return notes;
}

/* ============================================================================
 * Sample Drop on Out of Action (Any Cause)
 * ========================================================================== */

export function dropCarriedIchorSamplesForUnit(
  draft: MatchState,
  unitId: string,
  dropPosOverride?: { x: number; y: number; z: number }
): number {
  if (!isFromBelowMatch(draft)) return 0;
  const fb = ensureFromBelowData(draft);
  const count = Math.max(0, Math.round(fb.carriedSamplesByUnitId[unitId] ?? 0));
  if (count <= 0) {
    delete fb.carriedSamplesByUnitId[unitId];
    delete fb.stolenCarriedByUnitId[unitId];
    return 0;
  }

  const u = draft.units[unitId];
  const pos = dropPosOverride ?? (u ? { x: u.x, y: u.y, z: u.z } : null);
  delete fb.carriedSamplesByUnitId[unitId];
  delete fb.stolenCarriedByUnitId[unitId];

  if (pos) {
    const existing = fb.groundDrops.find(
      (d) =>
        d.count > 0 &&
        Math.abs(d.z - pos.z) <= 0.5 &&
        distance2D({ x: d.x, y: d.y }, { x: pos.x, y: pos.y }) <=
          FROM_BELOW_GROUND_DROP_MERGE_DIST_INCHES
    );
    if (existing) {
      existing.count += count;
    } else {
      const seq = fb.nextDropSeq ?? 1;
      fb.nextDropSeq = seq + 1;
      fb.groundDrops.push({
        id: `ichor_drop_${seq}`,
        x: roundCoord(pos.x),
        y: roundCoord(pos.y),
        z: roundCoord(pos.z),
        count,
      });
    }
  }
  return count;
}

/**
 * Idempotent sweeper: drops carried Ichor Samples for any unit that is now OoA
 * (or removed from the board) and syncs rules-agnostic canvas presentation fields.
 */
export function syncFromBelowOoADropsAndVisuals(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): number {
  if (!isFromBelowMatch(draft)) return 0;
  const fb = ensureFromBelowData(draft);
  let totalDropped = 0;
  for (const [uid, count] of Object.entries(fb.carriedSamplesByUnitId)) {
    if (count <= 0) continue;
    const u = draft.units[uid];
    if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) {
      totalDropped += dropCarriedIchorSamplesForUnit(draft, uid);
    }
  }
  syncFromBelowVisuals(draft, ruleset);
  return totalDropped;
}

/* ============================================================================
 * Un-Keyworded Volatile Reaction Environmental Injury Application
 * ========================================================================== */

function applyVolatileInjuryOutcomeToDraft(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  sourceLabel: string,
  rng?: () => number
): {
  triggered: boolean;
  outOfAction: boolean;
  outcomeLabel: string;
  summary: string;
} {
  const prof = findProfileInState(draft, unitId);
  const u = draft.units[unitId];
  if (!prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { triggered: false, outOfAction: false, outcomeLabel: "", summary: "" };
  }

  const res = executeV1VolatileReactionInjury(draft, ruleset, unitId, sourceLabel, {
    rng: rng ?? nextDeterministicMatchRng(draft, `volatile_inj_${unitId}`),
  });
  if (!res) {
    return { triggered: false, outOfAction: false, outcomeLabel: "", summary: "" };
  }

  // Apply marker deltas
  for (const [mk, mv] of Object.entries(res.markerDeltas)) {
    if (!mv) continue;
    const maxVal = ruleset.markerTypes.find((m) => m.id === mk)?.max ?? 6;
    const next = Math.max(0, Math.min(maxVal, Math.round((u.markers[mk] ?? 0) + mv)));
    if (next <= 0) delete u.markers[mk];
    else u.markers[mk] = next;
  }
  for (const addF of res.addFlags) {
    if (addF && !u.flags.includes(addF)) u.flags.push(addF);
  }
  if (typeof res.setOracleCloakUsedTurn === "number") {
    u.oracleCloakUsedTurn = res.setOracleCloakUsedTurn;
  }
  if (res.relocateTo) {
    if (!isUnitNonBlocking(u, ruleset.statusFlags)) {
      const prevZ = u.z;
      const blockers = [
        ...draft.rosters.south.profiles,
        ...draft.rosters.north.profiles,
      ]
        .filter((p) => p.id !== unitId)
        .map((p) => ({ p, s: draft.units[p.id] }))
        .filter(
          (x): x is { p: typeof x.p; s: NonNullable<typeof x.s> } =>
            Boolean(x.s) && !isUnitNonBlocking(x.s, ruleset.statusFlags)
        )
        .map(({ p, s }) => ({
          id: p.id,
          side: p.side,
          center: { x: s.x, y: s.y },
          rot: s.rot,
          base: p.base,
          z: s.z,
          effHeight: getEffectiveSilhouetteHeight(p, s, ruleset.statusFlags),
        }));
      const safe = resolveSafeLedgeOrDisplacementLanding({
        preferredPos: { x: res.relocateTo.x, y: res.relocateTo.y },
        preferredZ: res.relocateTo.z,
        rot: u.rot,
        base: prof.base,
        effHeight: getEffectiveSilhouetteHeight(prof, u, ruleset.statusFlags),
        terrain: draft.terrain,
        movementRules: ruleset.movement,
        blockers,
        board: draft.board,
        upperZ: prevZ,
        requireBelowUpperZ: res.relocateTo.z < prevZ - 0.05,
        fallbackPos: { x: u.x, y: u.y, z: prevZ },
      });
      u.x = roundCoord(safe.x);
      u.y = roundCoord(safe.y);
      u.z = roundCoord(safe.z);
    } else {
      u.x = roundCoord(res.relocateTo.x);
      u.y = roundCoord(res.relocateTo.y);
      u.z = roundCoord(res.relocateTo.z);
    }
  }

  if (res.rollLogEntries.length > 0) {
    draft.rollLog = [...res.rollLogEntries, ...draft.rollLog].slice(0, 30);
  }

  const inj = res.injuryResult;
  const diceBreakdown = inj
    ? formatDiceRollBreakdown({
        allDice: inj.allDice,
        netDiceDiff: inj.totalInjuryDiceMod,
        poolDesc: inj.poolSummary,
        total: inj.total,
        mode: inj.poolSummary.toLowerCase().includes("bloodbath")
          ? "bloodbath"
          : "injury",
      })
    : "";

  const isOoA = isUnitNonBlocking(u, ruleset.statusFlags);
  const dropped = isOoA ? dropCarriedIchorSamplesForUnit(draft, unitId) : 0;

  // Emit clear Combat Log entry for visibility in Combat HUD Log
  const logEntry: CombatLogEntry = {
    id: `cbt_volatile_t${draft.turn}_s${(draft.combatLog?.length ?? 0) + 1}`,
    timestamp: Date.now(),
    turn: draft.turn,
    kind: "spell",
    attackerId: unitId,
    attackerLabel: "🧪 Ichor Pit",
    weaponOrSpellLabel: sourceLabel,
    targetLabel: `[${prof.code}] ${prof.name}`,
    actionOutcome: "NO_ROLL",
    targets: [
      {
        unitId: prof.id,
        code: prof.code,
        name: prof.name,
        injuryPoolDesc: inj?.poolSummary,
        injuryDice: inj?.allDice.map((d) => ({ ...d })),
        injuryFlatMod: inj?.netFlatMod,
        injuryTotal: inj?.total,
        outcome: isOoA
          ? "OUT_OF_ACTION"
          : inj?.finalOutcome ?? "NO_EFFECT",
        outcomeLabel: inj?.outcomeLabel ?? "No Effect",
        bloodPlaced: res.markerDeltas.blood ?? 0,
        notes: [
          ...res.notes,
          ...(dropped > 0 ? [`Dropped ${dropped} Ichor Sample(s)`] : []),
        ],
      },
    ],
  };
  draft.combatLog = [logEntry, ...(draft.combatLog ?? [])].slice(0, 40);

  syncFromBelowVisuals(draft, ruleset);
  checkImmediateTableWipe(draft, ruleset);

  const summary = `🧪 ${sourceLabel} on [${prof.code}] → ${
    inj?.outcomeLabel ?? "No Effect"
  }${diceBreakdown ? ` (${diceBreakdown})` : ""}${
    dropped > 0 ? ` • Dropped ${dropped} Sample(s)` : ""
  }`;
  return {
    triggered: true,
    outOfAction: isOoA,
    outcomeLabel: inj?.outcomeLabel ?? "No Effect",
    summary,
  };
}

/**
 * End-of-Activation Volatile Reaction check (Rulebook p. 91):
 * If the model is still alive and in contact with a non-empty Ichor Pit when its
 * Activation ends, immediately resolve an un-keyworded environmental Injury Roll.
 */
export function resolveEndOfActivationVolatileReaction(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  rng?: () => number
): { triggered: boolean; outOfAction: boolean; summary: string } {
  if (!isFromBelowMatch(draft)) {
    return { triggered: false, outOfAction: false, summary: "" };
  }
  const u = draft.units[unitId];
  if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    syncFromBelowOoADropsAndVisuals(draft, ruleset);
    return { triggered: false, outOfAction: false, summary: "" };
  }
  const pits = findContactedIchorPits(draft, unitId, { nonEmptyOnly: true });
  if (pits.length === 0) {
    return { triggered: false, outOfAction: false, summary: "" };
  }
  const res = applyVolatileInjuryOutcomeToDraft(
    draft,
    ruleset,
    unitId,
    `Volatile Reaction (${pits[0].label} — End of Activation)`,
    rng
  );
  return {
    triggered: res.triggered,
    outOfAction: res.outOfAction,
    summary: res.summary,
  };
}

/**
 * Forced-Move Volatile Reaction check (Rulebook pp. 91–92):
 * - Micro-Guardrail #3: When `previousPos` is provided, only triggers if `movedUnitId`
 *   entered contact with a non-empty Ichor Pit that it was NOT already contacting at
 *   `previousPos` (preventing false triggers when nudging a unit already on that pit).
 * - Direct unit-test calls omitting `previousPos` evaluate current contact directly.
 * - Credits `Sadistic Wretch` if `causedByUnitId` is an enemy model and the Injury Roll
 *   takes `movedUnitId` Out of Action.
 */
export function checkIchorPitForcedMove(
  state: MatchState,
  movedUnitId: string,
  causedByUnitId: string | null,
  rng?: () => number,
  ruleset: RulesetConstants = v1_0Ruleset,
  previousPos?: { x: number; y: number; z: number; rot?: number } | null
): {
  triggered: boolean;
  outOfAction: boolean;
  outcomeLabel: string;
  summary: string;
} {
  if (!isFromBelowMatch(state)) {
    return { triggered: false, outOfAction: false, outcomeLabel: "", summary: "" };
  }
  const movedProf = findProfileInState(state, movedUnitId);
  const movedU = state.units[movedUnitId];
  if (!movedProf || !movedU || isUnitNonBlocking(movedU, ruleset.statusFlags)) {
    return { triggered: false, outOfAction: false, outcomeLabel: "", summary: "" };
  }

  const nowPits = findContactedIchorPits(state, movedUnitId, {
    nonEmptyOnly: true,
  });
  if (nowPits.length === 0) {
    return { triggered: false, outOfAction: false, outcomeLabel: "", summary: "" };
  }

  let enteredPits = nowPits;
  if (previousPos) {
    const prevPose = {
      x: previousPos.x,
      y: previousPos.y,
      z: previousPos.z,
      rot: previousPos.rot ?? movedU.rot,
    };
    const prevPitIds = new Set(
      findContactedIchorPits(state, movedUnitId, {
        nonEmptyOnly: true,
        poseOverride: prevPose,
      }).map((p) => p.id)
    );
    enteredPits = nowPits.filter((p) => !prevPitIds.has(p.id));
    if (enteredPits.length === 0) {
      return {
        triggered: false,
        outOfAction: false,
        outcomeLabel: "",
        summary: "",
      };
    }
  }

  const res = applyVolatileInjuryOutcomeToDraft(
    state,
    ruleset,
    movedUnitId,
    `Volatile Reaction (${enteredPits[0].label} — Forced Move)`,
    rng
  );

  if (res.outOfAction && causedByUnitId) {
    const causerProf = findProfileInState(state, causedByUnitId);
    if (causerProf && causerProf.side !== movedProf.side) {
      const activeDeeds = resolveFromBelowDeeds(state, ruleset);
      claimGloriousDeedOnce(
        state,
        ruleset,
        activeDeeds,
        "gd_sadisticwretch",
        causerProf.side,
        { id: causerProf.id, label: `[${causerProf.code}] ${causerProf.name}` }
      );
    }
  }

  return res;
}

// Register acyclic forced-displacement Ichor Pit Volatile Reaction hook for all combat commits
registerForcedDisplacementPostHook("from_below_ichor_pit", ({
  draft,
  ruleset,
  movedUnitId,
  causedByUnitId,
  prevPose,
}) => {
  if (!isFromBelowMatch(draft)) return;
  checkIchorPitForcedMove(
    draft,
    movedUnitId,
    causedByUnitId,
    nextDeterministicMatchRng(draft, `ichor_forced_${movedUnitId}`),
    ruleset,
    prevPose
  );
});

/* ============================================================================
 * The 4 Roll-Free Scenario VIII ★ Action Executors (Rulebook p. 91)
 * ========================================================================== */

export function executeFromBelowTakeSample(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: { takeSource?: "pit" | "ground"; pitTerrainId?: string }
): { ok: true; summary: string; pickedCount: number } | { ok: false; reason: string } {
  if (!isFromBelowMatch(draft)) {
    return { ok: false, reason: "Take Sample ACTION is only available in Scenario VIII: From Below." };
  }
  const prof = findProfileInState(draft, unitId);
  const u = draft.units[unitId];
  if (!prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { ok: false, reason: "Acting model is not on the battlefield." };
  }

  const fb = ensureFromBelowData(draft);
  const nonEmptyPits = findContactedIchorPits(draft, unitId, {
    nonEmptyOnly: true,
  });
  const groundDrops = findContactedGroundDrops(draft, unitId);

  if (nonEmptyPits.length === 0 && groundDrops.length === 0) {
    const anyPits = findContactedIchorPits(draft, unitId, {
      nonEmptyOnly: false,
    });
    return {
      ok: false,
      reason:
        anyPits.length > 0
          ? `${anyPits[0].label} is depleted (0/${FROM_BELOW_PIT_INITIAL_SAMPLES} samples remaining).`
          : "Model must be in contact with a non-empty Ichor Pit or dropped Ichor Sample Marker.",
    };
  }

  const source: "pit" | "ground" =
    opts?.takeSource ??
    (groundDrops.length > 0 && nonEmptyPits.length === 0 ? "ground" : "pit");

  if (source === "ground") {
    if (groundDrops.length === 0) {
      return { ok: false, reason: "No dropped ground Ichor Sample Markers in contact." };
    }
    const dropIds = new Set(groundDrops.map((d) => d.id));
    let total = 0;
    for (const d of groundDrops) total += d.count;
    fb.groundDrops = fb.groundDrops.filter((d) => !dropIds.has(d.id));
    fb.carriedSamplesByUnitId[unitId] =
      (fb.carriedSamplesByUnitId[unitId] ?? 0) + total;
    syncFromBelowVisuals(draft, ruleset);
    return {
      ok: true,
      pickedCount: total,
      summary: `[${prof.code}] picked up ${total} dropped Ichor Sample${
        total === 1 ? "" : "s"
      } (carrying ${fb.carriedSamplesByUnitId[unitId]}).`,
    };
  }

  const chosenPit =
    (opts?.pitTerrainId
      ? nonEmptyPits.find((p) => p.id === opts.pitTerrainId)
      : null) ?? nonEmptyPits[0];
  if (!chosenPit) {
    return { ok: false, reason: "No non-empty Ichor Pit in contact." };
  }
  const rem = fb.pitSamplesByTerrainId[chosenPit.id] ?? 0;
  if (rem <= 0) {
    return { ok: false, reason: `${chosenPit.label} is depleted (0/6).` };
  }

  fb.pitSamplesByTerrainId[chosenPit.id] = rem - 1;
  fb.carriedSamplesByUnitId[unitId] =
    (fb.carriedSamplesByUnitId[unitId] ?? 0) + 1;
  syncFromBelowVisuals(draft, ruleset);
  return {
    ok: true,
    pickedCount: 1,
    summary: `[${prof.code}] took 1 Ichor Sample from ${chosenPit.label} (${
      rem - 1
    }/${FROM_BELOW_PIT_INITIAL_SAMPLES} left; carrying ${
      fb.carriedSamplesByUnitId[unitId]
    }).`,
  };
}

export function executeFromBelowTradeSamples(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  targetUnitId: string,
  opts?: { selfFinalCount?: number }
): { ok: true; summary: string } | { ok: false; reason: string } {
  if (!isFromBelowMatch(draft)) {
    return { ok: false, reason: "Trade Samples ACTION is only available in Scenario VIII: From Below." };
  }
  const actorProf = findProfileInState(draft, unitId);
  const allyProf = findProfileInState(draft, targetUnitId);
  const actorU = draft.units[unitId];
  const allyU = draft.units[targetUnitId];
  if (!actorProf || !allyProf || !actorU || !allyU) {
    return { ok: false, reason: "Both trading models must be on the battlefield." };
  }
  if (actorProf.side !== allyProf.side || actorProf.id === allyProf.id) {
    return { ok: false, reason: "Trade Samples requires another friendly model." };
  }
  if (
    isUnitNonBlocking(actorU, ruleset.statusFlags) ||
    isUnitNonBlocking(allyU, ruleset.statusFlags)
  ) {
    return { ok: false, reason: "Cannot trade with an Out of Action model." };
  }

  const alliesInContact = findBaseContactUnits(draft, ruleset, unitId, "friendly");
  if (!alliesInContact.some((c) => c.profile.id === targetUnitId)) {
    return {
      ok: false,
      reason: `Must be in base contact with friendly [${allyProf.code}] to trade Ichor Samples.`,
    };
  }

  const fb = ensureFromBelowData(draft);
  const selfBefore = Math.max(0, Math.round(fb.carriedSamplesByUnitId[unitId] ?? 0));
  const allyBefore = Math.max(
    0,
    Math.round(fb.carriedSamplesByUnitId[targetUnitId] ?? 0)
  );
  const total = selfBefore + allyBefore;
  if (total <= 0) {
    return { ok: false, reason: "Neither model carries any Ichor Sample Markers to trade." };
  }

  const defaultSelfFinal = selfBefore > 0 ? 0 : total;
  const selfAfter =
    typeof opts?.selfFinalCount === "number" && Number.isFinite(opts.selfFinalCount)
      ? Math.max(0, Math.min(total, Math.round(opts.selfFinalCount)))
      : defaultSelfFinal;
  const allyAfter = total - selfAfter;

  // Stolen provenance (Vial Thief): give away non-stolen samples first when trading part
  // of a stack away (`min(oldStolen, newCount)`), clearing to 0 if traded away completely.
  const actorStolenBefore = Math.max(
    0,
    Math.round(fb.stolenCarriedByUnitId[unitId] ?? 0)
  );
  const allyStolenBefore = Math.max(
    0,
    Math.round(fb.stolenCarriedByUnitId[targetUnitId] ?? 0)
  );
  const actorStolenAfter = Math.min(actorStolenBefore, selfAfter);
  const allyStolenAfter = Math.min(allyStolenBefore, allyAfter);

  if (selfAfter <= 0) delete fb.carriedSamplesByUnitId[unitId];
  else fb.carriedSamplesByUnitId[unitId] = selfAfter;

  if (allyAfter <= 0) delete fb.carriedSamplesByUnitId[targetUnitId];
  else fb.carriedSamplesByUnitId[targetUnitId] = allyAfter;

  if (actorStolenAfter <= 0) delete fb.stolenCarriedByUnitId[unitId];
  else fb.stolenCarriedByUnitId[unitId] = actorStolenAfter;

  if (allyStolenAfter <= 0) delete fb.stolenCarriedByUnitId[targetUnitId];
  else fb.stolenCarriedByUnitId[targetUnitId] = allyStolenAfter;

  syncFromBelowVisuals(draft, ruleset);
  return {
    ok: true,
    summary: `[${actorProf.code}] traded Ichor Samples with [${allyProf.code}] → [${actorProf.code}]: ${selfAfter}, [${allyProf.code}]: ${allyAfter}.`,
  };
}

export function executeFromBelowStealSamples(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  targetUnitId: string,
  opts?: { stealCount?: number }
): { ok: true; summary: string; stolenCount: number } | { ok: false; reason: string } {
  if (!isFromBelowMatch(draft)) {
    return { ok: false, reason: "Steal Samples ACTION is only available in Scenario VIII: From Below." };
  }
  const actorProf = findProfileInState(draft, unitId);
  const enemyProf = findProfileInState(draft, targetUnitId);
  const actorU = draft.units[unitId];
  const enemyU = draft.units[targetUnitId];
  if (!actorProf || !enemyProf || !actorU || !enemyU) {
    return { ok: false, reason: "Target enemy model is not on the battlefield." };
  }
  if (actorProf.side === enemyProf.side) {
    return { ok: false, reason: "Steal Samples must target an enemy model." };
  }
  if (isUnitNonBlocking(enemyU, ruleset.statusFlags)) {
    return { ok: false, reason: "Cannot steal from an Out of Action model." };
  }
  if (!enemyU.flags.includes("down")) {
    return {
      ok: false,
      reason: `Enemy [${enemyProf.code}] must be Down to Steal Samples.`,
    };
  }

  const enemiesInContact = findBaseContactUnits(draft, ruleset, unitId, "enemy");
  if (!enemiesInContact.some((c) => c.profile.id === targetUnitId)) {
    return {
      ok: false,
      reason: `Must be in base contact with Down enemy [${enemyProf.code}] to Steal Samples.`,
    };
  }

  const fb = ensureFromBelowData(draft);
  const enemyBefore = Math.max(
    0,
    Math.round(fb.carriedSamplesByUnitId[targetUnitId] ?? 0)
  );
  if (enemyBefore <= 0) {
    return {
      ok: false,
      reason: `Enemy [${enemyProf.code}] is not carrying any Ichor Sample Markers.`,
    };
  }

  const stolenCount =
    typeof opts?.stealCount === "number" && Number.isFinite(opts.stealCount)
      ? Math.max(1, Math.min(enemyBefore, Math.round(opts.stealCount)))
      : enemyBefore;
  const enemyAfter = enemyBefore - stolenCount;
  const actorAfter = (fb.carriedSamplesByUnitId[unitId] ?? 0) + stolenCount;

  if (enemyAfter <= 0) {
    delete fb.carriedSamplesByUnitId[targetUnitId];
    delete fb.stolenCarriedByUnitId[targetUnitId];
  } else {
    fb.carriedSamplesByUnitId[targetUnitId] = enemyAfter;
    const prevEnemyStolen = fb.stolenCarriedByUnitId[targetUnitId] ?? 0;
    const nextEnemyStolen = Math.min(prevEnemyStolen, enemyAfter);
    if (nextEnemyStolen <= 0) delete fb.stolenCarriedByUnitId[targetUnitId];
    else fb.stolenCarriedByUnitId[targetUnitId] = nextEnemyStolen;
  }

  fb.carriedSamplesByUnitId[unitId] = actorAfter;
  fb.stolenCarriedByUnitId[unitId] =
    (fb.stolenCarriedByUnitId[unitId] ?? 0) + stolenCount;

  syncFromBelowVisuals(draft, ruleset);
  return {
    ok: true,
    stolenCount,
    summary: `[${actorProf.code}] stole ${stolenCount} Ichor Sample${
      stolenCount === 1 ? "" : "s"
    } from Down [${enemyProf.code}] (carrying ${actorAfter}).`,
  };
}

export function executeFromBelowSecureSamples(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  opts?: { secureCount?: number }
): { ok: true; summary: string; securedCount: number } | { ok: false; reason: string } {
  if (!isFromBelowMatch(draft)) {
    return { ok: false, reason: "Secure Samples ACTION is only available in Scenario VIII: From Below." };
  }
  const prof = findProfileInState(draft, unitId);
  const u = draft.units[unitId];
  if (!prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { ok: false, reason: "Acting model is not on the battlefield." };
  }

  const fb = ensureFromBelowData(draft);
  const carried = Math.max(0, Math.round(fb.carriedSamplesByUnitId[unitId] ?? 0));
  if (carried <= 0) {
    return { ok: false, reason: "Model carries 0 Ichor Sample Markers to secure." };
  }

  const touchedEdge = findTouchedDzRearLongEdge(draft, prof, u);
  if (!touchedEdge) {
    return {
      ok: false,
      reason:
        "Model must be in contact with the longest board edge (North or South rear edge) in a Deployment Zone to Secure Samples.",
    };
  }

  const securedCount =
    typeof opts?.secureCount === "number" && Number.isFinite(opts.secureCount)
      ? Math.max(1, Math.min(carried, Math.round(opts.secureCount)))
      : carried;
  const remainingCarried = carried - securedCount;

  const stolenBefore = Math.max(
    0,
    Math.round(fb.stolenCarriedByUnitId[unitId] ?? 0)
  );
  const securedAtLeastOneStolen = stolenBefore >= 1 && securedCount >= 1;
  const remainingStolen = Math.min(
    remainingCarried,
    Math.max(0, stolenBefore - securedCount)
  );

  if (remainingCarried <= 0) delete fb.carriedSamplesByUnitId[unitId];
  else fb.carriedSamplesByUnitId[unitId] = remainingCarried;

  if (remainingStolen <= 0) delete fb.stolenCarriedByUnitId[unitId];
  else fb.stolenCarriedByUnitId[unitId] = remainingStolen;

  fb.securedSamples[prof.side] += securedCount;
  // Sync live VP directly from securedSamples (0 turn-end / end-of-game double-counting!)
  draft.vp[prof.side] = fb.securedSamples[prof.side];

  const prevCum = fb.cumulativeSecuredByUnitId[unitId] ?? 0;
  const nextCum = prevCum + securedCount;
  fb.cumulativeSecuredByUnitId[unitId] = nextCum;

  const activeDeeds = resolveFromBelowDeeds(draft, ruleset);
  const unitRef = { id: prof.id, label: `[${prof.code}] ${prof.name}` };

  // 1. For Science: single model cumulatively secures >= 3 samples
  if (nextCum >= 3) {
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_forscience",
      prof.side,
      unitRef
    );
  }

  // 2. Ichor Frenzy: secures >= 1 sample while wholly within enemy Deployment Zone
  if (isUnitWhollyWithinEnemyDzForIchorFrenzy(draft, prof, u)) {
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_ichorfrenzy",
      prof.side,
      unitRef
    );
  }

  // 3. Vial Thief: same model that stole samples secures >= 1 stolen sample
  if (securedAtLeastOneStolen) {
    claimGloriousDeedOnce(
      draft,
      ruleset,
      activeDeeds,
      "gd_vialthief",
      prof.side,
      unitRef
    );
  }

  syncFromBelowVisuals(draft, ruleset);
  return {
    ok: true,
    securedCount,
    summary: `[${prof.code}] secured ${securedCount} Ichor Sample${
      securedCount === 1 ? "" : "s"
    } (+${securedCount} VP • ${draft.rosters[prof.side].name}: ${
      fb.securedSamples[prof.side]
    } secured).`,
  };
}

/* ============================================================================
 * Scoring & Lifecycle Hooks
 * ========================================================================== */

function evaluateFromBelowTurnScoring(): ScenarioTurnEndScoringResult {
  return {
    southVp: 0,
    northVp: 0,
    controlledObjectiveIds: { south: [], north: [] },
    objectives: [],
  };
}

function evaluateFromBelowEndOfGameBonus(
  draft: MatchState,
  ruleset: RulesetConstants
): ScenarioEndOfGameBonusResult {
  const fb = ensureFromBelowData(draft);
  // Guarantee VP matches securedSamples exactly (0 double-dip!)
  draft.vp.south = fb.securedSamples.south;
  draft.vp.north = fb.securedSamples.north;

  const southTotal = draft.vp.south + draft.deedsVp.south;
  const northTotal = draft.vp.north + draft.deedsVp.north;
  const activeDeeds = resolveFromBelowDeeds(draft, ruleset);
  if (southTotal > northTotal) {
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_victoryordeath", "south");
  } else if (northTotal > southTotal) {
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_victoryordeath", "north");
  }

  const summaryLines = [
    `${draft.rosters.south.name}: ${fb.securedSamples.south} Ichor Sample${
      fb.securedSamples.south === 1 ? "" : "s"
    } secured (${draft.vp.south} VP)`,
    `${draft.rosters.north.name}: ${fb.securedSamples.north} Ichor Sample${
      fb.securedSamples.north === 1 ? "" : "s"
    } secured (${draft.vp.north} VP)`,
  ];
  const cd = getScenarioCustomData(draft);
  cd.endOfGameBonusVp = { south: 0, north: 0 };
  cd.endOfGameSummaryLines = summaryLines;

  return { southBonus: 0, northBonus: 0, summaryLines };
}

function buildFromBelowLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, ruleset, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
      syncFromBelowVisuals(draft, ruleset);
    },

    onActivationStarted: ({ draft, ruleset, unitId }) => {
      const fb = ensureFromBelowData(draft);
      // Micro-Guardrail #3: Splash Back checks ANY ichor_pit (even depleted), strictly >50% inside
      fb.activationStartedInsidePitUnitId = isUnitInsideAnyIchorPit(draft, unitId)
        ? unitId
        : null;
      syncFromBelowOoADropsAndVisuals(draft, ruleset);
    },

    onActivationEnded: ({ draft, ruleset, unitId }) => {
      const fb = ensureFromBelowData(draft);
      if (fb.activationStartedInsidePitUnitId === unitId) {
        fb.activationStartedInsidePitUnitId = null;
      }
      resolveEndOfActivationVolatileReaction(draft, ruleset, unitId);
      syncFromBelowOoADropsAndVisuals(draft, ruleset);
    },

    onUnitMoveCommitted: ({ draft, before, ruleset, unitId, mode }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
      // For live UI canvas drag/staged-move commits (which bypass applyMatchAction move_unit):
      // check if unit started THIS move ACTION in contact with a non-empty pit (`before` pose).
      const beforeAct = before.activeActivation;
      const beforeU = before.units[unitId];
      if (
        beforeAct &&
        beforeAct.unitId === unitId &&
        beforeU &&
        !isUnitNonBlocking(beforeU, ruleset.statusFlags)
      ) {
        const isFirstSegmentOfSlot =
          mode === "dash"
            ? beforeAct.dashUsedInches < 1e-4
            : beforeAct.moveUsedInches < 1e-4;
        const slotKey = mode === "dash" ? "ui_dash" : "ui_move";
        if (isFirstSegmentOfSlot) {
          const startedTouching =
            findContactedIchorPits(before, unitId, {
              nonEmptyOnly: true,
              poseOverride: beforeU,
            }).length > 0;
          if (startedTouching) {
            const actNow = draft.activeActivation;
            const alreadyHandledByPacket = Boolean(
              actNow?.appliedTriggers.some(
                (t) =>
                  t.startsWith("volatile_done:move#") ||
                  t.startsWith("volatile_done:charge#") ||
                  t.startsWith("volatile_done:retreat#") ||
                  t.startsWith("volatile_done:dash#") ||
                  t === `volatile_done:${slotKey}`
              )
            );
            if (!alreadyHandledByPacket) {
              resolveArmedVolatileReactionBlood(
                draft,
                ruleset,
                unitId,
                slotKey,
                true
              );
            }
          }
        }
      }
      syncFromBelowOoADropsAndVisuals(draft, ruleset);
    },

    onCombatSubAttackCommitted: ({
      draft,
      before,
      ruleset,
      attackerId,
      actionMode,
      isMeleeAttack,
      isTrueAttack,
      unitDeltas,
      combatLogEntry,
    }) => {
      const sc = draft.scenarioState;
      if (!sc) return;

      const attackerProf = findProfileInState(draft, attackerId);
      if (!attackerProf) {
        syncFromBelowOoADropsAndVisuals(draft, ruleset);
        return;
      }

      const attackerSide = attackerProf.side;
      const oppSide = oppositeSide(attackerSide);
      const unitLabel = `[${attackerProf.code}] ${attackerProf.name}`;
      const activeDeeds = resolveFromBelowDeeds(draft, ruleset);
      const fb = ensureFromBelowData(draft);

      const weaponOrSpellLabel = combatLogEntry?.weaponOrSpellLabel ?? "";
      const isPistolShotInFight = /\[PISTOL/i.test(weaponOrSpellLabel);
      const effectiveIsMelee =
        typeof combatLogEntry?.isMeleeAttack === "boolean"
          ? combatLogEntry.isMeleeAttack
          : typeof isMeleeAttack === "boolean"
          ? isMeleeAttack
          : (actionMode === "fight" || actionMode === "free_strike") &&
            !isPistolShotInFight;

      const isNonAttackSpell =
        actionMode === "spell" &&
        /raining blood|dispassionate gaze/i.test(weaponOrSpellLabel);
      const effectiveIsAttack =
        typeof isTrueAttack === "boolean"
          ? isTrueAttack
          : actionMode === "shoot" ||
            actionMode === "fight" ||
            actionMode === "free_strike" ||
            (actionMode === "spell" &&
              !isNonAttackSpell &&
              combatLogEntry?.actionOutcome !== "NO_ROLL");

      const startedInsidePitThisActivation =
        fb.activationStartedInsidePitUnitId === attackerId &&
        (before.activeActivation?.unitId === attackerId ||
          draft.activeActivation?.unitId === attackerId);

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
              directAttackOoA:
                d.addFlags.includes("ooa") &&
                !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
            }))
      ).map((rec) => {
        const bt = before.units[rec.unitId];
        const at = draft.units[rec.unitId];
        return {
          ...rec,
          wasOoA: bt ? isUnitNonBlocking(bt, ruleset.statusFlags) : false,
          isNowOoA: at ? isUnitNonBlocking(at, ruleset.statusFlags) : true,
        };
      });

      // Splash Back: started Activation inside ANY Ichor Pit + direct Melee Attack OoA
      if (effectiveIsMelee && startedInsidePitThisActivation) {
        for (const tRec of targetRecords) {
          const targetProf = draft.rosters[oppSide].profiles.find(
            (p) => p.id === tRec.unitId
          );
          if (!targetProf) continue;
          if (!tRec.wasOoA && tRec.directAttackOoA) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_splashback",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
            break;
          }
        }
      }

      // Drop samples for any unit taken OoA (including attacker self-OoA or splash!)
      syncFromBelowOoADropsAndVisuals(draft, ruleset);

      applyLawOfHellIfTriggered(
        draft,
        ruleset,
        attackerProf,
        effectiveIsAttack,
        targetRecords
      );
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
      if (draft.scenarioState?.phase === "game_over" && draft.scenarioState.winner) {
        const wSide = draft.scenarioState.winner.side;
        if (wSide === "south" || wSide === "north") {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_victoryordeath",
            wSide
          );
        }
      }
    },

    onUnitMarkersOrFlagsChanged: ({ draft, before, ruleset }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset);
      if (!draft.scenarioState) return;
      syncFromBelowOoADropsAndVisuals(draft, ruleset);
      const activeDeeds = resolveFromBelowDeeds(draft, ruleset);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset);
      if (draft.scenarioState?.phase === "game_over" && draft.scenarioState.winner) {
        const wSide = draft.scenarioState.winner.side;
        if (wSide === "south" || wSide === "north") {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_victoryordeath",
            wSide
          );
        }
      }
    },
  };
}

export function createFromBelowScenario(): RegisteredScenarioDescriptor {
  return {
    id: "from_below",
    name: "VIII. From Below",
    shortTitle: "From Below",
    rulesSummaryLine:
      '5 Turns • Half-Force (⌈N/2⌉ or ½ Ducats) • 3 Volatile Ichor Pits (6 Samples each) • Special Infiltrators (>6" Pit) • 6 Deeds',
    summary:
      '5 Turns • Half-Force (halve Ducat budget or Warband models ⌈N/2⌉) • 3 Indestructible DIFFICULT Ichor Pits (6 Samples each; Volatile Reaction +1 Blood after ACTIONs & End-of-Activation/Forced-Move Injury Roll while ≥1 sample) • 4 Roll-Free ★ Actions (Take / Trade / Steal / Secure at DZ rear long edge) • 1 VP/Sample + 1 VP/Deed.',
    maxTurns: 5,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land", "decimated_ruins", "trench_lines"],
    mapLayout: "from_below",
    anchorObjectives: false,
    moraleEnabled: true,
    requiresPostDeploySecret: false,
    infiltratorMode: "special",
    infiltratorNormalBandInches: 6.0,
    specialTerrainExclusionTag: "ichor_pit",
    specialTerrainExclusionBufferInches: FROM_BELOW_INFILTRATOR_PIT_BUFFER_INCHES,

    ...buildSharedDescriptorMethods({
      moraleEnabled: true,
      getSpecialInfiltratorConstraints: buildSpecialInfiltratorConstraints,
      evaluateInfiltratorCandidate: (state, ruleset, profile, input) =>
        evaluateInfiltratorDeployment({
          state,
          ruleset,
          profile,
          x: input.x,
          y: input.y,
          z: input.z,
          rot: input.rot,
          infiltratorMode: "special",
          infiltratorBandInches: 6.0,
          specialExcludedTerrainTag: "ichor_pit",
          specialExcludedTerrainBufferInches:
            FROM_BELOW_INFILTRATOR_PIT_BUFFER_INCHES,
          useNormalFallback: input.useNormalFallback,
        }),
    }),

    onMatchInitialized: (draft, ruleset) => {
      // Protect all Ichor Pits as indestructible DIFFICULT terrain (never DANGEROUS)
      for (const piece of draft.terrain) {
        if (piece.tags.includes("ichor_pit")) {
          if (!piece.tags.includes("difficult")) piece.tags.push("difficult");
          if (!piece.tags.includes("indestructible")) {
            piece.tags.push("indestructible");
          }
          piece.tags = piece.tags.filter((t) => t !== "dangerous");
          piece.locked = true;
        }
      }
      // Strip mapGen's legacy `kind: "objective"` placeholders for Ichor Pits so canvas
      // renders crisp `terrainBadges` (`🧪 6/6 • VOLATILE`) instead of `⊕ OBJ` rings.
      draft.scenarioMarkers = draft.scenarioMarkers.filter(
        (m) => !(m.kind === "objective" && m.id.startsWith("ichor_pit_"))
      );
      ensureFromBelowData(draft);
      syncFromBelowVisuals(draft, ruleset);
    },

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveFromBelowDeeds(state, ruleset),

    evaluateObjectives: () => [],

    evaluateTurnEndScoring: () => evaluateFromBelowTurnScoring(),

    evaluateEndOfGameBonusVp: (draft, ruleset) =>
      evaluateFromBelowEndOfGameBonus(draft, ruleset),

    buildLifecycleHooks: () => buildFromBelowLifecycleHooks(),
  };
}

export const FROM_BELOW_SCENARIO: RegisteredScenarioDescriptor =
  createFromBelowScenario();

/**
 * Convenience helper for Bot/UI: computes the nearest point on a pit's outer rim
 * (or centroid fallback) for approaching a non-empty Ichor Pit without wading deep inside.
 */
export function computeIchorPitApproachPoint(
  pit: TerrainPiece,
  fromPos: Point2D,
  unitRadiusInches: number
): Point2D {
  const c = polygonCentroid(pit.points);
  const dx = fromPos.x - c.x;
  const dy = fromPos.y - c.y;
  const len = Math.hypot(dx, dy);
  const maxR = Math.max(
    1.8,
    ...pit.points.map((pt) => distance2D(c, pt))
  );
  const targetDist = Math.max(0.5, maxR + unitRadiusInches - 0.06);
  if (len < 1e-4) {
    return { x: roundCoord(c.x), y: roundCoord(c.y - targetDist) };
  }
  return {
    x: roundCoord(c.x + (dx / len) * targetDist),
    y: roundCoord(c.y + (dy / len) * targetDist),
  };
}
