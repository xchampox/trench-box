import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computeXRayElevatedUnitVisualStyle,
  isUnitStandingOnTopSurface,
} from "../src/engine/canvas/canvasTypes";
import {
  clampPointToDeploymentBounds,
  getAwaitingSide,
  initializeScenarioMatch,
  isFootprintCleanAgainstSunkenTrenches,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { TerrainPiece } from "../src/engine/types";
import { bootstrap } from "../src/main";
import {
  autoDeployRemainingMatchUnits,
  buildCombatPreviewContext,
  extractUnitCombatActions,
  generateVerifiedBattlefield,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  isSideAiControlled,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  CHARGE_AFTER_MOVE_UNDO_HINT,
  REFEREE_OVERRIDE_TOOLTIP,
} from "../src/ui/activationBar";
import { formatProvingGroundBenchSummary } from "../src/ui/welcomeOverlay";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "index.html");
const UI_DIR = path.join(REPO_ROOT, "src", "ui");
const WELCOME_CSS_PATH = path.join(
  REPO_ROOT,
  "src",
  "styles",
  "13-welcome-and-quickstart.css"
);

/* ============================================================================
 * Minimal Headless DOM Harness for M6A.2 UX & Regression Tests
 * ========================================================================== */

class StubClassList {
  private el: StubElement;
  private set = new Set<string>();

  constructor(el: StubElement) {
    this.el = el;
  }

  _syncFromClassName(raw: string): void {
    this.set = new Set(
      String(raw || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
    );
  }

  private _syncToClassName(): void {
    this.el._className = [...this.set].join(" ");
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
    this._syncToClassName();
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this._syncToClassName();
  }

  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        this._syncToClassName();
        return false;
      }
      this.set.add(token);
      this._syncToClassName();
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    this._syncToClassName();
    return Boolean(force);
  }

  contains(token: string): boolean {
    return this.set.has(token);
  }
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function parseAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re =
    /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}

function parseHtmlInto(parent: StubElement, html: string): void {
  parent.children = [];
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
      const attrs = parseAttributes(m[3] || "");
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
      const decoded = m[5]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"');
      stack[stack.length - 1]._text += decoded;
      stack[stack.length - 1]._nodes.push(decoded);
    }
  }
}

