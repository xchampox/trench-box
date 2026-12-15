import type { SinDonorCandidate } from "../rulesets/v1_0";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Strips any redundant trailing `(X Sin)` suffix so headers never show duplicate
 * cost strings like `Burning Inferno (2 Sin) (2 Sin)`.
 */
export function stripTrailingSinCostSuffix(label: string): string {
  return label.replace(/\s*\(\s*\d+\s*Sin\s*\)\s*$/i, "").trim();
}

/**
 * Seeds a frontline-first Sin allocation up to `min(requiredCost, totalPool)`.
 * Call ONLY when initially selecting a spell/action or toggling Black Heart / Blood Magic OFF -> ON.
 */
export function seedFrontlineSinAllocation(
  donors: readonly SinDonorCandidate[],
  requiredCost: number
): Record<string, number> {
  const alloc: Record<string, number> = {};
  let rem = Math.max(0, Math.round(requiredCost));
  for (const d of donors) {
    const avail = Math.max(0, Math.round(d.sinCount));
    const take = Math.min(avail, rem);
    alloc[d.unitId] = take;
    rem -= take;
  }
  return alloc;
}

/**
 * Clamps a manual `unitId -> spent` Sin allocation against live donor capacities and trims
 * excess backline-first if `totalAllocated > requiredCost`.
 * NEVER auto-tops-up or auto-reassigns Sin onto other units when `totalAllocated < requiredCost`.
 */
export function clampManualSinAllocation(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  current?: Readonly<Record<string, number>>
): Record<string, number> {
  const alloc: Record<string, number> = {};
  const needed = Math.max(0, Math.round(requiredCost));
  let sum = 0;

  for (const d of donors) {
    const avail = Math.max(0, Math.round(d.sinCount));
    const raw = Math.max(0, Math.round(current?.[d.unitId] ?? 0));
    const clamped = Math.min(avail, raw);
    alloc[d.unitId] = clamped;
    sum += clamped;
  }

  // Trim excess from backline-first order only when requiredCost decreased
  if (sum > needed) {
    for (let i = donors.length - 1; i >= 0 && sum > needed; i--) {
      const d = donors[i];
      const cur = alloc[d.unitId] ?? 0;
      if (cur <= 0) continue;
      const drop = Math.min(cur, sum - needed);
      alloc[d.unitId] = cur - drop;
      sum -= drop;
    }
  }

  return alloc;
}

/**
 * Preserves existing manual donor allocations and tops up ONLY `delta` additional Sin
 * from frontline donors with spare capacity (bounded by `requiredCost` and available pool).
 * Used when raising a Burning Inferno tier (`1 -> 2 -> 3`) or toggling a +1 Sin boost ON.
 */
export function topUpDeltaSinAllocation(
  donors: readonly SinDonorCandidate[],
  current: Readonly<Record<string, number>>,
  delta: number,
  requiredCost: number
): Record<string, number> {
  const needed = Math.max(0, Math.round(requiredCost));
  const alloc = clampManualSinAllocation(donors, needed, current);
  const curTotal = getTotalSinAllocated(donors, alloc);
  let toAdd = Math.min(Math.max(0, Math.round(delta)), Math.max(0, needed - curTotal));

  for (const d of donors) {
    if (toAdd <= 0) break;
    const avail = Math.max(0, Math.round(d.sinCount));
    const cur = alloc[d.unitId] ?? 0;
    const room = avail - cur;
    if (room <= 0) continue;
    const add = Math.min(room, toAdd);
    alloc[d.unitId] = cur + add;
    toAdd -= add;
  }

  return alloc;
}

export function getTotalSinAllocated(
  donors: readonly SinDonorCandidate[],
  allocation: Readonly<Record<string, number>>
): number {
  let sum = 0;
  for (const d of donors) {
    const avail = Math.max(0, Math.round(d.sinCount));
    const raw = Math.max(0, Math.round(allocation[d.unitId] ?? 0));
    sum += Math.min(avail, raw);
  }
  return sum;
}

export function isSinAllocationComplete(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  allocation: Readonly<Record<string, number>>
): boolean {
  const needed = Math.max(0, Math.round(requiredCost));
  if (needed <= 0) return true;
  return getTotalSinAllocated(donors, allocation) === needed;
}

export interface SinDonorAutoBumpOptions {
  /** Maximum Sin cost reachable via donor `+` auto-bump (defaults to `requiredCost`, i.e. fixed cost). */
  maxSinCost?: number;
  /** Increment step when auto-bumping `requiredCost` (defaults to `1`). */
  sinCostStep?: number;
}

