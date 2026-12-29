import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CanvasAnimationController,
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
  GRIMDARK_FX_THEME,
  SIDE_TOKEN_THEME,
  type ActiveCanvasAnimation,
  type CanvasRenderContext,
} from "../src/engine/canvas";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  MatchState,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  extractUnitCombatActions,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  CombatStep1FxNonceTracker,
  translateMatchStateTransitionToFx,
} from "../src/ui/tacticalFxTranslator";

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

function extractRelativeImportTargets(
  filePath: string,
  fileSet: ReadonlySet<string>
): string[] {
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
    if (fileSet.has(direct)) {
      targets.push(direct);
      continue;
    }
    const indexTs = path.resolve(baseDir, raw, "index.ts");
    if (fileSet.has(indexTs)) {
      targets.push(indexTs);
    }
  }
  return targets;
}

function makeProfile(
  overrides: Partial<UnitProfile> & { id: string; side: "south" | "north" }
): UnitProfile {
  const eqIds = overrides.equipment ?? [];
  const loadout = overrides.loadout ?? {
    equipment: eqIds.map((id) => ({
      id,
      name: v1_0Ruleset.catalog.equipment[id]?.name ?? id,
      count: 1,
    })),
    abilities: [],
    upgrades: [],
    advancements: [],
    injuries: [],
    keywords: [],
  };
  return {
    id: overrides.id,
    side: overrides.side,
    code: overrides.code ?? overrides.id.slice(0, 3).toUpperCase(),
    name: overrides.name ?? overrides.id,
    unitType: overrides.unitType ?? "trooper",
    base: overrides.base ?? { kind: "round", mm: 32 },
    silhouetteHeight: overrides.silhouetteHeight ?? 1.5,
    move: overrides.move ?? 6,
    fly: overrides.fly ?? false,
    auras: overrides.auras ?? [],
    keywords: overrides.keywords ?? [],
    stats: overrides.stats ?? {
      rangedDice: overrides.rangedDice ?? 0,
      meleeDice: overrides.meleeDice ?? 0,
      armour: overrides.armour ?? 0,
    },
    rangedDice: overrides.rangedDice ?? 0,
    meleeDice: overrides.meleeDice ?? 0,
    armour: overrides.armour ?? 0,
    loadout,
    ...overrides,
  };
}

function makeUnitState(overrides?: Partial<UnitState>): UnitState {
  return {
    x: overrides?.x ?? 10,
    y: overrides?.y ?? 10,
    z: overrides?.z ?? 0,
    rot: overrides?.rot ?? 0,
    markers: { ...(overrides?.markers ?? {}) },
    flags: [...(overrides?.flags ?? [])],
  };
}

function makeSyntheticState(): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  st.rosters.south.profiles = [
    makeProfile({
      id: "s1",
      side: "south",
      code: "S1",
      name: "South Rifleman",
      equipment: ["eq_boltactionrifle", "eq_trenchclub"],
    }),
    makeProfile({
      id: "s2",
      side: "south",
      code: "S2",
      name: "South Demon Ally",
      keywords: ["DEMONIC"],
    }),
  ];
  st.rosters.north.profiles = [
    makeProfile({
      id: "n1",
      side: "north",
      code: "N1",
      name: "North Guard",
      equipment: ["eq_boltactionrifle"],
    }),
    makeProfile({
      id: "n2",
      side: "north",
      code: "N2",
      name: "North Trooper",
      equipment: ["eq_boltactionrifle"],
    }),
  ];
  st.units = {
    s1: makeUnitState({ x: 10, y: 10, z: 0 }),
    s2: makeUnitState({ x: 6, y: 10, z: 0, markers: { sin: 3 } }),
    n1: makeUnitState({ x: 18, y: 10, z: 0 }),
    n2: makeUnitState({ x: 20, y: 10, z: 0 }),
  };
  return st;
}

function makeCombatLog(overrides: Partial<CombatLogEntry>): CombatLogEntry {
  return {
    id: overrides.id ?? "cbt_test_1",
    timestamp: 1000,
    turn: 1,
    kind: overrides.kind ?? "shoot",
    attackerId: overrides.attackerId ?? "s1",
    attackerLabel: overrides.attackerLabel ?? "[S1] South Rifleman",
    weaponOrSpellLabel: overrides.weaponOrSpellLabel ?? "Bolt Action Rifle",
    targetLabel: overrides.targetLabel ?? "[N1] North Guard",
    actionOutcome: overrides.actionOutcome ?? "SUCCESS",
    targets: overrides.targets ?? [
      {
        unitId: "n1",
        code: "N1",
        name: "North Guard",
        outcome: "MINOR_HIT",
        outcomeLabel: "Minor Hit",
        bloodPlaced: 1,
        notes: [],
      },
    ],
    ...overrides,
  };
}

