import { formatSignedInt } from "../engine/dice";
import { formatOddsPercent } from "../engine/diceOdds";
import type { Point2D } from "../engine/types";
import type { CombatPreviewContext } from "../rulesets/v1_0";

function stripRedundantDiceParen(label: string): string {
  return label
    .replace(/\s*\(\s*[+-−]?\d+\s*(?:INJURY\s+)?(?:DICE|INJD|D)\s*\)\s*$/i, "")
    .trim();
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ScreenAvoidCircle {
  x: number;
  y: number;
  radius: number;
}

export type XcomAnchorSlot =
  | "right"
  | "left"
  | "top-right"
  | "top-left"
  | "bottom-right"
  | "bottom-left";

export interface XcomHoverPlacementInput {
  cardWidth: number;
  cardHeight: number;
  stageBounds: ScreenRect;
  target: ScreenAvoidCircle;
  attacker?: ScreenAvoidCircle | null;
  hudObstacles?: readonly ScreenRect[];
  edgePaddingPx?: number;
  gapPx?: number;
}

export interface XcomHoverPlacementResult {
  left: number;
  top: number;
  rect: ScreenRect;
  slot: XcomAnchorSlot | "fallback";
  overlapsTarget: boolean;
  overlapsAttacker: boolean;
  overlapsHud: boolean;
}

export function rectsOverlap(a: ScreenRect, b: ScreenRect): boolean {
  return (
    a.left < b.right - 0.5 &&
    a.right > b.left + 0.5 &&
    a.top < b.bottom - 0.5 &&
    a.bottom > b.top + 0.5
  );
}

function rectOverlapArea(a: ScreenRect, b: ScreenRect): number {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ox * oy;
}

export function rectIntersectsCircle(
  rect: ScreenRect,
  circle: ScreenAvoidCircle
): boolean {
  if (!(circle.radius > 0)) return false;
  const closestX = Math.max(rect.left, Math.min(circle.x, rect.right));
  const closestY = Math.max(rect.top, Math.min(circle.y, rect.bottom));
  const dx = circle.x - closestX;
  const dy = circle.y - closestY;
  return dx * dx + dy * dy < circle.radius * circle.radius - 1e-3;
}

function circleRectPenetration(
  rect: ScreenRect,
  circle: ScreenAvoidCircle
): number {
  if (!(circle.radius > 0)) return 0;
  const closestX = Math.max(rect.left, Math.min(circle.x, rect.right));
  const closestY = Math.max(rect.top, Math.min(circle.y, rect.bottom));
  const dist = Math.hypot(circle.x - closestX, circle.y - closestY);
  return Math.max(0, circle.radius - dist);
}

/**
 * Pure non-occlusion placement solver for the floating `XcomHoverCard`.
 * Tests candidate anchors around the target (`right`, `left`, `top-right`, `top-left`,
 * `bottom-right`, `bottom-left` plus HUD/attacker-cleared fallbacks), clamps strictly
 * inside the visible canvas viewport clear of HUD obstacles, and picks the closest
 * candidate whose card rect overlaps NEITHER the target avoidance disc NOR the
 * attacker/origin avoidance disc NOR any HUD bar.
 */
export function solveXcomHoverCardPosition(
  input: XcomHoverPlacementInput
): XcomHoverPlacementResult {
  const {
    cardWidth,
    cardHeight,
    stageBounds,
    target,
    attacker = null,
    hudObstacles = [],
    edgePaddingPx = 10,
    gapPx = 10,
  } = input;

  const stageW = Math.max(1, stageBounds.right - stageBounds.left);
  const stageH = Math.max(1, stageBounds.bottom - stageBounds.top);
  const pad = Math.max(0, edgePaddingPx);

  const obstacles = hudObstacles.filter(
    (o) =>
      o.right > o.left + 1 &&
      o.bottom > o.top + 1 &&
      rectsOverlap(o, stageBounds)
  );

  // Compute safe inner clamping frame clear of full-edge chrome bars (top-bar, left-dock, right-sidebar)
  let frameMinX = stageBounds.left + pad;
  let frameMaxX = stageBounds.right - pad;
  let frameMinY = stageBounds.top + pad;
  let frameMaxY = stageBounds.bottom - pad;

  for (const obs of obstacles) {
    const obsW = obs.right - obs.left;
    const obsH = obs.bottom - obs.top;
    if (obs.top <= stageBounds.top + 4 && obsW >= stageW * 0.65 && obsH < stageH * 0.5) {
      frameMinY = Math.max(frameMinY, obs.bottom + pad);
    }
    if (obs.left <= stageBounds.left + 4 && obsH >= stageH * 0.55 && obsW < stageW * 0.5) {
      frameMinX = Math.max(frameMinX, obs.right + pad);
    }
    if (obs.right >= stageBounds.right - 4 && obsH >= stageH * 0.55 && obsW < stageW * 0.5) {
      frameMaxX = Math.min(frameMaxX, obs.left - pad);
    }
  }

  const maxAllowedLeft = Math.max(frameMinX, frameMaxX - cardWidth);
  const maxAllowedTop = Math.max(frameMinY, frameMaxY - cardHeight);

  const clampPos = (left: number, top: number): { left: number; top: number } => ({
    left: Math.max(frameMinX, Math.min(maxAllowedLeft, left)),
    top: Math.max(frameMinY, Math.min(maxAllowedTop, top)),
  });

  const R = Math.max(8, target.radius);
  const diag = R * 0.74;

  const baseCandidates: Array<{
    slot: XcomAnchorSlot | "fallback";
    left: number;
    top: number;
    tier: number;
  }> = [
    {
      slot: "right",
      left: target.x + R + gapPx,
      top: target.y - cardHeight * 0.5,
      tier: 0,
    },
    {
      slot: "left",
      left: target.x - R - gapPx - cardWidth,
      top: target.y - cardHeight * 0.5,
      tier: 0,
    },
    {
      slot: "top-right",
      left: target.x + diag + gapPx,
      top: target.y - diag - gapPx - cardHeight,
      tier: 0,
    },
    {
      slot: "top-left",
      left: target.x - diag - gapPx - cardWidth,
      top: target.y - diag - gapPx - cardHeight,
      tier: 0,
    },
    {
      slot: "bottom-right",
      left: target.x + diag + gapPx,
      top: target.y + diag + gapPx,
      tier: 0,
    },
    {
      slot: "bottom-left",
      left: target.x - diag - gapPx - cardWidth,
      top: target.y + diag + gapPx,
      tier: 0,
    },
  ];

  // Add secondary cardinal top/bottom and wider-ring offsets for crowded corners / large BLAST discs
  const extraRadius = R + gapPx + 36;
  const secondaryCandidates: typeof baseCandidates = [
    {
      slot: "fallback",
      left: target.x - cardWidth * 0.5,
      top: target.y - R - gapPx - cardHeight,
      tier: 1,
    },
    {
      slot: "fallback",
      left: target.x - cardWidth * 0.5,
      top: target.y + R + gapPx,
      tier: 1,
    },
    {
      slot: "right",
      left: target.x + extraRadius,
      top: target.y - cardHeight * 0.5,
      tier: 2,
    },
    {
      slot: "left",
      left: target.x - extraRadius - cardWidth,
      top: target.y - cardHeight * 0.5,
      tier: 2,
    },
    {
      slot: "top-right",
      left: target.x + extraRadius * 0.72,
      top: target.y - extraRadius * 0.72 - cardHeight,
      tier: 2,
    },
    {
      slot: "top-left",
      left: target.x - extraRadius * 0.72 - cardWidth,
      top: target.y - extraRadius * 0.72 - cardHeight,
      tier: 2,
    },
    {
      slot: "bottom-right",
      left: target.x + extraRadius * 0.72,
      top: target.y + extraRadius * 0.72,
      tier: 2,
    },
    {
      slot: "bottom-left",
      left: target.x - extraRadius * 0.72 - cardWidth,
      top: target.y + extraRadius * 0.72,
      tier: 2,
    },
  ];

  const allCandidates: typeof baseCandidates = [];
  const pushCandidate = (
    slot: XcomAnchorSlot | "fallback",
    rawL: number,
    rawT: number,
    tier: number
  ): void => {
    const clamped = clampPos(rawL, rawT);
    allCandidates.push({ slot, left: clamped.left, top: clamped.top, tier });
  };

  for (const c of [...baseCandidates, ...secondaryCandidates]) {
    const clamped = clampPos(c.left, c.top);
    allCandidates.push({ slot: c.slot, left: clamped.left, top: clamped.top, tier: c.tier });

    const rect: ScreenRect = {
      left: clamped.left,
      top: clamped.top,
      right: clamped.left + cardWidth,
      bottom: clamped.top + cardHeight,
    };

    // If a candidate clips a HUD obstacle (e.g. #bottom-center-hud), also test shifted variants clear of that obstacle
    for (const obs of obstacles) {
      if (!rectsOverlap(rect, obs)) continue;
      pushCandidate(c.slot, clamped.left, obs.top - 8 - cardHeight, c.tier + 1);
      pushCandidate(c.slot, clamped.left, obs.bottom + 8, c.tier + 1);
      pushCandidate(c.slot, obs.left - 8 - cardWidth, clamped.top, c.tier + 1);
      pushCandidate(c.slot, obs.right + 8, clamped.top, c.tier + 1);
    }

    // If a candidate clips the attacker circle (e.g. tight melee), also test shifted variants clear of attacker
    if (attacker && rectIntersectsCircle(rect, attacker)) {
      const aR = attacker.radius + 8;
      pushCandidate(c.slot, attacker.x + aR, clamped.top, c.tier + 1);
      pushCandidate(c.slot, attacker.x - aR - cardWidth, clamped.top, c.tier + 1);
      pushCandidate(c.slot, clamped.left, attacker.y - aR - cardHeight, c.tier + 1);
      pushCandidate(c.slot, clamped.left, attacker.y + aR, c.tier + 1);
    }
  }

  // Also add viewport-corner escape fallbacks (guaranteeing a clean spot even when target + attacker fill the center)
  const cornerYs = [frameMinY];
  const bottomHudTop = obstacles.reduce((minT, o) => {
    if (o.bottom >= stageBounds.bottom - 24 && o.top > stageBounds.top + stageH * 0.4) {
      return Math.min(minT, o.top - 8 - cardHeight);
    }
    return minT;
  }, maxAllowedTop);
  if (bottomHudTop >= frameMinY) {
    cornerYs.push(bottomHudTop);
  }
  for (const cy of cornerYs) {
    pushCandidate("fallback", maxAllowedLeft, cy, 3);
    pushCandidate("fallback", frameMinX, cy, 3);
  }

  let best: XcomHoverPlacementResult | null = null;
  let bestClean = false;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  let bestTier = Number.POSITIVE_INFINITY;

  for (const cand of allCandidates) {
    const rect: ScreenRect = {
      left: cand.left,
      top: cand.top,
      right: cand.left + cardWidth,
      bottom: cand.top + cardHeight,
    };

    let hudArea = 0;
    let overlapsHud = false;
    for (const obs of obstacles) {
      if (rectsOverlap(rect, obs)) {
        overlapsHud = true;
        hudArea += rectOverlapArea(rect, obs);
      }
    }
    const targetPen = circleRectPenetration(rect, target);
    const overlapsTarget = targetPen > 0.01;
    const attackerPen = attacker ? circleRectPenetration(rect, attacker) : 0;
    const overlapsAttacker = attackerPen > 0.01;

    const clean = !overlapsHud && !overlapsTarget && !overlapsAttacker;
    const cx = rect.left + cardWidth * 0.5;
    const cy = rect.top + cardHeight * 0.5;
    const centerDist = Math.hypot(cx - target.x, cy - target.y);

    if (clean) {
      if (
        !bestClean ||
        centerDist < bestDist - 0.5 ||
        (Math.abs(centerDist - bestDist) <= 0.5 && cand.tier < bestTier)
      ) {
        bestClean = true;
        bestDist = centerDist;
        bestTier = cand.tier;
        bestPenalty = 0;
        best = {
          left: Math.round(cand.left),
          top: Math.round(cand.top),
          rect,
          slot: cand.slot,
          overlapsTarget: false,
          overlapsAttacker: false,
          overlapsHud: false,
        };
      }
    } else if (!bestClean) {
      const penalty =
        hudArea * 1000 +
        targetPen * 240 +
        attackerPen * 140 +
        centerDist * 0.05;
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestDist = centerDist;
        bestTier = cand.tier;
        best = {
          left: Math.round(cand.left),
          top: Math.round(cand.top),
          rect,
          slot: cand.slot,
          overlapsTarget,
          overlapsAttacker,
          overlapsHud,
        };
      }
    }
  }

  if (best) return best;

  const fallbackLeft = Math.round(maxAllowedLeft);
  const fallbackTop = Math.round(frameMinY);
  return {
    left: fallbackLeft,
    top: fallbackTop,
    rect: {
      left: fallbackLeft,
      top: fallbackTop,
      right: fallbackLeft + cardWidth,
      bottom: fallbackTop + cardHeight,
    },
    slot: "fallback",
    overlapsTarget: false,
    overlapsAttacker: false,
    overlapsHud: false,
  };
}

