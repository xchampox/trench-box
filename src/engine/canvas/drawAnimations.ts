/**
 * Rules-agnostic 2.5D vector FX renderer consuming strictly `GRIMDARK_FX_THEME`
 * (and `SIDE_TOKEN_THEME` for pre-impact token silhouettes) (`M7F.1` + `M7F.2a` + `M7F.2b`).
 *
 * Draws two explicit render buckets:
 * 1. `drawGroundDecalAnimations`: above terrain floors / below unit tokens.
 * 2. `drawOverUnitFxAnimations`: above unit tokens & roofs / strictly below screen-space pills & DOM overlays.
 *
 * Strictly zero faction, item, spell, ability, status, or scenario IDs.
 */

import { GRIMDARK_FX_THEME, SIDE_TOKEN_THEME } from "./canvasTheme";
import { roundRectPath, type CanvasRenderContext } from "./canvasTypes";
import {
  clamp01,
  easeOutCubic,
  easeOutQuad,
  getAnimationEndMs,
  resolveLobbedBlastPhaseDurationsMs,
  samplePolyline3D,
  type ActiveCanvasAnimation,
  type FxAttackAccents,
  type FxElementFilter,
  type Point3D,
} from "./canvasAnimations";

/**
 * Computes zoom-independent outer splash radius in CSS pixels (`>= minPx`)
 * so unit-anchored FX always erupt cleanly outside `50mm`/`60mm` bases and never
 * collapse to sub-pixel specks when zoomed out.
 */
export function computeScaledFxOuterRadiusPx(
  unitRadiusInches: number | undefined,
  pxPerInch: number,
  multiplier = 2.0,
  minPx = 22
): number {
  const inches =
    typeof unitRadiusInches === "number" &&
    Number.isFinite(unitRadiusInches) &&
    unitRadiusInches > 0.1
      ? unitRadiusInches
      : 0.63;
  return Math.max(minPx, inches * pxPerInch * multiplier);
}

function resolveAnimRadiusInches(anim: {
  unitRadiusInches?: number;
  baseRadiusInches?: number;
}): number {
  if (
    typeof anim.unitRadiusInches === "number" &&
    Number.isFinite(anim.unitRadiusInches) &&
    anim.unitRadiusInches > 0.1
  ) {
    return anim.unitRadiusInches;
  }
  if (
    typeof anim.baseRadiusInches === "number" &&
    Number.isFinite(anim.baseRadiusInches) &&
    anim.baseRadiusInches > 0.1
  ) {
    return anim.baseRadiusInches;
  }
  return 0.63;
}

function toBaseRadiusPx(
  rc: CanvasRenderContext,
  baseRadiusInches?: number,
  unitRadiusInches?: number
): number {
  const inches =
    typeof unitRadiusInches === "number" &&
    Number.isFinite(unitRadiusInches) &&
    unitRadiusInches > 0.1
      ? unitRadiusInches
      : typeof baseRadiusInches === "number" &&
        Number.isFinite(baseRadiusInches) &&
        baseRadiusInches > 0.1
      ? baseRadiusInches
      : 0.63; // ~32mm standard base radius
  return Math.max(6, inches * rc.pxPerInch);
}

/**
 * Punchy 3-stage visibility envelope for attack/spell deliveries:
 * - Fast strike (`0..0.28`): rapid ramp `0 -> 1`
 * - Bright peak hold (`0.28..0.55`): sustained `1.0` peak
 * - Clean decay (`0.55..1.0`): smooth fade `1 -> 0`
 */
export function computePunchEnvelope(t: number): number {
  const c = clamp01(t);
  if (c < 0.28) return easeOutCubic(c / 0.28);
  if (c <= 0.55) return 1;
  return clamp01(1 - easeOutQuad((c - 0.55) / 0.45));
}

function strokeWithObsidianHalo(
  ctx: CanvasRenderingContext2D,
  coreStyle: string,
  coreWidth: number,
  alpha: number
): void {
  ctx.globalAlpha = Math.min(1, alpha * 0.92);
  ctx.strokeStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
  ctx.lineWidth = coreWidth + 2.4;
  ctx.stroke();

  ctx.globalAlpha = alpha;
  ctx.strokeStyle = coreStyle;
  ctx.lineWidth = coreWidth;
  ctx.stroke();
}

interface ElementFilterPalette {
  readonly primary: string;
  readonly bright: string;
  readonly core: string;
  readonly accent: string;
  readonly halo: string;
  readonly decalFill: string;
  readonly decalInner: string;
}

function normalizeElementFilter(
  element?: FxElementFilter | "radiant" | "hellfire"
): FxElementFilter {
  if (element === "radiant") return "sacred";
  if (element === "hellfire") return "fire";
  return element ?? "kinetic";
}

function getElementFilterPalette(
  rawElement?: FxElementFilter | "radiant" | "hellfire"
): ElementFilterPalette {
  const el = normalizeElementFilter(rawElement);
  switch (el) {
    case "fire":
      return {
        primary: GRIMDARK_FX_THEME.sulfurCrimsonEmber.primary,
        bright: GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember,
        core: GRIMDARK_FX_THEME.sulfurCrimsonEmber.hotCore,
        accent: GRIMDARK_FX_THEME.sulfurCrimsonEmber.flare,
        halo: GRIMDARK_FX_THEME.sulfurCrimsonEmber.halo,
        decalFill: GRIMDARK_FX_THEME.sulfurCrimsonEmber.halo,
        decalInner: GRIMDARK_FX_THEME.gunsmokeSoot.dark,
      };
    case "gas":
      return {
        primary: GRIMDARK_FX_THEME.oliveMiasmaSpore.primary,
        bright: GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic,
        core: GRIMDARK_FX_THEME.oliveMiasmaSpore.brightCore,
        accent: GRIMDARK_FX_THEME.oliveMiasmaSpore.spore,
        halo: GRIMDARK_FX_THEME.oliveMiasmaSpore.haze,
        decalFill: GRIMDARK_FX_THEME.oliveMiasmaSpore.haze,
        decalInner: GRIMDARK_FX_THEME.oliveMiasmaSpore.primary,
      };
    case "blight":
      return {
        primary: GRIMDARK_FX_THEME.blightChartreuse.primary,
        bright: GRIMDARK_FX_THEME.blightChartreuse.bright,
        core: GRIMDARK_FX_THEME.blightChartreuse.spore,
        accent: GRIMDARK_FX_THEME.blightChartreuse.ichor,
        halo: GRIMDARK_FX_THEME.blightChartreuse.stain,
        decalFill: GRIMDARK_FX_THEME.blightChartreuse.stain,
        decalInner: GRIMDARK_FX_THEME.blightChartreuse.ichor,
      };
    case "shrapnel":
      return {
        primary: GRIMDARK_FX_THEME.sharpIronSpark.steel,
        bright: GRIMDARK_FX_THEME.sharpIronSpark.primary,
        core: GRIMDARK_FX_THEME.boneIvoryGlint.glint,
        accent: GRIMDARK_FX_THEME.sharpIronSpark.spark,
        halo: GRIMDARK_FX_THEME.gravelEarthDust.cloud,
        decalFill: GRIMDARK_FX_THEME.gravelEarthDust.cloud,
        decalInner: GRIMDARK_FX_THEME.gunsmokeSoot.plume,
      };
    case "occult":
      return {
        primary: GRIMDARK_FX_THEME.abyssalPlum.violet,
        bright: GRIMDARK_FX_THEME.abyssalPlum.bright,
        core: GRIMDARK_FX_THEME.boneIvoryGlint.glint,
        accent: GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial,
        halo: GRIMDARK_FX_THEME.abyssalPlum.pool,
        decalFill: GRIMDARK_FX_THEME.abyssalPlum.pool,
        decalInner: GRIMDARK_FX_THEME.darkCrimsonSplatter.primary,
      };
    case "sacred":
      return {
        primary: GRIMDARK_FX_THEME.sacredGold.primary,
        bright: GRIMDARK_FX_THEME.sacredGold.bright,
        core: GRIMDARK_FX_THEME.sacredGold.ivory,
        accent: GRIMDARK_FX_THEME.boneIvoryGlint.glint,
        halo: GRIMDARK_FX_THEME.sacredGold.halo,
        decalFill: GRIMDARK_FX_THEME.sacredGold.halo,
        decalInner: GRIMDARK_FX_THEME.sacredGold.primary,
      };
    case "kinetic":
    default:
      return {
        primary: GRIMDARK_FX_THEME.tarnishedBrass.primary,
        bright: GRIMDARK_FX_THEME.tarnishedBrass.bright,
        core: GRIMDARK_FX_THEME.boneIvoryGlint.glint,
        accent: GRIMDARK_FX_THEME.sharpIronSpark.spark,
        halo: GRIMDARK_FX_THEME.gunsmokeSoot.plume,
        decalFill: GRIMDARK_FX_THEME.gunsmokeSoot.plume,
        decalInner: GRIMDARK_FX_THEME.gunsmokeSoot.dark,
      };
  }
}

/**
 * Draws stackable attack accent overlays at the impact/detonation point:
 * - `armourPiercing`: sharp white-ivory tungsten cross-flare / armour-sunder spikes
 * - `heavyCaliber`: outer concussive seismic dust ripple
 * - `criticalHit`: crisp 4-point golden-ivory star-glint burst (`~1.3x` when `criticalWeapon`)
 */
function drawImpactAttackAccents(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  baseRadiusPx: number,
  impT: number,
  accents?: FxAttackAccents
): void {
  if (!accents) return;
  const fade = 1 - easeOutQuad(impT);
  if (fade <= 0.01) return;
  const expand = easeOutCubic(impT);

  if (accents.heavyCaliber) {
    const rippleR = Math.max(20, baseRadiusPx * (0.95 + expand * 1.15));
    ctx.beginPath();
    ctx.arc(x, y, rippleR, 0, Math.PI * 2);
    strokeWithObsidianHalo(
      ctx,
      GRIMDARK_FX_THEME.gravelEarthDust.ochre,
      2.6,
      0.82 * fade
    );
  }

  if (accents.armourPiercing) {
    const spikeR = Math.max(15, baseRadiusPx * (0.55 + expand * 0.95));
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      ctx.moveTo(x + Math.cos(a) * (spikeR * 0.2), y + Math.sin(a) * (spikeR * 0.2));
      ctx.lineTo(x + Math.cos(a) * spikeR, y + Math.sin(a) * spikeR);
    }
    strokeWithObsidianHalo(
      ctx,
      GRIMDARK_FX_THEME.sharpIronSpark.core,
      2.8,
      0.95 * fade
    );
    ctx.beginPath();
    ctx.moveTo(x - spikeR * 0.72, y);
    ctx.lineTo(x + spikeR * 0.72, y);
    ctx.moveTo(x, y - spikeR * 0.72);
    ctx.lineTo(x, y + spikeR * 0.72);
    strokeWithObsidianHalo(
      ctx,
      GRIMDARK_FX_THEME.boneIvoryGlint.glint,
      1.8,
      0.92 * fade
    );
  }

  if (accents.criticalHit) {
    const scaleBoost = accents.criticalWeapon ? 1.3 : 1.0;
    const outerR = Math.max(16, baseRadiusPx * (0.72 + expand * 0.78)) * scaleBoost;
    const innerR = outerR * 0.28;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(impT * 0.22);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const r = i % 2 === 0 ? outerR : innerR;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.globalAlpha = 0.92 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.sacredGold.bright;
    ctx.fill();
    strokeWithObsidianHalo(
      ctx,
      GRIMDARK_FX_THEME.boneIvoryGlint.glint,
      2.0,
      0.96 * fade
    );
    ctx.restore();
  }
}

/**
 * Draws a compact muzzle/origin shock-collar arc at the attacker for `heavyCaliber` deliveries.
 */
function drawHeavyOriginShockCollar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  t: number
): void {
  if (t > 0.55) return;
  const localT = clamp01(t / 0.55);
  const fade = 1 - easeOutQuad(localT);
  const r = 10 + easeOutCubic(localT) * 14;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.arc(0, 0, r, -0.85, 0.85);
  strokeWithObsidianHalo(
    ctx,
    GRIMDARK_FX_THEME.gravelEarthDust.ochre,
    3.0,
    0.84 * fade
  );
  ctx.restore();
}

/**
 * Draws a taut barbed iron-crimson chain lash line snapping between attacker and target (`chainTether`).
 */
