import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CanvasAnimationController,
  DEFAULT_ANIMATION_DURATIONS_MS,
} from "../src/engine/canvas/canvasAnimations";
import { drawOverUnitFxAnimations } from "../src/engine/canvas/drawAnimations";
import type { CanvasRenderContext } from "../src/engine/canvas/canvasTypes";
import { resolveSafeStraightLineDisplacement } from "../src/engine/matchLoop";
import {
  commitStagedMoveAction,
  createStagedMoveGhost,
} from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  applyMatchAction,
  evaluateActivationEconomy,
  formatDiceRollBreakdown,
  formatToastActionOutcome,
  getProvingGroundBench,
  LEFT_HAND_PATH_SPELL_ID,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  BenchTourController,
  computeTourStepFocusPoint,
  prepareBenchStateWithActivationDiff,
} from "../src/ui/benchTourBar";
import {
  COMBAT_HUD_LOG_BENCH_GAP_PX,
  DEFAULT_GLORIOUS_DEEDS_TOP_PX,
  resolveCombatHudLogPlacement,
  resolveGloriousDeedsOverlayTopPx,
} from "../src/ui/bottomHudClearance";
import { getFxSpeedMode, setFxSpeedMode } from "../src/ui/fxSpeed";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";
import {
  clearAllToasts,
  MAX_VISIBLE_TOASTS,
  mountHoverSafeToast,
} from "../src/ui/toastManager";
import { collectVisibleHudObstacles } from "../src/ui/xcomHoverCard";

function loadFullCssBundleFollowingImports(entryPath: string): string {
  const absEntry = path.resolve(entryPath);
  const dir = path.dirname(absEntry);
  const raw = fs.readFileSync(absEntry, "utf8");
  return raw.replace(/@import\s+["']([^"']+)["']\s*;/g, (_m, rel: string) => {
    const target = path.resolve(dir, rel);
    return `\n/* ${rel} */\n${fs.readFileSync(target, "utf8")}\n`;
  });
}

function makeProfile(
  overrides: Partial<UnitProfile> & {
    id: string;
    code: string;
    name: string;
    side: "south" | "north";
  }
): UnitProfile {
  return {
    unitType: "trooper",
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    rangedDice: 0,
    meleeDice: 0,
    armour: 0,
    keywords: [],
    auras: [],
    loadout: {
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }, { id: "eq_trenchclub", name: "Trench Club" }],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...overrides,
  };
}

function makeUnitState(
  overrides: Partial<UnitState> & { x: number; y: number }
): UnitState {
  return {
    z: 0,
    rot: 0,
    markers: { blood: 0, infection: 0, sin: 0, blessing: 0 },
    flags: [],
    ...overrides,
  };
}

interface MiniToastNode {
  tagName: string;
  className: string;
  textContent: string;
  children: MiniToastNode[];
  parentNode: MiniToastNode | null;
  attrs: Map<string, string>;
  listeners: Map<string, Array<(ev: { stopPropagation: () => void }) => void>>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  appendChild: (child: MiniToastNode) => MiniToastNode;
  remove: () => void;
  addEventListener: (
    type: string,
    fn: (ev: { stopPropagation: () => void }) => void
  ) => void;
  dispatch: (type: string) => void;
  querySelectorAll: (sel: string) => MiniToastNode[];
}

