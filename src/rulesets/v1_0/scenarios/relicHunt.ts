import {
  areBaseAndPolygonOverlapping2D,
  baseSupportRadiusInWorldDir,
  doesImpassableOrBarrierBlockAtZ,
  doesPieceSolidMassOverlapUnitZ,
  getTerrainFloorAtPoint,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  pointInPolygon,
  roundCoord,
} from "../../../engine/geometry";
import {
  checkImmediateTableWipe,
  oppositeSide,
  type ScenarioEndOfGameBonusResult,
  type ScenarioTurnEndScoringResult,
} from "../../../engine/matchLoop";
import type { ScenarioEngineLifecycleHooks } from "../../../engine/state";
import type {
  GloriousDeedDef,
  MatchState,
  Point2D,
  RulesetConstants,
  ScenarioBoardMarker,
  UnitProfile,
} from "../../../engine/types";
import { clearBrokenStealthFlagsOnDraft } from "../factions/hereticLegionPassives";
import { v1_0Ruleset } from "../index";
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
} from "./infiltratorDeployment";
import type {
  RegisteredScenarioDescriptor,
  RelicHuntMarkerRecord,
  RelicHuntRuntimeData,
} from "./types";

/* ============================================================================
 * Scenario III: Relic Hunt (v1.1 Digital Rulebook pp. 78, 81)
 * ========================================================================== */

export const RELIC_HUNT_RELIQUARY_RADIUS_INCHES = 0.63; // 32mm marker
export const RELIC_HUNT_CLAIM_RANGE_INCHES = 1.0;
export const RELIC_HUNT_INITIAL_CAP_PER_SIDE = 6;
export const RELIC_HUNT_TURN_1_3_VP_CAP = 4;

export const RELIC_HUNT_BASE_DEEDS: readonly GloriousDeedDef[] = [
  {
    id: "gd_bloodsacrifice",
    name: "Blood Sacrifice",
    vp: 1,
    summary:
      "A single friendly model causes 3 enemy models to be taken Out of Action during the game.",
  },
  {
    id: "gd_implacablecontrol",
    name: "Implacable Control",
    vp: 1,
    summary:
      'A single friendly model ends its Activation within 1" of either Reliquary 5 or Reliquary 6 for 3 consecutive Turns.',
  },
  {
    id: "gd_protecttherelic",
    name: "Protect the Relic",
    vp: 1,
    summary:
      'A friendly model causes an enemy model within 1" of an active Reliquary Marker to be taken Out of Action (including ledge falls).',
  },
  {
    id: "gd_relichunter",
    name: "Relic Hunter",
    vp: 1,
    summary:
      "A single friendly model claims 2 different Reliquary Markers during the game.",
  },
  {
    id: "gd_resistandbite",
    name: "Resist and Bite",
    vp: 1,
    summary:
      "A friendly model that began its Activation Down takes an enemy model Out of Action in the same Activation.",
  },
  {
    id: "gd_victoryordeath",
    name: "Victory or Death",
    vp: 0,
    summary: "Campaign end-of-game Deed (0 VP): Win the game.",
  },
];

export function resolveRelicHuntDeeds(
  state: MatchState,
  ruleset: RulesetConstants
): GloriousDeedDef[] {
  return appendEnvyPettyNobleIfEligible(RELIC_HUNT_BASE_DEEDS, state, ruleset);
}

export function isRelicHuntMatch(state: MatchState): boolean {
  return Boolean(
    state.scenarioState && state.matchConfig?.scenarioId === "relic_hunt"
  );
}

export function computeRelicHuntModelWeight(profile: UnitProfile): number {
  const maxMm =
    profile.base.kind === "round"
      ? profile.base.mm
      : Math.max(profile.base.widthMm, profile.base.lengthMm);
  return maxMm >= 40 ? 2 : 1;
}

export function readRelicHuntData(
  state: MatchState
): RelicHuntRuntimeData | null {
  if (!state.scenarioState) return null;
  const cd = readScenarioCustomData(state);
  return cd.relicHunt ?? null;
}

