import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { CanvasRenderContext } from "../src/engine/canvas/canvasTypes";
import {
  getFrameOverlayPillRects,
  screenRectsOverlap,
} from "../src/engine/canvas/labelDecollision";
import { drawScoutGhostsOverlay } from "../src/engine/canvas/overlays/drawScoutGhosts";
import {
  CUTAWAY_GROUND_WALL_STUMP_Z,
  DEFAULT_INSPECTOR_3D_CAMERA,
  extractInspectableCompound,
  isPieceCutawayGhosted,
  renderPieceInspector3D,
  resolveCutawayEffectiveVerticalBounds,
  resolveUnit3DCylinderSpec,
  subdivideVerticalWallQuad,
  WALL_QUAD_SUBDIVISION_MAX_INCHES,
} from "../src/engine/canvas/pieceInspector3d";
import type { ScoutGhostPose } from "../src/engine/canvas/scoutGhosts";
import {
  areBaseAndPolygonOverlapping2D,
  distance2D,
} from "../src/engine/geometry";
import { EngineStore } from "../src/engine/state";
import type { MatchState, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  buildScoutCanvasOverlayBundle,
  computeScoutBidirectionalTrades,
  resolveLockedChargeDestination,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { ScoutGhostPill } from "../src/ui/scoutGhostPill";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function makeRectPoly(
  x: number,
  y: number,
  w: number,
  h: number
): Array<{ x: number; y: number }> {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeUnitProfile(input: {
  id: string;
  side: "south" | "north";
  code: string;
  name: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  keywords?: string[];
  factionId?: string;
  baseMm?: number;
  silhouetteHeight?: number;
  move?: number;
}): UnitProfile {
  const eqIds = input.equipmentIds ?? ["eq_boltactionrifle"];
  const upIds = input.upgradeIds ?? [];
  const kws = input.keywords ?? ["HERETIC"];
  return {
    id: input.id,
    side: input.side,
    code: input.code,
    name: input.name,
    unitType: "Trooper",
    ...(input.factionId ? { factionId: input.factionId } : {}),
    base: { kind: "round", mm: input.baseMm ?? 32 },
    silhouetteHeight: input.silhouetteHeight ?? 1.5,
    move: input.move ?? 6,
    fly: false,
    rangedDice: 1,
    meleeDice: 1,
    armour: 0,
    stats: { rangedDice: 1, meleeDice: 1, armour: 0 },
    keywords: kws,
    auras: [],
    loadout: {
      equipment: eqIds.map((eqId) => ({
        id: eqId,
        name: v1_0Ruleset.catalog.equipment[eqId]?.name ?? eqId,
      })),
      upgrades: upIds.map((upId) => ({
        id: upId,
        name: v1_0Ruleset.catalog.upgrades[upId]?.name ?? upId,
      })),
      abilities: [],
      keywords: kws.map((k) => ({ id: k, name: k })),
      advancements: [],
      injuries: [],
    },
  };
}

function makeBaseMatchState(input: {
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  units: MatchState["units"];
  terrain?: TerrainPiece[];
  southFaction?: string;
  northFaction?: string;
}): MatchState {
  return {
    schemaVersion: 1,
    rulesetId: v1_0Ruleset.id,
    board: { width: 36, height: 36 },
    turn: 1,
    maxTurns: 4,
    activeSide: "south",
    activeActivation: null,
    pendingReaction: null,
    matchConfig: {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 108,
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      controllers: { south: "human", north: "ai" },
    },
    scenarioState: {
      scenarioId: "claim_no_mans_land",
      phase: "activation",
      turn: 1,
      maxTurns: 4,
      activatedUnitIds: [],
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
    },
    vp: { south: 0, north: 0 },
    deedsVp: { south: 0, north: 0 },
    sidePools: { south: {}, north: {} },
    deploymentZones: [],
    terrain: input.terrain ?? [],
    scenarioMarkers: [],
    rosters: {
      south: {
        name: "South Force",
        ...(input.southFaction ? { faction: input.southFaction } : {}),
        profiles: input.southProfiles,
      },
      north: {
        name: "North Force",
        ...(input.northFaction ? { faction: input.northFaction } : {}),
        profiles: input.northProfiles,
      },
    },
    units: input.units,
    rollLog: [],
    combatLog: [],
    actionLog: [],
    note: "",
  };
}

function createMock2DCtx(recordedTexts?: string[]): CanvasRenderingContext2D {
  return {
    save: () => {},
    restore: () => {},
    setTransform: () => {},
    translate: () => {},
    rotate: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    arcTo: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    setLineDash: () => {},
    fill: () => {},
    stroke: () => {},
    strokeText: () => {},
    fillText: (t: string) => {
      recordedTexts?.push(t);
    },
    measureText: (t: string) => ({ width: t.length * 5.8 }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
  } as unknown as CanvasRenderingContext2D;
}

class MiniClassList {
  private set = new Set<string>();
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n);
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
  toString(): string {
    return Array.from(this.set).join(" ");
  }
}

class MiniElement {
  tagName: string;
  id = "";
  classList = new MiniClassList();
  attributes = new Map<string, string>();
  children: MiniElement[] = [];
  innerHTML = "";
  textContent = "";

  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
  }
  set className(val: string) {
    this.classList = new MiniClassList();
    for (const tok of val.split(/\s+/).filter(Boolean)) {
      this.classList.add(tok);
    }
  }
  get className(): string {
    return this.classList.toString();
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  appendChild(child: MiniElement): MiniElement {
    this.children.push(child);
    return child;
  }
  addEventListener(): void {}
  querySelector(): null {
    return null;
  }
}

function withMiniDom<T>(fn: () => T): T {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new MiniElement(tag),
  };
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
  }
}

