import { distance2D, getBaseRadiiInches, isUnitNonBlocking } from "../../engine/geometry";
import type { MatchState, Point2D, RulesetConstants } from "../../engine/types";
import {
  buildCombatPreviewContext,
  isUnitCurrentlyHiddenOrFaded,
  type TransientBotScatterVisual,
  type UnitCombatActionOption,
} from "../../rulesets/v1_0";
import type { ToastTone } from "../toastManager";

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface DarkStepperBoundsState {
  clampedValue: number;
  min: number;
  max: number;
  decDisabled: boolean;
  incDisabled: boolean;
  locked: boolean;
}

export function computeDarkStepperBoundsState(
  value: number,
  min: number,
  max: number
): DarkStepperBoundsState {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
  const raw = Number.isFinite(value) ? value : safeMin;
  const clampedValue = Math.max(safeMin, Math.min(safeMax, raw));
  const locked = safeMin >= safeMax;
  return {
    clampedValue,
    min: safeMin,
    max: safeMax,
    decDisabled: locked || clampedValue <= safeMin,
    incDisabled: locked || clampedValue >= safeMax,
    locked,
  };
}

export function stepDarkStepperValue(
  currentValue: number,
  deltaDir: 1 | -1,
  min: number,
  max: number,
  step = 1
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const base = Number.isFinite(currentValue) ? currentValue : min;
  return computeDarkStepperBoundsState(base + deltaDir * safeStep, min, max)
    .clampedValue;
}

export function renderDarkStepperHtml(opts: {
  id: string;
  min: number;
  max: number;
  value: number;
  step?: number;
  title?: string;
  disabled?: boolean;
  dataAttrs?: Record<string, string>;
}): string {
  const step = opts.step ?? 1;
  const bounds = computeDarkStepperBoundsState(opts.value, opts.min, opts.max);
  const inputDisabled = Boolean(opts.disabled || bounds.locked);
  const titleAttr = opts.title ? ` title="${escapeHtml(opts.title)}"` : "";
  const extraData = opts.dataAttrs
    ? Object.entries(opts.dataAttrs)
        .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v)}"`)
        .join("")
    : "";
  return `
    <div class="cbt-stepper${inputDisabled ? " is-locked" : ""}" data-stepper-wrap="${escapeHtml(opts.id)}">
      <input
        type="number"
        id="${escapeHtml(opts.id)}"
        class="field-input compact-input cbt-num cbt-stepper-input"
        min="${bounds.min}"
        max="${bounds.max}"
        step="${step}"
        value="${bounds.clampedValue}"${titleAttr}${extraData}${inputDisabled ? " disabled" : ""}
      />
      <div class="cbt-stepper-arrows">
        <button
          type="button"
          class="cbt-step-arrow cbt-step-up"
          data-stepper-target="${escapeHtml(opts.id)}"
          data-stepper-dir="1"
          aria-label="Increment"
          tabindex="-1"
          ${bounds.incDisabled || inputDisabled ? "disabled" : ""}
        >▲</button>
        <button
          type="button"
          class="cbt-step-arrow cbt-step-down"
          data-stepper-target="${escapeHtml(opts.id)}"
          data-stepper-dir="-1"
          aria-label="Decrement"
          tabindex="-1"
          ${bounds.decDisabled || inputDisabled ? "disabled" : ""}
        >▼</button>
      </div>
    </div>
  `;
}

export function readInputBoundAttr(
  el: HTMLInputElement,
  attr: "min" | "max" | "step"
): number {
  const rawProp = el[attr];
  const raw =
    typeof rawProp === "string" && rawProp.length > 0
      ? rawProp
      : el.getAttribute(attr) ?? "";
  return Number.parseFloat(raw);
}

export function syncStepperArrowStates(input: HTMLInputElement): void {
  const wrap = input.closest<HTMLElement>("[data-stepper-wrap]");
  if (!wrap) return;
  const min = readInputBoundAttr(input, "min");
  const max = readInputBoundAttr(input, "max");
  const val = Number.parseFloat(input.value);
  const bounds = computeDarkStepperBoundsState(
    Number.isFinite(val) ? val : 0,
    Number.isFinite(min) ? min : -Infinity,
    Number.isFinite(max) ? max : Infinity
  );
  const upBtn = wrap.querySelector<HTMLButtonElement>('[data-stepper-dir="1"]');
  const downBtn = wrap.querySelector<HTMLButtonElement>(
    '[data-stepper-dir="-1"]'
  );
  const locked = input.disabled || bounds.locked;
  wrap.classList.toggle("is-locked", locked);
  if (upBtn) upBtn.disabled = locked || bounds.incDisabled;
  if (downBtn) downBtn.disabled = locked || bounds.decDisabled;
}

export function parseManualDiceCsv(raw: string): number[] | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const nums = cleaned
    .split(/[\s,;]+/)
    .map((tok) => Number.parseInt(tok, 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 6);
  return nums.length > 0 ? nums : null;
}

