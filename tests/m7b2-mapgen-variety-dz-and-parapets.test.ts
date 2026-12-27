import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatTerrainTagsForDisplay,
  isInternalProceduralTerrainTag,
} from "../src/engine/canvas/canvasTypes";
import {
  getTerrainVisualStyle,
  isHighGroundTerracePiece,
} from "../src/engine/canvas/drawTerrain";
import {
  areBasesOverlapping2D,
  distance2D,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  isBaseOnOrInUnifiedTerrain,
  localToWorld,
  polygonCentroid,
  roundCoord,
} from "../src/engine/geometry";
import {
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
} from "../src/engine/matchLoop";
import { EngineStore } from "../src/engine/state";
import type {
  BattlefieldArchetypeId,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
  TerrainPrefabDef,
} from "../src/engine/types";
import {
  autoDeployRemainingMatchUnits,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  STARTER_WARBAND_PRESETS_V1_1,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  auditDeploymentZonePlayability,
  collectObjectiveGroups,
  findAccidentalMicroCracks,
  findNonBridgeDistinctPieceOverlaps,
  generateMap,
  HIGH_GROUND_CENTRAL_PREFAB_IDS,
  HIGH_GROUND_OUTER_PREFAB_POOL,
  listTrenchRaiderEligibleSections,
  makeAuditDummyProfile,
  makeAuditDummyState,
  minPolygonGap,
  validateAllPlankBridges,
} from "../src/rulesets/v1_0";

