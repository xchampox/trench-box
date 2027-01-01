import { getBaseRadiiInches, isUnitOnBattlefield, isUnitStowed } from "../geometry";
import type { MatchState, Point2D } from "../types";
import type { CanvasRenderContext } from "./canvasTypes";

export type ScreenRectKind =
  | "unit"
  | "terrain_elev"
  | "terrain_ramp"
  | "terrain_aperture"
  | "ring_label"
  | "callout"
  | "badge"
  | "dz_pill"
  | "dz_guide"
  | "aura_label"
  | "clamp_pill"
  | "marker";

export interface ScreenRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  kind?: ScreenRectKind;
  id?: string;
  text?: string;
}

export const DIMMED_COLLISION_PILL_ALPHA = 0.22;

const frameUnitRectsCache = new WeakMap<CanvasRenderContext, ScreenRect[]>();
const frameActiveUnitRectsCache = new WeakMap<CanvasRenderContext, ScreenRect[]>();
const frameRingLabelRectsCache = new WeakMap<CanvasRenderContext, ScreenRect[]>();
const frameDzGuideLabelRectsCache = new WeakMap<CanvasRenderContext, ScreenRect[]>();
const frameOverlayPillRectsCache = new WeakMap<CanvasRenderContext, ScreenRect[]>();

export function getFrameUnitScreenRects(
  rc: CanvasRenderContext
): readonly ScreenRect[] {
  let cached = frameUnitRectsCache.get(rc);
  if (!cached) {
    cached = collectDeployedUnitScreenRects(rc, rc.store.getState());
    frameUnitRectsCache.set(rc, cached);
  }
  return cached;
}

export function collectScoutGhostScreenRects(
  rc: CanvasRenderContext
): ScreenRect[] {
  const ghosts = rc.scoutGhosts;
  if (!ghosts || ghosts.size === 0) return [];
  const rects: ScreenRect[] = [];
  const ordered = Array.from(ghosts.values()).sort(
    (a, b) => a.orderIndex - b.orderIndex
  );
  for (const ghost of ordered) {
    const profile = rc.store.findUnitProfile(ghost.unitId);
    if (!profile) continue;
    const sp = rc.worldToScreen(ghost.x, ghost.y);
    const { rx, ry } = getBaseRadiiInches(profile.base);
    const rxPx = Math.max(7, rx * rc.pxPerInch);
    const ryPx = Math.max(7, ry * rc.pxPerInch);
    rects.push({
      minX: sp.x - rxPx - 7,
      maxX: sp.x + rxPx + 7,
      minY: sp.y - ryPx - 7,
      maxY: sp.y + ryPx + 7,
      kind: "unit",
      id: `scout:${ghost.unitId}`,
      text: profile.code,
    });
  }
  return rects;
}

export function getFrameActiveUnitScreenRects(
  rc: CanvasRenderContext
): readonly ScreenRect[] {
  let cached = frameActiveUnitRectsCache.get(rc);
  if (!cached) {
    cached = [
      ...collectDeployedUnitScreenRects(rc, rc.store.getState(), {
        excludeOoA: true,
        ringPadPx: 6,
      }),
      ...collectScoutGhostScreenRects(rc),
    ];
    frameActiveUnitRectsCache.set(rc, cached);
  }
  return cached;
}

export function registerFrameRingLabelRect(
  rc: CanvasRenderContext,
  rect: ScreenRect
): void {
  let list = frameRingLabelRectsCache.get(rc);
  if (!list) {
    list = [];
    frameRingLabelRectsCache.set(rc, list);
  }
  list.push(rect);
}

export function getFrameRingLabelRects(
  rc: CanvasRenderContext
): readonly ScreenRect[] {
  return frameRingLabelRectsCache.get(rc) ?? [];
}

export function registerFrameDzGuideLabelRect(
  rc: CanvasRenderContext,
  rect: ScreenRect
): void {
  let list = frameDzGuideLabelRectsCache.get(rc);
  if (!list) {
    list = [];
    frameDzGuideLabelRectsCache.set(rc, list);
  }
  list.push(rect);
}

export function getFrameDzGuideLabelRects(
  rc: CanvasRenderContext
): readonly ScreenRect[] {
  return frameDzGuideLabelRectsCache.get(rc) ?? [];
}

export function registerFrameOverlayPillRect(
  rc: CanvasRenderContext,
  rect: ScreenRect
): void {
  let list = frameOverlayPillRectsCache.get(rc);
  if (!list) {
    list = [];
    frameOverlayPillRectsCache.set(rc, list);
  }
  list.push(rect);
}

export function getFrameOverlayPillRects(
  rc: CanvasRenderContext
): readonly ScreenRect[] {
  return frameOverlayPillRectsCache.get(rc) ?? [];
}

export function getFrameCalloutOccupiedRects(
  rc: CanvasRenderContext
): ScreenRect[] {
  return [
    ...getFrameUnitScreenRects(rc),
    ...getFrameRingLabelRects(rc),
  ];
}

export function makeCenteredScreenRect(
  cx: number,
  cy: number,
  width: number,
  height: number,
  meta?: { kind?: ScreenRectKind; id?: string; text?: string }
): ScreenRect {
  const hw = width * 0.5;
  const hh = height * 0.5;
  return {
    minX: cx - hw,
    maxX: cx + hw,
    minY: cy - hh,
    maxY: cy + hh,
    ...(meta?.kind ? { kind: meta.kind } : {}),
    ...(meta?.id ? { id: meta.id } : {}),
    ...(meta?.text ? { text: meta.text } : {}),
  };
}

export function screenRectsOverlap(
  a: ScreenRect,
  b: ScreenRect,
  gapPx = 0
): boolean {
  return (
    a.maxX + gapPx > b.minX &&
    a.minX - gapPx < b.maxX &&
    a.maxY + gapPx > b.minY &&
    a.minY - gapPx < b.maxY
  );
}

export function screenRectOverlapArea(
  a: ScreenRect,
  b: ScreenRect,
  gapPx = 0
): number {
  const ox = Math.min(a.maxX + gapPx, b.maxX) - Math.max(a.minX - gapPx, b.minX);
  if (ox <= 0) return 0;
  const oy = Math.min(a.maxY + gapPx, b.maxY) - Math.max(a.minY - gapPx, b.minY);
  if (oy <= 0) return 0;
  return ox * oy;
}

