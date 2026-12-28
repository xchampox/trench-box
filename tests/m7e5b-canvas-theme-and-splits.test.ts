import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import * as canvasBarrel from "../src/engine/canvas";
import {
  BOARD_MAT_THEME,
  ENEMY_CONTOUR_PALETTE,
  GRIMDARK_FX_THEME,
  LOS_AND_RING_THEME,
  SCENARIO_TONE_STYLES,
  SIDE_TOKEN_THEME,
  TERRAIN_MATERIAL_THEME,
  XRAY_ELEVATION_THEME,
} from "../src/engine/canvas/canvasTheme";
import { LoSSliceRenderer } from "../src/engine/losSlice";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { LoSResult25D, UnitProfile } from "../src/engine/types";
import { v1_0Ruleset } from "../src/rulesets/v1_0";
import { QuickStartGuideModal } from "../src/ui/quickStartGuideModal";
import {
  getToastDurationMs as sidebarGetToastDurationMs,
  mountHoverSafeToast as sidebarMountHoverSafeToast,
} from "../src/ui/rightSidebar";
import {
  getToastDurationMs,
  mountHoverSafeToast,
  TOAST_HOVER_RESUME_MIN_MS,
  TOAST_RESOLUTION_DURATION_MS,
  TOAST_UI_TOGGLE_DURATION_MS,
} from "../src/ui/toastManager";

const REPO_ROOT = process.cwd();

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function extractRelativeImportTargets(filePath: string): string[] {
  const src = fs.readFileSync(filePath, "utf8");
  const targets: string[] = [];
  const re =
    /\b(?:import|export)\s+(?:type\s+)?(?:[^"';]+?\s+from\s+)?["'](\.[^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const raw = m[1];
    const baseDir = path.dirname(filePath);
    const resolved = path.resolve(baseDir, raw.endsWith(".ts") ? raw : `${raw}.ts`);
    if (fs.existsSync(resolved)) {
      targets.push(resolved);
    }
  }
  return targets;
}

class MiniEl {
  tagName: string;
  id = "";
  className = "";
  textContent = "";
  innerHTML = "";
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MiniEl[] = [];
  parentElement: MiniEl | null = null;
  listeners = new Map<string, Array<(e: unknown) => void>>();
  width = 0;
  height = 0;
  scrollTop = 0;
  private ctxRecorder: {
    fills: string[];
    strokes: string[];
    ctx: CanvasRenderingContext2D;
  } | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.add(n);
      this.className = Array.from(set).join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = Array.from(set).join(" ");
    },
    toggle: (name: string, force?: boolean) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      const has = set.has(name);
      const next = force === undefined ? !has : Boolean(force);
      if (next) set.add(name);
      else set.delete(name);
      this.className = Array.from(set).join(" ");
      return next;
    },
    contains: (name: string) =>
      this.className.split(/\s+/).filter(Boolean).includes(name),
  };

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  appendChild(child: MiniEl): MiniEl {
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
  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const arr = this.listeners.get(type) ?? [];
    for (const fn of arr) fn(event);
  }
  getBoundingClientRect(): { width: number; height: number; left: number; top: number } {
    return { width: 320, height: 164, left: 0, top: 0 };
  }
  querySelector(selector?: string): MiniEl | null {
    if (selector === ".qsg-dialog" || selector === "#qsg-scroll-body") {
      return new MiniEl("div");
    }
    return null;
  }
  querySelectorAll(): MiniEl[] {
    return [];
  }
  getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== "2d") return null;
    if (!this.ctxRecorder) {
      const fills: string[] = [];
      const strokes: string[] = [];
      let _fill = "";
      let _stroke = "";
      const noop = (): void => {};
      const ctx = {
        get fillStyle() {
          return _fill;
        },
        set fillStyle(v: string) {
          _fill = String(v);
          fills.push(_fill);
        },
        get strokeStyle() {
          return _stroke;
        },
        set strokeStyle(v: string) {
          _stroke = String(v);
          strokes.push(_stroke);
        },
        lineWidth: 1,
        font: "",
        textAlign: "left",
        textBaseline: "alphabetic",
        save: noop,
        restore: noop,
        setTransform: noop,
        fillRect: noop,
        strokeRect: noop,
        beginPath: noop,
        closePath: noop,
        moveTo: noop,
        lineTo: noop,
        arc: noop,
        rect: noop,
        clip: noop,
        fill: noop,
        stroke: noop,
        setLineDash: noop,
        fillText: noop,
        measureText: (txt: string) => ({ width: txt.length * 6 }),
      } as unknown as CanvasRenderingContext2D;
      this.ctxRecorder = { fills, strokes, ctx };
    }
    return this.ctxRecorder.ctx;
  }
  getRecordedStyles(): { fills: string[]; strokes: string[] } {
    return {
      fills: this.ctxRecorder?.fills ?? [],
      strokes: this.ctxRecorder?.strokes ?? [],
    };
  }
}

