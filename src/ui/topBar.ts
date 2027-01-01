import type { ViewportTelemetry } from "../engine/canvas";
import type { EngineStore } from "../engine/state";
import type {
  AuraDisplayMode,
  CanvasLabelMode,
  MatchState,
  MoveCapMode,
  ThreatDisplayMode,
} from "../engine/types";
import {
  APP_VERSION_BADGE_TEXT,
  buildBugReportFilename,
  getProvingGroundBench,
  PROVING_GROUND_BENCHES,
  serializeBugReportBundle,
} from "../rulesets/v1_0";
import { renderBenchPopoverStepListHtml } from "./benchTourBar";
import {
  buildBugReportPayload,
  submitBugReportToRelay,
  type BugReportPayload,
  type SubmitBugReportOptions,
  type SubmitBugReportResult,
} from "./bugReport";
import type { ToastTone } from "./rightSidebar";
import {
  cycleFxSpeedMode,
  formatFxSpeedButtonLabel,
  formatFxSpeedTooltip,
  getFxSpeedMode,
  subscribeFxSpeed,
  type FxSpeedMode,
} from "./fxSpeed";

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

const STANDARD_AURA_RADII = [1, 3, 4, 6, 8] as const;

export function isMatchPastTerrainReview(state: MatchState): boolean {
  const phase = state.scenarioState?.phase ?? null;
  return Boolean(
    state.matchConfig && phase !== null && phase !== "terrain_review"
  );
}

export interface TopBarCallbacks {
  onFitBoard: () => void;
  onToggleLeftDrawer?: () => void;
  onToggleRightSidebar?: () => void;
  onRequestClearTable: () => void;
  onOpenWarbandImport: () => void;
  onOpenMatchSetup: () => void;
  onToggleQuickStartGuide?: () => void;
  onToggleContextualHelp?: () => void;
  onLoadProvingGroundBench?: (
    benchId: string,
    opts?: { isReset?: boolean; stepIndex?: number }
  ) => void;
  onSubmitBugReport?: (
    payload: BugReportPayload,
    options?: SubmitBugReportOptions
  ) => Promise<SubmitBugReportResult>;
  onToast?: (message: string, tone?: ToastTone) => void;
}

export class TopBar {
  public static readonly CLEAR_CONFIRM_TIMEOUT_MS = 4000;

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
  private fxSpeedBtn!: HTMLButtonElement;
  private legendBtn!: HTMLButtonElement;
  private losQuickGroupEl!: HTMLDivElement;
  private losPinBtn!: HTMLButtonElement;
  private losClearBtn!: HTMLButtonElement;
  private auraPillsContainer!: HTMLDivElement;
  private matchSetupBtn!: HTMLButtonElement;
  private matchSetupConfirmArmed = false;
  private matchSetupConfirmTimerId: ReturnType<typeof setTimeout> | null = null;
  private deleteBtn!: HTMLButtonElement;
  private clearBtn!: HTMLButtonElement;
  private clearConfirmArmed = false;
  private clearConfirmTimerId: ReturnType<typeof setTimeout> | null = null;
  private reportBugBtn!: HTMLButtonElement;
  private bugPopoverEl!: HTMLDivElement;
  private bugTitleInputEl!: HTMLInputElement;
  private bugNotesInputEl!: HTMLTextAreaElement;
  private bugReporterInputEl!: HTMLInputElement;
  private bugWebsiteInputEl!: HTMLInputElement;
  private bugMetaEl!: HTMLDivElement;
  private bugSubmitBtn!: HTMLButtonElement;
  private bugCopyBtn!: HTMLButtonElement;
  private bugDownloadBtn!: HTMLButtonElement;
  private bugStatusEl!: HTMLDivElement;
  private bugSubmitInFlight = false;
  private bugBtnResetTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private bugStatusResetTimer: ReturnType<typeof setTimeout> | null = null;
  private bugPopoverOpen = false;
  private testBenchBtn!: HTMLButtonElement;
  private benchPopoverEl!: HTMLDivElement;
  private benchBodyEl!: HTMLDivElement;
  private benchPopoverOpen = false;
  private activeBenchId: string | null = null;
  private quickStartGuideOpen = false;
  private contextualHelpOpen = false;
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
    this.syncFxSpeedButton(getFxSpeedMode());
    subscribeFxSpeed((mode) => this.syncFxSpeedButton(mode));
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  isBugReportOpen(): boolean {
    return this.bugPopoverOpen;
  }

  private clearBugFeedbackTimers(): void {
    const cancel =
      typeof window !== "undefined" && typeof window.clearTimeout === "function"
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    for (const timer of this.bugBtnResetTimers.values()) {
      cancel(timer);
    }
    this.bugBtnResetTimers.clear();
    if (this.bugStatusResetTimer !== null) {
      cancel(this.bugStatusResetTimer);
      this.bugStatusResetTimer = null;
    }
    if (this.bugSubmitBtn && !this.bugSubmitInFlight) {
      this.bugSubmitBtn.textContent = "🚀 Submit Bug to GitHub";
      this.bugSubmitBtn.disabled = false;
    }
    if (this.bugCopyBtn) this.bugCopyBtn.textContent = "📋 Copy JSON";
    if (this.bugDownloadBtn) this.bugDownloadBtn.textContent = "💾 Download .json";
    if (this.bugStatusEl) {
      this.bugStatusEl.textContent = "";
      this.bugStatusEl.classList.add("hidden");
    }
  }

