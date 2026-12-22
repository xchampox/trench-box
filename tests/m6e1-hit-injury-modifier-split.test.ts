import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Side,
  TerrainPiece,
  UnitLoadoutEquipmentRef,
  UnitProfile,
} from "../src/engine/types";
import {
  buildAffectedTargetInjuryPreviews,
  buildCombatPreviewContext,
  extractUnitCombatActions,
  v1_0Ruleset,
  type PerTargetInjuryModifiers,
} from "../src/rulesets/v1_0";
import {
  buildFlatInjuryModifierChips,
  formatFlatInjurySummary,
  partitionCombatModifiers,
} from "../src/ui/combatModifierChips";
import { CombatPanel } from "../src/ui/combatPanel";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

/* ============================================================================
 * Minimal Self-Contained DOM Harness (zero external fixtures, <100ms runtime)
 * ========================================================================== */

class MiniClassList {
  private set = new Set<string>();
  private el: MiniElement;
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
    return force;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class MiniElement {
  tagName: string;
  id = "";
  _className = "";
  classList: MiniClassList;
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  innerHTML = "";
  textContent = "";
  disabled = false;
  value = "";

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MiniClassList(this);
  }
  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = val;
    this.classList._syncFrom(val);
  }
  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
    if (name === "id") this.id = String(val);
    if (name === "class") this.className = String(val);
    if (name.startsWith("data-")) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_m, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }
  getAttribute(name: string): string | null {
    if (name === "id") return this.id || null;
    if (name === "class") return this.className || null;
    return this.attrs.get(name) ?? null;
  }
  appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove(): void {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter(
        (c) => c !== this
      );
      this.parentNode = null;
    }
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  closest(): MiniElement | null {
    return null;
  }
  querySelector(): MiniElement | null {
    return null;
  }
  querySelectorAll(): MiniElement[] {
    return [];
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

function installMiniDom(): { body: MiniElement; cleanup: () => void } {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new MiniElement("body");
  (globalThis as Record<string, unknown>).document = {
    body,
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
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

function readBundledStylesFollowingImports(entryCssPath: string): string {
  const dir = path.dirname(entryCssPath);
  const entry = fs.readFileSync(entryCssPath, "utf8");
  const chunks: string[] = [entry];
  const importRe = /@import\s+["']([^"']+)["']\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(entry)) !== null) {
    const resolved = path.resolve(dir, match[1]);
    chunks.push(fs.readFileSync(resolved, "utf8"));
  }
  return chunks.join("\n");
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
  rangedDice?: number;
  meleeDice?: number;
  armour?: number;
  keywords?: string[];
  equipment?: UnitLoadoutEquipmentRef[];
  abilities?: { id: string; name: string }[];
  flags?: string[];
  blood?: number;
  blessing?: number;
}) {
  const kws = opts.keywords ?? [];
  const profile: UnitProfile = {
    id: opts.id,
    side: opts.side,
    code: opts.code,
    name: opts.name,
    unitType: opts.name,
    base: { kind: "round", mm: opts.baseMm ?? 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    keywords: kws,
    auras: [],
    stats: {
      rangedDice: opts.rangedDice ?? 0,
      meleeDice: opts.meleeDice ?? 0,
      armour: opts.armour ?? 0,
    },
    loadout: {
      equipment: opts.equipment ?? [],
      abilities: opts.abilities ?? [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: kws.map((k) => ({
        id: `kw_${k.toLowerCase().replace(/\s+/g, "_")}`,
        name: k,
      })),
    },
  };
  return {
    profile,
    state: {
      x: opts.x,
      y: opts.y,
      z: opts.z ?? 0,
      rot: 0,
      flags: [...(opts.flags ?? [])],
      markers: {
        blood: opts.blood ?? 0,
        blessing: opts.blessing ?? 0,
        infection: 0,
        sin: 0,
      },
      deployed: true,
    },
  };
}

function makeMatchState(
  units: ReturnType<typeof makeUnit>[],
  terrain: TerrainPiece[] = []
): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.terrain = terrain;
  st.activeSide = "south";
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    seed: 6101,
    controllers: { south: "human", north: "human" },
  };
  for (const u of units) {
    st.rosters[u.profile.side].profiles.push(u.profile);
    st.units[u.profile.id] = u.state;
  }
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: {
      south: st.rosters.south.profiles.length,
      north: st.rosters.north.profiles.length,
    },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
  };
  return st;
}

