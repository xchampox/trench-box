import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  COURT_SIN_FACTION_IDS,
  drainPendingMultiStepCombat,
  evaluateScatterRing,
  extractUnitCombatActions,
  getPendingCombatPostDamage,
  getPendingCombatPreInjury,
  getPendingCombatScatter,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  projectCursorToScatterAngle,
  resolveMultiStepCombatPostDamage,
  resolveMultiStepCombatPreInjury,
  resolveMultiStepCombatScatter,
  resolveSideController,
  scatterAngleToWorldPoint,
  startMultiStepCombatSubAttack,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { buildCustomBenchUnitProfile } from "../src/rulesets/v1_0/provingGrounds/shared";
import { validateBenchTourStep } from "../src/ui/benchTourBar";

const ruleset = v1_0Ruleset;

function makeUnit(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  advancementIds?: string[];
  baseMm?: number;
  armour?: number;
}): UnitProfile {
  const p = buildCustomBenchUnitProfile(ruleset, "m6h2", opts.side, 1, {
    code: opts.code,
    name: opts.name,
    modelId: opts.modelId,
    factionId: opts.factionId,
    equipmentIds: opts.equipmentIds ?? [],
    upgradeIds: opts.upgradeIds ?? [],
    x: 10,
    y: 10,
  });
  p.id = opts.id;
  if (opts.baseMm !== undefined) p.base = { kind: "round", mm: opts.baseMm };
  if (opts.armour !== undefined) {
    p.armour = opts.armour;
    if (p.stats) p.stats.armour = opts.armour;
  }
  if (opts.abilityIds?.length) {
    for (const aid of opts.abilityIds) {
      if (!p.loadout!.abilities.some((a) => a.id === aid)) {
        p.loadout!.abilities.push({
          id: aid,
          name: ruleset.catalog.abilities[aid]?.name ?? aid,
        });
      }
    }
  }
  if (opts.advancementIds?.length) {
    p.loadout!.advancements = opts.advancementIds.map((id) => ({
      id,
      name: ruleset.catalog.advancements[id]?.name ?? id,
    }));
  }
  return p;
}

function makeBoard(input: {
  southFaction?: string;
  northFaction?: string;
  controllers?: { south: "human" | "ai"; north: "human" | "ai" };
  provingGround?: boolean;
  terrain?: TerrainPiece[];
  units: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    flags?: string[];
    markers?: Record<string, number>;
  }>;
  activeUnitId?: string;
}): MatchState {
  const state = createBlankMatchState(ruleset, { width: 36, height: 36 });
  state.rosters.south.faction = input.southFaction ?? "";
  state.rosters.north.faction = input.northFaction ?? "";
  if (input.controllers || input.provingGround !== undefined) {
    state.matchConfig = {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 101,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      ...(input.controllers ? { controllers: input.controllers } : {}),
      ...(input.provingGround !== undefined
        ? { provingGround: input.provingGround }
        : {}),
    };
  }
  if (input.terrain) state.terrain = input.terrain;

  for (const u of input.units) {
    state.rosters[u.profile.side].profiles.push(u.profile);
    state.units[u.profile.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: 0,
      flags: [...(u.flags ?? [])],
      markers: { ...(u.markers ?? {}) },
      notes: "",
    };
  }
  if (input.activeUnitId) {
    const activeProf =
      state.rosters.south.profiles.find((p) => p.id === input.activeUnitId) ??
      state.rosters.north.profiles.find((p) => p.id === input.activeUnitId);
    state.activeSide = activeProf?.side ?? "south";
    state.activeActivation = {
      unitId: input.activeUnitId,
      refereeOverride: false,
      downDecision: "stay_down",
      stoodUpFromDown: false,
      movementSlot: null,
      moveAllowanceInches: activeProf?.move ?? 6,
      moveUsedInches: 0,
      chargeTargetIds: [],
      chargeBonusRoll: null,
      dashAttempted: false,
      dashPassed: false,
      dashFailedEndPending: false,
      dashAllowanceInches: activeProf?.move ?? 6,
      dashUsedInches: 0,
      activeDragMode: "idle",
      shootUsed: false,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: false,
      fightWeaponsUsed: [],
      spellsCastIds: [],
      taediumRiskyPending: false,
      appliedTriggers: [],
    };
  }
  return state;
}

function makeSolidWall(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  blockingZ = 6
): TerrainPiece {
  return {
    id,
    label: "Solid Wall",
    presetId: "ruin_wall",
    floorZ: 0,
    blockingZ,
    tags: ["impassable", "wall"],
    locked: true,
    partRole: "wall",
    points: [
      { x: x1, y: y1 },
      { x: x2, y: y1 },
      { x: x2, y: y2 },
      { x: x1, y: y2 },
    ],
  };
}