  private flashBugButtonLabel(
    key: string,
    btn: HTMLButtonElement,
    tempLabel: string,
    defaultLabel: string,
    durationMs = 2500
  ): void {
    const cancel =
      typeof window !== "undefined" && typeof window.clearTimeout === "function"
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    const schedule =
      typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout.bind(window)
        : setTimeout;
    const prev = this.bugBtnResetTimers.get(key);
    if (prev !== undefined) cancel(prev);
    btn.textContent = tempLabel;
    const timer = schedule(() => {
      this.bugBtnResetTimers.delete(key);
      btn.textContent = defaultLabel;
    }, durationMs);
    this.bugBtnResetTimers.set(key, timer);
  }

  private showBugStatus(
    message: string,
    tone: ToastTone = "info",
    durationMs: number | null = 4000
  ): void {
    const cancel =
      typeof window !== "undefined" && typeof window.clearTimeout === "function"
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    const schedule =
      typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout.bind(window)
        : setTimeout;
    if (this.bugStatusResetTimer !== null) {
      cancel(this.bugStatusResetTimer);
      this.bugStatusResetTimer = null;
    }
    this.bugStatusEl.textContent = message;
    this.bugStatusEl.dataset.tone = tone;
    this.bugStatusEl.classList.remove("hidden");
    if (durationMs !== null && durationMs > 0) {
      this.bugStatusResetTimer = schedule(() => {
        this.bugStatusResetTimer = null;
        this.bugStatusEl.textContent = "";
        this.bugStatusEl.classList.add("hidden");
      }, durationMs);
    }
  }

  private showBugSubmittedSuccess(issueNumber: number, issueUrl: string): void {
    const cancel =
      typeof window !== "undefined" && typeof window.clearTimeout === "function"
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    if (this.bugStatusResetTimer !== null) {
      cancel(this.bugStatusResetTimer);
      this.bugStatusResetTimer = null;
    }
    const safeUrl = /^https:\/\//i.test(issueUrl) ? issueUrl : "";
    const linkHtml = safeUrl
      ? ` <a class="tb-bug-issue-link" href="${escapeHtml(
          safeUrl
        )}" target="_blank" rel="noopener noreferrer">Open on GitHub ↗</a>`
      : "";
    this.bugStatusEl.innerHTML = `<span>✓ Submitted as Issue #${Math.trunc(
      issueNumber
    )}</span>${linkHtml}`;
    this.bugStatusEl.dataset.tone = "success";
    this.bugStatusEl.classList.remove("hidden");
  }

  private buildCurrentBugPayload(): BugReportPayload {
    return buildBugReportPayload(this.store.getState(), {
      ruleset: this.store.getRuleset(),
      title: this.bugTitleInputEl.value,
      notes: this.bugNotesInputEl.value,
      reporter: this.bugReporterInputEl.value,
    });
  }

  private copyTextSyncInGesture(text: string): void {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    if (
      typeof document !== "undefined" &&
      typeof document.execCommand === "function"
    ) {
      try {
        const active = document.activeElement as HTMLElement | null;
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        ta.style.pointerEvents = "none";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        if (active && typeof active.focus === "function") {
          active.focus();
        }
      } catch {
        // Ignore synchronous fallback errors when clipboard API already succeeded.
      }
    }
  }

