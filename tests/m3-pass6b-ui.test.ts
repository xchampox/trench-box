import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CanvasRenderContext } from "../src/engine/canvas/canvasTypes";
import { drawBotPreviewOverlay } from "../src/engine/canvas/drawOverlays";
import {
  computeRampUpslopeVector,
  drawTerrainPiece,
  isWalkableRampPiece,
} from "../src/engine/canvas/drawTerrain";
import { getAwaitingSide } from "../src/engine/matchLoop";
import { EngineStore } from "../src/engine/state";
import type { Point2D } from "../src/engine/types";
import {
  APP_VERSION,
  APP_VERSION_BADGE_TEXT,
  applyMatchAction,
  buildBotActionOverlaySpec,
  buildBugReportBundle,
  buildBugReportFilename,
  buildGitHubIssueUrl,
  chooseNextMatchAction,
  CLAIM_NO_MANS_LAND_SCENARIO,
  describeReactionChoices,
  GITHUB_ISSUES_NEW_URL,
  MemoizedAiPreviewCache,
  RULES_VERSION,
  serializeBugReportBundle,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  buildFuzzInitialMatch,
  computeDefaultMaxMatchPackets,
} from "../src/rulesets/v1_0/matchFuzzer";
import {
  computeDarkStepperBoundsState,
  stepDarkStepperValue,
} from "../src/ui/combatPanel";
import { computeClampedBugPopoverPosition } from "../src/ui/topBar";

interface RecordedStrokePath {
  points: Point2D[];
  strokeStyle: string;
}

function createRecordingMockCanvas2D(): {
  ctx: CanvasRenderingContext2D;
  paths: RecordedStrokePath[];
  strokeCount: number;
  fillCount: number;
} {
  const paths: RecordedStrokePath[] = [];
  let currentSubpath: Point2D[] = [];
  let currentAllSubpaths: Point2D[][] = [];
  const state = {
    strokeCount: 0,
    fillCount: 0,
  };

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
    beginPath(): void {
      currentSubpath = [];
      currentAllSubpaths = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      if (currentSubpath.length > 0) {
        currentAllSubpaths.push(currentSubpath);
      }
      currentSubpath = [{ x, y }];
    },
    lineTo(x: number, y: number): void {
      currentSubpath.push({ x, y });
    },
    arc(): void {},
    arcTo(): void {},
    ellipse(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    rect(): void {},
    fillRect(): void {
      state.fillCount += 1;
    },
    strokeRect(): void {
      state.strokeCount += 1;
    },
    clearRect(): void {},
    clip(): void {},
    fill(): void {
      state.fillCount += 1;
    },
    stroke(): void {
      state.strokeCount += 1;
      const all =
        currentSubpath.length > 0
          ? [...currentAllSubpaths, currentSubpath]
          : [...currentAllSubpaths];
      const color =
        typeof mock.strokeStyle === "string" ? mock.strokeStyle : "";
      for (const pts of all) {
        if (pts.length >= 2) {
          paths.push({ points: pts, strokeStyle: color });
        }
      }
    },
    setLineDash(): void {},
    getLineDash(): number[] {
      return [];
    },
    createRadialGradient() {
      return { addColorStop(): void {} };
    },
    createLinearGradient() {
      return { addColorStop(): void {} };
    },
    measureText(text: string): TextMetrics {
      return { width: text.length * 6 } as TextMetrics;
    },
    fillText(): void {},
    strokeText(): void {},
    translate(): void {},
    rotate(): void {},
    scale(): void {},
    setTransform(): void {},
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    paths,
    get strokeCount() {
      return state.strokeCount;
    },
    get fillCount() {
      return state.fillCount;
    },
  };
}

