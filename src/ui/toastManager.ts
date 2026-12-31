import {
  DEFAULT_BOTTOM_HUD_CLEARANCE_PX,
  measureVisiblePieceInspector3DRect,
  resolveToastContainerPlacement,
  type ToastContainerPlacementResult,
} from "./bottomHudClearance";

export type ToastTone = "info" | "success" | "warn" | "error";

export const TOAST_RESOLUTION_DURATION_MS = 10_000;
export const TOAST_UI_TOGGLE_DURATION_MS = 3400;
export const TOAST_HOVER_RESUME_MIN_MS = 2500;
export const MAX_VISIBLE_TOASTS = 3;
export const MAX_VISIBLE_BOT_TOASTS = MAX_VISIBLE_TOASTS;

export function isBotToastMessage(message?: string): boolean {
  if (!message) return false;
  return /^\s*🤖/.test(message) || /\bSparring Bot\b/i.test(message);
}

interface TrackedToastEntry {
  element: HTMLDivElement;
  isPaused: () => boolean;
  isDismissed: () => boolean;
  evictImmediately: () => void;
}

const activeToastsByContainer = new WeakMap<
  HTMLElement,
  TrackedToastEntry[]
>();

/**
 * Immediately clears and cancels timers for all active toasts mounted in `container`.
 * Used on `BenchTourController` station transitions (`Next`, `Prev`, `↺ Retry`, `Restart`,
 * and initial bench load) so stale toasts never carry over between stations.
 */
export function clearAllToasts(container: HTMLElement): number {
  const tracked = activeToastsByContainer.get(container);
  let cleared = 0;
  if (tracked && tracked.length > 0) {
    const snapshot = tracked.slice();
    tracked.length = 0;
    for (const entry of snapshot) {
      if (!entry.isDismissed()) {
        cleared += 1;
      }
      entry.evictImmediately();
    }
  }
  // Also prune any untracked stray `.toast-item` DOM nodes if present
  if (typeof container.querySelectorAll === "function") {
    const stray = Array.from(container.querySelectorAll<HTMLElement>(".toast-item"));
    for (const el of stray) {
      el.remove();
      cleared += 1;
    }
  }
  return cleared;
}

/**
 * Classifies whether a toast message represents a combat, roll, stunt, dash,
 * morale, special-action, or post-roll branch choice outcome that deserves
 * the full `10_000ms` (`10s`) reading window.
 */
export function isResolutionOutcomeToastMessage(message?: string): boolean {
  if (!message) return false;
  return (
    /[🎲⚔★💨⚡🤖↩🩸☣✦🛡🔥]/u.test(message) ||
    /\b(?:D6|D3|Hit|Miss|Crit|Critical|Fumble|Down|Out of Action|OoA|Injury|Dash|Morale|Shaken|Climb|Jump|Fall|Retreat|Scatter|ACTION|Blessed Millstone|Knightly Code|Parasite Host|Viscera Cannon|Self Sacrifice|Ammunition Sacrament|Gift of the Sacrament|School of Medicine|Treat|Ilm al-M|Arise|Stand Up|Stood up|Removed|Blood|Infection|Blessing|Sin|Dropped|Kept|Applied|Chthonic Vessel|Purifying Rite|Blood Frenzy|Holy Diesel|Free Strike)\b/i.test(
      message
    ) ||
    /→/.test(message)
  );
}

/**
 * Toast dwell durations:
 * - Normal failed roll (`"warn"`, orange), Risky failed roll / error (`"error"`, crimson),
 *   and all combat/roll/stunt/dash/morale/special-action/post-roll-choice outcomes: `10_000ms` (`10s`).
 * - Brief non-roll UI toggle confirmations (`"info"` / `"success"`): `3400ms`.
 */
export function getToastDurationMs(
  tone: ToastTone,
  message?: string,
  opts?: { isResolution?: boolean }
): number {
  if (opts?.isResolution) return TOAST_RESOLUTION_DURATION_MS;
  if (tone === "warn" || tone === "error") return TOAST_RESOLUTION_DURATION_MS;
  if (isResolutionOutcomeToastMessage(message)) {
    return TOAST_RESOLUTION_DURATION_MS;
  }
  return TOAST_UI_TOGGLE_DURATION_MS;
}

/**
 * Synchronizes `#toast-container` horizontal/vertical offset so bottom-left roll toasts
 * shift cleanly clear of an open `#piece-inspector-3d` (never covering its `↺ Reset` controls).
 */
export function syncToastContainerPlacement(
  toastContainerEl: HTMLElement,
  stageEl?: HTMLElement | null
): ToastContainerPlacementResult | null {
  const stage = stageEl ?? toastContainerEl.parentElement;
  if (!stage || typeof stage.getBoundingClientRect !== "function") {
    return null;
  }
  const sr = stage.getBoundingClientRect();
  if (!sr || !(sr.width > 20 && sr.height > 20)) return null;

  const rawClearance =
    typeof stage.style?.getPropertyValue === "function"
      ? stage.style.getPropertyValue("--bottom-hud-clearance")
      : "";
  const parsedClearance = Number.parseFloat(rawClearance);
  const bottomClearancePx =
    Number.isFinite(parsedClearance) && parsedClearance > 0
      ? parsedClearance
      : DEFAULT_BOTTOM_HUD_CLEARANCE_PX;

  const inspRect = measureVisiblePieceInspector3DRect(stage);
  const placed = resolveToastContainerPlacement({
    stageRect: {
      left: sr.left,
      top: sr.top,
      width: sr.width,
      height: sr.height,
    },
    bottomClearancePx,
    pieceInspectorRect: inspRect,
  });

  if (toastContainerEl.style) {
    toastContainerEl.style.left = `${placed.leftPx}px`;
    toastContainerEl.style.bottom = placed.avoidedInspector
      ? `${placed.bottomPx}px`
      : "";
  }
  return placed;
}

