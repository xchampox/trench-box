import {
  clampInt,
  describeDicePool,
  formatSignedInt,
  MAX_DICE_MOD,
  MIN_DICE_MOD,
  rollDicePool,
} from "../engine/dice";
import { computeActionOdds, formatOddsPercent } from "../engine/diceOdds";
import { isUnitNonBlocking } from "../engine/geometry";
import type { EngineStore } from "../engine/state";
import type { RollLogEntry, Side, UnitProfile } from "../engine/types";
import {
  evaluateSideMoraleStatus,
  formatDiceRollBreakdown,
  unitIsPossessed,
  type SideMoraleEvaluation,
} from "../rulesets/v1_0";
import type { ToastTone } from "./rightSidebar";
import {
  createDraggablePersistedState,
  makeDraggable,
  type DraggableController,
} from "./draggable";

export interface ActivationRibbonCallbacks {
  onPanToUnit: (unitId: string) => void;
  onToast: (message: string, tone?: ToastTone) => void;
  onScenarioEndTurn?: () => void;
  onOpenLaunchpad?: () => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class ActivationRibbon {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: ActivationRibbonCallbacks;
  private rootEl: HTMLDivElement;

  private moraleOpen = false;
  private moraleTurnSeed = -1;
  private moraleDragState = createDraggablePersistedState();
  private moraleDragCtrl: DraggableController | null = null;
  private moraleDiceMod: Record<Side, number> = { south: 0, north: 0 };
  private moraleLastRoll: Record<Side, RollLogEntry | null> = {
    south: null,
    north: null,
  };
  private autoPromptDismissedTurn = -1;

  constructor(
    canvasStageContainer: HTMLElement,
    store: EngineStore,
    callbacks: ActivationRibbonCallbacks
  ) {
    this.container = canvasStageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "activation-ribbon";
    this.rootEl.className = "activation-ribbon-wrap";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Activation Ribbon & Morale Tracker");
    this.container.appendChild(this.rootEl);

    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    this.render();
    this.store.subscribe(() => this.render());
  }

  getRootEl(): HTMLDivElement {
    return this.rootEl;
  }

  setDockMount(mountEl: HTMLElement | null): void {
    const targetParent = mountEl ?? this.container;
    this.rootEl.classList.toggle("is-docked", Boolean(mountEl));
    if (this.rootEl.parentElement !== targetParent) {
      targetParent.appendChild(this.rootEl);
    }
  }

  isMoraleOpen(): boolean {
    return this.moraleOpen;
  }

  closeMoralePopover(): void {
    if (!this.moraleOpen) return;
    this.moraleOpen = false;
    this.moraleDragState = createDraggablePersistedState();
    this.autoPromptDismissedTurn = this.store.getState().turn;
    this.render();
  }

  openMoralePopover(): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    if (this.moraleTurnSeed !== state.turn) {
      this.moraleTurnSeed = state.turn;
      const sEval = evaluateSideMoraleStatus(state, ruleset, "south");
      const nEval = evaluateSideMoraleStatus(state, ruleset, "north");
      this.moraleDiceMod = {
        south: sEval.suggestedDiceMod,
        north: nEval.suggestedDiceMod,
      };
      this.moraleLastRoll = { south: null, north: null };
    }
    this.moraleOpen = true;
    this.render();
  }

  private getSidePools(side: Side): {
    ready: UnitProfile[];
    deferred: UnitProfile[];
    spent: UnitProfile[];
  } {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const ready: UnitProfile[] = [];
    const deferred: UnitProfile[] = [];
    const spent: UnitProfile[] = [];

    for (const p of state.rosters[side].profiles) {
      const u = state.units[p.id];
      if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
      if (u.flags.includes("activated")) {
        spent.push(p);
      } else if (u.flags.includes("deferred")) {
        deferred.push(p);
      } else {
        ready.push(p);
      }
    }
    return { ready, deferred, spent };
  }

