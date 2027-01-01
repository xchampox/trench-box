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
 * Tracks allocated Sin pips in deterministic eviction order:
 * - Indices `[0 .. autoFilledCount - 1]` are auto-filled pips (always evicted first).
 * - Indices `[autoFilledCount .. donorOrder.length - 1]` are user-clicked pips (evicted FIFO).
 */
export interface SinDonorQueueState {
  donorOrder: string[];
  autoFilledCount: number;
}

export function donorOrderToAllocation(
  donors: readonly SinDonorCandidate[],
  donorOrder: readonly string[]
): Record<string, number> {
  const alloc: Record<string, number> = {};
  for (const d of donors) {
    alloc[d.unitId] = 0;
  }
  for (const uid of donorOrder) {
    if (uid in alloc) {
      alloc[uid] += 1;
    }
  }
  return alloc;
}

export function deriveDonorOrderFromAllocation(
  donors: readonly SinDonorCandidate[],
  allocation?: Readonly<Record<string, number>>
): string[] {
  const order: string[] = [];
  if (!allocation) return order;
  for (const d of donors) {
    const avail = Math.max(0, Math.round(d.sinCount));
    const count = Math.min(avail, Math.max(0, Math.round(allocation[d.unitId] ?? 0)));
    for (let i = 0; i < count; i++) {
      order.push(d.unitId);
    }
  }
  return order;
}

/**
 * Seeds a frontline-first Sin allocation & FIFO queue up to `min(requiredCost, totalPool)`.
 * All initial seeded pips are tagged as auto-filled (`autoFilledCount === donorOrder.length`).
 */
export function seedFrontlineSinQueue(
  donors: readonly SinDonorCandidate[],
  requiredCost: number
): {
  allocation: Record<string, number>;
  donorOrder: string[];
  autoFilledCount: number;
} {
  const alloc: Record<string, number> = {};
  const donorOrder: string[] = [];
  let rem = Math.max(0, Math.round(requiredCost));
  for (const d of donors) {
    const avail = Math.max(0, Math.round(d.sinCount));
    const take = Math.min(avail, rem);
    alloc[d.unitId] = take;
    for (let i = 0; i < take; i++) {
      donorOrder.push(d.unitId);
    }
    rem -= take;
  }
  return {
    allocation: alloc,
    donorOrder,
    autoFilledCount: donorOrder.length,
  };
}

/**
 * Seeds a frontline-first Sin allocation up to `min(requiredCost, totalPool)`.
 * Call ONLY when initially selecting a spell/action or toggling Black Heart / Blood Magic OFF -> ON.
 */
