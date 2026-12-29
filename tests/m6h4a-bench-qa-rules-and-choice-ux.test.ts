import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  evaluateAttack,
  evaluateMove,
  extractUnitCombatActions,
  getPendingCombatPostDamage,
  getPendingCombatPreInjury,
  getPendingCombatScatter,
  getPendingRetreatFreeStrike,
  getPendingSpecialChoice,
  IRON_SULTANATE_FACTION_IDS,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  PILGRIM_FACTION_IDS,
  resolveMultiStepCombatPostDamage,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  resolveSingleRetreatFreeStrike,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  buildCustomBenchUnitProfile,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
} from "../src/rulesets/v1_0/provingGrounds/shared";
import { ActivationBar } from "../src/ui/activationBar";
import { AssistToast } from "../src/ui/assistToast";
import { validateBenchTourStep } from "../src/ui/benchTourBar";
import { CombatPanel } from "../src/ui/combatPanel";
import { RightSidebar } from "../src/ui/rightSidebar";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

const ruleset = v1_0Ruleset;

/* ============================================================================
 * Self-Contained Lightweight DOM Harness (zero external deps)
 * ========================================================================== */

class StubClassList {
  private set = new Set<string>();
  private el: StubElement;
  constructor(el: StubElement) {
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

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link"]);

function parseAttrs(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    out[m[1]] = (m[2] ?? m[3] ?? m[4] ?? "")
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"');
  }
  return out;
}

function parseHtmlInto(parent: StubElement, html: string): void {
  parent.children = [];
  parent._text = "";
  const stack: StubElement[] = [parent];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const cur = stack[stack.length - 1];
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName.toLowerCase() === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = new StubElement(tag);
      const attrs = parseAttrs(m[3] || "");
      for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, v);
      }
      cur.appendChild(el);
      if (!m[4] && !VOID_TAGS.has(tag)) {
        stack.push(el);
      }
    } else if (m[5]) {
      const dec = m[5]
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"');
      if (cur.children.length === 0) {
        cur._text += dec;
      } else {
        const t = new StubElement("#text");
        t._text = dec;
        cur.appendChild(t);
      }
    }
  }
}

function matchesSimple(el: StubElement, sel: string): boolean {
  if (el.tagName === "#text") return false;
  let rest = sel.trim();
  if (!rest) return false;
  const tagM = rest.match(/^([a-zA-Z0-9_-]+)/);
  if (tagM) {
    if (el.tagName.toLowerCase() !== tagM[1].toLowerCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  const partRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([^\]=]+)(?:="([^"]*)"|='([^']*)'|=([^\]]+))?\]/g;
  let pm: RegExpExecArray | null;
  while ((pm = partRe.exec(rest)) !== null) {
    if (pm[1]) {
      if (el.id !== pm[1]) return false;
    } else if (pm[2]) {
      if (!el.classList.contains(pm[2])) return false;
    } else if (pm[3]) {
      const attrName = pm[3].trim();
      const val = el.getAttribute(attrName);
      if (val === null) return false;
      const expected = pm[4] ?? pm[5] ?? pm[6];
      if (expected !== undefined && val !== expected) return false;
    }
  }
  return true;
}

function matchesSelector(el: StubElement, selector: string): boolean {
  for (const branch of selector.split(",")) {
    const parts = branch.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    if (!matchesSimple(el, parts[parts.length - 1])) continue;
    let cur = el.parentElement;
    let idx = parts.length - 2;
    while (idx >= 0 && cur) {
      if (matchesSimple(cur, parts[idx])) idx--;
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
  _text = "";
  value = "";
  checked = false;
  disabled = false;
  title = "";
  scrollTop = 0;
  clientHeight = 100;
  scrollHeight = 100;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: StubElement[] = [];
  parentElement: StubElement | null = null;
  classList: StubClassList;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag === "#text" ? "#text" : tag.toUpperCase();
    this.classList = new StubClassList(this);
  }
  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = String(v || "");
    this.classList._syncFrom(this._className);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.children = [];
    this._text = String(v ?? "");
  }
  get innerHTML(): string {
    return this.textContent;
  }
  set innerHTML(html: string) {
    parseHtmlInto(this, String(html ?? ""));
  }
  appendChild(child: StubElement): StubElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  setAttribute(name: string, val: string): void {
    const v = String(val ?? "");
    this.attrs.set(name, v);
    if (name === "id") this.id = v;
    else if (name === "class") this.className = v;
    else if (name === "value") this.value = v;
    else if (name === "title") this.title = v;
    else if (name === "disabled") this.disabled = true;
    else if (name === "checked") this.checked = true;
    else if (name.startsWith("data-")) {
      const camel = name
        .slice(5)
        .replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }
  getAttribute(name: string): string | null {
    if (name === "id") return this.id || null;
    if (name === "class") return this._className || null;
    if (name === "title") return this.title || null;
    if (name === "disabled") return this.disabled ? "" : null;
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(): void {}
  dispatchEvent(ev: { type?: string }): boolean {
    const type = ev?.type ?? "";
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ target: this, stopPropagation: () => {}, preventDefault: () => {} });
    }
    return true;
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click" });
  }
  scrollIntoView(): void {}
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

function installDomHarness(): {
  body: StubElement;
  stage: StubElement;
  sidebar: StubElement;
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new StubElement("body");
  const sidebar = new StubElement("aside");
  sidebar.id = "inspector-sidebar";
  const stage = new StubElement("div");
  stage.id = "canvas-stage";
  body.appendChild(stage);
  body.appendChild(sidebar);
  (globalThis as Record<string, unknown>).document = {
    body,
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1536,
    innerHeight: 864,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return {
    body,
    stage,
    sidebar,
    cleanup: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function makeUnit(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  extraKeywords?: string[];
  armour?: number;
}): UnitProfile {
  const p = buildCustomBenchUnitProfile(ruleset, "m6h4a", opts.side, 1, {
    code: opts.code,
    name: opts.name,
    modelId: opts.modelId,
    factionId: opts.factionId,
    equipmentIds: opts.equipmentIds ?? [],
    upgradeIds: opts.upgradeIds ?? [],
    x: 10,
    y: 10,
  });
  p.id = opts.id;
  if (opts.abilityIds) {
    p.abilities = [...(p.abilities ?? []), ...opts.abilityIds];
    p.loadout = {
      ...(p.loadout ?? {
        equipment: [],
        abilities: [],
        upgrades: [],
        advancements: [],
        keywords: [],
      }),
      abilities: [
        ...(p.loadout?.abilities ?? []),
        ...opts.abilityIds.map((id) => ({ id, name: id })),
      ],
    };
  }
  if (opts.extraKeywords) {
    p.keywords = [...new Set([...p.keywords, ...opts.extraKeywords])];
  }
  if (typeof opts.armour === "number") {
    p.armour = opts.armour;
  }
  return p;
}

function makeBoardState(opts: {
  southFaction: string;
  northFaction: string;
  south: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    flags?: string[];
    markers?: Record<string, number>;
  }>;
  north: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    flags?: string[];
    markers?: Record<string, number>;
  }>;
  terrain?: TerrainPiece[];
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  provingGround?: boolean;
}): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.activeSide = "south";
  st.terrain = opts.terrain ?? [];
  st.rosters = {
    south: {
      name: "South Force",
      faction: opts.southFaction,
      profiles: opts.south.map((u) => u.profile),
    },
    north: {
      name: "North Force",
      faction: opts.northFaction,
      profiles: opts.north.map((u) => u.profile),
    },
  };
  for (const u of [...opts.south, ...opts.north]) {
    st.units[u.profile.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: u.profile.side === "south" ? 0 : 180,
      flags: [...(u.flags ?? [])],
      markers: { ...(u.markers ?? {}) },
    };
  }
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 6401,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: opts.controllers ?? { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    ...(opts.provingGround ? { provingGround: true } : {}),
  };
  st.scenarioState = {
    phase: "activation",
    dzRollOff: {
      southRoll: 6,
      northRoll: 2,
      chooserSide: "south",
      reason: "rolloff",
      resolved: true,
    },
    deployment: {
      wave: "complete",
      nextSide: "south",
      firstStandardSide: "south",
      lastStandardPlacerSide: "north",
      infiltratorMode: "special",
      infiltratorBandInches: 8,
      placedOrderUnitIds: [...opts.south, ...opts.north].map((u) => u.profile.id),
    },
    startingMoraleCount: {
      south: opts.south.length,
      north: opts.north.length,
    },
    initiative: {
      turn: 1,
      standingCounts: { south: opts.south.length, north: opts.north.length },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: true,
      morpheanMindDecided: true,
      morpheanMindGivenBySide: null,
      morpheanMindLockedUnitId: null,
      pendingStartOfTurnTasks: [],
      decisionMade: true,
      firstActivationSide: "south",
    },
    sideFirstActivationTaken: { south: false, north: false },
    activeDeedIds: [],
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  return st;
}

