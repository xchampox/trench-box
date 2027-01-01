import { formatSignedInt } from "../../engine/dice";
import {
  evaluateMovePath3D,
  getEffectiveSilhouetteHeight,
  getTerrainFloorAtPoint,
  isUnitNonBlocking,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
  type UnitFootprint3D,
} from "../../engine/geometry";
import {
  doesFootprintTouchDangerousTerrain,
  getAwaitingSide,
  getEligibleBenchUnitsForCurrentStep,
  isFootprintCleanAgainstSunkenTrenches,
  oppositeSide,
  validateDeploymentPlacement,
} from "../../engine/matchLoop";
import type { EngineStore } from "../../engine/state";
import type {
  BotActionPreviewOverlaySpec,
  GapJumpEvent,
  MatchState,
  Point2D,
  RulesetConstants,
  Side,
  SideControllerKind,
  UnitProfile,
} from "../../engine/types";
import { extractUnitCombatActions } from "./combatRules";
import { findBlockingEnemyInfiltratorExclusion16 } from "./passiveModifiers";
import { unitHasRedBrigadeGuardDog } from "./factions/newAntiochPassives";
import { findBlockingEnemyGuardianForInfiltrator } from "./factions/mercenariesPassives";
import { v1_0Ruleset } from "./index";
import {
  applyMatchAction,
  type MatchActionPacket,
  type MatchReactionKind,
} from "./matchActions";
import {
  findBestSpecialInfiltratorPlacement,
  getScenarioDescriptor,
} from "./scenarios/index";
import { chooseNextMatchAction, type TacticalAiDecision } from "./tacticalAi";

export interface CachedAiPreview {
  stateRevision: number;
  awaitingSide: Side;
  decision: TacticalAiDecision;
  overlay: BotActionPreviewOverlaySpec;
  headline: string;
}

export interface LastBotActionRecord {
  side: Side;
  unitId: string | null;
  unitCode: string | null;
  unitName: string | null;
  steps: string[];
  summaryText: string;
  turn: number;
  completedAtRev: number;
  completedAtUndoCount?: number;
  matchSeed?: number | null;
}

export interface LastBotActionLifecycleInput {
  record: LastBotActionRecord | null;
  dismissed: boolean;
  state: MatchState;
  undoCount?: number;
}

export type LastBotActionLifecycleStatus =
  | "none"
  | "visible"
  | "dismiss_human_activation"
  | "clear_reset_or_undo";

/**
 * Pure lifecycle evaluator for `#bot-last-action-pill`:
 * - Keeps the pill `"visible"` during Bot-to-Human handoff and passive unit inspection (`activeActivation === null`).
 * - Returns `"dismiss_human_activation"` the moment a human-controlled unit activates.
 * - Returns `"clear_reset_or_undo"` on Clear Table, match restart, or Undo back past that bot action.
 */
export function evaluateLastBotActionLifecycle(
  input: LastBotActionLifecycleInput
): LastBotActionLifecycleStatus {
  const { record, dismissed, state, undoCount } = input;
  if (!record || dismissed) return "none";

  if (!state.matchConfig) {
    return "clear_reset_or_undo";
  }

  const phase = state.scenarioState?.phase;
  if (
    phase === "terrain_review" ||
    phase === "deployment_rolloff" ||
    phase === "deployment" ||
    state.turn < record.turn ||
    (record.matchSeed !== undefined &&
      record.matchSeed !== null &&
      state.matchConfig.seed !== record.matchSeed)
  ) {
    return "clear_reset_or_undo";
  }

  if (
    typeof undoCount === "number" &&
    typeof record.completedAtUndoCount === "number" &&
    record.completedAtUndoCount > 0 &&
    undoCount < record.completedAtUndoCount
  ) {
    return "clear_reset_or_undo";
  }

  if (record.unitId && state.turn === record.turn && phase === "activation") {
    const botUnit = state.units[record.unitId];
    const botUnitStillActive = state.activeActivation?.unitId === record.unitId;
    const botUnitMarkedDone = Boolean(
      botUnit &&
        (botUnit.flags.includes("activated") ||
          botUnit.flags.includes("deferred") ||
          botUnit.flags.includes("ooa"))
    );
    if (botUnitStillActive || (botUnit && !botUnitMarkedDone)) {
      return "clear_reset_or_undo";
    }
  }

  if (state.activeActivation) {
    const activeSide =
      findUnitProfile(state, state.activeActivation.unitId)?.side ?? null;
    if (activeSide && !isSideAiControlled(state, activeSide)) {
      return "dismiss_human_activation";
    }
  }

  return "visible";
}

export interface AutoDeployRemainingResult {
  ok: boolean;
  deployedCount: number;
  undeployedActiveCount: number;
  finalPhase: string;
  firstSide: Side;
  reason?: string;
}

export interface ReactionChoiceOption {
  id: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
  packet: Extract<
    MatchActionPacket,
    {
      type:
        | "resolve_reaction"
        | "resolve_special_choice"
        | "resolve_retreat_free_strike"
        | "cancel_retreat_free_strike";
    }
  >;
}

export interface PendingReactionPromptSpec {
  reactionId: string;
  kind: MatchReactionKind;
  awaitingSide: Side;
  title: string;
  detail: string;
  actorUnitId: string;
  targetUnitId: string | null;
  choices: ReactionChoiceOption[];
}

export function getSideController(
  state: MatchState,
  side: Side
): SideControllerKind {
  const ctrl = state.matchConfig?.controllers?.[side];
  return ctrl === "ai" ? "ai" : "human";
}

export function isSideAiControlled(
  state: MatchState,
  side: Side | null
): boolean {
  if (!side || !state.matchConfig) return false;
  return getSideController(state, side) === "ai";
}

function findUnitProfile(
  state: MatchState,
  unitId: string | null | undefined
): UnitProfile | undefined {
  if (!unitId) return undefined;
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

function unitTag(state: MatchState, unitId: string | null | undefined): string {
  const p = findUnitProfile(state, unitId);
  return p ? `[${p.code}] ${p.name}` : unitId ?? "Unit";
}

function buildActiveBlockersForPreview(
  state: MatchState,
  ruleset: RulesetConstants,
  excludeUnitId: string
): UnitFootprint3D[] {
  const out: UnitFootprint3D[] = [];
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      if (p.id === excludeUnitId) continue;
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      out.push({
        id: p.id,
        side: p.side,
        center: { x: u.x, y: u.y },
        rot: u.rot,
        base: p.base,
        z: u.z,
        effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
      });
    }
  }
  return out;
}

