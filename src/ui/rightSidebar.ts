import { formatSignedInches } from "../engine/canvas";
import {
  computeLoS25D,
  formatAuraRadiiInput,
  formatBaseLabel,
  getEffectiveSilhouetteHeight,
  getTopmostTerrainAtPoint,
  parseAuraRadiiInput,
  polygonCentroid,
} from "../engine/geometry";
import { LoSSliceRenderer } from "../engine/losSlice";
import type { EngineStore } from "../engine/state";
import type {
  ScenarioMarkerKind,
  Side,
  UnitProfile,
} from "../engine/types";

export type ToastTone = "info" | "success" | "error";

export interface RightSidebarCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onOpenPasteModal: () => void;
}

const STANDARD_TERRAIN_TAGS = [
  "cover",
  "difficult",
  "dangerous",
  "impassable",
  "blocking",
  "trench",
  "climbable",
  "elevated",
] as const;

const QUICK_Z_PILLS = [-1, 0, 3, 4] as const;

export class RightSidebar {
  private root: HTMLElement;
  private store: EngineStore;
  private callbacks: RightSidebarCallbacks;

  // 1. Entity Inspector state
  private inspectorBodyEl!: HTMLDivElement;
  private inspectorBadgeEl!: HTMLSpanElement;
  private renderedEntityKey = "";
  private renderedCarrierUnitIdsKey = "";
  private renderedTerrainTagsKey = "";

  // 2. Range & 2.5D LoS Slice elements
  private losStatusBadgeEl!: HTMLSpanElement;
  private losObserverSelect!: HTMLSelectElement;
  private losTargetSelect!: HTMLSelectElement;
  private losSwapBtn!: HTMLButtonElement;
  private losClearBtn!: HTMLButtonElement;
  private losMetricsEl!: HTMLDivElement;
  private losSliceRenderer!: LoSSliceRenderer;
  private pendingObserverId: string | null = null;

  // 3. Match Tracker elements
  private turnLabelEl!: HTMLSpanElement;
  private turnPrevBtn!: HTMLButtonElement;
  private turnNextBtn!: HTMLButtonElement;
  private advanceTurnBtn!: HTMLButtonElement;
  private southNameInput!: HTMLInputElement;
  private northNameInput!: HTMLInputElement;
  private southVpValEl!: HTMLSpanElement;
  private northVpValEl!: HTMLSpanElement;
  private southDeedsValEl!: HTMLSpanElement;
  private northDeedsValEl!: HTMLSpanElement;
  private poolKeyInput!: HTMLInputElement;
  private poolsListEl!: HTMLDivElement;
  private matchNoteInput!: HTMLInputElement;