export function seedFrontlineSinAllocation(
  donors: readonly SinDonorCandidate[],
  requiredCost: number
): Record<string, number> {
  return seedFrontlineSinQueue(donors, requiredCost).allocation;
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
 * Reconciles `donorOrder` + `autoFilledCount` against live donor Sin capacities and `requiredCost`:
 * - Removes unknown donors or occurrences exceeding a donor's live `sinCount`.
 * - If `donorOrder` is omitted or out of sync with `currentAllocation`, rebuilds deterministically.
 * - If `donorOrder.length > requiredCost`, trims excess auto-filled pips first (then oldest manual pips).
 */
export function reconcileSinDonorQueue(
  donors: readonly SinDonorCandidate[],
  requiredCost: number,
  currentAllocation?: Readonly<Record<string, number>>,
  currentOrder?: readonly string[],
  currentAutoFilledCount?: number
): {
  allocation: Record<string, number>;
  donorOrder: string[];
  autoFilledCount: number;
} {
  const needed = Math.max(0, Math.round(requiredCost));
  if (needed <= 0 || donors.length === 0) {
    const emptyAlloc: Record<string, number> = {};
    for (const d of donors) emptyAlloc[d.unitId] = 0;
    return { allocation: emptyAlloc, donorOrder: [], autoFilledCount: 0 };
  }

  const availById = new Map<string, number>();
  for (const d of donors) {
    availById.set(d.unitId, Math.max(0, Math.round(d.sinCount)));
  }

  // Check if currentOrder is provided and consistent with currentAllocation (when both provided)
  let useOrder = false;
  if (currentOrder !== undefined) {
    if (!currentAllocation) {
      useOrder = true;
    } else {
      // Verify counts in currentOrder match raw currentAllocation on known donors
      const orderCounts = new Map<string, number>();
      for (const uid of currentOrder) {
        if (!availById.has(uid)) continue;
        orderCounts.set(uid, (orderCounts.get(uid) ?? 0) + 1);
      }
      let matches = true;
      for (const d of donors) {
        const expected = Math.max(0, Math.round(currentAllocation[d.unitId] ?? 0));
        if ((orderCounts.get(d.unitId) ?? 0) !== expected) {
          matches = false;
          break;
        }
      }
      useOrder = matches;
    }
  }

  if (!useOrder) {
    const clamped = clampManualSinAllocation(donors, needed, currentAllocation);
    const derived = deriveDonorOrderFromAllocation(donors, clamped);
    const autoCount =
      currentAutoFilledCount !== undefined
        ? Math.max(0, Math.min(derived.length, Math.round(currentAutoFilledCount)))
        : derived.length;
    return {
      allocation: clamped,
      donorOrder: derived,
      autoFilledCount: autoCount,
    };
  }

  const rawOrder = [...currentOrder!];
  let autoCount =
    currentAutoFilledCount !== undefined
      ? Math.max(0, Math.min(rawOrder.length, Math.round(currentAutoFilledCount)))
      : 0;

  // Filter unknown donor IDs while tracking autoCount
  const filtered: string[] = [];
  let nextAuto = 0;
  for (let i = 0; i < rawOrder.length; i++) {
    const uid = rawOrder[i];
    if (!availById.has(uid)) continue;
    filtered.push(uid);
    if (i < autoCount) nextAuto += 1;
  }
  autoCount = nextAuto;

  // Enforce per-donor live capacity (trim excess from auto-filled occurrences of that donor first, else most-recent)
  const counts = new Map<string, number>();
  for (const uid of filtered) {
    counts.set(uid, (counts.get(uid) ?? 0) + 1);
  }
  for (const [uid, avail] of availById.entries()) {
    let cur = counts.get(uid) ?? 0;
    while (cur > avail) {
      let dropIdx = -1;
      for (let i = 0; i < autoCount; i++) {
        if (filtered[i] === uid) {
          dropIdx = i;
          break;
        }
      }
      if (dropIdx < 0) {
        dropIdx = filtered.lastIndexOf(uid);
      }
      if (dropIdx < 0) break;
      filtered.splice(dropIdx, 1);
      if (dropIdx < autoCount) autoCount -= 1;
      cur -= 1;
    }
  }

  // Trim excess beyond requiredCost: evict auto-filled pips first, then oldest manual pips
  while (filtered.length > needed) {
    filtered.shift();
    if (autoCount > 0) autoCount -= 1;
  }

  return {
    allocation: donorOrderToAllocation(donors, filtered),
    donorOrder: filtered,
    autoFilledCount: autoCount,
  };
}

/**
 * Preserves existing manual donor allocations and tops up ONLY `delta` additional Sin
 * from frontline donors with spare capacity (bounded by `requiredCost` and available pool).
 * Newly topped-up auto-filled pips are inserted ahead of manual pips in `donorOrder`.
 */
export function topUpDeltaSinQueue(
  donors: readonly SinDonorCandidate[],
  current: Readonly<Record<string, number>>,
  delta: number,
  requiredCost: number,
  currentOrder?: readonly string[],
  currentAutoFilledCount?: number
): {
  allocation: Record<string, number>;
  donorOrder: string[];
  autoFilledCount: number;
} {
  const needed = Math.max(0, Math.round(requiredCost));
  const base = reconcileSinDonorQueue(
    donors,
    needed,
    current,
    currentOrder,
    currentAutoFilledCount
  );
  const donorOrder = [...base.donorOrder];
  let autoCount = base.autoFilledCount;
  const alloc = { ...base.allocation };
  const curTotal = donorOrder.length;
  let toAdd = Math.min(Math.max(0, Math.round(delta)), Math.max(0, needed - curTotal));

  for (const d of donors) {
    if (toAdd <= 0) break;
    const avail = Math.max(0, Math.round(d.sinCount));
    const cur = alloc[d.unitId] ?? 0;
    const room = avail - cur;
    if (room <= 0) continue;
    const add = Math.min(room, toAdd);
    alloc[d.unitId] = cur + add;
    for (let i = 0; i < add; i++) {
      donorOrder.splice(autoCount, 0, d.unitId);
      autoCount += 1;
    }
    toAdd -= add;
  }

  return {
    allocation: donorOrderToAllocation(donors, donorOrder),
    donorOrder,
    autoFilledCount: autoCount,
  };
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
  return topUpDeltaSinQueue(donors, current, delta, requiredCost).allocation;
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
  /** Optional FIFO queue of allocated donor unitIds (`auto-filled` prefix followed by `manual` clicks). */
  donorOrder?: readonly string[];
  /** Number of leading entries in `donorOrder` that were auto-filled (always evicted before manual clicks). */
  autoFilledCount?: number;
}

export interface SinDonorAdjustResult {
  allocation: Record<string, number>;
  requiredCost: number;
  bumped: boolean;
  swapped: boolean;
  donorOrder: string[];
  autoFilledCount: number;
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
 * Pure donor Sin adjustment with soft-autofill FIFO auto-swap & optional variable-cost auto-bump:
 * - `delta === -1` (or clicking an already-allocated chip): removes the most recent `clickedUnitId`
 *   entry from `donorOrder` (`1/3 -> 0/3`) without lowering `requiredCost` or auto-reassigning.
 * - `delta === 1` (or clicking an unallocated chip):
 *   - If `totalAllocated < requiredCost`: appends `clickedUnitId` to `donorOrder` (manual pip).
 *   - Else if `canAutoBumpSinCost(...)` holds (`maxSinCost > requiredCost`): auto-increments
 *     `requiredCost` by `sinCostStep` (`1 -> 2 -> 3`) and allocates the new Sin from `clickedUnitId`.
 *   - Else if `totalAllocated === requiredCost` and `requiredCost > 0` and another donor holds a pip
 *     in `donorOrder`: evicts the FIRST (oldest) entry with `unitId !== clickedUnitId` (always evicting
 *     auto-filled pips ahead of manual clicks) and pushes `clickedUnitId` to the back of `donorOrder`.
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
  const reconciled = reconcileSinDonorQueue(
    donors,
    needed,
    current,
    opts?.donorOrder,
    opts?.autoFilledCount
  );
  const donorOrder = [...reconciled.donorOrder];
  let autoCount = reconciled.autoFilledCount;
  const target = donors.find((d) => d.unitId === clickedUnitId);
  if (!target || needed <= 0) {
    return {
      allocation: reconciled.allocation,
      requiredCost: needed,
      bumped: false,
      swapped: false,
      donorOrder,
      autoFilledCount: autoCount,
    };
  }

  const avail = Math.max(0, Math.round(target.sinCount));
  const curVal = reconciled.allocation[clickedUnitId] ?? 0;
  const totalAllocated = donorOrder.length;
  const remaining = Math.max(0, needed - totalAllocated);

  const dir: 1 | -1 =
    delta === 1 || delta === -1 ? delta : curVal > 0 ? -1 : 1;

  if (dir === -1) {
    const dropIdx = donorOrder.lastIndexOf(clickedUnitId);
    if (dropIdx >= 0) {
      donorOrder.splice(dropIdx, 1);
      if (dropIdx < autoCount) {
        autoCount = Math.max(0, autoCount - 1);
      }
    }
    return {
      allocation: donorOrderToAllocation(donors, donorOrder),
      requiredCost: needed,
      bumped: false,
      swapped: false,
      donorOrder,
      autoFilledCount: autoCount,
    };
  }

  // dir === 1
  const roomOnDonor = Math.max(0, avail - curVal);
  if (roomOnDonor <= 0) {
    return {
      allocation: reconciled.allocation,
      requiredCost: needed,
      bumped: false,
      swapped: false,
      donorOrder,
      autoFilledCount: autoCount,
    };
  }

  if (remaining > 0) {
    donorOrder.push(clickedUnitId);
    return {
      allocation: donorOrderToAllocation(donors, donorOrder),
      requiredCost: needed,
      bumped: false,
      swapped: false,
      donorOrder,
      autoFilledCount: autoCount,
    };
  }

  // totalAllocated === needed: auto-bump variable Sin Cost up to maxSinCost if eligible
  const step = Math.max(1, Math.round(opts?.sinCostStep ?? 1));
  if (canAutoBumpSinCost(donors, needed, reconciled.allocation, opts)) {
    const nextRequired = needed + step;
    const addFromClicked = Math.min(roomOnDonor, step);
    for (let i = 0; i < addFromClicked; i++) {
      donorOrder.push(clickedUnitId);
    }
    return {
      allocation: donorOrderToAllocation(donors, donorOrder),
      requiredCost: nextRequired,
      bumped: true,
      swapped: false,
      donorOrder,
      autoFilledCount: autoCount,
    };
  }

  // Fixed cost (or already at maxSinCost): 1-click FIFO donor auto-swap
  const evictIdx = donorOrder.findIndex((uid) => uid !== clickedUnitId);
  if (evictIdx >= 0) {
    donorOrder.splice(evictIdx, 1);
    if (evictIdx < autoCount) {
      autoCount = Math.max(0, autoCount - 1);
    }
    donorOrder.push(clickedUnitId);
    return {
      allocation: donorOrderToAllocation(donors, donorOrder),
      requiredCost: needed,
      bumped: false,
      swapped: true,
      donorOrder,
      autoFilledCount: autoCount,
    };
  }

  return {
    allocation: reconciled.allocation,
    requiredCost: needed,
    bumped: false,
    swapped: false,
    donorOrder,
    autoFilledCount: autoCount,
  };
}

/**
 * Pure manual donor Sin adjustment with FIFO auto-swap when at capacity:
 * - `delta === -1` (or clicking an allocated chip): decrements ONLY `clickedUnitId` by 1 (`1/3 -> 0/3`) with ZERO auto-reassignment.
 * - `delta === 1` (or clicking an unallocated chip): allocates 1 Sin from `clickedUnitId`, auto-bumping variable cost if eligible or FIFO-swapping out the oldest other donor pip when `totalAllocated === requiredCost`.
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
  donorOrder?: readonly string[];
  autoFilledCount?: number;
  label?: string;
  compact?: boolean;
  shortfallPrompt?: string | null;
  /** When true (e.g. Brand of Moloch Infanticide), renders a FREE [MAX] banner with 0 marker cost. */
  freeByBrandOfMoloch?: boolean;
}