function createRecordingCanvasHarness() {
  const fills: string[] = [];
  const strokes: string[] = [];
  const texts: string[] = [];
  let curFill = "";
  let curStroke = "";
  const noop = (): void => {};
  const ctx = {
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
    fillText: (text: string) => {
      texts.push(String(text));
    },
  } as unknown as CanvasRenderingContext2D;

  const rc = {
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

  return { ctx, rc, fills, strokes, texts };
}

describe("Milestone M7F.2a — Attack Delivery Primitives (8–15), delayMs Sync, & Step-1 Nonce Choreography", () => {
  it("1. delayMs scheduling scales by durationMultiplier, holds pre-impact poses & OoA silhouette before startMs, interpolates during [startMs, endMs), and snaps cleanly", () => {
    let clockMs = 1000;
    let nextRafId = 1;
    const rafCbs = new Map<number, (ts: number) => void>();

    const ctrl = new CanvasAnimationController({
      now: () => clockMs,
      getDurationMultiplier: () => 1.0,
      requestFrame: (cb) => {
        const id = nextRafId++;
        rafCbs.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        rafCbs.delete(id);
      },
    });

    // Enqueue delayed forced_skid_yank, airborne_arc, down_shudder, and ooa_decal (delayMs: 120)
    const added = ctrl.enqueueAnimations(
      [
        {
          kind: "forced_skid_yank",
          unitId: "n1",
          mode: "push",
          from: { x: 18, y: 10, z: 0 },
          to: { x: 22, y: 10, z: 0 },
          durationMs: 220,
          delayMs: 120,
        },
        {
          kind: "airborne_arc",
          unitId: "n2",
          from: { x: 20, y: 10, z: 3 },
          to: { x: 22, y: 10, z: 0 },
          heavyLanding: true,
          durationMs: 260,
          delayMs: 120,
        },
        {
          kind: "posture_presence",
          variant: "down_shudder",
          unitId: "s2",
          worldPos: { x: 6, y: 10, z: 0 },
          durationMs: 240,
          delayMs: 120,
        },
        {
          kind: "posture_presence",
          variant: "ooa_decal",
          worldPos: { x: 18, y: 14, z: 0 },
          side: "north",
          unitCode: "N1",
          durationMs: 400,
          delayMs: 120,
        },
      ],
      clockMs
    );
    assert.equal(added, 4);
    assert.equal(ctrl.isRafActive(), true);

    const snap = ctrl.getActiveAnimationsSnapshot(clockMs);
    assert.equal(snap[0].startMs, 1120);
    assert.equal(snap[0].endMs, 1340);

    // Pre-impact hold at nowMs = 1060 (< startMs 1120):
    // forced_skid_yank & airborne_arc MUST hold exact fromPose (t = 0)
    const n1Pre = ctrl.getVisualUnitPose("n1", { x: 22, y: 10, z: 0 }, 1060);
    assert.deepEqual({ x: n1Pre.x, y: n1Pre.y, z: n1Pre.z }, { x: 18, y: 10, z: 0 });
    const n2Pre = ctrl.getVisualUnitPose("n2", { x: 22, y: 10, z: 0 }, 1060);
    assert.deepEqual({ x: n2Pre.x, y: n2Pre.y, z: n2Pre.z }, { x: 20, y: 10, z: 3 });
    assert.equal(n2Pre.liftPx, 0);
    // down_shudder holds offsetPxX === 0 before startMs
    const s2Pre = ctrl.getVisualUnitPose("s2", { x: 6, y: 10, z: 0 }, 1060);
    assert.equal(s2Pre.offsetPxX, 0);

    // Pre-impact ooa_decal renders side-palette token silhouette in over_unit_fx before startMs (no skull yet)
    const preHarness = createRecordingCanvasHarness();
    drawGroundDecalAnimations(preHarness.rc, preHarness.ctx, snap, 1060);
    assert.equal(preHarness.texts.includes("☠"), false);
    drawOverUnitFxAnimations(preHarness.rc, preHarness.ctx, snap, 1060);
    assert.ok(
      preHarness.fills.includes(SIDE_TOKEN_THEME.north.baseGradOuter),
      "Expected delayed ooa_decal to draw pre-impact north side token silhouette before startMs"
    );
    assert.ok(preHarness.texts.includes("N1"));

    // Mid-flight at nowMs = 1230 (between startMs 1120 and endMs):
    const n1Mid = ctrl.getVisualUnitPose("n1", { x: 22, y: 10, z: 0 }, 1230);
    assert.ok(n1Mid.x > 18 && n1Mid.x < 22, `Expected n1 mid-push x in (18,22), got ${n1Mid.x}`);
    const n2Mid = ctrl.getVisualUnitPose("n2", { x: 22, y: 10, z: 0 }, 1230);
    assert.ok(n2Mid.liftPx > 10, `Expected n2 positive parabolic lift mid-arc, got ${n2Mid.liftPx}`);
    const s2Mid = ctrl.getVisualUnitPose("s2", { x: 6, y: 10, z: 0 }, 1150);
    assert.notEqual(s2Mid.offsetPxX, 0, "Expected down_shudder to shudder after startMs");

    // Post-impact ooa_decal at nowMs = 1200 transitions into indoor-safe over_unit_fx skull + ash/blood ground decal
    const postHarness = createRecordingCanvasHarness();
    drawGroundDecalAnimations(postHarness.rc, postHarness.ctx, snap, 1200);
    drawOverUnitFxAnimations(postHarness.rc, postHarness.ctx, snap, 1200);
    assert.ok(postHarness.texts.includes("☠"));
    assert.ok(postHarness.strokes.includes(GRIMDARK_FX_THEME.darkCrimsonSplatter.primary));

    // Settle after endMs (1600): all expired, rAF stops
    clockMs = 1600;
    const tick = Array.from(rafCbs.values())[0];
    assert.ok(tick);
    rafCbs.clear();
    tick(clockMs);
    assert.equal(ctrl.hasActiveAnimations(), false);
    assert.equal(ctrl.isRafActive(), false);

    // 2x scaling halves both delayMs and durationMs
    ctrl.setDurationMultiplierGetter(() => 0.5);
    clockMs = 2000;
    ctrl.enqueueAnimations(
      [
        {
          kind: "forced_skid_yank",
          unitId: "n1",
          mode: "push",
          from: { x: 18, y: 10, z: 0 },
          to: { x: 21, y: 10, z: 0 },
          durationMs: 200,
          delayMs: 120,
        },
        {
          kind: "posture_presence",
          variant: "down_shudder",
          unitId: "s2",
          worldPos: { x: 6, y: 10, z: 0 },
          durationMs: 240,
          delayMs: 120,
        },
      ],
      clockMs
    );
    const scaledSnap = ctrl.getActiveAnimationsSnapshot(clockMs);
    assert.equal(scaledSnap[0].startMs, 2060);
    assert.equal(scaledSnap[0].durationMs, 100);
    assert.equal(scaledSnap[0].endMs, 2160);

    // snapInFlightUnitMotions immediately snaps delayed forced_skid_yank AND zeroes pending delayMs on down_shudder
    const snapped = ctrl.snapInFlightUnitMotions(2010);
    assert.equal(snapped, 2);
    const n1Snapped = ctrl.getVisualUnitPose("n1", { x: 21, y: 10, z: 0 }, 2010);
    assert.equal(n1Snapped.x, 21);
    const afterSnap = ctrl.getActiveAnimationsSnapshot(2010);
    assert.equal(afterSnap.length, 1);
    assert.equal(afterSnap[0].startMs, 2010);
    assert.equal(afterSnap[0].delayMs, 0);

    // Instant mode (multiplier === 0): 0 animations enqueued, 0 rAF
    ctrl.clearAllAnimations();
    ctrl.setDurationMultiplierGetter(() => 0);
    assert.equal(
      ctrl.enqueueAnimations(
        [
          {
            kind: "ballistic_tracer",
            variant: "single",
            outcome: "hit",
            from: { x: 10, y: 10, z: 0 },
            to: { x: 18, y: 10, z: 0 },
            delayMs: 80,
          },
        ],
        3000
      ),
      0
    );
    assert.equal(ctrl.isRafActive(), false);
  });

  it("2. Step-1 combat nonce dedup emits delivery FX once on Step-1 pause and 0 duplicate delivery FX on EngineStore.commitExternalCombatResult while target outcomes fire at delayMs = 0", () => {
    const store = new EngineStore(v1_0Ruleset);
    const base = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
    base.rosters.south.profiles = [
      makeProfile({
        id: "s1",
        side: "south",
        code: "S1",
        name: "South Rifleman",
        equipment: ["eq_boltactionrifle"],
      }),
    ];
    base.rosters.north.profiles = [
      makeProfile({
        id: "n1",
        side: "north",
        code: "N1",
        name: "North Guard",
      }),
    ];
    // Give target n1 1 Blessing so Step 1 pauses on Step 2 `combat_pre_injury`
    base.units = {
      s1: makeUnitState({ x: 10, y: 10, z: 0 }),
      n1: makeUnitState({ x: 18, y: 10, z: 0, markers: { blessing: 1 } }),
    };
    store.replaceMatchState(base, { commit: false });

    const tracker = new CombatStep1FxNonceTracker();
    const prevStep1 = structuredClone(store.getState());
    const rifleAction = extractUnitCombatActions(
      prevStep1,
      v1_0Ruleset,
      "s1",
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_boltactionrifle");
    assert.ok(rifleAction, "Expected Bolt Action Rifle action on s1");

    const step1Res = startMultiStepCombatSubAttack({
      state: prevStep1,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      action: rifleAction,
      targetUnitId: "n1",
      manualActionDice: [5, 5],
    });
    assert.equal(step1Res.ok, true);
    assert.equal(step1Res.stage, "combat_pre_injury");

    store.commitExternalCombatResult(step1Res.state, {
      attackerId: "s1",
      actionMode: "shoot",
    });
    const afterStep1 = structuredClone(store.getState());

    // Step 1 transition -> emits ballistic_tracer ONCE and records consumedStep1FxNonce
    const step1Fx = translateMatchStateTransitionToFx({
      prev: prevStep1,
      next: afterStep1,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    const step1Tracers = step1Fx.filter((s) => s.kind === "ballistic_tracer");
    assert.equal(step1Tracers.length, 1);
    assert.ok(
      tracker.getConsumedStep1FxNonce() !== null,
      "Expected consumedStep1FxNonce stamped after Step-1 pause"
    );

    // Resolve Step 2 (`combat_pre_injury`) with lethal Injury Roll [6, 6] -> OoA!
    const step2Res = resolveMultiStepCombatPreInjury({
      state: afterStep1,
      ruleset: v1_0Ruleset,
      manualInjuryDice: [6, 6],
    });
    assert.equal(step2Res.ok, true);
    assert.equal(step2Res.stage, "done");

    store.commitExternalCombatResult(step2Res.state, {
      attackerId: "s1",
      actionMode: "shoot",
      unitDeltas: step2Res.committedPlan?.unitDeltas ?? [],
      combatLogEntry: step2Res.committedLogEntry ?? null,
    });
    const afterStep2 = structuredClone(store.getState());

    // Step 2 final commit -> 0 duplicate ballistic_tracer; target OoA decal fires at delayMs = 0!
    const step2Fx = translateMatchStateTransitionToFx({
      prev: afterStep1,
      next: afterStep2,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    assert.equal(
      step2Fx.filter((s) => s.kind === "ballistic_tracer").length,
      0,
      "Step-2 commit MUST NOT replay Step-1 ballistic_tracer delivery FX"
    );
    const ooa = step2Fx.find(
      (s) => s.kind === "posture_presence" && s.variant === "ooa_decal"
    );
    assert.ok(ooa && ooa.kind === "posture_presence" && ooa.variant === "ooa_decal");
    assert.equal(ooa.delayMs ?? 0, 0, "Post-Step-1 target outcome must emit at delayMs = 0");
    assert.equal(tracker.getConsumedStep1FxNonce(), null, "Session nonce clears after final commit");

    // Fast-path 1-click kill (no Step-2 pause): emits tracer at delayMs = 0 AND delays ooa_decal by arrivalMs
    const fastPrev = structuredClone(base);
    fastPrev.units.n1.markers = {};
    const fastRes = startMultiStepCombatSubAttack({
      state: fastPrev,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      action: rifleAction,
      targetUnitId: "n1",
      manualActionDice: [5, 5],
      manualInjuryDice: [6, 6],
      autoDrainSteps: true,
    });
    assert.equal(fastRes.stage, "done");
    const fastFx = translateMatchStateTransitionToFx({
      prev: fastPrev,
      next: fastRes.state,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    const fastTracer = fastFx.find((s) => s.kind === "ballistic_tracer");
    const fastOoa = fastFx.find(
      (s) => s.kind === "posture_presence" && s.variant === "ooa_decal"
    );
    assert.ok(fastTracer && fastOoa && fastOoa.kind === "posture_presence" && fastOoa.variant === "ooa_decal");
    assert.equal(fastTracer.delayMs ?? 0, 0);
    assert.ok(
      (fastOoa.delayMs ?? 0) >= 90 && (fastOoa.delayMs ?? 0) <= 150,
      `Expected fast-path ranged kill ooa_decal delayed 90–150ms, got ${fastOoa.delayMs}`
    );
    assert.equal(fastOoa.side, "north");
  });

  it("3. combat_scatter two-stage choreography splits outbound_to_aim (Stage A) -> scatter_hop_and_detonate + Echoing Blast ripple (Stage B) -> 0 duplicate detonation on Step 2 commit, while single-commit Bot scatter emits full_lob_and_detonate", () => {
    const tracker = new CombatStep1FxNonceTracker();
    const prev = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
    prev.rosters.south.profiles = [
      makeProfile({
        id: "s1",
        side: "south",
        code: "BUL",
        name: "Brazen Bull",
        base: { kind: "round", mm: 60 },
        equipment: ["eq_muradbombard"],
      }),
    ];
    prev.rosters.north.profiles = [
      makeProfile({ id: "n1", side: "north", code: "N1", name: "North Guard" }),
      makeProfile({ id: "n2", side: "north", code: "N2", name: "North Trooper" }),
    ];
    // Place n1 at (18, 10) and n2 near scatter landing with 1 Blessing so Stage B pauses on Step 2!
    prev.units = {
      s1: makeUnitState({ x: 8, y: 10, z: 0 }),
      n1: makeUnitState({ x: 18, y: 10, z: 0, markers: { blessing: 1 } }),
      n2: makeUnitState({ x: 18, y: 14, z: 0, markers: { blessing: 1 } }),
    };

    const muradAction = extractUnitCombatActions(prev, v1_0Ruleset, "s1", {
      ignoreActivationLocks: true,
    }).find((a) => a.isMuradBombard);
    assert.ok(muradAction, "Expected M.U.R.A.D. Bombard action on Brazen Bull");

    // Stage A: Roll 4 (miss by 3 -> scatters 3" -> pauses on combat_scatter)
    const stageARes = startMultiStepCombatSubAttack({
      state: prev,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      action: muradAction,
      targetUnitId: "n1",
      manualActionDice: [2, 2],
    });
    assert.equal(stageARes.ok, true);
    assert.equal(stageARes.stage, "combat_scatter");

    const stageAFx = translateMatchStateTransitionToFx({
      prev,
      next: stageARes.state,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    const outbound = stageAFx.find((s) => s.kind === "lobbed_blast");
    assert.ok(outbound && outbound.kind === "lobbed_blast");
    assert.equal(outbound.phase, "outbound_to_aim");
    assert.deepEqual(outbound.from, { x: 8, y: 10, z: 0 });
    assert.deepEqual(outbound.aimPoint, { x: 18, y: 10, z: 0 });
    assert.ok(tracker.getScatterOutboundNonce() !== null);
    assert.equal(tracker.getConsumedStep1FxNonce(), null);

    // Stage B: Opponent picks 0° North (lands at (18, 13), splashing n2 at (18, 14) or direct-hitting)
    const stageBRes = resolveMultiStepCombatScatter({
      state: stageARes.state,
      ruleset: v1_0Ruleset,
      mode: "point",
      angleDeg: 0,
    });
    assert.equal(stageBRes.ok, true);

    const stageBFx = translateMatchStateTransitionToFx({
      prev: stageARes.state,
      next: stageBRes.state,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    const hopBlast = stageBFx.find((s) => s.kind === "lobbed_blast");
    assert.ok(hopBlast && hopBlast.kind === "lobbed_blast");
    assert.equal(hopBlast.phase, "scatter_hop_and_detonate");
    assert.deepEqual(hopBlast.aimPoint, { x: 18, y: 10, z: 0 });
    assert.ok(hopBlast.landedPoint && Math.abs(hopBlast.landedPoint.y - 13) <= 0.15);
    assert.ok(
      typeof hopBlast.secondaryRippleRadiusInches === "number" &&
        hopBlast.secondaryRippleRadiusInches > hopBlast.blastRadiusInches,
      "Expected M.U.R.A.D. Bombard Echoing Blast secondaryRippleRadiusInches > blastRadiusInches"
    );

    // If Stage B paused on combat_pre_injury, resolving Step 2 must NOT detonate a second time!
    if (stageBRes.stage === "combat_pre_injury") {
      assert.ok(tracker.getConsumedStep1FxNonce() !== null);
      const step2Res = resolveMultiStepCombatPreInjury({
        state: stageBRes.state,
        ruleset: v1_0Ruleset,
        manualInjuryDice: [4, 4],
      });
      const step2Fx = translateMatchStateTransitionToFx({
        prev: stageBRes.state,
        next: step2Res.state,
        ruleset: v1_0Ruleset,
        combatFxTracker: tracker,
      });
      assert.equal(
        step2Fx.filter((s) => s.kind === "lobbed_blast").length,
        0,
        "Step 2 commit after scatter Stage B MUST NOT detonate a second time"
      );
    }

    // Single-commit Bot / auto-drain scatter -> emits full_lob_and_detonate in one shot!
    const botPrev = structuredClone(prev);
    botPrev.units.n1.markers = {};
    botPrev.units.n2.markers = {};
    const botRes = startMultiStepCombatSubAttack({
      state: botPrev,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      action: muradAction,
      targetUnitId: "n1",
      manualActionDice: [2, 2],
      autoDrainSteps: true,
    });
    assert.equal(botRes.stage, "done");
    const botFx = translateMatchStateTransitionToFx({
      prev: botPrev,
      next: botRes.state,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    const fullLob = botFx.find((s) => s.kind === "lobbed_blast");
    assert.ok(fullLob && fullLob.kind === "lobbed_blast");
    assert.equal(fullLob.phase, "full_lob_and_detonate");
    assert.ok(fullLob.secondaryRippleRadiusInches);

    // Reset hygiene: tracker.clear() wipes any pending nonces cleanly
    tracker.recordStep1DeliveryConsumed("nonce_x", "rx_x");
    tracker.clear();
    assert.equal(tracker.getConsumedStep1FxNonce(), null);
    assert.equal(tracker.getScatterOutboundNonce(), null);
  });

  it("4. translator & renderer cover all 8 attack delivery primitives (8–15) plus direct Supply Cache scenarioMarker fallback strictly via GRIMDARK_FX_THEME", () => {
    const renderedAnims: ActiveCanvasAnimation[] = [];
    let nextAnimId = 1;
    const pushAll = (specs: ReturnType<typeof translateMatchStateTransitionToFx>) => {
      for (const s of specs) {
        renderedAnims.push({
          ...s,
          id: nextAnimId++,
          startMs: 0,
          durationMs: 260,
          delayMs: 0,
          endMs: 260,
        });
      }
    };

    // Primitive 8: Ballistic Tracer — single (hit & miss), automatic_burst, shotgun_fan
    {
      const prev = makeSyntheticState();
      const singleHit = structuredClone(prev);
      singleHit.combatLog = [
        makeCombatLog({
          id: "c_p8_hit",
          weaponOrSpellLabel: "Bolt Action Rifle",
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxHit = translateMatchStateTransitionToFx({
        prev,
        next: singleHit,
        ruleset: v1_0Ruleset,
      });
      const tHit = fxHit.find((s) => s.kind === "ballistic_tracer");
      assert.ok(tHit && tHit.kind === "ballistic_tracer");
      assert.equal(tHit.variant, "single");
      assert.equal(tHit.outcome, "hit");
      pushAll(fxHit);

      const singleMiss = structuredClone(prev);
      singleMiss.combatLog = [
        makeCombatLog({
          id: "c_p8_miss",
          weaponOrSpellLabel: "Bolt Action Rifle",
          actionOutcome: "FAIL",
          targets: [],
          targetLabel: "[N1] North Guard",
        }),
      ];
      const fxMiss = translateMatchStateTransitionToFx({
        prev,
        next: singleMiss,
        ruleset: v1_0Ruleset,
      });
      const tMiss = fxMiss.find((s) => s.kind === "ballistic_tracer");
      assert.ok(tMiss && tMiss.kind === "ballistic_tracer");
      assert.equal(tMiss.variant, "single");
      assert.equal(tMiss.outcome, "miss");
      pushAll(fxMiss);

      const autoNext = structuredClone(prev);
      autoNext.combatLog = [
        makeCombatLog({
          id: "c_p8_auto",
          weaponOrSpellLabel: "Submachine Gun",
          subAttackTotal: 2,
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxAuto = translateMatchStateTransitionToFx({
        prev,
        next: autoNext,
        ruleset: v1_0Ruleset,
      });
      const tAuto = fxAuto.find((s) => s.kind === "ballistic_tracer");
      assert.ok(tAuto && tAuto.kind === "ballistic_tracer");
      assert.equal(tAuto.variant, "automatic_burst");
      pushAll(fxAuto);

      const shotNext = structuredClone(prev);
      shotNext.combatLog = [
        makeCombatLog({
          id: "c_p8_shot",
          weaponOrSpellLabel: "Trench Shotgun",
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxShot = translateMatchStateTransitionToFx({
        prev,
        next: shotNext,
        ruleset: v1_0Ruleset,
      });
      const tShot = fxShot.find((s) => s.kind === "ballistic_tracer");
      assert.ok(tShot && tShot.kind === "ballistic_tracer");
      assert.equal(tShot.variant, "shotgun_fan");
      pushAll(fxShot);
    }

    // Primitive 9: FLAMETHROWER (fire) & GAS Stream Cone
    {
      const prev = makeSyntheticState();
      const flameNext = structuredClone(prev);
      flameNext.combatLog = [
        makeCombatLog({
          id: "c_p9_fire",
          weaponOrSpellLabel: "Heavy Flamethrower",
          actionOutcome: "AUTO_SUCCESS",
        }),
      ];
      const fxFire = translateMatchStateTransitionToFx({
        prev,
        next: flameNext,
        ruleset: v1_0Ruleset,
      });
      const sFire = fxFire.find((s) => s.kind === "stream_cone");
      assert.ok(sFire && sFire.kind === "stream_cone");
      assert.equal(sFire.element, "fire");
      pushAll(fxFire);

      const gasNext = structuredClone(prev);
      gasNext.combatLog = [
        makeCombatLog({
          id: "c_p9_gas",
          weaponOrSpellLabel: "Putrid Gas Belcher",
          actionOutcome: "AUTO_SUCCESS",
        }),
      ];
      const fxGas = translateMatchStateTransitionToFx({
        prev,
        next: gasNext,
        ruleset: v1_0Ruleset,
      });
      const sGas = fxGas.find((s) => s.kind === "stream_cone");
      assert.ok(sGas && sGas.kind === "stream_cone");
      assert.equal(sGas.element, "gas");
      pushAll(fxGas);
    }

    // Primitive 10: Vomitus 8" 1mm Piercing Beam + chain-hop
    {
      const prev = makeSyntheticState();
      const vomNext = structuredClone(prev);
      vomNext.combatLog = [
        makeCombatLog({
          id: "c_p10_vom",
          weaponOrSpellLabel: "Vomitus",
          actionOutcome: "AUTO_SUCCESS",
          targets: [
            {
              unitId: "n1",
              code: "N1",
              name: "North Guard",
              outcome: "MINOR_HIT",
              outcomeLabel: "Minor Hit",
              bloodPlaced: 1,
              notes: [],
            },
            {
              unitId: "n2",
              code: "N2",
              name: "North Trooper",
              outcome: "MINOR_HIT",
              outcomeLabel: "Minor Hit",
              bloodPlaced: 1,
              notes: [],
            },
          ],
        }),
      ];
      const fxVom = translateMatchStateTransitionToFx({
        prev,
        next: vomNext,
        ruleset: v1_0Ruleset,
      });
      const beam = fxVom.find((s) => s.kind === "piercing_beam");
      assert.ok(beam && beam.kind === "piercing_beam");
      assert.equal(beam.tone, "blight");
      assert.equal(beam.piercedTargets.length, 2);
      assert.equal(beam.segments.length, 1);
      pushAll(fxVom);
    }

    // Primitive 11: Lobbed BLAST (Infernal Bomb fire + shrapnel)
    {
      const prev = makeSyntheticState();
      const bombNext = structuredClone(prev);
      bombNext.combatLog = [
        makeCombatLog({
          id: "c_p11_bomb",
          weaponOrSpellLabel: "Infernal Bomb",
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxBomb = translateMatchStateTransitionToFx({
        prev,
        next: bombNext,
        ruleset: v1_0Ruleset,
      });
      const blast = fxBomb.find((s) => s.kind === "lobbed_blast");
      assert.ok(blast && blast.kind === "lobbed_blast");
      assert.equal(blast.element, "fire");
      assert.equal(blast.blastRadiusInches, 3);
      pushAll(fxBomb);
    }

    // Primitive 12: 360° Origin Nova (Gas Censer, Day of His Wrath, Crown of Hellfire, Broken Crown, Oppressive Brilliance)
    {
      const prev = makeSyntheticState();
      const censerNext = structuredClone(prev);
      censerNext.combatLog = [
        makeCombatLog({
          id: "c_p12_censer",
          weaponOrSpellLabel: "Gas Censer",
          actionOutcome: "NO_ROLL",
        }),
      ];
      const fxCenser = translateMatchStateTransitionToFx({
        prev,
        next: censerNext,
        ruleset: v1_0Ruleset,
      });
      const novaGas = fxCenser.find((s) => s.kind === "origin_nova");
      assert.ok(novaGas && novaGas.kind === "origin_nova");
      assert.equal(novaGas.element, "gas");
      assert.equal(novaGas.radiusInches, 6);
      pushAll(fxCenser);

      const wrathNext = structuredClone(prev);
      wrathNext.actionLog = [
        { type: "unit_special_action", side: "south", unitId: "s1", actionId: "day_of_his_wrath", targetUnitId: "n1" },
      ];
      const fxWrath = translateMatchStateTransitionToFx({
        prev,
        next: wrathNext,
        ruleset: v1_0Ruleset,
      });
      const novaRad = fxWrath.find((s) => s.kind === "origin_nova");
      assert.ok(novaRad && novaRad.kind === "origin_nova");
      assert.equal(novaRad.element, "radiant");
      pushAll(fxWrath);

      const crownNext = structuredClone(prev);
      crownNext.activeActivation = {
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
        appliedTriggers: ["searing_flames"],
      };
      const fxCrown = translateMatchStateTransitionToFx({
        prev,
        next: crownNext,
        ruleset: v1_0Ruleset,
      });
      const novaHell = fxCrown.find((s) => s.kind === "origin_nova");
      assert.ok(novaHell && novaHell.kind === "origin_nova");
      assert.equal(novaHell.element, "hellfire");
      pushAll(fxCrown);
    }

    // Primitive 13: Melee Clash — standard (hit & miss), cleave_crescent, heavy_critical + micro-jab visual pose
    {
      const prev = makeSyntheticState();
      prev.units.n1.x = 11.4;
      const stdNext = structuredClone(prev);
      stdNext.combatLog = [
        makeCombatLog({
          id: "c_p13_std",
          kind: "fight",
          weaponOrSpellLabel: "Trench Club",
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxStd = translateMatchStateTransitionToFx({
        prev,
        next: stdNext,
        ruleset: v1_0Ruleset,
      });
      const mStd = fxStd.find((s) => s.kind === "melee_clash");
      assert.ok(mStd && mStd.kind === "melee_clash");
      assert.equal(mStd.variant, "standard");
      assert.equal(mStd.outcome, "hit");
      pushAll(fxStd);

      // Verify attacker micro-jab offset via CanvasAnimationController.getVisualUnitPose
      const jabCtrl = new CanvasAnimationController({
        now: () => 500,
        getDurationMultiplier: () => 1.0,
      });
      jabCtrl.enqueueAnimations([mStd], 500);
      const jabPose = jabCtrl.getVisualUnitPose("s1", { x: 10, y: 10, z: 0 }, 560);
      assert.ok(jabPose.offsetPxX > 1.5, `Expected positive attacker micro-jab offsetPxX toward East target, got ${jabPose.offsetPxX}`);

      const cleaveNext = structuredClone(prev);
      cleaveNext.combatLog = [
        makeCombatLog({
          id: "c_p13_cleave",
          kind: "fight",
          weaponOrSpellLabel: "Crushing Blows",
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxCleave = translateMatchStateTransitionToFx({
        prev,
        next: cleaveNext,
        ruleset: v1_0Ruleset,
      });
      const mCleave = fxCleave.find((s) => s.kind === "melee_clash");
      assert.ok(mCleave && mCleave.kind === "melee_clash");
      assert.equal(mCleave.variant, "cleave_crescent");
      pushAll(fxCleave);

      const heavyNext = structuredClone(prev);
      heavyNext.combatLog = [
        makeCombatLog({
          id: "c_p13_heavy",
          kind: "fight",
          weaponOrSpellLabel: "Anti-Tank Hammer",
          actionOutcome: "CRITICAL",
        }),
      ];
      const fxHeavy = translateMatchStateTransitionToFx({
        prev,
        next: heavyNext,
        ruleset: v1_0Ruleset,
      });
      const mHeavy = fxHeavy.find((s) => s.kind === "melee_clash");
      assert.ok(mHeavy && mHeavy.kind === "melee_clash");
      assert.equal(mHeavy.variant, "heavy_critical");
      pushAll(fxHeavy);
    }

    // Primitive 14: Occult / Goetic Cast with remote DEMONIC Sin-donor wisps + Burning Inferno blast composition
    {
      const prev = makeSyntheticState();
      const infernoNext = structuredClone(prev);
      // Remote friendly DEMONIC donor s2 spends 2 Sin!
      infernoNext.units.s2.markers.sin = 1;
      infernoNext.units.n1.flags.push("down");
      infernoNext.combatLog = [
        makeCombatLog({
          id: "c_p14_inferno",
          kind: "spell",
          weaponOrSpellLabel: "Burning Inferno (2 Sin)",
          actionOutcome: "SUCCESS",
        }),
      ];
      const fxInf = translateMatchStateTransitionToFx({
        prev,
        next: infernoNext,
        ruleset: v1_0Ruleset,
      });
      const siphon = fxInf.find((s) => s.kind === "sin_siphon");
      const occult = fxInf.find((s) => s.kind === "occult_cast");
      const blast = fxInf.find((s) => s.kind === "lobbed_blast");
      const downShudder = fxInf.find(
        (s) => s.kind === "posture_presence" && s.variant === "down_shudder"
      );
      assert.ok(siphon && siphon.kind === "sin_siphon");
      assert.equal(siphon.durationMs, 450);
      assert.equal(siphon.delayMs ?? 0, 0);
      assert.ok(occult && occult.kind === "occult_cast");
      assert.equal(occult.donorPositions?.length, 1);
      assert.deepEqual(occult.donorPositions?.[0], { x: 6, y: 10, z: 0 });
      assert.equal(occult.suppressOutboundHex, true);
      assert.equal(occult.delayMs, 450);
      assert.ok(blast && blast.kind === "lobbed_blast");
      assert.equal(blast.delayMs, 450, "Expected Burning Inferno lobbed_blast delayed by 450ms pre-cast sin_siphon beat");
      assert.equal(blast.blastRadiusInches, 2);
      assert.ok(downShudder && (downShudder.delayMs ?? 0) >= 650);
      pushAll(fxInf);

      // Direct non-blast Goetic spell (Raining Blood) -> outbound hex tether
      const rainNext = structuredClone(prev);
      rainNext.units.s2.markers.sin = 2;
      rainNext.combatLog = [
        makeCombatLog({
          id: "c_p14_rain",
          kind: "spell",
          weaponOrSpellLabel: "Raining Blood (1 Sin)",
          actionOutcome: "NO_ROLL",
        }),
      ];
      const fxRain = translateMatchStateTransitionToFx({
        prev,
        next: rainNext,
        ruleset: v1_0Ruleset,
      });
      const rainCast = fxRain.find((s) => s.kind === "occult_cast");
      assert.ok(rainCast && rainCast.kind === "occult_cast");
      assert.equal(rainCast.suppressOutboundHex, false);
      assert.equal(rainCast.targetPositions?.length, 1);
      pushAll(fxRain);
    }

    // Primitive 15: Liturgical / Command Tarnished-Gold Rosette Ripple
    {
      const prev = makeSyntheticState();
      prev.units.s2.markers.blood = 2;
      const litNext = structuredClone(prev);
      litNext.units.s2.markers.blood = 1;
      litNext.actionLog = [
        {
          type: "unit_special_action",
          side: "south",
          unitId: "s1",
          actionId: "treat",
          targetUnitId: "s2",
        },
      ];
      const fxLit = translateMatchStateTransitionToFx({
        prev,
        next: litNext,
        ruleset: v1_0Ruleset,
      });
      const rosette = fxLit.find((s) => s.kind === "liturgical_command");
      assert.ok(rosette && rosette.kind === "liturgical_command");
      assert.deepEqual(rosette.actorPos, { x: 10, y: 10, z: 0 });
      assert.equal(rosette.recipientPositions?.length, 1);
      assert.deepEqual(rosette.recipientPositions?.[0], { x: 6, y: 10, z: 0 });
      pushAll(fxLit);
    }

    // Direct Scenario Marker Attack (Supply Cache destroyed and removed in next -> resolves coords from prev!)
    {
      const prev = makeSyntheticState();
      prev.scenarioMarkers = [
        {
          id: "cache_1",
          label: "Supply Cache #1",
          kind: "interactable",
          x: 16,
          y: 18,
          z: 0,
          controlledBy: "north",
        },
      ];
      const next = structuredClone(prev);
      // Cache destroyed and removed from next.scenarioMarkers!
      next.scenarioMarkers = [];
      next.actionLog = [
        {
          type: "declare_attack",
          side: "south",
          unitId: "s1",
          actionKey: "shoot:eq_boltactionrifle:0",
          targetScenarioMarkerId: "cache_1",
        },
      ];
      next.combatLog = [
        makeCombatLog({
          id: "c_cache_1",
          kind: "shoot",
          weaponOrSpellLabel: "Bolt Action Rifle",
          targetLabel: "Supply Cache #1",
          actionOutcome: "SUCCESS",
          targets: [],
        }),
      ];
      const fxCache = translateMatchStateTransitionToFx({
        prev,
        next,
        ruleset: v1_0Ruleset,
      });
      const cacheTracer = fxCache.find((s) => s.kind === "ballistic_tracer");
      assert.ok(cacheTracer && cacheTracer.kind === "ballistic_tracer");
      assert.deepEqual(cacheTracer.to, { x: 16, y: 18, z: 0 });
      pushAll(fxCache);
    }

    // Render ALL collected Primitives 8–15 at t = 0.55 & verify 100% GRIMDARK_FX_THEME palette compliance!
    const harness = createRecordingCanvasHarness();
    drawGroundDecalAnimations(harness.rc, harness.ctx, renderedAnims, 145);
    drawOverUnitFxAnimations(harness.rc, harness.ctx, renderedAnims, 145);

    const allowedThemeColors = new Set<string>();
    for (const group of Object.values(GRIMDARK_FX_THEME)) {
      for (const c of Object.values(group)) {
        allowedThemeColors.add(c);
      }
    }
    assert.ok(harness.fills.length > 0 && harness.strokes.length > 0);
    for (const color of [...harness.fills, ...harness.strokes]) {
      assert.ok(
        allowedThemeColors.has(color),
        `Expected Primitives 8–15 to consume strictly GRIMDARK_FX_THEME, got "${color}"`
      );
    }
  });

  it("5. static architectural guard: 0 catalog/faction/item/spell/scenario IDs in src/engine/**, 0 circular imports across src/**, 0 MatchState pollution, and 0 'AI' user-facing copy", () => {
    // 5a. Blank MatchState untouched
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(blank.schemaVersion, 1);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig, undefined);

    // 5b. 0 catalog/faction/item/spell/ability/scenario IDs in src/engine/**,
    // and 0 v1.1 keyword tokens inside src/engine/canvas/{canvasAnimations,drawAnimations}.ts
    const forbiddenEngineIds = [
      /\beq_muradbombard\b/i,
      /\beq_vomitus\b/i,
      /\beq_gascenser\b/i,
      /\beq_infernalbomb\b/i,
      /\bup_goetic_burninginferno\b/i,
      /\bup_rainingblood\b/i,
      /\bday_of_his_wrath\b/i,
      /\boppressive_brilliance\b/i,
      /\bcrown_of_hellfire\b/i,
      /\bbroken_crown\b/i,
      /\bammunition_sacrament\b/i,
      /\bgift_of_the_sacrament\b/i,
      /\blaying_on_of_hands\b/i,
      /\bpurifying_rite\b/i,
      /\barise_and_be_healed\b/i,
      /\bschool_of_medicine\b/i,
      /\bilm_al_mizan\b/i,
      /\benforced_orthodoxy\b/i,
      /\bsupply_raid\b/i,
      /\bclaim_no_mans_land\b/i,
      /\bhunt_for_heroes\b/i,
      /\brelic_hunt\b/i,
      /\bfrom_below\b/i,
      /\bfields_of_glory\b/i,
      /\bthe_high_ground\b/i,
      /\bgreat_war\b/i,
    ];
    for (const file of collectTsFiles(path.join(REPO_ROOT, "src", "engine"))) {
      const src = fs.readFileSync(file, "utf8");
      const rel = path.relative(REPO_ROOT, file);
      for (const rx of forbiddenEngineIds) {
        assert.equal(
          rx.test(src),
          false,
          `Forbidden v1.1 catalog/faction/item/spell/scenario ID ${rx} found in ${rel}`
        );
      }
    }
    const forbiddenFxKeywords = [
      /\bFLAMETHROWER\b/,
      /\bECHOING BLAST\b/i,
      /\bAUTOMATIC\b/,
      /\bSHOTGUN\b/,
      /\bSCATTER\b/,
      /\bCLEAVE\b/,
      /\bBLAST\b/,
    ];
    for (const rel of [
      "src/engine/canvas/canvasAnimations.ts",
      "src/engine/canvas/drawAnimations.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      for (const rx of forbiddenFxKeywords) {
        assert.equal(
          rx.test(src),
          false,
          `Forbidden v1.1 keyword token ${rx} found in ${rel}`
        );
      }
    }

    // 5c. 0 circular runtime imports across src/** (cache file reads once)
    const srcDir = path.join(REPO_ROOT, "src");
    const rulesetBarrelPath = path.join(srcDir, "rulesets", "v1_0", "index.ts");
    const allSrcFiles = collectTsFiles(srcDir).filter(
      (f) => f !== rulesetBarrelPath
    );
    const fileSet = new Set(allSrcFiles);
    const adj = new Map<string, string[]>();
    for (const file of allSrcFiles) {
      adj.set(file, extractRelativeImportTargets(file, fileSet));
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

    // 5d. 0 "AI" user-facing strings in M7F.2a UI FX modules
    for (const rel of [
      "src/ui/combatDeliveryFx.ts",
      "src/ui/tacticalFxTranslator.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /["'`][^"'`]*\bAI\b[^"'`]*["'`]/.test(src),
        false,
        `User-facing "AI" string found in ${rel}`
      );
    }
  });
});
