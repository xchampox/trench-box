import { formatSignedInches, type LiveCanvasDragGhost } from "../engine/canvas/canvasTypes";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
  getBaseRadiiInches,
  isUnitNonBlocking,
  roundCoord,
} from "../engine/geometry";
import { hasPendingInterrupt } from "../engine/interruptStack";
import { LoSSliceRenderer } from "../engine/losSlice";
import { lockTerrainAndBeginDzRollOff } from "../engine/matchLoop";
import { evaluateStagedMoveGhost } from "../engine/stagedMove";
import type { EngineStore } from "../engine/state";
import type {
  CombatTargetingState,
  LoSResult25D,
  MatchPhase,
  MatchState,
  Point2D,
  RulesetConstants,
  StagedMoveGhost,
  UnitProfile,
  UnitState,
} from "../engine/types";
import {
  buildCombatPreviewContext,
  extractUnitCombatActions,
  getPendingCombatPreInjury,
  getPendingRetreatFreeStrike,
  type CombatPreviewContext,
  type UnitCombatActionOption,
} from "../rulesets/v1_0";
import type { CombatPanel } from "./combatPanel";
import { formatLoSVerdictLabel } from "./losHudCard";
import type { XcomHoverCard } from "./xcomHoverCard";

export type LeftDockMode = "tactical" | "spawner";

export interface LeftSidebarModeState {
  activeMode: LeftDockMode;
  manualOverride: LeftDockMode | null;
  lastPhaseKey: string;
}

export interface ResolveLeftSidebarModeInput {
  hasMatchConfig: boolean;
  phase: MatchPhase | null;
  prevState: LeftSidebarModeState;
  standaloneSetupOpen?: boolean;
}

export interface ResolveLeftSidebarModeResult {
  nextState: LeftSidebarModeState;
  showTabs: boolean;
  shouldAutoExpand: boolean;
}

export function shouldHideSightlinePanel(input: {
  phase: MatchPhase | null;
  isStandaloneSetupOpen: boolean;
  deployedUnitCount: number;
}): boolean {
  if (input.phase === "terrain_review") return true;
  if (input.isStandaloneSetupOpen && input.deployedUnitCount === 0) return true;
  return false;
}

export function createInitialLeftSidebarModeState(): LeftSidebarModeState {
  return {
    activeMode: "spawner",
    manualOverride: null,
    lastPhaseKey: "sandbox",
  };
}

/**
 * Pure state machine governing Left Sidebar auto-switching between `⚔ Tactical HUD`
 * and `🧱 Spawner`:
 * - `matchConfig == null` (Blank Sandbox / Clear Table) defaults to `"spawner"` with tabs hidden.
 * - All active match phases (`terrain_review`, `deployment_rolloff`, `deployment`, `initiative`,
 *   `activation`, `morale`, `game_over`) default to `"tactical"` and auto-expand on phase entry.
 * - Manual tab switches within the same phase are respected until the next phase transition.
 */
export function resolveLeftSidebarMode(
  input: ResolveLeftSidebarModeInput
): ResolveLeftSidebarModeResult {
  const { hasMatchConfig, phase, prevState } = input;
  const standaloneOpen = Boolean(input.standaloneSetupOpen);

  if (!hasMatchConfig && !standaloneOpen) {
    return {
      nextState: {
        activeMode: "spawner",
        manualOverride: null,
        lastPhaseKey: "sandbox",
      },
      showTabs: false,
      shouldAutoExpand: false,
    };
  }

  const phaseKey = hasMatchConfig ? (phase ?? "match") : "standalone_map";
  const autoDefault: LeftDockMode = "tactical";
  const phaseChanged = phaseKey !== prevState.lastPhaseKey;

  if (phaseChanged) {
    return {
      nextState: {
        activeMode: autoDefault,
        manualOverride: null,
        lastPhaseKey: phaseKey,
      },
      showTabs: true,
      shouldAutoExpand: true,
    };
  }

  const activeMode = prevState.manualOverride ?? autoDefault;
  return {
    nextState: {
      activeMode,
      manualOverride: prevState.manualOverride,
      lastPhaseKey: phaseKey,
    },
    showTabs: true,
    shouldAutoExpand: false,
  };
}

export function applyManualLeftSidebarTab(
  prevState: LeftSidebarModeState,
  tab: LeftDockMode
): LeftSidebarModeState {
  return {
    ...prevState,
    activeMode: tab,
    manualOverride: tab,
  };
}

export interface LiveSightlineOriginPose {
  x: number;
  y: number;
  z: number;
  rot: number;
}

export interface StagedGhostOriginInput {
  unitId: string;
  effectiveMoveDist: number;
  maxMove: number;
  awaitingDashUnlock?: boolean;
  moveStop: LiveSightlineOriginPose;
  scoutStop: LiveSightlineOriginPose;
}

export interface ResolveLiveSightlinePairInput {
  state: MatchState;
  ruleset: RulesetConstants;
  selectedUnitId: string | null;
  hoveredUnitId: string | null;
  combatTargeting: CombatTargetingState | null;
  stagedGhost?: StagedGhostOriginInput | null;
}

export interface ResolvedLiveSightlinePair {
  observerId: string;
  observerPose: LiveSightlineOriginPose;
  originKind: "ghost" | "unit";
  originStage: "move" | "scout" | "unit";
  targetUnitId: string | null;
  targetPoint: { x: number; y: number; z: number } | null;
  isPinnedCombatTarget: boolean;
}

function findProfileInState(
  state: MatchState,
  unitId: string
): UnitProfile | undefined {
  return (
    state.rosters.south.profiles.find((p) => p.id === unitId) ??
    state.rosters.north.profiles.find((p) => p.id === unitId)
  );
}

/**
 * Pure resolver for the always-live Left Dock 2.5D Sightline pair:
 * 1. When `CombatPanel` has a locked target (`lockedTargetUnitId` or `lockedTargetPoint`),
 *    pin the slice to `(attacker, combatTarget)` even when `hoveredUnitId === null`
 *    (e.g., cursor moves off the canvas into the Left Dock to adjust steppers / click Roll).
 * 2. When `CombatPanel` is open without a locked target, slice `(attacker, hoveredTarget)`.
 * 3. Otherwise, determine the shooter origin from `stagedGhost` (handing off from `moveStop`
 *    within `maxMove` to `scoutStop` beyond `maxMove` or awaiting Dash unlock) if active for
 *    the acting/selected unit, falling back to `activeActivation.unitId` or `selectedUnitId`,
 *    and slice live to `hoveredEnemy`.
 */