function matchesSelector(el: StubElement, selector: string): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.includes(",")) {
    return sel.split(",").some((part) => matchesSelector(el, part));
  }
  if (/\s+/.test(sel)) {
    const parts = sel.split(/\s+/);
    if (!matchesSelector(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let matched = false;
      while (cur) {
        if (matchesSelector(cur, parts[i])) {
          matched = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!matched) return false;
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
      const attrName = pm[3];
      const attrVal = pm[4] ?? pm[5] ?? pm[6];
      if (!(attrName in el._attrs)) return false;
      if (attrVal !== undefined && el._attrs[attrName] !== attrVal) {
        return false;
      }
    }
  }
  return true;
}

class StubElement {
  tagName: string;
  nodeName: string;
  id = "";
  _className = "";
  classList: StubClassList;
  _attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: StubElement[] = [];
  parentElement: StubElement | null = null;
  parentNode: StubElement | null = null;
  _text = "";
  _nodes: Array<StubElement | string> = [];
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
  scrollHeight = 100;
  clientWidth = 300;
  clientHeight = 150;
  isConnected = true;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.classList = new StubClassList(this);
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = String(val || "");
    this.classList._syncFromClassName(this._className);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(val: string) {
    this._innerHTML = String(val || "");
    this._text = "";
    this._nodes = [];
    parseHtmlInto(this, this._innerHTML);
  }

  get textContent(): string {
    if (this._nodes.length > 0) {
      return this._nodes
        .map((n) => (typeof n === "string" ? n : n.textContent))
        .join("");
    }
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }

  set textContent(val: string | null) {
    this._text = String(val ?? "");
    this._nodes = this._text ? [this._text] : [];
    this.children = [];
  }

  appendChild(child: StubElement): StubElement {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
      const nIdx = child.parentElement._nodes.indexOf(child);
      if (nIdx >= 0) child.parentElement._nodes.splice(nIdx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    this._nodes.push(child);
    return child;
  }

  removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    const nIdx = this._nodes.indexOf(child);
    if (nIdx >= 0) this._nodes.splice(nIdx, 1);
    child.parentElement = null;
    child.parentNode = null;
    return child;
  }

  remove(): void {
    if (this.parentElement) this.parentElement.removeChild(this);
  }

  setAttribute(k: string, v: string): void {
    this._attrs[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = String(v);
    if (k === "contenteditable") {
      this.isContentEditable = String(v).toLowerCase() !== "false";
    }
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }

  getAttribute(k: string): string | null {
    return k in this._attrs ? this._attrs[k] : null;
  }

  removeAttribute(k: string): void {
    delete this._attrs[k];
  }

  hasAttribute(k: string): boolean {
    return k in this._attrs;
  }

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

  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    currentTarget?: unknown;
    stopPropagation?: () => void;
    preventDefault?: () => void;
  }): boolean {
    if (ev && typeof ev === "object") {
      if (!ev.target) {
        try {
          Object.defineProperty(ev, "target", { value: this, configurable: true });
        } catch {
          // ignore
        }
      }
      try {
        Object.defineProperty(ev, "currentTarget", {
          value: this,
          configurable: true,
        });
      } catch {
        // ignore
      }
    }
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of arr) fn(ev);
    return true;
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({
      type: "click",
      stopPropagation: () => {},
      preventDefault: () => {},
    });
  }

  focus(): void {}
  select(): void {}
  scrollIntoView(): void {}

  contains(node: StubElement | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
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
    return {
      left: 0,
      top: 0,
      right: 1280,
      bottom: 720,
      width: 1280,
      height: 720,
      x: 0,
      y: 0,
    };
  }

  querySelectorAll(selector: string): StubElement[] {
    const out: StubElement[] = [];
    const walk = (node: StubElement): void => {
      for (const ch of node.children) {
        if (matchesSelector(ch, selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getContext(type: string): Record<string, unknown> | null {
    if (type !== "2d") return null;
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
    );
  }
}

function installDomHarness(opts?: { search?: string }) {
  const indexHtml = fs
    .readFileSync(INDEX_HTML_PATH, "utf8")
    .replace(/^\uFEFF/, "");
  const bodyMatch = indexHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  assert.ok(bodyMatch, "index.html must contain <body>");

  const body = new StubElement("body");
  body.innerHTML = bodyMatch[1];

  const storage = new Map<string, string>();
  const rafQueue: Array<() => void> = [];
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );
  const prevGlobals: Record<string, unknown> = {
    Element: (globalThis as Record<string, unknown>).Element,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLCanvasElement: (globalThis as Record<string, unknown>).HTMLCanvasElement,
    HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
    HTMLInputElement: (globalThis as Record<string, unknown>).HTMLInputElement,
    HTMLSelectElement: (globalThis as Record<string, unknown>).HTMLSelectElement,
    HTMLTextAreaElement: (globalThis as Record<string, unknown>)
      .HTMLTextAreaElement,
    HTMLDivElement: (globalThis as Record<string, unknown>).HTMLDivElement,
    ResizeObserver: (globalThis as Record<string, unknown>).ResizeObserver,
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    requestAnimationFrame: (globalThis as Record<string, unknown>)
      .requestAnimationFrame,
    cancelAnimationFrame: (globalThis as Record<string, unknown>)
      .cancelAnimationFrame,
  };

  const search = opts?.search ?? "";
  const localStorageStub = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  };

  const docStub = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const rafStub = (cb: () => void): number => {
    rafQueue.push(cb);
    return rafQueue.length;
  };

  const winStub = {
    location: {
      href: `http://localhost:5173/${search}`,
      search,
      pathname: "/",
      hash: "",
    },
    history: {
      replaceState: (_state: unknown, _title: string, nextUrl?: string) => {
        if (typeof nextUrl === "string") {
          const parsed = new URL(nextUrl, "http://localhost:5173/");
          winStub.location.href = parsed.href;
          winStub.location.search = parsed.search;
          winStub.location.pathname = parsed.pathname;
          winStub.location.hash = parsed.hash;
        }
      },
    },
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent: (ev: { type: string; [k: string]: unknown }) => {
      const arr = winListeners.get(ev.type) ?? [];
      for (const fn of [...arr]) fn(ev);
      return true;
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: rafStub,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ position: "static" }),
    navigator: {
      clipboard: {
        readText: async () => "",
        writeText: async () => {},
      },
    },
    localStorage: localStorageStub,
  };

  class StubResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  Object.assign(globalThis, {
    Element: StubElement,
    HTMLElement: StubElement,
    HTMLCanvasElement: StubElement,
    HTMLButtonElement: StubElement,
    HTMLInputElement: StubElement,
    HTMLSelectElement: StubElement,
    HTMLTextAreaElement: StubElement,
    HTMLDivElement: StubElement,
    ResizeObserver: StubResizeObserver,
    document: docStub,
    window: winStub,
    requestAnimationFrame: rafStub,
    cancelAnimationFrame: () => {},
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: localStorageStub,
    configurable: true,
    writable: true,
  });

  return {
    body,
    window: winStub,
    flushFrames: () => {
      while (rafQueue.length > 0) rafQueue.shift()!();
    },
    cleanup: () => {
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          (globalThis as Record<string, unknown>)[k] = v;
        }
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    },
  };
}

