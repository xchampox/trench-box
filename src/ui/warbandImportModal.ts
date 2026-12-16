import type { EngineStore, WarbandDeployMode } from "../engine/state";
import type { BaseCatalogEntry, BaseShape, Side } from "../engine/types";
import {
  computeReserveStatusSummary,
  parseTrenchCompanionWarband,
  refreshAutoStagedCodes,
  stagedModelToDeployUnit,
  UNSCRIPTED_BASE_BANNER,
  type ParsedTrenchCompanionWarband,
} from "../importers/trenchCompanion";
import { attemptClipboardWarbandImport } from "./clipboardImport";
import type { ToastTone } from "./rightSidebar";
import { makeDraggable, type DraggableController } from "./draggable";

export interface WarbandImportModalCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
}

type ModalViewMode = "input" | "staging";

interface WarbandFixtureItem {
  key: string;
  fileName: string;
  displayLabel: string;
  rawJson: string;
}

const WARBAND_FIXTURE_RAW_MAP = import.meta.glob<string>(
  "/tests/fixtures/warbands/*.json",
  { query: "?raw", import: "default", eager: true }
);

function loadSavedWarbandFixtures(): WarbandFixtureItem[] {
  const entries = Object.entries(WARBAND_FIXTURE_RAW_MAP);
  if (entries.length === 0) return [];

  const items: WarbandFixtureItem[] = [];
  for (const [key, rawJson] of entries) {
    if (typeof rawJson !== "string") continue;
    const fileName = key.split("/").pop() ?? key;
    let displayLabel = fileName;
    try {
      const cleaned = rawJson.replace(/^\uFEFF/, "").trim();
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;
      const wbName =
        typeof parsed["warband-name"] === "string"
          ? (parsed["warband-name"] as string).trim()
          : "";
      const count = Array.isArray(parsed.models) ? parsed.models.length : null;
      if (wbName) {
        displayLabel =
          count !== null
            ? `${wbName} (${count} models — ${fileName})`
            : `${wbName} (${fileName})`;
      }
    } catch {
      // Keep filename fallback
    }
    items.push({ key, fileName, displayLabel, rawJson });
  }
  return items.sort((a, b) => a.displayLabel.localeCompare(b.displayLabel));
}

function formatShortBaseBadge(base: BaseShape): string {
  if (base.kind === "round") {
    return `${base.mm}mm`;
  }
  return `${base.widthMm}×${base.lengthMm}mm`;
}

function findMatchingBaseCatalogId(
  base: BaseShape,
  baseCatalog: readonly BaseCatalogEntry[]
): string {
  for (const entry of baseCatalog) {
    if (
      base.kind === "round" &&
      entry.base.kind === "round" &&
      entry.base.mm === base.mm
    ) {
      return entry.id;
    }
    if (
      base.kind === "oval" &&
      entry.base.kind === "oval" &&
      entry.base.widthMm === base.widthMm &&
      entry.base.lengthMm === base.lengthMm
    ) {
      return entry.id;
    }
  }
  return "";
}

