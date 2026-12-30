import type { ScoutIndirectThreatInfo } from "../engine/canvas/scoutGhosts";
import type { Side } from "../engine/types";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface ScoutGhostPillSnapshot {
  ghostCount: number;
  focusedCode: string | null;
  focusedSide: Side | null;
  incomingCount: number;
  indirectNoLosThreats?: readonly ScoutIndirectThreatInfo[];
}

export interface ScoutGhostPillCallbacks {
  onClear: () => void;
}

/**
 * Compact floating `#scout-ghost-pill` mounted over `#canvas-stage` (zero `MatchState` fields).
 * Hidden when `ghostCount === 0`; displays ghost count, focused unit `[CODE]`, direct LoS
 * exposure count (`⚠ Exposed: N` / `✓ Hidden`), pill-only wall-blocked No-LoS threats
 * (`• ⚡ +N No-LoS` with attacker/ability tooltip), right-click removal hint, and `✕ Clear [Esc]`.
 */
export class ScoutGhostPill {
  private rootEl: HTMLDivElement;
  private callbacks: ScoutGhostPillCallbacks;
  private lastKey = "";

  constructor(
    stageContainer: HTMLElement,
    callbacks: ScoutGhostPillCallbacks
  ) {
    this.callbacks = callbacks;
    this.rootEl = document.createElement("div");
    this.rootEl.id = "scout-ghost-pill";
    this.rootEl.className = "scout-ghost-pill hidden";
    this.rootEl.setAttribute("role", "status");
    this.rootEl.setAttribute("aria-live", "polite");
    this.rootEl.setAttribute("aria-hidden", "true");
    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    stageContainer.appendChild(this.rootEl);
  }

  getRootEl(): HTMLDivElement {
    return this.rootEl;
  }

  update(snapshot: ScoutGhostPillSnapshot): void {
    const noLosList = snapshot.indirectNoLosThreats ?? [];
    const noLosKey = noLosList
      .map(
        (t) =>
          `${t.attackerUnitId}:${t.attackerCode}:${t.actionLabel}:${Math.round(
            t.rangeInches
          )}`
      )
      .join(",");
    const key = `${snapshot.ghostCount}|${snapshot.focusedCode ?? ""}|${
      snapshot.focusedSide ?? ""
    }|${snapshot.incomingCount}|${noLosKey}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    if (snapshot.ghostCount <= 0) {
      this.rootEl.classList.add("hidden");
      this.rootEl.setAttribute("aria-hidden", "true");
      this.rootEl.innerHTML = "";
      return;
    }

    const countLabel =
      snapshot.ghostCount === 1
        ? "1 Ghost"
        : `${snapshot.ghostCount} Ghosts`;
    const focusedBadge = snapshot.focusedCode
      ? `<span class="sgp-unit-code side-${
          snapshot.focusedSide ?? "south"
        }">[${escapeHtml(snapshot.focusedCode)}]</span>`
      : "";
    const exposureBadge =
      snapshot.incomingCount > 0
        ? `<span class="sgp-exposure is-exposed" data-scout-exposure-count="${snapshot.incomingCount}">⚠ Exposed: ${snapshot.incomingCount}</span>`
        : `<span class="sgp-exposure is-hidden" data-scout-exposure-count="0">✓ Hidden</span>`;
    const noLosTooltip = noLosList
      .map(
        (t) =>
          `[${t.attackerCode}] ${t.actionLabel} (${Math.round(
            t.rangeInches
          )}")`
      )
      .join(" • ");
    const noLosBadge =
      noLosList.length > 0
        ? `<span class="sgp-nolos" data-scout-nolos-count="${
            noLosList.length
          }" title="${escapeHtml(noLosTooltip)}">• ⚡ +${
            noLosList.length
          } No-LoS</span>`
        : "";

    this.rootEl.innerHTML = `
      <span class="sgp-brand">👁 SCOUT</span>
      <span class="sgp-count">${escapeHtml(countLabel)}</span>
      ${focusedBadge}
      ${exposureBadge}
      ${noLosBadge}
      <span class="sgp-hint">Right-click ghost to remove</span>
      <button type="button" id="scout-ghost-clear-btn" class="sgp-clear-btn" title="Clear all scout ghosts (Esc)">✕ Clear [Esc]</button>
    `;

    this.rootEl
      .querySelector<HTMLButtonElement>("#scout-ghost-clear-btn")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.callbacks.onClear();
      });

    this.rootEl.classList.remove("hidden");
    this.rootEl.setAttribute("aria-hidden", "false");
  }

  hide(): void {
    this.update({
      ghostCount: 0,
      focusedCode: null,
      focusedSide: null,
      incomingCount: 0,
      indirectNoLosThreats: [],
    });
  }
}
