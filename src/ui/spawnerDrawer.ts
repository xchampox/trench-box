import { formatSignedInches } from "../engine/canvas";
import {
  formatBaseLabel,
  getCompoundGroupPieces,
  parseAuraRadiiInput,
} from "../engine/geometry";
import type { EngineStore } from "../engine/state";
import type {
  BaseShape,
  CatalogModelDef,
  Side,
  TerrainFootprintShape,
  TerrainPrefabCategory,
  TerrainPrefabDef,
} from "../engine/types";
import { generateSmartTokenCodes } from "../importers/trenchCompanion";
import {
  buildStarterCatalogUnitLoadout,
  computeUnitWeregildAndStats,
  extractInitialKeywordMarkers,
  isMercenaryCatalogModel,
  lookupBaseCatalogSilhouetteHeight,
  MERCENARIES_FILTER_ID,
  resolveFactionRosterModels,
  resolveUnitEffectiveFactionId,
} from "../rulesets/v1_0";
import type { ToastTone } from "./rightSidebar";

export interface SpawnerDrawerCallbacks {
  onOpenWarbandImport?: (preferredSide: Side) => void;
  onOpenStandaloneMap?: () => void;
  onToast?: (message: string, tone?: ToastTone) => void;
}

type TokenSpawnerMode = "custom" | "catalog";
type TerrainSpawnerMode = "prefabs" | "custom";

const PREFAB_CATEGORY_ORDER: {
  id: TerrainPrefabCategory;
  label: string;
}[] = [
  { id: "ruined_buildings", label: "Ruined Buildings (Compound)" },
  { id: "trenches_raised", label: "Trenches & Raised Ground" },
  { id: "linear_cover", label: "Linear Cover" },
  { id: "difficult_terrain", label: "Difficult Terrain (×2 Move)" },
  { id: "dangerous_terrain", label: "Dangerous Terrain (Risky)" },
  { id: "landmarks_smoke", label: "Landmarks & Smoke" },
];

const MERCENARIES_FILTER_VALUE = MERCENARIES_FILTER_ID;

function formatShortBase(base: BaseShape): string {
  if (base.kind === "round") {
    return `${base.mm}mm`;
  }
  return `${base.widthMm}×${base.lengthMm}mm`;
}

