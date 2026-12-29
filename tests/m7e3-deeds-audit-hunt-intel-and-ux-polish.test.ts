import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  CANVAS_PAN_DRAG_SUPPRESS_THRESHOLD_PX,
  shouldSuppressCanvasPickAfterDrag,
} from "../src/engine/canvas";
import { formatOddsPercent } from "../src/engine/diceOdds";
import {
  beginMoralePhase,
  buildScenarioCanvasOverlaySpec,
  resolveSideMoraleCheck,
} from "../src/engine/matchLoop";
import {
  commitStagedMoveAction,
  createStagedMoveGhost,
} from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  MatchState,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  canDemoteHuntForHeroesUnit,
  checkIchorPitForcedMove,
  CLAIM_NO_MANS_LAND_BASE_DEEDS,
  CLAIM_NO_MANS_LAND_SCENARIO,
  createRegistryScenarioLifecycleHooks,
  enforceHuntForHeroesMandatoryElites,
  ensureFromBelowData,
  ensureRelicHuntData,
  ensureSupplyRaidData,
  executeV1DivingCharge,
  extractUnitCombatActions,
  FIELDS_OF_GLORY_BASE_DEEDS,
  FIELDS_OF_GLORY_SCENARIO,
  FROM_BELOW_BASE_DEEDS,
  FROM_BELOW_SCENARIO,
  getPendingCombatLedgeFall,
  getPendingCombatPreInjury,
  getProvingGroundBench,
  HUNT_FOR_HEROES_BASE_DEEDS,
  HUNT_FOR_HEROES_SCENARIO,
  RELIC_HUNT_BASE_DEEDS,
  RELIC_HUNT_SCENARIO,
  resolveLockedChargeDestination,
  resolveMultiStepCombatLedgeFall,
  resolveMultiStepCombatPreInjury,
  resolveVisibleSecretIntelForViewer,
  startMultiStepCombatSubAttack,
  SUPPLY_RAID_SCENARIO,
  syncFromBelowVisuals,
  syncRelicHuntVisuals,
  syncSupplyRaidVisualsAndVp,
  THE_HIGH_GROUND_BASE_DEEDS,
  THE_HIGH_GROUND_SCENARIO,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { BenchTourController } from "../src/ui/benchTourBar";
import { CombatPanel } from "../src/ui/combatPanel";
import { GloriousDeedsOverlay } from "../src/ui/gloriousDeedsOverlay";
import { TurnHud } from "../src/ui/turnHud";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link"]);

class StubClassList {
  private set = new Set<string>();
  private owner: StubElement;
  constructor(owner: StubElement) {
    this.owner = owner;
  }
  _syncFrom(str: string): void {
    this.set = new Set(String(str || "").split(/\s+/).filter(Boolean));
  }
  private syncToOwner(): void {
    this.owner._className = [...this.set].join(" ");
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n);
    this.syncToOwner();
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n);
    this.syncToOwner();
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? Boolean(force) : !this.set.has(name);
    if (next) this.set.add(name);
    else this.set.delete(name);
    this.syncToOwner();
    return next;
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
}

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
  _rawHtml = "";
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
    this._rawHtml = this._text;
  }
  get innerHTML(): string {
    return this._rawHtml || this.textContent;
  }
  set innerHTML(html: string) {
    this._rawHtml = String(html ?? "");
    parseHtmlInto(this, this._rawHtml);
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

function installMiniDom(): {
  document: { body: StubElement; createElement: (tag: string) => StubElement };
  cleanup: () => void;
} {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new StubElement("body");
  const docObj = {
    body,
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).document = docObj;
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1536,
    innerHeight: 864,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return {
    document: docObj,
    cleanup: () => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
      if (prevWin === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWin;
      }
    },
  };
}

const ruleset = v1_0Ruleset;

function rectPoly(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): { x: number; y: number }[] {
  return [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];
}

function makeUnit(opts: {
  id: string;
  code: string;
  name: string;
  side: "south" | "north";
  modelId: string;
  factionId: string;
  mm?: number;
  move?: number;
  rangedDice?: number;
  meleeDice?: number;
  armour?: number;
  ducats?: number;
  keywords?: string[];
  equipmentIds?: string[];
}): UnitProfile {
  const equipment = (opts.equipmentIds ?? []).map((eid) => {
    const def = ruleset.catalog.equipment[eid.toLowerCase()];
    return {
      id: eid,
      name: def?.name ?? eid,
      type: def?.category ?? "weapon",
      count: 1,
    };
  });
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    unitType: opts.modelId,
    modelId: opts.modelId,
    factionId: opts.factionId,
    side: opts.side,
    base: { kind: "round", mm: opts.mm ?? 25 },
    silhouetteHeight: 1.5,
    move: opts.move ?? 6,
    fly: false,
    keywords: opts.keywords ?? [],
    auras: [],
    stats: {
      rangedDice: opts.rangedDice ?? 0,
      meleeDice: opts.meleeDice ?? 0,
      armour: opts.armour ?? 0,
      costDucats: opts.ducats ?? 50,
    },
    rangedDice: opts.rangedDice ?? 0,
    meleeDice: opts.meleeDice ?? 0,
    armour: opts.armour ?? 0,
    ducats: opts.ducats ?? 50,
    loadout: {
      equipment,
      abilities: [],
      upgrades: [],
      advancements: [],
      keywords: (opts.keywords ?? []).map((kw) => ({ id: kw.toLowerCase(), name: kw })),
      skills: [],
      injuries: [],
    },
  };
}

function createScenarioStore(opts: {
  scenarioId:
    | "claim_no_mans_land"
    | "hunt_for_heroes"
    | "relic_hunt"
    | "supply_raid"
    | "from_below"
    | "fields_of_glory"
    | "the_high_ground";
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  units: MatchState["units"];
  terrain?: TerrainPiece[];
  scenarioMarkers?: MatchState["scenarioMarkers"];
  board?: { width: number; height: number };
  dzDepth?: number;
  turn?: number;
}): EngineStore {
  const board = opts.board ?? { width: 36, height: 36 };
  const dzDepth = opts.dzDepth ?? 6;
  const st = createBlankMatchState(ruleset, board);
  st.turn = opts.turn ?? 1;
  st.maxTurns = 5;
  st.activeSide = "south";
  st.rosters = {
    south: {
      name: "South Test Warband",
      faction: opts.southProfiles[0]?.factionId ?? "fc_newantioch",
      profiles: opts.southProfiles,
    },
    north: {
      name: "North Test Warband",
      faction: opts.northProfiles[0]?.factionId ?? "fc_hereticlegion",
      profiles: opts.northProfiles,
    },
  };
  st.units = opts.units;
  st.terrain = opts.terrain ?? [];
  st.scenarioMarkers = opts.scenarioMarkers ?? [];
  st.deploymentZones = [
    {
      id: "dz_south",
      side: "south",
      label: "South DZ",
      points: rectPoly(0, 0, board.width, dzDepth),
    },
    {
      id: "dz_north",
      side: "north",
      label: "North DZ",
      points: rectPoly(0, board.height - dzDepth, board.width, board.height),
    },
  ];
  st.matchConfig = {
    scenarioId: opts.scenarioId,
    scenarioName: opts.scenarioId,
    seed: 7503,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: { south: "human", north: "human" },
    terrainBuilderSide: "south",
    terrainEditedManually: true,
  };
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: {
      south: opts.southProfiles.length,
      north: opts.northProfiles.length,
    },
    sideFirstActivationTaken: { south: false, north: false },
    activeDeedIds: [],
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };

  const store = new EngineStore(ruleset);
  store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
  store.replaceMatchState(st);
  return store;
}