function makeRenderContext(store: EngineStore, pxPerInch = 20): CanvasRenderContext {
  const offsetX = 60;
  const offsetY = 60;
  return {
    store,
    callbacks: {},
    cssWidth: 1080,
    cssHeight: 920,
    pxPerInch,
    dragState: null,
    hovered: null,
    hoveredVertex: null,
    lastCursorWorld: null,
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

describe("M3 Pass 6B-2 — Interactive Sparring Bot Preview, Bug Replay Exporter & Cap Hardening", () => {
  it("1. builds compact <25KB seeded Bug Replay JSON (omitting static terrain bloat) and <1,000-char GitHub Issue URLs", () => {
    const bundleInit = buildFuzzInitialMatch({
      seed: 707,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      boardSize: 36,
      southPresetId: "new_antioch_800",
      northPresetId: "court_pride_800",
    });

    // Advance 30 AI packets into active Turn 1 play so actionLog, units, and combatLog are populated
    let state = structuredClone(bundleInit.initialState);
    state.matchConfig!.controllers = { south: "human", north: "ai" };
    for (let i = 0; i < 30 && state.scenarioState?.phase !== "game_over"; i++) {
      const side = getAwaitingSide(state, v1_0Ruleset);
      if (!side) break;
      const dec = chooseNextMatchAction(state, side);
      const res = applyMatchAction(state, dec.packet);
      if (!res.ok) break;
      state = res.state;
    }

    assert.ok(state.terrain.length >= 10, "Seeded match should have generated terrain on board");
    assert.ok((state.actionLog?.length ?? 0) >= 10, "Mid-match state should have non-empty actionLog");

    const bugBundle = buildBugReportBundle(
      state,
      "Bot hesitated before firing sniper rifle on Turn 1"
    );
    assert.equal(bugBundle.appVersion, APP_VERSION);
    assert.equal(bugBundle.rulesVersion, RULES_VERSION);
    assert.equal(APP_VERSION_BADGE_TEXT, "v0.1-alpha • Rules v1.1");
    assert.equal(bugBundle.seed, 707);
    assert.equal(bugBundle.note, "Bot hesitated before firing sniper rifle on Turn 1");
    assert.equal(
      bugBundle.customTerrain,
      undefined,
      "Seeded match bug replay must omit bulky static generated terrain vertex arrays"
    );
    assert.ok(bugBundle.actionLog.length >= 10);
    assert.ok(bugBundle.unitsSnapshot.length > 0);
    assert.ok(bugBundle.combatLogTail.length <= 25);

    const serialized = serializeBugReportBundle(bugBundle);
    const parsed = JSON.parse(serialized) as typeof bugBundle;
    assert.equal(parsed.seed, 707);
    assert.equal(parsed.note, bugBundle.note);
    assert.ok(
      Buffer.byteLength(serialized, "utf8") < 25 * 1024,
      `Expected serialized mid-match bug replay < 25 KB, got ${Buffer.byteLength(serialized, "utf8")} bytes`
    );

    const filename = buildBugReportFilename(bugBundle);
    assert.match(filename, /^trench-box-bug-seed707-t\d+\.json$/);

    const ghUrl = buildGitHubIssueUrl(bugBundle);
    assert.ok(ghUrl.startsWith(GITHUB_ISSUES_NEW_URL));
    assert.ok(
      ghUrl.length < 1000,
      `Expected GitHub Issue URL < 1,000 chars (no 414 URI Too Long risk), got ${ghUrl.length}`
    );
    assert.equal(ghUrl.includes("unitsSnapshot"), false);
    assert.equal(ghUrl.includes("actionLog"), false);

    // Unseeded Sandbox mode SHOULD include customTerrain when terrain exists
    const sandboxStore = new EngineStore(v1_0Ruleset);
    sandboxStore.spawnTerrainPrefab("barbed_wire_roll", { center: { x: 18, y: 18 } });
    const sandboxBug = buildBugReportBundle(sandboxStore.getState(), "Sandbox wire test");
    assert.equal(sandboxBug.seed, null);
    assert.equal(sandboxBug.phase, "sandbox");
    assert.ok((sandboxBug.customTerrain?.length ?? 0) > 0);
    assert.match(buildBugReportFilename(sandboxBug), /^trench-box-bug-sandbox-t\d+\.json$/);
  });

  it("2. memoizes AI preview strictly once per state revision without mutating state, supports Ctrl+Z Undo, and Auto-Deploy Bot cleanly reaches Turn 1", () => {
    // Blank Sandbox boot invariant
    const store = new EngineStore(v1_0Ruleset);
    store.registerScenarioHooks(CLAIM_NO_MANS_LAND_SCENARIO.buildLifecycleHooks());
    assert.equal(Object.keys(store.getState().units).length, 0);
    assert.equal(store.getState().terrain.length, 0);
    assert.equal(store.getState().matchConfig ?? null, null);

    const cache = new MemoizedAiPreviewCache();
    assert.equal(cache.getPreview(store), null);
    assert.equal(cache.getComputeCount(), 0);

    // Load a deterministic match with both sides set to AI so Auto-Deploy Bot drives all deployment steps
    const initBundle = buildFuzzInitialMatch({
      seed: 808,
      archetype: "trench_lines",
      symmetry: "rotational_180",
      boardSize: 36,
      southPresetId: "new_antioch_800",
      northPresetId: "heretic_legion_800",
    });
    const matchState = structuredClone(initBundle.initialState);
    matchState.matchConfig!.controllers = { south: "ai", north: "ai" };
    store.replaceMatchState(matchState);

    const beforeJson = JSON.stringify(store.getState());

    // Simulate 20 consecutive 60fps canvas render/mousemove reads — must compute ONCE and never mutate state
    const firstPreview = cache.getPreview(store);
    assert.ok(firstPreview, "Expected pending AI preview for AI-controlled awaitingSide");
    for (let i = 0; i < 20; i++) {
      const again = cache.getPreview(store);
      assert.strictEqual(again, firstPreview, "Memoized preview must return identical cached instance");
    }
    assert.equal(cache.getComputeCount(), 1, "AI preview must be computed strictly once per state revision");
    assert.equal(
      JSON.stringify(store.getState()),
      beforeJson,
      "Reading AI preview must NEVER mutate MatchState"
    );

    // Confirm single preview action (Space) -> advances state & pushes Undo snapshot
    const confirmRes = cache.confirmCurrentPreview(store);
    assert.equal(confirmRes.ok, true);
    assert.notEqual(JSON.stringify(store.getState()), beforeJson);
    assert.equal(store.canUndo(), true);

    // Ctrl+Z Undo restores exact pre-confirmation state and invalidates cached preview cleanly
    store.undo();
    assert.equal(JSON.stringify(store.getState()), beforeJson);
    const afterUndoPreview = cache.getPreview(store);
    assert.ok(afterUndoPreview);
    assert.deepEqual(afterUndoPreview.decision.packet, firstPreview.decision.packet);

    // Confirm DZ roll-off (if active) and verify Auto-Deploy Bot cleanly finishes AI deployment into Turn 1 Initiative
    const autoRes = cache.autoDeployBotSteps(store);
    assert.equal(autoRes.ok, true);
    assert.ok(autoRes.stepsApplied >= 2, `Expected multiple AI deploy steps, got ${autoRes.stepsApplied}`);
    assert.equal(
      autoRes.finalPhase,
      "initiative",
      `Expected Auto-Deploy Bot to finish deployment into Turn 1 initiative, got ${autoRes.finalPhase}`
    );
    assert.equal(store.getState().scenarioState?.phase, "initiative");

    // Switching the awaiting side to Human mid-match clears AI preview immediately
    const awaiting = cache.getPreview(store)?.awaitingSide;
    assert.ok(awaiting === "south" || awaiting === "north");
    store.setSideController(awaiting, "human");
    assert.equal(cache.getPreview(store), null, "Switching awaiting side to Human must clear AI preview");

    // Switching back to AI restores preview and renders Bot Canvas Overlay without error
    store.setSideController(awaiting, "ai");
    const restoredPreview = cache.getPreview(store);
    assert.ok(restoredPreview);
    const mockCanvas = createRecordingMockCanvas2D();
    drawBotPreviewOverlay(makeRenderContext(store), mockCanvas.ctx, restoredPreview.overlay);

    // Also render explicit Move & Attack overlay specs (including BLAST radius circle)
    const southUnit = store.getState().rosters.south.profiles[0];
    const northUnit = store.getState().rosters.north.profiles[0];
    const moveOverlay = buildBotActionOverlaySpec(store.getState(), v1_0Ruleset, {
      packet: {
        type: "move_unit",
        side: "south",
        unitId: southUnit.id,
        mode: "move",
        x: 18,
        y: 12,
      },
      reason: "Advance toward central objective",
    });
    assert.ok((moveOverlay.pathPoints?.length ?? 0) >= 2);
    assert.ok(moveOverlay.ghostPose);
    drawBotPreviewOverlay(makeRenderContext(store), mockCanvas.ctx, moveOverlay);
    assert.ok(mockCanvas.strokeCount > 0);

    // Verify pendingReaction choice builder produces executable resolve_reaction packets
    store.applyMatchStateMutation((draft) => {
      draft.units[northUnit.id].markers.sin = 3;
      draft.pendingReaction = {
        id: "rx_test_perv",
        kind: "perversion_sin_strip",
        awaitingSide: "south",
        actorUnitId: southUnit.id,
        targetUnitId: northUnit.id,
        payload: { incomingBlood: 2, currentSin: 3, maxRemovable: 2 },
      };
    });
    const rxPrompt = describeReactionChoices(store.getState(), v1_0Ruleset);
    assert.ok(rxPrompt);
    assert.equal(rxPrompt.kind, "perversion_sin_strip");
    assert.equal(rxPrompt.choices.length, 3); // strip 2, strip 1, strip 0
    assert.equal(rxPrompt.choices[0].packet.type, "resolve_reaction");
    assert.equal(rxPrompt.choices[0].packet.sinToStrip, 2);
  });

  it("3. scales default maxMatchPackets dynamically above 600 for 14+ unit warbands and strokes ramp chevrons strictly upslope", () => {
    assert.equal(computeDefaultMaxMatchPackets(8), 600);
    assert.equal(computeDefaultMaxMatchPackets(12), 600);
    assert.equal(computeDefaultMaxMatchPackets(13), 600);
    assert.equal(computeDefaultMaxMatchPackets(14), 630);
    assert.ok(computeDefaultMaxMatchPackets(14) > 600);
    assert.equal(computeDefaultMaxMatchPackets(20), 900);

    // Verify walkable ramp chevron strokes in drawTerrainPiece point strictly along +upslope (not 90° sideways)
    const store = new EngineStore(v1_0Ruleset);
    for (const rotDeg of [0, 90, 180, 42]) {
      store.clearTable();
      const ids = store.spawnTerrainPrefab("earthwork_artillery_berm", {
        center: { x: 24, y: 24 },
        rotDeg,
      });
      const terrain = store.getState().terrain;
      const ramp = ids
        .map((id) => terrain.find((t) => t.id === id)!)
        .find((p) => isWalkableRampPiece(p))!;
      assert.ok(ramp);

      const upslope = computeRampUpslopeVector(ramp, terrain, { x: 24, y: 24 });
      // Screen-space Y is flipped relative to world Y
      const screenUp = { x: upslope.x, y: -upslope.y };

      const rec = createRecordingMockCanvas2D();
      drawTerrainPiece(
        makeRenderContext(store, 20),
        rec.ctx,
        ramp,
        false,
        false,
        false,
        false,
        terrain,
        "clean",
        true,
        store.getState()
      );

      // Find the ochre/amber V-chevron strokes (3-point polylines: L -> Tip -> R)
      const chevrons = rec.paths.filter(
        (p) =>
          p.points.length === 3 &&
          p.strokeStyle.includes("228, 182, 92")
      );
      assert.ok(
        chevrons.length >= 1,
        `Expected >=1 ochre ramp chevron stroke at rot=${rotDeg}`
      );
      for (const ch of chevrons) {
        const [pL, pTip, pR] = ch.points;
        const midBase = { x: (pL.x + pR.x) * 0.5, y: (pL.y + pR.y) * 0.5 };
        const vx = pTip.x - midBase.x;
        const vy = pTip.y - midBase.y;
        const vLen = Math.hypot(vx, vy);
        assert.ok(vLen > 1, "Chevron apex vector must be non-degenerate");
        const cosAlign = (vx / vLen) * screenUp.x + (vy / vLen) * screenUp.y;
        assert.ok(
          cosAlign > 0.99,
          `Expected ramp chevron tip to align strictly with +upslope (cos>0.99) at rot=${rotDeg}, got cos=${cosAlign.toFixed(4)}`
        );
      }
    }
  });

  it("4. clamps Report Bug popover inside viewport for left-edge and right-edge triggers and disables dark stepper arrows at min/max bounds", () => {
    // Left-edge trigger (x = 10) -> must clamp left >= 12 instead of clipping off left edge
    const leftEdgePos = computeClampedBugPopoverPosition({
      anchorRect: { top: 6, bottom: 32, left: 10, right: 110 },
      popoverWidth: 320,
      popoverHeight: 220,
      viewportWidth: 1920,
      viewportHeight: 1080,
    });
    assert.equal(leftEdgePos.left, 12);
    assert.equal(leftEdgePos.top, 38);

    // Right-edge trigger (x = 1900) -> must clamp left <= viewportWidth - popoverWidth - 12
    const rightEdgePos = computeClampedBugPopoverPosition({
      anchorRect: { top: 6, bottom: 32, left: 1800, right: 1900 },
      popoverWidth: 320,
      popoverHeight: 220,
      viewportWidth: 1920,
      viewportHeight: 1080,
    });
    assert.equal(rightEdgePos.left, 1580);
    assert.ok(rightEdgePos.left + 320 <= 1920 - 12);

    // Extreme right-edge trigger (right = 1916) -> clamps strictly to 1920 - 320 - 12 = 1588
    const extremeRightPos = computeClampedBugPopoverPosition({
      anchorRect: { top: 6, bottom: 32, left: 1820, right: 1916 },
      popoverWidth: 320,
      popoverHeight: 220,
      viewportWidth: 1920,
      viewportHeight: 1080,
    });
    assert.equal(extremeRightPos.left, 1588);

    // Bottom-edge trigger -> clamps vertically inside viewportHeight - 12
    const bottomEdgePos = computeClampedBugPopoverPosition({
      anchorRect: { top: 1030, bottom: 1060, left: 1600, right: 1700 },
      popoverWidth: 320,
      popoverHeight: 220,
      viewportWidth: 1920,
      viewportHeight: 1080,
    });
    assert.equal(bottomEdgePos.top, 1080 - 220 - 12);

    // Dark stepper boundary dimming states: 0/0, 0/2, 2/2
    const emptyPool = computeDarkStepperBoundsState(0, 0, 0);
    assert.equal(emptyPool.locked, true);
    assert.equal(emptyPool.decDisabled, true);
    assert.equal(emptyPool.incDisabled, true);

    const atMin = computeDarkStepperBoundsState(0, 0, 2);
    assert.equal(atMin.locked, false);
    assert.equal(atMin.decDisabled, true);
    assert.equal(atMin.incDisabled, false);

    const atMax = computeDarkStepperBoundsState(2, 0, 2);
    assert.equal(atMax.locked, false);
    assert.equal(atMax.decDisabled, false);
    assert.equal(atMax.incDisabled, true);

    // Stepper increments/decrements clamp strictly within [min, max]
    assert.equal(stepDarkStepperValue(0, -1, 0, 2, 1), 0);
    assert.equal(stepDarkStepperValue(0, 1, 0, 2, 1), 1);
    assert.equal(stepDarkStepperValue(2, 1, 0, 2, 1), 2);
    assert.equal(stepDarkStepperValue(-6, -1, -6, 6, 1), -6);
    assert.equal(stepDarkStepperValue(6, 1, -6, 6, 1), 6);
  });
});
