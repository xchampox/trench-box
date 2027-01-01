/**
 * Zero-`MatchState` Activation Beat Recorder & Visual Snapshot Replay (`M7F.5b`).
 *
 * Lives strictly in `src/ui/` (`0` fields on `MatchState` / `MatchActionPacket`,
 * `0` `EngineStore` mutations, `0` Undo stack mutations during playback).
 *
 * Maintains dual transient replay slots:
 * - `lastBotActivationTape`: retains the most recently completed `Sparring Bot`
 *   activation even after the human player activates their own unit (`#bot-last-action-pill`).
 * - `latestActivationTape`: returns the current active unit's committed beats if
 *   `beats.length >= 1`, else the most recent completed Human or Bot activation
 *   (`.combat-hud-log` header button, including single-beat Proving Ground actions).
 */

import type {
  CanvasAnimationSpec,
  Point3D,
} from "../engine/canvas/canvasAnimations";
import type {
  MatchState,
  RulesetConstants,
  Side,
  UnitProfile,
  UnitState,
} from "../engine/types";
import { isSideAiControlled } from "../rulesets/v1_0";
import {
  getBotBeatDelayMsForMode,
  getFxSpeedMode,
  setTransientFxSpeedOverride,
  type BotBeatKind,
  type FxSpeedMode,
} from "./fxSpeed";
import {
  CombatStep1FxNonceTracker,
  translateMatchStateTransitionToFx,
  type StagedMoveFxHint,
} from "./tacticalFxTranslator";

export interface RecordedActivationBeat {
  prevState: MatchState;
  nextState: MatchState;
  stagedMoveWaypoints?: readonly Point3D[] | null;
  stagedMoveHint?: StagedMoveFxHint | null;
  beatKind: BotBeatKind;
  summaryLabel: string;
}

export interface ActivationReplayTape {
  id: string;
  actorUnitId: string;
  actorCode: string;
  actorName: string;
  jointUnitIds?: readonly [string, string] | null;
  side: Side;
  controller: "human" | "bot";
  turn: number;
  initialState: MatchState;
  beats: RecordedActivationBeat[];
  completed: boolean;
}

export interface ActivationReplayStatusSnapshot {
  isPlaying: boolean;
  activeTape: ActivationReplayTape | null;
  currentBeatIndex: number;
  totalBeats: number;
  hasLastBotTape: boolean;
  hasLatestTape: boolean;
  lastBotLabel: string | null;
  latestLabel: string | null;
}

export interface ActivationReplayCanvasAdapter {
  setReplayDisplayState(state: MatchState | null): void;
  isReplayDisplayActive(): boolean;
  clearAllAnimations(): void;
  enqueueAnimations(specs: readonly CanvasAnimationSpec[], nowMs?: number): number;
  requestRender(): void;
  focusWorldBounds(
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
    options?: {
      paddingPx?: number;
      minZoomPercent?: number;
      maxZoomPercent?: number;
      onlyIfOutsideViewportRatio?: number;
    }
  ): void;
}

export interface ActivationReplayControllerOptions {
  getRuleset: () => RulesetConstants;
  getCanvas: () => ActivationReplayCanvasAdapter | null;
  stageContainer?: HTMLElement | null;
  onStatusChanged?: (status: ActivationReplayStatusSnapshot) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  finalAftermathHold1xMs?: number;
}

const MAX_BEATS_PER_TAPE = 24;
const DEFAULT_FINAL_AFTERMATH_HOLD_1X_MS = 700;

