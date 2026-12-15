import { formatSignedInches } from "../engine/canvas";
import {
  collectMatchStateUnitLoSOccluders,
  computeLoS25D,
} from "../engine/geometry";
import { LoSSliceRenderer } from "../engine/losSlice";
import type { EngineStore } from "../engine/state";
import type { LoSStatus } from "../engine/types";
import { makeDraggable, type DraggableController } from "./draggable";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatLoSVerdictLabel(status: LoSStatus): string {
  switch (status) {
    case "CLEAR":
      return "TRUE LOS";
    case "PARTIAL":
      return "COVER";
    case "BLOCKED":
      return "BLOCKED";
  }
}

/**
 * Compact floating 2.5D Line-of-Sight HUD Card mounted inside `#canvas-stage`
 * (top-right corner below the Activation Ribbon). Appears immediately whenever
 * `store.getLoSPair()` is active—even when the Right Sidebar is collapsed—and
 * auto-hides whenever LoS is dismissed.
 */
export class LoSHudCard {
  private stageEl: HTMLElement;
  private store: EngineStore;
  private rootEl: HTMLDivElement;

  private pairEl!: HTMLDivElement;
  private verdictBadgeEl!: HTMLSpanElement;
  private pinBtn!: HTMLButtonElement;
  private swapBtn!: HTMLButtonElement;
  private closeBtn!: HTMLButtonElement;
  private metricsEl!: HTMLDivElement;
  private sliceRenderer!: LoSSliceRenderer;
  private ribbonObserver: ResizeObserver | null = null;
  private dragCtrl!: DraggableController;

  constructor(canvasStageContainer: HTMLElement, store: EngineStore) {
    this.stageEl = canvasStageContainer;
    this.store = store;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "los-hud-card";
    this.rootEl.className = "los-hud-card hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "2.5D Line of Sight Slice HUD");
    this.stageEl.appendChild(this.rootEl);

    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    this.buildDOM();
    this.dragCtrl = makeDraggable(this.rootEl, ".los-hud-head", {
      boundsEl: this.stageEl,
      paddingPx: 10,
      onReset: () => this.syncDefaultTopOffset(),
    });
    this.observeRibbonHeight();
    this.sync();
    this.store.subscribe(() => this.sync());
  }

  private buildDOM(): void {
    this.rootEl.innerHTML = `
      <div class="los-hud-head draggable-handle">
        <span class="drag-grip" aria-hidden="true">⠿</span>
        <div id="los-hud-pair" class="los-hud-pair"></div>
        <span id="los-hud-verdict" class="los-badge los-idle">IDLE</span>
        <div class="los-hud-actions">
          <button
            type="button"
            id="los-hud-pin"
            class="mini-btn los-pin-btn"
            title="Pin sightline so clicking or dragging does not auto-dismiss"
          >
            📌 Pin
          </button>
          <button
            type="button"
            id="los-hud-swap"
            class="mini-btn"
            title="Swap Observer (A) and Target (B)"
          >
            ⇄ Swap
          </button>
          <button
            type="button"
            class="mini-btn drag-reset-btn"
            data-drag-reset
            title="Reset HUD position (or double-click header)"
          >
            ↺
          </button>
          <button
            type="button"
            id="los-hud-close"
            class="mini-btn"
            title="Dismiss Sightline (Esc)"
          >
            ✕
          </button>
        </div>
      </div>

      <div id="los-hud-metrics" class="los-metrics-bar los-hud-metrics"></div>
      <div id="los-hud-slice-mount" class="los-slice-frame los-hud-slice-frame"></div>
    `;

    this.pairEl = this.rootEl.querySelector<HTMLDivElement>("#los-hud-pair")!;
    this.verdictBadgeEl =
      this.rootEl.querySelector<HTMLSpanElement>("#los-hud-verdict")!;
    this.pinBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#los-hud-pin")!;
    this.swapBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#los-hud-swap")!;
    this.closeBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#los-hud-close")!;
    this.metricsEl =
      this.rootEl.querySelector<HTMLDivElement>("#los-hud-metrics")!;
    const sliceMount = this.rootEl.querySelector<HTMLDivElement>(
      "#los-hud-slice-mount"
    )!;
    this.sliceRenderer = new LoSSliceRenderer(sliceMount, 146);

    this.pinBtn.addEventListener("click", () => {
      this.store.toggleLoSPinned();
    });
    this.swapBtn.addEventListener("click", () => {
      this.store.swapLoSPair();
    });
    this.closeBtn.addEventListener("click", () => {
      this.store.clearLoSPair();
    });
  }

