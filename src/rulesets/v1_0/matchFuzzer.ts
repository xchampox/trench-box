import {
  areBasesOverlapping2D,
  baseSupportRadiusInWorldDir,
  isUnitNonBlocking,
} from "../../engine/geometry";
import {
  getAwaitingSide,
  initializeScenarioMatch,
  isFootprintCleanAgainstSunkenTrenches,
  type ScenarioDescriptor,
} from "../../engine/matchLoop";
import { createBlankMatchState } from "../../engine/state";
import type {
  BattlefieldArchetypeId,
  MatchState,
  MatchSymmetryMode,
  RulesetConstants,
  Side,
  UnitProfile,
} from "../../engine/types";
import { v1_0Ruleset } from "./index";
import { generateVerifiedBattlefield } from "./mapGen";
import {
  applyMatchAction,
  replayMatchActionLog,
  validateMatchActionPacketJson,
  type MatchActionPacket,
} from "./matchActions";
import { getScenarioDescriptor, listRegisteredScenarios } from "./scenarios/index";
import { instantiateStarterWarbandPreset } from "./starterPresets";
import { chooseNextMatchAction } from "./tacticalAi";

export interface FuzzMatchConfig {
  seed: number;
  scenarioId?: string;
  archetype: BattlefieldArchetypeId;
  symmetry: MatchSymmetryMode;
  boardSize?: 36 | 48;
  southPresetId: string;
  northPresetId: string;
  verifyReplayParity?: boolean;
  maxPacketsPerMatch?: number;
  maxPacketsPerActivation?: number;
  ruleset?: RulesetConstants;
  descriptor?: ScenarioDescriptor;
}

export interface FuzzMatchInitialBundle {
  seed: number;
  board: { width: number; height: number };
  archetype: BattlefieldArchetypeId;
  symmetry: MatchSymmetryMode;
  southRoster: { name: string; faction?: string; profiles: UnitProfile[] };
  northRoster: { name: string; faction?: string; profiles: UnitProfile[] };
  initialState: MatchState;
}

export interface ReplayParitySnapshot {
  phase: string;
  turn: number;
  vp: { south: number; north: number };
  deedsVp: { south: number; north: number };
  winner: NonNullable<MatchState["scenarioState"]>["winner"];
  units: Record<
    string,
    {
      x: number;
      y: number;
      z: number;
      rot: number;
      flags: string[];
      markers: Record<string, number>;
      stowedInUnitId?: string | null;
    }
  >;
}

export interface FuzzMatchResult {
  config: FuzzMatchConfig;
  ok: boolean;
  failureReason: string | null;
  totalPackets: number;
  maxPacketsInSingleActivation: number;
  finalTurn: number;
  finalPhase: string;
  winnerSide: Side | "draw" | null;
  winnerReason: string | null;
  vp: { south: number; north: number };
  deedsVp: { south: number; north: number };
  reactionsResolved: number;
  replayParityVerified: boolean;
  durationMs: number;
  actionLog: MatchActionPacket[];
  initialBundle: FuzzMatchInitialBundle;
  finalState: MatchState;
}

export interface FuzzSuiteReport {
  totalMatches: number;
  passedMatches: number;
  failedMatches: number;
  totalPackets: number;
  totalReactionsResolved: number;
  replayVerifiedCount: number;
  totalDurationMs: number;
  results: FuzzMatchResult[];
}

export function extractReplayParitySnapshot(state: MatchState): ReplayParitySnapshot {
  const units: ReplayParitySnapshot["units"] = {};
  for (const k of Object.keys(state.units).sort()) {
    const u = state.units[k];
    const markers: Record<string, number> = {};
    for (const mk of Object.keys(u.markers).sort()) {
      if (u.markers[mk]) markers[mk] = u.markers[mk];
    }
    units[k] = {
      x: u.x,
      y: u.y,
      z: u.z,
      rot: u.rot,
      flags: [...u.flags].sort(),
      markers,
      ...(u.stowedInUnitId ? { stowedInUnitId: u.stowedInUnitId } : {}),
    };
  }
  return {
    phase: state.scenarioState?.phase ?? "sandbox",
    turn: state.turn,
    vp: { south: state.vp.south, north: state.vp.north },
    deedsVp: { south: state.deedsVp.south, north: state.deedsVp.north },
    winner: state.scenarioState?.winner ?? null,
    units,
  };
}

