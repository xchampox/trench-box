import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { bootstrap } from "../src/main";
import {
  extractUnitCombatActions,
  getProvingGroundBench,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { AssistToast } from "../src/ui/assistToast";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "index.html");
const MAIN_TS_PATH = path.join(REPO_ROOT, "src", "main.ts");
const LEFT_DOCK_TS_PATH = path.join(
  REPO_ROOT,
  "src",
  "ui",
  "leftTacticalDock.ts"
);
const AUTOSAVE_STORAGE_KEY = "trench_box.autosave.v1";

/* ============================================================================
 * Minimal Lightweight DOM Harness (zero external deps, parses real index.html)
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
    for (const t of tokens) {
      if (t) this.set.add(t);
    }
    this._syncToClassName();
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) {
      this.set.delete(t);
    }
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
    if (force) {
      this.set.add(token);
    } else {
      this.set.delete(token);
    }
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
        } else el.setAttribute(k, v);
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) {
        stack.push(el);
      }
    } else if (m[5]) {
      stack[stack.length - 1]._text += m[5]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"');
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
  _innerHTML = "";
  value = "";
  checked = false;
  disabled = false;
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
    parseHtmlInto(this, this._innerHTML);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }

  set textContent(val: string | null) {
    this._text = String(val ?? "");
    this.children = [];
  }

  get options(): StubElement[] {
    return this.children.filter((c) => c.tagName === "OPTION");
  }

  appendChild(child: StubElement): StubElement {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    child.parentNode = null;
    return child;
  }

  remove(): void {
    if (this.parentElement) {
      this.parentElement.removeChild(this);
    }
  }

  setAttribute(k: string, v: string): void {
    this._attrs[k] = String(v);
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = String(v);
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

  dispatchEvent(ev: { type: string; target?: unknown; stopPropagation?: () => void; preventDefault?: () => void }): boolean {
    if (ev && typeof ev === "object" && !ev.target) {
      try {
        Object.defineProperty(ev, "target", {
          value: this,
          configurable: true,
        });
      } catch {
        // ignore non-configurable native Event target if already defined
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

  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
    x: number;
    y: number;
  } {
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

interface DomHarness {
  body: StubElement;
  storage: Map<string, string>;
  flushFramesAndObservers: () => void;
  cleanup: () => void;
}

function installDomHarnessFromIndexHtml(opts?: {
  search?: string;
  autosaveJson?: string | null;
}): DomHarness {
  const indexHtml = fs
    .readFileSync(INDEX_HTML_PATH, "utf8")
    .replace(/^\uFEFF/, "");
  const bodyMatch = indexHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  assert.ok(bodyMatch, "index.html must contain a <body> section");

  const body = new StubElement("body");
  body.innerHTML = bodyMatch[1];

  const storage = new Map<string, string>();
  if (opts?.autosaveJson) {
    storage.set(AUTOSAVE_STORAGE_KEY, opts.autosaveJson);
  }

  const rafQueue: Array<() => void> = [];
  const resizeCallbacks: Array<() => void> = [];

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

  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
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
    private cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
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

  return {
    body,
    storage,
    flushFramesAndObservers: () => {
      for (const cb of [...resizeCallbacks]) cb();
      while (rafQueue.length > 0) {
        const next = rafQueue.shift()!;
        next();
      }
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

describe("App Boot Smoke — index.html Mount Parity, Synchronous Boot & Single IDLE Badge", () => {
  it("1. verifies real index.html contains #app mount and src/main.ts module entry with zero stale #left-dock-combat-slot lookups", () => {
    const indexHtml = fs
      .readFileSync(INDEX_HTML_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    const mainTs = fs
      .readFileSync(MAIN_TS_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    const leftDockTs = fs
      .readFileSync(LEFT_DOCK_TS_PATH, "utf8")
      .replace(/^\uFEFF/, "");

    assert.match(
      indexHtml,
      /<script[^>]+src=["']\/src\/main\.ts["'][^>]*>/i,
      "index.html must load /src/main.ts"
    );

    // Extract every #id queried directly on document during boot in src/main.ts
    const docIdQueries = [
      ...mainTs.matchAll(/document\.querySelector(?:<[^>]+>)?\(\s*["']#([a-zA-Z0-9_-]+)["']\s*\)/g),
    ].map((m) => m[1]);
    assert.ok(docIdQueries.length > 0, "Expected at least one document #id mount query in src/main.ts");
    for (const id of docIdQueries) {
      const idRe = new RegExp(`\\bid=["']${id}["']`);
      assert.match(
        indexHtml,
        idRe,
        `index.html is missing required boot mount element #${id}`
      );
    }

    // Extract every #id queried on appRoot in src/main.ts and confirm it exists in appRoot.innerHTML
    const appRootIdQueries = [
      ...mainTs.matchAll(/appRoot\.querySelector(?:<[^>]+>)?\(\s*["']#([a-zA-Z0-9_-]+)["']\s*\)/g),
    ].map((m) => m[1]);
    assert.ok(appRootIdQueries.length > 0);
    for (const id of appRootIdQueries) {
      const idRe = new RegExp(`\\bid=["']${id}["']`);
      assert.match(
        mainTs,
        idRe,
        `src/main.ts queries #${id} on appRoot but never renders id="${id}" in app shell markup`
      );
    }

    assert.equal(
      leftDockTs.includes("#left-dock-combat-slot"),
      false,
      "Stale #left-dock-combat-slot lookup must be removed from src/ui/leftTacticalDock.ts"
    );
  });

  it("2. boots Blank Sandbox (/) cleanly from index.html with 0 units/terrain, Spawner active, and every core container mounted", () => {
    const harness = installDomHarnessFromIndexHtml({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFramesAndObservers();

      // 100% Blank Sandbox boot invariant
      const st = app.store.getState();
      assert.equal(Object.keys(st.units).length, 0);
      assert.equal(st.terrain.length, 0);
      assert.equal(st.matchConfig ?? null, null);

      // LeftTacticalDock defaults to Spawner with tabs hidden
      assert.equal(app.leftTacticalDock.getActiveMode(), "spawner");
      const tabsEl = harness.body.querySelector("#left-dock-tabs");
      assert.ok(tabsEl && tabsEl.classList.contains("hidden"));

      // Core mounted containers
      const topBarEl = harness.body.querySelector("#top-bar");
      const spawnerPaneEl = harness.body.querySelector("#left-dock-spawner-pane");
      const canvasEl = harness.body.querySelector(".battlefield-canvas");
      const bottomHudEl = harness.body.querySelector("#bottom-center-hud");
      const bottomCombatSlotEl = harness.body.querySelector("#bottom-combat-slot");
      const combatPanelEl = harness.body.querySelector("#combat-resolution-panel");
      const activationBarEl = harness.body.querySelector("#activation-bar");
      const rightSidebarEl = harness.body.querySelector("#inspector-sidebar");

      assert.ok(topBarEl && topBarEl.children.length > 0, "#top-bar must mount");
      assert.ok(
        spawnerPaneEl && spawnerPaneEl.children.length > 0,
        "SpawnerDrawer must mount inside #left-dock-spawner-pane"
      );
      assert.ok(canvasEl, "BattlefieldCanvas must mount");
      assert.ok(bottomHudEl, "#bottom-center-hud must mount");
      assert.ok(bottomCombatSlotEl, "#bottom-combat-slot must mount");
      assert.equal(
        combatPanelEl?.parentElement,
        bottomCombatSlotEl,
        "CombatPanel must be mounted in #bottom-combat-slot"
      );
      assert.equal(
        activationBarEl?.parentElement,
        bottomHudEl,
        "#activation-bar must be mounted in #bottom-center-hud"
      );
      assert.ok(
        rightSidebarEl && rightSidebarEl.children.length > 0,
        "RightSidebar must mount inside #inspector-sidebar"
      );
      assert.equal(
        harness.body.querySelector("#left-dock-combat-slot"),
        null,
        "Removed #left-dock-combat-slot must not exist in DOM"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("3. boots ?bench=sloth_6c into Tactical HUD with full UI mounted and a single non-duplicate IDLE / Origin badge in #left-dock-los-slot", () => {
    const harness = installDomHarnessFromIndexHtml({
      search: "?bench=sloth_6c",
    });
    try {
      const app = bootstrap();
      harness.flushFramesAndObservers();

      const st = app.store.getState();
      assert.ok(st.matchConfig?.provingGround, "sloth_6c proving ground must load");
      assert.ok(Object.keys(st.units).length > 0);
      assert.ok(st.terrain.length > 0);

      // LeftTacticalDock auto-switches to Tactical HUD with tabs visible
      assert.equal(app.leftTacticalDock.getActiveMode(), "tactical");
      assert.equal(app.leftTacticalDock.isTacticalHudVisible(), true);
      const drawerEl = harness.body.querySelector("#spawner-drawer");
      assert.ok(drawerEl?.classList.contains("is-tactical-mode"));

      // TurnHud & ActivationRibbon docked in #left-dock-turn-slot
      const turnSlotEl = harness.body.querySelector("#left-dock-turn-slot");
      const turnHudEl = harness.body.querySelector("#turn-hud");
      const ribbonEl = harness.body.querySelector("#activation-ribbon");
      assert.equal(turnHudEl?.parentElement, turnSlotEl);
      assert.equal(ribbonEl?.parentElement, turnSlotEl);

      // Core UI mounted (including M5G.1 BenchTourBar pre-armed at Step 1)
      assert.ok(harness.body.querySelector("#top-bar")!.children.length > 0);
      assert.ok(harness.body.querySelector(".battlefield-canvas"));
      assert.ok(harness.body.querySelector("#bottom-combat-slot"));
      assert.ok(harness.body.querySelector("#activation-bar"));
      const tourBarEl = harness.body.querySelector("#bench-tour-bar");
      assert.ok(tourBarEl && !tourBarEl.classList.contains("hidden"));
      assert.ok(
        harness.body.querySelector("#inspector-sidebar")!.children.length > 0
      );

      // Step 1 pre-arms Torture target lock -> PINNED TARGET; closing targeting restores single clean IDLE badge
      const originBadge = harness.body.querySelector("#left-los-origin-badge");
      const verdictBadge = harness.body.querySelector("#left-los-verdict");
      assert.ok(originBadge && verdictBadge);
      assert.equal(originBadge.textContent.trim(), "PINNED TARGET");

      app.combatPanel.close();
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard,
        (wx, wy) => app.canvas.worldToScreen(wx, wy)
      );
      assert.equal(originBadge.textContent.trim(), "IDLE");
      assert.equal(originBadge.classList.contains("hidden"), false);
      assert.equal(
        verdictBadge.classList.contains("hidden"),
        true,
        "#left-los-verdict must be hidden when idle so there is no stacked duplicate IDLE/READY badge"
      );
      assert.equal(verdictBadge.textContent.trim(), "");

      // Live hover onto an enemy updates origin badge + reveals verdict badge, then collapses back cleanly
      const southUnit = st.rosters.south.profiles[0]!;
      const northUnit = st.rosters.north.profiles[0]!;
      app.store.selectUnit(southUnit.id);
      app.leftTacticalDock.updateLiveHover({
        screenPos: { x: 400, y: 300 },
        worldPos: {
          x: st.units[northUnit.id]!.x,
          y: st.units[northUnit.id]!.y,
        },
        hoveredUnitId: northUnit.id,
        activeDragGhost: null,
      });
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard,
        (wx, wy) => app.canvas.worldToScreen(wx, wy)
      );

      assert.equal(originBadge.textContent.trim(), "UNIT ORIGIN");
      assert.equal(verdictBadge.classList.contains("hidden"), false);
      assert.ok(
        ["TRUE LOS", "COVER", "BLOCKED"].includes(
          verdictBadge.textContent.trim()
        )
      );

      // Ghost origin (within maxMove -> GHOST ORIGIN, beyond maxMove -> GHOST ORIGIN • SCOUT)
      const southState = st.units[southUnit.id]!;
      app.leftTacticalDock.updateLiveHover({
        screenPos: { x: 400, y: 300 },
        worldPos: {
          x: st.units[northUnit.id]!.x,
          y: st.units[northUnit.id]!.y,
        },
        hoveredUnitId: northUnit.id,
        activeDragGhost: {
          unitId: southUnit.id,
          effectiveMoveDist: 3.0,
          maxMove: 6.0,
          moveStop: {
            x: southState.x,
            y: southState.y + 3.0,
            z: southState.z,
            rot: southState.rot,
          },
          scoutStop: {
            x: southState.x,
            y: southState.y + 3.0,
            z: southState.z,
            rot: southState.rot,
          },
        },
      });
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard,
        (wx, wy) => app.canvas.worldToScreen(wx, wy)
      );
      assert.equal(originBadge.textContent.trim(), "GHOST ORIGIN");

      app.leftTacticalDock.updateLiveHover({
        screenPos: { x: 400, y: 300 },
        worldPos: {
          x: st.units[northUnit.id]!.x,
          y: st.units[northUnit.id]!.y,
        },
        hoveredUnitId: northUnit.id,
        activeDragGhost: {
          unitId: southUnit.id,
          effectiveMoveDist: 9.0,
          maxMove: 6.0,
          moveStop: {
            x: southState.x,
            y: southState.y + 6.0,
            z: southState.z,
            rot: southState.rot,
          },
          scoutStop: {
            x: southState.x,
            y: southState.y + 9.0,
            z: southState.z,
            rot: southState.rot,
          },
        },
      });
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard,
        (wx, wy) => app.canvas.worldToScreen(wx, wy)
      );
      assert.equal(originBadge.textContent.trim(), "GHOST ORIGIN • SCOUT");

      // Pinned CombatPanel target -> PINNED TARGET
      app.store.setCombatTargeting({
        attackerId: southUnit.id,
        actionMode: "shoot",
        actionKey: "primary",
        menuGroup: "shoot",
        isOffHand: false,
        groundTargetMode: false,
        lockedTargetUnitId: northUnit.id,
        lockedTargetPoint: null,
      });
      app.leftTacticalDock.updateLiveHover({
        screenPos: null,
        worldPos: null,
        hoveredUnitId: null,
        activeDragGhost: null,
      });
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard,
        (wx, wy) => app.canvas.worldToScreen(wx, wy)
      );
      assert.equal(originBadge.textContent.trim(), "PINNED TARGET");
      assert.equal(verdictBadge.classList.contains("hidden"), false);

      // Clear targeting & hover -> returns to single IDLE pill with verdict hidden
      app.store.clearCombatTargeting();
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard
      );
      assert.equal(originBadge.textContent.trim(), "IDLE");
      assert.equal(verdictBadge.classList.contains("hidden"), true);
      assert.equal(verdictBadge.textContent.trim(), "");
    } finally {
      harness.cleanup();
    }
  });

  it("4. survives reload with an autosaved active match in localStorage on both bare / and ?bench=sloth_6c with zero TDZ ReferenceError", () => {
    const bench = getProvingGroundBench("sloth_6c");
    assert.ok(bench);
    const savedActiveMatchJson = JSON.stringify(bench.buildState());

    for (const search of ["", "?bench=sloth_6c"]) {
      const harness = installDomHarnessFromIndexHtml({
        search,
        autosaveJson: savedActiveMatchJson,
      });
      try {
        const app = bootstrap();
        harness.flushFramesAndObservers();

        assert.equal(app.leftTacticalDock.getActiveMode(), "tactical");
        assert.ok(
          harness.body.querySelector("#top-bar")!.children.length > 0,
          `#top-bar must mount on reload with autosave (search="${search}")`
        );
        assert.ok(
          harness.body.querySelector(".battlefield-canvas"),
          `BattlefieldCanvas must mount on reload with autosave (search="${search}")`
        );
        assert.ok(
          harness.body.querySelector("#activation-bar"),
          `#activation-bar must mount on reload with autosave (search="${search}")`
        );
        assert.ok(
          harness.body.querySelector("#inspector-sidebar")!.children.length > 0,
          `RightSidebar must mount on reload with autosave (search="${search}")`
        );

        const originBadge = harness.body.querySelector("#left-los-origin-badge");
        const verdictBadge = harness.body.querySelector("#left-los-verdict");
        if (search === "?bench=sloth_6c") {
          assert.equal(originBadge?.textContent.trim(), "PINNED TARGET");
          app.combatPanel.close();
          app.leftTacticalDock.refreshSightlineAndOdds(
            app.combatPanel,
            app.xcomHoverCard,
            (wx, wy) => app.canvas.worldToScreen(wx, wy)
          );
        }
        assert.equal(originBadge?.textContent.trim(), "IDLE");
        assert.equal(verdictBadge?.classList.contains("hidden"), true);
      } finally {
        harness.cleanup();
      }
    }
  });

  it("5. Pass C-1 UI smoke: floats XcomHoverCard outside LeftTacticalDock, switches Burning Inferno 1->2->3 Sin inline, and enforces manual Sin unspend + Resolve proceed gate", () => {
    const harness = installDomHarnessFromIndexHtml({
      search: "?bench=sloth_6c",
    });
    try {
      const app = bootstrap();
      harness.flushFramesAndObservers();

      // 1. LeftTacticalDock title is `2.5D Sightline`, no `#left-dock-odds-slot`, XcomHoverCard floats in `#canvas-stage`
      const heading = harness.body.querySelector(".left-los-heading");
      assert.ok(heading);
      assert.equal(heading.textContent.trim(), "📐 2.5D Sightline");
      assert.equal(harness.body.querySelector("#left-dock-odds-slot"), null);

      const canvasStage = harness.body.querySelector("#canvas-stage");
      const losSlot = harness.body.querySelector("#left-dock-los-slot");
      const xcomCardEl = app.xcomHoverCard.getRootEl() as unknown as StubElement;
      assert.equal(xcomCardEl.parentElement, canvasStage);
      assert.equal(losSlot?.contains(xcomCardEl), false);
      assert.equal(app.xcomHoverCard.isDocked(), true);
      app.xcomHoverCard.setExpanded(true);

      // 2. Activate Sorcerer [SR] and open CombatPanel on Burning Inferno (1 Sin) targeting a legal North enemy
      const st = app.store.getState();
      const sorcerer = st.rosters.south.profiles.find((p) => p.code === "SR");
      assert.ok(sorcerer, "Expected Sorcerer [SR] in sloth_6c bench");

      app.store.startUnitActivation({
        unitId: sorcerer.id,
        moveAllowanceInches: sorcerer.move,
        dashAllowanceInches: sorcerer.move,
      });

      const opened = app.combatPanel.openForUnit(sorcerer.id, {
        preferredMode: "spell",
        actionKey: "spell:up_goetic_burninginferno:1",
      });
      assert.equal(opened, true);

      const enemy = st.rosters.north.profiles.find((p) => {
        const u = st.units[p.id];
        if (!u || u.flags.includes("ooa")) return false;
        const prev = app.combatPanel.buildPreviewForCandidate(p.id, null);
        return Boolean(prev?.legality.legal);
      });
      assert.ok(enemy, "Expected a legal North target in LoS for Sorcerer [SR]");

      app.store.patchCombatTargeting({
        lockedTargetUnitId: enemy.id,
        lockedTargetPoint: null,
      });

      const combatEl = app.combatPanel.getRootEl() as unknown as StubElement;

      // Dropdown collapses Burning Inferno into a SINGLE option & inline 1/2/3 Sin tier switcher renders
      const biOptions = combatEl
        .querySelectorAll("#cbt-action-select option")
        .filter((o) => /burning inferno/i.test(o.textContent));
      assert.equal(biOptions.length, 1, "Burning Inferno must collapse to 1 synced <option>");

      const tier1Btn = combatEl.querySelector('[data-cbt-bi-tier="1"]');
      const tier2Btn = combatEl.querySelector('[data-cbt-bi-tier="2"]');
      const tier3Btn = combatEl.querySelector('[data-cbt-bi-tier="3"]');
      assert.ok(tier1Btn && tier2Btn && tier3Btn, "Expected inline 1/2/3 Sin tier buttons");

      // Verify positive chip format, clean header (no duplicate `(1 Sin) (1 Sin)`), and BLAST 1" overlay
      const sinPoolBefore = combatEl.querySelector(".sin-donor-pool")?.textContent ?? "";
      assert.ok(
        sinPoolBefore.includes("Allocated: 1 / 1 Sin • Pool:"),
        `Unexpected Sin header: ${sinPoolBefore}`
      );
      assert.equal(sinPoolBefore.includes("(1 Sin) (1 Sin)"), false);
      const chipSpends1 = combatEl
        .querySelectorAll(".sin-donor-spend")
        .map((s) => s.textContent.trim());
      assert.ok(chipSpends1.some((t) => /^1\/\d+$/.test(t)), `Expected positive 1/N chip: ${chipSpends1}`);
      assert.equal(chipSpends1.some((t) => /[-−]/.test(t)), false, "Must NEVER render negative spend");

      const spec1 = app.combatPanel.buildCanvasOverlaySpec(null, null);
      assert.equal(spec1?.blastCircle?.radiusInches, 1);

      // 3. Switch inline Burning Inferno tier 1 -> 2 -> 3 and verify live BLAST radius & floating XcomHoverCard update
      tier2Btn.click();
      const spec2 = app.combatPanel.buildCanvasOverlaySpec(null, null);
      assert.equal(spec2?.blastCircle?.radiusInches, 2);
      assert.ok(xcomCardEl.textContent.includes('BLAST 2"'));
      assert.match(
        xcomCardEl.textContent,
        /ARMOUR PIERCING|AP \+\d+/,
        `Expected AP chip on tier-2 Burning Inferno, got: ${xcomCardEl.textContent}`
      );
      assert.equal(/net flat/i.test(xcomCardEl.textContent), false);
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes(
          "Allocated: 2 / 2 Sin"
        )
      );

      combatEl.querySelector('[data-cbt-bi-tier="3"]')!.click();
      const spec3 = app.combatPanel.buildCanvasOverlaySpec(null, null);
      assert.equal(spec3?.blastCircle?.radiusInches, 3);
      assert.ok(xcomCardEl.textContent.includes('BLAST 3"'));
      assert.ok(xcomCardEl.textContent.includes("IGNORE ARMOUR"));
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes(
          "Allocated: 3 / 3 Sin"
        )
      );

      // Lower back to 1 Sin -> trims excess to 1 / 1 Sin
      combatEl.querySelector('[data-cbt-bi-tier="1"]')!.click();
      assert.equal(app.combatPanel.buildCanvasOverlaySpec(null, null)?.blastCircle?.radiusInches, 1);
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes(
          "Allocated: 1 / 1 Sin"
        )
      );

      // 4. Manual unspend on active donor -> 0 / 1 Sin with ZERO auto-reassignment & Resolve CTA disabled
      const activeChip = combatEl.querySelector(".sin-donor-chip.active");
      assert.ok(activeChip, "Expected an active allocated donor chip");
      activeChip.click();

      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes(
          "Allocated: 0 / 1 Sin"
        ),
        "Unspending must leave 0 / 1 Sin with ZERO auto-reassignment to other donors"
      );
      const executeBtnDisabled = combatEl.querySelector("#cbt-execute-btn");
      assert.ok(executeBtnDisabled);
      assert.equal(
        executeBtnDisabled.disabled,
        true,
        "Resolve CTA must be disabled when allocated Sin !== requiredSinCost"
      );
      const gatePrompt = combatEl.querySelector(".sin-donor-gate-prompt");
      assert.ok(
        gatePrompt && gatePrompt.textContent.includes("Allocate 0/1 Sin or Cancel"),
        `Expected inline shortfall prompt, got: ${gatePrompt?.textContent}`
      );

      // Re-allocate onto a donor -> Resolve CTA re-enables
      const firstDonorChip = combatEl.querySelector(".sin-donor-chip");
      assert.ok(firstDonorChip);
      firstDonorChip.click();
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes(
          "Allocated: 1 / 1 Sin"
        )
      );
      assert.equal(combatEl.querySelector(".sin-donor-gate-prompt"), null);
      assert.equal(
        combatEl.querySelector("#cbt-execute-btn")?.disabled,
        false,
        "Resolve CTA must re-enable once allocated Sin === requiredSinCost"
      );

      // 5. Verify Diving Charge AssistToast: Black Heart toggle removes duplicate static badge and gates Roll & Resolve
      app.combatPanel.close();
      const praetor = st.rosters.south.profiles.find((p) => p.code === "PR");
      assert.ok(praetor, "Expected Praetor [PR] in sloth_6c bench");
      const northTarget = st.rosters.north.profiles.find((p) => {
        const u = st.units[p.id];
        return u && !u.flags.includes("ooa");
      });
      assert.ok(northTarget);
      const ntState = st.units[northTarget.id]!;
      app.store.startUnitActivation({
        unitId: praetor.id,
        moveAllowanceInches: praetor.move,
        dashAllowanceInches: praetor.move,
      });
      app.store.moveUnit(praetor.id, ntState.x - 1.5, ntState.y, 0);

      const toastMount = new StubElement("div");
      harness.body.appendChild(toastMount);
      const assist = new AssistToast(toastMount as unknown as HTMLElement, app.store, {
        onToast: () => {},
      });
      assist.presentFromDrag({
        unitId: praetor.id,
        climbEvents: [],
        openClimbEvents: [],
        fallEvents: [],
        gapJumpEvents: [],
        dangerousTerrainEvents: [],
        perchedFlyDrop: {
          dropInches: 3.0,
          landingPos: { x: ntState.x - 1.5, y: ntState.y },
          landingZ: 0,
        },
        dragModeAtStart: "charge",
        usedAtDragStart: 0,
        effectiveMoveCharacteristicAtStart: praetor.move,
        shiftBypass: false,
        autoSnapZ: true,
        preferDivingCharge: true,
      });
      assert.equal(assist.isOpen(), true, "Expected Diving Charge AssistToast to open");

      const bhToggle = toastMount.querySelector("#ast-tog-blackheart");
      assert.ok(bhToggle, "Expected Black Heart toggle button on Praetor Diving Charge");
      bhToggle.click();

      // Must NOT render duplicate static Black Heart pill above interactive toggle button
      const hintBadges = toastMount
        .querySelectorAll(".assist-hint-badge")
        .map((b) => b.textContent);
      assert.equal(
        hintBadges.some((t) => /black heart/i.test(t)),
        false,
        `Duplicate static Black Heart badge must not render above toggle: ${hintBadges.join(" | ")}`
      );

      // Unspend the 1 allocated Sin -> Roll & Resolve disabled with inline prompt
      const bhActiveChip = toastMount.querySelector(".sin-donor-chip.active");
      assert.ok(bhActiveChip);
      bhActiveChip.click();
      assert.equal(
        toastMount.querySelector("#ast-execute-stunt")?.disabled,
        true,
        "Roll & Resolve must be disabled when Black Heart is ON with 0/1 Sin allocated"
      );
      assert.ok(
        (toastMount.querySelector(".sin-donor-gate-prompt")?.textContent ?? "").includes(
          "Select 1 Sin donor or turn off Black Heart"
        )
      );

      // Toggle Black Heart OFF -> Roll & Resolve re-enables immediately
      toastMount.querySelector("#ast-tog-blackheart")!.click();
      assert.equal(
        toastMount.querySelector("#ast-execute-stunt")?.disabled,
        false,
        "Roll & Resolve must re-enable after turning off Black Heart"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("6. Pass C-3 UI smoke: donor '+' auto-bumps Burning Inferno 1->2->3 in Cast Spell & CombatPanel while Black Heart stays capped at 1, and CombatPanel renders [🎯 HT4] + [🎯 DC] per-target BLAST rows & 0-target placeholder", () => {
    const harness = installDomHarnessFromIndexHtml({
      search: "?bench=sloth_6c",
    });
    try {
      const app = bootstrap();
      harness.flushFramesAndObservers();

      const st = app.store.getState();
      const sorcerer = st.rosters.south.profiles.find((p) => p.code === "SR");
      const ht4 = st.rosters.north.profiles.find((p) => p.code === "HT4");
      const dc = st.rosters.north.profiles.find((p) => p.code === "DC");
      const friendly = st.rosters.south.profiles.find((p) => p.code === "YF2");
      assert.ok(sorcerer && ht4 && dc && friendly, "Expected SR, HT4, DC, and YF2 in sloth_6c");

      // A. ActivationBar `Cast Spell` popover: donor '+' auto-bumps Burning Inferno 1 -> 2 -> 3 Sin
      app.store.startUnitActivation({
        unitId: sorcerer.id,
        moveAllowanceInches: sorcerer.move,
        dashAllowanceInches: sorcerer.move,
      });

      const actBarEl = harness.body.querySelector("#activation-bar");
      assert.ok(actBarEl, "Expected #activation-bar");
      const spellBtn = actBarEl.querySelector("#act-btn-spell");
      assert.ok(spellBtn, "Expected #act-btn-spell button on Sorcerer [SR]");
      spellBtn.click();

      const spellSelect = actBarEl.querySelector("#act-spell-select");
      assert.ok(spellSelect, "Expected #act-spell-select in Cast Spell popover");
      spellSelect.value = "up_goetic_burninginferno";
      spellSelect.dispatchEvent({ type: "change", target: spellSelect });

      assert.ok(
        actBarEl.textContent.includes("1 Sin"),
        "Burning Inferno must start at 1 Sin in Cast Spell popover"
      );
      assert.ok(
        actBarEl.textContent.includes("Allocated: 1 / 1 Sin"),
        `Expected 1 / 1 Sin initially, got: ${actBarEl.textContent}`
      );

      // Click '+' on SR donor inside Cast Spell popover -> auto-bumps 1 -> 2 Sin
      const spellPlus1 = actBarEl.querySelector(
        `[data-sin-nudge-group="act-spell-sin"][data-sin-nudge-uid="${sorcerer.id}"][data-sin-nudge-dir="1"]`
      );
      assert.ok(spellPlus1 && !spellPlus1.disabled, "Cast Spell donor '+' must be enabled at 1/1 for Burning Inferno");
      spellPlus1.click();
      assert.ok(
        actBarEl.textContent.includes("Allocated: 2 / 2 Sin") &&
          actBarEl.textContent.includes("2 Sin"),
        "Clicking '+' in Cast Spell must auto-bump Burning Inferno to 2 / 2 Sin"
      );

      // Click '+' again -> auto-bumps 2 -> 3 Sin
      const spellPlus2 = actBarEl.querySelector(
        `[data-sin-nudge-group="act-spell-sin"][data-sin-nudge-uid="${sorcerer.id}"][data-sin-nudge-dir="1"]`
      );
      assert.ok(spellPlus2 && !spellPlus2.disabled, "Cast Spell donor '+' must be enabled at 2/2 for Burning Inferno");
      spellPlus2.click();
      assert.ok(
        actBarEl.textContent.includes("Allocated: 3 / 3 Sin") &&
          actBarEl.textContent.includes("3 Sin"),
        "Clicking '+' again in Cast Spell must auto-bump Burning Inferno to 3 / 3 Sin"
      );

      // At 3/3 Sin, '+' never bumps beyond maxSinCost = 3 (other donors with spare Sin stay enabled for 1-click FIFO swap)
      const spellPlusAt3 = actBarEl.querySelectorAll(
        '[data-sin-nudge-group="act-spell-sin"][data-sin-nudge-dir="1"]'
      );
      assert.ok(
        spellPlusAt3.length > 0 && spellPlusAt3.some((b) => !b.disabled),
        "Eligible Cast Spell donors stay enabled for 1-click FIFO swap at maxSinCost = 3"
      );

      // Switch to fixed-cost equipped Black Heart (1 Sin) -> sole allocated donor '+' disabled, other donors FIFO-swap while staying capped at 1/1
      const spellSelect2 = actBarEl.querySelector("#act-spell-select")!;
      spellSelect2.value = "up_goetic_greed_blackheart";
      spellSelect2.dispatchEvent({ type: "change", target: spellSelect2 });
      const activeFixedUid = actBarEl.querySelector(
        '[data-sin-chip-group="act-spell-sin"].active'
      )?.dataset.sinChipUid;
      assert.ok(activeFixedUid, "Expected 1 auto-filled donor on Black Heart");
      const activeFixedPlus = actBarEl.querySelector(
        `[data-sin-nudge-group="act-spell-sin"][data-sin-nudge-uid="${activeFixedUid}"][data-sin-nudge-dir="1"]`
      );
      assert.equal(
        activeFixedPlus?.disabled,
        true,
        "Sole allocated donor '+' must stay disabled on fixed 1-Sin spell at 1/1"
      );
      const otherFixedPlus = actBarEl
        .querySelectorAll('[data-sin-nudge-group="act-spell-sin"][data-sin-nudge-dir="1"]')
        .find((b) => b.dataset.sinNudgeUid !== activeFixedUid && !b.disabled);
      if (otherFixedPlus) {
        otherFixedPlus.click();
        assert.ok(
          actBarEl.textContent.includes("Allocated: 1 / 1 Sin"),
          "FIFO swap on fixed 1-Sin spell must stay strictly capped at 1 / 1 Sin"
        );
      }

      // B. CombatPanel: Position HT4 and DC ~2.2" apart on clear open lane in front of SR
      //    (so BLAST 1" hits only HT4, while BLAST 3" catches both HT4 + DC!)
      const liveState = app.store.getState();
      liveState.terrain = [];
      for (const side of ["south", "north"] as const) {
        for (const p of liveState.rosters[side].profiles) {
          if ([sorcerer.id, ht4.id, dc.id, friendly.id].includes(p.id)) continue;
          if (liveState.units[p.id]) {
            liveState.units[p.id]!.x = side === "south" ? 2 : 34;
            liveState.units[p.id]!.y = side === "south" ? 2 : 34;
          }
        }
      }
      app.store.moveUnit(sorcerer.id, 18, 10, 0);
      app.store.moveUnit(ht4.id, 18, 20, 0);
      app.store.moveUnit(dc.id, 20.4, 20, 0);
      app.store.moveUnit(friendly.id, 10, 10, 0);
      // Give HT4 3 Blood + Down (Bloodbath threshold met!) and DC 2 Blood + 1 Blessing (Bloodbath threshold NOT met)
      liveState.units[ht4.id]!.markers = { blood: 3, blessing: 1 };
      liveState.units[ht4.id]!.flags = ["down"];
      liveState.units[dc.id]!.markers = { blood: 2, blessing: 1 };
      liveState.units[dc.id]!.flags = [];

      const opened = app.combatPanel.openForUnit(sorcerer.id, {
        preferredMode: "spell",
        actionKey: "spell:up_goetic_burninginferno:1",
      });
      assert.equal(opened, true);
      app.store.patchCombatTargeting({
        lockedTargetUnitId: ht4.id,
        lockedTargetPoint: null,
      });

      const combatEl = app.combatPanel.getRootEl() as unknown as StubElement;

      // Must NOT render legacy anonymous Tgt Blood / Tgt Bless labels
      assert.equal(combatEl.textContent.includes("Tgt Blood"), false);
      assert.equal(combatEl.textContent.includes("Tgt Bless"), false);

      // At 1 Sin (BLAST 1"): single compact target row with explicit [🎯 HT4 ↓] badge
      const singleRows = combatEl.querySelectorAll("[data-cbt-target-row]");
      assert.equal(singleRows.length, 1, "At BLAST 1\", only HT4 should be in blast radius");
      assert.ok(
        singleRows[0].textContent.includes("[🎯 HT4 ↓]"),
        `Expected explicit [🎯 HT4 ↓] badge, got: ${singleRows[0].textContent}`
      );
      assert.equal(app.combatPanel.buildCanvasOverlaySpec(null, null)?.blastCircle?.radiusInches, 1);

      // Click donor '+' on SR while 1/1 is allocated -> auto-bumps tier 1 -> 2, updates BLAST radius to 2", allocates from SR
      const cbtPlus1 = combatEl.querySelector(
        `[data-sin-nudge-group="cbt-atk-sin"][data-sin-nudge-uid="${sorcerer.id}"][data-sin-nudge-dir="1"]`
      );
      assert.ok(cbtPlus1 && !cbtPlus1.disabled, "CombatPanel donor '+' must be enabled at 1/1 for Burning Inferno");
      cbtPlus1.click();
      assert.ok(
        combatEl.querySelector('[data-cbt-bi-tier="2"]')?.classList.contains("active"),
        "Donor '+' must sync Burning Inferno tier switcher to 2 Sin"
      );
      assert.equal(app.combatPanel.buildCanvasOverlaySpec(null, null)?.blastCircle?.radiusInches, 2);
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes("Allocated: 2 / 2 Sin")
      );

      // Click donor '+' on SR again -> auto-bumps tier 2 -> 3, updates BLAST radius to 3"
      const cbtPlus2 = combatEl.querySelector(
        `[data-sin-nudge-group="cbt-atk-sin"][data-sin-nudge-uid="${sorcerer.id}"][data-sin-nudge-dir="1"]`
      );
      assert.ok(cbtPlus2 && !cbtPlus2.disabled, "CombatPanel donor '+' must be enabled at 2/2 for Burning Inferno");
      cbtPlus2.click();
      assert.ok(
        combatEl.querySelector('[data-cbt-bi-tier="3"]')?.classList.contains("active"),
        "Donor '+' must sync Burning Inferno tier switcher to 3 Sin"
      );
      assert.equal(app.combatPanel.buildCanvasOverlaySpec(null, null)?.blastCircle?.radiusInches, 3);
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes("Allocated: 3 / 3 Sin")
      );

      // At 3/3 Sin, '+' never bumps beyond 3 Sin (eligible donors stay enabled for 1-click FIFO swap) and manual '-' decrements ONLY that donor without lowering 3 Sin tier
      const cbtPlusAtMax = combatEl.querySelectorAll(
        '[data-sin-nudge-group="cbt-atk-sin"][data-sin-nudge-dir="1"]'
      );
      assert.ok(cbtPlusAtMax.some((b) => !b.disabled), "Other eligible donors stay enabled for FIFO swap at 3/3");
      const cbtMinus = combatEl.querySelector(
        `[data-sin-nudge-group="cbt-atk-sin"][data-sin-nudge-uid="${sorcerer.id}"][data-sin-nudge-dir="-1"]`
      );
      assert.ok(cbtMinus && !cbtMinus.disabled);
      cbtMinus.click();
      assert.ok(
        combatEl.querySelector('[data-cbt-bi-tier="3"]')?.classList.contains("active"),
        "Manual '-' must NEVER lower Burning Inferno tier"
      );
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes("Allocated: 2 / 3 Sin"),
        "Manual '-' must leave 2 / 3 Sin with zero auto-reassignment"
      );
      // Re-allocate back to 3 / 3
      combatEl.querySelector(
        `[data-sin-nudge-group="cbt-atk-sin"][data-sin-nudge-uid="${sorcerer.id}"][data-sin-nudge-dir="1"]`
      )!.click();
      assert.ok(
        (combatEl.querySelector(".sin-donor-pool")?.textContent ?? "").includes("Allocated: 3 / 3 Sin")
      );

      // C. Multi-target BLAST 3" renders TWO distinct tagged rows: [🎯 HT4 ↓] and [🎯 DC]
      assert.ok(combatEl.querySelector(".cbt-targets-section.is-multi"), "Expected multi-target container");
      assert.ok(combatEl.querySelector(".cbt-targets-scroll"), "Expected thin-scrollbar multi-target container");
      const multiRows = combatEl.querySelectorAll("[data-cbt-target-row]");
      assert.equal(multiRows.length, 2, "Expected 2 distinct victim rows inside BLAST 3\"");

      const rowHt4 = combatEl.querySelector(`[data-cbt-target-row="${ht4.id}"]`);
      const rowDc = combatEl.querySelector(`[data-cbt-target-row="${dc.id}"]`);
      assert.ok(rowHt4 && rowDc, "Expected both HT4 and DC rows");
      assert.ok(rowHt4.textContent.includes("[🎯 HT4 ↓]"));
      assert.ok(rowDc.textContent.includes("[🎯 DC]"));
      assert.ok(
        /Down \d+% • Kill \d+%/.test(rowHt4.querySelector("[data-pt-odds]")?.textContent ?? ""),
        "HT4 row must render live conditional Down X% • Kill Y% pill"
      );
      assert.ok(
        /Down \d+% • Kill \d+%/.test(rowDc.querySelector("[data-pt-odds]")?.textContent ?? ""),
        "DC row must render live conditional Down X% • Kill Y% pill"
      );

      // Step 1 BLAST preview must NOT render legacy per-target Injury spend steppers
      assert.equal(
        combatEl.querySelectorAll("[data-pt-bloodbath], [data-pt-field]").length,
        0,
        "Step 1 BLAST preview must keep interactive Injury spends strictly in Step 2"
      );

      // Step 2 (`combat_pre_injury`): rolling a Hit pauses in Step 2 with independent Blood & Bloodbath controls per target
      const biAction = extractUnitCombatActions(
        app.store.getState(),
        v1_0Ruleset,
        sorcerer.id,
        { ignoreActivationLocks: true }
      ).find((a) => a.isBurningInferno && a.sinCostFixed === 3)!;
      const biHit = startMultiStepCombatSubAttack({
        state: app.store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: sorcerer.id,
        action: biAction,
        targetUnitId: ht4.id,
        manualActionDice: [6, 5],
      });
      assert.equal(biHit.stage, "combat_pre_injury", "3-Sin Burning Inferno Hit with Bloodied victims must pause in Step 2");
      app.store.replaceMatchState(biHit.state);
      app.combatPanel.render();

      const s2RowHt4 = combatEl.querySelector(`[data-s2-target-row="${ht4.id}"]`);
      const s2RowDc = combatEl.querySelector(`[data-s2-target-row="${dc.id}"]`);
      assert.ok(s2RowHt4 && s2RowDc, "Expected Step 2 rows for both HT4 and DC");
      assert.ok(s2RowHt4.querySelector(`[data-s2-bb="${ht4.id}"]`), "Bloodbath must be available on Down 3-Blood HT4 in Step 2");
      assert.equal(s2RowDc.querySelector(`[data-s2-bb="${dc.id}"]`), null, "Bloodbath must not appear on standing 2-Blood DC in Step 2");

      // Configure independent Blood spending in Step 2: 2 Blood on HT4, 1 Blood on DC
      const clickS2BloodUpFor = (uid: string): void => {
        const inp = combatEl.querySelector(`input[data-s2-uid="${uid}"][data-s2-field="spendTargetBlood"]`);
        assert.ok(inp, `Expected Step 2 Blood stepper input for ${uid}`);
        const upBtn = combatEl.querySelector(`.cbt-step-up[data-stepper-target="${inp.id}"]`);
        assert.ok(upBtn && !upBtn.disabled, `Expected enabled Step 2 Blood up-arrow for ${uid}`);
        upBtn.click();
      };
      clickS2BloodUpFor(ht4.id);
      clickS2BloodUpFor(ht4.id);
      clickS2BloodUpFor(dc.id);
      assert.equal(
        combatEl.querySelector(`input[data-s2-uid="${ht4.id}"][data-s2-field="spendTargetBlood"]`)?.value,
        "2",
        "HT4 must have 2 Blood configured independently in Step 2"
      );
      assert.equal(
        combatEl.querySelector(`input[data-s2-uid="${dc.id}"][data-s2-field="spendTargetBlood"]`)?.value,
        "1",
        "DC must have 1 Blood configured independently in Step 2"
      );

      // Clear pending Step 2 reaction before testing empty-dirt ground BLAST preview
      app.store.applyMatchStateMutation((d) => {
        d.pendingReaction = null;
      }, { commit: false });
      app.combatPanel.openForUnit(sorcerer.id, {
        actionKey: "spell:up_goetic_burninginferno:3",
        actionMode: "spell",
      });

      // D. Ground BLAST over empty dirt (0 affected units) renders compact muted placeholder
      app.store.patchCombatTargeting({
        groundTargetMode: true,
        lockedTargetUnitId: null,
        lockedTargetPoint: { x: 4, y: 32, z: 0 },
      });
      assert.ok(
        combatEl.textContent.includes("No models inside blast radius"),
        "0-target ground BLAST must render 'No models inside blast radius' placeholder"
      );
      assert.equal(combatEl.querySelectorAll("[data-cbt-target-row]").length, 0);
      assert.equal(combatEl.textContent.includes("Tgt Blood"), false);

      // E. Fixed 1-Sin Black Heart in AssistToast stays strictly capped at 1 (all '+' disabled at 1/1)
      app.combatPanel.close();
      const praetor = st.rosters.south.profiles.find((p) => p.code === "PR")!;
      const ntState = app.store.getState().units[ht4.id]!;
      app.store.startUnitActivation({
        unitId: praetor.id,
        moveAllowanceInches: praetor.move,
        dashAllowanceInches: praetor.move,
      });
      app.store.moveUnit(praetor.id, ntState.x - 1.5, ntState.y, 0);
      const toastMount = new StubElement("div");
      harness.body.appendChild(toastMount);
      const assist = new AssistToast(toastMount as unknown as HTMLElement, app.store, {
        onToast: () => {},
      });
      assist.presentFromDrag({
        unitId: praetor.id,
        climbEvents: [],
        openClimbEvents: [],
        fallEvents: [],
        gapJumpEvents: [],
        dangerousTerrainEvents: [],
        perchedFlyDrop: {
          dropInches: 3.0,
          landingPos: { x: ntState.x - 1.5, y: ntState.y },
          landingZ: 0,
        },
        dragModeAtStart: "charge",
        usedAtDragStart: 0,
        effectiveMoveCharacteristicAtStart: praetor.move,
        shiftBypass: false,
        autoSnapZ: true,
        preferDivingCharge: true,
      });
      toastMount.querySelector("#ast-tog-blackheart")!.click();
      // Fixed 1-Sin Black Heart: sole allocated donor's '+' is disabled, while other donors with spare Sin enable 1-click FIFO swap (staying capped at 1 / 1 Sin)
      const bhActiveChipUid = toastMount.querySelector(".sin-donor-chip.active")?.dataset.sinChipUid;
      assert.ok(bhActiveChipUid, "Expected one auto-filled donor for Black Heart");
      const bhActivePlus = toastMount.querySelector(
        `[data-sin-nudge-group="ast-bh-sin"][data-sin-nudge-uid="${bhActiveChipUid}"][data-sin-nudge-dir="1"]`
      );
      assert.equal(bhActivePlus?.disabled, true, "Sole allocated Black Heart donor '+' must be disabled at 1/1");
      const bhOtherPlus = toastMount
        .querySelectorAll('[data-sin-nudge-group="ast-bh-sin"][data-sin-nudge-dir="1"]')
        .find((b) => b.dataset.sinNudgeUid !== bhActiveChipUid && !b.disabled);
      if (bhOtherPlus) {
        bhOtherPlus.click();
        assert.ok(
          (toastMount.querySelector(".sin-donor-pool")?.textContent ?? "").includes("Allocated: 1 / 1 Sin"),
          "1-click FIFO swap on fixed 1-Sin Black Heart must stay strictly capped at 1 / 1 Sin"
        );
      }
    } finally {
      harness.cleanup();
    }
  });

  it("7. Pass C-4 UI smoke: defaults Ground ON for Burning Inferno & hides it on Gas Grenades, omits IGNORE ARMOUR pill on Ground Points, renders stacked multi-target XcomHoverCard deck synced live to CombatPanel row edits, and cycles with [ / ] without affecting Tab", () => {
    const harness = installDomHarnessFromIndexHtml({
      search: "?bench=sloth_6c",
    });
    try {
      const app = bootstrap();
      harness.flushFramesAndObservers();

      const st = app.store.getState();
      st.terrain = [];
      const sr = st.rosters.south.profiles.find((p) => p.code === "SR")!;
      const pr = st.rosters.south.profiles.find((p) => p.code === "PR")!;
      const ht4 = st.rosters.north.profiles.find((p) => p.code === "HT4")!;
      const dc = st.rosters.north.profiles.find((p) => p.code === "DC")!;
      const ahi = st.rosters.north.profiles.find((p) => p.code === "AHI")!;
      assert.ok(sr && pr && ht4 && dc && ahi);

      // Clear unrelated units away from lane
      for (const side of ["south", "north"] as const) {
        for (const p of st.rosters[side].profiles) {
          if ([sr.id, pr.id, ht4.id, dc.id, ahi.id].includes(p.id)) continue;
          if (st.units[p.id]) {
            st.units[p.id]!.x = side === "south" ? 2 : 34;
            st.units[p.id]!.y = side === "south" ? 2 : 34;
          }
        }
      }

      app.store.moveUnit(sr.id, 18, 10, 0);
      app.store.moveUnit(pr.id, 6, 10, 0);
      app.store.moveUnit(ht4.id, 18, 20, 0);
      app.store.moveUnit(dc.id, 20.1, 20, 0);
      app.store.moveUnit(ahi.id, 30, 20, 0);
      st.units[sr.id]!.markers = { sin: 6 };
      st.units[ht4.id]!.markers = { blood: 3, blessing: 1 };
      st.units[ht4.id]!.flags = ["down"];
      st.units[dc.id]!.markers = { blood: 3, blessing: 1 };
      st.units[dc.id]!.flags = [];

      // A. Opening Burning Inferno defaults groundTargetMode = true with ⊕ Ground toggled ON
      app.store.startUnitActivation({
        unitId: sr.id,
        moveAllowanceInches: sr.move,
        dashAllowanceInches: sr.move,
      });
      const openedBi = app.combatPanel.openForUnit(sr.id, {
        preferredMode: "spell",
        actionKey: "spell:up_goetic_burninginferno:3",
      });
      assert.equal(openedBi, true);
      assert.equal(
        app.store.getCombatTargeting()?.groundTargetMode,
        true,
        "Burning Inferno must default groundTargetMode = true"
      );

      const combatEl = app.combatPanel.getRootEl() as unknown as StubElement;
      const xcomEl = app.xcomHoverCard.getRootEl() as unknown as StubElement;
      app.xcomHoverCard.setExpanded(true);
      const groundBtn = combatEl.querySelector("#cbt-ground-mode-btn");
      assert.ok(groundBtn, "Expected ⊕ Ground button on Burning Inferno");
      assert.ok(
        groundBtn.classList.contains("primary-mini"),
        "⊕ Ground button must render toggled ON by default for Burning Inferno"
      );

      // B. Unlocked hover on Ground Point over [HT4] + [DC]: pointer-events stay non-interactive & NO IGNORE ARMOUR pill!
      app.leftTacticalDock.updateLiveHover({
        screenPos: { x: 500, y: 360 },
        worldPos: { x: 19.0, y: 20.0 },
        hoveredUnitId: null,
        activeDragGhost: null,
      });
      app.leftTacticalDock.refreshSightlineAndOdds(
        app.combatPanel,
        app.xcomHoverCard,
        (wx, wy) => app.canvas.worldToScreen(wx, wy)
      );
      assert.equal(
        xcomEl.classList.contains("is-deck-interactive"),
        false,
        "Unlocked XcomHoverCard must stay pointer-events: none (not interactive)"
      );
      assert.equal(
        xcomEl.textContent.includes("IGNORE ARMOUR"),
        false,
        "Ground-point 3-Sin Burning Inferno preview must NOT show IGNORE ARMOUR pill"
      );

      // C. Clicking board while ⊕ Ground is ON places locked Ground Point without snapping to unit base
      app.combatPanel.handleCanvasPick({
        unitId: ht4.id,
        worldPoint: { x: 19.0, y: 20.0 },
      });
      assert.equal(app.store.getCombatTargeting()?.lockedTargetUnitId, null);
      assert.ok(app.store.getCombatTargeting()?.lockedTargetPoint);
      assert.equal(
        xcomEl.textContent.includes("IGNORE ARMOUR"),
        false,
        "Locked ground-point 3-Sin Burning Inferno must NOT show IGNORE ARMOUR pill"
      );

      // D. Selecting a specific enemy ([HT4]) in target dropdown switches to direct unit targeting & shows IGNORE ARMOUR (Direct)
      const targetSelect = combatEl.querySelector("#cbt-target-select")!;
      targetSelect.value = ht4.id;
      targetSelect.dispatchEvent({ type: "change", target: targetSelect });
      assert.equal(app.store.getCombatTargeting()?.groundTargetMode, false);
      assert.equal(app.store.getCombatTargeting()?.lockedTargetUnitId, ht4.id);

      // Stacked deck assertions (2 victims: HT4 + DC)
      assert.ok(xcomEl.classList.contains("is-stacked"), "2+ targets must render stacked XcomHoverCard deck");
      assert.ok(xcomEl.classList.contains("is-deck-interactive"), "Locked stacked deck must enable interactive tabs");
      assert.equal(xcomEl.getAttribute("data-xcom-deck-count"), "2");
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), ht4.id);
      assert.equal(xcomEl.querySelector("[data-xcom-deck-counter]")?.textContent.trim(), "1/2");
      assert.ok(
        xcomEl.textContent.includes("IGNORE ARMOUR (Direct)"),
        "Primary direct 3-Sin Burning Inferno card must display IGNORE ARMOUR (Direct)"
      );
      assert.ok(
        combatEl.querySelector(`[data-cbt-target-row="${ht4.id}"]`)?.classList.contains("is-deck-active"),
        "Active front card must highlight matching [🎯 HT4] row"
      );

      // E. Keyboard `[` and `]` cycle cards cleanly WITHOUT touching Tab (X-Ray)!
      const dispatchWinKey = (key: string, target?: unknown): void => {
        (globalThis.window as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent({
          type: "keydown",
          key,
          code: key === "Tab" ? "Tab" : key,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          target: target ?? harness.body,
          preventDefault: () => {},
        });
      };

      const xrayBefore = app.store.getXRayToggled();
      dispatchWinKey("]");
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), dc.id, "']' must advance stacked deck to victim #2 (DC)");
      assert.equal(xcomEl.querySelector("[data-xcom-deck-counter]")?.textContent.trim(), "2/2");
      assert.equal(
        xcomEl.textContent.includes("IGNORE ARMOUR"),
        false,
        "Secondary splash victim [DC] card must NOT show IGNORE ARMOUR (Direct)"
      );
      assert.equal(app.store.getXRayToggled(), xrayBefore, "']' must not affect X-Ray state");

      // Record DC's baseline Kill % before spending Blood
      const extractKillPct = (): number => {
        const m = xcomEl.textContent.match(/KILL \((?:IF HIT|OoA)\)\s*(\d+(?:\.\d+)?)%/);
        assert.ok(m, `Expected KILL (IF HIT) % in XcomHoverCard: ${xcomEl.textContent}`);
        return Number.parseFloat(m[1]);
      };
      const dcKillBase = extractKillPct();

      // Press `[` to flip back to HT4 (1/2)
      dispatchWinKey("[");
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), ht4.id, "'[' must cycle stacked deck back to victim #1 (HT4)");
      assert.equal(xcomEl.querySelector("[data-xcom-deck-counter]")?.textContent.trim(), "1/2");

      // Clicking deck tab [DC] directly inside locked XcomHoverCard flips to [DC] & highlights [DC] row in CombatPanel
      const dcTab = xcomEl.querySelector(`[data-xcom-deck-uid="${dc.id}"]`);
      assert.ok(dcTab, "Expected clickable [DC] tab inside stacked XcomHoverCard deck");
      dcTab.click();
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), dc.id);
      assert.ok(
        combatEl.querySelector(`[data-cbt-target-row="${dc.id}"]`)?.classList.contains("is-deck-active"),
        "Clicking [DC] tab inside XcomHoverCard must highlight [DC] row in CombatPanel"
      );

      // Clicking ◄ nav button flips back to [HT4]
      const prevNavBtn = xcomEl.querySelector('[data-xcom-deck-nav="-1"]');
      assert.ok(prevNavBtn);
      prevNavBtn.click();
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), ht4.id);

      // Pressing `]` while focused inside an <input> must be ignored!
      const fakeInput = new StubElement("input");
      dispatchWinKey("]", fakeInput);
      assert.equal(
        xcomEl.getAttribute("data-xcom-active-uid"),
        ht4.id,
        "']' inside <input> must be ignored"
      );

      // Pressing Tab must still toggle X-Ray without changing the active deck card!
      dispatchWinKey("Tab");
      assert.equal(app.store.getXRayToggled(), !xrayBefore, "Tab must remain bound to X-Ray toggle");
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), ht4.id, "Tab must not cycle deck card");
      dispatchWinKey("Tab");
      assert.equal(app.store.getXRayToggled(), xrayBefore);

      // F. Step 1 keeps Injury spends strictly in Step 2 (0 Step 1 Injury steppers), while clicking victim #2 ([DC])'s
      //    compact summary row flips XcomHoverCard to [DC] and displays its Baseline% → Max% kill range!
      assert.equal(
        combatEl.querySelectorAll("[data-pt-field], [data-pt-bloodbath]").length,
        0,
        "Step 1 BLAST preview must render 0 legacy per-target Injury spend steppers"
      );
      const dcRowEl = combatEl.querySelector(`[data-cbt-target-row="${dc.id}"]`);
      assert.ok(dcRowEl);
      dcRowEl.click();
      assert.equal(
        xcomEl.getAttribute("data-xcom-active-uid"),
        dc.id,
        "Clicking victim #2's row must flip XcomHoverCard to victim #2 ([DC])"
      );
      assert.equal(xcomEl.querySelector("[data-xcom-deck-counter]")?.textContent.trim(), "2/2");
      const dcRangeEl = xcomEl.querySelector("[data-xcom-kill-range]");
      assert.ok(
        dcRangeEl && /\d+% → \d+%/.test(dcRangeEl.textContent),
        `Expected Baseline% → Max% kill range on 3-Blood [DC] card, got: ${xcomEl.textContent}`
      );
      assert.ok(dcKillBase >= 0);

      // Clicking victim #1 ([HT4], Down with 3 Blood) flips card back to [HT4] showing Bloodbath Available + Max% range!
      const ht4RowEl = combatEl.querySelector(`[data-cbt-target-row="${ht4.id}"]`);
      assert.ok(ht4RowEl);
      ht4RowEl.click();
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), ht4.id);
      assert.ok(
        xcomEl.textContent.includes("Bloodbath"),
        `Expected Bloodbath Available callout on [HT4] card, got: ${xcomEl.textContent}`
      );

      // G. Opening Gas Grenades on Praetor [PR] hides ⊕ Ground completely and forces groundTargetMode = false
      app.combatPanel.close();
      app.store.startUnitActivation({
        unitId: pr.id,
        moveAllowanceInches: pr.move,
        dashAllowanceInches: pr.move,
      });
      const openedGrenade = app.combatPanel.openForUnit(pr.id, {
        preferredMode: "shoot",
      });
      assert.equal(openedGrenade, true);
      assert.equal(
        app.store.getCombatTargeting()?.groundTargetMode,
        false,
        "Gas Grenades must force groundTargetMode = false"
      );
      assert.equal(
        combatEl.querySelector("#cbt-ground-mode-btn"),
        null,
        "⊕ Ground button must be completely hidden on BLAST Grenades"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("8. RightSidebar Tabletop Datasheet overhaul: renames Dice & LoS -> Dice & Log, renders Combat Profile above Sandbox drawer, defaults drawer open on Blank Sandbox (/) and collapsed on ?bench=sloth_6c with zero duplicate weapon list until ✎ Edit Kit", () => {
    // A. Blank Sandbox (/) — 3rd tab is `Dice & Log` (zero `Dice & LoS`), Sandbox drawer defaults OPEN
    const sandboxHarness = installDomHarnessFromIndexHtml({ search: "" });
    try {
      const app = bootstrap();
      sandboxHarness.flushFramesAndObservers();

      const sidebar = sandboxHarness.body.querySelector("#inspector-sidebar")!;
      assert.ok(sidebar, "Expected #inspector-sidebar");

      const tabs = sidebar.querySelectorAll(".rs-tab-btn");
      assert.equal(tabs.length, 3, "Expected 3 sidebar tabs");
      assert.equal(
        tabs[2].textContent.trim(),
        "Dice & Log",
        `3rd tab must render as 'Dice & Log', got '${tabs[2].textContent.trim()}'`
      );
      assert.equal(
        sidebar.textContent.includes("Dice & LoS"),
        false,
        "Zero 'Dice & LoS' text may remain in RightSidebar"
      );
      assert.equal(
        sidebar.querySelector("#rs-los-observer"),
        null,
        "Dead 2.5D LoS picker stub must be removed from Dice & Log tab"
      );
      assert.ok(
        sidebar.querySelector("#rs-dice-roll-btn") &&
          sidebar.querySelector("#rs-dice-history-list") &&
          sidebar.querySelector("#rs-combat-log-list"),
        "Dice & Log tab must contain Quick Dice Tray, Roll History, and Combat Log"
      );

      // Spawn and select a unit in Blank Sandbox (matchConfig == null)
      const unitId = app.store.spawnUnit({
        side: "south",
        code: "YT1",
        name: "Yeoman Trooper",
        unitType: "Yeoman",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        base: { kind: "round", mm: 25 },
        silhouetteHeight: 1.5,
        move: 6,
        fly: false,
        x: 12,
        y: 12,
        keywords: ["NEW ANTIOCH"],
        stats: { rangedDice: 0, meleeDice: 0, armour: 0, costDucats: 45 },
        loadout: {
          equipment: [
            { id: "eq_boltrifle", name: "Bolt-Action Rifle" },
            { id: "eq_bayonet", name: "Bayonet" },
          ],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_newantioch", name: "NEW ANTIOCH" }],
        },
      });
      app.store.selectUnit(unitId);

      // Verify DOM order: Combat Profile precedes 🔧 Sandbox & Armoury Editor
      const inspectorBody = sidebar.querySelector("#rs-inspector-body")!;
      const bodyChildren = inspectorBody.children;
      const combatIdx = bodyChildren.findIndex(
        (c) => c.getAttribute("data-ds-section") === "combat-profile"
      );
      const drawerIdx = bodyChildren.findIndex(
        (c) => c.id === "ui-sandbox-drawer"
      );
      assert.ok(combatIdx >= 0, "Combat Profile section must render");
      assert.ok(drawerIdx >= 0, "Sandbox & Armoury Editor drawer must render");
      assert.ok(
        combatIdx < drawerIdx,
        `Combat Profile (idx ${combatIdx}) must render above 🔧 Sandbox & Armoury Editor (idx ${drawerIdx}) in DOM order`
      );

      // Drawer defaults OPEN on Blank Sandbox (matchConfig == null)
      const sandboxDrawer = sidebar.querySelector("#ui-sandbox-drawer")!;
      const sandboxBody = sidebar.querySelector("#ui-sandbox-drawer-body")!;
      assert.equal(
        sandboxDrawer.getAttribute("data-open"),
        "true",
        "🔧 Sandbox & Armoury Editor must default OPEN on Blank Sandbox (/)"
      );
      assert.equal(sandboxBody.classList.contains("hidden"), false);
      assert.ok(
        sidebar.querySelector("#ui-unit-loadout-editor-mount .loadout-armoury-list"),
        "Loadout Armoury list (.loadout-armoury-list) must mount when drawer is open"
      );

      // No empty "Clear — No active units within ≤1\"" box when unengaged
      assert.equal(
        inspectorBody.textContent.includes("Clear — No active units"),
        false,
        "Empty 'Clear — No active units' melee proximity box must be omitted"
      );
      assert.ok(
        sidebar.querySelector("#ui-unit-melee-prox")?.classList.contains("hidden"),
        "Engaged strip must be hidden when no active units are within <= 1\""
      );

      // No extra `→ Dice Tray` 3rd text line inside stat tiles; clickable stat switches to Dice & Log
      assert.equal(
        inspectorBody.textContent.includes("→ Dice Tray"),
        false,
        "Extra '→ Dice Tray' third text row must be dropped from Combat Profile tiles"
      );
      const rangedTile = sidebar.querySelector('[data-prefill-action="ranged:0"]');
      assert.ok(rangedTile, "Ranged stat tile must be clickable");
      rangedTile.click();
      assert.equal(
        sidebar.querySelector("#rs-tab-dice-log")?.classList.contains("hidden"),
        false,
        "Clicking a Combat Profile stat tile must open the Dice & Log tab"
      );
    } finally {
      sandboxHarness.cleanup();
    }

    // B. Active Match (?bench=sloth_6c) — drawer defaults COLLAPSED, zero duplicate weapon list, opens on `✎ Edit Kit`
    const benchHarness = installDomHarnessFromIndexHtml({
      search: "?bench=sloth_6c",
    });
    try {
      const app = bootstrap();
      benchHarness.flushFramesAndObservers();

      const st = app.store.getState();
      const sorcerer = st.rosters.south.profiles.find((p) => p.code === "SR")!;
      assert.ok(sorcerer, "Expected Sorcerer [SR] in sloth_6c");
      app.store.selectUnit(sorcerer.id);

      const sidebar = benchHarness.body.querySelector("#inspector-sidebar")!;
      const inspectorBody = sidebar.querySelector("#rs-inspector-body")!;

      // 3rd tab is `Dice & Log` (zero `Dice & LoS`)
      assert.equal(sidebar.textContent.includes("Dice & LoS"), false);
      assert.equal(
        sidebar.querySelectorAll(".rs-tab-btn")[2]?.textContent.trim(),
        "Dice & Log"
      );

      // Combat Profile renders above 🔧 Sandbox & Armoury Editor
      const children = inspectorBody.children;
      const combatIdx = children.findIndex(
        (c) => c.getAttribute("data-ds-section") === "combat-profile"
      );
      const drawerIdx = children.findIndex((c) => c.id === "ui-sandbox-drawer");
      assert.ok(combatIdx >= 0 && drawerIdx > combatIdx);

      // Drawer defaults COLLAPSED on ?bench=sloth_6c
      const drawer = sidebar.querySelector("#ui-sandbox-drawer")!;
      const drawerBody = sidebar.querySelector("#ui-sandbox-drawer-body")!;
      assert.equal(
        drawer.getAttribute("data-open"),
        "false",
        "🔧 Sandbox & Armoury Editor must default COLLAPSED on ?bench=sloth_6c"
      );
      assert.equal(drawerBody.classList.contains("hidden"), true);

      // Single unified Battlekit above the fold & ZERO duplicate weapon list while drawer is collapsed
      const kitRows = sidebar.querySelectorAll(".ds-battlekit-list .ds-kit-row");
      assert.ok(kitRows.length > 0, "Expected equipped Battlekit rows above the fold");
      assert.equal(
        sidebar.querySelectorAll(".le-equipped-row").length,
        0,
        "Zero duplicate LoadoutEditor .le-equipped-row weapon list may render while Sandbox drawer is collapsed"
      );
      assert.equal(
        inspectorBody.textContent.includes("Equipped Battlekit"),
        false,
        "No duplicate 'Equipped Battlekit' section while Sandbox drawer is collapsed"
      );

      // Court of the Seven-Headed Serpent bench displays Sin inline alongside Blood & Bless, while Infection stays hidden in + Flags
      assert.equal(
        sidebar.querySelector('[data-inline-marker="blood"]')?.classList.contains("hidden"),
        false
      );
      assert.equal(
        sidebar.querySelector('[data-inline-marker="blessing"]')?.classList.contains("hidden"),
        false
      );
      assert.equal(
        sidebar.querySelector('[data-inline-marker="sin"]')?.classList.contains("hidden"),
        false,
        "Sin marker must render inline for Court/Goetic warbands"
      );
      assert.equal(
        sidebar.querySelector('[data-inline-marker="infection"]')?.classList.contains("hidden"),
        true,
        "Unused 0-count Infection marker must stay hidden from inline row when Black Grail is absent"
      );

      // Active-only status strip: toggle Down on -> pill appears, click `+ Flags ▾` -> expands full 9-flag grid
      app.store.toggleUnitFlag(sorcerer.id, "down");
      const activePills = sidebar.querySelectorAll("[data-active-flag-off]");
      assert.equal(activePills.length, 1);
      assert.ok(activePills[0].textContent.includes("↓ Down"));

      const flagsToggle = sidebar.querySelector("#ui-unit-flags-toggle")!;
      const flagsDrawer = sidebar.querySelector("#ui-unit-flags-drawer")!;
      assert.equal(flagsDrawer.classList.contains("hidden"), true);
      flagsToggle.click();
      assert.equal(flagsDrawer.classList.contains("hidden"), false);
      assert.equal(
        flagsDrawer.querySelectorAll("[data-flag-toggle]").length,
        9,
        "+ Flags drawer must expose all 9 status flags"
      );

      // Top `✎ Edit Kit` button is hidden during active non-referee matches (consolidated in bottom 🔧 Sandbox & Armoury Editor drawer)
      const editKitBtn = sidebar.querySelector("#ui-ds-edit-kit-btn")!;
      assert.ok(editKitBtn, "Expected #ui-ds-edit-kit-btn element in Battlekit header");
      assert.equal(
        editKitBtn.classList.contains("hidden"),
        true,
        "Top ✎ Edit Kit button must be hidden during active non-referee matches"
      );
      const sandboxToggleBtn = sidebar.querySelector("#ui-sandbox-drawer-toggle")!;
      sandboxToggleBtn.click();
      assert.equal(
        drawer.getAttribute("data-open"),
        "true",
        "Clicking 🔧 Sandbox & Armoury Editor toggle must open the drawer"
      );
      assert.equal(drawerBody.classList.contains("hidden"), false);
      assert.ok(
        sidebar.querySelector("#ui-unit-loadout-editor-mount .loadout-armoury-list"),
        "Opening drawer must mount Faction Armoury list"
      );

      // Selecting another unit in the same active match preserves manual open state
      const praetor = st.rosters.south.profiles.find((p) => p.code === "PR")!;
      app.store.selectUnit(praetor.id);
      assert.equal(
        sidebar.querySelector("#ui-sandbox-drawer")?.getAttribute("data-open"),
        "true",
        "Manual drawer expand state must persist across unit selections in the same mode"
      );

      // Veteran campaign unit renders EVERY ability/skill/scar individually with per-row `⚠ v0.1` badges (NO lumped overflow box) + ★ Campaign
      const vetId = app.store.spawnUnit({
        side: "south",
        code: "VT",
        name: "Veteran Captain",
        unitType: "Silahdar",
        modelId: "md_silahdar",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        base: { kind: "round", mm: 32 },
        silhouetteHeight: 1.5,
        move: 6,
        fly: false,
        x: 6,
        y: 6,
        keywords: ["ELITE", "SULTANATE"],
        stats: { rangedDice: 2, meleeDice: 2, armour: -2, costDucats: 210, costGlory: 2 },
        loadout: {
          equipment: [
            { id: "eq_boltrifle", name: "Bolt-Action Rifle" },
            { id: "eq_reinforcedarmour", name: "Reinforced Armour" },
          ],
          abilities: [{ id: "ab_temporalassassin", name: "Temporal Assassin" }],
          upgrades: [],
          advancements: [
            { id: "sk_standfirm", name: "Stand Firm" },
            { id: "sk_scavenger", name: "Scavenger" },
          ],
          injuries: [
            { id: "in_handwound", name: "Hand Wound" },
            { id: "in_minorwound", name: "Minor Wound" },
          ],
          keywords: [
            { id: "kw_elite", name: "ELITE" },
            { id: "kw_sultanate", name: "SULTANATE" },
          ],
        },
      });
      app.store.selectUnit(vetId);
      assert.ok(
        sidebar.querySelector(".ds-campaign-badge")?.textContent.includes("★ Campaign"),
        "Veteran campaign unit must display ★ Campaign badge"
      );
      assert.equal(
        sidebar.querySelector("[data-ds-unscripted-overflow-toggle]"),
        null,
        "Grouped `Unscripted in v0.1 (N)` box must be removed in favor of individual rows"
      );
      const abilitySection = sidebar.querySelector('[data-ds-section="abilities"]')!;
      const campaignSection = sidebar.querySelector('[data-ds-section="campaign"]')!;
      assert.ok(campaignSection, "Bookkeeping campaign rows must route into collapsible 📋 Campaign drawer");
      const allAbilityRows = [
        ...abilitySection.querySelectorAll("[data-ds-expandable]"),
        ...campaignSection.querySelectorAll("[data-ds-expandable]"),
      ];
      const individualRows = allAbilityRows.filter(
        (r) => !r.classList.contains("ds-item-warband")
      );
      const warbandRows = allAbilityRows.filter((r) =>
        r.classList.contains("ds-item-warband")
      );
      assert.equal(
        individualRows.length,
        5,
        "All 5 abilities/skills/scars must render as individual expandable rows across Abilities & Campaign"
      );
      assert.ok(
        warbandRows.length >= 1 &&
          warbandRows[0]!.querySelector(".ds-warband-tag"),
        "Non-mercenary variant unit must render inherited Warband rule badge"
      );
      for (const row of individualRows) {
        const rowId = row.getAttribute("data-ds-row-id");
        if (rowId === "sk_scavenger" || rowId === "in_minorwound") {
          const bkBadge = row.querySelector(".ds-bookkeeping-badge");
          assert.ok(
            bkBadge && bkBadge.textContent.includes("Campaign"),
            `Bookkeeping row ${rowId} must show Campaign bookkeeping badge (not broken in-match ⚠ v0.1)`
          );
          assert.equal(
            row.querySelector(".ds-row-v01-badge"),
            null,
            `Bookkeeping row ${rowId} must not show amber ⚠ v0.1 badge`
          );
        } else {
          const badge = row.querySelector(".ds-row-v01-badge");
          assert.ok(
            badge && badge.textContent.includes("⚠ v0.1"),
            `Each unscripted in-match row (${rowId}) must show compact ⚠ v0.1 badge`
          );
        }
      }
      // Expanding Scavenger shows Campaign/Exploration bookkeeping descriptor; expanding Temporal Assassin shows in-match aura/trigger descriptor
      const scavRow = campaignSection.querySelector('[data-ds-row-id="sk_scavenger"]')!;
      const scavBtn = scavRow.querySelector(".ds-item-toggle")!;
      const scavRules = scavRow.querySelector(".ds-item-rules")!;
      assert.equal(scavRules.classList.contains("hidden"), true);
      scavBtn.click();
      assert.equal(scavRules.classList.contains("hidden"), false);
      assert.ok(
        scavRules.textContent.includes("Campaign/Exploration bookkeeping rule"),
        `Expected bookkeeping descriptor on Scavenger, got: ${scavRules.textContent}`
      );
      const tempRow = abilitySection.querySelector('[data-ds-row-id="ab_temporalassassin"]')!;
      tempRow.querySelector(".ds-item-toggle")!.click();
      assert.ok(
        tempRow.querySelector(".ds-item-rules")!.textContent.includes(
          "In-match aura/trigger not automated in v0.1"
        ),
        "Expected specific in-match descriptor on Temporal Assassin"
      );

      // Deduplicated Battlekit slot chips: Reinforced Armour shows `[Armour]` ONCE + `[-2 INJURY MODIFIER]`
      const armRow = sidebar
        .querySelectorAll(".ds-battlekit-list .ds-kit-row")
        .find((r) => r.textContent.includes("Reinforced Armour"))!;
      assert.ok(armRow, "Reinforced Armour row must render in Battlekit");
      const armToggle = armRow.querySelector(".ds-item-toggle")!;
      const armPills = [
        ...armToggle.querySelectorAll(".ds-slot-pill"),
        ...armToggle.querySelectorAll(".ds-mod-pill"),
      ].map((el) => el.textContent.trim());
      assert.equal(
        armPills.filter((p) => p.toLowerCase() === "armour").length,
        1,
        `Reinforced Armour must render [Armour] ONCE (never [Armour] [Armour]), got pills: ${JSON.stringify(
          armPills
        )}`
      );
      assert.ok(
        armPills.includes("-2 INJURY MODIFIER"),
        `Reinforced Armour must display -2 INJURY MODIFIER pill, got: ${JSON.stringify(armPills)}`
      );

      // Court Sloth Praetor with Serpent Assault Gun + dummy `Goetic Power` row + Slothful Yoke Fiend check
      const slothPraetorId = app.store.spawnUnit({
        side: "south",
        code: "SP",
        name: "Sloth Praetor",
        unitType: "Praetor",
        modelId: "md_praetor",
        factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        base: { kind: "round", mm: 50 },
        silhouetteHeight: 2.3,
        move: 8,
        fly: true,
        x: 10,
        y: 5,
        keywords: ["THE COURT", "DEMONIC", "ELITE", "FLYING", "LEADER", "STRONG", "TOUGH"],
        stats: { rangedDice: 3, meleeDice: 3, armour: -2, costDucats: 220, costGlory: 0 },
        loadout: {
          equipment: [
            { id: "eq_serpentassaultgun", name: "Serpent Assault Gun" },
            { id: "eq_reinforcedarmour", name: "Reinforced Armour" },
          ],
          abilities: [
            { id: "ab_beaconofcorruption", name: "Beacon of Corruption" },
            { id: "ab_goeticpower", name: "Goetic Power" },
          ],
          upgrades: [
            { id: "up_goetic_sloth_entropysarrow", name: "Entropy's Arrow" },
          ],
          advancements: [],
          injuries: [],
          keywords: [
            { id: "kw_demonic", name: "DEMONIC" },
            { id: "kw_elite", name: "ELITE" },
          ],
        },
      });
      app.store.selectUnit(slothPraetorId);
      const sagRow = sidebar
        .querySelectorAll(".ds-battlekit-list .ds-kit-row")
        .find((r) => r.textContent.includes("Serpent Assault Gun"))!;
      assert.ok(sagRow, "Serpent Assault Gun row must render");
      const sagText = sagRow.querySelector(".ds-item-toggle")!.textContent;
      assert.ok(sagText.includes("ASSAULT"), "Serpent Assault Gun must display ASSAULT");
      assert.ok(sagText.includes("AUTOMATIC 2"), "Serpent Assault Gun must display AUTOMATIC 2");
      assert.ok(sagText.includes("GAS"), "Serpent Assault Gun must display GAS (not sliced off)");
      assert.ok(sagText.includes("HEAVY"), "Serpent Assault Gun must display HEAVY (not sliced off)");
      assert.ok(sagText.includes("CUMBERSOME"), "Serpent Assault Gun in Sloth must display CUMBERSOME");

      const prAbSection = sidebar.querySelector('[data-ds-section="abilities"]')!;
      assert.equal(
        prAbSection.querySelector('[data-ds-row-id="ab_goeticpower"]'),
        null,
        "Dummy `Goetic Power` meta row must be filtered out of Abilities list"
      );
      const goeticKwChip = sidebar.querySelector('[data-ds-goetic-tag="true"]');
      assert.ok(
        goeticKwChip && goeticKwChip.textContent.includes("✦ GOETIC"),
        "Unit with Goetic powers/slots must show purple `✦ GOETIC` pill in Keywords"
      );

      // Unmuzzled Sloth Yoke Fiend shows Slothful rules text (not "No additional rules text in catalog.")
      const slothYokeId = app.store.spawnUnit({
        side: "south",
        code: "SY",
        name: "Sloth Yoke",
        unitType: "Yoke Fiend",
        modelId: "md_yokefiend",
        factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        base: { kind: "round", mm: 32 },
        silhouetteHeight: 1.8,
        move: 6,
        fly: false,
        x: 14,
        y: 5,
        keywords: ["THE COURT", "DEMONIC", "UNPROMOTABLE"],
        stats: { rangedDice: 0, meleeDice: 1, armour: 0, costDucats: 45, costGlory: 0 },
        loadout: {
          equipment: [{ id: "eq_tortureinstrument", name: "Torture Instrument" }],
          abilities: [{ id: "ab_slothful", name: "Slothful" }],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      app.store.selectUnit(slothYokeId);
      const slothfulRow = sidebar.querySelector('[data-ds-row-id="ab_slothful"]')!;
      assert.ok(slothfulRow, "Slothful ability row must render");
      const slothfulRulesText = slothfulRow.querySelector(".ds-item-rules")!.textContent;
      assert.equal(
        slothfulRulesText.includes("No additional rules text in catalog"),
        false,
        "Slothful must not show missing catalog placeholder text"
      );
      assert.ok(
        slothfulRulesText.includes("2 ACTIONS") && slothfulRulesText.includes("+1 DICE"),
        `Slothful must explain 2 ACTIONS cap and +1 DICE vs Activated targets, got: ${slothfulRulesText}`
      );
    } finally {
      benchHarness.cleanup();
    }

    // C. Verify thin dark scrollbar rules exist in src/style.css (resolving @import zones) for sidebar & .loadout-armoury-list
    const styleEntryPath = path.join(REPO_ROOT, "src", "style.css");
    const rawEntryCss = fs.readFileSync(styleEntryPath, "utf8").replace(/^\uFEFF/, "");
    const cssText = rawEntryCss.replace(
      /@import\s+"([^"]+)";/g,
      (_m, rel: string) =>
        fs
          .readFileSync(path.resolve(path.dirname(styleEntryPath), rel), "utf8")
          .replace(/^\uFEFF/, "")
    );
    assert.ok(
      cssText.includes("#inspector-sidebar") &&
        cssText.includes(".loadout-armoury-list") &&
        cssText.includes("scrollbar-width: thin"),
      "src/style.css must define thin dark scrollbars for #inspector-sidebar and .loadout-armoury-list"
    );
  });
});
