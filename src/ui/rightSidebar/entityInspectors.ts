import {
  formatSignedInches,
  formatTerrainTagLabel,
  isInternalProceduralTerrainTag,
} from "../../engine/canvas";
import {
  getCompoundGroupPieces,
  polygonCentroid,
} from "../../engine/geometry";
import type { EngineStore } from "../../engine/state";
import type {
  ScenarioMarkerKind,
  Side,
  UnitProfile,
} from "../../engine/types";
import {
  bindBlurOnEnter,
  escapeHtml,
  setInputValueIfUnfocused,
  type RightSidebarCallbacks,
} from "./types";

export interface EntityInspectorContext {
  inspectorBodyEl: HTMLDivElement;
  store: EngineStore;
  callbacks: RightSidebarCallbacks;
}

export function renderEmptyBoardInspector(
  ctx: EntityInspectorContext,
  unitCount: number
): void {
  const { inspectorBodyEl, store } = ctx;
  const state = store.getState();
  const carriedRows = state.scenarioMarkers
    .filter((m) => Boolean(m.carriedByUnitId))
    .map((m) => {
      const carrier = m.carriedByUnitId
        ? store.findUnitProfile(m.carriedByUnitId)
        : undefined;
      return `<button type="button" class="mini-chip" data-jump-marker="${escapeHtml(
        m.id
      )}">⊕ ${escapeHtml(m.label)} (${
        carrier ? escapeHtml(carrier.code) : "carried"
      })</button>`;
    })
    .join("");

  inspectorBodyEl.innerHTML = `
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
  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-jump-marker]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mid = btn.dataset.jumpMarker;
        if (mid) store.selectEntity({ kind: "marker", id: mid });
      });
    });
}

export function buildTerrainInspectorDOM(
  ctx: EntityInspectorContext,
  terrainId: string,
  allTags: string[]
): void {
  const { inspectorBodyEl, store, callbacks } = ctx;
  const state = store.getState();
  const piece = state.terrain.find((t) => t.id === terrainId);
  const groupPieces = getCompoundGroupPieces(terrainId, state.terrain);
  const isCompound = Boolean(piece?.compoundId && groupPieces.length > 1);
  const singlePartMode = store.getTerrainSinglePartEditMode();

  const showInternalTags = Boolean(
    store.getRefereeOverride() || singlePartMode
  );
  const visibleTags = allTags.filter(
    (tag) => showInternalTags || !isInternalProceduralTerrainTag(tag)
  );
  const tagChipsHtml = visibleTags
    .map(
      (tag) =>
        `<button type="button" class="flag-chip" data-terr-tag="${escapeHtml(
          tag
        )}">${escapeHtml(formatTerrainTagLabel(tag))}</button>`
    )
    .join("");

  const compoundSectionHtml = isCompound
    ? `
        <div class="rs-acting-context" style="display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong>🏛 Compound Group (${groupPieces.length} parts)</strong>
            <button type="button" id="ui-terr-part-mode" class="mini-chip ${
              singlePartMode ? "active" : ""
            }" title="Toggle Unified Group transform vs Single Sub-Part vertex/move editing">
              ${singlePartMode ? "🔧 Single Part Mode" : "🔗 Unified Group Mode"}
            </button>
          </div>
          <div class="grid-code-name" style="grid-template-columns:1fr auto">
            <input type="text" id="ui-terr-compound-label" class="field-input compact-input" maxlength="48" placeholder="Compound group label..." />
            <button type="button" id="ui-terr-ungroup" class="action-btn ghost-btn compact-btn" title="Detach all sub-parts into standalone terrain polygons">
              Ungroup
            </button>
          </div>
          <select id="ui-terr-part-select" class="field-input compact-select" title="Inspect a specific sub-part of this compound piece">
            ${groupPieces
              .map(
                (gp) =>
                  `<option value="${escapeHtml(gp.id)}" ${
                    gp.id === terrainId ? "selected" : ""
                  }>${escapeHtml(gp.label)} (Floor ${formatSignedInches(
                    gp.floorZ
                  )} / Block ${formatSignedInches(gp.blockingZ)})</option>`
              )
              .join("")}
          </select>
        </div>
      `
    : "";

  inspectorBodyEl.innerHTML = `
      <div class="rs-3d-action-row">
        <button type="button" id="ui-terr-view-3d" class="action-btn secondary-btn compact-btn rs-view-3d-btn" title="Open rotatable 3D Piece & LoS Inspector (or Alt+Click terrain on canvas)">
          🧊 View in 3D
        </button>
        <span class="rs-3d-hint">Alt+Click terrain</span>
      </div>
      ${compoundSectionHtml}
      <div class="rs-submeta" id="ui-terr-submeta"></div>

      <div>
        <label class="field-label" for="ui-terr-label">${
          isCompound ? "Sub-Part Label" : "Label"
        }</label>
        <input type="text" id="ui-terr-label" class="field-input compact-input" maxlength="52" />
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

      <div>
        <div class="field-label">Transform (${
          isCompound && !singlePartMode
            ? "Entire Compound Group"
            : "Selected Piece"
        })</div>
        <div class="btn-row">
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="-45">−45°</button>
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="-15">−15°</button>
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="15">+15°</button>
          <button type="button" class="action-btn secondary-btn compact-btn" data-terr-rot="45">+45°</button>
          <button type="button" id="ui-terr-dup-btn" class="action-btn brass-btn compact-btn" title="Duplicate ${
            isCompound && !singlePartMode ? "entire compound group" : "piece"
          }">
            ⧉ Dup
          </button>
        </div>
      </div>

      <button type="button" id="ui-terr-lock-btn" class="action-btn secondary-btn compact-btn full-width">
        Lock Piece
      </button>

      <div class="field-label">Semantic Tags ${
        isCompound ? "(Sub-Part)" : ""
      }</div>
      <div class="chip-wrap">${tagChipsHtml}</div>
    `;

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-view-3d")
    ?.addEventListener("click", () => {
      callbacks.onInspect3D?.({ kind: "terrain", id: terrainId });
    });

  const labelIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-terr-label"
  )!;
  const floorIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-terr-floor"
  )!;
  const blockIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-terr-block"
  )!;
  const compoundLabelIn = inspectorBodyEl.querySelector<HTMLInputElement>(
    "#ui-terr-compound-label"
  );

  for (const el of [labelIn, floorIn, blockIn]) {
    bindBlurOnEnter(el);
  }
  if (compoundLabelIn && piece?.compoundId) {
    bindBlurOnEnter(compoundLabelIn);
    compoundLabelIn.addEventListener("change", () => {
      store.updateCompoundTerrainLabel(terrainId, compoundLabelIn.value);
    });
  }

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-part-mode")
    ?.addEventListener("click", () => {
      const nextSingle = store.toggleTerrainSinglePartEditMode();
      callbacks.onToast(
        nextSingle
          ? "Single-Part Edit Mode ON: drag/reshape individual sub-parts."
          : "Unified Compound Group Mode ON: move/rotate/delete entire structure together.",
        "info"
      );
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-ungroup")
    ?.addEventListener("click", () => {
      store.ungroupCompoundTerrain(terrainId);
      callbacks.onToast(
        "Ungrouped compound terrain into standalone polygons (Ctrl+Z to undo).",
        "info"
      );
    });

  inspectorBodyEl
    .querySelector<HTMLSelectElement>("#ui-terr-part-select")
    ?.addEventListener("change", (e) => {
      const nextId = (e.target as HTMLSelectElement).value;
      if (nextId) {
        store.selectEntity({ kind: "terrain", id: nextId });
      }
    });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-terr-rot]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const deg = Number(btn.dataset.terrRot ?? "0");
        if (Number.isFinite(deg) && deg !== 0) {
          store.rotateTerrain(terrainId, deg);
        }
      });
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-dup-btn")
    ?.addEventListener("click", () => {
      const dup = store.duplicateTerrain(terrainId);
      if (dup.length > 0) {
        callbacks.onToast(
          `Duplicated ${
            dup.length > 1
              ? `compound group (${dup.length} parts)`
              : "terrain piece"
          }.`,
          "info"
        );
      }
    });

  labelIn.addEventListener("change", () => {
    store.updateTerrainPiece(terrainId, { label: labelIn.value });
  });
  floorIn.addEventListener("change", () => {
    const val = Number.parseFloat(floorIn.value);
    if (Number.isFinite(val)) {
      store.updateTerrainPiece(terrainId, { floorZ: val });
    }
  });
  blockIn.addEventListener("change", () => {
    const val = Number.parseFloat(blockIn.value);
    if (Number.isFinite(val)) {
      store.updateTerrainPiece(terrainId, { blockingZ: val });
    }
  });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-floor-dec")!
    .addEventListener("click", () => {
      const p = store.getState().terrain.find((t) => t.id === terrainId);
      if (p) store.updateTerrainPiece(terrainId, { floorZ: p.floorZ - 0.5 });
    });
  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-floor-inc")!
    .addEventListener("click", () => {
      const p = store.getState().terrain.find((t) => t.id === terrainId);
      if (p) store.updateTerrainPiece(terrainId, { floorZ: p.floorZ + 0.5 });
    });
  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-block-dec")!
    .addEventListener("click", () => {
      const p = store.getState().terrain.find((t) => t.id === terrainId);
      if (p) {
        store.updateTerrainPiece(terrainId, { blockingZ: p.blockingZ - 0.5 });
      }
    });
  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-block-inc")!
    .addEventListener("click", () => {
      const p = store.getState().terrain.find((t) => t.id === terrainId);
      if (p) {
        store.updateTerrainPiece(terrainId, { blockingZ: p.blockingZ + 0.5 });
      }
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-terr-lock-btn")!
    .addEventListener("click", () => {
      store.toggleTerrainLock(terrainId);
    });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-terr-tag]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const tag = btn.dataset.terrTag;
        if (tag) store.toggleTerrainTag(terrainId, tag);
      });
    });
}

