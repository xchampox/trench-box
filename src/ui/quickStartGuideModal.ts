import {
  BOARD_MAT_THEME,
  LOS_AND_RING_THEME,
  SIDE_TOKEN_THEME,
  TERRAIN_MATERIAL_THEME,
  XRAY_ELEVATION_THEME,
} from "../engine/canvas/canvasTheme";
import type { EngineStore } from "../engine/state";
import { APP_VERSION_BADGE_TEXT } from "../rulesets/v1_0";
import { makeDraggable, type DraggableController } from "./draggable";

export interface QuickStartGuideTabSpec {
  index: number;
  id: "match_flow" | "move_retreat" | "combat_dice" | "hotkeys_legend";
  label: string;
}

export const QUICK_START_GUIDE_TABS: readonly QuickStartGuideTabSpec[] = [
  { index: 0, id: "match_flow", label: "1. Match Flow & HUD" },
  { index: 1, id: "move_retreat", label: "2. 2.5D Move & Retreat" },
  { index: 2, id: "combat_dice", label: "3. Combat, ★ Actions & Dice" },
  { index: 3, id: "hotkeys_legend", label: "4. Hotkeys & Tabletop Fixes" },
];

export interface QuickStartHotkeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: EventTarget | null;
}

/**
 * Pure input-focus guard for the global `?` Starter Guide shortcut.
 * Returns `false` whenever focus is inside an `<input>`, `<textarea>`, `<select>`,
 * or `[contenteditable="true"]` element, or when Ctrl/Meta/Alt modifiers are held.
 */
export function isEditableHotkeyTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    const ce = el.getAttribute("contenteditable");
    if (ce !== null && ce.toLowerCase() !== "false") {
      return true;
    }
  }
  if (typeof el.closest === "function") {
    if (el.closest('[contenteditable="true"]')) {
      return true;
    }
  }
  return false;
}

export function shouldHandleQuickStartHotkey(
  e: QuickStartHotkeyEventLike
): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key !== "?") return false;
  return !isEditableHotkeyTarget(e.target);
}

export interface QuickStartGuideModalCallbacks {
  onOpenChanged?: (open: boolean) => void;
  onOpenContextualHelp?: () => void;
  onSwitchToZoneOverview?: () => void;
  onUserCloseRequested?: () => void;
  onLayoutChanged?: () => void;
}

export interface UnifiedGuideModalBounds {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
}

/**
 * Unified 4-Tab Visual `QuickStartGuide` Modal (`?` shortcut, TopBar `🗺 Help / Legend (?)`,
 * and `WelcomeOverlay` footer `📖 60-Second Starter Guide (?)`).
 * Keeps all state strictly inside `src/ui/` (zero `MatchState` fields).
 */
export class QuickStartGuideModal {
  private readonly backdropEl: HTMLDivElement;
  private readonly dialogEl: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly store: EngineStore;
  private readonly callbacks: QuickStartGuideModalCallbacks;
  private readonly dragCtrl: DraggableController;
  private readonly tabBtns = new Map<number, HTMLButtonElement>();
  private readonly tabPanels = new Map<number, HTMLElement>();
  private xrayBtn: HTMLButtonElement | null = null;
  private activeTabIndex = 0;