export interface XcomHoverPositionInput {
  cursorScreen: Point2D | null;
  attackerScreen?: Point2D | null;
  targetScreen?: Point2D | null;
  targetBaseRadiusPx?: number;
  blastRadiusPx?: number;
  attackerBaseRadiusPx?: number;
  targetLocked?: boolean;
  /** Preferred front card unit ID when rendering a 2+ target stacked deck. */
  activeDeckUnitId?: string | null;
}

export interface XcomDeckCallbacks {
  onSelectUnit?: (unitId: string) => void;
  onCycle?: (delta: -1 | 1) => void;
}

export class XcomHoverCard {
  private container: HTMLElement;
  private cardEl: HTMLDivElement;

  private targetLocked = false;
  private activeDeckUnitId: string | null = null;
  private deckUnitIds: string[] = [];
  private deckCallbacks: XcomDeckCallbacks | null = null;

  constructor(
    canvasStageContainer: HTMLElement,
    deckCallbacks?: XcomDeckCallbacks | null
  ) {
    this.container = canvasStageContainer;
    this.deckCallbacks = deckCallbacks ?? null;
    this.cardEl = document.createElement("div");
    this.cardEl.className = "xcom-hover-card hidden";
    this.cardEl.setAttribute("aria-hidden", "true");
    this.cardEl.addEventListener("pointerdown", (e) => {
      if (this.targetLocked && this.deckUnitIds.length >= 2) {
        e.stopPropagation();
      }
    });
    this.container.appendChild(this.cardEl);
  }

