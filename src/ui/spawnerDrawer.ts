import { formatSignedInches } from "../engine/canvas";
import type { EngineStore } from "../engine/state";
import type {
  Side,
  TerrainFootprintShape,
  UnitAura,
} from "../engine/types";

export class SpawnerDrawer {
  private root: HTMLElement;
  private store: EngineStore;

  private selectedSide: Side = "south";

  // Board Setup controls
  private boardSizeSelect!: HTMLSelectElement;
  private clearDzBtn!: HTMLButtonElement;
  private lockAllTerrainCheckbox!: HTMLInputElement;
  private terrainLockStatusEl!: HTMLSpanElement;

  // Token Spawner controls
  private sideSouthBtn!: HTMLButtonElement;
  private sideNorthBtn!: HTMLButtonElement;
  private baseSelect!: HTMLSelectElement;
  private codeInput!: HTMLInputElement;
  private nameInput!: HTMLInputElement;
  private moveInput!: HTMLInputElement;
  private flyCheckbox!: HTMLInputElement;
  private aurasInput!: HTMLInputElement;

  // Terrain & Marker Spawner controls
  private terrainPresetSelect!: HTMLSelectElement;
  private terrainShapeSelect!: HTMLSelectElement;
  private spawnObjectiveBtn!: HTMLButtonElement;

  // Selection action controls
  private togglePieceLockBtn!: HTMLButtonElement;
  private deleteSelectedBtn!: HTMLButtonElement;

  constructor(container: HTMLElement, store: EngineStore) {
    this.root = container;
    this.store = store;

    this.buildDOM();
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private buildDOM(): void {
    const ruleset = this.store.getRuleset();

    const boardOptionsHtml = ruleset.boardSizes
      .map(
        (b) =>
          `<option value="${b.width}x${b.height}">${b.label}</option>`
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

        <!-- 2. TOKEN SPAWNER -->
        <section class="panel-card">
          <h3 class="card-title">2. Token Spawner</h3>

          <div class="field-label">Side</div>
          <div class="side-toggle-row">
            <button type="button" id="sp-side-south" class="side-btn side-south active">
              South (Teal / Gold)
            </button>
            <button type="button" id="sp-side-north" class="side-btn side-north">
              North (Crimson / Brass)
            </button>
          </div>

          <label class="field-label" for="sp-base-size">Base Size & Silhouette</label>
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

          <button type="button" id="sp-spawn-token" class="action-btn primary-btn">
            + Spawn Token
          </button>
        </section>

        <!-- 3. TERRAIN & MARKER SPAWNER -->
        <section class="panel-card">
          <h3 class="card-title">3. Terrain &amp; Markers</h3>

          <label class="field-label" for="sp-terrain-preset">Terrain Preset</label>
          <select id="sp-terrain-preset" class="field-input">
            ${terrainPresetOptionsHtml}
          </select>

          <label class="field-label" for="sp-terrain-shape">Footprint Shape</label>
          <select id="sp-terrain-shape" class="field-input">
            <option value="box_6x6">6" × 6" Ruin / Block Box</option>
            <option value="l_ruin_8x5">8" × 5" L-Ruin Polygon</option>
            <option value="strip_8x2_5">8" × 2.5" Trench / Wall Strip</option>
            <option value="crater_4">4" Rough Crater Polygon</option>
          </select>

          <button type="button" id="sp-spawn-terrain" class="action-btn secondary-btn full-width">
            + Spawn Terrain Piece
          </button>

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
            <li><kbd>Drag</kbd> Move token (<kbd>Shift</kbd> = Free bypass)</li>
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

    this.sideSouthBtn.addEventListener("click", () => this.setSide("south"));
    this.sideNorthBtn.addEventListener("click", () => this.setSide("north"));

    this.root
      .querySelector<HTMLButtonElement>("#sp-spawn-token")!
      .addEventListener("click", () => this.handleSpawnToken());

    this.root
      .querySelector<HTMLButtonElement>("#sp-spawn-terrain")!
      .addEventListener("click", () => this.handleSpawnTerrain());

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

  private handleSpawnToken(): void {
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

    const nextObj = this.store.getNextObjectiveLabel();
    this.spawnObjectiveBtn.textContent = `⊕ Spawn Objective Marker (${nextObj})`;

    if (sel?.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === sel.id);
      if (piece) {
        this.togglePieceLockBtn.classList.remove("hidden");
        this.togglePieceLockBtn.textContent = piece.locked
          ? "🔓 Unlock Piece"
          : "🔒 Lock Piece";
      } else {
        this.togglePieceLockBtn.classList.add("hidden");
      }
    } else {
      this.togglePieceLockBtn.classList.add("hidden");
    }

    this.deleteSelectedBtn.disabled = !this.store.canDeleteSelection();
  }
}

function parseAuraRadiiInput(raw: string): UnitAura[] {
  if (!raw.trim()) return [];
  const parts = raw.split(",");
  const seen = new Set<number>();
  const result: UnitAura[] = [];

  for (const part of parts) {
    const cleaned = part.replace(/[^0-9.]/g, "").trim();
    if (!cleaned) continue;
    const val = Number.parseFloat(cleaned);
    if (Number.isFinite(val) && val > 0 && val <= 96) {
      const rounded = Math.round(val * 100) / 100;
      if (!seen.has(rounded)) {
        seen.add(rounded);
        result.push({
          radiusInches: rounded,
          label: `${rounded}" Aura`,
        });
      }
    }
  }
  return result;
}
