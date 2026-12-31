import {
  describeDicePool,
  formatSignedInt,
  getArmourPillValues,
  MAX_DICE_MOD,
  MAX_FLAT_MOD,
  MIN_DICE_MOD,
  MIN_FLAT_MOD,
} from "../../engine/dice";
import { isUnitNonBlocking } from "../../engine/geometry";
import {
  MAX_COMBAT_LOG_ENTRIES,
  MAX_ROLL_LOG_ENTRIES,
  type EngineStore,
} from "../../engine/state";
import type {
  CombatLogEntry,
  DiceRollMode,
  RollLogEntry,
  Side,
  UnitProfile,
} from "../../engine/types";
import {
  escapeHtml,
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
  formatDiceModTag,
  formatRollLogModeLabel,
  getOutcomeBadgeClass,
  getRollLogModeBadgeClass,
  QUICK_DICE_MOD_PILLS,
  setInputValueIfUnfocused,
  type RightSidebarCallbacks,
} from "./types";

export interface MatchTrackerAndDiceElements {
  turnLabelEl: HTMLSpanElement;
  turnPrevBtn: HTMLButtonElement;
  southNameInput: HTMLInputElement;
  northNameInput: HTMLInputElement;
  southVpValEl: HTMLSpanElement;
  northVpValEl: HTMLSpanElement;
  southDeedsValEl: HTMLSpanElement;
  northDeedsValEl: HTMLSpanElement;
  southUnitCountEl: HTMLDivElement;
  northUnitCountEl: HTMLDivElement;
  southBoardMarkersEl: HTMLDivElement;
  northBoardMarkersEl: HTMLDivElement;
  poolsListEl: HTMLDivElement;
  matchNoteInput: HTMLInputElement;
  ckptNameInput: HTMLInputElement;
  ckptSaveBtn: HTMLButtonElement;
  ckptListEl: HTMLDivElement;
  diceActorBadgeEl: HTMLSpanElement;
  diceThresholdsHintEl: HTMLDivElement;
  diceModDecBtn: HTMLButtonElement;
  diceModIncBtn: HTMLButtonElement;
  diceModValEl: HTMLElement;
  dicePoolDescEl: HTMLDivElement;
  diceArmourBlockEl: HTMLDivElement;
  flatModDecBtn: HTMLButtonElement;
  flatModIncBtn: HTMLButtonElement;
  flatModValEl: HTMLElement;
  diceRollBtn: HTMLButtonElement;
  diceResetBtn: HTMLButtonElement;
  diceLatestEl: HTMLDivElement;
  diceHistoryCountEl: HTMLSpanElement;
  diceClearLogBtn: HTMLButtonElement;
  diceHistoryListEl: HTMLDivElement;
  combatLogCountEl: HTMLSpanElement;
  combatLogClearBtn: HTMLButtonElement;
  combatLogListEl: HTMLDivElement;
}