function makeMiniToastNode(tag = "div"): MiniToastNode {
  const classes = new Set<string>();
  const node: MiniToastNode = {
    tagName: tag.toUpperCase(),
    get className() {
      return Array.from(classes).join(" ");
    },
    set className(val: string) {
      classes.clear();
      for (const c of val.split(/\s+/).filter(Boolean)) classes.add(c);
    },
    textContent: "",
    children: [],
    parentNode: null,
    attrs: new Map(),
    listeners: new Map(),
    classList: {
      add: (...cls) => {
        for (const c of cls) classes.add(c);
      },
      remove: (...cls) => {
        for (const c of cls) classes.delete(c);
      },
      contains: (cls) => classes.has(cls),
    },
    setAttribute(k, v) {
      node.attrs.set(k, v);
    },
    appendChild(child) {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    remove() {
      if (!node.parentNode) return;
      const idx = node.parentNode.children.indexOf(node);
      if (idx >= 0) node.parentNode.children.splice(idx, 1);
      node.parentNode = null;
    },
    addEventListener(type, fn) {
      const list = node.listeners.get(type) ?? [];
      list.push(fn);
      node.listeners.set(type, list);
    },
    dispatch(type) {
      for (const fn of node.listeners.get(type) ?? []) {
        fn({ stopPropagation: () => {} });
      }
    },
    querySelectorAll(sel) {
      const cls = sel.startsWith(".") ? sel.slice(1) : sel;
      return node.children.filter((c) => c.classList.contains(cls));
    },
  };
  return node;
}

function makeRectPolygon(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
) {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

describe("M7F.4 — Live Visual QA Polish, Motion/Teleport/Economy FX, Push Sweep & Referee UX", () => {
  it("1. CSS contract (following @import): single outer GloriousDeeds scroll, right-docked BenchTourBar & override cues", () => {
    const css = loadFullCssBundleFollowingImports("src/style.css");

    // Deliverable 1.1: .gd-deed-card never compresses or spawns individual micro-scrollbars;
    // outer .gd-list / .gd-overlay-list owns the single vertical scrollbar
    assert.match(
      css,
      /\.gd-overlay-list,\s*\.gd-list\s*\{[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden;/s
    );
    assert.match(
      css,
      /\.gd-deed-row,\s*\.gd-deed-card\s*\{[^}]*flex-shrink:\s*0;[^}]*overflow:\s*visible;/s
    );
    assert.doesNotMatch(
      css,
      /\.gd-deed-row,\s*\.gd-deed-card\s*\{[^}]*overflow-x:\s*hidden;/s
    );

    // Deliverable 1.2: Right-docked compact BenchTourBar keeping NORTH EDGE & center clear
    assert.match(
      css,
      /\.bench-tour-bar\s*\{[^}]*top:\s*10px;[^}]*right:\s*12px;[^}]*left:\s*auto;[^}]*width:\s*min\(420px,\s*calc\(100%\s*-\s*24px\)\);/s
    );

    // Deliverable 4.2: Override-only amber dashed button styling + Reset Activation pill
    assert.match(
      css,
      /\.act-btn\.is-override-bypass\s*\{[^}]*border-style:\s*dashed;[^}]*#f59e0b/s
    );
    assert.match(css, /\.act-referee-reset-btn\s*\{[^}]*dashed\s+#f59e0b/s);
  });

  it("2. Right-docked BenchTourBar + .combat-hud-log (+8px) stacking, GloriousDeeds top-left clearance & HUD obstacle reporting", () => {
    assert.equal(COMBAT_HUD_LOG_BENCH_GAP_PX, 8);

    // Wide stage (1100px): right-docked 420px BenchTourBar does NOT horizontally overlap top-left Deeds (296px)
    const wideStage = { left: 350, top: 70, width: 1100, height: 780 };
    const rightBenchRect = {
      left: wideStage.left + (wideStage.width - 12 - 420),
      top: wideStage.top + 10,
      right: wideStage.left + (wideStage.width - 12),
      bottom: wideStage.top + 10 + 108,
      width: 420,
      height: 108,
    };

    const deedsWide = resolveGloriousDeedsOverlayTopPx({
      stageRect: wideStage,
      benchBarRect: rightBenchRect,
      overlayWidthPx: 296,
    });
    assert.equal(deedsWide.horizontallyOverlapsBench, false);
    assert.equal(deedsWide.top, DEFAULT_GLORIOUS_DEEDS_TOP_PX);

    // Narrow stage (640px): horizontal overlap shifts Deeds cleanly below BenchTourBar
    const narrowStage = { left: 0, top: 70, width: 640, height: 700 };
    const narrowBenchRect = {
      left: narrowStage.width - 12 - 420,
      top: narrowStage.top + 10,
      right: narrowStage.width - 12,
      bottom: narrowStage.top + 10 + 112,
      width: 420,
      height: 112,
    };
    const deedsNarrow = resolveGloriousDeedsOverlayTopPx({
      stageRect: narrowStage,
      benchBarRect: narrowBenchRect,
      overlayWidthPx: 296,
    });
    assert.equal(deedsNarrow.horizontallyOverlapsBench, true);
    assert.equal(deedsNarrow.top, 122 + 8);

    // Top-right .combat-hud-log shifts cleanly to BenchTourBar bottom + 8px
    const logPlacement = resolveCombatHudLogPlacement({
      stageRect: wideStage,
      hudLogRect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      benchBarRect: rightBenchRect,
      isCustomPositioned: false,
    });
    assert.equal(logPlacement.horizontallyOverlapsBench, true);
    assert.equal(logPlacement.clearedBenchBar, true);
    assert.equal(logPlacement.top, 118 + 8);

    // collectVisibleHudObstacles reports right-docked BenchTourBar rect inflated by 8px
    const stubBenchEl = {
      classList: { contains: () => false },
      getAttribute: () => null,
      getBoundingClientRect: () => rightBenchRect,
    };
    const mockDoc = {
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes("bench-tour-bar") ? [stubBenchEl] : [],
    };
    const obstacles = collectVisibleHudObstacles(
      wideStage,
      mockDoc as unknown as Document
    );
    assert.equal(obstacles.length, 1);
    assert.equal(obstacles[0].left, wideStage.width - 12 - 420 - 8);
    assert.equal(obstacles[0].top, 10 - 8);
    assert.equal(obstacles[0].right, wideStage.width - 12 + 8);
    assert.equal(obstacles[0].bottom, 118 + 8);
  });

  it("3. Global MAX_VISIBLE_TOASTS=3 cap, hovered toast protection, bench station flush & Auto (No Roll) parity", () => {
    assert.equal(MAX_VISIBLE_TOASTS, 3);
    assert.equal(formatToastActionOutcome("NO_ROLL"), "Auto (No Roll)");
    assert.equal(
      formatDiceRollBreakdown({ outcome: "NO_ROLL", allDice: [] }),
      "Auto (No Roll)"
    );

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => makeMiniToastNode(tag),
    };
    try {
      const container = makeMiniToastNode("div");
      const timers: Array<{ fn: () => void; cleared: boolean }> = [];
      const setTimer = (fn: () => void) => {
        const entry = { fn, cleared: false };
        timers.push(entry);
        return entry;
      };
      const clearTimer = (handle: unknown) => {
        if (handle && typeof handle === "object") {
          (handle as { cleared: boolean }).cleared = true;
        }
      };

      const t1 = mountHoverSafeToast({
        container: container as unknown as HTMLElement,
        message: "Human move 1",
        setTimer,
        clearTimer,
      });
      // Hover t1 so eviction must skip t1 and evict t2 instead
      (t1.element as unknown as MiniToastNode).dispatch("mouseenter");

      mountHoverSafeToast({
        container: container as unknown as HTMLElement,
        message: "Space confirm 2",
        setTimer,
        clearTimer,
      });
      mountHoverSafeToast({
        container: container as unknown as HTMLElement,
        message: "🤖 Sparring Bot shot 3",
        setTimer,
        clearTimer,
      });
      assert.equal(container.children.length, 3);

      mountHoverSafeToast({
        container: container as unknown as HTMLElement,
        message: "Human roll 4",
        setTimer,
        clearTimer,
      });
      assert.equal(
        container.children.length,
        MAX_VISIBLE_TOASTS,
        "Global toast cap must evict oldest non-hovered toast across human & Bot toasts"
      );
      assert.equal(
        container.children[0].textContent,
        "Human move 1",
        "Hovered toast must be protected from eviction"
      );
      assert.equal(
        container.children.some((c) => c.textContent === "Space confirm 2"),
        false,
        "Oldest non-hovered toast must be evicted"
      );

      // Bench station reset clears all active toasts immediately
      const clearedCount = clearAllToasts(container as unknown as HTMLElement);
      assert.equal(clearedCount, 3);
      assert.equal(container.children.length, 0);

      // Verify BenchTourController triggers onBeforeStateReset on station jumps (startBench/skipNext/prev/retry)
      // while NOT calling onBeforeStateReset during same-station followUp progression
      const store = new EngineStore(v1_0Ruleset);
      let resetCalls = 0;
      const ctrl = new BenchTourController(
        store,
        {
          armCombatStep: () => true,
          executeCombatStep: () => true,
          closeCombatPanel: () => {},
          armLeftHandPath: () => true,
          executeLeftHandPath: () => true,
          confirmStagedMove: () => true,
          hasOpenStuntPrompt: () => false,
          hasPendingUnresolvedStuntPrompt: () => false,
          confirmStuntPrompt: () => false,
          dismissStuntPrompt: () => {},
          focusCamera: () => {},
          openInspectorTab: () => {},
          onBeforeStateReset: () => {
            resetCalls += 1;
            clearAllToasts(container as unknown as HTMLElement);
          },
        },
        { explicitSeed: 42 }
      );
      assert.equal(ctrl.startBench("sloth_6c", { stepIndex: 0 }), true);
      assert.equal(resetCalls, 1);

      mountHoverSafeToast({
        container: container as unknown as HTMLElement,
        message: "Stale step 1 toast",
        setTimer,
        clearTimer,
      });
      assert.equal(container.children.length, 1);
      ctrl.skipNext();
      assert.equal(resetCalls, 2);
      assert.equal(
        container.children.length,
        0,
        "Bench station Next transition must flush prior step toasts"
      );
      ctrl.retry();
      assert.equal(resetCalls, 3);
      ctrl.prev();
      assert.equal(resetCalls, 4);
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });

  it("4. Space confirm at fxSpeed='1x' preserves ground_slide, FLY Charge & void_blink_swap + economyHazardFx Dash Infection & sloth_6c framing", () => {
    const prevSpeed = getFxSpeedMode();
    setFxSpeedMode("1x", { persist: false });
    try {
      const store = new EngineStore(v1_0Ruleset);
      const walker = makeProfile({
        id: "u_walk",
        code: "WK1",
        name: "Walker",
        side: "south",
      });
      const flyer = makeProfile({
        id: "u_fly",
        code: "FLY",
        name: "Flyer",
        side: "south",
        fly: true,
        move: 8,
      });
      const enemy = makeProfile({
        id: "u_en",
        code: "EN1",
        name: "Enemy",
        side: "north",
      });

      const base = createBlankMatchState(v1_0Ruleset);
      base.rosters.south.profiles = [walker, flyer];
      base.rosters.north.profiles = [enemy];
      base.units = {
        u_walk: makeUnitState({ x: 8, y: 8, z: 0 }),
        u_fly: makeUnitState({ x: 14, y: 8, z: 0 }),
        u_en: makeUnitState({ x: 14, y: 14, z: 0 }),
      };
      base.matchConfig = {
        scenarioId: "claim_no_mans_land",
        scenarioName: "I. Claim No Man's Land",
        seed: 777,
        archetype: "no_mans_land",
        symmetry: "asymmetric",
        controllers: { south: "human", north: "human" },
        terrainBuilderSide: "south",
        terrainEditedManually: true,
        provingGround: true,
      };
      base.scenarioState = {
        phase: "activation",
        startingMoraleCount: { south: 2, north: 1 },
        sideFirstActivationTaken: { south: true, north: false },
        activeDeedIds: [],
        claimedDeeds: {},
        turnMeleeKillsByUnit: {},
        turnHistory: [],
        winner: null,
      };
      base.activeSide = "south";
      base.activeActivation = {
        unitId: "u_walk",
        fireteamPartnerId: null,
        beganActivationDown: false,
        refereeOverride: false,
        downDecision: "stood_free",
        stoodUpFromDown: false,
        movementSlot: "move",
        moveAllowanceInches: 6,
        moveUsedInches: 0,
        moveStartPose: { x: 8, y: 8, rot: 0 },
        chargeTargetIds: [],
        chargeBonusRoll: null,
        dashAttempted: false,
        dashPassed: false,
        dashFailedEndPending: false,
        dashAllowanceInches: 6,
        dashUsedInches: 0,
        dashStartPose: null,
        activeDragMode: "move",
        shootUsed: false,
        shootWasAssault: false,
        shootWasHeavy: false,
        fightUsed: false,
        spellsCastIds: [],
        taediumRiskyPending: false,
        appliedTriggers: [],
      };
      store.replaceMatchState(base);

      // Simulate a prior cancelled gesture so lastChangeKind === "cancel_gesture"
      store.beginGesture();
      store.cancelGesture();
      assert.equal(store.getLastChangeKind(), "cancel_gesture");

      let nowMs = 1000;
      const animCtrl = new CanvasAnimationController({
        now: () => nowMs,
        getDurationMultiplier: () => 1.0,
      });

      // 4A. Staged Move confirm: snap prior motions BEFORE dispatch, preserve newly spawned ground_slide
      const prevMoveState = structuredClone(store.getState());
      const staged = createStagedMoveGhost({
        store,
        unitId: "u_walk",
        desiredPos: { x: 8, y: 12 },
      });
      assert.ok(staged);
      store.setStagedMove(staged);
      animCtrl.snapInFlightUnitMotions(nowMs);
      const commitRes = commitStagedMoveAction({ store });
      assert.equal(commitRes.committed, true);
      assert.equal(
        store.getLastChangeKind(),
        "mutation",
        "commitActivatedUnitMove must reset lastChangeKind to 'mutation' so main.ts never flushes new motion FX"
      );

      const slideSpecs = translateMatchStateTransitionToFx({
        prev: prevMoveState,
        next: store.getState(),
        ruleset: v1_0Ruleset,
      });
      animCtrl.enqueueAnimations(slideSpecs, nowMs);
      const activeSlide = animCtrl.getActiveAnimationsSnapshot(nowMs);
      assert.ok(
        activeSlide.some((a) => a.kind === "ground_slide" && a.unitId === "u_walk"),
        "Space-confirmed Move must preserve newly spawned ground_slide animation"
      );

      // 4B. FLY Charge -> airborne_arc preserved post-dispatch
      const prevFlyState = structuredClone(store.getState());
      const nextFlyState = structuredClone(prevFlyState);
      nextFlyState.activeActivation = {
        ...nextFlyState.activeActivation!,
        unitId: "u_fly",
        movementSlot: "charge",
        activeDragMode: "charge",
        declaredChargeTargetId: "u_en",
      };
      nextFlyState.units.u_fly.y = 12.6;
      const flySpecs = translateMatchStateTransitionToFx({
        prev: prevFlyState,
        next: nextFlyState,
        ruleset: v1_0Ruleset,
        stagedMoveHint: {
          unitId: "u_fly",
          mode: "charge",
          waypoints: [
            { x: 14, y: 8, z: 0 },
            { x: 14, y: 12.6, z: 0 },
          ],
        },
      });
      animCtrl.snapInFlightUnitMotions(nowMs);
      animCtrl.enqueueAnimations(flySpecs, nowMs);
      assert.ok(
        animCtrl
          .getActiveAnimationsSnapshot(nowMs)
          .some((a) => a.kind === "airborne_arc" && a.unitId === "u_fly"),
        "FLY Charge must emit and preserve airborne_arc animation"
      );

      // 4C. Left-Hand Path teleport -> void_blink_swap + ✦ TELEPORT callout + arrival scale-in pop + abyssalPlum render
      const prevTp = structuredClone(store.getState());
      const nextTp = structuredClone(prevTp);
      nextTp.units.u_walk.x = 18;
      nextTp.units.u_walk.y = 20;
      nextTp.activeActivation!.spellsCastIds.push(LEFT_HAND_PATH_SPELL_ID);
      const tpSpecs = translateMatchStateTransitionToFx({
        prev: prevTp,
        next: nextTp,
        ruleset: v1_0Ruleset,
      });
      assert.ok(tpSpecs.some((s) => s.kind === "void_blink_swap"));
      assert.ok(
        tpSpecs.some(
          (s) =>
            s.kind === "floating_callout" &&
            s.tone === "teleport" &&
            s.label === "✦ TELEPORT"
        ),
        "void_blink_swap must emit a ✦ TELEPORT floating_callout"
      );
      animCtrl.snapInFlightUnitMotions(nowMs);
      animCtrl.enqueueAnimations(tpSpecs, nowMs);
      const earlyPose = animCtrl.getVisualUnitPose(
        "u_walk",
        { x: 18, y: 20, z: 0 },
        nowMs + 40
      );
      assert.ok(
        typeof earlyPose.scale === "number" && earlyPose.scale !== 1,
        "void_blink_swap must animate brief arrival scale-in pop"
      );

      // Verify drawOverUnitFxAnimations renders void_blink_swap cleanly with abyssalPlum & obsidian halo
      const strokes: string[] = [];
      const mockCtx = {
        save: () => {},
        restore: () => {},
        translate: () => {},
        rotate: () => {},
        scale: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        arcTo: () => {},
        quadraticCurveTo: () => {},
        setLineDash: () => {},
        fill: () => {},
        fillText: () => {},
        measureText: (s: string) => ({ width: s.length * 7 }),
        set strokeStyle(v: string) {
          strokes.push(v);
        },
        stroke: () => {},
        fillStyle: "",
        globalAlpha: 1,
        lineWidth: 1,
        lineCap: "butt",
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
        shadowColor: "",
        shadowBlur: 0,
        shadowOffsetY: 0,
      };
      const mockRc = {
        pxPerInch: 20,
        worldToScreen: (wx: number, wy: number) => ({ x: wx * 20, y: (36 - wy) * 20 }),
      } as unknown as CanvasRenderContext;
      drawOverUnitFxAnimations(
        mockRc,
        mockCtx as unknown as CanvasRenderingContext2D,
        animCtrl.getActiveAnimationsSnapshot(nowMs),
        nowMs + 120
      );
      assert.ok(
        strokes.includes("#c084fc"),
        "void_blink_swap must draw abyssalPlum bright streak/rings"
      );

      // 4D. MOVE/DASH commit with Pustulent Followers +1 Infection delta -> arrival-synced infection_fx + '+1 ☣ INFECT'
      const prevDash = structuredClone(base);
      prevDash.units.u_walk = makeUnitState({ x: 11, y: 14, z: 0 });
      prevDash.units.u_en = makeUnitState({ x: 14, y: 14, z: 0 });
      const nextDash = structuredClone(prevDash);
      nextDash.units.u_walk.x = 12.7;
      nextDash.units.u_en.markers.infection = 1;
      nextDash.actionLog = [
        {
          type: "move_unit",
          side: "south",
          unitId: "u_walk",
          mode: "dash",
          x: 12.7,
          y: 14,
          z: 0,
        },
      ];
      const dashSpecs = translateMatchStateTransitionToFx({
        prev: prevDash,
        next: nextDash,
        ruleset: v1_0Ruleset,
      });
      const infFx = dashSpecs.find(
        (s) => s.kind === "infection_fx" && s.unitId === "u_en"
      );
      const infCallout = dashSpecs.find(
        (s) => s.kind === "floating_callout" && s.tone === "infection"
      );
      assert.ok(infFx, "DASH marker delta must emit infection_fx via economyHazardFx");
      assert.equal(
        infFx.delayMs,
        DEFAULT_ANIMATION_DURATIONS_MS.ground_slide,
        "MOVE/DASH marker delta FX must sync delayMs to unit slide arrival duration"
      );
      assert.ok(
        infCallout && infCallout.label === "+1 ☣ INFECT" && infCallout.delayMs === DEFAULT_ANIMATION_DURATIONS_MS.ground_slide,
        "DASH Infection callout must show '+1 ☣ INFECT' delayed until touchdown"
      );

      // 4E. Tour step-entry start-of-activation pulse (black_grail_5d Step 1 Infection Spreads + Disease Carrier)
      const bgBench = getProvingGroundBench("black_grail_5d")!;
      const bgStep1 = bgBench.tourSteps[0];
      const prepBg = prepareBenchStateWithActivationDiff({
        bench: bgBench,
        step: bgStep1,
        currentState: bgBench.buildState(),
        ruleset: v1_0Ruleset,
        canPreserveChain: false,
        seed: 5401,
      });
      assert.ok(prepBg.preActivationState);
      const stepEntryFx = translateMatchStateTransitionToFx({
        prev: prepBg.preActivationState!,
        next: prepBg.state,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        stepEntryFx.some((s) => s.kind === "infection_fx"),
        "Bench step-entry start-of-activation Infection tick must emit trailing infection_fx pulse"
      );

      // 4F. sloth_6c Step 6 & Step 7 ([HK] Witch-Knight) tight station focus framing
      const slothBench = getProvingGroundBench("sloth_6c")!;
      const slothState = slothBench.buildState();
      const step6Focus = computeTourStepFocusPoint(slothState, slothBench.tourSteps[5]);
      const step7Focus = computeTourStepFocusPoint(slothState, slothBench.tourSteps[6]);
      assert.ok(step6Focus && step7Focus);
      const hkUnit = slothState.units[slothBench.tourSteps[6].actorId];
      assert.ok(
        Math.hypot(step7Focus.x - hkUnit.x, step7Focus.y - hkUnit.y) <= 6.0,
        "sloth_6c Witch-Knight station must frame tightly around the station rather than mid-board"
      );
    } finally {
      setFxSpeedMode(prevSpeed, { persist: false });
    }
  });

  it("5. Ramp-aware forward displacement sweep: halts flush before +2.5\" sheer wing, climbs open_slope ramp & reports >=3.0\" rear cliff drop", () => {
    const board = { width: 36, height: 36 };
    const base = { kind: "round" as const, mm: 32 };

    // 5A. Sheer +2.5" earthwork wing at x in [12, 14] with open z=0 ground behind it (x > 14):
    // A 6" knockback from x=10 -> x=16 MUST halt flush before x=12 (zero tunneling to x=16!)
    const sheerWing: TerrainPiece = {
      id: "wing_2_5",
      label: "Earthwork Wing (+2.5\")",
      presetId: "earthwork",
      floorZ: 2.5,
      blockingZ: 2.5,
      tags: ["cover"],
      points: makeRectPolygon(12, 6, 14, 14),
    };
    const pushedIntoWing = resolveSafeStraightLineDisplacement({
      start: { x: 10, y: 10, z: 0 },
      rawDest: { x: 16, y: 10, z: 0 },
      rot: 0,
      base,
      effHeight: 1.5,
      terrain: [sheerWing],
      movementRules: v1_0Ruleset.movement,
      board,
      allowUpwardClimb: false,
    });
    assert.equal(pushedIntoWing.haltedByObstacle, true);
    assert.equal(pushedIntoWing.z, 0);
    assert.ok(
      pushedIntoWing.x <= 11.4,
      `Push must halt flush in front of +2.5" sheer wing (got x=${pushedIntoWing.x})`
    );

    // 5B. Open-slope ramp at x in [11, 13] rising to +3.0" deck at x in [13, 16], then sheer drop to z=0 for x > 16:
    // Pushing 9" from x=10 -> x=19 traverses the ramp up to z=3.0 and drops off the back cliff to z=0 with 3.0" drop!
    const slopeRamp: TerrainPiece = {
      id: "ramp_3",
      label: "Earthwork Ramp",
      presetId: "ramp",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["slope"],
      points: makeRectPolygon(11, 6, 13, 14),
    };
    const upperDeck: TerrainPiece = {
      id: "deck_3",
      label: "Upper Deck (+3.0\")",
      presetId: "earthwork",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["cover"],
      points: makeRectPolygon(13, 6, 16, 14),
    };
    const pushedOverRamp = resolveSafeStraightLineDisplacement({
      start: { x: 10, y: 10, z: 0 },
      rawDest: { x: 19, y: 10, z: 0 },
      rot: 0,
      base,
      effHeight: 1.5,
      terrain: [slopeRamp, upperDeck],
      movementRules: v1_0Ruleset.movement,
      board,
      allowUpwardClimb: false,
    });
    assert.equal(pushedOverRamp.haltedByObstacle, false);
    assert.equal(pushedOverRamp.peakZ, 3.0);
    assert.equal(pushedOverRamp.z, 0);
    assert.ok(pushedOverRamp.x >= 18.9);
    assert.equal(
      pushedOverRamp.maxSingleDropInches,
      3.0,
      "Back-of-ramp 3.0\" cliff drop must report 3.0\" for RAW Falling"
    );
    assert.equal(pushedOverRamp.totalDropFromPeakInches, 3.0);

    // 5C. Tormentor Chain (allowUpwardClimb: true) climbs sheer +2.0" face while halting before Impassable wall
    const sheerStep: TerrainPiece = {
      id: "step_2",
      label: "Platform (+2.0\")",
      presetId: "earthwork",
      floorZ: 2.0,
      blockingZ: 2.0,
      tags: ["cover"],
      points: makeRectPolygon(12, 6, 18, 14),
    };
    const impPillar: TerrainPiece = {
      id: "imp_pillar",
      label: "Impassable Pillar",
      presetId: "landmark",
      floorZ: 5.0,
      blockingZ: 5.0,
      tags: ["impassable", "blocking"],
      points: makeRectPolygon(16, 6, 18, 14),
    };
    const pulledUp = resolveSafeStraightLineDisplacement({
      start: { x: 10, y: 10, z: 0 },
      rawDest: { x: 19, y: 10, z: 0 },
      rot: 0,
      base,
      effHeight: 1.5,
      terrain: [sheerStep, impPillar],
      movementRules: v1_0Ruleset.movement,
      board,
      allowUpwardClimb: true,
    });
    assert.equal(pulledUp.haltedByObstacle, true);
    assert.equal(pulledUp.z, 2.0, "allowUpwardClimb: true must climb onto +2.0\" deck");
    assert.ok(
      pulledUp.x < 15.5,
      `Climb-capable pull must still halt flush before Impassable pillar (got x=${pulledUp.x})`
    );
  });

  it("6. Referee Override: referee_reset_activation (1-Undo), override-only cues & free drag reposition without spending Move", () => {
    const store = new EngineStore(v1_0Ruleset);
    const u1 = makeProfile({
      id: "s1",
      code: "S1",
      name: "Trooper One",
      side: "south",
    });
    const u2 = makeProfile({
      id: "n1",
      code: "N1",
      name: "Heretic One",
      side: "north",
    });
    const init = createBlankMatchState(v1_0Ruleset);
    init.rosters.south.profiles = [u1];
    init.rosters.north.profiles = [u2];
    init.units = {
      s1: makeUnitState({ x: 10, y: 10, z: 0, markers: { blood: 2, infection: 1, sin: 0, blessing: 0 }, flags: ["tough_spent"] }),
      n1: makeUnitState({ x: 15, y: 10, z: 0 }),
    };
    init.matchConfig = {
      scenarioId: "claim_no_mans_land",
      scenarioName: "I. Claim No Man's Land",
      seed: 901,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: { south: "human", north: "human" },
      terrainBuilderSide: "south",
      terrainEditedManually: true,
    };
    init.scenarioState = {
      phase: "activation",
      startingMoraleCount: { south: 1, north: 1 },
      sideFirstActivationTaken: { south: true, north: false },
      activeDeedIds: [],
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
      winner: null,
    };
    init.activeSide = "south";
    init.activeActivation = {
      unitId: "s1",
      fireteamPartnerId: null,
      beganActivationDown: false,
      refereeOverride: true,
      downDecision: "stood_free",
      stoodUpFromDown: false,
      movementSlot: "move",
      moveAllowanceInches: 6,
      moveUsedInches: 4.5,
      moveStartPose: { x: 10, y: 10, rot: 0 },
      declaredChargeTargetId: "n1",
      chargeSucceeded: false,
      chargeTargetIds: ["n1"],
      chargeBonusRoll: 2,
      dashAttempted: true,
      dashPassed: false,
      dashFailedEndPending: true,
      dashAllowanceInches: 6,
      dashUsedInches: 0,
      dashStartPose: null,
      activeDragMode: "move",
      shootUsed: true,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: true,
      fightWeaponsUsed: ["eq_trenchclub"],
      spellsCastIds: ["up_test"],
      taediumRiskyPending: true,
      appliedTriggers: ["banner_desert_wind_clear", "some_once_act_trigger"],
    };
    store.replaceMatchState(init);
    store.setRefereeOverride(true);

    // 6A. Override-only action cues identify bypassed RAW locks accurately
    const econOverride = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      "s1"
    )!;
    assert.equal(econOverride.chargeStatus.enabled, true);
    assert.equal(econOverride.chargeStatus.bypassedByOverride, true);
    assert.ok(econOverride.chargeStatus.rawLockReason);
    assert.equal(econOverride.fightStatus.enabled, true);
    assert.equal(econOverride.fightStatus.bypassedByOverride, true);

    // 6B. referee_reset_activation restores fresh activation locks while preserving markers & tough_spent, and undoes in 1 Ctrl+Z
    const resetRes = applyMatchAction(
      store.getState(),
      { type: "referee_reset_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(resetRes.ok, true);
    if (resetRes.ok) {
      store.replaceMatchState(resetRes.state);
    }
    const postReset = store.getState();
    assert.equal(postReset.activeActivation?.unitId, "s1");
    assert.equal(postReset.activeActivation?.movementSlot, null);
    assert.equal(postReset.activeActivation?.moveUsedInches, 0);
    assert.equal(postReset.activeActivation?.shootUsed, false);
    assert.equal(postReset.activeActivation?.fightUsed, false);
    assert.equal(postReset.activeActivation?.declaredChargeTargetId, null);
    assert.equal(postReset.activeActivation?.chargeSucceeded, null);
    assert.deepEqual(postReset.activeActivation?.spellsCastIds, []);
    // Markers & oncePerGame tough_spent preserved untouched
    assert.equal(postReset.units.s1.markers.blood, 2);
    assert.equal(postReset.units.s1.markers.infection, 1);
    assert.ok(postReset.units.s1.flags.includes("tough_spent"));

    // Charge is now RAW-legal (not override-bypassed)
    const econFresh = evaluateActivationEconomy(postReset, v1_0Ruleset, "s1")!;
    assert.equal(econFresh.chargeStatus.enabled, true);
    assert.notEqual(econFresh.chargeStatus.bypassedByOverride, true);

    // Ctrl+Z undoes the Referee reset atomically in 1 step
    store.undo();
    assert.equal(store.getState().activeActivation?.moveUsedInches, 4.5);
    assert.equal(store.getState().activeActivation?.shootUsed, true);

    // 6C. Idle activated unit: referee_reset_activation clears 'activated' flag
    store.applyMatchStateMutation((draft) => {
      draft.activeActivation = null;
      draft.units.s1.flags.push("activated");
    });
    const idleReset = applyMatchAction(
      store.getState(),
      { type: "referee_reset_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(idleReset.ok, true);
    if (idleReset.ok) {
      assert.equal(idleReset.state.units.s1.flags.includes("activated"), false);
    }

    // 6D. Free Referee reposition via moveUnit + commitGesture leaves moveUsed === 0 & activeUnitId unchanged
    store.applyMatchStateMutation((draft) => {
      draft.activeActivation = {
        ...init.activeActivation!,
        movementSlot: null,
        moveUsedInches: 0,
        activeDragMode: "idle",
        refereeOverride: true,
      };
    });
    store.beginGesture();
    store.moveUnit("s1", 12.5, 11.0, { commit: false, z: 0 });
    store.commitGesture();
    assert.equal(store.getState().units.s1.x, 12.5);
    assert.equal(store.getState().units.s1.y, 11.0);
    assert.equal(store.getState().activeActivation?.moveUsedInches, 0);
    assert.equal(store.getState().activeActivation?.movementSlot, null);
    assert.equal(store.getState().activeActivation?.unitId, "s1");
  });

  it("7. Three-layer boundary guard: 0 faction/spell/scenario IDs in src/engine/", () => {
    const engineDir = path.resolve("src/engine");
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) =>
        ent.isDirectory()
          ? walk(path.join(dir, ent.name))
          : ent.name.endsWith(".ts")
          ? [path.join(dir, ent.name)]
          : []
      );
    for (const file of walk(engineDir)) {
      const text = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(
        text,
        /\b(up_lefthandpath|fc_courtofthesevenheadedserpent|fc_cultoftheblackgrail|hunt_for_heroes|the_high_ground|supply_raid|relic_hunt|from_below|referee_reset_activation)\b/,
        `src/engine/ must remain 100% rules-agnostic (${file})`
      );
    }
  });
});
