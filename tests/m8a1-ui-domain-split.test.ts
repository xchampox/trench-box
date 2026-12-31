import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { EngineStore, createBlankMatchState } from "../src/engine/state";
import type { TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  extractUnitCombatActions,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  BLAST_GROUND_INNER_CORE_SNAP_RATIO,
  CombatPanel,
  computeDarkStepperBoundsState,
  findInnerCoreBlastSnapTargetUnitId,
  shouldDefaultGroundTargetMode,
  stepDarkStepperValue,
} from "../src/ui/combatPanel";
import {
  BLAST_GROUND_INNER_CORE_SNAP_RATIO as TYPES_SNAP_RATIO,
  computeDarkStepperBoundsState as typesComputeStepper,
  findInnerCoreBlastSnapTargetUnitId as typesFindSnap,
  shouldDefaultGroundTargetMode as typesShouldDefaultGround,
  stepDarkStepperValue as typesStepDark,
} from "../src/ui/combatPanel/types";
import {
  RightSidebar,
  clearAllToasts,
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
  formatRollLogModeLabel,
  getRollLogModeBadgeClass,
  getToastDurationMs,
  mountHoverSafeToast,
  resolveUnitInheritedWarbandRules,
} from "../src/ui/rightSidebar";
import {
  resolveUnitInheritedWarbandRules as subResolveInherited,
} from "../src/ui/rightSidebar/playModeDatasheet";
import {
  formatCompactActionRollSummary as subFormatAction,
  formatCompactInjuryRollSummary as subFormatInjury,
  formatRollLogModeLabel as subFormatRollMode,
  getRollLogModeBadgeClass as subGetRollModeClass,
} from "../src/ui/rightSidebar/types";
import {
  clearAllToasts as tmClearAll,
  getToastDurationMs as tmGetDuration,
  mountHoverSafeToast as tmMountToast,
} from "../src/ui/toastManager";

const REPO_ROOT = process.cwd();

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function resolveRelativeTarget(fromFile: string, raw: string): string | null {
  const baseDir = path.dirname(fromFile);
  const candidates = [
    path.resolve(baseDir, raw),
    path.resolve(baseDir, `${raw}.ts`),
    path.resolve(baseDir, raw, "index.ts"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return path.normalize(c);
    }
  }
  return null;
}

function extractRelativeImports(
  filePath: string,
  opts: { includeTypeOnly: boolean }
): string[] {
  const src = fs.readFileSync(filePath, "utf8");
  const targets: string[] = [];
  const re = opts.includeTypeOnly
    ? /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g
    : /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const resolved = resolveRelativeTarget(filePath, m[1]);
    if (resolved) targets.push(resolved);
  }
  return targets;
}

function findCycles(
  files: string[],
  includeTypeOnly: boolean,
  excludeNodes: Set<string> = new Set()
): string[] {
  const fileSet = new Set(
    files.map((f) => path.normalize(f)).filter((f) => !excludeNodes.has(f))
  );
  const adj = new Map<string, string[]>();
  for (const f of fileSet) {
    adj.set(
      f,
      extractRelativeImports(f, { includeTypeOnly }).filter((t) =>
        fileSet.has(t)
      )
    );
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cycles: string[] = [];

  function dfs(node: string, stack: string[]): void {
    visiting.add(node);
    for (const next of adj.get(node) ?? []) {
      if (visiting.has(next)) {
        const idx = stack.indexOf(next);
        cycles.push(
          [...stack.slice(idx), next]
            .map((p) => path.relative(REPO_ROOT, p))
            .join(" -> ")
        );
      } else if (!visited.has(next)) {
        dfs(next, [...stack, next]);
      }
    }
    visiting.delete(node);
    visited.add(node);
  }

  for (const f of fileSet) {
    if (!visited.has(f)) dfs(f, [f]);
  }
  return cycles;
}

/* ============================================================================
 * Minimal Headless DOM Shim for CombatPanel & RightSidebar Smoke Tests
 * ========================================================================== */

class SmokeClassList {
  private el: SmokeEl;
  private set = new Set<string>();
  constructor(el: SmokeEl) {
    this.el = el;
  }
  sync(raw: string): void {
    this.set = new Set(raw.split(/\s+/).filter(Boolean));
  }
  private flush(): void {
    this.el._className = [...this.set].join(" ");
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n);
    this.flush();
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n);
    this.flush();
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(name) : Boolean(force);
    if (next) this.set.add(name);
    else this.set.delete(name);
    this.flush();
    return next;
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
}

