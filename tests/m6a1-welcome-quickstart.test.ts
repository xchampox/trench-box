import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  clampPointToDeploymentBounds,
  isFootprintCleanAgainstSunkenTrenches,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import { bootstrap } from "../src/main";
import {
  getScenarioDescriptor,
  listFactionProvingGroundBenches,
  PROVING_GROUND_BENCHES,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  QUICK_START_GUIDE_TABS,
  QuickStartGuideModal,
  shouldHandleQuickStartHotkey,
} from "../src/ui/quickStartGuideModal";
import {
  launchInstantClashDemo,
  shouldAutoLaunchInstantClashFromUrl,
  shouldShowWelcomeOverlay,
  WELCOME_HUD_CALLOUTS,
  WELCOME_LAUNCH_CARDS,
} from "../src/ui/welcomeOverlay";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML_PATH = path.join(REPO_ROOT, "index.html");
const STYLE_CSS_PATH = path.join(REPO_ROOT, "src", "style.css");
const WELCOME_CSS_PATH = path.join(
  REPO_ROOT,
  "src",
  "styles",
  "13-welcome-and-quickstart.css"
);
const WELCOME_TS_PATH = path.join(REPO_ROOT, "src", "ui", "welcomeOverlay.ts");
const QSG_TS_PATH = path.join(
  REPO_ROOT,
  "src",
  "ui",
  "quickStartGuideModal.ts"
);