export interface SinDonorAdjustResult {
  allocation: Record<string, number>;
  requiredCost: number;
  bumped: boolean;
}

/**
 * Computes whether clicking `+` on a donor with spare Sin can auto-bump `requiredCost`
 * up to `maxSinCost` by `sinCostStep` when `totalAllocated === requiredCost`.
 */
export function canAutoBumpSinCost(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  allocation: Readonly<Record<string, number>>,
  opts?: SinDonorAutoBumpOptions
): boolean {
  const needed = Math.max(0, Math.round(requiredCost));
  const maxCost = Math.max(needed, Math.round(opts?.maxSinCost ?? needed));
  const step = Math.max(1, Math.round(opts?.sinCostStep ?? 1));
  if (needed <= 0 || needed + step > maxCost) return false;
  const totalPool = donors.reduce(
    (s, d) => s + Math.max(0, Math.round(d.sinCount)),
    0
  );
  if (totalPool < needed + step) return false;
  const clamped = clampManualSinAllocation(donors, needed, allocation);
  const totalAllocated = getTotalSinAllocated(donors, clamped);
  return totalAllocated === needed;
}

/**
 * Pure manual donor Sin adjustment with optional variable-cost auto-bump and ZERO auto-reassignment:
 * - `delta === -1` (or clicking an allocated chip): decrements ONLY `clickedUnitId` by 1 (`1/3 -> 0/3`)
 *   without lowering `requiredCost` or reassigning to another donor.
 * - `delta === 1` (or clicking an unallocated chip):
 *   - If `totalAllocated < requiredCost`: increments ONLY `clickedUnitId` by 1 up to `requiredCost`.
 *   - If `totalAllocated === requiredCost` and `canAutoBumpSinCost(...)` holds and `donor.spent < donor.available`:
 *     auto-increments `requiredCost` by `sinCostStep` (`1 -> 2 -> 3`) and allocates the new Sin directly from `clickedUnitId`.
 *   - Otherwise (fixed cost or already at `maxSinCost`): no-op.
 */
export function adjustSinDonorWithAutoBump(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  current: Readonly<Record<string, number>>,
  clickedUnitId: string,
  delta?: 1 | -1,
  opts?: SinDonorAutoBumpOptions
): SinDonorAdjustResult {
  const needed = Math.max(0, Math.round(requiredCost));
  const next = clampManualSinAllocation(donors, needed, current);
  const target = donors.find((d) => d.unitId === clickedUnitId);
  if (!target || needed <= 0) {
    return { allocation: next, requiredCost: needed, bumped: false };
  }

  const avail = Math.max(0, Math.round(target.sinCount));
  const curVal = next[clickedUnitId] ?? 0;
  const totalAllocated = getTotalSinAllocated(donors, next);
  const remaining = Math.max(0, needed - totalAllocated);

  const dir: 1 | -1 =
    delta === 1 || delta === -1 ? delta : curVal > 0 ? -1 : 1;

  if (dir === -1) {
    if (curVal > 0) {
      next[clickedUnitId] = curVal - 1;
    }
    return { allocation: next, requiredCost: needed, bumped: false };
  }

  // dir === 1: increment ONLY this donor
  const roomOnDonor = Math.max(0, avail - curVal);
  if (roomOnDonor <= 0) {
    return { allocation: next, requiredCost: needed, bumped: false };
  }

  if (remaining > 0) {
    next[clickedUnitId] = curVal + 1;
    return { allocation: next, requiredCost: needed, bumped: false };
  }

  // totalAllocated === needed: auto-bump variable Sin Cost up to maxSinCost if eligible
  const step = Math.max(1, Math.round(opts?.sinCostStep ?? 1));
  if (canAutoBumpSinCost(donors, needed, next, opts)) {
    const nextRequired = needed + step;
    const addFromClicked = Math.min(roomOnDonor, step);
    next[clickedUnitId] = curVal + addFromClicked;
    return { allocation: next, requiredCost: nextRequired, bumped: true };
  }

  return { allocation: next, requiredCost: needed, bumped: false };
}

/**
 * Pure manual donor Sin adjustment with ZERO auto-reassignment:
 * - `delta === -1` (or clicking an allocated chip): decrements ONLY `clickedUnitId` by 1 (`1/3 -> 0/3`).
 * - `delta === 1` (or clicking an unallocated chip): increments ONLY `clickedUnitId` by 1,
 *   capped strictly at `min(donor.sinCount, curVal + (requiredCost - totalAllocated))` unless `opts.maxSinCost > requiredCost`.
 */
