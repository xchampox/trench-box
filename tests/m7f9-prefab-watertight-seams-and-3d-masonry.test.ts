import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { INSPECTOR_3D_MASONRY_THEME } from "../src/engine/canvas/canvasTheme";
import {
  collectCompoundApertureOpenings,
  DEFAULT_INSPECTOR_3D_CAMERA,
  extractInspectableCompound,
  renderPieceInspector3D,
  resolvePiece3DMaterial,
  resolveTerrainPieceVerticalBounds,
} from "../src/engine/canvas/pieceInspector3d";
import {
  computeLoS25D,
  distance2D,
  distanceToPolygonEdges,
  pointInPolygon,
} from "../src/engine/geometry";
import type {
  MatchState,
  Point2D,
  TerrainPiece,
  TerrainPrefabDef,
  TerrainPrefabPartDef,
  UnitProfile,
} from "../src/engine/types";
import {
  HIGH_GROUND_RUIN_BUILDING_PREFABS,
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
import { polygonsInteriorOverlap } from "../src/rulesets/v1_0/mapgen/organicVariation";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function closestPointOnSeg(
  p: Point2D,
  a: Point2D,
  b: Point2D
): { pt: Point2D; dist: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return { pt: a, dist: distance2D(p, a) };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const pt = { x: a.x + t * dx, y: a.y + t * dy };
  return { pt, dist: Math.hypot(p.x - pt.x, p.y - pt.y) };
}

function segsIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const cross = (u: Point2D, v: Point2D, w: Point2D) =>
    (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  if (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  ) {
    return true;
  }
  const eps = 1e-9;
  const onSeg = (p: Point2D, q: Point2D, r: Point2D) =>
    Math.min(p.x, q.x) - eps <= r.x &&
    r.x <= Math.max(p.x, q.x) + eps &&
    Math.min(p.y, q.y) - eps <= r.y &&
    r.y <= Math.max(p.y, q.y) + eps;
  if (Math.abs(d1) <= eps && onSeg(a, b, c)) return true;
  if (Math.abs(d2) <= eps && onSeg(a, b, d)) return true;
  if (Math.abs(d3) <= eps && onSeg(c, d, a)) return true;
  if (Math.abs(d4) <= eps && onSeg(c, d, b)) return true;
  return false;
}

function closestPairBetweenPolys(
  a: readonly Point2D[],
  b: readonly Point2D[]
): { dist: number; pA: Point2D; pB: Point2D } {
  for (const p of a) {
    if (pointInPolygon(p, b as Point2D[])) return { dist: 0, pA: p, pB: p };
  }
  for (const p of b) {
    if (pointInPolygon(p, a as Point2D[])) return { dist: 0, pA: p, pB: p };
  }
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (
        segsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])
      ) {
        return { dist: 0, pA: a[i], pB: b[j] };
      }
    }
  }
  let best = { dist: Number.POSITIVE_INFINITY, pA: a[0], pB: b[0] };
  for (const p of a) {
    for (let j = 0; j < b.length; j++) {
      const c = closestPointOnSeg(p, b[j], b[(j + 1) % b.length]);
      if (c.dist < best.dist) best = { dist: c.dist, pA: p, pB: c.pt };
    }
  }
  for (const p of b) {
    for (let i = 0; i < a.length; i++) {
      const c = closestPointOnSeg(p, a[i], a[(i + 1) % a.length]);
      if (c.dist < best.dist) best = { dist: c.dist, pA: c.pt, pB: p };
    }
  }
  return best;
}

function getVerticalSpan(p: TerrainPrefabPartDef): { bot: number; top: number } {
  const bot = p.undersideZ !== undefined ? p.undersideZ : Math.min(0, p.floorZ);
  const top = Math.max(p.floorZ, p.blockingZ);
  return { bot, top };
}