describe("Milestone M7E.5b — Centralized canvasTheme, Stateless Canvas Splits, toastManager & CSS Token Hygiene", () => {
  it("1. enforces 0 circular imports across src/engine/canvas/** and 0 cycle between loadoutEditor.ts and rightSidebar.ts", () => {
    const canvasDir = path.join(REPO_ROOT, "src", "engine", "canvas");
    const canvasFiles = collectTsFiles(canvasDir);
    assert.ok(
      canvasFiles.length >= 10,
      `Expected split src/engine/canvas/** modules (>=10), found ${canvasFiles.length}`
    );

    const canvasFileSet = new Set(canvasFiles);
    const adj = new Map<string, string[]>();
    for (const file of canvasFiles) {
      adj.set(
        file,
        extractRelativeImportTargets(file).filter((t) => canvasFileSet.has(t))
      );
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycles: string[] = [];

    function dfs(node: string, stack: string[]): void {
      visiting.add(node);
      for (const next of adj.get(node) ?? []) {
        if (visiting.has(next)) {
          const idx = stack.indexOf(next);
          cycles.push(
            [...stack.slice(idx), next]
              .map((p) => path.relative(canvasDir, p))
              .join(" -> ")
          );
        } else if (!visited.has(next)) {
          dfs(next, [...stack, next]);
        }
      }
      visiting.delete(node);
      visited.add(node);
    }

    for (const file of canvasFiles) {
      if (!visited.has(file)) dfs(file, [file]);
    }
    assert.deepEqual(
      cycles,
      [],
      `Expected 0 circular imports across src/engine/canvas/**, found: ${cycles.join("; ")}`
    );

    // drawXRayTerrain.ts must NEVER import drawTerrain.ts
    const xraySrc = fs.readFileSync(
      path.join(canvasDir, "drawXRayTerrain.ts"),
      "utf8"
    );
    assert.equal(
      /\bfrom\s+["']\.\/drawTerrain["']/.test(xraySrc),
      false,
      "drawXRayTerrain.ts must never import ./drawTerrain"
    );

    // ./overlays/* peers must NEVER import each other
    const overlayFiles = [
      "drawThreatOverlays.ts",
      "drawScenarioOverlays.ts",
      "drawDragAndSightlineOverlays.ts",
    ];
    for (const file of overlayFiles) {
      const src = fs.readFileSync(path.join(canvasDir, "overlays", file), "utf8");
      for (const peer of overlayFiles) {
        const stem = peer.replace(/\.ts$/, "");
        assert.equal(
          new RegExp(`\\bfrom\\s+["']\\./${stem}["']`).test(src),
          false,
          `overlays/${file} must not import peer ./${stem}`
        );
      }
    }

    // Re-export barrels stay intact
    assert.equal(canvasBarrel.BOARD_MAT_THEME, BOARD_MAT_THEME);
    assert.equal(canvasBarrel.GRIMDARK_FX_THEME, GRIMDARK_FX_THEME);
    assert.equal(typeof canvasBarrel.drawTerrainPiece, "function");
    assert.equal(typeof canvasBarrel.drawXRayElevationOverlay, "function");
    assert.equal(typeof canvasBarrel.classifyMultiFloorAperturePiece, "function");
    assert.equal(typeof canvasBarrel.drawThreatVisibilityUnderlay, "function");
    assert.equal(typeof canvasBarrel.drawScenarioOverlayTop, "function");
    assert.equal(typeof canvasBarrel.drawCombatTargetingOverlay, "function");

    // 0 cycle between loadoutEditor.ts and rightSidebar.ts, and toastManager.ts has 0 rightSidebar imports
    const loadoutSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "ui", "loadoutEditor.ts"),
      "utf8"
    );
    const toastSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src", "ui", "toastManager.ts"),
      "utf8"
    );
    assert.equal(
      /\bfrom\s+["']\.\/rightSidebar["']/.test(loadoutSrc),
      false,
      "loadoutEditor.ts must not import from ./rightSidebar"
    );
    assert.match(
      loadoutSrc,
      /import\s+type\s+\{\s*ToastTone\s*\}\s+from\s+["']\.\/toastManager["']/,
      "loadoutEditor.ts must import ToastTone from ./toastManager"
    );
    assert.equal(
      /\bfrom\s+["']\.\/rightSidebar["']/.test(toastSrc),
      false,
      "toastManager.ts must have 0 imports from rightSidebar.ts"
    );
  });

  it("2. enforces 0 faction/item/scenario IDs in canvasTheme.ts & all new src/engine/canvas/** modules, and exposes all required theme palettes", () => {
    const forbiddenIdPattern =
      /\b(fc_|md_|eq_|ab_|up_|claim_no_mans_land|hunt_for_heroes|relic_hunt|supply_raid|from_below|fields_of_glory|the_high_ground|great_war|trench_pilgrim|heretic_legion|new_antioch|iron_sultanate|black_grail|court_of_the_seven)\b/i;

    const checkedRelPaths = [
      "src/engine/canvas/canvasTheme.ts",
      "src/engine/canvas/terrainClassifiers.ts",
      "src/engine/canvas/drawXRayTerrain.ts",
      "src/engine/canvas/drawTerrain.ts",
      "src/engine/canvas/drawOverlays.ts",
      "src/engine/canvas/overlays/drawThreatOverlays.ts",
      "src/engine/canvas/overlays/drawScenarioOverlays.ts",
      "src/engine/canvas/overlays/drawDragAndSightlineOverlays.ts",
      "src/engine/losSlice.ts",
    ];
    for (const rel of checkedRelPaths) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.equal(
        forbiddenIdPattern.test(content),
        false,
        `${rel} must remain 100% rules-agnostic (0 faction/item/scenario IDs)`
      );
    }

    // Required semantic scenario tones & Grimdark FX palette keys
    for (const tone of [
      "amber",
      "teal",
      "crimson",
      "emerald",
      "violet",
      "slate",
    ] as const) {
      assert.ok(SCENARIO_TONE_STYLES[tone]?.stroke, `Missing SCENARIO_TONE_STYLES.${tone}`);
    }
    assert.ok(ENEMY_CONTOUR_PALETTE.length >= 6);
    for (const fxKey of [
      "tarnishedBrass",
      "gunsmokeSoot",
      "sharpIronSpark",
      "boneIvoryGlint",
      "darkCrimsonSplatter",
      "sulfurCrimsonEmber",
      "oliveMiasmaSpore",
      "gravelEarthDust",
    ] as const) {
      assert.ok(
        GRIMDARK_FX_THEME[fxKey].primary,
        `Missing GRIMDARK_FX_THEME.${fxKey}.primary`
      );
    }
  });

  it("3. verifies lockstep theme parity across canvasTheme.ts, losSlice.ts, and quickStartGuideModal.ts plus toastManager behavior & CSS token hygiene", () => {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const body = new MiniEl("body");
    (globalThis as Record<string, unknown>).document = {
      body,
      createElement: (tag: string) => new MiniEl(tag),
    };
    (globalThis as Record<string, unknown>).window = {
      devicePixelRatio: 1,
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout,
      clearTimeout,
    };

    try {
      // 3a. LoSSliceRenderer lockstep with canvasTheme.ts
      const sliceHost = new MiniEl("div");
      const renderer = new LoSSliceRenderer(sliceHost as unknown as HTMLElement);
      const obs: UnitProfile = {
        id: "u_s",
        code: "S1",
        name: "South Unit",
        side: "south",
        base: { shape: "round", widthMm: 32, lengthMm: 32 },
        silhouetteHeight: 1.5,
        auras: [],
      };
      const tgt: UnitProfile = {
        id: "u_n",
        code: "N1",
        name: "North Unit",
        side: "north",
        base: { shape: "round", widthMm: 32, lengthMm: 32 },
        silhouetteHeight: 1.5,
        auras: [],
      };
      const fakeLos: LoSResult25D = {
        status: "PARTIAL",
        horizGap: 10,
        gap3D: 10,
        p1: { x: 2, y: 2 },
        p2: { x: 12, y: 2 },
        z1: 0,
        z2: 0,
        h1: 1.5,
        h2: 1.5,
        eyeZ: 1.5,
        minVisibleTargetZ: 0.75,
        topRay: { clear: true, clipDist: null, clipZ: null, blockerLabel: null },
        baseRay: { clear: false, clipDist: 5, clipZ: 0.4, blockerLabel: "Wall" },
        intervals: [
          {
            dStart: 0,
            dEnd: 3,
            floorZ: -2,
            obstacleTop: -2,
            terrainId: "t_trench",
            label: "Trench",
          },
          {
            dStart: 3,
            dEnd: 6,
            floorZ: 0,
            obstacleTop: 60,
            terrainId: "t_smoke",
            label: "Smoke",
          },
          {
            dStart: 6,
            dEnd: 10,
            floorZ: 0,
            obstacleTop: 0,
            terrainId: null,
            label: "",
            slabs: [{ bottomZ: 2.5, topZ: 3.0, label: "Bridge" }],
          },
        ],
      };
      renderer.render(fakeLos, obs, tgt);
      const sliceCanvas = sliceHost.children[0];
      const styles = sliceCanvas.getRecordedStyles();
      assert.ok(styles.fills.includes(BOARD_MAT_THEME.sliceBg));
      assert.ok(styles.strokes.includes(BOARD_MAT_THEME.frameStroke));
      assert.ok(styles.fills.includes(TERRAIN_MATERIAL_THEME.sunkenTrench.sliceCavityFill));
      assert.ok(styles.strokes.includes(TERRAIN_MATERIAL_THEME.sunkenTrench.sliceWallStroke));
      assert.ok(styles.fills.includes(TERRAIN_MATERIAL_THEME.smoke.sliceFill));
      assert.ok(styles.strokes.includes(TERRAIN_MATERIAL_THEME.smoke.sliceStroke));
      assert.ok(styles.fills.includes(TERRAIN_MATERIAL_THEME.bridge.sliceSlabFill));
      assert.ok(styles.strokes.includes(TERRAIN_MATERIAL_THEME.bridge.sliceSlabStroke));
      assert.ok(styles.fills.includes(SIDE_TOKEN_THEME.south.silhouetteFill));
      assert.ok(styles.strokes.includes(SIDE_TOKEN_THEME.south.silhouetteStroke));
      assert.ok(styles.fills.includes(SIDE_TOKEN_THEME.north.silhouetteVisibleFill));
      assert.ok(styles.fills.includes(SIDE_TOKEN_THEME.north.silhouetteShadowFill));
      assert.ok(styles.strokes.includes(SIDE_TOKEN_THEME.north.silhouetteStroke));
      assert.ok(styles.strokes.includes(LOS_AND_RING_THEME.los.clear.stroke));
      assert.ok(styles.strokes.includes(LOS_AND_RING_THEME.los.blocked.secondaryRay));
      assert.ok(styles.fills.includes(LOS_AND_RING_THEME.los.eyeMarkerFill));

      // 3b. QuickStartGuideModal inline SVG legend swatches stay in lockstep with canvasTheme.ts
      const store = new EngineStore(v1_0Ruleset, createBlankMatchState(v1_0Ruleset));
      const qsgHost = new MiniEl("div");
      const qsg = new QuickStartGuideModal(qsgHost as unknown as HTMLElement, store);
      const qsgHtml = (qsg.getRootElement() as unknown as MiniEl).innerHTML;
      assert.ok(qsgHtml.includes(BOARD_MAT_THEME.legendGroundFill));
      assert.ok(qsgHtml.includes(BOARD_MAT_THEME.frameStroke));
      assert.ok(qsgHtml.includes(TERRAIN_MATERIAL_THEME.sunkenTrench.stroke));
      assert.ok(qsgHtml.includes(TERRAIN_MATERIAL_THEME.upperFloorMid.stroke));
      assert.ok(qsgHtml.includes(TERRAIN_MATERIAL_THEME.smoke.legendStroke));
      assert.ok(qsgHtml.includes(TERRAIN_MATERIAL_THEME.dangerousFire.stroke));
      assert.ok(qsgHtml.includes(TERRAIN_MATERIAL_THEME.dangerousGas.stroke));
      assert.ok(qsgHtml.includes(XRAY_ELEVATION_THEME.sunken.strokeTint));
      assert.ok(qsgHtml.includes(XRAY_ELEVATION_THEME.midElevated.strokeTint));
      assert.ok(qsgHtml.includes(XRAY_ELEVATION_THEME.ledgeRim.legendStroke));
      assert.ok(qsgHtml.includes(LOS_AND_RING_THEME.coverHug.neutralStroke));
      assert.ok(qsgHtml.includes(SIDE_TOKEN_THEME.selectedBrass));
      assert.ok(qsgHtml.includes(SIDE_TOKEN_THEME.south.markerRim));

      // 3c. toastManager.ts direct behavior & rightSidebar.ts re-export identity
      assert.equal(sidebarGetToastDurationMs, getToastDurationMs);
      assert.equal(sidebarMountHoverSafeToast, mountHoverSafeToast);
      assert.equal(getToastDurationMs("warn"), TOAST_RESOLUTION_DURATION_MS);
      assert.equal(getToastDurationMs("info", "🏷 Labels: Clean"), TOAST_UI_TOGGLE_DURATION_MS);

      let nowMs = 1000;
      const timers = new Map<number, { fn: () => void; ms: number }>();
      let nextTid = 1;
      const toastHost = new MiniEl("div");
      const handle = mountHoverSafeToast({
        container: toastHost as unknown as HTMLElement,
        message: "⚔ [S1] Hit 9 [5,4] → Down",
        tone: "success",
        now: () => nowMs,
        setTimer: (fn, ms) => {
          const id = nextTid++;
          timers.set(id, { fn, ms });
          return id;
        },
        clearTimer: (id) => {
          timers.delete(id as number);
        },
      });
      assert.equal(handle.durationMs, TOAST_RESOLUTION_DURATION_MS);
      assert.equal(handle.isPaused(), false);
      nowMs = 9500;
      (handle.element as unknown as MiniEl).dispatch("mouseenter");
      assert.equal(handle.isPaused(), true);
      (handle.element as unknown as MiniEl).dispatch("mouseleave");
      assert.equal(handle.isPaused(), false);
      const resumed = Array.from(timers.values())[0];
      assert.ok(resumed && resumed.ms >= TOAST_HOVER_RESUME_MIN_MS);
      let stopped = false;
      (handle.element as unknown as MiniEl).dispatch("click", {
        stopPropagation: () => {
          stopped = true;
        },
      });
      assert.equal(stopped, true);
      assert.equal(handle.isDismissed(), true);
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }

    // 3d. CSS :root semantic status tokens, zero unreferenced --font-size-{md,sm,xs}, zero exact :root hex bypasses in 02..14.css
    const baseCss = fs.readFileSync(
      path.join(REPO_ROOT, "src", "styles", "01-base-tokens-layout.css"),
      "utf8"
    );
    for (const token of [
      "--status-ok-fg",
      "--status-ok-bg",
      "--status-ok-border",
      "--status-warn-fg",
      "--status-warn-bg",
      "--status-warn-border",
      "--status-bad-fg",
      "--status-bad-bg",
      "--status-bad-border",
      "--status-info-fg",
      "--surface-glass",
      "--text-secondary",
      "--font-size-base",
    ]) {
      assert.ok(baseCss.includes(`${token}:`), `Expected ${token} in 01-base-tokens-layout.css`);
    }
    for (const removed of ["--font-size-md", "--font-size-sm", "--font-size-xs"]) {
      assert.equal(
        baseCss.includes(removed),
        false,
        `Unreferenced token ${removed} must be removed from 01-base-tokens-layout.css`
      );
    }

    const stylesDir = path.join(REPO_ROOT, "src", "styles");
    const rootHexBypassPattern = /(?:#f0c75e|#58bed1|#d4a843|#e05c6a|#0b0d10)\b/i;
    for (const file of fs.readdirSync(stylesDir)) {
      if (file === "01-base-tokens-layout.css" || !file.endsWith(".css")) continue;
      const css = fs.readFileSync(path.join(stylesDir, file), "utf8");
      assert.equal(
        rootHexBypassPattern.test(css),
        false,
        `${file} must use :root var(--...) tokens instead of exact :root hex literals`
      );
    }
  });
});