  closeBugReportPopover(): boolean {
    if (!this.bugPopoverOpen) return false;
    this.bugPopoverOpen = false;
    this.bugPopoverEl.classList.add("hidden");
    this.reportBugBtn.classList.remove("active");
    this.clearBugFeedbackTimers();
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

  isMatchSetupConfirmArmed(): boolean {
    return this.matchSetupConfirmArmed;
  }

  disarmMatchSetupConfirm(): boolean {
    const wasArmed = this.matchSetupConfirmArmed;
    if (this.matchSetupConfirmTimerId !== null) {
      const cancel =
        typeof window !== "undefined" &&
        typeof window.clearTimeout === "function"
          ? window.clearTimeout.bind(window)
          : clearTimeout;
      cancel(this.matchSetupConfirmTimerId);
      this.matchSetupConfirmTimerId = null;
    }
    this.matchSetupConfirmArmed = false;
    if (this.matchSetupBtn) {
      this.matchSetupBtn.textContent = "⚔ Match / Map Gen";
      this.matchSetupBtn.classList.remove("is-confirm-armed");
      this.matchSetupBtn.setAttribute("aria-pressed", "false");
      this.matchSetupBtn.title =
        "Open Live Pre-Game Match Setup & Seeded v1.1 Map Generator in Left Dock";
    }
    return wasArmed;
  }

  private armMatchSetupConfirm(): void {
    if (this.matchSetupConfirmTimerId !== null) {
      const cancel =
        typeof window !== "undefined" &&
        typeof window.clearTimeout === "function"
          ? window.clearTimeout.bind(window)
          : clearTimeout;
      cancel(this.matchSetupConfirmTimerId);
      this.matchSetupConfirmTimerId = null;
    }
    this.matchSetupConfirmArmed = true;
    this.matchSetupBtn.textContent = "Confirm New Match Setup?";
    this.matchSetupBtn.classList.add("is-confirm-armed");
    this.matchSetupBtn.setAttribute("aria-pressed", "true");
    this.matchSetupBtn.title =
      "Click again within 4s to reset the active match into Pre-Game Terrain Review (Esc to cancel, Ctrl+Z undoable)";
    const schedule =
      typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.matchSetupConfirmTimerId = schedule(() => {
      this.matchSetupConfirmTimerId = null;
      this.disarmMatchSetupConfirm();
    }, TopBar.CLEAR_CONFIRM_TIMEOUT_MS);
  }

  isClearConfirmArmed(): boolean {
    return this.clearConfirmArmed;
  }

  disarmClearConfirm(): boolean {
    const wasArmed = this.clearConfirmArmed;
    if (this.clearConfirmTimerId !== null) {
      const cancel =
        typeof window !== "undefined" &&
        typeof window.clearTimeout === "function"
          ? window.clearTimeout.bind(window)
          : clearTimeout;
      cancel(this.clearConfirmTimerId);
      this.clearConfirmTimerId = null;
    }
    this.clearConfirmArmed = false;
    if (this.clearBtn) {
      this.clearBtn.textContent = "Clear";
      this.clearBtn.classList.remove("is-confirm-armed");
      this.clearBtn.setAttribute("aria-pressed", "false");
      this.clearBtn.title =
        "Clear / Reset Table to Blank Board (Ctrl+Z undoable)";
    }
    return wasArmed;
  }

  private isActiveMatchRequiringClearConfirm(): boolean {
    const st = this.store.getState();
    return Boolean(
      st.matchConfig &&
        (Object.keys(st.units).length > 0 || st.terrain.length > 0)
    );
  }

  private armClearConfirm(): void {
    if (this.clearConfirmTimerId !== null) {
      const cancel =
        typeof window !== "undefined" &&
        typeof window.clearTimeout === "function"
          ? window.clearTimeout.bind(window)
          : clearTimeout;
      cancel(this.clearConfirmTimerId);
      this.clearConfirmTimerId = null;
    }
    this.clearConfirmArmed = true;
    this.clearBtn.textContent = "Confirm Clear?";
    this.clearBtn.classList.add("is-confirm-armed");
    this.clearBtn.setAttribute("aria-pressed", "true");
    this.clearBtn.title =
      "Click again within 4s to clear the active match (Esc to cancel, Ctrl+Z undoable)";
    const schedule =
      typeof window !== "undefined" && typeof window.setTimeout === "function"
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.clearConfirmTimerId = schedule(() => {
      this.clearConfirmTimerId = null;
      this.disarmClearConfirm();
    }, TopBar.CLEAR_CONFIRM_TIMEOUT_MS);
  }

  private executeClearTable(): void {
    const modalConfirmBtn =
      typeof document !== "undefined"
        ? document.querySelector<HTMLButtonElement>("#modal-confirm-clear")
        : null;
    if (modalConfirmBtn) {
      modalConfirmBtn.click();
      return;
    }
    this.callbacks.onRequestClearTable();
  }

  private syncHelpButtonActiveState(): void {
    const isActive = this.quickStartGuideOpen || this.contextualHelpOpen;
    this.legendBtn.classList.toggle("active", isActive);
    this.legendBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
  }

  setQuickStartGuideOpen(open: boolean): void {
    this.quickStartGuideOpen = open;
    this.syncHelpButtonActiveState();
  }

  setContextualHelpOpen(open: boolean): void {
    this.contextualHelpOpen = open;
    this.syncHelpButtonActiveState();
  }

  private buildDOM(callbacks: TopBarCallbacks): void {
    const ruleset = this.store.getRuleset();

    this.root.innerHTML = `
      <div class="topbar-row topbar-row-1">
        <div class="topbar-cluster topbar-cluster-left">
          <div class="brand-title">
            <span class="brand-mark">✠</span>
            <span class="brand-name">TRENCH BOX</span>
            <span class="ruleset-badge" title="Trench Box ${APP_VERSION_BADGE_TEXT}">${APP_VERSION_BADGE_TEXT}</span>
          </div>
          <div class="tb-divider"></div>
          <button type="button" class="tb-btn tb-match-btn" id="tb-open-match-setup" aria-pressed="false" title="Open Live Pre-Game Match Setup &amp; Seeded v1.1 Map Generator in Left Dock">
            ⚔ Match / Map Gen
          </button>
          <button type="button" class="tb-btn tb-import-btn" id="tb-import-warband" title="Import Trench Companion Warband (Clipboard Paste, Raw JSON, or .json File)">
            📋 Import Warband
          </button>
          <button type="button" class="tb-btn tb-bench-btn" id="tb-test-bench" title="Launch a pre-staged Proving Ground Test Bench (?bench=...)">
            🧪 Test Bench
          </button>
        </div>

        <div class="topbar-cluster topbar-cluster-right">
          <button type="button" class="tb-btn tb-toggle-pill tb-referee-btn" id="tb-referee" aria-pressed="false" title="Tabletop hand-of-God (Ctrl+Z safe): Unlock action lockouts, unactivated drags, and movement caps" data-hud-tip="Tabletop hand-of-God (Ctrl+Z safe): Unlock action lockouts, unactivated drags, and movement caps">
            ⚖ Referee
          </button>
          <div class="tb-pill-group tb-history-group" role="group" aria-label="Undo and Redo">
            <button type="button" class="tb-btn tb-group-btn" id="tb-undo" title="Undo (Ctrl+Z)">
              ↶ Undo (0)
            </button>
            <button type="button" class="tb-btn tb-group-btn tb-redo-compact" id="tb-redo" aria-label="Redo (0)" title="Redo (0) — Ctrl+Y / Ctrl+Shift+Z">
              ↷
            </button>
          </div>
          <div class="tb-pill-group tb-camera-group" role="group" aria-label="Viewport Camera and Cursor Coordinates">
            <button type="button" class="tb-btn tb-group-btn" id="tb-fit" title="Fit Battlefield to Viewport">
              ⊡ Fit
            </button>
            <span class="tb-readout tb-group-cell" id="tb-zoom" title="Viewport Zoom">100%</span>
            <span class="tb-coords tb-group-cell" id="tb-coords" title="Live Cursor World Coordinates (Inches)">
              X: --" &nbsp;Y: --"
            </span>
          </div>
          <div class="tb-pill-group tb-table-edit-group" role="group" aria-label="Table Edit Actions">
            <button type="button" class="tb-btn tb-group-btn tb-danger-subtle" id="tb-delete" aria-label="Delete Selected Entity" title="Delete Selected Entity (Delete)">
              ✕ Del
            </button>
            <button type="button" class="tb-btn tb-group-btn tb-danger" id="tb-clear" aria-pressed="false" title="Clear / Reset Table to Blank Board (Ctrl+Z undoable)">
              Clear
            </button>
          </div>
          <div class="tb-bug-anchor">
            <button type="button" class="tb-btn tb-bug-btn" id="tb-report-bug" title="Export compact replay JSON for Discord or GitHub bug reports">
              🐛 Report Bug
            </button>
          </div>
        </div>
      </div>

      <div class="topbar-row topbar-row-2">
        <div class="topbar-cluster topbar-cluster-left">
          <span class="tb-section-label">Move:</span>
          <div class="segmented-group" role="group" aria-label="Movement Cap Mode">
            <button type="button" class="seg-btn" data-move-cap="clamp" title="Clamp dragged tokens to Move stat (Hold Shift mid-drag to bypass)">Clamp</button>
            <button type="button" class="seg-btn" data-move-cap="free" title="Free sandbox movement without Move stat clamping">Free</button>
          </div>
          <button type="button" class="tb-btn tb-toggle-pill active" id="tb-auto-z" aria-pressed="true" title="Auto-Z (ON): Snap dragged unit elevation (Z) to topmost terrain floor on drop" data-hud-tip="Auto-Z (ON): Snap dragged unit elevation (Z) to topmost terrain floor on drop">
            Auto-Z
          </button>
          <button type="button" class="tb-btn tb-toggle-pill active" id="tb-assist" aria-pressed="true" title="Smart Assist (ON): Non-blocking Climb &amp; 3&quot;+ Fall prompts on drop (Suppressed when Shift is held or Auto-Z is OFF)" data-hud-tip="Smart Assist (ON): Non-blocking Climb & 3&quot;+ Fall prompts on drop (Suppressed when Shift is held or Auto-Z is OFF)">
            Assist
          </button>
          <div class="tb-divider"></div>
          <button type="button" class="tb-btn tb-toggle-pill" id="tb-melee-range" aria-pressed="false" title="Show 3D ${ruleset.movement.meleeRangeInches}&quot; Melee engagement rings &amp; opposing tethers">
            ⚔ Melee ${ruleset.movement.meleeRangeInches}"
          </button>
          <span class="tb-section-label" title="2.5D LoS-True Threat Visibility &amp; Incoming Overwatch (Shortcut: T)">🎯 Threat (T):</span>
          <div class="segmented-group" id="tb-threat-mode-group" role="group" aria-label="2.5D LoS Threat Display Mode (Shortcut: T)">
            <button type="button" class="seg-btn" data-threat-mode="off" title="Hide 2.5D Threat overlay (Shortcut: T)">Off</button>
            <button type="button" class="seg-btn" data-threat-mode="selected" title="Selected: Single-Model 2.5D LoS visibility wash &amp; max range (click friendly OR enemy to inspect — Shortcut: T)">Selected</button>
            <button type="button" class="seg-btn" data-threat-mode="all" title="All: Unified Enemy 2.5D LoS Killzone wash + live incoming overwatch lines (Shortcut: T)">All</button>
          </div>
          <button type="button" class="tb-btn tb-toggle-pill active" id="tb-move-los" aria-pressed="true" title="Live Two-Stage Ranged Sightlines while dragging or staging movement: solid = Short Range / Ignore Long Range, dashed = Long Range (-1D), amber = Dash Scout (Shortcut: L)">
            👁 Move LoS (L)
          </button>
          <button type="button" class="tb-btn tb-toggle-pill" id="tb-xray" aria-pressed="false" title="Tactical X-Ray &amp; Elevation View: Wireframe tall walls/roofs, elevation tier colors, 1&quot; ledge rims &amp; Open/Sheer climb edges (Shortcut: Tab toggle / Hold V)">
            👁 X-Ray (Tab)
          </button>
          <div class="tb-los-quick hidden" id="tb-los-quick">
            <button type="button" class="tb-btn tb-toggle-pill" id="tb-los-pin" aria-pressed="false" title="Pin active 2.5D Sightline across clicks &amp; drags">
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
          <button type="button" class="tb-btn tb-toggle-pill tb-fx-speed-btn" id="tb-fx-speed" data-fx-speed="1x" title="Tactical FX &amp; Sparring Bot Speed (1× standard motion FX &amp; 280ms Sparring Bot beats) — Click to cycle 1× → 2× → Instant">
            ⚡ 1×
          </button>
          <button type="button" class="tb-btn tb-toggle-pill tb-help-unified-btn" id="tb-legend" aria-pressed="false" title="Open Starter Guide, 2.5D Map Legend &amp; Interactive HUD Inspector (F1 or ?)">
            ❓ Help &amp; HUD Guide (F1 / ?)
          </button>
          <div class="tb-divider"></div>
          <span class="tb-section-label">Auras:</span>
          <div class="segmented-group tb-aura-mode-group" id="tb-aura-mode-group" role="group" aria-label="Aura Display Mode (Auto-defaults to Selected when >8 units on board)">
            <button type="button" class="seg-btn" data-aura-mode="off" title="Off: Hide all aura rings">Off</button>
            <button type="button" class="seg-btn" data-aura-mode="selected" title="Sel: Show auras only for Selected &amp; Hovered units">Sel</button>
            <button type="button" class="seg-btn" data-aura-mode="all" title="All: Show all active unit auras on board">All</button>
          </div>
          <div class="segmented-group aura-pills aura-radius-group" id="tb-aura-pills" role="group" aria-label="Aura Radius Filters"></div>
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
        <span class="rs-micro-hint">Short summary (optional):</span>
        <input
          type="text"
          id="tb-bug-title"
          class="field-input tb-bug-note-input"
          maxlength="160"
          placeholder="Short summary (e.g. Ledge fall skipped Tough)"
        />
      </label>
      <label class="tb-bug-note-wrap">
        <span class="rs-micro-hint">Description / steps to reproduce:</span>
        <textarea
          id="tb-bug-notes"
          class="field-input tb-bug-notes-input"
          rows="3"
          maxlength="4000"
          placeholder="What happened / steps to reproduce?"
        ></textarea>
      </label>
      <label class="tb-bug-note-wrap">
        <span class="rs-micro-hint">Reporter handle (optional):</span>
        <input
          type="text"
          id="tb-bug-reporter"
          class="field-input tb-bug-note-input"
          maxlength="80"
          placeholder="Optional handle (name / Discord / Reddit — no GitHub login needed)"
        />
      </label>
      <input
        type="text"
        id="tb-bug-website"
        class="tb-bug-hp"
        aria-hidden="true"
        tabindex="-1"
        autocomplete="off"
        value=""
      />
      <div class="tb-bug-actions">
        <button type="button" id="tb-bug-submit" class="action-btn primary-btn compact-btn">
          🚀 Submit Bug to GitHub
        </button>
        <div class="tb-bug-secondary-row">
          <button type="button" id="tb-bug-copy" class="action-btn secondary-btn compact-btn">
            📋 Copy JSON
          </button>
          <button type="button" id="tb-bug-download" class="action-btn ghost-btn compact-btn">
            💾 Download .json
          </button>
        </div>
        <div id="tb-bug-status" class="tb-bug-status hidden" role="status" aria-live="polite"></div>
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
    this.clearBtn = this.root.querySelector<HTMLButtonElement>("#tb-clear")!;
    this.autoZBtn = this.root.querySelector<HTMLButtonElement>("#tb-auto-z")!;
    this.assistBtn = this.root.querySelector<HTMLButtonElement>("#tb-assist")!;
    this.refereeBtn = this.root.querySelector<HTMLButtonElement>("#tb-referee")!;
    this.meleeRangeBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-melee-range")!;
    this.moveLosBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-move-los")!;
    this.xrayBtn = this.root.querySelector<HTMLButtonElement>("#tb-xray")!;
    this.fxSpeedBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-fx-speed")!;
    this.legendBtn = this.root.querySelector<HTMLButtonElement>("#tb-legend")!;
    this.losQuickGroupEl =
      this.root.querySelector<HTMLDivElement>("#tb-los-quick")!;
    this.losPinBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-los-pin")!;
    this.losClearBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-los-clear")!;
    this.reportBugBtn =
      this.root.querySelector<HTMLButtonElement>("#tb-report-bug")!;
    this.bugTitleInputEl =
      this.bugPopoverEl.querySelector<HTMLInputElement>("#tb-bug-title")!;
    this.bugNotesInputEl =
      this.bugPopoverEl.querySelector<HTMLTextAreaElement>("#tb-bug-notes")!;
    this.bugReporterInputEl =
      this.bugPopoverEl.querySelector<HTMLInputElement>("#tb-bug-reporter")!;
    this.bugWebsiteInputEl =
      this.bugPopoverEl.querySelector<HTMLInputElement>("#tb-bug-website")!;
    this.bugMetaEl =
      this.bugPopoverEl.querySelector<HTMLDivElement>("#tb-bug-meta")!;
    this.bugSubmitBtn =
      this.bugPopoverEl.querySelector<HTMLButtonElement>("#tb-bug-submit")!;
    this.bugCopyBtn =
      this.bugPopoverEl.querySelector<HTMLButtonElement>("#tb-bug-copy")!;
    this.bugDownloadBtn =
      this.bugPopoverEl.querySelector<HTMLButtonElement>("#tb-bug-download")!;
    this.bugStatusEl =
      this.bugPopoverEl.querySelector<HTMLDivElement>("#tb-bug-status")!;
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
        this.bugTitleInputEl.focus();
      }
    });

    this.bugPopoverEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.bugPopoverEl.addEventListener("click", (e) => e.stopPropagation());

    this.bugPopoverEl
      .querySelector<HTMLButtonElement>("#tb-bug-close")!
      .addEventListener("click", () => this.closeBugReportPopover());

    const refreshMetaOnInput = () => {
      if (this.bugPopoverOpen) this.refreshBugPopoverMeta();
    };
    this.bugTitleInputEl.addEventListener("input", refreshMetaOnInput);
    this.bugNotesInputEl.addEventListener("input", refreshMetaOnInput);
    this.bugReporterInputEl.addEventListener("input", refreshMetaOnInput);

    this.bugCopyBtn.addEventListener("click", () => {
      const bundle = this.buildCurrentBugPayload();
      const payload = serializeBugReportBundle(bundle);
      this.copyTextSyncInGesture(payload);
      this.flashBugButtonLabel(
        "copy",
        this.bugCopyBtn,
        "✓ Copied JSON!",
        "📋 Copy JSON"
      );
      const msg = "✓ Copied full bug report JSON — paste (Ctrl+V) into Discord or GitHub.";
      this.showBugStatus(msg, "success");
      this.callbacks.onToast?.(
        "Bug report JSON copied — hit Ctrl+V in Discord or GitHub.",
        "success"
      );
    });

    this.bugDownloadBtn.addEventListener("click", () => {
      const bundle = this.buildCurrentBugPayload();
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
      this.flashBugButtonLabel(
        "download",
        this.bugDownloadBtn,
        "✓ Downloaded!",
        "💾 Download .json"
      );
      this.showBugStatus(`✓ Downloaded ${filename}`, "success");
      this.callbacks.onToast?.(`Downloaded ${filename}`, "info");
    });

    this.bugSubmitBtn.addEventListener("click", () => {
      void this.handleSubmitBugReport();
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

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.clearConfirmArmed) {
        this.disarmClearConfirm();
        e.preventDefault();
        if (typeof e.stopImmediatePropagation === "function") {
          e.stopImmediatePropagation();
        }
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
      } else if (this.callbacks.onToggleContextualHelp) {
        this.callbacks.onToggleContextualHelp();
      }
    });
    this.fxSpeedBtn.addEventListener("click", () => {
      const next = cycleFxSpeedMode();
      this.syncFxSpeedButton(next);
    });
    this.losPinBtn.addEventListener("click", () =>
      this.store.toggleLoSPinned()
    );
    this.losClearBtn.addEventListener("click", () =>
      this.store.clearLoSPair()
    );

    this.matchSetupBtn = this.root.querySelector<HTMLButtonElement>(
      "#tb-open-match-setup"
    )!;
    this.matchSetupBtn.addEventListener("click", () => {
      if (!isMatchPastTerrainReview(this.store.getState())) {
        this.disarmMatchSetupConfirm();
        callbacks.onOpenMatchSetup();
        return;
      }
      if (!this.matchSetupConfirmArmed) {
        this.armMatchSetupConfirm();
        return;
      }
      this.disarmMatchSetupConfirm();
      callbacks.onOpenMatchSetup();
    });

    this.root
      .querySelector<HTMLButtonElement>("#tb-import-warband")!
      .addEventListener("click", () => callbacks.onOpenWarbandImport());

    this.undoBtn.addEventListener("click", () => this.store.undo());
    this.redoBtn.addEventListener("click", () => this.store.redo());

    this.root
      .querySelector<HTMLButtonElement>("#tb-fit")!
      .addEventListener("click", () => callbacks.onFitBoard());

    this.deleteBtn.addEventListener("click", () =>
      this.store.deleteSelectedEntity()
    );

    this.clearBtn.addEventListener("click", () => {
      if (!this.isActiveMatchRequiringClearConfirm()) {
        this.disarmClearConfirm();
        this.executeClearTable();
        return;
      }
      if (!this.clearConfirmArmed) {
        this.armClearConfirm();
        return;
      }
      this.disarmClearConfirm();
      this.executeClearTable();
    });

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

    const renderBenchCard = (
      bench: (typeof PROVING_GROUND_BENCHES)[number]
    ): string => {
      const isActive = bench.id === this.activeBenchId;
      const isScenarios = bench.benchCategory === "scenarios";
      const isShowcase = bench.benchCategory === "showcase";
      const isMechanics = bench.benchCategory === "mechanics";
      const stepsHtml = renderBenchPopoverStepListHtml(bench);
      return `
        <div class="tb-bench-card ${isActive ? "is-active" : ""}${
          isScenarios || isMechanics ? " is-scenarios" : ""
        }${isShowcase ? " is-showcase" : ""}">
          <div class="tb-bench-card-head">
            <div class="tb-bench-card-titles">
              <div class="tb-bench-card-title">
                ${escapeHtml(bench.title)}
                ${
                  isShowcase
                    ? '<span class="tb-bench-category-badge is-showcase">Deterministic FX Reel</span>'
                    : isMechanics
                    ? '<span class="tb-bench-category-badge">v0.2 Tactical Mechanics</span>'
                    : isScenarios
                    ? '<span class="tb-bench-category-badge">Core Rules &amp; Scenarios</span>'
                    : ""
                }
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
    };

