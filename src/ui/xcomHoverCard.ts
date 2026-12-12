import { formatSignedInt } from "../engine/dice";
import { formatOddsPercent } from "../engine/diceOdds";
import type { Point2D } from "../engine/types";
import type { CombatPreviewContext } from "../rulesets/v1_0";
import { makeDraggable, type DraggableController } from "./draggable";

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface XcomHoverPositionInput {
  cursorScreen: Point2D | null;
  attackerScreen?: Point2D | null;
  targetScreen?: Point2D | null;
  targetLocked?: boolean;
}

function pointToSegmentDist2D(p: Point2D, a: Point2D, b: Point2D): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq)
  );
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function rectIntersectionArea(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number }
): number {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return w * h;
}

export class XcomHoverCard {
  private container: HTMLElement;
  private cardEl: HTMLDivElement;
  private dragCtrl: DraggableController;

  private pinned = false;
  private targetLocked = false;
  private lastPos: XcomHoverPositionInput | null = null;
  private lastPreview: CombatPreviewContext | null = null;

  constructor(canvasStageContainer: HTMLElement) {
    this.container = canvasStageContainer;
    this.cardEl = document.createElement("div");
    this.cardEl.className = "xcom-hover-card hidden";
    this.cardEl.setAttribute("aria-hidden", "true");
    this.container.appendChild(this.cardEl);

    // Stop canvas clicks/drags when interacting with a pinned or target-locked card
    this.cardEl.addEventListener("pointerdown", (e) => {
      if (this.isInteractive()) {
        e.stopPropagation();
      }
    });
    this.cardEl.addEventListener("wheel", (e) => {
      if (this.isInteractive()) {
        e.stopPropagation();
      }
    });
    this.cardEl.addEventListener("click", (e) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (!target) return;
      if (target.closest("[data-xcom-pin]")) {
        e.preventDefault();
        e.stopPropagation();
        this.togglePin();
      }
    });

