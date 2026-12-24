import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  CanvasRenderContext,
  ScreenBadgeBox,
} from "../src/engine/canvas/canvasTypes";
import {
  drawDeploymentZonePills,
  drawScenarioOverlayUnderlay,
} from "../src/engine/canvas/drawOverlays";
import {
  collectDeployedUnitScreenRects,
  makeCenteredScreenRect,
  screenRectsOverlap,
} from "../src/engine/canvas/labelDecollision";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  Point2D,
  ScenarioCanvasOverlaySpec,
  Side,
  UnitProfile,
} from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import {
  BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
  collectVisibleHudObstacles,
  rectIntersectsCircle,
  rectsOverlap,
  resolveXcomHoverCardPlacement,
  type ScreenAvoidCircle,
  type ScreenRect,
} from "../src/ui/xcomHoverCard";

function createMockCanvas2D(): {
  ctx: CanvasRenderingContext2D;
  fillTexts: Array<{ text: string; x: number; y: number }>;
} {
  const fillTexts: Array<{ text: string; x: number; y: number }> = [];
  const mock = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    lineDashOffset: 0,
    globalAlpha: 1,
    font: "10px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    save(): void {},
    restore(): void {},
    beginPath(): void {},
    closePath(): void {},
    moveTo(_x: number, _y: number): void {},
    lineTo(_x: number, _y: number): void {},
    arc(): void {},
    arcTo(): void {},
    rect(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    fill(): void {},
    stroke(): void {},
    setLineDash(): void {},
    getLineDash(): number[] {
      return [];
    },
    measureText(text: string): TextMetrics {
      return { width: text.length * 6.1 } as TextMetrics;
    },
    fillText(text: string, x: number, y: number): void {
      fillTexts.push({ text, x, y });
    },
  };
  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    fillTexts,
  };
}

function makeRenderContext(
  store: EngineStore,
  pxPerInch = 18,
  opts?: { cssWidth?: number; cssHeight?: number; offsetX?: number; offsetY?: number }
): CanvasRenderContext {
  const cssWidth = opts?.cssWidth ?? 1080;
  const cssHeight = opts?.cssHeight ?? 900;
  const offsetX = opts?.offsetX ?? 80;
  const offsetY = opts?.offsetY ?? 60;
  return {
    store,
    callbacks: {},
    cssWidth,
    cssHeight,
    pxPerInch,
    dragState: null,
    hovered: null,
    hoveredVertex: null,
    lastCursorWorld: null,
    domTerrainTooltipActive: false,
    worldToScreen(wx: number, wy: number): Point2D {
      const h = store.getState().board.height;
      return {
        x: offsetX + wx * pxPerInch,
        y: offsetY + (h - wy) * pxPerInch,
      };
    },
    screenToWorld(sx: number, sy: number): Point2D {
      const h = store.getState().board.height;
      return {
        x: (sx - offsetX) / pxPerInch,
        y: h - (sy - offsetY) / pxPerInch,
      };
    },
  };
}

function makeUnitProfile(
  id: string,
  code: string,
  side: Side,
  diameterMm = 32
): UnitProfile {
  return {
    id,
    side,
    name: `Test Unit ${code}`,
    code,
    factionId: side === "south" ? "new_antioch" : "heretic_legion",
    base: { kind: "round", diameterMm },
    silhouetteHeight: 1.5,
    move: 6,
    ranged: 0,
    melee: 0,
    armour: 0,
    fly: false,
    keywords: [],
    weapons: [],
    equipment: [],
    abilities: [],
    auras: [],
    ducats: 50,
    glory: 0,
  };
}

function make36x36DzStore(): EngineStore {
  const store = new EngineStore(v1_0Ruleset);
  const st = createBlankMatchState(v1_0Ruleset);
  st.board = { width: 36, height: 36 };
  store.replaceMatchState(st);
  store.spawnDeploymentZone({
    side: "north",
    label: 'North Deployment (6")',
    points: [
      { x: 0, y: 30 },
      { x: 36, y: 30 },
      { x: 36, y: 36 },
      { x: 0, y: 36 },
    ],
  });
  store.spawnDeploymentZone({
    side: "south",
    label: 'South Deployment (6")',
    points: [
      { x: 0, y: 0 },
      { x: 36, y: 0 },
      { x: 36, y: 6 },
      { x: 0, y: 6 },
    ],
  });
  return store;
}

