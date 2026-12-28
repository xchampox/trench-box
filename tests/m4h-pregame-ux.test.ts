import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  getAwaitingSide,
  initializeScenarioMatch,
} from "../src/engine/matchLoop";
import { EngineStore } from "../src/engine/state";
import {
  CLAIM_NO_MANS_LAND_SCENARIO,
  generateVerifiedBattlefield,
  instantiateStarterWarbandPreset,
  MemoizedAiPreviewCache,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { LeftTacticalDock } from "../src/ui/leftTacticalDock";
import { PreGameSetupPanel } from "../src/ui/preGameSetupPanel";
import { TurnHud } from "../src/ui/turnHud";
import { WarbandImportModal } from "../src/ui/warbandImportModal";

/* ============================================================================
 * Minimal Self-Contained DOM Harness for Milestone 4H UI & Match-Flow Tests
 * ========================================================================== */

class MiniClassList {
  private el: MiniElement;
  private set = new Set<string>();

  constructor(el: MiniElement) {
    this.el = el;
  }

  _syncFrom(raw: string): void {
    this.set = new Set(String(raw || "").trim().split(/\s+/).filter(Boolean));
  }

  private _syncTo(): void {
    this.el._className = [...this.set].join(" ");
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
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        this._syncTo();
        return false;
      }
      this.set.add(token);
      this._syncTo();
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    this._syncTo();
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

function parseAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re =
    /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}

function parseHtmlInto(parent: MiniElement, html: string): void {
  parent.children = [];
  const stack: MiniElement[] = [parent];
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
      const el = new MiniElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "id") el.id = v;
        else if (k === "class") el.className = v;
        else if (k === "value") el.value = v;
        else if (k === "checked") el.checked = true;
        else if (k === "selected") {
          el.selected = true;
          el.setAttribute(k, v);
        } else if (k === "disabled") {
          el.disabled = true;
          el.setAttribute(k, v);
        } else el.setAttribute(k, v);
      }
      const curParent = stack[stack.length - 1];
      curParent.appendChild(el);
      if (tag === "option" && el.selected && curParent.tagName === "SELECT") {
        curParent.value = el.value;
      }
      if (!selfClosing) stack.push(el);
    } else if (m[5]) {
      stack[stack.length - 1]._text += m[5]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"');
    }
  }
}

function matchesSelector(el: MiniElement, selector: string): boolean {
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
      if (attrVal !== undefined && el._attrs[attrName] !== attrVal) return false;
    }
  }
  return true;
}

class MiniElement {
  tagName: string;
  id = "";
  _className = "";
  classList: MiniClassList;
  _attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: MiniElement[] = [];
  parentElement: MiniElement | null = null;
  _text = "";
  _innerHTML = "";
  value = "";
  checked = false;
  selected = false;
  disabled = false;
  width = 300;
  height = 150;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MiniClassList(this);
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

  appendChild(child: MiniElement): MiniElement {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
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
      ev.target = this;
    }
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) {
      fn(ev);
    }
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

  setCheckedAndEmitChange(nextChecked: boolean): void {
    this.checked = nextChecked;
    this.dispatchEvent({ type: "change" });
  }

  setValueAndEmitChange(nextValue: string): void {
    this.value = nextValue;
    this.dispatchEvent({ type: "change" });
  }

  focus(): void {}
  select(): void {}

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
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
      right: 600,
      bottom: 400,
      width: 600,
      height: 400,
      x: 0,
      y: 0,
    };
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

  querySelectorAll<T = MiniElement>(selector: string): T[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (const ch of node.children) {
        if (matchesSelector(ch, selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out as unknown as T[];
  }

  querySelector<T = MiniElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }
}

function withMiniDom(fn: (root: MiniElement) => void): void {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevResizeObserver = (globalThis as Record<string, unknown>).ResizeObserver;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  const root = new MiniElement("div");

  class StubResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  (globalThis as Record<string, unknown>).Element = MiniElement;
  (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
  (globalThis as Record<string, unknown>).ResizeObserver = StubResizeObserver;
  (globalThis as Record<string, unknown>).document = {
    body: root,
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    setTimeout: (cb: () => void) => {
      cb();
      return 0;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 0;
    },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ position: "static" }),
  };

  try {
    fn(root);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).ResizeObserver = prevResizeObserver;
    (globalThis as Record<string, unknown>).Element = prevElement;
    (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
  }
}