  constructor(
    mountContainer: HTMLElement,
    store: EngineStore,
    callbacks: QuickStartGuideModalCallbacks = {}
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.backdropEl = document.createElement("div");
    this.backdropEl.id = "quickstart-guide-modal";
    this.backdropEl.className = "modal-backdrop qsg-backdrop hidden";
    this.backdropEl.setAttribute("role", "dialog");
    this.backdropEl.setAttribute("aria-modal", "true");
    this.backdropEl.setAttribute("aria-labelledby", "qsg-modal-title");

    this.backdropEl.innerHTML = this.buildMarkup();
    const bodyHost =
      typeof document !== "undefined" && document.body
        ? document.body
        : mountContainer;
    bodyHost.appendChild(this.backdropEl);

    this.dialogEl =
      this.backdropEl.querySelector<HTMLDivElement>(".qsg-dialog")!;
    this.bodyEl =
      this.backdropEl.querySelector<HTMLDivElement>("#qsg-scroll-body")!;

    this.dragCtrl = makeDraggable(this.dialogEl, ".modal-drag-head", {
      paddingPx: 12,
      onDragMove: () => this.callbacks.onLayoutChanged?.(),
      onReset: () => this.callbacks.onLayoutChanged?.(),
    });

    this.backdropEl.addEventListener("click", (e) => {
      if (e.target === this.backdropEl) {
        this.close();
        this.callbacks.onUserCloseRequested?.();
      }
    });

    this.backdropEl
      .querySelector<HTMLButtonElement>("#qsg-close-btn")
      ?.addEventListener("click", () => {
        this.close();
        this.callbacks.onUserCloseRequested?.();
      });

    this.backdropEl
      .querySelector<HTMLButtonElement>("#qsg-open-f1-btn")
      ?.addEventListener("click", () => {
        if (this.callbacks.onSwitchToZoneOverview) {
          this.callbacks.onSwitchToZoneOverview();
        } else {
          this.close();
          this.callbacks.onOpenContextualHelp?.();
        }
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-qsg-tab]")
      .forEach((btn) => {
        const idx = Number.parseInt(btn.dataset.qsgTab ?? "0", 10);
        if (!Number.isFinite(idx)) return;
        this.tabBtns.set(idx, btn);
        btn.addEventListener("click", () => this.setActiveTab(idx));
      });

    this.backdropEl
      .querySelectorAll<HTMLElement>("[data-qsg-panel]")
      .forEach((panel) => {
        const idx = Number.parseInt(panel.dataset.qsgPanel ?? "0", 10);
        if (!Number.isFinite(idx)) return;
        this.tabPanels.set(idx, panel);
      });

    this.xrayBtn =
      this.backdropEl.querySelector<HTMLButtonElement>("#qsg-legend-xray-btn");
    this.xrayBtn?.addEventListener("click", () => {
      this.store.toggleXRay();
    });

    this.setActiveTab(0);
    this.store.subscribe(() => this.syncXRayButton());
    this.syncXRayButton();
  }

  isOpen(): boolean {
    return !this.backdropEl.classList.contains("hidden");
  }

  getActiveTabIndex(): number {
    return this.activeTabIndex;
  }

  getRootElement(): HTMLDivElement {
    return this.backdropEl;
  }

  getDialogElement(): HTMLDivElement {
    return this.dialogEl;
  }

  setUnifiedCoOpen(coOpen: boolean): void {
    this.backdropEl.classList.toggle("is-unified-help", coOpen);
    if (!coOpen) {
      this.setInspectDimmed(false);
      this.dialogEl.style.marginTop = "";
      this.dialogEl.style.maxWidth = "";
      this.dialogEl.style.maxHeight = "";
      this.dialogEl.style.position = "";
      this.dialogEl.style.left = "";
      this.dialogEl.style.top = "";
      this.dialogEl.style.width = "";
    }
  }

  setInspectDimmed(dimmed: boolean): void {
    this.dialogEl.classList.toggle("is-inspect-dimmed", dimmed);
  }

  isInspectDimmed(): boolean {
    return this.dialogEl.classList.contains("is-inspect-dimmed");
  }

  applyUnifiedBounds(bounds: UnifiedGuideModalBounds): void {
    this.dialogEl.style.maxWidth = `${Math.round(bounds.maxWidth)}px`;
    this.dialogEl.style.width = `${Math.round(bounds.maxWidth)}px`;
    this.dialogEl.style.maxHeight = `${Math.round(bounds.maxHeight)}px`;
    if (!this.dragCtrl.isCustomPositioned()) {
      this.dialogEl.style.position = "fixed";
      this.dialogEl.style.left = `${Math.round(bounds.left)}px`;
      this.dialogEl.style.top = `${Math.round(bounds.top)}px`;
    } else {
      this.dragCtrl.clampIntoBounds();
    }
  }

  open(tabIndex?: number): void {
    if (typeof tabIndex === "number" && Number.isFinite(tabIndex)) {
      this.setActiveTab(tabIndex);
    }
    if (
      typeof document !== "undefined" &&
      document.body &&
      this.backdropEl.parentElement !== document.body
    ) {
      document.body.appendChild(this.backdropEl);
    }
    this.backdropEl.style.zIndex = "";
    this.dialogEl.style.zIndex = "";
    const wasOpen = this.isOpen();
    this.backdropEl.classList.remove("hidden");
    this.syncXRayButton();
    if (!wasOpen) {
      this.callbacks.onOpenChanged?.(true);
    }
  }

  close(): boolean {
    if (!this.isOpen()) return false;
    this.backdropEl.classList.add("hidden");
    this.setInspectDimmed(false);
    this.dragCtrl.resetPosition();
    this.callbacks.onOpenChanged?.(false);
    return true;
  }

  toggle(tabIndex?: number): boolean {
    if (this.isOpen()) {
      this.close();
      return false;
    }
    this.open(tabIndex);
    return true;
  }

  setActiveTab(tabIndex: number): void {
    const clamped = Math.max(
      0,
      Math.min(QUICK_START_GUIDE_TABS.length - 1, Math.trunc(tabIndex))
    );
    this.activeTabIndex = clamped;

    for (const [idx, btn] of this.tabBtns.entries()) {
      const active = idx === clamped;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }
    for (const [idx, panel] of this.tabPanels.entries()) {
      panel.classList.toggle("hidden", idx !== clamped);
    }
    this.bodyEl.scrollTop = 0;
  }

  private syncXRayButton(): void {
    if (!this.xrayBtn) return;
    const xrayOn = this.store.isXRayActive();
    this.xrayBtn.classList.toggle("active", xrayOn);
    this.xrayBtn.textContent = xrayOn ? "👁 X-Ray: ON" : "👁 Toggle X-Ray (Tab)";
  }

  private buildMarkup(): string {
    const tabsHtml = QUICK_START_GUIDE_TABS.map(
      (tab, i) => `
        <button
          type="button"
          class="qsg-tab-btn ${i === 0 ? "active" : ""}"
          role="tab"
          id="qsg-tab-${tab.id}"
          data-qsg-tab="${tab.index}"
          aria-selected="${i === 0 ? "true" : "false"}"
          aria-controls="qsg-panel-${tab.id}"
        >
          ${tab.label}
        </button>
      `
    ).join("");

    return `
      <div class="modal-dialog qsg-dialog">
        <div class="modal-drag-head draggable-handle qsg-head">
          <div class="pop-head-title-row">
            <span class="drag-grip" aria-hidden="true">⠿</span>
            <h3 id="qsg-modal-title">📖 60-Second Starter Guide &amp; 2.5D Map Legend</h3>
            <span class="tb-qsg-pill tone-gold">${APP_VERSION_BADGE_TEXT}</span>
          </div>
          <div class="header-drag-actions">
            <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset window position">↺</button>
            <button type="button" id="qsg-close-btn" class="mini-btn" title="Close (Esc / ?)">✕</button>
          </div>
        </div>

        <div class="qsg-tabs" role="tablist" aria-label="Quick Start Guide Sections">
          ${tabsHtml}
        </div>

        <div id="qsg-scroll-body" class="qsg-scroll-body">
          ${this.buildTab1MatchFlow()}
          ${this.buildTab2MoveAndRetreat()}
          ${this.buildTab3CombatActionsAndDice()}
          ${this.buildTab4HotkeysAndLegend()}
        </div>

        <div class="qsg-footer">
          <div class="qsg-footer-hints">
            <span><kbd class="tb-qsg-kbd">F1</kbd> / <kbd class="tb-qsg-kbd">?</kbd> Toggle Help &amp; HUD Inspector</span>
            <span class="qsg-sep">•</span>
            <span><kbd class="tb-qsg-kbd">Esc</kbd> Close</span>
            <span class="qsg-sep">•</span>
            <span><kbd class="tb-qsg-kbd">Ctrl+Z</kbd> Safe 50-Step Undo</span>
          </div>
          <button type="button" id="qsg-open-f1-btn" class="action-btn secondary-btn compact-btn qsg-open-f1-btn" title="Switch to Full-Screen 7-Zone HUD Overview Map">
            🗺 View 7-Zone HUD Map
          </button>
        </div>
      </div>
    `;
  }

  private buildTab1MatchFlow(): string {
    return `
      <section class="qsg-panel" id="qsg-panel-match_flow" data-qsg-panel="0" role="tabpanel" aria-labelledby="qsg-tab-match_flow">
        <div class="qsg-card-grid">
          <article class="qsg-card">
            <h4 class="qsg-card-title">1. Live Left-Dock Setup, Terrain Review &amp; DZ Roll-Off</h4>
            <div class="qsg-pill-flow">
              <span class="tb-qsg-pill tone-gold">Left-Dock Setup &amp; Terrain Review</span>
              <span class="qsg-arrow">→</span>
              <span class="tb-qsg-pill tone-slate">🔒 Lock Terrain &amp; Roll Off DZs</span>
              <span class="qsg-arrow">→</span>
              <span class="tb-qsg-pill tone-emerald">⚔ Confirm DZs &amp; Start Deployment →</span>
            </div>
            <ul class="qsg-bullets">
              <li>Tune <strong>Scenario</strong>, <strong>Size</strong>, <strong>Archetype</strong>, <strong>Symmetry</strong>, <strong>Seed</strong>, presets, or pasted <strong>Trench Companion JSON</strong> (with collapsible <strong>Active ↔ Bench</strong> reserves) live inside the <strong>Left Tactical Dock</strong> while watching the board regenerate in real time.</li>
              <li>Drag or rotate non-objective terrain freely during <strong>Terrain Review</strong> (automatically syncing <strong>Asymmetric</strong> non-builder DZ choice), or switch to <strong>🌍 Standalone Map</strong> for sandbox play.</li>
              <li>When playing against the <strong>Sparring Bot</strong>, press <kbd class="tb-qsg-kbd">Space</kbd> or click <strong>Confirm</strong> to step through Bot previews one move at a time.</li>
            </ul>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">2. Two-Stage Deployment Waves</h4>
            <div class="qsg-stage-stack">
              <div class="qsg-stage-row">
                <span class="tb-qsg-pill tone-teal">Stage 1: Standard</span>
                <span>Place all non-Infiltrators with automatic <span class="tb-qsg-pill tone-teal">0.00" DZ Rim Clamp</span> and clean <span class="tb-qsg-pill tone-amber">-2" Trench</span> floor checks.</span>
              </div>
              <div class="qsg-stage-row">
                <span class="tb-qsg-pill tone-violet">Stage 2: INFILTRATOR</span>
                <span>Deploy Infiltrators up to <span class="tb-qsg-pill tone-gold">+6" outside DZ</span>, automatically respecting enemy <span class="tb-qsg-pill tone-crimson">16" anti-Infiltrator bubbles</span> (Binoculars / Guard Dog).</span>
              </div>
            </div>
          </article>

          <article class="qsg-card qsg-card-wide">
            <h4 class="qsg-card-title">3. Three-Zone Tabletop HUD Layout</h4>
            <div class="qsg-hud-zones">
              <div class="qsg-zone-box">
                <div class="qsg-zone-head">← Left Tactical Dock</div>
                <div class="qsg-pill-wrap">
                  <span class="tb-qsg-pill tone-gold">Pre-Game Setup</span>
                  <span class="tb-qsg-pill tone-gold">TurnHud</span>
                  <span class="tb-qsg-pill tone-teal">ActivationRibbon</span>
                  <span class="tb-qsg-pill tone-cyan">📐 2.5D Sightline</span>
                </div>
                <p class="qsg-micro">Hosts live Pre-Game Map &amp; Roster Setup in Terrain Review, then tracks Turn, VP, deployment waves, activations, and 2.5D Sightlines.</p>
              </div>
              <div class="qsg-zone-box">
                <div class="qsg-zone-head">↓ Bottom Activation Bar</div>
                <div class="qsg-pill-wrap">
                  <span class="tb-qsg-pill tone-teal">Move</span>
                  <span class="tb-qsg-pill tone-amber">💨 Dash</span>
                  <span class="tb-qsg-pill tone-gold">⚔ Shoot</span>
                  <span class="tb-qsg-pill tone-crimson">🗡 Fight</span>
                  <span class="tb-qsg-pill tone-violet">✦ Spell</span>
                  <span class="tb-qsg-pill tone-emerald">★ Actions</span>
                </div>
                <p class="qsg-micro">Drives the active model's movement slot, Risky Dash, ranged/melee attacks, Goetic spells, and non-weapon abilities.</p>
              </div>
              <div class="qsg-zone-box">
                <div class="qsg-zone-head">Right Inspector &amp; Log →</div>
                <div class="qsg-pill-wrap">
                  <span class="tb-qsg-pill tone-slate">Inspector Datasheet</span>
                  <span class="tb-qsg-pill tone-slate">📋 Campaign</span>
                  <span class="tb-qsg-pill tone-amber">⚠ v0.1</span>
                  <span class="tb-qsg-pill tone-slate">Combat Log</span>
                </div>
                <p class="qsg-micro">Shows full model stats, weapons, markers, neutral <span class="tb-qsg-pill tone-slate">📋 Campaign</span> vs <span class="tb-qsg-pill tone-amber">⚠ v0.1</span> honesty badges, and roll history.</p>
              </div>
            </div>
          </article>
        </div>
      </section>
    `;
  }

  private buildTab2MoveAndRetreat(): string {
    return `
      <section class="qsg-panel hidden" id="qsg-panel-move_retreat" data-qsg-panel="1" role="tabpanel" aria-labelledby="qsg-tab-move_retreat">
        <div class="qsg-card-grid">
          <article class="qsg-card">
            <h4 class="qsg-card-title">1. One Move Slot Rule</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-teal">Move</span>
              <span class="tb-qsg-pill tone-crimson">Charge</span>
              <span class="tb-qsg-pill tone-amber">Retreat</span>
              <span class="qsg-inline-note">share <strong>1 move slot</strong> per activation.</span>
            </div>
            <p class="qsg-callout-tip">
              Need extra reach before a <span class="tb-qsg-pill tone-crimson">Charge</span>? Roll Risky <span class="tb-qsg-pill tone-amber">💨 Dash</span> first — moving first consumes the move slot.
            </p>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">2. 2.5D Terrain &amp; Elevation</h4>
            <ul class="qsg-bullets">
              <li><span class="tb-qsg-pill tone-cyan">Walkable +3" Roofs</span> — Grants <strong>+1D Ranged</strong> elevated advantage when <code>≥ +3"</code> above your target.</li>
              <li><span class="tb-qsg-pill tone-emerald">Inside-Only Crater -1D Cover</span> — Grants Ranged Cover only while <code>&gt; 50%</code> of base sits inside the crater polygon.</li>
              <li><span class="tb-qsg-pill tone-amber">Unified -2" Sunken Trench Floors</span> — Connected trench cavities allow smooth floor movement with zero rim straddling.</li>
            </ul>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">3. 3"+ Stunt Prompt &amp; Live Odds</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-amber">🧗 Climb</span>
              <span class="tb-qsg-pill tone-amber">🦘 Jump</span>
              <span class="tb-qsg-pill tone-crimson">⚡ 3"+ Diving Charge</span>
            </div>
            <p class="qsg-micro">
              Dropping or scaling <code>3"+</code> terrain opens an inline Stunt Prompt showing live <span class="tb-qsg-pill tone-gold">2D6 % Odds</span> (including injury/risk preview) before you commit.
            </p>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">4. Engaged Auto-Retreat &amp; Free Strike Bar</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-crimson">≤ 1" Engaged</span>
              <span class="qsg-arrow">→</span>
              <span class="tb-qsg-pill tone-amber">Auto-Retreat</span>
              <span class="qsg-arrow">→</span>
              <span class="tb-qsg-pill tone-slate">Cancel Retreat</span>
            </div>
            <ul class="qsg-bullets">
              <li>Dragging a model out of <code>≤ 1"</code> melee auto-routes to <strong>Retreat</strong> (<span class="tb-qsg-pill tone-amber">💨 Dash</span> cannot leave engagement).</li>
              <li>Eligible enemies queue in the <strong>Retreat Free Strike Confirm &amp; Marker-Spend Bar</strong>; click <span class="tb-qsg-pill tone-slate">Cancel Retreat</span> anytime before Roll 1.</li>
            </ul>
          </article>
        </div>
      </section>
    `;
  }

  private buildTab3CombatActionsAndDice(): string {
    return `
      <section class="qsg-panel hidden" id="qsg-panel-combat_dice" data-qsg-panel="2" role="tabpanel" aria-labelledby="qsg-tab-combat_dice">
        <div class="qsg-card-grid">
          <article class="qsg-card">
            <h4 class="qsg-card-title">1. XcomHoverCard &amp; Stack Cycling</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-gold">Hit / Injury %</span>
              <span class="tb-qsg-pill tone-crimson">DEADLY 3D6</span>
              <span class="tb-qsg-pill tone-crimson">BLOODBATH 3D6/4D6</span>
              <span class="tb-qsg-pill tone-amber">STRIP TOUGH</span>
            </div>
            <p class="qsg-micro">
              Hover targets for live probability cards. Press <kbd class="tb-qsg-kbd">Q</kbd> / <kbd class="tb-qsg-kbd">E</kbd> to cycle stacked multi-target BLAST or multi-hit cards (<kbd class="tb-qsg-kbd">Tab</kbd> stays strictly on 2.5D X-Ray).
            </p>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">2. ★ Actions &amp; Post-Roll Choices</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-emerald">★ Actions</span>
              <span class="tb-qsg-pill tone-crimson">Torture ACTION</span>
              <span class="tb-qsg-pill tone-teal">Sacraments</span>
              <span class="tb-qsg-pill tone-emerald">Treat</span>
              <span class="tb-qsg-pill tone-gold">Orders</span>
            </div>
            <p class="qsg-micro">
              Non-weapon abilities live inside <span class="tb-qsg-pill tone-emerald">★ Actions</span> and pause cleanly for post-roll choices (such as Blood vs Infection or Stand Up vs Heal) whenever triggered.
            </p>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">3. ✦ Spell Bar &amp; 1-Click Donors</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-violet">✦ Spell</span>
              <span class="tb-qsg-pill tone-crimson">sinDonorChips (FIFO)</span>
              <span class="tb-qsg-pill tone-violet">1 | 2 | 3 Sin</span>
            </div>
            <p class="qsg-micro">
              Casters get a dedicated <span class="tb-qsg-pill tone-violet">✦ Spell</span> bar with 1-click FIFO auto-swapping Blood/Sin donor chips and inline <strong>1 | 2 | 3 Sin</strong> power tiers.
            </p>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">4. 🎲 Physical Dice &amp; Failure Toasts</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-gold">🎲 Physical Dice</span>
              <span class="qsg-inline-note">Toggle digital RNG vs real tabletop dice input.</span>
            </div>
            <div class="qsg-toast-samples">
              <div class="tb-qsg-toast tone-warn">
                <strong>Orange Toast:</strong> Normal failed roll — activation continues.
              </div>
              <div class="tb-qsg-toast tone-error">
                <strong>Red Toast:</strong> Failed <strong>Risky</strong> roll — activation ends immediately.
              </div>
            </div>
          </article>
        </div>
      </section>
    `;
  }

  private buildTab4HotkeysAndLegend(): string {
    return `
      <section class="qsg-panel hidden" id="qsg-panel-hotkeys_legend" data-qsg-panel="3" role="tabpanel" aria-labelledby="qsg-tab-hotkeys_legend">
        <div class="qsg-card-grid">
          <article class="qsg-card">
            <h4 class="qsg-card-title">Keyboard &amp; Camera Hotkeys</h4>
            <div class="qsg-hotkey-list">
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Right-Drag</kbd> / <kbd class="tb-qsg-kbd">Wheel</kbd></span>
                <span>Pan &amp; Zoom battlefield</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Tab</kbd> / Hold <kbd class="tb-qsg-kbd">V</kbd></span>
                <span>2.5D X-Ray &amp; Elevation View</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Alt+Click</kbd> terrain</span>
                <span>3D Piece &amp; LoS View (or 2.5D LoS on unit)</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">T</kbd> / <kbd class="tb-qsg-kbd">L</kbd></span>
                <span>Cycle 2.5D Threat contours / toggle Move LoS</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Q</kbd> / <kbd class="tb-qsg-kbd">E</kbd></span>
                <span>Cycle stacked multi-target cards (or rotate piece when idle)</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Space</kbd> / <kbd class="tb-qsg-kbd">Shift+Space</kbd></span>
                <span>2-beat bench tour step / skip (or confirm move / Sparring Bot)</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Enter</kbd></span>
                <span>Apply active post-roll choice</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">F1</kbd> / <kbd class="tb-qsg-kbd">?</kbd></span>
                <span>Toggle 7-Zone HUD Overview &amp; Starter Guide</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Esc</kbd></span>
                <span>Cancel drag / close modal / clear target</span>
              </div>
              <div class="qsg-hotkey-row">
                <span class="qsg-hotkey-keys"><kbd class="tb-qsg-kbd">Ctrl+Z</kbd> / <kbd class="tb-qsg-kbd">Ctrl+Y</kbd></span>
                <span>Undo / Redo (50-step stack)</span>
              </div>
            </div>
          </article>

          <article class="qsg-card">
            <h4 class="qsg-card-title">Tabletop Fixes &amp; Bug Reports</h4>
            <div class="qsg-pill-wrap">
              <span class="tb-qsg-pill tone-amber">⚖ Referee</span>
              <span class="tb-qsg-pill tone-amber">🔒 Override</span>
              <span class="tb-qsg-pill tone-slate">🐛 Report Bug</span>
            </div>
            <ul class="qsg-bullets">
              <li><strong>Tabletop hand-of-God (<kbd class="tb-qsg-kbd">Ctrl+Z</kbd> safe):</strong> Enable <span class="tb-qsg-pill tone-amber">⚖ Referee</span> / <span class="tb-qsg-pill tone-amber">🔒 Override</span> whenever you want manual tabletop adjustments, house rules, or to resolve <span class="tb-qsg-pill tone-amber">⚠ v0.1</span> edge-case abilities by hand.</li>
              <li><strong>Snapshot Export:</strong> Click <span class="tb-qsg-pill tone-slate">🐛 Report Bug</span> in the top bar to copy or download a compact replay JSON with seed, turn, and action history.</li>
            </ul>
          </article>
        </div>

        <article class="qsg-card qsg-legend-card">
          <div class="qsg-legend-head">
            <h4 class="qsg-card-title no-margin">🗺 Complete 2.5D Map &amp; Terrain Legend</h4>
            <button type="button" class="mini-btn legend-xray-pill" id="qsg-legend-xray-btn" title="Toggle Tactical X-Ray &amp; Elevation View (Tab / Hold V)">
              👁 Toggle X-Ray (Tab)
            </button>
          </div>

          <div class="qsg-legend-grid">
            ${this.buildLegendSwatchesHtml()}
          </div>
        </article>
      </section>
    `;
  }

  private buildLegendSwatchesHtml(): string {
    return `
      <!-- Open Ground -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <rect x="1" y="1" width="52" height="28" rx="4" fill="${BOARD_MAT_THEME.legendGroundFill}" stroke="${BOARD_MAT_THEME.frameStroke}" stroke-width="1.4" />
            <line x1="18" y1="2" x2="18" y2="28" stroke="rgba(${BOARD_MAT_THEME.minorGridRgb},0.14)" stroke-width="1" />
            <line x1="36" y1="2" x2="36" y2="28" stroke="rgba(${BOARD_MAT_THEME.majorGridRgb},0.32)" stroke-width="1" />
            <line x1="2" y1="15" x2="52" y2="15" stroke="rgba(${BOARD_MAT_THEME.majorGridRgb},0.32)" stroke-width="1" />
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Open Ground (<code>0"</code> Grid)</div>
          <div class="qsg-legend-desc">Open battlefield ground (<code>1"</code>/<code>6"</code> grid • <code>1"</code> per <code>1"</code> Move).</div>
        </div>
      </div>

      <!-- -2" Sunken Trenches -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <rect x="2" y="2" width="50" height="26" rx="4" fill="${TERRAIN_MATERIAL_THEME.sunkenTrench.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.sunkenTrench.stroke}" stroke-width="1.9" />
            <rect x="12" y="8" width="30" height="14" rx="3.5" fill="rgba(11, 14, 19, 0.9)" stroke="${XRAY_ELEVATION_THEME.sunken.strokeTint}" stroke-width="1" />
            <text x="27" y="17.5" text-anchor="middle" fill="${XRAY_ELEVATION_THEME.sunken.badgeFg}" font-size="8.5" font-weight="800">Z -2"</text>
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name"><code>-2"</code> Sunken Trenches</div>
          <div class="qsg-legend-desc">Unified below-grade floor; earthen rim grants Cover vs higher ground (no rim straddling).</div>
        </div>
      </div>

      <!-- Inside-only Craters -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <ellipse cx="27" cy="15" rx="22" ry="11" fill="${TERRAIN_MATERIAL_THEME.crater.legendOuterFill}" stroke="${TERRAIN_MATERIAL_THEME.crater.legendOuterStroke}" stroke-width="1.6" stroke-dasharray="4 2.5" />
            <ellipse cx="27" cy="15" rx="14" ry="6.5" fill="${TERRAIN_MATERIAL_THEME.crater.legendInnerFill}" stroke="rgba(52, 211, 153, 0.7)" stroke-width="1.1" />
            <text x="27" y="17.5" text-anchor="middle" fill="${XRAY_ELEVATION_THEME.openClimb.fg}" font-size="7.2" font-weight="800">-1D IN</text>
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Inside-Only Craters</div>
          <div class="qsg-legend-desc">Grants <code>-1D</code> Ranged Cover only while <code>&gt; 50%</code> of base sits inside the crater.</div>
        </div>
      </div>

      <!-- +3" Buildings / Roofs -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <rect x="2" y="2" width="50" height="26" rx="4" fill="${TERRAIN_MATERIAL_THEME.upperFloorMid.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.upperFloorMid.stroke}" stroke-width="1.9" />
            <rect x="11" y="8" width="32" height="14" rx="3.5" fill="rgba(11, 14, 19, 0.9)" stroke="${XRAY_ELEVATION_THEME.midElevated.strokeTint}" stroke-width="1" />
            <text x="27" y="17.5" text-anchor="middle" fill="${XRAY_ELEVATION_THEME.midElevated.microBadgeFg}" font-size="8.5" font-weight="800">Z +3"</text>
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name"><code>+3"</code> Buildings &amp; Roofs (<code>+6"</code> Upper)</div>
          <div class="qsg-legend-desc">Walkable decks (<code>+1D</code> Ranged at <code>≥ +3"</code> up; drops <code>≥ 3"</code> cause Falling Injury).</div>
        </div>
      </div>

      <!-- Low Cover Walls & In Cover -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <circle cx="20" cy="15" r="9.5" fill="#1e3640" stroke="#60d0e4" stroke-width="1.5" />
            <path d="M 27.5 7.2 A 12.2 12.2 0 0 1 27.5 22.8" fill="none" stroke="rgba(52, 211, 153, 0.34)" stroke-width="4.2" stroke-linecap="round" />
            <path d="M 27.5 7.6 A 12.2 12.2 0 0 1 27.5 22.4" fill="none" stroke="${LOS_AND_RING_THEME.coverHug.neutralStroke}" stroke-width="2.2" stroke-linecap="round" />
            <line x1="38" y1="6" x2="38" y2="24" stroke="${LOS_AND_RING_THEME.coverHug.neutralStroke}" stroke-width="2.4" stroke-linecap="round" />
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Low Cover Walls (<code>≤ 0.5"</code>)</div>
          <div class="qsg-legend-desc">Grants <strong><code>-1D</code> Ranged Cover</strong> &amp; Melee <strong>Defended Obstacle</strong> across the wall.</div>
        </div>
      </div>

      <!-- Solid Sheer Wall & Apertures -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <rect x="3" y="5" width="48" height="20" rx="2" fill="${TERRAIN_MATERIAL_THEME.sheerWall.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.sheerWall.outerArchStroke}" stroke-width="1.6" />
            <rect x="7" y="9" width="40" height="12" rx="2" fill="rgba(11, 14, 19, 0.9)" stroke="${TERRAIN_MATERIAL_THEME.window.stroke}" stroke-width="1.1" stroke-dasharray="3 2" />
            <text x="27" y="17.2" text-anchor="middle" fill="#fef08a" font-size="6.8" font-weight="800">WIN / DOOR</text>
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Walls, Windows, Doors &amp; Breaches</div>
          <div class="qsg-legend-desc">Solid walls block LoS; <code>WIN</code> (<code>+1"</code> sill), <code>DOOR @0"</code>, <code>BREACH 0"&amp;+3"</code>, &amp; <code>⇈ LADDER</code> open climbs.</div>
        </div>
      </div>

      <!-- Difficult Terrain -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <rect x="3" y="4" width="48" height="22" rx="5" fill="${TERRAIN_MATERIAL_THEME.difficultGround.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.difficultGround.stroke}" stroke-width="1.7" stroke-dasharray="5 3.5" />
            <circle cx="17" cy="14" r="2" fill="rgba(191, 163, 120, 0.55)" />
            <circle cx="29" cy="18" r="2.4" fill="rgba(191, 163, 120, 0.45)" />
            <circle cx="38" cy="12" r="1.7" fill="rgba(191, 163, 120, 0.5)" />
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Difficult Terrain</div>
          <div class="qsg-legend-desc">Costs <strong><code>2"</code> Move per <code>1"</code></strong> moved while <code>&gt; 50%</code> of base is inside.</div>
        </div>
      </div>

      <!-- Dangerous Terrain -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <path d="M 3 9 Q 3 4 8 4 L 27 4 L 27 26 L 8 26 Q 3 26 3 21 Z" fill="${TERRAIN_MATERIAL_THEME.dangerousFire.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.dangerousFire.stroke}" stroke-width="1.6" stroke-dasharray="4 3" />
            <path d="M 27 4 L 46 4 Q 51 4 51 9 L 51 21 Q 51 26 46 26 L 27 26 Z" fill="${TERRAIN_MATERIAL_THEME.dangerousGas.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.dangerousGas.stroke}" stroke-width="1.6" stroke-dasharray="4 3" />
            <text x="15.5" y="18.5" text-anchor="middle" font-size="10">🔥</text>
            <text x="38.5" y="18.5" text-anchor="middle" font-size="10">☣</text>
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Dangerous Terrain</div>
          <div class="qsg-legend-desc"><strong>Risky Roll</strong> on <code>&gt; 50%</code> entry or Activation start; Fail → Injury + End Activation.</div>
        </div>
      </div>

      <!-- Infinite-Height Smoke -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <ellipse cx="27" cy="15" rx="22" ry="10.5" fill="${TERRAIN_MATERIAL_THEME.smoke.legendFill}" stroke="${TERRAIN_MATERIAL_THEME.smoke.legendStroke}" stroke-width="1.8" stroke-dasharray="5 3.5" />
            <ellipse cx="21" cy="14" rx="10" ry="5.5" fill="rgba(226, 232, 240, 0.16)" />
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Infinite-Height Smoke</div>
          <div class="qsg-legend-desc"><strong>Blocks LoS across all elevations</strong>; does not slow movement.</div>
        </div>
      </div>

      <!-- Objectives -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <circle cx="27" cy="15" r="11" fill="rgba(212, 168, 67, 0.18)" stroke="${SIDE_TOKEN_THEME.selectedBrass}" stroke-width="1.7" stroke-dasharray="3 2" />
            <circle cx="27" cy="15" r="5" fill="rgba(11, 14, 19, 0.9)" stroke="${SIDE_TOKEN_THEME.selectedBrass}" stroke-width="1.3" />
            <line x1="27" y1="8.5" x2="27" y2="21.5" stroke="${SIDE_TOKEN_THEME.selectedBrass}" stroke-width="1.1" />
            <line x1="20.5" y1="15" x2="33.5" y2="15" stroke="${SIDE_TOKEN_THEME.selectedBrass}" stroke-width="1.1" />
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Objectives (<code>⊕ OBJ</code>)</div>
          <div class="qsg-legend-desc">Scenario capture zones scored at Turn end (control with nearest active model).</div>
        </div>
      </div>

      <!-- Risky Sheer Climb & 1" Ledge Rim -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <rect x="2" y="3" width="50" height="24" rx="3" fill="rgba(45, 212, 191, 0.14)" />
            <line x1="4" y1="5" x2="50" y2="5" stroke="${XRAY_ELEVATION_THEME.ledgeRim.legendStroke}" stroke-width="2.6" />
            <line x1="4" y1="11" x2="50" y2="11" stroke="${XRAY_ELEVATION_THEME.ledgeRim.legendInsetStroke}" stroke-width="1.2" stroke-dasharray="3.5 3" />
            <rect x="9" y="13.5" width="36" height="12.5" rx="3.5" fill="${XRAY_ELEVATION_THEME.sheerClimb.bg}" stroke="${XRAY_ELEVATION_THEME.sheerClimb.stroke}" stroke-width="1" />
            <text x="27" y="21.8" text-anchor="middle" fill="${XRAY_ELEVATION_THEME.sheerClimb.fg}" font-size="7.5" font-weight="800">🧗 +3.0"</text>
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Sheer Climb &amp; <code>1"</code> Ledge Rim</div>
          <div class="qsg-legend-desc">In <code>Tab</code> X-Ray: Risky Climb edge + red <code>1.0"</code> ledge zone (<code>Down</code> → Ledge Save).</div>
        </div>
      </div>

      <!-- Unit Body-Core LoS Cylinders -->
      <div class="qsg-legend-item">
        <div class="tb-qsg-swatch" aria-hidden="true">
          <svg viewBox="0 0 54 30" width="54" height="30">
            <circle cx="27" cy="15" r="11" fill="rgba(42, 120, 136, 0.25)" stroke="${SIDE_TOKEN_THEME.south.markerRim}" stroke-width="1.4" stroke-dasharray="3 2" />
            <circle cx="27" cy="15" r="5.5" fill="rgba(94, 234, 212, 0.42)" stroke="#5eead4" stroke-width="1.6" />
            <line x1="4" y1="15" x2="50" y2="15" stroke="${SIDE_TOKEN_THEME.selectedBrass}" stroke-width="1.2" stroke-dasharray="2.5 2" />
          </svg>
        </div>
        <div class="qsg-legend-copy">
          <div class="qsg-legend-name">Unit Body-Core LoS Cylinders (<code>baseRadius * 0.5</code>)</div>
          <div class="qsg-legend-desc">Center <code>0.5×</code> base radius cylinder used for exact 2.5D sightlines (height halved when <code>Down</code>).</div>
        </div>
      </div>
    `;
  }
}