describe("M7F.8 — Deliverable 1: RAW v1.1 Single-Target Charge 0.00\" Base-Contact Rim-Sliding", () => {
  it("slides continuously along a single target's 0.00\" contact ring, enforces exact firstContactCost + arcCost budgets, clamps against walls/trench rims, and keeps center-click default parity", () => {
    const charger = makeUnitProfile({
      id: "s_chg",
      side: "south",
      code: "SC",
      name: "South Charger",
      baseMm: 32,
      equipmentIds: ["eq_trenchclub"],
    });
    const target = makeUnitProfile({
      id: "n_tgt",
      side: "north",
      code: "NT",
      name: "North Target",
      baseMm: 32,
      equipmentIds: ["eq_boltactionrifle"],
    });

    const openState = makeBaseMatchState({
      southProfiles: [charger],
      northProfiles: [target],
      units: {
        s_chg: { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] },
        n_tgt: { x: 18, y: 16, z: 0, rot: 180, markers: {}, flags: [] },
      },
    });

    // 1. Deterministic center-click / omitted desiredPos default parity (0.00" initial shortest-route contact South of target)
    const defaultNoDesired = resolveLockedChargeDestination({
      state: openState,
      ruleset: v1_0Ruleset,
      chargerId: "s_chg",
      targetUnitId: "n_tgt",
      chargeBudget: 10,
    });
    const defaultCenterClick = resolveLockedChargeDestination({
      state: openState,
      ruleset: v1_0Ruleset,
      chargerId: "s_chg",
      targetUnitId: "n_tgt",
      chargeBudget: 10,
      desiredPos: { x: 18, y: 16 },
    });
    assert.equal(defaultNoDesired.ok, true);
    assert.equal(defaultNoDesired.chargeSucceeded, true);
    assert.equal(defaultNoDesired.isRimSlide, false);
    assert.equal(defaultNoDesired.slidArcCost, 0);
    assert.ok(defaultNoDesired.gapToTarget3D <= 0.08);
    assert.equal(defaultCenterClick.landingPos.x, defaultNoDesired.landingPos.x);
    assert.equal(defaultCenterClick.landingPos.y, defaultNoDesired.landingPos.y);
    assert.equal(defaultCenterClick.isRimSlide, false);

    const firstContactCost = defaultNoDesired.spentInches;
    assert.ok(
      firstContactCost > 2.5 && firstContactCost < 3.1,
      `Expected ~2.74" first contact cost for 32mm bases 4" apart, got ${firstContactCost}"`
    );

    // 2. Single-target continuous 0.00" rim-slide with leftover Charge movement (drag East of target with 0 other enemies!)
    const slideEast = resolveLockedChargeDestination({
      state: openState,
      ruleset: v1_0Ruleset,
      chargerId: "s_chg",
      targetUnitId: "n_tgt",
      chargeBudget: 10,
      desiredPos: { x: 20.5, y: 16.0 },
    });
    assert.equal(slideEast.ok, true);
    assert.equal(slideEast.chargeSucceeded, true);
    assert.equal(slideEast.isRimSlide, true);
    assert.equal(slideEast.isRimSlideMultiCharge, false);
    assert.ok(
      slideEast.gapToTarget3D <= 0.08,
      `Single-target rim slide must remain in 0.00" base contact, got gap ${slideEast.gapToTarget3D}"`
    );
    assert.ok(
      slideEast.landingPos.x > 19.1 && Math.abs(slideEast.landingPos.y - 16.0) < 0.15,
      `Expected East rim landing near (19.26, 16.0), got (${slideEast.landingPos.x}, ${slideEast.landingPos.y})`
    );
    // Exact arc distance check: quarter circle of radius ~1.26" is ~1.98"
    const expectedQuarterArc = (2 * (32 / 25.4 / 2)) * (Math.PI / 2);
    assert.ok(
      Math.abs((slideEast.slidArcCost ?? 0) - expectedQuarterArc) <= 0.15,
      `Expected quarter-ring arc cost ~${expectedQuarterArc.toFixed(2)}", got ${slideEast.slidArcCost}"`
    );
    assert.ok(
      Math.abs(
        slideEast.spentInches -
          ((slideEast.firstContactCost ?? 0) + (slideEast.slidArcCost ?? 0))
      ) <= 0.03,
      "Total Charge spentInches must equal firstContactCost + slidArcCost"
    );
    assert.ok(
      (slideEast.evalPath?.clampedPath.length ?? 0) >= 4,
      "Merged rim-slide evalPath must include curved contact-ring waypoints"
    );

    // 3. Budget-clamped rim-slide: give only +1.0" leftover budget beyond firstContactCost and drag 180° behind target
    const tightBudget = Number((firstContactCost + 1.0).toFixed(2));
    const slideTight = resolveLockedChargeDestination({
      state: openState,
      ruleset: v1_0Ruleset,
      chargerId: "s_chg",
      targetUnitId: "n_tgt",
      chargeBudget: tightBudget,
      desiredPos: { x: 18.2, y: 18.5 },
    });
    assert.equal(slideTight.ok, true);
    assert.equal(slideTight.chargeSucceeded, true);
    assert.equal(slideTight.isRimSlide, true);
    assert.ok(
      slideTight.spentInches <= tightBudget + 0.02,
      `Budget-clamped rim slide must not exceed ${tightBudget}", got ${slideTight.spentInches}"`
    );
    assert.ok(
      slideTight.spentInches >= tightBudget - 0.12,
      `Budget-clamped rim slide should consume nearly all remaining budget (${tightBudget}"), got ${slideTight.spentInches}"`
    );
    assert.ok(
      slideTight.gapToTarget3D <= 0.08,
      "Budget-clamped rim slide must stay flush on 0.00\" contact ring"
    );
    assert.ok(
      slideTight.landingPos.y < 16.0,
      "With only 1.0\" leftover budget, charger cannot wrap past 90° to the North side"
    );

    // 4. Obstacle/wall clamping along the contact ring: place an impassable wall directly East of target
    const eastWall: TerrainPiece = {
      id: "wall_east_block",
      label: "East Masonry Wall",
      presetId: "landmark",
      points: makeRectPoly(19.1, 15.6, 1.0, 2.0),
      floorZ: 0,
      blockingZ: 4.0,
      tags: ["impassable", "blocking", "wall"],
      partRole: "wall",
      locked: true,
    };
    const wallState = makeBaseMatchState({
      southProfiles: [charger],
      northProfiles: [target],
      terrain: [eastWall],
      units: {
        s_chg: { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] },
        n_tgt: { x: 18, y: 16, z: 0, rot: 180, markers: {}, flags: [] },
      },
    });
    const slideBlockedByWall = resolveLockedChargeDestination({
      state: wallState,
      ruleset: v1_0Ruleset,
      chargerId: "s_chg",
      targetUnitId: "n_tgt",
      chargeBudget: 12,
      desiredPos: { x: 20.5, y: 16.2 },
    });
    assert.equal(slideBlockedByWall.ok, true);
    assert.equal(slideBlockedByWall.chargeSucceeded, true);
    assert.ok(slideBlockedByWall.gapToTarget3D <= 0.08);
    assert.equal(
      areBaseAndPolygonOverlapping2D(
        { center: slideBlockedByWall.landingPos, rot: 0, base: charger.base },
        eastWall.points,
        1e-3
      ),
      false,
      "Rim slide must clamp cleanly before overlapping an impassable wall along the contact ring"
    );
    assert.ok(
      slideBlockedByWall.landingPos.y < 15.6,
      "Charger clamped by East wall must stop South of the wall face"
    );
  });
});