function buildDuplicateWretchedWarbandJson(): string {
  return JSON.stringify({
    "warband-id": 904001,
    "warband-name": "Wretched Pack",
    "ducat-rating": 63,
    "glory-rating": 0,
    models: [
      {
        "model-id": "md_wretched",
        "model-name": "Wretched",
        name: "Wretched",
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
        cost: { ducats: 21, glory: 0 },
        equipment: [{ "equipment-id": "eq_knife", "equipment-name": "Knife" }],
      },
      {
        "model-id": "md_wretched",
        "model-name": "Wretched",
        name: "Wretched",
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
        cost: { ducats: 21, glory: 0 },
        equipment: [{ "equipment-id": "eq_knife", "equipment-name": "Knife" }],
      },
      {
        "model-id": "md_wretched",
        "model-name": "Wretched",
        name: "Wretched",
        "stat-move": '6"/Infantry',
        "stat-melee": "-1",
        "stat-ranged": "-1",
        "stat-armour": "0",
        cost: { ducats: 21, glory: 0 },
        equipment: [{ "equipment-id": "eq_knife", "equipment-name": "Knife" }],
      },
    ],
  });
}

describe("Milestone 4H — Pre-Game UX & Visual Polish", () => {
  it("1. applies global thin dark scrollbars & amber BENCH styling, keeps chip order stable on click, and keeps duplicate generic unit codes unique (WR1, WR2, WR3)", () => {
    const styleEntryPath = path.resolve(
      import.meta.dirname,
      "..",
      "src",
      "style.css"
    );
    const css = fs
      .readFileSync(styleEntryPath, "utf8")
      .replace(/@import\s+"([^"]+)";/g, (_m, rel: string) =>
        fs.readFileSync(path.resolve(path.dirname(styleEntryPath), rel), "utf8")
      );

    // Global thin dark scrollbar rules covering #app, modals, and roster/chip scrollboxes
    assert.match(css, /color-scheme:\s*dark/);
    assert.match(
      css,
      /#app,\s*#app \*[\s\S]*?\.pgs-scroll-body[\s\S]*?\.wbi-modal-dialog[\s\S]*?\.wbi-models-list[\s\S]*?\.msm-roster-chips[\s\S]*?\.pgs-roster-chips[\s\S]*?\.wbi-roster-chips[\s\S]*?scrollbar-width:\s*thin;/
    );
    assert.match(css, /#app::-webkit-scrollbar[\s\S]*?width:\s*6px;/);
    assert.match(css, /#app \*::-webkit-scrollbar-thumb[\s\S]*?background:/);

    // Distinct amber/copper dashed border + strikethrough on BENCH chips and rows
    assert.match(
      css,
      /\.roster-unit-chip\.is-bench\s*\{[\s\S]*?border:\s*1px dashed rgba\(217,\s*119,\s*6,/
    );
    assert.match(
      css,
      /\.roster-unit-chip\.is-bench \.ruc-label\s*\{[\s\S]*?text-decoration:\s*line-through;/
    );
    assert.match(
      css,
      /\.wbi-model-row\.unchecked\s*\{[\s\S]*?border:\s*1px dashed rgba\(217,\s*119,\s*6,/
    );
    assert.match(
      css,
      /\.wbi-model-row\.unchecked \.wbi-model-name\s*\{[\s\S]*?text-decoration:\s*line-through;/
    );

    withMiniDom((root) => {
      const store = new EngineStore(v1_0Ruleset);
      const wbiMount = new MiniElement("div");
      root.appendChild(wbiMount);

      const wbiModal = new WarbandImportModal(
        wbiMount as unknown as HTMLElement,
        store,
        { onToast: () => {} }
      );
      wbiModal.openWithJsonText(buildDuplicateWretchedWarbandJson());

      const codeInputs = wbiMount.querySelectorAll<MiniElement>("[data-wbi-code]");
      assert.deepEqual(
        codeInputs.map((el) => el.value),
        ["WR1", "WR2", "WR3"],
        "Duplicate generic Wretched units must have unique preview codes WR1, WR2, WR3"
      );

      const chipsBefore = wbiMount.querySelectorAll<MiniElement>(
        "[data-wbi-unit-chip]"
      );
      assert.deepEqual(
        chipsBefore.map((c) => c.dataset.wbiUnitChip),
        ["0", "1", "2"]
      );
      assert.deepEqual(
        chipsBefore.map((c) => c.querySelector(".ruc-code")?.textContent.trim()),
        ["WR1", "WR2", "WR3"]
      );

      // Click first chip -> toggles to BENCH in-place WITHOUT re-sorting chips
      chipsBefore[0].click();
      const chipsAfter = wbiMount.querySelectorAll<MiniElement>(
        "[data-wbi-unit-chip]"
      );
      assert.deepEqual(
        chipsAfter.map((c) => c.dataset.wbiUnitChip),
        ["0", "1", "2"],
        "WarbandImportModal chips must stay in stable roster order on click"
      );
      assert.equal(chipsAfter[0].classList.contains("is-bench"), true);
      assert.equal(chipsAfter[1].classList.contains("is-active"), true);

      // Verify PreGameSetupPanel chips also stay in stable roster order on click
      const pgsMount = new MiniElement("div");
      root.appendChild(pgsMount);
      const pgs = new PreGameSetupPanel(
        pgsMount as unknown as HTMLElement,
        store,
        { onToast: () => {}, onFitBoard: () => {} }
      );
      pgs.open("scenario_match");
      pgs.loadCustomWarbandJson("south", buildDuplicateWretchedWarbandJson());

      const pgsChipsBefore = pgsMount.querySelectorAll<MiniElement>(
        '[data-pgs-roster-strip="south"] [data-pgs-unit-chip]'
      );
      const beforeOrder = pgsChipsBefore.map((c) => c.dataset.pgsUnitChip);
      assert.deepEqual(beforeOrder, ["south:0", "south:1", "south:2"]);
      assert.deepEqual(
        pgsChipsBefore.map((c) => c.querySelector(".ruc-code")?.textContent.trim()),
        ["WR1", "WR2", "WR3"]
      );

      pgsChipsBefore[0].click();
      const pgsChipsAfter = pgsMount.querySelectorAll<MiniElement>(
        '[data-pgs-roster-strip="south"] [data-pgs-unit-chip]'
      );
      assert.deepEqual(
        pgsChipsAfter.map((c) => c.dataset.pgsUnitChip),
        beforeOrder,
        "PreGameSetupPanel chips must stay in stable roster order on click"
      );
      assert.equal(pgsChipsAfter[0].classList.contains("is-bench"), true);
      assert.equal(pgsChipsAfter[1].classList.contains("is-active"), true);
    });
  });

  it("2. opens PreGameSetupPanel directly in Terrain Review inside LeftTacticalDock, auto-focuses Tactical HUD, and renders pinned Spawner return banner", () => {
    withMiniDom((root) => {
      const store = new EngineStore(v1_0Ruleset);
      const dockHost = new MiniElement("aside");
      dockHost.id = "spawner-drawer";
      dockHost.className = "side-drawer";
      root.appendChild(dockHost);

      const leftDock = new LeftTacticalDock(
        dockHost as unknown as HTMLElement,
        store,
        { onLayoutResize: () => {} }
      );
      new TurnHud(leftDock.getTurnSlotEl(), store, {
        docked: true,
        hideDuringTerrainReview: true,
        onToast: () => {},
        onOpenMatchSetup: () => {},
        onPanToUnit: () => {},
        onFitBoard: () => {},
      });
      store.subscribe(() => leftDock.syncModeFromStore());

      const setupPanel = new PreGameSetupPanel(
        leftDock.getSetupSlotEl(),
        store,
        {
          onToast: () => {},
          onFitBoard: () => {},
          onOpenSpawner: () => leftDock.setManualTab("spawner"),
        }
      );

      // Blank Sandbox invariant before launch
      assert.equal(store.getState().matchConfig ?? null, null);
      assert.equal(leftDock.getActiveMode(), "spawner");

      // Open Scenario Match -> enters terrain_review directly with LeftTacticalDock on Tactical HUD
      setupPanel.open("scenario_match");
      assert.equal(store.getState().scenarioState?.phase, "terrain_review");
      assert.equal(leftDock.getActiveMode(), "tactical");
      assert.equal(leftDock.isTacticalHudVisible(), true);
      assert.ok(
        dockHost.querySelector("#pgs-lock-terrain"),
        "Lock Terrain & Roll Off DZs button must be immediately visible in Tactical HUD"
      );

      // Secondary Open Spawner button inside PreGameSetupPanel switches to Spawner + shows pinned banner
      const openSpawnerBtn = dockHost.querySelector<MiniElement>("#pgs-open-spawner");
      assert.ok(openSpawnerBtn, "Expected #pgs-open-spawner button in Pre-Game Setup workspace");
      openSpawnerBtn.click();

      assert.equal(leftDock.getActiveMode(), "spawner");
      const banner = dockHost.querySelector<MiniElement>("#left-dock-spawner-banner");
      assert.ok(banner && !banner.classList.contains("hidden"));
      assert.match(banner.textContent, /Match Terrain Review Active/);
      assert.ok(banner.querySelector("#left-spawner-back-hud"));
      assert.ok(banner.querySelector("#left-spawner-lock-terrain"));

      // Clicking Back to Tactical HUD returns cleanly and hides banner
      banner.querySelector<MiniElement>("#left-spawner-back-hud")!.click();
      assert.equal(leftDock.getActiveMode(), "tactical");
      assert.equal(banner.classList.contains("hidden"), true);

      // Switch back to Spawner and click Lock Terrain directly from the pinned banner -> enters deployment_rolloff & auto-switches back to Tactical HUD
      dockHost.querySelector<MiniElement>("#left-tab-spawner")!.click();
      assert.equal(leftDock.getActiveMode(), "spawner");
      dockHost.querySelector<MiniElement>("#left-spawner-lock-terrain")!.click();

      assert.equal(store.getState().scenarioState?.phase, "deployment_rolloff");
      assert.equal(leftDock.getActiveMode(), "tactical");
      assert.equal(leftDock.isTacticalHudVisible(), true);

      // Switching to Spawner during dz_rolloff shows return banner too
      dockHost.querySelector<MiniElement>("#left-tab-spawner")!.click();
      assert.equal(leftDock.getActiveMode(), "spawner");
      assert.equal(banner.classList.contains("hidden"), false);
      assert.match(banner.textContent, /Match DZ Roll-Off Active/);

      // Clear Table returns to Blank Sandbox (spawner mode, tabs & banner hidden)
      store.clearTable();
      assert.equal(store.getState().matchConfig ?? null, null);
      assert.equal(leftDock.getActiveMode(), "spawner");
      assert.equal(
        dockHost.querySelector<MiniElement>("#left-dock-tabs")!.classList.contains("hidden"),
        true
      );
      assert.equal(banner.classList.contains("hidden"), true);

      // Headless initializeScenarioMatch backward compatibility (omitting startInTerrainReview still goes directly to deployment_rolloff)
      const gen = generateVerifiedBattlefield({
        board: { width: 36, height: 36 },
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 202,
        anchorClaimNoMansLandObjectives: true,
        ruleset: v1_0Ruleset,
      });
      const southPreset = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        "new_antioch_800",
        "south"
      );
      const northPreset = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        "court_pride_800",
        "north"
      );
      store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
          board: gen.board,
          matchConfig: {
            scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
            scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
            seed: gen.seed,
            archetype: gen.archetype,
            symmetry: gen.symmetry,
          },
          terrain: gen.terrain,
          deploymentZones: gen.deploymentZones,
          scenarioMarkers: gen.scenarioMarkers,
          southRoster: southPreset,
          northRoster: northPreset,
        });
      });
      assert.equal(
        store.getState().scenarioState?.phase,
        "deployment_rolloff",
        "Headless initializeScenarioMatch default must remain backward-compatible"
      );
    });
  });

  it("3. wires unified Symmetry dropdown to live asymmetric map generation, preserves it on Reroll Seed, and preserves manual terrain edits", () => {
    withMiniDom((root) => {
      const store = new EngineStore(v1_0Ruleset);
      const setupHost = new MiniElement("div");
      root.appendChild(setupHost);

      const setupPanel = new PreGameSetupPanel(
        setupHost as unknown as HTMLElement,
        store,
        { onToast: () => {}, onFitBoard: () => {} }
      );

      // A) Open in terrain_review & switch to Asymmetric -> regenerates immediately in asymmetric
      setupPanel.open("scenario_match");
      assert.equal(store.getState().scenarioState?.phase, "terrain_review");
      const symTerrainSig0 = JSON.stringify(
        store.getState().terrain.map((t) => t.points)
      );
      setupHost
        .querySelector<MiniElement>("#pgs-symmetry")!
        .setValueAndEmitChange("asymmetric");

      assert.equal(store.getState().matchConfig?.symmetry, "asymmetric");
      const asymTerrainSig = JSON.stringify(
        store.getState().terrain.map((t) => t.points)
      );
      assert.notEqual(
        asymTerrainSig,
        symTerrainSig0,
        "Switching Symmetry to Asymmetric must visibly regenerate battlefield"
      );
      assert.ok(
        setupHost.querySelector("#pgs-ter-builder"),
        "Asymmetric layout must reveal Builder selector for p. 32 non-builder DZ choice"
      );

      // Switch back to rotational_180 -> regenerates immediately in 180° rotational symmetry
      setupHost
        .querySelector<MiniElement>("#pgs-symmetry")!
        .setValueAndEmitChange("rotational_180");
      assert.equal(store.getState().matchConfig?.symmetry, "rotational_180");
      const symTerrainSig = JSON.stringify(
        store.getState().terrain.map((t) => t.points)
      );
      assert.notEqual(
        symTerrainSig,
        asymTerrainSig,
        "Switching Symmetry back to 180° Rotational must visibly regenerate battlefield"
      );

      // Switch back to Asymmetric and click Reroll -> preserves asymmetric mode with fresh seed
      setupHost
        .querySelector<MiniElement>("#pgs-symmetry")!
        .setValueAndEmitChange("asymmetric");
      const seedBeforeReroll = store.getState().matchConfig!.seed;
      setupHost.querySelector<MiniElement>("#pgs-reroll-seed")!.click();
      assert.equal(store.getState().matchConfig?.symmetry, "asymmetric");
      assert.notEqual(store.getState().matchConfig?.seed, seedBeforeReroll);

      // Switch back to symmetric (unedited) -> then manually drag a non-locked terrain piece
      setupHost
        .querySelector<MiniElement>("#pgs-symmetry")!
        .setValueAndEmitChange("rotational_180");
      assert.equal(store.getState().matchConfig?.symmetry, "rotational_180");

      const editablePiece = store.getState().terrain.find((t) => !t.locked);
      assert.ok(editablePiece, "Expected at least one unlocked terrain piece in terrain_review");
      const origX = editablePiece.points[0].x;
      store.moveTerrain(editablePiece.id, 1.5, 0.5, { commit: true });

      const movedPiece = store
        .getState()
        .terrain.find((t) => t.id === editablePiece.id)!;
      assert.ok(
        Math.abs(movedPiece.points[0].x - (origX + 1.5)) < 1e-2,
        "Manual terrain drag must NOT be wiped when Symmetry auto-syncs to Asymmetric"
      );
      assert.equal(
        store.getState().matchConfig?.symmetry,
        "asymmetric",
        "Manual terrain drag must auto-sync Symmetry to asymmetric for p. 32 DZ choice"
      );
      assert.equal(
        store.getState().matchConfig?.terrainEditedManually,
        true
      );
      assert.ok(
        setupHost.querySelector("[data-pgs-asym-notice]")?.textContent.includes("Asymmetric Edit"),
        "Manual terrain drag must display Asymmetric Edit indicator in Left Dock"
      );

      // Clicking Reroll Seed after manual edit keeps asymmetric mode and resets manual-edit tracking
      setupHost.querySelector<MiniElement>("#pgs-reroll-seed")!.click();
      assert.equal(store.getState().matchConfig?.symmetry, "asymmetric");
      assert.equal(store.getState().matchConfig?.terrainEditedManually, false);

      // Switching back to 180° Rotational regenerates cleanly
      const postRerollSig = JSON.stringify(
        store.getState().terrain.map((t) => t.points)
      );
      setupHost
        .querySelector<MiniElement>("#pgs-symmetry")!
        .setValueAndEmitChange("rotational_180");
      assert.equal(store.getState().matchConfig?.symmetry, "rotational_180");
      assert.notEqual(
        JSON.stringify(store.getState().terrain.map((t) => t.points)),
        postRerollSig
      );
    });
  });

  it("4. decouples Swap North ⇄ South DZs from starting Deployment and prevents Bot auto-loops during dz_rolloff", () => {
    withMiniDom((root) => {
      const store = new EngineStore(v1_0Ruleset);
      const hudHost = new MiniElement("div");
      const setupHost = new MiniElement("div");
      root.appendChild(hudHost);
      root.appendChild(setupHost);

      new TurnHud(hudHost as unknown as HTMLElement, store, {
        docked: true,
        hideDuringTerrainReview: true,
        onToast: () => {},
        onOpenMatchSetup: () => {},
        onPanToUnit: () => {},
        onFitBoard: () => {},
      });
      const setupPanel = new PreGameSetupPanel(
        setupHost as unknown as HTMLElement,
        store,
        { onToast: () => {}, onFitBoard: () => {} }
      );

      // Default PreGameSetupPanel controllers: South = human (New Antioch), North = ai (Court)
      setupPanel.open("scenario_match");
      setupHost.querySelector<MiniElement>("#pgs-lock-terrain")!.click();

      assert.equal(store.getState().scenarioState?.phase, "deployment_rolloff");

      // Force chooser to Human (south) to verify Human DZ swap doesn't hand control to AI
      store.applyMatchStateMutation((draft) => {
        if (draft.scenarioState?.dzRollOff) {
          draft.scenarioState.dzRollOff.southRoll = 6;
          draft.scenarioState.dzRollOff.northRoll = 2;
          draft.scenarioState.dzRollOff.chooserSide = "south";
        }
      });

      const southName0 = store.getState().rosters.south.name;
      const northName0 = store.getState().rosters.north.name;
      assert.equal(store.getState().matchConfig?.controllers?.south, "human");
      assert.equal(store.getState().matchConfig?.controllers?.north, "ai");

      const swapBtn = hudHost.querySelector<MiniElement>("#thud-dz-swap");
      const confirmBtn = hudHost.querySelector<MiniElement>("#thud-dz-confirm");
      assert.ok(swapBtn && confirmBtn, "Expected Swap and Confirm DZ buttons");
      assert.match(swapBtn.textContent, /Swap North ⇄ South DZs/);
      assert.match(confirmBtn.textContent, /Confirm DZs & Start Deployment/);

      const aiCache = new MemoizedAiPreviewCache();
      assert.equal(aiCache.getPreview(store), null);

      // Click Swap -> flips warbands, profile sides, controllers, and chooserSide while STAYING in deployment_rolloff
      swapBtn.click();
      const afterSwap1 = store.getState();
      assert.equal(
        afterSwap1.scenarioState?.phase,
        "deployment_rolloff",
        "Clicking Swap must keep match in deployment_rolloff"
      );
      assert.equal(afterSwap1.scenarioState?.dzRollOff?.resolved, false);
      assert.equal(afterSwap1.rosters.south.name, northName0);
      assert.equal(afterSwap1.rosters.north.name, southName0);
      assert.equal(afterSwap1.matchConfig?.controllers?.south, "ai");
      assert.equal(afterSwap1.matchConfig?.controllers?.north, "human");
      assert.equal(afterSwap1.scenarioState?.dzRollOff?.chooserSide, "north");
      assert.equal(
        afterSwap1.rosters.south.profiles.every((p) => p.side === "south"),
        true
      );
      assert.equal(
        afterSwap1.rosters.north.profiles.every((p) => p.side === "north"),
        true
      );
      assert.equal(
        getAwaitingSide(afterSwap1, v1_0Ruleset),
        "north",
        "Awaiting side must follow the Human chooser to North DZ"
      );
      assert.equal(
        aiCache.getPreview(store),
        null,
        "Sparring Bot must NOT activate when Human swaps to North DZ"
      );

      // Also verify that if AI holds the DZ roll-off choice, Bot confirms (never loops on swap)
      store.applyMatchStateMutation((draft) => {
        if (draft.scenarioState?.dzRollOff) {
          draft.scenarioState.dzRollOff.chooserSide = "south"; // AI side
        }
      });
      const aiPreview = aiCache.getPreview(store);
      assert.ok(aiPreview);
      assert.equal(
        aiPreview.decision.packet.type,
        "resolve_dz_choice",
        "AI Bot must emit resolve_dz_choice (never swap_dz_sides)"
      );
      // Restore Human chooser before confirming via UI button
      store.applyMatchStateMutation((draft) => {
        if (draft.scenarioState?.dzRollOff) {
          draft.scenarioState.dzRollOff.chooserSide = "north";
        }
      });

      // Click Confirm DZs & Start Deployment -> locks in current (swapped) DZs and enters deployment
      hudHost.querySelector<MiniElement>("#thud-dz-confirm")!.click();
      const afterConfirm = store.getState();
      assert.equal(afterConfirm.scenarioState?.phase, "deployment");
      assert.equal(afterConfirm.scenarioState?.dzRollOff?.resolved, true);
      assert.equal(afterConfirm.rosters.south.name, northName0);
      assert.equal(afterConfirm.rosters.north.name, southName0);
    });
  });
});
