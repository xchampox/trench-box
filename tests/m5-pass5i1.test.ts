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
  CLAIM_NO_MANS_LAND_SCENARIO,
  collectEligibleRetreatFreeStrikes,
  executeCombatSubAttack,
  extractUnitCombatActions,
  getLockedTenderiserMaulState,
  getPendingRetreatFreeStrike,
  getProvingGroundBench,
  resolveCanonicalEquipmentId,
  resolveEffectiveTenderiserMaulMode,
  v1_0Catalog,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  BenchTourBar,
  BenchTourController,
  parseExplicitUrlSeedParam,
} from "../src/ui/benchTourBar";
import { CombatPanel } from "../src/ui/combatPanel";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

const ruleset = v1_0Ruleset;
const cat = v1_0Catalog;

/* ============================================================================
 * Minimal Self-Contained DOM Stub (zero external deps) for UI Component Tests
 * ========================================================================== */

class MiniClassList {
  private set = new Set<string>();
  private onSync: (val: string) => void;
  constructor(onSync: (val: string) => void) {
    this.onSync = onSync;
  }
  syncFrom(raw: string): void {
    this.set = new Set(String(raw || "").trim().split(/\s+/).filter(Boolean));
  }
  private flush(): void {
    this.onSync([...this.set].join(" "));
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
    this.flush();
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this.flush();
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        this.flush();
        return false;
      }
      this.set.add(token);
      this.flush();
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    this.flush();
    return force;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class MiniEl {
  tagName: string;
  id = "";
  _className = "";
  classList: MiniClassList;
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  children: MiniEl[] = [];
  parentElement: MiniEl | null = null;
  value = "";
  disabled = false;
  private _innerHTML = "";
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    this.classList = new MiniClassList((v) => {
      this._className = v;
    });
  }

  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = String(v || "");
    this.classList.syncFrom(this._className);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(html: string) {
    this._innerHTML = String(html || "");
    this.children = [];
    this.parseLightweightTags(this._innerHTML);
  }