  private handleNextReady(): void {
    const state = this.store.getState();
    const activeSide: Side = state.activeSide ?? "south";
    const oppSide: Side = activeSide === "south" ? "north" : "south";
    const curSelId =
      state.activeActivation?.unitId ??
      (this.store.getSelection()?.kind === "unit"
        ? this.store.getSelection()!.id
        : null);

    const pickFromSide = (side: Side): UnitProfile | null => {
      const pools = this.getSidePools(side);
      const candidates = [...pools.ready, ...pools.deferred];
      if (candidates.length === 0) return null;
      if (!curSelId) return candidates[0];
      const idx = candidates.findIndex((p) => p.id === curSelId);
      if (idx >= 0 && candidates.length > 1) {
        return candidates[(idx + 1) % candidates.length];
      }
      return candidates[0];
    };

    let chosen = pickFromSide(activeSide);
    let chosenSide = activeSide;
    if (!chosen) {
      chosen = pickFromSide(oppSide);
      chosenSide = oppSide;
    }

    if (!chosen) {
      if (state.scenarioState?.phase === "activation" && this.callbacks.onScenarioEndTurn) {
        this.callbacks.onScenarioEndTurn();
      } else {
        this.openMoralePopover();
      }
      return;
    }

    if (state.activeSide !== chosenSide) {
      this.store.setActiveSide(chosenSide);
    }
    this.store.clearCombatTargeting();
    this.store.dismissUnpinnedLoS();
    this.store.selectEntity({ kind: "unit", id: chosen.id });
    this.callbacks.onPanToUnit(chosen.id);
  }