export function buildRightSidebarDOMHtml(store: EngineStore): string {
  const ruleset = store.getRuleset();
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

  const quickDicePillsHtml = QUICK_DICE_MOD_PILLS.map(
    (mod) =>
      `<button type="button" class="mini-chip dice-quick-pill" data-dice-quick-mod="${mod}">${formatSignedInt(
        mod
      )}</button>`
  ).join("");

  const armourPillsHtml = getArmourPillValues(ruleset.dice)
    .map(
      (arm) =>
        `<button type="button" class="mini-chip dice-armour-pill" data-dice-armour="${arm}">${
          arm === 0 ? "0" : `${arm}`
        }</button>`
    )
    .join("");

  return `
      <button
        type="button"
        id="right-sidebar-shade-toggle"
        class="dock-shade-header dock-shade-header-right"
        aria-expanded="true"
        aria-controls="right-sidebar-body"
        title="Collapse / Expand Tactical Inspector"
      >
        <span class="dock-shade-chevron" aria-hidden="true">▾</span>
        <span class="dock-shade-title">TACTICAL INSPECTOR</span>
        <span class="dock-shade-icon" aria-hidden="true">◨</span>
      </button>

      <div id="right-sidebar-body" class="dock-shade-body">
        <div class="drawer-header rs-tabbed-header">
          <div class="rs-tabs-bar" role="tablist" aria-label="Sidebar Views">
            <button type="button" class="rs-tab-btn active" role="tab" aria-selected="true" data-rs-tab="inspector">
              Inspector
            </button>
            <button type="button" class="rs-tab-btn" role="tab" aria-selected="false" data-rs-tab="match">
              Match &amp; Saves
            </button>
            <button type="button" class="rs-tab-btn" role="tab" aria-selected="false" data-rs-tab="dice_log">
              Dice &amp; Log
            </button>
          </div>
        </div>

        <div class="drawer-scroll">
        <!-- TAB 1: INSPECTOR -->
        <div id="rs-tab-inspector" class="rs-tab-pane">
          <section class="panel-card rs-inspector-card">
            <div id="rs-inspector-card-head" class="card-head-row">
              <h3 class="card-title">Entity Inspector</h3>
              <span id="rs-inspector-kind-badge" class="rs-kind-badge">BOARD</span>
            </div>
            <div id="rs-inspector-body" class="rs-inspector-body"></div>
          </section>
        </div>

        <!-- TAB 2: MATCH & SAVES -->
        <div id="rs-tab-match" class="rs-tab-pane hidden">
          <!-- MATCH TRACKER -->
          <section class="panel-card">
            <div class="card-head-row">
              <h3 class="card-title">Match Tracker</h3>
              <div class="stepper-inline">
                <button type="button" id="rs-turn-prev" class="step-btn" title="Previous Turn">−</button>
                <span id="rs-turn-label" class="turn-readout">Turn 1 / 6</span>
                <button type="button" id="rs-turn-next" class="step-btn" title="Increment Turn">+</button>
              </div>
            </div>

            <button type="button" id="rs-next-turn-clear" class="action-btn brass-btn compact-btn full-width">
              ⏭ Next Turn &amp; Clear Activated / Deferred
            </button>

            <div class="tracker-sides-grid">
              <!-- SOUTH -->
              <div class="tracker-side-box side-box-south">
                <input type="text" id="rs-south-name" class="field-input compact-input side-name-south" maxlength="36" aria-label="South Force Name" />
                <div id="rs-south-unit-count" class="side-roster-count">0 Active</div>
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
                <div id="rs-south-board-markers" class="side-board-markers"></div>
              </div>

              <!-- NORTH -->
              <div class="tracker-side-box side-box-north">
                <input type="text" id="rs-north-name" class="field-input compact-input side-name-north" maxlength="36" aria-label="North Force Name" />
                <div id="rs-north-unit-count" class="side-roster-count">0 Active</div>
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
                <div id="rs-north-board-markers" class="side-board-markers"></div>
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

          <!-- CHECKPOINTS, FILE I/O & CLIPBOARD BRIDGE -->
          <section class="panel-card">
            <h3 class="card-title">Save &amp; State Bridge</h3>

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
        </div>

        <!-- TAB 3: DICE & LOG -->
        <div id="rs-tab-dice-log" class="rs-tab-pane hidden">
          <!-- RULESET-DRIVEN 2D6 QUICK DICE & BLOODBATH TRAY -->
          <section class="panel-card dice-tray-card">
            <div class="card-head-row">
              <h3 class="card-title">2D6 Quick Dice Tray</h3>
              <span id="rs-dice-actor-badge" class="rs-kind-badge dice-actor-badge" title="Active roll actor / pair">Table</span>
            </div>

            <div class="segmented-group full-seg dice-mode-tabs" role="tablist" aria-label="Dice Roll Mode">
              <button type="button" class="seg-btn" data-dice-mode="action">Action 2D6</button>
              <button type="button" class="seg-btn" data-dice-mode="injury">Injury 2D6</button>
              <button type="button" class="seg-btn dice-tab-bloodbath" data-dice-mode="bloodbath">Bloodbath 3D6</button>
            </div>
            <div id="rs-dice-thresholds-hint" class="dice-thresholds-hint"></div>

            <div class="dice-mod-section">
              <div class="dice-control-head">
                <span class="field-label no-margin">±DICE Pool (${MIN_DICE_MOD}..+${MAX_DICE_MOD})</span>
                <div class="stepper-inline">
                  <button type="button" id="rs-dice-mod-dec" class="step-btn" title="Remove 1 Die (−1 DICE)">−</button>
                  <strong id="rs-dice-mod-val" class="dice-mod-readout">0 DICE</strong>
                  <button type="button" id="rs-dice-mod-inc" class="step-btn" title="Add 1 Die (+1 DICE)">+</button>
                </div>
              </div>
              <div class="dice-quick-pills-row">${quickDicePillsHtml}</div>
              <div id="rs-dice-pool-desc" class="dice-pool-desc"></div>
            </div>

            <div id="rs-dice-armour-block" class="dice-armour-block hidden">
              <div class="dice-control-head">
                <span class="field-label no-margin">Target Armour (Cap ${formatSignedInt(
                  ruleset.dice.armourCap
                )})</span>
              </div>
              <div class="dice-armour-pills-row">${armourPillsHtml}</div>
            </div>

            <div class="dice-flat-row">
              <div class="dice-flat-labels">
                <span class="field-label no-margin">Flat Mod (${MIN_FLAT_MOD}..+${MAX_FLAT_MOD})</span>
                <span class="rs-micro-hint">Weapon / ability bonus</span>
              </div>
              <div class="stepper-inline">
                <button type="button" id="rs-flat-mod-dec" class="step-btn" title="Decrease Flat Modifier">−</button>
                <strong id="rs-flat-mod-val" class="dice-flat-readout">0</strong>
                <button type="button" id="rs-flat-mod-inc" class="step-btn" title="Increase Flat Modifier">+</button>
              </div>
            </div>

            <div class="dice-action-row">
              <button type="button" id="rs-dice-roll-btn" class="action-btn dice-roll-btn">
                🎲 ROLL 2D6
              </button>
              <button type="button" id="rs-dice-reset-btn" class="action-btn ghost-btn compact-btn" title="Reset ±DICE, Armour, and Flat modifiers to 0">
                Reset Mods (0)
              </button>
            </div>

            <div id="rs-dice-latest" class="dice-latest-banner"></div>
          </section>

          <!-- RECENT ROLL & COMBAT LOG -->
          <section class="panel-card dice-log-card">
            <div class="card-head-row">
              <h3 class="card-title">Roll &amp; Combat Log</h3>
            </div>

            <div class="dice-history-head">
              <span id="rs-combat-log-count" class="field-label no-margin">Combat Log (0/${MAX_COMBAT_LOG_ENTRIES})</span>
              <button type="button" id="rs-combat-clear-log" class="mini-btn danger-mini" title="Clear combat log (Undoable via Ctrl+Z)">
                Clear
              </button>
            </div>
            <div id="rs-combat-log-list" class="roll-history-list"></div>

            <div class="card-sep"></div>

            <div class="dice-history-head">
              <span id="rs-dice-history-count" class="field-label no-margin">Roll History (0/${MAX_ROLL_LOG_ENTRIES})</span>
              <button type="button" id="rs-dice-clear-log" class="mini-btn danger-mini" title="Clear roll history (Undoable via Ctrl+Z)">
                Clear
              </button>
            </div>
            <div id="rs-dice-history-list" class="roll-history-list"></div>
          </section>
        </div>
      </div>
      </div>
    `;
}