function getDzDepthForRelicHunt(state: MatchState): number {
  const southDz = state.deploymentZones.find((d) => d.side === "south");
  if (southDz && southDz.points.length >= 3) {
    const maxY = Math.max(...southDz.points.map((p) => p.y));
    const minY = Math.min(...southDz.points.map((p) => p.y));
    const depth = maxY - minY;
    if (depth >= 4 && depth <= 16) return roundCoord(depth);
  }
  return state.board.height >= 48 ? 12 : 6;
}

function isWalkableReliquarySpot(
  state: MatchState,
  ruleset: RulesetConstants,
  pt: Point2D
): { walkable: boolean; z: number } {
  const r = RELIC_HUNT_RELIQUARY_RADIUS_INCHES;
  if (
    pt.x < r + 0.1 ||
    pt.x > state.board.width - r - 0.1 ||
    pt.y < r + 0.1 ||
    pt.y > state.board.height - r - 0.1
  ) {
    return { walkable: false, z: 0 };
  }
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  const infTags = new Set(ruleset.los?.infiniteHeightTags ?? ["smoke"]);
  const z = roundCoord(getTerrainFloorAtPoint(pt, state.terrain, impassableTag));
  const fp = {
    center: pt,
    rot: 0,
    base: { kind: "round" as const, mm: 32 },
  };

  for (const piece of state.terrain) {
    if (piece.points.length < 3) continue;
    if (piece.tags.some((t) => infTags.has(t))) continue;
    if (piece.undersideZ !== undefined && z + 1.0 <= piece.undersideZ + 1e-4) {
      continue;
    }
    const isImp =
      piece.tags.includes(impassableTag) &&
      doesImpassableOrBarrierBlockAtZ(piece, z, 1.0, impassableTag);
    const isBar =
      isNonStandableBarrierPiece(piece) &&
      doesPieceSolidMassOverlapUnitZ(piece, z, 1.0);
    if (!isImp && !isBar) continue;
    if (
      pointInPolygon(pt, piece.points) ||
      areBaseAndPolygonOverlapping2D(fp, piece.points, -0.05)
    ) {
      return { walkable: false, z };
    }
  }
  return { walkable: true, z };
}

function snapReliquaryPositionToWalkable(
  state: MatchState,
  ruleset: RulesetConstants,
  raw: Point2D
): { x: number; y: number; z: number } {
  const cleanRaw = { x: roundCoord(raw.x), y: roundCoord(raw.y) };
  const direct = isWalkableReliquarySpot(state, ruleset, cleanRaw);
  if (direct.walkable) {
    return { x: cleanRaw.x, y: cleanRaw.y, z: direct.z };
  }
  for (let rad = 0.25; rad <= 2.5 + 1e-4; rad += 0.25) {
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const cand = {
        x: roundCoord(cleanRaw.x + Math.cos(ang) * rad),
        y: roundCoord(cleanRaw.y + Math.sin(ang) * rad),
      };
      const check = isWalkableReliquarySpot(state, ruleset, cand);
      if (check.walkable) {
        return { x: cand.x, y: cand.y, z: check.z };
      }
    }
  }
  const fallbackZ = roundCoord(
    getTerrainFloorAtPoint(
      cleanRaw,
      state.terrain,
      ruleset.movement.impassableTag || "impassable"
    )
  );
  return { x: cleanRaw.x, y: cleanRaw.y, z: fallbackZ };
}

