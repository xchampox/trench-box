/**
 * Zero-MatchState FX playback speed & Sparring Bot beat pacing controller (`M7F.1`).
 * Persists explicit user choice in `localStorage` under `trench_box_fx_speed_v1`.
 * Strictly zero faction, item, spell, ability, status, or scenario IDs.
 */

export type FxSpeedMode = "1x" | "2x" | "instant";

export type BotBeatKind = "activate_or_phase" | "move" | "combat_or_action";

export const BOT_BEAT_DELAYS_1X_MS: Readonly<Record<BotBeatKind, number>> = {
  activate_or_phase: 440,
  move: 740,
  combat_or_action: 960,
};

export const FX_SPEED_STORAGE_KEY = "trench_box_fx_speed_v1";

export const FX_SPEED_CYCLE_ORDER: readonly FxSpeedMode[] = [
  "1x",
  "2x",
  "instant",
];

export interface FxSpeedEnvironment {
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  hasWindow?: boolean;
  hasRequestAnimationFrame?: boolean;
  userAgent?: string;
  prefersReducedMotion?: boolean;
}

export type FxSpeedListener = (mode: FxSpeedMode) => void;

export function isValidFxSpeedMode(raw: unknown): raw is FxSpeedMode {
  return raw === "1x" || raw === "2x" || raw === "instant";
}

function resolveDefaultStorage(): Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      const ls = (globalThis as { localStorage?: Storage }).localStorage;
      if (ls && typeof ls.getItem === "function") return ls;
    }
  } catch {
    // Restricted storage contexts (e.g. sandboxed iframe / private mode)
  }
  return null;
}

function detectPrefersReducedMotion(): boolean {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function"
    ) {
      return Boolean(
        window.matchMedia("(prefers-reduced-motion: reduce)")?.matches
      );
    }
  } catch {
    // Ignore matchMedia errors in headless environments
  }
  return false;
}

function detectHeadlessNonInteractive(env?: FxSpeedEnvironment): boolean {
  const hasWindow =
    env?.hasWindow !== undefined ? env.hasWindow : typeof window !== "undefined";
  if (!hasWindow) return true;

  const hasRaf =
    env?.hasRequestAnimationFrame !== undefined
      ? env.hasRequestAnimationFrame
      : typeof window !== "undefined" &&
        typeof window.requestAnimationFrame === "function";
  if (!hasRaf) return true;

  const ua =
    env?.userAgent !== undefined
      ? env.userAgent
      : typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
      ? navigator.userAgent
      : "";
  if (/\b(?:Node\.js|jsdom)\b/i.test(ua)) {
    return true;
  }

  return false;
}

export function resolveDefaultFxSpeedMode(
  env?: FxSpeedEnvironment
): FxSpeedMode {
  const storage =
    env && "storage" in env ? env.storage ?? null : resolveDefaultStorage();
  if (storage) {
    try {
      const saved = storage.getItem(FX_SPEED_STORAGE_KEY);
      if (isValidFxSpeedMode(saved)) {
        return saved;
      }
    } catch {
      // Ignore storage read errors
    }
  }

  if (detectHeadlessNonInteractive(env)) {
    return "instant";
  }

  const reducedMotion =
    env?.prefersReducedMotion !== undefined
      ? env.prefersReducedMotion
      : detectPrefersReducedMotion();
  if (reducedMotion) {
    return "instant";
  }

  return "1x";
}

export function getFxDurationMultiplierForMode(mode: FxSpeedMode): number {
  switch (mode) {
    case "1x":
      return 1.0;
    case "2x":
      return 0.5;
    case "instant":
      return 0;
  }
}

export function getBotBeatDelayMsForMode(
  mode: FxSpeedMode,
  beatKind: BotBeatKind = "activate_or_phase"
): number {
  const base = BOT_BEAT_DELAYS_1X_MS[beatKind] ?? BOT_BEAT_DELAYS_1X_MS.activate_or_phase;
  switch (mode) {
    case "1x":
      return base;
    case "2x":
      return Math.round(base * 0.5);
    case "instant":
      return 0;
  }
}

export function getNextFxSpeedMode(mode: FxSpeedMode): FxSpeedMode {
  const idx = FX_SPEED_CYCLE_ORDER.indexOf(mode);
  return FX_SPEED_CYCLE_ORDER[(idx + 1) % FX_SPEED_CYCLE_ORDER.length];
}

export function formatFxSpeedButtonLabel(mode: FxSpeedMode): string {
  switch (mode) {
    case "1x":
      return "⚡ 1×";
    case "2x":
      return "⚡ 2×";
    case "instant":
      return "⚡ Instant";
  }
}

export function formatFxSpeedTooltip(mode: FxSpeedMode): string {
  const detail =
    mode === "1x"
      ? "1× saccade-safe FX & action-weighted Sparring Bot beats (440/740/960ms)"
      : mode === "2x"
      ? "2× brisk FX & action-weighted Sparring Bot beats (220/370/480ms)"
      : "Instant (0ms) — skips motion FX & Sparring Bot beat pauses";
  return `Tactical FX & Sparring Bot Speed (${detail}) — Click to cycle 1× → 2× → Instant`;
}

