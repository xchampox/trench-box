import { syncDeedsVp } from "../engine/matchLoop";
import type { EngineStore } from "../engine/state";
import { getScenarioDescriptor } from "../rulesets/v1_0";
import {
  DEFAULT_GLORIOUS_DEEDS_TOP_PX,
  measureVisibleBenchTourBarRect,
  resolveGloriousDeedsOverlayTopPx,
} from "./bottomHudClearance";
import type { ToastTone } from "./rightSidebar";

export interface GloriousDeedsOverlayCallbacks {
  onToast?: (message: string, tone?: ToastTone) => void;
  onToggleStateChanged?: (expanded: boolean) => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Floating top-left `#canvas-stage` widget for active Scenario Glorious Deeds (`0` `MatchState` fields):
 * - Auto-hides when `matchConfig == null`, `matchPhase === "terrain_review"`, or the active scenario
 *   defines `0` in-match Glorious Deeds (e.g. *XII. Great War* or Standalone Map).
 * - Defaults to expanded on new scenario match start and preserves manual expand/collapse state across
 *   store updates during that match.
 * - Preserves `.gd-overlay-list` `scrollTop` synchronously across every render/store update.
 * - Gates manual `Referee: [Claim South] [Claim North] [Clear]` buttons strictly on `store.getRefereeOverride()`.
 * - Dynamically offsets below `BenchTourBar` whenever visible and horizontally overlapping.
 */
export class GloriousDeedsOverlay {
  private container: HTMLElement;
  private store: EngineStore;
  private callbacks: GloriousDeedsOverlayCallbacks;
  private rootEl: HTMLElement;
  private toggleBtnEl: HTMLButtonElement;
  private listEl: HTMLDivElement;