export function pointInScreenPolygon(
  pt: Point2D,
  polygon: readonly Point2D[]
): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function distanceToScreenPolygonEdges(
  pt: Point2D,
  polygon: readonly Point2D[]
): number {
  if (polygon.length < 2) return Number.POSITIVE_INFINITY;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const lenSq = abx * abx + aby * aby;
    const t =
      lenSq <= 1e-9
        ? 0
        : Math.max(0, Math.min(1, ((pt.x - a.x) * abx + (pt.y - a.y) * aby) / lenSq));
    const projX = a.x + abx * t;
    const projY = a.y + aby * t;
    const d = Math.hypot(pt.x - projX, pt.y - projY);
    if (d < best) best = d;
  }
  return best;
}

export interface CollectUnitScreenRectsOptions {
  /** Exclude Out-of-Action units (e.g. for Deployment Zone pill de-collision). Default `false`. */
  excludeOoA?: boolean;
  /** Extra padding around base disc radii for selection/activation rings in CSS px. Default `6`. */
  ringPadPx?: number;
}

/**
 * Collects top-priority screen-space bounding boxes for deployed units
 * (base disc + selection/activation ring pad, `[CODE]` label, status/counter chips,
 * carried marker tether, and optionally OoA markers) in deterministic roster order
 * so terrain elevation/ramp pills, Deployment Zone pills, and callouts never occlude them.
 */
export function collectDeployedUnitScreenRects(
  rc: CanvasRenderContext,
  state: MatchState,
  opts?: CollectUnitScreenRectsOptions
): ScreenRect[] {
  const ruleset = rc.store.getRuleset();
  const excludeOoA = Boolean(opts?.excludeOoA);
  const ringPadPx = Math.max(0, opts?.ringPadPx ?? 6);
  const rects: ScreenRect[] = [];

  for (const sideKey of ["south", "north"] as const) {
    for (const profile of state.rosters[sideKey].profiles) {
      const u = state.units[profile.id];
      if (!u || isUnitStowed(u)) continue;
      const isOoA = !isUnitOnBattlefield(u, ruleset.statusFlags);
      if (excludeOoA && isOoA) continue;
      const vPose = rc.getVisualUnitPose
        ? rc.getVisualUnitPose(profile.id, { x: u.x, y: u.y, z: u.z })
        : {
            x: u.x,
            y: u.y,
            z: u.z,
            liftPx: 0,
            offsetPxX: 0,
            offsetPxY: 0,
            alpha: 1,
          };
      const baseSp = rc.worldToScreen(vPose.x, vPose.y);
      const sp = {
        x: baseSp.x + vPose.offsetPxX,
        y: baseSp.y + vPose.offsetPxY - vPose.liftPx,
      };
      const { rx, ry } = getBaseRadiiInches(profile.base);
      const rxPx = Math.max(5, rx * rc.pxPerInch);
      const ryPx = Math.max(5, ry * rc.pxPerInch);
      const isDown =
        !isOoA &&
        (u.flags.includes("down") ||
          ruleset.statusFlags.some((f) => f.halvesHeight && u.flags.includes(f.id)));
      const hasExtraFlags =
        !isOoA &&
        u.flags.some((fid) => {
          if (fid === "ooa" || fid === "activated" || fid === "down") return false;
          const def = ruleset.statusFlags.find((f) => f.id === fid);
          return !def?.halvesHeight;
        });
      const hasMarkers =
        !isOoA && ruleset.markerTypes.some((def) => (u.markers[def.id] ?? 0) > 0);
      const hasCarriedMarker = state.scenarioMarkers.some(
        (m) => m.carriedByUnitId === profile.id
      );

      const codeHalfW = Math.max(
        rxPx + ringPadPx,
        (profile.code.length * 6.2 + 8) * 0.5
      );
      const badgeHalfW = isDown ? 26 : hasMarkers ? 22 : 0;
      const halfLeft = Math.max(
        codeHalfW,
        badgeHalfW,
        rxPx + (hasCarriedMarker ? 34 : hasMarkers ? Math.max(8, ringPadPx) : ringPadPx)
      );
      const halfRight = Math.max(
        codeHalfW,
        badgeHalfW,
        rxPx + (hasMarkers ? Math.max(8, ringPadPx) : ringPadPx)
      );
      const topPad = hasMarkers
        ? 24
        : isOoA
        ? Math.max(6, ringPadPx)
        : Math.max(8, ringPadPx + 2);
      const bottomPad = isDown
        ? 20
        : hasExtraFlags
        ? 16
        : Math.max(6, ringPadPx);

      rects.push({
        minX: sp.x - halfLeft,
        maxX: sp.x + halfRight,
        minY: sp.y - ryPx - topPad,
        maxY: sp.y + ryPx + bottomPad,
        kind: "unit",
        id: profile.id,
        text: profile.code,
      });
    }
  }

  return rects;
}

export interface TerrainPillPlacementInput {
  anchor: Point2D;
  width: number;
  height: number;
  polygonScreen: readonly Point2D[];
  occupiedRects: readonly ScreenRect[];
  /** Optional explicit unit rects (if not already marked `kind: "unit"` inside `occupiedRects`). */
  unitRects?: readonly ScreenRect[];
  /** Optional piece axis hints (e.g. ramp tangent/normal) tested early for compound sub-pieces. */
  tangentDir?: Point2D;
  normalDir?: Point2D;
  /** Maximum distance outside `polygonScreen` allowed for narrow strips/ramps. Default `0` (strict interior). */
  outsideTolerancePx?: number;
  /** Minimum clearance gap around occupied rects in CSS px. Default `4`. */
  gapPx?: number;
  /** Optional additional validity predicate (e.g. world-space check). */
  isValidCandidate?: (cand: Point2D) => boolean;
  meta?: { kind?: ScreenRectKind; id?: string; text?: string };
}

export interface TerrainPillPlacementResult {
  x: number;
  y: number;
  rect: ScreenRect;
  nudged: boolean;
  collidedFallback: boolean;
  dimmed: boolean;
  alpha: number;
  suppressed: boolean;
}

/**
 * Deterministic single-frame AABB placement for terrain elevation (`Z +2.5"`, `Z +3"`)
 * and compound sub-piece (`⇈ RAMP →+3"`) pills:
 * - Tests default anchor -> axis offsets -> cardinal/diagonal interior offsets -> deterministic
 *   interior grid sorted by proximity to anchor, keeping every candidate inside `polygonScreen`.
 * - Avoids all unit rects (`[CODE]`, base discs, counters, OoA markers) and previously placed
 *   terrain-label rects with zero stateful spring jitter across pan/zoom.
 * - When a crowded small platform has zero collision-free interior slots, gracefully dims the
 *   fallback pill to `0.22` alpha (and sets `suppressed: true` when directly overlapped by a unit).
 */
