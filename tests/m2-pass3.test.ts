import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  areBasesOverlapping2D,
  buildTerrainFootprint,
  computeMeleeEngagements,
  evaluateMovePath3D,
  measureBaseEdgeGap2D,
  pointInPolygon,
  resolveNonOverlappingPosition,
  type UnitFootprint3D,
} from "../src/engine/geometry";
import {
  EngineStore,
  parseAndValidateMatchStateJson,
} from "../src/engine/state";
import type { TerrainPiece } from "../src/engine/types";
import {
  deriveTokenCodeStem,
  generateSmartTokenCodes,
  parseTrenchCompanionWarband,
  stagedModelToDeployUnit,
} from "../src/importers/trenchCompanion";
import {
  resolveModelBase,
  resolveUnitAuras,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { unitHasMountaineerKit } from "../src/ui/assistToast";

function makeTerrain(
  id: string,
  presetId: string,
  floorZ: number,
  tags: string[],
  center = { x: 20, y: 20 }
): TerrainPiece {
  return {
    id,
    label: id,
    presetId,
    floorZ,
    blockingZ: floorZ,
    tags,
    locked: false,
    points: buildTerrainFootprint("box_6x6", center), // [17..23] x [17..23]
  };
}

describe("Milestone 2 Pass 3 — Geometry, Physics, Verticality & Catalog Hardening", () => {
  it("1. computes true 3D hypotenuse distance for FLYING units with zero climb/fall events", () => {
    const ruin = makeTerrain("ruin_3", "ruin", 3, [
      "cover",
      "blocking",
      "climbable",
      "elevated",
    ]);

    // Move 4" horizontally from (20, 14, z=0) onto +3" ruin roof at (20, 18, z=3) -> 3-4-5 right triangle!
    const res = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 18 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "oval", widthMm: 30, lengthMm: 60 },
      effHeight: 1.7,
      maxMove: 8,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin],
      movementRules: v1_0Ruleset.movement,
    });

    assert.equal(res.horizLength, 4);
    assert.equal(res.landingZ, 3);
    assert.ok(Math.abs(res.effectiveMoveDist - 5.0) < 1e-6);
    assert.equal(res.totalClimbCost, 0);
    assert.equal(res.isClamped, false);
    assert.equal(res.climbEvents.length, 0);
    assert.equal(res.fallEvents.length, 0);

    // Flying drop from +3" roof to 0" open ground triggers zero FallEvent
    const dropRes = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 18 },
        { x: 20, y: 14 },
      ],
      startZ: 3,
      rot: 0,
      base: { kind: "round", mm: 50 },
      effHeight: 3.55,
      maxMove: 8,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(dropRes.landingZ, 0);
    assert.ok(Math.abs(dropRes.effectiveMoveDist - 5.0) < 1e-6);
    assert.equal(dropRes.fallEvents.length, 0);

    // Flying Move-Cap Clamp in 3D: maxMove=5" trying to fly 6" horizontally onto +3" roof
    const clampedFly = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 5,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(clampedFly.isClamped, true);
    assert.equal(clampedFly.landingZ, 3);
    assert.ok(Math.abs(clampedFly.landingPos.y - 18) < 1e-3); // 4" horiz + 3" Z = 5" 3D cap
  });

  it("2. enforces Ground sheer climb costs, wall-base clamping, free step/slope/trench exceptions, and 3\"+ fall drops", () => {
    // Ruin box [17..23] x [17..23], floorZ = +3"
    const ruin = makeTerrain("ruin_sheer", "ruin", 3, [
      "cover",
      "blocking",
      "climbable",
      "elevated",
    ]);

    // A) Affordable sheer climb: start at (20, 15, z=0), drag 3" North to (20, 18, z=+3).
    // With v1_0 freeClimbBaseWidth=true (32mm round R ≈ 0.63"):
    //   d_approach (to y=16.37") = 1.37", deltaZ = 3.00", d_onRoof (past y=17.63") = 0.37" -> 4.74" <= 6.0"!
    const okClimb = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 18 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin],
      movementRules: v1_0Ruleset.movement,
    });

    const r32 = 32 / 25.4 / 2;
    assert.equal(okClimb.isClamped, false);
    assert.equal(okClimb.landingZ, 3);
    assert.equal(okClimb.totalClimbCost, 3);
    assert.ok(Math.abs(okClimb.effectiveMoveDist - (6.0 - 2 * r32)) < 1e-3);
    assert.equal(okClimb.climbEvents.length, 1);
    assert.equal(okClimb.climbEvents[0].climbHeight, 3);
    assert.equal(okClimb.climbEvents[0].lowerZ, 0);
    assert.equal(okClimb.climbEvents[0].upperZ, 3);
    // wallBasePoint must sit outside the sheer ruin polygon on lowerZ
    assert.equal(
      pointInPolygon(okClimb.climbEvents[0].wallBasePoint, ruin.points),
      false
    );

    // Also verify rulesets with freeClimbBaseWidth=false retain full 3.0" horiz + 3.0" climb = 6.0"
    const legacyNoFreeWidthClimb = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 18 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin],
      movementRules: {
        ...v1_0Ruleset.movement,
        freeClimbBaseWidth: false,
      },
    });
    assert.ok(Math.abs(legacyNoFreeWidthClimb.effectiveMoveDist - 6.0) < 1e-6);

    // B) Short of +deltaZ under Move-Cap Clamp: start at (20, 12.5, z=0), drag to (20, 18.5).
    // Distance to wall y=17 is 4.5" (<= 6"), but 4.5" + 3.0" climb = 7.5" > 6.0"!
    // Must clamp real unit at wallBasePoint on lowerZ=0" with 0 committed climbEvents.
    const shortClimb = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 12.5 },
        { x: 20, y: 18.5 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin],
      movementRules: v1_0Ruleset.movement,
    });

    assert.equal(shortClimb.isClamped, true);
    assert.equal(shortClimb.clampedAtWallBase, true);
    assert.equal(shortClimb.shortClimbHeight, 3);
    assert.equal(shortClimb.landingZ, 0);
    assert.equal(pointInPolygon(shortClimb.landingPos, ruin.points), false);
    assert.equal(shortClimb.climbEvents.length, 0);
    assert.equal(shortClimb.previewClimbEvents.length, 1);

    // C) Open vertical movement rules (RAW v1.1 pp. 17, 19–20):
    // C1: Hill with "slope" tag (+3" floorZ) -> 0 Risky rolls, 3D Euclidean slope length sqrt(dx^2 + dz^2)
    const hillPreset = v1_0Ruleset.terrainPresets.find((p) => p.id === "hill")!;
    assert.ok(hillPreset.tags.includes("slope"));
    const hill = makeTerrain("hill_slope", "hill", 3, hillPreset.tags);
    const hillMove = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 19 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.4,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [hill],
      movementRules: v1_0Ruleset.movement,
    });
    // 3.0" flat approach + sqrt(2^2 + 3^2) = 3.0 + sqrt(13) on the sloped hill (0 Risky rolls)
    const expectedHillExtra = Math.hypot(2, 3) - 2;
    assert.equal(hillMove.landingZ, 3);
    assert.ok(Math.abs(hillMove.totalClimbCost - expectedHillExtra) < 1e-4);
    assert.equal(hillMove.climbEvents.length, 0);
    assert.ok(Math.abs(hillMove.effectiveMoveDist - (3 + Math.hypot(2, 3))) < 1e-4);

    // C2: Exiting a -2" Trench ("trench" tag, deltaZ = +2" <= 3.0") -> Open terrain (0 Risky rolls), pays +2.0" climb cost with free +R lip placement
    const trench = makeTerrain("trench_deep", "trench", -2, [
      "cover",
      "trench",
    ]);
    const trenchExit = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 15 },
      ],
      startZ: -2,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.4,
      maxMove: 7,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(trenchExit.landingZ, 0);
    assert.equal(trenchExit.totalClimbCost, 2);
    assert.equal(trenchExit.climbEvents.length, 0);
    assert.equal(trenchExit.openClimbEvents.length, 1);

    // D) Downward 3"+ and 6"+ Drops + Mined terrain warning
    const minedField = makeTerrain(
      "mined_zone",
      "dangerous",
      0,
      ["dangerous", "mined"],
      { x: 20, y: 13 }
    );
    const tower6 = makeTerrain("tower_6", "ruin", 6, ["elevated", "climbable"]);
    const drop6 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 19 },
        { x: 20, y: 14 },
      ],
      startZ: 6,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.55,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [minedField, tower6],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(drop6.landingZ, 0);
    assert.equal(drop6.totalClimbCost, 0);
    assert.equal(drop6.fallEvents.length, 1);
    assert.equal(drop6.fallEvents[0].dropInches, 6);
    assert.equal(drop6.fallEvents[0].bonusInjuryDice, 2);
    assert.ok(drop6.traversedHazardTags.includes("mined"));
    assert.ok(drop6.traversedHazardTags.includes("dangerous"));
  });

  it("3. resolves round-round, round-oval, and rotated 30x60mm oval-oval collisions to flush 0.00\" contact while ignoring OoA and non-overlapping Z spans", () => {
    const ovalBase = { kind: "oval" as const, widthMm: 30, lengthMm: 60 };
    const round32 = { kind: "round" as const, mm: 32 };
    const round40 = { kind: "round" as const, mm: 40 };

    // A) Round 32mm dropped onto Round 40mm
    const blockerRound: UnitFootprint3D = {
      id: "b1",
      center: { x: 24, y: 24 },
      rot: 0,
      base: round40,
      z: 0,
      effHeight: 2.15,
    };
    const landedRR = resolveNonOverlappingPosition({
      candidate: { x: 24.1, y: 23.8 },
      rot: 0,
      base: round32,
      zEnd: 0,
      effHeight: 1.55,
      blockers: [blockerRound],
      approachFrom: { x: 24, y: 18 },
    });
    assert.equal(
      areBasesOverlapping2D(
        { center: landedRR, rot: 0, base: round32 },
        blockerRound
      ),
      false
    );
    const gapRR = measureBaseEdgeGap2D(
      { center: landedRR, rot: 0, base: round32 },
      blockerRound
    ).gap2D;
    assert.equal(gapRR.toFixed(2), "0.00");

    // B) Rotated 30x60mm Oval (27°) dropped onto Rotated 30x60mm Oval (113°)
    const blockerOval: UnitFootprint3D = {
      id: "b_oval",
      center: { x: 24, y: 24 },
      rot: 113,
      base: ovalBase,
      z: 0,
      effHeight: 1.7,
    };
    const landedOO = resolveNonOverlappingPosition({
      candidate: { x: 24.25, y: 23.7 },
      rot: 27,
      base: ovalBase,
      zEnd: 0,
      effHeight: 1.7,
      blockers: [blockerOval],
      approachFrom: { x: 26, y: 20 },
    });
    assert.equal(
      areBasesOverlapping2D(
        { center: landedOO, rot: 27, base: ovalBase },
        blockerOval
      ),
      false
    );
    const gapOO = measureBaseEdgeGap2D(
      { center: landedOO, rot: 27, base: ovalBase },
      blockerOval
    ).gap2D;
    assert.equal(gapOO.toFixed(2), "0.00");

    // C) Non-overlapping vertical [z, z + effHeight] span does NOT block!
    const upperFloorBlocker: UnitFootprint3D = {
      id: "b_roof",
      center: { x: 24, y: 24 },
      rot: 0,
      base: round40,
      z: 3.0,
      effHeight: 2.0,
    };
    const underBridgeLanding = resolveNonOverlappingPosition({
      candidate: { x: 24, y: 24 },
      rot: 0,
      base: round32,
      zEnd: 0,
      effHeight: 1.55,
      blockers: [upperFloorBlocker],
    });
    assert.equal(underBridgeLanding.x, 24);
    assert.equal(underBridgeLanding.y, 24);

    // D) EngineStore integration: OoA corpses never block, and Q/E oval rotation resolves overlap
    const store = new EngineStore(v1_0Ruleset);
    const u1 = store.spawnUnit({
      side: "south",
      base: ovalBase,
      silhouetteHeight: 1.7,
      x: 20,
      y: 20,
      rot: 0,
    });
    const u2 = store.spawnUnit({
      side: "north",
      base: ovalBase,
      silhouetteHeight: 1.7,
      x: 21.25,
      y: 20,
      rot: 0,
    });
    // Rotate u1 by 90° so its 60mm long axis swings into u2 -> must relax cleanly to 0.00" gap!
    store.rotateUnit(u1, 90);
    const sAfterRot = store.getState();
    const rotGap = measureBaseEdgeGap2D(
      {
        center: { x: sAfterRot.units[u1].x, y: sAfterRot.units[u1].y },
        rot: sAfterRot.units[u1].rot,
        base: ovalBase,
      },
      {
        center: { x: sAfterRot.units[u2].x, y: sAfterRot.units[u2].y },
        rot: sAfterRot.units[u2].rot,
        base: ovalBase,
      }
    ).gap2D;
    assert.equal(
      areBasesOverlapping2D(
        {
          center: { x: sAfterRot.units[u1].x, y: sAfterRot.units[u1].y },
          rot: sAfterRot.units[u1].rot,
          base: ovalBase,
        },
        {
          center: { x: sAfterRot.units[u2].x, y: sAfterRot.units[u2].y },
          rot: sAfterRot.units[u2].rot,
          base: ovalBase,
        }
      ),
      false
    );
    assert.equal(rotGap.toFixed(2), "0.00");

    // Mark u2 Out of Action ("ooa") -> u1 can now move directly onto u2's coordinates unobstructed!
    store.toggleUnitFlag(u2, "ooa");
    const targetPos = { x: sAfterRot.units[u2].x, y: sAfterRot.units[u2].y };
    store.moveUnit(u1, targetPos.x, targetPos.y);
    assert.equal(store.getState().units[u1].x, targetPos.x);
    assert.equal(store.getState().units[u1].y, targetPos.y);
  });

  it("4. detects 3D 1\" melee engagements across elevation steps and excludes OoA models", () => {
    const store = new EngineStore(v1_0Ruleset);
    const southId = store.spawnUnit({
      side: "south",
      base: { kind: "round", mm: 25 }, // radius ~0.492"
      silhouetteHeight: 1.4,
      x: 10,
      y: 10,
      z: 0,
    });
    const northEngagedId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.4,
      x: 11.5, // centerDist = 1.5", 2D gap = 1.5 - 0.984 = 0.516"
      y: 10,
      z: 0.5, // 3D gap = hypot(0.516, 0.5) = 0.718" <= 1.0"
    });
    const northHighRoofId = store.spawnUnit({
      side: "north",
      base: { kind: "round", mm: 25 },
      silhouetteHeight: 1.4,
      x: 10,
      y: 11.2, // 2D gap ~0.216", but z = +3.0" -> 3D gap ~3.01" > 1.0"!
      z: 3.0,
    });
    void northHighRoofId;

    const pairs = computeMeleeEngagements(
      store.getActiveUnitFootprints(),
      v1_0Ruleset.movement.meleeRangeInches
    );
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].opposing, true);
    assert.equal(pairs[0].unitAId, southId);
    assert.equal(pairs[0].unitBId, northEngagedId);
    assert.ok(pairs[0].gap3D <= v1_0Ruleset.movement.meleeRangeInches);

    // Once northEngagedId is marked Out of Action, active melee engagements drop to 0
    store.toggleUnitFlag(northEngagedId, "ooa");
    const pairsAfterOoA = computeMeleeEngagements(
      store.getActiveUnitFootprints(),
      v1_0Ruleset.movement.meleeRangeInches
    );
    assert.equal(pairsAfterOoA.length, 0);
  });

  it("5. resolves verified STL silhouette heights, campaign/Preview 1.1 base overrides, and persistent auras", () => {
    const { models } = v1_0Ruleset.catalog;

    // 1.05" dogs & hounds vs 4.00" Desecrated Saints
    assert.deepEqual(models.md_trenchcompanion.base, { kind: "round", mm: 25 });
    assert.equal(models.md_trenchcompanion.silhouetteHeight, 1.05);
    // Legacy Trench Companion ID md_trenchdog resolves cleanly via hidden alias
    assert.equal(models.md_trenchdog, undefined);
    const legacyDogResolved = resolveModelBase("md_trenchdog");
    assert.deepEqual(legacyDogResolved.base, { kind: "round", mm: 25 });
    assert.equal(legacyDogResolved.silhouetteHeight, 1.05);
    assert.equal(models.md_houndsoftheblackgrail.silhouetteHeight, 1.05);

    assert.deepEqual(models.md_desecratedsaint.base, { kind: "round", mm: 60 });
    assert.equal(models.md_desecratedsaint.silhouetteHeight, 4.0);
    assert.equal(models.md_desecratedsaint_wrath.silhouetteHeight, 4.0);

    // Campaign / Preview 1.1 overrides
    assert.deepEqual(models.md_matagothag.base, { kind: "round", mm: 60 });
    assert.equal(models.md_matagothag.silhouetteHeight, 3.2);
    const hagAuras = resolveUnitAuras(["md_matagothag"], "v1_0");
    assert.deepEqual(
      hagAuras.map((a) => `${a.radiusInches}:${a.label}`),
      ["3:Cadre of Flesh", "8:Frenzied Followers"]
    );

    assert.equal(models.md_gergorigula, undefined);
    const legacyGulaResolved = resolveModelBase("md_gergorigula");
    assert.deepEqual(legacyGulaResolved.base, { kind: "round", mm: 60 });
    assert.equal(legacyGulaResolved.silhouetteHeight, 3.2);
    assert.deepEqual(models.md_gregorigula.base, { kind: "round", mm: 60 });
    assert.equal(models.md_gregorigula.silhouetteHeight, 3.2);
    assert.equal(models.md_gregorigula.fly, true);

    assert.deepEqual(models.md_anchoriteshrine_saintmethodius.base, {
      kind: "round",
      mm: 60,
    });
    assert.equal(models.md_anchoriteshrine_saintmethodius.silhouetteHeight, 3.95);

    assert.deepEqual(models.md_lordoftumors_hunger.base, {
      kind: "round",
      mm: 50,
    });
    assert.equal(models.md_lordoftumors_hunger.silhouetteHeight, 3.05);

    assert.deepEqual(models.md_plagueknight_butcherknight.base, {
      kind: "round",
      mm: 40,
    });
    assert.equal(models.md_plagueknight_butcherknight.silhouetteHeight, 2.15);

    assert.deepEqual(models.md_scriptureguardian.base, {
      kind: "round",
      mm: 40,
    });
    assert.equal(models.md_scriptureguardian.silhouetteHeight, 2.15);

    assert.deepEqual(models.md_stigmaticnun_saintmethodius.base, {
      kind: "round",
      mm: 32,
    });
    assert.equal(models.md_stigmaticnun_saintmethodius.silhouetteHeight, 1.4);

    assert.deepEqual(models.md_corpseguard_husk.base, {
      kind: "round",
      mm: 32,
    });
    assert.equal(models.md_corpseguard_husk.silhouetteHeight, 1.65);

    assert.deepEqual(models.md_mamlukfaris.base, { kind: "round", mm: 32 });
    assert.equal(models.md_mamlukfaris.silhouetteHeight, 1.4);

    assert.deepEqual(models.md_ravenous.base, {
      kind: "round",
      mm: 25,
    });
    assert.equal(models.md_ravenous.silhouetteHeight, 1.4);
    assert.equal(resolveModelBase("md_grailthrall_hunger").silhouetteHeight, 1.4);

    assert.deepEqual(models.md_homunculus.base, {
      kind: "round",
      mm: 25,
    });
    assert.equal(models.md_homunculus.silhouetteHeight, 1.9);
    assert.equal(
      resolveModelBase("md_takwincreation_golem").silhouetteHeight,
      1.9
    );

    // Inline parenthetical STL overrides
    assert.equal(models.md_communicant.silhouetteHeight, 2.35);
    assert.equal(models.md_warwolfassaultbeast.silhouetteHeight, 2.4);
    assert.equal(models.md_amalgam.silhouetteHeight, 3.15);
    assert.equal(models.md_brazenbull.silhouetteHeight, 3.35);
    assert.equal(models.md_praetor.silhouetteHeight, 3.55);

    // Unmeasured model omits silhouetteHeight in catalog.json and falls back to baseCatalog
    assert.equal(models.md_witchburner.silhouetteHeight, undefined);
    const witchburnerResolved = resolveModelBase("md_witchburner");
    assert.equal(witchburnerResolved.explicitSilhouetteHeight, undefined);
    assert.equal(witchburnerResolved.silhouetteHeight, 1.5);

    // Verified aura mappings
    const wrathAuras = resolveUnitAuras(
      ["Seething Heat", "eq_crownofhellfire", "ab_diseasecarrier"],
      "v1_0"
    );
    assert.deepEqual(
      wrathAuras.map((a) => `${a.radiusInches}:${a.label}`),
      ["1:Disease Carrier", "1:Searing Flames", "8:Seething Heat"]
    );
  });

  it("6. strips UTF-8 BOM, caps 128-char lore names to 3-char token codes, seeds kw_blessed_1 markers, and auto-declutters >8 unit boards", () => {
    const loreName128 =
      "Brother Ignatius the Thrice-Blessed Penitent Martyr of the Sunken Basilica of Saint Methodius in the Shattered Ash Wastes Beyond";
    assert.equal(loreName128.length, 128);

    const stem = deriveTokenCodeStem(loreName128, "Trench Pilgrim");
    assert.equal(stem, "BIT");
    assert.ok(stem.length >= 2 && stem.length <= 3);

    const batchCodes = generateSmartTokenCodes([
      { name: loreName128, modelName: "Trench Pilgrim" },
      { name: loreName128, modelName: "Trench Pilgrim" },
    ]);
    assert.deepEqual(batchCodes, ["BI1", "BI2"]);
    assert.ok(batchCodes.every((c) => c.length <= 3));

    const bomWarbandJson =
      "\uFEFF" +
      JSON.stringify({
        "warband-id": "wb_campaign_test",
        "warband-name": "Pilgrimage of the Iron Shrine",
        "ducat-rating": 950,
        "glory-rating": 6,
        models: [
          {
            name: loreName128,
            "model-id": "md_takwincreation_golem",
            "model-name": "Golem",
            "stat-move": '6"/Infantry',
            "stat-melee": "+1",
            "stat-ranged": "0",
            "stat-armour": "-1",
            equipment: [
              {
                "equipment-id": "eq_mountaineerkit",
                "equipment-name": "Mountaineer Kit",
              },
            ],
            keywords: [
              {
                "keyword-id": "kw_blessed_1",
                "keyword-name": "BLESSED 1",
              },
            ],
          },
          ...Array.from({ length: 8 }, (_, idx) => ({
            name: `Pilgrim Zealot ${idx + 1}`,
            "model-id": "md_trenchpilgrim",
            "model-name": "Trench Pilgrim",
            "stat-move": '6"/Infantry',
            keywords:
              idx === 0
                ? [{ "keyword-id": "kw_blessed_2", "keyword-name": "BLESSED (2)" }]
                : [],
          })),
        ],
      });

    const parsed = parseTrenchCompanionWarband(bomWarbandJson, v1_0Ruleset);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    assert.equal(parsed.warband.models.length, 9);
    const golem = parsed.warband.models[0];
    assert.equal(golem.code, "BIT");
    assert.equal(golem.silhouetteHeight, 1.9);
    assert.equal(golem.explicitSilhouetteHeight, 1.9);
    assert.deepEqual(golem.initialMarkers, { blessing: 1 });

    // EngineStore boots empty (zero preloads) with "all" aura mode
    const store = new EngineStore(v1_0Ruleset);
    assert.equal(Object.keys(store.getState().units).length, 0);
    assert.equal(store.getAuraMode(), "all");

    // Deploying 9 models (>8) seeds initial Blessing markers, keeps full 128-char name, and auto-defaults auraMode to "selected"
    const deployedIds = store.deployImportedWarband({
      side: "south",
      warbandName: parsed.warband.warbandName,
      mode: "replace_side",
      units: parsed.warband.models.map(stagedModelToDeployUnit),
    });

    assert.equal(deployedIds.length, 9);
    assert.equal(store.getAuraMode(), "selected");

    const deployedGolemProfile = store.findUnitProfile(deployedIds[0])!;
    const deployedGolemState = store.getState().units[deployedIds[0]];
    assert.equal(deployedGolemProfile.name, loreName128);
    assert.equal(deployedGolemProfile.code, "BIT");
    assert.equal(deployedGolemState.markers.blessing, 1);
    assert.equal(unitHasMountaineerKit(deployedGolemProfile), true);

    const deployedBlessedPilgrim = store.getState().units[deployedIds[1]];
    assert.equal(deployedBlessedPilgrim.markers.blessing, 2);

    // MatchState JSON parser also strips leading \uFEFF BOM cleanly
    const bomState = "\uFEFF" + store.serializeCompactStateJson();
    const stateCheck = parseAndValidateMatchStateJson(bomState);
    assert.equal(stateCheck.ok, true);
  });
});
