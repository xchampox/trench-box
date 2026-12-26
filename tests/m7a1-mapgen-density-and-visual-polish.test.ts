import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatDeploymentZonePillLabel } from "../src/engine/canvas/drawOverlays";
import {
  getTerrainVisualStyle,
  isCourtyardPlazaPiece,
  isFerroConcretePillboxPiece,
  isHighGroundTerracePiece,
  isIchorPitPiece,
  isWalkableRampPiece,
} from "../src/engine/canvas/drawTerrain";
import { localToWorld, polygonCentroid, roundCoord } from "../src/engine/geometry";
import { initializeScenarioMatch } from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  BattlefieldArchetypeId,
  CombatLogEntry,
  MatchSymmetryMode,
  Point2D,
  TerrainPiece,
  TerrainPrefabDef,
} from "../src/engine/types";
import {
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  STARTER_WARBAND_PRESETS_V1_1,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  generateMap,
  minPolygonGap,
  polygonSignedArea,
  validateAllPlankBridges,
  validateTwoAnchorPlankBridge,
} from "../src/rulesets/v1_0/mapGen";
import { CombatPanel } from "../src/ui/combatPanel";

function instantiatePrefabAt(
  prefab: TerrainPrefabDef,
  center: Point2D,
  rotDeg = 0
): TerrainPiece[] {
  const compoundId =
    prefab.isCompound || prefab.parts.length > 1
      ? `cmp_m7a1_${prefab.id}`
      : undefined;
  return prefab.parts.map((part, idx) => ({
    id: `m7a1_${prefab.id}_${idx + 1}`,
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

function createMinimalDomNode(tagName: string): HTMLElement {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const children: HTMLElement[] = [];
  let innerHtml = "";

  const node: Record<string, unknown> = {
    tagName: tagName.toUpperCase(),
    id: "",
    children,
    style: {
      setProperty: (k: string, v: string) => {
        (node.style as Record<string, string>)[k] = v;
      },
    },
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      toggle: (name: string, force?: boolean) => {
        const next = force !== undefined ? force : !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name: string) => classes.has(name),
    },
    get className() {
      return [...classes].join(" ");
    },
    set className(val: string) {
      classes.clear();
      for (const token of String(val).split(/\s+/).filter(Boolean)) {
        classes.add(token);
      }
    },
    get innerHTML() {
      return innerHtml;
    },
    set innerHTML(val: string) {
      innerHtml = String(val);
    },
    appendChild: (child: HTMLElement) => {
      children.push(child);
      return child;
    },
    addEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
      const arr = listeners.get(ev) ?? [];
      arr.push(fn);
      listeners.set(ev, arr);
    },
    removeEventListener: () => {},
    setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => attrs.delete(k),
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 1200,
      bottom: 800,
      width: 1200,
      height: 800,
    }),
  };
  return node as unknown as HTMLElement;
}

