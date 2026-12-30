import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  computeLoS25D,
  collectMatchStateUnitLoSOccluders,
  measureBaseEdgeGap2D,
} from "../src/engine/geometry";
import {
  getTerrainPieceLayerTopZ,
  planTerrainAndObjectiveDrawOrder,
  resolveObjectiveStandableFloorZ,
  selectRepresentativeFloorPillIds,
  type CanvasRenderContext,
  type ScreenBadgeBox,
} from "../src/engine/canvas/canvasTypes";
import {
  drawTerrainPiece,
  drawXRayLedgeRimsAndLadderSurfaces,
  drawXRayTerrainPills,
  drawXRayWalkableDeckTint,
} from "../src/engine/canvas/drawTerrain";
import {
  drawNormalTerrainMicroBadges,
  drawObjectiveFloorReticle,
  drawScoutGhostsOverlay,
} from "../src/engine/canvas/drawOverlays";
import {
  buildProjectedScoutState,
  hitTestProjectedOpposingUnit,
  hitTestScoutGhosts,
  isPreActivationScoutModeEligible,
  snapScoutGhostPose,
  type ScoutGhostPose,
} from "../src/engine/canvas/scoutGhosts";
import { EngineStore } from "../src/engine/state";
import type {
  MatchState,
  ScenarioMarker,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildScoutCanvasOverlayBundle,
  classifyScoutGhostReachability,
  computeScoutIncomingExposure,
  evaluateScoutOutgoingPreview,
  extractUnitCombatActions,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  DEFAULT_XCOM_DOCK_WIDTH_PX,
  resolveRightDockedXcomCardPlacement,
} from "../src/ui/bottomHudClearance";
import { ScoutGhostPill } from "../src/ui/scoutGhostPill";
import { XcomHoverCard } from "../src/ui/xcomHoverCard";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function readOrderedStyleCss(): string {
  const entryPath = path.join(REPO_ROOT, "src", "style.css");
  const entry = fs.readFileSync(entryPath, "utf8");
  const chunks: string[] = [entry];
  const importRegex = /@import\s+["']([^"']+)["']\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(entry)) !== null) {
    const resolved = path.resolve(path.dirname(entryPath), match[1]);
    if (fs.existsSync(resolved)) {
      chunks.push(fs.readFileSync(resolved, "utf8"));
    }
  }
  return chunks.join("\n");
}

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
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(name)) {
        this.set.delete(name);
        return false;
      }
      this.set.add(name);
      return true;
    }
    if (force) {
      this.set.add(name);
      return true;
    }
    this.set.delete(name);
    return false;
  }
  toString(): string {
    return Array.from(this.set).join(" ");
  }
}

class MiniElement {
  tagName: string;
  id = "";
  classList = new MiniClassList();
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    getPropertyValue: (k: string) => string;
  };
  attributes = new Map<string, string>();
  children: MiniElement[] = [];
  innerHTML = "";
  textContent = "";
  listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
    const rawStyle: Record<string, string> = {};
    this.style = Object.assign(rawStyle, {
      setProperty: (k: string, v: string) => {
        rawStyle[k] = v;
      },
      getPropertyValue: (k: string) => rawStyle[k] ?? "",
    });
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
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  appendChild(child: MiniElement): MiniElement {
    this.children.push(child);
    return child;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  querySelector<T = MiniElement>(_selector: string): T | null {
    return null;
  }
  querySelectorAll<T = MiniElement>(_selector: string): T[] {
    return [];
  }
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 0, top: 0, right: 1280, bottom: 900, width: 1280, height: 900 };
  }
}

