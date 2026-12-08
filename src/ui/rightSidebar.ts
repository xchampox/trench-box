import { formatSignedInches } from "../engine/canvas";
import { formatBaseLabel, polygonCentroid } from "../engine/geometry";
import type { EngineStore } from "../engine/state";

/**
 * Clean right-hand sidebar layout ready for Milestone 1 Pass 2.
 * Displays a read-only summary of current board / selection state without
 * implementing Pass 2 or Pass 3 interactive panels prematurely.
 */
export class RightSidebar {
  private root: HTMLElement;
  private store: EngineStore;
  private selectionSummaryEl!: HTMLDivElement;

  constructor(container: HTMLElement, store: EngineStore) {
    this.root = container;
    this.store = store;

    this.buildDOM();
    this.syncFromStore();
    this.store.subscribe(() => this.syncFromStore());
  }

  private buildDOM(): void {
    this.root.innerHTML = `
      <div class="drawer-header">
        <h2>Tactical Inspector</h2>
        <span class="drawer-sub">Right Sidebar Layout (Pass 2 Ready)</span>
      </div>

      <div class="drawer-scroll">
        <section class="panel-card">
          <h3 class="card-title">Active Selection</h3>
          <div id="rs-selection-summary" class="rs-summary-box"></div>
        </section>

        <section class="panel-card placeholder-card">
          <div class="placeholder-tag">UPCOMING • M1 PASS 2</div>
          <h3 class="card-title">Token &amp; Terrain Inspector</h3>
          <p class="placeholder-copy">
            Reserved for Z snap-to-terrain elevation, generic markers (0..6), status flags, and silhouette height controls.
          </p>
        </section>

        <section class="panel-card placeholder-card">
          <div class="placeholder-tag">UPCOMING • M1 PASS 2</div>
          <h3 class="card-title">2.5D LoS Elevation Slice</h3>
          <p class="placeholder-copy">
            Reserved for two-token 2D/3D base-edge rangefinder, vertical LoS raycaster, and side-profile cross-section canvas.
          </p>
        </section>

        <section class="panel-card placeholder-card">
          <div class="placeholder-tag">UPCOMING • M1 PASS 2 &amp; 3</div>
          <h3 class="card-title">Match Tracker &amp; Dice Tray</h3>
          <p class="placeholder-copy">
            Reserved for Turn/VP tracker, named save slots, <code>.tc-match.json</code> bridge, and ruleset-driven 2D6/3D6 pool roller.
          </p>
        </section>
      </div>
    `;

    this.selectionSummaryEl = this.root.querySelector<HTMLDivElement>(
      "#rs-selection-summary"
    )!;
  }

  private syncFromStore(): void {
    const state = this.store.getState();
    const sel = this.store.getSelection();

    if (!sel) {
      const unitCount =
        state.rosters.south.profiles.length +
        state.rosters.north.profiles.length;
      this.selectionSummaryEl.innerHTML = `
        <div class="rs-empty">No entity selected</div>
        <div class="rs-stat-grid">
          <div><span>Board</span><strong>${state.board.width}" × ${state.board.height}"</strong></div>
          <div><span>Tokens</span><strong>${unitCount}</strong></div>
          <div><span>Terrain</span><strong>${state.terrain.length}</strong></div>
          <div><span>Markers</span><strong>${state.scenarioMarkers.length}</strong></div>
        </div>
      `;
      return;
    }

    if (sel.kind === "unit") {
      const profile = this.store.findUnitProfile(sel.id);
      const u = state.units[sel.id];
      if (!profile || !u) return;
      const aurasText =
        profile.auras.length > 0
          ? profile.auras.map((a) => `${a.radiusInches}"`).join(", ")
          : "None";
      this.selectionSummaryEl.innerHTML = `
        <div class="rs-entity-head">
          <span class="rs-code">[${escapeHtml(profile.code)}]</span>
          <strong>${escapeHtml(profile.name)}</strong>
        </div>
        <div class="rs-stat-grid">
          <div><span>Side</span><strong>${profile.side.toUpperCase()}</strong></div>
          <div><span>Base</span><strong>${escapeHtml(formatBaseLabel(profile.base))}</strong></div>
          <div><span>Position</span><strong>${u.x.toFixed(2)}", ${u.y.toFixed(2)}"</strong></div>
          <div><span>Elev / Rot</span><strong>${formatSignedInches(u.z)} / ${Math.round(u.rot)}°</strong></div>
          <div><span>Move</span><strong>${profile.move}"${profile.fly ? " (FLY)" : ""}</strong></div>
          <div><span>Silhouette</span><strong>${profile.silhouetteHeight}"</strong></div>
          <div class="rs-span-2"><span>Base-Edge Auras</span><strong>${escapeHtml(aurasText)}</strong></div>
        </div>
      `;
      return;
    }

    if (sel.kind === "terrain") {
      const piece = state.terrain.find((t) => t.id === sel.id);
      if (!piece) return;
      const c = polygonCentroid(piece.points);
      this.selectionSummaryEl.innerHTML = `
        <div class="rs-entity-head">
          <strong>${escapeHtml(piece.label)}</strong>
        </div>
        <div class="rs-stat-grid">
          <div><span>Floor Z</span><strong>${formatSignedInches(piece.floorZ)}</strong></div>
          <div><span>Blocking Z</span><strong>${formatSignedInches(piece.blockingZ)}</strong></div>
          <div><span>Centroid</span><strong>${c.x.toFixed(1)}", ${c.y.toFixed(1)}"</strong></div>
          <div><span>Status</span><strong>${piece.locked ? "Locked 🔒" : "Editable"}</strong></div>
          <div class="rs-span-2"><span>Tags</span><strong>${escapeHtml(piece.tags.join(", ") || "none")}</strong></div>
        </div>
      `;
      return;
    }

    if (sel.kind === "marker") {
      const marker = state.scenarioMarkers.find((m) => m.id === sel.id);
      if (!marker) return;
      this.selectionSummaryEl.innerHTML = `
        <div class="rs-entity-head">
          <strong>${escapeHtml(marker.label)}</strong>
        </div>
        <div class="rs-stat-grid">
          <div><span>Kind</span><strong>${marker.kind}</strong></div>
          <div><span>Control</span><strong>${marker.controlledBy}</strong></div>
          <div><span>Position</span><strong>${marker.x.toFixed(2)}", ${marker.y.toFixed(2)}"</strong></div>
          <div><span>Elevation</span><strong>${formatSignedInches(marker.z)}</strong></div>
        </div>
      `;
      return;
    }

    if (sel.kind === "dz") {
      const dz = state.deploymentZones.find((d) => d.id === sel.id);
      if (!dz) return;
      this.selectionSummaryEl.innerHTML = `
        <div class="rs-entity-head">
          <strong>${escapeHtml(dz.label)}</strong>
        </div>
        <div class="rs-stat-grid">
          <div><span>Side</span><strong>${dz.side.toUpperCase()}</strong></div>
          <div><span>Vertices</span><strong>${dz.points.length} pts</strong></div>
        </div>
      `;
    }
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
