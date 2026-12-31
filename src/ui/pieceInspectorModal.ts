import {
  clampInspector3DCamera,
  DEFAULT_INSPECTOR_3D_CAMERA,
  extractInspectableCompound,
  formatInspectorZRangeLabel,
  renderPieceInspector3D,
  type InspectableCompoundResult,
  type Inspector3DCamera,
  type Inspector3DRaySpec,
  type Inspector3DRayTraceResult,
} from "../engine/canvas/pieceInspector3d";
import { formatSignedInches } from "../engine/canvas/canvasTypes";
import type { ScoutGhostPose } from "../engine/canvas/scoutGhosts";
import type { EngineStore } from "../engine/state";
import {
  makeDraggable,
  type DraggableController,
} from "./draggable";
import {
  DEFAULT_BOTTOM_HUD_CLEARANCE_PX,
  resolvePieceInspector3DInitialPlacement,
} from "./bottomHudClearance";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface PieceInspectorTarget {
  kind: "terrain" | "marker";
  id: string;
}

export interface PieceInspectorModalCallbacks {
  getScoutGhosts?: () => ReadonlyMap<string, ScoutGhostPose>;
  getActiveRays?: (compound: InspectableCompoundResult) => Inspector3DRaySpec[];
  isSuppressed?: () => boolean;
  onLayoutChanged?: () => void;
}

const CANVAS_CSS_W = 372;
const CANVAS_CSS_H = 264;

/**
 * Draggable, non-modal floating 3D Piece & LoS Inspector (`#piece-inspector-3d`) mounted inside `#canvas-stage`.
 * Zero external dependencies, zero `MatchState` fields, zero Undo/Redo mutations.
 * Players can hover targets or drag `👁 SCOUT` ghosts on the main board while watching live 3D LoS rays update.
 */
export class PieceInspectorModal {
  private rootEl: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private subtitleEl: HTMLDivElement;
  private statusEl: HTMLDivElement;
  private canvasEl: HTMLCanvasElement;
  private cutawayBtn: HTMLButtonElement;
  private openingsBtn: HTMLButtonElement;
  private store: EngineStore;
  private stageContainer: HTMLElement;
  private callbacks: PieceInspectorModalCallbacks;
  private draggable: DraggableController | null = null;

  private openTarget: PieceInspectorTarget | null = null;
  private camera: Inspector3DCamera = { ...DEFAULT_INSPECTOR_3D_CAMERA };
  private cutawayUpperFloors = false;
  private highlightApertures = false;
  private lastRayTraces: Inspector3DRayTraceResult[] = [];

