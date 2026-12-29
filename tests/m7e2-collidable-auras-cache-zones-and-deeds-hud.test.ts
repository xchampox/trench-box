import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  placeViewportClampedAuraRimBadge,
  placeViewportClampedFloatingPill,
  screenRectsOverlap,
  type ScreenRect,
} from "../src/engine/canvas/labelDecollision";
import { distance2D, measureBaseEdgeGap2D } from "../src/engine/geometry";
import {
  buildScenarioCanvasOverlaySpec,
  clampReinforcementCursorToLegalRail,
  computeReinforcementRailAnalysis,
  initializeScenarioMatch,
  lockTerrainAndBeginDzRollOff,
  placePreDeployScenarioMarker,
  resolveDzChoiceAndStartDeployment,
  validateReinforcementPlacement,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  DeploymentZone,
  MatchState,
  Side,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  CLAIM_NO_MANS_LAND_SCENARIO,
  clampInfiltratorDeploymentCursor,
  clampSupplyCacheCursor,
  clearSupplyCacheZoneCache,
  collectInfiltratorExclusionDiscs,
  EARTHWORK_BASTION_HIGH_GROUND_IDS,
  ensureSupplyRaidData,
  evaluateInfiltratorDeployment,
  evaluateScenarioMarkerPlacement,
  generateMap,
  getCachedSupplyCacheLegalZone,
  getScenarioDescriptor,
  getSupplyCacheZoneCacheBuildCount,
  GREAT_WAR_SCENARIO,
  SUPPLY_RAID_SCENARIO,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import {
  clampCombatHudLogDragPosition,
  resolveGloriousDeedsOverlayTopPx,
} from "../src/ui/bottomHudClearance";
import { CONTEXTUAL_HELP_CONTROLS } from "../src/ui/contextualHelpOverlay";
import { GloriousDeedsOverlay } from "../src/ui/gloriousDeedsOverlay";
import { TurnHud } from "../src/ui/turnHud";
import { collectVisibleHudObstacles } from "../src/ui/xcomHoverCard";

/* ============================================================================
 * Shared Helpers
 * ========================================================================== */

function makeStdDzs(w = 36, h = 36, depth = 6): DeploymentZone[] {
  return [
    {
      id: "dz_south",
      side: "south",
      label: "South DZ",
      points: [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: depth },
        { x: 0, y: depth },
      ],
    },
    {
      id: "dz_north",
      side: "north",
      label: "North DZ",
      points: [
        { x: 0, y: h - depth },
        { x: w, y: h - depth },
        { x: w, y: h },
        { x: 0, y: h },
      ],
    },
  ];
}

function makeProfile(
  id: string,
  code: string,
  side: Side,
  opts?: {
    modelId?: string;
    keywords?: string[];
    equipmentIds?: string[];
    abilityIds?: string[];
    upgradeIds?: string[];
    mm?: number;
  }
): UnitProfile {
  return {
    id,
    code,
    name: `${code} Model`,
    side,
    ...(opts?.modelId ? { modelId: opts.modelId } : {}),
    unitType: "Trooper",
    base: { kind: "round", mm: opts?.mm ?? 32 },
    silhouetteHeight: 1.5,
    stats: { move: 6, ranged: 0, melee: 0, armour: 0 },
    keywords: opts?.keywords ?? [],
    auras: [],
    loadout: {
      equipment: (opts?.equipmentIds ?? []).map((eqId) => ({
        id: eqId,
        name: eqId,
        count: 1,
      })),
      abilities: (opts?.abilityIds ?? []).map((abId) => ({
        id: abId,
        name: abId,
      })),
      upgrades: (opts?.upgradeIds ?? []).map((upId) => ({
        id: upId,
        name: upId,
      })),
      advancements: [],
      skills: [],
      injuries: [],
      keywords: [],
      notes: "",
    },
  };
}

function makeImpassableWall(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): TerrainPiece {
  return {
    id,
    label: "Stone Ruin Wall",
    partRole: "wall",
    floorZ: 0,
    blockingZ: 3.0,
    tags: ["impassable", "blocking", "cover"],
    points: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
  };
}

/* ============================================================================
 * Minimal Headless DOM Harness for GloriousDeedsOverlay & TurnHud Tests
 * ========================================================================== */

class MiniClassList {
  private tokens = new Set<string>();
  setFromString(raw: string): void {
    this.tokens = new Set(String(raw || "").trim().split(/\s+/).filter(Boolean));
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(name)) {
        this.tokens.delete(name);
        return false;
      }
      this.tokens.add(name);
      return true;
    }
    if (force) this.tokens.add(name);
    else this.tokens.delete(name);
    return force;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
  toString(): string {
    return [...this.tokens].join(" ");
  }
}

