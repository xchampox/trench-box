import { describeDicePool } from "../engine/dice";
import { computeActionOdds, formatOddsPercent } from "../engine/diceOdds";
import {
  distance2D,
  getBaseRadiiInches,
  isUnitNonBlocking,
} from "../engine/geometry";
import { hasPendingInterrupt } from "../engine/interruptStack";
import {
  applyMorpheanMindDecision,
  autoDeployTurnReinforcements,
  autoPlaceRemainingPreDeployMarkers,
  beginMoralePhase,
  canSideManuallyQueueReinforcement,
  chooseFirstActivationSide,
  chooseSimultaneousMoraleOrder,
  clampPointToDeploymentBounds,
  clampReinforcementCursorToLegalRail,
  countDeploymentForceModels,
  deployReinforcementUnit,
  deployUnitFromBench,
  doesFootprintTouchDangerousTerrain,
  findLegalReinforcementSpot,
  getEligibleBenchUnitsForCurrentStep,
  getInitialDeploymentModelWeight,
  getQueuedReinforcementIdsForSide,
  listPlaceableReinforcementUnitsForSide,
  lockTerrainAndBeginDzRollOff,
  placePreDeployScenarioMarker,
  queueUnitToReinforcements,
  resolveDzChoiceAndStartDeployment,
  resolveSideMoraleCheck,
  resolveStartOfTurnTask,
  scoreTurnObjectivesAndAdvance,
  swapDeploymentZoneSides,
  validateDeploymentPlacement,
} from "../engine/matchLoop";
import type { EngineStore } from "../engine/state";
import type {
  MatchSymmetryMode,
  Point2D,
  SerializedMatchAction,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../engine/types";
import {
  applyMatchAction,
  autoDeployRemainingMatchUnits,
  collectObjectiveGroups,
  collectUnitTraitTokens,
  computeSideFireteamSlotBudget,
  consumeSilverDieForSide,
  evaluatePairEligibility,
  findBestSpecialInfiltratorPlacement,
  formatFireteamPairKindLabel,
  formatFireteamShortTag,
  generateVerifiedBattlefield,
  getSilverDiceRemaining,
  getHighGroundSecretForSide,
  getHuntForHeroesSecretForSide,
  getScenarioDescriptor,
  getSideController,
  isSecretKeyRevealed,
  isSideAiControlled,
  listIchorPitPieces,
  readFromBelowData,
  readRelicHuntData,
  readScenarioCustomData,
  readSupplyRaidData,
  resolveBaseArchetypeModelId,
  resolveSideController,
  resolveValidForcedNextActivation,
  SUPPLY_RAID_CACHE_RADIUS_INCHES,
  unitCarriesHolySmoke,
  unitCarriesHolyWaterOfLalibela,
  unitHasIscariotsRope,
  unitHasSecretPaths,
  validateSideFireteamPairings,
} from "../rulesets/v1_0";
import type { ToastTone } from "./rightSidebar";

export interface StagedReinforcementPreview {
  unitId: string;
  side: Side;
  x: number;
  y: number;
  z: number;
  rot: number;
  code: string;
  valid: boolean;
}

export interface TurnHudCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onOpenMatchSetup: () => void;
  onOpenSpawner?: () => void;
  onPanToUnit: (unitId: string) => void;
  onFitBoard: () => void;
  onLayoutChanged?: () => void;
  onAutoDeployBot?: () => void;
  onToggleDeedsOverlay?: () => void;
  isDeedsOverlayExpanded?: () => boolean;
  onStagedReinforcementChanged?: () => void;
  onMapRerolled?: () => void;
  onHoverPartnerUnit?: (
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ) => void;
  docked?: boolean;
  hideDuringTerrainReview?: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function parseManualDiceList(raw: string): number[] | null {
  const nums = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number.parseInt(s, 10));
  if (nums.length === 0 || nums.some((n) => !Number.isFinite(n))) {
    return null;
  }
  return nums;
}

function computeTerrainGeometrySignature(
  terrain: readonly TerrainPiece[]
): string {
  return terrain
    .map((t) => {
      const pts = t.points
        .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
        .join(";");
      return `${t.id}|${t.floorZ}|${t.blockingZ}|${pts}`;
    })
    .join("::");
}

export class TurnHud {
  public static readonly SETUP_CONFIRM_TIMEOUT_MS = 4000;

  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: TurnHudCallbacks;
  private rootEl: HTMLDivElement;