    this.dragCtrl = makeDraggable(this.cardEl, ".xcom-head", {
      boundsEl: this.container,
      paddingPx: 10,
      onDragStart: () => {
        this.pinned = true;
        this.syncInteractiveState();
      },
      onReset: () => {
        this.pinned = false;
        this.syncInteractiveState();
        if (this.lastPos && this.lastPreview && !this.cardEl.classList.contains("hidden")) {
          this.update(this.lastPos, this.lastPreview);
        }
      },
    });
  }

  isPinned(): boolean {
    return this.pinned;
  }

  isInteractive(): boolean {
    return this.pinned || this.targetLocked || this.dragCtrl.isCustomPositioned();
  }

  togglePin(): boolean {
    if (this.pinned || this.dragCtrl.isCustomPositioned()) {
      this.pinned = false;
      this.dragCtrl.resetPosition();
      this.syncInteractiveState();
      if (this.lastPos && this.lastPreview && !this.cardEl.classList.contains("hidden")) {
        this.update(this.lastPos, this.lastPreview);
      }
      return false;
    }

    this.pinned = true;
    if (!this.cardEl.classList.contains("hidden")) {
      const stageRect = this.container.getBoundingClientRect();
      const cardRect = this.cardEl.getBoundingClientRect();
      if (cardRect.width > 0 && stageRect.width > 0) {
        this.dragCtrl.setAbsolutePosition(
          cardRect.left - stageRect.left,
          cardRect.top - stageRect.top
        );
      }
    }
    this.syncInteractiveState();
    if (this.lastPos && this.lastPreview && !this.cardEl.classList.contains("hidden")) {
      this.update(this.lastPos, this.lastPreview);
    }
    return true;
  }

  hide(): void {
    this.cardEl.classList.add("hidden");
  }

  resetAndHide(): void {
    this.pinned = false;
    this.targetLocked = false;
    this.lastPos = null;
    this.lastPreview = null;
    this.dragCtrl.resetPosition();
    this.syncInteractiveState();
    this.hide();
  }

  private syncInteractiveState(): void {
    const interactive = this.isInteractive();
    this.cardEl.classList.toggle("is-interactive", interactive);
    this.cardEl.classList.toggle(
      "is-pinned",
      this.pinned || this.dragCtrl.isCustomPositioned()
    );
    this.cardEl.setAttribute("aria-hidden", interactive ? "false" : "true");

    const pinBtn = this.cardEl.querySelector<HTMLButtonElement>("[data-xcom-pin]");
    if (pinBtn) {
      const active = this.pinned || this.dragCtrl.isCustomPositioned();
      pinBtn.classList.toggle("active", active);
      pinBtn.title = active
        ? "Unpin odds card (P) — resume auto-offset"
        : "Pin odds card in place (P) — drag header to move";
    }
  }

  update(
    posInput: Point2D | XcomHoverPositionInput | null,
    preview: CombatPreviewContext | null
  ): void {
    const pos: XcomHoverPositionInput | null = !posInput
      ? null
      : "cursorScreen" in posInput
      ? posInput
      : { cursorScreen: posInput };

    const anchorScreen = pos?.targetScreen ?? pos?.cursorScreen ?? null;
    if (
      !pos ||
      !anchorScreen ||
      !preview ||
      (!preview.targetUnit && !preview.targetPoint)
    ) {
      this.targetLocked = false;
      this.syncInteractiveState();
      this.hide();
      return;
    }

    this.lastPos = pos;
    this.lastPreview = preview;
    this.targetLocked = Boolean(pos.targetLocked);

    const { action, legality, cover, odds, targetDefense, blastPreview } =
      preview;

    const targetTitle = preview.targetUnit
      ? `[${preview.targetUnit.profile.code}] ${preview.targetUnit.profile.name}`
      : preview.targetPoint
      ? `Ground Point (${preview.targetPoint.x.toFixed(1)}", ${preview.targetPoint.y.toFixed(1)}")`
      : "Target";

    const isPinnedNow = this.pinned || this.dragCtrl.isCustomPositioned();
    const headerControlsHtml = `
      <div class="xcom-pin-controls">
        <button
          type="button"
          class="mini-btn xcom-pin-btn ${isPinnedNow ? "active" : ""}"
          data-xcom-pin
          title="${
            isPinnedNow
              ? "Unpin odds card (P) — resume auto-offset"
              : "Pin odds card in place (P) — drag header to move"
          }"
        >📌</button>
        <button
          type="button"
          class="mini-btn drag-reset-btn"
          data-drag-reset
          title="Reset position &amp; unpin (or double-click header)"
        >↺</button>
      </div>
    `;

    if (!legality.legal) {
      this.cardEl.innerHTML = `
        <div class="xcom-head illegal draggable-handle">
          <div class="xcom-title-with-grip">
            <span class="drag-grip" aria-hidden="true">⠿</span>
            <div class="xcom-wpn">${escapeHtml(action.shortLabel)} → ${escapeHtml(
        targetTitle
      )}</div>
          </div>
          <div class="xcom-head-tags">
            <span class="xcom-tag bad">ILLEGAL</span>
            ${headerControlsHtml}
          </div>
        </div>
        <div class="xcom-illegal-reason">⛔ ${escapeHtml(
          legality.reason ?? "Invalid target"
        )}</div>
        <div class="xcom-click-hint">${
          isPinnedNow
            ? "📌 Pinned — drag header to move • [P] to unpin"
            : "Press [P] to pin &amp; drag preview card"
        }</div>
      `;
      this.cardEl.classList.remove("hidden");
      this.syncInteractiveState();
      this.applyPosition(anchorScreen, pos.attackerScreen ?? null);
      return;
    }

    const rangeBadge = action.isMeleeAttack
      ? `MELEE ${legality.gap3D.toFixed(2)}"`
      : action.isPistolInMelee
      ? `PISTOL ${legality.gap3D.toFixed(2)}"`
      : `${legality.gap3D.toFixed(1)}" ${
          legality.isLongRange ? "LONG" : "SHORT"
        }`;

    const coverTag = cover.hasCover
      ? `<span class="xcom-tag warn">${
          action.isMeleeAttack ? "OBSTACLE" : "COVER"
        }</span>`
      : `<span class="xcom-tag good">${legality.losStatus}</span>`;

    const hitPct = odds ? formatOddsPercent(odds.action.hitProb) : "100%";
    const critPct = odds ? formatOddsPercent(odds.action.critProb) : "0%";
    const downPct = odds ? formatOddsPercent(odds.downProb) : "0%";
    const killPct = odds ? formatOddsPercent(odds.outOfActionProb) : "0%";
    const minorPct = odds ? formatOddsPercent(odds.minorHitProb) : "0%";

    const pills: string[] = [];
    for (const m of preview.actionModifiers) {
      const cls = m.value > 0 ? "pos" : "neg";
      pills.push(
        `<span class="xcom-mod-pill ${cls}">${escapeHtml(
          m.label
        )} ${formatSignedInt(m.value)}D</span>`
      );
    }
    if (preview.taediumIsOn) {
      pills.push(
        `<span class="xcom-mod-pill warn">⚡ Taedium +${preview.taediumSinGain} Sin (RISKY)</span>`
      );
    }
    if (targetDefense) {
      for (const im of targetDefense.injuryModifiers) {
        const cls = im.value > 0 ? "pos" : "neg";
        pills.push(
          `<span class="xcom-mod-pill ${cls}">${escapeHtml(
            im.label
          )} ${formatSignedInt(im.value)} InjD</span>`
        );
      }
      const flat = targetDefense.netInjuryOnNormal.netFlatMod;
      if (flat !== 0) {
        pills.push(
          `<span class="xcom-mod-pill ${flat > 0 ? "pos" : "neg"}">Net Flat ${formatSignedInt(
            flat
          )}${
            targetDefense.netInjuryOnNormal.wasCappedAtArmourCap ? " (Cap)" : ""
          }</span>`
        );
      }
    }
    if (action.parsed.hasFire && !targetDefense?.negatesFire) {
      pills.push(`<span class="xcom-mod-pill warn">FIRE +1 Blood</span>`);
    }
    if (action.parsed.hasGas && !targetDefense?.negatesGas) {
      pills.push(`<span class="xcom-mod-pill warn">GAS +1 Blood</span>`);
    }
    if (action.parsed.hasShrapnel && !targetDefense?.negatesShrapnel) {
      pills.push(`<span class="xcom-mod-pill warn">SHRAPNEL +1 Blood</span>`);
    }

    const alerts: string[] = [];
    if (preview.divingChargeBonusActive) {
      alerts.push(
        `<span class="xcom-alert good">🦅 Diving Charge Armed (+1D Melee)</span>`
      );
    }
    if (preview.targetLedgeDrop) {
      alerts.push(
        `<span class="xcom-alert warn">⚠ Ledge ≤1.0" (−${preview.targetLedgeDrop.dropInches.toFixed(
          1
        )}" Fall on Down)</span>`
      );
    }
    if (legality.shootingIntoMelee.applies) {
      alerts.push(
        `<span class="xcom-alert warn">⚠ Into Melee: 50% Friendly Redirect</span>`
      );
    }
    if (odds && odds.action.fumbleProb > 0) {
      alerts.push(
        `<span class="xcom-alert bad">💥 Fumble ${formatOddsPercent(
          odds.action.fumbleProb
        )}</span>`
      );
    }
    if (odds && odds.action.riskyEndActivationProb > 0) {
      alerts.push(
        `<span class="xcom-alert warn">⚡ Risky End ${formatOddsPercent(
          odds.action.riskyEndActivationProb
        )}</span>`
      );
    }
    if (blastPreview && blastPreview.hits.length > 0) {
      const enemyCnt = blastPreview.hits.filter(
        (h) => !h.isFriendlyToAttacker
      ).length;
      const friendlyCnt = blastPreview.hits.filter(
        (h) => h.isFriendlyToAttacker
      ).length;
      const chainCnt = blastPreview.hits.filter(
        (h) => h.isMeleeChainSplash
      ).length;
      alerts.push(
        `<span class="xcom-alert ${
          friendlyCnt > 0 ? "bad" : "good"
        }">💥 Blast: ${enemyCnt} Enemy${
          friendlyCnt > 0
            ? ` + ${friendlyCnt} Friendly${
                chainCnt > 0 ? ` (${chainCnt} via 1" Melee)` : ""
              }`
            : ""
        }</span>`
      );
    }
    if (odds?.bloodbathComparison) {
      alerts.push(
        `<span class="xcom-alert bloodbath">🩸 Bloodbath Available → Kill ${formatOddsPercent(
          odds.bloodbathComparison.outOfActionProb
        )} / Down ${formatOddsPercent(odds.bloodbathComparison.downProb)}</span>`
      );
    }

    const footerHint = isPinnedNow
      ? "📌 Pinned — drag header to move • [P] or ↺ to unpin"
      : this.targetLocked
      ? "🎯 Target Locked — drag header to reposition • [P] to pin"
      : "Click target to lock • Press [P] to pin &amp; drag card";

    this.cardEl.innerHTML = `
      <div class="xcom-head draggable-handle">
        <div class="xcom-title-with-grip">
          <span class="drag-grip" aria-hidden="true">⠿</span>
          <div class="xcom-title-col">
            <div class="xcom-wpn">${escapeHtml(action.shortLabel)}</div>
            <div class="xcom-tgt">→ ${escapeHtml(targetTitle)}</div>
          </div>
        </div>
        <div class="xcom-head-tags">
          <span class="xcom-tag neutral">${escapeHtml(rangeBadge)}</span>
          ${coverTag}
          ${headerControlsHtml}
        </div>
      </div>

      <div class="xcom-odds-grid">
        <div class="xcom-odd-box hit">
          <span class="xcom-odd-lbl">HIT${
            preview.proudStandardActive ? " (11+ CRIT)" : ""
          }</span>
          <strong class="xcom-odd-val">${hitPct}</strong>
          <span class="xcom-odd-sub">Crit ${critPct}</span>
        </div>
        <div class="xcom-odd-box down">
          <span class="xcom-odd-lbl">DOWN</span>
          <strong class="xcom-odd-val">${downPct}</strong>
          <span class="xcom-odd-sub">Minor ${minorPct}</span>
        </div>
        <div class="xcom-odd-box kill">
          <span class="xcom-odd-lbl">KILL (OoA)</span>
          <strong class="xcom-odd-val">${killPct}</strong>
          <span class="xcom-odd-sub">${
            targetDefense?.hasUnspentTough
              ? "🛡 TOUGH"
              : targetDefense?.isGolem
              ? "🗿 GOLEM"
              : "Lethal"
          }</span>
        </div>
      </div>

      ${
        pills.length > 0
          ? `<div class="xcom-pills-wrap">${pills.join("")}</div>`
          : ""
      }
      ${
        alerts.length > 0
          ? `<div class="xcom-alerts-wrap">${alerts.join("")}</div>`
          : ""
      }
      <div class="xcom-click-hint">${footerHint}</div>
    `;

    this.cardEl.classList.remove("hidden");
    this.syncInteractiveState();
    this.applyPosition(anchorScreen, pos.attackerScreen ?? null);
  }

  private applyPosition(
    anchorScreen: Point2D,
    attackerScreen: Point2D | null
  ): void {
    if (this.pinned || this.dragCtrl.isCustomPositioned()) {
      this.dragCtrl.clampIntoBounds();
      return;
    }

    const stageRect = this.container.getBoundingClientRect();
    const cardRect = this.cardEl.getBoundingClientRect();
    const cardW = cardRect.width || 292;
    const cardH = cardRect.height || 184;

    const minLeft = 14;
    const maxLeft = Math.max(minLeft, stageRect.width - cardW - 14);
    const minTop = 52;
    const maxTop = Math.max(minTop, stageRect.height - cardH - 82);

    // Compute active sightline unit vector u (attacker -> target)
    let ux = 1;
    let uy = 0;
    if (attackerScreen) {
      const dx = anchorScreen.x - attackerScreen.x;
      const dy = anchorScreen.y - attackerScreen.y;
      const len = Math.hypot(dx, dy);
      if (len > 4) {
        ux = dx / len;
        uy = dy / len;
      }
    }

    // Two unit normals perpendicular to the sightline ray
    const n1 = { x: -uy, y: ux };
    const n2 = { x: uy, y: -ux };

    // Clearance distance from target center to card center along any unit dir d
    const clearanceAlong = (d: Point2D, extraPx: number): number =>
      extraPx + 0.5 * (Math.abs(d.x) * cardW + Math.abs(d.y) * cardH);

    // Optional obstacle check against open Combat Resolution Panel
    const combatPanelEl = this.container.querySelector<HTMLElement>(
      "#combat-resolution-panel:not(.hidden)"
    );
    const combatRectLocal = combatPanelEl
      ? (() => {
          const r = combatPanelEl.getBoundingClientRect();
          return {
            left: r.left - stageRect.left,
            top: r.top - stageRect.top,
            right: r.right - stageRect.left,
            bottom: r.bottom - stageRect.top,
          };
        })()
      : null;

    const dPerp1 = clearanceAlong(n1, 58);
    const dPerp2 = clearanceAlong(n2, 58);
    const dForward = clearanceAlong({ x: ux, y: uy }, 66);

    const candidateCenters: Point2D[] = [
      // 1 & 2: Perpendicular to sightline + stepped slightly forward past the target cluster
      {
        x: anchorScreen.x + n1.x * dPerp1 + ux * 28,
        y: anchorScreen.y + n1.y * dPerp1 + uy * 28,
      },
      {
        x: anchorScreen.x + n2.x * dPerp2 + ux * 28,
        y: anchorScreen.y + n2.y * dPerp2 + uy * 28,
      },
      // 3: Directly beyond target along sightline extension (away from ray segment)
      {
        x: anchorScreen.x + ux * dForward,
        y: anchorScreen.y + uy * dForward,
      },
      // 4 & 5: Perpendicular slightly behind target
      {
        x: anchorScreen.x + n1.x * dPerp1 - ux * 28,
        y: anchorScreen.y + n1.y * dPerp1 - uy * 28,
      },
      {
        x: anchorScreen.x + n2.x * dPerp2 - ux * 28,
        y: anchorScreen.y + n2.y * dPerp2 - uy * 28,
      },
    ];

    let bestLeft = Math.max(minLeft, Math.min(maxLeft, anchorScreen.x + 48));
    let bestTop = Math.max(minTop, Math.min(maxTop, anchorScreen.y - cardH * 0.5));
    let bestPenalty = Number.POSITIVE_INFINITY;

    const segStart = attackerScreen ?? anchorScreen;

    for (let idx = 0; idx < candidateCenters.length; idx++) {
      const c = candidateCenters[idx];
      const rawLeft = c.x - cardW * 0.5;
      const rawTop = c.y - cardH * 0.5;
      const clampedLeft = Math.max(minLeft, Math.min(maxLeft, rawLeft));
      const clampedTop = Math.max(minTop, Math.min(maxTop, rawTop));

      const clampShift = Math.hypot(clampedLeft - rawLeft, clampedTop - rawTop);
      const clampedCenter: Point2D = {
        x: clampedLeft + cardW * 0.5,
        y: clampedTop + cardH * 0.5,
      };

      // Penalize sitting over the target cluster (within 54px + half-extent)
      const targetRect = {
        left: anchorScreen.x - 46,
        top: anchorScreen.y - 46,
        right: anchorScreen.x + 46,
        bottom: anchorScreen.y + 46,
      };
      const cardBox = {
        left: clampedLeft,
        top: clampedTop,
        right: clampedLeft + cardW,
        bottom: clampedTop + cardH,
      };
      const targetOverlap = rectIntersectionArea(cardBox, targetRect);

      // Penalize crossing the active sightline ray
      const rayDist = pointToSegmentDist2D(
        clampedCenter,
        segStart,
        anchorScreen
      );
      const minRayClearance = 0.42 * Math.min(cardW, cardH) + 18;
      const rayPenalty =
        rayDist < minRayClearance ? (minRayClearance - rayDist) * 28 : 0;

      // Penalize overlapping the Combat Resolution Panel
      const panelOverlap = combatRectLocal
        ? rectIntersectionArea(cardBox, combatRectLocal)
        : 0;

      const penalty =
        clampShift * 4 +
        targetOverlap * 0.8 +
        rayPenalty +
        panelOverlap * 0.25 +
        idx * 3;

      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestLeft = clampedLeft;
        bestTop = clampedTop;
      }
    }

    this.cardEl.style.left = `${Math.round(bestLeft)}px`;
    this.cardEl.style.top = `${Math.round(bestTop)}px`;
  }
}