function estimateOverlapArea(a: readonly Point2D[], b: readonly Point2D[]): number {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let bMinX = Number.POSITIVE_INFINITY;
  let bMaxX = Number.NEGATIVE_INFINITY;
  let bMinY = Number.POSITIVE_INFINITY;
  let bMaxY = Number.NEGATIVE_INFINITY;
  for (const p of a) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  for (const p of b) {
    if (p.x < bMinX) bMinX = p.x;
    if (p.x > bMaxX) bMaxX = p.x;
    if (p.y < bMinY) bMinY = p.y;
    if (p.y > bMaxY) bMaxY = p.y;
  }
  const loX = Math.max(minX, bMinX);
  const hiX = Math.min(maxX, bMaxX);
  const loY = Math.max(minY, bMinY);
  const hiY = Math.min(maxY, bMaxY);
  if (hiX <= loX + 1e-4 || hiY <= loY + 1e-4) return 0;
  const step = 0.03;
  let hits = 0;
  for (let x = loX + step * 0.5; x < hiX; x += step) {
    for (let y = loY + step * 0.5; y < hiY; y += step) {
      const pt = { x, y };
      if (pointInPolygon(pt, a as Point2D[]) && pointInPolygon(pt, b as Point2D[])) {
        hits += 1;
      }
    }
  }
  return hits * step * step;
}

function instantiatePrefabAtOrigin(
  prefab: TerrainPrefabDef,
  center: Point2D
): TerrainPiece[] {
  const compoundId = `cmp_${prefab.id}`;
  return prefab.parts.map((part, idx) => ({
    id: `${prefab.id}_${idx}_${part.partKey}`,
    label: part.label,
    presetId: part.presetId,
    partRole: part.partRole,
    floorZ: part.floorZ,
    blockingZ: part.blockingZ,
    ...(part.undersideZ !== undefined ? { undersideZ: part.undersideZ } : {}),
    tags: [...part.tags],
    locked: true,
    compoundId,
    compoundLabel: prefab.shortLabel,
    points: part.localPoints.map((pt) => ({
      x: Number((center.x + pt.x).toFixed(4)),
      y: Number((center.y + pt.y).toFixed(4)),
    })),
  }));
}

function makeDummyProfile(
  id: string,
  side: "south" | "north",
  code: string
): UnitProfile {
  return {
    id,
    side,
    code,
    name: code,
    unitType: "Trooper",
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    rangedDice: 1,
    meleeDice: 1,
    armour: 0,
    stats: { rangedDice: 1, meleeDice: 1, armour: 0 },
    keywords: ["HERETIC"],
    auras: [],
    loadout: {
      equipment: [],
      upgrades: [],
      abilities: [],
      keywords: [{ id: "HERETIC", name: "HERETIC" }],
      advancements: [],
      injuries: [],
    },
  };
}

function makeMock2DCtx(recorded?: {
  texts: string[];
  strokes: Array<{ color: string; dash: number[]; width: number }>;
}): CanvasRenderingContext2D {
  let curStroke = "";
  let curWidth = 1;
  let curDash: number[] = [];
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
    setLineDash: (d: number[]) => {
      curDash = [...d];
    },
    fill: () => {},
    stroke: () => {
      recorded?.strokes.push({
        color: curStroke,
        dash: [...curDash],
        width: curWidth,
      });
    },
    strokeText: () => {},
    fillText: (t: string) => {
      recorded?.texts.push(t);
    },
    measureText: (t: string) => ({ width: t.length * 5.8 }),
    fillStyle: "",
    get strokeStyle() {
      return curStroke;
    },
    set strokeStyle(v: string) {
      curStroke = v;
    },
    get lineWidth() {
      return curWidth;
    },
    set lineWidth(v: number) {
      curWidth = v;
    },
    globalAlpha: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
  } as unknown as CanvasRenderingContext2D;
}

function collectAllAuditedPrefabs(): TerrainPrefabDef[] {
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
  return [
    ...TERRAIN_PREFABS_V1_1,
    ...CENTRAL_OBJECTIVE_TEMPLATES_180,
    ...EXTENDED_CENTERPIECE_TEMPLATES,
    ...FLANK_OBJECTIVE_TEMPLATES,
    ...kitbashPrefabs,
  ];
}