export function placeTerrainElevationPill(
  input: TerrainPillPlacementInput
): TerrainPillPlacementResult {
  const {
    anchor,
    width,
    height,
    polygonScreen,
    occupiedRects,
    tangentDir,
    normalDir,
    isValidCandidate,
    meta,
  } = input;
  const gapPx = input.gapPx ?? 4;
  const outsideTol = input.outsideTolerancePx ?? 0;

  const allUnitRects: ScreenRect[] = [];
  const allOccupied: ScreenRect[] = [];
  for (const r of occupiedRects) {
    allOccupied.push(r);
    if (r.kind === "unit") allUnitRects.push(r);
  }
  if (input.unitRects) {
    for (const u of input.unitRects) {
      allOccupied.push(u);
      allUnitRects.push(u);
    }
  }

  const isInsidePoly = (pt: Point2D): boolean => {
    if (polygonScreen.length < 3) return true;
    if (pointInScreenPolygon(pt, polygonScreen)) return true;
    if (outsideTol > 0) {
      return distanceToScreenPolygonEdges(pt, polygonScreen) <= outsideTol;
    }
    return false;
  };

  const isValid = (pt: Point2D): boolean =>
    isInsidePoly(pt) && (!isValidCandidate || isValidCandidate(pt));

  const collidesAny = (cx: number, cy: number): boolean => {
    const rect = makeCenteredScreenRect(cx, cy, width, height, meta);
    for (const r of allOccupied) {
      if (screenRectsOverlap(rect, r, gapPx)) return true;
    }
    return false;
  };

  // Build strictly deterministic ordered candidate list
  const candidates: Point2D[] = [{ x: anchor.x, y: anchor.y }];

  const stepY = Math.max(14, Math.ceil(height + gapPx + 2));
  const stepX = Math.max(14, Math.ceil(width * 0.55 + gapPx + 2));

  // 1. Axis-aligned offsets along ramp/sub-piece normal & tangent (keeps compound pills stacked cleanly by pill height + gap)
  if (normalDir || tangentDir) {
    const nx = normalDir?.x ?? 0;
    const ny = normalDir?.y ?? 1;
    const tx = tangentDir?.x ?? 1;
    const ty = tangentDir?.y ?? 0;
    for (const mult of [1, -1, 1.6, -1.6, 2.3, -2.3]) {
      candidates.push({
        x: anchor.x + nx * stepY * mult,
        y: anchor.y + ny * stepY * mult,
      });
    }
    const tanClear = Math.max(stepX, Math.ceil(width * 0.7 + gapPx));
    for (const mult of [1, -1, 1.7, -1.7]) {
      candidates.push({
        x: anchor.x + tx * tanClear * mult,
        y: anchor.y + ty * tanClear * mult,
      });
    }
    for (const nMult of [1, -1]) {
      for (const tMult of [1, -1]) {
        candidates.push({
          x: anchor.x + nx * stepY * nMult + tx * stepX * tMult,
          y: anchor.y + ny * stepY * nMult + ty * stepX * tMult,
        });
      }
    }
  }

  // 2. Cardinal & diagonal interior offsets around anchor
  const dirs: ReadonlyArray<[number, number]> = [
    [0, -1],
    [0, 1],
    [1, 0],
    [-1, 0],
    [1, -1],
    [-1, -1],
    [1, 1],
    [-1, 1],
  ];
  for (const mult of [1, 1.5, 2.2, 3.0]) {
    for (const [dx, dy] of dirs) {
      candidates.push({
        x: anchor.x + dx * stepX * mult,
        y: anchor.y + dy * stepY * mult,
      });
    }
  }

  // 3. Deterministic interior polygon grid sorted by distance to anchor (catches open corners of occupied platforms)
  if (polygonScreen.length >= 3) {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const p of polygonScreen) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const gridPts: Point2D[] = [];
    const steps = 5;
    for (let ix = 1; ix <= steps; ix++) {
      const gx = minX + ((maxX - minX) * ix) / (steps + 1);
      for (let iy = 1; iy <= steps; iy++) {
        const gy = minY + ((maxY - minY) * iy) / (steps + 1);
        gridPts.push({ x: gx, y: gy });
      }
    }
    gridPts.sort((a, b) => {
      const da = (a.x - anchor.x) ** 2 + (a.y - anchor.y) ** 2;
      const db = (b.x - anchor.x) ** 2 + (b.y - anchor.y) ** 2;
      if (Math.abs(da - db) > 1e-4) return da - db;
      if (Math.abs(a.y - b.y) > 1e-4) return a.y - b.y;
      return a.x - b.x;
    });
    for (const gp of gridPts) {
      candidates.push(gp);
    }
  }

  // Pick first valid, collision-free candidate
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!isValid(cand)) continue;
    if (!collidesAny(cand.x, cand.y)) {
      const rect = makeCenteredScreenRect(cand.x, cand.y, width, height, meta);
      return {
        x: cand.x,
        y: cand.y,
        rect,
        nudged: i > 0,
        collidedFallback: false,
        dimmed: false,
        alpha: 1,
        suppressed: false,
      };
    }
  }

  // Crowded fallback: pick least-overlapping valid interior spot (preferring minimal unit overlap) and dim to 0.22
  let bestPt: Point2D = anchor;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    if (!isValid(cand)) continue;
    const rect = makeCenteredScreenRect(cand.x, cand.y, width, height, meta);
    let score = 0;
    for (const r of allOccupied) {
      const area = screenRectOverlapArea(rect, r, gapPx);
      if (area > 0) {
        score += r.kind === "unit" ? area * 4 : area;
      }
    }
    const dist = Math.hypot(cand.x - anchor.x, cand.y - anchor.y);
    if (
      score < bestScore - 1e-3 ||
      (Math.abs(score - bestScore) <= 1e-3 && dist < bestDist)
    ) {
      bestScore = score;
      bestDist = dist;
      bestPt = cand;
    }
  }

  const finalRect = makeCenteredScreenRect(bestPt.x, bestPt.y, width, height, meta);
  const overlapsUnit = allUnitRects.some((u) =>
    screenRectsOverlap(finalRect, u, 2)
  );
  return {
    x: bestPt.x,
    y: bestPt.y,
    rect: finalRect,
    nudged:
      Math.hypot(bestPt.x - anchor.x, bestPt.y - anchor.y) > 0.5,
    collidedFallback: true,
    dimmed: true,
    alpha: DIMMED_COLLISION_PILL_ALPHA,
    suppressed: overlapsUnit,
  };
}