describe("Milestone M6G — XcomHoverCard BenchTourBar Avoidance & DZ Canvas Pill Unit De-Collision", () => {
  it("1. XcomHoverCard avoids BenchTourBar & target disc across 1920x1080 and 1536x864 (125% DPI) while preserving standard mid-board placement", () => {
    const cardSize = { width: 288, height: 196 };

    // A) 1920x1080 desktop corridor (clearing 76px TopBar, 290px left dock, 300px right sidebar, 96px bottom HUD)
    const corridor1080: ScreenRect = {
      left: 10,
      top: 10,
      right: 1320,
      bottom: 898,
    };
    const benchTour1080: ScreenRect = {
      left: 195 - BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      top: 28 - BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      right: 1135 + BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      bottom: 102 + BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
    };

    // Upper-center target directly beneath BenchTourBar -> 0 overlap with BenchTourBar, 0 overlap with target disc, inside corridor
    const upperTarget1080: ScreenAvoidCircle = { x: 665, y: 120, radius: 38 };
    const placed1080 = resolveXcomHoverCardPlacement({
      target: upperTarget1080,
      cardSize,
      corridor: corridor1080,
      obstacles: [benchTour1080],
    });
    assert.equal(placed1080.overlapsHud, false);
    assert.equal(placed1080.overlapsTarget, false);
    assert.equal(
      rectsOverlap(placed1080.rect, benchTour1080),
      false,
      "XcomHoverCard must not overlap BenchTourBar on 1920x1080"
    );
    assert.equal(
      rectIntersectsCircle(placed1080.rect, upperTarget1080),
      false,
      "XcomHoverCard must not overlap target token disc on 1920x1080"
    );
    assert.ok(placed1080.rect.left >= corridor1080.left);
    assert.ok(placed1080.rect.right <= corridor1080.right);
    assert.ok(placed1080.rect.top >= corridor1080.top);
    assert.ok(placed1080.rect.bottom <= corridor1080.bottom);
    assert.ok(
      placed1080.rect.top >= benchTour1080.bottom + 9,
      `Expected card to slide below BenchTourBar (>= ${benchTour1080.bottom + 10}), got top=${placed1080.rect.top}`
    );

    // Determinism check (zero jitter)
    const placed1080Repeat = resolveXcomHoverCardPlacement({
      target: upperTarget1080,
      cardSize,
      corridor: corridor1080,
      obstacles: [benchTour1080],
    });
    assert.deepEqual(
      { left: placed1080Repeat.left, top: placed1080Repeat.top },
      { left: placed1080.left, top: placed1080.top }
    );

    // Unobstructed mid-board target keeps standard right-of-token lateral placement
    const midTarget: ScreenAvoidCircle = { x: 665, y: 460, radius: 38 };
    const placedMid = resolveXcomHoverCardPlacement({
      target: midTarget,
      cardSize,
      corridor: corridor1080,
      obstacles: [benchTour1080],
    });
    assert.equal(placedMid.slot, "right");
    assert.equal(placedMid.left, Math.round(midTarget.x + midTarget.radius + 10));
    assert.equal(placedMid.top, Math.round(midTarget.y - cardSize.height * 0.5));
    assert.equal(rectsOverlap(placedMid.rect, benchTour1080), false);
    assert.equal(rectIntersectsCircle(placedMid.rect, midTarget), false);

    // Target near left edge of BenchTourBar prefers opposite lateral side (left) cleanly
    const leftEdgeTarget: ScreenAvoidCircle = { x: 400, y: 100, radius: 36 };
    const narrowTourBar: ScreenRect = {
      left: 440,
      top: 28,
      right: 1180,
      bottom: 100,
    };
    const placedOpposite = resolveXcomHoverCardPlacement({
      target: leftEdgeTarget,
      cardSize,
      corridor: corridor1080,
      obstacles: [narrowTourBar],
    });
    assert.equal(placedOpposite.slot, "left");
    assert.equal(rectsOverlap(placedOpposite.rect, narrowTourBar), false);
    assert.equal(rectIntersectsCircle(placedOpposite.rect, leftEdgeTarget), false);

    // B) 1536x864 (125% DPI laptop) corridor
    const corridor864: ScreenRect = {
      left: 10,
      top: 10,
      right: 986,
      bottom: 688,
    };
    const benchTour864: ScreenRect = {
      left: 28 - BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      top: 28 - BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      right: 968 + BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      bottom: 106 + BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
    };
    const upperTarget864: ScreenAvoidCircle = { x: 498, y: 124, radius: 38 };
    const placed864 = resolveXcomHoverCardPlacement({
      target: upperTarget864,
      cardSize,
      corridor: corridor864,
      obstacles: [benchTour864],
    });
    assert.equal(placed864.overlapsHud, false);
    assert.equal(placed864.overlapsTarget, false);
    assert.equal(
      rectsOverlap(placed864.rect, benchTour864),
      false,
      "XcomHoverCard must not overlap BenchTourBar on 1536x864 (125% DPI)"
    );
    assert.equal(
      rectIntersectsCircle(placed864.rect, upperTarget864),
      false,
      "XcomHoverCard must not overlap target token disc on 1536x864 (125% DPI)"
    );
    assert.ok(placed864.rect.left >= corridor864.left);
    assert.ok(placed864.rect.right <= corridor864.right);
    assert.ok(placed864.rect.top >= corridor864.top);
    assert.ok(placed864.rect.bottom <= corridor864.bottom);

    // C) Wide-obstacle lateral escape fallback when vertical space below BenchTourBar is too tight
    const tightVerticalCorridor: ScreenRect = {
      left: 10,
      top: 10,
      right: 1320,
      bottom: 290,
    };
    const centerBarTight: ScreenRect = {
      left: 360,
      top: 28,
      right: 980,
      bottom: 104,
    };
    const targetTight: ScreenAvoidCircle = { x: 670, y: 120, radius: 36 };
    const placedTight = resolveXcomHoverCardPlacement({
      target: targetTight,
      cardSize,
      corridor: tightVerticalCorridor,
      obstacles: [centerBarTight],
    });
    assert.equal(placedTight.overlapsHud, false);
    assert.equal(placedTight.overlapsTarget, false);
    assert.equal(rectsOverlap(placedTight.rect, centerBarTight), false);
    assert.equal(rectIntersectsCircle(placedTight.rect, targetTight), false);
    assert.ok(
      placedTight.rect.right <= centerBarTight.left - 9 ||
        placedTight.rect.left >= centerBarTight.right + 9,
      `Expected lateral escape left/right of BenchTourBar when vertical space is tight, got [${placedTight.rect.left}, ${placedTight.rect.right}]`
    );

    // D) Headless Node guard + visible BenchTourBar DOM collection with 8px breathing margin
    assert.deepEqual(
      collectVisibleHudObstacles({ left: 0, top: 0, width: 1330, height: 900 }),
      [],
      "collectVisibleHudObstacles must safely return [] in headless Node without document"
    );

    const makeStubEl = (
      classes: string[],
      rect: { left: number; top: number; width: number; height: number }
    ) => ({
      classList: { contains: (c: string) => classes.includes(c) },
      getAttribute: () => null,
      getBoundingClientRect: () => ({
        left: rect.left,
        top: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        width: rect.width,
        height: rect.height,
      }),
    });

    const visibleTourBar = makeStubEl(["bench-tour-bar"], {
      left: 490,
      top: 104,
      width: 940,
      height: 72,
    });
    const hiddenTourBar = makeStubEl(["bench-tour-bar", "hidden"], {
      left: 490,
      top: 104,
      width: 940,
      height: 72,
    });

    const stubDocVisible = {
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes("bench-tour-bar") ? [visibleTourBar] : [],
    } as unknown as Document;

    const collectedVisible = collectVisibleHudObstacles(
      { left: 290, top: 76, width: 1330, height: 1004 },
      stubDocVisible
    );
    assert.equal(collectedVisible.length, 1);
    assert.deepEqual(collectedVisible[0], {
      left: 200 - BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      top: 28 - BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      right: 1140 + BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
      bottom: 100 + BENCH_TOUR_BAR_BREATHING_MARGIN_PX,
    });

    const stubDocHidden = {
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes("bench-tour-bar") ? [hiddenTourBar] : [],
    } as unknown as Document;
    assert.deepEqual(
      collectVisibleHudObstacles(
        { left: 290, top: 76, width: 1330, height: 1004 },
        stubDocHidden
      ),
      [],
      "Hidden BenchTourBar must not be added as an obstacle"
    );
  });

  it('2. North/South Deployment (6") canvas pills stay centered on an empty board and de-collide from outer DZ units strictly inside the DZ strip', () => {
    const store = make36x36DzStore();
    const state0 = store.getState();
    const northDz = state0.deploymentZones.find((d) => d.side === "north")!;
    const southDz = state0.deploymentZones.find((d) => d.side === "south")!;

    const pxPerInch = 18;
    const rcEmpty = makeRenderContext(store, pxPerInch);
    const boardTopY = rcEmpty.worldToScreen(0, 36).y;
    const boardBottomY = rcEmpty.worldToScreen(0, 0).y;
    const northDzInnerY = rcEmpty.worldToScreen(0, 30).y;
    const southDzInnerY = rcEmpty.worldToScreen(0, 6).y;
    const boardLeftX = rcEmpty.worldToScreen(0, 0).x;
    const boardRightX = rcEmpty.worldToScreen(36, 0).x;
    const centerScreenX = rcEmpty.worldToScreen(18, 18).x;

    // A) Empty board keeps default centered DZ pill placement (`0` shift)
    const emptyBoxes: ScreenBadgeBox[] = [];
    const emptyCenters = drawDeploymentZonePills(
      rcEmpty,
      createMockCanvas2D().ctx,
      store.getState(),
      null,
      null,
      emptyBoxes
    );
    const northEmpty = emptyCenters.get(northDz.id)!;
    const southEmpty = emptyCenters.get(southDz.id)!;
    assert.ok(
      Math.abs(northEmpty.x - centerScreenX) <= 0.5,
      `Expected empty-board North DZ pill centered at x=${centerScreenX}, got ${northEmpty.x}`
    );
    assert.ok(
      Math.abs(southEmpty.x - centerScreenX) <= 0.5,
      `Expected empty-board South DZ pill centered at x=${centerScreenX}, got ${southEmpty.x}`
    );
    assert.ok(
      Math.abs(northEmpty.y - rcEmpty.worldToScreen(18, 35).y) <= 0.5
    );
    assert.ok(
      Math.abs(southEmpty.y - rcEmpty.worldToScreen(18, 1).y) <= 0.5
    );

    // B) Deploy outer DZ units onto top-center North DZ (x=18", y=34.5") and bottom-center South DZ (x=18", y=1.5")
    store.applyMatchStateMutation((draft) => {
      draft.rosters.north.profiles.push(makeUnitProfile("n_center", "HL1", "north", 40));
      draft.units.n_center = {
        x: 18,
        y: 34.5,
        z: 0,
        rot: 180,
        flags: [],
        markers: { blood: 2 },
      };
      draft.rosters.south.profiles.push(makeUnitProfile("s_center", "NA1", "south", 40));
      draft.units.s_center = {
        x: 18,
        y: 1.5,
        z: 0,
        rot: 0,
        flags: ["down"],
        markers: { blessing: 1 },
      };
    });

    const rcSingle = makeRenderContext(store, pxPerInch);
    const singleBoxes: ScreenBadgeBox[] = [];
    const singleCenters = drawDeploymentZonePills(
      rcSingle,
      createMockCanvas2D().ctx,
      store.getState(),
      null,
      null,
      singleBoxes
    );
    const activeUnitRectsSingle = collectDeployedUnitScreenRects(
      rcSingle,
      store.getState(),
      { excludeOoA: true, ringPadPx: 6 }
    );
    assert.equal(activeUnitRectsSingle.length, 2);

    const assertDzPillClearAndInBand = (
      side: "north" | "south",
      center: Point2D,
      label: string,
      unitRects: readonly ReturnType<typeof makeCenteredScreenRect>[]
    ) => {
      const pw = label.length * 6.1 + 20;
      const ph = 22;
      const pillRect = makeCenteredScreenRect(center.x, center.y, pw, ph);

      for (const uRect of unitRects) {
        assert.equal(
          screenRectsOverlap(pillRect, uRect, 0),
          false,
          `${side} DZ pill [${pillRect.minX.toFixed(1)}..${pillRect.maxX.toFixed(1)}, ${pillRect.minY.toFixed(1)}..${pillRect.maxY.toFixed(1)}] must not overlap unit ${uRect.id}`
        );
      }

      // Must stay strictly inside board horizontal bounds (12px margin)
      assert.ok(
        pillRect.minX >= boardLeftX + 12 - 0.5 &&
          pillRect.maxX <= boardRightX - 12 + 0.5,
        `${side} DZ pill must stay clamped inside board width [${boardLeftX + 12}, ${boardRightX - 12}]`
      );

      // Must stay strictly inside the DZ screen band (never crossing y=36" or y=0" into board-edge rulers)
      if (side === "north") {
        assert.ok(
          pillRect.minY >= boardTopY + 3.5,
          `North DZ pill top (${pillRect.minY}) must stay strictly below y=36" board edge (${boardTopY})`
        );
        assert.ok(
          pillRect.maxY <= northDzInnerY - 3.5,
          `North DZ pill bottom (${pillRect.maxY}) must stay strictly inside North DZ inner line (${northDzInnerY})`
        );
      } else {
        assert.ok(
          pillRect.minY >= southDzInnerY + 3.5,
          `South DZ pill top (${pillRect.minY}) must stay strictly inside South DZ inner line (${southDzInnerY})`
        );
        assert.ok(
          pillRect.maxY <= boardBottomY - 3.5,
          `South DZ pill bottom (${pillRect.maxY}) must stay strictly above y=0" board edge (${boardBottomY})`
        );
      }
    };

    const northSingle = singleCenters.get(northDz.id)!;
    const southSingle = singleCenters.get(southDz.id)!;
    assertDzPillClearAndInBand("north", northSingle, northDz.label, activeUnitRectsSingle);
    assertDzPillClearAndInBand("south", southSingle, southDz.label, activeUnitRectsSingle);

    // Determinism check across fresh per-frame contexts
    const rcSingleRepeat = makeRenderContext(store, pxPerInch);
    const repeatCenters = drawDeploymentZonePills(
      rcSingleRepeat,
      createMockCanvas2D().ctx,
      store.getState(),
      null,
      null,
      []
    );
    assert.deepEqual(repeatCenters.get(northDz.id), northSingle);
    assert.deepEqual(repeatCenters.get(southDz.id), southSingle);

    // C) Multi-unit cluster across top-center North DZ and bottom-center South DZ
    store.applyMatchStateMutation((draft) => {
      draft.rosters.north.profiles.push(
        makeUnitProfile("n_left", "HL2", "north", 32),
        makeUnitProfile("n_right", "HL3", "north", 32),
        makeUnitProfile("n_inner", "HL4", "north", 40)
      );
      draft.units.n_left = { x: 15, y: 34.5, z: 0, rot: 180, flags: [], markers: {} };
      draft.units.n_right = { x: 21, y: 34.5, z: 0, rot: 180, flags: [], markers: {} };
      draft.units.n_inner = { x: 18, y: 32.0, z: 0, rot: 180, flags: [], markers: {} };

      draft.rosters.south.profiles.push(
        makeUnitProfile("s_left", "NA2", "south", 32),
        makeUnitProfile("s_right", "NA3", "south", 32),
        makeUnitProfile("s_inner", "NA4", "south", 40)
      );
      draft.units.s_left = { x: 15, y: 1.5, z: 0, rot: 0, flags: [], markers: {} };
      draft.units.s_right = { x: 21, y: 1.5, z: 0, rot: 0, flags: [], markers: {} };
      draft.units.s_inner = { x: 18, y: 4.0, z: 0, rot: 0, flags: [], markers: {} };
    });

    const rcCluster = makeRenderContext(store, pxPerInch);
    const clusterCenters = drawDeploymentZonePills(
      rcCluster,
      createMockCanvas2D().ctx,
      store.getState(),
      null,
      null,
      []
    );
    const activeUnitRectsCluster = collectDeployedUnitScreenRects(
      rcCluster,
      store.getState(),
      { excludeOoA: true, ringPadPx: 6 }
    );
    assert.equal(activeUnitRectsCluster.length, 8);
    assertDzPillClearAndInBand(
      "north",
      clusterCenters.get(northDz.id)!,
      northDz.label,
      activeUnitRectsCluster
    );
    assertDzPillClearAndInBand(
      "south",
      clusterCenters.get(southDz.id)!,
      southDz.label,
      activeUnitRectsCluster
    );

    // D) Out-of-Action unit at center does NOT displace the default centered DZ pill
    const ooaStore = make36x36DzStore();
    ooaStore.applyMatchStateMutation((draft) => {
      draft.rosters.north.profiles.push(makeUnitProfile("n_ooa", "DEAD", "north", 40));
      draft.units.n_ooa = {
        x: 18,
        y: 34.5,
        z: 0,
        rot: 180,
        flags: ["ooa"],
        markers: {},
      };
    });
    const rcOoA = makeRenderContext(ooaStore, pxPerInch);
    const ooaNorthDz = ooaStore.getState().deploymentZones.find((d) => d.side === "north")!;
    const ooaCenters = drawDeploymentZonePills(
      rcOoA,
      createMockCanvas2D().ctx,
      ooaStore.getState(),
      null,
      null,
      []
    );
    assert.ok(
      Math.abs(ooaCenters.get(ooaNorthDz.id)!.x - centerScreenX) <= 0.5,
      "Out-of-Action unit must not displace centered North DZ pill"
    );

    // E) +6" Infiltrator guide line pill also shifts laterally off a unit standing on the guide line midpoint
    const infStore = make36x36DzStore();
    infStore.applyMatchStateMutation((draft) => {
      draft.rosters.south.profiles.push(makeUnitProfile("s_inf", "INF", "south", 32));
      draft.units.s_inf = {
        x: 18,
        y: 12.2,
        z: 0,
        rot: 0,
        flags: [],
        markers: {},
      };
    });
    const rcInf = makeRenderContext(infStore, pxPerInch);
    const mockInf = createMockCanvas2D();
    const overlay: ScenarioCanvasOverlaySpec = {
      objectives: [],
      guideLines: [
        {
          side: "south",
          p1: { x: 0, y: 12 },
          p2: { x: 36, y: 12 },
          label: 'South Infiltrator (+6")',
        },
      ],
    };
    drawScenarioOverlayUnderlay(rcInf, mockInf.ctx, overlay);
    assert.equal(mockInf.fillTexts.length, 1);
    const guideTextDraw = mockInf.fillTexts[0];
    const infUnitRects = collectDeployedUnitScreenRects(rcInf, infStore.getState(), {
      excludeOoA: true,
      ringPadPx: 6,
    });
    const guidePillRect = makeCenteredScreenRect(
      guideTextDraw.x,
      guideTextDraw.y,
      guideTextDraw.text.length * 6.1 + 14,
      16
    );
    assert.equal(
      screenRectsOverlap(guidePillRect, infUnitRects[0], 0),
      false,
      '+6" Infiltrator guide line pill must clear deployed unit at midpoint'
    );
  });
});
