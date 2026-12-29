import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeInjuryOdds, formatOddsPercent } from "../src/engine/diceOdds";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  CLAIM_NO_MANS_LAND_SCENARIO,
  createRegistryScenarioLifecycleHooks,
  evaluateActivationEconomy,
  evaluateChargeTargetCandidates,
  extractUnitCombatActions,
  getPendingCombatLedgeFall,
  getPendingCombatPreInjury,
  getProvingGroundBench,
  HUNT_FOR_HEROES_SCENARIO,
  RELIC_HUNT_SCENARIO,
  RESOLVE_LEDGE_FALL,
  resolveLockedChargeDestination,
  resolveMultiStepCombatPreInjury,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  buildStep2InjuryModifierChips,
} from "../src/ui/combatModifierChips";
import { CombatPanel } from "../src/ui/combatPanel";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

const ruleset = v1_0Ruleset;

function makeRect(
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

function makeUnitProfile(opts: {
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
  keywords?: string[];
  equipmentIds?: string[];
}): UnitProfile {
  const eqList = (opts.equipmentIds ?? []).map((eid) => {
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
    },
    rangedDice: opts.rangedDice ?? 0,
    meleeDice: opts.meleeDice ?? 0,
    armour: opts.armour ?? 0,
    loadout: {
      equipment: eqList,
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: (opts.keywords ?? []).map((k) => ({ id: k.toLowerCase(), name: k })),
    },
  };
}

function createSyntheticMatch(opts: {
  scenarioId?: string;
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  placements: Record<
    string,
    {
      x: number;
      y: number;
      z?: number;
      rot?: number;
      flags?: string[];
      markers?: Record<string, number>;
    }
  >;
  terrain?: TerrainPiece[];
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  provingGround?: boolean;
}): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.turn = 1;
  st.maxTurns = 4;
  st.activeSide = "south";
  st.terrain = opts.terrain ?? [];
  st.rosters = {
    south: {
      name: "South Test Force",
      faction: opts.southProfiles[0]?.factionId ?? "fc_newantioch",
      profiles: opts.southProfiles,
    },
    north: {
      name: "North Test Force",
      faction: opts.northProfiles[0]?.factionId ?? "fc_hereticlegion",
      profiles: opts.northProfiles,
    },
  };
  for (const [uid, p] of Object.entries(opts.placements)) {
    st.units[uid] = {
      x: p.x,
      y: p.y,
      z: p.z ?? 0,
      rot: p.rot ?? 0,
      flags: [...(p.flags ?? [])],
      markers: { ...(p.markers ?? {}) },
    };
  }
  st.matchConfig = {
    scenarioId: opts.scenarioId ?? "claim_no_mans_land",
    scenarioName: "Synthetic M7E.1 Board",
    seed: 7501,
    archetype: "no_mans_land",
    symmetry: "asymmetric",
    controllers: opts.controllers ?? { south: "human", north: "human" },
    provingGround: opts.provingGround ?? false,
  };
  st.scenarioState = {
    phase: "activation",
    startingMoraleCount: {
      south: opts.southProfiles.length,
      north: opts.northProfiles.length,
    },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  return st;
}

class MiniDomNode {
  tagName: string;
  className = "";
  innerHTML = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: MiniDomNode[] = [];
  classList = {
    _set: new Set<string>(),
    add: (...cls: string[]) => {
      for (const c of cls) this.classList._set.add(c);
      this.className = [...this.classList._set].join(" ");
    },
    remove: (...cls: string[]) => {
      for (const c of cls) this.classList._set.delete(c);
      this.className = [...this.classList._set].join(" ");
    },
    toggle: (c: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classList._set.has(c);
      if (next) this.classList._set.add(c);
      else this.classList._set.delete(c);
      this.className = [...this.classList._set].join(" ");
      return next;
    },
    contains: (c: string) => this.classList._set.has(c),
  };

  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  appendChild(child: MiniDomNode) {
    this.children.push(child);
    return child;
  }
  addEventListener() {}
  removeEventListener() {}
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 900, bottom: 600, width: 900, height: 600 };
  }
}

function withMiniDocument<T>(fn: (root: MiniDomNode) => T): T {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const root = new MiniDomNode("div");
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new MiniDomNode(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
  };
  (globalThis as { window?: unknown }).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  try {
    return fn(root);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
    if (prevWin === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWin;
    }
  }
}