    const showcaseBenches = PROVING_GROUND_BENCHES.filter(
      (b) => b.benchCategory === "showcase"
    );
    const mechanicsBenches = PROVING_GROUND_BENCHES.filter(
      (b) => b.benchCategory === "mechanics"
    );
    const scenarioBenches = PROVING_GROUND_BENCHES.filter(
      (b) => b.benchCategory === "scenarios"
    );
    const factionBenches = PROVING_GROUND_BENCHES.filter(
      (b) => !b.benchCategory || b.benchCategory === "faction"
    );

    const showcaseSectionHtml =
      showcaseBenches.length > 0
        ? `
          <div class="tb-bench-category-head is-showcase">
            <span>🎬 Tactical Showcase</span>
            <span class="tb-bench-category-meta">${showcaseBenches.reduce(
              (sum, b) => sum + b.tourSteps.length,
              0
            )} Deterministic Takes</span>
          </div>
          ${showcaseBenches.map(renderBenchCard).join("")}
        `
        : "";

    const mechanicsSectionHtml =
      mechanicsBenches.length > 0
        ? `
          <div class="tb-bench-category-head">
            <span>⚙ v0.2 Tactical Mechanics</span>
            <span class="tb-bench-category-meta">M8A–M8B • ${mechanicsBenches.reduce(
              (sum, b) => sum + b.tourSteps.length,
              0
            )} Steps</span>
          </div>
          ${mechanicsBenches.map(renderBenchCard).join("")}
        `
        : "";