export function syncMatchTracker(
  store: EngineStore,
  els: MatchTrackerAndDiceElements
): void {
  const state = store.getState();

  els.turnLabelEl.textContent = `Turn ${state.turn} / ${state.maxTurns}`;
  els.turnPrevBtn.disabled = state.turn <= 1;

  setInputValueIfUnfocused(els.southNameInput, state.rosters.south.name);
  setInputValueIfUnfocused(els.northNameInput, state.rosters.north.name);

  const ruleset = store.getRuleset();
  els.southVpValEl.textContent = `${state.vp.south}`;
  els.northVpValEl.textContent = `${state.vp.north}`;
  els.southDeedsValEl.textContent = `${state.deedsVp.south}`;
  els.northDeedsValEl.textContent = `${state.deedsVp.north}`;

  // Live per-side active unit counts & Board Marker totals summed across non-OoA units
  const renderSideBoardMarkers = (
    side: Side,
    countEl: HTMLDivElement,
    markersEl: HTMLDivElement
  ): void => {
    const profiles = state.rosters[side].profiles.filter((p) =>
      Boolean(state.units[p.id])
    );
    const activeProfiles = profiles.filter(
      (p) => !isUnitNonBlocking(state.units[p.id], ruleset.statusFlags)
    );
    countEl.textContent =
      profiles.length === 0
        ? "0 Models"
        : `${activeProfiles.length}/${profiles.length} Active`;

    const totals = new Map<string, number>();
    for (const mDef of ruleset.markerTypes) {
      let sum = 0;
      for (const p of activeProfiles) {
        sum += state.units[p.id]?.markers[mDef.id] ?? 0;
      }
      totals.set(mDef.id, sum);
    }

    markersEl.innerHTML = ruleset.markerTypes
      .map((mDef) => {
        const sum = totals.get(mDef.id) ?? 0;
        const activeCls = sum > 0 ? "nonzero" : "zero";
        return `
            <span
              class="board-marker-pill ${activeCls}"
              title="Live ${escapeHtml(mDef.label)} markers across active ${side} units: ${sum}"
            >
              <span class="bm-dot" style="background:${escapeHtml(mDef.color)}"></span>
              <span class="bm-short">${escapeHtml(mDef.label.slice(0, 3))}</span>
              <strong>${sum}</strong>
            </span>
          `;
      })
      .join("");
  };

  renderSideBoardMarkers("south", els.southUnitCountEl, els.southBoardMarkersEl);
  renderSideBoardMarkers("north", els.northUnitCountEl, els.northBoardMarkersEl);

  setInputValueIfUnfocused(els.matchNoteInput, state.note);

  const allKeys = Array.from(
    new Set([
      ...Object.keys(state.sidePools.south),
      ...Object.keys(state.sidePools.north),
    ])
  );

  if (allKeys.length === 0) {
    els.poolsListEl.innerHTML = `<div class="rs-micro-hint">No active side pool counters. Click a preset or add one above.</div>`;
  } else {
    els.poolsListEl.innerHTML = allKeys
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

    els.poolsListEl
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
            store.adjustSidePoolValue(side, key, delta);
          }
        });
      });

    els.poolsListEl
      .querySelectorAll<HTMLButtonElement>("[data-del-pool]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const key = btn.dataset.delPool;
          if (!key) return;
          store.deleteSidePoolKey("south", key);
          store.deleteSidePoolKey("north", key);
        });
      });
  }
}

