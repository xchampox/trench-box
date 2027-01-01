import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  autoDeployRemainingUnits,
  getAwaitingSide,
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Point2D,
  RollLogEntry,
  Side,
  UnitLoadoutEntryRef,
  UnitLoadoutEquipmentRef,
  UnitProfile,
} from "../src/engine/types";
import {
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  stagedModelToDeployUnit,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildProvingGroundMatchState,
  canCastDistinctSpell,
  chooseNextMatchAction,
  computeDashRollModifiers,
  computeStandardMoveAllowance,
  COURT_SIN_FACTION_IDS,
  evaluateActivationEconomy,
  evaluateEndOfActivationCourtTicks,
  evaluateSideMoraleStatus,
  executeCombatSubAttack,
  extractUnitCombatActions,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  measureBaseEdgeDistanceInches,
  resolveEffectiveUnitKeywords,
  unitHasTough,
  unitIgnoresDifficultTerrain,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { PreGameSetupPanel } from "../src/ui/preGameSetupPanel";
import { formatRollLogModeLabel, RightSidebar } from "../src/ui/rightSidebar";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

/* ============================================================================
 * Minimal Self-Contained DOM Harness for UI Tests (MatchSetupModal / Sidebar / HoverCard)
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

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link"]);

function parseAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}

function parseHtmlInto(parent: MiniElement, html: string): void {
  parent.children = [];
  const stack: MiniElement[] = [parent];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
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
      const el = new MiniElement(tag);
      const attrs = parseAttrs(m[3] || "");
      for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, v);
      }
      stack[stack.length - 1].appendChild(el);
      if (m[4] !== "/" && !VOID_TAGS.has(tag)) stack.push(el);
    } else if (m[5]) {
      stack[stack.length - 1]._textParts.push(
        m[5]
          .replaceAll("&amp;", "&")
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&quot;", '"')
      );
    }
  }
}

function selectorMatches(el: MiniElement, sel: string): boolean {
  const s = sel.trim();
  if (!s) return false;
  if (s.includes(",")) return s.split(",").some((p) => selectorMatches(el, p));
  const tokens = s.match(/(#[a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|\[[^\]]+\]|[a-zA-Z][a-zA-Z0-9_-]*)/g);
  if (!tokens) return false;
  for (const tok of tokens) {
    if (tok.startsWith("#")) {
      if (el.id !== tok.slice(1)) return false;
    } else if (tok.startsWith(".")) {
      if (!el.classList.contains(tok.slice(1))) return false;
    } else if (tok.startsWith("[")) {
      const inner = tok.slice(1, -1);
      const eqIdx = inner.indexOf("=");
      if (eqIdx === -1) {
        if (!el.hasAttribute(inner)) return false;
      } else {
        const k = inner.slice(0, eqIdx).trim();
        const v = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
        if (el.getAttribute(k) !== v) return false;
      }
    } else if (el.tagName !== tok.toUpperCase()) {
      return false;
    }
  }
  return true;
}

class MiniElement {
  tagName: string;
  id = "";
  _className = "";
  classList: MiniClassList;
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: MiniElement[] = [];
  parentElement: MiniElement | null = null;
  _textParts: string[] = [];
  _rawHtml = "";
  listeners = new Map<string, Array<(e: unknown) => void>>();
  value = "";
  checked = false;
  disabled = false;
  scrollTop = 0;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new MiniClassList(this);
  }
  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = v;
    this.classList._syncFrom(v);
  }
  get innerHTML(): string {
    return this._rawHtml;
  }
  set innerHTML(v: string) {
    this._rawHtml = v;
    this._textParts = [];
    parseHtmlInto(this, v);
  }
  get textContent(): string {
    return (
      this._textParts.join("") +
      this.children.map((c) => c.textContent).join("")
    );
  }
  set textContent(v: string) {
    this.children = [];
    this._textParts = [String(v ?? "")];
    this._rawHtml = String(v ?? "");
  }
  setAttribute(k: string, v: string): void {
    this.attributes[k] = v;
    if (k === "id") this.id = v;
    else if (k === "class") this.className = v;
    else if (k === "disabled") this.disabled = true;
    else if (k === "checked") this.checked = true;
    else if (k === "value") this.value = v;
    else if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = v;
    }
  }
  getAttribute(k: string): string | null {
    return k in this.attributes ? this.attributes[k] : null;
  }
  hasAttribute(k: string): boolean {
    return k in this.attributes;
  }
  appendChild(child: MiniElement): MiniElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(type, arr.filter((x) => x !== fn));
  }
  click(): void {
    if (this.disabled) return;
    const evt = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} };
    for (const fn of this.listeners.get("click") ?? []) fn(evt);
  }
  querySelector<T = MiniElement>(sel: string): T | null {
    const all = this.querySelectorAll<T>(sel);
    return all[0] ?? null;
  }
  querySelectorAll<T = MiniElement>(sel: string): T[] {
    const out: T[] = [];
    const visit = (node: MiniElement) => {
      for (const ch of node.children) {
        if (selectorMatches(ch, sel)) out.push(ch as unknown as T);
        visit(ch);
      }
    };
    visit(this);
    return out;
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
  closest(sel: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (selectorMatches(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  focus(): void {}
  blur(): void {}
}

function installMiniDom(): { body: MiniElement; cleanup: () => void } {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new MiniElement("body");
  const doc = {
    body,
    activeElement: null,
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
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

function makeRectPoly(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeUnit(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  x: number;
  y: number;
  z?: number;
  baseMm?: number;
  ovalBase?: { widthMm: number; lengthMm: number };
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  move?: number;
  fly?: boolean;
  factionId?: string;
  modelId?: string;
  keywords?: string[];
  equipment?: UnitLoadoutEquipmentRef[];
  abilities?: UnitLoadoutEntryRef[];
  upgrades?: UnitLoadoutEntryRef[];
  advancements?: UnitLoadoutEntryRef[];
  injuries?: UnitLoadoutEntryRef[];
  flags?: string[];
  markers?: Record<string, number>;
}): { profile: UnitProfile; state: MatchState["units"][string] } {
  const kws = opts.keywords ?? [];
  const base = opts.ovalBase
    ? { kind: "oval" as const, ...opts.ovalBase }
    : { kind: "round" as const, mm: opts.baseMm ?? 32 };
  const profile: UnitProfile = {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    unitType: opts.name,
    side: opts.side,
    ...(opts.modelId ? { modelId: opts.modelId } : {}),
    ...(opts.factionId ? { factionId: opts.factionId } : {}),
    base,
    silhouetteHeight: 1.5,
    move: opts.move ?? 6,
    fly: Boolean(opts.fly),
    keywords: kws,
    auras: [],
    stats: {
      rangedDice: opts.rangedDice === undefined ? 0 : opts.rangedDice,
      meleeDice: opts.meleeDice === undefined ? 0 : opts.meleeDice,
      armour: opts.armour ?? 0,
    },
    loadout: {
      equipment: opts.equipment ?? [],
      abilities: opts.abilities ?? [],
      upgrades: opts.upgrades ?? [],
      advancements: opts.advancements ?? [],
      injuries: opts.injuries ?? [],
      keywords: kws.map((k) => ({ id: `kw_${k.toLowerCase()}`, name: k })),
    },
  };
  const state: MatchState["units"][string] = {
    x: opts.x,
    y: opts.y,
    z: opts.z ?? 0,
    rot: 0,
    flags: [...(opts.flags ?? [])],
    markers: { ...(opts.markers ?? {}) },
  };
  return { profile, state };
}

function makeMatchActivationState(
  units: Array<{ profile: UnitProfile; state: MatchState["units"][string] }>,
  opts?: { southFaction?: string; northFaction?: string; provingGround?: boolean }
): MatchState {
  const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  state.rosters.south.faction = opts?.southFaction;
  state.rosters.north.faction = opts?.northFaction;
  for (const u of units) {
    state.rosters[u.profile.side].profiles.push(u.profile);
    state.units[u.profile.id] = u.state;
  }
  state.activeSide = "south";
  state.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    seed: 5201,
    controllers: { south: "human", north: "human" },
    ...(opts?.provingGround ? { provingGround: true } : {}),
  };
  state.scenarioState = {
    phase: "activation",
    startingMoraleCount: {
      south: state.rosters.south.profiles.length,
      north: state.rosters.north.profiles.length,
    },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
  };
  return state;
}

describe("Milestone 5B: Playtest UI Fixes, Auto Activation Ticks & Court/Wrath Passives", () => {
  it("1. renders DEADLY 3D6 vs BLOODBATH 3D6 vs BLOODBATH 4D6 labels, deduplicates XcomHoverCard modifier text, and wires top-right MatchSetupModal Launch CTA", () => {
    // A) Roll label formatter & actual combat execution for DEADLY vs Bloodbath vs DEADLY+Bloodbath
    const mkEntry = (mode: RollLogEntry["mode"], keptCount: number): RollLogEntry => ({
      id: `r_${mode}_${keptCount}`,
      timestamp: 1,
      turn: 1,
      mode,
      actorLabel: "Test",
      diceMod: 0,
      armourMod: 0,
      flatMod: 0,
      allDice: Array.from({ length: keptCount }, () => ({ value: 4, kept: true })),
      keptSum: keptCount * 4,
      total: keptCount * 4,
      outcome: "OUT_OF_ACTION",
      outcomeLabel: "Out of Action",
    });

    assert.equal(formatRollLogModeLabel(mkEntry("injury", 2)), "INJURY 2D6");
    assert.equal(formatRollLogModeLabel(mkEntry("injury", 3)), "DEADLY 3D6");
    assert.equal(formatRollLogModeLabel(mkEntry("bloodbath", 3)), "BLOODBATH 3D6");
    assert.equal(formatRollLogModeLabel(mkEntry("bloodbath", 4)), "BLOODBATH 4D6");

    // Verify executeCombatSubAttack emits exact mode + keptCount for Malebranche Sword (DEADLY) vs Sword/Axe
    const killer = makeUnit({
      id: "s_k",
      code: "PR",
      name: "Praetor",
      side: "south",
      x: 10,
      y: 10,
      meleeDice: 3,
      keywords: ["THE COURT", "DEMONIC", "STRONG"],
      equipment: [
        { id: "eq_malebranchesword", name: "Malebranche Sword" },
        { id: "eq_sword", name: "Sword/Axe" },
      ],
    });
    const victim = makeUnit({
      id: "n_v",
      code: "YT",
      name: "Target",
      side: "north",
      x: 11.4,
      y: 10,
      markers: { blood: 6 },
    });
    const st = makeMatchActivationState([killer, victim]);
    const acts = extractUnitCombatActions(st, v1_0Ruleset, killer.profile.id);
    const deadlyAct = acts.find((a) => a.sourceId === "eq_malebranchesword")!;
    const stdAct = acts.find((a) => a.sourceId === "eq_sword")!;
    assert.ok(deadlyAct && stdAct);

    const deadlyNoBb = executeCombatSubAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: killer.profile.id,
      action: deadlyAct,
      targetUnitId: victim.profile.id,
      manualActionDice: [6, 5],
      perTargetDecisions: { [victim.profile.id]: { useBloodbath: false } },
      rng: () => 0.5,
    })!;
    const deadlyInjRoll = deadlyNoBb.rollLogEntries.find((r) => r.mode !== "action")!;
    assert.equal(deadlyInjRoll.mode, "injury");
    assert.equal(deadlyInjRoll.allDice.filter((d) => d.kept).length, 3);
    assert.equal(formatRollLogModeLabel(deadlyInjRoll), "DEADLY 3D6");

    const stdBb = executeCombatSubAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: killer.profile.id,
      action: stdAct,
      targetUnitId: victim.profile.id,
      manualActionDice: [6, 5],
      perTargetDecisions: { [victim.profile.id]: { useBloodbath: true } },
      rng: () => 0.5,
    })!;
    const stdBbRoll = stdBb.rollLogEntries.find((r) => r.mode !== "action")!;
    assert.equal(stdBbRoll.mode, "bloodbath");
    assert.equal(stdBbRoll.allDice.filter((d) => d.kept).length, 3);
    assert.equal(formatRollLogModeLabel(stdBbRoll), "BLOODBATH 3D6");

    const deadlyBb = executeCombatSubAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: killer.profile.id,
      action: deadlyAct,
      targetUnitId: victim.profile.id,
      manualActionDice: [6, 5],
      perTargetDecisions: { [victim.profile.id]: { useBloodbath: true } },
      rng: () => 0.5,
    })!;
    const deadlyBbRoll = deadlyBb.rollLogEntries.find((r) => r.mode !== "action")!;
    assert.equal(deadlyBbRoll.mode, "bloodbath");
    assert.equal(deadlyBbRoll.allDice.filter((d) => d.kept).length, 4);
    assert.equal(formatRollLogModeLabel(deadlyBbRoll), "BLOODBATH 4D6");

    // B) Verify RightSidebar DOM, XcomHoverCard deduplicated pill & STRIP TOUGH CSS, and MatchSetupModal top-right Launch CTA
    const dom = installMiniDom();
    try {
      const store = new EngineStore(v1_0Ruleset);
      const sidebarRoot = new MiniElement("aside");
      dom.body.appendChild(sidebarRoot);
      new RightSidebar(sidebarRoot as unknown as HTMLElement, store, {
        onToast: () => {},
        onOpenPasteModal: () => {},
      });
      const latestBanner = sidebarRoot.querySelector<MiniElement>("#rs-dice-latest")!;
      const histList = sidebarRoot.querySelector<MiniElement>("#rs-dice-history-list")!;
      store.recordRoll(deadlyInjRoll);
      assert.match(latestBanner.innerHTML, /DEADLY 3D6/);
      assert.match(histList.innerHTML, /DEADLY 3D6/);
      store.recordRoll(stdBbRoll);
      assert.match(latestBanner.innerHTML, /BLOODBATH 3D6/);
      store.recordRoll(deadlyBbRoll);
      assert.match(latestBanner.innerHTML, /BLOODBATH 4D6/);
      assert.match(histList.innerHTML, /BLOODBATH 4D6/);

      // XcomHoverCard modifier pill deduplication: Undead Fortitude -> "Undead Fortitude -1 InjD" (no duplicate paren)
      const atk = makeUnit({
        id: "s_a",
        code: "AT",
        name: "Rifleman",
        side: "south",
        x: 6,
        y: 10,
        equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
      });
      const undeadTough = makeUnit({
        id: "n_u",
        code: "UG",
        name: "Undead Guard",
        side: "north",
        x: 14,
        y: 10,
        keywords: ["TOUGH"],
        abilities: [{ id: "ab_undeadfortitude", name: "Undead Fortitude" }],
      });
      const hoverState = makeMatchActivationState([atk, undeadTough]);
      const shootAct = extractUnitCombatActions(hoverState, v1_0Ruleset, atk.profile.id).find(
        (a) => a.actionMode === "shoot"
      )!;
      const preview = buildCombatPreviewContext({
        state: hoverState,
        ruleset: v1_0Ruleset,
        attackerId: atk.profile.id,
        action: shootAct,
        targetUnitId: undeadTough.profile.id,
      })!;
      const stageEl = new MiniElement("div");
      dom.body.appendChild(stageEl);
      const hoverCard = new XcomHoverCard(stageEl as unknown as HTMLElement);
      hoverCard.setExpanded(true);
      hoverCard.update({ x: 300, y: 250 }, preview);
      const cardHtml = hoverCard.getRootEl().innerHTML;
      assert.ok(cardHtml.includes("Undead Fortitude -1 InjD"), `Expected deduplicated pill, got: ${cardHtml}`);
      assert.ok(!cardHtml.includes("(-1 INJURY DICE)"), "Must not duplicate (-1 INJURY DICE) inside pill");
      assert.ok(cardHtml.includes("🛡 STRIP TOUGH:"), "Expected STRIP TOUGH pill inside KILL box");

      const styleEntryPath = path.resolve("src/style.css");
      const cssText = fs
        .readFileSync(styleEntryPath, "utf8")
        .replace(/@import\s+"([^"]+)";/g, (_m, rel: string) =>
          fs.readFileSync(path.resolve(path.dirname(styleEntryPath), rel), "utf8")
        );
      const stripRuleMatch = cssText.match(/\.xcom-strip-tough-pill\s*\{([^}]+)\}/);
      assert.ok(stripRuleMatch && /max-width:\s*100%/.test(stripRuleMatch[1]) && /white-space:\s*normal/.test(stripRuleMatch[1]));

      // PreGameSetupPanel sticky Left-Dock Lock CTA presence & click wiring
      const setupMount = new MiniElement("div");
      dom.body.appendChild(setupMount);
      const setupStore = new EngineStore(v1_0Ruleset);
      const setupPanel = new PreGameSetupPanel(
        setupMount as unknown as HTMLElement,
        setupStore,
        {
          onToast: () => {},
          onFitBoard: () => {},
        }
      );
      assert.equal(setupStore.getState().matchConfig ?? null, null);
      setupPanel.open("scenario_match");
      assert.equal(setupStore.getState().scenarioState?.phase, "terrain_review");
      const lockCta = setupMount.querySelector<MiniElement>("#pgs-lock-terrain");
      assert.ok(lockCta, "Sticky Left-Dock Lock CTA #pgs-lock-terrain must be rendered");
      assert.match(lockCta.textContent, /Lock Terrain & Roll Off DZs/);
      lockCta.click();
      assert.equal(setupStore.getState().scenarioState?.phase, "deployment_rolloff");
      assert.equal(setupPanel.isOpen(), false, "PreGameSetupPanel must hide once locked into deployment_rolloff");
    } finally {
      dom.cleanup();
    }
  });

  it("2. auto-applies Beacon of Corruption + Totemic (base-edge 1.0\", Ctrl+Z undo, zero Proving Ground farming), Crown of Hellfire & Pride Superior / Oppressive Brilliance", () => {
    // 50mm Praetor (r=0.984") next to 60mm Saint (r=1.181"): centers 2.8" apart -> base-edge gap = 0.635" <= 1.0"!
    const praetor = makeUnit({
      id: "s_pr",
      code: "PR",
      name: "Praetor",
      side: "south",
      x: 10,
      y: 10,
      baseMm: 50,
      modelId: "md_praetor",
      keywords: ["THE COURT", "DEMONIC", "ELITE", "TOUGH"],
      abilities: [{ id: "ab_beaconofcorruption", name: "Beacon of Corruption" }],
      equipment: [{ id: "eq_crownofhellfire", name: "Crown of Hellfire" }],
    });
    const saint1 = makeUnit({
      id: "s_st1",
      code: "DS1",
      name: "Desecrated Saint",
      side: "south",
      x: 12.8, // center dist 2.8", base-edge gap ~0.635" <= 1.0"
      y: 10,
      baseMm: 60,
      modelId: "md_desecratedsaint",
      keywords: ["THE COURT", "DEMONIC", "TOUGH"],
      abilities: [{ id: "ab_totemic", name: "Totemic" }],
    });
    const saint2 = makeUnit({
      id: "s_st2",
      code: "DS2",
      name: "Desecrated Saint 2",
      side: "south",
      x: 10,
      y: 12.8, // also <= 1.0" base-edge (Totemic stays boolean +1, NOT +2!)
      baseMm: 60,
      modelId: "md_desecratedsaint",
      keywords: ["THE COURT", "DEMONIC", "TOUGH"],
      abilities: [{ id: "ab_totemic", name: "Totemic" }],
    });
    const wretched = makeUnit({
      id: "s_wr",
      code: "WR",
      name: "Wretched of the Court",
      side: "south",
      x: 12.8,
      y: 12.0, // <= 1.0" base-edge from saint1, but non-DEMONIC -> 0 Sin!
      baseMm: 25,
      modelId: "md_wretched",
      keywords: ["THE COURT"],
    });
    const mortalEnemy = makeUnit({
      id: "n_mortal",
      code: "YM",
      name: "Yeoman",
      side: "north",
      x: 10,
      y: 7.7, // rA=0.984", rB=0.492" -> gap = 2.3 - 1.476 = 0.824" <= 1.0"
      baseMm: 25,
    });
    const fireImmuneEnemy = makeUnit({
      id: "n_immune",
      code: "FI",
      name: "Alchemist Guard",
      side: "north",
      x: 7.7, // gap = 0.824" <= 1.0", but has Alchemist Armour (NEGATE FIRE)
      baseMm: 25,
      equipment: [{ id: "eq_alchemistarmour", name: "Alchemist Armour" }],
    });

    const gapPrSaint = measureBaseEdgeDistanceInches(
      praetor.profile,
      praetor.state,
      saint1.profile,
      saint1.state
    );
    assert.ok(gapPrSaint > 0.6 && gapPrSaint < 0.65, `Expected ~0.635" base-edge gap, got ${gapPrSaint}`);

    const pgState = makeMatchActivationState(
      [praetor, saint1, saint2, wretched, mortalEnemy, fireImmuneEnemy],
      { provingGround: true }
    );

    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(pgState);

    // 1) Activate Praetor -> Beacon (+1) + Totemic (+1 boolean even near 2 Saints) = +2 Sin
    const startPr = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "south", unitId: praetor.profile.id },
      v1_0Ruleset
    );
    assert.equal(startPr.ok, true);
    assert.equal(startPr.state.units[praetor.profile.id].markers.sin, 2);
    store.replaceMatchState(startPr.state);

    // 2) Ctrl+Z undo rolls back both activeActivation and the +2 Sin cleanly
    store.undo();
    assert.equal(store.getState().activeActivation, null);
    assert.equal(store.getState().units[praetor.profile.id].markers.sin ?? 0, 0);

    // 3) Re-activate after Ctrl+Z fires cleanly again (+2 Sin)
    const startPr2 = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "south", unitId: praetor.profile.id },
      v1_0Ruleset
    );
    assert.equal(startPr2.ok, true);
    assert.equal(startPr2.state.units[praetor.profile.id].markers.sin, 2);
    store.replaceMatchState(startPr2.state);

    // 4) Proving Ground free-order anti-farming: cancelling activation & re-selecting Praetor in same Turn must NOT add more Sin!
    store.cancelActiveActivation();
    const farmAttempt = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "south", unitId: praetor.profile.id },
      v1_0Ruleset
    );
    assert.equal(farmAttempt.ok, true);
    assert.equal(
      farmAttempt.state.units[praetor.profile.id].markers.sin,
      2,
      "Proving Ground re-select in same Turn must NOT farm extra Beacon/Totemic Sin"
    );

    // 5) End Praetor activation -> Crown of Hellfire places +1 Blood on mortalEnemy, 0 on fireImmuneEnemy (NEGATE FIRE)
    const endPr = applyMatchAction(
      farmAttempt.state,
      { type: "end_activation", side: "south", unitId: praetor.profile.id },
      v1_0Ruleset
    );
    assert.equal(endPr.ok, true);
    assert.equal(endPr.state.units[mortalEnemy.profile.id].markers.blood, 1);
    assert.equal(endPr.state.units[fireImmuneEnemy.profile.id].markers.blood ?? 0, 0);

    // 6) Activate Wretched within 1.0" of Saint -> non-DEMONIC gets 0 Sin
    const startWr = applyMatchAction(
      endPr.state,
      { type: "start_activation", side: "south", unitId: wretched.profile.id },
      v1_0Ruleset
    );
    assert.equal(startWr.ok, true);
    assert.equal(startWr.state.units[wretched.profile.id].markers.sin ?? 0, 0);
    const endWr = applyMatchAction(
      startWr.state,
      { type: "end_activation", side: "south", unitId: wretched.profile.id },
      v1_0Ruleset
    );
    assert.equal(endWr.ok, true);

    // 7) Activate Desecrated Saint itself -> Core Rulebook v1.1 "friendly models" / "within" self-inclusion grants +1 Sin via Totemic
    const startSt = applyMatchAction(
      endWr.state,
      { type: "start_activation", side: "south", unitId: saint1.profile.id },
      v1_0Ruleset
    );
    assert.equal(startSt.ok, true);
    assert.equal(startSt.state.units[saint1.profile.id].markers.sin, 1);

    // 8) Pride Superior (18.0" base-edge & LoS of enemy Wretched) + Oppressive Brilliance (8.0" base-edge end-activation Blood)
    const prideSaint = makeUnit({
      id: "s_ps",
      code: "PS",
      name: "Pride Saint",
      side: "south",
      x: 10,
      y: 10,
      baseMm: 60,
      modelId: "md_desecratedsaint",
      factionId: COURT_SIN_FACTION_IDS.pride,
      keywords: ["THE COURT", "DEMONIC"],
      abilities: [{ id: "ab_demonicaura_pride", name: "Oppressive Brilliance" }],
    });
    const pridePraetor = makeUnit({
      id: "s_pp",
      code: "PP",
      name: "Pride Praetor",
      side: "south",
      x: 10,
      y: 4,
      baseMm: 50,
      modelId: "md_praetor",
      factionId: COURT_SIN_FACTION_IDS.pride,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      abilities: [{ id: "ab_superior", name: "Superior" }],
    });
    const enemyWretched = makeUnit({
      id: "n_ew",
      code: "EW",
      name: "Wretched",
      side: "north",
      x: 10,
      y: 18.5, // ~6.8" base-edge from prideSaint (<=8"), ~13.0" from pridePraetor (<=18")
      baseMm: 25,
      modelId: "md_wretched",
    });
    const prideState = makeMatchActivationState([prideSaint, pridePraetor, enemyWretched], {
      southFaction: COURT_SIN_FACTION_IDS.pride,
      provingGround: true,
    });
    const sp = applyMatchAction(
      prideState,
      { type: "start_activation", side: "south", unitId: pridePraetor.profile.id },
      v1_0Ruleset
    );
    assert.equal(sp.ok, true);
    // Pride Praetor gets Beacon (+1) + Non Pavebo Open (+2) + Superior (+1) = 4 Sin!
    assert.equal(sp.state.units[pridePraetor.profile.id].markers.sin, 4);
    const ep = applyMatchAction(
      sp.state,
      { type: "end_activation", side: "south", unitId: pridePraetor.profile.id },
      v1_0Ruleset
    );
    assert.equal(ep.ok, true);
    const sSaint = applyMatchAction(
      ep.state,
      { type: "start_activation", side: "south", unitId: prideSaint.profile.id },
      v1_0Ruleset
    );
    assert.equal(sSaint.ok, true);
    const endTicks = evaluateEndOfActivationCourtTicks(sSaint.state, v1_0Ruleset, prideSaint.profile.id);
    assert.ok(endTicks.some((g) => g.key === "oppressive_brilliance"));
    const eSaint = applyMatchAction(
      sSaint.state,
      { type: "end_activation", side: "south", unitId: prideSaint.profile.id },
      v1_0Ruleset
    );
    assert.equal(eSaint.ok, true);
    assert.equal(
      eSaint.state.units[enemyWretched.profile.id].markers.blood,
      1,
      "Pride Oppressive Brilliance must place 1 Blood on enemy within 8.0\" base-edge at end of activation"
    );
  });

  it("3. verifies Musical Instrument 4\" non-cumulative Dash, Annihilator duplicate-weapon Fight, Shroud of Balak Dash ban + double-cast lockout, and Base/Sloth/Pride completions", () => {
    // A) Musical Instrument <= 4" base-edge non-cumulative +1D Dash, cumulative with Sprinter & Seething Heat
    const mus1 = makeUnit({
      id: "s_m1",
      code: "M1",
      name: "Musician 1",
      side: "south",
      x: 10,
      y: 10,
      equipment: [{ id: "eq_musicalinstrument", name: "Musical Instrument" }],
    });
    const mus2 = makeUnit({
      id: "s_m2",
      code: "M2",
      name: "Musician 2",
      side: "south",
      x: 11.5,
      y: 10,
      equipment: [{ id: "eq_musicalinstrument", name: "Musical Instrument" }],
    });
    const sprinter = makeUnit({
      id: "s_sp",
      code: "SP",
      name: "Sprinter",
      side: "south",
      x: 14.0, // base-edge from mus1 (~2.74" <= 4") and mus2 (~1.24" <= 4")
      y: 10,
      advancements: [{ id: "sk_sprinter", name: "Sprinter" }],
    });
    const wrathSaint = makeUnit({
      id: "s_ws",
      code: "WS",
      name: "Wrath Saint",
      side: "south",
      x: 20.0, // base-edge from sprinter: 6.0 - 0.63 - 1.18 = 4.19" <= 8.0"
      y: 10,
      baseMm: 60,
      modelId: "md_desecratedsaint",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      abilities: [{ id: "ab_demonicaura_wrath", name: "Seething Heat" }],
    });
    const dashState = makeMatchActivationState([mus1, mus2, sprinter, wrathSaint], {
      southFaction: COURT_SIN_FACTION_IDS.wrath,
    });
    const dashMod = computeDashRollModifiers(dashState, v1_0Ruleset, sprinter.profile.id);
    // +1 Musical Instrument (non-cumulative across 2 instruments) + 1 Sprinter + 1 Seething Heat = +3D
    assert.equal(dashMod.diceMod, 3);

    // B) Annihilator: Desecrated Saint takes 1 Fight ACTION with EACH equipped Melee Weapon slot (2x Sword/Axe + 1x Great Sword/Axe)
    const saint = makeUnit({
      id: "s_an",
      code: "DS",
      name: "Annihilator Saint",
      side: "south",
      x: 10,
      y: 10,
      baseMm: 60,
      meleeDice: 2,
      modelId: "md_desecratedsaint",
      keywords: ["THE COURT", "DEMONIC", "STRONG"],
      abilities: [
        { id: "ab_annihilator", name: "Annihilator" },
        { id: "ab_relentless", name: "Relentless" },
      ],
      equipment: [
        { id: "eq_sword", name: "Sword/Axe", count: 2 },
        { id: "eq_greatsword", name: "Great Sword/Axe", count: 1 },
      ],
    });
    const foe1 = makeUnit({
      id: "n_f1",
      code: "F1",
      name: "Target 1",
      side: "north",
      x: 12.2, // gap = 2.2 - 1.181 - 0.63 = 0.389" <= 1.0"
      y: 10,
      armour: -3,
      keywords: ["TOUGH"],
    });
    const foe2 = makeUnit({
      id: "n_f2",
      code: "F2",
      name: "Target 2",
      side: "north",
      x: 7.8,
      y: 10,
      armour: -3,
      keywords: ["TOUGH"],
    });
    const foe3 = makeUnit({
      id: "n_f3",
      code: "F3",
      name: "Target 3",
      side: "north",
      x: 10,
      y: 12.2,
      armour: -3,
      keywords: ["TOUGH"],
    });
    const foes = [foe1, foe2, foe3];
    let stAnn = makeMatchActivationState([saint, ...foes], { provingGround: true });
    // Relentless: standing from Down does NOT halve Move
    assert.equal(computeStandardMoveAllowance(saint.profile, true, false, v1_0Ruleset.catalog), 6);

    const startAnn = applyMatchAction(
      stAnn,
      { type: "start_activation", side: "south", unitId: saint.profile.id },
      v1_0Ruleset
    );
    assert.equal(startAnn.ok, true);
    stAnn = startAnn.state;

    const meleeActs0 = extractUnitCombatActions(stAnn, v1_0Ruleset, saint.profile.id).filter(
      (a) => a.actionMode === "fight" && a.isMeleeAttack
    );
    assert.equal(meleeActs0.length, 3, "Expected 3 distinct melee slots (2x Sword/Axe + 1x Great Sword/Axe)");
    assert.equal(new Set(meleeActs0.map((a) => a.slotKey)).size, 3);
    assert.ok(meleeActs0.every((a) => a.enabled && !a.isOffHand));

    for (let i = 0; i < 3; i++) {
      const atkOpt = meleeActs0[i];
      const swing = applyMatchAction(
        stAnn,
        {
          type: "declare_attack",
          side: "south",
          unitId: saint.profile.id,
          actionKey: atkOpt.actionKey,
          targetUnitId: foes[i].profile.id,
        },
        v1_0Ruleset
      );
      assert.equal(swing.ok, true, `Annihilator swing #${i + 1} (${atkOpt.actionKey}) must succeed: ${swing.reason ?? ""}`);
      stAnn = swing.state;
    }
    const meleeActsAfter = extractUnitCombatActions(stAnn, v1_0Ruleset, saint.profile.id).filter(
      (a) => a.actionMode === "fight" && a.isMeleeAttack
    );
    assert.ok(meleeActsAfter.every((a) => !a.enabled), "All 3 Annihilator weapon slots should be exhausted after 3 swings");

    // C) Shroud of Balak: TOUGH (unless GOLEM/Body of Gold), Dash ban, and Weltschmerz Weave double-cast lockout
    const sorc = makeUnit({
      id: "s_sr",
      code: "SR",
      name: "Sloth Sorcerer",
      side: "south",
      x: 10,
      y: 10,
      baseMm: 50,
      modelId: "md_sorcerer",
      factionId: COURT_SIN_FACTION_IDS.sloth,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipment: [{ id: "eq_shroudofbalak", name: "Shroud of Balak" }],
      upgrades: [
        { id: "up_goetic_burninginferno", name: "Burning Inferno" },
        { id: "up_rainingblood", name: "Raining Blood" },
      ],
      markers: { sin: 6 },
    });
    const golemWithShroud = makeUnit({
      id: "s_gl",
      code: "GL",
      name: "Golem",
      side: "south",
      x: 15,
      y: 10,
      keywords: ["GOLEM"],
      equipment: [{ id: "eq_shroudofbalak", name: "Shroud of Balak" }],
    });
    assert.equal(unitHasTough(sorc.profile, v1_0Ruleset.catalog), true);
    assert.equal(unitHasTough(golemWithShroud.profile, v1_0Ruleset.catalog), false);
    assert.equal(
      resolveEffectiveUnitKeywords(null, v1_0Ruleset.catalog, null, golemWithShroud.profile).has("TOUGH"),
      false
    );

    const shroudState = makeMatchActivationState([sorc, foe1], {
      southFaction: COURT_SIN_FACTION_IDS.sloth,
    });
    const sStart = applyMatchAction(
      shroudState,
      { type: "start_activation", side: "south", unitId: sorc.profile.id },
      v1_0Ruleset
    );
    assert.equal(sStart.ok, true);
    const econ = evaluateActivationEconomy(sStart.state, v1_0Ruleset, sorc.profile.id)!;
    assert.equal(econ.dashStatus.enabled, false, "Shroud of Balak must prohibit Dash");
    const dashFail = applyMatchAction(
      sStart.state,
      { type: "attempt_dash", side: "south", unitId: sorc.profile.id },
      v1_0Ruleset
    );
    assert.equal(dashFail.ok, false);

    // Weltschmerz Weave: 1st cast ok, 2nd cast of SAME spell ok, then ALL Cast Spell ACTIONS locked out!
    assert.equal(canCastDistinctSpell(["up_goetic_burninginferno"], "up_goetic_burninginferno", true).allowed, true);
    assert.equal(
      canCastDistinctSpell(["up_goetic_burninginferno", "up_goetic_burninginferno"], "up_rainingblood", true).allowed,
      false
    );
    assert.equal(
      canCastDistinctSpell(["up_goetic_burninginferno", "up_rainingblood"], "up_goetic_burninginferno", true).allowed,
      false
    );

    // D) Headtaker (+2 vs unactivated), Desidian Matchlock (+1 vs activated), Infernal Challenge (+1 Melee InjD vs TOUGH),
    //    Glory Lost (+1D Yoke Melee at >=3 Yoke Sin), Glorious Light (-1D vs bearer), Proud Defiance (skip Morale)
    const hk = makeUnit({
      id: "s_hk",
      code: "HK",
      name: "Hell Knight",
      side: "south",
      x: 10,
      y: 10,
      meleeDice: 2,
      rangedDice: 1,
      modelId: "md_hellknight",
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipment: [
        { id: "eq_headtaker", name: "Headtaker" },
        { id: "eq_desidianmatchlock", name: "Desidian Matchlock" },
      ],
      upgrades: [
        { id: "up_infernalchallenge", name: "Infernal Challenge" },
        { id: "up_prouddefiance", name: "Proud Defiance" },
      ],
    });
    const yoke = makeUnit({
      id: "s_yk",
      code: "YK",
      name: "Yoke Fiend",
      side: "south",
      x: 10,
      y: 12,
      meleeDice: 1,
      modelId: "md_yokefiend",
      keywords: ["THE COURT", "DEMONIC"],
      abilities: [{ id: "ab_glorylost", name: "Glory Lost" }],
      equipment: [{ id: "eq_sword", name: "Sword/Axe" }],
      markers: { sin: 3 },
    });
    const proudTarget = makeUnit({
      id: "n_pt",
      code: "PT",
      name: "Glorious Target",
      side: "north",
      x: 11.4,
      y: 10,
      keywords: ["TOUGH"],
      equipment: [{ id: "eq_gloriouslight", name: "Glorious Light" }],
      flags: [],
    });
    const actTarget = makeUnit({
      id: "n_at",
      code: "AT",
      name: "Activated Target",
      side: "north",
      x: 11.4,
      y: 12,
      flags: ["activated"],
    });
    const compState = makeMatchActivationState([hk, yoke, proudTarget, actTarget]);
    const hkActs = extractUnitCombatActions(compState, v1_0Ruleset, hk.profile.id);
    const headtakerAct = hkActs.find((a) => a.sourceId === "eq_headtaker")!;
    const matchlockAct = hkActs.find((a) => a.sourceId === "eq_desidianmatchlock" && a.isRangedAttack)!;
    const headtakerPrev = buildCombatPreviewContext({
      state: compState,
      ruleset: v1_0Ruleset,
      attackerId: hk.profile.id,
      action: headtakerAct,
      targetUnitId: proudTarget.profile.id,
    })!;
    assert.equal(headtakerPrev.targetDefense?.netInjuryOnNormal.netFlatMod, 2, "Headtaker +2 vs unactivated");
    assert.equal(headtakerPrev.targetDefense?.baseInjuryDiceMod, 1, "Infernal Challenge +1 Melee InjD vs TOUGH");
    assert.ok(
      headtakerPrev.actionModifiers.some((m) => m.label.includes("Glorious Light") && m.value === -1),
      "Glorious Light must apply -1D to attacks targeting bearer"
    );

    const matchlockPrev = buildCombatPreviewContext({
      state: compState,
      ruleset: v1_0Ruleset,
      attackerId: hk.profile.id,
      action: matchlockAct,
      targetUnitId: actTarget.profile.id,
    })!;
    assert.equal(matchlockPrev.targetDefense?.netInjuryOnNormal.netFlatMod, 1, "Desidian Matchlock +1 vs activated");

    const yokeAct = extractUnitCombatActions(compState, v1_0Ruleset, yoke.profile.id).find(
      (a) => a.isMeleeAttack
    )!;
    const yokePrev = buildCombatPreviewContext({
      state: compState,
      ruleset: v1_0Ruleset,
      attackerId: yoke.profile.id,
      action: yokeAct,
      targetUnitId: actTarget.profile.id,
    })!;
    assert.ok(
      yokePrev.actionModifiers.some((m) => m.label.includes("Glory Lost") && m.value === 1),
      "Glory Lost must grant +1D Melee when friendly Yoke Fiends have >=3 total Sin"
    );

    // Proud Defiance skips Morale Check even when >=50% casualties
    compState.units[yoke.profile.id].flags.push("ooa");
    const morale = evaluateSideMoraleStatus(compState, v1_0Ruleset, "south");
    assert.equal(morale.hasProudDefiance, true);
    assert.equal(morale.requiresMoraleCheck, false);
  });

  it("4. verifies Iron Curule of Wrath: Exterminans Omnium (no Mortal Suffering, FIRE Injury -> +1 Sin), Seething Heat 8\", Wrath Pit Locust FIRE Stingers + Hellfire Spit (>=2 Sin, 0 spent) & Locust Gait", () => {
    const wrathSaint = makeUnit({
      id: "s_ws",
      code: "DS",
      name: "Wrath Saint",
      side: "south",
      x: 10,
      y: 10,
      baseMm: 60,
      meleeDice: 2,
      modelId: "md_desecratedsaint",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      keywords: ["THE COURT", "DEMONIC", "TOUGH"],
      abilities: [{ id: "ab_demonicaura_wrath", name: "Seething Heat" }],
      equipment: [
        { id: "eq_sword", name: "Sword/Axe" },
        { id: "eq_apollyonsember", name: "Apollyon's Ember" },
      ],
    });
    const locust = makeUnit({
      id: "s_pl",
      code: "PL",
      name: "Wrath Pit Locust",
      side: "south",
      x: 15,
      y: 10,
      ovalBase: { widthMm: 30, lengthMm: 60 },
      meleeDice: 2,
      rangedDice: 0,
      move: 8,
      fly: true,
      modelId: "md_pitlocust",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      keywords: ["THE COURT", "DEMONIC", "FLYING"],
      abilities: [
        { id: "ab_poisonstingers_wrath", name: "Insectile Stingers" },
        { id: "ab_hellfirespit", name: "Hellfire Spit" },
      ],
      markers: { sin: 1 },
    });
    const locustKnight = makeUnit({
      id: "s_hk",
      code: "HK",
      name: "Wrath Hell Knight",
      side: "south",
      x: 12,
      y: 14,
      move: 6,
      fly: false,
      modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
      equipment: [{ id: "eq_locustgait", name: "Locust Gait" }],
    });
    const foeSaint = makeUnit({
      id: "n_f1",
      code: "F1",
      name: "Target 1",
      side: "north",
      x: 10,
      y: 12.2, // within 1.0" of wrathSaint
    });
    const foeLocust = makeUnit({
      id: "n_f2",
      code: "F2",
      name: "Target 2",
      side: "north",
      x: 18.0, // ~1.9" base-edge from locust (within 4" Hellfire Spit, outside 1" Melee)
      y: 10,
    });

    const st = makeMatchActivationState(
      [wrathSaint, locust, locustKnight, foeSaint, foeLocust],
      { southFaction: COURT_SIN_FACTION_IDS.wrath }
    );

    // Locust Gait grants FLYING and ignores Difficult Terrain without modifying 6" Move
    assert.equal(
      resolveEffectiveUnitKeywords(st, v1_0Ruleset.catalog, COURT_SIN_FACTION_IDS.wrath, locustKnight.profile).has("FLYING"),
      true
    );
    assert.equal(unitIgnoresDifficultTerrain(locustKnight.profile, v1_0Ruleset.catalog), true);
    assert.equal(computeStandardMoveAllowance(locustKnight.profile, false, false, v1_0Ruleset.catalog), 6);

    // Seething Heat grants +1D Melee & +1D Dash to Saint itself AND allies within 8.0" base-edge
    assert.equal(computeDashRollModifiers(st, v1_0Ruleset, wrathSaint.profile.id).diceMod, 1);
    assert.equal(computeDashRollModifiers(st, v1_0Ruleset, locust.profile.id).diceMod, 1);

    const saintSword = extractUnitCombatActions(st, v1_0Ruleset, wrathSaint.profile.id).find(
      (a) => a.sourceId === "eq_sword"
    )!;
    const saintPrev = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: wrathSaint.profile.id,
      action: saintSword,
      targetUnitId: foeSaint.profile.id,
    })!;
    assert.equal(saintPrev.mortalSufferingAvailable, false, "Exterminans Omnium disables Mortal Suffering");
    assert.ok(
      saintPrev.actionModifiers.some((m) => m.label.includes("Seething Heat") && m.value === 1),
      "Seething Heat must grant +1D Melee to Wrath Saint itself"
    );

    // Exterminans Omnium: Apollyon's Ember FIRE melee attack causing enemy Injury Roll -> +1 Sin on Wrath DEMONIC attacker
    const emberPlan = executeCombatSubAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: wrathSaint.profile.id,
      action: saintSword,
      targetUnitId: foeSaint.profile.id,
      manualActionDice: [5, 5],
      rng: () => 0.4,
    })!;
    const saintDelta = emberPlan.unitDeltas.find((d) => d.unitId === wrathSaint.profile.id);
    assert.equal(saintDelta?.markerDeltas.sin, 1, "Exterminans Omnium must grant +1 Sin on FIRE Injury Roll");

    // Wrath Pit Locust: Insectile Stingers swap SHRAPNEL -> FIRE (`CLEAVE 2, FIRE`), Hellfire Spit locked at 1 Sin, unlocked at 2 Sin, 0 Sin spent!
    const locustActsLowSin = extractUnitCombatActions(st, v1_0Ruleset, locust.profile.id, {
      ignoreActivationLocks: false,
    });
    const stingers = locustActsLowSin.find((a) => a.sourceId === "ab_insectilestingers")!;
    assert.ok(stingers.parsed.hasFire && !stingers.parsed.hasShrapnel && stingers.parsed.cleaveCount === 2);
    const spitLow = locustActsLowSin.find((a) => a.sourceId === "ab_hellfirespit")!;
    assert.equal(spitLow.enabled, false, "Hellfire Spit must require >= 2 Sin");

    st.units[locust.profile.id].markers.sin = 2;
    const spitReady = extractUnitCombatActions(st, v1_0Ruleset, locust.profile.id).find(
      (a) => a.sourceId === "ab_hellfirespit"
    )!;
    assert.equal(spitReady.enabled, true, "Hellfire Spit must be enabled at >= 2 Sin");
    assert.ok(spitReady.parsed.hasAssault && spitReady.parsed.hasFire && spitReady.parsed.hasFlamethrower);
    assert.equal(spitReady.rangeInches, 4);

    const spitPlan = executeCombatSubAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: locust.profile.id,
      action: spitReady,
      targetUnitId: foeLocust.profile.id,
      rng: () => 0.4,
    })!;
    // Hellfire Spit spends 0 Sin AND triggers Exterminans Omnium (+1 Sin from FIRE Injury Roll -> delta +1, never -2!)
    const locustDelta = spitPlan.unitDeltas.find((d) => d.unitId === locust.profile.id);
    assert.equal(locustDelta?.markerDeltas.sin, 1, "Hellfire Spit must NOT spend Sin, and FIRE Injury grants +1 Sin via Exterminans Omnium");
  });

  it("5. preserves All-or-Nothing Allowlist exclusions, logs 12-warband unscripted reduction < 405, and runs 1-turn Wrath league bot smoke", () => {
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_daemoniummeridianum"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goetic_sloth_daemoniummeridianum"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_goetic_wrath_chargeofhatred"), false);

    const excludedNotices = classifyUnitUnscriptedNotices({
      loadout: {
        equipment: [{ id: "eq_bestialskincloak", name: "Bestial Skin Cloak" }],
        abilities: [],
        upgrades: [{ id: "up_goetic_sloth_daemoniummeridianum", name: "Daemonium Meridianum" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      factionId: COURT_SIN_FACTION_IDS.sloth,
    });
    // eq_bestialskincloak promoted in M8B.3a (all 3 Spirit of the Beast modes + Oracle Cloak block)
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_bestialskincloak"), true);
    assert.equal(excludedNotices.length, 1, "Daemonium Meridianum must stay badged ⚠ v0.1 (Bestial Skin Cloak promoted in M8B.3a)");

    const campaignDir = path.resolve("tests/fixtures/campaign");
    if (!fs.existsSync(campaignDir)) return;

    const files = fs
      .readdirSync(campaignDir)
      .filter((f) => /^warband_\d+\.json$/i.test(f))
      .sort();
    if (files.length === 0) return;

    let totalNonBookkeeping = 0;
    const parsedByFile = new Map<string, ReturnType<typeof parseTrenchCompanionWarband>>();
    for (const file of files) {
      const raw = fs.readFileSync(path.join(campaignDir, file), "utf8").replace(/^\uFEFF/, "");
      const res = parseTrenchCompanionWarband(raw, v1_0Ruleset, []);
      parsedByFile.set(file, res);
      if (!res.ok) continue;
      for (const m of res.warband.models) {
        for (const n of m.unscriptedNotices) {
          if (!n.isBookkeepingOnly) totalNonBookkeeping += 1;
        }
      }
    }

    console.log(
      `[M5B Campaign Audit] 12-warband non-bookkeeping ⚠ v0.1 notices: ${totalNonBookkeeping} (down from 405 pre-M5B, −${405 - totalNonBookkeeping} cleared)`
    );
    assert.ok(
      totalNonBookkeeping < 405,
      `Expected non-bookkeeping ⚠ v0.1 count strictly below 405, got ${totalNonBookkeeping}`
    );

    // 1-turn bot smoke check on a Wrath league warband (warband_07.json vs warband_12.json)
    const wbSouthRes = parsedByFile.get("warband_07.json");
    const wbNorthRes = parsedByFile.get("warband_12.json") ?? parsedByFile.get("warband_10.json");
    if (!wbSouthRes?.ok || !wbNorthRes?.ok) return;

    const descriptor = getScenarioDescriptor("claim_no_mans_land");
    const toProfiles = (wb: typeof wbSouthRes.warband, side: Side): UnitProfile[] =>
      wb.models
        .filter((m) => m.checked)
        .map((m, idx) => {
          const dep = stagedModelToDeployUnit(m);
          return {
            id: `${side}_${idx}_${dep.code}`,
            code: dep.code,
            name: dep.name,
            unitType: dep.unitType,
            unitTypeLabel: dep.unitTypeLabel,
            modelId: dep.modelId,
            factionId: wb.inferredFactionId,
            side,
            base: dep.base,
            silhouetteHeight: dep.silhouetteHeight,
            explicitSilhouetteHeight: dep.explicitSilhouetteHeight,
            move: dep.move,
            fly: dep.fly,
            keywords: dep.keywords,
            auras: dep.auras,
            stats: dep.stats,
            loadout: dep.loadout,
          };
        });

    const state = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
    initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
      board: { width: 36, height: 36 },
      matchConfig: {
        scenarioId: "claim_no_mans_land",
        scenarioName: descriptor.name,
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 5207,
        controllers: { south: "ai", north: "ai" },
      },
      terrain: [],
      deploymentZones: [
        { id: "dz_s", side: "south", label: "South DZ", points: makeRectPoly(0, 0, 36, 6) },
        { id: "dz_n", side: "north", label: "North DZ", points: makeRectPoly(0, 30, 36, 6) },
      ],
      scenarioMarkers: [],
      southRoster: {
        name: wbSouthRes.warband.warbandName,
        faction: wbSouthRes.warband.inferredFactionId,
        profiles: toProfiles(wbSouthRes.warband, "south"),
      },
      northRoster: {
        name: wbNorthRes.warband.warbandName,
        faction: wbNorthRes.warband.inferredFactionId,
        profiles: toProfiles(wbNorthRes.warband, "north"),
      },
    });
    resolveDzChoiceAndStartDeployment(state, v1_0Ruleset, descriptor);
    autoDeployRemainingUnits(state, v1_0Ruleset, descriptor);

    let cur = state;
    let steps = 0;
    while (cur.turn === 1 && cur.scenarioState?.phase !== "game_over" && steps < 300) {
      const actorSide = getAwaitingSide(cur, v1_0Ruleset) ?? "south";
      const decision = chooseNextMatchAction(cur, actorSide, {
        ruleset: v1_0Ruleset,
        descriptor,
      });
      const applied = applyMatchAction(cur, decision.packet, v1_0Ruleset, descriptor);
      assert.equal(
        applied.ok,
        true,
        `Wrath smoke step ${steps} (${decision.packet.type}) failed: ${applied.reason ?? ""}`
      );
      cur = applied.state;
      steps += 1;
    }
    assert.ok(cur.turn >= 2 || cur.scenarioState?.phase === "game_over");
    console.log(
      `[M5B Wrath Bot Smoke] ${wbSouthRes.warband.warbandName} vs ${wbNorthRes.warband.warbandName}: Turn 1 completed cleanly in ${steps} packets (turn=${cur.turn}, phase=${cur.scenarioState?.phase})`
    );
  });
});

// Keep imported helper referenced for strict TS hygiene
void buildProvingGroundMatchState;
void instantiateStarterWarbandPreset;