    const scenariosSectionHtml =
      scenarioBenches.length > 0
        ? `
          <div class="tb-bench-category-head">
            <span>Core Rules &amp; Scenarios</span>
            <span class="tb-bench-category-meta">8/12 Scenarios • ${scenarioBenches.reduce(
              (sum, b) => sum + b.tourSteps.length,
              0
            )} Steps</span>
          </div>
          ${scenarioBenches.map(renderBenchCard).join("")}
        `
        : "";

    const factionsSectionHtml = `
      <div class="tb-bench-category-head">
        <span>Faction Compendium</span>
        <span class="tb-bench-category-meta">${factionBenches.length} Benches • ${factionBenches.reduce(
          (sum, b) => sum + b.tourSteps.length,
          0
        )} Steps</span>
      </div>
      ${factionBenches.map(renderBenchCard).join("")}
    `;

    const cardsHtml = `${showcaseSectionHtml}${mechanicsSectionHtml}${scenariosSectionHtml}${factionsSectionHtml}`;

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

  private async handleSubmitBugReport(): Promise<void> {
    if (this.bugSubmitInFlight) return;
    const titleVal = this.bugTitleInputEl.value.trim();
    const notesVal = this.bugNotesInputEl.value.trim();
    if (titleVal.length < 3 && notesVal.length < 3) {
      this.showBugStatus(
        "Please add a brief summary or description (at least 3 characters) before submitting.",
        "warn",
        null
      );
      if (!notesVal) {
        this.bugNotesInputEl.focus();
      } else {
        this.bugTitleInputEl.focus();
      }
      return;
    }

    this.bugSubmitInFlight = true;
    this.bugSubmitBtn.disabled = true;
    this.bugSubmitBtn.textContent = "Submitting…";

    try {
      const payload = this.buildCurrentBugPayload();
      const submitFn = this.callbacks.onSubmitBugReport ?? submitBugReportToRelay;
      const result = await submitFn(payload, {
        website: this.bugWebsiteInputEl.value,
      });
      if (result.ok) {
        this.bugTitleInputEl.value = "";
        this.bugNotesInputEl.value = "";
        this.showBugSubmittedSuccess(result.issueNumber, result.issueUrl);
        this.refreshBugPopoverMeta();
        this.callbacks.onToast?.(
          `Submitted bug report as GitHub Issue #${result.issueNumber}.`,
          "success"
        );
      } else {
        const retrySuffix =
          result.retryAfterSec !== undefined
            ? ` (retry in ${result.retryAfterSec}s)`
            : "";
        const fallbackHint = /copy json|download/i.test(result.error)
          ? ""
          : " — You can still use 📋 Copy JSON or 💾 Download .json.";
        const fullError = `${result.error}${retrySuffix}${fallbackHint}`;
        this.showBugStatus(fullError, "error", null);
        this.callbacks.onToast?.(fullError, "error");
      }
    } catch {
      const fallbackError =
        "Could not submit bug report (offline or network error). Your notes are preserved — use 📋 Copy JSON or 💾 Download .json.";
      this.showBugStatus(fallbackError, "error", null);
      this.callbacks.onToast?.(fallbackError, "error");
    } finally {
      this.bugSubmitInFlight = false;
      this.bugSubmitBtn.disabled = false;
      this.bugSubmitBtn.textContent = "🚀 Submit Bug to GitHub";
    }
  }