  private syncDefaultTopOffset(): void {
    if (this.dragCtrl?.isCustomPositioned()) return;
    const ribbonEl =
      this.stageEl.querySelector<HTMLElement>("#activation-ribbon");
    if (!ribbonEl) return;
    const barEl = ribbonEl.querySelector<HTMLElement>(
      ".activation-ribbon-bar, .rib-empty-boot"
    );
    const h = barEl ? barEl.offsetHeight : ribbonEl.offsetHeight;
    this.rootEl.style.top = `${Math.max(42, Math.ceil(h) + 16)}px`;
  }

  private observeRibbonHeight(): void {
    this.syncDefaultTopOffset();
    const ribbonEl =
      this.stageEl.querySelector<HTMLElement>("#activation-ribbon");
    if (ribbonEl && typeof ResizeObserver !== "undefined") {
      this.ribbonObserver = new ResizeObserver(() =>
        this.syncDefaultTopOffset()
      );
      this.ribbonObserver.observe(ribbonEl);
    }
  }

  private sync(): void {
    const pair = this.store.getLoSPair();
    if (!pair) {
      if (!this.rootEl.classList.contains("hidden")) {
        this.rootEl.classList.add("hidden");
        this.sliceRenderer.render(null);
      }
      return;
    }

    const state = this.store.getState();
    const obsProfile = this.store.findUnitProfile(pair.observerId);
    const obsState = state.units[pair.observerId];
    const tgtProfile = this.store.findUnitProfile(pair.targetId);
    const tgtState = state.units[pair.targetId];

    if (!obsProfile || !obsState || !tgtProfile || !tgtState) {
      this.rootEl.classList.add("hidden");
      this.sliceRenderer.render(null);
      return;
    }

    // Re-check ribbon height before unhiding in case roster rows wrapped (unless user dragged to custom spot)
    if (!this.dragCtrl.isCustomPositioned()) {
      this.syncDefaultTopOffset();
    }

    this.rootEl.classList.remove("hidden");
    this.dragCtrl.clampIntoBounds();

    const pinned = this.store.getLoSPinned();
    this.pinBtn.classList.toggle("active", pinned);
    this.pinBtn.textContent = pinned ? "📌 Pinned" : "📌 Pin";

    const los = computeLoS25D({
      observerProfile: obsProfile,
      observerState: obsState,
      targetProfile: tgtProfile,
      targetState: tgtState,
      terrain: state.terrain,
      statusFlags: this.store.getRuleset().statusFlags,
      unitOccluders: collectMatchStateUnitLoSOccluders(
        state,
        this.store.getRuleset().statusFlags,
        [obsProfile.id, tgtProfile.id]
      ),
    });

    const statusClass =
      los.status === "CLEAR"
        ? "los-clear"
        : los.status === "PARTIAL"
        ? "los-partial"
        : "los-blocked";
    this.verdictBadgeEl.className = `los-badge ${statusClass}`;
    this.verdictBadgeEl.textContent = formatLoSVerdictLabel(los.status);

    const pairTooltip = `Observer: [${obsProfile.code}] ${obsProfile.name} → Target: [${tgtProfile.code}] ${tgtProfile.name}`;
    this.pairEl.title = pairTooltip;
    this.pairEl.innerHTML = `
      <span class="los-hud-unit side-${obsProfile.side}">[${escapeHtml(
      obsProfile.code
    )}]</span>
      <span class="los-hud-arrow">→</span>
      <span class="los-hud-unit side-${tgtProfile.side}">[${escapeHtml(
      tgtProfile.code
    )}]</span>
    `;

    this.metricsEl.innerHTML = `
      <div><span>2D Gap</span><strong>${los.horizGap.toFixed(2)}"</strong></div>
      <div><span>3D Gap</span><strong>${los.gap3D.toFixed(2)}"</strong></div>
      <div class="los-span-col">
        <span>Eye → Target Z</span>
        <strong>${formatSignedInches(los.eyeZ)} → [${formatSignedInches(
      los.z2
    )}..${formatSignedInches(los.z2 + los.h2)}]</strong>
      </div>
    `;

    this.sliceRenderer.render(los, obsProfile, tgtProfile);
  }
}