function setupDeploymentMatchInStore(
  store: EngineStore,
  opts?: {
    seed?: number;
    southController?: "human" | "ai";
    northController?: "human" | "ai";
    extraTerrain?: TerrainPiece[];
  }
): void {
  const ruleset = store.getRuleset();
  const descriptor = getScenarioDescriptor("claim_no_mans_land");
  const southBuilt = instantiateStarterWarbandPreset(
    ruleset,
    "new_antioch_800",
    "south",
    { deterministicIds: true }
  );
  const northBuilt = instantiateStarterWarbandPreset(
    ruleset,
    "heretic_legion_800",
    "north",
    { deterministicIds: true }
  );
  const gen = generateVerifiedBattlefield({
    board: { width: 36, height: 36 },
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    seed: opts?.seed ?? 303,
    anchorClaimNoMansLandObjectives: true,
    ruleset,
  });

  const working = createBlankMatchState(ruleset);
  initializeScenarioMatch(working, ruleset, descriptor, {
    board: { width: gen.board.width, height: gen.board.height },
    matchConfig: {
      scenarioId: descriptor.id,
      scenarioName: descriptor.name,
      seed: gen.seed,
      archetype: gen.archetype,
      symmetry: gen.symmetry,
      controllers: {
        south: opts?.southController ?? "human",
        north: opts?.northController ?? "ai",
      },
    },
    terrain: opts?.extraTerrain
      ? [...gen.terrain, ...opts.extraTerrain]
      : gen.terrain,
    deploymentZones: gen.deploymentZones,
    scenarioMarkers: gen.scenarioMarkers,
    southRoster: {
      name: southBuilt.name,
      faction: southBuilt.faction,
      profiles: southBuilt.profiles,
    },
    northRoster: {
      name: northBuilt.name,
      faction: northBuilt.faction,
      profiles: northBuilt.profiles,
    },
    startInTerrainReview: false,
  });

  // Confirm DZs straight into deployment phase
  working.scenarioState!.phase = "deployment";
  working.scenarioState!.deployment = {
    wave: "standard",
    firstSide: "south",
    nextSide: "south",
    infiltratorMode: "normal",
    infiltratorBandInches: 6,
    placedOrderUnitIds: [],
    sacrificedUnitIds: [],
  };

  store.replaceMatchState(working);
}