  private refreshBugPopoverMeta(): void {
    const bundle = this.buildCurrentBugPayload();
    const bytes = serializeBugReportBundle(bundle).length;
    const kb = (bytes / 1024).toFixed(1);
    const seedLabel =
      bundle.seed !== null ? `Seed ${bundle.seed}` : "Sandbox (custom)";
    this.bugMetaEl.textContent = `${seedLabel} • T${bundle.turn} ${bundle.phase} • ${bundle.actionLog.length} actions • ${bundle.unitsSnapshot.length} units • ${kb} KB`;
  }

  private syncFxSpeedButton(mode: FxSpeedMode): void {
    if (!this.fxSpeedBtn) return;
    const label = formatFxSpeedButtonLabel(mode);
    const tip = formatFxSpeedTooltip(mode);
    this.fxSpeedBtn.textContent = label;
    this.fxSpeedBtn.dataset.fxSpeed = mode;
    this.fxSpeedBtn.title = tip;
    this.fxSpeedBtn.dataset.hudTip = tip;
    this.fxSpeedBtn.classList.toggle("active", mode !== "instant");
    this.fxSpeedBtn.classList.toggle("is-instant", mode === "instant");
    this.fxSpeedBtn.setAttribute("aria-label", tip);
  }

  private syncFromStore(): void {
    if (this.bugPopoverOpen) {
      this.refreshBugPopoverMeta();
    }
    if (this.clearConfirmArmed && !this.isActiveMatchRequiringClearConfirm()) {
      this.disarmClearConfirm();
    }
    const undoCount = this.store.getUndoCount();
    const redoCount = this.store.getRedoCount();
    this.undoBtn.textContent = `↶ Undo (${undoCount})`;
    this.undoBtn.disabled = !this.store.canUndo();
    this.redoBtn.textContent = "↷";
    this.redoBtn.title = `Redo (${redoCount}) — Ctrl+Y / Ctrl+Shift+Z`;
    this.redoBtn.setAttribute("aria-label", `Redo (${redoCount})`);
    this.redoBtn.disabled = !this.store.canRedo();

    if (
      this.matchSetupConfirmArmed &&
      !isMatchPastTerrainReview(this.store.getState())
    ) {
      this.disarmMatchSetupConfirm();
    }
    this.deleteBtn.disabled = !this.store.canDeleteSelection();

    const activeMode = this.store.getAuraMode();
    for (const [mode, btn] of this.auraModeBtns.entries()) {
      const isCurrent = mode === activeMode;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    }

    const activeMoveCap = this.store.getMoveCapMode();
    for (const [mode, btn] of this.moveCapBtns.entries()) {
      const isCurrent = mode === activeMoveCap;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    }

    const activeLabelMode = this.store.getLabelMode();
    for (const [mode, btn] of this.labelModeBtns.entries()) {
      const isCurrent = mode === activeLabelMode;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    }

    const autoZ = this.store.getAutoSnapZ();
    this.autoZBtn.textContent = "Auto-Z";
    this.autoZBtn.classList.toggle("active", autoZ);
    this.autoZBtn.setAttribute("aria-pressed", autoZ ? "true" : "false");
    const autoZTip = `Auto-Z (${autoZ ? "ON" : "OFF"}): Snap dragged unit elevation (Z) to topmost terrain floor on drop`;
    this.autoZBtn.title = autoZTip;
    this.autoZBtn.dataset.hudTip = autoZTip;

    const assistOn = this.store.getAssistEnabled();
    this.assistBtn.textContent = "Assist";
    this.assistBtn.classList.toggle("active", assistOn);
    this.assistBtn.setAttribute("aria-pressed", assistOn ? "true" : "false");
    const assistTip = `Smart Assist (${assistOn ? "ON" : "OFF"}): Non-blocking Climb & 3"+ Fall prompts on drop (Suppressed when Shift is held or Auto-Z is OFF)`;
    this.assistBtn.title = assistTip;
    this.assistBtn.dataset.hudTip = assistTip;

    const refereeOn = this.store.getRefereeOverride();
    this.refereeBtn.textContent = refereeOn ? "⚖ Referee: ON" : "⚖ Referee";
    this.refereeBtn.classList.toggle("active", refereeOn);
    this.refereeBtn.setAttribute("aria-pressed", refereeOn ? "true" : "false");

    const meleeOn = this.store.getShowMeleeRange();
    this.meleeRangeBtn.classList.toggle("active", meleeOn);
    this.meleeRangeBtn.setAttribute("aria-pressed", meleeOn ? "true" : "false");

    const activeThreatMode = this.store.getThreatMode();
    for (const [mode, btn] of this.threatModeBtns.entries()) {
      const isCurrent = mode === activeThreatMode;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-pressed", isCurrent ? "true" : "false");
    }

    const moveLosOn = this.store.getShowMoveLoS();
    this.moveLosBtn.classList.toggle("active", moveLosOn);
    this.moveLosBtn.setAttribute("aria-pressed", moveLosOn ? "true" : "false");

    const xrayOn = this.store.isXRayActive();
    this.xrayBtn.classList.toggle("active", xrayOn);
    this.xrayBtn.setAttribute("aria-pressed", xrayOn ? "true" : "false");

    this.syncHelpButtonActiveState();

    const hasLoS = Boolean(this.store.getLoSPair());
    const losPinned = this.store.getLoSPinned();
    this.losQuickGroupEl.classList.toggle("hidden", !hasLoS);
    this.losPinBtn.classList.toggle("active", losPinned);
    this.losPinBtn.setAttribute("aria-pressed", losPinned ? "true" : "false");
    this.losPinBtn.textContent = losPinned ? "📌 Pinned" : "📌 Pin LoS";

    // Render unified fused standard aura radius pill strip [1" | 3" | 4" | 6" | 8"] + any extra board aura radii
    const boardRadiiSet = new Set(this.store.getActiveBoardAuraRadii());
    const mergedRadii = Array.from(
      new Set<number>([...STANDARD_AURA_RADII, ...boardRadiiSet])
    ).sort((a, b) => a - b);
    this.auraPillsContainer.classList.toggle(
      "is-aura-off",
      activeMode === "off"
    );
    this.auraPillsContainer.innerHTML = "";
    for (const r of mergedRadii) {
      const enabled = this.store.isAuraRadiusEnabled(r);
      const isOnBoard = boardRadiiSet.has(r);
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `seg-btn aura-radius-pill ${enabled ? "active" : "muted"}${
        isOnBoard ? " on-board" : ""
      }`;
      pill.dataset.auraRadius = String(r);
      pill.setAttribute("aria-pressed", enabled ? "true" : "false");
      pill.textContent = `${r}"`;
      pill.title = isOnBoard
        ? `Toggle ${r}" base-edge aura rings (active on board)`
        : `Toggle ${r}" base-edge aura rings`;
      pill.addEventListener("click", () =>
        this.store.toggleAuraRadiusFilter(r)
      );
      this.auraPillsContainer.appendChild(pill);
    }
  }
}