function makeLowCoverWall(x: number, yCenter: number): TerrainPiece {
  return {
    id: "tr_low_wall",
    label: "Low Sandbag Wall",
    presetId: "low_wall",
    floorZ: 0,
    blockingZ: 1.0,
    tags: ["cover"],
    locked: false,
    points: [
      { x: x - 0.25, y: yCenter - 3 },
      { x: x + 0.25, y: yCenter - 3 },
      { x: x + 0.25, y: yCenter + 3 },
      { x: x - 0.25, y: yCenter + 3 },
    ],
  };
}

/* ============================================================================
 * Milestone M6E.1 — 🎯 HIT vs. 🩸 INJURY Modifier Split & Flat-Mod Labels
 * ========================================================================== */

describe("M6E.1 — HIT vs. INJURY Modifier Row Split & Tabletop Flat-Modifier Labels", () => {
  it("1. partitions Ranged + Cover into hitChips and Reinforced Armour -2 into injuryChips with zero 'Net Flat'", () => {
    const shooter = makeUnit({
      id: "s_rif",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      x: 6,
      y: 12,
      rangedDice: 2,
      equipment: [{ id: "eq_automaticrifle", name: "Automatic Rifle" }],
    });
    const armouredTarget = makeUnit({
      id: "n_ahi",
      code: "AHI",
      name: "Anointed Tank-Hunter",
      side: "north",
      x: 15,
      y: 12,
      armour: -2,
      equipment: [{ id: "eq_reinforcedarmour", name: "Reinforced Armour" }],
    });

    // Low wall close to target grants Cover (-1D) without blocking LoS
    const st = makeMatchState([shooter, armouredTarget], [makeLowCoverWall(14.1, 12)]);
    const shootAct = extractUnitCombatActions(st, v1_0Ruleset, shooter.profile.id).find(
      (a) => a.sourceId === "eq_automaticrifle"
    )!;
    assert.ok(shootAct);

    const preview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: shooter.profile.id,
      action: shootAct,
      targetUnitId: armouredTarget.profile.id,
    })!;
    assert.ok(preview.legality.legal);
    assert.equal(preview.cover.hasCover, true);

    const hitBefore = preview.odds?.action.hitProb;
    const downBefore = preview.odds?.downProb;
    const killBefore = preview.odds?.outOfActionProb;

    const partitioned = partitionCombatModifiers(preview);
    const hitLabels = partitioned.hitChips.map((c) => c.label);
    const injLabels = partitioned.injuryChips.map((c) => c.label);

    assert.ok(hitLabels.some((l) => /Ranged Stat \+2D/i.test(l)), `Missing Ranged +2D in hitChips: ${hitLabels}`);
    assert.ok(hitLabels.some((l) => /Cover -1D/i.test(l)), `Missing Cover -1D in hitChips: ${hitLabels}`);
    assert.ok(!hitLabels.some((l) => /Armour/i.test(l)), "Armour must never appear in hitChips");

    assert.ok(injLabels.includes("Armour -2"), `Expected 'Armour -2' in injuryChips, got: ${injLabels}`);
    assert.ok(!injLabels.some((l) => /Ranged|Cover/i.test(l)), "Hit modifiers must never leak into injuryChips");
    assert.equal(partitioned.flatInjurySum, preview.targetDefense!.netInjuryOnNormal.netFlatMod);
    assert.equal(partitioned.flatInjurySum, -2);

    // Zero "Net Flat" in either bucket
    assert.ok(
      ![...hitLabels, ...injLabels].some((l) => /net flat/i.test(l)),
      "Must never emit 'Net Flat' debug text"
    );

    // Zero mutation to combat odds
    assert.equal(preview.odds?.action.hitProb, hitBefore);
    assert.equal(preview.odds?.downProb, downBefore);
    assert.equal(preview.odds?.outOfActionProb, killBefore);

    // Verify rendered XcomHoverCard DOM markup
    const dom = installMiniDom();
    try {
      const stageEl = new MiniElement("div");
      dom.body.appendChild(stageEl);
      const card = new XcomHoverCard(stageEl as unknown as HTMLElement);
      card.update({ x: 300, y: 240 }, preview);
      const html = card.getRootEl().innerHTML;
      assert.ok(html.includes('data-mod-bucket="hit"'), "Expected 🎯 HIT modifier row");
      assert.ok(html.includes('data-mod-bucket="injury"'), "Expected 🩸 INJURY modifier row");
      assert.ok(html.includes("🎯 HIT"), "Expected 🎯 HIT micro-label pill");
      assert.ok(html.includes("🩸 INJURY"), "Expected 🩸 INJURY micro-label pill");
      assert.ok(html.includes("Armour -2"), "Expected Armour -2 pill in hover card");
      assert.ok(!/net flat/i.test(html), "Hover card must contain zero 'Net Flat' strings");
    } finally {
      dom.cleanup();
    }
  });

  it("2. itemizes Armour + Shield, AP +1, weapon flat bonuses, and Armour Cap so deltas always sum to netFlatMod", () => {
    // A) Standard Armour (-1) + Trench Shield (-1)
    const striker = makeUnit({
      id: "s_st",
      code: "ST",
      name: "Striker",
      side: "south",
      x: 10,
      y: 10,
      meleeDice: 1,
      equipment: [
        { id: "eq_boardingaxe", name: "Boarding Axe" },
        { id: "eq_greathammer", name: "Great Hammer/Maul" },
      ],
    });
    const shieldTarget = makeUnit({
      id: "n_sh",
      code: "SH",
      name: "Shield Bearer",
      side: "north",
      x: 11.4,
      y: 10,
      armour: -2,
      equipment: [
        { id: "eq_standardarmour", name: "Standard Armour" },
        { id: "eq_trenchshield", name: "Trench Shield" },
      ],
    });
    const bareTarget = makeUnit({
      id: "n_br",
      code: "BR",
      name: "Unarmoured Trooper",
      side: "north",
      x: 11.4,
      y: 12,
      armour: 0,
    });
    const heavyCapTarget = makeUnit({
      id: "n_cap",
      code: "CP",
      name: "Capped Knight",
      side: "north",
      x: 10,
      y: 11.4,
      armour: -3,
      equipment: [
        { id: "eq_ducalwingedarmour", name: "Ducal Winged Armour" },
        { id: "eq_trenchshield", name: "Trench Shield" },
      ],
    });

    const st = makeMatchState([striker, shieldTarget, bareTarget, heavyCapTarget]);
    const acts = extractUnitCombatActions(st, v1_0Ruleset, striker.profile.id);
    const axeAct = acts.find((a) => a.sourceId === "eq_boardingaxe")!;
    const hammerAct = acts.find((a) => a.sourceId === "eq_greathammer")!;
    assert.ok(axeAct && hammerAct);

    // AP Boarding Axe vs Standard Armour (-1) + Trench Shield (-1) -> Armour -1, Shield -1, AP +1 (sum = -1)
    const apPreview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: striker.profile.id,
      action: axeAct,
      targetUnitId: shieldTarget.profile.id,
    })!;
    const apPart = partitionCombatModifiers(apPreview);
    const apFlatLabels = apPart.flatInjuryChips.map((c) => c.label);
    assert.deepEqual(apFlatLabels, ["Armour -1", "Shield -1", "AP +1"]);
    assert.equal(apPart.flatInjurySum, -1);
    assert.equal(apPart.flatInjurySum, apPreview.targetDefense!.netInjuryOnNormal.netFlatMod);
    assert.ok(!apPart.injuryChips.some((c) => c.label === "ARMOUR PIERCING"));

    // AP Boarding Axe vs unarmoured target -> no fake AP +1, non-numeric ARMOUR PIERCING tag, sum = 0
    const apBarePreview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: striker.profile.id,
      action: axeAct,
      targetUnitId: bareTarget.profile.id,
    })!;
    const apBarePart = partitionCombatModifiers(apBarePreview);
    assert.equal(apBarePart.flatInjuryChips.length, 0);
    assert.equal(apBarePart.flatInjurySum, 0);
    assert.ok(apBarePart.injuryChips.some((c) => c.label === "ARMOUR PIERCING"));

    // Great Hammer (+1 INJURY MODIFIER) vs Standard Armour (-1) + Trench Shield (-1) -> sum = -1
    const hammerPreview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: striker.profile.id,
      action: hammerAct,
      targetUnitId: shieldTarget.profile.id,
    })!;
    const hammerPart = partitionCombatModifiers(hammerPreview);
    assert.deepEqual(
      hammerPart.flatInjuryChips.map((c) => c.label),
      ["Armour -1", "Shield -1", "Great Hammer/Maul +1"]
    );
    assert.equal(hammerPart.flatInjurySum, -1);
    assert.equal(hammerPart.flatInjurySum, hammerPreview.targetDefense!.netInjuryOnNormal.netFlatMod);

    // Armour Cap: Ducal Winged Armour (-3) + Trench Shield (-1) capped at -3 -> Armour Cap +1
    const capPreview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: striker.profile.id,
      action: hammerAct,
      targetUnitId: heavyCapTarget.profile.id,
    })!;
    const capPart = partitionCombatModifiers(capPreview);
    assert.equal(capPart.flatInjurySum, capPreview.targetDefense!.netInjuryOnNormal.netFlatMod);
    assert.equal(
      capPart.flatInjuryChips.reduce((s, c) => s + (c.flatDelta ?? 0), 0),
      capPreview.targetDefense!.netInjuryOnNormal.netFlatMod
    );
    assert.ok(!/net flat/i.test(formatFlatInjurySummary(capPreview.targetDefense)));
  });

  it("3. respects IGNORE ARMOUR vs. IMPERVIOUS armour without falsely displaying ignored armour", () => {
    const sniper = makeUnit({
      id: "s_amr",
      code: "AM",
      name: "Anti-Materiel Gunner",
      side: "south",
      x: 6,
      y: 10,
      rangedDice: 2,
      keywords: ["STRONG"],
      equipment: [{ id: "eq_antimaterielrifle", name: "Anti-Materiel Rifle" }],
    });
    const normalArmour = makeUnit({
      id: "n_re",
      code: "RE",
      name: "Reinforced Trooper",
      side: "north",
      x: 16,
      y: 10,
      armour: -2,
      equipment: [{ id: "eq_reinforcedarmour", name: "Reinforced Armour" }],
    });
    const imperviousTarget = makeUnit({
      id: "n_imp",
      code: "IM",
      name: "Damascus Knight",
      side: "north",
      x: 16,
      y: 14,
      armour: -3,
      equipment: [
        { id: "eq_damascusarmour", name: "Damascus Armour" },
        { id: "eq_trenchshield", name: "Trench Shield" },
      ],
    });

    const st = makeMatchState([sniper, normalArmour, imperviousTarget]);
    const amrAct = extractUnitCombatActions(st, v1_0Ruleset, sniper.profile.id).find(
      (a) => a.sourceId === "eq_antimaterielrifle"
    )!;
    assert.ok(amrAct);

    // vs normal Reinforced Armour (-2): IGNORE ARMOUR cancels it completely
    const normPrev = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: sniper.profile.id,
      action: amrAct,
      targetUnitId: normalArmour.profile.id,
    })!;
    const normPart = partitionCombatModifiers(normPrev);
    assert.ok(normPart.injuryChips.some((c) => c.label === "IGNORE ARMOUR"));
    assert.ok(
      !normPart.injuryChips.some((c) => /Armour -2/i.test(c.label)),
      "Ignored normal armour must NOT appear as Armour -2"
    );
    assert.equal(normPart.flatInjuryChips.length, 0);
    assert.equal(normPart.flatInjurySum, 0);
    assert.equal(normPrev.targetDefense!.netInjuryOnNormal.netFlatMod, 0);

    // vs mixed Damascus Armour (-2 IMPERVIOUS) + Trench Shield (-1 non-IMPERVIOUS):
    // Shield is ignored, IMPERVIOUS Armour stays as -2
    const impPrev = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: sniper.profile.id,
      action: amrAct,
      targetUnitId: imperviousTarget.profile.id,
    })!;
    const impPart = partitionCombatModifiers(impPrev);
    assert.ok(impPart.injuryChips.some((c) => c.label === "IGNORE ARMOUR"));
    assert.deepEqual(
      impPart.flatInjuryChips.map((c) => c.label),
      ["Armour (IMPERVIOUS) -2"]
    );
    assert.ok(!impPart.injuryChips.some((c) => /Shield -1/i.test(c.label)));
    assert.equal(impPart.flatInjurySum, -2);
    assert.equal(impPrev.targetDefense!.netInjuryOnNormal.netFlatMod, -2);
  });

  it("4. handles residual fallback without 'Net Flat' and omits empty modifier rows on bare attacks", () => {
    const bareShooter = makeUnit({
      id: "s_bs",
      code: "BS",
      name: "Bare Shooter",
      side: "south",
      x: 6,
      y: 10,
      rangedDice: 0,
      equipment: [{ id: "eq_automaticrifle", name: "Automatic Rifle" }],
    });
    const bareTarget = makeUnit({
      id: "n_bt",
      code: "BT",
      name: "Bare Target",
      side: "north",
      x: 12,
      y: 10,
      armour: 0,
    });
    const st = makeMatchState([bareShooter, bareTarget]);
    const act = extractUnitCombatActions(st, v1_0Ruleset, bareShooter.profile.id).find(
      (a) => a.sourceId === "eq_automaticrifle"
    )!;
    const prev = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: bareShooter.profile.id,
      action: act,
      targetUnitId: bareTarget.profile.id,
    })!;

    // Bare attack: zero Hit modifiers, zero Injury modifiers -> no empty rows
    const barePart = partitionCombatModifiers(prev);
    assert.equal(barePart.hitChips.length, 0);
    assert.equal(barePart.injuryChips.length, 0);

    const dom = installMiniDom();
    try {
      const stageEl = new MiniElement("div");
      dom.body.appendChild(stageEl);
      const card = new XcomHoverCard(stageEl as unknown as HTMLElement);
      card.update({ x: 300, y: 240 }, prev);
      assert.ok(!card.getRootEl().innerHTML.includes("xcom-mod-rows"), "Empty modifier strip must be omitted");
    } finally {
      dom.cleanup();
    }

    // Synthetic residual without flatInjuryPresentation -> labeled 'Injury Mod +X', never 'Net Flat'
    const syntheticDef = {
      ...prev.targetDefense!,
      flatInjuryPresentation: undefined,
      armourSplit: {
        nonImperviousArmourMod: 0,
        imperviousArmourMod: 0,
        totalArmourBeforeIgnore: 0,
        labels: [],
      },
      netInjuryOnNormal: {
        survivingArmourMod: 0,
        rawUncappedTotal: 2,
        netFlatMod: 2,
        wasCappedAtArmourCap: false,
      },
    };
    const res = buildFlatInjuryModifierChips(syntheticDef);
    assert.deepEqual(
      res.chips.map((c) => c.label),
      ["Injury Mod +2"]
    );
    assert.equal(res.sum, 2);
    assert.ok(!res.chips.some((c) => /net flat/i.test(c.label)));
  });

  it("5. deduplicates manual flat modifiers and keeps bottom CombatPanel .is-bottom-bar aligned with zero 'Net Flat'", () => {
    const shooter = makeUnit({
      id: "s_cp",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      x: 6,
      y: 12,
      rangedDice: 2,
      equipment: [{ id: "eq_automaticrifle", name: "Automatic Rifle" }],
    });
    const target = makeUnit({
      id: "n_cp",
      code: "AHI",
      name: "Anointed Tank-Hunter",
      side: "north",
      x: 14,
      y: 12,
      armour: -2,
      blood: 6,
      keywords: ["TOUGH"],
      equipment: [{ id: "eq_reinforcedarmour", name: "Reinforced Armour" }],
    });
    const st = makeMatchState([shooter, target]);
    const act = extractUnitCombatActions(st, v1_0Ruleset, shooter.profile.id).find(
      (a) => a.sourceId === "eq_automaticrifle"
    )!;
    const perMods: Record<string, PerTargetInjuryModifiers> = {
      [target.profile.id]: {
        manualFlatInjuryMod: 1,
        useBloodbath: true,
      },
    };
    const preview = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: shooter.profile.id,
      action: act,
      targetUnitId: target.profile.id,
      toggles: { perTargetModifiers: perMods },
    })!;
    const rows = buildAffectedTargetInjuryPreviews({
      state: st,
      ruleset: v1_0Ruleset,
      preview,
      perTargetModifiers: perMods,
    });
    assert.equal(rows.length, 1);

    const partitioned = partitionCombatModifiers(preview, { activeTarget: rows[0] });
    const flatLabels = partitioned.flatInjuryChips.map((c) => c.label);
    assert.deepEqual(flatLabels, ["Armour -2", "Manual Flat +1"]);
    assert.equal(partitioned.flatInjurySum, -1);
    assert.equal(partitioned.injuryChips.filter((c) => /Flat/i.test(c.label)).length, 1, "Manual Flat must not appear twice");

    // Mount bottom-bar CombatPanel and inspect rendered HTML
    const dom = installMiniDom();
    try {
      const store = new EngineStore(v1_0Ruleset);
      store.replaceMatchState(st);
      const stageEl = new MiniElement("div");
      const bottomSlot = new MiniElement("div");
      dom.body.appendChild(stageEl);
      dom.body.appendChild(bottomSlot);
      const panel = new CombatPanel(stageEl as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      panel.setBottomBarMount(bottomSlot as unknown as HTMLElement);
      store.setCombatTargeting({
        attackerId: shooter.profile.id,
        actionMode: "shoot",
        actionKey: act.actionKey,
        menuGroup: "shoot",
        isOffHand: false,
        groundTargetMode: false,
        lockedTargetUnitId: target.profile.id,
        lockedTargetPoint: null,
        lockedExtraTargetIds: [],
        subAttackIndex: 1,
        subAttackTotal: 1,
      });
      const panelHtml = panel.getRootEl().innerHTML;
      assert.ok(panelHtml.includes("cbt-bar-mods-strip"), "Expected bottom bar modifier substrip");
      assert.ok(panelHtml.includes('data-mod-bucket="hit"'), "Expected 🎯 HIT row in bottom CombatPanel");
      assert.ok(panelHtml.includes('data-mod-bucket="injury"'), "Expected 🩸 INJURY row in bottom CombatPanel");
      assert.ok(panelHtml.includes("Armour -2"), "Expected Armour -2 chip in bottom CombatPanel");
      assert.ok(panelHtml.includes("→3D6"), "Expected BLOODBATH 3D6 label preserved on button");
      assert.ok(!/net flat/i.test(panelHtml), "Bottom CombatPanel must contain zero 'Net Flat' / 'net flat' strings");
    } finally {
      dom.cleanup();
    }
  });

  it("6. stylesheet contract (@import-aware) wires neutral structural HIT/INJURY micro-label rows and bottom-bar flat chips", () => {
    const css = readBundledStylesFollowingImports(path.resolve("src/style.css"));
    assert.match(css, /\.xcom-mod-rows\s*\{/, "Missing .xcom-mod-rows rule");
    assert.match(css, /\.xcom-mod-row\s*\{/, "Missing .xcom-mod-row rule");
    assert.match(css, /\.xcom-mod-row-label\s*\{/, "Missing .xcom-mod-row-label rule");
    assert.match(css, /\.xcom-mod-row-label\.is-hit\s*\{/, "Missing .xcom-mod-row-label.is-hit rule");
    assert.match(css, /\.xcom-mod-row-label\.is-injury\s*\{/, "Missing .xcom-mod-row-label.is-injury rule");
    assert.match(css, /\.cbt-bar-mods-strip\s*\{/, "Missing .cbt-bar-mods-strip rule");
    assert.match(css, /\.cbt-pt-flat-chips\s*\{/, "Missing .cbt-pt-flat-chips rule");
    assert.match(
      css,
      /\.combat-panel\.is-bottom-bar\s+\.xcom-mod-rows\.is-bar\s+\.xcom-mod-row-label/,
      "Missing bottom-bar neutral .xcom-mod-row-label rule"
    );

    // Verify neutral structural styling (no green buff / red debuff collision on HIT/INJURY headers)
    const baseRule = css.match(/\.xcom-mod-row-label\s*\{([^}]*)\}/)?.[1] ?? "";
    const hitRule = css.match(/\.xcom-mod-row-label\.is-hit\s*\{([^}]*)\}/)?.[1] ?? "";
    const injuryRule = css.match(/\.xcom-mod-row-label\.is-injury\s*\{([^}]*)\}/)?.[1] ?? "";

    assert.match(baseRule, /text-transform:\s*uppercase/, "Row label must be uppercase micro-header");
    assert.match(baseRule, /font-weight:\s*700/, "Row label must use font-weight: 700");
    assert.match(baseRule, /letter-spacing:\s*0\.05em/, "Row label must use letter-spacing: 0.05em");
    assert.match(baseRule, /rgba\(\s*255,\s*255,\s*255,\s*0\.04\s*\)/, "Row label must use subtle neutral charcoal/slate background");
    assert.doesNotMatch(
      hitRule,
      /16,\s*185,\s*129|52,\s*211,\s*153|#a7f3d0/i,
      ".is-hit row label must not reuse green buff chip colors"
    );
    assert.doesNotMatch(
      injuryRule,
      /185,\s*28,\s*28|248,\s*113,\s*113|#fecaca/i,
      ".is-injury row label must not reuse red debuff chip colors"
    );
  });
});