export function buildInitialReliquaries(
  state: MatchState,
  ruleset: RulesetConstants
): RelicHuntMarkerRecord[] {
  const W = state.board.width;
  const H = state.board.height;
  const dzDepth = getDzDepthForRelicHunt(state);

  const specs: Array<{
    number: 1 | 2 | 3 | 4 | 5 | 6;
    raw: Point2D;
    removeAfterTurn: 1 | 2 | null;
  }> = [
    { number: 1, raw: { x: 6, y: dzDepth + 6 }, removeAfterTurn: 1 },
    { number: 2, raw: { x: W - 6, y: H - dzDepth - 6 }, removeAfterTurn: 1 },
    { number: 3, raw: { x: 6, y: H - dzDepth - 6 }, removeAfterTurn: 2 },
    { number: 4, raw: { x: W - 6, y: dzDepth + 6 }, removeAfterTurn: 2 },
    { number: 5, raw: { x: W * 0.5 - 6, y: H * 0.5 }, removeAfterTurn: null },
    { number: 6, raw: { x: W * 0.5 + 6, y: H * 0.5 }, removeAfterTurn: null },
  ];

  return specs.map((spec) => {
    const pos = snapReliquaryPositionToWalkable(state, ruleset, spec.raw);
    return {
      id: `reliquary_${spec.number}`,
      number: spec.number,
      label: `Reliquary ${spec.number}`,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      radiusInches: RELIC_HUNT_RELIQUARY_RADIUS_INCHES,
      removeAfterTurn: spec.removeAfterTurn,
      active: true,
      claimedBySide: null,
      claimedByUnitId: null,
    };
  });
}

export function ensureRelicHuntData(
  draft: MatchState,
  ruleset: RulesetConstants = v1_0Ruleset
): RelicHuntRuntimeData {
  const cd = getScenarioCustomData(draft);
  if (!cd.relicHunt) {
    cd.relicHunt = {
      reliquaries: buildInitialReliquaries(draft, ruleset),
      turnClaimVpAwarded: { south: 0, north: 0 },
      claimedReliquaryIdsByUnitId: {},
      implacableStreakByUnitId: {},
    };
  }
  return cd.relicHunt;
}

export function syncRelicHuntVisuals(draft: MatchState): void {
  const sc = draft.scenarioState;
  if (!sc || draft.matchConfig?.scenarioId !== "relic_hunt") return;
  const rh = ensureRelicHuntData(draft);

  const markers: ScenarioBoardMarker[] = rh.reliquaries
    .filter((r) => r.active)
    .map((r) => {
      const claimed = r.claimedBySide !== null;
      const expiryTag =
        r.removeAfterTurn === 1
          ? "T1"
          : r.removeAfterTurn === 2
          ? "T1–2"
          : "PERM";
      return {
        id: r.id,
        x: r.x,
        y: r.y,
        z: r.z,
        radiusInches: r.radiusInches,
        label: `⛪ REL ${r.number}`,
        sublabel: claimed
          ? `✓ CLAIMED (${r.claimedBySide === "south" ? "S" : "N"})`
          : expiryTag,
        count: r.number,
        tone: claimed
          ? r.claimedBySide === "south"
            ? "teal"
            : "crimson"
          : "amber",
      };
    });
  sc.scenarioMarkers = markers;
}

/* ============================================================================
 * Spatial Range & Claim Reliquary ACTION Helpers
 * ========================================================================== */

export function measureUnitRimToReliquaryRim2D(
  profile: UnitProfile,
  pose: { x: number; y: number; rot: number },
  rel: Pick<RelicHuntMarkerRecord, "x" | "y" | "radiusInches">
): number {
  const dx = rel.x - pose.x;
  const dy = rel.y - pose.y;
  const centerDist = Math.hypot(dx, dy);
  const dir =
    centerDist > 1e-6 ? { x: dx / centerDist, y: dy / centerDist } : { x: 1, y: 0 };
  const unitR = baseSupportRadiusInWorldDir(pose.rot, profile.base, dir);
  return Math.max(0, centerDist - unitR - rel.radiusInches);
}

export function isPoseWithin1InchOfReliquary(
  profile: UnitProfile,
  pose: { x: number; y: number; z: number; rot: number },
  rel: Pick<RelicHuntMarkerRecord, "x" | "y" | "z" | "radiusInches">
): boolean {
  if (Math.abs(pose.z - rel.z) > 1.0 + 1e-4) return false;
  return (
    measureUnitRimToReliquaryRim2D(profile, pose, rel) <=
    RELIC_HUNT_CLAIM_RANGE_INCHES + 1e-4
  );
}

