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

/**
 * Pure manual donor Sin adjustment with ZERO auto-reassignment:
 * - `delta === -1` (or clicking an allocated chip): decrements ONLY `clickedUnitId` by 1 (`1/3 -> 0/3`).
 * - `delta === 1` (or clicking an unallocated chip): increments ONLY `clickedUnitId` by 1,
 *   capped strictly at `min(donor.sinCount, curVal + (requiredCost - totalAllocated))`.
 */
export function adjustManualSinDonorAllocation(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  current: Readonly<Record<string, number>>,
  clickedUnitId: string,
  delta?: 1 | -1
): Record<string, number> {
  const needed = Math.max(0, Math.round(requiredCost));
  const next = clampManualSinAllocation(donors, needed, current);
  const target = donors.find((d) => d.unitId === clickedUnitId);
  if (!target || needed <= 0) return next;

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
    return next;
  }

  // dir === 1: increment ONLY this donor up to min(donor.available, curVal + remaining)
  const roomOnDonor = Math.max(0, avail - curVal);
  const addable = Math.min(roomOnDonor, remaining);
  if (addable > 0) {
    next[clickedUnitId] = curVal + 1;
  }
  return next;
}

export interface SinDonorChipPickerOptions {
  /** Unique HTML prefix for data attributes so multiple pickers can coexist cleanly. */
  groupKey: string;
  donors: readonly SinDonorCandidate[];
  cost: number;
  allocation: Readonly<Record<string, number>>;
  label?: string;
  compact?: boolean;
  shortfallPrompt?: string | null;
}

/**
 * Renders a compact 1-row positive manual Sin Donor Chip bar:
 * `Allocated: X / Y Sin • Pool: Z Sin  [PR 1/3]  [SR 2/4]  [YF2 0/2]`
 * Clicking an allocated chip or `−` decrements ONLY that donor (zero auto-reassignment).
 * Clicking an unallocated chip or `+` increments ONLY that donor up to remaining required cost.
 */
export function renderSinDonorChipsHtml(
  opts: SinDonorChipPickerOptions
): string {
  const { groupKey, donors, cost, label, compact = false } = opts;
  const needed = Math.max(0, Math.round(cost));
  if (needed <= 0) return "";

  const totalPool = donors.reduce((s, d) => s + Math.max(0, Math.round(d.sinCount)), 0);
  const clamped = clampManualSinAllocation(donors, needed, opts.allocation);
  const totalAllocated = getTotalSinAllocated(donors, clamped);
  const isComplete = totalAllocated === needed;
  const canAfford = totalPool >= needed;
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
      const canInc = spend < avail && remaining > 0;
      const title = `${d.isSelf ? "(Self) " : ""}[${d.code}] ${d.name} — ${spend}/${avail} Sin allocated (${
        d.nearestEnemyDist < 900
          ? `${d.nearestEnemyDist.toFixed(1)}" to enemy`
          : "no enemies"
      }). Click to ${active ? "unspend 1 Sin" : "allocate 1 Sin"}.`;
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
          <button type="button" class="sin-donor-nudge" data-sin-nudge-group="${escapeHtml(
            groupKey
          )}" data-sin-nudge-uid="${escapeHtml(
        d.unitId
      )}" data-sin-nudge-dir="1" ${
        !canInc ? "disabled" : ""
      } title="Allocate 1 Sin from [${escapeHtml(d.code)}]">+</button>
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
 */
export function bindSinDonorChipEvents(
  root: HTMLElement,
  opts: {
    groupKey: string;
    donors: readonly SinDonorCandidate[];
    cost: number;
    currentAllocation: Readonly<Record<string, number>>;
    onChange: (nextAllocation: Record<string, number>) => void;
  }
): void {
  const { groupKey, donors, cost, currentAllocation, onChange } = opts;

  root
    .querySelectorAll<HTMLButtonElement>(
      `[data-sin-chip-group="${groupKey}"]`
    )
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const uid = btn.dataset.sinChipUid;
        if (!uid) return;
        const next = adjustManualSinDonorAllocation(
          donors,
          cost,
          currentAllocation,
          uid
        );
        onChange(next);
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
        const next = adjustManualSinDonorAllocation(
          donors,
          cost,
          currentAllocation,
          uid,
          dirRaw
        );
        onChange(next);
      });
    });
}
