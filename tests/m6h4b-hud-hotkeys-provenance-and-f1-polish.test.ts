import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, UnitProfile } from "../src/engine/types";
import { bootstrap } from "../src/main";
import {
  buildCombatPreviewContext,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  IRON_SULTANATE_FACTION_IDS,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  resolveEquipmentActionGrant,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  clampCombatHudLogDragPosition,
  DEFAULT_COMBAT_HUD_LOG_TOP_PX,
  resolveCombatHudLogPlacement,
} from "../src/ui/bottomHudClearance";
import {
  buildStep2InjuryModifierChips,
  partitionCombatModifiers,
  renderModifierChipsHtml,
  resolveHitModifierTooltip,
  resolveInjuryModifierTooltip,
} from "../src/ui/combatModifierChips";
import {
  CONTEXTUAL_HELP_ZONES,
  ContextualHelpOverlay,
} from "../src/ui/contextualHelpOverlay";
import {
  getToastDurationMs,
  isResolutionOutcomeToastMessage,
  mountHoverSafeToast,
  TOAST_HOVER_RESUME_MIN_MS,
  TOAST_RESOLUTION_DURATION_MS,
} from "../src/ui/rightSidebar";
import { resolveTargetDeckCycleKeyDelta } from "../src/ui/xcomHoverCard";

const REPO_ROOT = process.cwd();

function readBundledStyles(entryPath: string): string {
  const raw = fs.readFileSync(entryPath, "utf8").replace(/^\uFEFF/, "");
  const dir = path.dirname(entryPath);
  const parts: string[] = [raw];
  for (const m of raw.matchAll(/@import\s+["']([^"']+)["'];/g)) {
    const target = path.resolve(dir, m[1]);
    if (fs.existsSync(target)) {
      parts.push(readBundledStyles(target));
    }
  }
  return parts.join("\n");
}

function makeUnitProfile(input: {
  id: string;
  code: string;
  name: string;
  side: "south" | "north";
  modelId: string;
  factionId: string;
  keywords?: string[];
  equipmentIds?: string[];
  abilityIds?: string[];
  armour?: number;
  rangedDice?: number;
  meleeDice?: number;
}): UnitProfile {
  const eqIds = input.equipmentIds ?? [];
  const abIds = input.abilityIds ?? [];
  const kws = input.keywords ?? [];
  return {
    id: input.id,
    code: input.code,
    name: input.name,
    side: input.side,
    unitType: input.name,
    modelId: input.modelId,
    factionId: input.factionId,
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    auras: [],
    keywords: kws,
    combatStats: {
      rangedDice: input.rangedDice ?? 1,
      meleeDice: input.meleeDice ?? 1,
      armour: input.armour ?? 0,
    },
    equipment: eqIds,
    loadout: {
      equipment: eqIds.map((id) => ({ id, name: id })),
      abilities: abIds.map((id) => ({ id, name: id })),
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: kws.map((k) => ({ id: `kw_${k.toLowerCase()}`, name: k })),
    },
  };
}

