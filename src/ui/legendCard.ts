import type { EngineStore } from "../engine/state";
import { makeDraggable, type DraggableController } from "./draggable";

/**
 * Floating, draggable Visual Terrain & Symbol Legend (`🗺 Legend [?]`)
 * mounted over `#canvas-stage`, rendering exact mini visual swatches that
 * match the live 2D/2.5D tabletop canvas colors, borders, rungs, and pips.
 */
export class LegendCard {
  private readonly stageEl: HTMLElement;
  private readonly store: EngineStore;
  private readonly rootEl: HTMLDivElement;
  private readonly dragCtrl: DraggableController;
  private wasOpen = false;

  constructor(stageEl: HTMLElement, store: EngineStore) {
    this.stageEl = stageEl;
    this.store = store;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "terrain-legend-card";
    this.rootEl.className = "terrain-legend-card hidden";
    this.rootEl.setAttribute("role", "dialog");
    this.rootEl.setAttribute("aria-label", "Visual Terrain and Board Legend");

    this.rootEl.innerHTML = this.buildLegendMarkup();

    // Prevent canvas drag/pan/zoom when interacting with or scrolling the legend
    this.rootEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    this.rootEl.addEventListener(
      "wheel",
      (e) => {
        e.stopPropagation();
      },
      { passive: true }
    );

    this.stageEl.appendChild(this.rootEl);

    this.dragCtrl = makeDraggable(this.rootEl, ".legend-drag-head", {
      boundsEl: this.stageEl,
      paddingPx: 10,
    });

    this.rootEl
      .querySelector<HTMLButtonElement>("#legend-close-btn")
      ?.addEventListener("click", () => {
        this.store.setLegendOpen(false);
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#legend-xray-btn")
      ?.addEventListener("click", () => {
        this.store.toggleXRay();
      });

    this.store.subscribe(() => this.syncFromStore());
    this.syncFromStore();
  }

  private syncFromStore(): void {
    const open = this.store.isLegendOpen();
    this.rootEl.classList.toggle("hidden", !open);
    if (open && !this.wasOpen) {
      requestAnimationFrame(() => this.dragCtrl.clampIntoBounds());
    }
    this.wasOpen = open;

    const xrayBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#legend-xray-btn");
    if (xrayBtn) {
      const xrayOn = this.store.isXRayActive();
      xrayBtn.classList.toggle("active", xrayOn);
      xrayBtn.textContent = xrayOn ? "👁 X-Ray: ON" : "👁 X-Ray (Tab)";
    }
  }

  private buildLegendMarkup(): string {
    return `
      <div class="legend-drag-head draggable-handle" title="Drag to move • Double-click to reset position">
        <div class="legend-head-left">
          <span class="drag-grip" aria-hidden="true">⠿</span>
          <span class="legend-head-title">🗺 Terrain &amp; Board Legend</span>
        </div>
        <div class="legend-head-actions">
          <button type="button" class="mini-btn legend-xray-pill" id="legend-xray-btn" title="Toggle Tactical X-Ray &amp; Elevation View (Tab / Hold V)">
            👁 X-Ray (Tab)
          </button>
          <button type="button" class="mini-btn drag-reset-btn" data-drag-reset title="Reset legend position">↺</button>
          <button type="button" class="mini-btn" id="legend-close-btn" title="Close Legend (? / L / Esc)">✕</button>
        </div>
      </div>

      <div class="legend-scroll-body">
        <!-- 1. Walkable Elevation Tiers -->
        <section class="legend-section">
          <h4 class="legend-sec-title">1. Walkable Elevation Tiers</h4>
          <div class="legend-rows">
            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="1" y="1" width="52" height="28" rx="4" fill="#161b20" stroke="#6e6249" stroke-width="1.4" />
                  <line x1="18" y1="2" x2="18" y2="28" stroke="rgba(220,214,198,0.14)" stroke-width="1" />
                  <line x1="36" y1="2" x2="36" y2="28" stroke="rgba(212,168,67,0.32)" stroke-width="1" />
                  <line x1="2" y1="15" x2="52" y2="15" stroke="rgba(212,168,67,0.32)" stroke-width="1" />
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">0" Ground Grid</div>
                <div class="legend-item-desc">Open battlefield ground (<code>1"</code>/<code>6"</code> grid • <code>1"</code> per <code>1"</code> Move).</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="2" y="2" width="50" height="26" rx="4" fill="rgba(33, 25, 20, 0.92)" stroke="#9c7853" stroke-width="1.9" />
                  <rect x="12" y="8" width="30" height="14" rx="3.5" fill="rgba(11, 14, 19, 0.9)" stroke="#f59e0b" stroke-width="1" />
                  <text x="27" y="17.5" text-anchor="middle" fill="#fde68a" font-size="8.5" font-weight="800">Z -2"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">&lt; 0" Sunken Trench</div>
                <div class="legend-item-desc">Below-grade cavity; earthen rim grants Cover vs higher ground.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="2" y="2" width="50" height="26" rx="4" fill="rgba(68, 82, 96, 0.78)" stroke="#93c5fd" stroke-width="1.9" />
                  <rect x="11" y="8" width="32" height="14" rx="3.5" fill="rgba(11, 14, 19, 0.9)" stroke="#2dd4bf" stroke-width="1" />
                  <text x="27" y="17.5" text-anchor="middle" fill="#99f6e4" font-size="8.5" font-weight="800">Z +3"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">+1"–+3.5" Elevated Deck</div>
                <div class="legend-item-desc">1st-story floor / bank (drops <code>&ge; 3"</code> cause Falling Injury; <code>+1D</code> Ranged if <code>&ge; +3"</code> up).</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="2" y="2" width="50" height="26" rx="4" fill="rgba(88, 76, 108, 0.82)" stroke="#d8b4fe" stroke-width="1.9" />
                  <rect x="11" y="8" width="32" height="14" rx="3.5" fill="rgba(11, 14, 19, 0.9)" stroke="#e879f9" stroke-width="1" />
                  <text x="27" y="17.5" text-anchor="middle" fill="#f5d0fe" font-size="8.5" font-weight="800">Z +6"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">+4"+ Upper Deck / Crow's Nest</div>
                <div class="legend-item-desc">2nd-story vantage (<strong><code>+1 DICE</code> Ranged</strong> when <code>&ge; +3"</code> above target).</div>
              </div>
            </div>
          </div>
        </section>

        <!-- 2. Walls, Apertures & Vertical Edges -->
        <section class="legend-section">
          <h4 class="legend-sec-title">2. Walls, Apertures &amp; Vertical Edges</h4>
          <div class="legend-rows">
            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="3" y="6" width="48" height="18" rx="2" fill="rgba(44, 50, 60, 0.94)" stroke="#f1f5f9" stroke-width="1.8" />
                  <rect x="6" y="9" width="42" height="12" rx="1" fill="none" stroke="rgba(148, 163, 184, 0.88)" stroke-width="1.2" />
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Solid Sheer Wall</div>
                <div class="legend-item-desc">Double border: blocks LoS; <strong>Risky Climb</strong> if climbable, <strong>Impassable</strong> if roofed bunker.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="3" y="6" width="48" height="18" rx="3" fill="rgba(168, 130, 72, 0.62)" stroke="#facc15" stroke-width="1.7" stroke-dasharray="4 3" />
                  <line x1="7" y1="15" x2="47" y2="15" stroke="#fde68a" stroke-width="1.4" stroke-dasharray="2.5 2.5" />
                  <rect x="7" y="8.5" width="40" height="13" rx="3" fill="rgba(11, 14, 19, 0.9)" stroke="#eab308" stroke-width="0.95" />
                  <text x="27" y="17.2" text-anchor="middle" fill="#fef08a" font-size="7.1" font-weight="800">WIN @+3"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Single-Floor Sill (<code>WIN @0"</code> / <code>WIN @+3"</code>)</div>
                <div class="legend-item-desc"><code>+1"</code> cover sill (Partial LoS + free step-over) on that floor only; solid wall on the other floor (<code>@+3"</code> fades in <code>Tab</code> X-Ray).</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="2.5" y="4.5" width="49" height="21" rx="3" fill="rgba(34, 62, 84, 0.48)" stroke="#facc15" stroke-width="1.5" stroke-dasharray="4 2.5" />
                  <rect x="5" y="7" width="44" height="16" rx="2" fill="none" stroke="#38bdf8" stroke-width="1.35" stroke-dasharray="3 2.5" />
                  <line x1="7" y1="10" x2="7" y2="20" stroke="#7dd3fc" stroke-width="1.7" />
                  <line x1="47" y1="10" x2="47" y2="20" stroke="#7dd3fc" stroke-width="1.7" />
                  <rect x="5.5" y="8.5" width="43" height="13" rx="3" fill="rgba(11, 14, 19, 0.92)" stroke="#38bdf8" stroke-width="0.95" />
                  <text x="27" y="17.2" text-anchor="middle" fill="#fef08a" font-size="6.7" font-weight="800">WIN 0"&amp;+3"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Stacked Window (<code>WIN 0"&amp;+3"</code>)</div>
                <div class="legend-item-desc">Two-tone amber + cyan double dashed frame: <code>+1"</code> cover sills &amp; free step-over on <strong>both</strong> <code>Z 0"</code> and <code>Z +3"</code>.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="3" y="6" width="48" height="18" rx="2" fill="rgba(42, 50, 62, 0.88)" stroke="rgba(226, 232, 240, 0.82)" stroke-width="1.35" />
                  <path d="M 9.5 10 L 6.5 10 L 6.5 20 L 9.5 20" fill="none" stroke="#34d399" stroke-width="1.8" />
                  <path d="M 44.5 10 L 47.5 10 L 47.5 20 L 44.5 20" fill="none" stroke="#34d399" stroke-width="1.8" />
                  <line x1="8" y1="15" x2="46" y2="15" stroke="#6ee7b7" stroke-width="1.5" stroke-dasharray="2.8 2.2" />
                  <rect x="8.5" y="8.5" width="37" height="13" rx="3" fill="rgba(11, 14, 19, 0.92)" stroke="#34d399" stroke-width="0.95" />
                  <text x="27" y="17.2" text-anchor="middle" fill="#a7f3d0" font-size="7.1" font-weight="800">DOOR @0"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Lintelled Doorway (<code>DOOR @0"</code>)</div>
                <div class="legend-item-desc"><code>0"</code>-sill doorway at <code>Z 0"</code> (squeeze if <code>&ge; 50%</code> base width, end <code>&ge; 100%</code>); solid upper lintel blocks <code>Z +3"</code> (fades in <code>Tab</code> X-Ray).</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="1.5" y="7" width="8.5" height="16" rx="1" fill="rgba(44, 50, 60, 0.94)" stroke="#f1f5f9" stroke-width="1.3" />
                  <rect x="44" y="7" width="8.5" height="16" rx="1" fill="rgba(44, 50, 60, 0.94)" stroke="#f1f5f9" stroke-width="1.3" />
                  <polyline points="10,7 12.2,11.5 10.6,15.5 10,23" fill="none" stroke="#e2e8f0" stroke-width="1.8" />
                  <polyline points="44,7 41.8,11.5 43.4,15.5 44,23" fill="none" stroke="#e2e8f0" stroke-width="1.8" />
                  <line x1="12" y1="15" x2="42" y2="15" stroke="rgba(103, 232, 249, 0.78)" stroke-width="1.35" stroke-dasharray="2.5 2.2" />
                  <polyline points="14.5,11 17.5,15 14.5,19" fill="none" stroke="#22d3ee" stroke-width="1.4" />
                  <polyline points="39.5,11 36.5,15 39.5,19" fill="none" stroke="#22d3ee" stroke-width="1.4" />
                  <rect x="4" y="8.5" width="46" height="13" rx="3" fill="rgba(11, 14, 19, 0.92)" stroke="#22d3ee" stroke-width="0.95" />
                  <text x="27" y="17.1" text-anchor="middle" fill="#a5f3fc" font-size="6.2" font-weight="800">BREACH 0"&amp;+3"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Full-Height Breach (<code>BREACH 0"&amp;+3"</code>)</div>
                <div class="legend-item-desc">Broken wall stroke + jamb ticks: <code>0"</code>-sill open pass-through at <code>Z 0"</code> AND open climb/drop edge at <code>Z +3"</code>.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="4" y="4" width="22" height="22" rx="2.5" fill="rgba(20, 74, 58, 0.84)" stroke="#34d399" stroke-width="1.7" />
                  <line x1="7" y1="9.5" x2="23" y2="9.5" stroke="#6ee7b7" stroke-width="1.5" />
                  <line x1="7" y1="15" x2="23" y2="15" stroke="#6ee7b7" stroke-width="1.5" />
                  <line x1="7" y1="20.5" x2="23" y2="20.5" stroke="#6ee7b7" stroke-width="1.5" />
                  <rect x="29" y="8" width="22" height="14" rx="3.5" fill="rgba(6, 42, 34, 0.94)" stroke="#34d399" stroke-width="1.1" />
                  <text x="40" y="17.3" text-anchor="middle" fill="#a7f3d0" font-size="8.5" font-weight="800">⇈</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Open Climb (<code>⇈ LADDER</code> / Trench)</div>
                <div class="legend-item-desc">Ladders, stairs, ramps &amp; <code>&le; 3"</code> trench walls: <strong>no Risky Roll</strong> up or down.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="2" y="3" width="50" height="24" rx="3" fill="rgba(45, 212, 191, 0.14)" />
                  <line x1="4" y1="5" x2="50" y2="5" stroke="rgba(251, 113, 133, 0.96)" stroke-width="2.6" />
                  <line x1="4" y1="11" x2="50" y2="11" stroke="rgba(251, 113, 133, 0.58)" stroke-width="1.2" stroke-dasharray="3.5 3" />
                  <rect x="9" y="13.5" width="36" height="12.5" rx="3.5" fill="rgba(48, 26, 6, 0.94)" stroke="#f59e0b" stroke-width="1" />
                  <text x="27" y="21.8" text-anchor="middle" fill="#fde68a" font-size="7.5" font-weight="800">🧗 +3.0"</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Risky Sheer Climb &amp; 1" Ledge Rim</div>
                <div class="legend-item-desc">In <code>Tab</code> X-Ray: Risky Climb edge + red <code>1.0"</code> ledge zone (<code>Down</code> &rarr; Ledge Save).</div>
              </div>
            </div>
          </div>
        </section>

        <!-- 3. Ground Effects & Unit Pips -->
        <section class="legend-section">
          <h4 class="legend-sec-title">3. Ground Effects &amp; Unit Pips</h4>
          <div class="legend-rows">
            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <rect x="3" y="4" width="48" height="22" rx="5" fill="rgba(94, 80, 58, 0.56)" stroke="#bfa378" stroke-width="1.7" stroke-dasharray="5 3.5" />
                  <circle cx="17" cy="14" r="2" fill="rgba(191, 163, 120, 0.55)" />
                  <circle cx="29" cy="18" r="2.4" fill="rgba(191, 163, 120, 0.45)" />
                  <circle cx="38" cy="12" r="1.7" fill="rgba(191, 163, 120, 0.5)" />
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Difficult Terrain</div>
                <div class="legend-item-desc">Costs <strong><code>2"</code> Move per <code>1"</code></strong> moved while <code>&gt; 50%</code> of base is inside.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <path d="M 3 9 Q 3 4 8 4 L 27 4 L 27 26 L 8 26 Q 3 26 3 21 Z" fill="rgba(180, 52, 20, 0.54)" stroke="#fb923c" stroke-width="1.6" stroke-dasharray="4 3" />
                  <path d="M 27 4 L 46 4 Q 51 4 51 9 L 51 21 Q 51 26 46 26 L 27 26 Z" fill="rgba(116, 148, 28, 0.48)" stroke="#bef264" stroke-width="1.6" stroke-dasharray="4 3" />
                  <text x="15.5" y="18.5" text-anchor="middle" font-size="10">🔥</text>
                  <text x="38.5" y="18.5" text-anchor="middle" font-size="10">☣</text>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Dangerous Terrain</div>
                <div class="legend-item-desc"><strong>Risky Roll</strong> on <code>&gt; 50%</code> entry or Activation start; Fail &rarr; Injury Roll + End Activation.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <ellipse cx="27" cy="15" rx="22" ry="10.5" fill="rgba(148, 163, 184, 0.38)" stroke="#cbd5e1" stroke-width="1.8" stroke-dasharray="5 3.5" />
                  <ellipse cx="21" cy="14" rx="10" ry="5.5" fill="rgba(226, 232, 240, 0.16)" />
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">Thick Smoke</div>
                <div class="legend-item-desc"><strong>Infinite-height LoS blocker</strong> across all elevations; Open movement.</div>
              </div>
            </div>

            <div class="legend-row">
              <div class="legend-swatch" aria-hidden="true">
                <svg viewBox="0 0 54 30" width="54" height="30">
                  <circle cx="20" cy="15" r="9.5" fill="#1e3640" stroke="#60d0e4" stroke-width="1.5" />
                  <path d="M 27.5 7.2 A 12.2 12.2 0 0 1 27.5 22.8" fill="none" stroke="rgba(52, 211, 153, 0.34)" stroke-width="4.2" stroke-linecap="round" />
                  <path d="M 27.5 7.6 A 12.2 12.2 0 0 1 27.5 22.4" fill="none" stroke="#34d399" stroke-width="2.2" stroke-linecap="round" />
                  <line x1="38" y1="6" x2="38" y2="24" stroke="#34d399" stroke-width="2.4" stroke-linecap="round" />
                  <g transform="translate(38, 15)">
                    <path d="M 0 -6 L 5.2 -3.7 L 4.6 0.8 Q 2.4 4.3 0 6 Q -2.4 4.3 -4.6 0.8 L -5.2 -3.7 Z" fill="rgba(6, 36, 28, 0.96)" stroke="#34d399" stroke-width="1.35" />
                    <line x1="0" y1="-3.3" x2="0" y2="3.5" stroke="#34d399" stroke-width="0.9" />
                  </g>
                </svg>
              </div>
              <div class="legend-copy">
                <div class="legend-item-name">In Cover (<code>&le; 0.5"</code>)</div>
                <div class="legend-item-desc"><strong><code>-1 DICE</code> incoming Ranged</strong> / Melee <strong>Defended Obstacle</strong> across that wall.</div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div class="legend-foot">
        <span><kbd>?</kbd> or <kbd>L</kbd> Legend</span>
        <span>•</span>
        <span><kbd>Tab</kbd> / Hold <kbd>V</kbd> X-Ray</span>
        <span>•</span>
        <span>Drag header to move</span>
      </div>
    `;
  }
}