function drawBarbedChainTether(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  t: number
): void {
  const reach = easeOutCubic(Math.min(1, t / 0.36));
  const fade = computePunchEnvelope(t);
  const ex = ax + (bx - ax) * reach;
  const ey = ay + (by - ay) * reach;
  const dx = ex - ax;
  const dy = ey - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 4) return;
  const nx = -dy / dist;
  const ny = dx / dist;

  ctx.save();
  ctx.lineCap = "round";
  // Dark iron chain silhouette
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ex, ey);
  strokeWithObsidianHalo(
    ctx,
    GRIMDARK_FX_THEME.ironChain.dark,
    4.0,
    0.92 * fade
  );

  // Linked steel highlight chain
  ctx.globalAlpha = 0.94 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.ironChain.primary;
  ctx.lineWidth = 2.0;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  ctx.setLineDash([]);

  // Barbed crimson hooks along the chain length
  const barbCount = Math.max(3, Math.min(8, Math.floor(dist / 22)));
  ctx.strokeStyle = GRIMDARK_FX_THEME.ironChain.barb;
  ctx.lineWidth = 1.9;
  for (let i = 1; i <= barbCount; i++) {
    const frac = i / (barbCount + 1);
    const px = ax + dx * frac;
    const py = ay + dy * frac;
    const side = i % 2 === 0 ? 1 : -1;
    ctx.globalAlpha = 0.92 * fade;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + nx * side * 6 - (dx / dist) * 4, py + ny * side * 6 - (dy / dist) * 4);
    ctx.stroke();
  }

  // Hook glint at tip
  ctx.globalAlpha = 0.96 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.ironChain.glint;
  ctx.beginPath();
  ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawPolylineDustTicks(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  waypoints: readonly Point3D[],
  t: number
): void {
  if (waypoints.length < 2) return;
  const cur = samplePolyline3D(waypoints, easeOutCubic(t));
  const fade = Math.max(0, 1 - t);
  const startSc = rc.worldToScreen(waypoints[0].x, waypoints[0].y);
  const curSc = rc.worldToScreen(cur.x, cur.y);

  ctx.save();
  ctx.globalAlpha = 0.52 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.cloud;
  ctx.lineWidth = Math.max(2, rc.pxPerInch * 0.22);
  ctx.lineCap = "round";
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.moveTo(startSc.x, startSc.y);
  for (let i = 1; i < waypoints.length - 1; i++) {
    const wp = rc.worldToScreen(waypoints[i].x, waypoints[i].y);
    ctx.lineTo(wp.x, wp.y);
  }
  ctx.lineTo(curSc.x, curSc.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Small gravel dust puffs at origin and midpoint
  for (const frac of [0.05, 0.32, 0.62]) {
    if (t < frac) continue;
    const localT = clamp01((t - frac) / 0.55);
    const pt = samplePolyline3D(waypoints, frac);
    const sc = rc.worldToScreen(pt.x, pt.y);
    const r = (2.5 + localT * 6.5) * Math.max(0.75, rc.pxPerInch / 18);
    ctx.globalAlpha = 0.42 * (1 - localT);
    ctx.beginPath();
    ctx.arc(sc.x, sc.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.restore();
}

function drawTrampleGroundWake(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  from: Point3D,
  to: Point3D,
  t: number,
  baseRadiusInches?: number
): void {
  const fromSc = rc.worldToScreen(from.x, from.y);
  const toSc = rc.worldToScreen(to.x, to.y);
  const dx = toSc.x - fromSc.x;
  const dy = toSc.y - fromSc.y;
  const len = Math.hypot(dx, dy);
  const angle = len > 1e-3 ? Math.atan2(dy, dx) : 0;
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);
  const fade = Math.max(0, 1 - easeOutQuad(t));

  ctx.save();
  // Heavy mud gouge tracks
  ctx.globalAlpha = 0.6 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.mud;
  ctx.lineWidth = Math.max(4, rPx * 0.45);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(fromSc.x, fromSc.y);
  ctx.lineTo(toSc.x, toSc.y);
  ctx.stroke();

  // Wake chevrons along the heavy ground-wake vector
  const chevronCount = Math.max(3, Math.min(6, Math.round(len / 14) + 2));
  const halfSpan = Math.max(8, rPx * 0.85);
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
  ctx.lineWidth = 2.1;
  for (let i = 0; i < chevronCount; i++) {
    const frac = (i + 1) / (chevronCount + 1);
    const cx = fromSc.x + dx * frac;
    const cy = fromSc.y + dy * frac;
    const localFade = Math.max(0, 1 - Math.abs(t - frac * 0.7));
    ctx.globalAlpha = 0.72 * fade * Math.max(0.35, localFade);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-6, -halfSpan);
    ctx.lineTo(5, 0);
    ctx.lineTo(-6, halfSpan);
    ctx.stroke();
    ctx.restore();
  }

  // Impact dust burst at wake destination
  const dustR = rPx * (0.85 + easeOutCubic(t) * 0.9);
  ctx.globalAlpha = 0.55 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.primary;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(toSc.x, toSc.y, dustR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawAirborneGroundShadowAndLanding(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  from: Point3D,
  to: Point3D,
  t: number,
  heavyLanding: boolean,
  baseRadiusInches?: number
): void {
  const eased = easeOutQuad(t);
  const gx = from.x + (to.x - from.x) * eased;
  const gy = from.y + (to.y - from.y) * eased;
  const gSc = rc.worldToScreen(gx, gy);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);
  const liftFrac = 4 * t * (1 - t); // 0..1

  ctx.save();
  // Ground drop shadow shrinks slightly and softens near apex
  const shadowScale = 1 - liftFrac * 0.28;
  ctx.globalAlpha = 0.42 * (1 - liftFrac * 0.35);
  ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
  ctx.beginPath();
  ctx.ellipse(
    gSc.x,
    gSc.y + 2,
    Math.max(4, rPx * 0.92 * shadowScale),
    Math.max(3, rPx * 0.62 * shadowScale),
    0,
    0,
    Math.PI * 2
  );
  ctx.fill();

  // Crisp gravel/dust landing ring during touchdown phase
  if (t >= 0.68) {
    const landT = clamp01((t - 0.68) / 0.32);
    const toSc = rc.worldToScreen(to.x, to.y);
    const fade = 1 - landT;
    const outerR = rPx * (0.9 + landT * (heavyLanding ? 1.25 : 0.72));
    ctx.globalAlpha = (heavyLanding ? 0.85 : 0.62) * fade;
    ctx.strokeStyle = heavyLanding
      ? GRIMDARK_FX_THEME.gravelEarthDust.ochre
      : GRIMDARK_FX_THEME.gravelEarthDust.primary;
    ctx.lineWidth = heavyLanding ? 2.6 : 1.7;
    ctx.beginPath();
    ctx.arc(toSc.x, toSc.y, outerR, 0, Math.PI * 2);
    ctx.stroke();

    if (heavyLanding) {
      const innerR = rPx * (0.65 + landT * 0.82);
      ctx.globalAlpha = 0.72 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(toSc.x, toSc.y, innerR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  ctx.restore();
}

function drawForcedSkidDirtGouge(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  from: Point3D,
  to: Point3D,
  t: number,
  baseRadiusInches?: number
): void {
  const eased = easeOutCubic(t);
  const curX = from.x + (to.x - from.x) * eased;
  const curY = from.y + (to.y - from.y) * eased;
  const fromSc = rc.worldToScreen(from.x, from.y);
  const curSc = rc.worldToScreen(curX, curY);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);
  const fade = Math.max(0, 1 - t * 0.85);

  ctx.save();
  // Dark trenched dirt gouge
  ctx.globalAlpha = 0.68 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.mud;
  ctx.lineWidth = Math.max(4, rPx * 0.52);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(fromSc.x, fromSc.y);
  ctx.lineTo(curSc.x, curSc.y);
  ctx.stroke();

  // Lighter displaced ochre rim streaks
  ctx.globalAlpha = 0.58 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
  ctx.lineWidth = 1.6;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(fromSc.x, fromSc.y);
  ctx.lineTo(curSc.x, curSc.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawDownDustPuff(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  worldPos: Point3D,
  t: number,
  baseRadiusInches?: number
): void {
  const sc = rc.worldToScreen(worldPos.x, worldPos.y);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - eased;

  ctx.save();
  ctx.globalAlpha = 0.62 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(sc.x, sc.y, rPx * (0.95 + eased * 0.65), 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.35 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.gravelEarthDust.cloud;
  ctx.beginPath();
  ctx.arc(sc.x, sc.y, rPx * (0.85 + eased * 0.45), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawStandaloneOoADecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  worldPos: Point3D,
  t: number,
  baseRadiusInches?: number,
  unitRadiusInches?: number
): void {
  const sc = rc.worldToScreen(worldPos.x, worldPos.y);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches, unitRadiusInches);
  const stainR = Math.max(22, rPx * 1.5);
  // Hold crisp floor stain through first 55%, then fade smoothly over lingering decal lifetime
  const fade = t < 0.55 ? 1 : clamp01(1 - (t - 0.55) / 0.45);
  const expand = easeOutCubic(Math.min(1, t * 2.8));

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Dark ash-and-blood aftermath stain on terrain floor (1.5x unitRadius, min 22px)
  ctx.globalAlpha = 0.64 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.plume;
  ctx.beginPath();
  ctx.arc(0, 0, stainR * (0.72 + expand * 0.28), 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.58 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.mist;
  ctx.beginPath();
  ctx.arc(0, 0, stainR * (0.58 + expand * 0.26), 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.72 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, stainR * (0.76 + expand * 0.24), 0, Math.PI * 2);
  ctx.stroke();

  // Outer crimson splatter flecks beyond base rim
  ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.35;
    const dist = stainR * (0.68 + expand * 0.32 + (i % 2) * 0.14);
    ctx.globalAlpha = 0.66 * fade;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.5 + (i % 2) * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Indoor-safe `over_unit_fx` OoA skull + shockwave rendered ABOVE 2nd-story roofs (`~850ms`)
 * so kills inside multi-story ruins are never hidden or dimmed by upper decks.
 */
function drawOoAOverUnitSkullAndShockwave(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  worldPos: Point3D,
  t: number,
  baseRadiusInches?: number,
  unitRadiusInches?: number
): void {
  const sc = rc.worldToScreen(worldPos.x, worldPos.y);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches, unitRadiusInches);
  const ringMaxR = Math.max(24, rPx * 1.35);
  const fade = t < 0.55 ? 1 : clamp01(1 - (t - 0.55) / 0.45);
  const expand = easeOutCubic(Math.min(1, t * 1.9));

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Expanding crimson/bone shockwave ring with obsidian under-halo
  const ringR = rPx * 0.7 + expand * (ringMaxR - rPx * 0.35);
  ctx.beginPath();
  ctx.arc(0, 0, ringR, 0, Math.PI * 2);
  strokeWithObsidianHalo(
    ctx,
    GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial,
    3.2,
    0.94 * fade
  );

  // Secondary inner bone-ivory pulse ring
  ctx.globalAlpha = 0.78 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(12, ringR * 0.76), 0, Math.PI * 2);
  ctx.stroke();

  // High-contrast crimson cross-slash with dark obsidian halo
  const crossSpan = Math.max(12, ringMaxR * 0.62);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-crossSpan, -crossSpan);
  ctx.lineTo(crossSpan, crossSpan);
  ctx.moveTo(crossSpan, -crossSpan);
  ctx.lineTo(-crossSpan, crossSpan);
  strokeWithObsidianHalo(
    ctx,
    GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial,
    3.6,
    0.95 * fade
  );

  // Bold iron-and-ivory skull emblem over dark backing badge
  const skullFontPx = Math.max(16, Math.round(ringMaxR * 0.78));
  ctx.globalAlpha = 0.88 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(10, skullFontPx * 0.56), 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.98 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
  ctx.font = `900 ${skullFontPx}px 'Segoe UI Emoji', 'Segoe UI Symbol', sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("☠", 0, 1);

  ctx.restore();
}

function drawPreImpactOoATokenSilhouette(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<
    ActiveCanvasAnimation,
    { kind: "posture_presence"; variant: "ooa_decal" }
  >
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const sideTheme =
    anim.side === "south" ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;

  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.globalAlpha = 0.94;
  ctx.fillStyle = sideTheme.baseGradOuter;
  ctx.beginPath();
  ctx.arc(0, 0, rPx, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.86;
  ctx.fillStyle = sideTheme.baseGradInner;
  ctx.beginPath();
  ctx.arc(0, -rPx * 0.12, rPx * 0.72, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.96;
  ctx.strokeStyle = sideTheme.rimStroke;
  ctx.lineWidth = Math.max(1.8, Math.min(3, rPx * 0.14));
  ctx.beginPath();
  ctx.arc(0, 0, rPx, 0, Math.PI * 2);
  ctx.stroke();

  if (anim.unitCode) {
    ctx.fillStyle = SIDE_TOKEN_THEME.codeLabelFill;
    ctx.font = `700 ${Math.max(8, Math.round(rPx * 0.62))}px 'Segoe UI', system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(anim.unitCode, 0, 0.5);
  }
  ctx.restore();
}

function computeMissDeflectedScreenPoint(
  fromSc: { x: number; y: number },
  toSc: { x: number; y: number },
  targetRadiusPx: number
): { x: number; y: number } {
  const dx = toSc.x - fromSc.x;
  const dy = toSc.y - fromSc.y;
  const len = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const sideSign = ((Math.round(toSc.x + toSc.y) & 1) === 0 ? 1 : -1);
  return {
    x: toSc.x + ux * (targetRadiusPx * 0.55) + nx * sideSign * (targetRadiusPx * 0.95 + 5),
    y: toSc.y + uy * (targetRadiusPx * 0.55) + ny * sideSign * (targetRadiusPx * 0.95 + 5),
  };
}

function drawBallisticMissKickGround(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "ballistic_tracer" }>,
  t: number
): void {
  if (anim.outcome !== "miss" || t < 0.30) return;
  const kickT = clamp01((t - 0.30) / 0.70);
  const fade = 1 - easeOutQuad(kickT);
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const tgtRPx = toBaseRadiusPx(rc, anim.toBaseRadiusInches);
  const missSc = computeMissDeflectedScreenPoint(fromSc, toSc, tgtRPx);

  ctx.save();
  // >= 16px deflected dirt/gravel plume on miss
  const plumeR = 8 + kickT * 12;
  ctx.globalAlpha = 0.72 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.gravelEarthDust.cloud;
  ctx.beginPath();
  ctx.arc(missSc.x, missSc.y, plumeR, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(missSc.x, missSc.y, plumeR + 3, 0, Math.PI * 2);
  strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.gravelEarthDust.ochre, 2.4, 0.85 * fade);

  // Gravel debris flecks erupting outward
  ctx.fillStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.45;
    const d = 6 + kickT * 14;
    ctx.globalAlpha = 0.85 * fade;
    ctx.beginPath();
    ctx.arc(missSc.x + Math.cos(a) * d, missSc.y + Math.sin(a) * d, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawStreamConeGroundWake(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "stream_cone" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const dx = toSc.x - fromSc.x;
  const dy = toSc.y - fromSc.y;
  const len = Math.max(8, Math.hypot(dx, dy));
  const angle = Math.atan2(dy, dx);
  const halfAngle = anim.coneHalfAngleRad ?? 0.26;
  const reach = easeOutCubic(Math.min(1, t * 1.45));
  const fade = t < 0.45 ? 1 : clamp01(1 - (t - 0.45) / 0.55);
  const curLen = len * reach;

  ctx.save();
  ctx.translate(fromSc.x, fromSc.y);
  ctx.rotate(angle);
  ctx.globalAlpha = 0.42 * fade;
  ctx.fillStyle =
    anim.element === "gas"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
      : GRIMDARK_FX_THEME.gunsmokeSoot.plume;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(curLen, -Math.tan(halfAngle) * curLen * 0.92);
  ctx.arc(0, 0, curLen, -halfAngle * 0.92, halfAngle * 0.92);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

interface LobbedBlastLiveState {
  stage: "outbound" | "aim_tick" | "hop" | "detonate";
  segT: number;
  detT: number;
  decalDetT: number;
}

function resolveLobbedBlastLiveState(
  anim: Extract<ActiveCanvasAnimation, { kind: "lobbed_blast" }>,
  nowMs: number
): LobbedBlastLiveState {
  const phases = resolveLobbedBlastPhaseDurationsMs(anim);
  const scale = anim.durationMs / Math.max(1, phases.totalActiveMs);
  const outboundSpan = phases.outboundMs * scale;
  const hopSpan = phases.hopMs * scale;
  const arrivalSpan = phases.arrivalMs * scale;
  const detonationSpan = Math.max(1, anim.durationMs - arrivalSpan);
  const decalSpan = Math.max(anim.durationMs, anim.decalDurationMs ?? anim.durationMs);
  const aftermathSpan = Math.max(1, decalSpan - arrivalSpan);
  const elapsed = Math.max(0, nowMs - anim.startMs);

  if (anim.phase === "outbound_to_aim") {
    if (elapsed < outboundSpan) {
      return {
        stage: "outbound",
        segT: clamp01(elapsed / Math.max(1, outboundSpan)),
        detT: -1,
        decalDetT: -1,
      };
    }
    return {
      stage: "aim_tick",
      segT: clamp01((elapsed - outboundSpan) / Math.max(1, anim.durationMs - outboundSpan)),
      detT: -1,
      decalDetT: -1,
    };
  }

  if (anim.phase === "scatter_hop_and_detonate") {
    if (elapsed < hopSpan) {
      return {
        stage: "hop",
        segT: clamp01(elapsed / Math.max(1, hopSpan)),
        detT: -1,
        decalDetT: -1,
      };
    }
    return {
      stage: "detonate",
      segT: 1,
      detT: clamp01((elapsed - hopSpan) / detonationSpan),
      decalDetT: clamp01((elapsed - hopSpan) / aftermathSpan),
    };
  }

  if (elapsed < outboundSpan) {
    return {
      stage: "outbound",
      segT: clamp01(elapsed / Math.max(1, outboundSpan)),
      detT: -1,
      decalDetT: -1,
    };
  }
  if (phases.hasScatterHop && elapsed < arrivalSpan) {
    return {
      stage: "hop",
      segT: clamp01((elapsed - outboundSpan) / Math.max(1, hopSpan)),
      detT: -1,
      decalDetT: -1,
    };
  }
  return {
    stage: "detonate",
    segT: 1,
    detT: clamp01((elapsed - arrivalSpan) / detonationSpan),
    decalDetT: clamp01((elapsed - arrivalSpan) / aftermathSpan),
  };
}

function computeApexLiftFrac(u: number): number {
  const c = clamp01(u);
  const raw = 4 * c * (1 - c);
  return raw <= 0 ? 0 : Math.pow(raw, 0.82);
}

function computeLobPeakHeightPx(
  rc: CanvasRenderContext,
  worldDistInches: number,
  ay: number,
  by: number,
  isHop: boolean
): number {
  const midY = (ay + by) * 0.5;
  if (worldDistInches < 0.25) {
    // FUMBLE self-hit vertical pop-and-drop (~42px straight up and down)
    const maxSafe = Number.isFinite(midY) && midY > 24 ? Math.max(20, midY - 18) : 42;
    return Math.min(42, maxSafe);
  }
  const zoomFactor = clamp01((rc.pxPerInch - 10) / 28);
  const distFactor = clamp01((worldDistInches - 4) / 28);
  const rawPeak = isHop
    ? 26 + distFactor * 28 + zoomFactor * 10
    : 42 + distFactor * 55 + zoomFactor * 18;
  const clamped = isHop
    ? Math.min(58, Math.max(24, rawPeak))
    : Math.min(115, Math.max(42, rawPeak));
  if (Number.isFinite(midY) && midY > 24) {
    return Math.min(clamped, Math.max(24, midY - 18));
  }
  return clamped;
}

function drawLobbedBlastGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "lobbed_blast" }>,
  nowMs: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const aimSc = rc.worldToScreen(anim.aimPoint.x, anim.aimPoint.y);
  const landed = anim.landedPoint ?? anim.aimPoint;
  const landedSc = rc.worldToScreen(landed.x, landed.y);
  const blastRPx = Math.max(10, anim.blastRadiusInches * rc.pxPerInch);
  const live = resolveLobbedBlastLiveState(anim, nowMs);
  const el = normalizeElementFilter(anim.element);
  const pal = getElementFilterPalette(el);

  ctx.save();
  // Soft dark ground-projected shadow ellipse moving linearly along ground line `from -> to`
  const drawShadow = (ax: number, ay: number, bx: number, by: number, segT: number): void => {
    const u = clamp01(segT);
    const sx = ax + (bx - ax) * u;
    const sy = ay + (by - ay) * u;
    const lift = computeApexLiftFrac(u);
    const shrink = 1 - lift * 0.28;
    const heavyScale = anim.accents?.heavyCaliber ? 1.25 : 1.0;
    ctx.globalAlpha = 0.48 * (1 - lift * 0.26);
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
    ctx.beginPath();
    ctx.ellipse(
      sx,
      sy + 2,
      Math.max(3.4, 7.2 * shrink * heavyScale),
      Math.max(2.2, 4.4 * shrink * heavyScale),
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();
  };

  if (live.stage === "outbound") {
    drawShadow(fromSc.x, fromSc.y, aimSc.x, aimSc.y, live.segT);
    ctx.restore();
    return;
  }

  if (live.stage === "aim_tick") {
    const bT = live.segT;
    ctx.globalAlpha = 0.65 * (1 - bT);
    ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(aimSc.x, aimSc.y, 4 + bT * 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (live.stage === "hop") {
    drawShadow(aimSc.x, aimSc.y, landedSc.x, landedSc.y, live.segT);
    ctx.restore();
    return;
  }

  // Detonation lingering ground aftermath decal (`decalDetT`)
  const detT = live.decalDetT;
  const fade = detT < 0.42 ? 1 : clamp01(1 - easeOutQuad((detT - 0.42) / 0.58));
  const expand = easeOutCubic(Math.min(1, detT * 2.4));
  const craterR = blastRPx * (0.45 + expand * 0.55);

  ctx.globalAlpha = (el === "gas" || el === "blight" ? 0.52 : 0.48) * fade;
  ctx.fillStyle = pal.decalFill;
  ctx.beginPath();
  ctx.arc(landedSc.x, landedSc.y, craterR, 0, Math.PI * 2);
  ctx.fill();

  if (el === "fire" || el === "kinetic") {
    // Charred soot center crater
    ctx.globalAlpha = 0.58 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, Math.max(5, craterR * 0.38), 0, Math.PI * 2);
    ctx.fill();
  } else if (el === "shrapnel" || anim.accents?.shrapnelSplinters) {
    // Pockmarked dust & flechette impact pits
    ctx.fillStyle = GRIMDARK_FX_THEME.gravelEarthDust.mud;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.25;
      const dist = craterR * (0.45 + (i % 3) * 0.2);
      ctx.globalAlpha = 0.62 * fade;
      ctx.beginPath();
      ctx.arc(
        landedSc.x + Math.cos(a) * dist,
        landedSc.y + Math.sin(a) * dist,
        2.2 + (i % 2) * 0.9,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  } else if (el === "blight") {
    // Septic ichor ground blotches
    ctx.fillStyle = GRIMDARK_FX_THEME.blightChartreuse.ichor;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.5;
      const dist = craterR * (0.42 + (i % 2) * 0.26);
      ctx.globalAlpha = 0.62 * fade;
      ctx.beginPath();
      ctx.arc(
        landedSc.x + Math.cos(a) * dist,
        landedSc.y + Math.sin(a) * dist,
        3.0 + (i % 2) * 1.4,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  } else if (el === "gas") {
    // Lingering outer miasma vapor puffs
    ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.haze;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.4;
      const dist = craterR * 0.58;
      ctx.globalAlpha = 0.45 * fade;
      ctx.beginPath();
      ctx.arc(
        landedSc.x + Math.cos(a) * dist,
        landedSc.y + Math.sin(a) * dist,
        Math.max(5, craterR * 0.34),
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  } else {
    ctx.globalAlpha = 0.50 * fade;
    ctx.fillStyle = pal.decalInner;
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, Math.max(5, craterR * 0.32), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawOriginNovaGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "origin_nova" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.origin.x, anim.origin.y);
  const maxRPx = Math.max(12, anim.radiusInches * rc.pxPerInch);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);
  const curR = maxRPx * (0.18 + eased * 0.82);
  const pal = getElementFilterPalette(anim.element);

  ctx.save();
  ctx.globalAlpha = 0.32 * fade;
  ctx.fillStyle = pal.decalFill;
  ctx.beginPath();
  ctx.arc(sc.x, sc.y, curR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/* ============================================================================
 * M7F.2b Ground Decal Renderers (Primitives 16, 17, 22)
 * ========================================================================== */

function drawBloodGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "blood_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const isHeavyBurst = anim.variant === "bloodbath";
  const intensity = Math.max(1, Math.min(6, Math.round(anim.intensity ?? (isHeavyBurst ? 3 : 1))));
  const expand = easeOutCubic(Math.min(1, t * 2.4));
  const fade = t < 0.52 ? 1 : clamp01(1 - (t - 0.52) / 0.48);

  let dirAngle = 0;
  let hasDir = false;
  if (anim.fromPos) {
    const fSc = rc.worldToScreen(anim.fromPos.x, anim.fromPos.y);
    const dx = sc.x - fSc.x;
    const dy = sc.y - fSc.y;
    if (Math.hypot(dx, dy) > 2) {
      dirAngle = Math.atan2(dy, dx);
      hasDir = true;
    }
  }

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (isHeavyBurst) {
    // Wide outer arterial pool decal extending cleanly outside 50mm/60mm base rim (1.9x–2.4x unitRadius, min 26px)
    const poolR = Math.max(26, rPx * (1.35 + expand * (0.85 + intensity * 0.08)));
    ctx.globalAlpha = 0.62 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.mist;
    ctx.beginPath();
    ctx.arc(0, 0, poolR, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, poolR * 0.94, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.darkCrimsonSplatter.bright, 2.8, 0.78 * fade);

    const blotCount = Math.max(8, Math.min(12, 6 + intensity));
    for (let i = 0; i < blotCount; i++) {
      const a = (i / blotCount) * Math.PI * 2 + 0.35;
      const dist = Math.max(rPx * 1.1, poolR * (0.78 + (i % 3) * 0.16));
      ctx.globalAlpha = 0.72 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.bright
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 3.2 + (i % 2) * 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Outer spatter extending outside unit base rim (1.5x–2.0x unitRadius, min 22px)
    const scaleBoost = intensity >= 2 ? 1.24 : 1.05;
    const outerR = Math.max(22, rPx * (1.2 + expand * 0.65) * scaleBoost);
    const offsetDist = hasDir ? rPx * 0.55 : 0;
    ctx.globalAlpha = 0.52 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.mist;
    ctx.beginPath();
    ctx.arc(
      Math.cos(dirAngle) * offsetDist,
      Math.sin(dirAngle) * offsetDist,
      outerR * 0.78,
      0,
      Math.PI * 2
    );
    ctx.fill();

    const dropCount = intensity >= 2 ? 7 : 5;
    for (let i = 0; i < dropCount; i++) {
      const a = hasDir
        ? dirAngle + (i - (dropCount - 1) * 0.5) * 0.38
        : (i / dropCount) * Math.PI * 2 + 0.4;
      const dist = Math.max(rPx * 1.05, outerR * (0.76 + (i % 2) * 0.24));
      ctx.globalAlpha = 0.72 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.6 + (i % 2) * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawInfectionGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "infection_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const expand = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);
  const ringR = rPx * (0.95 + expand * 0.52);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Faint toxic blight ground ring
  ctx.globalAlpha = 0.36 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.haze;
  ctx.beginPath();
  ctx.arc(0, 0, ringR, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.64 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.primary;
  ctx.lineWidth = 1.8;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.arc(0, 0, ringR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawScenarioHazardGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "scenario_hazard_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const expand = easeOutCubic(t);
  const fade = t < 0.45 ? 1 : clamp01(1 - (t - 0.45) / 0.55);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "cache_splinter_pop") {
    // Scattered crate debris planks & dark-ash scorch under destroyed marker
    ctx.globalAlpha = 0.52 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.plume;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.75 + expand * 0.42), 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.mud;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.28;
      const dist = rPx * (0.45 + expand * (0.55 + (i % 2) * 0.28));
      const cx = Math.cos(a) * dist;
      const cy = Math.sin(a) * dist;
      const rot = a + 0.9;
      ctx.globalAlpha = 0.78 * fade;
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(rot) * 4.5, cy - Math.sin(rot) * 4.5);
      ctx.lineTo(cx + Math.cos(rot) * 4.5, cy + Math.sin(rot) * 4.5);
      ctx.stroke();
    }
  } else if (anim.variant === "volatile_ichor_splash") {
    // Boiling dark-crimson/violet liquid pool & splash ring
    const poolR = rPx * (0.9 + expand * 0.85);
    ctx.globalAlpha = 0.54 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
    ctx.beginPath();
    ctx.arc(0, 0, poolR, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.76 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, poolR * 0.84, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 0.68 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.abyssalPlum.violet;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, poolR * 1.08, 0, Math.PI * 2);
    ctx.stroke();
  } else if (anim.variant === "dangerous_terrain_sparks") {
    // Rust-ash ground tick beneath unit base
    const tickR = rPx * (0.88 + expand * 0.38);
    ctx.globalAlpha = 0.45 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.plume;
    ctx.beginPath();
    ctx.arc(0, 0, tickR * 0.85, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.74 * fade;
    ctx.strokeStyle =
      anim.hazardTone === "gas"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.primary
        : GRIMDARK_FX_THEME.gravelEarthDust.mud;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(0, 0, tickR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}

function drawVoidBlinkSwapGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "void_blink_swap" }>,
  primaryT: number,
  decalT: number
): void {
  const unitRadius = resolveAnimRadiusInches(anim);
  const scorchR = computeScaledFxOuterRadiusPx(unitRadius, rc.pxPerInch, 2.3, 32);

  const drawOriginScorch = (pt: Point3D): void => {
    const sc = rc.worldToScreen(pt.x, pt.y);
    const formFrac = easeOutCubic(clamp01(primaryT / 0.44));
    const fade =
      decalT <= 0.56 ? 1 : clamp01(1 - easeOutQuad((decalT - 0.56) / 0.44));
    const alphaScale = (0.28 + 0.72 * formFrac) * fade;
    if (alphaScale <= 0.01) return;

    const rNow = scorchR * (0.48 + 0.52 * formFrac);
    ctx.save();
    ctx.translate(sc.x, sc.y);

    // Charred gunsmoke soot void-scorch base disc
    ctx.globalAlpha = 0.58 * alphaScale;
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
    ctx.beginPath();
    ctx.arc(0, 0, rNow, 0, Math.PI * 2);
    ctx.fill();

    // Deep abyssalPlum void-burn pool
    ctx.globalAlpha = 0.56 * alphaScale;
    ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
    ctx.beginPath();
    ctx.arc(0, 0, rNow * 0.86, 0, Math.PI * 2);
    ctx.fill();

    // Cracked arcane scorch rim
    ctx.globalAlpha = 0.74 * alphaScale;
    ctx.strokeStyle = GRIMDARK_FX_THEME.abyssalPlum.primary;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, rNow * 0.94, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Radial rift-scar fracture ticks across the scorched ground
    ctx.lineCap = "round";
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.25;
      const r0 = rNow * 0.16;
      const r1 = rNow * (0.68 + (i % 2) * 0.24);
      ctx.globalAlpha = 0.72 * alphaScale;
      ctx.strokeStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.gunsmokeSoot.dark
          : GRIMDARK_FX_THEME.abyssalPlum.violet;
      ctx.lineWidth = i % 2 === 0 ? 2.4 : 1.7;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }

    ctx.restore();
  };

  const drawArrivalBurnRing = (pt: Point3D): void => {
    if (primaryT < 0.52) return;
    const sc = rc.worldToScreen(pt.x, pt.y);
    const formFrac = easeOutCubic(clamp01((primaryT - 0.52) / 0.34));
    const fade =
      decalT <= 0.62 ? 1 : clamp01(1 - easeOutQuad((decalT - 0.62) / 0.38));
    const alphaScale = formFrac * fade;
    if (alphaScale <= 0.01) return;

    const rNow = scorchR * (0.42 + 0.46 * formFrac);
    ctx.save();
    ctx.translate(sc.x, sc.y);

    // Subtler arrival arcane burn wash + dark rim
    ctx.globalAlpha = 0.38 * alphaScale;
    ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
    ctx.beginPath();
    ctx.arc(0, 0, rNow, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.54 * alphaScale;
    ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.arc(0, 0, rNow * 0.96, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 0.68 * alphaScale;
    ctx.strokeStyle = GRIMDARK_FX_THEME.abyssalPlum.violet;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, rNow * 0.92, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.globalAlpha = 0.42 * alphaScale;
    ctx.strokeStyle = GRIMDARK_FX_THEME.abyssalPlum.bright;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, rNow * 0.64, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  };

  drawOriginScorch(anim.from);
  if (!anim.vanishOnly) {
    if (anim.partnerFrom && anim.partnerTo) {
      drawOriginScorch(anim.partnerFrom);
      drawArrivalBurnRing(anim.to);
      drawArrivalBurnRing(anim.partnerTo);
    } else {
      drawArrivalBurnRing(anim.to);
    }
  }
}

/**
 * Bucket 2 (`ground_decal`): rendered strictly ABOVE terrain floors and BELOW unit tokens.
 */
export function drawGroundDecalAnimations(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  animations: readonly ActiveCanvasAnimation[],
  nowMs: number
): void {
  if (animations.length === 0) return;

  for (const anim of animations) {
    if (anim.durationMs <= 0) continue;
    const endMs = getAnimationEndMs(anim);
    if (nowMs >= endMs || nowMs < anim.startMs) continue;
    const decalSpan =
      typeof anim.decalDurationMs === "number" && anim.decalDurationMs > 0
        ? anim.decalDurationMs
        : anim.durationMs;
    const t = clamp01((nowMs - anim.startMs) / decalSpan);

    if (anim.kind === "ground_slide") {
      drawPolylineDustTicks(rc, ctx, anim.waypoints, clamp01((nowMs - anim.startMs) / anim.durationMs));
    } else if (
      anim.kind === "impact_lunge" &&
      anim.variant === "trample_wake"
    ) {
      drawTrampleGroundWake(
        rc,
        ctx,
        anim.from,
        anim.to,
        clamp01((nowMs - anim.startMs) / anim.durationMs),
        resolveAnimRadiusInches(anim)
      );
    } else if (anim.kind === "airborne_arc") {
      drawAirborneGroundShadowAndLanding(
        rc,
        ctx,
        anim.from,
        anim.to,
        clamp01((nowMs - anim.startMs) / anim.durationMs),
        Boolean(anim.heavyLanding),
        resolveAnimRadiusInches(anim)
      );
    } else if (anim.kind === "void_blink_swap") {
      drawVoidBlinkSwapGroundDecal(
        rc,
        ctx,
        anim,
        clamp01((nowMs - anim.startMs) / anim.durationMs),
        t
      );
    } else if (anim.kind === "forced_skid_yank") {
      drawForcedSkidDirtGouge(
        rc,
        ctx,
        anim.from,
        anim.to,
        clamp01((nowMs - anim.startMs) / anim.durationMs),
        resolveAnimRadiusInches(anim)
      );
    } else if (
      anim.kind === "posture_presence" &&
      anim.variant === "down_shudder"
    ) {
      drawDownDustPuff(
        rc,
        ctx,
        anim.worldPos,
        clamp01((nowMs - anim.startMs) / anim.durationMs),
        resolveAnimRadiusInches(anim)
      );
    } else if (
      anim.kind === "posture_presence" &&
      anim.variant === "ooa_decal"
    ) {
      drawStandaloneOoADecal(
        rc,
        ctx,
        anim.worldPos,
        t,
        anim.baseRadiusInches,
        anim.unitRadiusInches
      );
    } else if (anim.kind === "ballistic_tracer") {
      drawBallisticMissKickGround(
        rc,
        ctx,
        anim,
        clamp01((nowMs - anim.startMs) / anim.durationMs)
      );
    } else if (anim.kind === "stream_cone") {
      drawStreamConeGroundWake(
        rc,
        ctx,
        anim,
        clamp01((nowMs - anim.startMs) / anim.durationMs)
      );
    } else if (anim.kind === "lobbed_blast") {
      drawLobbedBlastGroundDecal(rc, ctx, anim, nowMs);
    } else if (anim.kind === "origin_nova") {
      drawOriginNovaGroundDecal(
        rc,
        ctx,
        anim,
        clamp01((nowMs - anim.startMs) / anim.durationMs)
      );
    } else if (anim.kind === "blood_fx") {
      drawBloodGroundDecal(rc, ctx, anim, t);
    } else if (anim.kind === "infection_fx") {
      drawInfectionGroundDecal(
        rc,
        ctx,
        anim,
        clamp01((nowMs - anim.startMs) / anim.durationMs)
      );
    } else if (anim.kind === "scenario_hazard_fx") {
      drawScenarioHazardGroundDecal(rc, ctx, anim, t);
    }
  }
}

function drawChargeImpactRing(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  endPos: Point3D,
  targetWorld: Point3D,
  t: number,
  baseRadiusInches?: number
): void {
  if (t < 0.65) return;
  const hitT = clamp01((t - 0.65) / 0.35);
  const fade = 1 - hitT;
  const endSc = rc.worldToScreen(endPos.x, endPos.y);
  const tgtSc = rc.worldToScreen(targetWorld.x, targetWorld.y);
  // Anchor impact contact ring right on the collision rim between charger and target
  const midX = endSc.x + (tgtSc.x - endSc.x) * 0.45;
  const midY = endSc.y + (tgtSc.y - endSc.y) * 0.45;
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);

  ctx.save();
  ctx.globalAlpha = 0.85 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(midX, midY, 4 + hitT * (rPx * 0.95), 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.72 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + hitT * 0.3;
    const r0 = 3 + hitT * 5;
    const r1 = 8 + hitT * (rPx * 0.85);
    ctx.beginPath();
    ctx.moveTo(midX + Math.cos(a) * r0, midY + Math.sin(a) * r0);
    ctx.lineTo(midX + Math.cos(a) * r1, midY + Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.restore();
}

function drawVoidBlinkSwapOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "void_blink_swap" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const unitRadius = resolveAnimRadiusInches(anim);
  // Explosion-scale portal outer radius (~5.2x unitRadius, >= 76px zoom floor)
  const portalOuterR = computeScaledFxOuterRadiusPx(
    unitRadius,
    rc.pxPerInch,
    5.2,
    76
  );
  const implodeInnerR = Math.max(4, portalOuterR * 0.06);
  const eruptInnerR = Math.max(4, portalOuterR * 0.08);

  const ringColors = [
    GRIMDARK_FX_THEME.abyssalPlum.bright,
    GRIMDARK_FX_THEME.abyssalPlum.violet,
    GRIMDARK_FX_THEME.abyssalPlum.bright,
    GRIMDARK_FX_THEME.abyssalPlum.violet,
    GRIMDARK_FX_THEME.boneIvoryGlint.glint,
  ] as const;
  const ringWidths = [3.6, 3.3, 3.0, 2.7, 2.4] as const;
  const ringStaggers = [0.0, 0.06, 0.12, 0.18, 0.24] as const;

  // Phase 1 — Departure Implosion (`t = 0.00 -> 0.48`):
  // Pull 5 thick staggered concentric rings outside-in (`1.0x -> 0.06x` outer radius)
  // into a bright boneIvoryGlint + abyssalPlum singularity pinch flash (`t = 0.38 -> 0.48`).
  const drawImplodingOrigin = (ox: number, oy: number): void => {
    if (t > 0.48) return;
    const p1 = clamp01(t / 0.48);

    // Contracting dark abyssalPlum singularity core
    const coreR = Math.max(
      5,
      portalOuterR * 0.36 * (1 - easeOutCubic(p1) * 0.84)
    );
    ctx.globalAlpha = 0.72 * (1 - p1 * 0.28);
    ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
    ctx.beginPath();
    ctx.arc(ox, oy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // 5 thick staggered concentric rings collapsing outside-in
    for (let i = 0; i < 5; i++) {
      const startFrac = ringStaggers[i];
      if (p1 < startFrac) continue;
      const localP = clamp01((p1 - startFrac) / (1 - startFrac));
      const eased = easeOutQuad(localP);
      const r = portalOuterR + (implodeInnerR - portalOuterR) * eased;
      const ringAlpha =
        (localP < 0.16 ? localP / 0.16 : 1 - Math.max(0, localP - 0.76) / 0.24) *
        0.96;
      if (ringAlpha <= 0.01) continue;
      ctx.beginPath();
      ctx.arc(ox, oy, Math.max(2, r), 0, Math.PI * 2);
      strokeWithObsidianHalo(ctx, ringColors[i], ringWidths[i], ringAlpha);
    }

    // Bright boneIvoryGlint + abyssalPlum singularity pinch flash (`t = 0.38 -> 0.48`)
    if (t >= 0.38) {
      const pinchP = clamp01((t - 0.38) / 0.10);
      const pinchAlpha = Math.sin(pinchP * Math.PI) * 0.98;
      const pinchCoreR = 5.5 + Math.sin(pinchP * Math.PI) * 11;
      const pinchHaloR = pinchCoreR * 1.9;

      ctx.globalAlpha = pinchAlpha * 0.88;
      ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.bright;
      ctx.beginPath();
      ctx.arc(ox, oy, pinchHaloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = pinchAlpha;
      ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
      ctx.beginPath();
      ctx.arc(ox, oy, pinchCoreR, 0, Math.PI * 2);
      ctx.fill();

      // Crisp 4-point pinch star flare
      const flareSpan = 16 + Math.sin(pinchP * Math.PI) * 20;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(ox - flareSpan, oy);
      ctx.lineTo(ox + flareSpan, oy);
      ctx.moveTo(ox, oy - flareSpan);
      ctx.lineTo(ox, oy + flareSpan);
      strokeWithObsidianHalo(
        ctx,
        GRIMDARK_FX_THEME.boneIvoryGlint.glint,
        2.6,
        pinchAlpha
      );
    }
  };

  // Phase 2 & 3 — Destination Rift Crack (`t = 0.48 -> 0.58`) + Eruption (`t = 0.52 -> 1.00`):
  // Pre-open a bright dark-violet/ivory rift tear at `to` during the vanish gap while uncovered,
  // then erupt 5 thick staggered concentric rings inside-out (`0.08x -> 1.0x` outer radius).
  const drawExpandingArrival = (ax: number, ay: number): void => {
    if (t < 0.48) return;

    // Pre-open dark-violet/ivory rift tear during vanish gap (`t = 0.48 -> 0.58`, softly dissolving by `0.68`)
    if (t <= 0.68) {
      const openP = easeOutCubic(clamp01((t - 0.48) / 0.10));
      const tearFade =
        t <= 0.58 ? 1 : clamp01(1 - easeOutQuad((t - 0.58) / 0.10));
      const slitHalfH = Math.max(10, portalOuterR * 0.44 * openP);
      const slitHalfW = Math.max(4, portalOuterR * 0.15 * openP);

      // Dark abyssalPlum rift maw
      ctx.globalAlpha = 0.86 * tearFade;
      ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
      ctx.beginPath();
      ctx.moveTo(ax, ay - slitHalfH);
      ctx.lineTo(ax + slitHalfW, ay);
      ctx.lineTo(ax, ay + slitHalfH);
      ctx.lineTo(ax - slitHalfW, ay);
      ctx.closePath();
      ctx.fill();

      // Violet-bright rift tear rim over obsidian halo
      ctx.beginPath();
      ctx.moveTo(ax, ay - slitHalfH);
      ctx.lineTo(ax + slitHalfW, ay);
      ctx.lineTo(ax, ay + slitHalfH);
      ctx.lineTo(ax - slitHalfW, ay);
      ctx.closePath();
      strokeWithObsidianHalo(
        ctx,
        GRIMDARK_FX_THEME.abyssalPlum.bright,
        3.0,
        0.96 * tearFade
      );

      // Blazing boneIvoryGlint vertical tear core + cross glint
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(ax, ay - slitHalfH * 0.82);
      ctx.lineTo(ax, ay + slitHalfH * 0.82);
      strokeWithObsidianHalo(
        ctx,
        GRIMDARK_FX_THEME.boneIvoryGlint.glint,
        2.8,
        0.98 * tearFade
      );

      ctx.globalAlpha = 0.94 * tearFade;
      ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
      ctx.beginPath();
      ctx.arc(ax, ay, 4.5 + openP * 6.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5 thick staggered concentric rings erupting inside-out (`t = 0.52 -> 1.00`)
    if (t < 0.52) return;
    const eruptP = clamp01((t - 0.52) / 0.48);
    const overallFade = 1 - easeOutQuad(eruptP);

    if (eruptP < 0.42) {
      const onsetFade = 1 - eruptP / 0.42;
      ctx.globalAlpha = 0.56 * onsetFade;
      ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
      ctx.beginPath();
      ctx.arc(
        ax,
        ay,
        eruptInnerR + easeOutCubic(eruptP / 0.42) * portalOuterR * 0.42,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }

    for (let i = 0; i < 5; i++) {
      const startFrac = ringStaggers[i];
      if (eruptP < startFrac) continue;
      const localP = clamp01((eruptP - startFrac) / (1 - startFrac));
      const eased = easeOutCubic(localP);
      const r = eruptInnerR + (portalOuterR - eruptInnerR) * eased;
      const ringAlpha =
        (1 - easeOutQuad(localP)) * 0.97 * Math.max(0.28, overallFade);
      if (ringAlpha <= 0.01) continue;
      ctx.beginPath();
      ctx.arc(ax, ay, Math.max(2, r), 0, Math.PI * 2);
      strokeWithObsidianHalo(ctx, ringColors[i], ringWidths[i], ringAlpha);
    }
  };

  ctx.save();
  drawImplodingOrigin(fromSc.x, fromSc.y);

  if (!anim.vanishOnly) {
    if (anim.partnerFrom && anim.partnerTo) {
      const pFromSc = rc.worldToScreen(anim.partnerFrom.x, anim.partnerFrom.y);
      const pToSc = rc.worldToScreen(anim.partnerTo.x, anim.partnerTo.y);
      drawImplodingOrigin(pFromSc.x, pFromSc.y);
      drawExpandingArrival(toSc.x, toSc.y);
      drawExpandingArrival(pToSc.x, pToSc.y);
    } else {
      drawExpandingArrival(toSc.x, toSc.y);
    }
  }
  ctx.restore();
}

function drawChainYankTether(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  actorWorld: Point3D,
  from: Point3D,
  to: Point3D,
  t: number
): void {
  const eased = easeOutCubic(t);
  const curX = from.x + (to.x - from.x) * eased;
  const curY = from.y + (to.y - from.y) * eased;
  const actorSc = rc.worldToScreen(actorWorld.x, actorWorld.y);
  const curSc = rc.worldToScreen(curX, curY);
  const fade = clamp01(1 - Math.max(0, t - 0.65) / 0.35);

  ctx.save();
  // Dark iron chain silhouette
  ctx.globalAlpha = 0.88 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
  ctx.lineWidth = 4.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(actorSc.x, actorSc.y);
  ctx.lineTo(curSc.x, curSc.y);
  ctx.stroke();

  // Sharp steel chain links
  ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.primary;
  ctx.lineWidth = 2.0;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(actorSc.x, actorSc.y);
  ctx.lineTo(curSc.x, curSc.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Hook spark glint at target
  ctx.fillStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
  ctx.beginPath();
  ctx.arc(curSc.x, curSc.y, 3.2 * fade + 1.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawStealthFortifyOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "stealth_fortify" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - eased * 0.92;

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "stealth_veil") {
    // Swirling dark smoke ring drawing inward
    const ringR = rPx * (1.42 - eased * 0.42);
    ctx.globalAlpha = 0.82 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, t * 3.5, t * 3.5 + Math.PI * 1.45);
    ctx.stroke();

    ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, ringR + 2, -t * 3.0, -t * 3.0 + Math.PI * 1.35);
    ctx.stroke();
  } else if (anim.variant === "stealth_break") {
    // Expanding smoke dispersal puffs
    const puffDist = rPx * (0.85 + eased * 0.95);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + eased * 0.45;
      const px = Math.cos(a) * puffDist;
      const py = Math.sin(a) * puffDist;
      ctx.globalAlpha = 0.62 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3, rPx * 0.28 * (1 - eased * 0.35)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 0.68 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.primary;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, puffDist, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    // "fortify_ticks": radial iron/earthwork rim ticks locking inward around unit base
    const tickCount = 8;
    const innerR = rPx + 1.5 + (1 - eased) * 8;
    const outerR = innerR + 6.5;
    ctx.globalAlpha = 0.92 * fade;
    for (let i = 0; i < tickCount; i++) {
      const a = (i / tickCount) * Math.PI * 2;
      ctx.strokeStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sharpIronSpark.primary
          : GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * innerR, Math.sin(a) * innerR);
      ctx.lineTo(Math.cos(a) * outerR, Math.sin(a) * outerR);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.55 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, innerR + 2, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawDeployPresenceOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  worldPos: Point3D,
  variant: "infiltrator_unveil" | "deploy_pulse",
  t: number,
  baseRadiusInches?: number
): void {
  const sc = rc.worldToScreen(worldPos.x, worldPos.y);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - eased;

  ctx.save();
  ctx.translate(sc.x, sc.y);
  if (variant === "infiltrator_unveil") {
    // Billowing dark smoke unveil ring + subtle brass rim flash
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + eased * 0.6;
      const dist = rPx * (0.75 + eased * 0.95);
      ctx.globalAlpha = 0.72 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.gunsmokeSoot.plume
          : GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(
        Math.cos(a) * dist,
        Math.sin(a) * dist,
        Math.max(3.5, rPx * 0.34 * (1 - eased * 0.3)),
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    ctx.globalAlpha = 0.8 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.primary;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (1.0 + eased * 0.55), 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Crisp tarnished-brass / iron rim pulse for standard DZ / Reinforcement deployment
    ctx.globalAlpha = 0.88 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.95 + eased * 0.68), 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 0.65 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.primary;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.85 + eased * 0.35), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/* ============================================================================
 * M7F.2a Attack Delivery Over-Unit FX Renderers (Primitives 8–15)
 * ========================================================================== */

function drawBallisticTracerOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "ballistic_tracer" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const rawToSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const fromRPx = toBaseRadiusPx(rc, anim.fromBaseRadiusInches);
  const toRPx = toBaseRadiusPx(rc, anim.toBaseRadiusInches);
  const toSc =
    anim.outcome === "miss"
      ? computeMissDeflectedScreenPoint(fromSc, rawToSc, toRPx)
      : rawToSc;

  const dx = toSc.x - fromSc.x;
  const dy = toSc.y - fromSc.y;
  const dist = Math.max(4, Math.hypot(dx, dy));
  const ux = dx / dist;
  const uy = dy / dist;
  const nx = -uy;
  const ny = ux;
  const angle = Math.atan2(uy, ux);
  const muzzleX = fromSc.x + ux * Math.min(fromRPx * 0.9, dist * 0.35);
  const muzzleY = fromSc.y + uy * Math.min(fromRPx * 0.9, dist * 0.35);
  const env = computePunchEnvelope(t);

  const el = normalizeElementFilter(anim.element);
  const pal = getElementFilterPalette(el);
  const accents = anim.accents;
  const weightScale = accents?.heavyCaliber ? 1.35 : 1.0;
  const isBuckshot = anim.variant === "shotgun_fan" || Boolean(accents?.buckshotSpread);
  const coreTracerStroke = accents?.tracerGlow
    ? GRIMDARK_FX_THEME.phosphorTracer.primary
    : pal.bright;
  const innerCoreStroke = accents?.tracerGlow
    ? GRIMDARK_FX_THEME.phosphorTracer.core
    : pal.core;

  ctx.save();

  // Taut barbed iron-crimson chain lash (`Tormentor Chain` / `Lance of Asmoday`)
  if (accents?.chainTether) {
    drawBarbedChainTether(ctx, muzzleX, muzzleY, toSc.x, toSc.y, t);
  }

  // Heavy caliber attacker muzzle shock-collar
  if (accents?.heavyCaliber) {
    drawHeavyOriginShockCollar(ctx, muzzleX, muzzleY, angle, t);
  }

  // Element-colored contrail (vapor trail for gas, phosphor glow for tracerGlow, gunsmoke otherwise)
  ctx.globalAlpha = (accents?.tracerGlow ? 0.54 : el === "gas" ? 0.48 : 0.34) * env;
  ctx.strokeStyle = accents?.tracerGlow
    ? GRIMDARK_FX_THEME.phosphorTracer.glow
    : el === "gas"
    ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
    : el === "blight"
    ? GRIMDARK_FX_THEME.blightChartreuse.stain
    : GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
  ctx.lineWidth = (el === "gas" ? 4.4 : accents?.tracerGlow ? 4.2 : 2.6) * weightScale;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(muzzleX, muzzleY);
  ctx.lineTo(toSc.x, toSc.y);
  ctx.stroke();

  // Zoom-proof >= 12px muzzle star (skipped on pure chain lash)
  if (!accents?.chainTether && t < 0.48) {
    const mf = 1 - easeOutQuad(t / 0.48);
    const starR = Math.max(12, (13 + mf * 5) * (accents?.heavyCaliber ? 1.18 : 1.0));
    ctx.save();
    ctx.translate(muzzleX, muzzleY);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + angle;
      const r = i % 2 === 0 ? starR : starR * 0.34;
      const sx = Math.cos(a) * r;
      const sy = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.globalAlpha = 0.86 * mf;
    ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
    ctx.fill();
    ctx.globalAlpha = 0.96 * mf;
    ctx.fillStyle = el === "kinetic" ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.hotCore : pal.core;
    ctx.fill();
    ctx.strokeStyle = el === "kinetic" ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember : pal.bright;
    ctx.lineWidth = 1.6 * weightScale;
    ctx.stroke();
    ctx.restore();
  }

  if (isBuckshot && !accents?.chainTether) {
    const puffFade = clamp01(1 - t / 0.62);
    if (puffFade > 0) {
      ctx.globalAlpha = 0.68 * puffFade;
      ctx.fillStyle = el === "blight"
        ? GRIMDARK_FX_THEME.blightChartreuse.stain
        : el === "gas"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
        : GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(muzzleX + ux * 6, muzzleY + uy * 6, (7 + (1 - puffFade) * 12) * weightScale, 0, Math.PI * 2);
      ctx.fill();
    }

    // Tight ~14° fan (`±0.12 rad` = `13.75°` total cone) of 5 staggered pellet streaks
    const fanAngles = [-0.12, -0.06, 0, 0.06, 0.12] as const;
    const pelletStaggers = [0.04, 0.01, 0.0, 0.02, 0.05] as const;
    for (let i = 0; i < fanAngles.length; i++) {
      const localT = clamp01((t - pelletStaggers[i]) / (1 - pelletStaggers[i]));
      if (t < pelletStaggers[i]) continue;
      const headFrac = easeOutQuad(Math.min(1, localT / 0.54));
      const tailFrac = Math.max(0, headFrac - 0.34);
      const fade = computePunchEnvelope(localT);
      const a = angle + fanAngles[i];
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const segDist = dist * (0.93 + (i % 2) * 0.07);
      const x0 = muzzleX + cos * (segDist * tailFrac);
      const y0 = muzzleY + sin * (segDist * tailFrac);
      const x1 = muzzleX + cos * (segDist * headFrac);
      const y1 = muzzleY + sin * (segDist * headFrac);

      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      strokeWithObsidianHalo(
        ctx,
        i === 2 ? innerCoreStroke : coreTracerStroke,
        (i === 2 ? 3.0 : 2.3) * weightScale,
        0.94 * fade
      );
    }
  } else if (!accents?.chainTether) {
    const streaks =
      anim.variant === "automatic_burst"
        ? [
            { delay: 0.0, lateral: -4.0 },
            { delay: 0.14, lateral: 3.6 },
            { delay: 0.28, lateral: -1.0 },
          ]
        : [{ delay: 0.0, lateral: 0 }];

    for (const s of streaks) {
      const localT = clamp01((t - s.delay) / (1 - s.delay));
      if (t < s.delay) continue;

      const head = easeOutQuad(Math.min(1, localT / 0.45));
      const tail = Math.max(0, head - 0.28);
      const fade = computePunchEnvelope(localT);
      const lx = nx * s.lateral;
      const ly = ny * s.lateral;
      const x0 = muzzleX + (toSc.x - muzzleX) * tail + lx * tail;
      const y0 = muzzleY + (toSc.y - muzzleY) * tail + ly * tail;
      const x1 = muzzleX + (toSc.x - muzzleX) * head + lx * head;
      const y1 = muzzleY + (toSc.y - muzzleY) * head + ly * head;

      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      strokeWithObsidianHalo(
        ctx,
        coreTracerStroke,
        3.4 * weightScale,
        0.92 * fade
      );

      ctx.globalAlpha = 0.98 * fade;
      ctx.strokeStyle = innerCoreStroke;
      ctx.lineWidth = 1.8 * weightScale;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      // Element-specific in-flight motes (embers for fire, spore drops for blight, toxic puffs for gas)
      if (el === "fire" || el === "blight" || el === "gas") {
        ctx.globalAlpha = 0.78 * fade;
        ctx.fillStyle = el === "gas" ? GRIMDARK_FX_THEME.oliveMiasmaSpore.spore : pal.accent;
        ctx.beginPath();
        ctx.arc(x1 - ux * 6, y1 - uy * 6, el === "gas" ? 3.8 : 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Zoom-proof >= 18px element-themed impact burst + stackable accents on hits
  if (anim.outcome === "hit" && t >= 0.30) {
    const impT = clamp01((t - 0.30) / 0.70);
    const fade = 1 - easeOutQuad(impT);
    const rimX = toSc.x - ux * Math.min(toRPx * 0.55, dist * 0.22);
    const rimY = toSc.y - uy * Math.min(toRPx * 0.55, dist * 0.22);
    const burstR = Math.max(18, toRPx * 1.15) * (accents?.heavyCaliber ? 1.18 : 1.0);

    if (el === "gas") {
      // Toxic vapor puff at impact
      ctx.globalAlpha = 0.52 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.haze;
      ctx.beginPath();
      ctx.arc(rimX, rimY, 8 + easeOutCubic(impT) * burstR, 0, Math.PI * 2);
      ctx.fill();
    } else if (el === "blight") {
      // Septic ichor droplets + spore motes
      ctx.fillStyle = GRIMDARK_FX_THEME.blightChartreuse.ichor;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.4;
        const d = 6 + easeOutCubic(impT) * burstR * 0.95;
        ctx.globalAlpha = 0.84 * fade;
        ctx.beginPath();
        ctx.arc(rimX + Math.cos(a) * d, rimY + Math.sin(a) * d, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (el === "sacred") {
      // Liturgical halo flash
      ctx.globalAlpha = 0.45 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.sacredGold.halo;
      ctx.beginPath();
      ctx.arc(rimX, rimY, 6 + easeOutCubic(impT) * burstR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(rimX, rimY, 6 + easeOutCubic(impT) * (burstR - 4), 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, pal.bright, 2.8 * weightScale, 0.94 * fade);

    const rayCount = el === "shrapnel" ? 9 : 6;
    ctx.lineCap = "round";
    for (let i = 0; i < rayCount; i++) {
      const a =
        el === "shrapnel"
          ? angle + Math.PI + (i - (rayCount - 1) * 0.5) * 0.34
          : (i / rayCount) * Math.PI * 2 + impT * 0.35;
      const s0 = 4 + impT * 4;
      const s1 = 10 + easeOutCubic(impT) * burstR * (el === "shrapnel" ? 1.15 : 1.0);
      ctx.beginPath();
      ctx.moveTo(rimX + Math.cos(a) * s0, rimY + Math.sin(a) * s0);
      ctx.lineTo(rimX + Math.cos(a) * s1, rimY + Math.sin(a) * s1);
      strokeWithObsidianHalo(
        ctx,
        i % 2 === 0 ? pal.core : pal.accent,
        2.4 * weightScale,
        0.92 * fade
      );
    }

    drawImpactAttackAccents(ctx, rimX, rimY, toRPx, impT, accents);
  }
  ctx.restore();
}

function drawStreamConeOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "stream_cone" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const fromRPx = toBaseRadiusPx(rc, anim.fromBaseRadiusInches);
  const toRPx = toBaseRadiusPx(rc, anim.toBaseRadiusInches);
  const dx = toSc.x - fromSc.x;
  const dy = toSc.y - fromSc.y;
  const len = Math.max(12, Math.hypot(dx, dy));
  const angle = Math.atan2(dy, dx);
  const halfAngle = anim.coneHalfAngleRad ?? 0.26;
  const startOffset = Math.min(fromRPx * 0.75, len * 0.25);
  const streamLen = Math.max(8, len - startOffset + toRPx * 0.65);

  const reach = easeOutCubic(Math.min(1, t / 0.55));
  const fade = t < 0.42 ? 1 : clamp01(1 - (t - 0.42) / 0.58);
  const curLen = streamLen * reach;
  const el = normalizeElementFilter(anim.element);
  const pal = getElementFilterPalette(el);

  ctx.save();
  if (anim.accents?.heavyCaliber) {
    drawHeavyOriginShockCollar(ctx, fromSc.x, fromSc.y, angle, t);
  }
  ctx.translate(fromSc.x, fromSc.y);
  ctx.rotate(angle);

  // Outer billowing tapered cone
  ctx.globalAlpha = 0.52 * fade;
  ctx.fillStyle = pal.primary;
  ctx.beginPath();
  ctx.moveTo(startOffset, 0);
  ctx.lineTo(startOffset + curLen, -Math.tan(halfAngle) * curLen);
  ctx.arc(startOffset, 0, curLen, -halfAngle, halfAngle);
  ctx.closePath();
  ctx.fill();

  // Inner hot/toxic core stream
  ctx.globalAlpha = 0.78 * fade;
  ctx.fillStyle = pal.core;
  ctx.beginPath();
  ctx.moveTo(startOffset, 0);
  ctx.lineTo(startOffset + curLen * 0.82, -Math.tan(halfAngle * 0.48) * curLen * 0.82);
  ctx.arc(startOffset, 0, curLen * 0.82, -halfAngle * 0.48, halfAngle * 0.48);
  ctx.closePath();
  ctx.fill();

  // Billowing plume puffs + rising embers/spores along the cone
  const puffCount = 6;
  for (let i = 0; i < puffCount; i++) {
    const frac = (i + 1) / (puffCount + 0.5);
    const px = startOffset + curLen * frac;
    const spread = Math.tan(halfAngle) * curLen * frac * 0.45;
    const py = ((i % 2 === 0 ? 1 : -1) * spread) * (0.45 + 0.35 * Math.sin(t * 8 + i));
    const pr = Math.max(3, 3.5 + frac * Math.tan(halfAngle) * curLen * 0.55);
    ctx.globalAlpha = 0.62 * fade;
    ctx.fillStyle = i % 2 === 0 ? pal.bright : pal.accent;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  if (t >= 0.35) {
    drawImpactAttackAccents(ctx, toSc.x, toSc.y, toRPx, clamp01((t - 0.35) / 0.65), anim.accents);
  }
}

function drawPiercingBeamOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "piercing_beam" }>,
  t: number
): void {
  const fade = t < 0.35 ? 1 : clamp01(1 - (t - 0.35) / 0.65);
  const pulse = 1 + 0.25 * Math.sin(t * Math.PI * 6);
  const weightScale = anim.accents?.heavyCaliber ? 1.35 : 1.0;

  let sheathColor: string;
  let glowColor: string;
  let coreColor: string;
  if (anim.element) {
    const pal = getElementFilterPalette(anim.element);
    sheathColor = pal.primary;
    glowColor = pal.bright;
    coreColor = pal.core;
  } else {
    const tone = anim.tone ?? "blight";
    sheathColor =
      tone === "blight"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.primary
        : tone === "sulfur"
        ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.flare
        : tone === "brass"
        ? GRIMDARK_FX_THEME.tarnishedBrass.primary
        : GRIMDARK_FX_THEME.sharpIronSpark.steel;
    glowColor =
      tone === "blight"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
        : tone === "sulfur"
        ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
        : tone === "brass"
        ? GRIMDARK_FX_THEME.tarnishedBrass.bright
        : GRIMDARK_FX_THEME.sharpIronSpark.primary;
    coreColor = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
  }

  ctx.save();
  ctx.lineCap = "round";
  for (const seg of anim.segments) {
    const a = rc.worldToScreen(seg.from.x, seg.from.y);
    const b = rc.worldToScreen(seg.to.x, seg.to.y);

    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    strokeWithObsidianHalo(ctx, sheathColor, 6.2 * pulse * weightScale, 0.56 * fade);

    ctx.globalAlpha = 0.85 * fade;
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = 3.0 * weightScale;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    ctx.globalAlpha = 0.98 * fade;
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 1.3 * weightScale;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  const ringExpand = easeOutCubic(t);
  for (const pt of anim.piercedTargets) {
    const sc = rc.worldToScreen(pt.pos.x, pt.pos.y);
    const rPx = toBaseRadiusPx(rc, pt.baseRadiusInches);
    ctx.beginPath();
    ctx.arc(sc.x, sc.y, rPx * (0.75 + ringExpand * 0.6), 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, glowColor, 2.2 * weightScale, 0.9 * fade);

    ctx.globalAlpha = 0.74 * fade;
    ctx.strokeStyle = coreColor;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(sc.x, sc.y, rPx * (0.45 + ringExpand * 0.35), 0, Math.PI * 2);
    ctx.stroke();

    drawImpactAttackAccents(ctx, sc.x, sc.y, rPx, t, anim.accents);
  }
  ctx.restore();
}

function drawParabolicShellArc(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  segT: number,
  peakHeightPx: number,
  color: string,
  coreColor: string,
  dashedTrail: boolean,
  isVerticalFumblePop: boolean,
  heavyCaliber: boolean
): void {
  const u = clamp01(segT);
  const liftFrac = computeApexLiftFrac(u);
  const projScale = (1.0 + 0.45 * liftFrac) * (heavyCaliber ? 1.28 : 1.0);
  const curX = isVerticalFumblePop ? ax : ax + (bx - ax) * u;
  const curY = (isVerticalFumblePop ? ay : ay + (by - ay) * u) - liftFrac * peakHeightPx;

  ctx.save();
  ctx.lineCap = "round";
  if (isVerticalFumblePop) {
    // Clean vertical pop-and-drop trail straight above thrower (`0` zero-length vectors / NaN)
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax, ay - peakHeightPx);
    strokeWithObsidianHalo(ctx, color, 2.0, 0.72);
    ctx.setLineDash([]);
  } else {
    // Draw smooth parabolic arc trail up to apex/destination
    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5 - peakHeightPx * 1.12;
    if (dashedTrail) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.quadraticCurveTo(midX, midY, bx, by);
    strokeWithObsidianHalo(
      ctx,
      color,
      (dashedTrail ? 1.9 : 2.3) * (heavyCaliber ? 1.25 : 1.0),
      0.72
    );
    if (dashedTrail) ctx.setLineDash([]);
  }

  // Scaled 2.5D shell head (`1.0x -> 1.45x -> 1.0x` at apex) with obsidian halo
  const shellR = 4.2 * projScale;
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
  ctx.beginPath();
  ctx.arc(curX, curY, shellR + 1.8, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.98;
  ctx.fillStyle = coreColor;
  ctx.beginPath();
  ctx.arc(curX, curY, shellR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8 * (heavyCaliber ? 1.25 : 1.0);
  ctx.stroke();
  ctx.restore();
}

function drawLobbedBlastOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "lobbed_blast" }>,
  nowMs: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const aimSc = rc.worldToScreen(anim.aimPoint.x, anim.aimPoint.y);
  const landed = anim.landedPoint ?? anim.aimPoint;
  const landedSc = rc.worldToScreen(landed.x, landed.y);
  const blastRPx = Math.max(10, anim.blastRadiusInches * rc.pxPerInch);
  const live = resolveLobbedBlastLiveState(anim, nowMs);
  const el = normalizeElementFilter(anim.element);
  const pal = getElementFilterPalette(el);
  const accents = anim.accents;
  const heavyCaliber = Boolean(accents?.heavyCaliber);
  const weightScale = heavyCaliber ? 1.35 : 1.0;

  const worldLobDist = Math.hypot(
    anim.aimPoint.x - anim.from.x,
    anim.aimPoint.y - anim.from.y
  );
  const worldHopDist = Math.hypot(
    landed.x - anim.aimPoint.x,
    landed.y - anim.aimPoint.y
  );
  const isFumbleVertical = worldLobDist < 0.25;
  const lobPeak = computeLobPeakHeightPx(
    rc,
    worldLobDist,
    fromSc.y,
    aimSc.y,
    false
  );
  const hopPeak = computeLobPeakHeightPx(
    rc,
    worldHopDist,
    aimSc.y,
    landedSc.y,
    true
  );

  if (live.stage === "outbound") {
    if (heavyCaliber && !isFumbleVertical) {
      const ang = Math.atan2(aimSc.y - fromSc.y, aimSc.x - fromSc.x);
      drawHeavyOriginShockCollar(ctx, fromSc.x, fromSc.y, ang, live.segT);
    }
    drawParabolicShellArc(
      ctx,
      fromSc.x,
      fromSc.y,
      aimSc.x,
      aimSc.y,
      live.segT,
      lobPeak,
      pal.bright,
      pal.core,
      false,
      isFumbleVertical,
      heavyCaliber
    );
    return;
  }

  if (live.stage === "aim_tick") {
    const bT = live.segT;
    ctx.save();
    ctx.beginPath();
    ctx.arc(aimSc.x, aimSc.y, 5 + bT * 8, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, pal.bright, 2.2, 0.9 * (1 - bT * 0.45));
    ctx.restore();
    return;
  }

  if (live.stage === "hop") {
    drawParabolicShellArc(
      ctx,
      aimSc.x,
      aimSc.y,
      landedSc.x,
      landedSc.y,
      live.segT,
      hopPeak,
      pal.bright,
      pal.core,
      true,
      worldHopDist < 0.25,
      heavyCaliber
    );
    return;
  }

  const detT = live.detT;
  if (detT < 0 || detT >= 1) return;

  const expand = easeOutCubic(detT);
  const fade = 1 - easeOutQuad(detT);
  const ringR = blastRPx * (0.22 + expand * 0.78);

  ctx.save();

  // Base radial detonation wash
  ctx.globalAlpha = (el === "gas" ? 0.50 : 0.42) * fade;
  ctx.fillStyle = pal.halo;
  ctx.beginPath();
  ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
  ctx.fill();

  // Element-specific detonation signature
  if (el === "kinetic") {
    // Concussive High-Explosive: white-gold flash core + dark gunsmoke ring + expanding seismic dust wave
    if (detT < 0.48) {
      const fAlpha = 1 - detT / 0.48;
      ctx.globalAlpha = 0.92 * fAlpha;
      ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
      ctx.beginPath();
      ctx.arc(landedSc.x, landedSc.y, Math.max(7, ringR * 0.42), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR * 0.78, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.gunsmokeSoot.primary, 4.2 * weightScale, 0.86 * fade);

    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.gravelEarthDust.ochre, 3.0 * weightScale, 0.94 * fade);
  } else if (el === "fire") {
    // White-hot amber core + rolling cinder-orange flame rings + 5 rising ember sparks
    ctx.globalAlpha = 0.78 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.sulfurCrimsonEmber.hotCore;
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, Math.max(6, ringR * 0.36 * (1 - detT * 0.3)), 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR * 0.72, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sulfurCrimsonEmber.primary, 3.6 * weightScale, 0.92 * fade);

    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember, 2.8 * weightScale, 0.95 * fade);

    // 5 rising ember sparks
    ctx.fillStyle = GRIMDARK_FX_THEME.sulfurCrimsonEmber.hotCore;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.3;
      const rx = landedSc.x + Math.cos(a) * ringR * (0.45 + (i % 2) * 0.28);
      const ry = landedSc.y + Math.sin(a) * ringR * 0.4 - detT * (14 + i * 3);
      ctx.globalAlpha = 0.94 * fade;
      ctx.beginPath();
      ctx.arc(rx, ry, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (el === "gas") {
    // Billowing sulfur-chartreuse miasma cloud lobes + soft outer vapor ring
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + detT * 0.25;
      const dist = ringR * 0.54;
      ctx.globalAlpha = 0.56 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
          : GRIMDARK_FX_THEME.oliveMiasmaSpore.primary;
      ctx.beginPath();
      ctx.arc(
        landedSc.x + Math.cos(a) * dist,
        landedSc.y + Math.sin(a) * dist,
        Math.max(6, ringR * 0.36),
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic, 2.6 * weightScale, 0.92 * fade);
    ctx.setLineDash([]);
  } else if (el === "blight") {
    // Septic blightChartreuse ring + dark ichor droplets + drifting spore motes
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.blightChartreuse.bright, 3.0 * weightScale, 0.94 * fade);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + detT * 0.35;
      const dist = ringR * (0.45 + (i % 3) * 0.24);
      ctx.globalAlpha = 0.88 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.blightChartreuse.ichor
          : GRIMDARK_FX_THEME.blightChartreuse.spore;
      ctx.beginPath();
      ctx.arc(
        landedSc.x + Math.cos(a) * dist,
        landedSc.y + Math.sin(a) * dist - (i % 2 === 1 ? detT * 9 : 0),
        i % 2 === 0 ? 3.2 : 2.2,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  } else if (el === "occult") {
    // abyssalPlum + hell-crimson arcane flare, void corona, and sigil shock-ring
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.abyssalPlum.bright, 3.2 * weightScale, 0.95 * fade);

    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR * 0.68, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial, 2.4 * weightScale, 0.90 * fade);

    ctx.save();
    ctx.translate(landedSc.x, landedSc.y);
    ctx.rotate(detT * 0.7);
    ctx.beginPath();
    for (let v = 0; v < 3; v++) {
      const a = (v / 3) * Math.PI * 2;
      const px = Math.cos(a) * ringR * 0.66;
      const py = Math.sin(a) * ringR * 0.66;
      if (v === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.boneIvoryGlint.glint, 1.8, 0.82 * fade);
    ctx.restore();
  } else if (el === "sacred") {
    // Consecrated burnished-gold & bone-ivory liturgical halo flash
    ctx.globalAlpha = 0.72 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.sacredGold.ivory;
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, Math.max(7, ringR * 0.36), 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sacredGold.bright, 3.2 * weightScale, 0.96 * fade);

    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR * 0.72, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sacredGold.ivory, 2.0, 0.90 * fade);
  } else {
    // Shrapnel outer ring
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sharpIronSpark.primary, 3.0 * weightScale, 0.94 * fade);
  }

  // Jagged radial flechette splinter rays (`shrapnel` element OR dual `shrapnelSplinters` accent e.g. golden bell-shrapnel)
  if (el === "shrapnel" || accents?.shrapnelSplinters) {
    const rayCount = 10;
    const primarySplinter =
      el === "sacred"
        ? GRIMDARK_FX_THEME.sacredGold.bright
        : GRIMDARK_FX_THEME.sharpIronSpark.core;
    const altSplinter =
      el === "sacred"
        ? GRIMDARK_FX_THEME.boneIvoryGlint.glint
        : GRIMDARK_FX_THEME.sharpIronSpark.primary;
    ctx.lineCap = "round";
    for (let i = 0; i < rayCount; i++) {
      const a = (i / rayCount) * Math.PI * 2 + detT * 0.14 + (i % 2) * 0.08;
      const r0 = ringR * 0.22;
      const rMid = ringR * 0.62;
      const r1 = ringR * (0.94 + (i % 3) * 0.06);
      const jag = (i % 2 === 0 ? 1 : -1) * 0.07;
      ctx.beginPath();
      ctx.moveTo(landedSc.x + Math.cos(a) * r0, landedSc.y + Math.sin(a) * r0);
      ctx.lineTo(landedSc.x + Math.cos(a + jag) * rMid, landedSc.y + Math.sin(a + jag) * rMid);
      ctx.lineTo(landedSc.x + Math.cos(a) * r1, landedSc.y + Math.sin(a) * r1);
      strokeWithObsidianHalo(
        ctx,
        i % 2 === 0 ? primarySplinter : altSplinter,
        2.1 * weightScale,
        0.92 * fade
      );
    }
  }

  // Optional concussive outer ripple wave (e.g. outer knockdown shockwave beyond primary radius)
  if (
    typeof anim.secondaryRippleRadiusInches === "number" &&
    anim.secondaryRippleRadiusInches > anim.blastRadiusInches * 0.5
  ) {
    const rippleMaxR = anim.secondaryRippleRadiusInches * rc.pxPerInch;
    const rippleR = rippleMaxR * (0.28 + expand * 0.72);
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, rippleR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.tarnishedBrass.bright, 2.4 * weightScale, 0.82 * fade);
    ctx.setLineDash([]);
  }

  drawImpactAttackAccents(ctx, landedSc.x, landedSc.y, Math.max(16, blastRPx * 0.55), detT, accents);
  ctx.restore();
}

function drawOriginNovaOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "origin_nova" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.origin.x, anim.origin.y);
  const maxRPx = Math.max(12, anim.radiusInches * rc.pxPerInch);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);
  const curR = maxRPx * (0.14 + eased * 0.86);
  const el = normalizeElementFilter(anim.element);
  const pal = getElementFilterPalette(el);
  const weightScale = anim.accents?.heavyCaliber ? 1.35 : 1.0;

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Outer 360-degree expanding shockwave ring with obsidian halo
  ctx.beginPath();
  ctx.arc(0, 0, curR, 0, Math.PI * 2);
  strokeWithObsidianHalo(ctx, pal.bright, 3.0 * weightScale, 0.94 * fade);

  if (el === "kinetic") {
    // Concussive HE smoke + seismic dust wave
    ctx.beginPath();
    ctx.arc(0, 0, curR * 0.72, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.gunsmokeSoot.primary, 3.6 * weightScale, 0.80 * fade);
  } else {
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(0, 0, curR * 0.74, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, pal.accent, 2.0 * weightScale, 0.76 * fade);
    ctx.setLineDash([]);
  }

  // Radial particulate motes / embers / spores / splinters expanding outward
  const moteCount = el === "shrapnel" ? 10 : 12;
  ctx.fillStyle = pal.core;
  for (let i = 0; i < moteCount; i++) {
    const a = (i / moteCount) * Math.PI * 2 + eased * 0.4;
    const dist = curR * (0.62 + (i % 3) * 0.14);
    ctx.globalAlpha = 0.78 * fade;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.2 + (i % 2) * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  drawImpactAttackAccents(ctx, sc.x, sc.y, Math.max(16, maxRPx * 0.45), t, anim.accents);
}

function drawMeleeClashOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "melee_clash" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const fromRPx = toBaseRadiusPx(rc, anim.fromBaseRadiusInches);
  const toRPx = toBaseRadiusPx(rc, anim.toBaseRadiusInches);
  const baseAngle = Math.atan2(toSc.y - fromSc.y, toSc.x - fromSc.x);
  const env = computePunchEnvelope(t);
  const sweep = easeOutCubic(Math.min(1, t / 0.36));
  const outerTargetArcR = Math.max(22, toRPx * 1.45);
  const el = normalizeElementFilter(anim.element);
  const pal = getElementFilterPalette(el);
  const accents = anim.accents;
  const weightScale = accents?.heavyCaliber ? 1.35 : 1.0;
  const isCleaveSweep =
    anim.variant === "cleave_crescent" || Boolean(accents?.cleaveSweep);

  ctx.save();
  ctx.lineCap = "round";

  if (accents?.chainTether) {
    drawBarbedChainTether(ctx, fromSc.x, fromSc.y, toSc.x, toSc.y, t);
  }
  if (accents?.heavyCaliber) {
    drawHeavyOriginShockCollar(ctx, fromSc.x, fromSc.y, baseAngle, t);
  }

  const contactX = fromSc.x + (toSc.x - fromSc.x) * 0.68;
  const contactY = fromSc.y + (toSc.y - fromSc.y) * 0.68;

  if (isCleaveSweep) {
    // Wide ~130° (`±1.135 rad`) sweeping crescent cleave arc
    let spanHalf = 1.135;
    if (anim.extraTargets && anim.extraTargets.length > 0) {
      for (const et of anim.extraTargets) {
        const eSc = rc.worldToScreen(et.x, et.y);
        const diff = Math.abs(
          Math.atan2(
            Math.sin(Math.atan2(eSc.y - fromSc.y, eSc.x - fromSc.x) - baseAngle),
            Math.cos(Math.atan2(eSc.y - fromSc.y, eSc.x - fromSc.x) - baseAngle)
          )
        );
        spanHalf = Math.max(spanHalf, Math.min(Math.PI * 0.78, diff + 0.45));
      }
    }
    const arcR = Math.max(
      fromRPx + 12,
      outerTargetArcR,
      Math.hypot(toSc.x - fromSc.x, toSc.y - fromSc.y) * 0.88
    );
    const startA = baseAngle - spanHalf;
    const endA = startA + spanHalf * 2 * sweep;

    ctx.beginPath();
    ctx.arc(fromSc.x, fromSc.y, arcR, startA, endA);
    strokeWithObsidianHalo(
      ctx,
      el === "kinetic" ? GRIMDARK_FX_THEME.sharpIronSpark.core : pal.core,
      4.6 * weightScale,
      0.95 * env
    );

    ctx.globalAlpha = 0.94 * env;
    ctx.strokeStyle =
      el === "kinetic" ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember : pal.bright;
    ctx.lineWidth = 2.4 * weightScale;
    ctx.beginPath();
    ctx.arc(fromSc.x, fromSc.y, arcR + 2.6, startA, endA);
    ctx.stroke();
  } else {
    const span = anim.variant === "heavy_critical" ? 1.42 : 1.08;
    const startA = baseAngle - span * 0.5;
    const endA = startA + span * sweep;
    const arcR = Math.max(outerTargetArcR, fromRPx + 10);

    ctx.beginPath();
    ctx.arc(toSc.x, toSc.y, arcR, startA + Math.PI, endA + Math.PI);
    strokeWithObsidianHalo(
      ctx,
      anim.outcome === "miss"
        ? GRIMDARK_FX_THEME.sharpIronSpark.steel
        : el === "kinetic"
        ? GRIMDARK_FX_THEME.sharpIronSpark.core
        : pal.core,
      (anim.variant === "heavy_critical" ? 4.8 : 3.6) * weightScale,
      0.95 * env
    );

    if (anim.outcome === "hit") {
      ctx.globalAlpha = 0.88 * env;
      ctx.strokeStyle =
        el === "kinetic" ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember : pal.bright;
      ctx.lineWidth = 2.2 * weightScale;
      ctx.beginPath();
      ctx.arc(toSc.x, toSc.y, arcR + 2.4, startA + Math.PI, endA + Math.PI);
      ctx.stroke();
    }
  }

  if (anim.outcome === "hit") {
    if (anim.variant === "heavy_critical") {
      const sparkSpan = Math.max(16, 10 + sweep * outerTargetArcR * 0.95);
      ctx.beginPath();
      ctx.moveTo(contactX - sparkSpan, contactY - sparkSpan * 0.72);
      ctx.lineTo(contactX + sparkSpan, contactY + sparkSpan * 0.72);
      ctx.moveTo(contactX + sparkSpan * 0.72, contactY - sparkSpan);
      ctx.lineTo(contactX - sparkSpan * 0.72, contactY + sparkSpan);
      strokeWithObsidianHalo(ctx, pal.core, 3.4 * weightScale, 0.96 * env);

      ctx.beginPath();
      ctx.arc(contactX, contactY, 6 + sweep * outerTargetArcR * 0.9, 0, Math.PI * 2);
      strokeWithObsidianHalo(ctx, pal.bright, 2.6 * weightScale, 0.90 * env);
    } else {
      for (let i = 0; i < 6; i++) {
        const a = baseAngle + (i - 2.5) * 0.55;
        const s0 = 4;
        const s1 = 10 + sweep * Math.max(14, toRPx * 0.85);
        ctx.beginPath();
        ctx.moveTo(contactX + Math.cos(a) * s0, contactY + Math.sin(a) * s0);
        ctx.lineTo(contactX + Math.cos(a) * s1, contactY + Math.sin(a) * s1);
        strokeWithObsidianHalo(ctx, pal.accent, 2.3 * weightScale, 0.92 * env);
      }
    }

    drawImpactAttackAccents(ctx, contactX, contactY, toRPx, t, accents);
  } else {
    ctx.globalAlpha = 0.72 * env;
    ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.primary;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(contactX, contactY, 8 + sweep * 10, baseAngle - 0.9, baseAngle + 0.9);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

/**
 * Dedicated `~450ms` pre-cast Sin Siphon phase (`sin_siphon`):
 * High-contrast curved crimson-`abyssalPlum` siphon arcs with 3 staggered traveling
 * ember orbs pulling from each remote donor's base into a growing rotating occult
 * charge-halo on the spellcaster before the outbound spell launches.
 */
function drawSinSiphonOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "sin_siphon" }>,
  t: number
): void {
  const casterSc = rc.worldToScreen(anim.casterPos.x, anim.casterPos.y);
  const rPx = toBaseRadiusPx(rc, anim.casterBaseRadiusInches);
  const donors = anim.donorPositions;
  if (donors.length === 0) return;

  const arcEnvelope =
    t < 0.14
      ? easeOutCubic(t / 0.14)
      : t <= 0.84
      ? 1
      : clamp01(1 - (t - 0.84) / 0.16);

  ctx.save();
  ctx.lineCap = "round";

  for (let i = 0; i < donors.length; i++) {
    const dSc = rc.worldToScreen(donors[i].x, donors[i].y);
    const midX = (dSc.x + casterSc.x) * 0.5;
    const midY = (dSc.y + casterSc.y) * 0.5;
    const dx = casterSc.x - dSc.x;
    const dy = casterSc.y - dSc.y;
    const len = Math.max(10, Math.hypot(dx, dy));
    const sign = i % 2 === 0 ? 1 : -1;
    const bow = Math.min(48, Math.max(18, len * 0.25));
    const ctrlX = midX + (-dy / len) * sign * bow;
    const ctrlY = midY + (dx / len) * sign * bow;

    // Donor departure ring pulse
    const donorPulseR = Math.max(16, rPx * (1.0 + easeOutCubic(Math.min(1, t * 1.4)) * 0.75));
    ctx.beginPath();
    ctx.arc(dSc.x, dSc.y, donorPulseR, 0, Math.PI * 2);
    strokeWithObsidianHalo(
      ctx,
      GRIMDARK_FX_THEME.abyssalPlum.bright,
      2.2,
      0.78 * (1 - t * 0.65)
    );

    // Outer abyssalPlum siphon tether + inner crimson vein with obsidian backing
    ctx.beginPath();
    ctx.moveTo(dSc.x, dSc.y);
    ctx.quadraticCurveTo(ctrlX, ctrlY, casterSc.x, casterSc.y);
    strokeWithObsidianHalo(
      ctx,
      GRIMDARK_FX_THEME.abyssalPlum.bright,
      3.4,
      0.86 * arcEnvelope
    );

    ctx.globalAlpha = 0.9 * arcEnvelope;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.moveTo(dSc.x, dSc.y);
    ctx.quadraticCurveTo(ctrlX, ctrlY, casterSc.x, casterSc.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // 3 bright staggered traveling ember orbs racing from donor -> caster
    const orbStaggers = [0.0, 0.22, 0.44] as const;
    for (let k = 0; k < orbStaggers.length; k++) {
      const sFrac = orbStaggers[k];
      if (t < sFrac) continue;
      const localU = clamp01((t - sFrac) / (1 - sFrac));
      const u = easeOutQuad(localU);
      const inv = 1 - u;
      const ox = inv * inv * dSc.x + 2 * inv * u * ctrlX + u * u * casterSc.x;
      const oy = inv * inv * dSc.y + 2 * inv * u * ctrlY + u * u * casterSc.y;
      const orbR = k === 0 ? 5.6 : k === 1 ? 4.6 : 3.8;
      const orbAlpha =
        (localU < 0.12 ? localU / 0.12 : 1 - Math.max(0, localU - 0.85) / 0.15) *
        0.98;

      ctx.globalAlpha = orbAlpha * 0.9;
      ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
      ctx.beginPath();
      ctx.arc(ox, oy, orbR + 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = orbAlpha;
      ctx.fillStyle =
        k % 2 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial
          : GRIMDARK_FX_THEME.abyssalPlum.bright;
      ctx.beginPath();
      ctx.arc(ox, oy, orbR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
      ctx.beginPath();
      ctx.arc(ox, oy, orbR * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Growing occult charge-halo around caster peaking right as the spell launches (`t -> 1.0`)
  const chargeP = easeOutCubic(t);
  const haloR = Math.max(20, rPx * (0.95 + chargeP * 0.9));
  const haloAlpha = t < 0.15 ? (t / 0.15) * 0.9 : 0.94 * (1 - Math.max(0, t - 0.92) / 0.08);
  ctx.save();
  ctx.translate(casterSc.x, casterSc.y);
  ctx.rotate(chargeP * 1.4);

  ctx.globalAlpha = 0.28 * chargeP * haloAlpha;
  ctx.fillStyle = GRIMDARK_FX_THEME.abyssalPlum.pool;
  ctx.beginPath();
  ctx.arc(0, 0, haloR * 0.88, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, haloR, 0, Math.PI * 2);
  strokeWithObsidianHalo(
    ctx,
    GRIMDARK_FX_THEME.abyssalPlum.bright,
    3.0,
    haloAlpha
  );

  ctx.beginPath();
  ctx.arc(0, 0, haloR * 0.72, 0, Math.PI * 2);
  strokeWithObsidianHalo(
    ctx,
    GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial,
    2.0,
    haloAlpha * 0.9
  );
  ctx.restore();

  ctx.restore();
}

function drawOccultCastOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "occult_cast" }>,
  t: number
): void {
  const casterSc = rc.worldToScreen(anim.casterPos.x, anim.casterPos.y);
  const rPx = toBaseRadiusPx(rc, anim.casterBaseRadiusInches);
  const donors = anim.skipInlineDonorSiphon ? [] : anim.donorPositions ?? [];
  const hasDonors = donors.length > 0;
  const fade = computePunchEnvelope(t);
  const el = normalizeElementFilter(anim.element ?? "occult");
  const pal = getElementFilterPalette(el);
  const weightScale = anim.accents?.heavyCaliber ? 1.3 : 1.0;

  ctx.save();

  // 1. Converging crimson-ash siphon wisps from remote donors into caster (~80–90ms beat)
  if (hasDonors) {
    const wispT = clamp01(t / 0.24);
    const wispFade = 1 - Math.max(0, (t - 0.26) / 0.22);
    if (wispFade > 0) {
      for (let i = 0; i < donors.length; i++) {
        const dSc = rc.worldToScreen(donors[i].x, donors[i].y);
        const midX = (dSc.x + casterSc.x) * 0.5;
        const midY = (dSc.y + casterSc.y) * 0.5;
        const dx = casterSc.x - dSc.x;
        const dy = casterSc.y - dSc.y;
        const len = Math.max(8, Math.hypot(dx, dy));
        const sign = i % 2 === 0 ? 1 : -1;
        const ctrlX = midX + (-dy / len) * sign * Math.min(34, len * 0.22);
        const ctrlY = midY + (dx / len) * sign * Math.min(34, len * 0.22);

        ctx.globalAlpha = 0.80 * wispFade;
        ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
        ctx.lineWidth = 2.8;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(dSc.x, dSc.y);
        ctx.quadraticCurveTo(ctrlX, ctrlY, casterSc.x, casterSc.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const u = easeOutCubic(wispT);
        const inv = 1 - u;
        const wx = inv * inv * dSc.x + 2 * inv * u * ctrlX + u * u * casterSc.x;
        const wy = inv * inv * dSc.y + 2 * inv * u * ctrlY + u * u * casterSc.y;
        ctx.globalAlpha = 0.96 * wispFade;
        ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
        ctx.beginPath();
        ctx.arc(wx, wy, 4.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    }
  }

  // 2. Occult geometric sigil ring around caster (outside base rim)
  const sigilStart = hasDonors ? 0.14 : 0;
  if (t >= sigilStart) {
    const sigilT = clamp01((t - sigilStart) / (1 - sigilStart));
    const sigilR = Math.max(22, rPx * (1.2 + easeOutCubic(sigilT) * 0.65));
    ctx.save();
    ctx.translate(casterSc.x, casterSc.y);
    ctx.rotate(sigilT * 0.9);
    ctx.beginPath();
    ctx.arc(0, 0, sigilR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, pal.bright, 2.8 * weightScale, 0.92 * fade);

    ctx.globalAlpha = 0.86 * fade;
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 1.8;
    for (let tri = 0; tri < 2; tri++) {
      ctx.beginPath();
      for (let v = 0; v < 3; v++) {
        const a = (v / 3) * Math.PI * 2 + (tri * Math.PI) / 3;
        const px = Math.cos(a) * sigilR * 0.86;
        const py = Math.sin(a) * sigilR * 0.86;
        if (v === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. Targeted Non-Area Occult Lance & Trailing Ember Bolt + Target Arrival Sigil Flare
  const targets = anim.suppressOutboundHex ? [] : anim.targetPositions ?? [];
  const lanceStart = hasDonors ? 0.16 : 0.04;
  const lanceTravelSpan = hasDonors ? 0.42 : 0.48;
  if (targets.length > 0 && t >= lanceStart) {
    const lanceElapsed = t - lanceStart;
    const travelT = clamp01(lanceElapsed / lanceTravelSpan);
    const reach = easeOutQuad(travelT);
    const lanceFade = computePunchEnvelope(clamp01(lanceElapsed / (1 - lanceStart)));

    for (const tgt of targets) {
      const tSc = rc.worldToScreen(tgt.x, tgt.y);
      const dx = tSc.x - casterSc.x;
      const dy = tSc.y - casterSc.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= 3) continue;
      const ux = dx / dist;
      const uy = dy / dist;
      const nx = -uy;
      const ny = ux;

      const curX = casterSc.x + dx * reach;
      const curY = casterSc.y + dy * reach;

      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(casterSc.x, casterSc.y);
      ctx.lineTo(curX, curY);
      strokeWithObsidianHalo(ctx, pal.accent, 4.4 * weightScale, 0.94 * lanceFade);

      ctx.globalAlpha = 0.96 * lanceFade;
      ctx.strokeStyle = pal.bright;
      ctx.lineWidth = 2.2 * weightScale;
      ctx.beginPath();
      ctx.moveTo(casterSc.x, casterSc.y);
      ctx.lineTo(curX, curY);
      ctx.stroke();

      ctx.globalAlpha = 0.92 * lanceFade;
      ctx.strokeStyle = pal.core;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(casterSc.x, casterSc.y);
      ctx.lineTo(curX, curY);
      ctx.stroke();

      if (travelT < 0.98) {
        ctx.save();
        ctx.translate(curX, curY);
        ctx.rotate(Math.atan2(uy, ux));
        ctx.globalAlpha = 0.95 * lanceFade;
        ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
        ctx.beginPath();
        ctx.moveTo(11, 0);
        ctx.lineTo(-9, -6.5);
        ctx.lineTo(-4, 0);
        ctx.lineTo(-9, 6.5);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = pal.core;
        ctx.beginPath();
        ctx.moveTo(9, 0);
        ctx.lineTo(-7, -4.5);
        ctx.lineTo(-3, 0);
        ctx.lineTo(-7, 4.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        for (let e = 1; e <= 5; e++) {
          const frac = Math.max(0, reach - e * 0.09);
          const jitter = (e % 2 === 0 ? 1 : -1) * (3 + e * 1.1);
          const ex = casterSc.x + dx * frac + nx * jitter;
          const ey = casterSc.y + dy * frac + ny * jitter;
          ctx.globalAlpha = 0.88 * lanceFade;
          ctx.fillStyle = e % 2 === 0 ? pal.bright : pal.accent;
          ctx.beginPath();
          ctx.arc(ex, ey, 2.8 - e * 0.25, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (travelT >= 0.88) {
        const hitStart = lanceStart + lanceTravelSpan * 0.88;
        const hT = clamp01((t - hitStart) / Math.max(0.12, 1 - hitStart));
        const hFade = 1 - easeOutQuad(hT);
        const flareR = Math.max(24, rPx * (1.25 + easeOutCubic(hT) * 1.05));

        ctx.save();
        ctx.translate(tSc.x, tSc.y);
        ctx.rotate(-hT * 1.1);
        ctx.beginPath();
        ctx.arc(0, 0, flareR, 0, Math.PI * 2);
        strokeWithObsidianHalo(ctx, pal.bright, 3.2 * weightScale, 0.94 * hFade);

        ctx.beginPath();
        ctx.arc(0, 0, flareR * 0.72, 0, Math.PI * 2);
        strokeWithObsidianHalo(ctx, pal.accent, 2.2 * weightScale, 0.88 * hFade);

        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const r0 = flareR * 0.52;
          const r1 = flareR * 1.24;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
          ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
          strokeWithObsidianHalo(
            ctx,
            k % 2 === 0 ? pal.core : pal.accent,
            2.4 * weightScale,
            0.90 * hFade
          );
        }
        ctx.restore();

        drawImpactAttackAccents(ctx, tSc.x, tSc.y, rPx, hT, anim.accents);
      }
    }
  }
  ctx.restore();
}

function drawLiturgicalCommandOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "liturgical_command" }>,
  t: number
): void {
  const actorSc = rc.worldToScreen(anim.actorPos.x, anim.actorPos.y);
  const rPx = toBaseRadiusPx(rc, anim.actorBaseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

  ctx.save();
  // Tarnished-gold geometric rosette ripple around acting model
  ctx.save();
  ctx.translate(actorSc.x, actorSc.y);
  const rosetteR = rPx * (1.05 + eased * 1.15);

  ctx.globalAlpha = 0.9 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, rosetteR, 0, Math.PI * 2);
  ctx.stroke();

  // 8-point geometric liturgical rosette star + inner halo
  ctx.globalAlpha = 0.8 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.primary;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + eased * 0.2;
    const rad = i % 2 === 0 ? rosetteR : rosetteR * 0.62;
    const px = Math.cos(a) * rad;
    const py = Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.stroke();

  ctx.globalAlpha = 0.55 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.primary;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, rosetteR * 0.68, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Warm brass command/benediction arcs to recipient unit(s)
  const recipients = anim.recipientPositions ?? [];
  for (const rec of recipients) {
    const recSc = rc.worldToScreen(rec.x, rec.y);
    const dx = recSc.x - actorSc.x;
    const dy = recSc.y - actorSc.y;
    const len = Math.hypot(dx, dy);
    if (len > 4) {
      const midX = (actorSc.x + recSc.x) * 0.5;
      const midY = (actorSc.y + recSc.y) * 0.5;
      const lift = Math.min(32, Math.max(10, len * 0.18));
      const ctrlX = midX + (-dy / len) * lift;
      const ctrlY = midY + (dx / len) * lift;

      ctx.globalAlpha = 0.84 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(actorSc.x, actorSc.y);
      ctx.quadraticCurveTo(ctrlX, ctrlY, recSc.x, recSc.y);
      ctx.stroke();
    }

    // Recipient benediction ring
    if (t >= 0.25) {
      const rT = clamp01((t - 0.25) / 0.75);
      ctx.globalAlpha = 0.88 * (1 - rT);
      ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(recSc.x, recSc.y, rPx * (0.8 + rT * 0.72), 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/* ============================================================================
 * M7F.2b Marker Economy, Survivability, Backlash & Hazard Over-Unit FX (16–22)
 * ========================================================================== */

function drawBloodOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "blood_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const isHeavyBurst = anim.variant === "bloodbath";
  const intensity = Math.max(1, Math.min(6, Math.round(anim.intensity ?? (isHeavyBurst ? 3 : 1))));
  const eased = easeOutCubic(t);
  const fade = computePunchEnvelope(t);

  let dirAngle = -Math.PI * 0.5;
  let hasDir = false;
  if (anim.fromPos) {
    const fSc = rc.worldToScreen(anim.fromPos.x, anim.fromPos.y);
    const dx = sc.x - fSc.x;
    const dy = sc.y - fSc.y;
    if (Math.hypot(dx, dy) > 2) {
      dirAngle = Math.atan2(dy, dx);
      hasDir = true;
    }
  }

  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.lineCap = "round";

  const innerStartR = rPx * 0.85;
  if (isHeavyBurst) {
    // Heavy 3-6 radial crimson arterial burst erupting outside base rim (out to 2.6x unitRadius, min 28px)
    const burstRays = Math.max(8, Math.min(12, 6 + intensity * 2));
    const maxOuterR = Math.max(28, rPx * (2.25 + intensity * 0.1));

    ctx.beginPath();
    ctx.arc(0, 0, innerStartR + eased * (maxOuterR - innerStartR) * 0.82, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial, 3.6, 0.94 * fade);

    for (let i = 0; i < burstRays; i++) {
      const a = (i / burstRays) * Math.PI * 2 + (i % 2) * 0.14;
      const rayScale = 0.78 + (i % 3) * 0.16;
      const r0 = innerStartR + eased * (rPx * 0.18);
      const r1 = innerStartR + eased * (maxOuterR - innerStartR) * rayScale;

      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      strokeWithObsidianHalo(
        ctx,
        i % 2 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.specular,
        i % 2 === 0 ? 3.4 : 2.6,
        0.95 * fade
      );

      ctx.globalAlpha = 0.95 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * (r1 + 2.5), Math.sin(a) * (r1 + 2.5), 4.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle =
        i % 3 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.specular
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * (r1 + 2.5), Math.sin(a) * (r1 + 2.5), 3.0 + (i % 2), 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Directional/radial droplets erupting cleanly outside unit rim (0.85x -> 1.9x–2.25x unitRadius, min 22px)
    const dropCount = intensity >= 2 ? 8 : 6;
    const maxOuterR = Math.max(22, rPx * (intensity >= 2 ? 2.25 : 1.9));
    for (let i = 0; i < dropCount; i++) {
      const spread = hasDir ? 1.35 : Math.PI * 2;
      const a = hasDir
        ? dirAngle + ((i / Math.max(1, dropCount - 1)) - 0.5) * spread
        : (i / dropCount) * Math.PI * 2 + 0.3;
      const d0 = innerStartR;
      const d1 = innerStartR + eased * (maxOuterR - innerStartR) * (0.76 + (i % 3) * 0.14);

      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * d0, Math.sin(a) * d0);
      ctx.lineTo(Math.cos(a) * d1, Math.sin(a) * d1);
      strokeWithObsidianHalo(
        ctx,
        i % 3 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.specular
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial,
        intensity >= 2 ? 3.2 : 2.6,
        0.92 * fade
      );

      ctx.globalAlpha = 0.94 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * d1, Math.sin(a) * d1, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle =
        i % 3 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.specular
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * d1, Math.sin(a) * d1, intensity >= 2 ? 3.0 : 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawInfectionOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "infection_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const outerR = Math.max(22, rPx * 2.1);
  const eased = easeOutCubic(t);
  const fade = computePunchEnvelope(t);
  const puffCount = (anim.intensity ?? 1) >= 2 ? 8 : 6;

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Expanding vivid toxic bile-chartreuse outer spore ring
  ctx.beginPath();
  ctx.arc(0, 0, rPx * 0.85 + eased * (outerR - rPx * 0.75), 0, Math.PI * 2);
  strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic, 3.0, 0.90 * fade);

  // Billowing bile-green/chartreuse spore puffs outside base rim
  for (let i = 0; i < puffCount; i++) {
    const a = (i / puffCount) * Math.PI * 2 + eased * 0.45;
    const dist = rPx * 0.85 + eased * (outerR - rPx * 0.65);
    const px = Math.cos(a) * dist;
    const py = Math.sin(a) * dist - eased * 8;
    const pr = Math.max(4.5, rPx * (0.32 + (i % 2) * 0.1) * (1 - t * 0.2));

    ctx.globalAlpha = 0.64 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.haze;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.94 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.brightCore;
    ctx.beginPath();
    ctx.arc(px * 0.88, py - 1.5, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawSinOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "sin_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const outerR = Math.max(22, rPx * 2.0);
  const eased = easeOutCubic(t);
  const fade = computePunchEnvelope(t);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "ember_gain") {
    ctx.beginPath();
    ctx.arc(0, 0, rPx * 0.9 + eased * (outerR - rPx * 0.8), 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember, 3.0, 0.92 * fade);

    ctx.globalAlpha = 0.8 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(16, rPx * (0.95 + eased * 0.42)), 0, Math.PI * 2);
    ctx.stroke();

    const moteCount = Math.min(10, 5 + Math.max(1, anim.intensity ?? 1) * 2);
    for (let i = 0; i < moteCount; i++) {
      const frac = i / moteCount;
      const sway = Math.sin(t * Math.PI * 4 + i * 1.4) * 3.8;
      const mx = (frac - 0.5) * Math.max(26, rPx * 2.0) + sway;
      const my = -rPx * 0.25 - eased * (Math.max(22, rPx * 1.65) + (i % 3) * 6);

      ctx.globalAlpha = 0.95 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
      ctx.beginPath();
      ctx.arc(mx, my, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.hotCore
          : GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember;
      ctx.beginPath();
      ctx.arc(mx, my, 2.8 + (i % 2) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const ringR = Math.max(22, rPx * (1.6 - eased * 0.45));
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sharpIronSpark.steel, 3.4, 0.88 * fade);

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + eased * 0.4;
      const dist = rPx * 0.9 + eased * (outerR - rPx * 0.7);
      const px = Math.cos(a) * dist;
      const py = Math.sin(a) * dist - eased * 6;
      ctx.globalAlpha = 0.72 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3.5, rPx * 0.28 * (1 - t * 0.3)), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawBlessingCleanseOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "blessing_cleanse_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const outerR = Math.max(22, rPx * 1.95);
  const eased = easeOutCubic(t);
  const fade = computePunchEnvelope(t);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "blessing_glint") {
    const starY = -rPx * 0.85 - eased * (Math.max(18, rPx * 0.9));
    const starSpan = Math.max(11, rPx * (0.72 + Math.sin(t * Math.PI) * 0.35));

    ctx.globalAlpha = 0.65 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.tarnishedBrass.glow;
    ctx.beginPath();
    ctx.arc(0, starY, starSpan * 0.82, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rad = i % 2 === 0 ? starSpan : starSpan * 0.28;
      const px = Math.cos(a) * rad;
      const py = starY + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.globalAlpha = 0.95 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.fill();
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.boneIvoryGlint.glint, 2.0, 0.96 * fade);

    ctx.beginPath();
    ctx.arc(0, 0, rPx * 0.95 + eased * (outerR - rPx * 0.85), 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.tarnishedBrass.bright, 2.8, 0.86 * fade);
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, rPx * 0.9 + eased * (outerR - rPx * 0.8), 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.boneIvoryGlint.glint, 2.6, 0.84 * fade);

    const moteCount = 8;
    for (let i = 0; i < moteCount; i++) {
      const a = (i / moteCount) * Math.PI * 2 + eased * 0.7;
      const rad = Math.max(14, rPx * (0.85 + (i % 2) * 0.25));
      const mx = Math.cos(a) * rad;
      const my = Math.sin(a) * rad * 0.55 - eased * (Math.max(22, rPx * 1.55) + (i % 3) * 5);
      ctx.globalAlpha = 0.94 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
      ctx.beginPath();
      ctx.arc(mx, my, 4.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.boneIvoryGlint.glint
          : GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.beginPath();
      ctx.arc(mx, my, 2.8 + (i % 2) * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawSurvivabilityOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "survivability_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const outerR = Math.max(22, rPx * 2.15);
  const eased = easeOutCubic(t);
  const fade = computePunchEnvelope(t);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "armour_deflect") {
    let incAngle = -Math.PI * 0.75;
    if (anim.fromPos) {
      const fSc = rc.worldToScreen(anim.fromPos.x, anim.fromPos.y);
      const dx = fSc.x - sc.x;
      const dy = fSc.y - sc.y;
      if (Math.hypot(dx, dy) > 2) {
        incAngle = Math.atan2(dy, dx);
      }
    }
    const rimDist = Math.max(12, rPx * 1.05);
    const rx = Math.cos(incAngle) * rimDist;
    const ry = Math.sin(incAngle) * rimDist;

    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(incAngle);

    // High-contrast two-layer steel ricochet chevron outside rim
    const chev = Math.max(10, rPx * 0.72);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(chev * 0.5, -chev * 0.8);
    ctx.lineTo(-chev * 0.3, 0);
    ctx.lineTo(chev * 0.5, chev * 0.8);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sharpIronSpark.core, 3.6, 0.96 * fade);

    // Glancing metallic spark ticks extending out to outerR
    for (const sa of [-1.2, -0.58, 0.58, 1.2]) {
      const s0 = 4 + eased * 4;
      const s1 = 10 + eased * Math.max(16, outerR * 0.65);
      ctx.beginPath();
      ctx.moveTo(Math.cos(sa) * s0, Math.sin(sa) * s0);
      ctx.lineTo(Math.cos(sa) * s1, Math.sin(sa) * s1);
      strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sharpIronSpark.spark, 2.5, 0.92 * fade);
    }
    ctx.restore();
  } else {
    // Heraldic iron-and-brass shield emblem fracturing outward beyond base rim
    const shieldScale = Math.max(14, rPx * 0.95);

    if (t < 0.30) {
      const flashFade = 1 - t / 0.30;
      ctx.globalAlpha = 0.92 * flashFade;
      ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
      ctx.beginPath();
      ctx.moveTo(0, -shieldScale * 0.88);
      ctx.lineTo(shieldScale * 0.76, -shieldScale * 0.45);
      ctx.lineTo(shieldScale * 0.54, shieldScale * 0.44);
      ctx.lineTo(0, shieldScale * 0.94);
      ctx.lineTo(-shieldScale * 0.54, shieldScale * 0.44);
      ctx.lineTo(-shieldScale * 0.76, -shieldScale * 0.45);
      ctx.closePath();
      ctx.fill();
      strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.tarnishedBrass.bright, 3.0, 0.95 * flashFade);
    }

    // 5 tumbling fractured shield shards erupting from 0.85x to 2.2x unitRadius (min 22px)
    const shardAngles = [-2.4, -0.9, 0.25, 1.55, 2.65];
    for (let i = 0; i < shardAngles.length; i++) {
      const a = shardAngles[i];
      const dist = rPx * 0.85 + eased * (outerR - rPx * 0.65);
      const sx = Math.cos(a) * dist;
      const sy = Math.sin(a) * dist;
      const spin = a + eased * (i % 2 === 0 ? 2.0 : -2.0);
      const sz = Math.max(5.5, shieldScale * 0.38);

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(spin);
      ctx.beginPath();
      ctx.moveTo(-sz, -sz * 0.5);
      ctx.lineTo(sz * 0.95, -sz * 0.15);
      ctx.lineTo(sz * 0.2, sz * 0.9);
      ctx.closePath();
      ctx.globalAlpha = 0.94 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sharpIronSpark.steel
          : GRIMDARK_FX_THEME.tarnishedBrass.primary;
      ctx.fill();
      strokeWithObsidianHalo(
        ctx,
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sharpIronSpark.core
          : GRIMDARK_FX_THEME.tarnishedBrass.bright,
        2.2,
        0.95 * fade
      );
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(0, 0, rPx * 0.85 + eased * (outerR - rPx * 0.7), 0, Math.PI * 2);
    strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sharpIronSpark.spark, 2.8, 0.90 * fade);
  }

  ctx.restore();
}

function drawSetbackBacklashOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "setback_backlash_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

  ctx.save();

  if (anim.variant === "fumble_smoke") {
    // Acrid dark-soot misfire puff + sputter sparks
    ctx.translate(sc.x, sc.y);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + eased * 0.35;
      const dist = rPx * (0.35 + eased * 0.72);
      const px = Math.cos(a) * dist;
      const py = Math.sin(a) * dist - eased * 7;
      ctx.globalAlpha = 0.68 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.gunsmokeSoot.plume
          : GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3.5, rPx * 0.32 * (1 - t * 0.2)), 0, Math.PI * 2);
      ctx.fill();
    }

    // Sputter ember sparks
    ctx.strokeStyle = GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember;
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.45;
      const s0 = rPx * 0.35;
      const s1 = s0 + eased * (rPx * 0.78);
      ctx.globalAlpha = 0.88 * fade;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * s0, Math.sin(a) * s0);
      ctx.lineTo(Math.cos(a) * s1, Math.sin(a) * s1);
      ctx.stroke();
    }
  } else if (anim.variant === "iron_chain_pin") {
    // Crossed dark-iron chain bars clamping inward across target rim
    ctx.translate(sc.x, sc.y);
    const clampSpan = rPx * (1.35 - eased * 0.25);

    for (const angle of [Math.PI * 0.25, -Math.PI * 0.25]) {
      ctx.save();
      ctx.rotate(angle);
      // Dark iron backing bar
      ctx.globalAlpha = 0.9 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
      ctx.lineWidth = 5.0;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-clampSpan, 0);
      ctx.lineTo(clampSpan, 0);
      ctx.stroke();

      // Steel chain link segments
      ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.primary;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(-clampSpan, 0);
      ctx.lineTo(clampSpan, 0);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Iron clamp rim lock ring
    ctx.globalAlpha = 0.82 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.steel;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (1.12 - eased * 0.14), 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Jagged counter-arc connecting from -> to, or tight jagged self-burn halo when from === to
    const fromPt = anim.from ?? anim.worldPos;
    const toPt = anim.to ?? anim.worldPos;
    const fromSc = rc.worldToScreen(fromPt.x, fromPt.y);
    const toSc = rc.worldToScreen(toPt.x, toPt.y);
    const dx = toSc.x - fromSc.x;
    const dy = toSc.y - fromSc.y;
    const dist = Math.hypot(dx, dy);

    const primaryColor =
      anim.tone === "blight"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
        : anim.tone === "ember"
        ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
        : GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
    const secondaryColor =
      anim.tone === "blight"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.primary
        : anim.tone === "ember"
        ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.primary
        : GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;

    if (dist <= 4) {
      // Tight jagged self-burn halo around unit
      ctx.translate(toSc.x, toSc.y);
      const jagCount = 12;
      const baseR = rPx * (0.9 + eased * 0.35);
      ctx.globalAlpha = 0.92 * fade;
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      for (let i = 0; i <= jagCount; i++) {
        const a = (i / jagCount) * Math.PI * 2 + eased * 0.3;
        const rad = baseR + (i % 2 === 0 ? 4.5 : -2.5);
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    } else {
      // Jagged lightning-like backlash arc from -> to
      const nx = -dy / dist;
      const ny = dx / dist;
      const steps = 6;
      const reach = easeOutCubic(Math.min(1, t * 1.65));

      ctx.globalAlpha = 0.72 * fade;
      ctx.strokeStyle = secondaryColor;
      ctx.lineWidth = 4.2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(fromSc.x, fromSc.y);
      for (let i = 1; i <= steps; i++) {
        const frac = (i / steps) * reach;
        const jitter = i === steps ? 0 : (i % 2 === 0 ? 1 : -1) * Math.min(12, dist * 0.14);
        ctx.lineTo(
          fromSc.x + dx * frac + nx * jitter,
          fromSc.y + dy * frac + ny * jitter
        );
      }
      ctx.stroke();

      ctx.globalAlpha = 0.96 * fade;
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Impact ring at backlash recipient
      if (t >= 0.35) {
        const iT = clamp01((t - 0.35) / 0.65);
        ctx.globalAlpha = 0.88 * (1 - iT);
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(toSc.x, toSc.y, rPx * (0.7 + iT * 0.65), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function drawScenarioHazardOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "scenario_hazard_fx" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.worldPos.x, anim.worldPos.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

  ctx.save();

  if (anim.variant === "scenario_flare") {
    // Tarnished-brass beacon flare ring + optional handoff arc
    ctx.save();
    ctx.translate(sc.x, sc.y);
    const ringR = rPx * (0.95 + eased * 1.05);

    ctx.globalAlpha = 0.92 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Inner rising diamond beacon glint
    const dSpan = Math.max(6, rPx * 0.52);
    const liftY = -eased * (rPx * 0.55);
    ctx.globalAlpha = 0.9 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, liftY - dSpan);
    ctx.lineTo(dSpan * 0.65, liftY);
    ctx.lineTo(0, liftY + dSpan);
    ctx.lineTo(-dSpan * 0.65, liftY);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    if (anim.handoffFrom && anim.handoffTo) {
      const aSc = rc.worldToScreen(anim.handoffFrom.x, anim.handoffFrom.y);
      const bSc = rc.worldToScreen(anim.handoffTo.x, anim.handoffTo.y);
      const dx = bSc.x - aSc.x;
      const dy = bSc.y - aSc.y;
      const len = Math.hypot(dx, dy);
      if (len > 4) {
        const midX = (aSc.x + bSc.x) * 0.5 + (-dy / len) * Math.min(28, len * 0.22);
        const midY = (aSc.y + bSc.y) * 0.5 + (dx / len) * Math.min(28, len * 0.22);
        ctx.globalAlpha = 0.86 * fade;
        ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(aSc.x, aSc.y);
        ctx.quadraticCurveTo(midX, midY, bSc.x, bSc.y);
        ctx.stroke();

        // Moving beacon orb along quadratic handoff arc
        const u = eased;
        const inv = 1 - u;
        const ox = inv * inv * aSc.x + 2 * inv * u * midX + u * u * bSc.x;
        const oy = inv * inv * aSc.y + 2 * inv * u * midY + u * u * bSc.y;
        ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
        ctx.beginPath();
        ctx.arc(ox, oy, 3.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (anim.variant === "cache_splinter_pop") {
    // Timber-and-brass splinter burst at standalone world-coord
    ctx.translate(sc.x, sc.y);
    ctx.globalAlpha = 0.85 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.65 + eased * 1.05), 0, Math.PI * 2);
    ctx.stroke();

    const shardCount = 8;
    ctx.lineCap = "round";
    for (let i = 0; i < shardCount; i++) {
      const a = (i / shardCount) * Math.PI * 2 + 0.2;
      const d0 = rPx * 0.25 + eased * (rPx * 0.45);
      const d1 = d0 + 6 + eased * (rPx * 0.65);
      ctx.globalAlpha = 0.92 * fade;
      ctx.strokeStyle =
        i % 3 === 0
          ? GRIMDARK_FX_THEME.tarnishedBrass.primary
          : i % 2 === 0
          ? GRIMDARK_FX_THEME.gravelEarthDust.ochre
          : GRIMDARK_FX_THEME.gravelEarthDust.mud;
      ctx.lineWidth = i % 3 === 0 ? 2.0 : 2.8;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * d0, Math.sin(a) * d0);
      ctx.lineTo(Math.cos(a) * d1, Math.sin(a) * d1);
      ctx.stroke();
    }
  } else if (anim.variant === "volatile_ichor_splash") {
    // Boiling dark-crimson/violet eruption & splash droplets
    ctx.translate(sc.x, sc.y);
    const ringR = rPx * (0.75 + eased * 0.95);

    ctx.globalAlpha = 0.9 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.abyssalPlum.bright;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + eased * 0.35;
      const dist = rPx * (0.4 + eased * (0.85 + (i % 2) * 0.25));
      const arcLift = Math.sin(t * Math.PI) * (7 + (i % 3) * 3);
      const dx = Math.cos(a) * dist;
      const dy = Math.sin(a) * dist - arcLift;

      ctx.globalAlpha = 0.92 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.abyssalPlum.violet
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
      ctx.beginPath();
      ctx.arc(dx, dy, 2.5 + (i % 2) * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Snapping barbed-wire / red-hot ember sparks
    ctx.translate(sc.x, sc.y);
    const sparkColor =
      anim.hazardTone === "gas"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
        : anim.hazardTone === "fire"
        ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.flare
        : GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember;

    // Snapping wire-arc barbs around rim
    ctx.globalAlpha = 0.88 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.steel;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.92 + eased * 0.32), -0.6, Math.PI * 1.25);
    ctx.stroke();

    // Red-hot / hazard ember sparks snapping outward
    ctx.lineCap = "round";
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + eased * 0.3;
      const r0 = rPx * 0.55;
      const r1 = r0 + eased * (rPx * 0.82);
      ctx.globalAlpha = 0.94 * fade;
      ctx.strokeStyle =
        i % 2 === 0 ? sparkColor : GRIMDARK_FX_THEME.sharpIronSpark.spark;
      ctx.lineWidth = i % 2 === 0 ? 2.1 : 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawFloatingCalloutOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "floating_callout" }>,
  t: number
): void {
  const sc = rc.worldToScreen(anim.x, anim.y);
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
  const stackIdx = Math.max(0, Math.min(2, Math.trunc(anim.stackIndex ?? 0)));

  // Pop scale 1.28 -> 1.0 over first ~140ms (first 15% of 920ms), float up 26px, hold alpha=1 through 65%
  const popT = clamp01(t / 0.15);
  const scale = t < 0.15 ? 1.28 - 0.28 * easeOutCubic(popT) : 1.0;
  const floatY = easeOutCubic(t) * 26;
  const alpha = t <= 0.65 ? 1.0 : clamp01(1 - (t - 0.65) / 0.35);

  const baseLiftPx =
    anim.tone === "teleport"
      ? Math.max(
          rPx + 14,
          computeScaledFxOuterRadiusPx(
            resolveAnimRadiusInches(anim),
            rc.pxPerInch,
            5.2,
            76
          ) + 10
        )
      : rPx + 10;
  const cx = sc.x;
  const rawCy = sc.y - (baseLiftPx + stackIdx * 20) - floatY;
  const cy = anim.tone === "teleport" ? Math.max(18, rawCy) : rawCy;
  const borderCol = GRIMDARK_FX_THEME.calloutBorder[anim.tone];
  const fgCol = GRIMDARK_FX_THEME.calloutFg[anim.tone];

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  if (typeof ctx.scale === "function") {
    ctx.scale(scale, scale);
  }

  ctx.font = "800 12.5px 'Segoe UI Condensed', 'Arial Narrow', 'Segoe UI', system-ui, sans-serif";
  const textW =
    typeof ctx.measureText === "function"
      ? ctx.measureText(anim.label).width
      : anim.label.length * 7;
  const padX = 8;
  const pillW = Math.max(36, textW + padX * 2);
  const pillH = 20;

  // Compact dark-iron pill with 1.5px high-contrast GRIMDARK_FX_THEME border
  ctx.fillStyle = GRIMDARK_FX_THEME.contrastBacking.calloutPillBg;
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1.5;
  if (typeof ctx.arcTo === "function") {
    roundRectPath(ctx, -pillW * 0.5, -pillH * 0.5, pillW, pillH, 6);
  } else {
    ctx.beginPath();
    ctx.moveTo(-pillW * 0.5, -pillH * 0.5);
    ctx.lineTo(pillW * 0.5, -pillH * 0.5);
    ctx.lineTo(pillW * 0.5, pillH * 0.5);
    ctx.lineTo(-pillW * 0.5, pillH * 0.5);
    ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();

  // Crisp bold condensed typography with dark text-shadow
  ctx.shadowColor = "rgba(0, 0, 0, 0.92)";
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = fgCol;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(anim.label, 0, 0.5);

  ctx.restore();
}

/**
 * Bucket 4 (`over_unit_fx`): rendered ABOVE unit tokens & roofs,
 * strictly BELOW `labelDecollision.ts` screen-space pills and DOM overlays.
 */
export function drawOverUnitFxAnimations(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  animations: readonly ActiveCanvasAnimation[],
  nowMs: number
): void {
  if (animations.length === 0) return;

  const callouts: Array<{
    anim: Extract<ActiveCanvasAnimation, { kind: "floating_callout" }>;
    t: number;
  }> = [];

  for (const anim of animations) {
    if (anim.durationMs <= 0) continue;
    const endMs = getAnimationEndMs(anim);
    if (nowMs >= endMs) continue;

    // Pre-impact hold for delayed OoA decals: keep subtle token silhouette in unit's side palette until startMs
    if (nowMs < anim.startMs) {
      if (
        anim.kind === "posture_presence" &&
        anim.variant === "ooa_decal" &&
        (anim.delayMs ?? 0) > 0
      ) {
        drawPreImpactOoATokenSilhouette(rc, ctx, anim);
      }
      continue;
    }

    // Active over_unit_fx burst finishes at startMs + durationMs (lingering ground decals finish at endMs)
    if (nowMs >= anim.startMs + anim.durationMs) {
      continue;
    }

    const t = clamp01((nowMs - anim.startMs) / anim.durationMs);

    if (anim.kind === "floating_callout") {
      callouts.push({ anim, t });
      continue;
    }
    if (anim.kind === "marker_badge_pop") {
      continue;
    }

    if (anim.kind === "impact_lunge" && anim.variant === "charge_bump") {
      const endPos = anim.waypoints[anim.waypoints.length - 1];
      if (endPos) {
        drawChargeImpactRing(
          rc,
          ctx,
          endPos,
          anim.targetWorld,
          t,
          resolveAnimRadiusInches(anim)
        );
      }
    } else if (anim.kind === "airborne_arc" && anim.heavyLanding && t >= 0.7) {
      const hitT = clamp01((t - 0.7) / 0.3);
      const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
      const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches, anim.unitRadiusInches);
      ctx.save();
      ctx.beginPath();
      ctx.arc(toSc.x, toSc.y, Math.max(22, rPx * (0.9 + hitT * 1.1)), 0, Math.PI * 2);
      strokeWithObsidianHalo(ctx, GRIMDARK_FX_THEME.sharpIronSpark.spark, 2.8, 0.88 * (1 - hitT));
      ctx.restore();
    } else if (anim.kind === "void_blink_swap") {
      drawVoidBlinkSwapOverFx(rc, ctx, anim, t);
    } else if (
      anim.kind === "forced_skid_yank" &&
      anim.mode === "pull" &&
      anim.actorWorld
    ) {
      drawChainYankTether(rc, ctx, anim.actorWorld, anim.from, anim.to, t);
    } else if (anim.kind === "stealth_fortify") {
      drawStealthFortifyOverFx(rc, ctx, anim, t);
    } else if (
      anim.kind === "posture_presence" &&
      anim.variant === "ooa_decal"
    ) {
      drawOoAOverUnitSkullAndShockwave(
        rc,
        ctx,
        anim.worldPos,
        t,
        anim.baseRadiusInches,
        anim.unitRadiusInches
      );
    } else if (
      anim.kind === "posture_presence" &&
      (anim.variant === "infiltrator_unveil" || anim.variant === "deploy_pulse")
    ) {
      drawDeployPresenceOverFx(
        rc,
        ctx,
        anim.worldPos,
        anim.variant,
        t,
        resolveAnimRadiusInches(anim)
      );
    } else if (anim.kind === "ballistic_tracer") {
      drawBallisticTracerOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "stream_cone") {
      drawStreamConeOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "piercing_beam") {
      drawPiercingBeamOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "lobbed_blast") {
      drawLobbedBlastOverFx(rc, ctx, anim, nowMs);
    } else if (anim.kind === "origin_nova") {
      drawOriginNovaOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "melee_clash") {
      drawMeleeClashOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "sin_siphon") {
      drawSinSiphonOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "occult_cast") {
      drawOccultCastOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "liturgical_command") {
      drawLiturgicalCommandOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "blood_fx") {
      drawBloodOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "infection_fx") {
      drawInfectionOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "sin_fx") {
      drawSinOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "blessing_cleanse_fx") {
      drawBlessingCleanseOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "survivability_fx") {
      drawSurvivabilityOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "setback_backlash_fx") {
      drawSetbackBacklashOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "scenario_hazard_fx") {
      drawScenarioHazardOverFx(rc, ctx, anim, t);
    }
  }

  // Final over_unit_fx pass: compact rising micro-callouts float strictly above all vector bursts & roofs
  for (const item of callouts) {
    drawFloatingCalloutOverFx(rc, ctx, item.anim, item.t);
  }
}