export function findActiveReliquariesWithin1Inch(
  state: MatchState,
  unitId: string,
  opts?: {
    unclaimedOnly?: boolean;
    poseOverride?: { x: number; y: number; z: number; rot: number };
    permanentOnly?: boolean;
  }
): Array<{ reliquary: RelicHuntMarkerRecord; gapInches: number }> {
  const rh = readRelicHuntData(state);
  const prof = findProfileInState(state, unitId);
  const u = opts?.poseOverride ?? state.units[unitId];
  if (!rh || !prof || !u) return [];

  const out: Array<{ reliquary: RelicHuntMarkerRecord; gapInches: number }> = [];
  for (const rel of rh.reliquaries) {
    if (!rel.active) continue;
    if (opts?.unclaimedOnly && rel.claimedBySide !== null) continue;
    if (opts?.permanentOnly && rel.number !== 5 && rel.number !== 6) continue;
    if (Math.abs(u.z - rel.z) > 1.0 + 1e-4) continue;
    const gap = measureUnitRimToReliquaryRim2D(prof, u, rel);
    if (gap <= RELIC_HUNT_CLAIM_RANGE_INCHES + 1e-4) {
      out.push({ reliquary: rel, gapInches: roundCoord(gap) });
    }
  }
  out.sort((a, b) => a.gapInches - b.gapInches || a.reliquary.number - b.reliquary.number);
  return out;
}

/**
 * Applies a successful `Claim Reliquary ACTION` (7+ Success or Critical Success):
 * - Marks the Reliquary claimed for the rest of the Turn (persists even if claimant goes Down/OoA).
 * - Awards +1 VP on Turns 1–3 (capped at 4 VPs per side per Turn; 5th/6th claims still deny enemy
 *   and count toward `Relic Hunter`) or +2 VPs per claim on Turn 4.
 * - Credits `Relic Hunter` Deed when a single model claims 2 distinct Reliquary IDs.
 */
export function applyClaimReliquarySuccess(
  draft: MatchState,
  ruleset: RulesetConstants,
  unitId: string,
  reliquaryId: string
):
  | {
      ok: true;
      vpAwarded: number;
      cappedByTurnLimit: boolean;
      reliquaryLabel: string;
    }
  | { ok: false; reason: string } {
  if (!isRelicHuntMatch(draft)) {
    return { ok: false, reason: "Claim Reliquary is only available in Relic Hunt." };
  }
  const prof = findProfileInState(draft, unitId);
  const u = draft.units[unitId];
  if (!prof || !u || isUnitNonBlocking(u, ruleset.statusFlags)) {
    return { ok: false, reason: "Acting model is unavailable." };
  }
  const rh = ensureRelicHuntData(draft, ruleset);
  const rel = rh.reliquaries.find((r) => r.id === reliquaryId && r.active);
  if (!rel) {
    return { ok: false, reason: "Target Reliquary is no longer active." };
  }
  if (rel.claimedBySide !== null) {
    return {
      ok: false,
      reason: `${rel.label} has already been claimed this Turn.`,
    };
  }
  if (!isPoseWithin1InchOfReliquary(prof, u, rel)) {
    return {
      ok: false,
      reason: `[${prof.code}] must be within 1" of ${rel.label} to claim it.`,
    };
  }

  rel.claimedBySide = prof.side;
  rel.claimedByUnitId = prof.id;

  const isFinalTurn = draft.turn >= 4;
  let vpAwarded = 0;
  let cappedByTurnLimit = false;
  if (isFinalTurn) {
    vpAwarded = 2;
    draft.vp[prof.side] += 2;
    rh.turnClaimVpAwarded[prof.side] += 2;
  } else if (rh.turnClaimVpAwarded[prof.side] < RELIC_HUNT_TURN_1_3_VP_CAP) {
    vpAwarded = 1;
    draft.vp[prof.side] += 1;
    rh.turnClaimVpAwarded[prof.side] += 1;
  } else {
    cappedByTurnLimit = true;
  }

  // Track distinct Reliquary IDs claimed by this model for `Relic Hunter`
  const prevClaimed = new Set(rh.claimedReliquaryIdsByUnitId[prof.id] ?? []);
  prevClaimed.add(rel.id);
  rh.claimedReliquaryIdsByUnitId[prof.id] = [...prevClaimed];
  if (prevClaimed.size >= 2) {
    const activeDeeds = resolveRelicHuntDeeds(draft, ruleset);
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_relichunter", prof.side, {
      id: prof.id,
      label: `[${prof.code}] ${prof.name}`,
    });
  }

  syncRelicHuntVisuals(draft);
  return {
    ok: true,
    vpAwarded,
    cappedByTurnLimit,
    reliquaryLabel: rel.label,
  };
}