  private orbitDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    startYaw: number;
    startPitch: number;
  } | null = null;

  constructor(
    stageContainer: HTMLElement,
    store: EngineStore,
    callbacks: PieceInspectorModalCallbacks = {}
  ) {
    this.stageContainer = stageContainer;
    this.store = store;
    this.callbacks = callbacks;

    this.rootEl = document.createElement("div");
    this.rootEl.id = "piece-inspector-3d";
    this.rootEl.className = "piece-inspector-3d hidden";
    this.rootEl.setAttribute("role", "dialog");
    this.rootEl.setAttribute("aria-label", "3D Piece & LoS Inspector");
    this.rootEl.setAttribute("aria-hidden", "true");

    this.rootEl.innerHTML = `
      <div class="pi3d-header" title="Drag to reposition • Double-click to snap back">
        <div class="pi3d-title-block">
          <div class="pi3d-title" id="pi3d-title">🧊 3D Piece Inspector</div>
          <div class="pi3d-subtitle" id="pi3d-subtitle">Z 0" → +3"</div>
        </div>
        <button type="button" class="pi3d-close-btn" id="pi3d-close-btn" title="Close 3D Inspector (Esc)" aria-label="Close 3D Inspector">✕</button>
      </div>
      <div class="pi3d-canvas-wrap">
        <canvas class="pi3d-canvas" id="pi3d-canvas" width="${CANVAS_CSS_W}" height="${CANVAS_CSS_H}"></canvas>
        <div class="pi3d-ray-status hidden" id="pi3d-ray-status"></div>
      </div>
      <div class="pi3d-controls">
        <button type="button" class="pi3d-btn" id="pi3d-yaw-dec" title="Orbit left -45°">⟲ -45°</button>
        <button type="button" class="pi3d-btn" id="pi3d-yaw-inc" title="Orbit right +45°">⟳ +45°</button>
        <button type="button" class="pi3d-btn" id="pi3d-cutaway" title="Hide upper floors &amp; slice ground walls to 1.4&quot; stumps to inspect ground rooms">Cutaway Upper</button>
        <button type="button" class="pi3d-btn" id="pi3d-openings" title="Highlight window sills, doorways, breaches & non-standable rims">X-Ray Openings</button>
        <button type="button" class="pi3d-btn" id="pi3d-reset" title="Reset 3D camera & view modes">↺ Reset</button>
      </div>
      <div class="pi3d-hint">Drag 3D view to orbit • Wheel to zoom • Main board stays live</div>
    `;

    // Prevent clicks/wheel inside panel from leaking to the main board canvas
    this.rootEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.rootEl.addEventListener("wheel", (e) => e.stopPropagation());

    stageContainer.appendChild(this.rootEl);

    this.titleEl = this.rootEl.querySelector<HTMLDivElement>("#pi3d-title")!;
    this.subtitleEl =
      this.rootEl.querySelector<HTMLDivElement>("#pi3d-subtitle")!;
    this.statusEl =
      this.rootEl.querySelector<HTMLDivElement>("#pi3d-ray-status")!;
    this.canvasEl =
      this.rootEl.querySelector<HTMLCanvasElement>("#pi3d-canvas")!;
    this.cutawayBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#pi3d-cutaway")!;
    this.openingsBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#pi3d-openings")!;

    if (typeof window !== "undefined") {
      this.draggable = makeDraggable(this.rootEl, ".pi3d-header", {
        boundsEl: stageContainer,
        paddingPx: 10,
        onDragMove: () => {
          this.callbacks.onLayoutChanged?.();
        },
        onReset: () => {
          this.syncDefaultPlacement();
          this.callbacks.onLayoutChanged?.();
        },
      });
    }

    this.bindEvents();
  }

  getRootEl(): HTMLDivElement {
    return this.rootEl;
  }

  getCamera(): Inspector3DCamera {
    return { ...this.camera };
  }

  isOpen(): boolean {
    return this.openTarget !== null && !this.rootEl.classList.contains("hidden");
  }

  getLastRayTraces(): readonly Inspector3DRayTraceResult[] {
    return this.lastRayTraces;
  }

  /**
   * Aligns un-dragged `#piece-inspector-3d` cleanly above the live bottom HUD
   * (`--bottom-hud-clearance` + `>= 12px` margin, clamped `top >= 56px`).
   */
  syncDefaultPlacement(): void {
    if (!this.isOpen()) return;
    if (this.draggable?.isCustomPositioned()) {
      this.draggable.clampIntoBounds();
      return;
    }
    const stageRect =
      typeof this.stageContainer.getBoundingClientRect === "function"
        ? this.stageContainer.getBoundingClientRect()
        : null;
    if (!stageRect || !(stageRect.width > 20 && stageRect.height > 20)) return;

    const rawClearance =
      typeof this.stageContainer.style?.getPropertyValue === "function"
        ? this.stageContainer.style.getPropertyValue("--bottom-hud-clearance")
        : "";
    const parsedClearance = Number.parseFloat(rawClearance);
    let bottomHudClearancePx =
      Number.isFinite(parsedClearance) && parsedClearance > 0
        ? parsedClearance
        : DEFAULT_BOTTOM_HUD_CLEARANCE_PX;

    const bottomHudEl =
      typeof this.stageContainer.querySelector === "function"
        ? this.stageContainer.querySelector<HTMLElement>("#bottom-center-hud")
        : null;
    if (
      bottomHudEl &&
      !bottomHudEl.classList?.contains("hidden") &&
      typeof bottomHudEl.getBoundingClientRect === "function"
    ) {
      const br = bottomHudEl.getBoundingClientRect();
      if (br && br.height > 1 && stageRect.bottom >= br.top) {
        bottomHudClearancePx = Math.max(
          bottomHudClearancePx,
          Math.ceil(Math.max(br.height, stageRect.bottom - br.top) + 12)
        );
      }
    }

    const panelRect =
      typeof this.rootEl.getBoundingClientRect === "function"
        ? this.rootEl.getBoundingClientRect()
        : null;
    const placed = resolvePieceInspector3DInitialPlacement({
      stageRect: {
        left: stageRect.left,
        top: stageRect.top,
        width: stageRect.width,
        height: stageRect.height,
      },
      bottomHudClearancePx,
      panelWidthPx: panelRect?.width,
      panelHeightPx: panelRect?.height,
    });
    this.rootEl.style.left = `${placed.leftPx}px`;
    this.rootEl.style.top = `${placed.topPx}px`;
    this.rootEl.style.bottom = "auto";
    this.rootEl.style.right = "auto";
  }

  open(target: PieceInspectorTarget): boolean {
    if (this.callbacks.isSuppressed?.()) return false;
    const state = this.store.getState();
    const compound = extractInspectableCompound({
      state,
      terrainId: target.kind === "terrain" ? target.id : null,
      objectiveMarkerId: target.kind === "marker" ? target.id : null,
      impassableTag:
        this.store.getRuleset().movement.impassableTag || "impassable",
    });
    if (!compound) return false;

    const changedTarget =
      !this.openTarget ||
      this.openTarget.kind !== target.kind ||
      this.openTarget.id !== target.id;
    this.openTarget = { ...target };
    if (changedTarget) {
      this.camera = { ...DEFAULT_INSPECTOR_3D_CAMERA };
    }
    this.rootEl.classList.remove("hidden");
    this.rootEl.setAttribute("aria-hidden", "false");
    this.refresh();
    this.syncDefaultPlacement();
    this.callbacks.onLayoutChanged?.();
    return true;
  }

  close(): boolean {
    if (!this.openTarget && this.rootEl.classList.contains("hidden")) {
      return false;
    }
    this.openTarget = null;
    this.orbitDrag = null;
    this.lastRayTraces = [];
    this.rootEl.classList.add("hidden");
    this.rootEl.setAttribute("aria-hidden", "true");
    this.callbacks.onLayoutChanged?.();
    return true;
  }

  syncSuppression(): void {
    if (this.callbacks.isSuppressed?.()) {
      if (!this.rootEl.classList.contains("hidden")) {
        this.rootEl.classList.add("hidden");
        this.rootEl.setAttribute("aria-hidden", "true");
        this.callbacks.onLayoutChanged?.();
      }
      return;
    }
    if (this.openTarget && this.rootEl.classList.contains("hidden")) {
      this.rootEl.classList.remove("hidden");
      this.rootEl.setAttribute("aria-hidden", "false");
      this.refresh();
      this.syncDefaultPlacement();
      this.callbacks.onLayoutChanged?.();
    }
  }

  refresh(): void {
    if (!this.openTarget) return;
    if (this.callbacks.isSuppressed?.()) {
      this.rootEl.classList.add("hidden");
      this.rootEl.setAttribute("aria-hidden", "true");
      return;
    }

    const state = this.store.getState();
    const ruleset = this.store.getRuleset();
    const scoutGhosts = this.callbacks.getScoutGhosts?.();

    // First extract without margin to find compound bounds, then gather live rays & +2.0" margin if rays exist
    const baseCompound = extractInspectableCompound({
      state,
      terrainId: this.openTarget.kind === "terrain" ? this.openTarget.id : null,
      objectiveMarkerId:
        this.openTarget.kind === "marker" ? this.openTarget.id : null,
      impassableTag: ruleset.movement.impassableTag || "impassable",
    });
    if (!baseCompound) {
      this.close();
      return;
    }

    const activeRays = this.callbacks.getActiveRays?.(baseCompound) ?? [];
    const compound =
      activeRays.length > 0
        ? extractInspectableCompound({
            state,
            terrainId:
              this.openTarget.kind === "terrain" ? this.openTarget.id : null,
            objectiveMarkerId:
              this.openTarget.kind === "marker" ? this.openTarget.id : null,
            includeMarginInches: 2.0,
            impassableTag: ruleset.movement.impassableTag || "impassable",
          }) ?? baseCompound
        : baseCompound;

    this.titleEl.textContent = `🧊 ${compound.title}`;
    const partCount = compound.pieces.length;
    const partText =
      partCount === 1 ? "1 part" : `${partCount} parts`;
    this.subtitleEl.textContent = `${formatInspectorZRangeLabel(
      compound.bounds
    )} • ${partText}`;

    this.cutawayBtn.classList.toggle("active", this.cutawayUpperFloors);
    this.openingsBtn.classList.toggle("active", this.highlightApertures);

    const ctx = this.canvasEl.getContext?.("2d");
    if (!ctx) return;

    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio
        ? Math.min(2, window.devicePixelRatio)
        : 1;
    const targetW = Math.round(CANVAS_CSS_W * dpr);
    const targetH = Math.round(CANVAS_CSS_H * dpr);
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const summary = renderPieceInspector3D(ctx, {
      state,
      ruleset,
      compound,
      camera: this.camera,
      viewportWidth: CANVAS_CSS_W,
      viewportHeight: CANVAS_CSS_H,
      cutawayUpperFloors: this.cutawayUpperFloors,
      highlightApertures: this.highlightApertures,
      scoutGhosts,
      activeRays,
    });
    ctx.restore();

    this.lastRayTraces = summary.rayTraces;
    if (summary.rayTraces.length > 0) {
      const primary = summary.rayTraces[0];
      const toneClass = primary.isIndirectNoLoS
        ? "tone-indirect"
        : primary.status === "BLOCKED"
        ? "tone-blocked"
        : primary.status === "PARTIAL"
        ? "tone-cover"
        : "tone-clear";
      const blockerNote =
        primary.status === "BLOCKED" && primary.hitPoint3D
          ? ` @ ${primary.hitPoint3D.blockerLabel} (${formatSignedInches(
              primary.hitPoint3D.z
            )})`
          : "";
      this.statusEl.className = `pi3d-ray-status ${toneClass}`;
      this.statusEl.innerHTML = `<strong>${escapeHtml(
        primary.observerCode
      )} → ${escapeHtml(primary.targetCode)}</strong>: ${escapeHtml(
        primary.statusLabel + blockerNote
      )}`;
    } else {
      this.statusEl.className = "pi3d-ray-status hidden";
      this.statusEl.textContent = "";
    }
  }

  private bindEvents(): void {
    this.rootEl
      .querySelector<HTMLButtonElement>("#pi3d-close-btn")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.close();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pi3d-yaw-dec")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.camera = clampInspector3DCamera({
          ...this.camera,
          yawDeg: this.camera.yawDeg - 45,
        });
        this.refresh();
      });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pi3d-yaw-inc")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.camera = clampInspector3DCamera({
          ...this.camera,
          yawDeg: this.camera.yawDeg + 45,
        });
        this.refresh();
      });

    this.cutawayBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cutawayUpperFloors = !this.cutawayUpperFloors;
      this.refresh();
    });

    this.openingsBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.highlightApertures = !this.highlightApertures;
      this.refresh();
    });

    this.rootEl
      .querySelector<HTMLButtonElement>("#pi3d-reset")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.camera = { ...DEFAULT_INSPECTOR_3D_CAMERA };
        this.cutawayUpperFloors = false;
        this.highlightApertures = false;
        this.refresh();
      });

    // Interactive orbit drag & wheel zoom directly on the 3D canvas
    this.canvasEl?.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        this.canvasEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic test events
      }
      this.orbitDrag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startYaw: this.camera.yawDeg,
        startPitch: this.camera.pitchDeg,
      };
    });

    this.canvasEl?.addEventListener("pointermove", (e) => {
      if (!this.orbitDrag || e.pointerId !== this.orbitDrag.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const dx = e.clientX - this.orbitDrag.startX;
      const dy = e.clientY - this.orbitDrag.startY;
      this.camera = clampInspector3DCamera({
        ...this.camera,
        yawDeg: this.orbitDrag.startYaw + dx * 0.65,
        pitchDeg: this.orbitDrag.startPitch + dy * 0.45,
      });
      this.refresh();
    });

    const endOrbit = (e: PointerEvent): void => {
      if (!this.orbitDrag || e.pointerId !== this.orbitDrag.pointerId) return;
      e.stopPropagation();
      try {
        if (this.canvasEl.hasPointerCapture(e.pointerId)) {
          this.canvasEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      this.orbitDrag = null;
    };
    this.canvasEl?.addEventListener("pointerup", endOrbit);
    this.canvasEl?.addEventListener("pointercancel", endOrbit);

    this.canvasEl?.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.camera = clampInspector3DCamera({
          ...this.camera,
          zoom: this.camera.zoom * factor,
        });
        this.refresh();
      },
      { passive: false }
    );
  }
}
