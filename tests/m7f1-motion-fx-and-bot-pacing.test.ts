import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CanvasAnimationController,
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
  GRIMDARK_FX_THEME,
  type ActiveCanvasAnimation,
  type CanvasRenderContext,
} from "../src/engine/canvas";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, UnitProfile, UnitState } from "../src/engine/types";
import {
  isHumanGameplayDispatchLocked,
  MemoizedAiPreviewCache,
  SparringBeatScheduler,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { CONTEXTUAL_HELP_CONTROLS } from "../src/ui/contextualHelpOverlay";
import {
  createFxSpeedController,
  formatFxSpeedButtonLabel,
  formatFxSpeedTooltip,
  FX_SPEED_STORAGE_KEY,
  getBotBeatDelayMs,
  getFxDurationMultiplier,
  getFxSpeedMode,
  resetFxSpeedController,
} from "../src/ui/fxSpeed";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";
import {
  MAX_VISIBLE_BOT_TOASTS,
  mountHoverSafeToast,
} from "../src/ui/toastManager";

const REPO_ROOT = process.cwd();

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function extractRelativeImportTargets(filePath: string): string[] {
  const src = fs.readFileSync(filePath, "utf8");
  const targets: string[] = [];
  const re =
    /\b(?:import|export)\s+(?!type\b)(?:[^"';]+?\s+from\s+)?["'](\.[^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const raw = m[1];
    const baseDir = path.dirname(filePath);
    const direct = path.resolve(
      baseDir,
      raw.endsWith(".ts") ? raw : `${raw}.ts`
    );
    const indexTs = path.resolve(baseDir, raw, "index.ts");
    if (fs.existsSync(direct)) {
      targets.push(direct);
    } else if (fs.existsSync(indexTs)) {
      targets.push(indexTs);
    }
  }
  return targets;
}

function makeMemoryStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function makeTestProfile(overrides: Partial<UnitProfile> & { id: string; side: "south" | "north" }): UnitProfile {
  return {
    id: overrides.id,
    side: overrides.side,
    code: overrides.code ?? overrides.id.slice(0, 3).toUpperCase(),
    name: overrides.name ?? overrides.id,
    base: overrides.base ?? { kind: "round", mm: 32 },
    silhouetteHeight: overrides.silhouetteHeight ?? 1.5,
    move: overrides.move ?? 6,
    fly: overrides.fly ?? false,
    auras: overrides.auras ?? [],
    keywords: overrides.keywords ?? [],
    ...overrides,
  };
}

function makeTestUnitState(overrides?: Partial<UnitState>): UnitState {
  return {
    x: overrides?.x ?? 10,
    y: overrides?.y ?? 10,
    z: overrides?.z ?? 0,
    rot: overrides?.rot ?? 0,
    markers: { ...(overrides?.markers ?? {}) },
    flags: [...(overrides?.flags ?? [])],
  };
}

function makeBaseTwoUnitState(): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  st.rosters.south.profiles = [
    makeTestProfile({ id: "s1", side: "south", code: "S1", name: "South Trooper" }),
    makeTestProfile({
      id: "s_fly",
      side: "south",
      code: "FLY",
      name: "Flying Scout",
      fly: true,
      keywords: ["FLY"],
    }),
    makeTestProfile({
      id: "s_inf",
      side: "south",
      code: "INF",
      name: "Trench Infiltrator",
      keywords: ["INFILTRATOR"],
    }),
  ];
  st.rosters.north.profiles = [
    makeTestProfile({ id: "n1", side: "north", code: "N1", name: "North Guard" }),
    makeTestProfile({ id: "n2", side: "north", code: "N2", name: "North Knight" }),
  ];
  st.deploymentZones = [
    {
      id: "dz_south",
      side: "south",
      label: "South DZ",
      points: [
        { x: 0, y: 0 },
        { x: 36, y: 0 },
        { x: 36, y: 6 },
        { x: 0, y: 6 },
      ],
    },
    {
      id: "dz_north",
      side: "north",
      label: "North DZ",
      points: [
        { x: 0, y: 30 },
        { x: 36, y: 30 },
        { x: 36, y: 36 },
        { x: 0, y: 36 },
      ],
    },
  ];
  st.units = {
    s1: makeTestUnitState({ x: 10, y: 10, z: 0 }),
    n1: makeTestUnitState({ x: 18, y: 18, z: 0 }),
  };
  return st;
}

class MiniToastEl {
  tagName: string;
  className = "";
  textContent = "";
  attrs = new Map<string, string>();
  children: MiniToastEl[] = [];
  parentElement: MiniToastEl | null = null;
  listeners = new Map<string, Array<(e: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.add(n);
      this.className = Array.from(set).join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = Array.from(set).join(" ");
    },
  };

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  appendChild(child: MiniToastEl): MiniToastEl {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(
      (c) => c !== this
    );
    this.parentElement = null;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ stopPropagation: () => {}, ...event });
    }
  }
}