export interface FxSpeedController {
  getMode(): FxSpeedMode;
  getEffectiveMode(): FxSpeedMode;
  getTransientOverride(): FxSpeedMode | null;
  setTransientOverride(mode: FxSpeedMode | null): FxSpeedMode | null;
  withTransientOverride<T>(mode: FxSpeedMode, fn: () => T): T;
  setMode(mode: FxSpeedMode, opts?: { persist?: boolean }): FxSpeedMode;
  cycleMode(): FxSpeedMode;
  getDurationMultiplier(): number;
  getBotBeatDelayMs(beatKind?: BotBeatKind): number;
  subscribe(listener: FxSpeedListener): () => void;
  reset(env?: FxSpeedEnvironment): FxSpeedMode;
}

export function createFxSpeedController(
  initialEnv?: FxSpeedEnvironment
): FxSpeedController {
  let envRef: FxSpeedEnvironment | undefined = initialEnv;
  let currentMode: FxSpeedMode = resolveDefaultFxSpeedMode(envRef);
  let transientOverride: FxSpeedMode | null = null;
  const listeners = new Set<FxSpeedListener>();

  const persistMode = (mode: FxSpeedMode): void => {
    const storage =
      envRef && "storage" in envRef
        ? envRef.storage ?? null
        : resolveDefaultStorage();
    if (!storage) return;
    try {
      storage.setItem(FX_SPEED_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write errors
    }
  };

  const notify = (mode: FxSpeedMode): void => {
    for (const listener of listeners) {
      listener(mode);
    }
  };

  return {
    getMode(): FxSpeedMode {
      return currentMode;
    },
    getEffectiveMode(): FxSpeedMode {
      return transientOverride ?? currentMode;
    },
    getTransientOverride(): FxSpeedMode | null {
      return transientOverride;
    },
    setTransientOverride(mode: FxSpeedMode | null): FxSpeedMode | null {
      transientOverride =
        mode !== null && isValidFxSpeedMode(mode) ? mode : null;
      return transientOverride;
    },
    withTransientOverride<T>(mode: FxSpeedMode, fn: () => T): T {
      const prev = transientOverride;
      transientOverride = isValidFxSpeedMode(mode) ? mode : null;
      try {
        return fn();
      } finally {
        transientOverride = prev;
      }
    },
    setMode(mode: FxSpeedMode, opts?: { persist?: boolean }): FxSpeedMode {
      const clean: FxSpeedMode = isValidFxSpeedMode(mode) ? mode : "1x";
      const changed = clean !== currentMode;
      currentMode = clean;
      if (opts?.persist !== false) {
        persistMode(clean);
      }
      if (changed) {
        notify(clean);
      }
      return currentMode;
    },
    cycleMode(): FxSpeedMode {
      return this.setMode(getNextFxSpeedMode(currentMode), { persist: true });
    },
    getDurationMultiplier(): number {
      return getFxDurationMultiplierForMode(transientOverride ?? currentMode);
    },
    getBotBeatDelayMs(beatKind?: BotBeatKind): number {
      return getBotBeatDelayMsForMode(transientOverride ?? currentMode, beatKind);
    },
    subscribe(listener: FxSpeedListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset(nextEnv?: FxSpeedEnvironment): FxSpeedMode {
      envRef = nextEnv;
      transientOverride = null;
      const next = resolveDefaultFxSpeedMode(envRef);
      const changed = next !== currentMode;
      currentMode = next;
      if (changed) {
        notify(next);
      }
      return currentMode;
    },
  };
}

const defaultFxSpeedController = createFxSpeedController();

export function getFxSpeedMode(): FxSpeedMode {
  return defaultFxSpeedController.getMode();
}

export function getEffectiveFxSpeedMode(): FxSpeedMode {
  return defaultFxSpeedController.getEffectiveMode();
}

export function getTransientFxSpeedOverride(): FxSpeedMode | null {
  return defaultFxSpeedController.getTransientOverride();
}

export function setTransientFxSpeedOverride(
  mode: FxSpeedMode | null
): FxSpeedMode | null {
  return defaultFxSpeedController.setTransientOverride(mode);
}

export function withTransientFxSpeedOverride<T>(
  mode: FxSpeedMode,
  fn: () => T
): T {
  return defaultFxSpeedController.withTransientOverride(mode, fn);
}

export function setFxSpeedMode(
  mode: FxSpeedMode,
  opts?: { persist?: boolean }
): FxSpeedMode {
  return defaultFxSpeedController.setMode(mode, opts);
}

export function cycleFxSpeedMode(): FxSpeedMode {
  return defaultFxSpeedController.cycleMode();
}

export function getFxDurationMultiplier(): number {
  return defaultFxSpeedController.getDurationMultiplier();
}

export function getBotBeatDelayMs(beatKind?: BotBeatKind): number {
  return defaultFxSpeedController.getBotBeatDelayMs(beatKind);
}

export function subscribeFxSpeed(listener: FxSpeedListener): () => void {
  return defaultFxSpeedController.subscribe(listener);
}

export function resetFxSpeedController(env?: FxSpeedEnvironment): FxSpeedMode {
  return defaultFxSpeedController.reset(env);
}