  setDeckCallbacks(callbacks: XcomDeckCallbacks | null): void {
    this.deckCallbacks = callbacks;
  }

  getActiveDeckUnitId(): string | null {
    return this.activeDeckUnitId;
  }

  getDeckUnitIds(): string[] {
    return [...this.deckUnitIds];
  }

  getRootEl(): HTMLDivElement {
    return this.cardEl;
  }

  isDocked(): boolean {
    return false;
  }

  isPinned(): boolean {
    return false;
  }

  hide(): void {
    this.cardEl.classList.add("hidden");
    this.cardEl.classList.remove(
      "is-stacked",
      "stack-depth-2",
      "stack-depth-3",
      "is-deck-interactive"
    );
    this.cardEl.setAttribute("aria-hidden", "true");
  }

  resetAndHide(): void {
    this.targetLocked = false;
    this.activeDeckUnitId = null;
    this.deckUnitIds = [];
    this.hide();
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
      this.hide();
      return;
    }

    this.targetLocked = Boolean(pos?.targetLocked);

    const { action, legality, cover, odds, targetDefense, blastPreview } =
      preview;
    const affectedTargets = preview.affectedTargets ?? [];
    this.deckUnitIds = affectedTargets.map((t) => t.unitId);

    let activeIdx = 0;
    if (affectedTargets.length > 0) {
      const preferredId = pos?.activeDeckUnitId ?? this.activeDeckUnitId;
      const foundIdx = preferredId
        ? affectedTargets.findIndex((t) => t.unitId === preferredId)
        : -1;
      activeIdx = foundIdx >= 0 ? foundIdx : 0;
      this.activeDeckUnitId = affectedTargets[activeIdx].unitId;
    } else {
      this.activeDeckUnitId = null;
    }
    const activeTarget =
      affectedTargets.length > 0 ? affectedTargets[activeIdx] : null;

