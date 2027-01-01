import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  BattlefieldCanvas,
  drawHighlightedPartnerLocator,
  PARTNER_LOCATOR_THEME,
  type CanvasRenderContext,
} from "../src/engine/canvas";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  MatchState,
  Side,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  formatBotActivationStepLabel,
  formatInjuryOutcomeBadge,
  formatToastActionOutcome,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { ActivationBar } from "../src/ui/activationBar";
import {
  AssistToast,
  computeStuntAutoCloseDelayMs,
  isStuntOutcomeFailure,
  STUNT_AUTO_CLOSE_BASE_MS,
} from "../src/ui/assistToast";
import { mountJointPartnerBarInPanel } from "../src/ui/combatPanel/jointPartnerBar";
import { RightSidebar } from "../src/ui/rightSidebar";
import { TurnHud } from "../src/ui/turnHud";

/* ============================================================================
 * Self-Contained Headless DOM Harness (preserves exact inline text node order)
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
        else if (k === "disabled") {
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
  const partRe =
    /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  let pm: RegExpExecArray | null;
  while ((pm = partRe.exec(rest)) !== null) {
    if (pm[1]) {
      if (el.id !== pm[1]) return false;
    } else if (pm[2]) {
      if (!el.classList.contains(pm[2])) return false;
    } else if (pm[3]) {
      const k = pm[3];
      const v = pm[4] ?? pm[5] ?? pm[6];
      if (!(k in el._attrs)) return false;
      if (v !== undefined && el._attrs[k] !== v) return false;
    }
  }
  return true;
}

class StubElement {
  tagName: string;
  id = "";
  _className = "";
  classList: StubClassList;
  _attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> & { setProperty?: (k: string, v: string) => void };
  children: StubElement[] = [];
  childNodes: Array<StubElement | string> = [];
  parentElement: StubElement | null = null;
  parentNode: StubElement | null = null;
  _innerHTML = "";
  value = "";
  checked = false;
  disabled = false;
  title = "";
  width = 1000;
  height = 700;
  offsetWidth = 300;
  offsetHeight = 40;
  scrollTop = 0;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new StubClassList(this);
    const styleObj: Record<string, unknown> = {
      setProperty: (k: string, v: string) => {
        styleObj[k] = v;
      },
    };
    this.style = styleObj as StubElement["style"];
  }
  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = String(val || "");
    this.classList._syncFrom(this._className);
  }
  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(val: string) {
    this._innerHTML = String(val || "");
    parseHtmlInto(this, this._innerHTML);
  }
  get firstChild(): StubElement | null {
    return this.children[0] ?? null;
  }
  get firstElementChild(): StubElement | null {
    return this.children[0] ?? null;
  }
  get textContent(): string {
    return this.childNodes
      .map((n) => (typeof n === "string" ? n : n.textContent))
      .join("");
  }
  set textContent(val: string | null) {
    this.children = [];
    this.childNodes = val ? [String(val)] : [];
  }
  appendChild(child: StubElement): StubElement {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: StubElement, refNode: StubElement | null): StubElement {
    child.parentElement = this;
    child.parentNode = this;
    if (!refNode) {
      return this.appendChild(child);
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) return this.appendChild(child);
    this.children.splice(idx, 0, child);
    const nIdx = this.childNodes.indexOf(refNode);
    if (nIdx !== -1) this.childNodes.splice(nIdx, 0, child);
    else this.childNodes.unshift(child);
    return child;
  }
  remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(
        (c) => c !== this
      );
      this.parentElement.childNodes = this.parentElement.childNodes.filter(
        (c) => c !== this
      );
      this.parentElement = null;
      this.parentNode = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this._attrs[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = String(v);
    if (k === "title") this.title = String(v);
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    if (k === "id") return this.id || null;
    if (k === "class") return this._className || null;
    if (k === "title") return this.title || this._attrs[k] || null;
    return k in this._attrs ? this._attrs[k] : null;
  }
  hasAttribute(k: string): boolean {
    return k in this._attrs || (k === "id" && Boolean(this.id));
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(): void {}
  dispatchEvent(ev: { type?: string }): boolean {
    const type = ev?.type ?? "";
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      stopPropagation: () => {},
      stopImmediatePropagation: () => {},
      preventDefault: () => {},
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(eventObj);
    }
    return true;
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click" });
  }
  scrollIntoView(): void {}
  blur(): void {}
  hasPointerCapture(): boolean {
    return false;
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  getContext(): CanvasRenderingContext2D {
    return new Proxy(
      {},
      {
        get(target: Record<string, unknown>, prop: string | symbol) {
          if (prop === "measureText") {
            return (t: string) => ({ width: String(t).length * 6 });
          }
          if (
            prop === "createLinearGradient" ||
            prop === "createRadialGradient"
          ) {
            return () => ({ addColorStop() {} });
          }
          if (prop in target) return target[prop as string];
          return () => {};
        },
        set(target: Record<string, unknown>, prop: string | symbol, val: unknown) {
          target[prop as string] = val;
          return true;
        },
      }
    ) as unknown as CanvasRenderingContext2D;
  }
  closest(sel: string): StubElement | null {
    let cur: StubElement | null = this;
    while (cur) {
      if (matchesSelector(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelector(sel: string): StubElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel: string): StubElement[] {
    const res: StubElement[] = [];
    const walk = (n: StubElement) => {
      for (const c of n.children) {
        if (matchesSelector(c, sel)) res.push(c);
        walk(c);
      }
    };
    walk(this);
    return res;
  }
  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 1200,
      bottom: 800,
      width: 1200,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

function installDomHarnessFromIndexHtml(): {
  body: StubElement;
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCancelRaf = (globalThis as Record<string, unknown>)
    .cancelAnimationFrame;

  const body = new StubElement("body");
  const stage = new StubElement("div");
  stage.id = "canvas-stage";
  const sidebar = new StubElement("aside");
  sidebar.id = "right-sidebar";
  body.appendChild(stage);
  body.appendChild(sidebar);

  (globalThis as Record<string, unknown>).document = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1536,
    innerHeight: 864,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = () => 1;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};

  return {
    body,
    cleanup: () => {
      if (prevDoc === undefined)
        delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined)
        delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevRO === undefined)
        delete (globalThis as Record<string, unknown>).ResizeObserver;
      else (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
      if (prevRaf === undefined)
        delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      else
        (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      if (prevCancelRaf === undefined)
        delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
      else
        (globalThis as Record<string, unknown>).cancelAnimationFrame =
          prevCancelRaf;
    },
  };
}

function makeProfile(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  move?: number;
  baseMm?: number;
  keywords?: string[];
  equipmentIds?: string[];
  upgradeIds?: string[];
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: UnitProfile["fireteamKind"];
}): UnitProfile {
  const baseMm = opts.baseMm ?? 32;
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    side: opts.side,
    modelId: opts.modelId,
    factionId: opts.factionId,
    base: { kind: "round", mm: baseMm },
    move: opts.move ?? 6,
    fly: false,
    silhouetteHeight: 2,
    keywords: opts.keywords ?? [],
    auras: [],
    stats: { rangedDice: 0, meleeDice: 0, armour: 0 },
    loadout: {
      equipment: (opts.equipmentIds ?? []).map((id) => ({ id, name: id })),
      abilities: [],
      upgrades: (opts.upgradeIds ?? []).map((id) => ({ id, name: id })),
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...(opts.fireteamId ? { fireteamId: opts.fireteamId } : {}),
    ...(opts.fireteamPartnerId
      ? { fireteamPartnerId: opts.fireteamPartnerId }
      : {}),
    ...(opts.fireteamKind ? { fireteamKind: opts.fireteamKind } : {}),
  };
}

function makeBoardMatchState(opts: {
  southFaction?: string;
  northFaction?: string;
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  placements: Record<string, { x: number; y: number; z?: number; flags?: string[] }>;
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  phase?: NonNullable<MatchState["scenarioState"]>["phase"];
}): MatchState {
  const state = createBlankMatchState(v1_0Ruleset);
  state.rosters.south = {
    name: "South Force",
    faction: opts.southFaction ?? "fc_newantioch",
    profiles: opts.southProfiles,
  };
  state.rosters.north = {
    name: "North Force",
    faction: opts.northFaction ?? "fc_hereticlegion",
    profiles: opts.northProfiles,
  };
  for (const [uid, pos] of Object.entries(opts.placements)) {
    const prof =
      opts.southProfiles.find((p) => p.id === uid) ??
      opts.northProfiles.find((p) => p.id === uid);
    state.units[uid] = {
      x: pos.x,
      y: pos.y,
      z: pos.z ?? 0,
      rot: 0,
      markers: { blood: 0, blessing: 0, sin: 0, infection: 0 },
      flags: [...(pos.flags ?? [])],
      notes: "",
      ...(prof?.fireteamId ? { fireteamId: prof.fireteamId } : {}),
      ...(prof?.fireteamPartnerId
        ? { fireteamPartnerId: prof.fireteamPartnerId }
        : {}),
      ...(prof?.fireteamKind ? { fireteamKind: prof.fireteamKind } : {}),
    };
  }
  state.activeSide = "south";
  state.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    archetype: "no_mans_land",
    seed: 8301,
    symmetry: "rotational_180",
    controllers: opts.controllers ?? { south: "human", north: "human" },
    moraleEnabled: true,
    deedsEnabled: true,
  };
  state.scenarioState = {
    phase: opts.phase ?? "activation",
    scenarioId: "claim_no_mans_land",
    turnLimit: 4,
    firstSideThisTurn: "south",
    morale: {
      south: { taken: false, shaken: false, fled: false },
      north: { taken: false, shaken: false, fled: false },
    },
    claimedDeeds: {},
    activeDeedIds: [],
    turnDeedsTracker: {
      south: {
        killsThisTurn: 0,
        rangedKillsFromCover: 0,
        divingChargeKills: 0,
        meleeKillsInEnemyDz: 0,
        defendedObstacleKills: 0,
        riskyActionsPassed: 0,
      },
      north: {
        killsThisTurn: 0,
        rangedKillsFromCover: 0,
        divingChargeKills: 0,
        meleeKillsInEnemyDz: 0,
        defendedObstacleKills: 0,
        riskyActionsPassed: 0,
      },
    },
  };
  return state;
}

describe("Milestone M8A.3 — Partner Hover Locator, Stunt Roller Auto-Close/Fail Banner, Responsive ActivationBar & Bot Enum Scrub", () => {
  it("1. Transient BattlefieldCanvas.setHighlightedPartnerUnitId: zero MatchState mutations, renders tether/ring/rim badge, and resets on clearHoverState() / clearLiveHover() / store clear & import", () => {
    const harness = installDomHarnessFromIndexHtml();
    try {
      const uA = makeProfile({
        id: "ft_lt",
        code: "LT",
        name: "Lieutenant",
        side: "south",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        fireteamId: "ft_1",
        fireteamPartnerId: "ft_st",
        fireteamKind: "warband",
      });
      const uB = makeProfile({
        id: "ft_st",
        code: "ST",
        name: "Shocktrooper",
        side: "south",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        fireteamId: "ft_1",
        fireteamPartnerId: "ft_lt",
        fireteamKind: "warband",
      });
      const state = makeBoardMatchState({
        southProfiles: [uA, uB],
        northProfiles: [],
        placements: {
          ft_lt: { x: 10, y: 10 },
          ft_st: { x: 18, y: 12 },
        },
      });
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(state);

      const stage = document.getElementById("canvas-stage")!;
      const canvas = new BattlefieldCanvas(stage, store, {});

      const beforeJson = JSON.stringify(store.getState());
      const beforeRev = store.getStateRevision();
      const beforeUndo = store.getUndoCount();

      canvas.setHighlightedPartnerUnitId("ft_st", "ft_lt");
      assert.equal(canvas.getHighlightedPartnerUnitId(), "ft_st");
      assert.equal(canvas.getHighlightedPartnerAnchorUnitId(), "ft_lt");

      // Zero MatchState / revision / Undo mutations
      assert.equal(JSON.stringify(store.getState()), beforeJson);
      assert.equal(store.getStateRevision(), beforeRev);
      assert.equal(store.getUndoCount(), beforeUndo);

      // Verify drawHighlightedPartnerLocator draws tether, rings, and `🔗 [ST]` pill
      const drawnTexts: string[] = [];
      const strokeColors: string[] = [];
      const mockCtx = {
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        ellipse() {},
        arcTo() {},
        closePath() {},
        translate() {},
        rotate() {},
        setLineDash() {},
        fill() {},
        stroke() {
          strokeColors.push(String(this.strokeStyle));
        },
        measureText(t: string) {
          return { width: t.length * 6 };
        },
        fillText(t: string) {
          drawnTexts.push(t);
        },
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "butt",
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
      } as unknown as CanvasRenderingContext2D;

      const rc: CanvasRenderContext = {
        store,
        callbacks: {},
        cssWidth: 900,
        cssHeight: 700,
        pxPerInch: 18,
        dragState: null,
        hovered: null,
        hoveredVertex: null,
        lastCursorWorld: null,
        highlightedPartnerUnitId: "ft_st",
        highlightedPartnerAnchorUnitId: "ft_lt",
        worldToScreen: (wx, wy) => ({ x: 40 + wx * 18, y: 660 - wy * 18 }),
        screenToWorld: (sx, sy) => ({ x: (sx - 40) / 18, y: (660 - sy) / 18 }),
      };

      drawHighlightedPartnerLocator(rc, mockCtx);
      assert.ok(
        drawnTexts.includes("🔗 [ST]"),
        `Expected emphasized partner rim badge '🔗 [ST]', got: ${drawnTexts.join(", ")}`
      );
      assert.ok(
        strokeColors.includes(PARTNER_LOCATOR_THEME.outerRingStroke),
        "Expected outer locator ring stroke from centralized canvasTheme"
      );
      assert.ok(
        strokeColors.includes(PARTNER_LOCATOR_THEME.tetherStroke),
        "Expected dashed anchor->partner tether stroke from centralized canvasTheme"
      );

      // OoA partner must NOT draw locator
      drawnTexts.length = 0;
      store.toggleUnitFlag("ft_st", "ooa");
      drawHighlightedPartnerLocator(rc, mockCtx);
      assert.equal(drawnTexts.length, 0, "OoA partner must not render hover locator");
      assert.equal(
        canvas.getHighlightedPartnerUnitId(),
        null,
        "Canvas auto-clears highlight when partner transitions to OoA"
      );

      // clearHoverState() & clearLiveHover() both reset partner highlight
      store.toggleUnitFlag("ft_st", "ooa");
      canvas.setHighlightedPartnerUnitId("ft_st", "ft_lt");
      canvas.clearHoverState();
      assert.equal(canvas.getHighlightedPartnerUnitId(), null);

      canvas.setHighlightedPartnerUnitId("ft_st", "ft_lt");
      canvas.clearLiveHover();
      assert.equal(canvas.getHighlightedPartnerUnitId(), null);

      // Store `"clear"` and `"import"` reset partner highlight
      const savedJson = store.serializePrettyMatchJson();
      canvas.setHighlightedPartnerUnitId("ft_st", "ft_lt");
      store.clearTable();
      assert.equal(
        canvas.getHighlightedPartnerUnitId(),
        null,
        "clearTable() must reset transient partner highlight"
      );

      const impRes = store.importMatchStateJson(savedJson);
      assert.equal(impRes.ok, true);
      canvas.setHighlightedPartnerUnitId("ft_st", "ft_lt");
      const impRes2 = store.importMatchStateJson(
        JSON.stringify({ ...store.getState(), turn: 2 })
      );
      assert.equal(impRes2.ok, true);
      assert.equal(
        canvas.getHighlightedPartnerUnitId(),
        null,
        "importMatchStateJson() must reset transient partner highlight"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("2. UI hover bindings & unmount cleanup across ActivationBar, PlayModeDatasheet, and JointPartnerBar", () => {
    const harness = installDomHarnessFromIndexHtml();
    try {
      const uA = makeProfile({
        id: "ui_lt",
        code: "LT",
        name: "Lieutenant",
        side: "south",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        fireteamId: "ft_1",
        fireteamPartnerId: "ui_st",
        fireteamKind: "warband",
      });
      const uB = makeProfile({
        id: "ui_st",
        code: "ST",
        name: "Shocktrooper",
        side: "south",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        fireteamId: "ft_1",
        fireteamPartnerId: "ui_lt",
        fireteamKind: "warband",
      });
      const foe = makeProfile({
        id: "ui_foe",
        code: "HT",
        name: "Heretic Trooper",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
      });
      const state = makeBoardMatchState({
        southProfiles: [uA, uB],
        northProfiles: [foe],
        placements: {
          ui_lt: { x: 10, y: 10 },
          ui_st: { x: 14, y: 10 },
          ui_foe: { x: 10, y: 20 },
        },
      });
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(state);
      store.selectEntity({ kind: "unit", id: "ui_lt" }, { forceFocus: true });

      const hoverEvents: Array<{ partner: string | null; anchor: string | null | undefined }> = [];
      const onHoverPartnerUnit = (
        partner: string | null,
        anchor?: string | null
      ) => {
        hoverEvents.push({ partner, anchor });
      };

      const stage = document.getElementById("canvas-stage")!;
      const bar = new ActivationBar(stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
        onHoverPartnerUnit,
      });
      assert.equal(bar.isVisible(), true);

      // Idle bar FT badge & Joint button hover/leave + click unmount guard
      const ftBadge = stage.querySelector<HTMLElement>(
        ".act-status-pill.fireteam[data-ft-partner-id]"
      );
      assert.ok(ftBadge, "Expected FT badge with data-ft-partner-id in ActivationBar");
      ftBadge.dispatchEvent(new Event("pointerenter"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      ftBadge.dispatchEvent(new Event("pointerleave"));
      assert.equal(hoverEvents.at(-1)?.partner, null);

      const jointBtn = stage.querySelector<HTMLButtonElement>("#act-joint-quick-btn");
      assert.ok(jointBtn, "Expected ⚡ Joint (+[ST]) button");
      jointBtn.dispatchEvent(new Event("pointerenter"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      // Clicking ⚡ Joint must clear highlight immediately (no stuck ring!)
      jointBtn.click();
      assert.equal(
        hoverEvents.at(-1)?.partner,
        null,
        "Clicking ⚡ Joint (+[ST]) must clear active partner highlight on unmount/transition"
      );

      // PlayModeDatasheet FT badge hover
      const rsRoot = document.getElementById("right-sidebar")!;
      new RightSidebar(rsRoot, store, {
        onToast: () => {},
        onOpenPasteModal: () => {},
        onHoverPartnerUnit,
      });
      const dsFtBadge = rsRoot.querySelector<HTMLElement>(
        ".ds-ft-badge[data-ft-partner-id]"
      );
      assert.ok(dsFtBadge, "Expected .ds-ft-badge with data-ft-partner-id in PlayModeDatasheet");
      dsFtBadge.dispatchEvent(new Event("focus"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      dsFtBadge.dispatchEvent(new Event("blur"));
      assert.equal(hoverEvents.at(-1)?.partner, null);

      // JointPartnerBar clickable partner tab hover & switch click guard (M8B.6 single-tab switch)
      const panelEl = document.createElement("div");
      mountJointPartnerBarInPanel(panelEl, {
        store,
        onHoverPartnerUnit,
      });
      assert.equal(
        panelEl.querySelector("#cbt-joint-switch-btn"),
        null,
        "Redundant #cbt-joint-switch-btn must be removed in favor of clickable partner tab"
      );
      const partnerTabBtn = panelEl.querySelector<HTMLButtonElement>(
        'button.cbt-joint-tab-btn[data-cbt-switch-to="ui_st"]'
      );
      assert.ok(partnerTabBtn, "Expected clickable partner tab button in #cbt-joint-partner-bar");
      partnerTabBtn.dispatchEvent(new Event("pointerenter"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      partnerTabBtn.dispatchEvent(new Event("pointerleave"));
      assert.equal(hoverEvents.at(-1)?.partner, null);

      partnerTabBtn.dispatchEvent(new Event("pointerenter"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      partnerTabBtn.click();
      assert.equal(
        hoverEvents.at(-1)?.partner,
        null,
        "Clicking partner tab must clear partner highlight"
      );

      // Fresh untouched Solo activation -> `+ Join [ST]` button hover & click unmount guard
      const soloStore = new EngineStore(v1_0Ruleset);
      const soloStarted = applyMatchAction(
        state,
        { type: "start_activation", side: "south", unitId: "ui_lt" },
        v1_0Ruleset
      );
      assert.equal(soloStarted.ok, true);
      soloStore.replaceMatchState(soloStarted.state);
      soloStore.selectEntity({ kind: "unit", id: "ui_lt" }, { forceFocus: true });
      const soloStage = document.createElement("div");
      new ActivationBar(soloStage, soloStore, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
        onHoverPartnerUnit,
      });
      const joinBtn = soloStage.querySelector<HTMLButtonElement>("#act-join-partner");
      assert.ok(joinBtn, "Expected + Join [ST] button on untouched solo activation");
      joinBtn.dispatchEvent(new Event("pointerenter"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      joinBtn.click();
      assert.equal(
        hoverEvents.at(-1)?.partner,
        null,
        "Clicking + Join [ST] must clear partner highlight"
      );

      // TurnHud deployment Fireteam row hover & unpair click cleanup
      const depState = makeBoardMatchState({
        southProfiles: [uA, uB],
        northProfiles: [foe],
        placements: {
          ui_lt: { x: 10, y: 4 },
          ui_st: { x: 14, y: 4 },
        },
        phase: "deployment",
      });
      depState.scenarioState!.deployment = {
        nextSide: "south",
        wave: "standard",
        infiltratorMode: "normal",
        infiltratorBandInches: 6,
      };
      const depStore = new EngineStore(v1_0Ruleset);
      depStore.replaceMatchState(depState);
      const thudMount = document.createElement("div");
      new TurnHud(thudMount, depStore, {
        onToast: () => {},
        onOpenMatchSetup: () => {},
        onPanToUnit: () => {},
        onFitBoard: () => {},
        onHoverPartnerUnit,
      });
      const toggleFtBtn = thudMount.querySelector<HTMLButtonElement>("#thud-toggle-ft-linker");
      assert.ok(toggleFtBtn, "Expected Deployment 🔗 Fireteams toggle button in TurnHud");
      toggleFtBtn.click();
      const ftRow = thudMount.querySelector<HTMLElement>(
        "[data-thud-ft-linker] .pgs-ft-pair-row[data-ft-unit-a]"
      );
      assert.ok(ftRow, "Expected paired Fireteam row in TurnHud linker");
      ftRow.dispatchEvent(new Event("pointerenter"));
      assert.deepEqual(hoverEvents.at(-1), { partner: "ui_st", anchor: "ui_lt" });
      const unpairBtn = thudMount.querySelector<HTMLButtonElement>("[data-thud-ft-unpair]");
      assert.ok(unpairBtn);
      unpairBtn.click();
      assert.equal(
        hoverEvents.at(-1)?.partner,
        null,
        "Clicking Unpair in TurnHud must clear partner highlight"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("3. Stunt Roller (AssistToast): --status-bad fail styling, fxSpeed-scaled auto-close immune to initial pointer-over-Roll, and resolved-only context dismiss", () => {
    assert.equal(computeStuntAutoCloseDelayMs("1x"), STUNT_AUTO_CLOSE_BASE_MS);
    assert.equal(computeStuntAutoCloseDelayMs("2x"), 1100);
    assert.equal(computeStuntAutoCloseDelayMs("instant"), 0);

    // CSS contract: failed result banner uses --status-bad-*, passed uses --status-ok-*
    const assistCss = fs.readFileSync(
      path.resolve("src/styles/05-importer-spawner-datasheet.css"),
      "utf8"
    );
    assert.match(
      assistCss,
      /\.assist-result-banner\.is-fail\s*\{[\s\S]*?var\(--status-bad-bg\)[\s\S]*?var\(--status-bad-border\)[\s\S]*?var\(--status-bad-fg\)/
    );
    assert.match(
      assistCss,
      /\.assist-result-banner\.is-pass\s*\{[\s\S]*?var\(--status-ok-bg\)[\s\S]*?var\(--status-ok-border\)[\s\S]*?var\(--status-ok-fg\)/
    );

    const harness = installDomHarnessFromIndexHtml();
    try {
      const jumper = makeProfile({
        id: "stunt_u1",
        code: "YM",
        name: "Yeoman",
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
      });
      const ally = makeProfile({
        id: "stunt_u2",
        code: "ST",
        name: "Shocktrooper",
        side: "south",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
      });
      const botFoe = makeProfile({
        id: "stunt_bot",
        code: "HT",
        name: "Heretic Trooper",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
      });
      const initState = makeBoardMatchState({
        southProfiles: [jumper, ally],
        northProfiles: [botFoe],
        placements: {
          stunt_u1: { x: 10, y: 10, z: 3 },
          stunt_u2: { x: 14, y: 10, z: 0 },
          stunt_bot: { x: 10, y: 24, z: 0 },
        },
        controllers: { south: "human", north: "ai" },
      });
      const started = applyMatchAction(
        initState,
        { type: "start_activation", side: "south", unitId: "stunt_u1" },
        v1_0Ruleset
      );
      assert.equal(started.ok, true);

      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(started.state);
      store.selectEntity({ kind: "unit", id: "stunt_u1" }, { forceFocus: true });

      let fakeNow = 1000;
      let nextHandle = 1;
      const scheduled = new Map<number, { fn: () => void; ms: number }>();

      const stage = document.getElementById("canvas-stage")!;
      const assist = new AssistToast(stage, store, {
        onToast: () => {},
        getAutoCloseDelayMs: () => 2200,
        nowMs: () => fakeNow,
        setTimer: (fn, ms) => {
          const h = nextHandle++;
          scheduled.set(h, {
            fn: () => {
              scheduled.delete(h);
              fn();
            },
            ms,
          });
          return h;
        },
        clearTimer: (h) => {
          scheduled.delete(h as number);
        },
      });

      const presentGapJump = () => {
        assist.presentFromDrag({
          unitId: "stunt_u1",
          climbEvents: [],
          openClimbEvents: [],
          fallEvents: [],
          dangerousTerrainEvents: [],
          gapJumpEvents: [
            {
              gapWidthInches: 2.0,
              takeoffPos: { x: 10, y: 10 },
              landingPos: { x: 12.5, y: 10 },
              zTakeoff: 3,
              zLanding: 3,
              spentInchesAtTakeoff: 1,
              takeoffFallLanding: {
                pos: { x: 10.5, y: 10 },
                z: 0,
                dropInches: 3,
              },
              landingFallLanding: {
                pos: { x: 12, y: 10 },
                z: 0,
                dropInches: 3,
              },
            },
          ],
          dragModeAtStart: "move",
          usedAtDragStart: 0,
          effectiveMoveCharacteristicAtStart: 6,
          shiftBypass: false,
          autoSnapZ: true,
        });
      };

      // 3A. Unresolved pre-roll stunt prompt must NOT dismiss on dismissIfResolved()
      presentGapJump();
      assert.equal(assist.isOpen(), true);
      assert.equal(assist.hasPendingUnresolvedPrompt(), true);
      assert.equal(assist.dismissIfResolved(), false);
      assert.equal(assist.isOpen(), true, "Unresolved pre-roll prompt must stay open");

      // 3B. Resolve FAILED Gap Jump (physical dice 1,1 -> Fail, Fall, Ends Activation -> Bot priority!)
      stage.querySelector<HTMLButtonElement>("#ast-tog-phys")!.click();
      const actIn = stage.querySelector<HTMLInputElement>("#ast-phys-act")!;
      actIn.value = "1,1";
      actIn.dispatchEvent(new Event("input"));
      const injIn = stage.querySelector<HTMLInputElement>("#ast-phys-inj")!;
      injIn.value = "1,1";
      injIn.dispatchEvent(new Event("input"));
      stage.querySelector<HTMLButtonElement>("#ast-execute-stunt")!.click();

      assert.equal(
        assist.isOpen(),
        true,
        "Resolved failed Risky stunt must stay readable for its auto-close window (not vanish in 0ms)"
      );
      const toastCard = stage.querySelector<HTMLElement>("#smart-assist-toast")!;
      assert.equal(toastCard.classList.contains("is-resolved-fail"), true);
      const failBanner = toastCard.querySelector<HTMLElement>(
        ".assist-result-banner.is-fail"
      );
      assert.ok(
        failBanner,
        "Failed Gap Jump must render .assist-result-banner.is-fail (NEVER green success styling)"
      );
      assert.equal(failBanner.dataset.stuntResultTone, "fail");
      assert.equal(
        toastCard.querySelector(".assist-result-banner.is-pass"),
        null
      );

      // 3C. Timer starts immediately; initial pointerenter WITHOUT prior pointerleave must NOT freeze countdown!
      assert.equal(assist.isAutoCloseTimerActive(), true);
      assert.equal(scheduled.size, 1);
      const firstTimerEntry = [...scheduled.values()][0];
      assert.equal(firstTimerEntry.ms, 2200);

      toastCard.dispatchEvent(new Event("pointerenter"));
      assert.equal(
        assist.isAutoClosePausedByHover(),
        false,
        "Cursor resting inside card after clicking Roll must NEVER freeze auto-close"
      );
      assert.equal(scheduled.size, 1);

      // Pointer leaves and RE-ENTERS -> pauses countdown; leaves again -> resumes and expires
      fakeNow += 600;
      toastCard.dispatchEvent(new Event("pointerleave"));
      toastCard.dispatchEvent(new Event("pointerenter"));
      assert.equal(
        assist.isAutoClosePausedByHover(),
        true,
        "Re-entering card after pointerleave should pause countdown for inspection"
      );
      assert.equal(scheduled.size, 0);

      toastCard.dispatchEvent(new Event("pointerleave"));
      assert.equal(assist.isAutoClosePausedByHover(), false);
      assert.equal(scheduled.size, 1);
      const resumedTimer = [...scheduled.values()][0];
      assert.equal(resumedTimer.ms, 1600);
      resumedTimer.fn();
      assert.equal(assist.isOpen(), false, "Expired auto-close timer must dismiss card");
      assert.equal(scheduled.size, 0);

      // 3D. Passed stunt renders .is-pass and dismisses immediately on selecting another unit
      store.undo();
      store.selectEntity({ kind: "unit", id: "stunt_u1" }, { forceFocus: true });
      presentGapJump();
      if (!stage.querySelector<HTMLInputElement>("#ast-phys-act")) {
        stage.querySelector<HTMLButtonElement>("#ast-tog-phys")!.click();
      }
      const actIn2 = stage.querySelector<HTMLInputElement>("#ast-phys-act")!;
      actIn2.value = "6,5";
      actIn2.dispatchEvent(new Event("input"));
      stage.querySelector<HTMLButtonElement>("#ast-execute-stunt")!.click();

      const passBanner = toastCard.querySelector<HTMLElement>(
        ".assist-result-banner.is-pass"
      );
      assert.ok(passBanner, "Passed Gap Jump must render .assist-result-banner.is-pass");
      assert.equal(passBanner.dataset.stuntResultTone, "pass");
      assert.equal(scheduled.size, 1);

      // Selecting another unit immediately dismisses resolved card & clears timer
      store.selectEntity({ kind: "unit", id: "stunt_u2" }, { forceFocus: true });
      assert.equal(assist.isOpen(), false, "Selecting another unit must dismiss resolved stunt card");
      assert.equal(scheduled.size, 0, "Dismissing must clear pending auto-close timer");

      // Direct unit check on isStuntOutcomeFailure
      assert.equal(
        isStuntOutcomeFailure({
          kind: "gap_jump",
          passed: false,
          skippedRoll: false,
          endsActivation: true,
          addFlags: ["down"],
          markerDeltas: {},
          rollLogEntries: [],
          summary: "Failed Gap Jump",
        }),
        true
      );
      assert.equal(
        isStuntOutcomeFailure({
          kind: "gap_jump",
          passed: true,
          skippedRoll: false,
          endsActivation: false,
          addFlags: [],
          markerDeltas: {},
          rollLogEntries: [],
          summary: "Passed Gap Jump",
        }),
        false
      );
    } finally {
      harness.cleanup();
    }
  });

  it("4. ActivationBar: redundant Solo Activation <select> pruned (0, 1, 2+ partners), .act-opt-txt zero-textContent drift, and #canvas-stage @container CSS rules", () => {
    const harness = installDomHarnessFromIndexHtml();
    try {
      const uSolo = makeProfile({
        id: "r_solo",
        code: "YM",
        name: "Solo Yeoman",
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
      });
      const uFtA = makeProfile({
        id: "r_lt",
        code: "LT",
        name: "Lieutenant",
        side: "south",
        modelId: "md_lieutenant",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle", "eq_medikit"],
        fireteamId: "ft_1",
        fireteamPartnerId: "r_st",
        fireteamKind: "warband",
      });
      const uFtB = makeProfile({
        id: "r_st",
        code: "ST",
        name: "Shocktrooper",
        side: "south",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
        fireteamId: "ft_1",
        fireteamPartnerId: "r_lt",
        fireteamKind: "warband",
      });
      const uMonk = makeProfile({
        id: "r_am",
        code: "AM",
        name: "Ammo Monk",
        side: "south",
        modelId: "md_mendelistammomonk",
        factionId: "fc_newantioch",
        baseMm: 25,
      });
      const foe = makeProfile({
        id: "r_foe",
        code: "HT",
        name: "Heretic Trooper",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
      });

      const state = makeBoardMatchState({
        southProfiles: [uSolo, uFtA, uFtB, uMonk],
        northProfiles: [foe],
        placements: {
          r_solo: { x: 4, y: 4 },
          r_lt: { x: 14, y: 10 },
          r_st: { x: 18, y: 10 },
          // Monk far away first (> 1.0")
          r_am: { x: 24, y: 10 },
          r_foe: { x: 14, y: 20 },
        },
      });
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(state);

      const stage = document.getElementById("canvas-stage")!;
      new ActivationBar(stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });

      // 4A. 0 eligible joint partners -> ▶ Start Activation, NO #act-fireteam-select
      store.selectEntity({ kind: "unit", id: "r_solo" }, { forceFocus: true });
      assert.equal(stage.querySelector("#act-fireteam-select"), null);
      assert.equal(stage.querySelector("#act-joint-quick-btn"), null);
      assert.match(
        stage.querySelector("#act-start-btn")?.textContent ?? "",
        /Start Activation/
      );

      // 4B. 1 eligible joint partner (FT1 partner [ST]) -> ⚡ Joint (+[ST]) + ▶ Solo, NO redundant <select>
      store.selectEntity({ kind: "unit", id: "r_lt" }, { forceFocus: true });
      assert.equal(
        stage.querySelector("#act-fireteam-select"),
        null,
        "Redundant Solo Activation <select> must be omitted when 1 joint partner exists"
      );
      assert.match(
        stage.querySelector("#act-joint-quick-btn")?.textContent ?? "",
        /⚡ Joint \(\+\[ST\]\)/
      );
      assert.match(
        stage.querySelector("#act-start-btn")?.textContent ?? "",
        /▶ Solo/
      );

      // 4C. 2+ eligible joint partners (FT1 [ST] + adjacent <=1" Ammo Monk [AM]) -> direct compact buttons, NO redundant <select>
      store.applyMatchStateMutation((draft) => {
        draft.units.r_am.x = 15.6;
        draft.units.r_am.y = 10;
      });
      assert.equal(stage.querySelector("#act-fireteam-select"), null);
      const jointBtns = Array.from(
        stage.querySelectorAll<HTMLButtonElement>("[data-joint-partner-id]")
      );
      assert.equal(jointBtns.length, 2, "Expected 2 direct joint partner buttons");
      const jointTexts = jointBtns.map((b) => b.textContent.trim());
      assert.ok(jointTexts.some((t) => t.includes("Joint (+[ST])")));
      assert.ok(jointTexts.some((t) => t.includes("Monk (+[AM])")));

      // 4D. Active ActivationBar preserves exact button.textContent via .act-opt-txt spans
      stage.querySelector<HTMLButtonElement>("#act-start-btn")!.click();
      const dashBtn = stage.querySelector<HTMLButtonElement>("#act-btn-dash")!;
      const specialBtn = stage.querySelector<HTMLButtonElement>("#act-btn-special-actions")!;
      const overrideBtn = stage.querySelector<HTMLButtonElement>("#act-btn-override")!;
      const endBtn = stage.querySelector<HTMLButtonElement>("#act-btn-end")!;

      assert.ok(dashBtn.querySelector(".act-opt-txt"), "Dash button must wrap optional text in .act-opt-txt");
      assert.match(dashBtn.textContent.trim(), /^💨 Dash \(Risky \d+%\)$/);

      assert.ok(specialBtn.querySelector(".act-opt-txt"), "Special Actions button must wrap optional text in .act-opt-txt");
      assert.match(specialBtn.textContent.trim(), /^★ Actions \(\d+\)$/);

      assert.ok(overrideBtn.querySelector(".act-opt-txt"), "Override button must wrap optional text in .act-opt-txt");
      assert.equal(overrideBtn.textContent.trim(), "🔒 Override");

      assert.ok(endBtn.querySelector(".act-opt-txt"), "End Activation button must wrap optional text in .act-opt-txt");
      assert.equal(endBtn.textContent.trim(), "⏹ End Activation");
    } finally {
      harness.cleanup();
    }

    // 4E. CSS contract checks for #canvas-stage @container (980px Tier 1 & 680px Tier 2) and flex-shrink: 0 on End
    const stageCss = fs.readFileSync(
      path.resolve("src/styles/03-workspace-canvas-sidebar.css"),
      "utf8"
    );
    assert.match(stageCss, /\.canvas-stage\s*\{[\s\S]*?container-type:\s*inline-size/);
    assert.match(stageCss, /\.canvas-stage\s*\{[\s\S]*?container-name:\s*canvas-stage/);

    const actCss = fs.readFileSync(
      path.resolve("src/styles/06-activation-hud.css"),
      "utf8"
    );
    assert.match(
      actCss,
      /\.activation-bar-wrap\s*\{[\s\S]*?max-width:\s*calc\(100%\s*-\s*24px\)[\s\S]*?box-sizing:\s*border-box/
    );
    assert.match(actCss, /\.act-end-cta\s*\{[\s\S]*?flex-shrink:\s*0/);
    assert.match(
      actCss,
      /@container\s+canvas-stage\s*\(max-width:\s*980px\)\s*\{[\s\S]*?\.act-opt-txt\s*\{\s*display:\s*none;\s*\}/
    );
    assert.match(
      actCss,
      /@container\s+canvas-stage\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.act-main-row\s*\{[\s\S]*?flex-direction:\s*column/
    );
  });

  it("5. formatBotActivationStepLabel & formatInjuryOutcomeBadge scrub BLOOD_ONLY (Raining Blood) and all sibling SCREAMING_SNAKE_CASE enums", () => {
    // 5A. Direct enum badge mappings (zero raw SCREAMING_SNAKE_CASE leaks)
    assert.equal(formatInjuryOutcomeBadge("BLOOD_ONLY", { bloodPlaced: 1 }), "🩸 +1 Blood");
    assert.equal(formatInjuryOutcomeBadge("BLOOD_ONLY", { bloodPlaced: 2 }), "🩸 +2 Blood");
    assert.equal(formatInjuryOutcomeBadge("INFECTION_ONLY"), "☣ +1 Infection");
    assert.equal(formatInjuryOutcomeBadge("SIN_ONLY"), "😈 +1 Sin");
    assert.equal(formatInjuryOutcomeBadge("NO_EFFECT"), "🛡 No Effect");
    assert.equal(formatInjuryOutcomeBadge("NO_ROLL"), "Auto (No Roll)");
    assert.equal(formatInjuryOutcomeBadge("AUTO_HIT"), "Auto-Hit");
    assert.equal(formatInjuryOutcomeBadge("MINOR_HIT"), "🩸 Minor");
    assert.equal(formatInjuryOutcomeBadge("DOWN"), "↓ Down");
    assert.equal(formatInjuryOutcomeBadge("TAKEN_DOWN"), "↓ Down");
    assert.equal(formatInjuryOutcomeBadge("OUT_OF_ACTION"), "☠ OoA");
    assert.equal(formatInjuryOutcomeBadge("CUSTOM_MARKER_ONLY"), "Custom Marker Only");

    assert.equal(formatToastActionOutcome("BLOOD_ONLY"), "🩸 +1 Blood");
    assert.equal(formatToastActionOutcome("INFECTION_ONLY"), "☣ +1 Infection");
    assert.equal(formatToastActionOutcome("NO_EFFECT"), "No Effect");

    // 5B. Full formatBotActivationStepLabel for Raining Blood -> BLOOD_ONLY
    const sorcerer = makeProfile({
      id: "bot_sr",
      code: "SR",
      name: "Sorcerer",
      side: "north",
      modelId: "md_sorcerer",
      factionId: "fc_court",
      upgradeIds: ["up_goetic_rainingblood"],
    });
    const victim = makeProfile({
      id: "hum_ym",
      code: "YM",
      name: "Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const beforeState = makeBoardMatchState({
      southProfiles: [victim],
      northProfiles: [sorcerer],
      northFaction: "fc_court",
      placements: { hum_ym: { x: 10, y: 10 }, bot_sr: { x: 10, y: 20 } },
    });
    const afterState = structuredClone(beforeState);
    const rainEntry: CombatLogEntry = {
      id: "cbt_rain_1",
      timestamp: Date.now(),
      turn: 1,
      kind: "spell",
      attackerId: "bot_sr",
      attackerLabel: "[SR] Sorcerer",
      weaponOrSpellLabel: "Raining Blood (1 Sin)",
      targetLabel: "[YM] Yeoman",
      actionOutcome: "NO_ROLL",
      targets: [
        {
          unitId: "hum_ym",
          code: "YM",
          name: "Yeoman",
          outcome: "BLOOD_ONLY",
          outcomeLabel: "+1 Blood",
          bloodPlaced: 1,
          notes: [],
        },
      ],
    };
    afterState.combatLog = [rainEntry];

    const stepLabel = formatBotActivationStepLabel(
      beforeState,
      afterState,
      v1_0Ruleset,
      {
        type: "declare_attack",
        side: "north",
        unitId: "bot_sr",
        actionKey: "spell:up_rainingblood",
        targetUnitId: "hum_ym",
      },
      "[SR] Raining Blood"
    );
    assert.ok(stepLabel, "Expected non-null step label for Raining Blood");
    assert.ok(
      stepLabel.includes("🩸 +1 Blood"),
      `Expected '🩸 +1 Blood' in bot step label, got: "${stepLabel}"`
    );
    assert.equal(
      /\b[A-Z]{2,}_[A-Z0-9_]+\b/.test(stepLabel),
      false,
      `Raw SCREAMING_SNAKE_CASE enum leaked into bot step label: "${stepLabel}"`
    );
  });

  it("6. Architecture guardrails: 0 faction/item/scenario IDs in src/engine/** and 0 circular imports across src/**", () => {
    const collectTs = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTs(full));
        else if (entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };

    // 6A. Zero faction/item/scenario IDs in src/engine/**
    const forbiddenEngineRe =
      /\b(fc_newantioch|fc_hereticlegion|fc_ironsultanate|fc_court|fc_blackgrail|fc_trenchpilgrims|md_mamlukfaris|md_mendelistammomonk|md_trenchcompanion|sk_plutocracy|ab_loyalhound|ab_swornbrethren|ab_faithfulfollowers|rl_concentratedattack|up_goetic_rainingblood|claim_no_mans_land|supply_raid|from_below|relic_hunt)\b/;
    for (const file of collectTs(path.resolve("src/engine"))) {
      const src = fs.readFileSync(file, "utf8");
      assert.equal(
        forbiddenEngineRe.test(src),
        false,
        `Ruleset/scenario ID leaked into src/engine/: ${file}`
      );
    }

    // 6B. Zero circular runtime imports across src/**
    const srcRoot = path.resolve("src");
    const allFiles = collectTs(srcRoot).map((f) => path.normalize(f));
    const fileSet = new Set(allFiles);
    const barrelIndexPath = path.normalize(
      path.resolve("src/rulesets/v1_0/index.ts")
    );
    const importRe =
      /^\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/gm;

    const adj = new Map<string, string[]>();
    for (const f of allFiles) {
      if (f === barrelIndexPath) {
        adj.set(f, []);
        continue;
      }
      const text = fs.readFileSync(f, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      importRe.lastIndex = 0;
      while ((m = importRe.exec(text)) !== null) {
        const rawSpec = m[1];
        const base = path.resolve(path.dirname(f), rawSpec);
        const candidates = [
          base,
          `${base}.ts`,
          path.join(base, "index.ts"),
        ].map((c) => path.normalize(c));
        const resolved = candidates.find((c) => fileSet.has(c));
        if (resolved && resolved !== barrelIndexPath) {
          deps.push(resolved);
        }
      }
      adj.set(f, deps);
    }

    const color = new Map<string, 0 | 1 | 2>();
    const stack: string[] = [];
    const cycles: string[] = [];
    const dfs = (u: string): void => {
      color.set(u, 1);
      stack.push(u);
      for (const v of adj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(v);
          cycles.push(
            [...stack.slice(idx), v]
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
    for (const f of allFiles) {
      if ((color.get(f) ?? 0) === 0) dfs(f);
    }
    assert.deepEqual(
      cycles,
      [],
      `Circular runtime imports detected across src/**: ${cycles.join("; ")}`
    );
  });
});