describe("M7F.9 — Deliverable 1: Watertight Wall/Window/Lintel Seam Weld & Loft Inner-Face Alignment", () => {
  it("audits all 50 prefabs, objective floorplans & kitbash ruins for 0 unsealed structural micro-gaps (0.005\" < gap < 0.75\") and 0 same-level wall overlaps", () => {
    assert.equal(TERRAIN_PREFABS_V1_1.length, 50);
    const allPrefabs = collectAllAuditedPrefabs();
    const leakyGaps: string[] = [];
    const wallOverlaps: string[] = [];

    for (const prefab of allPrefabs) {
      const struct = prefab.parts.filter(
        (p) =>
          p.partRole === "wall" ||
          p.partRole === "window" ||
          p.partRole === "doorway"
      );
      for (let i = 0; i < struct.length; i++) {
        for (let j = i + 1; j < struct.length; j++) {
          const a = struct[i];
          const b = struct[j];
          const va = getVerticalSpan(a);
          const vb = getVerticalSpan(b);
          const zLo = Math.max(va.bot, vb.bot);
          const zHi = Math.min(va.top, vb.top);
          if (zHi <= zLo + 1e-4) continue;

          if (polygonsInteriorOverlap(a.localPoints, b.localPoints)) {
            const ovArea = estimateOverlapArea(a.localPoints, b.localPoints);
            if (ovArea > 0.005) {
              wallOverlaps.push(
                `${prefab.id}: ${a.partKey} overlaps ${b.partKey} (area=${ovArea.toFixed(3)})`
              );
            }
          }

          const cp = closestPairBetweenPolys(a.localPoints, b.localPoints);
          if (cp.dist <= 0.005 || cp.dist >= 0.75) continue;

          // Verify whether a third structural block already seals the midpoint at overlapping Z
          const mid = {
            x: (cp.pA.x + cp.pB.x) * 0.5,
            y: (cp.pA.y + cp.pB.y) * 0.5,
          };
          const sealedBy = struct.find((c, idx) => {
            if (idx === i || idx === j) return false;
            const vc = getVerticalSpan(c);
            if (Math.min(vc.top, zHi) <= Math.max(vc.bot, zLo) + 1e-4) {
              return false;
            }
            return (
              pointInPolygon(mid, c.localPoints) ||
              distanceToPolygonEdges(mid, c.localPoints) <= 1e-3
            );
          });
          if (!sealedBy) {
            leakyGaps.push(
              `${prefab.id}: ${a.partKey}(${a.partRole}) <-> ${b.partKey}(${b.partRole}) gap=${cp.dist.toFixed(4)}"`
            );
          }
        }
      }
    }

    assert.deepEqual(
      leakyGaps,
      [],
      `Found unintended leaky wall/window/doorway micro-gaps:\n${leakyGaps.join("\n")}`
    );
    assert.deepEqual(
      wallOverlaps,
      [],
      `Found unintended same-level wall/window/doorway overlaps:\n${wallOverlaps.join("\n")}`
    );
  });

  it("proves computeLoS25D blocks sightlines aimed directly at welded wall-to-window and doorway-to-pillar junctions", () => {
    const obs = makeDummyProfile("obs", "south", "OB");
    const tgt = makeDummyProfile("tgt", "north", "TG");

    // Case 1: high_ground_corner_tenement_5 NW corner (`tenement_nw_west_wall` <-> `tenement_north_window` welded at x = -2.5)
    const tenement = TERRAIN_PREFABS_V1_1.find(
      (p) => p.id === "high_ground_corner_tenement_5"
    )!;
    assert.ok(tenement);
    const tenementPieces = instantiatePrefabAtOrigin(tenement, { x: 18, y: 18 });

    // Down models (0.75" height) aiming directly through the welded junction x = 15.5 and former 0.20" gap center x = 15.6
    for (const rayX of [15.5, 15.6]) {
      const los = computeLoS25D({
        observerProfile: obs,
        observerState: { x: rayX, y: 18.8, z: 0, rot: 0, markers: {}, flags: ["down"] },
        targetProfile: tgt,
        targetState: { x: rayX, y: 22.4, z: 0, rot: 180, markers: {}, flags: ["down"] },
        terrain: tenementPieces,
        statusFlags: v1_0Ruleset.statusFlags,
      });
      assert.equal(
        los.status,
        "BLOCKED",
        `Expected welded tenement NW wall-to-window junction at x=${rayX} to block LoS, got ${los.status}`
      );
    }

    // Case 2: high_ground_cloister_hall_6 SW wall-to-window junction (`cloister_sw_wall` <-> `cloister_west_window` welded at y = -2.3)
    const cloister = TERRAIN_PREFABS_V1_1.find(
      (p) => p.id === "high_ground_cloister_hall_6"
    )!;
    assert.ok(cloister);
    const cloisterPieces = instantiatePrefabAtOrigin(cloister, { x: 18, y: 18 });
    const cloisterLos = computeLoS25D({
      observerProfile: obs,
      observerState: { x: 13.5, y: 15.8, z: 0, rot: 90, markers: {}, flags: ["down"] },
      targetProfile: tgt,
      targetState: { x: 17.0, y: 15.8, z: 0, rot: 270, markers: {}, flags: ["down"] },
      terrain: cloisterPieces,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(
      cloisterLos.status,
      "BLOCKED",
      `Expected welded cloister SW wall-to-window seam to block LoS, got ${cloisterLos.status}`
    );

    // Case 3: ruin_central_cloister_180 SE door-to-pillar junction (former 0.60" crack at x = 21.15 now sealed by solid 6.0" pillar)
    const centralCloister = CENTRAL_OBJECTIVE_TEMPLATES_180.find(
      (p) => p.id === "ruin_central_cloister_180"
    )!;
    assert.ok(centralCloister);
    const centralPieces = instantiatePrefabAtOrigin(centralCloister, { x: 18, y: 18 });
    const standingLos = computeLoS25D({
      observerProfile: obs,
      observerState: { x: 21.15, y: 12.5, z: 0, rot: 0, markers: {}, flags: [] },
      targetProfile: tgt,
      targetState: { x: 21.15, y: 16.5, z: 0, rot: 180, markers: {}, flags: [] },
      terrain: centralPieces,
      statusFlags: v1_0Ruleset.statusFlags,
    });
    assert.equal(
      standingLos.status,
      "BLOCKED",
      `Expected welded central cloister SE door-to-pillar seam to block standing LoS, got ${standingLos.status}`
    );
  });

  it("verifies elevated loft slabs across HIGH_GROUND_RUIN_BUILDING_PREFABS and multi-story ruins butt flush (<= 0.01\") to supporting inner wall faces without exterior wall-piercing tabs", () => {
    const allPrefabs = collectAllAuditedPrefabs();
    const loftIssues: string[] = [];

    for (const prefab of allPrefabs) {
      const lofts = prefab.parts.filter(
        (p) => p.partRole === "floor" && (p.undersideZ ?? 0) > 0
      );
      if (lofts.length === 0) continue;

      const footprints = prefab.parts.filter((p) => p.partRole === "footprint");
      const walls = prefab.parts.filter(
        (p) =>
          p.partRole === "wall" ||
          p.partRole === "window" ||
          p.partRole === "doorway"
      );

      for (const loft of lofts) {
        const lSpan = getVerticalSpan(loft);

        // 1. Loft must never protrude outside the prefab's ground footprint
        if (footprints.length > 0) {
          const fp = footprints[0];
          for (const pt of loft.localPoints) {
            if (
              !pointInPolygon(pt, fp.localPoints) &&
              distanceToPolygonEdges(pt, fp.localPoints) > 0.01
            ) {
              loftIssues.push(
                `${prefab.id}: loft ${loft.partKey} protrudes outside footprint at (${pt.x},${pt.y})`
              );
            }
          }
        }

        // 2. Loft must not overlap taller non-standable walls/windows (excluding flush roofs like bunker_armoured resting atop lower walls)
        for (const w of walls) {
          const wSpan = getVerticalSpan(w);
          if (wSpan.top <= loft.floorZ + 0.05) continue;
          if (wSpan.bot > lSpan.top + 0.1) continue;
          if (polygonsInteriorOverlap(loft.localPoints, w.localPoints)) {
            const ovArea = estimateOverlapArea(loft.localPoints, w.localPoints);
            if (ovArea > 0.005) {
              loftIssues.push(
                `${prefab.id}: loft ${loft.partKey} overlaps taller wall/window ${w.partKey} (area=${ovArea.toFixed(3)})`
              );
            }
          }
        }
      }
    }

    assert.deepEqual(
      loftIssues,
      [],
      `Found loft alignment/wall-piercing issues:\n${loftIssues.join("\n")}`
    );

    // 3. Explicit <= 0.01" flush check on key welded loft-to-wall seams across HIGH_GROUND_RUIN_BUILDING_PREFABS & multi-story ruins
    const flushPairs: Array<{ prefabId: string; loftKey: string; wallKey: string }> = [
      // HIGH_GROUND_RUIN_BUILDING_PREFABS
      { prefabId: "high_ground_gothic_nave_ruin_7_5", loftKey: "nave_tier1_mezzanine", wallKey: "nave_se_corner_pier" },
      { prefabId: "high_ground_gothic_nave_ruin_7_5", loftKey: "nave_tier2_choir", wallKey: "nave_sw_outer_wall" },
      { prefabId: "high_ground_gothic_nave_ruin_7_5", loftKey: "nave_tier3_belfry", wallKey: "nave_nw_outer_wall" },
      { prefabId: "high_ground_corner_tenement_5", loftKey: "tenement_tier1_loft", wallKey: "tenement_ne_corner_wall" },
      { prefabId: "high_ground_corner_tenement_5", loftKey: "tenement_tier2_attic", wallKey: "tenement_north_window" },
      { prefabId: "high_ground_cloister_hall_6", loftKey: "cloister_tier1_gallery", wallKey: "cloister_east_south_wall" },
      { prefabId: "high_ground_cloister_hall_6", loftKey: "cloister_tier1_gallery", wallKey: "cloister_sw_wall" },
      { prefabId: "high_ground_cloister_hall_6", loftKey: "cloister_tier2_belfry", wallKey: "cloister_north_window" },
      { prefabId: "high_ground_administratum_wing_6_5", loftKey: "admin_tier2_chancery", wallKey: "admin_north_spine_wall" },
      { prefabId: "high_ground_administratum_wing_6_5", loftKey: "admin_tier3_spire", wallKey: "admin_west_window" },
      // Multi-story core & objective ruins
      { prefabId: "ruin_u_breached", loftKey: "west_walkway", wallKey: "north_west_arch" },
      { prefabId: "ruin_u_breached", loftKey: "east_walkway", wallKey: "north_east_arch" },
      { prefabId: "ruin_sniper_tower", loftKey: "tier2_crows_nest", wallKey: "nw_bell_pillar" },
      { prefabId: "ruin_sniper_tower", loftKey: "tier2_crows_nest", wallKey: "tier2_parapet_north" },
      { prefabId: "ruin_shattered_bastion", loftKey: "battlement_ring", wallKey: "ne_bastion_wall" },
      { prefabId: "ruin_shattered_bastion", loftKey: "battlement_ring", wallKey: "north_crenellation" },
      { prefabId: "ruin_flatiron_wedge", loftKey: "prow_balcony", wallKey: "nw_angled_window" },
      { prefabId: "ruin_flatiron_wedge", loftKey: "prow_balcony", wallKey: "north_prow_pillar" },
      { prefabId: "ruin_central_sanctum_180", loftKey: "west_walkway", wallKey: "south_baffle_wall" },
      { prefabId: "ruin_central_sanctum_180", loftKey: "east_walkway", wallKey: "north_baffle_wall" },
    ];

    const byId = new Map(allPrefabs.map((p) => [p.id, p]));
    assert.equal(HIGH_GROUND_RUIN_BUILDING_PREFABS.length, 4);

    for (const pair of flushPairs) {
      const def = byId.get(pair.prefabId);
      assert.ok(def, `Missing prefab ${pair.prefabId}`);
      const loft = def.parts.find((p) => p.partKey === pair.loftKey);
      const wall = def.parts.find((p) => p.partKey === pair.wallKey);
      assert.ok(loft, `Missing loft ${pair.loftKey} in ${pair.prefabId}`);
      assert.ok(wall, `Missing wall ${pair.wallKey} in ${pair.prefabId}`);
      const cp = closestPairBetweenPolys(loft.localPoints, wall.localPoints);
      assert.ok(
        cp.dist <= 0.01,
        `Expected ${pair.prefabId} loft ${pair.loftKey} to butt flush (<= 0.01") against ${pair.wallKey}, got ${cp.dist.toFixed(4)}"`
      );
    }
  });
});

describe("M7F.9 — Deliverable 2: Cohesive 3D Masonry Sill Material & X-Ray Openings Breach-Box Gating", () => {
  it("renders windowsill solid masses and doorway lintels with the exact same masonry wall palette as adjacent walls, and gates full-height BREACH dashed boxes strictly behind X-Ray Openings", () => {
    const ruinDef = TERRAIN_PREFABS_V1_1.find((p) => p.id === "ruin_l_corner")!;
    assert.ok(ruinDef);
    const pieces = instantiatePrefabAtOrigin(ruinDef, { x: 18, y: 18 });

    const wallPiece = pieces.find((p) => p.partRole === "wall")!;
    const windowPiece = pieces.find((p) => p.partRole === "window")!;
    const doorwayPiece = pieces.find((p) => p.partRole === "doorway")!;
    assert.ok(wallPiece && windowPiece && doorwayPiece);

    const wallMatDefault = resolvePiece3DMaterial(
      wallPiece,
      resolveTerrainPieceVerticalBounds(wallPiece),
      false
    );
    const winMatDefault = resolvePiece3DMaterial(
      windowPiece,
      resolveTerrainPieceVerticalBounds(windowPiece),
      false
    );
    const doorMatDefault = resolvePiece3DMaterial(
      doorwayPiece,
      resolveTerrainPieceVerticalBounds(doorwayPiece),
      false
    );

    // 1. Default 3D viewing: wall, windowsill base, and doorway lintel share identical cohesive masonry palette
    assert.equal(winMatDefault.topFill, INSPECTOR_3D_MASONRY_THEME.wall.topFill);
    assert.equal(winMatDefault.topFill, wallMatDefault.topFill);
    assert.equal(winMatDefault.sideFillLight, wallMatDefault.sideFillLight);
    assert.equal(winMatDefault.sideFillDark, wallMatDefault.sideFillDark);
    assert.equal(winMatDefault.stroke, wallMatDefault.stroke);

    assert.equal(doorMatDefault.topFill, wallMatDefault.topFill);
    assert.equal(doorMatDefault.sideFillLight, wallMatDefault.sideFillLight);
    assert.equal(doorMatDefault.sideFillDark, wallMatDefault.sideFillDark);
    assert.equal(doorMatDefault.stroke, wallMatDefault.stroke);

    // X-Ray Openings ON keeps cohesive masonry wall fills while highlighting aperture strokes
    const winMatXRay = resolvePiece3DMaterial(
      windowPiece,
      resolveTerrainPieceVerticalBounds(windowPiece),
      true
    );
    assert.equal(winMatXRay.topFill, wallMatDefault.topFill);
    assert.equal(
      winMatXRay.stroke,
      INSPECTOR_3D_MASONRY_THEME.aperture.windowFrameStrokeXRay
    );

    // 2. Window aperture height extends cleanly up to adjacentWallTopZ when un-lintelled (e.g. high_ground_corner_tenement_5)
    const tenement = TERRAIN_PREFABS_V1_1.find(
      (p) => p.id === "high_ground_corner_tenement_5"
    )!;
    const tenementPieces = instantiatePrefabAtOrigin(tenement, { x: 18, y: 18 });
    const tenementOpenings = collectCompoundApertureOpenings(tenementPieces);
    const westWinOpening = tenementOpenings.find((o) =>
      o.pieceId.includes("tenement_west_window")
    );
    assert.ok(westWinOpening, "Expected window opening for tenement_west_window");
    assert.equal(westWinOpening.bottomZ, 1.0);
    assert.equal(
      westWinOpening.topZ,
      5.5,
      "Un-lintelled window void should span [blockingZ, adjacentWallTopZ] (1.0\" -> 5.5\")"
    );

    // 3. Normal 3D render vs. X-Ray Openings render: BREACH tall dashed volumes & floating opening pills strictly gated on highlightApertures
    const state: MatchState = {
      schemaVersion: 1,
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
      terrain: pieces,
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

    const compound = extractInspectableCompound({
      state,
      terrainId: wallPiece.id,
    })!;
    assert.ok(compound);
    assert.ok(
      compound.apertures.some((a) => a.kind === "breach"),
      "Expected compound to include a BREACH opening"
    );

    const recDefault = {
      texts: [] as string[],
      strokes: [] as Array<{ color: string; dash: number[]; width: number }>,
    };
    const summaryDefault = renderPieceInspector3D(makeMock2DCtx(recDefault), {
      state,
      ruleset: v1_0Ruleset,
      compound,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: false,
    });
    assert.equal(
      summaryDefault.drawnBreachVolumeCount,
      0,
      "Normal 3D viewing must suppress full-height dashed BREACH volumes"
    );
    assert.equal(
      summaryDefault.placedLabels.filter((l) => l.kind === "aperture").length,
      0,
      "Normal 3D viewing must not draw floating BREACH/DOOR/WIN pills"
    );
    // Verify subtle amber window-sill trim was drawn in default mode
    assert.ok(
      recDefault.strokes.some(
        (s) =>
          s.color === INSPECTOR_3D_MASONRY_THEME.aperture.windowSillTrimDefault &&
          s.dash.length === 0
      ),
      "Normal 3D viewing should draw subtle solid amber windowsill trim"
    );

    const recXRay = {
      texts: [] as string[],
      strokes: [] as Array<{ color: string; dash: number[]; width: number }>,
    };
    const summaryXRay = renderPieceInspector3D(makeMock2DCtx(recXRay), {
      state,
      ruleset: v1_0Ruleset,
      compound,
      camera: DEFAULT_INSPECTOR_3D_CAMERA,
      viewportWidth: 372,
      viewportHeight: 264,
      cutawayUpperFloors: false,
      highlightApertures: true,
    });
    assert.ok(
      summaryXRay.drawnBreachVolumeCount >= 1,
      "X-Ray Openings ON must render full-height dashed BREACH volumes"
    );
    const apertureLabels = summaryXRay.placedLabels.filter(
      (l) => l.kind === "aperture"
    );
    assert.ok(
      apertureLabels.some((l) => l.text === "BREACH"),
      "X-Ray Openings ON must render floating BREACH pill"
    );
    assert.ok(
      apertureLabels.some((l) => l.text.startsWith("WIN ")),
      "X-Ray Openings ON must render floating WIN pill"
    );
    assert.ok(
      apertureLabels.some((l) => l.text.startsWith("DOOR ")),
      "X-Ray Openings ON must render floating DOOR pill"
    );

    // 4. Strict frozen src/engine/ rules-agnostic boundary check (0 catalog/faction/scenario IDs)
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
        `${rel} must remain 100% rules-agnostic with 0 catalog/faction/scenario IDs`
      );
    }
  });
});