export function syncCheckpoints(
  store: EngineStore,
  callbacks: RightSidebarCallbacks,
  els: MatchTrackerAndDiceElements
): void {
  const slots = store.getCheckpoints();
  const maxSlots = store.getMaxCheckpointSlots();

  els.ckptSaveBtn.textContent = `Save (${slots.length}/${maxSlots})`;
  els.ckptSaveBtn.disabled = slots.length >= maxSlots;

  if (slots.length === 0) {
    els.ckptListEl.innerHTML = `<div class="rs-micro-hint">No saved checkpoints yet.</div>`;
    return;
  }

  els.ckptListEl.innerHTML = slots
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

  els.ckptListEl
    .querySelectorAll<HTMLButtonElement>("[data-ckpt-load]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.ckptLoad;
        if (id && store.loadCheckpoint(id)) {
          callbacks.onToast(
            "Loaded checkpoint (press Ctrl+Z to undo).",
            "success"
          );
        }
      });
    });

  els.ckptListEl
    .querySelectorAll<HTMLButtonElement>("[data-ckpt-overwrite]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.ckptOverwrite;
        if (!id) return;
        const res = store.saveCheckpoint(els.ckptNameInput.value || undefined, id);
        if (res.ok) {
          els.ckptNameInput.value = "";
          callbacks.onToast(`Updated checkpoint "${res.slot.name}".`, "success");
        }
      });
    });

  els.ckptListEl
    .querySelectorAll<HTMLButtonElement>("[data-ckpt-del]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.ckptDel;
        if (id && store.deleteCheckpoint(id)) {
          callbacks.onToast("Deleted checkpoint slot.", "info");
        }
      });
    });
}

