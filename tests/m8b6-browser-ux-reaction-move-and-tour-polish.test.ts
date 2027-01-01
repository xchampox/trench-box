import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  collectDeployedUnitScreenRects,
  type CanvasRenderContext,
} from "../src/engine/canvas/labelDecollision";
import {
  drawMovementAndThreatContours,
  renderSortedUnitTokens,
} from "../src/engine/canvas/drawUnits";
import { drawDynamicFirstMovementRing } from "../src/engine/canvas/overlays/drawThreatOverlays";
import {
  collectMatchStateUnitLoSOccluders,
  isUnitOnBattlefield,
} from "../src/engine/geometry";
import { hasPendingInterrupt, pushInterruptFrame } from "../src/engine/interruptStack";
import { computeReinforcementRailAnalysis } from "../src/engine/matchLoop";
import { MovementContourCache } from "../src/engine/movementContour";
import { EngineStore } from "../src/engine/state";
import {
  isUnitOnBattlefield as isUnitOnBattlefieldFromTypes,
  type UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildDirectionalForcedMoveFrame,
  buildSkirmisherRepositionFrame,
  buildUnitSpatialOverlaySpec,
  CLAIM_NO_MANS_LAND_SCENARIO,
  extractUnitCombatActions,
  getActiveInterruptFrame,
  getEligibleSinDonors,
  getProvingGroundBench,
  getTourStepFollowUps,
  isPendingMultiStepCombatReaction,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { ActivationBar } from "../src/ui/activationBar";
import {
  BenchTourController,
  validateBenchTourStepWithStore,
} from "../src/ui/benchTourBar";
import { CombatPanel } from "../src/ui/combatPanel";
import {
  clampAndEvaluateDirectionalForcedMoveForUI,
  clampAndValidateInterruptEvadePickForUI,
  computeInterrupt2D6OddsSummary,
  computeInterruptRollAutoCloseDelayMs,
} from "../src/ui/combatPanel/interruptChoiceBar";
import { RightSidebar } from "../src/ui/rightSidebar";

/* ============================================================================
 * Minimal Self-Contained Headless DOM Harness (Concurrency-Safe, Zero Network)
 * ========================================================================== */

class StubClassList {
  private set = new Set<string>();
  private owner: StubElement;
  constructor(owner: StubElement) {
    this.owner = owner;
  }
  _syncFrom(raw: string): void {
    this.set = new Set(raw.split(/\s+/).filter(Boolean));
  }
  private _syncTo(): void {
    this.owner._className = [...this.set].join(" ");
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
    this._syncTo();
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this._syncTo();
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this._syncTo();
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link"]);

function decodeHtml(raw: string): string {
  return raw
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"');
}

function parseAttrs(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    out[m[1]] = decodeHtml(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

function parseHtmlInto(parent: StubElement, html: string): void {
  parent.children = [];
  parent.childNodes = [];
  const stack: StubElement[] = [parent];
  const tokenRe =
    /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = parseAttrs(m[3] || "");
      const selfClosing = Boolean(m[4]) || VOID_TAGS.has(tag);
      const el = new StubElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "id") el.id = v;
        else if (k === "class") el.className = v;
        else if (k === "value") el.value = v;
        else if (k === "checked") el.checked = true;
        else if (k === "selected") {
          el.setAttribute(k, v);
          const selParent = stack[stack.length - 1];
          if (selParent && selParent.tagName === "SELECT") {
            selParent.value = el.value;
          }
        } else if (k === "disabled") {
          el.disabled = true;
          el.setAttribute(k, v);
        } else {
          el.setAttribute(k, v);
        }
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) stack.push(el);
    } else if (m[5]) {
      stack[stack.length - 1].childNodes.push(decodeHtml(m[5]));
    }
  }
}

function matchesSelector(el: StubElement, selector: string): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.includes(",")) {
    return sel.split(",").some((p) => matchesSelector(el, p));
  }
  if (/\s+/.test(sel)) {
    const parts = sel.split(/\s+/);
    if (!matchesSelector(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let ok = false;
      while (cur) {
        if (matchesSelector(cur, parts[i])) {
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
  let rest = sel;
  const tagMatch = rest.match(/^([a-zA-Z0-9-]+)/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g;
  let am: RegExpExecArray | null;
  while ((am = attrRe.exec(rest)) !== null) {
    const attrName = am[1];
    const attrVal = am[2] ?? am[3] ?? am[4];
    const actual = el.getAttribute(attrName);
    if (actual === null) return false;
    if (attrVal !== undefined && actual !== attrVal) return false;
  }
  rest = rest.replace(attrRe, "");
  const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch && el.id !== idMatch[1]) return false;
  const classMatches = rest.match(/\.([a-zA-Z0-9_-]+)/g) ?? [];
  for (const cm of classMatches) {
    if (!el.classList.contains(cm.slice(1))) return false;
  }
  return true;
}

class StubElement {
  tagName: string;
  id = "";
  _className = "";
  classList: StubClassList;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      this.style[k] = v;
    }) as unknown as string,
  };
  children: StubElement[] = [];
  childNodes: Array<StubElement | string> = [];
  parentElement: StubElement | null = null;
  value = "";
  min = "";
  max = "";
  checked = false;
  disabled = false;
  scrollTop = 0;
  listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new StubClassList(this);
  }

  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = v;
    this.classList._syncFrom(v);
  }

  get firstChild(): StubElement | null {
    return this.children[0] ?? null;
  }
  get firstElementChild(): StubElement | null {
    return this.children[0] ?? null;
  }

  get innerHTML(): string {
    return this.childNodes
      .map((n) => (typeof n === "string" ? n : `<${n.tagName.toLowerCase()}>${n.innerHTML}</${n.tagName.toLowerCase()}>`))
      .join("");
  }
  set innerHTML(html: string) {
    parseHtmlInto(this, html);
  }

  get textContent(): string {
    return this.childNodes
      .map((n) => (typeof n === "string" ? n : n.textContent))
      .join("");
  }
  set textContent(txt: string) {
    this.children = [];
    this.childNodes = [txt];
  }

  appendChild(child: StubElement): StubElement {
    child.parentElement = this;
    this.children.push(child);
    this.childNodes.push(child);
    return child;
  }

  insertBefore(child: StubElement, ref: StubElement | null): StubElement {
    child.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) {
      this.children.splice(idx, 0, child);
      const nIdx = this.childNodes.indexOf(ref!);
      if (nIdx >= 0) this.childNodes.splice(nIdx, 0, child);
      else this.childNodes.unshift(child);
    } else {
      this.children.unshift(child);
      this.childNodes.unshift(child);
    }
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
    this.parentElement = null;
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === "id") this.id = v;
    if (k === "class") this.className = v;
    if (k === "min") this.min = v;
    if (k === "max") this.max = v;
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }

  removeAttribute(k: string): void {
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
  }

  getAttribute(k: string): string | null {
    if (k === "id") return this.id || null;
    if (k === "class") return this._className || null;
    if (k === "disabled") return this.disabled ? "" : null;
    return this.attributes.has(k) ? this.attributes.get(k)! : null;
  }

  hasAttribute(k: string): boolean {
    return this.getAttribute(k) !== null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn)
    );
  }

  dispatchEvent(ev: { type: string; target?: unknown; currentTarget?: unknown; stopPropagation?: () => void; preventDefault?: () => void }): boolean {
    const eventObj = {
      ...ev,
      target: ev.target ?? this,
      currentTarget: this,
      stopPropagation: ev.stopPropagation ?? (() => {}),
      preventDefault: ev.preventDefault ?? (() => {}),
    };
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) {
      fn(eventObj);
    }
    return true;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click" });
  }

  querySelectorAll<T = StubElement>(selector: string): T[] {
    const out: StubElement[] = [];
    const walk = (node: StubElement): void => {
      for (const ch of node.children) {
        if (matchesSelector(ch, selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out as unknown as T[];
  }

  querySelector<T = StubElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  closest(selector: string): StubElement | null {
    let cur: StubElement | null = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
  }
}

function installDomHarness(): {
  stage: StubElement;
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const stage = new StubElement("div");
  stage.id = "canvas-stage";
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  (globalThis as Record<string, unknown>).document = {
    body: stage,
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type) ?? [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type);
      if (!arr) return;
      docListeners.set(type, arr.filter((f) => f !== fn));
    },
  };
  (globalThis as Record<string, unknown>).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
    location: { search: "", href: "http://localhost/" },
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: false }),
  };
  return {
    stage,
    cleanup: () => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
      if (prevWin === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWin;
      }
    },
  };
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return new Proxy(
    {
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      quadraticCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      setLineDash: noop,
      fillText: noop,
      strokeText: noop,
      measureText: (txt: string) => ({ width: txt.length * 6 }),
      createRadialGradient: () => grad,
      createLinearGradient: () => grad,
      globalAlpha: 1,
      lineWidth: 1,
      fillStyle: "#000",
      strokeStyle: "#000",
      font: "",
      textAlign: "center",
      textBaseline: "middle",
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    }
  ) as unknown as CanvasRenderingContext2D;
}