export function updateTerrainInspectorValues(
  ctx: EntityInspectorContext,
  terrainId: string
): void {
  const { inspectorBodyEl, store } = ctx;
  const state = store.getState();
  const piece = state.terrain.find((t) => t.id === terrainId);
  if (!piece) return;

  const groupPieces = getCompoundGroupPieces(terrainId, state.terrain);
  const isCompound = Boolean(piece.compoundId && groupPieces.length > 1);
  const singlePartMode = store.getTerrainSinglePartEditMode();

  const c = polygonCentroid(piece.points);
  const subEl = inspectorBodyEl.querySelector<HTMLDivElement>(
    "#ui-terr-submeta"
  );
  if (subEl) {
    const roleBit = piece.partRole ? ` • Role: ${piece.partRole}` : "";
    subEl.textContent = `Preset: ${piece.presetId}${roleBit} • Centroid (${c.x.toFixed(
      1
    )}", ${c.y.toFixed(1)}") • ${piece.points.length} vertices`;
  }

  if (isCompound) {
    setInputValueIfUnfocused(
      inspectorBodyEl.querySelector<HTMLInputElement>(
        "#ui-terr-compound-label"
      ),
      piece.compoundLabel ?? piece.label
    );
  }

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-label"),
    piece.label
  );
  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-floor"),
    `${piece.floorZ}`
  );
  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-terr-block"),
    `${piece.blockingZ}`
  );

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-terr-rot]")
    .forEach((btn) => {
      btn.disabled = piece.locked;
    });

  const lockBtn = inspectorBodyEl.querySelector<HTMLButtonElement>(
    "#ui-terr-lock-btn"
  );
  if (lockBtn) {
    const noun =
      isCompound && !singlePartMode ? "Compound Group" : "Terrain Piece";
    lockBtn.textContent = piece.locked
      ? `🔓 Unlock ${noun}`
      : `🔒 Lock ${noun}`;
    lockBtn.classList.toggle("brass-btn", piece.locked);
    lockBtn.classList.toggle("secondary-btn", !piece.locked);
  }

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-terr-tag]")
    .forEach((btn) => {
      const tag = btn.dataset.terrTag ?? "";
      btn.classList.toggle("active", piece.tags.includes(tag));
    });
}

