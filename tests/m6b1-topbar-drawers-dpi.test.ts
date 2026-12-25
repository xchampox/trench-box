import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { EngineStore } from "../src/engine/state";
import { bootstrap } from "../src/main";
import { getProvingGroundBench, v1_0Ruleset } from "../src/rulesets/v1_0";
import { LeftTacticalDock } from "../src/ui/leftTacticalDock";
import { RightSidebar } from "../src/ui/rightSidebar";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "index.html");
const STYLE_CSS_PATH = path.join(REPO_ROOT, "src", "style.css");

function loadBundledStylesheetFromImports(entryCssPath: string): {
  combinedCss: string;
  byBasename: Map<string, string>;
} {
  const byBasename = new Map<string, string>();
  const visited = new Set<string>();

  const readRecursive = (filePath: string): string => {
    const abs = path.resolve(filePath);
    if (visited.has(abs)) return "";
    visited.add(abs);
    const raw = fs.readFileSync(abs, "utf8").replace(/^\uFEFF/, "");
    byBasename.set(path.basename(abs), raw);
    const dir = path.dirname(abs);
    return raw.replace(
      /@import\s+(?:url\()?["']([^"']+)["']\)?\s*;/g,
      (_full, rel: string) => readRecursive(path.resolve(dir, rel))
    );
  };

  return {
    combinedCss: readRecursive(entryCssPath),
    byBasename,
  };
}

