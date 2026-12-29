import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { BattlefieldCanvas } from "../src/engine/canvas";
import {
  CanvasAnimationController,
  computeLobbedOutboundFlightMs,
  computeLobbedScatterHopMs,
  getDefaultSpecDecalDurationMs,
  getDefaultSpecDurationMs,
  resolveLobbedBlastPhaseDurationsMs,
  type ActiveCanvasAnimation,
  type CanvasAnimationSpec,
  type FxElementFilter,
} from "../src/engine/canvas/canvasAnimations";
import { GRIMDARK_FX_THEME } from "../src/engine/canvas/canvasTheme";
import type { CanvasRenderContext } from "../src/engine/canvas/canvasTypes";
import {
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
} from "../src/engine/canvas/drawAnimations";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  MatchState,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import { LEFT_HAND_PATH_SPELL_ID, v1_0Ruleset } from "../src/rulesets/v1_0";
import {
  getFxDurationMultiplier,
  getFxSpeedMode,
  setFxSpeedMode,
} from "../src/ui/fxSpeed";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";

function makeProfile(opts: {
  id: string;
  side: "south" | "north";
  code: string;
  name: string;
  base?: UnitProfile["base"];
  equipment?: string[];
  keywords?: string[];
}): UnitProfile {
  return {
    id: opts.id,
    side: opts.side,
    code: opts.code,
    name: opts.name,
    base: opts.base ?? { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    movement: 6,
    ranged: 0,
    melee: 0,
    armour: 0,
    keywords: opts.keywords ?? [],
    auras: [],
    loadout: {
      equipment: (opts.equipment ?? []).map((id) => ({
        id,
        name: v1_0Ruleset.catalog.equipment[id]?.name ?? id,
      })),
      upgrades: [],
      abilities: [],
    },
  };
}

function makeUnit(
  x: number,
  y: number,
  z = 0,
  opts?: Partial<UnitState>
): UnitState {
  return {
    x,
    y,
    z,
    rot: 0,
    markers: {},
    flags: [],
    ...opts,
  };
}

function makeCombatState(opts?: {
  attackerEquip?: string[];
  attackerBoundAmmo?: Record<string, string>;
  attackerPos?: { x: number; y: number; z?: number };
  targetPos?: { x: number; y: number; z?: number };
}): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  st.rosters.south.profiles = [
    makeProfile({
      id: "s1",
      side: "south",
      code: "ATK",
      name: "Attacker",
      equipment: opts?.attackerEquip ?? [],
    }),
  ];
  st.rosters.north.profiles = [
    makeProfile({
      id: "n1",
      side: "north",
      code: "TGT",
      name: "Target",
    }),
  ];
  st.units.s1 = makeUnit(
    opts?.attackerPos?.x ?? 8,
    opts?.attackerPos?.y ?? 10,
    opts?.attackerPos?.z ?? 0,
    opts?.attackerBoundAmmo ? { boundAmmunition: opts.attackerBoundAmmo } : undefined
  );
  st.units.n1 = makeUnit(
    opts?.targetPos?.x ?? 20,
    opts?.targetPos?.y ?? 10,
    opts?.targetPos?.z ?? 0
  );
  return st;
}

function makeCombatLog(overrides: Partial<CombatLogEntry>): CombatLogEntry {
  return {
    id: overrides.id ?? "c_1",
    timestamp: overrides.timestamp ?? 1000,
    turn: overrides.turn ?? 1,
    kind: overrides.kind ?? "shoot",
    attackerId: overrides.attackerId ?? "s1",
    attackerLabel: overrides.attackerLabel ?? "[ATK] Attacker",
    weaponOrSpellLabel: overrides.weaponOrSpellLabel ?? "Bolt Action Rifle",
    targetLabel: overrides.targetLabel ?? "[TGT] Target",
    actionOutcome: overrides.actionOutcome ?? "SUCCESS",
    targets: overrides.targets ?? [
      {
        unitId: "n1",
        code: "TGT",
        name: "Target",
        outcome: "MINOR_HIT",
        outcomeLabel: "Minor Hit",
        bloodPlaced: 1,
      },
    ],
    ...overrides,
  };
}

interface RecordingHarness {
  rc: CanvasRenderContext;
  ctx: CanvasRenderingContext2D;
  fills: string[];
  strokes: string[];
  coords: number[];
  quadraticCalls: number;
  arcCalls: number;
  ellipseCalls: number;
}