function makeStubRenderContext(store: EngineStore): CanvasRenderContext {
  return {
    store,
    cssWidth: 1200,
    cssHeight: 800,
    pxPerInch: 20,
    offsetX: 100,
    offsetY: 50,
    hovered: null,
    hoveredVertex: null,
    dragState: null,
    lastCursorWorld: null,
    highlightedPartnerUnitId: null,
    highlightedPartnerAnchorUnitId: null,
    worldToScreen: (wx: number, wy: number) => ({
      x: 100 + wx * 20,
      y: 50 + (36 - wy) * 20,
    }),
    callbacks: {
      getUnitOverlaySpec: (uid) =>
        buildUnitSpatialOverlaySpec(
          store.getState(),
          store.getRuleset(),
          uid,
          store.getForcedMoveConfig()
        ),
    },
  } as unknown as CanvasRenderContext;
}

/* ============================================================================
 * Deliverable 1: `isUnitOnBattlefield` Exclusion & Stowed Prisoner Readout
 * ========================================================================== */

describe("M8B.6 Deliverable 1 — Rules-Agnostic isUnitOnBattlefield & Stowed Exclusion", () => {
  it("1A. isUnitOnBattlefield re-exported cleanly from types & geometry handles deployed, OoA, and stowedInUnitId", () => {
    assert.equal(isUnitOnBattlefield, isUnitOnBattlefieldFromTypes);
    assert.equal(isUnitOnBattlefield(null), false);
    assert.equal(isUnitOnBattlefield(undefined), false);
    assert.equal(
      isUnitOnBattlefield({ deployed: true, outOfAction: false, stowedInUnitId: null }),
      true
    );
    assert.equal(
      isUnitOnBattlefield({ deployed: false, outOfAction: false, stowedInUnitId: null }),
      false
    );
    assert.equal(
      isUnitOnBattlefield({ deployed: true, outOfAction: true, stowedInUnitId: null }),
      false
    );
    assert.equal(
      isUnitOnBattlefield({ deployed: true, outOfAction: false, stowedInUnitId: "se_1" }),
      false
    );
    assert.equal(
      isUnitOnBattlefield(
        { flags: ["down"], stowedInUnitId: null },
        v1_0Ruleset.statusFlags
      ),
      true
    );
    assert.equal(
      isUnitOnBattlefield(
        { flags: ["ooa"], stowedInUnitId: null },
        v1_0Ruleset.statusFlags
      ),
      false
    );
    assert.equal(
      isUnitOnBattlefield(
        { flags: [], stowedInUnitId: "carrier_1" },
        v1_0Ruleset.statusFlags
      ),
      false
    );
  });

  it("1B. Devoured stowed model vanishes from drawAllUnits, labelDecollision, LoS blockers, engagement, reinforcement rails & targeting while preserving Down Initiative/Morale, Goetic donor fuel & PlayModeDatasheet readout", () => {
    const bench = getProvingGroundBench("mechanics_v0_2");
    assert.ok(bench);
    const step13 = bench.tourSteps[12];
    const baseState = step13.buildStepState!(8413);
    const seId = step13.actorId;
    const htId =
      step13.kind.type === "special_action" ? step13.kind.targetId! : "";
    assert.ok(seId && htId);

    // Start Sin Eater activation and Devour [HT1]
    const started = applyMatchAction(
      baseState,
      { type: "start_activation", side: "south", unitId: seId },
      v1_0Ruleset
    );
    assert.equal(started.ok, true);
    const devoured = applyMatchAction(
      started.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: seId,
        actionId: "devour_the_guilty",
        targetUnitId: htId,
        manualActionDice: [6, 6],
      },
      v1_0Ruleset
    );
    assert.equal(devoured.ok, true, devoured.ok ? "" : devoured.reason);
    const st = devoured.state;
    const stowedU = st.units[htId];
    assert.equal(stowedU.stowedInUnitId, seId);
    assert.equal(
      isUnitOnBattlefield(stowedU, v1_0Ruleset.statusFlags),
      false,
      "Stowed unit must report isUnitOnBattlefield === false"
    );

    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(st);

    // 1. Canvas renderSortedUnitTokens & labelDecollision exclude stowed [HT1]
    const rc = makeStubRenderContext(store);
    const drawnUnits = renderSortedUnitTokens(rc, createNoopCanvasCtx(), st, null);
    assert.equal(
      drawnUnits.some((d) => d.profile.id === htId),
      false,
      "renderSortedUnitTokens must NOT render stowed unit token/markers/z-pill"
    );
    assert.equal(
      drawnUnits.some((d) => d.profile.id === seId),
      true,
      "Host Sin Eater must remain rendered"
    );

    const screenRects = collectDeployedUnitScreenRects(rc, st);
    assert.equal(
      screenRects.some((r) => r.id === htId),
      false,
      "collectDeployedUnitScreenRects must exclude stowed unit"
    );

    // 2. LoS body-core occluders & active unit footprints exclude stowed [HT1]
    const losOccluders = collectMatchStateUnitLoSOccluders(
      st,
      v1_0Ruleset.statusFlags
    );
    assert.equal(
      losOccluders.some((o) => o.id === htId),
      false,
      "Stowed unit must not block 2.5D LoS"
    );
    const activeFootprints = store.getActiveUnitFootprints();
    assert.equal(
      activeFootprints.some((fp) => fp.id === htId),
      false,
      "Stowed unit must not occupy collision/engagement footprint"
    );

    // 3. Reinforcement rail > 8" enemy exclusion ignores stowed enemy
    const southReinProf: UnitProfile = {
      ...st.rosters.south.profiles[0],
      id: "test_reinf_south",
      code: "RF1",
      base: { kind: "round", mm: 32 },
    };
    const rail = computeReinforcementRailAnalysis(
      st,
      v1_0Ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO,
      southReinProf,
      0,
      { allFourEdges: true }
    );
    assert.equal(
      rail.exclusionDiscs.some((d) => d.unitId === htId),
      false,
      "Stowed enemy must not project >8\" reinforcement exclusion ring"
    );

    // 4. Cannot target stowed unit with combat actions
    const seActs = extractUnitCombatActions(st, v1_0Ruleset, seId, {
      ignoreActivationLocks: true,
    });
    if (seActs.length > 0) {
      const prev = buildCombatPreviewContext({
        state: st,
        ruleset: v1_0Ruleset,
        attackerId: seId,
        action: seActs[0],
        targetUnitId: htId,
      });
      assert.equal(
        Boolean(prev?.legality.legal),
        false,
        "Stowed unit must not be a legal combat target"
      );
    }

    // 5. RAW v1.1 preserved: stowed unit still counts as Down for Initiative & Morale, and remains a Goetic donor!
    const northStanding = CLAIM_NO_MANS_LAND_SCENARIO.countStandingForInitiative(
      st,
      v1_0Ruleset,
      "north"
    );
    assert.equal(northStanding.count, 0, "Stowed North unit counts as Down (0 standing)");
    const moraleNorth = CLAIM_NO_MANS_LAND_SCENARIO.evaluateMorale(
      st,
      v1_0Ruleset,
      "north"
    );
    assert.equal(
      moraleNorth.downWeight,
      1,
      "Stowed North unit must count as Down toward Morale check"
    );
    assert.equal(
      moraleNorth.requiresMoraleCheck,
      true,
      "Single stowed North unit triggers Morale check"
    );
    const donors = getEligibleSinDonors(st, v1_0Ruleset, "south", seId);
    assert.ok(
      donors.some((d) => d.unitId === seId || d.unitId === htId),
      "Sin Eater / stowed victim remains eligible Goetic donor pool"
    );

    // 6. PlayModeDatasheet renders compact prisoner readout row on host Sin Eater
    const harness = installDomHarness();
    try {
      store.selectEntity({ kind: "unit", id: seId }, { forceFocus: true });
      const rsContainer = document.createElement("div");
      new RightSidebar(rsContainer, store, {
        onToast: () => {},
        onPanToUnit: () => {},
      });
      const stowedWrap = rsContainer.querySelector("#ui-unit-stowed-wrap");
      assert.ok(stowedWrap, "Expected #ui-unit-stowed-wrap inside PlayModeDatasheet");
      assert.equal(
        stowedWrap.classList.contains("hidden"),
        false,
        "Stowed prisoner readout row must be visible when inspecting carrier"
      );
      assert.match(
        stowedWrap.textContent,
        /🦷 Stowed: \[HT1\] Heretic Trooper \(\d+\/6 🩸/,
        "Prisoner readout row must format stowed victim code, name, and Blood/6"
      );
    } finally {
      harness.cleanup();
    }
  });
});

