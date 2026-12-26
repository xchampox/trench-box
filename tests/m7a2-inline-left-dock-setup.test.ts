import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { bootstrap } from "../src/main";
import {
  CONTEXTUAL_HELP_CONTROLS,
  CONTEXTUAL_HELP_ZONES,
} from "../src/ui/contextualHelpOverlay";
import { shouldHideSightlinePanel } from "../src/ui/leftTacticalDock";
import { isMatchPastTerrainReview } from "../src/ui/topBar";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "index.html");

/* ============================================================================
 * Minimal Self-Contained Headless DOM Harness for M7A.2 End-to-End Setup Tests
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
  parent._nodes = [];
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
        else if (k === "open") {
          el.open = true;
          el.setAttribute(k, v);
        } else if (k === "disabled") {
          el.disabled = true;
          el.setAttribute(k, v);
        } else if (k === "selected") {
          el.selected = true;
          el.setAttribute(k, v);
        } else el.setAttribute(k, v);
      }
      const curParent = stack[stack.length - 1];
      curParent.appendChild(el);
      if (tag === "option" && el.selected && curParent.tagName === "SELECT") {
        curParent.value = el.value;
      }
      if (!selfClosing) {
        stack.push(el);
      }
    } else if (m[5]) {
      const txt = m[5]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'");
      stack[stack.length - 1]._nodes.push(txt);
    }
  }
}

function matchesSimple(el: StubElement, simple: string): boolean {
  let rest = simple.trim();
  if (!rest) return true;

  const notMatches: string[] = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_m, inner: string) => {
    notMatches.push(inner.trim());
    return "";
  });

  const attrMatches: Array<{ name: string; val?: string }> = [];
  rest = rest.replace(
    /\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g,
    (_m, name: string, v1?: string, v2?: string, v3?: string) => {
      const val = v1 ?? v2 ?? v3;
      attrMatches.push(val === undefined ? { name } : { name, val });
      return "";
    }
  );

  const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    rest = rest.replace(idMatch[0], "");
  }

  const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
  for (const cm of classMatches) {
    if (!el.classList.contains(cm[1])) return false;
    rest = rest.replace(cm[0], "");
  }

  const tag = rest.trim();
  if (tag && tag !== "*" && el.tagName !== tag.toUpperCase()) return false;

  for (const attr of attrMatches) {
    const actual = el.getAttribute(attr.name);
    if (actual === null) return false;
    if (attr.val !== undefined && actual !== attr.val) return false;
  }

  for (const neg of notMatches) {
    if (matchesSimple(el, neg)) return false;
  }

  return true;
}

function matchesSelector(el: StubElement, selector: string): boolean {
  for (const commaPart of selector.split(",")) {
    const parts = commaPart.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    if (!matchesSimple(el, parts[parts.length - 1])) continue;
    if (parts.length === 1) return true;
    let cur: StubElement | null = el.parentElement;
    let idx = parts.length - 2;
    while (cur && idx >= 0) {
      if (matchesSimple(cur, parts[idx])) idx -= 1;
      cur = cur.parentElement;
    }
    if (idx < 0) return true;
  }
  return false;
}

class StubElement {
  tagName: string;
  id = "";
  _className = "";
  classList: StubClassList;
  value = "";
  checked = false;
  disabled = false;
  selected = false;
  open = false;
  files: Array<{ text: () => Promise<string> }> | null = null;
  children: StubElement[] = [];
  _nodes: Array<StubElement | string> = [];
  parentElement: StubElement | null = null;
  parentNode: StubElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string>;
  scrollTop = 0;
  clientWidth = 350;
  clientHeight = 760;
  offsetWidth = 350;
  offsetHeight = 760;
  width = 1000;
  height = 700;
  private _attrs: Record<string, string> = {};
  private _innerHTML = "";
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new StubClassList(this);
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, prop: string | symbol) => {
        if (typeof prop !== "string") return undefined;
        const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        return this._attrs[`data-${kebab}`];
      },
      set: (_t, prop: string | symbol, val: unknown) => {
        if (typeof prop !== "string") return true;
        const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        this._attrs[`data-${kebab}`] = String(val);
        return true;
      },
      deleteProperty: (_t, prop: string | symbol) => {
        if (typeof prop !== "string") return true;
        const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        delete this._attrs[`data-${kebab}`];
        return true;
      },
    });
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = String(val || "");
    this.classList._syncFromClassName(this._className);
  }

  get title(): string {
    return this._attrs.title ?? "";
  }

  set title(val: string) {
    this._attrs.title = String(val);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(val: string) {
    this._innerHTML = String(val || "");
    parseHtmlInto(this, this._innerHTML);
  }

  get textContent(): string {
    return this._nodes
      .map((n) => (typeof n === "string" ? n : n.textContent))
      .join("");
  }

  set textContent(val: string | null) {
    this.children = [];
    this._nodes = [String(val ?? "")];
  }

  appendChild(child: StubElement): StubElement {
    if (child.parentElement) child.parentElement.removeChild(child);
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
    this.parentElement?.removeChild(this);
  }

  setAttribute(k: string, v: string): void {
    this._attrs[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = String(v);
    if (k === "open") this.open = true;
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
    if (k === "open") this.open = false;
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
    stopPropagation?: () => void;
    preventDefault?: () => void;
  }): boolean {
    if (ev && typeof ev === "object" && !ev.target) {
      try {
        Object.defineProperty(ev, "target", {
          value: this,
          configurable: true,
        });
      } catch {
        // ignore
      }
    }
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of [...arr]) fn(ev);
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

  setValueAndEmitChange(val: string): void {
    this.value = val;
    this.dispatchEvent({
      type: "change",
      target: this,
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
      right: 1536,
      bottom: 864,
      width: 1536,
      height: 864,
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
        set(
          target: Record<string, unknown>,
          prop: string | symbol,
          val: unknown
        ) {
          target[prop as string] = val;
          return true;
        },
      }
    );
  }
}

interface DomHarness {
  body: StubElement;
  setClipboardText: (txt: string) => void;
  flushFrames: () => void;
  cleanup: () => void;
}

function installDomHarness(opts?: { search?: string }): DomHarness {
  const indexHtml = fs
    .readFileSync(INDEX_HTML_PATH, "utf8")
    .replace(/^\uFEFF/, "");
  const bodyMatch = indexHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  assert.ok(bodyMatch, "index.html must contain a <body> section");

  const body = new StubElement("body");
  body.innerHTML = bodyMatch[1];

  const storage = new Map<string, string>();
  const rafQueue: Array<() => void> = [];
  const resizeCallbacks: Array<() => void> = [];
  let clipboardText = "";

  const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator"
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

  const navigatorStub = {
    clipboard: {
      readText: async () => clipboardText,
      writeText: async () => {},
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

  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  let nextTimerId = 1;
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
    innerWidth: 1536,
    innerHeight: 864,
    devicePixelRatio: 1.25,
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
    setTimeout: (_fn: () => void) => nextTimerId++,
    clearTimeout: () => {},
    requestAnimationFrame: rafStub,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ position: "static" }),
    navigator: navigatorStub,
    localStorage: localStorageStub,
  };

  class StubResizeObserver {
    constructor(cb: () => void) {
      resizeCallbacks.push(cb);
    }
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
  Object.defineProperty(globalThis, "navigator", {
    value: navigatorStub,
    configurable: true,
    writable: true,
  });

  return {
    body,
    setClipboardText: (txt: string) => {
      clipboardText = txt;
    },
    flushFrames: () => {
      for (const cb of [...resizeCallbacks]) cb();
      while (rafQueue.length > 0) rafQueue.shift()!();
    },
    cleanup: () => {
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    },
  };
}

/** Synthetic campaign warband with ambiguous spillover (2 identical-cost 21D Wretched over rating). */
function buildAmbiguousSpilloverCampaignJson(): string {
  return JSON.stringify({
    "warband-name": "Ashen Raiders",
    "faction-id": "fc_hereticlegion",
    "ducat-rating": 60,
    "glory-rating": 0,
    models: [
      {
        "model-id": "md_hereticpriest",
        "custom-name": "Father Vex",
        cost: { ducats: 60, glory: 0 },
        equipment: [],
      },
      {
        "model-id": "md_wretched",
        "custom-name": "Wretched Alpha",
        cost: { ducats: 21, glory: 0 },
        equipment: [],
      },
      {
        "model-id": "md_wretched",
        "custom-name": "Wretched Beta",
        cost: { ducats: 21, glory: 0 },
        equipment: [],
      },
    ],
  });
}

