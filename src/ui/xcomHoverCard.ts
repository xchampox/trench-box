import { formatOddsPercent } from "../engine/diceOdds";
import type { Point2D } from "../engine/types";
import type { CombatPreviewContext } from "../rulesets/v1_0";
import {
  DEFAULT_BOTTOM_HUD_CLEARANCE_PX,
  measureVisibleBenchTourBarRect,
  measureVisibleCombatHudLogRect,
  resolveRightDockedXcomCardPlacement,
} from "./bottomHudClearance";
import {
  partitionCombatModifiers,
  renderModifierChipsHtml,
  renderModifierRowsHtml,
  type ModifierChip,
} from "./combatModifierChips";
import { isEditableHotkeyTarget } from "./quickStartGuideModal";

export const XCOM_EXPANDED_STORAGE_KEY = "trench_box_xcom_expanded_v1";

export interface TargetDeckCycleKeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: EventTarget | null;
}

/**
 * Pure QWERTZ-friendly hotkey resolver for stacked `XcomHoverCard` target cycling:
 * - Primary single-key bindings: `Q` (previous: `-1`) / `E` (next: `+1`), strictly
 *   ignoring editable inputs and any `Ctrl` / `Alt` / `Meta` modifier chords (protecting
 *   Slovenian/German QWERTZ `AltGr+Q` / `AltGr+E` characters).
 * - Silent backward-compatible fallback aliases: `[` (`-1`) / `]` (`+1`).
 */
export function resolveTargetDeckCycleKeyDelta(
  e: TargetDeckCycleKeyEventLike
): -1 | 1 | null {
  if (isEditableHotkeyTarget(e.target)) return null;
  const key = e.key;
  const low = key.toLowerCase();
  if (low === "q" || low === "e") {
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    return low === "e" ? 1 : -1;
  }
  if (key === "[" || key === "]") {
    if (e.metaKey) return null;
    // Allow plain `[` / `]` as well as Windows AltGr (`ctrlKey && altKey`), while blocking standalone Ctrl/Alt shortcuts
    if (Boolean(e.ctrlKey) !== Boolean(e.altKey)) return null;
    return key === "]" ? 1 : -1;
  }
  return null;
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

export interface XcomHoverCorridorPlacementInput {
  target: ScreenAvoidCircle;
  cardSize: { width: number; height: number };
  corridor: ScreenRect;
  attacker?: ScreenAvoidCircle | null;
  obstacles?: readonly ScreenRect[];
  edgePaddingPx?: number;
  gapPx?: number;
}

export const BENCH_TOUR_BAR_BREATHING_MARGIN_PX = 8;

export function inflateScreenRect(
  rect: ScreenRect,
  marginPx: number
): ScreenRect {
  const m = Math.max(0, marginPx);
  return {
    left: rect.left - m,
    top: rect.top - m,
    right: rect.right + m,
    bottom: rect.bottom + m,
  };
}

/**
 * Safely collects visible HUD obstacle rects in `#canvas-stage`-local coordinates.
 * Guarded for headless Node environments (`typeof document === "undefined"`).
 * Includes visible `BenchTourBar` (`#bench-tour-bar` / `.bench-tour-bar`) inflated
 * by an `8px` breathing margin so floating hover cards stay cleanly separated.
 */
export function collectVisibleHudObstacles(
  stageRect: Pick<ScreenRect, "left" | "top"> & {
    width: number;
    height: number;
  },
  doc?: Document | null
): ScreenRect[] {
  const targetDoc =
    doc !== undefined
      ? doc
      : typeof document !== "undefined"
      ? document
      : null;
  if (
    !targetDoc ||
    (typeof targetDoc.querySelector !== "function" &&
      typeof targetDoc.querySelectorAll !== "function")
  ) {
    return [];
  }

  const standardSelectors = [
    "#top-bar",
    "#left-tactical-dock",
    "#spawner-drawer",
    "#right-sidebar",
    "#inspector-sidebar",
    "#bottom-center-hud",
    "#top-center-hud",
    "#glorious-deeds-overlay",
    "#piece-inspector-3d",
  ];
  const benchTourSelectors = ["#bench-tour-bar", ".bench-tour-bar"];

  const seen = new Set<HTMLElement>();
  const obstacles: ScreenRect[] = [];

  const tryAddElement = (el: HTMLElement | null, inflatePx: number): void => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    if (
      el.classList?.contains("hidden") ||
      el.classList?.contains("collapsed") ||
      el.getAttribute?.("aria-hidden") === "true"
    ) {
      return;
    }
    if (
      typeof window !== "undefined" &&
      typeof window.getComputedStyle === "function"
    ) {
      try {
        const cs = window.getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") {
          return;
        }
      } catch {
        // Ignore headless DOM stubs without full computed style support
      }
    }
    if (typeof el.getBoundingClientRect !== "function") return;
    const r = el.getBoundingClientRect();
    if (!(r.width > 2 && r.height > 2)) return;
    // Guard against headless test DOM stubs that return identical full-viewport rects for every node
    if (
      r.width >= stageRect.width - 1 &&
      r.height >= stageRect.height - 1
    ) {
      return;
    }
    const rawLocal: ScreenRect = {
      left: r.left - stageRect.left,
      top: r.top - stageRect.top,
      right: r.right - stageRect.left,
      bottom: r.bottom - stageRect.top,
    };
    const localRect =
      inflatePx > 0 ? inflateScreenRect(rawLocal, inflatePx) : rawLocal;
    if (
      localRect.right > 0 &&
      localRect.left < stageRect.width &&
      localRect.bottom > 0 &&
      localRect.top < stageRect.height
    ) {
      obstacles.push(localRect);
    }
  };

  for (const sel of standardSelectors) {
    if (typeof targetDoc.querySelector === "function") {
      tryAddElement(targetDoc.querySelector<HTMLElement>(sel), 0);
    }
  }
  for (const sel of benchTourSelectors) {
    if (typeof targetDoc.querySelectorAll === "function") {
      targetDoc
        .querySelectorAll<HTMLElement>(sel)
        .forEach((el) => tryAddElement(el, BENCH_TOUR_BAR_BREATHING_MARGIN_PX));
    } else if (typeof targetDoc.querySelector === "function") {
      tryAddElement(
        targetDoc.querySelector<HTMLElement>(sel),
        BENCH_TOUR_BAR_BREATHING_MARGIN_PX
      );
    }
  }

  return obstacles;
}

/**
 * Deterministic corridor-aware placement helper for `XcomHoverCard`:
 * 1. Tries preferred target-side lateral placement (right of token, or left near the right border).
 * 2. If blocked by an obstacle (e.g. `BenchTourBar`), tries the opposite lateral side (`left` <-> `right`).
 * 3. Otherwise slides below the obstacle (`top = obstacle.bottom + 10`), nudging `left` laterally
 *    clear of the target token disc (`tokenX ± (tokenRadius + 14)`) if needed.
 * 4. If vertical space below the obstacle is too tight (`obstacle.bottom + 10 + cardHeight > corridor.bottom`),
 *    escapes laterally left or right of the obstacle (`obstacle.left - cardWidth - 10` or `obstacle.right + 10`).
 * 5. Falls back to the full non-occlusion solver for crowded multi-obstacle / large-BLAST layouts.
 */