/* ============================================================================
 * Deliverable 2: Ray-Clamped Reaction Canvas Movement & Overlay Suppression
 * ========================================================================== */

describe("M8B.6 Deliverable 2 — Ray-Clamped Reaction Canvas Movement & Overlay Suppression", () => {
  it("2A. Out-of-range clicks/drags on SKIRMISHER evade & Puppet Master ray clamp smoothly with 0 error toasts and emit full-base moveGhostPreview", () => {
    const harness = installDomHarness();
    try {
      // 1. SKIRMISHER Evade Station 5
      const bench = getProvingGroundBench("mechanics_v0_2")!;
      const st5 = bench.tourSteps[4].buildStepState!(8405);
      const hpId = bench.tourSteps[4].actorId;
      const azId = bench.tourSteps[4].focusTargetId!;
      const azProf = st5.rosters.north.profiles.find((p) => p.id === azId)!;
      const hpProf = st5.rosters.south.profiles.find((p) => p.id === hpId)!;
      pushInterruptFrame(
        st5,
        buildSkirmisherRepositionFrame({
          frameId: "int_skirm_test",
          dedupKey: "skirm_test",
          targetProfile: azProf,
          chargerProfile: hpProf,
          chargeAllowanceInches: 10,
          rolledAllowanceInches: 3,
        })
      );

      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(st5);
      const errorToasts: string[] = [];
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: (msg, tone) => {
          if (tone === "error") errorToasts.push(msg);
        },
      });
      const bar = new ActivationBar(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });
      assert.ok(bar);

      // ActivationBar is locked & dimmed with zero title attributes while interrupt owns Priority 0
      const actBarEl = harness.stage.querySelector("#activation-bar");
      assert.equal(
        actBarEl?.classList.contains("is-interrupt-locked"),
        true,
        "ActivationBar must carry .is-interrupt-locked while interrupt is pending"
      );
      assert.equal(
        actBarEl?.querySelectorAll("[title]").length ?? 0,
        0,
        "ActivationBar must strip [title] tooltips while interrupt-locked to prevent hover bleed"
      );

      // Active-unit movement rings must be suppressed while interrupt is pending
      const ctx = createNoopCanvasCtx();
      let drewAnyPath = false;
      (ctx as unknown as { stroke: () => void }).stroke = () => {
        drewAnyPath = true;
      };
      drawDynamicFirstMovementRing(
        makeStubRenderContext(store),
        ctx,
        new MovementContourCache(),
        null
      );
      drawMovementAndThreatContours(makeStubRenderContext(store), ctx, null);
      assert.equal(
        drewAnyPath,
        false,
        "Active-unit Move/Move+Dash/Charge rings must be suppressed while hasPendingInterrupt is true"
      );

      // Click WAY outside 3" range (e.g. 15" North) -> clamps smoothly along ray, 0 error toasts!
      const farOutPoint = { x: 18.0, y: 34.5 };
      const clamped = clampAndValidateInterruptEvadePickForUI({
        state: st5,
        ruleset: v1_0Ruleset,
        frame: getActiveInterruptFrame(st5)!,
        worldPoint: farOutPoint,
      });
      assert.equal(clamped.ok, true, "Out-of-range evade click must clamp to a legal spot");
      assert.equal(clamped.clamped, true);
      assert.ok(
        Math.hypot(clamped.x - st5.units[azId].x, clamped.y - st5.units[azId].y) <= 3.05,
        "Clamped evade landing must be within rolled 3\" allowance"
      );

      assert.equal(
        panel.handleCanvasPick({ unitId: null, worldPoint: farOutPoint }),
        true
      );
      assert.equal(
        errorToasts.length,
        0,
        "Out-of-range evade canvas staging must fire 0 red error toasts"
      );
      const staged = panel.getStagedInterruptEvadeDestination();
      assert.ok(staged, "Clamped evade destination must be staged");

      const spec = panel.buildCanvasOverlaySpec(null, farOutPoint);
      assert.ok(spec?.moveGhostPreview, "Evade overlay must emit full-base moveGhostPreview");
      assert.equal(spec.moveGhostPreview.unitId, azId);
      assert.equal(spec.moveGhostPreview.showEnemyExclusionRings, true);
      assert.equal(spec.moveGhostPreview.allowanceRing?.includeBaseRadius, true);

      // 2. Puppet Master Directional Forced Move (5" ray)
      const st10 = bench.tourSteps[9].buildStepState!(8410);
      const yfId = bench.tourSteps[9].focusTargetId!;
      const casterId = bench.tourSteps[9].actorId;
      const yfProf = st10.rosters.south.profiles.find((p) => p.id === yfId)!;
      const casterProf = st10.rosters.north.profiles.find((p) => p.id === casterId)!;
      pushInterruptFrame(
        st10,
        buildDirectionalForcedMoveFrame({
          frameId: "int_puppet_test",
          dedupKey: "puppet_test",
          controllerSide: "north",
          actorProfile: casterProf,
          movedProfile: yfProf,
          maxInches: 5,
          sourceLabel: "Puppet Master",
        })
      );
      store.replaceMatchState(st10);

      const farForcedPoint = { x: 21.0, y: 33.0 };
      const forcedClamped = clampAndEvaluateDirectionalForcedMoveForUI({
        state: st10,
        ruleset: v1_0Ruleset,
        movedUnitId: yfId,
        maxInches: 5,
        worldPoint: farForcedPoint,
      });
      assert.equal(forcedClamped.ok, true);
      assert.equal(forcedClamped.clamped, true);
      assert.ok(forcedClamped.spentInches <= 5.05);

      panel.handleCanvasPick({ unitId: null, worldPoint: farForcedPoint });
      assert.equal(errorToasts.length, 0, "Out-of-range Puppet Master drag must fire 0 error toasts");
      const forcedSpec = panel.buildCanvasOverlaySpec(null, farForcedPoint);
      assert.ok(forcedSpec?.moveGhostPreview);
      assert.equal(forcedSpec.moveGhostPreview.unitId, yfId);
      assert.equal(forcedSpec.moveGhostPreview.allowanceRing?.radiusInches, 5);
    } finally {
      harness.cleanup();
    }
  });
});

