import type { ViewportTelemetry } from "../engine/canvas";
import type { EngineStore } from "../engine/state";
import type {
  AuraDisplayMode,
  CanvasLabelMode,
  MoveCapMode,
  ThreatDisplayMode,
} from "../engine/types";
import {
  APP_VERSION_BADGE_TEXT,
  buildBugReportBundle,
  buildBugReportFilename,
  buildGitHubIssueUrl,
  getProvingGroundBench,
  PROVING_GROUND_BENCHES,
  serializeBugReportBundle,
} from "../rulesets/v1_0";
import type { ToastTone } from "./rightSidebar";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface BugPopoverPositionInput {
  anchorRect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
  popoverWidth: number;
  popoverHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gapPx?: number;
  marginPx?: number;
  align?: "left" | "right";
}

export interface BugPopoverPosition {
  left: number;
  top: number;
}

export function computeClampedBugPopoverPosition(
  input: BugPopoverPositionInput
): BugPopoverPosition {
  const gap = input.gapPx ?? 6;
  const margin = input.marginPx ?? 12;
  const maxLeft = Math.max(
    margin,
    input.viewportWidth - input.popoverWidth - margin
  );
  const preferredLeft =
    input.align === "left"
      ? input.anchorRect.left
      : input.anchorRect.right - input.popoverWidth;
  const left = Math.max(margin, Math.min(maxLeft, preferredLeft));

  const maxTop = Math.max(
    margin,
    input.viewportHeight - input.popoverHeight - margin
  );
  const preferredTop = input.anchorRect.bottom + gap;
  const top = Math.max(margin, Math.min(maxTop, preferredTop));

  return {
    left: Math.round(left),
    top: Math.round(top),
  };
}

export interface TopBarCallbacks {
  onFitBoard: () => void;
  onToggleLeftDrawer: () => void;
  onToggleRightSidebar: () => void;
  onRequestClearTable: () => void;
  onOpenWarbandImport: () => void;
  onOpenMatchSetup: () => void;
  onToggleQuickStartGuide?: () => void;
  onLoadProvingGroundBench?: (
    benchId: string,
    opts?: { isReset?: boolean; stepIndex?: number }
  ) => void;
  onToast?: (message: string, tone?: ToastTone) => void;
}