export function formatBotPacketHeadline(
  state: MatchState,
  ruleset: RulesetConstants,
  packet: MatchActionPacket
): string {
  switch (packet.type) {
    case "lock_terrain":
      return "Lock Terrain & Roll Off DZs";
    case "swap_dz_sides":
      return "Swap North ⇄ South Deployment Zones";
    case "resolve_dz_choice":
      return packet.swapSides ? "Swap Deployment Zones" : "Keep Deployment Zones";
    case "place_scenario_marker":
      return `Place Scenario Marker (${packet.x.toFixed(1)}", ${packet.y.toFixed(1)}")`;
    case "auto_place_scenario_markers":
      return "Auto-Place Remaining Scenario Markers";
    case "queue_reinforcement":
      return `Queue ${unitTag(state, packet.unitId)} to Reinforcements`;
    case "deploy_reinforcement_unit":
      return `Deploy Reinforcement ${unitTag(state, packet.unitId)}`;
    case "auto_deploy_reinforcements":
      return "Auto-Deploy Turn Reinforcements";
    case "deploy_unit":
      return `Deploy ${unitTag(state, packet.unitId)}`;
    case "auto_deploy_remaining":
      return "Auto-Deploy Remaining Models";
    case "select_scenario_post_deploy":
      return "🔒 Lock Secret Intel";
    case "morphean_mind_decision":
      return packet.giveInitiative
        ? `Morphean Mind → Lock ${unitTag(state, packet.lockedEnemyUnitId)}`
        : "Morphean Mind: Keep Initiative";
    case "choose_first_activation":
      return `First Activation: ${state.rosters[packet.firstSide].name}`;
    case "begin_morale_phase":
      return "Enter Morale & Scoring";
    case "choose_morale_order":
      return `Morale Order: ${state.rosters[packet.firstSide].name} 1st`;
    case "resolve_morale_check":
      return `Morale Check (${state.rosters[packet.targetSide].name})`;
    case "score_turn_objectives":
      return `Score Turn ${state.turn} Objectives`;
    case "start_activation": {
      const pId = packet.jointPartnerUnitId ?? packet.fireteamPartnerId;
      return pId
        ? `Joint Activate ${unitTag(state, packet.unitId)} + ${unitTag(state, pId)}`
        : `Activate ${unitTag(state, packet.unitId)}`;
    }
    case "join_partner_activation":
      return `Join Partner ${unitTag(state, packet.partnerUnitId)}`;
    case "stand_up_decision":
      return packet.decision === "stay_down"
        ? `Stay Down (${unitTag(state, packet.unitId)})`
        : `Stand Up (${unitTag(state, packet.unitId)})`;
    case "switch_fireteam_member":
      return `Switch Fireteam → ${unitTag(state, packet.toUnitId)}`;
    case "switch_joint_active_unit":
      return `Switch Partner → ${unitTag(state, packet.unitId)}`;
    case "arm_taedium_operandi":
      return `Arm Taedium Operandi (${unitTag(state, packet.unitId)})`;
    case "break_vessel":
      return `Break Chthonic Vessel (${unitTag(state, packet.unitId)})`;
    case "defer_activation":
      return `Defer ${unitTag(state, packet.unitId)}`;
    case "attempt_dash":
      return `Risky Dash (${unitTag(state, packet.unitId)})`;
    case "declare_charge": {
      const targetIds =
        packet.targetUnitIds && packet.targetUnitIds.length > 0
          ? packet.targetUnitIds
          : packet.targetUnitId
          ? [packet.targetUnitId]
          : [];
      const tgts = targetIds.map((id) => unitTag(state, id)).join(", ");
      return `Charge ${unitTag(state, packet.unitId)} → ${tgts}`;
    }
    case "move_unit": {
      const verb =
        packet.mode === "charge"
          ? "Charge Move"
          : packet.mode === "retreat"
          ? "Retreat"
          : packet.mode === "dash"
          ? "Dash Move"
          : "Move";
      return `${verb} ${unitTag(state, packet.unitId)}`;
    }
    case "cast_slavemaster":
      return `Slavemaster (${packet.command}) ${unitTag(state, packet.yokeFiendId)}`;
    case "cast_left_hand_path":
      return `Left-Hand Path (${packet.actionKind}) ${unitTag(state, packet.unitId)}`;
    case "cast_goetic_spell":
      return `Cast ${packet.spellId.replace(/^up_/, "").replace(/_/g, " ")} (${unitTag(state, packet.unitId)})`;
    case "unit_special_action": {
      const spName =
        packet.actionId === "devour_the_guilty"
          ? "Devour the Guilty"
          : packet.actionId === "purge"
          ? "Purge"
          : packet.actionId === "tempt_fate"
          ? "Tempt Fate (Astrágaloi)"
          : packet.actionId === "rend_the_world"
          ? "Rend the World (Spear of Apollyon)"
          : packet.actionId
              .replace(/_/g, " ")
              .replace(/\b\w/g, (ch) => ch.toUpperCase());
      return `${spName} (${unitTag(state, packet.unitId)})`;
    }
    case "declare_attack": {
      const act = extractUnitCombatActions(state, ruleset, packet.unitId).find(
        (a) => a.actionKey === packet.actionKey
      );
      const weaponName = act?.shortLabel ?? packet.actionKey;
      const tgtLabel = packet.targetUnitId
        ? unitTag(state, packet.targetUnitId)
        : packet.targetScenarioMarkerId
        ? state.scenarioState?.scenarioMarkers?.find(
            (m) => m.id === packet.targetScenarioMarkerId
          )?.label ?? "Scenario Marker"
        : packet.shrineTerrainId
        ? "Field Shrine"
        : packet.targetPoint
        ? `(${packet.targetPoint.x.toFixed(1)}", ${packet.targetPoint.y.toFixed(1)}")`
        : "Target";
      return `${unitTag(state, packet.unitId)}: ${weaponName} → ${tgtLabel}`;
    }
    case "resolve_interrupt": {
      const top = state.interruptStack?.[state.interruptStack.length - 1];
      return top ? `Reaction: ${top.title}` : `Reaction (${packet.optionId})`;
    }
    case "resolve_reaction": {
      const rxName = formatReactionKindTitle(packet.kind);
      return `Reaction: ${rxName}`;
    }
    case "resolve_special_choice":
      return `Special Choice: ${packet.choice.replaceAll("_", " ")}`;
    case "resolve_retreat_free_strike":
      return "Resolve Retreat Free Strike";
    case "cancel_retreat_free_strike":
      return "Cancel Staged Retreat";
    case "resolve_combat_scatter":
      return packet.mode === "no_legal_miss"
        ? "Scatter Miss (0 Legal LoS)"
        : "Resolve Scatter Direction";
    case "resolve_combat_pre_injury":
      return "Resolve Pre-Injury Roll";
    case "resolve_ledge_fall":
      return "Resolve Ledge Check";
    case "resolve_combat_post_damage":
      return "Resolve Post-Damage Choice";
    case "referee_reset_activation":
      return `Referee Reset Activation (${unitTag(state, packet.unitId)})`;
    case "use_iscariots_rope":
      return `🪢 Unsummon (${unitTag(state, packet.unitId)})`;
    case "use_wind_amulet":
      return `🌪 Wind Amulet (+3" M, ${unitTag(state, packet.unitId)})`;
    case "toggle_secret_paths_reserve":
      return `🌑 Secret Paths Reserve (${unitTag(state, packet.unitId)})`;
    case "select_cartography_infiltrators":
      return "🧭 Cartography & Geometry";
    case "end_activation":
      return `End Activation (${unitTag(state, packet.unitId)})`;
    case "end_turn":
      return `End Turn ${state.turn}`;
  }
}

function formatReactionKindTitle(kind: string): string {
  switch (kind) {
    case "perversion_sin_strip":
      return "Perversion of God's Laws";
    case "gap_jump_landing":
      return "Failed Gap Jump Landing";
    case "serpent_moon_defense":
      return "Blessing of the Serpent Moon";
    case "oracle_beast_cloak":
      return "Oracle Beast Cloak";
    case "too_proud_to_fall":
      return "Too Proud to Fall";
    case "bow_of_lethe_mode":
      return "Fell Arrows (Bow of Lethe)";
    case "scatter_direction":
    case "combat_scatter":
      return "Scatter Direction";
    case "combat_pre_injury":
      return "Pre-Injury Modifiers";
    case "combat_ledge_fall":
      return "Ledge Check";
    case "combat_post_damage":
      return "Post-Damage Choice";
    default:
      return kind.replaceAll("_", " ");
  }
}