function createRecordingCanvasHarness(): RecordingHarness {
  const fills: string[] = [];
  const strokes: string[] = [];
  const coords: number[] = [];
  let quadraticCalls = 0;
  let arcCalls = 0;
  let ellipseCalls = 0;
  let curFill = "";
  let curStroke = "";

  const pushNums = (...nums: number[]): void => {
    for (const n of nums) coords.push(n);
  };

  const mockCtx = {
    save: () => {},
    restore: () => {},
    translate: (x: number, y: number) => pushNums(x, y),
    rotate: (a: number) => pushNums(a),
    scale: (sx: number, sy: number) => pushNums(sx, sy),
    setTransform: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: (x: number, y: number) => pushNums(x, y),
    lineTo: (x: number, y: number) => pushNums(x, y),
    arc: (x: number, y: number, r: number, a0: number, a1: number) => {
      arcCalls += 1;
      pushNums(x, y, r, a0, a1);
    },
    arcTo: (x1: number, y1: number, x2: number, y2: number, r: number) =>
      pushNums(x1, y1, x2, y2, r),
    ellipse: (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      a0: number,
      a1: number
    ) => {
      ellipseCalls += 1;
      pushNums(x, y, rx, ry, rot, a0, a1);
    },
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => {
      quadraticCalls += 1;
      pushNums(cx, cy, x, y);
    },
    setLineDash: () => {},
    clearRect: () => {},
    rect: (x: number, y: number, w: number, h: number) =>
      pushNums(x, y, w, h),
    clip: () => {},
    strokeRect: (x: number, y: number, w: number, h: number) =>
      pushNums(x, y, w, h),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    fillRect: (x: number, y: number, w: number, h: number) =>
      pushNums(x, y, w, h),
    fill: () => {
      if (curFill) fills.push(curFill);
    },
    stroke: () => {
      if (curStroke) strokes.push(curStroke);
    },
    fillText: (_txt: string, x: number, y: number) => pushNums(x, y),
    measureText: (s: string) => ({ width: s.length * 7 }),
    set fillStyle(v: string) {
      curFill = v;
    },
    get fillStyle(): string {
      return curFill;
    },
    set strokeStyle(v: string) {
      curStroke = v;
    },
    get strokeStyle(): string {
      return curStroke;
    },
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

  const rc = {
    cssWidth: 960,
    cssHeight: 720,
    pxPerInch: 20,
    worldToScreen: (wx: number, wy: number) => ({
      x: 40 + wx * 20,
      y: 40 + (36 - wy) * 20,
    }),
  } as unknown as CanvasRenderContext;

  return {
    rc,
    ctx: mockCtx as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    coords,
    get quadraticCalls() {
      return quadraticCalls;
    },
    get arcCalls() {
      return arcCalls;
    },
    get ellipseCalls() {
      return ellipseCalls;
    },
  };
}

function collectAllowedThemeColors(): Set<string> {
  const allowed = new Set<string>();
  for (const group of Object.values(GRIMDARK_FX_THEME)) {
    for (const c of Object.values(group)) {
      allowed.add(c);
    }
  }
  return allowed;
}

class MiniDomElement {
  tagName: string;
  className = "";
  style: Record<string, string> = {};
  width = 800;
  height = 600;
  innerHTML = "";
  children: MiniDomElement[] = [];
  private listeners = new Map<string, Array<(e: unknown) => void>>();
  private capturedPointers = new Set<number>();
  private classes = new Set<string>();
  classList = {
    add: (...names: string[]) => names.forEach((n) => this.classes.add(n)),
    remove: (...names: string[]) => names.forEach((n) => this.classes.delete(n)),
    contains: (name: string) => this.classes.has(name),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  appendChild(child: MiniDomElement): MiniDomElement {
    this.children.push(child);
    return child;
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 800, height: 600 };
  }

  addEventListener(type: string, cb: (e: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: unknown): void {
    for (const cb of this.listeners.get(type) ?? []) {
      cb(event);
    }
  }

  setPointerCapture(pointerId: number): void {
    this.capturedPointers.add(pointerId);
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.capturedPointers.has(pointerId);
  }

  releasePointerCapture(pointerId: number): void {
    if (!this.capturedPointers.has(pointerId)) return;
    this.capturedPointers.delete(pointerId);
    // Synchronously fire lostpointercapture to verify finishActiveDrag() re-entrancy guard!
    this.dispatch("lostpointercapture", { pointerId });
  }

  getContext(_kind: string): CanvasRenderingContext2D {
    return createRecordingCanvasHarness().ctx;
  }
}

describe("Milestone M7F.5a — Opposing Warp Rings, High-Arc 2.5D Lobbed Blasts & Keyword-Driven Attack Filters", () => {
  it("1. manual <canvas> redeploy_point click preserves 1150ms void_blink_swap + 2100ms void-scorch decal at 1x, runs three-phase implode -> vanish gap -> arrival pop, and renders 5 >=76px concentric rings with zero connecting tether", () => {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
    const winListeners = new Map<string, Array<(e: unknown) => void>>();

    try {
      setFxSpeedMode("1x");
      assert.equal(getFxDurationMultiplier(), 1);

      const mockWindow = {
        devicePixelRatio: 1,
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: (type: string, cb: (e: unknown) => void) => {
          const list = winListeners.get(type) ?? [];
          list.push(cb);
          winListeners.set(type, list);
        },
        dispatch: (type: string, event: unknown) => {
          for (const cb of winListeners.get(type) ?? []) cb(event);
        },
      };
      const mockDocument = {
        createElement: (tag: string) => new MiniDomElement(tag),
      };
      (globalThis as Record<string, unknown>).window = mockWindow;
      (globalThis as Record<string, unknown>).document = mockDocument;
      (globalThis as Record<string, unknown>).ResizeObserver = class {
        observe(): void {}
        disconnect(): void {}
      };

      const store = new EngineStore(v1_0Ruleset);
      const initial = makeCombatState({
        attackerPos: { x: 10, y: 10, z: 0 },
      });
      initial.activeActivation = {
        unitId: "s1",
        refereeOverride: false,
        downDecision: "stay_down",
        stoodUpFromDown: false,
        movementSlot: null,
        moveAllowanceInches: 6,
        moveUsedInches: 0,
        chargeTargetIds: [],
        chargeBonusRoll: null,
        dashAttempted: false,
        dashPassed: false,
        dashFailedEndPending: false,
        dashAllowanceInches: 0,
        dashUsedInches: 0,
        activeDragMode: "idle",
        shootUsed: false,
        shootWasAssault: false,
        shootWasHeavy: false,
        fightUsed: false,
        spellsCastIds: [],
        taediumRiskyPending: false,
        appliedTriggers: [],
      };
      store.replaceMatchState(initial);

      let prevFxRev = store.getStateRevision();
      let prevFxSnapshot = structuredClone(store.getState());

      const container = new MiniDomElement("div");
      const canvas = new BattlefieldCanvas(
        container as unknown as HTMLElement,
        store,
        {
          onPickRedeployPoint: (unitId, worldPoint) => {
            store.redeployActivatedUnit({
              unitId,
              x: worldPoint.x,
              y: worldPoint.y,
              z: 0,
              spellId: LEFT_HAND_PATH_SPELL_ID,
              actionKind: "move",
            });
            return true;
          },
        }
      );
      canvas.setAnimationDurationMultiplierGetter(() => getFxDurationMultiplier());

      store.subscribe(() => {
        const curRev = store.getStateRevision();
        if (curRev !== prevFxRev) {
          const changeKind = store.getLastChangeKind();
          const nextSnap = store.getState();
          if (changeKind !== "undo" && changeKind !== "redo" && changeKind !== "clear") {
            const specs = translateMatchStateTransitionToFx({
              prev: prevFxSnapshot,
              next: nextSnap,
              ruleset: store.getRuleset(),
            });
            if (specs.length > 0) {
              canvas.enqueueAnimations(specs, 1000);
            }
          }
          prevFxRev = curRev;
          prevFxSnapshot = structuredClone(nextSnap);
        }
      });

      // Arm Left-Hand Path redeploy_point pick mode and manually click <canvas>
      store.setCanvasPickMode({
        kind: "redeploy_point",
        unitId: "s1",
        maxRangeInches: 12,
        label: "Left-Hand Path",
      });

      const targetSc = canvas.worldToScreen(18, 16);
      const canvasEl = container.children[0];
      canvasEl.dispatch("pointerdown", {
        button: 0,
        pointerId: 7,
        clientX: targetSc.x,
        clientY: targetSc.y,
        shiftKey: false,
        altKey: false,
        preventDefault: () => {},
      });
      mockWindow.dispatch("pointerup", {
        type: "pointerup",
        button: 0,
        pointerId: 7,
        clientX: targetSc.x,
        clientY: targetSc.y,
      });

      assert.equal(store.getLastChangeKind(), "mutation");
      const activeAfterClick = canvas.getActiveAnimationsSnapshot(1000);
      const blink = activeAfterClick.find((a) => a.kind === "void_blink_swap");
      assert.ok(
        blink && blink.kind === "void_blink_swap",
        "Manual <canvas> redeploy_point click MUST preserve void_blink_swap post-commit (0 premature snap)"
      );
      assert.equal(blink.durationMs, 1150, "void_blink_swap 1x duration should be 1150ms (M7F.5d)");
      assert.equal(
        blink.decalDurationMs,
        2100,
        "void_blink_swap 1x lingering void-scorch decalDurationMs should be 2100ms (M7F.5d)"
      );
      const tpCallout = activeAfterClick.find(
        (a) => a.kind === "floating_callout" && a.tone === "teleport"
      );
      assert.ok(tpCallout && tpCallout.kind === "floating_callout");
      assert.equal(
        tpCallout.delayMs,
        640,
        "✦ TELEPORT callout must erupt with Phase 3 arrival (640ms at 1x without remote Sin siphon)"
      );

      const toPos = {
        x: store.getState().units.s1.x,
        y: store.getState().units.s1.y,
        z: 0,
      };
      // Phase 1 (t ~ 0.20): holds at `from` (10, 10) with imploding scale < 0.92 & >= 0.08
      const phase1Pose = canvas.getVisualUnitPose("s1", toPos, 1000 + 230);
      assert.ok(
        Math.hypot(phase1Pose.x - 10, phase1Pose.y - 10) < 0.05,
        `Expected Phase 1 pose held at origin (10,10), got (${phase1Pose.x}, ${phase1Pose.y})`
      );
      assert.ok(
        typeof phase1Pose.scale === "number" &&
          phase1Pose.scale < 0.92 &&
          phase1Pose.scale >= 0.08,
        `Expected Phase 1 imploding scale < 0.92 & >= 0.08, got ${phase1Pose.scale}`
      );
      assert.equal(phase1Pose.alpha, 1, "Phase 1 early pose should still be visible while imploding");

      // Phase 2 — True Void Vanish Gap (0.44 <= t < 0.56, e.g. t = 0.50 -> +575ms): alpha === 0 off-board
      const vanishPose = canvas.getVisualUnitPose("s1", toPos, 1000 + 575);
      assert.equal(
        vanishPose.alpha,
        0,
        `Expected Phase 2 vanish gap alpha === 0, got ${vanishPose.alpha}`
      );
      assert.equal(vanishPose.scale, 0.06);
      assert.ok(
        Math.hypot(vanishPose.x - toPos.x, vanishPose.y - toPos.y) < 0.05,
        "Phase 2 vanish pose should stage at destination with alpha = 0"
      );

      // Phase 3 (t = 0.72 -> +828ms): materialized at `to` with full alpha & arrival spring-pop scale > 1.01
      const phase3Pose = canvas.getVisualUnitPose("s1", toPos, 1000 + 828);
      assert.ok(
        Math.hypot(phase3Pose.x - toPos.x, phase3Pose.y - toPos.y) < 0.05,
        `Expected Phase 3 pose materialized at destination, got (${phase3Pose.x}, ${phase3Pose.y})`
      );
      assert.equal(phase3Pose.alpha, 1, "Phase 3 arrival alpha must reach 1.0 by t = 0.70");
      assert.ok(
        typeof phase3Pose.scale === "number" && phase3Pose.scale > 1.15,
        `Expected Phase 3 arrival pop scale peaking near 1.20, got ${phase3Pose.scale}`
      );

      // Primary burst + delayed ✦ TELEPORT callout (640 + 920 = 1560ms) gate hasActiveAnimations(),
      // while the lingering 2100ms void-scorch ground decal persists after hasActiveAnimations() returns false
      assert.equal(canvas.hasActiveAnimations(1000 + 1100), true);
      assert.equal(canvas.hasActiveAnimations(1000 + 1600), false);
      assert.ok(
        canvas.getActiveAnimationsSnapshot(1000 + 1700).some((a) => a.kind === "void_blink_swap"),
        "Lingering void-scorch decal must stay in snapshot through 2100ms"
      );

      // Render Phase 1, Phase 2 rift crack, Phase 3 eruption + Ground Void-Scorch Decal: ZERO connecting quadraticCurveTo tether!
      const harness = createRecordingCanvasHarness();
      const swapAnim: ActiveCanvasAnimation = {
        id: 99,
        startMs: 1000,
        durationMs: 1150,
        decalDurationMs: 2100,
        kind: "void_blink_swap",
        unitId: "s1",
        from: { x: 10, y: 10, z: 0 },
        to: { x: 18, y: 16, z: 0 },
        partnerUnitId: "n1",
        partnerFrom: { x: 18, y: 16, z: 0 },
        partnerTo: { x: 10, y: 10, z: 0 },
        unitRadiusInches: 0.63,
      };
      drawOverUnitFxAnimations(harness.rc, harness.ctx, [swapAnim], 1000 + 230); // Phase 1 implosion
      drawOverUnitFxAnimations(harness.rc, harness.ctx, [swapAnim], 1000 + 600); // Phase 2 rift crack
      drawOverUnitFxAnimations(harness.rc, harness.ctx, [swapAnim], 1000 + 820); // Phase 3 eruption
      drawGroundDecalAnimations(harness.rc, harness.ctx, [swapAnim], 1000 + 1500); // Lingering ground void-scorch
      assert.equal(
        harness.quadraticCalls,
        0,
        "Opposing warp rings MUST NOT draw a connecting tether/arc between from and to"
      );
      assert.ok(
        harness.arcCalls >= 24,
        `Expected synchronized 5-ring dual implosions + eruptions + void-scorch decals, got ${harness.arcCalls} arc calls`
      );
      assert.ok(harness.strokes.includes(GRIMDARK_FX_THEME.abyssalPlum.bright));
      assert.ok(harness.strokes.includes(GRIMDARK_FX_THEME.boneIvoryGlint.glint));
      assert.ok(harness.fills.includes(GRIMDARK_FX_THEME.abyssalPlum.pool));
      assert.ok(harness.fills.includes(GRIMDARK_FX_THEME.gunsmokeSoot.dark));
      const allowedColors = collectAllowedThemeColors();
      for (const col of [...harness.fills, ...harness.strokes]) {
        assert.ok(
          allowedColors.has(col),
          `void_blink_swap must use strictly GRIMDARK_FX_THEME tokens, saw "${col}"`
        );
      }
      assert.ok(harness.coords.every((n) => Number.isFinite(n)));
    } finally {
      setFxSpeedMode("instant");
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
    }
  });

  it("2. lobbed_blast scales flight 560–740ms and scatter hop 280–340ms with synced deliveryArrivalMs, guards FUMBLE dist=0 vertical pop without NaN, and routes flask grenades vs solid thrown weapons cleanly", () => {
    // 2a. Outbound flight & scatter hop pacing bounds
    const shortFlight = computeLobbedOutboundFlightMs(
      { x: 10, y: 10, z: 0 },
      { x: 16, y: 10, z: 0 }
    );
    const midFlight = computeLobbedOutboundFlightMs(
      { x: 4, y: 10, z: 0 },
      { x: 24, y: 10, z: 0 }
    );
    const longFlight = computeLobbedOutboundFlightMs(
      { x: 0, y: 10, z: 0 },
      { x: 36, y: 10, z: 0 }
    );
    assert.equal(shortFlight, 560);
    assert.ok(midFlight > shortFlight && midFlight < longFlight);
    assert.equal(longFlight, 740);

    const shortHop = computeLobbedScatterHopMs(
      { x: 18, y: 10, z: 0 },
      { x: 19, y: 10, z: 0 }
    );
    const longHop = computeLobbedScatterHopMs(
      { x: 18, y: 10, z: 0 },
      { x: 24, y: 10, z: 0 }
    );
    assert.equal(shortHop, 280);
    assert.equal(longHop, 340);

    const specFull: CanvasAnimationSpec = {
      kind: "lobbed_blast",
      phase: "full_lob_and_detonate",
      element: "shrapnel",
      from: { x: 8, y: 10, z: 0 },
      aimPoint: { x: 20, y: 10, z: 0 },
      landedPoint: { x: 20, y: 10, z: 0 },
      blastRadiusInches: 2,
    };
    const phases = resolveLobbedBlastPhaseDurationsMs(specFull);
    assert.ok(phases.outboundMs >= 560 && phases.outboundMs <= 740);
    assert.equal(getDefaultSpecDurationMs(specFull), phases.totalActiveMs);
    assert.ok(
      (getDefaultSpecDecalDurationMs(specFull) ?? 0) > phases.totalActiveMs,
      "Lingering ground aftermath decal should outlast the active burst"
    );

    // 2b. Fast-path lobbed kill syncs downstream ooa_decal & callout delayMs === deliveryArrivalMs (>= 560ms)
    const prevKill = makeCombatState({
      attackerEquip: ["eq_grenades"],
      attackerPos: { x: 8, y: 10 },
      targetPos: { x: 16, y: 10 },
    });
    const nextKill = structuredClone(prevKill);
    nextKill.units.n1.flags = ["ooa"];
    nextKill.combatLog = [
      makeCombatLog({
        id: "c_lob_kill",
        weaponOrSpellLabel: "Frag Grenades",
        actionOutcome: "SUCCESS",
        targets: [
          {
            unitId: "n1",
            code: "TGT",
            name: "Target",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            directAttackOoA: true,
          },
        ],
      }),
    ];
    const killSpecs = translateMatchStateTransitionToFx({
      prev: prevKill,
      next: nextKill,
      ruleset: v1_0Ruleset,
    });
    const killLob = killSpecs.find((s) => s.kind === "lobbed_blast");
    const killOoa = killSpecs.find(
      (s) => s.kind === "posture_presence" && s.variant === "ooa_decal"
    );
    assert.ok(killLob && killLob.kind === "lobbed_blast");
    assert.ok(killOoa && killOoa.kind === "posture_presence");
    const expectedArrival = computeLobbedOutboundFlightMs(
      { x: 8, y: 10, z: 0 },
      { x: 16, y: 10, z: 0 }
    );
    assert.ok(expectedArrival >= 560);
    assert.equal(
      killOoa.delayMs,
      expectedArrival,
      "Downstream ooa_decal delayMs must match lobbed_blast deliveryArrivalMs"
    );

    // 2c. FUMBLE self-hit forces to = from (dist = 0"), emits ⚠ FUMBLE, renders cleanly with 0 NaN
    const prevFumble = makeCombatState({
      attackerEquip: ["eq_incendiarygrenades"],
      attackerPos: { x: 10, y: 12 },
      targetPos: { x: 18, y: 12 },
    });
    const nextFumble = structuredClone(prevFumble);
    nextFumble.units.s1.markers.blood = 1;
    nextFumble.combatLog = [
      makeCombatLog({
        id: "c_fumble_self",
        weaponOrSpellLabel: "Incendiary Grenades",
        actionOutcome: "FUMBLE",
        targets: [
          {
            unitId: "s1",
            code: "ATK",
            name: "Attacker",
            outcome: "MINOR_HIT",
            outcomeLabel: "Minor Hit",
            bloodPlaced: 1,
          },
        ],
      }),
    ];
    const fumbleSpecs = translateMatchStateTransitionToFx({
      prev: prevFumble,
      next: nextFumble,
      ruleset: v1_0Ruleset,
    });
    const fumbleLob = fumbleSpecs.find((s) => s.kind === "lobbed_blast");
    assert.ok(
      fumbleLob && fumbleLob.kind === "lobbed_blast",
      "Non-BLAST Incendiary Grenades should route through lobbed_blast"
    );
    assert.deepEqual(fumbleLob.from, { x: 10, y: 12, z: 0 });
    assert.deepEqual(
      fumbleLob.aimPoint,
      { x: 10, y: 12, z: 0 },
      "FUMBLE must force aimPoint = attackerPos (dist = 0)"
    );
    assert.deepEqual(
      fumbleLob.landedPoint,
      { x: 10, y: 12, z: 0 },
      "FUMBLE must force landedPoint = attackerPos (dist = 0)"
    );
    assert.ok(
      fumbleLob.blastRadiusInches < 1.2,
      `Expected compact single-target detonation radius for Incendiary Grenades, got ${fumbleLob.blastRadiusInches}`
    );
    assert.ok(
      fumbleSpecs.some(
        (s) =>
          s.kind === "floating_callout" &&
          s.tone === "fumble" &&
          s.label === "⚠ FUMBLE"
      ),
      "FUMBLE must emit ⚠ FUMBLE setback callout"
    );

    const fumbleAnim: ActiveCanvasAnimation = {
      ...fumbleLob,
      id: 201,
      startMs: 0,
      durationMs: getDefaultSpecDurationMs(fumbleLob),
      decalDurationMs: getDefaultSpecDecalDurationMs(fumbleLob),
    };
    const fumbleHarness = createRecordingCanvasHarness();
    for (const sampleMs of [0, 140, 280, 520, 620, 900, 1300]) {
      drawGroundDecalAnimations(fumbleHarness.rc, fumbleHarness.ctx, [fumbleAnim], sampleMs);
      drawOverUnitFxAnimations(fumbleHarness.rc, fumbleHarness.ctx, [fumbleAnim], sampleMs);
    }
    assert.ok(fumbleHarness.ellipseCalls > 0, "Expected ground shadow ellipse during FUMBLE pop");
    assert.ok(
      fumbleHarness.coords.every((n) => Number.isFinite(n)),
      "dist=0 FUMBLE vertical pop-and-drop must emit zero NaN coordinates"
    );

    // 2d. Non-BLAST flask grenades vs solid thrown weapons (Warcross / Jaws of Iron) + Corruption Belcher guard
    const runSingle = (eqId: string, label?: string) => {
      const p = makeCombatState({ attackerEquip: [eqId] });
      const n = structuredClone(p);
      n.combatLog = [
        makeCombatLog({
          id: `c_${eqId}`,
          weaponOrSpellLabel: label ?? v1_0Ruleset.catalog.equipment[eqId]?.name ?? eqId,
          actionOutcome: "SUCCESS",
        }),
      ];
      return translateMatchStateTransitionToFx({
        prev: p,
        next: n,
        ruleset: v1_0Ruleset,
      });
    };

    const molotovLob = runSingle("eq_molotovcocktail").find((s) => s.kind === "lobbed_blast");
    assert.ok(molotovLob && molotovLob.kind === "lobbed_blast");
    assert.equal(molotovLob.element, "fire");
    assert.ok(molotovLob.blastRadiusInches < 1.2);

    const warcrossTracer = runSingle("eq_warcross").find((s) => s.kind === "ballistic_tracer");
    assert.ok(
      warcrossTracer && warcrossTracer.kind === "ballistic_tracer",
      "Solid thrown Warcross (no BLAST, no FUMBLE) must stay on ballistic_tracer"
    );
    assert.equal(warcrossTracer.element, "sacred");

    const belcherCone = runSingle("eq_corruptionbelcher").find((s) => s.kind === "stream_cone");
    assert.ok(
      belcherCone && belcherCone.kind === "stream_cone",
      "Corruption Belcher (FLAMETHROWER + GAS, no FIRE) must route to stream_cone"
    );
    assert.equal(
      belcherCone.element,
      "gas",
      "Corruption Belcher must resolve to 'gas' (not 'fire')"
    );
  });

  it("3. combatDeliveryFx maps all v1.1 elemental & accent profiles accurately and renders all 7 elements + accents strictly via GRIMDARK_FX_THEME", () => {
    const inspectDelivery = (opts: {
      eqId?: string;
      kind?: CombatLogEntry["kind"];
      label: string;
      actionKey?: string;
      actionOutcome?: CombatLogEntry["actionOutcome"];
      boundAmmo?: Record<string, string>;
      notes?: string[];
      usedBloodbath?: boolean;
    }) => {
      const prev = makeCombatState({
        attackerEquip: opts.eqId ? [opts.eqId] : [],
        attackerBoundAmmo: opts.boundAmmo,
        targetPos: opts.kind === "fight" ? { x: 9.2, y: 10 } : { x: 18, y: 10 },
      });
      const next = structuredClone(prev);
      if (opts.actionKey) {
        next.actionLog = [
          {
            type: "declare_attack",
            side: "south",
            unitId: "s1",
            actionKey: opts.actionKey,
            targetUnitId: "n1",
          },
        ];
      }
      next.combatLog = [
        makeCombatLog({
          id: `c_${opts.label}`,
          kind: opts.kind ?? "shoot",
          weaponOrSpellLabel: opts.label,
          actionOutcome: opts.actionOutcome ?? "SUCCESS",
          targets: [
            {
              unitId: "n1",
              code: "TGT",
              name: "Target",
              outcome: "MINOR_HIT",
              outcomeLabel: "Minor Hit",
              bloodPlaced: 1,
              notes: opts.notes,
              usedBloodbath: opts.usedBloodbath,
            },
          ],
        }),
      ];
      return translateMatchStateTransitionToFx({
        prev,
        next,
        ruleset: v1_0Ruleset,
      });
    };

    // 3-Sin Burning Inferno -> fire + armourPiercing
    const infernoSpecs = inspectDelivery({
      kind: "spell",
      actionKey: "spell:up_goetic_burninginferno:3",
      label: "Burning Inferno (3 Sin)",
    });
    const infernoBlast = infernoSpecs.find((s) => s.kind === "lobbed_blast");
    assert.ok(infernoBlast && infernoBlast.kind === "lobbed_blast");
    assert.equal(infernoBlast.element, "fire");
    assert.equal(infernoBlast.accents?.armourPiercing, true);

    // Gas Grenades & Serpent Assault Gun -> gas
    const gasGrenade = inspectDelivery({
      eqId: "eq_gasgrenades",
      label: "Gas Grenades",
    }).find((s) => s.kind === "lobbed_blast");
    assert.ok(gasGrenade && gasGrenade.kind === "lobbed_blast");
    assert.equal(gasGrenade.element, "gas");

    const serpentGun = inspectDelivery({
      eqId: "eq_serpentassaultgun",
      label: "Serpent Assault Gun",
    }).find((s) => s.kind === "ballistic_tracer");
    assert.ok(serpentGun && serpentGun.kind === "ballistic_tracer");
    assert.equal(serpentGun.element, "gas");
    assert.equal(serpentGun.accents?.heavyCaliber, true);

    // Parasite Grenades & Putrid Shotgun -> blight (+ buckshotSpread on Putrid Shotgun)
    const parasite = inspectDelivery({
      eqId: "eq_parasitegrenades",
      label: "Parasite Grenades",
    }).find((s) => s.kind === "lobbed_blast");
    assert.ok(parasite && parasite.kind === "lobbed_blast");
    assert.equal(parasite.element, "blight");

    const putridShotgun = inspectDelivery({
      eqId: "eq_putridshotgun",
      label: "Putrid Shotgun",
    }).find((s) => s.kind === "ballistic_tracer");
    assert.ok(putridShotgun && putridShotgun.kind === "ballistic_tracer");
    assert.equal(putridShotgun.element, "blight");
    assert.equal(putridShotgun.accents?.buckshotSpread, true);

    // Frag Grenades -> shrapnel
    const frag = inspectDelivery({
      eqId: "eq_grenades",
      label: "Frag Grenades",
    }).find((s) => s.kind === "lobbed_blast");
    assert.ok(frag && frag.kind === "lobbed_blast");
    assert.equal(frag.element, "shrapnel");

    // Holy Grenade -> sacred + golden shrapnel splinters
    const holy = inspectDelivery({
      eqId: "eq_holygrenade",
      label: "Holy Grenade",
    }).find((s) => s.kind === "lobbed_blast");
    assert.ok(holy && holy.kind === "lobbed_blast");
    assert.equal(holy.element, "sacred");
    assert.equal(holy.accents?.shrapnelSplinters, true);

    // Satchel Charge & M.U.R.A.D. Bombard -> kinetic concussive HE + heavyCaliber
    const satchel = inspectDelivery({
      eqId: "eq_satchelcharge",
      label: "Satchel Charge",
    }).find((s) => s.kind === "lobbed_blast");
    assert.ok(satchel && satchel.kind === "lobbed_blast");
    assert.equal(satchel.element, "kinetic");
    assert.equal(satchel.accents?.heavyCaliber, true);
    assert.equal(satchel.accents?.armourPiercing, true);

    const murad = inspectDelivery({
      eqId: "eq_muradbombard",
      label: "M.U.R.A.D. Bombard",
    }).find((s) => s.kind === "lobbed_blast");
    assert.ok(murad && murad.kind === "lobbed_blast");
    assert.equal(murad.element, "kinetic");
    assert.equal(murad.accents?.heavyCaliber, true);

    // Heavy Shotgun -> kinetic + buckshotSpread + heavyCaliber
    const heavyShotgun = inspectDelivery({
      eqId: "eq_heavyshotgun",
      label: "Heavy Shotgun",
    }).find((s) => s.kind === "ballistic_tracer");
    assert.ok(heavyShotgun && heavyShotgun.kind === "ballistic_tracer");
    assert.equal(heavyShotgun.element, "kinetic");
    assert.equal(heavyShotgun.accents?.buckshotSpread, true);
    assert.equal(heavyShotgun.accents?.heavyCaliber, true);

    // Executioner's Axe on rolled 12+ Crit -> cleaveSweep + criticalHit + heavyCaliber (non-Crit omits criticalHit)
    const axeCrit = inspectDelivery({
      eqId: "eq_executionersaxe",
      kind: "fight",
      label: "Executioner's Axe",
      actionOutcome: "CRITICAL",
    }).find((s) => s.kind === "melee_clash");
    assert.ok(axeCrit && axeCrit.kind === "melee_clash");
    assert.equal(axeCrit.accents?.cleaveSweep, true);
    assert.equal(axeCrit.accents?.criticalHit, true);
    assert.equal(axeCrit.accents?.criticalWeapon, true);
    assert.equal(axeCrit.accents?.heavyCaliber, true);

    const axeNormal = inspectDelivery({
      eqId: "eq_executionersaxe",
      kind: "fight",
      label: "Executioner's Axe",
      actionOutcome: "SUCCESS",
    }).find((s) => s.kind === "melee_clash");
    assert.ok(axeNormal && axeNormal.kind === "melee_clash");
    assert.equal(axeNormal.accents?.cleaveSweep, true);
    assert.equal(axeNormal.accents?.criticalHit, undefined);
    assert.equal(axeNormal.accents?.heavyCaliber, true);

    // Tormentor Chain -> chainTether (and NOT buckshotSpread!)
    const chain = inspectDelivery({
      eqId: "eq_tormentorchain",
      label: "Tormentor Chain",
    }).find((s) => s.kind === "ballistic_tracer");
    assert.ok(chain && chain.kind === "ballistic_tracer");
    assert.equal(chain.accents?.chainTether, true);
    assert.equal(chain.accents?.buckshotSpread, undefined);

    // Bound Tracer Bullets + Incendiary Ammo checks
    const tracerRifle = inspectDelivery({
      eqId: "eq_boltactionrifle",
      label: "Bolt Action Rifle",
      boundAmmo: { eq_boltactionrifle: "eq_tracerbullets" },
    }).find((s) => s.kind === "ballistic_tracer");
    assert.ok(tracerRifle && tracerRifle.kind === "ballistic_tracer");
    assert.equal(tracerRifle.accents?.tracerGlow, true);

    const fireRifle = inspectDelivery({
      eqId: "eq_boltactionrifle",
      label: "Bolt Action Rifle",
      boundAmmo: { eq_boltactionrifle: "eq_incendiaryammunition" },
    }).find((s) => s.kind === "ballistic_tracer");
    assert.ok(fireRifle && fireRifle.kind === "ballistic_tracer");
    assert.equal(fireRifle.element, "fire");

    // Render all 7 elements + all stackable accents across ground_decal & over_unit_fx -> 100% GRIMDARK_FX_THEME & 0 NaN
    const allElements: readonly FxElementFilter[] = [
      "kinetic",
      "fire",
      "gas",
      "blight",
      "shrapnel",
      "occult",
      "sacred",
    ];
    const renderSpecs: CanvasAnimationSpec[] = [
      ...allElements.map(
        (el): CanvasAnimationSpec => ({
          kind: "lobbed_blast",
          phase: "full_lob_and_detonate",
          element: el,
          accents: {
            heavyCaliber: el === "kinetic",
            armourPiercing: el === "fire" || el === "occult",
            criticalHit: el === "sacred",
            criticalWeapon: el === "sacred",
            shrapnelSplinters: el === "sacred",
          },
          from: { x: 8, y: 10, z: 0 },
          aimPoint: { x: 18, y: 10, z: 0 },
          landedPoint: { x: 18, y: 10, z: 0 },
          blastRadiusInches: 3,
        })
      ),
      ...allElements.map(
        (el): CanvasAnimationSpec => ({
          kind: "ballistic_tracer",
          variant: el === "blight" ? "shotgun_fan" : "single",
          outcome: "hit",
          element: el,
          accents: {
            buckshotSpread: el === "blight",
            chainTether: el === "shrapnel",
            tracerGlow: el === "kinetic",
            armourPiercing: el === "occult",
            heavyCaliber: el === "gas",
            criticalHit: el === "sacred",
          },
          from: { x: 8, y: 14, z: 0 },
          to: { x: 20, y: 14, z: 0 },
        })
      ),
      {
        kind: "melee_clash",
        variant: "cleave_crescent",
        outcome: "hit",
        element: "kinetic",
        accents: { cleaveSweep: true, criticalHit: true, criticalWeapon: true, heavyCaliber: true },
        attackerUnitId: "s1",
        from: { x: 8, y: 18, z: 0 },
        to: { x: 9.2, y: 18, z: 0 },
      },
      {
        kind: "stream_cone",
        element: "gas",
        accents: { heavyCaliber: true },
        from: { x: 8, y: 20, z: 0 },
        to: { x: 15, y: 20, z: 0 },
      },
      {
        kind: "piercing_beam",
        element: "blight",
        accents: { armourPiercing: true },
        segments: [{ from: { x: 8, y: 22, z: 0 }, to: { x: 16, y: 22, z: 0 } }],
        piercedTargets: [{ pos: { x: 14, y: 22, z: 0 }, baseRadiusInches: 0.63 }],
      },
      {
        kind: "origin_nova",
        element: "kinetic",
        accents: { heavyCaliber: true },
        origin: { x: 12, y: 24, z: 0 },
        radiusInches: 3,
      },
      {
        kind: "occult_cast",
        element: "occult",
        accents: { armourPiercing: true, criticalHit: true },
        casterPos: { x: 8, y: 26, z: 0 },
        targetPositions: [{ x: 18, y: 26, z: 0 }],
      },
    ];

    const anims: ActiveCanvasAnimation[] = renderSpecs.map((sp, i) => ({
      ...sp,
      id: i + 1,
      startMs: 0,
      durationMs: getDefaultSpecDurationMs(sp),
      decalDurationMs: getDefaultSpecDecalDurationMs(sp),
    }));

    const harness = createRecordingCanvasHarness();
    for (const sampleMs of [160, 420, 720, 1050]) {
      drawGroundDecalAnimations(harness.rc, harness.ctx, anims, sampleMs);
      drawOverUnitFxAnimations(harness.rc, harness.ctx, anims, sampleMs);
    }

    const allowed = collectAllowedThemeColors();
    assert.ok(harness.fills.length > 0 && harness.strokes.length > 0);
    for (const c of [...harness.fills, ...harness.strokes]) {
      assert.ok(
        allowed.has(c),
        `Expected 100% GRIMDARK_FX_THEME compliance, got "${c}"`
      );
    }
    assert.ok(
      harness.coords.every((n) => Number.isFinite(n)),
      "All rendered FX coordinates must be finite (0 NaN)"
    );
  });

  it("4. static architectural guard: 0 catalog/faction/item/spell/scenario IDs in src/engine/**, 0 circular imports across src/**, and 'instant' headless Node default", () => {
    assert.equal(getFxSpeedMode(), "instant");
    assert.equal(getFxDurationMultiplier(), 0);

    // Zero catalog/faction/item/spell/scenario IDs inside src/engine/**
    const engineDir = path.resolve(process.cwd(), "src/engine");
    const forbiddenIdRe =
      /\b(?:eq_|up_|ab_|fa_|md_)[a-z0-9_]+\b|\b(?:claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|fields_of_glory|the_high_ground|great_war)\b/i;

    const walkTs = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkTs(full));
        else if (entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };

    for (const file of walkTs(engineDir)) {
      const text = fs.readFileSync(file, "utf8");
      const m = text.match(forbiddenIdRe);
      assert.equal(
        m,
        null,
        `Forbidden ruleset/catalog/scenario ID "${m?.[0]}" found in frozen src/engine file ${path.relative(process.cwd(), file)}`
      );
    }

    // Zero circular runtime imports across src/** (ignoring TypeScript `import type` statements)
    const srcDir = path.resolve(process.cwd(), "src");
    const srcFiles = walkTs(srcDir);
    const graph = new Map<string, string[]>();
    const importRe = /^\s*import(?!\s+type\b)(?:[\s\S]*?from\s+)?["'](\.[^"']+)["']/gm;

    for (const file of srcFiles) {
      const text = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let match: RegExpExecArray | null;
      while ((match = importRe.exec(text)) !== null) {
        const raw = match[1];
        const base = path.resolve(path.dirname(file), raw);
        const resolved = fs.existsSync(`${base}.ts`)
          ? `${base}.ts`
          : fs.existsSync(path.join(base, "index.ts"))
          ? path.join(base, "index.ts")
          : null;
        if (resolved) deps.push(resolved);
      }
      graph.set(file, deps);
    }

    const color = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    const stack: string[] = [];
    const cycles: string[] = [];
    const dfs = (node: string): void => {
      color.set(node, 1);
      stack.push(node);
      for (const dep of graph.get(node) ?? []) {
        const c = color.get(dep) ?? 0;
        if (c === 1) {
          const startIdx = stack.indexOf(dep);
          const cycle = [...stack.slice(startIdx), dep].map((f) =>
            path.relative(process.cwd(), f)
          );
          cycles.push(cycle.join(" -> "));
        } else if (c === 0) {
          dfs(dep);
        }
      }
      stack.pop();
      color.set(node, 2);
    };
    for (const file of srcFiles) {
      if ((color.get(file) ?? 0) === 0) dfs(file);
    }
    assert.deepEqual(cycles, [], `Circular imports detected: ${cycles.join("; ")}`);

    // Blank MatchState untouched
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.ok(new CanvasAnimationController().hasActiveAnimations() === false);
  });
});