describe("Milestone M7E.3 — Diving Charge, 38-Deed Multi-Step Audit, Scenario II ELITE Lock & Intel, If-Hit Odds, Staged Reinforcements & UX Polish", () => {
  it("1. Deliverable 1A — Diving Charge (5.0\" drop on Step 13 Belltower) triggers Risky Roll, +1D Hit, preserves usedDivingCharge through Step 2 Bloodbath -> claims Death From Above & +1 VP", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const step13 = bench.tourSteps[12];
    assert.equal(step13.id, "sc7d_13_hg_highest_z_diving_charge");
    const st13 = step13.buildStepState!(7413);
    const st1Id = step13.actorId;
    const ht1Id = step13.focusTargetId!;

    const store = new EngineStore(ruleset);
    store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
    store.replaceMatchState(st13);
    store.startUnitActivation({
      unitId: st1Id,
      moveAllowanceInches: 12,
      dashAllowanceInches: 6,
    });
    store.updateActiveActivation(
      {
        movementSlot: "charge",
        activeDragMode: "charge",
        declaredChargeTargetId: ht1Id,
        chargeTargetIds: [ht1Id],
        chargeBonusRoll: 6,
        moveAllowanceInches: 12,
      },
      { commit: false }
    );

    // 1. Target-locked Charge recognizes legal 5.0" Jump-Down Diving Charge across narrow Choir lip
    const locked = resolveLockedChargeDestination({
      state: store.getState(),
      ruleset,
      chargerId: st1Id,
      targetUnitId: ht1Id,
      chargeBudget: 12,
      desiredPos: { x: 16.8, y: 20.65 },
      desiredZ: 2.5,
    });
    assert.equal(locked.ok, true);
    assert.equal(locked.chargeSucceeded, true);
    assert.equal(locked.isDivingCharge, true);
    assert.ok(locked.evalPath && locked.evalPath.fallEvents.length >= 1, "5.0\" drop over narrow 0.50\" Choir lip must emit a FallEvent");
    assert.ok(locked.evalPath!.fallEvents[0].dropInches >= 4.9);

    // 2. Staged Charge confirm emits completedUnitDrag with the 5.0" fall event
    const ghost = createStagedMoveGhost({
      store,
      unitId: st1Id,
      desiredPos: locked.landingPos,
      preferredTargetZ: locked.landingZ,
      overlaySpec: null,
    });
    assert.ok(ghost);
    store.setStagedMove(ghost);
    store.setStagedMovePreferDivingCharge(true);

    const commitRes = commitStagedMoveAction({ store });
    assert.equal(commitRes.committed, true);
    assert.ok(commitRes.completedUnitDrag, "Staged 5.0\" Charge drop must emit completedUnitDrag for Diving Charge AssistToast");
    assert.ok(commitRes.completedUnitDrag!.fallEvents.length >= 1);

    // 3A. Test Failure branch on clone first: Down + Falling Injury + activation end
    const failOutcome = executeV1DivingCharge(
      store.getState(),
      ruleset,
      st1Id,
      {
        dropInches: commitRes.completedUnitDrag!.fallEvents[0].dropInches,
        landingPos: locked.landingPos,
        landingZ: locked.landingZ,
      },
      { manualActionDice: [2, 2], manualInjuryDice: [3, 3] }
    )!;
    assert.equal(failOutcome.passed, false);
    assert.equal(failOutcome.setsDivingChargeBonusPending, false);
    assert.equal(failOutcome.endsActivation, true);
    assert.ok(failOutcome.addFlags.includes("down"));

    // 3B. Test Success branch: 0 Falling Injury + sets divingChargeBonusPending = true
    const passOutcome = executeV1DivingCharge(
      store.getState(),
      ruleset,
      st1Id,
      {
        dropInches: commitRes.completedUnitDrag!.fallEvents[0].dropInches,
        landingPos: locked.landingPos,
        landingZ: locked.landingZ,
      },
      { manualActionDice: [5, 4] }
    )!;
    assert.equal(passOutcome.passed, true);
    assert.equal(passOutcome.setsDivingChargeBonusPending, true);
    assert.equal(passOutcome.endsActivation, false);
    store.commitStuntOutcome(st1Id, passOutcome);
    assert.equal(store.getState().activeActivation?.divingChargeBonusPending, true);

    // 4. Sword Melee Attack gets +1D Diving Charge (4D6 / +2D on Shocktrooper) and preserves usedDivingCharge across Step 1 -> Step 2 Bloodbath
    const swordAct = extractUnitCombatActions(
      store.getState(),
      ruleset,
      st1Id
    ).find((a) => a.actionMode === "fight" && a.sourceId === "eq_sword")!;
    assert.ok(swordAct && swordAct.enabled);

    const preview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset,
      attackerId: st1Id,
      action: swordAct,
      targetUnitId: ht1Id,
    })!;
    assert.equal(preview.divingChargeBonusActive, true);
    assert.ok(
      preview.actionModifiers.some((m) => /Diving Charge/i.test(m.label) && m.value === 1)
    );
    assert.equal(preview.totalActionDiceMod, 2, "Shocktrooper (+1D Melee) + Diving Charge (+1D) = +2D (4D6)");

    // Step 1 Hit -> pauses on combat_pre_injury because [HT1] is Down with 3 Blood (Bloodbath available)
    const step1 = startMultiStepCombatSubAttack({
      state: store.getState(),
      ruleset,
      attackerId: st1Id,
      action: swordAct,
      targetUnitId: ht1Id,
      manualActionDice: [6, 5, 4, 2],
    });
    assert.equal(step1.ok, true);
    assert.equal(step1.stage, "combat_pre_injury");
    const prePayload = getPendingCombatPreInjury(step1.state)!.payload;
    assert.equal(prePayload.finalization.usedDivingCharge, true);
    assert.equal(prePayload.finalization.consumesDivingChargeBonus, true);
    store.commitExternalCombatResult(step1.state, {
      attackerId: st1Id,
      actionMode: "fight",
      isMeleeAttack: true,
      combatLogEntry: step1.committedLogEntry ?? null,
    });
    // Still armed until Step 2 finishes
    assert.equal(store.getState().activeActivation?.divingChargeBonusPending, true);

    // Step 2 Bloodbath -> kills [HT1] -> commits with usedDivingCharge: true -> claims Death From Above + repeatable +1 VP!
    const pendingPre = getPendingCombatPreInjury(store.getState())!;
    const step2 = resolveMultiStepCombatPreInjury({
      state: store.getState(),
      ruleset,
      reactionId: pendingPre.reactionId,
      perTargetModifiers: { [ht1Id]: { useBloodbath: true } },
      manualInjuryDice: [6, 5, 5],
    });
    assert.equal(step2.ok, true);
    assert.equal(step2.stage, "done");
    assert.equal(step2.committedLogEntry?.usedDivingCharge, true);
    assert.equal(step2.state.activeActivation?.divingChargeBonusPending, false, "Bonus consumed only after Melee Attack finishes");

    store.commitExternalCombatResult(step2.state, {
      attackerId: st1Id,
      actionMode: "fight",
      isMeleeAttack: true,
      unitDeltas: step2.committedPlan?.unitDeltas ?? [],
      combatLogEntry: step2.committedLogEntry ?? null,
    });

    const finalState = store.getState();
    assert.ok(
      finalState.scenarioState?.claimedDeeds.gd_deathfromabove,
      "Multi-step Diving Charge melee kill MUST claim gd_deathfromabove"
    );
    assert.ok(
      finalState.scenarioState?.claimedDeeds.gd_kingofthehill,
      "Step 13 [ST1] starting on 5th Objective must also claim gd_kingofthehill"
    );
    assert.equal(finalState.vp.south, 1, "Scenario XI repeatable +1 VP Diving Charge kill must be awarded");
    assert.equal(finalState.deedsVp.south, 2, "Death From Above (+1) + King of the Hill (+1) must award 2 Deed VPs");
  });

  it("2. Deliverable 1B — Full 38-Deed Matrix Audit across Scenarios I, II, III, VII, VIII, IX, XI (including multi-step combat_pre_injury, combat_ledge_fall & deduplicated Risk It All)", () => {
    const all38BaseDeeds = [
      ...CLAIM_NO_MANS_LAND_BASE_DEEDS.filter((d) => d.id !== "gd_victoryordeath"),
      ...HUNT_FOR_HEROES_BASE_DEEDS.filter((d) => d.id !== "gd_victoryordeath"),
      ...RELIC_HUNT_BASE_DEEDS.filter((d) => d.id !== "gd_victoryordeath"),
      ...SUPPLY_RAID_SCENARIO.resolveActiveGloriousDeeds(
        createBlankMatchState(ruleset),
        ruleset
      ).filter((d) => d.id !== "gd_victoryordeath"),
      ...FROM_BELOW_BASE_DEEDS.filter((d) => d.id !== "gd_victoryordeath"),
      ...FIELDS_OF_GLORY_BASE_DEEDS.filter((d) => d.id !== "gd_victoryordeath"),
      ...THE_HIGH_GROUND_BASE_DEEDS.filter((d) => d.id !== "gd_victoryordeath"),
    ];
    assert.equal(all38BaseDeeds.length, 38, "Registry must expose all 38 in-match Glorious Deeds across the 7 scenarios");

    const verifiedKeys = new Set<string>();
    const markVerified = (scenarioKey: string, deedId: string, state: MatchState) => {
      assert.ok(
        state.scenarioState?.claimedDeeds[deedId],
        `Expected ${scenarioKey}:${deedId} to be claimed`
      );
      verifiedKeys.add(`${scenarioKey}:${deedId}`);
    };

    // ---- I. Claim No Man's Land (5 Deeds) ----
    {
      const s1 = makeUnit({ id: "s1", code: "S1", name: "Shocktrooper", side: "south", modelId: "md_shocktrooper", factionId: "fc_newantioch", meleeDice: 1, equipmentIds: ["eq_sword"] });
      const n1 = makeUnit({ id: "n1", code: "N1", name: "Heretic 1", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      const n2 = makeUnit({ id: "n2", code: "N2", name: "Heretic 2", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      const n3 = makeUnit({ id: "n3", code: "N3", name: "Heretic 3", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });

      const store = createScenarioStore({
        scenarioId: "claim_no_mans_land",
        southProfiles: [s1],
        northProfiles: [n1, n2, n3],
        units: {
          s1: { x: 18, y: 15, z: 0, rot: 0, markers: {}, flags: ["down"] },
          n1: { x: 18, y: 16.4, z: 0, rot: 180, markers: { blood: 5 }, flags: [] },
          n2: { x: 19.2, y: 16.2, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down"] },
          n3: { x: 16.8, y: 16.2, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down"] },
        },
      });
      store.startUnitActivation({ unitId: "s1", moveAllowanceInches: 10, dashAllowanceInches: 6, beganActivationDown: true });
      store.updateActiveActivation({ movementSlot: "charge", activeDragMode: "charge", chargeTargetIds: ["n2", "n3"], chargeSucceeded: true }, { commit: false });
      store.commitActivatedUnitMove({ unitId: "s1", x: 18, y: 15.6, z: 0, rot: 0, spentInches: 0.6, mode: "charge" });
      markVerified("I", "gd_suicidalbravery", store.getState());

      // Multi-step Bloodletting (5 -> 6 Blood on n1 via Step 2 Minor Hit!)
      const sw = extractUnitCombatActions(store.getState(), ruleset, "s1").find((a) => a.actionMode === "fight")!;
      const bl1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "s1", action: sw, targetUnitId: "n1", manualActionDice: [5, 4, 2] });
      assert.equal(bl1.stage, "combat_pre_injury");
      store.commitExternalCombatResult(bl1.state, { attackerId: "s1", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
      const bl2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, manualInjuryDice: [2, 2] });
      store.commitExternalCombatResult(bl2.state, { attackerId: "s1", actionMode: "fight", isMeleeAttack: true, unitDeltas: bl2.committedPlan?.unitDeltas ?? [], combatLogEntry: bl2.committedLogEntry ?? null });
      markVerified("I", "gd_bloodletting", store.getState());

      // Multi-step Resist and Bite + Lord of War (2 direct melee kills on n2 & n3 while beganActivationDown)
      for (const tid of ["n2", "n3"]) {
        store.updateActiveActivation({ fightUsed: false, fightWeaponsUsed: [] }, { commit: false });
        const actF = extractUnitCombatActions(store.getState(), ruleset, "s1").find((a) => a.actionMode === "fight")!;
        const r1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "s1", action: actF, targetUnitId: tid, manualActionDice: [6, 5, 4] });
        store.commitExternalCombatResult(r1.state, { attackerId: "s1", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
        const r2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { [tid]: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
        store.commitExternalCombatResult(r2.state, { attackerId: "s1", actionMode: "fight", isMeleeAttack: true, unitDeltas: r2.committedPlan?.unitDeltas ?? [], combatLogEntry: r2.committedLogEntry ?? null });
      }
      markVerified("I", "gd_resistandbite", store.getState());
      markVerified("I", "gd_lordofwar", store.getState());

      // Hold Your Ground (first passed Morale Check: mark s1 Down so 1/1 = 100% >= 50% requires check)
      const draftM = structuredClone(store.getState());
      draftM.units["s1"].flags = ["down"];
      beginMoralePhase(draftM, ruleset, CLAIM_NO_MANS_LAND_SCENARIO);
      const mRes = resolveSideMoraleCheck(draftM, ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
        side: "south",
        mode: "manual_dice",
        manualDice: [5, 5],
      });
      assert.equal(mRes.ok, true);
      markVerified("I", "gd_holdyourground", draftM);
    }

    // ---- II. Hunt for Heroes (5 Deeds) ----
    {
      const bench = getProvingGroundBench("scenarios_v1_1")!;
      const st4 = bench.tourSteps[3].buildStepState!(42);
      const spId = bench.tourSteps[3].actorId;
      const hpId = bench.tourSteps[3].focusTargetId!;
      const ltId = st4.rosters.south.profiles[1].id;
      const chId = st4.rosters.north.profiles[1].id;

      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      store.replaceMatchState(st4);
      // Set both HP & CH as Marks and LT as Asset so we test Sharpshooter, High Risk High Reward, Kill their Leaders, Linebreaker, Death From Above
      store.applyMatchStateMutation((d) => {
        d.scenarioState!.postDeploySecret!.selections.south = {
          assetUnitId: ltId,
          markUnitIds: [hpId, chId],
        };
        // Place CH Down + 3 Blood adjacent to LT in North DZ
        d.units[ltId] = { x: 28.8, y: 32.0, z: 0, rot: 0, markers: {}, flags: [] };
        d.units[chId] = { x: 30.0, y: 32.0, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down", "tough_spent"] };
      });

      // 1. Sharpshooter (multi-step Step 2 Bloodbath)
      store.startUnitActivation({ unitId: spId, moveAllowanceInches: 6, dashAllowanceInches: 6 });
      const sniper = extractUnitCombatActions(store.getState(), ruleset, spId).find((a) => a.sourceId === "eq_sniperrifle")!;
      const s1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: spId, action: sniper, targetUnitId: hpId, manualActionDice: [6, 5, 4, 3] });
      store.commitExternalCombatResult(s1.state, { attackerId: spId, actionMode: "shoot", isMeleeAttack: false, combatLogEntry: null });
      const s2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { [hpId]: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
      store.commitExternalCombatResult(s2.state, { attackerId: spId, actionMode: "shoot", isMeleeAttack: false, unitDeltas: s2.committedPlan?.unitDeltas ?? [], combatLogEntry: s2.committedLogEntry ?? null });
      markVerified("II", "gd_sharpshooter", store.getState());
      store.endUnitActivation();

      // 2. High Risk High Reward + Kill their Leaders + Death From Above (LT Diving Charge kill on CH) + Linebreaker on activation end
      store.startUnitActivation({ unitId: ltId, moveAllowanceInches: 6, dashAllowanceInches: 6 });
      store.updateActiveActivation({ divingChargeBonusPending: true }, { commit: false });
      const swLt = extractUnitCombatActions(store.getState(), ruleset, ltId).find((a) => a.actionMode === "fight")!;
      const m1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: ltId, action: swLt, targetUnitId: chId, manualActionDice: [6, 5, 4, 3] });
      store.commitExternalCombatResult(m1.state, { attackerId: ltId, actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
      const m2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { [chId]: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
      store.commitExternalCombatResult(m2.state, { attackerId: ltId, actionMode: "fight", isMeleeAttack: true, unitDeltas: m2.committedPlan?.unitDeltas ?? [], combatLogEntry: m2.committedLogEntry ?? null });
      markVerified("II", "gd_deathfromabove", store.getState());
      markVerified("II", "gd_highriskhighreward", store.getState());
      markVerified("II", "gd_killtheirleaders", store.getState());

      store.endUnitActivation();
      markVerified("II", "gd_linebreaker", store.getState());
    }

    // ---- III. Relic Hunt (5 Deeds) ----
    {
      const bench = getProvingGroundBench("scenarios_v1_1")!;
      const st6 = bench.tourSteps[5].buildStepState!(7406);
      const ym1Id = st6.rosters.south.profiles[0].id;
      const st1Id = st6.rosters.south.profiles[1].id;
      const ht1Id = st6.rosters.north.profiles[0].id;
      const ht2Id = st6.rosters.north.profiles[1].id;
      const ht3 = makeUnit({ id: "rh_ht3", code: "HT3", name: "Heretic 3", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      st6.rosters.north.profiles.push(ht3);
      st6.units["rh_ht3"] = { x: 12.0, y: 17.0, z: 3.5, rot: 180, markers: { blood: 3 }, flags: ["down"] };
      st6.units[ht2Id] = { x: 13.1, y: 18.2, z: 3.5, rot: 180, markers: { blood: 3 }, flags: ["down"] };

      const store = new EngineStore(ruleset);
      store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      store.replaceMatchState(st6);

      // 1. Relic Hunter: claim REL 1 then REL 3 with [YM1]
      const c1 = applyMatchAction(store.getState(), { type: "start_activation", side: "south", unitId: ym1Id }, ruleset, RELIC_HUNT_SCENARIO);
      store.replaceMatchState(c1.state);
      const cl1 = applyMatchAction(store.getState(), { type: "unit_special_action", side: "south", unitId: ym1Id, actionId: "scenario_claim_reliquary", manualActionDice: [5, 4] }, ruleset, RELIC_HUNT_SCENARIO);
      assert.equal(cl1.ok, true);
      store.replaceMatchState(cl1.state);
      store.applyMatchStateMutation((d) => {
        const rh = ensureRelicHuntData(d, ruleset);
        const rel3 = rh.reliquaries.find((r) => r.number === 3)!;
        d.units[ym1Id].x = rel3.x;
        d.units[ym1Id].y = rel3.y;
        d.activeActivation = null;
        d.units[ym1Id].flags = [];
      });
      const c2 = applyMatchAction(store.getState(), { type: "start_activation", side: "south", unitId: ym1Id }, ruleset, RELIC_HUNT_SCENARIO);
      store.replaceMatchState(c2.state);
      const cl2 = applyMatchAction(store.getState(), { type: "unit_special_action", side: "south", unitId: ym1Id, actionId: "scenario_claim_reliquary", manualActionDice: [5, 4] }, ruleset, RELIC_HUNT_SCENARIO);
      assert.equal(cl2.ok, true);
      store.replaceMatchState(cl2.state);
      markVerified("III", "gd_relichunter", store.getState());

      // 2. Protect the Relic (ledge-fall OoA on [HT1]) + Resist and Bite + Blood Sacrifice (3 kills) + Implacable Control (3 consecutive turns near REL 5)
      store.applyMatchStateMutation((d) => {
        d.activeActivation = null;
        d.units[st1Id].flags = ["down"];
      });
      store.startUnitActivation({ unitId: st1Id, moveAllowanceInches: 6, dashAllowanceInches: 6, beganActivationDown: true });
      const sw = extractUnitCombatActions(store.getState(), ruleset, st1Id).find((a) => a.actionMode === "fight")!;
      // Step 1 -> Step 2 (knocks standing TOUGH-Ready [HT1] Down via 9+ -> strips TOUGH -> Down!) -> combat_ledge_fall -> Fails Ledge Check -> Falling Injury OoA!
      const p1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: st1Id, action: sw, targetUnitId: ht1Id, manualActionDice: [6, 5, 4] });
      store.commitExternalCombatResult(p1.state, { attackerId: st1Id, actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
      const p2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { [ht1Id]: { useBloodbath: true } }, manualInjuryDice: [5, 5, 4] });
      assert.equal(p2.stage, "combat_ledge_fall");
      store.commitExternalCombatResult(p2.state, { attackerId: st1Id, actionMode: "fight", isMeleeAttack: true, unitDeltas: p2.committedPlan?.unitDeltas ?? [], combatLogEntry: p2.committedLogEntry ?? null });
      const p3 = resolveMultiStepCombatLedgeFall({ state: store.getState(), ruleset, reactionId: getPendingCombatLedgeFall(store.getState())!.reactionId, manualActionDice: [2, 2], manualFallInjuryDice: [6, 6, 5] });
      assert.equal(p3.stage, "done");
      store.commitExternalCombatResult(p3.state, { attackerId: st1Id, actionMode: "fight", isMeleeAttack: true, unitDeltas: p3.committedPlan?.unitDeltas ?? [], combatLogEntry: p3.committedLogEntry ?? null });
      markVerified("III", "gd_protecttherelic", store.getState());
      markVerified("III", "gd_resistandbite", store.getState());

      // Kill HT2 and HT3 for Blood Sacrifice (3 total kills by ST1)
      for (const tid of [ht2Id, "rh_ht3"]) {
        store.updateActiveActivation({ fightUsed: false, fightWeaponsUsed: [] }, { commit: false });
        const actF = extractUnitCombatActions(store.getState(), ruleset, st1Id).find((a) => a.actionMode === "fight")!;
        const k1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: st1Id, action: actF, targetUnitId: tid, manualActionDice: [6, 5, 4] });
        store.commitExternalCombatResult(k1.state, { attackerId: st1Id, actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
        const k2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { [tid]: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
        store.commitExternalCombatResult(k2.state, { attackerId: st1Id, actionMode: "fight", isMeleeAttack: true, unitDeltas: k2.committedPlan?.unitDeltas ?? [], combatLogEntry: k2.committedLogEntry ?? null });
      }
      markVerified("III", "gd_bloodsacrifice", store.getState());

      // Implacable Control: end Activation within 1" of REL 5 on Turns 1, 2, 3
      const rh5 = ensureRelicHuntData(store.getState(), ruleset).reliquaries.find((r) => r.number === 5)!;
      for (const t of [1, 2, 3]) {
        store.applyMatchStateMutation((d) => {
          d.turn = t;
          d.units[st1Id].x = rh5.x;
          d.units[st1Id].y = rh5.y;
          d.units[st1Id].flags = [];
          d.activeActivation = null;
        });
        store.startUnitActivation({ unitId: st1Id, moveAllowanceInches: 6, dashAllowanceInches: 6 });
        store.endUnitActivation();
      }
      markVerified("III", "gd_implacablecontrol", store.getState());
    }

    // ---- VII. Supply Raid (5 Deeds) ----
    {
      const sAtt = makeUnit({ id: "sr_att", code: "SA", name: "Raider", side: "south", modelId: "md_shocktrooper", factionId: "fc_newantioch", meleeDice: 1, equipmentIds: ["eq_sword"] });
      const nDef = makeUnit({ id: "sr_def", code: "ND", name: "Defender", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", meleeDice: 1, equipmentIds: ["eq_trenchclub"] });
      const sInv = makeUnit({ id: "sr_inv", code: "SI", name: "Invader", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
      const store = createScenarioStore({
        scenarioId: "supply_raid",
        southProfiles: [sAtt, sInv],
        northProfiles: [nDef],
        units: {
          sr_att: { x: 14.0, y: 18.0, z: 0, rot: 0, markers: {}, flags: [] },
          sr_inv: { x: 24.0, y: 31.0, z: 0, rot: 0, markers: { blood: 3 }, flags: ["down"] },
          sr_def: { x: 24.0, y: 32.1, z: 0, rot: 180, markers: {}, flags: [] },
        },
      });
      store.applyMatchStateMutation((d) => {
        const sr = ensureSupplyRaidData(d, ruleset);
        sr.attackerSide = "south";
        sr.defenderSide = "north";
        sr.caches = [
          { id: "cache_1", number: 1, label: "CACHE 1", x: 14.0, y: 18.8, z: 0, radiusInches: 0.5, placedBySide: "north", intact: true },
          { id: "cache_2", number: 2, label: "CACHE 2", x: 14.8, y: 18.0, z: 0, radiusInches: 0.5, placedBySide: "north", intact: true },
          { id: "cache_3", number: 3, label: "CACHE 3", x: 20.0, y: 20.0, z: 0, radiusInches: 0.5, placedBySide: "north", intact: true },
          { id: "cache_4", number: 4, label: "CACHE 4", x: 26.0, y: 20.0, z: 0, radiusInches: 0.5, placedBySide: "north", intact: true },
          { id: "cache_5", number: 5, label: "CACHE 5", x: 20.0, y: 26.0, z: 0, radiusInches: 0.5, placedBySide: "north", intact: true },
        ];
        // Put enemy within 1" of sr_att for Daring Raid
        d.units["sr_def_near"] = { x: 13.0, y: 18.0, z: 0, rot: 180, markers: {}, flags: [] };
        d.rosters.north.profiles.push(makeUnit({ id: "sr_def_near", code: "N2", name: "Guard", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] }));
        syncSupplyRaidVisualsAndVp(d, ruleset);
      });

      // Daring Raid + Rampage (destroy cache_1 & cache_2 while within 1" of enemy)
      let st = applyMatchAction(store.getState(), { type: "start_activation", side: "south", unitId: "sr_att" }, ruleset, SUPPLY_RAID_SCENARIO).state;
      const attFightKey = extractUnitCombatActions(st, ruleset, "sr_att").find((a) => a.actionMode === "fight")!.actionKey;
      const cacheRes1 = applyMatchAction(st, { type: "declare_attack", side: "south", unitId: "sr_att", targetScenarioMarkerId: "cache_1", actionKey: attFightKey, manualActionDice: [5, 4, 3] }, ruleset, SUPPLY_RAID_SCENARIO);
      assert.equal(cacheRes1.ok, true);
      store.replaceMatchState(cacheRes1.state);
      markVerified("VII", "gd_daringraid", store.getState());
      store.updateActiveActivation({ fightUsed: false, fightWeaponsUsed: [] }, { commit: false });
      const cacheRes2 = applyMatchAction(store.getState(), { type: "declare_attack", side: "south", unitId: "sr_att", targetScenarioMarkerId: "cache_2", actionKey: attFightKey, manualActionDice: [5, 4, 3] }, ruleset, SUPPLY_RAID_SCENARIO);
      assert.equal(cacheRes2.ok, true);
      store.replaceMatchState(cacheRes2.state);
      markVerified("VII", "gd_rampage", store.getState());

      // Stop Them! (Defender kills enemy partially/fully inside Defender DZ via multi-step Bloodbath)
      store.endUnitActivation();
      store.startUnitActivation({ unitId: "sr_def", moveAllowanceInches: 6, dashAllowanceInches: 6 });
      const club = extractUnitCombatActions(store.getState(), ruleset, "sr_def").find((a) => a.actionMode === "fight")!;
      const st1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "sr_def", action: club, targetUnitId: "sr_inv", manualActionDice: [6, 5, 4] });
      store.commitExternalCombatResult(st1.state, { attackerId: "sr_def", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
      const st2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { sr_inv: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
      store.commitExternalCombatResult(st2.state, { attackerId: "sr_def", actionMode: "fight", isMeleeAttack: true, unitDeltas: st2.committedPlan?.unitDeltas ?? [], combatLogEntry: st2.committedLogEntry ?? null });
      markVerified("VII", "gd_stopthem", store.getState());

      // Hold Your Ground + Save the Supplies! (3 caches intact at end of game)
      const draftSr = structuredClone(store.getState());
      draftSr.units["sr_def"].flags = ["down"];
      draftSr.units["sr_def_near"].flags = ["down"];
      beginMoralePhase(draftSr, ruleset, SUPPLY_RAID_SCENARIO);
      const srMRes = resolveSideMoraleCheck(draftSr, ruleset, SUPPLY_RAID_SCENARIO, { side: "north", mode: "manual_dice", manualDice: [5, 5] });
      assert.equal(srMRes.ok, true);
      markVerified("VII", "gd_holdyourground", draftSr);
      SUPPLY_RAID_SCENARIO.evaluateEndOfGameBonusVp?.(draftSr, ruleset);
      markVerified("VII", "gd_savethesupplies", draftSr);
    }

    // ---- VIII. From Below (5 Deeds) ----
    {
      const pitPiece: TerrainPiece = {
        id: "fb_pit_1",
        label: "Central Ichor Pit",
        presetId: "crater",
        floorZ: 0,
        blockingZ: 0,
        tags: ["ichor_pit", "difficult"],
        points: rectPoly(16, 16, 20, 20),
      };
      const s1 = makeUnit({ id: "fb_s1", code: "S1", name: "Harvester", side: "south", modelId: "md_shocktrooper", factionId: "fc_newantioch", meleeDice: 1, equipmentIds: ["eq_sword"] });
      const n1 = makeUnit({ id: "fb_n1", code: "N1", name: "Down Carrier", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      const n2 = makeUnit({ id: "fb_n2", code: "N2", name: "Guard", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      const store = createScenarioStore({
        scenarioId: "from_below",
        dzDepth: 4,
        terrain: [pitPiece],
        southProfiles: [s1],
        northProfiles: [n1, n2],
        units: {
          fb_s1: { x: 18.0, y: 18.0, z: 0, rot: 0, markers: {}, flags: [] },
          fb_n1: { x: 18.0, y: 19.1, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down"] },
          fb_n2: { x: 12.0, y: 18.0, z: 0, rot: 180, markers: { blood: 5 }, flags: ["down"] },
        },
      });
      store.applyMatchStateMutation((d) => {
        const fb = ensureFromBelowData(d);
        fb.carriedSamplesByUnitId["fb_n1"] = 3;
        syncFromBelowVisuals(d, ruleset);
      });

      // 1. Splash Back (started Activation inside pit + multi-step melee OoA on n1) + Steal Samples first
      store.startUnitActivation({ unitId: "fb_s1", moveAllowanceInches: 6, dashAllowanceInches: 6 });
      const stealRes = applyMatchAction(store.getState(), { type: "unit_special_action", side: "south", unitId: "fb_s1", actionId: "scenario_steal_samples", targetUnitId: "fb_n1" }, ruleset, FROM_BELOW_SCENARIO);
      store.replaceMatchState(stealRes.state);

      const swFb = extractUnitCombatActions(store.getState(), ruleset, "fb_s1").find((a) => a.actionMode === "fight")!;
      const f1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "fb_s1", action: swFb, targetUnitId: "fb_n1", manualActionDice: [6, 5, 4] });
      store.commitExternalCombatResult(f1.state, { attackerId: "fb_s1", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
      const f2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { fb_n1: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
      store.commitExternalCombatResult(f2.state, { attackerId: "fb_s1", actionMode: "fight", isMeleeAttack: true, unitDeltas: f2.committedPlan?.unitDeltas ?? [], combatLogEntry: f2.committedLogEntry ?? null });
      markVerified("VIII", "gd_splashback", store.getState());

      // 2. For Science (3 secured) + Ichor Frenzy (wholly in enemy DZ) + Vial Thief (secured stolen sample)
      store.applyMatchStateMutation((d) => {
        d.units["fb_s1"].x = 18.0;
        d.units["fb_s1"].y = 35.4;
      });
      const secRes = applyMatchAction(store.getState(), { type: "unit_special_action", side: "south", unitId: "fb_s1", actionId: "scenario_secure_samples" }, ruleset, FROM_BELOW_SCENARIO);
      store.replaceMatchState(secRes.state);
      markVerified("VIII", "gd_forscience", store.getState());
      markVerified("VIII", "gd_ichorfrenzy", store.getState());
      markVerified("VIII", "gd_vialthief", store.getState());

      // 3. Sadistic Wretch: forced move of enemy into Ichor Pit triggers Volatile Injury -> OoA
      const sadStore = createScenarioStore({
        scenarioId: "from_below",
        dzDepth: 4,
        terrain: [pitPiece],
        southProfiles: [makeUnit({ id: "sw_s", code: "SW", name: "Pusher", side: "south", modelId: "md_shocktrooper", factionId: "fc_newantioch", equipmentIds: ["eq_sword"] })],
        northProfiles: [makeUnit({ id: "sw_n", code: "VN", name: "Victim", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] })],
        units: {
          sw_s: { x: 14.5, y: 18.0, z: 0, rot: 0, markers: {}, flags: [] },
          sw_n: { x: 17.5, y: 18.0, z: 0, rot: 180, markers: {}, flags: ["down"] },
        },
      });
      const sadDraft = structuredClone(sadStore.getState());
      ensureFromBelowData(sadDraft);
      const pushRes = checkIchorPitForcedMove(
        sadDraft,
        "sw_n",
        "sw_s",
        () => 0.99,
        ruleset,
        { x: 14.8, y: 18.0, z: 0 }
      );
      assert.equal(pushRes.triggered, true);
      assert.equal(pushRes.outOfAction, true);
      markVerified("VIII", "gd_sadisticwretch", sadDraft);
    }

    // ---- IX. Fields of Glory (8 Deeds) ----
    {
      const blockerWall: TerrainPiece = {
        id: "fog_wall",
        label: "Blocking Wall",
        presetId: "wall",
        floorZ: 0,
        blockingZ: 5.0,
        tags: ["impassable", "blocking"],
        points: rectPoly(15.0, 14.0, 21.0, 14.6),
      };
      const mudPatch: TerrainPiece = {
        id: "fog_mud",
        label: "Mud Pit",
        presetId: "crater",
        floorZ: 0,
        blockingZ: 0,
        tags: ["difficult"],
        points: rectPoly(16.0, 16.0, 20.0, 20.0),
      };
      const northTrench: TerrainPiece = {
        id: "fog_trench",
        label: "Assault Trench",
        presetId: "trench",
        floorZ: -2.0,
        blockingZ: -2.0,
        tags: ["trench", "cover"],
        partRole: "trench_lane",
        points: rectPoly(14.0, 23.5, 22.0, 26.5),
      };

      const s1 = makeUnit({ id: "fg_s1", code: "S1", name: "Raider", side: "south", modelId: "md_shocktrooper", factionId: "fc_newantioch", meleeDice: 1, equipmentIds: ["eq_sword"] });
      const sSac = makeUnit({ id: "fg_s2", code: "S2", name: "Fallen Ally", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", equipmentIds: ["eq_boltactionrifle"] });
      const nE1 = makeUnit({ id: "fg_ne1", code: "E1", name: "Enemy Elite 1", side: "north", modelId: "md_hereticpriest", factionId: "fc_hereticlegion", keywords: ["ELITE"], equipmentIds: ["eq_trenchclub"] });
      const nE2 = makeUnit({ id: "fg_ne2", code: "E2", name: "Enemy Elite 2", side: "north", modelId: "md_hereticchorister", factionId: "fc_hereticlegion", keywords: ["ELITE"], equipmentIds: ["eq_trenchclub"] });
      const nT3 = makeUnit({ id: "fg_nt3", code: "T3", name: "Enemy Trooper", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });

      const store = createScenarioStore({
        scenarioId: "fields_of_glory",
        terrain: [blockerWall, mudPatch, northTrench],
        southProfiles: [s1, sSac],
        northProfiles: [nE1, nE2, nT3],
        units: {
          fg_s1: { x: 18.0, y: 12.0, z: 0, rot: 0, markers: {}, flags: [] },
          fg_s2: { x: 25.0, y: 12.0, z: 0, rot: 0, markers: { blood: 3 }, flags: ["down"] },
          fg_ne1: { x: 18.0, y: 17.5, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down", "tough_spent"] },
          fg_ne2: { x: 19.2, y: 17.5, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down", "tough_spent"] },
          fg_nt3: { x: 16.8, y: 17.5, z: 0, rot: 180, markers: { blood: 3 }, flags: ["down"] },
        },
      });

      // First: mark fg_ne1 as prior killer (for Personal Revenge)
      store.applyMatchStateMutation((d) => {
        d.scenarioState!.customData = { unitIdsThatKilledOpponent: ["fg_ne1"] };
      });

      // Start activation of fg_s1 (cannot see fg_ne1 through blockerWall)
      store.startUnitActivation({ unitId: "fg_s1", moveAllowanceInches: 12, dashAllowanceInches: 6 });

      // No Escape: charge into contact with fg_ne1
      store.updateActiveActivation({ movementSlot: "charge", activeDragMode: "charge", chargeTargetIds: ["fg_ne1"], chargeSucceeded: true }, { commit: false });
      store.commitActivatedUnitMove({ unitId: "fg_s1", x: 18.0, y: 16.3, z: 0, rot: 0, spentInches: 5.0, mode: "charge" });
      markVerified("IX", "gd_noescape", store.getState());

      // Risk It All deduplication test: 1 single Risky combatLogEntry committed twice (Step 2 -> Ledge/PostDamage) MUST NOT claim Risk It All!
      const singleRiskyEntry: CombatLogEntry = {
        id: "dedup_risky_log_1",
        timestamp: Date.now(),
        turn: 1,
        kind: "fight",
        attackerId: "fg_s1",
        attackerLabel: "[S1]",
        weaponOrSpellLabel: "Risky Strike",
        targetLabel: "[E1]",
        actionOutcome: "SUCCESS",
        isMeleeAttack: true,
        wasRiskyRoll: true,
        targets: [],
      };
      store.commitExternalCombatResult(store.getState(), { attackerId: "fg_s1", actionMode: "fight", isMeleeAttack: true, combatLogEntry: singleRiskyEntry });
      store.commitExternalCombatResult(store.getState(), { attackerId: "fg_s1", actionMode: "fight", isMeleeAttack: true, combatLogEntry: singleRiskyEntry });
      assert.equal(
        store.getState().scenarioState?.claimedDeeds.gd_riskitall,
        undefined,
        "1 single Risky attack committed twice across multi-step stages must NOT double-count into Risk It All"
      );

      // Now pass a real 2nd Risky roll (UI Dash via EngineStore.updateActiveActivation!) -> claims Risk It All!
      store.updateActiveActivation({ dashAttempted: true, dashPassed: true });
      markVerified("IX", "gd_riskitall", store.getState());

      // Kill E1 (with Diving Charge + Bloodbath on Difficult mud!) -> Death From Above, Personal Revenge, The Real Killer
      store.updateActiveActivation({ divingChargeBonusPending: true }, { commit: false });
      for (const tid of ["fg_ne1", "fg_ne2", "fg_nt3"]) {
        store.updateActiveActivation({ fightUsed: false, fightWeaponsUsed: [] }, { commit: false });
        const actF = extractUnitCombatActions(store.getState(), ruleset, "fg_s1").find((a) => a.actionMode === "fight")!;
        const r1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "fg_s1", action: actF, targetUnitId: tid, manualActionDice: [6, 5, 4, 3] });
        store.commitExternalCombatResult(r1.state, { attackerId: "fg_s1", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
        const r2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { [tid]: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
        store.commitExternalCombatResult(r2.state, { attackerId: "fg_s1", actionMode: "fight", isMeleeAttack: true, unitDeltas: r2.committedPlan?.unitDeltas ?? [], combatLogEntry: r2.committedLogEntry ?? null });
      }
      markVerified("IX", "gd_deathfromabove", store.getState());
      markVerified("IX", "gd_personalrevenge", store.getState());
      markVerified("IX", "gd_therealkiller", store.getState());
      markVerified("IX", "gd_elitehunter", store.getState());
      markVerified("IX", "gd_reaper", store.getState());

      // Trench Raider: move into northTrench (wholly within 8" of North DZ, 0 enemies within 1")
      store.commitActivatedUnitMove({ unitId: "fg_s1", x: 18.0, y: 25.0, z: -2.0, rot: 0, spentInches: 2.0, mode: "dash" });
      markVerified("IX", "gd_trenchraider", store.getState());
    }

    // ---- XI. The High Ground (5 Deeds) ----
    {
      const obj1: TerrainPiece = { id: "hg_o1", label: "OBJ 1 (+5)", presetId: "hill", floorZ: 5.0, blockingZ: 5.0, tags: ["elevated", "high_ground"], objectiveId: "obj_1", points: rectPoly(6, 10, 12, 16) };
      const obj2: TerrainPiece = { id: "hg_o2", label: "OBJ 2 (+7.5)", presetId: "hill", floorZ: 7.5, blockingZ: 7.5, tags: ["elevated", "high_ground"], objectiveId: "obj_2", points: rectPoly(18, 10, 24, 16) };
      const obj3: TerrainPiece = { id: "hg_o3", label: "OBJ 3 (+5)", presetId: "hill", floorZ: 5.0, blockingZ: 5.0, tags: ["elevated", "high_ground"], objectiveId: "obj_3", points: rectPoly(6, 20, 10, 24) };
      const obj4: TerrainPiece = { id: "hg_o4", label: "OBJ 4 (+5)", presetId: "hill", floorZ: 5.0, blockingZ: 5.0, tags: ["elevated", "high_ground"], objectiveId: "obj_4", points: rectPoly(14, 20, 18, 24) };
      const obj5: TerrainPiece = { id: "hg_o5", label: "OBJ 5 (+5)", presetId: "hill", floorZ: 5.0, blockingZ: 5.0, tags: ["elevated", "high_ground"], objectiveId: "obj_5", points: rectPoly(22, 20, 26, 24) };
      const lowWall: TerrainPiece = { id: "hg_cover", label: "Parapet", presetId: "cover_wall", floorZ: 7.5, blockingZ: 8.1, tags: ["cover"], partRole: "cover", objectiveId: "obj_2", points: rectPoly(20.6, 11.5, 21.0, 14.5) };

      const sSniper = makeUnit({ id: "hg_s1", code: "SP", name: "Marksman", side: "south", modelId: "md_sniperpriest", factionId: "fc_newantioch", rangedDice: 2, equipmentIds: ["eq_sniperrifle"] });
      const sMelee = makeUnit({ id: "hg_s2", code: "ST", name: "Stormer", side: "south", modelId: "md_shocktrooper", factionId: "fc_newantioch", meleeDice: 1, equipmentIds: ["eq_sword"] });
      const n1 = makeUnit({ id: "hg_n1", code: "N1", name: "High Target", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      const n2 = makeUnit({ id: "hg_n2", code: "N2", name: "Parapet Defender", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });
      const n3 = makeUnit({ id: "hg_n3", code: "N3", name: "Ledge Victim", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion", equipmentIds: ["eq_trenchclub"] });

      const store = createScenarioStore({
        scenarioId: "the_high_ground",
        terrain: [obj1, obj2, obj3, obj4, obj5, lowWall],
        scenarioMarkers: [
          { id: "obj_1", label: "OBJ 1", kind: "objective", x: 9, y: 13, z: 5.0 },
          { id: "obj_2", label: "OBJ 2", kind: "objective", x: 21, y: 13, z: 7.5 },
          { id: "obj_3", label: "OBJ 3", kind: "objective", x: 8, y: 22, z: 5.0 },
          { id: "obj_4", label: "OBJ 4", kind: "objective", x: 16, y: 22, z: 5.0 },
          { id: "obj_5", label: "OBJ 5", kind: "objective", x: 24, y: 22, z: 5.0 },
        ],
        southProfiles: [sSniper, sMelee],
        northProfiles: [n1, n2, n3],
        units: {
          hg_s1: { x: 9.0, y: 13.0, z: 5.0, rot: 90, markers: {}, flags: [] },
          hg_s2: { x: 20.0, y: 13.0, z: 7.5, rot: 90, markers: {}, flags: [] },
          hg_n1: { x: 22.0, y: 14.8, z: 7.5, rot: 270, markers: { blood: 3 }, flags: ["down"] },
          hg_n2: { x: 21.55, y: 13.0, z: 7.5, rot: 270, markers: { blood: 3 }, flags: ["down"] },
          hg_n3: { x: 18.6, y: 13.0, z: 7.5, rot: 270, markers: { blood: 1 }, flags: [] },
        },
      });

      // 1. Down with You (Ranged kill from OBJ 1 (+5") against enemy on taller OBJ 2 (+7.5") via Step 2 Bloodbath)
      store.startUnitActivation({ unitId: "hg_s1", moveAllowanceInches: 6, dashAllowanceInches: 6 });
      const srAct = extractUnitCombatActions(store.getState(), ruleset, "hg_s1").find((a) => a.sourceId === "eq_sniperrifle")!;
      const d1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "hg_s1", action: srAct, targetUnitId: "hg_n1", manualActionDice: [6, 5, 4, 3] });
      store.commitExternalCombatResult(d1.state, { attackerId: "hg_s1", actionMode: "shoot", isMeleeAttack: false, combatLogEntry: null });
      const d2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { hg_n1: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
      store.commitExternalCombatResult(d2.state, { attackerId: "hg_s1", actionMode: "shoot", isMeleeAttack: false, unitDeltas: d2.committedPlan?.unitDeltas ?? [], combatLogEntry: d2.committedLogEntry ?? null });
      markVerified("XI", "gd_downwithyou", store.getState());
      store.endUnitActivation();

      // 2. Castle Raider (Defended Obstacle melee kill across lowWall on OBJ 2) + Death From Above (with Diving Charge)
      store.startUnitActivation({ unitId: "hg_s2", moveAllowanceInches: 6, dashAllowanceInches: 6 });
      store.updateActiveActivation({ divingChargeBonusPending: true }, { commit: false });
      const swHg = extractUnitCombatActions(store.getState(), ruleset, "hg_s2").find((a) => a.actionMode === "fight")!;
      const c1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "hg_s2", action: swHg, targetUnitId: "hg_n2", manualActionDice: [6, 5, 4, 3] });
      assert.equal(getPendingCombatPreInjury(c1.state)!.payload.finalization.usedDefendedObstacle, true);
      assert.equal(getPendingCombatPreInjury(c1.state)!.payload.finalization.usedDivingCharge, true);
      store.commitExternalCombatResult(c1.state, { attackerId: "hg_s2", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
      const c2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, perTargetModifiers: { hg_n2: { useBloodbath: true } }, manualInjuryDice: [6, 5, 5] });
      store.commitExternalCombatResult(c2.state, { attackerId: "hg_s2", actionMode: "fight", isMeleeAttack: true, unitDeltas: c2.committedPlan?.unitDeltas ?? [], combatLogEntry: c2.committedLogEntry ?? null });
      markVerified("XI", "gd_castleraider", store.getState());
      markVerified("XI", "gd_deathfromabove", store.getState());

      // 3. Back to the Mud (Ledge Fall OoA off OBJ 2)
      store.updateActiveActivation({ fightUsed: false, fightWeaponsUsed: [] }, { commit: false });
      const swHg2 = extractUnitCombatActions(store.getState(), ruleset, "hg_s2").find((a) => a.actionMode === "fight")!;
      const b1 = startMultiStepCombatSubAttack({ state: store.getState(), ruleset, attackerId: "hg_s2", action: swHg2, targetUnitId: "hg_n3", manualActionDice: [6, 5, 4] });
      // Standing n3 takes Down (7-8) -> pauses on combat_ledge_fall (at 0.6" from +7.5" edge!)
      if (b1.stage === "combat_pre_injury") {
        store.commitExternalCombatResult(b1.state, { attackerId: "hg_s2", actionMode: "fight", isMeleeAttack: true, combatLogEntry: null });
        const b2 = resolveMultiStepCombatPreInjury({ state: store.getState(), ruleset, reactionId: getPendingCombatPreInjury(store.getState())!.reactionId, manualInjuryDice: [4, 4] });
        assert.equal(b2.stage, "combat_ledge_fall");
        store.commitExternalCombatResult(b2.state, { attackerId: "hg_s2", actionMode: "fight", isMeleeAttack: true, unitDeltas: b2.committedPlan?.unitDeltas ?? [], combatLogEntry: b2.committedLogEntry ?? null });
      } else {
        assert.equal(b1.stage, "combat_ledge_fall");
        store.commitExternalCombatResult(b1.state, { attackerId: "hg_s2", actionMode: "fight", isMeleeAttack: true, unitDeltas: b1.committedPlan?.unitDeltas ?? [], combatLogEntry: b1.committedLogEntry ?? null });
      }
      const b3 = resolveMultiStepCombatLedgeFall({ state: store.getState(), ruleset, reactionId: getPendingCombatLedgeFall(store.getState())!.reactionId, manualActionDice: [2, 2], manualFallInjuryDice: [6, 6, 5, 5] });
      assert.equal(b3.stage, "done");
      store.commitExternalCombatResult(b3.state, { attackerId: "hg_s2", actionMode: "fight", isMeleeAttack: true, unitDeltas: b3.committedPlan?.unitDeltas ?? [], combatLogEntry: b3.committedLogEntry ?? null });
      markVerified("XI", "gd_backtothemud", store.getState());

      // 4. King of the Hill (visit all 5 Objectives)
      for (const pt of [
        { x: 9, y: 13, z: 5.0 },
        { x: 21, y: 13, z: 7.5 },
        { x: 8, y: 22, z: 5.0 },
        { x: 16, y: 22, z: 5.0 },
        { x: 24, y: 22, z: 5.0 },
      ]) {
        store.commitActivatedUnitMove({ unitId: "hg_s2", x: pt.x, y: pt.y, z: pt.z, rot: 0, spentInches: 0.5, mode: "move" });
      }
      markVerified("XI", "gd_kingofthehill", store.getState());
    }

    assert.equal(
      verifiedKeys.size,
      38,
      `Expected all 38/38 in-match Glorious Deeds verified, got ${verifiedKeys.size}`
    );
  });

  it("3. Deliverable 2 — Scenario II Mandatory ELITE Lock, 1-3 Marks Picker UX (no accidental lock trap) & Viewer-Scoped Asymmetric Intel Highlights", () => {
    const elite1 = makeUnit({ id: "e1", code: "LT", name: "Lieutenant", side: "south", modelId: "md_lieutenant", factionId: "fc_newantioch", ducats: 120, keywords: ["ELITE", "LEADER"] });
    const elite2 = makeUnit({ id: "e2", code: "SP", name: "Sniper Priest", side: "south", modelId: "md_sniperpriest", factionId: "fc_newantioch", ducats: 90, keywords: ["ELITE"] });
    const troop1 = makeUnit({ id: "t1", code: "Y1", name: "Yeoman 1", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", ducats: 45 });
    const troop2 = makeUnit({ id: "t2", code: "Y2", name: "Yeoman 2", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch", ducats: 55 });

    // 3A. Auto-promotes benched ELITE within Ducat/Field caps by swapping out lowest-cost non-ELITE troop
    const enforced = enforceHuntForHeroesMandatoryElites({
      models: [
        { index: 0, profile: elite1, ducats: 120, glory: 0, benched: false },
        { index: 1, profile: troop1, ducats: 45, glory: 0, benched: false },
        { index: 2, profile: troop2, ducats: 55, glory: 0, benched: false },
        { index: 3, profile: elite2, ducats: 90, glory: 0, benched: true },
      ],
      ruleset,
      factionId: "fc_newantioch",
      ducatLimit: 270,
      fieldStrengthLimit: 3,
    });
    assert.equal(enforced.benchedByIndex[0], false, "ELITE 1 stays active");
    assert.equal(enforced.benchedByIndex[3], false, "Benched ELITE 2 auto-promoted");
    assert.equal(enforced.benchedByIndex[1], true, "Lowest-cost non-ELITE troop1 swapped out to respect fieldStrengthLimit=3 & ducatLimit=270");
    assert.equal(enforced.benchedByIndex[2], false, "Higher-cost troop2 kept active (120+90+55=265 <= 270)");
    assert.equal(enforced.allEligibleElitesFielded, true);

    // 3B. Blocks ELITE demotion when any non-ELITE is still Active; allows when all active models are ELITE
    const demoteBlocked = canDemoteHuntForHeroesUnit({
      models: [
        { index: 0, profile: elite1, benched: false },
        { index: 2, profile: troop2, benched: false },
      ],
      index: 0,
      ruleset,
      factionId: "fc_newantioch",
    });
    assert.equal(demoteBlocked.allowed, false);

    const demoteAllowedAllElites = canDemoteHuntForHeroesUnit({
      models: [
        { index: 0, profile: elite1, benched: false },
        { index: 1, profile: elite2, benched: false },
      ],
      index: 1,
      ruleset,
      factionId: "fc_newantioch",
    });
    assert.equal(demoteAllowedAllElites.allowed, true);

    // 3C. CombatPanel Scenario II Marks picker starts at 0 Marks checked (no 1-click trap) + clear 1-3 helper text
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const st3 = bench.tourSteps[2].buildStepState!(7403);
    const store = new EngineStore(ruleset);
    store.replaceMatchState(st3);

    const dom = installMiniDom();
    try {
      const root = dom.document.createElement("div");
      dom.document.body.appendChild(root);
      const panel = new CombatPanel(root as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      const html0 = root.innerHTML;
      assert.match(
        html0,
        /Marks \(0\/3 — pick 1–3: \+2 EoG VP each; all needed for Kill their Leaders\)/
      );
      const lockBtn0 = root.querySelector("#pds-lock-btn") as unknown as { disabled: boolean };
      assert.equal(lockBtn0.disabled, true, "Lock Intel must start disabled until player deliberately picks 1..3 Marks");

      // Click 2 enemy Mark pills -> Lock Intel unlocks & staged preview updates live!
      const markBtns = root.querySelectorAll("[data-pds-mark]");
      assert.equal(markBtns.length, 3);
      markBtns[0].click();
      markBtns[1].click();
      const lockBtn2 = root.querySelector("#pds-lock-btn") as unknown as { disabled: boolean };
      assert.equal(lockBtn2.disabled, false);
      const stagedPrev = panel.getStagedPostDeploySecretPreview();
      assert.ok(stagedPrev && stagedPrev.markUnitIds.length === 2);

      // 3D. Viewer-scoped asymmetric Secret Intel highlights:
      // Human vs Bot -> South human sees own Asset & Marks; Bot's unrevealed picks stay hidden
      const hpId = st3.rosters.north.profiles[0].id;
      const dcId = st3.rosters.north.profiles[1].id;
      const ltId = st3.rosters.south.profiles[0].id;
      const spId = st3.rosters.south.profiles[1].id;

      const vsBotState = structuredClone(st3);
      vsBotState.matchConfig!.provingGround = false;
      vsBotState.matchConfig!.controllers = { south: "human", north: "ai" };
      vsBotState.scenarioState!.phase = "activation";
      vsBotState.scenarioState!.postDeploySecret = {
        completedSides: { south: true, north: true },
        selections: {
          south: { assetUnitId: ltId, markUnitIds: [hpId, dcId] },
          north: { assetUnitId: hpId, markUnitIds: [spId] },
        },
        revealedKeys: [],
      };
      const botView = resolveVisibleSecretIntelForViewer(vsBotState);
      assert.equal(botView.viewerScope, "south");
      assert.ok(botView.unitHighlights.some((h) => h.unitId === ltId && h.badgeText === "🛡 ASSET"));
      assert.ok(botView.unitHighlights.some((h) => h.unitId === hpId && h.badgeText === "🎯 MARK"));
      assert.ok(botView.unitHighlights.some((h) => h.unitId === dcId && h.badgeText === "🎯 MARK"));
      assert.equal(
        botView.unitHighlights.some((h) => h.unitId === spId),
        false,
        "Unrevealed Bot Mark on South unit must remain masked in Human vs Bot"
      );

      // Hotseat -> locked unrevealed picks masked on shared screen until revealed; staged pick visible while choosing
      const hotseatLocked = structuredClone(vsBotState);
      hotseatLocked.matchConfig!.controllers = { south: "human", north: "human" };
      const hotseatMasked = resolveVisibleSecretIntelForViewer(hotseatLocked);
      assert.equal(hotseatMasked.viewerScope, "shared_hotseat");
      assert.equal(hotseatMasked.unitHighlights.length, 0, "Hotseat locked unrevealed intel must be masked");

      // Revealed / Referee Override -> shows both sides' picks with S:/N: disambiguation
      const refereeView = resolveVisibleSecretIntelForViewer(hotseatLocked, {
        refereeOverride: true,
      });
      assert.equal(refereeView.viewerScope, "all");
      assert.ok(refereeView.unitHighlights.some((h) => h.unitId === spId && /N:🎯/.test(h.badgeText)));
      assert.ok(refereeView.unitHighlights.some((h) => h.unitId === hpId && /N:🛡/.test(h.badgeText) && /S:🎯/.test(h.badgeText)));
    } finally {
      dom.cleanup();
    }
  });

  it("4. Deliverable 3 — XcomHoverCard Step 1 leads with conditional If-Hit Down/Kill odds + secondary Overall Kill subline", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const st4 = bench.tourSteps[3].buildStepState!(42);
    const spId = bench.tourSteps[3].actorId;
    const hpId = bench.tourSteps[3].focusTargetId!;
    const store = new EngineStore(ruleset);
    store.replaceMatchState(st4);
    store.startUnitActivation({ unitId: spId, moveAllowanceInches: 6, dashAllowanceInches: 6 });

    const sniperAct = extractUnitCombatActions(store.getState(), ruleset, spId).find(
      (a) => a.sourceId === "eq_sniperrifle"
    )!;
    const preview = buildCombatPreviewContext({
      state: store.getState(),
      ruleset,
      attackerId: spId,
      action: sniperAct,
      targetUnitId: hpId,
    })!;
    const odds = preview.odds!;
    const maxOdds = preview.maxSpendOdds!;
    const hitP = odds.action.hitProb;
    const expectedCondKillBase = formatOddsPercent(odds.outOfActionProb / hitP);
    const expectedCondKillMax = formatOddsPercent(maxOdds.outOfActionProb / hitP);
    const expectedCondDownBase = formatOddsPercent(odds.downProb / hitP);
    const expectedCondDownMax = formatOddsPercent(maxOdds.downProb / hitP);
    const expectedOverallKillBase = Math.round(odds.outOfActionProb * 100);
    const expectedOverallKillMax = Math.round(maxOdds.outOfActionProb * 100);

    const dom = installMiniDom();
    try {
      const stage = dom.document.createElement("div");
      dom.document.body.appendChild(stage);
      const card = new XcomHoverCard(stage as unknown as HTMLElement);
      card.setExpanded(true);
      card.update(
        { cursorScreen: { x: 350, y: 260 }, targetScreen: { x: 350, y: 260 }, targetLocked: true },
        preview
      );
      const html = card.getRootEl().innerHTML;
      assert.match(html, /DOWN \(IF HIT\)/);
      assert.match(html, /KILL \(IF HIT\)/);
      assert.ok(
        html.includes(`${expectedCondKillBase} → ${expectedCondKillMax}`),
        `Expected conditional Kill range ${expectedCondKillBase} → ${expectedCondKillMax} in Step 1 Tile 3`
      );
      assert.ok(
        html.includes(`${expectedCondDownBase} → ${expectedCondDownMax}`),
        `Expected conditional Down range ${expectedCondDownBase} → ${expectedCondDownMax} in Step 1 Tile 2`
      );
      assert.ok(
        html.includes(`Overall Kill:`) &&
          html.includes(`${expectedOverallKillBase}%`) &&
          html.includes(`${expectedOverallKillMax}%`),
        "Tile 3 must include compound P(Hit x Kill) Overall Kill secondary subline"
      );
      assert.match(
        html,
        /🩸 Bloodbath \(if Hit\): \d+% Kill • \d+% Down \(\d+% overall\)/
      );
    } finally {
      dom.cleanup();
    }
  });

  it("5. Deliverable 4 & 5 — Pan-Drag Guard (>6px), Two-Step Staged Reinforcement Confirm, Multi-Step Space Progression (Step 6 & Step 13) & GloriousDeedsOverlay 2-Row Layout", () => {
    // 5A. Pan-Drag Guard threshold (>6px suppresses pick clicks)
    assert.equal(CANVAS_PAN_DRAG_SUPPRESS_THRESHOLD_PX, 6);
    assert.equal(shouldSuppressCanvasPickAfterDrag(0), false);
    assert.equal(shouldSuppressCanvasPickAfterDrag(6), false);
    assert.equal(shouldSuppressCanvasPickAfterDrag(6.1), true);
    assert.equal(shouldSuppressCanvasPickAfterDrag(18), true);

    // 5B. Two-Step Staged Reinforcement Confirmation (TurnHud)
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const st5 = bench.tourSteps[4].buildStepState!(7405);
    const reinfUnitId = bench.tourSteps[4].actorId;
    const store5 = new EngineStore(ruleset);
    store5.replaceMatchState(st5);
    store5.setCanvasPickMode({
      kind: "deploy_reinforcement",
      unitId: reinfUnitId,
      side: "south",
    });

    const dom = installMiniDom();
    try {
      const turnMount = dom.document.createElement("div");
      const stageMount = dom.document.createElement("div");
      dom.document.body.appendChild(turnMount);
      dom.document.body.appendChild(stageMount);

      const hud = new TurnHud(turnMount as unknown as HTMLElement, store5, {
        onToast: () => {},
        onOpenMatchSetup: () => {},
        onPanToUnit: () => {},
        onFitBoard: () => {},
      });

      // 1st click stages ghost without committing DEPLOY_REINFORCEMENT yet
      hud.handleCanvasReinforcementPick(reinfUnitId, { x: 24.0, y: 0.9 });
      assert.equal(store5.getState().units[reinfUnitId], undefined, "1st reinforcement click must stage, NOT immediately commit");
      const staged1 = hud.getStagedReinforcement();
      assert.ok(staged1 && staged1.unitId === reinfUnitId);
      assert.ok(turnMount.querySelector("#thud-reinf-confirm"), "Staged reinforcement must show Confirm Deploy button");
      assert.ok(turnMount.querySelector("#thud-reinf-cancel"), "Staged reinforcement must show Cancel button");

      // Overlay pins staged ghost with isStaged: true
      const overlay = buildScenarioCanvasOverlaySpec(
        store5.getState(),
        ruleset,
        RELIC_HUNT_SCENARIO,
        store5.getCanvasPickMode(),
        null,
        { stagedReinforcementGhost: staged1 }
      );
      assert.equal(overlay?.deployGhost?.isStaged, true);

      // Clicking a different spot updates the staged ghost without committing
      hud.handleCanvasReinforcementPick(reinfUnitId, { x: 29.0, y: 0.9 });
      assert.equal(store5.getState().units[reinfUnitId], undefined);
      const staged2 = hud.getStagedReinforcement()!;
      assert.ok(Math.abs(staged2.x - staged1.x) > 1.0);

      // Clicking directly on the staged ghost (<= 1.2 * R) confirms DEPLOY_REINFORCEMENT!
      hud.handleCanvasReinforcementPick(reinfUnitId, { x: staged2.x, y: staged2.y });
      assert.ok(store5.getState().units[reinfUnitId], "2nd click on staged ghost must commit DEPLOY_REINFORCEMENT");
      assert.equal(hud.hasStagedReinforcement(), false);

      // 5C. Multi-Step Space Progression on Combo Tour Steps (Step 6 & Step 13)
      const tourStore = new EngineStore(ruleset);
      tourStore.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
      const combatRoot = dom.document.createElement("div");
      dom.document.body.appendChild(combatRoot);
      const tourCombat = new CombatPanel(combatRoot as unknown as HTMLElement, tourStore, {
        onToast: () => {},
      });

      let stuntPending = false;
      const tourCtrl = new BenchTourController(
        tourStore,
        {
          armCombatStep: (step) => {
            if (step.kind.type === "melee") {
              return tourCombat.armForTourStep({
                actorId: step.actorId,
                mode: "melee",
                weaponId: step.kind.weaponId,
                targetId: step.kind.targetId,
              });
            }
            if (step.kind.type === "special_action") {
              return tourCombat.armForTourStep({
                actorId: step.actorId,
                mode: "special_action",
                actionId: step.kind.actionId,
                targetId: step.kind.targetId,
              });
            }
            return false;
          },
          executeCombatStep: () => tourCombat.executeArmedAction(),
          closeCombatPanel: () => tourCombat.close(),
          armLeftHandPath: () => false,
          executeLeftHandPath: () => false,
          confirmStagedMove: () => {
            const c = commitStagedMoveAction({ store: tourStore });
            if (c.committed && c.completedUnitDrag && c.completedUnitDrag.fallEvents.length > 0) {
              stuntPending = true;
            }
            return c.committed;
          },
          hasOpenStuntPrompt: () => stuntPending,
          hasPendingUnresolvedStuntPrompt: () => stuntPending,
          confirmStuntPrompt: () => {
            stuntPending = false;
            const st = tourStore.getState();
            const uid = st.activeActivation!.unitId;
            const out = executeV1DivingCharge(
              st,
              ruleset,
              uid,
              { dropInches: 5.0, landingPos: { x: st.units[uid].x, y: st.units[uid].y }, landingZ: st.units[uid].z },
              { manualActionDice: [5, 5] }
            )!;
            tourStore.commitStuntOutcome(uid, out);
            return true;
          },
          dismissStuntPrompt: () => {
            stuntPending = false;
          },
          triggerActivePendingReaction: () =>
            tourCombat.triggerPrimaryPendingReactionAction(),
          focusCamera: () => {},
          openInspectorTab: () => {},
        },
        { explicitSeed: 7413 }
      );

      // Step 13 (index 12): 2-part combo (1/2 Diving Charge -> 2/2 Fight [HT1])
      tourCtrl.startBench("scenarios_v1_1", { stepIndex: 12 });
      assert.equal(tourCtrl.getSnapshot().subStepTotal, 2);
      assert.equal(tourCtrl.getSnapshot().subStepIndex, 0);
      assert.equal(tourCtrl.getSnapshot().isStepResolved, false);

      // Space #1: confirms staged Charge -> opens Diving Charge stunt prompt (stays on Step 13, subStep 0)
      tourCtrl.handleSpace();
      assert.equal(tourCtrl.getSnapshot().stepIndex, 12);
      assert.equal(tourCtrl.getSnapshot().isStepResolved, false);
      assert.equal(stuntPending, true);

      // Space #2: resolves Diving Charge Risky Roll -> transitions to Part 2/2 Fight [HT1], STILL NOT resolved!
      tourCtrl.handleSpace();
      assert.equal(tourCtrl.getSnapshot().stepIndex, 12);
      assert.equal(tourCtrl.getSnapshot().subStepIndex, 1, "Part 1 completion must arm Part 2/2 Fight [HT1]");
      assert.equal(tourCtrl.getSnapshot().isStepResolved, false);

      // Space #3: executes Sword Hit -> if paused on combat_pre_injury, stays on Step 13 until Space #4 rolls Injury!
      tourCtrl.handleSpace();
      assert.equal(tourCtrl.getSnapshot().stepIndex, 12, "Pending multi-step reaction must NEVER jump to Step 14");
      let guard = 0;
      while (!tourCtrl.getSnapshot().isStepResolved && guard < 5) {
        assert.equal(tourCtrl.getSnapshot().stepIndex, 12);
        tourCtrl.handleSpace();
        guard += 1;
      }
      assert.equal(tourCtrl.getSnapshot().isStepResolved, true, "Step 13 turns resolved only after Part 2/2 Melee completes");

      // Next Space now advances cleanly to Step 14 (index 13)!
      tourCtrl.handleSpace();
      assert.equal(tourCtrl.getSnapshot().stepIndex, 13);

      // Step 6 (index 5): 2-part combo (1/2 Claim Reliquary -> 2/2 Fight [HT1])
      tourCtrl.arm(5, { forceCleanReset: true });
      assert.equal(tourCtrl.getSnapshot().subStepTotal, 2);
      assert.equal(tourCtrl.getSnapshot().subStepIndex, 0);
      tourCtrl.handleSpace();
      assert.equal(tourCtrl.getSnapshot().stepIndex, 5);
      assert.equal(tourCtrl.getSnapshot().subStepIndex, 1, "Step 6 Part 1 completion must arm Part 2/2 [ST1] Fight [HT1]");
      assert.equal(tourCtrl.getSnapshot().isStepResolved, false);

      // 5D. GloriousDeedsOverlay 2-Row Header & CSS overflow-x: hidden check
      const deedsStore = createScenarioStore({
        scenarioId: "claim_no_mans_land",
        southProfiles: [makeUnit({ id: "gd_s", code: "S1", name: "Yeoman", side: "south", modelId: "md_yeoman", factionId: "fc_newantioch" })],
        northProfiles: [makeUnit({ id: "gd_n", code: "N1", name: "Heretic", side: "north", modelId: "md_heretictrooper", factionId: "fc_hereticlegion" })],
        units: {
          gd_s: { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] },
          gd_n: { x: 20, y: 20, z: 0, rot: 180, markers: {}, flags: [] },
        },
      });
      deedsStore.applyMatchStateMutation((d) => {
        d.rosters.south.name = "The Very Long Warband Name That Used To Squeeze Deed Titles";
        d.scenarioState!.claimedDeeds.gd_bloodletting = {
          deedId: "gd_bloodletting",
          deedName: "Bloodletting",
          side: "south",
          turn: 2,
          vp: 1,
        };
      });
      const deedsOverlay = new GloriousDeedsOverlay(
        stageMount as unknown as HTMLElement,
        deedsStore
      );
      deedsOverlay.setCollapsed(false);
      const claimedRow = deedsOverlay
        .getListElement()
        .querySelector('[data-deed-id="gd_bloodletting"]')!;
      const row1Top = claimedRow.querySelector(".gd-deed-top")!;
      const row2Claim = claimedRow.querySelector(".gd-deed-claim-row")!;
      assert.ok(row1Top.querySelector(".gd-deed-title"));
      assert.ok(row1Top.querySelector(".gd-deed-vp"));
      assert.equal(
        row1Top.querySelector(".gd-deed-claim"),
        null,
        "Row 1 (.gd-deed-top) must NOT contain the claimed warband pill"
      );
      assert.ok(
        row2Claim.querySelector(".gd-deed-claim"),
        "Row 2 (.gd-deed-claim-row) must render the full-width claimed warband badge"
      );

      const cssText = fs.readFileSync(
        path.resolve("src/styles/08-match-setup-and-bot.css"),
        "utf8"
      );
      assert.match(cssText, /\.gd-overlay-list,\s*\.gd-list\s*\{[^}]*overflow-x:\s*hidden/s);
      assert.match(cssText, /\.gd-deed-row,\s*\.gd-deed-card\s*\{[^}]*flex-shrink:\s*0[^}]*overflow:\s*visible/s);
      assert.match(cssText, /\.gd-deed-claim\s*\{[^}]*text-overflow:\s*ellipsis/s);
      deedsOverlay.dispose();
    } finally {
      dom.cleanup();
    }

    // 5E. Verify 0 faction/item/scenario IDs in src/engine/
    const engineDir = path.resolve("src/engine");
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) =>
        ent.isDirectory()
          ? walk(path.join(dir, ent.name))
          : ent.name.endsWith(".ts")
          ? [path.join(dir, ent.name)]
          : []
      );
    for (const file of walk(engineDir)) {
      const content = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(
        content,
        /\b(hunt_for_heroes|the_high_ground|relic_hunt|supply_raid|from_below|fields_of_glory|claim_no_mans_land|gd_deathfromabove|fc_newantioch)\b/,
        `src/engine/ must remain 100% rules-agnostic (${file})`
      );
    }
  });
});