export function resolveLiveSightlinePair(
  input: ResolveLiveSightlinePairInput
): ResolvedLiveSightlinePair | null {
  const {
    state,
    ruleset,
    selectedUnitId,
    hoveredUnitId,
    combatTargeting,
    stagedGhost,
  } = input;

  // Priority 0: Interactive Retreat Free Strike confirmation (pin striker -> retreating model)
  const pendingRetreatFs = getPendingRetreatFreeStrike(state);
  if (pendingRetreatFs?.currentStrike) {
    const atkProfile = findProfileInState(state, pendingRetreatFs.currentStrike.strikerId);
    const atkState = state.units[pendingRetreatFs.currentStrike.strikerId];
    const tgtProfile = findProfileInState(state, pendingRetreatFs.retreatingUnitId);
    const tgtState = state.units[pendingRetreatFs.retreatingUnitId];
    if (
      atkProfile &&
      atkState &&
      !isUnitNonBlocking(atkState, ruleset.statusFlags) &&
      tgtProfile &&
      tgtState &&
      !isUnitNonBlocking(tgtState, ruleset.statusFlags)
    ) {
      return {
        observerId: atkProfile.id,
        observerPose: {
          x: atkState.x,
          y: atkState.y,
          z: atkState.z,
          rot: atkState.rot,
        },
        originKind: "unit",
        originStage: "unit",
        targetUnitId: tgtProfile.id,
        targetPoint: null,
        isPinnedCombatTarget: true,
      };
    }
  }

  // Priority 1 & 2: CombatPanel is open
  if (combatTargeting) {
    const atkProfile = findProfileInState(state, combatTargeting.attackerId);
    const atkState = state.units[combatTargeting.attackerId];
    if (
      !atkProfile ||
      !atkState ||
      isUnitNonBlocking(atkState, ruleset.statusFlags)
    ) {
      return null;
    }

    const attackerPose: LiveSightlineOriginPose = {
      x: atkState.x,
      y: atkState.y,
      z: atkState.z,
      rot: atkState.rot,
    };

    // Priority 1: Locked CombatPanel target stays pinned regardless of canvas hover
    if (combatTargeting.lockedTargetUnitId) {
      const lockedState = state.units[combatTargeting.lockedTargetUnitId];
      const lockedProfile = findProfileInState(
        state,
        combatTargeting.lockedTargetUnitId
      );
      if (
        lockedProfile &&
        lockedState &&
        !isUnitNonBlocking(lockedState, ruleset.statusFlags)
      ) {
        return {
          observerId: atkProfile.id,
          observerPose: attackerPose,
          originKind: "unit",
          originStage: "unit",
          targetUnitId: lockedProfile.id,
          targetPoint: null,
          isPinnedCombatTarget: true,
        };
      }
    }

    if (combatTargeting.lockedTargetPoint) {
      return {
        observerId: atkProfile.id,
        observerPose: attackerPose,
        originKind: "unit",
        originStage: "unit",
        targetUnitId: null,
        targetPoint: { ...combatTargeting.lockedTargetPoint },
        isPinnedCombatTarget: true,
      };
    }

    // Priority 2: CombatPanel open without a locked target -> slice to hovered candidate
    if (hoveredUnitId && hoveredUnitId !== atkProfile.id) {
      const tgtProfile = findProfileInState(state, hoveredUnitId);
      const tgtState = state.units[hoveredUnitId];
      if (
        tgtProfile &&
        tgtState &&
        !isUnitNonBlocking(tgtState, ruleset.statusFlags)
      ) {
        const allowFriendly = combatTargeting.actionMode === "torture";
        const validSide = allowFriendly
          ? tgtProfile.side === atkProfile.side
          : tgtProfile.side !== atkProfile.side;
        if (validSide) {
          return {
            observerId: atkProfile.id,
            observerPose: attackerPose,
            originKind: "unit",
            originStage: "unit",
            targetUnitId: tgtProfile.id,
            targetPoint: null,
            isPinnedCombatTarget: false,
          };
        }
      }
    }

    return null;
  }

  // Priority 3: Standard selection / active unit / Move LoS staged ghost origin -> hovered enemy
  const actingUnitId = state.activeActivation?.unitId ?? null;
  const fireteamPartnerId = state.activeActivation?.fireteamPartnerId ?? null;
  const stagedMatchesActorOrSelected = Boolean(
    stagedGhost &&
      (stagedGhost.unitId === actingUnitId ||
        stagedGhost.unitId === fireteamPartnerId ||
        stagedGhost.unitId === selectedUnitId)
  );

  const observerId = stagedMatchesActorOrSelected
    ? stagedGhost!.unitId
    : actingUnitId ?? selectedUnitId;

  if (!observerId) return null;
  const obsProfile = findProfileInState(state, observerId);
  const obsState = state.units[observerId];
  if (
    !obsProfile ||
    !obsState ||
    isUnitNonBlocking(obsState, ruleset.statusFlags)
  ) {
    return null;
  }

  if (!hoveredUnitId || hoveredUnitId === observerId) return null;
  const tgtProfile = findProfileInState(state, hoveredUnitId);
  const tgtState = state.units[hoveredUnitId];
  if (
    !tgtProfile ||
    !tgtState ||
    isUnitNonBlocking(tgtState, ruleset.statusFlags) ||
    tgtProfile.side === obsProfile.side
  ) {
    return null;
  }

  if (stagedGhost && stagedGhost.unitId === observerId) {
    const useScout =
      Boolean(stagedGhost.awaitingDashUnlock) ||
      stagedGhost.effectiveMoveDist > stagedGhost.maxMove + 1e-4;
    return {
      observerId,
      observerPose: useScout ? stagedGhost.scoutStop : stagedGhost.moveStop,
      originKind: "ghost",
      originStage: useScout ? "scout" : "move",
      targetUnitId: tgtProfile.id,
      targetPoint: null,
      isPinnedCombatTarget: false,
    };
  }

  return {
    observerId,
    observerPose: {
      x: obsState.x,
      y: obsState.y,
      z: obsState.z,
      rot: obsState.rot,
    },
    originKind: "unit",
    originStage: "unit",
    targetUnitId: tgtProfile.id,
    targetPoint: null,
    isPinnedCombatTarget: false,
  };
}