  private renderUnitChip(
    p: UnitProfile,
    bucket: "ready" | "deferred" | "spent"
  ): string {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const u = state.units[p.id];
    if (!u) return "";

    const isSelected =
      this.store.getSelection()?.kind === "unit" &&
      this.store.getSelection()!.id === p.id;
    const isActivating = state.activeActivation?.unitId === p.id;
    const isFireteamPartner =
      state.activeActivation?.fireteamPartnerId === p.id;

    const isDown = u.flags.includes("down");
    const hasInfection = (u.markers.infection ?? 0) > 0;
    const isPossessed = unitIsPossessed(p, ruleset.catalog);

    const miniBadges: string[] = [];
    if (isDown) miniBadges.push(`<span class="rib-mini rib-down" title="Down">⬇</span>`);
    if (hasInfection) {
      miniBadges.push(
        `<span class="rib-mini rib-inf" title="Infection (${u.markers.infection})">☣</span>`
      );
    }
    if (isPossessed) {
      miniBadges.push(`<span class="rib-mini rib-pos" title="Possessed">👁</span>`);
    }

    const prefix =
      isActivating
        ? "▶ "
        : isFireteamPartner
        ? "⚡ "
        : bucket === "deferred"
        ? "⏳ "
        : bucket === "spent"
        ? "✓ "
        : "";

    const cls = [
      "rib-unit-chip",
      `rib-${p.side}`,
      `rib-${bucket}`,
      isSelected ? "selected" : "",
      isActivating ? "activating" : "",
      isDown || isPossessed ? "alert-pulse" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return `
      <button
        type="button"
        class="${cls}"
        data-rib-unit="${escapeHtml(p.id)}"
        title="${escapeHtml(`[${p.code}] ${p.name} (${bucket.toUpperCase()})`)}"
      >
        <span class="rib-code">${prefix}${escapeHtml(p.code)}</span>${miniBadges.join("")}
      </button>
    `;
  }

  private renderSideColumn(
    side: Side,
    moraleEval: SideMoraleEvaluation,
    isActiveInitiative: boolean
  ): string {
    const pools = this.getSidePools(side);
    const readyHtml = pools.ready
      .map((p) => this.renderUnitChip(p, "ready"))
      .join("");
    const deferredHtml = pools.deferred
      .map((p) => this.renderUnitChip(p, "deferred"))
      .join("");
    const spentHtml = pools.spent
      .map((p) => this.renderUnitChip(p, "spent"))
      .join("");

    const hasAnyChips =
      pools.ready.length + pools.deferred.length + pools.spent.length > 0;

    const casualtyCls = moraleEval.thresholdMet
      ? "rib-morale-pill threshold-met"
      : "rib-morale-pill";

    const shakenBtnCls = moraleEval.shaken
      ? "rib-shaken-toggle active"
      : "rib-shaken-toggle";

    const fledBadge = moraleEval.fled
      ? `<span class="rib-fled-badge" title="Warband failed Shaken Morale &amp; fled!">🏳 FLED</span>`
      : "";

    return `
      <div class="rib-side rib-side-${side} ${
      isActiveInitiative ? "initiative-active" : ""
    }">
        <div class="rib-side-head">
          <button
            type="button"
            class="rib-side-title"
            data-rib-set-side="${side}"
            title="Click to give ${escapeHtml(moraleEval.rosterName)} initiative"
          >
            ${isActiveInitiative ? "▶ " : ""}${escapeHtml(moraleEval.rosterName)}
          </button>
          <span
            class="${casualtyCls}"
            title="Casualties (Down ${moraleEval.downCount} + OoA ${
      moraleEval.ooaCount
    }) vs 50% Morale Threshold (${moraleEval.threshold} of ${
      moraleEval.totalDeployed
    })"
          >
            ☠ ${moraleEval.casualties}/${moraleEval.threshold}
          </span>
          <button
            type="button"
            class="${shakenBtnCls}"
            data-rib-toggle-shaken="${side}"
            title="${
              moraleEval.shaken
                ? "WARBAND SHAKEN: All normal Success Rolls become RISKY! (Click to toggle)"
                : "Toggle Warband Shaken status"
            }"
          >
            ${moraleEval.shaken ? "⚠ SHAKEN" : "Shaken"}
          </button>
          ${fledBadge}
        </div>
        <div class="rib-chips-row">
          ${
            hasAnyChips
              ? `${readyHtml}${
                  deferredHtml
                    ? `<span class="rib-pool-sep" title="Deferred (Entropy's Arrow)">|</span>${deferredHtml}`
                    : ""
                }${
                  spentHtml
                    ? `<span class="rib-pool-sep">|</span>${spentHtml}`
                    : ""
                }`
              : `<span class="rib-empty-side">No active units</span>`
          }
        </div>
      </div>
    `;
  }

  private renderMoraleSideCard(ev: SideMoraleEvaluation): string {
    const ruleset = this.store.getRuleset();
    const mod = this.moraleDiceMod[ev.side];
    const pool = describeDicePool("action", mod);
    const lastRoll = this.moraleLastRoll[ev.side];

    const statusTag = ev.fled
      ? `<span class="morale-tag tag-fled">🏳 ROUTED / FLED</span>`
      : ev.shaken
      ? `<span class="morale-tag tag-shaken">⚠ CURRENTLY SHAKEN</span>`
      : ev.thresholdMet
      ? `<span class="morale-tag tag-check">⚠ MORALE CHECK REQUIRED</span>`
      : `<span class="morale-tag tag-ok">✓ MORALE SECURE</span>`;

    const badgesHtml =
      ev.modifierBadges.length > 0
        ? `<div class="morale-hints">${ev.modifierBadges
            .map((b) => `<span class="assist-hint-badge">${escapeHtml(b)}</span>`)
            .join("")}</div>`
        : "";

    let rollResultHtml = "";
    if (lastRoll) {
      const passed = lastRoll.outcome !== "FAIL";
      const diceTiles = lastRoll.allDice
        .map((d) =>
          d.kept
            ? `<div class="die-tile assist-die kept${
                d.value === 6 ? " die-six" : ""
              }"><span>${d.value}</span></div>`
            : `<div class="die-tile assist-die dropped"><span>${d.value}</span></div>`
        )
        .join("");

      let followUpBtns = "";
      if (!ev.shaken) {
        if (!passed) {
          followUpBtns = `
            <div class="morale-outcome-actions">
              <button type="button" class="action-btn brass-btn compact-btn" data-morale-apply="${ev.side}:mark_shaken">
                ⚠ Mark ${escapeHtml(ev.rosterName)} SHAKEN
              </button>
              <button type="button" class="action-btn danger-btn compact-btn" data-morale-apply="${ev.side}:retreat">
                🏳 Sound the Retreat
              </button>
            </div>
          `;
        } else {
          followUpBtns = `<div class="morale-pass-note">✓ Morale Held — Warband stays steady!</div>`;
        }
      } else {
        if (passed) {
          followUpBtns = `
            <div class="morale-outcome-actions">
              <button type="button" class="action-btn primary-btn compact-btn" data-morale-apply="${ev.side}:clear_shaken">
                ✓ Recover (Clear SHAKEN)
              </button>
            </div>
          `;
        } else {
          followUpBtns = `
            <div class="morale-flee-banner">
              <strong>🏳 WARBAND FLEES!</strong> — Failed Morale while Shaken!
              <button type="button" class="action-btn danger-btn compact-btn" data-morale-apply="${ev.side}:mark_fled">
                Confirm Warband Routed
              </button>
            </div>
          `;
        }
      }

      rollResultHtml = `
        <div class="assist-roll-box">
          <div class="assist-roll-top">
            <div class="dice-tiles-row">${diceTiles}</div>
            <span class="outcome-badge ${
              passed ? "outcome-success" : "outcome-fail"
            }">${escapeHtml(lastRoll.outcomeLabel)} (${lastRoll.total})</span>
          </div>
          ${followUpBtns}
        </div>
      `;
    }

    const moraleOdds = computeActionOdds({
      rulesetDice: ruleset.dice,
      diceMod: mod,
    });
    const moralePassPct = formatOddsPercent(moraleOdds.hitProb);

    const controlsHtml =
      ev.totalDeployed > 0
        ? `
          <div class="assist-odds-row">
            <span class="assist-odds-pill is-action" data-morale-odds="${ev.side}">🎲 ${
              mod > 0 ? `+${mod}D` : `${mod}D`
            } • Pass ${moralePassPct}</span>
          </div>
          <div class="assist-mod-row">
            <span class="assist-mod-lbl">Morale 2D6 (${
              ruleset.dice.successTarget
            }+)</span>
            <div class="stepper-inline">
              <button type="button" class="step-btn" data-morale-mod="${
                ev.side
              }:-1" ${mod <= MIN_DICE_MOD ? "disabled" : ""}>−</button>
              <strong class="dice-mod-readout ${
                mod > 0 ? "mod-pos" : mod < 0 ? "mod-neg" : ""
              }">${formatSignedInt(mod)} DICE</strong>
              <button type="button" class="step-btn" data-morale-mod="${
                ev.side
              }:1" ${mod >= MAX_DICE_MOD ? "disabled" : ""}>+</button>
            </div>
            <button type="button" class="action-btn dice-roll-btn compact-btn" data-morale-roll="${
              ev.side
            }">
              🎲 Roll (${pool.poolSize}D6 • ${moralePassPct})
            </button>
          </div>
        `
        : "";

    return `
      <div class="morale-side-card morale-${ev.side}">
        <div class="morale-side-head">
          <strong>${escapeHtml(ev.rosterName)}</strong>
          ${statusTag}
        </div>
        <div class="morale-stats-line">
          Casualties: <strong>${ev.casualties}</strong> (${ev.downCount} Down + ${
      ev.ooaCount
    } OoA) • Threshold: <strong>${ev.threshold}</strong> / ${
      ev.totalDeployed
    } models
        </div>
        ${badgesHtml}
        ${controlsHtml}
        ${rollResultHtml}
      </div>
    `;
  }

  private render(): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const isScenarioMatch = Boolean(state.matchConfig && state.scenarioState);
    if (isScenarioMatch && state.scenarioState?.phase !== "activation") {
      this.moraleOpen = false;
      this.rootEl.classList.add("hidden");
      this.rootEl.innerHTML = "";
      return;
    }
    this.rootEl.classList.remove("hidden");

    const totalUnits = Object.keys(state.units).length;

    if (totalUnits === 0) {
      this.moraleOpen = false;
      const canOpenLaunchpad =
        Boolean(this.callbacks.onOpenLaunchpad) &&
        state.terrain.length === 0 &&
        !state.matchConfig;
      this.rootEl.innerHTML = `
        <div class="rib-empty-boot">
          <span class="rib-turn-pill">Turn ${state.turn} / ${state.maxTurns}</span>
          <span class="rib-boot-hint">Blank Board — Spawn or Import Warbands to track Activations &amp; Morale</span>
          ${
            canOpenLaunchpad
              ? `<button type="button" id="rib-open-launchpad" class="rib-action-btn rib-launchpad-btn" title="Open the Welcome Launchpad (Instant Clash, Import Warband, Match Setup &amp; Guided Tours)">🏠 Launchpad</button>`
              : ""
          }
        </div>
      `;
      this.rootEl
        .querySelector<HTMLButtonElement>("#rib-open-launchpad")
        ?.addEventListener("click", () => {
          this.callbacks.onOpenLaunchpad?.();
        });
      return;
    }

    const southEval = evaluateSideMoraleStatus(state, ruleset, "south");
    const northEval = evaluateSideMoraleStatus(state, ruleset, "north");
    const southPools = this.getSidePools("south");
    const northPools = this.getSidePools("north");

    const totalUnactivated =
      southPools.ready.length +
      southPools.deferred.length +
      northPools.ready.length +
      northPools.deferred.length;
    const totalActiveNonOoA =
      totalUnactivated + southPools.spent.length + northPools.spent.length;
    const allActivated =
      totalActiveNonOoA > 0 &&
      totalUnactivated === 0 &&
      !state.activeActivation;

    // Auto-open Morale & Turn Transition popover once when the last unit finishes activating (Sandbox mode only; Scenario matches use TurnHud Morale phase)
    if (
      !isScenarioMatch &&
      allActivated &&
      !this.moraleOpen &&
      this.autoPromptDismissedTurn !== state.turn
    ) {
      this.moraleTurnSeed = state.turn;
      this.moraleDiceMod = {
        south: southEval.suggestedDiceMod,
        north: northEval.suggestedDiceMod,
      };
      this.moraleLastRoll = { south: null, north: null };
      this.moraleOpen = true;
    }

    const activeSide: Side = state.activeSide ?? "south";

    const popoverHtml = this.moraleOpen
      ? `
        <div class="morale-popover" role="dialog" aria-label="Morale Phase &amp; Turn Transition">
          <div class="morale-pop-head draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <div>
                <strong>⚔ End of Turn ${state.turn} — Morale Phase &amp; Turn Transition</strong>
                <span class="rs-micro-hint">Check warbands at ≥50% casualties (rounded up) or already Shaken</span>
              </div>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset popover position">↺</button>
              <button type="button" id="rib-morale-close" class="mini-btn" title="Close">✕</button>
            </div>
          </div>
          <div class="morale-sides-grid">
            ${this.renderMoraleSideCard(southEval)}
            ${this.renderMoraleSideCard(northEval)}
          </div>
          <div class="morale-pop-foot">
            <button type="button" id="rib-morale-keep" class="action-btn ghost-btn compact-btn">
              Stay on Turn ${state.turn}
            </button>
            <button type="button" id="rib-start-next-turn" class="action-btn primary-btn compact-btn">
              ▶ Start Turn ${state.turn + 1} (Clear Activated &amp; Deferred)
            </button>
          </div>
        </div>
      `
      : "";

    this.rootEl.innerHTML = `
      <div class="activation-ribbon-bar">
        ${this.renderSideColumn("south", southEval, activeSide === "south")}

        <div class="rib-center-controls">
          <span class="rib-turn-pill" title="Current Game Turn">${
            state.matchConfig?.provingGround
              ? `T${state.turn}`
              : `T${state.turn}/${state.maxTurns}`
          }</span>
          <button
            type="button"
            id="rib-next-ready"
            class="rib-action-btn"
            title="Select &amp; pan to next Ready / Deferred unit on active side"
            ${totalUnactivated === 0 ? "disabled" : ""}
          >
            Next Ready ⏭
          </button>
          <button
            type="button"
            id="rib-end-turn"
            class="rib-action-btn ${
              allActivated ? "rib-end-pulse" : "rib-end-subtle"
            }"
            title="${
              state.matchConfig?.provingGround
                ? `Reset activation flags &amp; advance to Turn ${state.turn + 1}`
                : `Open Morale Phase &amp; Advance to Turn ${state.turn + 1}`
            }"
          >
            End Turn ${state.turn}
          </button>
        </div>

        ${this.renderSideColumn("north", northEval, activeSide === "north")}
      </div>
      ${popoverHtml}
    `;

    this.moraleDragCtrl?.destroy();
    this.moraleDragCtrl = null;
    const moralePopEl =
      this.rootEl.querySelector<HTMLElement>(".morale-popover");
    if (moralePopEl) {
      this.moraleDragCtrl = makeDraggable(moralePopEl, ".morale-pop-head", {
        persistedState: this.moraleDragState,
        paddingPx: 10,
      });
    }

    this.bindEvents();
  }

