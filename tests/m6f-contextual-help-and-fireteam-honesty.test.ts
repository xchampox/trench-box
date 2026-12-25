import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState } from "../src/engine/state";
import type { MatchState, UnitProfile } from "../src/engine/types";
import { bootstrap } from "../src/main";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  extractUnitCombatActions,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { NEW_ANTIOCH_FACTION_IDS } from "../src/rulesets/v1_0/factions/newAntiochPassives";
import {
  buildSmoothLeaderPath,
  computeAnchorPair,
  computeClampedBadgePlacement,
  computeHelpHeaderGeometry,
  computeInspectPopoverRect,
  computeUnifiedGuideModalBounds,
  computeZoneCorridorRect,
  CONTEXTUAL_HELP_CONTROLS,
  CONTEXTUAL_HELP_ZONES,
  ContextualHelpOverlay,
  HELP_BADGE_VIEWPORT_MIN_PX,
  HELP_HEADER_RESERVED_HEIGHT,
  isRectVisibleInViewport,
  layoutZoneCallouts,
  normalizeRect,
  rectsOverlap,
  shouldHandleContextualHelpHotkey,
  type HelpPoint,
  type HelpRect,
  type ZoneLayoutCandidate,
} from "../src/ui/contextualHelpOverlay";
import { shouldHandleQuickStartHotkey } from "../src/ui/quickStartGuideModal";

function sampleCubicBezier(pathD: string, steps = 19): HelpPoint[] {
  const m = pathD.match(
    /^M\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+C\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/
  );
  assert.ok(m, `Expected cubic Bezier path, got: ${pathD}`);
  const [x0, y0, x1, y1, x2, y2, x3, y3] = m.slice(1).map(Number);
  const pts: HelpPoint[] = [];
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * x0 +
      3 * mt * mt * t * x1 +
      3 * mt * t * t * x2 +
      t * t * t * x3;
    const y =
      mt * mt * mt * y0 +
      3 * mt * mt * t * y1 +
      3 * mt * t * t * y2 +
      t * t * t * y3;
    pts.push({ x, y });
  }
  return pts;
}

function pointStrictlyInsideRect(pt: HelpPoint, rect: HelpRect, inset = 2): boolean {
  return (
    pt.x > rect.left + inset &&
    pt.x < rect.right - inset &&
    pt.y > rect.top + inset &&
    pt.y < rect.bottom - inset
  );
}

const REPO_ROOT = process.cwd();

function readBundledStylesFollowingImports(entryPath: string): string {
  const raw = fs.readFileSync(entryPath, "utf8").replace(/^\uFEFF/, "");
  const dir = path.dirname(entryPath);
  const parts: string[] = [raw];
  for (const m of raw.matchAll(/@import\s+["']([^"']+)["'];/g)) {
    const target = path.resolve(dir, m[1]);
    if (fs.existsSync(target)) {
      parts.push(readBundledStylesFollowingImports(target));
    }
  }
  return parts.join("\n");
}

function makeSimpleProfile(input: {
  id: string;
  code: string;
  name: string;
  side: "south" | "north";
  modelId: string;
  factionId: string;
  keywords: string[];
  equipmentIds: string[];
}): UnitProfile {
  return {
    id: input.id,
    code: input.code,
    name: input.name,
    side: input.side,
    unitType: input.name,
    modelId: input.modelId,
    factionId: input.factionId,
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    auras: [],
    keywords: input.keywords,
    combatStats: {
      rangedDice: 1,
      meleeDice: 1,
      armour: 0,
    },
    equipment: input.equipmentIds,
    loadout: {
      equipment: input.equipmentIds.map((id) => ({ id, name: id })),
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: input.keywords.map((k) => ({ id: `kw_${k.toLowerCase()}`, name: k })),
    },
  };
}

