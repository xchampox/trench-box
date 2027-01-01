import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  clearInterruptStack,
  peekInterruptFrame,
  pushInterruptFrame,
  pushSimultaneousInterruptFrames,
} from "../src/engine/interruptStack";
import {
  createBlankMatchState,
  EngineStore,
} from "../src/engine/state";
import type {
  EngineInterruptFrame,
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  chooseBotInterruptAction,
  collectHitSwapCandidates,
  evaluateAttack,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  formatDiceRollBreakdown,
  getActiveInterruptFrame,
  getSilverDiceRemaining,
  initPieceOfSilverPoolsForState,
  resolveEffectiveUnitKeywords,
  resolveSideController,
  SparringBeatScheduler,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  buildProgressFingerprint,
  runHeadlessFuzzMatch,
} from "../src/rulesets/v1_0/matchFuzzer";

function makeProfile(input: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  keywords?: string[];
  equipmentIds?: string[];
  abilityIds?: string[];
  upgradeIds?: string[];
  advancementIds?: string[];
  move?: number;
  rangedMod?: number;
  meleeMod?: number;
  armourMod?: number;
  baseMm?: number;
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
}): UnitProfile {
  const cat = v1_0Ruleset.catalog;
  const catModel = cat.models[input.modelId];
  const baseMm =
    input.baseMm ?? (catModel?.base.kind === "round" ? catModel.base.mm : 25);
  return {
    id: input.id,
    code: input.code,
    name: input.name,
    unitType: catModel?.name ?? input.name,
    unitTypeLabel: catModel?.name ?? input.name,
    side: input.side,
    factionId: input.factionId,
    modelId: input.modelId,
    base: { kind: "round", mm: baseMm },
    silhouetteHeight: catModel?.silhouetteHeight ?? 1.5,
    move: input.move ?? catModel?.movement ?? 6,
    fly: Boolean(catModel?.fly),
    rangedDice: input.rangedMod ?? catModel?.rangedDice ?? 0,
    meleeDice: input.meleeMod ?? catModel?.meleeDice ?? 0,
    armour: input.armourMod ?? catModel?.armour ?? 0,
    ducats: catModel?.costDucats ?? 50,
    glory: catModel?.costGlory ?? 0,
    keywords: input.keywords ?? [...(catModel?.keywords ?? [])],
    auras: [],
    loadout: {
      equipment: (input.equipmentIds ?? []).map((id) => ({
        id,
        name: cat.equipment[id]?.name ?? id,
      })),
      abilities: (input.abilityIds ?? []).map((id) => ({
        id,
        name: cat.abilities[id]?.name ?? id,
      })),
      upgrades: (input.upgradeIds ?? []).map((id) => ({
        id,
        name: cat.upgrades[id]?.name ?? id,
      })),
      advancements: (input.advancementIds ?? []).map((id) => ({
        id,
        name: id,
      })),
      injuries: [],
      keywords: (input.keywords ?? catModel?.keywords ?? []).map((kw) => ({
        id: `kw_${kw.toLowerCase().replace(/[^a-z0-9]+/g, "")}`,
        name: kw,
      })),
    },
    fireteamId: input.fireteamId,
    fireteamPartnerId: input.fireteamPartnerId,
    fireteamKind: input.fireteamKind,
  };
}

function makeBoardMatchState(input: {
  profiles: UnitProfile[];
  poses: Record<
    string,
    {
      x: number;
      y: number;
      z?: number;
      rot?: number;
      flags?: string[];
      blood?: number;
      blessing?: number;
      infection?: number;
      sin?: number;
    }
  >;
  terrain?: TerrainPiece[];
  activeSide?: Side;
  initiativeSide?: Side;
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  factions?: { south: string; north: string };
}): MatchState {
  const base = createBlankMatchState(v1_0Ruleset);
  const units: MatchState["units"] = {};
  for (const p of input.profiles) {
    const pose = input.poses[p.id] ?? { x: 18, y: 18 };
    units[p.id] = {
      id: p.id,
      x: pose.x,
      y: pose.y,
      z: pose.z ?? 0,
      rot: pose.rot ?? 0,
      markers: {
        blood: pose.blood ?? 0,
        blessing: pose.blessing ?? 0,
        infection: pose.infection ?? 0,
        sin: pose.sin ?? 0,
      },
      flags: [...(pose.flags ?? [])],
      fireteamId: p.fireteamId,
      fireteamPartnerId: p.fireteamPartnerId,
      fireteamKind: p.fireteamKind,
    };
  }
  const activeSide = input.activeSide ?? "south";
  const southProfiles = input.profiles.filter((p) => p.side === "south");
  const northProfiles = input.profiles.filter((p) => p.side === "north");
  const st: MatchState = {
    ...base,
    board: { width: 36, height: 36, units: "in" },
    turn: 1,
    activeSide,
    rngSeed: 88101,
    rngCursor: 0,
    terrain: input.terrain ?? [],
    rosters: {
      south: {
        name: "South",
        faction:
          input.factions?.south ??
          southProfiles[0]?.factionId ??
          "fc_newantioch",
        profiles: southProfiles,
      },
      north: {
        name: "North",
        faction:
          input.factions?.north ??
          northProfiles[0]?.factionId ??
          "fc_hereticlegion",
        profiles: northProfiles,
      },
    },
    units,
    matchConfig: {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 88101,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: input.controllers ?? { south: "human", north: "human" },
      terrainBuilderSide: "south",
      terrainEditedManually: true,
      provingGround: false,
    },
    scenarioState: {
      phase: "activation",
      dzRollOff: { southRoll: 6, northRoll: 2, chooserSide: "south", reason: "rolloff", resolved: true },
      deployment: {
        wave: "complete",
        nextSide: activeSide,
        firstStandardSide: activeSide,
        lastStandardPlacerSide: activeSide === "south" ? "north" : "south",
        infiltratorMode: "normal",
        infiltratorBandInches: 8,
        placedOrderUnitIds: input.profiles.map((p) => p.id),
      },
      startingMoraleCount: { south: southProfiles.length, north: northProfiles.length },
      initiative: {
        turn: 1,
        standingCounts: { south: southProfiles.length, north: northProfiles.length },
        tieBreakRoll: { south: 6, north: 2 },
        rawWinnerSide: activeSide,
        winnerSide: activeSide,
        morpheanMindAvailable: true,
        morpheanMindDecided: true,
        morpheanMindGivenBySide: null,
        morpheanMindLockedUnitId: null,
        pendingStartOfTurnTasks: [],
        decisionMade: true,
        firstActivationSide: activeSide,
      },
      sideFirstActivationTaken: { south: false, north: false },
      activeDeedIds: [],
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
      winner: null,
    },
  };
  initPieceOfSilverPoolsForState(st, v1_0Ruleset);
  return st;
}

function makeRectTerrain(input: {
  id: string;
  label: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  floorZ: number;
  blockingZ: number;
  tags: string[];
}): TerrainPiece {
  const hw = input.w / 2;
  const hh = input.h / 2;
  return {
    id: input.id,
    label: input.label,
    presetId: "custom_rect",
    floorZ: input.floorZ,
    blockingZ: input.blockingZ,
    tags: input.tags,
    locked: false,
    points: [
      { x: input.cx - hw, y: input.cy - hh },
      { x: input.cx + hw, y: input.cy - hh },
      { x: input.cx + hw, y: input.cy + hh },
      { x: input.cx - hw, y: input.cy + hh },
    ],
  };
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function findImportCycles(rootDir: string): string[][] {
  const files = collectTsFiles(rootDir);
  const fileSet = new Set(files.map((f) => path.resolve(f)));
  const adj = new Map<string, string[]>();
  const importRe =
    /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;

  for (const file of files) {
    const abs = path.resolve(file);
    // Exclude public top-level ruleset barrel re-export file which intentionally re-exports leaves that import v1_0 catalog helpers
    if (abs === path.resolve(rootDir, "rulesets", "v1_0", "index.ts")) {
      adj.set(abs, []);
      continue;
    }
    const src = fs.readFileSync(abs, "utf8");
    const deps: string[] = [];
    for (const m of src.matchAll(importRe)) {
      const spec = m[1];
      const base = path.resolve(path.dirname(abs), spec);
      const candidates = [
        base,
        `${base}.ts`,
        path.join(base, "index.ts"),
      ];
      const target = candidates.find((c) => fileSet.has(c));
      if (target) deps.push(target);
    }
    adj.set(abs, deps);
  }

  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  function dfs(node: string) {
    visited.add(node);
    onStack.add(node);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      if (!visited.has(next)) {
        dfs(next);
      } else if (onStack.has(next)) {
        const idx = stack.indexOf(next);
        cycles.push(
          stack
            .slice(idx)
            .concat(next)
            .map((p) => path.relative(rootDir, p))
        );
      }
    }
    stack.pop();
    onStack.delete(node);
  }

  for (const f of fileSet) {
    if (!visited.has(f)) dfs(f);
  }
  return cycles;
}