/**
 * Renders a compact 1-row positive manual Sin Donor Chip bar:
 * `Allocated: X / Y Sin • Pool: Z Sin  [PR 1/3]  [SR 2/4]  [YF2 0/2]`
 * Clicking an allocated chip or `−` decrements ONLY that donor (zero auto-reassignment).
 * Clicking an unallocated chip or `+` allocates from that donor — auto-bumping variable cost
 * up to `maxSinCost` or FIFO-swapping out the oldest other donor pip when `totalAllocated === cost`.
 */
export function renderSinDonorChipsHtml(
  opts: SinDonorChipPickerOptions
): string {
  const { groupKey, donors, cost, label, compact = false } = opts;
  const cleanLabel = label ? stripTrailingSinCostSuffix(label) : "";
  if (opts.freeByBrandOfMoloch) {
    const header = `${
      cleanLabel ? `${cleanLabel} • ` : ""
    }🔥 FREE [MAX] • Brand of Moloch (0 Sin/Blood)`;
    return `
      <div class="sin-donor-bar ${compact ? "is-compact" : ""} is-complete" data-sin-group="${escapeHtml(
      groupKey
    )}">
        <span class="sin-donor-pool ok">${escapeHtml(header)}</span>
      </div>
    `;
  }
  const needed = Math.max(0, Math.round(cost));
  if (needed <= 0) return "";

  const step = Math.max(1, Math.round(opts.sinCostStep ?? 1));
  const maxCost = Math.max(needed, Math.round(opts.maxSinCost ?? needed));
  const totalPool = donors.reduce((s, d) => s + Math.max(0, Math.round(d.sinCount)), 0);
  const reconciled = reconcileSinDonorQueue(
    donors,
    needed,
    opts.allocation,
    opts.donorOrder,
    opts.autoFilledCount
  );
  const clamped = reconciled.allocation;
  const donorOrder = reconciled.donorOrder;
  const totalAllocated = donorOrder.length;
  const isComplete = totalAllocated === needed;
  const canAfford = totalPool >= needed;
  const canBump =
    isComplete && needed + step <= maxCost && totalPool >= needed + step;
  const unitWord = donors.some((d) => d.markerId === "blood") ? "Blood" : "Sin";
  const headerText = `${
    cleanLabel ? `${cleanLabel} • ` : ""
  }Allocated: ${totalAllocated} / ${needed} ${unitWord} • Pool: ${totalPool} ${unitWord}`;

  if (donors.length === 0) {
    const prompt = opts.shortfallPrompt ?? `Need ${needed} ${unitWord} (0 in pool)`;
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
      const canSwap =
        needed > 0 &&
        remaining === 0 &&
        !canBump &&
        spend < avail &&
        donorOrder.some((uid) => uid !== d.unitId);
      const canInc = spend < avail && (remaining > 0 || canBump || canSwap);
      const incTitle =
        remaining === 0 && canBump && spend < avail
          ? `Raise cost to ${needed + step} Sin and allocate from [${d.code}]`
          : canSwap
          ? `Swap 1 Sin onto [${d.code}] (replaces oldest other donor)`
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
          : canSwap
          ? `swap 1 Sin onto [${d.code}]`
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
            <strong>${d.donorSource === "stowed_offboard" ? "🦷 " : ""}${escapeHtml(d.code)}</strong>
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
 * Supports optional variable-cost auto-bump & FIFO donor auto-swap via `donorOrder`.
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
    donorOrder?: readonly string[];
    autoFilledCount?: number;
    onChange: (
      nextAllocation: Record<string, number>,
      nextRequiredCost?: number,
      nextQueue?: SinDonorQueueState
    ) => void;
    onAutoBumpRequiredCost?: (
      newRequiredCost: number,
      nextAllocation: Record<string, number>,
      nextQueue?: SinDonorQueueState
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
    donorOrder,
    autoFilledCount,
    onChange,
    onAutoBumpRequiredCost,
  } = opts;
  const bumpOpts: SinDonorAutoBumpOptions = {
    maxSinCost,
    sinCostStep,
    donorOrder,
    autoFilledCount,
  };

  const applyResult = (res: SinDonorAdjustResult): void => {
    const nextQueue: SinDonorQueueState = {
      donorOrder: res.donorOrder,
      autoFilledCount: res.autoFilledCount,
    };
    if (res.bumped) {
      onAutoBumpRequiredCost?.(res.requiredCost, res.allocation, nextQueue);
    }
    onChange(res.allocation, res.requiredCost, nextQueue);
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
