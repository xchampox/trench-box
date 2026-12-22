import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeDeploymentZonePillWorldAnchor,
  formatTerrainDisplayName,
  isDzReshapeAllowed,
  selectRepresentativeFloorPillIds,
  shouldShowDzReshapeTooltip,
  type CanvasRenderContext,
  type ScreenBadgeBox,
} from "../src/engine/canvas/canvasTypes";
import {
  drawDeploymentZonePills,
  drawNormalTerrainMicroBadges,
} from "../src/engine/canvas/drawOverlays";
import {
  computeRampUpslopeVector,
  drawBoardAndGrid,
  drawCompoundTerrainGroupBadges,
  drawDeploymentZone,
  drawTerrainPiece,
  drawXRayElevationOverlay,
  getTerrainVisualStyle,
  isBarbedWirePiece,
  isElevatedBridgeSpanPiece,
  isLandmarkPiece,
  isRockyPlateauOrHillPiece,
  isWalkableRampPiece,
} from "../src/engine/canvas/drawTerrain";
import {
  distance2D,
  distanceToPolygonEdges,
  pointInPolygon,
  polygonCentroid,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type {
  BattlefieldArchetypeId,
  CanvasLabelMode,
  Point2D,
} from "../src/engine/types";

interface MockCanvasTracker {
  ctx: CanvasRenderingContext2D;
  fillTexts: string[];
  radialGradientCount: number;
  strokeCount: number;
  fillCount: number;
}

function createMockCanvas2D(): MockCanvasTracker {
  const fillTexts: string[] = [];
  const tracker = {
    fillTexts,
    radialGradientCount: 0,
    strokeCount: 0,
    fillCount: 0,
    ctx: null as unknown as CanvasRenderingContext2D,
  };

  const makeGradient = () => ({
    addColorStop(_offset: number, _color: string): void {},
  });

  const mock = {
    fillStyle: "#000000" as string | CanvasGradient,
    strokeStyle: "#000000" as string | CanvasGradient,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    lineDashOffset: 0,
    globalAlpha: 1,
    font: "10px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    save(): void {},
    restore(): void {},
    beginPath(): void {},
    closePath(): void {},
    moveTo(_x: number, _y: number): void {},
    lineTo(_x: number, _y: number): void {},
    arc(
      _x: number,
      _y: number,
      radius: number,
      _startAngle: number,
      _endAngle: number
    ): void {
      if (!(Number.isFinite(radius) && radius >= 0)) {
        throw new Error(`Invalid arc radius: ${radius}`);
      }
    },
    arcTo(
      _x1: number,
      _y1: number,
      _x2: number,
      _y2: number,
      radius: number
    ): void {
      if (!(Number.isFinite(radius) && radius >= 0)) {
        throw new Error(`Invalid arcTo radius: ${radius}`);
      }
    },
    ellipse(
      _x: number,
      _y: number,
      rx: number,
      ry: number,
      _rot: number,
      _sa: number,
      _ea: number
    ): void {
      if (!(rx >= 0 && ry >= 0)) {
        throw new Error(`Invalid ellipse radii: ${rx}, ${ry}`);
      }
    },
    quadraticCurveTo(_cpx: number, _cpy: number, _x: number, _y: number): void {},
    bezierCurveTo(
      _cp1x: number,
      _cp1y: number,
      _cp2x: number,
      _cp2y: number,
      _x: number,
      _y: number
    ): void {},
    rect(_x: number, _y: number, _w: number, _h: number): void {},
    fillRect(_x: number, _y: number, _w: number, _h: number): void {
      tracker.fillCount += 1;
    },
    strokeRect(_x: number, _y: number, _w: number, _h: number): void {
      tracker.strokeCount += 1;
    },
    clearRect(_x: number, _y: number, _w: number, _h: number): void {},
    clip(): void {},
    fill(): void {
      tracker.fillCount += 1;
    },
    stroke(): void {
      tracker.strokeCount += 1;
    },
    setLineDash(_segments: number[]): void {},
    getLineDash(): number[] {
      return [];
    },
    createRadialGradient(
      _x0: number,
      _y0: number,
      r0: number,
      _x1: number,
      _y1: number,
      r1: number
    ) {
      assert.ok(r0 >= 0 && r1 >= 0, `Invalid radial gradient radii ${r0}, ${r1}`);
      tracker.radialGradientCount += 1;
      return makeGradient();
    },
    createLinearGradient(_x0: number, _y0: number, _x1: number, _y1: number) {
      return makeGradient();
    },
    measureText(text: string): TextMetrics {
      return { width: text.length * 6.1 } as TextMetrics;
    },
    fillText(text: string, _x: number, _y: number): void {
      fillTexts.push(text);
    },
    strokeText(_text: string, _x: number, _y: number): void {},
    translate(_x: number, _y: number): void {},
    rotate(_angle: number): void {},
    scale(_x: number, _y: number): void {},
    setTransform(): void {},
  };

  tracker.ctx = mock as unknown as CanvasRenderingContext2D;
  return tracker;
}

function makeRenderContext(
  store: EngineStore,
  pxPerInch = 18,
  opts?: {
    hovered?: CanvasRenderContext["hovered"];
    domTerrainTooltipActive?: boolean;
  }
): CanvasRenderContext {
  const cssWidth = 1080;
  const cssHeight = 980;
  const offsetX = 60;
  const offsetY = 60;
  return {
    store,
    callbacks: {},
    cssWidth,
    cssHeight,
    pxPerInch,
    dragState: null,
    hovered: opts?.hovered ?? null,
    hoveredVertex: null,
    lastCursorWorld: null,
    domTerrainTooltipActive: opts?.domTerrainTooltipActive ?? false,
    worldToScreen(wx: number, wy: number): Point2D {
      const h = store.getState().board.height;
      return {
        x: offsetX + wx * pxPerInch,
        y: offsetY + (h - wy) * pxPerInch,
      };
    },
    screenToWorld(sx: number, sy: number): Point2D {
      const h = store.getState().board.height;
      return {
        x: (sx - offsetX) / pxPerInch,
        y: h - (sy - offsetY) / pxPerInch,
      };
    },
  };
}

describe("Milestone 3 Polish Pass B: Battlefield Canvas Textures, Skyway Depth & Hover/DZ Label Cleanup", () => {
  it("1. strips auto-appended numeric instance suffixes in Clean/Tactical modes, shows #N in Full mode, suppresses double hover boxes, and never mutates terrain names in state", async () => {
    // Yield past the t=0..1.2s 9-worker startup storm so parallel map-gen timing benchmarks run unthrottled
    await new Promise((resolve) => setTimeout(resolve, 1300));
    const { v1_0Ruleset } = await import("../src/rulesets/v1_0");
    assert.equal(
      formatTerrainDisplayName("Desecrated Shrine 27", "clean"),
      "Desecrated Shrine"
    );
    assert.equal(
      formatTerrainDisplayName("Desecrated Shrine 27", "tactical"),
      "Desecrated Shrine"
    );
    assert.equal(
      formatTerrainDisplayName("Desecrated Shrine 27", "full"),
      "Desecrated Shrine #27"
    );
    assert.equal(
      formatTerrainDisplayName(
        'Rocky Plateau 14 • Stepped Rear Rock Approach (+1.75" Open Step)',
        "clean"
      ),
      'Rocky Plateau • Stepped Rear Rock Approach (+1.75" Open Step)'
    );
    assert.equal(
      formatTerrainDisplayName(
        'Rocky Plateau 14 • Stepped Rear Rock Approach (+1.75" Open Step)',
        "full"
      ),
      'Rocky Plateau #14 • Stepped Rear Rock Approach (+1.75" Open Step)'
    );
    assert.equal(
      formatTerrainDisplayName("2-Story Sniper Tower 3", "clean"),
      "2-Story Sniper Tower"
    );
    assert.equal(
      formatTerrainDisplayName("Wrecked Mk.IV Tank Hull", "clean"),
      "Wrecked Mk.IV Tank Hull"
    );

    const store = new EngineStore(v1_0Ruleset);
    const [shrineId] = store.spawnTerrainPrefab("desecrated_shrine", {
      center: { x: 24, y: 24 },
      label: "Desecrated Shrine 27",
    });
    const shrineBefore = structuredClone(
      store.getState().terrain.find((t) => t.id === shrineId)!
    );

    // When hovering with the floating DOM tooltip card active, the redundant on-canvas Floor/Block box is suppressed
    const hoveredTracker = createMockCanvas2D();
    const hoveredRc = makeRenderContext(store, 20, {
      hovered: { kind: "terrain", id: shrineId },
      domTerrainTooltipActive: true,
    });
    drawTerrainPiece(
      hoveredRc,
      hoveredTracker.ctx,
      store.getState().terrain[0],
      false,
      true,
      false,
      false,
      store.getState().terrain,
      "clean",
      true,
      store.getState()
    );
    assert.equal(
      hoveredTracker.fillTexts.length,
      0,
      "Expected 0 on-canvas Floor/Block hover nameplate text draws while floating DOM tooltip is shown"
    );

    // In Full mode (not hovered by DOM tooltip), renders `#27` without mutating `piece.label`
    const fullTracker = createMockCanvas2D();
    const idleRc = makeRenderContext(store, 20);
    drawTerrainPiece(
      idleRc,
      fullTracker.ctx,
      store.getState().terrain[0],
      false,
      false,
      false,
      false,
      store.getState().terrain,
      "full",
      true,
      store.getState()
    );
    assert.ok(
      fullTracker.fillTexts.some((txt) => txt.includes("Desecrated Shrine #27")),
      `Expected Full mode nameplate to show "Desecrated Shrine #27", got ${JSON.stringify(
        fullTracker.fillTexts
      )}`
    );

    const shrineAfter = store.getState().terrain.find((t) => t.id === shrineId)!;
    assert.equal(shrineAfter.label, "Desecrated Shrine 27");
    assert.deepEqual(shrineAfter, shrineBefore);
  });

  it("2. anchors DZ pills near outer board edges above terrain, nudges laterally around central DZ terrain, and gates non-intrusive DZ reshape hover tooltips", async () => {
    const { v1_0Ruleset } = await import("../src/rulesets/v1_0");
    const store = new EngineStore(v1_0Ruleset);
    store.spawnDeploymentZone({
      side: "south",
      label: 'South Deployment (12")',
      points: [
        { x: 0, y: 0 },
        { x: 48, y: 0 },
        { x: 48, y: 12 },
        { x: 0, y: 12 },
      ],
    });
    store.spawnDeploymentZone({
      side: "north",
      label: 'North Deployment (12")',
      points: [
        { x: 0, y: 36 },
        { x: 48, y: 36 },
        { x: 48, y: 48 },
        { x: 0, y: 48 },
      ],
    });
    const state0 = store.getState();
    const southDz = state0.deploymentZones.find((d) => d.side === "south")!;
    const northDz = state0.deploymentZones.find((d) => d.side === "north")!;

    // `drawDeploymentZone` draws polygon fill/stroke only (0 pill text drawn beneath terrain)
    const underlayTracker = createMockCanvas2D();
    const rc = makeRenderContext(store, 18);
    drawDeploymentZone(rc, underlayTracker.ctx, southDz, false, false);
    drawDeploymentZone(rc, underlayTracker.ctx, northDz, false, false);
    assert.equal(underlayTracker.fillTexts.length, 0);

    // Outer-edge anchoring on empty board (`y ≈ 0.8"` South and `y ≈ boardHeight - 0.8"` North)
    const southAnchorEmpty = computeDeploymentZonePillWorldAnchor(
      southDz,
      state0.board,
      []
    );
    const northAnchorEmpty = computeDeploymentZonePillWorldAnchor(
      northDz,
      state0.board,
      []
    );
    assert.ok(Math.abs(southAnchorEmpty.y - 0.8) <= 0.05);
    assert.ok(Math.abs(northAnchorEmpty.y - (state0.board.height - 0.8)) <= 0.05);
    assert.equal(southAnchorEmpty.x, state0.board.width * 0.5);

    // Spawn a plateau right at `(boardWidth / 2, 1.2)` in South DZ and verify lateral nudge
    store.spawnTerrainPrefab("rocky_plateau", {
      center: { x: state0.board.width * 0.5, y: 1.5 },
    });
    const southAnchorNudged = computeDeploymentZonePillWorldAnchor(
      southDz,
      store.getState().board,
      store.getState().terrain
    );
    assert.ok(
      Math.abs(southAnchorNudged.x - state0.board.width * 0.5) >= 4.0,
      `Expected South DZ pill to nudge laterally away from central DZ terrain, got x=${southAnchorNudged.x}`
    );

    const overlayTracker = createMockCanvas2D();
    const badgeBoxes: ScreenBadgeBox[] = [];
    const resolvedDzCenters = drawDeploymentZonePills(
      rc,
      overlayTracker.ctx,
      store.getState(),
      null,
      null,
      badgeBoxes
    );
    assert.equal(overlayTracker.fillTexts.length, 2);
    assert.ok(
      Math.abs(
        resolvedDzCenters.get(northDz.id)!.y -
          rc.worldToScreen(24, store.getState().board.height - 1.0).y
      ) <= 0.5,
      "Expected North DZ pill to offset ~1.0\" inside North board edge"
    );

    // Clamp DZ pill screen-space Y center by `pillHeight / 2 + 10px` (21px) when board edges approach viewport rim
    const tightRc: CanvasRenderContext = {
      ...rc,
      cssHeight: 900,
      worldToScreen(wx: number, wy: number): Point2D {
        const h = store.getState().board.height;
        return {
          x: 60 + wx * 18,
          y: 40 + (h - wy) * 18, // y=0 at 904 (> cssHeight), y=1" at 886 (> 900 - 21 = 879)
        };
      },
      screenToWorld(sx: number, sy: number): Point2D {
        const h = store.getState().board.height;
        return {
          x: (sx - 60) / 18,
          y: h - (sy - 40) / 18,
        };
      },
    };
    const clampedCenters = drawDeploymentZonePills(
      tightRc,
      createMockCanvas2D().ctx,
      store.getState(),
      null,
      null,
      []
    );
    assert.ok(
      clampedCenters.get(southDz.id)!.y <= 900 - (22 * 0.5 + 10) + 1e-6,
      `Expected South DZ pill Y center clamped <= ${900 - 21}, got ${clampedCenters.get(southDz.id)!.y}`
    );

    // Programmatic `isDzReshapeAllowed` remains true in Sandbox, while hover tooltip requires <=0.85" vertex proximity or Edit Terrain mode
    assert.equal(isDzReshapeAllowed(store.getState()), true);
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: store.getState(),
        dzPoints: northDz.points,
        cursorWorld: { x: 24, y: 36 },
        editTerrainActive: false,
      }),
      false
    );
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: store.getState(),
        dzPoints: northDz.points,
        cursorWorld: { x: 0.4, y: 47.6 },
        editTerrainActive: false,
      }),
      true
    );
    assert.equal(
      shouldShowDzReshapeTooltip({
        state: store.getState(),
        dzPoints: northDz.points,
        cursorWorld: { x: 24, y: 36 },
        editTerrainActive: true,
      }),
      true
    );
  });

  it("3. renders cohesive grimdark styles & procedural Canvas 2D textures without error across trench_lines, decimated_ruins, and no_mans_land archetypes", async () => {
    const { generateVerifiedBattlefield, v1_0Ruleset } = await import(
      "../src/rulesets/v1_0"
    );
    // Verify palette & classification fixes for Landmarks, Rocky Plateaus, Unified Ramps, Bridges, Smoke, and Barbed Wire
    const prefabStore = new EngineStore(v1_0Ruleset);
    const shrineIds = prefabStore.spawnTerrainPrefab("desecrated_shrine", {
      center: { x: 6, y: 6 },
    });
    const plateauIds = prefabStore.spawnTerrainPrefab("rocky_plateau", {
      center: { x: 16, y: 16 },
    });
    const bermIds = prefabStore.spawnTerrainPrefab("earthwork_artillery_berm", {
      center: { x: 28, y: 16 },
    });
    const bridgeIds = prefabStore.spawnTerrainPrefab("ramshackle_bridge", {
      center: { x: 16, y: 28 },
    });
    const smokeIds = prefabStore.spawnTerrainPrefab("thick_smoke_bank", {
      center: { x: 28, y: 28 },
    });
    const wireIds = prefabStore.spawnTerrainPrefab("barbed_wire_roll", {
      center: { x: 38, y: 28 },
    });

    const byId = new Map(
      prefabStore.getState().terrain.map((t) => [t.id, t])
    );
    const shrine = byId.get(shrineIds[0])!;
    assert.equal(isLandmarkPiece(shrine), true);
    assert.equal(getTerrainVisualStyle(shrine).stroke, "#94a3b8");

    const plateauRamp = plateauIds
      .map((id) => byId.get(id)!)
      .find((p) => p.tags.includes("rear_approach"))!;
    const plateauCrest = plateauIds
      .map((id) => byId.get(id)!)
      .find((p) => !p.tags.includes("rear_approach"))!;
    assert.equal(isWalkableRampPiece(plateauRamp), true);
    assert.equal(isRockyPlateauOrHillPiece(plateauCrest), true);
    assert.notEqual(getTerrainVisualStyle(plateauCrest).stroke, "#93c5fd");

    const bermRamp = bermIds
      .map((id) => byId.get(id)!)
      .find((p) => p.tags.includes("ramp"))!;
    assert.equal(isWalkableRampPiece(bermRamp), true);
    assert.notEqual(
      getTerrainVisualStyle(bermRamp).stroke,
      "#34d399",
      "Artillery berm slope must use earthwork ramp styling rather than neon mint-green ladder bars"
    );

    const bridge = byId.get(bridgeIds[0])!;
    assert.equal(isElevatedBridgeSpanPiece(bridge), true);

    const smoke = byId.get(smokeIds[0])!;
    const smokeTracker = createMockCanvas2D();
    drawTerrainPiece(
      makeRenderContext(prefabStore, 18),
      smokeTracker.ctx,
      smoke,
      false,
      false,
      false,
      false,
      prefabStore.getState().terrain,
      "clean",
      true,
      prefabStore.getState()
    );
    assert.ok(
      smokeTracker.radialGradientCount >= 3,
      "Expected billowing smoke bank to draw >=3 semi-transparent radial cloud lobes"
    );

    const wire = byId.get(wireIds[0])!;
    assert.equal(isBarbedWirePiece(wire), true);

    // Full offscreen/mock canvas render across all 3 generated battlefield archetypes
    const archetypes: BattlefieldArchetypeId[] = [
      "trench_lines",
      "decimated_ruins",
      "no_mans_land",
    ];
    const labelModes: CanvasLabelMode[] = ["clean", "tactical", "full"];

    let totalNormalTerrainMs = 0;
    let normalTerrainFrames = 0;

    for (const archetype of archetypes) {
      const gen = generateVerifiedBattlefield({
        board: { width: 48, height: 48 },
        archetype,
        symmetry: "rotational_180",
        seed: 7,
        anchorClaimNoMansLandObjectives: true,
        ruleset: v1_0Ruleset,
      });

      const store = new EngineStore(v1_0Ruleset);
      store.applyMatchStateMutation((draft) => {
        draft.board = structuredClone(gen.board);
        draft.terrain = structuredClone(gen.terrain);
        draft.deploymentZones = structuredClone(gen.deploymentZones);
        draft.scenarioMarkers = structuredClone(gen.scenarioMarkers);
      });

      const labelsBefore = store
        .getState()
        .terrain.map((t) => ({ id: t.id, label: t.label, compoundLabel: t.compoundLabel }));

      for (const mode of labelModes) {
        for (const xray of [false, true]) {
          const tracker = createMockCanvas2D();
          const rc = makeRenderContext(store, 18);
          const st = store.getState();

          drawBoardAndGrid(rc, tracker.ctx, st.board.width, st.board.height);
          for (const dz of st.deploymentZones) {
            drawDeploymentZone(rc, tracker.ctx, dz, false, false);
          }

          const floorPillIds = selectRepresentativeFloorPillIds(st.terrain);
          const frameBadgeBoxes: ScreenBadgeBox[] = [];

          const t0 = performance.now();
          for (const piece of st.terrain) {
            drawTerrainPiece(
              rc,
              tracker.ctx,
              piece,
              false,
              false,
              xray,
              false,
              st.terrain,
              mode,
              true,
              st
            );
          }
          const terrainRenderMs = performance.now() - t0;
          if (!xray && mode === "tactical") {
            // Post-JIT warmup frame measurement of full procedural terrain pass
            totalNormalTerrainMs += terrainRenderMs;
            normalTerrainFrames += 1;
          }

          if (!xray) {
            drawNormalTerrainMicroBadges(
              rc,
              tracker.ctx,
              st.terrain,
              floorPillIds,
              null,
              null,
              null,
              null,
              mode,
              true,
              [],
              frameBadgeBoxes
            );
          } else if (mode === "clean") {
            drawXRayElevationOverlay(
              rc,
              tracker.ctx,
              st.terrain,
              floorPillIds,
              frameBadgeBoxes
            );
          }

          drawCompoundTerrainGroupBadges(
            rc,
            tracker.ctx,
            st.terrain,
            null,
            null,
            xray,
            mode,
            true
          );
          drawDeploymentZonePills(
            rc,
            tracker.ctx,
            st,
            null,
            null,
            frameBadgeBoxes
          );

          assert.ok(tracker.strokeCount > 20 && tracker.fillCount > 10);
        }
      }

      const labelsAfter = store
        .getState()
        .terrain.map((t) => ({ id: t.id, label: t.label, compoundLabel: t.compoundLabel }));
      assert.deepEqual(
        labelsAfter,
        labelsBefore,
        `Terrain labels in state must never be mutated during ${archetype} rendering`
      );
    }

    const avgTerrainMs = totalNormalTerrainMs / Math.max(1, normalTerrainFrames);
    const maxAvgMs = process.env.CI ? 20.0 : 8.0;
    assert.ok(
      avgTerrainMs < maxAvgMs,
      `Expected < ${maxAvgMs.toFixed(1)}ms average procedural terrain render cost, got ${avgTerrainMs.toFixed(2)}ms`
    );
  });

  it("4. computes true upslope ramp vectors perpendicular to the shared crest edge across South, North, and rotated plateau/berm ramps", async () => {
    const { generateVerifiedBattlefield, v1_0Ruleset } = await import(
      "../src/rulesets/v1_0"
    );
    const store = new EngineStore(v1_0Ruleset);
    const rotations = [0, 180, 37, -53, 128];
    const prefabs = ["rocky_plateau", "earthwork_artillery_berm"] as const;

    let idx = 0;
    for (const prefabId of prefabs) {
      for (const rotDeg of rotations) {
        const cx = 10 + (idx % 4) * 9;
        const cy = 10 + Math.floor(idx / 4) * 12;
        idx += 1;
        const spawnedIds = store.spawnTerrainPrefab(prefabId, {
          center: { x: cx, y: cy },
          rotDeg,
        });
        const allTerrain = store.getState().terrain;
        const parts = spawnedIds.map(
          (id) => allTerrain.find((t) => t.id === id)!
        );
        const ramp = parts.find((p) => isWalkableRampPiece(p))!;
        const sibling = parts.find((p) => p.id !== ramp.id)!;
        assert.ok(ramp && sibling, `Missing ramp/sibling on ${prefabId}`);

        const upslope = computeRampUpslopeVector(ramp, allTerrain);
        assert.ok(
          Math.abs(Math.hypot(upslope.x, upslope.y) - 1) < 1e-6,
          "Expected unit-length upslope vector"
        );

        const rampC = polygonCentroid(ramp.points);
        const sibC = polygonCentroid(sibling.points);
        const dotToSibling =
          upslope.x * (sibC.x - rampC.x) + upslope.y * (sibC.y - rampC.y);
        assert.ok(
          dotToSibling > 0,
          `Expected dot(upslope, siblingCentroid - rampCentroid) > 0 on ${prefabId} rot=${rotDeg}, got ${dotToSibling}`
        );

        // Identify shared crest edge (minimum midpoint distance to sibling platform)
        let crestA = ramp.points[0];
        let crestB = ramp.points[1];
        let minMidDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < ramp.points.length; i++) {
          const a = ramp.points[i];
          const b = ramp.points[(i + 1) % ramp.points.length];
          const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
          const d = pointInPolygon(mid, sibling.points)
            ? 0
            : distanceToPolygonEdges(mid, sibling.points);
          if (d < minMidDist) {
            minMidDist = d;
            crestA = a;
            crestB = b;
          }
        }
        const crestLen = distance2D(crestA, crestB);
        const crestUnit = {
          x: (crestB.x - crestA.x) / crestLen,
          y: (crestB.y - crestA.y) / crestLen,
        };
        const dotCrest =
          upslope.x * crestUnit.x + upslope.y * crestUnit.y;
        assert.ok(
          Math.abs(dotCrest) < 0.05,
          `Expected upslope perpendicular to shared crest edge (|dot| < 0.05) on ${prefabId} rot=${rotDeg}, got ${dotCrest}`
        );
      }
    }

    // Verify all walkable compound ramps generated on a full battlefield also orient strictly upslope
    const gen = generateVerifiedBattlefield({
      board: { width: 48, height: 48 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 11,
      anchorClaimNoMansLandObjectives: true,
      ruleset: v1_0Ruleset,
    });
    const genRamps = gen.terrain.filter(
      (p) => isWalkableRampPiece(p) && Boolean(p.compoundId)
    );
    assert.ok(genRamps.length >= 2, "Expected generated battlefield to include compound ramps");
    for (const ramp of genRamps) {
      const siblings = gen.terrain.filter(
        (o) => o.id !== ramp.id && o.compoundId === ramp.compoundId
      );
      if (siblings.length === 0) continue;
      siblings.sort((a, b) => b.floorZ - a.floorZ);
      const sibling = siblings[0];
      const upslope = computeRampUpslopeVector(ramp, gen.terrain);
      const rampC = polygonCentroid(ramp.points);
      const sibC = polygonCentroid(sibling.points);
      const dotToSibling =
        upslope.x * (sibC.x - rampC.x) + upslope.y * (sibC.y - rampC.y);
      assert.ok(
        dotToSibling > 0,
        `Expected generated ramp ${ramp.label} upslope vector to point onto platform`
      );
    }
  });
});