export function extractStagedGhostOriginFromStore(
  store: EngineStore,
  staged: StagedMoveGhost | null
): StagedGhostOriginInput | null {
  if (!staged) return null;
  const eval3D = evaluateStagedMoveGhost({
    store,
    staged,
    shiftBypass: false,
  });
  if (!eval3D) return null;
  const scoutPos =
    eval3D.overshootPath.length >= 2
      ? eval3D.overshootPath[eval3D.overshootPath.length - 1]
      : staged.desiredPos;
  const rot = roundCoord(staged.desiredRot);
  return {
    unitId: staged.unitId,
    effectiveMoveDist: eval3D.effectiveMoveDist,
    maxMove: staged.awaitingDashUnlock ? 0 : staged.maxMoveInches,
    awaitingDashUnlock: Boolean(staged.awaitingDashUnlock),
    moveStop: {
      x: roundCoord(eval3D.landingPos.x),
      y: roundCoord(eval3D.landingPos.y),
      z: roundCoord(eval3D.landingZ),
      rot,
    },
    scoutStop: {
      x: roundCoord(scoutPos.x),
      y: roundCoord(scoutPos.y),
      z: roundCoord(eval3D.desiredEndZ),
      rot,
    },
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pickBestHoverCombatAction(
  state: MatchState,
  ruleset: RulesetConstants,
  attackerId: string,
  gap3D: number
): UnitCombatActionOption | null {
  const actions = extractUnitCombatActions(state, ruleset, attackerId, {
    ignoreActivationLocks: true,
  }).filter((a) => !a.isCharmOfAcedia && a.actionMode !== "torture");
  if (actions.length === 0) return null;

  const inMelee = gap3D <= ruleset.movement.meleeRangeInches + 1e-4;
  if (inMelee) {
    const melee =
      actions.find((a) => a.isMeleeAttack && !a.isOffHand && a.enabled) ??
      actions.find((a) => a.isMeleeAttack) ??
      actions.find((a) => a.isPistolInMelee) ??
      actions[0];
    return melee ?? null;
  }

  const ranged = actions.filter(
    (a): a is UnitCombatActionOption & { rangeInches: number } =>
      !a.isMeleeAttack &&
      !a.isPistolInMelee &&
      typeof a.rangeInches === "number" &&
      a.rangeInches > 0
  );
  if (ranged.length > 0) {
    const inRange = ranged.filter((a) => a.rangeInches >= gap3D - 1e-4);
    if (inRange.length > 0) {
      // Prefer primary non-grenade ranged weapon when in range
      return (
        inRange.find((a) => a.isRangedAttack && !a.isGrenade && !a.isOffHand) ??
        inRange[0]
      );
    }
    // Otherwise return longest-range weapon so out-of-range reason is visible
    return [...ranged].sort((a, b) => b.rangeInches - a.rangeInches)[0];
  }

  return actions[0] ?? null;
}

export interface LeftTacticalDockCallbacks {
  onLayoutResize: () => void;
  onModeChanged?: (isTacticalVisible: boolean) => void;
}

export interface LeftDockScoutPreviewContext {
  projectedState: MatchState;
  observerId: string;
  targetUnitId: string;
  preview: CombatPreviewContext;
  cursorScreen: Point2D | null;
  attackerCode: string;
  attackerName: string;
  isEnemyGhost: boolean;
}

export interface LeftDockHoverSnapshot {
  screenPos: Point2D | null;
  worldPos: Point2D | null;
  hoveredUnitId: string | null;
  activeDragGhost: LiveCanvasDragGhost | null;
}

/**
 * Host controller for the auto-switching Left Sidebar (`⚔ Tactical HUD` | `🧱 Spawner`),
 * owning the stacked Tactical Dock slots (`#left-dock-turn-slot`, `#left-dock-los-slot`)
 * and the embedded always-live 2.5D Sightline cross-section.
 */
export class LeftTacticalDock {
  private hostEl: HTMLElement;
  private store: EngineStore;
  private callbacks: LeftTacticalDockCallbacks;

  private shadeToggleBtn!: HTMLButtonElement;
  private shadeChevronEl!: HTMLSpanElement;
  private shadeBodyEl!: HTMLDivElement;
  private tabsEl!: HTMLDivElement;
  private tabTacticalBtn!: HTMLButtonElement;
  private tabSpawnerBtn!: HTMLButtonElement;
  private tacticalPaneEl!: HTMLDivElement;
  private spawnerPaneEl!: HTMLDivElement;
  private spawnerBannerEl!: HTMLDivElement;
  private spawnerMountEl!: HTMLDivElement;
  private lastSpawnerBannerKey = "";

  private setupSlotEl!: HTMLDivElement;
  private turnSlotEl!: HTMLDivElement;
  private losSlotEl!: HTMLDivElement;
  private standaloneSetupOpen = false;

  // Embedded Live 2.5D Sightline panel elements
  private losPairEl!: HTMLDivElement;
  private losOriginBadgeEl!: HTMLSpanElement;
  private losVerdictBadgeEl!: HTMLSpanElement;
  private losMetricsEl!: HTMLDivElement;
  private losSliceRenderer!: LoSSliceRenderer;

  private modeState: LeftSidebarModeState = createInitialLeftSidebarModeState();
  private lastHover: LeftDockHoverSnapshot = {
    screenPos: null,
    worldPos: null,
    hoveredUnitId: null,
    activeDragGhost: null,
  };
  private lastTacticalVisible = false;

  constructor(
    hostEl: HTMLElement,
    store: EngineStore,
    callbacks: LeftTacticalDockCallbacks
  ) {
    this.hostEl = hostEl;
    this.store = store;
    this.callbacks = callbacks;

    this.buildDOM();
    // Apply initial mode silently during construction so parent callbacks
    // never fire synchronously before sibling UI widgets & canvas are mounted.
    this.syncModeFromStore({ suppressCallbacks: true });
  }

  private buildDOM(): void {
    this.hostEl.innerHTML = `
      <button
        type="button"
        id="left-dock-shade-toggle"
        class="dock-shade-header dock-shade-header-left"
        aria-expanded="true"
        aria-controls="left-dock-body"
        title="Collapse / Expand Tactical Dock"
      >
        <span class="dock-shade-icon" aria-hidden="true">◧</span>
        <span class="dock-shade-title">TACTICAL DOCK</span>
        <span class="dock-shade-chevron" aria-hidden="true">▾</span>
      </button>

      <div id="left-dock-body" class="dock-shade-body">
        <div id="left-dock-tabs" class="left-dock-tabs hidden" role="tablist" aria-label="Left Sidebar Mode">
          <button
            type="button"
            id="left-tab-tactical"
            class="left-dock-tab"
            role="tab"
            data-left-tab="tactical"
            aria-selected="false"
          >
            ⚔ Tactical HUD
          </button>
          <button
            type="button"
            id="left-tab-spawner"
            class="left-dock-tab active"
            role="tab"
            data-left-tab="spawner"
            aria-selected="true"
          >
            🧱 Spawner
          </button>
        </div>

        <div id="left-dock-tactical-pane" class="left-dock-pane left-dock-tactical-pane hidden">
          <div id="left-dock-setup-slot" class="left-dock-slot left-dock-setup-slot"></div>
          <div id="left-dock-turn-slot" class="left-dock-slot left-dock-turn-slot"></div>

          <div id="left-dock-los-slot" class="left-dock-slot left-dock-los-slot">
            <section class="left-los-panel" aria-label="2.5D Sightline">
              <div class="left-los-head">
                <div class="left-los-title-row">
                  <span class="left-los-heading">📐 2.5D Sightline</span>
                  <span id="left-los-origin-badge" class="left-los-origin-badge origin-idle">IDLE</span>
                </div>
                <div class="left-los-sub-row">
                  <div id="left-los-pair" class="left-los-pair"><span class="left-los-idle-pair">No active target</span></div>
                  <span id="left-los-verdict" class="los-badge los-idle hidden" aria-hidden="true"></span>
                </div>
              </div>
              <div id="left-los-slice-mount" class="los-slice-frame left-los-slice-frame"></div>
              <div id="left-los-metrics" class="los-metrics-bar left-los-metrics hidden"></div>
            </section>
          </div>
        </div>

        <div id="left-dock-spawner-pane" class="left-dock-pane left-dock-spawner-pane">
          <div id="left-dock-spawner-banner" class="left-dock-spawner-banner hidden" role="status" aria-live="polite"></div>
          <div id="left-dock-spawner-mount" class="left-dock-spawner-mount"></div>
        </div>
      </div>
    `;

    this.shadeToggleBtn = this.hostEl.querySelector<HTMLButtonElement>(
      "#left-dock-shade-toggle"
    )!;
    this.shadeChevronEl = this.shadeToggleBtn.querySelector<HTMLSpanElement>(
      ".dock-shade-chevron"
    )!;
    this.shadeBodyEl =
      this.hostEl.querySelector<HTMLDivElement>("#left-dock-body")!;
    this.tabsEl = this.hostEl.querySelector<HTMLDivElement>("#left-dock-tabs")!;
    this.tabTacticalBtn =
      this.hostEl.querySelector<HTMLButtonElement>("#left-tab-tactical")!;
    this.tabSpawnerBtn =
      this.hostEl.querySelector<HTMLButtonElement>("#left-tab-spawner")!;
    this.tacticalPaneEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-tactical-pane"
    )!;
    this.spawnerPaneEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-spawner-pane"
    )!;
    this.spawnerBannerEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-spawner-banner"
    )!;
    this.spawnerMountEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-spawner-mount"
    )!;

    this.setupSlotEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-setup-slot"
    )!;
    this.turnSlotEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-turn-slot"
    )!;
    this.losSlotEl = this.hostEl.querySelector<HTMLDivElement>(
      "#left-dock-los-slot"
    )!;

    this.losPairEl =
      this.hostEl.querySelector<HTMLDivElement>("#left-los-pair")!;
    this.losOriginBadgeEl = this.hostEl.querySelector<HTMLSpanElement>(
      "#left-los-origin-badge"
    )!;
    this.losVerdictBadgeEl =
      this.hostEl.querySelector<HTMLSpanElement>("#left-los-verdict")!;
    this.losMetricsEl =
      this.hostEl.querySelector<HTMLDivElement>("#left-los-metrics")!;

    const sliceMount = this.hostEl.querySelector<HTMLDivElement>(
      "#left-los-slice-mount"
    )!;
    this.losSliceRenderer = new LoSSliceRenderer(sliceMount, 130, {
      idleGrid: true,
      idleLines: [
        "Hover or target an enemy to view",
        "2.5D vertical sightline",
      ],
    });

    this.shadeToggleBtn.addEventListener("click", () => {
      this.toggleCollapsed();
    });
    this.tabTacticalBtn.addEventListener("click", () => {
      this.setManualTab("tactical");
    });
    this.tabSpawnerBtn.addEventListener("click", () => {
      this.setManualTab("spawner");
    });
  }

  getSetupSlotEl(): HTMLDivElement {
    return this.setupSlotEl;
  }

  getTurnSlotEl(): HTMLDivElement {
    return this.turnSlotEl;
  }

  getSpawnerPaneEl(): HTMLDivElement {
    return this.spawnerMountEl;
  }

  isStandaloneSetupOpen(): boolean {
    return this.standaloneSetupOpen;
  }

  setStandaloneSetupOpen(open: boolean): void {
    if (this.standaloneSetupOpen === open) return;
    this.standaloneSetupOpen = open;
    this.syncModeFromStore();
  }

  isCollapsed(): boolean {
    return this.hostEl.classList.contains("collapsed");
  }

  private syncShadeHeader(): void {
    const collapsed = this.isCollapsed();
    this.shadeToggleBtn.setAttribute(
      "aria-expanded",
      collapsed ? "false" : "true"
    );
    this.shadeChevronEl.textContent = collapsed ? "▴" : "▾";
    this.shadeBodyEl.classList.toggle("is-shaded", collapsed);
  }

  setCollapsed(
    collapsed: boolean,
    opts?: { suppressCallbacks?: boolean }
  ): void {
    const changed = this.isCollapsed() !== collapsed;
    this.hostEl.classList.toggle("collapsed", collapsed);
    this.syncShadeHeader();
    this.applyVisualMode(
      Boolean(this.store.getState().matchConfig) || this.standaloneSetupOpen,
      opts?.suppressCallbacks
    );
    if (changed && !opts?.suppressCallbacks) {
      this.notifyLayoutResize();
    }
  }

  toggleCollapsed(): void {
    this.setCollapsed(!this.isCollapsed());
  }

  getActiveMode(): LeftDockMode {
    return this.modeState.activeMode;
  }

  isTacticalHudVisible(): boolean {
    const hasMatchOrSetup =
      Boolean(this.store.getState().matchConfig) || this.standaloneSetupOpen;
    return (
      hasMatchOrSetup &&
      this.modeState.activeMode === "tactical" &&
      !this.isCollapsed()
    );
  }

  private notifyLayoutResize(): void {
    this.callbacks.onLayoutResize();
    if (typeof window !== "undefined") {
      if (typeof window.dispatchEvent === "function") {
        const ev =
          typeof Event !== "undefined"
            ? new Event("resize")
            : ({ type: "resize" } as Event);
        window.dispatchEvent(ev);
      }
      window.requestAnimationFrame?.(() => {
        this.callbacks.onLayoutResize();
      });
    }
  }

  private applyVisualMode(showTabs: boolean, suppressCallbacks = false): void {
    this.syncShadeHeader();
    const isTactical = showTabs && this.modeState.activeMode === "tactical";
    const wasTacticalClass = this.hostEl.classList.contains("is-tactical-mode");

    this.tabsEl.classList.toggle("hidden", !showTabs);
    this.hostEl.classList.toggle("is-tactical-mode", isTactical);
    this.tacticalPaneEl.classList.toggle("hidden", !isTactical);
    this.spawnerPaneEl.classList.toggle("hidden", isTactical);

    this.tabTacticalBtn.classList.toggle("active", isTactical);
    this.tabTacticalBtn.setAttribute("aria-selected", isTactical ? "true" : "false");
    this.tabSpawnerBtn.classList.toggle("active", !isTactical);
    this.tabSpawnerBtn.setAttribute("aria-selected", !isTactical ? "true" : "false");

    const state = this.store.getState();
    const phase = state.scenarioState?.phase ?? null;
    const hideSightline = shouldHideSightlinePanel({
      phase,
      isStandaloneSetupOpen: this.standaloneSetupOpen,
      deployedUnitCount: Object.keys(state.units).length,
    });
    this.losSlotEl.classList.toggle("hidden", hideSightline);
    const isPreGameSetupActive =
      phase === "terrain_review" ||
      (!state.matchConfig && this.standaloneSetupOpen);
    this.tacticalPaneEl.classList.toggle("is-pregame-setup", isPreGameSetupActive);

    const isPreGameBannerPhase =
      phase === "terrain_review" ||
      phase === "deployment_rolloff" ||
      (!state.matchConfig && this.standaloneSetupOpen);
    this.tabTacticalBtn.classList.toggle(
      "has-phase-alert",
      showTabs && !isTactical && isPreGameBannerPhase
    );
    this.syncSpawnerPhaseBanner(
      showTabs && !isTactical ? phase : null,
      showTabs && !isTactical && !state.matchConfig && this.standaloneSetupOpen
    );

    if (!suppressCallbacks && wasTacticalClass !== isTactical) {
      this.notifyLayoutResize();
    }

    const tacticalVisibleNow = this.isTacticalHudVisible();
    if (tacticalVisibleNow !== this.lastTacticalVisible) {
      this.lastTacticalVisible = tacticalVisibleNow;
      if (!suppressCallbacks) {
        this.callbacks.onModeChanged?.(tacticalVisibleNow);
      }
    }
  }

  private syncSpawnerPhaseBanner(
    phase: MatchPhase | null,
    standaloneActive = false
  ): void {
    const showBanner =
      phase === "terrain_review" ||
      phase === "deployment_rolloff" ||
      standaloneActive;
    const key = showBanner ? (phase ?? "standalone_map") : "";
    if (key === this.lastSpawnerBannerKey) {
      return;
    }
    this.lastSpawnerBannerKey = key;

    if (!showBanner) {
      this.spawnerBannerEl.classList.add("hidden");
      this.spawnerBannerEl.innerHTML = "";
      return;
    }

    const isTerrainReview = phase === "terrain_review";
    const isStandalone = !phase && standaloneActive;
    this.spawnerBannerEl.classList.remove("hidden");
    this.spawnerBannerEl.innerHTML = `
      <div class="left-dock-spawner-banner-head">
        <span>${
          isTerrainReview
            ? "🔧 Match Terrain Review Active"
            : isStandalone
            ? "🌍 Standalone Map Generator Active"
            : "🎲 Match DZ Roll-Off Active"
        }</span>
      </div>
      <div class="left-dock-spawner-banner-actions">
        <button type="button" id="left-spawner-back-hud" class="action-btn ${
          isTerrainReview ? "secondary-btn" : "primary-btn"
        } compact-btn">
          ← Back to Tactical HUD
        </button>
        ${
          isTerrainReview
            ? `
              <button type="button" id="left-spawner-lock-terrain" class="action-btn primary-btn compact-btn">
                🔒 Lock Terrain &amp; Roll Off DZs →
              </button>
            `
            : ""
        }
      </div>
    `;

    this.spawnerBannerEl
      .querySelector<HTMLButtonElement>("#left-spawner-back-hud")
      ?.addEventListener("click", () => {
        this.setManualTab("tactical");
      });

    this.spawnerBannerEl
      .querySelector<HTMLButtonElement>("#left-spawner-lock-terrain")
      ?.addEventListener("click", () => {
        const pgsLockBtn =
          this.setupSlotEl.querySelector<HTMLButtonElement>("#pgs-lock-terrain");
        if (pgsLockBtn) {
          pgsLockBtn.click();
          return;
        }
        const hudLockBtn =
          this.turnSlotEl.querySelector<HTMLButtonElement>("#thud-lock-terrain");
        if (hudLockBtn) {
          hudLockBtn.click();
          return;
        }
        this.store.applyMatchStateMutation((draft) => {
          lockTerrainAndBeginDzRollOff(draft, {
            editedManually: Boolean(draft.matchConfig?.terrainEditedManually),
            builderSide: draft.matchConfig?.terrainBuilderSide ?? "south",
          });
        });
      });
  }

  syncModeFromStore(opts?: { suppressCallbacks?: boolean }): void {
    const suppressCallbacks = Boolean(opts?.suppressCallbacks);
    const state = this.store.getState();
    const res = resolveLeftSidebarMode({
      hasMatchConfig: Boolean(state.matchConfig),
      phase: state.scenarioState?.phase ?? null,
      prevState: this.modeState,
      standaloneSetupOpen: this.standaloneSetupOpen,
    });
    this.modeState = res.nextState;

    const wasCollapsed = this.isCollapsed();
    if (res.shouldAutoExpand && wasCollapsed) {
      this.hostEl.classList.remove("collapsed");
    }
    this.applyVisualMode(res.showTabs, suppressCallbacks);
    if (!suppressCallbacks && res.shouldAutoExpand && wasCollapsed) {
      this.notifyLayoutResize();
    }
  }

  setManualTab(tab: LeftDockMode): void {
    const hasMatchOrSetup =
      Boolean(this.store.getState().matchConfig) || this.standaloneSetupOpen;
    if (!hasMatchOrSetup && tab === "tactical") return;
    this.modeState = applyManualLeftSidebarTab(this.modeState, tab);
    if (this.isCollapsed()) {
      this.hostEl.classList.remove("collapsed");
    }
    this.applyVisualMode(hasMatchOrSetup);
    this.notifyLayoutResize();
  }

  /**
   * Window-shade toggle helper (preserved for backward compatibility).
   * Strictly preserves whichever tab (`⚔ Tactical HUD` or `🧱 Spawner`) is active.
   */
  handleTopBarToggle(): void {
    this.toggleCollapsed();
  }

  /**
   * Ensures `⚔ Tactical HUD` is visible so the embedded `2.5D Sightline & Target Odds`
   * stays live while `CombatPanel` is open in the bottom strip (zero vertical scroll jump).
   */
  ensureTacticalHudAndScrollToCombat(): void {
    if (!this.store.getState().matchConfig) return;
    let layoutChanged = false;
    if (this.isCollapsed()) {
      this.hostEl.classList.remove("collapsed");
      layoutChanged = true;
    }
    if (this.modeState.activeMode !== "tactical") {
      this.modeState = applyManualLeftSidebarTab(this.modeState, "tactical");
      layoutChanged = true;
    }
    this.applyVisualMode(true);
    if (layoutChanged) {
      this.notifyLayoutResize();
    }
  }

  updateLiveHover(info: LeftDockHoverSnapshot): void {
    this.lastHover = info;
  }

  clearLiveHover(): void {
    this.lastHover = {
      screenPos: null,
      worldPos: null,
      hoveredUnitId: null,
      activeDragGhost: null,
    };
  }

  getLastHover(): LeftDockHoverSnapshot {
    return this.lastHover;
  }

  /**
   * Updates the permanently docked 2.5D Sightline cross-section canvas in `#left-dock-los-slot`
   * AND positions the floating `XcomHoverCard` next to the hovered or CombatPanel-locked target.
   */
  refreshSightlineAndOdds(
    combatPanel: CombatPanel,
    xcomHoverCard: XcomHoverCard,
    projection?:
      | ((wx: number, wy: number) => Point2D)
      | {
          worldToScreen: (wx: number, wy: number) => Point2D;
          getPxPerInch?: () => number;
        },
    scoutOpts?: {
      hasActiveScoutGhosts?: boolean;
      scoutPreview?: LeftDockScoutPreviewContext | null;
    }
  ): void {
    const worldToScreen =
      typeof projection === "function" ? projection : projection?.worldToScreen;
    const pxPerInch =
      typeof projection === "object" && projection?.getPxPerInch
        ? projection.getPxPerInch()
        : 18;

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    if (hasPendingInterrupt(state)) {
      this.renderIdleSliceUi();
      xcomHoverCard.hide();
      return;
    }
    const ct = this.store.getCombatTargeting();
    const hideSightline = shouldHideSightlinePanel({
      phase: state.scenarioState?.phase ?? null,
      isStandaloneSetupOpen: this.standaloneSetupOpen,
      deployedUnitCount: Object.keys(state.units).length,
    });
    this.losSlotEl.classList.toggle("hidden", hideSightline);
    const tacticalVisible = this.isTacticalHudVisible() && !hideSightline;

    const getUnitScreenRadiusPx = (prof: UnitProfile | undefined): number => {
      if (!prof) return 14;
      const radii = getBaseRadiiInches(prof.base);
      return Math.max(8, Math.max(radii.rx, radii.ry) * pxPerInch);
    };

    // Transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`) takes clean priority while ghosts are parked
    if (scoutOpts?.hasActiveScoutGhosts && !ct && !state.pendingReaction) {
      const sp = scoutOpts.scoutPreview ?? null;
      if (!sp) {
        this.renderIdleSliceUi();
        xcomHoverCard.hide();
        return;
      }
      const obsProf = findProfileInState(sp.projectedState, sp.observerId);
      const obsU = sp.projectedState.units[sp.observerId];
      const tgtProf = findProfileInState(sp.projectedState, sp.targetUnitId);
      const tgtU = sp.projectedState.units[sp.targetUnitId];
      if (!obsProf || !obsU || !tgtProf || !tgtU) {
        this.renderIdleSliceUi();
        xcomHoverCard.hide();
        return;
      }

      if (tacticalVisible) {
        const scoutLos: LoSResult25D = computeLoS25D({
          observerProfile: obsProf,
          observerState: obsU,
          targetProfile: tgtProf,
          targetState: tgtU,
          terrain: sp.projectedState.terrain,
          statusFlags: ruleset.statusFlags,
          infiniteHeightTags: ruleset.los?.infiniteHeightTags,
          unitOccluders: collectMatchStateUnitLoSOccluders(
            sp.projectedState,
            ruleset.statusFlags,
            [obsProf.id, tgtProf.id]
          ),
        });
        this.losOriginBadgeEl.className =
          "left-los-origin-badge origin-ghost stage-scout";
        this.losOriginBadgeEl.textContent = "GHOST ORIGIN • SCOUT";
        const statusClass =
          scoutLos.status === "CLEAR"
            ? "los-clear"
            : scoutLos.status === "PARTIAL"
            ? "los-partial"
            : "los-blocked";
        this.losVerdictBadgeEl.className = `los-badge ${statusClass}`;
        this.losVerdictBadgeEl.textContent = formatLoSVerdictLabel(
          scoutLos.status
        );
        this.losVerdictBadgeEl.removeAttribute("aria-hidden");
        this.losPairEl.innerHTML = `
          <span class="los-hud-unit side-${obsProf.side}">[${escapeHtml(
          obsProf.code
        )}]</span>
          <span class="los-hud-arrow">→</span>
          <span class="los-hud-unit side-${tgtProf.side}">[${escapeHtml(
          tgtProf.code
        )}]</span>
        `;
        this.losMetricsEl.classList.remove("hidden");
        this.losMetricsEl.innerHTML = `
          <div><span>2D Gap</span><strong>${scoutLos.horizGap.toFixed(
            2
          )}"</strong></div>
          <div><span>3D Gap</span><strong>${scoutLos.gap3D.toFixed(
            2
          )}"</strong></div>
          <div class="los-span-col">
            <span>Eye → Target Z</span>
            <strong>${formatSignedInches(
              scoutLos.eyeZ
            )} → [${formatSignedInches(scoutLos.z2)}..${formatSignedInches(
          scoutLos.z2 + scoutLos.h2
        )}]</strong>
          </div>
        `;
        this.losSliceRenderer.render(scoutLos, obsProf, tgtProf);
      } else {
        this.renderIdleSliceUi();
      }

      const attackerScreen = worldToScreen
        ? worldToScreen(obsU.x, obsU.y)
        : null;
      const targetScreen = worldToScreen
        ? worldToScreen(tgtU.x, tgtU.y)
        : sp.cursorScreen;
      const blastRadiusPx =
        (sp.preview.action.parsed.blastRadiusInches ?? 0) * pxPerInch;
      xcomHoverCard.update(
        {
          cursorScreen: sp.cursorScreen ?? targetScreen,
          attackerScreen,
          targetScreen,
          targetBaseRadiusPx: getUnitScreenRadiusPx(tgtProf),
          blastRadiusPx,
          attackerBaseRadiusPx: getUnitScreenRadiusPx(obsProf),
          targetLocked: false,
          scoutPreview: {
            attackerCode: sp.attackerCode,
            attackerName: sp.attackerName,
            isEnemyGhost: sp.isEnemyGhost,
          },
        },
        sp.preview
      );
      return;
    }

    const sel = this.store.getSelection();
    const selectedUnitId = sel?.kind === "unit" ? sel.id : null;

    // Resolve staged Move LoS ghost (live active drag ghost takes precedence over parked stagedMove)
    const stagedGhost: StagedGhostOriginInput | null =
      this.lastHover.activeDragGhost ??
      extractStagedGhostOriginFromStore(this.store, this.store.getStagedMove());

    const resolved = resolveLiveSightlinePair({
      state,
      ruleset,
      selectedUnitId,
      hoveredUnitId: this.lastHover.hoveredUnitId,
      combatTargeting: ct,
      stagedGhost,
    });

    const pendingPreInjury = getPendingCombatPreInjury(state);
    const updateStep2PreInjuryCard = (): boolean => {
      if (!pendingPreInjury) return false;
      const snap = combatPanel.buildPendingPreInjuryHoverSnapshot();
      if (!snap || snap.targets.length === 0) return false;
      const fin = pendingPreInjury.payload.finalization;
      const atkState = state.units[fin.attackerId];
      const atkProf = this.store.findUnitProfile(fin.attackerId);
      const activeUid = snap.activeUnitId;
      const tgtState = state.units[activeUid];
      const tgtProf = this.store.findUnitProfile(activeUid);
      const attackerScreen =
        atkState && worldToScreen ? worldToScreen(atkState.x, atkState.y) : null;
      const targetScreen =
        tgtState && worldToScreen
          ? worldToScreen(tgtState.x, tgtState.y)
          : this.lastHover.screenPos;
      xcomHoverCard.updateStep2(
        {
          cursorScreen: this.lastHover.screenPos ?? targetScreen,
          attackerScreen,
          targetScreen,
          targetBaseRadiusPx: getUnitScreenRadiusPx(tgtProf),
          blastRadiusPx: 0,
          attackerBaseRadiusPx: getUnitScreenRadiusPx(atkProf),
          targetLocked: true,
          activeDeckUnitId: activeUid,
        },
        snap
      );
      return true;
    };

    const pendingRetreatFs = getPendingRetreatFreeStrike(state);
    const updateRetreatFreeStrikeCard = (): boolean => {
      if (!pendingRetreatFs?.currentStrike) return false;
      const preview = combatPanel.buildPendingRetreatFreeStrikePreview();
      if (!preview || !preview.targetUnit) return false;
      const atkState = state.units[pendingRetreatFs.currentStrike.strikerId];
      const atkProf = this.store.findUnitProfile(
        pendingRetreatFs.currentStrike.strikerId
      );
      const tgtState = preview.targetUnit.state;
      const tgtProf = preview.targetUnit.profile;
      const attackerScreen =
        atkState && worldToScreen ? worldToScreen(atkState.x, atkState.y) : null;
      const targetScreen = worldToScreen
        ? worldToScreen(tgtState.x, tgtState.y)
        : this.lastHover.screenPos;
      xcomHoverCard.update(
        {
          cursorScreen: this.lastHover.screenPos ?? targetScreen,
          attackerScreen,
          targetScreen,
          targetBaseRadiusPx: getUnitScreenRadiusPx(tgtProf),
          blastRadiusPx: 0,
          attackerBaseRadiusPx: getUnitScreenRadiusPx(atkProf),
          targetLocked: true,
        },
        preview
      );
      return true;
    };

    if (!tacticalVisible) {
      // Tactical HUD is hidden (Sandbox or Spawner tab) — drive floating XcomHoverCard strictly for CombatPanel / Step 2 / Retreat Free Strike
      this.renderIdleSliceUi();
      if (updateStep2PreInjuryCard()) {
        return;
      }
      if (updateRetreatFreeStrikeCard()) {
        return;
      }
      if (!ct) {
        xcomHoverCard.resetAndHide();
        return;
      }
      this.updateCombatPanelOddsCard(
        ct,
        combatPanel,
        xcomHoverCard,
        worldToScreen,
        pxPerInch
      );
      return;
    }

    if (!resolved) {
      this.renderIdleSliceUi();
      if (updateStep2PreInjuryCard()) {
        return;
      }
      if (updateRetreatFreeStrikeCard()) {
        return;
      }
      if (ct) {
        this.updateCombatPanelOddsCard(
          ct,
          combatPanel,
          xcomHoverCard,
          worldToScreen,
          pxPerInch
        );
      } else {
        xcomHoverCard.hide();
      }
      return;
    }

    const obsProfile = this.store.findUnitProfile(resolved.observerId);
    const obsBaseState = state.units[resolved.observerId];
    if (!obsProfile || !obsBaseState) {
      this.renderIdleSliceUi();
      xcomHoverCard.hide();
      return;
    }

    const virtualObsState: UnitState = {
      ...obsBaseState,
      x: resolved.observerPose.x,
      y: resolved.observerPose.y,
      z: resolved.observerPose.z,
      rot: resolved.observerPose.rot,
    };

    let tgtProfile: UnitProfile | undefined;
    let tgtState: UnitState | undefined;
    if (resolved.targetUnitId) {
      tgtProfile = this.store.findUnitProfile(resolved.targetUnitId);
      tgtState = state.units[resolved.targetUnitId];
    } else if (resolved.targetPoint) {
      tgtProfile = {
        id: "__ground_pt__",
        side: obsProfile.side === "south" ? "north" : "south",
        code: "PT",
        name: `Ground (${resolved.targetPoint.x.toFixed(1)}", ${resolved.targetPoint.y.toFixed(1)}")`,
        unitType: "custom",
        base: { kind: "round", mm: 1 },
        silhouetteHeight: 0.04,
        move: 0,
        fly: false,
        keywords: [],
        auras: [],
      };
      tgtState = {
        x: resolved.targetPoint.x,
        y: resolved.targetPoint.y,
        z: resolved.targetPoint.z,
        rot: 0,
        markers: {},
        flags: [],
      };
    }

    if (!tgtProfile || !tgtState) {
      this.renderIdleSliceUi();
      xcomHoverCard.hide();
      return;
    }

    const los: LoSResult25D = computeLoS25D({
      observerProfile: obsProfile,
      observerState: virtualObsState,
      targetProfile: tgtProfile,
      targetState: tgtState,
      terrain: state.terrain,
      statusFlags: ruleset.statusFlags,
      infiniteHeightTags: ruleset.los?.infiniteHeightTags,
      unitOccluders: collectMatchStateUnitLoSOccluders(
        state,
        ruleset.statusFlags,
        [obsProfile.id, tgtProfile.id]
      ),
    });

    // Update header badges & metrics
    if (resolved.originKind === "ghost") {
      this.losOriginBadgeEl.className = `left-los-origin-badge origin-ghost stage-${resolved.originStage}`;
      this.losOriginBadgeEl.textContent =
        resolved.originStage === "scout"
          ? "GHOST ORIGIN • SCOUT"
          : "GHOST ORIGIN";
    } else if (resolved.isPinnedCombatTarget) {
      this.losOriginBadgeEl.className = "left-los-origin-badge origin-pinned";
      this.losOriginBadgeEl.textContent = "PINNED TARGET";
    } else {
      this.losOriginBadgeEl.className = "left-los-origin-badge origin-unit";
      this.losOriginBadgeEl.textContent = "UNIT ORIGIN";
    }

    const statusClass =
      los.status === "CLEAR"
        ? "los-clear"
        : los.status === "PARTIAL"
        ? "los-partial"
        : "los-blocked";
    this.losVerdictBadgeEl.className = `los-badge ${statusClass}`;
    this.losVerdictBadgeEl.textContent = formatLoSVerdictLabel(los.status);
    this.losVerdictBadgeEl.removeAttribute("aria-hidden");

    this.losPairEl.innerHTML = `
      <span class="los-hud-unit side-${obsProfile.side}">[${escapeHtml(
      obsProfile.code
    )}]</span>
      <span class="los-hud-arrow">→</span>
      <span class="los-hud-unit side-${tgtProfile.side}">[${escapeHtml(
      tgtProfile.code
    )}]</span>
    `;

    this.losMetricsEl.classList.remove("hidden");
    this.losMetricsEl.innerHTML = `
      <div><span>2D Gap</span><strong>${los.horizGap.toFixed(2)}"</strong></div>
      <div><span>3D Gap</span><strong>${los.gap3D.toFixed(2)}"</strong></div>
      <div class="los-span-col">
        <span>Eye → Target Z</span>
        <strong>${formatSignedInches(los.eyeZ)} → [${formatSignedInches(
      los.z2
    )}..${formatSignedInches(los.z2 + los.h2)}]</strong>
      </div>
    `;

    this.losSliceRenderer.render(los, obsProfile, tgtProfile);

    // Drive floating XcomHoverCard Target Odds
    if (updateStep2PreInjuryCard()) {
      return;
    }
    if (updateRetreatFreeStrikeCard()) {
      return;
    }
    if (ct) {
      this.updateCombatPanelOddsCard(
        ct,
        combatPanel,
        xcomHoverCard,
        worldToScreen,
        pxPerInch
      );
      return;
    }

    // Outside CombatPanel: synthesize live floating Target Odds next to hovered enemy from active or staged ghost origin,
    // EXCEPT when a non-attack placement/pick mode (e.g. Left-Hand Path teleport, deploy, reinforcement, marker)
    // or non-attack ★ Actions / post_deploy_secret view is staged (prevents phantom "Out of range (...)" hover pills).
    const activePickKind = this.store.getCanvasPickMode()?.kind ?? null;
    const suppressNonAttackPlacementHover =
      activePickKind === "redeploy_point" ||
      activePickKind === "deploy_unit" ||
      activePickKind === "deploy_reinforcement" ||
      activePickKind === "place_scenario_marker" ||
      state.scenarioState?.phase === "post_deploy_secret" ||
      combatPanel.isSpecialActionsOpenForUnit(resolved.observerId);

    if (resolved.targetUnitId && !suppressNonAttackPlacementHover) {
      const evalState: MatchState =
        resolved.originKind === "ghost"
          ? {
              ...state,
              units: {
                ...state.units,
                [resolved.observerId]: virtualObsState,
              },
            }
          : state;
      const bestAction = pickBestHoverCombatAction(
        evalState,
        ruleset,
        resolved.observerId,
        los.gap3D
      );
      const preview: CombatPreviewContext | null = bestAction
        ? buildCombatPreviewContext({
            state: evalState,
            ruleset,
            attackerId: resolved.observerId,
            action: bestAction,
            targetUnitId: resolved.targetUnitId,
          })
        : null;
      const attackerScreen = worldToScreen
        ? worldToScreen(resolved.observerPose.x, resolved.observerPose.y)
        : null;
      const targetScreen = worldToScreen
        ? worldToScreen(tgtState.x, tgtState.y)
        : this.lastHover.screenPos;
      const blastRadiusPx =
        (preview?.action.parsed.blastRadiusInches ?? 0) * pxPerInch;
      xcomHoverCard.update(
        {
          cursorScreen: this.lastHover.screenPos ?? targetScreen,
          attackerScreen,
          targetScreen,
          targetBaseRadiusPx: getUnitScreenRadiusPx(tgtProfile),
          blastRadiusPx,
          attackerBaseRadiusPx: getUnitScreenRadiusPx(obsProfile),
          targetLocked: false,
        },
        preview
      );
    } else {
      xcomHoverCard.hide();
    }
  }

  private renderIdleSliceUi(): void {
    this.losOriginBadgeEl.className = "left-los-origin-badge origin-idle";
    this.losOriginBadgeEl.textContent = "IDLE";
    this.losVerdictBadgeEl.className = "los-badge los-idle hidden";
    this.losVerdictBadgeEl.textContent = "";
    this.losVerdictBadgeEl.setAttribute("aria-hidden", "true");
    this.losPairEl.innerHTML = `<span class="left-los-idle-pair">No active target</span>`;
    this.losMetricsEl.classList.add("hidden");
    this.losMetricsEl.innerHTML = "";
    this.losSliceRenderer.render(null);
  }

  private updateCombatPanelOddsCard(
    ct: CombatTargetingState,
    combatPanel: CombatPanel,
    xcomHoverCard: XcomHoverCard,
    worldToScreen?: (wx: number, wy: number) => Point2D,
    pxPerInch = 18
  ): void {
    const state = this.store.getState();
    const atkProfile = this.store.findUnitProfile(ct.attackerId);
    const atkState = state.units[ct.attackerId];
    const attackerScreen =
      atkState && worldToScreen ? worldToScreen(atkState.x, atkState.y) : null;
    const attackerBaseRadiusPx = atkProfile
      ? Math.max(
          8,
          Math.max(
            getBaseRadiiInches(atkProfile.base).rx,
            getBaseRadiiInches(atkProfile.base).ry
          ) * pxPerInch
        )
      : 14;

    const resolveTargetBaseRadiusPx = (
      unitId: string | null | undefined
    ): number => {
      if (!unitId) return 10;
      const prof = this.store.findUnitProfile(unitId);
      if (!prof) return 14;
      const radii = getBaseRadiiInches(prof.base);
      return Math.max(8, Math.max(radii.rx, radii.ry) * pxPerInch);
    };

    const isLocked = Boolean(ct.lockedTargetUnitId || ct.lockedTargetPoint);
    if (isLocked) {
      let targetScreen: Point2D | null = null;
      if (worldToScreen) {
        if (ct.lockedTargetUnitId && state.units[ct.lockedTargetUnitId]) {
          const tu = state.units[ct.lockedTargetUnitId]!;
          targetScreen = worldToScreen(tu.x, tu.y);
        } else if (ct.lockedTargetPoint) {
          targetScreen = worldToScreen(
            ct.lockedTargetPoint.x,
            ct.lockedTargetPoint.y
          );
        }
      }
      const preview = combatPanel.buildPreviewForCandidate(null, null);
      const blastRadiusPx =
        (preview?.action.parsed.blastRadiusInches ?? 0) * pxPerInch;
      xcomHoverCard.update(
        {
          cursorScreen: this.lastHover.screenPos ?? targetScreen,
          attackerScreen,
          targetScreen,
          targetBaseRadiusPx: resolveTargetBaseRadiusPx(ct.lockedTargetUnitId),
          blastRadiusPx,
          attackerBaseRadiusPx,
          targetLocked: true,
          activeDeckUnitId: combatPanel.getActiveDeckUnitId(),
        },
        preview
      );
      return;
    }

    if (!this.lastHover.screenPos) {
      xcomHoverCard.hide();
      return;
    }

    const preview = combatPanel.buildPreviewForCandidate(
      this.lastHover.hoveredUnitId,
      this.lastHover.worldPos
    );
    const targetScreen =
      worldToScreen && preview?.targetUnit
        ? worldToScreen(
            preview.targetUnit.state.x,
            preview.targetUnit.state.y
          )
        : worldToScreen && preview?.targetPoint
        ? worldToScreen(preview.targetPoint.x, preview.targetPoint.y)
        : this.lastHover.screenPos;
    const blastRadiusPx =
      (preview?.action.parsed.blastRadiusInches ?? 0) * pxPerInch;

    xcomHoverCard.update(
      {
        cursorScreen: this.lastHover.screenPos,
        attackerScreen,
        targetScreen,
        targetBaseRadiusPx: resolveTargetBaseRadiusPx(
          preview?.targetUnit?.profile.id ?? null
        ),
        blastRadiusPx,
        attackerBaseRadiusPx,
        targetLocked: false,
        activeDeckUnitId: combatPanel.getActiveDeckUnitId(),
      },
      preview
    );
  }
}