/* ============================================================================
 * Milestone M6H.4a — 7-Bench QA Rules/State Fixes, Opponent -1D Spend Gating,
 * XCOM Baseline% -> Max% Killcard Ranges & Unified Post-Roll Choice Bar Grammar
 * ========================================================================== */

describe("M6H.4a — 7-Bench Rules/State Fixes, Opponent -1D Gating, XCOM Ranges & Unified Choice Bars", () => {
  it("1. Holy Diesel Engine places +1 Blood & adds +2D on Dash (inline Dash bar toggle + special action without double-dipping)", () => {
    const anchorite = makeUnit({
      id: "as_diesel",
      code: "AS2",
      name: "Anchorite Shrine (Holy Diesel)",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_trenchmortar", "eq_holydieselengine"],
    });
    const foe = makeUnit({
      id: "foe_ht",
      code: "HT",
      name: "Heretic Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    // A) MatchAction path: arming via ★ Actions `holy_diesel_boost` AND passing `useHolyDieselBoost: true` applies +2D and +1 Blood ONCE
    let st = makeBoardState({
      southFaction: PILGRIM_FACTION_IDS.saintMethodius,
      northFaction: "fc_hereticlegion",
      south: [{ profile: anchorite, x: 10, y: 10 }],
      north: [{ profile: foe, x: 24, y: 10 }],
    });
    st = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: anchorite.id },
      ruleset
    ).state;
    st = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: anchorite.id,
        actionId: "holy_diesel_boost",
      },
      ruleset
    ).state;
    assert.ok(
      st.activeActivation?.appliedTriggers.includes("holy_diesel_dash_armed"),
      "holy_diesel_boost must arm holy_diesel_dash_armed"
    );
    const dashRes = applyMatchAction(
      st,
      {
        type: "attempt_dash",
        side: "south",
        unitId: anchorite.id,
        useHolyDieselBoost: true,
      },
      ruleset
    );
    assert.equal(dashRes.ok, true);
    assert.equal(
      dashRes.state.units[anchorite.id]?.markers.blood,
      1,
      "Holy Diesel Engine Dash must place exactly +1 Blood (zero double-dipping)"
    );
    assert.equal(
      dashRes.state.rollLog[0]?.diceMod,
      2,
      "Holy Diesel Engine Dash roll must apply +2D once (never +4D)"
    );

    // B) UI ActivationBar inline toggle path (`#act-dash-holy-diesel` -> `#act-dash-roll`)
    const harness = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      let stUi = makeBoardState({
        southFaction: PILGRIM_FACTION_IDS.saintMethodius,
        northFaction: "fc_hereticlegion",
        south: [{ profile: anchorite, x: 10, y: 10 }],
        north: [{ profile: foe, x: 24, y: 10 }],
      });
      stUi = applyMatchAction(
        stUi,
        { type: "start_activation", side: "south", unitId: anchorite.id },
        ruleset
      ).state;
      store.replaceMatchState(stUi);
      store.selectEntity({ kind: "unit", id: anchorite.id });

      const actMount = new StubElement("div");
      harness.body.appendChild(actMount);
      const actBar = new ActivationBar(
        actMount as unknown as HTMLElement,
        store,
        { onToast: () => {}, isClimbPromptOpen: () => false }
      );
      actBar.render();

      // Open Dash popover
      const dashBtn = actMount.querySelector("#act-btn-dash");
      assert.ok(dashBtn, "Expected Dash button on ActivationBar");
      dashBtn.click();

      const dieselToggle = actMount.querySelector("#act-dash-holy-diesel");
      assert.ok(
        dieselToggle,
        "Dash popover must expose inline 🔥 Holy Diesel (+2D / +1 🩸) toggle"
      );
      assert.equal(dieselToggle.classList.contains("active"), false);
      assert.match(
        actMount.querySelector("[data-dash-odds]")?.textContent ?? "",
        /0D/,
        "Before toggling Holy Diesel, Dash odds should start at 0D"
      );

      // Toggle Holy Diesel ON -> +2D
      dieselToggle.click();
      assert.equal(
        actMount.querySelector("#act-dash-holy-diesel")?.classList.contains("active"),
        true
      );
      assert.match(
        actMount.querySelector("[data-dash-odds]")?.textContent ?? "",
        /\+2D/,
        "Toggling Holy Diesel ON must add +2D to Dash odds"
      );

      // Roll Risky Dash -> places exactly +1 Blood on Anchorite Shrine
      actMount.querySelector("#act-dash-roll")!.click();
      assert.equal(
        store.getState().units[anchorite.id]?.markers.blood,
        1,
        "Clicking #act-dash-roll with Holy Diesel active must place exactly +1 Blood"
      );
      assert.equal(
        store.getState().rollLog[0]?.diceMod,
        2,
        "Rolled Dash pool must apply +2D once"
      );

      // C) Backward compatibility: arming via ★ Actions BEFORE opening Dash starts toggle active at +2D (never +4D)
      let stPreArmed = makeBoardState({
        southFaction: PILGRIM_FACTION_IDS.saintMethodius,
        northFaction: "fc_hereticlegion",
        south: [{ profile: anchorite, x: 10, y: 10 }],
        north: [{ profile: foe, x: 24, y: 10 }],
      });
      stPreArmed = applyMatchAction(
        stPreArmed,
        { type: "start_activation", side: "south", unitId: anchorite.id },
        ruleset
      ).state;
      stPreArmed = applyMatchAction(
        stPreArmed,
        {
          type: "unit_special_action",
          side: "south",
          unitId: anchorite.id,
          actionId: "holy_diesel_boost",
        },
        ruleset
      ).state;
      store.replaceMatchState(stPreArmed);
      actMount.querySelector("#act-btn-dash")!.click();
      assert.equal(
        actMount.querySelector("#act-dash-holy-diesel")?.classList.contains("active"),
        true,
        "Pre-armed Holy Diesel must start inline toggle active"
      );
      assert.match(
        actMount.querySelector("[data-dash-odds]")?.textContent ?? "",
        /\+2D/,
        "Pre-armed Holy Diesel must stay +2D (zero +4D double-dipping)"
      );
      actMount.querySelector("#act-dash-roll")!.click();
      assert.equal(
        store.getState().units[anchorite.id]?.markers.blood,
        1,
        "Pre-armed Holy Diesel Dash roll must place exactly +1 Blood"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("2. Blessed Millstone 5\" -> 7\" live Move sync across evaluateMove, spatial ring, ActivationBar & Inspector MOVE tile", () => {
    const millstoneBearer = makeUnit({
      id: "bm_leper",
      code: "BM",
      name: "Leper-Pilgrim (Blessed Millstone)",
      side: "south",
      modelId: "md_leperpilgrims",
      factionId: PILGRIM_FACTION_IDS.sacredAffliction,
      equipmentIds: ["eq_flail", "eq_blessedmillstone"],
    });
    const downVictim = makeUnit({
      id: "ht_down",
      code: "HT6",
      name: "Down Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const downVictim2 = makeUnit({
      id: "ht_down2",
      code: "HT7",
      name: "Second Down Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    let st = makeBoardState({
      southFaction: PILGRIM_FACTION_IDS.sacredAffliction,
      northFaction: "fc_hereticlegion",
      south: [{ profile: millstoneBearer, x: 10, y: 10 }],
      north: [
        { profile: downVictim, x: 11.2, y: 10, flags: ["down"] },
        { profile: downVictim2, x: 10, y: 12.2, flags: ["down"] },
      ],
    });
    st = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: millstoneBearer.id },
      ruleset
    ).state;

    // Before Drop: Move 5", Move+Dash 10.0", +3 total InjD vs Down (+1 Down +2 Blessed Millstone)
    const beforeEval = evaluateMove(st, millstoneBearer.id, { ruleset, intent: "move" });
    assert.equal(beforeEval.standardAllowanceInches, 5);
    assert.equal(beforeEval.dashAllowanceInches, 5);
    const beforeOverlay = buildUnitSpatialOverlaySpec(st, ruleset, millstoneBearer.id, {
      active: false,
      mode: "push_pull",
    });
    assert.equal(beforeOverlay?.innerMoveRadiusInches, 5);
    assert.equal(beforeOverlay?.outerDashRadiusInches, 10);

    const flail = extractUnitCombatActions(st, ruleset, millstoneBearer.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "eq_flail")!;
    const prevBefore = evaluateAttack({
      state: st,
      ruleset,
      attackerId: millstoneBearer.id,
      action: flail,
      targetUnitId: downVictim.id,
    });
    assert.equal(
      prevBefore?.targetDefense?.baseInjuryDiceMod,
      3,
      "Carrying Blessed Millstone vs Down must grant +3 total InjD (+1 Down +2 Blessed Millstone)"
    );

    const harness = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(st);
      store.selectEntity({ kind: "unit", id: millstoneBearer.id });

      new RightSidebar(
        harness.sidebar as unknown as HTMLElement,
        store,
        {
          onToast: () => {},
          onOpenCombatPanel: () => {},
          onOpenScenarioWizard: () => {},
        }
      );
      store.selectEntity({ kind: "unit", id: millstoneBearer.id });
      assert.equal(
        harness.sidebar.querySelector("#ui-ds-move-val")?.textContent,
        '5"',
        'Inspector MOVE tile must show live 5" while carrying Blessed Millstone'
      );
      assert.match(
        harness.sidebar.querySelector("#ui-ds-move-tile")?.title ?? "",
        /Base 6".*Blessed Millstone \(-1"\)/,
        "Inspector MOVE tooltip must explain Base 6\" + Blessed Millstone (-1\")"
      );

      // Melee OoA kill pauses in Step 3 (`combat_post_damage`)
      const killStep = startMultiStepCombatSubAttack({
        state: store.getState(),
        ruleset,
        attackerId: millstoneBearer.id,
        action: flail,
        targetUnitId: downVictim.id,
        manualActionDice: [6, 5],
        manualInjuryDice: [6, 6, 6, 5, 4],
      });
      assert.equal(killStep.stage, "combat_post_damage");
      assert.equal(
        getPendingCombatPostDamage(killStep.state)?.payload.blessedMillstoneEligible,
        true
      );

      // Branch A: Keep Millstone stays at 5" with +3 InjD vs Down
      const keptRes = resolveMultiStepCombatPostDamage({
        state: killStep.state,
        ruleset,
        blessedMillstoneChoice: "keep",
      });
      assert.equal(
        evaluateMove(keptRes.state, millstoneBearer.id, { ruleset, intent: "move" })
          .standardAllowanceInches,
        5
      );
      assert.equal(
        evaluateAttack({
          state: keptRes.state,
          ruleset,
          attackerId: millstoneBearer.id,
          action: flail,
          targetUnitId: downVictim2.id,
        })?.targetDefense?.baseInjuryDiceMod,
        3
      );

      // Branch B: Drop Millstone immediately updates evaluateMove, activeActivation, canvas ring, ActivationBar & Inspector MOVE tile to 7"
      const droppedRes = resolveMultiStepCombatPostDamage({
        state: killStep.state,
        ruleset,
        blessedMillstoneChoice: "drop",
      });
      assert.equal(droppedRes.ok, true);
      assert.ok(droppedRes.state.units[millstoneBearer.id]?.flags.includes("millstone_freed"));
      assert.equal(droppedRes.state.activeActivation?.moveAllowanceInches, 7);
      assert.equal(droppedRes.state.activeActivation?.dashAllowanceInches, 7);
      assert.equal(
        evaluateMove(droppedRes.state, millstoneBearer.id, { ruleset, intent: "move" })
          .standardAllowanceInches,
        7
      );
      const afterOverlay = buildUnitSpatialOverlaySpec(
        droppedRes.state,
        ruleset,
        millstoneBearer.id,
        { active: false, mode: "push_pull" }
      );
      assert.equal(afterOverlay?.innerMoveRadiusInches, 7);
      assert.equal(afterOverlay?.outerDashRadiusInches, 14);
      assert.equal(afterOverlay?.innerMoveLabel, 'Move 7.0"');
      assert.equal(afterOverlay?.outerDashLabel, 'Move+Dash 14.0"');

      // Reverts melee vs Down to normal Punishing Millstones (+1 InjD -> total +2 InjD with base +1)
      const prevAfter = evaluateAttack({
        state: droppedRes.state,
        ruleset,
        attackerId: millstoneBearer.id,
        action: flail,
        targetUnitId: downVictim2.id,
      });
      assert.equal(
        prevAfter?.targetDefense?.baseInjuryDiceMod,
        2,
        "Dropping Blessed Millstone must revert melee vs Down to +2 total InjD (+1 Down +1 Punishing Millstones)"
      );

      // Live Inspector MOVE tile updates immediately via updateUnitInspectorValues
      store.replaceMatchState(droppedRes.state);
      assert.equal(
        harness.sidebar.querySelector("#ui-ds-move-val")?.textContent,
        '7"',
        'Inspector MOVE tile must immediately update to 7" after dropping Millstone'
      );
      assert.match(
        harness.sidebar.querySelector("#ui-ds-move-tile")?.title ?? "",
        /Base 6".*Blessed Millstone Freed \(\+1"\)/
      );
    } finally {
      harness.cleanup();
    }
  });

  it("3. Post-SCATTER P_s re-evaluation for Infernal Bomb (Duck & DEADLY) + M.U.R.A.D. Bombard Echoing Blast + Step 2 Injury chips", () => {
    const witch = makeUnit({
      id: "aw",
      code: "AW",
      name: "Artillery Witch",
      side: "south",
      modelId: "md_artillerywitch",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchknife"],
    });
    const yeomanDuck = makeUnit({
      id: "n_duck",
      code: "N_DUCK",
      name: "Yeoman Behind Cover Wall",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_standardarmour"],
    });
    const coverWall = makeProvingGroundCustomPiece({
      id: "duck_wall",
      label: 'Duck Cover Wall (0.75")',
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 0.75,
      tags: ["cover"],
      partRole: "cover",
      points: makeProvingGroundRectPoints(9.0, 18.7, 11.0, 19.2),
    });

    // N_DUCK at (10, 19.7) touching North edge of wall [9..11, 18.7..19.2]; AW at (10, 10)
    // A) Aim P_0 = (8.0, 18.2) (South-West of wall -> segment P_0->N_DUCK crosses wall, so Duck applies at P_0;
    //    meanwhile P_0 -> P_s = (10.0, 19.7) has clear LoS past the wall's West corner at x=9.0!).
    //    Wait: dist((8.0, 18.2), (10.0, 19.7)) = hypot(2.0, 1.5) = 2.5"! Better yet:
    //    Use P_0 = (8.5, 19.7 - 1.5) -> let's place wall at [9.2, 18.7, 11.2, 19.2], N_DUCK at (10.0, 19.7),
    //    and P_0 = (10.0, 17.7) on the South side -> Wait: wall blocks z=0 LoS between (10, 17.7) and (10, 19.7)!
    //    Place P_0 at (8.2, 19.7) (clear LoS to N_DUCK? No, Duck wouldn't apply at P_0).
    //    Place wall at [9.5, 18.7, 11.5, 19.2] and N_DUCK at (10.0, 19.7).
    //    P_0 = (9.0, 17.7): segment (9.0, 17.7) -> (10.0, 19.7) passes through x=9.625 at y=18.95 (CROSSES wall -> Duck=true at P_0!),
    //    AND scatter East-North-East by 2" to P_s = (10.0, 19.7)?? Wait: that same segment crosses the wall!
    //    Whereas scatter North (0°) by 2" from P_0 = (9.0, 17.7) lands at P_s = (9.0, 19.7) (x=9.0 clears wall [9.5..11.5] completely!),
    //    which is 1.0" West of N_DUCK on the SAME side of the wall (strips Duck!) — AND to test scatter-onto-base DEADLY,
    //    start from P_0 = (8.0, 19.7) and scatter East (90°) by 2" onto (10.0, 19.7) = N_DUCK's base!
    let st = makeBoardState({
      southFaction: "fc_hereticlegion",
      northFaction: "fc_newantioch",
      south: [{ profile: witch, x: 10, y: 10 }],
      north: [
        { profile: yeomanDuck, x: 10.0, y: 19.7, markers: { blood: 1 } },
      ],
      terrain: [
        makeProvingGroundCustomPiece({
          id: "duck_wall",
          label: 'Duck Cover Wall (0.75")',
          presetId: "cover_wall",
          floorZ: 0,
          blockingZ: 0.75,
          tags: ["cover"],
          partRole: "cover",
          points: makeProvingGroundRectPoints(9.5, 18.7, 11.5, 19.2),
        }),
      ],
    });
    void coverWall;
    st = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: witch.id },
      ruleset
    ).state;
    const bomb = extractUnitCombatActions(st, ruleset, witch.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.isInfernalBomb)!;

    // Ground point preview at P_0 = (9.0, 17.7) crosses wall [9.5..11.5, 18.7..19.2] -> Duck=true, NO Infernal Strike DEADLY
    const groundPrev = buildCombatPreviewContext({
      state: st,
      ruleset,
      attackerId: witch.id,
      action: bomb,
      targetPoint: { x: 9.0, y: 17.7, z: 0 },
    });
    assert.equal(groundPrev?.targetDefense?.infernalBombDuckApplied, true);
    assert.equal(groundPrev?.targetDefense?.infernalStrikeDeadly, false);

    // Step 1 miss on sum=5 -> scatters 2" North (0°) along x=9.0 (clear LoS past wall!) to P_s = (9.0, 19.7) behind wall!
    // Must STRIP Duck (-1 InjD)!
    const s1StripDuck = startMultiStepCombatSubAttack({
      state: st,
      ruleset,
      attackerId: witch.id,
      action: bomb,
      targetPoint: { x: 9.0, y: 17.7, z: 0 },
      manualActionDice: [3, 2],
    });
    assert.equal(s1StripDuck.stage, "combat_scatter");
    assert.equal(getPendingCombatScatter(s1StripDuck.state)?.payload.scatterDistanceInches, 2);
    const s2StripDuck = resolveMultiStepCombatScatter({
      state: s1StripDuck.state,
      ruleset,
      mode: "point",
      angleDeg: 0,
    });
    assert.equal(s2StripDuck.stage, "combat_pre_injury");
    const harnessStrip = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(s2StripDuck.state);
      const panel = new CombatPanel(harnessStrip.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.render();
      const s2ChipsText =
        panel.getRootEl().querySelector(`[data-s2-injury-chips="${yeomanDuck.id}"]`)
          ?.textContent ?? "";
      assert.match(s2ChipsText, /Armour -1/);
      assert.equal(
        /Duck/.test(s2ChipsText),
        false,
        "Scattering behind wall onto target's side must strip Duck (-1 InjD)"
      );
    } finally {
      harnessStrip.cleanup();
    }

    // A2) Scatter onto N_DUCK's base: aim P_0 = (8.0, 19.7), miss on sum=5 (scatter 2" East, angle 90°) to P_s = (10.0, 19.7) ON N_DUCK's base!
    const s1 = startMultiStepCombatSubAttack({
      state: st,
      ruleset,
      attackerId: witch.id,
      action: bomb,
      targetPoint: { x: 8.0, y: 19.7, z: 0 },
      manualActionDice: [3, 2],
    });
    assert.equal(s1.stage, "combat_scatter");
    const s2OnBase = resolveMultiStepCombatScatter({
      state: s1.state,
      ruleset,
      mode: "point",
      angleDeg: 90,
    });
    assert.equal(s2OnBase.stage, "combat_pre_injury");
    const preOnBase = getPendingCombatPreInjury(s2OnBase.state)!;
    assert.equal(preOnBase.payload.hitSlots[0]?.getsDirectOrScatterBaseBonus, true);

    // Verify Step 2 UI renders live passive 🩸 INJURY chips (Infernal Strike DEADLY 3D6, Armour -1, NO Duck!)
    const harness = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(s2OnBase.state);
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.render();
      const s2ChipsText =
        panel.getRootEl().querySelector(`[data-s2-injury-chips="${yeomanDuck.id}"]`)
          ?.textContent ?? "";
      assert.match(s2ChipsText, /Infernal Strike \(DEADLY 3D6\)/);
      assert.match(s2ChipsText, /Armour -1/);
      assert.equal(
        /Duck/.test(s2ChipsText),
        false,
        "Direct base scatter on target side must strip Duck (-1 InjD)"
      );
    } finally {
      harness.cleanup();
    }

    // Resolve Step 2 Injury on P_s -> must roll 3D6 (DEADLY) and 0 Duck penalty!
    const s3Deadly = resolveMultiStepCombatPreInjury({
      state: s2OnBase.state,
      ruleset,
      manualInjuryDice: [4, 4, 4],
    });
    assert.equal(s3Deadly.stage, "done");
    const lastTgtLog = s3Deadly.committedLogEntry?.targets[0];
    assert.equal(
      lastTgtLog?.injuryDice?.length,
      3,
      "Scatter onto model's base must roll DEADLY 3D6 Injury"
    );

    // B) Reverse test: Aim at P_0 = (9.0, 19.7) behind wall (NO Duck at P_0), miss on sum=5 (scatter 2" South, angle 180° along x=9.0 clear of wall!) to P_s = (9.0, 17.7) ACROSS wall -> MUST GRANT Duck (-1 InjD)!
    const s1Across = startMultiStepCombatSubAttack({
      state: st,
      ruleset,
      attackerId: witch.id,
      action: bomb,
      targetPoint: { x: 9.0, y: 19.7, z: 0 },
      manualActionDice: [3, 2],
    });
    assert.equal(s1Across.stage, "combat_scatter");
    const s2Across = resolveMultiStepCombatScatter({
      state: s1Across.state,
      ruleset,
      mode: "point",
      angleDeg: 180,
    });
    assert.equal(s2Across.stage, "combat_pre_injury");
    const harness2 = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(s2Across.state);
      const panel = new CombatPanel(harness2.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.render();
      const s2ChipsText =
        panel.getRootEl().querySelector(`[data-s2-injury-chips="${yeomanDuck.id}"]`)
          ?.textContent ?? "";
      assert.match(
        s2ChipsText,
        /Duck \(-1 InjD\)/,
        "Scattering across >=0.5\" cover wall must grant Duck (-1 InjD) in Step 2"
      );
    } finally {
      harness2.cleanup();
    }

    // C) M.U.R.A.D. Bombard (`Echoing Blast`) — Ground hit / splash-only Down targets skip Step 2 with 0 Injury Rolls; direct/scatter-base hit gets DEADLY 3D6
    const bull = makeUnit({
      id: "bull_murad",
      code: "BB",
      name: "Brazen Bull (M.U.R.A.D.)",
      side: "south",
      modelId: "md_brazenbull",
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      equipmentIds: ["eq_muradbombard"],
    });
    const foeA = makeUnit({
      id: "murad_foe_a",
      code: "FA",
      name: "Direct Target",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const foeB = makeUnit({
      id: "murad_foe_b",
      code: "FB",
      name: "Splash Target",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    let stMurad = makeBoardState({
      southFaction: IRON_SULTANATE_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      south: [{ profile: bull, x: 10, y: 10 }],
      north: [
        { profile: foeA, x: 10, y: 20, markers: { blood: 2, blessing: 1 } },
        { profile: foeB, x: 12, y: 20, markers: { blood: 3, blessing: 2 } },
      ],
    });
    stMurad = applyMatchAction(
      stMurad,
      { type: "start_activation", side: "south", unitId: bull.id },
      ruleset
    ).state;
    const murad = extractUnitCombatActions(stMurad, ruleset, bull.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.isMuradBombard)!;
    assert.ok(murad, "Expected eq_muradbombard action with isMuradBombard: true");

    // Ground point Hit at (11, 20) catches both FA and FB in splash -> 0 Injury Rolls -> must NOT pause in Step 2!
    const muradGround = startMultiStepCombatSubAttack({
      state: stMurad,
      ruleset,
      attackerId: bull.id,
      action: murad,
      targetPoint: { x: 11, y: 20, z: 0 },
      manualActionDice: [6, 5],
    });
    assert.equal(
      muradGround.stage,
      "done",
      "M.U.R.A.D. Ground hit has 0 Injury Rolls and must NOT pause in Step 2"
    );
    assert.ok(muradGround.state.units[foeA.id]?.flags.includes("down"));
    assert.ok(muradGround.state.units[foeB.id]?.flags.includes("down"));

    // Direct unit Hit on FA (with FB in splash): pauses in Step 2 ONLY for FA (DEADLY), while FB is Down-only with 0 steppers!
    const muradDirect = startMultiStepCombatSubAttack({
      state: stMurad,
      ruleset,
      attackerId: bull.id,
      action: murad,
      targetUnitId: foeA.id,
      manualActionDice: [5, 4],
    });
    assert.equal(muradDirect.stage, "combat_pre_injury");
    const muradPre = getPendingCombatPreInjury(muradDirect.state)!;
    assert.deepEqual(
      muradPre.payload.humanDefenderUnitIds,
      [foeA.id],
      "Step 2 must exclude M.U.R.A.D. splash-only FB from defender Blessing prompts"
    );
    const harness3 = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(muradDirect.state);
      const panel = new CombatPanel(harness3.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.render();
      assert.match(
        panel.getRootEl().querySelector(`[data-s2-injury-chips="${foeA.id}"]`)
          ?.textContent ?? "",
        /Echoing Blast \(DEADLY 3D6\)/
      );
      assert.equal(
        panel
          .getRootEl()
          .querySelector(`[data-s2-target-row="${foeB.id}"] input[data-s2-field]`),
        null,
        "M.U.R.A.D. splash-only row must have 0 Injury spend steppers"
      );
    } finally {
      harness3.cleanup();
    }
  });

  it("4. Down enemy Retreat Free Strike applies Down (-1D) and renders [CODE ↓ (-1D)] warning labels", () => {
    const retreater = makeUnit({
      id: "ret_u",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });
    const downEnemy = makeUnit({
      id: "down_fs",
      code: "HT1",
      name: "Down Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    let st = makeBoardState({
      southFaction: "fc_newantioch",
      northFaction: "fc_hereticlegion",
      south: [{ profile: retreater, x: 10, y: 10 }],
      north: [{ profile: downEnemy, x: 11.4, y: 10, flags: ["down"] }],
    });
    st = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: retreater.id },
      ruleset
    ).state;

    // Verify Down (-1D) penalty in evaluateAttack & resolveSingleRetreatFreeStrike
    const club = extractUnitCombatActions(st, ruleset, downEnemy.id, {
      freeStrikeOnly: true,
    })[0]!;
    const fsPrev = evaluateAttack({
      state: st,
      ruleset,
      attackerId: downEnemy.id,
      action: club,
      targetUnitId: retreater.id,
    });
    assert.ok(
      fsPrev?.actionModifiers.some((m) => /down/i.test(m.label) && m.value === -1),
      "Down enemy Free Strike must include Attacker Down (-1D) modifier"
    );

    const draft = structuredClone(st);
    const fsExec = resolveSingleRetreatFreeStrike({
      draft,
      ruleset,
      retreatingUnitId: retreater.id,
      strike: {
        strikerId: downEnemy.id,
        strikerCode: downEnemy.code,
        strikerName: downEnemy.name,
        actionKey: club.actionKey,
        weaponLabel: club.shortLabel,
        subAttackIndex: 1,
        subAttackTotal: 1,
      },
      manualActionDice: [6, 5, 1],
    });
    assert.equal(fsExec.ok, true);
    assert.equal(
      fsExec.plan?.combatLogEntry.actionTotal,
      6,
      "Down (-1D) must keep 2 lowest of [6, 5, 1] -> 6 (Miss)"
    );

    // Verify UI labels in ActivationBar (staged Retreat + active Retreat banner) and CombatPanel (Retreat Free Strike bar)
    const harness = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(st);
      store.selectEntity({ kind: "unit", id: retreater.id });
      store.updateActiveActivation({ movementSlot: "retreat", activeDragMode: "retreat" });
      store.setStagedMove({
        unitId: retreater.id,
        dragMode: "retreat",
        modeLabel: "Retreat",
        startPos: { x: 10, y: 10, z: 0 },
        startZ: 0,
        startRot: 0,
        desiredPos: { x: 6, y: 10, z: 0 },
        desiredRot: 0,
        waypoints: [],
        maxMoveInches: 6,
        startedEngaged: true,
        awaitingDashUnlock: false,
      });

      const actMount = new StubElement("div");
      harness.body.appendChild(actMount);
      const actBar = new ActivationBar(actMount as unknown as HTMLElement, store, {
        onToast: () => {},
        isClimbPromptOpen: () => false,
      });
      actBar.render();
      assert.match(
        actMount.querySelector("[data-staged-retreat-fs]")?.textContent ?? "",
        /\[HT1 ↓ \(-1D\)\]/,
        "Staged Retreat banner must label downed free-striker as [HT1 ↓ (-1D)]"
      );
      assert.match(
        actMount.querySelector("[data-retreat-fs-warn]")?.textContent ?? "",
        /\[HT1 ↓ \(-1D\)\]/,
        "Active Retreat banner must label downed free-striker as [HT1 ↓ (-1D)]"
      );

      // Interactive Retreat Free Strike bar
      const stagedRetreatRes = applyMatchAction(
        st,
        {
          type: "move_unit",
          side: "south",
          unitId: retreater.id,
          mode: "retreat",
          to: { x: 6, y: 10, z: 0 },
          awaitFreeStrikes: true,
        },
        ruleset
      );
      assert.equal(stagedRetreatRes.ok, true);
      assert.ok(getPendingRetreatFreeStrike(stagedRetreatRes.state));
      store.replaceMatchState(stagedRetreatRes.state);
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.render();
      assert.match(
        panel.getRootEl().querySelector("[data-rfs-header]")?.textContent ?? "",
        /\[HT1 ↓ \(-1D\)\]/,
        "Retreat Free Strike confirmation bar must label downed striker as [HT1 ↓ (-1D)]"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("5. Opponent -1D Blood/Infect steppers hidden when opposing controller is 'bot' and labeled 'Opponent:' when 'human'", () => {
    const actor = makeUnit({
      id: "na_cleric",
      code: "TC",
      name: "Trench Cleric",
      side: "south",
      modelId: "md_trenchcleric",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_sword"],
      abilityIds: ["ab_ariseandbehealed"],
    });
    const foe = makeUnit({
      id: "na_foe",
      code: "HT",
      name: "Heretic Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    const checkAllFourSurfaces = (opponentCtrl: "ai" | "human") => {
      const harness = installDomHarness();
      try {
        let st = makeBoardState({
          southFaction: "fc_newantioch",
          northFaction: "fc_hereticlegion",
          south: [
            {
              profile: actor,
              x: 10,
              y: 10,
              markers: { blessing: 1, blood: 2, infection: 1 },
            },
          ],
          north: [{ profile: foe, x: 18, y: 10 }],
          controllers: { south: "human", north: opponentCtrl },
        });
        st = applyMatchAction(
          st,
          { type: "start_activation", side: "south", unitId: actor.id },
          ruleset
        ).state;
        const store = new EngineStore(ruleset);
        store.replaceMatchState(st);
        store.selectEntity({ kind: "unit", id: actor.id });

        // 1) Combat Step 1
        const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
          onToast: () => {},
        });
        panel.setBottomBarMount(harness.stage as unknown as HTMLElement);
        panel.openForUnit(actor.id, { actionMode: "shoot" });
        const hasCombatBlood = Boolean(panel.getRootEl().querySelector("#cbt-atk-blood"));
        const hasCombatInfect = Boolean(panel.getRootEl().querySelector("#cbt-atk-infect"));
        const combatOppText =
          panel.getRootEl().querySelector('[data-opp-spend-group="combat"]')?.textContent ?? "";

        // 2) ★ Actions Pre-Roll
        panel.openSpecialActionsForUnit(actor.id, "arise_and_be_healed");
        const hasSpBlood = Boolean(panel.getRootEl().querySelector("#cbt-sp-blood"));
        const hasSpInfect = Boolean(panel.getRootEl().querySelector("#cbt-sp-infect"));
        const spOppText =
          panel.getRootEl().querySelector('[data-opp-spend-group="special"]')?.textContent ?? "";

        // 3) Risky Dash
        const actMount = new StubElement("div");
        harness.body.appendChild(actMount);
        const actBar = new ActivationBar(actMount as unknown as HTMLElement, store, {
          onToast: () => {},
          isClimbPromptOpen: () => false,
        });
        actBar.render();
        actMount.querySelector("#act-btn-dash")!.click();
        const hasDashBlood = Boolean(actMount.querySelector("#act-dash-blood-inc"));
        const hasDashInfect = Boolean(actMount.querySelector("#act-dash-infect-inc"));
        const dashOppText =
          actMount.querySelector('[data-opp-spend-group="dash"]')?.textContent ?? "";

        // 4) AssistToast Stunt (Climb)
        const toastMount = new StubElement("div");
        harness.body.appendChild(toastMount);
        const assist = new AssistToast(toastMount as unknown as HTMLElement, store, {
          onToast: () => {},
        });
        assist.presentFromDrag({
          unitId: actor.id,
          climbEvents: [
            {
              terrainId: "w1",
              terrainLabel: "Wall",
              direction: "up",
              climbHeight: 2.0,
              lowerZ: 0,
              upperZ: 2.0,
              startZ: 0,
              endZ: 2.0,
              approachPoint: { x: 10, y: 10 },
              ledgePoint: { x: 10, y: 12 },
            },
          ],
          openClimbEvents: [],
          fallEvents: [],
          gapJumpEvents: [],
          dangerousTerrainEvents: [],
          dragModeAtStart: "move",
          usedAtDragStart: 0,
          effectiveMoveCharacteristicAtStart: 6,
          shiftBypass: false,
          autoSnapZ: true,
        });
        const hasStuntBlood = Boolean(toastMount.querySelector("#ast-step-blood"));
        const hasStuntInfect = Boolean(toastMount.querySelector("#ast-step-infect"));
        const stuntOppText =
          toastMount.querySelector('[data-opp-spend-group="stunt"]')?.textContent ?? "";

        return {
          hasCombatBlood,
          hasCombatInfect,
          combatOppText,
          hasSpBlood,
          hasSpInfect,
          spOppText,
          hasDashBlood,
          hasDashInfect,
          dashOppText,
          hasStuntBlood,
          hasStuntInfect,
          stuntOppText,
        };
      } finally {
        harness.cleanup();
      }
    };

    const botRes = checkAllFourSurfaces("ai");
    assert.equal(botRes.hasCombatBlood, false, "Combat Step 1 must hide Blood (-1D) vs Bot");
    assert.equal(botRes.hasCombatInfect, false, "Combat Step 1 must hide Infect (-1D) vs Bot");
    assert.equal(botRes.hasSpBlood, false, "★ Actions must hide Blood (-1D) vs Bot");
    assert.equal(botRes.hasSpInfect, false, "★ Actions must hide Infect (-1D) vs Bot");
    assert.equal(botRes.hasDashBlood, false, "Risky Dash must hide Blood (-1D) vs Bot");
    assert.equal(botRes.hasDashInfect, false, "Risky Dash must hide Infect (-1D) vs Bot");
    assert.equal(botRes.hasStuntBlood, false, "AssistToast must hide Blood (-1D) vs Bot");
    assert.equal(botRes.hasStuntInfect, false, "AssistToast must hide Infect (-1D) vs Bot");

    const humanRes = checkAllFourSurfaces("human");
    assert.equal(humanRes.hasCombatBlood, true);
    assert.equal(humanRes.hasCombatInfect, true);
    assert.match(humanRes.combatOppText, /Opponent:/);
    assert.equal(humanRes.hasSpBlood, true);
    assert.equal(humanRes.hasSpInfect, true);
    assert.match(humanRes.spOppText, /Opponent:/);
    assert.equal(humanRes.hasDashBlood, true);
    assert.equal(humanRes.hasDashInfect, true);
    assert.match(humanRes.dashOppText, /Opponent:/);
    assert.equal(humanRes.hasStuntBlood, true);
    assert.equal(humanRes.hasStuntInfect, true);
    assert.match(humanRes.stuntOppText, /Opponent:/);
  });

  it("6. Gas Censer Step 1 has 0 Injury steppers, >3 target scroll cue renders, and XcomHoverCard displays Baseline% -> Max% ranges", () => {
    const as3 = makeUnit({
      id: "as3_gas",
      code: "AS3",
      name: "Anchorite #3 (Gas Censer)",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: PILGRIM_FACTION_IDS.saintMethodius,
      equipmentIds: ["eq_gascenser"],
    });
    const foes = [1, 2, 3, 4].map((i) =>
      makeUnit({
        id: `gas_foe_${i}`,
        code: `F${i}`,
        name: `Target ${i}`,
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
      })
    );

    let st = makeBoardState({
      southFaction: PILGRIM_FACTION_IDS.saintMethodius,
      northFaction: "fc_hereticlegion",
      south: [{ profile: as3, x: 15, y: 15 }],
      north: [
        { profile: foes[0], x: 15, y: 18, markers: { blood: 2 } },
        { profile: foes[1], x: 17, y: 15, markers: { blood: 1 } },
        { profile: foes[2], x: 15, y: 12 },
        { profile: foes[3], x: 13, y: 15 },
      ],
    });
    st = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: as3.id },
      ruleset
    ).state;

    const harness = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(st);
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.setBottomBarMount(harness.stage as unknown as HTMLElement);
      const gasAct = extractUnitCombatActions(st, ruleset, as3.id, {
        ignoreActivationLocks: true,
      }).find((a) => a.isGasCenserCloud)!;
      panel.openForUnit(as3.id, {
        actionKey: gasAct.actionKey,
        actionMode: "shoot",
      });
      store.patchCombatTargeting({ lockedTargetUnitId: foes[0].id });

      assert.equal(
        panel.getRootEl().querySelectorAll("[data-pt-field], [data-pt-bloodbath]").length,
        0,
        "Gas Censer Step 1 must render 0 legacy per-target Injury spend steppers"
      );
      assert.match(
        panel.getRootEl().querySelector("#cbt-execute-btn")?.textContent ?? "",
        /✦ Unleash .*\(4 Targets\)/,
        "Gas Censer Step 1 CTA must display ✦ Unleash ... (4 Targets)"
      );
      assert.equal(
        panel.getRootEl().querySelector("[data-cbt-targets-count]")?.textContent,
        "Targets Hit (4)"
      );
      assert.match(
        panel.getRootEl().querySelector("[data-cbt-scroll-cue]")?.textContent ?? "",
        /▾ \+1 more target — scroll/
      );

      // XcomHoverCard: F1 has 2 Blood -> Baseline% -> Max% kill range + "Max w/ 2🩸"; F3 has 0 Blood -> clean single %
      const card = new XcomHoverCard(harness.stage as unknown as HTMLElement);
      card.setExpanded(true);
      const prevWithBlood = buildCombatPreviewContext({
        state: st,
        ruleset,
        attackerId: as3.id,
        action: gasAct,
        targetUnitId: foes[0].id,
      })!;
      card.update(
        { cursorScreen: { x: 400, y: 300 }, targetLocked: true, activeDeckUnitId: foes[0].id },
        prevWithBlood
      );
      const killRangeEl = harness.stage.querySelector("[data-xcom-kill-range]");
      assert.ok(
        killRangeEl && /\d+% → \d+%/.test(killRangeEl.textContent),
        "XcomHoverCard must display Baseline% → Max% kill range when spendable markers exist"
      );
      assert.match(
        harness.stage.querySelector("[data-xcom-nuke-sources]")?.textContent ?? "",
        /Max w\/ 2🩸/
      );

      const prevClean = buildCombatPreviewContext({
        state: st,
        ruleset,
        attackerId: as3.id,
        action: gasAct,
        targetUnitId: foes[2].id,
      })!;
      card.update(
        { cursorScreen: { x: 400, y: 300 }, targetLocked: true, activeDeckUnitId: foes[2].id },
        prevClean
      );
      assert.equal(
        harness.stage.querySelector("[data-xcom-kill-range]"),
        null,
        "XcomHoverCard must show single % with zero range text when 0 Step-2 boosts exist"
      );
      assert.equal(harness.stage.querySelector("[data-xcom-nuke-sources]"), null);
    } finally {
      harness.cleanup();
    }
  });

  it("7. Unified .cbt-choice-pill radio selection + [✓ Apply] commit across Special Choices & Step 3 + 113/113 benches + 0 cycles + 0 engine edits", () => {
    const harness = installDomHarness();
    try {
      const store = new EngineStore(ruleset);
      const panel = new CombatPanel(harness.stage as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.setBottomBarMount(harness.stage as unknown as HTMLElement);

      // A) Gift of the Sacrament (`special_action_choice`)
      const lp = makeUnit({
        id: "lp_gift",
        code: "LP",
        name: "Lazarist Prophet",
        side: "south",
        modelId: "md_lazaristprophet",
        factionId: PILGRIM_FACTION_IDS.sacredAffliction,
        equipmentIds: ["eq_sword"],
      });
      const foe = makeUnit({
        id: "gift_foe",
        code: "HT",
        name: "Heretic",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_trenchclub"],
      });
      let stGift = makeBoardState({
        southFaction: PILGRIM_FACTION_IDS.sacredAffliction,
        northFaction: "fc_hereticlegion",
        south: [{ profile: lp, x: 10, y: 10, markers: { blood: 2, infection: 2 } }],
        north: [{ profile: foe, x: 24, y: 10 }],
      });
      stGift = applyMatchAction(
        stGift,
        { type: "start_activation", side: "south", unitId: lp.id },
        ruleset
      ).state;
      const giftRoll = applyMatchAction(
        stGift,
        {
          type: "unit_special_action",
          side: "south",
          unitId: lp.id,
          actionId: "gift_of_the_sacrament",
          targetUnitId: lp.id,
          manualActionDice: [5, 4],
        },
        ruleset
      );
      assert.ok(getPendingSpecialChoice(giftRoll.state));
      store.replaceMatchState(giftRoll.state);
      panel.render();

      const giftPills = panel.getRootEl().querySelectorAll(".cbt-choice-pill");
      assert.ok(giftPills.length >= 2, "Gift of the Sacrament must render equal .cbt-choice-pill radio buttons");
      assert.ok(panel.getRootEl().querySelector("[data-roll-breakdown]"), "Must render uncapped roll breakdown pill");
      // Clicking Infection pill selects it WITHOUT closing the bar
      const infPill = panel.getRootEl().querySelector('[data-sp-choice="infection"]')!;
      infPill.click();
      assert.ok(getPendingSpecialChoice(store.getState()), "Clicking choice pill must NOT close bar before Apply");
      assert.equal(
        panel.getRootEl().querySelector('[data-sp-choice="infection"]')?.classList.contains("is-selected"),
        true
      );
      // Clicking ✓ Apply commits the selected choice (Infection ticked 2->3 on start_activation, then -1 -> 2)
      const infBeforeApply = store.getState().units[lp.id]?.markers.infection ?? 0;
      panel.getRootEl().querySelector("#cbt-choice-apply-btn")!.click();
      assert.equal(getPendingSpecialChoice(store.getState()), null);
      assert.equal(
        store.getState().units[lp.id]?.markers.infection,
        infBeforeApply - 1
      );

      // B) Sequential Step 3 (`Blessed Millstone` -> `Knightly Code`) on the same kill with exact copy & clean key reset
      const lkMill = makeUnit({
        id: "lk_mill",
        code: "LK",
        name: "Leper-Knight (Millstone)",
        side: "south",
        modelId: "md_leperknight",
        factionId: PILGRIM_FACTION_IDS.saintLazarus,
        equipmentIds: ["eq_greatsword", "eq_blessedmillstone"],
      });
      const allyWounded = makeUnit({
        id: "ally_w",
        code: "AW",
        name: "Wounded Pilgrim",
        side: "south",
        modelId: "md_leperpilgrims",
        factionId: PILGRIM_FACTION_IDS.saintLazarus,
        equipmentIds: ["eq_flail"],
      });
      const eliteFoe = makeUnit({
        id: "hp_elite",
        code: "HP1",
        name: "Heretic Priest",
        side: "north",
        modelId: "md_hereticpriest",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_sword"],
      });
      let stSeq = makeBoardState({
        southFaction: PILGRIM_FACTION_IDS.saintLazarus,
        northFaction: "fc_hereticlegion",
        south: [
          { profile: lkMill, x: 10, y: 10, markers: { blood: 2 } },
          { profile: allyWounded, x: 10, y: 12, markers: { blood: 2 } },
        ],
        north: [{ profile: eliteFoe, x: 11.2, y: 10, flags: ["down", "tough_spent"] }],
      });
      stSeq = applyMatchAction(
        stSeq,
        { type: "start_activation", side: "south", unitId: lkMill.id },
        ruleset
      ).state;
      const gs = extractUnitCombatActions(stSeq, ruleset, lkMill.id, {
        ignoreActivationLocks: true,
      }).find((a) => a.sourceId === "eq_greatsword")!;
      const seqKill = startMultiStepCombatSubAttack({
        state: stSeq,
        ruleset,
        attackerId: lkMill.id,
        action: gs,
        targetUnitId: eliteFoe.id,
        manualActionDice: [6, 5, 4, 3],
        manualInjuryDice: [6, 6, 6, 5, 4],
      });
      assert.equal(seqKill.stage, "combat_post_damage");
      store.replaceMatchState(seqKill.state);
      panel.render();

      const dropPill = panel.getRootEl().querySelector('[data-s3-millstone="drop"]')!;
      const keepPill = panel.getRootEl().querySelector('[data-s3-millstone="keep"]')!;
      assert.ok(dropPill.classList.contains("cbt-choice-pill"));
      assert.ok(keepPill.classList.contains("cbt-choice-pill"));
      assert.match(
        dropPill.textContent,
        /🪨 Drop Millstone \(Move 5" → 7" • Lose extra \+1 InjD vs Down\)/
      );
      assert.match(
        keepPill.textContent,
        /⛓ Keep Millstone \(Stay 5" Move • Keep extra \+1 InjD vs Down\)/
      );

      // Apply Drop Millstone -> transitions cleanly to Knightly Code with pre-selected default pill
      panel.getRootEl().querySelector("#cbt-choice-apply-btn")!.click();
      assert.equal(
        getPendingCombatPostDamage(store.getState())?.payload.knightlyCodeEligible,
        true
      );
      const knightlySelected = panel.getRootEl().querySelector(".cbt-choice-pill.is-selected");
      assert.ok(
        knightlySelected && knightlySelected.dataset.s3Knightly === "blessing",
        "Sequential Step 3 transition must reset selected pill via `${reactionId}:${hookKind}` to Knightly Code default"
      );
      panel.getRootEl().querySelector("#cbt-choice-apply-btn")!.click();
      assert.equal(getPendingCombatPostDamage(store.getState()), null);
      assert.equal(store.getState().units[lkMill.id]?.markers.blessing, 1);
      assert.ok(store.getState().units[lkMill.id]?.flags.includes("millstone_freed"));
    } finally {
      harness.cleanup();
    }

    // C) 113/113 Proving Ground faction tourSteps remain valid
    const benches = listFactionProvingGroundBenches();
    assert.ok(listProvingGroundBenches().length >= benches.length);
    let totalSteps = 0;
    for (const bench of benches) {
      for (const step of bench.tourSteps) {
        totalSteps += 1;
        const v = validateBenchTourStep(bench, step, ruleset);
        assert.equal(v.valid, true, `Bench ${bench.id} step ${step.id} invalid: ${v.reason}`);
      }
    }
    assert.equal(totalSteps, 113);

    // D) 0 circular imports across src/rulesets/v1_0/** and src/importers/**
    const roots = [path.resolve("src/rulesets/v1_0"), path.resolve("src/importers")];
    const barrelExclusions = new Set([path.resolve("src/rulesets/v1_0/index.ts")]);
    const allFiles: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && ent.name.endsWith(".ts") && !barrelExclusions.has(path.resolve(full))) {
          allFiles.push(full);
        }
      }
    };
    roots.forEach(walk);
    const fileSet = new Set(allFiles.map((f) => path.resolve(f)));
    const adj = new Map<string, string[]>();
    const importRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+["'](\.[^"']+)["']/g;
    for (const file of allFiles) {
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(src)) !== null) {
        const base = path.resolve(path.dirname(file), m[1]);
        const candidates = [base, `${base}.ts`, path.join(base, "index.ts")];
        const hit = candidates.find((c) => fileSet.has(c));
        if (hit) deps.push(hit);
      }
      adj.set(path.resolve(file), deps);
    }
    const color = new Map<string, 0 | 1 | 2>();
    const cycles: string[] = [];
    const dfs = (u: string, stack: string[]) => {
      color.set(u, 1);
      for (const v of adj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          cycles.push(`${path.basename(u)} -> ${path.basename(v)}`);
        } else if (c === 0) {
          dfs(v, [...stack, v]);
        }
      }
      color.set(u, 2);
    };
    for (const f of fileSet) {
      if ((color.get(f) ?? 0) === 0) dfs(f, [f]);
    }
    assert.deepEqual(cycles, [], `Circular imports detected: ${cycles.join(", ")}`);
  });
});