export function buildBotActionOverlaySpec(
  state: MatchState,
  ruleset: RulesetConstants,
  decision: TacticalAiDecision
): BotActionPreviewOverlaySpec {
  const pkt = decision.packet;
  const label = formatBotPacketHeadline(state, ruleset, pkt);

  const baseSpec: BotActionPreviewOverlaySpec = {
    side: pkt.side,
    actionType: pkt.type,
    label,
    reason: decision.reason,
  };

  if (pkt.type === "deploy_unit") {
    return {
      ...baseSpec,
      ghostPose: {
        unitId: pkt.unitId,
        x: pkt.x,
        y: pkt.y,
        z: pkt.z ?? 0,
        rot: pkt.rot ?? (pkt.side === "south" ? 0 : 180),
        isDeploy: true,
      },
    };
  }

  if (pkt.type === "move_unit") {
    const p = findUnitProfile(state, pkt.unitId);
    const u = state.units[pkt.unitId];
    if (p && u) {
      const act = state.activeActivation;
      const rem =
        pkt.mode === "dash"
          ? Math.max(0.5, (act?.dashAllowanceInches ?? p.move) - (act?.dashUsedInches ?? 0))
          : Math.max(0.5, (act?.moveAllowanceInches ?? p.move) - (act?.moveUsedInches ?? 0));
      const evalPath = evaluateMovePath3D({
        rawPoints: [
          { x: u.x, y: u.y },
          { x: pkt.x, y: pkt.y },
        ],
        startZ: u.z,
        rot: pkt.rot ?? u.rot,
        base: p.base,
        effHeight: getEffectiveSilhouetteHeight(p, u, ruleset.statusFlags),
        maxMove: rem,
        fly: p.fly,
        autoSnapZ: true,
        clampToMove: true,
        terrain: state.terrain,
        movementRules: ruleset.movement,
        blockers: buildActiveBlockersForPreview(state, ruleset, p.id),
        board: state.board,
        enemyEngagementBuffer: {
          opposingSide: oppositeSide(p.side),
          bufferInches: ruleset.movement.meleeRangeInches,
          exemptUnitIds: pkt.mode === "charge" ? act?.chargeTargetIds : undefined,
        },
      });
      const pathPoints: Point2D[] =
        evalPath.clampedPath.length >= 2
          ? evalPath.clampedPath
          : [
              { x: u.x, y: u.y },
              { x: pkt.x, y: pkt.y },
            ];
      return {
        ...baseSpec,
        actorUnitId: pkt.unitId,
        pathPoints,
        ghostPose: {
          unitId: pkt.unitId,
          x: evalPath.landingPos.x,
          y: evalPath.landingPos.y,
          z: pkt.z ?? evalPath.landingZ,
          rot: pkt.rot ?? u.rot,
        },
        ...(pkt.mode === "charge" && act?.chargeTargetIds?.length
          ? { highlightUnitIds: [...act.chargeTargetIds] }
          : {}),
      };
    }
    return { ...baseSpec, actorUnitId: pkt.unitId };
  }

  if (pkt.type === "declare_charge") {
    const u = state.units[pkt.unitId];
    const targetIds =
      pkt.targetUnitIds && pkt.targetUnitIds.length > 0
        ? pkt.targetUnitIds
        : pkt.targetUnitId
        ? [pkt.targetUnitId]
        : [];
    const primaryTgt = targetIds[0] ? state.units[targetIds[0]] : undefined;
    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
      highlightUnitIds: [...targetIds],
      ...(u && primaryTgt
        ? {
            attackLine: {
              from: { x: u.x, y: u.y },
              to: { x: primaryTgt.x, y: primaryTgt.y },
              targetUnitId: targetIds[0],
              tone: "charge",
            },
          }
        : {}),
    };
  }

  if (pkt.type === "declare_attack") {
    const atkU = state.units[pkt.unitId];
    const action = extractUnitCombatActions(state, ruleset, pkt.unitId).find(
      (a) => a.actionKey === pkt.actionKey
    );
    const isSpell = action?.actionMode === "spell";
    const blastRadiusInches =
      action && action.parsed.blastRadiusInches > 0
        ? action.parsed.blastRadiusInches
        : null;

    let toPt: Point2D | null = null;
    if (pkt.targetUnitId && state.units[pkt.targetUnitId]) {
      const tu = state.units[pkt.targetUnitId];
      toPt = { x: tu.x, y: tu.y };
    } else if (pkt.targetPoint) {
      toPt = { x: pkt.targetPoint.x, y: pkt.targetPoint.y };
    } else if (pkt.shrineTerrainId) {
      const shrine = state.terrain.find((t) => t.id === pkt.shrineTerrainId);
      if (shrine && shrine.points.length >= 3) {
        toPt = polygonCentroid(shrine.points);
      }
    }

    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
      highlightUnitIds: [
        ...(pkt.targetUnitId ? [pkt.targetUnitId] : []),
        ...(pkt.extraTargetUnitIds ?? []),
      ],
      ...(atkU && toPt
        ? {
            attackLine: {
              from: { x: atkU.x, y: atkU.y },
              to: toPt,
              targetUnitId: pkt.targetUnitId ?? null,
              tone: isSpell ? "spell" : "attack",
              blastRadiusInches,
            },
          }
        : {}),
    };
  }

  if (pkt.type === "cast_left_hand_path") {
    const u = state.units[pkt.unitId];
    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
      ghostPose: {
        unitId: pkt.unitId,
        x: pkt.x,
        y: pkt.y,
        z: pkt.z ?? u?.z ?? 0,
        rot: pkt.rot ?? u?.rot ?? 0,
      },
      ...(u
        ? {
            attackLine: {
              from: { x: u.x, y: u.y },
              to: { x: pkt.x, y: pkt.y },
              tone: "spell",
            },
          }
        : {}),
    };
  }

  if (pkt.type === "cast_slavemaster") {
    const yfU = state.units[pkt.yokeFiendId];
    const tgtU = pkt.targetUnitId ? state.units[pkt.targetUnitId] : undefined;
    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
      highlightUnitIds: [
        pkt.yokeFiendId,
        ...(pkt.targetUnitId ? [pkt.targetUnitId] : []),
      ],
      ...(pkt.command === "move" && pkt.moveTo && yfU
        ? {
            pathPoints: [
              { x: yfU.x, y: yfU.y },
              { x: pkt.moveTo.x, y: pkt.moveTo.y },
            ],
            ghostPose: {
              unitId: pkt.yokeFiendId,
              x: pkt.moveTo.x,
              y: pkt.moveTo.y,
              z: pkt.moveTo.z ?? yfU.z,
              rot: yfU.rot,
            },
          }
        : {}),
      ...(yfU && tgtU
        ? {
            attackLine: {
              from: { x: yfU.x, y: yfU.y },
              to: { x: tgtU.x, y: tgtU.y },
              targetUnitId: pkt.targetUnitId ?? null,
              tone: "spell",
            },
          }
        : {}),
    };
  }

  if (pkt.type === "resolve_reaction" && state.pendingReaction) {
    const rx = state.pendingReaction;
    const actorU = state.units[rx.actorUnitId];
    const tgtU = rx.targetUnitId ? state.units[rx.targetUnitId] : undefined;
    let attackLine: BotActionPreviewOverlaySpec["attackLine"] = null;
    if (rx.kind === "gap_jump_landing" && actorU) {
      const gj = (rx.payload as { gapJumpEvent?: GapJumpEvent }).gapJumpEvent;
      const spec =
        pkt.landingSide === "landing"
          ? gj?.landingFallLanding
          : gj?.takeoffFallLanding;
      if (spec) {
        attackLine = {
          from: { x: actorU.x, y: actorU.y },
          to: { x: spec.pos.x, y: spec.pos.y },
          tone: "reaction",
        };
      }
    } else if (actorU && tgtU && rx.actorUnitId !== rx.targetUnitId) {
      attackLine = {
        from: { x: actorU.x, y: actorU.y },
        to: { x: tgtU.x, y: tgtU.y },
        targetUnitId: rx.targetUnitId ?? null,
        tone: "reaction",
      };
    }
    return {
      ...baseSpec,
      actorUnitId: rx.actorUnitId,
      highlightUnitIds: rx.targetUnitId ? [rx.targetUnitId] : [],
      attackLine,
    };
  }

  if (
    pkt.type === "start_activation" ||
    pkt.type === "stand_up_decision" ||
    pkt.type === "arm_taedium_operandi" ||
    pkt.type === "break_vessel" ||
    pkt.type === "use_wind_amulet" ||
    pkt.type === "defer_activation" ||
    pkt.type === "attempt_dash" ||
    pkt.type === "end_activation"
  ) {
    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
    };
  }

  if (pkt.type === "switch_fireteam_member") {
    return {
      ...baseSpec,
      actorUnitId: pkt.toUnitId,
      highlightUnitIds: [pkt.fromUnitId],
    };
  }
  if (pkt.type === "switch_joint_active_unit") {
    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
      highlightUnitIds: state.activeActivation?.unitId
        ? [state.activeActivation.unitId]
        : [],
    };
  }
  if (pkt.type === "join_partner_activation") {
    return {
      ...baseSpec,
      actorUnitId: pkt.unitId,
      highlightUnitIds: [pkt.partnerUnitId],
    };
  }

  if (pkt.type === "morphean_mind_decision" && pkt.lockedEnemyUnitId) {
    return {
      ...baseSpec,
      highlightUnitIds: [pkt.lockedEnemyUnitId],
    };
  }

  return baseSpec;
}

/**
 * Produces explicit UI choice buttons for any active `state.pendingReaction`
 * so Human players can cleanly resolve reactions AND playtesters can override AI reaction picks.
 */
