import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  getFrameActiveUnitScreenRects,
  getFrameOverlayPillRects,
  screenRectsOverlap,
} from "../src/engine/canvas/labelDecollision";
import { drawScoutGhostsOverlay } from "../src/engine/canvas/overlays/drawScoutGhosts";
import {
  clampInspector3DCamera,
  collectCompoundApertureOpenings,
  computeInspector3DRayTrace,
  DEFAULT_INSPECTOR_3D_CAMERA,
  extractInspectableCompound,
  isPieceCutawayGhosted,
  projectPoint3D,
  renderPieceInspector3D,
  resolveTerrainPieceVerticalBounds,
  sliceWallFaceAroundApertures,
} from "../src/engine/canvas/pieceInspector3d";
import type {
  CanvasRenderContext,
  ScreenBadgeBox,
} from "../src/engine/canvas/canvasTypes";
import {
  buildProjectedScoutState,
  type ScoutGhostPose,
} from "../src/engine/canvas/scoutGhosts";
import { EngineStore } from "../src/engine/state";
import type {
  MatchState,
  TerrainPiece,
  TerrainPrefabDef,
  UnitProfile,
} from "../src/engine/types";
import {
  buildScoutCanvasOverlayBundle,
  computeScoutIncomingExposure,
  evaluateAttack,
  evaluateScoutOutgoingPreview,
  extractUnitCombatActions,
  TERRAIN_PREFABS_V1_1,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  buildKitbashedMultiWingRuinPrefab,
  type KitbashWingStyle,
} from "../src/rulesets/v1_0/mapgen/kitbashRuins";
import {
  CENTRAL_OBJECTIVE_TEMPLATES_180,
  EXTENDED_CENTERPIECE_TEMPLATES,
  FLANK_OBJECTIVE_TEMPLATES,
} from "../src/rulesets/v1_0/mapgen/objectiveFloorplans";
import { PieceInspectorModal } from "../src/ui/pieceInspectorModal";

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
  modelId?: string;
  baseMm?: number;
  silhouetteHeight?: number;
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
    ...(input.modelId ? { modelId: input.modelId } : {}),
    base: { kind: "round", mm: input.baseMm ?? 32 },
    silhouetteHeight: input.silhouetteHeight ?? 1.5,
    move: 6,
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
  scenarioMarkers?: MatchState["scenarioMarkers"];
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
      seed: 101,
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
    scenarioMarkers: input.scenarioMarkers ?? [],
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

