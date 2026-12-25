/* ============================================================================
 * Universal Pointer-Captured Draggable Panel / Modal Helper (`makeDraggable`)
 * ----------------------------------------------------------------------------
 * - Works on both `position: absolute | fixed` floating HUD cards (clamped
 *   `left` / `top` inside `boundsEl` or `offsetParent`) AND flex-centered
 *   modal dialogs / inline popovers (`translate3d(dx, dy, 0)` clamped to viewport).
 * - Uses W3C Pointer Events + `setPointerCapture` + `stopPropagation()` so
 *   dragging never pans the canvas, clicks tokens underneath, or closes backdrops.
 * - Supports both a direct `handleEl: HTMLElement` or a delegated CSS selector
 *   (surviving `panelEl.innerHTML` re-renders automatically).
 * - Double-clicking the drag handle or clicking `[data-drag-reset]` snaps back
 *   to the default position.
 * ========================================================================== */

export interface DraggablePersistedState {
  hasCustomPosition: boolean;
  mode: "coords" | "translate";
  left: number;
  top: number;
  tx: number;
  ty: number;
}

export function createDraggablePersistedState(): DraggablePersistedState {
  return {
    hasCustomPosition: false,
    mode: "translate",
    left: 0,
    top: 0,
    tx: 0,
    ty: 0,
  };
}

export interface MakeDraggableOptions {
  /** Container to clamp within (defaults to `offsetParent` for absolute panels, or viewport for modals). */
  boundsEl?: HTMLElement | null;
  paddingPx?: number;
  /** Optional dynamic coordinate clamper for `"coords"` mode (e.g., keeping drag headers below `BenchTourBar`). */
  clampCoords?: (
    coords: { left: number; top: number },
    ctx: { panelW: number; panelH: number; boundsW: number; boundsH: number }
  ) => { left: number; top: number };
  /** Optional shared state object to preserve custom position when `panelEl` itself is re-mounted. */
  persistedState?: DraggablePersistedState;
  onDragStart?: () => void;
  onDragMove?: (pos: { x: number; y: number }) => void;
  onReset?: () => void;
}

export interface DraggableController {
  isCustomPositioned: () => boolean;
  resetPosition: () => void;
  clampIntoBounds: () => void;
  setAbsolutePosition: (left: number, top: number) => void;
  destroy: () => void;
}

const INTERACTIVE_NO_DRAG_SELECTOR =
  "button, input, select, textarea, a, label, [data-no-drag]";