export function adjustManualSinDonorAllocation(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  current: Readonly<Record<string, number>>,
  clickedUnitId: string,
  delta?: 1 | -1,
  opts?: SinDonorAutoBumpOptions
): Record<string, number> {
  return adjustSinDonorWithAutoBump(
    donors,
    requiredCost,
    current,
    clickedUnitId,
    delta,
    opts
  ).allocation;
}

export interface SinDonorChipPickerOptions {
  /** Unique HTML prefix for data attributes so multiple pickers can coexist cleanly. */
  groupKey: string;
  donors: readonly SinDonorCandidate[];
  cost: number;
  /** Optional upper cap for variable-cost spells/powers (defaults to `cost`). */
  maxSinCost?: number;
  /** Optional increment step when auto-bumping `cost` on `+` click (defaults to `1`). */
  sinCostStep?: number;
  allocation: Readonly<Record<string, number>>;
  label?: string;
  compact?: boolean;
  shortfallPrompt?: string | null;
}

/**
 * Renders a compact 1-row positive manual Sin Donor Chip bar:
 * `Allocated: X / Y Sin • Pool: Z Sin  [PR 1/3]  [SR 2/4]  [YF2 0/2]`
 * Clicking an allocated chip or `−` decrements ONLY that donor (zero auto-reassignment).
 * Clicking an unallocated chip or `+` increments ONLY that donor up to remaining required cost,
 * or auto-bumps variable `cost` by `sinCostStep` up to `maxSinCost` when `totalAllocated === cost`.
 */