/* ============================================================================
 * Deliverable 3: interruptChoiceBar Odds, Labeled Physical D6s & Outcome Banner
 * ========================================================================== */

describe("M8B.6 Deliverable 3 — interruptChoiceBar 3-Zone Odds & Rolled-Dice Banner", () => {
  it("3A. Black Grail Shield renders labeled Physical D6s, muted 0 Blood chip, live 2D6 odds & post-roll dice banner (0ms in Node)", () => {
    assert.equal(computeInterruptRollAutoCloseDelayMs("1x"), 1400);
    assert.equal(computeInterruptRollAutoCloseDelayMs("2x"), 700);
    assert.equal(computeInterruptRollAutoCloseDelayMs("instant"), 0);

    const baseOdds = computeInterrupt2D6OddsSummary({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
      ruleTag: "black_grail_shield",
    });
    assert.match(baseOdds.poolLabel, /🎲 2D6/);
    assert.match(baseOdds.badgesText, /7–11 \(-2D\) 56%|7–11 \(-2D\) 55%/);
    assert.match(baseOdds.badgesText, /12\+ \(Auto-Miss\) 3%/);

    const silverOdds = computeInterrupt2D6OddsSummary({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 0,
      usePieceOfSilver: true,
      ruleTag: "black_grail_shield",
    });
    assert.ok(
      silverOdds.passProb > baseOdds.passProb,
      "Piece of Silver [6] must increase pre-roll 2D6 success odds"
    );

    const harness = installDomHarness();
    try {
      const bench = getProvingGroundBench("mechanics_v0_2")!;
      const st7 = bench.tourSteps[6].buildStepState!(8407);
      const slId = bench.tourSteps[6].actorId;
      const pkId = bench.tourSteps[6].focusTargetId!;
      const started = applyMatchAction(
        st7,
        { type: "start_activation", side: "south", unitId: slId },
        v1_0Ruleset
      );
      assert.equal(started.ok, true);
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(started.state);

      const toasts: string[] = [];
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: (msg) => toasts.push(msg),
      });

      // Fire Silahdar Jezzail at Plague Knight -> pauses on Black Grail Shield
      const act = extractUnitCombatActions(
        started.state,
        v1_0Ruleset,
        slId
      ).find((a) => a.sourceId === "eq_jezzail")!;
      const res = startMultiStepCombatSubAttack({
        state: started.state,
        ruleset: v1_0Ruleset,
        attackerId: slId,
        action: act,
        targetUnitId: pkId,
      });
      assert.equal(res.stage, "interrupt");
      store.replaceMatchState(res.state);

      const panelEl = panel.getRootEl();
      const manualBtn = panelEl.querySelector("#cbt-int-manual-toggle");
      assert.ok(manualBtn);
      assert.match(
        manualBtn.textContent,
        /🎲 Physical D6s/,
        "Physical dice toggle must be clearly labeled '🎲 Physical D6s'"
      );
      assert.ok(
        panelEl.querySelector("[data-muted-opp-blood='0']"),
        "0 opponent Blood must render as a compact muted '0 🩸' chip"
      );
      const oddsEl = panelEl.querySelector(".cbt-int-odds-strip");
      assert.ok(oddsEl, "Rollable 2D6 interrupt must show live odds strip");
      assert.match(oddsEl.textContent, /7–11 \(-2D\)/);
      assert.match(oddsEl.textContent, /12\+ \(Auto-Miss\)/);

      // Toggle Physical D6s and enter 5,4 (= 9 -> -2 DICE pass!)
      manualBtn.click();
      const manualInput = panelEl.querySelector<HTMLInputElement>("#cbt-int-manual-input");
      assert.ok(manualInput);
      manualInput.value = "5,4";
      manualInput.dispatchEvent({ type: "input" } as unknown as Event);

      const rollBtn = panelEl.querySelector<HTMLButtonElement>("#cbt-interrupt-primary-btn");
      assert.ok(rollBtn);
      rollBtn.click();

      assert.equal(
        panel.hasResolvedInterruptBanner(),
        true,
        `Expected resolved interrupt banner; toasts=${JSON.stringify(toasts)}, rollLog=${JSON.stringify(store.getState().rollLog.map(r => r.id))}, pendingInt=${Boolean(getActiveInterruptFrame(store.getState()))}`
      );
      const bannerEl = panelEl.querySelector("#cbt-int-result-banner");
      assert.ok(bannerEl, "Resolved 2D6 interrupt must render visible rolled-dice outcome banner");
      assert.equal(bannerEl.classList.contains("is-pass"), true);
      assert.match(bannerEl.textContent, /\[5\*, 4\*\] = 9/);
      assert.match(bannerEl.textContent, /→ -2 DICE/);

      // Dismissing banner cleanly clears it
      assert.equal(panel.dismissResolvedInterruptBanner(), true);
      assert.equal(panel.hasResolvedInterruptBanner(), false);
    } finally {
      harness.cleanup();
    }
  });
});