class MiniElement {
  id = "";
  tagName: string;
  classList: MiniClassList;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: MiniElement[] = [];
  parentElement: MiniElement | null = null;
  scrollTop = 0;
  private _innerHTML = "";
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Array<(ev: unknown) => void>>();
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } = {
    left: 0,
    top: 0,
    right: 1200,
    bottom: 800,
    width: 1200,
    height: 800,
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new MiniClassList();
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(val: string) {
    this.classList.setFromString(val);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(val: string) {
    this._innerHTML = String(val);
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  appendChild(child: MiniElement): MiniElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter(
      (c) => c !== this
    );
    this.parentElement = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  dispatchEvent(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  click(): void {
    this.dispatchEvent("click", { target: this });
  }

  getBoundingClientRect() {
    return { ...this.rect };
  }

  querySelector<T = MiniElement>(selector: string): T | null {
    const found = this.querySelectorAll<T>(selector);
    return found[0] ?? null;
  }

  querySelectorAll<T = MiniElement>(selector: string): T[] {
    const out: MiniElement[] = [];
    const visit = (node: MiniElement): void => {
      for (const ch of node.children) {
        if (
          (selector.startsWith("#") && ch.id === selector.slice(1)) ||
          (selector.startsWith(".") && ch.classList.contains(selector.slice(1)))
        ) {
          out.push(ch);
        }
        visit(ch);
      }
    };
    visit(this);
    return out as unknown as T[];
  }
}

function withMiniDocument<T>(fn: (stage: MiniElement) => T): T {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const stage = new MiniElement("div");
  stage.id = "canvas-stage";
  stage.rect = {
    left: 0,
    top: 0,
    right: 1200,
    bottom: 800,
    width: 1200,
    height: 800,
  };
  const docStub = {
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: (sel: string) =>
      sel === "#canvas-stage" ? stage : stage.querySelector(sel),
    querySelectorAll: (sel: string) => stage.querySelectorAll(sel),
  };
  (globalThis as Record<string, unknown>).document = docStub;
  try {
    return fn(stage);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
  }
}

/* ============================================================================
 * M7E.2 Test Suite
 * ========================================================================== */

describe("M7E.2 — Collidable Anti-Infiltrator Auras, Reinforcement Rails, Supply Cache Zones, Floating Deeds HUD & Center Spire Trim", () => {
  it("1. Anti-Infiltrator Pointer Clamping: slides outside 16\" Binoculars & 12\" Guardian bubbles while preserving own_dz Safe Harbor & strict headless evaluator", () => {
    const state = createBlankMatchState(v1_0Ruleset);
    state.board = { width: 36, height: 36 };
    state.deploymentZones = makeStdDzs(36, 36, 6);

    const southInfil = makeProfile("s_infil", "IN", "south", {
      keywords: ["INFILTRATOR"],
    });
    const northBino = makeProfile("n_bino", "LT", "north", {
      equipmentIds: ["eq_binoculars"],
    });
    const northGuard = makeProfile("n_guard", "TC", "north", {
      modelId: "md_trenchcompanion",
      upgradeIds: ["ab_guardian"],
    });

    state.rosters.south.profiles = [southInfil];
    state.rosters.north.profiles = [northBino, northGuard];
    // Place North Binoculars at (18, 22) -> 16" bubble reaches down to y ≈ 4.74" (overlapping South +6" band y∈[6, 12] AND part of South own_dz!)
    state.units[northBino.id] = {
      x: 18,
      y: 22,
      z: 0,
      rot: 180,
      markers: {},
      flags: [],
    };
    // Place North Guardian at (6, 20) -> 12" bubble reaches down to y ≈ 6.74"
    state.units[northGuard.id] = {
      x: 6,
      y: 20,
      z: 0,
      rot: 180,
      markers: {},
      flags: [],
    };

    // 1a. Exclusion disc collection includes both 16" Binoculars and 12" Guardian
    const discs = collectInfiltratorExclusionDiscs(state, v1_0Ruleset, southInfil, {
      infiltratorMode: "normal",
      useNormalFallback: true,
    });
    assert.equal(discs.length, 2);
    assert.ok(discs.some((d) => d.label === '[LT] +16"' && d.auraInches === 16));
    assert.ok(discs.some((d) => d.label === '[TC] +12"' && d.auraInches === 12));

    // 1b. Own DZ Safe Harbor: hovering wholly inside South own_dz (18, 5.0) inside LT's 16" bubble is NOT pushed out!
    const safeHover = clampInfiltratorDeploymentCursor({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      cursorWorld: { x: 18, y: 5.0 },
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(safeHover.clamped, false);
    assert.equal(safeHover.usedSafeHarbor, true);
    assert.equal(safeHover.x, 18);
    assert.equal(safeHover.y, 5.0);

    // 1c. Hovering in South +6" band inside LT's 16" bubble (18, 10) -> raw evaluateInfiltratorDeployment rejects strictly
    const rawEval = evaluateInfiltratorDeployment({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      x: 18,
      y: 10,
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(rawEval.ok, false, "Strict raw evaluator must still reject un-clamped illegal pose");

    // 1d. Interactive clamp slides (18, 10) cleanly to nearest legal boundary (here own_dz Safe Harbor at y ≈ 5.37 is closer than pushing 12"+ sideways!)
    const clampedNearDz = clampInfiltratorDeploymentCursor({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      cursorWorld: { x: 18, y: 7.2 },
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(clampedNearDz.clamped, true);
    assert.equal(clampedNearDz.usedSafeHarbor, true);
    assert.equal(clampedNearDz.clampReasonPill, "🛡 Safe Harbor (Own DZ)");
    const evalClampedDz = evaluateInfiltratorDeployment({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      x: clampedNearDz.x,
      y: clampedNearDz.y,
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(evalClampedDz.ok, true);

    // 1e. Hovering near the eastern rim of LT's 16" bubble at (32, 11) -> rim projection is much closer than own_dz, slides cleanly outside 16" rim!
    const clampedToRim = clampInfiltratorDeploymentCursor({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      cursorWorld: { x: 31.2, y: 11.0 },
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(clampedToRim.clamped, true);
    assert.equal(clampedToRim.usedSafeHarbor, false);
    assert.equal(clampedToRim.clampReasonPill, '🛡 Clamped: [LT] +16"');
    const evalClampedRim = evaluateInfiltratorDeployment({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      x: clampedToRim.x,
      y: clampedToRim.y,
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(evalClampedRim.ok, true, "Clamped rim pose must pass strict evaluator");
    assert.equal(evalClampedRim.tier, "normal_dz_plus_6");

    // 1f. Hovering inside TC's 12" Guardian bubble near its west rim at (3, 10)
    const clampedGuard = clampInfiltratorDeploymentCursor({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      cursorWorld: { x: 11.0, y: 11.0 },
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(clampedGuard.clamped, true);
    const evalGuard = evaluateInfiltratorDeployment({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      x: clampedGuard.x,
      y: clampedGuard.y,
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
    });
    assert.equal(evalGuard.ok, true);

    // 1g. Referee override disables pointer clamping
    const refHover = clampInfiltratorDeploymentCursor({
      state,
      ruleset: v1_0Ruleset,
      profile: southInfil,
      cursorWorld: { x: 18, y: 10 },
      infiltratorMode: "normal",
      infiltratorBandInches: 6,
      useNormalFallback: true,
      refereeOverride: true,
    });
    assert.equal(refHover.clamped, false);
    assert.equal(refHover.x, 18);
    assert.equal(refHover.y, 10);
  });

  it("2. Viewport-Clamped Aura Rim Badges & Infiltrator Pill De-Collision: >=8px viewport inset & zero overlap with DZ pills / units", () => {
    const viewportW = 1000;
    const viewportH = 700;
    const northDzPill: ScreenRect = {
      minX: 400,
      maxX: 600,
      minY: 16,
      maxY: 38,
      kind: "dz_pill",
      text: "▲ North Deployment (6\")",
    };
    const unitRect: ScreenRect = {
      minX: 480,
      maxX: 520,
      minY: 340,
      maxY: 390,
      kind: "unit",
      text: "DC",
    };

    // Large 16" aura centered near top of viewport whose raw top rim (`y = 80 - 320 = -240`) clips far off top!
    const placedAura = placeViewportClampedAuraRimBadge({
      circleCenter: { x: 500, y: 80 },
      rxPx: 320,
      ryPx: 320,
      pillWidth: 74,
      pillHeight: 16,
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      occupiedRects: [northDzPill, unitRect],
      insetPx: 8,
      gapPx: 4,
      meta: { kind: "aura_label", text: '[LT] +16"' },
    });

    assert.ok(placedAura.rect.minY >= 8 - 1e-4, `Aura badge top must be >= 8px (got ${placedAura.rect.minY})`);
    assert.ok(placedAura.rect.maxY <= viewportH - 8 + 1e-4);
    assert.ok(placedAura.rect.minX >= 8 - 1e-4);
    assert.ok(placedAura.rect.maxX <= viewportW - 8 + 1e-4);
    assert.equal(
      screenRectsOverlap(placedAura.rect, northDzPill, 2),
      false,
      "Aura rim badge must not overlap North Deployment Zone pill"
    );

    // Stack 3 Infiltrator pills near the same anchor over `[DC]` — all 3 must de-collide cleanly!
    const occupied: ScreenRect[] = [unitRect];
    const p1 = placeViewportClampedFloatingPill({
      anchor: { x: 500, y: 365 },
      pillWidth: 160,
      pillHeight: 16,
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      occupiedRects: occupied,
      insetPx: 8,
      gapPx: 4,
      meta: { kind: "dz_guide", text: '▼ SOUTH +6" INFILTRATOR DZ' },
    });
    occupied.push(p1.rect);

    const p2 = placeViewportClampedFloatingPill({
      anchor: { x: 500, y: 365 },
      pillWidth: 175,
      pillHeight: 22,
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      occupiedRects: occupied,
      insetPx: 8,
      gapPx: 4,
      meta: { kind: "callout", text: '+6" INFIL LINE: FLUSH (0.00")' },
    });
    occupied.push(p2.rect);

    const p3 = placeViewportClampedFloatingPill({
      anchor: { x: 500, y: 365 },
      pillWidth: 145,
      pillHeight: 19,
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      occupiedRects: occupied,
      insetPx: 8,
      gapPx: 4,
      meta: { kind: "clamp_pill", text: '🛡 Clamped: [LT] +16"' },
    });

    for (const r of [p1.rect, p2.rect, p3.rect]) {
      assert.equal(screenRectsOverlap(r, unitRect, 1), false, "Infiltrator pills must clear [DC]");
      assert.ok(r.minX >= 8 - 1e-4 && r.maxX <= viewportW - 8 + 1e-4);
      assert.ok(r.minY >= 8 - 1e-4 && r.maxY <= viewportH - 8 + 1e-4);
    }
    assert.equal(screenRectsOverlap(p1.rect, p2.rect, 1), false);
    assert.equal(screenRectsOverlap(p1.rect, p3.rect, 1), false);
    assert.equal(screenRectsOverlap(p2.rect, p3.rect, 1), false);
  });

  it("3. Reinforcement DZ-Edge Rail Partitioning & 1D Collision Clamping: pushes cursor outside enemy >8.0\" bubbles onto legal DZ edge", () => {
    const state = createBlankMatchState(v1_0Ruleset);
    state.board = { width: 36, height: 36 };
    state.deploymentZones = makeStdDzs(36, 36, 6);

    const southReinf = makeProfile("s_reinf", "RF", "south");
    const northRaider = makeProfile("n_raider", "RD", "north");
    state.rosters.south.profiles = [southReinf];
    state.rosters.north.profiles = [northRaider];

    // Place enemy Raider near South edge at (18, 4) -> 8.0" bubble blocks x ∈ ~[9.8, 26.2] along y = 0.63!
    state.units[northRaider.id] = {
      x: 18,
      y: 4,
      z: 0,
      rot: 180,
      markers: {},
      flags: [],
    };

    state.matchConfig = {
      scenarioId: "relic_hunt",
      seed: 101,
      boardSize: "36x36",
      archetype: "no_mans_land",
      symmetry: "rotational_180",
      controllers: { south: "human", north: "human" },
    };
    state.scenarioState = {
      scenarioId: "relic_hunt",
      phase: "turn_start_reinforcements",
      activeDeedIds: [],
      claimedDeeds: {},
      startingMoraleCount: { south: 1, north: 1 },
      reinforcementQueueBySide: { south: [southReinf.id], north: [] },
      turnStartReinforcements: {
        turn: 2,
        rollOff: { south: 5, north: 2 },
        winnerSide: "south",
        waveLimit: 2,
        nextSide: "south",
        deployedThisTurn: { south: 0, north: 0 },
        skippedSides: { south: false, north: false },
      },
    };

    const desc = getScenarioDescriptor("relic_hunt");
    const analysis = computeReinforcementRailAnalysis(
      state,
      v1_0Ruleset,
      desc,
      southReinf
    );

    assert.ok(analysis.legalSegments.length >= 2, "Expected legal emerald intervals outside enemy >8.0\" bubble");
    assert.ok(analysis.blockedSegments.length >= 1, "Expected red blocked interval inside enemy >8.0\" bubble");
    assert.equal(analysis.exclusionDiscs.length, 1);
    assert.equal(analysis.exclusionDiscs[0].label, '[RD] >8.0"');

    // Hovering right behind enemy at (21, 0.5) must clamp onto the nearest legal emerald point to the east (~26.7+)
    const clamped = clampReinforcementCursorToLegalRail(
      state,
      v1_0Ruleset,
      desc,
      southReinf,
      { x: 21, y: 0.5 }
    );
    assert.equal(clamped.valid, true);
    assert.equal(clamped.clamped, true);
    assert.equal(clamped.clampReasonPill, '🛡 Clamped >8.0" from [RD]');

    // Verify clamped point strictly passes validateReinforcementPlacement & >8.0" base-to-base gap
    const strictCheck = validateReinforcementPlacement(
      state,
      v1_0Ruleset,
      desc,
      {
        unitId: southReinf.id,
        x: clamped.x,
        y: clamped.y,
        rot: 0,
        clampFlushToEdge: false,
      }
    );
    assert.equal(strictCheck.ok, true, "Clamped reinforcement point must pass strict edge & >8.0\" check");

    const gap2D = measureBaseEdgeGap2D(
      { center: { x: clamped.x, y: clamped.y }, rot: 0, base: southReinf.base },
      { center: { x: 18, y: 4 }, rot: 180, base: northRaider.base }
    ).gap2D;
    assert.ok(gap2D > 8.0, `Expected >8.0" rim gap from [RD], got ${gap2D.toFixed(3)}"`);

    // Overlay spec carries segmented bands & exclusion discs
    const spec = buildScenarioCanvasOverlaySpec(
      state,
      v1_0Ruleset,
      desc,
      { kind: "deploy_reinforcement", unitId: southReinf.id, side: "south" },
      { x: 21, y: 0.5 }
    );
    assert.ok(spec);
    assert.ok((spec.reinforcementEdgeBands?.[0]?.legalSegments?.length ?? 0) > 0);
    assert.ok((spec.reinforcementEdgeBands?.[0]?.blockedSegments?.length ?? 0) > 0);
    assert.equal(spec.deployGhost?.clampReasonPill, '🛡 Clamped >8.0" from [RD]');
  });

  it("4. Supply Cache Legal-Placement Zone, Cache Hit Efficiency & Non-Referee Pointer Clamping (while raw PLACE_SCENARIO_MARKER stays strict)", () => {
    clearSupplyCacheZoneCache();
    const state = createBlankMatchState(v1_0Ruleset);
    const dzs = makeStdDzs(36, 36, 6);
    const terrain = [makeImpassableWall("wall_mid", 16, 14, 20, 18)];

    // South = 6 models (Attacker), North = 5 models (Defender)
    const southProfiles = Array.from({ length: 6 }, (_, i) =>
      makeProfile(`s_${i}`, `S${i}`, "south")
    );
    const northProfiles = Array.from({ length: 5 }, (_, i) =>
      makeProfile(`n_${i}`, `N${i}`, "north")
    );

    const desc = getScenarioDescriptor("supply_raid");
    initializeScenarioMatch(state, v1_0Ruleset, desc, {
      matchConfig: {
        scenarioId: "supply_raid",
        scenarioName: "VII. Supply Raid",
        seed: 42,
        boardSize: "36x36",
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        controllers: { south: "human", north: "human" },
      },
      board: { width: 36, height: 36 },
      terrain,
      deploymentZones: dzs,
      scenarioMarkers: [],
      southRoster: { name: "South Force", profiles: southProfiles },
      northRoster: { name: "North Force", profiles: northProfiles },
      startInTerrainReview: false,
    });
    resolveDzChoiceAndStartDeployment(state, v1_0Ruleset, desc, {
      winnerSide: "south",
      chooseSouthEdge: true,
    });
    assert.equal(state.scenarioState?.phase, "pre_deploy_markers");

    const sr = ensureSupplyRaidData(state, v1_0Ruleset);
    assert.equal(sr.attackerSide, "south");
    assert.equal(sr.defenderSide, "north");

    // First zone build
    const zone1 = getCachedSupplyCacheLegalZone(state, v1_0Ruleset, "north");
    assert.equal(zone1.hasAnyLegalSpot, true);
    assert.ok(zone1.legalZone.fillRects.length > 0);
    assert.ok(zone1.legalZone.contourSegments.length > 0);
    assert.ok(zone1.boundaryPoints.length > 0);
    const buildsAfterFirst = getSupplyCacheZoneCacheBuildCount();

    // 4a. Test clamping against <=6" board edge
    const edgeClamp = clampSupplyCacheCursor(state, v1_0Ruleset, "north", {
      x: 2.0,
      y: 25.0,
    });
    assert.equal(edgeClamp.valid, true);
    assert.equal(edgeClamp.clamped, true);
    assert.equal(edgeClamp.clampReasonPill, '🛡 Clamped: >6.0" Edge');
    assert.equal(
      evaluateScenarioMarkerPlacement(state, v1_0Ruleset, "north", edgeClamp.point).ok,
      true
    );

    // 4b. Test clamping against <=12" Attacker DZ (South y<=6 -> invalid for y<=18)
    const atkClamp = clampSupplyCacheCursor(state, v1_0Ruleset, "north", {
      x: 10.0,
      y: 12.0,
    });
    assert.equal(atkClamp.valid, true);
    assert.equal(atkClamp.clamped, true);
    assert.equal(atkClamp.clampReasonPill, '🛡 Clamped: >12.0" Attacker DZ');
    assert.ok(atkClamp.point.y > 18.0);
    assert.equal(
      evaluateScenarioMarkerPlacement(state, v1_0Ruleset, "north", atkClamp.point).ok,
      true
    );

    // 4c. Test clamping against <=1.0" Impassable terrain wall (16..20, 14..18) -> center at (18, 18.5) is <=1" from wall!
    const wallClamp = clampSupplyCacheCursor(state, v1_0Ruleset, "north", {
      x: 18.0,
      y: 18.4,
    });
    assert.equal(wallClamp.valid, true);
    assert.equal(wallClamp.clamped, true);
    assert.equal(wallClamp.clampReasonPill, '🛡 Clamped: >1.0" Impassable');
    assert.equal(
      evaluateScenarioMarkerPlacement(state, v1_0Ruleset, "north", wallClamp.point).ok,
      true
    );

    // Verify ZERO cache rebuilds across repeated cursor moves before placing a Cache!
    assert.equal(
      getSupplyCacheZoneCacheBuildCount(),
      buildsAfterFirst,
      "Expected 0 grid rebuilds during repeated mousemove clamps"
    );

    // 4d. Strict headless packet validation still rejects illegal coordinates!
    const rawIllegal = placePreDeployScenarioMarker(
      state,
      v1_0Ruleset,
      desc,
      "north",
      { x: 2.0, y: 25.0 }
    );
    assert.equal(rawIllegal.ok, false, "Raw PLACE_SCENARIO_MARKER must still reject illegal coords");

    // 4e. Place Cache 1 inside Defender DZ (North y∈[30,36] -> e.g. (18, 29.5) is outside, (18, 29.8) wait: North DZ is y∈[30, 36] & edge>6 means y<30, so let's make 12" DZ on 48x48 or check Defender DZ cap with 8" DZ!)
    state.deploymentZones = makeStdDzs(36, 36, 8);
    // Now North Defender DZ is y ∈ [28, 36], so (18, 29) is inside Defender DZ and >6" from top edge (y=36)!
    const placeDef1 = placePreDeployScenarioMarker(
      state,
      v1_0Ruleset,
      desc,
      "north",
      { x: 18, y: 29 }
    );
    assert.equal(placeDef1.ok, true);

    // 4f. Hovering near Cache 1 (18, 29) at (18, 25) violates >6.0" from CACHE 1
    const cacheClamp = clampSupplyCacheCursor(state, v1_0Ruleset, "south", {
      x: 18,
      y: 25,
    });
    assert.equal(cacheClamp.valid, true);
    assert.equal(cacheClamp.clamped, true);
    assert.equal(cacheClamp.clampReasonPill, '🛡 Clamped: >6.0" from CACHE 1');
    assert.ok(distance2D(cacheClamp.point, { x: 18, y: 29 }) > 6.0);
    assert.equal(
      evaluateScenarioMarkerPlacement(state, v1_0Ruleset, "south", cacheClamp.point).ok,
      true
    );

    // 4g. Hovering elsewhere inside Defender DZ at (9, 29) violates Defender DZ (1/1) cap!
    const defCapClamp = clampSupplyCacheCursor(state, v1_0Ruleset, "south", {
      x: 9,
      y: 29,
    });
    assert.equal(defCapClamp.valid, true);
    assert.equal(defCapClamp.clamped, true);
    assert.equal(defCapClamp.clampReasonPill, "🛡 Clamped: Defender DZ (1/1)");
    assert.ok(defCapClamp.point.y < 28.0, "Clamped point must exit Defender DZ");
    assert.equal(
      evaluateScenarioMarkerPlacement(state, v1_0Ruleset, "south", defCapClamp.point).ok,
      true
    );

    // Verify 6.0" exclusion ring around CACHE 1 is exported
    const zone2 = getCachedSupplyCacheLegalZone(state, v1_0Ruleset, "south");
    assert.equal(zone2.exclusionDiscs.length, 1);
    assert.equal(zone2.exclusionDiscs[0].label, 'CACHE 1 >6.0"');
    assert.equal(zone2.exclusionDiscs[0].radiusInches, 6.0);
  });

  it("5. Floating Top-Left Glorious Deeds Overlay: auto-open on new match, 1-click collapse persistence, zero scrollTop reset, referee-gated buttons, TurnHud deduplication & obstacle avoidance", () => {
    withMiniDocument((stage) => {
      const turnSlot = new MiniElement("div");
      const store = new EngineStore(v1_0Ruleset);
      const overlay = new GloriousDeedsOverlay(
        stage as unknown as HTMLElement,
        store
      );
      const turnHud = new TurnHud(
        turnSlot as unknown as HTMLElement,
        store,
        {
          docked: true,
          hideDuringTerrainReview: true,
          onToast: () => {},
          onOpenMatchSetup: () => {},
          onPanToUnit: () => {},
          onFitBoard: () => {},
          onToggleDeedsOverlay: () => overlay.toggle(),
          isDeedsOverlayExpanded: () => overlay.isExpanded(),
        }
      );

      // 5a. Hidden on blank sandbox boot
      assert.equal(overlay.isVisible(), false);

      // 5b. Hidden during terrain_review
      store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, v1_0Ruleset, CLAIM_NO_MANS_LAND_SCENARIO, {
          matchConfig: {
            scenarioId: "claim_no_mans_land",
            scenarioName: "I. Claim No Man's Land",
            seed: 7,
            boardSize: "36x36",
            archetype: "no_mans_land",
            symmetry: "rotational_180",
            controllers: { south: "human", north: "human" },
          },
          board: { width: 36, height: 36 },
          terrain: [],
          deploymentZones: makeStdDzs(36, 36, 6),
          scenarioMarkers: [],
          southRoster: { name: "South Force", profiles: [makeProfile("s1", "S1", "south")] },
          northRoster: { name: "North Force", profiles: [makeProfile("n1", "N1", "north")] },
          startInTerrainReview: true,
        });
      });
      assert.equal(store.getState().scenarioState?.phase, "terrain_review");
      assert.equal(overlay.isVisible(), false, "Overlay must hide during terrain_review");

      // 5c. Transition out of terrain_review -> deployment_rolloff -> deployment -> defaults to COLLAPSED (M7F.5c), expanding cleanly on toggle!
      store.applyMatchStateMutation((draft) => {
        lockTerrainAndBeginDzRollOff(draft);
        resolveDzChoiceAndStartDeployment(
          draft,
          v1_0Ruleset,
          CLAIM_NO_MANS_LAND_SCENARIO,
          { swapSides: false }
        );
      });
      assert.equal(overlay.isVisible(), true);
      assert.equal(
        overlay.isExpanded(),
        false,
        "New scenario match must default Glorious Deeds collapsed (M7F.5c)"
      );
      overlay.setCollapsed(false);
      assert.equal(overlay.isExpanded(), true);

      // 5d. Standard Play-Mode hides manual Referee buttons
      const listEl = overlay.getListElement() as unknown as MiniElement;
      assert.equal(
        listEl.innerHTML.includes("Claim South"),
        false,
        "Standard Play-Mode must hide manual Referee Claim/Clear controls"
      );

      // 5e. TurnHud must NOT render duplicate `.thud-deeds-popover` inline list
      assert.equal(
        turnSlot.innerHTML.includes("thud-deeds-popover"),
        false,
        "TurnHud must retire the duplicate inline Deeds drawer"
      );

      // 5f. Referee mode reveals manual Claim South / Claim North controls AND preserves scrollTop across store updates!
      listEl.scrollTop = 148;
      listEl.dispatchEvent("scroll");
      store.setRefereeOverride(true);
      assert.equal(
        listEl.innerHTML.includes("Claim South"),
        true,
        "Referee mode must reveal manual Claim South/North controls"
      );
      assert.equal(
        listEl.scrollTop,
        148,
        "Enabling Referee mode must preserve .gd-overlay-list scrollTop"
      );

      // Claiming a Deed via store mutation preserves exact scrollTop (0 jump to top!)
      store.applyMatchStateMutation((draft) => {
        if (!draft.scenarioState) return;
        draft.scenarioState.claimedDeeds["gd_firstblood"] = {
          deedId: "gd_firstblood",
          deedName: "First Blood",
          side: "south",
          turn: 1,
          vp: 1,
        };
        draft.deedsVp.south = 1;
      });
      assert.equal(
        listEl.scrollTop,
        148,
        "Claiming a Deed must preserve .gd-overlay-list scrollTop synchronously"
      );

      // 5g. 1-click collapse persists across subsequent store updates during the same match!
      overlay.toggle();
      assert.equal(overlay.isExpanded(), false);
      store.selectUnit("s1");
      assert.equal(
        overlay.isExpanded(),
        false,
        "Manual collapsed state must persist across store updates during the same match"
      );
      const toggleBtn = (overlay.getRootElement() as unknown as MiniElement).querySelector<MiniElement>("#gd-overlay-toggle");
      assert.ok(toggleBtn?.innerHTML.includes("S:1 N:0"), "Collapsed pill must show compact S:a N:b summary");

      // 5h. Hides automatically on 0-Deed scenario (*XII. Great War*)
      store.applyMatchStateMutation((draft) => {
        initializeScenarioMatch(draft, v1_0Ruleset, GREAT_WAR_SCENARIO, {
          matchConfig: {
            scenarioId: "great_war",
            scenarioName: "XII. Great War",
            seed: 99,
            boardSize: "36x36",
            archetype: "no_mans_land",
            symmetry: "rotational_180",
            controllers: { south: "human", north: "human" },
          },
          board: { width: 36, height: 36 },
          terrain: [],
          deploymentZones: makeStdDzs(36, 36, 6),
          scenarioMarkers: [],
          southRoster: { name: "South Force", profiles: [makeProfile("s1", "S1", "south")] },
          northRoster: { name: "North Force", profiles: [makeProfile("n1", "N1", "north")] },
          startInTerrainReview: false,
        });
        resolveDzChoiceAndStartDeployment(
          draft,
          v1_0Ruleset,
          GREAT_WAR_SCENARIO,
          { swapSides: false }
        );
      });
      assert.equal(overlay.isVisible(), false, "Overlay must auto-hide on 0-Deed scenarios like Great War");

      // 5i. Pure BenchTourBar clearance & HUD obstacle avoidance
      const shifted = resolveGloriousDeedsOverlayTopPx({
        stageRect: { left: 0, top: 0, width: 1000, height: 700 },
        benchBarRect: { left: 100, top: 10, right: 700, bottom: 56, width: 600, height: 46 },
        overlayWidthPx: 296,
      });
      assert.equal(shifted.clearedBenchBar, true);
      assert.equal(shifted.top, 64, "Expected benchBottom (56) + 8px = 64px");

      const unshifted = resolveGloriousDeedsOverlayTopPx({
        stageRect: { left: 0, top: 0, width: 1400, height: 700 },
        benchBarRect: { left: 420, top: 10, right: 980, bottom: 56, width: 560, height: 46 },
        overlayWidthPx: 296,
      });
      assert.equal(unshifted.clearedBenchBar, false);
      assert.equal(unshifted.top, 12);

      // Register visible #glorious-deeds-overlay in collectVisibleHudObstacles & .combat-hud-log clamp
      const rootEl = overlay.getRootElement() as unknown as MiniElement;
      rootEl.classList.remove("hidden");
      rootEl.rect = { left: 12, top: 12, right: 308, bottom: 260, width: 296, height: 248 };
      const obstacles = collectVisibleHudObstacles(
        { left: 0, top: 0, width: 1200, height: 800 },
        document
      );
      assert.ok(
        obstacles.some((r) => Math.abs(r.left - 12) < 1 && Math.abs(r.right - 308) < 1),
        "collectVisibleHudObstacles must include visible #glorious-deeds-overlay"
      );

      const clampedLog = clampCombatHudLogDragPosition(
        { left: 20, top: 20 },
        {
          panelW: 320,
          panelH: 140,
          stageRect: { left: 0, top: 0, width: 1200, height: 800 },
          extraObstacleRects: [rootEl.rect],
        }
      );
      const overlapsDeeds =
        clampedLog.left < rootEl.rect.right &&
        clampedLog.left + 320 > rootEl.rect.left &&
        clampedLog.top < rootEl.rect.bottom &&
        clampedLog.top + 140 > rootEl.rect.top;
      assert.equal(overlapsDeeds, false, ".combat-hud-log drag clamp must avoid #glorious-deeds-overlay");

      // Contextual Help F1/? hotspot metadata exists
      assert.ok(
        CONTEXTUAL_HELP_CONTROLS.some((c) => c.id === "glorious_deeds_overlay"),
        "Expected glorious_deeds_overlay hotspot in CONTEXTUAL_HELP_CONTROLS"
      );

      void turnHud;
      overlay.dispose();
    });
  });

  it("6. Center Spire Weight Trim: high_ground_citadel_spire_7_5 is ~15%-20% on no_mans_land & 0% on decimated_ruins while preserving tallest OBJ 3 and <=1 Earthwork Bastion", () => {
    let spireCountNml = 0;
    const totalNmlSeeds = 40;
    for (let seed = 1; seed <= totalNmlSeeds; seed++) {
      const gen = generateMap({
        seed,
        boardSize: "36x36",
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        scenarioLayout: "the_high_ground",
        ruleset: v1_0Ruleset,
      });
      const obj3Pieces = gen.terrain.filter((t) => t.objectiveId === "obj_3");
      assert.ok(obj3Pieces.length > 0, `Seed ${seed}: expected obj_3 pieces`);
      const maxFloorZ = Math.max(...obj3Pieces.map((t) => t.floorZ));
      assert.ok(maxFloorZ >= 7.5 - 1e-4, `Seed ${seed}: obj_3 tallest floorZ must be >=7.5" (got ${maxFloorZ})`);

      const isSpire = obj3Pieces.some(
        (t) =>
          t.prefabId === "high_ground_citadel_spire_7_5" ||
          (t.label ?? "").toLowerCase().includes("citadel spire")
      );
      if (isSpire) spireCountNml += 1;

      const earthworkObjIds = new Set(
        gen.terrain
          .filter(
            (t) =>
              t.objectiveId &&
              t.prefabId &&
              EARTHWORK_BASTION_HIGH_GROUND_IDS.includes(t.prefabId)
          )
          .map((t) => t.objectiveId!)
      );
      assert.ok(
        earthworkObjIds.size <= 1,
        `Seed ${seed}: expected <=1 Earthwork Bastion across High Ground objectives`
      );
    }
    const spireRate = spireCountNml / totalNmlSeeds;
    assert.ok(
      spireRate <= 0.28,
      `Expected trimmed citadel spire rate (~15%-20%, <=28%), got ${(spireRate * 100).toFixed(1)}% (${spireCountNml}/${totalNmlSeeds})`
    );
    assert.ok(
      spireCountNml < totalNmlSeeds * 0.5,
      "Architectural multi-story ruined buildings must dominate OBJ 3 on no_mans_land"
    );

    // 0% citadel spire on decimated_ruins
    for (let seed = 1; seed <= 12; seed++) {
      const gen = generateMap({
        seed,
        boardSize: "36x36",
        archetype: "decimated_ruins",
        symmetry: "rotational_180",
        scenarioLayout: "the_high_ground",
        ruleset: v1_0Ruleset,
      });
      const hasSpire = gen.terrain.some(
        (t) => t.prefabId === "high_ground_citadel_spire_7_5"
      );
      assert.equal(hasSpire, false, `decimated_ruins seed ${seed} must have 0% citadel spire`);
    }
  });

  it("7. Frozen src/engine/ Boundary & Branding Hygiene: zero scenario/item IDs in src/engine/ and zero 'AI' UI labels", () => {
    const engineDir = path.resolve(process.cwd(), "src/engine");
    const forbiddenIds = [
      "supply_raid",
      "relic_hunt",
      "eq_binoculars",
      "ab_guardian",
      "high_ground_citadel_spire_7_5",
      "Guard Dog",
    ];
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith(".ts")) out.push(full);
      }
      return out;
    };
    for (const file of walk(engineDir)) {
      const txt = fs.readFileSync(file, "utf8");
      for (const id of forbiddenIds) {
        assert.equal(
          txt.includes(id),
          false,
          `Frozen src/engine file "${file}" must not reference "${id}"`
        );
      }
    }

    const deedsOverlaySrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/ui/gloriousDeedsOverlay.ts"),
      "utf8"
    );
    assert.equal(
      /\bAI\b/.test(deedsOverlaySrc),
      false,
      "gloriousDeedsOverlay.ts must not contain user-facing 'AI' labels"
    );
  });
});