export function resolveXcomHoverCardPlacement(
  input: XcomHoverCorridorPlacementInput
): XcomHoverPlacementResult {
  const {
    target,
    cardSize,
    corridor,
    attacker = null,
    obstacles = [],
    edgePaddingPx = 0,
    gapPx = 10,
  } = input;

  return solveXcomHoverCardPosition({
    cardWidth: cardSize.width,
    cardHeight: cardSize.height,
    stageBounds: corridor,
    target,
    attacker,
    hudObstacles: obstacles,
    edgePaddingPx,
    gapPx,
  });
}

/**
 * Pure non-occlusion placement solver for the floating `XcomHoverCard`.
 * Tests deterministic lateral -> opposite-side -> slide-below-obstacle -> wide-obstacle lateral escape
 * before falling back to full radial/corner non-occlusion candidates, clamping strictly inside the
 * visible canvas corridor clear of HUD obstacles, target disc, and attacker disc.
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

  // Compute safe inner clamping frame clear of full-edge chrome bars (top-bar, left-dock, right-sidebar).
  // Floating top-center bars like `BenchTourBar` do not span full stage width and remain floating obstacles.
  let frameMinX = stageBounds.left + pad;
  let frameMaxX = stageBounds.right - pad;
  let frameMinY = stageBounds.top + pad;
  let frameMaxY = stageBounds.bottom - pad;

  for (const obs of obstacles) {
    const obsW = obs.right - obs.left;
    const obsH = obs.bottom - obs.top;
    const spansFullWidth =
      (obs.left <= stageBounds.left + 8 && obs.right >= stageBounds.right - 8) ||
      obsW >= stageW * 0.88;
    if (
      obs.top <= stageBounds.top + 4 &&
      spansFullWidth &&
      obsH < stageH * 0.5
    ) {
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

  const makeRect = (left: number, top: number): ScreenRect => ({
    left,
    top,
    right: left + cardWidth,
    bottom: top + cardHeight,
  });

  const isCleanRect = (rect: ScreenRect): boolean => {
    for (const obs of obstacles) {
      if (rectsOverlap(rect, obs)) return false;
    }
    if (circleRectPenetration(rect, target) > 0.01) return false;
    if (attacker && circleRectPenetration(rect, attacker) > 0.01) return false;
    return true;
  };

  const makeCleanResult = (
    slot: XcomAnchorSlot | "fallback",
    left: number,
    top: number
  ): XcomHoverPlacementResult => {
    const rl = Math.max(frameMinX, Math.min(maxAllowedLeft, Math.round(left)));
    const rt = Math.max(frameMinY, Math.min(maxAllowedTop, Math.round(top)));
    return {
      left: rl,
      top: rt,
      rect: makeRect(rl, rt),
      slot,
      overlapsTarget: false,
      overlapsAttacker: false,
      overlapsHud: false,
    };
  };

  const R = Math.max(8, target.radius);

  // Deterministic Phase 1: Preferred target-side lateral placement (right of token, or left near right border)
  const rawRightLeft = target.x + R + gapPx;
  const rawLeftLeft = target.x - R - gapPx - cardWidth;
  const preferLeft = rawRightLeft + cardWidth > frameMaxX + 0.5;
  const preferredSlot: XcomAnchorSlot = preferLeft ? "left" : "right";
  const oppositeSlot: XcomAnchorSlot = preferLeft ? "right" : "left";
  const rawPreferredLeft = preferLeft ? rawLeftLeft : rawRightLeft;
  const rawOppositeLeft = preferLeft ? rawRightLeft : rawLeftLeft;
  const rawMidTop = target.y - cardHeight * 0.5;

  const prefClamped = clampPos(rawPreferredLeft, rawMidTop);
  const prefRect = makeRect(prefClamped.left, prefClamped.top);
  if (isCleanRect(prefRect)) {
    return makeCleanResult(preferredSlot, prefClamped.left, prefClamped.top);
  }

  // Deterministic Phase 2: Try opposite lateral side (left <-> right)
  const oppClamped = clampPos(rawOppositeLeft, rawMidTop);
  const oppRect = makeRect(oppClamped.left, oppClamped.top);
  if (isCleanRect(oppRect)) {
    return makeCleanResult(oppositeSlot, oppClamped.left, oppClamped.top);
  }

  // Identify obstacles hit by the preferred/opposite lateral placement (e.g. BenchTourBar near top-center)
  const hitObstacles = obstacles.filter(
    (obs) => rectsOverlap(prefRect, obs) || rectsOverlap(oppRect, obs)
  );
  if (hitObstacles.length > 0) {
    const tokenClearRight = target.x + R + 14;
    const tokenClearLeft = target.x - R - 14 - cardWidth;
    const slideLefts: Array<{ slot: XcomAnchorSlot; rawLeft: number }> =
      preferLeft
        ? [
            { slot: "left", rawLeft: rawLeftLeft },
            { slot: "left", rawLeft: tokenClearLeft },
            { slot: "right", rawLeft: rawRightLeft },
            { slot: "right", rawLeft: tokenClearRight },
          ]
        : [
            { slot: "right", rawLeft: rawRightLeft },
            { slot: "right", rawLeft: tokenClearRight },
            { slot: "left", rawLeft: rawLeftLeft },
            { slot: "left", rawLeft: tokenClearLeft },
          ];

    // Deterministic Phase 3: Slide below intersecting top obstacle (`top = obstacle.bottom + 10`)
    const maxHitBottom = hitObstacles.reduce(
      (acc, o) => Math.max(acc, o.bottom),
      Number.NEGATIVE_INFINITY
    );
    const candidateSlideTops = [
      maxHitBottom + 10,
      ...hitObstacles.map((o) => o.bottom + 10),
    ];
    for (const slidTop of candidateSlideTops) {
      if (slidTop + cardHeight > frameMaxY + 0.5) continue;
      for (const entry of slideLefts) {
        const c = clampPos(entry.rawLeft, slidTop);
        if (isCleanRect(makeRect(c.left, c.top))) {
          return makeCleanResult(entry.slot, c.left, c.top);
        }
      }
    }

    // Deterministic Phase 4: Wide-obstacle lateral escape fallback when vertical space below is tight
    for (const obs of hitObstacles) {
      const obsLeftEscape = obs.left - cardWidth - 10;
      const obsRightEscape = obs.right + 10;
      const distLeft = Math.abs(obsLeftEscape + cardWidth * 0.5 - target.x);
      const distRight = Math.abs(obsRightEscape + cardWidth * 0.5 - target.x);
      const orderedEscapes: Array<{ slot: XcomAnchorSlot; rawLeft: number }> =
        distLeft <= distRight
          ? [
              { slot: "left", rawLeft: obsLeftEscape },
              { slot: "right", rawLeft: obsRightEscape },
            ]
          : [
              { slot: "right", rawLeft: obsRightEscape },
              { slot: "left", rawLeft: obsLeftEscape },
            ];
      for (const esc of orderedEscapes) {
        for (const tryTop of [prefClamped.top, frameMinY, maxAllowedTop]) {
          const c = clampPos(esc.rawLeft, tryTop);
          if (isCleanRect(makeRect(c.left, c.top))) {
            return makeCleanResult(esc.slot, c.left, c.top);
          }
        }
      }
    }
  }

  // Phase 5: General radial / diagonal / corner non-occlusion fallback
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

    // If a candidate clips a HUD obstacle (e.g. #bottom-center-hud or #bench-tour-bar), also test shifted variants clear of that obstacle
    for (const obs of obstacles) {
      if (!rectsOverlap(rect, obs)) continue;
      pushCandidate(c.slot, clamped.left, obs.top - 10 - cardHeight, c.tier + 1);
      pushCandidate(c.slot, clamped.left, obs.bottom + 10, c.tier + 1);
      pushCandidate(c.slot, target.x + R + 14, obs.bottom + 10, c.tier + 1);
      pushCandidate(c.slot, target.x - R - 14 - cardWidth, obs.bottom + 10, c.tier + 1);
      pushCandidate(c.slot, obs.left - 10 - cardWidth, clamped.top, c.tier + 1);
      pushCandidate(c.slot, obs.right + 10, clamped.top, c.tier + 1);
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
      return Math.min(minT, o.top - 10 - cardHeight);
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

export interface XcomScoutPreviewHeader {
  attackerCode: string;
  attackerName: string;
  isEnemyGhost?: boolean;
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
  /** When set, marks this read-only preview as coming from a transient Multi-Ghost `👁 SCOUT` probe. */
  scoutPreview?: XcomScoutPreviewHeader | null;
}