describe("Milestone M6H.2 — Conditional Up-to-3-Step Combat & Interactive SCATTER Loop", () => {
  it("1. 1-Click Zero-Choice Fast Path (Standard Miss, 0-Marker Hit, Auto-Hit FLAMETHROWER, Charm Self-Cast vs Charm-Buffed Attack, No-Injury-Roll Hits)", () => {
    const shooter = makeUnit({
      id: "s1",
      code: "YEO",
      name: "Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle", "eq_flamethrower"],
    });
    const target = makeUnit({
      id: "n1",
      code: "HTR",
      name: "Heretic Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });

    const base = makeBoard({
      units: [
        { profile: shooter, x: 10, y: 10 },
        { profile: target, x: 18, y: 10 },
      ],
      activeUnitId: shooter.id,
    });
    const actions = extractUnitCombatActions(base, ruleset, shooter.id);
    const rifle = actions.find((a) => a.sourceId === "eq_boltactionrifle")!;
    const flamer = actions.find((a) => a.sourceId === "eq_flamethrower")!;

    // A) Standard Miss -> 1 click, pendingReaction == null, warn toast
    const missRes = startMultiStepCombatSubAttack({
      state: base,
      ruleset,
      attackerId: shooter.id,
      action: rifle,
      targetUnitId: target.id,
      manualActionDice: [2, 3],
    });
    assert.equal(missRes.ok, true);
    assert.equal(missRes.stage, "done");
    assert.equal(missRes.state.pendingReaction ?? null, null);
    assert.equal(missRes.toastTone, "warn");

    // B) Hit vs 0-marker target with 0 pre-Injury / post-damage abilities -> 1 click auto-resolves Hit + Injury!
    const hitRes = startMultiStepCombatSubAttack({
      state: base,
      ruleset,
      attackerId: shooter.id,
      action: rifle,
      targetUnitId: target.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [2, 3],
    });
    assert.equal(hitRes.ok, true);
    assert.equal(hitRes.stage, "done");
    assert.equal(hitRes.state.pendingReaction ?? null, null);
    assert.equal(hitRes.state.units[target.id].markers.blood ?? 0, 1);

    // C) Auto-Hit FLAMETHROWER -> skips action roll, 1-click finishes vs 0-marker target
    const closeState = structuredClone(base);
    closeState.units[target.id].x = 15;
    const flameRes = startMultiStepCombatSubAttack({
      state: closeState,
      ruleset,
      attackerId: shooter.id,
      action: flamer,
      targetUnitId: target.id,
      manualInjuryDice: [2, 2],
    });
    assert.equal(flameRes.ok, true);
    assert.equal(flameRes.stage, "done");
    assert.equal(flameRes.state.pendingReaction ?? null, null);
    assert.ok((flameRes.state.units[target.id].markers.blood ?? 0) >= 1);

    // D) Charm of Acedia: self-cast is 1-click no-injury, while Charm-buffed attack routes through Step 2 -> Injury!
    const slothSorc = makeUnit({
      id: "sorc",
      code: "SRC",
      name: "Sloth Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: COURT_SIN_FACTION_IDS.sloth,
      equipmentIds: ["eq_boltactionrifle"],
      upgradeIds: ["up_goetic_sloth_charmofacedia"],
    });
    const charmState = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.sloth,
      units: [
        { profile: slothSorc, x: 10, y: 10, markers: { sin: 2 } },
        { profile: target, x: 18, y: 10, markers: { blood: 2 } },
      ],
      activeUnitId: slothSorc.id,
    });
    const sorcActs = extractUnitCombatActions(charmState, ruleset, slothSorc.id);
    const charmAct = sorcActs.find((a) => a.isCharmOfAcedia)!;
    const sorcRifle = sorcActs.find((a) => a.sourceId === "eq_boltactionrifle")!;

    const castRes = startMultiStepCombatSubAttack({
      state: charmState,
      ruleset,
      attackerId: slothSorc.id,
      action: charmAct,
    });
    assert.equal(castRes.ok, true);
    assert.equal(castRes.stage, "done");
    assert.equal(castRes.state.activeActivation?.charmOfAcediaPending, true);

    // Attack consuming active Charm of Acedia -> AUTO_SUCCESS -> pauses at Step 2 because target has 2 Blood!
    const buffedShot = startMultiStepCombatSubAttack({
      state: castRes.state,
      ruleset,
      attackerId: slothSorc.id,
      action: sorcRifle,
      targetUnitId: target.id,
    });
    assert.equal(buffedShot.ok, true);
    assert.equal(buffedShot.stage, "combat_pre_injury");
    assert.equal(getPendingCombatPreInjury(buffedShot.state)?.payload.step1BadgeKind, "auto_hit");

    // E) No-Injury-Roll Hit (`Tormentor Chain` / `Torture`): 1-click finalizes even when target has markers!
    const hkChain = makeUnit({
      id: "hkc",
      code: "HKC",
      name: "Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_tormentorchain"],
    });
    const chainState = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      units: [
        { profile: hkChain, x: 10, y: 10 },
        { profile: target, x: 16, y: 10, markers: { blood: 3, blessing: 2 } },
      ],
      activeUnitId: hkChain.id,
    });
    const chainAct = extractUnitCombatActions(chainState, ruleset, hkChain.id).find(
      (a) => a.isTormentorChain
    )!;
    const chainRes = startMultiStepCombatSubAttack({
      state: chainState,
      ruleset,
      attackerId: hkChain.id,
      action: chainAct,
      targetUnitId: target.id,
      manualActionDice: [4, 4],
    });
    assert.equal(chainRes.ok, true);
    assert.equal(chainRes.stage, "done");
    assert.equal(chainRes.state.pendingReaction ?? null, null);
  });

  it("2. FUMBLE vs. SCATTER Priority (Demonic Aura Grenade <=2 self-hits vs 3..6 scatters; non-FUMBLE Burning Inferno scatters 5\" on snake eyes 2)", () => {
    const bomber = makeUnit({
      id: "b1",
      code: "BMB",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_demonicauragrenade"],
      upgradeIds: ["up_goetic_burninginferno"],
    });
    const allyBehindWall = makeUnit({
      id: "a2",
      code: "ALY",
      name: "Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: "fc_courtofthesevenheadedserpent",
    });
    const target = makeUnit({
      id: "n1",
      code: "TGT",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    // Place a solid wall right between bomber (10,10) and allyBehindWall (10,12) — Demonic Aura Grenade ignores terrain LoS inside 3"!
    const state = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      terrain: [makeSolidWall("w1", 8, 10.8, 12, 11.2, 6)],
      units: [
        { profile: bomber, x: 10, y: 10, markers: { sin: 3 } },
        { profile: allyBehindWall, x: 10, y: 12 },
        { profile: target, x: 16, y: 10 },
      ],
      activeUnitId: bomber.id,
    });
    const acts = extractUnitCombatActions(state, ruleset, bomber.id);
    const dag = acts.find((a) => a.isDemonicAuraGrenade)!;
    const bi1 = acts.find((a) => a.isBurningInferno && a.sinCostFixed === 1)!;

    // A) Demonic Aura Grenade rolls 2 (1+1) -> FUMBLE self-hit (NOT SCATTER!), hits bomber AND allyBehindWall through wall!
    const fumbleRes = startMultiStepCombatSubAttack({
      state,
      ruleset,
      attackerId: bomber.id,
      action: dag,
      targetUnitId: target.id,
      manualActionDice: [1, 1, 1],
      manualInjuryDice: [2, 2],
    });
    assert.equal(fumbleRes.ok, true);
    assert.equal(getPendingCombatScatter(fumbleRes.state), null);
    assert.equal(fumbleRes.stage, "done");
    assert.equal(fumbleRes.committedLogEntry?.actionOutcome, "FUMBLE");
    const hitIds = new Set((fumbleRes.committedLogEntry?.targets ?? []).map((t) => t.unitId));
    assert.ok(hitIds.has(bomber.id), "FUMBLE must self-hit attacker");
    assert.ok(
      hitIds.has(allyBehindWall.id),
      "Demonic Aura Grenade FUMBLE 3\" blast must ignore interposing terrain LoS"
    );

    // B) Demonic Aura Grenade rolls 4 (2+2) -> SCATTER d = 7 - 4 = 3"
    const dagScat = startMultiStepCombatSubAttack({
      state,
      ruleset,
      attackerId: bomber.id,
      action: dag,
      targetUnitId: target.id,
      manualActionDice: [2, 2, 2],
    });
    assert.equal(dagScat.ok, true);
    assert.equal(dagScat.stage, "combat_scatter");
    assert.equal(getPendingCombatScatter(dagScat.state)?.payload.scatterDistanceInches, 3);

    // C) Refinement #1: Non-FUMBLE SCATTER weapon (Burning Inferno) rolls snake eyes 2 (1+1) -> SCATTER d = 7 - 2 = 5"!
    const biSnake = startMultiStepCombatSubAttack({
      state,
      ruleset,
      attackerId: bomber.id,
      action: bi1,
      targetUnitId: target.id,
      manualActionDice: [1, 1, 1],
    });
    assert.equal(biSnake.ok, true);
    assert.equal(biSnake.stage, "combat_scatter");
    assert.equal(getPendingCombatScatter(biSnake.state)?.payload.scatterDistanceInches, 5);
  });

  it("3. Interactive Human SCATTER + LoS Enforcement + 3-Sin Burning Inferno Base IGNORE ARMOUR + Shared Angle Helpers", () => {
    // Shared angle helper round-trip
    const origin = { x: 18, y: 18 };
    for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) {
      const pt = scatterAngleToWorldPoint(origin, 4, deg);
      const back = projectCursorToScatterAngle(origin, pt);
      assert.ok(Math.abs(back - deg) < 0.5, `Angle round-trip failed for ${deg} -> ${back}`);
    }

    const sorc = makeUnit({
      id: "s1",
      code: "SRC",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      upgradeIds: ["up_goetic_burninginferno"],
    });
    const origTarget = makeUnit({
      id: "n1",
      code: "YEO",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    // Place armored bystander exactly 3" East (90°) of origTarget (18, 18) -> (21, 18)
    const armoredBystander = makeUnit({
      id: "n2",
      code: "ARM",
      name: "Armored Shocktrooper",
      side: "north",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_reinforcedarmour"],
    });
    // Place solid blocking wall to the West of origTarget (x=16.5..17.0, y=15..21) so 270° (West) is LoS-blocked!
    const state = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      terrain: [makeSolidWall("w_west", 16.5, 15, 17.0, 21, 6)],
      units: [
        { profile: sorc, x: 18, y: 10, markers: { sin: 3 } },
        { profile: origTarget, x: 18, y: 18 },
        { profile: armoredBystander, x: 21, y: 18 },
      ],
      activeUnitId: sorc.id,
    });
    const bi3 = extractUnitCombatActions(state, ruleset, sorc.id).find(
      (a) => a.isBurningInferno && a.sinCostFixed === 3
    )!;

    // Step 1: roll 4 -> SCATTER 3"
    const s1 = startMultiStepCombatSubAttack({
      state,
      ruleset,
      attackerId: sorc.id,
      action: bi3,
      targetUnitId: origTarget.id,
      manualActionDice: [2, 2, 2],
    });
    assert.equal(s1.stage, "combat_scatter");
    const pendScat = getPendingCombatScatter(s1.state)!;
    assert.equal(pendScat.payload.hasAnyLegalAngle, true);

    // Rejects LoS-blocked West (270°)
    const badLos = resolveMultiStepCombatScatter({
      state: s1.state,
      ruleset,
      mode: "point",
      angleDeg: 270,
    });
    assert.equal(badLos.ok, false);

    // Rejects "no_legal_miss" when legal angles exist!
    const badMiss = resolveMultiStepCombatScatter({
      state: s1.state,
      ruleset,
      mode: "no_legal_miss",
    });
    assert.equal(badMiss.ok, false);

    // Landing 3" East (90°) onto armoredBystander's base (21,18) is LEGAL (base doesn't self-occlude)
    // and grants 3-Sin Burning Inferno IGNORE ARMOUR on armoredBystander's Injury Roll!
    const goodLand = resolveMultiStepCombatScatter({
      state: s1.state,
      ruleset,
      mode: "point",
      angleDeg: 90,
      rng: () => 0.6, // 2d6 = 4+4 = 8 -> Down only if -2 Reinforced Armour is IGNORED (8 vs 6 Minor Hit)!
    });
    assert.equal(goodLand.ok, true);
    assert.equal(goodLand.stage, "done");
    const armLog = goodLand.committedLogEntry?.targets.find(
      (t) => t.unitId === armoredBystander.id
    );
    assert.ok(armLog, "Armored bystander must be hit at (21,18)");
    assert.equal(
      armLog.injuryFlatMod,
      0,
      "3-Sin Burning Inferno scattered onto base must grant IGNORE ARMOUR (net flat 0 instead of -2)"
    );

    // Boxed-in 0 legal angles -> "no_legal_miss" is enabled & succeeds!
    const boxed = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      terrain: [
        makeSolidWall("bw1", 16.2, 16.2, 16.6, 19.8, 6),
        makeSolidWall("bw2", 19.4, 16.2, 19.8, 19.8, 6),
        makeSolidWall("bw3", 16.2, 19.4, 19.8, 19.8, 6),
        makeSolidWall("bw4", 16.2, 16.2, 19.8, 16.6, 6),
      ],
      units: [
        { profile: sorc, x: 18, y: 10, markers: { sin: 3 } },
        { profile: origTarget, x: 18, y: 18 },
      ],
      activeUnitId: sorc.id,
    });
    const ringZero = evaluateScatterRing({
      state: boxed,
      ruleset,
      attackerSide: "south",
      originPoint: { x: 18, y: 18, z: 0 },
      originalTargetUnitId: origTarget.id,
      distanceInches: 4,
      blastRadiusInches: 3,
      blastIgnoresLoS: false,
    });
    assert.equal(ringZero.hasAnyLegalAngle, false);
  });

  it("4. Bot SCATTER Auto-Resolution & Deferred Risky End-Activation (Taedium + Burning Inferno)", () => {
    const slothSorc = makeUnit({
      id: "s1",
      code: "SRC",
      name: "Sloth Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: COURT_SIN_FACTION_IDS.sloth,
      upgradeIds: ["up_goetic_burninginferno"],
    });
    const botTarget = makeUnit({
      id: "n1",
      code: "BOT",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    // Human South vs Sparring Bot North; place human attacker at (18,15) and bot target at (18,18)
    // so a 3" scatter South (180°) lands directly on the human attacker (18,15) (who has 1 Blessing -> pauses in Step 2!)
    const state = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.sloth,
      northFaction: "fc_newantioch",
      controllers: { south: "human", north: "ai" },
      units: [
        { profile: slothSorc, x: 18, y: 15, markers: { sin: 1, blessing: 1 } },
        { profile: botTarget, x: 18, y: 18 },
      ],
      activeUnitId: slothSorc.id,
    });
    assert.equal(resolveSideController(state, "north"), "bot");
    const bi1 = extractUnitCombatActions(state, ruleset, slothSorc.id).find(
      (a) => a.isBurningInferno && a.sinCostFixed === 1
    )!;

    // Step 1 with Taedium (Risky!) + miss roll 4 -> Bot auto-scatters 3" without pausing for scatter!
    const res = startMultiStepCombatSubAttack({
      state,
      ruleset,
      attackerId: slothSorc.id,
      action: bi1,
      targetUnitId: botTarget.id,
      toggles: { useTaediumRisky: true },
      manualActionDice: [2, 2, 2],
    });
    assert.equal(res.ok, true);
    assert.equal(getPendingCombatScatter(res.state), null, "Bot scatter must never pause in Step 1B");
    assert.ok(res.botScatterVisual, "Bot scatter must emit transient botScatterVisual");
    assert.match(res.botScatterVisual!.summary, /🤖 Bot scattered 3"/);
    // Because bot scattered onto human sorcerer (who has 1 Blessing), pauses in Step 2 with activation STILL alive (deferred Risky end!)
    assert.equal(res.stage, "combat_pre_injury");
    assert.ok(res.state.activeActivation, "Risky-fail activation end must defer until Step 2 finishes");

    // Resolve Step 2 -> now deferred Risky-fail ends activation cleanly!
    const step2Done = resolveMultiStepCombatPreInjury({
      state: res.state,
      ruleset,
      manualInjuryDice: [1, 2],
    });
    assert.equal(step2Done.ok, true);
    assert.equal(step2Done.stage, "done");
    assert.equal(step2Done.endedAttackerActivation, true);
    assert.equal(step2Done.state.activeActivation, null);
    assert.equal(step2Done.state.pendingReaction, null);
  });

  it("5. Controller-Scoped Step 2 Pause & Unspendable Marker Guards (Sparring Bot vs 0-Blessing Human, Husk More Worm Than Man, Cockroach Vitality)", () => {
    const botShooter = makeUnit({
      id: "n1",
      code: "BOT",
      name: "Heretic Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const humanTarget = makeUnit({
      id: "s1",
      code: "HUM",
      name: "Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    // A) Sparring Bot hits 0-Blessing human who has 2 Blood -> bot auto-spends Blood, 0 pause!
    const botVsNoBless = makeBoard({
      controllers: { south: "human", north: "ai" },
      units: [
        { profile: botShooter, x: 10, y: 10 },
        { profile: humanTarget, x: 18, y: 10, markers: { blood: 2 } },
      ],
      activeUnitId: botShooter.id,
    });
    const botRifle = extractUnitCombatActions(botVsNoBless, ruleset, botShooter.id).find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const noPause = startMultiStepCombatSubAttack({
      state: botVsNoBless,
      ruleset,
      attackerId: botShooter.id,
      action: botRifle,
      targetUnitId: humanTarget.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [2, 2],
    });
    assert.equal(noPause.ok, true);
    assert.equal(noPause.stage, "done");
    assert.equal(noPause.state.pendingReaction ?? null, null);

    // B) Sparring Bot hits 1-Blessing human with 2 Blood -> pauses in Step 2 awaiting human defender Blessing choice!
    const botVsBless = structuredClone(botVsNoBless);
    botVsBless.units[humanTarget.id].markers.blessing = 1;
    const pauseDef = startMultiStepCombatSubAttack({
      state: botVsBless,
      ruleset,
      attackerId: botShooter.id,
      action: botRifle,
      targetUnitId: humanTarget.id,
      manualActionDice: [4, 4],
    });
    assert.equal(pauseDef.stage, "combat_pre_injury");
    const preDef = getPendingCombatPreInjury(pauseDef.state)!;
    assert.equal(preDef.awaitingSide, "south");
    assert.equal(preDef.payload.attackerController, "bot");
    assert.deepEqual(preDef.payload.humanDefenderUnitIds, [humanTarget.id]);

    // C) Desiccated Husk `More Worm Than Man` with 2 Infection (below 6 Bloodbath) -> 0 spendable markers -> skips Step 2!
    const humanShooter = makeUnit({
      id: "hs1",
      code: "YEO",
      name: "Yeoman",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const husk = makeUnit({
      id: "hsk",
      code: "HSK",
      name: "Desiccated Husk",
      side: "north",
      modelId: "md_corpseguard_husk",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
    });
    const huskState = makeBoard({
      northFaction: "fc_cultoftheblackgrail_fv_thegreathunger",
      units: [
        { profile: humanShooter, x: 10, y: 10 },
        { profile: husk, x: 18, y: 10, markers: { infection: 2 } },
      ],
      activeUnitId: humanShooter.id,
    });
    const hRifle = extractUnitCombatActions(huskState, ruleset, humanShooter.id).find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const huskSkip = startMultiStepCombatSubAttack({
      state: huskState,
      ruleset,
      attackerId: humanShooter.id,
      action: hRifle,
      targetUnitId: husk.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [2, 2],
    });
    assert.equal(huskSkip.stage, "done", "More Worm Than Man with 2 Infection (< Bloodbath) must skip Step 2");

    // D) Cockroach Vitality with 2 Blood (< 6 Bloodbath) -> skips Step 2!
    const roach = makeUnit({
      id: "rch",
      code: "RCH",
      name: "Tough Trooper",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      advancementIds: ["sk_cockroachvitality"],
    });
    const roachState = makeBoard({
      units: [
        { profile: humanShooter, x: 10, y: 10 },
        { profile: roach, x: 18, y: 10, markers: { blood: 2 } },
      ],
      activeUnitId: humanShooter.id,
    });
    const roachSkip = startMultiStepCombatSubAttack({
      state: roachState,
      ruleset,
      attackerId: humanShooter.id,
      action: hRifle,
      targetUnitId: roach.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [2, 2],
    });
    assert.equal(roachSkip.stage, "done", "Cockroach Vitality with 2 Blood (< Bloodbath) must skip Step 2");
  });

  it("6. Pre-Injury Ability Triggers (Blood Magic, Bow of Lethe Fell Arrows, Surgical Strike once/Activation, Vomitus Vile Ferment)", () => {
    const enemyArm = makeUnit({
      id: "e1",
      code: "ARM",
      name: "Armored Foe",
      side: "north",
      modelId: "md_shocktrooper",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_reinforcedarmour"],
    });
    const enemyImp = makeUnit({
      id: "e2",
      code: "IMP",
      name: "Hell Knight",
      side: "north",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
    });

    // A) Blood Magic: skips Step 2 at 0 Sin; pauses at >= 1 Sin and applies +1 InjD to all hits!
    const bmKnight = makeUnit({
      id: "bmk",
      code: "BMK",
      name: "Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_grenades"],
      upgradeIds: ["up_bloodmagic"],
    });
    const bm0 = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      units: [
        { profile: bmKnight, x: 10, y: 10, markers: { sin: 0 } },
        { profile: enemyArm, x: 15, y: 10 },
      ],
      activeUnitId: bmKnight.id,
    });
    const frag = extractUnitCombatActions(bm0, ruleset, bmKnight.id).find(
      (a) => a.sourceId === "eq_grenades"
    )!;
    const bmNoSin = startMultiStepCombatSubAttack({
      state: bm0,
      ruleset,
      attackerId: bmKnight.id,
      action: frag,
      targetUnitId: enemyArm.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [2, 2],
    });
    assert.equal(bmNoSin.stage, "done", "Blood Magic at 0 Sin must not pause");

    const bm1 = structuredClone(bm0);
    bm1.units[bmKnight.id].markers.sin = 1;
    const bmWithSin = startMultiStepCombatSubAttack({
      state: bm1,
      ruleset,
      attackerId: bmKnight.id,
      action: frag,
      targetUnitId: enemyArm.id,
      manualActionDice: [4, 4],
    });
    assert.equal(bmWithSin.stage, "combat_pre_injury");
    assert.equal(getPendingCombatPreInjury(bmWithSin.state)?.payload.bloodMagicAvailable, true);
    const bmResolved = resolveMultiStepCombatPreInjury({
      state: bmWithSin.state,
      ruleset,
      useBloodMagic: true,
      manualInjuryDice: [6, 5, 1],
    });
    assert.equal(bmResolved.ok, true);
    assert.equal(bmResolved.state.units[bmKnight.id].markers.sin ?? 0, 0);
    assert.ok(bmResolved.state.activeActivation?.spellsCastIds.includes("up_bloodmagic"));

    // B) Bow of Lethe `Fell Arrows`: pauses in Step 2 -> IGNORE ARMOUR zeroes -2 Reinforced Armour!
    const hunter = makeUnit({
      id: "hlh",
      code: "HLH",
      name: "Hunter of the Left-Hand Path",
      side: "south",
      modelId: "md_hunterofthelefthandpath",
      factionId: "fc_courtofthesevenheadedserpent",
      equipmentIds: ["eq_bowoflethe"],
    });
    const bowState = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      units: [
        { profile: hunter, x: 10, y: 10 },
        { profile: enemyArm, x: 20, y: 10 },
      ],
      activeUnitId: hunter.id,
    });
    const bowAct = extractUnitCombatActions(bowState, ruleset, hunter.id).find(
      (a) => a.isBowOfLethe
    )!;
    const bowS1 = startMultiStepCombatSubAttack({
      state: bowState,
      ruleset,
      attackerId: hunter.id,
      action: bowAct,
      targetUnitId: enemyArm.id,
      manualActionDice: [4, 4],
    });
    assert.equal(bowS1.stage, "combat_pre_injury");
    assert.equal(getPendingCombatPreInjury(bowS1.state)?.payload.bowOfLetheAvailable, true);
    const bowS2 = resolveMultiStepCombatPreInjury({
      state: bowS1.state,
      ruleset,
      bowOfLetheMode: "ignore_armour",
      manualInjuryDice: [4, 4],
    });
    assert.equal(bowS2.committedLogEntry?.targets[0]?.injuryFlatMod, 0);

    // C) Surgical Strike (`sk_surgicalstrike`): pauses vs reducible -2 armour, skips vs IMPERVIOUS-only armour, once per Activation!
    const duelist = makeUnit({
      id: "dul",
      code: "DUL",
      name: "Duelist",
      side: "south",
      modelId: "md_lieutenant",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_sword"],
      advancementIds: ["sk_surgicalstrike"],
    });
    const ssState = makeBoard({
      units: [
        { profile: duelist, x: 10, y: 10 },
        { profile: enemyArm, x: 11.4, y: 10 },
        { profile: enemyImp, x: 10, y: 11.8 },
      ],
      activeUnitId: duelist.id,
    });
    const sword = extractUnitCombatActions(ssState, ruleset, duelist.id).find(
      (a) => a.sourceId === "eq_sword"
    )!;
    // vs IMPERVIOUS-only Hell Knight (-2 IMPERVIOUS, 0 non-IMPERVIOUS) -> Surgical Strike not offered -> 1 click!
    const ssImp = startMultiStepCombatSubAttack({
      state: ssState,
      ruleset,
      attackerId: duelist.id,
      action: sword,
      targetUnitId: enemyImp.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [3, 3],
    });
    assert.equal(ssImp.stage, "done", "Surgical Strike must not pause vs IMPERVIOUS-only armour");

    // vs Reinforced Armour (-2 non-IMPERVIOUS) -> pauses in Step 2!
    const ssArm = startMultiStepCombatSubAttack({
      state: ssState,
      ruleset,
      attackerId: duelist.id,
      action: sword,
      targetUnitId: enemyArm.id,
      manualActionDice: [4, 4],
    });
    assert.equal(ssArm.stage, "combat_pre_injury");
    assert.equal(getPendingCombatPreInjury(ssArm.state)?.payload.surgicalStrikeAvailable, true);
    const ssDone = resolveMultiStepCombatPreInjury({
      state: ssArm.state,
      ruleset,
      useSurgicalStrike: true,
      manualInjuryDice: [4, 4],
    });
    assert.equal(ssDone.committedLogEntry?.targets[0]?.injuryFlatMod, 0);
    assert.ok(ssDone.state.activeActivation?.appliedTriggers.includes("surgical_strike_used"));

    // D) Vomitus `Vile Ferment`: pauses iff attacker has >= 2 Infection; spends -2☣ for +1 Inj Mod!
    const gregori = makeUnit({
      id: "gg",
      code: "GRG",
      name: "Gregori Gula",
      side: "south",
      modelId: "md_gergorigula",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: ["eq_vomitus"],
    });
    const vomState = makeBoard({
      southFaction: "fc_cultoftheblackgrail_fv_thegreathunger",
      units: [
        { profile: gregori, x: 10, y: 10, markers: { infection: 2 } },
        { profile: enemyArm, x: 15, y: 10 },
      ],
      activeUnitId: gregori.id,
    });
    const vomAct = extractUnitCombatActions(vomState, ruleset, gregori.id).find(
      (a) => a.isVomitus
    )!;
    assert.equal(vomAct.rollKind, "auto_success");
    const vomS1 = startMultiStepCombatSubAttack({
      state: vomState,
      ruleset,
      attackerId: gregori.id,
      action: vomAct,
      targetUnitId: enemyArm.id,
    });
    assert.equal(vomS1.stage, "combat_pre_injury");
    assert.equal(getPendingCombatPreInjury(vomS1.state)?.payload.vileFermentAvailable, true);
    const vomS2 = resolveMultiStepCombatPreInjury({
      state: vomS1.state,
      ruleset,
      useVileFerment: true,
      manualInjuryDice: [4, 4],
    });
    assert.equal(vomS2.ok, true);
    assert.equal(vomS2.state.units[gregori.id].markers.infection ?? 0, 0);
    // Vomitus base +1 InjMod + Vile Ferment +1 InjMod - 2 Reinforced Armour = 0 net flat!
    assert.equal(vomS2.committedLogEntry?.targets[0]?.injuryFlatMod, 0);
  });

  it("7. Step 3 Post-Damage Triggers (Corpse Guard & Desiccated Husk Parasite Host; Viscera Cannon Self Sacrifice)", () => {
    const cg = makeUnit({
      id: "cg1",
      code: "CGD",
      name: "Corpse Guard",
      side: "south",
      modelId: "md_corpseguard",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_sword"],
    });
    const husk = makeUnit({
      id: "hk1",
      code: "HSK",
      name: "Desiccated Husk",
      side: "south",
      modelId: "md_corpseguard_husk",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      equipmentIds: ["eq_sword"],
    });
    const foe = makeUnit({
      id: "f1",
      code: "YEO",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });

    // A) Corpse Guard Parasite Host with Blood & Infection -> pauses in Step 3, human picks Remove 1 Blood!
    const cgState = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      units: [
        { profile: cg, x: 10, y: 10, markers: { blood: 2, infection: 1 } },
        { profile: foe, x: 11.5, y: 10 },
      ],
      activeUnitId: cg.id,
    });
    const cgSword = extractUnitCombatActions(cgState, ruleset, cg.id).find(
      (a) => a.sourceId === "eq_sword"
    )!;
    const cgS1 = startMultiStepCombatSubAttack({
      state: cgState,
      ruleset,
      attackerId: cg.id,
      action: cgSword,
      targetUnitId: foe.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [3, 3], // Minor Hit -> +1 Blood on foe
    });
    assert.equal(cgS1.stage, "combat_post_damage");
    const phPay = getPendingCombatPostDamage(cgS1.state)!.payload;
    assert.equal(phPay.parasiteHostEligible, true);
    assert.equal(phPay.parasiteCanRemoveBlood, true);
    assert.equal(phPay.parasiteCanRemoveInfection, true);
    const cgDone = resolveMultiStepCombatPostDamage({
      state: cgS1.state,
      ruleset,
      parasiteHostChoice: "remove_blood",
    });
    assert.equal(cgDone.stage, "done");
    assert.equal(cgDone.state.units[cg.id].markers.blood, 1);
    assert.equal(cgDone.state.units[cg.id].markers.infection, 1);

    // B) Desiccated Husk Parasite Host at 0/0 markers -> skips Step 3!
    const husk0 = makeBoard({
      southFaction: "fc_cultoftheblackgrail_fv_thegreathunger",
      units: [
        { profile: husk, x: 10, y: 10 },
        { profile: foe, x: 11.5, y: 10 },
      ],
      activeUnitId: husk.id,
    });
    const hkSword = extractUnitCombatActions(husk0, ruleset, husk.id).find(
      (a) => a.sourceId === "eq_sword"
    )!;
    const hkSkip = startMultiStepCombatSubAttack({
      state: husk0,
      ruleset,
      attackerId: husk.id,
      action: hkSword,
      targetUnitId: foe.id,
      manualActionDice: [4, 4],
      manualInjuryDice: [3, 3],
    });
    assert.equal(hkSkip.stage, "done", "Parasite Host at 0/0 markers must skip Step 3");

    // C) Viscera Cannon `Self Sacrifice`: pauses when target survives & attacker.blood < 6; skips if OoA or attacker at 6 Blood!
    const pk = makeUnit({
      id: "pk1",
      code: "PKV",
      name: "Plague Knight",
      side: "south",
      modelId: "md_plagueknight",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_visceracannon"],
    });
    const vcState = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      units: [
        { profile: pk, x: 10, y: 10, markers: { blood: 4 } }, // maxPump = min(3, 6-4) = 2!
        { profile: foe, x: 18, y: 10 },
      ],
      activeUnitId: pk.id,
    });
    const vcAct = extractUnitCombatActions(vcState, ruleset, pk.id).find(
      (a) => a.isVisceraCannon
    )!;
    const vcS1 = startMultiStepCombatSubAttack({
      state: vcState,
      ruleset,
      attackerId: pk.id,
      action: vcAct,
      targetUnitId: foe.id,
      manualActionDice: [5, 5],
      manualInjuryDice: [2, 2], // Minor Hit -> survives!
    });
    assert.equal(vcS1.stage, "combat_post_damage");
    assert.equal(getPendingCombatPostDamage(vcS1.state)!.payload.visceraMaxPump, 2);
    const vcDone = resolveMultiStepCombatPostDamage({
      state: vcS1.state,
      ruleset,
      visceraSelfSacrificeCount: 2,
    });
    assert.equal(vcDone.stage, "done");
    assert.equal(vcDone.state.units[pk.id].markers.blood, 6);
    assert.equal(vcDone.state.units[foe.id].markers.infection, 2);

    // Target taken OoA -> skips Step 3!
    const vcOoa = startMultiStepCombatSubAttack({
      state: vcState,
      ruleset,
      attackerId: pk.id,
      action: vcAct,
      targetUnitId: foe.id,
      manualActionDice: [5, 5],
      manualInjuryDice: [6, 6], // OoA!
    });
    assert.equal(vcOoa.stage, "done", "Viscera Cannon must skip Step 3 when target is OoA");

    // Attacker already at 6 Blood -> skips Step 3!
    const vcFull = structuredClone(vcState);
    vcFull.units[pk.id].markers.blood = 6;
    const vcSkip6 = startMultiStepCombatSubAttack({
      state: vcFull,
      ruleset,
      attackerId: pk.id,
      action: vcAct,
      targetUnitId: foe.id,
      manualActionDice: [5, 5],
      manualInjuryDice: [2, 2],
    });
    assert.equal(vcSkip6.stage, "done", "Viscera Cannon must skip Step 3 when attacker has 6 Blood");
  });

  it("8. Ctrl+Z Undo at Step 1B/2/3, 0 Circular Imports, and 113-Step BenchTourBar Parity", () => {
    // A) Ctrl+Z Undo across Step 1B -> Step 2 -> Step 3 via EngineStore.replaceMatchState
    const sorc = makeUnit({
      id: "s1",
      code: "SRC",
      name: "Sorcerer",
      side: "south",
      modelId: "md_sorcerer",
      factionId: "fc_courtofthesevenheadedserpent",
      upgradeIds: ["up_goetic_burninginferno"],
    });
    const foe = makeUnit({
      id: "n1",
      code: "YEO",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
    });
    const init = makeBoard({
      southFaction: "fc_courtofthesevenheadedserpent",
      units: [
        { profile: sorc, x: 10, y: 10, markers: { sin: 2 } },
        { profile: foe, x: 16, y: 10, markers: { blood: 2 } },
      ],
      activeUnitId: sorc.id,
    });
    const store = new EngineStore(ruleset);
    store.replaceMatchState(init);
    const bi1 = extractUnitCombatActions(store.getState(), ruleset, sorc.id).find(
      (a) => a.isBurningInferno && a.sinCostFixed === 1
    )!;

    // Step 1 -> Step 1B (SCATTER 1")
    const r1 = startMultiStepCombatSubAttack({
      state: store.getState(),
      ruleset,
      attackerId: sorc.id,
      action: bi1,
      targetUnitId: foe.id,
      manualActionDice: [3, 3, 2], // 6 -> scatter 1"
    });
    assert.equal(r1.stage, "combat_scatter");
    store.replaceMatchState(r1.state);

    // Step 1B -> Step 2 (land 1" East, hits foe who has 2 Blood!)
    const r2 = resolveMultiStepCombatScatter({
      state: store.getState(),
      ruleset,
      mode: "point",
      angleDeg: 90,
    });
    assert.equal(r2.stage, "combat_pre_injury");
    store.replaceMatchState(r2.state);

    // Undo from Step 2 -> cleanly back at Step 1B (`combat_scatter`)!
    store.undo();
    assert.equal(store.getState().pendingReaction?.kind, "combat_scatter");

    // Undo from Step 1B -> cleanly back to pre-attack state (Sin restored to 2, pendingReaction null)!
    store.undo();
    assert.equal(store.getState().pendingReaction ?? null, null);
    assert.equal(store.getState().units[sorc.id].markers.sin, 2);

    // Step 3 Undo via Parasite Host
    const cg = makeUnit({
      id: "cg1",
      code: "CGD",
      name: "Corpse Guard",
      side: "south",
      modelId: "md_corpseguard",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_sword"],
    });
    const phInit = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      units: [
        { profile: cg, x: 10, y: 10, markers: { blood: 2 } },
        { profile: foe, x: 11.5, y: 10, markers: { blood: 2 } },
      ],
      activeUnitId: cg.id,
    });
    const store2 = new EngineStore(ruleset);
    store2.replaceMatchState(phInit);
    const sw = extractUnitCombatActions(store2.getState(), ruleset, cg.id).find(
      (a) => a.sourceId === "eq_sword"
    )!;
    const p1 = startMultiStepCombatSubAttack({
      state: store2.getState(),
      ruleset,
      attackerId: cg.id,
      action: sw,
      targetUnitId: foe.id,
      manualActionDice: [4, 4],
    });
    assert.equal(p1.stage, "combat_pre_injury");
    store2.replaceMatchState(p1.state);
    const p2 = resolveMultiStepCombatPreInjury({
      state: store2.getState(),
      ruleset,
      manualInjuryDice: [3, 3],
    });
    assert.equal(p2.stage, "combat_post_damage");
    store2.replaceMatchState(p2.state);

    // Undo at Step 3 restores Step 2 cleanly!
    store2.undo();
    assert.equal(store2.getState().pendingReaction?.kind, "combat_pre_injury");

    // `drainPendingMultiStepCombat` drains cleanly without stalling
    const drained = drainPendingMultiStepCombat(store2.getState(), ruleset);
    assert.equal(drained.pendingReaction ?? null, null);

    // MatchActionPacket multi-step round-trip (`declare_attack` -> `resolve_combat_pre_injury` -> `resolve_combat_post_damage`)
    const phMatch = structuredClone(phInit);
    phMatch.scenarioState = {
      phase: "activation",
      startingMoraleCount: { south: 1, north: 1 },
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
    };
    const maRes = applyMatchAction(
      phMatch,
      {
        type: "declare_attack",
        side: "south",
        unitId: cg.id,
        actionKey: sw.actionKey,
        targetUnitId: foe.id,
        multiStep: true,
        manualActionDice: [4, 4],
      },
      ruleset
    );
    assert.equal(maRes.ok, true);
    assert.equal(maRes.state.pendingReaction?.kind, "combat_pre_injury");
    const maStep2 = applyMatchAction(
      maRes.state,
      {
        type: "resolve_combat_pre_injury",
        side: "south",
        reactionId: maRes.state.pendingReaction!.id,
        manualInjuryDice: [3, 3],
      },
      ruleset
    );
    assert.equal(maStep2.ok, true);
    assert.equal(maStep2.state.pendingReaction?.kind, "combat_post_damage");
    const maStep3 = applyMatchAction(
      maStep2.state,
      {
        type: "resolve_combat_post_damage",
        side: "south",
        reactionId: maStep2.state.pendingReaction!.id,
        parasiteHostChoice: "remove_blood",
      },
      ruleset
    );
    assert.equal(maStep3.ok, true);
    assert.equal(maStep3.state.pendingReaction ?? null, null);
    assert.equal(maStep3.state.units[cg.id].markers.blood, 1);

    // B) 0 circular imports across `src/rulesets/v1_0/**` & `src/importers/**`
    // (checking both runtime `import ... from` everywhere, and `export ... from` everywhere except the root `v1_0/index.ts` public barrel).
    const rulesetRootDir = path.resolve(process.cwd(), "src/rulesets/v1_0");
    const importersRootDir = path.resolve(process.cwd(), "src/importers");
    const rootBarrelPath = path.join(rulesetRootDir, "index.ts");
    const tsFiles: string[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && ent.name.endsWith(".ts")) tsFiles.push(full);
      }
    };
    walk(rulesetRootDir);
    walk(importersRootDir);
    const graph = new Map<string, string[]>();
    for (const file of tsFiles) {
      const src = fs.readFileSync(file, "utf8");
      const deps: string[] = [];
      const stmtPattern =
        file === rootBarrelPath
          ? /^\s*import\s+[\s\S]*?from\s+["'](\.[^"']+)["']/gm
          : /^\s*(?:import|export)\s+[\s\S]*?from\s+["'](\.[^"']+)["']/gm;
      for (const m of src.matchAll(stmtPattern)) {
        const raw = m[1];
        const cand = path.resolve(path.dirname(file), raw.endsWith(".ts") ? raw : `${raw}.ts`);
        const idxCand = path.resolve(path.dirname(file), raw, "index.ts");
        const resolved = fs.existsSync(cand) ? cand : fs.existsSync(idxCand) ? idxCand : null;
        if (
          resolved &&
          (resolved.startsWith(rulesetRootDir) || resolved.startsWith(importersRootDir))
        ) {
          deps.push(resolved);
        }
      }
      graph.set(file, deps);
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string, stack: string[]) => {
      visiting.add(node);
      for (const nxt of graph.get(node) ?? []) {
        if (visiting.has(nxt)) {
          assert.fail(`Circular import detected: ${[...stack, nxt].join(" -> ")}`);
        }
        if (!visited.has(nxt)) dfs(nxt, [...stack, nxt]);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const f of tsFiles) {
      if (!visited.has(f)) dfs(f, [f]);
    }

    // C) All 113 tourSteps across 7 Proving Ground faction benches remain 100% valid
    const benches = listFactionProvingGroundBenches();
    assert.ok(listProvingGroundBenches().length >= benches.length);
    let totalSteps = 0;
    for (const bench of benches) {
      for (const step of bench.tourSteps) {
        totalSteps += 1;
        const v = validateBenchTourStep(bench, step, ruleset);
        assert.equal(v.valid, true, `[${bench.id}/${step.id}] ${v.reason}`);
      }
    }
    assert.equal(totalSteps, 113);
  });
});