/* ============================================================================
 * Turn-End Cleanup, End-of-Game & Lifecycle Hooks
 * ========================================================================== */

function handleRelicHuntTurnEnded(
  draft: MatchState,
  ruleset: RulesetConstants,
  completedTurn: number
): void {
  const rh = ensureRelicHuntData(draft, ruleset);

  // Reset per-turn claim locks & turn VP cap
  rh.turnClaimVpAwarded = { south: 0, north: 0 };
  for (const rel of rh.reliquaries) {
    rel.claimedBySide = null;
    rel.claimedByUnitId = null;
    if (rel.removeAfterTurn !== null && completedTurn >= rel.removeAfterTurn) {
      rel.active = false;
    }
  }

  // Any unit that did not end its Activation within 1" of Reliquary 5/6 on completedTurn loses streak
  for (const [uid, rec] of Object.entries(rh.implacableStreakByUnitId)) {
    if (rec.lastTurn < completedTurn) {
      rh.implacableStreakByUnitId[uid] = { streak: 0, lastTurn: rec.lastTurn };
    }
  }

  syncRelicHuntVisuals(draft);
}

function evaluateRelicHuntTurnScoring(): ScenarioTurnEndScoringResult {
  // Reliquary VPs are awarded live on claim; 0 end-of-turn double-counting
  return {
    southVp: 0,
    northVp: 0,
    controlledObjectiveIds: { south: [], north: [] },
    objectives: [],
  };
}

function evaluateRelicHuntEndOfGameBonus(
  draft: MatchState,
  ruleset: RulesetConstants
): ScenarioEndOfGameBonusResult {
  const southTotal = draft.vp.south + draft.deedsVp.south;
  const northTotal = draft.vp.north + draft.deedsVp.north;
  const activeDeeds = resolveRelicHuntDeeds(draft, ruleset);
  if (southTotal > northTotal) {
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_victoryordeath", "south");
  } else if (northTotal > southTotal) {
    claimGloriousDeedOnce(draft, ruleset, activeDeeds, "gd_victoryordeath", "north");
  }
  const summaryLines = [
    `${draft.rosters.south.name}: ${draft.vp.south} Reliquary VP + ${draft.deedsVp.south} Deed VP`,
    `${draft.rosters.north.name}: ${draft.vp.north} Reliquary VP + ${draft.deedsVp.north} Deed VP`,
  ];
  const cd = getScenarioCustomData(draft);
  cd.endOfGameBonusVp = { south: 0, north: 0 };
  cd.endOfGameSummaryLines = summaryLines;
  return { southBonus: 0, northBonus: 0, summaryLines };
}

