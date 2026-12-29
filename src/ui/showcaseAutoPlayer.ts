/**
 * Zero-`MatchState` Hands-Free Tactical Showcase Auto-Player & `🎥 Clean HUD` Mode (`M7F.5b`).
 *
 * Strictly transient UI controller (`generationId`-guarded timers, `0` `MatchState` fields)
 * driving `BenchTourController` across single-step, multi-stage (`combat_scatter` Stage A → B,
 * Step 2 / Step 3 choices, stunt prompts), and 2-part `followUp` stations in an endless loop.
 *
 * Also manages `body.is-showcase-clean-hud` full-viewport recording mode and the compact,
 * minimizable bottom-right `#showcase-attract-pill` (`👁` 28px corner dot, restorable via `Esc`).
 */

import type { BenchTourController, BenchTourSnapshot } from "./benchTourBar";
import {
  getFxSpeedMode,
  setTransientFxSpeedOverride,
} from "./fxSpeed";

export const SHOWCASE_AUTO_TIMINGS_MS = {
  stationEntryHoldMs: 1000,
  scatterStageBSettleMs: 250,
  pendingReactionSettleMs: 750,
  followUpPart2SettleMs: 950,
  followUpBreatheMs: 350,
  postResolveAftermathHoldMs: 1250,
  animationPollIntervalMs: 120,
  animationWaitMaxGuardMs: 2400,
} as const;

export interface ShowcaseAutoPlayerStatus {
  isPlaying: boolean;
  cleanHud: boolean;
  pillMinimized: boolean;
  stepIndex: number;
  totalSteps: number;
  stepTitle: string;
}

