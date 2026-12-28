export type ToastTone = "info" | "success" | "warn" | "error";

export const TOAST_RESOLUTION_DURATION_MS = 10_000;
export const TOAST_UI_TOGGLE_DURATION_MS = 3400;
export const TOAST_HOVER_RESUME_MIN_MS = 2500;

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

  const item = document.createElement("div");
  item.className = `toast-item toast toast-${tone}`;
  item.setAttribute("role", "status");
  item.setAttribute("data-toast-duration-ms", String(durationMs));
  item.setAttribute("title", "Hover to pause • Click to dismiss");
  item.textContent = input.message;
  input.container.appendChild(item);

  let remainingMs = durationMs;
  let startedAt = now();
  let paused = false;
  let dismissed = false;
  let dismissTimer: unknown = null;
  let removeTimer: unknown = null;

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

  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    paused = false;
    clearTimers();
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