  private bindEvents(): void {
    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-rib-unit]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const uid = btn.dataset.ribUnit;
          if (!uid) return;
          this.store.clearCombatTargeting();
          this.store.dismissUnpinnedLoS();
          this.store.selectEntity(
            { kind: "unit", id: uid },
            { forceFocus: true }
          );
          this.callbacks.onPanToUnit(uid);
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-rib-set-side]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.ribSetSide as Side;
          if (side === "south" || side === "north") {
            this.store.setActiveSide(side);
          }
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-rib-toggle-shaken]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.ribToggleShaken as Side;
          if (side !== "south" && side !== "north") return;
          const cur = Boolean(this.store.getState().sideState?.[side]?.shaken);
          this.store.setSideWarbandState(side, { shaken: !cur });
          const name = this.store.getState().rosters[side].name;
          this.callbacks.onToast(
            !cur
              ? `${name} marked SHAKEN (normal Success Rolls become RISKY).`
              : `Cleared SHAKEN status on ${name}.`,
            "info"
          );
        });
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#rib-next-ready")
      ?.addEventListener("click", () => this.handleNextReady());

    this.rootEl
      .querySelector<HTMLButtonElement>("#rib-end-turn")
      ?.addEventListener("click", () => {
        const st = this.store.getState();
        if (st.matchConfig && st.scenarioState?.phase === "activation" && this.callbacks.onScenarioEndTurn) {
          this.callbacks.onScenarioEndTurn();
          return;
        }
        if (this.moraleOpen) {
          this.closeMoralePopover();
        } else {
          this.openMoralePopover();
        }
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#rib-morale-close")
      ?.addEventListener("click", () => this.closeMoralePopover());

    this.rootEl
      .querySelector<HTMLButtonElement>("#rib-morale-keep")
      ?.addEventListener("click", () => this.closeMoralePopover());

    this.rootEl
      .querySelector<HTMLButtonElement>("#rib-start-next-turn")
      ?.addEventListener("click", () => {
        this.moraleOpen = false;
        this.store.advanceTurnAndClearActivated();
        this.callbacks.onToast(
          `Started Turn ${
            this.store.getState().turn
          } — cleared Activated & Deferred flags (Ctrl+Z to undo).`,
          "success"
        );
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-morale-mod]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, deltaStr] = (btn.dataset.moraleMod ?? "").split(":");
          const side = sideStr as Side;
          if (side !== "south" && side !== "north") return;
          this.moraleDiceMod[side] = clampInt(
            this.moraleDiceMod[side] + Number(deltaStr),
            MIN_DICE_MOD,
            MAX_DICE_MOD
          );
          this.render();
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-morale-roll]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.moraleRoll as Side;
          if (side !== "south" && side !== "north") return;
          const state = this.store.getState();
          const entry = rollDicePool({
            rulesetDice: this.store.getRuleset().dice,
            mode: "action",
            diceMod: this.moraleDiceMod[side],
            turn: state.turn,
            actorLabel: `${state.rosters[side].name} (Morale Check)`,
          });
          this.moraleLastRoll[side] = entry;
          this.store.recordRoll(entry);
          const moraleFace = formatDiceRollBreakdown({
            allDice: entry.allDice,
            netDiceDiff: entry.diceMod,
            total: entry.total,
            mode: "action",
          });
          const passedMorale = entry.outcome !== "FAIL";
          this.callbacks.onToast(
            `${state.rosters[side].name} Morale Check: ${
              passedMorale ? "PASSED" : "FAILED"
            } (${moraleFace})`,
            passedMorale ? "success" : "error"
          );
        });
      });

    this.rootEl
      .querySelectorAll<HTMLButtonElement>("[data-morale-apply]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [sideStr, action] = (btn.dataset.moraleApply ?? "").split(":");
          const side = sideStr as Side;
          if (side !== "south" && side !== "north") return;
          const state = this.store.getState();
          const name = state.rosters[side].name;

          if (action === "mark_shaken") {
            this.store.setSideWarbandState(side, {
              shaken: true,
              moraleCheckedTurn: state.turn,
            });
            this.callbacks.onToast(
              `${name} is now SHAKEN — normal Success Rolls become Risky!`,
              "error"
            );
          } else if (action === "clear_shaken") {
            this.store.setSideWarbandState(side, {
              shaken: false,
              moraleCheckedTurn: state.turn,
              fled: false,
            });
            this.callbacks.onToast(
              `${name} recovered from Shaken!`,
              "success"
            );
          } else if (action === "mark_fled" || action === "retreat") {
            this.store.setSideWarbandState(side, {
              fled: true,
              moraleCheckedTurn: state.turn,
            });
            this.callbacks.onToast(
              action === "retreat"
                ? `${name} sounded the retreat!`
                : `${name} fled the battlefield!`,
              "error"
            );
          }
        });
      });
  }
}
