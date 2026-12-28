import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { formatTerrainTagsForDisplay } from "../src/engine/canvas/canvasTypes";
import {
  getTerrainVisualStyle,
  isHighGroundTerracePiece,
} from "../src/engine/canvas/drawTerrain";
import {
  distance2D,
  evaluateMovePath3D,
  evaluateTargetCover25D,
  isBaseOnOrInUnifiedTerrain,
  localToWorld,
  pointInPolygon,
  polygonCentroid,
  roundCoord,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type {
  BattlefieldArchetypeId,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
  TerrainPrefabDef,
} from "../src/engine/types";
import {
  auditDeploymentZonePlayability,
  buildCompactDzRuinPieces,
  collectObjectiveGroups,
  computePointsBBox,
  countDzRampedEarthworksBySide,
  EARTHWORK_BASTION_HIGH_GROUND_IDS,
  findNonBridgeDistinctPieceOverlaps,
  generateMap,
  HIGH_GROUND_CENTRAL_PREFAB_IDS,
  HIGH_GROUND_OUTER_PREFAB_POOL,
  HIGH_GROUND_RUIN_BUILDING_PREFABS,
  isEarthworkBastionHighGroundPrefabId,
  makeAuditDummyProfile,
  makeAuditDummyState,
  minPolygonGap,
  mirrorLocalPolygonX,
  polygonSignedArea,
  polygonsInteriorOverlap,
  TERRAIN_PREFABS_V1_1,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";

const IS_CI = Boolean(process.env.CI);

function instantiatePrefabAt(
  prefab: TerrainPrefabDef,
  center: Point2D,
  rotDeg = 0,
  objectiveId?: string
): TerrainPiece[] {
  const compoundId =
    prefab.isCompound || prefab.parts.length > 1
      ? `cmp_m7b3_${prefab.id}`
      : undefined;
  return prefab.parts.map((part, idx) => ({
    id: `m7b3_${prefab.id}_${idx + 1}`,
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

function extractPrefabIdFromGroup(parts: readonly TerrainPiece[]): string | null {
  for (const p of parts) {
    const tag = p.tags.find((t) => t.startsWith("prefab_"));
    if (tag) return tag.slice("prefab_".length);
  }
  return null;
}

function collectFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full));
    } else if (entry.isFile() && full.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("Milestone M7B.3 — De-Ziggurat High Ground Ruined Buildings, Earthwork Cap, NML Ruins & DZ Earthwork Cap", () => {
  it("1. 4 Perimeter-Walled Multi-Story High Ground Ruined Buildings: z=0 Floor, >=3.0\" Breaches, Zero Window Keyholes, 0-Risky Open Ascent & Standable FloorZ", () => {
    const prefabs = v1_0Ruleset.terrainPrefabs ?? [];
    assert.equal(TERRAIN_PREFABS_V1_1.length, 50, "Expected 50 modular prefabs after adding 4 High Ground Ruined Buildings");
    assert.equal(prefabs.length, 50);

    // Preserve all backward-compatible High Ground prefab IDs
    const byId = new Map(prefabs.map((p) => [p.id, p]));
    for (const preservedId of [
      "high_ground_belltower_ruin_7_5",
      "high_ground_citadel_spire_7_5",
      "high_ground_fortified_butte_5",
      "high_ground_watchtower_6",
      "high_ground_octagonal_bastion_5_5",
      "high_ground_scaffolded_ruin_6",
      "high_ground_rocky_crag_5",
      "high_ground_rocky_crag_6_5",
    ]) {
      assert.ok(byId.has(preservedId), `Preserved prefab "${preservedId}" must remain registered`);
    }

    const newBuildingSpecs: Array<{
      id: string;
      peakZ: number;
      loftCount: number;
      ascentWaypoints: Point2D[];
      loftTestCenters: Array<{ pt: Point2D; z: number }>;
    }> = [
      {
        id: "high_ground_gothic_nave_ruin_7_5",
        peakZ: 7.5,
        loftCount: 3,
        ascentWaypoints: [
          { x: 19.0, y: 19.0 },
          { x: 18.85, y: 17.85 },
          { x: 19.5, y: 16.2 },
          { x: 18.65, y: 16.1 },
          { x: 16.2, y: 16.2 },
          { x: 15.8, y: 17.25 },
          { x: 16.1, y: 19.5 },
        ],
        loftTestCenters: [
          { pt: { x: 19.5, y: 16.0 }, z: 2.5 },
          { pt: { x: 16.3, y: 16.1 }, z: 5.0 },
          { pt: { x: 16.1, y: 19.6 }, z: 7.5 },
        ],
      },
      {
        id: "high_ground_corner_tenement_5",
        peakZ: 5.0,
        loftCount: 2,
        ascentWaypoints: [
          { x: 19.3, y: 16.3 },
          { x: 19.35, y: 17.35 },
          { x: 19.3, y: 19.2 },
          { x: 18.4, y: 19.3 },
          { x: 16.7, y: 19.2 },
        ],
        loftTestCenters: [
          { pt: { x: 19.2, y: 19.1 }, z: 2.5 },
          { pt: { x: 16.7, y: 19.2 }, z: 5.0 },
        ],
      },
      {
        id: "high_ground_cloister_hall_6",
        peakZ: 6.0,
        loftCount: 2,
        ascentWaypoints: [
          { x: 16.6, y: 16.75 },
          { x: 17.6, y: 16.75 },
          { x: 19.3, y: 16.75 },
          { x: 19.3, y: 19.5 },
          { x: 18.4, y: 19.5 },
          { x: 16.7, y: 19.3 },
        ],
        loftTestCenters: [
          { pt: { x: 19.3, y: 16.8 }, z: 3.0 },
          { pt: { x: 16.7, y: 19.3 }, z: 6.0 },
        ],
      },
      {
        id: "high_ground_administratum_wing_6_5",
        peakZ: 6.5,
        loftCount: 3,
        ascentWaypoints: [
          { x: 16.6, y: 16.6 },
          { x: 17.7, y: 16.6 },
          { x: 19.3, y: 16.6 },
          { x: 19.45, y: 17.6 },
          { x: 19.3, y: 19.3 },
          { x: 18.5, y: 19.35 },
          { x: 16.7, y: 19.4 },
        ],
        loftTestCenters: [
          { pt: { x: 19.2, y: 16.7 }, z: 2.5 },
          { pt: { x: 19.2, y: 19.2 }, z: 4.5 },
          { pt: { x: 16.7, y: 19.4 }, z: 6.5 },
        ],
      },
    ];

    assert.equal(HIGH_GROUND_RUIN_BUILDING_PREFABS.length, 4);
    assert.ok(
      HIGH_GROUND_CENTRAL_PREFAB_IDS.includes("high_ground_gothic_nave_ruin_7_5")
    );
    assert.ok(
      HIGH_GROUND_OUTER_PREFAB_POOL.some(
        (e) => e.id === "high_ground_corner_tenement_5" && e.kind === "architectural"
      )
    );
    assert.ok(
      HIGH_GROUND_OUTER_PREFAB_POOL.some(
        (e) => e.id === "high_ground_cloister_hall_6" && e.kind === "architectural"
      )
    );
    assert.ok(
      HIGH_GROUND_OUTER_PREFAB_POOL.some(
        (e) =>
          e.id === "high_ground_administratum_wing_6_5" && e.kind === "architectural"
      )
    );

    const purpleFillRe = /rgba\(\s*88\s*,\s*76\s*,\s*108/i;
    const rawSnakeLeakRe = /_[a-z]/;
    const obs32 = makeAuditDummyProfile("obs", "north", 32, 1.5);
    const tgt32 = makeAuditDummyProfile("tgt", "south", 32, 1.5);

    for (const spec of newBuildingSpecs) {
      const def = byId.get(spec.id);
      assert.ok(def, `Missing new High Ground Ruined Building prefab "${spec.id}"`);
      assert.equal(def.category, "ruined_buildings");

      const pieces = instantiatePrefabAt(def, { x: 18, y: 18 }, 0, "obj_test");
      const allPts = pieces.flatMap((p) => p.points);
      const bb = computePointsBBox(allPts);
      const diagSpan = Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
      assert.ok(
        diagSpan <= 11.5 + 1e-3,
        `${spec.id} max diagonal span ${diagSpan.toFixed(2)}" exceeds 11.5"`
      );

      // 1A. z=0 interior OPEN footprint covering center (18, 18) with 0 impassable overlap at center
      const footprint = pieces.find((p) => p.partRole === "footprint");
      assert.ok(footprint && footprint.floorZ === 0, `${spec.id} must have a z=0 ground footprint`);
      assert.ok(
        pointInPolygon({ x: 18, y: 18 }, footprint.points),
        `${spec.id} z=0 footprint must cover building center`
      );
      assert.equal(
        pieces.some(
          (p) => p.tags.includes("impassable") && pointInPolygon({ x: 18, y: 18 }, p.points)
        ),
        false,
        `${spec.id} center must not be buried in an impassable wall`
      );

      // 1B. z=0 anchored outer masonry walls (0.6"-0.8" thickness)
      const walls = pieces.filter((p) => p.partRole === "wall");
      assert.ok(walls.length >= 4, `${spec.id} must have perimeter masonry walls`);
      for (const w of walls) {
        assert.equal(w.floorZ, 0, `${spec.id} wall "${w.label}" must anchor at z=0`);
        assert.ok(w.blockingZ >= 5.0, `${spec.id} wall "${w.label}" must block LoS >= 5.0"`);
        const wbb = computePointsBBox(w.points);
        const thickness = Math.min(wbb.maxX - wbb.minX, wbb.maxY - wbb.minY);
        assert.ok(
          thickness >= 0.55 && thickness <= 0.85,
          `${spec.id} wall "${w.label}" thickness ${thickness.toFixed(2)}" outside 0.6"-0.8"`
        );
      }

      // 1C. >= 3.0" ground-level breaches (60mm-base passable)
      const breaches = pieces.filter((p) => p.partRole === "breach");
      assert.ok(breaches.length >= 2, `${spec.id} must have >= 2 ground-level breaches`);
      for (const br of breaches) {
        const bbb = computePointsBBox(br.points);
        const span = Math.max(bbb.maxX - bbb.minX, bbb.maxY - bbb.minY);
        assert.ok(
          span >= 3.0 - 1e-3,
          `${spec.id} breach "${br.label}" width ${span.toFixed(2)}" < 3.0"`
        );
      }

      // 1D. Zero 0°/90° straight-through window sightline keyholes
      const windows = pieces.filter((p) => p.partRole === "window");
      assert.ok(windows.length >= 2, `${spec.id} must have staggered window apertures`);
      for (let i = 0; i < windows.length; i++) {
        const bi = computePointsBBox(windows[i].points);
        const iIsHorizontalWall = bi.maxX - bi.minX > bi.maxY - bi.minY;
        for (let j = i + 1; j < windows.length; j++) {
          const bj = computePointsBBox(windows[j].points);
          const jIsHorizontalWall = bj.maxX - bj.minX > bj.maxY - bj.minY;
          if (iIsHorizontalWall && jIsHorizontalWall) {
            const xOverlap = Math.min(bi.maxX, bj.maxX) - Math.max(bi.minX, bj.minX);
            assert.ok(
              xOverlap <= 0.01,
              `${spec.id} straight-through 90° window keyhole between "${windows[i].label}" and "${windows[j].label}"`
            );
          } else if (!iIsHorizontalWall && !jIsHorizontalWall) {
            const yOverlap = Math.min(bi.maxY, bj.maxY) - Math.max(bi.minY, bj.minY);
            assert.ok(
              yOverlap <= 0.01,
              `${spec.id} straight-through 0° window keyhole between "${windows[i].label}" and "${windows[j].label}"`
            );
          }
        }
      }

      // 1E. Non-overlapping XY upper lofts with undersideZ >= 2.25", >= 2.4" deep, supporting 40mm bases, +0.75" parapets
      const floors = pieces.filter((p) => p.partRole === "floor");
      assert.equal(floors.length, spec.loftCount);
      assert.equal(
        pieces.filter((p) => isHighGroundTerracePiece(p)).length,
        spec.loftCount
      );
      for (let i = 0; i < floors.length; i++) {
        const fi = floors[i];
        assert.ok(
          fi.undersideZ !== undefined && fi.undersideZ >= 2.25 - 1e-3,
          `${spec.id} loft "${fi.label}" must have undersideZ >= 2.25" over z=0`
        );
        const fbb = computePointsBBox(fi.points);
        assert.ok(
          fbb.maxX - fbb.minX >= 2.4 - 1e-3 && fbb.maxY - fbb.minY >= 2.4 - 1e-3,
          `${spec.id} loft "${fi.label}" must be >= 2.4" deep`
        );
        for (let j = i + 1; j < floors.length; j++) {
          assert.equal(
            polygonsInteriorOverlap(fi.points, floors[j].points),
            false,
            `${spec.id} lofts "${fi.label}" and "${floors[j].label}" must be non-overlapping in XY`
          );
        }
      }
      for (const tc of spec.loftTestCenters) {
        assert.equal(
          isBaseOnOrInUnifiedTerrain(
            { center: tc.pt, rot: 0, base: { kind: "round", mm: 40 } },
            tc.z,
            floors[0].id,
            pieces,
            0.5
          ),
          true,
          `${spec.id} must support 40mm base (>50%) on loft z=${tc.z}"`
        );
      }
      const parapets = pieces.filter((p) => p.partRole === "cover");
      assert.ok(parapets.length >= 2, `${spec.id} must have segmented +0.75" loft parapets`);
      for (const par of parapets) {
        assert.ok(
          Math.abs(par.blockingZ - (par.floorZ + 0.75)) <= 0.02,
          `${spec.id} parapet "${par.label}" must be +0.75" above loft floor`
        );
        assert.ok(par.tags.includes("non_standable"));
      }

      // 1F. 0 purple fills & 0 raw snake_case display tag leaks
      for (const p of pieces) {
        assert.doesNotMatch(getTerrainVisualStyle(p).fill, purpleFillRe);
        for (const label of formatTerrainTagsForDisplay(p.tags, { includeInternal: false })) {
          assert.equal(rawSnakeLeakRe.test(label), false, `Leaked raw tag "${label}" on ${spec.id}`);
        }
      }

      // 1G. 0-Risky Open-terrain ascent from z=0 interior all the way to peakZ via evaluateMovePath3D
      const moveRes = evaluateMovePath3D({
        rawPoints: spec.ascentWaypoints,
        startZ: 0,
        rot: 0,
        base: { kind: "round", mm: 32 },
        effHeight: 1.5,
        maxMove: 36,
        fly: false,
        autoSnapZ: true,
        clampToMove: true,
        terrain: pieces,
        movementRules: v1_0Ruleset.movement,
        blockers: [],
        board: { width: 36, height: 36 },
      });
      assert.equal(
        moveRes.climbEvents.length,
        0,
        `${spec.id} must ascend z=0" -> +${spec.peakZ}" with 0 Risky Climbs (got ${moveRes.climbEvents.length})`
      );
      assert.equal(
        moveRes.landingZ,
        spec.peakZ,
        `${spec.id} expected peak landingZ=${spec.peakZ}", got ${moveRes.landingZ}"`
      );

      // 1H. Standable floorZ maxTopZ comparator in collectObjectiveGroups (ignoring +0.75" parapets & solid walls)
      const store = new EngineStore(v1_0Ruleset);
      store.applyMatchStateMutation((draft) => {
        draft.terrain = pieces;
        draft.scenarioMarkers = [
          { id: "obj_test", label: "Test Obj", kind: "objective", x: 18, y: 18, z: 0, controlledBy: "neutral" },
        ];
      });
      const groups = collectObjectiveGroups(store.getState());
      assert.equal(groups.length, 1);
      assert.equal(
        groups[0].maxTopZ,
        spec.peakZ,
        `${spec.id} standable maxTopZ must equal ${spec.peakZ}" (not spoofed by walls/parapets)`
      );
    }

    // 1I. Verify +0.75" loft parapet provides -1D Ranged Cover & Melee Defended Obstacle (Castle Raider)
    const navePieces = instantiatePrefabAt(
      byId.get("high_ground_gothic_nave_ruin_7_5")!,
      { x: 18, y: 18 },
      0,
      "obj_3"
    );
    const loftDefended = evaluateTargetCover25D({
      observerProfile: obs32,
      observerState: makeAuditDummyState(18.1, 19.8, 7.5, "north"),
      targetProfile: tgt32,
      targetState: makeAuditDummyState(16.5, 19.8, 7.5, "south"),
      terrain: navePieces,
      statusFlags: v1_0Ruleset.statusFlags,
      allowDugIn: false,
    });
    assert.equal(
      loftDefended.hasCover,
      true,
      "Defender behind +0.75\" belfry parapet on Gothic Nave Ruin must receive Defended Obstacle"
    );
  });

  it("2. Earthwork Bastion High Ground Cap (<= 1 on no_mans_land, 0 on decimated_ruins) & Tallest-Center Standable FloorZ across 36\"×36\" and 48\"×48\"", () => {
    assert.ok(EARTHWORK_BASTION_HIGH_GROUND_IDS.includes("high_ground_citadel_spire_7_5"));
    assert.ok(EARTHWORK_BASTION_HIGH_GROUND_IDS.includes("high_ground_fortified_butte_5"));
    assert.ok(EARTHWORK_BASTION_HIGH_GROUND_IDS.includes("high_ground_watchtower_6"));
    assert.ok(EARTHWORK_BASTION_HIGH_GROUND_IDS.includes("high_ground_octagonal_bastion_5_5"));
    assert.equal(isEarthworkBastionHighGroundPrefabId("high_ground_octagonal_bastion_6"), true);
    assert.equal(isEarthworkBastionHighGroundPrefabId("high_ground_gothic_nave_ruin_7_5"), false);

    const configs: Array<{
      board: { width: number; height: number };
      archetype: "no_mans_land" | "decimated_ruins";
      symmetry: MatchSymmetryMode;
      seed: number;
    }> = [];
    for (const board of [
      { width: 36, height: 36 },
      { width: 48, height: 48 },
    ]) {
      for (const archetype of ["no_mans_land", "decimated_ruins"] as const) {
        for (let i = 0; i < 6; i++) {
          const symmetry: MatchSymmetryMode =
            i % 3 === 0 ? "rotational_180" : i % 3 === 1 ? "quasi_symmetric" : "asymmetric";
          configs.push({
            board,
            archetype,
            symmetry,
            seed: 8300 + board.width * 10 + (archetype === "decimated_ruins" ? 500 : 0) + i * 19,
          });
        }
      }
    }

    const seenNewArchPrefabs = new Set<string>();
    const startMs = performance.now();

    for (const cfg of configs) {
      const gen = generateMap({
        board: cfg.board,
        archetype: cfg.archetype,
        symmetry: cfg.symmetry,
        scenarioLayout: "the_high_ground",
        seed: cfg.seed,
        ruleset: v1_0Ruleset,
      });
      assert.equal(
        gen.audit.passed,
        true,
        `the_high_ground ${cfg.board.width}x${cfg.board.height} ${cfg.archetype} ${cfg.symmetry} seed=${cfg.seed} failed: ${gen.audit.failures.join("; ")}`
      );

      const objMap = new Map<string, TerrainPiece[]>();
      for (const p of gen.terrain) {
        if (!p.objectiveId) continue;
        const arr = objMap.get(p.objectiveId) ?? [];
        arr.push(p);
        objMap.set(p.objectiveId, arr);
      }
      assert.equal(objMap.size, 5);

      let earthworkBastionObjs = 0;
      let rockyCragObjs = 0;
      const standableMaxZ = (parts: readonly TerrainPiece[]) =>
        Math.max(
          ...parts
            .filter(
              (p) =>
                !p.tags.includes("impassable") &&
                !p.tags.includes("non_standable") &&
                p.partRole !== "wall" &&
                p.partRole !== "cover" &&
                p.partRole !== "window" &&
                p.partRole !== "doorway"
            )
            .map((p) => p.floorZ)
        );

      const centerPeak = standableMaxZ(objMap.get("obj_3")!);
      assert.equal(centerPeak, 7.5, `Center obj_3 must be 7.5" standable floorZ`);

      for (const [oid, parts] of objMap.entries()) {
        const pid = extractPrefabIdFromGroup(parts);
        assert.ok(pid, `Objective ${oid} missing prefab tag`);
        if (
          HIGH_GROUND_RUIN_BUILDING_PREFABS.some((def) => def.id === pid)
        ) {
          seenNewArchPrefabs.add(pid);
        }
        if (isEarthworkBastionHighGroundPrefabId(pid)) {
          earthworkBastionObjs += 1;
          if (cfg.symmetry === "rotational_180") {
            assert.equal(
              oid,
              "obj_3",
              `Under rotational_180, Earthwork Bastion "${pid}" may only appear at center (found on ${oid})`
            );
          }
        }
        if (pid.includes("rocky_crag")) {
          rockyCragObjs += 1;
        }
        const pk = standableMaxZ(parts);
        assert.ok(pk >= 5.0, `Objective ${oid} standable floorZ ${pk}" < 5.0"`);
        if (oid !== "obj_3") {
          assert.ok(
            centerPeak > pk + 0.05,
            `Center (${centerPeak}") must strictly exceed outer ${oid} (${pk}")`
          );
        }
      }

      if (cfg.archetype === "decimated_ruins") {
        assert.equal(
          earthworkBastionObjs,
          0,
          `decimated_ruins seed=${cfg.seed} must have 0 Earthwork Bastion High Ground pieces (got ${earthworkBastionObjs})`
        );
        assert.equal(
          rockyCragObjs,
          0,
          `decimated_ruins seed=${cfg.seed} must have 0 rocky_crag High Ground pieces (got ${rockyCragObjs})`
        );
      } else {
        assert.ok(
          earthworkBastionObjs <= 1,
          `no_mans_land seed=${cfg.seed} must cap Earthwork Bastion High Ground pieces to <= 1 (got ${earthworkBastionObjs})`
        );
      }

      // >= 3.0" inter-Objective clearance
      const gList = [...objMap.values()];
      for (let a = 0; a < gList.length; a++) {
        for (let b = a + 1; b < gList.length; b++) {
          const gap = measureGroupGap(gList[a], gList[b]);
          assert.ok(
            gap >= 3.0 - 1e-2,
            `seed=${cfg.seed}: High Ground gap ${gap.toFixed(2)}" < 3.0"`
          );
        }
      }
    }

    assert.ok(
      seenNewArchPrefabs.size >= 4,
      `Expected all 4 new perimeter-walled High Ground Ruined Buildings to spawn across seeds, observed: ${[...seenNewArchPrefabs].join(", ")}`
    );

    const avgMs = (performance.now() - startMs) / configs.length;
    const budgetMs = IS_CI ? 950 : 650;
    assert.ok(
      avgMs <= budgetMs,
      `High Ground mapgen avg ${avgMs.toFixed(1)}ms exceeded budget ${budgetMs}ms`
    );
  });

  it("3. 2-3 Regular 1-2 Story Non-Objective Ruined Buildings in No Man's Land (the_high_ground + no_mans_land) with >= 1.0\" Trench Clearance & Exact 180° Pairing", () => {
    const cases: Array<{
      board: { width: number; height: number };
      symmetry: MatchSymmetryMode;
      seed: number;
    }> = [
      { board: { width: 36, height: 36 }, symmetry: "rotational_180", seed: 8401 },
      { board: { width: 36, height: 36 }, symmetry: "rotational_180", seed: 8402 },
      { board: { width: 36, height: 36 }, symmetry: "quasi_symmetric", seed: 8403 },
      { board: { width: 36, height: 36 }, symmetry: "quasi_symmetric", seed: 8404 },
      { board: { width: 36, height: 36 }, symmetry: "asymmetric", seed: 8405 },
      { board: { width: 36, height: 36 }, symmetry: "asymmetric", seed: 8406 },
      { board: { width: 48, height: 48 }, symmetry: "rotational_180", seed: 8411 },
      { board: { width: 48, height: 48 }, symmetry: "quasi_symmetric", seed: 8412 },
      { board: { width: 48, height: 48 }, symmetry: "asymmetric", seed: 8413 },
    ];

    for (const c of cases) {
      const gen = generateMap({
        board: c.board,
        archetype: "no_mans_land",
        symmetry: c.symmetry,
        scenarioLayout: "the_high_ground",
        seed: c.seed,
        ruleset: v1_0Ruleset,
      });
      assert.equal(
        gen.audit.passed,
        true,
        `the_high_ground no_mans_land ${c.board.width}x${c.board.height} ${c.symmetry} seed=${c.seed}: ${gen.audit.failures.join("; ")}`
      );
      assert.equal(findNonBridgeDistinctPieceOverlaps(gen.terrain).length, 0);

      // Group non-Objective NML regular 1-2 story Ruined Buildings
      const groups = new Map<string, TerrainPiece[]>();
      for (const p of gen.terrain) {
        if (
          p.objectiveId ||
          p.tags.includes("dz_terrain") ||
          p.tags.includes("dz_ruin") ||
          p.tags.includes("high_ground")
        ) {
          continue;
        }
        if (!p.tags.includes("ruined_building")) continue;
        const key = p.compoundId ?? p.id;
        const arr = groups.get(key) ?? [];
        arr.push(p);
        groups.set(key, arr);
      }

      const nmlBuildings: Array<{ id: string; parts: TerrainPiece[]; centroid: Point2D }> = [];
      for (const [id, parts] of groups.entries()) {
        const bb = computePointsBBox(parts.flatMap((p) => p.points));
        const cy = (bb.minY + bb.maxY) * 0.5;
        if (cy >= 6.0 && cy <= c.board.height - 6.0) {
          nmlBuildings.push({
            id,
            parts,
            centroid: { x: (bb.minX + bb.maxX) * 0.5, y: cy },
          });
        }
      }

      assert.ok(
        nmlBuildings.length >= 2,
        `${c.board.width}x${c.board.height} ${c.symmetry} seed=${c.seed}: expected >= 2 non-Objective NML Ruined Buildings, got ${nmlBuildings.length}`
      );
      if (c.board.width === 36 && c.symmetry === "rotational_180") {
        assert.equal(
          nmlBuildings.length,
          2,
          `36x36 rotational_180 seed=${c.seed}: expected exact 1 mirrored pair (2 NML Ruined Buildings), got ${nmlBuildings.length}`
        );
      }

      const objPieces = gen.terrain.filter((p) => Boolean(p.objectiveId));
      const sunkenTrenches = gen.terrain.filter(
        (p) => p.tags.includes("trench") && p.floorZ < -0.5
      );
      const waterPieces = gen.terrain.filter((p) => p.tags.includes("watercourse"));
      const smokePieces = gen.terrain.filter((p) => p.tags.includes("smoke"));

      for (const bldg of nmlBuildings) {
        const allPts = bldg.parts.flatMap((p) => p.points);
        const bb = computePointsBBox(allPts);
        // Strictly inside NML & >= 2.6" from map edges
        assert.ok(
          bb.minX >= 2.6 - 0.02 && bb.maxX <= c.board.width - 2.6 + 0.02,
          `NML ruin "${bldg.id}" violated >= 2.6" X map-edge lane`
        );
        assert.ok(
          bb.minY >= 6.0 && bb.maxY <= c.board.height - 6.0,
          `NML ruin "${bldg.id}" encroached into DZ`
        );
        // Must be a genuine 1-2 story Ruined Building (z=0 ground + elevated +2.5"..+3.0" loft)
        assert.ok(
          bldg.parts.some((p) => p.partRole === "footprint" && p.floorZ === 0),
          `NML ruin "${bldg.id}" missing z=0 ground footprint`
        );
        assert.ok(
          bldg.parts.some((p) => p.partRole === "floor" && p.floorZ >= 2.5 && p.floorZ <= 3.5),
          `NML ruin "${bldg.id}" missing 1st-story +2.5"-3.0" loft`
        );
        // >= 2.6" clearance from all 5 Objectives
        const objGap = measureGroupGap(bldg.parts, objPieces);
        assert.ok(
          objGap >= 2.6 - 0.03,
          `seed=${c.seed}: NML ruin "${bldg.id}" gap to Objectives ${objGap.toFixed(2)}" < 2.6"`
        );
        // >= 1.0" clearance from all -2.0" sunken trenches
        if (sunkenTrenches.length > 0) {
          const trenchGap = measureGroupGap(bldg.parts, sunkenTrenches);
          assert.ok(
            trenchGap >= 1.0 - 0.03,
            `seed=${c.seed}: NML ruin "${bldg.id}" gap to -2.0" trench ${trenchGap.toFixed(2)}" < 1.0"`
          );
        }
        // 0 overlap with watercourses or smoke
        for (const wp of [...waterPieces, ...smokePieces]) {
          for (const bp of bldg.parts) {
            assert.equal(
              polygonsInteriorOverlap(bp.points, wp.points),
              false,
              `seed=${c.seed}: NML ruin "${bldg.id}" overlapped "${wp.label}"`
            );
          }
        }
      }

      // Exact 180° pairing under rotational_180
      if (c.symmetry === "rotational_180") {
        assert.equal(nmlBuildings.length % 2, 0);
        for (const b of nmlBuildings) {
          const mirrorTarget = {
            x: c.board.width - b.centroid.x,
            y: c.board.height - b.centroid.y,
          };
          const partner = nmlBuildings.find(
            (other) =>
              other.id !== b.id &&
              distance2D(other.centroid, mirrorTarget) <= 0.12
          );
          assert.ok(
            partner,
            `rotational_180 seed=${c.seed}: NML ruin "${b.id}" at (${b.centroid.x.toFixed(2)},${b.centroid.y.toFixed(2)}) missing exact 180° twin`
          );
        }
      }
    }

    // Verify standalone no_mans_land (anchorObjectives: false) also spawns >= 2 NML Ruined Buildings
    const standaloneNml = generateMap({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      anchorClaimNoMansLandObjectives: false,
      seed: 8499,
      ruleset: v1_0Ruleset,
    });
    assert.equal(standaloneNml.audit.passed, true);
    assert.ok(standaloneNml.audit.quotas.ruinedBuildingsCount >= 2);
  });

  it("4. DZ Ramped Earthwork Cap (<= 1 Per DZ), DZ Corner-Ruin X-Flip / Angle Variety & Polygon Winding Guard", () => {
    // 4A. Direct Geometry Winding Guard unit check for mirrorLocalPolygonX & buildCompactDzRuinPieces
    const rectCCW: Point2D[] = [
      { x: -2, y: -1 },
      { x: 2, y: -1 },
      { x: 2, y: 1 },
      { x: -2, y: 1 },
    ];
    assert.ok(polygonSignedArea(rectCCW) > 0);
    const mirroredCCW = mirrorLocalPolygonX(rectCCW);
    assert.ok(
      polygonSignedArea(mirroredCCW) > 0,
      "mirrorLocalPolygonX must reverse vertex order to preserve positive CCW signed area"
    );

    const unflipped = buildCompactDzRuinPieces(
      { seq: 0, terrain: [], envelopes: [] },
      { x: 12, y: 4 },
      0,
      "corner",
      "Test Unflipped",
      false
    );
    const flipped = buildCompactDzRuinPieces(
      { seq: 0, terrain: [], envelopes: [] },
      { x: 12, y: 4 },
      0,
      "corner",
      "Test Flipped",
      true
    );
    for (const p of [...unflipped, ...flipped]) {
      assert.ok(
        polygonSignedArea(p.points) > 0,
        `DZ ruin part "${p.label}" must have strictly positive CCW signed area`
      );
    }
    const unflFlank = unflipped.find((p) => p.label.includes("Flank Wall"))!;
    const flipFlank = flipped.find((p) => p.label.includes("Flank Wall"))!;
    assert.ok(polygonCentroid(unflFlank.points).x < 12, "Unflipped flank wall sits on -X side");
    assert.ok(polygonCentroid(flipFlank.points).x > 12, "X-flipped flank wall sits on +X side");
    assert.equal(
      pointInPolygon(polygonCentroid(flipFlank.points), flipFlank.points),
      true,
      "pointInPolygon must succeed on X-flipped DZ ruin polygon"
    );

    // 4B. Multi-seed verification across 36x36 & 48x48, all 3 archetypes, all 3 symmetries
    let sawUnflippedDzRuin = false;
    let sawXFlippedDzRuin = false;
    let sawCardinalDzRuin = false;
    let sawSkewedDzRuin = false;

    const archetypes: BattlefieldArchetypeId[] = [
      "no_mans_land",
      "decimated_ruins",
      "trench_lines",
    ];

    for (let i = 0; i < 18; i++) {
      const arch = archetypes[i % 3];
      const sym: MatchSymmetryMode =
        i % 3 === 0 ? "rotational_180" : i % 3 === 1 ? "quasi_symmetric" : "asymmetric";
      const board = i >= 14 ? { width: 48, height: 48 } : { width: 36, height: 36 };
      const seed = 8500 + i * 23;

      const gen = generateMap({
        board,
        archetype: arch,
        symmetry: sym,
        seed,
        ruleset: v1_0Ruleset,
      });
      assert.equal(
        gen.audit.passed,
        true,
        `DZ test ${board.width}x${board.height} ${arch} ${sym} seed=${seed}: ${gen.audit.failures.join("; ")}`
      );

      // Strict <= 1 ramped earthwork per DZ
      const dzEarths = countDzRampedEarthworksBySide(gen.terrain, board, 6);
      assert.ok(
        dzEarths.south <= 1 && dzEarths.north <= 1,
        `seed=${seed} ${arch} ${sym}: DZ ramped earthworks exceeded 1 (South=${dzEarths.south}, North=${dzEarths.north})`
      );

      // Preserve M7B.2 DZ playability contracts
      const dzPlay = auditDeploymentZonePlayability(gen.terrain, board, 6);
      assert.ok(dzPlay.south.walkableRatio >= 0.6 && dzPlay.north.walkableRatio >= 0.6);
      assert.ok(dzPlay.south.rearEdgeClearRatio >= 0.5 && dzPlay.north.rearEdgeClearRatio >= 0.5);
      assert.ok(dzPlay.south.independentExitLanes >= 2 && dzPlay.north.independentExitLanes >= 2);

      // Inspect DZ corner ruins: winding, handedness (unflipped vs X-flipped), and orientation angle
      const dzRuinGroups = new Map<string, TerrainPiece[]>();
      for (const p of gen.terrain) {
        if (!p.tags.includes("dz_ruin")) continue;
        assert.ok(
          polygonSignedArea(p.points) > 0,
          `seed=${seed}: DZ ruin polygon "${p.label}" has non-positive winding`
        );
        const key = p.compoundId ?? p.id;
        const arr = dzRuinGroups.get(key) ?? [];
        arr.push(p);
        dzRuinGroups.set(key, arr);
      }

      const dzCentroids: Array<{ id: string; c: Point2D }> = [];
      for (const [gid, parts] of dzRuinGroups.entries()) {
        const fp = parts.find((p) => p.partRole === "footprint");
        const front = parts.find((p) => p.label.includes("Front Curtain Wall"));
        const flank = parts.find((p) => p.label.includes("Flank Wall"));
        if (!fp || !front || !flank) continue;
        const cFp = polygonCentroid(fp.points);
        const cFront = polygonCentroid(front.points);
        const cFlank = polygonCentroid(flank.points);
        dzCentroids.push({ id: gid, c: cFp });

        // Forward vector from ground center -> front curtain wall; cross product with flank vector gives handedness!
        const fx = cFront.x - cFp.x;
        const fy = cFront.y - cFp.y;
        const lx = cFlank.x - cFp.x;
        const ly = cFlank.y - cFp.y;
        const cross = fx * ly - fy * lx;
        // Unflipped: front is +Y, flank is -X -> (0,1) x (-1,0) = +1 > 0. X-flipped: flank is +X -> -1 < 0.
        if (cross > 0.1) sawUnflippedDzRuin = true;
        if (cross < -0.1) sawXFlippedDzRuin = true;

        // Angle of forward vector relative to nearest 90° cardinal
        const angDeg = ((Math.atan2(fy, fx) * 180) / Math.PI + 360) % 360;
        const mod90 = Math.min(angDeg % 90, 90 - (angDeg % 90));
        if (mod90 <= 2.0) sawCardinalDzRuin = true;
        if (mod90 >= 8.0) sawSkewedDzRuin = true;
      }

      // Under rotational_180, verify exact 180° mirrored symmetry of DZ ruins
      if (sym === "rotational_180" && dzCentroids.length > 0) {
        assert.equal(dzCentroids.length % 2, 0);
        for (const item of dzCentroids) {
          const twinTarget = {
            x: board.width - item.c.x,
            y: board.height - item.c.y,
          };
          assert.ok(
            dzCentroids.some(
              (o) => o.id !== item.id && distance2D(o.c, twinTarget) <= 0.12
            ),
            `rotational_180 seed=${seed}: DZ ruin "${item.id}" missing exact 180° twin`
          );
        }
      }
    }

    assert.equal(sawUnflippedDzRuin, true, "Expected unflipped DZ corner ruins across seeds");
    assert.equal(sawXFlippedDzRuin, true, "Expected X-flipped DZ corner ruins across seeds");
    assert.equal(sawCardinalDzRuin, true, "Expected cardinal-oriented DZ corner ruins across seeds");
    assert.equal(sawSkewedDzRuin, true, "Expected bombed-street skewed (±12°-15°) DZ corner ruins across seeds");
  });

  it("5. Frozen src/engine/ Boundary: Zero Scenario or Prefab IDs in src/engine/", () => {
    const engineDir = path.resolve(process.cwd(), "src/engine");
    const forbiddenIds = [
      "high_ground_gothic_nave_ruin_7_5",
      "high_ground_corner_tenement_5",
      "high_ground_cloister_hall_6",
      "high_ground_administratum_wing_6_5",
      "high_ground_citadel_spire_7_5",
      "high_ground_fortified_butte_5",
      "high_ground_belltower_ruin_7_5",
      "the_high_ground",
    ];
    const files = collectFilesRecursive(engineDir);
    assert.ok(files.length > 0);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const id of forbiddenIds) {
        assert.equal(
          content.includes(id),
          false,
          `Frozen src/engine file "${file}" must not reference scenario/prefab ID "${id}"`
        );
      }
    }
  });
});