export interface XcomDeckCallbacks {
  onSelectUnit?: (unitId: string) => void;
  onCycle?: (delta: -1 | 1) => void;
  /** When true (e.g. ShowcaseAutoPlayer actively playing or Clean HUD active), `#xcom-hover-card` stays hidden. */
  isSuppressed?: () => boolean;
  /** Optional storage override for deterministic headless unit tests of compact/expanded persistence. */
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
}

export interface XcomStep2TargetCardEntry {
  unitId: string;
  code: string;
  name: string;
  side: "south" | "north";
  isFriendlyToAttacker: boolean;
  isDown: boolean;
  hasUnspentTough: boolean;
  toughStatus: "ready" | "spent" | "blocked" | "none";
  toughBlockerReason?: string | null;
  isGolem: boolean;
  isMuradSplashDown?: boolean;
  minorProb: number;
  downProb: number;
  regularDownProb: number;
  stripToughProb: number;
  outOfActionProb: number;
  injuryChips: ModifierChip[];
}

export interface XcomStep2HoverSnapshot {
  weaponLabel: string;
  step1BadgeKind: "hit" | "crit" | "scatter" | "fumble" | "auto_hit";
  step1RollTotal: number | null;
  isAutoHit: boolean;
  rangeBadge: string;
  targets: XcomStep2TargetCardEntry[];
  activeUnitId: string;
}

export class XcomHoverCard {
  private container: HTMLElement;
  private cardEl: HTMLDivElement;

  private targetLocked = false;
  private activeDeckUnitId: string | null = null;
  private deckCallbacks: XcomDeckCallbacks | null = null;
  private expanded = false;
  private lastStep1Payload: {
    pos: XcomHoverPositionInput | null;
    preview: CombatPreviewContext;
  } | null = null;
  private lastStep2Payload: {
    pos: XcomHoverPositionInput | null;
    snapshot: XcomStep2HoverSnapshot;
  } | null = null;

  constructor(
    canvasStageContainer: HTMLElement,
    deckCallbacks?: XcomDeckCallbacks | null
  ) {
    this.container = canvasStageContainer;
    this.deckCallbacks = deckCallbacks ?? null;
    this.expanded = this.readExpandedPref();
    this.cardEl = document.createElement("div");
    this.cardEl.id = "xcom-hover-card";
    this.cardEl.className = "xcom-hover-card is-right-docked hidden";
    this.cardEl.setAttribute("aria-hidden", "true");
    this.cardEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    this.container.appendChild(this.cardEl);
  }

