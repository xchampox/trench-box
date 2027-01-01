import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { hasPendingInterrupt, pushInterruptFrame } from "../src/engine/interruptStack";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildRapidRedeployPlaceFrame,
  buildSecretPathsArrivalFrame,
  buildTemporalAssassinRedeployFrame,
  buildTemporalSlipstreamFrame,
  buildTimeSlipInterruptFrame,
  CLAIM_NO_MANS_LAND_SCENARIO,
  getActiveInterruptFrame,
  getProvingGroundBench,
  listProvingGroundBenches,
  makeProvingGroundCustomPiece,
  makeProvingGroundRectPoints,
  v1_0Ruleset,
  validateBenchRosterLoadouts,
} from "../src/rulesets/v1_0";
import { ActivationBar } from "../src/ui/activationBar";
import {
  BenchTourController,
  prepareBenchStateWithActivationDiff,
  validateBenchTourStep,
  validateBenchTourStepWithStore,
} from "../src/ui/benchTourBar";
import { CombatPanel } from "../src/ui/combatPanel";
import { TurnHud } from "../src/ui/turnHud";

/* ============================================================================
 * Self-Contained Headless DOM Harness
 * ========================================================================== */

class StubClassList {
  private set = new Set<string>();
  private owner: StubElement;
  constructor(owner: StubElement) {
    this.owner = owner;
  }
  _syncFrom(raw: string): void {
    this.set = new Set(raw.split(/\s+/).filter(Boolean));
  }
  private _syncTo(): void {
    this.owner._className = [...this.set].join(" ");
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
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this._syncTo();
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link"]);

function decodeHtml(raw: string): string {
  return raw
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"');
}

function parseAttrs(attrStr: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    out[m[1]] = decodeHtml(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

function parseHtmlInto(parent: StubElement, html: string): void {
  parent.children = [];
  parent.childNodes = [];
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
      const attrs = parseAttrs(m[3] || "");
      const selfClosing = Boolean(m[4]) || VOID_TAGS.has(tag);
      const el = new StubElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "id") el.id = v;
        else if (k === "class") el.className = v;
        else if (k === "value") el.value = v;
        else if (k === "checked") el.checked = true;
        else if (k === "selected") {
          el.setAttribute(k, v);
          const selParent = stack[stack.length - 1];
          if (selParent && selParent.tagName === "SELECT") {
            selParent.value = el.value;
          }
        } else if (k === "disabled") {
          el.disabled = true;
          el.setAttribute(k, v);
        } else {
          el.setAttribute(k, v);
        }
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) stack.push(el);
    } else if (m[5]) {
      stack[stack.length - 1].childNodes.push(decodeHtml(m[5]));
    }
  }
}

