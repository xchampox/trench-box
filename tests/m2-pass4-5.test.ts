import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  areBaseAndPolygonOverlapping2D,
  buildTerrainFootprint,
  computeBaseSupportAtElevation,
  computeLoS25D,
  evaluateMovePath3D,
  measureBaseToPolygonGap2D,
  mmToInches,
  pointAtDistanceAlongPolyline,
  resolveNonOverlappingPosition,
} from "../src/engine/geometry";
import {
  EngineStore,
  parseAndValidateMatchStateJson,
} from "../src/engine/state";
import type { Point2D, TerrainPiece, UnitProfile } from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";

function makeBoxTerrain(
  id: string,
  presetId: string,
  floorZ: number,
  tags: string[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  blockingZ = Math.max(0, floorZ)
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

function makeDummyProfile(
  id: string,
  side: "south" | "north",
  mm = 32,
  height = 1.5
): UnitProfile {
  return {
    id,
    code: id.slice(0, 4).toUpperCase(),
    name: id,
    unitType: "Trooper",
    side,
    base: { kind: "round", mm },
    silhouetteHeight: height,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
  };
}

describe("Milestone 2 Pass 4.5 — Terrain Footprint Collision, Gap-Squeeze Routing, 35% Ledge Overhang, Free Base-Width Climb & Inverted Trenches", () => {
  it("1. separates walkable +4\" 'blocker' roofs from unlandable 'landmark' (blocks LoS) & 'chasm' (clear LoS), and spawns 6\"×1.5\" 'barbed_wire' (2× difficult + dangerous)", () => {
    const blockerPreset = v1_0Ruleset.terrainPresets.find(
      (t) => t.id === "blocker"
    )!;
    const landmarkPreset = v1_0Ruleset.terrainPresets.find(
      (t) => t.id === "landmark"
    )!;
    const chasmPreset = v1_0Ruleset.terrainPresets.find(
      (t) => t.id === "chasm"
    )!;
    const wirePreset = v1_0Ruleset.terrainPresets.find(
      (t) => t.id === "barbed_wire"
    )!;

    assert.deepEqual(blockerPreset.tags, ["blocking", "climbable", "elevated"]);
    assert.equal(blockerPreset.floorZ, 4);
    assert.equal(blockerPreset.blockingZ, 4);

    assert.deepEqual(landmarkPreset.tags, ["blocking", "impassable"]);
    assert.equal(landmarkPreset.floorZ, 4);
    assert.equal(landmarkPreset.blockingZ, 4);

    assert.deepEqual(chasmPreset.tags, ["impassable"]);
    assert.equal(chasmPreset.floorZ, 0);
    assert.equal(chasmPreset.blockingZ, 0);

    assert.deepEqual(wirePreset.tags, ["difficult", "dangerous"]);
    assert.equal(wirePreset.floorZ, 0);
    assert.equal(wirePreset.blockingZ, 0);
    assert.equal(wirePreset.defaultShape, "wire_6x1_5");

    assert.equal(v1_0Ruleset.movement.impassableTag, "impassable");
    assert.equal(v1_0Ruleset.movement.freeClimbBaseWidth, true);
    assert.equal(v1_0Ruleset.movement.maxLedgeOverhangRatio, 0.4);

    // Legacy saved "blocker" terrain does NOT get "impassable" injected during normalization
    const legacyMatchJson = JSON.stringify({
      schemaVersion: 1,
      rulesetId: "v1_0",
      board: { width: 48, height: 48 },
      turn: 1,
      maxTurns: 6,
      vp: { south: 0, north: 0 },
      deedsVp: { south: 0, north: 0 },
      sidePools: { south: {}, north: {} },
      deploymentZones: [],
      terrain: [
        {
          id: "legacy_blk",
          label: "Solid Building",
          presetId: "blocker",
          floorZ: 4,
          blockingZ: 4,
          tags: ["blocking"],
          locked: false,
          points: buildTerrainFootprint("box_6x6", { x: 20, y: 20 }),
        },
      ],
      scenarioMarkers: [],
      rosters: {
        south: { name: "South", profiles: [] },
        north: { name: "North", profiles: [] },
      },
      units: {},
      rollLog: [],
      note: "",
    });
    const parsedLegacy = parseAndValidateMatchStateJson(legacyMatchJson);
    assert.equal(parsedLegacy.ok, true);
    if (parsedLegacy.ok) {
      assert.equal(
        parsedLegacy.state.terrain[0].tags.includes("impassable"),
        false
      );
    }

    // A) Walkable +4" Solid Blocker / Building: blocks ground-to-ground LoS & stops z=0" bases 0.00" flush,
    //    while allowing climbers and FLYING units to land on its +4" roof (<=35% overhang)!
    const solidBuilding = makeBoxTerrain(
      "solid_building",
      "blocker",
      4,
      ["blocking", "climbable", "elevated"],
      { minX: 17, maxX: 23, minY: 17, maxY: 23 },
      4
    );
    const obsProf = makeDummyProfile("obs", "south");
    const tgtProf = makeDummyProfile("tgt", "north");

    const buildingLoS = computeLoS25D({
      observerProfile: obsProf,
      observerState: { x: 20, y: 14, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: tgtProf,
      targetState: { x: 20, y: 26, z: 0, rot: 180, markers: {}, flags: [] },
      terrain: [solidBuilding],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(buildingLoS.status, "BLOCKED");

    const flyerOntoBuilding = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 18.5 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [solidBuilding],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(flyerOntoBuilding.landingZ, 4);
    assert.deepEqual(flyerOntoBuilding.landingPos, { x: 20, y: 18.5 });

    const climberOntoBuilding = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 16 },
        { x: 20, y: 18 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [solidBuilding],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(climberOntoBuilding.landingZ, 4);
    assert.equal(climberOntoBuilding.totalClimbCost, 4);

    // B) Impassable Landmark (+4", ["blocking", "impassable"]): blocks 2.5D LoS AND rejects both Ground & FLYING landings (0.00" flush)
    const landmark = makeBoxTerrain(
      "statue_landmark",
      "landmark",
      4,
      ["blocking", "impassable"],
      { minX: 17, maxX: 23, minY: 17, maxY: 23 },
      4
    );
    const landmarkLoS = computeLoS25D({
      observerProfile: obsProf,
      observerState: { x: 20, y: 14, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: tgtProf,
      targetState: { x: 20, y: 26, z: 0, rot: 180, markers: {}, flags: [] },
      terrain: [landmark],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(landmarkLoS.status, "BLOCKED");

    const groundIntoLandmark = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [landmark],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(groundIntoLandmark.landingZ, 0);
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        {
          center: groundIntoLandmark.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        landmark.points
      ),
      false
    );
    assert.equal(
      measureBaseToPolygonGap2D(
        {
          center: groundIntoLandmark.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        landmark.points
      ).toFixed(2),
      "0.00"
    );

    const oval33 = { kind: "oval" as const, widthMm: 30, lengthMm: 60 };
    const flyerIntoLandmark = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 19.5 },
      ],
      startZ: 0,
      rot: 33,
      base: oval33,
      effHeight: 1.75,
      maxMove: 12,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [landmark],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(flyerIntoLandmark.landingZ, 0);
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        { center: flyerIntoLandmark.landingPos, rot: 33, base: oval33 },
        landmark.points
      ),
      false
    );
    assert.equal(
      measureBaseToPolygonGap2D(
        { center: flyerIntoLandmark.landingPos, rot: 33, base: oval33 },
        landmark.points
      ).toFixed(2),
      "0.00"
    );

    // C) Impassable Hazard / Chasm (0", ["impassable"]): does NOT block 2.5D LoS, FLYING/Teleport cross freely,
    //    Ground routes around corners, and nobody can land inside!
    const chasm = makeBoxTerrain(
      "lava_chasm",
      "chasm",
      0,
      ["impassable"],
      { minX: 17, maxX: 23, minY: 17, maxY: 23 },
      0
    );
    const chasmLoS = computeLoS25D({
      observerProfile: obsProf,
      observerState: { x: 20, y: 14, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: tgtProf,
      targetState: { x: 20, y: 26, z: 0, rot: 180, markers: {}, flags: [] },
      terrain: [chasm],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(chasmLoS.status, "CLEAR");

    const flyerIntoChasm = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 12,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [chasm],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        {
          center: flyerIntoChasm.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        chasm.points
      ),
      false
    );
    assert.equal(
      measureBaseToPolygonGap2D(
        {
          center: flyerIntoChasm.landingPos,
          rot: 0,
          base: { kind: "round", mm: 32 },
        },
        chasm.points
      ).toFixed(2),
      "0.00"
    );

    const flyerAcrossChasm = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 26 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 14,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [chasm],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(flyerAcrossChasm.routedAroundObstacle, false);
    assert.deepEqual(flyerAcrossChasm.landingPos, { x: 20, y: 26 });
    assert.ok(Math.abs(flyerAcrossChasm.effectiveMoveDist - 12.0) < 1e-4);

    const teleportAcrossLandmark = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 26 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 96,
      fly: false,
      ignoreClimbAndFall: true,
      ignoreDifficultTerrain: true,
      autoSnapZ: true,
      clampToMove: false,
      terrain: [landmark],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(teleportAcrossLandmark.routedAroundObstacle, false);
    assert.deepEqual(teleportAcrossLandmark.landingPos, { x: 20, y: 26 });
    assert.ok(Math.abs(teleportAcrossLandmark.effectiveMoveDist - 12.0) < 1e-4);

    const groundAcrossChasm = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 26 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 24,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [chasm],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(groundAcrossChasm.routedAroundObstacle, true);
    assert.equal(groundAcrossChasm.gapTooNarrow, false);
    assert.deepEqual(groundAcrossChasm.landingPos, { x: 20, y: 26 });
    assert.ok(groundAcrossChasm.effectiveMoveDist > 14.5);

    for (let s = 0; s <= groundAcrossChasm.horizLength; s += 0.25) {
      const pt = pointAtDistanceAlongPolyline(
        groundAcrossChasm.routedPath,
        s
      ).point;
      assert.equal(
        areBaseAndPolygonOverlapping2D(
          { center: pt, rot: 0, base: { kind: "round", mm: 32 } },
          chasm.points,
          1e-3
        ),
        false
      );
    }

    // D) Barbed Wire spawns as 6"×1.5" strip by default, does not block LoS, and applies 2× difficult + dangerous
    const store = new EngineStore(v1_0Ruleset);
    const wireId = store.spawnTerrain({
      presetId: "barbed_wire",
      center: { x: 20, y: 20 },
    });
    const spawnedWire = store.getState().terrain.find((t) => t.id === wireId)!;
    const wireXs = spawnedWire.points.map((p) => p.x);
    const wireYs = spawnedWire.points.map((p) => p.y);
    assert.equal(Math.max(...wireXs) - Math.min(...wireXs), 6);
    assert.equal(Math.max(...wireYs) - Math.min(...wireYs), 1.5);

    const wireLoS = computeLoS25D({
      observerProfile: obsProf,
      observerState: { x: 20, y: 16, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: tgtProf,
      targetState: { x: 20, y: 24, z: 0, rot: 180, markers: {}, flags: [] },
      terrain: [spawnedWire],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(wireLoS.status, "CLEAR");

    const throughWire = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 18 },
        { x: 20, y: 22 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [spawnedWire],
      movementRules: v1_0Ruleset.movement,
    });
    // 4.0" total path with 1.5" across 2x difficult barbed wire = 2.5" + 3.0" = 5.5"
    assert.equal(throughWire.traversedDifficultPenalty, true);
    assert.ok(throughWire.traversedHazardTags.includes("dangerous"));
    assert.ok(Math.abs(throughWire.effectiveMoveDist - 5.5) < 1e-4);
  });

  it("2. enforces orientation-aware Gap-Squeeze filtering across a 1.50\" impassable landmark/chasm alley (25mm round & lengthwise 30x60mm oval pass; 60mm round & broadside 30x60mm oval blocked)", () => {
    // Two impassable landmarks/chasms separated by an exact 1.50" alley at x in [19.25 .. 20.75]
    const leftWall = makeBoxTerrain(
      "left_landmark",
      "landmark",
      4,
      ["blocking", "impassable"],
      { minX: 13.25, maxX: 19.25, minY: 17, maxY: 23 },
      4
    );
    const rightChasm = makeBoxTerrain(
      "right_chasm",
      "chasm",
      0,
      ["impassable"],
      { minX: 20.75, maxX: 26.75, minY: 17, maxY: 23 },
      0
    );
    const alleyTerrain = [leftWall, rightChasm];
    const dragPoints: Point2D[] = [
      { x: 20, y: 14 },
      { x: 20, y: 26 },
    ];
    const ovalBase = { kind: "oval" as const, widthMm: 30, lengthMm: 60 };

    // A) 25mm Round (0.984" diameter <= 1.50" gap) threads straight through!
    const pass25 = evaluateMovePath3D({
      rawPoints: dragPoints,
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 25 },
      effHeight: 1.5,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: alleyTerrain,
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(pass25.gapTooNarrow, false);
    assert.equal(pass25.routedAroundObstacle, false);
    assert.equal(pass25.isClamped, false);
    assert.deepEqual(pass25.landingPos, { x: 20, y: 26 });
    assert.ok(Math.abs(pass25.effectiveMoveDist - 12.0) < 1e-4);

    // B) Lengthwise 30x60mm Oval (rot = 0°, 1.181" minor axis <= 1.50" gap) squeezes straight through!
    const passOvalLengthwise = evaluateMovePath3D({
      rawPoints: dragPoints,
      startZ: 0,
      rot: 0,
      base: ovalBase,
      effHeight: 1.75,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: alleyTerrain,
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(passOvalLengthwise.gapTooNarrow, false);
    assert.equal(passOvalLengthwise.routedAroundObstacle, false);
    assert.equal(passOvalLengthwise.isClamped, false);
    assert.deepEqual(passOvalLengthwise.landingPos, { x: 20, y: 26 });
    assert.ok(Math.abs(passOvalLengthwise.effectiveMoveDist - 12.0) < 1e-4);

    // C) Under v1.1 50% Base Minor Width squeeze, both Broadside 30x60mm Oval (50% of 30mm = 0.591" <= 1.50")
    //    and 60mm Round Saint (50% of 60mm = 1.181" <= 1.50") CAN squeeze through the 1.50" alley when ending in open space!
    const squeezeOvalBroadside = evaluateMovePath3D({
      rawPoints: dragPoints,
      startZ: 0,
      rot: 90,
      base: ovalBase,
      effHeight: 1.75,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: alleyTerrain,
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(squeezeOvalBroadside.gapTooNarrow, false);
    assert.equal(squeezeOvalBroadside.routedAroundObstacle, false);
    assert.deepEqual(squeezeOvalBroadside.landingPos, { x: 20, y: 26 });

    const squeeze60Pass = evaluateMovePath3D({
      rawPoints: dragPoints,
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 4.0,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: alleyTerrain,
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(squeeze60Pass.gapTooNarrow, false);
    assert.equal(squeeze60Pass.routedAroundObstacle, false);
    assert.deepEqual(squeeze60Pass.landingPos, { x: 20, y: 26 });

    // D) 1.00" (25.4mm < 30mm = 50% of 60mm) narrow alley blocks 60mm Round Saint (both finite detour & sealed breach)!
    const tightLeft = makeBoxTerrain(
      "tight_l",
      "landmark",
      4,
      ["blocking", "impassable"],
      { minX: 13.5, maxX: 19.5, minY: 17, maxY: 23 },
      4
    );
    const tightRight = makeBoxTerrain(
      "tight_r",
      "chasm",
      0,
      ["impassable"],
      { minX: 20.5, maxX: 26.5, minY: 17, maxY: 23 },
      0
    );
    const block60Finite = evaluateMovePath3D({
      rawPoints: dragPoints,
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 4.0,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [tightLeft, tightRight],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(block60Finite.gapTooNarrow, true);
    assert.equal(block60Finite.routedAroundObstacle, true);
    assert.ok(block60Finite.effectiveMoveDist > 20.0);

    // Sealed cross-board chasm/landmark wall with ONLY the 1.00" (<30mm) breach: 60mm Saint wedges cleanly at south jaws
    const sealedLeft = makeBoxTerrain(
      "sealed_l",
      "landmark",
      4,
      ["blocking", "impassable"],
      { minX: 0, maxX: 19.5, minY: 17, maxY: 23 },
      4
    );
    const sealedRight = makeBoxTerrain(
      "sealed_r",
      "chasm",
      0,
      ["impassable"],
      { minX: 20.5, maxX: 48, minY: 17, maxY: 23 },
      0
    );
    const block60Sealed = evaluateMovePath3D({
      rawPoints: dragPoints,
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 4.0,
      maxMove: 12,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [sealedLeft, sealedRight],
      movementRules: v1_0Ruleset.movement,
      board: { width: 48, height: 48 },
    });
    assert.equal(block60Sealed.gapTooNarrow, true);
    assert.ok(
      block60Sealed.landingPos.y < 16.05 && block60Sealed.landingPos.y > 15.75
    );
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        {
          center: block60Sealed.landingPos,
          rot: 0,
          base: { kind: "round", mm: 60 },
        },
        sealedLeft.points
      ),
      false
    );
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        {
          center: block60Sealed.landingPos,
          rot: 0,
          base: { kind: "round", mm: 60 },
        },
        sealedRight.points
      ),
      false
    );
  });

  it("3. enforces 35% Tabletop Ledge Overhang (downward LoS, smooth inward clamp, co-elevated bridging, 0.5\" fence rejection, Shift/Override bypass) and 0.00\" lower-level solid walls", () => {
    const ruin4 = makeBoxTerrain(
      "ruin_roof_4",
      "blocker",
      4,
      ["blocking", "climbable", "elevated"],
      { minX: 17, maxX: 23, minY: 17, maxY: 23 },
      4
    );

    // A) 60mm base perched on the South lip of +4.0" Building at ~31% overhang (y = 17.34", center inside, >=65% supported)
    const r60 = mmToInches(60) / 2; // 1.1811"
    const lipPerchMove = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 17.34 },
      ],
      startZ: 4,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 4.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(lipPerchMove.landingZ, 4);
    assert.equal(lipPerchMove.clampedToLedge, false);
    assert.deepEqual(lipPerchMove.landingPos, { x: 20, y: 17.34 });

    const perchSupport = computeBaseSupportAtElevation(
      lipPerchMove.landingPos,
      0,
      { kind: "round", mm: 60 },
      4,
      [ruin4],
      v1_0Ruleset.movement
    );
    assert.ok(
      perchSupport.supportedRatio >= 0.65 && perchSupport.overhangRatio > 0.25
    );
    assert.ok(lipPerchMove.landingPos.y - r60 < 16.2);
    const downwardLoS = computeLoS25D({
      observerProfile: makeDummyProfile("obs_roof", "north", 60, 4.0),
      observerState: {
        x: lipPerchMove.landingPos.x,
        y: lipPerchMove.landingPos.y,
        z: 4,
        rot: 180,
        markers: {},
        flags: [],
      },
      targetProfile: makeDummyProfile("tgt_ground", "south", 25, 1.5),
      targetState: {
        x: 20,
        y: 15.6,
        z: 0,
        rot: 0,
        markers: {},
        flags: [],
      },
      terrain: [ruin4],
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(downwardLoS.status, "CLEAR");

    // B) Dragging past 35% overhang while targeting the roof (y = 17.04 -> ~48% overhang) clamps smoothly inward to ~65% support!
    const pastLipMove = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 17.04 },
      ],
      startZ: 4,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 4.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(pastLipMove.landingZ, 4);
    assert.equal(pastLipMove.clampedToLedge, true);
    assert.equal(pastLipMove.landingPos.x, 20);
    assert.ok(
      pastLipMove.landingPos.y > 17.16 && pastLipMove.landingPos.y < 17.24
    );
    const clampedSupport = computeBaseSupportAtElevation(
      pastLipMove.landingPos,
      0,
      { kind: "round", mm: 60 },
      4,
      [ruin4],
      v1_0Ruleset.movement
    );
    assert.ok(
      clampedSupport.supportedRatio >= 0.598 &&
        clampedSupport.supportedRatio <= 0.615
    );

    // C) Seamless bridging across adjacent co-elevated roof surfaces within <= freeStepUpMaxInches (4.0" + 3.5")
    const adjacentBridge = makeBoxTerrain(
      "adj_bridge_3_5",
      "ruin",
      3.5,
      ["cover", "climbable", "elevated"],
      { minX: 23, maxX: 28, minY: 17, maxY: 23 },
      3.5
    );
    const bridgeSupport = computeBaseSupportAtElevation(
      { x: 23.05, y: 20 },
      0,
      { kind: "round", mm: 60 },
      3.5,
      [ruin4, adjacentBridge],
      v1_0Ruleset.movement
    );
    assert.ok(bridgeSupport.supportedRatio > 0.99);

    // D) Razor-thin 0.5" elevated fence ([17..23] x [17.0..17.5], floorZ = +3.0") rejects 40mm base (<65% support)
    //    and drops it 0.00" flush to z=0" ground beside the fence (unless Shift / Referee Override bypasses ledge balance!)
    const thinFence = makeBoxTerrain(
      "thin_fence_3",
      "ruin",
      3,
      ["cover", "blocking", "climbable", "elevated"],
      { minX: 17, maxX: 23, minY: 17.0, maxY: 17.5 },
      3
    );
    const dropOffThinFence = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 17.25 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 40 },
      effHeight: 2.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [thinFence],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(dropOffThinFence.droppedFromThinLedge, true);
    assert.equal(dropOffThinFence.landingZ, 0);
    assert.equal(dropOffThinFence.totalClimbCost, 0);
    assert.equal(dropOffThinFence.climbEvents.length, 0);
    assert.equal(
      measureBaseToPolygonGap2D(
        {
          center: dropOffThinFence.landingPos,
          rot: 0,
          base: { kind: "round", mm: 40 },
        },
        thinFence.points
      ).toFixed(2),
      "0.00"
    );

    const wobblyOverrideFence = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 14 },
        { x: 20, y: 17.25 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 40 },
      effHeight: 2.0,
      maxMove: 12,
      fly: false,
      bypassLedgeBalance: true,
      autoSnapZ: true,
      clampToMove: false,
      terrain: [thinFence],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(wobblyOverrideFence.landingZ, 3);
    assert.deepEqual(wobblyOverrideFence.landingPos, { x: 20, y: 17.25 });

    // E) Lower-level solid sheer wall non-clipping at z=0": base rim stops 0.00" flush outside +4.0" building
    const groundFlush = resolveNonOverlappingPosition({
      candidate: { x: 20, y: 16.75 },
      rot: 0,
      base: { kind: "round", mm: 32 },
      zEnd: 0,
      effHeight: 1.5,
      blockers: [],
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
      approachFrom: { x: 20, y: 14 },
    });
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        { center: groundFlush, rot: 0, base: { kind: "round", mm: 32 } },
        ruin4.points
      ),
      false
    );
    assert.equal(
      measureBaseToPolygonGap2D(
        { center: groundFlush, rot: 0, base: { kind: "round", mm: 32 } },
        ruin4.points
      ).toFixed(2),
      "0.00"
    );
  });

  it("4. enforces Free Base-Width Upward Sheer Climb (0.00\" flush start + 4.00\" climb + 2.00\" past fullLedgePoint = 6.00\") vs. 3D FLYING diagonal", () => {
    const ruin4 = makeBoxTerrain(
      "sheer_ruin_4",
      "blocker",
      4,
      ["blocking", "climbable", "elevated"],
      { minX: 16, maxX: 24, minY: 17, maxY: 25 },
      4
    );

    const base32 = { kind: "round" as const, mm: 32 };
    const r32 = mmToInches(32) / 2; // ~0.629921"
    const startPosFlush: Point2D = { x: 20, y: 17 - r32 };
    const fullLedgeY = 17 + r32;
    const roofTarget2InPastFull: Point2D = { x: 20, y: fullLedgeY + 2.0 };

    const lipClimb = evaluateMovePath3D({
      rawPoints: [startPosFlush, { x: 20, y: 17.2 }],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(lipClimb.isClamped, false);
    assert.equal(lipClimb.landingZ, 4);
    assert.equal(lipClimb.totalClimbCost, 4);
    assert.ok(Math.abs(lipClimb.effectiveMoveDist - 4.0) < 1e-4);

    const groundClimb = evaluateMovePath3D({
      rawPoints: [startPosFlush, roofTarget2InPastFull],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(groundClimb.isClamped, false);
    assert.equal(groundClimb.landingZ, 4);
    assert.equal(groundClimb.totalClimbCost, 4);
    assert.equal(groundClimb.climbEvents.length, 1);
    assert.ok(Math.abs(groundClimb.effectiveMoveDist - 6.0) < 1e-3);
    assert.ok(
      Math.abs(groundClimb.landingPos.y - roofTarget2InPastFull.y) < 2e-3
    );

    const clampedRoofClimb = evaluateMovePath3D({
      rawPoints: [startPosFlush, { x: 20, y: fullLedgeY + 4.0 }],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(clampedRoofClimb.isClamped, true);
    assert.equal(clampedRoofClimb.landingZ, 4);
    assert.equal(clampedRoofClimb.clampedEffectiveDist, 6);
    assert.ok(
      Math.abs(clampedRoofClimb.landingPos.y - roofTarget2InPastFull.y) < 2e-3
    );

    const flyerCompare = evaluateMovePath3D({
      rawPoints: [startPosFlush, roofTarget2InPastFull],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: true,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [ruin4],
      movementRules: v1_0Ruleset.movement,
    });
    const horizCenterDelta = flyerCompare.landingPos.y - startPosFlush.y;
    const expectedFlyDiag = Math.hypot(horizCenterDelta, 4.0);
    assert.equal(flyerCompare.isClamped, false);
    assert.equal(flyerCompare.landingZ, 4);
    assert.equal(flyerCompare.totalClimbCost, 0);
    assert.ok(
      Math.abs(flyerCompare.effectiveMoveDist - expectedFlyDiag) < 1e-3
    );
  });

  it("5. treats sunken Trenches as Inverted Buildings (0.00\" inner wall clamp, L/T-trench seam bridging, narrow-trench base-width rejection, z=0\" parapet 35% overhang, and -2\" free exit vs -3\" deep trench sheer climb)", () => {
    const base32 = { kind: "round" as const, mm: 32 };
    const base60 = { kind: "round" as const, mm: 60 };
    const ovalBase = { kind: "oval" as const, widthMm: 30, lengthMm: 60 };
    const r32 = mmToInches(32) / 2; // ~0.629921"

    // Standard -2.0" trench [16..24] x [18.75..21.25] (8" x 2.5" strip, blockingZ = 0)
    const trench2 = makeBoxTerrain(
      "trench_std",
      "trench",
      -2,
      ["cover", "trench"],
      { minX: 16, maxX: 24, minY: 18.75, maxY: 21.25 },
      0
    );

    // A) 0.00" Inner Trench Wall Clamping: 32mm base dragged near the inner south wall (y = 18.95")
    //    clamps 0.00" flush inside y = 18.75" so 100% of its footprint stays inside the sunken floor!
    const innerClamp = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 18.95 },
      ],
      startZ: -2,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench2],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(innerClamp.landingZ, -2);
    assert.equal(innerClamp.landingPos.x, 20);
    assert.ok(Math.abs(innerClamp.landingPos.y - (18.75 + r32)) < 2.5e-3);
    const innerSupport = computeBaseSupportAtElevation(
      innerClamp.landingPos,
      0,
      base32,
      -2,
      [trench2],
      v1_0Ruleset.movement
    );
    assert.ok(innerSupport.supportedRatio >= 0.999);

    // B) Connected T-Trench Bridging: edge-abutting & overlapping co-elevated sunken sections bridge seamlessly!
    const trenchBranch = makeBoxTerrain(
      "trench_branch",
      "trench",
      -2,
      ["cover", "trench"],
      { minX: 18.75, maxX: 21.25, minY: 13.75, maxY: 18.75 },
      0
    );
    const seamMove = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 18.75 },
      ],
      startZ: -2,
      rot: 0,
      base: { kind: "round", mm: 40 },
      effHeight: 2.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench2, trenchBranch],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(seamMove.landingZ, -2);
    assert.deepEqual(seamMove.landingPos, { x: 20, y: 18.75 });
    const seamSupport = computeBaseSupportAtElevation(
      seamMove.landingPos,
      0,
      { kind: "round", mm: 40 },
      -2,
      [trench2, trenchBranch],
      v1_0Ruleset.movement
    );
    assert.ok(seamSupport.supportedRatio >= 0.999);

    // C) Narrow 1.80" Trench (x in [19.10..20.90], y in [16..24]):
    //    - 32mm (1.26") round & lengthwise (rot = 0°, 1.18") 30x60mm oval FIT at z = -2.0"!
    //    - 60mm (2.36") round & broadside (rot = 90°, 2.36") 30x60mm oval are REJECTED and stay at z = 0.0"!
    const narrowTrench = makeBoxTerrain(
      "narrow_trench_1_8",
      "trench",
      -2,
      ["cover", "trench"],
      { minX: 19.1, maxX: 20.9, minY: 16, maxY: 24 },
      0
    );

    const fit32Narrow = evaluateMovePath3D({
      rawPoints: [
        { x: 16, y: 20 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(fit32Narrow.landingZ, -2);
    assert.deepEqual(fit32Narrow.landingPos, { x: 20, y: 20 });

    const fitOvalLengthwiseNarrow = evaluateMovePath3D({
      rawPoints: [
        { x: 16, y: 20 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: ovalBase,
      effHeight: 1.75,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(fitOvalLengthwiseNarrow.landingZ, -2);
    assert.deepEqual(fitOvalLengthwiseNarrow.landingPos, { x: 20, y: 20 });

    const reject60Narrow = evaluateMovePath3D({
      rawPoints: [
        { x: 16, y: 20 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: base60,
      effHeight: 4.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(reject60Narrow.landingZ, 0);
    assert.ok(reject60Narrow.landingPos.x < 19.1);
    const reject60Sup = computeBaseSupportAtElevation(
      reject60Narrow.landingPos,
      0,
      base60,
      0,
      [narrowTrench],
      v1_0Ruleset.movement
    );
    assert.ok(reject60Sup.supportedRatio >= 0.598);

    const rejectOvalBroadsideNarrow = evaluateMovePath3D({
      rawPoints: [
        { x: 16, y: 20 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 90,
      base: ovalBase,
      effHeight: 1.75,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [narrowTrench],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(rejectOvalBroadsideNarrow.landingZ, 0);
    assert.ok(rejectOvalBroadsideNarrow.landingPos.x < 19.1);

    // Rotating a lengthwise 30x60mm oval +90° broadside inside the 1.80" narrow trench (default preset floorZ = -1") pops it to z = 0"!
    const store = new EngineStore(v1_0Ruleset);
    const spawnedNarrowId = store.spawnTerrain({
      presetId: "trench",
      points: narrowTrench.points,
    });
    const spawnedNarrowPiece = store
      .getState()
      .terrain.find((t) => t.id === spawnedNarrowId)!;
    assert.equal(spawnedNarrowPiece.floorZ, -1);

    const houndId = store.spawnUnit({
      side: "south",
      base: ovalBase,
      silhouetteHeight: 1.75,
      x: 20,
      y: 20,
      rot: 0,
    });
    assert.equal(store.getState().units[houndId].z, -1);
    store.rotateUnit(houndId, 90);
    const poppedHound = store.getState().units[houndId];
    assert.equal(poppedHound.z, 0);
    assert.ok(poppedHound.x < 19.1 || poppedHound.x > 20.9);
    const poppedSup = computeBaseSupportAtElevation(
      { x: poppedHound.x, y: poppedHound.y },
      90,
      ovalBase,
      0,
      [spawnedNarrowPiece],
      v1_0Ruleset.movement
    );
    assert.ok(poppedSup.supportedRatio >= 0.598);

    // D) At z = 0" Along a Sunken Trench Lip: up to 35% parapet overhang over trench2 (y in [18.75..21.25]),
    //    smooth clamp at 35% when targeting too close to the parapet lip, and clean drop to -2.0" once dragged inside!
    const parapetPerch60 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 18.41 }, // 0.34" south of y=18.75 -> ~31% overhang over trench air!
      ],
      startZ: 0,
      rot: 0,
      base: base60,
      effHeight: 4.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench2],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(parapetPerch60.landingZ, 0);
    assert.equal(parapetPerch60.clampedToLedge, false);
    assert.deepEqual(parapetPerch60.landingPos, { x: 20, y: 18.41 });
    const parapetSup = computeBaseSupportAtElevation(
      parapetPerch60.landingPos,
      0,
      base60,
      0,
      [trench2],
      v1_0Ruleset.movement
    );
    assert.ok(
      parapetSup.supportedRatio >= 0.65 && parapetSup.overhangRatio > 0.25
    );

    const parapetClamp60 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 18.71 }, // 0.04" south of y=18.75 -> ~48% overhang while still targeting z=0" parapet
      ],
      startZ: 0,
      rot: 0,
      base: base60,
      effHeight: 4.0,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench2],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(parapetClamp60.landingZ, 0);
    assert.equal(parapetClamp60.clampedToLedge, true);
    assert.ok(
      parapetClamp60.landingPos.y > 18.5 && parapetClamp60.landingPos.y < 18.6
    );
    const clampedParapetSup = computeBaseSupportAtElevation(
      parapetClamp60.landingPos,
      0,
      base60,
      0,
      [trench2],
      v1_0Ruleset.movement
    );
    assert.ok(
      clampedParapetSup.supportedRatio >= 0.598 &&
        clampedParapetSup.supportedRatio <= 0.615
    );

    const dropIntoTrench32 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 16 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench2],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(dropIntoTrench32.landingZ, -2);
    assert.equal(dropIntoTrench32.fallEvents.length, 0);
    assert.ok(Math.abs(dropIntoTrench32.effectiveMoveDist - 4.0) < 1e-4);

    // E) Trench Entry/Exit RAW v1.1 Climb Rules (pp. 17, 19–20):
    //    - Entering -2.0" trench (0" -> -2.0") is a free < 3.0" Jump Down (0" vertical cost, 0 Fall, 0 openClimbEvents).
    //    - Exiting -2.0" OR -3.0" trench (<= 3.0" trenchFreeExitMaxInches) is Open terrain (0 Risky ClimbEvents),
    //      charging verticalCost = +ΔZ with free +R top-surface base placement.
    //    - Extra-deep -4.0" trench ([16..24] x [17..23], floorZ = -4.0"):
    //      * Dropping in triggers a 4.0" FallEvent (+1D Injury)
    //      * Climbing out from 0.00" flush inner wall triggers +4.0" Sheer Climb with freeClimbBaseWidth!
    assert.equal(dropIntoTrench32.openClimbEvents.length, 0);
    const openExit2 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 16 },
      ],
      startZ: -2,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench2],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(openExit2.landingZ, 0);
    assert.equal(openExit2.totalClimbCost, 2);
    assert.equal(openExit2.climbEvents.length, 0);
    assert.equal(openExit2.openClimbEvents.length, 1);
    assert.ok(Math.abs(openExit2.effectiveMoveDist - (4.0 - 2 * r32 + 2.0)) < 1e-3);

    const trench3Inclusive = makeBoxTerrain(
      "trench_3_inclusive",
      "trench",
      -3,
      ["cover", "trench"],
      { minX: 16, maxX: 24, minY: 17, maxY: 23 },
      0
    );
    const openExit3 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 20 },
        { x: 20, y: 16 },
      ],
      startZ: -3,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [trench3Inclusive],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(openExit3.landingZ, 0);
    assert.equal(openExit3.totalClimbCost, 3);
    assert.equal(openExit3.climbEvents.length, 0);
    assert.equal(openExit3.openClimbEvents.length, 1);

    const deepTrench4 = makeBoxTerrain(
      "deep_trench_4",
      "trench",
      -4,
      ["cover", "trench"],
      { minX: 16, maxX: 24, minY: 17, maxY: 23 },
      0
    );

    const fallIntoDeep4 = evaluateMovePath3D({
      rawPoints: [
        { x: 20, y: 15 },
        { x: 20, y: 20 },
      ],
      startZ: 0,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [deepTrench4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(fallIntoDeep4.landingZ, -4);
    assert.equal(fallIntoDeep4.fallEvents.length, 1);
    assert.equal(fallIntoDeep4.fallEvents[0].dropInches, 4);
    assert.equal(fallIntoDeep4.fallEvents[0].bonusInjuryDice, 1);
    assert.ok(Math.abs(fallIntoDeep4.effectiveMoveDist - 5.0) < 1e-4);

    const innerFlushStart: Point2D = { x: 20, y: 17 + r32 }; // 0.00" flush against south inner wall y=17
    const parapetFullLedgeY = 17 - r32; // +R past south lip onto z=0" open ground

    // Perching on the <=40% overhang z=0" parapet lip from 0.00" inner wall costs strictly 4.00"!
    const deepParapetClimb = evaluateMovePath3D({
      rawPoints: [innerFlushStart, { x: 20, y: 16.8 }],
      startZ: -4,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [deepTrench4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(deepParapetClimb.isClamped, false);
    assert.equal(deepParapetClimb.landingZ, 0);
    assert.equal(deepParapetClimb.totalClimbCost, 4);
    assert.equal(deepParapetClimb.climbEvents.length, 1);
    assert.ok(Math.abs(deepParapetClimb.effectiveMoveDist - 4.0) < 1e-4);

    // Climbing out of -4.0" trench and moving 2.00" past fullLedgePoint across z=0" ground = exact 6.00" spent!
    const deepFullClimb = evaluateMovePath3D({
      rawPoints: [innerFlushStart, { x: 20, y: parapetFullLedgeY - 2.0 }],
      startZ: -4,
      rot: 0,
      base: base32,
      effHeight: 1.5,
      maxMove: 6,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [deepTrench4],
      movementRules: v1_0Ruleset.movement,
    });
    assert.equal(deepFullClimb.isClamped, false);
    assert.equal(deepFullClimb.landingZ, 0);
    assert.equal(deepFullClimb.totalClimbCost, 4);
    assert.equal(deepFullClimb.climbEvents.length, 1);
    assert.ok(Math.abs(deepFullClimb.effectiveMoveDist - 6.0) < 1e-3);
    assert.ok(
      Math.abs(deepFullClimb.landingPos.y - (parapetFullLedgeY - 2.0)) < 2e-3
    );
  });
});