/* ============================================================================
 * Deliverables 4 & 5: Single-Button Concentrated Attack & Clickable Partner Tab
 * ========================================================================== */

describe("M8B.6 Deliverables 4 & 5 — Single-Button Concentrated Bloodbath & Clickable Partner Tab", () => {
  it("4A. Step 2 Concentrated Attack folds discount into single Bloodbath button with 0 fake-CTA pill and no ambiguous 3/4 ratio", () => {
    const harness = installDomHarness();
    try {
      const bench = getProvingGroundBench("mechanics_v0_2")!;
      const st1 = bench.tourSteps[0].buildStepState!(8401);
      const ltId = bench.tourSteps[0].actorId;
      const stId = st1.rosters.south.profiles[1].id;
      const htId = bench.tourSteps[0].focusTargetId!;

      // Start joint Fireteam activation, record Partner A [LT1] hit on [HT1], switch to [ST1]
      const started = applyMatchAction(
        st1,
        {
          type: "start_activation",
          side: "south",
          unitId: ltId,
          jointPartnerUnitId: stId,
        },
        v1_0Ruleset
      );
      assert.equal(started.ok, true);
      const draft = structuredClone(started.state);
      draft.jointActivation!.hitsInflictedByUnitId[ltId] = [htId];
      draft.activeActivation!.jointHitTargetIds = [`${ltId}:${htId}`];
      const switched = applyMatchAction(
        draft,
        { type: "switch_joint_active_unit", side: "south", unitId: stId },
        v1_0Ruleset
      );
      assert.equal(switched.ok, true);

      // Fire [ST1] Bolt Action Rifle with manual hit [6,6] -> pauses on Step 2 combat_pre_injury
      const rifle = extractUnitCombatActions(
        switched.state,
        v1_0Ruleset,
        stId
      ).find((a) => a.sourceId === "eq_boltactionrifle")!;
      const step1 = startMultiStepCombatSubAttack({
        state: switched.state,
        ruleset: v1_0Ruleset,
        attackerId: stId,
        action: rifle,
        targetUnitId: htId,
        manualActionDice: [6, 6],
      });
      assert.equal(step1.stage, "combat_pre_injury");

      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(step1.state);
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      const panelEl = panel.getRootEl();

      assert.equal(
        panelEl.querySelector(".cbt-concentrated-chip"),
        null,
        "Standalone .cbt-concentrated-chip fake CTA pill must be removed"
      );
      const bbBtn = panelEl.querySelector<HTMLButtonElement>("button[data-s2-bb]");
      assert.ok(bbBtn, "Single clickable Bloodbath toggle button must render");
      assert.equal(bbBtn.getAttribute("data-concentrated-attack"), "true");
      assert.match(
        bbBtn.textContent,
        /Bloodbath \(3🩸 → 3D6 • 🎯 Concentrated\)/,
        "Bloodbath button must cleanly display actual cost + Concentrated Attack provenance"
      );
      assert.doesNotMatch(
        bbBtn.textContent,
        /3\/\d+→/,
        "Ambiguous 3/N ratio must not appear on Bloodbath button"
      );
      assert.match(
        bbBtn.getAttribute("title") ?? "",
        /Concentrated Attack/i,
        "Hover tooltip must explain the New Antioch Fireteam Concentrated Attack discount"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("5A. JointPartnerBar uses a single clickable partner tab with 0 duplicate switch buttons across JointPartnerBar, CombatPanel & ActivationBar", () => {
    const harness = installDomHarness();
    try {
      const bench = getProvingGroundBench("mechanics_v0_2")!;
      const st14 = bench.tourSteps[13].buildStepState!(8414);
      const maId = st14.rosters.south.profiles[0].id;
      const saId = st14.rosters.south.profiles[1].id;
      const started = applyMatchAction(
        st14,
        {
          type: "start_activation",
          side: "south",
          unitId: maId,
          jointPartnerUnitId: saId,
        },
        v1_0Ruleset
      );
      assert.equal(started.ok, true);
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(started.state);

      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      new ActivationBar(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });

      // Exactly 0 redundant switch buttons
      assert.equal(harness.stage.querySelector("#cbt-joint-switch-btn"), null);
      assert.equal(harness.stage.querySelector("#act-switch-partner"), null);
      assert.equal(harness.stage.querySelector("#act-forced-active-btn"), null);

      // Single clickable partner tab inside #cbt-joint-partner-bar switches focus cleanly
      const tabBtns = harness.stage.querySelectorAll<HTMLButtonElement>(
        "#cbt-joint-partner-bar button[data-cbt-switch-to]"
      );
      assert.equal(tabBtns.length, 1, "Expected exactly 1 clickable partner tab");
      assert.equal(tabBtns[0].dataset.cbtSwitchTo, saId);
      assert.match(tabBtns[0].textContent, /⇄[\s\S]*\[SA1\][\s\S]*Ready[\s\S]*B/);
      tabBtns[0].click();
      assert.equal(
        store.getState().activeActivation?.unitId,
        saId,
        "Clicking the partner tab must switch active focus to [SA1]"
      );
      assert.ok(panel.getRootEl().querySelector("#cbt-joint-partner-bar"));
    } finally {
      harness.cleanup();
    }
  });
});

/* ============================================================================
 * Deliverable 6: 14-Station `?bench=mechanics_v0_2` Multi-Step `Space` Walkthrough
 * ========================================================================== */

describe("M8B.6 Deliverable 6 — 14-Station mechanics_v0_2 Multi-Step Space Progression", () => {
  it("6A. Walks all 14 stations via Space resolving multi-beat interrupts, Step 2 Bloodbath & followUps without premature station skips", () => {
    const bench = getProvingGroundBench("mechanics_v0_2");
    assert.ok(bench);
    assert.equal(bench.tourSteps.length, 14);

    const store = new EngineStore(v1_0Ruleset);
    // Validate all 14 base stations first
    for (const step of bench.tourSteps) {
      const check = validateBenchTourStepWithStore(store, bench, step);
      assert.equal(
        check.valid,
        true,
        `Station ${step.id} invalid: ${check.reason ?? "unknown"}`
      );
    }

    const harness = installDomHarness();
    try {
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      const bar = new ActivationBar(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });

      const tour = new BenchTourController(
        store,
        {
          armCombatStep: (step) => {
            if (step.kind.type === "shoot") {
              return panel.armForTourStep({
                actorId: step.actorId,
                mode: "shoot",
                weaponId: step.kind.weaponId,
                targetId: step.kind.targetId,
                groundPoint: step.kind.groundPoint,
              });
            }
            if (step.kind.type === "melee") {
              return panel.armForTourStep({
                actorId: step.actorId,
                mode: "melee",
                weaponId: step.kind.weaponId,
                targetId: step.kind.targetId,
              });
            }
            if (step.kind.type === "special_action") {
              return panel.armForTourStep({
                actorId: step.actorId,
                mode: "special_action",
                actionId: step.kind.actionId,
                targetId: step.kind.targetId,
              });
            }
            return false;
          },
          executeCombatStep: (opts) => panel.executeArmedAction(opts),
          armChargeStep: (step) =>
            step.kind.type === "declare_charge"
              ? bar.armChargeForTourStep(
                  step.actorId,
                  step.kind.targetId,
                  step.kind.manualBonusDice
                )
              : false,
          executeChargeStep: (step) =>
            step.kind.type === "declare_charge"
              ? bar.triggerOpenChargeRoll()
              : false,
          closeCombatPanel: () => {
            panel.close();
          },
          armLeftHandPath: () => false,
          executeLeftHandPath: () => false,
          confirmStagedMove: () => {
            const staged = store.getStagedMove();
            if (!staged) return false;
            const res = applyMatchAction(
              store.getState(),
              {
                type: "move_unit",
                side: store.findUnitProfile(staged.unitId)!.side,
                unitId: staged.unitId,
                mode: staged.dragMode === "idle" ? "move" : staged.dragMode,
                destPos: {
                  x: staged.desiredPos.x,
                  y: staged.desiredPos.y,
                  z: staged.preferredTargetZ ?? staged.startZ,
                },
              },
              v1_0Ruleset
            );
            if (!res.ok) return false;
            store.clearStagedMove();
            store.replaceMatchState(res.state);
            return true;
          },
          hasOpenStuntPrompt: () => false,
          hasPendingUnresolvedStuntPrompt: () => false,
          confirmStuntPrompt: () => false,
          dismissStuntPrompt: () => {},
          triggerActivePendingReaction: () =>
            panel.triggerPrimaryPendingReactionAction(),
          hasResolvedInterruptBanner: () => panel.hasResolvedInterruptBanner(),
          dismissResolvedInterruptBanner: () =>
            panel.dismissResolvedInterruptBanner(),
          enableStep2Bloodbath: () => panel.enableStep2BloodbathForTour(),
          focusCamera: () => {},
          openInspectorTab: () => {},
        },
        { useBrowserEntropy: false }
      );

      assert.equal(tour.startBench("mechanics_v0_2", { stepIndex: 0 }), true);

      const stationPressCounts: number[] = [];
      let sawStowedOnStation13 = false;
      let sawPurgedOnStation13 = false;
      let sawStation10SlavemasterBeat = false;
      let sawStation12PortalBeat = false;

      for (let expectedIdx = 0; expectedIdx < 14; expectedIdx += 1) {
        assert.equal(
          tour.getSnapshot().stepIndex,
          expectedIdx,
          `Expected to begin station ${expectedIdx + 1}`
        );
        const step = bench.tourSteps[expectedIdx];
        const expectedBeats = 1 + getTourStepFollowUps(step).length;
        let presses = 0;
        let maxObservedSubStep = 0;

        while (tour.getSnapshot().stepIndex === expectedIdx && presses < 20) {
          const beforeSnap = tour.getSnapshot();
          const stBefore = store.getState();
          // Verify Priority 3 cannot prematurely skip while pending interrupt/reaction/banner exists
          if (
            hasPendingInterrupt(stBefore) ||
            isPendingMultiStepCombatReaction(stBefore) ||
            panel.hasResolvedInterruptBanner()
          ) {
            assert.equal(
              beforeSnap.phase,
              "armed",
              `Station ${expectedIdx + 1} must stay armed while sub-flow is active`
            );
          }

          tour.handleSpace();
          presses += 1;

          const afterSnap = tour.getSnapshot();
          const stAfter = store.getState();
          if (afterSnap.stepIndex === expectedIdx) {
            maxObservedSubStep = Math.max(
              maxObservedSubStep,
              afterSnap.subStepIndex
            );
          }

          if (expectedIdx === 9 && afterSnap.subStepIndex >= 1) {
            sawStation10SlavemasterBeat = true;
          }
          if (expectedIdx === 11 && afterSnap.subStepIndex >= 2) {
            sawStation12PortalBeat = true;
          }
          if (expectedIdx === 12) {
            const htU = stAfter.units["pg_m8b_s13_sineater_north_1"];
            if (htU?.stowedInUnitId) sawStowedOnStation13 = true;
            if (sawStowedOnStation13 && htU && !htU.stowedInUnitId) {
              sawPurgedOnStation13 = true;
            }
          }

          // When on the final station (index 13), once resolved stop before wrapping to 0
          if (expectedIdx === 13 && afterSnap.phase === "resolved") {
            break;
          }
        }

        assert.ok(
          presses >= 2 && presses < 20,
          `Station ${expectedIdx + 1} (${step.id}) completed in ${presses} Space presses`
        );
        if (expectedBeats >= 2) {
          // Multi-beat stations advance through their follow-up beat(s)
          assert.ok(
            maxObservedSubStep >= 1 || expectedIdx === 13,
            `Station ${expectedIdx + 1} (${step.id}) must progress into followUp beat`
          );
        }
        stationPressCounts.push(presses);
      }

      assert.equal(stationPressCounts.length, 14);
      assert.equal(
        sawStation10SlavemasterBeat,
        true,
        "Station 10 must progress from Puppet Master into Slavemaster follow-up beat"
      );
      assert.equal(
        sawStation12PortalBeat,
        true,
        "Station 12 must progress into Goetic Portal ledge abduction beat"
      );
      assert.equal(
        sawStowedOnStation13,
        true,
        "Station 13 must devour [HT1] off-board (stowedInUnitId set)"
      );
      assert.equal(
        sawPurgedOnStation13,
        true,
        "Station 13 must follow up with Purge ledge drop ejecting [HT1]"
      );
    } finally {
      harness.cleanup();
    }
  });
});

/* ============================================================================
 * Architectural Invariants: 0 Circular Imports in src/** & 0 Ruleset IDs in src/engine/
 * ========================================================================== */

describe("M8B.6 Architectural Invariants — Zero Circular Imports & Strict 3-Layer Engine Boundary", () => {
  const srcRoot = path.resolve(process.cwd(), "src");

  function collectTsFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collectTsFiles(full));
      else if (entry.isFile() && full.endsWith(".ts")) out.push(full);
    }
    return out;
  }

  it("7A. 0 circular imports across src/**", () => {
    const files = collectTsFiles(srcRoot);
    const graph = new Map<string, string[]>();
    const barrelIndexPath = path.resolve(srcRoot, "rulesets/v1_0/index.ts");
    const importRe =
      /(?:^|\n)\s*(import|export)\s+(type\s+)?(\*|\{[^}]*\}|[A-Za-z0-9_$*,\s]+)\s+from\s+["'](\.[^"']+)["']/g;

    for (const f of files) {
      const content = fs.readFileSync(f, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      importRe.lastIndex = 0;
      while ((m = importRe.exec(content)) !== null) {
        const kw = m[1];
        const isTypeOnly = Boolean(m[2]);
        const clause = m[3].trim();
        const rel = m[4];
        if (isTypeOnly) continue;
        if (f === barrelIndexPath && kw === "export" && clause === "*") continue;
        const base = path.resolve(path.dirname(f), rel);
        const cand = fs.existsSync(`${base}.ts`)
          ? `${base}.ts`
          : fs.existsSync(path.join(base, "index.ts"))
          ? path.join(base, "index.ts")
          : null;
        if (cand) deps.push(cand);
      }
      graph.set(f, deps);
    }

    const color = new Map<string, 0 | 1 | 2>();
    const stack: string[] = [];
    const cycles: string[] = [];

    const dfs = (u: string): void => {
      color.set(u, 1);
      stack.push(u);
      for (const v of graph.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(v);
          cycles.push(
            stack
              .slice(idx)
              .concat(v)
              .map((p) => path.relative(srcRoot, p))
              .join(" -> ")
          );
        } else if (c === 0) {
          dfs(v);
        }
      }
      stack.pop();
      color.set(u, 2);
    };

    for (const f of files) {
      if ((color.get(f) ?? 0) === 0) dfs(f);
    }
    assert.deepEqual(cycles, [], `Circular imports detected:\n${cycles.join("\n")}`);
  });

  it("7B. 0 ruleset/faction/item/spell/scenario IDs inside src/engine/**", () => {
    const engineFiles = collectTsFiles(path.join(srcRoot, "engine"));
    const forbiddenRe = /\b(?:fc_|md_|eq_|up_|sk_|ab_|rl_)[a-z0-9_]+\b|claim_no_mans_land|from_below|supply_raid|relic_hunt|hunt_for_heroes|fields_of_glory|the_high_ground/g;
    const violations: string[] = [];
    for (const f of engineFiles) {
      const content = fs.readFileSync(f, "utf8");
      const matches = content.match(forbiddenRe);
      if (matches && matches.length > 0) {
        violations.push(`${path.relative(srcRoot, f)}: ${[...new Set(matches)].join(", ")}`);
      }
    }
    assert.deepEqual(
      violations,
      [],
      `Ruleset IDs leaked into src/engine/:\n${violations.join("\n")}`
    );
  });
});