function buildRelicHuntLifecycleHooks(): ScenarioEngineLifecycleHooks {
  return {
    onUnitDeployed: ({ draft, unitId, deployedViaSpecialInfiltrator }) => {
      recordSpecialInfiltratorUnit(draft, unitId, deployedViaSpecialInfiltrator);
      syncRelicHuntVisuals(draft);
    },

    onActivationEnded: ({ draft, ruleset, unitId }) => {
      const prof = findProfileInState(draft, unitId);
      const u = draft.units[unitId];
      if (!prof) return;
      const rh = ensureRelicHuntData(draft, ruleset);
      const alive = Boolean(u && !isUnitNonBlocking(u, ruleset.statusFlags));
      const nearPerm = alive
        ? findActiveReliquariesWithin1Inch(draft, unitId, { permanentOnly: true })
        : [];

      if (nearPerm.length > 0) {
        const prev = rh.implacableStreakByUnitId[unitId];
        if (!prev || prev.lastTurn !== draft.turn) {
          const nextStreak =
            prev && prev.lastTurn === draft.turn - 1 && prev.streak > 0
              ? prev.streak + 1
              : 1;
          rh.implacableStreakByUnitId[unitId] = {
            streak: nextStreak,
            lastTurn: draft.turn,
          };
          if (nextStreak >= 3) {
            const activeDeeds = resolveRelicHuntDeeds(draft, ruleset);
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_implacablecontrol",
              prof.side,
              { id: prof.id, label: `[${prof.code}] ${prof.name}` }
            );
          }
        }
      } else {
        rh.implacableStreakByUnitId[unitId] = {
          streak: 0,
          lastTurn: draft.turn,
        };
      }
    },

    onUnitMoveCommitted: ({ draft, ruleset, unitId }) => {
      clearBrokenStealthFlagsOnDraft(draft, ruleset, { movedUnitIds: [unitId] });
    },

    onCombatSubAttackCommitted: ({
      draft,
      before,
      ruleset,
      attackerId,
      actionMode,
      isTrueAttack,
      unitDeltas,
      combatLogEntry,
    }) => {
      const sc = draft.scenarioState;
      if (!sc) return;
      const attackerProf = findProfileInState(draft, attackerId);
      if (!attackerProf) return;

      const attackerSide = attackerProf.side;
      const oppSide = oppositeSide(attackerSide);
      const unitLabel = `[${attackerProf.code}] ${attackerProf.name}`;
      const activeDeeds = resolveRelicHuntDeeds(draft, ruleset);
      const cd = getScenarioCustomData(draft);

      const weaponOrSpellLabel = combatLogEntry?.weaponOrSpellLabel ?? "";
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

      const targetRecords = (
        combatLogEntry
          ? combatLogEntry.targets.map((t) => ({
              unitId: t.unitId,
              directAttackOoA:
                t.directAttackOoA ??
                (t.outcome === "OUT_OF_ACTION" && !t.fallCausedOoA),
              fallCausedOoA: Boolean(t.fallCausedOoA),
            }))
          : unitDeltas.map((d) => ({
              unitId: d.unitId,
              directAttackOoA:
                d.addFlags.includes("ooa") &&
                !(d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly,
              fallCausedOoA:
                d.addFlags.includes("ooa") &&
                Boolean(
                  (d as { causedByLedgeFallOnly?: boolean }).causedByLedgeFallOnly
                ),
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

      const beganActivationDown = Boolean(
        (before.activeActivation?.unitId === attackerId &&
          before.activeActivation.beganActivationDown) ||
          (draft.activeActivation?.unitId === attackerId &&
            draft.activeActivation.beganActivationDown)
      );

      if (!cd.gameKillsByUnit) cd.gameKillsByUnit = {};

      for (const tRec of targetRecords) {
        const targetProf = draft.rosters[oppSide].profiles.find(
          (p) => p.id === tRec.unitId
        );
        if (!targetProf) continue;

        const causedOoA =
          !tRec.wasOoA &&
          (tRec.directAttackOoA || tRec.fallCausedOoA || tRec.isNowOoA);
        if (!causedOoA) continue;

        // 1. Blood Sacrifice: single friendly model causes 3 enemy OoA during the game
        const prevKills = new Set(cd.gameKillsByUnit[attackerId] ?? []);
        prevKills.add(tRec.unitId);
        cd.gameKillsByUnit[attackerId] = [...prevKills];
        if (prevKills.size >= 3) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_bloodsacrifice",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }

        // 2. Protect the Relic (p. 78): enemy was within 1" of an active Reliquary at hit/before-fall pose
        const beforePose = before.units[tRec.unitId];
        if (beforePose) {
          const nearRelBefore = findActiveReliquariesWithin1Inch(
            before,
            tRec.unitId,
            { poseOverride: beforePose }
          );
          if (nearRelBefore.length > 0) {
            claimGloriousDeedOnce(
              draft,
              ruleset,
              activeDeeds,
              "gd_protecttherelic",
              attackerSide,
              { id: attackerId, label: unitLabel }
            );
          }
        }

        // 3. Resist and Bite: began Activation Down & takes enemy OoA same Activation
        if (beganActivationDown) {
          claimGloriousDeedOnce(
            draft,
            ruleset,
            activeDeeds,
            "gd_resistandbite",
            attackerSide,
            { id: attackerId, label: unitLabel }
          );
        }
      }

      applyLawOfHellIfTriggered(
        draft,
        ruleset,
        attackerProf,
        effectiveIsAttack,
        targetRecords
      );
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset, RELIC_HUNT_SCENARIO);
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
      const activeDeeds = resolveRelicHuntDeeds(draft, ruleset);
      checkEnvyPettyNoble(draft, before, ruleset, activeDeeds);
      checkImmediateTableWipe(draft, ruleset, RELIC_HUNT_SCENARIO);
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

export function createRelicHuntScenario(): RegisteredScenarioDescriptor {
  return {
    id: "relic_hunt",
    name: "III. Relic Hunt",
    shortTitle: "Relic Hunt",
    rulesSummaryLine:
      '4 Turns • Initial Cap 6/side (40mm+ = 2) • D3 Reinforcements • 6 Reliquaries • To the Death! • Normal Infiltrators • 6 Deeds',
    summary:
      '4 Turns • No Man\'s Land • To the Death! (No Morale) • Initial Deployment Cap 6 per side (40mm+ bases count as 2; excess enter via Turn-start D3 Reinforcements on DZ edge >8" from enemies) • 6 Reliquary Markers (#1–2 vanish after T1, #3–4 after T2; Claim Reliquary ACTION = +1 VP up to 4/Turn on T1–T3, +2 VP/claim on T4) • 6 Deeds.',
    maxTurns: 4,
    defaultArchetype: "no_mans_land",
    allowedArchetypes: ["no_mans_land"],
    anchorObjectives: false,
    moraleEnabled: false,
    requiresPostDeploySecret: false,
    deferTableWipeUntilAfterReinforcements: true,
    infiltratorMode: "normal",
    infiltratorNormalBandInches: 6.0,

    ...buildSharedDescriptorMethods({
      moraleEnabled: false,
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
          infiltratorMode: "normal",
          infiltratorBandInches: 6.0,
          useNormalFallback: true,
        }),
    }),

    computeInitialDeploymentCaps: () => ({
      south: RELIC_HUNT_INITIAL_CAP_PER_SIDE,
      north: RELIC_HUNT_INITIAL_CAP_PER_SIDE,
    }),

    computeInitialDeploymentModelWeight: (_state, _ruleset, profile) =>
      computeRelicHuntModelWeight(profile),

    onMatchInitialized: (draft, ruleset) => {
      // Strip any phantom objective tags/markers so only the 6 Reliquaries appear
      for (const piece of draft.terrain) {
        if (piece.objectiveId) {
          delete piece.objectiveId;
        }
      }
      draft.scenarioMarkers = draft.scenarioMarkers.filter(
        (m) => m.kind !== "objective"
      );
      ensureRelicHuntData(draft, ruleset);
      syncRelicHuntVisuals(draft);
    },

    onTurnEnded: (draft, ruleset, completedTurn) =>
      handleRelicHuntTurnEnded(draft, ruleset, completedTurn),

    resolveActiveGloriousDeeds: (state, ruleset) =>
      resolveRelicHuntDeeds(state, ruleset),

    evaluateObjectives: () => [],

    evaluateTurnEndScoring: () => evaluateRelicHuntTurnScoring(),

    evaluateEndOfGameBonusVp: (draft, ruleset) =>
      evaluateRelicHuntEndOfGameBonus(draft, ruleset),

    buildLifecycleHooks: () => buildRelicHuntLifecycleHooks(),
  };
}

export const RELIC_HUNT_SCENARIO: RegisteredScenarioDescriptor =
  createRelicHuntScenario();