export function renderSinDonorChipsHtml(
  opts: SinDonorChipPickerOptions
): string {
  const { groupKey, donors, cost, label, compact = false } = opts;
  const needed = Math.max(0, Math.round(cost));
  if (needed <= 0) return "";

  const step = Math.max(1, Math.round(opts.sinCostStep ?? 1));
  const maxCost = Math.max(needed, Math.round(opts.maxSinCost ?? needed));
  const totalPool = donors.reduce((s, d) => s + Math.max(0, Math.round(d.sinCount)), 0);
  const clamped = clampManualSinAllocation(donors, needed, opts.allocation);
  const totalAllocated = getTotalSinAllocated(donors, clamped);
  const isComplete = totalAllocated === needed;
  const canAfford = totalPool >= needed;
  const canBump =
    isComplete && needed + step <= maxCost && totalPool >= needed + step;
  const cleanLabel = label ? stripTrailingSinCostSuffix(label) : "";

  const headerText = `${
    cleanLabel ? `${cleanLabel} • ` : ""
  }Allocated: ${totalAllocated} / ${needed} Sin • Pool: ${totalPool} Sin`;

  if (donors.length === 0) {
    const prompt = opts.shortfallPrompt ?? `Need ${needed} Sin (0 in pool)`;
    return `
      <div class="sin-donor-bar ${compact ? "is-compact" : ""} is-short" data-sin-group="${escapeHtml(
      groupKey
    )}">
        <span class="sin-donor-pool bad">${escapeHtml(headerText)}</span>
        <span class="sin-donor-gate-prompt">⚠ ${escapeHtml(prompt)}</span>
      </div>
    `;
  }

  const remaining = Math.max(0, needed - totalAllocated);

  const chipsHtml = donors
    .map((d) => {
      const avail = Math.max(0, Math.round(d.sinCount));
      const spend = clamped[d.unitId] ?? 0;
      const active = spend > 0;
      const canInc = spend < avail && (remaining > 0 || canBump);
      const incTitle =
        remaining === 0 && canBump && spend < avail
          ? `Raise cost to ${needed + step} Sin and allocate from [${d.code}]`
          : `Allocate 1 Sin from [${d.code}]`;
      const title = `${d.isSelf ? "(Self) " : ""}[${d.code}] ${d.name} — ${spend}/${avail} Sin allocated (${
        d.nearestEnemyDist < 900
          ? `${d.nearestEnemyDist.toFixed(1)}" to enemy`
          : "no enemies"
      }). Click to ${
        active
          ? "unspend 1 Sin"
          : remaining === 0 && canBump && spend < avail
          ? `raise to ${needed + step} Sin & allocate`
          : "allocate 1 Sin"
      }.`;
      return `
        <span class="sin-donor-chip-wrap ${active ? "active" : ""}">
          <button type="button" class="sin-donor-nudge" data-sin-nudge-group="${escapeHtml(
            groupKey
          )}" data-sin-nudge-uid="${escapeHtml(
        d.unitId
      )}" data-sin-nudge-dir="-1" ${
        spend <= 0 ? "disabled" : ""
      } title="Remove 1 Sin from [${escapeHtml(d.code)}]">−</button>
          <button
            type="button"
            class="sin-donor-chip ${active ? "active" : ""}"
            data-sin-chip-group="${escapeHtml(groupKey)}"
            data-sin-chip-uid="${escapeHtml(d.unitId)}"
            title="${escapeHtml(title)}"
          >
            <strong>${escapeHtml(d.code)}</strong>
            <span class="sin-donor-spend">${spend}/${avail}</span>
          </button>
          <button type="button" class="sin-donor-nudge${
            remaining === 0 && canBump && spend < avail ? " can-bump" : ""
          }" data-sin-nudge-group="${escapeHtml(
            groupKey
          )}" data-sin-nudge-uid="${escapeHtml(
        d.unitId
      )}" data-sin-nudge-dir="1" ${
        !canInc ? "disabled" : ""
      } title="${escapeHtml(incTitle)}">+</button>
        </span>
      `;
    })
    .join("");

  const shortfallHtml = !isComplete
    ? `<span class="sin-donor-gate-prompt">⚠ ${escapeHtml(
        opts.shortfallPrompt ??
          (!canAfford
            ? `Need ${needed} Sin (${totalPool} in pool)`
            : `Allocate ${totalAllocated}/${needed} Sin or Cancel`)
      )}</span>`
    : "";

  return `
    <div class="sin-donor-bar ${compact ? "is-compact" : ""} ${
    isComplete ? "" : "is-short"
  }" data-sin-group="${escapeHtml(groupKey)}">
      <span class="sin-donor-pool ${isComplete ? "" : "bad"}" title="Eligible warband Sin pool (DEMONIC / Pride Non Pavebo / Lust rules applied)">
        ${escapeHtml(headerText)}
      </span>
      <div class="sin-donor-chips">${chipsHtml}</div>
      ${shortfallHtml}
    </div>
  `;
}

/**
 * Binds manual click & `−`/`+` handlers for a rendered Sin Donor Chip bar.
 * Never auto-reassigns Sin to another donor when unspending.
 * Supports optional variable-cost auto-bump via `maxSinCost` / `sinCostStep` / `onAutoBumpRequiredCost`.
 */
export function bindSinDonorChipEvents(
  root: HTMLElement,
  opts: {
    groupKey: string;
    donors: readonly SinDonorCandidate[];
    cost: number;
    maxSinCost?: number;
    sinCostStep?: number;
    currentAllocation: Readonly<Record<string, number>>;
    onChange: (
      nextAllocation: Record<string, number>,
      nextRequiredCost?: number
    ) => void;
    onAutoBumpRequiredCost?: (
      newRequiredCost: number,
      nextAllocation: Record<string, number>
    ) => void;
  }
): void {
  const {
    groupKey,
    donors,
    cost,
    maxSinCost,
    sinCostStep,
    currentAllocation,
    onChange,
    onAutoBumpRequiredCost,
  } = opts;
  const bumpOpts: SinDonorAutoBumpOptions = { maxSinCost, sinCostStep };

  const applyResult = (res: SinDonorAdjustResult): void => {
    if (res.bumped) {
      onAutoBumpRequiredCost?.(res.requiredCost, res.allocation);
    }
    onChange(res.allocation, res.requiredCost);
  };

  root
    .querySelectorAll<HTMLButtonElement>(
      `[data-sin-chip-group="${groupKey}"]`
    )
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const uid = btn.dataset.sinChipUid;
        if (!uid) return;
        const res = adjustSinDonorWithAutoBump(
          donors,
          cost,
          currentAllocation,
          uid,
          undefined,
          bumpOpts
        );
        applyResult(res);
      });
    });

  root
    .querySelectorAll<HTMLButtonElement>(
      `[data-sin-nudge-group="${groupKey}"]`
    )
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const uid = btn.dataset.sinNudgeUid;
        const dirRaw = Number(btn.dataset.sinNudgeDir);
        if (!uid || (dirRaw !== 1 && dirRaw !== -1)) return;
        const res = adjustSinDonorWithAutoBump(
          donors,
          cost,
          currentAllocation,
          uid,
          dirRaw,
          bumpOpts
        );
        applyResult(res);
      });
    });
}