export class TopBar {
  private root: HTMLElement;
  private store: EngineStore;

  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private zoomEl!: HTMLSpanElement;
  private coordsEl!: HTMLSpanElement;
  private auraModeBtns = new Map<AuraDisplayMode, HTMLButtonElement>();
  private moveCapBtns = new Map<MoveCapMode, HTMLButtonElement>();
  private labelModeBtns = new Map<CanvasLabelMode, HTMLButtonElement>();
  private threatModeBtns = new Map<ThreatDisplayMode, HTMLButtonElement>();
  private autoZBtn!: HTMLButtonElement;
  private assistBtn!: HTMLButtonElement;
  private refereeBtn!: HTMLButtonElement;
  private meleeRangeBtn!: HTMLButtonElement;
  private moveLosBtn!: HTMLButtonElement;
  private xrayBtn!: HTMLButtonElement;
  private legendBtn!: HTMLButtonElement;
  private losQuickGroupEl!: HTMLDivElement;
  private losPinBtn!: HTMLButtonElement;
  private losClearBtn!: HTMLButtonElement;
  private auraPillsContainer!: HTMLDivElement;
  private deleteBtn!: HTMLButtonElement;
  private reportBugBtn!: HTMLButtonElement;
  private bugPopoverEl!: HTMLDivElement;
  private bugNoteInputEl!: HTMLInputElement;
  private bugMetaEl!: HTMLDivElement;
  private bugPopoverOpen = false;
  private testBenchBtn!: HTMLButtonElement;
  private benchPopoverEl!: HTMLDivElement;
  private benchBodyEl!: HTMLDivElement;
  private benchPopoverOpen = false;
  private activeBenchId: string | null = null;
  private quickStartGuideOpen = false;
  private callbacks: TopBarCallbacks;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks: TopBarCallbacks
  ) {
    this.root = container;
    this.store = store;
    this.callbacks = callbacks;

    this.buildDOM(callbacks);
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  isBugReportOpen(): boolean {
    return this.bugPopoverOpen;
  }

  closeBugReportPopover(): boolean {
    if (!this.bugPopoverOpen) return false;
    this.bugPopoverOpen = false;
    this.bugPopoverEl.classList.add("hidden");
    this.reportBugBtn.classList.remove("active");
    return true;
  }

  isTestBenchOpen(): boolean {
    return this.benchPopoverOpen;
  }

  closeTestBenchPopover(): boolean {
    if (!this.benchPopoverOpen) return false;
    this.benchPopoverOpen = false;
    this.benchPopoverEl.classList.add("hidden");
    this.testBenchBtn.classList.remove("active");
    return true;
  }

  setActiveBenchId(benchId: string | null): void {
    this.activeBenchId = benchId;
    this.testBenchBtn.classList.toggle("bench-loaded", Boolean(benchId));
    if (this.benchPopoverOpen) {
      this.renderBenchPopoverBody();
      this.positionBenchPopover();
    }
  }

  setQuickStartGuideOpen(open: boolean): void {
    this.quickStartGuideOpen = open;
    this.legendBtn.classList.toggle(
      "active",
      this.callbacks.onToggleQuickStartGuide ? open : this.store.isLegendOpen()
    );
  }

  private buildDOM(callbacks: TopBarCallbacks): void {
    const ruleset = this.store.getRuleset();

    this.root.innerHTML = `
      <div class="topbar-row topbar-row-1">
        <div class="topbar-cluster topbar-cluster-left">
          <button type="button" class="tb-btn tb-icon-btn" id="tb-toggle-left" title="Toggle Sandbox Spawner Drawer">
            ☰ Spawner
          </button>
          <div class="brand-title">
            <span class="brand-mark">☩</span>
            <span class="brand-name">TRENCH BOX</span>
            <span class="ruleset-badge" title="Trench Box ${APP_VERSION_BADGE_TEXT}">${APP_VERSION_BADGE_TEXT}</span>
          </div>
          <div class="tb-divider"></div>
          <button type="button" class="tb-btn tb-match-btn" id="tb-open-match-setup" title="Launch Scenario 1 (Claim No Man's Land) Match or Generate Seeded v1.1 Battlefield Terrain">
            ⚔ Match / Map Gen
          </button>
          <button type="button" class="tb-btn tb-import-btn" id="tb-import-warband" title="Import Trench Companion Warband (Clipboard Paste, Raw JSON, or .json File)">
            📥 Import Warband
          </button>
          <button type="button" class="tb-btn tb-bench-btn" id="tb-test-bench" title="Launch a pre-staged Proving Ground Test Bench (?bench=...)">
            🧪 Test Bench
          </button>
        </div>

        <div class="topbar-cluster topbar-cluster-right">
          <button type="button" class="tb-btn" id="tb-undo" title="Undo (Ctrl+Z)">
            ↶ Undo (0)
          </button>
          <button type="button" class="tb-btn" id="tb-redo" title="Redo (Ctrl+Y / Ctrl+Shift+Z)">
            ↷ Redo (0)
          </button>
          <div class="tb-divider"></div>
          <button type="button" class="tb-btn" id="tb-fit" title="Fit Battlefield to Viewport">
            ⊡ Fit
          </button>
          <span class="tb-readout" id="tb-zoom" title="Viewport Zoom">100%</span>
          <span class="tb-coords" id="tb-coords" title="Live Cursor World Coordinates (Inches)">
            X: --" &nbsp;Y: --"
          </span>
          <div class="tb-divider"></div>
          <button type="button" class="tb-btn tb-danger-subtle" id="tb-delete" title="Delete Selected Entity (Delete)">
            ✕ Delete
          </button>
          <button type="button" class="tb-btn tb-danger" id="tb-clear" title="Clear / Reset Table to Blank Board">
            Clear Table
          </button>
          <div class="tb-bug-anchor">
            <button type="button" class="tb-btn tb-bug-btn" id="tb-report-bug" title="Export compact replay JSON for Discord or GitHub bug reports">
              🐛 Report Bug
            </button>
          </div>
          <button type="button" class="tb-btn tb-icon-btn" id="tb-toggle-right" title="Toggle Right Inspector Sidebar">
            Inspector ☷
          </button>
        </div>
      </div>

      <div class="topbar-row topbar-row-2">
        <div class="topbar-cluster topbar-cluster-left">
          <span class="tb-section-label">Move:</span>
          <div class="segmented-group" role="group" aria-label="Movement Cap Mode">
            <button type="button" class="seg-btn" data-move-cap="clamp" title="Clamp dragged tokens to Move stat (Hold Shift mid-drag to bypass)">Clamp</button>
            <button type="button" class="seg-btn" data-move-cap="free" title="Free sandbox movement without Move stat clamping">Free</button>
          </div>
          <button type="button" class="tb-btn tb-toggle-pill active" id="tb-auto-z" data-hud-tip="Auto-Z: Snap dragged unit elevation (Z) to topmost terrain floor on drop">
            Auto-Z: ON
          </button>
          <button type="button" class="tb-btn tb-toggle-pill active" id="tb-assist" data-hud-tip="Smart Assist: Non-blocking Climb & 3&quot;+ Fall prompts on drop (Suppressed when Shift is held or Auto-Z is OFF)">
            Assist: ON
          </button>
          <button type="button" class="tb-btn tb-toggle-pill tb-referee-btn" id="tb-referee" title="Tabletop hand-of-God (Ctrl+Z safe): Unlock action lockouts, unactivated drags, and movement caps" data-hud-tip="Tabletop hand-of-God (Ctrl+Z safe): Unlock action lockouts, unactivated drags, and movement caps">
            ⚖ Referee
          </button>
          <div class="tb-divider"></div>
          <button type="button" class="tb-btn tb-toggle-pill" id="tb-melee-range" title="Show 3D ${ruleset.movement.meleeRangeInches}&quot; Melee engagement rings &amp; opposing tethers">
            ⚔ Melee ${ruleset.movement.meleeRangeInches}"
          </button>
          <span class="tb-section-label" title="2.5D LoS-True Threat Visibility &amp; Incoming Overwatch (Shortcut: T)">🎯 Threat (T):</span>
          <div class="segmented-group" id="tb-threat-mode-group" role="group" aria-label="2.5D LoS Threat Display Mode (Shortcut: T)">
            <button type="button" class="seg-btn" data-threat-mode="off" title="Hide 2.5D Threat overlay (Shortcut: T)">Off</button>
            <button type="button" class="seg-btn" data-threat-mode="selected" title="Selected: Single-Model 2.5D LoS visibility wash &amp; max range (click friendly OR enemy to inspect — Shortcut: T)">Selected</button>
            <button type="button" class="seg-btn" data-threat-mode="all" title="All: Unified Enemy 2.5D LoS Killzone wash + live incoming overwatch lines (Shortcut: T)">All</button>
          </div>
          <button type="button" class="tb-btn tb-toggle-pill active" id="tb-move-los" title="Live Two-Stage Ranged Sightlines while dragging or staging movement: solid = Short Range / Ignore Long Range, dashed = Long Range (-1D), amber = Dash Scout (Shortcut: L)">
            👁 Move LoS (L)
          </button>
          <button type="button" class="tb-btn tb-toggle-pill" id="tb-xray" title="Tactical X-Ray &amp; Elevation View: Wireframe tall walls/roofs, elevation tier colors, 1&quot; ledge rims &amp; Open/Sheer climb edges (Shortcut: Tab toggle / Hold V)">
            👁 X-Ray (Tab)
          </button>
          <div class="tb-los-quick hidden" id="tb-los-quick">
            <button type="button" class="tb-btn tb-toggle-pill" id="tb-los-pin" title="Pin active 2.5D Sightline across clicks &amp; drags">
              📌 Pin LoS
            </button>
            <button type="button" class="tb-btn" id="tb-los-clear" title="Clear active 2.5D Sightline (Esc)">
              ✕ LoS
            </button>
          </div>
        </div>

        <div class="topbar-cluster topbar-cluster-right">
          <span class="tb-section-label" title="Canvas Terrain &amp; Objective Labels (Shortcut: C)">🏷 Labels:</span>
          <div class="segmented-group" role="group" aria-label="Canvas Label Density Mode (Shortcut: C)">
            <button type="button" class="seg-btn" data-label-mode="clean" title="Clean (Default — Shortcut: C): Hide terrain nameplates &amp; micro-pills until hovered, zoomed in, or within 6.5&quot; spotlight; show compact ⊕ OBJ medallions">Clean</button>
            <button type="button" class="seg-btn" data-label-mode="tactical" title="Tactical (Shortcut: C): Show ⊕ OBJ 1..5 &amp; Z +X&quot; elevation badges board-wide; keep nameplates &amp; aperture pills spotlight/zoom-gated">Tactical</button>
            <button type="button" class="seg-btn" data-label-mode="full" title="Full (Shortcut: C): Show all terrain nameplates, Floor • Block subtitles, and aperture pills">Full</button>
          </div>
          <button type="button" class="tb-btn tb-toggle-pill" id="tb-legend" title="60-Second Starter Guide, Hotkeys &amp; 2.5D Map Legend (Shortcut: ?)">
            🗺 Help / Legend (?)
          </button>
          <div class="tb-divider"></div>
          <span class="tb-section-label">Auras:</span>
          <div class="segmented-group" role="group" aria-label="Aura Display Mode (Auto-defaults to Selected when >8 units on board)">
            <button type="button" class="seg-btn" data-aura-mode="selected" title="Decluttered: Show auras only for Selected &amp; Hovered units">Selected</button>
            <button type="button" class="seg-btn" data-aura-mode="all" title="Show all active unit auras on board">All</button>
            <button type="button" class="seg-btn" data-aura-mode="off" title="Hide all aura rings">Off</button>
          </div>
          <div class="aura-pills" id="tb-aura-pills"></div>
        </div>
      </div>
    `;

    this.bugPopoverEl = document.createElement("div");
    this.bugPopoverEl.id = "tb-bug-popover";
    this.bugPopoverEl.className = "tb-bug-popover bug-report-popover hidden";
    this.bugPopoverEl.setAttribute("role", "dialog");
    this.bugPopoverEl.setAttribute("aria-label", "Report Bug & Export Replay");
    this.bugPopoverEl.innerHTML = `
      <div class="tb-bug-head">
        <strong>🐛 Report Bug (${APP_VERSION_BADGE_TEXT})</strong>
        <button type="button" id="tb-bug-close" class="mini-btn" title="Close (Esc)">✕</button>
      </div>
      <div class="tb-bug-meta" id="tb-bug-meta"></div>
      <label class="tb-bug-note-wrap">
        <span class="rs-micro-hint">Optional 1-line note:</span>
        <input
          type="text"
          id="tb-bug-note"
          class="field-input tb-bug-note-input"
          maxlength="160"
          placeholder="e.g. Bot skipped shot on Turn 2..."
        />
      </label>
      <div class="tb-bug-actions">
        <button type="button" id="tb-bug-copy" class="action-btn primary-btn compact-btn">
          📋 Copy Bug Replay
        </button>
        <div class="tb-bug-secondary-row">
          <button type="button" id="tb-bug-download" class="action-btn secondary-btn compact-btn">
            💾 Download .json
          </button>
          <button type="button" id="tb-bug-github" class="action-btn ghost-btn compact-btn">
            ↗ Open GitHub Issue
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(this.bugPopoverEl);

    this.benchPopoverEl = document.createElement("div");
    this.benchPopoverEl.id = "tb-bench-popover";
    this.benchPopoverEl.className = "tb-bench-popover hidden";
    this.benchPopoverEl.setAttribute("role", "dialog");
    this.benchPopoverEl.setAttribute("aria-label", "Proving Grounds Test Benches");
    this.benchPopoverEl.innerHTML = `
      <div class="tb-bug-head tb-bench-head">
        <strong>🧪 Proving Grounds — Test Benches</strong>
        <button type="button" id="tb-bench-close" class="mini-btn" title="Close (Esc)">✕</button>
      </div>
      <div class="tb-bench-body" id="tb-bench-body"></div>
    `;
    document.body.appendChild(this.benchPopoverEl);

    this.undoBtn = this.root.querySelector<HTMLButtonElement>("#tb-undo")!;
    this.redoBtn = this.root.querySelector<HTMLButtonElement>("#tb-redo")!;
    this.zoomEl = this.root.querySelector<HTMLSpanElement>("#tb-zoom")!;
    this.coordsEl = this.root.querySelector<HTMLSpanElement>("#tb-coords")!;
    this.auraPillsContainer =
      this.root.querySelector<HTMLDivElement>("#tb-aura-pills")!;
    this.deleteBtn = this.root.querySelector<HTMLButtonElement>("#tb-delete")!;
    this.autoZBtn = this.root.querySelector<HTMLButtonElement>("#tb-auto-z")!;
    this.assistBtn = this.root.querySelector<HTMLButtonElement>("#tb-assist")!;
    this.refereeBtn = this.root.querySelector<HTMLButtonElement>("#tb-referee")!;
    this.meleeRangeBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-melee-range")!;
    this.moveLosBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-move-los")!;
    this.xrayBtn = this.root.querySelector<HTMLButtonElement>("#tb-xray")!;
    this.legendBtn = this.root.querySelector<HTMLButtonElement>("#tb-legend")!;
    this.losQuickGroupEl =
      this.root.querySelector<HTMLDivElement>("#tb-los-quick")!;
    this.losPinBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-los-pin")!;
    this.losClearBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-los-clear")!;
    this.reportBugBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-report-bug")!;
    this.bugNoteInputEl =
      this.bugPopoverEl.querySelector<HTMLInputElement>("#tb-bug-note")!;
    this.bugMetaEl =
      this.bugPopoverEl.querySelector<HTMLDivElement>("#tb-bug-meta")!;
    this.testBenchBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-test-bench")!;
    this.benchBodyEl =
      this.benchPopoverEl.querySelector<HTMLDivElement>("#tb-bench-body")!;

    this.testBenchBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeBugReportPopover();
      this.benchPopoverOpen = !this.benchPopoverOpen;
      this.benchPopoverEl.classList.toggle("hidden", !this.benchPopoverOpen);
      this.testBenchBtn.classList.toggle("active", this.benchPopoverOpen);
      if (this.benchPopoverOpen) {
        this.renderBenchPopoverBody();
        this.positionBenchPopover();
      }
    });

    this.benchPopoverEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.benchPopoverEl.addEventListener("click", (e) => e.stopPropagation());

    this.benchPopoverEl
      .querySelector<HTMLButtonElement>("#tb-bench-close")!
      .addEventListener("click", () => this.closeTestBenchPopover());

    this.reportBugBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeTestBenchPopover();
      this.bugPopoverOpen = !this.bugPopoverOpen;
      this.bugPopoverEl.classList.toggle("hidden", !this.bugPopoverOpen);
      this.reportBugBtn.classList.toggle("active", this.bugPopoverOpen);
      if (this.bugPopoverOpen) {
        this.refreshBugPopoverMeta();
        this.positionBugPopover();
        this.bugNoteInputEl.focus();
      }
    });

    this.bugPopoverEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.bugPopoverEl.addEventListener("click", (e) => e.stopPropagation());

    this.bugPopoverEl
      .querySelector<HTMLButtonElement>("#tb-bug-close")!
      .addEventListener("click", () => this.closeBugReportPopover());

    this.bugNoteInputEl.addEventListener("input", () => {
      if (this.bugPopoverOpen) this.refreshBugPopoverMeta();
    });

    this.bugPopoverEl
      .querySelector<HTMLButtonElement>("#tb-bug-copy")!
      .addEventListener("click", async () => {
        const bundle = buildBugReportBundle(
          this.store.getState(),
          this.bugNoteInputEl.value,
          this.store.getRuleset()
        );
        const payload = serializeBugReportBundle(bundle);
        try {
          await navigator.clipboard.writeText(payload);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = payload;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        this.callbacks.onToast?.(
          "Bug replay copied — hit Ctrl+V in Discord (auto-attaches as message.txt) or GitHub.",
          "success"
        );
        this.closeBugReportPopover();
      });

    this.bugPopoverEl
      .querySelector<HTMLButtonElement>("#tb-bug-download")!
      .addEventListener("click", () => {
        const bundle = buildBugReportBundle(
          this.store.getState(),
          this.bugNoteInputEl.value,
          this.store.getRuleset()
        );
        const payload = serializeBugReportBundle(bundle);
        const filename = buildBugReportFilename(bundle);
        const blob = new Blob([payload], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        this.callbacks.onToast?.(`Downloaded ${filename}`, "info");
        this.closeBugReportPopover();
      });

    this.bugPopoverEl
      .querySelector<HTMLButtonElement>("#tb-bug-github")!
      .addEventListener("click", () => {
        const bundle = buildBugReportBundle(
          this.store.getState(),
          this.bugNoteInputEl.value,
          this.store.getRuleset()
        );
        const url = buildGitHubIssueUrl(bundle);
        window.open(url, "_blank", "noopener,noreferrer");
        this.callbacks.onToast?.(
          "Opened GitHub Issue template — paste (Ctrl+V) or attach your copied replay JSON.",
          "info"
        );
      });

    window.addEventListener("resize", () => {
      if (this.bugPopoverOpen) {
        this.positionBugPopover();
      }
      if (this.benchPopoverOpen) {
        this.positionBenchPopover();
      }
    });

    document.addEventListener("click", (e) => {
      const target = e.target as Node | null;
      if (
        this.bugPopoverOpen &&
        target &&
        !this.bugPopoverEl.contains(target) &&
        !this.reportBugBtn.contains(target)
      ) {
        this.closeBugReportPopover();
      }
      if (
        this.benchPopoverOpen &&
        target &&
        !this.benchPopoverEl.contains(target) &&
        !this.testBenchBtn.contains(target)
      ) {
        this.closeTestBenchPopover();
      }
    });

    this.autoZBtn.addEventListener("click", () =>
      this.store.toggleAutoSnapZ()
    );
    this.assistBtn.addEventListener("click", () =>
      this.store.toggleAssistEnabled()
    );
    this.refereeBtn.addEventListener("click", () =>
      this.store.toggleRefereeOverride()
    );
    this.meleeRangeBtn.addEventListener("click", () =>
      this.store.toggleShowMeleeRange()
    );
    this.moveLosBtn.addEventListener("click", () =>
      this.store.toggleShowMoveLoS()
    );
    this.xrayBtn.addEventListener("click", () => this.store.toggleXRay());
    this.legendBtn.addEventListener("click", () => {
      if (this.callbacks.onToggleQuickStartGuide) {
        this.callbacks.onToggleQuickStartGuide();
      } else {
        this.store.toggleLegend();
      }
    });
    this.losPinBtn.addEventListener("click", () =>
      this.store.toggleLoSPinned()
    );
    this.losClearBtn.addEventListener("click", () =>
      this.store.clearLoSPair()
    );

    this.root
      .querySelector<HTMLButtonElement>("#tb-toggle-left")!
      .addEventListener("click", () => callbacks.onToggleLeftDrawer());

    this.root
      .querySelector<HTMLButtonElement>("#tb-open-match-setup")!
      .addEventListener("click", () => callbacks.onOpenMatchSetup());

    this.root
      .querySelector<HTMLButtonElement>("#tb-import-warband")!
      .addEventListener("click", () => callbacks.onOpenWarbandImport());

    this.root
      .querySelector<HTMLButtonElement>("#tb-toggle-right")!
      .addEventListener("click", () => callbacks.onToggleRightSidebar());

    this.undoBtn.addEventListener("click", () => this.store.undo());
    this.redoBtn.addEventListener("click", () => this.store.redo());

    this.root
      .querySelector<HTMLButtonElement>("#tb-fit")!
      .addEventListener("click", () => callbacks.onFitBoard());

    this.deleteBtn.addEventListener("click", () =>
      this.store.deleteSelectedEntity()
    );

    this.root
      .querySelector<HTMLButtonElement>("#tb-clear")!
      .addEventListener("click", () => callbacks.onRequestClearTable());

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-aura-mode]")
      .forEach((btn) => {
        const mode = btn.dataset.auraMode as AuraDisplayMode;
        this.auraModeBtns.set(mode, btn);
        btn.addEventListener("click", () =>
          this.store.setAuraMode(mode, true)
        );
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-move-cap]")
      .forEach((btn) => {
        const mode = btn.dataset.moveCap as MoveCapMode;
        this.moveCapBtns.set(mode, btn);
        btn.addEventListener("click", () => this.store.setMoveCapMode(mode));
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-label-mode]")
      .forEach((btn) => {
        const mode = btn.dataset.labelMode as CanvasLabelMode;
        this.labelModeBtns.set(mode, btn);
        btn.addEventListener("click", () => this.store.setLabelMode(mode));
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-threat-mode]")
      .forEach((btn) => {
        const mode = btn.dataset.threatMode as ThreatDisplayMode;
        this.threatModeBtns.set(mode, btn);
        btn.addEventListener("click", () => this.store.setThreatMode(mode));
      });
  }

  updateTelemetry(telemetry: ViewportTelemetry): void {
    this.zoomEl.textContent = `${telemetry.zoomPercent}%`;
    if (!telemetry.cursorWorld) {
      this.coordsEl.textContent = `X: --"  Y: --"`;
      this.coordsEl.classList.remove("out-of-bounds");
      return;
    }
    const xStr = telemetry.cursorWorld.x.toFixed(2);
    const yStr = telemetry.cursorWorld.y.toFixed(2);
    this.coordsEl.textContent = `X: ${xStr}"  Y: ${yStr}"`;
    this.coordsEl.classList.toggle("out-of-bounds", !telemetry.inBounds);
  }

  private positionBugPopover(): void {
    const anchorRect = this.reportBugBtn.getBoundingClientRect();
    const popRect = this.bugPopoverEl.getBoundingClientRect();
    const popW = popRect.width > 0 ? popRect.width : 320;
    const popH = popRect.height > 0 ? popRect.height : 220;
    const pos = computeClampedBugPopoverPosition({
      anchorRect,
      popoverWidth: popW,
      popoverHeight: popH,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align: "right",
    });
    this.bugPopoverEl.style.left = `${pos.left}px`;
    this.bugPopoverEl.style.top = `${pos.top}px`;
  }

  private positionBenchPopover(): void {
    const anchorRect = this.testBenchBtn.getBoundingClientRect();
    const popRect = this.benchPopoverEl.getBoundingClientRect();
    const popW = popRect.width > 0 ? popRect.width : 420;
    const popH = popRect.height > 0 ? popRect.height : 340;
    const pos = computeClampedBugPopoverPosition({
      anchorRect,
      popoverWidth: popW,
      popoverHeight: popH,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      align: "left",
    });
    this.benchPopoverEl.style.left = `${pos.left}px`;
    this.benchPopoverEl.style.top = `${pos.top}px`;
  }

  private renderBenchPopoverBody(): void {
    const activeBench = this.activeBenchId
      ? getProvingGroundBench(this.activeBenchId)
      : undefined;

    const resetHtml = activeBench
      ? `
        <div class="tb-bench-reset-row">
          <div class="tb-bench-reset-meta">
            <span class="tb-bench-active-pill">ACTIVE</span>
            <span>${escapeHtml(activeBench.title)} (<code>?bench=${escapeHtml(
          activeBench.id
        )}</code>)</span>
          </div>
          <button
            type="button"
            id="tb-bench-reset-current"
            class="action-btn secondary-btn compact-btn"
            title="Restore ${escapeHtml(activeBench.title)} back to clean Turn 1 Activation 1 (Ctrl+Z undoable)"
          >
            ↺ Reset Current Bench
          </button>
        </div>
      `
      : "";

    const cardsHtml = PROVING_GROUND_BENCHES.map((bench) => {
      const isActive = bench.id === this.activeBenchId;
      const stepsHtml = bench.tourSteps
        .map(
          (step, idx) => `
          <li>
            <button
              type="button"
              class="tb-bench-step-btn"
              data-bench-step-bench="${escapeHtml(bench.id)}"
              data-bench-step-idx="${idx}"
              title="${escapeHtml(`${step.stationLabel}: ${step.title} — Expect: ${step.expect}`)}"
            >
              <span class="tb-bench-step-num">${idx + 1}.</span>
              <span class="tb-bench-step-text">
                <strong>${escapeHtml(step.title)}</strong>
                <span class="tb-bench-step-sep">—</span>
                <span class="tb-bench-step-exp">${escapeHtml(step.expect)}</span>
              </span>
            </button>
          </li>
        `
        )
        .join("");
      return `
        <div class="tb-bench-card ${isActive ? "is-active" : ""}">
          <div class="tb-bench-card-head">
            <div class="tb-bench-card-titles">
              <div class="tb-bench-card-title">
                ${escapeHtml(bench.title)}
                <code class="tb-bench-id-tag">?bench=${escapeHtml(bench.id)}</code>
              </div>
              <div class="tb-bench-card-sub">${escapeHtml(bench.subtitle)}</div>
            </div>
            <button
              type="button"
              class="action-btn primary-btn compact-btn tb-bench-load-btn"
              data-bench-load="${escapeHtml(bench.id)}"
            >
              ${isActive ? "↺ Reload" : "▶ Load Bench"}
            </button>
          </div>
          <ol class="tb-bench-step-list">${stepsHtml}</ol>
        </div>
      `;
    }).join("");

    this.benchBodyEl.innerHTML = `${resetHtml}<div class="tb-bench-list">${cardsHtml}</div>`;

    const resetBtn = this.benchBodyEl.querySelector<HTMLButtonElement>(
      "#tb-bench-reset-current"
    );
    if (resetBtn && activeBench) {
      resetBtn.addEventListener("click", () => {
        this.callbacks.onLoadProvingGroundBench?.(activeBench.id, {
          isReset: true,
          stepIndex: 0,
        });
        this.closeTestBenchPopover();
      });
    }

    this.benchBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-bench-load]")
      .forEach((btn) => {
        const id = btn.dataset.benchLoad;
        if (!id) return;
        btn.addEventListener("click", () => {
          this.callbacks.onLoadProvingGroundBench?.(id, {
            isReset: id === this.activeBenchId,
            stepIndex: 0,
          });
          this.closeTestBenchPopover();
        });
      });

    this.benchBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-bench-step-bench]")
      .forEach((btn) => {
        const id = btn.dataset.benchStepBench;
        const idxRaw = Number.parseInt(btn.dataset.benchStepIdx ?? "0", 10);
        if (!id || !Number.isFinite(idxRaw)) return;
        btn.addEventListener("click", () => {
          this.callbacks.onLoadProvingGroundBench?.(id, {
            isReset: false,
            stepIndex: idxRaw,
          });
          this.closeTestBenchPopover();
        });
      });
  }

  private refreshBugPopoverMeta(): void {
    const bundle = buildBugReportBundle(
      this.store.getState(),
      this.bugNoteInputEl.value,
      this.store.getRuleset()
    );
    const bytes = serializeBugReportBundle(bundle).length;
    const kb = (bytes / 1024).toFixed(1);
    const seedLabel =
      bundle.seed !== null ? `Seed ${bundle.seed}` : "Sandbox (custom)";
    this.bugMetaEl.textContent = `${seedLabel} • T${bundle.turn} ${bundle.phase} • ${bundle.actionLog.length} actions • ${bundle.unitsSnapshot.length} units • ${kb} KB`;
  }

  private syncFromStore(): void {
    if (this.bugPopoverOpen) {
      this.refreshBugPopoverMeta();
    }
    const undoCount = this.store.getUndoCount();
    const redoCount = this.store.getRedoCount();
    this.undoBtn.textContent = `↶ Undo (${undoCount})`;
    this.undoBtn.disabled = !this.store.canUndo();
    this.redoBtn.textContent = `↷ Redo (${redoCount})`;
    this.redoBtn.disabled = !this.store.canRedo();

    this.deleteBtn.disabled = !this.store.canDeleteSelection();

    const activeMode = this.store.getAuraMode();
    for (const [mode, btn] of this.auraModeBtns.entries()) {
      btn.classList.toggle("active", mode === activeMode);
    }

    const activeMoveCap = this.store.getMoveCapMode();
    for (const [mode, btn] of this.moveCapBtns.entries()) {
      btn.classList.toggle("active", mode === activeMoveCap);
    }

    const activeLabelMode = this.store.getLabelMode();
    for (const [mode, btn] of this.labelModeBtns.entries()) {
      btn.classList.toggle("active", mode === activeLabelMode);
    }

    const autoZ = this.store.getAutoSnapZ();
    this.autoZBtn.textContent = autoZ ? "Auto-Z: ON" : "Auto-Z: OFF";
    this.autoZBtn.classList.toggle("active", autoZ);

    const assistOn = this.store.getAssistEnabled();
    this.assistBtn.textContent = assistOn ? "Assist: ON" : "Assist: OFF";
    this.assistBtn.classList.toggle("active", assistOn);

    const refereeOn = this.store.getRefereeOverride();
    this.refereeBtn.textContent = refereeOn ? "⚖ Referee: ON" : "⚖ Referee";
    this.refereeBtn.classList.toggle("active", refereeOn);

    const meleeOn = this.store.getShowMeleeRange();
    this.meleeRangeBtn.classList.toggle("active", meleeOn);

    const activeThreatMode = this.store.getThreatMode();
    for (const [mode, btn] of this.threatModeBtns.entries()) {
      btn.classList.toggle("active", mode === activeThreatMode);
    }

    const moveLosOn = this.store.getShowMoveLoS();
    this.moveLosBtn.classList.toggle("active", moveLosOn);

    const xrayOn = this.store.isXRayActive();
    this.xrayBtn.classList.toggle("active", xrayOn);

    const legendOn = this.callbacks.onToggleQuickStartGuide
      ? this.quickStartGuideOpen
      : this.store.isLegendOpen();
    this.legendBtn.classList.toggle("active", legendOn);

    const hasLoS = Boolean(this.store.getLoSPair());
    const losPinned = this.store.getLoSPinned();
    this.losQuickGroupEl.classList.toggle("hidden", !hasLoS);
    this.losPinBtn.classList.toggle("active", losPinned);
    this.losPinBtn.textContent = losPinned ? "📌 Pinned" : "📌 Pin LoS";

    // Auto-generate dynamic radius filter pills from active board tokens
    const radii = this.store.getActiveBoardAuraRadii();
    this.auraPillsContainer.innerHTML = "";
    if (radii.length === 0) {
      const empty = document.createElement("span");
      empty.className = "aura-empty-hint";
      empty.textContent = "No token auras";
      this.auraPillsContainer.appendChild(empty);
    } else {
      for (const r of radii) {
        const enabled = this.store.isAuraRadiusEnabled(r);
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = `aura-radius-pill ${enabled ? "active" : "muted"}`;
        pill.textContent = `${r}"`;
        pill.title = `Toggle ${r}" base-edge aura rings`;
        pill.addEventListener("click", () =>
          this.store.toggleAuraRadiusFilter(r)
        );
        this.auraPillsContainer.appendChild(pill);
      }
    }
  }
}