export function buildProgressFingerprint(state: MatchState): string {
  const act = state.activeActivation;
  const ja = state.jointActivation;
  const sc = state.scenarioState;
  const cd = sc?.customData as
    | { fromBelow?: unknown; relicHunt?: unknown; supplyRaid?: unknown }
    | undefined;
  return (
    JSON.stringify(extractReplayParitySnapshot(state)) +
    `|${sc?.phase ?? ""}|${state.rngCursor ?? 0}|${act?.unitId ?? ""}|${act?.fireteamPartnerId ?? ""}|${act?.movementSlot ?? ""}|` +
    `${act?.moveUsedInches ?? 0}|${act?.moveActionClosed ?? false}|${act?.dashAttempted ?? false}|${act?.dashUsedInches ?? 0}|${act?.dashActionClosed ?? false}|` +
    `${act?.shootUsed ?? false}|${act?.fightUsed ?? false}|${(act?.fightWeaponsUsed ?? []).join(",")}|` +
    `${(act?.appliedTriggers ?? []).join(",")}|${(act?.spellsCastIds ?? []).join(",")}|` +
    `${ja ? `${ja.unitIds.join(",")}:${ja.endedUnitIds.join(",")}:${JSON.stringify(ja.hitsInflictedByUnitId)}` : ""}|` +
    `${(state.interruptStack ?? []).map((f) => `${f.frameId}:${f.kind}:${f.controllerSide}:${f.evadeSpec?.rolledAllowanceInches ?? ""}:${f.forcedMoveSpec?.maxInches ?? ""}`).join(";")}|` +
    `${state.offBoardReserves ? Object.entries(state.offBoardReserves).sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => `${id}:${r.side}:${r.minTurn}:${r.blockedTurn ?? ""}`).join(";") : ""}|` +
    `${state.forcedNextActivation ? `${state.forcedNextActivation.side}:${state.forcedNextActivation.unitId}:${state.forcedNextActivation.resumeSideAfter ?? ""}` : ""}|` +
    `${state.forcedFirstMoveCompulsion ? `${state.forcedFirstMoveCompulsion.targetSide}:${state.forcedFirstMoveCompulsion.towardsUnitId}:${state.forcedFirstMoveCompulsion.turn}` : ""}|` +
    `${Object.entries(state.units).filter(([, u]) => (u.disabledEquipmentIds?.length ?? 0) > 0).sort(([a], [b]) => a.localeCompare(b)).map(([id, u]) => `${id}:${u.disabledEquipmentIds!.join(",")}`).join(";")}|` +
    `${state.scenarioMarkers.map((m) => m.id).join(",")}|` +
    `${JSON.stringify(state.sidePools)}|` +
    `${state.pendingReaction?.id ?? ""}|${sc?.preDeployMarkers?.placedCount ?? 0}|` +
    `${sc?.deployment?.placedOrderUnitIds.length ?? 0}|` +
    `${(sc?.reinforcementQueueBySide?.south ?? []).length}:${(sc?.reinforcementQueueBySide?.north ?? []).length}|` +
    `${sc?.turnStartReinforcements?.deployedThisTurn.south ?? 0}:${sc?.turnStartReinforcements?.deployedThisTurn.north ?? 0}|` +
    `${sc?.postDeploySecret?.completedSides.south ?? ""}|${sc?.postDeploySecret?.completedSides.north ?? ""}|` +
    `${sc?.initiative?.morpheanMindDecided ?? ""}|${sc?.initiative?.decisionMade ?? ""}|` +
    `${sc?.moralePhase?.orderDecided ?? ""}|${sc?.moralePhase?.checkedSides.south ?? ""}|${sc?.moralePhase?.checkedSides.north ?? ""}|` +
    `${cd?.fromBelow ? JSON.stringify(cd.fromBelow) : ""}|` +
    `${cd?.relicHunt ? JSON.stringify(cd.relicHunt) : ""}|` +
    `${cd?.supplyRaid ? JSON.stringify(cd.supplyRaid) : ""}`
  );
}

function formatTailLog(log: readonly MatchActionPacket[]): string {
  return log
    .slice(-10)
    .map((p, i) => `  [${log.length - Math.min(10, log.length) + i}] ${JSON.stringify(p)}`)
    .join("\n");
}

