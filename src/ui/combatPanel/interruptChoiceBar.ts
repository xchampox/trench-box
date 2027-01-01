import type { EngineStore } from "../../engine/state";
import type {
  EngineInterruptFrame,
  MatchState,
} from "../../engine/types";
import {
  applyMatchAction,
  getOpponentSpendableSuccessRollPools,
  getSilverDiceRemaining,
  resolveSideController,
  validateSkirmisherEvadeDestination,
} from "../../rulesets/v1_0";
import {
  escapeHtml,
  parseManualDiceCsv,
  renderDarkStepperHtml,
  type CombatPanelCallbacks,
} from "./types";

/* ============================================================================
 * Priority-0 Controller-Scoped Interrupt Bar (`M8B.1`)
 * ----------------------------------------------------------------------------
 * Acyclic leaf under `src/ui/combatPanel/` (`0` upward imports to `../combatPanel`).
 * Renders whenever `state.interruptStack` has a top frame owned by a `"human"`
 * controller (including Hotseat, Proving Grounds, and solo human defense).
 * ========================================================================== */

export interface InterruptChoiceBarState {
  frameId: string;
  blessingSpent: number;
  bloodSpent: number;
  infectionSpent: number;
  usePieceOfSilver: boolean;
  showManualDice: boolean;
  manualDiceText: string;
  stagedEvadeDest: { x: number; y: number; z: number; rot: number } | null;
}

export function createInterruptChoiceBarState(): InterruptChoiceBarState {
  return {
    frameId: "",
    blessingSpent: 0,
    bloodSpent: 0,
    infectionSpent: 0,
    usePieceOfSilver: false,
    showManualDice: false,
    manualDiceText: "",
    stagedEvadeDest: null,
  };
}

export function resetInterruptChoiceBarState(
  st: InterruptChoiceBarState,
  callbacks?: CombatPanelCallbacks
): void {
  if (st.frameId) {
    callbacks?.onHoverPartnerUnit?.(null);
  }
  st.frameId = "";
  st.blessingSpent = 0;
  st.bloodSpent = 0;
  st.infectionSpent = 0;
  st.usePieceOfSilver = false;
  st.showManualDice = false;
  st.manualDiceText = "";
  st.stagedEvadeDest = null;
}

export interface RenderPendingInterruptBarContext {
  panelEl: HTMLElement;
  store: EngineStore;
  callbacks: CombatPanelCallbacks;
  intState: InterruptChoiceBarState;
  rerender: () => void;
}