export interface UnitZTagPlacementInput {
  unitId: string;
  unitCenter: Point2D;
  rxPx: number;
  ryPx: number;
  isDown: boolean;
  pillWidth: number;
  pillHeight: number;
  otherUnitRects: readonly ScreenRect[];
  placedTagRects: readonly ScreenRect[];
  gapPx?: number;
}

export interface UnitZTagPlacementResult {
  x: number;
  y: number;
  rect: ScreenRect;
  nudged: boolean;
  dimmed: boolean;
  alpha: number;
  suppressed: boolean;
}

/**
 * Deterministic rim-slot de-collision for per-unit `z+2.5"` / `z+3"` micro-tags
 * so adjacent elevated units never paint their `z+X"` badge over a neighbor's `[CODE]` disc or OoA skull.
 */
export function placeUnitZMicroTag(
  input: UnitZTagPlacementInput
): UnitZTagPlacementResult {
  const {
    unitId,
    unitCenter,
    rxPx,
    ryPx,
    isDown,
    pillWidth,
    pillHeight,
    otherUnitRects,
    placedTagRects,
  } = input;
  const gapPx = input.gapPx ?? 2.5;
  const hw = pillWidth * 0.5;
  const hh = pillHeight * 0.5;

  const candidates: Point2D[] = [
    // Default SE rim slot
    { x: unitCenter.x + rxPx + hw + 4, y: unitCenter.y + ryPx * 0.45 },
    // SW rim slot
    { x: unitCenter.x - rxPx - hw - 4, y: unitCenter.y + ryPx * 0.45 },
    // Direct South rim slot (when not occluded by ⬇ DOWN badge)
    ...(isDown
      ? []
      : [{ x: unitCenter.x, y: unitCenter.y + ryPx + hh + 4 }]),
    // NE & NW rim slots
    { x: unitCenter.x + rxPx + hw + 4, y: unitCenter.y - ryPx * 0.45 },
    { x: unitCenter.x - rxPx - hw - 4, y: unitCenter.y - ryPx * 0.45 },
    // Lower offset South slot (below DOWN badge if needed)
    { x: unitCenter.x, y: unitCenter.y + ryPx + hh + (isDown ? 18 : 16) },
    // North slot (above rim)
    { x: unitCenter.x, y: unitCenter.y - ryPx - hh - 8 },
  ];

  const collides = (cx: number, cy: number): boolean => {
    const rect = makeCenteredScreenRect(cx, cy, pillWidth, pillHeight, {
      kind: "terrain_elev",
      id: unitId,
    });
    for (const r of otherUnitRects) {
      if (r.id === unitId) continue;
      if (screenRectsOverlap(rect, r, gapPx)) return true;
    }
    for (const r of placedTagRects) {
      if (screenRectsOverlap(rect, r, gapPx)) return true;
    }
    return false;
  };

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!collides(cand.x, cand.y)) {
      return {
        x: cand.x,
        y: cand.y,
        rect: makeCenteredScreenRect(cand.x, cand.y, pillWidth, pillHeight, {
          kind: "terrain_elev",
          id: unitId,
        }),
        nudged: i > 0,
        dimmed: false,
        alpha: 1,
        suppressed: false,
      };
    }
  }

  // All rim slots collide with packed neighbor units: pick minimal overlap and dim cleanly
  let best = candidates[0];
  let bestArea = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const rect = makeCenteredScreenRect(cand.x, cand.y, pillWidth, pillHeight);
    let area = 0;
    for (const r of otherUnitRects) {
      if (r.id === unitId) continue;
      area += screenRectOverlapArea(rect, r, gapPx) * 4;
    }
    for (const r of placedTagRects) {
      area += screenRectOverlapArea(rect, r, gapPx);
    }
    if (area < bestArea) {
      bestArea = area;
      best = cand;
    }
  }

  const rect = makeCenteredScreenRect(best.x, best.y, pillWidth, pillHeight, {
    kind: "terrain_elev",
    id: unitId,
  });
  const overlapsNeighborUnit = otherUnitRects.some(
    (r) => r.id !== unitId && screenRectsOverlap(rect, r, 1)
  );
  return {
    x: best.x,
    y: best.y,
    rect,
    nudged: true,
    dimmed: true,
    alpha: DIMMED_COLLISION_PILL_ALPHA,
    suppressed: overlapsNeighborUnit,
  };
}

export interface RayCalloutPlacementInput {
  p1: Point2D;
  p2: Point2D;
  pillWidth: number;
  pillHeight: number;
  occupiedRects: readonly ScreenRect[];
  defaultOffsetY?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  gapPx?: number;
  leaderThresholdPx?: number;
}

export interface RayCalloutPlacementResult {
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  rayT: number;
  rect: ScreenRect;
  nudged: boolean;
  needsLeader: boolean;
}

/**
 * Deterministic screen-space placement for canvas ray-midpoint action/bot callouts
 * against active `Move` / `Move+Dash` ring labels and unit rects:
 * - Tries `50%` ray midpoint first; on collision deterministically falls back to `30%`
 *   or `70%` along the ray, then vertical pill-height nudges (`±(pillHeight + gap)`)
 *   and perpendicular ray-normal nudges.
 */