export interface ShowcaseAutoPlayerOptions {
  benchTourController: BenchTourController;
  stageContainer?: HTMLElement | null;
  /** Optional live check for active primary canvas animations (excludes lingering ground_decal fade tails). */
  hasActiveAnimations?: () => boolean;
  onLayoutResize?: () => void;
  onPlayNow?: () => void;
  onStatusChanged?: (status: ShowcaseAutoPlayerStatus) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Returns `true` when `?showcase=1` (or `?showcase=true`) is present in the URL query string.
 * Bare `/` always returns `false` so default blank sandbox boot stays untouched.
 */
export function shouldAutoLaunchShowcaseFromUrl(search?: string): boolean {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== "undefined" && window.location
      ? window.location.search
      : "";
  if (!rawSearch) return false;
  const params = new URLSearchParams(rawSearch);
  const val = params.get("showcase")?.trim().toLowerCase();
  return val === "1" || val === "true";
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class ShowcaseAutoPlayer {
  private readonly controller: BenchTourController;
  private readonly hasActiveAnimationsFn?: () => boolean;
  private readonly onLayoutResize?: () => void;
  private readonly onPlayNow?: () => void;
  private readonly onStatusChanged?: (status: ShowcaseAutoPlayerStatus) => void;
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (handle: unknown) => void;
  private pillEl: HTMLDivElement | null = null;

  private generationId = 0;
  private activeTimer: unknown = null;
  private playing = false;
  private cleanHud = false;
  private pillMinimized = false;
  private didSetTransientSpeedOverride = false;
  private isDrivingController = false;

  constructor(opts: ShowcaseAutoPlayerOptions) {
    this.controller = opts.benchTourController;
    this.hasActiveAnimationsFn = opts.hasActiveAnimations;
    this.onLayoutResize = opts.onLayoutResize;
    this.onPlayNow = opts.onPlayNow;
    this.onStatusChanged = opts.onStatusChanged;
    this.setTimerFn =
      opts.setTimer ??
      ((fn, ms) =>
        typeof window !== "undefined" && typeof window.setTimeout === "function"
          ? window.setTimeout(fn, ms)
          : setTimeout(fn, ms));
    this.clearTimerFn =
      opts.clearTimer ??
      ((handle) => {
        if (handle === null || handle === undefined) return;
        if (
          typeof window !== "undefined" &&
          typeof window.clearTimeout === "function"
        ) {
          window.clearTimeout(handle as number);
        } else {
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        }
      });

    if (opts.stageContainer && typeof document !== "undefined") {
      this.pillEl = document.createElement("div");
      this.pillEl.id = "showcase-attract-pill";
      this.pillEl.className = "showcase-attract-pill hidden";
      this.pillEl.setAttribute("role", "region");
      this.pillEl.setAttribute("aria-label", "Tactical Showcase Controls");
      this.pillEl.addEventListener("pointerdown", (e) => e.stopPropagation());
      this.pillEl.addEventListener("click", (e) => e.stopPropagation());
      opts.stageContainer.appendChild(this.pillEl);
    }
  }

  getPillElement(): HTMLDivElement | null {
    return this.pillEl;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  isCleanHud(): boolean {
    return this.cleanHud;
  }

  isPillMinimized(): boolean {
    return this.pillMinimized;
  }

  isDrivingAction(): boolean {
    return this.isDrivingController;
  }

  getGenerationId(): number {
    return this.generationId;
  }

  getStatus(): ShowcaseAutoPlayerStatus {
    const snap = this.controller.getSnapshot();
    return {
      isPlaying: this.playing,
      cleanHud: this.cleanHud,
      pillMinimized: this.pillMinimized,
      stepIndex: snap.stepIndex,
      totalSteps: snap.totalSteps,
      stepTitle: snap.step?.title ?? "",
    };
  }

  start(opts?: { cleanHud?: boolean }): boolean {
    if (!this.controller.isActive()) return false;
    if (this.controller.isPaused()) {
      this.controller.resumeTour();
    }
    this.clearActiveTimer();
    this.generationId += 1;
    this.playing = true;

    // Force 1x transient speed if global FX speed is "instant" so the loop is always visual
    if (getFxSpeedMode() === "instant") {
      setTransientFxSpeedOverride("1x");
      this.didSetTransientSpeedOverride = true;
    }

    if (opts?.cleanHud !== undefined) {
      this.applyCleanHudState(opts.cleanHud, { skipEmit: true });
    }

    this.emitAndSync();
    this.scheduleNextTick(SHOWCASE_AUTO_TIMINGS_MS.stationEntryHoldMs);
    return true;
  }

  pause(): boolean {
    const wasPlaying = this.playing || this.activeTimer !== null;
    this.clearActiveTimer();
    this.generationId += 1;
    this.playing = false;
    this.restoreTransientSpeedIfOwned();
    if (wasPlaying) {
      this.emitAndSync();
    }
    return wasPlaying;
  }

  togglePlay(): boolean {
    if (this.playing) {
      this.pause();
      return false;
    }
    return this.start();
  }

  /**
   * Called when the user manually presses `Space`, `◀`/`▶`/`↺ Retry`, interacts
   * with `<canvas>`, or switches benches — cleanly pauses Auto-Play without breaking Clean HUD.
   */
  notifyUserInteraction(): boolean {
    if (this.isDrivingController) return false;
    if (!this.playing) return false;
    return this.pause();
  }

  setCleanHud(enabled: boolean): void {
    this.applyCleanHudState(enabled, { skipEmit: false });
  }

  toggleCleanHud(): boolean {
    this.setCleanHud(!this.cleanHud);
    return this.cleanHud;
  }

  setPillMinimized(minimized: boolean): void {
    if (this.pillMinimized === minimized) return;
    this.pillMinimized = minimized;
    this.emitAndSync();
  }

  restoreMinimizedPill(): boolean {
    if (!this.cleanHud || !this.pillMinimized) return false;
    this.pillMinimized = false;
    this.emitAndSync();
    return true;
  }

  /**
   * Full shutdown (e.g. `New Match`, `Clear Table`, `🏠 Launchpad`, or `⚔ Play Now`):
   * cancels all timers, restores transient speed, and exits `Clean HUD`.
   */
  stop(): void {
    this.clearActiveTimer();
    this.generationId += 1;
    this.playing = false;
    this.pillMinimized = false;
    this.restoreTransientSpeedIfOwned();
    this.applyCleanHudState(false, { skipEmit: true });
    this.emitAndSync();
  }

  syncTourSnapshot(_snap?: BenchTourSnapshot): void {
    if (!this.controller.isActive()) {
      if (this.playing || this.cleanHud) {
        this.stop();
        return;
      }
    }
    this.renderPill();
  }

  private clearActiveTimer(): void {
    if (this.activeTimer !== null) {
      this.clearTimerFn(this.activeTimer);
      this.activeTimer = null;
    }
  }

  private restoreTransientSpeedIfOwned(): void {
    if (this.didSetTransientSpeedOverride) {
      setTransientFxSpeedOverride(null);
      this.didSetTransientSpeedOverride = false;
    }
  }

  private applyCleanHudState(
    enabled: boolean,
    opts?: { skipEmit?: boolean }
  ): void {
    const next = Boolean(enabled);
    const changed = next !== this.cleanHud;
    this.cleanHud = next;
    if (!next) {
      this.pillMinimized = false;
    }
    if (typeof document !== "undefined" && document.body?.classList) {
      document.body.classList.toggle("is-showcase-clean-hud", next);
    }
    if (changed) {
      this.onLayoutResize?.();
    }
    if (!opts?.skipEmit) {
      this.emitAndSync();
    }
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.playing) return;
    this.clearActiveTimer();
    const myGen = this.generationId;
    const clampedMs = Math.max(50, Math.round(delayMs));
    this.activeTimer = this.setTimerFn(() => {
      if (this.generationId !== myGen || !this.playing) return;
      this.activeTimer = null;
      this.executeOneTick(myGen);
    }, clampedMs);
  }

  /**
   * Waits for active primary canvas animations (and any deferred Part 1 -> Part 2
   * followUp transition) to settle (capped by `animationWaitMaxGuardMs`), then
   * schedules the next showcase beat after `settleMs`.
   */
  private scheduleAfterAnimations(settleMs: number): void {
    if (!this.playing) return;
    const stillBusy =
      Boolean(this.hasActiveAnimationsFn?.()) ||
      this.controller.isPendingFollowUpTransition();
    if (!stillBusy) {
      this.scheduleNextTick(settleMs);
      return;
    }

    this.clearActiveTimer();
    const myGen = this.generationId;
    let waitedMs = 0;

    const poll = (): void => {
      if (this.generationId !== myGen || !this.playing) return;
      const busyNow =
        Boolean(this.hasActiveAnimationsFn?.()) ||
        this.controller.isPendingFollowUpTransition();
      if (
        busyNow &&
        waitedMs < SHOWCASE_AUTO_TIMINGS_MS.animationWaitMaxGuardMs
      ) {
        waitedMs += SHOWCASE_AUTO_TIMINGS_MS.animationPollIntervalMs;
        this.activeTimer = this.setTimerFn(
          poll,
          SHOWCASE_AUTO_TIMINGS_MS.animationPollIntervalMs
        );
        return;
      }
      this.activeTimer = null;
      this.scheduleNextTick(settleMs);
    };

    this.activeTimer = this.setTimerFn(
      poll,
      SHOWCASE_AUTO_TIMINGS_MS.animationPollIntervalMs
    );
  }

  private executeOneTick(myGen: number): void {
    if (this.generationId !== myGen || !this.playing) return;
    if (!this.controller.isActive()) {
      this.stop();
      return;
    }

    const beforeSnap = this.controller.getSnapshot();
    const wasResolved = beforeSnap.phase === "resolved";

    this.isDrivingController = true;
    try {
      this.controller.handleSpace();
    } finally {
      this.isDrivingController = false;
    }

    if (this.generationId !== myGen || !this.playing) return;
    if (!this.controller.isActive()) {
      this.stop();
      return;
    }

    const afterSnap = this.controller.getSnapshot();
    this.emitAndSync();

    // Determine next beat delay based on what state we transitioned into:
    // Guard #3: combat_scatter Stage A -> Stage B waits for !hasActiveAnimations() + ~250ms settle
    if (afterSnap.awaitingPendingReactionKind === "combat_scatter") {
      this.scheduleAfterAnimations(
        SHOWCASE_AUTO_TIMINGS_MS.scatterStageBSettleMs
      );
      return;
    }
    if (
      afterSnap.awaitingPendingReactionKind !== null ||
      afterSnap.awaitingStuntConfirm ||
      afterSnap.awaitingRetreatFreeStrike ||
      afterSnap.awaitingStagedReinforcement
    ) {
      this.scheduleAfterAnimations(
        SHOWCASE_AUTO_TIMINGS_MS.pendingReactionSettleMs
      );
      return;
    }
    if (afterSnap.awaitingFollowUpTransition) {
      this.scheduleAfterAnimations(
        SHOWCASE_AUTO_TIMINGS_MS.followUpPart2SettleMs
      );
      return;
    }
    if (
      afterSnap.phase === "armed" &&
      afterSnap.subStepIndex > 0 &&
      afterSnap.stepIndex === beforeSnap.stepIndex
    ) {
      this.scheduleAfterAnimations(
        SHOWCASE_AUTO_TIMINGS_MS.followUpPart2SettleMs
      );
      return;
    }
    if (afterSnap.phase === "resolved") {
      this.scheduleAfterAnimations(
        SHOWCASE_AUTO_TIMINGS_MS.postResolveAftermathHoldMs
      );
      return;
    }
    if (wasResolved || afterSnap.stepIndex !== beforeSnap.stepIndex) {
      this.scheduleNextTick(SHOWCASE_AUTO_TIMINGS_MS.stationEntryHoldMs);
      return;
    }

    // Fallback safety: if an armed action didn't change state, advance cleanly after aftermath hold
    this.scheduleAfterAnimations(
      SHOWCASE_AUTO_TIMINGS_MS.postResolveAftermathHoldMs
    );
  }

  private emitAndSync(): void {
    this.renderPill();
    this.onStatusChanged?.(this.getStatus());
  }

  private renderPill(): void {
    if (!this.pillEl) return;
    const showPill = this.cleanHud && this.controller.isActive();
    if (!showPill) {
      this.pillEl.classList.add("hidden");
      this.pillEl.classList.remove("is-minimized");
      this.pillEl.innerHTML = "";
      return;
    }

    this.pillEl.classList.remove("hidden");
    const snap = this.controller.getSnapshot();
    const stepNum = snap.stepIndex + 1;
    const total = Math.max(1, snap.totalSteps);
    const title = snap.step?.title ?? "Tactical Showcase";

    if (this.pillMinimized) {
      this.pillEl.classList.add("is-minimized");
      this.pillEl.innerHTML = `
        <button
          type="button"
          id="sap-restore-btn"
          class="sap-restore-dot"
          title="Restore Showcase controls (Esc)"
          aria-label="Restore Showcase controls"
        >👁</button>
      `;
      this.pillEl
        .querySelector<HTMLButtonElement>("#sap-restore-btn")
        ?.addEventListener("click", () => this.restoreMinimizedPill());
      return;
    }

    this.pillEl.classList.remove("is-minimized");
    this.pillEl.innerHTML = `
      <span class="sap-label" title="${escapeHtml(title)}">
        🎬 <strong>${stepNum}/${total}</strong> • ${escapeHtml(title)}
      </span>
      <div class="sap-actions">
        <button
          type="button"
          id="sap-toggle-loop"
          class="sap-btn${this.playing ? " is-playing" : ""}"
          title="${
            this.playing
              ? "Pause Auto-Play loop"
              : "Resume hands-free Auto-Play loop"
          }"
        >${this.playing ? "⏸ Pause" : "▶ Loop"}</button>
        <button
          type="button"
          id="sap-show-hud"
          class="sap-btn"
          title="Exit Clean HUD and restore full tabletop interface"
        >🎛 Show HUD</button>
        <button
          type="button"
          id="sap-play-now"
          class="sap-btn sap-play-now"
          title="Exit Showcase and jump into play"
        >⚔ Play Now</button>
        <button
          type="button"
          id="sap-minimize"
          class="sap-btn sap-minimize-btn"
          title="Minimize pill to 28px corner dot for 100% HUD-free capture (Esc restores)"
          aria-label="Minimize Showcase pill"
        >👁</button>
      </div>
    `;

    this.pillEl
      .querySelector<HTMLButtonElement>("#sap-toggle-loop")
      ?.addEventListener("click", () => this.togglePlay());
    this.pillEl
      .querySelector<HTMLButtonElement>("#sap-show-hud")
      ?.addEventListener("click", () => this.setCleanHud(false));
    this.pillEl
      .querySelector<HTMLButtonElement>("#sap-play-now")
      ?.addEventListener("click", () => {
        this.stop();
        this.onPlayNow?.();
      });
    this.pillEl
      .querySelector<HTMLButtonElement>("#sap-minimize")
      ?.addEventListener("click", () => this.setPillMinimized(true));
  }
}