/* ============================================================================
 * Minimal Lightweight DOM Harness with Controlled Timers & Event Dispatch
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
        else if (k === "disabled") {
          el.disabled = true;
          el.setAttribute(k, v);
        } else {
          el.setAttribute(k, v);
        }
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) {
        stack.push(el);
      }
    } else if (m[5]) {
      const txt = m[5]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&nbsp;", " ");
      stack[stack.length - 1]._nodes.push(txt);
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
  _datasetBacking: Record<string, string> = {};
  dataset: Record<string, string>;
  style: Record<string, string> = {};
  children: StubElement[] = [];
  _nodes: Array<StubElement | string> = [];
  parentElement: StubElement | null = null;
  parentNode: StubElement | null = null;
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
    this.dataset = new Proxy(this._datasetBacking, {
      set: (target, prop, value) => {
        const key = String(prop);
        const strVal = String(value);
        target[key] = strVal;
        const kebab = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
        this._attrs[`data-${kebab}`] = strVal;
        return true;
      },
      deleteProperty: (target, prop) => {
        const key = String(prop);
        delete target[key];
        const kebab = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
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

  get options(): StubElement[] {
    return this.children.filter((c) => c.tagName === "OPTION");
  }

  appendChild(child: StubElement): StubElement {
    if (child.parentElement) {
      child.parentElement.removeChild(child);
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
        // ignore non-configurable native Event target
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

interface ScheduledTimer {
  id: number;
  fn: () => void;
  delayMs: number;
  cancelled: boolean;
}

interface DomHarness {
  body: StubElement;
  timers: ScheduledTimer[];
  dispatchWindowEvent: (ev: {
    type: string;
    key?: string;
    preventDefault?: () => void;
    stopImmediatePropagation?: () => void;
    [k: string]: unknown;
  }) => void;
  runTimersWithDelay: (delayMs: number) => number;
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
  const timers: ScheduledTimer[] = [];
  let nextTimerId = 1;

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
    dispatchEvent: (ev: {
      type: string;
      _stopped?: boolean;
      stopImmediatePropagation?: () => void;
      [k: string]: unknown;
    }) => {
      let stopped = false;
      if (ev && typeof ev === "object" && !ev.stopImmediatePropagation) {
        ev.stopImmediatePropagation = () => {
          stopped = true;
        };
      }
      const arr = winListeners.get(ev.type) ?? [];
      for (const fn of [...arr]) {
        if (stopped) break;
        fn(ev);
      }
      return true;
    },
    setTimeout: (fn: () => void, delayMs = 0) => {
      const id = nextTimerId++;
      timers.push({ id, fn, delayMs, cancelled: false });
      return id;
    },
    clearTimeout: (id: number) => {
      const t = timers.find((entry) => entry.id === id);
      if (t) t.cancelled = true;
    },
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

  return {
    body,
    timers,
    dispatchWindowEvent: (ev) => {
      winStub.dispatchEvent({
        preventDefault: () => {},
        ...ev,
      });
    },
    runTimersWithDelay: (delayMs) => {
      let ran = 0;
      for (const t of [...timers]) {
        if (!t.cancelled && t.delayMs === delayMs) {
          t.cancelled = true;
          t.fn();
          ran += 1;
        }
      }
      return ran;
    },
    flushFrames: () => {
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

function normText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

describe("M6B.1 — Locked Two-Row TopBar, Symmetric Window-Shade Sidebars, 125% Laptop DPI & Fuzzer Timer", () => {
  it("1. verifies TopBar Row 1 layout, joined utility groups, and non-blocking 1-click vs 2-click armed Clear guard", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      const row1 = harness.body.querySelector(".topbar-row-1");
      assert.ok(row1, "TopBar Row 1 must exist");

      // Row 1 sidebar toggle buttons are removed
      assert.equal(harness.body.querySelector("#tb-toggle-left"), null);
      assert.equal(harness.body.querySelector("#tb-toggle-right"), null);
      assert.equal(row1.textContent.includes("☰ Spawner"), false);
      assert.equal(row1.textContent.includes("Inspector ☷"), false);

      // Left brand + launch buttons flush left
      const leftCluster = row1.querySelector(".topbar-cluster-left")!;
      assert.ok(leftCluster);
      const brand = leftCluster.querySelector(".brand-title")!;
      assert.ok(normText(brand.textContent).includes("✠ TRENCH BOX"));
      assert.ok(normText(brand.textContent).includes("v0.1-alpha • Rules v1.1"));
      assert.equal(leftCluster.children[0], brand, "Brand must be flush left");
      assert.ok(
        normText(leftCluster.querySelector("#tb-open-match-setup")!.textContent).includes(
          "⚔ Match / Map Gen"
        )
      );
      assert.ok(
        normText(leftCluster.querySelector("#tb-import-warband")!.textContent).includes(
          "📋 Import Warband"
        )
      );
      assert.ok(
        normText(leftCluster.querySelector("#tb-test-bench")!.textContent).includes(
          "🧪 Test Bench"
        )
      );

      // Right utility clusters: Referee in Row 1, joined [Undo | ↷], [Fit | % | X/Y], [✕ Del | Clear], flush-right Report Bug
      const rightCluster = row1.querySelector(".topbar-cluster-right")!;
      assert.ok(rightCluster);
      const refBtn = rightCluster.querySelector("#tb-referee")!;
      assert.ok(refBtn, "#tb-referee must live in Row 1");
      assert.ok(
        refBtn.title.includes("Tabletop hand-of-God (Ctrl+Z safe)"),
        "Referee tooltip must frame tabletop hand-of-God"
      );

      const historyGroup = rightCluster.querySelector(".tb-history-group")!;
      assert.ok(historyGroup);
      assert.ok(
        normText(historyGroup.querySelector("#tb-undo")!.textContent).startsWith(
          "↶ Undo ("
        )
      );
      const redoBtn = historyGroup.querySelector("#tb-redo")!;
      assert.equal(normText(redoBtn.textContent), "↷");
      assert.ok(redoBtn.title.includes("Redo (0)"));

      const cameraGroup = rightCluster.querySelector(".tb-camera-group")!;
      assert.ok(cameraGroup);
      assert.equal(
        normText(cameraGroup.querySelector("#tb-fit")!.textContent),
        "⊡ Fit"
      );
      assert.match(
        normText(cameraGroup.querySelector("#tb-zoom")!.textContent),
        /^\d+%$/
      );
      assert.ok(cameraGroup.querySelector("#tb-coords"));

      const editGroup = rightCluster.querySelector(".tb-table-edit-group")!;
      assert.ok(editGroup);
      const delBtn = editGroup.querySelector("#tb-delete")!;
      assert.equal(normText(delBtn.textContent), "✕ Del");
      assert.ok(delBtn.title.includes("Delete Selected Entity"));
      const clearBtn = editGroup.querySelector("#tb-clear")!;
      assert.equal(normText(clearBtn.textContent), "Clear");

      const lastRightChild =
        rightCluster.children[rightCluster.children.length - 1]!;
      assert.ok(
        lastRightChild.querySelector("#tb-report-bug"),
        "🐛 Report Bug must be flush right"
      );

      // Blank Sandbox (matchConfig == null): 1-click immediate clear keeps WelcomeOverlay dismissed & zero modal opened
      app.store.spawnUnit({
        side: "south",
        code: "SB1",
        name: "Sandbox Trooper",
        base: { kind: "round", mm: 25 },
        silhouetteHeight: 1.5,
        move: 6,
        fly: false,
        x: 10,
        y: 10,
      });
      assert.equal(Object.keys(app.store.getState().units).length, 1);
      assert.equal(app.store.getState().matchConfig ?? null, null);

      const clearModal = harness.body.querySelector("#clear-modal")!;
      clearBtn.click();
      assert.equal(Object.keys(app.store.getState().units).length, 0);
      assert.equal(app.topBar.isClearConfirmArmed(), false);
      assert.equal(clearModal.classList.contains("hidden"), true);
      assert.equal(app.welcomeOverlay.isVisible(), false);
      assert.equal(app.welcomeOverlay.isDismissedForSession(), true);

      // Active match / Proving Ground loaded: 1st click arms inline crimson Confirm Clear? (4s timeout, Esc disarms), 2nd click clears
      const bench = getProvingGroundBench("sloth_6c");
      assert.ok(bench);
      app.store.replaceMatchState(bench.buildState());
      assert.ok(app.store.getState().matchConfig);
      assert.ok(Object.keys(app.store.getState().units).length > 0);

      // 1st click arms without clearing or opening modal
      clearBtn.click();
      assert.equal(app.topBar.isClearConfirmArmed(), true);
      assert.equal(normText(clearBtn.textContent), "Confirm Clear?");
      assert.equal(clearBtn.classList.contains("is-confirm-armed"), true);
      assert.equal(clearBtn.getAttribute("aria-pressed"), "true");
      assert.equal(clearModal.classList.contains("hidden"), true);
      assert.ok(Object.keys(app.store.getState().units).length > 0);

      // Pressing Esc disarms without clearing
      harness.dispatchWindowEvent({ type: "keydown", key: "Escape" });
      assert.equal(app.topBar.isClearConfirmArmed(), false);
      assert.equal(normText(clearBtn.textContent), "Clear");
      assert.equal(clearBtn.classList.contains("is-confirm-armed"), false);
      assert.ok(Object.keys(app.store.getState().units).length > 0);

      // Re-arming and firing 4000ms timer auto-disarms without clearing
      clearBtn.click();
      assert.equal(app.topBar.isClearConfirmArmed(), true);
      const ran = harness.runTimersWithDelay(4000);
      assert.equal(ran, 1, "Expected 4000ms clear confirm timer");
      assert.equal(app.topBar.isClearConfirmArmed(), false);
      assert.equal(normText(clearBtn.textContent), "Clear");
      assert.ok(Object.keys(app.store.getState().units).length > 0);

      // Re-arming then clicking a 2nd time executes the clear with zero modal blocking
      clearBtn.click();
      assert.equal(app.topBar.isClearConfirmArmed(), true);
      clearBtn.click();
      assert.equal(app.topBar.isClearConfirmArmed(), false);
      assert.equal(normText(clearBtn.textContent), "Clear");
      assert.equal(clearModal.classList.contains("hidden"), true);
      assert.equal(Object.keys(app.store.getState().units).length, 0);
      assert.equal(app.store.getState().terrain.length, 0);
      assert.equal(app.store.getState().matchConfig ?? null, null);
      assert.equal(app.welcomeOverlay.isVisible(), false);
    } finally {
      harness.cleanup();
    }
  });

  it("2. verifies TopBar Row 2 strips : ON / : OFF from Auto-Z and Assist, keeps Help trigger, and renders unified AURAS [Off | Sel | All] + [1\" | 3\" | 4\" | 6\" | 8\"]", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      const row2 = harness.body.querySelector(".topbar-row-2")!;
      assert.ok(row2);

      // Referee must NOT be duplicated in Row 2
      assert.equal(row2.querySelector("#tb-referee"), null);

      // Auto-Z and Assist have compact labels with active class + aria-pressed + tooltips
      const autoZBtn = row2.querySelector("#tb-auto-z")!;
      const assistBtn = row2.querySelector("#tb-assist")!;
      assert.equal(normText(autoZBtn.textContent), "Auto-Z");
      assert.equal(autoZBtn.classList.contains("active"), true);
      assert.equal(autoZBtn.getAttribute("aria-pressed"), "true");
      assert.ok(autoZBtn.title.includes("Auto-Z"));

      autoZBtn.click();
      assert.equal(normText(autoZBtn.textContent), "Auto-Z");
      assert.equal(autoZBtn.classList.contains("active"), false);
      assert.equal(autoZBtn.getAttribute("aria-pressed"), "false");

      assert.equal(normText(assistBtn.textContent), "Assist");
      assert.equal(assistBtn.classList.contains("active"), true);
      assert.equal(assistBtn.getAttribute("aria-pressed"), "true");
      assert.ok(assistBtn.title.includes("Smart Assist"));

      assistBtn.click();
      assert.equal(normText(assistBtn.textContent), "Assist");
      assert.equal(assistBtn.classList.contains("active"), false);
      assert.equal(assistBtn.getAttribute("aria-pressed"), "false");

      // Unified Help & HUD Guide (F1 / ?) defaults to Zone Overview (M6H.4b) and toggles cleanly
      const legendBtn = row2.querySelector("#tb-legend")!;
      assert.equal(normText(legendBtn.textContent), "❓ Help & HUD Guide (F1 / ?)");
      assert.equal(app.contextualHelpOverlay.isOpen(), false);
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      legendBtn.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      legendBtn.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), false);
      assert.equal(app.quickStartGuideModal.isOpen(), false);

      // Unified AURAS strip: [Off | Sel | All] + fused [1" | 3" | 4" | 6" | 8"]
      const auraModeBtns = row2.querySelectorAll("#tb-aura-mode-group [data-aura-mode]");
      assert.deepEqual(
        auraModeBtns.map((b) => normText(b.textContent)),
        ["Off", "Sel", "All"]
      );
      assert.deepEqual(
        auraModeBtns.map((b) => b.dataset.auraMode),
        ["off", "selected", "all"]
      );

      const radiusPills = row2.querySelectorAll("#tb-aura-pills .aura-radius-pill");
      assert.deepEqual(
        radiusPills.map((p) => normText(p.textContent)),
        ['1"', '3"', '4"', '6"', '8"']
      );

      // Clicking 3" pill toggles aura radius filter in store
      assert.equal(app.store.isAuraRadiusEnabled(3), true);
      radiusPills[1]!.click();
      assert.equal(app.store.isAuraRadiusEnabled(3), false);
      const updated3 = row2.querySelector('#tb-aura-pills [data-aura-radius="3"]')!;
      assert.equal(updated3.classList.contains("muted"), true);
      assert.equal(updated3.getAttribute("aria-pressed"), "false");
    } finally {
      harness.cleanup();
    }
  });

  it("3. verifies symmetric window-shade headers on LeftTacticalDock and RightSidebar, resize callbacks, strict tab preservation, and programmatic auto-expand", () => {
    const harness = installDomHarness({ search: "" });
    try {
      const store = new EngineStore(v1_0Ruleset);
      const leftHost = new StubElement("aside");
      leftHost.id = "spawner-drawer";
      leftHost.className = "side-drawer";
      const rightHost = new StubElement("aside");
      rightHost.id = "inspector-sidebar";
      rightHost.className = "side-drawer right-drawer";
      harness.body.appendChild(leftHost);
      harness.body.appendChild(rightHost);

      let leftResizes = 0;
      let rightResizes = 0;

      const leftDock = new LeftTacticalDock(
        leftHost as unknown as HTMLElement,
        store,
        {
          onLayoutResize: () => {
            leftResizes += 1;
          },
        }
      );

      const rightSidebar = new RightSidebar(
        rightHost as unknown as HTMLElement,
        store,
        {
          onToast: () => {},
          onOpenPasteModal: () => {},
          onLayoutResize: () => {
            rightResizes += 1;
          },
        }
      );

      // Load active match so Left Dock enters Tactical HUD with tabs visible
      const bench = getProvingGroundBench("sloth_6c");
      assert.ok(bench);
      store.replaceMatchState(bench.buildState());
      leftDock.syncModeFromStore();
      assert.equal(leftDock.getActiveMode(), "tactical");
      assert.equal(leftDock.isCollapsed(), false);

      // Symmetric Left Header: ◧ TACTICAL DOCK ▾ -> ◧ TACTICAL DOCK ▴
      const leftToggle = leftHost.querySelector("#left-dock-shade-toggle")!;
      assert.ok(leftToggle);
      assert.equal(normText(leftToggle.textContent), "◧ TACTICAL DOCK ▾");
      assert.equal(leftToggle.getAttribute("aria-expanded"), "true");

      leftResizes = 0;
      leftToggle.click();
      assert.equal(leftDock.isCollapsed(), true);
      assert.equal(leftHost.classList.contains("collapsed"), true);
      assert.equal(normText(leftToggle.textContent), "◧ TACTICAL DOCK ▴");
      assert.equal(leftToggle.getAttribute("aria-expanded"), "false");
      assert.ok(leftResizes >= 1, "Collapsing LeftTacticalDock must trigger resize");
      // Strictly preserves Tactical HUD tab (never hijacks to Spawner)
      assert.equal(leftDock.getActiveMode(), "tactical");

      leftToggle.click();
      assert.equal(leftDock.isCollapsed(), false);
      assert.equal(normText(leftToggle.textContent), "◧ TACTICAL DOCK ▾");
      assert.equal(leftToggle.getAttribute("aria-expanded"), "true");
      assert.equal(
        leftDock.getActiveMode(),
        "tactical",
        "Re-expanding LeftTacticalDock must stay on Tactical HUD"
      );

      // Also preserves Spawner tab across collapse/expand
      leftDock.setManualTab("spawner");
      assert.equal(leftDock.getActiveMode(), "spawner");
      leftToggle.click();
      assert.equal(leftDock.isCollapsed(), true);
      assert.equal(leftDock.getActiveMode(), "spawner");
      leftToggle.click();
      assert.equal(leftDock.isCollapsed(), false);
      assert.equal(leftDock.getActiveMode(), "spawner");

      // Programmatic tab focus auto-unshades Left Dock
      leftToggle.click();
      assert.equal(leftDock.isCollapsed(), true);
      leftDock.setManualTab("tactical");
      assert.equal(leftDock.isCollapsed(), false);
      assert.equal(leftDock.getActiveMode(), "tactical");
      assert.equal(leftToggle.getAttribute("aria-expanded"), "true");

      // Programmatic ensureTacticalHudAndScrollToCombat auto-unshades Left Dock
      leftToggle.click();
      assert.equal(leftDock.isCollapsed(), true);
      leftDock.ensureTacticalHudAndScrollToCombat();
      assert.equal(leftDock.isCollapsed(), false);
      assert.equal(leftDock.getActiveMode(), "tactical");

      // Symmetric Right Header: ▾ TACTICAL INSPECTOR ◨ -> ▴ TACTICAL INSPECTOR ◨
      const rightToggle = rightHost.querySelector("#right-sidebar-shade-toggle")!;
      assert.ok(rightToggle);
      assert.equal(normText(rightToggle.textContent), "▾ TACTICAL INSPECTOR ◨");
      assert.equal(rightToggle.getAttribute("aria-expanded"), "true");

      // Switch RightSidebar to Match & Saves, collapse, re-expand -> strictly preserves tab
      rightSidebar.setActiveTab("match");
      assert.equal(rightSidebar.getActiveTab(), "match");

      rightResizes = 0;
      rightToggle.click();
      assert.equal(rightSidebar.isCollapsed(), true);
      assert.equal(rightHost.classList.contains("collapsed"), true);
      assert.equal(normText(rightToggle.textContent), "▴ TACTICAL INSPECTOR ◨");
      assert.equal(rightToggle.getAttribute("aria-expanded"), "false");
      assert.ok(rightResizes >= 1, "Collapsing RightSidebar must trigger resize");
      assert.equal(rightSidebar.getActiveTab(), "match");

      rightToggle.click();
      assert.equal(rightSidebar.isCollapsed(), false);
      assert.equal(normText(rightToggle.textContent), "▾ TACTICAL INSPECTOR ◨");
      assert.equal(rightToggle.getAttribute("aria-expanded"), "true");
      assert.equal(rightSidebar.getActiveTab(), "match");

      // Programmatic tab focus on RightSidebar auto-unshades it
      rightToggle.click();
      assert.equal(rightSidebar.isCollapsed(), true);
      rightSidebar.setActiveTab("dice_log");
      assert.equal(rightSidebar.isCollapsed(), false);
      assert.equal(rightSidebar.getActiveTab(), "dice_log");
      assert.equal(rightToggle.getAttribute("aria-expanded"), "true");

      // Programmatic focus on the already-active tab also auto-unshades
      rightToggle.click();
      assert.equal(rightSidebar.isCollapsed(), true);
      rightSidebar.setActiveTab("dice_log");
      assert.equal(rightSidebar.isCollapsed(), false);

      // End-to-end bootstrap(): dismissing WelcomeOverlay to Blank Sandbox auto-unshades a collapsed Left Dock
      const bootHarness = installDomHarness({ search: "" });
      try {
        const app = bootstrap();
        bootHarness.flushFrames();
        const bootLeftToggle = bootHarness.body.querySelector("#left-dock-shade-toggle")!;
        bootLeftToggle.click();
        assert.equal(app.leftTacticalDock.isCollapsed(), true);
        assert.equal(bootLeftToggle.getAttribute("aria-expanded"), "false");

        const dismissBtn = app.welcomeOverlay
          .getRootElement()
          .querySelector("#wo-dismiss-sandbox")!;
        dismissBtn.click();
        bootHarness.flushFrames();
        assert.equal(app.leftTacticalDock.isCollapsed(), false);
        assert.equal(app.leftTacticalDock.getActiveMode(), "spawner");
        assert.equal(bootLeftToggle.getAttribute("aria-expanded"), "true");
        assert.equal(normText(bootLeftToggle.textContent), "◧ TACTICAL DOCK ▾");
      } finally {
        bootHarness.cleanup();
      }
    } finally {
      harness.cleanup();
    }
  });

  it("4. verifies @import-resolved stylesheets define 125% laptop DPI rules, narrowed sidebars, floating Combat Log ruler clearance, and 180000ms fuzzer ceiling", () => {
    const { combinedCss, byBasename } =
      loadBundledStylesheetFromImports(STYLE_CSS_PATH);

    const requiredFiles = [
      "02-topbar.css",
      "03-workspace-canvas-sidebar.css",
      "10-left-tactical-dock.css",
      "11-bottom-combat-and-cards.css",
      "13-welcome-and-quickstart.css",
    ];
    for (const file of requiredFiles) {
      const css = byBasename.get(file);
      assert.ok(css, `src/style.css must @import ${file}`);
      assert.match(
        css,
        /@media\s*\(\s*max-width:\s*1600px\s*\)/,
        `${file} must define @media (max-width: 1600px) laptop DPI rules`
      );
      assert.match(
        css,
        /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*900px\s*\)/,
        `${file} must define @media (max-width: 1600px) and (max-height: 900px) rules`
      );
    }

    // Window-shade header & collapsed floating top-corner stub rules exist
    assert.match(combinedCss, /\.dock-shade-header\s*\{/);
    assert.match(combinedCss, /\.side-drawer\.collapsed\b[\s\S]*?position:\s*absolute/);
    assert.match(combinedCss, /\.side-drawer\.is-tactical-mode\s*\{[\s\S]*?width:\s*312px/);

    // Floating Combat Log clears top 36" ruler & NORTH EDGE label (top >= 64px, dynamic var fallback)
    const combatLogMatch = combinedCss.match(
      /\.combat-hud-log\s*\{[^}]*top:\s*(?:var\(--combat-hud-log-top,\s*)?(\d+)px/
    );
    assert.ok(combatLogMatch, "Expected .combat-hud-log top offset rule");
    const topPx = Number.parseInt(combatLogMatch[1]!, 10);
    assert.ok(
      topPx >= 64,
      `Floating Combat Log top offset (${topPx}px) must clear top canvas ruler (>= 64px)`
    );

    // Concurrency-safe fuzzer timer in tests/m3-pass6b-ai.test.ts updated to 240000ms (M6H.4b)
    const fuzzerTestSrc = fs
      .readFileSync(path.join(REPO_ROOT, "tests", "m3-pass6b-ai.test.ts"), "utf8")
      .replace(/^\uFEFF/, "");
    assert.match(fuzzerTestSrc, /report\.totalDurationMs\s*<=\s*240000/);

    // Zero user-facing "AI" branding in touched UI files
    const topBarSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "ui", "topBar.ts"),
      "utf8"
    );
    assert.equal(/\bAI\b/.test(topBarSrc), false, "topBar.ts must have zero AI branding");
  });
});