export function placeRayMidpointCallout(
  input: RayCalloutPlacementInput
): RayCalloutPlacementResult {
  const {
    p1,
    p2,
    pillWidth,
    pillHeight,
    occupiedRects,
    viewportWidth,
    viewportHeight,
  } = input;
  const defaultOffsetY = input.defaultOffsetY ?? 0;
  const gapPx = input.gapPx ?? 4;
  const leaderThresholdPx = input.leaderThresholdPx ?? 18;
  const hw = pillWidth * 0.5;
  const hh = pillHeight * 0.5;

  const clampPt = (x: number, y: number): Point2D => {
    let cx = x;
    let cy = y;
    if (typeof viewportWidth === "number" && viewportWidth > 0) {
      const minX = hw + 8;
      const maxX = Math.max(minX, viewportWidth - hw - 8);
      cx = Math.max(minX, Math.min(maxX, cx));
    }
    if (typeof viewportHeight === "number" && viewportHeight > 0) {
      const minY = hh + 10;
      const maxY = Math.max(minY, viewportHeight - hh - 10);
      cy = Math.max(minY, Math.min(maxY, cy));
    }
    return { x: cx, y: cy };
  };

  const pointAt = (t: number): Point2D => ({
    x: p1.x + (p2.x - p1.x) * t,
    y: p1.y + (p2.y - p1.y) * t,
  });

  const overlapAreaAt = (cx: number, cy: number): number => {
    const rect = makeCenteredScreenRect(cx, cy, pillWidth, pillHeight);
    let total = 0;
    for (const r of occupiedRects) {
      total += screenRectOverlapArea(rect, r, gapPx);
    }
    return total;
  };

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const segLen = Math.hypot(dx, dy);
  const nx = segLen > 2 ? -dy / segLen : 0;
  const ny = segLen > 2 ? dx / segLen : 1;
  const stepY = Math.ceil(pillHeight + gapPx + 2);

  interface RayCand {
    t: number;
    anchor: Point2D;
    pt: Point2D;
    isDefault: boolean;
  }

  const candidates: RayCand[] = [];
  const pushCand = (t: number, dxOff: number, dyOff: number, isDefault = false): void => {
    const anc = pointAt(t);
    const pt = clampPt(anc.x + dxOff, anc.y + dyOff);
    candidates.push({ t, anchor: anc, pt, isDefault });
  };

  // 1. Default 50% midpoint
  pushCand(0.5, 0, defaultOffsetY, true);

  // 2. Deterministic 30% and 70% ray fallbacks (when segment has meaningful length)
  if (segLen >= 24) {
    pushCand(0.3, 0, defaultOffsetY);
    if (defaultOffsetY !== 0) pushCand(0.3, 0, 0);
    pushCand(0.7, 0, defaultOffsetY);
    if (defaultOffsetY !== 0) pushCand(0.7, 0, 0);
  }

  // 3. Vertical pill-height nudges (preferring 30%/70% ray fallbacks when 50% midpoint is blocked)
  const fractions = segLen >= 24 ? [0.3, 0.7, 0.5] : [0.5];
  for (const vOff of [-stepY, stepY, -stepY * 2, stepY * 2]) {
    for (const t of fractions) {
      pushCand(t, 0, defaultOffsetY + vOff);
    }
  }

  // 4. Perpendicular ray-normal nudges
  if (segLen > 2) {
    for (const nStep of [stepY + 4, -(stepY + 4), stepY * 2 + 6, -(stepY * 2 + 6)]) {
      for (const t of fractions) {
        pushCand(t, nx * nStep, ny * nStep);
      }
    }
  }

  let bestFallback: { cand: RayCand; area: number; dist: number } | null = null;
  const midAnc = pointAt(0.5);

  for (const cand of candidates) {
    const area = overlapAreaAt(cand.pt.x, cand.pt.y);
    if (area <= 0) {
      const distFromAnchor = Math.hypot(
        cand.pt.x - cand.anchor.x,
        cand.pt.y - cand.anchor.y
      );
      return {
        x: cand.pt.x,
        y: cand.pt.y,
        anchorX: cand.anchor.x,
        anchorY: cand.anchor.y,
        rayT: cand.t,
        rect: makeCenteredScreenRect(cand.pt.x, cand.pt.y, pillWidth, pillHeight, {
          kind: "callout",
        }),
        nudged: !cand.isDefault,
        needsLeader: !cand.isDefault && distFromAnchor > leaderThresholdPx,
      };
    }
    const dist = Math.hypot(cand.pt.x - midAnc.x, cand.pt.y - midAnc.y);
    if (
      !bestFallback ||
      area < bestFallback.area - 1e-3 ||
      (Math.abs(area - bestFallback.area) <= 1e-3 && dist < bestFallback.dist)
    ) {
      bestFallback = { cand, area, dist };
    }
  }

  const chosen = bestFallback!.cand;
  const distFromAnchor = Math.hypot(
    chosen.pt.x - chosen.anchor.x,
    chosen.pt.y - chosen.anchor.y
  );
  return {
    x: chosen.pt.x,
    y: chosen.pt.y,
    anchorX: chosen.anchor.x,
    anchorY: chosen.anchor.y,
    rayT: chosen.t,
    rect: makeCenteredScreenRect(chosen.pt.x, chosen.pt.y, pillWidth, pillHeight, {
      kind: "callout",
    }),
    nudged: !chosen.isDefault,
    needsLeader: !chosen.isDefault && distFromAnchor > leaderThresholdPx,
  };
}

export interface DeploymentZonePillPlacementInput {
  anchor: Point2D;
  width: number;
  height: number;
  side: "south" | "north";
  /** Inclusive screen-space min/max center Y keeping the pill strictly inside the DZ strip and clear of board-edge rulers. */
  bandMinY: number;
  bandMaxY: number;
  /** Inclusive screen-space min/max center X keeping the pill clamped inside `[boardLeft + 12, boardRight - 12]`. */
  bandMinX: number;
  bandMaxX: number;
  occupiedRects: readonly ScreenRect[];
  gapPx?: number;
  /** Strict validity check (inside DZ polygon and clear of terrain polygons). */
  isValidCandidate?: (cand: Point2D) => boolean;
  /** Relaxed validity check (inside DZ polygon only, used when terrain spans the entire DZ). */
  isInDzPolygon?: (cand: Point2D) => boolean;
  meta?: { kind?: ScreenRectKind; id?: string; text?: string };
}

export interface DeploymentZonePillPlacementResult {
  x: number;
  y: number;
  rect: ScreenRect;
  nudged: boolean;
  collidedFallback: boolean;
}

/**
 * Stateless per-frame de-collision solver for Deployment Zone canvas pills
 * (`North Deployment (6")`, `South Deployment (6")`, etc.):
 * - Preserves the centered default anchor (`0` shift) whenever unobstructed.
 * - When obstructed by deployed active unit footprints, objective markers, or terrain pills,
 *   evaluates deterministic lateral slides (`[0, ±70, ±140, ±210, ±280, ...]`) paired with
 *   clean inner/outer vertical offsets strictly inside `[bandMinY, bandMaxY]` so the pill
 *   never crosses `y = 36"` / `y = 0"` into board-edge rulers or past the DZ boundary line.
 */