function withMiniDom<T>(fn: () => T): T {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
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

function makeScoutTestState(): MatchState {
  const makeTrooper = (
    id: string,
    side: "south" | "north",
    code: string,
    name: string,
    opts?: {
      baseMm?: number;
      silhouetteHeight?: number;
      move?: number;
      rangedWeaponId?: string | null;
      meleeOnly?: boolean;
    }
  ): UnitProfile => {
    const eqIds = opts?.meleeOnly
      ? ["eq_trenchclub"]
      : [opts?.rangedWeaponId ?? "eq_boltactionrifle", "eq_trenchclub"];
    return {
      id,
      side,
      code,
      name,
      unitType: "Trooper",
      base: { kind: "round", mm: opts?.baseMm ?? 32 },
      silhouetteHeight: opts?.silhouetteHeight ?? 1.5,
      move: opts?.move ?? 6,
      fly: false,
      rangedDice: 1,
      meleeDice: 1,
      armour: 0,
      stats: { rangedDice: 1, meleeDice: 1, armour: 0 },
      keywords: ["HERETIC"],
      auras: [],
      loadout: {
        equipment: eqIds.map((eqId) => ({
          id: eqId,
          name: v1_0Ruleset.catalog.equipment[eqId]?.name ?? eqId,
        })),
        upgrades: [],
        abilities: [],
        keywords: [{ id: "HERETIC", name: "HERETIC" }],
        advancements: [],
        injuries: [],
      },
    };
  };

  const s1 = makeTrooper("s1", "south", "S1", "South Blocker", {
    baseMm: 60,
    silhouetteHeight: 3.0,
    move: 6,
  });
  const s2 = makeTrooper("s2", "south", "S2", "South Rifleman", {
    baseMm: 32,
    silhouetteHeight: 1.5,
    move: 6,
  });
  const n1 = makeTrooper("n1", "north", "N1", "North Shooter", {
    baseMm: 32,
    silhouetteHeight: 1.5,
    move: 6,
  });
  const n2 = makeTrooper("n2", "north", "N2", "North Locked Shooter", {
    baseMm: 32,
    silhouetteHeight: 1.5,
    move: 6,
  });
  const s3 = makeTrooper("s3", "south", "S3", "South Melee Pin", {
    baseMm: 32,
    silhouetteHeight: 1.5,
    move: 6,
    meleeOnly: true,
  });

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
      boardWidth: 36,
      boardHeight: 36,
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
    terrain: [
      {
        id: "elev_platform",
        label: "Elevated Deck",
        presetId: "hill",
        points: makeRectPoly(24, 14, 6, 6),
        floorZ: 3.0,
        blockingZ: 3.0,
        tags: ["elevated"],
        partRole: "floor",
        locked: true,
      },
      {
        id: "solid_pillar",
        label: "Stone Pillar",
        presetId: "blocker",
        points: makeRectPoly(16, 22, 2, 2),
        floorZ: 0,
        blockingZ: 4.5,
        tags: ["impassable", "non_standable", "wall"],
        partRole: "wall",
        locked: true,
      },
    ],
    scenarioMarkers: [],
    rosters: {
      south: { name: "South Force", profiles: [s1, s2, s3] },
      north: { name: "North Force", profiles: [n1, n2] },
    },
    units: {
      // s1 sits directly on the line between s2 (10, 8) and n1 (10, 26)
      s1: { x: 10, y: 15, z: 0, rot: 0, markers: {}, flags: [] },
      s2: { x: 10, y: 8, z: 0, rot: 0, markers: {}, flags: [] },
      // s3 engages n2 in 1" melee so n2 cannot shoot!
      s3: { x: 30, y: 24, z: 0, rot: 0, markers: {}, flags: [] },
      n1: { x: 10, y: 26, z: 0, rot: 180, markers: {}, flags: [] },
      n2: { x: 30, y: 25.5, z: 0, rot: 180, markers: {}, flags: [] },
    },
    rollLog: [],
    combatLog: [],
    actionLog: [],
    note: "",
  };
}