export function describeReactionChoices(
  state: MatchState,
  _ruleset: RulesetConstants = v1_0Ruleset
): PendingReactionPromptSpec | null {
  const rx = state.pendingReaction;
  if (!rx) return null;

  const kind = rx.kind as
    | MatchReactionKind
    | "special_action_choice"
    | "retreat_free_strike"
    | "combat_scatter"
    | "combat_pre_injury"
    | "combat_post_damage";
  const payload = rx.payload as Record<string, unknown>;
  const actorLabel = unitTag(state, rx.actorUnitId);
  const targetLabel = rx.targetUnitId ? unitTag(state, rx.targetUnitId) : "";
  const side = rx.awaitingSide;

  if (
    kind === "combat_scatter" ||
    kind === "combat_pre_injury" ||
    kind === "combat_post_damage"
  ) {
    return null;
  }

  if (kind === "retreat_free_strike") {
    const queue = Array.isArray(payload.strikesQueue)
      ? (payload.strikesQueue as Array<{ weaponLabel?: string; strikerCode?: string }>)
      : [];
    const idx = Math.max(0, Math.trunc(Number(payload.currentIndex ?? 0)));
    const cur = queue[idx];
    const anyRollMade = Boolean(payload.anyRollMade);
    const choices: ReactionChoiceOption[] = [
      {
        id: "roll_free_strike",
        label: `Roll Free Strike (${idx + 1}/${Math.max(1, queue.length)})`,
        tone: "primary",
        packet: {
          type: "resolve_retreat_free_strike",
          side,
          reactionId: rx.id,
        },
      },
    ];
    if (!anyRollMade) {
      choices.push({
        id: "cancel_retreat",
        label: "Cancel Retreat",
        tone: "secondary",
        packet: {
          type: "cancel_retreat_free_strike",
          side: (payload.retreatingSide === "north" ? "north" : "south") as Side,
          reactionId: rx.id,
        },
      });
    }
    return {
      reactionId: rx.id,
      kind: "perversion_sin_strip",
      awaitingSide: side,
      title: `Retreat Free Strike (${idx + 1}/${Math.max(1, queue.length)})`,
      detail: `${actorLabel} (${cur?.weaponLabel ?? "Melee"}) → ${targetLabel}`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices,
    };
  }

  if (kind === "special_action_choice") {
    const actionId = String(payload.actionId ?? "");
    const outcome = payload.outcome === "CRITICAL" ? "Critical!" : "Success!";
    const rawOpts = Array.isArray(payload.options)
      ? (payload.options as Array<{ choiceId: "blood" | "infection" | "remove_blood" | "stand_up"; label: string }>)
      : [];
    return {
      reactionId: rx.id,
      kind: "perversion_sin_strip",
      awaitingSide: side,
      title:
        actionId === "gift_of_the_sacrament"
          ? `Gift of the Sacrament — ✓ ${outcome}`
          : `Treat ACTION — ✓ ${outcome}`,
      detail: `${actorLabel} targeting ${targetLabel}: choose effect.`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: rawOpts.map((opt, idx) => ({
        id: opt.choiceId,
        label: opt.label,
        tone: idx === 0 ? "primary" : "secondary",
        packet: {
          type: "resolve_special_choice",
          side,
          reactionId: rx.id,
          choice: opt.choiceId,
        },
      })),
    };
  }

  if (kind === "perversion_sin_strip") {
    const incomingBlood = Math.max(0, Number(payload.incomingBlood ?? 0));
    const currentSin =
      (rx.targetUnitId ? state.units[rx.targetUnitId]?.markers.sin : undefined) ??
      Number(payload.currentSin ?? 0);
    const maxRem = Math.max(0, Math.min(incomingBlood, currentSin));
    const choices: ReactionChoiceOption[] = [];
    for (let strip = maxRem; strip >= 0; strip--) {
      const bloodLeft = incomingBlood - strip;
      choices.push({
        id: `strip_${strip}`,
        label:
          strip === 0
            ? `Keep +${incomingBlood} Blood (0 Sin stripped)`
            : `Strip ${strip} Sin (${bloodLeft > 0 ? `+${bloodLeft} Blood` : "0 Blood"})`,
        tone: strip === maxRem && strip > 0 ? "primary" : "secondary",
        packet: {
          type: "resolve_reaction",
          side,
          reactionId: rx.id,
          kind: "perversion_sin_strip",
          sinToStrip: strip,
        },
      });
    }
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Perversion of God's Laws",
      detail: `${state.rosters[side].name} chooses how many Sin markers to strip from ${targetLabel} (max ${maxRem}) instead of placing incoming Blood (${incomingBlood}).`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices,
    };
  }

  if (kind === "gap_jump_landing") {
    const gj = payload.gapJumpEvent as GapJumpEvent | undefined;
    const tDrop = gj?.takeoffFallLanding?.dropInches ?? 0;
    const lDrop = gj?.landingFallLanding?.dropInches ?? 0;
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Failed Gap Jump — Choose Fall Side",
      detail: `${actorLabel} failed a Gap Jump. ${state.rosters[side].name} picks which side of the gap they fall down.`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: [
        {
          id: "takeoff",
          label: `Takeoff Side (${tDrop.toFixed(1)}" drop)`,
          tone: tDrop >= lDrop ? "primary" : "secondary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "gap_jump_landing",
            landingSide: "takeoff",
          },
        },
        {
          id: "landing",
          label: `Landing Side (${lDrop.toFixed(1)}" drop)`,
          tone: lDrop > tDrop ? "primary" : "secondary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "gap_jump_landing",
            landingSide: "landing",
          },
        },
      ],
    };
  }

  if (kind === "oracle_beast_cloak") {
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Oracle Beast Cloak",
      detail: `${targetLabel} was hit by ${actorLabel}. Spend 3 Sin (once per turn) to negate the attack (No Effect)?`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: [
        {
          id: "use",
          label: "Spend 3 Sin — Negate Attack",
          tone: "primary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "oracle_beast_cloak",
            useOracleBeastCloak: true,
          },
        },
        {
          id: "decline",
          label: "Decline (Take Injury)",
          tone: "secondary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "oracle_beast_cloak",
            useOracleBeastCloak: false,
          },
        },
      ],
    };
  }

  if (kind === "too_proud_to_fall") {
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Too Proud to Fall",
      detail: `${targetLabel} suffered a DOWN result. Spend 2 Sin to immediately stay standing?`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: [
        {
          id: "use",
          label: "Spend 2 Sin — Ignore DOWN",
          tone: "primary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "too_proud_to_fall",
            useTooProudToFall: true,
          },
        },
        {
          id: "decline",
          label: "Decline (Go DOWN)",
          tone: "secondary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "too_proud_to_fall",
            useTooProudToFall: false,
          },
        },
      ],
    };
  }

  if (kind === "serpent_moon_defense") {
    const maxSin = Math.max(0, Math.min(6, Number(payload.maxSinAvailable ?? 0)));
    const tiers: Array<0 | 2 | 4 | 6> = [0, 2, 4, 6].filter(
      (v): v is 0 | 2 | 4 | 6 => v <= maxSin
    );
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Blessing of the Serpent Moon",
      detail: `${actorLabel} targets ${targetLabel}. Spend 2/4/6 Sin for −1D/−2D/−3D to hit?`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: tiers.map((sin) => ({
        id: `sm_${sin}`,
        label:
          sin === 0
            ? "0 Sin (Decline)"
            : `Spend ${sin} Sin (−${sin / 2}D to hit)`,
        tone: sin === 2 ? "primary" : "secondary",
        packet: {
          type: "resolve_reaction",
          side,
          reactionId: rx.id,
          kind: "serpent_moon_defense",
          serpentMoonSinSpent: sin,
        },
      })),
    };
  }

  if (kind === "bow_of_lethe_mode") {
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Fell Arrows (Bow of Lethe)",
      detail: `${actorLabel} fires Bow of Lethe at ${targetLabel || "target"}. Choose Fell Arrows mode:`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: [
        {
          id: "injury_dice",
          label: "+1 INJURY DICE",
          tone: "primary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "bow_of_lethe_mode",
            bowOfLetheMode: "injury_dice",
          },
        },
        {
          id: "ignore_armour",
          label: "IGNORE ARMOUR",
          tone: "secondary",
          packet: {
            type: "resolve_reaction",
            side,
            reactionId: rx.id,
            kind: "bow_of_lethe_mode",
            bowOfLetheMode: "ignore_armour",
          },
        },
      ],
    };
  }

  if (kind === "scatter_direction") {
    const dirs: Array<[number, string]> = [
      [0, "N (0°)"],
      [45, "NE (45°)"],
      [90, "E (90°)"],
      [135, "SE (135°)"],
      [180, "S (180°)"],
      [225, "SW (225°)"],
      [270, "W (270°)"],
      [315, "NW (315°)"],
    ];
    return {
      reactionId: rx.id,
      kind,
      awaitingSide: side,
      title: "Scatter Direction",
      detail: `Choose scatter direction for ${actorLabel}'s missed BLAST attack:`,
      actorUnitId: rx.actorUnitId,
      targetUnitId: rx.targetUnitId ?? null,
      choices: dirs.map(([deg, lbl]) => ({
        id: `deg_${deg}`,
        label: lbl,
        tone: "secondary",
        packet: {
          type: "resolve_reaction",
          side,
          reactionId: rx.id,
          kind: "scatter_direction",
          scatterAngleDeg: deg,
        },
      })),
    };
  }

  return null;
}

function extractPacketActorUnitId(
  state: MatchState,
  packet: MatchActionPacket
): string | null {
  if ("unitId" in packet && typeof packet.unitId === "string" && packet.unitId) {
    return packet.unitId;
  }
  if (packet.type === "switch_fireteam_member") {
    return packet.toUnitId;
  }
  if (packet.type === "switch_joint_active_unit") {
    return packet.unitId;
  }
  if (state.activeActivation?.unitId) {
    return state.activeActivation.unitId;
  }
  return null;
}

function humanizeRawOutcomeEnum(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return "Resolved";
  if (/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(cleaned)) {
    return cleaned
      .split("_")
      .map((part) =>
        part.length > 0 ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ""
      )
      .join(" ");
  }
  return cleaned;
}