export function placeDeploymentZonePill(
  input: DeploymentZonePillPlacementInput
): DeploymentZonePillPlacementResult {
  const {
    anchor,
    width,
    height,
    side,
    occupiedRects,
    isValidCandidate,
    isInDzPolygon,
    meta,
  } = input;
  const gapPx = input.gapPx ?? 4;

  const minX = Math.min(input.bandMinX, input.bandMaxX);
  const maxX = Math.max(input.bandMinX, input.bandMaxX);
  const minY = Math.min(input.bandMinY, input.bandMaxY);
  const maxY = Math.max(input.bandMinY, input.bandMaxY);

  const clampX = (x: number): number => Math.max(minX, Math.min(maxX, x));
  const clampY = (y: number): number => Math.max(minY, Math.min(maxY, y));

  const defaultX = clampX(anchor.x);
  const defaultY = clampY(anchor.y);
  const defaultPt: Point2D = { x: defaultX, y: defaultY };

  const computeOverlapPenalty = (cx: number, cy: number): number => {
    const rect = makeCenteredScreenRect(cx, cy, width, height, meta);
    let penalty = 0;
    for (const r of occupiedRects) {
      const area = screenRectOverlapArea(rect, r, gapPx);
      if (area > 0) {
        penalty += r.kind === "unit" ? area * 4 : area;
      }
    }
    return penalty;
  };

  // 1. Preserve default centered position with 0 shift when unobstructed
  if (
    (!isValidCandidate || isValidCandidate(defaultPt)) &&
    computeOverlapPenalty(defaultPt.x, defaultPt.y) <= 0
  ) {
    return {
      x: defaultPt.x,
      y: defaultPt.y,
      rect: makeCenteredScreenRect(defaultPt.x, defaultPt.y, width, height, {
        kind: "dz_pill",
        ...meta,
      }),
      nudged: false,
      collidedFallback: false,
    };
  }

  // 2. Build deterministic candidate grid strictly inside the DZ screen band
  const xOffsets = [
    0, -70, 70, -105, 105, -140, 140, -175, 175, -210, 210, -245, 245, -280,
    280, -350, 350, -420, 420,
  ];
  const candXs: number[] = [];
  const pushUnique = (arr: number[], v: number): void => {
    if (arr.every((existing) => Math.abs(existing - v) > 0.5)) {
      arr.push(v);
    }
  };
  for (const dx of xOffsets) {
    pushUnique(candXs, clampX(defaultX + dx));
  }
  pushUnique(candXs, minX);
  pushUnique(candXs, maxX);

  const inwardDir = side === "north" ? 1 : -1;
  const stepY = Math.ceil(height + gapPx + 4);
  const outerEdgeY = side === "north" ? minY : maxY;
  const innerEdgeY = side === "north" ? maxY : minY;
  const midBandY = (minY + maxY) * 0.5;

  const candYs: number[] = [];
  for (const rawY of [
    defaultY,
    clampY(defaultY + inwardDir * stepY),
    midBandY,
    clampY(defaultY + inwardDir * stepY * 2),
    innerEdgeY,
    outerEdgeY,
  ]) {
    pushUnique(candYs, clampY(rawY));
  }

  const candidates: Point2D[] = [];
  for (const cy of candYs) {
    for (const cx of candXs) {
      candidates.push({ x: cx, y: cy });
    }
  }

  const pickBest = (
    predicate?: (pt: Point2D) => boolean
  ): { pt: Point2D; penalty: number } | null => {
    let bestCleanPt: Point2D | null = null;
    let bestCleanDist = Number.POSITIVE_INFINITY;
    let bestFallbackPt: Point2D | null = null;
    let bestFallbackPenalty = Number.POSITIVE_INFINITY;
    let bestFallbackDist = Number.POSITIVE_INFINITY;

    for (const cand of candidates) {
      if (predicate && !predicate(cand)) continue;
      const penalty = computeOverlapPenalty(cand.x, cand.y);
      const dist = Math.hypot(cand.x - defaultX, cand.y - defaultY);
      if (penalty <= 0) {
        if (dist < bestCleanDist - 0.5) {
          bestCleanDist = dist;
          bestCleanPt = cand;
        }
      } else if (!bestCleanPt) {
        if (
          penalty < bestFallbackPenalty - 1e-3 ||
          (Math.abs(penalty - bestFallbackPenalty) <= 1e-3 &&
            dist < bestFallbackDist - 0.5)
        ) {
          bestFallbackPenalty = penalty;
          bestFallbackDist = dist;
          bestFallbackPt = cand;
        }
      }
    }

    if (bestCleanPt) return { pt: bestCleanPt, penalty: 0 };
    if (bestFallbackPt) return { pt: bestFallbackPt, penalty: bestFallbackPenalty };
    return null;
  };

  // Prefer strictly valid (in DZ + clear of terrain) 0-overlap slots first
  const strictPick = pickBest(isValidCandidate);
  if (strictPick && strictPick.penalty <= 0) {
    return {
      x: strictPick.pt.x,
      y: strictPick.pt.y,
      rect: makeCenteredScreenRect(strictPick.pt.x, strictPick.pt.y, width, height, {
        kind: "dz_pill",
        ...meta,
      }),
      nudged:
        Math.hypot(strictPick.pt.x - defaultX, strictPick.pt.y - defaultY) > 0.5,
      collidedFallback: false,
    };
  }

  // If terrain covers the strip, try relaxed DZ-only polygon predicate for a 0-overlap slot against units
  if (isInDzPolygon) {
    const relaxedPick = pickBest(isInDzPolygon);
    if (relaxedPick && relaxedPick.penalty <= 0) {
      return {
        x: relaxedPick.pt.x,
        y: relaxedPick.pt.y,
        rect: makeCenteredScreenRect(
          relaxedPick.pt.x,
          relaxedPick.pt.y,
          width,
          height,
          { kind: "dz_pill", ...meta }
        ),
        nudged:
          Math.hypot(relaxedPick.pt.x - defaultX, relaxedPick.pt.y - defaultY) >
          0.5,
        collidedFallback: false,
      };
    }
    if (relaxedPick && (!strictPick || relaxedPick.penalty < strictPick.penalty)) {
      return {
        x: relaxedPick.pt.x,
        y: relaxedPick.pt.y,
        rect: makeCenteredScreenRect(
          relaxedPick.pt.x,
          relaxedPick.pt.y,
          width,
          height,
          { kind: "dz_pill", ...meta }
        ),
        nudged:
          Math.hypot(relaxedPick.pt.x - defaultX, relaxedPick.pt.y - defaultY) >
          0.5,
        collidedFallback: true,
      };
    }
  }

  const chosen = strictPick ?? pickBest();
  const pt = chosen ? chosen.pt : defaultPt;
  const collided = chosen ? chosen.penalty > 0 : computeOverlapPenalty(pt.x, pt.y) > 0;
  return {
    x: pt.x,
    y: pt.y,
    rect: makeCenteredScreenRect(pt.x, pt.y, width, height, {
      kind: "dz_pill",
      ...meta,
    }),
    nudged: Math.hypot(pt.x - defaultX, pt.y - defaultY) > 0.5,
    collidedFallback: collided,
  };
}