class SmokeEl {
  tagName: string;
  id = "";
  _className = "";
  classList: SmokeClassList;
  textContent = "";
  value = "";
  checked = false;
  disabled = false;
  scrollTop = 0;
  offsetWidth = 320;
  style: Record<string, string> & { setProperty: (k: string, v: string) => void };
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: SmokeEl[] = [];
  parentElement: SmokeEl | null = null;
  listeners = new Map<string, Array<(e: unknown) => void>>();
  private _innerHTML = "";
  private stubCache = new Map<string, SmokeEl>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new SmokeClassList(this);
    const styleObj: Record<string, unknown> = {
      setProperty: (k: string, v: string) => {
        styleObj[k] = v;
      },
    };
    this.style = styleObj as SmokeEl["style"];
  }

  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = val;
    this.classList.sync(val);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(val: string) {
    this._innerHTML = val;
    this.stubCache.clear();
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === "id") this.id = v;
    if (k === "class") this.className = v;
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  appendChild(child: SmokeEl): SmokeEl {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(
      (c) => c !== this
    );
    this.parentElement = null;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatchEvent(ev: { type: string }): void {
    const arr = this.listeners.get(ev.type) ?? [];
    for (const fn of arr) fn({ ...ev, target: this });
  }
  click(): void {
    this.dispatchEvent({ type: "click" });
  }
  scrollIntoView(): void {}
  blur(): void {}
  closest(): SmokeEl | null {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700 };
  }
  querySelector(selector: string): SmokeEl | null {
    // Check direct child elements first (e.g. panelEl / hudLogEl appended to container)
    for (const ch of this.children) {
      if (selector.startsWith("#") && ch.id === selector.slice(1)) return ch;
    }
    // Check if an element with that id exists inside innerHTML
    if (selector.startsWith("#")) {
      const id = selector.slice(1);
      if (!this._innerHTML.includes(`id="${id}"`)) return null;
      let cached = this.stubCache.get(selector);
      if (!cached) {
        cached = new SmokeEl("div");
        cached.id = id;
        cached.setAttribute("id", id);
        this.stubCache.set(selector, cached);
      }
      return cached;
    }
    if (selector.startsWith(".")) {
      const cls = selector.slice(1);
      if (this._innerHTML && !this._innerHTML.includes(cls)) return null;
      let cached = this.stubCache.get(selector);
      if (!cached) {
        cached = new SmokeEl("div");
        cached.className = cls;
        this.stubCache.set(selector, cached);
      }
      return cached;
    }
    return null;
  }
  querySelectorAll(): SmokeEl[] {
    return [];
  }
}

function installMinimalDom(): () => void {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevEvent = (globalThis as Record<string, unknown>).Event;
  const doc = {
    activeElement: null,
    createElement: (tag: string) => new SmokeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
  };
  class MiniEvent {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  }
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  if (typeof prevEvent === "undefined") {
    (globalThis as Record<string, unknown>).Event = MiniEvent;
  }
  return () => {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevEvent === undefined) delete (globalThis as Record<string, unknown>).Event;
    else (globalThis as Record<string, unknown>).Event = prevEvent;
  };
}

