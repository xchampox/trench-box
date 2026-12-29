import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  CanvasAnimationController,
  DEFAULT_ANIMATION_DURATIONS_MS,
  DEFAULT_DECAL_DURATIONS_MS,
} from "../src/engine/canvas/canvasAnimations";
import {
  computeScaledFxOuterRadiusPx,
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
} from "../src/engine/canvas/drawAnimations";
import { shouldSuppressActiveBotHumanOverlays } from "../src/engine/canvas/canvasTypes";
import type { CanvasRenderContext } from "../src/engine/canvas/canvasTypes";
import { EngineStore } from "../src/engine/state";
import type { CombatLogEntry, MatchState, UnitProfile, UnitState } from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import { applyMatchAction } from "../src/rulesets/v1_0/matchActions";
import {
  classifyPacketBotBeatKind,
  formatBotActivationStepLabel,
  SparringBeatScheduler,
} from "../src/rulesets/v1_0/sparringController";
import { chooseNextMatchAction } from "../src/rulesets/v1_0/tacticalAi";
import { getScenarioDescriptor } from "../src/rulesets/v1_0/scenarios/index";
import {
  createFxSpeedController,
  getBotBeatDelayMsForMode,
  type BotBeatKind,
} from "../src/ui/fxSpeed";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";

function makeProfile(
  overrides: Partial<UnitProfile> & { id: string; code: string; name: string; side: "south" | "north" }
): UnitProfile {
  return {
    unitType: "trooper",
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    rangedDice: 0,
    meleeDice: 0,
    armour: 0,
    keywords: [],
    auras: [],
    loadout: {
      equipment: [],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...overrides,
  };
}

function makeUnitState(
  overrides: Partial<UnitState> & { x: number; y: number }
): UnitState {
  return {
    z: 0,
    rot: 0,
    markers: { blood: 0, infection: 0, sin: 0, blessing: 0 },
    flags: [],
    ...overrides,
  };
}

function makeSyntheticState(): MatchState {
  const s1 = makeProfile({
    id: "s1",
    code: "S1",
    name: "Shocktrooper",
    side: "south",
    base: { kind: "round", mm: 25 },
    loadout: {
      equipment: [{ id: "eq_boltactionrifle", name: "Bolt-Action Rifle" }],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
  });
  const s2 = makeProfile({
    id: "s2",
    code: "S2",
    name: "Medic",
    side: "south",
    base: { kind: "round", mm: 32 },
  });
  const n1 = makeProfile({
    id: "n1",
    code: "AP",
    name: "Arch-Praetor",
    side: "north",
    modelId: "md_praetor",
    base: { kind: "round", mm: 50 },
    silhouetteHeight: 2.36,
    move: 8,
    fly: true,
    rangedDice: 3,
    meleeDice: 3,
    armour: -3,
    keywords: ["DEMONIC", "ELITE", "FEAR", "FLY", "LEADER", "STRONG", "TOUGH"],
    loadout: {
      equipment: [
        { id: "eq_serpentassaultgun", name: "Serpent Assault Gun" },
        { id: "eq_malebranche_sword", name: "Malebranche Sword" },
      ],
      abilities: [],
      upgrades: [{ id: "up_goetic_lightofsamael", name: "Light of Samael" }],
      advancements: [],
      injuries: [],
      keywords: [],
    },
  });
  const n2 = makeProfile({
    id: "n2",
    code: "YF",
    name: "Yoke Fiend",
    side: "north",
    base: { kind: "round", mm: 32 },
  });

  return {
    schemaVersion: 1,
    rulesetId: "trench_crusade_v1_0",
    turn: 1,
    maxTurns: 4,
    activeSide: "north",
    board: { width: 36, height: 36 },
    vp: { south: 0, north: 0 },
    deedsVp: { south: 0, north: 0 },
    sidePools: { south: {}, north: {} },
    deploymentZones: [
      { id: "dz_s", side: "south", label: "South DZ", points: [{ x: 0, y: 0 }, { x: 36, y: 0 }, { x: 36, y: 6 }, { x: 0, y: 6 }] },
      { id: "dz_n", side: "north", label: "North DZ", points: [{ x: 0, y: 30 }, { x: 36, y: 30 }, { x: 36, y: 36 }, { x: 0, y: 36 }] },
    ],
    terrain: [],
    scenarioMarkers: [],
    rosters: {
      south: { name: "New Antioch", profiles: [s1, s2] },
      north: { name: "Court of the Seven-Headed Serpent", profiles: [n1, n2] },
    },
    units: {
      s1: makeUnitState({ x: 14, y: 12, markers: { blood: 2, infection: 0, sin: 0, blessing: 0 } }),
      s2: makeUnitState({ x: 17, y: 12, markers: { blood: 0, infection: 0, sin: 0, blessing: 0 } }),
      n1: makeUnitState({ x: 14, y: 24, markers: { blood: 0, infection: 0, sin: 3, blessing: 0 } }),
      n2: makeUnitState({ x: 18, y: 24, markers: { blood: 0, infection: 0, sin: 2, blessing: 0 } }),
    },
    rollLog: [],
    combatLog: [],
    actionLog: [],
    note: "",
    matchConfig: {
      scenarioId: "claim_no_mans_land",
      seed: 777,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      controllers: { south: "human", north: "ai" },
    },
    scenarioState: {
      scenarioId: "claim_no_mans_land",
      phase: "activation",
      turnObjectiveScored: {},
      claimedDeeds: {},
      deedTracker: {
        killsBySide: { south: 0, north: 0 },
        meleeKillsBySide: { south: 0, north: 0 },
        rangedKillsBySide: { south: 0, north: 0 },
        downedBySide: { south: 0, north: 0 },
        bloodSpentBySide: { south: 0, north: 0 },
        riskySucceededBySide: { south: 0, north: 0 },
        turnKillsByUnit: {},
        killedByUnitIds: {},
      },
      sideFirstActivationTaken: { south: false, north: false },
    },
    activeActivation: {
      unitId: "n1",
      refereeOverride: false,
      downDecision: "none",
      stoodUpFromDown: false,
      movementSlot: null,
      moveAllowanceInches: 8,
      moveUsedInches: 0,
      chargeTargetIds: [],
      chargeBonusRoll: null,
      dashAttempted: false,
      dashPassed: false,
      dashFailedEndPending: false,
      dashAllowanceInches: 8,
      dashUsedInches: 0,
      activeDragMode: "move",
      shootUsed: false,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: false,
      spellsCastIds: [],
      taediumRiskyPending: false,
      appliedTriggers: [],
    },
  };
}

function makeMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  calls: { arc: Array<{ x: number; y: number; r: number }>; fillText: string[]; stroke: number };
} {
  const calls = {
    arc: [] as Array<{ x: number; y: number; r: number }>,
    fillText: [] as string[],
    stroke: 0,
  };
  const ctx = {
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arcTo() {},
    rect() {},
    clip() {},
    setLineDash() {},
    fill() {},
    stroke() {
      calls.stroke += 1;
    },
    arc(x: number, y: number, r: number) {
      calls.arc.push({ x, y, r });
    },
    ellipse(x: number, y: number, rx: number) {
      calls.arc.push({ x, y, r: rx });
    },
    measureText(text: string) {
      return { width: text.length * 7 };
    },
    fillText(text: string) {
      calls.fillText.push(String(text));
    },
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetY: 0,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

function makeRenderContext(state: MatchState, pxPerInch = 18): CanvasRenderContext {
  const store = new EngineStore(v1_0Ruleset);
  store.replaceMatchState(state);
  return {
    store,
    callbacks: {},
    cssWidth: 900,
    cssHeight: 700,
    pxPerInch,
    dragState: null,
    hovered: null,
    hoveredVertex: null,
    lastCursorWorld: null,
    worldToScreen(wx: number, wy: number) {
      return { x: wx * pxPerInch, y: (36 - wy) * pxPerInch };
    },
    screenToWorld(sx: number, sy: number) {
      return { x: sx / pxPerInch, y: 36 - sy / pxPerInch };
    },
  };
}

function makeCombatLog(
  overrides: Partial<CombatLogEntry> & { id: string }
): CombatLogEntry {
  return {
    timestamp: 1000,
    turn: 1,
    kind: "shoot",
    attackerId: "n1",
    attackerLabel: "[AP] Arch-Praetor",
    weaponOrSpellLabel: "Serpent Assault Gun",
    targetLabel: "[S1] Shocktrooper",
    rangeInches: 12,
    actionOutcome: "SUCCESS",
    targets: [
      {
        unitId: "s1",
        unitLabel: "[S1] Shocktrooper",
        outcome: "MINOR",
      },
    ],
    ...overrides,
  };
}

describe("Milestone M7F.3 — Tactical Flare Readability, Micro-Callouts, Spell Lances & Bot Polish", () => {
  it("1. unitRadiusInches scales 50mm vs 25mm outer splash radii beyond base rims, enforces zoom floor, and draws indoor-safe two-layer OoA in both ground_decal and over_unit_fx", () => {
    const r50Inches = 50 / 25.4 / 2; // ~0.984"
    const r25Inches = 25 / 25.4 / 2; // ~0.492"
    const pxPerInch = 22;

    const outer50 = computeScaledFxOuterRadiusPx(r50Inches, pxPerInch, 2.0, 22);
    const outer25 = computeScaledFxOuterRadiusPx(r25Inches, pxPerInch, 2.0, 22);
    assert.ok(outer50 > r50Inches * pxPerInch * 1.8, "50mm outer splash must exceed 1.8x base radius");
    assert.ok(outer50 > outer25, "50mm unit outer splash must be larger than 25mm unit outer splash");

    // Zoomed-out floor >= 22px
    const zoomedOutFloor = computeScaledFxOuterRadiusPx(r25Inches, 6, 2.0, 22);
    assert.ok(zoomedOutFloor >= 22, `Expected zoomed-out outer radius >= 22px, got ${zoomedOutFloor}`);

    // Saccade-safe durations check
    assert.ok(DEFAULT_ANIMATION_DURATIONS_MS.ground_slide >= 380 && DEFAULT_ANIMATION_DURATIONS_MS.ground_slide <= 460);
    assert.ok(DEFAULT_ANIMATION_DURATIONS_MS.blood_splatter >= 650 && DEFAULT_ANIMATION_DURATIONS_MS.blood_splatter <= 850);
    assert.ok(DEFAULT_DECAL_DURATIONS_MS.ooa_decal >= 1400 && DEFAULT_DECAL_DURATIONS_MS.ooa_decal <= 1800);

    // Two-layer indoor-safe OoA: draws floor stain in ground_decal AND skull+shockwave in over_unit_fx
    const state = makeSyntheticState();
    const rc = makeRenderContext(state, 20);
    const ctrl = new CanvasAnimationController({
      getDurationMultiplier: () => 1.0,
      now: () => 1000,
    });
    ctrl.enqueueAnimations(
      [
        {
          kind: "posture_presence",
          variant: "ooa_decal",
          worldPos: { x: 14, y: 12, z: 3 },
          unitRadiusInches: r50Inches,
          side: "south",
          unitCode: "S1",
        },
      ],
      1000
    );
    const snap = ctrl.getActiveAnimationsSnapshot(1200);
    assert.equal(snap.length, 1);
    assert.equal(snap[0].durationMs, 850);
    assert.equal(snap[0].decalDurationMs, 1650);

    const groundMock = makeMockCanvasContext();
    drawGroundDecalAnimations(rc, groundMock.ctx, snap, 1200);
    assert.ok(groundMock.calls.arc.length >= 3, "ground_decal must draw floor ash/blood stain");
    const maxGroundR = Math.max(...groundMock.calls.arc.map((a) => a.r));
    assert.ok(maxGroundR >= r50Inches * 20 * 1.2, "ground_decal stain must extend past 50mm base rim");

    const overMock = makeMockCanvasContext();
    drawOverUnitFxAnimations(rc, overMock.ctx, snap, 1200);
    assert.ok(overMock.calls.fillText.includes("☠"), "over_unit_fx must render indoor-safe ☠ skull above 2nd-story roofs");
    assert.ok(overMock.calls.stroke >= 2, "over_unit_fx must render shockwave & obsidian-haloed cross-slash");

    // At 1200ms after start (past 850ms over_unit_fx burst, within 1650ms floor decal), floor stain still renders while over_unit_fx stops
    const lateOver = makeMockCanvasContext();
    drawOverUnitFxAnimations(rc, lateOver.ctx, snap, 2100);
    assert.equal(lateOver.calls.fillText.length, 0);
    const lateGround = makeMockCanvasContext();
    drawGroundDecalAnimations(rc, lateGround.ctx, snap, 2100);
    assert.ok(lateGround.calls.arc.length >= 2);
  });

  it("2. getVisualUnitPose exposes hitFlashAlpha on hit, stronger recoil/jab offsets, and badgePopScaleByKind.blood > 1.5 when Blood changes [2] -> [4]", () => {
    const prev = makeSyntheticState();
    const next = structuredClone(prev);
    next.units.s1.markers.blood = 4; // [2] -> [4]
    next.combatLog = [
      makeCombatLog({
        id: "c_hit_blood",
        kind: "fight",
        weaponOrSpellLabel: "Malebranche Sword",
        actionOutcome: "SUCCESS",
        targets: [{ unitId: "s1", unitLabel: "[S1] Shocktrooper", outcome: "MINOR" }],
      }),
    ];

    const specs = translateMatchStateTransitionToFx({
      prev,
      next,
      ruleset: v1_0Ruleset,
    });
    const ctrl = new CanvasAnimationController({
      getDurationMultiplier: () => 1.0,
      now: () => 1000,
    });
    ctrl.enqueueAnimations(specs, 1000);

    // At 1140ms (after 60ms melee arrival -> 80ms into impact burst):
    const poseTarget = ctrl.getVisualUnitPose("s1", { x: 14, y: 12, z: 0 }, 1140);
    assert.ok(
      (poseTarget.hitFlashAlpha ?? 0) > 0.3,
      `Expected hitFlashAlpha > 0.3 on hit target, got ${poseTarget.hitFlashAlpha}`
    );
    assert.equal(poseTarget.hitFlashTone, "blood");
    assert.ok(
      (poseTarget.badgePopScaleByKind?.blood ?? 1) > 1.5,
      `Expected badgePopScaleByKind.blood > 1.5 on [2]->[4] Blood change, got ${poseTarget.badgePopScaleByKind?.blood}`
    );
    // Directional recoil knock away from attacker (n1 at y=24 -> s1 at y=12, world -Y = screen +Y)
    assert.ok(
      poseTarget.offsetPxY > 4,
      `Expected directional recoil knock away from attacker (+screen Y), got ${poseTarget.offsetPxY}`
    );

    // Attacker melee jab should be >= 10px at peak (~1100ms)
    const poseAttacker = ctrl.getVisualUnitPose("n1", { x: 14, y: 24, z: 0 }, 1110);
    assert.ok(
      Math.hypot(poseAttacker.offsetPxX, poseAttacker.offsetPxY) >= 8,
      `Expected punchy attacker melee jab, got (${poseAttacker.offsetPxX}, ${poseAttacker.offsetPxY})`
    );

    // Marker decrease ([4] -> [1]) also emits marker_badge_pop and pulses > 1.5x
    const prevSpend = structuredClone(next);
    const nextSpend = structuredClone(next);
    nextSpend.units.s1.markers.blood = 1;
    const spendSpecs = translateMatchStateTransitionToFx({
      prev: prevSpend,
      next: nextSpend,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      spendSpecs.some((s) => s.kind === "marker_badge_pop" && s.unitId === "s1" && s.markerKind === "blood"),
      "Expected marker_badge_pop on marker decrease [4] -> [1]"
    );
  });

  it("3. floating_callout emits expected labels (+2 🩸, ⚔ CRIT, 🛡 ARMOUR, 💔 TOUGH!, ☠ OOA), aligns to deliveryArrivalMs, and caps per-unit stacking at <= 3", () => {
    // 3a. Multi-event stack cap (OoA + TOUGH + CRIT + Bloodbath + Blood -> capped at 3 prioritized callouts!)
    const prev = makeSyntheticState();
    const next = structuredClone(prev);
    next.units.s1.flags.push("tough_spent", "ooa");
    next.units.s1.markers.blood = 4;
    next.combatLog = [
      makeCombatLog({
        id: "c_stack",
        kind: "shoot",
        weaponOrSpellLabel: "Serpent Assault Gun",
        actionOutcome: "CRITICAL",
        targets: [
          {
            unitId: "s1",
            unitLabel: "[S1] Shocktrooper",
            outcome: "OUT_OF_ACTION",
            usedBloodbath: true,
          },
        ],
      }),
    ];
    const specs = translateMatchStateTransitionToFx({
      prev,
      next,
      ruleset: v1_0Ruleset,
    });
    const callouts = specs.filter(
      (s): s is Extract<typeof s, { kind: "floating_callout" }> =>
        s.kind === "floating_callout"
    );
    assert.equal(callouts.length, 3, `Expected max 3 stacked callouts per unit, got ${callouts.length}`);
    assert.deepEqual(
      callouts.map((c) => c.label),
      ["☠ OOA", "💔 TOUGH!", "🩸 BLOODBATH"]
    );
    assert.deepEqual(
      callouts.map((c) => c.stackIndex),
      [0, 1, 2]
    );
    // Aligned to ballistic deliveryArrivalMs (automatic_burst -> 125ms)
    for (const c of callouts) {
      assert.equal(c.delayMs, 125);
    }

    // 3b. Armour deflect + CRIT + Blood gain callouts
    const prevArmour = makeSyntheticState();
    const nextArmour = structuredClone(prevArmour);
    nextArmour.combatLog = [
      makeCombatLog({
        id: "c_armour",
        kind: "shoot",
        weaponOrSpellLabel: "Bolt-Action Rifle",
        attackerId: "s1",
        targetLabel: "[AP] Arch-Praetor",
        actionOutcome: "CRITICAL",
        targets: [{ unitId: "n1", unitLabel: "[AP] Arch-Praetor", outcome: "NO_EFFECT" }],
      }),
    ];
    const armourSpecs = translateMatchStateTransitionToFx({
      prev: prevArmour,
      next: nextArmour,
      ruleset: v1_0Ruleset,
    });
    const armourCallouts = armourSpecs.filter(
      (s): s is Extract<typeof s, { kind: "floating_callout" }> =>
        s.kind === "floating_callout"
    );
    assert.deepEqual(
      armourCallouts.map((c) => c.label),
      ["⚔ CRIT", "🛡 ARMOUR"]
    );
    assert.equal(armourCallouts[0].delayMs, 95);

    // 3c. Blood gain (+2 🩸) renders cleanly in over_unit_fx
    const prevBlood = makeSyntheticState();
    const nextBlood = structuredClone(prevBlood);
    nextBlood.units.s1.markers.blood = 4;
    const bloodSpecs = translateMatchStateTransitionToFx({
      prev: prevBlood,
      next: nextBlood,
      ruleset: v1_0Ruleset,
    });
    const bloodCallout = bloodSpecs.find(
      (s): s is Extract<typeof s, { kind: "floating_callout" }> =>
        s.kind === "floating_callout"
    );
    assert.ok(bloodCallout);
    assert.equal(bloodCallout.label, "+2 🩸");

    const ctrl = new CanvasAnimationController({
      getDurationMultiplier: () => 1.0,
      now: () => 1000,
    });
    ctrl.enqueueAnimations([bloodCallout], 1000);
    const rc = makeRenderContext(nextBlood, 20);
    const mock = makeMockCanvasContext();
    drawOverUnitFxAnimations(rc, mock.ctx, ctrl.getActiveAnimationsSnapshot(1200), 1200);
    assert.ok(mock.calls.fillText.includes("+2 🩸"));
  });

  it("4. Non-BLAST targeted occult_cast (Light of Samael) emits caster-to-target lance ray and delays target ooa_decal & callout until bolt arrival", () => {
    const prev = makeSyntheticState();
    const next = structuredClone(prev);
    next.units.n1.markers.sin = 2; // caster spent 1 Sin
    next.units.s1.flags.push("ooa");
    next.combatLog = [
      makeCombatLog({
        id: "c_samael",
        kind: "spell",
        attackerId: "n1",
        weaponOrSpellLabel: "Light of Samael",
        targetLabel: "[S1] Shocktrooper",
        actionOutcome: "NO_ROLL",
        targets: [
          {
            unitId: "s1",
            unitLabel: "[S1] Shocktrooper",
            outcome: "OUT_OF_ACTION",
            injuryTotal: 10,
          },
        ],
      }),
    ];

    const specs = translateMatchStateTransitionToFx({
      prev,
      next,
      ruleset: v1_0Ruleset,
    });
    const occult = specs.find(
      (s): s is Extract<typeof s, { kind: "occult_cast" }> =>
        s.kind === "occult_cast"
    );
    assert.ok(occult, "Expected occult_cast for Light of Samael");
    assert.equal(occult.suppressOutboundHex, false);
    assert.equal(occult.targetPositions?.length, 1);
    assert.deepEqual(occult.targetPositions?.[0], { x: 14, y: 12, z: 0 });

    const ooa = specs.find(
      (s): s is Extract<typeof s, { kind: "posture_presence"; variant: "ooa_decal" }> =>
        s.kind === "posture_presence" && s.variant === "ooa_decal"
    );
    assert.ok(ooa && (ooa.delayMs ?? 0) >= 240, `Expected ooa_decal delayed >= 240ms until lance arrival, got ${ooa?.delayMs}`);

    const ooaCallout = specs.find(
      (s): s is Extract<typeof s, { kind: "floating_callout" }> =>
        s.kind === "floating_callout" && s.tone === "ooa"
    );
    assert.ok(ooaCallout && ooaCallout.delayMs === ooa.delayMs);

    // Smoke-render the lance & arrival flare cleanly at mid-flight and post-arrival
    const ctrl = new CanvasAnimationController({ getDurationMultiplier: () => 1.0, now: () => 0 });
    ctrl.enqueueAnimations([occult], 0);
    const rc = makeRenderContext(next, 18);
    const midMock = makeMockCanvasContext();
    drawOverUnitFxAnimations(rc, midMock.ctx, ctrl.getActiveAnimationsSnapshot(180), 180);
    assert.ok(midMock.calls.stroke >= 3);
    const hitMock = makeMockCanvasContext();
    drawOverUnitFxAnimations(rc, hitMock.ctx, ctrl.getActiveAnimationsSnapshot(320), 320);
    assert.ok(hitMock.calls.stroke >= 6);
  });

  it("5. Action-weighted getBotBeatDelayMs scales 1x/2x/0ms by beatKind, SparringBeatScheduler classifies packets, and Bot activations suppress human movement contours unless refereeOverride or hover", () => {
    const kinds: BotBeatKind[] = ["activate_or_phase", "move", "combat_or_action"];
    assert.deepEqual(
      kinds.map((k) => getBotBeatDelayMsForMode("1x", k)),
      [440, 740, 960]
    );
    assert.deepEqual(
      kinds.map((k) => getBotBeatDelayMsForMode("2x", k)),
      [220, 370, 480]
    );
    assert.deepEqual(
      kinds.map((k) => getBotBeatDelayMsForMode("instant", k)),
      [0, 0, 0]
    );

    const browserCtrl = createFxSpeedController({
      storage: null,
      hasWindow: true,
      hasRequestAnimationFrame: true,
      userAgent: "Mozilla/5.0 Chrome/126.0",
      prefersReducedMotion: false,
    });
    assert.equal(browserCtrl.getBotBeatDelayMs("activate_or_phase"), 440);
    assert.equal(browserCtrl.getBotBeatDelayMs("move"), 740);
    assert.equal(browserCtrl.getBotBeatDelayMs("combat_or_action"), 960);

    // Packet classification
    assert.equal(classifyPacketBotBeatKind({ type: "start_activation" }), "activate_or_phase");
    assert.equal(classifyPacketBotBeatKind({ type: "move_unit" }), "move");
    assert.equal(classifyPacketBotBeatKind({ type: "declare_attack" }), "combat_or_action");

    // SparringBeatScheduler forwards beatKind into getDelayMs
    const seenDelays: number[] = [];
    const sched = new SparringBeatScheduler({
      getDelayMs: (kind) => browserCtrl.getBotBeatDelayMs(kind),
      setTimer: (_fn, ms) => {
        seenDelays.push(ms);
        return seenDelays.length;
      },
      clearTimer: () => {},
    });
    sched.scheduleBeat(() => {}, browserCtrl.getBotBeatDelayMs("combat_or_action"));
    assert.deepEqual(seenDelays, [960]);
    sched.cancelPendingBeats();

    // Bot-turn contour & climb badge suppression guard
    const botState = makeSyntheticState();
    assert.equal(shouldSuppressActiveBotHumanOverlays(botState, false, null), true);
    assert.equal(shouldSuppressActiveBotHumanOverlays(botState, true, null), false);
    assert.equal(shouldSuppressActiveBotHumanOverlays(botState, false, "s1"), false);

    // Human-controlled active unit never suppresses contours
    const humanState = makeSyntheticState();
    humanState.activeActivation!.unitId = "s1";
    assert.equal(shouldSuppressActiveBotHumanOverlays(humanState, false, null), false);
  });

  it("6. Auto-hit spell Bot summary formats Light of Samael fatal injury without 'Miss', and Sparring Bot fires both AUTOMATIC 2 Serpent Assault Gun shots before moving", () => {
    // 6a. Auto-hit spell summary (Light of Samael -> direct Injury Roll 10 (+2D) -> OUT_OF_ACTION)
    const beforeSpell = makeSyntheticState();
    const afterSpell = structuredClone(beforeSpell);
    afterSpell.units.s1.flags.push("ooa");
    afterSpell.rollLog = [
      {
        id: "r_inj_samael",
        timestamp: 2000,
        turn: 1,
        mode: "injury",
        actorLabel: "[AP] Arch-Praetor • Light of Samael → [S1] Shocktrooper",
        diceMod: 2,
        flatMod: 0,
        allDice: [6, 4, 2, 1],
        keptDice: [6, 4],
        total: 10,
        outcome: "OUT_OF_ACTION",
      },
    ];
    afterSpell.combatLog = [
      makeCombatLog({
        id: "c_samael_bot",
        kind: "spell",
        attackerId: "n1",
        weaponOrSpellLabel: "Light of Samael",
        targetLabel: "[S1] Shocktrooper",
        actionOutcome: "NO_ROLL",
        targets: [
          {
            unitId: "s1",
            unitLabel: "[S1] Shocktrooper",
            outcome: "OUT_OF_ACTION",
            injuryTotal: 10,
          },
        ],
      }),
    ];

    const stepLabel = formatBotActivationStepLabel(
      beforeSpell,
      afterSpell,
      v1_0Ruleset,
      {
        type: "declare_attack",
        side: "north",
        unitId: "n1",
        actionKey: "spell:up_goetic_lightofsamael",
        targetUnitId: "s1",
      },
      "[AP] cast Light of Samael"
    );
    assert.ok(stepLabel, "Expected non-null Bot step label for Light of Samael");
    assert.ok(
      !/miss/i.test(stepLabel),
      `Auto-hit Light of Samael summary must NEVER contain 'Miss', got: "${stepLabel}"`
    );
    assert.ok(
      stepLabel.includes("☠ OoA") && stepLabel.includes("10 (+2D)"),
      `Expected fatal injury summary with ☠ OoA 10 (+2D), got: "${stepLabel}"`
    );

    // 6b. Sparring Bot fires BOTH AUTOMATIC 2 shots of Serpent Assault Gun before moving/flying away!
    const botState = makeSyntheticState();
    // Give both South units 0 Sin/Blessing so Bot vs Human Step 1 auto-drains cleanly, and zero Sin on North so Arch-Praetor shoots Serpent Assault Gun instead of casting spells
    botState.units.n1.markers.sin = 0;
    botState.units.n2.markers.sin = 0;
    botState.units.s1.markers.blood = 0;
    botState.units.s2.markers.blood = 0;
    // Place s1 and s2 within 3" of each other (well inside AUTOMATIC 6" spread)
    botState.units.s1.x = 14;
    botState.units.s1.y = 14;
    botState.units.s2.x = 16.5;
    botState.units.s2.y = 14;

    const descriptor = getScenarioDescriptor("claim_no_mans_land");

    const dec1 = chooseNextMatchAction(botState, "north", {
      ruleset: v1_0Ruleset,
      descriptor,
    });
    assert.equal(dec1.packet.type, "declare_attack");
    assert.ok(
      dec1.packet.actionKey.includes("eq_serpentassaultgun"),
      `Expected Bot 1st action to fire Serpent Assault Gun, got ${dec1.packet.actionKey}`
    );

    const res1 = applyMatchAction(botState, dec1.packet, v1_0Ruleset, descriptor);
    assert.equal(res1.ok, true);
    if (!res1.ok) return;

    // Immediately after Shot 1, Bot MUST choose Shot 2 with Serpent Assault Gun BEFORE moving/flying away!
    const dec2 = chooseNextMatchAction(res1.state, "north", {
      ruleset: v1_0Ruleset,
      descriptor,
    });
    assert.equal(
      dec2.packet.type,
      "declare_attack",
      `Expected Bot to fire 2nd AUTOMATIC 2 shot before moving, got ${dec2.packet.type} (${dec2.reason})`
    );
    assert.ok(
      dec2.packet.actionKey.includes("eq_serpentassaultgun"),
      `Expected 2nd shot to use Serpent Assault Gun, got ${dec2.packet.actionKey}`
    );

    const res2 = applyMatchAction(res1.state, dec2.packet, v1_0Ruleset, descriptor);
    assert.equal(res2.ok, true);
    if (!res2.ok) return;

    const gunLogs = (res2.state.combatLog ?? []).filter((c) =>
      c.weaponOrSpellLabel.toLowerCase().includes("serpent assault gun")
    );
    assert.equal(
      gunLogs.length,
      2,
      `Expected 2 Serpent Assault Gun CombatLogEntry shots fired, got ${gunLogs.length}`
    );
    const shotIndices = gunLogs
      .map((c) => c.subAttackIndex)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    assert.deepEqual(shotIndices, [1, 2]);
  });

  it("7. Static guard: 0 catalog/faction/spell/scenario IDs in src/engine/**, 0 circular imports across src/**, 0 'AI' user-facing strings in M7F.3 files", () => {
    const repoRoot = path.resolve(process.cwd());
    const collectTsFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTsFiles(full));
        else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };

    // 7a. Zero catalog/faction/spell/scenario IDs in src/engine/**
    const engineFiles = collectTsFiles(path.join(repoRoot, "src", "engine"));
    const forbiddenEngineRe =
      /\b(fc_|md_|eq_serpent|up_goetic|up_lefthand|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|the_high_ground|great_war|light_of_samael|lightofsamael|burning_inferno|serpent_assault)\b/i;
    for (const file of engineFiles) {
      const txt = fs.readFileSync(file, "utf8");
      const m = txt.match(forbiddenEngineRe);
      assert.equal(
        m,
        null,
        `Forbidden ruleset/catalog/scenario token "${m?.[0]}" found in ${path.relative(repoRoot, file)}`
      );
    }

    // 7b. Zero circular runtime imports across src/** (using O(1) fileSet lookup)
    const srcDir = path.join(repoRoot, "src");
    const rulesetBarrelPath = path.join(srcDir, "rulesets", "v1_0", "index.ts");
    const srcFiles = collectTsFiles(srcDir).filter((f) => f !== rulesetBarrelPath);
    const fileSet = new Set(srcFiles);
    const adj = new Map<string, string[]>();
    const runtimeImportRe =
      /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[\s\S]*?\bfrom\s+["'](\.[^"']+)["']/g;
    for (const file of srcFiles) {
      const txt = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = runtimeImportRe.exec(txt)) !== null) {
        const rel = m[1];
        const base = path.resolve(path.dirname(file), rel);
        const resolved =
          (fileSet.has(`${base}.ts`) && `${base}.ts`) ||
          (fileSet.has(path.join(base, "index.ts")) && path.join(base, "index.ts")) ||
          (fileSet.has(base) && base) ||
          null;
        if (resolved) {
          deps.push(resolved);
        }
      }
      adj.set(file, deps);
    }

    const color = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    const stack: string[] = [];
    let foundCycle: string[] | null = null;
    const dfs = (u: string): void => {
      if (foundCycle) return;
      color.set(u, 1);
      stack.push(u);
      for (const v of adj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(v);
          foundCycle = stack.slice(idx).concat(v).map((p) => path.relative(repoRoot, p));
          return;
        }
        if (c === 0) dfs(v);
      }
      stack.pop();
      color.set(u, 2);
    };
    for (const f of srcFiles) {
      if ((color.get(f) ?? 0) === 0) dfs(f);
    }
    assert.equal(
      foundCycle,
      null,
      `Circular import detected: ${foundCycle?.join(" -> ")}`
    );

    // 7c. Zero "AI" user-facing labels in our modified UI/canvas FX modules
    for (const relPath of [
      "src/ui/fxSpeed.ts",
      "src/engine/canvas/canvasAnimations.ts",
      "src/engine/canvas/drawAnimations.ts",
    ]) {
      const txt = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
      assert.equal(
        /["'`][^"'`]*\bAI\b[^"'`]*["'`]/.test(txt),
        false,
        `Found user-facing "AI" string in ${relPath}`
      );
    }
  });
});
