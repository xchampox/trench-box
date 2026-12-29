import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CanvasAnimationController,
  DEFAULT_ANIMATION_DURATIONS_MS,
  DEFAULT_DECAL_DURATIONS_MS,
  SIN_SIPHON_LEAD_IN_MS,
  type ActiveCanvasAnimation,
} from "../src/engine/canvas/canvasAnimations";
import { GRIMDARK_FX_THEME } from "../src/engine/canvas/canvasTheme";
import type {
  CanvasRenderContext,
  CombatCanvasOverlaySpec,
} from "../src/engine/canvas/canvasTypes";
import {
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
} from "../src/engine/canvas/drawAnimations";
import { drawMovementAndThreatContours } from "../src/engine/canvas/drawUnits";
import {
  drawCombatTargetingOverlay,
  drawRedeployOverlay,
} from "../src/engine/canvas/overlays/drawDragAndSightlineOverlays";
import {
  initializeScenarioMatch,
  lockTerrainAndBeginDzRollOff,
  resolveDzChoiceAndStartDeployment,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  DeploymentZone,
  MatchState,
  Side,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  chooseNextMatchAction,
  CLAIM_NO_MANS_LAND_SCENARIO,
  closeInProgressMovementActions,
  evaluateActivationEconomy,
  extractUnitCombatActions,
  getProvingGroundBench,
  LEFT_HAND_PATH_SPELL_ID,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
  type ProvingGroundTourStep,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";
import {
  BENCH_TOUR_FOLLOWUP_BREATHE_MS,
  BenchTourController,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";
import { resolveRightDockedXcomCardPlacement } from "../src/ui/bottomHudClearance";
import { CombatPanel } from "../src/ui/combatPanel";
import { getFxDurationMultiplier, getFxSpeedMode, resetFxSpeedController } from "../src/ui/fxSpeed";
import { GloriousDeedsOverlay } from "../src/ui/gloriousDeedsOverlay";
import {
  SHOWCASE_AUTO_TIMINGS_MS,
  ShowcaseAutoPlayer,
} from "../src/ui/showcaseAutoPlayer";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";
import {
  XCOM_EXPANDED_STORAGE_KEY,
  XcomHoverCard,
} from "../src/ui/xcomHoverCard";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/* ============================================================================
 * Minimal Self-Contained DOM & Canvas Harnesses (zero external deps)
 * ========================================================================== */

class MiniClassList {
  private set = new Set<string>();
  add(...names: string[]) {
    for (const n of names) {
      if (n) this.set.add(n);
    }
  }
  remove(...names: string[]) {
    for (const n of names) this.set.delete(n);
  }
  contains(name: string) {
    return this.set.has(name);
  }
  toggle(name: string, force?: boolean) {
    const next = force === undefined ? !this.set.has(name) : Boolean(force);
    if (next) this.set.add(name);
    else this.set.delete(name);
    return next;
  }
  setFromString(raw: string) {
    this.set = new Set(raw.split(/\s+/).filter(Boolean));
  }
  toString() {
    return [...this.set].join(" ");
  }
}

class MiniElement {
  tagName: string;
  id = "";
  classList = new MiniClassList();
  style: Record<string, string> & { getPropertyValue?: (k: string) => string } =
    {};
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  scrollTop = 0;
  private _innerHTML = "";
  private _textContent = "";
  rect = { left: 0, top: 0, width: 1000, height: 700, right: 1000, bottom: 700 };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(val: string) {
    this.classList.setFromString(val);
  }
  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(val: string) {
    this._innerHTML = val;
    this.children = [];
    // Parse lightweight button elements with id/class/data-* so click listeners work in tests
    const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
    let m: RegExpExecArray | null;
    while ((m = btnRe.exec(val)) !== null) {
      const el = new MiniElement("button");
      const attrsStr = m[1] ?? "";
      const idMatch = attrsStr.match(/\bid="([^"]+)"/);
      if (idMatch) el.id = idMatch[1];
      const clsMatch = attrsStr.match(/\bclass="([^"]+)"/);
      if (clsMatch) el.className = clsMatch[1];
      const dataRe = /\bdata-([a-z0-9-]+)(?:="([^"]*)")?/gi;
      let dm: RegExpExecArray | null;
      while ((dm = dataRe.exec(attrsStr)) !== null) {
        el.attrs.set(`data-${dm[1]}`, dm[2] ?? "");
        const camel = dm[1].replace(/-([a-z])/g, (_, c: string) =>
          c.toUpperCase()
        );
        el.dataset[camel] = dm[2] ?? "";
      }
      el._innerHTML = m[2] ?? "";
      el.parentNode = this;
      this.children.push(el);
    }
  }
  get textContent(): string {
    return this._textContent || this._innerHTML;
  }
  set textContent(val: string) {
    this._textContent = val;
    this._innerHTML = val;
  }

  appendChild<T extends MiniElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(
      (c) => c !== this
    );
    this.parentNode = null;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === "id") this.id = v;
    if (k === "class") this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatchEvent(type: string, ev: Record<string, unknown> = {}) {
    const payload = {
      type,
      target: this,
      currentTarget: this,
      stopPropagation: () => {},
      preventDefault: () => {},
      ...ev,
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(payload);
    }
  }
  click() {
    this.dispatchEvent("click");
  }
  getBoundingClientRect() {
    return { ...this.rect };
  }
  private matchesSelector(sel: string): boolean {
    const trimmed = sel.trim();
    if (trimmed.startsWith("#")) return this.id === trimmed.slice(1);
    if (trimmed.startsWith(".")) return this.classList.contains(trimmed.slice(1));
    const attrM = trimmed.match(/^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i);
    if (attrM) {
      const has = this.attrs.has(attrM[1]);
      if (!has) return false;
      return attrM[2] === undefined ? true : this.attrs.get(attrM[1]) === attrM[2];
    }
    return this.tagName.toLowerCase() === trimmed.toLowerCase();
  }
  querySelector<T = MiniElement>(selector: string): T | null {
    const all = this.querySelectorAll<T>(selector);
    return all[0] ?? null;
  }
  querySelectorAll<T = MiniElement>(selector: string): T[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const ch of node.children) {
        if (ch.matchesSelector(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out as unknown as T[];
  }
}

function installMiniDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new MiniElement("body");
  const doc = {
    body,
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    document: doc,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  return {
    body,
    cleanup: () => {
      if (prevDoc === undefined)
        delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined)
        delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function createFakeTimerHarness() {
  let nextId = 1;
  const tasks = new Map<number, { fn: () => void; ms: number }>();
  const recordedDelays: number[] = [];
  return {
    recordedDelays,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      tasks.set(id, { fn, ms });
      recordedDelays.push(ms);
      return id;
    },
    clearTimer: (handle: unknown) => {
      if (typeof handle === "number") tasks.delete(handle);
    },
    pendingCount: () => tasks.size,
    peekDelays: () => [...tasks.values()].map((t) => t.ms),
    flushNext: () => {
      const first = tasks.entries().next();
      if (first.done) return false;
      const [id, entry] = first.value;
      tasks.delete(id);
      entry.fn();
      return true;
    },
  };
}

function makeProfile(opts: {
  id: string;
  side: Side;
  code: string;
  name?: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  keywords?: string[];
  mm?: number;
}): UnitProfile {
  return {
    id: opts.id,
    side: opts.side,
    code: opts.code,
    name: opts.name ?? `${opts.code} Trooper`,
    unitType: "Trooper",
    base: { kind: "round", mm: opts.mm ?? 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    rangedDice: 1,
    meleeDice: 1,
    armour: 0,
    stats: { rangedDice: 1, meleeDice: 1, armour: 0 },
    keywords: opts.keywords ?? [],
    auras: [],
    loadout: {
      equipment: (opts.equipmentIds ?? []).map((id) => ({
        id,
        name: v1_0Ruleset.catalog.equipment[id]?.name ?? id,
      })),
      upgrades: (opts.upgradeIds ?? []).map((id) => ({
        id,
        name: v1_0Ruleset.catalog.upgrades[id]?.name ?? id,
      })),
      abilities: (opts.abilityIds ?? []).map((id) => ({
        id,
        name: v1_0Ruleset.catalog.abilities[id]?.name ?? id,
      })),
      keywords: (opts.keywords ?? []).map((k) => ({ id: k, name: k })),
      advancements: [],
      injuries: [],
    },
  };
}

function makeUnitState(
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

function makeStdDzs(w = 36, h = 36, depth = 6): DeploymentZone[] {
  return [
    {
      id: "dz_south",
      side: "south",
      label: "South DZ",
      points: [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: depth },
        { x: 0, y: depth },
      ],
    },
    {
      id: "dz_north",
      side: "north",
      label: "North DZ",
      points: [
        { x: 0, y: h - depth },
        { x: w, y: h - depth },
        { x: w, y: h },
        { x: 0, y: h },
      ],
    },
  ];
}

function makeActivationTestState(): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  const s1 = makeProfile({
    id: "s1",
    side: "south",
    code: "S1",
    name: "South Rifleman",
    equipmentIds: ["eq_boltactionrifle", "eq_trenchclub"],
  });
  const n1 = makeProfile({
    id: "n1",
    side: "north",
    code: "N1",
    name: "North Target",
    equipmentIds: ["eq_boltactionrifle"],
  });
  const n2 = makeProfile({
    id: "n2",
    side: "north",
    code: "N2",
    name: "North Reserve",
    equipmentIds: ["eq_boltactionrifle"],
  });
  initializeScenarioMatch(st, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
    board: { width: 36, height: 36 },
    matchConfig: {
      scenarioId: "claim_no_mans_land",
      scenarioName: "I. Claim No Man's Land",
      seed: 101,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: { south: "human", north: "human" },
    },
    terrain: [],
    deploymentZones: makeStdDzs(36, 36, 6),
    scenarioMarkers: [],
    southRoster: { name: "South", faction: "fc_newantioch", profiles: [s1] },
    northRoster: { name: "North", faction: "fc_hereticlegion", profiles: [n1, n2] },
    startInTerrainReview: false,
  });
  st.scenarioState!.phase = "activation";
  st.activeSide = "south";
  st.units.s1 = makeUnitState(10, 10, 0);
  st.units.n1 = makeUnitState(20, 10, 0);
  st.units.n2 = makeUnitState(32, 32, 0);
  return st;
}

function createRecordingCanvasHarness(
  store: EngineStore,
  pxPerInch = 22
): {
  rc: CanvasRenderContext;
  ctx: CanvasRenderingContext2D;
  arcRadii: number[];
  strokeCalls: number;
  dashedStrokeCalls: number;
  quadraticCalls: number;
  strokes: string[];
  fills: string[];
} {
  const arcRadii: number[] = [];
  const strokes: string[] = [];
  const fills: string[] = [];
  let strokeCalls = 0;
  let dashedStrokeCalls = 0;
  let quadraticCalls = 0;
  let currentDash: number[] = [];

  const ctx = {
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {
      quadraticCalls += 1;
    },
    bezierCurveTo() {},
    arc(_x: number, _y: number, r: number) {
      arcRadii.push(r);
    },
    arcTo() {},
    ellipse() {},
    rect() {},
    roundRect() {},
    clip() {},
    translate() {},
    rotate() {},
    scale() {},
    setLineDash(seg: number[]) {
      currentDash = [...seg];
    },
    getLineDash() {
      return [...currentDash];
    },
    stroke() {
      strokeCalls += 1;
      if (currentDash.length > 0) dashedStrokeCalls += 1;
      strokes.push(String(this.strokeStyle));
    },
    fill() {
      fills.push(String(this.fillStyle));
    },
    fillText() {},
    strokeText() {},
    measureText(t: string) {
      return { width: t.length * 6 };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  } as unknown as CanvasRenderingContext2D;

  const rc = {
    store,
    pxPerInch,
    cssWidth: 1000,
    cssHeight: 700,
    offsetX: 60,
    offsetY: 40,
    worldToScreen(wx: number, wy: number) {
      const h = store.getState().board.height;
      return { x: 60 + wx * pxPerInch, y: 40 + (h - wy) * pxPerInch };
    },
    screenToWorld(sx: number, sy: number) {
      const h = store.getState().board.height;
      return { x: (sx - 60) / pxPerInch, y: h - (sy - 40) / pxPerInch };
    },
    getVisualUnitPose: (_id: string, settled: { x: number; y: number; z: number }) => ({
      ...settled,
      scale: 1,
      alpha: 1,
      recoilX: 0,
      recoilY: 0,
      hitFlashAlpha: 0,
      hitFlashTone: "crimson" as const,
      badgePopScaleByKind: {},
    }),
    callbacks: {},
  } as unknown as CanvasRenderContext;

  return {
    rc,
    ctx,
    arcRadii,
    get strokeCalls() {
      return strokeCalls;
    },
    get dashedStrokeCalls() {
      return dashedStrokeCalls;
    },
    get quadraticCalls() {
      return quadraticCalls;
    },
    strokes,
    fills,
  };
}

/* ============================================================================
 * Milestone M7F.5c Test Suite
 * ========================================================================== */

describe("Milestone M7F.5c — RAW v1.1 Movement Action Closure, HUD/Canvas Declutter & FX/Showcase Pacing", () => {
  it("1. Deliverable 1: Previewing Shoot/Fight/Charge and cancelling keeps Move/Dash open; committing discrete Actions closes in-progress Move & passed Dash (even at 0\"), while mid-move stunts, Left-Hand Path, Referee Override & Sparring Bot/Fuzzer stay compliant", () => {
    const store = new EngineStore(v1_0Ruleset);
    const st = makeActivationTestState();
    store.replaceMatchState(st);

    // Start activation and partially move 2.5" of 6.0"
    let res = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(res.ok, true);
    res = applyMatchAction(
      res.state,
      { type: "move_unit", side: "south", unitId: "s1", mode: "move", x: 12.5, y: 10, z: 0 },
      v1_0Ruleset
    );
    assert.equal(res.ok, true);
    store.replaceMatchState(res.state);

    assert.equal(store.getState().activeActivation?.moveUsedInches, 2.5);
    assert.equal(Boolean(store.getState().activeActivation?.moveActionClosed), false);

    // 1A. Previewing Shoot / Fight / Charge via CombatTargeting and cancelling MUST NOT close Move
    const shootAction = extractUnitCombatActions(
      store.getState(),
      v1_0Ruleset,
      "s1"
    ).find((a) => a.actionMode === "shoot")!;
    assert.ok(shootAction);
    store.setCombatTargeting({
      attackerId: "s1",
      actionMode: "shoot",
      actionKey: shootAction.actionKey,
      menuGroup: "shoot",
      lockedTargetUnitId: "n1",
    });
    store.clearCombatTargeting();

    assert.equal(
      Boolean(store.getState().activeActivation?.moveActionClosed),
      false,
      "Previewing Shoot and cancelling must NOT close open Move Action"
    );
    const econAfterCancel = evaluateActivationEconomy(
      store.getState(),
      v1_0Ruleset,
      "s1"
    )!;
    assert.equal(econAfterCancel.moveStatus.enabled, true);

    // 1B. Uninterrupted Move continuation (e.g. another 1.0" step, mid-move Climb/Jump, or Left-Hand Path) preserves Move
    const contCheck = structuredClone(store.getState());
    closeInProgressMovementActions(contCheck.activeActivation, "continue_move");
    assert.equal(Boolean(contCheck.activeActivation?.moveActionClosed), false);

    const contRes = applyMatchAction(
      store.getState(),
      { type: "move_unit", side: "south", unitId: "s1", mode: "move", x: 13.5, y: 10, z: 0 },
      v1_0Ruleset
    );
    assert.equal(contRes.ok, true, "Continuing an uninterrupted Move must succeed");
    assert.equal(Boolean(contRes.state.activeActivation?.moveActionClosed), false);

    // Left-Hand Path (non-Cast-Spell movement helper) preserves open Move/Dash
    const lhpState = structuredClone(contRes.state);
    lhpState.rosters.south.profiles[0].loadout.upgrades.push({
      id: LEFT_HAND_PATH_SPELL_ID,
      name: "Left-Hand Path",
    });
    lhpState.units.s1.markers.sin = 3;
    const lhpStore = new EngineStore(v1_0Ruleset);
    lhpStore.replaceMatchState(lhpState);
    lhpStore.commitActivatedUnitMove({
      unitId: "s1",
      x: 15,
      y: 12,
      z: 0,
      rot: 0,
      spentInches: 0,
      mode: "move",
    });
    assert.equal(
      Boolean(lhpStore.getState().activeActivation?.moveActionClosed),
      false,
      "Left-Hand Path / mid-move stunt must not close active Move"
    );

    // 1C. Committing an actual Shoot closes the partial Move (leftover inches expire)
    const shootRes = applyMatchAction(
      contRes.state,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s1",
        actionKey: shootAction.actionKey,
        targetUnitId: "n1",
      },
      v1_0Ruleset
    );
    assert.equal(shootRes.ok, true);
    assert.equal(
      shootRes.state.activeActivation?.moveActionClosed,
      true,
      "Committing Shoot must close open partial Move Action"
    );
    const econAfterShoot = evaluateActivationEconomy(
      shootRes.state,
      v1_0Ruleset,
      "s1"
    )!;
    assert.equal(econAfterShoot.moveStatus.enabled, false);
    assert.match(
      econAfterShoot.moveStatus.reason ?? "",
      /Move Action already completed/i
    );

    const blockedMoveRes = applyMatchAction(
      shootRes.state,
      { type: "move_unit", side: "south", unitId: "s1", mode: "move", x: 14.5, y: 10, z: 0 },
      v1_0Ruleset
    );
    assert.equal(
      blockedMoveRes.ok,
      false,
      "move_unit must reject further Move inches once moveActionClosed is true"
    );

    // Movement overlay remainingMoveInches drops to 0 when moveActionClosed is true
    const noForced = { active: false, kind: "push" as const, distanceInches: 0 };
    const overlayAfterShoot = buildUnitSpatialOverlaySpec(
      shootRes.state,
      v1_0Ruleset,
      "s1",
      noForced
    );
    assert.equal(overlayAfterShoot?.innerMoveRadiusInches, null);
    assert.equal(overlayAfterShoot?.activeDragAllowance?.maxMoveInches, 0);

    // Referee Override bypasses the lock cleanly, and referee_reset_activation resets both flags
    const overrideState = structuredClone(shootRes.state);
    overrideState.activeActivation!.refereeOverride = true;
    const econOverride = evaluateActivationEconomy(
      overrideState,
      v1_0Ruleset,
      "s1"
    )!;
    assert.equal(econOverride.moveStatus.enabled, true);
    assert.equal(econOverride.moveStatus.bypassedByOverride, true);

    const resetRes = applyMatchAction(
      shootRes.state,
      { type: "referee_reset_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.state.activeActivation?.moveActionClosed, false);
    assert.equal(resetRes.state.activeActivation?.dashActionClosed, false);

    // 1D. Passed Dash at 0" moved closes immediately when Shoot commits (no Dash banking)
    const dashState = makeActivationTestState();
    let dRes = applyMatchAction(
      dashState,
      { type: "start_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(dRes.ok, true);
    dRes.state.activeActivation!.dashAttempted = true;
    dRes.state.activeActivation!.dashPassed = true;
    dRes.state.activeActivation!.dashUsedInches = 0;
    dRes.state.activeActivation!.activeDragMode = "dash";

    const shootAfterDash = applyMatchAction(
      dRes.state,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s1",
        actionKey: shootAction.actionKey,
        targetUnitId: "n1",
      },
      v1_0Ruleset
    );
    assert.equal(shootAfterDash.ok, true);
    assert.equal(
      shootAfterDash.state.activeActivation?.dashActionClosed,
      true,
      "Passed Dash at 0\" moved MUST close when another Action resolves"
    );
    const blockedDash = applyMatchAction(
      shootAfterDash.state,
      { type: "move_unit", side: "south", unitId: "s1", mode: "dash", x: 12, y: 10, z: 0 },
      v1_0Ruleset
    );
    assert.equal(blockedDash.ok, false, "Closed Dash must reject move_unit(mode='dash')");

    // 1E. Sparring Bot & Headless Match Fuzzer respect moveActionClosed / dashActionClosed
    const botState = structuredClone(shootAfterDash.state);
    botState.activeActivation!.moveActionClosed = true;
    botState.activeActivation!.dashActionClosed = true;
    botState.activeActivation!.shootUsed = true;
    botState.activeActivation!.fightUsed = true;
    const botDecision = chooseNextMatchAction(botState, "south", {
      ruleset: v1_0Ruleset,
      descriptor: CLAIM_NO_MANS_LAND_SCENARIO,
    });
    assert.notEqual(
      botDecision.packet.type,
      "move_unit",
      "Sparring Bot must never emit move_unit when moveActionClosed & dashActionClosed are true"
    );

    const fuzzResult = runHeadlessFuzzMatch({
      seed: 709,
      scenarioId: "claim_no_mans_land",
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      southPresetId: "new_antioch_800",
      northPresetId: "heretic_legion_800",
      verifyReplayParity: true,
    });
    assert.equal(
      fuzzResult.ok,
      true,
      `Headless fuzz match must pass with moveActionClosed/dashActionClosed active: ${fuzzResult.failureReason}`
    );
  });

  it("2. Deliverable 2: GloriousDeedsOverlay defaults collapsed with live claim ping + unread dot; #xcom-hover-card is right-docked compact with persisted expand toggle, hides on roll & Clean HUD; movement rings suppress & area previews draw dim spokes", () => {
    const dom = installMiniDom();
    try {
      // 2A. GloriousDeedsOverlay: defaults collapsed, shows claim ping + unread dot on claim while collapsed
      const store = new EngineStore(v1_0Ruleset);
      const stageEl = new MiniElement("div");
      dom.body.appendChild(stageEl);

      const overlay = new GloriousDeedsOverlay(
        stageEl as unknown as HTMLElement,
        store
      );
      store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
          matchConfig: {
            scenarioId: "claim_no_mans_land",
            scenarioName: "I. Claim No Man's Land",
            seed: 42,
            archetype: "no_mans_land",
            symmetry: "rotational_180",
            controllers: { south: "human", north: "human" },
          },
          board: { width: 36, height: 36 },
          terrain: [],
          deploymentZones: makeStdDzs(36, 36, 6),
          scenarioMarkers: [],
          southRoster: {
            name: "South",
            profiles: [makeProfile({ id: "s1", side: "south", code: "S1" })],
          },
          northRoster: {
            name: "North",
            profiles: [makeProfile({ id: "n1", side: "north", code: "N1" })],
          },
          startInTerrainReview: true,
        });
        lockTerrainAndBeginDzRollOff(draft);
        resolveDzChoiceAndStartDeployment(
          draft,
          v1_0Ruleset,
          CLAIM_NO_MANS_LAND_SCENARIO,
          { swapSides: false }
        );
      });

      assert.equal(overlay.isVisible(), true);
      assert.equal(
        overlay.isExpanded(),
        false,
        "GloriousDeedsOverlay must default collapsed on new scenario match"
      );
      assert.equal(overlay.hasUnreadClaimPing(), false);
      assert.equal(overlay.getActivePingLabel(), null);

      // Claiming a Deed while collapsed triggers ping badge + unread dot
      store.applyMatchStateMutation((draft) => {
        draft.scenarioState!.claimedDeeds["gd_firstblood"] = {
          deedId: "gd_firstblood",
          deedName: "First Blood",
          side: "south",
          turn: 1,
          vp: 1,
        };
        draft.deedsVp.south = 1;
      });
      assert.equal(overlay.hasUnreadClaimPing(), true);
      assert.ok(
        overlay.getActivePingLabel()?.includes("First Blood"),
        `Expected claim ping label to include Deed name, got: ${overlay.getActivePingLabel()}`
      );
      const rootEl = overlay.getRootElement() as unknown as MiniElement;
      assert.equal(rootEl.classList.contains("is-claim-pinging"), true);
      assert.equal(rootEl.classList.contains("has-unread-ping"), true);
      const toggleBtn = rootEl.children[0] as unknown as MiniElement;
      assert.ok(toggleBtn.innerHTML.includes("data-gd-claim-ping"));
      assert.ok(toggleBtn.innerHTML.includes("data-gd-unread-dot"));

      // Expanding clears unread ping state cleanly
      overlay.setCollapsed(false);
      assert.equal(overlay.isExpanded(), true);
      assert.equal(overlay.hasUnreadClaimPing(), false);
      assert.equal(overlay.getActivePingLabel(), null);
      overlay.dispose();

      // 2B. Right-docked #xcom-hover-card placement solver + compact default + persisted toggle + suppression
      const placed = resolveRightDockedXcomCardPlacement({
        stageRect: { left: 0, top: 0, width: 1200, height: 800 },
        benchBarRect: {
          left: 768,
          top: 10,
          right: 1188,
          bottom: 92,
          width: 420,
          height: 82,
        },
        combatHudLogRect: {
          left: 880,
          top: 100,
          right: 1188,
          bottom: 138,
          width: 308,
          height: 38,
        },
        bottomClearancePx: 140,
        cardWidthPx: 316,
      });
      assert.equal(placed.rightPx, 12);
      assert.equal(placed.stackedBelowBench, true);
      assert.equal(placed.stackedBelowCombatLog, true);
      assert.equal(placed.topPx, 146, "Must stack 8px below Combat Log bottom (138 + 8)");

      const memStore = new Map<string, string>();
      const fakeStorage = {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, v);
        },
      };
      let suppressed = false;
      const hoverStage = new MiniElement("div");
      dom.body.appendChild(hoverStage);
      const card = new XcomHoverCard(hoverStage as unknown as HTMLElement, {
        isSuppressed: () => suppressed,
        storage: fakeStorage,
      });

      const atkState = makeActivationTestState();
      const rifleAct = extractUnitCombatActions(
        atkState,
        v1_0Ruleset,
        "s1"
      ).find((a) => a.actionMode === "shoot")!;
      const preview = buildCombatPreviewContext({
        state: atkState,
        ruleset: v1_0Ruleset,
        attackerId: "s1",
        action: rifleAct,
        targetUnitId: "n1",
      })!;

      assert.equal(card.isDocked(), true);
      assert.equal(card.isExpanded(), false);
      card.update({ x: 300, y: 240 }, preview);
      const cardRoot = card.getRootEl() as unknown as MiniElement;
      assert.equal(cardRoot.id, "xcom-hover-card");
      assert.equal(cardRoot.style.right, "12px");
      assert.equal(cardRoot.style.left, "auto");
      assert.equal(cardRoot.classList.contains("is-compact"), true);
      assert.equal(
        cardRoot.innerHTML.includes('data-mod-bucket="hit"'),
        false,
        "Compact view must omit full HIT/INJURY modifier drawer rows"
      );
      assert.ok(cardRoot.innerHTML.includes("data-xcom-expand-toggle"));

      // Toggle expanded -> persists to storage & reveals full modifier rows
      card.toggleExpanded();
      assert.equal(card.isExpanded(), true);
      assert.equal(memStore.get(XCOM_EXPANDED_STORAGE_KEY), "true");
      assert.equal(cardRoot.classList.contains("is-compact"), false);
      assert.ok(cardRoot.innerHTML.includes('data-mod-bucket="hit"'));

      // New card instance restores persisted expanded preference
      const card2 = new XcomHoverCard(hoverStage as unknown as HTMLElement, {
        storage: fakeStorage,
      });
      assert.equal(card2.isExpanded(), true);

      // Showcase / Clean HUD suppression keeps card hidden
      suppressed = true;
      card.update({ x: 300, y: 240 }, preview);
      assert.equal(cardRoot.classList.contains("hidden"), true);

      // Verify CSS enforces `body.is-showcase-clean-hud #xcom-hover-card { display: none !important; }`
      const tourCss = fs.readFileSync(
        path.join(REPO_ROOT, "src", "styles", "09-bench-popover-and-tour.css"),
        "utf8"
      );
      assert.match(
        tourCss,
        /body\.is-showcase-clean-hud\s+#xcom-hover-card[\s\S]*?display:\s*none\s*!important/,
        "Clean HUD CSS must hide #xcom-hover-card with display: none !important"
      );

      // 2C. Movement rings suppress during combatTargeting & pendingReaction
      const ringStore = new EngineStore(v1_0Ruleset);
      const ringState = makeActivationTestState();
      const sAct = applyMatchAction(
        ringState,
        { type: "start_activation", side: "south", unitId: "s1" },
        v1_0Ruleset
      );
      assert.equal(sAct.ok, true);
      ringStore.replaceMatchState(sAct.state);
      ringStore.selectUnit("s1");

      const noForcedRing = { active: false, kind: "push" as const, distanceInches: 0 };
      const hNormal = createRecordingCanvasHarness(ringStore);
      hNormal.rc.callbacks.getUnitOverlaySpec = (uid: string) =>
        buildUnitSpatialOverlaySpec(ringStore.getState(), v1_0Ruleset, uid, noForcedRing);
      drawMovementAndThreatContours(hNormal.rc, hNormal.ctx, null);
      assert.ok(
        hNormal.strokeCalls > 0,
        "Active unit should render movement contours when not targeting or awaiting reaction"
      );

      ringStore.setCombatTargeting({
        attackerId: "s1",
        actionMode: "shoot",
        actionKey: rifleAct.actionKey,
        menuGroup: "shoot",
        lockedTargetUnitId: "n1",
      });
      const hAiming = createRecordingCanvasHarness(ringStore);
      hAiming.rc.callbacks.getUnitOverlaySpec = (uid: string) =>
        buildUnitSpatialOverlaySpec(ringStore.getState(), v1_0Ruleset, uid, noForcedRing);
      drawMovementAndThreatContours(hAiming.rc, hAiming.ctx, null);
      assert.equal(
        hAiming.strokeCalls,
        0,
        "Movement contours must suppress while combatTargeting is active"
      );

      // 2D. Area / multi-target previews emit & render dim dashed affected-unit spokes
      const showcase = getProvingGroundBench("fx_showcase")!;
      const st1 = showcase.tourSteps[0].buildStepState!();
      const panelStore = new EngineStore(v1_0Ruleset);
      panelStore.replaceMatchState(st1);
      const sorcererId = showcase.tourSteps[0].actorId;
      panelStore.startUnitActivation({
        unitId: sorcererId,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      const infernoAct = extractUnitCombatActions(
        panelStore.getState(),
        v1_0Ruleset,
        sorcererId
      ).find(
        (a) =>
          a.sourceId === "up_goetic_burninginferno" && a.sinCostFixed === 3
      )!;
      assert.ok(infernoAct);

      const panelMount = new MiniElement("div");
      dom.body.appendChild(panelMount);
      const panel = new CombatPanel(
        panelMount as unknown as HTMLElement,
        panelStore,
        { onToast: () => {} }
      );
      panel.setBottomBarMount(panelMount as unknown as HTMLElement);
      const tgtId = (showcase.tourSteps[0].kind as { targetId?: string }).targetId!;
      panelStore.setCombatTargeting({
        attackerId: sorcererId,
        actionMode: "spell",
        actionKey: infernoAct.actionKey,
        menuGroup: "spell",
        lockedTargetUnitId: tgtId,
      });
      const overlaySpec = panel.buildCanvasOverlaySpec(null, null);
      assert.ok(overlaySpec, "Expected valid CombatCanvasOverlaySpec for Burning Inferno");
      assert.ok(
        overlaySpec.affectedSpokes && overlaySpec.affectedSpokes.targets.length >= 1,
        "Area/BLAST preview must populate affectedSpokes"
      );

      const hSpoke = createRecordingCanvasHarness(panelStore);
      hSpoke.rc.callbacks.getCombatTargetingOverlay = (): CombatCanvasOverlaySpec | null =>
        overlaySpec;
      drawCombatTargetingOverlay(hSpoke.rc, hSpoke.ctx);
      assert.ok(
        hSpoke.dashedStrokeCalls >= 1 && hSpoke.arcRadii.length >= 4,
        "drawCombatTargetingOverlay must render dim dashed spokes + 4-arc rim brackets"
      );
    } finally {
      dom.cleanup();
    }
  });

  it("3. Deliverable 3: 1150ms 5-ring >=76px three-phase void_blink_swap + 2100ms void-scorch decal, redeploy_point suppression during showcase/Clean HUD, 450ms pre-cast sin_siphon lead-in, accurate hasActiveAnimations() (delay+duration, excluding decals), stationary full-board fx_showcase camera, and animation-gated ShowcaseAutoPlayer / followUp pacing", () => {
    // 3A. void_blink_swap: 1150ms primary + 2100ms void-scorch decal, 5 concentric rings per phase, >=76px outer radius, 0 connecting arcs
    assert.equal(DEFAULT_ANIMATION_DURATIONS_MS.void_blink_swap, 1150);
    assert.equal(DEFAULT_DECAL_DURATIONS_MS.void_blink_swap, 2100);
    assert.equal(SIN_SIPHON_LEAD_IN_MS, 450);

    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(makeActivationTestState());

    // Three-phase getVisualUnitPose verification (implode -> vanish gap alpha===0 -> arrival pop)
    const warpCtrl = new CanvasAnimationController({
      now: () => 1000,
      getDurationMultiplier: () => 1,
      requestFrame: () => 1,
      cancelFrame: () => {},
      onFrameRender: () => {},
    });
    warpCtrl.enqueueAnimations(
      [
        {
          kind: "void_blink_swap",
          unitId: "s1",
          from: { x: 10, y: 10, z: 0 },
          to: { x: 18, y: 14, z: 0 },
          unitRadiusInches: 0.63,
        },
      ],
      1000
    );
    const p1Pose = warpCtrl.getVisualUnitPose("s1", { x: 18, y: 14, z: 0 }, 1000 + 230); // t=0.20
    assert.ok(Math.hypot(p1Pose.x - 10, p1Pose.y - 10) < 0.05);
    assert.ok(typeof p1Pose.scale === "number" && p1Pose.scale < 0.9 && p1Pose.scale >= 0.08);
    const p2Vanish = warpCtrl.getVisualUnitPose("s1", { x: 18, y: 14, z: 0 }, 1000 + 575); // t=0.50
    assert.equal(p2Vanish.alpha, 0, "Phase 2 vanish gap (0.44 <= t < 0.56) must hold alpha === 0");
    const p3Arrive = warpCtrl.getVisualUnitPose("s1", { x: 18, y: 14, z: 0 }, 1000 + 828); // t=0.72
    assert.ok(Math.hypot(p3Arrive.x - 18, p3Arrive.y - 14) < 0.05);
    assert.equal(p3Arrive.alpha, 1);
    assert.ok(typeof p3Arrive.scale === "number" && p3Arrive.scale > 1.15);
    assert.equal(warpCtrl.hasActiveAnimations(1000 + 1149), true);
    assert.equal(warpCtrl.hasActiveAnimations(1000 + 1200), false);
    assert.equal(warpCtrl.getActiveAnimationsSnapshot(1000 + 1600).length, 1);

    // vanishOnly remains alpha === 0 for all t >= 0.44 (no destination materialization)
    warpCtrl.enqueueAnimations(
      [
        {
          kind: "void_blink_swap",
          unitId: "s1",
          from: { x: 10, y: 10, z: 0 },
          to: { x: 10, y: 10, z: 0 },
          vanishOnly: true,
          unitRadiusInches: 0.63,
        },
      ],
      3000
    );
    const vanishOnlyLate = warpCtrl.getVisualUnitPose("s1", { x: 10, y: 10, z: 0 }, 3000 + 860); // t ~ 0.75
    assert.equal(vanishOnlyLate.alpha, 0, "vanishOnly must remain alpha === 0 for t >= 0.44");

    // 5 concentric rings at >= 76px zoom floor & 100% GRIMDARK_FX_THEME void-scorch ground decal
    const hWarp = createRecordingCanvasHarness(store, 14); // Even at low zoom, floor must stay >= 76px!
    const warpAnim: ActiveCanvasAnimation = {
      id: 1,
      startMs: 1000,
      durationMs: 1150,
      decalDurationMs: 2100,
      kind: "void_blink_swap",
      unitId: "s1",
      from: { x: 10, y: 10, z: 0 },
      to: { x: 18, y: 14, z: 0 },
      unitRadiusInches: 0.63,
    };
    drawOverUnitFxAnimations(hWarp.rc, hWarp.ctx, [warpAnim], 1000 + 200); // Phase 1 implosion (all 5 staggers active)
    assert.ok(
      hWarp.arcRadii.length >= 6,
      `Expected core + 5 concentric warp rings in Phase 1, got ${hWarp.arcRadii.length} arc calls`
    );
    const hWarpEarly = createRecordingCanvasHarness(store, 10);
    drawOverUnitFxAnimations(hWarpEarly.rc, hWarpEarly.ctx, [warpAnim], 1000 + 1);
    const outerImplodeR = Math.max(...hWarpEarly.arcRadii);
    assert.ok(
      outerImplodeR >= 75.5,
      `Expected void_blink_swap outer radius >= 76px floor at low zoom, got ${outerImplodeR}`
    );
    assert.equal(hWarpEarly.quadraticCalls, 0);

    const hWarpArrive = createRecordingCanvasHarness(store, 10);
    drawOverUnitFxAnimations(hWarpArrive.rc, hWarpArrive.ctx, [warpAnim], 1000 + 805); // t = 0.70 (all 5 eruption rings)
    assert.ok(
      hWarpArrive.arcRadii.length >= 5,
      `Expected 5 concentric eruption warp rings in Phase 3, got ${hWarpArrive.arcRadii.length} arc calls`
    );
    const hWarpLate = createRecordingCanvasHarness(store, 10);
    drawOverUnitFxAnimations(hWarpLate.rc, hWarpLate.ctx, [warpAnim], 1000 + 1040); // t ~ 0.90
    const outerEruptR = Math.max(...hWarpLate.arcRadii);
    assert.ok(
      outerEruptR >= 72,
      `Expected arrival warp outer radius expanding toward >= 76px floor at low zoom, got ${outerEruptR}`
    );

    // Lingering ground_decal void-scorch uses strictly GRIMDARK_FX_THEME tokens
    const hDecal = createRecordingCanvasHarness(store, 14);
    drawGroundDecalAnimations(hDecal.rc, hDecal.ctx, [warpAnim], 1000 + 1500);
    assert.ok(hDecal.fills.includes(GRIMDARK_FX_THEME.abyssalPlum.pool));
    assert.ok(hDecal.fills.includes(GRIMDARK_FX_THEME.gunsmokeSoot.dark));
    assert.ok(hDecal.strokes.includes(GRIMDARK_FX_THEME.abyssalPlum.primary));
    assert.ok(hDecal.strokes.includes(GRIMDARK_FX_THEME.abyssalPlum.violet));
    const allowedFxColors = new Set<string>();
    for (const grp of Object.values(GRIMDARK_FX_THEME)) {
      for (const c of Object.values(grp)) allowedFxColors.add(c);
    }
    for (const col of [...hDecal.fills, ...hDecal.strokes]) {
      assert.ok(
        allowedFxColors.has(col),
        `void_blink_swap ground_decal must use only GRIMDARK_FX_THEME tokens, got "${col}"`
      );
    }

    // 3A-ii. redeploy_point range circle & parked-cursor validation pill suppress during showcase auto-play / Clean HUD, stay active in manual play
    const sampleRedeploySpec = {
      originCenter: { x: 10, y: 10 },
      rangeRadiusFromOriginCenterInches: 24,
      rangeLabel: '24.0" Left-Hand Path',
      highlightTerrainIds: [],
      ghost: {
        center: { x: -2, y: 40 },
        rot: 0,
        base: { kind: "round" as const, mm: 32 },
        code: "S1",
        valid: false,
        badgeText: "✕ Clickable is outside battlefield bounds.",
      },
    };
    const hRedeployManual = createRecordingCanvasHarness(store, 18);
    hRedeployManual.rc.callbacks.shouldSuppressRedeployOverlay = () => false;
    hRedeployManual.rc.callbacks.shouldSuppressMovementRings = () => false;
    drawRedeployOverlay(hRedeployManual.rc, hRedeployManual.ctx, sampleRedeploySpec);
    assert.ok(
      hRedeployManual.strokeCalls > 0 && hRedeployManual.arcRadii.length >= 1,
      "drawRedeployOverlay must render range circle and cursor pill during manual play"
    );

    const hRedeploySuppressed = createRecordingCanvasHarness(store, 18);
    hRedeploySuppressed.rc.callbacks.shouldSuppressRedeployOverlay = () => true;
    drawRedeployOverlay(hRedeploySuppressed.rc, hRedeploySuppressed.ctx, sampleRedeploySpec);
    assert.equal(
      hRedeploySuppressed.strokeCalls,
      0,
      "drawRedeployOverlay must suppress range circle & cursor pill when showcase/Clean HUD suppression is active"
    );

    const hRedeployRingSuppressed = createRecordingCanvasHarness(store, 18);
    hRedeployRingSuppressed.rc.callbacks.shouldSuppressMovementRings = () => true;
    drawRedeployOverlay(
      hRedeployRingSuppressed.rc,
      hRedeployRingSuppressed.ctx,
      sampleRedeploySpec
    );
    assert.equal(
      hRedeployRingSuppressed.strokeCalls,
      0,
      "drawRedeployOverlay must also honor shouldSuppressMovementRings() fallback"
    );

    // 3B. Remote-donor Burning Inferno (Stage A combat_scatter) emits 450ms sin_siphon
    const showcase = getProvingGroundBench("fx_showcase")!;
    const s1Step = showcase.tourSteps[0];
    const st1 = s1Step.buildStepState!();
    const sorcererId = s1Step.actorId;
    const infernoAct = extractUnitCombatActions(
      st1,
      v1_0Ruleset,
      sorcererId,
      { ignoreActivationLocks: true }
    ).find(
      (a) => a.sourceId === "up_goetic_burninginferno" && a.sinCostFixed === 3
    )!;
    assert.ok(infernoAct);

    const st1Armed = structuredClone(st1);
    const start1 = applyMatchAction(
      st1Armed,
      { type: "start_activation", side: "south", unitId: sorcererId },
      v1_0Ruleset
    );
    assert.equal(start1.ok, true);
    const step1 = startMultiStepCombatSubAttack({
      state: start1.state,
      ruleset: v1_0Ruleset,
      attackerId: sorcererId,
      action: infernoAct,
      targetUnitId: (s1Step.kind as { targetId?: string }).targetId ?? null,
      autoDrainSteps: false,
    });
    assert.equal(step1.ok, true);
    assert.equal(step1.state.pendingReaction?.kind, "combat_scatter");
    const stageAFx = translateMatchStateTransitionToFx({
      prev: start1.state,
      next: step1.state,
      ruleset: v1_0Ruleset,
    });
    const siphonA = stageAFx.find((s) => s.kind === "sin_siphon");
    const lobA = stageAFx.find((s) => s.kind === "lobbed_blast");
    const castA = stageAFx.find((s) => s.kind === "occult_cast");
    assert.ok(siphonA && siphonA.kind === "sin_siphon", "Stage A must emit 450ms sin_siphon");
    assert.equal(siphonA.durationMs, 450);
    assert.equal(siphonA.delayMs ?? 0, 0);
    assert.ok(castA && castA.kind === "occult_cast");
    assert.equal(castA.delayMs, 450);
    assert.ok(lobA && lobA.kind === "lobbed_blast");
    assert.equal(lobA.delayMs, 450);

    // Also render sin_siphon via drawOverUnitFxAnimations to verify theme colors & zero crashes
    const hSiphon = createRecordingCanvasHarness(store);
    const siphonAnim: ActiveCanvasAnimation = {
      id: 2,
      startMs: 1000,
      durationMs: 450,
      kind: "sin_siphon",
      casterPos: { x: 12, y: 10, z: 0 },
      donorPositions: [{ x: 8, y: 10, z: 0 }],
    };
    drawOverUnitFxAnimations(hSiphon.rc, hSiphon.ctx, [siphonAnim], 1000 + 225);
    assert.ok(
      hSiphon.quadraticCalls >= 1 &&
        hSiphon.strokes.includes(GRIMDARK_FX_THEME.abyssalPlum.bright),
      "sin_siphon must draw curved crimson/plum siphon tendrils"
    );

    // 3C. CanvasAnimationController.hasActiveAnimations(nowMs) includes delayMs+durationMs, excludes decalDurationMs
    let now = 1000;
    const ctrl = new CanvasAnimationController({
      now: () => now,
      getDurationMultiplier: () => 1,
      requestFrame: () => 1,
      cancelFrame: () => {},
      onFrameRender: () => {},
    });
    ctrl.enqueueAnimations(
      [
        {
          kind: "lobbed_blast",
          phase: "full_lob_and_detonate",
          from: { x: 8, y: 10, z: 0 },
          aimPoint: { x: 18, y: 10, z: 0 },
          landedPoint: { x: 18, y: 10, z: 0 },
          blastRadiusInches: 3,
          delayMs: 450,
        },
      ],
      1000
    );
    const snapEnqueued = ctrl.getActiveAnimationsSnapshot(1000);
    assert.equal(snapEnqueued.length, 1);
    const lobActive = snapEnqueued[0];
    assert.equal(lobActive.startMs, 1450);
    assert.ok(
      (lobActive.decalDurationMs ?? 0) > lobActive.durationMs,
      "full_lob_and_detonate must carry a lingering decalDurationMs beyond primary durationMs"
    );
    // During delayMs window (now=1200 < startMs=1450) -> ACTIVE
    assert.equal(ctrl.hasActiveAnimations(1200), true);
    // During primary burst (now=startMs + 200 < startMs + durationMs) -> ACTIVE
    assert.equal(ctrl.hasActiveAnimations(lobActive.startMs + 200), true);
    // After primary burst finishes while ground_decal tail is still alive -> NOT active!
    const inDecalTailMs = lobActive.startMs + lobActive.durationMs + 50;
    assert.equal(ctrl.hasActiveAnimations(inDecalTailMs), false);
    assert.ok(
      ctrl.getActiveAnimationsSnapshot(inDecalTailMs).length === 1,
      "Lingering ground_decal must remain in snapshot while hasActiveAnimations() is false"
    );

    // 3D. fx_showcase locks full-board camera (`fitBoardToViewport`), 1000ms station-entry hold, and !hasActiveAnimations() gating
    assert.equal(showcase.lockFullBoardCamera, true);
    assert.equal(SHOWCASE_AUTO_TIMINGS_MS.stationEntryHoldMs, 1000);
    assert.equal(BENCH_TOUR_FOLLOWUP_BREATHE_MS, 350);

    const tourStore = new EngineStore(v1_0Ruleset);
    const timers = createFakeTimerHarness();
    let fitBoardCalls = 0;
    let focusPointCalls = 0;
    let animBusy = false;

    const driver: BenchTourDriver = {
      fitBoardToViewport: () => {
        fitBoardCalls += 1;
      },
      focusCamera: () => {
        focusPointCalls += 1;
      },
      hasActiveAnimations: () => animBusy,
      armCombatStep: () => true,
      closeCombatPanel: () => {},
      armLeftHandPath: () => true,
      executeLeftHandPath: () => true,
      confirmStagedMove: () => false,
      hasOpenStuntPrompt: () => false,
      hasPendingUnresolvedStuntPrompt: () => false,
      confirmStuntPrompt: () => false,
      dismissStuntPrompt: () => {},
      openInspectorTab: () => {},
      triggerActivePendingReaction: () => {
        const cur = tourStore.getState();
        if (cur.pendingReaction?.kind === "combat_scatter") {
          tourStore.applyMatchStateMutation((draft) => {
            draft.pendingReaction = null;
          });
          return true;
        }
        return false;
      },
      executeCombatStep: () => {
        const snap = tourCtrl.getSnapshot();
        if (snap.stepIndex === 0) {
          // Simulate Stage A scatter pause with animations in flight
          animBusy = true;
          tourStore.applyMatchStateMutation((draft) => {
            draft.pendingReaction = {
              id: "rx_scatter_test",
              kind: "combat_scatter",
              awaitingSide: "south",
              sourceUnitId: snap.step!.actorId,
              createdTurn: 1,
              payload: {},
            } as unknown as MatchState["pendingReaction"];
          });
          return true;
        }
        if (snap.step?.followUp && snap.subStepIndex === 0) {
          // Simulate Part 1 resolve with animations in flight
          animBusy = true;
          return true;
        }
        return true;
      },
    };

    const tourCtrl = new BenchTourController(tourStore, driver, {
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    tourCtrl.startBench("fx_showcase");
    assert.equal(fitBoardCalls, 1, "startBench(fx_showcase) must call fitBoardToViewport() once");
    assert.equal(focusPointCalls, 0, "fx_showcase must never zoom/pan per station via focusCamera()");

    // Verify ShowcaseAutoPlayer starts with 1000ms stationEntryHoldMs and gates scatter Stage A -> B on !hasActiveAnimations()
    const autoTimers = createFakeTimerHarness();
    const autoPlayer = new ShowcaseAutoPlayer({
      benchTourController: tourCtrl,
      hasActiveAnimations: () => animBusy,
      setTimer: autoTimers.setTimer,
      clearTimer: autoTimers.clearTimer,
    });
    autoPlayer.start();
    assert.deepEqual(autoTimers.peekDelays(), [1000]);

    // First tick fires Stage A scatter while animBusy=true -> autoPlayer polls at animationPollIntervalMs instead of immediately resolving Stage B
    autoTimers.flushNext();
    assert.equal(tourStore.getState().pendingReaction?.kind, "combat_scatter");
    assert.equal(
      autoTimers.peekDelays()[0],
      SHOWCASE_AUTO_TIMINGS_MS.animationPollIntervalMs,
      "Scatter Stage A -> B must poll while hasActiveAnimations() is true"
    );

    // While animBusy=true, polling keeps waiting
    autoTimers.flushNext();
    assert.equal(tourStore.getState().pendingReaction?.kind, "combat_scatter");

    // Once primary FX settle (animBusy=false), next poll schedules scatterStageBSettleMs (250ms), then resolves Stage B
    animBusy = false;
    autoTimers.flushNext();
    assert.equal(
      autoTimers.peekDelays()[0],
      SHOWCASE_AUTO_TIMINGS_MS.scatterStageBSettleMs
    );
    autoTimers.flushNext();
    assert.equal(tourStore.getState().pendingReaction, null);
    autoPlayer.stop();

    // Verify BenchTourController gates followUp Part 1 -> Part 2 arming on !hasActiveAnimations() + 350ms
    // Pick a combat-type followUp station (e.g. Black Grail Bio-Rush or Bell-Shrapnel & FUMBLE)
    const followUpIdx = showcase.tourSteps.findIndex(
      (s: ProvingGroundTourStep) =>
        Boolean(s.followUp) &&
        (s.kind.type === "shoot" || s.kind.type === "melee" || s.kind.type === "spell")
    );
    assert.ok(followUpIdx >= 0, "fx_showcase must include at least one combat followUp 2-part station");
    tourCtrl.arm(followUpIdx);
    assert.equal(focusPointCalls, 0, "Jumping stations on fx_showcase must keep stationary full-board framing");

    animBusy = false;
    tourCtrl.handleSpace(); // triggers Part 1 resolve -> sets animBusy = true
    assert.equal(tourCtrl.isPendingFollowUpTransition(), true);
    assert.equal(tourCtrl.getSnapshot().subStepIndex, 0);

    // Poll while animBusy=true -> still Part 1
    timers.flushNext();
    assert.equal(tourCtrl.isPendingFollowUpTransition(), true);

    // Primary FX settle -> schedules 350ms breathe beat -> then arms Part 2!
    animBusy = false;
    timers.flushNext();
    assert.equal(timers.peekDelays()[0], BENCH_TOUR_FOLLOWUP_BREATHE_MS);
    timers.flushNext();
    assert.equal(tourCtrl.isPendingFollowUpTransition(), false);
    assert.equal(tourCtrl.getSnapshot().subStepIndex, 1);
  });

  it("4. Deliverable 4: Preserves headless Node FX speed default 'instant' (0ms), zero ruleset/scenario IDs in src/engine/**, zero user-facing 'AI' labels, and zero circular imports across src/**", () => {
    resetFxSpeedController({ hasWindow: false });
    assert.equal(getFxSpeedMode(), "instant");
    assert.equal(getFxDurationMultiplier(), 0);

    const collectTsFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTsFiles(full));
        else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };

    // 4A. Strict rules-agnostic src/engine/** boundary
    const engineFiles = collectTsFiles(path.join(REPO_ROOT, "src", "engine"));
    const forbiddenEngineRe =
      /\b(?:fc_[a-z0-9_]+|md_[a-z0-9_]+|eq_[a-z0-9_]+|up_[a-z0-9_]+|fx_showcase|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|fields_of_glory|the_high_ground|great_war)\b/;
    for (const file of engineFiles) {
      const src = fs.readFileSync(file, "utf8");
      const m = src.match(forbiddenEngineRe);
      assert.equal(
        m,
        null,
        `Engine file ${path.relative(REPO_ROOT, file)} leaked ruleset/scenario ID "${m?.[0]}"`
      );
    }

    // 4B. Zero user-facing "AI" strings in M7F.5c modified UI files
    const uiFiles = [
      "src/ui/gloriousDeedsOverlay.ts",
      "src/ui/xcomHoverCard.ts",
      "src/ui/showcaseAutoPlayer.ts",
      "src/ui/benchTourBar.ts",
      "src/ui/bottomHudClearance.ts",
      "src/ui/activationBar.ts",
      "src/ui/combatPanel.ts",
    ];
    for (const rel of uiFiles) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      // Strip single-line and block comments before scanning string literals
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      const badLabel = stripped.match(/["'`][^"'`\n]*\bAI\b[^"'`\n]*["'`]/);
      assert.equal(
        badLabel,
        null,
        `UI file ${rel} contains forbidden user-facing "AI" label: ${badLabel?.[0]}`
      );
    }

    // 4C. Zero circular value imports across src/** (excluding top-level rulesets/v1_0/index.ts barrel)
    const allSrcFiles = collectTsFiles(path.join(REPO_ROOT, "src"));
    const barrelIndexPath = path.normalize(
      path.join(REPO_ROOT, "src", "rulesets", "v1_0", "index.ts")
    );
    const srcSet = new Set(allSrcFiles.map((f) => path.normalize(f)));
    const graph = new Map<string, string[]>();
    const importRe =
      /(?:^|\n)\s*(import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["'](\.[^"']+)["']/g;

    for (const file of allSrcFiles) {
      const norm = path.normalize(file);
      if (norm === barrelIndexPath) continue;
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(src)) !== null) {
        const base = path.resolve(path.dirname(file), m[2]);
        const candidates = [
          `${base}.ts`,
          path.join(base, "index.ts"),
          base,
        ].map((p) => path.normalize(p));
        const resolved = candidates.find(
          (c) => srcSet.has(c) && c !== barrelIndexPath
        );
        if (resolved) deps.push(resolved);
      }
      graph.set(norm, deps);
    }

    const color = new Map<string, number>();
    const stack: string[] = [];
    const dfs = (node: string): string[] | null => {
      color.set(node, 1);
      stack.push(node);
      for (const next of graph.get(node) ?? []) {
        const c = color.get(next) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(next);
          return [...stack.slice(idx), next];
        }
        if (c === 0) {
          const cyc = dfs(next);
          if (cyc) return cyc;
        }
      }
      stack.pop();
      color.set(node, 2);
      return null;
    };

    for (const node of graph.keys()) {
      if ((color.get(node) ?? 0) === 0) {
        const cyc = dfs(node);
        assert.equal(
          cyc,
          null,
          `Circular value import detected: ${cyc?.map((p) => path.relative(REPO_ROOT, p)).join(" -> ")}`
        );
      }
    }
  });
});