describe("M7F.6 — Deliverable 1: #xcom-hover-card Dual-Scrollbar Elimination & Single-Line Stat Fit", () => {
  it("enforces overflow-x: hidden, box-sizing, single-line stat headers, zero pseudo-element stack overflow, and generous desktop headroom", () => {
    const css = readOrderedStyleCss();

    const cardRuleMatch = css.match(/\.xcom-hover-card\s*\{([\s\S]*?)\}/);
    assert.ok(cardRuleMatch, "Missing .xcom-hover-card CSS rule");
    const cardBody = cardRuleMatch[1];
    assert.match(cardBody, /overflow-x:\s*hidden\s*;/);
    assert.match(cardBody, /overflow-y:\s*auto\s*;/);
    assert.match(cardBody, /overscroll-behavior:\s*contain\s*;/);
    assert.match(cardBody, /box-sizing:\s*border-box\s*;/);
    const widthMatch = cardBody.match(/width:\s*(\d+)px\s*;/);
    assert.ok(widthMatch, "Expected explicit px width on .xcom-hover-card");
    const widthPx = Number(widthMatch[1]);
    assert.ok(
      widthPx >= 348 && widthPx <= 364,
      `Expected .xcom-hover-card width in 348..364px, got ${widthPx}px`
    );
    assert.equal(DEFAULT_XCOM_DOCK_WIDTH_PX, widthPx);

    assert.match(
      css,
      /\.xcom-hover-card\s*>\s*\*\s*\{[\s\S]*?min-width:\s*0\s*;/,
      "Direct children of .xcom-hover-card must set min-width: 0 to prevent horizontal overflow"
    );

    const lblMatch = css.match(/\.xcom-odd-lbl\s*\{([\s\S]*?)\}/);
    assert.ok(lblMatch, "Missing .xcom-odd-lbl CSS rule");
    assert.match(
      lblMatch[1],
      /white-space:\s*nowrap\s*;/,
      "Stat box headers (HIT / DOWN (IF HIT) / KILL (IF HIT)) must stay single-line"
    );

    assert.equal(
      /\.xcom-hover-card\.is-stacked::before/.test(css),
      false,
      "Stacked card depth must not use translated ::before/::after pseudo-elements inside the scroll container"
    );
    assert.match(
      css,
      /\.xcom-hover-card\.is-stacked\s*\{[\s\S]*?box-shadow:/,
      "Stacked card depth should use layered box-shadow outside the scroll box"
    );

    // Desktop 900px and 1080px viewport headroom via resolveRightDockedXcomCardPlacement
    const desktop900 = resolveRightDockedXcomCardPlacement({
      stageRect: { left: 0, top: 0, width: 1280, height: 852 },
      benchBarRect: {
        left: 848,
        top: 10,
        right: 1268,
        bottom: 92,
        width: 420,
        height: 82,
      },
      combatHudLogRect: {
        left: 948,
        top: 100,
        right: 1268,
        bottom: 138,
        width: 320,
        height: 38,
      },
      bottomClearancePx: 124,
      cardWidthPx: DEFAULT_XCOM_DOCK_WIDTH_PX,
    });
    assert.equal(desktop900.topPx, 146);
    assert.ok(
      desktop900.maxHeightPx >= 560,
      `Expected >=560px desktop headroom on 900px viewport so expanded BLAST cards never scroll, got ${desktop900.maxHeightPx}px`
    );

    // Verify XcomHoverCard renders `👁 SCOUT PREVIEW` badge in both compact & expanded modes
    withMiniDom(() => {
      const stage = new MiniElement("div");
      const mem = new Map<string, string>();
      const card = new XcomHoverCard(stage as unknown as HTMLElement, {
        storage: {
          getItem: (k) => mem.get(k) ?? null,
          setItem: (k, v) => {
            mem.set(k, v);
          },
        },
      });
      const st = makeScoutTestState();
      const proj = buildProjectedScoutState(st, [
        { unitId: "s1", x: 20, y: 15, z: 0, rot: 0, orderIndex: 1 },
      ]);
      const rifle = extractUnitCombatActions(proj, v1_0Ruleset, "s2", {
        ignoreActivationLocks: true,
      }).find((a) => a.isRangedAttack)!;
      const preview = buildCombatPreviewContext({
        state: proj,
        ruleset: v1_0Ruleset,
        attackerId: "s2",
        action: rifle,
        targetUnitId: "n1",
      })!;

      card.update(
        {
          cursorScreen: { x: 400, y: 300 },
          scoutPreview: {
            attackerCode: "S2",
            attackerName: "South Rifleman",
            isEnemyGhost: false,
          },
        },
        preview
      );
      const root = card.getRootEl() as unknown as MiniElement;
      assert.equal(root.classList.contains("is-scout-preview"), true);
      assert.ok(root.innerHTML.includes("data-xcom-scout-preview"));
      assert.ok(root.innerHTML.includes("👁 SCOUT PREVIEW"));

      card.setExpanded(true);
      assert.ok(root.innerHTML.includes("👁 SCOUT PREVIEW"));
      assert.ok(root.innerHTML.includes("DOWN (IF HIT)"));
      assert.ok(root.innerHTML.includes("KILL (IF HIT)"));
      assert.ok(root.innerHTML.includes("👁 Scout Preview (read-only)"));
    });
  });
});

describe("M7F.6 — Deliverable 2: Elevation-Aware Objective Floor Reticles & Post-Terrain Pill Pass", () => {
  it("resolves objFloorZ to walkable floor beneath non_standable interior pillars/lofts and elevated topZ on hills/bastions", () => {
    const ruinTerrain: TerrainPiece[] = [
      {
        id: "ruin_floor",
        label: "Ruin Floor",
        presetId: "ruin",
        points: makeRectPoly(6, 6, 8, 8),
        floorZ: 0,
        blockingZ: 0,
        tags: ["ruined_building"],
        partRole: "footprint",
        compoundId: "ruin_a",
        locked: true,
      },
      {
        id: "ruin_center_pillar",
        label: "Central Pillar",
        presetId: "blocker",
        points: makeRectPoly(9.6, 9.6, 0.8, 0.8),
        floorZ: 0,
        blockingZ: 4.5,
        tags: ["impassable", "non_standable", "wall"],
        partRole: "wall",
        compoundId: "ruin_a",
        locked: true,
      },
      {
        id: "ruin_upper_loft",
        label: "Upper Loft",
        presetId: "ruin",
        points: makeRectPoly(8, 8, 4, 4),
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.5,
        tags: ["elevated"],
        partRole: "floor",
        compoundId: "ruin_a",
        locked: true,
      },
      {
        id: "bastion_deck",
        label: "Bastion Deck",
        presetId: "hill",
        points: makeRectPoly(20, 20, 8, 8),
        floorZ: 5.0,
        blockingZ: 5.0,
        tags: ["high_ground", "elevated"],
        partRole: "floor",
        compoundId: "bastion_b",
        locked: true,
      },
      {
        id: "bastion_parapet",
        label: "Bastion Parapet",
        presetId: "low_wall",
        points: makeRectPoly(23.5, 23.5, 1.0, 1.0),
        floorZ: 5.0,
        blockingZ: 5.75,
        tags: ["high_ground", "non_standable", "cover"],
        partRole: "cover",
        compoundId: "bastion_b",
        locked: true,
      },
      {
        id: "sunken_trench",
        label: "Sunken Trench",
        presetId: "trench",
        points: makeRectPoly(2, 22, 6, 4),
        floorZ: -2.0,
        blockingZ: 0,
        tags: ["trench"],
        partRole: "trench_lane",
        locked: true,
      },
    ];

    // Objective centered directly on the interior blocking pillar + under overhanging loft -> walkable floor z = 0
    assert.equal(
      resolveObjectiveStandableFloorZ({ x: 10, y: 10 }, ruinTerrain),
      0
    );
    // Objective centered on walkable +5.0" bastion (even touching a +5.75" non_standable parapet) -> walkable topZ = 5.0
    assert.equal(
      resolveObjectiveStandableFloorZ({ x: 24, y: 24 }, ruinTerrain),
      5.0
    );
    // Objective inside a sunken trench -> floorZ = -2.0
    assert.equal(
      resolveObjectiveStandableFloorZ({ x: 5, y: 24 }, ruinTerrain),
      -2.0
    );
    // Sunken trench layerTopZ stays recessed at -2.0 while blocking pillar sits at 4.5
    assert.equal(getTerrainPieceLayerTopZ(ruinTerrain[5]), -2.0);
    assert.equal(getTerrainPieceLayerTopZ(ruinTerrain[1]), 4.5);

    const markers: ScenarioMarker[] = [
      {
        id: "obj_ruin",
        label: "OBJ 1",
        kind: "objective",
        x: 10,
        y: 10,
        z: 0,
        controlledBy: "neutral",
      },
      {
        id: "obj_bastion",
        label: "OBJ 2",
        kind: "objective",
        x: 24,
        y: 24,
        z: 5,
        controlledBy: "south",
      },
    ];

    const plan = planTerrainAndObjectiveDrawOrder(ruinTerrain, markers);
    const idxOf = (
      pred: (item: (typeof plan)[number]) => boolean
    ): number => plan.findIndex(pred);

    const floorIdx = idxOf(
      (x) => x.kind === "terrain" && x.piece.id === "ruin_floor"
    );
    const objRuinIdx = idxOf(
      (x) => x.kind === "objective_reticle" && x.marker.id === "obj_ruin"
    );
    const pillarIdx = idxOf(
      (x) => x.kind === "terrain" && x.piece.id === "ruin_center_pillar"
    );
    const loftIdx = idxOf(
      (x) => x.kind === "terrain" && x.piece.id === "ruin_upper_loft"
    );
    const bastionIdx = idxOf(
      (x) => x.kind === "terrain" && x.piece.id === "bastion_deck"
    );
    const objBastionIdx = idxOf(
      (x) => x.kind === "objective_reticle" && x.marker.id === "obj_bastion"
    );
    const parapetIdx = idxOf(
      (x) => x.kind === "terrain" && x.piece.id === "bastion_parapet"
    );

    assert.ok(
      floorIdx < objRuinIdx,
      "Ground floor must draw BEFORE z=0 objective reticle"
    );
    assert.ok(
      objRuinIdx < pillarIdx,
      "Interior blocking pillar (topZ 4.5 > 0) must draw ABOVE z=0 objective reticle"
    );
    assert.ok(
      objRuinIdx < loftIdx,
      "Upper loft (topZ 3.0 > 0) must draw ABOVE z=0 objective reticle"
    );
    assert.ok(
      bastionIdx < objBastionIdx,
      "Walkable +5.0\" bastion deck must draw BEFORE z=5.0 objective reticle"
    );
    assert.ok(
      objBastionIdx < parapetIdx,
      "Non-standable +5.75\" parapet must draw ABOVE z=5.0 objective reticle"
    );
  });

  it("flushes all terrain & X-Ray pills strictly after terrain polygons, aperture ticks, and objective floor reticles, with 0 ruleset IDs in src/engine/", () => {
    const store = new EngineStore(v1_0Ruleset);
    const terrain: TerrainPiece[] = [
      {
        id: "r_floor",
        label: "Ruin Floor",
        presetId: "ruin",
        points: makeRectPoly(10, 10, 8, 8),
        floorZ: 0,
        blockingZ: 0,
        tags: ["ruined_building"],
        partRole: "footprint",
        compoundId: "ruin_1",
        locked: true,
      },
      {
        id: "r_breach",
        label: "Breach",
        presetId: "ruin",
        points: makeRectPoly(13, 10, 2, 0.6),
        floorZ: 0,
        blockingZ: 0,
        tags: ["aperture_breach_both"],
        partRole: "breach",
        compoundId: "ruin_1",
        locked: true,
      },
      {
        id: "r_win",
        label: "Window",
        presetId: "ruin",
        points: makeRectPoly(10, 13, 0.6, 2),
        floorZ: 0,
        blockingZ: 1.0,
        tags: ["cover"],
        partRole: "window",
        compoundId: "ruin_1",
        locked: true,
      },
      {
        id: "r_pillar",
        label: "Interior Pillar",
        presetId: "blocker",
        points: makeRectPoly(13.6, 13.6, 0.8, 0.8),
        floorZ: 0,
        blockingZ: 4.0,
        tags: ["impassable", "non_standable", "wall"],
        partRole: "wall",
        compoundId: "ruin_1",
        locked: true,
      },
      {
        id: "r_loft",
        label: "Upper Deck",
        presetId: "ruin",
        points: makeRectPoly(14, 14, 4, 4),
        floorZ: 3.0,
        blockingZ: 3.0,
        undersideZ: 2.5,
        tags: ["elevated"],
        partRole: "floor",
        compoundId: "ruin_1",
        locked: true,
      },
    ];
    const objMarker: ScenarioMarker = {
      id: "obj_1",
      label: "OBJ 1",
      kind: "objective",
      x: 14,
      y: 14,
      z: 0,
      controlledBy: "neutral",
    };

    const events: string[] = [];
    const mockCtx = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      ellipse: () => {},
      rect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      clip: () => {},
      setLineDash: () => {},
      fill: () => {
        events.push("fill");
      },
      stroke: () => {
        events.push("stroke");
      },
      strokeText: (t: string) => {
        events.push(`strokeText:${t}`);
      },
      fillText: (t: string) => {
        events.push(`text:${t}`);
      },
      measureText: (t: string) => ({ width: t.length * 6 }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      lineDashOffset: 0,
      globalAlpha: 1,
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;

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
      worldToScreen: (wx, wy) => ({ x: 100 + wx * 20, y: 700 - wy * 20 }),
      screenToWorld: (sx, sy) => ({ x: (sx - 100) / 20, y: (700 - sy) / 20 }),
    };

    for (const xray of [false, true]) {
      events.length = 0;
      const order = planTerrainAndObjectiveDrawOrder(terrain, [objMarker]);
      for (const item of order) {
        if (item.kind === "terrain") {
          events.push(`terrain:${item.piece.id}`);
          drawTerrainPiece(
            rc,
            mockCtx,
            item.piece,
            false,
            false,
            xray,
            false,
            terrain,
            "full",
            false
          );
          if (xray) {
            drawXRayWalkableDeckTint(rc, mockCtx, item.piece, terrain);
          }
        } else {
          events.push(`obj_reticle:${item.marker.id}`);
          drawObjectiveFloorReticle(rc, mockCtx, item.marker, false, false);
        }
      }
      const climbs = xray
        ? drawXRayLedgeRimsAndLadderSurfaces(rc, mockCtx, terrain)
        : undefined;
      events.push("pill_pass_start");
      const floorPillIds = selectRepresentativeFloorPillIds(terrain);
      const boxes: ScreenBadgeBox[] = [];
      if (!xray) {
        drawNormalTerrainMicroBadges(
          rc,
          mockCtx,
          terrain,
          floorPillIds,
          null,
          null,
          null,
          null,
          "full",
          false,
          [],
          boxes,
          []
        );
      } else {
        drawXRayTerrainPills(rc, mockCtx, terrain, floorPillIds, boxes, [], climbs);
      }

      const pillPassIdx = events.indexOf("pill_pass_start");
      const lastTerrainIdx = Math.max(
        events.indexOf("terrain:r_pillar"),
        events.indexOf("terrain:r_win"),
        events.indexOf("terrain:r_breach"),
        events.indexOf("terrain:r_loft")
      );
      const objReticleIdx = events.indexOf("obj_reticle:obj_1");
      const firstPillTextIdx = events.findIndex((e) =>
        /^text:(BREACH|WIN|Z \+)/.test(e)
      );

      assert.ok(
        objReticleIdx < events.indexOf("terrain:r_pillar"),
        `[xray=${xray}] Objective floor reticle must draw before taller interior pillar`
      );
      assert.ok(
        lastTerrainIdx < pillPassIdx && pillPassIdx < firstPillTextIdx,
        `[xray=${xray}] All terrain geometry & aperture ticks must finish before unified pill pass flushes pills`
      );
    }

    // Strict engine boundary audit: 0 catalog/scenario/faction IDs in new engine files
    for (const rel of [
      "src/engine/canvas/scoutGhosts.ts",
      "src/engine/canvas/overlays/drawScoutGhosts.ts",
    ]) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        /(heretic_legion|iron_sultanate|new_antioch|black_grail|trench_pilgrims|claim_no_mans_land|the_high_ground|supply_raid|relic_hunt|from_below|sin_eater|murad)/i.test(
          content
        ),
        false,
        `${rel} must remain 100% rules-agnostic with 0 faction/item/scenario IDs`
      );
    }
  });
});