describe("Milestone M6A.2 — Playtest Fixes, Bot Handoff, Auto-Deploy & UX Shock Absorbers", () => {
  it("1. Full UI 'AI' Scrub + M6A.1 Copy/CSS/Dynamic Bench & X-Ray Surface Polish", () => {
    // 1a. Scan every src/ui/*.ts file for user-facing "🤖 AI", "AI Bot", or "AI Opponent" badges
    const uiFiles = fs
      .readdirSync(UI_DIR)
      .filter((f) => f.endsWith(".ts"))
      .sort();
    assert.ok(uiFiles.length >= 15, "Expected full src/ui/ file set");

    for (const file of uiFiles) {
      const raw = fs
        .readFileSync(path.join(UI_DIR, file), "utf8")
        .replace(/^\uFEFF/, "");
      assert.equal(
        /🤖\s*AI\b|AI\s+Bot\b|AI\s+Opponent\b|AI\s+Reaction\b/.test(raw),
        false,
        `${file} must use "Sparring Bot" / "Bot" with zero "🤖 AI" / "AI Bot" / "AI Opponent" branding`
      );
    }

    // 1b. Dynamic bench counter helper computes exact strings for arbitrary bench lists
    const dynamicSample = formatProvingGroundBenchSummary([
      { tourSteps: [1, 2, 3] },
      { tourSteps: [1, 2, 3, 4] },
      { tourSteps: [1, 2] },
    ]);
    assert.equal(dynamicSample.benchCount, 3);
    assert.equal(dynamicSample.stepCount, 9);
    assert.equal(dynamicSample.badge, "3 Benches • 9 Steps");
    assert.ok(dynamicSample.title.includes("(3 Benches)"));
    assert.ok(dynamicSample.subtitle.includes("9 interactive"));

    // 1c. WelcomeOverlay CSS enforces strict center-stage bounds (`calc(100% - 24px)` & container query, no 100vw overflow)
    const welcomeCss = fs
      .readFileSync(WELCOME_CSS_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    assert.match(welcomeCss, /max-width:\s*calc\(100%\s*-\s*24px\)/);
    assert.match(welcomeCss, /container-type:\s*inline-size/);
    assert.equal(
      /\.wo-card\s*\{[^}]*100vw/.test(welcomeCss),
      false,
      ".wo-card must not size itself against 100vw and clip under sidebars"
    );

    // 1d. QuickStartGuide copy cleanup + WelcomeOverlay single PWA label + TopBar ⚖ Referee framing
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      const qsgRoot = app.quickStartGuideModal.getRootElement();
      const tab2Text = qsgRoot.querySelector('[data-qsg-panel="1"]')!.textContent;
      assert.equal(
        /Pro Tip:/i.test(tab2Text),
        false,
        "Tab 2 must not use 'Pro Tip:' framing"
      );
      assert.ok(
        tab2Text.includes("moving first consumes the move slot"),
        "Tab 2 must state the One Move Slot rule neutrally"
      );

      const tab3Text = qsgRoot.querySelector('[data-qsg-panel="2"]')!.textContent;
      assert.equal(
        /\(4\.5s\)|\(5\.2s\)/.test(tab3Text),
        false,
        "Tab 3 failure toast labels must omit timer durations"
      );
      assert.ok(tab3Text.includes("Orange Toast:"));
      assert.ok(tab3Text.includes("Red Toast:"));

      // Single clean PWA footer label (Desktop App appears once, not duplicated)
      const pwaBtn = app.welcomeOverlay
        .getRootElement()
        .querySelector("#wo-install-pwa")!;
      const desktopMatches = pwaBtn.textContent.match(/Desktop App/g) ?? [];
      assert.equal(
        desktopMatches.length,
        1,
        `Expected 'Desktop App' once in PWA button, got: "${pwaBtn.textContent}"`
      );

      // TopBar ⚖ Referee toggle framed as "Tabletop hand-of-God (Ctrl+Z safe)"
      const refBtn = harness.body.querySelector("#tb-referee")!;
      assert.ok(refBtn, "TopBar must expose ⚖ Referee toggle button");
      assert.ok(refBtn.textContent.includes("⚖ Referee"));
      assert.ok(
        (refBtn.getAttribute("title") ?? "").includes(
          "Tabletop hand-of-God (Ctrl+Z safe)"
        )
      );
      assert.equal(app.store.getRefereeOverride(), false);
      refBtn.click();
      assert.equal(app.store.getRefereeOverride(), true);
      assert.ok(refBtn.textContent.includes("⚖ Referee: ON"));
      refBtn.click();
      assert.equal(app.store.getRefereeOverride(), false);
    } finally {
      harness.cleanup();
    }

    // 1e. X-Ray (Tab) clarity: tokens standing ON TOP of +1.5" embankment or +3.0" roof stay crisp/unblurred
    const embankment: TerrainPiece = {
      id: "emb_1",
      label: 'Raised Embankment (+1.5")',
      presetId: "hill",
      floorZ: 1.5,
      blockingZ: 1.5,
      tags: ["elevated", "slope", "cover"],
      points: [
        { x: 4, y: 1 },
        { x: 14, y: 1 },
        { x: 14, y: 5 },
        { x: 4, y: 5 },
      ],
    };
    const roofDeck: TerrainPiece = {
      id: "roof_3",
      label: 'Bunker Roof (+3.0")',
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "cover"],
      points: [
        { x: 18, y: 10 },
        { x: 26, y: 10 },
        { x: 26, y: 16 },
        { x: 18, y: 16 },
      ],
    };
    const upperRoof: TerrainPiece = {
      id: "roof_6",
      label: 'Upper Roof (+6.0")',
      presetId: "ruin",
      floorZ: 6.0,
      blockingZ: 6.0,
      undersideZ: 5.75,
      tags: ["elevated", "cover"],
      points: [
        { x: 22, y: 10 },
        { x: 26, y: 10 },
        { x: 26, y: 16 },
        { x: 22, y: 16 },
      ],
    };

    const onEmbankment = isUnitStandingOnTopSurface(
      { x: 9, y: 3 },
      1.5,
      [embankment, roofDeck, upperRoof]
    );
    assert.equal(onEmbankment, true);
    assert.deepEqual(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 1.5,
        isActivelyDragged: false,
        isHoveredCombatTarget: false,
        isStandingOnTopSurface: onEmbankment,
      }),
      { blurred: false, filter: "none", alphaMultiplier: 1 }
    );

    const onTopOfRoof = isUnitStandingOnTopSurface(
      { x: 20, y: 13 },
      3.0,
      [embankment, roofDeck, upperRoof]
    );
    assert.equal(onTopOfRoof, true);
    assert.equal(
      computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: 3.0,
        isActivelyDragged: false,
        isHoveredCombatTarget: false,
        isStandingOnTopSurface: onTopOfRoof,
      }).blurred,
      false
    );

    // Physically underneath +6.0" upper roof at z=3.0 -> NOT on top surface
    const underUpperRoof = isUnitStandingOnTopSurface(
      { x: 24, y: 13 },
      3.0,
      [embankment, roofDeck, upperRoof]
    );
    assert.equal(underUpperRoof, false);

    // Physically underneath +3.0" roof at z=0 -> NOT on top surface
    const underRoofGround = isUnitStandingOnTopSurface(
      { x: 20, y: 13 },
      0,
      [embankment, roofDeck, upperRoof]
    );
    assert.equal(underRoofGround, false);
  });

  it("2. ⚡ Auto-Deploy Remaining & Elevated Surface Z: enforces Stage 1 -> Stage 2 legal DZ/+6\" bounds, snaps elevated embankment units to unit.z > 0, leaves 0 undeployed, lands in Turn 1 Activation 1 vs Bot, and is Ctrl+Z undoable", () => {
    const store = new EngineStore(v1_0Ruleset);
    // Cover the South DZ cleanly with a walkable +1.5" sloped embankment so auto-deployed South units land on elevated terrain
    const southEmbankment: TerrainPiece = {
      id: "dz_south_embankment_1_5",
      label: 'South DZ Embankment (+1.5")',
      presetId: "hill",
      floorZ: 1.5,
      blockingZ: 1.5,
      tags: ["elevated", "slope", "ramp", "cover"],
      points: [
        { x: 0.2, y: 0.2 },
        { x: 35.8, y: 0.2 },
        { x: 35.8, y: 5.8 },
        { x: 0.2, y: 5.8 },
      ],
    };

    setupDeploymentMatchInStore(store, {
      seed: 707,
      southController: "human",
      northController: "ai",
      extraTerrain: [southEmbankment],
    });

    assert.equal(store.getState().scenarioState?.phase, "deployment");
    assert.equal(Object.keys(store.getState().units).length, 0);

    const res = autoDeployRemainingMatchUnits(store);
    assert.equal(res.ok, true, `Auto-Deploy Remaining failed: ${res.reason ?? ""}`);
    assert.equal(res.undeployedActiveCount, 0);
    assert.equal(
      res.finalPhase,
      "activation",
      "Auto-Deploy Remaining vs Sparring Bot must land cleanly in Turn 1 Activation 1"
    );

    const st = store.getState();
    assert.equal(st.turn, 1);
    assert.equal(st.scenarioState?.phase, "activation");

    const desc = getScenarioDescriptor(st.matchConfig!.scenarioId);
    let elevatedSouthCount = 0;

    for (const prof of [
      ...st.rosters.south.profiles,
      ...st.rosters.north.profiles,
    ]) {
      const u = st.units[prof.id];
      assert.ok(u, `Unit ${prof.id} must be deployed`);
      const cls = desc.classifyDeploymentUnit(st, v1_0Ruleset, prof);
      const clamped = clampPointToDeploymentBounds(
        st,
        prof,
        { x: u.x, y: u.y },
        {
          rot: u.rot,
          allowInfiltratorBand: cls.isInfiltrator,
          infiltratorBandInches: 6,
        }
      );
      assert.ok(
        Math.hypot(clamped.x - u.x, clamped.y - u.y) <= 0.02,
        `Unit ${prof.code} exceeded DZ / +6" rim clamp`
      );
      assert.equal(
        isFootprintCleanAgainstSunkenTrenches(
          { center: { x: u.x, y: u.y }, rot: u.rot, base: prof.base },
          u.z,
          st.terrain,
          v1_0Ruleset.movement.trenchTag
        ),
        true
      );
      if (prof.side === "south" && u.y <= 5.8 && u.y >= 0.2) {
        assert.ok(
          u.z >= 1.5 - 1e-3,
          `South unit ${prof.code} on +1.5" embankment must snap to z >= 1.5" (got ${u.z}")`
        );
        elevatedSouthCount += 1;
      }
    }
    assert.ok(
      elevatedSouthCount >= 1,
      "Expected at least 1 South unit snapped onto the +1.5\" embankment"
    );

    // Ctrl+Z Undo restores pre-auto-deploy deployment phase cleanly
    assert.equal(store.canUndo(), true);
    store.undo();
    assert.equal(store.getState().scenarioState?.phase, "deployment");
    assert.equal(Object.keys(store.getState().units).length, 0);
  });

  it("3. Stage 1 INFILTRATOR Lock Badge & Clear Table / 🏠 Launchpad Flow", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      // Setup deployment phase where North (Heretic Legion) has a Stage 2 INFILTRATOR (Death Commando)
      // and South (Human) / North (Human hotseat) so we can inspect North's Stage 1 bench tray directly
      setupDeploymentMatchInStore(app.store, {
        seed: 808,
        southController: "human",
        northController: "human",
      });
      app.store.applyMatchStateMutation((draft) => {
        if (draft.scenarioState?.deployment) {
          draft.scenarioState.deployment.nextSide = "north";
          draft.scenarioState.deployment.wave = "standard";
        }
      });
      harness.flushFrames();

      // TurnHud must render "🔒 Stage 2 (Infiltrator)" badge + explicit tooltip on locked Stage 1 Infiltrators
      const turnHudRoot = app.turnHud.getRootEl();
      const lockedInfilBtns = turnHudRoot.querySelectorAll(
        '[data-infil-locked="stage2"]'
      );
      assert.ok(
        lockedInfilBtns.length >= 1,
        "Stage 1 must mark undeployed INFILTRATOR chips with data-infil-locked='stage2'"
      );
      const firstLocked = lockedInfilBtns[0];
      assert.equal(firstLocked.disabled, true);
      assert.ok(
        firstLocked.textContent.includes("🔒 Stage 2 (Infiltrator)"),
        `Expected '🔒 Stage 2 (Infiltrator)' badge, got: "${firstLocked.textContent}"`
      );
      assert.equal(
        firstLocked.getAttribute("title"),
        "INFILTRATOR deploys in Stage 2 after all non-Infiltrators are placed"
      );

      // TurnHud controller pills must say "🤖 Bot" when switched to bot, never "🤖 AI"
      app.store.setSideController("north", "ai");
      harness.flushFrames();
      const turnHudText = turnHudRoot.textContent;
      assert.ok(turnHudText.includes("🤖 Bot"));
      assert.equal(turnHudText.includes("🤖 AI"), false);

      // Click Clear Table -> Confirm Clear Table -> WelcomeOverlay stays dismissed in blank sandbox & selection clears
      app.store.selectEntity({ kind: "dz", id: app.store.getState().deploymentZones[0]!.id });
      assert.ok(app.store.getSelection());
      harness.body.querySelector("#tb-clear")!.click();
      harness.body.querySelector("#modal-confirm-clear")!.click();
      harness.flushFrames();

      assert.equal(Object.keys(app.store.getState().units).length, 0);
      assert.equal(app.store.getState().terrain.length, 0);
      assert.equal(app.store.getState().matchConfig ?? null, null);
      assert.equal(app.store.getSelection(), null);
      assert.equal(
        app.welcomeOverlay.isVisible(),
        false,
        "Clear Table must keep WelcomeOverlay dismissed so the user stays in Blank Sandbox"
      );
      assert.equal(app.welcomeOverlay.isDismissedForSession(), true);

      // Empty-board top strip exposes compact 🏠 Launchpad trigger that reopens WelcomeOverlay on demand
      const launchpadBtn = harness.body.querySelector("#rib-open-launchpad");
      assert.ok(
        launchpadBtn,
        "Blank board status strip must render compact #rib-open-launchpad button"
      );
      assert.ok(launchpadBtn.textContent.includes("🏠 Launchpad"));
      launchpadBtn.click();
      harness.flushFrames();
      assert.equal(
        app.welcomeOverlay.isVisible(),
        true,
        "Clicking 🏠 Launchpad must reopen WelcomeOverlay"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("4. Bot-to-Human Handoff, 🤖 Last Bot Action Pill, ⚔ YOUR ACTIVATION Prompt, [ / ] Cycle Stack (1/N) & Charge-after-Move Ctrl+Z Hint", () => {
    const harness = installDomHarness({ search: "?demo=1&seed=515" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      // Force Turn 1 Activation 1 to begin on the North Sparring Bot side
      app.store.applyMatchStateMutation((draft) => {
        draft.activeSide = "north";
        draft.activeActivation = null;
        if (draft.scenarioState) {
          draft.scenarioState.phase = "activation";
        }
      });
      harness.flushFrames();

      assert.equal(getAwaitingSide(app.store.getState(), v1_0Ruleset), "north");
      assert.equal(isSideAiControlled(app.store.getState(), "north"), true);

      // Step through one complete Sparring Bot activation via Confirm Bot Action
      const northUnitIds = new Set(
        app.store.getState().rosters.north.profiles.map((p) => p.id)
      );
      let botSteps = 0;
      let lastActedBotUnitId: string | null = null;
      while (
        getAwaitingSide(app.store.getState(), v1_0Ruleset) === "north" &&
        botSteps < 20
      ) {
        const preview = app.aiPreviewCache.getPreview(app.store);
        assert.ok(preview, "Expected active bot preview while awaiting North");
        if (preview.overlay.actorUnitId) {
          lastActedBotUnitId = preview.overlay.actorUnitId;
          // Simulate auto-selection of the acting bot unit on canvas
          app.store.selectUnit(preview.overlay.actorUnitId);
        }
        const stepRes = app.aiPreviewCache.confirmCurrentPreview(app.store);
        assert.equal(stepRes.ok, true);
        botSteps += 1;
      }
      harness.flushFrames();

      assert.ok(botSteps >= 2, "Bot should execute at least start + end activation");
      assert.equal(
        getAwaitingSide(app.store.getState(), v1_0Ruleset),
        "south",
        "Turn must hand off to human South side after Bot completes activation"
      );

      // 4a. Exhausted Bot unit deselected on handoff
      const selAfterHandoff = app.store.getSelection();
      assert.equal(
        selAfterHandoff,
        null,
        "Bot-to-Human handoff must clear selection off the exhausted bot unit"
      );

      // 4b. 🤖 Last Bot Action spotlight pill populated with clickable [CODE] & ✕ dismiss
      const lastBotRec = app.aiPreviewCache.getLastBotAction(app.store);
      assert.ok(lastBotRec, "Last Bot Action record must be populated");
      assert.equal(lastBotRec.side, "north");
      if (lastActedBotUnitId) {
        assert.equal(lastBotRec.unitId, lastActedBotUnitId);
      }

      const actBarEl = harness.body.querySelector("#activation-bar")!;
      const lastBotPill = actBarEl.querySelector("#bot-last-action-pill");
      assert.ok(lastBotPill, "ActivationBar must render #bot-last-action-pill");
      assert.ok(lastBotPill.textContent.includes("🤖 Bot:"));

      // 4c. Unmistakable Human Turn Prompt with Next Ready ⏭
      const humanPrompt = actBarEl.querySelector("#act-human-turn-prompt");
      assert.ok(
        humanPrompt,
        "ActivationBar must show unmistakable Human Turn Prompt when awaiting human"
      );
      assert.ok(humanPrompt.textContent.includes("⚔ YOUR ACTIVATION"));
      assert.ok(
        humanPrompt.textContent.includes("Select a ready unit on the board or ribbon")
      );
      const nextReadyBtn = actBarEl.querySelector("#act-human-next-ready")!;
      assert.ok(nextReadyBtn && nextReadyBtn.textContent.includes("Next Ready"));

      // Clicking [CODE] chip in Last Bot Action inspects that bot unit
      const botCodeChip = lastBotPill.querySelector("[data-bot-last-unit]")!;
      assert.ok(botCodeChip, "Last Bot Action pill must have clickable [CODE] chip");
      botCodeChip.click();
      harness.flushFrames();
      assert.ok(
        app.store.getSelection()?.kind === "unit" &&
          northUnitIds.has(app.store.getSelection()!.id),
        "Clicking [CODE] chip must select that bot unit for inspection"
      );

      // Clicking ✕ dismisses Last Bot Action pill cleanly
      const dismissPillBtn = actBarEl.querySelector("#bot-last-action-dismiss")!;
      dismissPillBtn.click();
      harness.flushFrames();
      assert.equal(actBarEl.querySelector("#bot-last-action-pill"), null);

      // Clear selection -> back to Human Turn Prompt -> click Next Ready ⏭ -> selects a friendly South unit
      app.store.selectEntity(null);
      harness.flushFrames();
      actBarEl.querySelector("#act-human-next-ready")!.click();
      harness.flushFrames();
      const chosenSouthId = app.store.getSelection()?.id;
      assert.ok(
        chosenSouthId &&
          app.store
            .getState()
            .rosters.south.profiles.some((p) => p.id === chosenSouthId),
        "Next Ready ⏭ must select a ready human South unit"
      );

      // 4d. Disabled Charge-after-Move Ctrl+Z hint + 🔒 Override framing
      app.store.startUnitActivation({
        unitId: chosenSouthId!,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      app.store.updateActiveActivation(
        { movementSlot: "move", moveUsedInches: 2.5 },
        { commit: false }
      );
      harness.flushFrames();

      const chargeBtn = actBarEl.querySelector("#act-btn-charge")!;
      assert.equal(chargeBtn.disabled, true);
      assert.equal(chargeBtn.getAttribute("title"), CHARGE_AFTER_MOVE_UNDO_HINT);
      const chargeUndoHint = actBarEl.querySelector("#act-charge-undo-hint");
      assert.ok(
        chargeUndoHint,
        "Must render inline Charge-after-Move Ctrl+Z hint badge when Move slot was already used"
      );
      assert.ok(chargeUndoHint.textContent.includes("Ctrl+Z"));

      const overrideBtn = actBarEl.querySelector("#act-btn-override")!;
      assert.equal(overrideBtn.getAttribute("title"), REFEREE_OVERRIDE_TOOLTIP);
      assert.ok(
        overrideBtn
          .getAttribute("title")!
          .includes("Tabletop hand-of-God (Ctrl+Z safe)")
      );

      // 4e. Conditional [ / ] Cycle Stack (1/N) pill on XcomHoverCard strictly at 2+ stacked targets
      const sState = app.store.getState();
      const southProf =
        sState.rosters.south.profiles.find((p) =>
          extractUnitCombatActions(sState, v1_0Ruleset, p.id).some(
            (a) => a.parsed.blastRadiusInches >= 2
          )
        ) ?? sState.rosters.south.profiles[0]!;
      const northProfs = sState.rosters.north.profiles.slice(0, 2);
      assert.equal(northProfs.length, 2);

      // Place BLAST-equipped attacker & 2 targets in clear open LoS within 6", with the 2 targets 1.2" apart
      app.store.applyMatchStateMutation((draft) => {
        draft.terrain = [];
        draft.units[southProf.id] = {
          x: 18,
          y: 14,
          z: 0,
          rot: 0,
          markers: {},
          flags: [],
        };
        draft.units[northProfs[0].id] = {
          x: 18,
          y: 20,
          z: 0,
          rot: 180,
          markers: {},
          flags: [],
        };
        draft.units[northProfs[1].id] = {
          x: 19.2,
          y: 20,
          z: 0,
          rot: 180,
          markers: {},
          flags: [],
        };
      });

      const grenadeAction = extractUnitCombatActions(
        app.store.getState(),
        v1_0Ruleset,
        southProf.id
      ).find((a) => a.parsed.blastRadiusInches >= 2);
      assert.ok(grenadeAction, "Expected BLAST Grenades action on New Antioch preset model");

      const preview2 = buildCombatPreviewContext({
        state: app.store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: southProf.id,
        action: grenadeAction,
        targetUnitId: northProfs[0].id,
      });
      assert.ok(preview2 && (preview2.affectedTargets?.length ?? 0) >= 2);
      app.xcomHoverCard.update(
        { cursorScreen: { x: 400, y: 300 }, targetLocked: true },
        preview2
      );
      const stackPill2 = app.xcomHoverCard
        .getRootEl()
        .querySelector("[data-xcom-cycle-stack-pill]");
      assert.ok(
        stackPill2,
        "XcomHoverCard must show [ / ] Cycle Stack (1/N) pill when 2+ targets are stacked"
      );
      assert.equal(
        stackPill2.textContent.trim(),
        `[ / ] Cycle Stack (1/${preview2.affectedTargets!.length})`
      );

      // Move 2nd target far away so only 1 target is affected -> pill must be hidden
      app.store.applyMatchStateMutation((draft) => {
        draft.units[northProfs[1].id].x = 34;
        draft.units[northProfs[1].id].y = 34;
      });
      const preview1 = buildCombatPreviewContext({
        state: app.store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: southProf.id,
        action: grenadeAction,
        targetUnitId: northProfs[0].id,
      });
      assert.ok(preview1 && (preview1.affectedTargets?.length ?? 0) === 1);
      app.xcomHoverCard.update(
        { cursorScreen: { x: 400, y: 300 }, targetLocked: true },
        preview1
      );
      assert.equal(
        app.xcomHoverCard
          .getRootEl()
          .querySelector("[data-xcom-cycle-stack-pill]"),
        null,
        "XcomHoverCard must hide [ / ] Cycle Stack pill when only 1 target is present"
      );
    } finally {
      harness.cleanup();
    }
  });
});