describe("Milestone M7F.1 — Tactical Flare Foundation, Motion & Posture Primitives (1–7), #tb-fx-speed & Bot Pacing", () => {
  it("1. fxSpeed controller cycles 1x -> 2x -> instant -> 1x, persists to localStorage, respects reduced-motion, and defaults to 0ms in headless Node", () => {
    // Headless Node default is strictly "instant" (0ms multiplier & 0ms Bot beat)
    resetFxSpeedController();
    assert.equal(getFxSpeedMode(), "instant");
    assert.equal(getFxDurationMultiplier(), 0);
    assert.equal(getBotBeatDelayMs(), 0);

    // Interactive browser defaults to 1x when unset and reduced-motion is false
    const storage = makeMemoryStorage();
    const browserCtrl = createFxSpeedController({
      storage,
      hasWindow: true,
      hasRequestAnimationFrame: true,
      userAgent: "Mozilla/5.0 Chrome/125.0",
      prefersReducedMotion: false,
    });
    assert.equal(browserCtrl.getMode(), "1x");
    assert.equal(browserCtrl.getDurationMultiplier(), 1.0);
    assert.equal(browserCtrl.getBotBeatDelayMs(), 280);
    assert.equal(formatFxSpeedButtonLabel("1x"), "⚡ 1×");
    assert.equal(formatFxSpeedButtonLabel("2x"), "⚡ 2×");
    assert.equal(formatFxSpeedButtonLabel("instant"), "⚡ Instant");

    const observed: string[] = [];
    const unsub = browserCtrl.subscribe((m) => observed.push(m));

    // Cycle: 1x -> 2x -> instant -> 1x
    assert.equal(browserCtrl.cycleMode(), "2x");
    assert.equal(browserCtrl.getDurationMultiplier(), 0.5);
    assert.equal(browserCtrl.getBotBeatDelayMs(), 140);
    assert.equal(storage.getItem(FX_SPEED_STORAGE_KEY), "2x");

    assert.equal(browserCtrl.cycleMode(), "instant");
    assert.equal(browserCtrl.getDurationMultiplier(), 0);
    assert.equal(browserCtrl.getBotBeatDelayMs(), 0);
    assert.equal(storage.getItem(FX_SPEED_STORAGE_KEY), "instant");

    assert.equal(browserCtrl.cycleMode(), "1x");
    assert.equal(storage.getItem(FX_SPEED_STORAGE_KEY), "1x");
    assert.deepEqual(observed, ["2x", "instant", "1x"]);
    unsub();

    // Persistence overrides reduced-motion when explicitly saved
    storage.setItem(FX_SPEED_STORAGE_KEY, "2x");
    const persistedCtrl = createFxSpeedController({
      storage,
      hasWindow: true,
      hasRequestAnimationFrame: true,
      userAgent: "Mozilla/5.0 Chrome/125.0",
      prefersReducedMotion: true,
    });
    assert.equal(persistedCtrl.getMode(), "2x");

    // prefers-reduced-motion: reduce defaults to "instant" when storage is unset
    const reducedCtrl = createFxSpeedController({
      storage: makeMemoryStorage(),
      hasWindow: true,
      hasRequestAnimationFrame: true,
      userAgent: "Mozilla/5.0 Chrome/125.0",
      prefersReducedMotion: true,
    });
    assert.equal(reducedCtrl.getMode(), "instant");
    assert.equal(reducedCtrl.getBotBeatDelayMs(), 0);

    // JSDOM userAgent defaults to "instant"
    const jsdomCtrl = createFxSpeedController({
      storage: makeMemoryStorage(),
      hasWindow: true,
      hasRequestAnimationFrame: true,
      userAgent: "Mozilla/5.0 (win32) AppleWebKit/537.36 jsdom/24.0.0",
      prefersReducedMotion: false,
    });
    assert.equal(jsdomCtrl.getMode(), "instant");

    // #tb-fx-speed registered in ContextualHelpOverlay with 0 "AI" strings
    const fxHelp = CONTEXTUAL_HELP_CONTROLS.find((c) => c.id === "fx_speed");
    assert.ok(fxHelp, "Expected #tb-fx-speed control registered in CONTEXTUAL_HELP_CONTROLS");
    assert.ok(fxHelp.selectors.includes("#tb-fx-speed"));
    assert.equal(/\bAI\b/.test(fxHelp.inTrenchBox), false);
    assert.equal(/\bAI\b/.test(formatFxSpeedTooltip("1x")), false);
  });

  it("2. CanvasAnimationController uses demand-only rAF (0 idle frames), interpolates getVisualUnitPose mid-slide, snaps unit motions while preserving ooa_decal, and flushes cleanly", () => {
    let clockMs = 1000;
    let nextRafId = 1;
    let rafScheduleCount = 0;
    let rafCancelCount = 0;
    let renderCount = 0;
    const rafCallbacks = new Map<number, (ts: number) => void>();

    const ctrl = new CanvasAnimationController({
      now: () => clockMs,
      getDurationMultiplier: () => 1.0,
      onFrameRender: () => {
        renderCount += 1;
      },
      requestFrame: (cb) => {
        rafScheduleCount += 1;
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        rafCancelCount += 1;
        rafCallbacks.delete(id);
      },
    });

    // Idle at 0 CPU: 0 rAF scheduled on boot
    assert.equal(ctrl.isRafActive(), false);
    assert.equal(rafScheduleCount, 0);
    assert.equal(ctrl.hasActiveAnimations(), false);

    // Enqueue 3D ground_slide + standalone world-coord ooa_decal
    const added = ctrl.enqueueAnimations(
      [
        {
          kind: "ground_slide",
          unitId: "s1",
          waypoints: [
            { x: 10, y: 10, z: 0 },
            { x: 14, y: 10, z: 2 },
            { x: 14, y: 14, z: 2 },
          ],
          durationMs: 220,
        },
        {
          kind: "posture_presence",
          variant: "ooa_decal",
          worldPos: { x: 18, y: 18, z: 0 },
          durationMs: 400,
        },
      ],
      clockMs
    );
    assert.equal(added, 2);
    assert.equal(ctrl.isRafActive(), true);
    assert.equal(rafScheduleCount, 1);

    // Mid-slide at t=0.5 (1110ms): visual pose is interpolated smoothly away from settled logical pose (14, 14, 2)
    const midPose = ctrl.getVisualUnitPose("s1", { x: 14, y: 14, z: 2 }, 1110);
    assert.ok(midPose.x > 10 && midPose.x <= 14.01, `Expected midPose.x interpolated, got ${midPose.x}`);
    assert.ok(midPose.y >= 10 && midPose.y < 14, `Expected midPose.y still approaching 14, got ${midPose.y}`);
    assert.equal(midPose.liftPx, 0);

    // snapInFlightUnitMotions() snaps s1 to exact logical pose while preserving standalone ooa_decal
    const snapped = ctrl.snapInFlightUnitMotions();
    assert.equal(snapped, 1);
    const snappedPose = ctrl.getVisualUnitPose("s1", { x: 14, y: 14, z: 2 }, 1110);
    assert.deepEqual(
      { x: snappedPose.x, y: snappedPose.y, z: snappedPose.z },
      { x: 14, y: 14, z: 2 }
    );
    const remainingAfterSnap = ctrl.getActiveAnimationsSnapshot(1110);
    assert.equal(remainingAfterSnap.length, 1);
    assert.equal(remainingAfterSnap[0].kind, "posture_presence");
    assert.equal(
      remainingAfterSnap[0].kind === "posture_presence" &&
        remainingAfterSnap[0].variant,
      "ooa_decal"
    );

    // Advancing past 1400ms via rAF tick drains the queue and stops requesting frames (0 CPU idle again!)
    clockMs = 1450;
    const pendingTick = Array.from(rafCallbacks.values())[0];
    assert.ok(pendingTick);
    rafCallbacks.clear();
    pendingTick(clockMs);
    assert.equal(ctrl.hasActiveAnimations(), false);
    assert.equal(ctrl.isRafActive(), false);
    assert.equal(rafCallbacks.size, 0);
    assert.ok(renderCount >= 2);

    // clearAllAnimations() immediately wipes active animations & cancels rAF
    clockMs = 2000;
    ctrl.enqueueAnimations(
      [
        {
          kind: "airborne_arc",
          unitId: "s_fly",
          from: { x: 4, y: 4, z: 3 },
          to: { x: 10, y: 10, z: 0 },
          heavyLanding: true,
          durationMs: 260,
        },
      ],
      clockMs
    );
    assert.equal(ctrl.isRafActive(), true);
    const arcMid = ctrl.getVisualUnitPose("s_fly", { x: 10, y: 10, z: 0 }, 2130);
    assert.ok(arcMid.liftPx > 10, `Expected positive parabolic liftPx at apex, got ${arcMid.liftPx}`);
    ctrl.clearAllAnimations();
    assert.equal(ctrl.isRafActive(), false);
    assert.equal(ctrl.hasActiveAnimations(), false);
    assert.ok(rafCancelCount >= 1);

    // Duration multiplier === 0 (Instant mode) is a strict no-op with 0 rAF wakeups
    const rafBeforeInstant = rafScheduleCount;
    ctrl.setDurationMultiplierGetter(() => 0);
    assert.equal(
      ctrl.enqueueAnimations(
        [
          {
            kind: "ground_slide",
            unitId: "s1",
            waypoints: [
              { x: 10, y: 10, z: 0 },
              { x: 14, y: 10, z: 0 },
            ],
          },
        ],
        3000
      ),
      0
    );
    assert.equal(rafScheduleCount, rafBeforeInstant);
    assert.equal(ctrl.isRafActive(), false);
  });

  it("3. tacticalFxTranslator covers all 7 M7F.1 primitives across human staged moves, combat commits, and Bot packets", () => {
    // Primitive 1: Ground Slide (staged 3D waypoints + raw Bot packet fallback)
    {
      const prev = makeBaseTwoUnitState();
      const next = structuredClone(prev);
      next.units.s1.x = 15;
      next.units.s1.y = 12;
      next.units.s1.z = 1;
      const stagedWaypoints = [
        { x: 10, y: 10, z: 0 },
        { x: 13, y: 10, z: 1 },
        { x: 15, y: 12, z: 1 },
      ];
      const fx = translateMatchStateTransitionToFx({
        prev,
        next,
        ruleset: v1_0Ruleset,
        stagedMoveHint: {
          unitId: "s1",
          mode: "move",
          waypoints: stagedWaypoints,
        },
      });
      const slide = fx.find((a) => a.kind === "ground_slide");
      assert.ok(slide && slide.kind === "ground_slide");
      assert.equal(slide.unitId, "s1");
      assert.equal(slide.waypoints.length, 3);

      // Raw Bot packet fallback -> [prev, next]
      const botNext = structuredClone(prev);
      botNext.units.n1.x = 18;
      botNext.units.n1.y = 13;
      botNext.actionLog = [
        { type: "move_unit", side: "north", unitId: "n1", mode: "dash", x: 18, y: 13 },
      ];
      const botFx = translateMatchStateTransitionToFx({
        prev,
        next: botNext,
        ruleset: v1_0Ruleset,
      });
      const botSlide = botFx.find((a) => a.kind === "ground_slide");
      assert.ok(botSlide && botSlide.kind === "ground_slide");
      assert.equal(botSlide.unitId, "n1");
      assert.equal(botSlide.waypoints.length, 2);
    }

    // Primitive 2: Impact Lunge (Grounded Charge recoil bump & Trample ACTION ground wake)
    {
      const prev = makeBaseTwoUnitState();
      prev.units.n1.x = 15;
      prev.units.n1.y = 10;
      const next = structuredClone(prev);
      next.units.s1.x = 13.7;
      next.units.s1.y = 10;
      next.actionLog = [
        { type: "move_unit", side: "south", unitId: "s1", mode: "charge", x: 13.7, y: 10 },
      ];
      const fx = translateMatchStateTransitionToFx({
        prev,
        next,
        ruleset: v1_0Ruleset,
      });
      const charge = fx.find(
        (a) => a.kind === "impact_lunge" && a.variant === "charge_bump"
      );
      assert.ok(charge && charge.kind === "impact_lunge" && charge.variant === "charge_bump");
      assert.equal(charge.unitId, "s1");
      assert.equal(charge.targetWorld.x, 15);

      // Trample ACTION
      const trampleNext = structuredClone(prev);
      trampleNext.actionLog = [
        {
          type: "declare_attack",
          side: "south",
          unitId: "s1",
          actionKey: "ab_trampleaction#0",
          targetUnitId: "n1",
        },
      ];
      const trampleFx = translateMatchStateTransitionToFx({
        prev,
        next: trampleNext,
        ruleset: v1_0Ruleset,
      });
      const trample = trampleFx.find(
        (a) => a.kind === "impact_lunge" && a.variant === "trample_wake"
      );
      assert.ok(trample && trample.kind === "impact_lunge" && trample.variant === "trample_wake");
      assert.equal(trample.unitId, "s1");
    }

    // Primitive 3: Airborne Arc (FLY move, Diving Charge >= 3", and RESOLVE_LEDGE_FALL)
    {
      // FLY move
      const prev = makeBaseTwoUnitState();
      prev.units.s_fly = makeTestUnitState({ x: 8, y: 8, z: 0 });
      const nextFly = structuredClone(prev);
      nextFly.units.s_fly.x = 14;
      nextFly.units.s_fly.y = 12;
      nextFly.actionLog = [
        { type: "move_unit", side: "south", unitId: "s_fly", mode: "move", x: 14, y: 12 },
      ];
      const flyFx = translateMatchStateTransitionToFx({
        prev,
        next: nextFly,
        ruleset: v1_0Ruleset,
      });
      const flyArc = flyFx.find((a) => a.kind === "airborne_arc");
      assert.ok(flyArc && flyArc.kind === "airborne_arc");
      assert.equal(flyArc.unitId, "s_fly");
      assert.equal(flyArc.heavyLanding, false);

      // Diving Charge >= 3.0"
      const divePrev = makeBaseTwoUnitState();
      divePrev.units.s1 = makeTestUnitState({ x: 10, y: 10, z: 3.5 });
      const diveNext = structuredClone(divePrev);
      diveNext.units.s1 = makeTestUnitState({ x: 14, y: 10, z: 0 });
      const diveFx = translateMatchStateTransitionToFx({
        prev: divePrev,
        next: diveNext,
        ruleset: v1_0Ruleset,
        stagedMoveHint: {
          unitId: "s1",
          mode: "charge",
          waypoints: [
            { x: 10, y: 10, z: 3.5 },
            { x: 14, y: 10, z: 0 },
          ],
          isDivingCharge: true,
        },
      });
      const diveArc = diveFx.find((a) => a.kind === "airborne_arc");
      assert.ok(diveArc && diveArc.kind === "airborne_arc");
      assert.equal(diveArc.heavyLanding, true);

      // RESOLVE_LEDGE_FALL
      const fallPrev = makeBaseTwoUnitState();
      fallPrev.units.n1 = makeTestUnitState({ x: 18, y: 18, z: 3 });
      fallPrev.pendingReaction = {
        id: "rx_fall_1",
        kind: "combat_ledge_fall",
        awaitingSide: "north",
        actorUnitId: "s1",
        targetUnitId: "n1",
        payload: {},
      };
      const fallNext = structuredClone(fallPrev);
      fallNext.pendingReaction = null;
      fallNext.units.n1 = makeTestUnitState({ x: 19, y: 18, z: 0, flags: ["down"] });
      fallNext.actionLog = [{ type: "resolve_ledge_fall", side: "north" }];
      const fallFx = translateMatchStateTransitionToFx({
        prev: fallPrev,
        next: fallNext,
        ruleset: v1_0Ruleset,
      });
      const fallArc = fallFx.find((a) => a.kind === "airborne_arc");
      assert.ok(fallArc && fallArc.kind === "airborne_arc");
      assert.equal(fallArc.unitId, "n1");
      assert.equal(fallArc.heavyLanding, true);
    }

    // Primitive 4: Void/Mirage Blink (Left-Hand Path) & Twin Swap Arcs
    {
      const prev = makeBaseTwoUnitState();
      const lhpNext = structuredClone(prev);
      lhpNext.units.s1.x = 24;
      lhpNext.units.s1.y = 22;
      lhpNext.actionLog = [
        {
          type: "cast_left_hand_path",
          side: "south",
          unitId: "s1",
          actionKind: "move",
          x: 24,
          y: 22,
        },
      ];
      const lhpFx = translateMatchStateTransitionToFx({
        prev,
        next: lhpNext,
        ruleset: v1_0Ruleset,
      });
      const blink = lhpFx.find((a) => a.kind === "void_blink_swap");
      assert.ok(blink && blink.kind === "void_blink_swap");
      assert.equal(blink.unitId, "s1");
      assert.equal(blink.partnerUnitId, undefined);

      // Twin Swap A <-> B
      const swapNext = structuredClone(prev);
      swapNext.units.s1.x = prev.units.n1.x;
      swapNext.units.s1.y = prev.units.n1.y;
      swapNext.units.n1.x = prev.units.s1.x;
      swapNext.units.n1.y = prev.units.s1.y;
      const swapFx = translateMatchStateTransitionToFx({
        prev,
        next: swapNext,
        ruleset: v1_0Ruleset,
      });
      const swap = swapFx.find((a) => a.kind === "void_blink_swap");
      assert.ok(swap && swap.kind === "void_blink_swap");
      assert.equal(swap.partnerUnitId, "n1");
      assert.deepEqual(swap.partnerFrom, { x: 18, y: 18, z: 0 });
      assert.deepEqual(swap.partnerTo, { x: 10, y: 10, z: 0 });
    }

    // Primitive 5: Forced Skid & Chain-Yank (Pull tether vs Push gouge)
    {
      const prev = makeBaseTwoUnitState();
      // Pull: s1 pulls n1 closer via Tormentor Chain
      const pullNext = structuredClone(prev);
      pullNext.units.n1.x = 13;
      pullNext.units.n1.y = 13;
      pullNext.actionLog = [
        {
          type: "declare_attack",
          side: "south",
          unitId: "s1",
          actionKey: "eq_tormentorchain#0",
          targetUnitId: "n1",
          tormentorPullInches: 6,
        },
      ];
      const pullFx = translateMatchStateTransitionToFx({
        prev,
        next: pullNext,
        ruleset: v1_0Ruleset,
      });
      const pull = pullFx.find((a) => a.kind === "forced_skid_yank");
      assert.ok(pull && pull.kind === "forced_skid_yank");
      assert.equal(pull.mode, "pull");
      assert.equal(pull.unitId, "n1");
      assert.deepEqual(pull.actorWorld, { x: 10, y: 10, z: 0 });

      // Push: s1 knocks n1 further away
      const pushNext = structuredClone(prev);
      pushNext.units.n1.x = 22;
      pushNext.units.n1.y = 22;
      pushNext.actionLog = [
        {
          type: "declare_attack",
          side: "south",
          unitId: "s1",
          actionKey: "eq_shotgun#0",
          targetUnitId: "n1",
        },
      ];
      const pushFx = translateMatchStateTransitionToFx({
        prev,
        next: pushNext,
        ruleset: v1_0Ruleset,
      });
      const push = pushFx.find((a) => a.kind === "forced_skid_yank");
      assert.ok(push && push.kind === "forced_skid_yank");
      assert.equal(push.mode, "push");
      assert.equal(push.unitId, "n1");
    }

    // Primitive 6: Stealth Veil, Stealth Break, and Dug In Fortify Ticks
    {
      const prev = makeBaseTwoUnitState();
      const gainStealth = structuredClone(prev);
      gainStealth.units.s1.flags.push("hidden_stealth");
      gainStealth.units.n1.flags.push("dug_in");
      const fx1 = translateMatchStateTransitionToFx({
        prev,
        next: gainStealth,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        fx1.some(
          (a) =>
            a.kind === "stealth_fortify" &&
            a.unitId === "s1" &&
            a.variant === "stealth_veil"
        )
      );
      assert.ok(
        fx1.some(
          (a) =>
            a.kind === "stealth_fortify" &&
            a.unitId === "n1" &&
            a.variant === "fortify_ticks"
        )
      );

      const breakStealth = structuredClone(gainStealth);
      breakStealth.units.s1.flags = [];
      const fx2 = translateMatchStateTransitionToFx({
        prev: gainStealth,
        next: breakStealth,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        fx2.some(
          (a) =>
            a.kind === "stealth_fortify" &&
            a.unitId === "s1" &&
            a.variant === "stealth_break"
        )
      );
    }

    // Primitive 7: Down Shudder, Standalone World-Coord OoA Decal, and DZ vs Stage-2 Infiltrator Unveil
    {
      const prev = makeBaseTwoUnitState();
      const postureNext = structuredClone(prev);
      postureNext.units.s1.flags.push("down");
      postureNext.units.n1.flags.push("ooa");
      const fx = translateMatchStateTransitionToFx({
        prev,
        next: postureNext,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        fx.some(
          (a) =>
            a.kind === "posture_presence" &&
            a.variant === "down_shudder" &&
            a.unitId === "s1"
        )
      );
      const ooa = fx.find(
        (a) => a.kind === "posture_presence" && a.variant === "ooa_decal"
      );
      assert.ok(ooa && ooa.kind === "posture_presence" && ooa.variant === "ooa_decal");
      assert.deepEqual(ooa.worldPos, { x: 18, y: 18, z: 0 });

      // Standard DZ deploy vs Stage-2 Special Infiltrator Unveil
      const depPrev = makeBaseTwoUnitState();
      depPrev.scenarioState = {
        scenarioId: "hunt_for_heroes",
        phase: "deployment",
        maxTurns: 5,
        moraleEnabled: true,
        vp: { south: 0, north: 0 },
        deployment: {
          wave: "infiltrator",
          nextSide: "south",
          firstSide: "south",
          infiltratorMode: "special",
          infiltratorBandInches: 6,
        },
        scoredTurns: [],
      };
      const depNormalNext = structuredClone(depPrev);
      depNormalNext.units.n2 = makeTestUnitState({ x: 18, y: 33, z: 0 });
      depNormalNext.actionLog = [
        { type: "deploy_reinforcement_unit", side: "north", unitId: "n2", x: 18, y: 33 },
      ];
      const normalDepFx = translateMatchStateTransitionToFx({
        prev: depPrev,
        next: depNormalNext,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        normalDepFx.some(
          (a) =>
            a.kind === "posture_presence" &&
            a.variant === "deploy_pulse" &&
            a.unitId === "n2"
        )
      );

      const depInfilNext = structuredClone(depPrev);
      depInfilNext.units.s_inf = makeTestUnitState({ x: 18, y: 18, z: 0 });
      depInfilNext.actionLog = [
        {
          type: "deploy_unit",
          side: "south",
          unitId: "s_inf",
          x: 18,
          y: 18,
          useNormalFallback: false,
        },
      ];
      const infilFx = translateMatchStateTransitionToFx({
        prev: depPrev,
        next: depInfilNext,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        infilFx.some(
          (a) =>
            a.kind === "posture_presence" &&
            a.variant === "infiltrator_unveil" &&
            a.unitId === "s_inf"
        )
      );
    }
  });

  it("4. drawGroundDecalAnimations & drawOverUnitFxAnimations render all 7 primitives strictly via GRIMDARK_FX_THEME", () => {
    const fills: string[] = [];
    const strokes: string[] = [];
    const noop = (): void => {};
    let curFill = "";
    let curStroke = "";
    const fakeCtx = {
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: "butt",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      get fillStyle() {
        return curFill;
      },
      set fillStyle(v: string) {
        curFill = String(v);
        fills.push(curFill);
      },
      get strokeStyle() {
        return curStroke;
      },
      set strokeStyle(v: string) {
        curStroke = String(v);
        strokes.push(curStroke);
      },
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      arc: noop,
      ellipse: noop,
      fill: noop,
      stroke: noop,
      setLineDash: noop,
      fillText: noop,
    } as unknown as CanvasRenderingContext2D;

    const fakeRc = {
      pxPerInch: 18,
      cssWidth: 800,
      cssHeight: 600,
      worldToScreen: (wx: number, wy: number) => ({
        x: 60 + wx * 18,
        y: 60 + (36 - wy) * 18,
      }),
      screenToWorld: (sx: number, sy: number) => ({
        x: (sx - 60) / 18,
        y: 36 - (sy - 60) / 18,
      }),
    } as unknown as CanvasRenderContext;

    const anims: ActiveCanvasAnimation[] = [
      {
        id: 1,
        startMs: 0,
        durationMs: 220,
        kind: "ground_slide",
        unitId: "s1",
        waypoints: [
          { x: 10, y: 10, z: 0 },
          { x: 14, y: 12, z: 0 },
        ],
      },
      {
        id: 2,
        startMs: 0,
        durationMs: 240,
        kind: "impact_lunge",
        variant: "charge_bump",
        unitId: "s1",
        waypoints: [
          { x: 10, y: 10, z: 0 },
          { x: 14, y: 10, z: 0 },
        ],
        targetWorld: { x: 15, y: 10, z: 0 },
      },
      {
        id: 3,
        startMs: 0,
        durationMs: 240,
        kind: "impact_lunge",
        variant: "trample_wake",
        unitId: "s1",
        from: { x: 10, y: 10, z: 0 },
        to: { x: 14, y: 10, z: 0 },
      },
      {
        id: 4,
        startMs: 0,
        durationMs: 260,
        kind: "airborne_arc",
        unitId: "s_fly",
        from: { x: 8, y: 8, z: 3 },
        to: { x: 14, y: 10, z: 0 },
        heavyLanding: true,
      },
      {
        id: 5,
        startMs: 0,
        durationMs: 220,
        kind: "void_blink_swap",
        unitId: "s1",
        from: { x: 10, y: 10, z: 0 },
        to: { x: 18, y: 18, z: 0 },
        partnerUnitId: "n1",
        partnerFrom: { x: 18, y: 18, z: 0 },
        partnerTo: { x: 10, y: 10, z: 0 },
      },
      {
        id: 6,
        startMs: 0,
        durationMs: 220,
        kind: "forced_skid_yank",
        mode: "pull",
        unitId: "n1",
        from: { x: 18, y: 18, z: 0 },
        to: { x: 13, y: 13, z: 0 },
        actorWorld: { x: 10, y: 10, z: 0 },
      },
      {
        id: 7,
        startMs: 0,
        durationMs: 280,
        kind: "stealth_fortify",
        unitId: "s1",
        worldPos: { x: 10, y: 10, z: 0 },
        variant: "stealth_veil",
      },
      {
        id: 8,
        startMs: 0,
        durationMs: 280,
        kind: "stealth_fortify",
        unitId: "s1",
        worldPos: { x: 10, y: 10, z: 0 },
        variant: "stealth_break",
      },
      {
        id: 9,
        startMs: 0,
        durationMs: 280,
        kind: "stealth_fortify",
        unitId: "n1",
        worldPos: { x: 18, y: 18, z: 0 },
        variant: "fortify_ticks",
      },
      {
        id: 10,
        startMs: 0,
        durationMs: 240,
        kind: "posture_presence",
        variant: "down_shudder",
        unitId: "s1",
        worldPos: { x: 10, y: 10, z: 0 },
      },
      {
        id: 11,
        startMs: 0,
        durationMs: 400,
        kind: "posture_presence",
        variant: "ooa_decal",
        worldPos: { x: 18, y: 18, z: 0 },
      },
      {
        id: 12,
        startMs: 0,
        durationMs: 280,
        kind: "posture_presence",
        variant: "infiltrator_unveil",
        unitId: "s_inf",
        worldPos: { x: 18, y: 18, z: 0 },
      },
      {
        id: 13,
        startMs: 0,
        durationMs: 280,
        kind: "posture_presence",
        variant: "deploy_pulse",
        unitId: "n2",
        worldPos: { x: 18, y: 33, z: 0 },
      },
    ];

    drawGroundDecalAnimations(fakeRc, fakeCtx, anims, 200);
    drawOverUnitFxAnimations(fakeRc, fakeCtx, anims, 200);

    const paletteValues = new Set<string>();
    for (const group of Object.values(GRIMDARK_FX_THEME)) {
      for (const color of Object.values(group)) {
        paletteValues.add(color);
      }
    }
    assert.ok(fills.length > 0 && strokes.length > 0);
    for (const c of [...fills, ...strokes]) {
      assert.ok(
        paletteValues.has(c),
        `Expected all FX colors to come strictly from GRIMDARK_FX_THEME, found "${c}"`
      );
    }
  });

  it("5. SparringBeatScheduler enforces monotonic generation cancellation, human dispatch lock gates clicks mid-Bot-beat, and toastManager caps non-hovered Bot toasts at <= 3", () => {
    // 5a. Monotonic generation cancellation (stale timer cannot fire after cancelPendingBeats / Undo / reset)
    let nextTimerId = 1;
    const timers = new Map<number, { fn: () => void; ms: number }>();
    const cleared: number[] = [];
    const beatStates: boolean[] = [];

    const scheduler = new SparringBeatScheduler({
      getDelayMs: () => 280,
      setTimer: (fn, ms) => {
        const id = nextTimerId++;
        timers.set(id, { fn, ms });
        return id;
      },
      clearTimer: (handle) => {
        cleared.push(Number(handle));
        timers.delete(Number(handle));
      },
      onBeatStateChanged: (inFlight) => beatStates.push(inFlight),
    });

    let staleFired = false;
    const gen1 = scheduler.scheduleBeat(() => {
      staleFired = true;
    });
    assert.equal(scheduler.isBeatInFlight(), true);
    assert.equal(timers.size, 1);
    const firstTimerEntry = Array.from(timers.values())[0];
    assert.equal(firstTimerEntry.ms, 280);

    // Simulate Undo / reset / bench jump cancelling the pending beat
    const gen2 = scheduler.cancelPendingBeats();
    assert.ok(gen2 > gen1);
    assert.equal(scheduler.isBeatInFlight(), false);
    assert.equal(cleared.length, 1);

    // Even if a stale callback somehow fired after cancel, generation guard blocks it
    firstTimerEntry.fn();
    assert.equal(staleFired, false);

    // At 0ms (Instant / headless Node), scheduleBeat executes synchronously with 0 timers
    const instantScheduler = new SparringBeatScheduler({
      getDelayMs: () => 0,
      setTimer: () => {
        throw new Error("Should not schedule timeout at 0ms");
      },
    });
    let syncFired = false;
    instantScheduler.scheduleBeat(() => {
      syncFired = true;
    });
    assert.equal(syncFired, true);
    assert.equal(instantScheduler.isBeatInFlight(), false);

    // 5b. Human gameplay dispatch lock while Bot owns turn OR Bot beat timer is in flight (refereeOverride === false)
    const st = makeBaseTwoUnitState();
    st.matchConfig = {
      scenarioId: "claim_no_mans_land",
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 101,
      controllers: { south: "human", north: "ai" },
    };
    st.scenarioState = {
      scenarioId: "claim_no_mans_land",
      phase: "activation",
      maxTurns: 4,
      moraleEnabled: true,
      vp: { south: 0, north: 0 },
      scoredTurns: [],
    };
    st.activeSide = "north";

    // Bot owns active turn -> locked when refereeOverride === false, unlocked when refereeOverride === true
    assert.equal(
      isHumanGameplayDispatchLocked({
        state: st,
        ruleset: v1_0Ruleset,
        refereeOverride: false,
      }).locked,
      true
    );
    assert.equal(
      isHumanGameplayDispatchLocked({
        state: st,
        ruleset: v1_0Ruleset,
        refereeOverride: true,
      }).locked,
      false
    );

    // Human owns active turn -> unlocked unless botBeatInFlight === true
    st.activeSide = "south";
    assert.equal(
      isHumanGameplayDispatchLocked({
        state: st,
        ruleset: v1_0Ruleset,
        refereeOverride: false,
        botBeatInFlight: false,
      }).locked,
      false
    );
    assert.equal(
      isHumanGameplayDispatchLocked({
        state: st,
        ruleset: v1_0Ruleset,
        refereeOverride: false,
        botBeatInFlight: true,
      }).locked,
      true
    );

    // Unused preview cache smoke check
    const store = new EngineStore(v1_0Ruleset);
    assert.equal(store.getLastChangeKind(), "init");
    const previewCache = new MemoizedAiPreviewCache();
    assert.equal(previewCache.getPreview(store), null);

    // 5c. Toast cap: <= 3 concurrent non-hovered Bot toasts; hovered Bot toast is never evicted
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => new MiniToastEl(tag),
    };
    try {
      const container = new MiniToastEl("div") as unknown as HTMLElement;
      const t1 = mountHoverSafeToast({
        container,
        message: "🤖 Bot Step 1",
        fadeMs: 0,
        setTimer: () => 1,
        clearTimer: () => {},
      });
      // Hover toast #1 so it must be preserved!
      (t1.element as unknown as MiniToastEl).dispatch("mouseenter");
      assert.equal(t1.isPaused(), true);

      const t2 = mountHoverSafeToast({
        container,
        message: "🤖 Bot Step 2",
        fadeMs: 0,
        setTimer: () => 2,
        clearTimer: () => {},
      });
      const t3 = mountHoverSafeToast({
        container,
        message: "🤖 Bot Step 3",
        fadeMs: 0,
        setTimer: () => 3,
        clearTimer: () => {},
      });
      assert.equal((container as unknown as MiniToastEl).children.length, MAX_VISIBLE_BOT_TOASTS);

      // 4th Bot toast evicts oldest NON-hovered Bot toast (#2), preserving hovered #1!
      const t4 = mountHoverSafeToast({
        container,
        message: "🤖 Bot Step 4",
        fadeMs: 0,
        setTimer: () => 4,
        clearTimer: () => {},
      });
      assert.equal(t1.isDismissed(), false, "Hovered Bot toast must not be evicted");
      assert.equal(t2.isDismissed(), true, "Oldest non-hovered Bot toast must be evicted");
      assert.equal(t3.isDismissed(), false);
      assert.equal(t4.isDismissed(), false);
      assert.equal(
        (container as unknown as MiniToastEl).children.length,
        MAX_VISIBLE_BOT_TOASTS
      );
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    }
  });

  it("6. static architectural guards: 0 catalog/scenario IDs in src/engine/**, 0 circular imports across src/**, 0 MatchState pollution, and 0 'AI' user-facing copy", () => {
    // 6a. Blank boot invariant & schemaVersion: 1
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(blank.schemaVersion, 1);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig, undefined);

    // 6b. 0 faction/item/spell/ability/status/scenario IDs inside new src/engine/canvas/* FX modules
    const forbiddenEngineTokens = [
      /\bhidden_stealth\b/,
      /\bfaded_stealth\b/,
      /\bdug_in\b/,
      /\bfortified\b/,
      /\bleft_hand_path\b/,
      /\bup_lefthandpath\b/,
      /\blaw_of_hell\b/,
      /\beq_tormentorchain\b/,
      /\bup_goetic_pride_lightofsamael\b/,
      /\bab_trampleaction\b/,
      /\bclaim_no_mans_land\b/,
      /\bhunt_for_heroes\b/,
      /\brelic_hunt\b/,
      /\bsupply_raid\b/,
      /\bfrom_below\b/,
      /\bfields_of_glory\b/,
      /\bthe_high_ground\b/,
      /\bgreat_war\b/,
    ];
    for (const rel of [
      "src/engine/canvas/canvasAnimations.ts",
      "src/engine/canvas/drawAnimations.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      for (const rx of forbiddenEngineTokens) {
        assert.equal(
          rx.test(src),
          false,
          `Forbidden ruleset/scenario/status token ${rx} found inside ${rel}`
        );
      }
    }

    // 6c. 0 circular runtime imports across src/engine/**, src/ui/**, src/importers/**, and non-barrel src/**
    const srcDir = path.join(REPO_ROOT, "src");
    const rulesetBarrelPath = path.join(srcDir, "rulesets", "v1_0", "index.ts");
    const allSrcFiles = collectTsFiles(srcDir).filter(
      (f) => f !== rulesetBarrelPath
    );
    const fileSet = new Set(allSrcFiles);
    const adj = new Map<string, string[]>();
    for (const file of allSrcFiles) {
      adj.set(
        file,
        extractRelativeImportTargets(file).filter((t) => fileSet.has(t))
      );
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycles: string[] = [];

    function dfs(node: string, stack: string[]): void {
      visiting.add(node);
      for (const next of adj.get(node) ?? []) {
        if (visiting.has(next)) {
          const idx = stack.indexOf(next);
          cycles.push(
            [...stack.slice(idx), next]
              .map((p) => path.relative(srcDir, p))
              .join(" -> ")
          );
        } else if (!visited.has(next)) {
          dfs(next, [...stack, next]);
        }
      }
      visiting.delete(node);
      visited.add(node);
    }

    for (const file of allSrcFiles) {
      if (!visited.has(file)) dfs(file, [file]);
    }
    assert.deepEqual(
      cycles,
      [],
      `Expected 0 circular imports across src/**, found: ${cycles.join("; ")}`
    );

    // 6d. 0 "AI" user-facing copy in M7F.1 UI modules
    for (const rel of ["src/ui/fxSpeed.ts", "src/ui/toastManager.ts"]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /["'`][^"'`]*\bAI\b[^"'`]*["'`]/.test(src),
        false,
        `User-facing "AI" string found in ${rel}; use "Sparring Bot" / "🤖 Bot" instead`
      );
    }

    // 6e. Verify MovementContourCache & drawMovementAndThreatContours never invoke getVisualUnitPose
    const contourSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/engine/movementContour.ts"),
      "utf8"
    );
    const threatOverlaySrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/engine/canvas/overlays/drawThreatOverlays.ts"),
      "utf8"
    );
    assert.equal(contourSrc.includes("getVisualUnitPose"), false);
    assert.equal(threatOverlaySrc.includes("getVisualUnitPose"), false);
  });
});
