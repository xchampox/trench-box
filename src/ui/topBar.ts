import type { ViewportTelemetry } from "../engine/canvas";
import type { EngineStore } from "../engine/state";
import type { AuraDisplayMode, MoveCapMode } from "../engine/types";

export interface TopBarCallbacks {
  onFitBoard: () => void;
  onToggleLeftDrawer: () => void;
  onToggleRightSidebar: () => void;
  onRequestClearTable: () => void;
  onOpenWarbandImport: () => void;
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
  private autoZBtn!: HTMLButtonElement;
  private auraPillsContainer!: HTMLDivElement;
  private deleteBtn!: HTMLButtonElement;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks: TopBarCallbacks
  ) {
    this.root = container;
    this.store = store;

    this.buildDOM(callbacks);
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private buildDOM(callbacks: TopBarCallbacks): void {
    const ruleset = this.store.getRuleset();

    this.root.innerHTML = `
      <div class="topbar-group topbar-brand-group">
        <button type="button" class="tb-btn tb-icon-btn" id="tb-toggle-left" title="Toggle Sandbox Spawner Drawer">
          ☰ Spawner
        </button>
        <div class="brand-title">
          <span class="brand-mark">☩</span>
          <span class="brand-name">TRENCH BOX</span>
          <span class="ruleset-badge" title="${ruleset.label}">${ruleset.id.replace("_", ".")}</span>
        </div>
        <div class="tb-divider"></div>
        <button type="button" class="tb-btn tb-import-btn" id="tb-import-warband" title="Import Trench Companion Warband (Clipboard Paste, Raw JSON, or .json File)">
          ⚔ Import Warband
        </button>
      </div>

      <div class="topbar-group">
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
      </div>

      <div class="topbar-group topbar-move-group">
        <span class="tb-section-label">Move:</span>
        <div class="segmented-group" role="group" aria-label="Movement Cap Mode">
          <button type="button" class="seg-btn" data-move-cap="clamp" title="Clamp dragged tokens to Move stat (Hold Shift mid-drag to bypass)">Clamp</button>
          <button type="button" class="seg-btn" data-move-cap="free" title="Free sandbox movement without Move stat clamping">Free</button>
        </div>
        <button type="button" class="tb-btn tb-toggle-pill active" id="tb-auto-z" title="Auto-Z: Snap dragged unit elevation (Z) to topmost terrain floor on drop">
          Auto-Z: ON
        </button>
      </div>

      <div class="topbar-group topbar-aura-group">
        <span class="tb-section-label">Auras:</span>
        <div class="segmented-group" role="group" aria-label="Aura Display Mode">
          <button type="button" class="seg-btn" data-aura-mode="all">All</button>
          <button type="button" class="seg-btn" data-aura-mode="selected">Selected</button>
          <button type="button" class="seg-btn" data-aura-mode="off">Off</button>
        </div>
        <div class="aura-pills" id="tb-aura-pills"></div>
      </div>

      <div class="topbar-group topbar-right-group">
        <button type="button" class="tb-btn tb-danger-subtle" id="tb-delete" title="Delete Selected Entity (Delete)">
          ✕ Delete
        </button>
        <button type="button" class="tb-btn tb-danger" id="tb-clear" title="Clear / Reset Table to Blank Board">
          Clear Table
        </button>
        <button type="button" class="tb-btn tb-icon-btn" id="tb-toggle-right" title="Toggle Right Inspector Sidebar">
          Inspector ☷
        </button>
      </div>
    `;

    this.undoBtn = this.root.querySelector<HTMLButtonElement>("#tb-undo")!;
    this.redoBtn = this.root.querySelector<HTMLButtonElement>("#tb-redo")!;
    this.zoomEl = this.root.querySelector<HTMLSpanElement>("#tb-zoom")!;
    this.coordsEl = this.root.querySelector<HTMLSpanElement>("#tb-coords")!;
    this.auraPillsContainer =
      this.root.querySelector<HTMLDivElement>("#tb-aura-pills")!;
    this.deleteBtn = this.root.querySelector<HTMLButtonElement>("#tb-delete")!;
    this.autoZBtn = this.root.querySelector<HTMLButtonElement>("#tb-auto-z")!;

    this.autoZBtn.addEventListener("click", () =>
      this.store.toggleAutoSnapZ()
    );

    this.root
      .querySelector<HTMLButtonElement>("#tb-toggle-left")!
      .addEventListener("click", () => callbacks.onToggleLeftDrawer());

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
        btn.addEventListener("click", () => this.store.setAuraMode(mode));
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-move-cap]")
      .forEach((btn) => {
        const mode = btn.dataset.moveCap as MoveCapMode;
        this.moveCapBtns.set(mode, btn);
        btn.addEventListener("click", () => this.store.setMoveCapMode(mode));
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

  private syncFromStore(): void {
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

    const autoZ = this.store.getAutoSnapZ();
    this.autoZBtn.textContent = autoZ ? "Auto-Z: ON" : "Auto-Z: OFF";
    this.autoZBtn.classList.toggle("active", autoZ);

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