function extractMarkerDeltaHint(
  kind: "blood" | "infection" | "sin",
  ctx?: {
    bloodPlaced?: number;
    sinGainedByAttacker?: number;
    outcomeLabel?: string;
    notes?: readonly string[];
  }
): number {
  if (kind === "blood" && typeof ctx?.bloodPlaced === "number" && ctx.bloodPlaced > 0) {
    return Math.round(ctx.bloodPlaced);
  }
  if (
    kind === "sin" &&
    typeof ctx?.sinGainedByAttacker === "number" &&
    ctx.sinGainedByAttacker > 0
  ) {
    return Math.round(ctx.sinGainedByAttacker);
  }
  const haystack = [ctx?.outcomeLabel ?? "", ...(ctx?.notes ?? [])].join(" ");
  const re =
    kind === "blood"
      ? /\+(\d+)\s*blood\b/i
      : kind === "infection"
      ? /\+(\d+)\s*infect(?:ion)?\b/i
      : /\+(\d+)\s*sin\b/i;
  const m = haystack.match(re);
  if (m) {
    const parsed = Number.parseInt(m[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 1;
}

export function formatInjuryOutcomeBadge(
  rawOutcome: string,
  ctx?: {
    bloodPlaced?: number;
    sinGainedByAttacker?: number;
    outcomeLabel?: string;
    notes?: readonly string[];
  }
): string {
  switch (rawOutcome.trim().toUpperCase()) {
    case "OUT_OF_ACTION":
      return "☠ OoA";
    case "DOWN":
    case "TAKEN_DOWN":
      return "↓ Down";
    case "MINOR":
    case "MINOR_HIT":
      return "🩸 Minor";
    case "NO_EFFECT":
      return "🛡 No Effect";
    case "BLOOD_ONLY": {
      const n = extractMarkerDeltaHint("blood", ctx);
      return `🩸 +${n} Blood`;
    }
    case "INFECTION_ONLY": {
      const n = extractMarkerDeltaHint("infection", ctx);
      return `☣ +${n} Infection`;
    }
    case "SIN_ONLY": {
      const n = extractMarkerDeltaHint("sin", ctx);
      return `😈 +${n} Sin`;
    }
    case "NO_ROLL":
      return "Auto (No Roll)";
    case "AUTO_HIT":
    case "AUTO_SUCCESS":
      return "Auto-Hit";
    case "CRITICAL":
      return "Crit";
    case "SUCCESS":
      return "Hit";
    case "FAIL":
      return "Miss";
    case "FUMBLE":
      return "Fumble";
    default:
      return humanizeRawOutcomeEnum(rawOutcome);
  }
}

export function formatBotActivationStepLabel(
  beforeState: MatchState,
  afterState: MatchState,
  ruleset: RulesetConstants,
  packet: MatchActionPacket,
  rawSummary: string
): string | null {
  switch (packet.type) {
    case "start_activation":
    case "end_activation":
      return null;
    case "stand_up_decision":
      return packet.decision === "stay_down" ? "Stayed Down" : "Stood Up";
    case "attempt_dash":
      return /fail/i.test(rawSummary) ? "Failed Risky Dash" : "Dashed";
    case "declare_charge":
      return "Charged";
    case "move_unit":
      return packet.mode === "charge"
        ? "Charged"
        : packet.mode === "retreat"
        ? "Retreated"
        : packet.mode === "dash"
        ? "Dashed"
        : "Moved";
    case "declare_attack": {
      const act = extractUnitCombatActions(
        beforeState,
        ruleset,
        packet.unitId
      ).find((a) => a.actionKey === packet.actionKey);
      const weaponName = act?.shortLabel ?? packet.actionKey;
      const verb =
        act?.actionMode === "spell"
          ? "Cast"
          : act?.isMeleeAttack
          ? "Fought"
          : "Shot";

      const prevTopRollId = beforeState.rollLog[0]?.id ?? null;
      const newRolls = [];
      for (const r of afterState.rollLog) {
        if (r.id === prevTopRollId) break;
        newRolls.push(r);
      }
      const prevTopCombatId = beforeState.combatLog?.[0]?.id ?? null;
      const newCombatEntries = [];
      for (const c of afterState.combatLog ?? []) {
        if (c.id === prevTopCombatId) break;
        newCombatEntries.push(c);
      }

      const actionRoll = newRolls.find((r) => r.mode === "action") ?? null;
      const injuryRoll =
        newRolls.find((r) => r.mode === "injury" || r.mode === "bloodbath") ??
        null;
      const latestEntry = newCombatEntries[0] ?? null;

      // Explicit missed Hit Roll (only when an actual Hit Roll failed or fumbled)
      if (
        latestEntry &&
        (latestEntry.actionOutcome === "FAIL" ||
          latestEntry.actionOutcome === "FUMBLE")
      ) {
        const missWord =
          latestEntry.actionOutcome === "FUMBLE" ? "Fumble" : "Miss";
        if (actionRoll) {
          const modSuffix =
            actionRoll.diceMod !== 0
              ? ` (${formatSignedInt(actionRoll.diceMod)}D)`
              : "";
          return `${verb} ${weaponName} → ${missWord} ${actionRoll.total}${modSuffix}`;
        }
        return typeof latestEntry.actionTotal === "number"
          ? `${verb} ${weaponName} → ${missWord} ${latestEntry.actionTotal}`
          : `${verb} ${weaponName} → ${missWord}`;
      }

      // Auto-hit / direct Injury Roll (e.g. Light of Samael, Flamethrower, Vomitus): NEVER label as "Miss"!
      const isAutoHitOrNoActionRoll =
        !actionRoll ||
        latestEntry?.actionOutcome === "NO_ROLL" ||
        latestEntry?.actionOutcome === "AUTO_SUCCESS";

      if (isAutoHitOrNoActionRoll) {
        const primaryTarget = latestEntry?.targets?.[0] ?? null;
        if (primaryTarget) {
          const injOutcomeTag = formatInjuryOutcomeBadge(
            primaryTarget.outcome,
            primaryTarget
          );
          const injTotal =
            typeof primaryTarget.injuryTotal === "number"
              ? primaryTarget.injuryTotal
              : injuryRoll?.total;
          const modSuffix =
            injuryRoll && injuryRoll.diceMod !== 0
              ? ` (${formatSignedInt(injuryRoll.diceMod)}D)`
              : "";
          return typeof injTotal === "number"
            ? `${verb} ${weaponName} → ${injOutcomeTag} ${injTotal}${modSuffix}`
            : `${verb} ${weaponName} → ${injOutcomeTag}`;
        }
        if (injuryRoll) {
          const injOutcomeTag = formatInjuryOutcomeBadge(injuryRoll.outcome);
          const modSuffix =
            injuryRoll.diceMod !== 0
              ? ` (${formatSignedInt(injuryRoll.diceMod)}D)`
              : "";
          return `${verb} ${weaponName} → ${injOutcomeTag} ${injuryRoll.total}${modSuffix}`;
        }
        if (
          latestEntry &&
          (latestEntry.actionOutcome === "NO_ROLL" ||
            latestEntry.actionOutcome === "AUTO_SUCCESS" ||
            latestEntry.actionOutcome === "SUCCESS" ||
            latestEntry.actionOutcome === "CRITICAL")
        ) {
          return `${verb} ${weaponName} → Hit`;
        }
      }

      if (actionRoll) {
        const outcomeWord =
          actionRoll.outcome === "CRITICAL"
            ? "Crit"
            : actionRoll.outcome === "SUCCESS"
            ? "Hit"
            : "Miss";
        const modSuffix =
          actionRoll.diceMod !== 0
            ? ` (${formatSignedInt(actionRoll.diceMod)}D)`
            : "";
        const primaryTarget = latestEntry?.targets?.[0] ?? null;
        const targetOutcome = primaryTarget?.outcome;
        const targetSuffix =
          outcomeWord !== "Miss" && targetOutcome
            ? ` (${formatInjuryOutcomeBadge(targetOutcome, primaryTarget ?? undefined)})`
            : "";
        return `${verb} ${weaponName} → ${outcomeWord} ${actionRoll.total}${modSuffix}${targetSuffix}`;
      }
      return `${verb} ${weaponName}`;
    }
    case "cast_left_hand_path":
      return "Cast Left-Hand Path";
    case "cast_slavemaster":
      return `Slavemaster (${packet.command})`;
    case "cast_goetic_spell": {
      const cleaned = rawSummary.replace(/^🌀\s*/, "").replace(/^\[[^\]]+\]\s*/, "").trim();
      return cleaned || "Cast Goetic Spell";
    }
    case "unit_special_action": {
      const cleaned = rawSummary.replace(/^\[[^\]]+\]\s*/, "").trim();
      return cleaned || humanizeRawOutcomeEnum(packet.actionId.toUpperCase());
    }
    case "arm_taedium_operandi":
      return "Armed Taedium";
    case "break_vessel":
      return "Broke Vessel";
    case "use_wind_amulet":
      return 'Wind Amulet (+3" M)';
    case "defer_activation":
      return "Deferred";
    default:
      return null;
  }
}

/**
 * Memoized Sparring Bot Preview Cache (60fps Canvas Safety):
 * Strictly computes `chooseNextMatchAction` AT MOST ONCE per committed `EngineStore` state revision.
 * Also tracks the bot's latest completed activation for the `🤖 Last Bot Action` spotlight pill
 * and clears stale bot selection cleanly on Bot-to-Human turn handoff.
 */
export class MemoizedAiPreviewCache {
  private cachedRevision = -1;
  private cachedPreview: CachedAiPreview | null = null;
  private computeCount = 0;

  private pendingBotActivation: {
    side: Side;
    unitId: string;
    unitCode: string;
    unitName: string;
    turn: number;
    steps: string[];
  } | null = null;
  private lastBotAction: LastBotActionRecord | null = null;
  private lastBotActionDismissed = false;

  getComputeCount(): number {
    return this.computeCount;
  }

  syncLastBotAction(store: EngineStore): LastBotActionRecord | null {
    const status = evaluateLastBotActionLifecycle({
      record: this.lastBotAction,
      dismissed: this.lastBotActionDismissed,
      state: store.getState(),
      undoCount: store.getUndoCount(),
    });
    if (status === "clear_reset_or_undo") {
      this.clearLastBotAction();
      return null;
    }
    if (status === "dismiss_human_activation") {
      this.lastBotActionDismissed = true;
      return null;
    }
    if (status === "none") return null;
    return this.lastBotAction;
  }

  getLastBotAction(store?: EngineStore): LastBotActionRecord | null {
    if (store) {
      return this.syncLastBotAction(store);
    }
    if (this.lastBotActionDismissed) return null;
    return this.lastBotAction;
  }

  dismissLastBotAction(): void {
    this.lastBotActionDismissed = true;
  }

  clearLastBotAction(): void {
    this.pendingBotActivation = null;
    this.lastBotAction = null;
    this.lastBotActionDismissed = false;
  }

  getPreview(store: EngineStore): CachedAiPreview | null {
    const rev = store.getStateRevision();
    if (rev === this.cachedRevision) {
      return this.cachedPreview;
    }

    this.cachedRevision = rev;
    const state = store.getState();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;
    if (!cfg || !sc || sc.phase === "game_over") {
      if (!cfg) {
        this.clearLastBotAction();
      }
      this.cachedPreview = null;
      return null;
    }

    const ruleset = store.getRuleset();
    const awaitingSide = getAwaitingSide(state, ruleset);
    if (!awaitingSide || !isSideAiControlled(state, awaitingSide)) {
      this.cachedPreview = null;
      return null;
    }

    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const decision = chooseNextMatchAction(state, awaitingSide, {
      ruleset,
      descriptor,
    });
    const overlay = buildBotActionOverlaySpec(state, ruleset, decision);
    this.computeCount += 1;

    this.cachedPreview = {
      stateRevision: rev,
      awaitingSide,
      decision,
      overlay,
      headline: overlay.label,
    };
    return this.cachedPreview;
  }

  confirmCurrentPreview(
    store: EngineStore
  ):
    | {
        ok: true;
        summary: string;
        packet: MatchActionPacket;
        handedOffToHuman: boolean;
      }
    | { ok: false; reason: string } {
    const preview = this.getPreview(store);
    if (!preview) {
      return { ok: false, reason: "No pending Sparring Bot action to confirm." };
    }
    return this.applyPacket(store, preview.decision.packet);
  }

  applyPacket(
    store: EngineStore,
    packet: MatchActionPacket
  ):
    | {
        ok: true;
        summary: string;
        packet: MatchActionPacket;
        handedOffToHuman: boolean;
      }
    | { ok: false; reason: string } {
    const beforeState = store.getState();
    const cfg = beforeState.matchConfig;
    if (!cfg) {
      return { ok: false, reason: "No active scenario match." };
    }
    const ruleset = store.getRuleset();
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const res = applyMatchAction(beforeState, packet, ruleset, descriptor);
    if (!res.ok) {
      return { ok: false, reason: res.reason };
    }

    const afterState = res.state;
    const wasBotSide = isSideAiControlled(beforeState, packet.side);
    const nextAwaitingSide = getAwaitingSide(afterState, ruleset);
    const handedOffToHuman = Boolean(
      wasBotSide &&
        nextAwaitingSide &&
        !isSideAiControlled(afterState, nextAwaitingSide)
    );

    // Track completed Bot activations for the `🤖 Last Bot Action` spotlight pill
    if (wasBotSide && beforeState.scenarioState?.phase === "activation") {
      const actorUnitId = extractPacketActorUnitId(beforeState, packet);
      const actorProf = findUnitProfile(beforeState, actorUnitId);
      if (actorProf) {
        if (
          !this.pendingBotActivation ||
          this.pendingBotActivation.unitId !== actorProf.id ||
          packet.type === "start_activation"
        ) {
          this.pendingBotActivation = {
            side: packet.side,
            unitId: actorProf.id,
            unitCode: actorProf.code,
            unitName: actorProf.name,
            turn: beforeState.turn,
            steps: [],
          };
        }
      }
      const stepLabel = formatBotActivationStepLabel(
        beforeState,
        afterState,
        ruleset,
        packet,
        res.summary
      );
      if (stepLabel && this.pendingBotActivation) {
        const lastStep =
          this.pendingBotActivation.steps[
            this.pendingBotActivation.steps.length - 1
          ];
        if (lastStep !== stepLabel) {
          this.pendingBotActivation.steps.push(stepLabel);
        }
      }

      const activationCompleted =
        packet.type === "end_activation" ||
        packet.type === "defer_activation" ||
        (afterState.activeActivation === null &&
          (beforeState.activeActivation !== null ||
            this.pendingBotActivation !== null));

      if (activationCompleted) {
        const recUnitId = this.pendingBotActivation?.unitId ?? actorProf?.id ?? null;
        const recCode = this.pendingBotActivation?.unitCode ?? actorProf?.code ?? null;
        const recName = this.pendingBotActivation?.unitName ?? actorProf?.name ?? null;
        const steps = this.pendingBotActivation?.steps ?? (stepLabel ? [stepLabel] : []);
        const actionDetail =
          steps.length > 0 ? steps.join(" + ") : "Held position";
        const summaryText =
          recCode && recName
            ? `[${recCode}] ${recName} — ${actionDetail}`
            : actionDetail;
        this.lastBotAction = {
          side: packet.side,
          unitId: recUnitId,
          unitCode: recCode,
          unitName: recName,
          steps: [...steps],
          summaryText,
          turn: beforeState.turn,
          completedAtRev: store.getStateRevision() + 1,
          matchSeed: afterState.matchConfig?.seed ?? beforeState.matchConfig?.seed ?? null,
        };
        this.lastBotActionDismissed = false;
        this.pendingBotActivation = null;
      }
    }

    store.replaceMatchState(afterState);

    if (
      this.lastBotAction &&
      this.lastBotAction.completedAtUndoCount === undefined
    ) {
      this.lastBotAction.completedAtUndoCount = store.getUndoCount();
    }

    // Bot-to-Human Turn Handoff: clear active canvas selection if stuck on an exhausted bot unit
    if (
      handedOffToHuman &&
      afterState.scenarioState?.phase === "activation" &&
      !afterState.activeActivation
    ) {
      const curSel = store.getSelection();
      if (curSel?.kind === "unit") {
        const selProf = findUnitProfile(afterState, curSel.id);
        if (selProf && isSideAiControlled(afterState, selProf.side)) {
          store.selectEntity(null);
        }
      }
    }

    return { ok: true, summary: res.summary, packet, handedOffToHuman };
  }

  /**
   * Steps through remaining consecutive Bot deployment placements (including Bot DZ roll-off if active)
   * and commits the entire wave in a single Undo-compatible `replaceMatchState` snapshot.
   */
  autoDeployBotSteps(
    store: EngineStore,
    maxSteps = 48
  ): {
    ok: boolean;
    stepsApplied: number;
    summaries: string[];
    finalPhase: string;
    reason?: string;
  } {
    const initialState = store.getState();
    const cfg = initialState.matchConfig;
    const sc = initialState.scenarioState;
    if (!cfg || !sc) {
      return {
        ok: false,
        stepsApplied: 0,
        summaries: [],
        finalPhase: "sandbox",
        reason: "No active scenario match.",
      };
    }

    const ruleset = store.getRuleset();
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    let working = structuredClone(initialState);
    const summaries: string[] = [];

    for (let i = 0; i < maxSteps; i++) {
      const phase = working.scenarioState?.phase;
      if (
        phase !== "deployment" &&
        phase !== "deployment_rolloff" &&
        phase !== "post_deploy_secret"
      ) {
        break;
      }
      const awaiting = getAwaitingSide(working, ruleset);
      if (!awaiting || !isSideAiControlled(working, awaiting)) {
        break;
      }
      const decision = chooseNextMatchAction(working, awaiting, {
        ruleset,
        descriptor,
      });
      if (decision.packet.type === "swap_dz_sides") {
        // Defensive guard: never auto-loop on non-advancing DZ swaps during dz_rolloff
        break;
      }
      const res = applyMatchAction(working, decision.packet, ruleset, descriptor);
      if (!res.ok) {
        return {
          ok: false,
          stepsApplied: summaries.length,
          summaries,
          finalPhase: working.scenarioState?.phase ?? "sandbox",
          reason: res.reason,
        };
      }
      working = res.state;
      summaries.push(res.summary);
    }

    if (summaries.length > 0) {
      snapDeployedUnitsToWalkableSurfaceZ(working, ruleset);
      store.replaceMatchState(working);
    }

    return {
      ok: true,
      stepsApplied: summaries.length,
      summaries,
      finalPhase: store.getState().scenarioState?.phase ?? "sandbox",
    };
  }
}

/**
 * Ensures every deployed unit's resting elevation `z` matches the true walkable
 * terrain surface elevation at `(x, y)` (matching manual `Auto-Z` deployment).
 */
export function snapDeployedUnitsToWalkableSurfaceZ(
  draft: MatchState,
  ruleset: RulesetConstants
): void {
  const impassableTag = ruleset.movement.impassableTag || "impassable";
  for (const unit of Object.values(draft.units)) {
    const surfaceZ = roundCoord(
      getTerrainFloorAtPoint({ x: unit.x, y: unit.y }, draft.terrain, impassableTag)
    );
    if (Math.abs(unit.z - surfaceZ) > 1e-3) {
      unit.z = surfaceZ;
    }
  }
}

function findLegalFallbackDeployPacket(
  state: MatchState,
  ruleset: RulesetConstants,
  descriptor: ReturnType<typeof getScenarioDescriptor>,
  unit: UnitProfile
): MatchActionPacket | null {
  const sc = state.scenarioState;
  const dep = sc?.deployment;
  if (!dep) return null;

  const ownDz = state.deploymentZones.find((d) => d.side === unit.side);
  const bw = state.board.width;
  const bh = state.board.height;
  const dzMinY = ownDz
    ? Math.min(...ownDz.points.map((p) => p.y))
    : unit.side === "south"
    ? 0
    : bh - 6;
  const dzMaxY = ownDz
    ? Math.max(...ownDz.points.map((p) => p.y))
    : unit.side === "south"
    ? 6
    : bh;
  const cls = descriptor.classifyDeploymentUnit(state, ruleset, unit);
  const isInfil = cls.isInfiltrator;
  if (isInfil && dep.wave === "infiltrator") {
    const bestInfil = findBestSpecialInfiltratorPlacement(
      state,
      ruleset,
      descriptor,
      unit
    );
    if (bestInfil) {
      return {
        type: "deploy_unit",
        side: unit.side,
        unitId: unit.id,
        x: bestInfil.x,
        y: bestInfil.y,
        z: bestInfil.z,
        rot: bestInfil.rot,
        useNormalFallback: !bestInfil.deployedViaSpecialInfiltrator,
        useMartyrdomPills: true,
      };
    }
  }
  const band = isInfil ? dep.infiltratorBandInches ?? 6 : 0;
  const useNormalFallback =
    isInfil && (dep.infiltratorMode === "normal" || dep.wave === "standard");
  const defaultRot = unit.side === "south" ? 0 : 180;
  const trenchTag = ruleset.movement.trenchTag || "trench";
  const dangerousTag = ruleset.movement.dangerousTag ?? "dangerous";

  const yCandidates: number[] = [];
  if (unit.side === "south") {
    if (isInfil) {
      for (let y = dzMaxY + band - 0.8; y >= dzMaxY + 0.6; y -= 0.9) {
        yCandidates.push(roundCoord(y));
      }
    }
    for (let y = dzMaxY - 0.8; y >= dzMinY + 0.7; y -= 0.9) {
      yCandidates.push(roundCoord(y));
    }
  } else {
    if (isInfil) {
      for (let y = dzMinY - band + 0.8; y <= dzMinY - 0.6; y += 0.9) {
        yCandidates.push(roundCoord(y));
      }
    }
    for (let y = dzMinY + 0.8; y <= dzMaxY - 0.7; y += 0.9) {
      yCandidates.push(roundCoord(y));
    }
  }

  for (const avoidDangerous of [true, false]) {
    for (const cy of yCandidates) {
      for (let gx = 1.2; gx <= bw - 1.2 + 1e-4; gx += 1.0) {
        const cx = roundCoord(gx);
        const res = validateDeploymentPlacement(state, ruleset, descriptor, {
          unitId: unit.id,
          x: cx,
          y: cy,
          rot: defaultRot,
          useNormalFallback,
        });
        if (!res.ok) continue;

        const fp = { center: { x: cx, y: cy }, rot: res.rot, base: unit.base };
        if (
          !isFootprintCleanAgainstSunkenTrenches(
            fp,
            res.z,
            state.terrain,
            trenchTag
          )
        ) {
          continue;
        }
        if (
          avoidDangerous &&
          doesFootprintTouchDangerousTerrain(fp, state.terrain, dangerousTag)
        ) {
          continue;
        }

        const insideOwnDz = Boolean(
          ownDz && pointInPolygon({ x: cx, y: cy }, ownDz.points)
        );
        if (isInfil && !insideOwnDz) {
          const block16 = findBlockingEnemyInfiltratorExclusion16(
            state,
            ruleset,
            unit,
            { x: cx, y: cy, z: res.z, rot: res.rot },
            (ep, cat) => (unitHasRedBrigadeGuardDog(ep, cat) ? "Guard Dog" : null)
          );
          if (block16) continue;
          const block12 = findBlockingEnemyGuardianForInfiltrator(
            state,
            ruleset,
            unit.side,
            cx,
            cy,
            res.z,
            unit.base
          );
          if (block12) continue;
        }

        return {
          type: "deploy_unit",
          side: unit.side,
          unitId: unit.id,
          x: cx,
          y: cy,
          z: res.z,
          rot: res.rot,
          useNormalFallback,
          useMartyrdomPills: true,
        };
      }
    }
  }
  return null;
}

/**
 * Legally auto-deploys all remaining Stage 1 (non-Infiltrators) and Stage 2 (`INFILTRATOR`)
 * models for both sides in a single `Ctrl+Z`-undoable store dispatch.
 * Respects `0.00"` DZ rim clamping, `16"` anti-Infiltrator bubbles (`Guard Dog` / `eq_binoculars`),
 * `12"` Guardian exclusion, `-2"` sunken trench floor checks, and walkable terrain surface `z` snapping.
 * When playing against a `Sparring Bot` (or `advanceToActivation: true`), also resolves Turn 1 Initiative
 * cleanly so the match lands in Turn 1 Activation 1 (`phase === "activation"`).
 */
export function autoDeployRemainingMatchUnits(
  store: EngineStore,
  opts?: { advanceToActivation?: boolean }
): AutoDeployRemainingResult {
  const initialState = store.getState();
  const cfg = initialState.matchConfig;
  const sc = initialState.scenarioState;
  const ruleset = store.getRuleset();

  if (!cfg || !sc || sc.phase !== "deployment") {
    return {
      ok: false,
      deployedCount: 0,
      undeployedActiveCount: 0,
      finalPhase: sc?.phase ?? "sandbox",
      firstSide: getAwaitingSide(initialState, ruleset) ?? "south",
      reason: "Match is not in the Deployment phase.",
    };
  }

  const descriptor = getScenarioDescriptor(cfg.scenarioId);
  let working = structuredClone(initialState);
  const beforeDeployedCount = Object.keys(working.units).length;

  let guard = 0;
  while (working.scenarioState?.phase === "deployment" && guard < 96) {
    guard += 1;
    const awaiting = getAwaitingSide(working, ruleset);
    if (!awaiting) break;

    const decision = chooseNextMatchAction(working, awaiting, {
      ruleset,
      descriptor,
    });
    const primaryRes = applyMatchAction(
      working,
      decision.packet,
      ruleset,
      descriptor
    );
    if (primaryRes.ok) {
      working = primaryRes.state;
      continue;
    }

    // Try a thorough legal fallback candidate (respecting 16"/12" anti-Infiltrator bubbles & elevated surface Z)
    const step = getEligibleBenchUnitsForCurrentStep(
      working,
      ruleset,
      descriptor
    );
    const nextUnit = step?.units[0];
    if (nextUnit) {
      const fallbackPkt = findLegalFallbackDeployPacket(
        working,
        ruleset,
        descriptor,
        nextUnit
      );
      if (fallbackPkt) {
        const fbRes = applyMatchAction(
          working,
          fallbackPkt,
          ruleset,
          descriptor
        );
        if (fbRes.ok) {
          working = fbRes.state;
          continue;
        }
      }
    }

    const bulkFallback = applyMatchAction(
      working,
      { type: "auto_deploy_remaining", side: awaiting },
      ruleset,
      descriptor
    );
    if (!bulkFallback.ok) {
      return {
        ok: false,
        deployedCount: Math.max(
          0,
          Object.keys(working.units).length - beforeDeployedCount
        ),
        undeployedActiveCount:
          working.rosters.south.profiles.length +
          working.rosters.north.profiles.length -
          Object.keys(working.units).length,
        finalPhase: working.scenarioState?.phase ?? "sandbox",
        firstSide: getAwaitingSide(working, ruleset) ?? "south",
        reason: bulkFallback.reason,
      };
    }
    working = bulkFallback.state;
  }

  snapDeployedUnitsToWalkableSurfaceZ(working, ruleset);

  // If deployment transitioned into `post_deploy_secret`, auto-dispatch ONLY for Sparring Bot ("ai") sides
  // so human players always choose their own Secret Intel (unless `opts?.autoSelectSecretIntel === true`).
  let secretGuard = 0;
  while (working.scenarioState?.phase === "post_deploy_secret" && secretGuard < 4) {
    secretGuard += 1;
    const awaiting = getAwaitingSide(working, ruleset);
    if (!awaiting) break;
    if (!isSideAiControlled(working, awaiting)) {
      break;
    }
    const secretDecision = chooseNextMatchAction(working, awaiting, {
      ruleset,
      descriptor,
    });
    const secretRes = applyMatchAction(
      working,
      secretDecision.packet,
      ruleset,
      descriptor
    );
    if (!secretRes.ok) break;
    working = secretRes.state;
  }

  const hasBotSide =
    isSideAiControlled(working, "south") || isSideAiControlled(working, "north");
  const shouldAdvanceToActivation =
    opts?.advanceToActivation === true ||
    (opts?.advanceToActivation !== false && hasBotSide);

  if (shouldAdvanceToActivation) {
    let initGuard = 0;
    while (working.scenarioState?.phase === "initiative" && initGuard < 8) {
      initGuard += 1;
      const awaiting = getAwaitingSide(working, ruleset) ?? "south";
      const initDecision = chooseNextMatchAction(working, awaiting, {
        ruleset,
        descriptor,
      });
      const initRes = applyMatchAction(
        working,
        initDecision.packet,
        ruleset,
        descriptor
      );
      if (!initRes.ok) break;
      working = initRes.state;
    }
  }

  const afterDeployedCount = Object.keys(working.units).length;
  const totalProfiles =
    working.rosters.south.profiles.length +
    working.rosters.north.profiles.length;
  const undeployedActiveCount = Math.max(0, totalProfiles - afterDeployedCount);
  const firstSide: Side =
    getAwaitingSide(working, ruleset) ?? working.activeSide ?? "south";

  store.clearCanvasPickMode();
  store.setHoveredDeployUnitId(null);
  store.replaceMatchState(working);

  return {
    ok: undeployedActiveCount === 0,
    deployedCount: Math.max(0, afterDeployedCount - beforeDeployedCount),
    undeployedActiveCount,
    finalPhase: working.scenarioState?.phase ?? "sandbox",
    firstSide,
  };
}

export interface HumanDispatchLockStatus {
  locked: boolean;
  reason: string | null;
}

/**
 * Pure human gameplay dispatch lock (`M7F.1`):
 * Locks human gameplay action dispatch (canvas unit/pick commits, `ActivationBar`,
 * `CombatPanel`) whenever a `"bot"` controller owns the active turn/phase/pending-reaction
 * OR a Bot beat timer is currently in flight AND `refereeOverride === false`.
 * Always leaves camera pan/zoom, `Tab` X-Ray, unit inspection, `#tb-fx-speed`,
 * `F1`/`?` Help, `🐛 Report Bug`, and `Ctrl+Z` / reset controls responsive.
 */
export function isHumanGameplayDispatchLocked(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  refereeOverride: boolean;
  botBeatInFlight?: boolean;
}): HumanDispatchLockStatus {
  const { state, ruleset, refereeOverride, botBeatInFlight = false } = input;
  if (refereeOverride) {
    return { locked: false, reason: null };
  }
  if (botBeatInFlight) {
    return {
      locked: true,
      reason:
        "Sparring Bot beat in flight — wait for the step to settle or enable Referee Override.",
    };
  }
  const cfg = state.matchConfig;
  const sc = state.scenarioState;
  if (!cfg || !sc) {
    return { locked: false, reason: null };
  }
  if (sc.phase === "terrain_review" || sc.phase === "game_over") {
    return { locked: false, reason: null };
  }
  const awaitingSide = getAwaitingSide(state, ruleset);
  if (awaitingSide && isSideAiControlled(state, awaitingSide)) {
    return {
      locked: true,
      reason:
        "Sparring Bot owns the active turn — confirm Bot action (Space), Take Control, or enable Referee Override.",
    };
  }
  return { locked: false, reason: null };
}

