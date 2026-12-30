import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  INSPECTOR_3D_VOLUME_PLUME_THEME,
  TERRAIN_MATERIAL_THEME,
} from "../src/engine/canvas/canvasTheme";
import {
  computeSunkenExteriorEdgeIntervals,
  DEFAULT_INSPECTOR_3D_CAMERA,
  extractInspectableCompound,
  formatInspectorZRangeLabel,
  isSkyHighLoSVolumePiece,
  isSunkenBasinPiece,
  projectPoint3D,
  renderPieceInspector3D,
  resolveCutawayEffectiveVerticalBounds,
  resolveInspectorVisualTopZ,
  resolvePiece3DMaterial,
  resolveTerrainPieceVerticalBounds,
} from "../src/engine/canvas/pieceInspector3d";
import type { MatchState, Point2D, TerrainPiece } from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function makePiece(
  overrides: Partial<TerrainPiece> & Pick<TerrainPiece, "id" | "points">
): TerrainPiece {
  return {
    label: overrides.id,
    floorZ: 0,
    blockingZ: 0,
    tags: [],
    ...overrides,
  };
}

function makeEmptyMatchState(terrain: TerrainPiece[]): MatchState {
  return {
    version: 1,
    rulesetId: v1_0Ruleset.id,
    board: { width: 36, height: 36 },
    turn: 1,
    maxTurns: 4,
    activeSide: "south",
    activeActivation: null,
    pendingReaction: null,
    matchConfig: null,
    scenarioState: null,
    vp: { south: 0, north: 0 },
    deedsVp: { south: 0, north: 0 },
    sidePools: { south: {}, north: {} },
    deploymentZones: [],
    terrain,
    scenarioMarkers: [],
    rosters: {
      south: { name: "South", profiles: [] },
      north: { name: "North", profiles: [] },
    },
    units: {},
    rollLog: [],
    combatLog: [],
    actionLog: [],
    note: "",
  };
}

interface RecordedStrokeSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
  dash: number[];
}

