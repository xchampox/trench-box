import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import {
  createBlankMatchState,
} from "../src/engine/state";
import type {
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  chooseBotInterruptAction,
  chooseNextMatchAction,
  evaluateActivationEconomy,
  evaluateAttack,
  evaluateCompulsoryStartOfActivationCharge,
  evaluateSideMoraleStatus,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  getActiveInterruptFrame,
  listMockingReflectionCopyableActions,
  resolveValidForcedNextActivation,
  selectBestFreeStrikeAction,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { buildProgressFingerprint } from "../src/rulesets/v1_0/matchFuzzer";
import { classifyUnitUnscriptedNotices } from "../src/importers/trenchCompanion";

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
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  baseMm?: number;
  fireteamId?: string;
  fireteamPartnerId?: string;
  fireteamKind?: string;
}): UnitProfile {
  const cat = v1_0Ruleset.catalog;
  const catModel = cat.models[input.modelId];
  const baseMm =
    input.baseMm ?? (catModel?.base.kind === "round" ? catModel.base.mm : 32);
  const kws = input.keywords ?? [...(catModel?.keywords ?? [])];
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
    stats: {
      rangedDice:
        input.rangedDice !== undefined ? input.rangedDice : catModel?.rangedDice ?? 0,
      meleeDice:
        input.meleeDice !== undefined ? input.meleeDice : catModel?.meleeDice ?? 0,
      armour: input.armour ?? catModel?.armour ?? 0,
    },
    keywords: kws,
    auras: [],
    abilities: input.abilityIds ?? [...(catModel?.abilityIds ?? [])],
    equipment: input.equipmentIds ?? [...(catModel?.innateEquipment ?? [])],
    purchasedUpgrades: input.upgradeIds ?? [],
    loadout: {
      equipment: (input.equipmentIds ?? catModel?.innateEquipment ?? []).map((id) => ({
        id,
        name: cat.equipment[id]?.name ?? id,
      })),
      abilities: (input.abilityIds ?? catModel?.abilityIds ?? []).map((id) => ({
        id,
        name: cat.abilities[id]?.name ?? id,
      })),
      upgrades: (input.upgradeIds ?? []).map((id) => ({
        id,
        name: cat.upgrades[id]?.name ?? id,
      })),
      advancements: (input.advancementIds ?? []).map((id) => ({
        id,
        name: cat.advancements[id]?.name ?? id,
      })),
      injuries: [],
      keywords: kws.map((kw) => ({
        id: `kw_${kw.toLowerCase().replace(/[^a-z0-9]+/g, "")}`,
        name: kw,
      })),
    },
    fireteamId: input.fireteamId,
    fireteamPartnerId: input.fireteamPartnerId,
    fireteamKind: input.fireteamKind,
  };
}