export type BotBeatKind = "activate_or_phase" | "move" | "combat_or_action";

export function classifyPacketBotBeatKind(
  packet: Pick<MatchActionPacket, "type">
): BotBeatKind {
  switch (packet.type) {
    case "move_unit":
    case "declare_charge":
    case "attempt_dash":
    case "cast_left_hand_path":
      return "move";
    case "declare_attack":
    case "unit_special_action":
    case "cast_slavemaster":
    case "cast_goetic_spell":
    case "resolve_combat_scatter":
    case "resolve_combat_pre_injury":
    case "resolve_ledge_fall":
    case "resolve_combat_post_damage":
    case "resolve_retreat_free_strike":
    case "resolve_reaction":
    case "resolve_special_choice":
    case "break_vessel":
    case "use_wind_amulet":
    case "arm_taedium_operandi":
      return "combat_or_action";
    case "resolve_interrupt":
    default:
      return "activate_or_phase";
  }
}

export interface SparringBeatSchedulerOptions {
  getDelayMs?: (beatKind?: BotBeatKind) => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onBeatStateChanged?: (inFlight: boolean) => void;
}

/**
 * Cancellation-safe monotonic-generation beat scheduler for browser `Sparring Bot` pacing (`M7F.1` + `M7F.3`).
 * - Paces consecutive Bot steps using action-weighted `getDelayMs(beatKind)`
 *   (`440ms`/`740ms`/`960ms` at `1×`, halved at `2×`, `0ms` at `Instant` / Node).
 * - Every scheduled callback captures `generationId`; `cancelPendingBeats()` increments `generationId`
 *   and clears any live timeout so stale callbacks can NEVER fire after Undo, reset, reroll, or bench jump.
 */