  private setupConfirmArmed = false;
  private setupConfirmTimerId: ReturnType<typeof setTimeout> | null = null;
  private terrainEditedFlag = false;
  private terrainBuilderSide: Side = "south";
  private inTerrainReviewSession = false;
  private lastTerrainReviewConfigKey = "";
  private lastGeneratedTerrainSig = "";
  private hasManualTerrainEditSinceGen = false;
  private isInternalTerrainRegen = false;
  private isInternalConfigSync = false;
  private stagedSacrificeIds = new Set<string>();
  private selectedMorpheanTargetId = "";
  private manualMoraleText: Record<Side, string> = { south: "", north: "" };
  private moraleUseSilver: Record<Side, boolean> = { south: false, north: false };
  private knownClaimedSignature = "";
  private lastLayoutSignature = "";
  private deployFtExpandedSide: Side | null = null;
  private partnerHighlightActive = false;

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    callbacks: TurnHudCallbacks
  ) {
    this.container = canvasStageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "turn-hud";
    this.rootEl.className = callbacks.docked
      ? "turn-hud-wrap turn-hud is-docked hidden"
      : "turn-hud-wrap turn-hud hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Scenario Match Turn & Phase HUD");
    this.container.appendChild(this.rootEl);

    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    this.syncTerrainReviewTracker();
    this.syncClaimedDeedTracker(true);
    this.render();
    this.store.subscribe(() => {
      this.syncTerrainReviewTracker();
      this.syncClaimedDeedTracker(false);
      this.render();
    });
  }

  private syncTerrainReviewTracker(): void {
    const state = this.store.getState();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;

    if (!cfg || !sc || sc.phase !== "terrain_review") {
      this.inTerrainReviewSession = false;
      this.lastTerrainReviewConfigKey = "";
      this.lastGeneratedTerrainSig = "";
      this.hasManualTerrainEditSinceGen = false;
      return;
    }

    const configKey = `${cfg.scenarioId}|${cfg.seed}|${cfg.archetype}|${cfg.symmetry}|${state.board.width}x${state.board.height}`;
    const curTerrainSig = computeTerrainGeometrySignature(state.terrain);

    if (this.isInternalTerrainRegen) {
      this.inTerrainReviewSession = true;
      this.lastTerrainReviewConfigKey = configKey;
      this.lastGeneratedTerrainSig = curTerrainSig;
      this.hasManualTerrainEditSinceGen = false;
      return;
    }

    if (this.isInternalConfigSync) {
      this.inTerrainReviewSession = true;
      this.lastTerrainReviewConfigKey = configKey;
      return;
    }

    if (
      !this.inTerrainReviewSession ||
      configKey !== this.lastTerrainReviewConfigKey
    ) {
      this.inTerrainReviewSession = true;
      this.lastTerrainReviewConfigKey = configKey;
      this.lastGeneratedTerrainSig = curTerrainSig;
      this.hasManualTerrainEditSinceGen = Boolean(cfg.terrainEditedManually);
      this.terrainEditedFlag =
        cfg.symmetry === "asymmetric" || Boolean(cfg.terrainEditedManually);
      this.terrainBuilderSide = cfg.terrainBuilderSide ?? "south";
      return;
    }

    if (curTerrainSig !== this.lastGeneratedTerrainSig) {
      this.hasManualTerrainEditSinceGen = true;
      if (!this.terrainEditedFlag) {
        this.terrainEditedFlag = true;
      }
    } else if (!cfg.terrainEditedManually) {
      this.hasManualTerrainEditSinceGen = false;
    }
  }

  getRootEl(): HTMLDivElement {
    return this.rootEl;
  }

  isMatchSetupConfirmArmed(): boolean {
    return this.setupConfirmArmed;
  }

  disarmMatchSetupConfirm(): boolean {
    const wasArmed = this.setupConfirmArmed;
    if (this.setupConfirmTimerId !== null) {
      const cancel =
        typeof window !== "undefined" &&
        typeof window.clearTimeout === "function"
          ? window.clearTimeout.bind(window)
          : clearTimeout;
      cancel(this.setupConfirmTimerId);
      this.setupConfirmTimerId = null;
    }
    this.setupConfirmArmed = false;
    const btn = this.rootEl.querySelector<HTMLButtonElement>("#thud-open-setup");
    if (btn) {
      btn.textContent = "⚙";
      btn.classList.remove("is-confirm-armed");
      btn.setAttribute("aria-pressed", "false");
      btn.dataset.hudTip = "Open Match Setup & Map Generator";
    }
    return wasArmed;
  }

  private armMatchSetupConfirm(): void {
    if (this.setupConfirmTimerId !== null) {
      const cancel =
        typeof window !== "undefined" &&
        typeof window.clearTimeout === "function"
          ? window.clearTimeout.bind(window)
          : clearTimeout;
      cancel(this.setupConfirmTimerId);
      this.setupConfirmTimerId = null;
    }
    this.setupConfirmArmed = true;
    const btn = this.rootEl.querySelector<HTMLButtonElement>("#thud-open-setup");
    if (btn) {
      btn.textContent = "Confirm New Match Setup?";
      btn.classList.add("is-confirm-armed");
      btn.setAttribute("aria-pressed", "true");
      btn.dataset.hudTip =
        "Click again within 4s to reset this match into Pre-Game Terrain Review (Esc to cancel)";
    }
    const schedule =
      typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.setupConfirmTimerId = schedule(() => {
      this.setupConfirmTimerId = null;
      this.disarmMatchSetupConfirm();
    }, TurnHud.SETUP_CONFIRM_TIMEOUT_MS);
  }

  closePopovers(): boolean {
    return this.disarmMatchSetupConfirm();
  }

  syncDeedsChipState(): void {
    const btn = this.rootEl.querySelector<HTMLButtonElement>("#thud-toggle-deeds");
    if (!btn) return;
    const expanded = Boolean(this.callbacks.isDeedsOverlayExpanded?.());
    btn.classList.toggle("active", expanded);
    btn.setAttribute("aria-pressed", expanded ? "true" : "false");
  }

  /**
   * Invoked when the player clicks a point on the canvas while `place_scenario_marker` pick mode is armed.
   */
  handleCanvasPreDeployMarkerPick(worldPoint: Point2D): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const sc = state.scenarioState;
    const cfg = state.matchConfig;
    if (!sc || !cfg || sc.phase !== "pre_deploy_markers" || !sc.preDeployMarkers) {
      return false;
    }
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const side = sc.preDeployMarkers.nextSide;
    const isReferee = this.store.getRefereeOverride();
    let targetPoint = worldPoint;
    if (!isReferee && descriptor.clampPreDeployMarkerCursor) {
      const clamped = descriptor.clampPreDeployMarkerCursor(
        state,
        ruleset,
        side,
        worldPoint,
        { refereeOverride: false }
      );
      if (clamped.valid) {
        targetPoint = clamped.point;
      }
    }
    let err: string | null = null;
    let placedLabel = "";
    let completed = false;

    this.store.applyMatchStateMutation((draft) => {
      const res = placePreDeployScenarioMarker(
        draft,
        ruleset,
        descriptor,
        side,
        targetPoint
      );
      if (!res.ok) {
        err = res.reason;
        return;
      }
      placedLabel = res.label;
      completed = res.completed;
      draft.actionLog = [
        ...(draft.actionLog ?? []),
        {
          type: "place_scenario_marker",
          side,
          x: Number(targetPoint.x.toFixed(2)),
          y: Number(targetPoint.y.toFixed(2)),
        } as SerializedMatchAction,
      ];
    });

    if (err) {
      this.callbacks.onToast(err, "error");
      return true;
    }

    const after = this.store.getState();
    if (
      !completed &&
      after.scenarioState?.phase === "pre_deploy_markers" &&
      after.scenarioState.preDeployMarkers
    ) {
      const pdm = after.scenarioState.preDeployMarkers;
      this.store.setCanvasPickMode({
        kind: "place_scenario_marker",
        side: pdm.nextSide,
        label: `${pdm.markerKindLabel} ${pdm.placedCount + 1}`,
        radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES,
      });
    } else {
      this.store.clearCanvasPickMode();
    }
    this.callbacks.onToast(
      completed
        ? `Placed ${placedLabel} — all markers placed! Deployment Phase started.`
        : `Placed ${placedLabel} at (${targetPoint.x.toFixed(1)}", ${targetPoint.y.toFixed(1)}").`,
      completed ? "success" : "info"
    );
    return true;
  }

  private stagedReinforcement: StagedReinforcementPreview | null = null;

  public getStagedReinforcement(): StagedReinforcementPreview | null {
    const state = this.store.getState();
    const sc = state.scenarioState;
    const pickMode = this.store.getCanvasPickMode();
    if (
      !this.stagedReinforcement ||
      !sc ||
      sc.phase !== "turn_start_reinforcements" ||
      pickMode?.kind !== "deploy_reinforcement" ||
      pickMode.unitId !== this.stagedReinforcement.unitId ||
      Boolean(state.units[this.stagedReinforcement.unitId])
    ) {
      if (this.stagedReinforcement) {
        this.stagedReinforcement = null;
      }
      return null;
    }
    return { ...this.stagedReinforcement };
  }

  public hasStagedReinforcement(): boolean {
    return this.getStagedReinforcement() !== null;
  }

  public cancelStagedReinforcement(): boolean {
    if (!this.stagedReinforcement) return false;
    this.stagedReinforcement = null;
    this.render();
    this.callbacks.onStagedReinforcementChanged?.();
    return true;
  }

  public confirmStagedReinforcement(): boolean {
    const staged = this.getStagedReinforcement();
    if (!staged) return false;
    return this.commitReinforcementDeployment(staged.unitId, {
      x: staged.x,
      y: staged.y,
    });
  }

  private commitReinforcementDeployment(
    unitId: string,
    worldPoint: Point2D
  ): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const sc = state.scenarioState;
    const cfg = state.matchConfig;
    if (!sc || !cfg || sc.phase !== "turn_start_reinforcements") return false;

    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const prof = this.store.findUnitProfile(unitId);
    if (!prof) return false;
    const rot = prof.side === "north" ? 180 : 0;
    const isReferee = this.store.getRefereeOverride();
    const clampedRes = clampReinforcementCursorToLegalRail(
      state,
      ruleset,
      descriptor,
      prof,
      worldPoint,
      { rot, refereeOverride: isReferee }
    );
    const clamped = { x: clampedRes.x, y: clampedRes.y };
    let err: string | null = null;
    let finalPos = clamped;

    this.stagedReinforcement = null;

    this.store.applyMatchStateMutation((draft) => {
      const res = deployReinforcementUnit(draft, ruleset, descriptor, {
        unitId,
        x: clamped.x,
        y: clamped.y,
        rot,
      });
      if (!res.ok) {
        err = res.reason;
        return;
      }
      finalPos = { x: res.x, y: res.y };
      const depU = draft.units[unitId];
      if (depU) {
        if (
          unitCarriesHolySmoke(prof, ruleset.catalog) &&
          !depU.flags.includes("holy_smoke")
        ) {
          depU.flags = [...depU.flags, "holy_smoke"];
        }
        if (
          unitCarriesHolyWaterOfLalibela(prof, ruleset.catalog) &&
          !depU.flags.includes("holy_water_lalibela")
        ) {
          depU.flags = [...depU.flags, "holy_water_lalibela"];
        }
      }
      draft.actionLog = [
        ...(draft.actionLog ?? []),
        {
          type: "deploy_reinforcement_unit",
          side: prof.side,
          unitId,
          x: Number(res.x.toFixed(2)),
          y: Number(res.y.toFixed(2)),
        } as SerializedMatchAction,
      ];
    });

    if (err) {
      this.callbacks.onToast(err, "error");
      this.callbacks.onStagedReinforcementChanged?.();
      return true;
    }

    const after = this.store.getState();
    if (
      after.scenarioState?.phase === "turn_start_reinforcements" &&
      after.scenarioState.turnStartReinforcements
    ) {
      const nextSide = after.scenarioState.turnStartReinforcements.nextSide;
      const nextUnits = listPlaceableReinforcementUnitsForSide(
        after,
        ruleset,
        descriptor,
        nextSide
      );
      if (nextUnits.length > 0) {
        this.store.setCanvasPickMode({
          kind: "deploy_reinforcement",
          unitId: nextUnits[0].id,
          side: nextSide,
        });
      } else {
        this.store.clearCanvasPickMode();
      }
    } else {
      this.store.clearCanvasPickMode();
    }
    this.store.selectUnit(unitId, { preservePickMode: true });
    this.callbacks.onStagedReinforcementChanged?.();
    this.callbacks.onToast(
      `Reinforcement [${prof.code}] arrived at (${finalPos.x.toFixed(1)}", ${finalPos.y.toFixed(1)}").`,
      "info"
    );
    return true;
  }

  /**
   * Invoked when the player clicks a point on the canvas while `deploy_reinforcement` pick mode is armed.
   * Two-step staged flow:
   * - 1st click stages the reinforcement ghost at the clamped legal rail point without committing yet.
   * - Clicking another spot moves the staged ghost.
   * - Clicking directly on the staged ghost (`<= 1.2 * baseRadius`) confirms `DEPLOY_REINFORCEMENT`.
   */
  handleCanvasReinforcementPick(unitId: string, worldPoint: Point2D): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const sc = state.scenarioState;
    const cfg = state.matchConfig;
    if (!sc || !cfg || sc.phase !== "turn_start_reinforcements") return false;

    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const prof = this.store.findUnitProfile(unitId);
    if (!prof) return false;
    const rot = prof.side === "north" ? 180 : 0;
    const isReferee = this.store.getRefereeOverride();

    const existing = this.getStagedReinforcement();
    if (existing && existing.unitId === unitId) {
      const { rx, ry } = getBaseRadiiInches(prof.base);
      const confirmRadius = Math.max(rx, ry) * 1.2;
      if (distance2D(worldPoint, existing) <= confirmRadius + 1e-4) {
        return this.commitReinforcementDeployment(unitId, {
          x: existing.x,
          y: existing.y,
        });
      }
    }

    const clampedRes = clampReinforcementCursorToLegalRail(
      state,
      ruleset,
      descriptor,
      prof,
      worldPoint,
      { rot, refereeOverride: isReferee }
    );
    if (!clampedRes.valid) {
      this.callbacks.onToast(
        clampedRes.reason ?? "No legal DZ edge slot >8\" from enemies.",
        "error"
      );
      return true;
    }

    this.stagedReinforcement = {
      unitId,
      side: prof.side,
      x: clampedRes.x,
      y: clampedRes.y,
      z: clampedRes.z,
      rot,
      code: prof.code,
      valid: true,
    };
    this.render();
    this.callbacks.onStagedReinforcementChanged?.();
    return true;
  }

  /**
   * Invoked when the player clicks a point on the canvas while `deploy_unit` pick mode is armed.
   */
  handleCanvasDeployPick(unitId: string, worldPoint: Point2D): boolean {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const sc = state.scenarioState;
    const cfg = state.matchConfig;
    if (!sc || !cfg || sc.phase !== "deployment") return false;

    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const prof = this.store.findUnitProfile(unitId);
    const cls = prof
      ? descriptor.classifyDeploymentUnit(state, ruleset, prof)
      : null;
    const useNormalFallback =
      sc.deployment?.infiltratorMode === "normal" ||
      sc.deployment?.wave === "standard";
    const rot = prof?.side === "north" ? 180 : 0;
    const allowAnywhereOnBoard = Boolean(
      cls?.isInfiltrator &&
        sc.deployment?.infiltratorMode === "special" &&
        sc.deployment?.wave === "infiltrator"
    );
    const isReferee = this.store.getRefereeOverride();
    let targetPoint: Point2D = worldPoint;
    if (prof) {
      if (
        cls?.isInfiltrator &&
        !isReferee &&
        descriptor.clampInfiltratorInteractivePose
      ) {
        const clamped = descriptor.clampInfiltratorInteractivePose(
          state,
          ruleset,
          prof,
          worldPoint,
          {
            rot,
            infiltratorMode: sc.deployment?.infiltratorMode,
            infiltratorBandInches: sc.deployment?.infiltratorBandInches ?? 6,
            useNormalFallback,
            refereeOverride: false,
          }
        );
        targetPoint = { x: clamped.x, y: clamped.y };
      } else {
        targetPoint = clampPointToDeploymentBounds(state, prof, worldPoint, {
          rot,
          allowInfiltratorBand: Boolean(cls?.isInfiltrator && useNormalFallback),
          infiltratorBandInches: sc.deployment?.infiltratorBandInches ?? 6,
          allowAnywhereOnBoard,
          refereeOverride: isReferee,
        });
      }
    }
    const check = validateDeploymentPlacement(state, ruleset, descriptor, {
      unitId,
      x: targetPoint.x,
      y: targetPoint.y,
      rot,
      useNormalFallback,
    });
    if (!check.ok) {
      this.callbacks.onToast(check.reason, "error");
      return true;
    }

    this.store.setHoveredDeployUnitId(null);
    this.store.applyMatchStateMutation((draft) => {
      const res = deployUnitFromBench(draft, ruleset, descriptor, {
        unitId,
        x: targetPoint.x,
        y: targetPoint.y,
        rot,
        useNormalFallback,
      });
      if (res.ok && prof) {
        const depU = draft.units[unitId];
        if (depU) {
          if (unitCarriesHolySmoke(prof, ruleset.catalog) && !depU.flags.includes("holy_smoke")) {
            depU.flags = [...depU.flags, "holy_smoke"];
          }
          if (
            unitCarriesHolyWaterOfLalibela(prof, ruleset.catalog) &&
            !depU.flags.includes("holy_water_lalibela")
          ) {
            depU.flags = [...depU.flags, "holy_water_lalibela"];
          }
        }
        draft.actionLog = [
          ...(draft.actionLog ?? []),
          {
            type: "deploy_unit",
            side: prof.side,
            unitId,
            x: Number(targetPoint.x.toFixed(2)),
            y: Number(targetPoint.y.toFixed(2)),
            ...(useNormalFallback ? { useNormalFallback: true } : {}),
          } as SerializedMatchAction,
        ];
      }
    });

    // Auto-arm next eligible bench unit if still in deployment!
    const after = this.store.getState();
    if (after.scenarioState?.phase === "deployment") {
      const nextStep = getEligibleBenchUnitsForCurrentStep(
        after,
        ruleset,
        descriptor
      );
      if (nextStep && nextStep.units.length > 0) {
        const nextUnit = nextStep.units[0];
        const nextCls = descriptor.classifyDeploymentUnit(
          after,
          ruleset,
          nextUnit
        );
        this.store.setCanvasPickMode({
          kind: "deploy_unit",
          unitId: nextUnit.id,
          side: nextStep.side,
          allowInfiltrateBand: nextCls.isInfiltrator,
        });
        this.store.selectUnit(nextUnit.id, {
          preservePickMode: true,
        });
      } else {
        this.store.clearCanvasPickMode();
        this.store.selectUnit(unitId, { preservePickMode: true });
      }
    } else if (after.scenarioState?.phase === "post_deploy_secret") {
      this.store.clearCanvasPickMode();
      this.store.selectUnit(unitId, { preservePickMode: true });
      this.callbacks.onToast(
        "Deployment complete — lock Post-Deploy Secret Intel before Turn 1!",
        "success"
      );
      return true;
    } else {
      this.store.clearCanvasPickMode();
      this.store.selectUnit(unitId, { preservePickMode: true });
      this.callbacks.onToast(
        "Deployment complete — Turn 1 Initiative Phase started!",
        "success"
      );
      return true;
    }

    this.callbacks.onToast(
      `Deployed [${prof?.code ?? unitId}] at (${targetPoint.x.toFixed(
        1
      )}", ${targetPoint.y.toFixed(1)}").`,
      "info"
    );
    return true;
  }

  triggerEndTurnToMorale(): void {
    const state = this.store.getState();
    const cfg = state.matchConfig;
    if (!cfg || !state.scenarioState) return;
    if (cfg.provingGround) {
      this.store.clearCanvasPickMode();
      this.store.clearCombatTargeting();
      this.store.advanceTurnAndClearActivated();
      const nextTurn = this.store.getState().turn;
      this.callbacks.onToast(
        `Ended Turn ${state.turn} — started Turn ${nextTurn} (Proving Ground free-order activations, Ctrl+Z to undo).`,
        "info"
      );
      return;
    }
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const ruleset = this.store.getRuleset();

    this.store.clearCanvasPickMode();
    this.store.clearCombatTargeting();
    this.store.applyMatchStateMutation((draft) => {
      beginMoralePhase(draft, ruleset, descriptor);
      draft.actionLog = [
        ...(draft.actionLog ?? []),
        {
          type: "begin_morale_phase",
          side: draft.activeSide ?? "south",
        },
      ];
    });
    this.callbacks.onToast(
      `Turn ${state.turn} Activations ended — entering Morale & Objective Scoring Phase.`,
      "info"
    );
  }

  private syncClaimedDeedTracker(silent: boolean): void {
    const state = this.store.getState();
    const sc = state.scenarioState;
    if (!sc) {
      this.knownClaimedSignature = "";
      return;
    }
    const entries = Object.values(sc.claimedDeeds);
    const prevSet = new Set(
      this.knownClaimedSignature ? this.knownClaimedSignature.split("|") : []
    );
    const nextKeys = entries.map((c) => `${c.deedId}:${c.side}`);
    this.knownClaimedSignature = nextKeys.sort().join("|");

    if (!silent && nextKeys.length > prevSet.size) {
      for (const claim of entries) {
        const k = `${claim.deedId}:${claim.side}`;
        if (!prevSet.has(k)) {
          const sideName = state.rosters[claim.side].name;
          this.callbacks.onToast(
            `🏆 Glorious Deed Claimed: ${claim.deedName} (+1 VP for ${sideName})!`,
            "success"
          );
        }
      }
    }
  }

  private detectPreDeployWretchedSacrifices(): Array<{
    unit: UnitProfile;
    side: Side;
    reasonLabel: string;
  }> {
    const state = this.store.getState();
    const { catalog } = this.store.getRuleset();
    const out: Array<{ unit: UnitProfile; side: Side; reasonLabel: string }> =
      [];

    for (const side of ["south", "north"] as const) {
      const profiles = state.rosters[side].profiles;
      const sideHasAltar = profiles.some((p) => {
        const t = collectUnitTraitTokens(p, catalog, state.rosters[side].faction);
        return t.ids.has("eq_altaroftorment") || t.names.has("altar of torment");
      });
      const sideHasMaidenFlail = profiles.some((p) => {
        const t = collectUnitTraitTokens(p, catalog, state.rosters[side].faction);
        return (
          t.ids.has("eq_ironmaidenflail") || t.names.has("iron maiden flail")
        );
      });
      if (!sideHasAltar && !sideHasMaidenFlail) continue;

      for (const p of profiles) {
        const baseArch = resolveBaseArchetypeModelId(catalog, p);
        if (
          baseArch === "md_wretched" ||
          baseArch === "md_wretchedheretic"
        ) {
          const reasons: string[] = [];
          if (sideHasAltar) reasons.push("Altar Pain Engine");
          if (sideHasMaidenFlail) reasons.push("Iron Maiden Crushed Inside");
          out.push({
            unit: p,
            side,
            reasonLabel: reasons.join(" / "),
          });
        }
      }
    }
    return out;
  }

  private placeSingleNextBenchUnit(targetUnitId?: string): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;
    if (!cfg || !sc || sc.phase !== "deployment") return;
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const step = getEligibleBenchUnitsForCurrentStep(
      state,
      ruleset,
      descriptor
    );
    if (!step || step.units.length === 0) return;

    const unit =
      (targetUnitId
        ? step.units.find((u) => u.id === targetUnitId)
        : undefined) ?? step.units[0];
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
    const isInfilUnit = cls.isInfiltrator;
    const band = isInfilUnit
      ? sc.deployment?.infiltratorBandInches ?? 6
      : 0;
    const useNormalFallback =
      sc.deployment?.infiltratorMode === "normal" ||
      sc.deployment?.wave === "standard";

    const yList =
      unit.side === "south"
        ? isInfilUnit
          ? [dzMaxY + Math.max(1.5, band - 1.6), dzMaxY + 2.0, dzMaxY - 1.8]
          : [dzMaxY - 1.8, (dzMinY + dzMaxY) * 0.5, dzMinY + 1.8]
        : isInfilUnit
        ? [dzMinY - Math.max(1.5, band - 1.6), dzMinY - 2.0, dzMinY + 1.8]
        : [dzMinY + 1.8, (dzMinY + dzMaxY) * 0.5, dzMaxY - 1.8];

    let chosenSpot: Point2D | null = null;
    let chosenUseNormalFallback = useNormalFallback;
    if (isInfilUnit && sc.deployment?.wave === "infiltrator") {
      const bestInfil = findBestSpecialInfiltratorPlacement(
        state,
        ruleset,
        descriptor,
        unit
      );
      if (bestInfil) {
        chosenSpot = { x: bestInfil.x, y: bestInfil.y };
        chosenUseNormalFallback = !bestInfil.deployedViaSpecialInfiltrator;
      }
    }

    const dangerousTag = ruleset.movement.dangerousTag ?? "dangerous";
    if (!chosenSpot) {
      for (const avoidDangerous of [true, false]) {
        for (const cy of yList) {
          for (let gx = 2.2; gx <= bw - 2.2; gx += 1.5) {
            const res = validateDeploymentPlacement(state, ruleset, descriptor, {
              unitId: unit.id,
              x: gx,
              y: cy,
              useNormalFallback,
            });
            if (!res.ok) continue;
            if (
              avoidDangerous &&
              doesFootprintTouchDangerousTerrain(
                { center: { x: gx, y: cy }, rot: res.rot, base: unit.base },
                state.terrain,
                dangerousTag
              )
            ) {
              continue;
            }
            chosenSpot = { x: gx, y: cy };
            break;
          }
          if (chosenSpot) break;
        }
        if (chosenSpot) break;
      }
    }

    if (!chosenSpot) {
      this.callbacks.onToast(
        `Could not find an open automatic slot for [${unit.code}] — click a valid spot on the board.`,
        "error"
      );
      return;
    }

    this.store.clearCanvasPickMode();
    this.store.applyMatchStateMutation((draft) => {
      const res = deployUnitFromBench(draft, ruleset, descriptor, {
        unitId: unit.id,
        x: chosenSpot!.x,
        y: chosenSpot!.y,
        useNormalFallback: chosenUseNormalFallback,
      });
      if (res.ok) {
        const depU = draft.units[unit.id];
        if (depU) {
          if (unitCarriesHolySmoke(unit, ruleset.catalog) && !depU.flags.includes("holy_smoke")) {
            depU.flags = [...depU.flags, "holy_smoke"];
          }
          if (
            unitCarriesHolyWaterOfLalibela(unit, ruleset.catalog) &&
            !depU.flags.includes("holy_water_lalibela")
          ) {
            depU.flags = [...depU.flags, "holy_water_lalibela"];
          }
        }
        draft.actionLog = [
          ...(draft.actionLog ?? []),
          {
            type: "deploy_unit",
            side: unit.side,
            unitId: unit.id,
            x: Number(chosenSpot!.x.toFixed(2)),
            y: Number(chosenSpot!.y.toFixed(2)),
            ...(chosenUseNormalFallback ? { useNormalFallback: true } : {}),
          } as SerializedMatchAction,
        ];
      }
    });
    this.store.selectUnit(unit.id, { preservePickMode: true });
  }

  private renderSecretIntelRowHtml(): string {
    const state = this.store.getState();
    const sc = state.scenarioState;
    const cfg = state.matchConfig;
    if (!sc || !cfg || !sc.postDeploySecret) return "";
    if (
      cfg.scenarioId !== "hunt_for_heroes" &&
      cfg.scenarioId !== "the_high_ground"
    ) {
      return "";
    }
    const pds = sc.postDeploySecret;
    if (!pds.completedSides.south && !pds.completedSides.north) return "";

    const isHotseat =
      !isSideAiControlled(state, "south") && !isSideAiControlled(state, "north");
    const isReferee = Boolean(this.store.getRefereeOverride());
    const isGameOver = sc.phase === "game_over";
    const objGroups =
      cfg.scenarioId === "the_high_ground" ? collectObjectiveGroups(state) : [];

    const unitCode = (uid: string | null): string => {
      if (!uid) return "None";
      const p = this.store.findUnitProfile(uid);
      return p ? `[${p.code}]` : uid;
    };

    const renderSidePill = (side: Side): string => {
      if (!pds.completedSides[side]) {
        return `<span class="thud-secret-pill" data-secret-intel="${side}">🕵 ${
          side === "south" ? "S" : "N"
        }: Choosing…</span>`;
      }
      const isHumanOwner = !isSideAiControlled(state, side);
      const canPeekOwn = isReferee || isGameOver || (isHumanOwner && !isHotseat);

      if (cfg.scenarioId === "hunt_for_heroes") {
        const sec = getHuntForHeroesSecretForSide(state, side);
        const assetRev = isGameOver || isSecretKeyRevealed(state, `${side}:asset`);
        const marksRev = isGameOver || isSecretKeyRevealed(state, `${side}:marks`);
        const showAsset = assetRev || canPeekOwn;
        const showMarks = marksRev || canPeekOwn;
        const markIds = sec?.markUnitIds ?? [];
        const isMarkKilled = (uid: string): boolean => {
          const u = state.units[uid];
          return !u || isUnitNonBlocking(u, this.store.getRuleset().statusFlags);
        };
        const marksKilled = markIds.filter(isMarkKilled).length;
        const assetTxt = showAsset
          ? `Asset ${unitCode(sec?.assetUnitId ?? null)}`
          : "Asset 🔒";
        const marksListTxt =
          markIds
            .map((uid) => `${unitCode(uid)}${isMarkKilled(uid) ? "☠" : ""}`)
            .join(",") || "None";
        const eogPendingSuffix =
          !isGameOver && marksKilled > 0
            ? ` (+${marksKilled * 2} EoG VP)`
            : "";
        const marksTxt = showMarks
          ? `Marks ${marksListTxt}${eogPendingSuffix}`
          : `Marks 🔒 (${markIds.length})`;
        const anyRev = assetRev || marksRev;
        return `<span class="thud-secret-pill ${
          anyRev ? "is-revealed" : ""
        }" data-secret-intel="${side}" data-hunt-eog-mark-vp="${
          marksKilled * 2
        }" title="${escapeHtml(
          `${state.rosters[side].name} Secret Intel${
            marksKilled > 0
              ? ` — ${marksKilled} Mark${
                  marksKilled === 1 ? "" : "s"
                } Out of Action (+${marksKilled * 2} VP scored at End of Game)`
              : ""
          }`
        )}">${anyRev ? "👁" : "🔒"} ${
          side === "south" ? "S" : "N"
        }: ${escapeHtml(assetTxt)} • ${escapeHtml(marksTxt)}</span>`;
      }

      const sec = getHighGroundSecretForSide(state, side);
      const rev = isGameOver || isSecretKeyRevealed(state, `${side}:priority`);
      const show = rev || canPeekOwn;
      const objLabel =
        objGroups.find((g) => g.objectiveId === sec?.priorityObjectiveId)?.label ??
        sec?.priorityObjectiveId ??
        "Objective";
      return `<span class="thud-secret-pill ${
        rev ? "is-revealed" : ""
      }" data-secret-intel="${side}" title="${escapeHtml(
        `${state.rosters[side].name} Top Priority Objective`
      )}">${rev ? "👁" : "🔒"} ${side === "south" ? "S" : "N"} Priority: ${
        show ? escapeHtml(objLabel) : "🔒 Secret"
      }</span>`;
    };

    return `<div class="thud-secret-intel-row">${renderSidePill("south")}${renderSidePill("north")}</div>`;
  }

  private renderPhaseDrawerHtml(): string {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const sc = state.scenarioState;
    const cfg = state.matchConfig;
    if (!sc || !cfg) return "";

    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const southName = state.rosters.south.name;
    const northName = state.rosters.north.name;

    // 1. TERRAIN REVIEW
    if (sc.phase === "terrain_review") {
      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span class="thud-phase-hint">🛠 <strong>Pre-Game Terrain Review:</strong> Drag or rotate non-objective terrain freely. Objective Ruins remain anchored.</span>
            <label class="checkbox-row">
              <input type="checkbox" id="thud-ter-edited" ${
                this.terrainEditedFlag ? "checked" : ""
              } />
              <span>Asymmetric Edit (Non-builder chooses DZ, p. 32)</span>
            </label>
            ${
              this.terrainEditedFlag
                ? `
                  <select id="thud-ter-builder" class="field-input compact-select thud-inline-sel">
                    <option value="south" ${
                      this.terrainBuilderSide === "south" ? "selected" : ""
                    }>Builder: ${escapeHtml(southName)}</option>
                    <option value="north" ${
                      this.terrainBuilderSide === "north" ? "selected" : ""
                    }>Builder: ${escapeHtml(northName)}</option>
                  </select>
                `
                : ""
            }
            <button type="button" id="thud-open-spawner" class="action-btn secondary-btn compact-btn">
              🧱 Open Spawner to Add Prefabs
            </button>
            <button type="button" id="thud-reroll-map" class="action-btn secondary-btn compact-btn">
              🎲 Reroll Seed
            </button>
            <button type="button" id="thud-lock-terrain" class="action-btn primary-btn compact-btn">
              🔒 Lock Terrain &amp; Roll Off DZs →
            </button>
          </div>
        </div>
      `;
    }

    // 2. DZ ROLL-OFF
    if (sc.phase === "deployment_rolloff" && sc.dzRollOff) {
      const ro = sc.dzRollOff;
      const chooserName = state.rosters[ro.chooserSide].name;
      const sacrifices = this.detectPreDeployWretchedSacrifices();
      const sacHtml =
        sacrifices.length > 0
          ? `
            <div class="thud-sac-row">
              <span class="rs-micro-hint">Pre-Deployment Wretched Sacrifices (excluded from starting Morale count):</span>
              ${sacrifices
                .map(
                  (s) => `
                    <label class="checkbox-row">
                      <input type="checkbox" data-thud-sac="${escapeHtml(
                        s.unit.id
                      )}" ${
                    this.stagedSacrificeIds.has(s.unit.id) ? "checked" : ""
                  } />
                      <span>[${escapeHtml(s.unit.code)}] ${escapeHtml(
                    s.unit.name
                  )} (${escapeHtml(s.reasonLabel)})</span>
                    </label>
                  `
                )
                .join("")}
            </div>
          `
          : "";

      const headline =
        ro.reason === "asymmetric_non_builder"
          ? `Asymmetric Layout (p. 32): Non-builder <strong>${escapeHtml(
              chooserName
            )}</strong> chooses Deployment Zone.`
          : `DZ Roll-Off: ${escapeHtml(southName)} rolled <strong>${
              ro.southRoll
            }</strong> vs ${escapeHtml(northName)} rolled <strong>${
              ro.northRoll
            }</strong> — <strong>${escapeHtml(
              chooserName
            )}</strong> chooses Deployment Zone!`;

      const southCtrlLabel =
        getSideController(state, "south") === "ai" ? "🤖 Bot" : "👤 Human";
      const northCtrlLabel =
        getSideController(state, "north") === "ai" ? "🤖 Bot" : "👤 Human";

      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              🎲 ${headline}
              <span class="thud-dz-ownership-line">
                <span class="dz-owner-badge side-south">▼ SOUTH DZ</span> ${escapeHtml(
                  southName
                )} (${southCtrlLabel})
                <span class="rs-micro-hint">vs</span>
                <span class="dz-owner-badge side-north">▲ NORTH DZ</span> ${escapeHtml(
                  northName
                )} (${northCtrlLabel})
              </span>
            </span>
            <div class="thud-actions-inline">
              <button type="button" id="thud-dz-swap" class="action-btn secondary-btn compact-btn">
                ⇄ Swap North ⇄ South DZs
              </button>
              <button type="button" id="thud-dz-confirm" class="action-btn primary-btn compact-btn">
                ⚔ Confirm DZs &amp; Start Deployment →
              </button>
            </div>
          </div>
          ${sacHtml}
        </div>
      `;
    }

    // 2B. PRE-DEPLOY MARKERS (e.g. Scenario VII 6 Supply Caches)
    if (sc.phase === "pre_deploy_markers" && sc.preDeployMarkers) {
      const pdm = sc.preDeployMarkers;
      const sideName = state.rosters[pdm.nextSide].name;
      const sr = readSupplyRaidData(state);
      const roleTag = sr
        ? pdm.nextSide === sr.defenderSide
          ? "🛡 Defender"
          : "⚔ Attacker"
        : pdm.nextSide === "south"
        ? "▼ South"
        : "▲ North";
      const pickMode = this.store.getCanvasPickMode();
      const isArmed = pickMode?.kind === "place_scenario_marker";
      const nextIsBot = isSideAiControlled(state, pdm.nextSide);

      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              📦 <strong>Place ${escapeHtml(pdm.markerKindLabel)} (${
                pdm.placedCount + 1
              }/${pdm.totalToPlace}):</strong>
              <span class="dz-owner-badge side-${pdm.nextSide}">${roleTag}</span>
              <strong>${escapeHtml(sideName)}</strong> — >6" edges/caches, >1" impassable, ≤1 in Defender DZ, >12" from Attacker DZ.
            </span>
            <div class="thud-actions-inline">
              <button type="button" id="thud-arm-predeploy-marker" class="action-btn ${
                isArmed ? "primary-btn" : "secondary-btn"
              } compact-btn">
                ${isArmed ? "📍 Placing on Board…" : "📍 Click Board to Place"}
              </button>
              ${
                nextIsBot
                  ? `<button type="button" id="thud-autodeploy-bot" class="action-btn primary-btn compact-btn">🤖 Place Bot Cache</button>`
                  : ""
              }
              <button type="button" id="thud-autoplace-markers" class="action-btn brass-btn compact-btn">
                ⚡ Auto-Place Remaining Caches
              </button>
            </div>
          </div>
        </div>
      `;
    }

    // 3. DEPLOYMENT BENCH
    if (sc.phase === "deployment" && sc.deployment) {
      const dep = sc.deployment;
      const step = getEligibleBenchUnitsForCurrentStep(
        state,
        ruleset,
        descriptor
      );
      const sForceCount = countDeploymentForceModels(
        state,
        ruleset,
        descriptor,
        "south"
      );
      const nForceCount = countDeploymentForceModels(
        state,
        ruleset,
        descriptor,
        "north"
      );
      const pickMode = this.store.getCanvasPickMode();
      const activePickUnitId =
        pickMode?.kind === "deploy_unit" ? pickMode.unitId : null;

      const activeDzBadge =
        dep.nextSide === "south" ? "▼ SOUTH DZ" : "▲ NORTH DZ";
      const activeCtrlLabel =
        getSideController(state, dep.nextSide) === "ai" ? "🤖 Bot" : "👤 Human";
      const bandLabel = `+${dep.infiltratorBandInches.toFixed(0)}" DZ`;

      const waveBadge =
        dep.wave === "infiltrator"
          ? `<span class="thud-wave-pill wave-infil">Stage 2 · 🥷 INFILTRATORS (${
              dep.infiltratorMode === "normal"
                ? `Own DZ ${bandLabel}`
                : `≥8" Out of LoS or ${bandLabel}`
            })</span>`
          : `<span class="thud-wave-pill">Stage 1 · Standard Models (Own DZ · 🥷 INFILTRATORS deploy last)</span>`;

      const curSel = this.store.getSelection();
      const selectedUnitId = curSel?.kind === "unit" ? curSel.id : null;

      const capForSide = dep.initialCapBySide?.[dep.nextSide] ?? null;
      const usedWeightForSide = dep.usedWeightBySide?.[dep.nextSide] ?? 0;
      const queuedForSide = getQueuedReinforcementIdsForSide(state, dep.nextSide);
      const capPillHtml =
        capForSide !== null
          ? `<span class="thud-wave-pill" data-thud-deploy-cap="${dep.nextSide}">Wave Cap: <strong>${usedWeightForSide}/${capForSide}</strong>${
              queuedForSide.length > 0
                ? ` • ⏳ ${queuedForSide.length} Queued`
                : ""
            }</span>`
          : "";

      // Sort all undeployed non-queued models for this side: Insomniac first, standard next, INFILTRATOR last
      const eligibleIds = new Set((step?.units ?? []).map((u) => u.id));
      const allUndeployedForSide = state.rosters[dep.nextSide].profiles
        .filter((u) => !state.units[u.id] && !queuedForSide.includes(u.id))
        .map((u) => ({
          unit: u,
          cls: descriptor.classifyDeploymentUnit(state, ruleset, u),
          weight: getInitialDeploymentModelWeight(state, ruleset, descriptor, u),
        }))
        .filter(({ unit, cls }) => !cls.isCompanionSubUnit || eligibleIds.has(unit.id))
        .sort((a, b) => {
          const rank = (c: typeof a.cls): number =>
            c.isInsomniac ? 0 : c.isInfiltrator ? 2 : 1;
          return rank(a.cls) - rank(b.cls);
        });

      const chipsHtml = allUndeployedForSide
        .map(({ unit: u, cls, weight }) => {
          const tags: string[] = [];
          const ftShort = formatFireteamShortTag(u.fireteamId);
          if (ftShort) tags.push(ftShort);
          if (weight > 1) tags.push(`40mm+ ×${weight}`);
          if (cls.isInsomniac) tags.push("INSOMNIAC 1ST");
          if (cls.seedDugInOnOpen) tags.push("Shovel");
          if (cls.activatesMartyrdomPills) tags.push("Pills");
          if (Object.keys(cls.boundAmmunitionMap).length > 0) tags.push("Ammo");
          if (cls.isParanoid) tags.push('Paranoid >8"');
          if (cls.isShellShocked) tags.push("Shell-shock");
          if (descriptor.findPairedCompanionToCoDeploy?.(state, ruleset, u)) {
            tags.push("+Dog");
          }
          const canQueue = canSideManuallyQueueReinforcement(
            state,
            ruleset,
            descriptor,
            dep.nextSide,
            u.id
          ).ok;
          const isLockedInfil = dep.wave === "standard" && cls.isInfiltrator;
          const isLockedOther = !isLockedInfil && !eligibleIds.has(u.id);
          const isLocked = isLockedInfil || isLockedOther;
          const infilTagHtml = cls.isInfiltrator
            ? isLockedInfil
              ? `<span class="thud-infil-badge is-locked">🔒 Stage 2 (Infiltrator)</span>`
              : `<span class="thud-infil-badge">🥷 INFILTRATOR (${
                  dep.infiltratorMode === "special" && dep.wave === "infiltrator"
                    ? '≥8" / ' + bandLabel
                    : bandLabel
                })</span>`
            : "";
          const isArmed = !isLocked && activePickUnitId === u.id;
          const isSelected = selectedUnitId === u.id;
          const tipText = isLockedInfil
            ? "INFILTRATOR deploys in Stage 2 after all non-Infiltrators are placed"
            : isLockedOther
            ? capForSide !== null && usedWeightForSide + weight > capForSide
              ? `Exceeds remaining initial cap (${usedWeightForSide}/${capForSide}) — queues to Reinforcements`
              : "Insomniac model must deploy first"
            : `Click to inspect & arm [${u.code}] ${u.name}${
                cls.isInfiltrator
                  ? ` — INFILTRATOR (${bandLabel} boundary shown on map)`
                  : ""
              }, then click on the battlefield to deploy`;
          const queueBtnHtml = canQueue
            ? `<button type="button" class="mini-btn" data-thud-queue-reinf="${escapeHtml(
                u.id
              )}" title="Hold [${escapeHtml(
                u.code
              )}] in Reinforcements queue (frees initial deployment cap slot)">⏳</button>`
            : "";
          const secretPathsBtnHtml =
            unitHasSecretPaths(u, ruleset.catalog) && !isLockedOther
              ? `<button type="button" class="mini-btn" data-thud-secret-paths="${escapeHtml(
                  u.id
                )}" data-thud-sp-side="${u.side}" title="Secret Paths (Assassins of Alamut): Hold [${escapeHtml(
                  u.code
                )}] off-board in reserve (cannot Activate Turn 1; arrives Turn 2+ on any edge >8&quot; from enemies)">🌑 Reserve</button>`
              : "";
          return `
            <span class="thud-bench-chip-wrap">
              <button
                type="button"
                class="thud-bench-chip side-${u.side} ${isArmed ? "armed" : ""} ${
            isSelected ? "is-selected" : ""
          } ${cls.isInfiltrator ? "is-infiltrator" : ""} ${
            isLocked ? "is-locked-infil" : ""
          }"
                ${isLockedInfil ? 'data-infil-locked="stage2"' : ""}
                ${isLocked ? "disabled" : `data-thud-arm-deploy="${escapeHtml(u.id)}"`}
                title="${escapeHtml(tipText)}"
                data-hud-tip="${escapeHtml(tipText)}"
              >
                <strong>[${escapeHtml(u.code)}]</strong> ${escapeHtml(u.name)}
                ${infilTagHtml}
                ${
                  tags.length > 0
                    ? `<span class="thud-chip-meta">${escapeHtml(
                        tags.join("•")
                      )}</span>`
                    : ""
                }
              </button>
              ${secretPathsBtnHtml}
              ${queueBtnHtml}
            </span>
          `;
        })
        .join("");

      const deploySide = dep.nextSide;
      const deploySideProfiles = state.rosters[deploySide].profiles;
      const deploySideFaction = state.rosters[deploySide].faction ?? null;
      const deployFtBudget = computeSideFireteamSlotBudget(
        deploySideProfiles,
        ruleset.catalog,
        deploySideFaction,
        state
      );
      const deployFtIsHuman = !isSideAiControlled(state, deploySide);
      let deployFtToggleHtml = "";
      let deployFtPanelHtml = "";
      if (deployFtIsHuman && deployFtBudget.totalMaxPairs > 0) {
        const pairMap = new Map<string, UnitProfile[]>();
        for (const p of deploySideProfiles) {
          if (!p.fireteamId) continue;
          const arr = pairMap.get(p.fireteamId) ?? [];
          arr.push(p);
          pairMap.set(p.fireteamId, arr);
        }
        const pairs = [...pairMap.entries()]
          .filter(([, m]) => m.length === 2)
          .map(([ftId, m]) => ({
            fireteamId: ftId,
            unitA: m[0],
            unitB: m[1],
            kind: m[0].fireteamKind ?? m[1].fireteamKind ?? "warband",
          }));
        const expanded = this.deployFtExpandedSide === deploySide;
        deployFtToggleHtml = `<button type="button" id="thud-toggle-ft-linker" class="action-btn secondary-btn compact-btn" data-thud-ft-toggle="${deploySide}" title="Edit Fireteam pairs before Turn 1 starts">🔗 Fireteams (${pairs.length}/${deployFtBudget.totalMaxPairs})</button>`;
        if (expanded) {
          const pairedIds = new Set(pairs.flatMap((pr) => [pr.unitA.id, pr.unitB.id]));
          const unpaired = deploySideProfiles.filter((p) => !pairedIds.has(p.id));
          const optsHtml = unpaired
            .map((p) => `<option value="${escapeHtml(p.id)}">[${escapeHtml(p.code)}] ${escapeHtml(p.name)}</option>`)
            .join("");
          const pairChips = pairs
            .map(
              (pr) => `
              <span class="pgs-ft-pair-row" data-ft-unit-a="${escapeHtml(
                pr.unitA.id
              )}" data-ft-unit-b="${escapeHtml(pr.unitB.id)}" tabindex="0">
                <span class="pgs-ft-tag">${escapeHtml(formatFireteamShortTag(pr.fireteamId) || "🔗 FT")}</span>
                <span class="pgs-ft-members">[${escapeHtml(pr.unitA.code)}] + [${escapeHtml(pr.unitB.code)}]</span>
                <span class="pgs-ft-kind">${escapeHtml(formatFireteamPairKindLabel(pr.kind as import("../rulesets/v1_0").FireteamPairKind, deploySideFaction))}</span>
                <button type="button" class="mini-btn" data-thud-ft-unpair="${escapeHtml(pr.fireteamId)}" data-thud-ft-side="${deploySide}" title="Unpair">✕</button>
              </span>
            `
            )
            .join("");
          deployFtPanelHtml = `
            <div class="pgs-ft-linker" data-thud-ft-linker="${deploySide}">
              <div class="pgs-ft-list">${pairChips || `<span class="rs-micro-hint">No Fireteams linked yet.</span>`}</div>
              ${
                unpaired.length >= 2 && pairs.length < deployFtBudget.totalMaxPairs
                  ? `<div class="pgs-ft-add-row">
                      <select class="field-input compact-select" id="thud-ft-a"><option value="">Model A…</option>${optsHtml}</select>
                      <select class="field-input compact-select" id="thud-ft-b"><option value="">Model B…</option>${optsHtml}</select>
                      <button type="button" class="mini-btn primary-mini" id="thud-ft-pair-btn" data-thud-ft-side="${deploySide}">+ Pair</button>
                    </div>`
                  : ""
              }
            </div>
          `;
        }
      }

      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              <span class="dz-owner-badge side-${dep.nextSide}">${activeDzBadge}</span>
              <strong>${escapeHtml(
                state.rosters[dep.nextSide].name
              )}</strong> <span class="rs-micro-hint">(${activeCtrlLabel})</span> to deploy 1 model
              <span class="rs-micro-hint">(Force count S:${sForceCount} vs N:${nForceCount})</span>
            </span>
            ${waveBadge}
            ${capPillHtml}
            <div class="thud-actions-inline">
              ${deployFtToggleHtml}
              ${
                isSideAiControlled(state, "south") ||
                isSideAiControlled(state, "north")
                  ? `
                    <button type="button" id="thud-autodeploy-bot" class="action-btn primary-btn compact-btn" data-hud-tip="Automatically step through Sparring Bot deployment placements so Turn 1 starts without manual taps">
                      🤖 Auto-Deploy Bot
                    </button>
                  `
                  : ""
              }
              <button type="button" id="thud-place-one" class="action-btn secondary-btn compact-btn" data-hud-tip="Automatically place the next 1 eligible model for ${escapeHtml(
                state.rosters[dep.nextSide].name
              )}">
                📍 Place Next 1
              </button>
              <button type="button" id="thud-autodeploy-all" class="action-btn brass-btn compact-btn" data-hud-tip="Instantly deploy all remaining models on both sides into legal DZ / Infiltrator positions">
                ⚡ Auto-Deploy Remaining
              </button>
            </div>
          </div>
          ${deployFtPanelHtml}
          <div class="thud-bench-strip">
            ${
              chipsHtml ||
              `<span class="rs-micro-hint">No remaining models to deploy.</span>`
            }
          </div>
        </div>
      `;
    }

    // 3B. POST-DEPLOY SECRET INTEL
    if (sc.phase === "post_deploy_secret" && sc.postDeploySecret) {
      const pds = sc.postDeploySecret;
      const awaitingSide: Side = !pds.completedSides.south ? "south" : "north";
      const awaitingName = state.rosters[awaitingSide].name;
      const awaitingIsBot = isSideAiControlled(state, awaitingSide);
      const secretTitle =
        cfg.scenarioId === "hunt_for_heroes"
          ? "Marks & Assets"
          : "Top Priority Objective";
      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              🕵 <strong>Post-Deploy Secret Intel (${escapeHtml(secretTitle)}):</strong>
              ${
                awaitingIsBot
                  ? `🤖 Sparring Bot (${escapeHtml(awaitingName)}) ready to lock Secret Intel.`
                  : `<strong>${escapeHtml(awaitingName)}</strong> — select your secret choice in the bottom bar and click <strong>Lock Intel</strong>.`
              }
            </span>
            ${
              awaitingIsBot
                ? `<button type="button" id="thud-autodeploy-bot" class="action-btn primary-btn compact-btn">🤖 Lock Bot Secret Intel</button>`
                : ""
            }
          </div>
        </div>
      `;
    }

    // 3C. TURN-START D3 REINFORCEMENTS
    if (sc.phase === "turn_start_reinforcements" && sc.turnStartReinforcements) {
      const tsr = sc.turnStartReinforcements;
      const side = tsr.nextSide;
      const sideName = state.rosters[side].name;
      const placeable = listPlaceableReinforcementUnitsForSide(
        state,
        ruleset,
        descriptor,
        side
      );
      const pickMode = this.store.getCanvasPickMode();
      const armedReinfId =
        pickMode?.kind === "deploy_reinforcement" ? pickMode.unitId : null;
      const stagedReinf = this.getStagedReinforcement();
      const nextIsBot = isSideAiControlled(state, side);

      const chipsHtml = placeable
        .map(
          (u) => `
            <button
              type="button"
              class="thud-bench-chip side-${u.side} ${
                armedReinfId === u.id ? "armed" : ""
              }"
              data-thud-arm-reinf="${escapeHtml(u.id)}"
              title="Click to arm Reinforcement [${escapeHtml(u.code)}] ${escapeHtml(
                u.name
              )}, then click any highlighted green DZ board edge (>8&quot; from enemies)"
            >
              <strong>[${escapeHtml(u.code)}]</strong> ${escapeHtml(u.name)}
            </button>
          `
        )
        .join("");

      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              ⏳ <strong>Turn ${state.turn} Reinforcements (Roll-Off S:${tsr.rollOff.south} vs N:${tsr.rollOff.north} → D3 = ${tsr.waveLimit}/side):</strong>
              <span class="dz-owner-badge side-${side}">${
                side === "south" ? "▼ SOUTH" : "▲ NORTH"
              }</span>
              <strong>${escapeHtml(sideName)}</strong> (${
                tsr.deployedThisTurn[side]
              }/${tsr.waveLimit} deployed — touch DZ edge &amp; &gt;8" from enemies)
            </span>
            <div class="thud-actions-inline">
              ${
                stagedReinf
                  ? `<button type="button" id="thud-reinf-confirm" class="action-btn primary-btn compact-btn" data-thud-reinf-confirm>✓ Confirm Deploy (Enter)</button>
                     <button type="button" id="thud-reinf-cancel" class="action-btn secondary-btn compact-btn" data-thud-reinf-cancel>✕ Cancel (Esc)</button>`
                  : ""
              }
              ${
                nextIsBot
                  ? `<button type="button" id="thud-autodeploy-bot" class="action-btn primary-btn compact-btn">🤖 Auto-Deploy Bot</button>`
                  : ""
              }
              <button type="button" id="thud-reinf-place-one" class="action-btn secondary-btn compact-btn">
                📍 Place Next 1
              </button>
              <button type="button" id="thud-reinf-auto-all" class="action-btn brass-btn compact-btn">
                ⚡ Auto-Deploy Reinforcements
              </button>
            </div>
          </div>
          <div class="thud-bench-strip">
            ${
              chipsHtml ||
              `<span class="rs-micro-hint">No legally placeable reinforcements on edge.</span>`
            }
          </div>
        </div>
      `;
    }

    // 4. INITIATIVE PHASE
    if (sc.phase === "initiative" && sc.initiative) {
      const init = sc.initiative;
      const tieText = init.tieBreakRoll
        ? ` (Tie D6: S ${init.tieBreakRoll.south} vs N ${init.tieBreakRoll.north})`
        : "";
      const holderName = state.rosters[init.winnerSide].name;
      const otherSide: Side = init.winnerSide === "south" ? "north" : "south";
      const otherName = state.rosters[otherSide].name;

      // Step A: Sloth Morphean Mind BEFORE Start-of-Turn tasks & 1st/2nd activation choice
      if (init.morpheanMindAvailable && !init.morpheanMindDecided) {
        const oppSide: Side =
          init.rawWinnerSide === "south" ? "north" : "south";
        const oppUnits = state.rosters[oppSide].profiles.filter((p) => {
          const u = state.units[p.id];
          return Boolean(u && !isUnitNonBlocking(u, ruleset.statusFlags));
        });
        if (
          !this.selectedMorpheanTargetId ||
          !oppUnits.some((p) => p.id === this.selectedMorpheanTargetId)
        ) {
          this.selectedMorpheanTargetId = oppUnits[0]?.id ?? "";
        }

        const morpheanChipsHtml = oppUnits
          .map(
            (p) => `
              <button
                type="button"
                class="thud-bench-chip side-${p.side} ${
              p.id === this.selectedMorpheanTargetId ? "armed" : ""
            }"
                data-thud-morphean-chip="${escapeHtml(p.id)}"
                title="Hover or click to inspect &amp; target [${escapeHtml(
                  p.code
                )}] ${escapeHtml(p.name)}"
              >
                <strong>[${escapeHtml(p.code)}]</strong> ${escapeHtml(p.name)}
              </button>
            `
          )
          .join("");

        return `
          <div class="thud-phase-drawer">
            <div class="thud-drawer-row">
              <span>
                🦥 <strong>Morphean Mind (${escapeHtml(
                  state.rosters[init.rawWinnerSide].name
                )} won Initiative — Standing S:${
          init.standingCounts.south
        } vs N:${init.standingCounts.north}${escapeHtml(tieText)}):</strong>
                Give Initiative to ${escapeHtml(
                  state.rosters[oppSide].name
                )} to lock 1 enemy model out of their 1st Activation?
              </span>
            </div>
            <div class="thud-bench-strip">${morpheanChipsHtml}</div>
            <div class="thud-drawer-row">
              <select id="thud-morphean-target" class="field-input compact-select thud-inline-sel">
                ${oppUnits
                  .map(
                    (p) =>
                      `<option value="${escapeHtml(p.id)}" ${
                        p.id === this.selectedMorpheanTargetId ? "selected" : ""
                      }>Lock [${escapeHtml(p.code)}] ${escapeHtml(
                        p.name
                      )}</option>`
                  )
                  .join("")}
              </select>
              <button type="button" id="thud-morphean-give" class="action-btn brass-btn compact-btn" ${
                oppUnits.length === 0 ? "disabled" : ""
              }>
                🎁 Give Initiative &amp; Lock Enemy Model
              </button>
              <button type="button" id="thud-morphean-keep" class="action-btn secondary-btn compact-btn">
                Keep Initiative
              </button>
            </div>
          </div>
        `;
      }

      const unresolvedTasks = init.pendingStartOfTurnTasks.filter(
        (t) => !t.resolved
      );
      const tasksHtml =
        unresolvedTasks.length > 0
          ? `
            <div class="thud-tasks-row">
              <span class="rs-micro-hint">Start-of-Turn Tasks (ordered by ${escapeHtml(
                holderName
              )}):</span>
              ${unresolvedTasks
                .map(
                  (t) => `
                    <button type="button" class="mini-btn primary-mini" data-thud-task="${escapeHtml(
                      t.id
                    )}" data-thud-task-unit="${escapeHtml(
                    t.unitId ?? ""
                  )}" title="${escapeHtml(t.detail)}">
                      ✓ ${escapeHtml(t.label)}
                    </button>
                  `
                )
                .join("")}
            </div>
          `
          : "";

      const lockedNote = init.morpheanMindLockedUnitId
        ? (() => {
            const lp = this.store.findUnitProfile(
              init.morpheanMindLockedUnitId!
            );
            return lp
              ? ` • 🦥 Locked [${escapeHtml(lp.code)}] from 1st Activation`
              : "";
          })()
        : "";

      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              ⚡ <strong>Turn ${state.turn} Initiative:</strong> Standing S:<strong>${
        init.standingCounts.south
      }</strong> vs N:<strong>${init.standingCounts.north}</strong>${escapeHtml(
        tieText
      )}
              → <strong>${escapeHtml(
                holderName
              )}</strong> holds Initiative${lockedNote}
            </span>
            <div class="thud-actions-inline">
              <button type="button" data-thud-first-side="${
                init.winnerSide
              }" class="action-btn primary-btn compact-btn">
                ▶ ${escapeHtml(holderName)} Activates 1st
              </button>
              <button type="button" data-thud-first-side="${otherSide}" class="action-btn secondary-btn compact-btn">
                ⏭ Pass (${escapeHtml(otherName)} Activates 1st)
              </button>
            </div>
          </div>
          ${tasksHtml}
        </div>
      `;
    }

    // 4.5. ACTIVATION-PHASE FIRETEAM INSPECTOR / LINKER (M8B.5)
    if (sc.phase === "activation" && this.deployFtExpandedSide) {
      const ftSide = this.deployFtExpandedSide;
      const sideProfiles = state.rosters[ftSide].profiles;
      const sideFaction = state.rosters[ftSide].faction ?? null;
      const ftBudget = computeSideFireteamSlotBudget(
        sideProfiles,
        ruleset.catalog,
        sideFaction,
        state
      );
      const canEdit = Boolean(
        cfg.provingGround || this.store.getRefereeOverride()
      );
      const pairMap = new Map<string, UnitProfile[]>();
      for (const p of sideProfiles) {
        if (!p.fireteamId) continue;
        const arr = pairMap.get(p.fireteamId) ?? [];
        arr.push(p);
        pairMap.set(p.fireteamId, arr);
      }
      const pairs = [...pairMap.entries()]
        .filter(([, m]) => m.length === 2)
        .map(([ftId, m]) => ({
          fireteamId: ftId,
          unitA: m[0],
          unitB: m[1],
          kind: m[0].fireteamKind ?? m[1].fireteamKind ?? "warband",
        }));

      const isUnitEditableForFt = (p: UnitProfile): boolean => {
        const u = state.units[p.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) return false;
        if (u.flags.includes("activated")) return false;
        if (
          state.activeActivation?.unitId === p.id ||
          state.activeActivation?.fireteamPartnerId === p.id ||
          state.jointActivation?.unitIds.includes(p.id)
        ) {
          return false;
        }
        return true;
      };

      const pairedIds = new Set(pairs.flatMap((pr) => [pr.unitA.id, pr.unitB.id]));
      const unpairedEditable = sideProfiles.filter(
        (p) => !pairedIds.has(p.id) && isUnitEditableForFt(p)
      );
      const optsHtml = unpairedEditable
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}">[${escapeHtml(p.code)}] ${escapeHtml(
              p.name
            )}</option>`
        )
        .join("");

      const pairChips = pairs
        .map((pr) => {
          const canUnpairThis =
            canEdit &&
            isUnitEditableForFt(pr.unitA) &&
            isUnitEditableForFt(pr.unitB);
          return `
            <span class="pgs-ft-pair-row" data-ft-unit-a="${escapeHtml(
              pr.unitA.id
            )}" data-ft-unit-b="${escapeHtml(pr.unitB.id)}" tabindex="0">
              <span class="pgs-ft-tag">${escapeHtml(
                formatFireteamShortTag(pr.fireteamId) || "🔗 FT"
              )}</span>
              <span class="pgs-ft-members">[${escapeHtml(
                pr.unitA.code
              )}] + [${escapeHtml(pr.unitB.code)}]</span>
              <span class="pgs-ft-kind">${escapeHtml(
                formatFireteamPairKindLabel(
                  pr.kind as import("../rulesets/v1_0").FireteamPairKind,
                  sideFaction
                )
              )}</span>
              ${
                canUnpairThis
                  ? `<button type="button" class="mini-btn" data-thud-ft-unpair="${escapeHtml(
                      pr.fireteamId
                    )}" data-thud-ft-side="${ftSide}" title="Unpair">✕</button>`
                  : ""
              }
            </span>
          `;
        })
        .join("");

      const otherSide: Side = ftSide === "south" ? "north" : "south";
      const otherBudget = computeSideFireteamSlotBudget(
        state.rosters[otherSide].profiles,
        ruleset.catalog,
        state.rosters[otherSide].faction ?? null,
        state
      );
      const otherHasPairs = state.rosters[otherSide].profiles.some((p) =>
        Boolean(p.fireteamId)
      );
      const sideSwitchHtml =
        otherBudget.totalMaxPairs > 0 || otherHasPairs
          ? `<button type="button" class="mini-btn" data-thud-ft-switch-side="${otherSide}" title="View ${otherSide.toUpperCase()} Fireteams">⇄ ${
              otherSide === "south" ? "South" : "North"
            }</button>`
          : "";

      return `
        <div class="thud-phase-drawer">
          <div class="thud-drawer-row">
            <span>
              🔗 <strong>${escapeHtml(
                state.rosters[ftSide].name
              )} Fireteams (${pairs.length}/${ftBudget.totalMaxPairs})</strong>
              ${
                canEdit
                  ? `<span class="rs-micro-hint">(${
                      cfg.provingGround ? "Proving Ground" : "Referee Override"
                    } — edit unactivated pairs)</span>`
                  : `<span class="rs-micro-hint">(🔒 Read-only during Turn 1+)</span>`
              }
            </span>
            <div class="thud-actions-inline">
              ${sideSwitchHtml}
              <button type="button" class="mini-btn" data-thud-ft-close>✕ Close</button>
            </div>
          </div>
          <div class="pgs-ft-linker" data-thud-ft-linker="${ftSide}" data-thud-ft-readonly="${
        canEdit ? "false" : "true"
      }">
            <div class="pgs-ft-list">${
              pairChips || `<span class="rs-micro-hint">No Fireteams linked yet.</span>`
            }</div>
            ${
              canEdit &&
              unpairedEditable.length >= 2 &&
              pairs.length < ftBudget.totalMaxPairs
                ? `<div class="pgs-ft-add-row">
                    <select class="field-input compact-select" id="thud-ft-a"><option value="">Model A…</option>${optsHtml}</select>
                    <select class="field-input compact-select" id="thud-ft-b"><option value="">Model B…</option>${optsHtml}</select>
                    <button type="button" class="mini-btn primary-mini" id="thud-ft-pair-btn" data-thud-ft-side="${ftSide}">+ Pair</button>
                  </div>`
                : ""
            }
          </div>
        </div>
      `;
    }

    // 5. MORALE & END-OF-TURN SCORING
    if (sc.phase === "morale" && sc.moralePhase) {
      const mp = sc.moralePhase;
      const moraleDisabled = descriptor.moraleEnabled === false;
      const turnScoring = descriptor.evaluateTurnEndScoring
        ? descriptor.evaluateTurnEndScoring(state, ruleset)
        : (() => {
            const objs = descriptor.evaluateObjectives(state, ruleset);
            return {
              southVp: objs
                .filter((o) => o.controlledBy === "south")
                .reduce((s, o) => s + o.vpValue, 0),
              northVp: objs
                .filter((o) => o.controlledBy === "north")
                .reduce((s, o) => s + o.vpValue, 0),
              controlledObjectiveIds: { south: [], north: [] },
              objectives: objs,
            };
          })();
      const southVpGain = turnScoring.southVp;
      const northVpGain = turnScoring.northVp;

      if (moraleDisabled) {
        return `
          <div class="thud-phase-drawer">
            <div class="thud-to-the-death-banner" data-to-the-death-banner>
              ⚔ <strong>To the Death!</strong> — Morale Checks and Fleeing are disabled in ${escapeHtml(
                cfg.scenarioName
              )}.
            </div>
            <div class="thud-drawer-row thud-score-foot">
              <span>
                ☩ <strong>End of Turn ${state.turn}:</strong>
                ${escapeHtml(southName)} <strong>${state.vp.south} VP</strong> •
                ${escapeHtml(northName)} <strong>${state.vp.north} VP</strong>
              </span>
              <button
                type="button"
                id="thud-score-advance"
                class="action-btn primary-btn compact-btn"
              >
                🏆 ${
                  state.turn >= state.maxTurns && !cfg.provingGround
                    ? "Finish Match"
                    : `Start Turn ${state.turn + 1}`
                }
              </button>
            </div>
          </div>
        `;
      }

      const sInfo = descriptor.evaluateMorale(state, ruleset, "south");
      const nInfo = descriptor.evaluateMorale(state, ruleset, "north");
      const initHolder: Side = sc.initiative?.winnerSide ?? "south";

      const orderBanner = !mp.orderDecided
        ? `
          <div class="thud-drawer-row thud-morale-order-bar">
            <span>⚖ Both Forces must test Morale! Initiative holder <strong>${escapeHtml(
              state.rosters[initHolder].name
            )}</strong> chooses who rolls first:</span>
            <div class="thud-actions-inline">
              <button type="button" data-thud-morale-order="south" class="action-btn secondary-btn compact-btn">
                ${escapeHtml(southName)} Rolls 1st
              </button>
              <button type="button" data-thud-morale-order="north" class="action-btn secondary-btn compact-btn">
                ${escapeHtml(northName)} Rolls 1st
              </button>
            </div>
          </div>
        `
        : "";

      const orderedSides: Side[] =
        mp.orderFirstSide === "north" ? ["north", "south"] : ["south", "north"];

      const sideCards = orderedSides
        .map((side) => {
          const info = side === "south" ? sInfo : nInfo;
          const otherSide: Side = side === "south" ? "north" : "south";
          const checked = mp.checkedSides[side];
          const waitingForOther =
            !checked &&
            mp.orderDecided &&
            mp.orderFirstSide === otherSide &&
            !mp.checkedSides[otherSide];
          const pool = describeDicePool("action", info.diceMod);

          let actionControls = "";
          if (!checked && !waitingForOther) {
            if (info.hasGreatBanner) {
              actionControls = `
                <div class="thud-morale-btns">
                  <button type="button" class="action-btn primary-btn compact-btn" data-thud-morale-act="${side}:great_banner_pass">
                    🚩 Great Banner: Hold Ground
                  </button>
                  <button type="button" class="action-btn danger-btn compact-btn" data-thud-morale-act="${side}:great_banner_flee">
                    🏳 Choose to Flee
                  </button>
                </div>
              `;
            } else if (info.hasProudDefiance) {
              actionControls = `
                <div class="thud-morale-btns">
                  <button type="button" class="action-btn primary-btn compact-btn" data-thud-morale-act="${side}:roll">
                    🛡 Confirm Proud Defiance (Immune)
                  </button>
                </div>
              `;
            } else {
              const mOdds = computeActionOdds({
                rulesetDice: ruleset.dice,
                diceMod: info.diceMod,
              });
              const mPassPct = formatOddsPercent(mOdds.hitProb);
              const mSilverRem = getSilverDiceRemaining(state, side, ruleset);
              if (mSilverRem <= 0 && this.moraleUseSilver[side]) {
                this.moraleUseSilver[side] = false;
              }
              actionControls = `
                <div class="thud-morale-btns">
                  ${
                    mSilverRem > 0
                      ? `<button type="button" class="mini-btn cbt-silver-chip${
                          this.moraleUseSilver[side] ? " primary-mini is-active" : ""
                        }" data-thud-morale-silver="${side}" title="Piece of Silver: substitute 1 Morale Check D6 with a fixed 6 (${mSilverRem}/3 remaining)">🪙 Silver 6 (${mSilverRem}/3)</button>`
                      : ""
                  }
                  <button type="button" class="action-btn dice-roll-btn compact-btn" data-thud-morale-act="${side}:roll">
                    🎲 Roll ${pool.poolSize}D6 (${
                info.diceMod >= 0 ? `+${info.diceMod}` : info.diceMod
              }D • Pass ${mPassPct})
                  </button>
                  <input
                    type="text"
                    class="field-input thud-phys-dice"
                    data-thud-phys-in="${side}"
                    value="${escapeHtml(this.manualMoraleText[side])}"
                    placeholder="${pool.poolSize}d6 e.g. 4,5"
                    title="Enter ${pool.poolSize} physical D6 value(s)"
                  />
                  <button type="button" class="action-btn secondary-btn compact-btn" data-thud-morale-act="${side}:manual_dice">
                    Physical
                  </button>
                </div>
              `;
            }
          } else if (
            checked &&
            info.requiresMoraleCheck &&
            Boolean(state.sideState?.[side]?.shaken) &&
            !mp.passedSides[side]
          ) {
            actionControls = `
              <div class="thud-morale-btns">
                <span class="thud-shaken-note">⚠ Failed → Marked SHAKEN</span>
                <button type="button" class="action-btn danger-btn compact-btn" data-thud-morale-act="${side}:sound_retreat">
                  🏳 Sound the Retreat
                </button>
              </div>
            `;
          } else if (waitingForOther) {
            actionControls = `<span class="rs-micro-hint">Waiting for ${escapeHtml(
              state.rosters[otherSide].name
            )} to roll first...</span>`;
          }

          const statePill = !info.requiresMoraleCheck
            ? `<span class="thud-m-pill ok">✓ Morale Secure</span>`
            : checked
            ? mp.passedSides[side]
              ? `<span class="thud-m-pill ok">✓ Passed Morale</span>`
              : `<span class="thud-m-pill warn">⚠ Shaken</span>`
            : `<span class="thud-m-pill req">⚠ Check Required</span>`;

          return `
            <div class="thud-morale-card side-${side}">
              <div class="thud-mc-top">
                <strong>${escapeHtml(info.rosterName)}</strong>
                ${statePill}
              </div>
              <div class="thud-mc-meta">
                Casualties <strong>${info.casualtiesWeight}</strong> (${
            info.downWeight
          }⬇ + ${info.ooaWeight}☠) / Threshold <strong>${
            info.threshold
          }</strong> (Start ${info.startingMoraleCount}${
            info.shrineStandingBonus > 0
              ? ` +${info.shrineStandingBonus} Shrine`
              : ""
          })
                ${
                  info.modifierBadges.length > 0
                    ? ` • ${info.modifierBadges.map(escapeHtml).join(", ")}`
                    : ""
                }
              </div>
              ${actionControls}
            </div>
          `;
        })
        .join("");

      const bothChecked = mp.checkedSides.south && mp.checkedSides.north;

      return `
        <div class="thud-phase-drawer">
          ${orderBanner}
          <div class="thud-morale-grid">${sideCards}</div>
          <div class="thud-drawer-row thud-score-foot">
            <span>
              ☩ <strong>End of Turn ${state.turn} Scoring:</strong>
              ${escapeHtml(southName)} <strong>+${southVpGain} VP</strong> •
              ${escapeHtml(northName)} <strong>+${northVpGain} VP</strong>
            </span>
            <button
              type="button"
              id="thud-score-advance"
              class="action-btn primary-btn compact-btn"
              ${!bothChecked ? "disabled" : ""}
            >
              🏆 Score Turn &amp; ${
                state.turn >= state.maxTurns && !cfg.provingGround
                  ? "Finish Match"
                  : `Start Turn ${state.turn + 1}`
              }
            </button>
          </div>
        </div>
      `;
    }

    // 6. GAME OVER SUMMARY
    if (sc.phase === "game_over" && sc.winner) {
      const sObj = state.vp.south;
      const sDeed = state.deedsVp.south;
      const nObj = state.vp.north;
      const nDeed = state.deedsVp.north;
      const cd = readScenarioCustomData(state);
      const bonusNotes =
        cd.endOfGameSummaryLines && cd.endOfGameSummaryLines.length > 0
          ? `<div class="thud-win-breakdown">${cd.endOfGameSummaryLines
              .map(escapeHtml)
              .join(" • ")}</div>`
          : "";
      const claimedList = Object.values(sc.claimedDeeds)
        .map(
          (c) =>
            `<span class="thud-deed-claim claim-${c.side}">🏆 ${escapeHtml(
              c.deedName
            )} (${escapeHtml(state.rosters[c.side].name)})</span>`
        )
        .join(" ");

      return `
        <div class="thud-phase-drawer thud-gameover-banner">
          <div class="thud-drawer-row">
            <div>
              <strong class="thud-win-headline">🏁 ${escapeHtml(
                sc.winner.summary
              )}</strong>
              <div class="thud-win-breakdown">
                ${escapeHtml(southName)}: <strong>${
        sObj + sDeed
      } VP</strong> (${sObj} Scenario + ${sDeed} Deeds)
                &nbsp;•&nbsp;
                ${escapeHtml(northName)}: <strong>${
        nObj + nDeed
      } VP</strong> (${nObj} Scenario + ${nDeed} Deeds)
              </div>
              ${bonusNotes}
              ${
                claimedList
                  ? `<div class="thud-win-deeds">${claimedList}</div>`
                  : ""
              }
            </div>
            <div class="thud-actions-inline">
              <button type="button" id="thud-new-match" class="action-btn primary-btn compact-btn">
                ⚔ New Match
              </button>
            </div>
          </div>
        </div>
      `;
    }

    return "";
  }

  private clearPartnerHighlightIfOwned(): void {
    if (!this.partnerHighlightActive) return;
    this.partnerHighlightActive = false;
    this.callbacks.onHoverPartnerUnit?.(null);
  }

  private render(): void {
    this.clearPartnerHighlightIfOwned();
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;

    if (
      !cfg ||
      !sc ||
      (this.callbacks.hideDuringTerrainReview && sc.phase === "terrain_review")
    ) {
      this.disarmMatchSetupConfirm();
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
      this.lastLayoutSignature = "";
      return;
    }

    this.rootEl.classList.remove("hidden");
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const activeDeeds = descriptor.resolveActiveGloriousDeeds(state, ruleset);
    const claimedCount = Object.keys(sc.claimedDeeds).length;
    const objectives = descriptor.evaluateObjectives(state, ruleset);

    const southTotalVp = state.vp.south + state.deedsVp.south;
    const northTotalVp = state.vp.north + state.deedsVp.north;
    const southShaken = Boolean(state.sideState?.south?.shaken);
    const northShaken = Boolean(state.sideState?.north?.shaken);
    const southCtrl = getSideController(state, "south");
    const northCtrl = getSideController(state, "north");

    const phaseLabelMap: Record<string, string> = {
      terrain_review: "Terrain Review",
      deployment_rolloff: "DZ Roll-Off",
      pre_deploy_markers: "Place Supply Caches",
      deployment:
        sc.deployment?.wave === "infiltrator"
          ? "Deployment: Infiltrators"
          : "Deployment: Standard",
      post_deploy_secret: "Secret Intel",
      turn_start_reinforcements: "Turn Reinforcements",
      initiative: "Initiative Phase",
      activation: `Activation: ${
        state.rosters[state.activeSide ?? "south"].name
      }`,
      morale:
        descriptor.moraleEnabled === false
          ? "Turn Scoring"
          : "Morale & Scoring",
      game_over: "Match Complete",
    };

    const isFromBelow = cfg.scenarioId === "from_below";
    const isRelicHunt = cfg.scenarioId === "relic_hunt";
    const isSupplyRaid = cfg.scenarioId === "supply_raid";
    const vpUnitLabel = isFromBelow
      ? "Sample VP"
      : isRelicHunt
      ? "Reliquary VP"
      : isSupplyRaid
      ? "Cache & OoA VP"
      : "Objective VP";
    const sQueued = getQueuedReinforcementIdsForSide(state, "south").length;
    const nQueued = getQueuedReinforcementIdsForSide(state, "north").length;
    const totalQueued = sQueued + nQueued;
    const reinfChipHtml =
      totalQueued > 0
        ? `<span class="thud-obj-pip pip-contested" data-thud-reinf-count title="Queued Reinforcements arriving D3/Turn on DZ edges">⏳ +${totalQueued} Reinf (S:${sQueued}/N:${nQueued})</span>`
        : "";
    const objPipsHtml = isFromBelow
      ? (() => {
          const fb = readFromBelowData(state);
          const sSec = fb?.securedSamples.south ?? state.vp.south;
          const nSec = fb?.securedSamples.north ?? state.vp.north;
          const pits = listIchorPitPieces(state);
          const pitPips = pits
            .map((pit, idx) => {
              const rem = fb?.pitSamplesByTerrainId[pit.id] ?? 6;
              const shortTag = pit.label.startsWith("West")
                ? "W"
                : pit.label.startsWith("Central")
                ? "C"
                : pit.label.startsWith("East")
                ? "E"
                : `P${idx + 1}`;
              return `<span class="thud-obj-pip ${
                rem > 0 ? "pip-contested" : "pip-neutral"
              }" data-ichor-pit-pip="${escapeHtml(pit.id)}" title="${escapeHtml(
                `${pit.label}: ${rem}/6 Samples (${rem > 0 ? "VOLATILE" : "DEPLETED"})`
              )}">${shortTag} ${rem}/6</span>`;
            })
            .join("");
          return `<span class="thud-obj-pip pip-contested" data-from-below-secured title="Secured Ichor Samples (1 VP each)">🧪 S:${sSec} • N:${nSec}</span>${pitPips}`;
        })()
      : isRelicHunt
      ? (() => {
          const rh = readRelicHuntData(state);
          const activeRels = rh ? rh.reliquaries.filter((r) => r.active) : [];
          const sTurnVp = rh?.turnClaimVpAwarded.south ?? 0;
          const nTurnVp = rh?.turnClaimVpAwarded.north ?? 0;
          const rateText =
            state.turn >= 4
              ? `⛪ T4: 2 VP/Claim (${activeRels.length} Active)`
              : `⛪ T${state.turn}: S ${sTurnVp}/4 • N ${nTurnVp}/4 VP (${activeRels.length} Active)`;
          return `<span class="thud-obj-pip pip-contested" data-relic-hunt-status>${rateText}</span>${reinfChipHtml}`;
        })()
      : isSupplyRaid
      ? (() => {
          const sr = readSupplyRaidData(state);
          const intact = sr ? sr.caches.filter((c) => c.intact).length : 0;
          const total = sr ? Math.max(6, sr.caches.length) : 6;
          const roleText = sr
            ? `⚔ Atk: ${sr.attackerSide === "south" ? "S" : "N"} • 🛡 Def: ${
                sr.defenderSide === "south" ? "S" : "N"
              }`
            : "";
          return `<span class="thud-obj-pip pip-contested" data-supply-raid-status>📦 Intact ${intact}/${total}</span>${
            roleText ? `<span class="thud-obj-pip pip-neutral">${roleText}</span>` : ""
          }${reinfChipHtml}`;
        })()
      : objectives
          .map((obj) => {
            const short = obj.label.replace(/Objective\s*/i, "");
            return `<span class="thud-obj-pip pip-${
              obj.controlledBy
            }" title="${escapeHtml(
              `${obj.label}: ${obj.controlledBy.toUpperCase()} (S:${
                obj.southUnitIds.length
              } / N:${obj.northUnitIds.length}) • +${obj.vpValue} VP`
            )}">${escapeHtml(short)}</span>`;
          })
          .join("") + reinfChipHtml;

    const forcedNext = resolveValidForcedNextActivation(state, ruleset);
    const forcedNextChipHtml =
      sc.phase === "activation" && forcedNext && !state.activeActivation
        ? (() => {
            const fp =
              state.rosters[forcedNext.side].profiles.find(
                (p) => p.id === forcedNext.unitId
              ) ?? null;
            return `<span class="thud-obj-pip pip-contested" data-thud-forced-next="${escapeHtml(
              forcedNext.unitId
            )}" title="${escapeHtml(
              `${forcedNext.reason ?? "Forced Activation"}: ${forcedNext.side.toUpperCase()} must Activate [${fp?.code ?? forcedNext.unitId}] next.`
            )}">🎯 Next: [${escapeHtml(fp?.code ?? forcedNext.unitId)}]</span>`;
          })()
        : "";

    // M8B.2: Compact between-action `[🪢 Unsummon: <Code>]` chips for human-controlled Iscariot's Rope bearers
    const iscariotsRopeChipsHtml =
      sc.phase === "activation" &&
      !state.pendingReaction &&
      !hasPendingInterrupt(state)
        ? (["south", "north"] as const)
            .filter((s) => resolveSideController(state, s) === "human")
            .flatMap((s) =>
              state.rosters[s].profiles
                .filter((p) => {
                  const u = state.units[p.id];
                  return Boolean(
                    u &&
                      !isUnitNonBlocking(u, ruleset.statusFlags) &&
                      unitHasIscariotsRope(p, ruleset.catalog) &&
                      !u.flags.includes("iscariots_rope_unsummoned")
                  );
                })
                .map(
                  (p) =>
                    `<button type="button" class="mini-btn thud-iscariot-chip" data-iscariot-unit="${escapeHtml(
                      p.id
                    )}" data-iscariot-side="${p.side}" title="Iscariot's Rope (Unsummon): between any ACTIONS, take [${escapeHtml(
                      p.code
                    )}] Out of Action (Full Recovery in Trauma Step)">🪢 Unsummon: ${escapeHtml(
                      p.code
                    )}</button>`
                )
            )
            .join("")
        : "";

    // M8B.4: Turn 2+ Secret Paths Reserve activation chips during Activation phase
    const secretPathsArriveChipsHtml =
      sc.phase === "activation" &&
      !state.activeActivation &&
      !state.pendingReaction &&
      !hasPendingInterrupt(state) &&
      state.offBoardReserves
        ? Object.entries(state.offBoardReserves)
            .filter(
              ([uid, entry]) =>
                Boolean(entry) &&
                !state.units[uid] &&
                state.turn >= entry.minTurn &&
                entry.blockedTurn !== state.turn &&
                resolveSideController(state, entry.side) === "human" &&
                (cfg.provingGround || state.activeSide === entry.side)
            )
            .map(([uid, entry]) => {
              const p = state.rosters[entry.side].profiles.find((u) => u.id === uid);
              return `<button type="button" class="mini-btn primary-mini" data-thud-sp-activate="${escapeHtml(
                uid
              )}" data-thud-sp-side="${entry.side}" title="Activate [${escapeHtml(
                p?.code ?? uid
              )}] from Secret Paths Reserve (arrive on any edge >8&quot; from enemies)">🌑 Arrive: ${escapeHtml(
                p?.code ?? uid
              )}</button>`;
            })
            .join("")
        : "";

    const activationFtToggleHtml =
      sc.phase === "activation"
        ? (() => {
            const preferredSides: Side[] = [
              state.activeSide ?? "south",
              (state.activeSide ?? "south") === "south" ? "north" : "south",
            ];
            let chosenSide: Side | null = null;
            let chosenPairsCount = 0;
            let chosenMaxPairs = 0;
            for (const s of preferredSides) {
              const profs = state.rosters[s].profiles;
              const budget = computeSideFireteamSlotBudget(
                profs,
                ruleset.catalog,
                state.rosters[s].faction ?? null,
                state
              );
              const pairIds = new Set(
                profs.map((p) => p.fireteamId).filter(Boolean)
              );
              if (budget.totalMaxPairs > 0 || pairIds.size > 0) {
                chosenSide = s;
                chosenPairsCount = pairIds.size;
                chosenMaxPairs = budget.totalMaxPairs;
                break;
              }
            }
            if (!chosenSide) return "";
            const canEdit = Boolean(
              cfg.provingGround || this.store.getRefereeOverride()
            );
            const activeExpanded = this.deployFtExpandedSide === chosenSide || Boolean(this.deployFtExpandedSide);
            return `<button type="button" id="thud-toggle-ft-linker" class="tb-btn tb-toggle-pill ${
              activeExpanded ? "active" : ""
            }" data-thud-ft-toggle="${chosenSide}" title="${
              canEdit
                ? "Inspect or edit unactivated Fireteam pairs"
                : "Inspect linked Fireteam pairs (read-only during Turn 1+)"
            }">🔗 Fireteams (${chosenPairsCount}/${chosenMaxPairs})</button>`;
          })()
        : "";

    const endTurnBtnHtml =
      sc.phase === "activation"
        ? `
          <button type="button" id="thud-end-turn" class="action-btn brass-btn compact-btn" title="${
            cfg.provingGround
              ? `Finish Turn ${state.turn} and reset activations for Turn ${state.turn + 1} (free-order Proving Ground)`
              : `Finish Turn ${state.turn} Activations and enter Morale &amp; Objective Scoring`
          }">
            ${cfg.provingGround ? `End Turn ${state.turn}` : `End Turn ${state.turn} → Morale`}
          </button>
        `
        : "";

    this.rootEl.innerHTML = `
      <div class="turn-hud-bar">
        <div class="thud-left">
          <span class="thud-scen-badge">☩ ${escapeHtml(cfg.scenarioName)}</span>
          <span class="thud-turn-pill">${
            cfg.provingGround
              ? `Turn ${state.turn}`
              : `Turn ${state.turn}/${state.maxTurns}`
          }</span>
          <span class="thud-phase-pill phase-${sc.phase}">${escapeHtml(
      phaseLabelMap[sc.phase] ?? sc.phase
    )}</span>
        </div>

        <div class="thud-score-cluster">
          <span class="thud-side-score side-south" data-hud-tip="▼ SOUTH DZ (${
            southCtrl === "ai" ? "Sparring Bot" : "Human"
          }): ${state.vp.south} ${vpUnitLabel} + ${
      state.deedsVp.south
    } Glorious Deeds VP">
            <span class="dz-owner-badge side-south">▼ SOUTH DZ</span>
            <button
              type="button"
              class="thud-ctrl-pill ${southCtrl === "ai" ? "is-ai" : ""}"
              data-thud-toggle-ctrl="south"
              data-hud-tip="South DZ Controller: ${
                southCtrl === "ai" ? "Sparring Bot" : "Human"
              } (click to switch mid-match)"
            >${southCtrl === "ai" ? "🤖 Bot" : "👤 Human"}</button>
            ${escapeHtml(state.rosters.south.name)}: <strong>${southTotalVp} VP</strong>
            ${southShaken ? `<em class="thud-shaken-tag">SHAKEN</em>` : ""}
          </span>
          <div class="thud-obj-pips" aria-label="5 Scenario Objectives">${objPipsHtml}</div>
          <span class="thud-side-score side-north" data-hud-tip="▲ NORTH DZ (${
            northCtrl === "ai" ? "Sparring Bot" : "Human"
          }): ${state.vp.north} ${vpUnitLabel} + ${
      state.deedsVp.north
    } Glorious Deeds VP">
            <span class="dz-owner-badge side-north">▲ NORTH DZ</span>
            <button
              type="button"
              class="thud-ctrl-pill ${northCtrl === "ai" ? "is-ai" : ""}"
              data-thud-toggle-ctrl="north"
              data-hud-tip="North DZ Controller: ${
                northCtrl === "ai" ? "Sparring Bot" : "Human"
              } (click to switch mid-match)"
            >${northCtrl === "ai" ? "🤖 Bot" : "👤 Human"}</button>
            ${escapeHtml(state.rosters.north.name)}: <strong>${northTotalVp} VP</strong>
            ${northShaken ? `<em class="thud-shaken-tag">SHAKEN</em>` : ""}
          </span>
        </div>

        <div class="thud-right">
          ${forcedNextChipHtml}
          ${secretPathsArriveChipsHtml}
          ${iscariotsRopeChipsHtml}
          ${activationFtToggleHtml}
          ${endTurnBtnHtml}
          ${
            activeDeeds.length > 0
              ? `
                <button
                  type="button"
                  id="thud-toggle-deeds"
                  class="tb-btn tb-toggle-pill ${
                    this.callbacks.isDeedsOverlayExpanded?.() ? "active" : ""
                  }"
                  aria-pressed="${
                    this.callbacks.isDeedsOverlayExpanded?.() ? "true" : "false"
                  }"
                  data-hud-tip="Toggle Floating Top-Left Glorious Deeds Overlay"
                >
                  🏆 Deeds (${claimedCount}/${activeDeeds.length})
                </button>
              `
              : ""
          }
          <button
            type="button"
            id="thud-open-setup"
            class="mini-btn${this.setupConfirmArmed ? " is-confirm-armed" : ""}"
            aria-pressed="${this.setupConfirmArmed ? "true" : "false"}"
            data-hud-tip="${
              this.setupConfirmArmed
                ? "Click again within 4s to reset this match into Pre-Game Terrain Review (Esc to cancel)"
                : "Open Match Setup & Map Generator"
            }"
          >
            ${this.setupConfirmArmed ? "Confirm New Match Setup?" : "⚙"}
          </button>
          <button
            type="button"
            id="thud-exit-sandbox"
            class="mini-btn"
            data-hud-tip="Exit structured Match Mode and continue on this board in free Sandbox (Ctrl+Z undoable)"
          >
            ✕
          </button>
        </div>
      </div>
      ${this.renderSecretIntelRowHtml()}
      ${this.renderPhaseDrawerHtml()}
    `;

    this.bindEvents();

    const layoutSig = `${sc.phase}:${sc.deployment?.wave ?? ""}`;
    if (layoutSig !== this.lastLayoutSignature) {
      this.lastLayoutSignature = layoutSig;
      this.callbacks.onLayoutChanged?.();
    }
  }

  private bindEvents(): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;
    if (!cfg || !sc) return;
    const descriptor = getScenarioDescriptor(cfg.scenarioId);

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-secret-paths]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.thudSecretPaths ?? "";
          const side = btn.dataset.thudSpSide as Side | undefined;
          if (!uid || (side !== "south" && side !== "north")) return;
          this.store.clearCanvasPickMode();
          const res = applyMatchAction(
            this.store.getState(),
            { type: "toggle_secret_paths_reserve", side, unitId: uid, inReserve: true },
            this.store.getRuleset()
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(res.summary, "info");
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-sp-activate]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.thudSpActivate ?? "";
          const side = btn.dataset.thudSpSide as Side | undefined;
          if (!uid || (side !== "south" && side !== "north")) return;
          const res = applyMatchAction(
            this.store.getState(),
            { type: "start_activation", side, unitId: uid },
            this.store.getRuleset()
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(res.summary, "info");
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-iscariot-unit]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.iscariotUnit ?? "";
          const side = btn.dataset.iscariotSide as Side | undefined;
          if (!uid || (side !== "south" && side !== "north")) return;
          const res = applyMatchAction(
            this.store.getState(),
            { type: "use_iscariots_rope", side, unitId: uid },
            this.store.getRuleset()
          );
          if (!res.ok) {
            this.callbacks.onToast(res.reason, "error");
            return;
          }
          this.store.replaceMatchState(res.state);
          this.callbacks.onToast(res.summary, "info");
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-toggle-deeds")
      ?.addEventListener("click", () => {
        this.callbacks.onToggleDeedsOverlay?.();
        this.syncDeedsChipState();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-open-setup")
      ?.addEventListener("click", () => {
        const curPhase = this.store.getState().scenarioState?.phase ?? null;
        if (!curPhase || curPhase === "terrain_review") {
          this.disarmMatchSetupConfirm();
          this.callbacks.onOpenMatchSetup();
          return;
        }
        if (!this.setupConfirmArmed) {
          this.armMatchSetupConfirm();
          return;
        }
        this.disarmMatchSetupConfirm();
        this.callbacks.onOpenMatchSetup();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-new-match")
      ?.addEventListener("click", () => this.callbacks.onOpenMatchSetup());

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-exit-sandbox")
      ?.addEventListener("click", () => {
        this.store.clearCanvasPickMode();
        this.store.applyMatchStateMutation((draft) => {
          draft.matchConfig = null;
          draft.scenarioState = null;
          for (const piece of draft.terrain) {
            piece.locked = false;
          }
        });
        this.callbacks.onToast(
          "Exited Scenario Match Mode — board unlocked for free Sandbox play (Ctrl+Z to undo).",
          "info"
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-end-turn")
      ?.addEventListener("click", () => this.triggerEndTurnToMorale());

    // Quick mid-match Human <-> Sparring Bot controller toggles
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-toggle-ctrl]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.thudToggleCtrl as Side;
          if (side !== "south" && side !== "north") return;
          const cur = getSideController(this.store.getState(), side);
          const next = cur === "ai" ? "human" : "ai";
          this.store.setSideController(side, next);
          this.callbacks.onToast(
            `${state.rosters[side].name} switched to ${
              next === "ai" ? "🤖 Sparring Bot" : "👤 Human Control"
            }.`,
            "info"
          );
        });
      });

    // Terrain Review
    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-open-spawner")
      ?.addEventListener("click", () => {
        if (this.callbacks.onOpenSpawner) {
          this.callbacks.onOpenSpawner();
          return;
        }
        const dockRoot =
          this.rootEl.closest("#spawner-drawer") ??
          this.container.parentElement?.parentElement ??
          null;
        dockRoot
          ?.querySelector<HTMLButtonElement>("#left-tab-spawner")
          ?.click();
      });

    this.rootEl
      .querySelector<HTMLInputElement>("#thud-ter-edited")
      ?.addEventListener("change", (e) => {
        const nextChecked = (e.target as HTMLInputElement).checked;
        this.terrainEditedFlag = nextChecked;
        const nextSymmetry: MatchSymmetryMode = nextChecked
          ? "asymmetric"
          : "rotational_180";

        if (!this.hasManualTerrainEditSinceGen) {
          const gen = generateVerifiedBattlefield({
            board: state.board,
            archetype: cfg.archetype,
            symmetry: nextSymmetry,
            seed: cfg.seed,
            anchorClaimNoMansLandObjectives: true,
            ruleset,
          });
          this.isInternalTerrainRegen = true;
          try {
            this.store.applyMatchStateMutation((draft) => {
              if (draft.matchConfig) {
                draft.matchConfig.symmetry = gen.symmetry;
                draft.matchConfig.terrainEditedManually = false;
                draft.matchConfig.terrainBuilderSide = this.terrainBuilderSide;
              }
              draft.terrain = gen.terrain.map((t) => ({
                ...t,
                locked: Boolean(
                  t.objectiveId || t.tags.includes("indestructible")
                ),
              }));
              draft.deploymentZones = gen.deploymentZones;
              draft.scenarioMarkers = gen.scenarioMarkers;
            });
          } finally {
            this.isInternalTerrainRegen = false;
          }
          this.callbacks.onToast(
            `Switched battlefield to ${
              nextChecked ? "Asymmetric Organic" : "180° Rotational Symmetry"
            } (Seed ${gen.seed}).`,
            "info"
          );
          return;
        }

        this.isInternalConfigSync = true;
        try {
          this.store.applyMatchStateMutation((draft) => {
            if (draft.matchConfig) {
              draft.matchConfig.symmetry = nextSymmetry;
              draft.matchConfig.terrainEditedManually = nextChecked;
              draft.matchConfig.terrainBuilderSide = this.terrainBuilderSide;
            }
          });
        } finally {
          this.isInternalConfigSync = false;
        }
      });

    this.rootEl
      .querySelector<HTMLSelectElement>("#thud-ter-builder")
      ?.addEventListener("change", (e) => {
        this.terrainBuilderSide = (e.target as HTMLSelectElement).value as Side;
        this.isInternalConfigSync = true;
        try {
          this.store.applyMatchStateMutation((draft) => {
            if (draft.matchConfig) {
              draft.matchConfig.terrainBuilderSide = this.terrainBuilderSide;
            }
          });
        } finally {
          this.isInternalConfigSync = false;
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-reroll-map")
      ?.addEventListener("click", () => {
        const nextSeed = ((cfg.seed + 137) % 99991) + 1;
        const targetSymmetry: MatchSymmetryMode = this.terrainEditedFlag
          ? "asymmetric"
          : "rotational_180";
        const gen = generateVerifiedBattlefield({
          board: state.board,
          archetype: cfg.archetype,
          symmetry: targetSymmetry,
          seed: nextSeed,
          anchorClaimNoMansLandObjectives: true,
          ruleset,
        });
        this.isInternalTerrainRegen = true;
        try {
          this.callbacks.onMapRerolled?.();
          this.store.applyMatchStateMutation((draft) => {
            if (draft.matchConfig) {
              draft.matchConfig.seed = gen.seed;
              draft.matchConfig.symmetry = gen.symmetry;
              draft.matchConfig.terrainEditedManually = false;
              draft.matchConfig.terrainBuilderSide = this.terrainBuilderSide;
            }
            draft.terrain = gen.terrain.map((t) => ({
              ...t,
              locked: Boolean(
                t.objectiveId || t.tags.includes("indestructible")
              ),
            }));
            draft.deploymentZones = gen.deploymentZones;
            draft.scenarioMarkers = gen.scenarioMarkers;
          });
        } finally {
          this.isInternalTerrainRegen = false;
        }
        this.callbacks.onToast(
          `Rerolled ${
            targetSymmetry === "asymmetric" ? "asymmetric " : ""
          }battlefield (Seed ${gen.seed}).`,
          "info"
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-lock-terrain")
      ?.addEventListener("click", () => {
        this.store.applyMatchStateMutation((draft) => {
          lockTerrainAndBeginDzRollOff(draft, {
            editedManually: this.terrainEditedFlag,
            builderSide: this.terrainBuilderSide,
          });
          draft.actionLog = [
            ...(draft.actionLog ?? []),
            {
              type: "lock_terrain",
              side: this.terrainBuilderSide,
              editedManually: this.terrainEditedFlag,
            },
          ];
        });
      });

    // DZ Roll-off & Pre-deploy Wretched Sacrifices
    this.rootEl
      .querySelectorAll<HTMLInputElement>("[data-thud-sac]")
      .forEach((chk) => {
        const uid = chk.dataset.thudSac;
        chk.closest("label")?.addEventListener("pointerenter", () => {
          if (uid) this.store.selectUnit(uid, { preservePickMode: true });
        });
        chk.addEventListener("change", () => {
          if (!uid) return;
          this.store.selectUnit(uid, {
            forceFocus: true,
            preservePickMode: true,
          });
          if (chk.checked) this.stagedSacrificeIds.add(uid);
          else this.stagedSacrificeIds.delete(uid);
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-dz-swap")
      ?.addEventListener("click", () => {
        this.store.applyMatchStateMutation((draft) => {
          if (draft.scenarioState?.phase !== "deployment_rolloff") return;
          const chooserBefore =
            draft.scenarioState.dzRollOff?.chooserSide ?? "south";
          swapDeploymentZoneSides(draft, ruleset, descriptor);
          draft.actionLog = [
            ...(draft.actionLog ?? []),
            {
              type: "swap_dz_sides",
              side: chooserBefore,
            },
          ];
        });
        const after = this.store.getState();
        this.callbacks.onToast(
          `Swapped DZs — ▼ SOUTH: ${after.rosters.south.name} • ▲ NORTH: ${after.rosters.north.name}.`,
          "info"
        );
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-dz-confirm")
      ?.addEventListener("click", () => {
        const sacrifices = [...this.stagedSacrificeIds];
        this.stagedSacrificeIds.clear();
        this.store.applyMatchStateMutation((draft) => {
          const chooser = draft.scenarioState?.dzRollOff?.chooserSide ?? "south";
          resolveDzChoiceAndStartDeployment(draft, ruleset, descriptor, {
            swapSides: false,
            sacrificedUnitIds: sacrifices,
          });
          draft.actionLog = [
            ...(draft.actionLog ?? []),
            {
              type: "resolve_dz_choice",
              side: chooser,
              swapSides: false,
              ...(sacrifices.length > 0 ? { sacrificedUnitIds: sacrifices } : {}),
            },
          ];
        });
      });

    // Pre-Deploy Markers (Supply Caches)
    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-arm-predeploy-marker")
      ?.addEventListener("click", () => {
        const pdm = this.store.getState().scenarioState?.preDeployMarkers;
        if (!pdm) return;
        const cur = this.store.getCanvasPickMode();
        if (cur?.kind === "place_scenario_marker") {
          this.store.clearCanvasPickMode();
          return;
        }
        this.store.setCanvasPickMode({
          kind: "place_scenario_marker",
          side: pdm.nextSide,
          label: `${pdm.markerKindLabel} ${pdm.placedCount + 1}`,
          radiusInches: SUPPLY_RAID_CACHE_RADIUS_INCHES,
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-autoplace-markers")
      ?.addEventListener("click", () => {
        let err: string | null = null;
        let placedCount = 0;
        this.store.clearCanvasPickMode();
        this.store.applyMatchStateMutation((draft) => {
          const side = draft.scenarioState?.preDeployMarkers?.nextSide ?? "south";
          const res = autoPlaceRemainingPreDeployMarkers(draft, ruleset, descriptor);
          if (!res.ok) {
            err = res.reason;
            return;
          }
          placedCount = res.placedMarkerIds.length;
          draft.actionLog = [
            ...(draft.actionLog ?? []),
            {
              type: "auto_place_scenario_markers",
              side,
            } as SerializedMatchAction,
          ];
        });
        if (err) this.callbacks.onToast(err, "error");
        else {
          this.callbacks.onToast(
            `Auto-placed ${placedCount} Supply Cache(s) — Deployment Phase started!`,
            "success"
          );
        }
      });

    // Manual Queue-to-Reinforcements button during capped deployment
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-queue-reinf]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.thudQueueReinf;
          const side = this.store.getState().scenarioState?.deployment?.nextSide;
          if (!uid || !side) return;
          let err: string | null = null;
          this.store.clearCanvasPickMode();
          this.store.applyMatchStateMutation((draft) => {
            const res = queueUnitToReinforcements(
              draft,
              ruleset,
              descriptor,
              side,
              uid
            );
            if (!res.ok) {
              err = res.reason;
              return;
            }
            draft.actionLog = [
              ...(draft.actionLog ?? []),
              {
                type: "queue_reinforcement",
                side,
                unitId: uid,
              } as SerializedMatchAction,
            ];
          });
          if (err) this.callbacks.onToast(err, "error");
          else {
            const prof = this.store.findUnitProfile(uid);
            this.callbacks.onToast(
              `Queued [${prof?.code ?? uid}] into Turn-Start Reinforcements.`,
              "info"
            );
          }
        });
      });

    // Turn-Start Reinforcements Controls
    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-reinf-confirm")
      ?.addEventListener("click", () => {
        this.confirmStagedReinforcement();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-reinf-cancel")
      ?.addEventListener("click", () => {
        this.cancelStagedReinforcement();
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-arm-reinf]")
      .forEach((btn) => {
        const uid = btn.dataset.thudArmReinf;
        if (!uid) return;
        btn.addEventListener("click", () => {
          const prof = this.store.findUnitProfile(uid);
          if (!prof) return;
          this.stagedReinforcement = null;
          const cur = this.store.getCanvasPickMode();
          if (cur?.kind === "deploy_reinforcement" && cur.unitId === uid) {
            this.store.clearCanvasPickMode();
            this.callbacks.onStagedReinforcementChanged?.();
            return;
          }
          this.store.setCanvasPickMode({
            kind: "deploy_reinforcement",
            unitId: uid,
            side: prof.side,
          });
          this.callbacks.onStagedReinforcementChanged?.();
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-reinf-place-one")
      ?.addEventListener("click", () => {
        if (this.hasStagedReinforcement()) {
          this.confirmStagedReinforcement();
          return;
        }
        const st = this.store.getState();
        const tsr = st.scenarioState?.turnStartReinforcements;
        if (!tsr) return;
        const cur = this.store.getCanvasPickMode();
        const placeable = listPlaceableReinforcementUnitsForSide(
          st,
          ruleset,
          descriptor,
          tsr.nextSide
        );
        const targetUnit =
          (cur?.kind === "deploy_reinforcement"
            ? placeable.find((u) => u.id === cur.unitId)
            : undefined) ?? placeable[0];
        if (!targetUnit) return;
        const spot = findLegalReinforcementSpot(st, ruleset, descriptor, targetUnit);
        if (!spot) {
          this.callbacks.onToast(
            `No legal DZ edge spot >8" from enemies for [${targetUnit.code}].`,
            "error"
          );
          return;
        }
        this.commitReinforcementDeployment(targetUnit.id, spot);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-reinf-auto-all")
      ?.addEventListener("click", () => {
        this.store.clearCanvasPickMode();
        let placedCount = 0;
        this.store.applyMatchStateMutation((draft) => {
          const side =
            draft.scenarioState?.turnStartReinforcements?.nextSide ?? "south";
          const placed = autoDeployTurnReinforcements(draft, ruleset, descriptor);
          placedCount = placed.length;
          draft.actionLog = [
            ...(draft.actionLog ?? []),
            {
              type: "auto_deploy_reinforcements",
              side,
            } as SerializedMatchAction,
          ];
        });
        this.callbacks.onToast(
          `Deployed ${placedCount} Turn ${state.turn} Reinforcement(s).`,
          "success"
        );
      });

    // Deployment & Activation-phase Fireteam Linker
    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-toggle-ft-linker")
      ?.addEventListener("click", (e) => {
        this.clearPartnerHighlightIfOwned();
        const s = (e.currentTarget as HTMLButtonElement).dataset.thudFtToggle as Side | undefined;
        if (!s) return;
        this.deployFtExpandedSide = this.deployFtExpandedSide ? null : s;
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("[data-thud-ft-switch-side]")
      ?.addEventListener("click", (e) => {
        this.clearPartnerHighlightIfOwned();
        const s = (e.currentTarget as HTMLButtonElement).dataset.thudFtSwitchSide as Side | undefined;
        if (!s) return;
        this.deployFtExpandedSide = s;
        this.render();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("[data-thud-ft-close]")
      ?.addEventListener("click", () => {
        this.clearPartnerHighlightIfOwned();
        this.deployFtExpandedSide = null;
        this.render();
      });

    this.rootEl
      .querySelectorAll<HTMLElement>(
        "[data-thud-ft-linker] .pgs-ft-pair-row[data-ft-unit-a][data-ft-unit-b]"
      )
      .forEach((row) => {
        const unitA = row.dataset.ftUnitA ?? "";
        const unitB = row.dataset.ftUnitB ?? "";
        if (!unitA || !unitB) return;
        const enter = (): void => {
          const units = this.store.getState().units;
          if (units[unitB]) {
            this.partnerHighlightActive = true;
            this.callbacks.onHoverPartnerUnit?.(unitB, units[unitA] ? unitA : null);
          } else if (units[unitA]) {
            this.partnerHighlightActive = true;
            this.callbacks.onHoverPartnerUnit?.(unitA, null);
          }
        };
        const leave = (): void => {
          this.clearPartnerHighlightIfOwned();
        };
        row.addEventListener("pointerenter", enter);
        row.addEventListener("pointerleave", leave);
        row.addEventListener("focus", enter);
        row.addEventListener("blur", leave);
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-ft-unpair]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.clearPartnerHighlightIfOwned();
          const ftId = btn.dataset.thudFtUnpair;
          const depSide =
            (btn.dataset.thudFtSide as Side | undefined) ??
            this.deployFtExpandedSide ??
            this.store.getState().scenarioState?.deployment?.nextSide;
          if (!ftId || !depSide) return;
          const st = this.store.getState();
          const remaining = new Map<string, { unitAId: string; unitBId: string; kind: string }>();
          for (const p of st.rosters[depSide].profiles) {
            if (!p.fireteamId || p.fireteamId === ftId || !p.fireteamPartnerId) continue;
            if (remaining.has(p.fireteamId)) continue;
            remaining.set(p.fireteamId, {
              unitAId: p.id,
              unitBId: p.fireteamPartnerId,
              kind: p.fireteamKind ?? "warband",
            });
          }
          const nextPairs = [...remaining.values()].map((pr, idx) => ({
            fireteamId: `ft_${idx + 1}`,
            unitAId: pr.unitAId,
            unitBId: pr.unitBId,
            fireteamKind: pr.kind,
          }));
          this.store.setSideFireteamPairings(depSide, nextPairs);
          this.callbacks.onToast("Unpaired Fireteam.", "info");
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-ft-pair-btn")
      ?.addEventListener("click", (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        const depSide =
          (btn.dataset.thudFtSide as Side | undefined) ??
          this.deployFtExpandedSide ??
          this.store.getState().scenarioState?.deployment?.nextSide;
        if (!depSide) return;
        const selA = this.rootEl.querySelector<HTMLSelectElement>("#thud-ft-a");
        const selB = this.rootEl.querySelector<HTMLSelectElement>("#thud-ft-b");
        const unitAId = selA?.value ?? "";
        const unitBId = selB?.value ?? "";
        if (!unitAId || !unitBId || unitAId === unitBId) {
          this.callbacks.onToast("Select 2 distinct models to pair.", "error");
          return;
        }
        const st = this.store.getState();
        const profiles = st.rosters[depSide].profiles;
        const factionId = st.rosters[depSide].faction ?? null;
        const pA = profiles.find((p) => p.id === unitAId);
        const pB = profiles.find((p) => p.id === unitBId);
        if (!pA || !pB) return;
        const elig = evaluatePairEligibility(pA, pB, ruleset.catalog, factionId, st);
        if (!elig.eligible || !elig.kind) {
          this.callbacks.onToast(elig.reason ?? "Models cannot form a Fireteam.", "error");
          return;
        }
        const existingMap = new Map<string, { fireteamId: string; unitAId: string; unitBId: string; kind: string }>();
        for (const p of profiles) {
          if (!p.fireteamId || !p.fireteamPartnerId || existingMap.has(p.fireteamId)) continue;
          existingMap.set(p.fireteamId, {
            fireteamId: p.fireteamId,
            unitAId: p.id,
            unitBId: p.fireteamPartnerId,
            kind: p.fireteamKind ?? "warband",
          });
        }
        const candidatePairs = [
          ...[...existingMap.values()].map((e) => ({
            fireteamId: e.fireteamId,
            unitAId: e.unitAId,
            unitBId: e.unitBId,
            kind: e.kind as import("../rulesets/v1_0").FireteamPairKind,
          })),
          {
            fireteamId: `ft_${existingMap.size + 1}`,
            unitAId,
            unitBId,
            kind: elig.kind,
          },
        ];
        const trialProfiles: UnitProfile[] = profiles.map((p) => ({
          ...p,
          fireteamId: undefined,
          fireteamPartnerId: undefined,
          fireteamKind: undefined,
        }));
        for (const pr of candidatePairs) {
          const tA = trialProfiles.find((p) => p.id === pr.unitAId);
          const tB = trialProfiles.find((p) => p.id === pr.unitBId);
          if (tA && tB) {
            tA.fireteamId = pr.fireteamId;
            tA.fireteamPartnerId = tB.id;
            tA.fireteamKind = pr.kind;
            tB.fireteamId = pr.fireteamId;
            tB.fireteamPartnerId = tA.id;
            tB.fireteamKind = pr.kind;
          }
        }
        const validation = validateSideFireteamPairings(
          trialProfiles,
          ruleset.catalog,
          factionId
        );
        if (!validation.valid) {
          this.callbacks.onToast(validation.violations[0] ?? "Fireteam cap reached.", "error");
          return;
        }
        this.store.setSideFireteamPairings(
          depSide,
          candidatePairs.map((pr, idx) => ({
            fireteamId: `ft_${idx + 1}`,
            unitAId: pr.unitAId,
            unitBId: pr.unitBId,
            fireteamKind: pr.kind,
          }))
        );
        this.callbacks.onToast(`Linked [${pA.code}] + [${pB.code}] (${formatFireteamPairKindLabel(elig.kind, factionId)}).`, "success");
      });

    // Deployment Bench
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-arm-deploy]")
      .forEach((btn) => {
        const uid = btn.dataset.thudArmDeploy;
        if (!uid) return;
        btn.addEventListener("pointerenter", () => {
          this.store.setHoveredDeployUnitId(uid);
        });
        btn.addEventListener("pointerleave", () => {
          if (this.store.getHoveredDeployUnitId() === uid) {
            this.store.setHoveredDeployUnitId(null);
          }
        });
        btn.addEventListener("click", () => {
          if (!sc.deployment) return;
          const prof = this.store.findUnitProfile(uid);
          if (!prof) return;
          this.store.selectUnit(uid, {
            forceFocus: true,
            preservePickMode: true,
          });
          const cur = this.store.getCanvasPickMode();
          if (cur?.kind === "deploy_unit" && cur.unitId === uid) {
            this.store.clearCanvasPickMode();
            return;
          }
          const cls = descriptor.classifyDeploymentUnit(state, ruleset, prof);
          this.store.setCanvasPickMode({
            kind: "deploy_unit",
            unitId: uid,
            side: prof.side,
            allowInfiltrateBand: cls.isInfiltrator,
          });
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-autodeploy-bot")
      ?.addEventListener("click", () => {
        this.callbacks.onAutoDeployBot?.();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-place-one")
      ?.addEventListener("click", () => {
        const cur = this.store.getCanvasPickMode();
        const targetId = cur?.kind === "deploy_unit" ? cur.unitId : undefined;
        this.placeSingleNextBenchUnit(targetId);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-autodeploy-all")
      ?.addEventListener("click", () => {
        const res = autoDeployRemainingMatchUnits(this.store);
        if (!res.ok) {
          this.callbacks.onToast(
            res.reason ?? "Auto-Deploy Remaining could not place all models.",
            "error"
          );
          return;
        }
        const phaseTail =
          res.finalPhase === "post_deploy_secret"
            ? " — select Secret Intel before Turn 1!"
            : res.finalPhase === "activation"
            ? " — Turn 1 Activation 1!"
            : " — Turn 1 Initiative Phase!";
        this.callbacks.onToast(
          `Auto-deployed ${res.deployedCount} remaining model${
            res.deployedCount === 1 ? "" : "s"
          }${phaseTail} (Ctrl+Z to undo)`,
          "success"
        );
      });

    // Initiative Phase & Morphean Mind
    const morpheanSelectEl =
      this.rootEl.querySelector<HTMLSelectElement>("#thud-morphean-target");
    morpheanSelectEl?.addEventListener("change", (e) => {
      this.selectedMorpheanTargetId = (e.target as HTMLSelectElement).value;
      if (this.selectedMorpheanTargetId) {
        this.store.selectUnit(this.selectedMorpheanTargetId, {
          forceFocus: true,
          preservePickMode: true,
        });
      }
    });
    morpheanSelectEl?.addEventListener("focus", () => {
      if (this.selectedMorpheanTargetId) {
        this.store.selectUnit(this.selectedMorpheanTargetId, {
          preservePickMode: true,
        });
      }
    });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-morphean-chip]")
      .forEach((chip) => {
        const uid = chip.dataset.thudMorpheanChip;
        if (!uid) return;
        chip.addEventListener("pointerenter", () => {
          this.store.selectUnit(uid, { preservePickMode: true });
        });
        chip.addEventListener("click", () => {
          this.selectedMorpheanTargetId = uid;
          if (morpheanSelectEl) morpheanSelectEl.value = uid;
          this.store.selectUnit(uid, {
            forceFocus: true,
            preservePickMode: true,
          });
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-morphean-give")
      ?.addEventListener("click", () => {
        let err: string | null = null;
        this.store.applyMatchStateMutation((draft) => {
          const res = applyMorpheanMindDecision(draft, ruleset, {
            giveInitiative: true,
            lockedEnemyUnitId: this.selectedMorpheanTargetId,
          });
          if (!res.ok) err = res.reason;
        });
        if (err) this.callbacks.onToast(err, "error");
        else {
          const lp = this.store.findUnitProfile(this.selectedMorpheanTargetId);
          this.callbacks.onToast(
            `Morphean Mind: Transferred Initiative and locked [${
              lp?.code ?? "Enemy"
            }] out of opponent's 1st Activation!`,
            "info"
          );
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-morphean-keep")
      ?.addEventListener("click", () => {
        this.store.applyMatchStateMutation((draft) => {
          applyMorpheanMindDecision(draft, ruleset, { giveInitiative: false });
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-task]")
      .forEach((btn) => {
        const taskUnitId = btn.dataset.thudTaskUnit;
        btn.addEventListener("pointerenter", () => {
          if (taskUnitId) {
            this.store.selectUnit(taskUnitId, { preservePickMode: true });
          }
        });
        btn.addEventListener("click", () => {
          const tid = btn.dataset.thudTask;
          if (!tid) return;
          if (taskUnitId) {
            this.store.selectUnit(taskUnitId, {
              forceFocus: true,
              preservePickMode: true,
            });
          }
          this.store.applyMatchStateMutation((draft) => {
            resolveStartOfTurnTask(draft, tid);
          });
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-first-side]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const firstSide = btn.dataset.thudFirstSide as Side;
          if (firstSide !== "south" && firstSide !== "north") return;
          this.store.applyMatchStateMutation((draft) => {
            const holder = draft.scenarioState?.initiative?.winnerSide ?? firstSide;
            chooseFirstActivationSide(draft, firstSide);
            draft.actionLog = [
              ...(draft.actionLog ?? []),
              {
                type: "choose_first_activation",
                side: holder,
                firstSide,
              },
            ];
          });
          this.callbacks.onToast(
            `Turn ${state.turn} Activations started — ${state.rosters[firstSide].name} activates first!`,
            "info"
          );
        });
      });

    // Morale & End-of-Turn Objective Scoring
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-morale-order]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const firstSide = btn.dataset.thudMoraleOrder as Side;
          if (firstSide !== "south" && firstSide !== "north") return;
          this.store.applyMatchStateMutation((draft) => {
            chooseSimultaneousMoraleOrder(draft, firstSide);
          });
        });
      });

    this.rootEl
      .querySelectorAll<HTMLInputElement>("[data-thud-phys-in]")
      .forEach((inp) => {
        inp.addEventListener("input", () => {
          const side = inp.dataset.thudPhysIn as Side;
          this.manualMoraleText[side] = inp.value;
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-morale-silver]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.thudMoraleSilver as Side;
          if (side !== "south" && side !== "north") return;
          this.moraleUseSilver[side] = !this.moraleUseSilver[side];
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-thud-morale-act]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, modeStr] = (btn.dataset.thudMoraleAct ?? "").split(":");
          const side = sideStr as Side;
          if (side !== "south" && side !== "north") return;
          const manualDice =
            modeStr === "manual_dice"
              ? parseManualDiceList(this.manualMoraleText[side]) ?? []
              : undefined;

          let err: string | null = null;
          let outcomeMsg: string | null = null;
          let outcomeTone: ToastTone = "info";
          const wantsSilver =
            modeStr === "roll" && this.moraleUseSilver[side];

          this.store.applyMatchStateMutation((draft) => {
            const usedSilver = wantsSilver
              ? consumeSilverDieForSide(draft, ruleset, side)
              : false;
            const res = resolveSideMoraleCheck(draft, ruleset, descriptor, {
              side,
              mode: modeStr as Parameters<typeof resolveSideMoraleCheck>[3]["mode"],
              manualDice,
              fixedDieValues: usedSilver ? [6] : undefined,
            });
            if (!res.ok) {
              err = res.reason;
              return;
            }
            const rName = draft.rosters[side].name;
            const silverNote = usedSilver ? " [🪙 Silver 6]" : "";
            if (res.fled) {
              outcomeMsg = `${rName} routed / fled the battlefield!`;
              outcomeTone = "error";
            } else if (res.passed) {
              outcomeMsg = `${rName} passed Morale Check${
                res.rollEntry ? ` (${res.rollEntry.total}${silverNote})` : ""
              }!`;
              outcomeTone = "success";
            } else {
              outcomeMsg = `${rName} failed Morale${
                res.rollEntry ? ` (${res.rollEntry.total}${silverNote})` : ""
              } — marked SHAKEN!`;
              outcomeTone = "error";
            }
          });

          if (err) {
            this.callbacks.onToast(err, "error");
          } else if (outcomeMsg) {
            this.manualMoraleText[side] = "";
            this.moraleUseSilver[side] = false;
            this.callbacks.onToast(outcomeMsg, outcomeTone);
          }
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#thud-score-advance")
      ?.addEventListener("click", () => {
        let err: string | null = null;
        let msg = "";
          this.store.applyMatchStateMutation((draft) => {
            const prevTurn = draft.turn;
            const res = scoreTurnObjectivesAndAdvance(draft, ruleset, descriptor);
            if (!res.ok) {
              err = res.reason;
              return;
            }
            draft.actionLog = [
              ...(draft.actionLog ?? []),
              {
                type: "score_turn_objectives",
                side: draft.scenarioState?.initiative?.winnerSide ?? "south",
              },
            ];
            msg = res.gameEnded
              ? `Scored Turn ${prevTurn} Objectives (+${res.awardedVp.south}S / +${res.awardedVp.north}N VP) — Match Complete!`
              : `Scored Turn ${prevTurn} Objectives (+${res.awardedVp.south}S / +${res.awardedVp.north}N VP) — Turn ${draft.turn} Initiative!`;
          });
        if (err) this.callbacks.onToast(err, "error");
        else if (msg) this.callbacks.onToast(msg, "success");
      });
  }
}
