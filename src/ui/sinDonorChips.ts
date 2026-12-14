import {
  reconcileSinDonorAllocation,
  shiftSinDonorSpend,
  type SinDonorCandidate,
} from "../rulesets/v1_0";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface SinDonorChipPickerOptions {
  /** Unique HTML prefix for data attributes so multiple pickers can coexist cleanly. */
  groupKey: string;
  donors: readonly SinDonorCandidate[];
  cost: number;
  allocation: Readonly<Record<string, number>>;
  label?: string;
  compact?: boolean;
}

/**
 * Renders a compact 1-row Sin Donor Chip bar:
 * `Pool: X Sin  [HK: -1/1]  [YF: -1/2]  [SR: 0/2]`
 * Clicking a chip shifts 1 Sin onto/off that donor while keeping the sum equal to `cost`.
 */
export function renderSinDonorChipsHtml(
  opts: SinDonorChipPickerOptions
): string {
  const { groupKey, donors, cost, label, compact = false } = opts;
  const needed = Math.max(0, Math.round(cost));
  if (needed <= 0) return "";

  const totalPool = donors.reduce((s, d) => s + d.sinCount, 0);
  const reconciled = reconcileSinDonorAllocation(donors, needed, opts.allocation);
  const canAfford = totalPool >= needed;
  const showSteppers = needed > 1 && donors.length > 1;

  if (donors.length === 0) {
    return `
      <div class="sin-donor-bar ${compact ? "is-compact" : ""} is-short" data-sin-group="${escapeHtml(
      groupKey
    )}">
        <span class="sin-donor-pool bad">Pool: 0 Sin (Need ${needed})</span>
      </div>
    `;
  }

  const chipsHtml = donors
    .map((d) => {
      const spend = reconciled[d.unitId] ?? 0;
      const active = spend > 0;
      const spendText = spend > 0 ? `−${spend}` : "0";
      const title = `${d.isSelf ? "(Self) " : ""}[${d.code}] ${d.name} — ${
        d.sinCount
      } Sin available (${
        d.nearestEnemyDist < 900
          ? `${d.nearestEnemyDist.toFixed(1)}" to enemy`
          : "no enemies"
      }). Click to shift 1 Sin payment.`;
      return `
        <span class="sin-donor-chip-wrap ${active ? "active" : ""}">
          ${
            showSteppers
              ? `<button type="button" class="sin-donor-nudge" data-sin-nudge-group="${escapeHtml(
                  groupKey
                )}" data-sin-nudge-uid="${escapeHtml(
                  d.unitId
                )}" data-sin-nudge-dir="-1" ${
                  spend <= 0 ? "disabled" : ""
                } title="Shift 1 Sin off [${escapeHtml(d.code)}]">−</button>`
              : ""
          }
          <button
            type="button"
            class="sin-donor-chip ${active ? "active" : ""}"
            data-sin-chip-group="${escapeHtml(groupKey)}"
            data-sin-chip-uid="${escapeHtml(d.unitId)}"
            title="${escapeHtml(title)}"
          >
            <strong>${escapeHtml(d.code)}</strong>
            <span class="sin-donor-spend">${spendText}/${d.sinCount}</span>
          </button>
          ${
            showSteppers
              ? `<button type="button" class="sin-donor-nudge" data-sin-nudge-group="${escapeHtml(
                  groupKey
                )}" data-sin-nudge-uid="${escapeHtml(
                  d.unitId
                )}" data-sin-nudge-dir="1" ${
                  spend >= Math.min(d.sinCount, needed) ? "disabled" : ""
                } title="Shift 1 Sin onto [${escapeHtml(d.code)}]">+</button>`
              : ""
          }
        </span>
      `;
    })
    .join("");

  return `
    <div class="sin-donor-bar ${compact ? "is-compact" : ""} ${
    canAfford ? "" : "is-short"
  }" data-sin-group="${escapeHtml(groupKey)}">
      <span class="sin-donor-pool ${canAfford ? "" : "bad"}" title="Eligible warband Sin pool (DEMONIC / Pride Non Pavebo / Lust rules applied)">
        ${label ? `${escapeHtml(label)} • ` : ""}Pool: ${totalPool} Sin${
    !canAfford ? ` (Need ${needed})` : ""
  }
      </span>
      <div class="sin-donor-chips">${chipsHtml}</div>
    </div>
  `;
}

/**
 * Binds click & `+/-` shift handlers for a rendered Sin Donor Chip bar.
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
        const next = shiftSinDonorSpend(donors, cost, currentAllocation, uid);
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
        const next = shiftSinDonorSpend(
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