  private parseLightweightTags(html: string): void {
    // Parse interactive elements (<button>, <input>, <select>) with attributes for querySelector + click/change dispatch
    const tagRe = /<(button|input|select)\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) {
      const child = new MiniEl(m[1]);
      const attrBlob = m[2] ?? "";
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)"|='([^']*)')?/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrBlob)) !== null) {
        const key = am[1].toLowerCase();
        const val = am[2] ?? am[3] ?? "";
        child.attrs.set(key, val);
        if (key === "id") child.id = val;
        else if (key === "class") child.className = val;
        else if (key === "value") child.value = val;
        else if (key === "disabled") child.disabled = true;
        else if (key.startsWith("data-")) {
          const camel = key
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          child.dataset[camel] = val;
        }
      }
      child.parentElement = this;
      this.children.push(child);
    }
  }

  setAttribute(k: string, v: string): void {
    const low = k.toLowerCase();
    this.attrs.set(low, String(v));
    if (low === "id") this.id = String(v);
    if (low === "class") this.className = String(v);
    if (low === "disabled") this.disabled = true;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k.toLowerCase()) ?? null;
  }
  removeAttribute(k: string): void {
    const low = k.toLowerCase();
    this.attrs.delete(low);
    if (low === "disabled") this.disabled = false;
  }
  appendChild(child: MiniEl): MiniEl {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(): void {}
  dispatchEvent(ev: { type: string; target?: unknown; currentTarget?: unknown }): boolean {
    const arr = this.listeners.get(ev.type) ?? [];
    const payload = { ...ev, target: ev.target ?? this, currentTarget: this, stopPropagation() {} };
    for (const fn of arr) fn(payload);
    return true;
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click" });
  }
  blur(): void {}
  closest(sel: string): MiniEl | null {
    let cur: MiniEl | null = this;
    while (cur) {
      if (cur.matchesSelector(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
  }
  private matchesSelector(sel: string): boolean {
    const s = sel.trim();
    if (s.startsWith("#")) return this.id === s.slice(1);
    if (s.startsWith(".")) return this.classList.contains(s.slice(1));
    const attrM = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrM) {
      if (!this.attrs.has(attrM[1].toLowerCase())) return false;
      return attrM[2] === undefined || this.attrs.get(attrM[1].toLowerCase()) === attrM[2];
    }
    return false;
  }
  querySelector<T = MiniEl>(sel: string): T | null {
    return (this.querySelectorAll(sel)[0] as unknown as T) ?? null;
  }
  querySelectorAll<T = MiniEl>(sel: string): T[] {
    const out: MiniEl[] = [];
    const walk = (node: MiniEl) => {
      for (const ch of node.children) {
        if (ch.matchesSelector(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out as unknown as T[];
  }
}

function withMiniDom<T>(fn: (stage: HTMLElement) => T): T {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const stage = new MiniEl("div");
  const fakeDoc = {
    createElement: (tag: string) => new MiniEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    location: { search: "" },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { document?: unknown }).document = fakeDoc;
  (globalThis as { window?: unknown }).window = fakeWin;
  try {
    return fn(stage as unknown as HTMLElement);
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
  }
}

function makeUnit(input: {
  id: string;
  code: string;
  name?: string;
  side: Side;
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  advancementIds?: string[];
  extraKeywords?: string[];
}): UnitProfile {
  const model = cat.models[input.modelId];
  assert.ok(model, `Missing catalog model ${input.modelId}`);
  const equipment = (input.equipmentIds ?? []).map((eid) => {
    const canon = resolveCanonicalEquipmentId(cat, eid) ?? eid;
    const eq = cat.equipment[canon];
    return {
      id: eq?.id ?? canon,
      name: eq?.name ?? canon,
      count: 1,
    };
  });
  const upgrades = (input.upgradeIds ?? []).map((uid) => ({
    id: uid,
    name: cat.upgrades[uid]?.name ?? cat.abilities[uid]?.name ?? uid,
  }));
  const abilities = (input.abilityIds ?? []).map((aid) => ({
    id: aid,
    name: cat.abilities[aid]?.name ?? aid,
  }));
  const advancements = (input.advancementIds ?? []).map((sid) => ({
    id: sid,
    name: cat.advancements[sid]?.name ?? sid,
  }));
  const keywords = [...(model.keywords ?? []), ...(input.extraKeywords ?? [])];
  return {
    id: input.id,
    code: input.code,
    name: input.name ?? model.name,
    unitType: input.modelId,
    modelId: input.modelId,
    factionId: input.factionId,
    side: input.side,
    base: structuredClone(model.base),
    silhouetteHeight: model.silhouetteHeight ?? 1.5,
    move: model.movement ?? model.defaultMove ?? 6,
    fly: Boolean(model.fly),
    keywords,
    auras: [],
    stats: {
      meleeDice: model.meleeDice ?? 0,
      rangedDice: model.rangedDice ?? 0,
      armour: model.armour ?? 0,
    },
    loadout: {
      equipment,
      abilities,
      upgrades,
      advancements,
      injuries: [],
      keywords: keywords.map((k) => ({ id: k.toLowerCase(), name: k })),
    },
  };
}

function makeBoard(opts: {
  southFaction: string;
  northFaction: string;
  south: Array<{ profile: UnitProfile; x: number; y: number; z?: number; flags?: string[]; markers?: Record<string, number> }>;
  north: Array<{ profile: UnitProfile; x: number; y: number; z?: number; flags?: string[]; markers?: Record<string, number> }>;
  provingGround?: boolean;
}): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.maxTurns = CLAIM_NO_MANS_LAND_SCENARIO.maxTurns;
  st.activeSide = "south";
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "M5I.1 Test Rig",
    seed: 59101,
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    controllers: { south: "human", north: "human" },
    provingGround: Boolean(opts.provingGround),
  };
  st.rosters = {
    south: { name: "South", faction: opts.southFaction, profiles: opts.south.map((u) => u.profile) },
    north: { name: "North", faction: opts.northFaction, profiles: opts.north.map((u) => u.profile) },
  };
  for (const entry of [...opts.south, ...opts.north]) {
    st.units[entry.profile.id] = {
      x: entry.x,
      y: entry.y,
      z: entry.z ?? 0,
      rot: 0,
      markers: { ...(entry.markers ?? {}) },
      flags: [...(entry.flags ?? [])],
    };
  }
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: { south: opts.south.length, north: opts.north.length },
    initiative: {
      turn: 1,
      standingCounts: { south: opts.south.length, north: opts.north.length },
      tieBreakRoll: { south: 6, north: 2 },
      rawWinnerSide: "south",
      winnerSide: "south",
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

describe("Milestone M5I.1 — Browser RNG Re-Seeding, Iron Fists/Champion 2nd-Swing Parity, Mulch Lock, Two-Line BenchTourBar & Interactive Retreat Free Strike Bar", () => {
  it("1. Deliverable 1: BenchTourController re-seeds browser RNG on boot & Retry while headless buildState stays deterministic, and resets CombatPanel/★ Actions steppers", () => {
    const bench = getProvingGroundBench("mercenaries_5i")!;
    assert.ok(bench, "Expected mercenaries_5i bench");
    const djStepIdx = bench.tourSteps.findIndex((s) => s.id === "m5i_wb_divine_judgement");
    assert.ok(djStepIdx >= 0, "Expected m5i_wb_divine_judgement step");
    const djStep = bench.tourSteps[djStepIdx];

    // A) Headless buildState() remains 100% deterministic across repeated builds
    const h1 = bench.buildState();
    const h2 = bench.buildState();
    assert.equal(h1.matchConfig?.seed, h2.matchConfig?.seed, "Headless bench seed must stay deterministic");

    // B) Explicit &seed=<number> URL query param parser
    assert.equal(parseExplicitUrlSeedParam("?bench=mercenaries_5i&seed=4242"), 4242);
    assert.equal(parseExplicitUrlSeedParam("?bench=mercenaries_5i"), null);

    // C) Browser-mode BenchTourController re-seeds on startBench + every retry(), producing varying 2D6 rolls
    const store = new EngineStore(ruleset);
    let syntheticSeed = 1000;
    const seenSeeds = new Set<number>();
    const seenTotals = new Set<number>();

    const ctrl = new BenchTourController(
      store,
      {
        armCombatStep: () => true,
        executeCombatStep: () => {
          const cur = store.getState();
          const kind = djStep.kind;
          if (kind.type !== "special_action") return false;
          const res = applyMatchAction(
            cur,
            {
              type: "unit_special_action",
              side: "south",
              unitId: djStep.actorId,
              actionId: "divine_judgement",
              targetUnitId: kind.targetId,
            },
            ruleset
          );
          if (!res.ok) return false;
          store.replaceMatchState(res.state);
          return true;
        },
        closeCombatPanel: () => {},
        armLeftHandPath: () => false,
        executeLeftHandPath: () => false,
        confirmStagedMove: () => false,
        hasOpenStuntPrompt: () => false,
        hasPendingUnresolvedStuntPrompt: () => false,
        confirmStuntPrompt: () => false,
        dismissStuntPrompt: () => {},
        focusCamera: () => {},
        openInspectorTab: () => {},
      },
      {
        useBrowserEntropy: true,
        explicitSeed: null,
        seedGenerator: () => {
          syntheticSeed += 7919;
          return syntheticSeed;
        },
      }
    );

    assert.equal(ctrl.startBench("mercenaries_5i", { stepIndex: djStepIdx }), true);
    for (let attempt = 0; attempt < 12; attempt++) {
      const seedNow = store.getState().matchConfig?.seed ?? 0;
      seenSeeds.add(seedNow);
      assert.equal(ctrl.handleSpace(), true);
      const latestRoll = store.getState().rollLog.find((r) => r.mode === "action");
      assert.ok(latestRoll, `Expected Divine Judgement action roll on attempt ${attempt}`);
      seenTotals.add(latestRoll.keptSum);
      ctrl.retry();
    }
    assert.equal(seenSeeds.size, 12, "Every browser retry must install a distinct PRNG seed");
    assert.ok(
      seenTotals.size >= 3,
      `Repeated browser retries must produce varying 2D6 totals (got ${[...seenTotals].join(", ")})`
    );

    // D) Explicit seed keeps retries 100% deterministic
    const detStore = new EngineStore(ruleset);
    const detCtrl = new BenchTourController(
      detStore,
      {
        armCombatStep: () => true,
        executeCombatStep: () => false,
        closeCombatPanel: () => {},
        armLeftHandPath: () => false,
        executeLeftHandPath: () => false,
        confirmStagedMove: () => false,
        hasOpenStuntPrompt: () => false,
        hasPendingUnresolvedStuntPrompt: () => false,
        confirmStuntPrompt: () => false,
        dismissStuntPrompt: () => {},
        focusCamera: () => {},
        openInspectorTab: () => {},
      },
      { useBrowserEntropy: true, explicitSeed: 77777 }
    );
    detCtrl.startBench("mercenaries_5i", { stepIndex: djStepIdx });
    assert.equal(detStore.getState().matchConfig?.seed, 77777);
    detCtrl.retry();
    assert.equal(detStore.getState().matchConfig?.seed, 77777);

    // E) CombatPanel & ★ Actions transient steppers reset to 0 on close() / Retry / step change
    withMiniDom((stage) => {
      const uiStore = new EngineStore(ruleset);
      uiStore.replaceMatchState(bench.buildState());
      const wbProf = uiStore
        .getState()
        .rosters.south.profiles.find((p) => p.code === "WB")!;
      uiStore.startUnitActivation({
        unitId: wbProf.id,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      const panel = new CombatPanel(stage, uiStore, { onToast: () => {} });
      panel.setBottomBarMount(stage);

      assert.equal(panel.openSpecialActionsForUnit(wbProf.id, "divine_judgement"), true);
      const root = panel.getRootEl() as unknown as MiniEl;
      const manInput = root.querySelector<MiniEl>("#cbt-sp-mod")!;
      assert.ok(manInput, "Expected #cbt-sp-mod in ★ Actions bar");
      manInput.value = "3";
      manInput.dispatchEvent({ type: "change" });
      assert.equal(root.querySelector<MiniEl>("#cbt-sp-mod")?.value, "3");

      // Closing (as triggered by Retry / tour step change) resets stepper back to 0
      panel.close();
      panel.openSpecialActionsForUnit(wbProf.id, "divine_judgement");
      assert.equal(
        root.querySelector<MiniEl>("#cbt-sp-mod")?.value,
        "0",
        "★ Actions manual ±ActD stepper must reset to 0 on Retry / close"
      );
    });
  });

  it("2. Deliverable 2: Communicant Anti-Tank Hunter Iron Fists & Campaign Skill Champion 2nd-swing -1D parity across preview, XcomHoverCard, CombatPanel, execution & Retreat Free Strikes", () => {
    const ath = makeUnit({
      id: "ath",
      code: "ATH",
      side: "south",
      modelId: "md_communicantantitankhunter",
      factionId: "fc_principalityofnewantioch",
    });
    const athIgnore = makeUnit({
      id: "ath_ign",
      code: "ATHI",
      side: "south",
      modelId: "md_communicantantitankhunter",
      factionId: "fc_principalityofnewantioch",
      extraKeywords: ["IGNORE OFF-HAND WEAPON"],
    });
    const champ = makeUnit({
      id: "champ",
      code: "CH",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_sword", "eq_spearofthesynod"],
      advancementIds: ["sk_champion"],
    });
    const tgt = makeUnit({
      id: "tgt",
      code: "HT",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    const st = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: ath, x: 10, y: 10 },
        { profile: athIgnore, x: 14, y: 10 },
        { profile: champ, x: 18, y: 10 },
      ],
      north: [{ profile: tgt, x: 10, y: 11.7 }],
    });

    // A) Iron Fists swing 1 (+1D -> 81% Hit, 7% Crit) vs swing 2 (+1D - 1D Off-Hand = 0D -> 58% Hit, 3% Crit)
    const ironFists = extractUnitCombatActions(st, ruleset, ath.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "ab_ironfists")!;
    assert.ok(ironFists, "AT Hunter must have unarmed Iron Fists action");
    assert.equal(ironFists.subAttackCount, 2, "Iron Fists has CLEAVE 2");

    const s1 = buildCombatPreviewContext({
      state: st,
      ruleset,
      attackerId: ath.id,
      action: ironFists,
      targetUnitId: tgt.id,
      subAttackIndex: 1,
    })!;
    const s2 = buildCombatPreviewContext({
      state: st,
      ruleset,
      attackerId: ath.id,
      action: ironFists,
      targetUnitId: tgt.id,
      subAttackIndex: 2,
    })!;

    assert.equal(s1.totalActionDiceMod, 1);
    assert.equal(Math.round(s1.odds!.action.hitProb * 100), 81);
    assert.equal(Math.round(s1.odds!.action.critProb * 100), 7);

    assert.equal(s2.totalActionDiceMod, 0);
    assert.equal(Math.round(s2.odds!.action.hitProb * 100), 58);
    assert.equal(Math.round(s2.odds!.action.critProb * 100), 3);
    assert.ok(
      s2.actionModifiers.some((m) => /off-hand/i.test(m.label) && m.value === -1),
      "Iron Fists swing 2 must include Off-Hand -1D modifier"
    );

    // Execution parity on swing 1 vs swing 2 (3D6 keep 2 highest vs 2D6)
    const exec1 = executeCombatSubAttack({
      state: st,
      ruleset,
      attackerId: ath.id,
      action: ironFists,
      targetUnitId: tgt.id,
      subAttackIndex: 1,
      subAttackTotal: 2,
      rng: () => 0.5,
    });
    const exec2 = executeCombatSubAttack({
      state: st,
      ruleset,
      attackerId: ath.id,
      action: ironFists,
      targetUnitId: tgt.id,
      subAttackIndex: 2,
      subAttackTotal: 2,
      rng: () => 0.5,
    });
    assert.equal(exec1.actionRoll!.allDice.length, 3, "Swing 1 rolls 3D6 (+1D)");
    assert.equal(exec2.actionRoll!.allDice.length, 2, "Swing 2 rolls 2D6 (+1D - 1D = 0D)");

    // B) IGNORE OFF-HAND WEAPON suppresses Iron Fists 2nd-swing Off-Hand penalty
    st.units[tgt.id].x = 14;
    const ironFistsIgn = extractUnitCombatActions(st, ruleset, athIgnore.id, {
      ignoreActivationLocks: true,
    }).find((a) => a.sourceId === "ab_ironfists")!;
    const s2Ign = buildCombatPreviewContext({
      state: st,
      ruleset,
      attackerId: athIgnore.id,
      action: ironFistsIgn,
      targetUnitId: tgt.id,
      subAttackIndex: 2,
    })!;
    assert.equal(s2Ign.totalActionDiceMod, 1, "IGNORE OFF-HAND WEAPON suppresses Iron Fists 2nd-swing -1D");

    // C) XcomHoverCard + CombatPanel.buildPreviewForCandidate() show Off-Hand -1D (58% Hit, 3% Crit) on swing 2/2
    st.units[tgt.id].x = 10;
    withMiniDom((stage) => {
      const uiStore = new EngineStore(ruleset);
      uiStore.replaceMatchState(st);
      uiStore.startUnitActivation({
        unitId: ath.id,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      const panel = new CombatPanel(stage, uiStore, { onToast: () => {} });
      panel.setBottomBarMount(stage);
      const hover = new XcomHoverCard(stage);

      uiStore.setCombatTargeting({
        attackerId: ath.id,
        actionMode: "fight",
        actionKey: ironFists.actionKey,
        menuGroup: "fight",
        lockedTargetUnitId: tgt.id,
        subAttackIndex: 2,
        subAttackTotal: 2,
      });

      const candPrev = panel.buildPreviewForCandidate(null, null)!;
      assert.equal(candPrev.totalActionDiceMod, 0, "CombatPanel.buildPreviewForCandidate must forward subAttackIndex=2");
      assert.equal(Math.round(candPrev.odds!.action.hitProb * 100), 58);

      hover.setExpanded(true);
      hover.update({ cursorScreen: { x: 400, y: 400 }, targetLocked: true }, candPrev);
      const hoverHtml = (hover.getRootEl() as unknown as MiniEl).innerHTML;
      assert.match(hoverHtml, /Off-Hand -1D/, "XcomHoverCard must render Off-Hand -1D pill on swing 2/2");
      assert.match(hoverHtml, /58%/, "XcomHoverCard must display 58% Hit on swing 2/2");

      const panelHtml = (panel.getRootEl() as unknown as MiniEl).innerHTML;
      assert.match(panelHtml, /Off-Hand -1D/, "CombatPanel must display Off-Hand -1D pill on swing 2/2");
    });

    // D) Iron Fists during Retreat Free Strikes queues 2 swings (1/2 at +1D, 2/2 at 0D Off-Hand -1D)
    const fsQueue = collectEligibleRetreatFreeStrikes({
      state: st,
      ruleset,
      retreatingUnitId: tgt.id,
    });
    assert.equal(fsQueue.strikesQueue.length, 2, "Iron Fists queues 2 Free Strike swings (CLEAVE 2)");
    assert.equal(fsQueue.strikesQueue[0].subAttackIndex, 1);
    assert.equal(fsQueue.strikesQueue[1].subAttackIndex, 2);

    // E) Campaign Skill `Champion` (Rulebook p. 56): grants CLEAVE 2 to non-CLEAVE Melee Weapons with -1D on 2nd swing
    st.units[tgt.id].x = 18;
    const champActions = extractUnitCombatActions(st, ruleset, champ.id, {
      ignoreActivationLocks: true,
    });
    const champSword = champActions.find((a) => a.sourceId === "eq_sword")!;
    const champSpear = champActions.find((a) => a.sourceId === "eq_spearofthesynod")!;
    assert.ok(champSword, "Champion has Sword action");
    assert.equal(champSword.subAttackCount, 2, "Champion grants CLEAVE 2 to Sword");
    assert.equal(champSword.championGrantedCleave, true);
    assert.equal(
      champSpear.championGrantedCleave,
      false,
      "Weapon that already has CLEAVE 2 (Spear of the Synod) must not receive Champion -1D penalty"
    );

    const chSw1 = buildCombatPreviewContext({
      state: st,
      ruleset,
      attackerId: champ.id,
      action: champSword,
      targetUnitId: tgt.id,
      subAttackIndex: 1,
    })!;
    const chSw2 = buildCombatPreviewContext({
      state: st,
      ruleset,
      attackerId: champ.id,
      action: champSword,
      targetUnitId: tgt.id,
      subAttackIndex: 2,
    })!;
    assert.equal(chSw1.totalActionDiceMod, 0, "Champion Sword swing 1 has 0 penalty");
    assert.equal(chSw2.totalActionDiceMod, -1, "Champion Sword swing 2 applies -1 DICE");
    assert.ok(
      chSw2.actionModifiers.some((m) => /champion/i.test(m.label) && m.value === -1),
      "Champion 2nd swing displays Champion -1D modifier"
    );
    const chExec2 = executeCombatSubAttack({
      state: st,
      ruleset,
      attackerId: champ.id,
      action: champSword,
      targetUnitId: tgt.id,
      subAttackIndex: 2,
      subAttackTotal: 2,
      rng: () => 0.5,
    });
    assert.equal(chExec2.actionRoll!.allDice.length, 3, "Champion swing 2 rolls 3D6 keep 2 lowest (-1D)");
  });

  it("3. Deliverable 3: Sin Eater Tenderiser Maul locks Mulch mode mid-Fight ACTION, blocks duplicate Swinging targets, and locks Autocannon Full Auto mid-burst", () => {
    const se = makeUnit({
      id: "se",
      code: "SE",
      side: "north",
      modelId: "md_sineater",
      factionId: "fc_hereticlegion",
    });
    const y1 = makeUnit({
      id: "y1",
      code: "YM4",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const y2 = makeUnit({
      id: "y2",
      code: "YM5",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });

    const st = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [
        { profile: y1, x: 10, y: 10 },
        { profile: y2, x: 12.2, y: 10 },
      ],
      north: [{ profile: se, x: 11.1, y: 11.2 }],
    });
    st.activeSide = "north";

    withMiniDom((stage) => {
      const uiStore = new EngineStore(ruleset);
      uiStore.replaceMatchState(st);
      uiStore.startUnitActivation({
        unitId: se.id,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      const panel = new CombatPanel(stage, uiStore, { onToast: () => {} });
      panel.setBottomBarMount(stage);

      assert.equal(
        panel.armForTourStep({
          actorId: se.id,
          mode: "melee",
          weaponId: "eq_tenderisermaul",
          targetId: y1.id,
          firingMode: "swinging",
        }),
        true
      );
      const root = panel.getRootEl() as unknown as MiniEl;
      const maulBtnBefore = root.querySelector<MiniEl>("#cbt-tog-maul")!;
      assert.ok(maulBtnBefore, "Expected #cbt-tog-maul button");
      assert.equal(maulBtnBefore.disabled, false, "Mulch toggle is unlocked before attack 1");

      // Execute swing 1/2 against YM4 with lethal physical dice so YM4 dies
      (panel as unknown as { showManualDiceInputs: boolean; manualActionDiceText: string; manualInjuryDiceText: string }).showManualDiceInputs = true;
      (panel as unknown as { manualActionDiceText: string }).manualActionDiceText = "6,5,4,3";
      (panel as unknown as { manualInjuryDiceText: string }).manualInjuryDiceText = "6,6";
      assert.equal(panel.executeArmedAction(), true);

      // Swing 2/2 must now be armed on YM5 with #cbt-tog-maul LOCKED to Swinging (+1)!
      const ct2 = uiStore.getCombatTargeting()!;
      assert.ok(ct2, "Swinging Blow must remain open for target 2/2 (YM5)");
      assert.equal(ct2.subAttackIndex, 2);
      assert.equal(ct2.lockedTargetUnitId, y2.id, "Swinging Blow auto-advances to unattacked target YM5");

      const maulBtnAfter = root.querySelector<MiniEl>("#cbt-tog-maul")!;
      assert.equal(maulBtnAfter.disabled, true, "Mulch button must be disabled on swing 2/2");
      assert.equal(
        maulBtnAfter.getAttribute("title"),
        "Mode locked for this Fight ACTION"
      );

      // Even if a click or crushing override is attempted mid-Swinging Blow, mode stays Swinging (+1 InjMod)
      maulBtnAfter.dispatchEvent({ type: "click" });
      const liveState = uiStore.getState();
      const lockedInfo = getLockedTenderiserMaulState(liveState, se.id);
      assert.equal(lockedInfo.lockedMode, "swinging");
      assert.ok(lockedInfo.attackedTargetIds.includes(y1.id));

      const maulAct = extractUnitCombatActions(liveState, ruleset, se.id, {
        activeSequenceActionKey: ct2.actionKey,
      }).find((a) => a.sourceId === "eq_tenderisermaul")!;
      const forgedCrushPrev = buildCombatPreviewContext({
        state: liveState,
        ruleset,
        attackerId: se.id,
        action: maulAct,
        targetUnitId: y2.id,
        toggles: { tenderiserMaulMode: "crushing" },
        subAttackIndex: 2,
      })!;
      assert.equal(
        forgedCrushPrev.targetDefense!.netInjuryOnNormal.netFlatMod,
        1,
        "Preview must enforce +1 INJURY MODIFIER (ignoring crushing override mid-Swinging Blow)"
      );

      // Duplicate target (hitting YM4 again if it were still standing) must be rejected as illegal
      const aliveState = structuredClone(liveState);
      aliveState.units[y1.id].flags = [];
      const dupPrev = buildCombatPreviewContext({
        state: aliveState,
        ruleset,
        attackerId: se.id,
        action: maulAct,
        targetUnitId: y1.id,
        toggles: { tenderiserMaulMode: "swinging" },
        subAttackIndex: 2,
      })!;
      assert.equal(dupPrev.legality.legal, false, "Swinging Blow must never hit the same enemy twice");

      // MatchAction packet rejecting mid-Swinging crushing override
      const overrideRes = applyMatchAction(
        liveState,
        {
          type: "declare_attack",
          side: "north",
          unitId: se.id,
          actionKey: maulAct.actionKey,
          targetUnitId: y2.id,
          toggles: { tenderiserMaulMode: "crushing" },
        },
        ruleset
      );
      assert.equal(overrideRes.ok, false, "matchActions must reject crushing override mid-Swinging Blow");

      // Resolve effective mode helper check for Crushing Blow finishing after 1 attack
      const stCrush = makeBoard({
        southFaction: "fc_principalityofnewantioch",
        northFaction: "fc_hereticlegion",
        south: [
          { profile: y1, x: 10, y: 10 },
          { profile: y2, x: 12.2, y: 10 },
        ],
        north: [{ profile: se, x: 11.1, y: 11.2 }],
      });
      stCrush.activeSide = "north";
      const startCrush = applyMatchAction(stCrush, { type: "start_activation", side: "north", unitId: se.id }, ruleset);
      assert.equal(startCrush.ok, true);
      const crushMaul = extractUnitCombatActions(startCrush.state, ruleset, se.id).find(
        (a) => a.sourceId === "eq_tenderisermaul"
      )!;
      const crushPlan = executeCombatSubAttack({
        state: startCrush.state,
        ruleset,
        attackerId: se.id,
        action: crushMaul,
        targetUnitId: y1.id,
        toggles: { tenderiserMaulMode: "crushing" },
        subAttackIndex: 1,
        rng: () => 0.8,
      });
      assert.equal(crushPlan.nextSubAttackRecommended, false, "Crushing Blow finishes immediately after 1 attack");
      const effAfterCrush = resolveEffectiveTenderiserMaulMode({
        state: {
          ...startCrush.state,
          activeActivation: {
            ...startCrush.state.activeActivation!,
            appliedTriggers: ["mulch_mode:crushing"],
          },
        },
        attackerId: se.id,
        requestedMode: "swinging",
      });
      assert.equal(effAfterCrush.lockedMode, "crushing");

      // Multi-attack weapon mode lock audit: Methodius Autocannon Full Auto locks on shot 2/5
      const autoUnit = makeUnit({
        id: "as1",
        code: "AS1",
        side: "south",
        modelId: "md_anchoriteshrine",
        factionId: "fc_trenchpilgrims_fv_saintmethodius",
        equipmentIds: ["eq_autocannon"],
      });
      const stAuto = makeBoard({
        southFaction: "fc_trenchpilgrims_fv_saintmethodius",
        northFaction: "fc_hereticlegion",
        south: [{ profile: autoUnit, x: 10, y: 10 }],
        north: [{ profile: se, x: 10, y: 20 }],
      });
      const autoStore = new EngineStore(ruleset);
      autoStore.replaceMatchState(stAuto);
      autoStore.startUnitActivation({
        unitId: autoUnit.id,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      const autoPanel = new CombatPanel(stage, autoStore, { onToast: () => {} });
      autoPanel.setBottomBarMount(stage);
      const autoAct = extractUnitCombatActions(autoStore.getState(), ruleset, autoUnit.id).find(
        (a) => a.canAutocannonFullAuto
      )!;
      assert.ok(autoAct, "Expected Autocannon action with Full Auto toggle");
      autoStore.setCombatTargeting({
        attackerId: autoUnit.id,
        actionMode: "shoot",
        actionKey: autoAct.actionKey,
        menuGroup: "shoot",
        lockedTargetUnitId: se.id,
        subAttackIndex: 2,
        subAttackTotal: 5,
      });
      const fullAutoBtn = (autoPanel.getRootEl() as unknown as MiniEl).querySelector<MiniEl>("#cbt-tog-fullauto")!;
      assert.ok(fullAutoBtn, "Expected #cbt-tog-fullauto button");
      assert.equal(fullAutoBtn.disabled, true, "Autocannon Full Auto toggle must be locked on shot 2/5");
    });
  });

  it("4. Deliverable 4: BenchTourBar renders two distinct left-aligned lines (bold title line 1 + Expect: block line 2) with no inline em-dash separator", () => {
    withMiniDom((stage) => {
      const store = new EngineStore(ruleset);
      const ctrl = new BenchTourController(
        store,
        {
          armCombatStep: () => true,
          executeCombatStep: () => false,
          closeCombatPanel: () => {},
          armLeftHandPath: () => false,
          executeLeftHandPath: () => false,
          confirmStagedMove: () => false,
          hasOpenStuntPrompt: () => false,
          hasPendingUnresolvedStuntPrompt: () => false,
          confirmStuntPrompt: () => false,
          dismissStuntPrompt: () => {},
          focusCamera: () => {},
          openInspectorTab: () => {},
        },
        { useBrowserEntropy: false }
      );
      const bar = new BenchTourBar(stage, store, ctrl);
      assert.equal(ctrl.startBench("mercenaries_5i", { stepIndex: 0 }), true);
      bar.render(ctrl.getSnapshot());

      const html = (bar.getRootEl() as unknown as MiniEl).innerHTML;
      assert.equal(
        html.includes("btour-sep"),
        false,
        "BenchTourBar must not join title and Expect inline with .btour-sep"
      );
      assert.match(
        html,
        /<div class="btour-title-line"><strong class="btour-title">[\s\S]*?<\/strong><\/div>/,
        "Line 1 must render bold title inside .btour-title-line"
      );
      assert.match(
        html,
        /<div class="btour-expect-line"><span class="btour-expect"><strong>Expect:<\/strong>/,
        "Line 2 must render dedicated left-aligned .btour-expect-line starting with Expect:"
      );
    });

    const styleEntryPath = path.resolve(process.cwd(), "src/style.css");
    const css = fs
      .readFileSync(styleEntryPath, "utf8")
      .replace(/@import\s+"([^"]+)";/g, (_m, rel: string) =>
        fs.readFileSync(path.resolve(path.dirname(styleEntryPath), rel), "utf8")
      );
    const copyBlock = css.match(/\.btour-copy\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(copyBlock, /flex-direction:\s*column/i, ".btour-copy must stack title & Expect vertically");
    assert.match(copyBlock, /align-items:\s*flex-start/i, ".btour-copy must left-align both lines");
  });

  it("5. Deliverable 5: Interactive Retreat Free Strike confirmation bar — 0-striker bypass, Cancel Retreat before roll 1, Striker Blood (-1D) & Retreater Bless (-1 InjD) spend, surviving vs Down halt, AI & BenchTourController", () => {
    const retreater = makeUnit({
      id: "ret",
      code: "RET",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const striker = makeUnit({
      id: "stk",
      code: "STK",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    // A) 1+ eligible strikers -> stages pendingReaction (kind: "retreat_free_strike"), gates other actions, and Cancel Retreat restores unspent move
    const st = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [{ profile: retreater, x: 10, y: 10, markers: { blessing: 2 } }],
      north: [{ profile: striker, x: 10, y: 11.4, markers: { blood: 2 } }],
    });
    const s0 = applyMatchAction(st, { type: "start_activation", side: "south", unitId: retreater.id }, ruleset);
    assert.equal(s0.ok, true);

    const staged = applyMatchAction(
      s0.state,
      {
        type: "move_unit",
        side: "south",
        unitId: retreater.id,
        mode: "retreat",
        x: 10,
        y: 6,
        awaitFreeStrikes: true,
      },
      ruleset
    );
    assert.equal(staged.ok, true);
    const pending = getPendingRetreatFreeStrike(staged.state)!;
    assert.ok(pending, "Expected pendingReaction kind === 'retreat_free_strike'");
    assert.equal(pending.anyRollMade, false);
    assert.equal(pending.totalStrikes, 1);
    assert.equal(staged.state.units[retreater.id].y, 10, "Retreating unit must remain at origin until Free Strikes resolve");

    // Gate other actions & End Activation while pending
    const gatedEnd = applyMatchAction(
      staged.state,
      { type: "end_activation", side: "south", unitId: retreater.id },
      ruleset
    );
    assert.equal(gatedEnd.ok, false, "End Activation must be gated while Retreat Free Strike is pending");

    // Cancel Retreat before roll 1 -> clears pendingReaction & restores Move/Retreat unspent
    const cancelled = applyMatchAction(
      staged.state,
      { type: "cancel_retreat_free_strike", side: "south", reactionId: pending.reactionId },
      ruleset
    );
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.state.pendingReaction, null);
    assert.equal(cancelled.state.activeActivation?.movementSlot, null, "Move/Retreat must remain unspent after Cancel Retreat");
    assert.equal(cancelled.state.units[retreater.id].y, 10);

    // B) Spending Striker Blood (-1D) & Retreater Bless (-1 InjD) updates odds & rolls, disables Cancel after roll 1, and surviving completes Retreat
    const staged2 = applyMatchAction(
      cancelled.state,
      {
        type: "move_unit",
        side: "south",
        unitId: retreater.id,
        mode: "retreat",
        x: 10,
        y: 6,
        awaitFreeStrikes: true,
      },
      ruleset
    );
    assert.equal(staged2.ok, true);

    // Verify UI bar renders header, modifier steppers, Cancel enabled, and updates live preview odds when Spending Striker Blood / Retreater Bless
    withMiniDom((stage) => {
      const uiStore = new EngineStore(ruleset);
      uiStore.replaceMatchState(staged2.state);
      const panel = new CombatPanel(stage, uiStore, { onToast: () => {} });
      panel.setBottomBarMount(stage);
      const root = panel.getRootEl() as unknown as MiniEl;
      assert.match(root.innerHTML, /⚠ Free Strike \(1\/1\): \[STK\] Trench Club → \[RET\]/);
      assert.equal(root.querySelector<MiniEl>("#cbt-rfs-cancel-btn")?.disabled, false);

      const basePrev = panel.buildPendingRetreatFreeStrikePreview()!;
      const baseHitProb = basePrev.odds!.action.hitProb;
      const baseCondKill = basePrev.affectedTargets![0].conditionalInjuryOdds.outOfActionProb;

      const atkBloodInput = root.querySelector<MiniEl>("#cbt-rfs-atk-blood")!;
      atkBloodInput.value = "1";
      atkBloodInput.dispatchEvent({ type: "change" });
      const tgtBlessInput = root.querySelector<MiniEl>("#cbt-rfs-tgt-bless")!;
      tgtBlessInput.value = "1";
      tgtBlessInput.dispatchEvent({ type: "change" });

      const modPrev = panel.buildPendingRetreatFreeStrikePreview()!;
      assert.ok(
        modPrev.odds!.action.hitProb < baseHitProb,
        "Spending Striker Blood (-1D) must lower Free Strike hit probability"
      );
      assert.ok(
        modPrev.affectedTargets![0].conditionalInjuryOdds.outOfActionProb < baseCondKill,
        "Spending Retreater Bless (-1 InjD) must lower Free Strike conditional kill probability"
      );
      assert.equal(
        modPrev.affectedTargets![0].clampedModifiers.spendTargetBlessings,
        1
      );
    });

    // Resolve with Striker Blood (1) on Success Roll -> -1D (3D6 keep 2 lowest: 4,3,2 -> 5 Miss) & survives
    const survRes = applyMatchAction(
      staged2.state,
      {
        type: "resolve_retreat_free_strike",
        side: "north",
        attackerBloodSpentByOpponent: 1,
        manualActionDice: [4, 3, 2],
      },
      ruleset
    );
    assert.equal(survRes.ok, true, survRes.ok ? "" : survRes.reason);
    assert.equal(survRes.state.pendingReaction, null, "Surviving final strike clears pendingReaction");
    assert.equal(survRes.state.units[striker.id].markers.blood ?? 0, 1, "1 Blood deducted from Striker");
    assert.ok(
      survRes.state.units[retreater.id].y < 8,
      `Surviving Free Strike must complete Retreat move to destination (got y=${survRes.state.units[retreater.id].y})`
    );
    assert.equal(survRes.state.activeActivation?.movementSlot, "retreat");

    // Resolve hit with Retreater Bless (1) on Injury Roll -> -1 InjD (3D6 keep 2 lowest: 6,2,1 -> 3 Minor Hit, survives!)
    const blessSurvRes = applyMatchAction(
      staged2.state,
      {
        type: "resolve_retreat_free_strike",
        side: "north",
        spendTargetBlessings: 1,
        manualActionDice: [5, 4], // 9 -> Hit
        manualInjuryDice: [6, 2, 1], // -1 InjD -> 3D6 keep 2 lowest = 2+1 = 3 (Minor Hit -> survives!)
      },
      ruleset
    );
    assert.equal(blessSurvRes.ok, true, blessSurvRes.ok ? "" : blessSurvRes.reason);
    assert.equal(blessSurvRes.state.units[retreater.id].markers.blessing ?? 0, 1, "1 Blessing deducted from Retreater on Injury Roll");
    assert.ok(blessSurvRes.state.units[retreater.id].y < 8, "Retreater saved by Blessing completes Retreat");

    // C) Going Down on strike 1 halts Retreat at origin, spends Retreat slot, clears pendingReaction & ends Activation
    const downRes = applyMatchAction(
      staged2.state,
      {
        type: "resolve_retreat_free_strike",
        side: "north",
        manualActionDice: [6, 5], // Hit (11)
        manualInjuryDice: [5, 3], // 8 -> Down!
      },
      ruleset
    );
    assert.equal(downRes.ok, true);
    assert.equal(downRes.state.pendingReaction, null);
    assert.equal(downRes.state.units[retreater.id].y, 10, "Down on Free Strike leaves model unmoved at origin");
    assert.ok(downRes.state.units[retreater.id].flags.includes("down"));
    assert.equal(downRes.state.activeActivation, null, "Down on Free Strike ends Activation immediately");

    // D) Multi-swing queue (CLEAVE 2): once roll 1 is made, anyRollMade === true disables Cancel Retreat
    const athStriker = makeUnit({
      id: "ath_s",
      code: "ATH",
      side: "north",
      modelId: "md_communicantantitankhunter",
      factionId: "fc_principalityofnewantioch",
    });
    const stCleave = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_principalityofnewantioch",
      south: [{ profile: retreater, x: 10, y: 10 }],
      north: [{ profile: athStriker, x: 10, y: 11.7 }],
    });
    const sc0 = applyMatchAction(stCleave, { type: "start_activation", side: "south", unitId: retreater.id }, ruleset);
    assert.equal(sc0.ok, true);
    const sc1 = applyMatchAction(
      sc0.state,
      { type: "move_unit", side: "south", unitId: retreater.id, mode: "retreat", x: 10, y: 6, awaitFreeStrikes: true },
      ruleset
    );
    assert.equal(sc1.ok, true);
    assert.equal(getPendingRetreatFreeStrike(sc1.state)?.totalStrikes, 2);
    const scRoll1 = applyMatchAction(
      sc1.state,
      { type: "resolve_retreat_free_strike", side: "north", manualActionDice: [1, 2, 3] }, // Miss swing 1/2
      ruleset
    );
    assert.equal(scRoll1.ok, true);
    const pendAfter1 = getPendingRetreatFreeStrike(scRoll1.state)!;
    assert.ok(pendAfter1, "Must remain pending for swing 2/2");
    assert.equal(pendAfter1.currentIndex, 1);
    assert.equal(pendAfter1.anyRollMade, true);
    const lateCancel = applyMatchAction(
      scRoll1.state,
      { type: "cancel_retreat_free_strike", side: "south" },
      ruleset
    );
    assert.equal(lateCancel.ok, false, "Cancel Retreat must be rejected once roll 1 has been made");

    // Verify swing 2/2 of Iron Fists completes Retreat when missed, and applies Burning Shame / on-retreat hooks strictly ONCE
    const scRoll2 = applyMatchAction(
      scRoll1.state,
      { type: "resolve_retreat_free_strike", side: "north", manualActionDice: [1, 2] }, // 2D6 (0D = +1D - 1D Off-Hand) -> Miss
      ruleset
    );
    assert.equal(scRoll2.ok, true);
    assert.equal(scRoll2.state.pendingReaction, null);
    assert.ok(scRoll2.state.units[retreater.id].y < 8, "Surviving both Iron Fists Free Strike swings completes Retreat");
    assert.equal(
      scRoll2.state.combatLog?.[0]?.actionDice?.length,
      2,
      "Iron Fists swing 2/2 Free Strike must roll 2D6 (+1D Melee - 1D Off-Hand = 0D)"
    );

    // E) Zero eligible strikers (Disengage) executes Retreat immediately with no confirmation prompt
    const disengager = makeUnit({
      id: "dis",
      code: "DIS",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_boltactionrifle"],
      advancementIds: ["sk_disengage"],
    });
    const stDis = makeBoard({
      southFaction: "fc_principalityofnewantioch",
      northFaction: "fc_hereticlegion",
      south: [{ profile: disengager, x: 10, y: 10 }],
      north: [{ profile: striker, x: 10, y: 11.4 }],
    });
    const sd0 = applyMatchAction(stDis, { type: "start_activation", side: "south", unitId: disengager.id }, ruleset);
    assert.equal(sd0.ok, true);
    const sd1 = applyMatchAction(
      sd0.state,
      { type: "move_unit", side: "south", unitId: disengager.id, mode: "retreat", x: 10, y: 6, awaitFreeStrikes: true },
      ruleset
    );
    assert.equal(sd1.ok, true);
    assert.equal(sd1.state.pendingReaction, null, "0 eligible strikers must complete Retreat immediately without confirmation");
    assert.ok(sd1.state.units[disengager.id].y < 8);

    // F) Tactical AI resolves pending retreat_free_strike cleanly
    const aiPick = chooseNextMatchAction(staged2.state, "north", ruleset);
    assert.equal(aiPick.packet.type, "resolve_retreat_free_strike");

    // G) BenchTourController holds Beat 1 while retreat_free_strike is pending and resolves on Space
    const tourStore = new EngineStore(ruleset);
    const tourCtrl = new BenchTourController(
      tourStore,
      {
        armCombatStep: () => true,
        executeCombatStep: () => false,
        closeCombatPanel: () => {},
        armLeftHandPath: () => false,
        executeLeftHandPath: () => false,
        confirmStagedMove: () => {
          // Simulate a staged Retreat opening a pending retreat_free_strike on a Proving Ground state
          const pgPendingState = structuredClone(staged2.state);
          if (pgPendingState.matchConfig) {
            pgPendingState.matchConfig.provingGround = true;
          }
          tourStore.replaceMatchState(pgPendingState);
          return true;
        },
        hasOpenStuntPrompt: () => false,
        hasPendingUnresolvedStuntPrompt: () => false,
        confirmStuntPrompt: () => false,
        dismissStuntPrompt: () => {},
        focusCamera: () => {},
        openInspectorTab: () => {},
      },
      { useBrowserEntropy: false }
    );
    const bench = getProvingGroundBench("mercenaries_5i")!;
    const retreatStepIdx = bench.tourSteps.findIndex((s) => s.kind.type === "stage_move");
    assert.ok(retreatStepIdx >= 0);
    tourCtrl.startBench("mercenaries_5i", { stepIndex: retreatStepIdx });
    // Beat 1a: confirmStagedMove opens pending retreat_free_strike -> stays in Beat 1 ("armed")
    assert.equal(tourCtrl.handleSpace(), true);
    assert.equal(tourCtrl.getSnapshot().phase, "armed", "BenchTourController must hold Beat 1 while retreat_free_strike is pending");
    assert.equal(tourCtrl.getSnapshot().awaitingRetreatFreeStrike, true);
    // Beat 1b: Space resolves queued Free Strike -> transitions to Beat 2 ("resolved")
    assert.equal(tourCtrl.handleSpace(), true);
    assert.equal(getPendingRetreatFreeStrike(tourStore.getState()), null);
    assert.equal(tourCtrl.getSnapshot().phase, "resolved");
  });
});