/* ============================================================================
 * M7E.2 — Viewport-Clamped Aura Rim Badges & Floating Overlay Pill De-Collision
 * ========================================================================== */

export function clampScreenPillCenterToViewport(
  cx: number,
  cy: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  insetPx = 8
): Point2D {
  const hw = width * 0.5;
  const hh = height * 0.5;
  let x = cx;
  let y = cy;
  if (Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const minX = insetPx + hw;
    const maxX = Math.max(minX, viewportWidth - insetPx - hw);
    x = Math.max(minX, Math.min(maxX, x));
  }
  if (Number.isFinite(viewportHeight) && viewportHeight > 0) {
    const minY = insetPx + hh;
    const maxY = Math.max(minY, viewportHeight - insetPx - hh);
    y = Math.max(minY, Math.min(maxY, y));
  }
  return { x, y };
}

export interface AuraRimBadgePlacementInput {
  circleCenter: Point2D;
  rxPx: number;
  ryPx: number;
  pillWidth: number;
  pillHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  occupiedRects: readonly ScreenRect[];
  insetPx?: number;
  gapPx?: number;
  preferredAngleRad?: number;
  meta?: { kind?: ScreenRectKind; id?: string; text?: string };
}

export interface ViewportPillPlacementResult {
  x: number;
  y: number;
  rect: ScreenRect;
  clampedToViewport: boolean;
  nudged: boolean;
}

/**
 * Places an aura rim badge (`[LT] +16"`, `[GD] +16"`, `[TC] +12"`, `[CODE] >8.0"`) along the
 * visible portion of its ellipse/circle perimeter, strictly clamped inside the visible canvas
 * viewport (`>= insetPx` from all 4 edges) and de-collided against units, DZ pills, guide labels,
 * and previously placed aura badges.
 */
export function placeViewportClampedAuraRimBadge(
  input: AuraRimBadgePlacementInput
): ViewportPillPlacementResult {
  const {
    circleCenter,
    rxPx,
    ryPx,
    pillWidth,
    pillHeight,
    viewportWidth,
    viewportHeight,
    occupiedRects,
    meta,
  } = input;
  const insetPx = Math.max(0, input.insetPx ?? 8);
  const gapPx = input.gapPx ?? 4;
  const hw = pillWidth * 0.5;
  const hh = pillHeight * 0.5;
  const minX = insetPx + hw;
  const maxX = Math.max(minX, viewportWidth - insetPx - hw);
  const minY = insetPx + hh;
  const maxY = Math.max(minY, viewportHeight - insetPx - hh);
  const prefAng = input.preferredAngleRad ?? -Math.PI * 0.5;

  const isInsideViewport = (pt: Point2D): boolean =>
    pt.x >= minX - 0.5 &&
    pt.x <= maxX + 0.5 &&
    pt.y >= minY - 0.5 &&
    pt.y <= maxY + 0.5;

  const rawDefault: Point2D = {
    x: circleCenter.x + Math.cos(prefAng) * rxPx,
    y: circleCenter.y + Math.sin(prefAng) * ryPx,
  };
  const clampedDefault = clampScreenPillCenterToViewport(
    rawDefault.x,
    rawDefault.y,
    pillWidth,
    pillHeight,
    viewportWidth,
    viewportHeight,
    insetPx
  );

  interface RimCand {
    pt: Point2D;
    onRing: boolean;
    angDist: number;
    clamped: boolean;
  }

  const candidates: RimCand[] = [];
  const pushUnique = (pt: Point2D, onRing: boolean, angDist: number, clamped: boolean): void => {
    const cPt = clampScreenPillCenterToViewport(
      pt.x,
      pt.y,
      pillWidth,
      pillHeight,
      viewportWidth,
      viewportHeight,
      insetPx
    );
    if (
      candidates.some(
        (existing) => Math.hypot(existing.pt.x - cPt.x, existing.pt.y - cPt.y) < 3
      )
    ) {
      return;
    }
    candidates.push({
      pt: cPt,
      onRing,
      angDist,
      clamped: clamped || !isInsideViewport(pt),
    });
  };

  // 1. Exact circle/ellipse rim intersections with top/bottom/left/right viewport inset rails
  //    (when a large 16" ring exits the top of the screen, place the badge cleanly on the rim entry!)
  if (ryPx > 2 && rxPx > 2) {
    for (const edgeY of [minY, maxY]) {
      const dy = (edgeY - circleCenter.y) / ryPx;
      if (Math.abs(dy) <= 1) {
        const dx = Math.sqrt(Math.max(0, 1 - dy * dy)) * rxPx;
        for (const sx of [-1, 1]) {
          const ix = circleCenter.x + sx * dx;
          if (ix >= minX - 1 && ix <= maxX + 1) {
            const ang = Math.atan2((edgeY - circleCenter.y) / ryPx, (ix - circleCenter.x) / rxPx);
            const angDiff = Math.abs(Math.atan2(Math.sin(ang - prefAng), Math.cos(ang - prefAng)));
            pushUnique({ x: ix, y: edgeY }, true, angDiff, true);
          }
        }
      }
    }
    for (const edgeX of [minX, maxX]) {
      const dx = (edgeX - circleCenter.x) / rxPx;
      if (Math.abs(dx) <= 1) {
        const dy = Math.sqrt(Math.max(0, 1 - dx * dx)) * ryPx;
        for (const sy of [-1, 1]) {
          const iy = circleCenter.y + sy * dy;
          if (iy >= minY - 1 && iy <= maxY + 1) {
            const ang = Math.atan2((iy - circleCenter.y) / ryPx, (edgeX - circleCenter.x) / rxPx);
            const angDiff = Math.abs(Math.atan2(Math.sin(ang - prefAng), Math.cos(ang - prefAng)));
            pushUnique({ x: edgeX, y: iy }, true, angDiff, true);
          }
        }
      }
    }
  }

  // 2. Angular rim samples around the full ring (preferring angles near preferredAngleRad)
  const degOffsets = [
    0, -18, 18, -36, 36, -54, 54, -72, 72, -90, 90, -110, 110, -135, 135, -160, 160, 180,
  ];
  for (const deg of degOffsets) {
    const rad = prefAng + (deg * Math.PI) / 180;
    const rawPt = {
      x: circleCenter.x + Math.cos(rad) * rxPx,
      y: circleCenter.y + Math.sin(rad) * ryPx,
    };
    const inView = isInsideViewport(rawPt);
    pushUnique(rawPt, inView, Math.abs((deg * Math.PI) / 180), !inView);
  }

  // 3. Lateral & vertical nudges around the clamped top anchor (for when DZ pills sit right on the top rail)
  const stepX = Math.max(48, Math.ceil(pillWidth * 0.7 + gapPx));
  const stepY = Math.ceil(pillHeight + gapPx + 4);
  for (const dy of [0, stepY, -stepY, stepY * 2]) {
    for (const dx of [0, -stepX, stepX, -stepX * 2, stepX * 2, -stepX * 3, stepX * 3]) {
      pushUnique(
        { x: clampedDefault.x + dx, y: clampedDefault.y + dy },
        false,
        Math.PI + Math.hypot(dx, dy) * 0.004,
        true
      );
    }
  }

  const computePenalty = (pt: Point2D): number => {
    const rect = makeCenteredScreenRect(pt.x, pt.y, pillWidth, pillHeight, {
      kind: "aura_label",
      ...meta,
    });
    let pen = 0;
    for (const r of occupiedRects) {
      const area = screenRectOverlapArea(rect, r, gapPx);
      if (area > 0) {
        const weight =
          r.kind === "dz_pill" || r.kind === "unit" ? 4 : 2;
        pen += area * weight;
      }
    }
    return pen;
  };

  let best: { cand: RimCand; score: number } | null = null;
  for (const cand of candidates) {
    const pen = computePenalty(cand.pt);
    // Prefer zero-overlap, then on-ring over off-ring, then closest to preferred North angle
    const score =
      pen * 100 +
      (cand.onRing ? 0 : 12) +
      cand.angDist * 2.5 +
      Math.hypot(cand.pt.x - clampedDefault.x, cand.pt.y - clampedDefault.y) * 0.005;
    if (!best || score < best.score - 1e-4) {
      best = { cand, score };
    }
  }

  const chosen = best?.cand ?? {
    pt: clampedDefault,
    onRing: false,
    angDist: 0,
    clamped: !isInsideViewport(rawDefault),
  };
  const rect = makeCenteredScreenRect(
    chosen.pt.x,
    chosen.pt.y,
    pillWidth,
    pillHeight,
    { kind: "aura_label", ...meta }
  );
  return {
    x: chosen.pt.x,
    y: chosen.pt.y,
    rect,
    clampedToViewport: chosen.clamped || !isInsideViewport(rawDefault),
    nudged: Math.hypot(chosen.pt.x - rawDefault.x, chosen.pt.y - rawDefault.y) > 1,
  };
}

