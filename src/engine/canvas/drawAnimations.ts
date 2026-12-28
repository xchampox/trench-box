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
import type { CanvasRenderContext } from "./canvasTypes";
import {
  clamp01,
  easeOutCubic,
  easeOutQuad,
  getAnimationEndMs,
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
  if (anim.outcome !== "miss" || t < 0.42) return;
  const kickT = clamp01((t - 0.42) / 0.58);
  const fade = 1 - easeOutQuad(kickT);
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const toSc = rc.worldToScreen(anim.to.x, anim.to.y);
  const tgtRPx = toBaseRadiusPx(rc, anim.toBaseRadiusInches);
  const missSc = computeMissDeflectedScreenPoint(fromSc, toSc, tgtRPx);

  ctx.save();
  ctx.globalAlpha = 0.62 * fade;
  ctx.fillStyle = GRIMDARK_FX_THEME.gravelEarthDust.cloud;
  ctx.beginPath();
  ctx.arc(missSc.x, missSc.y, 3 + kickT * 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.72 * fade;
  ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(missSc.x, missSc.y, 4 + kickT * 11, 0, Math.PI * 2);
  ctx.stroke();

  // Small gravel debris flecks
  ctx.fillStyle = GRIMDARK_FX_THEME.gravelEarthDust.mud;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.55;
    const d = 3 + kickT * 10;
    ctx.beginPath();
    ctx.arc(missSc.x + Math.cos(a) * d, missSc.y + Math.sin(a) * d, 1.6, 0, Math.PI * 2);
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

function drawLobbedBlastGroundDecal(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "lobbed_blast" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const aimSc = rc.worldToScreen(anim.aimPoint.x, anim.aimPoint.y);
  const landed = anim.landedPoint ?? anim.aimPoint;
  const landedSc = rc.worldToScreen(landed.x, landed.y);
  const hasScatterHop =
    Math.hypot(landed.x - anim.aimPoint.x, landed.y - anim.aimPoint.y) > 0.05;
  const blastRPx = Math.max(10, anim.blastRadiusInches * rc.pxPerInch);

  ctx.save();
  // Sliding ground shadow during projectile travel
  const drawShadow = (ax: number, ay: number, bx: number, by: number, segT: number): void => {
    const sx = ax + (bx - ax) * segT;
    const sy = ay + (by - ay) * segT;
    const lift = 4 * segT * (1 - segT);
    ctx.globalAlpha = 0.44 * (1 - lift * 0.3);
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
    ctx.beginPath();
    ctx.ellipse(sx, sy + 2, 5.5 - lift * 1.4, 3.6 - lift * 0.9, 0, 0, Math.PI * 2);
    ctx.fill();
  };

  if (anim.phase === "outbound_to_aim") {
    drawShadow(fromSc.x, fromSc.y, aimSc.x, aimSc.y, clamp01(t / 0.85));
    if (t >= 0.78) {
      const bT = clamp01((t - 0.78) / 0.22);
      ctx.globalAlpha = 0.65 * (1 - bT);
      ctx.strokeStyle = GRIMDARK_FX_THEME.gravelEarthDust.ochre;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(aimSc.x, aimSc.y, 4 + bT * 9, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  let detT = -1;
  if (anim.phase === "scatter_hop_and_detonate") {
    if (t < 0.38) {
      drawShadow(aimSc.x, aimSc.y, landedSc.x, landedSc.y, t / 0.38);
    } else {
      detT = clamp01((t - 0.38) / 0.62);
    }
  } else if (hasScatterHop) {
    if (t < 0.34) {
      drawShadow(fromSc.x, fromSc.y, aimSc.x, aimSc.y, t / 0.34);
    } else if (t < 0.52) {
      drawShadow(aimSc.x, aimSc.y, landedSc.x, landedSc.y, (t - 0.34) / 0.18);
    } else {
      detT = clamp01((t - 0.52) / 0.48);
    }
  } else {
    if (t < 0.44) {
      drawShadow(fromSc.x, fromSc.y, landedSc.x, landedSc.y, t / 0.44);
    } else {
      detT = clamp01((t - 0.44) / 0.56);
    }
  }

  if (detT >= 0) {
    const fade = 1 - easeOutQuad(detT);
    const expand = easeOutCubic(Math.min(1, detT * 1.6));
    const craterR = blastRPx * (0.45 + expand * 0.55);
    ctx.globalAlpha = 0.48 * fade;
    ctx.fillStyle =
      anim.element === "gas"
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
        : anim.element === "fire"
        ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.halo
        : GRIMDARK_FX_THEME.gunsmokeSoot.plume;
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, craterR, 0, Math.PI * 2);
    ctx.fill();

    // Inner scorched crater center
    ctx.globalAlpha = 0.55 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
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

  ctx.save();
  ctx.globalAlpha = 0.28 * fade;
  ctx.fillStyle =
    anim.element === "gas" || anim.element === "blight"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
      : anim.element === "hellfire"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.halo
      : GRIMDARK_FX_THEME.tarnishedBrass.glow;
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const isHeavyBurst = anim.variant === "bloodbath";
  const intensity = Math.max(1, Math.min(6, Math.round(anim.intensity ?? (isHeavyBurst ? 3 : 1))));
  const expand = easeOutCubic(Math.min(1, t * 1.8));
  const fade = t < 0.42 ? 1 : clamp01(1 - (t - 0.42) / 0.58);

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
    // Wider dark-crimson arterial pool decal beneath token
    const poolR = rPx * (1.05 + expand * (0.65 + intensity * 0.06));
    ctx.globalAlpha = 0.56 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.mist;
    ctx.beginPath();
    ctx.arc(0, 0, poolR, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.72 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, poolR * 0.92, 0, Math.PI * 2);
    ctx.stroke();

    const blotCount = Math.max(6, Math.min(10, 4 + intensity));
    ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
    for (let i = 0; i < blotCount; i++) {
      const a = (i / blotCount) * Math.PI * 2 + 0.35;
      const dist = poolR * (0.72 + (i % 3) * 0.16);
      ctx.globalAlpha = 0.65 * fade;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.6 + (i % 2) * 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Brief dark-crimson spatter settling near base
    const scaleBoost = intensity >= 2 ? 1.24 : 1.0;
    const spatterR = rPx * (0.78 + expand * 0.34) * scaleBoost;
    ctx.globalAlpha = 0.48 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.mist;
    ctx.beginPath();
    ctx.arc(
      hasDir ? Math.cos(dirAngle) * rPx * 0.25 : 0,
      hasDir ? Math.sin(dirAngle) * rPx * 0.25 : 0,
      spatterR * 0.68,
      0,
      Math.PI * 2
    );
    ctx.fill();

    const dropCount = intensity >= 2 ? 6 : 4;
    ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
    for (let i = 0; i < dropCount; i++) {
      const a = hasDir
        ? dirAngle + (i - (dropCount - 1) * 0.5) * 0.42
        : (i / dropCount) * Math.PI * 2 + 0.4;
      const dist = spatterR * (0.68 + (i % 2) * 0.28);
      ctx.globalAlpha = 0.62 * fade;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.0 + (i % 2) * 0.9, 0, Math.PI * 2);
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
    const t = clamp01((nowMs - anim.startMs) / anim.durationMs);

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
    } else if (anim.kind === "ballistic_tracer") {
      drawBallisticMissKickGround(rc, ctx, anim, t);
    } else if (anim.kind === "stream_cone") {
      drawStreamConeGroundWake(rc, ctx, anim, t);
    } else if (anim.kind === "lobbed_blast") {
      drawLobbedBlastGroundDecal(rc, ctx, anim, t);
    } else if (anim.kind === "origin_nova") {
      drawOriginNovaGroundDecal(rc, ctx, anim, t);
    } else if (anim.kind === "blood_fx") {
      drawBloodGroundDecal(rc, ctx, anim, t);
    } else if (anim.kind === "infection_fx") {
      drawInfectionGroundDecal(rc, ctx, anim, t);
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
  const muzzleX = fromSc.x + ux * Math.min(fromRPx * 0.9, dist * 0.35);
  const muzzleY = fromSc.y + uy * Math.min(fromRPx * 0.9, dist * 0.35);

  ctx.save();

  if (anim.variant === "shotgun_fan") {
    // Heavy muzzle smoke puff + tapered 5-pellet spread fan
    const puffFade = clamp01(1 - t / 0.55);
    if (puffFade > 0) {
      ctx.globalAlpha = 0.65 * puffFade;
      ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(muzzleX + ux * 5, muzzleY + uy * 5, 5 + (1 - puffFade) * 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.92 * puffFade;
      ctx.fillStyle = GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember;
      ctx.beginPath();
      ctx.arc(muzzleX, muzzleY, 4.5 * puffFade + 1.5, 0, Math.PI * 2);
      ctx.fill();
    }

    const fanAngles = [-0.17, -0.085, 0, 0.085, 0.17];
    const headFrac = easeOutQuad(Math.min(1, t / 0.72));
    const tailFrac = Math.max(0, headFrac - 0.42);
    const fade = 1 - Math.max(0, (t - 0.52) / 0.48);

    for (let i = 0; i < fanAngles.length; i++) {
      const a = Math.atan2(uy, ux) + fanAngles[i];
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const segDist = dist * (0.94 + (i % 2) * 0.06);
      const x0 = muzzleX + cos * (segDist * tailFrac);
      const y0 = muzzleY + sin * (segDist * tailFrac);
      const x1 = muzzleX + cos * (segDist * headFrac);
      const y1 = muzzleY + sin * (segDist * headFrac);

      ctx.globalAlpha = 0.88 * fade;
      ctx.strokeStyle =
        i === 2
          ? GRIMDARK_FX_THEME.boneIvoryGlint.glint
          : GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = i === 2 ? 2.2 : 1.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  } else {
    const streaks =
      anim.variant === "automatic_burst"
        ? [
            { delay: 0.0, lateral: -3.2 },
            { delay: 0.16, lateral: 2.8 },
            { delay: 0.32, lateral: -0.8 },
          ]
        : [{ delay: 0.0, lateral: 0 }];

    for (const s of streaks) {
      const localT = clamp01((t - s.delay) / (1 - s.delay));
      if (t < s.delay) continue;

      // Muzzle flash tick at start of each streak
      if (localT < 0.32) {
        const mf = 1 - localT / 0.32;
        ctx.globalAlpha = 0.92 * mf;
        ctx.fillStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
        ctx.beginPath();
        ctx.arc(muzzleX, muzzleY, 3 + mf * 3.5, 0, Math.PI * 2);
        ctx.fill();
      }

      const head = easeOutQuad(Math.min(1, localT / 0.68));
      const tail = Math.max(0, head - 0.38);
      const fade = 1 - Math.max(0, (localT - 0.58) / 0.42);
      const lx = nx * s.lateral;
      const ly = ny * s.lateral;
      const x0 = muzzleX + (toSc.x - muzzleX) * tail + lx * tail;
      const y0 = muzzleY + (toSc.y - muzzleY) * tail + ly * tail;
      const x1 = muzzleX + (toSc.x - muzzleX) * head + lx * head;
      const y1 = muzzleY + (toSc.y - muzzleY) * head + ly * head;

      // Outer tarnished-brass sheath
      ctx.globalAlpha = 0.72 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 3.2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      // Inner ivory-hot core
      ctx.globalAlpha = 0.96 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }

  // Impact spark on target rim for hits
  if (anim.outcome === "hit" && t >= 0.45) {
    const impT = clamp01((t - 0.45) / 0.55);
    const fade = 1 - easeOutQuad(impT);
    const rimX = toSc.x - ux * Math.min(toRPx * 0.65, dist * 0.25);
    const rimY = toSc.y - uy * Math.min(toRPx * 0.65, dist * 0.25);

    ctx.globalAlpha = 0.9 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(rimX, rimY, 3 + impT * 9, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + impT * 0.4;
      ctx.beginPath();
      ctx.moveTo(rimX + Math.cos(a) * 2.5, rimY + Math.sin(a) * 2.5);
      ctx.lineTo(rimX + Math.cos(a) * (6 + impT * 8), rimY + Math.sin(a) * (6 + impT * 8));
      ctx.stroke();
    }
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
  const dx = toSc.x - fromSc.x;
  const dy = toSc.y - fromSc.y;
  const len = Math.max(12, Math.hypot(dx, dy));
  const angle = Math.atan2(dy, dx);
  const halfAngle = anim.coneHalfAngleRad ?? 0.26;
  const startOffset = Math.min(fromRPx * 0.75, len * 0.25);
  const streamLen = Math.max(8, len - startOffset + toBaseRadiusPx(rc, anim.toBaseRadiusInches) * 0.65);

  const reach = easeOutCubic(Math.min(1, t / 0.55));
  const fade = t < 0.42 ? 1 : clamp01(1 - (t - 0.42) / 0.58);
  const curLen = streamLen * reach;
  const isGas = anim.element === "gas";

  ctx.save();
  ctx.translate(fromSc.x, fromSc.y);
  ctx.rotate(angle);

  // Outer billowing tapered cone
  ctx.globalAlpha = 0.52 * fade;
  ctx.fillStyle = isGas
    ? GRIMDARK_FX_THEME.oliveMiasmaSpore.primary
    : GRIMDARK_FX_THEME.sulfurCrimsonEmber.primary;
  ctx.beginPath();
  ctx.moveTo(startOffset, 0);
  ctx.lineTo(startOffset + curLen, -Math.tan(halfAngle) * curLen);
  ctx.arc(startOffset, 0, curLen, -halfAngle, halfAngle);
  ctx.closePath();
  ctx.fill();

  // Inner hot/toxic core stream
  ctx.globalAlpha = 0.76 * fade;
  ctx.fillStyle = isGas
    ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
    : GRIMDARK_FX_THEME.tarnishedBrass.bright;
  ctx.beginPath();
  ctx.moveTo(startOffset, 0);
  ctx.lineTo(startOffset + curLen * 0.82, -Math.tan(halfAngle * 0.48) * curLen * 0.82);
  ctx.arc(startOffset, 0, curLen * 0.82, -halfAngle * 0.48, halfAngle * 0.48);
  ctx.closePath();
  ctx.fill();

  // Billowing plume puffs along the cone
  const puffCount = 6;
  for (let i = 0; i < puffCount; i++) {
    const frac = (i + 1) / (puffCount + 0.5);
    const px = startOffset + curLen * frac;
    const spread = Math.tan(halfAngle) * curLen * frac * 0.45;
    const py = ((i % 2 === 0 ? 1 : -1) * spread) * (0.45 + 0.35 * Math.sin(t * 8 + i));
    const pr = Math.max(3, (3.5 + frac * Math.tan(halfAngle) * curLen * 0.55));
    ctx.globalAlpha = 0.62 * fade;
    ctx.fillStyle = isGas
      ? i % 2 === 0
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.spore
        : GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
      : i % 2 === 0
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
      : GRIMDARK_FX_THEME.sulfurCrimsonEmber.flare;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawPiercingBeamOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "piercing_beam" }>,
  t: number
): void {
  const fade = t < 0.35 ? 1 : clamp01(1 - (t - 0.35) / 0.65);
  const pulse = 1 + 0.25 * Math.sin(t * Math.PI * 6);
  const tone = anim.tone ?? "blight";
  const sheathColor =
    tone === "blight"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.primary
      : tone === "sulfur"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.flare
      : tone === "brass"
      ? GRIMDARK_FX_THEME.tarnishedBrass.primary
      : GRIMDARK_FX_THEME.sharpIronSpark.steel;
  const glowColor =
    tone === "blight"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
      : tone === "sulfur"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
      : tone === "brass"
      ? GRIMDARK_FX_THEME.tarnishedBrass.bright
      : GRIMDARK_FX_THEME.sharpIronSpark.primary;

  ctx.save();
  ctx.lineCap = "round";
  for (const seg of anim.segments) {
    const a = rc.worldToScreen(seg.from.x, seg.from.y);
    const b = rc.worldToScreen(seg.to.x, seg.to.y);

    // Outer pulsing sheath
    ctx.globalAlpha = 0.52 * fade;
    ctx.strokeStyle = sheathColor;
    ctx.lineWidth = 6.5 * pulse;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Mid energetic glow
    ctx.globalAlpha = 0.82 * fade;
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Razor-thin high-contrast 1mm core
    ctx.globalAlpha = 0.98 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Simultaneous contact rings on every pierced target base
  const ringExpand = easeOutCubic(t);
  for (const pt of anim.piercedTargets) {
    const sc = rc.worldToScreen(pt.pos.x, pt.pos.y);
    const rPx = toBaseRadiusPx(rc, pt.baseRadiusInches);
    ctx.globalAlpha = 0.9 * fade;
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(sc.x, sc.y, rPx * (0.75 + ringExpand * 0.6), 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 0.72 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(sc.x, sc.y, rPx * (0.45 + ringExpand * 0.35), 0, Math.PI * 2);
    ctx.stroke();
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
  dashedTrail = false
): void {
  const curX = ax + (bx - ax) * segT;
  const curY = ay + (by - ay) * segT - 4 * segT * (1 - segT) * peakHeightPx;
  const midX = (ax + bx) * 0.5;
  const midY = (ay + by) * 0.5 - peakHeightPx;

  ctx.save();
  ctx.globalAlpha = 0.68;
  ctx.strokeStyle = color;
  ctx.lineWidth = dashedTrail ? 1.8 : 2.2;
  if (dashedTrail) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.quadraticCurveTo(midX, midY, bx, by);
  ctx.stroke();
  if (dashedTrail) ctx.setLineDash([]);

  // Shell head glint
  ctx.globalAlpha = 0.96;
  ctx.fillStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
  ctx.beginPath();
  ctx.arc(curX, curY, 3.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

function drawLobbedBlastOverFx(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  anim: Extract<ActiveCanvasAnimation, { kind: "lobbed_blast" }>,
  t: number
): void {
  const fromSc = rc.worldToScreen(anim.from.x, anim.from.y);
  const aimSc = rc.worldToScreen(anim.aimPoint.x, anim.aimPoint.y);
  const landed = anim.landedPoint ?? anim.aimPoint;
  const landedSc = rc.worldToScreen(landed.x, landed.y);
  const hasScatterHop =
    Math.hypot(landed.x - anim.aimPoint.x, landed.y - anim.aimPoint.y) > 0.05;
  const blastRPx = Math.max(10, anim.blastRadiusInches * rc.pxPerInch);
  const arcColor =
    anim.element === "gas"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
      : anim.element === "fire"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
      : GRIMDARK_FX_THEME.tarnishedBrass.bright;

  const lobDist = Math.hypot(aimSc.x - fromSc.x, aimSc.y - fromSc.y);
  const lobPeak = Math.min(72, Math.max(22, lobDist * 0.24));
  const hopDist = Math.hypot(landedSc.x - aimSc.x, landedSc.y - aimSc.y);
  const hopPeak = Math.min(38, Math.max(14, hopDist * 0.28));

  if (anim.phase === "outbound_to_aim") {
    if (t < 0.85) {
      drawParabolicShellArc(
        ctx,
        fromSc.x,
        fromSc.y,
        aimSc.x,
        aimSc.y,
        clamp01(t / 0.85),
        lobPeak,
        arcColor,
        false
      );
    } else {
      // Ground bounce tick at P_0 while holding detonation for interactive deflection choice
      const bT = clamp01((t - 0.85) / 0.15);
      ctx.save();
      ctx.globalAlpha = 0.9 * (1 - bT * 0.45);
      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(aimSc.x, aimSc.y, 5 + bT * 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    return;
  }

  let detT = -1;
  if (anim.phase === "scatter_hop_and_detonate") {
    if (t < 0.38) {
      drawParabolicShellArc(
        ctx,
        aimSc.x,
        aimSc.y,
        landedSc.x,
        landedSc.y,
        t / 0.38,
        hopPeak,
        arcColor,
        true
      );
    } else {
      detT = clamp01((t - 0.38) / 0.62);
    }
  } else if (hasScatterHop) {
    if (t < 0.34) {
      drawParabolicShellArc(
        ctx,
        fromSc.x,
        fromSc.y,
        aimSc.x,
        aimSc.y,
        t / 0.34,
        lobPeak,
        arcColor,
        false
      );
    } else if (t < 0.52) {
      drawParabolicShellArc(
        ctx,
        aimSc.x,
        aimSc.y,
        landedSc.x,
        landedSc.y,
        (t - 0.34) / 0.18,
        hopPeak,
        arcColor,
        true
      );
    } else {
      detT = clamp01((t - 0.52) / 0.48);
    }
  } else {
    if (t < 0.44) {
      drawParabolicShellArc(
        ctx,
        fromSc.x,
        fromSc.y,
        landedSc.x,
        landedSc.y,
        t / 0.44,
        lobPeak,
        arcColor,
        false
      );
    } else {
      detT = clamp01((t - 0.44) / 0.56);
    }
  }

  if (detT < 0) return;

  const expand = easeOutCubic(detT);
  const fade = 1 - easeOutQuad(detT);
  const ringR = blastRPx * (0.22 + expand * 0.78);
  const primaryStroke =
    anim.element === "gas"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
      : anim.element === "fire"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
      : GRIMDARK_FX_THEME.sharpIronSpark.spark;
  const fillTint =
    anim.element === "gas"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
      : anim.element === "fire"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.halo
      : GRIMDARK_FX_THEME.tarnishedBrass.glow;

  ctx.save();
  // World-scale radial detonation wash + shockwave ring
  ctx.globalAlpha = 0.42 * fade;
  ctx.fillStyle = fillTint;
  ctx.beginPath();
  ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 0.94 * fade;
  ctx.strokeStyle = primaryStroke;
  ctx.lineWidth = 3.0;
  ctx.beginPath();
  ctx.arc(landedSc.x, landedSc.y, ringR, 0, Math.PI * 2);
  ctx.stroke();

  // Sharp radial shrapnel/ember sparks inside detonation
  ctx.globalAlpha = 0.82 * fade;
  ctx.strokeStyle =
    anim.element === "gas"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.spore
      : GRIMDARK_FX_THEME.boneIvoryGlint.glint;
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + detT * 0.25;
    ctx.beginPath();
    ctx.moveTo(landedSc.x + Math.cos(a) * (ringR * 0.35), landedSc.y + Math.sin(a) * (ringR * 0.35));
    ctx.lineTo(landedSc.x + Math.cos(a) * (ringR * 0.92), landedSc.y + Math.sin(a) * (ringR * 0.92));
    ctx.stroke();
  }

  // Optional concussive outer ripple wave (e.g. outer knockdown shockwave beyond primary radius)
  if (
    typeof anim.secondaryRippleRadiusInches === "number" &&
    anim.secondaryRippleRadiusInches > anim.blastRadiusInches * 0.5
  ) {
    const rippleMaxR = anim.secondaryRippleRadiusInches * rc.pxPerInch;
    const rippleR = rippleMaxR * (0.28 + expand * 0.72);
    ctx.globalAlpha = 0.78 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.arc(landedSc.x, landedSc.y, rippleR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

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

  const ringStroke =
    anim.element === "gas" || anim.element === "blight"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic
      : anim.element === "hellfire"
      ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
      : GRIMDARK_FX_THEME.tarnishedBrass.bright;
  const secondaryStroke =
    anim.element === "gas"
      ? GRIMDARK_FX_THEME.oliveMiasmaSpore.primary
      : anim.element === "blight"
      ? GRIMDARK_FX_THEME.gunsmokeSoot.primary
      : anim.element === "hellfire"
      ? GRIMDARK_FX_THEME.darkCrimsonSplatter.bright
      : GRIMDARK_FX_THEME.boneIvoryGlint.glint;

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Outer 360-degree expanding shockwave ring
  ctx.globalAlpha = 0.92 * fade;
  ctx.strokeStyle = ringStroke;
  ctx.lineWidth = 3.0;
  ctx.beginPath();
  ctx.arc(0, 0, curR, 0, Math.PI * 2);
  ctx.stroke();

  // Trailing inner echo ring
  ctx.globalAlpha = 0.68 * fade;
  ctx.strokeStyle = secondaryStroke;
  ctx.lineWidth = 1.8;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.arc(0, 0, curR * 0.74, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Radial particulate motes expanding outward
  const moteCount = 12;
  ctx.fillStyle = secondaryStroke;
  for (let i = 0; i < moteCount; i++) {
    const a = (i / moteCount) * Math.PI * 2 + eased * 0.4;
    const dist = curR * (0.62 + (i % 3) * 0.14);
    ctx.globalAlpha = 0.72 * fade;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * dist, Math.sin(a) * dist, 2.2 + (i % 2) * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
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
  const fade = 1 - Math.max(0, (t - 0.35) / 0.65);
  const sweep = easeOutCubic(Math.min(1, t / 0.68));

  ctx.save();
  if (anim.variant === "cleave_crescent") {
    // Wide steel crescent arc spanning target bearing(s)
    let spanHalf = 0.92;
    if (anim.extraTargets && anim.extraTargets.length > 0) {
      for (const et of anim.extraTargets) {
        const eSc = rc.worldToScreen(et.x, et.y);
        const diff = Math.abs(
          Math.atan2(
            Math.sin(Math.atan2(eSc.y - fromSc.y, eSc.x - fromSc.x) - baseAngle),
            Math.cos(Math.atan2(eSc.y - fromSc.y, eSc.x - fromSc.x) - baseAngle)
          )
        );
        spanHalf = Math.max(spanHalf, Math.min(Math.PI * 0.75, diff + 0.42));
      }
    }
    const arcR = Math.max(fromRPx + 8, Math.hypot(toSc.x - fromSc.x, toSc.y - fromSc.y) * 0.78);
    const startA = baseAngle - spanHalf;
    const endA = startA + spanHalf * 2 * sweep;

    ctx.globalAlpha = 0.82 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.primary;
    ctx.lineWidth = 4.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(fromSc.x, fromSc.y, arcR, startA, endA);
    ctx.stroke();

    ctx.globalAlpha = 0.96 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(fromSc.x, fromSc.y, arcR + 1.5, startA, endA);
    ctx.stroke();
  } else {
    // Standard slash arc or heavy/critical clash centered on contact point
    const contactX = fromSc.x + (toSc.x - fromSc.x) * 0.62;
    const contactY = fromSc.y + (toSc.y - fromSc.y) * 0.62;
    const arcR = Math.max(10, toRPx * 0.95);
    const span = anim.variant === "heavy_critical" ? 1.25 : 0.9;
    const startA = baseAngle - span * 0.5;
    const endA = startA + span * sweep;

    ctx.globalAlpha = 0.9 * fade;
    ctx.strokeStyle =
      anim.outcome === "miss"
        ? GRIMDARK_FX_THEME.sharpIronSpark.steel
        : GRIMDARK_FX_THEME.sharpIronSpark.core;
    ctx.lineWidth = anim.variant === "heavy_critical" ? 3.8 : 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(fromSc.x, fromSc.y, Math.max(fromRPx + 6, Math.hypot(contactX - fromSc.x, contactY - fromSc.y)), startA, endA);
    ctx.stroke();

    if (anim.variant === "heavy_critical") {
      // Crossed iron-and-ember clash sparks + heavy impact ring
      const sparkSpan = 7 + sweep * (arcR * 0.85);
      ctx.globalAlpha = 0.94 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(contactX - sparkSpan, contactY - sparkSpan * 0.7);
      ctx.lineTo(contactX + sparkSpan, contactY + sparkSpan * 0.7);
      ctx.moveTo(contactX + sparkSpan * 0.7, contactY - sparkSpan);
      ctx.lineTo(contactX - sparkSpan * 0.7, contactY + sparkSpan);
      ctx.stroke();

      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(contactX, contactY, 4 + sweep * (arcR * 0.95), 0, Math.PI * 2);
      ctx.stroke();
    } else if (anim.outcome === "hit") {
      // Crisp hit spark
      ctx.globalAlpha = 0.9 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
      ctx.lineWidth = 1.8;
      for (let i = 0; i < 4; i++) {
        const a = baseAngle + (i - 1.5) * 0.65;
        ctx.beginPath();
        ctx.moveTo(contactX + Math.cos(a) * 2, contactY + Math.sin(a) * 2);
        ctx.lineTo(contactX + Math.cos(a) * (6 + sweep * 7), contactY + Math.sin(a) * (6 + sweep * 7));
        ctx.stroke();
      }
    } else {
      // Miss glance tick
      ctx.globalAlpha = 0.68 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.primary;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(contactX, contactY, 5 + sweep * 6, baseAngle - 0.8, baseAngle + 0.8);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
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
  const donors = anim.donorPositions ?? [];
  const hasDonors = donors.length > 0;
  const fade = 1 - Math.max(0, (t - 0.5) / 0.5);

  ctx.save();

  // 1. Converging crimson-ash siphon wisps from remote donors into caster
  if (hasDonors) {
    const wispT = clamp01(t / 0.48);
    const wispFade = 1 - Math.max(0, (t - 0.42) / 0.25);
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

        // Siphon curve trail
        ctx.globalAlpha = 0.72 * wispFade;
        ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.primary;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(dSc.x, dSc.y);
        ctx.quadraticCurveTo(ctrlX, ctrlY, casterSc.x, casterSc.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Moving crimson-ash wisp orb along quadratic Bezier
        const u = easeOutCubic(wispT);
        const inv = 1 - u;
        const wx = inv * inv * dSc.x + 2 * inv * u * ctrlX + u * u * casterSc.x;
        const wy = inv * inv * dSc.y + 2 * inv * u * ctrlY + u * u * casterSc.y;
        ctx.globalAlpha = 0.95 * wispFade;
        ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
        ctx.beginPath();
        ctx.arc(wx, wy, 4.0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }
  }

  // 2. Occult geometric sigil ring around caster
  const sigilStart = hasDonors ? 0.22 : 0;
  if (t >= sigilStart) {
    const sigilT = clamp01((t - sigilStart) / (1 - sigilStart));
    const sigilR = rPx * (1.1 + easeOutCubic(sigilT) * 0.55);
    ctx.save();
    ctx.translate(casterSc.x, casterSc.y);
    ctx.rotate(sigilT * 0.85);
    ctx.globalAlpha = 0.88 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(0, 0, sigilR, 0, Math.PI * 2);
    ctx.stroke();

    // Inner 6-point occult hexagram inscribed in sigil
    ctx.globalAlpha = 0.78 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.primary;
    ctx.lineWidth = 1.4;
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

  // 3. Outbound occult hex tether(s) when not suppressed in favor of lobbed_blast
  const targets = anim.suppressOutboundHex ? [] : anim.targetPositions ?? [];
  const hexStart = hasDonors ? 0.36 : 0.12;
  if (targets.length > 0 && t >= hexStart) {
    const hexT = clamp01((t - hexStart) / (1 - hexStart));
    const reach = easeOutCubic(Math.min(1, hexT / 0.65));
    for (const tgt of targets) {
      const tSc = rc.worldToScreen(tgt.x, tgt.y);
      const curX = casterSc.x + (tSc.x - casterSc.x) * reach;
      const curY = casterSc.y + (tSc.y - casterSc.y) * reach;

      ctx.globalAlpha = 0.86 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(casterSc.x, casterSc.y);
      ctx.lineTo(curX, curY);
      ctx.stroke();

      ctx.globalAlpha = 0.78 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(casterSc.x, casterSc.y);
      ctx.lineTo(curX, curY);
      ctx.stroke();
      ctx.setLineDash([]);

      if (hexT >= 0.45) {
        const hT = clamp01((hexT - 0.45) / 0.55);
        ctx.globalAlpha = 0.88 * (1 - hT);
        ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(tSc.x, tSc.y, rPx * (0.7 + hT * 0.75), 0, Math.PI * 2);
        ctx.stroke();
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const isHeavyBurst = anim.variant === "bloodbath";
  const intensity = Math.max(1, Math.min(6, Math.round(anim.intensity ?? (isHeavyBurst ? 3 : 1))));
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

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

  if (isHeavyBurst) {
    // Heavy 3-6 radial crimson arterial burst
    const burstRays = Math.max(6, Math.min(12, 4 + intensity * 2));
    const maxLen = rPx * (1.2 + intensity * 0.14);

    // Expanding arterial shock ring
    ctx.globalAlpha = 0.88 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.65 + eased * 1.05), 0, Math.PI * 2);
    ctx.stroke();

    // Radial arterial streaks & droplets
    ctx.lineCap = "round";
    for (let i = 0; i < burstRays; i++) {
      const a = (i / burstRays) * Math.PI * 2 + (i % 2) * 0.16;
      const rayScale = 0.72 + (i % 3) * 0.22;
      const r0 = rPx * 0.32 + eased * rPx * 0.25;
      const r1 = r0 + eased * maxLen * rayScale;

      ctx.globalAlpha = 0.92 * fade;
      ctx.strokeStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
      ctx.lineWidth = i % 2 === 0 ? 2.6 : 1.8;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();

      ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * (r1 + 2), Math.sin(a) * (r1 + 2), 2.4 + (i % 2), 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Directional/radial crimson droplets scaled subtly by +1 vs +2+
    const dropCount = intensity >= 2 ? 7 : 5;
    const reach = rPx * (intensity >= 2 ? 1.25 : 0.98);
    ctx.lineCap = "round";
    for (let i = 0; i < dropCount; i++) {
      const spread = hasDir ? 1.25 : Math.PI * 2;
      const a = hasDir
        ? dirAngle + ((i / Math.max(1, dropCount - 1)) - 0.5) * spread
        : (i / dropCount) * Math.PI * 2 + 0.3;
      const d0 = rPx * 0.35;
      const d1 = d0 + eased * reach * (0.72 + (i % 3) * 0.18);

      ctx.globalAlpha = 0.86 * fade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
      ctx.lineWidth = intensity >= 2 ? 2.1 : 1.6;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * d0, Math.sin(a) * d0);
      ctx.lineTo(Math.cos(a) * d1, Math.sin(a) * d1);
      ctx.stroke();

      ctx.fillStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * d1, Math.sin(a) * d1, intensity >= 2 ? 2.6 : 2.0, 0, Math.PI * 2);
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);
  const puffCount = (anim.intensity ?? 1) >= 2 ? 7 : 5;

  ctx.save();
  ctx.translate(sc.x, sc.y);

  // Billowing bile-green/ochre spore cloud
  for (let i = 0; i < puffCount; i++) {
    const a = (i / puffCount) * Math.PI * 2 + eased * 0.45;
    const dist = rPx * (0.45 + eased * 0.72);
    const px = Math.cos(a) * dist;
    const py = Math.sin(a) * dist - eased * 6;
    const pr = Math.max(3, rPx * (0.28 + (i % 2) * 0.1) * (1 - t * 0.25));

    ctx.globalAlpha = 0.56 * fade;
    ctx.fillStyle =
      i % 2 === 0
        ? GRIMDARK_FX_THEME.oliveMiasmaSpore.haze
        : GRIMDARK_FX_THEME.gravelEarthDust.cloud;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = 0.85 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.spore;
    ctx.beginPath();
    ctx.arc(px * 0.82, py - 2, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Falling putrid droplets dripping downward from upper rim
  ctx.strokeStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.toxic;
  ctx.fillStyle = GRIMDARK_FX_THEME.oliveMiasmaSpore.primary;
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  for (let i = 0; i < 3; i++) {
    const dx = (i - 1) * rPx * 0.48;
    const dyStart = -rPx * 0.35 + eased * (rPx * 0.85);
    ctx.globalAlpha = 0.88 * fade;
    ctx.beginPath();
    ctx.moveTo(dx, dyStart - 4.5);
    ctx.lineTo(dx, dyStart);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(dx, dyStart + 1.5, 2.0, 0, Math.PI * 2);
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "ember_gain") {
    // Dark brass-crimson rim pulse
    ctx.globalAlpha = 0.88 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.darkCrimsonSplatter.bright;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.92 + eased * 0.48), 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = 0.72 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.primary;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.78 + eased * 0.28), 0, Math.PI * 2);
    ctx.stroke();

    // Rising infernal ember motes
    const moteCount = Math.min(8, 4 + Math.max(1, anim.intensity ?? 1) * 2);
    for (let i = 0; i < moteCount; i++) {
      const frac = i / moteCount;
      const sway = Math.sin(t * Math.PI * 4 + i * 1.4) * 3.2;
      const mx = (frac - 0.5) * rPx * 1.5 + sway;
      const my = rPx * 0.25 - eased * (rPx * 1.4 + (i % 3) * 5);

      ctx.globalAlpha = 0.94 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sulfurCrimsonEmber.ember
          : GRIMDARK_FX_THEME.darkCrimsonSplatter.arterial;
      ctx.beginPath();
      ctx.arc(mx, my, 2.2 + (i % 2) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Cold ash-gray smoke snuff-out ring + dying cinders
    const ringR = rPx * (1.28 - eased * 0.35);
    ctx.globalAlpha = 0.78 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.gunsmokeSoot.primary;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + eased * 0.4;
      const dist = rPx * (0.75 + eased * 0.55);
      const px = Math.cos(a) * dist;
      const py = Math.sin(a) * dist - eased * 4;
      ctx.globalAlpha = 0.62 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.wisp;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(2.5, rPx * 0.22 * (1 - t * 0.3)), 0, Math.PI * 2);
      ctx.fill();

      // Dying dull cinder spark
      ctx.globalAlpha = 0.72 * fade;
      ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
      ctx.beginPath();
      ctx.arc(px * 0.85, py + 2.5, 1.5, 0, Math.PI * 2);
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "blessing_glint") {
    // Crisp tarnished-gold / ivory 4-point cross-star glint rising above the unit rim
    const starY = -rPx * 0.65 - eased * (rPx * 0.75);
    const starSpan = Math.max(7, rPx * (0.58 + Math.sin(t * Math.PI) * 0.35));

    // Soft halo behind star
    ctx.globalAlpha = 0.55 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.tarnishedBrass.glow;
    ctx.beginPath();
    ctx.arc(0, starY, starSpan * 0.65, 0, Math.PI * 2);
    ctx.fill();

    // Outer tarnished-gold 4-point cross-star
    ctx.globalAlpha = 0.94 * fade;
    ctx.fillStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rad = i % 2 === 0 ? starSpan : starSpan * 0.26;
      const px = Math.cos(a) * rad;
      const py = starY + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();

    // Inner bright ivory cross core
    ctx.globalAlpha = 0.98 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-starSpan * 0.65, starY);
    ctx.lineTo(starSpan * 0.65, starY);
    ctx.moveTo(0, starY - starSpan * 0.65);
    ctx.lineTo(0, starY + starSpan * 0.65);
    ctx.stroke();

    // Rim gold shimmer ring
    ctx.globalAlpha = 0.72 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.primary;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.95 + eased * 0.38), 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Soft ascending ivory-gold purification motes
    ctx.globalAlpha = 0.62 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.warm;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.88 + eased * 0.45), 0, Math.PI * 2);
    ctx.stroke();

    const moteCount = 6;
    for (let i = 0; i < moteCount; i++) {
      const a = (i / moteCount) * Math.PI * 2 + eased * 0.7;
      const rad = rPx * (0.55 + (i % 2) * 0.25);
      const mx = Math.cos(a) * rad;
      const my = Math.sin(a) * rad * 0.55 - eased * (rPx * 1.25 + (i % 3) * 4);
      ctx.globalAlpha = 0.9 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.boneIvoryGlint.glint
          : GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.beginPath();
      ctx.arc(mx, my, 2.2 + (i % 2) * 0.7, 0, Math.PI * 2);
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
  const rPx = toBaseRadiusPx(rc, anim.baseRadiusInches);
  const eased = easeOutCubic(t);
  const fade = 1 - easeOutQuad(t);

  ctx.save();
  ctx.translate(sc.x, sc.y);

  if (anim.variant === "armour_deflect") {
    // Angled steel ricochet chevron + bright metallic spark ticks on target rim
    let incAngle = -Math.PI * 0.75;
    if (anim.fromPos) {
      const fSc = rc.worldToScreen(anim.fromPos.x, anim.fromPos.y);
      const dx = fSc.x - sc.x;
      const dy = fSc.y - sc.y;
      if (Math.hypot(dx, dy) > 2) {
        incAngle = Math.atan2(dy, dx);
      }
    }
    const rimDist = rPx * 0.95;
    const rx = Math.cos(incAngle) * rimDist;
    const ry = Math.sin(incAngle) * rimDist;

    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(incAngle);

    // Steel ricochet chevron
    const chev = Math.max(6, rPx * 0.55);
    ctx.globalAlpha = 0.95 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.core;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(chev * 0.45, -chev * 0.7);
    ctx.lineTo(-chev * 0.25, 0);
    ctx.lineTo(chev * 0.45, chev * 0.7);
    ctx.stroke();

    // Glancing metallic spark ticks
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
    ctx.lineWidth = 1.6;
    for (const sa of [-1.15, -0.55, 0.55, 1.15]) {
      const s0 = 3 + eased * 4;
      const s1 = 7 + eased * (rPx * 0.85);
      ctx.beginPath();
      ctx.moveTo(Math.cos(sa) * s0, Math.sin(sa) * s0);
      ctx.lineTo(Math.cos(sa) * s1, Math.sin(sa) * s1);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    // Heraldic iron-and-brass shield emblem fracturing outward into 5 tumbling shards
    const shieldScale = Math.max(9, rPx * 0.82);

    // Brief intact shield flash during first 28%
    if (t < 0.28) {
      const flashFade = 1 - t / 0.28;
      ctx.globalAlpha = 0.85 * flashFade;
      ctx.strokeStyle = GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.fillStyle = GRIMDARK_FX_THEME.gunsmokeSoot.dark;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(0, -shieldScale * 0.85);
      ctx.lineTo(shieldScale * 0.72, -shieldScale * 0.45);
      ctx.lineTo(shieldScale * 0.52, shieldScale * 0.42);
      ctx.lineTo(0, shieldScale * 0.9);
      ctx.lineTo(-shieldScale * 0.52, shieldScale * 0.42);
      ctx.lineTo(-shieldScale * 0.72, -shieldScale * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 5 tumbling fractured shield shards flying outward
    const shardAngles = [-2.4, -0.9, 0.25, 1.55, 2.65];
    for (let i = 0; i < shardAngles.length; i++) {
      const a = shardAngles[i];
      const dist = shieldScale * 0.25 + eased * (rPx * 1.15);
      const sx = Math.cos(a) * dist;
      const sy = Math.sin(a) * dist;
      const spin = a + eased * (i % 2 === 0 ? 1.8 : -1.8);
      const sz = Math.max(4, shieldScale * 0.34);

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(spin);
      ctx.globalAlpha = 0.92 * fade;
      ctx.fillStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sharpIronSpark.steel
          : GRIMDARK_FX_THEME.tarnishedBrass.dim;
      ctx.strokeStyle =
        i % 2 === 0
          ? GRIMDARK_FX_THEME.sharpIronSpark.core
          : GRIMDARK_FX_THEME.tarnishedBrass.bright;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-sz, -sz * 0.5);
      ctx.lineTo(sz * 0.9, -sz * 0.15);
      ctx.lineTo(sz * 0.2, sz * 0.85);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Shatter spark ring
    ctx.globalAlpha = 0.78 * fade;
    ctx.strokeStyle = GRIMDARK_FX_THEME.sharpIronSpark.spark;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, rPx * (0.85 + eased * 0.7), 0, Math.PI * 2);
    ctx.stroke();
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

    const t = clamp01((nowMs - anim.startMs) / anim.durationMs);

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
    } else if (anim.kind === "ballistic_tracer") {
      drawBallisticTracerOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "stream_cone") {
      drawStreamConeOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "piercing_beam") {
      drawPiercingBeamOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "lobbed_blast") {
      drawLobbedBlastOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "origin_nova") {
      drawOriginNovaOverFx(rc, ctx, anim, t);
    } else if (anim.kind === "melee_clash") {
      drawMeleeClashOverFx(rc, ctx, anim, t);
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
}