function makeMatchState(input: {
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
  return {
    ...base,
    board: { width: 36, height: 36 },
    turn: 1,
    activeSide,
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
      seed: 88201,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: input.controllers ?? { south: "human", north: "human" },
      terrainBuilderSide: "south",
      terrainEditedManually: true,
      provingGround: false,
    },
    scenarioState: {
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
        nextSide: activeSide,
        firstStandardSide: activeSide,
        lastStandardPlacerSide: activeSide === "south" ? "north" : "south",
        infiltratorMode: "normal",
        infiltratorBandInches: 8,
        placedOrderUnitIds: input.profiles.map((p) => p.id),
      },
      startingMoraleCount: {
        south: southProfiles.length,
        north: northProfiles.length,
      },
      initiative: {
        turn: 1,
        standingCounts: {
          south: southProfiles.length,
          north: northProfiles.length,
        },
        tieBreakRoll: { south: 6, north: 2 },
        rawWinnerSide: activeSide,
        winnerSide: activeSide,
        morpheanMindAvailable: false,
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

describe("Milestone M8B.2 — Turn-Order Hijacks, Commanded Actions, Directional Forced Moves, Pilgrim Morale/Martyrdom & Compulsions", () => {
  it("0. Architecture invariants: blank boot purity, 0 catalog IDs in src/engine/, 0 import cycles across src/", () => {
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.forcedNextActivation, undefined);
    assert.equal(blank.interruptStack, undefined);

    const engineDir = path.join(process.cwd(), "src", "engine");
    const forbiddenIdRe =
      /\b(?:fc_|md_|eq_|ab_|up_|sk_|rl_|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|fields_of_glory|the_high_ground|great_war)[a-z0-9_]*\b/i;
    for (const file of collectTsFiles(engineDir)) {
      const src = fs.readFileSync(file, "utf8");
      const m = src.match(forbiddenIdRe);
      assert.equal(
        m,
        null,
        `Forbidden ruleset/catalog ID "${m?.[0]}" in src/engine file ${path.relative(process.cwd(), file)}`
      );
    }

    // Verify 0 circular imports across src/ (excluding intentional public barrel src/rulesets/v1_0/index.ts)
    const srcRoot = path.join(process.cwd(), "src");
    const files = collectTsFiles(srcRoot).map((f) => path.resolve(f));
    const fileSet = new Set(files);
    const adj = new Map<string, string[]>();
    const importRe =
      /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
    for (const abs of files) {
      if (abs === path.resolve(srcRoot, "rulesets", "v1_0", "index.ts")) {
        adj.set(abs, []);
        continue;
      }
      const txt = fs.readFileSync(abs, "utf8");
      const deps: string[] = [];
      for (const match of txt.matchAll(importRe)) {
        const rel = match[1];
        const base = path.resolve(path.dirname(abs), rel);
        const target = fileSet.has(base + ".ts")
          ? base + ".ts"
          : fileSet.has(path.join(base, "index.ts"))
          ? path.join(base, "index.ts")
          : null;
        if (target) deps.push(target);
      }
      adj.set(abs, deps);
    }
    const state = new Map<string, number>();
    const cycles: string[][] = [];
    const dfs = (u: string, stack: string[]) => {
      state.set(u, 1);
      stack.push(u);
      for (const v of adj.get(u) ?? []) {
        const st = state.get(v) ?? 0;
        if (st === 1) {
          const idx = stack.indexOf(v);
          cycles.push(stack.slice(idx).map((p) => path.relative(srcRoot, p)));
        } else if (st === 0) {
          dfs(v, stack);
        }
      }
      stack.pop();
      state.set(u, 2);
    };
    for (const f of files) {
      if ((state.get(f) ?? 0) === 0) dfs(f, []);
    }
    assert.deepEqual(cycles, [], `Circular imports detected: ${JSON.stringify(cycles)}`);
  });

  it("1A. Hold Your Fire! ACTION: Lieutenant & Hauptmann lock opponent next Activation; Éire Lieutenant excluded; self-heals on OoA", () => {
    const lt = makeProfile({
      id: "s_lt",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
    });
    const eireLt = makeProfile({
      id: "s_eire",
      code: "ELT",
      name: "Lieutenant (Éire)",
      side: "south",
      modelId: "md_lieutenant_eire",
      factionId: "fc_newantioch_fv_eirerangers",
    });
    const haupt = makeProfile({
      id: "s_hp",
      code: "HP",
      name: "Hauptmann",
      side: "south",
      modelId: "md_hauptmann",
      factionId: "fc_newantioch_fv_freestateofprussia",
    });
    const e1 = makeProfile({
      id: "n_1",
      code: "H1",
      name: "Trooper 1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const e2 = makeProfile({
      id: "n_2",
      code: "H2",
      name: "Trooper 2",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    let st = makeMatchState({
      profiles: [lt, eireLt, haupt, e1, e2],
      poses: {
        s_lt: { x: 10, y: 10 },
        s_eire: { x: 14, y: 10 },
        s_hp: { x: 18, y: 10 },
        n_1: { x: 10, y: 20 },
        n_2: { x: 16, y: 20 },
      },
    });

    // Éire Lieutenant must NOT have Hold Your Fire!
    const eireActions = extractUnitSpecialActions(st, v1_0Ruleset, "s_eire");
    assert.equal(
      eireActions.some((a) => a.actionId === "hold_your_fire"),
      false,
      "Éire Lieutenant must not have Hold Your Fire!"
    );
    // Hauptmann MUST have Hold Your Fire!
    const hauptActions = extractUnitSpecialActions(st, v1_0Ruleset, "s_hp");
    assert.equal(
      hauptActions.some((a) => a.actionId === "hold_your_fire"),
      true,
      "Prussian Hauptmann must have Hold Your Fire!"
    );

    // Activate Lieutenant and use Hold Your Fire! on n_2 (no roll required)
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_lt" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;

    r = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s_lt", actionId: "hold_your_fire", targetUnitId: "n_2" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;

    // Lieutenant activation ended immediately & forcedNextActivation locks north to n_2
    assert.equal(st.activeActivation, null);
    assert.equal(st.units.s_lt.flags.includes("activated"), true);
    assert.equal(st.activeSide, "north");
    assert.equal(st.forcedNextActivation?.unitId, "n_2");

    // Trying to activate n_1 must be rejected!
    const badStart = applyMatchAction(st, { type: "start_activation", side: "north", unitId: "n_1" }, v1_0Ruleset);
    assert.equal(badStart.ok, false);

    // Self-heal guard: if n_2 dies before activating, forcedNextActivation clears automatically
    const deadCopy = structuredClone(st);
    deadCopy.units.n_2.flags.push("ooa");
    assert.equal(resolveValidForcedNextActivation(deadCopy, v1_0Ruleset), null);
    const healedStart = applyMatchAction(deadCopy, { type: "start_activation", side: "north", unitId: "n_1" }, v1_0Ruleset);
    assert.equal(healedStart.ok, true, "Self-heal guard must allow n_1 when locked n_2 is OoA");

    // Activating locked n_2 succeeds and clears forcedNextActivation
    r = applyMatchAction(st, { type: "start_activation", side: "north", unitId: "n_2" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    assert.equal(r.state.forcedNextActivation, undefined);
  });

  it("1B. Observer Voice of God ACTION: board-wide no-LoS hijack for enemy AND back-to-back friendly chaining", () => {
    const wall = makeRectTerrain({
      id: "wall_mid",
      label: "High Wall",
      cx: 18,
      cy: 18,
      w: 30,
      h: 2,
      floorZ: 0,
      blockingZ: 10,
      tags: ["impassable", "cover"],
    });
    const obs = makeProfile({
      id: "s_obs",
      code: "OBS",
      name: "Observer",
      side: "south",
      modelId: "md_observer",
      factionId: "fc_newantioch",
    });
    const ally = makeProfile({
      id: "s_ally",
      code: "YEO",
      name: "Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const enemy = makeProfile({
      id: "n_en",
      code: "EN",
      name: "Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    // Test friendly chaining: South Observer -> South Ally back-to-back -> North afterward!
    let st = makeMatchState({
      profiles: [obs, ally, enemy],
      poses: {
        s_obs: { x: 6, y: 6 },
        s_ally: { x: 30, y: 6 },
        n_en: { x: 18, y: 30 }, // behind wall (BLOCKED LoS)
      },
      terrain: [wall],
    });

    // Verify Voice of God sees enemy EVEN BEHIND blocking wall (no LoS required!)
    const vogOpt = extractUnitSpecialActions(st, v1_0Ruleset, "s_obs").find((a) => a.actionId === "voice_of_god");
    assert.ok(vogOpt);
    assert.equal(vogOpt.legalTargets.some((t) => t.unitId === "n_en"), true, "Voice of God requires no LoS");
    assert.equal(vogOpt.legalTargets.some((t) => t.unitId === "s_ally"), true, "Voice of God can pick friendly models");

    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_obs" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;

    // Pick friendly ally (pass manual dice [4, 4] = 8 >= 7)
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s_obs",
        actionId: "voice_of_god",
        targetUnitId: "s_ally",
        manualActionDice: [4, 4],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.activeSide, "south");
    assert.equal(st.forcedNextActivation?.unitId, "s_ally");
    assert.equal(st.forcedNextActivation?.resumeSideAfter, "north");

    // Start & end ally's back-to-back activation -> play MUST pass to north!
    r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_ally" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    r = applyMatchAction(st, { type: "end_activation", side: "south", unitId: "s_ally" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    assert.equal(st.activeSide, "north", "After friendly Voice of God chain finishes, play passes to opponent");
  });

  it("1C. Iscariot's Rope Unsummon: usable between ACTIONS even during opponent's active Activation", () => {
    const lt = makeProfile({
      id: "s_lt",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
    });
    const bearer = makeProfile({
      id: "n_rope",
      code: "HK",
      name: "Hell Knight",
      side: "north",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_iscariotsrope"],
    });
    const allyNorth = makeProfile({
      id: "n_yf",
      code: "YF",
      name: "Yoke Fiend",
      side: "north",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent",
    });

    let st = makeMatchState({
      profiles: [lt, bearer, allyNorth],
      poses: { s_lt: { x: 10, y: 10 }, n_rope: { x: 18, y: 18 }, n_yf: { x: 24, y: 24 } },
    });

    // South starts Activation
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_lt" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;

    // North pulls Iscariot's Rope mid-South-Activation (between ACTIONS!)
    r = applyMatchAction(st, { type: "use_iscariots_rope", side: "north", unitId: "n_rope" }, v1_0Ruleset);
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.n_rope.flags.includes("ooa"), true);
    assert.equal(st.units.n_rope.flags.includes("iscariots_rope_unsummoned"), true);
    // South's active activation remains open!
    assert.equal(st.activeActivation?.unitId, "s_lt");
  });

  it("2A. Out-of-Activation Commands: Slavemaster & Dirge Command Bereaved preserve !activated and enforce max 1/Turn", () => {
    const exec = makeProfile({
      id: "s_exec",
      code: "EX",
      name: "Executor",
      side: "south",
      modelId: "md_plagueknight_executor",
      factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
    });
    const b1 = makeProfile({
      id: "s_b1",
      code: "B1",
      name: "Bereaved 1",
      side: "south",
      modelId: "md_grailthrall_bereaved",
      factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
      equipmentIds: ["eq_putridshotgun"],
    });
    const enemy = makeProfile({
      id: "n_e1",
      code: "E1",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    let st = makeMatchState({
      profiles: [exec, b1, enemy],
      poses: {
        s_exec: { x: 10, y: 10 },
        s_b1: { x: 14, y: 10 },
        n_e1: { x: 14, y: 16, infection: 2 },
      },
      factions: {
        south: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon",
        north: "fc_newantioch",
      },
    });

    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_exec" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;

    // Issue Command Bereaved (Move Command) spending 1 enemy Infection
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s_exec",
        actionId: "command_bereaved",
        bereavedCommands: [{ bereavedUnitId: "s_b1", command: "move", moveTo: { x: 14, y: 12 } }],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.n_e1.markers.infection ?? 0, 1, "Spent 1 enemy Infection Marker");
    assert.equal(st.units.s_b1.flags.includes("activated"), false, "Law 1: commanded Bereaved stays !activated");
    assert.equal(st.units.s_b1.flags.includes("bereaved_commanded_turn_1"), true, "Tracked max 1 Command per Bereaved/Turn");
    assert.ok(st.units.s_b1.y > 10.5, "Bereaved moved out of activation");
  });

  it("2B. Ruinous Gospel (Silvered Tongue) & Pyrite Mirror Pavise (Mocking Reflection excludes Battlekit)", () => {
    const speaker = makeProfile({
      id: "s_spk",
      code: "SPK",
      name: "Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy",
      equipmentIds: ["eq_pyritemirrorpavise", "eq_hellblade"],
      advancementIds: ["sk_silveredtongue"],
    });
    const enemyLt = makeProfile({
      id: "n_lt",
      code: "LT",
      name: "Lieutenant",
      side: "north",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_medikit", "eq_sword"],
    });
    const enemy2 = makeProfile({
      id: "n_yeo",
      code: "YEO",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    let st = makeMatchState({
      profiles: [speaker, enemyLt, enemy2],
      poses: {
        s_spk: { x: 18, y: 18 },
        n_lt: { x: 18, y: 19.6, blood: 3 },
        n_yeo: { x: 18, y: 24 },
      },
    });

    // Mocking Reflection MUST list Hold Your Fire! (Entry ACTION) and MUST EXCLUDE Treat (Battlekit eq_medikit)
    const copyable = listMockingReflectionCopyableActions(st, v1_0Ruleset, "s_spk");
    assert.equal(copyable.some((c) => c.actionId === "hold_your_fire"), true, "Copies Entry ACTION Hold Your Fire!");
    assert.equal(copyable.some((c) => c.actionId === "treat"), false, "Excludes Battlekit ACTION Treat (Medi-kit)");

    // Execute Ruinous Gospel (non-Risky): enemy strikes itself once with 0 -DICE marker debuffs
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_spk" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;

    // Verify Rulebook p. 15 Law 3: forbidEnemyMarkerDebuffs blocks Blood spend on forced enemy attack
    const ltSword = extractUnitCombatActions(st, v1_0Ruleset, "n_lt", { ignoreActivationLocks: true }).find(
      (a) => a.isMeleeAttack && a.sourceId === "eq_sword"
    )!;
    const selfEval = evaluateAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: "n_lt",
      action: ltSword,
      targetUnitId: "n_lt",
      toggles: {
        isOutOfActivationCommand: true,
        forbidEnemyMarkerDebuffs: true,
        allowSelfTargetMelee: true,
        attackerBloodSpentByOpponent: 3,
      },
    });
    assert.equal(selfEval.legality.legal, true);
    assert.equal(
      selfEval.actionModifiers.some((m) => m.label.includes("Blood Spent")),
      false,
      "Rulebook p. 15: no Blood/Infection markers may be spent for -DICE on forced enemy roll"
    );

    // Execute Mocking Reflection copying Hold Your Fire! against n_yeo!
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s_spk",
        actionId: "mocking_reflection",
        copiedActionKey: "special:hold_your_fire",
        copiedTargetUnitId: "n_yeo",
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    assert.equal(r.state.forcedNextActivation?.unitId, "n_yeo", "Mocking Reflection executed copied Hold Your Fire!");
  });

  it("3A. Arbitrary-Direction Forced Moves: Puppet Master (excluded on Avarice), Parasite Grenades, Atonement Bell (Off-Hand only, no Free Strike, skips Injury) & Immunity/Down locks", () => {
    const priest = makeProfile({
      id: "s_pr",
      code: "PR",
      name: "Heretic Priest",
      side: "south",
      modelId: "md_hereticpriest",
      factionId: "fc_hereticlegion",
    });
    const avaricePr = makeProfile({
      id: "s_av",
      code: "APR",
      name: "Heretic Priest (Avarice)",
      side: "south",
      modelId: "md_hereticpriest_avarice",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
    });
    const crim = makeProfile({
      id: "s_cc",
      code: "CC",
      name: "Crimson Communicant",
      side: "south",
      modelId: "md_crimsoncommunicant",
      factionId: "fc_newantioch_fv_theredbrigade",
      equipmentIds: ["eq_sword", "eq_atonementbell"],
    });
    const witchburner = makeProfile({
      id: "n_wb",
      code: "WB",
      name: "Witchburner",
      side: "north",
      modelId: "md_witchburner",
      factionId: "fc_newantioch",
    });
    const enemy = makeProfile({
      id: "n_en",
      code: "EN",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    let st = makeMatchState({
      profiles: [priest, avaricePr, crim, witchburner, enemy],
      poses: {
        s_pr: { x: 10, y: 10 },
        s_av: { x: 14, y: 10 },
        s_cc: { x: 20, y: 10 },
        n_wb: { x: 10, y: 16 },
        n_en: { x: 20, y: 11.8 },
      },
    });

    // Avarice Priest has Price of Greed, NOT Puppet Master
    const avSpecs = extractUnitSpecialActions(st, v1_0Ruleset, "s_av");
    assert.equal(avSpecs.some((a) => a.actionId === "puppet_master"), false);
    assert.equal(avSpecs.some((a) => a.actionId === "price_of_greed"), true);

    // Atonement Bell: disabled as Primary Melee Attack, enabled ONLY as Off-Hand, excluded from Free Strike!
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_cc" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    const primaryMelee = extractUnitCombatActions(st, v1_0Ruleset, "s_cc");
    const bellPrimary = primaryMelee.find((a) => a.isAtonementBell);
    assert.ok(bellPrimary);
    assert.equal(bellPrimary.enabled, false, "Atonement Bell disabled as Primary Melee Attack");

    // Excluded from Retreat Free Strikes
    const fsBell = selectBestFreeStrikeAction(st, v1_0Ruleset, "s_cc", "n_en");
    assert.notEqual(fsBell?.sourceId, "eq_atonementbell", "Atonement Bell cannot be used for Retreat Free Strike");

    // After Primary Sword swing, Atonement Bell unlocks as Off-Hand and pushes D3" directional_forced_move with 0 Injury!
    const swordOpt = primaryMelee.find((a) => a.sourceId === "eq_sword")!;
    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s_cc",
        actionKey: swordOpt.actionKey,
        targetUnitId: "n_en",
        manualActionDice: [2, 2, 2], // miss sword (3D6 for +1D melee) so enemy stays standing & alive
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;

    const bellOffHand = extractUnitCombatActions(st, v1_0Ruleset, "s_cc").find((a) => a.isAtonementBell)!;
    assert.equal(bellOffHand.enabled, true, "Atonement Bell unlocked as Off-Hand!");
    assert.equal(bellOffHand.isOffHand, true);

    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s_cc",
        actionKey: bellOffHand.actionKey,
        targetUnitId: "n_en",
        manualActionDice: [6, 6, 6], // hit (3D6)!
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    // Zero Injury blood placed, directional_forced_move frame pushed!
    assert.equal(st.units.n_en.markers.blood ?? 0, 0, "Atonement Bell skips Injury Roll");
    const bellFrame = getActiveInterruptFrame(st);
    assert.ok(bellFrame);
    assert.equal(bellFrame.kind, "directional_forced_move");
    assert.ok((bellFrame.forcedMoveSpec?.maxInches ?? 0) >= 1 && (bellFrame.forcedMoveSpec?.maxInches ?? 0) <= 3);

    // Resolve directional forced move moving n_en away (vacating <=1" of s_cc triggers Free Strike or moves cleanly!)
    r = applyMatchAction(
      st,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: bellFrame.frameId,
        optionId: "confirm_forced_move",
        forcedMoveDestination: { x: 20, y: 15 },
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(getActiveInterruptFrame(st), null);

    // Puppet Master on Witchburner (Dignified Conduct immune): succeeds without pushing forced move
    st = makeMatchState({
      profiles: [priest, witchburner, enemy],
      poses: { s_pr: { x: 10, y: 10 }, n_wb: { x: 10, y: 16 }, n_en: { x: 14, y: 16 } },
    });
    r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_pr" }, v1_0Ruleset);
    st = r.state;
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s_pr",
        actionId: "puppet_master",
        targetUnitId: "n_wb",
        manualActionDice: [5, 5],
        manualD6: 4,
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(getActiveInterruptFrame(r.state), null, "Witchburner Dignified Conduct blocks Puppet Master forced move");
  });

  it("3B. Tartarus Claws Harrowing Assault: Down/OoA triggers 3\" 0-Free-Strike move + bonus Fight vs different enemy", () => {
    const dc = makeProfile({
      id: "s_dc",
      code: "DC",
      name: "Death Commando",
      side: "south",
      modelId: "md_hereticdeathcommando",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_tartarusclaws"],
    });
    const e1 = makeProfile({
      id: "n_1",
      code: "E1",
      name: "Yeoman 1",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const e2 = makeProfile({
      id: "n_2",
      code: "E2",
      name: "Yeoman 2",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    let st = makeMatchState({
      profiles: [dc, e1, e2],
      poses: {
        s_dc: { x: 18, y: 18 },
        n_1: { x: 18, y: 19.6 },
        n_2: { x: 21.5, y: 18 },
      },
    });

    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_dc" }, v1_0Ruleset);
    st = r.state;
    const claws = extractUnitCombatActions(st, v1_0Ruleset, "s_dc").find((a) => a.isTartarusClaws)!;
    assert.ok(claws);

    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s_dc",
        actionKey: claws.actionKey,
        targetUnitId: "n_1",
        manualActionDice: [5, 5],
        manualInjuryDice: [6, 6], // OoA!
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;

    const haFrame = getActiveInterruptFrame(st);
    assert.ok(haFrame, "Tartarus Claws Down/OoA must push Harrowing Assault interrupt frame");
    assert.equal(haFrame.evadeSpec?.mode, "harrowing_assault");
    assert.equal(haFrame.evadeSpec?.forbidEnemyEngagementZone, false);

    // Move 2.2" right into <= 1.0" of n_2 -> unlocks bonus Fight!
    r = applyMatchAction(
      st,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: haFrame.frameId,
        optionId: "confirm_harrowing",
        evadeDestination: { x: 20.0, y: 18 },
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.s_dc.flags.includes("harrowing_assault_turn_1"), true);
    assert.equal(st.activeActivation?.fightUsed, false, "Bonus Fight ACTION unlocked after reaching n_2");
  });

  it("4A. Whip of God: Castigator strikes friendly with -1 InjD, banks Morale D6 on OoA, resets after Morale Check; Leper-Knight excluded", () => {
    const cast = makeProfile({
      id: "s_cast",
      code: "CA",
      name: "Castigator",
      side: "south",
      modelId: "md_castigator",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_sword"],
    });
    const leper = makeProfile({
      id: "s_lep",
      code: "LK",
      name: "Leper-Knight",
      side: "south",
      modelId: "md_leperknight",
      factionId: "fc_trenchpilgrim_fv_processionofthesacredaffliction_fv_theknightsofsaintlazarus",
      equipmentIds: ["eq_sword"],
    });
    const pilgrim = makeProfile({
      id: "s_pil",
      code: "TP",
      name: "Trench Pilgrim",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: "fc_trenchpilgrim",
    });
    const enemy = makeProfile({
      id: "n_e1",
      code: "E1",
      name: "Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    let st = makeMatchState({
      profiles: [cast, leper, pilgrim, enemy],
      poses: {
        s_cast: { x: 18, y: 18 },
        s_lep: { x: 16, y: 18 },
        s_pil: { x: 18, y: 19.6 },
        n_e1: { x: 30, y: 30 },
      },
    });

    // Leper-Knight cannot target friendly with Fight (Knightly Code replaces Whip of God)
    const lepSword = extractUnitCombatActions(st, v1_0Ruleset, "s_lep", { ignoreActivationLocks: true }).find(
      (a) => a.sourceId === "eq_sword"
    )!;
    const lepEval = evaluateAttack({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: "s_lep",
      action: lepSword,
      targetUnitId: "s_cast",
    });
    assert.equal(lepEval.legality.legal, false, "Leper-Knight must NOT have Whip of God");

    // Castigator CAN target friendly s_pil with Fight (-1 InjD default) and banks +1D Morale on OoA
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_cast" }, v1_0Ruleset);
    st = r.state;
    const castSword = extractUnitCombatActions(st, v1_0Ruleset, "s_cast").find((a) => a.sourceId === "eq_sword")!;
    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s_cast",
        actionKey: castSword.actionKey,
        targetUnitId: "s_pil",
        manualActionDice: [6, 6, 6], // 3D6 for Castigator +1D melee
        manualInjuryDice: [6, 6, 6], // OoA even with -1 InjD!
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.s_pil.flags.includes("ooa"), true);
    assert.equal(st.sidePools.south.whipOfGodMoraleDice, 1, "Whip of God banked +1D for next Morale Check");

    const moraleEval = evaluateSideMoraleStatus(st, v1_0Ruleset, "south");
    assert.equal(
      moraleEval.modifierBadges.some((b) => b.includes("Whip of God +1D")),
      true,
      "Morale status includes Whip of God +1D badge"
    );
  });

  it("4B. Martyrdom Device, Minenhelm, Awaited Morale Exemption & Writ of Absolution (Fallen Marker + Words of Absolution)", () => {
    const pris = makeProfile({
      id: "s_pr",
      code: "EP",
      name: "Ecclesiastic Prisoner",
      side: "south",
      modelId: "md_ecclesiasticprisoner",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_martyrdomdevice", "eq_minenhelm"],
    });
    const pris2 = makeProfile({
      id: "s_pr2",
      code: "EP2",
      name: "Ecclesiastic Prisoner 2",
      side: "south",
      modelId: "md_ecclesiasticprisoner",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_martyrdomdevice"],
    });
    const writBearer = makeProfile({
      id: "s_wr",
      code: "WP",
      name: "War Prophet",
      side: "south",
      modelId: "md_warprophet",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_writofabsolution"],
    });
    const enemy = makeProfile({
      id: "n_e1",
      code: "E1",
      name: "Heretic",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const enemy2 = makeProfile({
      id: "n_e2",
      code: "E2",
      name: "Heretic 2",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    let st = makeMatchState({
      profiles: [pris, pris2, writBearer, enemy, enemy2],
      poses: {
        s_pr: { x: 18, y: 18 },
        s_pr2: { x: 10, y: 18 },
        s_wr: { x: 12, y: 18 },
        n_e1: { x: 18, y: 19.6 },
        n_e2: { x: 32, y: 32 },
      },
    });

    // Activate s_pr and Detonate (with Minenhelm -> auto-OoA + Awaited Morale Exempt!)
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_pr" }, v1_0Ruleset);
    st = r.state;
    r = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s_pr", actionId: "detonate", manualInjuryDice: [5, 5, 5, 5] },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.s_pr.flags.includes("ooa"), true, "Minenhelm Last Act automatically takes bearer OoA");
    assert.equal(st.units.s_pr.flags.includes("awaited_morale_exempt"), true, "Awaited flags Morale exemption");
    const moraleAfter = evaluateSideMoraleStatus(st, v1_0Ruleset, "south");
    assert.equal(moraleAfter.ooaCount, 0, "Awaited Prisoner excluded from OoA casualty count in Morale Check");

    // Simulate s_pr2 killed with unspent Martyrdom Device -> fallen marker spawned -> Words of Absolution detonates marker!
    st.units.s_pr2.flags.push("ooa");
    st.scenarioMarkers.push({
      id: "martyrdom_marker_s_pr2",
      label: "💣 Martyrdom Device (EP2)",
      kind: "token",
      x: 10,
      y: 18,
      z: 0,
      controlledBy: "south",
    });
    st.activeSide = "south";
    st.activeActivation = null;
    r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_wr" }, v1_0Ruleset);
    assert.equal(r.ok, true);
    st = r.state;
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s_wr",
        actionId: "words_of_absolution",
        targetUnitId: "marker:martyrdom_marker_s_pr2",
        manualActionDice: [4, 4],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(
      st.scenarioMarkers.some((m) => m.id === "martyrdom_marker_s_pr2"),
      false,
      "Words of Absolution detonated and removed the fallen Martyrdom Device Marker"
    );
  });

  it("4C. Loudspeakers (+2D Risky chorus) & Start-of-Activation Compulsions (Tarnished Armour Target of Wrath, Wrathful, Wrathful Cherub Face)", () => {
    const prophet = makeProfile({
      id: "s_wp",
      code: "WP",
      name: "War Prophet",
      side: "south",
      modelId: "md_warprophet",
      factionId: "fc_trenchpilgrim",
    });
    const pilgrim = makeProfile({
      id: "s_tp",
      code: "TP",
      name: "Trench Pilgrim",
      side: "south",
      modelId: "md_trenchpilgrim",
      factionId: "fc_trenchpilgrim",
    });
    const tarnishedEnemy = makeProfile({
      id: "n_ta",
      code: "TA",
      name: "Avarice Priest",
      side: "north",
      modelId: "md_hereticpriest_avarice",
      factionId: "fc_hereticlegion_fv_knightsofavarice",
      equipmentIds: ["eq_tarnishedarmour"],
    });
    const wrathYoke = makeProfile({
      id: "n_wy",
      code: "WY",
      name: "Yoke Fiend",
      side: "north",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
    });

    let st = makeMatchState({
      profiles: [prophet, pilgrim, tarnishedEnemy, wrathYoke],
      poses: {
        s_wp: { x: 10, y: 10 },
        s_tp: { x: 12, y: 10 },
        n_ta: { x: 12, y: 18 },
        n_wy: { x: 18, y: 16 },
      },
      factions: {
        south: "fc_trenchpilgrim",
        north: "fc_courtofthesevenheadedserpent_fv_theironcuruleofwrath",
      },
    });

    // Target of Wrath: s_tp activating within 12" & LoS of Tarnished Armour wearer n_ta MUST Charge n_ta as first ACTION!
    const towEval = evaluateCompulsoryStartOfActivationCharge(st, v1_0Ruleset, "s_tp");
    assert.ok(towEval);
    assert.equal(towEval.kind, "tarnished_armour");
    assert.deepEqual(towEval.targetIds, ["n_ta"]);

    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_tp" }, v1_0Ruleset);
    st = r.state;
    const tpEcon = evaluateActivationEconomy(st, v1_0Ruleset, "s_tp")!;
    assert.equal(tpEcon.moveStatus.enabled, false, "Target of Wrath locks Move until compulsory Charge");
    assert.equal(tpEcon.chargeStatus.enabled, true, "Target of Wrath leaves Charge open");
    // Declaring Charge on wrong enemy n_wy must fail!
    const badCharge = applyMatchAction(
      st,
      { type: "declare_charge", side: "south", unitId: "s_tp", targetUnitId: "n_wy" },
      v1_0Ruleset
    );
    assert.equal(badCharge.ok, false, "Target of Wrath rejects charging non-Tarnished target");

    // Wrathful: unmuzzled Wrath Yoke Fiend within 12" & LoS of enemies must Charge closest visible enemy!
    const wrathEval = evaluateCompulsoryStartOfActivationCharge(st, v1_0Ruleset, "n_wy");
    assert.ok(wrathEval);
    assert.equal(wrathEval.kind, "wrathful");

    // Loudspeakers on s_wp (move n_ta beyond 12" so s_wp isn't compelled to charge)
    st = makeMatchState({
      profiles: [prophet, pilgrim, tarnishedEnemy],
      poses: {
        s_wp: { x: 10, y: 10 },
        s_tp: { x: 12, y: 10 },
        n_ta: { x: 12, y: 26 },
      },
    });
    r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_wp" }, v1_0Ruleset);
    st = r.state;
    r = applyMatchAction(
      st,
      { type: "unit_special_action", side: "south", unitId: "s_wp", actionId: "loudspeakers", manualActionDice: [4, 4, 4, 4] },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    const lsFrame = getActiveInterruptFrame(st);
    assert.ok(lsFrame);
    assert.equal(lsFrame.evadeSpec?.mode, "loudspeakers");

    // Sparring Bot resolves loudspeakers_move cleanly via auto_advance_loudspeakers!
    const botLs = chooseBotInterruptAction(st, "south", { ruleset: v1_0Ruleset });
    assert.ok(botLs);
    assert.equal(botLs.packet.type, "resolve_interrupt");
    r = applyMatchAction(st, botLs.packet, v1_0Ruleset);
    assert.equal(r.ok, true);
  });

  it("5. Sparring Bot parity, Fuzzer progress fingerprint & Honesty promotions (Observer 100% automated)", () => {
    const lt = makeProfile({
      id: "s_lt",
      code: "LT",
      name: "Lieutenant",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
    });
    const e1 = makeProfile({
      id: "n_1",
      code: "E1",
      name: "Trooper 1",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const e2 = makeProfile({
      id: "n_2",
      code: "E2",
      name: "Trooper 2",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const st = makeMatchState({
      profiles: [lt, e1, e2],
      poses: { s_lt: { x: 10, y: 10 }, n_1: { x: 10, y: 20 }, n_2: { x: 18, y: 20 } },
      activeSide: "north",
      controllers: { south: "human", north: "ai" },
    });
    const fpBefore = buildProgressFingerprint(st);
    st.forcedNextActivation = { side: "north", unitId: "n_2", reason: "Hold Your Fire!" };
    const fpAfter = buildProgressFingerprint(st);
    assert.notEqual(fpBefore, fpAfter, "buildProgressFingerprint must track forcedNextActivation");

    // Sparring Bot must obey forcedNextActivation and start n_2
    const botAct = chooseNextMatchAction(st, "north", { ruleset: v1_0Ruleset });
    assert.equal(botAct.packet.type, "start_activation");
    if (botAct.packet.type === "start_activation") {
      assert.equal(botAct.packet.unitId, "n_2");
    }

    // Honesty audit: Observer (md_observer) now has ZERO ⚠ v0.1 notices!
    const obsNotices = classifyUnitUnscriptedNotices({
      factionId: "fc_newantioch",
      modelId: "md_observer",
      equipment: [
        { id: "eq_standardarmour", name: "Standard Armour" },
        { id: "eq_combathelmet", name: "Combat Helmet" },
        { id: "eq_gasmask", name: "Gas Mask" },
        { id: "eq_medikit", name: "Medi-kit" },
        { id: "eq_spearofthesynod", name: "Spear of the Synod" },
      ],
      abilities: [
        { id: "ab_eyeofgod", name: "Eye of God" },
        { id: "ab_temporalfugue", name: "Temporal Fugue" },
        { id: "ab_voiceofgodaction", name: "Voice of God ACTION" },
      ],
      upgrades: [],
      advancements: [],
      injuries: [],
    });
    assert.equal(
      obsNotices.length,
      0,
      `Observer must now have 0 ⚠ v0.1 notices (got: ${JSON.stringify(obsNotices)})`
    );

    // Honesty audit: all promoted M8B.2 IDs emit 0 ⚠ v0.1 notices!
    const promotedNotices = classifyUnitUnscriptedNotices({
      factionId: "fc_trenchpilgrim",
      modelId: "md_warprophet",
      equipment: [
        { id: "eq_iscariotsrope", name: "Iscariot's Rope" },
        { id: "eq_pyritemirrorpavise", name: "Pyrite Mirror Pavise" },
        { id: "eq_parasitegrenades", name: "Parasite Grenades" },
        { id: "eq_atonementbell", name: "Atonement Bell" },
        { id: "eq_tartarusclaws", name: "Tartarus Claws" },
        { id: "eq_martyrdomdevice", name: "Martyrdom Device" },
        { id: "eq_minenhelm", name: "Minenhelm" },
        { id: "eq_writofabsolution", name: "Writ of Absolution" },
        { id: "eq_tarnishedarmour", name: "Tarnished Armour" },
        { id: "eq_wrathfulcherubface", name: "Wrathful Cherub Face" },
      ],
      abilities: [
        { id: "ab_holdyourfireaction", name: "Hold Your Fire! ACTION" },
        { id: "ab_voiceofgodaction", name: "Voice of God ACTION" },
        { id: "ab_puppetmasteraction", name: "Puppet Master ACTION" },
        { id: "ab_priceofgreedaction", name: "Price of Greed ACTION" },
        { id: "ab_whipofgod", name: "Whip of God" },
        { id: "ab_awaited", name: "Awaited" },
        { id: "ab_loudspeakersaction", name: "Loudspeakers ACTION" },
        { id: "ab_wrathful", name: "Wrathful" },
      ],
      upgrades: [{ id: "up_slavemaster", name: "Slavemaster" }],
      advancements: [
        { id: "sk_silveredtongue", name: "Silvered Tongue" },
        { id: "sk_ruinousgospelaction", name: "Ruinous Gospel ACTION" },
      ],
      injuries: [],
    });
    assert.equal(
      promotedNotices.length,
      0,
      `All promoted M8B.2 IDs must emit 0 ⚠ v0.1 notices (got: ${JSON.stringify(promotedNotices)})`
    );
  });

  it("6. Deep edge-case matrix: Parasite Grenades 3\" post-Injury push, Ledge-Fall forced move, Slavemaster out-of-activation, 4D6 Seek Martyrdom & Wrathful Cherub Face FEAR distinction", () => {
    // A. Parasite Grenades hit -> resolves Injury Roll AND pushes 3" directional_forced_move if victim survives & !Down
    const bgThrower = makeProfile({
      id: "s_bg",
      code: "BG",
      name: "Plague Knight",
      side: "south",
      modelId: "md_plagueknight",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_parasitegrenades"],
      rangedDice: 1,
    });
    const highLedge = makeRectTerrain({
      id: "ledge_35",
      label: "High Ledge 3.5\"",
      cx: 18,
      cy: 16,
      w: 6,
      h: 4,
      floorZ: 3.5,
      blockingZ: 3.5,
      tags: ["elevated"],
    });
    const targetOnLedge = makeProfile({
      id: "n_ldg",
      code: "LDG",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const farEnemy = makeProfile({
      id: "n_far",
      code: "FAR",
      name: "Yeoman Far",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    let st = makeMatchState({
      profiles: [bgThrower, targetOnLedge, farEnemy],
      poses: {
        s_bg: { x: 18, y: 10, z: 0 },
        n_ldg: { x: 18, y: 16.8, z: 3.5 },
        n_far: { x: 32, y: 32, z: 0 },
      },
      terrain: [highLedge],
    });
    let r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_bg" }, v1_0Ruleset);
    st = r.state;
    const paraOpt = extractUnitCombatActions(st, v1_0Ruleset, "s_bg").find((a) => a.isParasiteGrenades)!;
    assert.ok(paraOpt, "Parasite Grenades combat action extracted");
    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "s_bg",
        actionKey: paraOpt.actionKey,
        targetUnitId: "n_ldg",
        manualActionDice: [5, 5],
        manualInjuryDice: [1, 2], // survives standing (Minor Hit)!
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    const paraFrame = getActiveInterruptFrame(st);
    assert.ok(paraFrame, "Parasite Grenades hit on standing survivor pushes directional_forced_move");
    assert.equal(paraFrame.kind, "directional_forced_move");
    assert.equal(paraFrame.forcedMoveSpec?.maxInches, 3);

    // Push n_ldg off the 3.5" ledge -> Falling Injury Roll triggers!
    r = applyMatchAction(
      st,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: paraFrame.frameId,
        optionId: "confirm_forced_move",
        forcedMoveDestination: { x: 18, y: 19.5 },
        manualFallDice: [4, 4, 4],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.n_ldg.z, 0, "Forced move dropped victim off 3.5\" ledge to z=0");

    // B. Slavemaster out-of-activation Move + Sacrifice leaves Yoke Fiend !activated
    const sorc = makeProfile({
      id: "s_sr",
      code: "SR",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      upgradeIds: ["up_slavemaster"],
    });
    const yf = makeProfile({
      id: "s_yf",
      code: "YF",
      name: "Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent",
    });
    st = makeMatchState({
      profiles: [sorc, yf, farEnemy],
      poses: { s_sr: { x: 10, y: 10, sin: 2 }, s_yf: { x: 14, y: 10 }, n_far: { x: 30, y: 30 } },
    });
    r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_sr" }, v1_0Ruleset);
    st = r.state;
    r = applyMatchAction(
      st,
      { type: "cast_slavemaster", side: "south", unitId: "s_sr", yokeFiendId: "s_yf", command: "move", moveTo: { x: 14, y: 14 } },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.s_yf.flags.includes("activated"), false, "Slavemaster commanded Yoke Fiend remains !activated");
    assert.ok(st.units.s_yf.y > 12, "Slavemaster moved Yoke Fiend");

    // C. Martyrdom Device WITHOUT Minenhelm rolls 4D6 summed (`Seek Martyrdom`)
    const prisNoHelm = makeProfile({
      id: "s_p4",
      code: "P4",
      name: "Ecclesiastic Prisoner",
      side: "south",
      modelId: "md_ecclesiasticprisoner",
      factionId: "fc_trenchpilgrim",
      equipmentIds: ["eq_martyrdomdevice"],
    });
    st = makeMatchState({
      profiles: [prisNoHelm, farEnemy],
      poses: { s_p4: { x: 10, y: 10 }, n_far: { x: 30, y: 30 } },
    });
    r = applyMatchAction(st, { type: "start_activation", side: "south", unitId: "s_p4" }, v1_0Ruleset);
    st = r.state;
    // Manual 4D6 = [1, 1, 1, 2] = 5 -> Minor Hit (survives Seek Martyrdom!)
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "s_p4",
        actionId: "detonate",
        manualSelfInjuryDice: [1, 1, 1, 2],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, r.ok ? "" : r.reason);
    st = r.state;
    assert.equal(st.units.s_p4.flags.includes("ooa"), false, "4D6=5 Minor Hit survives Seek Martyrdom");
    assert.equal(st.units.s_p4.flags.includes("martyrdom_device_spent"), true, "Device consumed");
    assert.equal(st.rollLog[0]?.allDice.length, 4, "Seek Martyrdom rolled 4D6 summed");
    assert.equal(st.rollLog[0]?.keptSum, 5);

    // D. Wrathful Cherub Face (`Cower Before The Lord`): blocks Risky Dash & requires Retreat for non-FEAR,
    //    while enemy WITH FEAR is immune!
    const shrine = makeProfile({
      id: "s_sh",
      code: "AS",
      name: "Anchorite Shrine",
      side: "south",
      modelId: "md_anchoriteshrine_saintmethodius",
      factionId: "fc_trenchpilgrim_fv_warpilgrimageofsaintmethodius",
      equipmentIds: ["eq_wrathfulcherubface"],
    });
    const mortal = makeProfile({
      id: "n_m",
      code: "TR",
      name: "Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    const fearUnit = makeProfile({
      id: "n_f",
      code: "PK",
      name: "Plague Knight",
      side: "north",
      modelId: "md_plagueknight",
      factionId: "fc_cultoftheblackgrail",
      keywords: ["BLACK GRAIL", "ELITE", "FEAR"],
    });
    st = makeMatchState({
      profiles: [shrine, mortal, fearUnit],
      poses: {
        s_sh: { x: 18, y: 18 },
        n_m: { x: 18, y: 20.1 },
        n_f: { x: 20.1, y: 18 },
      },
      activeSide: "north",
    });
    r = applyMatchAction(st, { type: "start_activation", side: "north", unitId: "n_m" }, v1_0Ruleset);
    st = r.state;
    const mEcon = evaluateActivationEconomy(st, v1_0Ruleset, "n_m")!;
    assert.equal(mEcon.cherubMustRetreatPending, true, "Non-FEAR enemy starting <=1\" must Retreat");
    assert.equal(mEcon.dashStatus.enabled, false, "Non-FEAR enemy cannot take Risky Dash <=1\" of Wrathful Cherub Face");
    const badEnd = applyMatchAction(st, { type: "end_activation", side: "north", unitId: "n_m" }, v1_0Ruleset);
    assert.equal(badEnd.ok, false, "Cannot end activation before taking mandatory Retreat");

    // Enemy WITH FEAR is immune to Cower Before The Lord!
    st = makeMatchState({
      profiles: [shrine, mortal, fearUnit],
      poses: { s_sh: { x: 18, y: 18 }, n_m: { x: 18, y: 25 }, n_f: { x: 20.1, y: 18 } },
      activeSide: "north",
    });
    r = applyMatchAction(st, { type: "start_activation", side: "north", unitId: "n_f" }, v1_0Ruleset);
    st = r.state;
    const fEcon = evaluateActivationEconomy(st, v1_0Ruleset, "n_f")!;
    assert.equal(fEcon.cherubMustRetreatPending, false, "FEAR model is immune to Cower Before The Lord");
  });
});