    const targetTitle = preview.targetUnit
      ? `[${preview.targetUnit.profile.code}] ${preview.targetUnit.profile.name}`
      : preview.targetPoint
      ? `Ground Point (${preview.targetPoint.x.toFixed(1)}", ${preview.targetPoint.y.toFixed(1)}")`
      : "Target";

    if (!legality.legal) {
      this.cardEl.classList.remove(
        "is-stacked",
        "stack-depth-2",
        "stack-depth-3",
        "is-deck-interactive"
      );
      this.cardEl.setAttribute("data-xcom-active-uid", "");
      this.cardEl.setAttribute("data-xcom-deck-count", "0");
      this.cardEl.innerHTML = `
        <div class="xcom-head illegal">
          <div class="xcom-title-col">
            <div class="xcom-wpn">${escapeHtml(action.shortLabel)}</div>
            <div class="xcom-tgt">→ ${escapeHtml(targetTitle)}</div>
          </div>
          <div class="xcom-head-tags">
            <span class="xcom-tag bad">ILLEGAL</span>
          </div>
        </div>
        <div class="xcom-illegal-reason">⛔ ${escapeHtml(
          legality.reason ?? "Invalid target"
        )}</div>
        <div class="xcom-click-hint">${
          this.targetLocked
            ? "Target locked • Pick another target or press Esc"
            : "Move to clear LoS / range • Esc or Right-Click to exit"
        }</div>
      `;
      this.cardEl.classList.remove("hidden");
      this.cardEl.setAttribute("aria-hidden", "false");
      this.applyFloatingPosition(pos);
      return;
    }