  // 4. Save / Bridge elements
  private ckptNameInput!: HTMLInputElement;
  private ckptSaveBtn!: HTMLButtonElement;
  private ckptListEl!: HTMLDivElement;
  private importFileInput!: HTMLInputElement;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks: RightSidebarCallbacks
  ) {
    this.root = container;
    this.store = store;
    this.callbacks = callbacks;

    this.buildDOM();
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private buildDOM(): void {
    const ruleset = this.store.getRuleset();
    const poolPresetBtns = ruleset.markerTypes
      .map(
        (m) =>
          `<button type="button" class="mini-chip" data-add-pool-preset="${escapeHtml(
            m.label
          )}" title="Add ${escapeHtml(m.label)} pool counter">+${escapeHtml(
            m.label
          )}</button>`
      )
      .join("");

    this.root.innerHTML = `
      <div class="drawer-header">
        <h2>Tactical Inspector</h2>
        <span class="drawer-sub">2.5D LoS • Match Tracker • State Bridge</span>
      </div>

      <div class="drawer-scroll">
        <!-- 1. ENTITY INSPECTOR -->
        <section class="panel-card">
          <div class="card-head-row">
            <h3 class="card-title">1. Entity Inspector</h3>
            <span id="rs-inspector-kind-badge" class="rs-kind-badge">BOARD</span>
          </div>
          <div id="rs-inspector-body" class="rs-inspector-body"></div>
        </section>

        <!-- 2. TWO-TOKEN RANGE & 2.5D LOS SLICE -->
        <section class="panel-card">
          <div class="card-head-row">
            <h3 class="card-title">2. Range &amp; 2.5D LoS</h3>
            <span id="rs-los-status-badge" class="los-badge los-idle">IDLE</span>
          </div>

          <div class="grid-2col">
            <div>
              <label class="field-label" for="rs-los-observer">Observer (A)</label>
              <select id="rs-los-observer" class="field-input compact-select"></select>
            </div>
            <div>
              <label class="field-label" for="rs-los-target">Measure / LoS Target (B)</label>
              <select id="rs-los-target" class="field-input compact-select"></select>
            </div>
          </div>

          <div class="btn-row">
            <button type="button" id="rs-los-swap" class="action-btn secondary-btn compact-btn">
              ⇄ Swap A ↔ B
            </button>
            <button type="button" id="rs-los-clear" class="action-btn ghost-btn compact-btn">
              Clear
            </button>
          </div>

          <div id="rs-los-metrics" class="los-metrics-bar hidden"></div>
          <div id="rs-los-slice-mount" class="los-slice-frame"></div>
          <div class="rs-micro-hint">Tip: Select Observer, then <kbd>Alt+Click</kbd> any unit on board.</div>
        </section>

        <!-- 3. MATCH TRACKER -->
        <section class="panel-card">
          <div class="card-head-row">
            <h3 class="card-title">3. Match Tracker</h3>
            <div class="stepper-inline">
              <button type="button" id="rs-turn-prev" class="step-btn" title="Previous Turn">−</button>
              <span id="rs-turn-label" class="turn-readout">Turn 1 / 6</span>
              <button type="button" id="rs-turn-next" class="step-btn" title="Increment Turn">+</button>
            </div>
          </div>

          <button type="button" id="rs-next-turn-clear" class="action-btn brass-btn compact-btn full-width">
            ⏭ Next Turn &amp; Clear Activated
          </button>

          <div class="tracker-sides-grid">
            <!-- SOUTH -->
            <div class="tracker-side-box side-box-south">
              <input type="text" id="rs-south-name" class="field-input compact-input side-name-south" maxlength="36" aria-label="South Force Name" />
              <div class="vp-row">
                <span>VP</span>
                <div class="stepper-inline">
                  <button type="button" class="step-btn" data-vp-step="south:-1">−</button>
                  <strong id="rs-south-vp">0</strong>
                  <button type="button" class="step-btn" data-vp-step="south:1">+</button>
                </div>
              </div>
              <div class="vp-row">
                <span>Deeds</span>
                <div class="stepper-inline">
                  <button type="button" class="step-btn" data-deeds-step="south:-1">−</button>
                  <strong id="rs-south-deeds">0</strong>
                  <button type="button" class="step-btn" data-deeds-step="south:1">+</button>
                </div>
              </div>
            </div>

            <!-- NORTH -->
            <div class="tracker-side-box side-box-north">
              <input type="text" id="rs-north-name" class="field-input compact-input side-name-north" maxlength="36" aria-label="North Force Name" />
              <div class="vp-row">
                <span>VP</span>
                <div class="stepper-inline">
                  <button type="button" class="step-btn" data-vp-step="north:-1">−</button>
                  <strong id="rs-north-vp">0</strong>
                  <button type="button" class="step-btn" data-vp-step="north:1">+</button>
                </div>
              </div>
              <div class="vp-row">
                <span>Deeds</span>
                <div class="stepper-inline">
                  <button type="button" class="step-btn" data-deeds-step="north:-1">−</button>
                  <strong id="rs-north-deeds">0</strong>
                  <button type="button" class="step-btn" data-deeds-step="north:1">+</button>
                </div>
              </div>
            </div>
          </div>

          <details class="collapsible-sub">
            <summary>Side Resource Pools</summary>
            <div class="sub-body">
              <div class="chip-wrap">${poolPresetBtns}</div>
              <div class="btn-row">
                <input type="text" id="rs-pool-key-input" class="field-input compact-input" maxlength="24" placeholder="Custom pool (e.g. Glory)" />
                <button type="button" id="rs-pool-add-btn" class="action-btn secondary-btn compact-btn">+ Add</button>
              </div>
              <div id="rs-pools-list" class="pools-list"></div>
            </div>
          </details>

          <div>
            <label class="field-label" for="rs-match-note">Turn / Match Note</label>
            <input type="text" id="rs-match-note" class="field-input compact-input" maxlength="240" placeholder="1-line tactical note..." />
          </div>
        </section>

        <!-- 4. CHECKPOINTS, FILE I/O & CLIPBOARD BRIDGE -->
        <section class="panel-card">
          <h3 class="card-title">4. Save &amp; State Bridge</h3>

          <div class="field-label">Named Checkpoints (Max 5 Slots)</div>
          <div class="btn-row">
            <input type="text" id="rs-ckpt-name" class="field-input compact-input" maxlength="36" placeholder="Checkpoint label..." />
            <button type="button" id="rs-ckpt-save" class="action-btn primary-btn compact-btn">
              Save (0/5)
            </button>
          </div>
          <div id="rs-ckpt-list" class="ckpt-list"></div>

          <div class="card-sep"></div>

          <div class="field-label">Match File (.tc-match.json)</div>
          <div class="grid-2col">
            <button type="button" id="rs-export-file" class="action-btn secondary-btn compact-btn">
              ⬇ Export File
            </button>
            <button type="button" id="rs-import-file-btn" class="action-btn secondary-btn compact-btn">
              ⬆ Import File
            </button>
          </div>
          <input type="file" id="rs-import-file-input" class="hidden" accept=".json,.tc-match.json,application/json" />

          <div class="card-sep"></div>

          <div class="field-label">Clipboard STATE Bridge</div>
          <div class="grid-2col">
            <button type="button" id="rs-copy-state" class="action-btn brass-btn compact-btn" title="Copy compact STATE JSON (x/y/z rounded to 2 decimals, rot integer degrees)">
              📋 Copy STATE
            </button>
            <button type="button" id="rs-paste-state" class="action-btn secondary-btn compact-btn" title="Paste and validate STATE JSON (Undoable via Ctrl+Z)">
              📥 Paste STATE
            </button>
          </div>
        </section>

        <!-- 5. PASS 3 DICE POOL TRAY PLACEHOLDER (COLLAPSED) -->
        <details class="panel-card placeholder-card pass3-details">
          <summary class="pass3-summary">
            <span class="card-title">5. Dice Pool Tray</span>
            <span class="placeholder-tag">M1 PASS 3</span>
          </summary>
          <p class="placeholder-copy">
            Reserved for ruleset-driven <code>2D6</code> / <code>3D6</code> (<code>Bloodbath</code> / <code>DEADLY</code>) manual dice pool roller, <code>±N DICE</code>, flat modifiers, kept/dropped dice display, and roll log.
          </p>
        </details>
      </div>
    `;

    // Query references
    this.inspectorBodyEl =
      this.root.querySelector<HTMLDivElement>("#rs-inspector-body")!;
    this.inspectorBadgeEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-inspector-kind-badge"
    )!;

    this.losStatusBadgeEl = this.root.querySelector<HTMLSpanElement>(
      "#rs-los-status-badge"
    )!;
    this.losObserverSelect =
      this.root.querySelector<HTMLSelectElement>("#rs-los-observer")!;
    this.losTargetSelect =
      this.root.querySelector<HTMLSelectElement>("#rs-los-target")!;
    this.losSwapBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-los-swap")!;
    this.losClearBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-los-clear")!;
    this.losMetricsEl =
      this.root.querySelector<HTMLDivElement>("#rs-los-metrics")!;
    const sliceMount = this.root.querySelector<HTMLDivElement>(
      "#rs-los-slice-mount"
    )!;
    this.losSliceRenderer = new LoSSliceRenderer(sliceMount);

    this.turnLabelEl =
      this.root.querySelector<HTMLSpanElement>("#rs-turn-label")!;
    this.turnPrevBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-turn-prev")!;
    this.turnNextBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-turn-next")!;
    this.advanceTurnBtn = this.root.querySelector<HTMLButtonElement>(
      "#rs-next-turn-clear"
    )!;
    this.southNameInput =
      this.root.querySelector<HTMLInputElement>("#rs-south-name")!;
    this.northNameInput =
      this.root.querySelector<HTMLInputElement>("#rs-north-name")!;
    this.southVpValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-south-vp")!;
    this.northVpValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-north-vp")!;
    this.southDeedsValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-south-deeds")!;
    this.northDeedsValEl =
      this.root.querySelector<HTMLSpanElement>("#rs-north-deeds")!;
    this.poolKeyInput =
      this.root.querySelector<HTMLInputElement>("#rs-pool-key-input")!;
    this.poolsListEl =
      this.root.querySelector<HTMLDivElement>("#rs-pools-list")!;
    this.matchNoteInput =
      this.root.querySelector<HTMLInputElement>("#rs-match-note")!;

    this.ckptNameInput =
      this.root.querySelector<HTMLInputElement>("#rs-ckpt-name")!;
    this.ckptSaveBtn =
      this.root.querySelector<HTMLButtonElement>("#rs-ckpt-save")!;
    this.ckptListEl =
      this.root.querySelector<HTMLDivElement>("#rs-ckpt-list")!;
    this.importFileInput = this.root.querySelector<HTMLInputElement>(
      "#rs-import-file-input"
    )!;

    this.bindStaticEvents();
  }

  private bindStaticEvents(): void {
    // LoS Pair controls
    this.losObserverSelect.addEventListener("change", () => {
      const obsId = this.losObserverSelect.value || null;
      this.pendingObserverId = obsId;
      const currentPair = this.store.getLoSPair();
      const tgtId = this.losTargetSelect.value || currentPair?.targetId || null;
      if (!obsId) {
        this.store.clearLoSPair();
        return;
      }
      if (tgtId && tgtId !== obsId) {
        this.store.setLoSPair({ observerId: obsId, targetId: tgtId });
      } else if (currentPair && tgtId === obsId) {
        this.store.clearLoSPair();
      } else {
        this.syncLoSCard();
      }
    });

    this.losTargetSelect.addEventListener("change", () => {
      const tgtId = this.losTargetSelect.value || null;
      const obsId =
        this.losObserverSelect.value ||
        this.pendingObserverId ||
        (this.store.getSelection()?.kind === "unit"
          ? this.store.getSelection()!.id
          : null);
      if (!tgtId || !obsId || obsId === tgtId) {
        this.store.clearLoSPair();
        return;
      }
      this.store.setLoSPair({ observerId: obsId, targetId: tgtId });
    });

    this.losSwapBtn.addEventListener("click", () => {
      this.store.swapLoSPair();
    });

    this.losClearBtn.addEventListener("click", () => {
      this.pendingObserverId = null;
      this.store.clearLoSPair();
    });

    // Match Tracker controls
    this.turnPrevBtn.addEventListener("click", () => {
      const t = this.store.getState().turn;
      if (t > 1) {
        this.store.updateMatchMeta({ turn: t - 1 });
      }
    });

    this.turnNextBtn.addEventListener("click", () => {
      this.store.updateMatchMeta({ turn: this.store.getState().turn + 1 });
    });

    this.advanceTurnBtn.addEventListener("click", () => {
      this.store.advanceTurnAndClearActivated();
      this.callbacks.onToast(
        `Advanced to Turn ${this.store.getState().turn} & cleared Activated flags.`,
        "info"
      );
    });

    bindBlurOnEnter(this.southNameInput);
    this.southNameInput.addEventListener("change", () => {
      this.store.updateMatchMeta({
        rosterNames: { south: this.southNameInput.value },
      });
    });

    bindBlurOnEnter(this.northNameInput);
    this.northNameInput.addEventListener("change", () => {
      this.store.updateMatchMeta({
        rosterNames: { north: this.northNameInput.value },
      });
    });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-vp-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [side, deltaStr] = (btn.dataset.vpStep ?? "").split(":");
          const delta = Number(deltaStr);
          const s = this.store.getState();
          if (side === "south") {
            this.store.updateMatchMeta({
              vp: { south: Math.max(0, s.vp.south + delta) },
            });
          } else if (side === "north") {
            this.store.updateMatchMeta({
              vp: { north: Math.max(0, s.vp.north + delta) },
            });
          }
        });
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-deeds-step]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [side, deltaStr] = (btn.dataset.deedsStep ?? "").split(":");
          const delta = Number(deltaStr);
          const s = this.store.getState();
          if (side === "south") {
            this.store.updateMatchMeta({
              deedsVp: { south: Math.max(0, s.deedsVp.south + delta) },
            });
          } else if (side === "north") {
            this.store.updateMatchMeta({
              deedsVp: { north: Math.max(0, s.deedsVp.north + delta) },
            });
          }
        });
      });

    const addPoolForBothSides = (rawKey: string): void => {
      const key = rawKey.trim();
      if (!key) return;
      const s = this.store.getState();
      if (!(key in s.sidePools.south)) {
        this.store.setSidePoolValue("south", key, 0);
      }
      if (!(key in s.sidePools.north)) {
        this.store.setSidePoolValue("north", key, 0);
      }
    };

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-add-pool-preset]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          addPoolForBothSides(btn.dataset.addPoolPreset ?? "");
        });
      });

    bindBlurOnEnter(this.poolKeyInput);
    this.root
      .querySelector<HTMLButtonElement>("#rs-pool-add-btn")!
      .addEventListener("click", () => {
        addPoolForBothSides(this.poolKeyInput.value);
        this.poolKeyInput.value = "";
      });

    bindBlurOnEnter(this.matchNoteInput);
    this.matchNoteInput.addEventListener("change", () => {
      this.store.updateMatchMeta({ note: this.matchNoteInput.value });
    });

    // Save / Bridge controls
    bindBlurOnEnter(this.ckptNameInput);
    this.ckptSaveBtn.addEventListener("click", () => {
      const res = this.store.saveCheckpoint(this.ckptNameInput.value);
      if (!res.ok) {
        this.callbacks.onToast(res.error, "error");
        return;
      }
      this.ckptNameInput.value = "";
      this.callbacks.onToast(
        `Saved checkpoint "${res.slot.name}".`,
        "success"
      );
    });

    this.root
      .querySelector<HTMLButtonElement>("#rs-export-file")!
      .addEventListener("click", () => this.handleExportMatchFile());

    this.root
      .querySelector<HTMLButtonElement>("#rs-import-file-btn")!
      .addEventListener("click", () => this.importFileInput.click());

    this.importFileInput.addEventListener("change", () => {
      void this.handleImportMatchFile();
    });

    this.root
      .querySelector<HTMLButtonElement>("#rs-copy-state")!
      .addEventListener("click", () => {
        void this.handleCopyStateJson();
      });

    this.root
      .querySelector<HTMLButtonElement>("#rs-paste-state")!
      .addEventListener("click", () => {
        this.callbacks.onOpenPasteModal();
      });
  }

  /* ==========================================================================
   * Store Synchronization
   * ======================================================================== */

  private syncFromStore(): void {
    this.syncEntityInspector();
    this.syncLoSCard();
    this.syncMatchTracker();
    this.syncCheckpoints();
  }

  private getAllBoardUnits(): UnitProfile[] {
    const state = this.store.getState();
    return [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ].filter((p) => Boolean(state.units[p.id]));
  }

  /* ==========================================================================
   * 1. Entity Inspector Card (Focus-Safe Incremental DOM Updates)
   * ======================================================================== */

  private syncEntityInspector(): void {
    const state = this.store.getState();
    const sel = this.store.getSelection();

    if (!sel) {
      this.inspectorBadgeEl.textContent = "BOARD";
      this.renderedEntityKey = "none";
      const unitCount = this.getAllBoardUnits().length;
      const carriedRows = state.scenarioMarkers
        .filter((m) => Boolean(m.carriedByUnitId))
        .map((m) => {
          const carrier = m.carriedByUnitId
            ? this.store.findUnitProfile(m.carriedByUnitId)
            : undefined;
          return `<button type="button" class="mini-chip" data-jump-marker="${escapeHtml(
            m.id
          )}">⊕ ${escapeHtml(m.label)} (${
            carrier ? escapeHtml(carrier.code) : "carried"
          })</button>`;
        })
        .join("");

      this.inspectorBodyEl.innerHTML = `
        <div class="rs-empty">Click any token, terrain piece, DZ, or marker to inspect.</div>
        <div class="rs-stat-grid">
          <div><span>Board</span><strong>${state.board.width}" × ${state.board.height}"</strong></div>
          <div><span>Tokens</span><strong>${unitCount}</strong></div>
          <div><span>Terrain</span><strong>${state.terrain.length}</strong></div>
          <div><span>Markers</span><strong>${state.scenarioMarkers.length}</strong></div>
        </div>
        ${
          carriedRows
            ? `<div class="field-label">Carried Markers</div><div class="chip-wrap">${carriedRows}</div>`
            : ""
        }
      `;
      this.inspectorBodyEl
        .querySelectorAll<HTMLButtonElement>("[data-jump-marker]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const mid = btn.dataset.jumpMarker;
            if (mid) this.store.selectEntity({ kind: "marker", id: mid });
          });
        });
      return;
    }

    const nextKey = `${sel.kind}:${sel.id}`;

    if (sel.kind === "unit") {
      const profile = this.store.findUnitProfile(sel.id);
      const u = state.units[sel.id];
      if (!profile || !u) return;

      this.inspectorBadgeEl.textContent = `${profile.side.toUpperCase()} UNIT`;
      if (this.renderedEntityKey !== nextKey) {
        this.renderedEntityKey = nextKey;
        this.buildUnitInspectorDOM(profile.id);
      }
      this.updateUnitInspectorValues(profile, u);
      return;
    }

    if (sel.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === sel.id);
      if (!piece) return;

      this.inspectorBadgeEl.textContent = piece.locked ? "TERRAIN 🔒" : "TERRAIN";
      const allTags = Array.from(
        new Set([...STANDARD_TERRAIN_TAGS, ...piece.tags])
      );
      const tagsKey = allTags.join("|");
      if (
        this.renderedEntityKey !== nextKey ||
        this.renderedTerrainTagsKey !== tagsKey
      ) {
        this.renderedEntityKey = nextKey;
        this.renderedTerrainTagsKey = tagsKey;
        this.buildTerrainInspectorDOM(piece.id, allTags);
      }
      this.updateTerrainInspectorValues(piece.id);
      return;
    }

    if (sel.kind === "marker") {
      const marker = state.scenarioMarkers.find((m) => m.id === sel.id);
      if (!marker) return;

      this.inspectorBadgeEl.textContent = "MARKER";
      const units = this.getAllBoardUnits();
      const unitsKey = units.map((u) => `${u.id}:${u.code}:${u.name}`).join("|");
      if (
        this.renderedEntityKey !== nextKey ||
        this.renderedCarrierUnitIdsKey !== unitsKey
      ) {
        this.renderedEntityKey = nextKey;
        this.renderedCarrierUnitIdsKey = unitsKey;
        this.buildMarkerInspectorDOM(marker.id, units);
      }
      this.updateMarkerInspectorValues(marker.id);
      return;
    }

    if (sel.kind === "dz") {
      const dz = state.deploymentZones.find((d) => d.id === sel.id);
      if (!dz) return;

      this.inspectorBadgeEl.textContent = "DEPLOY ZONE";
      if (this.renderedEntityKey !== nextKey) {
        this.renderedEntityKey = nextKey;
        this.buildDzInspectorDOM(dz.id);
      }
      this.updateDzInspectorValues(dz.id);
    }
  }

  private buildUnitInspectorDOM(unitId: string): void {
    const ruleset = this.store.getRuleset();

    const quickZPillsHtml = QUICK_Z_PILLS.map(
      (zVal) =>
        `<button type="button" class="mini-chip" data-unit-quick-z="${zVal}">${formatSignedInches(
          zVal
        )}</button>`
    ).join("");

    const markerRowsHtml = ruleset.markerTypes
      .map(
        (m) => `
          <div class="marker-stepper-row" data-marker-row="${escapeHtml(m.id)}">
            <span class="marker-dot" style="background:${escapeHtml(m.color)}"></span>
            <span class="marker-name">${escapeHtml(m.label)}</span>
            <div class="stepper-inline">
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:-1">−</button>
              <strong class="marker-val" data-marker-val="${escapeHtml(
                m.id
              )}">0</strong>
              <button type="button" class="step-btn" data-marker-delta="${escapeHtml(
                m.id
              )}:1">+</button>
            </div>
          </div>
        `
      )
      .join("");

    const flagChipsHtml = ruleset.statusFlags
      .map(
        (f) => `
          <button type="button" class="flag-chip" data-flag-toggle="${escapeHtml(
            f.id
          )}">
            ${escapeHtml(f.label)}${f.halvesHeight ? " (½H)" : ""}
          </button>
        `
      )
      .join("");

    this.inspectorBodyEl.innerHTML = `
      <div class="rs-submeta" id="ui-unit-submeta"></div>

      <div class="grid-code-name">
        <div>
          <label class="field-label" for="ui-unit-code">Code</label>
          <input type="text" id="ui-unit-code" class="field-input compact-input" maxlength="8" />
        </div>
        <div>
          <label class="field-label" for="ui-unit-name">Name</label>
          <input type="text" id="ui-unit-name" class="field-input compact-input" maxlength="48" />
        </div>
      </div>

      <div class="grid-2col align-center-row">
        <div>
          <label class="field-label" for="ui-unit-move">Move (in)</label>
          <input type="number" id="ui-unit-move" class="field-input compact-input" min="0" max="48" step="0.5" />
        </div>
        <label class="checkbox-row fly-checkbox">
          <input type="checkbox" id="ui-unit-fly" />
          <span>Fly</span>
        </label>
      </div>

      <div class="grid-2col align-center-row">
        <div>
          <label class="field-label" for="ui-unit-sil">Silhouette (in)</label>
          <input type="number" id="ui-unit-sil" class="field-input compact-input" min="0.25" max="24" step="0.25" />
        </div>
        <div class="eff-height-box" id="ui-unit-eff-height">Eff: 1.5"</div>
      </div>

      <div>
        <label class="field-label" for="ui-unit-auras">Base-Edge Auras (in, comma-sep)</label>
        <input type="text" id="ui-unit-auras" class="field-input compact-input" placeholder="e.g. 6, 8" />
      </div>

      <div class="card-sep"></div>

      <div class="field-label">Elevation Z (Unrestricted)</div>
      <div class="z-control-row">
        <button type="button" id="ui-unit-z-dec" class="step-btn wide-step">−0.5"</button>
        <input type="number" id="ui-unit-z" class="field-input compact-input text-center" step="0.25" min="-24" max="36" />
        <button type="button" id="ui-unit-z-inc" class="step-btn wide-step">+0.5"</button>
      </div>
      <div class="chip-wrap">${quickZPillsHtml}</div>
      <button type="button" id="ui-unit-snap-z" class="action-btn secondary-btn compact-btn full-width">
        ⤓ Snap z to Terrain
      </button>

      <div class="card-sep"></div>

      <div class="field-label">Markers</div>
      <div class="markers-grid">${markerRowsHtml}</div>

      <div class="field-label">Status Flags</div>
      <div class="chip-wrap">${flagChipsHtml}</div>

      <div id="ui-unit-carried-wrap" class="hidden"></div>

      <div>
        <label class="field-label" for="ui-unit-notes">Unit Notes</label>
        <input type="text" id="ui-unit-notes" class="field-input compact-input" maxlength="140" placeholder="Equipment / status note..." />
      </div>
    `;

    const codeIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-code"
    )!;
    const nameIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-name"
    )!;
    const moveIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-move"
    )!;
    const flyIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-fly"
    )!;
    const silIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-sil"
    )!;
    const aurasIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-auras"
    )!;
    const zIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-z")!;
    const notesIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-unit-notes"
    )!;

    for (const el of [codeIn, nameIn, moveIn, silIn, aurasIn, zIn, notesIn]) {
      bindBlurOnEnter(el);
    }

    codeIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, { code: codeIn.value });
    });
    nameIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, { name: nameIn.value });
    });
    moveIn.addEventListener("change", () => {
      const val = Number.parseFloat(moveIn.value);
      if (Number.isFinite(val)) {
        this.store.updateUnitProfile(unitId, { move: val });
      }
    });
    flyIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, { fly: flyIn.checked });
    });
    silIn.addEventListener("change", () => {
      const val = Number.parseFloat(silIn.value);
      if (Number.isFinite(val) && val > 0) {
        this.store.updateUnitProfile(unitId, { silhouetteHeight: val });
      }
    });
    aurasIn.addEventListener("change", () => {
      this.store.updateUnitProfile(unitId, {
        auras: parseAuraRadiiInput(aurasIn.value),
      });
    });

    zIn.addEventListener("change", () => {
      const val = Number.parseFloat(zIn.value);
      if (Number.isFinite(val)) {
        this.store.updateUnitState(unitId, { z: val });
      }
    });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-unit-z-dec")!
      .addEventListener("click", () => {
        const cur = this.store.getState().units[unitId]?.z ?? 0;
        this.store.updateUnitState(unitId, { z: cur - 0.5 });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-unit-z-inc")!
      .addEventListener("click", () => {
        const cur = this.store.getState().units[unitId]?.z ?? 0;
        this.store.updateUnitState(unitId, { z: cur + 0.5 });
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-unit-quick-z]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const zVal = Number.parseFloat(btn.dataset.unitQuickZ ?? "0");
          if (Number.isFinite(zVal)) {
            this.store.updateUnitState(unitId, { z: zVal });
          }
        });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-unit-snap-z")!
      .addEventListener("click", () => {
        this.store.snapUnitZToTerrain(unitId);
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-marker-delta]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const [mId, dStr] = (btn.dataset.markerDelta ?? "").split(":");
          const delta = Number(dStr);
          if (mId && Number.isFinite(delta)) {
            this.store.adjustUnitMarker(unitId, mId, delta);
          }
        });
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-flag-toggle]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const fId = btn.dataset.flagToggle;
          if (fId) {
            this.store.toggleUnitFlag(unitId, fId);
          }
        });
      });

    notesIn.addEventListener("change", () => {
      this.store.updateUnitState(unitId, { notes: notesIn.value });
    });
  }

  private updateUnitInspectorValues(
    profile: UnitProfile,
    u: { x: number; y: number; z: number; rot: number; markers: Record<string, number>; flags: string[]; notes?: string }
  ): void {
    const state = this.store.getState();
    const ruleset = this.store.getRuleset();

    const submetaEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-submeta"
    );
    if (submetaEl) {
      submetaEl.textContent = `${formatBaseLabel(profile.base)} • Pos (${u.x.toFixed(
        2
      )}", ${u.y.toFixed(2)}") • Facing ${Math.round(u.rot)}°`;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-code"),
      profile.code
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-name"),
      profile.name
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-move"),
      `${profile.move}`
    );
    const flyIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-fly");
    if (flyIn) flyIn.checked = profile.fly;

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-sil"),
      `${profile.silhouetteHeight}`
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-auras"),
      formatAuraRadiiInput(profile.auras)
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-z"),
      `${u.z}`
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-unit-notes"),
      u.notes ?? ""
    );

    const effH = getEffectiveSilhouetteHeight(profile, u, ruleset.statusFlags);
    const isHalved = Math.abs(effH - profile.silhouetteHeight) > 1e-4;
    const effEl = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-eff-height"
    );
    if (effEl) {
      effEl.textContent = isHalved
        ? `Eff: ${effH}" (½ Height)`
        : `Eff: ${effH}"`;
      effEl.classList.toggle("halved", isHalved);
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-unit-quick-z]")
      .forEach((btn) => {
        const zVal = Number.parseFloat(btn.dataset.unitQuickZ ?? "NaN");
        btn.classList.toggle("active", Math.abs(u.z - zVal) < 1e-4);
      });

    const underPiece = getTopmostTerrainAtPoint(
      { x: u.x, y: u.y },
      state.terrain
    );
    const snapTargetZ = underPiece ? underPiece.floorZ : 0;
    const snapBtn =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>("#ui-unit-snap-z");
    if (snapBtn) {
      const where = underPiece ? underPiece.label : "Ground";
      snapBtn.textContent = `⤓ Snap z to Terrain (${formatSignedInches(
        snapTargetZ
      )} ${where})`;
    }

    for (const m of ruleset.markerTypes) {
      const count = u.markers[m.id] ?? 0;
      const valEl = this.inspectorBodyEl.querySelector<HTMLElement>(
        `[data-marker-val="${m.id}"]`
      );
      if (valEl) {
        valEl.textContent = `${count}`;
        valEl.classList.toggle("nonzero", count > 0);
      }
      const decBtn = this.inspectorBodyEl.querySelector<HTMLButtonElement>(
        `[data-marker-delta="${m.id}:-1"]`
      );
      const incBtn = this.inspectorBodyEl.querySelector<HTMLButtonElement>(
        `[data-marker-delta="${m.id}:1"]`
      );
      if (decBtn) decBtn.disabled = count <= 0;
      if (incBtn) incBtn.disabled = count >= m.max;
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-flag-toggle]")
      .forEach((btn) => {
        const fId = btn.dataset.flagToggle ?? "";
        btn.classList.toggle("active", u.flags.includes(fId));
      });

    const carriedWrap = this.inspectorBodyEl.querySelector<HTMLDivElement>(
      "#ui-unit-carried-wrap"
    );
    if (carriedWrap) {
      const carried = state.scenarioMarkers.filter(
        (m) => m.carriedByUnitId === profile.id
      );
      if (carried.length === 0) {
        carriedWrap.classList.add("hidden");
        carriedWrap.innerHTML = "";
      } else {
        carriedWrap.classList.remove("hidden");
        carriedWrap.innerHTML = `
          <div class="field-label">Carrying Marker</div>
          <div class="chip-wrap">
            ${carried
              .map(
                (m) =>
                  `<button type="button" class="mini-chip active" data-inspect-carried="${escapeHtml(
                    m.id
                  )}">⊕ ${escapeHtml(m.label)} (Inspect)</button>`
              )
              .join("")}
          </div>
        `;
        carriedWrap
          .querySelectorAll<HTMLButtonElement>("[data-inspect-carried]")
          .forEach((btn) => {
            btn.addEventListener("click", () => {
              const mid = btn.dataset.inspectCarried;
              if (mid) this.store.selectEntity({ kind: "marker", id: mid });
            });
          });
      }
    }
  }

  private buildTerrainInspectorDOM(terrainId: string, allTags: string[]): void {
    const tagChipsHtml = allTags
      .map(
        (tag) =>
          `<button type="button" class="flag-chip" data-terr-tag="${escapeHtml(
            tag
          )}">${escapeHtml(tag)}</button>`
      )
      .join("");

    this.inspectorBodyEl.innerHTML = `
      <div class="rs-submeta" id="ui-terr-submeta"></div>

      <div>
        <label class="field-label" for="ui-terr-label">Label</label>
        <input type="text" id="ui-terr-label" class="field-input compact-input" maxlength="40" />
      </div>

      <div class="grid-2col">
        <div>
          <label class="field-label" for="ui-terr-floor">Floor Z (in)</label>
          <div class="z-control-row">
            <button type="button" class="step-btn" id="ui-terr-floor-dec">−</button>
            <input type="number" id="ui-terr-floor" class="field-input compact-input text-center" step="0.5" min="-24" max="36" />
            <button type="button" class="step-btn" id="ui-terr-floor-inc">+</button>
          </div>
        </div>
        <div>
          <label class="field-label" for="ui-terr-block">Blocking Z (in)</label>
          <div class="z-control-row">
            <button type="button" class="step-btn" id="ui-terr-block-dec">−</button>
            <input type="number" id="ui-terr-block" class="field-input compact-input text-center" step="0.5" min="-24" max="36" />
            <button type="button" class="step-btn" id="ui-terr-block-inc">+</button>
          </div>
        </div>
      </div>

      <button type="button" id="ui-terr-lock-btn" class="action-btn secondary-btn compact-btn full-width">
        Lock Piece
      </button>

      <div class="field-label">Semantic Tags</div>
      <div class="chip-wrap">${tagChipsHtml}</div>
    `;

    const labelIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-label"
    )!;
    const floorIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-floor"
    )!;
    const blockIn = this.inspectorBodyEl.querySelector<HTMLInputElement>(
      "#ui-terr-block"
    )!;

    for (const el of [labelIn, floorIn, blockIn]) {
      bindBlurOnEnter(el);
    }

    labelIn.addEventListener("change", () => {
      this.store.updateTerrainPiece(terrainId, { label: labelIn.value });
    });
    floorIn.addEventListener("change", () => {
      const val = Number.parseFloat(floorIn.value);
      if (Number.isFinite(val)) {
        this.store.updateTerrainPiece(terrainId, { floorZ: val });
      }
    });
    blockIn.addEventListener("change", () => {
      const val = Number.parseFloat(blockIn.value);
      if (Number.isFinite(val)) {
        this.store.updateTerrainPiece(terrainId, { blockingZ: val });
      }
    });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-floor-dec")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p) this.store.updateTerrainPiece(terrainId, { floorZ: p.floorZ - 0.5 });
      });
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-floor-inc")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p) this.store.updateTerrainPiece(terrainId, { floorZ: p.floorZ + 0.5 });
      });
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-block-dec")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p)
          this.store.updateTerrainPiece(terrainId, {
            blockingZ: p.blockingZ - 0.5,
          });
      });
    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-block-inc")!
      .addEventListener("click", () => {
        const p = this.store.getState().terrain.find((t) => t.id === terrainId);
        if (p)
          this.store.updateTerrainPiece(terrainId, {
            blockingZ: p.blockingZ + 0.5,
          });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-terr-lock-btn")!
      .addEventListener("click", () => {
        this.store.toggleTerrainLock(terrainId);
      });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-terr-tag]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const tag = btn.dataset.terrTag;
          if (tag) this.store.toggleTerrainTag(terrainId, tag);
        });
      });
  }

  private updateTerrainInspectorValues(terrainId: string): void {
    const piece = this.store.getState().terrain.find((t) => t.id === terrainId);
    if (!piece) return;

    const c = polygonCentroid(piece.points);
    const subEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-terr-submeta");
    if (subEl) {
      subEl.textContent = `Preset: ${piece.presetId} • Centroid (${c.x.toFixed(
        1
      )}", ${c.y.toFixed(1)}") • ${piece.points.length} vertices`;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-label"),
      piece.label
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-floor"),
      `${piece.floorZ}`
    );
    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-block"),
      `${piece.blockingZ}`
    );

    const lockBtn =
      this.inspectorBodyEl.querySelector<HTMLButtonElement>("#ui-terr-lock-btn");
    if (lockBtn) {
      lockBtn.textContent = piece.locked
        ? "🔓 Unlock Terrain Piece"
        : "🔒 Lock Terrain Piece";
      lockBtn.classList.toggle("brass-btn", piece.locked);
      lockBtn.classList.toggle("secondary-btn", !piece.locked);
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-terr-tag]")
      .forEach((btn) => {
        const tag = btn.dataset.terrTag ?? "";
        btn.classList.toggle("active", piece.tags.includes(tag));
      });
  }

  private buildMarkerInspectorDOM(
    markerId: string,
    units: UnitProfile[]
  ): void {
    const carrierOpts = [
      `<option value="">— None (On Ground) —</option>`,
      ...units.map(
        (u) =>
          `<option value="${escapeHtml(u.id)}">[${escapeHtml(
            u.code
          )}] ${escapeHtml(u.name)} (${u.side.toUpperCase()})</option>`
      ),
    ].join("");

    this.inspectorBodyEl.innerHTML = `
      <div class="rs-submeta" id="ui-mk-submeta"></div>

      <div class="grid-2col">
        <div>
          <label class="field-label" for="ui-mk-label">Label</label>
          <input type="text" id="ui-mk-label" class="field-input compact-input" maxlength="20" />
        </div>
        <div>
          <label class="field-label" for="ui-mk-kind">Kind</label>
          <select id="ui-mk-kind" class="field-input compact-select">
            <option value="objective">Objective</option>
            <option value="interactable">Interactable</option>
            <option value="relic">Relic</option>
          </select>
        </div>
      </div>

      <div>
        <div class="field-label">Controlled By</div>
        <div class="segmented-group full-seg">
          <button type="button" class="seg-btn" data-mk-ctrl="neutral">Neutral</button>
          <button type="button" class="seg-btn" data-mk-ctrl="south">South</button>
          <button type="button" class="seg-btn" data-mk-ctrl="north">North</button>
        </div>
      </div>

      <div>
        <label class="field-label" for="ui-mk-z">Elevation Z (in)</label>
        <div class="z-control-row">
          <button type="button" class="step-btn wide-step" id="ui-mk-z-dec">−0.5"</button>
          <input type="number" id="ui-mk-z" class="field-input compact-input text-center" step="0.25" min="-24" max="36" />
          <button type="button" class="step-btn wide-step" id="ui-mk-z-inc">+0.5"</button>
        </div>
      </div>

      <div>
        <label class="field-label" for="ui-mk-carrier">Carrier Token</label>
        <select id="ui-mk-carrier" class="field-input compact-select">
          ${carrierOpts}
        </select>
      </div>
    `;

    const labelIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-label")!;
    const kindSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-kind")!;
    const zIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-z")!;
    const carrierSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-carrier")!;

    bindBlurOnEnter(labelIn);
    bindBlurOnEnter(zIn);

    labelIn.addEventListener("change", () => {
      this.store.updateScenarioMarker(markerId, { label: labelIn.value });
    });

    kindSel.addEventListener("change", () => {
      this.store.updateScenarioMarker(markerId, {
        kind: kindSel.value as ScenarioMarkerKind,
      });
    });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-mk-ctrl]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const ctrl = btn.dataset.mkCtrl as "neutral" | Side;
          this.store.updateScenarioMarker(markerId, { controlledBy: ctrl });
        });
      });

    zIn.addEventListener("change", () => {
      const val = Number.parseFloat(zIn.value);
      if (Number.isFinite(val)) {
        this.store.updateScenarioMarker(markerId, { z: val });
      }
    });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-mk-z-dec")!
      .addEventListener("click", () => {
        const m = this.store
          .getState()
          .scenarioMarkers.find((x) => x.id === markerId);
        if (m) this.store.updateScenarioMarker(markerId, { z: m.z - 0.5 });
      });

    this.inspectorBodyEl
      .querySelector<HTMLButtonElement>("#ui-mk-z-inc")!
      .addEventListener("click", () => {
        const m = this.store
          .getState()
          .scenarioMarkers.find((x) => x.id === markerId);
        if (m) this.store.updateScenarioMarker(markerId, { z: m.z + 0.5 });
      });

    carrierSel.addEventListener("change", () => {
      this.store.updateScenarioMarker(markerId, {
        carriedByUnitId: carrierSel.value || null,
      });
    });
  }

  private updateMarkerInspectorValues(markerId: string): void {
    const marker = this.store
      .getState()
      .scenarioMarkers.find((m) => m.id === markerId);
    if (!marker) return;

    const subEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-mk-submeta");
    if (subEl) {
      subEl.textContent = `Position (${marker.x.toFixed(2)}", ${marker.y.toFixed(
        2
      )}") • Z ${formatSignedInches(marker.z)}`;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-label"),
      marker.label
    );
    const kindSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-kind");
    if (kindSel && kindSel.value !== marker.kind) {
      kindSel.value = marker.kind;
    }

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-mk-ctrl]")
      .forEach((btn) => {
        btn.classList.toggle(
          "active",
          btn.dataset.mkCtrl === marker.controlledBy
        );
      });

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-z"),
      `${marker.z}`
    );

    const carrierSel =
      this.inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-carrier");
    if (carrierSel) {
      const targetVal = marker.carriedByUnitId ?? "";
      if (carrierSel.value !== targetVal) {
        carrierSel.value = targetVal;
      }
    }
  }

  private buildDzInspectorDOM(dzId: string): void {
    this.inspectorBodyEl.innerHTML = `
      <div class="rs-submeta" id="ui-dz-submeta"></div>
      <div>
        <label class="field-label" for="ui-dz-label">Label</label>
        <input type="text" id="ui-dz-label" class="field-input compact-input" maxlength="40" />
      </div>
      <div>
        <div class="field-label">Side</div>
        <div class="segmented-group full-seg">
          <button type="button" class="seg-btn" data-dz-side="south">South</button>
          <button type="button" class="seg-btn" data-dz-side="north">North</button>
        </div>
      </div>
    `;

    const labelIn =
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-dz-label")!;
    bindBlurOnEnter(labelIn);
    labelIn.addEventListener("change", () => {
      this.store.updateDeploymentZone(dzId, { label: labelIn.value });
    });

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-dz-side]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const side = btn.dataset.dzSide as Side;
          this.store.updateDeploymentZone(dzId, { side });
        });
      });
  }

  private updateDzInspectorValues(dzId: string): void {
    const dz = this.store
      .getState()
      .deploymentZones.find((d) => d.id === dzId);
    if (!dz) return;

    const subEl =
      this.inspectorBodyEl.querySelector<HTMLDivElement>("#ui-dz-submeta");
    if (subEl) {
      subEl.textContent = `${dz.points.length} polygon vertices (drag handles on board)`;
    }

    setInputValueIfUnfocused(
      this.inspectorBodyEl.querySelector<HTMLInputElement>("#ui-dz-label"),
      dz.label
    );

    this.inspectorBodyEl
      .querySelectorAll<HTMLButtonElement>("[data-dz-side]")
      .forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.dzSide === dz.side);
      });
  }

  /* ==========================================================================
   * 2. Range & 2.5D LoS Elevation Slice Card
   * ======================================================================== */

  private syncLoSCard(): void {
    const state = this.store.getState();
    const sel = this.store.getSelection();
    const pair = this.store.getLoSPair();
    const units = this.getAllBoardUnits();

    if (
      this.pendingObserverId &&
      !units.some((u) => u.id === this.pendingObserverId)
    ) {
      this.pendingObserverId = null;
    }

    const activeObsId =
      pair?.observerId ??
      (sel?.kind === "unit" ? sel.id : this.pendingObserverId);
    const activeTgtId = pair?.targetId ?? "";

    this.losObserverSelect.innerHTML = [
      `<option value="">— Select Observer —</option>`,
      ...units.map(
        (u) =>
          `<option value="${escapeHtml(u.id)}">[${escapeHtml(
            u.code
          )}] ${escapeHtml(u.name)}</option>`
      ),
    ].join("");
    this.losObserverSelect.value = activeObsId ?? "";

    this.losTargetSelect.innerHTML = [
      `<option value="">— Pick Target —</option>`,
      ...units
        .filter((u) => u.id !== activeObsId)
        .map(
          (u) =>
            `<option value="${escapeHtml(u.id)}">[${escapeHtml(
              u.code
            )}] ${escapeHtml(u.name)}</option>`
        ),
    ].join("");
    this.losTargetSelect.value = activeTgtId;
    this.losTargetSelect.disabled = !activeObsId || units.length < 2;

    this.losSwapBtn.disabled = !pair;
    this.losClearBtn.disabled = !pair;

    if (!pair) {
      this.losStatusBadgeEl.className = "los-badge los-idle";
      this.losStatusBadgeEl.textContent = "IDLE";
      this.losMetricsEl.classList.add("hidden");
      this.losSliceRenderer.render(null);
      return;
    }

    const obsProfile = this.store.findUnitProfile(pair.observerId);
    const obsState = state.units[pair.observerId];
    const tgtProfile = this.store.findUnitProfile(pair.targetId);
    const tgtState = state.units[pair.targetId];

    if (!obsProfile || !obsState || !tgtProfile || !tgtState) {
      this.losStatusBadgeEl.className = "los-badge los-idle";
      this.losStatusBadgeEl.textContent = "IDLE";
      this.losMetricsEl.classList.add("hidden");
      this.losSliceRenderer.render(null);
      return;
    }

    const los = computeLoS25D({
      observerProfile: obsProfile,
      observerState: obsState,
      targetProfile: tgtProfile,
      targetState: tgtState,
      terrain: state.terrain,
      statusFlags: this.store.getRuleset().statusFlags,
    });

    const statusClass =
      los.status === "CLEAR"
        ? "los-clear"
        : los.status === "PARTIAL"
        ? "los-partial"
        : "los-blocked";
    this.losStatusBadgeEl.className = `los-badge ${statusClass}`;
    this.losStatusBadgeEl.textContent = los.status;

    this.losMetricsEl.classList.remove("hidden");
    this.losMetricsEl.innerHTML = `
      <div><span>2D Gap</span><strong>${los.horizGap.toFixed(2)}"</strong></div>
      <div><span>3D Gap</span><strong>${los.gap3D.toFixed(2)}"</strong></div>
      <div class="los-span-col">
        <span>Eye → Target Z</span>
        <strong>${formatSignedInches(los.eyeZ)} → [${formatSignedInches(
      los.z2
    )}..${formatSignedInches(los.z2 + los.h2)}]</strong>
      </div>
    `;

    this.losSliceRenderer.render(los, obsProfile, tgtProfile);
  }

  /* ==========================================================================
   * 3. Match Tracker Card
   * ======================================================================== */

  private syncMatchTracker(): void {
    const state = this.store.getState();

    this.turnLabelEl.textContent = `Turn ${state.turn} / ${state.maxTurns}`;
    this.turnPrevBtn.disabled = state.turn <= 1;

    setInputValueIfUnfocused(this.southNameInput, state.rosters.south.name);
    setInputValueIfUnfocused(this.northNameInput, state.rosters.north.name);

    this.southVpValEl.textContent = `${state.vp.south}`;
    this.northVpValEl.textContent = `${state.vp.north}`;
    this.southDeedsValEl.textContent = `${state.deedsVp.south}`;
    this.northDeedsValEl.textContent = `${state.deedsVp.north}`;

    setInputValueIfUnfocused(this.matchNoteInput, state.note);

    const allKeys = Array.from(
      new Set([
        ...Object.keys(state.sidePools.south),
        ...Object.keys(state.sidePools.north),
      ])
    );

    if (allKeys.length === 0) {
      this.poolsListEl.innerHTML = `<div class="rs-micro-hint">No active side pool counters. Click a preset or add one above.</div>`;
    } else {
      this.poolsListEl.innerHTML = allKeys
        .map((key) => {
          const sVal = state.sidePools.south[key] ?? 0;
          const nVal = state.sidePools.north[key] ?? 0;
          return `
            <div class="pool-row">
              <div class="pool-row-head">
                <strong>${escapeHtml(key)}</strong>
                <button type="button" class="pool-del-btn" data-del-pool="${escapeHtml(
                  key
                )}" title="Remove ${escapeHtml(key)} pool">✕</button>
              </div>
              <div class="grid-2col">
                <div class="pool-side-cell south-tint">
                  <span>S</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-pool-step="south:${escapeHtml(
                      key
                    )}:-1">−</button>
                    <strong>${sVal}</strong>
                    <button type="button" class="step-btn" data-pool-step="south:${escapeHtml(
                      key
                    )}:1">+</button>
                  </div>
                </div>
                <div class="pool-side-cell north-tint">
                  <span>N</span>
                  <div class="stepper-inline">
                    <button type="button" class="step-btn" data-pool-step="north:${escapeHtml(
                      key
                    )}:-1">−</button>
                    <strong>${nVal}</strong>
                    <button type="button" class="step-btn" data-pool-step="north:${escapeHtml(
                      key
                    )}:1">+</button>
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join("");

      this.poolsListEl
        .querySelectorAll<HTMLButtonElement>("[data-pool-step]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const raw = btn.dataset.poolStep ?? "";
            const firstColon = raw.indexOf(":");
            const lastColon = raw.lastIndexOf(":");
            if (firstColon <= 0 || lastColon <= firstColon) return;
            const side = raw.slice(0, firstColon) as Side;
            const key = raw.slice(firstColon + 1, lastColon);
            const delta = Number(raw.slice(lastColon + 1));
            if ((side === "south" || side === "north") && key) {
              this.store.adjustSidePoolValue(side, key, delta);
            }
          });
        });

      this.poolsListEl
        .querySelectorAll<HTMLButtonElement>("[data-del-pool]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const key = btn.dataset.delPool;
            if (!key) return;
            this.store.deleteSidePoolKey("south", key);
            this.store.deleteSidePoolKey("north", key);
          });
        });
    }
  }

  /* ==========================================================================
   * 4. Checkpoints, .tc-match.json I/O & Clipboard Bridge
   * ======================================================================== */

  private syncCheckpoints(): void {
    const slots = this.store.getCheckpoints();
    const maxSlots = this.store.getMaxCheckpointSlots();

    this.ckptSaveBtn.textContent = `Save (${slots.length}/${maxSlots})`;
    this.ckptSaveBtn.disabled = slots.length >= maxSlots;

    if (slots.length === 0) {
      this.ckptListEl.innerHTML = `<div class="rs-micro-hint">No saved checkpoints yet.</div>`;
      return;
    }

    this.ckptListEl.innerHTML = slots
      .map((slot) => {
        const timeStr = new Date(slot.savedAt).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        return `
          <div class="ckpt-row">
            <div class="ckpt-meta">
              <strong>${escapeHtml(slot.name)}</strong>
              <span>T${slot.turn} • ${slot.unitCount}u • ${escapeHtml(
          timeStr
        )}</span>
            </div>
            <div class="ckpt-actions">
              <button type="button" class="mini-btn primary-mini" data-ckpt-load="${escapeHtml(
                slot.id
              )}" title="Load Checkpoint (Undoable)">Load</button>
              <button type="button" class="mini-btn" data-ckpt-overwrite="${escapeHtml(
                slot.id
              )}" title="Overwrite with current board">Save</button>
              <button type="button" class="mini-btn danger-mini" data-ckpt-del="${escapeHtml(
                slot.id
              )}" title="Delete Slot">✕</button>
            </div>
          </div>
        `;
      })
      .join("");

    this.ckptListEl
      .querySelectorAll<HTMLButtonElement>("[data-ckpt-load]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ckptLoad;
          if (id && this.store.loadCheckpoint(id)) {
            this.callbacks.onToast(
              "Loaded checkpoint (press Ctrl+Z to undo).",
              "success"
            );
          }
        });
      });

    this.ckptListEl
      .querySelectorAll<HTMLButtonElement>("[data-ckpt-overwrite]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ckptOverwrite;
          if (!id) return;
          const res = this.store.saveCheckpoint(
            this.ckptNameInput.value || undefined,
            id
          );
          if (res.ok) {
            this.ckptNameInput.value = "";
            this.callbacks.onToast(
              `Updated checkpoint "${res.slot.name}".`,
              "success"
            );
          }
        });
      });

    this.ckptListEl
      .querySelectorAll<HTMLButtonElement>("[data-ckpt-del]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.ckptDel;
          if (id && this.store.deleteCheckpoint(id)) {
            this.callbacks.onToast("Deleted checkpoint slot.", "info");
          }
        });
      });
  }

  private handleExportMatchFile(): void {
    const json = this.store.serializePrettyMatchJson();
    const turn = this.store.getState().turn;
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `trench-box-turn-${turn}.tc-match.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    this.callbacks.onToast(
      `Exported trench-box-turn-${turn}.tc-match.json`,
      "success"
    );
  }

  private async handleImportMatchFile(): Promise<void> {
    const file = this.importFileInput.files?.[0];
    this.importFileInput.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const res = this.store.importMatchStateJson(text);
      if (!res.ok) {
        this.callbacks.onToast(`Import failed: ${res.error}`, "error");
        return;
      }
      this.callbacks.onToast(
        `Imported "${file.name}" (press Ctrl+Z to undo).`,
        "success"
      );
    } catch {
      this.callbacks.onToast("Failed to read selected file.", "error");
    }
  }

  private async handleCopyStateJson(): Promise<void> {
    const json = this.store.serializeCompactStateJson();
    try {
      await navigator.clipboard.writeText(json);
      this.callbacks.onToast(
        "Copied compact STATE JSON to clipboard.",
        "success"
      );
    } catch {
      // Fallback copy via temporary textarea
      const ta = document.createElement("textarea");
      ta.value = json;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (ok) {
        this.callbacks.onToast(
          "Copied compact STATE JSON to clipboard.",
          "success"
        );
      } else {
        this.callbacks.onToast(
          "Clipboard access blocked by browser.",
          "error"
        );
      }
    }
  }
}

function setInputValueIfUnfocused(
  input: HTMLInputElement | null,
  nextValue: string
): void {
  if (!input) return;
  if (document.activeElement === input) return;
  if (input.value !== nextValue) {
    input.value = nextValue;
  }
}

function bindBlurOnEnter(input: HTMLInputElement): void {
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