function makeTestUnit(
  id: string,
  code: string,
  name: string,
  side: "south" | "north",
  overrides?: Partial<UnitProfile>
): UnitProfile {
  return {
    id,
    code,
    name,
    side,
    base: { kind: "round", mm: 32 },
    move: 6,
    fly: false,
    silhouetteHeight: 1.5,
    keywords: [],
    auras: [],
    stats: { rangedDice: 1, meleeDice: 0, armour: 0 },
    loadout: {
      equipment: [
        { id: "eq_boltactionrifle", name: "Bolt-Action Rifle" },
        { id: "eq_trenchknife", name: "Trench Knife" },
      ],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...overrides,
  };
}

describe("Milestone M8A.1 — Mechanical UI Domain Split (combatPanel & rightSidebar)", () => {
  it("1. enforces acyclic combatPanel/* and rightSidebar/* seams, 0 circular imports across src/**, and intact barrel exports", () => {
    const combatPanelDir = path.join(REPO_ROOT, "src", "ui", "combatPanel");
    const rightSidebarDir = path.join(REPO_ROOT, "src", "ui", "rightSidebar");

    const combatPanelSubFiles = collectTsFiles(combatPanelDir);
    const rightSidebarSubFiles = collectTsFiles(rightSidebarDir);

    assert.ok(
      combatPanelSubFiles.length >= 4,
      `Expected >=4 sub-modules under src/ui/combatPanel/, found ${combatPanelSubFiles.length}`
    );
    assert.ok(
      rightSidebarSubFiles.length >= 3,
      `Expected >=3 sub-modules under src/ui/rightSidebar/, found ${rightSidebarSubFiles.length}`
    );

    // No upward imports back to ../combatPanel or ../rightSidebar
    for (const file of combatPanelSubFiles) {
      const src = fs.readFileSync(file, "utf8");
      assert.equal(
        /from\s+["']\.\.\/combatPanel(?:\.ts)?["']/.test(src),
        false,
        `${path.relative(REPO_ROOT, file)} must NEVER import upward from ../combatPanel`
      );
    }
    for (const file of rightSidebarSubFiles) {
      const src = fs.readFileSync(file, "utf8");
      assert.equal(
        /from\s+["']\.\.\/rightSidebar(?:\.ts)?["']/.test(src),
        false,
        `${path.relative(REPO_ROOT, file)} must NEVER import upward from ../rightSidebar`
      );
    }

    // 0 circular imports (including type-only) inside each UI domain folder
    assert.deepEqual(
      findCycles(combatPanelSubFiles, true),
      [],
      "src/ui/combatPanel/** must have 0 circular imports"
    );
    assert.deepEqual(
      findCycles(rightSidebarSubFiles, true),
      [],
      "src/ui/rightSidebar/** must have 0 circular imports"
    );

    // 0 circular value imports across src/** (excluding top-level rulesets/v1_0/index.ts barrel)
    const allSrcFiles = collectTsFiles(path.join(REPO_ROOT, "src"));
    const rulesetBarrel = path.normalize(
      path.join(REPO_ROOT, "src", "rulesets", "v1_0", "index.ts")
    );
    const srcCycles = findCycles(allSrcFiles, false, new Set([rulesetBarrel]));
    assert.deepEqual(
      srcCycles,
      [],
      `Expected 0 circular value imports across src/**, found: ${srcCycles.join("; ")}`
    );

    // Zero user-facing "AI" string literals in split UI files
    const splitUiFiles = [
      path.join(REPO_ROOT, "src", "ui", "combatPanel.ts"),
      path.join(REPO_ROOT, "src", "ui", "rightSidebar.ts"),
      ...combatPanelSubFiles,
      ...rightSidebarSubFiles,
    ];
    for (const file of splitUiFiles) {
      const stripped = fs
        .readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      const badLabel = stripped.match(/["'`][^"'`\n]*\bAI\b[^"'`\n]*["'`]/);
      assert.equal(
        badLabel,
        null,
        `${path.relative(REPO_ROOT, file)} contains forbidden user-facing "AI" label: ${badLabel?.[0]}`
      );
    }

    // Public barrel re-export identities remain intact
    assert.equal(BLAST_GROUND_INNER_CORE_SNAP_RATIO, TYPES_SNAP_RATIO);
    assert.equal(computeDarkStepperBoundsState, typesComputeStepper);
    assert.equal(stepDarkStepperValue, typesStepDark);
    assert.equal(shouldDefaultGroundTargetMode, typesShouldDefaultGround);
    assert.equal(findInnerCoreBlastSnapTargetUnitId, typesFindSnap);

    assert.equal(formatCompactActionRollSummary, subFormatAction);
    assert.equal(formatCompactInjuryRollSummary, subFormatInjury);
    assert.equal(formatRollLogModeLabel, subFormatRollMode);
    assert.equal(getRollLogModeBadgeClass, subGetRollModeClass);
    assert.equal(resolveUnitInheritedWarbandRules, subResolveInherited);
    assert.equal(clearAllToasts, tmClearAll);
    assert.equal(getToastDurationMs, tmGetDuration);
    assert.equal(mountHoverSafeToast, tmMountToast);
  });

  it("2. instantiates cleanly on a blank store and renders Play-Mode datasheet, 🧊 View in 3D, post_deploy_secret bar & active combat strip", () => {
    const restoreDom = installMinimalDom();
    try {
      const blank = createBlankMatchState(v1_0Ruleset);
      assert.equal(Object.keys(blank.units).length, 0);
      assert.equal(blank.terrain.length, 0);

      const store = new EngineStore(v1_0Ruleset, {
        initialState: blank,
        disableAutoLoad: true,
      });

      const stageEl = new SmokeEl("div");
      const sidebarEl = new SmokeEl("aside");
      const inspected3D: Array<{ kind: string; id: string }> = [];

      const combatPanel = new CombatPanel(
        stageEl as unknown as HTMLElement,
        store,
        {
          onToast: () => {},
        }
      );
      const sidebar = new RightSidebar(
        sidebarEl as unknown as HTMLElement,
        store,
        {
          onToast: () => {},
          onOpenPasteModal: () => {},
          onInspect3D: (t) => inspected3D.push(t),
        }
      );

      // Blank boot stays quiet & collapsed/hidden
      assert.equal(combatPanel.isOpen(), false);
      assert.equal(combatPanel.getRootEl().classList.contains("hidden"), true);
      assert.equal(sidebar.getActiveTab(), "inspector");
      assert.ok(sidebarEl.innerHTML.includes("rs-inspector-body"));

      // Terrain Inspector renders `🧊 View in 3D` and wires onInspect3D callback
      const terrainPiece: TerrainPiece = {
        id: "t_wall_1",
        presetId: "ruin_wall",
        label: "Ruined Wall",
        points: [
          { x: 10, y: 10 },
          { x: 14, y: 10 },
          { x: 14, y: 11 },
          { x: 10, y: 11 },
        ],
        floorZ: 0,
        blockingZ: 3,
        tags: ["wall", "cover"],
        locked: false,
      };
      const withTerrain = createBlankMatchState(v1_0Ruleset);
      withTerrain.terrain = [terrainPiece];
      store.replaceMatchState(withTerrain);
      store.selectEntity({ kind: "terrain", id: terrainPiece.id });

      const inspectorBody = sidebarEl.querySelector("#rs-inspector-body")!;
      assert.ok(inspectorBody.innerHTML.includes("ui-terr-view-3d"));
      assert.ok(inspectorBody.innerHTML.includes("🧊 View in 3D"));
      const view3DBtn = inspectorBody.querySelector("#ui-terr-view-3d");
      assert.ok(view3DBtn);
      view3DBtn.click();
      assert.deepEqual(inspected3D, [{ kind: "terrain", id: terrainPiece.id }]);

      // Unit Play-Mode Datasheet renders Move, Battlekit & Keywords
      const sUnit = makeTestUnit("s1", "S1", "Shocktrooper", "south", {
        keywords: ["TOUGH", "ELITE"],
      });
      const nUnit = makeTestUnit("n1", "N1", "Heretic Trooper", "north");
      const withUnits = createBlankMatchState(v1_0Ruleset);
      withUnits.rosters.south.profiles = [sUnit];
      withUnits.rosters.north.profiles = [nUnit];
      withUnits.units = {
        s1: { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] },
        n1: { x: 10, y: 18, z: 0, rot: 180, markers: {}, flags: [] },
      };
      store.replaceMatchState(withUnits);
      store.selectEntity({ kind: "unit", id: "s1" });

      assert.ok(inspectorBody.innerHTML.includes("ui-ds-move-val"));
      assert.ok(inspectorBody.innerHTML.includes("Battlekit (2)"));
      assert.ok(inspectorBody.innerHTML.includes("Keywords &amp; Survivability"));
      assert.ok(inspectorBody.innerHTML.includes("TOUGH"));

      // CombatPanel active unit action strip renders cleanly
      const opened = combatPanel.openForUnit("s1", {
        preferredMode: "shoot",
        ignoreActivationLocks: true,
      });
      assert.equal(opened, true);
      assert.equal(combatPanel.isOpen(), true);
      assert.equal(combatPanel.getRootEl().classList.contains("hidden"), false);
      assert.ok(
        combatPanel.getRootEl().innerHTML.includes("cbt-action-select"),
        "Expected CombatPanel action strip selector to render"
      );
      const actions = extractUnitCombatActions(
        store.getState(),
        v1_0Ruleset,
        "s1",
        { ignoreActivationLocks: true }
      );
      assert.ok(actions.length > 0);
      combatPanel.close();
      assert.equal(combatPanel.isOpen(), false);

      // CombatPanel Priority-0 post_deploy_secret bar renders for Hunt for Heroes with 0 pre-selected Marks
      const hfh = createBlankMatchState(v1_0Ruleset);
      hfh.matchConfig = {
        mode: "scenario",
        scenarioId: "hunt_for_heroes",
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 1337,
        boardSize: { width: 36, height: 36 },
        controllers: { south: "human", north: "human" },
        firstPlayer: "south",
      } as typeof hfh.matchConfig;
      hfh.rosters.south.profiles = [
        makeTestUnit("s_e1", "SE1", "Lieutenant", "south", {
          keywords: ["ELITE", "LEADER"],
        }),
      ];
      hfh.rosters.north.profiles = [
        makeTestUnit("n_e1", "NE1", "Heretic Priest", "north", {
          keywords: ["ELITE", "LEADER"],
        }),
      ];
      hfh.units.s_e1 = { x: 10, y: 4, z: 0, rot: 0, markers: {}, flags: [] };
      hfh.units.n_e1 = { x: 10, y: 32, z: 0, rot: 180, markers: {}, flags: [] };
      hfh.scenarioState = {
        phase: "post_deploy_secret",
        scenarioMarkers: [],
        postDeploySecret: {
          completedSides: { south: false, north: false },
          selectedBySide: { south: null, north: null },
        },
      };
      store.replaceMatchState(hfh);
      assert.ok(
        combatPanel
          .getRootEl()
          .innerHTML.includes('data-pending-post-deploy="hunt_for_heroes"')
      );
      assert.deepEqual(
        combatPanel.getStagedPostDeploySecretPreview()?.markUnitIds,
        []
      );
    } finally {
      restoreDom();
    }
  });
});
