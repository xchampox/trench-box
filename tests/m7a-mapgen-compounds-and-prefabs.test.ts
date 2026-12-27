import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeLoS25D,
  distance2D,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  isBaseOnOrInUnifiedTerrain,
  localToWorld,
  roundCoord,
} from "../src/engine/geometry";
import type {
  BattlefieldArchetypeId,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
  TerrainPrefabDef,
} from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import {
  CENTRAL_OBJECTIVE_TEMPLATES_180,
  KITBASH_CRUCIFORM_180_PREFAB,
  type ScenarioMapLayout,
  applyCompoundRuinBattleDamage,
  createMulberry32,
  findAccidentalMicroCracks,
  findNonBridgeDistinctPieceOverlaps,
  generateMap,
  generateVerifiedBattlefield,
  listTrenchRaiderEligibleSections,
  makeAuditDummyProfile,
  makeAuditDummyState,
  minPolygonGap,
} from "../src/rulesets/v1_0/mapGen";

const IS_CI = process.env.CI === "true";
const AVG_BUDGET_MS = IS_CI ? 550 : 450;
const SINGLE_BUDGET_MS = IS_CI ? 2000 : 1800;

function instantiatePrefabAt(
  prefab: TerrainPrefabDef,
  center: Point2D,
  rotDeg = 0
): TerrainPiece[] {
  const compoundId =
    prefab.isCompound || prefab.parts.length > 1
      ? `cmp_test_${prefab.id}`
      : undefined;
  return prefab.parts.map((part, idx) => ({
    id: `test_${prefab.id}_${idx + 1}`,
    label: `${prefab.shortLabel} • ${part.label}`,
    presetId: part.presetId,
    floorZ: roundCoord(part.floorZ),
    blockingZ: roundCoord(part.blockingZ),
    ...(part.undersideZ !== undefined
      ? { undersideZ: roundCoord(part.undersideZ) }
      : {}),
    tags: [...part.tags],
    locked: false,
    points: part.localPoints.map((lp) => {
      const wp = localToWorld(lp, center, rotDeg);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    }),
    ...(compoundId ? { compoundId, compoundLabel: prefab.shortLabel } : {}),
    partRole: part.partRole,
  }));
}

function measureMaxDiameterInches(pts: readonly Point2D[]): number {
  let best = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = distance2D(pts[i], pts[j]);
      if (d > best) best = d;
    }
  }
  return best;
}

function measureGroupGap(
  a: readonly TerrainPiece[],
  b: readonly TerrainPiece[]
): number {
  let best = Number.POSITIVE_INFINITY;
  for (const pa of a) {
    for (const pb of b) {
      const g = minPolygonGap(pa.points, pb.points);
      if (g < best) best = g;
    }
  }
  return best;
}