export function renderPendingInterruptBar(
  ctx: RenderPendingInterruptBarContext,
  state: MatchState,
  frame: EngineInterruptFrame
): void {
  const { panelEl, store, callbacks, intState, rerender } = ctx;
  const ruleset = store.getRuleset();

  if (intState.frameId !== frame.frameId) {
    resetInterruptChoiceBarState(intState, callbacks);
    intState.frameId = frame.frameId;
  }

  const sideLabel = frame.controllerSide === "south" ? "SOUTH" : "NORTH";
  const sideClass =
    frame.controllerSide === "south" ? "is-south" : "is-north";

  const sourceUnit = state.units[frame.sourceUnitId];
  const sourceProf =
    state.rosters.south.profiles.find((p) => p.id === frame.sourceUnitId) ??
    state.rosters.north.profiles.find((p) => p.id === frame.sourceUnitId);

  const isRepositionStage =
    frame.kind === "evade_reposition" &&
    frame.evadeSpec != null &&
    frame.evadeSpec.rolledAllowanceInches != null;
  const rolledEvadeInches = frame.evadeSpec?.rolledAllowanceInches ?? 0;

  let evadeStatusHtml = "";
  let evadeDestValid = false;
  if (isRepositionStage && intState.stagedEvadeDest) {
    const check = validateSkirmisherEvadeDestination(
      state,
      ruleset,
      frame.evadeSpec!.evadeUnitId,
      rolledEvadeInches,
      intState.stagedEvadeDest
    );
    evadeDestValid = check.ok;
    evadeStatusHtml = check.ok
      ? `<span class="cbt-int-evade-pill is-valid">✓ Evade ${check.spentInches.toFixed(
          1
        )}" → (${check.x.toFixed(1)}", ${check.y.toFixed(1)}")</span>`
      : `<span class="cbt-int-evade-pill is-invalid">⚠ ${escapeHtml(
          check.reason ?? "Illegal evade spot"
        )}</span>`;
  } else if (isRepositionStage) {
    evadeStatusHtml = `<span class="cbt-int-evade-pill">💨 Click or drag [${escapeHtml(
      sourceProf?.code ?? frame.sourceUnitId
    )}] on the board (≤${rolledEvadeInches}", >1" from enemies)</span>`;
  }

  // Optional marker / Silver 6 controls for `pre_roll_contest` (e.g. Black Grail Shield)
  let contestControlsHtml = "";
  if (frame.supportsMarkerSpend && sourceProf && sourceUnit) {
    const maxBless = Math.max(0, Math.round(sourceUnit.markers.blessing ?? 0));
    const oppSide = frame.controllerSide === "south" ? "north" : "south";
    const oppIsHuman = resolveSideController(state, oppSide) === "human";
    const oppPools = getOpponentSpendableSuccessRollPools({
      state,
      profile: sourceProf,
      uState: sourceUnit,
      catalog: ruleset.catalog,
    });
    intState.blessingSpent = Math.min(maxBless, Math.max(0, intState.blessingSpent));
    intState.bloodSpent = oppIsHuman
      ? Math.min(oppPools.bloodMax, Math.max(0, intState.bloodSpent))
      : 0;
    intState.infectionSpent = oppIsHuman
      ? Math.min(oppPools.infectionMax, Math.max(0, intState.infectionSpent))
      : 0;

    const silverRem = getSilverDiceRemaining(state, frame.controllerSide, ruleset);
    if (silverRem <= 0 && intState.usePieceOfSilver) {
      intState.usePieceOfSilver = false;
    }

    const parts: string[] = [];
    if (maxBless > 0) {
      parts.push(`
        <label class="cbt-inline-ctl" title="Spend Blessing Markers (+1D each)">
          <span>✨ Bless</span>
          ${renderDarkStepperHtml({
            id: "cbt-int-bless",
            min: 0,
            max: maxBless,
            value: intState.blessingSpent,
          })}
        </label>
      `);
    }
    if (oppIsHuman && oppPools.bloodMax > 0) {
      parts.push(`
        <label class="cbt-inline-ctl" title="Opponent Blood spend (-1D each)">
          <span>🩸 Opp Blood</span>
          ${renderDarkStepperHtml({
            id: "cbt-int-blood",
            min: 0,
            max: oppPools.bloodMax,
            value: intState.bloodSpent,
          })}
        </label>
      `);
    }
    if (oppIsHuman && oppPools.infectionMax > 0) {
      parts.push(`
        <label class="cbt-inline-ctl" title="Opponent Infection spend (-1D each)">
          <span>☣ Opp Infect</span>
          ${renderDarkStepperHtml({
            id: "cbt-int-infect",
            min: 0,
            max: oppPools.infectionMax,
            value: intState.infectionSpent,
          })}
        </label>
      `);
    }
    if (silverRem > 0) {
      parts.push(`
        <button type="button" id="cbt-int-silver-toggle" class="mini-btn cbt-silver-chip${
          intState.usePieceOfSilver ? " is-active" : ""
        }" title="Piece of Silver: substitute 1 rolled D6 with a fixed 6 (${silverRem}/3 remaining)">
          🪙 Silver 6 (${silverRem}/3)
        </button>
      `);
    }
    if (parts.length > 0) {
      contestControlsHtml = `<div class="cbt-int-contest-controls">${parts.join("")}</div>`;
    }
  }

  const optionsHtml = frame.options
    .map((opt, idx) => {
      const isConfirmEvade = isRepositionStage && opt.id === "confirm_evade";
      const disabled = Boolean(opt.disabled || (isConfirmEvade && !evadeDestValid));
      const toneCls =
        opt.tone === "primary"
          ? "primary-btn"
          : opt.tone === "danger"
          ? "danger-btn"
          : "secondary-btn";
      const primaryId =
        idx === 0 && !disabled ? ' id="cbt-interrupt-primary-btn"' : "";
      const hlAttr = opt.highlightUnitId
        ? ` data-int-hl="${escapeHtml(opt.highlightUnitId)}"`
        : "";
      const titleAttr = opt.detail
        ? ` title="${escapeHtml(opt.detail)}"`
        : "";
      return `
        <button
          type="button"${primaryId}
          class="action-btn ${toneCls} compact-btn cbt-int-opt-btn"
          data-int-option="${escapeHtml(opt.id)}"${hlAttr}${titleAttr}${
            disabled ? " disabled" : ""
          }
        >${escapeHtml(opt.label)}</button>
      `;
    })
    .join("");

  panelEl.classList.remove("hidden");
  panelEl.innerHTML = `
    <div class="cbt-head cbt-interrupt-head">
      <div class="cbt-interrupt-title-row">
        <span class="cbt-interrupt-side-badge ${sideClass}" data-interrupt-side="${frame.controllerSide}">
          🛡 ${sideLabel} REACTION
        </span>
        <strong class="cbt-interrupt-title">${escapeHtml(frame.title)}</strong>
      </div>
      <div class="cbt-interrupt-meta">
        <button type="button" id="cbt-int-manual-toggle" class="mini-btn${
          intState.showManualDice ? " primary-mini" : ""
        }" title="Optional physical dice override">🎲</button>
      </div>
    </div>
    <div class="cbt-interrupt-body">
      <div class="cbt-interrupt-summary">${escapeHtml(frame.summary)}</div>
      ${evadeStatusHtml}
      ${contestControlsHtml}
      ${
        intState.showManualDice
          ? `<div class="cbt-int-manual-row">
               <input type="text" id="cbt-int-manual-input" class="field-input compact-input" placeholder="Physical dice e.g. 5,6" value="${escapeHtml(
                 intState.manualDiceText
               )}" />
             </div>`
          : ""
      }
      <div class="cbt-interrupt-actions">${optionsHtml}</div>
    </div>
  `;

  // Bind optional contest controls
  const bindStepper = (
    id: string,
    onChange: (val: number) => void
  ): void => {
    const el = panelEl.querySelector<HTMLInputElement>(`#${id}`);
    if (!el) return;
    el.addEventListener("change", () => {
      onChange(Math.max(0, Number.parseInt(el.value, 10) || 0));
      rerender();
    });
    const wrap = el.closest("[data-stepper-wrap]");
    wrap?.querySelectorAll<HTMLButtonElement>("[data-stepper-dir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dir = Number.parseInt(btn.dataset.stepperDir ?? "0", 10);
        const min = Number.parseInt(el.min || "0", 10);
        const max = Number.parseInt(el.max || "0", 10);
        const cur = Number.parseInt(el.value || "0", 10) || 0;
        const next = Math.max(min, Math.min(max, cur + dir));
        onChange(next);
        rerender();
      });
    });
  };
  bindStepper("cbt-int-bless", (v) => {
    intState.blessingSpent = v;
  });
  bindStepper("cbt-int-blood", (v) => {
    intState.bloodSpent = v;
  });
  bindStepper("cbt-int-infect", (v) => {
    intState.infectionSpent = v;
  });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-int-silver-toggle")
    ?.addEventListener("click", () => {
      intState.usePieceOfSilver = !intState.usePieceOfSilver;
      rerender();
    });

  panelEl
    .querySelector<HTMLButtonElement>("#cbt-int-manual-toggle")
    ?.addEventListener("click", () => {
      intState.showManualDice = !intState.showManualDice;
      rerender();
    });

  panelEl
    .querySelector<HTMLInputElement>("#cbt-int-manual-input")
    ?.addEventListener("input", (e) => {
      intState.manualDiceText = (e.target as HTMLInputElement).value;
    });

  // Bind hover partner locator & click dispatch on option buttons
  panelEl
    .querySelectorAll<HTMLButtonElement>("[data-int-option]")
    .forEach((btn) => {
      const hlUnitId = btn.dataset.intHl || frame.sourceUnitId;
      btn.addEventListener("pointerenter", () => {
        callbacks.onHoverPartnerUnit?.(hlUnitId, frame.sourceUnitId);
      });
      btn.addEventListener("pointerleave", () => {
        callbacks.onHoverPartnerUnit?.(null);
      });
      btn.addEventListener("focus", () => {
        callbacks.onHoverPartnerUnit?.(hlUnitId, frame.sourceUnitId);
      });
      btn.addEventListener("blur", () => {
        callbacks.onHoverPartnerUnit?.(null);
      });
      btn.addEventListener("click", () => {
        const optId = btn.dataset.intOption ?? "";
        if (!optId) return;
        callbacks.onBeforeHumanAction?.();
        callbacks.onHoverPartnerUnit?.(null);
        const manualDice = intState.showManualDice
          ? parseManualDiceCsv(intState.manualDiceText)
          : null;
        const res = applyMatchAction(
          store.getState(),
          {
            type: "resolve_interrupt",
            side: frame.controllerSide,
            frameId: frame.frameId,
            optionId: optId,
            ...(isRepositionStage &&
            optId === "confirm_evade" &&
            intState.stagedEvadeDest
              ? { evadeDestination: { ...intState.stagedEvadeDest } }
              : {}),
            ...(frame.supportsMarkerSpend
              ? {
                  blessingSpent: intState.blessingSpent,
                  bloodSpent: intState.bloodSpent,
                  infectionSpent: intState.infectionSpent,
                  usePieceOfSilver: intState.usePieceOfSilver,
                }
              : {}),
            ...(manualDice ? { manualDice } : {}),
          },
          store.getRuleset()
        );
        if (!res.ok) {
          callbacks.onToast(res.reason, "error");
          return;
        }
        resetInterruptChoiceBarState(intState, callbacks);
        store.replaceMatchState(res.state);
        callbacks.onToast(res.summary, "info");
        callbacks.onActionResolved?.();
      });
    });
}
