import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  chooseNextMatchAction,
  COURT_SIN_FACTION_IDS,
  drainPendingMultiStepCombat,
  executeV1SheerClimb,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  formatDiceRollBreakdown,
  getPendingCombatPostDamage,
  getPendingSpecialChoice,
  getSpecialActionDisplayName,
  IRON_SULTANATE_FACTION_IDS,
  isAmmunitionModifierKeyword,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  NEW_ANTIOCH_FACTION_IDS,
  PDF_ARTIST_INITIAL_TOKENS,
  resolveEffectiveUnitKeywords,
  resolveMultiStepCombatPostDamage,
  resolveSingleRetreatFreeStrike,
  resolveUnitToughStatus,
  startMultiStepCombatSubAttack,
  stripTrailingArtistInitialToken,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { buildCustomBenchUnitProfile } from "../src/rulesets/v1_0/provingGrounds/shared";
import { partitionCombatModifiers } from "../src/ui/combatModifierChips";
import { RightSidebar } from "../src/ui/rightSidebar";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";
import { CombatPanel } from "../src/ui/combatPanel";
import { validateBenchTourStep } from "../src/ui/benchTourBar";

const ruleset = v1_0Ruleset;

/* ============================================================================
 * Self-Contained HTML-Parsing DOM Harness for RightSidebar / XcomHoverCard / CombatPanel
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
  const stack: StubElement[] = [parent];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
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
        } else el.setAttribute(k, v);
      }
      stack[stack.length - 1].appendChild(el);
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

function matchesSelector(el: StubElement, selector: string): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.includes(",")) return sel.split(",").some((p) => matchesSelector(el, p));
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
  const partRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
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
  style: Record<string, string> = {};
  children: StubElement[] = [];
  parentElement: StubElement | null = null;
  parentNode: StubElement | null = null;
  _text = "";
  _innerHTML = "";
  value = "";
  checked = false;
  disabled = false;
  title = "";
  offsetWidth = 300;
  offsetHeight = 40;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new StubClassList(this);
  }
  get className(): string { return this._className; }
  set className(val: string) {
    this._className = String(val || "");
    this.classList._syncFrom(this._className);
  }
  get innerHTML(): string { return this._innerHTML; }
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
  appendChild(child: StubElement): StubElement {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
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
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    if (k === "id") return this.id || null;
    if (k === "class") return this._className || null;
    if (k === "title") return this.title || this._attrs[k] || null;
    return k in this._attrs ? this._attrs[k] : null;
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
      left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800,
      x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect;
  }
}

function installDomHarnessFromIndexHtml(): { body: StubElement; cleanup: () => void } {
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
  baseMm?: number;
  armour?: number;
}): UnitProfile {
  const p = buildCustomBenchUnitProfile(ruleset, "m6h3", opts.side, 1, {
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
  if (opts.abilityIds?.length) {
    p.loadout = p.loadout ?? {
      equipment: [],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    };
    for (const abId of opts.abilityIds) {
      const catAb = ruleset.catalog.abilities[abId];
      p.loadout.abilities.push({
        id: abId,
        name: catAb?.name ?? abId,
      });
    }
  }
  if (opts.extraKeywords?.length) {
    p.keywords = [...(p.keywords ?? []), ...opts.extraKeywords];
    if (p.loadout) {
      for (const kw of opts.extraKeywords) {
        p.loadout.keywords.push({
          id: `kw_${kw.toLowerCase().replace(/[^a-z0-9]+/g, "")}`,
          name: kw,
        });
      }
    }
  }
  if (opts.baseMm !== undefined) p.base = { kind: "round", mm: opts.baseMm };
  if (opts.armour !== undefined) {
    p.armour = opts.armour;
    if (p.stats) p.stats.armour = opts.armour;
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
    markers?: Record<string, number>;
    flags?: string[];
    boundAmmunition?: Record<string, string>;
  }>;
  north: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    markers?: Record<string, number>;
    flags?: string[];
    boundAmmunition?: Record<string, string>;
  }>;
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  isActiveMatch?: boolean;
}): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.rosters.south = {
    name: "South Force",
    faction: opts.southFaction,
    profiles: opts.south.map((s) => s.profile),
  };
  st.rosters.north = {
    name: "North Force",
    faction: opts.northFaction,
    profiles: opts.north.map((n) => n.profile),
  };
  for (const s of [...opts.south, ...opts.north]) {
    st.units[s.profile.id] = {
      x: s.x,
      y: s.y,
      z: s.z ?? 0,
      rot: 0,
      markers: { ...(s.markers ?? {}) },
      flags: [...(s.flags ?? [])],
      ...(s.boundAmmunition ? { boundAmmunition: { ...s.boundAmmunition } } : {}),
    };
  }
  if (opts.controllers || opts.isActiveMatch) {
    st.matchConfig = {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 6301,
      archetype: "open_no_mans_land",
      symmetry: "mirror",
      ...(opts.controllers ? { controllers: opts.controllers } : {}),
    };
  }
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: {
      south: opts.south.length,
      north: opts.north.length,
    },
    initiative: {
      turn: 1,
      standingCounts: { south: opts.south.length, north: opts.north.length },
      rawWinnerSide: "south",
      winnerSide: "south",
      firstActivationSide: "south",
      morpheanMindEligibleSide: null,
      morpheanMindDecided: true,
      morpheanMindLockedUnitId: null,
      decisionMade: true,
      pendingStartOfTurnTasks: [],
    },
    moralePhase: null,
    deployment: null,
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
    sideFirstActivationTaken: { south: false, north: false },
  };
  return st;
}

describe("Milestone M6H.3 — Play-Mode Inspector, Live TOUGH, Explicit AMMUNITION Chips, XD6 Toasts & Post-Roll Heal/Kill Choices", () => {
  it("1. Live TOUGH status resolver (Ready / Spent / Blocked) + PDF artist-initial stripping & AMMUNITION leak prevention", () => {
    // All 12 v1.1 artist-credit initials strip cleanly from keyword strings
    for (const init of PDF_ARTIST_INITIAL_TOKENS) {
      assert.equal(
        stripTrailingArtistInitialToken(`LIMITED POTENTIAL ${init}`),
        "LIMITED POTENTIAL",
        `Should strip trailing ${init}`
      );
      assert.equal(
        stripTrailingArtistInitialToken(`TOUGH ${init}`),
        "TOUGH",
        `Should strip trailing ${init} from TOUGH`
      );
    }
    assert.equal(isAmmunitionModifierKeyword("AMMUNITION (+1 DICE)"), true);
    assert.equal(isAmmunitionModifierKeyword("AMMUNITION (ARMOUR PIERCING)"), true);
    assert.equal(isAmmunitionModifierKeyword("TOUGH"), false);

    // Alchemical Ammunition must NEVER leak into unit keywords
    const azebAmmo = makeUnit({
      id: "az1",
      code: "AZ",
      name: "Azeb Jezzail",
      side: "south",
      modelId: "md_azeb",
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      equipmentIds: ["eq_jezzail", "eq_alchemicalammunition", "eq_combathelmet", "eq_gasmask"],
      extraKeywords: ["LIMITED POTENTIAL MK", "TOUGH VP"],
    });
    const effKws = resolveEffectiveUnitKeywords(
      null,
      ruleset.catalog,
      IRON_SULTANATE_FACTION_IDS.base,
      azebAmmo
    );
    assert.equal(
      [...effKws].some((k) => /^AMMUNITION/i.test(k)),
      false,
      "AMMUNITION (...) must never leak into resolveEffectiveUnitKeywords"
    );
    assert.ok(effKws.has("LIMITED POTENTIAL"), "Trailing MK stripped cleanly");
    assert.ok(effKws.has("NEGATE SHRAPNEL"), "Combat Helmet grants NEGATE SHRAPNEL");
    assert.ok(effKws.has("NEGATE GAS"), "Gas Mask grants NEGATE GAS");

    // Elixir of Al-Khidr grants TOUGH on living model, blocked on ARTIFICIAL model
    const livingAlch = makeUnit({
      id: "alch_live",
      code: "AL",
      name: "Jabirean Alchemist",
      side: "south",
      modelId: "md_jabireanalchemist",
      factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      equipmentIds: ["eq_elixirofalkhidr"],
    });
    const livingTough = resolveUnitToughStatus(
      null,
      ruleset.catalog,
      IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      livingAlch,
      { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] }
    );
    assert.equal(livingTough.status, "ready");
    assert.ok(livingTough.sources.includes("Elixir of Al-Khidr"));

    const livingSpent = resolveUnitToughStatus(
      null,
      ruleset.catalog,
      IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      livingAlch,
      { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: ["tough_spent"] }
    );
    assert.equal(livingSpent.status, "spent");

    const homunculusElixir = makeUnit({
      id: "hom_elix",
      code: "HM",
      name: "Takwin Homunculus",
      side: "south",
      modelId: "md_homunculus",
      factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      equipmentIds: ["eq_elixirofalkhidr"],
    });
    const homTough = resolveUnitToughStatus(
      null,
      ruleset.catalog,
      IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      homunculusElixir
    );
    assert.equal(homTough.status, "blocked");
    assert.match(homTough.blockerReason ?? "", /ARTIFICIAL/i);

    // Memento Mori blocks TOUGH (e.g. War Prophet carrying Saint's Reliquary)
    const prophet = makeUnit({
      id: "wp_mm",
      code: "WP",
      name: "War Prophet",
      side: "south",
      modelId: "md_warprophet",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_saintsreliquary"],
    });
    const mmTough = resolveUnitToughStatus(
      null,
      ruleset.catalog,
      "fc_trenchpilgrim",
      prophet
    );
    assert.equal(mmTough.status, "blocked");
    assert.match(mmTough.blockerReason ?? "", /Memento Mori/i);

    // Body of Gold / GOLEM blocks TOUGH (e.g. Praetor with Body of Gold)
    const goldPraetor = makeUnit({
      id: "pr_gold",
      code: "PR",
      name: "Praetor (Body of Gold)",
      side: "south",
      modelId: "md_praetor",
      factionId: COURT_SIN_FACTION_IDS.greed,
      upgradeIds: ["up_goetic_greed_bodyofgold"],
    });
    const golemTough = resolveUnitToughStatus(
      null,
      ruleset.catalog,
      COURT_SIN_FACTION_IDS.greed,
      goldPraetor
    );
    assert.equal(golemTough.status, "blocked");
    assert.match(golemTough.blockerReason ?? "", /Body of Gold|GOLEM/i);
  });

  it("2. Play-Mode Inspector layout order, live TOUGH pill, tiered deduplicated keywords, grouped Battlekit, collapsed Campaign drawer & XcomHoverCard TOUGH badge", () => {
    const harness = installDomHarnessFromIndexHtml();
    try {
      const praetor = makeUnit({
        id: "pr1",
        code: "PR",
        name: "Praetor",
        side: "south",
        modelId: "md_praetor",
        factionId: COURT_SIN_FACTION_IDS.sloth,
        equipmentIds: [
          "eq_serpentassaultgun",
          "eq_greatsword",
          "eq_fraggrenades",
          "eq_reinforcedarmour",
          "eq_alchemicalammunition",
          "eq_combathelmet",
          "eq_gasmask",
        ],
        abilityIds: ["ab_recreation"], // Campaign bookkeeping-only row
        extraKeywords: ["SKIRMISHER", "FIRETEAM", "LIMITED POTENTIAL MK"],
      });
      const enemy = makeUnit({
        id: "en1",
        code: "EN",
        name: "Tough Target",
        side: "north",
        modelId: "md_anointedheavyinfantry",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_shroudofbalak"],
      });
      const st = makeBoardState({
        southFaction: COURT_SIN_FACTION_IDS.sloth,
        northFaction: "fc_hereticlegion",
        south: [{ profile: praetor, x: 10, y: 10, flags: ["down", "dug_in"] }],
        north: [{ profile: enemy, x: 18, y: 10 }],
        isActiveMatch: true,
      });

      const store = new EngineStore(ruleset);
      store.replaceMatchState(st);
      const sidebarRoot = harness.body.querySelector("#inspector-sidebar")! as unknown as HTMLElement;
      new RightSidebar(sidebarRoot, store, {
        onToast: () => {},
        onOpenPasteModal: () => {},
      });
      store.selectUnit(praetor.id);

      const sidebarStub = harness.body.querySelector("#inspector-sidebar")!;
      const body = sidebarStub.querySelector("#rs-inspector-body")!;
      const sectionOrder = body.children
        .map((el) => el.getAttribute("data-ds-section") || el.id)
        .filter(Boolean);

      const kwIdx = sectionOrder.indexOf("keywords");
      const markersIdx = sectionOrder.indexOf("markers-status");
      const kitIdx = sectionOrder.indexOf("battlekit");
      const abIdx = sectionOrder.indexOf("abilities");
      const campIdx = sectionOrder.indexOf("campaign");
      const sbIdx = sectionOrder.indexOf("ui-sandbox-drawer");

      assert.ok(markersIdx < kwIdx && kwIdx < kitIdx, `Keywords (${kwIdx}) must sit between Markers (${markersIdx}) and Battlekit (${kitIdx})`);
      assert.ok(kitIdx < abIdx && abIdx < campIdx && campIdx < sbIdx, "Order must be Battlekit -> Abilities & Goetic -> Campaign -> Sandbox drawer");

      // Live TOUGH pill toggles Ready -> SPENT in-place
      const toughPill = sidebarStub.querySelector("#ui-ds-tough-pill")!;
      assert.ok(toughPill, "Expected live 🛡 TOUGH pill");
      assert.equal(toughPill.getAttribute("data-tough-state"), "ready");
      assert.ok(toughPill.textContent.includes("🛡 TOUGH"));

      store.toggleUnitFlag(praetor.id, "tough_spent");
      assert.equal(toughPill.getAttribute("data-tough-state"), "spent");
      assert.ok(toughPill.textContent.includes("🛡 TOUGH (SPENT)"));

      // Active status pills visible inline next to + Flags
      const activeStatusText = sidebarStub.querySelector("#ui-unit-active-flags")?.textContent ?? "";
      assert.ok(activeStatusText.includes("Down"), "Down status pill visible inline");
      assert.ok(activeStatusText.includes("Dug In"), "Dug In status pill visible inline");

      // Tiered & strictly deduplicated keywords: no AMMUNITION leak, no duplicate across tiers, implied NEGATE HEAVY + NEGATE FIRE, v0.1 tags on SKIRMISHER/FIRETEAM
      const combatTier = sidebarStub.querySelector(".ds-kw-tier-combat")!;
      const taxTier = sidebarStub.querySelector(".ds-kw-tier-taxonomy")!;
      const combatTexts = [...combatTier.querySelectorAll("button")].map((b) => b.textContent.trim());
      const taxTexts = [...taxTier.querySelectorAll("button")].map((b) => b.textContent.trim());
      assert.equal([...combatTexts, ...taxTexts].some((t) => /AMMUNITION/i.test(t)), false, "Zero AMMUNITION leak into Inspector Keywords");
      assert.ok(combatTexts.some((t) => t.includes("NEGATE HEAVY")), "STRONG implies NEGATE HEAVY");
      assert.ok(combatTexts.some((t) => t.includes("NEGATE FIRE")), "DEMONIC implies NEGATE FIRE");
      assert.ok(combatTexts.some((t) => t.includes("SKIRMISHER") && t.includes("⚠ v0.1")), "SKIRMISHER badged ⚠ v0.1");
      assert.ok(combatTexts.some((t) => t.includes("FIRETEAM") && !t.includes("⚠ v0.1")), "FIRETEAM graduated from ⚠ v0.1 in M8A.2");
      assert.ok(taxTexts.some((t) => t.includes("LIMITED POTENTIAL") && !t.includes("MK")), "Artist initial MK stripped");
      const combatSet = new Set(combatTexts);
      for (const tt of taxTexts) {
        assert.equal(combatSet.has(tt), false, `Keyword "${tt}" must not appear in both tiers`);
      }

      // Battlekit grouped in Play-Mode order (Ranged -> Melee -> Grenades -> Armour & Shields -> Equipment)
      const groups = [...sidebarStub.querySelectorAll("[data-ds-kit-group]")].map((g) =>
        g.getAttribute("data-ds-kit-group")
      );
      assert.deepEqual(groups, ["Ranged", "Melee", "Grenades", "Armour & Shields", "Equipment"]);

      // Top ✎ Edit Kit hidden during active non-referee match
      assert.equal(
        sidebarStub.querySelector("#ui-ds-edit-kit-btn")?.classList.contains("hidden"),
        true,
        "Top ✎ Edit Kit hidden during active non-referee match"
      );

      // 📋 Campaign (1) drawer starts collapsed during active match
      const campSection = sidebarStub.querySelector('[data-ds-section="campaign"]')!;
      assert.equal(campSection.getAttribute("data-open"), "false");
      assert.equal(sidebarStub.querySelector("#ui-ds-campaign-body")?.classList.contains("hidden"), true);

      // XcomHoverCard mirrors live 🛡 TOUGH (Ready -> SPENT)
      const stage = harness.body.querySelector("#canvas-stage")! as unknown as HTMLElement;
      const xcom = new XcomHoverCard(stage);
      const gun = extractUnitCombatActions(store.getState(), ruleset, praetor.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === "eq_serpentassaultgun"
      )!;
      const prevReady = buildCombatPreviewContext({
        state: store.getState(),
        ruleset,
        attackerId: praetor.id,
        action: gun,
        targetUnitId: enemy.id,
      })!;
      xcom.update({ x: 300, y: 300 }, prevReady);
      assert.equal(
        xcom.getRootEl().querySelector('[data-xcom-tough-state="ready"]')?.textContent.trim(),
        "🛡 TOUGH"
      );

      store.toggleUnitFlag(enemy.id, "tough_spent");
      const prevSpent = buildCombatPreviewContext({
        state: store.getState(),
        ruleset,
        attackerId: praetor.id,
        action: gun,
        targetUnitId: enemy.id,
      })!;
      xcom.update({ x: 300, y: 300 }, prevSpent);
      assert.equal(
        xcom.getRootEl().querySelector('[data-xcom-tough-state="spent"]')?.textContent.trim(),
        "🛡 TOUGH (SPENT)"
      );
    } finally {
      harness.cleanup();
    }
  });

  it("3. Explicit AMMUNITION modifier chip attribution (Alchemical, Tracer, Corrosive, AP Bullets, Incendiary, Dum-Dum) & rolled XD6 toast formatter", () => {
    const armouredFoe = makeUnit({
      id: "foe_arm",
      code: "AR",
      name: "Armoured Foe",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_reinforcedarmour"],
      armour: -2,
    });

    // A) Alchemical Ammunition (+1D Hit) -> `Alchemical Ammo +1D`, NOT `Weapon (Jezzail) +1D`
    const azebAlch = makeUnit({
      id: "az_alch",
      code: "AZ",
      name: "Azeb Alchem",
      side: "south",
      modelId: "md_azeb",
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      equipmentIds: ["eq_jezzail", "eq_alchemicalammunition"],
    });
    const stAlch = makeBoardState({
      southFaction: IRON_SULTANATE_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      south: [{ profile: azebAlch, x: 10, y: 10 }],
      north: [{ profile: armouredFoe, x: 16, y: 10 }],
    });
    const jezAct = extractUnitCombatActions(stAlch, ruleset, azebAlch.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_jezzail"
    )!;
    const prevAlch = buildCombatPreviewContext({
      state: stAlch,
      ruleset,
      attackerId: azebAlch.id,
      action: jezAct,
      targetUnitId: armouredFoe.id,
    })!;
    const partAlch = partitionCombatModifiers(prevAlch);
    assert.ok(
      partAlch.hitChips.some((c) => c.label === "Alchemical Ammo +1D"),
      `Expected "Alchemical Ammo +1D", got: ${partAlch.hitChips.map((c) => c.label).join(", ")}`
    );
    assert.equal(
      partAlch.hitChips.some((c) => /Weapon \(Jezzail\)/i.test(c.label)),
      false,
      "Alchemical Ammo +1D must not be attributed to Weapon (Jezzail)"
    );

    // B) Corrosive Ammunition -> `AP +1 (Corrosive Ammo)` preserving flatInjurySum === netFlatMod
    const azebCorr = makeUnit({
      id: "az_corr",
      code: "AC",
      name: "Azeb Corrosive",
      side: "south",
      modelId: "md_azeb",
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      equipmentIds: ["eq_jezzail", "eq_corrosiveammunition"],
    });
    const stCorr = makeBoardState({
      southFaction: IRON_SULTANATE_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      south: [{ profile: azebCorr, x: 10, y: 10 }],
      north: [{ profile: armouredFoe, x: 16, y: 10 }],
    });
    const corrAct = extractUnitCombatActions(stCorr, ruleset, azebCorr.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_jezzail"
    )!;
    const prevCorr = buildCombatPreviewContext({
      state: stCorr,
      ruleset,
      attackerId: azebCorr.id,
      action: corrAct,
      targetUnitId: armouredFoe.id,
    })!;
    const partCorr = partitionCombatModifiers(prevCorr);
    assert.ok(
      partCorr.injuryChips.some((c) => c.label === "AP +1 (Corrosive Ammo)"),
      `Expected "AP +1 (Corrosive Ammo)", got: ${partCorr.injuryChips.map((c) => c.label).join(", ")}`
    );
    assert.equal(partCorr.flatInjurySum, partCorr.netFlatMod);

    // C) Tracer Bullets, AP Bullets, Incendiary Ammo, Dum-Dum Bullets
    const checkBoundAmmoChip = (
      ammoId: string,
      bucket: "hitChips" | "injuryChips",
      expectedLabel: string
    ) => {
      const shooter = makeUnit({
        id: `sh_${ammoId}`,
        code: "SH",
        name: "Yeoman",
        side: "south",
        modelId: "md_yeoman",
        factionId: NEW_ANTIOCH_FACTION_IDS.base,
        equipmentIds: ["eq_boltactionrifle", ammoId],
      });
      const st = makeBoardState({
        southFaction: NEW_ANTIOCH_FACTION_IDS.base,
        northFaction: "fc_hereticlegion",
        south: [{ profile: shooter, x: 10, y: 10, boundAmmunition: { eq_boltactionrifle: ammoId } }],
        north: [{ profile: armouredFoe, x: 16, y: 10 }],
      });
      const act = extractUnitCombatActions(st, ruleset, shooter.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === "eq_boltactionrifle"
      )!;
      const prev = buildCombatPreviewContext({
        state: st,
        ruleset,
        attackerId: shooter.id,
        action: act,
        targetUnitId: armouredFoe.id,
      })!;
      const part = partitionCombatModifiers(prev);
      assert.ok(
        part[bucket].some((c) => c.label === expectedLabel),
        `Expected "${expectedLabel}" in ${bucket}, got: ${part[bucket].map((c) => c.label).join(", ")}`
      );
      assert.equal(part.flatInjurySum, part.netFlatMod);
    };

    checkBoundAmmoChip("eq_tracerbullets", "hitChips", "Tracer Bullets +1D");
    checkBoundAmmoChip("eq_armourpiercingbullets", "injuryChips", "AP Bullets +1");
    checkBoundAmmoChip("eq_incendiaryammunition", "injuryChips", "Incendiary Ammo (FIRE)");
    checkBoundAmmoChip("eq_dumdumbullets", "injuryChips", "Dum-Dum Bullets (CRIT)");

    // D) Shared rolled XD6 toast formatter
    assert.equal(
      formatDiceRollBreakdown({
        allDice: [
          { value: 1, kept: true },
          { value: 2, kept: true },
        ],
        netDiceDiff: 0,
        total: 3,
      }),
      "2D6 [1, 2] → 3"
    );
    assert.equal(
      formatDiceRollBreakdown({
        allDice: [
          { value: 5, kept: true },
          { value: 3, kept: true },
          { value: 1, kept: false },
        ],
        netDiceDiff: 1,
        total: 8,
      }),
      "3D6 (+1D) [5, 3, 1] → 8"
    );
    assert.equal(
      formatDiceRollBreakdown({
        allDice: [
          { value: 6, kept: false },
          { value: 4, kept: true },
          { value: 2, kept: true },
        ],
        netDiceDiff: -1,
        total: 6,
      }),
      "3D6 (-1D) [6, 4, 2] → 6"
    );
    assert.equal(
      formatDiceRollBreakdown({
        allDice: [
          { value: 6, kept: true },
          { value: 5, kept: true },
          { value: 2, kept: true },
        ],
        netDiceDiff: 0,
        total: 13,
        mode: "deadly",
      }),
      "3D6 Deadly [6, 5, 2] → 13"
    );

    // E) Verify Combat miss, Stunt climb, and Retreat Free Strike toasts include rolled XD6 faces
    const missRes = startMultiStepCombatSubAttack({
      state: stAlch,
      ruleset,
      attackerId: azebAlch.id,
      action: jezAct,
      targetUnitId: armouredFoe.id,
      manualActionDice: [2, 1, 1],
    });
    assert.match(missRes.toastMessage, /3D6 \[\d, \d, \d\]|3D6 \([+-]1D\) \[\d, \d, \d\]|\[2, 1, 1\]/);

    const climbRes = executeV1SheerClimb(
      stAlch,
      ruleset,
      azebAlch.id,
      {
        terrainId: "t1",
        terrainLabel: "Wall",
        climbHeight: 3,
        lowerZ: 0,
        upperZ: 3,
        wallBasePoint: { x: 12, y: 10 },
      },
      { manualActionDice: [4, 5] }
    )!;
    assert.match(climbRes.summary, /2D6 \[5, 4\] → 9/);

    // Retreat Free Strike summary includes rolled XD6 faces
    const stFs = makeBoardState({
      southFaction: NEW_ANTIOCH_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      south: [
        {
          profile: makeUnit({
            id: "ret_u",
            code: "RT",
            name: "Yeoman",
            side: "south",
            modelId: "md_yeoman",
            factionId: NEW_ANTIOCH_FACTION_IDS.base,
            equipmentIds: ["eq_sword"],
          }),
          x: 10,
          y: 10,
        },
      ],
      north: [
        {
          profile: makeUnit({
            id: "stk_u",
            code: "ST",
            name: "Trooper",
            side: "north",
            modelId: "md_heretictrooper",
            factionId: "fc_hereticlegion",
            equipmentIds: ["eq_sword"],
          }),
          x: 11.4,
          y: 10,
        },
      ],
    });
    const fsAct = extractUnitCombatActions(stFs, ruleset, "stk_u", {
      freeStrikeOnly: true,
      ignoreActivationLocks: true,
    })[0]!;
    const fsRes = resolveSingleRetreatFreeStrike({
      draft: structuredClone(stFs),
      ruleset,
      retreatingUnitId: "ret_u",
      strike: {
        strikerId: "stk_u",
        strikerCode: "ST",
        strikerName: "Trooper",
        actionKey: fsAct.actionKey,
        weaponLabel: fsAct.shortLabel,
        subAttackIndex: 1,
        subAttackTotal: 1,
      },
      manualActionDice: [1, 2],
    });
    assert.match(fsRes.outcomeSummary, /2D6 \[2, 1\] → 3/);
  });

  it("4. Post-roll D3 Heal/Stand-Up Allocator (Arise and be Healed! & 'Ilm al-Mīzān), School of Medicine (1-Blood + 3 branches), strict v1.1 Treat, Gift [Keep], & Ammunition Sacrament", () => {
    // A) 'Ilm al-Mīzān ACTION (`Al-inbīq Kit`) + shared Holy Water of Lalibela (+1D) + D3 split + Stand Up allocator
    const alchemist = makeUnit({
      id: "alch_mizan",
      code: "AL",
      name: "Jabirean Alchemist",
      side: "south",
      modelId: "md_jabireanalchemist",
      factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      equipmentIds: ["eq_alinbqkit", "eq_holywateroflalibela", "eq_tabot"],
      abilityIds: ["ab_schoolofmedicine"],
    });
    const homunculus = makeUnit({
      id: "hom_1",
      code: "HM",
      name: "Takwin Homunculus",
      side: "south",
      modelId: "md_homunculus",
      factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
    });
    const enemyFar = makeUnit({
      id: "en_far",
      code: "EF",
      name: "Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    let stSul = makeBoardState({
      southFaction: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
      northFaction: "fc_hereticlegion",
      south: [
        { profile: alchemist, x: 10, y: 10 },
        {
          profile: homunculus,
          x: 11.4,
          y: 10,
          flags: ["down"],
          markers: { blood: 2, infection: 2 },
        },
      ],
      north: [{ profile: enemyFar, x: 24, y: 10 }],
    });
    stSul = applyMatchAction(stSul, { type: "start_activation", side: "south", unitId: alchemist.id }, ruleset).state;

    const spOpts = extractUnitSpecialActions(stSul, ruleset, alchemist.id);
    const mizanOpt = spOpts.find((o) => o.actionId === "ilm_al_mizan");
    const medOpt = spOpts.find((o) => o.actionId === "school_of_medicine");
    assert.ok(mizanOpt?.enabled, "'Ilm al-Mīzān must be extracted and enabled");
    assert.equal(mizanOpt.baseDiceMod, 1, "Holy Water of Lalibela grants +1D to 'Ilm al-Mīzān");
    assert.ok(medOpt?.enabled, "School of Medicine must be extracted and enabled");
    assert.equal(medOpt.baseDiceMod, 2, "School of Medicine (+1D) + Holy Water (+1D) = +2D");

    // Trigger 'Ilm al-Mīzān with D3 = 2 -> pauses in D3 allocator!
    const mizanDecl = applyMatchAction(
      stSul,
      {
        type: "unit_special_action",
        side: "south",
        unitId: alchemist.id,
        actionId: "ilm_al_mizan",
        targetUnitId: homunculus.id,
        manualActionDice: [5, 4, 2],
        manualD3Roll: 2,
      },
      ruleset
    );
    assert.equal(mizanDecl.ok, true);
    assert.match(mizanDecl.summary, /3D6 \(\+1D\) \[5, 4, 2\] → 9/);
    const pendingMizan = getPendingSpecialChoice(mizanDecl.state);
    assert.ok(pendingMizan?.d3Allocator, "Expected post-roll D3 allocator for 'Ilm al-Mīzān");
    assert.equal(pendingMizan.d3Allocator.d3Roll, 2);
    assert.equal(pendingMizan.d3Allocator.canStandUp, true);
    assert.equal(pendingMizan.d3Allocator.removableBlood, 2);
    assert.equal(pendingMizan.d3Allocator.removableInfection, 2);

    // Choose split: 1 Blood + 1 Infection (<= D3=2) + Stand Up; triggers Tabot +1 Blessing once!
    const mizanCommit = applyMatchAction(
      mizanDecl.state,
      {
        type: "resolve_special_choice",
        side: "south",
        reactionId: pendingMizan.reactionId,
        choice: "d3_allocate",
        standUp: true,
        removeBlood: 1,
        removeInfection: 1,
      },
      ruleset
    );
    assert.equal(mizanCommit.ok, true);
    assert.equal(mizanCommit.state.units[homunculus.id]!.flags.includes("down"), false);
    assert.equal(mizanCommit.state.units[homunculus.id]!.markers.blood, 1);
    assert.equal(mizanCommit.state.units[homunculus.id]!.markers.infection, 1);
    assert.equal(mizanCommit.state.units[alchemist.id]!.markers.blessing, 1, "Tabot awarded +1 Blessing once");

    // B) School of Medicine: 1 Blood + 1 Infection + Down -> pauses with ALL 3 branches (including 1-Blood eligibility!)
    const stMedBase = structuredClone(mizanCommit.state);
    stMedBase.units[homunculus.id]!.flags.push("down");
    const medDecl = applyMatchAction(
      stMedBase,
      {
        type: "unit_special_action",
        side: "south",
        unitId: alchemist.id,
        actionId: "school_of_medicine",
        targetUnitId: homunculus.id,
        manualActionDice: [6, 5, 2, 1],
      },
      ruleset
    );
    assert.equal(medDecl.ok, true);
    const pendingMed = getPendingSpecialChoice(medDecl.state);
    assert.ok(pendingMed, "School of Medicine pauses when 2+ branches apply");
    assert.deepEqual(
      pendingMed.options.map((o) => o.choiceId),
      ["remove_blood_2", "remove_infection", "stand_up"],
      "School of Medicine exposes all 3 branches even when target has only 1 Blood Marker"
    );
    const medCommit = applyMatchAction(
      medDecl.state,
      {
        type: "resolve_special_choice",
        side: "south",
        reactionId: pendingMed.reactionId,
        choice: "remove_blood_2",
      },
      ruleset
    );
    assert.equal(medCommit.state.units[homunculus.id]!.markers.blood ?? 0, 0, "1-Blood target healed cleanly to 0");

    // C) Bot controller auto-resolves Arise and be Healed! in 1 step without pausing
    const clericBot = makeUnit({
      id: "cl_bot",
      code: "CL",
      name: "Trench Cleric",
      side: "north",
      modelId: "md_trenchcleric",
      factionId: NEW_ANTIOCH_FACTION_IDS.base,
      abilityIds: ["ab_ariseandbehealed"],
    });
    let stBot = makeBoardState({
      southFaction: "fc_hereticlegion",
      northFaction: NEW_ANTIOCH_FACTION_IDS.base,
      south: [{ profile: enemyFar, x: 24, y: 10 }],
      north: [{ profile: clericBot, x: 10, y: 10, flags: ["down"], markers: { blood: 2 } }],
      controllers: { south: "human", north: "ai" },
    });
    stBot.activeSide = "north";
    stBot.scenarioState!.initiative.firstActivationSide = "north";
    stBot = applyMatchAction(stBot, { type: "start_activation", side: "north", unitId: clericBot.id }, ruleset).state;
    const botRes = applyMatchAction(
      stBot,
      {
        type: "unit_special_action",
        side: "north",
        unitId: clericBot.id,
        actionId: "arise_and_be_healed",
        targetUnitId: clericBot.id,
        manualActionDice: [6, 5],
        manualD3Roll: 2,
      },
      ruleset
    );
    assert.equal(botRes.ok, true);
    assert.equal(botRes.state.pendingReaction ?? null, null, "Bot controller must auto-apply D3 heal in 1 click without pausing");
    assert.equal(botRes.state.units[clericBot.id]!.flags.includes("down"), false);
    assert.equal(botRes.state.units[clericBot.id]!.markers.blood ?? 0, 0);

    // D) Strict v1.1 Treat ACTION (2 branches ONLY: Blood + Stand Up — never Infection)
    const medic = makeUnit({
      id: "med1",
      code: "MD",
      name: "Combat Medic",
      side: "south",
      modelId: "md_combatmedic",
      factionId: NEW_ANTIOCH_FACTION_IDS.base,
      equipmentIds: ["eq_medikit"],
    });
    const woundedAlly = makeUnit({
      id: "wa1",
      code: "WA",
      name: "Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: NEW_ANTIOCH_FACTION_IDS.base,
    });
    let stTreat = makeBoardState({
      southFaction: NEW_ANTIOCH_FACTION_IDS.base,
      northFaction: "fc_hereticlegion",
      south: [
        { profile: medic, x: 10, y: 10 },
        { profile: woundedAlly, x: 11.4, y: 10, flags: ["down"], markers: { blood: 1, infection: 2 } },
      ],
      north: [{ profile: enemyFar, x: 24, y: 10 }],
    });
    stTreat = applyMatchAction(stTreat, { type: "start_activation", side: "south", unitId: medic.id }, ruleset).state;
    const treatRes = applyMatchAction(
      stTreat,
      {
        type: "unit_special_action",
        side: "south",
        unitId: medic.id,
        actionId: "treat",
        targetUnitId: woundedAlly.id,
        manualActionDice: [6, 5, 4, 3],
      },
      ruleset
    );
    const pendingTreat = getPendingSpecialChoice(treatRes.state);
    assert.deepEqual(
      pendingTreat?.options.map((o) => o.choiceId),
      ["remove_blood", "stand_up"],
      "Medi-kit Treat ACTION must stay strictly v1.1 (2 branches only)"
    );

    // E) Gift of the Sacrament exposes [Blood], [Infect], [Keep]; Ammunition Sacrament display name fixed
    const prophetGift = makeUnit({
      id: "lp1",
      code: "LP",
      name: "Lazarist Prophet",
      side: "south",
      modelId: "md_lazaristprophet",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
    });
    let stGift = makeBoardState({
      southFaction: "fc_trenchpilgrim_fv_processionofthesacredaffliction",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: prophetGift, x: 10, y: 10, markers: { blood: 2, infection: 2 } },
      ],
      north: [{ profile: enemyFar, x: 24, y: 10 }],
    });
    stGift = applyMatchAction(stGift, { type: "start_activation", side: "south", unitId: prophetGift.id }, ruleset).state;
    const giftRes = applyMatchAction(
      stGift,
      {
        type: "unit_special_action",
        side: "south",
        unitId: prophetGift.id,
        actionId: "gift_of_the_sacrament",
        targetUnitId: prophetGift.id,
        manualActionDice: [5, 5],
      },
      ruleset
    );
    const pendingGift = getPendingSpecialChoice(giftRes.state);
    assert.deepEqual(
      pendingGift?.options.map((o) => o.choiceId),
      ["blood", "infection", "keep"]
    );
    const giftKeep = applyMatchAction(
      giftRes.state,
      {
        type: "resolve_special_choice",
        side: "south",
        reactionId: pendingGift!.reactionId,
        choice: "keep",
      },
      ruleset
    );
    assert.equal(giftKeep.state.units[prophetGift.id]!.markers.blood, 2);
    assert.equal(
      giftKeep.state.units[prophetGift.id]!.markers.infection,
      3,
      "2 starting Infection + 1 Start-of-Activation spread = 3, all kept untouched by [Keep]"
    );
    assert.equal(getSpecialActionDisplayName("ammunition_sacrament"), "Ammunition Sacrament");
  });

  it("5. Step 3 combat_post_damage Pilgrims Melee Kill Choices (Knightly Code + Blessed Millstone) with sequential drain & UI D3 allocator / ☣ Infect stepper", () => {
    // A) Co-existing Blessed Millstone + Knightly Code on Leper-Knight slaying an ELITE enemy with wounded ally <=3"
    const leperKnight = makeUnit({
      id: "lk1",
      code: "LK",
      name: "Leper-Knight",
      side: "south",
      modelId: "md_leperknight",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      equipmentIds: ["eq_greatsword", "eq_blessedmillstone"],
      abilityIds: ["ab_knightlycode"],
    });
    const woundedPilgrim = makeUnit({
      id: "wp_ally",
      code: "PA",
      name: "Stigmatic Nun",
      side: "south",
      modelId: "md_stigmaticnun",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
    });
    const eliteFoe = makeUnit({
      id: "el_foe",
      code: "EF",
      name: "Heretic Priest",
      side: "north",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      armour: 0,
    });

    let stKill = makeBoardState({
      southFaction: "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: leperKnight, x: 10, y: 10, markers: { blood: 1 } },
        { profile: woundedPilgrim, x: 10, y: 12, markers: { blood: 2 } },
      ],
      north: [{ profile: eliteFoe, x: 11.4, y: 10, flags: ["tough_spent"] }],
    });
    stKill = applyMatchAction(stKill, { type: "start_activation", side: "south", unitId: leperKnight.id }, ruleset).state;

    const gsAct = extractUnitCombatActions(stKill, ruleset, leperKnight.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_greatsword"
    )!;
    const step1 = startMultiStepCombatSubAttack({
      state: stKill,
      ruleset,
      attackerId: leperKnight.id,
      action: gsAct,
      targetUnitId: eliteFoe.id,
      manualActionDice: [6, 5, 4, 3],
      manualInjuryDice: [6, 6], // Guaranteed OoA on 0-armour Priest
    });
    assert.equal(step1.stage, "combat_post_damage", "Melee kill with Blessed Millstone + 2+ Knightly Code choices pauses in Step 3");
    const pd1 = getPendingCombatPostDamage(step1.state)!;
    assert.equal(pd1.payload.blessedMillstoneEligible, true);
    assert.equal(pd1.payload.knightlyCodeEligible, true);
    assert.equal(pd1.payload.knightlyCodeCanGainSelfBlessing, true);
    assert.equal(pd1.payload.knightlyCodeWoundedAllies?.length, 2);

    // Resolve Blessed Millstone FIRST (keep) -> must stay in combat_post_damage for Knightly Code before finalizing!
    const afterMill = resolveMultiStepCombatPostDamage({
      state: step1.state,
      ruleset,
      reactionId: pd1.reactionId,
      blessedMillstoneChoice: "keep",
    });
    assert.equal(afterMill.stage, "combat_post_damage", "Sequential Step 3 drain must stay in combat_post_damage until Knightly Code is resolved");
    assert.equal(afterMill.state.units[leperKnight.id]!.flags.includes("millstone_freed"), false);
    const pd2 = getPendingCombatPostDamage(afterMill.state)!;
    assert.equal(pd2.payload.blessedMillstoneEligible, false);
    assert.equal(pd2.payload.knightlyCodeEligible, true);

    // Resolve Knightly Code SECOND (heal_blood on woundedPilgrim) -> finalizes cleanly!
    const afterKc = resolveMultiStepCombatPostDamage({
      state: afterMill.state,
      ruleset,
      reactionId: pd2.reactionId,
      knightlyCodeChoice: { kind: "heal_blood", targetUnitId: woundedPilgrim.id },
    });
    assert.equal(afterKc.stage, "done");
    assert.equal(afterKc.state.pendingReaction, null);
    assert.equal(afterKc.state.units[woundedPilgrim.id]!.markers.blood, 1);

    // B) Knightly Code with ONLY 1 unambiguous option (no ELITE, only 1 wounded ally) auto-applies in 1 click without pausing!
    const nonEliteFoe = makeUnit({
      id: "ne_foe",
      code: "NF",
      name: "Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      armour: 0,
    });
    const lkNoMill = makeUnit({
      id: "lk_nomill",
      code: "LN",
      name: "Leper-Knight",
      side: "south",
      modelId: "md_leperknight",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      equipmentIds: ["eq_greatsword"],
      abilityIds: ["ab_knightlycode"],
    });
    let stAuto = makeBoardState({
      southFaction: "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      northFaction: "fc_hereticlegion",
      south: [{ profile: lkNoMill, x: 10, y: 10, markers: { blood: 2 } }],
      north: [{ profile: nonEliteFoe, x: 11.4, y: 10 }],
    });
    stAuto = applyMatchAction(stAuto, { type: "start_activation", side: "south", unitId: lkNoMill.id }, ruleset).state;
    const gsAuto = extractUnitCombatActions(stAuto, ruleset, lkNoMill.id, { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_greatsword"
    )!;
    const autoKill = startMultiStepCombatSubAttack({
      state: stAuto,
      ruleset,
      attackerId: lkNoMill.id,
      action: gsAuto,
      targetUnitId: nonEliteFoe.id,
      manualActionDice: [6, 5, 4, 3],
      manualInjuryDice: [6, 6],
    });
    assert.equal(autoKill.stage, "done", "1 unambiguous Knightly Code option must auto-apply in 1 click");
    assert.equal(autoKill.state.units[lkNoMill.id]!.markers.blood, 1);

    // C) UI CombatPanel renders ☣ Infect (-1D) stepper in ★ Actions drawer + D3 Heal Allocator bar + Step 3 Millstone/Knightly buttons
    const harness = installDomHarnessFromIndexHtml();
    try {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(step1.state);
      const stage = harness.body.querySelector("#canvas-stage")! as unknown as HTMLElement;
      const panel = new CombatPanel(stage, store, {
        onToast: () => {},
        onTogglesChanged: () => {},
      });
      panel.render();
      assert.ok(
        panel.getRootEl().querySelector('[data-s3-millstone="drop"]'),
        "Step 3 bar must render Drop Millstone button"
      );
      assert.ok(
        panel.getRootEl().querySelector('[data-s3-millstone="keep"]'),
        "Step 3 bar must render Keep Millstone button"
      );

      // Verify ★ Actions pre-roll bar exposes ☣ Infect (-1D) when actor has infectionMarkers > 0
      const clericInf = makeUnit({
        id: "cl_inf",
        code: "CI",
        name: "Cleric",
        side: "south",
        modelId: "md_trenchcleric",
        factionId: NEW_ANTIOCH_FACTION_IDS.base,
        abilityIds: ["ab_ariseandbehealed"],
      });
      let stInf = makeBoardState({
        southFaction: NEW_ANTIOCH_FACTION_IDS.base,
        northFaction: "fc_hereticlegion",
        south: [{ profile: clericInf, x: 10, y: 10, markers: { infection: 2, blood: 1 } }],
        north: [{ profile: nonEliteFoe, x: 24, y: 10 }],
      });
      stInf = applyMatchAction(stInf, { type: "start_activation", side: "south", unitId: clericInf.id }, ruleset).state;
      store.replaceMatchState(stInf);
      panel.openSpecialActionsForUnit(clericInf.id, "arise_and_be_healed");
      assert.ok(
        panel.getRootEl().querySelector("#cbt-sp-infect"),
        "★ Actions pre-roll bar must expose separate ☣ Infect (-1D) stepper when actor has infectionMarkers > 0"
      );
    } finally {
      harness.cleanup();
    }

    // D) drainPendingMultiStepCombat & tacticalAi resolve Step 3 & D3 allocator cleanly without stalling
    const drainedStep3 = drainPendingMultiStepCombat(step1.state, ruleset);
    assert.equal(drainedStep3.pendingReaction, null, "drainPendingMultiStepCombat clears co-existing Millstone + Knightly Code");
    assert.equal(drainedStep3.units[leperKnight.id]!.flags.includes("millstone_freed"), true);

    const botStep3Decision = chooseNextMatchAction(step1.state, "south", ruleset, () => 0.5);
    assert.equal(botStep3Decision.packet.type, "resolve_combat_post_damage");
  });

  it("6. All 113/113 Proving Ground tourSteps remain valid & 0 circular imports across src/rulesets/v1_0/** and src/importers/**", () => {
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
    assert.equal(totalSteps, 113, "Expected all 113 Proving Ground tourSteps intact");

    // Acyclic import graph verification across src/rulesets/v1_0/** (excluding root index.ts re-export barrel) and src/importers/**
    const roots = [
      path.resolve("src/rulesets/v1_0"),
      path.resolve("src/importers"),
    ];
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
        const raw = m[1];
        const base = path.resolve(path.dirname(file), raw);
        const candidates = [
          base,
          `${base}.ts`,
          path.join(base, "index.ts"),
        ];
        const hit = candidates.find((c) => fileSet.has(c));
        if (hit) deps.push(hit);
      }
      adj.set(path.resolve(file), deps);
    }

    const color = new Map<string, number>();
    const cycles: string[] = [];
    const dfs = (u: string, stack: string[]) => {
      color.set(u, 1);
      for (const v of adj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          cycles.push([...stack.slice(stack.indexOf(v)), v].map((p) => path.basename(p)).join(" -> "));
        } else if (c === 0) {
          dfs(v, [...stack, v]);
        }
      }
      color.set(u, 2);
    };
    for (const f of fileSet) {
      if ((color.get(f) ?? 0) === 0) dfs(f, [f]);
    }
    assert.deepEqual(cycles, [], `Circular imports detected: ${cycles.join("; ")}`);
  });
});