describe("M7F.7 — Deliverable 1: Scout Sightline `evaluateAttack` Parity, Indirect Disambiguation & Ghost Pill De-Collision", () => {
  it("blocks direct incoming spokes behind solid walls and NEVER renders Raining Blood (no-LoS) as a CLEAR laser", () => {
    const target = makeUnitProfile({
      id: "s_tgt",
      side: "south",
      code: "ST",
      name: "South Target",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const rifleman = makeUnitProfile({
      id: "n_rifle",
      side: "north",
      code: "NR",
      name: "North Rifleman",
      equipmentIds: ["eq_boltactionrifle"],
    });
    const caster = makeUnitProfile({
      id: "n_caster",
      side: "north",
      code: "NC",
      name: "North Sorcerer",
      factionId: "fc_court_base",
      keywords: ["DEMONIC", "ELITE"],
      equipmentIds: ["eq_trenchclub"],
      upgradeIds: ["up_rainingblood"],
    });

    const solidWall: TerrainPiece = {
      id: "solid_wall_mid",
      label: 'Solid Masonry Wall (6.0")',
      presetId: "landmark",
      points: makeRectPoly(6, 17.5, 24, 0.8),
      floorZ: 0,
      blockingZ: 6.0,
      tags: ["impassable", "blocking", "cover", "wall"],
      partRole: "wall",
      locked: true,
    };

    const state = makeBaseMatchState({
      southProfiles: [target],
      northProfiles: [rifleman, caster],
      northFaction: "fc_court_base",
      terrain: [solidWall],
      units: {
        s_tgt: { x: 18, y: 12, z: 0, rot: 0, markers: {}, flags: [] },
        n_rifle: { x: 14, y: 24, z: 0, rot: 180, markers: {}, flags: [] },
        n_caster: {
          x: 22,
          y: 24,
          z: 0,
          rot: 180,
          markers: { sin: 3 },
          flags: [],
        },
      },
    });

    // Verify direct evaluateAttack parity for rifleman (blocked) vs caster Raining Blood (legal, no-LoS, physical LoS BLOCKED)
    const rifleAct = extractUnitCombatActions(state, v1_0Ruleset, "n_rifle", {
      ignoreActivationLocks: true,
    }).find((a) => a.isRangedAttack)!;
    const rifleEval = evaluateAttack({
      state,
      ruleset: v1_0Ruleset,
      attackerId: "n_rifle",
      action: rifleAct,
      targetUnitId: "s_tgt",
      subAttackIndex: 0,
      lightweightSightlineOnly: true,
    })!;
    assert.equal(rifleEval.legality.legal, false);
    assert.equal(rifleEval.legality.losStatus, "BLOCKED");

    const rainingAct = extractUnitCombatActions(
      state,
      v1_0Ruleset,
      "n_caster",
      { ignoreActivationLocks: true }
    ).find((a) => a.isRainingBlood)!;
    assert.ok(rainingAct, "Expected caster to have Raining Blood action");
    assert.equal(rainingAct.requiresLoS, false);
    const rainingEval = evaluateAttack({
      state,
      ruleset: v1_0Ruleset,
      attackerId: "n_caster",
      action: rainingAct,
      targetUnitId: "s_tgt",
      subAttackIndex: 0,
      lightweightSightlineOnly: true,
    })!;
    assert.equal(rainingEval.legality.legal, true);
    assert.equal(rainingEval.legality.losStatus, "BLOCKED");

    // Scout incoming exposure on projectedState must exclude blocked rifleman and mark Raining Blood as INDIRECT (NO LOS), NEVER CLEAR!
    const ghosts = new Map<string, ScoutGhostPose>([
      ["s_tgt", { unitId: "s_tgt", x: 18, y: 14, z: 0, rot: 0, orderIndex: 1 }],
    ]);
    const projected = buildProjectedScoutState(state, ghosts);
    const spokes = computeScoutIncomingExposure(projected, v1_0Ruleset, "s_tgt");

    assert.equal(
      spokes.some((s) => s.shooterUnitId === "n_rifle"),
      false,
      "Solid wall must block direct incoming rifleman spoke"
    );
    const casterSpoke = spokes.find((s) => s.shooterUnitId === "n_caster");
    assert.ok(
      casterSpoke,
      "Expected indirect Raining Blood spoke for caster in 18\" range"
    );
    assert.equal(casterSpoke.isIndirectNoLoS, true);
    assert.equal(casterSpoke.statusTag, "INDIRECT (NO LOS)");
    assert.equal(casterSpoke.losStatus, "BLOCKED");

    // Direct-LoS CLEAR laser spokes strictly exclude indirect no-LoS spokes
    const directClearSpokes = spokes.filter(
      (s) => !s.isIndirectNoLoS && s.statusTag === "CLEAR"
    );
    assert.equal(directClearSpokes.length, 0);

    // Outgoing scout preview from caster ghost targeting s_tgt across the solid wall also marks INDIRECT (NO LOS)
    const out = evaluateScoutOutgoingPreview(
      projected,
      v1_0Ruleset,
      "n_caster",
      "s_tgt"
    );
    assert.ok(out);
    assert.equal(out.outgoingLine.isIndirectNoLoS, true);
    assert.equal(out.outgoingLine.statusTag, "INDIRECT (NO LOS)");
    assert.equal(out.outgoingLine.losStatus, "BLOCKED");
  });

  it("distinguishes COVER vs CLEAR (IGN. COVER) via evaluateAttack and enforces Down halved height against a 1.0\" ground window sill", () => {
    const downTarget = makeUnitProfile({
      id: "s_down",
      side: "south",
      code: "SD",
      name: "South Model",
      equipmentIds: ["eq_boltactionrifle"],
      silhouetteHeight: 1.5,
    });
    const standingRifle = makeUnitProfile({
      id: "n_rifle",
      side: "north",
      code: "NR",
      name: "North Rifleman",
      equipmentIds: ["eq_boltactionrifle"],
      silhouetteHeight: 1.5,
    });
    const grenadierEnemy = makeUnitProfile({
      id: "n_grenadier",
      side: "north",
      code: "NG",
      name: "North Grenadier",
      equipmentIds: ["eq_grenades"],
      silhouetteHeight: 1.5,
    });

    const windowSill: TerrainPiece = {
      id: "win_sill_1",
      label: 'Ground Window Sill (0"→1.0")',
      presetId: "low_wall",
      points: makeRectPoly(12, 16, 12, 0.5),
      floorZ: 0,
      blockingZ: 1.0,
      tags: ["cover", "blocking", "climbable", "non_standable"],
      partRole: "window",
      locked: true,
    };

    // Case A: Standing target right behind 1.0" window sill (cover applies!)
    // - Rifleman gets COVER
    // - Frag Grenades (IGNORE COVER, 8" range) gets CLEAR (IGN. COVER)
    const stateStanding = makeBaseMatchState({
      southProfiles: [downTarget],
      northProfiles: [standingRifle, grenadierEnemy],
      terrain: [windowSill],
      units: {
        // Base radius of 32mm is ~0.63"; at y=15.20 the base touches the 16.0..16.5 sill (<0.5" gap -> Cover!)
        s_down: { x: 18, y: 15.2, z: 0, rot: 0, markers: {}, flags: [] },
        n_rifle: { x: 18, y: 22, z: 0, rot: 180, markers: {}, flags: [] },
        n_grenadier: { x: 16, y: 20, z: 0, rot: 180, markers: {}, flags: [] },
      },
    });

    const spokesStanding = computeScoutIncomingExposure(
      stateStanding,
      v1_0Ruleset,
      "s_down"
    );
    const rifleSpoke = spokesStanding.find(
      (s) => s.shooterUnitId === "n_rifle"
    );
    const grenadierSpoke = spokesStanding.find(
      (s) => s.shooterUnitId === "n_grenadier"
    );
    assert.ok(rifleSpoke, "Standing shooter should see standing target over 1.0\" window sill");
    assert.equal(rifleSpoke.statusTag, "COVER");
    assert.equal(rifleSpoke.hasCover, true);

    assert.ok(grenadierSpoke, "Frag Grenades in 8\" range should legally target standing model");
    assert.equal(grenadierSpoke.ignoresCover, true);
    assert.equal(grenadierSpoke.statusTag, "CLEAR (IGN. COVER)");
    assert.equal(grenadierSpoke.hasCover, false);

    // Case B: Both models Down behind the 1.0" window sill -> halved height 0.75" < 1.0" sill => BLOCKED!
    const stateBothDown = makeBaseMatchState({
      southProfiles: [downTarget],
      northProfiles: [standingRifle],
      terrain: [windowSill],
      units: {
        s_down: { x: 18, y: 14, z: 0, rot: 0, markers: {}, flags: ["down"] },
        n_rifle: { x: 18, y: 22, z: 0, rot: 180, markers: {}, flags: ["down"] },
      },
    });

    const rifleAct = extractUnitCombatActions(
      stateBothDown,
      v1_0Ruleset,
      "n_rifle",
      { ignoreActivationLocks: true }
    ).find((a) => a.isRangedAttack)!;
    const directDownEval = evaluateAttack({
      state: stateBothDown,
      ruleset: v1_0Ruleset,
      attackerId: "n_rifle",
      action: rifleAct,
      targetUnitId: "s_down",
      subAttackIndex: 0,
      lightweightSightlineOnly: true,
    })!;
    assert.equal(
      directDownEval.legality.losStatus,
      "BLOCKED",
      "Two Down 1.5\" models (0.75\" eye height) must be BLOCKED by a 1.0\" ground window sill"
    );
    const spokesBothDown = computeScoutIncomingExposure(
      stateBothDown,
      v1_0Ruleset,
      "s_down"
    );
    assert.equal(
      spokesBothDown.length,
      0,
      "Scout incoming exposure must match evaluateAttack and block Down models across a 1.0\" window sill"
    );
  });

  it("registers parked scout ghosts in getFrameActiveUnitScreenRects and de-collides ghost pills away from BREACH/WIN/DOOR/OBJ badges", () => {
    const u1 = makeUnitProfile({
      id: "s1",
      side: "south",
      code: "S1",
      name: "South Scout",
    });
    const n1 = makeUnitProfile({
      id: "n1",
      side: "north",
      code: "N1",
      name: "North Guard",
    });
    const state = makeBaseMatchState({
      southProfiles: [u1],
      northProfiles: [n1],
      units: {
        s1: { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] },
        n1: { x: 10, y: 24, z: 0, rot: 180, markers: {}, flags: [] },
      },
    });
    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(state);

    const ghosts = new Map<string, ScoutGhostPose>([
      ["s1", { unitId: "s1", x: 10, y: 15, z: 0, rot: 0, orderIndex: 1 }],
    ]);
    const rc: CanvasRenderContext = {
      store,
      callbacks: {},
      cssWidth: 1000,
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

    const activeRects = getFrameActiveUnitScreenRects(rc);
    assert.ok(
      activeRects.some((r) => r.id === "scout:s1"),
      "getFrameActiveUnitScreenRects must include parked scout ghost rects so terrain pills dodge ghosts"
    );

    // Place a BREACH pill right at the default reachability pill anchor below the ghost
    const ghostScreen = rc.worldToScreen(10, 15);
    const breachObstacle: ScreenBadgeBox = {
      minX: ghostScreen.x - 36,
      maxX: ghostScreen.x + 36,
      minY: ghostScreen.y + 12,
      maxY: ghostScreen.y + 34,
      text: 'BREACH 0"&+3"',
    };

    const bundle = buildScoutCanvasOverlayBundle({
      state,
      ruleset: v1_0Ruleset,
      scoutGhosts: ghosts,
      focusedUnitId: "s1",
      hoveredTargetUnitId: null,
    });
    const texts: string[] = [];
    drawScoutGhostsOverlay(rc, createMock2DCtx(texts), bundle.overlay, [
      breachObstacle,
    ]);

    const overlayPills = getFrameOverlayPillRects(rc);
    const reachPill = overlayPills.find((r) => r.id === "reach:s1");
    assert.ok(reachPill, "Expected reachability pill to register in frame overlay pill rects");
    assert.equal(
      screenRectsOverlap(reachPill, breachObstacle, 0),
      false,
      "Ghost reachability pill must de-collide cleanly away from BREACH/WIN/DOOR/OBJ pill"
    );
    assert.ok(
      overlayPills.some((r) => r.id === "order:s1"),
      "Ghost #N order badge must also route through screen-space de-collision"
    );
  });
});

describe("M7F.7 — Deliverable 1.3: Prefab Window Sill Invariant Across All Ruin, Objective & Kitbash Prefabs", () => {
  it("enforces physical windowsill height >= 0.9\" on every window part while leaving doors & breaches at floor level", () => {
    const kitbashStyles: KitbashWingStyle[] = [
      "l_wing",
      "corner_buttress",
      "chapel_apse",
      "side_annex",
      "cruciform_180",
    ];
    const kitbashPrefabs: TerrainPrefabDef[] = [];
    for (const wingStyle of kitbashStyles) {
      kitbashPrefabs.push(
        buildKitbashedMultiWingRuinPrefab({ wingStyle, includeBelfry: false }),
        buildKitbashedMultiWingRuinPrefab({ wingStyle, includeBelfry: true })
      );
    }

    const allPrefabs: TerrainPrefabDef[] = [
      ...TERRAIN_PREFABS_V1_1,
      ...CENTRAL_OBJECTIVE_TEMPLATES_180,
      ...EXTENDED_CENTERPIECE_TEMPLATES,
      ...FLANK_OBJECTIVE_TEMPLATES,
      ...kitbashPrefabs,
    ];

    let windowCount = 0;
    let doorCount = 0;
    let breachCount = 0;

    for (const prefab of allPrefabs) {
      for (const part of prefab.parts) {
        if (part.partRole === "window") {
          windowCount += 1;
          const sillAboveFloor = part.blockingZ - part.floorZ;
          assert.ok(
            part.blockingZ > part.floorZ && sillAboveFloor >= 0.9 - 1e-4,
            `Prefab "${prefab.id}" window part "${part.partKey}" must have physical sill height >= 0.9" above floorZ (got floorZ=${part.floorZ}, blockingZ=${part.blockingZ})`
          );
        } else if (part.partRole === "doorway") {
          doorCount += 1;
          assert.ok(
            (part.undersideZ ?? 0) >= 1.8 - 1e-4,
            `Prefab "${prefab.id}" doorway "${part.partKey}" must leave ground passage open (undersideZ >= 1.8", got ${part.undersideZ})`
          );
        } else if (part.partRole === "breach") {
          breachCount += 1;
          assert.equal(
            part.floorZ,
            0,
            `Prefab "${prefab.id}" breach "${part.partKey}" must stay at ground floorZ = 0`
          );
          assert.equal(
            part.blockingZ,
            0,
            `Prefab "${prefab.id}" breach "${part.partKey}" must stay open (blockingZ = 0)`
          );
        }
      }
    }

    assert.ok(windowCount >= 50, `Expected >= 50 audited window parts, got ${windowCount}`);
    assert.ok(doorCount >= 10, `Expected >= 10 audited doorway parts, got ${doorCount}`);
    assert.ok(breachCount >= 15, `Expected >= 15 audited breach parts, got ${breachCount}`);
  });
});

describe("M7F.7 — Deliverable 2: Zero-Dependency Rotatable 3D Piece & LoS Inspector (`pieceInspector3d.ts` + `pieceInspectorModal.ts`)", () => {
  it("groups connected compounds, preserves hollow undersideZ overhangs, slices wall faces around apertures, filters cutaway upper floors, and computes exact 3D LoS block coordinates", () => {
    const compoundTerrain: TerrainPiece[] = [
      {
        id: "r_floor",
        label: 'Ruin Courtyard (0")',
        compoundId: "cmp_ruin_1",
        compoundLabel: "L-Corner Ruin",
        presetId: "ruin",
        partRole: "footprint",
        floorZ: 0,
        blockingZ: 0,
        tags: ["cover"],
        locked: true,
        points: makeRectPoly(10, 10, 8, 6),
      },
      {
        id: "r_loft",
        label: 'Mezzanine Loft (+3.0")',
        compoundId: "cmp_ruin_1",
        compoundLabel: "L-Corner Ruin",
        presetId: "ruin",
        partRole: "floor",
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.75,
        tags: ["elevated", "climbable"],
        locked: true,
        points: makeRectPoly(10.5, 10.5, 4.5, 3.0),
      },
      {
        id: "r_wall",
        label: 'North Masonry Wall (6.0")',
        compoundId: "cmp_ruin_1",
        compoundLabel: "L-Corner Ruin",
        presetId: "landmark",
        partRole: "wall",
        floorZ: 0,
        blockingZ: 6.0,
        tags: ["impassable", "blocking", "wall"],
        locked: true,
        points: makeRectPoly(10, 15.5, 4.0, 0.5),
      },
      {
        id: "r_win_sill",
        label: 'North Window Sill (0"→1.0")',
        compoundId: "cmp_ruin_1",
        compoundLabel: "L-Corner Ruin",
        presetId: "low_wall",
        partRole: "window",
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover", "blocking", "non_standable"],
        locked: true,
        points: makeRectPoly(14.0, 15.5, 2.0, 0.5),
      },
      {
        id: "r_win_lintel",
        label: 'North Window Lintel (+2.5"→5.5")',
        compoundId: "cmp_ruin_1",
        compoundLabel: "L-Corner Ruin",
        presetId: "landmark",
        partRole: "wall",
        floorZ: 3.0,
        blockingZ: 5.5,
        undersideZ: 2.5,
        tags: ["impassable", "blocking", "wall"],
        locked: true,
        points: makeRectPoly(14.0, 15.5, 2.0, 0.5),
      },
      {
        // Touching external annex ladder (different compoundId, touching within 0.25")
        id: "r_touching_ladder",
        label: 'Stitched Assault Ladder',
        presetId: "ruin",
        partRole: "ladder",
        floorZ: 0,
        blockingZ: 0.5,
        tags: ["ladder", "climb_device"],
        locked: true,
        points: makeRectPoly(18.05, 11.5, 0.7, 1.4),
      },
      {
        // Distant unrelated hill (> 8" away)
        id: "far_hill",
        label: "Far Hill",
        presetId: "hill",
        partRole: "floor",
        floorZ: 2.0,
        blockingZ: 2.0,
        tags: ["elevated"],
        locked: true,
        points: makeRectPoly(28, 28, 5, 5),
      },
      {
        // Sunken trench for vertical bounds test
        id: "sunken_pit",
        label: "Sunken Trench",
        presetId: "trench",
        partRole: "trench_lane",
        floorZ: -2.0,
        blockingZ: 0,
        tags: ["trench"],
        locked: true,
        points: makeRectPoly(2, 2, 4, 3),
      },
    ];

    const uSouth = makeUnitProfile({
      id: "u_s",
      side: "south",
      code: "US",
      name: "South Down Scout",
      silhouetteHeight: 1.5,
    });
    const uNorth = makeUnitProfile({
      id: "u_n",
      side: "north",
      code: "UN",
      name: "North Down Guard",
      silhouetteHeight: 1.5,
    });

    const state = makeBaseMatchState({
      southProfiles: [uSouth],
      northProfiles: [uNorth],
      terrain: compoundTerrain,
      scenarioMarkers: [
        {
          id: "obj_1",
          label: "OBJ 1",
          kind: "objective",
          x: 13.5,
          y: 13.0,
          z: 0,
          controlledBy: "neutral",
        },
      ],
      units: {
        // Line passes straight through x=15, y=15.5..16.0 (the 1.0" window sill + 2.5" lintel opening!)
        u_s: { x: 15.0, y: 12.5, z: 0, rot: 0, markers: {}, flags: ["down"] },
        u_n: { x: 15.0, y: 18.5, z: 0, rot: 180, markers: {}, flags: ["down"] },
      },
    });

    // 1. Compound grouping via terrainId OR objectiveMarkerId
    const cmpByTerrain = extractInspectableCompound({
      state,
      terrainId: "r_wall",
    });
    assert.ok(cmpByTerrain);
    const ids = new Set(cmpByTerrain.pieces.map((p) => p.id));
    assert.equal(ids.has("r_floor"), true);
    assert.equal(ids.has("r_loft"), true);
    assert.equal(ids.has("r_win_sill"), true);
    assert.equal(ids.has("r_win_lintel"), true);
    assert.equal(
      ids.has("r_touching_ladder"),
      true,
      "Touching ladder within 0.25\" must join the compound"
    );
    assert.equal(
      ids.has("far_hill"),
      false,
      "Unrelated distant terrain must not be pulled into compound"
    );
    assert.equal(cmpByTerrain.objectives.length, 1);
    assert.equal(cmpByTerrain.objectives[0].objFloorZ, 0);

    const cmpByObj = extractInspectableCompound({
      state,
      objectiveMarkerId: "obj_1",
    });
    assert.ok(cmpByObj);
    assert.equal(cmpByObj.pieces.length, cmpByTerrain.pieces.length);

    // 2. Vertical bounds preserve hollow overhang gap [undersideZ, topZ] & sunken [-2.0, 0]
    const loftBounds = resolveTerrainPieceVerticalBounds(compoundTerrain[1]);
    assert.equal(loftBounds.isHollow, true);
    assert.equal(loftBounds.bottomZ, 2.75);
    assert.equal(loftBounds.topZ, 3.0);

    const trenchBounds = resolveTerrainPieceVerticalBounds(compoundTerrain[7]);
    assert.equal(trenchBounds.isSunken, true);
    assert.equal(trenchBounds.bottomZ, -2.0);
    assert.equal(trenchBounds.topZ, 0);

    // 3. Aperture extraction & wall-face cutout splitting
    const openings = collectCompoundApertureOpenings(cmpByTerrain.pieces);
    const winOpening = openings.find((o) => o.kind === "window");
    assert.ok(winOpening, "Expected window opening between sill 1.0\" and lintel 2.5\"");
    assert.equal(winOpening.bottomZ, 1.0);
    assert.equal(winOpening.topZ, 2.5);

    const slicedWindowWall = sliceWallFaceAroundApertures({
      uMin: 0,
      uMax: 6,
      zBottom: 0,
      zTop: 6,
      apertures: [{ kind: "window", uMin: 2, uMax: 4, bottomZ: 1.0, topZ: 2.5 }],
    });
    assert.equal(
      slicedWindowWall.length,
      4,
      "Window cutout must split wall face into 4 exact solid quads (left jamb, right jamb, sill, lintel)"
    );
    assert.ok(
      slicedWindowWall.some(
        (q) => q.uMin === 2 && q.uMax === 4 && q.zBottom === 0 && q.zTop === 1.0
      ),
      "Expected exact lower windowsill quad [0..1.0]"
    );
    assert.ok(
      slicedWindowWall.some(
        (q) => q.uMin === 2 && q.uMax === 4 && q.zBottom === 2.5 && q.zTop === 6
      ),
      "Expected exact upper lintel quad [2.5..6.0]"
    );

    const slicedDoorWall = sliceWallFaceAroundApertures({
      uMin: 0,
      uMax: 6,
      zBottom: 0,
      zTop: 6,
      apertures: [{ kind: "door", uMin: 2, uMax: 4, bottomZ: 0, topZ: 2.5 }],
    });
    assert.equal(
      slicedDoorWall.length,
      3,
      "Floor-level doorway cutout must split wall face into 3 quads (left jamb, right jamb, lintel; 0 sill)"
    );

    // 4. Cutaway filter ghosts/hides overhanging loft & upper lintel, keeps ground wall/sill
    assert.equal(isPieceCutawayGhosted(compoundTerrain[1]), true);
    assert.equal(isPieceCutawayGhosted(compoundTerrain[4]), true);
    assert.equal(isPieceCutawayGhosted(compoundTerrain[2]), false);
    assert.equal(isPieceCutawayGhosted(compoundTerrain[3]), false);

    // 5. Camera clamping & axonometric projection sanity (higher Z projects higher = smaller screen Y)
    const cam = clampInspector3DCamera({ yawDeg: -45, pitchDeg: 95, zoom: 5.0 });
    assert.equal(cam.yawDeg, 315);
    assert.equal(cam.pitchDeg, 75);
    assert.equal(cam.zoom, 2.4);

    const vp = { width: 372, height: 264, baseScale: 18 };
    const pLow = projectPoint3D(
      { x: 14, y: 13, z: 0 },
      { x: 14, y: 13, z: 2 },
      DEFAULT_INSPECTOR_3D_CAMERA,
      vp
    );
    const pHigh = projectPoint3D(
      { x: 14, y: 13, z: 4 },
      { x: 14, y: 13, z: 2 },
      DEFAULT_INSPECTOR_3D_CAMERA,
      vp
    );
    assert.ok(pHigh.y < pLow.y, "Higher world Z must project higher on screen (smaller Y)");

    // 6. 3D LoS ray block-point coordinates: Down models blocked at the 1.0" sill vs Standing models shooting through [1.0..2.5] opening!
    const downTrace = computeInspector3DRayTrace({
      state,
      ruleset: v1_0Ruleset,
      ray: { id: "r1", observerId: "u_s", targetId: "u_n" },
    });
    assert.ok(downTrace);
    assert.equal(downTrace.status, "BLOCKED");
    assert.ok(downTrace.hitPoint3D, "Blocked 3D ray must expose exact 3D hit/occlusion coordinates");
    assert.ok(
      Math.abs(downTrace.hitPoint3D.y - 15.5) <= 0.6 &&
        downTrace.hitPoint3D.z <= 1.0 + 0.05,
      `Expected 3D hit point on the 1.0" window sill at y≈15.5, got (${downTrace.hitPoint3D.x}, ${downTrace.hitPoint3D.y}, ${downTrace.hitPoint3D.z})`
    );

    // Standing models see right through the [1.0..2.5] window opening (PARTIAL over sill, not BLOCKED!)
    const standingState: MatchState = {
      ...state,
      units: {
        u_s: { ...state.units.u_s, flags: [] },
        u_n: { ...state.units.u_n, flags: [] },
      },
    };
    const standingTrace = computeInspector3DRayTrace({
      state: standingState,
      ruleset: v1_0Ruleset,
      ray: { id: "r2", observerId: "u_s", targetId: "u_n" },
    });
    assert.ok(standingTrace);
    assert.equal(standingTrace.status, "PARTIAL");
    assert.equal(standingTrace.hitPoint3D, null);
    assert.ok(
      standingTrace.partialClipPoint3D,
      "PARTIAL window ray should expose lower sill clip point"
    );

    // 7. Full smoke render of renderPieceInspector3D (both standard and cutaway+openings modes)
    const texts: string[] = [];
    const summaryNormal = renderPieceInspector3D(createMock2DCtx(texts), {
      state,
      ruleset: v1_0Ruleset,
      compound: cmpByTerrain,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: true,
      activeRays: [{ id: "r1", observerId: "u_s", targetId: "u_n" }],
    });
    assert.ok(summaryNormal.drawnFaceCount > 10);
    assert.equal(summaryNormal.unitCount, 2);
    assert.equal(summaryNormal.rayTraces.length, 1);
    assert.ok(
      texts.some((t) => t.includes("✕ BLOCKED")),
      "Expected rendered canvas to paint ✕ BLOCKED pin for blocked 3D ray"
    );

    const summaryCutaway = renderPieceInspector3D(createMock2DCtx(), {
      state: standingState,
      ruleset: v1_0Ruleset,
      compound: cmpByTerrain,
      camera: { yawDeg: 125, pitchDeg: 55, zoom: 1.3 },
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: true,
      highlightApertures: false,
      activeRays: [{ id: "r2", observerId: "u_s", targetId: "u_n" }],
    });
    assert.ok(summaryCutaway.drawnFaceCount > 0);
    assert.equal(summaryCutaway.rayTraces[0].status, "PARTIAL");
  });

  it("enforces strict rules-agnostic src/engine boundary (0 catalog/scenario IDs) and zero 'AI' branding in new M7F.7 modules", () => {
    const engineFiles = [
      "src/engine/canvas/pieceInspector3d.ts",
      "src/engine/canvas/scoutGhosts.ts",
      "src/engine/canvas/overlays/drawScoutGhosts.ts",
    ];
    for (const rel of engineFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /(heretic_legion|iron_sultanate|new_antioch|black_grail|trench_pilgrims|fc_court|up_rainingblood|eq_flamethrower|claim_no_mans_land|the_high_ground|supply_raid|relic_hunt|from_below|sin_eater|murad)/i.test(
          content
        ),
        false,
        `${rel} must remain 100% rules-agnostic with 0 faction/item/spell/scenario IDs`
      );
      assert.equal(
        /\bthree\b|webgl/i.test(content.replace(/Three\.js\/WebGL/g, "")),
        false,
        `${rel} must use pure 2D canvas projection with 0 Three.js/WebGL imports`
      );
    }

    const modalSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/ui/pieceInspectorModal.ts"),
      "utf8"
    );
    assert.equal(
      /\bAI\b/.test(modalSrc),
      false,
      "pieceInspectorModal.ts must contain 0 'AI' user-facing labels"
    );

    // Ensure PieceInspectorModal exports cleanly and does not throw on import
    assert.equal(typeof PieceInspectorModal, "function");
  });
});
