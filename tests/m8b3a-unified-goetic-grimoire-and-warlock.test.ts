import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { createBlankMatchState } from "../src/engine/state";
import type {
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER,
  canCastGoeticSpell,
  chooseBotInterruptAction,
  chooseNextMatchAction,
  collectGreedyHeartsEligibleDonors,
  evaluateActivationEconomy,
  evaluateAttack,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  getActiveInterruptFrame,
  getEligibleSinDonors,
  GOETIC_SPELL_REGISTRY,
  isBestialSkinCloakAvailableThisTurn,
  isUnitEquipmentDisabled,
  listCovetedPositionTargets,
  listUncaringGluttonyTargets,
  listUnitKnownSpells,
  registerExtraGoeticDonorHook,
  resolveEffectiveUnitKeywords,
  resolveGoeticFuelPool,
  resolveUnitGoeticSlotsAndChoices,
  unitHasBeaconOfCorruptionPassive,
  unitHasCravenVassalage,
  unitHasLocustGait,
  validateWarbandRoster,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { buildProgressFingerprint } from "../src/rulesets/v1_0/matchFuzzer";
import {
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
} from "../src/importers/trenchCompanion";
import { translateMatchStateTransitionToFx } from "../src/ui/tacticalFxTranslator";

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
  fly?: boolean;
  rangedDice?: number | null;
  meleeDice?: number | null;
  armour?: number;
  baseMm?: number;
  ducatsCost?: number;
  gloryCost?: number;
}): UnitProfile {
  const cat = v1_0Ruleset.catalog;
  const catModel = cat.models[input.modelId];
  const baseMm =
    input.baseMm ?? (catModel?.base.kind === "round" ? catModel.base.mm : 32);
  const kws = input.keywords ?? [...(catModel?.keywords ?? [])];
  const eqIds = input.equipmentIds ?? [...(catModel?.innateEquipment ?? [])];
  const abIds = input.abilityIds ?? [...(catModel?.abilityIds ?? [])];
  const upIds = input.upgradeIds ?? [];
  const advIds = input.advancementIds ?? [];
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
    fly: input.fly ?? Boolean(catModel?.fly),
    stats: {
      rangedDice:
        input.rangedDice !== undefined ? input.rangedDice : catModel?.rangedDice ?? 0,
      meleeDice:
        input.meleeDice !== undefined ? input.meleeDice : catModel?.meleeDice ?? 0,
      armour: input.armour ?? catModel?.armour ?? 0,
    },
    keywords: kws,
    auras: [],
    abilities: abIds,
    equipment: eqIds,
    purchasedUpgrades: upIds,
    loadout: {
      equipment: eqIds.map((id) => ({
        id,
        name: cat.equipment[id]?.name ?? id,
      })),
      abilities: abIds.map((id) => ({
        id,
        name: cat.abilities[id]?.name ?? id,
      })),
      upgrades: upIds.map((id) => ({
        id,
        name: cat.upgrades[id]?.name ?? id,
      })),
      advancements: advIds.map((id) => ({
        id,
        name: cat.advancements[id]?.name ?? id,
      })),
      injuries: [],
      keywords: kws.map((kw) => ({
        id: `kw_${kw.toLowerCase().replace(/[^a-z0-9]+/g, "")}`,
        name: kw,
      })),
    },
    cost:
      input.ducatsCost !== undefined || input.gloryCost !== undefined
        ? {
            ducats: input.ducatsCost ?? 0,
            glory: input.gloryCost ?? 0,
          }
        : undefined,
  };
}

function makeMatchState(input: {
  southFaction?: string;
  northFaction?: string;
  profiles: UnitProfile[];
  poses: Record<
    string,
    {
      x: number;
      y: number;
      z?: number;
      rot?: number;
      markers?: Record<string, number>;
      flags?: string[];
      disabledEquipmentIds?: string[];
    }
  >;
  terrain?: TerrainPiece[];
  activeUnitId?: string | null;
  activeSide?: Side;
  turn?: number;
  appliedTriggers?: string[];
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
}): MatchState {
  const st = createBlankMatchState(v1_0Ruleset);
  st.turn = input.turn ?? 1;
  st.terrain = input.terrain ?? [];
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    seed: 88301,
    boardPreset: "36x36",
    controllers: input.controllers ?? { south: "human", north: "human" },
  };
  const activeSide = input.activeSide ?? "south";
  st.activeSide = activeSide;
  st.scenarioState = {
    scenarioId: "claim_no_mans_land",
    scenarioName: "Claim No Man's Land",
    maxTurns: 4,
    phase: "activation",
    initiativeSide: "south",
    activeSide,
    deploymentStyle: "standard",
    deploymentTurnSide: "south",
    vp: { south: 0, north: 0 },
    moraleEnabled: true,
    moraleTestedTurn: {},
    objectives: [],
    deeds: [],
    claimedDeeds: {},
  };
  st.rosters.south.faction =
    input.southFaction ?? "fc_courtofthesevenheadedserpent";
  st.rosters.north.faction = input.northFaction ?? "fc_newantioch";
  for (const p of input.profiles) {
    st.rosters[p.side].profiles.push(p);
    const pose = input.poses[p.id];
    if (pose) {
      st.units[p.id] = {
        x: pose.x,
        y: pose.y,
        z: pose.z ?? 0,
        rot: pose.rot ?? 0,
        markers: { ...(pose.markers ?? {}) },
        flags: [...(pose.flags ?? [])],
        ...(pose.disabledEquipmentIds
          ? { disabledEquipmentIds: [...pose.disabledEquipmentIds] }
          : {}),
      };
    }
  }
  if (input.activeUnitId) {
    const ap = input.profiles.find((p) => p.id === input.activeUnitId)!;
    st.activeActivation = {
      unitId: ap.id,
      side: ap.side,
      turn: st.turn,
      startPos: {
        x: st.units[ap.id].x,
        y: st.units[ap.id].y,
        z: st.units[ap.id].z,
        rot: st.units[ap.id].rot,
      },
      stoodUpFromDown: false,
      movementSlot: null,
      activeDragMode: "idle",
      moveAllowanceInches: ap.move,
      moveUsedInches: 0,
      chargeBonusRolled: null,
      chargeTargetIds: [],
      dashAttempted: false,
      dashPassed: false,
      dashFailedEndPending: false,
      dashAllowanceInches: 0,
      dashUsedInches: 0,
      shootUsed: false,
      shootWeaponsUsed: [],
      fightUsed: false,
      fightWeaponsUsed: [],
      spellsCastIds: [],
      castSpellActionsUsed: 0,
      deferUsed: false,
      taediumUsedThisActivation: false,
      appliedTriggers: [...(input.appliedTriggers ?? [])],
      refereeOverride: false,
    };
  }
  return st;
}