function findProfile(
  state: MatchState,
  unitId: string | null | undefined
): UnitProfile | undefined {
  if (!unitId) return undefined;
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

/**
 * Shallow-shares immutable `terrain`, `deploymentZones`, and `rosters.*.profiles`
 * arrays while cloning mutable gameplay state (`units`, `scenarioMarkers`,
 * `activeActivation`, `pendingReaction`, `scenarioState`, logs) so recording
 * every gameplay beat avoids expensive terrain polygon cloning.
 */
export function shallowCloneReplayState(state: MatchState): MatchState {
  const units: Record<string, UnitState> = {};
  for (const [id, u] of Object.entries(state.units)) {
    units[id] = {
      ...u,
      markers: { ...u.markers },
      flags: [...u.flags],
      ...(u.disabledEquipmentIds
        ? { disabledEquipmentIds: [...u.disabledEquipmentIds] }
        : {}),
      ...(u.stowedInUnitId ? { stowedInUnitId: u.stowedInUnitId } : {}),
      ...(u.boundAmmunition ? { boundAmmunition: { ...u.boundAmmunition } } : {}),
    };
  }

  return {
    ...state,
    board: { ...state.board },
    rosters: {
      south: {
        ...state.rosters.south,
        profiles: state.rosters.south.profiles,
      },
      north: {
        ...state.rosters.north,
        profiles: state.rosters.north.profiles,
      },
    },
    terrain: state.terrain,
    deploymentZones: state.deploymentZones,
    scenarioMarkers: state.scenarioMarkers.map((m) => ({ ...m })),
    units,
    rollLog: state.rollLog.slice(0, 8).map((r) => ({ ...r })),
    combatLog: (state.combatLog ?? []).slice(0, 8).map((c) => ({
      ...c,
      targets: c.targets.map((t) => ({ ...t, notes: [...t.notes] })),
    })),
    actionLog: (state.actionLog ?? []).slice(-6).map((a) => ({ ...a })),
    activeActivation: state.activeActivation
      ? structuredClone(state.activeActivation)
      : null,
    jointActivation: state.jointActivation
      ? structuredClone(state.jointActivation)
      : null,
    ...(state.forcedNextActivation
      ? { forcedNextActivation: { ...state.forcedNextActivation } }
      : {}),
    pendingReaction: state.pendingReaction
      ? structuredClone(state.pendingReaction)
      : null,
    ...(state.interruptStack && state.interruptStack.length > 0
      ? { interruptStack: structuredClone(state.interruptStack) }
      : {}),
    ...(state.offBoardReserves
      ? { offBoardReserves: structuredClone(state.offBoardReserves) }
      : {}),
    matchConfig: state.matchConfig ? { ...state.matchConfig } : null,
    scenarioState: state.scenarioState
      ? structuredClone(state.scenarioState)
      : null,
  };
}

function isBulkBoardTransition(prev: MatchState, next: MatchState): boolean {
  if (
    prev.matchConfig?.seed !== undefined &&
    next.matchConfig?.seed !== undefined &&
    prev.matchConfig.seed !== next.matchConfig.seed
  ) {
    return true;
  }
  if (
    prev.matchConfig?.scenarioId !== next.matchConfig?.scenarioId &&
    Object.keys(next.units).length >= 2
  ) {
    return true;
  }
  const prevCount = Object.keys(prev.units).length;
  const nextCount = Object.keys(next.units).length;
  if (prevCount === 0 && nextCount >= 3) {
    return true;
  }
  return false;
}

function getNewAction(prev: MatchState, next: MatchState) {
  const prevLen = prev.actionLog?.length ?? 0;
  const nextLog = next.actionLog;
  if (!nextLog || nextLog.length <= prevLen) return null;
  return nextLog[nextLog.length - 1] ?? null;
}

function hasNewCombatLog(prev: MatchState, next: MatchState): boolean {
  const nextTop = next.combatLog?.[0]?.id ?? null;
  const prevTop = prev.combatLog?.[0]?.id ?? null;
  return Boolean(nextTop && nextTop !== prevTop);
}

function hasNewRollLog(prev: MatchState, next: MatchState): boolean {
  const nextTop = next.rollLog?.[0]?.id ?? null;
  const prevTop = prev.rollLog?.[0]?.id ?? null;
  return Boolean(nextTop && nextTop !== prevTop);
}

function hasMeaningfulUnitOrBoardDelta(
  prev: MatchState,
  next: MatchState
): boolean {
  if (hasNewCombatLog(prev, next) || hasNewRollLog(prev, next)) return true;
  if (prev.pendingReaction?.id !== next.pendingReaction?.id) return true;
  const prevTopInt = prev.interruptStack?.[prev.interruptStack.length - 1]?.frameId ?? null;
  const nextTopInt = next.interruptStack?.[next.interruptStack.length - 1]?.frameId ?? null;
  if (prevTopInt !== nextTopInt) return true;

  const prevIds = Object.keys(prev.units);
  const nextIds = Object.keys(next.units);
  if (prevIds.length !== nextIds.length) return true;

  for (const id of nextIds) {
    const pu = prev.units[id];
    const nu = next.units[id];
    if (!pu) return true;
    if (
      Math.abs(pu.x - nu.x) > 0.03 ||
      Math.abs(pu.y - nu.y) > 0.03 ||
      Math.abs(pu.z - nu.z) > 0.03
    ) {
      return true;
    }
    if (pu.flags.length !== nu.flags.length) return true;
    for (let i = 0; i < nu.flags.length; i += 1) {
      if (pu.flags[i] !== nu.flags[i]) return true;
    }
    const pmKeys = Object.keys(pu.markers);
    const nmKeys = Object.keys(nu.markers);
    if (pmKeys.length !== nmKeys.length) return true;
    for (const mk of nmKeys) {
      if ((pu.markers[mk] ?? 0) !== (nu.markers[mk] ?? 0)) return true;
    }
  }

  const prevScMarkers = prev.scenarioState?.scenarioMarkers ?? [];
  const nextScMarkers = next.scenarioState?.scenarioMarkers ?? [];
  if (prevScMarkers.length !== nextScMarkers.length) return true;
  for (let i = 0; i < nextScMarkers.length; i += 1) {
    const pm = prevScMarkers[i];
    const nm = nextScMarkers[i];
    if (
      pm.id !== nm.id ||
      pm.label !== nm.label ||
      pm.sublabel !== nm.sublabel ||
      pm.count !== nm.count ||
      pm.tone !== nm.tone ||
      Math.abs(pm.x - nm.x) > 0.03 ||
      Math.abs(pm.y - nm.y) > 0.03
    ) {
      return true;
    }
  }

  return false;
}

function classifyRecordedBeat(
  prev: MatchState,
  next: MatchState,
  stagedMoveHint?: StagedMoveFxHint | null
): { beatKind: BotBeatKind; summaryLabel: string } {
  const newAct = getNewAction(prev, next);
  const actType = newAct?.type ?? null;
  const newCombat = hasNewCombatLog(prev, next) ? next.combatLog![0] : null;

  if (
    newCombat ||
    actType === "declare_attack" ||
    actType === "unit_special_action" ||
    actType === "resolve_combat_scatter" ||
    actType === "resolve_combat_pre_injury" ||
    actType === "resolve_combat_ledge_fall" ||
    actType === "resolve_combat_post_damage" ||
    actType === "resolve_retreat_free_strike" ||
    actType === "resolve_special_choice" ||
    actType === "resolve_interrupt" ||
    actType === "cast_left_hand_path" ||
    actType === "cast_slavemaster" ||
    next.pendingReaction?.kind === "combat_scatter" ||
    next.pendingReaction?.kind === "combat_pre_injury" ||
    next.pendingReaction?.kind === "combat_ledge_fall" ||
    next.pendingReaction?.kind === "combat_post_damage"
  ) {
    return {
      beatKind: "combat_or_action",
      summaryLabel: newCombat
        ? `${newCombat.weaponOrSpellLabel}`
        : actType ?? "Action",
    };
  }

  if (stagedMoveHint || actType === "move_unit") {
    return {
      beatKind: "move",
      summaryLabel: stagedMoveHint ? `Move (${stagedMoveHint.mode})` : "Move",
    };
  }

  // Detect any unit movement even without explicit actionLog packet (sandbox/Proving Ground staged move)
  for (const [id, nu] of Object.entries(next.units)) {
    const pu = prev.units[id];
    if (
      pu &&
      (Math.abs(pu.x - nu.x) > 0.05 ||
        Math.abs(pu.y - nu.y) > 0.05 ||
        Math.abs(pu.z - nu.z) > 0.05)
    ) {
      return { beatKind: "move", summaryLabel: "Move" };
    }
  }

  return {
    beatKind: "activate_or_phase",
    summaryLabel: actType ?? "Activation",
  };
}

function resolveActingUnitId(
  prev: MatchState,
  next: MatchState,
  stagedMoveHint?: StagedMoveFxHint | null
): string | null {
  if (stagedMoveHint?.unitId) return stagedMoveHint.unitId;
  const newAct = getNewAction(prev, next);
  if (newAct && typeof newAct.unitId === "string" && newAct.unitId) {
    return newAct.unitId;
  }
  if (hasNewCombatLog(prev, next) && next.combatLog?.[0]?.attackerId) {
    return next.combatLog[0].attackerId;
  }
  if (next.activeActivation?.unitId) return next.activeActivation.unitId;
  if (prev.activeActivation?.unitId) return prev.activeActivation.unitId;
  return null;
}

/**
 * Computes the world bounding box encompassing every unit/target that moved,
 * acted, or changed markers/status across a recorded replay tape.
 */
export function computeTapeWorldBounds(
  tape: ActivationReplayTape,
  marginInches = 2.0
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includePt = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const actorInit = tape.initialState.units[tape.actorUnitId];
  if (actorInit) {
    includePt(actorInit.x, actorInit.y);
  }

  for (const beat of tape.beats) {
    const pActor = beat.prevState.units[tape.actorUnitId];
    const nActor = beat.nextState.units[tape.actorUnitId];
    if (pActor) includePt(pActor.x, pActor.y);
    if (nActor) includePt(nActor.x, nActor.y);

    if (beat.stagedMoveWaypoints) {
      for (const wp of beat.stagedMoveWaypoints) {
        includePt(wp.x, wp.y);
      }
    }

    for (const [uid, nu] of Object.entries(beat.nextState.units)) {
      const pu = beat.prevState.units[uid];
      if (!pu) {
        includePt(nu.x, nu.y);
        continue;
      }
      const moved =
        Math.abs(pu.x - nu.x) > 0.04 ||
        Math.abs(pu.y - nu.y) > 0.04 ||
        Math.abs(pu.z - nu.z) > 0.04;
      const flagsChanged = pu.flags.join(",") !== nu.flags.join(",");
      let markersChanged = false;
      const allKeys = new Set([
        ...Object.keys(pu.markers),
        ...Object.keys(nu.markers),
      ]);
      for (const k of allKeys) {
        if ((pu.markers[k] ?? 0) !== (nu.markers[k] ?? 0)) {
          markersChanged = true;
          break;
        }
      }
      if (moved || flagsChanged || markersChanged) {
        includePt(pu.x, pu.y);
        includePt(nu.x, nu.y);
      }
    }

    if (hasNewCombatLog(beat.prevState, beat.nextState)) {
      const entry = beat.nextState.combatLog?.[0];
      if (entry) {
        for (const t of entry.targets) {
          const tu =
            beat.nextState.units[t.unitId] ?? beat.prevState.units[t.unitId];
          if (tu) includePt(tu.x, tu.y);
        }
      }
    }
  }

  if (!Number.isFinite(minX)) return null;
  const board = tape.initialState.board;
  return {
    minX: Math.max(0, minX - marginInches),
    minY: Math.max(0, minY - marginInches),
    maxX: Math.min(board.width, maxX + marginInches),
    maxY: Math.min(board.height, maxY + marginInches),
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class ActivationReplayController {
  private readonly getRuleset: () => RulesetConstants;
  private readonly getCanvas: () => ActivationReplayCanvasAdapter | null;
  private readonly onStatusChanged?: (
    status: ActivationReplayStatusSnapshot
  ) => void;
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (handle: unknown) => void;
  private readonly finalAftermathHold1xMs: number;
  private pillEl: HTMLDivElement | null = null;

  private tapeSeq = 0;
  private currentRecordingTape: ActivationReplayTape | null = null;
  private lastCompletedTape: ActivationReplayTape | null = null;
  private lastBotActivationTape: ActivationReplayTape | null = null;

  private replayGenerationId = 0;
  private activeTimer: unknown = null;
  private playingTape: ActivationReplayTape | null = null;
  private currentBeatIndex = -1;
  private didSetTransientSpeedOverride = false;

  constructor(opts: ActivationReplayControllerOptions) {
    this.getRuleset = opts.getRuleset;
    this.getCanvas = opts.getCanvas;
    this.onStatusChanged = opts.onStatusChanged;
    this.finalAftermathHold1xMs =
      opts.finalAftermathHold1xMs ?? DEFAULT_FINAL_AFTERMATH_HOLD_1X_MS;
    this.setTimerFn =
      opts.setTimer ??
      ((fn, ms) =>
        typeof window !== "undefined" && typeof window.setTimeout === "function"
          ? window.setTimeout(fn, ms)
          : setTimeout(fn, ms));
    this.clearTimerFn =
      opts.clearTimer ??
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

    if (opts.stageContainer && typeof document !== "undefined") {
      this.pillEl = document.createElement("div");
      this.pillEl.id = "activation-replay-pill";
      this.pillEl.className = "activation-replay-pill hidden";
      this.pillEl.setAttribute("role", "status");
      this.pillEl.setAttribute("aria-live", "polite");
      this.pillEl.addEventListener("pointerdown", (e) => e.stopPropagation());
      this.pillEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.stopReplay();
      });
      opts.stageContainer.appendChild(this.pillEl);
    }
  }

  getPillElement(): HTMLDivElement | null {
    return this.pillEl;
  }

  isPlaying(): boolean {
    return this.playingTape !== null;
  }

  getReplayGenerationId(): number {
    return this.replayGenerationId;
  }

  getLastBotActivationTape(): ActivationReplayTape | null {
    return this.lastBotActivationTape &&
      this.lastBotActivationTape.beats.length > 0
      ? this.lastBotActivationTape
      : null;
  }

  getLatestActivationTape(): ActivationReplayTape | null {
    if (
      this.currentRecordingTape &&
      this.currentRecordingTape.beats.length > 0
    ) {
      return this.currentRecordingTape;
    }
    if (this.lastCompletedTape && this.lastCompletedTape.beats.length > 0) {
      return this.lastCompletedTape;
    }
    return this.getLastBotActivationTape();
  }

  getStatus(): ActivationReplayStatusSnapshot {
    const botTape = this.getLastBotActivationTape();
    const latestTape = this.getLatestActivationTape();
    return {
      isPlaying: this.playingTape !== null,
      activeTape: this.playingTape,
      currentBeatIndex: this.currentBeatIndex,
      totalBeats: this.playingTape?.beats.length ?? 0,
      hasLastBotTape: botTape !== null,
      hasLatestTape: latestTape !== null,
      lastBotLabel: botTape
        ? `[${botTape.actorCode}] (${botTape.beats.length} beat${
            botTape.beats.length === 1 ? "" : "s"
          })`
        : null,
      latestLabel: latestTape
        ? `[${latestTape.actorCode}] (${latestTape.beats.length} beat${
            latestTape.beats.length === 1 ? "" : "s"
          })`
        : null,
    };
  }

  private emitStatus(): void {
    this.syncPillDom();
    this.onStatusChanged?.(this.getStatus());
  }

  private syncPillDom(): void {
    if (!this.pillEl) return;
    if (!this.playingTape) {
      this.pillEl.classList.add("hidden");
      this.pillEl.innerHTML = "";
      return;
    }
    const tape = this.playingTape;
    const beatNum = Math.max(
      1,
      Math.min(tape.beats.length, this.currentBeatIndex + 1)
    );
    this.pillEl.classList.remove("hidden");
    this.pillEl.innerHTML = `
      <span class="arp-dot" aria-hidden="true"></span>
      <span class="arp-text">🎬 Replaying <strong>[${escapeHtml(
        tape.actorCode
      )}]</strong> (${beatNum}/${tape.beats.length}) — Esc or click to exit</span>
      <button type="button" class="mini-btn arp-stop-btn" title="Stop Replay (Esc)">⏹ Stop</button>
    `;
  }

  private finalizeCurrentRecordingTape(): void {
    if (!this.currentRecordingTape) return;
    if (this.currentRecordingTape.beats.length > 0) {
      const done: ActivationReplayTape = {
        ...this.currentRecordingTape,
        completed: true,
      };
      this.lastCompletedTape = done;
      if (done.controller === "bot") {
        this.lastBotActivationTape = done;
      }
    }
    this.currentRecordingTape = null;
  }

  /**
   * Records a committed `prev -> next` gameplay transition without mutating `MatchState`.
   * Shallow-shares immutable terrain arrays. Preserves `lastBotActivationTape` across
   * subsequent human `start_activation` clicks so `#bot-last-action-pill` always stays replayable.
   */
  recordTransition(input: {
    prev: MatchState;
    next: MatchState;
    changeKind?: string | null;
    stagedMoveHint?: StagedMoveFxHint | null;
  }): void {
    const { prev, next, changeKind, stagedMoveHint } = input;
    if (
      changeKind === "undo" ||
      changeKind === "redo" ||
      changeKind === "clear" ||
      changeKind === "import" ||
      changeKind === "cancel_gesture"
    ) {
      this.stopReplay();
      if (changeKind === "clear" || changeKind === "import") {
        this.clearAllTapes();
      }
      return;
    }

    if (isBulkBoardTransition(prev, next)) {
      return;
    }

    const phase = next.scenarioState?.phase ?? "activation";
    if (phase === "terrain_review") {
      return;
    }

    const prevActId = prev.activeActivation?.unitId ?? null;
    const nextActId = next.activeActivation?.unitId ?? null;
    const newAct = getNewAction(prev, next);
    const actType = newAct?.type ?? null;
    const activeJointIds: [string, string] | null = next.jointActivation?.unitIds
      ? [next.jointActivation.unitIds[0], next.jointActivation.unitIds[1]]
      : prev.jointActivation?.unitIds
      ? [prev.jointActivation.unitIds[0], prev.jointActivation.unitIds[1]]
      : next.activeActivation?.fireteamPartnerId && nextActId
      ? [nextActId, next.activeActivation.fireteamPartnerId]
      : null;

    const isSameJointSession = Boolean(
      this.currentRecordingTape &&
        nextActId &&
        (this.currentRecordingTape.jointUnitIds?.includes(nextActId) ||
          (activeJointIds &&
            activeJointIds.includes(this.currentRecordingTape.actorUnitId) &&
            activeJointIds.includes(nextActId)))
    );

    // Explicit start_activation or non-joint actor handoff closes previous tape cleanly
    if (
      this.currentRecordingTape &&
      nextActId &&
      nextActId !== this.currentRecordingTape.actorUnitId &&
      !isSameJointSession
    ) {
      this.finalizeCurrentRecordingTape();
    }

    // Update current tape metadata when a solo activation upgrades via join_partner_activation
    if (
      this.currentRecordingTape &&
      activeJointIds &&
      activeJointIds.includes(this.currentRecordingTape.actorUnitId) &&
      !this.currentRecordingTape.jointUnitIds
    ) {
      const pA = findProfile(next, activeJointIds[0]);
      const pB = findProfile(next, activeJointIds[1]);
      this.currentRecordingTape.jointUnitIds = activeJointIds;
      if (pA && pB) {
        this.currentRecordingTape.actorCode = `${pA.code}+${pB.code}`;
      }
    }

    const actorId = resolveActingUnitId(prev, next, stagedMoveHint);
    const meaningfulDelta = hasMeaningfulUnitOrBoardDelta(prev, next);
    const isStartAct = actType === "start_activation" || (!prevActId && Boolean(nextActId));
    const isJointSwitch =
      actType === "switch_fireteam_member" ||
      actType === "switch_joint_active_unit" ||
      (isSameJointSession && prevActId !== nextActId);
    // Under independent_carry_on, end_activation on Partner A leaves Partner B active (`Boolean(nextActId)`),
    // so only close the replay tape once the ENTIRE joint activation has ended (`!nextActId`).
    const isEndAct = Boolean(prevActId) && !nextActId;

    if (isJointSwitch && this.currentRecordingTape) {
      // Keep joint activation tape unified across partner switches
      if (meaningfulDelta) {
        this.appendBeatToCurrentTape(prev, next, stagedMoveHint);
      }
      this.emitStatus();
      return;
    }

    // Pure start_activation with zero board/marker/combat delta opens a fresh buffer
    // while strictly preserving `lastBotActivationTape` and `lastCompletedTape`.
    if (isStartAct && nextActId) {
      const prof = findProfile(next, nextActId) ?? findProfile(prev, nextActId);
      if (prof) {
        const controller: "human" | "bot" = isSideAiControlled(next, prof.side)
          ? "bot"
          : "human";
        if (
          !this.currentRecordingTape ||
          (this.currentRecordingTape.actorUnitId !== nextActId &&
            !this.currentRecordingTape.jointUnitIds?.includes(nextActId))
        ) {
          this.finalizeCurrentRecordingTape();
          this.tapeSeq += 1;
          const pPartner = activeJointIds
            ? findProfile(
                next,
                activeJointIds[0] === prof.id ? activeJointIds[1] : activeJointIds[0]
              )
            : undefined;
          this.currentRecordingTape = {
            id: `replay_tape_${this.tapeSeq}`,
            actorUnitId: prof.id,
            actorCode: pPartner ? `${prof.code}+${pPartner.code}` : prof.code,
            actorName: prof.name,
            ...(activeJointIds ? { jointUnitIds: activeJointIds } : {}),
            side: prof.side,
            controller,
            turn: next.turn,
            initialState: shallowCloneReplayState(prev),
            beats: [],
            completed: false,
          };
        }
        if (meaningfulDelta) {
          this.appendBeatToCurrentTape(prev, next, stagedMoveHint);
        }
        this.emitStatus();
        return;
      }
    }

    if (meaningfulDelta && actorId && !isEndAct) {
      const prof = findProfile(next, actorId) ?? findProfile(prev, actorId);
      if (prof) {
        const controller: "human" | "bot" =
          isSideAiControlled(prev, prof.side) ||
          isSideAiControlled(next, prof.side)
            ? "bot"
            : "human";

        if (
          !this.currentRecordingTape ||
          (this.currentRecordingTape.actorUnitId !== actorId &&
            !this.currentRecordingTape.jointUnitIds?.includes(actorId))
        ) {
          this.finalizeCurrentRecordingTape();
          this.tapeSeq += 1;
          this.currentRecordingTape = {
            id: `replay_tape_${this.tapeSeq}`,
            actorUnitId: prof.id,
            actorCode: prof.code,
            actorName: prof.name,
            ...(activeJointIds ? { jointUnitIds: activeJointIds } : {}),
            side: prof.side,
            controller,
            turn: next.turn,
            initialState: shallowCloneReplayState(prev),
            beats: [],
            completed: false,
          };
        }
        this.appendBeatToCurrentTape(prev, next, stagedMoveHint);
      }
    } else if (
      isEndAct &&
      actorId &&
      (hasNewCombatLog(prev, next) || hasNewRollLog(prev, next))
    ) {
      // End-of-activation combat/hazard resolution (e.g. Crown of Hellfire / Volatile Reaction)
      if (this.currentRecordingTape) {
        this.appendBeatToCurrentTape(prev, next, stagedMoveHint);
      }
    }

    if (isEndAct && this.currentRecordingTape) {
      this.finalizeCurrentRecordingTape();
    } else if (
      this.currentRecordingTape &&
      this.currentRecordingTape.controller === "bot" &&
      this.currentRecordingTape.beats.length > 0 &&
      !nextActId
    ) {
      this.finalizeCurrentRecordingTape();
    }

    this.emitStatus();
  }

  private appendBeatToCurrentTape(
    prev: MatchState,
    next: MatchState,
    stagedMoveHint?: StagedMoveFxHint | null
  ): void {
    if (!this.currentRecordingTape) return;
    if (this.currentRecordingTape.beats.length >= MAX_BEATS_PER_TAPE) {
      return;
    }
    const { beatKind, summaryLabel } = classifyRecordedBeat(
      prev,
      next,
      stagedMoveHint
    );
    this.currentRecordingTape.beats.push({
      prevState: shallowCloneReplayState(prev),
      nextState: shallowCloneReplayState(next),
      stagedMoveWaypoints: stagedMoveHint?.waypoints
        ? stagedMoveHint.waypoints.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z }))
        : null,
      stagedMoveHint: stagedMoveHint
        ? {
            ...stagedMoveHint,
            waypoints: stagedMoveHint.waypoints.map((pt) => ({
              x: pt.x,
              y: pt.y,
              z: pt.z,
            })),
          }
        : null,
      beatKind,
      summaryLabel,
    });

    // Keep lastBotActivationTape live-updated as soon as a Bot beat commits so even
    // mid-activation or single-beat Bot actions are immediately replayable.
    if (this.currentRecordingTape.controller === "bot") {
      this.lastBotActivationTape = {
        ...this.currentRecordingTape,
        beats: [...this.currentRecordingTape.beats],
      };
    }
  }

  clearAllTapes(): void {
    this.stopReplay();
    this.currentRecordingTape = null;
    this.lastCompletedTape = null;
    this.lastBotActivationTape = null;
    this.emitStatus();
  }

  playLastBotActivation(): boolean {
    const tape = this.getLastBotActivationTape();
    if (!tape) return false;
    return this.playActivationReplay(tape);
  }

  playLatestActivation(): boolean {
    const tape = this.getLatestActivationTape();
    if (!tape) return false;
    return this.playActivationReplay(tape);
  }

  playActivationReplay(tape: ActivationReplayTape): boolean {
    const canvas = this.getCanvas();
    if (!canvas || tape.beats.length === 0) return false;

    // Cancel any existing replay cleanly first
    this.stopReplay();

    this.replayGenerationId += 1;
    const myGen = this.replayGenerationId;

    // Effective playback speed: play at 2x if user explicitly selected 2x,
    // otherwise override transiently to 1x (even if global mode is "instant").
    const userMode = getFxSpeedMode();
    const effectiveReplayMode: FxSpeedMode = userMode === "2x" ? "2x" : "1x";
    if (userMode !== effectiveReplayMode) {
      setTransientFxSpeedOverride(effectiveReplayMode);
      this.didSetTransientSpeedOverride = true;
    } else {
      this.didSetTransientSpeedOverride = false;
    }

    this.playingTape = tape;
    this.currentBeatIndex = 0;

    canvas.clearAllAnimations();
    const bounds = computeTapeWorldBounds(tape);
    if (bounds) {
      canvas.focusWorldBounds(bounds, {
        paddingPx: 68,
        minZoomPercent: 90,
        maxZoomPercent: 130,
        onlyIfOutsideViewportRatio: 0.78,
      });
    }
    canvas.setReplayDisplayState(tape.initialState);
    this.emitStatus();

    const replayNonceTracker = new CombatStep1FxNonceTracker();
    const ruleset = this.getRuleset();

    const stepBeat = (idx: number): void => {
      if (this.replayGenerationId !== myGen || !this.playingTape) return;
      const curCanvas = this.getCanvas();
      if (!curCanvas) {
        this.stopReplay();
        return;
      }

      if (idx >= tape.beats.length) {
        this.stopReplay();
        return;
      }

      this.currentBeatIndex = idx;
      const beat = tape.beats[idx];
      curCanvas.setReplayDisplayState(beat.nextState);
      const fxSpecs = translateMatchStateTransitionToFx({
        prev: beat.prevState,
        next: beat.nextState,
        ruleset,
        stagedMoveHint: beat.stagedMoveHint ?? null,
        combatFxTracker: replayNonceTracker,
      });
      if (fxSpecs.length > 0) {
        curCanvas.enqueueAnimations(fxSpecs);
      }
      this.emitStatus();

      const isLast = idx === tape.beats.length - 1;
      const nextDelayMs = isLast
        ? Math.max(
            200,
            Math.round(
              this.finalAftermathHold1xMs *
                (effectiveReplayMode === "2x" ? 0.5 : 1)
            )
          )
        : Math.max(
            180,
            getBotBeatDelayMsForMode(effectiveReplayMode, beat.beatKind)
          );

      this.activeTimer = this.setTimerFn(() => {
        if (this.replayGenerationId !== myGen) return;
        this.activeTimer = null;
        if (isLast) {
          this.stopReplay();
        } else {
          stepBeat(idx + 1);
        }
      }, nextDelayMs);
    };

    // Brief 160ms initial pose hold so viewer registers the pre-action board state
    const introHoldMs = effectiveReplayMode === "2x" ? 90 : 160;
    this.activeTimer = this.setTimerFn(() => {
      if (this.replayGenerationId !== myGen) return;
      this.activeTimer = null;
      stepBeat(0);
    }, introHoldMs);

    return true;
  }

  stopReplay(): boolean {
    const wasPlaying =
      this.playingTape !== null ||
      this.activeTimer !== null ||
      this.didSetTransientSpeedOverride;
    this.replayGenerationId += 1;
    if (this.activeTimer !== null) {
      this.clearTimerFn(this.activeTimer);
      this.activeTimer = null;
    }
    this.playingTape = null;
    this.currentBeatIndex = -1;
    if (this.didSetTransientSpeedOverride) {
      setTransientFxSpeedOverride(null);
      this.didSetTransientSpeedOverride = false;
    }
    const canvas = this.getCanvas();
    if (canvas && (wasPlaying || canvas.isReplayDisplayActive())) {
      canvas.clearAllAnimations();
      canvas.setReplayDisplayState(null);
      canvas.requestRender();
    }
    if (wasPlaying) {
      this.emitStatus();
    }
    return wasPlaying;
  }
}