export function buildMarkerInspectorDOM(
  ctx: EntityInspectorContext,
  markerId: string,
  units: UnitProfile[]
): void {
  const { inspectorBodyEl, store, callbacks } = ctx;
  const carrierOpts = [
    `<option value="">— None (On Ground) —</option>`,
    ...units.map(
      (u) =>
        `<option value="${escapeHtml(u.id)}">[${escapeHtml(
          u.code
        )}] ${escapeHtml(u.name)} (${u.side.toUpperCase()})</option>`
    ),
  ].join("");

  inspectorBodyEl.innerHTML = `
      <div class="rs-3d-action-row">
        <button type="button" id="ui-mk-view-3d" class="action-btn secondary-btn compact-btn rs-view-3d-btn" title="Open rotatable 3D Piece & LoS Inspector around this marker (or Alt+Click Objective)">
          🧊 View in 3D
        </button>
        <span class="rs-3d-hint">Alt+Click Objective</span>
      </div>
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

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-mk-view-3d")
    ?.addEventListener("click", () => {
      callbacks.onInspect3D?.({ kind: "marker", id: markerId });
    });

  const labelIn =
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-label")!;
  const kindSel =
    inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-kind")!;
  const zIn = inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-z")!;
  const carrierSel =
    inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-carrier")!;

  bindBlurOnEnter(labelIn);
  bindBlurOnEnter(zIn);

  labelIn.addEventListener("change", () => {
    store.updateScenarioMarker(markerId, { label: labelIn.value });
  });

  kindSel.addEventListener("change", () => {
    store.updateScenarioMarker(markerId, {
      kind: kindSel.value as ScenarioMarkerKind,
    });
  });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-mk-ctrl]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const ctrl = btn.dataset.mkCtrl as "neutral" | Side;
        store.updateScenarioMarker(markerId, { controlledBy: ctrl });
      });
    });

  zIn.addEventListener("change", () => {
    const val = Number.parseFloat(zIn.value);
    if (Number.isFinite(val)) {
      store.updateScenarioMarker(markerId, { z: val });
    }
  });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-mk-z-dec")!
    .addEventListener("click", () => {
      const m = store
        .getState()
        .scenarioMarkers.find((x) => x.id === markerId);
      if (m) store.updateScenarioMarker(markerId, { z: m.z - 0.5 });
    });

  inspectorBodyEl
    .querySelector<HTMLButtonElement>("#ui-mk-z-inc")!
    .addEventListener("click", () => {
      const m = store
        .getState()
        .scenarioMarkers.find((x) => x.id === markerId);
      if (m) store.updateScenarioMarker(markerId, { z: m.z + 0.5 });
    });

  carrierSel.addEventListener("change", () => {
    store.updateScenarioMarker(markerId, {
      carriedByUnitId: carrierSel.value || null,
    });
  });
}

export function updateMarkerInspectorValues(
  ctx: EntityInspectorContext,
  markerId: string
): void {
  const { inspectorBodyEl, store } = ctx;
  const marker = store
    .getState()
    .scenarioMarkers.find((m) => m.id === markerId);
  if (!marker) return;

  const subEl =
    inspectorBodyEl.querySelector<HTMLDivElement>("#ui-mk-submeta");
  if (subEl) {
    subEl.textContent = `Position (${marker.x.toFixed(2)}", ${marker.y.toFixed(
      2
    )}") • Z ${formatSignedInches(marker.z)}`;
  }

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-label"),
    marker.label
  );
  const kindSel =
    inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-kind");
  if (kindSel && kindSel.value !== marker.kind) {
    kindSel.value = marker.kind;
  }

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-mk-ctrl]")
    .forEach((btn) => {
      btn.classList.toggle(
        "active",
        btn.dataset.mkCtrl === marker.controlledBy
      );
    });

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-mk-z"),
    `${marker.z}`
  );

  const carrierSel =
    inspectorBodyEl.querySelector<HTMLSelectElement>("#ui-mk-carrier");
  if (carrierSel) {
    const targetVal = marker.carriedByUnitId ?? "";
    if (carrierSel.value !== targetVal) {
      carrierSel.value = targetVal;
    }
  }
}

