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

export class XcomHoverCard {
  private container: HTMLElement;
  private cardEl: HTMLDivElement;
  private dragCtrl: DraggableController;

  private pinned = false;
  private docked = false;
  private dockMountEl: HTMLElement | null = null;
  private targetLocked = false;
  private lastPreview: CombatPreviewContext | null = null;

  constructor(canvasStageContainer: HTMLElement) {
    this.container = canvasStageContainer;
    this.cardEl = document.createElement("div");
    this.cardEl.className = "xcom-hover-card is-interactive hidden";
    this.cardEl.setAttribute("aria-hidden", "true");
    this.container.appendChild(this.cardEl);

    // Stop canvas clicks/drags when interacting with the viewport-fixed preview card
    this.cardEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    this.cardEl.addEventListener("wheel", (e) => {
      e.stopPropagation();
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
        if (this.docked) {
          this.dragCtrl.resetPosition();
          return;
        }
        this.pinned = true;
        this.syncInteractiveState();
      },
      onReset: () => {
        this.pinned = false;
        this.syncInteractiveState();
        if (
          !this.docked &&
          this.lastPreview &&
          !this.cardEl.classList.contains("hidden")
        ) {
          this.applyDockedViewportPosition();
        }
      },
    });
  }

  getRootEl(): HTMLDivElement {
    return this.cardEl;
  }

  isDocked(): boolean {
    return this.docked;
  }

  /**
   * Re-parents the single XcomHoverCard DOM element into a docked container (Left Tactical Dock)
   * or restores it to the floating canvas stage container, guaranteeing zero duplicate cards.
   */
  setDockMount(dockSlotEl: HTMLElement | null): void {
    if (this.dockMountEl === dockSlotEl) return;
    this.dockMountEl = dockSlotEl;
    this.docked = Boolean(dockSlotEl);

    if (dockSlotEl) {
      this.pinned = false;
      this.dragCtrl.resetPosition();
      this.cardEl.style.left = "";
      this.cardEl.style.top = "";
      this.cardEl.classList.add("is-docked");
      dockSlotEl.appendChild(this.cardEl);
    } else {
      this.cardEl.classList.remove("is-docked");
      this.container.appendChild(this.cardEl);
      if (this.lastPreview && !this.cardEl.classList.contains("hidden")) {
        this.applyDockedViewportPosition();
      }
    }
    this.syncInteractiveState();
  }

  isPinned(): boolean {
    return !this.docked && this.pinned;
  }

  isInteractive(): boolean {
    return !this.cardEl.classList.contains("hidden");
  }

  togglePin(): boolean {
    if (this.docked) return false;
    if (this.pinned || this.dragCtrl.isCustomPositioned()) {
      this.pinned = false;
      this.dragCtrl.resetPosition();
      this.syncInteractiveState();
      if (this.lastPreview && !this.cardEl.classList.contains("hidden")) {
        this.applyDockedViewportPosition();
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
    return true;
  }

  hide(): void {
    this.cardEl.classList.add("hidden");
    this.cardEl.setAttribute("aria-hidden", "true");
  }

  resetAndHide(): void {
    this.pinned = false;
    this.targetLocked = false;
    this.lastPreview = null;
    this.dragCtrl.resetPosition();
    this.syncInteractiveState();
    this.hide();
  }

  private syncInteractiveState(): void {
    const visible = !this.cardEl.classList.contains("hidden");
    this.cardEl.classList.toggle("is-interactive", visible);
    this.cardEl.classList.toggle(
      "is-pinned",
      this.pinned || this.dragCtrl.isCustomPositioned()
    );
    this.cardEl.setAttribute("aria-hidden", visible ? "false" : "true");

    const pinBtn = this.cardEl.querySelector<HTMLButtonElement>("[data-xcom-pin]");
    if (pinBtn) {
      const active = this.pinned || this.dragCtrl.isCustomPositioned();
      pinBtn.classList.toggle("active", active);
      pinBtn.title = active
        ? "Reset card to docked top-right margin (P)"
        : "Keep card visible across mouse-out (P)";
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

    if (!preview || (!preview.targetUnit && !preview.targetPoint)) {
      this.targetLocked = false;
      this.syncInteractiveState();
      this.hide();
      return;
    }

    this.lastPreview = preview;
    this.targetLocked = Boolean(pos?.targetLocked);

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
            ? "📌 Pinned — drag header to move • [P] or ↺ to re-dock"
            : "Docked top-right — drag header to move • Esc/Right-Click to cancel"
        }</div>
      `;
      this.cardEl.classList.remove("hidden");
      this.syncInteractiveState();
      this.applyDockedViewportPosition();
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

    const targetZ = preview.targetUnit
      ? preview.targetUnit.state.z
      : preview.targetPoint?.z ?? 0;
    const elevDelta = preview.attackerState.z - targetZ;
    const hasElevAdvantage = preview.actionModifiers.some(
      (m) => /elevat/i.test(m.label) && m.value > 0
    );
    const elevLabel =
      Math.abs(elevDelta) < 0.05
        ? `ELEV 0"`
        : `ELEV ${elevDelta > 0 ? "+" : ""}${elevDelta.toFixed(1)}"`;
    const elevTag = `<span class="xcom-tag ${
      hasElevAdvantage ? "good" : "neutral"
    }">${escapeHtml(elevLabel)}</span>`;

    const hitPct = odds ? formatOddsPercent(odds.action.hitProb) : "100%";
    const critPct = odds ? formatOddsPercent(odds.action.critProb) : "0%";
    const downPct = odds ? formatOddsPercent(odds.downProb) : "0%";
    const regDownPct = odds ? formatOddsPercent(odds.regularDownProb) : "0%";
    const stripToughPct = odds ? formatOddsPercent(odds.stripToughProb) : "0%";
    const killPct = odds ? formatOddsPercent(odds.outOfActionProb) : "0%";
    const minorPct = odds ? formatOddsPercent(odds.minorHitProb) : "0%";
    const hasUnspentTough = Boolean(targetDefense?.hasUnspentTough);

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
        `<span class="xcom-alert bloodbath">🩸 Bloodbath Available → ${
          hasUnspentTough
            ? `Strip Tough ${formatOddsPercent(
                odds.bloodbathComparison.stripToughProb
              )} / Down ${formatOddsPercent(odds.bloodbathComparison.downProb)}`
            : `Kill ${formatOddsPercent(
                odds.bloodbathComparison.outOfActionProb
              )} / Down ${formatOddsPercent(odds.bloodbathComparison.downProb)}`
        }</span>`
      );
    }

    const footerHint = this.docked
      ? this.targetLocked
        ? "🎯 Target Locked — adjust modifiers below & Roll"
        : "Live sightline odds — click target to lock"
      : isPinnedNow
      ? "📌 Fixed position — drag header to move • ↺ to re-dock"
      : this.targetLocked
      ? "🎯 Target Locked — drag header to move • Esc/Right-Click to exit"
      : "Click target to lock • Drag header to move • Esc/Right-Click to exit";

    const downSubHtml = hasUnspentTough
      ? `<span class="xcom-odd-sub">7–8: ${regDownPct} • Minor ${minorPct}</span>`
      : `<span class="xcom-odd-sub">Minor ${minorPct}</span>`;

    const killBoxHtml = hasUnspentTough
      ? `
        <div class="xcom-odd-box kill tough-active">
          <span class="xcom-odd-lbl">KILL (OoA)</span>
          <strong class="xcom-odd-val">${killPct}</strong>
          <span class="xcom-strip-tough-pill">🛡 STRIP TOUGH: ${stripToughPct}</span>
        </div>
      `
      : `
        <div class="xcom-odd-box kill">
          <span class="xcom-odd-lbl">KILL (OoA)</span>
          <strong class="xcom-odd-val">${killPct}</strong>
          <span class="xcom-odd-sub">${
            targetDefense?.isGolem ? "🗿 GOLEM" : "Lethal"
          }</span>
        </div>
      `;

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
          ${elevTag}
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
          ${downSubHtml}
        </div>
        ${killBoxHtml}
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
    this.applyDockedViewportPosition();
  }

  /**
   * Anchors the sightline / odds preview card strictly in fixed viewport coordinates
   * (top-right canvas margin, below TurnHud/ActivationRibbon & LoS slice if open) so
   * dragging, panning, or zooming the battlefield map NEVER moves the card.
   */
  private applyDockedViewportPosition(): void {
    if (this.docked) {
      this.cardEl.style.left = "";
      this.cardEl.style.top = "";
      return;
    }
    if (this.dragCtrl.isCustomPositioned()) {
      this.dragCtrl.clampIntoBounds();
      return;
    }

    const stageRect = this.container.getBoundingClientRect();
    const cardRect = this.cardEl.getBoundingClientRect();
    const cardW = cardRect.width || 300;
    const cardH = cardRect.height || 190;

    let minTop = 14;
    const topHudEl = this.container.querySelector<HTMLElement>("#top-center-hud");
    if (topHudEl) {
      const r = topHudEl.getBoundingClientRect();
      if (r.height > 4) {
        minTop = Math.max(minTop, r.bottom - stageRect.top + 10);
      }
    }

    const losHudEl = this.container.querySelector<HTMLElement>(
      ".los-hud-card:not(.hidden)"
    );
    if (losHudEl) {
      const r = losHudEl.getBoundingClientRect();
      if (r.height > 4 && r.right > stageRect.right - cardW - 32) {
        minTop = Math.max(minTop, r.bottom - stageRect.top + 10);
      }
    }

    const minLeft = 14;
    const maxLeft = Math.max(minLeft, stageRect.width - cardW - 14);
    const maxTop = Math.max(minTop, stageRect.height - cardH - 84);

    const dockedLeft = maxLeft;
    const dockedTop = Math.max(minTop, Math.min(maxTop, minTop));

    this.cardEl.style.left = `${Math.round(dockedLeft)}px`;
    this.cardEl.style.top = `${Math.round(dockedTop)}px`;
  }
}
