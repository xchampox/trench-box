import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  areBaseAndPolygonOverlapping2D,
  evaluateMovePath3D,
  isBaseInAreaTerrain,
  measureMaxBaseFootprintReach2D,
  mmToInches,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type { BaseShape, Point2D, TerrainPiece } from "../src/engine/types";
import {
  canCastDistinctSpell,
  computeChargeMoveAllowance,
  evaluateActivationEconomy,
  evaluatePerversionOfGodsLawsOption,
  evaluateStartOfActivationHooks,
  factionInheritsFrom,
  getEligibleSinBatteries,
  getFactionAncestryChain,
  getSideCritThreshold,
  getUnitTaediumSinGain,
  MERCENARIES_FILTER_ID,
  resolveCatalogFaction,
  resolveCatalogModel,
  resolveFactionRosterModels,
  resolveOpponentPerversionChoice,
  unitHasAnyGoeticPower,
  unitHasTough,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

function makeBoxTerrain(
  id: string,
  presetId: string,
  floorZ: number,
  tags: string[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  blockingZ = floorZ
): TerrainPiece {
  return {
    id,
    label: id,
    presetId,
    floorZ,
    blockingZ,
    tags,
    locked: false,
    points: [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ],
  };
}

describe("Milestone 2 Pass 5A — Trench Crusade v1.1 Compendium Ingestion & Core Physics Sync", () => {
  it("1. validates v1.1 catalog canaries, variant armoury overrides, multi-level extends chains, and 1.0.2 quarantine", () => {
    const cat = v1_0Ruleset.catalog;

    // Zero preloads on boot guardrail
    const bootStore = new EngineStore(v1_0Ruleset);
    assert.equal(Object.keys(bootStore.getState().units).length, 0);
    assert.equal(bootStore.getState().terrain.length, 0);

    // Core Battlekit & Glory item canaries
    const helmet = cat.equipment.eq_combathelmet;
    assert.ok(helmet);
    assert.equal(helmet.cost, 5);
    assert.equal(helmet.currency, "ducats");
    assert.ok(helmet.keywords?.includes("NEGATE SHRAPNEL"));
    assert.ok((helmet.stipulations ?? []).some((s) => /headgear/i.test(s)));

    const reinfArmour = cat.equipment.eq_reinforcedarmour;
    assert.ok(reinfArmour);
    assert.equal(reinfArmour.cost, 40);
    assert.equal(reinfArmour.currency, "ducats");
    assert.ok(
      `${reinfArmour.specialRules ?? ""} ${(reinfArmour.modifiers ?? []).join(" ")}`.includes(
        "-2"
      )
    );

    assert.equal(cat.equipment.eq_chthonicvessel?.cost, 1);
    assert.equal(cat.equipment.eq_chthonicvessel?.currency, "glory");
    assert.equal(cat.equipment.eq_tormentorchain?.cost, 3);
    assert.equal(cat.equipment.eq_tormentorchain?.currency, "glory");
    assert.equal(cat.equipment.eq_ironmaidenflail?.cost, 4);
    assert.equal(cat.equipment.eq_ironmaidenflail?.currency, "glory");

    // Core Grenades include FUMBLE + Gas Grenades keywords
    for (const eqId of [
      "eq_grenades",
      "eq_gasgrenades",
      "eq_incendiarygrenades",
      "eq_molotovcocktail",
    ]) {
      const g = cat.equipment[eqId];
      assert.ok(g, `Missing grenade ${eqId}`);
      assert.ok(
        g.keywords?.includes("FUMBLE"),
        `Expected ${eqId} to carry FUMBLE`
      );
    }
    const gas = cat.equipment.eq_gasgrenades;
    assert.equal(gas.range, '8"');
    for (const kw of [
      "ASSAULT",
      'BLAST 3"',
      "FUMBLE",
      "GAS",
      "IGNORE ARMOUR",
      "IGNORE COVER",
      "IGNORE LONG RANGE",
    ]) {
      assert.ok(gas.keywords?.includes(kw), `Gas Grenades missing ${kw}`);
    }

    // Court base unit profiles
    const praetor = cat.models.md_praetor;
    assert.equal(praetor.cost, 115);
    assert.equal(praetor.currency, "ducats");
    assert.deepEqual(praetor.base, { kind: "round", mm: 50 });
    assert.equal(praetor.movement, 8);
    assert.equal(praetor.movementType, "flying");
    assert.equal(praetor.rangedDice, 3);
    assert.equal(praetor.meleeDice, 3);
    assert.equal(praetor.armour, 0);

    const sorc = cat.models.md_sorcerer;
    assert.equal(sorc.cost, 85);
    assert.deepEqual(sorc.base, { kind: "round", mm: 50 });
    assert.equal(sorc.movement, 6);
    assert.equal(sorc.movementType, "flying");
    assert.equal(sorc.rangedDice, 1);
    assert.equal(sorc.meleeDice, 1);

    const hk = cat.models.md_hellknight;
    assert.equal(hk.cost, 100);
    assert.deepEqual(hk.base, { kind: "round", mm: 40 });
    assert.equal(hk.rangedDice, 0);
    assert.equal(hk.meleeDice, 2);
    assert.equal(hk.armour, -2);
    assert.ok(hk.innateEquipment?.includes("eq_infernalironarmour"));
    assert.ok(
      cat.equipment.eq_infernalironarmour?.keywords?.includes("IMPERVIOUS")
    );

    const hunter = cat.models.md_hunterofthelefthandpath;
    assert.equal(hunter.cost, 110);
    assert.deepEqual(hunter.base, { kind: "round", mm: 32 });
    const slothEntry = Object.values(cat.factions).find(
      (f) => f.id.includes("sloth") && f.extends === "fc_courtofthesevenheadedserpent"
    )!;
    assert.ok(slothEntry);
    assert.equal(hunter.variantOverrides?.[slothEntry.id]?.cost, 5);
    assert.equal(hunter.variantOverrides?.[slothEntry.id]?.currency, "glory");

    assert.equal(cat.models.md_wretched.cost, 20);
    assert.deepEqual(cat.models.md_wretched.base, { kind: "round", mm: 25 });
    assert.equal(cat.models.md_pitlocust.cost, 90);
    assert.deepEqual(cat.models.md_pitlocust.base, {
      kind: "oval",
      widthMm: 30,
      lengthMm: 60,
    });
    assert.equal(cat.models.md_yokefiend.cost, 35);
    assert.deepEqual(cat.models.md_yokefiend.base, { kind: "round", mm: 32 });
    assert.equal(cat.models.md_desecratedsaint.cost, 140);
    assert.deepEqual(cat.models.md_desecratedsaint.base, {
      kind: "round",
      mm: 60,
    });
    assert.equal(cat.models.md_desecratedsaint.armour, -3);

    // Sloth exclusive items & variant armoury overrides
    const matchlock = cat.equipment.eq_desidianmatchlock;
    assert.equal(matchlock.cost, 10);
    assert.equal(matchlock.range, '12"/Melee');
    assert.equal(matchlock.meleeCapable, true);
    assert.ok(matchlock.keywords?.includes("PISTOL"));
    assert.equal(cat.equipment.eq_floweroflytos.cost, 10);
    assert.equal(cat.equipment.eq_shroudofbalak.cost, 50);
    assert.ok(cat.equipment.eq_shroudofbalak.keywords?.includes("TOUGH"));
    assert.equal(cat.equipment.eq_iscariotsrope.cost, 2);
    assert.equal(cat.equipment.eq_iscariotsrope.currency, "glory");

    const slothOphidian = (slothEntry.armoury ?? []).find(
      (a) => a.itemId === "eq_ophidianrifle"
    );
    assert.ok(slothOphidian);
    assert.ok(
      !(slothOphidian.stipulations ?? []).some((s) => /elite only/i.test(s))
    );
    assert.equal(slothOphidian.limit ?? null, null);
    assert.ok(
      (slothEntry.globalBattlekitRules ?? []).some(
        (r) =>
          r.ifHasKeyword === "HEAVY" && r.addKeywords?.includes("CUMBERSOME")
      )
    );

    const prideEntry = Object.values(cat.factions).find(
      (f) => f.id.includes("pride") && f.extends === "fc_courtofthesevenheadedserpent"
    )!;
    const prideFlag = (prideEntry.armoury ?? []).find(
      (a) => a.itemId === "eq_troopflag"
    );
    assert.ok(prideFlag);
    assert.equal(prideFlag.cost, 10);
    assert.equal(prideFlag.currency, "ducats");

    const envyEntry = Object.values(cat.factions).find(
      (f) => f.id.includes("envy") && f.extends === "fc_courtofthesevenheadedserpent"
    )!;
    const envyFlail = (envyEntry.armoury ?? []).find(
      (a) => a.itemId === "eq_ironmaidenflail"
    );
    assert.ok(envyFlail);
    assert.equal(envyFlail.cost, 4);
    assert.equal(envyFlail.currency, "glory");
    const saintFlailOverride = envyFlail.unitOverrides?.[0];
    assert.ok(saintFlailOverride);
    assert.equal(saintFlailOverride.cost, 40);
    assert.equal(saintFlailOverride.currency, "ducats");
    assert.ok(saintFlailOverride.addedKeywords?.includes("FIRE"));
    assert.ok(saintFlailOverride.addedKeywords?.includes("INNATE"));

    // Burning Inferno 1 / 2 / 3 Sin scaling
    const inferno = cat.upgrades.up_goetic_burninginferno;
    assert.ok(inferno?.sinScaling);
    assert.equal(Object.keys(inferno.sinScaling).length, 3);
    assert.ok(inferno.sinScaling["1"].keywords.includes('BLAST 1"'));
    assert.ok(inferno.sinScaling["2"].keywords.includes("ARMOUR PIERCING"));
    assert.ok(inferno.sinScaling["2"].keywords.includes('BLAST 2"'));
    assert.ok(inferno.sinScaling["3"].keywords.includes('BLAST 3"'));
    assert.ok(
      inferno.sinScaling["3"].conditionalKeywords?.includes("IGNORE ARMOUR")
    );

    // Multi-level extends chain (3 levels: Drowned Choir -> Heretic Naval Raiders -> Heretic Legions)
    const drownedChoir = Object.values(cat.factions).find((f) =>
      f.name.toLowerCase().includes("drowned choir")
    );
    assert.ok(drownedChoir);
    const chain = getFactionAncestryChain(cat, drownedChoir.id);
    assert.equal(chain.length, 3);
    assert.equal(chain[2], "fc_hereticlegion");
    assert.equal(
      factionInheritsFrom(cat, drownedChoir.id, "fc_hereticlegion"),
      true
    );

    // 1.0.2 Quarantine: Great Hunger & Red Brigade carry rulesVersion "1.0.2" and never overwrite v1.1 core entries
    const v102Lists = Object.values(cat.factions).filter(
      (f) => f.rulesVersion === "1.0.2"
    );
    assert.ok(v102Lists.length >= 2);
    assert.equal(cat.equipment.eq_combathelmet.rulesVersion, "1.1");
    assert.equal(cat.models.md_yeoman.rulesVersion, "1.1");
    assert.equal(cat.models.md_plagueknight.rulesVersion, "1.1");
  });

  it("2. enforces v1.1 40% ledge overhang, >50% area-terrain membership, 50% gap squeeze with mid-squeeze backoff, and <=3.0\" inclusive trench exit", () => {
    assert.equal(v1_0Ruleset.movement.maxLedgeOverhangRatio, 0.4);
    assert.equal(v1_0Ruleset.movement.areaTerrainMinOverlapRatio, 0.5);
    assert.equal(v1_0Ruleset.movement.gapSqueezeRatio, 0.5);

    const base60: BaseShape = { kind: "round", mm: 60 }; // diameter 2.3622", radius 1.1811"
    const r60 = mmToInches(60) / 2;

    // A) > 50% Area-Terrain Membership ("In Terrain")
    const swamp = makeBoxTerrain(
      "swamp_area",
      "difficult",
      0,
      ["difficult", "dangerous"],
      { minX: 18, maxX: 24, minY: 18, maxY: 24 },
      0
    );
    // Center right on boundary x=18, y=21 -> exactly 50.0% overlap -> NOT in terrain (must be strictly > 50%)!
    assert.equal(
      isBaseInAreaTerrain({ center: { x: 18, y: 21 }, rot: 0, base: base60 }, swamp.points, 0.5),
      false
    );
    // Center slightly inside x=18.2, y=21 -> > 50% overlap -> IN terrain!
    assert.equal(
      isBaseInAreaTerrain({ center: { x: 18.2, y: 21 }, rot: 0, base: base60 }, swamp.points, 0.5),
      true
    );

    // Moving parallel outside x=17.85 (less than 50% base grazing swamp) incurs 0 difficult penalty and 0 dangerous trigger
    const grazeMove = evaluateMovePath3D({
      rawPoints: [
        { x: 17.85, y: 17 },
        { x: 17.85, y: 23 },
      ],
      startZ: 0,
      rot: 0,
      base: base60,
      effHeight: 3.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [swamp],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(grazeMove.traversedDifficultPenalty, false);
    assert.equal(grazeMove.traversedHazardTags.includes("dangerous"), false);
    assert.equal(grazeMove.isClamped, false);

    // B) 50% Base Minor Width Gap Squeeze + Mid-Squeeze Move-Cap Backoff
    // 31mm (~1.22") narrow opening between two impassable walls at y in [18..22]: >= 50% of 60mm (30mm = 1.1811")
    const leftWall = makeBoxTerrain(
      "wall_l",
      "landmark",
      4,
      ["blocking", "impassable"],
      { minX: 10, maxX: 19.39, minY: 18, maxY: 22 },
      4
    );
    const rightWall = makeBoxTerrain(
      "wall_r",
      "landmark",
      4,
      ["blocking", "impassable"],
      { minX: 20.61, maxX: 30, minY: 18, maxY: 22 },
      4
    );

    // With 10" Move, 60mm Saint squeezes straight through the 1.22" gap and lands cleanly at (20, 25)
    const fullSqueeze = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 25 },
      ],
      startZ: 0,
      rot: 0,
      base: base60,
      effHeight: 3.0,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [leftWall, rightWall],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(fullSqueeze.gapTooNarrow, false);
    assert.equal(fullSqueeze.isClamped, false);
    assert.deepEqual(fullSqueeze.landingPos, { x: 20, y: 25 });

    // With only 5.0" Move, raw clamp lands at (20, 20) mid-squeeze where 100% of 60mm base overlaps both walls ->
    // engine backs off to entrance south of y = 18 - r60 (~16.82") so 100% of base fits without overlapping impassable!
    const shortSqueeze = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 25 },
      ],
      startZ: 0,
      rot: 0,
      base: base60,
      effHeight: 3.0,
      maxMove: 5,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [leftWall, rightWall],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(shortSqueeze.isClamped, true);
    assert.ok(shortSqueeze.landingPos.y <= 18 - r60 + 1e-2);
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        { center: shortSqueeze.landingPos, rot: 0, base: base60 },
        leftWall.points,
        1e-4
      ),
      false
    );
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        { center: shortSqueeze.landingPos, rot: 0, base: base60 },
        rightWall.points,
        1e-4
      ),
      false
    );

    // C) <= 1.0" Step-Up and <= 3.0" Inclusive Trench Exit = Open terrain (0 ClimbEvents, 0" climb cost)
    const lowStep = makeBoxTerrain(
      "step_1in",
      "low_wall",
      1.0,
      ["cover"],
      { minX: 17, maxX: 23, minY: 18, maxY: 24 },
      1.0
    );
    const stepEval = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 16 },
        { x: 20, y: 21 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [lowStep],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(stepEval.landingZ, 1);
    assert.equal(stepEval.totalClimbCost, 0);
    assert.equal(stepEval.climbEvents.length, 0);

    const trench3 = makeBoxTerrain(
      "trench_3in",
      "trench",
      -3.0,
      ["cover", "trench"],
      { minX: 16, maxX: 24, minY: 18, maxY: 24 },
      0
    );
    const trenchExit3 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 21 },
        { x: 20, y: 16 },
      ],
      startZ: -3.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench3],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(trenchExit3.landingZ, 0);
    assert.equal(trenchExit3.totalClimbCost, 3);
    assert.equal(trenchExit3.climbEvents.length, 0);
    assert.equal(trenchExit3.openClimbEvents.length, 1);
  });

  it("3. enforces FLYING impassable/hazard rules, 12.0\" Charge speed cap, and 30x60mm Oval Anti-Pivot reach cap", () => {
    const landmark = makeBoxTerrain(
      "imp_spire",
      "landmark",
      5,
      ["blocking", "impassable"],
      { minX: 18, maxX: 22, minY: 18, maxY: 22 },
      5
    );
    const hazardMid = makeBoxTerrain(
      "mid_minefield",
      "dangerous",
      0,
      ["dangerous", "mined"],
      { minX: 17, maxX: 23, minY: 18, maxY: 22 },
      0
    );

    // A) FLYING crosses IMPASSABLE landmark & mid-move DANGEROUS/MINED terrain without detouring or triggering mid-flight hazards!
    const flyOver = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 25 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 50 },
      effHeight: 2.5,
      maxMove: 12,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [landmark, hazardMid],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(flyOver.routedAroundObstacle, false);
    assert.deepEqual(flyOver.landingPos, { x: 20, y: 25 });
    assert.equal(flyOver.traversedHazardTags.length, 0);
    assert.equal(flyOver.fallEvents.length, 0);

    // If FLYING finishes its move inside Dangerous/Mined terrain, hazard tags DO trigger
    const flyLandInHazard = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 50 },
      effHeight: 2.5,
      maxMove: 8,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [hazardMid],
      movementRules: v1_0Ruleset.movement,
    });
    assert.ok(flyLandInHazard.traversedHazardTags.includes("dangerous"));
    assert.ok(flyLandInHazard.traversedHazardTags.includes("mined"));

    // If FLYING runs out of movement before clearing the far rim of an IMPASSABLE landmark, it backs off before the landmark
    const flyShortOverLandmark = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 25 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 50 }, // radius ~0.984"
      effHeight: 2.5,
      maxMove: 7.4, // reaches y=22.4 (still overlaps y=22 far rim by ~0.58"!)
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [landmark],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        {
          center: flyShortOverLandmark.landingPos,
          rot: 0,
          base: { kind: "round", mm: 50 },
        },
        landmark.points,
        1e-4
      ),
      false
    );

    // B) 12.0" Charge Speed Cap & 30x60mm Oval Anti-Pivot Rule
    const store = new EngineStore(v1_0Ruleset);
    const locustId = store.spawnUnit({
      side: "south",
      modelId: "md_pitlocust",
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      silhouetteHeight: 1.75,
      move: 8,
      x: 20,
      y: 10,
      rot: 90, // Broadside East-West (North edge at y = 10 + 0.5906 = 10.5906")
    });
    const locustProfile = store.findUnitProfile(locustId)!;

    // 8" Move + D6(6) = 14" -> capped strictly at 12.0"
    assert.equal(
      computeChargeMoveAllowance(locustProfile, v1_0Ruleset, false, 6),
      12
    );

    // Start activation broadside at (20, 10), rot=90
    store.startUnitActivation({
      unitId: locustId,
      moveAllowanceInches: 8,
      dashAllowanceInches: 8,
    });

    // Subcase 1: Dragging 8" North AFTER pivoting to rot=0 evaluates footprintReachCap <= 8.0"
    const pivotedDrag = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 10 },
        { x: 20, y: 18 },
      ],
      startZ: 0,
      rot: 0, // Lengthwise North-South (ry = 1.1811" vs start rx = 0.5906" -> +0.59" pivot gain without clamp!)
      base: locustProfile.base,
      effHeight: 1.75,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [],
      movementRules: v1_0Ruleset.movement,
      footprintReachCap: {
        startCenter: { x: 20, y: 10 },
        startRot: 90,
        maxReachInches: 8,
      },
    });
    assert.equal(pivotedDrag.isClamped, true);
    const dragReach = measureMaxBaseFootprintReach2D(
      { center: { x: 20, y: 10 }, rot: 90, base: locustProfile.base },
      { center: pivotedDrag.landingPos, rot: 0, base: locustProfile.base }
    );
    assert.ok(dragReach <= 8.0 + 2e-3);
    assert.ok(pivotedDrag.landingPos.y < 17.45);

    // Subcase 2: Commit 8" broadside move to (20, 18) at rot=90, THEN rotate 90° to rot=0 -> store clamps center back!
    store.commitActivatedUnitMove({
      unitId: locustId,
      x: 20,
      y: 18,
      z: 0,
      spentInches: 8,
      mode: "move",
    });
    assert.equal(store.getState().units[locustId].y, 18);

    store.rotateUnit(locustId, -90); // rot becomes 0 (North-South)
    const afterRotate = store.getState().units[locustId];
    const postRotateReach = measureMaxBaseFootprintReach2D(
      { center: { x: 20, y: 10 }, rot: 90, base: locustProfile.base },
      {
        center: { x: afterRotate.x, y: afterRotate.y },
        rot: afterRotate.rot,
        base: locustProfile.base,
      }
    );
    assert.ok(postRotateReach <= 8.0 + 1e-2);
    assert.ok(afterRotate.y < 17.45);
  });

  it("4. enforces Court v1.1 Sloth (ELITE +2 vs non-ELITE +1 Taedium, Shroud of Balak TOUGH & 2nd-cast lockout), Pride (Superior, Non Pavebo Sin-pool lock, Proud Standard 11+ crit), and opponent-chosen Perversion contract", () => {
    // A) Silk Bed of Sloth: ELITE (+2 Sin) vs non-ELITE (+1 Sin) Taedium + Shroud of Balak
    const slothStore = new EngineStore(v1_0Ruleset);
    slothStore.updateMatchMeta({
      rosterNames: { south: "The Silk Bed of Sloth" },
    });

    const slothSorcId = slothStore.spawnUnit({
      side: "south",
      modelId: "md_sorcerer",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.5,
      move: 6,
      fly: true,
      keywords: ["DEMONIC", "ELITE"],
      loadout: {
        equipment: [{ id: "eq_shroudofbalak", name: "Shroud of Balak" }],
        abilities: [],
        upgrades: [
          { id: "up_goetic_burninginferno", name: "Burning Inferno" },
          { id: "up_goetic_sloth_charmofacedia", name: "Charm of Acedia" },
        ],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      x: 10,
      y: 10,
    });
    const slothYokeId = slothStore.spawnUnit({
      side: "south",
      modelId: "md_yokefiend",
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      keywords: ["DEMONIC"],
      x: 14,
      y: 10,
    });

    const sorcProf = slothStore.findUnitProfile(slothSorcId)!;
    const yokeProf = slothStore.findUnitProfile(slothYokeId)!;

    assert.equal(getUnitTaediumSinGain(sorcProf, v1_0Ruleset.catalog), 2);
    assert.equal(getUnitTaediumSinGain(yokeProf, v1_0Ruleset.catalog), 1);
    assert.equal(unitHasTough(sorcProf, v1_0Ruleset.catalog), true);
    assert.equal(unitHasTough(yokeProf, v1_0Ruleset.catalog), false);

    // Non-ELITE Yoke Fiend activation shows +1 Sin Taedium
    slothStore.startUnitActivation({
      unitId: slothYokeId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    const yokeEcon = evaluateActivationEconomy(
      slothStore.getState(),
      v1_0Ruleset,
      slothYokeId
    )!;
    assert.equal(yokeEcon.taediumSinGain, 1);

    // Shroud of Balak Cast Spell sequencing:
    // 1) Cast Spell A once -> can double-cast Spell A (only 1 Cast Spell Action taken so far)
    assert.equal(
      canCastDistinctSpell(["up_goetic_burninginferno"], "up_goetic_burninginferno", true)
        .allowed,
      true
    );
    // 2) After double-casting Spell A (["A", "A"]) -> NO further Cast Spell Actions allowed at all!
    assert.equal(
      canCastDistinctSpell(
        ["up_goetic_burninginferno", "up_goetic_burninginferno"],
        "up_goetic_sloth_charmofacedia",
        true
      ).allowed,
      false
    );
    slothStore.startUnitActivation({
      unitId: slothSorcId,
      moveAllowanceInches: 6,
      dashAllowanceInches: 0,
    });
    slothStore.castActivationSpell({
      spellId: "up_goetic_burninginferno",
      deductions: [],
    });
    slothStore.castActivationSpell({
      spellId: "up_goetic_burninginferno",
      deductions: [],
    });
    const afterDoubleEcon = evaluateActivationEconomy(
      slothStore.getState(),
      v1_0Ruleset,
      slothSorcId
    )!;
    assert.equal(afterDoubleEcon.castSpellStatus.enabled, false);

    // 3) If instead Sorcerer casts Spell A then Spell B (2 Cast Spell Actions taken), it CANNOT double-cast Spell A or Spell B afterward!
    assert.equal(
      canCastDistinctSpell(
        ["up_goetic_burninginferno", "up_goetic_sloth_charmofacedia"],
        "up_goetic_burninginferno",
        true
      ).allowed,
      false
    );

    // B) High Cathedra of Pride: Superior, Non Pavebo Sin-pool restriction, and Proud Standard (11+ crit)
    const prideStore = new EngineStore(v1_0Ruleset);
    prideStore.updateMatchMeta({
      rosterNames: { south: "The High Cathedra of Pride" },
    });

    const prideSorcId = prideStore.spawnUnit({
      side: "south",
      code: "SRC",
      modelId: "md_sorcerer",
      base: { kind: "round", mm: 50 },
      silhouetteHeight: 2.5,
      move: 6,
      fly: true,
      keywords: ["DEMONIC", "ELITE"],
      initialMarkers: { sin: 2 },
      x: 20,
      y: 10,
    });
    const prideHkId = prideStore.spawnUnit({
      side: "south",
      code: "HK1",
      modelId: "md_hellknight", // Innate Goetic Power (Blood Magic) + Troop Flag
      base: { kind: "round", mm: 40 },
      silhouetteHeight: 2.0,
      move: 6,
      keywords: ["DEMONIC", "ELITE"],
      loadout: {
        equipment: [{ id: "eq_troopflag", name: "Troop Flag" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
      initialMarkers: { sin: 3 },
      x: 24,
      y: 10,
    });
    const prideHunterId = prideStore.spawnUnit({
      side: "south",
      code: "HNT",
      modelId: "md_hunterofthelefthandpath", // Innate Goetic Powers
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      keywords: ["DEMONIC", "ELITE"],
      initialMarkers: { sin: 2 },
      x: 27,
      y: 10,
    });
    const prideYokeId = prideStore.spawnUnit({
      side: "south",
      code: "YF1",
      modelId: "md_yokefiend", // 0 Goetic Powers
      base: { kind: "round", mm: 32 },
      silhouetteHeight: 1.5,
      move: 6,
      keywords: ["DEMONIC"],
      initialMarkers: { sin: 2 },
      x: 16,
      y: 10,
    });
    const prideLocustId = prideStore.spawnUnit({
      side: "south",
      code: "PLC",
      modelId: "md_pitlocust", // 0 Goetic Powers
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      silhouetteHeight: 1.75,
      move: 8,
      keywords: ["DEMONIC"],
      initialMarkers: { sin: 1 },
      x: 12,
      y: 10,
    });
    const prideSaintId = prideStore.spawnUnit({
      side: "south",
      code: "SNT",
      modelId: "md_desecratedsaint_pride", // 0 Goetic Powers
      base: { kind: "round", mm: 60 },
      silhouetteHeight: 3.0,
      move: 6,
      keywords: ["DEMONIC", "ELITE"],
      initialMarkers: { sin: 4 },
      x: 8,
      y: 10,
    });

    // Enemy Wretched within 18" (y=24 -> gap ~12.5" <= 18") and clear LoS of Pride Sorcerer
    const enemyWretchedId = prideStore.spawnUnit({
      side: "north",
      code: "EWR",
      modelId: "md_wretched",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.5,
      move: 6,
      x: 20,
      y: 24,
    });

    assert.equal(
      unitHasAnyGoeticPower(
        prideStore.findUnitProfile(prideSorcId)!,
        v1_0Ruleset.catalog
      ),
      true
    );
    assert.equal(
      unitHasAnyGoeticPower(
        prideStore.findUnitProfile(prideHkId)!,
        v1_0Ruleset.catalog
      ),
      true
    );
    assert.equal(
      unitHasAnyGoeticPower(
        prideStore.findUnitProfile(prideHunterId)!,
        v1_0Ruleset.catalog
      ),
      true
    );
    assert.equal(
      unitHasAnyGoeticPower(
        prideStore.findUnitProfile(prideYokeId)!,
        v1_0Ruleset.catalog
      ),
      false
    );
    assert.equal(
      unitHasAnyGoeticPower(
        prideStore.findUnitProfile(prideLocustId)!,
        v1_0Ruleset.catalog
      ),
      false
    );
    assert.equal(
      unitHasAnyGoeticPower(
        prideStore.findUnitProfile(prideSaintId)!,
        v1_0Ruleset.catalog
      ),
      false
    );

    // Superior start-of-activation hook triggers from enemy Wretched within <=18" LoS
    const prideHooks = evaluateStartOfActivationHooks(
      prideStore.getState(),
      v1_0Ruleset,
      prideSorcId
    );
    assert.ok(prideHooks.some((h) => h.key === "pride_superior"));

    // Move enemy Wretched out to y=32 (>18" away) -> Superior hook disappears
    prideStore.moveUnit(enemyWretchedId, 20, 32);
    const prideHooksFar = evaluateStartOfActivationHooks(
      prideStore.getState(),
      v1_0Ruleset,
      prideSorcId
    );
    assert.equal(
      prideHooksFar.some((h) => h.key === "pride_superior"),
      false
    );

    // Non Pavebo Sin-pool lock: Pride Sorcerer can spend own Sin + Yoke Fiend + Pit Locust + Desecrated Saint,
    // CANNOT spend Sin from Hell Knight or Hunter of the Left-Hand Path!
    const prideBatteries = getEligibleSinBatteries(
      prideStore.getState(),
      v1_0Ruleset,
      "south",
      prideSorcId
    );
    const batteryIds = new Set(prideBatteries.map((b) => b.unitId));
    assert.equal(batteryIds.has(prideSorcId), true);
    assert.equal(batteryIds.has(prideYokeId), true);
    assert.equal(batteryIds.has(prideLocustId), true);
    assert.equal(batteryIds.has(prideSaintId), true);
    assert.equal(batteryIds.has(prideHkId), false);
    assert.equal(batteryIds.has(prideHunterId), false);

    // Proud Standard: standing Hell Knight with Troop Flag lowers Pride critThreshold to 11 (reverts to 12 when Down)
    assert.equal(
      getSideCritThreshold(prideStore.getState(), v1_0Ruleset, "south"),
      11
    );
    assert.equal(
      getSideCritThreshold(prideStore.getState(), v1_0Ruleset, "north"),
      12
    );
    prideStore.toggleUnitFlag(prideHkId, "down");
    assert.equal(
      getSideCritThreshold(prideStore.getState(), v1_0Ruleset, "south"),
      12
    );

    // C) Perversion of God's Laws: strictly opponent/attacker-chosen per Blood Marker dealt
    const pervOpt = evaluatePerversionOfGodsLawsOption(
      prideStore.getState(),
      v1_0Ruleset,
      prideYokeId,
      3
    );
    assert.equal(pervOpt.choiceOwner, "opponent");
    assert.equal(pervOpt.defenderCanChoose, false);
    assert.equal(pervOpt.eligible, true);
    assert.equal(pervOpt.maxSinRemovableByOpponent, 2); // Yoke Fiend has 2 Sin, 3 incoming Blood

    const resolvedPerv = resolveOpponentPerversionChoice({
      incomingBloodMarkers: 3,
      currentSinMarkers: 2,
      opponentChosenSinToRemove: 1,
    });
    assert.equal(resolvedPerv.choiceOwner, "opponent");
    assert.equal(resolvedPerv.sinMarkersToRemove, 1);
    assert.equal(resolvedPerv.bloodMarkersToPlace, 2);
  });

  it("5. enforces pure-PDF catalog hygiene, sibling isolation, replacesUnitId overrides, recruitment exclusions, and Mercenary grouping", () => {
    const cat = v1_0Ruleset.catalog;

    // 1. Every faction & model originates from a real PDF (zero pre-5A ghost entries)
    for (const f of Object.values(cat.factions)) {
      assert.ok(f.sourcePdf, `Faction ${f.id} missing sourcePdf`);
    }
    for (const m of Object.values(cat.models)) {
      assert.ok(m.sourcePdf, `Model ${m.id} missing sourcePdf`);
    }
    assert.equal(
      cat.factions.fc_newantioch_fv_kingdomofalbaassaultdetatchment,
      undefined
    );
    assert.equal(cat.factions.fc_ironsultanate_fv_fidaiofalamut, undefined);
    assert.equal(
      cat.factions.fc_newantioch_fc_stortruppenofthefreestateofprussia,
      undefined
    );
    assert.equal(cat.models.md_wretched_court, undefined);
    assert.equal(cat.models.md_shocktroopers, undefined);
    assert.equal(cat.models.md_yeoman_survivor, undefined);

    // Hidden legacy aliases resolve old Trench Companion exports without polluting catalog.json
    assert.equal(
      resolveCatalogFaction(
        cat,
        "fc_newantioch_fv_kingdomofalbaassaultdetatchment"
      )?.id,
      "fc_newantioch_fv_kingdomofalbaassaultdetachment"
    );
    assert.equal(
      resolveCatalogFaction(
        cat,
        "fc_newantioch_fc_stortruppenofthefreestateofprussia"
      )?.id,
      "fc_newantioch_fv_freestateofprussia"
    );
    assert.equal(
      resolveCatalogFaction(cat, "fc_ironsultanate_fv_fidaiofalamut")?.id,
      "fc_ironsultanate_fv_assassinsofalamut"
    );
    assert.equal(resolveCatalogModel(cat, "md_wretched_court")?.id, "md_wretched");
    assert.equal(
      resolveCatalogModel(cat, "md_shocktroopers")?.id,
      "md_shocktrooper"
    );

    // 2. Base Court: 8 core units (only 1 Desecrated Saint, 1 Wretched) + 3 Mercenaries
    const baseCourt = resolveFactionRosterModels(
      cat,
      "fc_courtofthesevenheadedserpent"
    );
    assert.deepEqual(
      baseCourt.inFactionModels.map((m) => m.name),
      [
        "Desecrated Saint",
        "Hell Knights",
        "Hunter of the Left-Hand Path",
        "Pit Locusts",
        "Praetor",
        "Sorcerer",
        "Wretched of the Court",
        "Yoke Fiends",
      ]
    );
    assert.deepEqual(
      baseCourt.mercenaryModels.map((m) => m.name),
      ["Goetic Warlock", "Scripture Guardian", "Sin Eater", "Trench Companion"]
    );

    // 3. Sloth: Desecrated Saint (Sloth) replaces base Desecrated Saint, zero sibling Sin Saints
    const sloth = resolveFactionRosterModels(
      cat,
      "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth"
    );
    assert.deepEqual(
      sloth.inFactionModels.map((m) => m.name),
      [
        "Desecrated Saint (Sloth)",
        "Hell Knights",
        "Hunter of the Left-Hand Path",
        "Pit Locusts",
        "Praetor",
        "Sorcerer",
        "Wretched of the Court",
        "Yoke Fiends",
      ]
    );
    assert.deepEqual(
      sloth.mercenaryModels.map((m) => m.name),
      ["Goetic Warlock", "Scripture Guardian", "Sin Eater", "Trench Companion"]
    );

    // 4. Envy: Desecrated Saint (Envy) replaces base Saint, NO Praetor and NO Sorcerer
    const envy = resolveFactionRosterModels(
      cat,
      "fc_courtofthesevenheadedserpent_fv_theblackklismosofenvy"
    );
    assert.deepEqual(
      envy.inFactionModels.map((m) => m.name),
      [
        "Desecrated Saint (Envy)",
        "Hell Knights",
        "Hunter of the Left-Hand Path",
        "Pit Locusts",
        "Wretched of the Court",
        "Yoke Fiends",
      ]
    );

    // 5. Greed & Gluttony: recruitment exclusions + promoted Mercenaries not duplicated in Mercenaries group
    const greed = resolveFactionRosterModels(
      cat,
      "fc_courtofthesevenheadedserpent_fv_thegoldenseatofgreed"
    );
    assert.equal(
      greed.inFactionModels.some((m) => m.id === "md_hunterofthelefthandpath"),
      false
    );
    assert.equal(
      greed.inFactionModels.some((m) => m.id === "md_goeticwarlock"),
      true
    );
    assert.equal(
      greed.mercenaryModels.some((m) => m.id === "md_goeticwarlock"),
      false
    );

    const gluttony = resolveFactionRosterModels(
      cat,
      "fc_courtofthesevenheadedserpent_fv_thehungeringthroneofgluttony"
    );
    assert.equal(
      gluttony.inFactionModels.some((m) => m.id === "md_sineater"),
      true
    );
    assert.equal(
      gluttony.mercenaryModels.some((m) => m.id === "md_sineater"),
      false
    );

    // 6. Kingdom of Alba: replaces Lieutenant / MHI / Shock Troopers cleanly, ZERO Éire Rangers or Holy Warrior bleed
    const alba = resolveFactionRosterModels(
      cat,
      "fc_newantioch_fv_kingdomofalbaassaultdetachment"
    );
    assert.deepEqual(
      alba.inFactionModels.map((m) => m.name),
      [
        "Combat Engineers",
        "Combat Medic",
        "Lieutenant (Kingdom of Alba)",
        "Mechanized Heavy Infantry (Kingdom of Alba)",
        "Shock Troopers (Kingdom of Alba)",
        "Sniper Priests",
        "Trench Cleric",
        "Yeomen",
      ]
    );
    assert.equal(
      alba.inFactionModels.some((m) => /eire|éire|holy warrior/i.test(m.name)),
      false
    );
    assert.equal(
      alba.mercenaryModels.some((m) => m.id === "md_observer"),
      true
    );
    assert.equal(
      alba.mercenaryModels.some(
        (m) => m.id === "md_sineater" || m.id === "md_goeticwarlock"
      ),
      false
    );

    // 7. Mercenaries & Unaligned filter + Trench Ghosts mercenary ban
    const mercsOnly = resolveFactionRosterModels(cat, MERCENARIES_FILTER_ID);
    assert.equal(mercsOnly.inFactionModels.length, 0);
    assert.ok(mercsOnly.mercenaryModels.length >= 10);

    const trenchGhosts = resolveFactionRosterModels(
      cat,
      "fc_hereticlegion_fv_trenchghosts"
    );
    assert.equal(trenchGhosts.mercenaryModels.length, 0);
  });
});