function makeMock2DCtx(rec?: {
  segments: RecordedStrokeSegment[];
  texts: string[];
  fills: string[];
}): CanvasRenderingContext2D {
  let strokeStyle = "#ffffff";
  let fillStyle = "#000000";
  let lineDash: number[] = [];
  let pending: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  let cur: Point2D | null = null;
  let subStart: Point2D | null = null;

  const ctx = {
    globalAlpha: 1,
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    save() {},
    restore() {},
    clearRect() {},
    fillRect() {
      rec?.fills.push(String(fillStyle));
    },
    beginPath() {
      pending = [];
      cur = null;
      subStart = null;
    },
    moveTo(x: number, y: number) {
      cur = { x, y };
      subStart = { x, y };
    },
    lineTo(x: number, y: number) {
      if (cur) pending.push({ x0: cur.x, y0: cur.y, x1: x, y1: y });
      cur = { x, y };
    },
    closePath() {
      if (cur && subStart) {
        pending.push({ x0: cur.x, y0: cur.y, x1: subStart.x, y1: subStart.y });
      }
      cur = subStart;
    },
    arc() {},
    arcTo() {},
    quadraticCurveTo() {},
    clip() {},
    fill() {
      rec?.fills.push(String(fillStyle));
    },
    stroke() {
      if (!rec) return;
      for (const s of pending) {
        rec.segments.push({
          ...s,
          color: String(strokeStyle),
          dash: [...lineDash],
        });
      }
    },
    setLineDash(d: number[]) {
      lineDash = [...d];
    },
    measureText(t: string) {
      return { width: t.length * 5.2 };
    },
    fillText(t: string) {
      rec?.texts.push(t);
    },
    setTransform() {},
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

describe("M7F.9b — 3D Piece Inspector sunken trench miter culling & sky-high volume plume cap", () => {
  it("culls shared interior diagonal miter bulkheads and keeps exterior trench walls intact", () => {
    // 2-bay L-shaped mitered trench sharing exact diagonal seam (8,0) <-> (6,2)
    const bayA = makePiece({
      id: "tr_bay_a",
      compoundId: "tr_cmp",
      partRole: "trench_lane",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 0, y: 0 },
        { x: 8, y: 0 },
        { x: 6, y: 2 },
        { x: 0, y: 2 },
      ],
    });
    const bayB = makePiece({
      id: "tr_bay_b",
      compoundId: "tr_cmp",
      partRole: "trench_lane",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 8, y: 0 },
        { x: 8, y: 8 },
        { x: 6, y: 8 },
        { x: 6, y: 2 },
      ],
    });

    assert.equal(isSunkenBasinPiece(bayA), true);
    assert.equal(isSunkenBasinPiece(bayB), true);

    // Shared miter edge on Bay A is edge 1: (8,0) -> (6,2)
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(bayA, 1, [bayA, bayB]),
      [],
      "Shared diagonal miter edge on Bay A must be completely culled"
    );
    // Shared miter edge on Bay B is edge 3: (6,2) -> (8,0)
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(bayB, 3, [bayA, bayB]),
      [],
      "Shared diagonal miter edge on Bay B must be completely culled"
    );

    // All other edges must remain full exterior [0, 1]
    for (const idx of [0, 2, 3]) {
      assert.deepEqual(
        computeSunkenExteriorEdgeIntervals(bayA, idx, [bayA, bayB]),
        [{ t0: 0, t1: 1 }],
        `Bay A exterior edge ${idx} must remain intact`
      );
    }
    for (const idx of [0, 1, 2]) {
      assert.deepEqual(
        computeSunkenExteriorEdgeIntervals(bayB, idx, [bayA, bayB]),
        [{ t0: 0, t1: 1 }],
        `Bay B exterior edge ${idx} must remain intact`
      );
    }

    // Compare rendered wall quad count vs isolated single bays
    const singleAState = makeEmptyMatchState([bayA]);
    const singleBState = makeEmptyMatchState([bayB]);
    const mergedState = makeEmptyMatchState([bayA, bayB]);

    const sumA = renderPieceInspector3D(makeMock2DCtx(), {
      state: singleAState,
      ruleset: v1_0Ruleset,
      compound: extractInspectableCompound({
        state: singleAState,
        terrainId: bayA.id,
      })!,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: false,
    });
    const sumB = renderPieceInspector3D(makeMock2DCtx(), {
      state: singleBState,
      ruleset: v1_0Ruleset,
      compound: extractInspectableCompound({
        state: singleBState,
        terrainId: bayB.id,
      })!,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: false,
    });
    const recMerged = {
      segments: [] as RecordedStrokeSegment[],
      texts: [] as string[],
      fills: [] as string[],
    };
    const mergedCompound = extractInspectableCompound({
      state: mergedState,
      terrainId: bayA.id,
    })!;
    assert.equal(mergedCompound.pieces.length, 2);

    const sumMerged = renderPieceInspector3D(makeMock2DCtx(recMerged), {
      state: mergedState,
      ruleset: v1_0Ruleset,
      compound: mergedCompound,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: false,
    });

    assert.ok(
      sumMerged.sunkenWallQuadCount <
        sumA.sunkenWallQuadCount + sumB.sunkenWallQuadCount,
      `Expected culled interior miter to reduce sunkenWallQuadCount (${sumMerged.sunkenWallQuadCount} < ${sumA.sunkenWallQuadCount + sumB.sunkenWallQuadCount})`
    );

    // Ensure zero trench rim stroke occurs at the interior miter midpoint z=0 or z=-2
    const spanXY = Math.max(
      4.0,
      mergedCompound.bounds.maxX - mergedCompound.bounds.minX,
      mergedCompound.bounds.maxY - mergedCompound.bounds.minY
    );
    const spanZ = Math.max(
      2.5,
      mergedCompound.bounds.maxZ - mergedCompound.bounds.minZ
    );
    const baseScale = Math.min(
      (372 * 0.64) / Math.max(4.5, spanXY * 1.18),
      (264 * 0.62) / Math.max(4.5, spanXY * 0.85 + spanZ * 0.95)
    );
    const viewport = { width: 372, height: 264, baseScale };
    const centroid = {
      x: mergedCompound.bounds.cx,
      y: mergedCompound.bounds.cy,
      z: mergedCompound.bounds.cz,
    };
    const rimA = projectPoint3D(
      { x: 8, y: 0, z: 0 },
      centroid,
      DEFAULT_INSPECTOR_3D_CAMERA,
      viewport
    );
    const rimB = projectPoint3D(
      { x: 6, y: 2, z: 0 },
      centroid,
      DEFAULT_INSPECTOR_3D_CAMERA,
      viewport
    );
    const miterRimMidX = (rimA.x + rimB.x) * 0.5;
    const miterRimMidY = (rimA.y + rimB.y) * 0.5;
    const interiorMiterStrokes = recMerged.segments.filter((s) => {
      if (s.color !== TERRAIN_MATERIAL_THEME.sunkenTrench.stroke) return false;
      const mx = (s.x0 + s.x1) * 0.5;
      const my = (s.y0 + s.y1) * 0.5;
      return Math.hypot(mx - miterRimMidX, my - miterRimMidY) < 1.5;
    });
    assert.equal(
      interiorMiterStrokes.length,
      0,
      "Expected zero z=0 rim strokes along the shared interior miter seam"
    );
  });

  it("handles partial T-junction overlaps and respects XY (0.05\") and floorZ (0.05\") tolerances", () => {
    const main = makePiece({
      id: "tr_main",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 0, y: 0 },
        { x: 12, y: 0 },
        { x: 12, y: 3 },
        { x: 0, y: 3 },
      ],
    });
    // Attaches to north edge of main across x=[4..7]
    const stem = makePiece({
      id: "tr_stem",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 4, y: 3 },
        { x: 7, y: 3 },
        { x: 7, y: 9 },
        { x: 4, y: 9 },
      ],
    });

    // Edge 2 on main is (12,3) -> (0,3): t=[0..5/12] is x=[12..7], t=[5/12..8/12] is x=[7..4] (culled), t=[8/12..1] is x=[4..0]
    const mainNorth = computeSunkenExteriorEdgeIntervals(main, 2, [main, stem]);
    assert.equal(mainNorth.length, 2, "Expected two split exterior intervals");
    assert.ok(Math.abs(mainNorth[0].t0 - 0) < 1e-4);
    assert.ok(Math.abs(mainNorth[0].t1 - 5 / 12) < 1e-4);
    assert.ok(Math.abs(mainNorth[1].t0 - 8 / 12) < 1e-4);
    assert.ok(Math.abs(mainNorth[1].t1 - 1) < 1e-4);

    // Stem south edge (4,3) -> (7,3) is fully culled
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(stem, 0, [main, stem]),
      []
    );

    // 0.03" XY gap (within 0.05") still culls
    const tightPeer = makePiece({
      id: "tr_tight",
      floorZ: -2.04, // |ΔfloorZ| = 0.04 <= 0.05
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 12.03, y: 0 },
        { x: 16, y: 0 },
        { x: 16, y: 3 },
        { x: 12.03, y: 3 },
      ],
    });
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(main, 1, [main, tightPeer]),
      [],
      "Co-level sunken peer within 0.05\" XY gap must cull shared seam"
    );

    // 0.08" XY gap (> 0.05") must NOT cull
    const wideGapPeer = makePiece({
      id: "tr_wide_gap",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 12.08, y: 0 },
        { x: 16, y: 0 },
        { x: 16, y: 3 },
        { x: 12.08, y: 3 },
      ],
    });
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(main, 1, [main, wideGapPeer]),
      [{ t0: 0, t1: 1 }],
      "Peer separated by > 0.05\" XY must keep exterior wall"
    );

    // Mismatched floorZ (-1.0 vs -2.0) must NOT cull
    const shallowPeer = makePiece({
      id: "tr_shallow",
      floorZ: -1.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 12, y: 0 },
        { x: 16, y: 0 },
        { x: 16, y: 3 },
        { x: 12, y: 3 },
      ],
    });
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(main, 1, [main, shallowPeer]),
      [{ t0: 0, t1: 1 }],
      "Peer with |ΔfloorZ| > 0.05\" must keep separating step wall"
    );

    // Perpendicular corner-touching bay must NOT cull adjacent exterior north edge
    const diagCornerPeer = makePiece({
      id: "tr_corner",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench"],
      points: [
        { x: 12, y: 3 },
        { x: 16, y: 3 },
        { x: 16, y: 6 },
        { x: 12, y: 6 },
      ],
    });
    assert.deepEqual(
      computeSunkenExteriorEdgeIntervals(main, 2, [main, diagCornerPeer]),
      [{ t0: 0, t1: 1 }]
    );
  });

  it("caps sky-high LoS volume plumes (blockingZ >= 20\") rules-agnostically, auto-fits camera, and formats ∞ header", () => {
    // Purely numeric detection — zero dependence on "smoke" tag or catalog IDs
    const genericSkyVolume = makePiece({
      id: "obscuring_cloud_1",
      label: "Obscuring Cloud",
      floorZ: 0,
      blockingZ: 99,
      tags: ["non_standable"],
      points: [
        { x: 10, y: 10 },
        { x: 16, y: 10 },
        { x: 16, y: 16 },
        { x: 10, y: 16 },
      ],
    });
    const exactThresholdVolume = makePiece({
      id: "threshold_20",
      floorZ: 0,
      blockingZ: 20,
      tags: [],
      points: [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 4 },
        { x: 0, y: 4 },
      ],
    });
    const tallRuin = makePiece({
      id: "ruin_7_5",
      label: "Cathedral Ruin",
      floorZ: 0,
      blockingZ: 7.5,
      tags: ["wall"],
      partRole: "wall",
      points: [
        { x: 14, y: 10 },
        { x: 20, y: 10 },
        { x: 20, y: 14 },
        { x: 14, y: 14 },
      ],
    });
    const elevatedSkyVolume = makePiece({
      id: "elev_cloud",
      undersideZ: 3.0,
      floorZ: 3.0,
      blockingZ: 99,
      tags: [],
      points: [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 4 },
        { x: 0, y: 4 },
      ],
    });
    const wall3 = makePiece({
      id: "wall_3",
      floorZ: 0,
      blockingZ: 3.0,
      tags: ["wall"],
      points: [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 1 },
        { x: 0, y: 1 },
      ],
    });

    assert.equal(isSkyHighLoSVolumePiece(genericSkyVolume), true);
    assert.equal(isSkyHighLoSVolumePiece(exactThresholdVolume), true);
    assert.equal(isSkyHighLoSVolumePiece(tallRuin), false);
    assert.equal(
      isSkyHighLoSVolumePiece(
        makePiece({ id: "below_20", floorZ: 0, blockingZ: 19.9, points: tallRuin.points })
      ),
      false
    );

    // Visual plume cap math
    assert.equal(
      resolveInspectorVisualTopZ(genericSkyVolume, [genericSkyVolume]),
      5.0,
      "Standalone ground volume should cap at baseZ + 5.0 = 5.0\""
    );
    assert.equal(
      resolveInspectorVisualTopZ(genericSkyVolume, [genericSkyVolume, tallRuin]),
      9.0,
      "Ground volume beside a 7.5\" ruin should cap at maxSolidNonSkyTopZ + 1.5 = 9.0\""
    );
    assert.equal(
      resolveInspectorVisualTopZ(elevatedSkyVolume, [elevatedSkyVolume, wall3]),
      8.0,
      "Elevated volume at baseZ=3.0 beside 3.0\" wall should cap at baseZ + 5.0 = 8.0\""
    );
    assert.equal(
      resolveInspectorVisualTopZ(tallRuin, [genericSkyVolume, tallRuin]),
      7.5,
      "Normal < 20\" solid piece must retain its true engine topZ"
    );

    // Cutaway mode must NOT clamp sky-high volume to a 1.4" masonry wall stump
    const cutawayRes = resolveCutawayEffectiveVerticalBounds(
      genericSkyVolume,
      true,
      [genericSkyVolume, tallRuin]
    );
    assert.equal(cutawayRes.isClampedToStump, false);
    assert.equal(cutawayRes.effectiveTopZ, 9.0);

    // Material resolver treats tagless blockingZ >= 20" volumes with translucent plume theme
    const mat = resolvePiece3DMaterial(
      exactThresholdVolume,
      resolveTerrainPieceVerticalBounds(exactThresholdVolume),
      false
    );
    assert.equal(mat.sideFillLight, INSPECTOR_3D_VOLUME_PLUME_THEME.sideFillLight);

    // Standalone compound auto-fit framing & ∞ header
    const standaloneState = makeEmptyMatchState([genericSkyVolume]);
    const standaloneCompound = extractInspectableCompound({
      state: standaloneState,
      terrainId: genericSkyVolume.id,
    })!;
    assert.equal(standaloneCompound.bounds.maxZ, 5.0);
    assert.equal(standaloneCompound.bounds.cz, 2.5);
    assert.equal(standaloneCompound.bounds.rawMaxZ, 99);
    assert.equal(standaloneCompound.bounds.hasInfiniteHeightVolume, true);
    assert.equal(
      formatInspectorZRangeLabel(standaloneCompound.bounds),
      'Z 0" → ∞'
    );
    assert.equal(
      formatInspectorZRangeLabel({
        minZ: -2,
        maxZ: 5,
        rawMaxZ: 99,
        hasInfiniteHeightVolume: true,
      }),
      'Z -2" → ∞'
    );
    assert.equal(
      formatInspectorZRangeLabel({
        minZ: 0,
        maxZ: 7.5,
        rawMaxZ: 7.5,
        hasInfiniteHeightVolume: false,
      }),
      'Z 0" → +7.5"'
    );

    const recStandalone = {
      segments: [] as RecordedStrokeSegment[],
      texts: [] as string[],
      fills: [] as string[],
    };
    const standaloneSummary = renderPieceInspector3D(
      makeMock2DCtx(recStandalone),
      {
        state: standaloneState,
        ruleset: v1_0Ruleset,
        compound: standaloneCompound,
        camera: DEFAULT_INSPECTOR_3D_CAMERA,
        viewportWidth: 372,
        viewportHeight: 264,
        cutawayUpperFloors: false,
        highlightApertures: false,
      }
    );
    assert.equal(standaloneSummary.cappedPlumeCount, 1);
    assert.ok(
      standaloneSummary.placedLabels.some(
        (l) => l.kind === "plume" && l.text === "↑ ∞"
      ),
      "Capped sky-high plume should draw de-collided ↑ ∞ indicator pill"
    );

    // Inspecting a 7.5" ruin with a nearby 99" sky-high volume keeps ruin bounds tight & caps nearby plume
    const mixedState = makeEmptyMatchState([tallRuin, genericSkyVolume]);
    const ruinCompound = extractInspectableCompound({
      state: mixedState,
      terrainId: tallRuin.id,
      includeMarginInches: 2.0,
    })!;
    assert.equal(ruinCompound.bounds.maxZ, 7.5);
    assert.equal(ruinCompound.bounds.hasInfiniteHeightVolume, false);
    assert.equal(ruinCompound.nearbyPieces.length, 1);

    const ruinSummary = renderPieceInspector3D(makeMock2DCtx(), {
      state: mixedState,
      ruleset: v1_0Ruleset,
      compound: ruinCompound,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: false,
    });
    assert.equal(ruinSummary.cappedPlumeCount, 1);

    // Verify modal wires formatInspectorZRangeLabel and src/engine stays 100% rules-agnostic
    const modalSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/ui/pieceInspectorModal.ts"),
      "utf8"
    );
    assert.ok(
      modalSrc.includes("formatInspectorZRangeLabel("),
      "pieceInspectorModal.ts must use formatInspectorZRangeLabel for ∞ headers"
    );

    for (const rel of [
      "src/engine/canvas/pieceInspector3d.ts",
      "src/engine/canvas/canvasTheme.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /(heretic_legion|iron_sultanate|new_antioch|black_grail|trench_pilgrims|fc_court|up_rainingblood|eq_flamethrower|claim_no_mans_land|the_high_ground|supply_raid|relic_hunt|from_below|sin_eater|murad)/i.test(
          src
        ),
        false,
        `${rel} must remain 100% rules-agnostic`
      );
    }
  });
});