function checkSpatialAndNumericIntegrity(state: MatchState, ruleset: RulesetConstants): string | null {
  if (
    !Number.isFinite(state.vp.south) || !Number.isFinite(state.vp.north) ||
    !Number.isFinite(state.deedsVp.south) || !Number.isFinite(state.deedsVp.north) ||
    !Number.isFinite(state.turn)
  ) {
    return "Non-finite VP/Turn metric detected.";
  }

  const alive: Array<{ profile: UnitProfile; x: number; y: number; z: number; rot: number }> = [];
  for (const side of ["south", "north"] as const) {
    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      if (!u) continue;
      if (!Number.isFinite(u.x) || !Number.isFinite(u.y) || !Number.isFinite(u.z) || !Number.isFinite(u.rot)) {
        return `Unit [${p.code}] has NaN/Infinity pose (${u.x}, ${u.y}, ${u.z}, ${u.rot}).`;
      }
      for (const [mk, mv] of Object.entries(u.markers)) {
        if (!Number.isFinite(mv) || mv < 0) return `Unit [${p.code}] has invalid marker ${mk}=${mv}.`;
      }
      if (isUnitNonBlocking(u, ruleset.statusFlags)) continue;

      const supX = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 1, y: 0 });
      const supY = baseSupportRadiusInWorldDir(u.rot, p.base, { x: 0, y: 1 });
      if (u.x < supX - 0.02 || u.x > state.board.width - supX + 0.02 || u.y < supY - 0.02 || u.y > state.board.height - supY + 0.02) {
        return `Unit [${p.code}] out of bounds at (${u.x}, ${u.y}).`;
      }
      if (!isFootprintCleanAgainstSunkenTrenches({ center: { x: u.x, y: u.y }, rot: u.rot, base: p.base }, u.z, state.terrain, ruleset.movement.trenchTag)) {
        return `Unit [${p.code}] straddles sunken trench rim at (${u.x}, ${u.y}, z=${u.z}).`;
      }
      alive.push({ profile: p, x: u.x, y: u.y, z: u.z, rot: u.rot });
    }
  }

  for (let i = 0; i < alive.length; i++) {
    for (let j = i + 1; j < alive.length; j++) {
      const a = alive[i];
      const b = alive[j];
      if (Math.abs(a.z - b.z) >= 2.0) continue;
      if (areBasesOverlapping2D({ center: { x: a.x, y: a.y }, rot: a.rot, base: a.profile.base }, { center: { x: b.x, y: b.y }, rot: b.rot, base: b.profile.base })) {
        return `Illegal base overlap between [${a.profile.code}] and [${b.profile.code}].`;
      }
    }
  }
  return null;
}

export function buildFuzzInitialMatch(config: FuzzMatchConfig): FuzzMatchInitialBundle {
  const ruleset = config.ruleset ?? v1_0Ruleset;
  const descriptor =
    config.descriptor ??
    getScenarioDescriptor(config.scenarioId ?? "claim_no_mans_land");
  const allowed = descriptor.allowedArchetypes;
  const effectiveArchetype: BattlefieldArchetypeId =
    allowed && allowed.length > 0 && !allowed.includes(config.archetype)
      ? descriptor.defaultArchetype
      : config.archetype;
  const boardSize = config.boardSize ?? 36;
  const generated = generateVerifiedBattlefield({
    board: { width: boardSize, height: boardSize },
    archetype: effectiveArchetype,
    symmetry: config.symmetry,
    seed: config.seed,
    ...(descriptor.mapLayout
      ? {
          scenarioLayout:
            descriptor.mapLayout as import("./mapGen").ScenarioMapLayout,
        }
      : {}),
    anchorClaimNoMansLandObjectives: descriptor.anchorObjectives ?? false,
    ruleset,
  });

  const southBuilt = instantiateStarterWarbandPreset(ruleset, config.southPresetId, "south", { deterministicIds: true });
  const northBuilt = instantiateStarterWarbandPreset(ruleset, config.northPresetId, "north", { deterministicIds: true });
  const southRoster = { name: southBuilt.name, faction: southBuilt.faction, profiles: southBuilt.profiles };
  const northRoster = { name: northBuilt.name, faction: northBuilt.faction, profiles: northBuilt.profiles };

  const initialState = createBlankMatchState(ruleset, generated.board);
  initializeScenarioMatch(initialState, ruleset, descriptor, {
    board: generated.board,
    matchConfig: {
      scenarioId: descriptor.id,
      scenarioName: descriptor.name,
      seed: generated.seed,
      archetype: generated.archetype,
      symmetry: generated.symmetry,
    },
    terrain: generated.terrain,
    deploymentZones: generated.deploymentZones,
    scenarioMarkers: generated.scenarioMarkers,
    southRoster,
    northRoster,
    startInTerrainReview: false,
  });

  return {
    seed: generated.seed,
    board: generated.board,
    archetype: generated.archetype,
    symmetry: generated.symmetry,
    southRoster: structuredClone(southRoster),
    northRoster: structuredClone(northRoster),
    initialState: structuredClone(initialState),
  };
}

export function computeDefaultMaxMatchPackets(totalUnits: number): number {
  return Math.max(600, Math.ceil(Math.max(0, totalUnits) * 45));
}