/* ============================================================================
 * Minimal Headless DOM Harness for M6A.1 UI Contract Tests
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

describe("Milestone M6A.1 — WelcomeOverlay, ?demo=1 Instant Clash, QuickStartGuide & Viewport Banner", () => {
  it("1. Empty Boot Invariant: createBlankMatchState() & EngineStore yield 0 units, 0 terrain, matchConfig == null, and headless bootstrap() does not throw", () => {
    const initial = createBlankMatchState(v1_0Ruleset);
    const storeInitial = new EngineStore(v1_0Ruleset).getState();
    assert.equal(Object.keys(storeInitial.units).length, 0);
    assert.equal(storeInitial.terrain.length, 0);
    assert.equal(storeInitial.matchConfig ?? null, null);
    assert.equal(Object.keys(initial.units).length, 0);
    assert.equal(initial.terrain.length, 0);
    assert.equal(initial.matchConfig ?? null, null);
    assert.equal(shouldShowWelcomeOverlay(initial, false), true);
    assert.equal(shouldShowWelcomeOverlay(initial, true), false);

    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      const st = app.store.getState();
      assert.equal(Object.keys(st.units).length, 0);
      assert.equal(st.terrain.length, 0);
      assert.equal(st.matchConfig ?? null, null);
      assert.equal(app.welcomeOverlay.isVisible(), true);
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(app.viewportBanner.isDismissed(), false);

      // Dismiss mobile banner cleanly
      const dismissBannerBtn = harness.body.querySelector(
        "#mobile-viewport-banner-dismiss"
      );
      assert.ok(dismissBannerBtn, "Mobile viewport banner dismiss button must mount");
      dismissBannerBtn.click();
      assert.equal(app.viewportBanner.isDismissed(), true);
      assert.equal(
        app.viewportBanner.getRootElement().classList.contains("is-dismissed"),
        true
      );
    } finally {
      harness.cleanup();
    }
  });

  it("2. ?demo=1 Instant Clash Flow: deterministically generates terrain, legally auto-deploys Stage 1 & INFILTRATOR models, configures North Sparring Bot, and lands in Turn 1 Activation 1", () => {
    const storeA = new EngineStore(v1_0Ruleset);
    const storeB = new EngineStore(v1_0Ruleset);

    const resA = launchInstantClashDemo(storeA, { seed: 4242 });
    const resB = launchInstantClashDemo(storeB, { seed: 4242 });

    assert.equal(resA.ok, true, `Expected Instant Clash to succeed: ${resA.reason ?? ""}`);
    assert.equal(resB.ok, true);
    assert.equal(resA.seed, 4242);
    assert.equal(resA.phase, "activation");
    assert.equal(resA.turn, 1);
    assert.equal(resA.undeployedActiveCount, 0);
    assert.ok(resA.deployedUnitCount >= 16, "Expected full 800D rosters deployed");

    const stA = storeA.getState();
    const stB = storeB.getState();
    assert.equal(stA.terrain.length, stB.terrain.length);
    assert.ok(stA.terrain.length > 0, "Generated terrain must be populated");
    assert.equal(stA.matchConfig?.controllers?.south, "human");
    assert.equal(stA.matchConfig?.controllers?.north, "ai");
    assert.equal(stA.scenarioState?.phase, "activation");
    assert.equal(stA.turn, 1);
    assert.equal(stA.activeActivation ?? null, null);

    // Verify deterministic positions & strict legal deployment bounds (0.00" rim clamp + 0 sunken trench rim straddles)
    const desc = getScenarioDescriptor(stA.matchConfig!.scenarioId);
    const allProfiles = [
      ...stA.rosters.south.profiles,
      ...stA.rosters.north.profiles,
    ];
    let infiltratorCount = 0;

    for (const prof of allProfiles) {
      const uA = stA.units[prof.id];
      const uB = stB.units[prof.id];
      assert.ok(uA, `Unit ${prof.id} must be deployed`);
      assert.ok(uB, `Determinism check: Unit ${prof.id} must exist in run B`);
      assert.equal(uA.x, uB.x, `Deterministic X for ${prof.id}`);
      assert.equal(uA.y, uB.y, `Deterministic Y for ${prof.id}`);
      assert.equal(uA.z, uB.z, `Deterministic Z for ${prof.id}`);

      const cls = desc.classifyDeploymentUnit(stA, v1_0Ruleset, prof);
      if (cls.isInfiltrator) infiltratorCount += 1;

      const clamped = clampPointToDeploymentBounds(
        stA,
        prof,
        { x: uA.x, y: uA.y },
        {
          rot: uA.rot,
          allowInfiltratorBand: cls.isInfiltrator,
          infiltratorBandInches: 6,
        }
      );
      assert.ok(
        Math.hypot(clamped.x - uA.x, clamped.y - uA.y) <= 0.02,
        `Unit ${prof.code} (${prof.id}) at (${uA.x}, ${uA.y}) exceeded legal DZ / +6" rim clamp (${clamped.x}, ${clamped.y})`
      );

      const cleanTrench = isFootprintCleanAgainstSunkenTrenches(
        { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: prof.base },
        uA.z,
        stA.terrain,
        v1_0Ruleset.movement.trenchTag
      );
      assert.equal(
        cleanTrench,
        true,
        `Unit ${prof.code} (${prof.id}) must not straddle a -2" sunken trench rim`
      );
    }

    assert.ok(
      infiltratorCount >= 1,
      "Default Instant Clash presets must exercise Stage 2 INFILTRATOR deployment"
    );

    // Verify URL query helper & ?demo=1 vs ?bench= precedence on bootstrap()
    assert.equal(shouldAutoLaunchInstantClashFromUrl("?demo=1"), true);
    assert.equal(shouldAutoLaunchInstantClashFromUrl("?demo=1&seed=777"), true);
    assert.equal(
      shouldAutoLaunchInstantClashFromUrl("?bench=sloth_6c&demo=1"),
      false
    );

    const demoHarness = installDomHarness({ search: "?demo=1&seed=515" });
    try {
      const app = bootstrap();
      demoHarness.flushFrames();
      assert.equal(app.store.getState().scenarioState?.phase, "activation");
      assert.equal(app.store.getState().turn, 1);
      assert.equal(app.store.getState().matchConfig?.seed, 515);
      assert.equal(app.leftTacticalDock.getActiveMode(), "tactical");
      assert.equal(
        app.welcomeOverlay.isVisible(),
        false,
        "WelcomeOverlay must hide automatically when ?demo=1 launches"
      );
    } finally {
      demoHarness.cleanup();
    }
  });

  it("3. Onboarding & Guide Contract: WelcomeOverlay callouts/cards/7 benches (104 steps), QuickStartGuide 4 tabs + Legend + ?/Esc guards, CSS import & zero 'AI' UI branding", async () => {
    const harness = installDomHarness({ search: "" });
    try {
      const app = bootstrap();
      harness.flushFrames();

      const woRoot = app.welcomeOverlay.getRootElement();
      const woText = woRoot.textContent;

      // 3 directional callouts
      assert.ok(woText.includes(WELCOME_HUD_CALLOUTS.left));
      assert.ok(woText.includes(WELCOME_HUD_CALLOUTS.bottom));
      assert.ok(woText.includes(WELCOME_HUD_CALLOUTS.right));

      // 4 launch cards
      for (const card of WELCOME_LAUNCH_CARDS) {
        const el = woRoot.querySelector(`[data-wo-action="${card.id}"]`);
        assert.ok(el, `Missing launch card ${card.id}`);
        assert.ok(el.textContent.includes(card.title));
      }

      // All 7 Proving Ground benches & exact 113 total tour steps
      const expectedStepCounts: Record<string, number> = {
        sloth_6c: 17,
        black_grail_5d: 17,
        iron_sultanate_5e: 20,
        new_antioch_5f: 14,
        trench_pilgrims_5g: 17,
        heretic_5h: 14,
        mercenaries_5i: 14,
      };
      const factionBenches = listFactionProvingGroundBenches();
      const totalSteps = factionBenches.reduce(
        (sum, b) => sum + b.tourSteps.length,
        0
      );
      assert.equal(factionBenches.length, 7);
      assert.equal(totalSteps, 113);
      assert.ok(PROVING_GROUND_BENCHES.length >= 7);

      const benchToggleBtn = woRoot.querySelector(
        '[data-wo-action="bench_picker"]'
      )!;
      assert.equal(app.welcomeOverlay.isBenchPickerOpen(), false);
      benchToggleBtn.click();
      assert.equal(app.welcomeOverlay.isBenchPickerOpen(), true);

      for (const [benchId, count] of Object.entries(expectedStepCounts)) {
        const row = woRoot.querySelector(`[data-wo-bench-id="${benchId}"]`);
        assert.ok(row, `Missing bench row for ${benchId}`);
        assert.ok(
          row.textContent.includes(`${count} steps`),
          `Expected "${count} steps" on bench ${benchId}`
        );
      }

      // PWA beforeinstallprompt hook
      const installBtn = woRoot.querySelector("#wo-install-pwa")!;
      assert.equal(installBtn.disabled, true);
      let promptCalled = 0;
      harness.window.dispatchEvent({
        type: "beforeinstallprompt",
        preventDefault: () => {},
        prompt: async () => {
          promptCalled += 1;
        },
      });
      assert.equal(installBtn.disabled, false);
      const prompted = await app.welcomeOverlay.triggerInstallPrompt();
      assert.equal(prompted, true);
      assert.equal(promptCalled, 1);

      // TopBar ❓ Help & HUD Guide (F1 / ?) button opens Zone Overview first (M6H.4b), then switches cleanly to QuickStartGuide
      const topBarLegendBtn = harness.body.querySelector("#tb-legend")!;
      assert.ok(
        topBarLegendBtn.textContent.includes("Help & HUD Guide (F1 / ?)"),
        "TopBar button must display Help & HUD Guide (F1 / ?)"
      );
      topBarLegendBtn.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(topBarLegendBtn.classList.contains("active"), true);
      harness.body.querySelector("#tb-f1-mode-inspect")!.click();
      assert.equal(app.quickStartGuideModal.isOpen(), true);

      // QuickStartGuide 4 tabs + Map Legend items
      const qsgRoot = app.quickStartGuideModal.getRootElement();
      assert.equal(QUICK_START_GUIDE_TABS.length, 4);
      for (const tab of QUICK_START_GUIDE_TABS) {
        const btn = qsgRoot.querySelector(`[data-qsg-tab="${tab.index}"]`);
        const panel = qsgRoot.querySelector(`[data-qsg-panel="${tab.index}"]`);
        assert.ok(btn && panel, `Missing QuickStart tab/panel ${tab.index}`);
        assert.ok(btn.textContent.includes(tab.label));
      }
      app.quickStartGuideModal.open(3);
      assert.equal(app.quickStartGuideModal.getActiveTabIndex(), 3);
      const tab4Text = qsgRoot.querySelector('[data-qsg-panel="3"]')!.textContent;
      for (const requiredPhrase of [
        "Open Ground",
        '-2" Sunken Trenches',
        "Inside-Only Craters",
        '+3" Buildings',
        "Low Cover Walls",
        "Difficult Terrain",
        "Dangerous Terrain",
        "Infinite-Height Smoke",
        "Objectives",
        "baseRadius * 0.5",
        "Tabletop hand-of-God",
      ]) {
        assert.ok(
          tab4Text.includes(requiredPhrase),
          `Tab 4 missing required legend/reference phrase "${requiredPhrase}"`
        );
      }

      // Esc closes modal cleanly without clearing underlying board selection
      const uId = app.store.spawnUnit({
        side: "south",
        code: "T1",
        name: "Test Yeoman",
        base: { kind: "round", mm: 25 },
        silhouetteHeight: 1.5,
        move: 6,
        x: 10,
        y: 10,
      });
      app.store.selectUnit(uId);
      assert.equal(app.store.getSelection()?.id, uId);
      assert.equal(
        app.welcomeOverlay.isVisible(),
        false,
        "Spawning a unit must auto-hide WelcomeOverlay"
      );

      harness.window.dispatchEvent({
        type: "keydown",
        key: "Escape",
        preventDefault: () => {},
      });
      assert.equal(app.quickStartGuideModal.isOpen(), false);
      assert.equal(
        app.store.getSelection()?.id,
        uId,
        "Esc closing QuickStartGuide must not clear underlying unit selection"
      );

      // `?` hotkey input-focus guard
      const inputEl = new StubElement("input");
      const textareaEl = new StubElement("textarea");
      const selectEl = new StubElement("select");
      const editableDiv = new StubElement("div");
      editableDiv.setAttribute("contenteditable", "true");
      const canvasDiv = new StubElement("div");

      assert.equal(
        shouldHandleQuickStartHotkey({ key: "?", target: inputEl as unknown as EventTarget }),
        false
      );
      assert.equal(
        shouldHandleQuickStartHotkey({ key: "?", target: textareaEl as unknown as EventTarget }),
        false
      );
      assert.equal(
        shouldHandleQuickStartHotkey({ key: "?", target: selectEl as unknown as EventTarget }),
        false
      );
      assert.equal(
        shouldHandleQuickStartHotkey({ key: "?", target: editableDiv as unknown as EventTarget }),
        false
      );
      assert.equal(
        shouldHandleQuickStartHotkey({ key: "?", target: canvasDiv as unknown as EventTarget }),
        true
      );

      // Dispatch real `?` keydown -> opens Zone Overview first, then mode bar opens QuickStartGuide
      harness.window.dispatchEvent({
        type: "keydown",
        key: "?",
        target: canvasDiv,
        preventDefault: () => {},
      });
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      harness.body.querySelector("#tb-f1-mode-inspect")!.click();
      assert.equal(app.quickStartGuideModal.isOpen(), true);

      // Standalone QuickStartGuideModal constructor safety
      const isolatedMount = new StubElement("div");
      const isolatedGuide = new QuickStartGuideModal(
        isolatedMount as unknown as HTMLElement,
        new EngineStore(v1_0Ruleset)
      );
      isolatedGuide.open(2);
      assert.equal(isolatedGuide.isOpen(), true);
      assert.equal(isolatedGuide.getActiveTabIndex(), 2);

      // Dismiss to Blank Sandbox works on fresh board, and bench picker launches a Proving Ground cleanly
      const freshHarness = installDomHarness({ search: "" });
      try {
        const freshApp = bootstrap();
        freshHarness.flushFrames();
        assert.equal(freshApp.welcomeOverlay.isVisible(), true);
        freshHarness.body.querySelector("#wo-dismiss-sandbox")!.click();
        assert.equal(freshApp.welcomeOverlay.isVisible(), false);
        assert.equal(freshApp.welcomeOverlay.isDismissedForSession(), true);
        assert.equal(freshApp.leftTacticalDock.getActiveMode(), "spawner");
      } finally {
        freshHarness.cleanup();
      }

      const benchPickHarness = installDomHarness({ search: "" });
      try {
        const benchApp = bootstrap();
        benchPickHarness.flushFrames();
        assert.equal(benchApp.welcomeOverlay.isVisible(), true);
        benchPickHarness.body
          .querySelector('[data-wo-action="bench_picker"]')!
          .click();
        benchPickHarness.body
          .querySelector('[data-wo-bench-id="sloth_6c"]')!
          .click();
        benchPickHarness.flushFrames();
        assert.equal(benchApp.store.getState().matchConfig?.provingGround, true);
        assert.equal(benchApp.welcomeOverlay.isVisible(), false);
      } finally {
        benchPickHarness.cleanup();
      }
    } finally {
      harness.cleanup();
    }

    // CSS contract: src/style.css imports 13-welcome-and-quickstart.css & banner uses <768px media query
    const styleCss = fs.readFileSync(STYLE_CSS_PATH, "utf8").replace(/^\uFEFF/, "");
    const welcomeCss = fs
      .readFileSync(WELCOME_CSS_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    assert.match(styleCss, /@import\s+["']\.\/styles\/13-welcome-and-quickstart\.css["'];/);
    assert.match(welcomeCss, /@media\s*\(\s*max-width:\s*767\.98px\s*\)/);
    assert.match(welcomeCss, /color-scheme:\s*dark/);

    // Strict "Sparring Bot" naming: zero user-facing "AI" / "AI Bot" / "AI Opponent" branding
    const welcomeSource = fs
      .readFileSync(WELCOME_TS_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    const qsgSource = fs
      .readFileSync(QSG_TS_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    // Strip internal SideControllerKind literal `"ai"` and import identifier `tacticalAi`
    const sanitizedWelcome = welcomeSource
      .replace(/north:\s*"ai"/g, "")
      .replace(/tacticalAi/g, "");
    for (const [label, src] of [
      ["welcomeOverlay.ts", sanitizedWelcome],
      ["quickStartGuideModal.ts", qsgSource],
    ] as const) {
      assert.equal(
        /\bAI\b/.test(src),
        false,
        `${label} must not contain user-facing "AI" branding (use "Sparring Bot" / "Bot")`
      );
    }
  });
});
