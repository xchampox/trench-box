/**
 * Rules-agnostic 2.5D vector FX renderer consuming strictly `GRIMDARK_FX_THEME` (`M7F.1`).
 *
 * Draws two explicit render buckets:
 * 1. `drawGroundDecalAnimations`: above terrain floors / below unit tokens.
 * 2. `drawOverUnitFxAnimations`: above unit tokens & roofs / strictly below screen-space pills & DOM overlays.
 *
 * Strictly zero faction, item, spell, ability, status, or scenario IDs.
 */

import { GRIMDARK_FX_THEME } from "./canvasTheme";
import type { CanvasRenderContext } from "./canvasTypes";
import {
  clamp01,
  easeOutCubic,
  easeOutQuad,
  samplePolyline3D,
  type ActiveCanvasAnimation,
  type Point3D,
} from "./canvasAnimations";

function toBaseRadiusPx(
  rc: CanvasRenderContext,
  baseRadiusInches?: number
): number {
  const inches =
    typeof baseRadiusInches === "number" &&
    Number.isFinite(baseRadiusInches) &&
    baseRadiusInches > 0.1
      ? baseRadiusInches
      : 0.63; // ~32mm standard base radius
  return Math.max(6, inches * rc.pxPerInch);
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
  baseRadiusInches?: number
): void {
  const sc = rc.worldToScreen(worldPos.x, worldPos.y);
  const rPx = toBaseRadiusPx(rc, baseRadiusInches);
  // Hold crisp visibility through first 45%, then fade cleanly
  const fade = t < 0.45 ? 1 : clamp01(1 - (t - 0.45) / 0.55);
  const expand = easeOutCubic(Math.min(1, t * 2.2));

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Ash & dark crimson ground splatter disc
  ctx.globalAlpha = 0.55 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.plume;
  ctx.beginPath();
  ctx.arc(0, 0, rPx * (0.85 + expand * 0.32), 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.72 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, rPx * (0.9 + expand * 0.4), 0, Math.PI * 2);
  ctx.stroke();

  // Subtle grimdark crimson splatter ticks
  ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.mist;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.4;
    const dist = rPx * (0.65 + expand * 0.42 + (i % 2) * 0.16);
    ctx.beginPath();
    ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.2 + (i % 2), 0, Math.PI * 2);
    ctx.fill();
  }

  // Iron cross & bone-ivory skull emblem
  const crossSpan = Math.max(6, rPx * 0.58);
  ctx.globalAlpha = 0.88 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-crossSpan, -crossSpan);
  ctx.lineTo(crossSpan, crossSpan);
  ctx.moveTo(crossSpan, -crossSpan);
  ctx.lineTo(-crossSpan, crossSpan);
  ctx.stroke();

  ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.primary;
  ctx.font = `${Math.max(11, Math.round(rPx * 0.85))}px 'Segoe UI Emoji', 'Segoe UI Symbol', sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("☠", 0, 0);

  ctx.restore();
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
    const rawT = (nowMs - anim.startMs) / anim.durationMs;
    if (rawT < 0 || rawT >= 1) continue;
    const t = clamp01(rawT);

    if (anim.kind === "ground_slide") {
      drawPolylineDustTicks(rc, ctx, anim.waypoints, t);
    } else if (
      anim.kind === "impact_lunge" &&
      anim.variant === "trample_wake"
    ) {
      drawTrampleGroundWake(
        rc,
        ctx,
        anim.from,
        anim.to,
        t,
        anim.baseRadiusInches
      );
    } else if (anim.kind === "airborne_arc") {
      drawAirborneGroundShadowAndLanding(
        rc,
        ctx,
        anim.from,
        anim.to,
        t,
        Boolean(anim.heavyLanding),
        anim.baseRadiusInches
      );
    } else if (anim.kind === "forced_skid_yank") {
      drawForcedSkidDirtGouge(
        rc,
        ctx,
        anim.from,
        anim.to,
        t,
        anim.baseRadiusInches
      );
    } else if (
      anim.kind === "posture_presence" &&
      anim.variant === "down_shudder"
    ) {
      drawDownDustPuff(rc, ctx, anim.worldPos, t, anim.baseRadiusInches);
    } else if (
      anim.kind === "posture_presence" &&
      anim.variant === "ooa_decal"
    ) {
      drawStandaloneOoADecal(rc, ctx, anim.worldPos, t, anim.baseRadiusInches);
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const fade = 1 - easeOutQuad(t);

  ctx.save();
  // Fading dark-ash occult afterimage disc at origin
  ctx.globalAlpha = 0.65 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.plume;
  ctx.beginPath();
  ctx.arc(fromSc.x, fromSc.y, rPx * (1 - t * 0.28), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.primary;
  ctx.lineWidth = 1.8;
  ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Arrival rift ring at destination
  if (!anim.vanishOnly) {
    const ringR = rPx * (1.28 - easeOutCubic(t) * 0.32);
    ctx.globalAlpha = 0.85 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(toSc.x, toSc.y, ringR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 0.55 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(toSc.x, toSc.y, rPx * (0.75 + easeOutCubic(t) * 0.55), 0, Math.PI * 2);
    ctx.stroke();
  }

  // Twin opposing curved swap arcs connecting A <-> B
  if (anim.partnerFrom && anim.partnerTo) {
    const pFromSc = rc.worldToScreen(anim.partnerFrom.x, anim.partnerFrom.y);
    const pToSc = rc.worldToScreen(anim.partnerTo.x, anim.partnerTo.y);

    // Partner origin afterimage + arrival ring
    ctx.globalAlpha = 0.6 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.plume;
    ctx.beginPath();
    ctx.arc(pFromSc.x, pFromSc.y, rPx * (1 - t * 0.28), 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.85 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(pToSc.x, pToSc.y, rPx * (1.25 - easeOutCubic(t) * 0.3), 0, Math.PI * 2);
    ctx.stroke();

    const midX = (fromSc.x + toSc.x) * 0.5;
    const midY = (fromSc.y + toSc.y) * 0.5;
    const dx = toSc.x - fromSc.x;
    const dy = toSc.y - fromSc.y;
    const len = Math.max(12, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;
    const bulge = Math.min(48, Math.max(16, len * 0.26));

    // Arc 1: A -> B (curved +normal)
    ctx.globalAlpha = 0.82 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(fromSc.x, fromSc.y);
    ctx.quadraticCurveTo(
      midX + nx * bulge,
      midY + ny * bulge,
      toSc.x,
      toSc.y
    );
    ctx.stroke();

    // Arc 2: B -> A (curved -normal)
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.primary;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(pFromSc.x, pFromSc.y);
    ctx.quadraticCurveTo(
      midX - nx * bulge,
      midY - ny * bulge,
      pToSc.x,
      pToSc.y
    );
    ctx.stroke();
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

  for (const anim of animations) {
    if (anim.durationMs <= 0) continue;
    const rawT = (nowMs - anim.startMs) / anim.durationMs;
    if (rawT < 0 || rawT >= 1) continue;
    const t = clamp01(rawT);

    if (anim.kind === "impact_lunge" && anim.variant === "charge_bump") {
      const endPos = anim.waypoints[anim.waypoints.length - 1];
      if (endPos) {
        drawChargeImpactRing(
          rc,
          ctx,
          endPos,
          anim.targetWorld,
          t,
          anim.baseRadiusInches
        );
      }
    } else if (anim.kind === "airborne_arc" && anim.heavyLanding && t >= 0.7) {
      const hitT = clamp01((t - 0.7) / 0.3);
      const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
      const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
      ctx.save();
      ctx.globalAlpha = 0.82 * (1 - hitT);
      ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(toSc.x, toSc.y, rPx * (0.8 + hitT * 0.9), 0, Math.PI * 2);
      ctx.stroke();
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
      (anim.variant === "infiltrator_unveil" || anim.variant === "deploy_pulse")
    ) {
      drawDeployPresenceOverFx(
        rc,
        ctx,
        anim.worldPos,
        anim.variant,
        t,
        anim.baseRadiusInches
      );
    }
  }
}