export class SparringBeatScheduler {
  private generationId = 0;
  private activeTimer: unknown = null;
  private inFlight = false;
  private getDelayMsFn: (beatKind?: BotBeatKind) => number;
  private setTimerFn: (fn: () => void, ms: number) => unknown;
  private clearTimerFn: (handle: unknown) => void;
  private onBeatStateChanged?: (inFlight: boolean) => void;

  constructor(opts?: SparringBeatSchedulerOptions) {
    this.getDelayMsFn = opts?.getDelayMs ?? (() => 0);
    this.setTimerFn =
      opts?.setTimer ??
      ((fn, ms) =>
        typeof window !== "undefined" && typeof window.setTimeout === "function"
          ? window.setTimeout(fn, ms)
          : setTimeout(fn, ms));
    this.clearTimerFn =
      opts?.clearTimer ??
      ((handle) => {
        if (handle === null || handle === undefined) return;
        if (
          typeof window !== "undefined" &&
          typeof window.clearTimeout === "function"
        ) {
          window.clearTimeout(handle as number);
        } else {
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });
    this.onBeatStateChanged = opts?.onBeatStateChanged;
  }

  getGenerationId(): number {
    return this.generationId;
  }

  isBeatInFlight(): boolean {
    return this.inFlight;
  }

  cancelPendingBeats(): number {
    this.generationId += 1;
    const wasInFlight = this.inFlight;
    if (this.activeTimer !== null) {
      this.clearTimerFn(this.activeTimer);
      this.activeTimer = null;
    }
    this.inFlight = false;
    if (wasInFlight) {
      this.onBeatStateChanged?.(false);
    }
    return this.generationId;
  }

  scheduleBeat(callback: () => void, delayMsOverride?: number): number {
    if (this.activeTimer !== null) {
      this.clearTimerFn(this.activeTimer);
      this.activeTimer = null;
    }
    this.generationId += 1;
    const myGen = this.generationId;
    const rawDelay =
      typeof delayMsOverride === "number"
        ? delayMsOverride
        : this.getDelayMsFn();
    const delayMs =
      Number.isFinite(rawDelay) && rawDelay > 0 ? Math.round(rawDelay) : 0;

    if (delayMs <= 0) {
      const wasInFlight = this.inFlight;
      this.inFlight = false;
      if (wasInFlight) {
        this.onBeatStateChanged?.(false);
      }
      callback();
      return myGen;
    }

    const wasInFlight = this.inFlight;
    this.inFlight = true;
    if (!wasInFlight) {
      this.onBeatStateChanged?.(true);
    }
    this.activeTimer = this.setTimerFn(() => {
      if (this.generationId !== myGen) {
        return;
      }
      this.activeTimer = null;
      this.inFlight = false;
      this.onBeatStateChanged?.(false);
      callback();
    }, delayMs);
    return myGen;
  }

  /**
   * Executes up to `maxSteps` consecutive Bot actions separated by `getDelayMs()`.
   * At `0ms` (`Instant` / headless Node), runs synchronously with zero scheduled timers.
   */
  runConsecutiveBeats(input: {
    store: EngineStore;
    previewCache: MemoizedAiPreviewCache;
    maxSteps?: number;
    shouldContinue?: (
      nextPreview: CachedAiPreview,
      appliedCount: number,
      lastPacket: MatchActionPacket
    ) => boolean;
    onStepApplied?: (res: {
      summary: string;
      packet: MatchActionPacket;
      handedOffToHuman: boolean;
    }) => void;
    onStepError?: (reason: string) => void;
    onFinished?: (appliedCount: number) => void;
  }): number {
    const maxSteps = Math.max(1, input.maxSteps ?? 16);
    const startGen = this.cancelPendingBeats();
    let appliedCount = 0;

    const executeOneStep = (): void => {
      if (this.generationId !== startGen && appliedCount > 0) {
        return;
      }
      if (appliedCount >= maxSteps) {
        input.onFinished?.(appliedCount);
        return;
      }
      const res = input.previewCache.confirmCurrentPreview(input.store);
      if (!res.ok) {
        if (appliedCount === 0) {
          input.onStepError?.(res.reason);
        }
        input.onFinished?.(appliedCount);
        return;
      }
      appliedCount += 1;
      input.onStepApplied?.({
        summary: res.summary,
        packet: res.packet,
        handedOffToHuman: res.handedOffToHuman,
      });

      if (appliedCount >= maxSteps || res.handedOffToHuman) {
        input.onFinished?.(appliedCount);
        return;
      }

      const nextPreview = input.previewCache.getPreview(input.store);
      if (
        !nextPreview ||
        (input.shouldContinue &&
          !input.shouldContinue(nextPreview, appliedCount, res.packet))
      ) {
        input.onFinished?.(appliedCount);
        return;
      }

      const delay = this.getDelayMsFn(classifyPacketBotBeatKind(res.packet));
      if (!Number.isFinite(delay) || delay <= 0) {
        executeOneStep();
      } else {
        const scheduledGen = this.scheduleBeat(() => {
          if (this.generationId !== scheduledGen) return;
          runFromScheduledBeat(scheduledGen);
        }, delay);
      }
    };

    const runFromScheduledBeat = (expectedGen: number): void => {
      if (this.generationId !== expectedGen) return;
      if (appliedCount >= maxSteps) {
        input.onFinished?.(appliedCount);
        return;
      }
      const res = input.previewCache.confirmCurrentPreview(input.store);
      if (!res.ok) {
        input.onFinished?.(appliedCount);
        return;
      }
      appliedCount += 1;
      input.onStepApplied?.({
        summary: res.summary,
        packet: res.packet,
        handedOffToHuman: res.handedOffToHuman,
      });

      if (appliedCount >= maxSteps || res.handedOffToHuman) {
        input.onFinished?.(appliedCount);
        return;
      }

      const nextPreview = input.previewCache.getPreview(input.store);
      if (
        !nextPreview ||
        (input.shouldContinue &&
          !input.shouldContinue(nextPreview, appliedCount, res.packet))
      ) {
        input.onFinished?.(appliedCount);
        return;
      }

      const delay = this.getDelayMsFn(classifyPacketBotBeatKind(res.packet));
      if (!Number.isFinite(delay) || delay <= 0) {
        runFromScheduledBeat(expectedGen);
      } else {
        const nextGen = this.scheduleBeat(() => {
          if (this.generationId !== nextGen) return;
          runFromScheduledBeat(nextGen);
        }, delay);
      }
    };

    executeOneStep();
    return appliedCount;
  }
}