describe("M6F — F1 Contextual HUD Help Overlay, GEMINI.md Sync & FIRETEAM v0.1 Honesty", () => {
  it("1. validates help registry completeness, branding hygiene, visibility filtering, and 1920x1080 + 1536x864 non-overlapping layouts", () => {
    assert.ok(CONTEXTUAL_HELP_ZONES.length >= 6 && CONTEXTUAL_HELP_ZONES.length <= 8);
    assert.ok(CONTEXTUAL_HELP_CONTROLS.length >= 20);

    // Every control has non-empty title, inTrenchBox, and tabletopRule, and zero "AI" branding
    for (const z of CONTEXTUAL_HELP_ZONES) {
      assert.ok(z.title.trim().length > 0, `Zone ${z.id} missing title`);
      assert.ok(z.summary.trim().length > 0, `Zone ${z.id} missing summary`);
      assert.equal(/\bAI\b/.test(`${z.title} ${z.summary} ${(z.bullets ?? []).join(" ")}`), false, `Zone ${z.id} must not use "AI" branding`);
    }

    for (const c of CONTEXTUAL_HELP_CONTROLS) {
      assert.ok(c.title.trim().length > 0, `Control ${c.id} missing title`);
      assert.ok(c.inTrenchBox.trim().length > 0, `Control ${c.id} missing inTrenchBox`);
      assert.ok(c.tabletopRule.trim().length > 0, `Control ${c.id} missing tabletopRule`);
      assert.ok(c.selectors.length > 0, `Control ${c.id} missing selectors`);
      assert.equal(
        /\bAI\b/.test(`${c.title} ${c.inTrenchBox} ${c.tabletopRule}`),
        false,
        `Control ${c.id} must not use "AI" branding`
      );
    }

    // Key required controls are all registered
    const controlIds = new Set(CONTEXTUAL_HELP_CONTROLS.map((c) => c.id));
    for (const requiredId of [
      "move_los",
      "xray",
      "threat",
      "auto_z",
      "assist",
      "auras",
      "referee",
      "override",
      "act_taedium",
      "act_spell",
      "act_actions",
      "sin_donors",
      "launchpad",
      "auto_deploy",
    ]) {
      assert.ok(controlIds.has(requiredId), `Missing required help control: ${requiredId}`);
    }

    // Visibility filter drops zero-rect, display:none, visibility:hidden, opacity:0, and off-screen targets
    const vp = { width: 1536, height: 864 };
    assert.equal(
      isRectVisibleInViewport(normalizeRect({ left: 10, top: 10, width: 0, height: 30 }), vp),
      false
    );
    assert.equal(
      isRectVisibleInViewport(normalizeRect({ left: 10, top: 10, width: 40, height: 30 }), vp, {
        display: "none",
      }),
      false
    );
    assert.equal(
      isRectVisibleInViewport(normalizeRect({ left: 10, top: 10, width: 40, height: 30 }), vp, {
        visibility: "hidden",
      }),
      false
    );
    assert.equal(
      isRectVisibleInViewport(normalizeRect({ left: 10, top: 10, width: 40, height: 30 }), vp, {
        opacity: "0",
      }),
      false
    );
    assert.equal(
      isRectVisibleInViewport(normalizeRect({ left: 1700, top: 10, width: 100, height: 40 }), vp),
      false
    );
    assert.equal(
      isRectVisibleInViewport(normalizeRect({ left: 20, top: 20, width: 100, height: 40 }), vp),
      true
    );

    // Deterministic non-overlapping clamped layout across 1920x1080, 1920x950 (browser chrome deducted), and 1536x864 (125% DPI)
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1920, height: 950 },
      { width: 1536, height: 864 },
    ]) {
      const compact = viewport.width <= 1600;
      const w = compact ? 286 : 340;
      const sampleTargets: Record<string, { left: number; top: number; width: number; height: number }> = {
        topbar_row1: { left: 0, top: 0, width: viewport.width, height: 36 },
        topbar_row2: { left: 0, top: 36, width: viewport.width, height: 34 },
        left_dock: { left: 0, top: 70, width: compact ? 312 : 350, height: viewport.height - 70 },
        los_slice: { left: 8, top: viewport.height - 240, width: compact ? 296 : 334, height: 180 },
        right_sidebar: { left: viewport.width - (compact ? 308 : 324), top: 70, width: compact ? 308 : 324, height: viewport.height - 70 },
        center_stage: { left: compact ? 312 : 350, top: 70, width: viewport.width - (compact ? 620 : 674), height: viewport.height - 70 },
        bottom_bar: { left: compact ? 350 : 400, top: viewport.height - 64, width: viewport.width - (compact ? 700 : 800), height: 54 },
      };

      const headerGeom = computeHelpHeaderGeometry({
        topBarRect: normalizeRect({ left: 0, top: 0, width: viewport.width, height: 70 }),
        canvasStageRect: normalizeRect(sampleTargets.center_stage),
        headerWidth: 520,
        headerHeight: 44,
        viewport,
      });
      assert.ok(
        headerGeom.top >= 78,
        `Floating Help header must sit below TopBar Row 2 (got top=${headerGeom.top})`
      );

      // Unified Guide modal clears floating header by >= 10px
      const guideBounds = computeUnifiedGuideModalBounds({
        headerBottom: headerGeom.bottom,
        canvasStageRect: normalizeRect(sampleTargets.center_stage),
        bottomBarRect: normalizeRect(sampleTargets.bottom_bar),
        viewport,
      });
      assert.ok(
        guideBounds.top >= headerGeom.bottom + 10,
        `QuickStartGuideModal top (${guideBounds.top}) must clear floating header bottom (${headerGeom.bottom}) by >= 10px`
      );
      assert.ok(
        guideBounds.top + guideBounds.maxHeight <= sampleTargets.bottom_bar.top,
        `QuickStartGuideModal maxHeight must stay clear of active bottom bar at ${viewport.width}x${viewport.height}`
      );

      const leftDockRect = normalizeRect(sampleTargets.left_dock);
      const rightSidebarRect = normalizeRect(sampleTargets.right_sidebar);
      const bottomBarRect = normalizeRect(sampleTargets.bottom_bar);
      const corridorRect = computeZoneCorridorRect({
        viewport,
        leftDockRect,
        leftDockCollapsed: false,
        rightSidebarRect,
        rightSidebarCollapsed: false,
        headerRect: headerGeom.headerRect,
        bottomBarRect,
      });

      // Expanded sidebars: all 7 Zone Overview cards must slot inside the center corridor [leftDockRight + 10, rightSidebarLeft - 10]
      // with realistic tall card heights (including 220px bulleted TopBar cards on desktop and 198px on <=960px height)
      const shortHeight = viewport.height <= 960;
      const expandedCandidates: ZoneLayoutCandidate[] = CONTEXTUAL_HELP_ZONES.map((spec) => ({
        spec,
        targetRect: normalizeRect(sampleTargets[spec.id]),
        collapsed: false,
        cardWidth: w,
        cardHeight: spec.bullets ? (shortHeight ? 198 : 224) : shortHeight ? 138 : 152,
      }));

      const placed = layoutZoneCallouts(expandedCandidates, viewport, {
        headerRect: headerGeom.headerRect,
        corridorRect,
      });
      assert.equal(placed.length, CONTEXTUAL_HELP_ZONES.length);

      // Collapsed left dock still swaps to collapsed window-shade stub copy
      const collapsedPlaced = layoutZoneCallouts(
        expandedCandidates.map((c) =>
          c.spec.id === "left_dock"
            ? { ...c, collapsed: true, cardHeight: 104 }
            : c
        ),
        viewport,
        { headerRect: headerGeom.headerRect }
      );
      const collapsedLeftZone = collapsedPlaced.find((z) => z.spec.id === "left_dock")!;
      assert.equal(collapsedLeftZone.collapsed, true);
      assert.match(collapsedLeftZone.summary, /Collapsed window-shade stub/i);

      // Side-aware target anchors on wide bars: Row 1 points up-left, Row 2 points up-right, Bottom Bar anchors on top edge
      const row1Zone = placed.find((z) => z.spec.id === "topbar_row1")!;
      const row2Zone = placed.find((z) => z.spec.id === "topbar_row2")!;
      const bottomZone = placed.find((z) => z.spec.id === "bottom_bar")!;
      assert.equal(row1Zone.anchorPoint.y, sampleTargets.topbar_row1.top + sampleTargets.topbar_row1.height);
      assert.ok(
        row1Zone.anchorPoint.x < row1Zone.cardAnchorPoint.x,
        `TopBar Row 1 leader should point up-left (anchorX=${row1Zone.anchorPoint.x} < cardAnchorX=${row1Zone.cardAnchorPoint.x})`
      );
      assert.equal(row2Zone.anchorPoint.y, sampleTargets.topbar_row2.top + sampleTargets.topbar_row2.height);
      assert.ok(
        row2Zone.anchorPoint.x > row2Zone.cardAnchorPoint.x,
        `TopBar Row 2 leader should point up-right (anchorX=${row2Zone.anchorPoint.x} > cardAnchorX=${row2Zone.cardAnchorPoint.x})`
      );
      assert.equal(bottomZone.anchorPoint.y, sampleTargets.bottom_bar.top);
      // Active Bottom Action Bar sits at bottom-center of the center corridor directly above ActivationBar
      const corridorCenterX = (corridorRect.left + corridorRect.right) * 0.5;
      const bottomCardCenterX = (bottomZone.cardRect.left + bottomZone.cardRect.right) * 0.5;
      assert.ok(
        Math.abs(bottomCardCenterX - corridorCenterX) <= 24,
        `Active Bottom Action Bar should sit at bottom-center of corridor (cardCx=${bottomCardCenterX}, corridorCx=${corridorCenterX})`
      );

      // Active Center Stage focal anchor stays within 50%–65% height of #canvas-stage and 48–64px outside card
      const centerZone = placed.find((z) => z.spec.id === "center_stage")!;
      const stageRect = normalizeRect(sampleTargets.center_stage);
      const focalMinY = stageRect.top + stageRect.height * 0.5;
      const focalMaxY = stageRect.top + stageRect.height * 0.65;
      assert.ok(
        centerZone.anchorPoint.y >= focalMinY - 2 && centerZone.anchorPoint.y <= focalMaxY + 2,
        `Active Center Stage anchor Y (${centerZone.anchorPoint.y}) must sit in 50%–65% of #canvas-stage (${focalMinY}..${focalMaxY})`
      );
      const centerGap = Math.hypot(
        centerZone.anchorPoint.x - centerZone.cardAnchorPoint.x,
        centerZone.anchorPoint.y - centerZone.cardAnchorPoint.y
      );
      assert.ok(
        centerGap >= 46 && centerGap <= 66,
        `Active Center Stage anchor offset (${centerGap}) must be 48–64px outside card border`
      );

      for (let i = 0; i < placed.length; i += 1) {
        const a = placed[i];
        // Center-corridor bounds: zero overlap with expanded LeftTacticalDock, RightSidebar, .tb-f1-header, or ActivationBar
        assert.ok(
          a.cardRect.left >= leftDockRect.right + 10,
          `${a.spec.id} overlapped LeftTacticalDock at ${viewport.width}x${viewport.height} (left=${a.cardRect.left}, dockRight=${leftDockRect.right})`
        );
        assert.ok(
          a.cardRect.right <= rightSidebarRect.left - 10,
          `${a.spec.id} overlapped RightSidebar at ${viewport.width}x${viewport.height} (right=${a.cardRect.right}, sidebarLeft=${rightSidebarRect.left})`
        );
        assert.ok(
          a.cardRect.top >= headerGeom.bottom + 8,
          `${a.spec.id} overlapped floating Help header at ${viewport.width}x${viewport.height} (top=${a.cardRect.top}, headerBottom=${headerGeom.bottom})`
        );
        assert.ok(
          a.cardRect.bottom <= bottomBarRect.top - 12,
          `${a.spec.id} overlapped ActivationBar at ${viewport.width}x${viewport.height} (bottom=${a.cardRect.bottom}, bottomBarTop=${bottomBarRect.top})`
        );
        assert.equal(rectsOverlap(a.cardRect, leftDockRect, 0), false);
        assert.equal(rectsOverlap(a.cardRect, rightSidebarRect, 0), false);
        assert.equal(rectsOverlap(a.cardRect, bottomBarRect, 0), false);
        assert.equal(
          rectsOverlap(a.cardRect, headerGeom.headerRect, 0),
          false,
          `${a.spec.id} overlapped floating Help mode bar at ${viewport.width}x${viewport.height}`
        );
        assert.match(a.leaderPath, /^M\s+-?\d+\s+-?\d+\s+C\s+/, "Leader path must be a smooth cubic Bezier");

        // Zero Bezier curve sample points may penetrate the card's own interior (or any sibling zone card interior)
        const curvePts = sampleCubicBezier(a.leaderPath);
        for (const pt of curvePts) {
          assert.equal(
            pointStrictlyInsideRect(pt, a.cardRect, 2),
            false,
            `${a.spec.id} leader curve crossed inside its own card at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`
          );
          for (const sibling of placed) {
            if (sibling.spec.id === a.spec.id) continue;
            assert.equal(
              pointStrictlyInsideRect(pt, sibling.cardRect, 2),
              false,
              `${a.spec.id} leader curve crossed inside sibling card ${sibling.spec.id} at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`
            );
          }
        }

        for (let j = i + 1; j < placed.length; j += 1) {
          assert.equal(
            rectsOverlap(a.cardRect, placed[j].cardRect, 0),
            false,
            `Zone cards ${a.spec.id} and ${placed[j].spec.id} overlapped at ${viewport.width}x${viewport.height}`
          );
        }
      }

      // Inspect popover clamping & smooth outward-normal Bezier arrow
      const pop = computeInspectPopoverRect(
        normalizeRect({ left: viewport.width - 110, top: 6, width: 98, height: 28 }),
        { width: 350, height: 188 },
        viewport,
        { headerRect: headerGeom.headerRect }
      );
      assert.ok(pop.rect.left >= 12 && pop.rect.right <= viewport.width - 12);
      assert.ok(pop.rect.top >= HELP_HEADER_RESERVED_HEIGHT && pop.rect.bottom <= viewport.height - 12);
      assert.equal(
        pop.leaderPath,
        buildSmoothLeaderPath(pop.targetAnchor, pop.cardAnchor, {
          fromSide: pop.targetSide,
          toSide: pop.cardSide,
        })
      );
      for (const pt of sampleCubicBezier(pop.leaderPath)) {
        assert.equal(
          pointStrictlyInsideRect(pt, pop.rect, 2),
          false,
          `Inspect leader crossed inside inspect card at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`
        );
      }

      // TopBar Row 1 & flush-right ⓘ badges are strictly clamped inside viewport (>= 3px margin)
      const row1LeftBadge = computeClampedBadgePlacement(
        normalizeRect({ left: 190, top: 5, width: 120, height: 28 }),
        viewport
      );
      assert.equal(row1LeftBadge.tuckedTop, true);
      assert.ok(row1LeftBadge.viewportTop >= HELP_BADGE_VIEWPORT_MIN_PX);

      const row1FlushRightBadge = computeClampedBadgePlacement(
        normalizeRect({ left: viewport.width - 104, top: 5, width: 96, height: 28 }),
        viewport
      );
      assert.equal(row1FlushRightBadge.tuckedTop, true);
      assert.equal(row1FlushRightBadge.tuckedRight, true);
      assert.ok(row1FlushRightBadge.viewportTop >= HELP_BADGE_VIEWPORT_MIN_PX);
      assert.ok(row1FlushRightBadge.viewportRight <= viewport.width - HELP_BADGE_VIEWPORT_MIN_PX);

      // Direct computeAnchorPair smoke check
      const directPair = computeAnchorPair(
        normalizeRect({ left: 0, top: 0, width: viewport.width, height: 36 }),
        normalizeRect({ left: 16, top: 88, width: 320, height: 160 })
      );
      assert.equal(directPair.targetSide, "bottom");
      assert.equal(directPair.cardSide, "top");
    }
  });

  it("2. enforces unified F1 / ? co-open contract, CSS z-index/typography lift, headless MatchState purity, and zero zoom/scale", () => {
    // F1 triggers even if focused element looks editable; ? stays guarded on editable inputs
    assert.equal(shouldHandleContextualHelpHotkey({ key: "F1" }), true);
    assert.equal(shouldHandleContextualHelpHotkey({ key: "?" }), false);
    assert.equal(shouldHandleQuickStartHotkey({ key: "?" }), true);
    assert.equal(shouldHandleQuickStartHotkey({ key: "F1" }), false);

    // Headless Node instantiation defaults to Mode 2 (`zones` — M6H.4b) and switches cleanly to `inspect`
    const modeLog: string[] = [];
    const headlessOverlay = new ContextualHelpOverlay(null, {
      onModeChanged: (m) => modeLog.push(m),
    });
    assert.equal(headlessOverlay.isOpen(), false);
    assert.equal(headlessOverlay.getMode(), "zones");
    assert.equal(headlessOverlay.toggle(), true);
    assert.equal(headlessOverlay.isOpen(), true);
    assert.equal(headlessOverlay.getMode(), "zones");
    headlessOverlay.setMode("inspect");
    assert.equal(headlessOverlay.getMode(), "inspect");
    headlessOverlay.setMode("zones");
    assert.equal(headlessOverlay.getMode(), "zones");
    assert.deepEqual(modeLog, ["zones", "inspect", "zones"]);
    assert.equal(headlessOverlay.close(), true);
    assert.equal(headlessOverlay.isOpen(), false);

    const blank: MatchState = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal("contextualHelpOpen" in blank, false);
    assert.equal("helpOverlayMode" in blank, false);

    // Stylesheet @import cascade, z-index layering, and +10% lean-back typography contracts
    const styleEntry = path.join(REPO_ROOT, "src", "style.css");
    const entryText = fs.readFileSync(styleEntry, "utf8").replace(/^\uFEFF/, "");
    assert.match(entryText, /@import\s+["']\.\/styles\/14-contextual-help-overlay\.css["'];/);
    const bundled = readBundledStylesFollowingImports(styleEntry);
    assert.match(bundled, /\.tb-f1-overlay\b/);
    assert.match(bundled, /\.tb-f1-hotspot\b/);
    assert.match(bundled, /\.tb-f1-inspect-card\b/);
    assert.match(bundled, /\.qsg-backdrop\.is-unified-help\b/);
    assert.match(bundled, /\.qsg-dialog\.is-inspect-dimmed\s*\{[^}]*opacity:\s*0\.22/);

    // Verify `.tb-f1-overlay` uses `display: contents` when open and NEVER creates a stacking-context trap
    const overlayRuleMatch = bundled.match(/\.tb-f1-overlay\s*\{([^}]*)\}/);
    assert.ok(overlayRuleMatch, "Missing .tb-f1-overlay CSS rule");
    const overlayRuleBody = overlayRuleMatch[1];
    assert.match(overlayRuleBody, /display:\s*contents\s*;/, ".tb-f1-overlay must use display: contents when open");
    for (const forbidden of [
      /position:\s*(?:fixed|absolute|relative)/i,
      /\bz-index\s*:/i,
      /\btransform\s*:/i,
      /\bisolation\s*:/i,
      /\bcontain\s*:/i,
      /\bopacity\s*:/i,
      /\bfilter\s*:/i,
    ]) {
      assert.equal(
        forbidden.test(overlayRuleBody),
        false,
        `.tb-f1-overlay must not declare ${forbidden} (creates root stacking-context trap)`
      );
    }

    // Verify complete Help z-index ladder (9000..9060) sits strictly ABOVE all HUD panels & .combat-hud-log, in strictly ascending order:
    // HUD max <= 220 < scrim (9000) < svg-layer (9010) < zones-layer (9020) < hotspots-layer (9030) < co-open guide (9040) < inspect-svg (9050) < inspect-card (9055) < header (9060)
    const zIndexOf = (selectorPattern: RegExp): number => {
      const m = bundled.match(selectorPattern);
      assert.ok(m, `Missing z-index for ${selectorPattern}`);
      return Number.parseInt(m[1], 10);
    };
    const zTopBar = zIndexOf(/\.top-bar\s*\{[^}]*z-index:\s*(\d+)/);
    const zSideDrawer = zIndexOf(/\.side-drawer\s*\{[^}]*z-index:\s*(\d+)/);
    const zActivationBar = zIndexOf(/\.activation-bar-wrap\s*\{[^}]*z-index:\s*(\d+)/);
    const zCombatLog = zIndexOf(/\.combat-hud-log\s*\{[^}]*z-index:\s*(\d+)/);
    const zBenchPop = zIndexOf(/\.tb-bench-popover\s*\{[^}]*z-index:\s*(\d+)/);
    const maxHudZ = Math.max(zTopBar, zSideDrawer, zActivationBar, zCombatLog, zBenchPop);

    const zScrim = zIndexOf(/\.tb-f1-scrim\s*\{[^}]*z-index:\s*(\d+)/);
    const zZoneSvg = zIndexOf(/\.tb-f1-svg,\s*\.tb-f1-svg-layer\s*\{[^}]*z-index:\s*(\d+)/);
    const zZoneLayer = zIndexOf(/\.tb-f1-zones-layer\s*\{[^}]*z-index:\s*(\d+)/);
    const zHotspots = zIndexOf(/\.tb-f1-hotspots-layer\s*\{[^}]*z-index:\s*(\d+)/);
    const zGuide = zIndexOf(/\.qsg-backdrop\.is-unified-help\s*\{[^}]*z-index:\s*(\d+)/);
    const zInspectSvg = zIndexOf(/\.tb-f1-inspect-svg\s*\{[^}]*z-index:\s*(\d+)/);
    const zInspectCard = zIndexOf(/\.tb-f1-inspect-card\s*\{[^}]*z-index:\s*(\d+)/);
    const zHeader = zIndexOf(/\.tb-f1-header\s*\{[^}]*z-index:\s*(\d+)/);

    assert.ok(zScrim >= 9000, `Help scrim (${zScrim}) must be on >= 9000 root ladder`);
    assert.ok(zScrim > maxHudZ, `Help scrim (${zScrim}) must exceed all HUD z-indexes (max=${maxHudZ})`);
    assert.ok(zScrim < zZoneSvg, "Help scrim must sit behind Zone SVG");
    assert.ok(zZoneSvg < zZoneLayer, "Zone SVG must paint strictly behind Zone cards");
    assert.ok(zZoneLayer < zHotspots, "Hotspots layer must sit above Zone cards");
    assert.ok(zHotspots < zGuide, "Co-open QuickStartGuideModal must sit above hotspots layer");
    assert.ok(zGuide < zInspectSvg, "Inspect SVG leader must sit above dimmed QuickStartGuideModal");
    assert.ok(zInspectSvg < zInspectCard, "Inspect SVG leader must paint strictly behind Inspect card");
    assert.ok(zInspectCard < zHeader, "Floating Help header must stay topmost");

    // Outer QuickStartGuideModal wrapper must not block pointer events to perimeter .tb-f1-hotspot elements
    assert.match(
      bundled,
      /\.qsg-backdrop\.is-unified-help\s*\{[^}]*pointer-events:\s*none/,
      "Co-open QuickStartGuideModal outer wrapper must use pointer-events: none"
    );
    assert.match(
      bundled,
      /\.qsg-dialog\s*\{[^}]*pointer-events:\s*auto/,
      "QuickStartGuideModal card itself must stay pointer-events: auto"
    );

    // Single-row fit guards for ActivationBar & LeftTacticalDock TurnHud action row
    assert.match(bundled, /\.act-main-row\s*\{[^}]*flex-wrap:\s*nowrap/);
    assert.match(bundled, /\.turn-hud\.is-docked\s+\.thud-right\s*\{[^}]*flex-wrap:\s*nowrap/);

    // Verify lean-back typography lift & zero CSS zoom/scale on #app / #canvas-stage
    assert.match(bundled, /--font-size-base:\s*14px/);
    assert.match(bundled, /\.tb-f1-badge,\s*\.tb-f1-info-badge\s*\{[^}]*width:\s*20px[^}]*height:\s*20px[^}]*font-size:\s*12px/s);
    assert.match(bundled, /\.tb-f1-zone-card\s*\{[^}]*rgba\(13,\s*17,\s*24,\s*0\.96\)/);
    assert.match(bundled, /\.tb-f1-zone-card-title\s*\{[^}]*font-size:\s*15\.5px/);
    assert.match(bundled, /\.tb-f1-zone-card-copy\s*\{[^}]*font-size:\s*13\.5px/);
    assert.match(bundled, /\.tb-f1-inspect-text\s*\{[^}]*font-size:\s*13\.5px/);
    assert.equal(
      /(?:#app|#canvas-stage)[^{]*\{[^}]*(?:\bzoom\s*:|transform\s*:\s*scale\()/i.test(bundled),
      false,
      "Never use CSS zoom or transform: scale() on #app or #canvas-stage"
    );

    // Unified single Help button & co-open wiring contract across main.ts, topBar.ts, quickStartGuideModal.ts
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "main.ts"), "utf8");
    const topBarSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "ui", "topBar.ts"), "utf8");
    const qsgSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "ui", "quickStartGuideModal.ts"), "utf8");

    assert.equal(/id="tb-contextual-help"/.test(topBarSrc), false, "Separate #tb-contextual-help button must be merged into #tb-legend");
    assert.match(topBarSrc, /id="tb-legend"/);
    assert.match(topBarSrc, /Help &amp; HUD Guide \(F1 \/ \?\)/);
    assert.match(topBarSrc, /⚖ Referee: ON/, "TopBar Row 1 #tb-referee must remain untouched");
    assert.match(qsgSrc, /id="qsg-open-f1-btn"/);
    assert.match(qsgSrc, /🗺 View 7-Zone HUD Map/);
    assert.match(mainSrc, /new QuickStartGuideModal\(\s*document\.body/);
    assert.match(mainSrc, /new ContextualHelpOverlay\(document\.body/);
    assert.match(mainSrc, /shouldHandleContextualHelpHotkey/);
    assert.match(mainSrc, /openUnifiedHelp/);
    assert.match(mainSrc, /closeUnifiedHelp/);
    assert.match(mainSrc, /setInspectDimmed/);
    assert.match(mainSrc, /getSuppressedOverlapRect/);
    assert.match(mainSrc, /e\.stopPropagation\(\)/);
  });

  it("3. enforces FIRETEAM / joint-activation ⚠ v0.1 allowlist honesty while preserving Concentrated Attack Bloodbath", () => {
    const mustCarryV01 = [
      "kw_fireteam",
      "rl_newantiochfireteams",
      "rl_expertfireteams",
      "ab_loyalhound",
      "up_loyalhound",
      "ab_swornbrethren",
      "ab_swornbretheren",
      "ab_faithfulfollowers",
      "ab_loyalbeast",
      "up_loyalbeast",
      "eq_trenchcompanion",
      "sk_plutocracy",
    ];

    for (const id of mustCarryV01) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(id),
        false,
        `${id} must NOT be in FULLY_SCRIPTED_IN_MATCH_IDS (FIRETEAM queued for v0.2)`
      );
      assert.equal(
        PURE_STAT_OR_KEYWORD_BAKED_IDS.has(id),
        false,
        `${id} must NOT be in PURE_STAT_OR_KEYWORD_BAKED_IDS (FIRETEAM queued for v0.2)`
      );
      assert.equal(
        CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(id),
        false,
        `${id} must NOT be in CAMPAIGN_BOOKKEEPING_ONLY_IDS (FIRETEAM queued for v0.2)`
      );
    }

    // Verify importer emits non-bookkeeping ⚠ v0.1 notices for each audited rule
    const notices = classifyUnitUnscriptedNotices({
      factionId: NEW_ANTIOCH_FACTION_IDS.base,
      loadout: {
        equipment: [{ id: "eq_trenchcompanion", name: "Trench Companion" }],
        abilities: [
          { id: "ab_loyalhound", name: "Loyal Hound" },
          { id: "ab_swornbrethren", name: "Sworn Brethren" },
          { id: "ab_faithfulfollowers", name: "Faithful Followers" },
          { id: "ab_loyalbeast", name: "Loyal Beast" },
          { id: "rl_newantiochfireteams", name: "New Antioch Fireteams" },
          { id: "rl_expertfireteams", name: "Expert Fireteams" },
        ],
        upgrades: [],
        advancements: [{ id: "sk_plutocracy", name: "Plutocracy" }],
        injuries: [],
        keywords: [{ id: "kw_fireteam", name: "FIRETEAM" }],
      },
    }).filter((n) => !n.isBookkeepingOnly);

    const noticeIds = new Set(notices.map((n) => n.id.toLowerCase()));
    for (const id of [
      "eq_trenchcompanion",
      "ab_loyalhound",
      "ab_swornbrethren",
      "ab_faithfulfollowers",
      "ab_loyalbeast",
      "rl_newantiochfireteams",
      "rl_expertfireteams",
      "sk_plutocracy",
    ]) {
      assert.ok(noticeIds.has(id), `Expected non-bookkeeping ⚠ v0.1 notice for ${id}`);
    }

    // Verify Concentrated Attack 3-Blood Bloodbath combat hook still works live
    const lt = makeSimpleProfile({
      id: "na_lt",
      code: "LT",
      name: "New Antioch Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: NEW_ANTIOCH_FACTION_IDS.base,
      keywords: ["NEW ANTIOCH", "ELITE", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle"],
    });
    const partner = makeSimpleProfile({
      id: "na_st",
      code: "ST",
      name: "Shocktrooper",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: NEW_ANTIOCH_FACTION_IDS.base,
      keywords: ["NEW ANTIOCH", "FIRETEAM"],
      equipmentIds: ["eq_boltactionrifle"],
    });
    const foe = makeSimpleProfile({
      id: "hl_tr",
      code: "HT",
      name: "Heretic Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      keywords: ["HERETIC"],
      equipmentIds: ["eq_boltactionrifle"],
    });

    const state = createBlankMatchState(v1_0Ruleset);
    state.rosters.south.faction = NEW_ANTIOCH_FACTION_IDS.base;
    state.rosters.north.faction = "fc_hereticlegion";
    state.rosters.south.profiles = [lt, partner];
    state.rosters.north.profiles = [foe];
    state.units[lt.id] = { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[partner.id] = { x: 12, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
    state.units[foe.id] = { x: 10, y: 17, z: 0, rot: 180, markers: { blood: 3 }, flags: [] };
    state.activeSide = "south";
    state.matchConfig = {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 6600,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: { south: "human", north: "human" },
      terrainBuilderSide: "south",
      terrainEditedManually: true,
      provingGround: false,
    };
    state.scenarioState = {
      phase: "activation",
      dzRollOff: { southRoll: 6, northRoll: 2, chooserSide: "south", reason: "rolloff", resolved: true },
      deployment: {
        wave: "complete",
        nextSide: "south",
        firstStandardSide: "south",
        lastStandardPlacerSide: "north",
        infiltratorMode: "special",
        infiltratorBandInches: 8,
        placedOrderUnitIds: [lt.id, partner.id, foe.id],
      },
      startingMoraleCount: { south: 2, north: 1 },
      initiative: {
        turn: 1,
        standingCounts: { south: 2, north: 1 },
        tieBreakRoll: { south: 6, north: 2 },
        rawWinnerSide: "south",
        winnerSide: "south",
        morpheanMindAvailable: true,
        morpheanMindDecided: true,
        morpheanMindGivenBySide: null,
        morpheanMindLockedUnitId: null,
        pendingStartOfTurnTasks: [],
        decisionMade: true,
        firstActivationSide: "south",
      },
      sideFirstActivationTaken: { south: false, north: false },
      activeDeedIds: [],
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
      shakenBySide: { south: false, north: false },
      moraleCheckedThisTurn: { south: false, north: false },
      winner: null,
    } as MatchState["scenarioState"];

    const started = applyMatchAction(
      state,
      { type: "start_activation", side: "south", unitId: lt.id, fireteamPartnerId: partner.id },
      v1_0Ruleset
    );
    assert.equal(started.ok, true);
    started.state.activeActivation!.jointHitTargetIds = [
      `${partner.id}:${foe.id}`,
      `${lt.id}:${foe.id}`,
    ];
    const rifle = extractUnitCombatActions(started.state, v1_0Ruleset, lt.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_boltactionrifle")!;
    const prev = buildCombatPreviewContext({
      state: started.state,
      ruleset: v1_0Ruleset,
      attackerId: lt.id,
      action: rifle,
      targetUnitId: foe.id,
    });
    assert.equal(prev?.targetDefense?.bloodbathCost, 3);
    assert.equal(prev?.targetDefense?.bloodbathAvailable, true);
  });

  it("4. verifies root GEMINI.md matches M6A-M6F architectural seams with zero arbitrary max-LOC caps", () => {
    const gemini = fs.readFileSync(path.join(REPO_ROOT, "GEMINI.md"), "utf8").replace(/^\uFEFF/, "");
    for (const token of [
      "evaluateMove",
      "evaluateAttack",
      "listUnitKnownSpells",
      "TC_PREBAKED_DELTAS",
      "src/styles/",
      "ContextualHelpOverlay",
      "F1",
      "npm.cmd test",
      "npm.cmd run build",
    ]) {
      assert.ok(gemini.includes(token), `GEMINI.md missing required token: ${token}`);
    }
    // Verify no arbitrary numeric max-LOC ceiling guidelines crept into GEMINI.md
    assert.equal(
      /\b(?:<=|<|max)\s*\d+\s*-?\s*(?:lines|LOC)\b/i.test(gemini),
      false,
      "GEMINI.md must not contain arbitrary numeric max-LOC ceilings"
    );
  });

  it("5. end-to-end live-DOM unified F1/? co-open session, hover dimming, hotspot overlap suppression, Mode 1<->2 switching & close parity", () => {
    class MiniClassList {
      private set = new Set<string>();
      private el: MiniEl;
      constructor(el: MiniEl) {
        this.el = el;
      }
      _sync(raw: string): void {
        this.set = new Set(String(raw || "").trim().split(/\s+/).filter(Boolean));
      }
      private _flush(): void {
        this.el._className = [...this.set].join(" ");
      }
      add(...t: string[]): void {
        for (const x of t) if (x) this.set.add(x);
        this._flush();
      }
      remove(...t: string[]): void {
        for (const x of t) this.set.delete(x);
        this._flush();
      }
      toggle(t: string, force?: boolean): boolean {
        if (force === undefined) {
          if (this.set.has(t)) {
            this.set.delete(t);
            this._flush();
            return false;
          }
          this.set.add(t);
          this._flush();
          return true;
        }
        if (force) this.set.add(t);
        else this.set.delete(t);
        this._flush();
        return Boolean(force);
      }
      contains(t: string): boolean {
        return this.set.has(t);
      }
    }

    const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
    const parseAttrs = (s: string): Record<string, string> => {
      const out: Record<string, string> = {};
      const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(s)) !== null) out[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
      return out;
    };
    const matchSel = (el: MiniEl, sel: string): boolean => {
      const s = sel.trim();
      if (!s) return false;
      if (s.includes(",")) return s.split(",").some((p) => matchSel(el, p));
      if (/\s+/.test(s)) {
        const parts = s.split(/\s+/);
        if (!matchSel(el, parts[parts.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          let ok = false;
          while (cur) {
            if (matchSel(cur, parts[i])) {
              ok = true;
              cur = cur.parentElement;
              break;
            }
            cur = cur.parentElement;
          }
          if (!ok) return false;
        }
        return true;
      }
      // Handle :not(.hidden)
      let rest = s;
      const notMatch = rest.match(/:not\(\.([a-zA-Z0-9_-]+)\)/);
      if (notMatch) {
        if (el.classList.contains(notMatch[1])) return false;
        rest = rest.replace(notMatch[0], "");
      }
      const tagMatch = rest.match(/^([a-zA-Z0-9-]+)/);
      if (tagMatch) {
        if (el.tagName !== tagMatch[1].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
      }
      const partRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:(\*?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
      let pm: RegExpExecArray | null;
      while ((pm = partRe.exec(rest)) !== null) {
        if (pm[1] && el.id !== pm[1]) return false;
        if (pm[2] && !el.classList.contains(pm[2])) return false;
        if (pm[3]) {
          const val = el._attrs[pm[3]];
          if (val === undefined) return false;
          const expected = pm[5] ?? pm[6] ?? pm[7];
          if (expected !== undefined) {
            if (pm[4] === "*=" ? !val.includes(expected) : val !== expected) return false;
          }
        }
      }
      return true;
    };

    const customRects = new Map<string, { left: number; top: number; width: number; height: number }>();

    class MiniEl {
      tagName: string;
      nodeName: string;
      id = "";
      _className = "";
      classList: MiniClassList;
      _attrs: Record<string, string> = {};
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      children: MiniEl[] = [];
      _nodes: Array<MiniEl | string> = [];
      parentElement: MiniEl | null = null;
      parentNode: MiniEl | null = null;
      _innerHTML = "";
      value = "";
      checked = false;
      disabled = false;
      isContentEditable = false;
      width = 300;
      height = 150;
      offsetWidth = 300;
      offsetHeight = 40;
      scrollTop = 0;
      clientWidth = 300;
      clientHeight = 150;
      isConnected = true;
      private listeners = new Map<string, Array<(ev: unknown) => void>>();

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
        this.nodeName = this.tagName;
        this.classList = new MiniClassList(this);
      }
      get className(): string { return this._className; }
      set className(v: string) { this._className = String(v || ""); this.classList._sync(this._className); }
      get innerHTML(): string { return this._innerHTML; }
      set innerHTML(v: string) {
        this._innerHTML = String(v || "");
        this.children = [];
        this._nodes = [];
        const stack: MiniEl[] = [this];
        const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(this._innerHTML)) !== null) {
          if (m[0].startsWith("<!--")) continue;
          if (m[1]) {
            const close = m[1].toUpperCase();
            for (let i = stack.length - 1; i >= 1; i--) {
              if (stack[i].tagName === close) { stack.length = i; break; }
            }
          } else if (m[2]) {
            const tag = m[2].toLowerCase();
            const attrs = parseAttrs(m[3] || "");
            const selfClose = Boolean(m[4]) || VOID.has(tag);
            const el = new MiniEl(tag);
            for (const [k, val] of Object.entries(attrs)) {
              if (k === "id") el.id = val;
              else if (k === "class") el.className = val;
              else if (k === "value") el.value = val;
              else if (k === "disabled") { el.disabled = true; el.setAttribute(k, val); }
              else el.setAttribute(k, val);
            }
            stack[stack.length - 1].appendChild(el);
            if (!selfClose) stack.push(el);
          } else if (m[5]) {
            const txt = m[5].replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"');
            stack[stack.length - 1]._nodes.push(txt);
          }
        }
      }
      get textContent(): string {
        return this._nodes.map((n) => (typeof n === "string" ? n : n.textContent)).join("");
      }
      set textContent(v: string | null) {
        this.children = [];
        this._nodes = [String(v ?? "")];
      }
      appendChild(c: MiniEl): MiniEl {
        if (c.parentElement) c.parentElement.removeChild(c);
        c.parentElement = this;
        c.parentNode = this;
        this.children.push(c);
        this._nodes.push(c);
        return c;
      }
      removeChild(c: MiniEl): MiniEl {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
        const ni = this._nodes.indexOf(c);
        if (ni >= 0) this._nodes.splice(ni, 1);
        c.parentElement = null;
        c.parentNode = null;
        return c;
      }
      remove(): void { if (this.parentElement) this.parentElement.removeChild(this); }
      setAttribute(k: string, v: string): void {
        this._attrs[k] = String(v);
        if (k === "id") this.id = String(v);
        if (k === "class") this.className = String(v);
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          this.dataset[camel] = String(v);
        }
      }
      getAttribute(k: string): string | null { return k in this._attrs ? this._attrs[k] : null; }
      removeAttribute(k: string): void { delete this._attrs[k]; }
      hasAttribute(k: string): boolean { return k in this._attrs; }
      addEventListener(type: string, fn: (ev: unknown) => void): void {
        const arr = this.listeners.get(type) ?? [];
        arr.push(fn);
        this.listeners.set(type, arr);
      }
      removeEventListener(type: string, fn: (ev: unknown) => void): void {
        const arr = this.listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
      dispatchEvent(ev: { type: string; target?: unknown; stopPropagation?: () => void; preventDefault?: () => void }): boolean {
        if (!ev.target) ev.target = this;
        for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      }
      click(): void {
        if (this.disabled) return;
        this.dispatchEvent({ type: "click", stopPropagation: () => {}, preventDefault: () => {} });
      }
      focus(): void {}
      select(): void {}
      scrollIntoView(): void {}
      contains(node: MiniEl | null): boolean {
        let cur = node;
        while (cur) { if (cur === this) return true; cur = cur.parentElement; }
        return false;
      }
      closest(sel: string): MiniEl | null {
        let cur: MiniEl | null = this;
        while (cur) { if (matchSel(cur, sel)) return cur; cur = cur.parentElement; }
        return null;
      }
      getBoundingClientRect() {
        // Hidden element or ancestor -> zero rect
        let cur: MiniEl | null = this;
        while (cur) {
          if (cur.classList.contains("hidden")) {
            return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
          }
          cur = cur.parentElement;
        }
        const byId = this.id ? customRects.get(`#${this.id}`) : undefined;
        if (byId) {
          return { ...byId, right: byId.left + byId.width, bottom: byId.top + byId.height, x: byId.left, y: byId.top };
        }
        if (this.classList.contains("qsg-dialog")) {
          const left = Number.parseFloat(this.style.left) || 338;
          const top = Number.parseFloat(this.style.top) || 132;
          const width = Number.parseFloat(this.style.width) || 860;
          const height = Math.min(580, Number.parseFloat(this.style.maxHeight) || 580);
          return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top };
        }
        if (this.classList.contains("tb-f1-header")) {
          return { left: 500, top: 78, right: 1036, bottom: 122, width: 536, height: 44, x: 500, y: 78 };
        }
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
      }
      querySelectorAll(sel: string): MiniEl[] {
        const out: MiniEl[] = [];
        const walk = (n: MiniEl) => {
          for (const ch of n.children) {
            if (matchSel(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      }
      querySelector(sel: string): MiniEl | null { return this.querySelectorAll(sel)[0] ?? null; }
      getContext(type: string) {
        if (type !== "2d") return null;
        return new Proxy({}, {
          get: (t: Record<string, unknown>, p: string | symbol) =>
            p === "measureText" ? (txt: string) => ({ width: String(txt).length * 6 }) :
            p === "createLinearGradient" || p === "createRadialGradient" ? () => ({ addColorStop() {} }) :
            p in t ? t[p as string] : () => {},
          set: (t: Record<string, unknown>, p: string | symbol, v: unknown) => { t[p as string] = v; return true; },
        });
      }
    }

    // Realistic 1536x864 rects for perimeter HUD + an overlapping center-stage control
    customRects.set("#top-bar", { left: 0, top: 0, width: 1536, height: 70 });
    customRects.set("#canvas-stage", { left: 312, top: 70, width: 916, height: 794 });
    customRects.set("#spawner-drawer", { left: 0, top: 70, width: 312, height: 794 });
    customRects.set("#inspector-sidebar", { left: 1228, top: 70, width: 308, height: 794 });
    customRects.set("#tb-referee", { left: 940, top: 5, width: 105, height: 28 });
    customRects.set("#tb-report-bug", { left: 1428, top: 5, width: 100, height: 28 });
    customRects.set("#tb-legend", { left: 1040, top: 40, width: 196, height: 26 });
    customRects.set("#left-dock-shade-toggle", { left: 0, top: 70, width: 312, height: 32 });
    // Deliberately place a center control inside the Guide modal bounds to verify overlap suppression!
    customRects.set("#btour-next", { left: 720, top: 260, width: 110, height: 28 });

    const body = new MiniEl("body");
    body.innerHTML = `<div id="app"></div><button id="btour-next" type="button">Next</button>`;
    const storage = new Map<string, string>();
    const winListeners = new Map<string, Array<(ev: unknown) => void>>();

    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevGlobals: Record<string, unknown> = {
      Element: (globalThis as Record<string, unknown>).Element,
      HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
      HTMLCanvasElement: (globalThis as Record<string, unknown>).HTMLCanvasElement,
      HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
      HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
      HTMLSelectElement: (globalThis as Record<string, unknown>).HTMLSelectElement,
      HTMLTextAreaElement: (globalThis as Record<string, unknown>).HTMLTextAreaElement,
      HTMLDivElement: (globalThis as Record<string, unknown>).HTMLDivElement,
      ResizeObserver: (globalThis as Record<string, unknown>).ResizeObserver,
      document: (globalThis as Record<string, unknown>).document,
      window: (globalThis as Record<string, unknown>).window,
      requestAnimationFrame: (globalThis as Record<string, unknown>).requestAnimationFrame,
      cancelAnimationFrame: (globalThis as Record<string, unknown>).cancelAnimationFrame,
    };

    const localStorageStub = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, String(v)); },
      removeItem: (k: string) => { storage.delete(k); },
    };
    const winStub = {
      location: { href: "http://localhost:5173/", search: "", pathname: "/", hash: "" },
      history: { replaceState: () => {} },
      innerWidth: 1536,
      innerHeight: 864,
      devicePixelRatio: 1.25,
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        const arr = winListeners.get(t) ?? [];
        arr.push(fn);
        winListeners.set(t, arr);
      },
      removeEventListener: () => {},
      dispatchEvent: (ev: { type: string; [k: string]: unknown }) => {
        for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
      setTimeout: () => 0,
      clearTimeout: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", position: "static" }),
      navigator: { clipboard: { readText: async () => "", writeText: async () => {} } },
      localStorage: localStorageStub,
    };

    Object.assign(globalThis, {
      Element: MiniEl,
      HTMLElement: MiniEl,
      HTMLCanvasElement: MiniEl,
      HTMLButtonElement: MiniEl,
      HTMLInputElement: MiniEl,
      HTMLSelectElement: MiniEl,
      HTMLTextAreaElement: MiniEl,
      HTMLDivElement: MiniEl,
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      document: {
        body,
        documentElement: body,
        activeElement: null,
        createElement: (tag: string) => new MiniEl(tag),
        querySelector: (sel: string) => body.querySelector(sel),
        querySelectorAll: (sel: string) => body.querySelectorAll(sel),
        getElementById: (id: string) => body.querySelector(`#${id}`),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      window: winStub,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
    });
    Object.defineProperty(globalThis, "localStorage", { value: localStorageStub, configurable: true, writable: true });

    try {
      const app = bootstrap();

      // Single merged TopBar Row 2 button (#tb-legend), zero #tb-contextual-help
      assert.equal(body.querySelector("#tb-contextual-help"), null);
      const helpBtn = body.querySelector("#tb-legend")!;
      assert.ok(helpBtn);
      assert.ok(helpBtn.textContent.includes("Help & HUD Guide (F1 / ?)"));

      // 1) Pressing F1 opens ContextualHelpOverlay in `zones` (`🗺 Zone Overview`) first (M6H.4b),
      //    deferring QuickStartGuideModal until user switches to `📖 Guide + ⓘ Controls`
      winStub.dispatchEvent({ type: "keydown", key: "F1", preventDefault: () => {}, stopPropagation: () => {} });
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(
        app.contextualHelpOverlay.getRootElement().parentElement as unknown,
        body,
        "ContextualHelpOverlay must be a direct child of document.body when opened"
      );

      // Switch into `📖 Guide + ⓘ Controls` mode to co-open QuickStartGuideModal alongside perimeter hotspots
      body.querySelector("#tb-f1-mode-inspect")!.click();
      assert.equal(app.quickStartGuideModal.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "inspect");
      assert.equal(app.quickStartGuideModal.getRootElement().classList.contains("is-unified-help"), true);
      assert.equal(
        app.quickStartGuideModal.getRootElement().parentElement as unknown,
        body,
        "QuickStartGuideModal must be a direct child of document.body when opened in unified mode"
      );
      const qsgInlineZ = app.quickStartGuideModal.getRootElement().style.zIndex;
      const overlayInlineZ = app.contextualHelpOverlay.getRootElement().style.zIndex;
      assert.ok(!qsgInlineZ || Number(qsgInlineZ) >= 9000, `Unexpected low inline zIndex on QuickStartGuideModal: ${qsgInlineZ}`);
      assert.ok(!overlayInlineZ || Number(overlayInlineZ) >= 9000, `Unexpected low inline zIndex on ContextualHelpOverlay: ${overlayInlineZ}`);

      // Verify standalone QuickStartGuideModal.open() also re-parents directly onto document.body and clears low inline zIndex
      const canvasStageStub = body.querySelector("#canvas-stage")!;
      canvasStageStub.appendChild(app.quickStartGuideModal.getRootElement() as unknown as MiniEl);
      app.quickStartGuideModal.getRootElement().style.zIndex = "50";
      app.quickStartGuideModal.setUnifiedCoOpen(false);
      app.quickStartGuideModal.open();
      assert.equal(
        app.quickStartGuideModal.getRootElement().parentElement as unknown,
        body,
        "Standalone QuickStartGuideModal.open() must re-parent onto document.body (never #canvas-stage)"
      );
      assert.equal(app.quickStartGuideModal.getRootElement().style.zIndex, "");
      // Restore unified co-open state for remainder of test
      app.quickStartGuideModal.setUnifiedCoOpen(true);
      app.contextualHelpOverlay.refreshMeasurements();

      // Header sits below TopBar Row 2 and Guide modal sits >= 10px below Header
      const hdrGeom = app.contextualHelpOverlay.getLastHeaderGeometry()!;
      assert.ok(hdrGeom.top >= 78);
      const qsgTop = Number.parseFloat(app.quickStartGuideModal.getDialogElement().style.top);
      assert.ok(qsgTop >= hdrGeom.bottom + 10, `Expected Guide top (${qsgTop}) >= headerBottom+10 (${hdrGeom.bottom + 10})`);

      // Overlapping center hotspot (#btour-next) is suppressed in Mode 1 while perimeter hotspots remain active
      const mode1Ids = new Set(app.contextualHelpOverlay.getMeasuredControls().map((c) => c.spec.id));
      assert.equal(mode1Ids.has("bench_tour_controls"), false, "Hotspot overlapping QuickStartGuideModal must be suppressed");
      assert.equal(mode1Ids.has("referee"), true, "Perimeter TopBar hotspot must stay active");
      assert.equal(mode1Ids.has("report_bug"), true, "Flush-right TopBar hotspot must stay active");

      // Top-edge ⓘ badges on TopBar Row 1 are clamped >= 3px from top/right edges
      const reportBugMeasured = app.contextualHelpOverlay.getMeasuredControls().find((c) => c.spec.id === "report_bug")!;
      assert.ok(reportBugMeasured.badgePlacement.viewportTop >= 3);
      assert.ok(reportBugMeasured.badgePlacement.viewportRight <= 1536 - 3);

      // Hovering a perimeter ⓘ hotspot renders Inspect Card & smoothly dims QuickStartGuideModal; unhovering restores it
      const refHotspot = body.querySelector('[data-f1-control-id="referee"]')!;
      assert.ok(refHotspot);
      refHotspot.dispatchEvent({ type: "pointerenter" });
      assert.equal(app.quickStartGuideModal.isInspectDimmed(), true);
      assert.equal(body.querySelector("#tb-f1-inspect-card")!.classList.contains("hidden"), false);
      refHotspot.dispatchEvent({ type: "pointerleave" });
      assert.equal(app.quickStartGuideModal.isInspectDimmed(), false);
      assert.equal(body.querySelector("#tb-f1-inspect-card")!.classList.contains("hidden"), true);

      // 2) Clicking `🗺 View 7-Zone HUD Map` in Guide footer switches to Mode 2 (`zones`) and hides Guide
      body.querySelector("#qsg-open-f1-btn")!.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);

      // 3) Clicking `📖 Guide + ⓘ Controls` in floating mode bar restores Guide alongside perimeter hotspots
      body.querySelector("#tb-f1-mode-inspect")!.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "inspect");
      assert.equal(app.quickStartGuideModal.isOpen(), true);

      // 4) Close Parity: Escape, F1, ?, #tb-f1-close, #qsg-close-btn, and #tb-legend all close BOTH together
      winStub.dispatchEvent({ type: "keydown", key: "Escape", preventDefault: () => {}, stopPropagation: () => {} });
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(app.contextualHelpOverlay.isOpen(), false);

      // Re-open with `?` (defaults to `zones`) -> switch to Guide -> close with `#qsg-close-btn`
      winStub.dispatchEvent({ type: "keydown", key: "?", target: body, preventDefault: () => {} });
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      body.querySelector("#tb-f1-mode-inspect")!.click();
      assert.equal(app.quickStartGuideModal.isOpen(), true);
      body.querySelector("#qsg-close-btn")!.click();
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(app.contextualHelpOverlay.isOpen(), false);

      // Re-open with `#tb-legend` (defaults to `zones`) -> close with `#tb-f1-close`
      helpBtn.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      body.querySelector("#tb-f1-close")!.click();
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(app.contextualHelpOverlay.isOpen(), false);

      // Re-open with `F1` (defaults to `zones`) -> close with `?`
      winStub.dispatchEvent({ type: "keydown", key: "F1", preventDefault: () => {}, stopPropagation: () => {} });
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      winStub.dispatchEvent({ type: "keydown", key: "?", target: body, preventDefault: () => {} });
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(app.contextualHelpOverlay.isOpen(), false);
    } finally {
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });
});