function instantiatePrefabAt(
  prefab: TerrainPrefabDef,
  center: Point2D,
  rotDeg = 0,
  objectiveId?: string
): TerrainPiece[] {
  const compoundId =
    prefab.isCompound || prefab.parts.length > 1
      ? `cmp_m7b2_${prefab.id}`
      : undefined;
  return prefab.parts.map((part, idx) => ({
    id: `m7b2_${prefab.id}_${idx + 1}`,
    label: `${prefab.shortLabel} • ${part.label}`,
    presetId: part.presetId,
    floorZ: roundCoord(part.floorZ),
    blockingZ: roundCoord(part.blockingZ),
    ...(part.undersideZ !== undefined
      ? { undersideZ: roundCoord(part.undersideZ) }
      : {}),
    tags: [...part.tags, `prefab_${prefab.id}`],
    locked: false,
    points: part.localPoints.map((lp) => {
      const wp = localToWorld(lp, center, rotDeg);
      return { x: roundCoord(wp.x), y: roundCoord(wp.y) };
    }),
    ...(compoundId ? { compoundId, compoundLabel: prefab.shortLabel } : {}),
    ...(objectiveId ? { objectiveId } : {}),
    partRole: part.partRole,
  }));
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

describe("Milestone M7B.2 — MapGen Density, Varied High Ground Pool, Rim Parapets, Populated 6\" DZs & De-Cloning", () => {
  it("1. High Ground Pool Diversity, 0-Risky 2.5D Open Ascent, Standable Peak Height Comparator & Decimated Ruins Midfield Urban Fill", () => {
    const prefabs = v1_0Ruleset.terrainPrefabs ?? [];
    const byId = new Map(prefabs.map((p) => [p.id, p]));
    const newHgIds = [
      "high_ground_belltower_ruin_7_5",
      "high_ground_scaffolded_ruin_6",
      "high_ground_octagonal_bastion_5_5",
      "high_ground_rocky_crag_5",
      "high_ground_rocky_crag_6_5",
    ];
    for (const id of newHgIds) {
      assert.ok(byId.has(id), `Expected new High Ground prefab "${id}"`);
    }
    assert.ok(HIGH_GROUND_CENTRAL_PREFAB_IDS.length >= 2);
    assert.ok(HIGH_GROUND_OUTER_PREFAB_POOL.length >= 6);

    // 1A. Verify 0-Risky Open-terrain pathing (`climbEvents.length === 0`) from z = 0" to peak z on every new High Ground prefab
    //     + 0 purple indoor-loft fills on all tiers!
    const purpleFillRe = /rgba\(\s*88\s*,\s*76\s*,\s*108/i;
    const ascentTargets: Array<{
      id: string;
      peakZ: number;
      waypoints: Point2D[];
    }> = [
      {
        id: "high_ground_belltower_ruin_7_5",
        peakZ: 7.5,
        waypoints: [
          { x: 18, y: 13.0 },
          { x: 18, y: 14.5 },
          { x: 16.4, y: 15.8 },
          { x: 16.0, y: 18.0 },
          { x: 18.0, y: 18.0 },
        ],
      },
      {
        id: "high_ground_scaffolded_ruin_6",
        peakZ: 6.0,
        waypoints: [
          { x: 16.6, y: 14.2 },
          { x: 16.6, y: 16.5 },
          { x: 17.0, y: 18.8 },
          { x: 19.0, y: 18.8 },
        ],
      },
      {
        id: "high_ground_octagonal_bastion_5_5",
        peakZ: 5.5,
        waypoints: [
          { x: 18, y: 14.0 },
          { x: 18, y: 15.6 },
          { x: 16.2, y: 18.0 },
          { x: 18.0, y: 18.0 },
        ],
      },
      {
        id: "high_ground_rocky_crag_5",
        peakZ: 5.0,
        waypoints: [
          { x: 17.0, y: 14.5 },
          { x: 17.2, y: 16.2 },
          { x: 19.6, y: 17.8 },
          { x: 17.6, y: 18.0 },
        ],
      },
      {
        id: "high_ground_rocky_crag_6_5",
        peakZ: 6.5,
        waypoints: [
          { x: 18.8, y: 14.2 },
          { x: 18.8, y: 16.0 },
          { x: 16.6, y: 16.5 },
          { x: 16.6, y: 17.4 },
          { x: 19.2, y: 18.4 },
          { x: 17.5, y: 18.5 },
        ],
      },
    ];

    for (const spec of ascentTargets) {
      const def = byId.get(spec.id)!;
      const pieces = instantiatePrefabAt(def, { x: 18, y: 18 }, 0, "obj_test");
      for (const p of pieces) {
        const style = getTerrainVisualStyle(p);
        assert.doesNotMatch(
          style.fill,
          purpleFillRe,
          `High Ground "${spec.id}" part "${p.label}" must not use purple indoor-loft fill`
        );
      }
      assert.ok(
        pieces.filter((p) => isHighGroundTerracePiece(p)).length >= 2,
        `${spec.id} must have >= 2 High Ground terraces`
      );
      const res = evaluateMovePath3D({
        rawPoints: spec.waypoints,
        startZ: 0,
        rot: 0,
        base: { kind: "round", mm: 32 },
        effHeight: 1.5,
        maxMove: 30,
        fly: false,
        autoSnapZ: true,
        clampToMove: true,
        terrain: pieces,
        movementRules: v1_0Ruleset.movement,
        blockers: [],
        board: { width: 36, height: 36 },
      });
      assert.equal(
        res.climbEvents.length,
        0,
        `${spec.id} must allow 0-Risky Open ascent from z=0" to +${spec.peakZ}" (got ${res.climbEvents.length} risky climbs)`
      );
      assert.equal(
        res.landingZ,
        spec.peakZ,
        `${spec.id} expected peak landingZ=${spec.peakZ}", got ${res.landingZ}"`
      );
    }

    // 1B. Micro-Guardrail #1: `collectObjectiveGroups` compares max STANDABLE `floorZ` (ignoring non-standable +0.8" crown parapets!)
    //     so a 6.0" scaffolded ruin (parapet blockingZ=6.8) NEVER beats a 6.5" rocky crag spur!
    const store = new EngineStore(v1_0Ruleset);
    store.applyMatchStateMutation((draft) => {
      draft.terrain = [
        ...instantiatePrefabAt(byId.get("high_ground_scaffolded_ruin_6")!, { x: 8, y: 14 }, 0, "obj_1"),
        ...instantiatePrefabAt(byId.get("high_ground_rocky_crag_6_5")!, { x: 28, y: 14 }, 0, "obj_2"),
      ];
      draft.scenarioMarkers = [
        { id: "obj_1", label: "Obj 1", kind: "objective", x: 8, y: 14, z: 6.0, controlledBy: "neutral" },
        { id: "obj_2", label: "Obj 2", kind: "objective", x: 28, y: 14, z: 6.5, controlledBy: "neutral" },
      ];
    });
    const groups = collectObjectiveGroups(store.getState());
    const g60 = groups.find((g) => g.objectiveId === "obj_1")!;
    const g65 = groups.find((g) => g.objectiveId === "obj_2")!;
    assert.equal(g60.maxTopZ, 6.0, "6.0\" scaffolded ruin maxTopZ must ignore +0.8\" non-standable parapet");
    assert.equal(g65.maxTopZ, 6.5, "6.5\" rocky crag spur maxTopZ must be 6.5\"");
    assert.ok(g65.maxTopZ > g60.maxTopZ, "6.5\" crag must strictly out-rank 6.0\" ruin with parapet for Down with You");

    // 1C. Multi-seed diversity across 12 seeds in BOTH `no_mans_land` and `decimated_ruins`
    const canonicalMarkers: Point2D[] = [
      { x: 18, y: 18 },
      { x: 8, y: 14 },
      { x: 28, y: 14 },
      { x: 8, y: 22 },
      { x: 28, y: 22 },
    ];
    for (const arch of ["no_mans_land", "decimated_ruins"] as const) {
      const observedPrefabTags = new Set<string>();
      const observedOuterHeights = new Set<number>();

      for (let i = 0; i < 12; i++) {
        const seed = 7200 + i * 17;
        const sym: MatchSymmetryMode =
          i % 3 === 0 ? "rotational_180" : i % 3 === 1 ? "quasi_symmetric" : "asymmetric";
        const gen = generateMap({
          board: { width: 36, height: 36 },
          archetype: arch,
          symmetry: sym,
          scenarioLayout: "the_high_ground",
          seed,
          ruleset: v1_0Ruleset,
        });
        assert.equal(
          gen.audit.passed,
          true,
          `the_high_ground ${arch} ${sym} seed=${seed} failed: ${gen.audit.failures.join("; ")}`
        );

        const objMap = new Map<string, TerrainPiece[]>();
        for (const p of gen.terrain) {
          if (!p.objectiveId) continue;
          const arr = objMap.get(p.objectiveId) ?? [];
          arr.push(p);
          objMap.set(p.objectiveId, arr);
          const pTag = p.tags.find((t) => t.startsWith("prefab_high_ground_"));
          if (pTag) observedPrefabTags.add(pTag);
        }
        assert.equal(objMap.size, 5);

        // Canonical marker coverage
        for (const mPt of canonicalMarkers) {
          const covered = [...objMap.values()].some((grp) =>
            isBaseOnOrInUnifiedTerrain(
              { center: mPt, rot: 0, base: { kind: "round", mm: 32 } },
              grp[0].floorZ,
              grp[0].id,
              grp,
              0.5
            )
          );
          assert.ok(covered, `${arch} seed=${seed}: canonical High Ground marker (${mPt.x},${mPt.y}) uncovered`);
        }

        // Center strictly tallest (7.5"), outer heights >= 5.0" & < 7.5", >= 3.0" separation
        const standableMaxZ = (parts: readonly TerrainPiece[]) =>
          Math.max(
            ...parts
              .filter(
                (p) =>
                  !p.tags.includes("impassable") &&
                  !p.tags.includes("non_standable") &&
                  p.partRole !== "cover" &&
                  p.partRole !== "wall"
              )
              .map((p) => p.floorZ)
          );
        const centerPeak = standableMaxZ(objMap.get("obj_3")!);
        assert.equal(centerPeak, 7.5);
        for (const [oid, parts] of objMap.entries()) {
          const pk = standableMaxZ(parts);
          assert.ok(pk >= 5.0);
          if (oid !== "obj_3") {
            assert.ok(pk < centerPeak);
            observedOuterHeights.add(pk);
          }
        }
        const gList = [...objMap.values()];
        for (let a = 0; a < gList.length; a++) {
          for (let b = a + 1; b < gList.length; b++) {
            const gap = measureGroupGap(gList[a], gList[b]);
            assert.ok(gap >= 3.0 - 1e-2, `${arch} seed=${seed}: High Ground gap ${gap.toFixed(2)}" < 3.0"`);
          }
        }

        // Micro-Guardrail #3: decimated_ruins has >= 6 Ruined Buildings AND >= 2 non-Objective midfield Ruined Buildings!
        if (arch === "decimated_ruins") {
          assert.ok(
            gen.audit.quotas.ruinedBuildingsCount >= 6,
            `the_high_ground decimated_ruins seed=${seed}: expected >= 6 Ruined Buildings, got ${gen.audit.quotas.ruinedBuildingsCount}`
          );
          const nonObjMidfieldRuins = new Set<string>();
          for (const p of gen.terrain) {
            if (p.objectiveId || p.tags.includes("dz_terrain") || p.tags.includes("dz_ruin")) {
              continue;
            }
            if (
              p.tags.includes("ruined_building") ||
              p.tags.includes("pillbox") ||
              p.tags.includes("stitched_building")
            ) {
              const cy = polygonCentroid(p.points).y;
              if (cy >= 6.0 && cy <= 30.0) {
                nonObjMidfieldRuins.add(p.compoundId ?? p.id);
              }
            }
          }
          assert.ok(
            nonObjMidfieldRuins.size >= 2,
            `the_high_ground decimated_ruins seed=${seed}: expected >= 2 non-Objective midfield Ruined Buildings, got ${nonObjMidfieldRuins.size}`
          );
        }
      }

      assert.ok(
        observedPrefabTags.size >= 4,
        `${arch}: expected >= 4 distinct High Ground prefab types across 12 seeds, observed ${observedPrefabTags.size}: ${[...observedPrefabTags].join(", ")}`
      );
      assert.ok(
        observedOuterHeights.size >= 3,
        `${arch}: expected varied outer High Ground heights across 5.0"-6.5", observed ${[...observedOuterHeights].join(", ")}`
      );
    }
  });

  it("2. Earthwork +0.8\" Rim Sandbag Parapets (-1D Cover & Defended Obstacle, 0-Risky Crossing, Clear Ramps/Bridges) & Zero Floating 6\" DZ-Line Bumpers", () => {
    const obs32 = makeAuditDummyProfile("obs", "north", 32, 1.5);
    const tgt32 = makeAuditDummyProfile("tgt", "south", 32, 1.5);

    let totalRimParapetsChecked = 0;
    for (const arch of ["trench_lines", "no_mans_land", "decimated_ruins"] as const) {
      for (const seed of [7301, 7302, 7303, 7304]) {
        const gen = generateMap({
          board: { width: 36, height: 36 },
          archetype: arch,
          symmetry: seed % 2 === 0 ? "rotational_180" : "asymmetric",
          seed,
          ruleset: v1_0Ruleset,
        });
        assert.equal(gen.audit.passed, true, `${arch} seed=${seed}: ${gen.audit.failures.join("; ")}`);

        // Verify 0 floating horizontal sandbag bumper strips on y = 6" or y = 30" DZ boundary lines!
        for (const p of gen.terrain) {
          if (
            p.tags.includes("trench_parapet") ||
            p.tags.includes("earthwork_rim_parapet") ||
            p.tags.includes("layer_cake_child")
          ) {
            continue;
          }
          const isLinearSandbagWall =
            p.tags.includes("prefab_sandbag_barricade") ||
            p.tags.includes("prefab_ruined_stone_wall") ||
            p.tags.includes("prefab_high_curtain_wall") ||
            p.tags.includes("prefab_cover_crescent_sandbags");
          if (!isLinearSandbagWall) continue;
          const cy = polygonCentroid(p.points).y;
          assert.ok(
            Math.abs(cy - 6) > 1.25 && Math.abs(cy - 30) > 1.25,
            `${arch} seed=${seed}: floating DZ-line linear bumper "${p.label}" found at y=${cy.toFixed(2)}"`
          );
        }

        // Verify earthwork rim sandbag parapets on raised +2.0" earthworks
        const rimParapets = gen.terrain.filter((p) =>
          p.tags.includes("earthwork_rim_parapet")
        );
        const plateaus = gen.terrain.filter(
          (p) =>
            (p.tags.includes("earthwork_sector") || p.tags.includes("dz_earthwork")) &&
            p.partRole === "bank" &&
            p.floorZ >= 1.5
        );
        const rampsAndBridges = gen.terrain.filter(
          (p) =>
            p.tags.includes("ramp") ||
            p.tags.includes("slope") ||
            p.partRole === "ladder" ||
            p.tags.includes("bridge")
        );

        if (arch === "trench_lines") {
          assert.ok(
            rimParapets.length >= 1,
            `trench_lines seed=${seed} expected >= 1 segmented +0.8" earthwork rim parapet`
          );
        }

        for (const rp of rimParapets) {
          totalRimParapetsChecked += 1;
          // Find parent plateau
          const rc = polygonCentroid(rp.points);
          const parent = plateaus.find(
            (pl) => Math.abs(pl.floorZ - rp.floorZ) <= 0.05 && minPolygonGap(rp.points, pl.points) <= 0.02
          );
          assert.ok(parent, `Rim parapet "${rp.label}" must sit on a matching raised earthwork plateau`);
          assert.ok(
            Math.abs(rp.floorZ - parent.floorZ) <= 0.02,
            `Rim parapet floorZ (${rp.floorZ}) must equal plateauZ (${parent.floorZ})`
          );
          assert.ok(
            Math.abs(rp.blockingZ - (parent.floorZ + 0.8)) <= 0.02,
            `Rim parapet blockingZ (${rp.blockingZ}) must equal plateauZ + 0.8" (${parent.floorZ + 0.8})`
          );
          assert.ok(
            rp.undersideZ !== undefined && Math.abs(rp.undersideZ - parent.floorZ) <= 0.02,
            `Rim parapet undersideZ must equal plateauZ`
          );
          // Must never block any ramp, ladder, or plank bridge!
          for (const rb of rampsAndBridges) {
            const gap = minPolygonGap(rp.points, rb.points);
            assert.ok(
              gap >= 0.9,
              `Rim parapet "${rp.label}" blocked ramp/bridge "${rb.label}" (gap=${gap.toFixed(2)}")`
            );
          }
          void rc;
        }
      }
    }
    assert.ok(totalRimParapetsChecked >= 10, `Expected >= 10 earthwork rim parapets audited, got ${totalRimParapetsChecked}`);

    // 2B. Direct physics verification of a +0.8" parapet on a +2.0" earthwork:
    //     -1D Ranged Cover, -1D Melee Defended Obstacle, and 0-Risky Open terrain crossing!
    const plateau: TerrainPiece = {
      id: "test_plateau",
      label: 'Test Earthwork (+2.0")',
      presetId: "ruin",
      floorZ: 2.0,
      blockingZ: 2.0,
      tags: ["elevated", "cover", "blocking", "trench_wall", "raised_ground"],
      locked: false,
      points: [
        { x: 14, y: 12 },
        { x: 22, y: 12 },
        { x: 22, y: 18 },
        { x: 14, y: 18 },
      ],
      partRole: "bank",
    };
    const rimParapet: TerrainPiece = {
      id: "test_rim_parapet",
      label: 'Earthwork Sandbag Parapet (+0.8")',
      presetId: "low_wall",
      floorZ: 2.0,
      blockingZ: 2.8,
      undersideZ: 2.0,
      tags: ["elevated", "cover", "blocking", "non_standable", "earthwork_rim_parapet"],
      locked: false,
      points: [
        { x: 16.0, y: 17.35 },
        { x: 20.0, y: 17.35 },
        { x: 20.0, y: 17.9 },
        { x: 16.0, y: 17.9 },
      ],
      partRole: "cover",
    };

    const rangedCover = evaluateTargetCover25D({
      observerProfile: obs32,
      observerState: makeAuditDummyState(18, 25, 0, "north"),
      targetProfile: tgt32,
      targetState: makeAuditDummyState(18, 16.6, 2.0, "south"),
      terrain: [plateau, rimParapet],
      statusFlags: v1_0Ruleset.statusFlags,
      allowDugIn: true,
    });
    assert.equal(rangedCover.hasCover, true, "Model behind +0.8\" earthwork rim parapet must gain -1D Ranged Cover");

    const meleeDefended = evaluateTargetCover25D({
      observerProfile: obs32,
      observerState: makeAuditDummyState(18, 18.6, 2.0, "north"),
      targetProfile: tgt32,
      targetState: makeAuditDummyState(18, 16.6, 2.0, "south"),
      terrain: [plateau, rimParapet],
      statusFlags: v1_0Ruleset.statusFlags,
      allowDugIn: false,
    });
    assert.equal(
      meleeDefended.hasCover,
      true,
      "Model behind +0.8\" earthwork rim parapet must gain -1D Melee Defended Obstacle"
    );

    const openCross = evaluateMovePath3D({
      rawPoints: [
        { x: 18, y: 16.4 },
        { x: 18, y: 19.4 },
      ],
      startZ: 2.0,
      rot: 0,
      base: { kind: "round", mm: 32 },
      effHeight: 1.5,
      maxMove: 8,
      fly: false,
      autoSnapZ: true,
      clampToMove: true,
      terrain: [plateau, rimParapet],
      movementRules: v1_0Ruleset.movement,
      blockers: [],
      board: { width: 36, height: 36 },
    });
    assert.equal(
      openCross.climbEvents.length,
      0,
      "Crossing a +0.8\" (<=1.0\") earthwork rim parapet must cost 0 Risky Climb rolls"
    );
  });

  it("3. Populated 6\" DZs, allowDeploymentZoneTerrain Toggle, Walkability/Exit Guards, Auto-Deploy 20-Seed Verification & Midfield Density", () => {
    // 3A. Verify allowDeploymentZoneTerrain: false enforces 0 non-trench DZ terrain (Scenarios IV & X reserve)
    for (const arch of ["no_mans_land", "decimated_ruins"] as const) {
      const emptyDz = generateMap({
        board: { width: 36, height: 36 },
        archetype: arch,
        symmetry: "rotational_180",
        seed: 7401,
        allowDeploymentZoneTerrain: false,
        ruleset: v1_0Ruleset,
      });
      assert.equal(emptyDz.audit.passed, true, `emptyDz ${arch}: ${emptyDz.audit.failures.join("; ")}`);
      const nonTrenchInDz = emptyDz.terrain.filter((p) => {
        if (p.tags.includes("trench") || p.tags.includes("trench_parapet")) return false;
        return p.points.some((pt) => pt.y < 6 - 1e-2 || pt.y > 30 + 1e-2);
      });
      assert.equal(
        nonTrenchInDz.length,
        0,
        `allowDeploymentZoneTerrain=false on ${arch} must have 0 non-trench DZ terrain`
      );
    }

    // 3B. Verify populated 6" DZs across 20 seeds (all 3 archetypes) + clean autoDeployRemainingMatchUnits with 50mm/60mm bases!
    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];
    let totalPopulatedPieces = 0;
    let totalEmptyDzPieces = 0;

    for (let i = 0; i < 20; i++) {
      const arch = archetypes[i % 3];
      const sym: MatchSymmetryMode =
        i % 3 === 0 ? "rotational_180" : i % 3 === 1 ? "quasi_symmetric" : "asymmetric";
      const seed = 7500 + i * 13;

      const gen = generateMap({
        board: { width: 36, height: 36 },
        archetype: arch,
        symmetry: sym,
        seed,
        ruleset: v1_0Ruleset,
      });
      assert.equal(gen.audit.passed, true, `${arch} ${sym} seed=${seed}: ${gen.audit.failures.join("; ")}`);
      assert.equal(findNonBridgeDistinctPieceOverlaps(gen.terrain).length, 0);
      assert.equal(findAccidentalMicroCracks(gen.terrain, 0.25, 1.2).length, 0);
      assert.ok(gen.audit.saint60mmDistinctCrossingRoutes >= 2);
      const planks = validateAllPlankBridges(gen.terrain);
      assert.ok(planks.every((p) => p.result.valid));

      const dzPlay = auditDeploymentZonePlayability(gen.terrain, gen.board, 6);
      assert.ok(dzPlay.south.walkableRatio >= 0.6 && dzPlay.north.walkableRatio >= 0.6);
      assert.ok(dzPlay.south.rearEdgeClearRatio >= 0.5 && dzPlay.north.rearEdgeClearRatio >= 0.5);
      assert.ok(dzPlay.south.independentExitLanes >= 2 && dzPlay.north.independentExitLanes >= 2);

      if (arch === "no_mans_land" || arch === "decimated_ruins") {
        const southDzRuins = new Set(
          gen.terrain
            .filter(
              (p) =>
                p.tags.includes("dz_ruin") && polygonCentroid(p.points).y < 18
            )
            .map((p) => p.compoundId ?? p.id)
        );
        const northDzRuins = new Set(
          gen.terrain
            .filter(
              (p) =>
                p.tags.includes("dz_ruin") && polygonCentroid(p.points).y > 18
            )
            .map((p) => p.compoundId ?? p.id)
        );
        assert.ok(
          southDzRuins.size >= 1 && northDzRuins.size >= 1,
          `${arch} ${sym} seed=${seed} expected >= 1 DZ Ruined Building per DZ (South=${southDzRuins.size}, North=${northDzRuins.size})`
        );
      }

      if (i < 6 && arch !== "trench_lines") {
        totalPopulatedPieces += gen.terrain.length;
        const baseline = generateMap({
          board: { width: 36, height: 36 },
          archetype: arch,
          symmetry: sym,
          seed,
          allowDeploymentZoneTerrain: false,
          ruleset: v1_0Ruleset,
        });
        totalEmptyDzPieces += baseline.terrain.length;
      }

      // Clean autoDeployRemainingMatchUnits with 10-14 model starter warbands (incl. 50mm/60mm bases)
      const southPreset = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        STARTER_WARBAND_PRESETS_V1_1[i % STARTER_WARBAND_PRESETS_V1_1.length].id,
        "south",
        { deterministicIds: true }
      );
      const northPreset = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        STARTER_WARBAND_PRESETS_V1_1[(i + 1) % STARTER_WARBAND_PRESETS_V1_1.length].id,
        "north",
        { deterministicIds: true }
      );
      const store = new EngineStore(v1_0Ruleset);
      const desc = getScenarioDescriptor("claim_no_mans_land");
      store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, v1_0Ruleset, desc, {
          board: gen.board,
          matchConfig: {
            scenarioId: desc.id,
            scenarioName: desc.name,
            seed: gen.seed,
            archetype: gen.archetype,
            symmetry: gen.symmetry,
            controllers: { south: "human", north: "ai" },
          },
          terrain: gen.terrain,
          deploymentZones: gen.deploymentZones,
          scenarioMarkers: gen.scenarioMarkers,
          southRoster: southPreset,
          northRoster: northPreset,
          startInTerrainReview: false,
        });
        resolveDzChoiceAndStartDeployment(draft, v1_0Ruleset, desc);
      });
      const depRes = autoDeployRemainingMatchUnits(store, { advanceToActivation: false });
      assert.equal(
        depRes.ok,
        true,
        `autoDeployRemainingMatchUnits failed on ${arch} ${sym} seed=${seed}: ${depRes.reason ?? ""}`
      );
      assert.equal(depRes.undeployedActiveCount, 0);

      // Verify 0 unit-to-unit base overlaps
      const finalState = store.getState();
      const allProfiles = [
        ...finalState.rosters.south.profiles,
        ...finalState.rosters.north.profiles,
      ];
      for (let a = 0; a < allProfiles.length; a++) {
        const pA = allProfiles[a];
        const sA = finalState.units[pA.id];
        assert.ok(sA, `Missing deployed state for ${pA.code}`);
        for (let b = a + 1; b < allProfiles.length; b++) {
          const pB = allProfiles[b];
          const sB = finalState.units[pB.id];
          if (Math.abs(sA.z - sB.z) >= 2.0) continue;
          assert.equal(
            areBasesOverlapping2D(
              { center: { x: sA.x, y: sA.y }, rot: sA.rot, base: pA.base },
              { center: { x: sB.x, y: sB.y }, rot: sB.rot, base: pB.base },
              -0.02
            ),
            false,
            `Seed ${seed}: overlapping deployed units ${pA.code} and ${pB.code}`
          );
        }
      }
    }

    assert.ok(
      totalPopulatedPieces > totalEmptyDzPieces,
      `Populated DZs must add richer terrain coverage (${totalPopulatedPieces} vs ${totalEmptyDzPieces})`
    );
  });

  it("4. Centerpiece & 5-Topology Trench De-Cloning (incl. Fields of Glory Raider Sections) + Clean Title Case Display Tags", () => {
    const seenCenterpieceShapes = new Set<string>();
    const seenTrenchToposTrenchLines = new Set<string>();
    const seenTrenchToposNml = new Set<string>();
    const rawSnakeLeakRe = /_[a-z]/;

    for (let i = 0; i < 15; i++) {
      const seed = 7600 + i;
      const sym: MatchSymmetryMode =
        i % 3 === 0 ? "rotational_180" : i % 3 === 1 ? "quasi_symmetric" : "asymmetric";

      const nml = generateMap({
        board: { width: 36, height: 36 },
        archetype: "no_mans_land",
        symmetry: sym,
        seed,
        ruleset: v1_0Ruleset,
      });
      assert.equal(nml.audit.passed, true, `nml seed=${seed}: ${nml.audit.failures.join("; ")}`);

      const obj3Parts = nml.terrain.filter((p) => p.objectiveId === "obj_3");
      const obj3Sig = `${obj3Parts.length}:${obj3Parts
        .map((p) => p.partRole ?? "")
        .sort()
        .join(",")}:${Math.round(polygonCentroid(obj3Parts[0].points).x * 2)}`;
      seenCenterpieceShapes.add(obj3Sig);

      for (const p of nml.terrain) {
        const topoTag = p.tags.find((t) => t.startsWith("trench_topo_"));
        if (topoTag) seenTrenchToposNml.add(topoTag);

        // Zero raw internal snake_case procedural tags leaked via formatTerrainTagsForDisplay!
        const disp = formatTerrainTagsForDisplay(p.tags, { includeInternal: false });
        for (const label of disp) {
          assert.equal(
            rawSnakeLeakRe.test(label),
            false,
            `Leaked raw snake_case display tag "${label}" on "${p.label}" (raw tags: ${p.tags.join(", ")})`
          );
        }
      }

      const tl = generateMap({
        board: { width: 36, height: 36 },
        archetype: "trench_lines",
        symmetry: sym,
        seed,
        scenarioLayout: i % 5 === 0 ? "fields_of_glory" : "claim_no_mans_land",
        ruleset: v1_0Ruleset,
      });
      assert.equal(tl.audit.passed, true, `trench_lines seed=${seed}: ${tl.audit.failures.join("; ")}`);

      const trenches = tl.terrain.filter((p) => p.tags.includes("trench"));
      const minX = Math.min(...trenches.flatMap((t) => t.points.map((pt) => pt.x)));
      const maxX = Math.max(...trenches.flatMap((t) => t.points.map((pt) => pt.x)));
      assert.equal(minX, 0, "trench_lines must connect to West edge");
      assert.equal(maxX, 36, "trench_lines must connect to East edge");
      for (const t of trenches) {
        const topoTag = t.tags.find((tag) => tag.startsWith("trench_topo_"));
        if (topoTag) seenTrenchToposTrenchLines.add(topoTag);
      }

      if (i % 5 === 0) {
        const raiderSecs = listTrenchRaiderEligibleSections(tl.terrain, 6, 36);
        assert.ok(raiderSecs.some((s) => s.band === "south_band" && s.lengthInches >= 6.0));
        assert.ok(raiderSecs.some((s) => s.band === "north_band" && s.lengthInches >= 6.0));
      }
    }

    assert.ok(
      seenCenterpieceShapes.size >= 5,
      `Expected >= 5 distinct centerpiece signatures across 15 seeds, saw ${seenCenterpieceShapes.size}`
    );
    assert.ok(
      seenTrenchToposTrenchLines.size >= 4,
      `Expected >= 4 distinct trench_lines topologies across 15 seeds, saw ${[...seenTrenchToposTrenchLines].join(", ")}`
    );
    assert.ok(
      seenTrenchToposNml.size >= 4,
      `Expected >= 4 distinct standalone NML trench topologies across 15 seeds, saw ${[...seenTrenchToposNml].join(", ")}`
    );

    // Micro-Guardrail #4: `ruined_building` formats cleanly as `"Ruined Building"` while true procedural tags stay scrubbed
    assert.equal(isInternalProceduralTerrainTag("ruined_building"), false);
    assert.equal(isInternalProceduralTerrainTag("dz_terrain"), true);
    assert.equal(isInternalProceduralTerrainTag("dz_ruin"), true);
    assert.equal(isInternalProceduralTerrainTag("trench_topo_shattered_cross"), true);
    assert.equal(isInternalProceduralTerrainTag("layer_cake_child"), true);
    const cleaned = formatTerrainTagsForDisplay([
      "ruined_building",
      "cathedral_masonry",
      "earthwork_rim_parapet",
      "dz_terrain",
      "dz_ruin",
      "trench_topo_shattered_cross",
      "layer_cake_child",
      "prefab_high_ground_belltower_ruin_7_5",
    ]);
    assert.deepEqual(cleaned, [
      "Ruined Building",
      "Cathedral Masonry",
      "Sandbag Parapet",
    ]);
  });
});