describe("M7F.8 — Deliverable 2: 3D Piece Inspector Down Cage, Wall Subdivision, Occlusion X-Ray & 1.4\" Wall-Stump Cutaway", () => {
  it("clamps ground walls to 1.4\" stumps while ghosting upper floors, subdivides >1.25\" walls to occlude behind-wall cylinders, exposes Down standing-reference cages, and de-collides 3D opening pills", () => {
    const compoundTerrain: TerrainPiece[] = [
      {
        id: "r_floor",
        label: "Ruin Floor",
        compoundId: "cmp_m7f8",
        compoundLabel: "Citadel Ruin",
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover"],
        locked: true,
        points: makeRectPoly(10, 10, 8, 6),
      },
      {
        // Long 6.0" front wall along South edge (y = 10..10.5)
        id: "r_long_wall",
        label: 'South Masonry Wall (5.5")',
        compoundId: "cmp_m7f8",
        compoundLabel: "Citadel Ruin",
        presetId: "landmark",
        partRole: "wall",
        floorZ: 0,
        blockingZ: 5.5,
        tags: ["impassable", "blocking", "wall"],
        locked: true,
        points: makeRectPoly(10, 10, 6.0, 0.5),
      },
      {
        // Ground window sill (1.0" < 1.4" stump, must stay intact in Cutaway)
        id: "r_sill",
        label: 'Window Sill (0"→1.0")',
        compoundId: "cmp_m7f8",
        compoundLabel: "Citadel Ruin",
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "non_standable"],
        locked: true,
        points: makeRectPoly(16.0, 10, 1.5, 0.5),
      },
      {
        // Adjacent breach right next to the window sill to stress 3D pill de-collision
        id: "r_breach",
        label: "Ground Breach",
        compoundId: "cmp_m7f8",
        compoundLabel: "Citadel Ruin",
        presetId: "ruin",
        partRole: "breach",
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        locked: true,
        points: makeRectPoly(17.5, 10, 0.5, 1.5),
      },
      {
        // Overhanging upper loft (undersideZ = 2.75" -> hidden/ghosted in Cutaway)
        id: "r_loft",
        label: 'Upper Loft (+3.0")',
        compoundId: "cmp_m7f8",
        compoundLabel: "Citadel Ruin",
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.75,
        tags: ["elevated"],
        locked: true,
        points: makeRectPoly(10.5, 12.0, 4.5, 3.0),
      },
      {
        // Upper-story parapet wall (floorZ = 3.0 >= 2.0 -> hidden/ghosted in Cutaway)
        id: "r_upper_wall",
        label: 'Upper Story Wall (+3.0"→6.0")',
        compoundId: "cmp_m7f8",
        compoundLabel: "Citadel Ruin",
        presetId: "landmark",
        partRole: "wall",
        floorZ: 3.0,
        blockingZ: 6.0,
        tags: ["impassable", "blocking", "wall"],
        locked: true,
        points: makeRectPoly(10.5, 14.5, 4.5, 0.5),
      },
    ];

    // 1. Cutaway Upper contracts: upper loft & upper wall hidden/ghosted; ground wall clamped to 1.4" stump; 1.0" sill untouched
    assert.equal(CUTAWAY_GROUND_WALL_STUMP_Z, 1.4);
    assert.equal(isPieceCutawayGhosted(compoundTerrain[4]), true);
    assert.equal(isPieceCutawayGhosted(compoundTerrain[5]), true);
    assert.equal(isPieceCutawayGhosted(compoundTerrain[1]), false);

    const wallCutaway = resolveCutawayEffectiveVerticalBounds(
      compoundTerrain[1],
      true
    );
    assert.equal(wallCutaway.isCutawayGhosted, false);
    assert.equal(wallCutaway.isClampedToStump, true);
    assert.equal(wallCutaway.effectiveTopZ, 1.4);

    const wallNormal = resolveCutawayEffectiveVerticalBounds(
      compoundTerrain[1],
      false
    );
    assert.equal(wallNormal.isClampedToStump, false);
    assert.equal(wallNormal.effectiveTopZ, 5.5);

    const sillCutaway = resolveCutawayEffectiveVerticalBounds(
      compoundTerrain[2],
      true
    );
    assert.equal(sillCutaway.isCutawayGhosted, false);
    assert.equal(sillCutaway.isClampedToStump, false);
    assert.equal(sillCutaway.effectiveTopZ, 1.0);

    // 2. Wall-quad subdivision (`> 1.25"` -> `<= 1.25"` sub-quads)
    const subQuads = subdivideVerticalWallQuad(
      { x: 10, y: 10 },
      { x: 16, y: 10 },
      0,
      5.5
    );
    assert.ok(
      subQuads.length >= 5,
      `6.0" wall must subdivide into >= 5 sub-quads at <= 1.25" max length, got ${subQuads.length}`
    );
    for (const sq of subQuads) {
      const segLen = distance2D(sq.points[0], sq.points[1]);
      assert.ok(
        segLen <= WALL_QUAD_SUBDIVISION_MAX_INCHES + 1e-3,
        `Subdivided wall quad length must be <= 1.25", got ${segLen.toFixed(3)}"`
      );
    }

    // 3. Down unit standing-reference cage metadata
    const downUnit = makeUnitProfile({
      id: "u_down",
      side: "south",
      code: "DN",
      name: "Prone Trooper",
      silhouetteHeight: 1.6,
    });
    const standUnit = makeUnitProfile({
      id: "u_behind",
      side: "north",
      code: "BH",
      name: "Behind-Wall Guard",
      silhouetteHeight: 1.5,
    });

    const downSpec = resolveUnit3DCylinderSpec(
      downUnit,
      ["down"],
      0,
      v1_0Ruleset.statusFlags
    );
    assert.equal(downSpec.isDown, true);
    assert.equal(downSpec.hasStandingReferenceCage, true);
    assert.equal(downSpec.standingHeight, 1.6);
    assert.equal(downSpec.effHeight, 0.8);
    assert.equal(downSpec.activeTopZ, 0.8);
    assert.equal(downSpec.referenceCageTopZ, 1.6);

    const standSpec = resolveUnit3DCylinderSpec(
      standUnit,
      [],
      0,
      v1_0Ruleset.statusFlags
    );
    assert.equal(standSpec.isDown, false);
    assert.equal(standSpec.hasStandingReferenceCage, false);

    // 4. Full render: behind-wall cylinder is occluded by nearer 5.5" subdivided wall -> detected in occludedUnitIds,
    //    Down unit paints `↓ DOWN` & reference cage, and 3D aperture + unit labels de-collide cleanly!
    const state = makeBaseMatchState({
      southProfiles: [downUnit],
      northProfiles: [standUnit],
      terrain: compoundTerrain,
      units: {
        // u_behind stands directly behind the 5.5" South wall at (13, 11.4) when viewed from South (yaw = 15°, pitch = 35°)
        u_behind: { x: 13.0, y: 11.4, z: 0, rot: 180, markers: {}, flags: [] },
        // u_down stands near the window sill/breach corner
        u_down: { x: 16.5, y: 11.5, z: 0, rot: 0, markers: {}, flags: ["down"] },
      },
    });
    const compound = extractInspectableCompound({
      state,
      terrainId: "r_long_wall",
    })!;
    assert.ok(compound);

    const texts: string[] = [];
    const summary = renderPieceInspector3D(createMock2DCtx(texts), {
      state,
      ruleset: v1_0Ruleset,
      compound,
      camera: { yawDeg: 15, pitchDeg: 35, zoom: 1.0 },
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: true,
    });

    assert.equal(summary.downReferenceCageCount, 1);
    assert.ok(
      texts.some((t) => t.includes("↓ DOWN")),
      "Down unit cap tag must explicitly render ↓ DOWN"
    );
    assert.ok(
      summary.occludedUnitIds.includes("u_behind"),
      `Unit standing behind 5.5" subdivided wall must be detected for X-Ray occlusion silhouette (occluded: ${summary.occludedUnitIds.join(",")})`
    );

    // Every pair of placed 3D labels (unit `[CODE]` caps + `X-Ray Openings` pills) must be non-overlapping
    assert.ok(
      summary.placedLabels.length >= 4,
      `Expected >= 4 placed 3D labels (2 units + 2 openings), got ${summary.placedLabels.length}`
    );
    for (let i = 0; i < summary.placedLabels.length; i++) {
      for (let j = i + 1; j < summary.placedLabels.length; j++) {
        const a = summary.placedLabels[i];
        const b = summary.placedLabels[j];
        assert.equal(
          screenRectsOverlap(a.rect, b.rect, 0),
          false,
          `3D Inspector labels "${a.text}" and "${b.text}" must not overlap`
        );
      }
    }

    // Strict boundary & 60 FPS checks: 0 catalog/scenario IDs and 0 ctx.filter blur lag in src/engine/
    for (const rel of [
      "src/engine/canvas/pieceInspector3d.ts",
      "src/engine/canvas/scoutGhosts.ts",
      "src/engine/canvas/overlays/drawScoutGhosts.ts",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /(heretic_legion|iron_sultanate|new_antioch|black_grail|trench_pilgrims|fc_court|up_rainingblood|eq_flamethrower|claim_no_mans_land|the_high_ground|supply_raid|relic_hunt|from_below|sin_eater|murad)/i.test(
          src
        ),
        false,
        `${rel} must contain 0 ruleset/faction/item/scenario IDs`
      );
      assert.equal(
        /ctx\.filter\s*=/.test(src),
        false,
        `${rel} must never set ctx.filter (60 FPS orbit constraint)`
      );
    }
  });
});