export function renderMultiTargetScrollSectionHtml(
  rowsHtml: string,
  rowCount: number
): string {
  if (rowCount <= 1) {
    return `<div class="cbt-targets-section is-single">${rowsHtml}</div>`;
  }
  const overflowCount = Math.max(0, rowCount - 3);
  const headerHtml =
    overflowCount > 0
      ? `<div class="cbt-targets-header"><span class="cbt-targets-count-badge" data-cbt-targets-count="${rowCount}">Targets Hit (${rowCount})</span></div>`
      : "";
  const cueHtml =
    overflowCount > 0
      ? `<div class="cbt-scroll-cue" data-cbt-scroll-cue>▾ +${overflowCount} more target${
          overflowCount === 1 ? "" : "s"
        } — scroll</div>`
      : "";
  return `<div class="cbt-targets-section is-multi">${headerHtml}<div class="cbt-targets-scroll">${rowsHtml}${cueHtml}</div></div>`;
}

export function bindMultiTargetScrollCue(panelEl: HTMLElement): void {
  const scrollEl = panelEl.querySelector<HTMLElement>(".cbt-targets-scroll");
  const cueEl = scrollEl?.querySelector<HTMLElement>("[data-cbt-scroll-cue]");
  if (!scrollEl || !cueEl) return;
  const syncCue = (): void => {
    const atBottom =
      scrollEl.scrollHeight > scrollEl.clientHeight &&
      scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 4;
    cueEl.classList.toggle("is-at-bottom", atBottom);
  };
  scrollEl.addEventListener("scroll", syncCue);
}

export const BLAST_GROUND_INNER_CORE_SNAP_RATIO = 0.55;

export function shouldDefaultGroundTargetMode(
  action: Pick<
    UnitCombatActionOption,
    "allowGroundPointTarget" | "isGrenade" | "parsed"
  >
): boolean {
  return Boolean(
    action.allowGroundPointTarget &&
      !action.isGrenade &&
      action.parsed.blastRadiusInches > 0
  );
}

/**
 * Gentle inner-core snap for non-Grenade `BLAST` weapons/spells while `⊕ Ground` is active:
 * when the pointer lands within `<= 0.55 * baseRadius` of a legal targetable enemy unit's center
 * (torso core only — never outer rim `0.55..1.0 * baseRadius` or empty ground between bases),
 * snaps to direct unit targeting so direct-hit rules (`Infernal Strike` DEADLY, 3-Sin `Burning Inferno`
 * IGNORE ARMOUR) trigger naturally.
 */
export function findInnerCoreBlastSnapTargetUnitId(input: {
  state: MatchState;
  ruleset: RulesetConstants;
  attackerId: string;
  action: UnitCombatActionOption;
  worldPoint: Point2D;
}): string | null {
  const { state, ruleset, attackerId, action, worldPoint } = input;
  if (!action.allowGroundPointTarget || action.isGrenade) return null;

  const attackerProfile =
    state.rosters.south.profiles.find((p) => p.id === attackerId) ??
    state.rosters.north.profiles.find((p) => p.id === attackerId);
  if (!attackerProfile) return null;

  const enemyProfiles =
    attackerProfile.side === "south"
      ? state.rosters.north.profiles
      : state.rosters.south.profiles;

  let bestUnitId: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const enemy of enemyProfiles) {
    const enemyState = state.units[enemy.id];
    if (!enemyState || isUnitNonBlocking(enemyState, ruleset.statusFlags)) {
      continue;
    }
    if (isUnitCurrentlyHiddenOrFaded(state, ruleset, enemy, enemyState)) {
      continue;
    }
    const { rx, ry } = getBaseRadiiInches(enemy.base);
    const baseRadius = Math.min(rx, ry);
    const snapRadius = baseRadius * BLAST_GROUND_INNER_CORE_SNAP_RATIO;
    const dist = distance2D(worldPoint, enemyState);
    if (dist > snapRadius + 1e-6 || dist >= bestDist) continue;

    const directPreview = buildCombatPreviewContext({
      state,
      ruleset,
      attackerId,
      action,
      targetUnitId: enemy.id,
    });
    if (directPreview?.legality.legal) {
      bestDist = dist;
      bestUnitId = enemy.id;
    }
  }

  return bestUnitId;
}

export interface CombatPanelCallbacks {
  onToast: (message: string, tone?: ToastTone) => void;
  onTogglesChanged?: () => void;
  onFocusRequested?: () => void;
  onActionResolved?: () => void;
  onTransientBotScatter?: (vis: TransientBotScatterVisual) => void;
  isHumanDispatchLocked?: () => { locked: boolean; reason?: string | null };
  onBeforeHumanAction?: () => void;
  onResetCombatFxNonces?: () => void;
  canReplayLatest?: () => boolean;
  isReplayActive?: () => boolean;
  onReplayLatest?: () => void;
  onStopReplay?: () => void;
  onHoverPartnerUnit?: (
    partnerUnitId: string | null,
    anchorUnitId?: string | null
  ) => void;
}