describe("M8B.3a — Unified Goetic Grimoire, Brand of Moloch, Slot Unlocks & Goetic Warlock", () => {
  it("1. Architectural invariants: 0 catalog/scenario IDs in src/engine/**, 0 circular imports across src/**, blank sandbox boot", () => {
    // 1A. Blank sandbox boot invariant
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal(blank.forcedFirstMoveCompulsion ?? null, null);

    // 1B. Engine purity: 0 catalog/faction/spell/scenario IDs in src/engine/**
    const engineDir = path.resolve("src/engine");
    const forbiddenIdPattern =
      /\b(?:fc_|md_|up_|eq_|ab_|sk_|rl_|in_|ij_)[a-z0-9_]+\b|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below/i;
    const walkTs = (dir: string): string[] => {
      const out: string[] = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...walkTs(full));
        else if (ent.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };
    for (const file of walkTs(engineDir)) {
      const src = fs.readFileSync(file, "utf8");
      const match = src.match(forbiddenIdPattern);
      assert.equal(
        match,
        null,
        `Engine purity violation in ${path.relative(process.cwd(), file)}: matched "${match?.[0]}"`
      );
    }

    // 1C. 0 runtime circular imports across src/** (ignoring erased `import type` / `export type` and top-level barrel `export *` re-exports)
    const srcRoot = path.resolve("src");
    const allSrcFiles = walkTs(srcRoot);
    const graph = new Map<string, string[]>();
    for (const file of allSrcFiles) {
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      for (const m of src.matchAll(/^import\s+(?!type\b)[^'"]*?from\s+["'](\.[^"']+)["']/gm)) {
        const rel = m[1];
        const base = path.resolve(path.dirname(file), rel);
        const candidates = [base, `${base}.ts`, path.join(base, "index.ts")];
        const resolved = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
        if (resolved) deps.push(resolved);
      }
      graph.set(file, deps);
    }
    const stateMap = new Map<string, 0 | 1 | 2>();
    const stack: string[] = [];
    const dfs = (u: string): void => {
      stateMap.set(u, 1);
      stack.push(u);
      for (const v of graph.get(u) ?? []) {
        const st = stateMap.get(v) ?? 0;
        if (st === 1) {
          const cycle = stack
            .slice(stack.indexOf(v))
            .concat(v)
            .map((p) => path.relative(srcRoot, p));
          assert.fail(`Circular import detected: ${cycle.join(" -> ")}`);
        }
        if (st === 0) dfs(v);
      }
      stack.pop();
      stateMap.set(u, 2);
    };
    for (const file of allSrcFiles) {
      if ((stateMap.get(file) ?? 0) === 0) dfs(file);
    }

    // 1D. Canonical 24-spell registry: 23 active + only up_undocreation parked for M8C.1
    assert.equal(GOETIC_SPELL_REGISTRY.length, 24);
    const parked = GOETIC_SPELL_REGISTRY.filter((s) => !s.implemented).map((s) => s.id);
    assert.deepEqual(parked, ["up_undocreation"]);
  });

  it("2. Slot & Profile Unlocks: Koraktor 4th cross-variant spell, Gifted Familiar, Craven Vassalage (50mm/6\" Fly/Leviathan vs Moloch), Greed 100D Goetic Warlock, and extra donor hook seam", () => {
    const cat = v1_0Ruleset.catalog;

    // Koraktor: Sorcerer goes 3 -> 4 Goetic Power slots + cross-variant Limit bypass
    const sorcererBase = makeProfile({
      id: "sorc_base",
      code: "SR1",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      upgradeIds: ["up_goetic_greed_blackheart", "up_bloodmagic", "up_rainingblood"],
    });
    assert.equal(
      resolveUnitGoeticSlotsAndChoices({
        state: null,
        catalog: cat,
        factionId: "fc_courtofthesevenheadedserpent",
        profile: sorcererBase,
      }).maxPurchasableSlots,
      3
    );

    const sorcererKoraktor = makeProfile({
      id: "sorc_kor",
      code: "SR2",
      name: "Sorcerer of Koraktor",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_koraktorthegreattomeofhell"],
      upgradeIds: [
        "up_goetic_greed_blackheart",
        "up_blessingoftheserpentmoon",
        "up_rainingblood",
        "up_exquisitepain",
      ],
    });
    const korSlots = resolveUnitGoeticSlotsAndChoices({
      state: null,
      catalog: cat,
      factionId: "fc_courtofthesevenheadedserpent",
      profile: sorcererKoraktor,
    });
    assert.equal(korSlots.maxPurchasableSlots, 4);
    const korEval = validateWarbandRoster({
      ruleset: v1_0Ruleset,
      factionId: "fc_courtofthesevenheadedserpent",
      profiles: [sorcererKoraktor],
      maxGlory: 12,
      enforceOneOffArmouryOnly: false,
    });
    const korAllViolations = [
      ...korEval.rosterViolations,
      ...korEval.unitReports.flatMap((r) => r.violations),
    ];
    assert.equal(
      korAllViolations.some((m) => /Goetic Power|Limit|Koraktor/i.test(m)),
      false,
      `Koraktor Sorcerer should have 0 Goetic slot/variant errors, got: ${korAllViolations.join("; ")}`
    );

    // Gifted Familiar: 0 -> 1 Goetic Power slot + listUnitKnownSpells visibility
    const giftedTrooper = makeProfile({
      id: "gifted_1",
      code: "GF1",
      name: "Gifted Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent",
      advancementIds: ["sk_giftedfamiliar"],
      upgradeIds: ["up_goetic_greed_blackheart"],
    });
    assert.equal(
      resolveUnitGoeticSlotsAndChoices({
        state: null,
        catalog: cat,
        factionId: "fc_courtofthesevenheadedserpent",
        profile: giftedTrooper,
      }).maxPurchasableSlots,
      1
    );
    const known = listUnitKnownSpells(giftedTrooper, cat);
    assert.ok(known.some((s) => s.id === "up_goetic_greed_blackheart"));

    // Craven Vassalage: Hell Knight -> 50mm base, 6"/Flying, Leviathan (Beacon of Corruption) vs Moloch (innate Burning Inferno)
    const hkLeviathan = makeProfile({
      id: "hk_lev",
      code: "HKL",
      name: "Hell Knight (Pledged to Leviathan)",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_theironfistoflucifer",
      equipmentIds: ["eq_cravenvassalage"],
      abilityIds: ["ab_pledgedtoleviathan"],
    });
    assert.equal(unitHasCravenVassalage(hkLeviathan, cat), true);
    assert.equal(unitHasLocustGait(hkLeviathan, cat), true);
    assert.equal(unitHasBeaconOfCorruptionPassive(hkLeviathan, cat), true);
    const hkLevKws = resolveEffectiveUnitKeywords(
      createBlankMatchState(v1_0Ruleset),
      cat,
      hkLeviathan.factionId,
      hkLeviathan
    );
    assert.equal(hkLevKws.has("FLYING"), true);

    const hkMoloch = makeProfile({
      id: "hk_mol",
      code: "HKM",
      name: "Hell Knight (Pledged to Moloch)",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_cravenvassalage"],
      abilityIds: ["ab_pledgedtomoloch"],
    });
    const hkMolSpells = listUnitKnownSpells(hkMoloch, cat);
    assert.ok(
      hkMolSpells.some((s) => s.id === "up_goetic_burninginferno"),
      "Pledged to Moloch grants innate Burning Inferno"
    );

    // Trench Companion importer Craven Vassalage 50mm base override & 6" move non-double-dip
    const tcImported = parseTrenchCompanionWarband(
      JSON.stringify({
        "warband-name": "Craven Court",
        "faction-id": "fc_courtofthesevenheadedserpent",
        models: [
          {
            "model-id": "md_hellknight",
            name: "Hell Knight",
            "stat-base": [40],
            "stat-move": "6\"/Flying",
            "stat-ranged": 0,
            "stat-melee": 2,
            "stat-armour": -2,
            keywords: [{ "keyword-id": "kw_demonic", "keyword-name": "DEMONIC" }],
            equipment: [
              { "equipment-id": "eq_cravenvassalage", "equipment-name": "Craven Vassalage" },
            ],
            upgrades: [],
            abilities: [],
          },
        ],
      }),
      v1_0Ruleset
    );
    assert.equal(tcImported.ok, true, tcImported.ok ? "" : tcImported.error);
    if (tcImported.ok) {
      assert.equal(tcImported.warband.models[0].base.kind, "round");
      if (tcImported.warband.models[0].base.kind === "round") {
        assert.equal(tcImported.warband.models[0].base.mm, 50);
      }
      assert.equal(tcImported.warband.models[0].move, 6);
    }

    // Golden Seat of Greed: 0-2 Goetic Warlocks permitted
    const greedWarlock1 = makeProfile({
      id: "gw_g1",
      code: "GW1",
      name: "Goetic Warlock",
      side: "south",
      modelId: "md_goeticwarlock",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      ducatsCost: 100,
    });
    const greedWarlock2 = makeProfile({
      id: "gw_g2",
      code: "GW2",
      name: "Goetic Warlock",
      side: "south",
      modelId: "md_goeticwarlock",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      gloryCost: 4,
    });
    const greedEval = validateWarbandRoster({
      ruleset: v1_0Ruleset,
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      profiles: [greedWarlock1, greedWarlock2],
    });
    const greedAllViolations = [
      ...greedEval.rosterViolations,
      ...greedEval.unitReports.flatMap((r) => r.violations),
    ];
    assert.equal(
      greedAllViolations.some((m) => /goetic warlock|limit/i.test(m)),
      false,
      `Greed allows 0-2 Goetic Warlocks, got: ${greedAllViolations.join("; ")}`
    );

    // Extension seam for M8B.3b Sin Eater off-board donors
    const unreg = registerExtraGoeticDonorHook(({ side }) =>
      side === "south"
        ? [
            {
              unitId: "offboard_stowed_victim",
              code: "STW",
              name: "Stowed Victim",
              markerId: "sin",
              sinCount: 2,
              isSelf: false,
              nearestEnemyDist: 0,
              hasGoeticPowers: false,
            },
          ]
        : []
    );
    try {
      const stPool = makeMatchState({
        profiles: [sorcererBase],
        poses: { sorc_base: { x: 10, y: 10, markers: { sin: 1 } } },
      });
      const pool = resolveGoeticFuelPool(stPool, v1_0Ruleset, "south", "sorc_base");
      assert.equal(pool.totalAvailable, 3);
      assert.ok(pool.donors.some((d) => d.unitId === "offboard_stowed_victim"));
    } finally {
      unreg();
    }
  });

  it("3. Brand of Moloch (Infanticide ACTION): sacrifices adjacent Wretched -> free-max Burning Inferno (3), Serpent Moon (6), and clamped Raining Blood (<3 enemies)", () => {
    const sorc = makeProfile({
      id: "sorc",
      code: "SR",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_brandofmoloch"],
      upgradeIds: ["up_goetic_burninginferno", "up_rainingblood", "up_blessingoftheserpentmoon"],
    });
    const wretched = makeProfile({
      id: "wr",
      code: "WR",
      name: "Wretched of the Court",
      side: "south",
      modelId: "md_wretched",
      factionId: "fc_courtofthesevenheadedserpent",
    });
    const enemy = makeProfile({
      id: "en1",
      code: "EN1",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });

    const st = makeMatchState({
      profiles: [sorc, wretched, enemy],
      poses: {
        sorc: { x: 10, y: 10, markers: {} }, // 0 Sin on board!
        wr: { x: 11.4, y: 10, markers: {} }, // <= 1.0" base gap
        en1: { x: 20, y: 10, markers: {} },
      },
      activeUnitId: "sorc",
    });

    const spActions = extractUnitSpecialActions(st, v1_0Ruleset, "sorc");
    const infanticide = spActions.find((a) => a.actionId === "infanticide");
    assert.ok(infanticide?.enabled, "Infanticide ACTION should be enabled with adjacent Wretched");

    // Execute Infanticide -> Wretched goes OoA, Sorcerer gains free-max trigger
    const infRes = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "sorc",
        actionId: "infanticide",
        targetUnitId: "wr",
      },
      v1_0Ruleset
    );
    assert.equal(infRes.ok, true);
    if (!infRes.ok) return;
    assert.equal(infRes.state.units.wr.flags.includes("ooa"), true);
    assert.equal(
      infRes.state.activeActivation?.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER),
      true
    );

    // 3A. Burning Inferno: only Tier 3 is enabled & FREE with 0 Sin on board!
    const cbtOpts = extractUnitCombatActions(infRes.state, v1_0Ruleset, "sorc");
    const bi1 = cbtOpts.find((a) => a.actionKey === "spell:up_goetic_burninginferno:1");
    const bi3 = cbtOpts.find((a) => a.actionKey === "spell:up_goetic_burninginferno:3");
    assert.equal(bi1?.enabled, false, "Non-max Burning Inferno tier locked under Brand of Moloch");
    assert.equal(bi3?.enabled, true, "Max Burning Inferno (3) unlocked FREE under Brand of Moloch");
    assert.equal(bi3?.freeByBrandOfMoloch, true);

    // 3B. Raining Blood: Tier 3 FREE even when only 1 enemy exists within 18" (clamped cleanly)
    const rb3 = cbtOpts.find((a) => a.actionKey === "spell:up_rainingblood:3");
    assert.equal(rb3?.enabled, true);
    assert.equal(rb3?.freeByBrandOfMoloch, true);
    const rbCast = applyMatchAction(
      infRes.state,
      {
        type: "declare_attack",
        side: "south",
        unitId: "sorc",
        actionKey: "spell:up_rainingblood:3",
        targetUnitId: "en1",
      },
      v1_0Ruleset
    );
    assert.equal(rbCast.ok, true, rbCast.ok ? "" : rbCast.reason);
    if (rbCast.ok) {
      assert.equal(rbCast.state.units.en1.markers.blood ?? 0, 1);
      assert.equal(
        rbCast.state.activeActivation?.appliedTriggers.includes(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER),
        false,
        "Brand of Moloch free spell consumed"
      );
    }

    // 3C. Serpent Moon under Brand of Moloch: automatically offers max Tier 6 (-3 Injury Mod) for 0 Sin
    const stSm = makeMatchState({
      profiles: [sorc, enemy],
      poses: {
        sorc: { x: 10, y: 10, markers: {} }, // 0 Sin!
        en1: { x: 20, y: 10, markers: {} },
      },
      activeUnitId: "en1",
      activeSide: "north",
    });
    // Arm Brand of Moloch flag directly on sorc for defensive check
    stSm.units.sorc.flags.push(BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER);
    // Use activeActivation trigger when sorc is active (e.g. Retreat Free Strike or self-activation injury)
    const stSmAct = makeMatchState({
      profiles: [sorc, enemy],
      poses: {
        sorc: { x: 10, y: 10, markers: {} },
        en1: { x: 11.4, y: 10, markers: {} },
      },
      activeUnitId: "sorc",
      activeSide: "south",
      appliedTriggers: [BRAND_OF_MOLOCH_FREE_SPELL_TRIGGER],
    });
    const retStage = applyMatchAction(
      stSmAct,
      {
        type: "move_unit",
        side: "south",
        unitId: "sorc",
        mode: "retreat",
        x: 7,
        y: 10,
        awaitFreeStrikes: true,
      },
      v1_0Ruleset
    );
    assert.equal(retStage.ok, true);
    if (retStage.ok) {
      const fsTrigger = applyMatchAction(
        retStage.state,
        { type: "resolve_retreat_free_strike", side: "north" },
        v1_0Ruleset
      );
      assert.equal(fsTrigger.ok, true);
      if (fsTrigger.ok) {
        const frame = getActiveInterruptFrame(fsTrigger.state);
        assert.equal((frame?.payload as Record<string, unknown> | undefined)?.rule, "serpent_moon");
        assert.equal(frame?.donorSpec?.freeByOverride, true);
        assert.ok(frame?.options.some((o) => o.id === "serpent_6"));
      }
    }
  });

  it("4. Bucket 1 Unification: Black Heart (+1D, 1 fuel, 1/Act) across Dash/Combat/★ Actions, Shadow-Walker Cost 2, Horn of Luxuria (Black Serenade + Rapt in Pleasure), and 3-mode Bestial Skin Cloak (incl. out-of-turn Free Strike & Oracle block)", () => {
    const hunter = makeProfile({
      id: "h1",
      code: "HN",
      name: "Hunter of the Left-Hand Path",
      side: "south",
      modelId: "md_hunterofthelefthandpath",
      factionId: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
      equipmentIds: ["eq_bestialskincloak", "eq_hornofluxuria", "eq_medikit", "eq_sword"],
      upgradeIds: [
        "up_goetic_greed_blackheart",
        "up_shadowwalker",
        "up_oraclebeastcloak",
      ],
    });
    const enemy = makeProfile({
      id: "e1",
      code: "E1",
      name: "Shocktrooper",
      side: "north",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });

    // 4A. Black Heart + Horn of Luxuria Black Serenade + Bestial Skin Cloak on Dash
    const stDash = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
      profiles: [hunter, enemy],
      poses: {
        h1: { x: 10, y: 10, markers: { sin: 3 } },
        e1: { x: 24, y: 10, markers: {} },
      },
      activeUnitId: "h1",
    });
    const dashRes = applyMatchAction(
      stDash,
      {
        type: "attempt_dash",
        side: "south",
        unitId: "h1",
        useBlackHeart: true,
        useBlackSerenade: true,
        useBestialSkinCloakDash: true,
        manualActionDice: [6, 5, 4, 3, 2],
      },
      v1_0Ruleset
    );
    assert.equal(dashRes.ok, true, dashRes.ok ? "" : dashRes.reason);
    if (dashRes.ok) {
      // 1 Sin for Black Heart + 1 Sin for Black Serenade = 2 Sin spent (3 -> 1)
      assert.equal(dashRes.state.units.h1.markers.sin ?? 0, 1);
      assert.equal(
        dashRes.state.activeActivation?.spellsCastIds.includes("up_goetic_greed_blackheart"),
        true
      );
      // Black Heart once per Activation: cannot cast again this Activation
      assert.equal(
        canCastGoeticSpell(dashRes.state, v1_0Ruleset, "h1", "up_goetic_greed_blackheart").canCast,
        false
      );
      // Bestial Skin Cloak once per Turn: spent now
      assert.equal(
        isBestialSkinCloakAvailableThisTurn(
          dashRes.state,
          hunter,
          dashRes.state.units.h1,
          v1_0Ruleset.catalog
        ),
        false
      );
    }

    // 4B. Black Heart on ★ Action (Treat / Medi-kit)
    const stSpecial = makeMatchState({
      profiles: [hunter, enemy],
      poses: {
        h1: { x: 10, y: 10, markers: { sin: 2, blood: 2 } },
        e1: { x: 24, y: 10, markers: {} },
      },
      activeUnitId: "h1",
    });
    const spRes = applyMatchAction(
      stSpecial,
      {
        type: "unit_special_action",
        side: "south",
        unitId: "h1",
        actionId: "treat",
        targetUnitId: "h1",
        useBlackHeart: true,
        manualActionDice: [6, 5, 1],
      },
      v1_0Ruleset
    );
    assert.equal(spRes.ok, true, spRes.ok ? "" : spRes.reason);
    if (spRes.ok) {
      assert.equal(spRes.state.units.h1.markers.sin ?? 0, 1, "Black Heart spent 1 Sin on ★ Action");
    }

    // 4C. Shadow-Walker Cost 2: fails with 1 Sin, succeeds with 2 Sin & suppresses Free Strikes
    const stSw1 = makeMatchState({
      profiles: [hunter, enemy],
      poses: {
        h1: { x: 10, y: 10, markers: { sin: 1 } },
        e1: { x: 11.7, y: 10, markers: {} }, // 32mm + 32mm -> ~0.44" gap (clean non-overlapping engagement <=1")
      },
      activeUnitId: "h1",
    });
    const swFail = applyMatchAction(
      stSw1,
      {
        type: "move_unit",
        side: "south",
        unitId: "h1",
        mode: "retreat",
        x: 6,
        y: 10,
        useShadowWalker: true,
      },
      v1_0Ruleset
    );
    assert.equal(swFail.ok, false, "Shadow-Walker MUST cost 2 Sin (fail with 1 Sin)");

    stSw1.units.h1.markers.sin = 2;
    const swOk = applyMatchAction(
      stSw1,
      {
        type: "move_unit",
        side: "south",
        unitId: "h1",
        mode: "retreat",
        x: 6,
        y: 10,
        useShadowWalker: true,
        awaitFreeStrikes: true,
      },
      v1_0Ruleset
    );
    assert.equal(swOk.ok, true, swOk.ok ? "" : swOk.reason);
    if (swOk.ok) {
      assert.equal(swOk.state.pendingReaction ?? null, null, "Shadow-Walker suppressed all Free Strikes");
      assert.equal(swOk.state.units.h1.markers.sin ?? 0, 0, "Shadow-Walker spent exactly 2 Sin");
    }

    // 4D. Horn of Luxuria — Rapt in Pleasure: Down enemy <= 4.0" must pass Success Roll to stand up
    const stRapt = makeMatchState({
      profiles: [hunter, enemy],
      poses: {
        h1: { x: 10, y: 10, markers: {} },
        e1: { x: 13.5, y: 10, flags: ["down"] },
      },
      activeSide: "north",
    });
    const startE1 = applyMatchAction(
      stRapt,
      { type: "start_activation", side: "north", unitId: "e1" },
      v1_0Ruleset
    );
    assert.equal(startE1.ok, true);
    if (startE1.ok) {
      // Fail the Rapt in Pleasure stand-up roll -> stays Down, Activation does NOT end!
      const failStand = applyMatchAction(
        startE1.state,
        {
          type: "stand_up_decision",
          side: "north",
          unitId: "e1",
          standUp: true,
          manualActionDice: [1, 2],
        },
        v1_0Ruleset
      );
      assert.equal(failStand.ok, true);
      if (failStand.ok) {
        assert.equal(failStand.state.units.e1.flags.includes("down"), true, "Failed Rapt in Pleasure stays Down");
        assert.equal(failStand.state.activeActivation?.unitId, "e1", "Failed Rapt in Pleasure does NOT end Activation");
      }
    }

    // 4E. Bestial Skin Cloak blocks Oracle Beast Cloak AND works on out-of-turn Retreat Free Strike (Guard 3)
    const stObcBlocked = makeMatchState({
      profiles: [hunter, enemy],
      poses: {
        h1: { x: 10, y: 10, markers: { sin: 6 } },
        e1: { x: 11.4, y: 10, markers: {} },
      },
      activeUnitId: "e1",
      activeSide: "north",
    });
    assert.equal(
      canCastGoeticSpell(stObcBlocked, v1_0Ruleset, "h1", "up_oraclebeastcloak").canCast,
      false,
      "Bestial Skin Cloak blocks Oracle Beast Cloak (Rulebook p. 68)"
    );

    // Out-of-turn Retreat Free Strike by hunter wearing Bestial Skin Cloak
    const stFsCloak = makeMatchState({
      profiles: [hunter, enemy],
      poses: {
        h1: { x: 10, y: 10, markers: {} },
        e1: { x: 11.4, y: 10, markers: {} },
      },
      activeUnitId: "e1",
      activeSide: "north",
    });
    const stageE1Ret = applyMatchAction(
      stFsCloak,
      {
        type: "move_unit",
        side: "north",
        unitId: "e1",
        mode: "retreat",
        x: 15,
        y: 10,
        awaitFreeStrikes: true,
      },
      v1_0Ruleset
    );
    assert.equal(stageE1Ret.ok, true);
    if (stageE1Ret.ok) {
      const fsCloakRes = applyMatchAction(
        stageE1Ret.state,
        {
          type: "resolve_retreat_free_strike",
          side: "south",
          useBestialSkinCloakHit: true,
          manualActionDice: [6, 5, 1],
          manualInjuryDice: [2, 2],
        },
        v1_0Ruleset
      );
      assert.equal(fsCloakRes.ok, true, fsCloakRes.ok ? "" : fsCloakRes.reason);
      if (fsCloakRes.ok) {
        assert.equal(
          isBestialSkinCloakAvailableThisTurn(
            fsCloakRes.state,
            hunter,
            fsCloakRes.state.units.h1,
            v1_0Ruleset.catalog
          ),
          false,
          "Out-of-turn Free Strike consumed Bestial Skin Cloak for the Turn"
        );
      }
    }
  });

  it("5. Bucket 2 Reactive Interrupt Spells: Serpent Moon (-1/-2/-3 capped at -3, unaffected by IGNORE ARMOUR), Oracle Beast Cloak (1/Turn -> No Effect preserving FIRE rider), and Too Proud to Fall (stays standing & keeps Activation alive)", () => {
    const defender = makeProfile({
      id: "def_c",
      code: "DC",
      name: "Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: "fc_courtofthesevenheadedserpent_fv_thepillarofpride",
      armour: -1,
      upgradeIds: [
        "up_blessingoftheserpentmoon",
        "up_oraclebeastcloak",
        "up_goetic_pride_tooproudtofall",
      ],
    });
    const attacker = makeProfile({
      id: "atk_na",
      code: "AN",
      name: "Sniper Priest",
      side: "north",
      modelId: "md_sniperpriest",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_flamethrower"], // IGNORE ARMOUR + FIRE!
    });

    const st = makeMatchState({
      profiles: [defender, attacker],
      poses: {
        def_c: { x: 10, y: 10, markers: { sin: 6 } },
        atk_na: { x: 15, y: 10, markers: {} },
      },
      activeUnitId: "atk_na",
      activeSide: "north",
    });

    // 5A. Serpent Moon -3 vs IGNORE ARMOUR Flamethrower + Oracle Beast Cloak -> No Effect while FIRE rider survives
    const flameAction = extractUnitCombatActions(st, v1_0Ruleset, "atk_na").find((a) =>
      a.sourceId.includes("flamethrower")
    );
    assert.ok(flameAction, "Flamethrower action found");

    const atkDecl = applyMatchAction(
      st,
      {
        type: "declare_attack",
        side: "north",
        unitId: "atk_na",
        actionKey: flameAction!.actionKey,
        targetUnitId: "def_c",
        manualInjuryDice: [6, 5, 5], // Flamethrower has -1D (3D6 drop highest -> 5+5=10); 10 - 2 (Serpent Moon tier 4) = 8 (Down) even though Flamethrower has IGNORE ARMOUR!
      },
      v1_0Ruleset
    );
    assert.equal(atkDecl.ok, true, atkDecl.ok ? "" : atkDecl.reason);
    if (!atkDecl.ok) return;
    const smFrame = getActiveInterruptFrame(atkDecl.state);
    assert.equal((smFrame?.payload as Record<string, unknown> | undefined)?.rule, "serpent_moon");

    // Pick tier 4 (-2 Injury Mod for 4 Sin): 10 - 2 = 8 (Down, not OoA 9+!), proving IGNORE ARMOUR did NOT strip Serpent Moon
    const smRes = applyMatchAction(
      atkDecl.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: smFrame!.frameId,
        optionId: "serpent_4",
      },
      v1_0Ruleset
    );
    assert.equal(smRes.ok, true, smRes.ok ? "" : smRes.reason);
    if (!smRes.ok) return;
    assert.equal(smRes.state.units.def_c.markers.sin ?? 0, 2, "Serpent Moon spent 4 Sin (6 -> 2)");
    // With only 2 Sin left, Oracle Beast Cloak (Cost 3) is unaffordable -> Too Proud to Fall (Cost 2) fires on Down!
    const tptfFrame = getActiveInterruptFrame(smRes.state);
    assert.equal((tptfFrame?.payload as Record<string, unknown> | undefined)?.rule, "too_proud_to_fall");
    const tptfRes = applyMatchAction(
      smRes.state,
      {
        type: "resolve_interrupt",
        side: "south",
        frameId: tptfFrame!.frameId,
        optionId: "cast_too_proud",
      },
      v1_0Ruleset
    );
    assert.equal(tptfRes.ok, true);
    if (tptfRes.ok) {
      assert.equal(tptfRes.state.units.def_c.flags.includes("down"), false, "Too Proud to Fall kept Praetor standing!");
      assert.equal(tptfRes.state.units.def_c.markers.sin ?? 0, 0);
    }

    // 5B. Oracle Beast Cloak (Cost 3, 1/Turn) turns OoA -> No Effect while GAS rider still adds +1 Blood
    // (DEMONIC models negate FIRE per Court p. 5, so test with a GAS weapon!)
    const gasAttacker = makeProfile({
      id: "atk_gas",
      code: "AG",
      name: "Sniper Priest",
      side: "north",
      modelId: "md_sniperpriest",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_gasgrenades"], // GAS!
    });
    const stObc = makeMatchState({
      profiles: [defender, gasAttacker],
      poses: {
        def_c: { x: 10, y: 10, markers: { sin: 6 } },
        atk_gas: { x: 15, y: 10, markers: {} },
      },
      activeUnitId: "atk_gas",
      activeSide: "north",
    });
    const gasAction = extractUnitCombatActions(stObc, v1_0Ruleset, "atk_gas").find((a) =>
      a.sourceId.includes("gasgrenades")
    )!;
    const d1 = applyMatchAction(
      stObc,
      {
        type: "declare_attack",
        side: "north",
        unitId: "atk_gas",
        actionKey: gasAction.actionKey,
        targetUnitId: "def_c",
        manualActionDice: [6, 6],
        manualInjuryDice: [6, 6, 6], // OoA
      },
      v1_0Ruleset
    );
    assert.equal(d1.ok, true);
    if (!d1.ok) return;
    const fSm = getActiveInterruptFrame(d1.state);
    assert.equal((fSm?.payload as Record<string, unknown> | undefined)?.rule, "serpent_moon");
    const skipSm = applyMatchAction(
      d1.state,
      { type: "resolve_interrupt", side: "south", frameId: fSm!.frameId, optionId: "skip" },
      v1_0Ruleset
    );
    assert.equal(skipSm.ok, true);
    if (!skipSm.ok) return;
    const fObc = getActiveInterruptFrame(skipSm.state);
    assert.equal((fObc?.payload as Record<string, unknown> | undefined)?.rule, "oracle_beast_cloak");
    const castObc = applyMatchAction(
      skipSm.state,
      { type: "resolve_interrupt", side: "south", frameId: fObc!.frameId, optionId: "cast_oracle_cloak" },
      v1_0Ruleset
    );
    assert.equal(castObc.ok, true);
    if (castObc.ok) {
      assert.equal(castObc.state.units.def_c.flags.includes("ooa"), false, "Oracle Beast Cloak negated OoA");
      assert.equal(castObc.state.units.def_c.flags.includes("down"), false);
      assert.equal(castObc.state.units.def_c.markers.blood ?? 0, 1, "GAS keyword Blood rider survived Oracle Beast Cloak");
      assert.equal(castObc.state.units.def_c.markers.sin ?? 0, 3, "Spent 3 Sin");
      // Cannot cast Oracle Beast Cloak a 2nd time this Turn
      assert.equal(
        canCastGoeticSpell(castObc.state, v1_0Ruleset, "def_c", "up_oraclebeastcloak").canCast,
        false,
        "Oracle Beast Cloak is strictly once per Turn"
      );
    }

    // 5C. Too Proud to Fall during own Activation (Retreat Free Strike Down) keeps Activation alive!
    const prideKnight = makeProfile({
      id: "def_hk",
      code: "HK",
      name: "Pride Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent_fv_thepillarofpride",
      armour: 0,
      fly: false,
      upgradeIds: ["up_goetic_pride_tooproudtofall"],
    });
    const meleeFoe = makeProfile({
      id: "atk_melee",
      code: "AM",
      name: "Shocktrooper",
      side: "north",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
    });
    const stRetTptf = makeMatchState({
      profiles: [prideKnight, meleeFoe],
      poses: {
        def_hk: { x: 10, y: 10, markers: { sin: 2 } },
        atk_melee: { x: 11.7, y: 10, markers: {} },
      },
      activeUnitId: "def_hk",
      activeSide: "south",
    });
    const retStage = applyMatchAction(
      stRetTptf,
      { type: "move_unit", side: "south", unitId: "def_hk", mode: "retreat", x: 6, y: 10, awaitFreeStrikes: true },
      v1_0Ruleset
    );
    assert.equal(retStage.ok, true, retStage.ok ? "" : retStage.reason);
    if (retStage.ok) {
      const fsDown = applyMatchAction(
        retStage.state,
        {
          type: "resolve_retreat_free_strike",
          side: "north",
          manualActionDice: [6, 6],
          manualInjuryDice: [4, 4], // 8 = guaranteed Down!
        },
        v1_0Ruleset
      );
      assert.equal(fsDown.ok, true, fsDown.ok ? "" : fsDown.reason);
      if (fsDown.ok) {
        const fTptfAct = getActiveInterruptFrame(fsDown.state);
        assert.equal((fTptfAct?.payload as Record<string, unknown> | undefined)?.rule, "too_proud_to_fall");
        assert.equal(fsDown.state.activeActivation?.unitId, "def_hk");
        const stayUp = applyMatchAction(
          fsDown.state,
          {
            type: "resolve_interrupt",
            side: "south",
            frameId: fTptfAct!.frameId,
            optionId: "cast_too_proud",
          },
          v1_0Ruleset
        );
        assert.equal(stayUp.ok, true);
        if (stayUp.ok) {
          assert.equal(stayUp.state.units.def_hk.flags.includes("down"), false);
          assert.equal(stayUp.state.activeActivation?.unitId, "def_hk", "Activation stayed alive!");
        }
      }
    }
  });

  it("6. Bucket 3 Active Grimoire: Exquisite Pain (+Vetiti Voluptas), Coveted Position (+Impassable rollback + FX), What is Yours is Mine vs Greedy Hearts (pure-Glory exclusion), Fool's Reward (+10D/+15D loop), Call of the Flesh, and Uncaring Gluttony", () => {
    // 6A. Exquisite Pain (+ Lust Vetiti Voluptas +1 Sin on friendly 2+ Blood)
    const lustCaster = makeProfile({
      id: "lust_s",
      code: "LS",
      name: "Lust Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
      upgradeIds: ["up_exquisitepain", "up_calloftheflesh"],
    });
    const ally = makeProfile({
      id: "ally_y",
      code: "AY",
      name: "Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
    });
    const foe = makeProfile({
      id: "foe_1",
      code: "F1",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_binoculars", "eq_medikit"],
    });
    const stEp = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thefleshdivanoflust",
      profiles: [lustCaster, ally, foe],
      poses: {
        lust_s: { x: 10, y: 10, markers: { sin: 5 } },
        ally_y: { x: 14, y: 10, markers: {} },
        foe_1: { x: 24, y: 10, markers: {} },
      },
      activeUnitId: "lust_s",
    });
    const epRes = applyMatchAction(
      stEp,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "lust_s",
        spellId: "up_exquisitepain",
        targetUnitId: "ally_y",
        tier: 2,
        convertVetitiVoluptas: true,
      },
      v1_0Ruleset
    );
    assert.equal(epRes.ok, true, epRes.ok ? "" : epRes.reason);
    if (epRes.ok) {
      // Lust Vetiti Voluptas (Court p. 25): instead of placing 2 Blood on friendly model, place 1 Blood + gain +1 Sin on caster (5 - 2 + 1 = 4)
      assert.equal(epRes.state.units.ally_y.markers.blood ?? 0, 1);
      assert.equal(epRes.state.units.lust_s.markers.sin ?? 0, 4, "Vetiti Voluptas converted +1 Sin on Lust caster");
    }

    // 6B. Coveted Position (12" LoS, >1" isolation, swap even while engaged with 0 Free Strikes + void_blink_swap FX + Impassable base-fit rollback)
    const envyCaster = makeProfile({
      id: "envy_p",
      code: "EP",
      name: "Envy Praetor",
      side: "south",
      modelId: "md_praetor",
      baseMm: 50,
      factionId: "fc_courtofthesevenheadedserpent_fv_thethroneofenvy",
      upgradeIds: ["up_covetedposition", "up_whatisyoursismine"],
    });
    const engager = makeProfile({
      id: "eng_1",
      code: "EG",
      name: "Shocktrooper",
      side: "north",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
    });
    const swapTarget = makeProfile({
      id: "sw_t",
      code: "ST",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      baseMm: 25,
      factionId: "fc_newantioch",
    });
    const stCov = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thethroneofenvy",
      profiles: [envyCaster, engager, swapTarget],
      poses: {
        envy_p: { x: 10, y: 10, markers: { sin: 4 } },
        eng_1: { x: 12.1, y: 10, markers: {} }, // engaged <=1" with envy_p
        sw_t: { x: 18, y: 10, markers: {} }, // isolated >1" from everyone, within 12"
      },
      activeUnitId: "envy_p",
    });
    assert.deepEqual(
      listCovetedPositionTargets(stCov, v1_0Ruleset, "envy_p").map((t) => t.unitId),
      ["sw_t"]
    );
    const covRes = applyMatchAction(
      stCov,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "envy_p",
        spellId: "up_covetedposition",
        targetUnitId: "sw_t",
      },
      v1_0Ruleset
    );
    assert.equal(covRes.ok, true, covRes.ok ? "" : covRes.reason);
    if (covRes.ok) {
      assert.equal(covRes.state.units.envy_p.x, 18);
      assert.equal(covRes.state.units.sw_t.x, 10);
      assert.equal(covRes.state.pendingReaction ?? null, null, "0 Free Strikes on Coveted Position");
      const fx = translateMatchStateTransitionToFx({
        prev: stCov,
        next: covRes.state,
        ruleset: v1_0Ruleset,
      });
      assert.ok(
        fx.some((s) => s.kind === "void_blink_swap"),
        "Coveted Position emits void_blink_swap canvas FX"
      );
    }

    // Impassable base-fit rollback: 50mm Praetor cannot fit at 25mm Yeoman's spot wedged next to Impassable pillar
    const pillar: TerrainPiece = {
      id: "imp_pil",
      name: "Pillar",
      type: "impassable",
      points: [
        { x: 18.6, y: 8 },
        { x: 21, y: 8 },
        { x: 21, y: 12 },
        { x: 18.6, y: 12 },
      ],
      floorZ: 0,
      blockingZ: 4,
      tags: ["impassable"],
    };
    const stCovBlock = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thethroneofenvy",
      profiles: [envyCaster, swapTarget],
      poses: {
        envy_p: { x: 10, y: 10, markers: { sin: 4 } },
        sw_t: { x: 18.0, y: 10, markers: {} }, // 25mm radius ~0.49" fits, 50mm radius ~0.98" overlaps pillar at x=18.6!
      },
      terrain: [pillar],
      activeUnitId: "envy_p",
    });
    const covRollback = applyMatchAction(
      stCovBlock,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "envy_p",
        spellId: "up_covetedposition",
        targetUnitId: "sw_t",
      },
      v1_0Ruleset
    );
    assert.equal(covRollback.ok, true);
    if (covRollback.ok) {
      assert.equal(covRollback.state.units.envy_p.x, 10, "Impassable overlap leaves caster in place");
      assert.equal(covRollback.state.units.sw_t.x, 18, "Impassable overlap leaves target in place");
    }

    // 6C. What is Yours is Mine (no Infection, friendly GOLEM Blood guard) vs Greedy Hearts (3" Weregild + pure-Glory exclusion Guard 2)
    const greedCaster = makeProfile({
      id: "gr_s",
      code: "GS",
      name: "Greed Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      upgradeIds: ["up_whatisyoursismine", "up_greedyhearts", "up_foolsreward"],
    });
    const richFoe = makeProfile({
      id: "rich_f",
      code: "RF",
      name: "Rich Lieutenant",
      side: "north",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_reinforcedarmour"], // 70D base + 40D = 110D >= 80D Weregild Threshold!
      ducatsCost: 110,
    });
    const gloryMerc = makeProfile({
      id: "glory_m",
      code: "GM",
      name: "Glory Observer",
      side: "north",
      modelId: "md_observer",
      factionId: "fc_newantioch",
      ducatsCost: 0,
      gloryCost: 3, // Pure Glory -> NO Ducat cost -> excluded by Guard 2!
    });
    const friendlyGolem = makeProfile({
      id: "fr_gol",
      code: "FG",
      name: "Friendly Golem",
      side: "south",
      modelId: "md_brazenbull",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      keywords: ["GOLEM"],
    });
    const stMarkers = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      profiles: [greedCaster, richFoe, gloryMerc, friendlyGolem],
      poses: {
        gr_s: { x: 10, y: 10, markers: { sin: 5 } },
        rich_f: { x: 12.2, y: 10, markers: { blood: 2, infection: 2, blessing: 1 } },
        glory_m: { x: 10, y: 12.2, markers: { blood: 3, blessing: 2 } },
        fr_gol: { x: 8, y: 10, markers: { blood: 2, blessing: 1 } },
      },
      activeUnitId: "gr_s",
    });

    // Guard 2: Greedy Hearts MUST exclude pure-Glory mercenary even within 3"
    const ghDonors = collectGreedyHeartsEligibleDonors(stMarkers, v1_0Ruleset, "gr_s");
    assert.ok(ghDonors.some((d) => d.unitId === "rich_f"), "Rich Ducat enemy eligible for Greedy Hearts");
    assert.equal(
      ghDonors.some((d) => d.unitId === "glory_m"),
      false,
      "Pure-Glory Mercenary MUST be excluded from Greedy Hearts (Guard 2)"
    );

    const ghCast = applyMatchAction(
      stMarkers,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "gr_s",
        spellId: "up_greedyhearts",
        markerRemovals: [
          { unitId: "rich_f", markerId: "infection", amount: 2 },
          { unitId: "rich_f", markerId: "blessing", amount: 1 },
        ],
      },
      v1_0Ruleset
    );
    assert.equal(ghCast.ok, true, ghCast.ok ? "" : ghCast.reason);
    if (ghCast.ok) {
      assert.equal(ghCast.state.units.gr_s.markers.infection ?? 0, 2);
      assert.equal(ghCast.state.units.gr_s.markers.blessing ?? 0, 1);
      assert.equal(ghCast.state.units.rich_f.markers.infection ?? 0, 0);
    }

    // What is Yours is Mine: rejects Infection & rejects removing Blood from friendly GOLEM
    const wiymInfFail = applyMatchAction(
      stMarkers,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "gr_s",
        spellId: "up_whatisyoursismine",
        targetUnitId: "rich_f",
        tier: 1,
        markerRemovals: [{ unitId: "rich_f", markerId: "infection", amount: 1 }],
      },
      v1_0Ruleset
    );
    assert.equal(wiymInfFail.ok, false, "What is Yours is Mine cannot transfer INFECTION");

    const wiymGolemFail = applyMatchAction(
      stMarkers,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "gr_s",
        spellId: "up_whatisyoursismine",
        targetUnitId: "fr_gol",
        tier: 1,
        markerRemovals: [{ unitId: "fr_gol", markerId: "blood", amount: 1 }],
      },
      v1_0Ruleset
    );
    assert.equal(wiymGolemFail.ok, false, "What is Yours is Mine respects friendly GOLEM Blood guard");

    const wiymOk = applyMatchAction(
      stMarkers,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "gr_s",
        spellId: "up_whatisyoursismine",
        targetUnitId: "rich_f",
        tier: 2,
        markerRemovals: [
          { unitId: "rich_f", markerId: "blood", amount: 1 },
          { unitId: "rich_f", markerId: "blessing", amount: 1 },
        ],
      },
      v1_0Ruleset
    );
    assert.equal(wiymOk.ok, true, wiymOk.ok ? "" : wiymOk.reason);
    if (wiymOk.ok) {
      assert.equal(wiymOk.state.units.gr_s.markers.blood ?? 0, 1);
      assert.equal(wiymOk.state.units.gr_s.markers.blessing ?? 0, 1);
    }

    // 6D. Fool's Reward: 8" FLAMETHROWER, SHRAPNEL + opponent Fill Pockets (+10D -> +15D -> Decline)
    const stFools = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      profiles: [greedCaster, richFoe],
      poses: {
        gr_s: { x: 10, y: 10, markers: { sin: 3 } },
        rich_f: { x: 15, y: 10, markers: {} },
      },
      activeUnitId: "gr_s",
    });
    const frAct = extractUnitCombatActions(stFools, v1_0Ruleset, "gr_s").find(
      (a) => a.isFoolsReward
    );
    assert.ok(frAct, "Fool's Reward action extracted");
    const fr1 = applyMatchAction(
      stFools,
      {
        type: "declare_attack",
        side: "south",
        unitId: "gr_s",
        actionKey: frAct!.actionKey,
        targetUnitId: "rich_f",
        manualInjuryDice: [1, 1], // Survives!
      },
      v1_0Ruleset
    );
    assert.equal(fr1.ok, true, fr1.ok ? "" : fr1.reason);
    if (fr1.ok) {
      const fPock1 = getActiveInterruptFrame(fr1.state);
      assert.equal((fPock1?.payload as Record<string, unknown> | undefined)?.rule, "fools_reward_pockets");
      assert.equal(fPock1?.controllerSide, "north");
      // Accept +10D -> triggers 2nd attack!
      const acc1 = applyMatchAction(
        fr1.state,
        {
          type: "resolve_interrupt",
          side: "north",
          frameId: fPock1!.frameId,
          optionId: "fill_pockets",
          manualDice: [1, 1],
        },
        v1_0Ruleset
      );
      assert.equal(acc1.ok, true);
      if (acc1.ok) {
        assert.equal(acc1.state.sidePools?.north?.foolsRewardDucats, 10);
        const fPock2 = getActiveInterruptFrame(acc1.state);
        if (fPock2 && (fPock2.payload as Record<string, unknown> | undefined)?.rule === "fools_reward_pockets") {
          assert.ok(
            fPock2.options[0].label.includes("+15D"),
            `2nd Fill Pockets should offer +15D, got: ${fPock2.options[0].label}`
          );
          const dec2 = applyMatchAction(
            acc1.state,
            {
              type: "resolve_interrupt",
              side: "north",
              frameId: fPock2.frameId,
              optionId: "decline_pockets",
            },
            v1_0Ruleset
          );
          assert.equal(dec2.ok, true);
          if (dec2.ok) {
            assert.equal(getActiveInterruptFrame(dec2.state), null);
          }
        }
      }
    }

    // 6E. Call of the Flesh: ends Activation, forces next enemy first move closer, bans attacks vs caster all Turn
    const cotfRes = applyMatchAction(
      stEp,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "lust_s",
        spellId: "up_calloftheflesh",
      },
      v1_0Ruleset
    );
    assert.equal(cotfRes.ok, true, cotfRes.ok ? "" : cotfRes.reason);
    if (cotfRes.ok) {
      assert.equal(cotfRes.state.activeActivation, null, "Call of the Flesh immediately ends caster Activation");
      assert.equal(cotfRes.state.forcedFirstMoveCompulsion?.targetSide, "north");
      const foeStart = applyMatchAction(
        cotfRes.state,
        { type: "start_activation", side: "north", unitId: "foe_1" },
        v1_0Ruleset
      );
      assert.equal(foeStart.ok, true);
      if (foeStart.ok) {
        const foeEcon = evaluateActivationEconomy(foeStart.state, v1_0Ruleset, "foe_1");
        assert.ok(foeEcon?.callOfTheFleshPending, "Call of the Flesh compulsion armed on next activated enemy");
        assert.equal(foeEcon?.shootStatus.enabled, false, "Cannot Shoot before fulfilling Call of the Flesh move");
        // Moving away from lust_s MUST fail
        const moveAway = applyMatchAction(
          foeStart.state,
          { type: "move_unit", side: "north", unitId: "foe_1", mode: "move", x: 28, y: 10 },
          v1_0Ruleset
        );
        assert.equal(moveAway.ok, false, "Call of the Flesh blocks moving away from caster");
        // Moving closer succeeds, and attack against lust_s remains forbidden for rest of Turn!
        const moveCloser = applyMatchAction(
          foeStart.state,
          { type: "move_unit", side: "north", unitId: "foe_1", mode: "move", x: 18, y: 10 },
          v1_0Ruleset
        );
        assert.equal(moveCloser.ok, true);
        if (moveCloser.ok) {
          const rifle = extractUnitCombatActions(moveCloser.state, v1_0Ruleset, "foe_1").find((a) =>
            a.sourceId.includes("boltactionrifle")
          );
          assert.ok(rifle);
          const atkPrev = evaluateAttack({
            state: moveCloser.state,
            ruleset: v1_0Ruleset,
            attackerId: "foe_1",
            action: rifle!,
            targetUnitId: "lust_s",
          });
          assert.equal(atkPrev?.legality.legal, false, "Call of the Flesh forbids attacking caster for the rest of the Turn");
        }
      }
    }

    // 6F. Uncaring Gluttony: strict Equipment-only filter (excludes weapons, armour, deployed DEPLOYABLE Guard 4) and strips passives/actions
    const glutCaster = makeProfile({
      id: "gl_s",
      code: "GL",
      name: "Gluttony Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thefeastofgluttony",
      upgradeIds: ["up_uncaringgluttony"],
    });
    const kitTarget = makeProfile({
      id: "kit_t",
      code: "KT",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: [
        "eq_boltactionrifle", // weapon -> excluded
        "eq_standardarmour", // armour -> excluded
        "eq_medikit", // Equipment -> ELIGIBLE!
        "eq_goldencalfaltar", // DEPLOYABLE -> excluded when deployed (Guard 4)
      ],
    });
    const stUg = makeMatchState({
      southFaction: "fc_courtofthesevenheadedserpent_fv_thefeastofgluttony",
      profiles: [glutCaster, kitTarget],
      poses: {
        gl_s: { x: 10, y: 10, markers: { sin: 3 } },
        kit_t: { x: 24, y: 10, markers: {}, flags: ["deployed_eq_goldencalfaltar"] },
      },
      activeUnitId: "gl_s",
    });
    const ugTargets = listUncaringGluttonyTargets(stUg, v1_0Ruleset, "gl_s");
    assert.equal(ugTargets.length, 1);
    assert.deepEqual(
      ugTargets[0].eligibleEquipment.map((e) => e.id),
      ["eq_medikit"],
      "Uncaring Gluttony MUST only allow carried Equipment (excluding weapons, armour & deployed DEPLOYABLE)"
    );
    const ugCast = applyMatchAction(
      stUg,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "gl_s",
        spellId: "up_uncaringgluttony",
        targetUnitId: "kit_t",
        targetEquipmentId: "eq_medikit",
      },
      v1_0Ruleset
    );
    assert.equal(ugCast.ok, true, ugCast.ok ? "" : ugCast.reason);
    if (ugCast.ok) {
      assert.equal(isUnitEquipmentDisabled(ugCast.state.units.kit_t, "eq_medikit"), true);
      // Medi-kit Treat ACTION is now stripped from kit_t!
      ugCast.state.activeActivation = null;
      const ktAct = applyMatchAction(
        ugCast.state,
        { type: "start_activation", side: "north", unitId: "kit_t" },
        v1_0Ruleset
      );
      if (ktAct.ok) {
        const ktSpecials = extractUnitSpecialActions(ktAct.state, v1_0Ruleset, "kit_t");
        assert.equal(
          ktSpecials.some((a) => a.actionId === "treat"),
          false,
          "Chewed Medi-kit no longer grants Treat ACTION"
        );
      }
    }
  });

  it("7. Goetic Warlock (md_goeticwarlock): Heretic Blood FIFO (Guard 1: Wretched first excl. opposing Disturbing Presence, primary target last), Disturbing Presence ownership, Barbed Embrace (+1 Blood + Retreat lock), Necrotic Gaze (engaged 0-randomization + doubling), and Goetic Portal 6\" + <=32mm ledge-drop Fall", () => {
    const hereticWarlock = makeProfile({
      id: "hw_1",
      code: "GW",
      name: "Goetic Warlock",
      side: "south",
      modelId: "md_goeticwarlock",
      factionId: "fc_hereticlegion",
      upgradeIds: ["up_necroticgaze", "up_goeticportal", "up_goetic_greed_blackheart"],
    });
    const wrSafe = makeProfile({
      id: "wr_safe",
      code: "WS",
      name: "Wretched (Safe)",
      side: "south",
      modelId: "md_wretchedheretic",
      factionId: "fc_hereticlegion",
    });
    const wrBlocked = makeProfile({
      id: "wr_blk",
      code: "WB",
      name: "Wretched (Near Enemy Warlock)",
      side: "south",
      modelId: "md_wretchedheretic",
      factionId: "fc_hereticlegion",
    });
    const oppWarlock = makeProfile({
      id: "opp_gw",
      code: "OG",
      name: "Opposing Goetic Warlock",
      side: "north",
      modelId: "md_goeticwarlock",
      factionId: "fc_courtofthesevenheadedserpent",
    });
    const enemyPrimary = makeProfile({
      id: "en_p",
      code: "EP",
      name: "Yeoman Primary",
      side: "north",
      modelId: "md_yeoman",
      baseMm: 25,
      factionId: "fc_newantioch",
      equipmentIds: ["eq_medikit"],
    });
    const enemyOther = makeProfile({
      id: "en_o",
      code: "EO",
      name: "Yeoman Other",
      side: "north",
      modelId: "md_yeoman",
      baseMm: 25,
      factionId: "fc_newantioch",
    });

    // 7A. Guard 1 FIFO: friendly Wretched (not near opposing Warlock) -> other enemies -> primary target last
    const stFifo = makeMatchState({
      southFaction: "fc_hereticlegion",
      northFaction: "fc_newantioch",
      profiles: [hereticWarlock, wrSafe, wrBlocked, oppWarlock, enemyPrimary, enemyOther],
      poses: {
        hw_1: { x: 10, y: 10, markers: {} },
        wr_safe: { x: 8, y: 10, markers: { blood: 2 } },
        wr_blk: { x: 24, y: 10, markers: { blood: 2 } },
        opp_gw: { x: 25.4, y: 10, markers: {} }, // <= 1.0" of wr_blk!
        en_p: { x: 11.4, y: 10, markers: { blood: 2 } }, // engaged with hw_1
        en_o: { x: 18, y: 10, markers: { blood: 2 } },
      },
      activeUnitId: "hw_1",
    });
    const donors = getEligibleSinDonors(stFifo, v1_0Ruleset, "south", "hw_1", {
      excludePrimaryTargetId: "en_p",
    });
    assert.equal(donors.every((d) => d.markerId === "blood"), true, "Heretic Warlock pays with BLOOD MARKERS");
    assert.equal(
      donors.some((d) => d.unitId === "wr_blk"),
      false,
      "Friendly Wretched within 1\" of opposing Warlock blocked by Disturbing Presence (Guard 1)"
    );
    assert.equal(donors[0]?.unitId, "wr_safe", "FIFO pulls friendly Wretched first");
    assert.equal(donors[donors.length - 1]?.unitId, "en_p", "Primary target en_p sorted last in FIFO");
    // Ownership guard: en_p is within 1" of south's OWN Warlock (hw_1), so south CAN remove Blood from enemy en_p!
    assert.ok(donors.some((d) => d.unitId === "en_p"));

    // 7B. Necrotic Gaze (Cost 0, 24", legal while engaged with 0 randomization, doubles Blood 2 -> 4)
    const ngAction = extractUnitCombatActions(stFifo, v1_0Ruleset, "hw_1").find(
      (a) => a.isNecroticGaze
    );
    assert.ok(ngAction?.enabled, "Necrotic Gaze enabled even while engaged <=1\"");
    const ngRes = applyMatchAction(
      stFifo,
      {
        type: "declare_attack",
        side: "south",
        unitId: "hw_1",
        actionKey: ngAction!.actionKey,
        targetUnitId: "en_p",
        manualActionDice: [5, 4], // 9 >= 7+!
      },
      v1_0Ruleset
    );
    assert.equal(ngRes.ok, true, ngRes.ok ? "" : ngRes.reason);
    if (ngRes.ok) {
      assert.equal(ngRes.state.units.en_p.markers.blood ?? 0, 4, "Necrotic Gaze doubled Blood 2 -> 4");
    }

    // 7C. Barbed Embrace (Retreat lock + +1 Blood on Activate) & Disturbing Presence (opponent cannot heal own model <=1" of hw_1)
    const stBarbed = makeMatchState({
      southFaction: "fc_hereticlegion",
      northFaction: "fc_newantioch",
      profiles: [hereticWarlock, enemyPrimary],
      poses: {
        hw_1: { x: 10, y: 10, markers: {} },
        en_p: { x: 11.4, y: 10, markers: { blood: 1 } },
      },
      activeSide: "north",
    });
    const actEn = applyMatchAction(
      stBarbed,
      { type: "start_activation", side: "north", unitId: "en_p" },
      v1_0Ruleset
    );
    assert.equal(actEn.ok, true);
    if (actEn.ok) {
      assert.equal(actEn.state.units.en_p.markers.blood ?? 0, 2, "Barbed Embrace added +1 Blood on Activate");
      const econEn = evaluateActivationEconomy(actEn.state, v1_0Ruleset, "en_p");
      assert.equal(econEn?.retreatStatus.enabled, false, "Barbed Embrace locks Retreat within 1\"");
      // Disturbing Presence blocks Medi-kit Blood removal on en_p!
      const healRes = applyMatchAction(
        actEn.state,
        {
          type: "unit_special_action",
          side: "north",
          unitId: "en_p",
          actionId: "treat",
          targetUnitId: "en_p",
          treatMode: "remove_blood",
          manualActionDice: [6, 6],
        },
        v1_0Ruleset
      );
      if (healRes.ok) {
        assert.equal(
          healRes.state.units.en_p.markers.blood ?? 0,
          2,
          "Disturbing Presence blocked opponent from removing Blood from own model <=1\" of Goetic Warlock"
        );
      }
    }

    // 7D. Goetic Portal (Cost 2, 6" 3D center-to-center + <=32mm enemy abduction onto >=3.0" ledge drop -> Falling Injury!)
    const ledge: TerrainPiece = {
      id: "portal_ledge",
      name: "Tower Deck",
      type: "elevated",
      points: [
        { x: 12.5, y: 8 },
        { x: 15.0, y: 8 },
        { x: 15.0, y: 12 },
        { x: 12.5, y: 12 },
      ],
      floorZ: 4.0,
      blockingZ: 4.0,
      tags: ["elevated"],
    };
    const stPortal = makeMatchState({
      southFaction: "fc_hereticlegion",
      northFaction: "fc_newantioch",
      profiles: [hereticWarlock, wrSafe, enemyPrimary],
      poses: {
        hw_1: { x: 10, y: 10, z: 0 },
        wr_safe: { x: 6, y: 10, z: 0, markers: { blood: 3 } },
        en_p: { x: 11.4, y: 10, z: 0, markers: {} }, // 25mm <= 32mm, engaged <=1"
      },
      terrain: [ledge],
      activeUnitId: "hw_1",
    });
    const portalRes = applyMatchAction(
      stPortal,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "hw_1",
        spellId: "up_goeticportal",
        destPos: { x: 14.0, y: 10, z: 4.0 }, // 3D dist = hypot(4.0, 4.0) = 5.66" <= 6.0"
        abductUnitId: "en_p",
        abductDestPos: { x: 17.6, y: 10 }, // > 1.0" away from Warlock at x=14.0 -> rejected
        manualFallInjuryDice: [5, 5],
      },
      v1_0Ruleset
    );
    assert.equal(portalRes.ok, false, "Out-of-1\" abduct destination rejected");

    const portalOk = applyMatchAction(
      stPortal,
      {
        type: "cast_goetic_spell",
        side: "south",
        unitId: "hw_1",
        spellId: "up_goeticportal",
        destPos: { x: 14.0, y: 10, z: 4.0 }, // 3D dist = hypot(4.0, 4.0) = 5.66" <= 6.0"!
        abductUnitId: "en_p",
        abductDestPos: { x: 15.8, y: 10 }, // Just off ledge edge (x=15.0) within 1.0" gap -> drops 4.0"!
        manualFallInjuryDice: [5, 5],
      },
      v1_0Ruleset
    );
    assert.equal(portalOk.ok, true, portalOk.ok ? "" : portalOk.reason);
    if (portalOk.ok) {
      assert.equal(portalOk.state.units.hw_1.z, 4.0);
      assert.equal(portalOk.state.units.en_p.z, 0);
      assert.equal(portalOk.state.units.wr_safe.markers.blood ?? 0, 1, "Spent 2 Blood from Wretched (3 -> 1)");
      assert.ok(
        portalOk.state.units.en_p.flags.includes("down") ||
          portalOk.state.units.en_p.flags.includes("ooa") ||
          (portalOk.state.units.en_p.markers.blood ?? 0) > 0,
        "Abducted enemy dropped 4.0\" off ledge suffered Falling Injury!"
      );
    }
  });

  it("8. Allowlist honesty, Sparring Bot interrupt/spell decisions & matchFuzzer fingerprint parity", () => {
    // 8A. Honesty check: M8B.3a promoted IDs scripted; M8C.1 & M8B.3b parked items remain ⚠ v0.1
    for (const scripted of [
      "up_shadowwalker",
      "up_exquisitepain",
      "up_covetedposition",
      "up_whatisyoursismine",
      "up_greedyhearts",
      "up_foolsreward",
      "up_calloftheflesh",
      "up_uncaringgluttony",
      "eq_brandofmoloch",
      "eq_cravenvassalage",
      "eq_hornofluxuria",
      "eq_koraktorthegreattomeofhell",
      "sk_giftedfamiliar",
      "eq_bestialskincloak",
      "up_goeticportal",
    ]) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(scripted),
        true,
        `${scripted} must be promoted in M8B.3a`
      );
    }
    for (const parked of ["up_undocreation"]) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(parked),
        false,
        `${parked} must stay honestly badged ⚠ v0.1`
      );
    }
    // Sin Eater promoted in M8B.3b
    for (const promoted of ["ab_devourtheguiltyaction", "ab_purgeaction", "ab_hungerforsin"]) {
      assert.equal(
        FULLY_SCRIPTED_IN_MATCH_IDS.has(promoted),
        true,
        `${promoted} promoted in M8B.3b`
      );
    }
    const parkedNotices = classifyUnitUnscriptedNotices({
      loadout: {
        equipment: [],
        abilities: [{ id: "ab_devourtheguiltyaction", name: "Devour the Guilty ACTION" }],
        upgrades: [{ id: "up_undocreation", name: "Undo Creation" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    assert.equal(parkedNotices.length, 1);

    // 8B. Sparring Bot chooses Serpent Moon / Oracle / Too Proud / declines Fool's Reward when injured
    const botDef = makeProfile({
      id: "b_def",
      code: "BD",
      name: "Praetor",
      side: "south",
      modelId: "md_praetor",
      factionId: "fc_courtofthesevenheadedserpent",
      upgradeIds: ["up_blessingoftheserpentmoon", "up_oraclebeastcloak", "up_goetic_pride_tooproudtofall"],
    });
    const botAtk = makeProfile({
      id: "b_atk",
      code: "BA",
      name: "Greed Sorcerer",
      side: "north",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed",
      upgradeIds: ["up_foolsreward"],
    });
    const stBot = makeMatchState({
      profiles: [botDef, botAtk],
      poses: {
        b_def: { x: 10, y: 10, markers: { sin: 6, blood: 4 } },
        b_atk: { x: 15, y: 10, markers: { sin: 4 } },
      },
      activeUnitId: "b_atk",
      activeSide: "north",
      controllers: { south: "ai", north: "ai" },
    });
    const frBot = extractUnitCombatActions(stBot, v1_0Ruleset, "b_atk").find((a) => a.isFoolsReward)!;
    const declBot = applyMatchAction(
      stBot,
      {
        type: "declare_attack",
        side: "north",
        unitId: "b_atk",
        actionKey: frBot.actionKey,
        targetUnitId: "b_def",
        manualInjuryDice: [1, 1],
      },
      v1_0Ruleset
    );
    assert.equal(declBot.ok, true);
    if (declBot.ok) {
      const topInt = getActiveInterruptFrame(declBot.state);
      assert.ok(topInt);
      const botPick = chooseBotInterruptAction(declBot.state, topInt!.controllerSide, { ruleset: v1_0Ruleset });
      assert.equal(botPick?.packet.type, "resolve_interrupt");
      const nextAct = chooseNextMatchAction(declBot.state, topInt!.controllerSide, { ruleset: v1_0Ruleset });
      assert.equal(nextAct.packet.type, "resolve_interrupt");
    }

    // 8C. matchFuzzer fingerprint detects disabledEquipmentIds & forcedFirstMoveCompulsion changes
    const fp1 = buildProgressFingerprint(stBot);
    const stBot2 = structuredClone(stBot);
    stBot2.units.b_def.disabledEquipmentIds = ["eq_medikit"];
    const fp2 = buildProgressFingerprint(stBot2);
    assert.notEqual(fp1, fp2, "Fingerprint tracks disabledEquipmentIds");

    stBot2.forcedFirstMoveCompulsion = {
      targetSide: "south",
      towardsUnitId: "b_atk",
      turn: 1,
      sourceLabel: "Call of the Flesh",
    };
    const fp3 = buildProgressFingerprint(stBot2);
    assert.notEqual(fp2, fp3, "Fingerprint tracks forcedFirstMoveCompulsion");
  });
});