describe("Milestone M7A — Carved-Sector & Compound-Stitching MapGen + 2.5D Scenario Prefab Pack", () => {
  it("1. Prefabs, 2.5D Plank Underpass Audit, Centerpiece Keyhole Fix & Tall Smoke LoS", () => {
    const prefabs = v1_0Ruleset.terrainPrefabs ?? [];
    const byId = new Map(prefabs.map((p) => [p.id, p]));

    // 1A. All 5 new M7A prefabs exist with valid 2.5D geometry
    const pillbox = byId.get("pillbox_ferro_concrete");
    const butte5 = byId.get("high_ground_fortified_butte_5");
    const watchtower6 = byId.get("high_ground_watchtower_6");
    const citadel75 = byId.get("high_ground_citadel_spire_7_5");
    const ichorPit = byId.get("ichor_pit");
    assert.ok(pillbox, "Expected pillbox_ferro_concrete prefab");
    assert.ok(butte5, "Expected high_ground_fortified_butte_5 prefab");
    assert.ok(watchtower6, "Expected high_ground_watchtower_6 prefab");
    assert.ok(citadel75, "Expected high_ground_citadel_spire_7_5 prefab");
    assert.ok(ichorPit, "Expected ichor_pit prefab");

    // Pillbox: ~4.0" solid intact LoS blocker with zero straight-through tunnels
    assert.equal(pillbox.parts[0].blockingZ, 4.0);
    const pillPieces = instantiatePrefabAt(pillbox, { x: 18, y: 18 });
    const obs32 = makeAuditDummyProfile("o1", "south", 32, 1.5);
    const tgt32 = makeAuditDummyProfile("t1", "north", 32, 1.5);
    for (const [sPt, nPt] of [
      [
        { x: 18, y: 10 },
        { x: 18, y: 26 },
      ],
      [
        { x: 10, y: 18 },
        { x: 26, y: 18 },
      ],
    ] as const) {
      const los = computeLoS25D({
        observerProfile: obs32,
        observerState: makeAuditDummyState(sPt.x, sPt.y, 0, "south"),
        targetProfile: tgt32,
        targetState: makeAuditDummyState(nPt.x, nPt.y, 0, "north"),
        terrain: pillPieces,
        statusFlags: v1_0Ruleset.statusFlags,
      });
      assert.equal(los.status, "BLOCKED", "Sealed pillbox must block 0° and 90° LoS");
    }

    // 3 High Ground stepped structures: exact 5.0", 6.0", 7.5" peak elevations & Open terrain step/handhold tags
    const maxZ = (p: TerrainPrefabDef) => Math.max(...p.parts.map((x) => x.floorZ));
    assert.equal(maxZ(butte5), 5.0);
    assert.equal(maxZ(watchtower6), 6.0);
    assert.equal(maxZ(citadel75), 7.5);
    assert.ok(
      butte5.parts.some((p) => p.floorZ === 2.5) &&
        butte5.parts.some((p) => p.tags.includes("ramp") || p.tags.includes("stairs")),
      "5.0\" Butte must have +2.5\" terrace and Open terrain steps/ramps"
    );
    assert.ok(
      watchtower6.parts.some((p) => p.floorZ === 3.0) &&
        watchtower6.parts.some((p) => p.tags.includes("stairs") || p.tags.includes("ladder")),
      "6.0\" Watchtower must have +3.0\" mid-ledge and Open stairs/handholds"
    );
    assert.ok(
      citadel75.parts.some((p) => p.floorZ === 2.5) &&
        citadel75.parts.some((p) => p.floorZ === 5.0) &&
        citadel75.parts.some((p) => p.floorZ === 7.5),
      "7.5\" Citadel Spire must have 3 walkable tiers (+2.5\", +5.0\", +7.5\")"
    );

    // Ichor Pit: <= 5.0" diameter circular DIFFICULT TERRAIN with <= 0.4" rim (0 LoS blocking)
    const ichorDiam = measureMaxDiameterInches(ichorPit.parts[0].localPoints);
    assert.ok(
      ichorDiam > 4.2 && ichorDiam <= 5.0,
      `Ichor Pit diameter (${ichorDiam.toFixed(2)}") must be <= 5.0"`
    );
    assert.ok(ichorPit.parts[0].tags.includes("difficult"));
    assert.ok(ichorPit.parts[0].tags.includes("ichor_pit"));
    assert.ok(ichorPit.parts[0].blockingZ <= 0.4);

    // 1B. Centerpiece & Ruined Building Keyhole Fix: straight 0° and 90° rays through (18, 18) MUST be blocked!
    const ruinIdsToCheck = [
      "ruin_l_corner",
      "ruin_sniper_tower",
      "ruin_u_breached",
      "ruin_chapel_apse",
      "ruin_corner_storefront",
      "ruin_shattered_bastion",
      "ruin_boiler_corridor",
      "ruin_flatiron_wedge",
    ];
    const allCenterpieceAndRuinDefs: TerrainPrefabDef[] = [
      ...CENTRAL_OBJECTIVE_TEMPLATES_180,
      KITBASH_CRUCIFORM_180_PREFAB,
      ...ruinIdsToCheck.map((id) => byId.get(id)!),
    ];
    for (const def of allCenterpieceAndRuinDefs) {
      for (const damaged of [
        def,
        applyCompoundRuinBattleDamage(def, createMulberry32(42), {
          symmetric180: def.id.includes("180"),
        }),
      ]) {
        const pieces = instantiatePrefabAt(damaged, { x: 18, y: 18 }, 0);
        const losNS = computeLoS25D({
          observerProfile: obs32,
          observerState: makeAuditDummyState(18, 8, 0, "south"),
          targetProfile: tgt32,
          targetState: makeAuditDummyState(18, 28, 0, "north"),
          terrain: pieces,
          statusFlags: v1_0Ruleset.statusFlags,
        });
        const losEW = computeLoS25D({
          observerProfile: obs32,
          observerState: makeAuditDummyState(8, 18, 0, "south"),
          targetProfile: tgt32,
          targetState: makeAuditDummyState(28, 18, 0, "north"),
          terrain: pieces,
          statusFlags: v1_0Ruleset.statusFlags,
        });
        assert.notEqual(
          losNS.status,
          "CLEAR",
          `Ruin "${damaged.id}" has a straight 0° N-S centerline sightline keyhole!`
        );
        assert.notEqual(
          losEW.status,
          "CLEAR",
          `Ruin "${damaged.id}" has a straight 90° E-W centerline sightline keyhole!`
        );
      }
    }

    // 1C. Read-Only 2.5D Plank-Bridge Underpass Audit (Auto-Z + undersides):
    // Ground 32mm infantry (z=0, h=1.5") and trench 60mm monster (z=-2.0", h=3.0") pass cleanly under a z=+3.0" (undersideZ=2.75") plank bridge
    const bridgePrefab = byId.get("ramshackle_bridge")!;
    const bridgePieces = instantiatePrefabAt(bridgePrefab, { x: 18, y: 18 }, 0);
    const groundUnderpass = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14 },
        { x: 18, y: 22 },
      ],
      startZ: 0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: bridgePieces,
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
    });
    assert.equal(groundUnderpass.landingZ, 0, "Ground 32mm unit must stay at z=0 under +3\" plank bridge");
    assert.equal(groundUnderpass.climbEvents.length, 0);
    assert.ok(Math.abs(groundUnderpass.landingPos.y - 22) < 0.05);

    const sunkenLane: TerrainPiece = {
      id: "test_trench_lane",
      label: "Sunken Trench (-2\")",
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench", "cover"],
      locked: false,
      points: [
        { x: 16.5, y: 12 },
        { x: 19.5, y: 12 },
        { x: 19.5, y: 24 },
        { x: 16.5, y: 24 },
      ],
      partRole: "trench_lane",
    };
    const trenchUnderpass60 = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 14 },
        { x: 18, y: 22 },
      ],
      startZ: -2.0,
      rot: 0,
      base: { kind: "round", mm: 60 },
      effHeight: 3.0,
      maxMove: 10,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [sunkenLane, ...bridgePieces],
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
    });
    assert.equal(
      trenchUnderpass60.landingZ,
      -2.0,
      "60mm unit inside -2\" trench must pass cleanly under +3\" plank bridge without snapping up"
    );
    assert.equal(trenchUnderpass60.climbEvents.length, 0);

    // 1D. Tall Smoke Volume Verification (blockingZ >= 12", 0 movement penalty, 0 wall cover, spawns in all 3 archetypes)
    const smokePrefab = byId.get("thick_smoke_bank")!;
    assert.ok(smokePrefab.parts[0].blockingZ >= 12, "Smoke blockingZ must be >= 12\"");
    const smokePieces = instantiatePrefabAt(smokePrefab, { x: 18, y: 18 }, 0);
    const highLoS = computeLoS25D({
      observerProfile: obs32,
      observerState: makeAuditDummyState(18, 12, 6.0, "south"),
      targetProfile: tgt32,
      targetState: makeAuditDummyState(18, 24, 6.0, "north"),
      terrain: smokePieces,
      statusFlags: v1_0Ruleset.statusFlags,
      infiniteHeightTags: v1_0Ruleset.los?.infiniteHeightTags,
    });
    assert.equal(highLoS.status, "BLOCKED", "Smoke must block +6\" to +6\" LoS");
    const smokeCover = evaluateTargetCover25D({
      observerProfile: obs32,
      observerState: makeAuditDummyState(18, 12, 0, "south"),
      targetProfile: tgt32,
      targetState: makeAuditDummyState(18, 16.4, 0, "north"),
      terrain: smokePieces,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(smokeCover.hasCover, false, "Smoke must not grant -1D wall cover outside its LoS chord");
  });

  it("2. Compound Stitching, Unmerged Objectives, Layer-Cake Earthworks, Smoke in All 3 Archetypes & Bimodal Spacing", () => {
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    const symmetries: MatchSymmetryMode[] = [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ];
    const seeds = [701, 702, 703];

    let totalMs = 0;
    let totalRuns = 0;
    let sawEdgeButtressedSector = false;
    let sawLayerCakeChild = false;
    let sawStitchedSatellite = false;
    let sawPillbox = false;

    for (const archetype of archetypes) {
      for (const symmetry of symmetries) {
        for (const seed of seeds) {
          const gen = generateMap({
            board: { width: 36, height: 36 },
            archetype,
            symmetry,
            seed,
            ruleset: v1_0Ruleset,
          });
          totalMs += gen.audit.elapsedMs;
          totalRuns += 1;

          assert.equal(
            gen.audit.passed,
            true,
            `${archetype} ${symmetry} seed=${seed} failed audit: ${gen.audit.failures.join("; ")}`
          );
          assert.ok(
            gen.audit.elapsedMs <= SINGLE_BUDGET_MS,
            `${archetype} ${symmetry} seed=${seed} exceeded single-seed budget (${gen.audit.elapsedMs}ms > ${SINGLE_BUDGET_MS}ms)`
          );

          // Zero non-bridge distinct overlaps
          assert.equal(
            findNonBridgeDistinctPieceOverlaps(gen.terrain).length,
            0,
            `${archetype} ${symmetry} seed=${seed} had polygon overlaps`
          );

          // Smoke spawns in ALL 3 archetypes
          const smokePieces = gen.terrain.filter((p) => p.tags.includes("smoke"));
          assert.ok(
            smokePieces.length >= 1,
            `${archetype} ${symmetry} seed=${seed} must spawn >= 1 Smoke volume`
          );

          // Unmerged Objective Invariant: stitched satellites, aprons, annexes, bridges, and earthworks NEVER inherit objectiveId
          for (const p of gen.terrain) {
            if (
              p.tags.includes("stitched_satellite") ||
              p.tags.includes("stitched_apron") ||
              p.tags.includes("stitched_building") ||
              p.tags.includes("layer_cake_child") ||
              p.tags.includes("edge_buttressed_sector") ||
              p.tags.includes("bridge")
            ) {
              assert.equal(
                p.objectiveId,
                undefined,
                `Stitched/stacked piece "${p.label}" must NOT merge into an Objective anchor!`
              );
            }
            if (p.tags.includes("edge_buttressed_sector")) sawEdgeButtressedSector = true;
            if (p.tags.includes("layer_cake_child")) sawLayerCakeChild = true;
            if (p.tags.includes("stitched_satellite")) sawStitchedSatellite = true;
            if (p.tags.includes("pillbox")) sawPillbox = true;
          }

          // Decimated Ruins dense urban block target: >= 8 building/corner pieces!
          if (archetype === "decimated_ruins") {
            assert.ok(
              gen.audit.quotas.ruinedBuildingsCount >= 8,
              `decimated_ruins ${symmetry} seed=${seed} expected >= 8 building/corner pieces, got ${gen.audit.quotas.ruinedBuildingsCount}`
            );
          }

          // 60mm Monster Lanes + Objective Reachability + Turn-1 DZ Sightline Screen
          assert.ok(gen.audit.saint60mmDistinctCrossingRoutes >= 2);
          assert.equal(gen.audit.saint60mmReachableObjectives, 5);
          assert.equal(gen.audit.noBowlingAlleys, true);
          assert.ok(gen.audit.southProtectedDzSlots >= 8);
          assert.ok(gen.audit.northProtectedDzSlots >= 8);

          // Bimodal Gap Rule: zero accidental 0.25"-1.2" dead micro-cracks between standalone siblings
          const cracks = findAccidentalMicroCracks(gen.terrain, 0.25, 1.2);
          assert.equal(
            cracks.length,
            0,
            `${archetype} ${symmetry} seed=${seed} had dead micro-cracks: ${JSON.stringify(cracks)}`
          );
        }
      }
    }

    const avgMs = totalMs / totalRuns;
    assert.ok(
      avgMs <= AVG_BUDGET_MS,
      `Multi-seed average mapgen time (${avgMs.toFixed(1)}ms) exceeded ${AVG_BUDGET_MS}ms budget`
    );
    assert.ok(sawEdgeButtressedSector, "Expected edge-buttressed +2\" earthwork sectors to spawn");
    assert.ok(sawLayerCakeChild, "Expected Layer-Cake stacked children atop +2\" earthwork sectors");
    assert.ok(sawStitchedSatellite, "Expected unmerged stitched satellites / courtyard aprons");
    assert.ok(sawPillbox, "Expected sealed Ferro-Concrete Pillboxes to spawn");
  });

  it("3. ScenarioMapLayout Presets: Claim NML, Hunt for Heroes, The High Ground, From Below & Fields of Glory", () => {
    const board = { width: 36, height: 36 };
    const timings: number[] = [];

    // 3A. 'claim_no_mans_land' (5 ruin anchors, 6" DZs)
    const claim = generateMap({
      board,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      scenarioLayout: "claim_no_mans_land",
      seed: 8101,
      ruleset: v1_0Ruleset,
    });
    timings.push(claim.audit.elapsedMs);
    assert.equal(claim.audit.passed, true, claim.audit.failures.join("; "));
    const claimObjIds = new Set(claim.terrain.map((p) => p.objectiveId).filter(Boolean));
    assert.equal(claimObjIds.size, 5);
    assert.equal(claim.deploymentZones[0].points[2].y, 6);

    // 3B. 'hunt_for_heroes' (3 ruin anchors, 6" DZs, plus non-objective buildings)
    for (const sym of ["rotational_180", "asymmetric"] as const) {
      const hunt = generateMap({
        board,
        archetype: "no_mans_land",
        symmetry: sym,
        scenarioLayout: "hunt_for_heroes",
        seed: 8201,
        ruleset: v1_0Ruleset,
      });
      timings.push(hunt.audit.elapsedMs);
      assert.equal(hunt.audit.passed, true, `hunt_for_heroes ${sym}: ${hunt.audit.failures.join("; ")}`);
      const objIds = new Set(hunt.terrain.map((p) => p.objectiveId).filter(Boolean));
      assert.equal(objIds.size, 3, "Hunt for Heroes must have exactly 3 Ruined Building Objectives");
      assert.equal(hunt.scenarioMarkers.length, 3);
      assert.ok(
        hunt.audit.quotas.ruinedBuildingsCount >= 4,
        "Hunt for Heroes must also field non-objective buildings/pillboxes"
      );
    }

    // 3C. 'the_high_ground' (5 stepped High Ground anchors >=5" tall, >=3" apart, center strictly tallest 7.5")
    for (const arch of ["no_mans_land", "decimated_ruins"] as const) {
      const hg = generateMap({
        board,
        archetype: arch,
        symmetry: "rotational_180",
        scenarioLayout: "the_high_ground",
        seed: 8301,
        ruleset: v1_0Ruleset,
      });
      timings.push(hg.audit.elapsedMs);
      assert.equal(hg.audit.passed, true, `the_high_ground ${arch}: ${hg.audit.failures.join("; ")}`);

      const objMap = new Map<string, TerrainPiece[]>();
      for (const p of hg.terrain) {
        if (!p.objectiveId) continue;
        const arr = objMap.get(p.objectiveId) ?? [];
        arr.push(p);
        objMap.set(p.objectiveId, arr);
      }
      assert.equal(objMap.size, 5, "The High Ground must have 5 Objective structures");

      // Verify exact marker coverage at (18,18), (8,14), (28,14), (8,22), (28,22)
      const expectedCoords: Point2D[] = [
        { x: 18, y: 18 },
        { x: 8, y: 14 },
        { x: 28, y: 14 },
        { x: 8, y: 22 },
        { x: 28, y: 22 },
      ];
      for (const pt of expectedCoords) {
        const covered = [...objMap.values()].some((group) =>
          isBaseOnOrInUnifiedTerrain(
            { center: pt, rot: 0, base: { kind: "round", mm: 32 } },
            group[0].floorZ,
            group[0].id,
            group,
            0.5
          )
        );
        assert.ok(covered, `High Ground marker (${pt.x}, ${pt.y}) must be covered by an Objective piece`);
      }

      // Height checks: all >= 5.0", center obj_3 strictly tallest at 7.5"
      const centerParts = objMap.get("obj_3")!;
      const centerMaxZ = Math.max(...centerParts.map((p) => p.floorZ));
      assert.equal(centerMaxZ, 7.5, "Center High Ground Objective must be 7.5\" tall");
      for (const [id, parts] of objMap.entries()) {
        const peak = Math.max(...parts.map((p) => p.floorZ));
        assert.ok(peak >= 5.0, `High Ground Objective ${id} must be >= 5.0" tall`);
        if (id !== "obj_3") {
          assert.ok(
            peak < centerMaxZ,
            `Center Objective (7.5") must be strictly taller than ${id} (${peak}")`
          );
        }
        // Climbable via Open terrain steps/ramps/handholds
        assert.ok(
          parts.some(
            (p) =>
              p.tags.includes("stairs") ||
              p.tags.includes("ramp") ||
              p.tags.includes("climb_device")
          ),
          `High Ground Objective ${id} must include Open terrain steps/handholds`
        );
      }

      // Edge-to-edge separation >= 3.0" between every pair of High Ground Objectives
      const groupList = [...objMap.values()];
      for (let i = 0; i < groupList.length; i++) {
        for (let j = i + 1; j < groupList.length; j++) {
          const gap = measureGroupGap(groupList[i], groupList[j]);
          assert.ok(
            gap >= 3.0 - 1e-2,
            `High Ground Objectives must be >= 3.0" apart (found ${gap.toFixed(2)}")`
          );
        }
      }
    }

    // 3D. 'from_below' (4" DZs / 28" gap, 3 Ichor Pits at (9,18), (18,18), (27,18) with >= 1.0" terrain clearance across all 3 archetypes)
    for (const arch of ["no_mans_land", "decimated_ruins", "trench_lines"] as const) {
      const fb = generateMap({
        board,
        archetype: arch,
        symmetry: "rotational_180",
        scenarioLayout: "from_below",
        seed: 8401,
        ruleset: v1_0Ruleset,
      });
      timings.push(fb.audit.elapsedMs);
      assert.equal(fb.audit.passed, true, `from_below ${arch}: ${fb.audit.failures.join("; ")}`);

      // 4" DZs -> 28" gap
      const southDzMaxY = Math.max(...fb.deploymentZones[0].points.map((p) => p.y));
      const northDzMinY = Math.min(...fb.deploymentZones[1].points.map((p) => p.y));
      assert.equal(southDzMaxY, 4, "From Below South DZ must be 4\" deep");
      assert.equal(northDzMinY, 32, "From Below North DZ must start at y=32 (28\" gap)");

      const pits = fb.terrain.filter((p) => p.tags.includes("ichor_pit"));
      assert.equal(pits.length, 3, `from_below ${arch} must place 3 Ichor Pits`);
      const pitCenters = pits.map((p) => ({
        x: roundCoord(p.points.reduce((a, b) => a + b.x, 0) / p.points.length),
        y: roundCoord(p.points.reduce((a, b) => a + b.y, 0) / p.points.length),
      }));
      for (const expectedX of [9, 18, 27]) {
        assert.ok(
          pitCenters.some((c) => Math.abs(c.x - expectedX) < 0.1 && Math.abs(c.y - 18) < 0.1),
          `Expected Ichor Pit centered at (${expectedX}, 18)`
        );
      }
      for (const pit of pits) {
        assert.ok(measureMaxDiameterInches(pit.points) <= 5.0);
        for (const other of fb.terrain) {
          if (other.id === pit.id) continue;
          const g = minPolygonGap(pit.points, other.points);
          assert.ok(
            g >= 1.0 - 1e-2,
            `from_below ${arch}: "${other.label}" is ${g.toFixed(2)}" (< 1.0") from Ichor Pit`
          );
        }
      }
    }

    // 3E. 'fields_of_glory' (trench_lines, 6" DZs, >= 1 North-side & >= 1 South-side >= 6.0" Trench Raider sections wholly within 8" of each DZ)
    for (const sym of ["rotational_180", "quasi_symmetric", "asymmetric"] as const) {
      const fog = generateMap({
        board,
        archetype: "trench_lines",
        symmetry: sym,
        scenarioLayout: "fields_of_glory",
        seed: 8501,
        ruleset: v1_0Ruleset,
      });
      timings.push(fog.audit.elapsedMs);
      assert.equal(fog.audit.passed, true, `fields_of_glory ${sym}: ${fog.audit.failures.join("; ")}`);

      const sections = listTrenchRaiderEligibleSections(fog.terrain, 6, 36);
      const southBand = sections.filter(
        (s) => s.band === "south_band" && s.lengthInches >= 6.0 && s.minY >= 6 - 1e-2 && s.maxY <= 14 + 1e-2
      );
      const northBand = sections.filter(
        (s) => s.band === "north_band" && s.lengthInches >= 6.0 && s.minY >= 22 - 1e-2 && s.maxY <= 30 + 1e-2
      );
      assert.ok(
        southBand.length >= 1,
        `fields_of_glory ${sym} requires >= 1 >=6" Trench Raider section wholly within y in [6, 14]`
      );
      assert.ok(
        northBand.length >= 1,
        `fields_of_glory ${sym} requires >= 1 >=6" Trench Raider section wholly within y in [22, 30]`
      );
    }

    const avgScenarioMs = timings.reduce((a, b) => a + b, 0) / timings.length;
    assert.ok(
      avgScenarioMs <= AVG_BUDGET_MS,
      `ScenarioMapLayout average time (${avgScenarioMs.toFixed(1)}ms) exceeded ${AVG_BUDGET_MS}ms`
    );
    for (const t of timings) {
      assert.ok(t <= SINGLE_BUDGET_MS, `ScenarioMapLayout single run (${t}ms) exceeded ${SINGLE_BUDGET_MS}ms`);
    }
  });
});