describe("M7A.2 — Live LeftTacticalDock Pre-Game & terrain_review Setup Workspace", () => {
  it("1. boots bare '/' 100% empty with 0 blocking MatchSetupModal overlay and launches directly into live Left-Dock terrain_review", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      // Blank Sandbox Boot Invariant
      const st0 = app.store.getState();
      assert.equal(Object.keys(st0.units).length, 0, "Bare '/' must boot with 0 units");
      assert.equal(st0.terrain.length, 0, "Bare '/' must boot with 0 terrain");
      assert.equal(st0.matchConfig ?? null, null, "Bare '/' must boot with matchConfig == null");
      assert.equal(app.welcomeOverlay.isVisible(), true, "WelcomeOverlay must be visible on bare '/'");
      assert.equal(app.preGameSetupPanel.isOpen(), false, "PreGameSetupPanel must be idle/hidden on bare '/'");

      // Zero blocking MatchSetupModal mount or backdrop anywhere in the DOM
      assert.equal(harness.body.querySelector("#match-setup-modal"), null);
      assert.equal(harness.body.querySelector("#match-setup-modal-mount"), null);

      // Collapse Left Dock first, then click ⚔ New Scenario Match on WelcomeOverlay -> un-shades dock, focuses Tactical HUD, enters live terrain_review
      app.leftTacticalDock.setCollapsed(true);
      assert.equal(app.leftTacticalDock.isCollapsed(), true);

      const newMatchCard = harness.body.querySelector(
        '[data-wo-action="match_setup"]'
      )!;
      assert.ok(newMatchCard, "WelcomeOverlay New Scenario Match card must exist");
      newMatchCard.click();
      harness.flushFrames();

      assert.equal(app.welcomeOverlay.isVisible(), false, "WelcomeOverlay must dismiss");
      assert.equal(app.leftTacticalDock.isCollapsed(), false, "LeftTacticalDock must un-shade");
      assert.equal(app.leftTacticalDock.getActiveMode(), "tactical");
      assert.equal(app.store.getState().scenarioState?.phase, "terrain_review");
      assert.ok(app.store.getState().terrain.length > 0, "Live terrain_review battlefield must render immediately");
      assert.ok(app.store.getState().deploymentZones.length === 2, "South & North DZs must be visible");
      assert.ok(app.store.getState().scenarioMarkers.length >= 5, "Objective anchors must be visible");
      assert.equal(harness.body.querySelector("#match-setup-modal"), null, "0 blocking modal backdrops");

      // 📐 2.5D SIGHTLINE is hidden during terrain_review to reclaim ~160px on 1536x864 screens
      const losSlot = harness.body.querySelector("#left-dock-los-slot")!;
      assert.equal(
        losSlot.classList.contains("hidden"),
        true,
        "#left-dock-los-slot must be hidden during terrain_review"
      );

      // .combat-hud-log is empty & hidden
      const hudLog = harness.body.querySelector(".combat-hud-log");
      if (hudLog) {
        assert.equal(hudLog.classList.contains("hidden"), true);
        assert.equal(hudLog.innerHTML.trim(), "");
      }

      // Lock Terrain & Roll Off DZs -> advances to deployment_rolloff and restores 📐 2.5D SIGHTLINE
      harness.body.querySelector("#pgs-lock-terrain")!.click();
      harness.flushFrames();
      assert.equal(app.store.getState().scenarioState?.phase, "deployment_rolloff");
      assert.equal(app.preGameSetupPanel.isOpen(), false);
      assert.equal(
        losSlot.classList.contains("hidden"),
        false,
        "#left-dock-los-slot must be restored automatically once past terrain_review"
      );
      assert.ok(
        harness.body.querySelector("#thud-dz-swap"),
        "TurnHud deployment_rolloff controls must take over immediately"
      );
      assert.ok(harness.body.querySelector("#thud-dz-confirm"));
    } finally {
      harness.cleanup();
    }
  });

  it("2. regenerates MatchState.terrain live on Size (36x36 <-> 48x48), Archetype, Symmetry, and Reroll Seed changes with Golden Rules telemetry", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      harness.body.querySelector("#tb-open-match-setup")!.click();
      assert.equal(app.store.getState().scenarioState?.phase, "terrain_review");
      assert.equal(app.store.getState().board.width, 36);

      const auditBanner0 = harness.body.querySelector("#pgs-audit-banner")!;
      assert.ok(auditBanner0);
      assert.match(auditBanner0.textContent, /Golden Rules Verified/);
      assert.match(auditBanner0.textContent, /Objectives 60mm/);
      assert.match(auditBanner0.textContent, /DZ Staging/);
      assert.match(auditBanner0.textContent, /60mm Routes/);
      assert.match(auditBanner0.textContent, /0 Bowling Alleys/);
      assert.match(auditBanner0.textContent, /p\. 32 Quotas/);

      // Change Size: 36"x36" -> 48"x48" -> back to 36"x36"
      const terrainSig36 = JSON.stringify(app.store.getState().terrain.map((t) => t.points));
      harness.body.querySelector("#pgs-board-size")!.setValueAndEmitChange("48");
      assert.equal(app.store.getState().board.width, 48);
      assert.equal(app.store.getState().board.height, 48);
      assert.notEqual(
        JSON.stringify(app.store.getState().terrain.map((t) => t.points)),
        terrainSig36
      );
      harness.body.querySelector("#pgs-board-size")!.setValueAndEmitChange("36");
      assert.equal(app.store.getState().board.width, 36);

      // Switch to XII. Great War (all 3 archetypes unlocked) then change Archetype: no_mans_land -> trench_lines
      harness.body.querySelector("#pgs-scenario")!.setValueAndEmitChange("great_war");
      assert.equal(app.store.getState().matchConfig?.scenarioId, "great_war");
      const sigNml = JSON.stringify(app.store.getState().terrain.map((t) => t.points));
      harness.body.querySelector("#pgs-archetype")!.setValueAndEmitChange("trench_lines");
      assert.equal(app.store.getState().matchConfig?.archetype, "trench_lines");
      assert.notEqual(
        JSON.stringify(app.store.getState().terrain.map((t) => t.points)),
        sigNml
      );

      // Change Symmetry: rotational_180 -> asymmetric
      const sigRot = JSON.stringify(app.store.getState().terrain.map((t) => t.points));
      harness.body.querySelector("#pgs-symmetry")!.setValueAndEmitChange("asymmetric");
      assert.equal(app.store.getState().matchConfig?.symmetry, "asymmetric");
      assert.notEqual(
        JSON.stringify(app.store.getState().terrain.map((t) => t.points)),
        sigRot
      );

      // Click Reroll Seed -> new seed & fresh terrain
      const seedBefore = app.store.getState().matchConfig!.seed;
      const sigBeforeReroll = JSON.stringify(app.store.getState().terrain.map((t) => t.points));
      harness.body.querySelector("#pgs-reroll-seed")!.click();
      assert.notEqual(app.store.getState().matchConfig!.seed, seedBefore);
      assert.notEqual(
        JSON.stringify(app.store.getState().terrain.map((t) => t.points)),
        sigBeforeReroll
      );
      assert.match(
        harness.body.querySelector("#pgs-audit-banner")!.textContent,
        /pcs • \d+(?:\.\d+)?ms/
      );
    } finally {
      harness.cleanup();
    }
  });

  it("3. wires South & North Force cards in Left Dock (Match Mode, Presets, Clipboard Paste JSON, collapsible/auto-expanding Active ↔ Bench reserves)", async () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      harness.body.querySelector("#tb-open-match-setup")!.click();

      // Match Mode presets update live controllers on MatchState
      assert.equal(app.store.getState().matchConfig?.controllers?.south, "human");
      assert.equal(app.store.getState().matchConfig?.controllers?.north, "ai");

      harness.body.querySelector('[data-pgs-ctrl-preset="human_human"]')!.click();
      assert.equal(app.store.getState().matchConfig?.controllers?.north, "human");

      harness.body.querySelector('[data-pgs-ctrl-preset="ai_ai"]')!.click();
      assert.equal(app.store.getState().matchConfig?.controllers?.south, "ai");
      assert.equal(app.store.getState().matchConfig?.controllers?.north, "ai");

      // Per-force Human / Bot toggle
      harness.body.querySelector('[data-pgs-ctrl="south:human"]')!.click();
      assert.equal(app.store.getState().matchConfig?.controllers?.south, "human");

      // Preset switching updates live MatchState.rosters[side]
      const northSel = harness.body.querySelector("#pgs-force-sel-north")!;
      northSel.setValueAndEmitChange("preset:heretic_legion_800");
      assert.match(app.store.getState().rosters.north.name, /Heretic/i);

      // Standard preset Roster & Reserves drawer starts collapsed by default for compact 1536x864 ergonomics
      const southDrawerDefault = harness.body.querySelector(
        '[data-pgs-roster-details="south"]'
      )!;
      assert.equal(
        southDrawerDefault.open,
        false,
        "Standard preset Roster & Reserves drawer must be collapsed by default"
      );

      // Clipboard Paste JSON with ambiguous spillover auto-expands the Roster & Reserves drawer
      harness.setClipboardText(buildAmbiguousSpilloverCampaignJson());
      harness.body.querySelector('[data-pgs-paste-clip="south"]')!.click();
      await new Promise((r) => setTimeout(r, 15));

      const southDrawerAfterImport = harness.body.querySelector(
        '[data-pgs-roster-details="south"]'
      )!;
      assert.equal(
        southDrawerAfterImport.open,
        true,
        "Imported roster with reserve spillover must auto-expand Roster & Reserves drawer"
      );
      assert.ok(
        harness.body
          .querySelector("#pgs-force-sel-south")!
          .textContent.includes("Imported: Ashen Raiders"),
        'Preset dropdown must display "Imported: <Name>" when custom JSON is active'
      );

      // Toggle Active <-> Bench chip updates live MatchState.rosters.south
      const countBefore = app.store.getState().rosters.south.profiles.length;
      const chip1 = harness.body.querySelector('[data-pgs-unit-chip="south:1"]')!;
      chip1.click();
      const countAfter = app.store.getState().rosters.south.profiles.length;
      assert.notEqual(countAfter, countBefore, "Toggling Active ↔ Bench chip must update live roster");

      // Lock Terrain transitions cleanly to deployment_rolloff with current active roster
      harness.body.querySelector("#pgs-lock-terrain")!.click();
      assert.equal(app.store.getState().scenarioState?.phase, "deployment_rolloff");
      assert.equal(app.store.getState().rosters.south.profiles.length, countAfter);
    } finally {
      harness.cleanup();
    }
  });

  it("4. guards mid-match #tb-open-match-setup & TurnHud ⚙ with 2-click Confirm New Match Setup? and supports Standalone Map mode with 0 units", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      // Enter terrain_review then advance to deployment_rolloff (past terrain_review)
      harness.body.querySelector("#tb-open-match-setup")!.click();
      harness.body.querySelector("#pgs-lock-terrain")!.click();
      assert.equal(app.store.getState().scenarioState?.phase, "deployment_rolloff");
      assert.equal(isMatchPastTerrainReview(app.store.getState()), true);

      // 1st click on TopBar #tb-open-match-setup arms 2-click safety confirmation without resetting
      const tbMatchBtn = harness.body.querySelector("#tb-open-match-setup")!;
      tbMatchBtn.click();
      assert.equal(app.topBar.isMatchSetupConfirmArmed(), true);
      assert.equal(tbMatchBtn.textContent.trim(), "Confirm New Match Setup?");
      assert.equal(app.store.getState().scenarioState?.phase, "deployment_rolloff");

      // 2nd click confirms and resets back into live terrain_review
      tbMatchBtn.click();
      assert.equal(app.topBar.isMatchSetupConfirmArmed(), false);
      assert.equal(app.store.getState().scenarioState?.phase, "terrain_review");

      // Advance again to test TurnHud ⚙ (#thud-open-setup) 2-click safety guard
      harness.body.querySelector("#pgs-lock-terrain")!.click();
      assert.equal(app.store.getState().scenarioState?.phase, "deployment_rolloff");

      const hudSetupBtn = harness.body.querySelector("#thud-open-setup")!;
      hudSetupBtn.click();
      assert.equal(app.turnHud.isMatchSetupConfirmArmed(), true);
      assert.equal(hudSetupBtn.textContent.trim(), "Confirm New Match Setup?");
      assert.equal(app.store.getState().scenarioState?.phase, "deployment_rolloff");

      hudSetupBtn.click();
      assert.equal(app.turnHud.isMatchSetupConfirmArmed(), false);
      assert.equal(app.store.getState().scenarioState?.phase, "terrain_review");

      // Switch to 🌍 Standalone Map mode -> matchConfig == null, 0 units, terrain live, 2.5D Sightline hidden
      harness.body.querySelector('[data-pgs-mode="standalone_map"]')!.click();
      assert.equal(app.store.getState().matchConfig ?? null, null);
      assert.equal(Object.keys(app.store.getState().units).length, 0);
      assert.ok(app.store.getState().terrain.length > 0);
      assert.equal(app.preGameSetupPanel.isStandaloneOpen(), true);
      assert.equal(
        harness.body.querySelector("#left-dock-los-slot")!.classList.contains("hidden"),
        true,
        "2.5D Sightline must be hidden while Standalone Map generator is open with 0 deployed units"
      );
      assert.equal(
        shouldHideSightlinePanel({
          phase: null,
          isStandaloneSetupOpen: true,
          deployedUnitCount: 2,
        }),
        false,
        "2.5D Sightline must restore when sandbox has deployed units"
      );

      // Click ✓ Done (Edit Sandbox) -> closes generator drawer while keeping generated terrain on sandbox table
      const terrainCountBeforeDone = app.store.getState().terrain.length;
      harness.body.querySelector("#pgs-done-sandbox")!.click();
      assert.equal(app.preGameSetupPanel.isStandaloneOpen(), false);
      assert.equal(app.preGameSetupPanel.isOpen(), false);
      assert.equal(app.leftTacticalDock.getActiveMode(), "spawner");
      assert.equal(app.store.getState().matchConfig ?? null, null);
      assert.equal(app.store.getState().terrain.length, terrainCountBeforeDone);
    } finally {
      harness.cleanup();
    }
  });

  it("5. enforces 0 'AI' user-facing labels across PreGameSetupPanel DOM and help registries", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      harness.body.querySelector("#tb-open-match-setup")!.click();
      const setupText = harness.body.querySelector("#pregame-setup-panel")!.textContent;
      assert.equal(
        /\bAI\b/.test(setupText),
        false,
        `PreGameSetupPanel DOM must contain 0 'AI' labels, got: ${setupText}`
      );
      assert.ok(setupText.includes("🤖 Bot"), "Expected '🤖 Bot' controller labels");

      for (const z of CONTEXTUAL_HELP_ZONES) {
        assert.equal(
          /\bAI\b/.test(`${z.title} ${z.summary} ${(z.bullets ?? []).join(" ")}`),
          false
        );
      }
      for (const c of CONTEXTUAL_HELP_CONTROLS) {
        assert.equal(
          /\bAI\b/.test(`${c.title} ${c.inTrenchBox} ${c.tabletopRule}`),
          false
        );
        for (const sel of c.selectors) {
          assert.equal(
            sel.includes("#msm-"),
            false,
            `Help control ${c.id} must have 0 stale #msm-* selectors`
          );
        }
      }
    } finally {
      harness.cleanup();
    }
  });
});