export function handleExportMatchFile(
  store: EngineStore,
  callbacks: RightSidebarCallbacks
): void {
  const json = store.serializePrettyMatchJson();
  const turn = store.getState().turn;
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = `trench-box-turn-${turn}.tc-match.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  callbacks.onToast(`Exported trench-box-turn-${turn}.tc-match.json`, "success");
}

export async function handleImportMatchFile(
  store: EngineStore,
  callbacks: RightSidebarCallbacks,
  importFileInput: HTMLInputElement
): Promise<void> {
  const file = importFileInput.files?.[0];
  importFileInput.value = "";
  if (!file) return;

  try {
    const text = await file.text();
    const res = store.importMatchStateJson(text);
    if (!res.ok) {
      callbacks.onToast(`Import failed: ${res.error}`, "error");
      return;
    }
    callbacks.onToast(
      `Imported "${file.name}" (press Ctrl+Z to undo).`,
      "success"
    );
  } catch {
    callbacks.onToast("Failed to read selected file.", "error");
  }
}

export async function handleCopyStateJson(
  store: EngineStore,
  callbacks: RightSidebarCallbacks
): Promise<void> {
  const json = store.serializeCompactStateJson();
  try {
    await navigator.clipboard.writeText(json);
    callbacks.onToast("Copied compact STATE JSON to clipboard.", "success");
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
      callbacks.onToast("Copied compact STATE JSON to clipboard.", "success");
    } else {
      callbacks.onToast("Clipboard access blocked by browser.", "error");
    }
  }
}

export function resolveRollActorContext(store: EngineStore): {
  actorLabel: string;
  badgeText: string;
} {
  const state = store.getState();
  const sel = store.getSelection();
  const pair = store.getLoSPair();

  const formatFull = (p: UnitProfile): string => `[${p.code}] ${p.name}`;

  if (pair) {
    const obs = store.findUnitProfile(pair.observerId);
    const tgt = store.findUnitProfile(pair.targetId);
    const obsValid = Boolean(obs && state.units[pair.observerId]);
    const tgtValid = Boolean(tgt && state.units[pair.targetId]);
    const unrelatedUnitSelected =
      sel?.kind === "unit" &&
      sel.id !== pair.observerId &&
      sel.id !== pair.targetId;

    if (obsValid && tgtValid && obs && tgt && !unrelatedUnitSelected) {
      return {
        actorLabel: `${formatFull(obs)} -> ${formatFull(tgt)}`,
        badgeText: `${obs.code} → ${tgt.code}`,
      };
    }
  }

  if (sel?.kind === "unit" && state.units[sel.id]) {
    const unit = store.findUnitProfile(sel.id);
    if (unit) {
      return {
        actorLabel: formatFull(unit),
        badgeText: `[${unit.code}] ${unit.name}`,
      };
    }
  }

  return {
    actorLabel: "Table",
    badgeText: "Table",
  };
}

export function syncDiceTray(
  root: HTMLElement,
  store: EngineStore,
  els: MatchTrackerAndDiceElements,
  diceState: {
    diceMode: DiceRollMode;
    diceMod: number;
    armourMod: number;
    flatMod: number;
  }
): void {
  const state = store.getState();
  const diceCfg = store.getRuleset().dice;
  const { actorLabel, badgeText } = resolveRollActorContext(store);

  els.diceActorBadgeEl.textContent = badgeText;
  els.diceActorBadgeEl.title = `Roll Actor Context: ${actorLabel}`;

  root
    .querySelectorAll<HTMLButtonElement>("[data-dice-mode]")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.diceMode === diceState.diceMode);
    });

  if (diceState.diceMode === "action") {
    const sel = store.getSelection();
    const selProfile =
      sel?.kind === "unit" ? store.findUnitProfile(sel.id) : undefined;
    const sideShaken = Boolean(
      selProfile && state.sideState?.[selProfile.side]?.shaken
    );
    const taediumRisky = Boolean(
      selProfile &&
        state.activeActivation?.unitId === selProfile.id &&
        state.activeActivation.taediumRiskyPending
    );
    const riskySuffix = taediumRisky
      ? " • ⚡ RISKY (Taedium Operandi)"
      : sideShaken
      ? " • ⚠ RISKY (Warband Shaken)"
      : "";
    els.diceThresholdsHintEl.textContent = `Target ${diceCfg.successTarget}+ Success • ${diceCfg.critTarget}+ Critical${riskySuffix}`;
  } else {
    const b = diceCfg.injuryBrackets;
    els.diceThresholdsHintEl.textContent = `≤${b.noEffectMax} No Effect • ${
      b.noEffectMax + 1
    }–${b.minorMax} Minor • ${b.minorMax + 1}–${b.downMax} Down • ${
      b.downMax + 1
    }+ OoA`;
  }

  const poolDesc = describeDicePool(diceState.diceMode, diceState.diceMod);
  els.diceModValEl.textContent = `${formatSignedInt(diceState.diceMod)} DICE`;
  els.diceModValEl.classList.toggle("mod-pos", diceState.diceMod > 0);
  els.diceModValEl.classList.toggle("mod-neg", diceState.diceMod < 0);
  els.diceModDecBtn.disabled = diceState.diceMod <= MIN_DICE_MOD;
  els.diceModIncBtn.disabled = diceState.diceMod >= MAX_DICE_MOD;

  root
    .querySelectorAll<HTMLButtonElement>("[data-dice-quick-mod]")
    .forEach((btn) => {
      const val = Number(btn.dataset.diceQuickMod ?? "NaN");
      btn.classList.toggle("active", val === diceState.diceMod);
    });

  els.dicePoolDescEl.textContent = poolDesc.summaryText;
  els.dicePoolDescEl.classList.toggle("pool-pos", diceState.diceMod > 0);
  els.dicePoolDescEl.classList.toggle("pool-neg", diceState.diceMod < 0);

  const showArmour = diceState.diceMode !== "action";
  els.diceArmourBlockEl.classList.toggle("hidden", !showArmour);
  if (showArmour) {
    root
      .querySelectorAll<HTMLButtonElement>("[data-dice-armour]")
      .forEach((btn) => {
        const val = Number(btn.dataset.diceArmour ?? "NaN");
        btn.classList.toggle("active", val === diceState.armourMod);
      });
  }

  els.flatModValEl.textContent = formatSignedInt(diceState.flatMod);
  els.flatModValEl.classList.toggle("mod-pos", diceState.flatMod > 0);
  els.flatModValEl.classList.toggle("mod-neg", diceState.flatMod < 0);
  els.flatModDecBtn.disabled = diceState.flatMod <= MIN_FLAT_MOD;
  els.flatModIncBtn.disabled = diceState.flatMod >= MAX_FLAT_MOD;

  const modeActionTag =
    diceState.diceMode === "action"
      ? "ACTION"
      : diceState.diceMode === "injury"
      ? "INJURY"
      : "BLOODBATH";
  els.diceRollBtn.textContent = `🎲 ROLL ${modeActionTag} (${poolDesc.poolSize}D6)`;
  els.diceRollBtn.classList.toggle(
    "bloodbath-roll",
    diceState.diceMode === "bloodbath"
  );

  els.diceResetBtn.disabled =
    diceState.diceMod === 0 &&
    diceState.armourMod === 0 &&
    diceState.flatMod === 0;

  renderLatestRollBanner(els.diceLatestEl, state.rollLog[0] ?? null);
  renderRollHistoryList(
    els.diceHistoryCountEl,
    els.diceClearLogBtn,
    els.diceHistoryListEl,
    state.rollLog
  );
  renderCombatLogList(
    els.combatLogCountEl,
    els.combatLogClearBtn,
    els.combatLogListEl,
    state.combatLog ?? []
  );
}

export function renderCombatLogList(
  combatLogCountEl: HTMLSpanElement,
  combatLogClearBtn: HTMLButtonElement,
  combatLogListEl: HTMLDivElement,
  entries: CombatLogEntry[]
): void {
  combatLogCountEl.textContent = `Combat Log (${entries.length}/${MAX_COMBAT_LOG_ENTRIES})`;
  combatLogClearBtn.disabled = entries.length === 0;

  if (entries.length === 0) {
    combatLogListEl.innerHTML = `<div class="rs-micro-hint">No combat attacks resolved yet.</div>`;
    return;
  }

  combatLogListEl.innerHTML = entries
    .map((entry) => {
      const subBadge =
        entry.subAttackTotal && entry.subAttackTotal > 1
          ? ` [${entry.subAttackIndex}/${entry.subAttackTotal}]`
          : "";
      const outBadge = entry.actionOutcome ?? "HIT";
      const outCls =
        outBadge === "CRITICAL"
          ? "outcome-critical"
          : outBadge === "SUCCESS" ||
            outBadge === "AUTO_SUCCESS" ||
            outBadge === "NO_ROLL"
          ? "outcome-success"
          : "outcome-fail";
      const actionBreakdown = formatCompactActionRollSummary({
        outcome: entry.actionOutcome,
        total: entry.actionTotal,
        allDice: entry.actionDice,
        poolDesc: entry.actionPoolDesc,
      });
      const tgtLines = entry.targets
        .map((t) => {
          const splash = t.isMeleeChainSplash
            ? ' [1" Chain]'
            : t.isFriendlySplash
            ? " [Friendly]"
            : "";
          const bld = t.bloodPlaced > 0 ? ` (+${t.bloodPlaced} Blood)` : "";
          const sinNote = t.sinGainedByAttacker
            ? ` (+${t.sinGainedByAttacker} Sin)`
            : t.sinStrippedByOpponent
            ? ` (-${t.sinStrippedByOpponent} Sin)`
            : "";
          const injBreakdown = formatCompactInjuryRollSummary({
            total: t.injuryTotal,
            allDice: t.injuryDice,
            poolDesc: t.injuryPoolDesc,
            flatMod: t.injuryFlatMod,
          });
          const injNote = injBreakdown ? ` — ${injBreakdown}` : "";
          const ledgeNote = t.ledgeCheck
            ? t.ledgeCheck.passed
              ? ` [Ledge Save: Held]`
              : ` [Ledge Fall -${(t.ledgeCheck.dropInches ?? 3).toFixed(1)}"${
                  t.ledgeCheck.fallOutcomeLabel
                    ? `: ${t.ledgeCheck.fallOutcomeLabel}`
                    : ""
                }]`
            : "";
          const pullFallNote = t.forcedPullFall
            ? ` [Pulled Off -${t.forcedPullFall.dropInches.toFixed(1)}"${
                t.forcedPullFall.fallOutcomeLabel
                  ? `: ${t.forcedPullFall.fallOutcomeLabel}`
                  : ""
              }]`
            : "";
          return `<div class="cbt-log-tgt">↳ <strong>[${escapeHtml(
            t.code
          )}]</strong>${escapeHtml(splash)}: <strong>${escapeHtml(
            t.outcomeLabel
          )}</strong>${escapeHtml(bld)}${escapeHtml(sinNote)}${escapeHtml(
            injNote
          )}${escapeHtml(ledgeNote)}${escapeHtml(pullFallNote)}</div>`;
        })
        .join("");

      return `
          <div class="roll-hist-row">
            <div class="roll-hist-top">
              <span class="roll-hist-turn">T${entry.turn}</span>
              <span class="roll-hist-actor" title="${escapeHtml(
                `${entry.attackerLabel} • ${entry.weaponOrSpellLabel} → ${entry.targetLabel}`
              )}">${escapeHtml(entry.attackerLabel)} • ${escapeHtml(
        entry.weaponOrSpellLabel
      )}${escapeHtml(subBadge)}</span>
              <span class="outcome-badge compact ${outCls}">${escapeHtml(
        outBadge
      )}</span>
            </div>
            <div class="roll-hist-bottom">
              <span>→ ${escapeHtml(entry.targetLabel)}${
        entry.rangeInches !== undefined
          ? ` (${entry.rangeInches.toFixed(1)}")`
          : ""
      }${actionBreakdown ? ` · ${escapeHtml(actionBreakdown)}` : ""}</span>
            </div>
            ${tgtLines}
          </div>
        `;
    })
    .join("");
}

export function renderLatestRollBanner(
  diceLatestEl: HTMLDivElement,
  latest: RollLogEntry | null
): void {
  if (!latest) {
    diceLatestEl.innerHTML = `
        <div class="dice-latest-empty">
          No rolls yet — set pool &amp; modifiers above and click <strong>ROLL</strong>.
        </div>
      `;
    return;
  }

  const modeBadgeLabel = formatRollLogModeLabel(latest, false);
  const modeClass = getRollLogModeBadgeClass(latest);
  const outcomeClass = getOutcomeBadgeClass(latest.outcome);

  const diceTilesHtml = latest.allDice
    .map((die) => {
      if (die.kept) {
        const sixClass = die.value === 6 ? " die-six" : "";
        return `<div class="die-tile kept${sixClass}" title="Kept d6: ${die.value}"><span>${die.value}</span></div>`;
      }
      return `<div class="die-tile dropped" title="Dropped d6: ${die.value}"><span>${die.value}</span></div>`;
    })
    .join("");

  const keptFaces = latest.allDice.filter((d) => d.kept).map((d) => d.value);
  const mathParts: string[] = [
    `Kept (${keptFaces.join(" + ")}) = ${latest.keptSum}`,
  ];
  if (latest.mode !== "action" && latest.armourMod !== 0) {
    mathParts.push(`Arm ${formatSignedInt(latest.armourMod)}`);
  }
  if (latest.flatMod !== 0) {
    mathParts.push(`Flat ${formatSignedInt(latest.flatMod)}`);
  }

  diceLatestEl.innerHTML = `
      <div class="dice-latest-head">
        <div class="dice-latest-meta">
          <span class="roll-mode-pill ${modeClass}">${modeBadgeLabel}</span>
          <span class="dice-latest-actor" title="${escapeHtml(
            `Turn ${latest.turn} • ${latest.actorLabel}`
          )}">T${latest.turn} • ${escapeHtml(latest.actorLabel)}</span>
        </div>
        <span class="outcome-badge ${outcomeClass}">${escapeHtml(
    latest.outcomeLabel
  )}</span>
      </div>

      <div class="dice-tiles-row">
        ${diceTilesHtml}
      </div>

      <div class="dice-math-row">
        <span class="dice-math-expr">${escapeHtml(mathParts.join(" · "))}</span>
        <span class="dice-math-total">Total <strong>${latest.total}</strong></span>
      </div>
    `;
}

export function renderRollHistoryList(
  diceHistoryCountEl: HTMLSpanElement,
  diceClearLogBtn: HTMLButtonElement,
  diceHistoryListEl: HTMLDivElement,
  rollLog: RollLogEntry[]
): void {
  diceHistoryCountEl.textContent = `Roll History (${rollLog.length}/${MAX_ROLL_LOG_ENTRIES})`;
  diceClearLogBtn.disabled = rollLog.length === 0;

  if (rollLog.length === 0) {
    diceHistoryListEl.innerHTML = `<div class="rs-micro-hint">Roll history is empty.</div>`;
    return;
  }

  diceHistoryListEl.innerHTML = rollLog
    .map((entry) => {
      const shortMode = formatRollLogModeLabel(entry, true);
      const modeClass = getRollLogModeBadgeClass(entry);
      const outcomeClass = getOutcomeBadgeClass(entry.outcome);

      const keptStr = entry.allDice
        .filter((d) => d.kept)
        .map((d) => d.value)
        .join(", ");
      const droppedVals = entry.allDice
        .filter((d) => !d.kept)
        .map((d) => d.value);
      const droppedHtml =
        droppedVals.length > 0
          ? ` <span class="hist-dropped" title="Dropped dice">${droppedVals.join(
              ", "
            )}</span>`
          : "";

      const modTags: string[] = [formatDiceModTag(entry.diceMod)];
      if (entry.mode !== "action" && entry.armourMod !== 0) {
        modTags.push(`${formatSignedInt(entry.armourMod)} Arm`);
      }
      if (entry.flatMod !== 0) {
        modTags.push(`${formatSignedInt(entry.flatMod)} Flat`);
      }
      const modsHtml = `<span class="hist-mods">(${escapeHtml(
        modTags.join(", ")
      )})</span>`;

      return `
          <div class="roll-hist-row">
            <div class="roll-hist-top">
              <span class="roll-hist-turn">T${entry.turn}</span>
              <span class="roll-mode-pill compact ${modeClass}">${shortMode}</span>
              <span class="roll-hist-actor" title="${escapeHtml(
                entry.actorLabel
              )}">${escapeHtml(entry.actorLabel)}</span>
              <span class="outcome-badge compact ${outcomeClass}">${escapeHtml(
        entry.outcomeLabel
      )}</span>
            </div>
            <div class="roll-hist-bottom">
              <span class="hist-dice">[${keptStr}]${droppedHtml}</span>
              ${modsHtml}
              <span class="hist-total">= <strong>${entry.total}</strong></span>
            </div>
          </div>
        `;
    })
    .join("");
}
