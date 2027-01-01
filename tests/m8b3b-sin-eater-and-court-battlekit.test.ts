import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  collectMatchStateUnitLoSOccluders,
  isUnitNonBlocking,
  isUnitOutOfAction,
  isUnitStowed,
} from "../src/engine/geometry";
import { peekInterruptFrame } from "../src/engine/interruptStack";
import {
  convertStowedUnitsToOoAOnMatchEnd,
  scoreTurnObjectivesAndAdvance,
} from "../src/engine/matchLoop";
import { createBlankMatchState, validateAndNormalizeMatchState } from "../src/engine/state";
import type {
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
  UnitState,
} from "../src/engine/types";
import {
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  chooseBotInterruptAction,
  chooseNextMatchAction,
  countStandingForInitiative,
  COURT_SCRIPTED_IDS,
  COURT_SIN_FACTION_IDS,
  evaluateActivationEconomy,
  evaluateRendTheWorldLine,
  evaluateSideMoraleStatus,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  findStowedUnitInCarrier,
  getScenarioDescriptor,
  isPromotedGluttonySinEater,
  listLyingKnifeCopyableKeywords,
  listUnitKnownSpells,
  MERCENARIES_SCRIPTED_IDS,
  MERCENARIES_UNSCRIPTED_QUIP_IDS,
  resolveEffectiveUnitKeywords,
  resolveGoeticFuelPool,
  resolveUnitGoeticSlotsAndChoices,
  validateWarbandRoster,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { runHeadlessFuzzMatch } from "../src/rulesets/v1_0/matchFuzzer";

/* ============================================================================
 * Helpers
 * ========================================================================== */

function makeProfile(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  baseMm?: number;
  move?: number;
  meleeDice?: number | null;
  rangedDice?: number | null;
  armour?: number;
  keywords?: string[];
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  ducats?: number;
  glory?: number;
}): UnitProfile {
  const catModel = v1_0Ruleset.catalog.models[opts.modelId];
  const baseMm =
    opts.baseMm ??
    (catModel?.base.kind === "round" ? catModel.base.mm : 32);
  const equipment = (opts.equipmentIds ?? []).map((eid) => {
    const eq = v1_0Ruleset.catalog.equipment[eid];
    return {
      id: eid,
      name: eq?.name ?? eid,
      type: eq?.equipType ?? eq?.type ?? undefined,
    };
  });
  const upgrades = (opts.upgradeIds ?? []).map((uid) => {
    const up = v1_0Ruleset.catalog.upgrades[uid];
    return { id: uid, name: up?.name ?? uid };
  });
  const abilities = (opts.abilityIds ?? []).map((aid) => {
    const ab = v1_0Ruleset.catalog.abilities[aid];
    return { id: aid, name: ab?.name ?? aid };
  });
  const kwList = opts.keywords ?? [...(catModel?.keywords ?? [])];
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name,
    unitType: catModel?.name ?? opts.name,
    modelId: opts.modelId,
    factionId: opts.factionId,
    side: opts.side,
    base: { kind: "round", mm: baseMm },
    silhouetteHeight: catModel?.silhouetteHeight ?? 1.5,
    move: opts.move ?? catModel?.movement ?? catModel?.defaultMove ?? 6,
    fly: Boolean(catModel?.fly || catModel?.movementType === "flying"),
    keywords: kwList,
    auras: [],
    stats: {
      meleeDice:
        opts.meleeDice !== undefined
          ? opts.meleeDice
          : catModel?.meleeDice ?? 0,
      rangedDice:
        opts.rangedDice !== undefined
          ? opts.rangedDice
          : catModel?.rangedDice ?? 0,
      armour: opts.armour !== undefined ? opts.armour : catModel?.armour ?? 0,
      ...(opts.ducats !== undefined ? { costDucats: opts.ducats } : {}),
      ...(opts.glory !== undefined ? { costGlory: opts.glory } : {}),
    },
    equipment: [...(opts.equipmentIds ?? [])],
    abilities: [...(opts.abilityIds ?? [])],
    purchasedUpgrades: [...(opts.upgradeIds ?? [])],
    loadout: {
      equipment,
      abilities,
      upgrades,
      advancements: [],
      injuries: [],
      keywords: kwList.map((k) => ({ id: k, name: k })),
    },
  };
}

function makeBoard(opts: {
  southFaction?: string;
  northFaction?: string;
  scenarioId?: string;
  turn?: number;
  maxTurns?: number;
  activeSide?: Side;
  units: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    rot?: number;
    markers?: Record<string, number>;
    flags?: string[];
    stowedInUnitId?: string;
  }>;
  terrain?: TerrainPiece[];
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
}): MatchState {
  const s = createBlankMatchState(v1_0Ruleset, { width: 36, height: 36 });
  s.turn = opts.turn ?? 1;
  s.maxTurns = opts.maxTurns ?? 4;
  s.activeSide = opts.activeSide ?? "south";
  s.rosters.south.faction =
    opts.southFaction ?? COURT_SIN_FACTION_IDS.gluttony;
  s.rosters.north.faction = opts.northFaction ?? "fc_newantioch";
  s.terrain = opts.terrain ? structuredClone(opts.terrain) : [];
  s.matchConfig = {
    scenarioId: opts.scenarioId ?? "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    seed: 8302,
    archetype: "no_mans_land",
    symmetry: "rotational_180",
    ...(opts.controllers ? { controllers: opts.controllers } : {}),
  };
  s.scenarioState = {
    phase: "activation",
    startingMoraleCount: { south: 0, north: 0 },
    claimedDeeds: {},
    turnMeleeKillsByUnit: {},
    turnHistory: [],
    winner: null,
  };
  for (const entry of opts.units) {
    s.rosters[entry.profile.side].profiles.push(entry.profile);
    s.units[entry.profile.id] = {
      x: entry.x,
      y: entry.y,
      z: entry.z ?? 0,
      rot: entry.rot ?? 0,
      markers: { ...(entry.markers ?? {}) },
      flags: [...(entry.flags ?? [])],
      ...(entry.stowedInUnitId
        ? { stowedInUnitId: entry.stowedInUnitId }
        : {}),
    };
  }
  s.scenarioState.startingMoraleCount = {
    south: s.rosters.south.profiles.length,
    north: s.rosters.north.profiles.length,
  };
  return s;
}

function makeBox(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  floorZ: number,
  blockingZ: number,
  tags: string[] = []
): TerrainPiece {
  return {
    id,
    label: id,
    presetId: "custom",
    floorZ,
    blockingZ,
    tags,
    locked: true,
    points: [
      { x: x1, y: y1 },
      { x: x2, y: y1 },
      { x: x2, y: y2 },
      { x: x1, y: y2 },
    ],
  };
}

function walkTsFiles(dir: string): string[] {
  const res: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      res.push(...walkTsFiles(full));
    } else if (ent.isFile() && ent.name.endsWith(".ts")) {
      res.push(full);
    }
  }
  return res;
}

/* ============================================================================
 * 1. Architecture Guardrails: Engine Purity, Zero Cycles & Blank Boot
 * ========================================================================== */