export function runHeadlessFuzzMatch(config: FuzzMatchConfig): FuzzMatchResult {
  const t0 = performance.now();
  const ruleset = config.ruleset ?? v1_0Ruleset;
  const descriptor =
    config.descriptor ??
    getScenarioDescriptor(config.scenarioId ?? "claim_no_mans_land");
  const maxPerActivation = config.maxPacketsPerActivation ?? 24;

  const bundle = buildFuzzInitialMatch(config);
  const totalRosterUnits =
    bundle.southRoster.profiles.length + bundle.northRoster.profiles.length;
  const maxPackets =
    config.maxPacketsPerMatch ?? computeDefaultMaxMatchPackets(totalRosterUnits);
  let state = structuredClone(bundle.initialState);
  const actionLog: MatchActionPacket[] = [];
  let currentActPackets = 0;
  let maxActPackets = 0;
  let reactionsResolved = 0;

  const failMatch = (reason: string): FuzzMatchResult => ({
    config, ok: false,
    failureReason: `${reason} (seed=${config.seed}, ${config.archetype}/${config.symmetry}, ${config.southPresetId} vs ${config.northPresetId})\nLast packets:\n${formatTailLog(actionLog)}`,
    totalPackets: actionLog.length, maxPacketsInSingleActivation: maxActPackets,
    finalTurn: state.turn, finalPhase: state.scenarioState?.phase ?? "sandbox",
    winnerSide: state.scenarioState?.winner?.side ?? null, winnerReason: state.scenarioState?.winner?.reason ?? null,
    vp: { ...state.vp }, deedsVp: { ...state.deedsVp }, reactionsResolved, replayParityVerified: false,
    durationMs: Number((performance.now() - t0).toFixed(2)), actionLog, initialBundle: bundle, finalState: state,
  });

  while (state.scenarioState && state.scenarioState.phase !== "game_over") {
    if (actionLog.length >= maxPackets) return failMatch(`Exceeded ${maxPackets}-packet match cap`);

    const awaiting = getAwaitingSide(state, ruleset);
    if (awaiting !== "south" && awaiting !== "north") {
      return failMatch(`Invalid awaitingSide="${String(awaiting)}" while phase=${state.scenarioState.phase}`);
    }

    const prevTurn = state.turn;
    const prevKey = buildProgressFingerprint(state);

    let decision;
    try {
      decision = chooseNextMatchAction(state, awaiting, { ruleset, descriptor });
    } catch (err) {
      return failMatch(`AI threw: ${err instanceof Error ? err.message : String(err)}`);
    }

    const jsonCheck = validateMatchActionPacketJson(decision.packet);
    if (!jsonCheck.ok) return failMatch(`JSON check failed: ${jsonCheck.reason}`);
    const prevPacketType = actionLog[actionLog.length - 1]?.type;
    const isJointSwitch = (t: string | undefined): boolean =>
      t === "switch_fireteam_member" || t === "switch_joint_active_unit";
    if (isJointSwitch(decision.packet.type) && isJointSwitch(prevPacketType)) {
      return failMatch(
        `Ping-pong consecutive joint activation switches (${prevPacketType} -> ${decision.packet.type})`
      );
    }
    if (
      decision.packet.type === "resolve_reaction" ||
      decision.packet.type === "resolve_interrupt"
    ) {
      reactionsResolved += 1;
    }

    const res = applyMatchAction(state, jsonCheck.cloned, ruleset, descriptor);
    if (!res.ok) return failMatch(`Action "${decision.packet.type}" rejected: ${res.reason}`);

    actionLog.push(jsonCheck.cloned);
    state = res.state;

    if (state.activeActivation) {
      currentActPackets = decision.packet.type === "start_activation" ? 1 : currentActPackets + 1;
      if (currentActPackets > maxActPackets) maxActPackets = currentActPackets;
      if (currentActPackets > maxPerActivation) return failMatch(`Exceeded ${maxPerActivation}-packet activation cap`);
    } else {
      currentActPackets = 0;
    }

    if (buildProgressFingerprint(state) === prevKey) {
      return failMatch(`No-op / dither packet "${decision.packet.type}" did not advance state`);
    }

    const spatialMutating =
      decision.packet.type === "place_scenario_marker" ||
      decision.packet.type === "auto_place_scenario_markers" ||
      decision.packet.type === "deploy_unit" ||
      decision.packet.type === "auto_deploy_remaining" ||
      decision.packet.type === "deploy_reinforcement_unit" ||
      decision.packet.type === "auto_deploy_reinforcements" ||
      decision.packet.type === "move_unit" ||
      decision.packet.type === "declare_attack" ||
      decision.packet.type === "cast_slavemaster" ||
      decision.packet.type === "resolve_reaction" ||
      decision.packet.type === "resolve_interrupt";
    if (spatialMutating) {
      const spatialErr = checkSpatialAndNumericIntegrity(state, ruleset);
      if (spatialErr) return failMatch(`Spatial/Numeric invariant violated: ${spatialErr}`);
    }
    if (state.turn < prevTurn) return failMatch(`Turn regressed ${prevTurn} -> ${state.turn}`);
    if ((state.turn > prevTurn || state.scenarioState?.phase === "morale") && state.pendingReaction) {
      return failMatch(`Orphaned pendingReaction "${state.pendingReaction.kind}" across boundary`);
    }
  }

  if (state.scenarioState?.phase !== "game_over" || !state.scenarioState.winner) {
    return failMatch(`Ended without game_over/winner (phase=${state.scenarioState?.phase})`);
  }
  if (state.pendingReaction) return failMatch(`Orphaned pendingReaction at game_over`);

  let replayParityVerified = false;
  if (config.verifyReplayParity) {
    const parsedLog = JSON.parse(JSON.stringify(actionLog)) as MatchActionPacket[];
    const replayed = replayMatchActionLog(bundle.initialState, parsedLog, ruleset, descriptor);
    const expectedJson = JSON.stringify(extractReplayParitySnapshot(state));
    const replayedJson = JSON.stringify(extractReplayParitySnapshot(replayed));
    if (expectedJson !== replayedJson) return failMatch("Replay parity mismatch!");
    replayParityVerified = true;
  }

  return {
    config, ok: true, failureReason: null, totalPackets: actionLog.length,
    maxPacketsInSingleActivation: maxActPackets, finalTurn: state.turn, finalPhase: state.scenarioState.phase,
    winnerSide: state.scenarioState.winner.side, winnerReason: state.scenarioState.winner.reason,
    vp: { ...state.vp }, deedsVp: { ...state.deedsVp }, reactionsResolved, replayParityVerified,
    durationMs: Number((performance.now() - t0).toFixed(2)), actionLog, initialBundle: bundle, finalState: state,
  };
}