function createMiniDomHarness(opts?: {
  rectMap?: Map<string, { left: number; top: number; width: number; height: number }>;
}) {
  class MiniClassList {
    private set = new Set<string>();
    private el: MiniEl;
    constructor(el: MiniEl) {
      this.el = el;
    }
    _sync(raw: string): void {
      this.set = new Set(String(raw || "").trim().split(/\s+/).filter(Boolean));
    }
    private _flush(): void {
      this.el._className = [...this.set].join(" ");
    }
    add(...t: string[]): void {
      for (const x of t) if (x) this.set.add(x);
      this._flush();
    }
    remove(...t: string[]): void {
      for (const x of t) this.set.delete(x);
      this._flush();
    }
    toggle(t: string, force?: boolean): boolean {
      if (force === undefined) {
        if (this.set.has(t)) {
          this.set.delete(t);
          this._flush();
          return false;
        }
        this.set.add(t);
        this._flush();
        return true;
      }
      if (force) this.set.add(t);
      else this.set.delete(t);
      this._flush();
      return Boolean(force);
    }
    contains(t: string): boolean {
      return this.set.has(t);
    }
  }

  const VOID = new Set([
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
  const parseAttrs = (s: string): Record<string, string> => {
    const out: Record<string, string> = {};
    const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
      out[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
    }
    return out;
  };
  const matchSel = (el: MiniEl, sel: string): boolean => {
    const s = sel.trim();
    if (!s) return false;
    if (s.includes(",")) return s.split(",").some((p) => matchSel(el, p));
    if (/\s+/.test(s)) {
      const parts = s.split(/\s+/);
      if (!matchSel(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        let ok = false;
        while (cur) {
          if (matchSel(cur, parts[i])) {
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
    let rest = s;
    const notMatch = rest.match(/:not\(\.([a-zA-Z0-9_-]+)\)/);
    if (notMatch) {
      if (el.classList.contains(notMatch[1])) return false;
      rest = rest.replace(notMatch[0], "");
    }
    const tagMatch = rest.match(/^([a-zA-Z0-9-]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const partRe =
      /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:(\*?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    let pm: RegExpExecArray | null;
    while ((pm = partRe.exec(rest)) !== null) {
      if (pm[1] && el.id !== pm[1]) return false;
      if (pm[2] && !el.classList.contains(pm[2])) return false;
      if (pm[3]) {
        const val = el._attrs[pm[3]];
        if (val === undefined) return false;
        const expected = pm[5] ?? pm[6] ?? pm[7];
        if (expected !== undefined) {
          if (pm[4] === "*=" ? !val.includes(expected) : val !== expected) {
            return false;
          }
        }
      }
    }
    return true;
  };

  const customRects =
    opts?.rectMap ??
    new Map<string, { left: number; top: number; width: number; height: number }>();

  class MiniEl {
    tagName: string;
    nodeName: string;
    id = "";
    _className = "";
    classList: MiniClassList;
    _attrs: Record<string, string> = {};
    dataset: Record<string, string> = {};
    style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {
      setProperty(k: string, v: string) {
        this[k] = v;
      },
    };
    children: MiniEl[] = [];
    _nodes: Array<MiniEl | string> = [];
    parentElement: MiniEl | null = null;
    parentNode: MiniEl | null = null;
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
    clientWidth = 300;
    clientHeight = 150;
    isConnected = true;
    private listeners = new Map<string, Array<(ev: unknown) => void>>();

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      this.nodeName = this.tagName;
      this.classList = new MiniClassList(this);
    }
    get className(): string {
      return this._className;
    }
    set className(v: string) {
      this._className = String(v || "");
      this.classList._sync(this._className);
    }
    get innerHTML(): string {
      return this._innerHTML;
    }
    set innerHTML(v: string) {
      this._innerHTML = String(v || "");
      this.children = [];
      this._nodes = [];
      const stack: MiniEl[] = [this];
      const re =
        /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(this._innerHTML)) !== null) {
        if (m[0].startsWith("<!--")) continue;
        if (m[1]) {
          const close = m[1].toUpperCase();
          for (let i = stack.length - 1; i >= 1; i--) {
            if (stack[i].tagName === close) {
              stack.length = i;
              break;
            }
          }
        } else if (m[2]) {
          const tag = m[2].toLowerCase();
          const attrs = parseAttrs(m[3] || "");
          const selfClose = Boolean(m[4]) || VOID.has(tag);
          const el = new MiniEl(tag);
          for (const [k, val] of Object.entries(attrs)) {
            if (k === "id") el.id = val;
            else if (k === "class") el.className = val;
            else if (k === "value") el.value = val;
            else if (k === "disabled") {
              el.disabled = true;
              el.setAttribute(k, val);
            } else {
              el.setAttribute(k, val);
            }
          }
          stack[stack.length - 1].appendChild(el);
          if (!selfClose) stack.push(el);
        } else if (m[5]) {
          const txt = m[5]
            .replaceAll("&amp;", "&")
            .replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&quot;", '"');
          stack[stack.length - 1]._nodes.push(txt);
        }
      }
    }
    get textContent(): string {
      return this._nodes
        .map((n) => (typeof n === "string" ? n : n.textContent))
        .join("");
    }
    set textContent(v: string | null) {
      this.children = [];
      this._nodes = [String(v ?? "")];
    }
    appendChild(c: MiniEl): MiniEl {
      if (c.parentElement) c.parentElement.removeChild(c);
      c.parentElement = this;
      c.parentNode = this;
      this.children.push(c);
      this._nodes.push(c);
      return c;
    }
    removeChild(c: MiniEl): MiniEl {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      const ni = this._nodes.indexOf(c);
      if (ni >= 0) this._nodes.splice(ni, 1);
      c.parentElement = null;
      c.parentNode = null;
      return c;
    }
    remove(): void {
      if (this.parentElement) this.parentElement.removeChild(this);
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
      if (!ev.target) ev.target = this;
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      if (!ev.preventDefault) ev.preventDefault = () => {};
      for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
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
    blur(): void {}
    select(): void {}
    scrollIntoView(): void {}
    contains(node: MiniEl | null): boolean {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (matchSel(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    getBoundingClientRect() {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.classList.contains("hidden")) {
          return {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            width: 0,
            height: 0,
            x: 0,
            y: 0,
          };
        }
        cur = cur.parentElement;
      }
      const byId = this.id ? customRects.get(`#${this.id}`) : undefined;
      if (byId) {
        return {
          ...byId,
          right: byId.left + byId.width,
          bottom: byId.top + byId.height,
          x: byId.left,
          y: byId.top,
        };
      }
      if (this.classList.contains("tb-f1-header")) {
        return {
          left: 500,
          top: 78,
          right: 1036,
          bottom: 122,
          width: 536,
          height: 44,
          x: 500,
          y: 78,
        };
      }
      return {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
      };
    }
    querySelectorAll(sel: string): MiniEl[] {
      const out: MiniEl[] = [];
      const walk = (n: MiniEl) => {
        for (const ch of n.children) {
          if (matchSel(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel: string): MiniEl | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    getContext(type: string) {
      if (type !== "2d") return null;
      return new Proxy(
        {},
        {
          get: (t: Record<string, unknown>, p: string | symbol) =>
            p === "measureText"
              ? (txt: string) => ({ width: String(txt).length * 6 })
              : p === "createLinearGradient" || p === "createRadialGradient"
              ? () => ({ addColorStop() {} })
              : p in t
              ? t[p as string]
              : () => {},
          set: (t: Record<string, unknown>, p: string | symbol, v: unknown) => {
            t[p as string] = v;
            return true;
          },
        }
      );
    }
  }

  const body = new MiniEl("body");
  body.innerHTML = `<div id="app"></div>`;
  const storage = new Map<string, string>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();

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
    HTMLTextAreaElement: (globalThis as Record<string, unknown>).HTMLTextAreaElement,
    HTMLDivElement: (globalThis as Record<string, unknown>).HTMLDivElement,
    ResizeObserver: (globalThis as Record<string, unknown>).ResizeObserver,
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
    requestAnimationFrame: (globalThis as Record<string, unknown>)
      .requestAnimationFrame,
    cancelAnimationFrame: (globalThis as Record<string, unknown>)
      .cancelAnimationFrame,
  };

  const localStorageStub = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  };
  const winStub = {
    location: {
      href: "http://localhost:5173/",
      search: "",
      pathname: "/",
      hash: "",
    },
    history: { replaceState: () => {} },
    innerWidth: 1536,
    innerHeight: 864,
    devicePixelRatio: 1.25,
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(t) ?? [];
      arr.push(fn);
      winListeners.set(t, arr);
    },
    removeEventListener: () => {},
    dispatchEvent: (ev: { type: string; [k: string]: unknown }) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      position: "absolute",
    }),
    navigator: {
      clipboard: { readText: async () => "", writeText: async () => {} },
    },
    localStorage: localStorageStub,
  };

  Object.assign(globalThis, {
    Element: MiniEl,
    HTMLElement: MiniEl,
    HTMLCanvasElement: MiniEl,
    HTMLButtonElement: MiniEl,
    HTMLInputElement: MiniEl,
    HTMLSelectElement: MiniEl,
    HTMLTextAreaElement: MiniEl,
    HTMLDivElement: MiniEl,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    document: {
      body,
      documentElement: body,
      activeElement: null,
      createElement: (tag: string) => new MiniEl(tag),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      getElementById: (id: string) => body.querySelector(`#${id}`),
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        const arr = docListeners.get(t) ?? [];
        arr.push(fn);
        docListeners.set(t, arr);
      },
      removeEventListener: () => {},
    },
    window: winStub,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: localStorageStub,
    configurable: true,
    writable: true,
  });

  const cleanup = () => {
    for (const [k, v] of Object.entries(prevGlobals)) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = v;
    }
    if (prevLocalStorageDesc) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
  };

  return { body, winStub, MiniEl, customRects, cleanup };
}

describe("M6H.4b — HUD Log BenchTourBar Clearance, QWERTZ Q/E Cycling, Provenance Tooltips, 10s Hover Toasts & F1 Zone Overview Fix", () => {
  it("1. shifts .combat-hud-log cleanly below BenchTourBar (including first-roll zero-width guard), restores 72px on dismiss, and clamps drags", () => {
    const stageRect = { left: 312, top: 70, width: 916, height: 794 };
    // Expanded BenchTourBar spanning top-center of #canvas-stage (local bottom = 104px)
    const expandedBenchRect = {
      left: 312 + 14,
      top: 70 + 28,
      right: 312 + 902,
      bottom: 70 + 104,
      width: 888,
      height: 76,
    };

    // Guard #1: first-roll / zero-width hudLogRect still detects horizontal overlap and shifts to 104 + 10 = 114px
    const firstRollPlacement = resolveCombatHudLogPlacement({
      stageRect,
      hudLogRect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      benchBarRect: expandedBenchRect,
      isCustomPositioned: false,
    });
    assert.equal(firstRollPlacement.horizontallyOverlapsBench, true);
    assert.equal(firstRollPlacement.clearedBenchBar, true);
    assert.equal(firstRollPlacement.top, 114);

    // Dismissed / absent BenchTourBar restores exact 72px default top offset
    const dismissedPlacement = resolveCombatHudLogPlacement({
      stageRect,
      hudLogRect: {
        left: 312 + 584,
        top: 70 + 114,
        right: 312 + 904,
        bottom: 70 + 150,
        width: 320,
        height: 36,
      },
      benchBarRect: null,
      isCustomPositioned: false,
    });
    assert.equal(dismissedPlacement.top, DEFAULT_COMBAT_HUD_LOG_TOP_PX);
    assert.equal(dismissedPlacement.clearedBenchBar, false);

    // Drag bounds guard: cannot drag grab header into overlapping BenchTourBar or outside stage bounds
    const clampedUnderBench = clampCombatHudLogDragPosition(
      { left: 560, top: 20 },
      {
        panelW: 320,
        panelH: 40,
        stageRect,
        benchBarRect: expandedBenchRect,
      }
    );
    assert.equal(clampedUnderBench.top, 114, "Drag under BenchTourBar must clamp below benchBottom + 10");

    // Dragging off the right/bottom edges stays strictly inside stage bounds
    const clampedEdges = clampCombatHudLogDragPosition(
      { left: 2000, top: 2000 },
      {
        panelW: 320,
        panelH: 40,
        stageRect,
        benchBarRect: null,
      }
    );
    assert.equal(clampedEdges.left, 916 - 320 - 10);
    assert.equal(clampedEdges.top, 794 - 40 - 10);

    // Live-DOM check: first combat log entry on active bench shifts #combat-hud-log below #bench-tour-bar, then restores 72px when bar hides
    const rects = new Map<string, { left: number; top: number; width: number; height: number }>([
      ["#top-bar", { left: 0, top: 0, width: 1536, height: 70 }],
      ["#canvas-stage", stageRect],
      ["#bench-tour-bar", { left: 326, top: 98, width: 888, height: 76 }],
      // Simulate first layout frame where #combat-hud-log has width 0 before paint
      ["#combat-hud-log", { left: 0, top: 0, width: 0, height: 0 }],
    ]);
    const harness = createMiniDomHarness({ rectMap: rects });
    try {
      const app = bootstrap();
      const benchBarEl = harness.body.querySelector("#bench-tour-bar")!;
      benchBarEl.classList.remove("hidden");
      app.store.applyMatchStateMutation((draft) => {
        draft.combatLog = [
          {
            id: "cl_1",
            turn: 1,
            timestamp: 1,
            attackerId: "u1",
            attackerLabel: "[AT] Attacker",
            weaponOrSpellLabel: "Bolt Action Rifle",
            targetLabel: "[TG] Target",
            actionOutcome: "SUCCESS",
            actionTotal: 9,
            targets: [],
          },
        ];
      });
      const hudLogEl = app.combatPanel.getHudLogEl();
      assert.equal(hudLogEl.classList.contains("hidden"), false);
      assert.equal(
        hudLogEl.style.top,
        "114px",
        "First roll with visible BenchTourBar must immediately offset .combat-hud-log to 114px"
      );

      // Hide BenchTourBar -> sync restores 72px default
      benchBarEl.classList.add("hidden");
      app.combatPanel.syncHudLogClearance();
      assert.equal(
        hudLogEl.style.top,
        "72px",
        "Dismissing BenchTourBar must restore .combat-hud-log to 72px"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("2. cycles stacked XcomHoverCard targets via QWERTZ-safe Q/E (with [/] fallback, input/AltGr guards, and single non-duplicated Q / E Cycle (1/N) label)", () => {
    // Pure QWERTZ key resolver checks
    assert.equal(resolveTargetDeckCycleKeyDelta({ key: "q" }), -1);
    assert.equal(resolveTargetDeckCycleKeyDelta({ key: "Q" }), -1);
    assert.equal(resolveTargetDeckCycleKeyDelta({ key: "e" }), 1);
    assert.equal(resolveTargetDeckCycleKeyDelta({ key: "E" }), 1);
    assert.equal(resolveTargetDeckCycleKeyDelta({ key: "[" }), -1);
    assert.equal(resolveTargetDeckCycleKeyDelta({ key: "]" }), 1);
    // Windows AltGr on QWERTZ sets ctrlKey + altKey: Q/E must ignore AltGr, while AltGr+[ / ] fallback still works
    assert.equal(
      resolveTargetDeckCycleKeyDelta({ key: "q", ctrlKey: true, altKey: true }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({ key: "e", ctrlKey: true, altKey: true }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({ key: "q", ctrlKey: true }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({ key: "e", metaKey: true }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({ key: "[", ctrlKey: true, altKey: true }),
      -1
    );
    // Input-focus safety
    assert.equal(
      resolveTargetDeckCycleKeyDelta({
        key: "e",
        target: { tagName: "INPUT" } as unknown as EventTarget,
      }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({
        key: "q",
        target: { tagName: "TEXTAREA" } as unknown as EventTarget,
      }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({
        key: "e",
        target: { tagName: "SELECT" } as unknown as EventTarget,
      }),
      null
    );
    assert.equal(
      resolveTargetDeckCycleKeyDelta({
        key: "q",
        target: { tagName: "DIV", isContentEditable: true } as unknown as EventTarget,
      }),
      null
    );

    // Live-DOM check: stacked BLAST card cycles via Q / E and displays a single non-duplicated Q / E Cycle (1/N)
    const harness = createMiniDomHarness();
    try {
      const app = bootstrap();
      const atk = makeUnitProfile({
        id: "na_gren",
        code: "GR",
        name: "Shocktrooper",
        side: "south",
        modelId: "md_shocktrooper",
        factionId: "fc_newantioch",
        keywords: ["NEW ANTIOCH"],
        equipmentIds: ["eq_grenades"],
      });
      const t1 = makeUnitProfile({
        id: "hl_1",
        code: "H1",
        name: "Heretic Trooper 1",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        keywords: ["HERETIC"],
      });
      const t2 = makeUnitProfile({
        id: "hl_2",
        code: "H2",
        name: "Heretic Trooper 2",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        keywords: ["HERETIC"],
      });

      app.store.applyMatchStateMutation((draft) => {
        draft.rosters.south.profiles = [atk];
        draft.rosters.north.profiles = [t1, t2];
        draft.units[atk.id] = { x: 14, y: 12, z: 0, rot: 0, markers: {}, flags: [] };
        draft.units[t1.id] = { x: 14, y: 18, z: 0, rot: 180, markers: {}, flags: [] };
        draft.units[t2.id] = { x: 15.1, y: 18, z: 0, rot: 180, markers: {}, flags: [] };
      });

      const gren = extractUnitCombatActions(app.store.getState(), v1_0Ruleset, atk.id, {
        ignoreActivationLocks: true,
      }).find((a) => a.parsed.blastRadiusInches >= 2)!;
      assert.ok(gren, "Expected BLAST grenade action");

      app.store.setCombatTargeting({
        attackerId: atk.id,
        actionMode: "shoot",
        actionKey: gren.actionKey,
        menuGroup: "shoot",
        isOffHand: false,
        groundTargetMode: false,
        lockedTargetUnitId: t1.id,
        lockedTargetPoint: null,
        lockedExtraTargetIds: [],
        subAttackIndex: 1,
        subAttackTotal: 1,
      });

      const xcomEl = app.xcomHoverCard.getRootEl();
      const deckBar = xcomEl.querySelector("[data-xcom-deck-bar]")!;
      assert.ok(deckBar, "Expected stacked deck bar on 2+ BLAST victims");
      const cyclePill = xcomEl.querySelector("[data-xcom-cycle-stack-pill]")!;
      assert.equal(cyclePill.textContent.trim(), "Q / E Cycle (1/2)");
      // Verify zero duplicate "1/2" counter in the deck navigation bar!
      const navMatches = deckBar.textContent.match(/1\/2/g) ?? [];
      assert.equal(
        navMatches.length,
        1,
        `Deck bar must render 1/2 exactly once, got: ${deckBar.textContent}`
      );
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), t1.id);

      const fireKey = (key: string, extra?: Record<string, unknown>) => {
        harness.winStub.dispatchEvent({
          type: "keydown",
          key,
          code: key,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          target: harness.body,
          preventDefault: () => {},
          ...extra,
        });
      };

      // Press E -> advances to victim #2 (H2)
      fireKey("e");
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), t2.id);
      assert.equal(
        xcomEl.querySelector("[data-xcom-cycle-stack-pill]")?.textContent.trim(),
        "Q / E Cycle (2/2)"
      );

      // Press Q -> returns to victim #1 (H1)
      fireKey("q");
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), t1.id);
      assert.equal(
        xcomEl.querySelector("[data-xcom-cycle-stack-pill]")?.textContent.trim(),
        "Q / E Cycle (1/2)"
      );

      // Press E inside an <input> -> ignored
      fireKey("e", { target: new harness.MiniEl("input") });
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), t1.id);

      // Press AltGr+E -> ignored
      fireKey("e", { ctrlKey: true, altKey: true });
      assert.equal(xcomEl.getAttribute("data-xcom-active-uid"), t1.id);

      // Help docs & QuickStartGuideModal advertise Q / E and have zero hardcoded toast timer strings
      const qsgHtml = app.quickStartGuideModal.getRootElement().innerHTML;
      assert.match(qsgHtml, />Q<\/kbd>\s*\/\s*<kbd[^>]*>E<\/kbd>/);
      assert.equal(/\(\s*(?:4\.5|5\.2|10)s\s*\)/i.test(qsgHtml), false, "QuickStartGuideModal must not hardcode toast timer durations");
      const centerZone = CONTEXTUAL_HELP_ZONES.find((z) => z.id === "center_stage")!;
      assert.ok(centerZone.summary.includes("Q / E"));
    } finally {
      harness.cleanup();
    }
  });

  it("3. populates rule-provenance tooltips on HIT/INJURY modifier chips and bidirectional Gear <-> Action provenance badges", () => {
    // 3a. Direct tooltip resolver coverage (Duck, Alchemical Ammo, Marksmanship of the Iron Wall, Corpulent, Undead Fortitude, Ballistic Box Armour, Mubarizun, Punishing Millstones)
    assert.equal(
      resolveInjuryModifierTooltip("Duck", -1),
      'Infernal Bomb — Duck: Target touching >= 0.5" cover terrain between itself and the blast point suffers -1 INJURY DICE'
    );
    assert.match(
      resolveHitModifierTooltip("Alchemical Ammo", 1),
      /Alchemical Ammunition.*?\+1 DICE/i
    );
    assert.match(
      resolveHitModifierTooltip('Elevated (+3.0"+, Marksmanship of the Iron Wall)', 2),
      /Marksmanship of the Iron Wall.*?\+2 DICE/i
    );
    assert.match(resolveInjuryModifierTooltip("Undead Fortitude", -1), /Undead Fortitude/i);
    assert.match(resolveInjuryModifierTooltip("Corpulent", -2), /Corpulent.*?-2 INJURY DICE/i);
    assert.match(
      resolveInjuryModifierTooltip("Ballistic Box Armour (vs SHRAPNEL)", -1),
      /Ballistic Box Armour.*?SHRAPNEL/i
    );
    assert.match(resolveInjuryModifierTooltip("Mubarizun", 1), /Mubarizun.*?TOUGH/i);
    assert.match(
      resolveInjuryModifierTooltip("Punishing Millstones (vs Down)", 1),
      /Blessed Millstone|Punishing Millstones/i
    );

    // 3b. Live CombatPreviewContext -> partitionCombatModifiers + buildStep2InjuryModifierChips tooltips
    const state = createBlankMatchState(v1_0Ruleset);
    const janissary = makeUnitProfile({
      id: "is_az",
      code: "AZ",
      name: "Azeb",
      side: "south",
      modelId: "md_azeb",
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      keywords: ["SULTANATE"],
      equipmentIds: ["eq_jezzail", "eq_alchemicalammunition"],
      rangedDice: 1,
    });
    const knight = makeUnitProfile({
      id: "bg_pk",
      code: "PK",
      name: "Plague Knight",
      side: "north",
      modelId: "md_plagueknight",
      factionId: "fc_blackgrail",
      keywords: ["BLACK GRAIL", "TOUGH"],
      equipmentIds: ["eq_reinforcedarmour", "eq_trenchshield"],
      armour: -2,
    });
    state.rosters.south.faction = IRON_SULTANATE_FACTION_IDS.base;
    state.rosters.north.faction = "fc_blackgrail";
    state.rosters.south.profiles = [janissary];
    state.rosters.north.profiles = [knight];
    state.units[janissary.id] = {
      x: 10,
      y: 10,
      z: 3,
      rot: 0,
      markers: {},
      flags: [],
      boundAmmunition: { eq_jezzail: "eq_alchemicalammunition" },
    };
    state.units[knight.id] = { x: 10, y: 20, z: 0, rot: 180, markers: {}, flags: [] };

    const jezzail = extractUnitCombatActions(state, v1_0Ruleset, janissary.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_jezzail")!;
    assert.ok(jezzail?.appliedAmmo?.ammoId === "eq_alchemicalammunition");

    const preview = buildCombatPreviewContext({
      state,
      ruleset: v1_0Ruleset,
      attackerId: janissary.id,
      action: jezzail,
      targetUnitId: knight.id,
    })!;
    assert.ok(preview);

    const partitioned = partitionCombatModifiers(preview);
    assert.ok(partitioned.hitChips.length >= 2);
    assert.ok(partitioned.injuryChips.length >= 1);

    for (const chip of [...partitioned.hitChips, ...partitioned.injuryChips]) {
      assert.ok(
        chip.tooltip && chip.tooltip.trim().length >= 10,
        `Chip "${chip.label}" must carry a descriptive provenance tooltip`
      );
    }
    const alchChip = partitioned.hitChips.find((c) => /Alchemical Ammo/i.test(c.label))!;
    assert.ok(alchChip, "Expected Alchemical Ammo +1D chip");
    assert.match(alchChip.tooltip, /Alchemical Ammo/i);

    const html = renderModifierChipsHtml([
      ...partitioned.hitChips,
      ...partitioned.injuryChips,
    ]);
    assert.ok(html.includes('title="'), "renderModifierChipsHtml must emit title attributes");

    // Step 2 Duck chip tooltip verification
    const synthDefense = {
      ...preview.targetDefense!,
      infernalBombDuckApplied: true,
    };
    const step2Chips = buildStep2InjuryModifierChips({
      action: jezzail,
      defense: synthDefense,
      isCrit: true,
    });
    const duckChip = step2Chips.find((c) => c.label === "Duck (-1 InjD)")!;
    assert.ok(duckChip, "Expected Duck (-1 InjD) chip in Step 2");
    assert.equal(
      duckChip.tooltip,
      'Infernal Bomb — Duck: Target touching >= 0.5" cover terrain between itself and the blast point suffers -1 INJURY DICE'
    );

    // 3c. Bidirectional Gear <-> Action provenance (all 7 required gear items + Special Actions dropdown)
    assert.equal(resolveEquipmentActionGrant("eq_pistonlegs")?.pillLabel, "★ Grind to Dust");
    assert.equal(resolveEquipmentActionGrant("eq_medikit")?.pillLabel, "★ Treat");
    assert.equal(resolveEquipmentActionGrant("eq_alinbiqkit")?.pillLabel, "★ 'Ilm al-Mīzān");
    assert.equal(resolveEquipmentActionGrant("eq_holydieselengine")?.pillLabel, "🔥 Holy Diesel Dash");
    assert.equal(resolveEquipmentActionGrant("eq_tortureinstrument")?.pillLabel, "★ Torture");
    assert.equal(resolveEquipmentActionGrant("eq_shovel")?.pillLabel, "⛏ Cover Start");
    assert.equal(resolveEquipmentActionGrant("eq_martyrdompills")?.pillLabel, "★ Martyrdom Pills");

    const gearHolder = makeUnitProfile({
      id: "tp_gear",
      code: "GH",
      name: "Methodius Anchorite",
      side: "south",
      modelId: "md_anchoriteshrine",
      factionId: "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
      keywords: ["PILGRIM"],
      equipmentIds: [
        "eq_pistonlegs",
        "eq_medikit",
        "eq_alinbiqkit",
        "eq_holydieselengine",
        "eq_tortureinstrument",
        "eq_shovel",
        "eq_martyrdompills",
      ],
    });
    const stGear = createBlankMatchState(v1_0Ruleset);
    stGear.rosters.south.profiles = [gearHolder];
    stGear.units[gearHolder.id] = { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] };

    const spOpts = extractUnitSpecialActions(stGear, v1_0Ruleset, gearHolder.id);
    const grind = spOpts.find((o) => o.actionId === "grind_to_dust")!;
    const treat = spOpts.find((o) => o.actionId === "treat")!;
    const mizan = spOpts.find((o) => o.actionId === "ilm_al_mizan")!;
    const torture = spOpts.find((o) => o.actionId === "torture")!;
    assert.equal(grind?.sourceLabel, "Piston Legs");
    assert.ok(grind.dropdownLabel.includes("via Piston Legs"));
    assert.equal(treat?.sourceLabel, "Medi-kit");
    assert.ok(treat.dropdownLabel.includes("via Medi-kit"));
    assert.equal(mizan?.sourceLabel, "Al-inbīq Kit");
    assert.ok(mizan.dropdownLabel.includes("via Al-inbīq Kit"));
    assert.equal(torture?.sourceLabel, "Torture Instrument");
    assert.ok(torture.dropdownLabel.includes("via Torture Instrument"));

    // Live-DOM Inspector Battlekit cards render accented gear grant pills + CombatPanel renders via <Source> pill
    const harness = createMiniDomHarness();
    try {
      const app = bootstrap();
      app.store.replaceMatchState(stGear);
      app.store.startUnitActivation({
        unitId: gearHolder.id,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      app.store.selectEntity({ kind: "unit", id: gearHolder.id });
      const grantPills = harness.body
        .querySelectorAll("[data-ds-gear-grant]")
        .map((el) => el.getAttribute("data-ds-gear-grant"));
      for (const expected of [
        "★ Grind to Dust",
        "★ Treat",
        "★ 'Ilm al-Mīzān",
        "🔥 Holy Diesel Dash",
        "★ Torture",
        "⛏ Cover Start",
        "★ Martyrdom Pills",
      ]) {
        assert.ok(
          grantPills.includes(expected),
          `Inspector Battlekit header missing grant pill "${expected}" (got: ${grantPills.join(", ")})`
        );
      }

      app.combatPanel.openSpecialActionsForUnit(gearHolder.id, "grind_to_dust");
      const srcPill = harness.body.querySelector("[data-cbt-action-source]")!;
      assert.ok(srcPill, "CombatPanel ★ Actions bar must display via <Source> badge");
      assert.equal(srcPill.textContent.trim(), "via Piston Legs");
    } finally {
      harness.cleanup();
    }
  });

  it("4. enforces 10,000ms hover-pausable / click-to-dismiss toasts including post-roll choice confirmation commits", () => {
    assert.equal(TOAST_RESOLUTION_DURATION_MS, 10_000);
    assert.equal(TOAST_HOVER_RESUME_MIN_MS, 2500);
    assert.equal(getToastDurationMs("warn"), 10_000);
    assert.equal(getToastDurationMs("error"), 10_000);
    assert.equal(
      getToastDurationMs("success", "⚔ [JN] Bolt Action Rifle: Hit 9 [5,4] → Down"),
      10_000
    );
    // Guard #3: non-dice post-roll choice confirmation commits must receive 10,000ms linger
    for (const msg of [
      "Applied Blessed Millstone — Dropped (+2\" Move restored).",
      "Applied Knightly Code — +1 Blessing Marker.",
      "Applied Parasite Host — spawned Thrall.",
      "Applied Viscera Cannon — Self Sacrifice.",
      "★ Ammunition Sacrament: Guided Path granted to [ST].",
      "★ Gift of the Sacrament: Kept marker on [LP].",
      "★ School of Medicine: Removed 2 Blood from [AZ].",
      "★ Treat: Stood up [YM].",
      "★ Arise and be Healed!: Stand Up + Removed 1 Infection.",
    ]) {
      assert.equal(
        isResolutionOutcomeToastMessage(msg),
        true,
        `Expected resolution toast match for: ${msg}`
      );
      assert.equal(getToastDurationMs("success", msg), 10_000);
      assert.equal(getToastDurationMs("info", msg), 10_000);
    }
    // Brief UI toggle remains 3400ms
    assert.equal(getToastDurationMs("info", "🏷 Labels: Tactical"), 3400);

    // Deterministic fake-clock hover-to-pause, unhover-resume (min 2.5s), and click-to-dismiss test
    const harness = createMiniDomHarness();
    try {
      const container = document.createElement("div");
      let nowMs = 0;
      let nextId = 1;
      const timers = new Map<number, { fn: () => void; fireAt: number }>();
      const setTimer = (fn: () => void, ms: number) => {
        const id = nextId++;
        timers.set(id, { fn, fireAt: nowMs + ms });
        return id;
      };
      const clearTimer = (handle: unknown) => {
        timers.delete(handle as number);
      };
      const advanceBy = (deltaMs: number) => {
        nowMs += deltaMs;
        for (const [id, entry] of [...timers.entries()]) {
          if (entry.fireAt <= nowMs) {
            timers.delete(id);
            entry.fn();
          }
        }
      };

      const t1 = mountHoverSafeToast({
        container,
        message: "⚔ [AT] Hit 10 [6,4] → Out of Action",
        tone: "success",
        fadeMs: 240,
        now: () => nowMs,
        setTimer,
        clearTimer,
      });
      assert.equal(t1.durationMs, 10_000);
      assert.equal(t1.element.classList.contains("toast"), true);
      assert.equal(t1.element.classList.contains("toast-item"), true);

      // Advance 9_000ms (only 1_000ms remaining), then hover -> pauses indefinitely!
      advanceBy(9_000);
      assert.equal(t1.isDismissed(), false);
      t1.element.dispatchEvent({ type: "mouseenter" } as unknown as Event);
      assert.equal(t1.isPaused(), true);
      assert.equal(t1.element.classList.contains("is-paused"), true);

      // Hold cursor on toast for 20_000ms -> MUST NOT dismiss while hovered
      advanceBy(20_000);
      assert.equal(t1.isDismissed(), false);
      assert.equal(container.children.length, 1);

      // Unhover -> must resume with at least 2_500ms grace window (even though only 1_000ms remained!)
      t1.element.dispatchEvent({ type: "mouseleave" } as unknown as Event);
      assert.equal(t1.isPaused(), false);
      advanceBy(2_000);
      assert.equal(t1.isDismissed(), false, "Unhovered toast must linger at least 2.5s grace");
      advanceBy(500);
      assert.equal(t1.isDismissed(), true);
      advanceBy(240);
      assert.equal(container.children.length, 0);

      // Click-to-dismiss clears immediately
      const t2 = mountHoverSafeToast({
        container,
        message: "🎲 Dash Roll Failed: 5 [3,2]",
        tone: "error",
        fadeMs: 0,
        now: () => nowMs,
        setTimer,
        clearTimer,
      });
      assert.equal(t2.durationMs, 10_000);
      assert.equal(container.children.length, 1);
      t2.element.dispatchEvent({ type: "click" } as unknown as Event);
      assert.equal(t2.isDismissed(), true);
      assert.equal(container.children.length, 0);
    } finally {
      harness.cleanup();
    }
  });

  it("5. defaults F1 / ? / #tb-legend to 🗺 Zone Overview, enforces flicker-free pointer-events:none + DOM stability, 0 circular imports, and 113/113 tourSteps", () => {
    // 5a. CSS flicker-free invariants
    const bundledCss = readBundledStyles(path.join(REPO_ROOT, "src", "style.css"));
    const inspectCardRule = bundledCss.match(/\.tb-f1-inspect-card\s*\{([^}]*)\}/);
    assert.ok(inspectCardRule, "Missing .tb-f1-inspect-card CSS rule");
    assert.match(
      inspectCardRule[1],
      /pointer-events:\s*none\s*;/,
      ".tb-f1-inspect-card must enforce pointer-events: none to prevent stationary-cursor flicker"
    );
    const stageDimRule = bundledCss.match(/\.tb-f1-stage-dim\s*\{([^}]*)\}/);
    assert.ok(stageDimRule, "Missing .tb-f1-stage-dim CSS rule");
    assert.match(
      stageDimRule[1],
      /pointer-events:\s*none\s*;/,
      ".tb-f1-stage-dim must enforce pointer-events: none"
    );
    const hotspotHoverRule = bundledCss.match(
      /\.tb-f1-hotspot:hover,\s*\.tb-f1-hotspot:focus-visible,\s*\.tb-f1-hotspot\.is-active,\s*\.tb-f1-hotspot\.is-pinned\s*\{([^}]*)\}/
    );
    assert.ok(hotspotHoverRule, "Missing .tb-f1-hotspot hover rule");
    assert.match(
      hotspotHoverRule[1],
      /border-width:\s*1\.5px\s*;/,
      "Hovering .tb-f1-hotspot must keep border-width constant at 1.5px (zero hit-box mutation)"
    );
    assert.match(
      bundledCss,
      /\.toast-item\s*\{[^}]*pointer-events:\s*auto[^}]*cursor:\s*pointer/s,
      ".toast-item must enable pointer-events: auto and cursor: pointer for hover-pause & click-dismiss"
    );
    assert.match(
      bundledCss,
      /\.xcom-mod-pill\s*\{[^}]*cursor:\s*help/s,
      ".xcom-mod-pill must expose cursor: help for hover tooltips"
    );

    // 5b. Live-DOM F1 / ? / #tb-legend default to Zone Overview + zero hotspot DOM re-mount on hover
    const rects = new Map<string, { left: number; top: number; width: number; height: number }>([
      ["#top-bar", { left: 0, top: 0, width: 1536, height: 70 }],
      ["#canvas-stage", { left: 312, top: 70, width: 916, height: 794 }],
      ["#spawner-drawer", { left: 0, top: 70, width: 312, height: 794 }],
      ["#inspector-sidebar", { left: 1228, top: 70, width: 308, height: 794 }],
      ["#tb-referee", { left: 940, top: 5, width: 105, height: 28 }],
      ["#tb-legend", { left: 1040, top: 40, width: 196, height: 26 }],
    ]);
    const harness = createMiniDomHarness({ rectMap: rects });
    try {
      const app = bootstrap();
      // Press F1 -> Zone Overview by default, QuickStartGuideModal stays closed
      harness.winStub.dispatchEvent({
        type: "keydown",
        key: "F1",
        preventDefault: () => {},
        stopPropagation: () => {},
      });
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);

      // Hovering a .tb-f1-hotspot MUST NOT re-mount hotspot DOM nodes
      const hotspotBefore = harness.body.querySelector(
        '[data-f1-control-id="referee"]'
      )!;
      assert.ok(hotspotBefore);
      hotspotBefore.dispatchEvent({ type: "pointerenter" });
      assert.equal(
        harness.body.querySelector("#tb-f1-inspect-card")!.classList.contains("hidden"),
        false
      );
      assert.equal(
        harness.body.querySelector('[data-f1-control-id="referee"]'),
        hotspotBefore,
        "Hovering .tb-f1-hotspot must preserve exact DOM node identity (zero re-mount flicker)"
      );
      hotspotBefore.dispatchEvent({ type: "pointerleave" });
      assert.equal(
        harness.body.querySelector('[data-f1-control-id="referee"]'),
        hotspotBefore
      );

      // Clicking `📖 Guide + ⓘ Controls` opens QuickStartGuideModal cleanly
      harness.body.querySelector("#tb-f1-mode-inspect")!.click();
      assert.equal(app.contextualHelpOverlay.getMode(), "inspect");
      assert.equal(app.quickStartGuideModal.isOpen(), true);

      // Close and verify #tb-legend opens in Zone Overview by default
      harness.body.querySelector("#tb-f1-close")!.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), false);
      harness.body.querySelector("#tb-legend")!.click();
      assert.equal(app.contextualHelpOverlay.isOpen(), true);
      assert.equal(app.contextualHelpOverlay.getMode(), "zones");
      assert.equal(app.quickStartGuideModal.isOpen(), false);
    } finally {
      harness.cleanup();
    }

    // 5c. 113/113 Proving Ground tourSteps across all 7 faction benches
    const benches = listFactionProvingGroundBenches();
    assert.ok(listProvingGroundBenches().length >= benches.length);
    assert.equal(benches.length, 7);
    const totalSteps = benches.reduce((acc, b) => acc + b.tourSteps.length, 0);
    assert.equal(totalSteps, 113, `Expected 113 tourSteps across 7 benches, got ${totalSteps}`);

    // 5d. Zero circular imports across src/rulesets/v1_0/** and src/importers/**
    const scanRoots = [
      path.join(REPO_ROOT, "src", "rulesets", "v1_0"),
      path.join(REPO_ROOT, "src", "importers"),
    ];
    const barrelExclusions = new Set([
      path.resolve(REPO_ROOT, "src", "rulesets", "v1_0", "index.ts"),
    ]);
    const tsFiles: string[] = [];
    const walkTs = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkTs(full);
        else if (
          entry.isFile() &&
          entry.name.endsWith(".ts") &&
          !barrelExclusions.has(path.resolve(full))
        ) {
          tsFiles.push(full);
        }
      }
    };
    for (const r of scanRoots) walkTs(r);

    const fileSet = new Set(tsFiles.map((f) => path.resolve(f)));
    const adj = new Map<string, string[]>();
    for (const f of tsFiles) {
      const src = fs.readFileSync(f, "utf8");
      const edges: string[] = [];
      for (const m of src.matchAll(/(?:import|export)\s+[^"']*?from\s+["'](\.[^"']+)["']/g)) {
        const base = path.resolve(path.dirname(f), m[1]);
        const candidates = [base, `${base}.ts`, path.join(base, "index.ts")];
        const hit = candidates.find((c) => fileSet.has(path.resolve(c)));
        if (hit) edges.push(path.resolve(hit));
      }
      adj.set(path.resolve(f), edges);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string, trail: string[]): void => {
      visiting.add(node);
      for (const next of adj.get(node) ?? []) {
        if (visiting.has(next)) {
          assert.fail(
            `Circular import detected: ${[...trail, node, next]
              .map((p) => path.relative(REPO_ROOT, p))
              .join(" -> ")}`
          );
        }
        if (!visited.has(next)) {
          dfs(next, [...trail, node]);
        }
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const f of fileSet) {
      if (!visited.has(f)) dfs(f, []);
    }

    // 5e. Headless ContextualHelpOverlay defaults cleanly to "zones"
    const headlessF1 = new ContextualHelpOverlay(null);
    assert.equal(headlessF1.getMode(), "zones");

    // Smoke-check blank store purity
    const store = new EngineStore(v1_0Ruleset);
    const st: MatchState = store.getState();
    assert.equal(Object.keys(st.units).length, 0);
  });
});