describe("M8B.3b: Sin Eater Stomach Lifecycle (10/10 Mercenaries) & Court Active Battlekit", () => {
  it("1. Engine purity (0 catalog/scenario IDs in src/engine/**), 0 circular imports across src/**, and blank sandbox boot", () => {
    // 1A. Blank sandbox boot invariant
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);

    // 1B. Engine purity: zero catalog/faction/equipment/scenario IDs in src/engine/**
    const engineFiles = walkTsFiles(path.resolve("src/engine"));
    const forbiddenRe =
      /\b(md_sineater|eq_tenderisermaul|eq_floweroflytos|eq_petalsofbloodroses|eq_astrgaloi|eq_naamahritescourge|eq_spearofapollyon|eq_lanxciborumexquisitorum|eq_herodichammer|eq_lyingknife|eq_usurperssawwire|ab_devourtheguilty|ab_purgeaction|ab_hungerforsin|fc_courtofthesevenheadedserpent|claim_no_mans_land|hunt_for_heroes)\b/;
    for (const file of engineFiles) {
      const content = fs.readFileSync(file, "utf8");
      const m = content.match(forbiddenRe);
      assert.equal(
        m,
        null,
        `Engine file ${file} must remain 100% rules-agnostic (found "${m?.[0]}")`
      );
    }

    // 1C. Zero circular imports across src/**
    const srcFiles = walkTsFiles(path.resolve("src"));
    const fileSet = new Set(srcFiles.map((f) => path.resolve(f)));
    const adj = new Map<string, string[]>();
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      for (const m of content.matchAll(
        /^import\s+(?!type\b)[^'"]*?from\s+["'](\.[^"']+)["']/gm
      )) {
        const spec = m[1]!;
        const base = path.resolve(path.dirname(file), spec);
        const candidates = [
          base,
          `${base}.ts`,
          path.join(base, "index.ts"),
        ];
        const found = candidates.find((c) => fileSet.has(c));
        if (found) deps.push(found);
      }
      adj.set(path.resolve(file), deps);
    }
    const color = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    const stack: string[] = [];
    let cycleFound: string | null = null;
    const dfs = (u: string) => {
      if (cycleFound) return;
      color.set(u, 1);
      stack.push(u);
      for (const v of adj.get(u) ?? []) {
        const c = color.get(v) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(v);
          cycleFound = stack
            .slice(idx)
            .concat(v)
            .map((p) => path.relative(process.cwd(), p))
            .join(" -> ");
          return;
        }
        if (c === 0) dfs(v);
      }
      stack.pop();
      color.set(u, 2);
    };
    for (const f of fileSet) {
      if ((color.get(f) ?? 0) === 0) dfs(f);
    }
    assert.equal(cycleFound, null, `Circular import detected: ${cycleFound}`);

    // 1D. State sanitization strips dangling/self stowedInUnitId
    const se = makeProfile({
      id: "se",
      code: "SE",
      name: "Sin Eater",
      side: "south",
      modelId: "md_sineater",
      factionId: COURT_SIN_FACTION_IDS.gluttony,
      equipmentIds: ["eq_tenderisermaul", "eq_reinforcedarmour"],
    });
    const dirty = makeBoard({
      units: [{ profile: se, x: 10, y: 10, stowedInUnitId: "se" }],
    });
    const cleaned = validateAndNormalizeMatchState(dirty);
    assert.equal(cleaned.ok, true);
    if (cleaned.ok) {
      assert.equal(cleaned.state.units.se.stowedInUnitId, undefined);
    }
  });

  /* ============================================================================
   * 2. Sin Eater: Gluttony Promotion, Mulch, Devour, Digestion, Goetic Donors,
   *    Forced Ejection on OoA (even w/ TOUGH), Purge Ledge-Drop & End-of-Game
   * ========================================================================== */

  it("2. Sin Eater Gluttony 140D ELITE promotion, 0-3 combined Hell Knight/Sin Eater cap & Tenderiser Maul Mulch", () => {
    const gluttony = COURT_SIN_FACTION_IDS.gluttony;
    const se1 = makeProfile({
      id: "se1",
      code: "SE1",
      name: "Sin Eater 1",
      side: "south",
      modelId: "md_sineater",
      factionId: gluttony,
      equipmentIds: ["eq_tenderisermaul", "eq_reinforcedarmour", "eq_combathelmet"],
    });
    const se2 = makeProfile({
      id: "se2",
      code: "SE2",
      name: "Sin Eater 2",
      side: "south",
      modelId: "md_sineater",
      factionId: gluttony,
      equipmentIds: ["eq_tenderisermaul", "eq_reinforcedarmour", "eq_combathelmet"],
    });
    const hk1 = makeProfile({
      id: "hk1",
      code: "HK1",
      name: "Hell Knight 1",
      side: "south",
      modelId: "md_hellknight",
      factionId: gluttony,
    });
    const hk2 = makeProfile({
      id: "hk2",
      code: "HK2",
      name: "Hell Knight 2",
      side: "south",
      modelId: "md_hellknight",
      factionId: gluttony,
    });
    const pr = makeProfile({
      id: "pr",
      code: "PR",
      name: "Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: gluttony,
    });

    assert.equal(isPromotedGluttonySinEater(v1_0Ruleset.catalog, gluttony, se1), true);
    const kws = resolveEffectiveUnitKeywords(null, v1_0Ruleset.catalog, gluttony, se1);
    assert.equal(kws.has("THE COURT"), true);
    assert.equal(kws.has("ELITE"), true);
    assert.equal(kws.has("LIMITED POTENTIAL"), true);
    assert.equal(kws.has("MERCENARY"), false);

    // 1 Goetic Power slot unlocked for Gluttony Sin Eater
    const slotRep = resolveUnitGoeticSlotsAndChoices({
      state: null,
      catalog: v1_0Ruleset.catalog,
      factionId: gluttony,
      profile: se1,
    });
    assert.equal(slotRep.maxPurchasableSlots, 1);

    // 0-3 combined Hell Knights + Sin Eaters: 2 SE + 1 HK = 3 (legal), 2 SE + 2 HK = 4 (violation)
    const okRoster = validateWarbandRoster({
      ruleset: v1_0Ruleset,
      factionId: gluttony,
      profiles: [pr, se1, se2, hk1],
    });
    assert.equal(
      okRoster.rosterViolations.some((v) => /Sin Eater|Hell Knight/i.test(v)),
      false,
      `3 combined SE+HK should be legal: ${okRoster.rosterViolations.join("; ")}`
    );
    const badRoster = validateWarbandRoster({
      ruleset: v1_0Ruleset,
      factionId: gluttony,
      profiles: [pr, se1, se2, hk1, hk2],
    });
    assert.equal(
      badRoster.rosterViolations.some((v) => /at most 3 combined Hell Knights \/ Sin Eaters/i.test(v)),
      true
    );

    // Tenderiser Maul Mulch: Crushing Blow (+2 InjMod) vs Swinging Blow (ordered sweep across 2 enemies <=1")
    const yeo1 = makeProfile({
      id: "y1",
      code: "Y1",
      name: "Yeoman 1",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      baseMm: 25,
      armour: 0,
    });
    const yeo2 = makeProfile({
      id: "y2",
      code: "Y2",
      name: "Yeoman 2",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      baseMm: 25,
      armour: 0,
    });
    let st = makeBoard({
      units: [
        { profile: se1, x: 10, y: 10 },
        { profile: yeo1, x: 12.1, y: 10 },
        { profile: yeo2, x: 10, y: 12.1 },
      ],
    });
    const maulAct = extractUnitCombatActions(st, v1_0Ruleset, "se1").find(
      (a) => a.isTenderiserMaul
    )!;
    assert.ok(maulAct, "Tenderiser Maul action must be extracted");
    const crushPv = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: "se1",
      action: maulAct,
      targetUnitId: "y1",
      toggles: { tenderiserMaulMode: "crushing" },
    })!;
    const swingPv = buildCombatPreviewContext({
      state: st,
      ruleset: v1_0Ruleset,
      attackerId: "se1",
      action: maulAct,
      targetUnitId: "y1",
      toggles: { tenderiserMaulMode: "swinging" },
    })!;
    assert.equal(crushPv.targetDefense!.netInjuryOnNormal.netFlatMod, 2);
    assert.equal(swingPv.targetDefense!.netInjuryOnNormal.netFlatMod, 1);

    // Execute Swinging Blow starting with Y2 -> hits both Y2 then Y1 sequentially
    const actStart = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: "se1" },
      v1_0Ruleset
    );
    assert.equal(actStart.ok, true);
    st = actStart.state;
    const swingRes = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "south",
        unitId: "se1",
        actionKey: maulAct.actionKey,
        targetUnitId: "y2",
        toggles: { tenderiserMaulMode: "swinging" },
      },
      v1_0Ruleset
    );
    assert.equal(swingRes.ok, true);
    const triggers = swingRes.state.activeActivation?.appliedTriggers ?? [];
    assert.ok(triggers.includes("mulch_mode:swinging"));
    assert.ok(triggers.includes("mulch_hit:y2"));
    assert.ok(triggers.includes("mulch_hit:y1"));
  });

  it("3. Sin Eater Devour the Guilty, off-board isolation, Initiative/Morale as Down, REGENERATE 1, Goetic Donors, Hunger for Sin & 6-Blood Digestion bypassing TOUGH", () => {
    const gluttony = COURT_SIN_FACTION_IDS.gluttony;
    const se = makeProfile({
      id: "se",
      code: "SE",
      name: "Sin Eater",
      side: "south",
      modelId: "md_sineater",
      factionId: gluttony,
      equipmentIds: ["eq_tenderisermaul", "eq_reinforcedarmour"],
      upgradeIds: ["up_exquisitepain"],
    });
    const sorc = makeProfile({
      id: "sr",
      code: "SR",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: gluttony,
    });
    const bigEnemy = makeProfile({
      id: "big",
      code: "BG",
      name: "Mechanised 50mm",
      side: "north",
      modelId: "md_mechanisedheavyinfantry",
      factionId: "fc_newantioch",
      baseMm: 50,
    });
    const toughVictim = makeProfile({
      id: "vic",
      code: "VC",
      name: "Tough Hero",
      side: "north",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      baseMm: 32,
      keywords: ["NEW ANTIOCH", "ELITE", "TOUGH"],
    });
    const friendAlly = makeProfile({
      id: "ally",
      code: "AL",
      name: "Wretched Ally",
      side: "south",
      modelId: "md_wretched",
      factionId: gluttony,
      baseMm: 25,
    });

    let st = makeBoard({
      southFaction: gluttony,
      northFaction: "fc_newantioch",
      units: [
        { profile: se, x: 10, y: 10, markers: { blood: 2 } },
        { profile: sorc, x: 4, y: 10, markers: {} },
        { profile: bigEnemy, x: 12.2, y: 10 },
        { profile: toughVictim, x: 10, y: 12.0, markers: { blood: 5, sin: 2 } },
        { profile: friendAlly, x: 10, y: 8.1, markers: {} },
      ],
    });
    // Give toughVictim a carried scenario marker so Devour drops it on board
    st.scenarioMarkers.push({
      id: "rel_1",
      label: "Relic 1",
      kind: "relic",
      x: 10,
      y: 12.0,
      z: 0,
      controlledBy: "north",
      carriedByUnitId: "vic",
    });

    let r = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: "se" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;

    // 50mm base rejected by Devour
    const badBig = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "se",
        actionId: "devour_the_guilty",
        targetUnitId: "big",
        manualActionDice: [6, 6],
      },
      v1_0Ruleset
    );
    assert.equal(badBig.ok, false);

    // Friendly target gets non-Risky +1D (failed roll does NOT end activation!)
    const failFriendly = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "se",
        actionId: "devour_the_guilty",
        targetUnitId: "ally",
        manualActionDice: [1, 1, 1],
      },
      v1_0Ruleset
    );
    assert.equal(failFriendly.ok, true);
    assert.equal(
      failFriendly.state.activeActivation?.unitId,
      "se",
      "Failed friendly Devour is non-Risky and must NOT end Sin Eater activation"
    );

    // Enemy target is Risky -> failing ends Activation!
    const failEnemy = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "se",
        actionId: "devour_the_guilty",
        targetUnitId: "vic",
        manualActionDice: [1, 2],
      },
      v1_0Ruleset
    );
    assert.equal(failEnemy.ok, true);
    assert.equal(
      failEnemy.state.activeActivation,
      null,
      "Failed enemy Devour is Risky and must end Sin Eater activation"
    );

    // Succeeding on enemy (with 5 Blood, 2 Sin) stows it off-board & drops carried Relic!
    r = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "se",
        actionId: "devour_the_guilty",
        targetUnitId: "vic",
        manualActionDice: [5, 4],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    assert.equal(st.units.vic.stowedInUnitId, "se");
    assert.equal(isUnitStowed(st.units.vic), true);
    assert.equal(isUnitNonBlocking(st.units.vic, v1_0Ruleset.statusFlags), true);
    assert.equal(isUnitOutOfAction(st.units.vic, v1_0Ruleset.statusFlags), false);
    assert.equal(st.units.vic.markers.blood, 5);
    assert.equal(st.units.vic.markers.sin, 2);
    assert.equal(
      st.scenarioMarkers[0]!.carriedByUnitId,
      null,
      "Devoured unit must drop carried scenario items"
    );
    // Excluded from LoS occluders
    const occ = collectMatchStateUnitLoSOccluders(st, v1_0Ruleset.statusFlags);
    assert.equal(
      occ.some((o) => o.id === "vic"),
      false,
      "Stowed unit must not block 2.5D LoS"
    );
    // Counts as Down for Initiative & Morale (1 Down, 0 OoA for North)
    const initNorth = countStandingForInitiative(st, v1_0Ruleset, "north");
    assert.equal(initNorth.count, 1, "Only bigEnemy is standing; stowed vic counts as Down");
    const moraleNorth = evaluateSideMoraleStatus(st, v1_0Ruleset, "north");
    assert.equal(moraleNorth.downCount, 1);
    assert.equal(moraleNorth.ooaCount, 0);

    // Grants Sin Eater REGENERATE 1 while full
    const fullKws = resolveEffectiveUnitKeywords(st, v1_0Ruleset.catalog, gluttony, se);
    assert.equal(fullKws.has("REGENERATE 1"), true);

    // Stowed SIN donor available to Court Sorcerer via Goetic fuel pool!
    const courtPool = resolveGoeticFuelPool(st, v1_0Ruleset, "south", "sr");
    const stowedSinDonor = courtPool.donors.find(
      (d) => d.unitId === "vic" && d.donorSource === "stowed_offboard"
    );
    assert.ok(stowedSinDonor, "Stowed victim SIN must be exposed to Court Goetic casters");
    assert.equal(stowedSinDonor!.sinCount, 2);

    // Heretic Goetic Warlock can spend stowed enemy BLOOD via Goetic fuel pool!
    const gwHeretic = makeProfile({
      id: "gw",
      code: "GW",
      name: "Goetic Warlock",
      side: "south",
      modelId: "md_goeticwarlock",
      factionId: "fc_hereticlegion",
    });
    const stHeretic = structuredClone(st);
    stHeretic.rosters.south.faction = "fc_hereticlegion";
    stHeretic.rosters.south.profiles.push(gwHeretic);
    stHeretic.units.gw = { x: 6, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
    const hereticPool = resolveGoeticFuelPool(stHeretic, v1_0Ruleset, "south", "gw");
    const stowedBloodDonor = hereticPool.donors.find(
      (d) => d.unitId === "vic" && d.donorSource === "stowed_offboard" && d.markerId === "blood"
    );
    assert.ok(stowedBloodDonor, "Stowed enemy BLOOD must be exposed to Heretic Goetic Warlock");
    assert.equal(stowedBloodDonor!.sinCount, 5);

    // End Sin Eater's Turn 1 activation & re-activate on Turn 2:
    // 1) REGENERATE 1 (-1 Blood on SE: 2 -> 1)
    // 2) Hunger for Sin (+2 SIN on SE in Court warband)
    // 3) Digestion (+1 Blood on vic: 5 -> 6 -> IMMEDIATE OoA bypassing TOUGH!)
    r = applyMatchAction(
      st,
      { type: "end_activation", side: "south", unitId: "se" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    st.turn = 2;
    st.activeSide = "south";
    st.actionLog = [];
    st.units.se.flags = st.units.se.flags.filter((f) => f !== "activated");
    r = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: "se" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    assert.equal(st.units.se.markers.blood, 1, "REGENERATE 1 removed 1 Blood on Sin Eater");
    assert.equal(st.units.se.markers.sin, 2, "Hunger for Sin placed +2 SIN on Court Sin Eater");
    assert.equal(st.units.vic.flags.includes("ooa"), true, "6-Blood Digestion must take victim OoA immediately, bypassing TOUGH");
    assert.equal(st.units.vic.flags.includes("tough_spent"), false, "6-Blood Digestion bypasses TOUGH completely");
    assert.equal(st.units.vic.stowedInUnitId, undefined);
  });

  it("4. Sin Eater Forced Ejection on Out of Action Injury Table result EVEN WHEN TOUGH converts to Down, Purge ledge-drop Fall + re-Devour lock, and End-of-Game stowed -> OoA", () => {
    const gluttony = COURT_SIN_FACTION_IDS.gluttony;
    const se = makeProfile({
      id: "se",
      code: "SE",
      name: "Sin Eater",
      side: "south",
      modelId: "md_sineater",
      factionId: gluttony,
      armour: 0,
      keywords: ["THE COURT", "DEMONIC", "TOUGH"],
    });
    const vic = makeProfile({
      id: "vic",
      code: "VC",
      name: "Yeoman Victim",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      baseMm: 25,
    });
    const sniper = makeProfile({
      id: "sn",
      code: "SN",
      name: "Sniper",
      side: "north",
      modelId: "md_sniperpriest",
      factionId: "fc_newantioch",
      rangedDice: 2,
      equipmentIds: ["eq_sniperrifle"],
    });

    // 4A. Forced ejection when Sin Eater rolls Out of Action on Injury Table reduced to Down by TOUGH!
    let st = makeBoard({
      activeSide: "north",
      units: [
        { profile: se, x: 12, y: 12 },
        { profile: vic, x: 12, y: 12, stowedInUnitId: "se" },
        { profile: sniper, x: 20, y: 12 },
      ],
    });
    let r = applyMatchAction(
      st,
      { type: "start_activation", side: "north", unitId: "sn" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    const rifleAct = extractUnitCombatActions(st, v1_0Ruleset, "sn").find(
      (a) => a.sourceId === "eq_sniperrifle"
    )!;
    // Action roll [4, 4] = Hit (8); Injury roll [6, 6] = 12 (Out of Action -> TOUGH converts SE to Down!)
    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "north",
        unitId: "sn",
        actionKey: rifleAct.actionKey,
        targetUnitId: "se",
        manualActionDice: [4, 4],
        manualInjuryDice: [6, 6],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    assert.equal(st.units.se.flags.includes("tough_spent"), true, "Sin Eater spent TOUGH");
    assert.equal(st.units.se.flags.includes("down"), true, "Sin Eater reduced to Down by TOUGH");
    assert.equal(st.units.se.flags.includes("ooa"), false, "Sin Eater survived via TOUGH");
    assert.equal(
      st.units.vic.stowedInUnitId,
      undefined,
      "Devoured model MUST be forcibly ejected even when TOUGH converts OoA to Down!"
    );
    assert.equal(st.units.vic.flags.includes("down"), true, "Ejected model is placed Down");

    // 4B. Purge ACTION onto a >= 3.0" ledge drop -> triggers immediate Falling Injury & blocks same-Activation re-Devour!
    const ledgePlat = makeBox("ledge_plat", 8, 8, 12, 12, 4.0, 4.0);
    const northReserve = makeProfile({
      id: "nres",
      code: "NR",
      name: "North Reserve",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    let stPurge = makeBoard({
      activeSide: "south",
      terrain: [ledgePlat],
      units: [
        { profile: se, x: 11.0, y: 10.0, z: 4.0 },
        { profile: vic, x: 11.0, y: 10.0, z: 4.0, stowedInUnitId: "se" },
        { profile: northReserve, x: 30.0, y: 30.0, z: 0 },
      ],
    });
    r = applyMatchAction(
      stPurge,
      { type: "start_activation", side: "south", unitId: "se" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    stPurge = r.state;
    r = applyMatchAction(
      stPurge,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "se",
        actionId: "purge",
        targetPoint: { x: 12.6, y: 10.0 },
        manualFallInjuryDice: [5, 5, 5],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, `Purge off ledge should succeed: ${r.ok ? "" : r.reason}`);
    stPurge = r.state;
    assert.equal(stPurge.units.vic.stowedInUnitId, undefined);
    assert.equal(stPurge.units.vic.z, 0, "Purged model fell to z=0 floor");
    assert.ok(
      stPurge.activeActivation!.appliedTriggers.includes("purged_this_activation:vic"),
      "Purge records purged_this_activation lock"
    );
    assert.ok(
      stPurge.rollLog.some((e) => /Fall/i.test(e.actorLabel)),
      "4\" ledge Purge triggered Falling Injury Roll"
    );

    // Same-Activation re-Devour of the just-Purged model is blocked!
    const stNoFall = makeBoard({
      activeSide: "south",
      units: [
        { profile: se, x: 10, y: 10 },
        { profile: vic, x: 10, y: 10, stowedInUnitId: "se" },
      ],
    });
    let r2 = applyMatchAction(
      stNoFall,
      { type: "start_activation", side: "south", unitId: "se" },
      v1_0Ruleset
    );
    assert.equal(r2.ok, true);
    r2 = applyMatchAction(
      r2.state,
      { type: "unit_special_action", side: "south", unitId: "se", actionId: "purge" },
      v1_0Ruleset
    );
    assert.equal(r2.ok, true);
    const reDevour = applyMatchAction(
      r2.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "se",
        actionId: "devour_the_guilty",
        targetUnitId: "vic",
        manualActionDice: [6, 6],
      },
      v1_0Ruleset
    );
    assert.equal(reDevour.ok, false, "Cannot Devour a model Purged during the same Activation");

    // 4C. End-of-Game Conversion: stowed model becomes Out of Action BEFORE End-of-Game Great War VP scoring!
    const stEnd = makeBoard({
      scenarioId: "great_war",
      turn: 5,
      maxTurns: 5,
      units: [
        { profile: se, x: 10, y: 10 },
        { profile: vic, x: 10, y: 10, stowedInUnitId: "se" },
        { profile: sniper, x: 24, y: 24 },
      ],
    });
    stEnd.scenarioState!.phase = "morale";
    stEnd.scenarioState!.moralePhase = {
      turn: 5,
      orderFirstSide: "south",
      orderDecided: true,
      checkedSides: { south: true, north: true },
      passedSides: { south: true, north: true },
      turnScored: false,
    };
    const gwDesc = getScenarioDescriptor("great_war");
    const endRes = scoreTurnObjectivesAndAdvance(stEnd, v1_0Ruleset, gwDesc);
    assert.equal(endRes.ok, true);
    assert.equal(stEnd.scenarioState!.phase, "game_over");
    assert.equal(stEnd.units.vic.flags.includes("ooa"), true, "Stowed unit converted to OoA at game end");
    assert.equal(stEnd.units.vic.stowedInUnitId, undefined);
    assert.ok(stEnd.vp.south > 0, "Great War End-of-Game kill bounty awarded for stowed victim converted to OoA");
    // Direct helper check
    const converted = convertStowedUnitsToOoAOnMatchEnd(stEnd);
    assert.equal(converted.length, 0);
  });

  /* ============================================================================
   * 3. Remaining 5 Court Active Battlekit Items
   * ========================================================================== */

  it("5. Flower of Lytos reverse forced-charge preserves charger's Charge state, BLOCK & Fight unlock", () => {
    const sloth = COURT_SIN_FACTION_IDS.sloth;
    const praetor = makeProfile({
      id: "pr",
      code: "PR",
      name: "Sloth Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: sloth,
      move: 6,
      equipmentIds: ["eq_floweroflytos", "eq_sword"],
    });
    const enemy = makeProfile({
      id: "en",
      code: "EN",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      move: 6,
    });

    let st = makeBoard({
      southFaction: sloth,
      units: [
        { profile: praetor, x: 10, y: 10 },
        { profile: enemy, x: 18, y: 10 },
      ],
    });
    let r = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: "pr" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;

    // Declare Charge -> pushes Flower of Lytos interrupt frame after rolling Charge Bonus (+4)
    r = applyMatchAction(
      st,
      {
        type: "declare_charge",
        side: "south",
        unitId: "pr",
        targetUnitId: "en",
        manualBonusRoll: 4,
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    const flowerFrame = peekInterruptFrame(st);
    assert.ok(flowerFrame && flowerFrame.payload?.rule === "flower_of_lytos");

    // Accept Flower of Lytos -> charger stays at (10,10), enemy pulled right into melee contact!
    r = applyMatchAction(
      st,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: flowerFrame!.frameId,
        optionId: "use_flower_of_lytos",
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    assert.equal(st.units.pr.x, 10, "Flower of Lytos eater must NOT move");
    assert.equal(st.units.pr.flags.includes("flower_of_lytos_spent"), true, "Consumable spent");
    assert.ok(st.units.en.x < 13, `Target pulled into melee (x=${st.units.en.x})`);
    assert.equal(st.activeActivation?.movementSlot, "charge");
    assert.equal(st.activeActivation?.chargeSucceeded, true);
    assert.equal(st.activeActivation?.declaredChargeTargetId, "en");
    const econ = evaluateActivationEconomy(st, v1_0Ruleset, "pr")!;
    assert.equal(econ.fightStatus.enabled, true, "Charger can immediately Fight the pulled target");
  });

  it("6. Petals of Blood Roses shifts Ranged BLAST 1D6\" with 2.5D LoS (and misses if no LoS point exists)", () => {
    const pride = COURT_SIN_FACTION_IDS.pride;
    const shooter = makeProfile({
      id: "sh",
      code: "SH",
      name: "Grenadier",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      rangedDice: 2,
      equipmentIds: ["eq_grenades"],
    });
    const demon = makeProfile({
      id: "dm",
      code: "DM",
      name: "Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: pride,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
    });
    const wretched = makeProfile({
      id: "wr",
      code: "WR",
      name: "Wretched (Petals)",
      side: "south",
      modelId: "md_wretched",
      factionId: pride,
      equipmentIds: ["eq_petalsofbloodroses"],
    });
    const northBystander = makeProfile({
      id: "nb",
      code: "NB",
      name: "North Bystander",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    // 6A. Open board: Petals rolls 4" and shifts BLAST center 4" East onto northBystander (0 friendly hits!)
    let st = makeBoard({
      southFaction: pride,
      northFaction: "fc_newantioch",
      activeSide: "north",
      units: [
        { profile: shooter, x: 18, y: 18 },
        { profile: demon, x: 18, y: 12 },
        { profile: wretched, x: 16, y: 12 },
        { profile: northBystander, x: 22, y: 12 },
      ],
    });
    let r = applyMatchAction(
      st,
      { type: "start_activation", side: "north", unitId: "sh" },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    const grenAct = extractUnitCombatActions(st, v1_0Ruleset, "sh").find(
      (a) => a.sourceId === "eq_grenades"
    )!;
    r = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "north",
        unitId: "sh",
        actionKey: grenAct.actionKey,
        targetUnitId: "dm",
        manualActionDice: [5, 5],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    st = r.state;
    const petalsFrame = peekInterruptFrame(st);
    assert.ok(
      petalsFrame && petalsFrame.payload?.rule === "petals_of_blood_roses",
      "Petals of Blood Roses interrupt must trigger before Injury Rolls"
    );
    assert.equal(petalsFrame!.controllerSide, "south");

    // Accept & shift exact 4" East onto (22, 12) where northBystander stands!
    r = applyMatchAction(
      st,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: petalsFrame!.frameId,
        optionId: "use_petals",
        manualDice: [4],
        shiftPoint: { x: 22, y: 12, z: 0 },
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true, `Petals shift failed: ${r.ok ? "" : r.reason}`);
    st = r.state;
    // Demon at (18,12) was saved from BLAST 2", while North bystander at (22,12) was hit!
    const lastLog = st.combatLog?.[0];
    assert.ok(lastLog);
    assert.equal(
      lastLog!.targets.some((t) => t.unitId === "dm"),
      false,
      "Shifted BLAST 2\" at (22,12) must no longer hit Hell Knight at (18,12)"
    );
    assert.equal(
      lastLog!.targets.some((t) => t.unitId === "nb"),
      true,
      "Shifted BLAST 2\" at (22,12) must now hit North Bystander at (22,12)"
    );

    // 6B. Boxed-in room where ALL points at exact 6" lack 2.5D LoS to original target -> outright MISS!
    const walls: TerrainPiece[] = [
      makeBox("w_north", 8, 15, 28, 22, 0, 12, ["impassable"]),
      makeBox("w_south", 8, 2, 28, 9, 0, 12, ["impassable"]),
      makeBox("w_west", 8, 2, 14, 22, 0, 12, ["impassable"]),
      makeBox("w_east", 22, 2, 28, 22, 0, 12, ["impassable"]),
    ];
    let stBox = makeBoard({
      southFaction: pride,
      northFaction: "fc_newantioch",
      activeSide: "north",
      terrain: walls,
      units: [
        { profile: shooter, x: 18, y: 14 },
        { profile: demon, x: 18, y: 11.5 },
        { profile: wretched, x: 16, y: 11.5 },
      ],
    });
    r = applyMatchAction(
      stBox,
      { type: "start_activation", side: "north", unitId: "sh" },
      v1_0Ruleset
    );
    stBox = r.state;
    const grenBox = extractUnitCombatActions(stBox, v1_0Ruleset, "sh").find(
      (a) => a.sourceId === "eq_grenades"
    )!;
    r = applyMatchAction(
      stBox,
      {
        type: "declare_attack",
        side: "north",
        unitId: "sh",
        actionKey: grenBox.actionKey,
        targetUnitId: "dm",
        manualActionDice: [5, 5],
      },
      v1_0Ruleset
    );
    stBox = r.state;
    const boxFrame = peekInterruptFrame(stBox)!;
    assert.equal(boxFrame.payload?.rule, "petals_of_blood_roses");
    r = applyMatchAction(
      stBox,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: boxFrame.frameId,
        optionId: "use_petals",
        manualDice: [6],
      },
      v1_0Ruleset
    );
    assert.equal(r.ok, true);
    assert.equal(r.state.combatLog?.[0]?.actionOutcome, "FAIL", "No legal 6\" LoS shift -> treat BLAST as MISS");
    assert.equal(r.state.combatLog?.[0]?.targets.length, 0);
  });

  it("7. Astrágaloi (eq_astrgaloi) Tempt Fate ACTION opponent 2D6 bets (<7 / =7 / >7) & once-per-game lock", () => {
    const lust = COURT_SIN_FACTION_IDS.lust;
    const runBet = (
      bet: "bet_under_7" | "bet_exact_7" | "bet_over_7",
      dice: [number, number]
    ) => {
      const pr = makeProfile({
        id: "pr",
        code: "PR",
        name: "Lust Praetor",
        side: "south",
        modelId: "md_praetor",
        factionId: lust,
        equipmentIds: ["eq_astrgaloi"],
      });
      const en = makeProfile({
        id: "en",
        code: "EN",
        name: "Yeoman",
        side: "north",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
      });
      let st = makeBoard({
        southFaction: lust,
        units: [
          { profile: pr, x: 10, y: 10 },
          { profile: en, x: 14, y: 10 },
        ],
      });
      st = applyMatchAction(
        st,
        { type: "start_activation", side: "south", unitId: "pr" },
        v1_0Ruleset
      ).state;
      const tf = applyMatchAction(
        st,
        {
          type: "unit_special_action",
          side: "south",
          unitId: "pr",
          actionId: "tempt_fate",
          targetUnitId: "en",
        },
        v1_0Ruleset
      );
      assert.equal(tf.ok, true);
      const frame = peekInterruptFrame(tf.state)!;
      assert.equal(frame.controllerSide, "north");
      assert.equal(frame.payload?.rule, "astragaloi_bet");
      const res = applyMatchAction(
        tf.state,
        {
          type: "resolve_interrupt",
          side: "north",
          frameId: frame.frameId,
          optionId: bet,
          manualDice: dice,
        },
        v1_0Ruleset
      );
      assert.equal(res.ok, true);
      return res.state;
    };

    // Note: Praetor gains +1 SIN on Activation via Totemic, so baseline SIN before Tempt Fate is 1!
    // <7 correct (sum 5): +1 Sin on caster (1 -> 2), target stays standing
    const s1 = runBet("bet_under_7", [2, 3]);
    assert.equal(s1.units.pr.markers.sin, 2);
    assert.equal(s1.units.en.flags.includes("down"), false);
    assert.equal(s1.units.pr.flags.includes("astragaloi_spent"), true);

    // <7 wrong (sum 9): +1 Sin on caster (1 -> 2) AND target goes Down
    const s2 = runBet("bet_under_7", [4, 5]);
    assert.equal(s2.units.pr.markers.sin, 2);
    assert.equal(s2.units.en.flags.includes("down"), true);

    // =7 correct (sum 7): +1 Blessing on target, 0 extra Sin on caster (remains 1 from Totemic)
    const s3 = runBet("bet_exact_7", [3, 4]);
    assert.equal(s3.units.pr.markers.sin ?? 0, 1);
    assert.equal(s3.units.en.markers.blessing, 1);
    assert.equal(s3.units.en.flags.includes("down"), false);

    // =7 wrong (sum 8): +3 Sin on caster (1 -> 4) AND target goes Down
    const s4 = runBet("bet_exact_7", [4, 4]);
    assert.equal(s4.units.pr.markers.sin, 4);
    assert.equal(s4.units.en.flags.includes("down"), true);

    // Once-per-game lock on subsequent turn
    s1.activeActivation = null;
    s1.turn = 2;
    s1.units.pr.flags = s1.units.pr.flags.filter((f) => f !== "activated");
    const nextStart = applyMatchAction(
      s1,
      { type: "start_activation", side: "south", unitId: "pr" },
      v1_0Ruleset
    );
    const secondUse = applyMatchAction(
      nextStart.state,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "pr",
        actionId: "tempt_fate",
        targetUnitId: "en",
      },
      v1_0Ruleset
    );
    assert.equal(secondUse.ok, false, "Astrágaloi is strictly once per game");
  });

  it("8. Naamahrite Scourge opponent-controlled interrupt (IGNORE ARMOUR + Minor->No Effect vs +1 SIN) & Spear of Apollyon Rend the World", () => {
    const lust = COURT_SIN_FACTION_IDS.lust;
    const pr = makeProfile({
      id: "pr",
      code: "PR",
      name: "Lust Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: lust,
      meleeDice: 2,
      equipmentIds: ["eq_naamahritescourge"],
    });
    const knight = makeProfile({
      id: "kn",
      code: "KN",
      name: "Armoured Knight",
      side: "north",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      armour: -2,
    });

    const runScourge = (choice: "ignore_armour" | "grant_sin", injDice: [number, number]) => {
      let st = makeBoard({
        southFaction: lust,
        units: [
          { profile: pr, x: 10, y: 10 },
          { profile: knight, x: 12.0, y: 10 },
        ],
      });
      st = applyMatchAction(
        st,
        { type: "start_activation", side: "south", unitId: "pr" },
        v1_0Ruleset
      ).state;
      const act = extractUnitCombatActions(st, v1_0Ruleset, "pr").find(
        (a) => a.isNaamahriteScourge
      )!;
      const hitRes = applyMatchAction(
        st,
        {
          type: "declare_attack",
          side: "south",
          unitId: "pr",
          actionKey: act.actionKey,
          targetUnitId: "kn",
          manualActionDice: [5, 5],
          manualInjuryDice: injDice,
        },
        v1_0Ruleset
      );
      assert.equal(hitRes.ok, true);
      const frame = peekInterruptFrame(hitRes.state)!;
      assert.equal(frame.controllerSide, "north");
      assert.equal(frame.payload?.rule, "naamahrite_scourge");
      const res = applyMatchAction(
        hitRes.state,
        {
          type: "resolve_interrupt",
          side: "north",
          frameId: frame.frameId,
          optionId: choice,
        },
        v1_0Ruleset
      );
      assert.equal(res.ok, true);
      return res.state;
    };

    // Note: Praetor gains +1 SIN on Activation via Totemic (baseline = 1).
    // Option A: IGNORE ARMOUR + Minor Hit -> No Effect (2+2 +1 InjMod = 5 -> Minor Hit -> No Effect; only SHRAPNEL +1 Blood!)
    const sOptA = runScourge("ignore_armour", [2, 2]);
    assert.equal(sOptA.units.pr.markers.sin ?? 0, 1, "No extra SIN granted on Option A (remains 1 from Totemic)");
    assert.equal(sOptA.combatLog?.[0]?.targets[0]?.outcome, "NO_EFFECT");
    assert.equal(sOptA.units.kn.markers.blood, 1, "Minor Hit converted to No Effect; only SHRAPNEL +1 Blood placed");

    // Option B: Grant +1 SIN to attacker (Armour -2 kept: 2+2 +1 -2 = 3 -> No Effect; +1 SIN on pr -> 2)
    const sOptB = runScourge("grant_sin", [2, 2]);
    assert.equal(sOptB.units.pr.markers.sin, 2, "+1 SIN placed on attacker (1 Totemic + 1 Scourge = 2)");

    // 8B. Spear of Apollyon — Rend the World ACTION (replaces Fight, 12" 1mm LoS line, mandatory >=1 D6 on self)
    const wrath = COURT_SIN_FACTION_IDS.wrath;
    const wrathPr = makeProfile({
      id: "wpr",
      code: "WP",
      name: "Wrath Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: wrath,
      equipmentIds: ["eq_spearofapollyon"],
    });
    const e1 = makeProfile({
      id: "e1",
      code: "E1",
      name: "Target 1",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const e2 = makeProfile({
      id: "e2",
      code: "E2",
      name: "Target 2",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    let stSpear = makeBoard({
      southFaction: wrath,
      units: [
        { profile: wrathPr, x: 10, y: 10, markers: { sin: 3 } },
        { profile: e1, x: 14, y: 10 },
        { profile: e2, x: 18, y: 10 },
      ],
    });
    const lineCheck = evaluateRendTheWorldLine({
      state: stSpear,
      ruleset: v1_0Ruleset,
      actorId: "wpr",
      targetPoint: { x: 20, y: 10, z: 0 },
    });
    assert.equal(lineCheck.ok, true);
    assert.equal(lineCheck.touchedModels.length, 3, "Line touches wielder + E1 + E2");

    stSpear = applyMatchAction(
      stSpear,
      { type: "start_activation", side: "south", unitId: "wpr" },
      v1_0Ruleset
    ).state;

    // Reject pairing that omits the attacking wielder!
    const badPair = applyMatchAction(
      stSpear,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "wpr",
        actionId: "rend_the_world",
        targetPoint: { x: 20, y: 10, z: 0 },
        sinCount: 2,
        manualActionDice: [1, 5],
        dicePairings: [
          { unitId: "e1", dieIndex: 0 },
          { unitId: "e2", dieIndex: 1 },
        ],
      },
      v1_0Ruleset
    );
    assert.equal(badPair.ok, false, "Must enforce >=1 rolled D6 paired with attacking wielder");

    // Valid pairing: lowest die (1) -> self, highest dice (5, 4) -> E1, E2; consumes fightUsed!
    const okRend = applyMatchAction(
      stSpear,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "wpr",
        actionId: "rend_the_world",
        targetPoint: { x: 20, y: 10, z: 0 },
        sinCount: 3,
        manualActionDice: [1, 5, 4],
        dicePairings: [
          { unitId: "wpr", dieIndex: 0 },
          { unitId: "e1", dieIndex: 1 },
          { unitId: "e2", dieIndex: 2 },
        ],
      },
      v1_0Ruleset
    );
    assert.equal(okRend.ok, true);
    assert.equal(okRend.state.units.wpr.markers.sin ?? 0, 1, "Spent 3 SIN (started with 3 + 1 Totemic = 4 -> 1 left)");
    assert.equal(okRend.state.units.wpr.markers.blood, 1);
    assert.equal(okRend.state.units.e1.markers.blood, 5);
    assert.equal(okRend.state.units.e2.markers.blood, 4);
    assert.equal(okRend.state.activeActivation?.fightUsed, true, "Rend the World replaces Fight ACTION");
  });

  /* ============================================================================
   * 4. Court Variant Gear Sweep: Lanx, Herodic Hammer, Lying Knife, Saw-Wire
   * ========================================================================== */

  it("9. Court Variant Gear Sweep: Lanx Ciborum Exquisitorum, Herodic Hammer, Lying Knife & Usurper's Saw-Wire", () => {
    // 9A. Lanx Ciborum Exquisitorum: REGENERATE 6 + 8" Risky aura + Activation 3" forced pull
    const gluttony = COURT_SIN_FACTION_IDS.gluttony;
    const lanxBearer = makeProfile({
      id: "lb",
      code: "LB",
      name: "Gluttony Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: gluttony,
      equipmentIds: ["eq_lanxciborumexquisitorum"],
    });
    const mortalEnemy = makeProfile({
      id: "me",
      code: "ME",
      name: "Mortal Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const demonicEnemy = makeProfile({
      id: "de",
      code: "DE",
      name: "Enemy Demon",
      side: "north",
      modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.wrath,
      keywords: ["THE COURT", "DEMONIC", "ELITE"],
    });
    let stLanx = makeBoard({
      southFaction: gluttony,
      units: [
        { profile: lanxBearer, x: 10, y: 10, markers: { blood: 5 } },
        { profile: mortalEnemy, x: 16, y: 10 },
        { profile: demonicEnemy, x: 16, y: 13 },
      ],
    });
    // Enemy mortal within 8" has forced Risky rolls; enemy DEMONIC is immune
    const rifleAct = extractUnitCombatActions(stLanx, v1_0Ruleset, "me").find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const mortalPv = buildCombatPreviewContext({
      state: stLanx,
      ruleset: v1_0Ruleset,
      attackerId: "me",
      action: rifleAct,
      targetUnitId: "lb",
    })!;
    assert.equal(mortalPv.isRisky, true, "Lanx turns mortal enemy Success Rolls within 8\" Risky");

    // Activating Lanx bearer: REGENERATE 6 clears all 5 Blood & pulls mortalEnemy 3" closer (x: 16 -> ~13), leaving demonicEnemy untouched!
    const actLanx = applyMatchAction(
      stLanx,
      { type: "start_activation", side: "south", unitId: "lb" },
      v1_0Ruleset
    );
    assert.equal(actLanx.ok, true);
    assert.equal(actLanx.state.units.lb.markers.blood ?? 0, 0, "Lanx REGENERATE 6 removed 5 Blood");
    assert.ok(actLanx.state.units.me.x <= 13.1, `Mortal enemy pulled 3" closer (x=${actLanx.state.units.me.x})`);
    assert.equal(actLanx.state.units.de.x, 16, "DEMONIC model immune to Lanx pull");

    // 9B. Herodic Hammer: Beneath Me (+1 InjD vs fewer Ducats, excluding pure Glory) + Press Down bonus 2nd attack (max 1 chain)
    const greed = COURT_SIN_FACTION_IDS.greed;
    const greeder = makeProfile({
      id: "gr",
      code: "GR",
      name: "Greed Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: greed,
      meleeDice: 2,
      ducats: 150,
      equipmentIds: ["eq_herodichammer"],
    });
    const cheapTroop = makeProfile({
      id: "ct",
      code: "CT",
      name: "Cheap Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      baseMm: 25,
      ducats: 35,
    });
    const gloryMerc = makeProfile({
      id: "gm",
      code: "GM",
      name: "Observer",
      side: "north",
      modelId: "md_observer",
      factionId: "fc_newantioch",
      baseMm: 32,
      ducats: 0,
      glory: 5,
    });
    let stHerodic = makeBoard({
      southFaction: greed,
      units: [
        { profile: greeder, x: 10, y: 10 },
        { profile: cheapTroop, x: 12.0, y: 10 },
        { profile: gloryMerc, x: 10, y: 12.0 },
      ],
    });
    const hammerAct = extractUnitCombatActions(stHerodic, v1_0Ruleset, "gr").find(
      (a) => a.isHerodicHammer
    )!;
    const cheapPv = buildCombatPreviewContext({
      state: stHerodic,
      ruleset: v1_0Ruleset,
      attackerId: "gr",
      action: hammerAct,
      targetUnitId: "ct",
    })!;
    assert.ok(
      cheapPv.targetDefense!.injuryModifiers.some((m) => /Beneath Me/i.test(m.label) && m.value === 1),
      "Herodic Hammer Beneath Me grants +1 InjD vs cheaper Ducat target"
    );
    const gloryPv = buildCombatPreviewContext({
      state: stHerodic,
      ruleset: v1_0Ruleset,
      attackerId: "gr",
      action: hammerAct,
      targetUnitId: "gm",
    })!;
    assert.equal(
      gloryPv.targetDefense!.injuryModifiers.some((m) => /Beneath Me/i.test(m.label)),
      false,
      "Pure-Glory model excluded from Ducat Beneath Me comparison"
    );

    // Press Down: hit surviving non-ELITE <=32mm -> pushes interrupt -> 2nd attack does NOT generate a 3rd!
    stHerodic = applyMatchAction(
      stHerodic,
      { type: "start_activation", side: "south", unitId: "gr" },
      v1_0Ruleset
    ).state;
    const h1 = applyMatchAction(
      stHerodic,
      {
        type: "declare_attack",
        side: "south",
        unitId: "gr",
        actionKey: hammerAct.actionKey,
        targetUnitId: "ct",
        manualActionDice: [5, 5],
        manualInjuryDice: [1, 1, 1],
      },
      v1_0Ruleset
    );
    assert.equal(h1.ok, true);
    const pressFrame = peekInterruptFrame(h1.state)!;
    assert.equal(pressFrame.payload?.rule, "herodic_press_down");
    const h2 = applyMatchAction(
      h1.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: pressFrame.frameId,
        optionId: "press_down_attack",
        manualDice: [5, 5],
      },
      v1_0Ruleset
    );
    assert.equal(h2.ok, true);
    assert.equal(
      peekInterruptFrame(h2.state)?.payload?.rule === "herodic_press_down",
      false,
      "2nd Press Down attack must NOT chain into a 3rd attack"
    );

    // 9C. Lying Knife (Mercurial Blade) & Usurper's Saw-Wire (De-Coronate once/game +2 InjD & +2 SIN on OoA)
    const envy = COURT_SIN_FACTION_IDS.envy;
    const envyHk = makeProfile({
      id: "ehk",
      code: "HK",
      name: "Envy Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: envy,
      baseMm: 40,
      meleeDice: 2,
      equipmentIds: ["eq_lyingknife", "eq_usurperssawwire"],
    });
    const enemyElite = makeProfile({
      id: "ee",
      code: "EE",
      name: "Enemy Lieutenant",
      side: "north",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      baseMm: 32,
      armour: 0,
      keywords: ["NEW ANTIOCH", "ELITE"],
      equipmentIds: ["eq_greatsword", "eq_hellblade"],
    });
    let stEnvy = makeBoard({
      southFaction: envy,
      units: [
        { profile: envyHk, x: 10, y: 10 },
        { profile: enemyElite, x: 12.0, y: 10, flags: ["tough_spent"] },
      ],
    });
    const copyable = listLyingKnifeCopyableKeywords(v1_0Ruleset.catalog, enemyElite);
    assert.ok(
      copyable.some((c) => c.keyword === "FIRE" || c.keyword === "CRITICAL"),
      "Lying Knife discovers Melee Weapon keywords on target"
    );
    const knifeAct = extractUnitCombatActions(stEnvy, v1_0Ruleset, "ehk").find(
      (a) => a.isLyingKnife
    )!;
    const knifePv = buildCombatPreviewContext({
      state: stEnvy,
      ruleset: v1_0Ruleset,
      attackerId: "ehk",
      action: knifeAct,
      targetUnitId: "ee",
      toggles: { lyingKnifeCopiedKeyword: "FIRE" },
    })!;
    assert.equal(knifePv.action.parsed.hasFire, true, "Lying Knife copied FIRE keyword onto attack");

    // Usurper's Saw-Wire De-Coronate vs ELITE -> +2 INJURY DICE, +2 SIN on OoA, once/game spent!
    stEnvy = applyMatchAction(
      stEnvy,
      { type: "start_activation", side: "south", unitId: "ehk" },
      v1_0Ruleset
    ).state;
    const sawAct = extractUnitCombatActions(stEnvy, v1_0Ruleset, "ehk").find(
      (a) => a.isUsurpersSawWire
    )!;
    assert.ok(sawAct, "Usurper's Saw-Wire De-Coronate Fight option extracted");
    const sawPv = buildCombatPreviewContext({
      state: stEnvy,
      ruleset: v1_0Ruleset,
      attackerId: "ehk",
      action: sawAct,
      targetUnitId: "ee",
    })!;
    assert.ok(
      sawPv.targetDefense!.injuryModifiers.some((m) => /De-Coronate/i.test(m.label) && m.value === 2),
      "De-Coronate adds +2 INJURY DICE vs ELITE target"
    );
    const sawHit = applyMatchAction(
      stEnvy,
      {
        type: "declare_attack",
        side: "south",
        unitId: "ehk",
        actionKey: sawAct.actionKey,
        targetUnitId: "ee",
        manualActionDice: [5, 5],
        manualInjuryDice: [6, 6, 5, 4],
      },
      v1_0Ruleset
    );
    assert.equal(sawHit.ok, true);
    assert.equal(sawHit.state.units.ee.flags.includes("ooa"), true);
    assert.equal(sawHit.state.units.ehk.markers.sin, 2, "Bitterly Unsatisfying grants +2 SIN on OoA");
    assert.equal(sawHit.state.units.ehk.flags.includes("usurpers_sawwire_spent"), true, "Spent once/game");
  });

  /* ============================================================================
   * 5. Honesty Allowlists, 12-Warband Delta, Sparring Bot & Replay-Parity Fuzzer
   * ========================================================================== */

  it("10. Honesty allowlist promotions, 12-warband ⚠ v0.1 notice delta, Sparring Bot & Replay-Parity Fuzzer", () => {
    // 10A. Sin Eater promoted (10/10 Mercenaries live); Court Battlekit promoted (only up_undocreation parked)
    for (const id of [
      "eq_tenderisermaul",
      "ab_mulch",
      "ab_devourtheguiltyaction",
      "ab_devourtheguilty",
      "ab_purgeaction",
      "ab_purge",
      "ab_hungerforsin",
      "eq_floweroflytos",
      "eq_petalsofbloodroses",
      "eq_astrgaloi",
      "eq_naamahritescourge",
      "eq_spearofapollyon",
      "eq_lanxciborumexquisitorum",
      "eq_herodichammer",
      "eq_lyingknife",
      "eq_usurperssawwire",
    ]) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(id),
        true,
        `${id} must be promoted into FULLY_SCRIPTED_IN_MATCH_IDS`
      );
    }
    assert.equal(MERCENARIES_SCRIPTED_IDS.includes("ab_devourtheguiltyaction"), true);
    assert.equal(MERCENARIES_UNSCRIPTED_QUIP_IDS.has("ab_devourtheguiltyaction"), false);
    assert.equal(COURT_SCRIPTED_IDS.includes("eq_spearofapollyon"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_undocreation"), false);

    // 10B. Verify 12-warband campaign fixture ⚠ v0.1 notice telemetry (skipped cleanly if local fixtures absent)
    const fixtureDir = path.resolve("tests/fixtures/campaign");
    if (fs.existsSync(fixtureDir)) {
      const fixtureFiles = fs
        .readdirSync(fixtureDir)
        .filter((f) => f.endsWith(".json"))
        .sort();
      let totalNotices = 0;
      for (const f of fixtureFiles) {
        const raw = fs
          .readFileSync(path.join(fixtureDir, f), "utf8")
          .replace(/^\uFEFF/, "");
        const imp = parseTrenchCompanionWarband(raw, v1_0Ruleset);
        assert.equal(imp.ok, true, `Fixture ${f} must parse`);
        if (imp.ok) {
          totalNotices += imp.warband.unscriptedNoticeCount;
        }
      }
      console.log(
        `[M8B.3b Honesty Telemetry] ${fixtureFiles.length} warband fixtures scanned -> ${totalNotices} total ⚠ v0.1 notices`
      );
    }

    // 10C. Sparring Bot chooses legal actions for Sin Eater Devour & Astrágaloi/Naamahrite interrupts
    const se = makeProfile({
      id: "se",
      code: "SE",
      name: "Sin Eater",
      side: "south",
      modelId: "md_sineater",
      factionId: COURT_SIN_FACTION_IDS.gluttony,
      equipmentIds: ["eq_tenderisermaul", "eq_reinforcedarmour"],
    });
    const vic = makeProfile({
      id: "vic",
      code: "VC",
      name: "Enemy Elite",
      side: "north",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      baseMm: 32,
      keywords: ["NEW ANTIOCH", "ELITE"],
    });
    let stBot = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.gluttony,
      controllers: { south: "ai", north: "ai" },
      units: [
        { profile: se, x: 10, y: 10 },
        { profile: vic, x: 11.9, y: 10, markers: { blood: 5 } },
      ],
    });
    stBot = applyMatchAction(
      stBot,
      { type: "start_activation", side: "south", unitId: "se" },
      v1_0Ruleset
    ).state;
    const seActions = extractUnitSpecialActions(stBot, v1_0Ruleset, "se");
    assert.ok(seActions.some((a) => a.actionId === "devour_the_guilty" && a.enabled));
    const botDec = chooseNextMatchAction(stBot, "south", { ruleset: v1_0Ruleset });
    assert.equal(botDec.packet.type, "unit_special_action");
    if (botDec.packet.type === "unit_special_action") {
      assert.equal(botDec.packet.actionId, "devour_the_guilty");
    }

    // Verify Bot resolves Astrágaloi interrupt cleanly
    const astrFrameState = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.lust,
      controllers: { south: "ai", north: "ai" },
      units: [
        {
          profile: makeProfile({
            id: "lpr",
            code: "LP",
            name: "Lust Praetor",
            side: "south",
            modelId: "md_praetor",
            factionId: COURT_SIN_FACTION_IDS.lust,
            equipmentIds: ["eq_astrgaloi"],
          }),
          x: 10,
          y: 10,
        },
        { profile: vic, x: 14, y: 10 },
      ],
    });
    let sInt = applyMatchAction(
      astrFrameState,
      { type: "start_activation", side: "south", unitId: "lpr" },
      v1_0Ruleset
    ).state;
    sInt = applyMatchAction(
      sInt,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "lpr",
        actionId: "tempt_fate",
        targetUnitId: "vic",
      },
      v1_0Ruleset
    ).state;
    const botInt = chooseBotInterruptAction(sInt, "north", { ruleset: v1_0Ruleset });
    assert.ok(botInt && botInt.packet.type === "resolve_interrupt");
    const appliedBotInt = applyMatchAction(sInt, botInt!.packet, v1_0Ruleset);
    assert.equal(appliedBotInt.ok, true);

    // 10D. Deterministic Replay-Parity Fuzzer smoke run (Court vs New Antioch)
    const fuzzRes = runHeadlessFuzzMatch({
      seed: 8302,
      scenarioId: "claim_no_mans_land",
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      southPresetId: "court_sloth_800",
      northPresetId: "new_antioch_800",
      verifyReplayParity: true,
      maxPacketsPerMatch: 450,
    });
    assert.equal(fuzzRes.ok, true, `Fuzzer failed: ${fuzzRes.failureReason}`);
    assert.equal(fuzzRes.replayParityVerified, true);
  });
});