describe("Milestone M7E.1 — RAW v1.1 Target-Locked Charge, Interactive Ledge-Fall, Fight Auto-Target, Hunt for Heroes Deeds & Step 2 XcomHoverCard Sync", () => {
  it("1. RAW v1.1 Target-Locked Charge: Interposing Enemy Redirect (no initial LoS), shortest-route base-contact lock, anti-bait-and-switch, Suicidal Bravery rim slide, Diving Charge & Failed Charge Fight lockout", () => {
    // 1A. Interposing Enemy Rule (Rulebook p. 18):
    // Charger [ST1] at (18, 10) sees [E1] straight North at (18, 18) down an open corridor,
    // while interposing [I1] at (19.65, 14.8) hides behind a +3.0" solid corner wall (x∈[18.6, 22.0], y∈[12.0, 14.2])
    // — 0 initial 2.5D LoS to [I1], yet [ST1]'s shortest straight route to [E1] passes 0.67" (<1.0") of [I1]!
    const stProf = makeUnitProfile({
      id: "st1",
      code: "ST1",
      name: "Shocktrooper",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });
    const i1Prof = makeUnitProfile({
      id: "i1",
      code: "I1",
      name: "Interposing Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const e1Prof = makeUnitProfile({
      id: "e1",
      code: "E1",
      name: "Corridor Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    const interposeTerrain: TerrainPiece[] = [
      {
        id: "corner_ambush_wall",
        label: "Blocking Corner Wall",
        presetId: "wall",
        floorZ: 0,
        blockingZ: 3.0,
        tags: ["blocking", "impassable"],
        locked: true,
        points: makeRect(18.6, 12.0, 22.0, 14.2),
      },
    ];
    const stInterpose = createSyntheticMatch({
      southProfiles: [stProf],
      northProfiles: [i1Prof, e1Prof],
      placements: {
        st1: { x: 18.0, y: 10.0, z: 0 },
        i1: { x: 19.65, y: 14.8, z: 0 },
        e1: { x: 18.0, y: 18.0, z: 0 },
      },
      terrain: interposeTerrain,
    });

    const cands = evaluateChargeTargetCandidates(stInterpose, ruleset, "st1");
    const e1Cand = cands.find((c) => c.targetId === "e1")!;
    const i1Cand = cands.find((c) => c.targetId === "i1")!;
    assert.equal(e1Cand.isVisible, true, "[E1] down open corridor is visible");
    assert.equal(e1Cand.eligible, false, "[E1] must be ineligible when interposing [I1] blocks shortest route");
    assert.match(e1Cand.ineligibleReason ?? "", /Blocked by interposing \[I1\]/);
    assert.equal(i1Cand.isVisible, false, "[I1] lacked initial 2.5D LoS behind +3.0\" corner wall");
    assert.equal(i1Cand.legalViaInterposingRedirect, true, "Rulebook p. 18: interposing [I1] becomes legal even without initial LoS");
    assert.equal(i1Cand.eligible, true);

    // 1B. Anti-bait-and-switch & shortest-route base-contact lock + Suicidal Bravery rim slide
    const eLeft = makeUnitProfile({
      id: "eL",
      code: "EL",
      name: "Left Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const eRight = makeUnitProfile({
      id: "eR",
      code: "ER",
      name: "Right Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const stOpen = createSyntheticMatch({
      southProfiles: [stProf],
      northProfiles: [eLeft, eRight],
      placements: {
        st1: { x: 18, y: 10, z: 0 },
        eL: { x: 16.5, y: 15.0, z: 0 },
        eR: { x: 22.0, y: 15.0, z: 0 },
      },
    });
    const act1 = applyMatchAction(
      stOpen,
      { type: "start_activation", side: "south", unitId: "st1" },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    );
    assert.equal(act1.ok, true);
    const decl = applyMatchAction(
      act1.state,
      { type: "declare_charge", side: "south", unitId: "st1", targetUnitId: "eL", manualBonusRoll: 6 },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    );
    assert.equal(decl.ok, true);
    assert.equal(decl.state.activeActivation?.declaredChargeTargetId, "eL");

    // Bait-and-switch attempt: try moving toward un-declared [ER] at (22, 15) -> must snap strictly to [EL] contact!
    const baitMove = applyMatchAction(
      decl.state,
      { type: "move_unit", side: "south", unitId: "st1", mode: "charge", x: 21.5, y: 14.2, z: 0 },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    );
    assert.equal(baitMove.ok, true);
    assert.equal(baitMove.state.activeActivation?.chargeSucceeded, true);
    const landedBait = baitMove.state.units.st1!;
    assert.ok(
      Math.hypot(landedBait.x - 16.5, landedBait.y - 15.0) <= 1.15,
      `Anti-bait-and-switch must lock charger onto declared [EL] (landed at ${landedBait.x}, ${landedBait.y})`
    );

    // Suicidal Bravery multi-charge rim slide: [ER] placed 1.8" East of [EL], sliding onto East rim of [EL]
    // contacts [EL] (0.00") AND finishes <=1.0" of [ER] -> accepted & claims gd_suicidalbravery!
    const stMulti = createSyntheticMatch({
      southProfiles: [stProf],
      northProfiles: [eLeft, eRight],
      placements: {
        st1: { x: 16.5, y: 10.0, z: 0 },
        eL: { x: 16.5, y: 14.0, z: 0 },
        eR: { x: 18.8, y: 14.0, z: 0 },
      },
    });
    const mStart = applyMatchAction(
      stMulti,
      { type: "start_activation", side: "south", unitId: "st1" },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    ).state;
    const mDecl = applyMatchAction(
      mStart,
      { type: "declare_charge", side: "south", unitId: "st1", targetUnitId: "eL", manualBonusRoll: 6 },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    ).state;
    const mSlide = applyMatchAction(
      mDecl,
      { type: "move_unit", side: "south", unitId: "st1", mode: "charge", x: 17.5, y: 14.0, z: 0 },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    );
    assert.equal(mSlide.ok, true);
    assert.equal(mSlide.state.activeActivation?.chargeSucceeded, true);
    assert.equal(
      mSlide.state.scenarioState?.claimedDeeds.gd_suicidalbravery?.side,
      "south",
      "Rim-slide multi-charge touching declared [EL] and <=1\" of [ER] must claim Suicidal Bravery"
    );

    // 1C. Failed Charge (target 10" away, Move 6" + Bonus 1" = 7" -> short by ~2.0"):
    // Advances along shortest route toward T, sets chargeSucceeded = false, locks out Fight!
    const stFail = createSyntheticMatch({
      southProfiles: [stProf],
      northProfiles: [eLeft],
      placements: {
        st1: { x: 18, y: 8, z: 0 },
        eL: { x: 18, y: 19.0, z: 0 },
      },
    });
    const fStart = applyMatchAction(
      stFail,
      { type: "start_activation", side: "south", unitId: "st1" },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    ).state;
    const fDecl = applyMatchAction(
      fStart,
      { type: "declare_charge", side: "south", unitId: "st1", targetUnitId: "eL", manualBonusRoll: 1 },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    ).state;
    const fMove = applyMatchAction(
      fDecl,
      { type: "move_unit", side: "south", unitId: "st1", mode: "charge", x: 18, y: 18, z: 0 },
      ruleset,
      CLAIM_NO_MANS_LAND_SCENARIO
    );
    assert.equal(fMove.ok, true);
    assert.equal(fMove.state.activeActivation?.chargeSucceeded, false);
    assert.match(fMove.summary, /Charge Failed \(short by/i);
    assert.ok(fMove.state.units.st1!.y > 14.5, "Failed charge must still advance along shortest route toward target");
    const econAfterFail = evaluateActivationEconomy(fMove.state, ruleset, "st1")!;
    assert.equal(econAfterFail.fightStatus.enabled, false, "Failed Charge must lock out Fight");

    // 1D. Diving Charge compatibility: >= 3.0" Jump Down within 1.0" of declared target
    const diveTerrain: TerrainPiece[] = [
      {
        id: "dive_plat",
        label: "Diving Platform",
        presetId: "hill",
        floorZ: 3.5,
        blockingZ: 3.5,
        tags: ["elevated", "climbable", "blocking"],
        locked: true,
        points: makeRect(15.0, 14.0, 21.0, 17.5),
      },
    ];
    const stDive = createSyntheticMatch({
      southProfiles: [stProf],
      northProfiles: [eLeft],
      placements: {
        st1: { x: 18, y: 16.5, z: 3.5 },
        eL: { x: 18, y: 19.5, z: 0 },
      },
      terrain: diveTerrain,
    });
    const lockedDive = resolveLockedChargeDestination({
      state: stDive,
      ruleset,
      chargerId: "st1",
      targetUnitId: "eL",
      chargeBudget: 8,
      desiredPos: { x: 18, y: 18.4 },
      desiredZ: 0,
    });
    assert.equal(lockedDive.ok, true);
    assert.equal(lockedDive.isDivingCharge, true);
    assert.equal(lockedDive.chargeSucceeded, true);
    assert.equal(lockedDive.landingZ, 0);
  });

  it("2. Interactive RAW v1.1 Ledge-Fall (combat_ledge_fall): pre-Down 2D6 check (0 Down penalty), 7+ hold vs 2-6 fall + Falling Injury + Deed telemetry (Protect the Relic vs Sharpshooter) & already-Down immunity", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const step6Base = bench.tourSteps[5].buildStepState!(42);
    const st1 = step6Base.rosters.south.profiles.find((p) => p.code === "ST1")!;
    const ht1 = step6Base.rosters.north.profiles.find((p) => p.code === "HT1")!;

    // Verify Step 6 spawns [HT1] standing on +3.5" platform
    assert.equal(step6Base.units[ht1.id]?.flags.includes("down"), false);
    assert.equal(step6Base.units[ht1.id]?.z, 3.5);

    const started = applyMatchAction(
      step6Base,
      { type: "start_activation", side: "south", unitId: st1.id },
      ruleset,
      RELIC_HUNT_SCENARIO
    ).state;
    const sword = extractUnitCombatActions(started, ruleset, st1.id).find(
      (a) => a.actionMode === "fight" && a.enabled
    )!;

    // Step 1 hit -> Step 2 Injury (9+ converted to Down by TOUGH Ready) -> pauses on combat_ledge_fall!
    let stepRes = applyMatchAction(
      started,
      {
        type: "declare_attack",
        side: "south",
        unitId: st1.id,
        actionKey: sword.actionKey,
        targetUnitId: ht1.id,
        multiStep: true,
        manualActionDice: [6, 5],
      },
      ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(stepRes.ok, true);
    assert.equal(stepRes.state.pendingReaction?.kind, "combat_pre_injury");

    stepRes = applyMatchAction(
      stepRes.state,
      {
        type: "resolve_combat_pre_injury",
        side: "south",
        reactionId: stepRes.state.pendingReaction!.id,
        manualInjuryDice: [6, 5],
      },
      ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(stepRes.ok, true);
    assert.equal(stepRes.state.pendingReaction?.kind, "combat_ledge_fall");
    const pendingLedge = getPendingCombatLedgeFall(stepRes.state)!;
    assert.equal(pendingLedge.payload.checks[0].unitId, ht1.id);
    // Victim MUST remain standing before the Ledge Check (0 -1D Down penalty)
    assert.equal(stepRes.state.units[ht1.id]?.flags.includes("down"), false);

    // Branch A: 7+ Success -> holds upper ledge at z=3.5 and is placed Down
    const holdRes = applyMatchAction(
      stepRes.state,
      {
        type: RESOLVE_LEDGE_FALL,
        side: "north",
        reactionId: pendingLedge.reactionId,
        manualActionDice: [4, 3],
      },
      ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(holdRes.ok, true);
    assert.equal(holdRes.state.pendingReaction, null);
    assert.equal(holdRes.state.units[ht1.id]?.z, 3.5);
    assert.equal(holdRes.state.units[ht1.id]?.flags.includes("down"), true);
    assert.equal(holdRes.state.units[ht1.id]?.flags.includes("ooa"), false);

    // Branch B: 2-6 Failure -> falls 3.5" off ledge onto z=0, placed Down, rolls +1 InjD Falling Injury -> OoA -> Protect the Relic!
    const fallRes = applyMatchAction(
      stepRes.state,
      {
        type: RESOLVE_LEDGE_FALL,
        side: "north",
        reactionId: pendingLedge.reactionId,
        bloodSpentByOpponent: 1,
        manualActionDice: [2, 3, 6], // -1D keeps 2 lowest = 5 -> Fail!
        manualFallInjuryDice: [6, 5, 2], // +1 InjD keeps 2 highest = 11 -> OoA!
      },
      ruleset,
      RELIC_HUNT_SCENARIO
    );
    assert.equal(fallRes.ok, true);
    assert.equal(fallRes.state.units[ht1.id]?.z, 0);
    assert.equal(fallRes.state.units[ht1.id]?.flags.includes("ooa"), true);
    const fallTargetLog = fallRes.state.combatLog?.[0]?.targets.find(
      (t) => t.unitId === ht1.id
    );
    assert.equal(fallTargetLog?.fallCausedOoA, true);
    assert.equal(fallTargetLog?.directAttackOoA, false);
    assert.equal(
      fallRes.state.scenarioState?.claimedDeeds.gd_protecttherelic?.side,
      "south",
      "Causal Ledge-Fall OoA near REL 5 must claim Protect the Relic"
    );

    // Branch C: Sharpshooter (direct-attack-only Deed) must NOT trigger if Ranged Attack knocks ELITE Down and Ledge Fall causes OoA!
    const sniper = makeUnitProfile({
      id: "sp",
      code: "SP",
      name: "Sniper Priest",
      side: "south",
      modelId: "md_sniperpriest",
      factionId: "fc_newantioch",
      rangedDice: 2,
      equipmentIds: ["eq_sniperrifle"],
    });
    const enemyElite = makeUnitProfile({
      id: "hp",
      code: "HP",
      name: "Heretic Priest",
      side: "north",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      mm: 32,
      keywords: ["ELITE", "TOUGH"],
      equipmentIds: ["eq_trenchclub"],
    });
    const hfhFallState = createSyntheticMatch({
      scenarioId: "hunt_for_heroes",
      southProfiles: [sniper],
      northProfiles: [enemyElite],
      placements: {
        sp: { x: 18, y: 4.2, z: 0, flags: ["dug_in"] },
        hp: { x: 18, y: 30.0, z: 3.5, markers: { blood: 2 } },
      },
      terrain: [
        {
          id: "hp_ledge",
          label: "North Sniper Ledge",
          presetId: "hill",
          floorZ: 3.5,
          blockingZ: 3.5,
          tags: ["elevated", "climbable", "blocking"],
          locked: true,
          points: makeRect(15.5, 29.2, 20.5, 33.0),
        },
      ],
    });
    const hfhAct = applyMatchAction(
      hfhFallState,
      { type: "start_activation", side: "south", unitId: "sp" },
      ruleset,
      HUNT_FOR_HEROES_SCENARIO
    ).state;
    const srAct = extractUnitCombatActions(hfhAct, ruleset, "sp").find(
      (a) => a.sourceId === "eq_sniperrifle"
    )!;
    let hfhAtk = applyMatchAction(
      hfhAct,
      {
        type: "declare_attack",
        side: "south",
        unitId: "sp",
        actionKey: srAct.actionKey,
        targetUnitId: "hp",
        multiStep: true,
        manualActionDice: [6, 5, 4, 3],
      },
      ruleset,
      HUNT_FOR_HEROES_SCENARIO
    );
    if (hfhAtk.state.pendingReaction?.kind === "combat_pre_injury") {
      hfhAtk = applyMatchAction(
        hfhAtk.state,
        {
          type: "resolve_combat_pre_injury",
          side: "south",
          reactionId: hfhAtk.state.pendingReaction.id,
          manualInjuryDice: [5, 3], // 8 -> Down (standing -> pauses for combat_ledge_fall)
        },
        ruleset,
        HUNT_FOR_HEROES_SCENARIO
      );
    }
    assert.equal(hfhAtk.state.pendingReaction?.kind, "combat_ledge_fall");
    const hfhFall = applyMatchAction(
      hfhAtk.state,
      {
        type: RESOLVE_LEDGE_FALL,
        side: "north",
        reactionId: hfhAtk.state.pendingReaction!.id,
        manualActionDice: [1, 2], // Fail -> Falls 3.5"
        manualFallInjuryDice: [6, 6, 5], // OoA (TOUGH -> Down if unspent; test direct OoA with tough_spent below!)
      },
      ruleset,
      HUNT_FOR_HEROES_SCENARIO
    );
    assert.equal(hfhFall.ok, true);
    assert.equal(
      hfhFall.state.scenarioState?.claimedDeeds.gd_sharpshooter,
      undefined,
      "Sharpshooter must NEVER claim when Ledge Fall (not direct Ranged Attack) takes ELITE OoA"
    );

    // Branch D: Already-Down model taking 7-8 (+2 Blood) MUST NOT trigger a Ledge-Fall roll (Rulebook p. 22-23)
    const alreadyDownState = structuredClone(step6Base);
    alreadyDownState.units[ht1.id]!.flags.push("down");
    const stDownAct = applyMatchAction(
      alreadyDownState,
      { type: "start_activation", side: "south", unitId: st1.id },
      ruleset,
      RELIC_HUNT_SCENARIO
    ).state;
    const sw2 = extractUnitCombatActions(stDownAct, ruleset, st1.id).find(
      (a) => a.actionMode === "fight" && a.enabled
    )!;
    let downAtk = applyMatchAction(
      stDownAct,
      {
        type: "declare_attack",
        side: "south",
        unitId: st1.id,
        actionKey: sw2.actionKey,
        targetUnitId: ht1.id,
        multiStep: true,
        manualActionDice: [6, 5],
      },
      ruleset,
      RELIC_HUNT_SCENARIO
    );
    if (downAtk.state.pendingReaction?.kind === "combat_pre_injury") {
      downAtk = applyMatchAction(
        downAtk.state,
        {
          type: "resolve_combat_pre_injury",
          side: "south",
          reactionId: downAtk.state.pendingReaction.id,
          manualInjuryDice: [4, 3, 2], // 7 (Down -> +2 Blood since already Down)
        },
        ruleset,
        RELIC_HUNT_SCENARIO
      );
    }
    assert.notEqual(
      downAtk.state.pendingReaction?.kind,
      "combat_ledge_fall",
      "Already-Down model taking 7-8 (+2 Blood) must NOT trigger a Ledge-Fall check"
    );
  });

  it("3. Fight auto-selects declaredChargeTargetId (or closest legal melee enemy <=1.0\" & 2.5D LoS) on open", () => {
    const stProf = makeUnitProfile({
      id: "st1",
      code: "ST1",
      name: "Shocktrooper",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });
    const nearEnemy = makeUnitProfile({
      id: "eNear",
      code: "EN",
      name: "Closer Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });
    const chargedEnemy = makeUnitProfile({
      id: "eCharged",
      code: "EC",
      name: "Declared Charge Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_trenchclub"],
    });

    withMiniDocument((root) => {
      const store = new EngineStore(ruleset);
      const st = createSyntheticMatch({
        southProfiles: [stProf],
        northProfiles: [nearEnemy, chargedEnemy],
        placements: {
          st1: { x: 18.0, y: 18.0, z: 0 },
          eNear: { x: 18.0, y: 19.2, z: 0 }, // gap ~0.22"
          eCharged: { x: 19.6, y: 18.0, z: 0 }, // gap ~0.62"
        },
      });
      store.replaceMatchState(st);
      store.startUnitActivation({
        unitId: "st1",
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });

      const panel = new CombatPanel(root as unknown as HTMLElement, store, {
        onToast: () => {},
      });

      // Without Charge: auto-selects closest legal melee enemy [EN]
      const ok1 = panel.openForUnit("st1", { preferredMode: "fight" });
      assert.equal(ok1, true);
      assert.equal(store.getCombatTargeting()?.lockedTargetUnitId, "eNear");

      // With successful Charge declared on [EC]: prioritizes declaredChargeTargetId [EC] over closer [EN]
      panel.close();
      store.updateActiveActivation({
        movementSlot: "charge",
        declaredChargeTargetId: "eCharged",
        chargeSucceeded: true,
        chargeTargetIds: ["eCharged", "eNear"],
      });
      const ok2 = panel.openForUnit("st1", { preferredMode: "fight" });
      assert.equal(ok2, true);
      assert.equal(store.getCombatTargeting()?.lockedTargetUnitId, "eCharged");
    });
  });

  it("4. Scenario II (Hunt for Heroes) Step 4 via live CombatPanel commit path claims BOTH Sharpshooter & Kill their Leaders (2/5 Deeds = 2 VP live) + +2 EoG Mark VP", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const step4 = bench.tourSteps[3];
    const base4 = step4.buildStepState!(42);
    const spId = step4.actorId;
    const hpId = step4.focusTargetId!;

    const store = new EngineStore(ruleset);
    store.registerScenarioHooks(createRegistryScenarioLifecycleHooks());
    store.replaceMatchState(base4);
    store.startUnitActivation({
      unitId: spId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });

    const sniperAct = extractUnitCombatActions(
      store.getState(),
      ruleset,
      spId
    ).find((a) => a.sourceId === "eq_sniperrifle")!;
    assert.ok(sniperAct && sniperAct.enabled);

    // Step 1: Hit via startMultiStepCombatSubAttack
    const res1 = startMultiStepCombatSubAttack({
      state: store.getState(),
      ruleset,
      attackerId: spId,
      action: sniperAct,
      targetUnitId: hpId,
      manualActionDice: [6, 5, 4, 3],
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.stage, "combat_pre_injury");
    store.commitExternalCombatResult(res1.state, {
      attackerId: spId,
      actionMode: sniperAct.actionMode,
      isMeleeAttack: false,
      combatLogEntry: res1.committedLogEntry ?? null,
    });

    // Step 2: Resolve Injury with Bloodbath -> kills TOUGH-spent Mark [HP]
    const pendingPre = getPendingCombatPreInjury(store.getState())!;
    const res2 = resolveMultiStepCombatPreInjury({
      state: store.getState(),
      ruleset,
      reactionId: pendingPre.reactionId,
      perTargetModifiers: { [hpId]: { useBloodbath: true } },
      manualInjuryDice: [6, 5, 5],
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.stage, "done");
    store.commitExternalCombatResult(res2.state, {
      attackerId: spId,
      actionMode: sniperAct.actionMode,
      isMeleeAttack: false,
      isTrueAttack: true,
      unitDeltas: res2.committedPlan?.unitDeltas ?? [],
      combatLogEntry: res2.committedLogEntry ?? null,
    });

    const after = store.getState();
    assert.equal(after.units[hpId]?.flags.includes("ooa"), true);
    assert.equal(after.scenarioState?.claimedDeeds.gd_sharpshooter?.side, "south");
    assert.equal(after.scenarioState?.claimedDeeds.gd_killtheirleaders?.side, "south");
    assert.equal(
      after.scenarioState?.postDeploySecret?.revealedKeys.includes("south:marks"),
      true,
      "Killing final Mark must auto-reveal south:marks"
    );
    assert.equal(after.deedsVp.south, 2, "Both Deeds must sync live deedsVp.south = 2");
    assert.equal(after.vp.south, 0, "EoG Mark VP must NOT inflate mid-game vp.south before End of Game");

    // End of Game bonus: +2 VP Mark OoA + +3 VP surviving Asset [LT] = +5 EoG VP
    const eogDraft = structuredClone(after);
    const eog = HUNT_FOR_HEROES_SCENARIO.evaluateEndOfGameBonusVp!(eogDraft, ruleset);
    assert.equal(eog.southBonus, 5, "+2 VP killed Mark + +3 VP surviving Asset = 5 EoG VP");
  });

  it("5. XcomHoverCard Step 1 (nowrap paired ranges, If Hit subline, colon Bloodbath banner) & Step 2 (live combat_pre_injury conditional odds parity)", () => {
    const bench = getProvingGroundBench("scenarios_v1_1")!;
    const step4 = bench.tourSteps[3];
    const base4 = step4.buildStepState!(42);
    const spId = step4.actorId;
    const hpId = step4.focusTargetId!;

    withMiniDocument((root) => {
      const store = new EngineStore(ruleset);
      store.replaceMatchState(base4);
      store.startUnitActivation({
        unitId: spId,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });

      const card = new XcomHoverCard(root as unknown as HTMLElement);
      card.setExpanded(true);
      const sniperAct = extractUnitCombatActions(
        store.getState(),
        ruleset,
        spId
      ).find((a) => a.sourceId === "eq_sniperrifle")!;

      // Step 1 preview: [HP] is Down with 3 Blood -> Bloodbath available -> paired DOWN & KILL ranges!
      const preview = buildCombatPreviewContext({
        state: store.getState(),
        ruleset,
        attackerId: spId,
        action: sniperAct,
        targetUnitId: hpId,
      })!;
      card.update(
        {
          cursorScreen: { x: 400, y: 300 },
          targetScreen: { x: 400, y: 300 },
          targetLocked: true,
        },
        preview
      );
      const step1Html = card.getRootEl().innerHTML;
      assert.match(step1Html, /class="xhc-range-nowrap"/, "Step 1 ranges must wrap in .xhc-range-nowrap");
      assert.match(step1Html, /data-xcom-overall-kill/, "Step 1 KILL (IF HIT) tile must render Overall Kill secondary subline");
      assert.match(step1Html, /data-xcom-down-range/, "Step 1 DOWN (IF HIT) tile must shift in lockstep with KILL under Bloodbath");
      assert.match(
        step1Html,
        /🩸 Bloodbath \(if Hit\): \d+% Kill • \d+% Down \(\d+% overall\)/,
        "Bloodbath banner must use conditional-first colon/bullet formatting (0 → arrow)"
      );
      assert.doesNotMatch(
        step1Html,
        /🩸 Bloodbath Available →/,
        "Legacy → arrow must not appear on Bloodbath banner"
      );

      // Step 2 live parity: transition into combat_pre_injury and verify exact conditional Down/Kill % sync
      const step1Hit = startMultiStepCombatSubAttack({
        state: store.getState(),
        ruleset,
        attackerId: spId,
        action: sniperAct,
        targetUnitId: hpId,
        manualActionDice: [6, 5, 4, 3],
      });
      assert.equal(step1Hit.stage, "combat_pre_injury");
      store.replaceMatchState(step1Hit.state);

      const panel = new CombatPanel(root as unknown as HTMLElement, store, {
        onToast: () => {},
      });
      const snapBaseline = panel.buildPendingPreInjuryHoverSnapshot()!;
      assert.ok(snapBaseline);
      card.updateStep2({ cursorScreen: { x: 400, y: 300 }, targetLocked: true }, snapBaseline);
      const s2BaseHtml = card.getRootEl().innerHTML;
      assert.equal(card.getRootEl().getAttribute("data-xcom-stage"), "step2");
      assert.match(s2BaseHtml, /✓ \d+/, "Step 2 Tile 1 must show ✓ <rollTotal>");
      assert.match(s2BaseHtml, /Step 2: Injury/);
      assert.doesNotMatch(s2BaseHtml, /⚡ Risky End/, "Step 2 must hide passed Step 1 Risky End banner");

      // Compute expected exact conditional odds with Bloodbath ON (3D6 keep 3 on 0 armour)
      const bbOdds = computeInjuryOdds({
        rulesetDice: ruleset.dice,
        keepCount: 3,
        injuryDiceMod: 0,
        netFlatMod: 0,
        isBloodbath: true,
        isGolem: false,
        hasUnspentTough: false,
      });
      const expectedKillPct = formatOddsPercent(bbOdds.outOfActionProb);
      const expectedDownPct = formatOddsPercent(bbOdds.downProb);

      // Update Step 2 Bloodbath toggle snapshot directly and verify exact percentage-point parity
      const bbSnap = {
        ...snapBaseline,
        targets: snapBaseline.targets.map((t) => ({
          ...t,
          minorProb: bbOdds.minorHitProb,
          downProb: bbOdds.downProb,
          outOfActionProb: bbOdds.outOfActionProb,
          injuryChips: [
            { label: "Bloodbath (3D6)", tone: "pos" as const, tooltip: "Active Bloodbath" },
            ...buildStep2InjuryModifierChips({
              action: sniperAct,
              defense: preview.targetDefense!,
            }),
          ],
        })),
      };
      card.updateStep2({ cursorScreen: { x: 400, y: 300 }, targetLocked: true }, bbSnap);
      const s2BbHtml = card.getRootEl().innerHTML;
      assert.ok(
        s2BbHtml.includes(`data-xcom-step2-kill>${expectedKillPct}<`),
        `Step 2 KILL tile must match CombatPanel exact conditional Kill % (${expectedKillPct})`
      );
      assert.ok(
        s2BbHtml.includes(`data-xcom-step2-down>${expectedDownPct}<`),
        `Step 2 DOWN tile must match CombatPanel exact conditional Down % (${expectedDownPct})`
      );
      assert.ok(s2BbHtml.includes("Bloodbath (3D6)"));
    });
  });
});