const PRESETS = ["court_sloth_800", "court_pride_800", "new_antioch_800", "heretic_legion_800"] as const;
const ARCHETYPES: readonly BattlefieldArchetypeId[] = ["no_mans_land", "decimated_ruins", "trench_lines"];
const SYMMETRIES: readonly MatchSymmetryMode[] = ["rotational_180", "quasi_symmetric", "asymmetric"];

export function runHeadlessFuzzSuite(
  count = 20,
  opts?: { verifyReplayIndices?: readonly number[]; baseSeed?: number; ruleset?: RulesetConstants }
): FuzzSuiteReport {
  const t0 = performance.now();
  const baseSeed = opts?.baseSeed ?? 701;
  const replaySet = new Set(opts?.verifyReplayIndices ?? [0, 5, 10, 15]);
  const matchups: Array<[string, string]> = [
    [PRESETS[0], PRESETS[2]],
    [PRESETS[1], PRESETS[3]],
    [PRESETS[0], PRESETS[3]],
    [PRESETS[1], PRESETS[2]],
    [PRESETS[2], PRESETS[3]],
    [PRESETS[0], PRESETS[1]],
  ];

  const scenarioIds = listRegisteredScenarios().map((s) => s.id);
  const results: FuzzMatchResult[] = [];
  for (let i = 0; i < count; i++) {
    const [southPresetId, northPresetId] = matchups[i % matchups.length];
    results.push(
      runHeadlessFuzzMatch({
        seed: baseSeed + i * 37,
        scenarioId: scenarioIds[i % scenarioIds.length],
        archetype: ARCHETYPES[i % ARCHETYPES.length],
        symmetry: SYMMETRIES[Math.floor(i / ARCHETYPES.length) % SYMMETRIES.length],
        boardSize: 36,
        southPresetId,
        northPresetId,
        verifyReplayParity: replaySet.has(i),
        ruleset: opts?.ruleset,
      })
    );
  }

  return {
    totalMatches: results.length,
    passedMatches: results.filter((r) => r.ok).length,
    failedMatches: results.filter((r) => !r.ok).length,
    totalPackets: results.reduce((s, r) => s + r.totalPackets, 0),
    totalReactionsResolved: results.reduce((s, r) => s + r.reactionsResolved, 0),
    replayVerifiedCount: results.filter((r) => r.replayParityVerified).length,
    totalDurationMs: Number((performance.now() - t0).toFixed(2)),
    results,
  };
}
