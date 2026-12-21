export const DEFAULT_BOTTOM_HUD_CLEARANCE_PX = 12;
export const BOTTOM_HUD_TOAST_GAP_PX = 12;
export const BOTTOM_HUD_FALLBACK_OFFSET_PX = 10;

export interface BottomBarBoxMeasure {
  top: number;
  bottom: number;
  height: number;
}

/**
 * Pure clearance calculator for `--bottom-hud-clearance` on `#canvas-stage`:
 * - Returns `fallbackPx` (`12`) when all bottom HUD bars are hidden (`height <= 0`).
 * - Otherwise floats bottom-left corner toasts `gapPx` (`12px`) cleanly above the top edge
 *   of `#bottom-center-hud` (and any other visible bottom-docked bar inside `#canvas-stage`).
 */
export function computeBottomHudClearancePx(input: {
  stageBottomPx?: number;
  stageHeightPx?: number;
  bottomHudRect?: BottomBarBoxMeasure | null;
  extraBottomBarRects?: ReadonlyArray<BottomBarBoxMeasure>;
  gapPx?: number;
  fallbackPx?: number;
}): number {
  const gapPx = input.gapPx ?? BOTTOM_HUD_TOAST_GAP_PX;
  const fallbackPx = input.fallbackPx ?? DEFAULT_BOTTOM_HUD_CLEARANCE_PX;
  const stageBottom = input.stageBottomPx ?? 0;
  const stageHeight = input.stageHeightPx ?? 0;

  let maxClearance = 0;

  const accountRect = (
    rect: BottomBarBoxMeasure | null | undefined,
    requireBottomHalf: boolean
  ): void => {
    if (!rect || !Number.isFinite(rect.height) || rect.height <= 0.5) return;
    if (
      requireBottomHalf &&
      stageBottom > 0 &&
      stageHeight > 0 &&
      rect.top < stageBottom - stageHeight * 0.5
    ) {
      return;
    }
    let occupiedFromBottom = rect.height + BOTTOM_HUD_FALLBACK_OFFSET_PX;
    if (stageBottom > 0 && rect.top > 0 && stageBottom >= rect.top) {
      occupiedFromBottom = Math.max(rect.height, stageBottom - rect.top);
    }
    const candidate = Math.ceil(occupiedFromBottom + gapPx);
    if (candidate > maxClearance) {
      maxClearance = candidate;
    }
  };

  accountRect(input.bottomHudRect, false);
  if (input.extraBottomBarRects) {
    for (const r of input.extraBottomBarRects) {
      accountRect(r, true);
    }
  }

  return maxClearance > 0 ? Math.max(fallbackPx, maxClearance) : fallbackPx;
}

function measureElementBox(el: HTMLElement | null): BottomBarBoxMeasure | null {
  if (!el || el.classList.contains("hidden")) return null;
  if (typeof el.getBoundingClientRect === "function") {
    const r = el.getBoundingClientRect();
    if (r && Number.isFinite(r.height) && r.height > 0.5) {
      return { top: r.top, bottom: r.bottom, height: r.height };
    }
  }
  const offsetH = (el as { offsetHeight?: number }).offsetHeight ?? 0;
  if (offsetH > 0.5) {
    return { top: 0, bottom: offsetH, height: offsetH };
  }
  return null;
}

export interface BottomHudClearanceBinding {
  sync: () => number;
  disconnect: () => void;
}

/**
 * Keeps `--bottom-hud-clearance` on `#canvas-stage` synchronized with the live rendered
 * height of `#bottom-center-hud` (covering `#act-human-turn-prompt`, `ActivationBar`,
 * `#bot-last-action-pill`, bottom `.is-bottom-bar` `CombatPanel`, reaction/special-choice bars,
 * and any bottom-docked bar) via `ResizeObserver` + `MutationObserver` + manual `sync()`.
 */
export function bindBottomHudClearanceObserver(
  canvasStageEl: HTMLElement,
  bottomHudEl: HTMLElement,
  getExtraBarEls?: () => ReadonlyArray<HTMLElement | null>
): BottomHudClearanceBinding {
  let lastAppliedPx = -1;

  const sync = (): number => {
    const stageRect =
      typeof canvasStageEl.getBoundingClientRect === "function"
        ? canvasStageEl.getBoundingClientRect()
        : null;
    const bottomHudRect = measureElementBox(bottomHudEl);
    const extraRects: BottomBarBoxMeasure[] = [];
    if (getExtraBarEls) {
      for (const el of getExtraBarEls()) {
        const box = measureElementBox(el);
        if (box) extraRects.push(box);
      }
    }

    const clearancePx = computeBottomHudClearancePx({
      stageBottomPx: stageRect?.bottom ?? 0,
      stageHeightPx: stageRect?.height ?? 0,
      bottomHudRect,
      extraBottomBarRects: extraRects,
    });

    if (clearancePx !== lastAppliedPx) {
      lastAppliedPx = clearancePx;
      if (typeof canvasStageEl.style?.setProperty === "function") {
        canvasStageEl.style.setProperty(
          "--bottom-hud-clearance",
          `${clearancePx}px`
        );
      } else if (canvasStageEl.style) {
        (canvasStageEl.style as unknown as Record<string, string>)[
          "--bottom-hud-clearance"
        ] = `${clearancePx}px`;
      }
    }
    return clearancePx;
  };

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      sync();
    });
    resizeObserver.observe(canvasStageEl);
    resizeObserver.observe(bottomHudEl);
  }

  let mutationObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined") {
    mutationObserver = new MutationObserver(() => {
      sync();
    });
    mutationObserver.observe(bottomHudEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }

  const onWindowResize = (): void => {
    sync();
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", onWindowResize);
  }

  sync();

  return {
    sync,
    disconnect: () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("resize", onWindowResize);
      }
    },
  };
}
