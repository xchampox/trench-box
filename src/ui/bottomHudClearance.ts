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

/* ============================================================================
 * M6H.4b — `.combat-hud-log` Dynamic Top-Clearance Below `BenchTourBar` & Drag Clamping
 * ========================================================================== */

export const DEFAULT_COMBAT_HUD_LOG_TOP_PX = 72;
export const COMBAT_HUD_LOG_BENCH_GAP_PX = 8;
export const COMBAT_HUD_LOG_EDGE_PAD_PX = 10;
export const DEFAULT_COMBAT_HUD_LOG_RIGHT_INSET_PX = 12;
export const DEFAULT_COMBAT_HUD_LOG_FALLBACK_WIDTH_PX = 348;

export interface StageRectMeasure {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface HudOverlayBoxMeasure {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface CombatHudLogPlacementInput {
  stageRect: StageRectMeasure;
  hudLogRect?: Partial<HudOverlayBoxMeasure> | null;
  benchBarRect?: HudOverlayBoxMeasure | null;
  isCustomPositioned?: boolean;
  customPos?: { left: number; top: number } | null;
  defaultTopPx?: number;
  benchGapPx?: number;
  edgePadPx?: number;
}

export interface CombatHudLogPlacementResult {
  top: number;
  left: number | null;
  minTopPx: number;
  horizontallyOverlapsBench: boolean;
  clearedBenchBar: boolean;
}

function toLocalOverlayBox(
  rect: HudOverlayBoxMeasure | null | undefined,
  stageRect: StageRectMeasure
): HudOverlayBoxMeasure | null {
  if (
    !rect ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 2 ||
    rect.height <= 2
  ) {
    return null;
  }
  const left = rect.left - stageRect.left;
  const top = rect.top - stageRect.top;
  const right = rect.right - stageRect.left;
  const bottom = rect.bottom - stageRect.top;
  if (
    right <= 0 ||
    left >= stageRect.width ||
    bottom <= 0 ||
    top >= stageRect.height
  ) {
    return null;
  }
  return {
    left,
    top,
    right,
    bottom,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Pure placement & clearance solver for `.combat-hud-log` against `#bench-tour-bar`:
 * - When `hudLogRect` has `width === 0` (first layout frame / headless DOM), falls back
 *   to the default right-anchored horizontal span `[stageW - 360, stageW - 12]` so the
 *   very first roll on `?bench=` shifts below `BenchTourBar` immediately.
 * - When `BenchTourBar` is visible and horizontally overlaps `.combat-hud-log`, offsets
 *   un-dragged `.combat-hud-log` to `Math.max(72, Math.ceil(benchBottomLocal + 10))`.
 * - When `BenchTourBar` is absent/hidden, restores `72px` default top offset (unless
 *   manually dragged elsewhere).
 */
export function resolveCombatHudLogPlacement(
  input: CombatHudLogPlacementInput
): CombatHudLogPlacementResult {
  const defaultTop = input.defaultTopPx ?? DEFAULT_COMBAT_HUD_LOG_TOP_PX;
  const gapPx = input.benchGapPx ?? COMBAT_HUD_LOG_BENCH_GAP_PX;
  const edgePad = input.edgePadPx ?? COMBAT_HUD_LOG_EDGE_PAD_PX;
  const stageW = Math.max(1, input.stageRect.width || 1000);
  const stageH = Math.max(1, input.stageRect.height || 700);

  const rawLogW = input.hudLogRect?.width ?? 0;
  const rawLogH = input.hudLogRect?.height ?? 0;
  const hasMeasuredLogW = Number.isFinite(rawLogW) && rawLogW > 2;
  const logW = hasMeasuredLogW
    ? Math.min(rawLogW, Math.max(40, stageW - edgePad * 2))
    : Math.min(
        DEFAULT_COMBAT_HUD_LOG_FALLBACK_WIDTH_PX,
        Math.max(40, stageW - DEFAULT_COMBAT_HUD_LOG_RIGHT_INSET_PX * 2)
      );
  const logH =
    Number.isFinite(rawLogH) && rawLogH > 2 ? rawLogH : 36;

  // Guard #1: first-roll / zero-width fallback uses default right-anchored span [stageW - 360, stageW - 12]
  let logLeftLocal: number;
  let logRightLocal: number;
  if (input.isCustomPositioned && input.customPos) {
    logLeftLocal = input.customPos.left;
    logRightLocal = input.customPos.left + logW;
  } else if (
    hasMeasuredLogW &&
    typeof input.hudLogRect?.left === "number" &&
    typeof input.hudLogRect?.right === "number"
  ) {
    logLeftLocal = input.hudLogRect.left - input.stageRect.left;
    logRightLocal = input.hudLogRect.right - input.stageRect.left;
  } else {
    logRightLocal = Math.max(
      edgePad + 40,
      stageW - DEFAULT_COMBAT_HUD_LOG_RIGHT_INSET_PX
    );
    logLeftLocal = Math.max(edgePad, stageW - 360);
  }

  const benchLocal = toLocalOverlayBox(input.benchBarRect, input.stageRect);
  const horizontallyOverlapsBench = Boolean(
    benchLocal &&
      benchLocal.left < logRightLocal - 0.5 &&
      benchLocal.right > logLeftLocal + 0.5
  );

  const benchClearTop = benchLocal ? Math.ceil(benchLocal.bottom + gapPx) : 0;
  const maxTop = Math.max(edgePad, stageH - logH - edgePad);

  if (input.isCustomPositioned && input.customPos) {
    const clamped = clampCombatHudLogDragPosition(input.customPos, {
      panelW: logW,
      panelH: logH,
      stageRect: input.stageRect,
      benchBarRect: input.benchBarRect,
      benchGapPx: gapPx,
      edgePadPx: edgePad,
    });
    const minTopForSpan = horizontallyOverlapsBench
      ? Math.max(edgePad, benchClearTop)
      : edgePad;
    return {
      top: clamped.top,
      left: clamped.left,
      minTopPx: Math.min(maxTop, minTopForSpan),
      horizontallyOverlapsBench,
      clearedBenchBar: horizontallyOverlapsBench && clamped.top >= benchClearTop,
    };
  }

  const desiredTop = horizontallyOverlapsBench
    ? Math.max(defaultTop, benchClearTop)
    : defaultTop;
  const finalTop = Math.round(Math.max(edgePad, Math.min(maxTop, desiredTop)));

  return {
    top: finalTop,
    left: null,
    minTopPx: Math.round(
      Math.min(maxTop, horizontallyOverlapsBench ? Math.max(defaultTop, benchClearTop) : defaultTop)
    ),
    horizontallyOverlapsBench,
    clearedBenchBar: horizontallyOverlapsBench && finalTop > defaultTop,
  };
}

export interface CombatHudLogDragClampContext {
  panelW: number;
  panelH: number;
  stageRect: StageRectMeasure;
  benchBarRect?: HudOverlayBoxMeasure | null;
  extraObstacleRects?: ReadonlyArray<HudOverlayBoxMeasure | null | undefined>;
  benchGapPx?: number;
  edgePadPx?: number;
}

/**
 * Clamps manual `.combat-hud-log` drag coordinates strictly inside the visible
 * `#canvas-stage` bounds, keeping its grab header below `TopBar` (`edgePadPx`),
 * below any horizontally overlapping visible `BenchTourBar`, and clear of any
 * extra visible top-left HUD obstacle (such as `#glorious-deeds-overlay`).
 */
export function clampCombatHudLogDragPosition(
  coords: { left: number; top: number },
  ctx: CombatHudLogDragClampContext
): { left: number; top: number } {
  const edgePad = ctx.edgePadPx ?? COMBAT_HUD_LOG_EDGE_PAD_PX;
  const gapPx = ctx.benchGapPx ?? COMBAT_HUD_LOG_BENCH_GAP_PX;
  const stageW = Math.max(1, ctx.stageRect.width || 1000);
  const stageH = Math.max(1, ctx.stageRect.height || 700);
  const panelW = Math.max(40, ctx.panelW || DEFAULT_COMBAT_HUD_LOG_FALLBACK_WIDTH_PX);
  const panelH = Math.max(24, ctx.panelH || 36);

  const maxLeft = Math.max(edgePad, stageW - panelW - edgePad);
  const maxTop = Math.max(edgePad, stageH - panelH - edgePad);

  const clampedLeft = Math.round(
    Math.max(edgePad, Math.min(maxLeft, coords.left))
  );
  let minTop = edgePad;

  const benchLocal = toLocalOverlayBox(ctx.benchBarRect, ctx.stageRect);
  if (
    benchLocal &&
    benchLocal.left < clampedLeft + panelW - 0.5 &&
    benchLocal.right > clampedLeft + 0.5
  ) {
    minTop = Math.max(minTop, Math.ceil(benchLocal.bottom + gapPx));
  }

  let effectiveMinTop = Math.min(maxTop, minTop);
  let clampedTop = Math.round(
    Math.max(effectiveMinTop, Math.min(maxTop, coords.top))
  );

  // Avoid overlapping any extra visible HUD obstacle (e.g. top-left Glorious Deeds overlay)
  if (ctx.extraObstacleRects && ctx.extraObstacleRects.length > 0) {
    for (const rawObs of ctx.extraObstacleRects) {
      const obs = toLocalOverlayBox(rawObs, ctx.stageRect);
      if (!obs) continue;
      const overlapsH =
        obs.left < clampedLeft + panelW - 0.5 &&
        obs.right > clampedLeft + 0.5;
      const overlapsV =
        obs.top < clampedTop + panelH - 0.5 &&
        obs.bottom > clampedTop + 0.5;
      if (overlapsH && overlapsV) {
        const pushBelow = Math.min(maxTop, Math.ceil(obs.bottom + 8));
        const pushRight = Math.min(maxLeft, Math.ceil(obs.right + 8));
        const distBelow = Math.abs(pushBelow - clampedTop);
        const distRight = Math.abs(pushRight - clampedLeft);
        if (pushRight + panelW <= stageW - edgePad && distRight <= distBelow) {
          return { left: pushRight, top: clampedTop };
        }
        effectiveMinTop = Math.max(effectiveMinTop, pushBelow);
        clampedTop = Math.max(effectiveMinTop, clampedTop);
      }
    }
  }

  return {
    left: clampedLeft,
    top: clampedTop,
  };
}

export const DEFAULT_GLORIOUS_DEEDS_LEFT_PX = 12;
export const DEFAULT_GLORIOUS_DEEDS_TOP_PX = 12;
export const GLORIOUS_DEEDS_BENCH_GAP_PX = 8;
export const DEFAULT_GLORIOUS_DEEDS_EXPANDED_WIDTH_PX = 296;
export const DEFAULT_GLORIOUS_DEEDS_COLLAPSED_WIDTH_PX = 204;

/**
 * Pure top-offset solver for the floating top-left `#glorious-deeds-overlay`:
 * - Defaults to `12px` top offset (`left: 12px`).
 * - Whenever `BenchTourBar` is visible and its horizontal span overlaps
 *   `[leftPx, leftPx + overlayWidth]`, shifts cleanly below it to `benchBottomLocal + 8px`.
 */
export function resolveGloriousDeedsOverlayTopPx(input: {
  stageRect: StageRectMeasure;
  benchBarRect?: HudOverlayBoxMeasure | null;
  overlayWidthPx?: number;
  collapsed?: boolean;
  leftPx?: number;
  defaultTopPx?: number;
  benchGapPx?: number;
}): { top: number; clearedBenchBar: boolean; horizontallyOverlapsBench: boolean } {
  const leftPx = input.leftPx ?? DEFAULT_GLORIOUS_DEEDS_LEFT_PX;
  const defaultTop = input.defaultTopPx ?? DEFAULT_GLORIOUS_DEEDS_TOP_PX;
  const gapPx = input.benchGapPx ?? GLORIOUS_DEEDS_BENCH_GAP_PX;
  const fallbackW = input.collapsed
    ? DEFAULT_GLORIOUS_DEEDS_COLLAPSED_WIDTH_PX
    : DEFAULT_GLORIOUS_DEEDS_EXPANDED_WIDTH_PX;
  const overlayW =
    typeof input.overlayWidthPx === "number" && input.overlayWidthPx > 2
      ? input.overlayWidthPx
      : fallbackW;

  const benchLocal = toLocalOverlayBox(input.benchBarRect, input.stageRect);
  const horizontallyOverlapsBench = Boolean(
    benchLocal &&
      benchLocal.left < leftPx + overlayW - 0.5 &&
      benchLocal.right > leftPx + 0.5
  );
  if (!horizontallyOverlapsBench || !benchLocal) {
    return {
      top: defaultTop,
      clearedBenchBar: false,
      horizontallyOverlapsBench: false,
    };
  }
  const shifted = Math.max(defaultTop, Math.ceil(benchLocal.bottom + gapPx));
  return {
    top: shifted,
    clearedBenchBar: shifted > defaultTop,
    horizontallyOverlapsBench: true,
  };
}

/**
 * Reads the live visible `#glorious-deeds-overlay` rect inside `container` (or `document`),
 * safely returning `null` when hidden, unmounted, or in headless Node.
 */
export function measureVisibleGloriousDeedsOverlayRect(
  container?: HTMLElement | null
): HudOverlayBoxMeasure | null {
  const root: { querySelector?: <T extends Element>(s: string) => T | null } | null =
    container ?? (typeof document !== "undefined" ? document : null);
  if (!root || typeof root.querySelector !== "function") return null;
  const el = root.querySelector<HTMLElement>("#glorious-deeds-overlay");
  if (!el || el.classList?.contains("hidden")) return null;
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
    } catch {
      // Ignore headless stubs
    }
  }
  if (typeof el.getBoundingClientRect !== "function") return null;
  const r = el.getBoundingClientRect();
  if (!r || !(r.width > 2 && r.height > 2)) return null;
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

/**
 * Reads the live visible `#bench-tour-bar` / `.bench-tour-bar` rect inside `container`
 * (or `document`), safely returning `null` when hidden, unmounted, or in headless Node.
 */
export function measureVisibleBenchTourBarRect(
  container?: HTMLElement | null
): HudOverlayBoxMeasure | null {
  const root: { querySelector?: <T extends Element>(s: string) => T | null } | null =
    container ?? (typeof document !== "undefined" ? document : null);
  if (!root || typeof root.querySelector !== "function") return null;
  const el =
    root.querySelector<HTMLElement>("#bench-tour-bar") ??
    root.querySelector<HTMLElement>(".bench-tour-bar");
  if (!el || el.classList?.contains("hidden")) return null;
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
    } catch {
      // Ignore headless stubs
    }
  }
  if (typeof el.getBoundingClientRect !== "function") return null;
  const r = el.getBoundingClientRect();
  if (!r || !(r.width > 2 && r.height > 2)) return null;
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

/* ============================================================================
 * M7F.5c — Right-Docked `#xcom-hover-card` Placement Below Top-Right HUD Pills
 * ========================================================================== */

export const DEFAULT_XCOM_DOCK_RIGHT_PX = 12;
export const DEFAULT_XCOM_DOCK_TOP_PX = 12;
export const XCOM_DOCK_STACK_GAP_PX = 8;
export const DEFAULT_XCOM_DOCK_WIDTH_PX = 356;

/**
 * Reads the live visible `#combat-hud-log` / `.combat-hud-log` rect inside `container`
 * (or `document`), safely returning `null` when hidden, unmounted, or in headless Node.
 */
export function measureVisibleCombatHudLogRect(
  container?: HTMLElement | null
): HudOverlayBoxMeasure | null {
  const root: { querySelector?: <T extends Element>(s: string) => T | null } | null =
    container ?? (typeof document !== "undefined" ? document : null);
  if (!root || typeof root.querySelector !== "function") return null;
  const el =
    root.querySelector<HTMLElement>("#combat-hud-log") ??
    root.querySelector<HTMLElement>(".combat-hud-log");
  if (!el || el.classList?.contains("hidden")) return null;
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return null;
    } catch {
      // Ignore headless stubs
    }
  }
  if (typeof el.getBoundingClientRect !== "function") return null;
  const r = el.getBoundingClientRect();
  if (!r || !(r.width > 2 && r.height > 2)) return null;
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

export interface RightDockedXcomPlacementInput {
  stageRect: StageRectMeasure;
  benchBarRect?: HudOverlayBoxMeasure | null;
  combatHudLogRect?: HudOverlayBoxMeasure | null;
  bottomClearancePx?: number;
  cardWidthPx?: number;
  rightInsetPx?: number;
  defaultTopPx?: number;
  stackGapPx?: number;
}

export interface RightDockedXcomPlacementResult {
  rightPx: number;
  topPx: number;
  maxHeightPx: number;
  stackedBelowBench: boolean;
  stackedBelowCombatLog: boolean;
}

/**
 * Pure right-edge dock solver for `#xcom-hover-card` (`right: 12px`, `left: auto`):
 * stacks `8px` below whichever top-right HUD pills (`BenchTourBar` and/or `.combat-hud-log`)
 * are currently visible and horizontally overlap the right-docked card column, bounded cleanly
 * above `--bottom-hud-clearance`.
 */
export function resolveRightDockedXcomCardPlacement(
  input: RightDockedXcomPlacementInput
): RightDockedXcomPlacementResult {
  const rightPx = input.rightInsetPx ?? DEFAULT_XCOM_DOCK_RIGHT_PX;
  const defaultTop = input.defaultTopPx ?? DEFAULT_XCOM_DOCK_TOP_PX;
  const gapPx = input.stackGapPx ?? XCOM_DOCK_STACK_GAP_PX;
  const stageW = Math.max(1, input.stageRect.width || 1000);
  const stageH = Math.max(1, input.stageRect.height || 700);
  const cardW =
    typeof input.cardWidthPx === "number" &&
    Number.isFinite(input.cardWidthPx) &&
    input.cardWidthPx > 20 &&
    input.cardWidthPx < stageW - 1
      ? input.cardWidthPx
      : Math.min(DEFAULT_XCOM_DOCK_WIDTH_PX, Math.max(180, stageW - rightPx * 2));

  const cardRightLocal = stageW - rightPx;
  const cardLeftLocal = Math.max(0, cardRightLocal - cardW);

  let topPx = defaultTop;
  let stackedBelowBench = false;
  let stackedBelowCombatLog = false;

  const benchLocal = toLocalOverlayBox(input.benchBarRect, input.stageRect);
  if (
    benchLocal &&
    benchLocal.left < cardRightLocal - 0.5 &&
    benchLocal.right > cardLeftLocal + 0.5 &&
    benchLocal.top < stageH * 0.55
  ) {
    const nextTop = Math.ceil(benchLocal.bottom + gapPx);
    if (nextTop > topPx) {
      topPx = nextTop;
      stackedBelowBench = true;
    }
  }

  const hudLogLocal = toLocalOverlayBox(
    input.combatHudLogRect,
    input.stageRect
  );
  if (
    hudLogLocal &&
    hudLogLocal.left < cardRightLocal - 0.5 &&
    hudLogLocal.right > cardLeftLocal + 0.5 &&
    hudLogLocal.top < stageH * 0.72
  ) {
    const nextTop = Math.ceil(hudLogLocal.bottom + gapPx);
    if (nextTop > topPx) {
      topPx = nextTop;
      stackedBelowCombatLog = true;
    }
  }

  const bottomClearance = Math.max(
    DEFAULT_BOTTOM_HUD_CLEARANCE_PX,
    Math.round(input.bottomClearancePx ?? DEFAULT_BOTTOM_HUD_CLEARANCE_PX)
  );
  const maxTop = Math.max(defaultTop, stageH - bottomClearance - 96);
  const clampedTop = Math.round(Math.min(topPx, maxTop));
  const maxHeightPx = Math.max(
    96,
    Math.floor(stageH - clampedTop - bottomClearance - gapPx)
  );

  return {
    rightPx,
    topPx: clampedTop,
    maxHeightPx,
    stackedBelowBench,
    stackedBelowCombatLog,
  };
}