function matchesSelector(el: StubElement, selector: string): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.includes(",")) {
    return sel.split(",").some((p) => matchesSelector(el, p));
  }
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
  const partRe =
    /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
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
  style: Record<string, string> & { setProperty?: (k: string, v: string) => void };
  children: StubElement[] = [];
  childNodes: Array<StubElement | string> = [];
  parentElement: StubElement | null = null;
  parentNode: StubElement | null = null;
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
    const styleObj: Record<string, unknown> = {
      setProperty: (k: string, v: string) => {
        styleObj[k] = v;
      },
    };
    this.style = styleObj as StubElement["style"];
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
    parseHtmlInto(this, this._innerHTML);
  }
  get firstChild(): StubElement | null {
    return this.children[0] ?? null;
  }
  get firstElementChild(): StubElement | null {
    return this.children[0] ?? null;
  }
  get textContent(): string {
    return this.childNodes
      .map((n) => (typeof n === "string" ? n : n.textContent))
      .join("");
  }
  set textContent(val: string | null) {
    this.children = [];
    this.childNodes = val ? [String(val)] : [];
  }
  appendChild(child: StubElement): StubElement {
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: StubElement, refNode: StubElement | null): StubElement {
    child.parentElement = this;
    child.parentNode = this;
    if (!refNode) return this.appendChild(child);
    const idx = this.children.indexOf(refNode);
    if (idx === -1) return this.appendChild(child);
    this.children.splice(idx, 0, child);
    const nIdx = this.childNodes.indexOf(refNode);
    if (nIdx !== -1) this.childNodes.splice(nIdx, 0, child);
    else this.childNodes.unshift(child);
    return child;
  }
  remove(): void {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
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
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    if (k === "id") return this.id || null;
    if (k === "class") return this._className || null;
    if (k === "title") return this.title || this._attrs[k] || null;
    return k in this._attrs ? this._attrs[k] : null;
  }
  hasAttribute(k: string): boolean {
    return k in this._attrs || (k === "id" && Boolean(this.id));
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(): void {}
  dispatchEvent(ev: { type?: string }): boolean {
    const type = ev?.type ?? "";
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      stopPropagation: () => {},
      stopImmediatePropagation: () => {},
      preventDefault: () => {},
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(eventObj);
    }
    return true;
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click" });
  }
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
    const out: StubElement[] = [];
    const walk = (node: StubElement) => {
      for (const ch of node.children) {
        if (matchesSelector(ch, sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 1000,
      bottom: 700,
      width: 1000,
      height: 700,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }
}

function installDomHarness(): {
  stage: HTMLElement;
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new StubElement("body");
  const stage = new StubElement("div");
  stage.id = "canvas-stage";
  stage.className = "canvas-stage";
  body.appendChild(stage);

  const doc = {
    body,
    createElement: (tag: string) => new StubElement(tag),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { search: "", href: "http://localhost/" },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;

  return {
    stage: stage as unknown as HTMLElement,
    cleanup: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function makeProfile(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  baseMm?: number;
  move?: number;
  ducats?: number;
  equipmentIds?: string[];
  upgradeIds?: string[];
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
}): UnitProfile {
  const catModel = v1_0Ruleset.catalog.models[opts.modelId];
  const eqList = (opts.equipmentIds ?? []).map((id) => ({
    id,
    name: v1_0Ruleset.catalog.equipment[id]?.name ?? id,
    count: 1,
  }));
  const upList = (opts.upgradeIds ?? []).map((id) => ({
    id,
    name:
      v1_0Ruleset.catalog.upgrades[id]?.name ??
      v1_0Ruleset.catalog.abilities[id]?.name ??
      id,
  }));
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    unitType: catModel?.name ?? opts.name,
    unitTypeLabel: catModel?.name ?? opts.name,
    modelId: opts.modelId,
    factionId: opts.factionId,
    side: opts.side,
    base: { kind: "round", mm: opts.baseMm ?? (catModel?.base.kind === "round" ? catModel.base.mm : 32) },
    silhouetteHeight: catModel?.silhouetteHeight ?? 1.5,
    move: opts.move ?? catModel?.defaultMove ?? 6,
    fly: Boolean(catModel?.fly),
    ducats: opts.ducats ?? catModel?.cost ?? 60,
    keywords: [...(catModel?.keywords ?? [])],
    auras: [],
    loadout: {
      equipment: eqList,
      abilities: [],
      upgrades: upList,
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...(opts.fireteamId ? { fireteamId: opts.fireteamId } : {}),
    ...(opts.fireteamPartnerId ? { fireteamPartnerId: opts.fireteamPartnerId } : {}),
    ...(opts.fireteamKind ? { fireteamKind: opts.fireteamKind } : {}),
  };
}

function makeMatchState(input: {
  southFaction?: string;
  northFaction?: string;
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  placements: Record<
    string,
    { x: number; y: number; z?: number; markers?: Record<string, number>; flags?: string[] }
  >;
  terrain?: TerrainPiece[];
  provingGround?: boolean;
}): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.maxTurns = 4;
  st.activeSide = "south";
  st.rosters = {
    south: {
      name: "South",
      faction: input.southFaction ?? "fc_courtofthesevenheadedserpent",
      profiles: input.southProfiles,
    },
    north: {
      name: "North",
      faction: input.northFaction ?? "fc_newantioch",
      profiles: input.northProfiles,
    },
  };
  st.deploymentZones = [
    {
      id: "dz_s",
      side: "south",
      label: "South DZ",
      points: makeProvingGroundRectPoints(0, 0, 36, 6),
    },
    {
      id: "dz_n",
      side: "north",
      label: "North DZ",
      points: makeProvingGroundRectPoints(0, 30, 36, 36),
    },
  ];
  st.terrain = input.terrain ?? [];
  for (const [uid, pos] of Object.entries(input.placements)) {
    const prof = [...input.southProfiles, ...input.northProfiles].find(
      (p) => p.id === uid
    );
    st.units[uid] = {
      x: pos.x,
      y: pos.y,
      z: pos.z ?? 0,
      rot: prof?.side === "north" ? 180 : 0,
      markers: { ...(pos.markers ?? {}) },
      flags: [...(pos.flags ?? [])],
      ...(prof?.fireteamId ? { fireteamId: prof.fireteamId } : {}),
      ...(prof?.fireteamPartnerId ? { fireteamPartnerId: prof.fireteamPartnerId } : {}),
      ...(prof?.fireteamKind ? { fireteamKind: prof.fireteamKind } : {}),
    };
  }
  st.matchConfig = {
    scenarioId: CLAIM_NO_MANS_LAND_SCENARIO.id,
    scenarioName: CLAIM_NO_MANS_LAND_SCENARIO.name,
    seed: 9101,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
    provingGround: input.provingGround ?? true,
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
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      placedOrderUnitIds: Object.keys(input.placements),
    },
    startingMoraleCount: {
      south: input.southProfiles.length,
      north: input.northProfiles.length,
    },
    initiative: {
      turn: 1,
      standingCounts: {
        south: input.southProfiles.length,
        north: input.northProfiles.length,
      },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
      morpheanMindAvailable: false,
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

describe("Milestone M8B.5 — Browser UI Wiring, Reposition Picks, Persistent Joint Bar, Responsive ActivationBar & 14-Station Mechanics Bench", () => {
  it("1. Deliverable 1: All 9 Goetic Spells execute real matchActions packets from ActivationBar ✦ Spell drawer (0 stub fallthroughs)", () => {
    const harness = installDomHarness();
    try {
      const store = new EngineStore(v1_0Ruleset);
      const bar = new ActivationBar(harness.stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });

      const activateCaster = (st: MatchState, casterId: string) => {
        const prof = [...st.rosters.south.profiles, ...st.rosters.north.profiles].find(
          (p) => p.id === casterId
        )!;
        const started = applyMatchAction(
          st,
          { type: "start_activation", side: prof.side, unitId: casterId },
          v1_0Ruleset
        );
        assert.equal(started.ok, true, started.ok ? "" : started.reason);
        store.replaceMatchState(started.state);
        store.selectEntity({ kind: "unit", id: casterId }, { forceFocus: true });
      };

      // 1A. Slavemaster (Sacrifice Yoke Fiend <= 18")
      {
        const pr = makeProfile({
          id: "sm_pr",
          code: "PR",
          name: "Praetor",
          side: "south",
          modelId: "md_praetor",
          factionId: "fc_courtofthesevenheadedserpent",
          upgradeIds: ["up_slavemaster"],
        });
        const yf = makeProfile({
          id: "sm_yf",
          code: "YF",
          name: "Yoke Fiend",
          side: "south",
          modelId: "md_yokefiend",
          factionId: "fc_courtofthesevenheadedserpent",
        });
        const foe = makeProfile({
          id: "sm_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
        });
        const st = makeMatchState({
          southProfiles: [pr, yf],
          northProfiles: [foe],
          placements: {
            sm_pr: { x: 10, y: 10, markers: { sin: 2 } },
            sm_yf: { x: 18, y: 10 },
            sm_foe: { x: 18, y: 20 },
          },
        });
        activateCaster(st, "sm_pr");
        assert.equal(bar.openSpellPopoverForSpell("sm_pr", "up_slavemaster"), true);
        assert.equal(harness.stage.querySelector("#act-spell-commit"), null, "Slavemaster must never fall through to stub #act-spell-commit");
        const sacBtn = harness.stage.querySelector<HTMLButtonElement>('[data-slavemaster-cmd="sacrifice"]');
        assert.ok(sacBtn, "Expected Sacrifice command button in Slavemaster drawer");
        sacBtn.click();
        const commitBtn = harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit");
        assert.ok(commitBtn && !commitBtn.disabled);
        commitBtn.click();
        assert.equal(store.getState().units.sm_yf.flags.includes("ooa"), true, "Slavemaster Sacrifice must take Yoke Fiend OoA");
      }

      // 1B. Entropy's Arrow -> real defer_activation (defers unit & ends activation)
      {
        const sr = makeProfile({
          id: "ea_sr",
          code: "SR",
          name: "Sorcerer",
          side: "south",
          modelId: "md_sorcerer",
          factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
          upgradeIds: ["up_entropysarrow"],
        });
        const foe = makeProfile({
          id: "ea_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
          southProfiles: [sr],
          northProfiles: [foe],
          placements: {
            ea_sr: { x: 12, y: 12, markers: { sin: 2 } },
            ea_foe: { x: 12, y: 22 },
          },
        });
        activateCaster(st, "ea_sr");
        assert.equal(bar.openSpellPopoverForSpell("ea_sr", "up_entropysarrow"), true);
        assert.equal(harness.stage.querySelector("#act-spell-commit"), null);
        const commitBtn = harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit");
        assert.ok(commitBtn && !commitBtn.disabled);
        commitBtn.click();
        assert.equal(store.getState().units.ea_sr.flags.includes("deferred"), true, "Entropy's Arrow must defer the caster");
        assert.equal(store.getState().activeActivation, null, "Entropy's Arrow must end the active activation");
      }

      // 1C. Exquisite Pain (Tier 2 + Lust Vetiti Voluptas on ally -> +1 Blood ally, +1 Sin caster)
      {
        const sr = makeProfile({
          id: "ep_sr",
          code: "SR",
          name: "Lust Sorcerer",
          side: "south",
          modelId: "md_sorcerer",
          factionId: "fc_courtofthesevenheadedserpent_fv_thetempleoflust",
          upgradeIds: ["up_exquisitepain"],
        });
        const ally = makeProfile({
          id: "ep_wr",
          code: "WR",
          name: "Wretched",
          side: "south",
          modelId: "md_wretched",
          factionId: "fc_courtofthesevenheadedserpent_fv_thetempleoflust",
        });
        const foe = makeProfile({
          id: "ep_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_thetempleoflust",
          southProfiles: [sr, ally],
          northProfiles: [foe],
          placements: {
            ep_sr: { x: 10, y: 10, markers: { sin: 3 } },
            ep_wr: { x: 14, y: 10 },
            ep_foe: { x: 10, y: 24 },
          },
        });
        activateCaster(st, "ep_sr");
        assert.equal(bar.openSpellPopoverForSpell("ep_sr", "up_exquisitepain"), true);
        harness.stage.querySelector<HTMLButtonElement>('[data-spell-tier="2"]')!.click();
        // Pick ally via canvas click
        assert.equal(bar.handleCanvasRedeployPick("ep_sr", { x: 14, y: 10 }), true);
        const vetitiChk = harness.stage.querySelector<HTMLInputElement>("#act-spell-vetiti-toggle");
        assert.ok(vetitiChk && vetitiChk.checked, "Lust caster placing 2+ Blood on ally should offer Vetiti Voluptas");
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.equal(store.getState().units.ep_wr.markers.blood, 1);
        assert.equal(store.getState().units.ep_sr.markers.sin, 2, "Started at 3 Sin, spent 2, gained +1 from Vetiti Voluptas -> 2");
      }

      // 1D. Coveted Position (<= 12" isolated swap via canvas click)
      {
        const sr = makeProfile({
          id: "cp_sr",
          code: "SR",
          name: "Envy Sorcerer",
          side: "south",
          modelId: "md_sorcerer",
          factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
          upgradeIds: ["up_covetedposition"],
        });
        const foe = makeProfile({
          id: "cp_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
          southProfiles: [sr],
          northProfiles: [foe],
          placements: {
            cp_sr: { x: 12, y: 12, markers: { sin: 2 } },
            cp_foe: { x: 12, y: 20 },
          },
        });
        activateCaster(st, "cp_sr");
        assert.equal(bar.openSpellPopoverForSpell("cp_sr", "up_covetedposition"), true);
        assert.equal(bar.handleCanvasRedeployPick("cp_sr", { x: 12, y: 20 }), true);
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.equal(store.getState().units.cp_sr.y, 20, "Coveted Position must swap caster onto target coords");
        assert.equal(store.getState().units.cp_foe.y, 12, "Coveted Position must swap target onto caster coords");
      }

      // 1E. What is Yours is Mine (transfers Blessing/Sin/Blood, NEVER Infection)
      {
        const sr = makeProfile({
          id: "wy_sr",
          code: "SR",
          name: "Envy Sorcerer",
          side: "south",
          modelId: "md_sorcerer",
          factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
          upgradeIds: ["up_whatisyoursismine"],
        });
        const foe = makeProfile({
          id: "wy_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
          southProfiles: [sr],
          northProfiles: [foe],
          placements: {
            wy_sr: { x: 12, y: 12, markers: { sin: 2 } },
            wy_foe: { x: 12, y: 22, markers: { blessing: 2, infection: 2 } },
          },
        });
        activateCaster(st, "wy_sr");
        assert.equal(bar.openSpellPopoverForSpell("wy_sr", "up_whatisyoursismine"), true);
        harness.stage.querySelector<HTMLButtonElement>('[data-spell-tier="2"]')!.click();
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.equal(store.getState().units.wy_sr.markers.blessing, 2);
        assert.equal(store.getState().units.wy_foe.markers.infection, 2, "Infection must never be transferred by What is Yours is Mine");
      }

      // 1F. Greedy Hearts (<= 3" Weregild model -> steals up to 6 markers)
      {
        const pr = makeProfile({
          id: "gh_pr",
          code: "PR",
          name: "Greed Praetor",
          side: "south",
          modelId: "md_praetor",
          factionId: "fc_courtofthesevenheadedserpent_fv_thebankofmammon",
          upgradeIds: ["up_greedyhearts"],
        });
        const richFoe = makeProfile({
          id: "gh_foe",
          code: "LT",
          name: "Rich Lieutenant",
          side: "north",
          modelId: "md_lieutenant",
          factionId: "fc_newantioch",
          ducats: 120,
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_thebankofmammon",
          southProfiles: [pr],
          northProfiles: [richFoe],
          placements: {
            gh_pr: { x: 14, y: 14, markers: { sin: 1 } },
            gh_foe: { x: 16.5, y: 14, markers: { blessing: 2, blood: 1 } },
          },
        });
        activateCaster(st, "gh_pr");
        assert.equal(bar.openSpellPopoverForSpell("gh_pr", "up_greedyhearts"), true);
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.equal(store.getState().units.gh_pr.markers.blessing, 2);
        assert.equal(store.getState().units.gh_pr.markers.blood, 1);
      }

      // 1G. Call of the Flesh (ends activation & sets forcedFirstMoveCompulsion)
      {
        const pr = makeProfile({
          id: "cf_pr",
          code: "PR",
          name: "Lust Praetor",
          side: "south",
          modelId: "md_praetor",
          factionId: "fc_courtofthesevenheadedserpent_fv_thetempleoflust",
          upgradeIds: ["up_calloftheflesh"],
        });
        const foe = makeProfile({
          id: "cf_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_thetempleoflust",
          southProfiles: [pr],
          northProfiles: [foe],
          placements: {
            cf_pr: { x: 14, y: 14, markers: { sin: 2 } },
            cf_foe: { x: 14, y: 22 },
          },
        });
        activateCaster(st, "cf_pr");
        assert.equal(bar.openSpellPopoverForSpell("cf_pr", "up_calloftheflesh"), true);
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.equal(store.getState().activeActivation, null);
        assert.equal(store.getState().forcedFirstMoveCompulsion?.towardsUnitId, "cf_pr");
      }

      // 1H. Uncaring Gluttony (disables strict Equipment item on unactivated enemy)
      {
        const pr = makeProfile({
          id: "ug_pr",
          code: "PR",
          name: "Gluttony Praetor",
          side: "south",
          modelId: "md_praetor",
          factionId: "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
          upgradeIds: ["up_uncaringgluttony"],
        });
        const foe = makeProfile({
          id: "ug_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
          equipmentIds: ["eq_boltactionrifle", "eq_medikit"],
        });
        const st = makeMatchState({
          southFaction: "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony",
          southProfiles: [pr],
          northProfiles: [foe],
          placements: {
            ug_pr: { x: 14, y: 14, markers: { sin: 2 } },
            ug_foe: { x: 14, y: 24 },
          },
        });
        activateCaster(st, "ug_pr");
        assert.equal(bar.openSpellPopoverForSpell("ug_pr", "up_uncaringgluttony"), true);
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.ok(
          store.getState().units.ug_foe.disabledEquipmentIds?.includes("eq_medikit"),
          "Uncaring Gluttony must disable eq_medikit on target enemy"
        );
      }

      // 1I. Goetic Portal (2-stage <canvas> staging: 6" Warlock move + <=32mm enemy ledge-drop abduction!)
      {
        const ledge = makeProvingGroundCustomPiece({
          id: "gp_ledge",
          label: '+3.0" Balcony',
          presetId: "raised_platform",
          floorZ: 3.0,
          blockingZ: 3.0,
          tags: ["elevated"],
          points: makeProvingGroundRectPoints(18.0, 14.0, 24.0, 20.0),
        });
        const gw = makeProfile({
          id: "gp_gw",
          code: "GW",
          name: "Goetic Warlock",
          side: "south",
          modelId: "md_goeticwarlock",
          factionId: "fc_hereticlegion",
          baseMm: 40,
        });
        const wr = makeProfile({
          id: "gp_wr",
          code: "WR",
          name: "Wretched",
          side: "south",
          modelId: "md_wretched",
          factionId: "fc_hereticlegion",
          baseMm: 25,
        });
        const foe = makeProfile({
          id: "gp_foe",
          code: "YM",
          name: "Yeoman",
          side: "north",
          modelId: "md_yeoman",
          factionId: "fc_newantioch",
          baseMm: 25,
        });
        const st = makeMatchState({
          southFaction: "fc_hereticlegion",
          southProfiles: [gw, wr],
          northProfiles: [foe],
          terrain: [ledge],
          placements: {
            gp_gw: { x: 16.0, y: 17.0, z: 0 },
            gp_wr: { x: 13.0, y: 17.0, z: 0, markers: { blood: 2 } },
            gp_foe: { x: 14.5, y: 17.0, z: 0 },
          },
        });
        activateCaster(st, "gp_gw");
        assert.equal(bar.openSpellPopoverForSpell("gp_gw", "up_goeticportal"), true);
        assert.equal(store.getCanvasPickMode()?.kind, "redeploy_point");
        // Stage 1: click on +3.0" balcony within 6.0" center-to-center
        assert.equal(bar.handleCanvasRedeployPick("gp_gw", { x: 19.0, y: 17.0 }), true);
        assert.ok(
          harness.stage.querySelector("#act-portal-abduct-select"),
          "Stage 2 abduction selector must appear when a <=32mm enemy started <=1.0\" from Warlock"
        );
        // Stage 2: click off the west lip of the +3.0" balcony within 1.0" of Warlock -> 3.0" Fall cue!
        assert.equal(bar.handleCanvasRedeployPick("gp_gw", { x: 17.2, y: 17.0 }), true);
        assert.match(
          harness.stage.textContent,
          /Fall 3\.0"/,
          "Expected ⚠ Fall 3.0\" cue when staging abducted enemy over +3.0\" ledge"
        );
        harness.stage.querySelector<HTMLButtonElement>("#act-spell-direct-commit")!.click();
        assert.equal(store.getState().units.gp_gw.z, 3.0, "Goetic Warlock must land on +3.0\" balcony");
        assert.equal(store.getState().units.gp_foe.x, 17.2, "Abducted enemy must land at staged drop point");
      }
    } finally {
      harness.cleanup();
    }
  });

  it("2. Deliverable 2: CombatPanel.handleCanvasPick routes all evade_reposition modes, buildCanvasOverlaySpec enables clicks, isOpen() includes interrupts, and ActivationBar/JointPartnerBar lock during interrupts", () => {
    const harness = installDomHarness();
    try {
      const ma = makeProfile({
        id: "al_ma",
        code: "MA",
        name: "Master Assassin",
        side: "south",
        modelId: "md_masterassassin",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        baseMm: 32,
        fireteamId: "ft_1",
        fireteamPartnerId: "al_sa",
        fireteamKind: "killing_squad",
      });
      const sa = makeProfile({
        id: "al_sa",
        code: "SA",
        name: "Sultanate Assassin",
        side: "south",
        modelId: "md_sultanateassassin",
        factionId: "fc_ironsultanate_fv_assassinsofalamut",
        baseMm: 32,
        fireteamId: "ft_1",
        fireteamPartnerId: "al_ma",
        fireteamKind: "killing_squad",
      });
      const sl = makeProfile({
        id: "al_sl",
        code: "SL",
        name: "Silahdar",
        side: "south",
        modelId: "md_silahdar",
        factionId: "fc_ironsultanate_fv_defendersoftheironwall",
        baseMm: 32,
      });
      const foe = makeProfile({
        id: "al_foe",
        code: "HT",
        name: "Heretic Trooper",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
        baseMm: 25,
      });

      const baseSt = makeMatchState({
        southFaction: "fc_ironsultanate_fv_assassinsofalamut",
        northFaction: "fc_hereticlegion",
        southProfiles: [ma, sa, sl],
        northProfiles: [foe],
        placements: {
          al_ma: { x: 12, y: 12 },
          al_sa: { x: 16, y: 12 },
          al_sl: { x: 8, y: 3 },
          al_foe: { x: 18, y: 20 },
        },
      });
      const started = applyMatchAction(
        baseSt,
        {
          type: "start_activation",
          side: "south",
          unitId: "al_ma",
          jointPartnerUnitId: "al_sa",
        },
        v1_0Ruleset
      );
      assert.equal(started.ok, true);

      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(started.state);
      const toasts: string[] = [];
      const panel = new CombatPanel(harness.stage, store, {
        onToast: (m) => toasts.push(m),
        onPanToUnit: () => {},
      });
      const bar = new ActivationBar(harness.stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });
      assert.equal(bar.isVisible(), true);

      // Deliverable 3 check: persistent #cbt-joint-partner-bar is visible BEFORE any weapon/action opens!
      assert.equal(
        harness.stage.querySelectorAll("#cbt-joint-partner-bar").length,
        1,
        "Expected exactly 1 persistent #cbt-joint-partner-bar during idle joint activation"
      );
      assert.equal(panel.isOpen(), false, "Idle persistent joint bar must not report CombatPanel.isOpen() === true");

      // 2A. Temporal Slipstream / Temporal Assassin Redeploy -> permits <= 1.0" enemy engagement!
      {
        const st = structuredClone(started.state);
        pushInterruptFrame(
          st,
          buildTemporalSlipstreamFrame({
            frameId: "int_slip",
            dedupKey: "slip_1",
            attackerProfile: ma,
            targetProfile: foe,
          })
        );
        store.replaceMatchState(st);
        assert.equal(panel.isOpen(), true, "CombatPanel.isOpen() must be true when interruptStack has an active frame");
        assert.ok(
          panel.buildCanvasOverlaySpec(null, { x: 18, y: 18.5 }),
          "buildCanvasOverlaySpec must return non-null for temporal_slipstream so canvas routes clicks"
        );
        // ActivationBar must be locked & dimmed while interrupt is pending (and redundant #act-switch-partner removed in M8B.6)
        assert.equal(
          harness.stage.querySelector("#act-switch-partner"),
          null,
          "Duplicate #act-switch-partner must not exist in ActivationBar"
        );
        assert.equal(
          harness.stage.querySelector("#activation-bar")?.classList.contains("is-interrupt-locked"),
          true,
          "ActivationBar must carry .is-interrupt-locked while hasPendingInterrupt is true"
        );
        assert.equal(
          harness.stage.querySelector<HTMLButtonElement>("#act-btn-move")?.disabled,
          true,
          "Active-turn buttons must lock while hasPendingInterrupt is true"
        );
        // Click 0.3" base-edge away from foe (engaged <= 1.0" — MUST BE ALLOWED!)
        assert.equal(
          panel.handleCanvasPick({ unitId: null, worldPoint: { x: 18, y: 18.5 } }),
          true
        );
        const staged = panel.getStagedInterruptEvadeDestination();
        assert.ok(staged, "Temporal Slipstream <=1.0\" engaged spot must stage cleanly");
        assert.equal(
          harness.stage.querySelector<HTMLButtonElement>("#cbt-interrupt-primary-btn")?.disabled,
          false
        );
      }

      // 2B. Temporal Assassin Redeploy
      {
        const st = structuredClone(started.state);
        pushInterruptFrame(
          st,
          buildTemporalAssassinRedeployFrame({
            frameId: "int_ta",
            dedupKey: "ta_1",
            assassinProfile: sa,
            target2Profile: foe,
            weaponId: "eq_goldenkhanjar",
          })
        );
        store.replaceMatchState(st);
        assert.equal(
          panel.handleCanvasPick({ unitId: null, worldPoint: { x: 18, y: 18.5 } }),
          true
        );
        assert.ok(panel.getStagedInterruptEvadeDestination());
      }

      // 2C. Time Slip (<= 6.0" center-to-center, strictly > 1.0" from enemies)
      {
        const st = structuredClone(started.state);
        st.units.al_foe.x = 16;
        st.units.al_foe.y = 14;
        pushInterruptFrame(
          st,
          buildTimeSlipInterruptFrame({
            frameId: "int_ts",
            dedupKey: "ts_1",
            assassinProfile: sa,
            attackerProfile: foe,
            weaponLabel: "Bolt-Action Rifle",
          })
        );
        store.replaceMatchState(st);
        // Within 1.0" of enemy -> rejected
        panel.handleCanvasPick({ unitId: null, worldPoint: { x: 16, y: 13.0 } });
        assert.equal(panel.getStagedInterruptEvadeDestination(), null);
        // Valid 4.0" blink clear of enemies -> staged
        panel.handleCanvasPick({ unitId: null, worldPoint: { x: 16, y: 8.0 } });
        assert.ok(panel.getStagedInterruptEvadeDestination());
      }

      // 2D. Secret Paths Arrival (Assassin is in offBoardReserves, NOT in state.units!)
      {
        const st = structuredClone(started.state);
        delete st.units.al_sa;
        st.offBoardReserves = {
          al_sa: { side: "south", kind: "secret_paths", minTurn: 2 },
        };
        st.turn = 2;
        pushInterruptFrame(
          st,
          buildSecretPathsArrivalFrame({
            frameId: "int_sp",
            dedupKey: "sp_1",
            assassinProfile: sa,
            hasAnyLegalEdgeSpot: true,
          })
        );
        store.replaceMatchState(st);
        assert.ok(
          panel.buildCanvasOverlaySpec(null, { x: 1.0, y: 10.0 }),
          "buildCanvasOverlaySpec must handle off-board Secret Paths arrival"
        );
        panel.handleCanvasPick({ unitId: null, worldPoint: { x: 1.0, y: 10.0 } });
        const staged = panel.getStagedInterruptEvadeDestination();
        assert.ok(staged, "Secret Paths arrival near West edge >8\" from enemies must stage cleanly even while off-board");
      }

      // 2E. Rapid Redeployment (M8B.6: smoothly clamps midfield out-of-DZ clicks inside South DZ with 0 error toasts)
      {
        const st = structuredClone(started.state);
        pushInterruptFrame(
          st,
          buildRapidRedeployPlaceFrame({
            frameId: "int_rr",
            dedupKey: "rr_1",
            silahdarProfile: sl,
            targetProfile: sl,
          })
        );
        store.replaceMatchState(st);
        // Midfield y=18 is outside 6" South DZ -> smoothly clamped inside South DZ (y <= 6.0)!
        panel.handleCanvasPick({ unitId: null, worldPoint: { x: 18, y: 18 } });
        const clampedRr = panel.getStagedInterruptEvadeDestination();
        assert.ok(clampedRr && clampedRr.y <= 6.0, "Out-of-DZ Rapid Redeployment click must smoothly clamp inside South DZ");
        // Inside South DZ y=3 -> accepted directly!
        panel.handleCanvasPick({ unitId: null, worldPoint: { x: 24, y: 3 } });
        assert.ok(panel.getStagedInterruptEvadeDestination(), "In-DZ Rapid Redeployment click must stage cleanly");
      }
    } finally {
      harness.cleanup();
    }
  });

  it("3. Deliverable 3: BenchTourBar joint pre-start (mechanics_v0_2 Steps 1, 2, 14 & all 5 New Antioch Fireteam steps), idle joint default & TurnHud activation-phase 🔗 Fireteams linker", () => {
    const harness = installDomHarness();
    try {
      // 3A. BenchTourBar joint pre-start on mechanics_v0_2 Steps 1, 2, & 14
      const mechBench = getProvingGroundBench("mechanics_v0_2")!;
      for (const oneBased of [1, 2, 14]) {
        const step = mechBench.tourSteps[oneBased - 1];
        const base = step.buildStepState!(42);
        const { state: prep } = prepareBenchStateWithActivationDiff({
          bench: mechBench,
          step,
          currentState: base,
          ruleset: v1_0Ruleset,
          canPreserveChain: false,
          seed: 42,
        });
        assert.ok(
          prep.jointActivation && prep.activeActivation?.fireteamPartnerId,
          `mechanics_v0_2 Step ${oneBased} (${step.id}) must pre-start in simultaneous joint activation`
        );
      }

      // 3B. BenchTourBar joint pre-start on all 5 Fireteam steps of new_antioch_5f
      const naBench = getProvingGroundBench("new_antioch_5f")!;
      const naFtStepIds = [
        "na5f_hpt_armoured",
        "na5f_hpt_unarmoured",
        "na5f_sts_grenades",
        "na5f_cc_melee",
        "na5f_dog_inspect",
      ];
      for (const sid of naFtStepIds) {
        const step = naBench.tourSteps.find((s) => s.id === sid)!;
        assert.ok(step, `Expected step ${sid} on new_antioch_5f`);
        const { state: prep } = prepareBenchStateWithActivationDiff({
          bench: naBench,
          step,
          currentState: naBench.buildState(),
          ruleset: v1_0Ruleset,
          canPreserveChain: false,
          seed: 42,
        });
        assert.ok(
          prep.jointActivation && prep.activeActivation?.fireteamPartnerId,
          `new_antioch_5f step ${sid} must pre-start jointly with its linked Fireteam partner`
        );
      }

      // 3C. Idle ActivationBar defaults stagedFireteamPartnerId to linked partner (shows ⚡ pill immediately)
      const step1State = mechBench.tourSteps[0].buildStepState!(42);
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(step1State);
      store.selectEntity({ kind: "unit", id: mechBench.tourSteps[0].actorId }, { forceFocus: true });
      new ActivationBar(harness.stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });
      assert.ok(
        harness.stage.textContent.includes("⚡") &&
          /fireteam/i.test(harness.stage.textContent),
        `Selecting an unactivated linked Fireteam member must default staged partner and display the ⚡ Fireteam pill (got: ${harness.stage.textContent})`
      );
      assert.ok(harness.stage.querySelector("#act-joint-quick-btn"));
      assert.match(harness.stage.querySelector("#act-start-btn")?.textContent ?? "", /Solo/);

      // 3D. TurnHud activation-phase 🔗 Fireteams linker: editable on Proving Grounds, read-only in normal matches
      const thudEl = document.createElement("div");
      new TurnHud(thudEl, store, {
        onToast: () => {},
        onOpenMatchSetup: () => {},
        onPanToUnit: () => {},
        onFitBoard: () => {},
      });
      const ftBtn = thudEl.querySelector<HTMLButtonElement>("#thud-toggle-ft-linker");
      assert.ok(ftBtn, "TurnHud must show #thud-toggle-ft-linker during activation phase");
      ftBtn.click();
      assert.equal(
        thudEl.querySelector("[data-thud-ft-linker]")?.getAttribute("data-thud-ft-readonly"),
        "false",
        "Proving Ground activation-phase linker must be editable"
      );
      assert.ok(
        thudEl.querySelector("[data-thud-ft-unpair]"),
        "Editable Proving Ground linker must render Unpair controls"
      );

      // Normal match (provingGround: false, refereeOverride: false) -> read-only inspection
      const normalMatch = structuredClone(step1State);
      normalMatch.matchConfig!.provingGround = false;
      store.replaceMatchState(normalMatch);
      assert.equal(
        thudEl.querySelector("[data-thud-ft-linker]")?.getAttribute("data-thud-ft-readonly"),
        "true",
        "Normal Turn 1+ match linker must be read-only when Referee Override is OFF"
      );
      assert.equal(thudEl.querySelector("[data-thud-ft-unpair]"), null);
    } finally {
      harness.cleanup();
    }
  });

  it("4. Deliverable 4: mechanics_v0_2 has 14 CI-validated stations (149 total), interactiveMultiStep pauses on interrupts & declare_charge fires SKIRMISHER Evade on Beat-1 Space", () => {
    const allBenches = listProvingGroundBenches();
    const totalSteps = allBenches.reduce((s, b) => s + b.tourSteps.length, 0);
    assert.equal(totalSteps, 149);

    const mechBench = getProvingGroundBench("mechanics_v0_2")!;
    assert.equal(mechBench.tourSteps.length, 14);

    const store = new EngineStore(v1_0Ruleset);
    for (const step of mechBench.tourSteps) {
      const snap = step.buildStepState!(42);
      validateBenchRosterLoadouts(snap, v1_0Ruleset, step.id);
      const v1 = validateBenchTourStep(mechBench, step, v1_0Ruleset);
      assert.equal(v1.valid, true, `${step.id}: ${v1.reason}`);
      const v2 = validateBenchTourStepWithStore(store, mechBench, step);
      assert.equal(v2.valid, true, `${step.id}: ${v2.reason}`);
    }

    // Step 5 (declare_charge): Beat-1 Space fires declare_charge -> pauses on SKIRMISHER Evade interrupt!
    const harness = installDomHarness();
    try {
      const tourStore = new EngineStore(v1_0Ruleset);
      const panel = new CombatPanel(harness.stage, tourStore, {
        onToast: () => {},
        onPanToUnit: () => {},
      });
      const ctrl = new BenchTourController(
        tourStore,
        {
          armCombatStep: (step) => {
            if (step.kind.type === "shoot") {
              return panel.armForTourStep({
                actorId: step.actorId,
                mode: "shoot",
                weaponId: step.kind.weaponId,
                targetId: step.kind.targetId,
              });
            }
            return false;
          },
          executeCombatStep: (opts) => panel.executeArmedAction(opts),
          closeCombatPanel: () => panel.close(),
          armLeftHandPath: () => false,
          executeLeftHandPath: () => false,
          confirmStagedMove: () => false,
          hasOpenStuntPrompt: () => false,
          hasPendingUnresolvedStuntPrompt: () => false,
          confirmStuntPrompt: () => false,
          dismissStuntPrompt: () => {},
          triggerActivePendingReaction: () => panel.triggerPrimaryPendingReactionAction(),
          focusCamera: () => {},
          openInspectorTab: () => {},
        },
        { useBrowserEntropy: false, explicitSeed: 42 }
      );

      // Step 5: SKIRMISHER Charge interrupt pauses Beat 1
      assert.equal(ctrl.startBench("mechanics_v0_2", { stepIndex: 4 }), true);
      assert.equal(ctrl.handleSpace(), true);
      assert.equal(
        hasPendingInterrupt(tourStore.getState()),
        true,
        "Step 5 declare_charge must pause on SKIRMISHER Evade interrupt"
      );
      assert.equal(ctrl.getSnapshot().phase, "armed", "Tour must remain in Beat 1 while SKIRMISHER interrupt is pending");
      assert.ok(ctrl.getSnapshot().awaitingInterruptTitle);

      // Step 7: Black Grail Shield pre-shot interrupt pauses Beat 1 when interactiveMultiStep === true
      assert.equal(ctrl.arm(6, { forceCleanReset: true }), true);
      assert.equal(ctrl.handleSpace(), true);
      assert.equal(
        getActiveInterruptFrame(tourStore.getState())?.payload?.rule,
        "black_grail_shield",
        "Step 7 interactiveMultiStep shoot must pause on Black Grail Shield interrupt instead of auto-draining"
      );
      assert.equal(ctrl.getSnapshot().phase, "armed");
    } finally {
      harness.cleanup();
    }
  });

  it("5. Deliverable 5: ActivationBar responsive wrap, .act-opt-txt compaction on loaded hybrid kits & zero orphan dividers across 680px–980px and <= 680px", () => {
    const harness = installDomHarness();
    try {
      const hunter = makeProfile({
        id: "hyb_h",
        code: "HL",
        name: "Hunter of the Left-Hand Path",
        side: "south",
        modelId: "md_hunterofthelefthandpath",
        factionId: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        equipmentIds: ["eq_bowoflethe", "eq_sword"],
        upgradeIds: ["up_entropysarrow"],
      });
      const foe = makeProfile({
        id: "hyb_foe",
        code: "YM",
        name: "Yeoman",
        side: "north",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
      });
      const st = makeMatchState({
        southFaction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        southProfiles: [hunter],
        northProfiles: [foe],
        placements: {
          hyb_h: { x: 14, y: 14, markers: { sin: 4 } },
          hyb_foe: { x: 14, y: 22 },
        },
      });
      const started = applyMatchAction(
        st,
        { type: "start_activation", side: "south", unitId: "hyb_h" },
        v1_0Ruleset
      );
      assert.equal(started.ok, true);
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(started.state);
      store.setRefereeOverride(true);

      new ActivationBar(harness.stage, store, {
        onToast: () => {},
        onPanToUnit: () => {},
        isClimbPromptOpen: () => false,
      });

      const lhpBtn = harness.stage.querySelector<HTMLButtonElement>("#act-btn-lhp");
      const taediumBtn = harness.stage.querySelector<HTMLButtonElement>("#act-btn-taedium");
      const resetBtn = harness.stage.querySelector<HTMLButtonElement>("#act-btn-referee-reset");
      const pinnedSep = harness.stage.querySelector<HTMLElement>(".act-sep-pinned");

      assert.ok(lhpBtn?.querySelector(".act-opt-txt"), "Left-Hand Path button must wrap parenthetical in .act-opt-txt");
      assert.ok(taediumBtn?.querySelector(".act-opt-txt"), "Taedium button must wrap parenthetical in .act-opt-txt");
      assert.ok(resetBtn?.querySelector(".act-opt-txt"), "Reset Activation button must wrap label in .act-opt-txt");
      assert.ok(pinnedSep, "Pinned divider must carry .act-sep-pinned so narrow breakpoints hide it cleanly");
    } finally {
      harness.cleanup();
    }

    const css = fs.readFileSync(
      path.resolve("src/styles/06-activation-hud.css"),
      "utf8"
    );
    assert.match(
      css,
      /@container\s+canvas-stage\s*\(max-width:\s*980px\)\s*\{[\s\S]*?\.act-main-row\s*\{[\s\S]*?flex-wrap:\s*wrap/
    );
    assert.match(
      css,
      /@container\s+canvas-stage\s*\(max-width:\s*980px\)\s*\{[\s\S]*?\.act-sep-primary,\s*\.act-sep-pinned\s*\{\s*display:\s*none;\s*\}/
    );
    assert.match(
      css,
      /@container\s+canvas-stage\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.act-sep,\s*\.act-sep-primary,\s*\.act-sep-pinned\s*\{\s*display:\s*none;\s*\}/
    );
  });
});
