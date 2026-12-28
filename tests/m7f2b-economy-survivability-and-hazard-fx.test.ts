import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CanvasAnimationController,
  drawGroundDecalAnimations,
  drawOverUnitFxAnimations,
  GRIMDARK_FX_THEME,
  type ActiveCanvasAnimation,
  type CanvasRenderContext,
} from "../src/engine/canvas";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  CombatLogEntry,
  MatchState,
  RollLogEntry,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  extractUnitCombatActions,
  resolveMultiStepCombatPreInjury,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  CombatStep1FxNonceTracker,
  translateMatchStateTransitionToFx,
} from "../src/ui/tacticalFxTranslator";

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

function extractRelativeImportTargets(
  filePath: string,
  fileSet: ReadonlySet<string>
): string[] {
  const src = fs.readFileSync(filePath, "utf8");
  const targets: string[] = [];
  const re =
    /\b(?:import|export)\s+(?!type\b)(?:[^"';]+?\s+from\s+)?["'](\.[^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const raw = m[1];
    const baseDir = path.dirname(filePath);
    const direct = path.resolve(
      baseDir,
      raw.endsWith(".ts") ? raw : `${raw}.ts`
    );
    if (fileSet.has(direct)) {
      targets.push(direct);
      continue;
    }
    const indexTs = path.resolve(baseDir, raw, "index.ts");
    if (fileSet.has(indexTs)) {
      targets.push(indexTs);
    }
  }
  return targets;
}

function makeProfile(
  overrides: Partial<UnitProfile> & { id: string; side: "south" | "north" }
): UnitProfile {
  const eqIds = overrides.equipment ?? [];
  const loadout = overrides.loadout ?? {
    equipment: eqIds.map((id) => ({
      id,
      name: v1_0Ruleset.catalog.equipment[id]?.name ?? id,
      count: 1,
    })),
    abilities: [],
    upgrades: [],
    advancements: [],
    injuries: [],
    keywords: [],
  };
  return {
    id: overrides.id,
    side: overrides.side,
    code: overrides.code ?? overrides.id.slice(0, 3).toUpperCase(),
    name: overrides.name ?? overrides.id,
    unitType: overrides.unitType ?? "trooper",
    base: overrides.base ?? { kind: "round", mm: 32 },
    silhouetteHeight: overrides.silhouetteHeight ?? 1.5,
    move: overrides.move ?? 6,
    fly: overrides.fly ?? false,
    auras: overrides.auras ?? [],
    keywords: overrides.keywords ?? [],
    stats: overrides.stats ?? {
      rangedDice: overrides.rangedDice ?? 0,
      meleeDice: overrides.meleeDice ?? 0,
      armour: overrides.armour ?? 0,
    },
    rangedDice: overrides.rangedDice ?? 0,
    meleeDice: overrides.meleeDice ?? 0,
    armour: overrides.armour ?? 0,
    loadout,
    ...overrides,
  };
}

function makeUnitState(overrides?: Partial<UnitState>): UnitState {
  return {
    x: overrides?.x ?? 10,
    y: overrides?.y ?? 10,
    z: overrides?.z ?? 0,
    rot: overrides?.rot ?? 0,
    markers: { ...(overrides?.markers ?? {}) },
    flags: [...(overrides?.flags ?? [])],
  };
}

function makeSyntheticState(): MatchState {
  const st = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  st.rosters.south.profiles = [
    makeProfile({
      id: "s1",
      side: "south",
      code: "S1",
      name: "South Rifleman",
      equipment: ["eq_boltactionrifle", "eq_trenchclub"],
    }),
    makeProfile({
      id: "s2",
      side: "south",
      code: "S2",
      name: "South Demon Ally",
      keywords: ["DEMONIC"],
    }),
  ];
  st.rosters.north.profiles = [
    makeProfile({
      id: "n1",
      side: "north",
      code: "N1",
      name: "North Guard",
      equipment: ["eq_boltactionrifle"],
      keywords: ["TOUGH"],
    }),
    makeProfile({
      id: "n2",
      side: "north",
      code: "N2",
      name: "North Fiend",
      keywords: ["DEMONIC"],
    }),
  ];
  st.units = {
    s1: makeUnitState({ x: 10, y: 10, z: 0 }),
    s2: makeUnitState({ x: 6, y: 10, z: 0, markers: { sin: 3 } }),
    n1: makeUnitState({ x: 18, y: 10, z: 0 }),
    n2: makeUnitState({ x: 20, y: 12, z: 0, markers: { sin: 2 } }),
  };
  return st;
}

function makeCombatLog(overrides: Partial<CombatLogEntry>): CombatLogEntry {
  return {
    id: overrides.id ?? "cbt_m7f2b_1",
    timestamp: 1000,
    turn: 1,
    kind: overrides.kind ?? "shoot",
    attackerId: overrides.attackerId ?? "s1",
    attackerLabel: overrides.attackerLabel ?? "[S1] South Rifleman",
    weaponOrSpellLabel: overrides.weaponOrSpellLabel ?? "Bolt Action Rifle",
    targetLabel: overrides.targetLabel ?? "[N1] North Guard",
    actionOutcome: overrides.actionOutcome ?? "SUCCESS",
    targets: overrides.targets ?? [
      {
        unitId: "n1",
        code: "N1",
        name: "North Guard",
        outcome: "MINOR_HIT",
        outcomeLabel: "Minor Hit",
        bloodPlaced: 1,
        notes: [],
      },
    ],
    ...overrides,
  };
}

function makeRollLog(overrides: Partial<RollLogEntry>): RollLogEntry {
  return {
    id: overrides.id ?? "roll_m7f2b_1",
    timestamp: 1000,
    turn: 1,
    mode: overrides.mode ?? "action",
    actorLabel: overrides.actorLabel ?? "[S1] South Rifleman",
    diceMod: overrides.diceMod ?? 0,
    armourMod: overrides.armourMod ?? 0,
    flatMod: overrides.flatMod ?? 0,
    allDice: overrides.allDice ?? [
      { value: 2, kept: true },
      { value: 3, kept: true },
    ],
    keptSum: overrides.keptSum ?? 5,
    total: overrides.total ?? 5,
    outcome: overrides.outcome ?? "FAIL",
    outcomeLabel: overrides.outcomeLabel ?? "Fail",
    ...overrides,
  };
}

function createRecordingCanvasHarness() {
  const fills: string[] = [];
  const strokes: string[] = [];
  let curFill = "";
  let curStroke = "";
  const noop = (): void => {};
  const ctx = {
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "butt",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    get fillStyle() {
      return curFill;
    },
    set fillStyle(v: string) {
      curFill = String(v);
      fills.push(curFill);
    },
    get strokeStyle() {
      return curStroke;
    },
    set strokeStyle(v: string) {
      curStroke = String(v);
      strokes.push(curStroke);
    },
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    fillText: noop,
  } as unknown as CanvasRenderingContext2D;

  const rc = {
    pxPerInch: 18,
    cssWidth: 800,
    cssHeight: 600,
    worldToScreen: (wx: number, wy: number) => ({
      x: 60 + wx * 18,
      y: 60 + (36 - wy) * 18,
    }),
    screenToWorld: (sx: number, sy: number) => ({
      x: (sx - 60) / 18,
      y: 36 - (sy - 60) / 18,
    }),
  } as unknown as CanvasRenderContext;

  return { ctx, rc, fills, strokes };
}

describe("Milestone M7F.2b — Marker Economies, Survivability/Backlash & Scenario Hazard Primitives (16–22)", () => {
  it("1. (16) Blood splatter vs Bloodbath burst, with delayMs === deliveryArrivalMs on fast-path attacks and delayMs === 0 after Step-1 nonce consumption", () => {
    // 1a. Fast-path rifle hit placing +1 Blood -> ballistic_tracer + delayed blood_fx splatter
    const prevHit = makeSyntheticState();
    const nextHit = structuredClone(prevHit);
    nextHit.units.n1.markers.blood = 1;
    nextHit.combatLog = [makeCombatLog({ id: "cbt_splat_1" })];
    const hitSpecs = translateMatchStateTransitionToFx({
      prev: prevHit,
      next: nextHit,
      ruleset: v1_0Ruleset,
    });
    const tracer = hitSpecs.find((s) => s.kind === "ballistic_tracer");
    const splatter = hitSpecs.find(
      (s) => s.kind === "blood_fx" && s.variant === "splatter"
    );
    assert.ok(tracer, "Expected ballistic_tracer on fast-path hit");
    assert.ok(splatter, "Expected blood_fx splatter on +1 Blood");
    assert.equal(splatter.delayMs, 95, "Expected fast-path splatter delayMs === single-tracer deliveryArrivalMs (95ms)");
    assert.equal(splatter.intensity, 1);

    // 1b. Bloodbath burst (`usedBloodbath: true`, spending 3 Blood markers) -> bloodbath burst, NO cleanse_motes!
    const prevBb = makeSyntheticState();
    prevBb.units.n1.markers.blood = 3;
    const nextBb = structuredClone(prevBb);
    nextBb.units.n1.markers.blood = 0;
    nextBb.units.n1.flags.push("ooa");
    nextBb.combatLog = [
      makeCombatLog({
        id: "cbt_bb_1",
        targets: [
          {
            unitId: "n1",
            code: "N1",
            name: "North Guard",
            outcome: "OUT_OF_ACTION",
            outcomeLabel: "Out of Action",
            bloodPlaced: 0,
            bloodSpent: 3,
            usedBloodbath: true,
            notes: ["Bloodbath: spent 3 Blood"],
          },
        ],
      }),
    ];
    const bbSpecs = translateMatchStateTransitionToFx({
      prev: prevBb,
      next: nextBb,
      ruleset: v1_0Ruleset,
    });
    const bbFx = bbSpecs.find(
      (s) => s.kind === "blood_fx" && s.variant === "bloodbath"
    );
    assert.ok(bbFx, "Expected blood_fx bloodbath burst when usedBloodbath is true");
    assert.equal(bbFx.delayMs, 95);
    assert.equal(bbFx.intensity, 3);
    assert.equal(
      bbSpecs.some(
        (s) => s.kind === "blessing_cleanse_fx" && s.variant === "cleanse_motes"
      ),
      false,
      "Bloodbath Blood spend must NEVER false-trigger cleanse_motes"
    );

    // 1c. Multi-step Step-1 pause -> Step-2 commit: delivery FX suppressed, blood_fx fires at delayMs === 0!
    const store = new EngineStore(v1_0Ruleset);
    const base = makeSyntheticState();
    base.units.n1.markers.blessing = 1; // forces Step-2 combat_pre_injury pause
    store.replaceMatchState(base, { commit: false });
    const tracker = new CombatStep1FxNonceTracker();

    const prevStep1 = structuredClone(store.getState());
    const rifleAction = extractUnitCombatActions(
      prevStep1,
      v1_0Ruleset,
      "s1",
      { ignoreActivationLocks: true }
    ).find((a) => a.sourceId === "eq_boltactionrifle");
    assert.ok(rifleAction);

    const step1 = startMultiStepCombatSubAttack({
      state: prevStep1,
      ruleset: v1_0Ruleset,
      attackerId: "s1",
      action: rifleAction,
      targetUnitId: "n1",
      manualActionDice: [5, 5],
    });
    assert.equal(step1.ok, true);
    assert.equal(step1.stage, "combat_pre_injury");
    store.commitExternalCombatResult(step1.state, {
      attackerId: "s1",
      actionMode: "shoot",
    });
    const afterStep1 = structuredClone(store.getState());
    const step1Specs = translateMatchStateTransitionToFx({
      prev: prevStep1,
      next: afterStep1,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    assert.equal(
      step1Specs.filter((s) => s.kind === "ballistic_tracer").length,
      1
    );

    // Step 2 commits Minor Hit (+1 Blood) via commitExternalCombatResult
    const step2 = resolveMultiStepCombatPreInjury({
      state: afterStep1,
      ruleset: v1_0Ruleset,
      manualInjuryDice: [3, 3],
    });
    assert.equal(step2.ok, true);
    assert.equal(step2.stage, "done");
    store.commitExternalCombatResult(step2.state, {
      attackerId: "s1",
      actionMode: "shoot",
      unitDeltas: step2.committedPlan?.unitDeltas ?? [],
      combatLogEntry: step2.committedLogEntry ?? null,
    });
    const afterStep2 = structuredClone(store.getState());
    const step2Specs = translateMatchStateTransitionToFx({
      prev: afterStep1,
      next: afterStep2,
      ruleset: v1_0Ruleset,
      combatFxTracker: tracker,
    });
    assert.equal(
      step2Specs.filter((s) => s.kind === "ballistic_tracer").length,
      0,
      "Expected 0 duplicate ballistic_tracer on Step-2 commit"
    );
    const postPauseSplatter = step2Specs.find(
      (s) => s.kind === "blood_fx" && s.variant === "splatter"
    );
    assert.ok(postPauseSplatter, "Expected blood_fx splatter on Step-2 commit");
    assert.equal(
      postPauseSplatter.delayMs ?? 0,
      0,
      "Expected post-pause target splatter to fire at delayMs === 0"
    );
  });

  it("2. (17) Activation-start +1 Infection (delayMs = 0) vs attack-inflicted +Infection (delayMs = deliveryArrivalMs)", () => {
    // 2a. Activation-start Infection spread
    const prevAct = makeSyntheticState();
    prevAct.units.n1.markers.infection = 1;
    const nextAct = structuredClone(prevAct);
    nextAct.units.n1.markers.infection = 2;
    const actSpecs = translateMatchStateTransitionToFx({
      prev: prevAct,
      next: nextAct,
      ruleset: v1_0Ruleset,
    });
    const actInf = actSpecs.find((s) => s.kind === "infection_fx");
    assert.ok(actInf, "Expected infection_fx on activation-start +1 Infection");
    assert.equal(actInf.delayMs ?? 0, 0);
    assert.equal(actInf.intensity, 1);

    // 2b. Fast-path attack-inflicted Infection (`Viscera` / `INFECTION MARKERS`)
    const prevAtk = makeSyntheticState();
    const nextAtk = structuredClone(prevAtk);
    nextAtk.units.n1.markers.infection = 2;
    nextAtk.combatLog = [
      makeCombatLog({
        id: "cbt_inf_1",
        weaponOrSpellLabel: "Infested Rifle",
        targets: [
          {
            unitId: "n1",
            code: "N1",
            name: "North Guard",
            outcome: "DOWN",
            outcomeLabel: "Down",
            bloodPlaced: 0,
            notes: ["INFECTION MARKERS: +2 Infection"],
          },
        ],
      }),
    ];
    const atkSpecs = translateMatchStateTransitionToFx({
      prev: prevAtk,
      next: nextAtk,
      ruleset: v1_0Ruleset,
    });
    const atkInf = atkSpecs.find((s) => s.kind === "infection_fx");
    assert.ok(atkInf, "Expected infection_fx on attack-inflicted Infection");
    assert.equal(atkInf.delayMs, 95);
    assert.equal(atkInf.intensity, 2);
  });

  it("3. (18) +Sin ember_gain vs Perversion of God's Laws perversion_snuff — Goetic sinDonors from occult_cast must NEVER false-trigger perversion_snuff", () => {
    // 3a. +Sin generation -> ember_gain
    const prevGain = makeSyntheticState();
    const nextGain = structuredClone(prevGain);
    nextGain.units.s2.markers.sin = 4;
    const gainSpecs = translateMatchStateTransitionToFx({
      prev: prevGain,
      next: nextGain,
      ruleset: v1_0Ruleset,
    });
    const ember = gainSpecs.find(
      (s) => s.kind === "sin_fx" && s.variant === "ember_gain"
    );
    assert.ok(ember, "Expected sin_fx ember_gain when Sin increases");
    assert.equal(ember.unitId, "s2");

    // 3b. Goetic spell cast using remote DEMONIC sinDonor `s2` (`sin: 3 -> 1`) -> occult_cast ONLY, 0 perversion_snuff!
    const prevCast = makeSyntheticState();
    prevCast.units.s1.markers.sin = 2;
    const nextCast = structuredClone(prevCast);
    nextCast.units.s2.markers.sin = 1; // remote donor spent 2 Sin
    nextCast.units.s1.markers.sin = 1; // caster spent 1 own Sin
    nextCast.combatLog = [
      makeCombatLog({
        id: "cbt_goetic_1",
        kind: "spell",
        weaponOrSpellLabel: "Burning Inferno (3 Sin)",
        targetLabel: "[N1] North Guard",
      }),
    ];
    const castSpecs = translateMatchStateTransitionToFx({
      prev: prevCast,
      next: nextCast,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      castSpecs.some((s) => s.kind === "occult_cast"),
      "Expected occult_cast on Goetic spell"
    );
    assert.equal(
      castSpecs.some(
        (s) => s.kind === "sin_fx" && s.variant === "perversion_snuff"
      ),
      false,
      "Goetic sinDonors & spell casters spending Sin must NEVER trigger perversion_snuff"
    );

    // 3c. Perversion of God's Laws strips Sin from DEMONIC victim `n2` -> perversion_snuff delayed to arrival!
    const prevPerv = makeSyntheticState();
    const nextPerv = structuredClone(prevPerv);
    nextPerv.units.n2.markers.sin = 1;
    nextPerv.combatLog = [
      makeCombatLog({
        id: "cbt_perv_1",
        targetLabel: "[N2] North Fiend",
        targets: [
          {
            unitId: "n2",
            code: "N2",
            name: "North Fiend",
            outcome: "MINOR_HIT",
            outcomeLabel: "Minor Hit",
            bloodPlaced: 0,
            sinStrippedByOpponent: 1,
            notes: ["Perversion of God's Laws: −1 Sin instead of +1 Blood"],
          },
        ],
      }),
    ];
    const pervSpecs = translateMatchStateTransitionToFx({
      prev: prevPerv,
      next: nextPerv,
      ruleset: v1_0Ruleset,
    });
    const snuff = pervSpecs.find(
      (s) => s.kind === "sin_fx" && s.variant === "perversion_snuff"
    );
    assert.ok(snuff, "Expected sin_fx perversion_snuff on DEMONIC victim");
    assert.equal(snuff.unitId, "n2");
    assert.equal(snuff.delayMs, 95);
  });

  it("4. (19) +Blessing blessing_glint and medic/absorb cleanse_motes — offensive Blood/Infection spends must NEVER false-trigger cleanse_motes", () => {
    // 4a. +Blessing -> blessing_glint
    const prevBless = makeSyntheticState();
    const nextBless = structuredClone(prevBless);
    nextBless.units.s1.markers.blessing = 2;
    const blessSpecs = translateMatchStateTransitionToFx({
      prev: prevBless,
      next: nextBless,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      blessSpecs.some(
        (s) =>
          s.kind === "blessing_cleanse_fx" &&
          s.variant === "blessing_glint" &&
          s.unitId === "s1"
      )
    );

    // 4b. Medic Treat ACTION removing -1 Blood -> cleanse_motes
    const prevTreat = makeSyntheticState();
    prevTreat.units.s1.markers.blood = 2;
    const nextTreat = structuredClone(prevTreat);
    nextTreat.units.s1.markers.blood = 1;
    nextTreat.actionLog = [
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s2",
        targetUnitId: "s1",
        actionId: "treat",
      },
    ];
    const treatSpecs = translateMatchStateTransitionToFx({
      prev: prevTreat,
      next: nextTreat,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      treatSpecs.some(
        (s) =>
          s.kind === "blessing_cleanse_fx" &&
          s.variant === "cleanse_motes" &&
          s.unitId === "s1"
      ),
      "Expected cleanse_motes on Treat ACTION"
    );

    // 4c. Offensive -Blood / -Infection spend for +1/-1 DICE or Command Bereaved -> 0 cleanse_motes!
    const prevSpend = makeSyntheticState();
    prevSpend.units.n1.markers.blood = 2;
    prevSpend.units.n1.markers.infection = 1;
    const nextSpend = structuredClone(prevSpend);
    nextSpend.units.n1.markers.blood = 1;
    nextSpend.units.n1.markers.infection = 0;
    nextSpend.combatLog = [
      makeCombatLog({
        id: "cbt_spend_1",
        targets: [
          {
            unitId: "n1",
            code: "N1",
            name: "North Guard",
            outcome: "NO_EFFECT",
            outcomeLabel: "No Effect",
            bloodPlaced: 0,
            bloodSpent: 2,
            notes: ["Spent 1 Blood & 1 Infection for +2 INJURY DICE"],
          },
        ],
      }),
    ];
    const spendSpecs = translateMatchStateTransitionToFx({
      prev: prevSpend,
      next: nextSpend,
      ruleset: v1_0Ruleset,
    });
    assert.equal(
      spendSpecs.some(
        (s) => s.kind === "blessing_cleanse_fx" && s.variant === "cleanse_motes"
      ),
      false,
      "Offensive Blood/Infection dice spend must NEVER trigger cleanse_motes"
    );

    // Command Bereaved spend -> 0 cleanse_motes!
    const prevCmd = makeSyntheticState();
    prevCmd.units.n1.markers.blood = 2;
    const nextCmd = structuredClone(prevCmd);
    nextCmd.units.n1.markers.blood = 1;
    nextCmd.actionLog = [
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s1",
        targetUnitId: "n1",
        actionId: "command_bereaved",
      },
    ];
    const cmdSpecs = translateMatchStateTransitionToFx({
      prev: prevCmd,
      next: nextCmd,
      ruleset: v1_0Ruleset,
    });
    assert.equal(
      cmdSpecs.some(
        (s) => s.kind === "blessing_cleanse_fx" && s.variant === "cleanse_motes"
      ),
      false,
      "Command Bereaved Blood spend must NEVER trigger cleanse_motes"
    );
  });

  it("5. (20) No Effect armour_deflect clang vs TOUGH shatter shield burst synced with down_shudder", () => {
    // 5a. NO_EFFECT Injury Roll -> armour_deflect delayed to deliveryArrivalMs
    const prevDef = makeSyntheticState();
    const nextDef = structuredClone(prevDef);
    nextDef.combatLog = [
      makeCombatLog({
        id: "cbt_deflect_1",
        targets: [
          {
            unitId: "n1",
            code: "N1",
            name: "North Guard",
            outcome: "NO_EFFECT",
            outcomeLabel: "No Effect",
            bloodPlaced: 0,
            notes: ["Armour -2"],
          },
        ],
      }),
    ];
    const defSpecs = translateMatchStateTransitionToFx({
      prev: prevDef,
      next: nextDef,
      ruleset: v1_0Ruleset,
    });
    const deflect = defSpecs.find(
      (s) => s.kind === "survivability_fx" && s.variant === "armour_deflect"
    );
    assert.ok(deflect, "Expected survivability_fx armour_deflect on NO_EFFECT");
    assert.equal(deflect.unitId, "n1");
    assert.equal(deflect.delayMs, 95);

    // 5b. TOUGH popped (`tough_spent` added + `down` added) -> tough_shatter synced with down_shudder, NO armour_deflect
    const prevTough = makeSyntheticState();
    const nextTough = structuredClone(prevTough);
    nextTough.units.n1.flags.push("tough_spent", "down");
    nextTough.combatLog = [
      makeCombatLog({
        id: "cbt_tough_1",
        targets: [
          {
            unitId: "n1",
            code: "N1",
            name: "North Guard",
            outcome: "DOWN",
            outcomeLabel: "Down (TOUGH!)",
            bloodPlaced: 0,
            notes: ["TOUGH: reduced OoA to Down"],
          },
        ],
      }),
    ];
    const toughSpecs = translateMatchStateTransitionToFx({
      prev: prevTough,
      next: nextTough,
      ruleset: v1_0Ruleset,
    });
    const shatter = toughSpecs.find(
      (s) => s.kind === "survivability_fx" && s.variant === "tough_shatter"
    );
    const shudder = toughSpecs.find(
      (s) => s.kind === "posture_presence" && s.variant === "down_shudder"
    );
    assert.ok(shatter, "Expected survivability_fx tough_shatter");
    assert.ok(shudder, "Expected paired down_shudder");
    assert.equal(shatter.delayMs, shudder.delayMs);
    assert.equal(
      toughSpecs.some(
        (s) => s.kind === "survivability_fx" && s.variant === "armour_deflect"
      ),
      false
    );
  });

  it("6. (21) FUMBLE / Risky-fail fumble_smoke, Kneel Before Me / FEAR iron_chain_pin, and thorns / sacrifice / siphon backlash_arc", () => {
    // 6a. Combat FUMBLE -> fumble_smoke on attacker (and normal non-Risky miss must NOT trigger fumble_smoke)
    const prevFum = makeSyntheticState();
    const nextFum = structuredClone(prevFum);
    nextFum.combatLog = [
      makeCombatLog({
        id: "cbt_fumble_1",
        actionOutcome: "FUMBLE",
        targets: [],
      }),
    ];
    const fumSpecs = translateMatchStateTransitionToFx({
      prev: prevFum,
      next: nextFum,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      fumSpecs.some(
        (s) =>
          s.kind === "setback_backlash_fx" &&
          s.variant === "fumble_smoke" &&
          s.unitId === "s1"
      ),
      "Expected fumble_smoke on FUMBLE"
    );

    const prevNormalMiss = makeSyntheticState();
    const nextNormalMiss = structuredClone(prevNormalMiss);
    nextNormalMiss.combatLog = [
      makeCombatLog({
        id: "cbt_miss_1",
        actionOutcome: "FAIL",
        wasRiskyRoll: false,
        targets: [],
      }),
    ];
    const missSpecs = translateMatchStateTransitionToFx({
      prev: prevNormalMiss,
      next: nextNormalMiss,
      ruleset: v1_0Ruleset,
    });
    assert.equal(
      missSpecs.some(
        (s) => s.kind === "setback_backlash_fx" && s.variant === "fumble_smoke"
      ),
      false,
      "Normal non-Risky miss must NOT trigger fumble_smoke"
    );

    // 6b. Risky Dash fail -> fumble_smoke
    const prevDash = makeSyntheticState();
    const nextDash = structuredClone(prevDash);
    nextDash.actionLog = [
      { type: "attempt_dash", side: "south", unitId: "s1" },
    ];
    nextDash.rollLog = [
      makeRollLog({
        id: "roll_dash_fail",
        actorLabel: "[S1] South Rifleman • Dash (RISKY)",
        outcome: "FAIL",
      }),
    ];
    const dashSpecs = translateMatchStateTransitionToFx({
      prev: prevDash,
      next: nextDash,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      dashSpecs.some(
        (s) =>
          s.kind === "setback_backlash_fx" &&
          s.variant === "fumble_smoke" &&
          s.unitId === "s1"
      ),
      "Expected fumble_smoke on Risky Dash fail"
    );

    // 6c. Kneel Before Me fail -> iron_chain_pin (NOT fumble_smoke)
    const prevKneel = makeSyntheticState();
    const nextKneel = structuredClone(prevKneel);
    nextKneel.units.s1.flags.push("down");
    nextKneel.rollLog = [
      makeRollLog({
        id: "roll_kneel_fail",
        actorLabel: "[S1] Kneel Before Me vs [N1]",
        outcome: "FAIL",
      }),
    ];
    const kneelSpecs = translateMatchStateTransitionToFx({
      prev: prevKneel,
      next: nextKneel,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      kneelSpecs.some(
        (s) =>
          s.kind === "setback_backlash_fx" &&
          s.variant === "iron_chain_pin" &&
          s.unitId === "s1"
      ),
      "Expected iron_chain_pin on Kneel Before Me fail"
    );
    assert.equal(
      kneelSpecs.some(
        (s) => s.kind === "setback_backlash_fx" && s.variant === "fumble_smoke"
      ),
      false
    );

    // 6d. Reactive thorns / contagion backlash (`Plague-Ridden Flesh` / `Infested Carcasses`) -> backlash_arc target -> attacker
    const prevThorns = makeSyntheticState();
    const nextThorns = structuredClone(prevThorns);
    nextThorns.units.s1.markers.infection = 1;
    nextThorns.units.n1.markers.blood = 1;
    nextThorns.combatLog = [
      makeCombatLog({
        id: "cbt_thorns_1",
        kind: "fight",
        weaponOrSpellLabel: "Trench Club",
        targets: [
          {
            unitId: "n1",
            code: "N1",
            name: "North Guard",
            outcome: "MINOR_HIT",
            outcomeLabel: "Minor Hit",
            bloodPlaced: 1,
            notes: ["Infested Carcasses: +1 Infection on attacker"],
          },
        ],
      }),
    ];
    const thornsSpecs = translateMatchStateTransitionToFx({
      prev: prevThorns,
      next: nextThorns,
      ruleset: v1_0Ruleset,
    });
    const thornsArc = thornsSpecs.find(
      (s) => s.kind === "setback_backlash_fx" && s.variant === "backlash_arc"
    );
    assert.ok(thornsArc, "Expected backlash_arc on reactive contagion backlash");
    assert.equal(thornsArc.tone, "blight");
    assert.deepEqual(thornsArc.from, { x: 18, y: 10, z: 0 });
    assert.deepEqual(thornsArc.to, { x: 10, y: 10, z: 0 });
    assert.equal(thornsArc.delayMs, 60);

    // 6e. Self-sacrifice (`Holy Diesel` Dash +1 Blood) -> tight self-burn halo (`from === to`)
    const prevSac = makeSyntheticState();
    const nextSac = structuredClone(prevSac);
    nextSac.units.s1.markers.blood = 1;
    nextSac.actionLog = [
      {
        type: "attempt_dash",
        side: "south",
        unitId: "s1",
        useHolyDieselBoost: true,
      },
    ];
    const sacSpecs = translateMatchStateTransitionToFx({
      prev: prevSac,
      next: nextSac,
      ruleset: v1_0Ruleset,
    });
    const sacArc = sacSpecs.find(
      (s) => s.kind === "setback_backlash_fx" && s.variant === "backlash_arc"
    );
    assert.ok(sacArc, "Expected self-burn backlash_arc on Holy Diesel +1 Blood");
    assert.deepEqual(sacArc.from, sacArc.to);
    assert.equal(sacArc.tone, "ember");
  });

  it("7. (22) Scenario flares + Trade handoff, Supply Cache splinter pop, Ichor Pit Volatile Reaction splash, and DANGEROUS TERRAIN sparks", () => {
    // 7a. Scenario Trade Samples -> scenario_flare with handoff arc
    const prevTrade = makeSyntheticState();
    const nextTrade = structuredClone(prevTrade);
    nextTrade.actionLog = [
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s1",
        targetUnitId: "s2",
        actionId: "scenario_trade_samples",
      },
    ];
    const tradeSpecs = translateMatchStateTransitionToFx({
      prev: prevTrade,
      next: nextTrade,
      ruleset: v1_0Ruleset,
    });
    const flare = tradeSpecs.find(
      (s) => s.kind === "scenario_hazard_fx" && s.variant === "scenario_flare"
    );
    assert.ok(flare, "Expected scenario_flare on Trade Samples");
    assert.deepEqual(flare.handoffFrom, { x: 10, y: 10, z: 0 });
    assert.deepEqual(flare.handoffTo, { x: 6, y: 10, z: 0 });

    // 7b. Destroyed Supply Cache -> standalone world-coord cache_splinter_pop synced with deliveryArrivalMs
    const prevCache = makeSyntheticState();
    prevCache.scenarioState = {
      phase: "activation",
      startingMoraleCount: { south: 2, north: 2 },
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
      scenarioMarkers: [
        {
          id: "supply_cache_1",
          x: 22,
          y: 14,
          z: 0,
          radiusInches: 0.7,
          label: "Supply Cache #1",
        },
      ],
    };
    const nextCache = structuredClone(prevCache);
    nextCache.scenarioState!.scenarioMarkers = [];
    nextCache.actionLog = [
      {
        type: "declare_attack",
        side: "south",
        unitId: "s1",
        targetScenarioMarkerId: "supply_cache_1",
      },
    ];
    nextCache.combatLog = [
      makeCombatLog({
        id: "cbt_cache_1",
        targetLabel: "Supply Cache #1",
        targets: [],
      }),
    ];
    const cacheSpecs = translateMatchStateTransitionToFx({
      prev: prevCache,
      next: nextCache,
      ruleset: v1_0Ruleset,
    });
    const pop = cacheSpecs.find(
      (s) =>
        s.kind === "scenario_hazard_fx" && s.variant === "cache_splinter_pop"
    );
    assert.ok(pop, "Expected standalone world-coord cache_splinter_pop");
    assert.deepEqual(pop.worldPos, { x: 22, y: 14, z: 0 });
    assert.equal(pop.delayMs, 95);

    // 7c. Scenario VIII Ichor Pit Volatile Reaction -> volatile_ichor_splash, NO false occult_cast!
    const prevVol = makeSyntheticState();
    const nextVol = structuredClone(prevVol);
    nextVol.units.s1.markers.blood = 1;
    nextVol.combatLog = [
      makeCombatLog({
        id: "cbt_volatile_1",
        kind: "spell",
        attackerId: "s1",
        attackerLabel: "🧪 Ichor Pit",
        weaponOrSpellLabel: "Volatile Reaction (Ichor Pit #1 — End of Activation)",
        targetLabel: "[S1] South Rifleman",
        actionOutcome: "NO_ROLL",
        targets: [
          {
            unitId: "s1",
            code: "S1",
            name: "South Rifleman",
            outcome: "MINOR_HIT",
            outcomeLabel: "Minor Hit",
            bloodPlaced: 1,
            notes: [],
          },
        ],
      }),
    ];
    const volSpecs = translateMatchStateTransitionToFx({
      prev: prevVol,
      next: nextVol,
      ruleset: v1_0Ruleset,
    });
    assert.ok(
      volSpecs.some(
        (s) =>
          s.kind === "scenario_hazard_fx" &&
          s.variant === "volatile_ichor_splash" &&
          s.unitId === "s1"
      ),
      "Expected volatile_ichor_splash on Ichor Pit Volatile Reaction"
    );
    assert.equal(
      volSpecs.some((s) => s.kind === "occult_cast"),
      false,
      "Volatile Reaction environmental injury must NOT emit occult_cast"
    );

    // 7d. DANGEROUS TERRAIN check -> dangerous_terrain_sparks
    const prevDanger = makeSyntheticState();
    const nextDanger = structuredClone(prevDanger);
    nextDanger.units.s1.markers.blood = 1;
    nextDanger.rollLog = [
      makeRollLog({
        id: "roll_danger_1",
        actorLabel: "[S1] South Rifleman • Dangerous (FIRE) (Burning Wire)",
        outcome: "FAIL",
      }),
    ];
    const dangerSpecs = translateMatchStateTransitionToFx({
      prev: prevDanger,
      next: nextDanger,
      ruleset: v1_0Ruleset,
    });
    const sparks = dangerSpecs.find(
      (s) =>
        s.kind === "scenario_hazard_fx" &&
        s.variant === "dangerous_terrain_sparks"
    );
    assert.ok(sparks, "Expected dangerous_terrain_sparks on DANGEROUS TERRAIN check");
    assert.equal(sparks.unitId, "s1");
    assert.equal(sparks.hazardTone, "fire");
  });

  it("8. Controller snap/clear hygiene, mock-canvas rendering across ground_decal & over_unit_fx (100% GRIMDARK_FX_THEME), and static architectural guards", () => {
    // 8a. snapInFlightUnitMotions zeroes delayed M7F.2b impact holds & clearAllAnimations cancels rAF
    let clockMs = 1000;
    let nextRafId = 1;
    const rafCbs = new Map<number, (ts: number) => void>();
    const ctrl = new CanvasAnimationController({
      now: () => clockMs,
      getDurationMultiplier: () => 1.0,
      requestFrame: (cb) => {
        const id = nextRafId++;
        rafCbs.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        rafCbs.delete(id);
      },
    });

    const allM7f2bSpecs: ActiveCanvasAnimation[] = [
      { id: 1, startMs: 0, durationMs: 220, kind: "blood_fx", variant: "splatter", worldPos: { x: 10, y: 10, z: 0 }, fromPos: { x: 6, y: 10, z: 0 }, intensity: 2 },
      { id: 2, startMs: 0, durationMs: 320, kind: "blood_fx", variant: "bloodbath", worldPos: { x: 12, y: 10, z: 0 }, intensity: 5 },
      { id: 3, startMs: 0, durationMs: 260, kind: "infection_fx", worldPos: { x: 14, y: 10, z: 0 }, intensity: 2 },
      { id: 4, startMs: 0, durationMs: 260, kind: "sin_fx", variant: "ember_gain", worldPos: { x: 16, y: 10, z: 0 }, intensity: 2 },
      { id: 5, startMs: 0, durationMs: 260, kind: "sin_fx", variant: "perversion_snuff", worldPos: { x: 18, y: 10, z: 0 }, intensity: 1 },
      { id: 6, startMs: 0, durationMs: 260, kind: "blessing_cleanse_fx", variant: "blessing_glint", worldPos: { x: 20, y: 10, z: 0 }, intensity: 1 },
      { id: 7, startMs: 0, durationMs: 260, kind: "blessing_cleanse_fx", variant: "cleanse_motes", worldPos: { x: 22, y: 10, z: 0 }, intensity: 1 },
      { id: 8, startMs: 0, durationMs: 200, kind: "survivability_fx", variant: "armour_deflect", worldPos: { x: 10, y: 16, z: 0 }, fromPos: { x: 6, y: 16, z: 0 } },
      { id: 9, startMs: 0, durationMs: 300, kind: "survivability_fx", variant: "tough_shatter", worldPos: { x: 12, y: 16, z: 0 } },
      { id: 10, startMs: 0, durationMs: 240, kind: "setback_backlash_fx", variant: "fumble_smoke", worldPos: { x: 14, y: 16, z: 0 } },
      { id: 11, startMs: 0, durationMs: 280, kind: "setback_backlash_fx", variant: "iron_chain_pin", worldPos: { x: 16, y: 16, z: 0 } },
      { id: 12, startMs: 0, durationMs: 240, kind: "setback_backlash_fx", variant: "backlash_arc", worldPos: { x: 10, y: 18, z: 0 }, from: { x: 18, y: 18, z: 0 }, to: { x: 10, y: 18, z: 0 }, tone: "blight" },
      { id: 13, startMs: 0, durationMs: 240, kind: "setback_backlash_fx", variant: "backlash_arc", worldPos: { x: 10, y: 20, z: 0 }, from: { x: 10, y: 20, z: 0 }, to: { x: 10, y: 20, z: 0 }, tone: "ember" },
      { id: 14, startMs: 0, durationMs: 280, kind: "scenario_hazard_fx", variant: "scenario_flare", worldPos: { x: 14, y: 22, z: 0 }, handoffFrom: { x: 10, y: 22, z: 0 }, handoffTo: { x: 14, y: 22, z: 0 } },
      { id: 15, startMs: 0, durationMs: 300, kind: "scenario_hazard_fx", variant: "cache_splinter_pop", worldPos: { x: 18, y: 22, z: 0 } },
      { id: 16, startMs: 0, durationMs: 300, kind: "scenario_hazard_fx", variant: "volatile_ichor_splash", worldPos: { x: 22, y: 22, z: 0 } },
      { id: 17, startMs: 0, durationMs: 240, kind: "scenario_hazard_fx", variant: "dangerous_terrain_sparks", worldPos: { x: 24, y: 22, z: 0 }, hazardTone: "wire" },
    ];

    ctrl.enqueueAnimations(
      [
        {
          kind: "blood_fx",
          variant: "bloodbath",
          worldPos: { x: 18, y: 10, z: 0 },
          delayMs: 95,
        },
        {
          kind: "survivability_fx",
          variant: "tough_shatter",
          worldPos: { x: 18, y: 10, z: 0 },
          delayMs: 95,
        },
      ],
      clockMs
    );
    assert.equal(ctrl.isRafActive(), true);
    const snapped = ctrl.snapInFlightUnitMotions(1020);
    assert.equal(snapped, 2);
    for (const a of ctrl.getActiveAnimationsSnapshot(1020)) {
      assert.equal(a.startMs, 1020);
      assert.equal(a.delayMs, 0);
    }
    ctrl.clearAllAnimations();
    assert.equal(ctrl.hasActiveAnimations(), false);
    assert.equal(ctrl.isRafActive(), false);
    assert.equal(rafCbs.size, 0);

    // 8b. Render ALL M7F.2b animations across both buckets & verify 100% GRIMDARK_FX_THEME compliance
    const harness = createRecordingCanvasHarness();
    drawGroundDecalAnimations(harness.rc, harness.ctx, allM7f2bSpecs, 110);
    drawOverUnitFxAnimations(harness.rc, harness.ctx, allM7f2bSpecs, 110);
    assert.ok(harness.fills.length > 0 && harness.strokes.length > 0);
    const allowedColors = new Set<string>();
    for (const group of Object.values(GRIMDARK_FX_THEME)) {
      for (const c of Object.values(group)) {
        allowedColors.add(c);
      }
    }
    for (const c of [...harness.fills, ...harness.strokes]) {
      assert.ok(
        allowedColors.has(c),
        `Expected all M7F.2b FX colors strictly from GRIMDARK_FX_THEME, got "${c}"`
      );
    }

    // 8c. Static architectural guards
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(blank.schemaVersion, 1);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig, undefined);

    const forbiddenEngineIds = [
      /\bperversion_of_gods_laws\b/i,
      /\bkneel_before_me\b/i,
      /\bplague_ridden_flesh\b/i,
      /\binfested_carcasses\b/i,
      /\bholy_diesel\b/i,
      /\bviscera_cannon\b/i,
      /\bcommand_bereaved\b/i,
      /\bparasite_host\b/i,
      /\bscenario_take_sample\b/i,
      /\bsupply_raid\b/i,
      /\bfrom_below\b/i,
      /\brelic_hunt\b/i,
    ];
    for (const file of collectTsFiles(path.join(REPO_ROOT, "src", "engine"))) {
      const src = fs.readFileSync(file, "utf8");
      const rel = path.relative(REPO_ROOT, file);
      for (const rx of forbiddenEngineIds) {
        assert.equal(
          rx.test(src),
          false,
          `Forbidden v1.1 rule/scenario ID ${rx} found in ${rel}`
        );
      }
    }

    // 0 circular runtime imports across src/**
    const srcDir = path.join(REPO_ROOT, "src");
    const rulesetBarrelPath = path.join(srcDir, "rulesets", "v1_0", "index.ts");
    const allSrcFiles = collectTsFiles(srcDir).filter(
      (f) => f !== rulesetBarrelPath
    );
    const fileSet = new Set(allSrcFiles);
    const adj = new Map<string, string[]>();
    for (const file of allSrcFiles) {
      adj.set(file, extractRelativeImportTargets(file, fileSet));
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
              .map((p) => path.relative(srcDir, p))
              .join(" -> ")
          );
        } else if (!visited.has(next)) {
          dfs(next, [...stack, next]);
        }
      }
      visiting.delete(node);
      visited.add(node);
    }
    for (const file of allSrcFiles) {
      if (!visited.has(file)) dfs(file, [file]);
    }
    assert.deepEqual(
      cycles,
      [],
      `Expected 0 circular imports across src/**, found: ${cycles.join("; ")}`
    );

    // 0 "AI" user-facing copy in M7F.2b FX modules
    for (const rel of [
      "src/ui/economyHazardFx.ts",
      "src/ui/combatDeliveryFx.ts",
      "src/ui/tacticalFxTranslator.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /["'`][^"'`]*\bAI\b[^"'`]*["'`]/.test(src),
        false,
        `User-facing "AI" string found in ${rel}`
      );
    }
  });
});