function formatStatDiceBadge(val: number | null): string {
  if (val === null) return "—";
  return val > 0 ? `+${val}D` : `${val}D`;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class WarbandImportModal {
  private backdropEl: HTMLDivElement;
  private store: EngineStore;
  private callbacks: WarbandImportModalCallbacks;

  private targetSide: Side = "south";
  private deployMode: WarbandDeployMode = "replace_side";
  private stagedWarband: ParsedTrenchCompanionWarband | null = null;
  private rawJsonCache = "";
  private lastLoadStatusText: string | null = null;
  private fixtures: WarbandFixtureItem[] = [];
  private dragCtrl!: DraggableController;

  // Input view elements
  private inputViewEl!: HTMLDivElement;
  private fixtureBarEl!: HTMLDivElement;
  private fixtureSelectEl!: HTMLSelectElement;
  private loadFixtureBtn!: HTMLButtonElement;
  private pasteClipboardBtn!: HTMLButtonElement;
  private jsonTextareaEl!: HTMLTextAreaElement;
  private dropzoneEl!: HTMLDivElement;
  private fileInputEl!: HTMLInputElement;
  private errorBannerEl!: HTMLDivElement;
  private loadJsonBtn!: HTMLButtonElement;

  // Staging view elements
  private stagingViewEl!: HTMLDivElement;
  private warbandTitleEl!: HTMLElement;
  private warbandMetaEl!: HTMLDivElement;
  private checkedSummaryEl!: HTMLDivElement;
  private reserveStatusEl!: HTMLDivElement;
  private rosterChipsEl!: HTMLDivElement;
  private resetAutoBenchBtn!: HTMLButtonElement;
  private sideBtns = new Map<Side, HTMLButtonElement>();
  private modeBtns = new Map<WarbandDeployMode, HTMLButtonElement>();
  private modelsListEl!: HTMLDivElement;
  private deployBtn!: HTMLButtonElement;

  constructor(
    mountContainer: HTMLElement,
    store: EngineStore,
    callbacks: WarbandImportModalCallbacks
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.backdropEl = document.createElement("div");
    this.backdropEl.id = "warband-import-modal";
    this.backdropEl.className = "modal-backdrop hidden";
    this.backdropEl.setAttribute("role", "dialog");
    this.backdropEl.setAttribute("aria-modal", "true");
    this.backdropEl.setAttribute("aria-labelledby", "wbi-modal-title");
    mountContainer.appendChild(this.backdropEl);

    this.fixtures = loadSavedWarbandFixtures();
    this.buildDOM();
  }

  isOpen(): boolean {
    return !this.backdropEl.classList.contains("hidden");
  }

  open(preferredSide?: Side): void {
    this.chooseDefaultSide(preferredSide);
    this.clearError();
    this.backdropEl.classList.remove("hidden");

    if (this.stagedWarband) {
      this.refreshCodesAgainstBoard();
      this.setViewMode("staging");
      this.renderStagingChecklist();
    } else {
      this.setViewMode("input");
      this.jsonTextareaEl.focus();
    }
  }

  /**
   * Opens the modal and immediately attempts to parse `rawJson` (used by global
   * window file drag-and-drop and direct actions). Enters the Staging Checklist
   * on success, or shows the Input View with validation feedback on failure.
   */
  openWithJsonText(rawJson: string, sourceLabel?: string): void {
    this.chooseDefaultSide();
    this.rawJsonCache = rawJson;
    this.jsonTextareaEl.value = rawJson;
    this.clearError();
    this.backdropEl.classList.remove("hidden");

    if (this.tryStageRawJson(rawJson)) {
      if (sourceLabel) {
        this.callbacks.onToast(
          `Staged warband from "${sourceLabel}" — review checklist to deploy.`,
          "info"
        );
      }
    } else {
      this.setViewMode("input");
      this.jsonTextareaEl.focus();
    }
  }

  close(): void {
    this.backdropEl.classList.add("hidden");
    this.dragCtrl?.resetPosition();
    this.clearError();
  }

  private chooseDefaultSide(preferredSide?: Side): void {
    if (preferredSide) {
      this.targetSide = preferredSide;
      return;
    }
    const state = this.store.getState();
    const southCount = state.rosters.south.profiles.length;
    const northCount = state.rosters.north.profiles.length;
    if (southCount > 0 && northCount === 0) {
      this.targetSide = "north";
    } else if (northCount > 0 && southCount === 0) {
      this.targetSide = "south";
    }
  }

  private getRemainingBoardCodes(
    side: Side,
    mode: WarbandDeployMode
  ): Set<string> {
    const state = this.store.getState();
    const codes = new Set<string>();
    const otherSide: Side = side === "south" ? "north" : "south";
    for (const p of state.rosters[otherSide].profiles) {
      if (state.units[p.id]) {
        codes.add(p.code.toUpperCase());
      }
    }
    if (mode === "append") {
      for (const p of state.rosters[side].profiles) {
        if (state.units[p.id]) {
          codes.add(p.code.toUpperCase());
        }
      }
    }
    return codes;
  }

  private buildDOM(): void {
    const hasFixtures = this.fixtures.length > 0;
    const fixtureOptionsHtml = this.fixtures
      .map(
        (f, idx) =>
          `<option value="${idx}">${escapeHtml(f.displayLabel)}</option>`
      )
      .join("");

    this.backdropEl.innerHTML = `
      <div class="modal-dialog wbi-modal-dialog">
        <!-- VIEW 1: INPUT (CLIPBOARD PASTE + RAW JSON TEXTAREA + FILE / DROP) -->
        <div id="wbi-view-input" class="wbi-view">
          <div class="wbi-head-row draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <div>
                <h3 id="wbi-modal-title">⚔ Import Trench Companion Warband</h3>
                <span class="wbi-sub">Trench Companion exports warbands by copying raw JSON to your clipboard.</span>
              </div>
            </div>
            <div class="header-drag-actions">
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset window position">↺</button>
              <button type="button" id="wbi-close-input" class="mini-btn" title="Close (Esc)">✕</button>
            </div>
          </div>

          <div id="wbi-fixture-bar" class="wbi-fixture-bar ${
            hasFixtures ? "" : "hidden"
          }">
            <label class="field-label no-margin" for="wbi-fixture-select">Quick-Load Saved Fixture</label>
            <div class="wbi-fixture-controls">
              <select id="wbi-fixture-select" class="field-input compact-select wbi-fixture-select">
                ${fixtureOptionsHtml}
              </select>
              <button type="button" id="wbi-load-fixture" class="action-btn secondary-btn compact-btn">
                Load Fixture →
              </button>
            </div>
          </div>

          <div class="wbi-primary-paste-bar">
            <button type="button" id="wbi-paste-clipboard" class="action-btn brass-btn wbi-clipboard-btn">
              📋 Paste Clipboard JSON
            </button>
            <button type="button" id="wbi-choose-file" class="action-btn secondary-btn compact-btn">
              📁 Choose .json File
            </button>
            <span class="wbi-paste-or">or press <kbd>Ctrl+V</kbd> in the box below</span>
          </div>

          <textarea
            id="wbi-json-textarea"
            class="field-input paste-textarea wbi-textarea"
            rows="7"
            spellcheck="false"
            placeholder='{"warband-name":"Seventh Circle Cabal","ducat-rating":700,"glory-rating":0,"models":[...]}'
          ></textarea>

          <div id="wbi-dropzone" class="wbi-dropzone">
            <div class="wbi-dropzone-text">
              <strong>Drop a Trench Companion <code>.json</code> file here</strong>
            </div>
            <input type="file" id="wbi-file-input" class="hidden" accept=".json,application/json" />
          </div>

          <div id="wbi-error-banner" class="paste-error-banner hidden"></div>

          <div class="modal-actions paste-modal-actions">
            <span class="rs-micro-hint">Tip: You can also drop a <code>.json</code> file anywhere on the window.</span>
            <div class="modal-actions-right">
              <button type="button" id="wbi-cancel-input" class="action-btn ghost-btn">Cancel</button>
              <button type="button" id="wbi-load-pasted" class="action-btn primary-btn">Load Pasted JSON →</button>
            </div>
          </div>
        </div>

        <!-- VIEW 2: PRE-DEPLOY WARBAND STAGING CHECKLIST -->
        <div id="wbi-view-staging" class="wbi-view hidden">
          <div class="wbi-head-row draggable-handle">
            <div class="pop-head-title-row">
              <span class="drag-grip" aria-hidden="true">⠿</span>
              <div class="wbi-title-wrap">
                <h3 id="wbi-staging-title">Warband Roster</h3>
                <div id="wbi-staging-meta" class="wbi-staging-meta"></div>
              </div>
            </div>
            <div class="wbi-head-actions">
              <button type="button" id="wbi-swap-json" class="action-btn secondary-btn compact-btn">
                ← Paste / Load Different JSON
              </button>
              <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset window position">↺</button>
              <button type="button" id="wbi-close-staging" class="mini-btn" title="Close (Esc)">✕</button>
            </div>
          </div>

          <div class="wbi-reserve-panel">
            <div id="wbi-checked-summary" class="wbi-checked-banner"></div>
            <div id="wbi-reserve-status" class="msm-reserve-status hidden"></div>
            <div id="wbi-roster-chips" class="msm-roster-chips wbi-roster-chips"></div>
          </div>

          <div class="wbi-deploy-options-grid">
            <div>
              <span class="field-label">Target Side</span>
              <div class="side-toggle-row">
                <button type="button" class="side-btn side-south active" data-wbi-side="south">
                  South Force (Teal)
                </button>
                <button type="button" class="side-btn side-north" data-wbi-side="north">
                  North Force (Crimson)
                </button>
              </div>
            </div>
            <div>
              <span class="field-label">Deployment Mode</span>
              <div class="segmented-group full-seg">
                <button type="button" class="seg-btn active" data-wbi-mode="replace_side">
                  Replace Side Units
                </button>
                <button type="button" class="seg-btn" data-wbi-mode="append">
                  Append
                </button>
              </div>
            </div>
          </div>

          <div class="wbi-checklist-toolbar">
            <span class="field-label no-margin">Active ↔ Bench Model Roster (only Active models deploy)</span>
            <div class="wbi-select-helpers">
              <button type="button" id="wbi-select-all" class="mini-chip">All Active</button>
              <button type="button" id="wbi-reset-autobench" class="mini-chip hidden">Reset Auto-Bench</button>
              <button type="button" id="wbi-select-none" class="mini-chip">Bench All</button>
            </div>
          </div>

          <div id="wbi-models-list" class="wbi-models-list"></div>

          <div class="modal-actions paste-modal-actions">
            <span class="rs-micro-hint">Deploys in a neat 1–2 rank formation • Single-step <kbd>Ctrl+Z</kbd> Undo</span>
            <div class="modal-actions-right">
              <button type="button" id="wbi-cancel-staging" class="action-btn ghost-btn">Cancel</button>
              <button type="button" id="wbi-deploy-btn" class="action-btn primary-btn">
                ⚔ Deploy Warband
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.inputViewEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-view-input")!;
    this.fixtureBarEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-fixture-bar")!;
    this.fixtureSelectEl = this.backdropEl.querySelector<HTMLSelectElement>(
      "#wbi-fixture-select"
    )!;
    this.loadFixtureBtn =
      this.backdropEl.querySelector<HTMLButtonElement>("#wbi-load-fixture")!;
    this.pasteClipboardBtn = this.backdropEl.querySelector<HTMLButtonElement>(
      "#wbi-paste-clipboard"
    )!;
    this.jsonTextareaEl = this.backdropEl.querySelector<HTMLTextAreaElement>(
      "#wbi-json-textarea"
    )!;
    this.dropzoneEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-dropzone")!;
    this.fileInputEl =
      this.backdropEl.querySelector<HTMLInputElement>("#wbi-file-input")!;
    this.errorBannerEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-error-banner")!;
    this.loadJsonBtn =
      this.backdropEl.querySelector<HTMLButtonElement>("#wbi-load-pasted")!;

    this.stagingViewEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-view-staging")!;
    this.warbandTitleEl =
      this.backdropEl.querySelector<HTMLElement>("#wbi-staging-title")!;
    this.warbandMetaEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-staging-meta")!;
    this.checkedSummaryEl = this.backdropEl.querySelector<HTMLDivElement>(
      "#wbi-checked-summary"
    )!;
    this.reserveStatusEl = this.backdropEl.querySelector<HTMLDivElement>(
      "#wbi-reserve-status"
    )!;
    this.rosterChipsEl = this.backdropEl.querySelector<HTMLDivElement>(
      "#wbi-roster-chips"
    )!;
    this.resetAutoBenchBtn = this.backdropEl.querySelector<HTMLButtonElement>(
      "#wbi-reset-autobench"
    )!;
    this.modelsListEl =
      this.backdropEl.querySelector<HTMLDivElement>("#wbi-models-list")!;
    this.deployBtn =
      this.backdropEl.querySelector<HTMLButtonElement>("#wbi-deploy-btn")!;

    const dialogEl =
      this.backdropEl.querySelector<HTMLDivElement>(".wbi-modal-dialog")!;
    this.dragCtrl = makeDraggable(dialogEl, ".wbi-head-row", {
      paddingPx: 12,
    });

    this.bindEvents();
  }

  private bindEvents(): void {
    this.backdropEl.addEventListener("click", (e) => {
      if (e.target === this.backdropEl) {
        this.close();
      }
    });

    for (const selector of [
      "#wbi-close-input",
      "#wbi-cancel-input",
      "#wbi-close-staging",
      "#wbi-cancel-staging",
    ]) {
      this.backdropEl
        .querySelector<HTMLButtonElement>(selector)!
        .addEventListener("click", () => this.close());
    }

    // 0. Saved Fixture Quick-Loader (only shown when tests/fixtures/warbands/*.json exist)
    this.loadFixtureBtn.addEventListener("click", () => {
      const idx = Number(this.fixtureSelectEl.value);
      const item = this.fixtures[idx];
      if (!item) return;
      this.clearError();
      this.rawJsonCache = item.rawJson;
      this.jsonTextareaEl.value = item.rawJson;
      this.tryStageRawJson(item.rawJson);
    });
    void this.fixtureBarEl;

    // 1. Direct 1-click Clipboard Paste button (falls back cleanly to inline paste textarea)
    this.pasteClipboardBtn.addEventListener("click", async () => {
      this.clearError();
      const existingCodes = this.getRemainingBoardCodes(
        this.targetSide,
        this.deployMode
      );
      const res = await attemptClipboardWarbandImport(
        this.store.getRuleset(),
        { existingBoardCodes: existingCodes }
      );
      if (res.ok && res.warband) {
        this.rawJsonCache = res.rawJson ?? "";
        this.jsonTextareaEl.value = this.rawJsonCache;
        this.lastLoadStatusText = res.statusText ?? null;
        this.stagedWarband = res.warband;
        this.setViewMode("staging");
        this.renderStagingChecklist();
        if (res.statusText) {
          this.callbacks.onToast(res.statusText, "success");
        }
        return;
      }
      if (res.rawJson) {
        this.rawJsonCache = res.rawJson;
        this.jsonTextareaEl.value = res.rawJson;
      }
      this.showError(
        res.fallbackReason ??
          "Browser blocked direct clipboard read — click inside the JSON box and press Ctrl+V."
      );
      this.jsonTextareaEl.classList.remove("hidden");
      this.jsonTextareaEl.focus();
    });

    // 2. Auto-parse when user pastes (Ctrl+V) directly into raw JSON textarea
    this.jsonTextareaEl.addEventListener("paste", () => {
      window.setTimeout(() => {
        const pasted = this.jsonTextareaEl.value;
        if (pasted.trim()) {
          this.rawJsonCache = pasted;
          this.tryStageRawJson(pasted);
        }
      }, 0);
    });

    // 3. Manual Load Pasted JSON button
    this.loadJsonBtn.addEventListener("click", () => {
      this.rawJsonCache = this.jsonTextareaEl.value;
      this.tryStageRawJson(this.jsonTextareaEl.value);
    });

    // 4. File picker + Modal drag-and-drop zone
    this.backdropEl
      .querySelector<HTMLButtonElement>("#wbi-choose-file")!
      .addEventListener("click", () => this.fileInputEl.click());

    this.fileInputEl.addEventListener("change", () => {
      const file = this.fileInputEl.files?.[0];
      this.fileInputEl.value = "";
      if (file) {
        void this.readAndStageFile(file);
      }
    });

    this.dropzoneEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropzoneEl.classList.add("drag-over");
    });

    this.dropzoneEl.addEventListener("dragleave", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropzoneEl.classList.remove("drag-over");
    });

    this.dropzoneEl.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dropzoneEl.classList.remove("drag-over");
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.readAndStageFile(file);
      }
    });

    // 5. Swap back to Input View
    this.backdropEl
      .querySelector<HTMLButtonElement>("#wbi-swap-json")!
      .addEventListener("click", () => {
        this.clearError();
        this.jsonTextareaEl.value = this.rawJsonCache;
        this.setViewMode("input");
        this.jsonTextareaEl.focus();
        this.jsonTextareaEl.select();
      });

    // 6. Side & Mode toggles in Staging View
    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-wbi-side]")
      .forEach((btn) => {
        const side = btn.dataset.wbiSide as Side;
        this.sideBtns.set(side, btn);
        btn.addEventListener("click", () => {
          if (this.targetSide === side) return;
          this.targetSide = side;
          this.refreshCodesAgainstBoard();
          this.renderStagingChecklist();
        });
      });

    this.backdropEl
      .querySelectorAll<HTMLButtonElement>("[data-wbi-mode]")
      .forEach((btn) => {
        const mode = btn.dataset.wbiMode as WarbandDeployMode;
        this.modeBtns.set(mode, btn);
        btn.addEventListener("click", () => {
          if (this.deployMode === mode) return;
          this.deployMode = mode;
          this.refreshCodesAgainstBoard();
          this.renderStagingChecklist();
        });
      });

    // 7. All Active / Reset Auto-Bench / Bench All
    this.backdropEl
      .querySelector<HTMLButtonElement>("#wbi-select-all")!
      .addEventListener("click", () => {
        if (!this.stagedWarband) return;
        for (const m of this.stagedWarband.models) {
          m.checked = true;
        }
        this.renderStagingChecklist();
      });

    this.resetAutoBenchBtn.addEventListener("click", () => {
      if (!this.stagedWarband) return;
      for (const m of this.stagedWarband.models) {
        m.checked = !m.autoBenched;
      }
      this.renderStagingChecklist();
    });

    this.backdropEl
      .querySelector<HTMLButtonElement>("#wbi-select-none")!
      .addEventListener("click", () => {
        if (!this.stagedWarband) return;
        for (const m of this.stagedWarband.models) {
          m.checked = false;
        }
        this.renderStagingChecklist();
      });

    // 8. Deploy Warband commit
    this.deployBtn.addEventListener("click", () => {
      this.handleDeployWarband();
    });
  }

  private async readAndStageFile(file: File): Promise<void> {
    this.clearError();
    try {
      const text = await file.text();
      this.rawJsonCache = text;
      this.jsonTextareaEl.value = text;
      this.tryStageRawJson(text);
    } catch {
      this.showError(`Failed to read file "${file.name}".`);
    }
  }

  private tryStageRawJson(rawJson: string): boolean {
    const existingCodes = this.getRemainingBoardCodes(
      this.targetSide,
      this.deployMode
    );
    const result = parseTrenchCompanionWarband(
      rawJson,
      this.store.getRuleset(),
      existingCodes
    );
    if (!result.ok) {
      this.showError(result.error);
      return false;
    }

    this.clearError();
    this.stagedWarband = result.warband;
    const modelWord = result.warband.models.length === 1 ? "model" : "models";
    this.lastLoadStatusText = `Loaded "${result.warband.warbandName}" • ${result.warband.models.length} ${modelWord}`;
    this.setViewMode("staging");
    this.renderStagingChecklist();
    return true;
  }

  private refreshCodesAgainstBoard(): void {
    if (!this.stagedWarband) return;
    const existingCodes = this.getRemainingBoardCodes(
      this.targetSide,
      this.deployMode
    );
    refreshAutoStagedCodes(this.stagedWarband.models, existingCodes);
  }

  /**
   * Ensures all unedited preview codes remain unique against each other and
   * against remaining board codes (e.g. duplicate generic Wretched -> WR1, WR2, WR3).
   */
  private ensureUniquePreviewCodes(): void {
    if (!this.stagedWarband) return;
    const seen = new Set<string>();
    let hasDuplicate = false;
    for (const m of this.stagedWarband.models) {
      const norm = m.code.trim().toUpperCase();
      if (!norm || seen.has(norm)) {
        hasDuplicate = true;
        break;
      }
      seen.add(norm);
    }
    if (hasDuplicate) {
      this.refreshCodesAgainstBoard();
    }
  }

  private setViewMode(mode: ModalViewMode): void {
    this.inputViewEl.classList.toggle("hidden", mode !== "input");
    this.stagingViewEl.classList.toggle("hidden", mode !== "staging");
  }

  private showError(msg: string): void {
    this.errorBannerEl.textContent = msg;
    this.errorBannerEl.classList.remove("hidden");
  }

  private clearError(): void {
    this.errorBannerEl.textContent = "";
    this.errorBannerEl.classList.add("hidden");
  }

  private renderStagingChecklist(): void {
    const wb = this.stagedWarband;
    if (!wb) return;
    this.ensureUniquePreviewCodes();

    const ruleset = this.store.getRuleset();
    this.warbandTitleEl.textContent = `⚔ ${wb.warbandName}`;
    this.warbandTitleEl.title = wb.warbandName;
    const inferredFactionDef = wb.inferredFactionId
      ? ruleset.catalog.factions[wb.inferredFactionId]
      : undefined;
    const wbVersionBadge =
      inferredFactionDef?.rulesVersion === "1.0.2"
        ? ` <span class="rules-version-badge" title="Crossover supplement rules version 1.0.2">[1.0.2]</span>`
        : "";
    const factionPart = wb.inferredFactionName
      ? `<span class="wbi-faction-pill">${escapeHtml(
          wb.inferredFactionName
        )}</span>${wbVersionBadge}`
      : wbVersionBadge;
    const campaignBadge = wb.isCampaignRoster
      ? `<span class="msm-legal-pill campaign" title="Campaign Warband Roster (bypasses 800D / 6G one-off limits)">★ Campaign Roster • ${wb.ducatRating}D / ${wb.gloryRating}G</span>`
      : "";
    const statusPill = this.lastLoadStatusText
      ? `<span class="clip-status-pill ok">✓ ${escapeHtml(
          this.lastLoadStatusText
        )}</span>`
      : "";
    const unscriptedSummary =
      wb.unscriptedNoticeCount > 0
        ? `<span class="unscripted-pill" title="${escapeHtml(
            UNSCRIPTED_BASE_BANNER
          )}">⚠ ${wb.unscriptedNoticeCount} Unscripted in v0.1</span>`
        : "";
    this.warbandMetaEl.innerHTML = `
      ${statusPill}
      ${factionPart}
      ${campaignBadge}
      ${unscriptedSummary}
      <span>Rating: <strong>${wb.ducatRating}D</strong> / <strong>${wb.gloryRating}G</strong></span>
      <span>•</span>
      <span>Bank: <strong>${wb.ducatBank}D</strong> / <strong>${wb.gloryBank}G</strong></span>
    `;

    for (const [side, btn] of this.sideBtns.entries()) {
      btn.classList.toggle("active", side === this.targetSide);
    }
    for (const [mode, btn] of this.modeBtns.entries()) {
      btn.classList.toggle("active", mode === this.deployMode);
    }

    this.modelsListEl.innerHTML = wb.models
      .map((m, idx) => {
        const distinctType =
          m.modelName.trim().toLowerCase() !== m.customName.trim().toLowerCase();
        const typeHtml = distinctType
          ? `<span class="wbi-model-type" title="${escapeHtml(
              m.modelName
            )}">${escapeHtml(m.modelName)}</span>`
          : `<span class="wbi-model-type muted">Base Unit</span>`;

        const costBits: string[] = [];
        if ((m.stats.costDucats ?? 0) > 0) {
          costBits.push(`${m.stats.costDucats}D`);
        }
        if ((m.stats.costGlory ?? 0) > 0) {
          costBits.push(`${m.stats.costGlory}G`);
        }
        const costBadge =
          costBits.length > 0
            ? `<span class="wbi-cost-pill">${escapeHtml(
                costBits.join(" / ")
              )}</span>`
            : "";

        const injuryBadge =
          m.loadout.injuries.length > 0
            ? `<span class="wbi-injury-pill" title="${escapeHtml(
                m.loadout.injuries.map((i) => i.name).join(", ")
              )}">⚠ ${m.loadout.injuries.length} Inj</span>`
            : "";

        const blessedCount = m.initialMarkers.blessing ?? 0;
        const blessedBadge =
          blessedCount > 0
            ? `<span class="wbi-blessed-pill" title="Seeds ${blessedCount} Blessing Marker(s) on deploy">✦ Blessed ${blessedCount}</span>`
            : "";

        const auraPillsHtml = m.auras
          .map(
            (a) =>
              `<span class="wbi-aura-pill" title="Persistent base-edge aura">◎ ${
                a.radiusInches
              }" ${escapeHtml(a.label)}</span>`
          )
          .join("");

        const matchedBaseId = findMatchingBaseCatalogId(
          m.base,
          ruleset.baseCatalog
        );
        const baseSelectOptions = [
          ...(matchedBaseId
            ? []
            : [
                `<option value="__custom__" selected>${escapeHtml(
                  formatShortBaseBadge(m.base)
                )}</option>`,
              ]),
          ...ruleset.baseCatalog.map(
            (entry) =>
              `<option value="${escapeHtml(entry.id)}" ${
                entry.id === matchedBaseId ? "selected" : ""
              }>${escapeHtml(formatShortBaseBadge(entry.base))}</option>`
          ),
        ].join("");
        const heightSourceHint =
          m.explicitSilhouetteHeight !== undefined
            ? `Measured STL body height (${m.silhouetteHeight.toFixed(2)}")`
            : `Base default silhouette height (${m.silhouetteHeight.toFixed(2)}")`;

        const catModelDef = ruleset.catalog.models[m.modelId];
        const modelVersionBadge =
          catModelDef?.rulesVersion === "1.0.2"
            ? `<span class="rules-version-badge" title="Crossover supplement rules version 1.0.2">[1.0.2]</span>`
            : "";

        const inMatchUnscripted = m.unscriptedNotices.filter(
          (n) => !n.isBookkeepingOnly
        );
        const unscriptedPill =
          inMatchUnscripted.length > 0
            ? `<span class="unscripted-pill" title="${escapeHtml(
                `${UNSCRIPTED_BASE_BANNER} — ${inMatchUnscripted[0].quip}`
              )}">⚠ Unscripted in v0.1 (${inMatchUnscripted.length})</span>`
            : "";

        const benchStatePill = `<span class="wbi-bench-state-pill ${
          m.checked ? "is-active" : "is-bench"
        }" data-wbi-state-pill="${idx}">${m.checked ? "ACTIVE" : "BENCH"}</span>`;

        return `
          <div class="wbi-model-row ${m.checked ? "" : "unchecked"}" data-wbi-row="${idx}">
            <input
              type="checkbox"
              class="wbi-model-check"
              data-wbi-check="${idx}"
              ${m.checked ? "checked" : ""}
              aria-label="Include ${escapeHtml(m.customName)}"
            />
            <input
              type="text"
              class="field-input compact-input wbi-code-input"
              data-wbi-code="${idx}"
              maxlength="6"
              value="${escapeHtml(m.code)}"
              title="Editable 2–3 char board token code"
            />
            <div class="wbi-model-main">
              <div class="wbi-model-name-line">
                <strong class="wbi-model-name" title="${escapeHtml(
                  m.customName
                )}">${escapeHtml(m.customName)}</strong>
                ${typeHtml}
                ${benchStatePill}
                ${modelVersionBadge}
                ${blessedBadge}
                ${costBadge}
                ${injuryBadge}
                ${unscriptedPill}
              </div>
              <div class="wbi-model-badges-line">
                <select
                  class="wbi-base-select"
                  data-wbi-base="${idx}"
                  aria-label="Override Base Size for ${escapeHtml(m.customName)}"
                  title="Override model base footprint"
                >
                  ${baseSelectOptions}
                </select>
                <span class="wbi-height-pill" data-wbi-height="${idx}" title="${escapeHtml(
                  heightSourceHint
                )}">H ${m.silhouetteHeight.toFixed(2)}"</span>
                <span class="wbi-stat-pill">${m.move}"${
          m.fly ? " FLY" : ""
        }</span>
                <span class="wbi-stat-pill">Rng ${formatStatDiceBadge(
                  m.stats.rangedDice
                )}</span>
                <span class="wbi-stat-pill">Mel ${formatStatDiceBadge(
                  m.stats.meleeDice
                )}</span>
                <span class="wbi-stat-pill">Arm ${m.stats.armour}</span>
                ${auraPillsHtml}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    this.modelsListEl
      .querySelectorAll<HTMLInputElement>("[data-wbi-check]")
      .forEach((chk) => {
        chk.addEventListener("change", () => {
          const idx = Number(chk.dataset.wbiCheck);
          this.setStagedModelActive(idx, chk.checked);
        });
      });

    this.modelsListEl
      .querySelectorAll<HTMLInputElement>("[data-wbi-code]")
      .forEach((codeIn) => {
        codeIn.addEventListener("input", () => {
          const idx = Number(codeIn.dataset.wbiCode);
          const model = wb.models[idx];
          if (!model) return;
          model.code = codeIn.value.trim();
          model.codeManuallyEdited = true;
          this.renderRosterChips();
        });
      });

    this.modelsListEl
      .querySelectorAll<HTMLSelectElement>("[data-wbi-base]")
      .forEach((baseSel) => {
        baseSel.addEventListener("change", () => {
          const idx = Number(baseSel.dataset.wbiBase);
          const model = wb.models[idx];
          if (!model) return;
          const entry = ruleset.baseCatalog.find((b) => b.id === baseSel.value);
          if (!entry) return;

          model.base = structuredClone(entry.base);
          // Preserve explicit measured STL silhouetteHeight if present; else update from baseCatalog
          model.silhouetteHeight =
            model.explicitSilhouetteHeight ?? entry.silhouetteHeight;

          const heightEl = this.modelsListEl.querySelector<HTMLSpanElement>(
            `[data-wbi-height="${idx}"]`
          );
          if (heightEl) {
            heightEl.textContent = `H ${model.silhouetteHeight.toFixed(2)}"`;
            heightEl.title =
              model.explicitSilhouetteHeight !== undefined
                ? `Measured STL body height (${model.silhouetteHeight.toFixed(2)}")`
                : `Base default silhouette height (${model.silhouetteHeight.toFixed(2)}")`;
          }
        });
      });

    this.syncCheckedTotalsBanner();
  }

  private setStagedModelActive(idx: number, active: boolean): void {
    const wb = this.stagedWarband;
    if (!wb) return;
    const model = wb.models[idx];
    if (!model) return;
    model.checked = active;
    const row = this.modelsListEl.querySelector<HTMLDivElement>(
      `[data-wbi-row="${idx}"]`
    );
    row?.classList.toggle("unchecked", !model.checked);
    const chk = this.modelsListEl.querySelector<HTMLInputElement>(
      `[data-wbi-check="${idx}"]`
    );
    if (chk) chk.checked = model.checked;
    const pill = this.modelsListEl.querySelector<HTMLSpanElement>(
      `[data-wbi-state-pill="${idx}"]`
    );
    if (pill) {
      pill.textContent = model.checked ? "ACTIVE" : "BENCH";
      pill.classList.toggle("is-active", model.checked);
      pill.classList.toggle("is-bench", !model.checked);
    }
    this.syncCheckedTotalsBanner();
  }

  private renderRosterChips(): void {
    const wb = this.stagedWarband;
    if (!wb) return;
    this.rosterChipsEl.innerHTML = wb.models
      .map((m, idx) => {
        const benched = !m.checked;
        const sameName =
          m.customName.trim().toLowerCase() ===
          m.modelName.trim().toLowerCase();
        const labelText = sameName
          ? m.modelName
          : `${m.customName} / ${m.modelName}`;
        const d = m.stats.costDucats ?? 0;
        const g = m.stats.costGlory ?? 0;
        const costText =
          d > 0 && g > 0 ? `${d}D +${g}G` : g > 0 ? `${g}G` : `${d}D`;
        const tip = `[${m.code}] ${labelText} • ${costText} — ${
          benched ? "BENCH (click to field)" : "ACTIVE (click to bench)"
        }`;
        return `
          <button
            type="button"
            class="roster-unit-chip ${benched ? "is-bench" : "is-active"}"
            data-wbi-unit-chip="${idx}"
            aria-pressed="${benched ? "false" : "true"}"
            title="${escapeHtml(tip)}"
          >
            <span class="ruc-code">${escapeHtml(m.code)}</span>
            <span class="ruc-label">${escapeHtml(labelText)}</span>
            <span class="ruc-cost">• ${escapeHtml(costText)}</span>
            ${benched ? `<span class="ruc-bench-tag">BENCH</span>` : ""}
          </button>
        `;
      })
      .join("");

    this.rosterChipsEl
      .querySelectorAll<HTMLButtonElement>("[data-wbi-unit-chip]")
      .forEach((chip) => {
        chip.addEventListener("click", () => {
          const idx = Number(chip.dataset.wbiUnitChip);
          const model = wb.models[idx];
          if (!model) return;
          this.setStagedModelActive(idx, !model.checked);
        });
      });
  }

  private syncCheckedTotalsBanner(): void {
    const wb = this.stagedWarband;
    if (!wb) return;

    const rs = computeReserveStatusSummary({
      models: wb.models.map((m) => ({
        ducats: m.stats.costDucats ?? 0,
        glory: m.stats.costGlory ?? 0,
        benched: !m.checked,
        autoBenched: m.autoBenched,
      })),
      exportedDucatRating: wb.ducatRating,
      exportedGloryRating: wb.gloryRating,
      reserveResolution: wb.reserveResolution,
    });

    const ratingHtml =
      rs.exportedDucatRating !== undefined
        ? `<span>Rating: <strong>${rs.exportedDucatRating}D / ${
            rs.exportedGloryRating ?? 0
          }G</strong></span>`
        : "";

    this.checkedSummaryEl.innerHTML = `
      <span>Fielded: <strong>${rs.fieldedDucats}D / ${rs.fieldedGlory}G</strong> (${rs.activeCount} Active • ${rs.benchedCount} Bench)</span>
      ${ratingHtml}
    `;

    if (rs.statusText) {
      this.reserveStatusEl.textContent = rs.statusText;
      this.reserveStatusEl.className = `msm-reserve-status tone-${rs.tone}`;
    } else {
      this.reserveStatusEl.textContent = "";
      this.reserveStatusEl.className = "msm-reserve-status hidden";
    }

    this.resetAutoBenchBtn.classList.toggle("hidden", !rs.hasAutoBench);
    this.resetAutoBenchBtn.disabled = rs.matchesAutoBench;

    this.renderRosterChips();

    const sideLabel = this.targetSide === "south" ? "South" : "North";
    this.deployBtn.disabled = rs.activeCount === 0;
    this.deployBtn.textContent =
      rs.activeCount > 0
        ? `⚔ Deploy Warband (${rs.activeCount} Active to ${sideLabel})`
        : "Select ≥1 Active Model to Deploy";
  }

  private handleDeployWarband(): void {
    const wb = this.stagedWarband;
    if (!wb) return;

    const checkedModels = wb.models.filter((m) => m.checked);
    if (checkedModels.length === 0) return;

    const deployedIds = this.store.deployImportedWarband({
      side: this.targetSide,
      warbandName: wb.warbandName,
      faction: wb.inferredFactionId ?? wb.inferredFactionName,
      mode: this.deployMode,
      units: checkedModels.map((m) => ({
        ...stagedModelToDeployUnit(m),
        ...(wb.inferredFactionId ? { factionId: wb.inferredFactionId } : {}),
      })),
    });

    const sideLabel = this.targetSide === "south" ? "South" : "North";
    this.close();
    this.callbacks.onToast(
      `Deployed ${deployedIds.length} models for "${wb.warbandName}" on ${sideLabel} (press Ctrl+Z to undo).`,
      "success"
    );
  }
}