describe("M7F.6 — Deliverable 3: Transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`)", () => {
  it("enforces activation eligibility gate, snaps to standable floorZ without base overlap, and leaves MatchState & Undo untouched", () => {
    const baseState = makeScoutTestState();

    // Activation gate checks
    assert.equal(
      isPreActivationScoutModeEligible({
        state: baseState,
        refereeOverride: false,
        isGameplayDispatchLocked: false,
        isReplayActive: false,
        isShowcasePlaying: false,
        isCleanHud: false,
        hasCombatTargeting: false,
        hasCanvasPickMode: false,
      }),
      true
    );
    assert.equal(
      isPreActivationScoutModeEligible({
        state: baseState,
        refereeOverride: true,
        isGameplayDispatchLocked: false,
        isReplayActive: false,
        isShowcasePlaying: false,
        isCleanHud: false,
        hasCombatTargeting: false,
        hasCanvasPickMode: false,
      }),
      false,
      "Must disable scout mode when Referee Override is ON"
    );
    assert.equal(
      isPreActivationScoutModeEligible({
        state: baseState,
        refereeOverride: false,
        isGameplayDispatchLocked: true,
        isReplayActive: false,
        isShowcasePlaying: false,
        isCleanHud: false,
        hasCombatTargeting: false,
        hasCanvasPickMode: false,
      }),
      false,
      "Must disable scout mode during Sparring Bot turn"
    );
    assert.equal(
      isPreActivationScoutModeEligible({
        state: baseState,
        refereeOverride: false,
        isGameplayDispatchLocked: false,
        isReplayActive: true,
        isShowcasePlaying: false,
        isCleanHud: false,
        hasCombatTargeting: false,
        hasCanvasPickMode: false,
      }),
      false,
      "Must disable scout mode during Activation Replay"
    );
    assert.equal(
      isPreActivationScoutModeEligible({
        state: baseState,
        refereeOverride: false,
        isGameplayDispatchLocked: false,
        isReplayActive: false,
        isShowcasePlaying: true,
        isCleanHud: false,
        hasCombatTargeting: false,
        hasCanvasPickMode: false,
      }),
      false,
      "Must disable scout mode during Showcase Auto-Play"
    );

    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(baseState);
    const revBefore = store.getStateRevision();
    const jsonBefore = JSON.stringify(store.getState());

    const ghosts = new Map<string, ScoutGhostPose>();

    // 1. Snapping onto +3.0" elevated deck resolves standable z = 3.0
    const gElev = snapScoutGhostPose({
      state: baseState,
      ruleset: v1_0Ruleset,
      scoutGhosts: ghosts,
      unitId: "s2",
      desiredPos: { x: 27, y: 17 },
      orderIndex: 1,
    });
    assert.ok(gElev);
    assert.equal(gElev.z, 3.0);
    ghosts.set("s2", gElev);

    // 2. Dropping onto a non_standable blocking pillar pushes flush outside & stays on z = 0
    const gPillar = snapScoutGhostPose({
      state: baseState,
      ruleset: v1_0Ruleset,
      scoutGhosts: ghosts,
      unitId: "s1",
      desiredPos: { x: 17, y: 23 },
      orderIndex: 2,
    });
    assert.ok(gPillar);
    assert.equal(gPillar.z, 0, "Ghost must never perch on a non_standable pillar");

    // 3. Dropping a 2nd ghost right on top of gElev snaps flush outside gElev's base (no overlap)
    const gNonOverlap = snapScoutGhostPose({
      state: baseState,
      ruleset: v1_0Ruleset,
      scoutGhosts: ghosts,
      unitId: "s1",
      desiredPos: { x: gElev.x, y: gElev.y },
      orderIndex: 2,
    });
    assert.ok(gNonOverlap);
    const s1Prof = baseState.rosters.south.profiles.find((p) => p.id === "s1")!;
    const s2Prof = baseState.rosters.south.profiles.find((p) => p.id === "s2")!;
    const gap = measureBaseEdgeGap2D(
      { center: gNonOverlap, rot: gNonOverlap.rot, base: s1Prof.base },
      { center: gElev, rot: gElev.rot, base: s2Prof.base }
    ).gap2D;
    assert.ok(
      gap >= -0.02,
      `Projected ghost bases must never overlap, got gap ${gap.toFixed(3)}"`
    );

    // 4. Out-of-bounds drop clamps cleanly inside [R, boardWidth - R] x [R, boardHeight - R]
    const gClamped = snapScoutGhostPose({
      state: baseState,
      ruleset: v1_0Ruleset,
      scoutGhosts: new Map(),
      unitId: "s2",
      desiredPos: { x: -5, y: 45 },
      orderIndex: 1,
    });
    assert.ok(gClamped);
    assert.ok(gClamped.x >= 0.6 && gClamped.x <= 35.4);
    assert.ok(gClamped.y >= 0.6 && gClamped.y <= 35.4);

    // Zero MatchState or Undo mutations
    assert.equal(store.getStateRevision(), revBefore);
    assert.equal(JSON.stringify(store.getState()), jsonBefore);

    // Activating a unit immediately disables scout mode eligibility (driving auto-clear)
    const activated = applyMatchAction(
      baseState,
      { type: "start_activation", side: "south", unitId: "s2" },
      v1_0Ruleset
    );
    assert.equal(activated.ok, true);
    if (activated.ok) {
      assert.equal(
        isPreActivationScoutModeEligible({
          state: activated.state,
          refereeOverride: false,
          isGameplayDispatchLocked: false,
          isReplayActive: false,
          isShowcasePlaying: false,
          isCleanHud: false,
          hasCombatTargeting: false,
          hasCanvasPickMode: false,
        }),
        false,
        "Activating a unit must immediately fail scout eligibility & trigger auto-clear"
      );
    }
  });

  it("vacates ghosted origins to open LoS lanes, blocks LoS via shifted body-core cylinders, counts incoming exposure, and matches evaluateAttack odds symmetrically", () => {
    const state = makeScoutTestState();
    const s2Prof = state.rosters.south.profiles.find((p) => p.id === "s2")!;
    const n1Prof = state.rosters.north.profiles.find((p) => p.id === "n1")!;

    // Baseline: tall 60mm s1 at (10, 15) blocks LoS between s2 (10, 8) and n1 (10, 26)
    const baseLos = computeLoS25D({
      observerProfile: s2Prof,
      observerState: state.units.s2,
      targetProfile: n1Prof,
      targetState: state.units.n1,
      terrain: state.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      unitOccluders: collectMatchStateUnitLoSOccluders(
        state,
        v1_0Ruleset.statusFlags,
        ["s2", "n1"]
      ),
    });
    assert.equal(
      baseLos.status,
      "BLOCKED",
      "Baseline 60mm tall s1 should block LoS between s2 and n1"
    );

    // 1. Vacated origin lane opening: ghost s1 off the line to (20, 15), ghost s2 slightly forward to (10, 10)
    const ghostsLaneOpen = new Map<string, ScoutGhostPose>([
      ["s1", { unitId: "s1", x: 20, y: 15, z: 0, rot: 0, orderIndex: 1 }],
      ["s2", { unitId: "s2", x: 10, y: 10, z: 0, rot: 0, orderIndex: 2 }],
    ]);
    const projOpen = buildProjectedScoutState(state, ghostsLaneOpen);
    assert.notEqual(projOpen, state);
    assert.equal(
      state.units.s1.x,
      10,
      "buildProjectedScoutState must never mutate source MatchState"
    );

    const openLos = computeLoS25D({
      observerProfile: s2Prof,
      observerState: projOpen.units.s2,
      targetProfile: n1Prof,
      targetState: projOpen.units.n1,
      terrain: projOpen.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      unitOccluders: collectMatchStateUnitLoSOccluders(
        projOpen,
        v1_0Ruleset.statusFlags,
        ["s2", "n1"]
      ),
    });
    assert.equal(
      openLos.status,
      "CLEAR",
      "Vacating s1's real origin must open a CLEAR LoS lane for s2 -> n1"
    );

    // Incoming shooter exposure on s2: n1 can legally shoot s2 (1 shooter), while n2 is locked in 1" melee with s3!
    const expOpen = computeScoutIncomingExposure(projOpen, v1_0Ruleset, "s2");
    assert.equal(expOpen.length, 1);
    assert.equal(expOpen[0].shooterUnitId, "n1");
    assert.equal(expOpen[0].hasCover, false);

    // 2. Shifted body-core LoS blocking: move s1 ghost back onto the line at (10, 18) -> n1 is blocked from seeing s2!
    const ghostsBlocked = new Map<string, ScoutGhostPose>([
      ["s1", { unitId: "s1", x: 10, y: 18, z: 0, rot: 0, orderIndex: 1 }],
      ["s2", { unitId: "s2", x: 10, y: 10, z: 0, rot: 0, orderIndex: 2 }],
    ]);
    const projBlocked = buildProjectedScoutState(state, ghostsBlocked);
    const expBlocked = computeScoutIncomingExposure(
      projBlocked,
      v1_0Ruleset,
      "s2"
    );
    assert.equal(
      expBlocked.length,
      0,
      "Shifted s1 body-core cylinder must block n1's incoming shot onto s2"
    );

    // 3. Outgoing read-only preview matches direct buildCombatPreviewContext / evaluateAttack parity
    //    AND works symmetrically for an enemy ghost hovering a friendly unit!
    const scoutOut = evaluateScoutOutgoingPreview(
      projOpen,
      v1_0Ruleset,
      "s2",
      "n1"
    );
    assert.ok(scoutOut);
    assert.equal(scoutOut.outgoingLine.legal, true);
    assert.equal(scoutOut.outgoingLine.losStatus, "CLEAR");
    const directPreview = buildCombatPreviewContext({
      state: projOpen,
      ruleset: v1_0Ruleset,
      attackerId: "s2",
      action: scoutOut.preview.action,
      targetUnitId: "n1",
    })!;
    assert.equal(
      scoutOut.preview.odds?.action.hitProb,
      directPreview.odds?.action.hitProb
    );
    assert.equal(
      scoutOut.preview.odds?.outOfActionProb,
      directPreview.odds?.outOfActionProb
    );

    // Symmetric Enemy Ghost (n1 ghosted to (10, 22) hovering friendly s2)
    const enemyGhosts = new Map<string, ScoutGhostPose>([
      ["s1", { unitId: "s1", x: 20, y: 15, z: 0, rot: 0, orderIndex: 1 }],
      ["n1", { unitId: "n1", x: 10, y: 22, z: 0, rot: 180, orderIndex: 2 }],
    ]);
    const projEnemy = buildProjectedScoutState(state, enemyGhosts);
    const enemyOut = evaluateScoutOutgoingPreview(
      projEnemy,
      v1_0Ruleset,
      "n1",
      "s2"
    );
    assert.ok(enemyOut);
    assert.equal(enemyOut.outgoingLine.legal, true);
    assert.equal(enemyOut.outgoingLine.fromUnitId, "n1");
    assert.equal(enemyOut.outgoingLine.toUnitId, "s2");

    // Hit-testing projected opposing units hits enemy's ghost pose and skips vacated origin
    assert.equal(
      hitTestProjectedOpposingUnit(
        { x: 10, y: 22 },
        enemyGhosts,
        state,
        "s2",
        v1_0Ruleset.statusFlags
      ),
      "n1"
    );
    assert.equal(
      hitTestProjectedOpposingUnit(
        { x: 10, y: 26 },
        enemyGhosts,
        state,
        "s2",
        v1_0Ruleset.statusFlags
      ),
      null,
      "Vacated real origin of a ghosted enemy must not hit-test as an opposing target"
    );
    assert.equal(
      hitTestScoutGhosts({ x: 10, y: 22 }, enemyGhosts, state, "n1")?.unitId,
      "n1"
    );

    // 4. Reachability tiers: Move (<= 6"), Move + Dash (6..12"), Scout (> 12")
    const rMove = classifyScoutGhostReachability(state, v1_0Ruleset, "s2", {
      unitId: "s2",
      x: 10,
      y: 12,
      z: 0,
      rot: 0,
      orderIndex: 1,
    });
    assert.equal(rMove.tier, "move");
    assert.equal(rMove.label, "Move");

    const rDash = classifyScoutGhostReachability(state, v1_0Ruleset, "s2", {
      unitId: "s2",
      x: 10,
      y: 18,
      z: 0,
      rot: 0,
      orderIndex: 1,
    });
    assert.equal(rDash.tier, "move_dash");
    assert.equal(rDash.label, "Move + Dash");

    const rScout = classifyScoutGhostReachability(state, v1_0Ruleset, "s2", {
      unitId: "s2",
      x: 26,
      y: 28,
      z: 0,
      rot: 0,
      orderIndex: 1,
    });
    assert.equal(rScout.tier, "scout");
    assert.equal(rScout.label, "Scout");

    // 5. Full overlay bundle + ScoutGhostPill rendering + canvas overlay draw sanity
    const bundle = buildScoutCanvasOverlayBundle({
      state,
      ruleset: v1_0Ruleset,
      scoutGhosts: ghostsLaneOpen,
      focusedUnitId: "s2",
      hoveredTargetUnitId: "n1",
    });
    assert.equal(bundle.overlay.ghosts.length, 2);
    assert.equal(bundle.incomingCount, 1);
    assert.ok(bundle.overlay.outgoingLine);
    assert.ok(bundle.outgoingPreview);

    withMiniDom(() => {
      const stage = new MiniElement("div");
      let cleared = false;
      const pill = new ScoutGhostPill(stage as unknown as HTMLElement, {
        onClear: () => {
          cleared = true;
        },
      });
      const root = pill.getRootEl() as unknown as MiniElement;
      assert.equal(root.classList.contains("hidden"), true);

      pill.update({
        ghostCount: 2,
        focusedCode: "S2",
        focusedSide: "south",
        incomingCount: 1,
      });
      assert.equal(root.classList.contains("hidden"), false);
      assert.ok(root.innerHTML.includes("2 Ghosts"));
      assert.ok(root.innerHTML.includes("[S2]"));
      assert.ok(root.innerHTML.includes("⚠ Exposed: 1"));
      assert.ok(root.innerHTML.includes("✕ Clear [Esc]"));

      pill.update({
        ghostCount: 2,
        focusedCode: "S2",
        focusedSide: "south",
        incomingCount: 0,
      });
      assert.ok(root.innerHTML.includes("✓ Hidden"));

      pill.hide();
      assert.equal(root.classList.contains("hidden"), true);
      assert.equal(cleared, false);
    });

    // Smoke-render drawScoutGhostsOverlay with mock ctx
    const store = new EngineStore(v1_0Ruleset);
    store.replaceMatchState(state);
    let drawCalls = 0;
    const mockCtx = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      ellipse: () => {},
      setLineDash: () => {},
      fill: () => {
        drawCalls += 1;
      },
      stroke: () => {
        drawCalls += 1;
      },
      strokeText: () => {},
      fillText: () => {},
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;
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
      worldToScreen: (wx, wy) => ({ x: 100 + wx * 20, y: 700 - wy * 20 }),
      screenToWorld: (sx, sy) => ({ x: (sx - 100) / 20, y: (700 - sy) / 20 }),
    };
    drawScoutGhostsOverlay(rc, mockCtx, bundle.overlay, []);
    assert.ok(drawCalls > 10, "Expected drawScoutGhostsOverlay to paint ghosts, tethers & spokes");
  });
});