function formatDiceStat(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return val > 0 ? `+${val}D` : `${val}D`;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class SpawnerDrawer {
  private root: HTMLElement;
  private store: EngineStore;
  private callbacks?: SpawnerDrawerCallbacks;

  private selectedSide: Side = "south";
  private spawnerMode: TokenSpawnerMode = "custom";
  private totalCatalogModelCount = 0;

  // Board Setup controls
  private boardSizeSelect!: HTMLSelectElement;
  private clearDzBtn!: HTMLButtonElement;
  private lockAllTerrainCheckbox!: HTMLInputElement;
  private terrainLockStatusEl!: HTMLSpanElement;

  // Shared Token Spawner controls
  private sideSouthBtn!: HTMLButtonElement;
  private sideNorthBtn!: HTMLButtonElement;
  private modeBtns = new Map<TokenSpawnerMode, HTMLButtonElement>();
  private customPaneEl!: HTMLDivElement;
  private catalogPaneEl!: HTMLDivElement;

  // Custom Token controls
  private baseSelect!: HTMLSelectElement;
  private codeInput!: HTMLInputElement;
  private nameInput!: HTMLInputElement;
  private moveInput!: HTMLInputElement;
  private flyCheckbox!: HTMLInputElement;
  private aurasInput!: HTMLInputElement;

  // Catalog Unit controls
  private catFactionSelect!: HTMLSelectElement;
  private catSearchInput!: HTMLInputElement;
  private catModelSelect!: HTMLSelectElement;
  private catPreviewEl!: HTMLDivElement;
  private catCodeInput!: HTMLInputElement;
  private catNameInput!: HTMLInputElement;
  private spawnCatalogBtn!: HTMLButtonElement;

  // Terrain & Marker Spawner controls
  private terrainSpawnerMode: TerrainSpawnerMode = "prefabs";
  private terrainModeBtns = new Map<TerrainSpawnerMode, HTMLButtonElement>();
  private terrainPrefabPaneEl!: HTMLDivElement;
  private terrainCustomPaneEl!: HTMLDivElement;
  private terrainPrefabSelect!: HTMLSelectElement;
  private terrainPrefabPreviewEl!: HTMLDivElement;
  private terrainPrefabRotSelect!: HTMLSelectElement;
  private terrainPresetSelect!: HTMLSelectElement;
  private terrainShapeSelect!: HTMLSelectElement;
  private spawnObjectiveBtn!: HTMLButtonElement;

  // Selection action controls
  private togglePieceLockBtn!: HTMLButtonElement;
  private deleteSelectedBtn!: HTMLButtonElement;

  constructor(
    container: HTMLElement,
    store: EngineStore,
    callbacks?: SpawnerDrawerCallbacks
  ) {
    this.root = container;
    this.store = store;
    this.callbacks = callbacks;

    this.prepareCatalogModelList();
    this.buildDOM();
    this.populateCatalogModels();
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private prepareCatalogModelList(): void {
    const { models } = this.store.getRuleset().catalog;
    this.totalCatalogModelCount = Object.keys(models).length;
  }

  private buildFactionOptionsHtml(): string {
    const { factions } = this.store.getRuleset().catalog;
    const allFactions = Object.values(factions);
    const parentOf = (f: { extends?: string; parentId?: string }) =>
      f.extends ?? f.parentId;
    const baseFactions = allFactions
      .filter((f) => !parentOf(f))
      .sort((a, b) => a.name.localeCompare(b.name));

    const options: string[] = [
      `<option value="">All Factions &amp; Mercenaries (${this.totalCatalogModelCount})</option>`,
    ];

    const appendChildren = (parentId: string, depth: number, visited: Set<string>) => {
      const children = allFactions
        .filter((f) => parentOf(f) === parentId && !visited.has(f.id))
        .sort((a, b) => a.name.localeCompare(b.name));
      const indent = "&nbsp;&nbsp;".repeat(depth);
      for (const child of children) {
        visited.add(child.id);
        const verTag = child.rulesVersion === "1.0.2" ? " [1.0.2]" : "";
        options.push(
          `<option value="${escapeHtml(child.id)}">${indent}↳ ${escapeHtml(
            child.name
          )}${verTag}</option>`
        );
        appendChildren(child.id, depth + 1, visited);
      }
    };

    const visited = new Set<string>();
    for (const base of baseFactions) {
      visited.add(base.id);
      const verTag = base.rulesVersion === "1.0.2" ? " [1.0.2]" : "";
      options.push(
        `<option value="${escapeHtml(base.id)}">${escapeHtml(
          base.name
        )}${verTag}</option>`
      );
      appendChildren(base.id, 1, visited);
    }

    options.push(
      `<option value="${MERCENARIES_FILTER_VALUE}">Mercenaries &amp; Unaligned</option>`
    );
    return options.join("");
  }

  private buildDOM(): void {
    const ruleset = this.store.getRuleset();

    const boardOptionsHtml = ruleset.boardSizes
      .map(
        (b) => `<option value="${b.width}x${b.height}">${b.label}</option>`
      )
      .join("");

    const baseOptionsHtml = ruleset.baseCatalog
      .map(
        (entry, idx) =>
          `<option value="${entry.id}" ${idx === 1 ? "selected" : ""}>${
            entry.label
          } (H: ${entry.silhouetteHeight}")</option>`
      )
      .join("");

    const terrainPresetOptionsHtml = ruleset.terrainPresets
      .map(
        (preset) =>
          `<option value="${preset.id}">${preset.label} (Floor ${formatSignedInches(
            preset.floorZ
          )} / Block ${formatSignedInches(preset.blockingZ)})</option>`
      )
      .join("");

    const prefabs = ruleset.terrainPrefabs ?? [];
    const terrainPrefabOptionsHtml = PREFAB_CATEGORY_ORDER.map((cat) => {
      const catItems = prefabs.filter((p) => p.category === cat.id);
      if (catItems.length === 0) return "";
      const opts = catItems
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}${
              p.parts.length > 1 ? ` (${p.parts.length}p)` : ""
            }</option>`
        )
        .join("");
      return `<optgroup label="${escapeHtml(cat.label)}">${opts}</optgroup>`;
    }).join("");

    const factionOptionsHtml = this.buildFactionOptionsHtml();

    this.root.innerHTML = `
      <div class="drawer-header">
        <h2>Sandbox Spawner</h2>
        <span class="drawer-sub">Zero-Preload Tabletop Builder</span>
      </div>

      <div class="drawer-scroll">
        <!-- 1. BOARD SETUP -->
        <section class="panel-card">
          <h3 class="card-title">1. Board Setup</h3>

          <label class="field-label" for="sp-board-size">Battlefield Size</label>
          <select id="sp-board-size" class="field-input">
            ${boardOptionsHtml}
          </select>

          <button type="button" id="sp-open-standalone-map" class="action-btn secondary-btn full-width" title="Open the Live Seeded Map Generator in the Left Dock (Standalone Sandbox Terrain)">
            🌍 Standalone Map Generator
          </button>

          <div class="btn-row">
            <button type="button" id="sp-add-dz" class="action-btn secondary-btn">
              + Standard 12" N/S DZs
            </button>
            <button type="button" id="sp-clear-dz" class="action-btn ghost-btn" title="Remove all Deployment Zones">
              Clear DZs
            </button>
          </div>

          <label class="checkbox-row lock-all-row">
            <input type="checkbox" id="sp-lock-all-terrain" />
            <span>Lock All Terrain</span>
            <span class="lock-count-badge" id="sp-lock-status">0 pcs</span>
          </label>
        </section>

        <!-- 2. TOKEN & WARBAND SPAWNER -->
        <section class="panel-card">
          <div class="card-head-row">
            <h3 class="card-title">2. Token Spawner</h3>
          </div>

          <button type="button" id="sp-import-warband" class="action-btn brass-btn full-width" title="Paste Trench Companion Warband JSON or drop a .json file">
            ⚔ Import Warband (JSON / Paste)
          </button>

          <div class="card-sep"></div>

          <div class="field-label">Side</div>
          <div class="side-toggle-row">
            <button type="button" id="sp-side-south" class="side-btn side-south active">
              South (Teal / Gold)
            </button>
            <button type="button" id="sp-side-north" class="side-btn side-north">
              North (Crimson / Brass)
            </button>
          </div>

          <div class="segmented-group full-seg" role="tablist" aria-label="Token Spawner Mode">
            <button type="button" class="seg-btn active" data-sp-mode="custom">Custom Token</button>
            <button type="button" class="seg-btn" data-sp-mode="catalog">Catalog Unit</button>
          </div>

          <!-- PANE A: CUSTOM SANDBOX TOKEN SPAWNER -->
          <div id="sp-pane-custom" class="sp-mode-pane">
            <label class="field-label" for="sp-base-size">Base Size &amp; Silhouette</label>
            <select id="sp-base-size" class="field-input">
              ${baseOptionsHtml}
            </select>

            <div class="grid-2col">
              <div>
                <label class="field-label" for="sp-unit-code">Code (Auto)</label>
                <input type="text" id="sp-unit-code" class="field-input" maxlength="8" placeholder="S1" />
              </div>
              <div>
                <label class="field-label" for="sp-unit-move">Move (in)</label>
                <input type="number" id="sp-unit-move" class="field-input" value="6" min="0" max="36" step="0.5" />
              </div>
            </div>

            <label class="field-label" for="sp-unit-name">Unit Name</label>
            <input type="text" id="sp-unit-name" class="field-input" maxlength="40" placeholder="e.g. Trench Pilgrim / Heretic Trooper" />

            <div class="grid-2col align-center-row">
              <div>
                <label class="field-label" for="sp-unit-auras">Base-Edge Auras (in)</label>
                <input type="text" id="sp-unit-auras" class="field-input" placeholder="e.g. 1, 8 or 6" />
              </div>
              <label class="checkbox-row fly-checkbox">
                <input type="checkbox" id="sp-unit-fly" />
                <span>Fly</span>
              </label>
            </div>

            <button type="button" id="sp-spawn-token" class="action-btn primary-btn full-width">
              + Spawn Token
            </button>
          </div>

          <!-- PANE B: CATALOG-BACKED QUICK UNIT SPAWNER -->
          <div id="sp-pane-catalog" class="sp-mode-pane hidden">
            <div>
              <label class="field-label" for="sp-cat-faction">Faction Filter</label>
              <select id="sp-cat-faction" class="field-input compact-select">
                ${factionOptionsHtml}
              </select>
            </div>

            <div>
              <label class="field-label" for="sp-cat-search">Search &amp; Select Model</label>
              <input
                type="search"
                id="sp-cat-search"
                class="field-input compact-input sp-cat-search"
                placeholder="Filter models (e.g. Sin Eater, Praetor)..."
              />
              <select id="sp-cat-model" class="field-input"></select>
            </div>

            <div id="sp-cat-preview" class="sp-cat-preview"></div>

            <div class="grid-code-name">
              <div>
                <label class="field-label" for="sp-cat-code">Code (Auto)</label>
                <input type="text" id="sp-cat-code" class="field-input compact-input" maxlength="8" placeholder="PR" />
              </div>
              <div>
                <label class="field-label" for="sp-cat-name">Custom Name (Opt.)</label>
                <input type="text" id="sp-cat-name" class="field-input compact-input" maxlength="48" placeholder="Uses model name" />
              </div>
            </div>

            <button type="button" id="sp-spawn-catalog" class="action-btn primary-btn full-width">
              + Spawn Catalog Unit
            </button>
          </div>
        </section>

        <!-- 3. TERRAIN & MARKER SPAWNER -->
        <section class="panel-card">
          <h3 class="card-title">3. Terrain &amp; Markers</h3>

          <div class="segmented-group full-seg" role="tablist" aria-label="Terrain Spawner Mode">
            <button type="button" class="seg-btn active" data-terr-mode="prefabs">v1.1 Prefabs (${prefabs.length})</button>
            <button type="button" class="seg-btn" data-terr-mode="custom">Custom Polygon</button>
          </div>

          <!-- PANE 3A: 20-PREFAB V1.1 TERRAIN PALETTE -->
          <div id="sp-terr-pane-prefabs" class="sp-mode-pane">
            <label class="field-label" for="sp-terrain-prefab">Standard v1.1 Battlefield Prefab</label>
            <select id="sp-terrain-prefab" class="field-input">
              ${terrainPrefabOptionsHtml}
            </select>

            <div id="sp-prefab-preview" class="sp-cat-preview"></div>

            <div class="grid-2col align-center-row">
              <div>
                <label class="field-label" for="sp-prefab-rot">Orientation</label>
                <select id="sp-prefab-rot" class="field-input compact-select">
                  <option value="0">0° (North)</option>
                  <option value="90">90° (East)</option>
                  <option value="180">180° (South)</option>
                  <option value="270">270° (West)</option>
                </select>
              </div>
              <button type="button" id="sp-spawn-prefab" class="action-btn primary-btn" style="margin-top:16px">
                + Spawn Prefab
              </button>
            </div>
          </div>

          <!-- PANE 3B: CUSTOM PRIMITIVE POLYGON SPAWNER -->
          <div id="sp-terr-pane-custom" class="sp-mode-pane hidden">
            <label class="field-label" for="sp-terrain-preset">Terrain Preset</label>
            <select id="sp-terrain-preset" class="field-input">
              ${terrainPresetOptionsHtml}
            </select>

            <label class="field-label" for="sp-terrain-shape">Footprint Shape</label>
            <select id="sp-terrain-shape" class="field-input">
              <option value="box_6x6">6" × 6" Ruin / Block Box</option>
              <option value="l_ruin_8x5">8" × 5" L-Ruin Polygon</option>
              <option value="strip_8x2_5">8" × 2.5" Trench / Wall Strip</option>
              <option value="wire_6x1_5">6" × 1.5" Barbed Wire Strip</option>
              <option value="crater_4">4" Rough Crater Polygon</option>
            </select>

            <button type="button" id="sp-spawn-terrain" class="action-btn secondary-btn full-width">
              + Spawn Terrain Piece
            </button>
          </div>

          <div class="card-sep"></div>

          <button type="button" id="sp-spawn-objective" class="action-btn brass-btn full-width">
            ⊕ Spawn Objective Marker (O1)
          </button>
        </section>

        <!-- 4. SELECTION & SHORTCUTS -->
        <section class="panel-card">
          <h3 class="card-title">Selection &amp; Controls</h3>
          <div class="btn-row">
            <button type="button" id="sp-toggle-piece-lock" class="action-btn ghost-btn hidden">
              Lock Piece
            </button>
            <button type="button" id="sp-delete-selected" class="action-btn danger-btn full-width" disabled>
              ✕ Delete Selected (Del)
            </button>
          </div>

          <ul class="shortcut-list">
            <li><kbd>Tab</kbd> Toggle X-Ray • <kbd>Hold V</kbd> Momentary X-Ray</li>
            <li><kbd>?</kbd> / <kbd>L</kbd> Visual Terrain &amp; Board Legend</li>
            <li><kbd>Drag</kbd> Move token (<kbd>Alt</kbd> = Under/Top floor • <kbd>Shift</kbd> = Free)</li>
            <li><kbd>Alt+Click</kbd> Set 2.5D LoS Target (<kbd>📌</kbd> to pin)</li>
            <li><kbd>T</kbd> Cycle 2.5D LoS Threat (Off / Selected / All)</li>
            <li><kbd>Right-Click</kbd> (mid-drag) Add corner waypoint</li>
            <li><kbd>Backspace</kbd> Undo WP • <kbd>Esc</kbd> Cancel drag</li>
            <li><kbd>Q</kbd> / <kbd>E</kbd> Rotate 15° (<kbd>Shift</kbd> = 45°)</li>
            <li><kbd>Wheel</kbd> Zoom • <kbd>Right / Space+Drag</kbd> Pan</li>
            <li><kbd>Del</kbd> Delete • <kbd>Ctrl+Z</kbd> / <kbd>Y</kbd> Undo/Redo</li>
          </ul>
        </section>
      </div>
    `;

    this.boardSizeSelect =
      this.root.querySelector<HTMLSelectElement>("#sp-board-size")!;
    this.clearDzBtn =
      this.root.querySelector<HTMLButtonElement>("#sp-clear-dz")!;
    this.lockAllTerrainCheckbox = this.root.querySelector<HTMLInputElement>(
      "#sp-lock-all-terrain"
    )!;
    this.terrainLockStatusEl =
      this.root.querySelector<HTMLSpanElement>("#sp-lock-status")!;

    this.sideSouthBtn =
      this.root.querySelector<HTMLButtonElement>("#sp-side-south")!;
    this.sideNorthBtn =
      this.root.querySelector<HTMLButtonElement>("#sp-side-north")!;
    this.customPaneEl =
      this.root.querySelector<HTMLDivElement>("#sp-pane-custom")!;
    this.catalogPaneEl =
      this.root.querySelector<HTMLDivElement>("#sp-pane-catalog")!;

    this.baseSelect =
      this.root.querySelector<HTMLSelectElement>("#sp-base-size")!;
    this.codeInput =
      this.root.querySelector<HTMLInputElement>("#sp-unit-code")!;
    this.nameInput =
      this.root.querySelector<HTMLInputElement>("#sp-unit-name")!;
    this.moveInput =
      this.root.querySelector<HTMLInputElement>("#sp-unit-move")!;
    this.flyCheckbox =
      this.root.querySelector<HTMLInputElement>("#sp-unit-fly")!;
    this.aurasInput =
      this.root.querySelector<HTMLInputElement>("#sp-unit-auras")!;

    this.catFactionSelect =
      this.root.querySelector<HTMLSelectElement>("#sp-cat-faction")!;
    this.catSearchInput =
      this.root.querySelector<HTMLInputElement>("#sp-cat-search")!;
    this.catModelSelect =
      this.root.querySelector<HTMLSelectElement>("#sp-cat-model")!;
    this.catPreviewEl =
      this.root.querySelector<HTMLDivElement>("#sp-cat-preview")!;
    this.catCodeInput =
      this.root.querySelector<HTMLInputElement>("#sp-cat-code")!;
    this.catNameInput =
      this.root.querySelector<HTMLInputElement>("#sp-cat-name")!;
    this.spawnCatalogBtn =
      this.root.querySelector<HTMLButtonElement>("#sp-spawn-catalog")!;

    this.terrainPrefabPaneEl = this.root.querySelector<HTMLDivElement>(
      "#sp-terr-pane-prefabs"
    )!;
    this.terrainCustomPaneEl = this.root.querySelector<HTMLDivElement>(
      "#sp-terr-pane-custom"
    )!;
    this.terrainPrefabSelect = this.root.querySelector<HTMLSelectElement>(
      "#sp-terrain-prefab"
    )!;
    this.terrainPrefabPreviewEl = this.root.querySelector<HTMLDivElement>(
      "#sp-prefab-preview"
    )!;
    this.terrainPrefabRotSelect = this.root.querySelector<HTMLSelectElement>(
      "#sp-prefab-rot"
    )!;
    this.terrainPresetSelect =
      this.root.querySelector<HTMLSelectElement>("#sp-terrain-preset")!;
    this.terrainShapeSelect =
      this.root.querySelector<HTMLSelectElement>("#sp-terrain-shape")!;
    this.spawnObjectiveBtn =
      this.root.querySelector<HTMLButtonElement>("#sp-spawn-objective")!;

    this.togglePieceLockBtn = this.root.querySelector<HTMLButtonElement>(
      "#sp-toggle-piece-lock"
    )!;
    this.deleteSelectedBtn =
      this.root.querySelector<HTMLButtonElement>("#sp-delete-selected")!;

    // Event bindings
    this.boardSizeSelect.addEventListener("change", () => {
      const [wStr, hStr] = this.boardSizeSelect.value.split("x");
      const w = Number(wStr);
      const h = Number(hStr);
      if (w > 0 && h > 0) {
        this.store.setBoardSize(w, h);
      }
    });

    this.root
      .querySelector<HTMLButtonElement>("#sp-add-dz")!
      .addEventListener("click", () => {
        this.store.spawnStandardDeploymentStrips(12);
      });

    this.clearDzBtn.addEventListener("click", () => {
      this.store.clearDeploymentZones();
    });

    this.lockAllTerrainCheckbox.addEventListener("change", () => {
      this.store.setAllTerrainLocked(this.lockAllTerrainCheckbox.checked);
    });

    this.root
      .querySelector<HTMLButtonElement>("#sp-open-standalone-map")
      ?.addEventListener("click", () => {
        this.callbacks?.onOpenStandaloneMap?.();
      });

    this.root
      .querySelector<HTMLButtonElement>("#sp-import-warband")!
      .addEventListener("click", () => {
        this.callbacks?.onOpenWarbandImport?.(this.selectedSide);
      });

    this.sideSouthBtn.addEventListener("click", () => this.setSide("south"));
    this.sideNorthBtn.addEventListener("click", () => this.setSide("north"));

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-sp-mode]")
      .forEach((btn) => {
        const mode = btn.dataset.spMode as TokenSpawnerMode;
        this.modeBtns.set(mode, btn);
        btn.addEventListener("click", () => this.setSpawnerMode(mode));
      });

    this.root
      .querySelector<HTMLButtonElement>("#sp-spawn-token")!
      .addEventListener("click", () => this.handleSpawnCustomToken());

    this.catFactionSelect.addEventListener("change", () => {
      this.populateCatalogModels();
    });

    this.catSearchInput.addEventListener("input", () => {
      this.populateCatalogModels();
    });

    this.catModelSelect.addEventListener("change", () => {
      this.syncCatalogModelPreview();
    });

    this.catNameInput.addEventListener("input", () => {
      this.syncCatalogCodePlaceholder();
    });

    this.spawnCatalogBtn.addEventListener("click", () => {
      this.handleSpawnCatalogUnit();
    });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-terr-mode]")
      .forEach((btn) => {
        const mode = btn.dataset.terrMode as TerrainSpawnerMode;
        this.terrainModeBtns.set(mode, btn);
        btn.addEventListener("click", () => this.setTerrainSpawnerMode(mode));
      });

    this.terrainPrefabSelect.addEventListener("change", () => {
      this.syncTerrainPrefabPreview();
    });

    this.root
      .querySelector<HTMLButtonElement>("#sp-spawn-prefab")!
      .addEventListener("click", () => this.handleSpawnTerrainPrefab());

    this.terrainPresetSelect.addEventListener("change", () => {
      const preset = this.store
        .getRuleset()
        .terrainPresets.find((p) => p.id === this.terrainPresetSelect.value);
      if (preset?.defaultShape) {
        this.terrainShapeSelect.value = preset.defaultShape;
      }
    });

    this.root
      .querySelector<HTMLButtonElement>("#sp-spawn-terrain")!
      .addEventListener("click", () => this.handleSpawnTerrain());

    this.syncTerrainPrefabPreview();

    this.spawnObjectiveBtn.addEventListener("click", () => {
      this.store.spawnScenarioMarker();
    });

    this.togglePieceLockBtn.addEventListener("click", () => {
      const sel = this.store.getSelection();
      if (sel?.kind === "terrain") {
        this.store.toggleTerrainLock(sel.id);
      }
    });

    this.deleteSelectedBtn.addEventListener("click", () => {
      this.store.deleteSelectedEntity();
    });
  }

  private setSide(side: Side): void {
    this.selectedSide = side;
    this.sideSouthBtn.classList.toggle("active", side === "south");
    this.sideNorthBtn.classList.toggle("active", side === "north");
    this.syncFromStore();
  }

  private setSpawnerMode(mode: TokenSpawnerMode): void {
    if (this.spawnerMode === mode) return;
    this.spawnerMode = mode;
    for (const [m, btn] of this.modeBtns.entries()) {
      btn.classList.toggle("active", m === mode);
    }
    this.customPaneEl.classList.toggle("hidden", mode !== "custom");
    this.catalogPaneEl.classList.toggle("hidden", mode !== "catalog");
    this.syncCatalogModelPreview();
  }

  private getFilteredCatalogRoster(): {
    inFactionModels: CatalogModelDef[];
    mercenaryModels: CatalogModelDef[];
  } {
    const { catalog } = this.store.getRuleset();
    const { factions } = catalog;
    const selectedFaction = this.catFactionSelect.value;
    const query = this.catSearchInput.value.trim().toLowerCase();

    const roster = resolveFactionRosterModels(catalog, selectedFaction);
    if (!query) {
      return roster;
    }

    const matchesQuery = (m: CatalogModelDef): boolean => {
      const factionName = m.factionId
        ? factions[m.factionId]?.name ?? ""
        : "mercenary";
      const kwText = (m.keywords ?? []).join(" ");
      const hay = `${m.name} ${factionName} ${kwText}`.toLowerCase();
      return hay.includes(query);
    };

    return {
      inFactionModels: roster.inFactionModels.filter(matchesQuery),
      mercenaryModels: roster.mercenaryModels.filter(matchesQuery),
    };
  }

  private populateCatalogModels(): void {
    const prevValue = this.catModelSelect.value;
    const selectedFaction = this.catFactionSelect.value;
    const { inFactionModels, mercenaryModels } = this.getFilteredCatalogRoster();
    const allMatches = [...inFactionModels, ...mercenaryModels];
    const { factions } = this.store.getRuleset().catalog;

    if (allMatches.length === 0) {
      this.catModelSelect.innerHTML = `<option value="">— No matching models —</option>`;
      this.spawnCatalogBtn.disabled = true;
      this.syncCatalogModelPreview();
      return;
    }

    const duplicateNamesInAll = new Set<string>();
    if (!selectedFaction) {
      const seenNames = new Set<string>();
      for (const m of inFactionModels) {
        const key = m.name.trim().toLowerCase();
        if (seenNames.has(key)) duplicateNamesInAll.add(key);
        else seenNames.add(key);
      }
    }

    const renderOption = (m: CatalogModelDef): string => {
      const is102 =
        m.rulesVersion === "1.0.2" ||
        (m.factionId && factions[m.factionId]?.rulesVersion === "1.0.2");
      const verTag = is102 ? " [1.0.2]" : "";
      const disambigFaction =
        !selectedFaction &&
        m.factionId &&
        duplicateNamesInAll.has(m.name.trim().toLowerCase())
          ? ` — ${factions[m.factionId]?.name ?? m.factionId}`
          : "";
      return `<option value="${escapeHtml(m.id)}">${escapeHtml(
        `${m.name}${disambigFaction}`
      )}${verTag} (${escapeHtml(formatShortBase(m.base))})</option>`;
    };

    this.spawnCatalogBtn.disabled = false;
    const htmlParts: string[] = [];
    if (inFactionModels.length > 0) {
      htmlParts.push(inFactionModels.map(renderOption).join(""));
    }
    if (mercenaryModels.length > 0) {
      htmlParts.push(
        `<optgroup label="Mercenaries">${mercenaryModels
          .map(renderOption)
          .join("")}</optgroup>`
      );
    }
    this.catModelSelect.innerHTML = htmlParts.join("");

    if (prevValue && allMatches.some((m) => m.id === prevValue)) {
      this.catModelSelect.value = prevValue;
    } else {
      this.catModelSelect.value = allMatches[0].id;
    }

    this.syncCatalogModelPreview();
  }

  private getSelectedCatalogModel(): CatalogModelDef | undefined {
    const id = this.catModelSelect.value;
    if (!id) return undefined;
    return this.store.getRuleset().catalog.models[id];
  }

  private getAllActiveBoardCodes(): Set<string> {
    const state = this.store.getState();
    const out = new Set<string>();
    for (const p of [
      ...state.rosters.south.profiles,
      ...state.rosters.north.profiles,
    ]) {
      if (state.units[p.id]) {
        out.add(p.code.toUpperCase());
      }
    }
    return out;
  }

  private computeAutoCatalogCode(model: CatalogModelDef): string {
    const customName = this.catNameInput.value.trim() || model.name;
    return generateSmartTokenCodes(
      [{ name: customName, modelName: model.name }],
      this.getAllActiveBoardCodes()
    )[0];
  }

  private syncCatalogCodePlaceholder(): void {
    const model = this.getSelectedCatalogModel();
    if (!model) return;
    this.catCodeInput.placeholder = this.computeAutoCatalogCode(model);
    this.catNameInput.placeholder = model.name;
  }

  private syncCatalogModelPreview(): void {
    const model = this.getSelectedCatalogModel();
    if (!model) {
      this.catPreviewEl.innerHTML = `<div class="rs-micro-hint">No catalog model selected.</div>`;
      return;
    }

    const ruleset = this.store.getRuleset();
    const { catalog } = ruleset;
    const selectedFactionId = this.catFactionSelect.value.trim();
    const selectedFactionDef =
      selectedFactionId && selectedFactionId !== MERCENARIES_FILTER_VALUE
        ? catalog.factions[selectedFactionId]
        : undefined;
    const previewFactionId =
      selectedFactionDef?.id ?? model.factionId ?? null;
    const previewLoadout = buildStarterCatalogUnitLoadout(
      catalog,
      model,
      previewFactionId
    );
    const previewMetrics = computeUnitWeregildAndStats({
      state: this.store.getState(),
      ruleset,
      factionId: previewFactionId,
      profile: {
        id: "spawner_card_preview",
        code: "PRV",
        name: model.name,
        unitType: model.name,
        unitTypeLabel: model.name,
        modelId: model.id,
        ...(previewFactionId ? { factionId: previewFactionId } : {}),
        side: this.selectedSide,
        base: model.base,
        silhouetteHeight:
          model.silhouetteHeight ??
          lookupBaseCatalogSilhouetteHeight(model.base, ruleset.baseCatalog),
        move: model.defaultMove ?? 6,
        fly: Boolean(model.fly),
        keywords: model.keywords ? [...model.keywords] : [],
        auras: [],
        loadout: previewLoadout,
      },
    });

    const isPromotedMerc =
      isMercenaryCatalogModel(model) &&
      Boolean(selectedFactionDef?.promotedMercenaryIds?.includes(model.id));
    const factionLabel = isPromotedMerc
      ? `${selectedFactionDef!.name} (In-Roster)`
      : selectedFactionDef && !isMercenaryCatalogModel(model)
        ? selectedFactionDef.name
        : isMercenaryCatalogModel(model)
          ? "Mercenary"
          : catalog.factions[model.factionId!]?.name ?? model.factionId!;
    const move = model.defaultMove ?? 6;
    const fly = previewMetrics.fly;
    const resolvedHeight =
      model.silhouetteHeight ??
      lookupBaseCatalogSilhouetteHeight(model.base, ruleset.baseCatalog);
    const innateAuras = previewMetrics.auras;

    const abilityNames = previewLoadout.abilities
      .map((ab) => ab.name)
      .filter(Boolean);

    const auraHtml =
      innateAuras.length > 0
        ? `<div class="sp-cat-aura-row">${innateAuras
            .map(
              (a) =>
                `<span class="wbi-aura-pill">◎ ${a.radiusInches}" ${escapeHtml(
                  a.label
                )}</span>`
            )
            .join("")}</div>`
        : "";

    const traitsLine =
      abilityNames.length > 0
        ? `<div class="sp-cat-traits"><strong>Abilities:</strong> ${escapeHtml(
            abilityNames.join(", ")
          )}</div>`
        : "";

    const kwLine =
      model.keywords && model.keywords.length > 0
        ? `<div class="sp-cat-traits muted">${escapeHtml(
            model.keywords.join(" • ")
          )}</div>`
        : "";

    const modelFactionDef = model.factionId
      ? catalog.factions[model.factionId]
      : undefined;
    const isVersion102 =
      model.rulesVersion === "1.0.2" ||
      modelFactionDef?.rulesVersion === "1.0.2" ||
      selectedFactionDef?.rulesVersion === "1.0.2";
    const versionBadgeHtml = isVersion102
      ? `<span class="rules-version-badge" title="Crossover supplement rules version 1.0.2">[1.0.2]</span>`
      : "";

    this.catPreviewEl.innerHTML = `
      <div class="sp-cat-head">
        <strong>${escapeHtml(model.name)}</strong>
        <span class="sp-cat-faction-wrap">
          <span class="sp-cat-faction-tag">${escapeHtml(factionLabel)}</span>
          ${versionBadgeHtml}
        </span>
      </div>
      <div class="sp-cat-stats">
        <span>${escapeHtml(formatBaseLabel(model.base))} (H ${resolvedHeight.toFixed(
      2
    )}")</span>
        <span>•</span>
        <span>Move <strong>${move}"${fly ? " FLY" : ""}</strong></span>
      </div>
      <div class="sp-cat-stats">
        <span>Ranged <strong>${formatDiceStat(previewMetrics.rangedDice)}</strong></span>
        <span>•</span>
        <span>Melee <strong>${formatDiceStat(previewMetrics.meleeDice)}</strong></span>
        <span>•</span>
        <span>Armour <strong>${previewMetrics.armour}</strong></span>
        ${
          previewMetrics.costGlory > 0
            ? `<span>•</span><span>Cost <strong>${previewMetrics.costGlory} Glory</strong></span>`
            : previewMetrics.costDucats > 0
            ? `<span>•</span><span>Cost <strong>${previewMetrics.costDucats} Ducats</strong></span>`
            : ""
        }
      </div>
      ${auraHtml}
      ${traitsLine}
      ${kwLine}
    `;

    this.syncCatalogCodePlaceholder();
  }

  private handleSpawnCustomToken(): void {
    const ruleset = this.store.getRuleset();
    const baseEntry =
      ruleset.baseCatalog.find((b) => b.id === this.baseSelect.value) ??
      ruleset.baseCatalog[0];

    const moveVal = Number.parseFloat(this.moveInput.value);
    const move = Number.isFinite(moveVal) && moveVal >= 0 ? moveVal : 6;
    const auras = parseAuraRadiiInput(this.aurasInput.value);

    this.store.spawnUnit({
      side: this.selectedSide,
      base: baseEntry.base,
      silhouetteHeight: baseEntry.silhouetteHeight,
      code: this.codeInput.value.trim() || undefined,
      name: this.nameInput.value.trim() || undefined,
      move,
      fly: this.flyCheckbox.checked,
      auras,
    });

    // Clear explicit code so sequential clicks auto-increment cleanly
    this.codeInput.value = "";
  }

  private handleSpawnCatalogUnit(): void {
    const model = this.getSelectedCatalogModel();
    if (!model) return;

    const ruleset = this.store.getRuleset();
    const { catalog } = ruleset;
    const customName = this.catNameInput.value.trim() || model.name;
    const code =
      this.catCodeInput.value.trim() || this.computeAutoCatalogCode(model);
    const move = model.defaultMove ?? 6;
    const fly = Boolean(model.fly);
    const resolvedHeight =
      model.silhouetteHeight ??
      lookupBaseCatalogSilhouetteHeight(model.base, ruleset.baseCatalog);
    const selectedFidRaw = this.catFactionSelect.value.trim();
    const modelFacDef = model.factionId
      ? catalog.factions[model.factionId]
      : undefined;
    // Stamp explicit unit factionId when user selected a specific Faction Filter,
    // OR when the catalog model itself belongs to a specific subfaction variant (e.g. Desecrated Saint (Sloth)).
    const explicitUnitFactionId =
      selectedFidRaw && selectedFidRaw !== MERCENARIES_FILTER_VALUE
        ? selectedFidRaw
        : modelFacDef && (modelFacDef.extends || modelFacDef.parentId)
          ? modelFacDef.id
          : null;

    const draftForFid = {
      id: "spawn_preview",
      code,
      name: customName,
      unitType: model.name,
      unitTypeLabel: model.name,
      modelId: model.id,
      ...(explicitUnitFactionId ? { factionId: explicitUnitFactionId } : {}),
      side: this.selectedSide,
      base: model.base,
      silhouetteHeight: resolvedHeight,
      move,
      fly,
      keywords: model.keywords ? [...model.keywords] : [],
      auras: [],
    };
    const effectiveFactionId = resolveUnitEffectiveFactionId(
      this.store.getState(),
      catalog,
      draftForFid
    );

    const starterLoadout = buildStarterCatalogUnitLoadout(
      catalog,
      model,
      effectiveFactionId
    );

    const tempProfile = {
      ...draftForFid,
      loadout: starterLoadout,
    };

    const metrics = computeUnitWeregildAndStats({
      state: this.store.getState(),
      ruleset,
      factionId: effectiveFactionId,
      profile: tempProfile,
    });
    starterLoadout.keywords = metrics.keywordRefs;

    const initialMarkers = extractInitialKeywordMarkers(
      metrics.keywords,
      ruleset
    );

    this.store.spawnUnit({
      side: this.selectedSide,
      base: model.base,
      silhouetteHeight: resolvedHeight,
      code,
      name: customName,
      unitType: model.name,
      unitTypeLabel: model.name,
      modelId: model.id,
      ...(explicitUnitFactionId ? { factionId: explicitUnitFactionId } : {}),
      move,
      fly: metrics.fly,
      keywords: metrics.keywords,
      auras: metrics.auras,
      ...(Object.keys(initialMarkers).length > 0 ? { initialMarkers } : {}),
      stats: {
        meleeDice: metrics.meleeDice,
        rangedDice: metrics.rangedDice,
        armour: metrics.armour,
        costDucats: metrics.costDucats,
        costGlory: metrics.costGlory,
      },
      loadout: starterLoadout,
    });

    this.catCodeInput.value = "";
    this.syncCatalogCodePlaceholder();
    this.callbacks?.onToast?.(
      `Spawned [${code}] ${customName} on ${
        this.selectedSide === "south" ? "South" : "North"
      }.`,
      "info"
    );
  }

  private setTerrainSpawnerMode(mode: TerrainSpawnerMode): void {
    if (this.terrainSpawnerMode === mode) return;
    this.terrainSpawnerMode = mode;
    for (const [m, btn] of this.terrainModeBtns.entries()) {
      btn.classList.toggle("active", m === mode);
    }
    this.terrainPrefabPaneEl.classList.toggle("hidden", mode !== "prefabs");
    this.terrainCustomPaneEl.classList.toggle("hidden", mode !== "custom");
  }

  private getSelectedTerrainPrefab(): TerrainPrefabDef | undefined {
    const id = this.terrainPrefabSelect.value;
    return (this.store.getRuleset().terrainPrefabs ?? []).find(
      (p) => p.id === id
    );
  }

  private syncTerrainPrefabPreview(): void {
    const prefab = this.getSelectedTerrainPrefab();
    if (!prefab) {
      this.terrainPrefabPreviewEl.innerHTML = `<div class="rs-micro-hint">No v1.1 prefab selected.</div>`;
      return;
    }

    const isCompound = prefab.parts.length > 1;
    const partLabel = isCompound
      ? `Compound • ${prefab.parts.length} parts`
      : "Single Piece";
    const maxFloor = Math.max(...prefab.parts.map((p) => p.floorZ));
    const minFloor = Math.min(...prefab.parts.map((p) => p.floorZ));
    const maxBlock = Math.max(...prefab.parts.map((p) => p.blockingZ));
    const uniqueTags = Array.from(
      new Set(prefab.parts.flatMap((p) => p.tags))
    );

    const floorBadge =
      minFloor !== maxFloor
        ? `Floor ${formatSignedInches(minFloor)}..${formatSignedInches(maxFloor)}`
        : `Floor ${formatSignedInches(maxFloor)}`;

    this.terrainPrefabPreviewEl.innerHTML = `
      <div class="sp-cat-head">
        <strong>${escapeHtml(prefab.label)}</strong>
        <span class="sp-cat-faction-tag">${escapeHtml(partLabel)}</span>
      </div>
      <div class="sp-cat-stats">
        <span>${escapeHtml(floorBadge)}</span>
        <span>•</span>
        <span>Max Block <strong>${formatSignedInches(maxBlock)}</strong></span>
      </div>
      <div class="sp-cat-traits">${escapeHtml(prefab.summary)}</div>
      ${
        uniqueTags.length > 0
          ? `<div class="sp-cat-traits muted">Tags: ${escapeHtml(
              uniqueTags.join(", ")
            )}</div>`
          : ""
      }
    `;
  }

  private handleSpawnTerrainPrefab(): void {
    const prefab = this.getSelectedTerrainPrefab();
    if (!prefab) return;
    const rotDeg = Number(this.terrainPrefabRotSelect.value) || 0;
    const spawned = this.store.spawnTerrainPrefab(prefab.id, {
      rotDeg,
    });
    if (spawned.length > 0) {
      this.callbacks?.onToast?.(
        `Spawned "${prefab.label}"${
          spawned.length > 1 ? ` (${spawned.length}-part compound group)` : ""
        }${rotDeg !== 0 ? ` @ ${rotDeg}°` : ""}.`,
        "info"
      );
    }
  }

  private handleSpawnTerrain(): void {
    const presetId = this.terrainPresetSelect.value;
    const shape = this.terrainShapeSelect.value as TerrainFootprintShape;
    this.store.spawnTerrain({ presetId, shape });
  }

  private syncFromStore(): void {
    const state = this.store.getState();
    const sel = this.store.getSelection();

    const boardKey = `${state.board.width}x${state.board.height}`;
    if (this.boardSizeSelect.value !== boardKey) {
      this.boardSizeSelect.value = boardKey;
    }

    this.clearDzBtn.disabled = state.deploymentZones.length === 0;

    const totalTerrain = state.terrain.length;
    const lockedTerrain = state.terrain.filter((t) => t.locked).length;
    this.terrainLockStatusEl.textContent =
      totalTerrain === 0
        ? "0 pcs"
        : `${lockedTerrain}/${totalTerrain} locked`;
    this.lockAllTerrainCheckbox.disabled = totalTerrain === 0;
    this.lockAllTerrainCheckbox.checked =
      totalTerrain > 0 && lockedTerrain === totalTerrain;
    this.lockAllTerrainCheckbox.indeterminate =
      lockedTerrain > 0 && lockedTerrain < totalTerrain;

    this.codeInput.placeholder = this.store.getNextUnitCode(this.selectedSide);
    this.syncCatalogCodePlaceholder();

    const nextObj = this.store.getNextObjectiveLabel();
    this.spawnObjectiveBtn.textContent = `⊕ Spawn Objective Marker (${nextObj})`;

    if (sel?.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === sel.id);
      if (piece) {
        const groupCount = getCompoundGroupPieces(
          piece.id,
          state.terrain
        ).length;
        const suffix =
          groupCount > 1 && !this.store.getTerrainSinglePartEditMode()
            ? " Group"
            : " Piece";
        this.togglePieceLockBtn.classList.remove("hidden");
        this.togglePieceLockBtn.textContent = piece.locked
          ? `🔓 Unlock${suffix}`
          : `🔒 Lock${suffix}`;
      } else {
        this.togglePieceLockBtn.classList.add("hidden");
      }
    } else {
      this.togglePieceLockBtn.classList.add("hidden");
    }

    this.deleteSelectedBtn.disabled = !this.store.canDeleteSelection();
  }
}