export interface FloatingOverlayPillPlacementInput {
  anchor: Point2D;
  pillWidth: number;
  pillHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  occupiedRects: readonly ScreenRect[];
  insetPx?: number;
  gapPx?: number;
  preferredNudgeY?: "up" | "down";
  meta?: { kind?: ScreenRectKind; id?: string; text?: string };
}

/**
 * Deterministic viewport-clamped pill de-collision solver for Infiltrator guide labels,
 * `+6" INFIL LINE: FLUSH` pills, deploy status pills, and `🛡 Clamped` badges.
 */
export function placeViewportClampedFloatingPill(
  input: FloatingOverlayPillPlacementInput
): ViewportPillPlacementResult {
  const {
    anchor,
    pillWidth,
    pillHeight,
    viewportWidth,
    viewportHeight,
    occupiedRects,
    meta,
  } = input;
  const insetPx = Math.max(0, input.insetPx ?? 8);
  const gapPx = input.gapPx ?? 4;
  const dirY = input.preferredNudgeY === "down" ? 1 : -1;

  const clampedAnchor = clampScreenPillCenterToViewport(
    anchor.x,
    anchor.y,
    pillWidth,
    pillHeight,
    viewportWidth,
    viewportHeight,
    insetPx
  );
  const wasClamped =
    Math.hypot(clampedAnchor.x - anchor.x, clampedAnchor.y - anchor.y) > 0.5;

  const stepY = Math.ceil(pillHeight + gapPx + 2);
  const stepX = Math.ceil(pillWidth * 0.55 + gapPx + 6);

  const rawOffsets: ReadonlyArray<[number, number]> = [
    [0, 0],
    [0, dirY * stepY],
    [0, -dirY * stepY],
    [stepX, 0],
    [-stepX, 0],
    [stepX, dirY * stepY],
    [-stepX, dirY * stepY],
    [stepX, -dirY * stepY],
    [-stepX, -dirY * stepY],
    [0, dirY * stepY * 2],
    [0, -dirY * stepY * 2],
    [stepX * 1.8, 0],
    [-stepX * 1.8, 0],
    [0, dirY * stepY * 3],
    [0, -dirY * stepY * 3],
  ];

  const computePenalty = (pt: Point2D): number => {
    const rect = makeCenteredScreenRect(pt.x, pt.y, pillWidth, pillHeight, meta);
    let pen = 0;
    for (const r of occupiedRects) {
      const area = screenRectOverlapArea(rect, r, gapPx);
      if (area > 0) {
        pen += r.kind === "unit" || r.kind === "dz_pill" ? area * 4 : area * 2;
      }
    }
    return pen;
  };

  let bestPt = clampedAnchor;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const [dx, dy] of rawOffsets) {
    const cand = clampScreenPillCenterToViewport(
      clampedAnchor.x + dx,
      clampedAnchor.y + dy,
      pillWidth,
      pillHeight,
      viewportWidth,
      viewportHeight,
      insetPx
    );
    const pen = computePenalty(cand);
    const dist = Math.hypot(cand.x - anchor.x, cand.y - anchor.y);
    if (pen <= 0) {
      bestPt = cand;
      bestPenalty = 0;
      break;
    }
    if (
      pen < bestPenalty - 1e-3 ||
      (Math.abs(pen - bestPenalty) <= 1e-3 && dist < bestDist)
    ) {
      bestPenalty = pen;
      bestDist = dist;
      bestPt = cand;
    }
  }

  return {
    x: bestPt.x,
    y: bestPt.y,
    rect: makeCenteredScreenRect(bestPt.x, bestPt.y, pillWidth, pillHeight, meta),
    clampedToViewport: wasClamped,
    nudged: Math.hypot(bestPt.x - anchor.x, bestPt.y - anchor.y) > 0.5,
  };
}