export function makeDraggable(
  panelEl: HTMLElement,
  handleElOrSelector: HTMLElement | string,
  opts?: MakeDraggableOptions
): DraggableController {
  const pad = opts?.paddingPx ?? 8;
  const state = opts?.persistedState ?? createDraggablePersistedState();

  const savedInitialInline = {
    left: panelEl.style.left,
    top: panelEl.style.top,
    right: panelEl.style.right,
    bottom: panelEl.style.bottom,
    transform: panelEl.style.transform,
  };

  if (typeof handleElOrSelector !== "string") {
    handleElOrSelector.classList.add("draggable-handle");
  }

  const resolveHandleFromTarget = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof HTMLElement)) return null;
    if (typeof handleElOrSelector === "string") {
      const matched = target.closest<HTMLElement>(handleElOrSelector);
      if (matched && panelEl.contains(matched)) {
        matched.classList.add("draggable-handle");
        return matched;
      }
      return null;
    }
    return handleElOrSelector.contains(target) ? handleElOrSelector : null;
  };

  const getPositionMode = (): "coords" | "translate" => {
    const pos = window.getComputedStyle(panelEl).position;
    return pos === "absolute" || pos === "fixed" ? "coords" : "translate";
  };

  const getBoundsRect = (mode: "coords" | "translate"): {
    left: number;
    top: number;
    width: number;
    height: number;
  } => {
    if (opts?.boundsEl) {
      const r = opts.boundsEl.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    const pos = window.getComputedStyle(panelEl).position;
    if (
      mode === "coords" &&
      pos === "absolute" &&
      panelEl.offsetParent instanceof HTMLElement
    ) {
      const r = panelEl.offsetParent.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return {
      left: 0,
      top: 0,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  };

  const applyCurrentStateToDOM = (): void => {
    panelEl.classList.toggle("is-custom-positioned", state.hasCustomPosition);
    if (!state.hasCustomPosition) return;

    if (state.mode === "coords") {
      panelEl.style.left = `${Math.round(state.left)}px`;
      panelEl.style.top = `${Math.round(state.top)}px`;
      panelEl.style.right = "auto";
      panelEl.style.bottom = "auto";
    } else {
      panelEl.style.transform = `translate3d(${Math.round(
        state.tx
      )}px, ${Math.round(state.ty)}px, 0)`;
    }
  };

  const clampIntoBounds = (): void => {
    if (!state.hasCustomPosition) return;
    if (panelEl.classList.contains("hidden")) return;
    const panelRect = panelEl.getBoundingClientRect();
    if (panelRect.width <= 0 || panelRect.height <= 0) return;

    const bounds = getBoundsRect(state.mode);
    if (state.mode === "coords") {
      const maxLeft = Math.max(pad, bounds.width - panelRect.width - pad);
      const maxTop = Math.max(pad, bounds.height - panelRect.height - pad);
      let nextLeft = Math.max(pad, Math.min(maxLeft, state.left));
      let nextTop = Math.max(pad, Math.min(maxTop, state.top));
      if (opts?.clampCoords) {
        const clamped = opts.clampCoords(
          { left: nextLeft, top: nextTop },
          {
            panelW: panelRect.width,
            panelH: panelRect.height,
            boundsW: bounds.width,
            boundsH: bounds.height,
          }
        );
        nextLeft = clamped.left;
        nextTop = clamped.top;
      }
      state.left = nextLeft;
      state.top = nextTop;
    } else {
      const baseLeft = panelRect.left - state.tx;
      const baseTop = panelRect.top - state.ty;
      const minTx = bounds.left + pad - baseLeft;
      const maxTx = Math.max(
        minTx,
        bounds.left + bounds.width - panelRect.width - pad - baseLeft
      );
      const minTy = bounds.top + pad - baseTop;
      const maxTy = Math.max(
        minTy,
        bounds.top + bounds.height - panelRect.height - pad - baseTop
      );
      state.tx = Math.max(minTx, Math.min(maxTx, state.tx));
      state.ty = Math.max(minTy, Math.min(maxTy, state.ty));
    }
    applyCurrentStateToDOM();
  };

  const resetPosition = (): void => {
    state.hasCustomPosition = false;
    state.left = 0;
    state.top = 0;
    state.tx = 0;
    state.ty = 0;
    panelEl.style.left = savedInitialInline.left;
    panelEl.style.top = savedInitialInline.top;
    panelEl.style.right = savedInitialInline.right;
    panelEl.style.bottom = savedInitialInline.bottom;
    panelEl.style.transform = savedInitialInline.transform;
    panelEl.classList.remove("is-custom-positioned", "is-dragging");
    opts?.onReset?.();
  };

  const setAbsolutePosition = (left: number, top: number): void => {
    state.mode = "coords";
    state.hasCustomPosition = true;
    state.left = left;
    state.top = top;
    applyCurrentStateToDOM();
    clampIntoBounds();
  };

  // Re-apply persisted state immediately if panelEl was freshly re-mounted
  if (state.hasCustomPosition) {
    applyCurrentStateToDOM();
  }

  let activeDrag: {
    pointerId: number;
    captureEl: HTMLElement;
    mode: "coords" | "translate";
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startTop: number;
    startTx: number;
    startTy: number;
    basePanelLeft: number;
    basePanelTop: number;
    panelW: number;
    panelH: number;
    moved: boolean;
  } | null = null;

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const targetEl = e.target instanceof HTMLElement ? e.target : null;
    if (!targetEl) return;

    // Handle explicit `[data-drag-reset]` button click cleanly
    if (targetEl.closest("[data-drag-reset]")) {
      e.stopPropagation();
      return;
    }

    const handleEl = resolveHandleFromTarget(targetEl);
    if (!handleEl) return;

    // Never hijack clicks on buttons, inputs, selects, or links inside the header
    const interactive = targetEl.closest(INTERACTIVE_NO_DRAG_SELECTOR);
    if (interactive && interactive !== handleEl) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const mode = getPositionMode();
    const bounds = getBoundsRect(mode);
    const rect = panelEl.getBoundingClientRect();

    let startLeft = state.left;
    let startTop = state.top;
    const startTx = state.hasCustomPosition ? state.tx : 0;
    const startTy = state.hasCustomPosition ? state.ty : 0;

    if (mode === "coords") {
      // Measure current visual coordinates relative to `offsetParent` / bounds
      const parentRect =
        window.getComputedStyle(panelEl).position === "absolute" &&
        panelEl.offsetParent instanceof HTMLElement
          ? panelEl.offsetParent.getBoundingClientRect()
          : bounds;
      startLeft = rect.left - parentRect.left;
      startTop = rect.top - parentRect.top;
    }

    try {
      handleEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }

    activeDrag = {
      pointerId: e.pointerId,
      captureEl: handleEl,
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft,
      startTop,
      startTx,
      startTy,
      basePanelLeft: rect.left - startTx,
      basePanelTop: rect.top - startTy,
      panelW: rect.width,
      panelH: rect.height,
      moved: false,
    };

    panelEl.classList.add("is-dragging");
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();

    const dx = e.clientX - activeDrag.startClientX;
    const dy = e.clientY - activeDrag.startClientY;
    if (!activeDrag.moved && Math.hypot(dx, dy) < 2) {
      return;
    }
    if (!activeDrag.moved) {
      activeDrag.moved = true;
      opts?.onDragStart?.();
    }

    state.hasCustomPosition = true;
    state.mode = activeDrag.mode;
    const bounds = getBoundsRect(activeDrag.mode);

    if (activeDrag.mode === "coords") {
      const maxLeft = Math.max(pad, bounds.width - activeDrag.panelW - pad);
      const maxTop = Math.max(pad, bounds.height - activeDrag.panelH - pad);
      let nextLeft = Math.max(
        pad,
        Math.min(maxLeft, activeDrag.startLeft + dx)
      );
      let nextTop = Math.max(pad, Math.min(maxTop, activeDrag.startTop + dy));
      if (opts?.clampCoords) {
        const clamped = opts.clampCoords(
          { left: nextLeft, top: nextTop },
          {
            panelW: activeDrag.panelW,
            panelH: activeDrag.panelH,
            boundsW: bounds.width,
            boundsH: bounds.height,
          }
        );
        nextLeft = clamped.left;
        nextTop = clamped.top;
      }
      state.left = nextLeft;
      state.top = nextTop;
      applyCurrentStateToDOM();
      opts?.onDragMove?.({ x: state.left, y: state.top });
    } else {
      const minTx = bounds.left + pad - activeDrag.basePanelLeft;
      const maxTx = Math.max(
        minTx,
        bounds.left +
          bounds.width -
          activeDrag.panelW -
          pad -
          activeDrag.basePanelLeft
      );
      const minTy = bounds.top + pad - activeDrag.basePanelTop;
      const maxTy = Math.max(
        minTy,
        bounds.top +
          bounds.height -
          activeDrag.panelH -
          pad -
          activeDrag.basePanelTop
      );
      state.tx = Math.max(minTx, Math.min(maxTx, activeDrag.startTx + dx));
      state.ty = Math.max(minTy, Math.min(maxTy, activeDrag.startTy + dy));
      applyCurrentStateToDOM();
      opts?.onDragMove?.({ x: state.tx, y: state.ty });
    }
  };

  const finishPointer = (e: PointerEvent): void => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    e.stopPropagation();
    try {
      if (activeDrag.captureEl.hasPointerCapture(e.pointerId)) {
        activeDrag.captureEl.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    activeDrag = null;
    panelEl.classList.remove("is-dragging");
  };

  const onClick = (e: MouseEvent): void => {
    const targetEl = e.target instanceof HTMLElement ? e.target : null;
    if (!targetEl) return;
    if (targetEl.closest("[data-drag-reset]")) {
      e.preventDefault();
      e.stopPropagation();
      resetPosition();
    }
  };

  const onDblClick = (e: MouseEvent): void => {
    const targetEl = e.target instanceof HTMLElement ? e.target : null;
    if (!targetEl) return;
    const handleEl = resolveHandleFromTarget(targetEl);
    if (!handleEl) return;
    const interactive = targetEl.closest(INTERACTIVE_NO_DRAG_SELECTOR);
    if (interactive && interactive !== handleEl) return;
    e.preventDefault();
    e.stopPropagation();
    resetPosition();
  };

  const onWindowResize = (): void => {
    clampIntoBounds();
  };

  panelEl.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", finishPointer);
  window.addEventListener("pointercancel", finishPointer);
  panelEl.addEventListener("click", onClick);
  panelEl.addEventListener("dblclick", onDblClick);
  window.addEventListener("resize", onWindowResize);

  return {
    isCustomPositioned: () => state.hasCustomPosition,
    resetPosition,
    clampIntoBounds,
    setAbsolutePosition,
    destroy: () => {
      panelEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishPointer);
      window.removeEventListener("pointercancel", finishPointer);
      panelEl.removeEventListener("click", onClick);
      panelEl.removeEventListener("dblclick", onDblClick);
      window.removeEventListener("resize", onWindowResize);
    },
  };
}