export interface ManagedToastHandle {
  element: HTMLDivElement;
  durationMs: number;
  isPaused: () => boolean;
  isDismissed: () => boolean;
  dismiss: () => void;
}

/**
 * Mounts a hover-pausable, click-to-dismiss toast notification inside `container`.
 * - `mouseenter` pauses the dismiss countdown and preserves remaining dwell time.
 * - `mouseleave` resumes with `Math.max(2500, remainingMs)` grace window.
 * - `click` dismisses immediately without leaking pointer events to the canvas.
 */
export function mountHoverSafeToast(input: {
  container: HTMLElement;
  message: string;
  tone?: ToastTone;
  durationMs?: number;
  isResolution?: boolean;
  fadeMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): ManagedToastHandle {
  const tone: ToastTone = input.tone ?? "info";
  const durationMs =
    input.durationMs ??
    getToastDurationMs(tone, input.message, {
      isResolution: input.isResolution,
    });
  const fadeMs = input.fadeMs ?? 240;
  const now = input.now ?? (() => Date.now());
  const setTimer =
    input.setTimer ??
    ((fn: () => void, ms: number) =>
      typeof window !== "undefined"
        ? window.setTimeout(fn, ms)
        : setTimeout(fn, ms));
  const clearTimer =
    input.clearTimer ??
    ((handle: unknown) => {
      if (handle === null || handle === undefined) return;
      if (typeof window !== "undefined") {
        window.clearTimeout(handle as number);
      } else {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      }
    });

  const isBotToast = isBotToastMessage(input.message);
  let tracked = activeToastsByContainer.get(input.container);
  if (!tracked) {
    tracked = [];
    activeToastsByContainer.set(input.container, tracked);
  }
  // Prune already-dismissed entries first
  for (let i = tracked.length - 1; i >= 0; i--) {
    if (tracked[i].isDismissed()) {
      tracked.splice(i, 1);
    }
  }
  // Enforce global `MAX_VISIBLE_TOASTS = 3` cap across all toasts (human, Space, and Bot):
  // evict the oldest non-hovered toast cleanly so toasts never build a tall left-edge column.
  while (tracked.length >= MAX_VISIBLE_TOASTS) {
    const oldestNonHoveredIdx = tracked.findIndex((entry) => !entry.isPaused());
    if (oldestNonHoveredIdx < 0) break;
    const [evicted] = tracked.splice(oldestNonHoveredIdx, 1);
    evicted.evictImmediately();
  }

  const item = document.createElement("div");
  item.className = `toast-item toast toast-${tone}`;
  item.setAttribute("role", "status");
  item.setAttribute("data-toast-duration-ms", String(durationMs));
  if (isBotToast) {
    item.setAttribute("data-toast-bot", "true");
  }
  item.setAttribute("title", "Hover to pause • Click to dismiss");
  item.textContent = input.message;
  input.container.appendChild(item);
  syncToastContainerPlacement(input.container);

  let remainingMs = durationMs;
  let startedAt = now();
  let paused = false;
  let dismissed = false;
  let dismissTimer: unknown = null;
  let removeTimer: unknown = null;

  const removeFromTracker = (): void => {
    const list = activeToastsByContainer.get(input.container);
    if (!list) return;
    const idx = list.findIndex((entry) => entry.element === item);
    if (idx >= 0) list.splice(idx, 1);
  };

  const clearTimers = (): void => {
    if (dismissTimer !== null) {
      clearTimer(dismissTimer);
      dismissTimer = null;
    }
    if (removeTimer !== null) {
      clearTimer(removeTimer);
      removeTimer = null;
    }
  };

  const evictImmediately = (): void => {
    if (dismissed) return;
    dismissed = true;
    paused = false;
    clearTimers();
    removeFromTracker();
    item.classList.remove("is-paused");
    item.remove();
  };

  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    paused = false;
    clearTimers();
    removeFromTracker();
    item.classList.remove("is-paused");
    item.classList.add("toast-fade");
    if (fadeMs <= 0) {
      item.remove();
    } else {
      removeTimer = setTimer(() => {
        removeTimer = null;
        item.remove();
      }, fadeMs);
    }
  };

  tracked.push({
    element: item,
    isPaused: () => paused,
    isDismissed: () => dismissed,
    evictImmediately,
  });

  const schedule = (ms: number): void => {
    if (dismissed) return;
    if (dismissTimer !== null) {
      clearTimer(dismissTimer);
      dismissTimer = null;
    }
    startedAt = now();
    dismissTimer = setTimer(() => {
      dismissTimer = null;
      dismiss();
    }, ms);
  };

  item.addEventListener("mouseenter", () => {
    if (dismissed || paused) return;
    paused = true;
    if (dismissTimer !== null) {
      clearTimer(dismissTimer);
      dismissTimer = null;
    }
    const elapsed = Math.max(0, now() - startedAt);
    remainingMs = Math.max(0, remainingMs - elapsed);
    item.classList.add("is-paused");
  });

  item.addEventListener("mouseleave", () => {
    if (dismissed || !paused) return;
    paused = false;
    item.classList.remove("is-paused");
    const resumeMs = Math.max(TOAST_HOVER_RESUME_MIN_MS, remainingMs);
    remainingMs = resumeMs;
    schedule(resumeMs);
  });

  item.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
  });

  item.addEventListener("click", (e) => {
    e.stopPropagation();
    dismiss();
  });

  schedule(durationMs);

  return {
    element: item,
    durationMs,
    isPaused: () => paused,
    isDismissed: () => dismissed,
    dismiss,
  };
}