export function buildDzInspectorDOM(
  ctx: EntityInspectorContext,
  dzId: string
): void {
  const { inspectorBodyEl, store } = ctx;
  inspectorBodyEl.innerHTML = `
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
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-dz-label")!;
  bindBlurOnEnter(labelIn);
  labelIn.addEventListener("change", () => {
    store.updateDeploymentZone(dzId, { label: labelIn.value });
  });

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-dz-side]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const side = btn.dataset.dzSide as Side;
        store.updateDeploymentZone(dzId, { side });
      });
    });
}

export function updateDzInspectorValues(
  ctx: EntityInspectorContext,
  dzId: string
): void {
  const { inspectorBodyEl, store } = ctx;
  const dz = store.getState().deploymentZones.find((d) => d.id === dzId);
  if (!dz) return;

  const subEl =
    inspectorBodyEl.querySelector<HTMLDivElement>("#ui-dz-submeta");
  if (subEl) {
    subEl.textContent = `${dz.points.length} polygon vertices (drag handles on board)`;
  }

  setInputValueIfUnfocused(
    inspectorBodyEl.querySelector<HTMLInputElement>("#ui-dz-label"),
    dz.label
  );

  inspectorBodyEl
    .querySelectorAll<HTMLButtonElement>("[data-dz-side]")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.dzSide === dz.side);
    });
}