    const isStacked = affectedTargets.length >= 2;
    this.cardEl.classList.toggle("is-stacked", isStacked);
    this.cardEl.classList.toggle(
      "stack-depth-2",
      isStacked && affectedTargets.length === 2
    );
    this.cardEl.classList.toggle(
      "stack-depth-3",
      isStacked && affectedTargets.length >= 3
    );
    this.cardEl.classList.toggle(
      "is-deck-interactive",
      isStacked && this.targetLocked
    );
    this.cardEl.setAttribute(
      "data-xcom-active-uid",
      activeTarget?.unitId ?? ""
    );
    this.cardEl.setAttribute(
      "data-xcom-deck-count",
      String(affectedTargets.length)
    );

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

    const targetZ = activeTarget
      ? activeTarget.state.z
      : preview.targetUnit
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

    const effectiveOdds = activeTarget ? activeTarget.combinedOdds : odds;
    const effectiveDefense = activeTarget ? activeTarget.defense : targetDefense;

    const hitPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.action.hitProb)
      : "100%";
    const critPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.action.critProb)
      : "0%";
    const downPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.downProb)
      : "0%";
    const regDownPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.regularDownProb)
      : "0%";
    const stripToughPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.stripToughProb)
      : "0%";
    const killPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.outOfActionProb)
      : "0%";
    const minorPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.minorHitProb)
      : "0%";
    const hasUnspentTough = Boolean(
      activeTarget
        ? activeTarget.hasUnspentTough
        : effectiveDefense?.hasUnspentTough
    );

    const pills: string[] = [];
    for (const m of preview.actionModifiers) {
      const cls = m.value > 0 ? "pos" : "neg";
      pills.push(
        `<span class="xcom-mod-pill ${cls}">${escapeHtml(
          stripRedundantDiceParen(m.label)
        )} ${formatSignedInt(m.value)}D</span>`
      );
    }
    if (preview.taediumIsOn) {
      pills.push(
        `<span class="xcom-mod-pill warn">⚡ Taedium +${preview.taediumSinGain} Sin (RISKY)</span>`
      );
    }
    if (
      action.isRangedAttack &&
      legality.isLongRange &&
      !action.isOphidianRifle &&
      (preview.effectiveIgnoreLongRange || action.parsed.hasIgnoreLongRange)
    ) {
      pills.push(`<span class="xcom-mod-pill pos">Ignore Long Range</span>`);
    }
    if (action.parsed.blastRadiusInches > 0) {
      pills.push(
        `<span class="xcom-mod-pill warn">BLAST ${action.parsed.blastRadiusInches}"</span>`
      );
    }
    if (action.parsed.armourPiercingCount > 0) {
      pills.push(`<span class="xcom-mod-pill pos">ARMOUR PIERCING</span>`);
    }
    // 3-Sin Burning Inferno IGNORE ARMOUR applies ONLY on a direct enemy model target (or scatter onto base),
    // never on a Ground Point aim or secondary splash victim card.
    const showBi3DirectIgnore = Boolean(
      action.isBurningInferno &&
        (action.sinCostFixed ?? 0) >= 3 &&
        Boolean(preview.targetUnit) &&
        (activeTarget ? activeTarget.getsDirectOrScatterBaseHitBonus : true)
    );
    if (action.parsed.hasIgnoreArmour || showBi3DirectIgnore) {
      pills.push(
        `<span class="xcom-mod-pill pos">${
          showBi3DirectIgnore ? "IGNORE ARMOUR (Direct)" : "IGNORE ARMOUR"
        }</span>`
      );
    }
    if (action.parsed.hasScatter) {
      pills.push(`<span class="xcom-mod-pill neutral">SCATTER</span>`);
    }

    // Active per-target modifier pills synced live from the CombatPanel `[🎯 CODE]` row
    if (activeTarget) {
      const mods = activeTarget.clampedModifiers;
      if (mods.spendTargetBlood > 0) {
        pills.push(
          `<span class="xcom-mod-pill pos">+${mods.spendTargetBlood} Blood</span>`
        );
      }
      if (mods.useBloodbath) {
        pills.push(`<span class="xcom-mod-pill bloodbath">🩸 Bloodbath</span>`);
      }
      if (mods.spendTargetBlessings > 0) {
        pills.push(
          `<span class="xcom-mod-pill neg">-${mods.spendTargetBlessings} Bless</span>`
        );
      }
      if (mods.manualInjuryDiceMod !== 0) {
        pills.push(
          `<span class="xcom-mod-pill ${
            mods.manualInjuryDiceMod > 0 ? "pos" : "neg"
          }">${formatSignedInt(mods.manualInjuryDiceMod)} InjD</span>`
        );
      }
      if (mods.manualFlatInjuryMod !== 0) {
        pills.push(
          `<span class="xcom-mod-pill ${
            mods.manualFlatInjuryMod > 0 ? "pos" : "neg"
          }">${formatSignedInt(mods.manualFlatInjuryMod)} Flat</span>`
        );
      }
    }

    if (effectiveDefense) {
      if (effectiveDefense.meltArmourActive) {
        pills.push(`<span class="xcom-mod-pill pos">Melt Armour (Set 6)</span>`);
      }
      if (effectiveDefense.infernalStrikeDeadly) {
        pills.push(
          `<span class="xcom-mod-pill pos">Infernal Strike (DEADLY 3D6)</span>`
        );
      }
      if (effectiveDefense.infernalBombDuckApplied) {
        pills.push(`<span class="xcom-mod-pill neg">Duck (-1 InjD)</span>`);
      }
      for (const im of effectiveDefense.injuryModifiers) {
        if (activeTarget && im.label === "Manual Injury Dice") continue;
        if (
          effectiveDefense.infernalBombDuckApplied &&
          /^duck\b/i.test(im.label)
        ) {
          continue;
        }
        const cls = im.value > 0 ? "pos" : "neg";
        pills.push(
          `<span class="xcom-mod-pill ${cls}">${escapeHtml(
            stripRedundantDiceParen(im.label)
          )} ${formatSignedInt(im.value)} InjD</span>`
        );
      }
      const flat = effectiveDefense.netInjuryOnNormal.netFlatMod;
      if (flat !== 0) {
        pills.push(
          `<span class="xcom-mod-pill ${
            flat > 0 ? "pos" : "neg"
          }">Net Flat ${formatSignedInt(flat)}${
            effectiveDefense.netInjuryOnNormal.wasCappedAtArmourCap
              ? " (Cap)"
              : ""
          }</span>`
        );
      }
    }
    if (action.parsed.hasFire && !effectiveDefense?.negatesFire) {
      pills.push(`<span class="xcom-mod-pill warn">FIRE +1 Blood</span>`);
    }
    if (action.parsed.hasGas && !effectiveDefense?.negatesGas) {
      pills.push(`<span class="xcom-mod-pill warn">GAS +1 Blood</span>`);
    }
    if (action.parsed.hasShrapnel && !effectiveDefense?.negatesShrapnel) {
      pills.push(`<span class="xcom-mod-pill warn">SHRAPNEL +1 Blood</span>`);
    }

    const alerts: string[] = [];
    if (preview.divingChargeBonusActive) {
      alerts.push(
        `<span class="xcom-alert good">🦅 Diving Charge Armed (+1D Melee)</span>`
      );
    }
    if (preview.targetLedgeDrop && (!activeTarget || activeTarget.isPrimaryTarget)) {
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
    if (effectiveOdds && effectiveOdds.action.fumbleProb > 0) {
      alerts.push(
        `<span class="xcom-alert bad">💥 Fumble ${formatOddsPercent(
          effectiveOdds.action.fumbleProb
        )}</span>`
      );
    }
    if (effectiveOdds && effectiveOdds.action.riskyEndActivationProb > 0) {
      alerts.push(
        `<span class="xcom-alert warn">⚡ Risky End ${formatOddsPercent(
          effectiveOdds.action.riskyEndActivationProb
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
        }">💥 Blast ${action.parsed.blastRadiusInches}": ${enemyCnt} Enemy${
          friendlyCnt > 0
            ? ` + ${friendlyCnt} Friendly${
                chainCnt > 0 ? ` (${chainCnt} via 1" Melee)` : ""
              }`
            : ""
        }</span>`
      );
    }
    if (effectiveOdds?.bloodbathComparison) {
      alerts.push(
        `<span class="xcom-alert bloodbath">🩸 Bloodbath Available → ${
          hasUnspentTough
            ? `Strip Tough ${formatOddsPercent(
                effectiveOdds.bloodbathComparison.stripToughProb
              )} / Down ${formatOddsPercent(
                effectiveOdds.bloodbathComparison.downProb
              )}`
            : `Kill ${formatOddsPercent(
                effectiveOdds.bloodbathComparison.outOfActionProb
              )} / Down ${formatOddsPercent(
                effectiveOdds.bloodbathComparison.downProb
              )}`
        }</span>`
      );
    }

    const deckStripHtml = isStacked
      ? `
        <div class="xcom-deck-bar" data-xcom-deck-bar>
          <div class="xcom-deck-tabs">
            ${affectedTargets
              .map((t, idx) => {
                const isAct = idx === activeIdx;
                const sfx = `${t.isDown ? " ↓" : ""}${
                  t.hasUnspentTough ? " 🛡" : ""
                }`;
                const lbl = t.isFriendlyToAttacker
                  ? `⚠ [${t.profile.code}${sfx}]`
                  : isAct
                  ? `[🎯 ${t.profile.code}${sfx}]`
                  : `[${t.profile.code}${sfx}]`;
                return `<button type="button" class="xcom-deck-tab side-${
                  t.profile.side
                }${t.isFriendlyToAttacker ? " is-friendly" : ""}${
                  isAct ? " active" : ""
                }" data-xcom-deck-uid="${escapeHtml(t.unitId)}" ${
                  !this.targetLocked ? 'tabindex="-1"' : ""
                }>${escapeHtml(lbl)}</button>`;
              })
              .join("")}
          </div>
          <div class="xcom-deck-nav">
            <span class="xcom-cycle-stack-pill" data-xcom-cycle-stack-pill>[ / ] Cycle Stack (${
              activeIdx + 1
            }/${affectedTargets.length})</span>
            <span class="xcom-deck-counter" data-xcom-deck-counter>${
              activeIdx + 1
            }/${affectedTargets.length}</span>
            <button type="button" class="xcom-deck-nav-btn" data-xcom-deck-nav="-1" title="Previous target card ([)" ${
              !this.targetLocked ? 'tabindex="-1"' : ""
            }>◄</button>
            <button type="button" class="xcom-deck-nav-btn" data-xcom-deck-nav="1" title="Next target card (])" ${
              !this.targetLocked ? 'tabindex="-1"' : ""
            }>►</button>
          </div>
        </div>
      `
      : "";

    let headerTargetHtml = `→ ${escapeHtml(targetTitle)}`;
    if (activeTarget) {
      const sfx = `${activeTarget.isDown ? " ↓" : ""}${
        activeTarget.hasUnspentTough ? " 🛡" : ""
      }`;
      const badgeHtml = activeTarget.isFriendlyToAttacker
        ? `<span class="xcom-target-badge is-friendly">⚠ [${escapeHtml(
            activeTarget.profile.code
          )} • FRIENDLY${sfx}]</span>`
        : `<span class="xcom-target-badge side-${
            activeTarget.profile.side
          }">🎯 [${escapeHtml(activeTarget.profile.code)}${sfx}]</span>`;
      headerTargetHtml = `${badgeHtml} <span class="xcom-tgt-name">${escapeHtml(
        activeTarget.profile.name
      )}</span>`;
    }

    const footerHint = isStacked
      ? this.targetLocked
        ? "🎯 Locked • Click card tabs or press [ / ] to cycle targets"
        : "Click target to lock • [ / ] cycles stacked cards once locked"
      : this.targetLocked
      ? "🎯 Target Locked — adjust modifiers in Combat Bar & Roll"
      : "Click target to lock • Esc / Right-Click to exit";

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
            effectiveDefense?.isGolem ? "🗿 GOLEM" : "Lethal"
          }</span>
        </div>
      `;

    this.cardEl.innerHTML = `
      ${deckStripHtml}
      <div class="xcom-head">
        <div class="xcom-title-col">
          <div class="xcom-wpn">${escapeHtml(action.shortLabel)}</div>
          <div class="xcom-tgt">${headerTargetHtml}</div>
        </div>
        <div class="xcom-head-tags">
          <span class="xcom-tag neutral">${escapeHtml(rangeBadge)}</span>
          ${coverTag}
          ${elevTag}
        </div>
      </div>

      <div class="xcom-odds-grid">
        <div class="xcom-odd-box hit">
          <span class="xcom-odd-lbl">HIT${
            preview.critThreshold < 12 ? ` (${preview.critThreshold}+ CRIT)` : ""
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

    if (isStacked && this.targetLocked) {
      this.cardEl
        .querySelectorAll<HTMLButtonElement>("[data-xcom-deck-uid]")
        .forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const uid = btn.dataset.xcomDeckUid;
            if (uid) {
              this.deckCallbacks?.onSelectUnit?.(uid);
            }
          });
        });
      this.cardEl
        .querySelectorAll<HTMLButtonElement>("[data-xcom-deck-nav]")
        .forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const dir = btn.dataset.xcomDeckNav === "-1" ? -1 : 1;
            this.deckCallbacks?.onCycle?.(dir);
          });
        });
    }

    this.cardEl.classList.remove("hidden");
    this.cardEl.setAttribute("aria-hidden", "false");
    this.applyFloatingPosition(pos);
  }

  private collectHudObstacles(stageRect: DOMRect): ScreenRect[] {
    const obstacles: ScreenRect[] = [];
    const selectors = [
      "#top-bar",
      "#left-tactical-dock",
      "#spawner-drawer",
      "#right-sidebar",
      "#inspector-sidebar",
      "#bottom-center-hud",
      "#top-center-hud",
    ];
    for (const sel of selectors) {
      const el = document.querySelector<HTMLElement>(sel);
      if (
        !el ||
        el.classList.contains("hidden") ||
        el.classList.contains("collapsed")
      ) {
        continue;
      }
      const r = el.getBoundingClientRect();
      if (!(r.width > 2 && r.height > 2)) continue;
      // Guard against headless test DOM stubs that return identical full-viewport rects for every node
      if (
        r.width >= stageRect.width - 1 &&
        r.height >= stageRect.height - 1
      ) {
        continue;
      }
      const localRect: ScreenRect = {
        left: r.left - stageRect.left,
        top: r.top - stageRect.top,
        right: r.right - stageRect.left,
        bottom: r.bottom - stageRect.top,
      };
      if (
        localRect.right > 0 &&
        localRect.left < stageRect.width &&
        localRect.bottom > 0 &&
        localRect.top < stageRect.height
      ) {
        obstacles.push(localRect);
      }
    }
    return obstacles;
  }

  private applyFloatingPosition(pos: XcomHoverPositionInput | null): void {
    const stageRect = this.container.getBoundingClientRect();
    const stageW = stageRect.width || 1000;
    const stageH = stageRect.height || 700;
    const cardRect = this.cardEl.getBoundingClientRect();
    const cardW =
      cardRect.width > 10 && cardRect.width < stageW - 1
        ? cardRect.width
        : 296;
    const cardH =
      cardRect.height > 10 && cardRect.height < stageH - 1
        ? cardRect.height
        : 196;

    const targetCenter = pos?.targetScreen ?? pos?.cursorScreen ?? {
      x: stageW * 0.5,
      y: stageH * 0.42,
    };
    const targetBaseR = Math.max(8, pos?.targetBaseRadiusPx ?? 14);
    const blastR = Math.max(0, pos?.blastRadiusPx ?? 0);
    const targetAvoidRadius = Math.max(
      targetBaseR + 24,
      blastR > 0 ? blastR + 16 : 0
    );

    const attackerCircle: ScreenAvoidCircle | null = pos?.attackerScreen
      ? {
          x: pos.attackerScreen.x,
          y: pos.attackerScreen.y,
          radius: Math.max(8, pos.attackerBaseRadiusPx ?? 14) + 24,
        }
      : null;

    const hudObstacles = this.collectHudObstacles(stageRect);

    const solved = solveXcomHoverCardPosition({
      cardWidth: cardW,
      cardHeight: cardH,
      stageBounds: {
        left: 0,
        top: 0,
        right: stageW,
        bottom: stageH,
      },
      target: {
        x: targetCenter.x,
        y: targetCenter.y,
        radius: targetAvoidRadius,
      },
      attacker: attackerCircle,
      hudObstacles,
      edgePaddingPx: 10,
      gapPx: 10,
    });

    this.cardEl.style.left = `${solved.left}px`;
    this.cardEl.style.top = `${solved.top}px`;
  }
}