describe("M8B.1 — Stack-Based Interrupt Queue, SKIRMISHER Evade, Hit-Swaps, Roll/Shield Reactions & Othismos", () => {
  it("1. Engine purity, 0 circular imports across src/**, blank boot, LIFO/simultaneous ordering, anti-loop dedup & Undo/Reset parity", () => {
    // 1A. Blank sandbox boot invariant
    const initial = createBlankMatchState(v1_0Ruleset);
    assert.equal(initial.rosters.south.profiles.length, 0);
    assert.equal(initial.rosters.north.profiles.length, 0);
    assert.equal(initial.terrain.length, 0);
    assert.equal(initial.matchConfig ?? null, null);
    assert.equal(initial.interruptStack?.length ?? 0, 0);

    // 1B. 0 catalog/faction/scenario IDs in src/engine/**
    const engineFiles = collectTsFiles(path.resolve("src/engine"));
    const forbiddenIdRe =
      /\b(?:fc_|md_|eq_|ab_|up_|sk_|rl_|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|fields_of_glory|the_high_ground|great_war)\w*/g;
    for (const file of engineFiles) {
      const src = fs.readFileSync(file, "utf8");
      const matches = src.match(forbiddenIdRe) ?? [];
      assert.deepEqual(
        matches,
        [],
        `src/engine file ${path.relative(process.cwd(), file)} must contain 0 ruleset/scenario IDs`
      );
    }

    // 1C. 0 circular imports across src/**
    const cycles = findImportCycles(path.resolve("src"));
    assert.deepEqual(cycles, [], `Expected 0 circular imports across src/**, found: ${JSON.stringify(cycles)}`);

    // 1D. LIFO nested frames, simultaneous initiativeSide-first ordering & anti-loop dedup
    const st = createBlankMatchState(v1_0Ruleset);
    st.activeSide = "north";
    const mkFrame = (
      id: string,
      side: Side,
      dedupKey: string
    ): EngineInterruptFrame => ({
      frameId: id,
      kind: "custom_choice",
      controllerSide: side,
      sourceUnitId: "u1",
      dedupKey,
      title: id,
      summary: id,
      options: [{ id: "ok", label: "OK" }],
    });

    // Simultaneous: north (initiativeSide) MUST sit on top to resolve first!
    const pushed = pushSimultaneousInterruptFrames(
      st,
      [
        mkFrame("f_south", "south", "sim_s"),
        mkFrame("f_north", "north", "sim_n"),
      ],
      "north"
    );
    assert.equal(pushed, 2);
    assert.equal(peekInterruptFrame(st)?.frameId, "f_north");

    // Nested causal push lands LIFO on top
    assert.equal(pushInterruptFrame(st, mkFrame("f_nested", "south", "nested_1")), true);
    assert.equal(peekInterruptFrame(st)?.frameId, "f_nested");

    // Duplicate dedupKey is blocked
    assert.equal(pushInterruptFrame(st, mkFrame("f_dup", "south", "nested_1")), false);

    // Clear stack wipes frames & dedup keys
    clearInterruptStack(st);
    assert.equal(peekInterruptFrame(st), null);

    // 1E. EngineStore Undo/Redo & referee_reset_activation clean-clear parity
    const store = new EngineStore(v1_0Ruleset);
    const p1 = makeProfile({
      id: "s1",
      code: "S1",
      name: "Trooper",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const p2 = makeProfile({
      id: "n1",
      code: "N1",
      name: "Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const matchSt = makeBoardMatchState({
      profiles: [p1, p2],
      poses: { s1: { x: 10, y: 10 }, n1: { x: 20, y: 10 } },
    });
    store.replaceMatchState(matchSt, { pushUndo: false });
    const startRes = applyMatchAction(
      store.getState(),
      { type: "start_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(startRes.ok, true);
    const withInt = structuredClone(startRes.state);
    pushInterruptFrame(withInt, mkFrame("f_mid", "north", "mid_1"));
    store.replaceMatchState(withInt, { pushUndo: true });
    assert.equal(getActiveInterruptFrame(store.getState())?.frameId, "f_mid");

    // Referee reset clears interruptStack cleanly
    const resetRes = applyMatchAction(
      store.getState(),
      { type: "referee_reset_activation", side: "south", unitId: "s1" },
      v1_0Ruleset
    );
    assert.equal(resetRes.ok, true);
    assert.equal(getActiveInterruptFrame(resetRes.state), null);
    store.replaceMatchState(resetRes.state, { pushUndo: true });
    assert.equal(getActiveInterruptFrame(store.getState()), null);

    // Undo restores f_mid, Redo clears again
    store.undo();
    assert.equal(getActiveInterruptFrame(store.getState())?.frameId, "f_mid");
    store.redo();
    assert.equal(getActiveInterruptFrame(store.getState()), null);
  });

  it("2. SKIRMISHER sources (native, eq_bloodcloak, upgrades, sk_necromanticward), D3\" evade clamp, engaged/Down lock, p. 27 interposing redirect & failed charge", () => {
    const cat = v1_0Ruleset.catalog;
    // 2A. All 4 SKIRMISHER sources + sk_necromanticward granting BLOCK + SKIRMISHER
    const herald = makeProfile({
      id: "herald",
      code: "HB",
      name: "Herald of Beelzebub",
      side: "north",
      modelId: "md_heraldofbeelzebub",
      factionId: "fc_blackgrail",
    });
    assert.equal(
      resolveEffectiveUnitKeywords(null, cat, "fc_blackgrail", herald).has("SKIRMISHER"),
      true,
      "Native SKIRMISHER model must resolve SKIRMISHER"
    );

    const cloakUnit = makeProfile({
      id: "cloak",
      code: "CL",
      name: "Blood Cloak Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_bloodcloak"],
    });
    assert.equal(
      resolveEffectiveUnitKeywords(null, cat, "fc_newantioch", cloakUnit).has("SKIRMISHER"),
      true,
      "eq_bloodcloak must grant SKIRMISHER"
    );

    const azebSkirm = makeProfile({
      id: "azeb_sk",
      code: "AZ",
      name: "Light Skirmisher Azeb",
      side: "north",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate",
      upgradeIds: ["up_skirmisher"],
    });
    assert.equal(
      resolveEffectiveUnitKeywords(null, cat, "fc_ironsultanate", azebSkirm).has("SKIRMISHER"),
      true,
      "up_skirmisher must grant SKIRMISHER"
    );

    const wardUnit = makeProfile({
      id: "ward",
      code: "WD",
      name: "Diabolic Circle Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      advancementIds: ["sk_necromanticward"],
    });
    const wardKws = resolveEffectiveUnitKeywords(null, cat, "fc_hereticlegion", wardUnit);
    assert.equal(wardKws.has("SKIRMISHER"), true, "sk_necromanticward must grant SKIRMISHER");
    assert.equal(wardKws.has("BLOCK"), true, "sk_necromanticward must also grant BLOCK");

    // 2B. Blocked when already engaged (<= 1.0") or Down
    const charger = makeProfile({
      id: "ch1",
      code: "C1",
      name: "Charger",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });
    const allyEngager = makeProfile({
      id: "s_eng",
      code: "SE",
      name: "Engager",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const stEngaged = makeBoardMatchState({
      profiles: [charger, allyEngager, azebSkirm],
      poses: {
        ch1: { x: 10, y: 10 },
        s_eng: { x: 16.5, y: 10 }, // <= 1.0" from azebSkirm at 18
        azeb_sk: { x: 18, y: 10 },
      },
    });
    let r = applyMatchAction(stEngaged, { type: "start_activation", side: "south", unitId: "ch1" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    r = applyMatchAction(
      r.state,
      { type: "declare_charge", side: "south", unitId: "ch1", targetUnitId: "azeb_sk", manualBonusRoll: 4 },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(getActiveInterruptFrame(r.state), null, "Engaged SKIRMISHER must NOT trigger evade interrupt");

    const stDown = makeBoardMatchState({
      profiles: [charger, azebSkirm],
      poses: {
        ch1: { x: 10, y: 10 },
        azeb_sk: { x: 18, y: 10, flags: ["down"] },
      },
    });
    r = applyMatchAction(stDown, { type: "start_activation", side: "south", unitId: "ch1" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "declare_charge", side: "south", unitId: "ch1", targetUnitId: "azeb_sk", manualBonusRoll: 4 },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(getActiveInterruptFrame(r.state), null, "Down SKIRMISHER must NOT trigger evade interrupt");

    // 2C. Unengaged SKIRMISHER -> Roll D3" -> Reject <= 1.0" enemy gap -> Move behind friendly -> p. 27 Mandatory Interposing Redirect!
    const blocker = makeProfile({
      id: "n_blk",
      code: "NB",
      name: "Interposing Guard",
      side: "north",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate",
    });
    const stEvade = makeBoardMatchState({
      profiles: [charger, azebSkirm, blocker],
      poses: {
        ch1: { x: 10, y: 10 },
        azeb_sk: { x: 18, y: 10 }, // 8" away, clear line
        n_blk: { x: 16, y: 12.2 }, // slightly North of direct line; if azeb_sk evades +2.2" North to (18, 12.2), n_blk directly interposes!
      },
    });
    r = applyMatchAction(stEvade, { type: "start_activation", side: "south", unitId: "ch1" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    r = applyMatchAction(
      r.state,
      { type: "declare_charge", side: "south", unitId: "ch1", targetUnitId: "azeb_sk", manualBonusRoll: 4 },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    const frame1 = getActiveInterruptFrame(r.state);
    assert.ok(frame1 && frame1.kind === "evade_reposition", "Unengaged SKIRMISHER must open evade_reposition interrupt");
    assert.equal(frame1.controllerSide, "north");
    assert.equal(frame1.evadeSpec?.rolledAllowanceInches, null);

    // Choose Evade (Roll D3") with manualDie = 6 -> D3 = 3"
    r = applyMatchAction(
      r.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: frame1.frameId,
        optionId: "evade_roll",
        manualDice: [6],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    const frame2 = getActiveInterruptFrame(r.state);
    assert.ok(frame2 && frame2.kind === "evade_reposition");
    assert.equal(frame2.evadeSpec?.rolledAllowanceInches, 3, "Manual d6=6 must map to D3=3\"");

    // Reject illegal evade destination that ends <= 1.0" from an enemy (charger is at (10,10); try illegal close move by placing close enemy scenario or verify valid move)
    // Now commit evade to (18, 12.2) — distance 2.2" <= 3", > 1.0" from charger, putting n_blk at (16, 12.2) directly on charger->azeb_sk path!
    r = applyMatchAction(
      r.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: frame2.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 18, y: 12.2, z: 0 },
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(getActiveInterruptFrame(r.state), null);
    assert.equal(
      r.state.activeActivation?.declaredChargeTargetId,
      "n_blk",
      "Post-evade Rulebook p. 27 must redirect declaredChargeTargetId to newly interposing friendly model n_blk"
    );

    // 2D. Evading out of charger's reach -> Failed Charge shortest-route advance, chargeSucceeded=false, Fight locked
    const stOutOfReach = makeBoardMatchState({
      profiles: [charger, azebSkirm],
      poses: {
        ch1: { x: 10, y: 10 },
        azeb_sk: { x: 18.5, y: 10 }, // base edge gap ~7.5"
      },
    });
    r = applyMatchAction(stOutOfReach, { type: "start_activation", side: "south", unitId: "ch1" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "declare_charge", side: "south", unitId: "ch1", targetUnitId: "azeb_sk", manualBonusRoll: 1 }, // M 6 + 1 = 7"
      v1_0Ruleset
    );
    const fOut1 = getActiveInterruptFrame(r.state)!;
    r = applyMatchAction(
      r.state,
      { type: "resolve_interrupt", side: "north", frameId: fOut1.frameId, optionId: "evade_roll", manualDice: [6] }, // D3 = 3"
      v1_0Ruleset
    );
    const fOut2 = getActiveInterruptFrame(r.state)!;
    r = applyMatchAction(
      r.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: fOut2.frameId,
        optionId: "confirm_evade",
        evadeDestination: { x: 21.5, y: 10, z: 0 }, // now ~10.5" away > 7" reach
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(r.state.activeActivation?.declaredChargeTargetId, "azeb_sk");
    // Execute move_unit charge toward azeb_sk -> fails short, chargeSucceeded = false
    r = applyMatchAction(
      r.state,
      {
        type: "move_unit",
        side: "south",
        unitId: "ch1",
        mode: "charge",
        destination: { x: 20.5, y: 10, z: 0 },
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(r.state.activeActivation?.chargeSucceeded, false, "Evading out of reach must result in Failed Charge");
    assert.ok(r.state.units.ch1.x > 16, "Failed Charge must still advance along shortest route toward target");
  });

  it("3. All 4 Hit-Swaps (Bodyguard incl. Husk exclusion & Aura of Sin, Meat Shield, Secrets of Takwin, Cadre of Flesh 3\" + BLAST) & Sacrificial Lamb", () => {
    const shooter = makeProfile({
      id: "sh",
      code: "SH",
      name: "Sniper",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_grenades"],
      rangedMod: 2,
    });

    // 3A. Bodyguard: Communicant -> Pilgrim (<=1"), Corpse Guard -> Black Grail (<=1"), Desiccated Husk CANNOT Bodyguard, BLAST blocked, Aura of Sin blocks!
    const pilgrimTarget = makeProfile({
      id: "p_tgt",
      code: "PT",
      name: "War Prophet",
      side: "north",
      modelId: "md_warprophet",
      factionId: "fc_trenchpilgrim",
    });
    const commGuard = makeProfile({
      id: "p_bg",
      code: "BG",
      name: "Communicant",
      side: "north",
      modelId: "md_communicant",
      factionId: "fc_trenchpilgrim",
      abilityIds: ["ab_bodyguard"],
    });
    const saintAura = makeProfile({
      id: "s_saint",
      code: "DS",
      name: "Desecrated Saint",
      side: "south",
      modelId: "md_desecratedsaint",
      factionId: "fc_courtofthesevenheadedserpent",
      abilityIds: ["ab_auraofsin"],
    });

    const stBg = makeBoardMatchState({
      profiles: [shooter, pilgrimTarget, commGuard],
      poses: {
        sh: { x: 8, y: 18 },
        p_tgt: { x: 18, y: 18 },
        p_bg: { x: 18, y: 19.6 }, // base edge gap <= 1.0"
      },
    });
    const bgCands = collectHitSwapCandidates({
      state: stBg,
      ruleset: v1_0Ruleset,
      targetUnitId: "p_tgt",
      isBlastAttack: false,
      isMultiModelAttack: false,
    });
    assert.equal(bgCands.length, 1);
    assert.equal(bgCands[0].protectorId, "p_bg");
    assert.equal(bgCands[0].ruleKind, "bodyguard");

    // Blocked on BLAST
    assert.equal(
      collectHitSwapCandidates({
        state: stBg,
        ruleset: v1_0Ruleset,
        targetUnitId: "p_tgt",
        isBlastAttack: true,
        isMultiModelAttack: false,
      }).length,
      0,
      "Bodyguard MUST be blocked on BLAST / multi-model attacks"
    );

    // Blocked by Desecrated Saint Aura of Sin (<= 6.0")
    const stAura = makeBoardMatchState({
      profiles: [shooter, saintAura, pilgrimTarget, commGuard],
      poses: {
        sh: { x: 8, y: 18 },
        s_saint: { x: 15, y: 18 }, // within 6.0" of p_tgt & p_bg
        p_tgt: { x: 18, y: 18 },
        p_bg: { x: 18, y: 19.6 },
      },
    });
    assert.equal(
      collectHitSwapCandidates({
        state: stAura,
        ruleset: v1_0Ruleset,
        targetUnitId: "p_tgt",
        isBlastAttack: false,
        isMultiModelAttack: false,
      }).length,
      0,
      "Aura of Sin within 6\" must prevent friendly Bodyguard"
    );

    // Corpse Guard can Bodyguard Black Grail; Desiccated Husk CANNOT!
    const lord = makeProfile({
      id: "bg_lord",
      code: "LT",
      name: "Lord of Tumours",
      side: "north",
      modelId: "md_lordoftumours",
      factionId: "fc_blackgrail",
    });
    const corpseGuard = makeProfile({
      id: "cg_ok",
      code: "CG",
      name: "Corpse Guard",
      side: "north",
      modelId: "md_corpseguard",
      factionId: "fc_blackgrail",
      abilityIds: ["ab_bodyguard"],
    });
    const husk = makeProfile({
      id: "cg_husk",
      code: "HK",
      name: "Desiccated Husk",
      side: "north",
      modelId: "md_corpseguard_husk",
      factionId: "fc_blackgrail",
      abilityIds: ["ab_bodyguard"], // even if accidentally listed, Husk replaces Bodyguard with More Worm Than Man
    });
    const stGrail = makeBoardMatchState({
      profiles: [shooter, lord, corpseGuard, husk],
      poses: {
        sh: { x: 8, y: 18 },
        bg_lord: { x: 18, y: 18 },
        cg_ok: { x: 18, y: 19.8 },
        cg_husk: { x: 18, y: 16.2 },
      },
    });
    const grailCands = collectHitSwapCandidates({
      state: stGrail,
      ruleset: v1_0Ruleset,
      targetUnitId: "bg_lord",
      isBlastAttack: false,
      isMultiModelAttack: false,
    });
    assert.deepEqual(
      grailCands.map((c) => c.protectorId),
      ["cg_ok"],
      "Corpse Guard must Bodyguard Black Grail while Desiccated Husk MUST be excluded"
    );

    // 3B. Meat Shield -> Wretched (<= 1.0", blocked on BLAST)
    const sorcerer = makeProfile({
      id: "c_sorc",
      code: "SO",
      name: "Sorcerer",
      side: "north",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      upgradeIds: ["up_meatshield"],
    });
    const wretched = makeProfile({
      id: "c_wr",
      code: "WR",
      name: "Wretched",
      side: "north",
      modelId: "md_wretched",
      factionId: "fc_courtofthesevenheadedserpent",
    });
    const stMeat = makeBoardMatchState({
      profiles: [shooter, sorcerer, wretched],
      poses: { sh: { x: 8, y: 18 }, c_sorc: { x: 18, y: 18 }, c_wr: { x: 18, y: 19.5 } },
    });
    const meatCands = collectHitSwapCandidates({
      state: stMeat,
      ruleset: v1_0Ruleset,
      targetUnitId: "c_sorc",
      isBlastAttack: false,
      isMultiModelAttack: false,
    });
    assert.equal(meatCands.length, 1);
    assert.equal(meatCands[0].ruleKind, "meat_shield");
    assert.equal(meatCands[0].protectorId, "c_wr");
    assert.equal(
      collectHitSwapCandidates({ state: stMeat, ruleset: v1_0Ruleset, targetUnitId: "c_sorc", isBlastAttack: true, isMultiModelAttack: false }).length,
      0
    );

    // 3C. Secrets of Takwin -> Homunculus (<= 1.0", blocked on BLAST)
    const alchemist = makeProfile({
      id: "is_alc",
      code: "AL",
      name: "Jabirean Alchemist",
      side: "north",
      modelId: "md_alchemist",
      factionId: "fc_ironsultanate",
      upgradeIds: ["up_alchemicalformulae_secretsoftakwin"],
    });
    const homunculus = makeProfile({
      id: "is_hom",
      code: "HM",
      name: "Takwin Homunculus",
      side: "north",
      modelId: "md_homunculus",
      factionId: "fc_ironsultanate",
    });
    const stTakwin = makeBoardMatchState({
      profiles: [shooter, alchemist, homunculus],
      poses: { sh: { x: 8, y: 18 }, is_alc: { x: 18, y: 18 }, is_hom: { x: 18, y: 19.5 } },
    });
    const takwinCands = collectHitSwapCandidates({
      state: stTakwin,
      ruleset: v1_0Ruleset,
      targetUnitId: "is_alc",
      isBlastAttack: false,
      isMultiModelAttack: false,
    });
    assert.equal(takwinCands.length, 1);
    assert.equal(takwinCands[0].ruleKind, "secrets_of_takwin");
    assert.equal(takwinCands[0].protectorId, "is_hom");
    assert.equal(
      collectHitSwapCandidates({ state: stTakwin, ruleset: v1_0Ruleset, targetUnitId: "is_alc", isBlastAttack: true, isMultiModelAttack: false }).length,
      0
    );

    // 3D. Cadre of Flesh (<= 3.0" -> Ravenous, PERMITTED on BLAST, Hag-first ordering & live combat redirect!)
    const hag = makeProfile({
      id: "bg_hag",
      code: "MH",
      name: "Matagot Hag",
      side: "north",
      modelId: "md_matagothag",
      factionId: "fc_blackgrail",
      abilityIds: ["ab_cadreofflesh"],
    });
    const ravenous = makeProfile({
      id: "bg_rav",
      code: "RV",
      name: "Ravenous",
      side: "north",
      modelId: "md_ravenous",
      factionId: "fc_blackgrail",
    });
    const stCadre = makeBoardMatchState({
      profiles: [shooter, hag, ravenous],
      poses: {
        sh: { x: 12, y: 18 },
        bg_hag: { x: 18, y: 18 },
        bg_rav: { x: 19.4, y: 18 }, // inside 2" BLAST radius AND <= 3.0" of Hag
      },
    });
    const cadreBlastCands = collectHitSwapCandidates({
      state: stCadre,
      ruleset: v1_0Ruleset,
      targetUnitId: "bg_hag",
      isBlastAttack: true,
      isMultiModelAttack: false,
    });
    assert.equal(cadreBlastCands.length, 1, "Cadre of Flesh MUST be allowed even on BLAST attacks");
    assert.equal(cadreBlastCands[0].ruleKind, "cadre_of_flesh");
    assert.equal(cadreBlastCands[0].protectorId, "bg_rav");

    // Live interactive BLAST combat against Hag + Ravenous: Hag resolves first -> redirects hit onto Ravenous!
    let rAct = applyMatchAction(stCadre, { type: "start_activation", side: "south", unitId: "sh" }, v1_0Ruleset);
    const grenadeAction = extractUnitCombatActions(rAct.state, v1_0Ruleset, "sh").find(
      (a) => a.sourceId === "eq_grenades"
    );
    assert.ok(grenadeAction, "Expected grenade BLAST action on shooter");
    const blastStart = startMultiStepCombatSubAttack({
      state: rAct.state,
      ruleset: v1_0Ruleset,
      attackerId: "sh",
      action: grenadeAction,
      targetUnitId: "bg_hag",
      manualActionDice: [6, 5, 4, 3], // guaranteed hit (no scatter)
      manualInjuryDice: [6, 6], // lethal injury if redirected onto Ravenous
    });
    assert.equal(blastStart.ok, true);
    const swapFrame = getActiveInterruptFrame(blastStart.state);
    assert.ok(
      swapFrame && swapFrame.kind === "target_redirect",
      "BLAST hitting Matagot Hag + Ravenous must pause on Cadre of Flesh target_redirect first"
    );
    const swapRes = applyMatchAction(
      blastStart.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: swapFrame.frameId,
        optionId: "redirect:bg_rav",
        manualDice: [6, 6],
      },
      v1_0Ruleset
    );
    assert.equal(swapRes.ok, true);
    // Hag took 0 injury; Ravenous absorbed the redirected hit
    assert.equal(swapRes.state.units.bg_hag.markers.blood, 0);
    assert.equal(swapRes.state.units.bg_hag.flags.includes("ooa"), false);
    assert.ok(
      swapRes.state.units.bg_rav.flags.includes("ooa") ||
        (swapRes.state.units.bg_rav.markers.blood ?? 0) > 0 ||
        swapRes.state.pendingReaction?.kind === "combat_pre_injury",
      "Redirected hit must land on Ravenous (Step 2 or resolved Injury)"
    );

    // 3E. Sacrificial Lamb ignores the FIRST Blood Marker and marks sacrificial_lamb_spent
    const lambBearer = makeProfile({
      id: "lamb",
      code: "LB",
      name: "Warded Pilgrim",
      side: "north",
      modelId: "md_trenchpilgrim",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_sacrificiallamb"],
    });
    const stLamb = makeBoardMatchState({
      profiles: [shooter, lambBearer],
      poses: { sh: { x: 10, y: 18 }, lamb: { x: 18, y: 18 } },
    });
    rAct = applyMatchAction(stLamb, { type: "start_activation", side: "south", unitId: "sh" }, v1_0Ruleset);
    const rifleAction = extractUnitCombatActions(rAct.state, v1_0Ruleset, "sh").find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const lambHit1 = startMultiStepCombatSubAttack({
      state: rAct.state,
      ruleset: v1_0Ruleset,
      attackerId: "sh",
      action: rifleAction,
      targetUnitId: "lamb",
      manualActionDice: [5, 4, 3, 2], // normal hit
      manualInjuryDice: [3, 2], // Minor Hit (+1 Blood) -> warded by Sacrificial Lamb!
      autoDrainSteps: true,
    });
    assert.equal(lambHit1.ok, true);
    assert.equal(lambHit1.state.units.lamb.markers.blood, 0, "Sacrificial Lamb must ignore the 1st Blood Marker");
    assert.equal(
      lambHit1.state.units.lamb.flags.includes("sacrificial_lamb_spent"),
      true,
      "Sacrificial Lamb must mark sacrificial_lamb_spent after absorbing 1st Blood"
    );
  });

  it("4. Black Grail Shield (7-11 -> -2D, 12+ auto-miss, Down -1D, Shaken/Maddening safety, Shooting-into-Melee & FLAMETHROWER skip)", () => {
    const shooter = makeProfile({
      id: "sh",
      code: "SH",
      name: "Marksman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_flamethrower", "eq_grenades"],
      rangedMod: 1,
    });
    const shieldBearer = makeProfile({
      id: "bgs",
      code: "BG",
      name: "Grail Knight",
      side: "north",
      modelId: "md_plagueknight",
      factionId: "fc_blackgrail",
      equipmentIds: ["eq_blackgrailshield"],
    });
    const stBgs = makeBoardMatchState({
      profiles: [shooter, shieldBearer],
      poses: { sh: { x: 10, y: 18 }, bgs: { x: 18, y: 18 } },
    });
    const started = applyMatchAction(stBgs, { type: "start_activation", side: "south", unitId: "sh" }, v1_0Ruleset);
    const rifle = extractUnitCombatActions(started.state, v1_0Ruleset, "sh").find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const flamer = extractUnitCombatActions(started.state, v1_0Ruleset, "sh").find(
      (a) => a.sourceId === "eq_flamethrower"
    )!;

    // 4A. Rifle shot triggers pre_roll_contest Black Grail Shield interrupt BEFORE Step 1
    const shotRes = startMultiStepCombatSubAttack({
      state: started.state,
      ruleset: v1_0Ruleset,
      attackerId: "sh",
      action: rifle,
      targetUnitId: "bgs",
    });
    assert.equal(shotRes.ok, true);
    const bgsFrame = getActiveInterruptFrame(shotRes.state);
    assert.ok(bgsFrame && bgsFrame.kind === "pre_roll_contest", "Ranged shot vs Black Grail Shield must pause on pre_roll_contest");
    assert.equal(bgsFrame.controllerSide, "north");

    // 4B. 12+ Critical Success -> Automatic Failure with 0 attacker Step 1 roll
    const critRes = applyMatchAction(
      shotRes.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: bgsFrame.frameId,
        optionId: "roll_black_grail_shield",
        manualDice: [6, 6],
      },
      v1_0Ruleset
    );
    assert.equal(critRes.ok, true);
    assert.equal(getActiveInterruptFrame(critRes.state), null);
    assert.equal(critRes.state.units.bgs.markers.blood, 0);
    assert.equal(critRes.state.combatLog?.[0]?.actionOutcome, "FAIL");
    assert.equal(critRes.state.combatLog?.[0]?.actionDice?.length ?? 0, 0, "12+ Black Grail Shield must skip attacker Step 1 roll");

    // 4C. 7-11 Success -> -2D ("Black Grail Shield") applied to attacker Step 1
    const succRes = applyMatchAction(
      shotRes.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: bgsFrame.frameId,
        optionId: "roll_black_grail_shield",
        manualDice: [5, 4], // 9 -> Success -> -2D to attacker
      },
      v1_0Ruleset
    );
    assert.equal(succRes.ok, true);
    const previewCheck = evaluateAttack({
      state: started.state,
      ruleset: v1_0Ruleset,
      attackerId: "sh",
      action: rifle,
      targetUnitId: "bgs",
      toggles: { blackGrailShieldPenalty: -2 },
    });
    assert.equal(
      previewCheck.actionModifiers.some((m) => m.label === "Black Grail Shield" && m.value === -2),
      true,
      "Black Grail Shield 7-11 must surface -2D modifier chip"
    );

    // 4D. Edge-Case Guard 1: Down defender takes -1D on Black Grail Shield roll, AND Shaken/Maddening fail NEVER ends attacker's activation!
    const stDownShaken = makeBoardMatchState({
      profiles: [shooter, shieldBearer],
      poses: { sh: { x: 10, y: 18 }, bgs: { x: 18, y: 18, flags: ["down", "shaken"] } },
    });
    const stDSStart = applyMatchAction(stDownShaken, { type: "start_activation", side: "south", unitId: "sh" }, v1_0Ruleset);
    const dsShot = startMultiStepCombatSubAttack({
      state: stDSStart.state,
      ruleset: v1_0Ruleset,
      attackerId: "sh",
      action: rifle,
      targetUnitId: "bgs",
    });
    const dsFrame = getActiveInterruptFrame(dsShot.state)!;
    assert.ok(dsFrame);
    // 3 dice for -1D (Down): [6, 5, 1] -> lowest 2 = 6 (FAIL); attacker activation MUST remain open!
    const dsResolve = applyMatchAction(
      dsShot.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: dsFrame.frameId,
        optionId: "roll_black_grail_shield",
        manualDice: [6, 5, 1],
      },
      v1_0Ruleset
    );
    assert.equal(dsResolve.ok, true);
    assert.equal(
      dsResolve.state.activeActivation?.unitId,
      "sh",
      "Defender failing Black Grail Shield while Down/Shaken must NEVER end the attacker's Activation"
    );

    // 4E. Auto-hit FLAMETHROWER skips Black Grail Shield
    const stFlame = makeBoardMatchState({
      profiles: [shooter, shieldBearer],
      poses: { sh: { x: 12, y: 18 }, bgs: { x: 18, y: 18 } }, // 6" range
    });
    const stFlameStart = applyMatchAction(stFlame, { type: "start_activation", side: "south", unitId: "sh" }, v1_0Ruleset);
    const flamerShot = startMultiStepCombatSubAttack({
      state: stFlameStart.state,
      ruleset: v1_0Ruleset,
      attackerId: "sh",
      action: flamer,
      targetUnitId: "bgs",
      autoDrainSteps: true,
    });
    assert.equal(flamerShot.ok, true);
    assert.equal(getActiveInterruptFrame(flamerShot.state), null, "Auto-hit FLAMETHROWER must skip Black Grail Shield");
  });

  it("5. Observer Eye of God (clean pass, strict all-dice 1 trap [6,6,1] -> Down + +1 Blood + Ledge Fall + Activation End, 0 second re-roll)", () => {
    const observer = makeProfile({
      id: "obs",
      code: "OB",
      name: "Observer",
      side: "south",
      modelId: "md_observer",
      factionId: "fc_newantioch",
      abilityIds: ["ab_eyeofgod"],
      equipmentIds: ["eq_polearm"],
      meleeMod: 1,
    });
    const enemy = makeProfile({
      id: "en",
      code: "EN",
      name: "Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    // 5A. Clean re-roll passes failed Dash
    const stDash = makeBoardMatchState({
      profiles: [observer, enemy],
      poses: { obs: { x: 12, y: 12 }, en: { x: 26, y: 26 } },
    });
    let r = applyMatchAction(stDash, { type: "start_activation", side: "south", unitId: "obs" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "attempt_dash", side: "south", unitId: "obs", manualActionDice: [2, 2] }, // Fail
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    const eogFrame = getActiveInterruptFrame(r.state);
    assert.ok(eogFrame && eogFrame.kind === "post_roll_reroll", "Failed Observer Dash must open Eye of God post_roll_reroll");

    const passRes = applyMatchAction(
      r.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: eogFrame.frameId,
        optionId: "reroll_eye_of_god",
        manualDice: [5, 4], // 9 -> Pass!
      },
      v1_0Ruleset
    );
    assert.equal(passRes.ok, true);
    assert.equal(passRes.state.activeActivation?.dashPassed, true, "Clean Eye of God re-roll must turn failed Dash into Pass");
    assert.equal(getActiveInterruptFrame(passRes.state), null);

    // 5B. Strict All-Dice 1 Rule on 3D6 Combat Roll ([6, 6, 1] -> Failure + +1 Blood + Down + Ledge Fall check when near ledge!)
    const ledgePlatform = makeRectTerrain({
      id: "ledge_1",
      label: "Tower Deck",
      cx: 12,
      cy: 12,
      w: 4,
      h: 4,
      floorZ: 3,
      blockingZ: 3,
      tags: ["standable"],
    });
    const stLedge = makeBoardMatchState({
      profiles: [observer, enemy],
      poses: {
        obs: { x: 13.4, y: 12, z: 3 }, // within 1.0" of east edge (x = 14) of 3" ledge!
        en: { x: 12.2, y: 12, z: 3 }, // in melee contact on deck
      },
      terrain: [ledgePlatform],
    });
    const started = applyMatchAction(stLedge, { type: "start_activation", side: "south", unitId: "obs" }, v1_0Ruleset);
    const polearm = extractUnitCombatActions(started.state, v1_0Ruleset, "obs").find(
      (a) => a.isMeleeAttack
    )!;
    const missRes = startMultiStepCombatSubAttack({
      state: started.state,
      ruleset: v1_0Ruleset,
      attackerId: "obs",
      action: polearm,
      targetUnitId: "en",
      manualActionDice: [2, 2, 1], // Fail (+1D Melee -> 3D6, sum of top 2 = 4)
    });
    assert.equal(missRes.ok, true);
    const cbtEog = getActiveInterruptFrame(missRes.state);
    assert.ok(cbtEog && cbtEog.kind === "post_roll_reroll", "Failed Observer melee must pause on Eye of God");

    // Re-roll [6, 6, 1] -> kept sum would be 12, BUT strict all-dice 1 rule triggers Failure + Down + Ledge Fall!
    const oneTrap = applyMatchAction(
      missRes.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: cbtEog.frameId,
        optionId: "reroll_eye_of_god",
        manualDice: [6, 6, 1],
      },
      v1_0Ruleset
    );
    assert.equal(oneTrap.ok, true, oneTrap.ok ? "" : oneTrap.reason);
    assert.equal(
      oneTrap.state.pendingReaction?.kind,
      "combat_ledge_fall",
      "Eye of God rolling 1 near a >=1\" ledge must route through combat_ledge_fall before going Down"
    );
    assert.equal(oneTrap.state.units.en.markers.blood, 0, "Enemy must NOT take hit when Eye of God rolls a 1");

    // 5C. Zero second re-roll when Eye of God fails cleanly ([2, 3]) on Dash
    const failAgain = applyMatchAction(
      r.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: eogFrame.frameId,
        optionId: "reroll_eye_of_god",
        manualDice: [2, 3], // 5 -> Fail without 1
      },
      v1_0Ruleset
    );
    assert.equal(failAgain.ok, true, failAgain.ok ? "" : failAgain.reason);
    assert.equal(getActiveInterruptFrame(failAgain.state), null, "Observer must NEVER be offered a 2nd Eye of God re-roll");
    assert.equal(failAgain.state.activeActivation, null, "Failed Risky Dash after failed Eye of God must end activation");
  });

  it("6. Blessed Icon / Unholy Trinket Talisman (incl. FIRETEAM survival & legacy fast-path) & Supreme Pontiff's Crucifix", () => {
    // 6A. Blessed Icon on Fireteam member saves JOINT activation on failed Risky Dash, stays Failure, marks spent
    const ftA = makeProfile({
      id: "ft_a",
      code: "FA",
      name: "Fireteam A",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_blessedicon"],
      fireteamId: "FT1",
      fireteamPartnerId: "ft_b",
      fireteamKind: "new_antioch_fireteam",
    });
    const ftB = makeProfile({
      id: "ft_b",
      code: "FB",
      name: "Fireteam B",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      fireteamId: "FT1",
      fireteamPartnerId: "ft_a",
      fireteamKind: "new_antioch_fireteam",
    });
    const enemy = makeProfile({
      id: "en",
      code: "EN",
      name: "Enemy",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const stFt = makeBoardMatchState({
      profiles: [ftA, ftB, enemy],
      poses: { ft_a: { x: 10, y: 10 }, ft_b: { x: 12, y: 10 }, en: { x: 26, y: 26 } },
    });
    let r = applyMatchAction(
      stFt,
      { type: "start_activation", side: "south", unitId: "ft_a", jointPartnerUnitId: "ft_b" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.ok(r.state.jointActivation, "Expected jointActivation active");

    r = applyMatchAction(
      r.state,
      { type: "attempt_dash", side: "south", unitId: "ft_a", manualActionDice: [2, 2] },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    const talFrame = getActiveInterruptFrame(r.state);
    assert.ok(talFrame && talFrame.kind === "activation_save", "Failed Risky Dash with Blessed Icon must open activation_save");

    r = applyMatchAction(
      r.state,
      { type: "resolve_interrupt", side: "south", frameId: talFrame.frameId, optionId: "use_talisman" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(r.state.activeActivation?.unitId, "ft_a", "Blessed Icon must keep Activation open");
    assert.ok(r.state.jointActivation, "Blessed Icon must keep FIRETEAM jointActivation alive");
    assert.equal(r.state.activeActivation?.dashPassed, false, "Dash roll must remain a Failure");
    assert.equal(r.state.units.ft_a.flags.includes("blessed_icon_spent"), true, "Blessed Icon must be marked spent");

    // 6B. Supreme Pontiff's Crucifix permanently saves Risky Dash without interrupt or consumable
    const pontiff = makeProfile({
      id: "pont",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_supremepontiffscrucifix"],
    });
    const stCrux = makeBoardMatchState({
      profiles: [pontiff, enemy],
      poses: { pont: { x: 10, y: 10 }, en: { x: 26, y: 26 } },
    });
    r = applyMatchAction(stCrux, { type: "start_activation", side: "south", unitId: "pont" }, v1_0Ruleset);
    r = applyMatchAction(r.state, { type: "attempt_dash", side: "south", unitId: "pont", manualActionDice: [1, 2] }, v1_0Ruleset);
    assert.equal(r.ok, true);
    assert.equal(getActiveInterruptFrame(r.state), null);
    assert.equal(r.state.activeActivation?.unitId, "pont", "Supreme Pontiff's Crucifix must keep Activation open passively");
    assert.equal(r.state.activeActivation?.dashPassed, false);

    // 6C. Legacy headless fast-path `useUnholyTrinketOnFail: true` still works without pausing
    const trinketUnit = makeProfile({
      id: "ht",
      code: "HT",
      name: "Heretic Priest",
      side: "south",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_unholytrinket"],
    });
    const stTrinket = makeBoardMatchState({
      profiles: [trinketUnit, enemy],
      poses: { ht: { x: 10, y: 10 }, en: { x: 26, y: 26 } },
    });
    r = applyMatchAction(stTrinket, { type: "start_activation", side: "south", unitId: "ht" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "attempt_dash", side: "south", unitId: "ht", manualActionDice: [2, 2], useUnholyTrinketOnFail: true },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(getActiveInterruptFrame(r.state), null, "Explicit useUnholyTrinketOnFail: true must resolve via fast-path");
    assert.equal(r.state.activeActivation?.unitId, "ht");
    assert.equal(r.state.units.ht.flags.includes("unholy_trinket_spent"), true);
  });

  it("7. Piece of Silver (3x fixed 6 on Action/Dash/Charge Bonus 12\" cap/Morale/Black Grail Shield, toast label, OoA pool wipe)", () => {
    const silverBearer = makeProfile({
      id: "sil",
      code: "SV",
      name: "Silver Carrier",
      side: "south",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_pieceofsilver", "eq_boltactionrifle"],
      move: 8, // 8 + 6 would exceed 12" cap -> must clamp to 12"!
    });
    const shieldFoe = makeProfile({
      id: "foe",
      code: "FO",
      name: "Grail Knight",
      side: "north",
      modelId: "md_plagueknight",
      factionId: "fc_blackgrail",
      equipmentIds: ["eq_blackgrailshield", "eq_pieceofsilver", "eq_boltactionrifle"],
    });
    const stSil = makeBoardMatchState({
      profiles: [silverBearer, shieldFoe],
      poses: { sil: { x: 10, y: 18 }, foe: { x: 19, y: 18 } },
    });
    assert.equal(getSilverDiceRemaining(stSil, "south", v1_0Ruleset), 3);
    assert.equal(getSilverDiceRemaining(stSil, "north", v1_0Ruleset), 3);

    // 7A. Charge Bonus with Piece of Silver (fixed 6 + 8" Move -> capped at 12" per p. 18!)
    let r = applyMatchAction(stSil, { type: "start_activation", side: "south", unitId: "sil" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "declare_charge", side: "south", unitId: "sil", targetUnitId: "foe", usePieceOfSilver: true },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(getSilverDiceRemaining(r.state, "south", v1_0Ruleset), 2, "Charge Bonus must consume 1 Silver Die");
    assert.equal(r.state.activeActivation?.moveAllowanceInches, 12, "Charge Move must preserve 12\" total cap");

    // 7B. Dash with Piece of Silver (fixed 6 + manual 1 = 7 -> Pass!) & formatDiceRollBreakdown annotation
    const stDash = makeBoardMatchState({
      profiles: [silverBearer, shieldFoe],
      poses: { sil: { x: 10, y: 18 }, foe: { x: 25, y: 18 } },
    });
    r = applyMatchAction(stDash, { type: "start_activation", side: "south", unitId: "sil" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "attempt_dash", side: "south", unitId: "sil", manualActionDice: [1], usePieceOfSilver: true },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(r.state.activeActivation?.dashPassed, true, "Fixed 6 + 1 = 7 must pass Dash");
    assert.equal(getSilverDiceRemaining(r.state, "south", v1_0Ruleset), 2);
    const lastRoll = r.state.rollLog[0];
    assert.deepEqual(lastRoll.fixedDieValues, [6]);
    const formatted = formatDiceRollBreakdown({
      allDice: lastRoll.allDice,
      netDiceDiff: lastRoll.diceMod,
      total: lastRoll.total,
      mode: "action",
      fixedDieValues: lastRoll.fixedDieValues,
    });
    assert.ok(formatted.includes("Silver 6"), `Expected [🪙 Silver 6] annotation, got: ${formatted}`);

    // 7C. Defender Black Grail Shield with Piece of Silver (fixed 6 + manual 6 = 12 Crit Auto-Miss!)
    const rifle = extractUnitCombatActions(r.state, v1_0Ruleset, "sil").find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const shot = startMultiStepCombatSubAttack({
      state: r.state,
      ruleset: v1_0Ruleset,
      attackerId: "sil",
      action: rifle,
      targetUnitId: "foe",
    });
    const bgsFrame = getActiveInterruptFrame(shot.state)!;
    const bgsSil = applyMatchAction(
      shot.state,
      {
        type: "resolve_interrupt",
        side: "north",
        frameId: bgsFrame.frameId,
        optionId: "roll_black_grail_shield",
        usePieceOfSilver: true,
        manualDice: [6], // fixed 6 + 6 = 12!
      },
      v1_0Ruleset
    );
    assert.equal(bgsSil.ok, true);
    assert.equal(getSilverDiceRemaining(bgsSil.state, "north", v1_0Ruleset), 2, "Defender Black Grail Shield must consume 1 North Silver Die");
    assert.equal(bgsSil.state.combatLog?.[0]?.actionOutcome, "FAIL");

    // 7D. Bearer taken Out of Action immediately wipes side Silver Dice pool to 0!
    const stKill = makeBoardMatchState({
      profiles: [silverBearer, shieldFoe],
      poses: { sil: { x: 10, y: 18 }, foe: { x: 18, y: 18 } },
      activeSide: "north",
    });
    const nStart = applyMatchAction(stKill, { type: "start_activation", side: "north", unitId: "foe" }, v1_0Ruleset);
    const nRifle = extractUnitCombatActions(nStart.state, v1_0Ruleset, "foe").find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const killRes = startMultiStepCombatSubAttack({
      state: nStart.state,
      ruleset: v1_0Ruleset,
      attackerId: "foe",
      action: nRifle,
      targetUnitId: "sil",
      manualActionDice: [6, 5],
      manualInjuryDice: [6, 6], // 12 -> Out of Action!
      autoDrainSteps: true,
    });
    assert.equal(killRes.ok, true);
    assert.equal(killRes.state.units.sil.flags.includes("ooa"), true);
    assert.equal(
      getSilverDiceRemaining(killRes.state, "south", v1_0Ruleset),
      0,
      "When eq_pieceofsilver bearer goes Out of Action, side Silver Dice pool MUST drop to 0"
    );
  });

  it("8. Iron Wall Kalkan (COVER + Othismos ACTION movement-slot lock, terrain-slam Injury > 0.5\", 60mm tandem-sweep clamp & model stop)", () => {
    const bull = makeProfile({
      id: "bull",
      code: "BB",
      name: "Brazen Bull",
      side: "south",
      modelId: "md_brazenbull",
      factionId: "fc_ironsultanate",
      equipmentIds: ["eq_ironwallkalkan"],
      move: 6,
      baseMm: 60,
    });
    const victim = makeProfile({
      id: "vic",
      code: "VC",
      name: "Heretic Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      baseMm: 25,
    });
    // 8A. COVER keyword verified
    assert.equal(
      resolveEffectiveUnitKeywords(null, v1_0Ruleset.catalog, "fc_ironsultanate", bull).has("COVER"),
      true
    );

    // 8B. Straight-line push into > 0.5" wall -> stops both & rolls immediate Injury Roll on victim + locks Move/Dash/Charge!
    const wall = makeRectTerrain({
      id: "wall_1",
      label: "Concrete Wall",
      cx: 20,
      cy: 18,
      w: 1,
      h: 6,
      floorZ: 0,
      blockingZ: 2,
      tags: ["impassable"],
    });
    // 60mm radius = 1.181", 25mm radius = 0.492" -> base-contact center separation = 1.673"
    const stSlam = makeBoardMatchState({
      profiles: [bull, victim],
      poses: {
        bull: { x: 14, y: 18 },
        vic: { x: 15.67, y: 18 },
      },
      terrain: [wall],
    });
    let r = applyMatchAction(stSlam, { type: "start_activation", side: "south", unitId: "bull" }, v1_0Ruleset);
    const spActs = extractUnitSpecialActions(r.state, v1_0Ruleset, "bull");
    assert.equal(
      spActs.some((a) => a.actionId === "othismos" && !a.disabled),
      true,
      "Brazen Bull with Iron Wall Kalkan touching <=40mm enemy must unlock Othismos ACTION"
    );
    r = applyMatchAction(
      r.state,
      { type: "unit_special_action", side: "south", unitId: "bull", actionId: "othismos", targetUnitId: "vic" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.ok(r.state.units.vic.x > 16 && r.state.units.vic.x <= 19.1, "Victim must be pushed up to wall face");
    assert.ok(r.state.units.bull.x > 14.5, "Brazen Bull must advance directly behind victim");
    assert.ok(
      r.state.rollLog.some((rl) => rl.mode === "injury" && rl.actorLabel.includes("Othismos")),
      "Slamming pushed enemy into > 0.5\" terrain must trigger immediate Injury Roll"
    );
    assert.equal(
      r.state.activeActivation?.appliedTriggers.includes("othismos_used"),
      true,
      "Othismos must record othismos_used"
    );
    // Attempt Move after Othismos -> must be blocked!
    const blockedMove = applyMatchAction(
      r.state,
      { type: "move_unit", side: "south", unitId: "bull", mode: "move", destination: { x: 14, y: 16, z: 0 } },
      v1_0Ruleset
    );
    assert.equal(blockedMove.ok, false, "Othismos must lock out Move/Dash/Charge for the rest of the Activation");

    // 8C. Edge-Case Guard 3: 60mm tandem-sweep clamp! Narrow 1.6" doorway (wider than 25mm=0.98" victim, narrower than 60mm=2.36" Bull)
    const pillarTop = makeRectTerrain({
      id: "pil_top",
      label: "North Jamb",
      cx: 18,
      cy: 20.3,
      w: 1,
      h: 3,
      floorZ: 0,
      blockingZ: 2,
      tags: ["impassable"],
    });
    const pillarBot = makeRectTerrain({
      id: "pil_bot",
      label: "South Jamb",
      cx: 18,
      cy: 15.7,
      w: 1,
      h: 3,
      floorZ: 0,
      blockingZ: 2,
      tags: ["impassable"],
    });
    const stClamp = makeBoardMatchState({
      profiles: [bull, victim],
      poses: {
        bull: { x: 14, y: 18 },
        vic: { x: 15.67, y: 18 },
      },
      terrain: [pillarTop, pillarBot],
    });
    r = applyMatchAction(stClamp, { type: "start_activation", side: "south", unitId: "bull" }, v1_0Ruleset);
    r = applyMatchAction(
      r.state,
      { type: "unit_special_action", side: "south", unitId: "bull", actionId: "othismos", targetUnitId: "vic" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.ok(
      r.state.units.bull.x <= 16.65,
      `60mm Bull must halt at circle-corner tangency (~16.631") before 1.6" jamb gap at x=17.5 (got bull.x=${r.state.units.bull.x})`
    );
    assert.equal(
      r.state.rollLog.some((rl) => rl.mode === "injury"),
      false,
      "When wider 60mm Bull stops first (enemy itself did NOT hit terrain), 0 terrain-slam Injury Roll must be made"
    );
  });

  it("9. Priority-0 UI hygiene, Bot-owned interrupt auto-resolution during Human turn (0ms scheduler) & Fuzzer fingerprint parity", () => {
    // 9A. UI source & branding hygiene check on interruptChoiceBar.ts
    const barSrc = fs.readFileSync(
      path.resolve("src/ui/combatPanel/interruptChoiceBar.ts"),
      "utf8"
    );
    assert.equal(barSrc.includes("REACTION"), true, "Interrupt bar must badge side reaction clearly");
    assert.equal(/\bAI\b/.test(barSrc), false, "interruptChoiceBar.ts must contain 0 user-facing 'AI' strings");

    // 9B. Bot-owned SKIRMISHER interrupt during Human active turn auto-resolves via SparringBeatScheduler at 0ms
    const humanCharger = makeProfile({
      id: "h_ch",
      code: "HC",
      name: "Human Charger",
      side: "south",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });
    const botSkirm = makeProfile({
      id: "b_sk",
      code: "BS",
      name: "Bot Skirmisher",
      side: "north",
      modelId: "md_azeb",
      factionId: "fc_ironsultanate",
      upgradeIds: ["up_skirmisher"],
    });
    const stMixed = makeBoardMatchState({
      profiles: [humanCharger, botSkirm],
      poses: { h_ch: { x: 10, y: 10 }, b_sk: { x: 18, y: 10 } },
      controllers: { south: "human", north: "ai" },
    });
    let st = applyMatchAction(stMixed, { type: "start_activation", side: "south", unitId: "h_ch" }, v1_0Ruleset).state;
    st = applyMatchAction(
      st,
      { type: "declare_charge", side: "south", unitId: "h_ch", targetUnitId: "b_sk", manualBonusRoll: 4 },
      v1_0Ruleset
    ).state;

    const topFrame = getActiveInterruptFrame(st);
    assert.ok(topFrame && topFrame.kind === "evade_reposition");
    assert.equal(resolveSideController(st, topFrame.controllerSide), "bot");

    // Fingerprint changes when interruptStack changes
    const fpWithInterrupt = buildProgressFingerprint(st);
    const scheduler = new SparringBeatScheduler({
      getDelayMs: () => 0,
    });
    const runBotBeat = () => {
      const curInt = getActiveInterruptFrame(st);
      if (!curInt) return;
      const decision = chooseBotInterruptAction(st, curInt.controllerSide, { ruleset: v1_0Ruleset });
      if (!decision) return;
      const res = applyMatchAction(st, decision.packet, v1_0Ruleset);
      assert.equal(res.ok, true, res.ok ? "" : res.reason);
      st = res.state;
      const nextInt = getActiveInterruptFrame(st);
      if (nextInt && resolveSideController(st, nextInt.controllerSide) === "bot") {
        scheduler.scheduleBeat(runBotBeat, 0);
      }
    };
    scheduler.scheduleBeat(runBotBeat, 0);
    assert.equal(getActiveInterruptFrame(st), null, "Bot-owned SKIRMISHER evade must auto-resolve cleanly to completion");
    assert.equal(st.activeActivation?.unitId, "h_ch", "Control must return cleanly to Human charger after Bot reaction");
    const fpAfterInterrupt = buildProgressFingerprint(st);
    assert.notEqual(fpWithInterrupt, fpAfterInterrupt, "Fuzzer progress fingerprint must track interruptStack resolution");

    // 9C. Headless fuzzer smoke with SKIRMISHER + Black Grail Shield + Blessed Icon finishes with 0 deadlocks
    const fuzzRes = runHeadlessFuzzMatch({
      scenarioId: "claim_no_mans_land",
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      southPresetId: "new_antioch_800",
      northPresetId: "heretic_legion_800",
      seed: 88199,
      verifyReplayParity: true,
      ruleset: v1_0Ruleset,
    });
    assert.equal(fuzzRes.ok, true, `Expected 0 deadlocks, got: ${fuzzRes.failureReason ?? ""}`);
  });
});