describe("M7F.8 — Deliverable 3: Merged Bidirectional SCOUT Trade Spokes (→ / ↔ / ←) & Pill-Only No-LoS Threats", () => {
  it("classifies can_shoot_only / mutual_trade / exposed_only with 1 merged spoke per pair and keeps wall-blocked Raining Blood off canvas in indirectNoLosThreats", () => {
    // South focused scout with 12" Pistol (can shoot <=12", cannot shoot 18" rifleman back!)
    const sPistol = makeUnitProfile({
      id: "s_pistol",
      side: "south",
      code: "SP",
      name: "South Pistoleer",
      equipmentIds: ["eq_pistol", "eq_trenchclub"],
    });
    // North Opponent 1: Melee-only clubman 8" away -> s_pistol can shoot, n_melee cannot shoot back -> can_shoot_only (→)
    const nMelee = makeUnitProfile({
      id: "n_melee",
      side: "north",
      code: "NM",
      name: "North Clubman",
      equipmentIds: ["eq_trenchclub"],
    });
    // North Opponent 2: Rifleman 10" away -> both can shoot each other -> mutual_trade (↔)
    const nMutual = makeUnitProfile({
      id: "n_mutual",
      side: "north",
      code: "NX",
      name: "North Rifleman Near",
      equipmentIds: ["eq_boltactionrifle"],
    });
    // North Opponent 3: Rifleman 18" away -> can shoot s_pistol, but out of s_pistol's 12" range -> exposed_only (←)
    const nFarRifle = makeUnitProfile({
      id: "n_far",
      side: "north",
      code: "NF",
      name: "North Rifleman Far",
      equipmentIds: ["eq_boltactionrifle"],
    });
    // North Opponent 4: Sorcerer behind a 6.0" solid wall with Raining Blood (18" No-LoS) -> 0 canvas spokes, pill-only indirectNoLosThreats!
    const nSorcerer = makeUnitProfile({
      id: "n_sorc",
      side: "north",
      code: "SR",
      name: "North Sorcerer",
      factionId: "fc_court_base",
      keywords: ["DEMONIC", "ELITE"],
      equipmentIds: ["eq_trenchclub"],
      upgradeIds: ["up_rainingblood"],
    });

    const solidWall: TerrainPiece = {
      id: "sorc_blocker_wall",
      label: 'Solid Masonry Wall (6.0")',
      presetId: "landmark",
      points: makeRectPoly(22, 16.5, 10, 0.8),
      floorZ: 0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      partRole: "wall",
      locked: true,
    };

    const state = makeBaseMatchState({
      southProfiles: [sPistol],
      northProfiles: [nMelee, nMutual, nFarRifle, nSorcerer],
      northFaction: "fc_court_base",
      terrain: [solidWall],
      units: {
        s_pistol: { x: 18, y: 10, z: 0, rot: 0, markers: {}, flags: [] },
        n_melee: { x: 12, y: 16, z: 0, rot: 180, markers: {}, flags: [] },
        n_mutual: { x: 18, y: 19.5, z: 0, rot: 180, markers: {}, flags: [] },
        n_far: { x: 12, y: 27.5, z: 0, rot: 180, markers: {}, flags: [] },
        n_sorc: {
          x: 27,
          y: 22,
          z: 0,
          rot: 180,
          markers: { sin: 3 },
          flags: [],
        },
      },
    });

    const ghosts = new Map<string, ScoutGhostPose>([
      ["s_pistol", { unitId: "s_pistol", x: 18, y: 11, z: 0, rot: 0, orderIndex: 1 }],
    ]);

    const bundle = buildScoutCanvasOverlayBundle({
      state,
      ruleset: v1_0Ruleset,
      scoutGhosts: ghosts,
      focusedUnitId: "s_pistol",
      hoveredTargetUnitId: "n_mutual",
    });

    const trades = bundle.overlay.tradeSpokes ?? [];
    // Exactly 1 merged spoke per True-LoS opponent (n_melee, n_mutual, n_far) and 0 for wall-blocked n_sorc!
    assert.equal(trades.length, 3);
    const byOpp = new Map(trades.map((t) => [t.opponentUnitId, t]));
    assert.equal(byOpp.get("n_melee")?.direction, "can_shoot_only");
    assert.equal(byOpp.get("n_mutual")?.direction, "mutual_trade");
    assert.equal(byOpp.get("n_far")?.direction, "exposed_only");
    assert.equal(
      byOpp.has("n_sorc"),
      false,
      "Wall-blocked Raining Blood must produce 0 canvas trade spokes"
    );

    // Direct incoming count excludes wall-blocked No-LoS threats (n_mutual + n_far = 2)
    assert.equal(bundle.incomingCount, 2);
    // Pill-only indirectNoLosThreats captures [SR] Raining Blood (18")
    assert.equal(bundle.indirectNoLosThreats.length, 1);
    assert.equal(bundle.indirectNoLosThreats[0].attackerUnitId, "n_sorc");
    assert.equal(bundle.indirectNoLosThreats[0].attackerCode, "SR");
    assert.match(bundle.indirectNoLosThreats[0].actionLabel, /Raining Blood/i);
    assert.equal(bundle.indirectNoLosThreats[0].rangeInches, 18);

    // Hovering n_mutual still produces full outgoingPreview odds for `#xcom-hover-card`
    assert.ok(bundle.outgoingPreview);
    assert.equal(bundle.outgoingPreview.targetUnit?.profile.id, "n_mutual");

    // Verify drawScoutGhostsOverlay draws 3 trade badges (`→`, `↔`, `←`), 0 duplicate outgoing hover pills,
    // and 0 wall-blocked INDIRECT (NO LOS) labels on canvas!
    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(state);
    const rc: CanvasRenderContext = {
      store,
      callbacks: {},
      cssWidth: 1200,
      cssHeight: 800,
      pxPerInch: 20,
      dragState: null,
      hovered: null,
      hoveredVertex: null,
      lastCursorWorld: null,
      scoutGhosts: ghosts,
      worldToScreen: (wx, wy) => ({ x: 100 + wx * 20, y: 700 - wy * 20 }),
      screenToWorld: (sx, sy) => ({ x: (sx - 100) / 20, y: (700 - sy) / 20 }),
    };
    const canvasTexts: string[] = [];
    drawScoutGhostsOverlay(rc, createMock2DCtx(canvasTexts), bundle.overlay, []);
    const overlayPills = getFrameOverlayPillRects(rc);

    assert.equal(
      overlayPills.filter((p) => p.id?.startsWith("trade:")).length,
      3,
      "Canvas must render exactly 1 merged trade pill per True-LoS pair"
    );
    assert.equal(
      overlayPills.filter((p) => p.id?.startsWith("out:")).length,
      0,
      "Hovering a unit that already has a merged trade spoke must not draw a duplicate second outgoing line"
    );
    assert.ok(canvasTexts.some((t) => t.startsWith("→ ")));
    assert.ok(canvasTexts.some((t) => t.startsWith("↔ ")));
    assert.ok(canvasTexts.some((t) => t.startsWith("← ")));
    assert.equal(
      canvasTexts.some((t) => t.includes("INDIRECT")),
      false,
      "Wall-blocked No-LoS threats must never paint INDIRECT lines or labels onto <canvas>"
    );

    // Direct helper check on computeScoutBidirectionalTrades
    const directRes = computeScoutBidirectionalTrades(
      bundle.projectedState,
      v1_0Ruleset,
      "s_pistol"
    );
    assert.equal(directRes.tradeSpokes.length, 3);
    assert.equal(directRes.indirectNoLosThreats.length, 1);

    // Verify ScoutGhostPill renders dedicated `• ⚡ +1 No-LoS` chip with `[SR] Raining Blood (18")` tooltip
    withMiniDom(() => {
      const stage = new MiniElement("div");
      const pill = new ScoutGhostPill(stage as unknown as HTMLElement, {
        onClear: () => {},
      });
      pill.update({
        ghostCount: 1,
        focusedCode: "SP",
        focusedSide: "south",
        incomingCount: bundle.incomingCount,
        indirectNoLosThreats: bundle.indirectNoLosThreats,
      });
      const root = pill.getRootEl() as unknown as MiniElement;
      assert.ok(root.innerHTML.includes("data-scout-nolos-count=\"1\""));
      assert.ok(root.innerHTML.includes("• ⚡ +1 No-LoS"));
      assert.ok(root.innerHTML.includes("[SR] Raining Blood (18&quot;)"));
    });
  });
});
