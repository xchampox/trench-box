import type { EngineStore } from "../../engine/state";
import { formatToastActionOutcome } from "../../rulesets/v1_0";
import {
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
} from "../rightSidebar";
import { escapeHtml, type CombatPanelCallbacks } from "./types";

export interface HudCombatLogState {
  expanded: boolean;
}

export function renderHudCombatLog(ctx: {
  hudLogEl: HTMLDivElement;
  hudLogState: HudCombatLogState;
  store: EngineStore;
  callbacks: CombatPanelCallbacks;
  syncHudLogClearance: () => number;
}): void {
  const { hudLogEl, hudLogState, store, callbacks, syncHudLogClearance } = ctx;
  const state = store.getState();
  const entries = state.combatLog ?? [];
  if (
    entries.length === 0 ||
    state.scenarioState?.phase === "terrain_review"
  ) {
    hudLogState.expanded = false;
    hudLogEl.classList.add("hidden");
    hudLogEl.innerHTML = "";
    return;
  }
  hudLogEl.classList.remove("hidden");
  const latest = entries[0];

  const latestBreakdown = formatCompactActionRollSummary({
    outcome: latest.actionOutcome,
    total: latest.actionTotal,
    allDice: latest.actionDice,
    poolDesc: latest.actionPoolDesc,
  });

  const listHtml = hudLogState.expanded
    ? `
        <div class="cbt-hud-list">
          ${entries
            .slice(0, 12)
            .map((e) => {
              const sub =
                e.subAttackTotal && e.subAttackTotal > 1
                  ? ` [${e.subAttackIndex}/${e.subAttackTotal}]`
                  : "";
              const actBreakdown = formatCompactActionRollSummary({
                outcome: e.actionOutcome,
                total: e.actionTotal,
                allDice: e.actionDice,
                poolDesc: e.actionPoolDesc,
              });
              const tgts =
                e.targets.length === 0
                  ? `<span class="rs-micro-hint">${escapeHtml(
                      actBreakdown || formatToastActionOutcome(e.actionOutcome, "MISS")
                    )}</span>`
                  : e.targets
                      .map((t) => {
                        const injBreakdown = formatCompactInjuryRollSummary({
                          total: t.injuryTotal,
                          allDice: t.injuryDice,
                          poolDesc: t.injuryPoolDesc,
                          flatMod: t.injuryFlatMod,
                        });
                        const injTag = injBreakdown ? ` — ${injBreakdown}` : "";
                        const ledgeTag = t.ledgeCheck
                          ? t.ledgeCheck.passed
                            ? " [Ledge Held]"
                            : ` [Fell -${(t.ledgeCheck.dropInches ?? 3).toFixed(1)}"]`
                          : "";
                        const pullTag = t.forcedPullFall
                          ? ` [Pulled Off -${t.forcedPullFall.dropInches.toFixed(
                              1
                            )}"]`
                          : "";
                        return `<span>[${escapeHtml(t.code)}] <strong>${escapeHtml(
                          t.outcomeLabel
                        )}</strong>${
                          t.bloodPlaced > 0 ? ` +${t.bloodPlaced}🩸` : ""
                        }${escapeHtml(injTag)}${escapeHtml(ledgeTag)}${escapeHtml(
                          pullTag
                        )}</span>`;
                      })
                      .join(" • ");
              return `
                <div class="cbt-hud-item">
                  <div class="cbt-hud-item-top">
                    <span>T${e.turn} <strong>${escapeHtml(
                e.attackerLabel
              )}</strong> • ${escapeHtml(e.weaponOrSpellLabel)}${escapeHtml(
                sub
              )}</span>
                    <span class="cbt-hud-out">${escapeHtml(
                      actBreakdown || formatToastActionOutcome(e.actionOutcome, "")
                    )}</span>
                  </div>
                  <div class="cbt-hud-item-sub">→ ${escapeHtml(
                    e.targetLabel
                  )}: ${tgts}</div>
                </div>
              `;
            })
            .join("")}
        </div>
      `
    : "";

  const canReplayLatest = Boolean(callbacks.canReplayLatest?.());
  const isReplaying = Boolean(callbacks.isReplayActive?.());
  const replayBtnHtml = callbacks.onReplayLatest
    ? `<button type="button" id="cbt-hud-replay" class="mini-btn cbt-hud-replay-btn${
        isReplaying ? " is-replaying" : ""
      }" ${!canReplayLatest && !isReplaying ? "disabled" : ""} title="${
        isReplaying
          ? "Stop active activation replay (Esc)"
          : "Replay latest activation at 1× speed (0 undo changes)"
      }">${isReplaying ? "⏹ Stop" : "↺ Replay"}</button>`
    : "";

  hudLogEl.innerHTML = `
      <div class="cbt-hud-pill-row">
        <span class="cbt-hud-drag-bar draggable-handle" title="Drag Combat Log (double-click to reset)">⠿</span>
        <button type="button" id="cbt-hud-toggle" class="cbt-hud-pill" title="Toggle Combat Log">
          <span>⚔ Combat Log (${entries.length}): <strong>${escapeHtml(
    latest.weaponOrSpellLabel
  )}</strong> → ${escapeHtml(
    latestBreakdown || formatToastActionOutcome(latest.actionOutcome, "OK")
  )}</span>
          <span>${hudLogState.expanded ? "▴" : "▾"}</span>
        </button>
        ${replayBtnHtml}
        <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset Combat Log position">↺</button>
      </div>
      ${listHtml}
    `;
  syncHudLogClearance();

  hudLogEl
    .querySelector<HTMLButtonElement>("#cbt-hud-toggle")
    ?.addEventListener("click", () => {
      hudLogState.expanded = !hudLogState.expanded;
      renderHudCombatLog(ctx);
    });

  hudLogEl
    .querySelector<HTMLButtonElement>("#cbt-hud-replay")
    ?.addEventListener("click", () => {
      if (callbacks.isReplayActive?.()) {
        callbacks.onStopReplay?.();
      } else {
        callbacks.onReplayLatest?.();
      }
    });
}