  private getStorage(): Pick<Storage, "getItem" | "setItem"> | null {
    if (this.deckCallbacks && "storage" in this.deckCallbacks) {
      return this.deckCallbacks.storage ?? null;
    }
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        return window.localStorage;
      }
      if (typeof localStorage !== "undefined") {
        return localStorage;
      }
    } catch {
      // Ignore restricted storage contexts
    }
    return null;
  }

  private readExpandedPref(): boolean {
    try {
      return this.getStorage()?.getItem(XCOM_EXPANDED_STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  }

  private persistExpandedPref(expanded: boolean): void {
    try {
      this.getStorage()?.setItem(
        XCOM_EXPANDED_STORAGE_KEY,
        expanded ? "true" : "false"
      );
    } catch {
      // Ignore storage quota/security errors
    }
  }

  getActiveDeckUnitId(): string | null {
    return this.activeDeckUnitId;
  }

  getRootEl(): HTMLDivElement {
    return this.cardEl;
  }

  isDocked(): boolean {
    return true;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setExpanded(expanded: boolean): void {
    const next = Boolean(expanded);
    if (this.expanded === next) return;
    this.expanded = next;
    this.persistExpandedPref(next);
    if (!this.cardEl.classList.contains("hidden")) {
      if (this.lastStep2Payload) {
        this.updateStep2(
          this.lastStep2Payload.pos,
          this.lastStep2Payload.snapshot
        );
      } else if (this.lastStep1Payload) {
        this.update(this.lastStep1Payload.pos, this.lastStep1Payload.preview);
      }
    }
  }

  toggleExpanded(): boolean {
    this.setExpanded(!this.expanded);
    return this.expanded;
  }

  syncLayout(): void {
    if (this.cardEl.classList.contains("hidden")) return;
    this.applyDockedPosition();
  }

  hide(): void {
    this.cardEl.classList.add("hidden");
    this.cardEl.classList.remove(
      "is-stacked",
      "stack-depth-2",
      "stack-depth-3",
      "is-deck-interactive",
      "is-target-locked"
    );
    this.cardEl.setAttribute("aria-hidden", "true");
  }

  resetAndHide(): void {
    this.targetLocked = false;
    this.activeDeckUnitId = null;
    this.lastStep1Payload = null;
    this.lastStep2Payload = null;
    this.hide();
  }

  private bindExpandToggle(): void {
    this.cardEl
      .querySelector<HTMLButtonElement>("[data-xcom-expand-toggle]")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleExpanded();
      });
  }

  update(
    posInput: Point2D | XcomHoverPositionInput | null,
    preview: CombatPreviewContext | null
  ): void {
    if (this.deckCallbacks?.isSuppressed?.()) {
      this.hide();
      return;
    }

    const pos: XcomHoverPositionInput | null = !posInput
      ? null
      : "cursorScreen" in posInput
      ? posInput
      : { cursorScreen: posInput };

    if (!preview || (!preview.targetUnit && !preview.targetPoint)) {
      this.targetLocked = false;
      this.lastStep1Payload = null;
      this.lastStep2Payload = null;
      this.hide();
      return;
    }

    this.lastStep1Payload = { pos, preview };
    this.lastStep2Payload = null;
    this.targetLocked = Boolean(pos?.targetLocked);
    this.cardEl.classList.toggle("is-expanded", this.expanded);
    this.cardEl.classList.toggle("is-compact", !this.expanded);
    this.cardEl.setAttribute(
      "data-xcom-mode",
      this.expanded ? "expanded" : "compact"
    );

    const { action, legality, cover, odds, targetDefense, blastPreview } =
      preview;
    const affectedTargets = preview.affectedTargets ?? [];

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

    const scoutPreview = pos?.scoutPreview ?? null;
    this.cardEl.classList.toggle("is-scout-preview", Boolean(scoutPreview));
    this.cardEl.setAttribute(
      "data-xcom-scout-mode",
      scoutPreview ? "scout" : "live"
    );
    const scoutBadgeHtml = scoutPreview
      ? `<span class="xcom-tag scout" data-xcom-scout-preview title="Read-only preview from [${escapeHtml(
          scoutPreview.attackerCode
        )}] ${escapeHtml(scoutPreview.attackerName)} scout ghost">👁 SCOUT PREVIEW</span>`
      : "";

    if (!legality.legal) {
      this.cardEl.classList.remove(
        "is-stacked",
        "stack-depth-2",
        "stack-depth-3",
        "is-deck-interactive"
      );
      this.cardEl.classList.toggle("is-target-locked", this.targetLocked);
      this.cardEl.setAttribute("data-xcom-active-uid", "");
      this.cardEl.setAttribute("data-xcom-deck-count", "0");
      this.cardEl.innerHTML = `
        <div class="xcom-head illegal">
          <div class="xcom-title-col">
            <div class="xcom-wpn">${escapeHtml(action.shortLabel)}</div>
            <div class="xcom-tgt">→ ${escapeHtml(targetTitle)}</div>
          </div>
          <div class="xcom-head-tags">
            ${scoutBadgeHtml}
            <span class="xcom-tag bad">ILLEGAL</span>
          </div>
        </div>
        <div class="xcom-illegal-reason">⛔ ${escapeHtml(
          legality.reason ?? "Invalid target"
        )}</div>
        <div class="xcom-click-hint">${
          scoutPreview
            ? "👁 Scout Preview (read-only) • Right-click ghost to remove • Esc to clear"
            : this.targetLocked
            ? "Target locked • Pick another target or press Esc"
            : "Move to clear LoS / range • Esc or Right-Click to exit"
        }</div>
      `;
      this.cardEl.classList.remove("hidden");
      this.cardEl.setAttribute("aria-hidden", "false");
      this.applyDockedPosition();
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
    this.cardEl.classList.toggle("is-target-locked", this.targetLocked);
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
    const effectiveMaxSpend = activeTarget
      ? activeTarget.maxSpendOdds ?? null
      : preview.maxSpendOdds ?? null;

    const hitProbRaw = effectiveOdds?.action.hitProb ?? 1;
    const toCondProb = (jointProb: number): number =>
      hitProbRaw > 1e-6 ? Math.min(1, Math.max(0, jointProb / hitProbRaw)) : 0;

    const hitPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.action.hitProb)
      : "100%";
    const critPct = effectiveOdds
      ? formatOddsPercent(effectiveOdds.action.critProb)
      : "0%";

    // Deliverable 3 (M7E.3): Tile 2 & Tile 3 lead with conditional Given-Hit Injury odds
    // (`P(Down | Hit)` / `P(Kill | Hit)`), with compound per-attack `Overall Kill` as secondary subline.
    const condDownBaseProb = effectiveOdds ? toCondProb(effectiveOdds.downProb) : 0;
    const condDownMaxProb = effectiveMaxSpend
      ? toCondProb(effectiveMaxSpend.downProb)
      : condDownBaseProb;
    const condRegDownBaseProb = effectiveOdds
      ? toCondProb(effectiveOdds.regularDownProb)
      : 0;
    const condStripBaseProb = effectiveOdds
      ? toCondProb(effectiveOdds.stripToughProb)
      : 0;
    const condStripMaxProb = effectiveMaxSpend
      ? toCondProb(effectiveMaxSpend.stripToughProb)
      : condStripBaseProb;
    const condKillBaseProb = effectiveOdds
      ? toCondProb(effectiveOdds.outOfActionProb)
      : 0;
    const condKillMaxProb = effectiveMaxSpend
      ? toCondProb(effectiveMaxSpend.outOfActionProb)
      : condKillBaseProb;
    const condMinorBaseProb = effectiveOdds
      ? toCondProb(effectiveOdds.minorHitProb)
      : 0;
    const condDownOrKillBaseProb = effectiveOdds
      ? toCondProb(effectiveOdds.downProb + effectiveOdds.outOfActionProb)
      : 0;
    const condDownOrKillMaxProb = effectiveMaxSpend
      ? toCondProb(effectiveMaxSpend.downOrKillProb)
      : condDownOrKillBaseProb;

    const condDownPct = formatOddsPercent(condDownBaseProb);
    const condDownMaxPct = formatOddsPercent(condDownMaxProb);
    const condRegDownPct = formatOddsPercent(condRegDownBaseProb);
    const condStripPct = formatOddsPercent(condStripBaseProb);
    const condStripMaxPct = formatOddsPercent(condStripMaxProb);
    const condKillPct = formatOddsPercent(condKillBaseProb);
    const condKillMaxPct = formatOddsPercent(condKillMaxProb);
    const condMinorPct = formatOddsPercent(condMinorBaseProb);

    const condKillBaseRound = Math.round(condKillBaseProb * 100);
    const condKillMaxRound = Math.round(condKillMaxProb * 100);
    const condDownBaseRound = Math.round(condDownBaseProb * 100);
    const condDownMaxRound = Math.round(condDownMaxProb * 100);
    const condDownOrKillBaseRound = Math.round(condDownOrKillBaseProb * 100);
    const condDownOrKillMaxRound = Math.round(condDownOrKillMaxProb * 100);
    const condStripBaseRound = Math.round(condStripBaseProb * 100);
    const condStripMaxRound = Math.round(condStripMaxProb * 100);

    const overallKillBaseRound = effectiveOdds
      ? Math.round(effectiveOdds.outOfActionProb * 100)
      : 0;
    const overallKillMaxRound = effectiveMaxSpend
      ? Math.round(effectiveMaxSpend.outOfActionProb * 100)
      : overallKillBaseRound;
    const overallStripBaseRound = effectiveOdds
      ? Math.round(effectiveOdds.stripToughProb * 100)
      : 0;
    const overallStripMaxRound = effectiveMaxSpend
      ? Math.round(effectiveMaxSpend.stripToughProb * 100)
      : overallStripBaseRound;

    const showKillRange = Boolean(
      effectiveMaxSpend && condKillMaxRound > condKillBaseRound
    );
    const showStripRange = Boolean(
      effectiveMaxSpend && condStripMaxRound > condStripBaseRound
    );
    const hasMaxSpendDelta = Boolean(
      effectiveMaxSpend &&
        (showKillRange ||
          showStripRange ||
          condDownMaxRound !== condDownBaseRound ||
          condDownOrKillMaxRound > condDownOrKillBaseRound)
    );
    const showDownRange = Boolean(
      hasMaxSpendDelta &&
        effectiveMaxSpend &&
        condDownMaxRound !== condDownBaseRound
    );
    const showDownOrKillSub = Boolean(
      hasMaxSpendDelta &&
        effectiveMaxSpend &&
        condDownOrKillMaxRound !== condDownOrKillBaseRound
    );
    const maxNukeCaption =
      effectiveMaxSpend && effectiveMaxSpend.nukeSources.length > 0
        ? `Max w/ ${effectiveMaxSpend.nukeSources.join(" + ")}`
        : "";
    const hasUnspentTough = Boolean(
      activeTarget
        ? activeTarget.hasUnspentTough
        : effectiveDefense?.hasUnspentTough
    );
    const toughStatus =
      effectiveDefense?.toughStatus ??
      (hasUnspentTough
        ? "ready"
        : effectiveDefense?.hasToughKeyword
        ? "spent"
        : "none");
    const toughBlockerReason = effectiveDefense?.toughBlockerReason ?? null;
    const xcomToughBadgeHtml =
      toughStatus === "ready"
        ? `<span class="xcom-tough-pill is-ready" data-xcom-tough-state="ready" title="TOUGH Ready: first Out of Action result becomes Down instead">🛡 TOUGH</span>`
        : toughStatus === "spent"
        ? `<span class="xcom-tough-pill is-spent" data-xcom-tough-state="spent" title="TOUGH already spent this match (model still retains the TOUGH Keyword)">🛡 TOUGH (SPENT)</span>`
        : toughStatus === "blocked"
        ? `<span class="xcom-tough-pill is-blocked" data-xcom-tough-state="blocked" title="${escapeHtml(
            toughBlockerReason ?? "TOUGH is blocked on this model"
          )}">🛡 TOUGH (BLOCKED)</span>`
        : "";

    const partitionedMods = partitionCombatModifiers(preview, {
      activeTarget,
    });
    const modRowsHtml = renderModifierRowsHtml(partitionedMods, {
      variant: "card",
    });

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
      const bb = effectiveOdds.bloodbathComparison;
      const bbCondDownPct = formatOddsPercent(toCondProb(bb.downProb));
      if (hasUnspentTough) {
        const bbCondStripPct = formatOddsPercent(toCondProb(bb.stripToughProb));
        const bbOverallStripPct = formatOddsPercent(bb.stripToughProb);
        alerts.push(
          `<span class="xcom-alert bloodbath">🩸 Bloodbath (if Hit): ${bbCondStripPct} Strip Tough • ${bbCondDownPct} Down (${bbOverallStripPct} overall)</span>`
        );
      } else {
        const bbCondKillPct = formatOddsPercent(toCondProb(bb.outOfActionProb));
        const bbOverallKillPct = formatOddsPercent(bb.outOfActionProb);
        alerts.push(
          `<span class="xcom-alert bloodbath">🩸 Bloodbath (if Hit): ${bbCondKillPct} Kill • ${bbCondDownPct} Down (${bbOverallKillPct} overall)</span>`
        );
      }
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
            <span class="xcom-cycle-stack-pill" data-xcom-cycle-stack-pill>Q / E Cycle (<span data-xcom-deck-counter>${
              activeIdx + 1
            }/${affectedTargets.length}</span>)</span>
            <button type="button" class="xcom-deck-nav-btn" data-xcom-deck-nav="-1" title="Previous target card (Q)" ${
              !this.targetLocked ? 'tabindex="-1"' : ""
            }>◀</button>
            <button type="button" class="xcom-deck-nav-btn" data-xcom-deck-nav="1" title="Next target card (E)" ${
              !this.targetLocked ? 'tabindex="-1"' : ""
            }>▶</button>
          </div>
        </div>
      `
      : "";

    let headerTargetHtml = `→ ${escapeHtml(targetTitle)}${
      xcomToughBadgeHtml ? ` ${xcomToughBadgeHtml}` : ""
    }`;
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
      )}</span>${xcomToughBadgeHtml ? ` ${xcomToughBadgeHtml}` : ""}`;
    }

    const footerHint = scoutPreview
      ? "👁 Scout Preview (read-only) • Right-click ghost to remove • Esc to clear"
      : isStacked
      ? this.targetLocked
        ? "🎯 Locked • Click card tabs or press Q / E to cycle targets"
        : "Click target to lock • Q / E cycles stacked cards once locked"
      : this.targetLocked
      ? "🎯 Target Locked — adjust modifiers in Combat Bar & Roll"
      : "Click target to lock • Esc / Right-Click to exit";

    const downValHtml =
      showDownRange && effectiveMaxSpend
        ? `<strong class="xcom-odd-val is-range" data-xcom-down-range><span class="xhc-range-nowrap">${condDownPct} → ${condDownMaxPct}</span></strong>`
        : `<strong class="xcom-odd-val" data-xcom-down-if-hit>${condDownPct}</strong>`;

    const downSubHtml = hasUnspentTough
      ? `<span class="xcom-odd-sub">7–8: ${condRegDownPct} • Minor ${condMinorPct}</span>`
      : showDownOrKillSub && effectiveMaxSpend
      ? `<span class="xcom-odd-sub" data-xcom-downkill-range>Down+Kill (if Hit) <span class="xhc-range-nowrap">${condDownOrKillBaseRound}% → ${condDownOrKillMaxRound}%</span></span>`
      : `<span class="xcom-odd-sub">Minor ${condMinorPct}</span>`;

    const overallKillSubHtml =
      effectiveOdds && !hasUnspentTough
        ? `<span class="xcom-if-hit-sub" data-xcom-overall-kill>Overall Kill: ${
            showKillRange && overallKillMaxRound !== overallKillBaseRound
              ? `<span class="xhc-range-nowrap">${overallKillBaseRound}% → ${overallKillMaxRound}%</span>`
              : `${overallKillBaseRound}%`
          }</span>`
        : "";

    const overallStripSubHtml =
      effectiveOdds && hasUnspentTough
        ? `<span class="xcom-if-hit-sub" data-xcom-overall-kill>Overall Strip: ${
            showStripRange && overallStripMaxRound !== overallStripBaseRound
              ? `<span class="xhc-range-nowrap">${overallStripBaseRound}% → ${overallStripMaxRound}%</span>`
              : `${overallStripBaseRound}%`
          }</span>`
        : "";

    const killBoxHtml = hasUnspentTough
      ? `
        <div class="xcom-odd-box kill tough-active">
          <span class="xcom-odd-lbl">KILL (IF HIT)</span>
          <strong class="xcom-odd-val" data-xcom-kill-if-hit>${condKillPct}</strong>
          <span class="xcom-strip-tough-pill"${
            showStripRange ? " data-xcom-strip-range" : ""
          }>🛡 STRIP TOUGH: ${
            showStripRange && effectiveMaxSpend
              ? `<span class="xhc-range-nowrap">${condStripPct} → ${condStripMaxPct}</span>`
              : condStripPct
          }</span>
          ${overallStripSubHtml}
          ${
            (showStripRange || showDownRange) && maxNukeCaption
              ? `<span class="xcom-nuke-sub" data-xcom-nuke-sources>${escapeHtml(
                  maxNukeCaption
                )}</span>`
              : ""
          }
        </div>
      `
      : `
        <div class="xcom-odd-box kill">
          <span class="xcom-odd-lbl">KILL (IF HIT)</span>
          ${
            showKillRange && effectiveMaxSpend
              ? `<strong class="xcom-odd-val is-range" data-xcom-kill-range><span class="xhc-range-nowrap">${condKillPct} → ${condKillMaxPct}</span></strong>`
              : `<strong class="xcom-odd-val" data-xcom-kill-if-hit>${condKillPct}</strong>`
          }
          ${overallKillSubHtml}
          ${
            (showKillRange || showDownRange || showDownOrKillSub) && maxNukeCaption
              ? `<span class="xcom-odd-sub xcom-nuke-sub" data-xcom-nuke-sources>${escapeHtml(
                  maxNukeCaption
                )}</span>`
              : effectiveDefense?.isGolem
              ? `<span class="xcom-odd-sub">🗿 GOLEM</span>`
              : ""
          }
        </div>
      `;

    const expandBtnHtml = `<button type="button" id="xcom-expand-toggle" class="xcom-expand-btn" data-xcom-expand-toggle aria-expanded="${
      this.expanded ? "true" : "false"
    }" title="${
      this.expanded
        ? "Collapse to compact % strip"
        : "Expand full HIT / INJURY modifiers & Bloodbath details"
    }">${this.expanded ? "▴" : "▾"}</button>`;

    const compactMetaTags: string[] = [];
    if (effectiveOdds && effectiveOdds.action.riskyEndActivationProb > 0) {
      compactMetaTags.push(`<span class="xcom-tag warn">⚡ Risky</span>`);
    }
    if (effectiveOdds?.bloodbathComparison) {
      compactMetaTags.push(`<span class="xcom-tag bb">🩸 BB</span>`);
    }

    const compactRangeCondition = cover.hasCover
      ? action.isMeleeAttack
        ? "OBSTACLE"
        : "COVER"
      : legality.isLongRange
      ? "LONG"
      : "CLEAR";
    const compactRangeVal = action.isMeleeAttack || action.isPistolInMelee
      ? `${legality.gap3D.toFixed(2)}"`
      : `${legality.gap3D.toFixed(1)}"`;
    const compactTargetLabel = activeTarget
      ? `[${activeTarget.profile.code}] ${activeTarget.profile.name}`
      : targetTitle;

    this.cardEl.setAttribute("data-xcom-stage", "step1");
    if (!this.expanded) {
      const compactKillHtml = hasUnspentTough
        ? `
          <div class="xcom-odd-box kill tough-active">
            <span class="xcom-odd-lbl">KILL</span>
            <strong class="xcom-odd-val${
              showStripRange ? " is-range" : ""
            }" data-xcom-kill-if-hit>${
              showStripRange && effectiveMaxSpend
                ? `<span class="xhc-range-nowrap">${condStripPct} → ${condStripMaxPct}</span>`
                : condKillPct
            }</strong>
            <span class="xcom-strip-tough-pill"${
              showStripRange ? " data-xcom-strip-range" : ""
            }>🛡 ${condStripPct}</span>
          </div>
        `
        : `
          <div class="xcom-odd-box kill">
            <span class="xcom-odd-lbl">KILL</span>
            ${
              showKillRange && effectiveMaxSpend
                ? `<strong class="xcom-odd-val is-range" data-xcom-kill-range><span class="xhc-range-nowrap">${condKillPct} → ${condKillMaxPct}</span></strong>`
                : `<strong class="xcom-odd-val" data-xcom-kill-if-hit>${condKillPct}</strong>`
            }
          </div>
        `;

      this.cardEl.innerHTML = `
        ${deckStripHtml}
        <div class="xcom-compact-head">
          <div class="xcom-compact-title" title="${escapeHtml(
            `${action.shortLabel} → ${compactTargetLabel}`
          )}">
            ${scoutBadgeHtml}
            <span class="xcom-wpn">${escapeHtml(action.shortLabel)}</span>
            <span class="xcom-compact-arrow">→</span>
            <span class="xcom-compact-tgt">${escapeHtml(compactTargetLabel)}</span>
            <span class="xcom-compact-sep">•</span>
            <span class="xcom-tag ${
              cover.hasCover || legality.isLongRange ? "warn" : "good"
            }">${escapeHtml(compactRangeVal)} ${escapeHtml(
        compactRangeCondition
      )}</span>
            ${compactMetaTags.join("")}
            ${xcomToughBadgeHtml}
          </div>
          ${expandBtnHtml}
        </div>
        <div class="xcom-odds-grid is-compact">
          <div class="xcom-odd-box hit">
            <span class="xcom-odd-lbl">HIT</span>
            <strong class="xcom-odd-val">${hitPct}</strong>
          </div>
          <div class="xcom-odd-box down">
            <span class="xcom-odd-lbl">DOWN</span>
            ${downValHtml}
          </div>
          ${compactKillHtml}
        </div>
      `;
    } else {
      this.cardEl.innerHTML = `
        ${deckStripHtml}
        <div class="xcom-head">
          <div class="xcom-title-col">
            <div class="xcom-wpn">${escapeHtml(action.shortLabel)}</div>
            <div class="xcom-tgt">${headerTargetHtml}</div>
          </div>
          <div class="xcom-head-tags">
            ${scoutBadgeHtml}
            <span class="xcom-tag neutral">${escapeHtml(rangeBadge)}</span>
            ${coverTag}
            ${elevTag}
            ${expandBtnHtml}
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
            <span class="xcom-odd-lbl">DOWN (IF HIT)</span>
            ${downValHtml}
            ${downSubHtml}
          </div>
          ${killBoxHtml}
        </div>

        ${modRowsHtml}
        ${
          alerts.length > 0
            ? `<div class="xcom-alerts-wrap">${alerts.join("")}</div>`
            : ""
        }
        <div class="xcom-click-hint">${footerHint}</div>
      `;
    }

    this.bindExpandToggle();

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
    this.applyDockedPosition();
  }

  /**
   * Live Step 2 (`combat_pre_injury`) renderer:
   * - Tile 1 shows `HIT LANDED` / `CRIT HIT` (`✓ <rollTotal>` or `✓ AUTO`) + `Step 2: Injury`.
   * - Tile 2 (`DOWN`) & Tile 3 (`KILL (OoA)`) display the exact post-hit conditional odds
   *   synced live to CombatPanel's Step 2 toggles/steppers.
   * - Hides stale Step 1 `⚡ Risky End` banner and renders live `🩸 INJURY` chips when expanded.
   */
  updateStep2(
    posInput: Point2D | XcomHoverPositionInput | null,
    snapshot: XcomStep2HoverSnapshot | null
  ): void {
    if (this.deckCallbacks?.isSuppressed?.()) {
      this.hide();
      return;
    }

    const pos: XcomHoverPositionInput | null = !posInput
      ? null
      : "cursorScreen" in posInput
      ? posInput
      : { cursorScreen: posInput };

    if (!snapshot || snapshot.targets.length === 0) {
      this.targetLocked = false;
      this.lastStep2Payload = null;
      this.hide();
      return;
    }

    this.lastStep2Payload = { pos, snapshot };
    this.lastStep1Payload = null;
    this.targetLocked = true;
    this.cardEl.classList.toggle("is-expanded", this.expanded);
    this.cardEl.classList.toggle("is-compact", !this.expanded);
    this.cardEl.setAttribute(
      "data-xcom-mode",
      this.expanded ? "expanded" : "compact"
    );
    const targets = snapshot.targets;

    const preferredId =
      pos?.activeDeckUnitId ?? snapshot.activeUnitId ?? this.activeDeckUnitId;
    let activeIdx = targets.findIndex((t) => t.unitId === preferredId);
    if (activeIdx < 0) activeIdx = 0;
    const active = targets[activeIdx];
    this.activeDeckUnitId = active.unitId;

    const isStacked = targets.length >= 2;
    this.cardEl.classList.toggle("is-stacked", isStacked);
    this.cardEl.classList.toggle(
      "stack-depth-2",
      isStacked && targets.length === 2
    );
    this.cardEl.classList.toggle(
      "stack-depth-3",
      isStacked && targets.length >= 3
    );
    this.cardEl.classList.toggle("is-deck-interactive", isStacked);
    this.cardEl.classList.add("is-target-locked");
    this.cardEl.setAttribute("data-xcom-stage", "step2");
    this.cardEl.setAttribute("data-xcom-active-uid", active.unitId);
    this.cardEl.setAttribute("data-xcom-deck-count", String(targets.length));

    const deckStripHtml = isStacked
      ? `
        <div class="xcom-deck-bar" data-xcom-deck-bar>
          <div class="xcom-deck-tabs">
            ${targets
              .map((t, idx) => {
                const isAct = idx === activeIdx;
                const sfx = `${t.isDown ? " ↓" : ""}${
                  t.hasUnspentTough ? " 🛡" : ""
                }`;
                const lbl = t.isFriendlyToAttacker
                  ? `⚠ [${t.code}${sfx}]`
                  : isAct
                  ? `[🎯 ${t.code}${sfx}]`
                  : `[${t.code}${sfx}]`;
                return `<button type="button" class="xcom-deck-tab side-${
                  t.side
                }${t.isFriendlyToAttacker ? " is-friendly" : ""}${
                  isAct ? " active" : ""
                }" data-xcom-deck-uid="${escapeHtml(t.unitId)}">${escapeHtml(
                  lbl
                )}</button>`;
              })
              .join("")}
          </div>
          <div class="xcom-deck-nav">
            <span class="xcom-cycle-stack-pill" data-xcom-cycle-stack-pill>Q / E Cycle (<span data-xcom-deck-counter>${
              activeIdx + 1
            }/${targets.length}</span>)</span>
            <button type="button" class="xcom-deck-nav-btn" data-xcom-deck-nav="-1" title="Previous target card (Q)">◀</button>
            <button type="button" class="xcom-deck-nav-btn" data-xcom-deck-nav="1" title="Next target card (E)">▶</button>
          </div>
        </div>
      `
      : "";

    const toughBadgeHtml =
      active.toughStatus === "ready"
        ? `<span class="xcom-tough-pill is-ready" data-xcom-tough-state="ready" title="TOUGH Ready: first Out of Action result becomes Down instead">🛡 TOUGH</span>`
        : active.toughStatus === "spent"
        ? `<span class="xcom-tough-pill is-spent" data-xcom-tough-state="spent" title="TOUGH already spent this match">🛡 TOUGH (SPENT)</span>`
        : active.toughStatus === "blocked"
        ? `<span class="xcom-tough-pill is-blocked" data-xcom-tough-state="blocked" title="${escapeHtml(
            active.toughBlockerReason ?? "TOUGH is blocked on this model"
          )}">🛡 TOUGH (BLOCKED)</span>`
        : "";

    const sfx = `${active.isDown ? " ↓" : ""}${
      active.hasUnspentTough ? " 🛡" : ""
    }`;
    const targetBadgeHtml = active.isFriendlyToAttacker
      ? `<span class="xcom-target-badge is-friendly">⚠ [${escapeHtml(
          active.code
        )} • FRIENDLY${sfx}]</span>`
      : `<span class="xcom-target-badge side-${active.side}">🎯 [${escapeHtml(
          active.code
        )}${sfx}]</span>`;

    const hitTitle =
      snapshot.step1BadgeKind === "crit"
        ? "CRIT HIT"
        : snapshot.step1BadgeKind === "scatter"
        ? "SCATTER HIT"
        : snapshot.step1BadgeKind === "fumble"
        ? "FUMBLE HIT"
        : "HIT LANDED";
    const hitVal =
      snapshot.isAutoHit || snapshot.step1RollTotal === null
        ? "✓ AUTO"
        : `✓ ${snapshot.step1RollTotal}`;

    const downPct = active.isMuradSplashDown
      ? "100%"
      : formatOddsPercent(active.downProb);
    const minorPct = active.isMuradSplashDown
      ? "0%"
      : formatOddsPercent(active.minorProb);
    const regDownPct = formatOddsPercent(active.regularDownProb);
    const killPct = active.isMuradSplashDown
      ? "0%"
      : formatOddsPercent(active.outOfActionProb);
    const stripToughPct = formatOddsPercent(active.stripToughProb);

    const downSubHtml = active.isMuradSplashDown
      ? `<span class="xcom-odd-sub">No Injury Roll</span>`
      : active.hasUnspentTough
      ? `<span class="xcom-odd-sub">7–8: ${regDownPct} • Minor ${minorPct}</span>`
      : `<span class="xcom-odd-sub">Minor ${minorPct}</span>`;

    const killBoxHtml = active.hasUnspentTough
      ? `
        <div class="xcom-odd-box kill tough-active">
          <span class="xcom-odd-lbl">KILL (OoA)</span>
          <strong class="xcom-odd-val" data-xcom-step2-kill>${killPct}</strong>
          <span class="xcom-strip-tough-pill">🛡 STRIP TOUGH: ${stripToughPct}</span>
        </div>
      `
      : `
        <div class="xcom-odd-box kill">
          <span class="xcom-odd-lbl">KILL (OoA)</span>
          <strong class="xcom-odd-val" data-xcom-step2-kill>${killPct}</strong>
          <span class="xcom-odd-sub">${
            active.isGolem ? "🗿 GOLEM" : "Conditional"
          }</span>
        </div>
      `;

    const injuryRowHtml =
      active.injuryChips.length > 0
        ? `
          <div class="xcom-mod-rows">
            <div class="xcom-mod-row is-injury">
              <span class="xcom-mod-row-label is-injury">🩸 INJURY</span>
              <div class="xcom-mod-row-chips">${renderModifierChipsHtml(
                active.injuryChips
              )}</div>
            </div>
          </div>
        `
        : "";

    const expandBtnHtml = `<button type="button" id="xcom-expand-toggle" class="xcom-expand-btn" data-xcom-expand-toggle aria-expanded="${
      this.expanded ? "true" : "false"
    }" title="${
      this.expanded
        ? "Collapse to compact Step 2 strip"
        : "Expand live Step 2 INJURY modifiers"
    }">${this.expanded ? "▴" : "▾"}</button>`;

    if (!this.expanded) {
      this.cardEl.innerHTML = `
        ${deckStripHtml}
        <div class="xcom-compact-head">
          <div class="xcom-compact-title">
            <span class="xcom-wpn">${escapeHtml(snapshot.weaponLabel)}</span>
            <span class="xcom-compact-arrow">→</span>
            <span class="xcom-compact-tgt">[${escapeHtml(active.code)}] ${escapeHtml(
        active.name
      )}</span>
            <span class="xcom-tag good">${escapeHtml(hitTitle)}</span>
            ${toughBadgeHtml}
          </div>
          ${expandBtnHtml}
        </div>
        <div class="xcom-odds-grid is-compact">
          <div class="xcom-odd-box hit is-landed">
            <span class="xcom-odd-lbl">${escapeHtml(hitTitle)}</span>
            <strong class="xcom-odd-val" data-xcom-step2-hit>${escapeHtml(
              hitVal
            )}</strong>
            <span class="xcom-odd-sub">Step 2: Injury</span>
          </div>
          <div class="xcom-odd-box down">
            <span class="xcom-odd-lbl">DOWN</span>
            <strong class="xcom-odd-val" data-xcom-step2-down>${downPct}</strong>
          </div>
          <div class="xcom-odd-box kill${
            active.hasUnspentTough ? " tough-active" : ""
          }">
            <span class="xcom-odd-lbl">KILL (OoA)</span>
            <strong class="xcom-odd-val" data-xcom-step2-kill>${killPct}</strong>
            ${
              active.hasUnspentTough
                ? `<span class="xcom-strip-tough-pill">🛡 ${stripToughPct}</span>`
                : ""
            }
          </div>
        </div>
      `;
    } else {
      this.cardEl.innerHTML = `
        ${deckStripHtml}
        <div class="xcom-head">
          <div class="xcom-title-col">
            <div class="xcom-wpn">${escapeHtml(snapshot.weaponLabel)}</div>
            <div class="xcom-tgt">${targetBadgeHtml} <span class="xcom-tgt-name">${escapeHtml(
        active.name
      )}</span>${toughBadgeHtml ? ` ${toughBadgeHtml}` : ""}</div>
          </div>
          <div class="xcom-head-tags">
            <span class="xcom-tag good">${escapeHtml(hitTitle)}</span>
            ${
              snapshot.rangeBadge
                ? `<span class="xcom-tag neutral">${escapeHtml(
                    snapshot.rangeBadge
                  )}</span>`
                : ""
            }
            ${expandBtnHtml}
          </div>
        </div>

        <div class="xcom-odds-grid">
          <div class="xcom-odd-box hit is-landed">
            <span class="xcom-odd-lbl">${escapeHtml(hitTitle)}</span>
            <strong class="xcom-odd-val" data-xcom-step2-hit>${escapeHtml(
              hitVal
            )}</strong>
            <span class="xcom-odd-sub">Step 2: Injury</span>
          </div>
          <div class="xcom-odd-box down">
            <span class="xcom-odd-lbl">DOWN</span>
            <strong class="xcom-odd-val" data-xcom-step2-down>${downPct}</strong>
            ${downSubHtml}
          </div>
          ${killBoxHtml}
        </div>

        ${injuryRowHtml}
        <div class="xcom-click-hint">🎲 Step 2 — adjust Injury modifiers in Combat Bar &amp; Roll Injury</div>
      `;
    }

    this.bindExpandToggle();

    if (isStacked) {
      this.cardEl
        .querySelectorAll<HTMLButtonElement>("[data-xcom-deck-uid]")
        .forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const uid = btn.dataset.xcomDeckUid;
            if (uid) this.deckCallbacks?.onSelectUnit?.(uid);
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
    this.applyDockedPosition();
  }

  private readBottomClearancePx(): number {
    try {
      const raw =
        typeof this.container.style?.getPropertyValue === "function"
          ? this.container.style.getPropertyValue("--bottom-hud-clearance")
          : "";
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    } catch {
      // Ignore headless stubs
    }
    return DEFAULT_BOTTOM_HUD_CLEARANCE_PX;
  }

  private applyDockedPosition(): void {
    const rawStage =
      typeof this.container.getBoundingClientRect === "function"
        ? this.container.getBoundingClientRect()
        : null;
    const stageRect = rawStage
      ? {
          left: rawStage.left,
          top: rawStage.top,
          width: rawStage.width || 1000,
          height: rawStage.height || 700,
        }
      : { left: 0, top: 0, width: 1000, height: 700 };
    const cardRect =
      typeof this.cardEl.getBoundingClientRect === "function"
        ? this.cardEl.getBoundingClientRect()
        : null;
    const placed = resolveRightDockedXcomCardPlacement({
      stageRect,
      benchBarRect: measureVisibleBenchTourBarRect(this.container),
      combatHudLogRect: measureVisibleCombatHudLogRect(this.container),
      bottomClearancePx: this.readBottomClearancePx(),
      cardWidthPx: cardRect?.width,
    });

    this.cardEl.style.left = "auto";
    this.cardEl.style.right = `${placed.rightPx}px`;
    this.cardEl.style.top = `${placed.topPx}px`;
    this.cardEl.style.maxHeight = `${placed.maxHeightPx}px`;
  }
}