  private collapsed = false;
  private wasVisibleInMatch = false;
  private lastMatchSessionKey = "";
  private savedScrollTop = 0;
  private lastAppliedTopPx = -1;
  private unsubStore: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private onWindowResize: (() => void) | null = null;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks: GloriousDeedsOverlayCallbacks = {}
  ) {
    this.container = container;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("section");
    this.rootEl.id = "glorious-deeds-overlay";
    this.rootEl.className = "glorious-deeds-overlay hidden";
    this.rootEl.setAttribute("role", "region");
    this.rootEl.setAttribute("aria-label", "Glorious Deeds Tracker");

    this.toggleBtnEl = document.createElement("button");
    this.toggleBtnEl.type = "button";
    this.toggleBtnEl.id = "gd-overlay-toggle";
    this.toggleBtnEl.className = "gd-overlay-head";
    this.toggleBtnEl.addEventListener("click", () => {
      this.toggle();
    });

    this.listEl = document.createElement("div");
    this.listEl.id = "gd-overlay-list";
    this.listEl.className = "gd-overlay-list gd-list";
    this.listEl.addEventListener("scroll", () => {
      this.savedScrollTop = this.listEl.scrollTop;
    });
    this.listEl.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement | null;
      const btn = target?.closest?.("[data-gd-deed-set]") as
        | HTMLButtonElement
        | null;
      if (!btn) return;
      this.handleRefereeDeedClick(btn.dataset.gdDeedSet ?? "");
    });

    this.rootEl.appendChild(this.toggleBtnEl);
    this.rootEl.appendChild(this.listEl);
    this.container.appendChild(this.rootEl);

    if (typeof ResizeObserver !== "undefined") {
      try {
        this.resizeObserver = new ResizeObserver(() => this.syncLayout());
        this.resizeObserver.observe(this.container);
      } catch {
        // Ignore headless observer stubs
      }
    }
    if (typeof MutationObserver !== "undefined") {
      try {
        this.mutationObserver = new MutationObserver(() => this.syncLayout());
        this.mutationObserver.observe(this.container, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style"],
        });
      } catch {
        // Ignore headless observer stubs
      }
    }
    if (
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      this.onWindowResize = () => this.syncLayout();
      window.addEventListener("resize", this.onWindowResize);
    }

    this.unsubStore = this.store.subscribe(() => this.render());
    this.render();
  }

  public isVisible(): boolean {
    return !this.rootEl.classList.contains("hidden");
  }

  public isExpanded(): boolean {
    return this.isVisible() && !this.collapsed;
  }

  public setCollapsed(collapsed: boolean): void {
    const next = Boolean(collapsed);
    if (this.collapsed === next) return;
    this.collapsed = next;
    this.render();
    this.callbacks.onToggleStateChanged?.(!this.collapsed);
  }

  public toggle(): void {
    this.setCollapsed(!this.collapsed);
  }

  public getRootElement(): HTMLElement {
    return this.rootEl;
  }

  public getListElement(): HTMLDivElement {
    return this.listEl;
  }

  public syncLayout(): number {
    if (this.rootEl.classList.contains("hidden")) {
      return DEFAULT_GLORIOUS_DEEDS_TOP_PX;
    }
    const stageRectRaw =
      typeof this.container.getBoundingClientRect === "function"
        ? this.container.getBoundingClientRect()
        : null;
    const stageRect = stageRectRaw
      ? {
          left: stageRectRaw.left,
          top: stageRectRaw.top,
          width: stageRectRaw.width || 1000,
          height: stageRectRaw.height || 700,
        }
      : { left: 0, top: 0, width: 1000, height: 700 };
    const ownRect =
      typeof this.rootEl.getBoundingClientRect === "function"
        ? this.rootEl.getBoundingClientRect()
        : null;
    const benchBarRect = measureVisibleBenchTourBarRect(this.container);
    const resolved = resolveGloriousDeedsOverlayTopPx({
      stageRect,
      benchBarRect,
      overlayWidthPx: ownRect?.width,
      collapsed: this.collapsed,
    });
    if (resolved.top !== this.lastAppliedTopPx) {
      this.lastAppliedTopPx = resolved.top;
      this.rootEl.style.top = `${resolved.top}px`;
    }
    return resolved.top;
  }

  private handleRefereeDeedClick(rawPayload: string): void {
    if (!this.store.getRefereeOverride()) return;
    const [deedId, act] = rawPayload.split(":");
    if (!deedId) return;
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const cfg = state.matchConfig;
    if (!cfg || !state.scenarioState) return;
    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const activeDeeds = descriptor.resolveActiveGloriousDeeds(state, ruleset);
    const def = activeDeeds.find((d) => d.id === deedId);
    if (!def) return;

    this.store.applyMatchStateMutation((draft) => {
      if (!draft.scenarioState) return;
      if (act === "clear") {
        delete draft.scenarioState.claimedDeeds[deedId];
      } else if (act === "south" || act === "north") {
        draft.scenarioState.claimedDeeds[deedId] = {
          deedId: def.id,
          deedName: def.name,
          side: act,
          turn: draft.turn,
          vp: def.vp,
        };
      }
      syncDeedsVp(draft, ruleset, descriptor);
    });
  }

  public render(): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const cfg = state.matchConfig;
    const sc = state.scenarioState;

    if (!cfg || !sc || sc.phase === "terrain_review") {
      const wasExpanded = this.isExpanded();
      this.wasVisibleInMatch = false;
      this.rootEl.classList.add("hidden");
      if (wasExpanded) {
        this.callbacks.onToggleStateChanged?.(false);
      }
      return;
    }

    const descriptor = getScenarioDescriptor(cfg.scenarioId);
    const activeDeeds = descriptor.resolveActiveGloriousDeeds(state, ruleset);
    if (activeDeeds.length === 0) {
      const wasExpanded = this.isExpanded();
      this.wasVisibleInMatch = false;
      this.rootEl.classList.add("hidden");
      if (wasExpanded) {
        this.callbacks.onToggleStateChanged?.(false);
      }
      return;
    }

    // Default to expanded whenever a new scenario match starts (or transitions out of terrain_review)
    const sessionKey = `${cfg.scenarioId}|${cfg.seed}|${cfg.archetype}|${state.board.width}x${state.board.height}`;
    const isNewMatchStart =
      !this.wasVisibleInMatch || sessionKey !== this.lastMatchSessionKey;
    if (isNewMatchStart) {
      this.wasVisibleInMatch = true;
      this.lastMatchSessionKey = sessionKey;
      this.collapsed = false;
      this.savedScrollTop = 0;
    }

    // Capture live scrollTop synchronously BEFORE updating DOM
    const prevScrollTop =
      this.listEl.scrollTop > 0 ? this.listEl.scrollTop : this.savedScrollTop;

    this.rootEl.classList.remove("hidden");
    this.rootEl.classList.toggle("is-collapsed", this.collapsed);

    const claimedCount = Object.keys(sc.claimedDeeds).length;
    const southDeedVp = state.deedsVp.south;
    const northDeedVp = state.deedsVp.north;
    const isReferee = this.store.getRefereeOverride();

    this.toggleBtnEl.setAttribute(
      "aria-expanded",
      this.collapsed ? "false" : "true"
    );
    this.toggleBtnEl.innerHTML = this.collapsed
      ? `<span class="gd-head-label">🏆 Deeds ${claimedCount}/${activeDeeds.length} • S:${southDeedVp} N:${northDeedVp}</span><span class="gd-overlay-chevron" aria-hidden="true">▸</span>`
      : `<span class="gd-head-label">🏆 Glorious Deeds (${claimedCount}/${activeDeeds.length})</span><span class="gd-head-meta">S:${southDeedVp} N:${northDeedVp}</span><span class="gd-overlay-chevron" aria-hidden="true">▾</span>`;

    this.listEl.classList.toggle("hidden", this.collapsed);

    if (!this.collapsed) {
      const rowsHtml = activeDeeds
        .map((d) => {
          const claim = sc.claimedDeeds[d.id];
          const weightPill =
            d.vp > 0
              ? `<span class="gd-deed-vp">+${d.vp} VP</span>`
              : `<span class="gd-deed-vp is-zero">0 VP</span>`;
          const claimRowHtml = claim
            ? `<div class="gd-deed-claim-row"><span class="gd-deed-claim claim-${
                claim.side
              }" title="Claimed by ${escapeHtml(
                state.rosters[claim.side].name
              )} on Turn ${claim.turn}">✓ ${escapeHtml(
                state.rosters[claim.side].name
              )} (T${claim.turn})</span></div>`
            : "";
          const refereeHtml = isReferee
            ? `
              <div class="gd-deed-referee">
                <span class="rs-micro-hint">Referee:</span>
                <button type="button" class="mini-btn ${
                  claim?.side === "south" ? "primary-mini" : ""
                }" data-gd-deed-set="${escapeHtml(d.id)}:south">Claim South</button>
                <button type="button" class="mini-btn ${
                  claim?.side === "north" ? "primary-mini" : ""
                }" data-gd-deed-set="${escapeHtml(d.id)}:north">Claim North</button>
                ${
                  claim
                    ? `<button type="button" class="mini-btn" data-gd-deed-set="${escapeHtml(
                        d.id
                      )}:clear">Clear</button>`
                    : ""
                }
              </div>
            `
            : "";
          return `
            <div class="gd-deed-row gd-deed-card ${claim ? "is-claimed" : ""}" data-deed-id="${escapeHtml(d.id)}">
              <div class="gd-deed-top">
                <strong class="gd-deed-title">${escapeHtml(d.name)}</strong>
                ${weightPill}
              </div>
              ${claimRowHtml}
              <div class="gd-deed-desc">${escapeHtml(d.summary)}</div>
              ${refereeHtml}
            </div>
          `;
        })
        .join("");

      this.listEl.innerHTML = rowsHtml;
      // Restore scrollTop synchronously before paint so claiming/clearing NEVER jumps back to top
      this.listEl.scrollTop = prevScrollTop;
      this.savedScrollTop = prevScrollTop;
    }

    this.syncLayout();
    if (isNewMatchStart) {
      this.callbacks.onToggleStateChanged?.(!this.collapsed);
    }
  }

  public dispose(): void {
    this.unsubStore?.();
    this.unsubStore = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    if (
      this.onWindowResize &&
      typeof window !== "undefined" &&
      typeof window.removeEventListener === "function"
    ) {
      window.removeEventListener("resize", this.onWindowResize);
      this.onWindowResize = null;
    }
    this.rootEl.remove();
  }
}
