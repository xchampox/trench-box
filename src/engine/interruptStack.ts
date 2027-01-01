import type { EngineInterruptFrame, MatchState, Side } from "./types";

/* ============================================================================
 * Rules-Agnostic Stack-Based Interrupt Queue Primitives (v0.2)
 * ----------------------------------------------------------------------------
 * ZERO faction, unit, equipment, upgrade, skill, or scenario IDs live here.
 * All ruleset semantics live in `src/rulesets/*` via opaque `payload` data.
 * ========================================================================== */

export function peekInterruptFrame(
  state: Pick<MatchState, "interruptStack"> | null | undefined
): EngineInterruptFrame | null {
  const stack = state?.interruptStack;
  if (!stack || stack.length === 0) return null;
  return stack[stack.length - 1] ?? null;
}

export function hasPendingInterrupt(
  state: Pick<MatchState, "interruptStack"> | null | undefined
): boolean {
  return Boolean(state?.interruptStack && state.interruptStack.length > 0);
}

export function hasResolvedInterruptDedupKey(
  state: Pick<MatchState, "resolvedInterruptDedupKeys"> | null | undefined,
  dedupKey: string
): boolean {
  if (!dedupKey || !state?.resolvedInterruptDedupKeys) return false;
  return state.resolvedInterruptDedupKeys.includes(dedupKey);
}

export function markInterruptDedupKeyResolved(
  state: MatchState,
  dedupKey: string
): void {
  if (!dedupKey) return;
  if (!state.resolvedInterruptDedupKeys) {
    state.resolvedInterruptDedupKeys = [dedupKey];
    return;
  }
  if (!state.resolvedInterruptDedupKeys.includes(dedupKey)) {
    state.resolvedInterruptDedupKeys.push(dedupKey);
    if (state.resolvedInterruptDedupKeys.length > 96) {
      state.resolvedInterruptDedupKeys =
        state.resolvedInterruptDedupKeys.slice(-64);
    }
  }
}

/**
 * LIFO push onto `state.interruptStack` with anti-loop `dedupKey` protection.
 * Returns `true` if pushed, `false` if already resolved or already on stack.
 */
export function pushInterruptFrame(
  state: MatchState,
  frame: EngineInterruptFrame
): boolean {
  if (
    frame.dedupKey &&
    (hasResolvedInterruptDedupKey(state, frame.dedupKey) ||
      (state.interruptStack ?? []).some((f) => f.dedupKey === frame.dedupKey))
  ) {
    return false;
  }
  if (!state.interruptStack) {
    state.interruptStack = [frame];
  } else {
    state.interruptStack.push(frame);
  }
  return true;
}

/**
 * Pushes simultaneous interrupt frames created by the same event so that frames
 * controlled by `initiativeSide` sit on TOP of the LIFO stack and resolve FIRST
 * (Simultaneous Activities ordering).
 * Preserves relative order within each side.
 */
export function pushSimultaneousInterruptFrames(
  state: MatchState,
  frames: readonly EngineInterruptFrame[],
  initiativeSide: Side = state.scenarioState?.initiative?.winnerSide ??
    state.activeSide ??
    "south"
): number {
  if (frames.length === 0) return 0;
  const nonInit: EngineInterruptFrame[] = [];
  const init: EngineInterruptFrame[] = [];
  for (const frame of frames) {
    if (frame.controllerSide === initiativeSide) {
      init.push(frame);
    } else {
      nonInit.push(frame);
    }
  }
  // Push non-initiative frames in reverse (first listed ends higher), then initiative
  // frames in reverse so the first initiative-side frame sits at the very top of LIFO.
  const pushOrder = [...nonInit.reverse(), ...init.reverse()];
  let pushed = 0;
  for (const frame of pushOrder) {
    if (pushInterruptFrame(state, frame)) {
      pushed += 1;
    }
  }
  return pushed;
}

/**
 * Replaces the top frame on `state.interruptStack` in-place (e.g. advancing a
 * two-stage evade frame from decision to active reposition).
 */
export function replaceTopInterruptFrame(
  state: MatchState,
  nextFrame: EngineInterruptFrame
): boolean {
  if (!state.interruptStack || state.interruptStack.length === 0) {
    return false;
  }
  state.interruptStack[state.interruptStack.length - 1] = nextFrame;
  return true;
}

/**
 * Pops the top frame from `state.interruptStack`, optionally recording its
 * `dedupKey` in `state.resolvedInterruptDedupKeys`.
 */
export function popInterruptFrame(
  state: MatchState,
  opts?: { recordDedup?: boolean }
): EngineInterruptFrame | null {
  if (!state.interruptStack || state.interruptStack.length === 0) {
    return null;
  }
  const popped = state.interruptStack.pop() ?? null;
  if (state.interruptStack.length === 0) {
    delete state.interruptStack;
  }
  if (popped && opts?.recordDedup !== false && popped.dedupKey) {
    markInterruptDedupKeyResolved(state, popped.dedupKey);
  }
  return popped;
}

export function clearInterruptStack(
  state: MatchState,
  opts?: { clearDedup?: boolean }
): void {
  delete state.interruptStack;
  if (opts?.clearDedup) {
    delete state.resolvedInterruptDedupKeys;
  }
}