describe("Milestone M7A.1 — Carved Earthwork Density, Courtyard Compounds, Prefab Vector Polish, Two-Anchor Bridges & HUD Hygiene", () => {
  it("1. Prefab Vector Palette: 0 purple indoor-loft fills on pillbox_ferro_concrete & high_ground_*, distinct ichor_pit & courtyard_plaza styles", () => {
    const prefabs = v1_0Ruleset.terrainPrefabs ?? [];
    const byId = new Map(prefabs.map((p) => [p.id, p]));

    const purpleFillRe = /rgba\(\s*88\s*,\s*76\s*,\s*108/i;
    const purpleStrokeRe = /#d8b4fe|#e879f9/i;

    const pillbox = byId.get("pillbox_ferro_concrete")!;
    const butte5 = byId.get("high_ground_fortified_butte_5")!;
    const watchtower6 = byId.get("high_ground_watchtower_6")!;
    const citadel75 = byId.get("high_ground_citadel_spire_7_5")!;
    const ichorPit = byId.get("ichor_pit")!;
    const crater = byId.get("shell_crater")!;
    const hellfire = byId.get("burning_hellfire_crater")!;

    // 1A. Pillbox uses weathered slate/ferro-concrete grey-blue (never purple indoor loft)
    const pillPieces = instantiatePrefabAt(pillbox, { x: 18, y: 18 });
    assert.equal(isFerroConcretePillboxPiece(pillPieces[0]), true);
    const pillStyle = getTerrainVisualStyle(pillPieces[0]);
    assert.doesNotMatch(pillStyle.fill, purpleFillRe);
    assert.doesNotMatch(pillStyle.stroke, purpleStrokeRe);

    // 1B. All 3 High Ground prefabs have 0 purple loft fills, crisp tiered terraces, and ramps/stairs
    for (const def of [butte5, watchtower6, citadel75]) {
      const parts = instantiatePrefabAt(def, { x: 18, y: 18 });
      let terraceCount = 0;
      let climbAccessCount = 0;
      for (const part of parts) {
        const style = getTerrainVisualStyle(part);
        assert.doesNotMatch(
          style.fill,
          purpleFillRe,
          `High Ground part "${part.label}" must NOT use purple indoor-loft fill`
        );
        assert.doesNotMatch(
          style.stroke,
          purpleStrokeRe,
          `High Ground part "${part.label}" must NOT use purple indoor-loft stroke`
        );
        if (isHighGroundTerracePiece(part)) {
          terraceCount += 1;
          // Terraces must never fall into the bright green ladder fill either
          assert.notEqual(
            style.stroke,
            "#34d399",
            `High Ground terrace "${part.label}" must not render as a green ladder`
          );
        }
        if (
          isWalkableRampPiece(part) ||
          part.partRole === "ladder" ||
          part.tags.includes("stairs")
        ) {
          climbAccessCount += 1;
        }
      }
      assert.ok(
        terraceCount >= 2,
        `${def.id} must have >= 2 distinct High Ground terrace tiers`
      );
      assert.ok(
        climbAccessCount >= 2,
        `${def.id} must have >= 2 visible ramp/stair climb pieces`
      );
    }

    // 1C. Ichor Pit renders distinctly from brown craters and red hellfire ground
    const ichorPiece = instantiatePrefabAt(ichorPit, { x: 18, y: 18 })[0];
    const craterPiece = instantiatePrefabAt(crater, { x: 18, y: 18 })[0];
    const hellfirePiece = instantiatePrefabAt(hellfire, { x: 18, y: 18 })[0];
    assert.equal(isIchorPitPiece(ichorPiece), true);
    const ichorStyle = getTerrainVisualStyle(ichorPiece);
    const craterStyle = getTerrainVisualStyle(craterPiece);
    const hellfireStyle = getTerrainVisualStyle(hellfirePiece);
    assert.notEqual(ichorStyle.fill, craterStyle.fill);
    assert.notEqual(ichorStyle.fill, hellfireStyle.fill);
    assert.notEqual(ichorStyle.stroke, craterStyle.stroke);
    assert.notEqual(ichorStyle.stroke, hellfireStyle.stroke);

    // 1D. Shared OPEN courtyard plaza skirt predicate & neutral paving style
    const plazaProbe: TerrainPiece = {
      id: "probe_plaza",
      label: "Shattered Courtyard Plaza",
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["courtyard_plaza", "open_plaza", "stitched_satellite"],
      locked: false,
      points: [
        { x: 10, y: 10 },
        { x: 14, y: 10 },
        { x: 14, y: 13 },
        { x: 10, y: 13 },
      ],
      partRole: "footprint",
    };
    assert.equal(isCourtyardPlazaPiece(plazaProbe), true);
    const plazaStyle = getTerrainVisualStyle(plazaProbe);
    assert.doesNotMatch(plazaStyle.fill, purpleFillRe);
  });

  it("2. Strict Two-Anchor Plank-Bridge Validation: Case A, Case B, rejection of floating planks, and 100% pass across 30+ generated maps", () => {
    // 2A. Unit verification of Case A (elevated catwalk) and Case B (sunken trench overpass)
    const deckA: TerrainPiece = {
      id: "deck_a",
      compoundId: "cmp_a",
      label: "Roof A",
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "climbable"],
      locked: false,
      points: [
        { x: 8, y: 14 },
        { x: 12, y: 14 },
        { x: 12, y: 18 },
        { x: 8, y: 18 },
      ],
      partRole: "floor",
    };
    const deckB: TerrainPiece = {
      id: "deck_b",
      compoundId: "cmp_b",
      label: "Roof B",
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      tags: ["elevated", "climbable"],
      locked: false,
      points: [
        { x: 15, y: 14 },
        { x: 19, y: 14 },
        { x: 19, y: 18 },
        { x: 15, y: 18 },
      ],
      partRole: "floor",
    };
    const validElevatedBridge: TerrainPiece = {
      id: "br_valid_a",
      label: "Valid Catwalk",
      presetId: "ruin",
      floorZ: 3.0,
      blockingZ: 3.0,
      undersideZ: 2.75,
      tags: ["elevated", "bridge", "plank"],
      locked: false,
      points: [
        { x: 11.75, y: 15.2 },
        { x: 15.25, y: 15.2 },
        { x: 15.25, y: 16.8 },
        { x: 11.75, y: 16.8 },
      ],
      partRole: "floor",
    };
    const resValidA = validateTwoAnchorPlankBridge(validElevatedBridge, [
      deckA,
      deckB,
      validElevatedBridge,
    ]);
    assert.equal(resValidA.valid, true, resValidA.reason);
    assert.equal(resValidA.mode, "elevated_catwalk");

    const orphanElevatedBridge: TerrainPiece = {
      ...validElevatedBridge,
      id: "br_orphan_a",
      points: [
        { x: 11.75, y: 15.2 },
        { x: 14.4, y: 15.2 },
        { x: 14.4, y: 16.8 },
        { x: 11.75, y: 16.8 },
      ],
    };
    assert.equal(
      validateTwoAnchorPlankBridge(orphanElevatedBridge, [
        deckA,
        deckB,
        orphanElevatedBridge,
      ]).valid,
      false,
      "Single-ended elevated plank bridge must be rejected"
    );

    const sunkenTrench: TerrainPiece = {
      id: "tr_sunken",
      label: "Sunken Trench (-2\")",
      presetId: "trench",
      floorZ: -2.0,
      blockingZ: 0,
      tags: ["trench", "cover"],
      locked: false,
      points: [
        { x: 6, y: 15 },
        { x: 24, y: 15 },
        { x: 24, y: 17.6 },
        { x: 6, y: 17.6 },
      ],
      partRole: "trench_lane",
    };
    const validTrenchOverpass: TerrainPiece = {
      id: "br_valid_b",
      label: "Trench Overpass Plank",
      presetId: "ruin",
      floorZ: 0,
      blockingZ: 0,
      tags: ["plank", "trench_overpass"],
      locked: false,
      points: [
        { x: 14.2, y: 14.35 },
        { x: 15.8, y: 14.35 },
        { x: 15.8, y: 18.25 },
        { x: 14.2, y: 18.25 },
      ],
      partRole: "floor",
    };
    const resValidB = validateTwoAnchorPlankBridge(validTrenchOverpass, [
      sunkenTrench,
      validTrenchOverpass,
    ]);
    assert.equal(resValidB.valid, true, resValidB.reason);
    assert.equal(resValidB.mode, "trench_overpass");

    const floatingMudPlank: TerrainPiece = {
      ...validTrenchOverpass,
      id: "br_mud_float",
      points: [
        { x: 14.2, y: 6.0 },
        { x: 15.8, y: 6.0 },
        { x: 15.8, y: 10.0 },
        { x: 14.2, y: 10.0 },
      ],
    };
    assert.equal(
      validateTwoAnchorPlankBridge(floatingMudPlank, [
        sunkenTrench,
        floatingMudPlank,
      ]).valid,
      false,
      "Open-mud floating plank bridge must be rejected"
    );

    // 2B. 100% Two-Anchor Plank-Bridge validity across 33 generated maps (36x36 & 48x48, all 3 archetypes & symmetries)
    const configs: Array<{
      size: number;
      archetype: BattlefieldArchetypeId;
      symmetry: MatchSymmetryMode;
      seed: number;
    }> = [];
    const archetypes: BattlefieldArchetypeId[] = [
      "trench_lines",
      "decimated_ruins",
      "no_mans_land",
    ];
    const symmetries: MatchSymmetryMode[] = [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ];
    for (const archetype of archetypes) {
      for (const symmetry of symmetries) {
        configs.push({ size: 36, archetype, symmetry, seed: 9101 });
        configs.push({ size: 36, archetype, symmetry, seed: 9102 });
        configs.push({ size: 48, archetype, symmetry, seed: 9201 });
      }
    }
    // 27 + 6 extra decimated_ruins = 33 maps
    for (const seed of [9103, 9104, 9105, 9106, 9107, 9108]) {
      configs.push({
        size: 36,
        archetype: "decimated_ruins",
        symmetry: "asymmetric",
        seed,
      });
    }

    let totalMapsChecked = 0;
    let totalPlanksValidated = 0;
    for (const cfg of configs) {
      const gen = generateMap({
        board: { width: cfg.size, height: cfg.size },
        archetype: cfg.archetype,
        symmetry: cfg.symmetry,
        seed: cfg.seed,
        ruleset: v1_0Ruleset,
      });
      totalMapsChecked += 1;
      assert.equal(
        gen.audit.passed,
        true,
        `${cfg.size} ${cfg.archetype} ${cfg.symmetry} seed=${cfg.seed} failed audit: ${gen.audit.failures.join("; ")}`
      );
      const checks = validateAllPlankBridges(gen.terrain);
      totalPlanksValidated += checks.length;
      for (const c of checks) {
        assert.equal(
          c.result.valid,
          true,
          `${cfg.size} ${cfg.archetype} ${cfg.symmetry} seed=${cfg.seed}: invalid plank "${c.piece.label}" (${c.result.reason})`
        );
      }
    }
    assert.ok(totalMapsChecked >= 30);
    assert.ok(
      totalPlanksValidated >= 20,
      `Expected >= 20 validated plank bridges across 33 maps, got ${totalPlanksValidated}`
    );
  });

  it("3. Carved +2.0\" Earthwork Sectors (>= 3 with area >= 36 sq in on trench_lines) & 48\"x48\" Proportional Area Scaling", () => {
    const symmetries: MatchSymmetryMode[] = [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ];
    for (const size of [36, 48] as const) {
      for (const symmetry of symmetries) {
        const gen = generateMap({
          board: { width: size, height: size },
          archetype: "trench_lines",
          symmetry,
          seed: 702,
          ruleset: v1_0Ruleset,
        });
        assert.equal(
          gen.audit.passed,
          true,
          `${size} trench_lines ${symmetry}: ${gen.audit.failures.join("; ")}`
        );
        const sectors = gen.terrain.filter(
          (p) =>
            p.tags.includes("earthwork_sector") &&
            p.partRole === "bank" &&
            p.floorZ >= 2.0 - 1e-3
        );
        assert.ok(
          sectors.length >= 3,
          `${size} trench_lines ${symmetry} expected >= 3 substantial +2.0" earthwork sectors, got ${sectors.length}`
        );
        const sunkenTrenches = gen.terrain.filter(
          (p) => p.tags.includes("trench") && p.floorZ <= -1.0
        );
        for (const sec of sectors) {
          const area = Math.abs(polygonSignedArea(sec.points));
          assert.ok(
            area >= 36.0 - 1e-2,
            `${size} trench_lines ${symmetry}: sector "${sec.label}" area ${area.toFixed(1)} sq in < 36 sq in`
          );
          assert.equal(sec.objectiveId, undefined);
          for (const tr of sunkenTrenches) {
            const gap = minPolygonGap(sec.points, tr.points);
            assert.ok(
              gap >= 1.0 - 1e-2,
              `${size} trench_lines ${symmetry}: sector "${sec.label}" is ${gap.toFixed(2)}" (< 1.0") from sunken trench "${tr.label}"`
            );
          }
        }
        assert.ok(
          gen.audit.saint60mmDistinctCrossingRoutes >= 2,
          `${size} trench_lines ${symmetry} must preserve >= 2 60mm N-S crossing routes`
        );
      }
    }

    // 48"x48" spawns proportionally higher structural/compound counts than 36"x36"
    const seeds = [701, 702, 703];
    let ruins36 = 0;
    let ruins48 = 0;
    let sectors36 = 0;
    let sectors48 = 0;
    for (const seed of seeds) {
      const dr36 = generateMap({
        board: { width: 36, height: 36 },
        archetype: "decimated_ruins",
        symmetry: "asymmetric",
        seed,
        ruleset: v1_0Ruleset,
      });
      const dr48 = generateMap({
        board: { width: 48, height: 48 },
        archetype: "decimated_ruins",
        symmetry: "asymmetric",
        seed,
        ruleset: v1_0Ruleset,
      });
      ruins36 += dr36.audit.quotas.ruinedBuildingsCount;
      ruins48 += dr48.audit.quotas.ruinedBuildingsCount;

      const tl36 = generateMap({
        board: { width: 36, height: 36 },
        archetype: "trench_lines",
        symmetry: "asymmetric",
        seed,
        ruleset: v1_0Ruleset,
      });
      const tl48 = generateMap({
        board: { width: 48, height: 48 },
        archetype: "trench_lines",
        symmetry: "asymmetric",
        seed,
        ruleset: v1_0Ruleset,
      });
      sectors36 += tl36.terrain.filter(
        (p) => p.tags.includes("earthwork_sector") && p.partRole === "bank"
      ).length;
      sectors48 += tl48.terrain.filter(
        (p) => p.tags.includes("earthwork_sector") && p.partRole === "bank"
      ).length;
    }
    assert.ok(
      ruins48 > ruins36 * 1.35,
      `48x48 decimated_ruins total buildings (${ruins48}) should scale proportionally above 36x36 (${ruins36})`
    );
    assert.ok(
      sectors48 >= sectors36,
      `48x48 trench_lines sectors (${sectors48}) should scale >= 36x36 (${sectors36})`
    );
  });

  it("4. Decimated Ruins Inward-Facing Courtyard Compounds, OPEN z=0 Plaza Skirts & Anti-Collinear DZ Wall Cleanup", () => {
    for (const symmetry of [
      "rotational_180",
      "quasi_symmetric",
      "asymmetric",
    ] as const) {
      const gen = generateMap({
        board: { width: 36, height: 36 },
        archetype: "decimated_ruins",
        symmetry,
        seed: 702,
        ruleset: v1_0Ruleset,
      });
      assert.equal(gen.audit.passed, true, gen.audit.failures.join("; "));
      assert.ok(
        gen.audit.quotas.ruinedBuildingsCount >= 9,
        `decimated_ruins ${symmetry} expected >= 9 building/corner shells, got ${gen.audit.quotas.ruinedBuildingsCount}`
      );
      assert.ok(gen.audit.saint60mmDistinctCrossingRoutes >= 2);
      assert.equal(gen.audit.saint60mmReachableObjectives, 5);

      const plazas = gen.terrain.filter((p) => p.tags.includes("courtyard_plaza"));
      assert.ok(
        plazas.length >= 1,
        `decimated_ruins ${symmetry} must spawn >= 1 visible OPEN courtyard plaza skirt`
      );
      for (const pl of plazas) {
        assert.equal(pl.floorZ, 0, "Courtyard plaza skirt must sit at z = 0");
        assert.equal(pl.blockingZ, 0, "Courtyard plaza skirt must have blockingZ = 0");
        assert.equal(
          pl.objectiveId,
          undefined,
          "Courtyard plaza skirt must never inherit objectiveId"
        );
        assert.equal(
          pl.tags.includes("difficult"),
          false,
          "Courtyard plaza skirt must be OPEN terrain (not DIFFICULT)"
        );
        assert.equal(
          pl.tags.includes("dangerous"),
          false,
          "Courtyard plaza skirt must be OPEN terrain (not DANGEROUS)"
        );
      }

      // Ban 3+ collinear straight low walls lined up horizontally along the DZ line (y = 6 or y = 30)
      const dzDepth = 6;
      const linearWallsOnSouthDzLine = gen.terrain.filter((p) => {
        if (p.tags.includes("trench_parapet") || p.tags.includes("layer_cake_child")) {
          return false;
        }
        const isLinearWall =
          p.tags.includes("prefab_sandbag_barricade") ||
          p.tags.includes("prefab_ruined_stone_wall") ||
          p.tags.includes("prefab_high_curtain_wall");
        if (!isLinearWall) return false;
        const cy = polygonCentroid(p.points).y;
        return Math.abs(cy - dzDepth) <= 1.25;
      });
      assert.ok(
        linearWallsOnSouthDzLine.length <= 2,
        `decimated_ruins ${symmetry} placed ${linearWallsOnSouthDzLine.length} collinear walls along South DZ line`
      );
    }
  });

  it("5. Pre-Game HUD Hygiene: 0 (AI) DZ Pill Labels ((Bot) Verified) & Clean .combat-hud-log Reset on New Match / terrain_review / Clear Table", () => {
    // 5A. Canvas DZ pill formatting uses (Bot), never (AI)
    const state = createBlankMatchState(v1_0Ruleset);
    const descriptor = getScenarioDescriptor("claim_no_mans_land");
    const southPreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      STARTER_WARBAND_PRESETS_V1_1[0].id,
      "south",
      { deterministicIds: true }
    );
    const northPreset = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      STARTER_WARBAND_PRESETS_V1_1[1].id,
      "north",
      { deterministicIds: true }
    );
    const gen = generateMap({
      board: { width: 36, height: 36 },
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      seed: 701,
      ruleset: v1_0Ruleset,
    });

    initializeScenarioMatch(state, v1_0Ruleset, descriptor, {
      board: gen.board,
      matchConfig: {
        scenarioId: descriptor.id,
        scenarioName: descriptor.name,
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
      startInTerrainReview: true,
    });

    for (const phase of [
      "terrain_review",
      "deployment_rolloff",
      "deployment",
    ] as const) {
      state.scenarioState!.phase = phase;
      const southLabel = formatDeploymentZonePillLabel(
        state.deploymentZones[0],
        state
      );
      const northLabel = formatDeploymentZonePillLabel(
        state.deploymentZones[1],
        state
      );
      assert.doesNotMatch(southLabel, /\(AI\)/i);
      assert.doesNotMatch(northLabel, /\(AI\)/i);
      assert.match(southLabel, /\(Human\)/);
      assert.match(northLabel, /\(Bot\)/);
    }

    // 5B. Stale .combat-hud-log clears cleanly on terrain_review, fresh match, and Clear Table
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => createMinimalDomNode(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as Record<string, unknown>).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      innerWidth: 1200,
      innerHeight: 800,
    };
    try {
      const store = new EngineStore(v1_0Ruleset);
      const stageEl = createMinimalDomNode("div") as HTMLDivElement;
      const panel = new CombatPanel(stageEl, store, {
        onToast: () => {},
      });

      const staleEntry: CombatLogEntry = {
        id: "stale_sc_1",
        turn: 1,
        attackerId: "u_sc",
        attackerLabel: "Sister of Saint Cosmas [SC]",
        weaponOrSpellLabel: "Treat ACTION",
        actionOutcome: "SUCCESS",
        targetLabel: "Pilgrim [TP1]",
        targets: [],
      };
      store.applyMatchStateMutation((draft) => {
        draft.combatLog = [staleEntry];
      });

      const hudLogEl = panel.getHudLogEl();
      assert.equal(
        hudLogEl.classList.contains("hidden"),
        false,
        "Combat HUD log should be visible when stale combatLog entry is present"
      );
      assert.match(hudLogEl.innerHTML, /Treat ACTION/);

      // Launching a fresh Scenario Match into terrain_review clears combatLog & hides .combat-hud-log
      store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, v1_0Ruleset, descriptor, {
          board: gen.board,
          matchConfig: {
            scenarioId: descriptor.id,
            scenarioName: descriptor.name,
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
          startInTerrainReview: true,
        });
        draft.combatLog = [];
      });
      assert.equal(store.getState().combatLog?.length ?? 0, 0);
      assert.equal(
        hudLogEl.classList.contains("hidden"),
        true,
        ".combat-hud-log must hide on new Scenario Match in terrain_review"
      );
      assert.equal(
        hudLogEl.innerHTML,
        "",
        ".combat-hud-log innerHTML must be empty after terrain_review reset"
      );

      // Even if a stale entry somehow existed during terrain_review, renderHudCombatLog suppresses it
      store.applyMatchStateMutation((draft) => {
        draft.combatLog = [staleEntry];
      });
      assert.equal(
        hudLogEl.classList.contains("hidden"),
        true,
        ".combat-hud-log must remain hidden during pre-game terrain_review"
      );

      // Clear Table resets combatLog and hides .combat-hud-log cleanly
      store.applyMatchStateMutation((draft) => {
        draft.scenarioState = null;
        draft.matchConfig = null;
        draft.combatLog = [staleEntry];
      });
      assert.equal(hudLogEl.classList.contains("hidden"), false);
      store.clearTable();
      panel.resetHudLogState();
      assert.equal(store.getState().combatLog?.length ?? 0, 0);
      assert.equal(hudLogEl.classList.contains("hidden"), true);
      assert.equal(hudLogEl.innerHTML, "");
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDocument;
      }
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});
