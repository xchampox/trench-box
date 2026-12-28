/**
 * Rules-agnostic transient 2.5D canvas animation queue & pose interpolation (`M7F.1`).
 *
 * Strictly zero MatchState fields, zero faction/item/spell/ability/status/scenario IDs,
 * and demand-only requestAnimationFrame (0 CPU when idle, JSDOM/Node-safe).
 */

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface VisualUnitPose {
  x: number;
  y: number;
  z: number;
  liftPx: number;
  offsetPxX: number;
  offsetPxY: number;
  alpha: number;
}

export type CanvasAnimationSpec =
  | {
      kind: "ground_slide";
      unitId: string;
      waypoints: readonly Point3D[];
      durationMs?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "impact_lunge";
      variant: "charge_bump";
      unitId: string;
      waypoints: readonly Point3D[];
      targetWorld: Point3D;
      durationMs?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "impact_lunge";
      variant: "trample_wake";
      unitId: string;
      from: Point3D;
      to: Point3D;
      durationMs?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "airborne_arc";
      unitId: string;
      from: Point3D;
      to: Point3D;
      peakLiftPx?: number;
      heavyLanding?: boolean;
      durationMs?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "void_blink_swap";
      unitId: string;
      from: Point3D;
      to: Point3D;
      partnerUnitId?: string;
      partnerFrom?: Point3D;
      partnerTo?: Point3D;
      vanishOnly?: boolean;
      durationMs?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "forced_skid_yank";
      unitId: string;
      mode: "pull" | "push";
      from: Point3D;
      to: Point3D;
      actorWorld?: Point3D;
      durationMs?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "stealth_fortify";
      unitId: string;
      worldPos: Point3D;
      variant: "stealth_veil" | "stealth_break" | "fortify_ticks";
      baseRadiusInches?: number;
      durationMs?: number;
    }
  | {
      kind: "posture_presence";
      variant: "down_shudder";
      unitId: string;
      worldPos: Point3D;
      baseRadiusInches?: number;
      durationMs?: number;
    }
  | {
      kind: "posture_presence";
      variant: "ooa_decal";
      worldPos: Point3D;
      baseRadiusInches?: number;
      durationMs?: number;
    }
  | {
      kind: "posture_presence";
      variant: "infiltrator_unveil" | "deploy_pulse";
      unitId: string;
      worldPos: Point3D;
      baseRadiusInches?: number;
      durationMs?: number;
    };

export type ActiveCanvasAnimation = CanvasAnimationSpec & {
  readonly id: number;
  readonly startMs: number;
  readonly durationMs: number;
};

export const DEFAULT_ANIMATION_DURATIONS_MS = {
  ground_slide: 220,
  impact_lunge: 240,
  airborne_arc: 260,
  void_blink_swap: 220,
  forced_skid_yank: 220,
  stealth_fortify: 280,
  down_shudder: 240,
  ooa_decal: 400,
  deploy_presence: 280,
} as const;

export function getDefaultSpecDurationMs(spec: CanvasAnimationSpec): number {
  if (typeof spec.durationMs === "number" && Number.isFinite(spec.durationMs) && spec.durationMs > 0) {
    return spec.durationMs;
  }
  switch (spec.kind) {
    case "ground_slide":
      return DEFAULT_ANIMATION_DURATIONS_MS.ground_slide;
    case "impact_lunge":
      return DEFAULT_ANIMATION_DURATIONS_MS.impact_lunge;
    case "airborne_arc":
      return DEFAULT_ANIMATION_DURATIONS_MS.airborne_arc;
    case "void_blink_swap":
      return DEFAULT_ANIMATION_DURATIONS_MS.void_blink_swap;
    case "forced_skid_yank":
      return DEFAULT_ANIMATION_DURATIONS_MS.forced_skid_yank;
    case "stealth_fortify":
      return DEFAULT_ANIMATION_DURATIONS_MS.stealth_fortify;
    case "posture_presence":
      if (spec.variant === "down_shudder") {
        return DEFAULT_ANIMATION_DURATIONS_MS.down_shudder;
      }
      if (spec.variant === "ooa_decal") {
        return DEFAULT_ANIMATION_DURATIONS_MS.ooa_decal;
      }
      return DEFAULT_ANIMATION_DURATIONS_MS.deploy_presence;
  }
}

/**
 * Returns true for animations that displace a unit token's visual pose (`x/y/z/liftPx/offsetPx`).
 * `snapInFlightUnitMotions()` cancels these immediately so human input & Space progression
 * never feel sluggish, while leaving non-pose decals (`ooa_decal`, rings, wakes) to finish cleanly.
 */
export function isUnitPoseMotionAnimation(
  anim: Pick<CanvasAnimationSpec, "kind"> & { variant?: string }
): boolean {
  switch (anim.kind) {
    case "ground_slide":
    case "airborne_arc":
    case "forced_skid_yank":
    case "void_blink_swap":
      return true;
    case "impact_lunge":
      return anim.variant === "charge_bump";
    default:
      return false;
  }
}

export function getAnimationTargetUnitIds(anim: CanvasAnimationSpec): string[] {
  if (anim.kind === "void_blink_swap") {
    return anim.partnerUnitId
      ? [anim.unitId, anim.partnerUnitId]
      : [anim.unitId];
  }
  if ("unitId" in anim && typeof anim.unitId === "string" && anim.unitId) {
    return [anim.unitId];
  }
  return [];
}

export function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

export function easeOutQuad(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) * (1 - c);
}

export function samplePolyline3D(
  waypoints: readonly Point3D[],
  t: number
): Point3D {
  if (waypoints.length === 0) return { x: 0, y: 0, z: 0 };
  if (waypoints.length === 1) return { ...waypoints[0] };
  const clampedT = clamp01(t);
  if (clampedT <= 0) return { ...waypoints[0] };
  if (clampedT >= 1) return { ...waypoints[waypoints.length - 1] };

  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    segLengths.push(len);
    totalLen += len;
  }
  if (totalLen <= 1e-6) {
    return { ...waypoints[waypoints.length - 1] };
  }

  let targetDist = clampedT * totalLen;
  for (let i = 0; i < segLengths.length; i++) {
    const segLen = segLengths[i];
    if (segLen <= 1e-6) continue;
    if (targetDist <= segLen || i === segLengths.length - 1) {
      const localT = clamp01(targetDist / segLen);
      const a = waypoints[i];
      const b = waypoints[i + 1];
      return {
        x: a.x + (b.x - a.x) * localT,
        y: a.y + (b.y - a.y) * localT,
        z: a.z + (b.z - a.z) * localT,
      };
    }
    targetDist -= segLen;
  }
  return { ...waypoints[waypoints.length - 1] };
}

export function evaluateAnimationPoseForUnit(
  anim: ActiveCanvasAnimation,
  unitId: string,
  logicalPose: Point3D,
  nowMs: number
): VisualUnitPose | null {
  if (anim.durationMs <= 0) return null;
  const rawT = (nowMs - anim.startMs) / anim.durationMs;
  if (rawT < 0 || rawT >= 1) return null;
  const t = clamp01(rawT);

  if (anim.kind === "ground_slide" && anim.unitId === unitId) {
    const pos = samplePolyline3D(anim.waypoints, easeOutCubic(t));
    return {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
    };
  }

  if (
    anim.kind === "impact_lunge" &&
    anim.variant === "charge_bump" &&
    anim.unitId === unitId
  ) {
    // 0..0.72: fast rush along charge path; 0.72..0.86: brief contact over-travel toward target; 0.86..1.0: crisp recoil settle
    if (t <= 0.72) {
      const pos = samplePolyline3D(anim.waypoints, easeOutQuad(t / 0.72));
      return {
        x: pos.x,
        y: pos.y,
        z: pos.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha: 1,
      };
    }
    const end =
      anim.waypoints[anim.waypoints.length - 1] ?? logicalPose;
    const dx = anim.targetWorld.x - end.x;
    const dy = anim.targetWorld.y - end.y;
    const dist = Math.hypot(dx, dy);
    const ux = dist > 1e-4 ? dx / dist : 0;
    const uy = dist > 1e-4 ? dy / dist : 0;
    const bumpPhase = (t - 0.72) / 0.28;
    // Positive forward bump peaks near bumpPhase = 0.38, then recoils cleanly to 0
    const bumpInches = Math.sin(bumpPhase * Math.PI) * 0.16;
    return {
      x: end.x + ux * bumpInches,
      y: end.y + uy * bumpInches,
      z: end.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
    };
  }

  if (anim.kind === "airborne_arc" && anim.unitId === unitId) {
    const eased = easeOutQuad(t);
    const x = anim.from.x + (anim.to.x - anim.from.x) * eased;
    const y = anim.from.y + (anim.to.y - anim.from.y) * eased;
    const z = anim.from.z + (anim.to.z - anim.from.z) * eased;
    const peakLift = anim.peakLiftPx ?? (anim.heavyLanding ? 26 : 18);
    // Smooth parabolic screen lift: 0 at t=0, peakLift at t=0.5, 0 at t=1
    const liftPx = 4 * t * (1 - t) * peakLift;
    return {
      x,
      y,
      z,
      liftPx,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
    };
  }

  if (anim.kind === "forced_skid_yank" && anim.unitId === unitId) {
    const eased = easeOutCubic(t);
    return {
      x: anim.from.x + (anim.to.x - anim.from.x) * eased,
      y: anim.from.y + (anim.to.y - anim.from.y) * eased,
      z: anim.from.z + (anim.to.z - anim.from.z) * eased,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
    };
  }

  if (anim.kind === "void_blink_swap") {
    if (anim.unitId === unitId && !anim.vanishOnly) {
      // Brief phase-in at arrival coordinate after occult rift flash
      const alpha = t < 0.2 ? 0.35 + (t / 0.2) * 0.65 : 1;
      return {
        x: anim.to.x,
        y: anim.to.y,
        z: anim.to.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha,
      };
    }
    if (
      anim.partnerUnitId === unitId &&
      anim.partnerTo
    ) {
      const alpha = t < 0.2 ? 0.35 + (t / 0.2) * 0.65 : 1;
      return {
        x: anim.partnerTo.x,
        y: anim.partnerTo.y,
        z: anim.partnerTo.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha,
      };
    }
  }

  if (
    anim.kind === "posture_presence" &&
    anim.variant === "down_shudder" &&
    anim.unitId === unitId
  ) {
    // Damped horizontal shudder (~3.5 cycles decaying exponentially)
    const decay = Math.pow(1 - t, 1.6);
    const offsetPxX = Math.sin(t * Math.PI * 7) * 5.2 * decay;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX,
      offsetPxY: 0,
      alpha: 1,
    };
  }

  return null;
}

export interface CanvasAnimationControllerOptions {
  onFrameRender?: () => void;
  getDurationMultiplier?: () => number;
  now?: () => number;
  requestFrame?: (cb: (timestampMs: number) => void) => number;
  cancelFrame?: (id: number) => void;
}

function defaultNowMs(): number {
  if (
    typeof performance !== "undefined" &&
    typeof performance.now === "function"
  ) {
    return performance.now();
  }
  return Date.now();
}

export class CanvasAnimationController {
  private animations: ActiveCanvasAnimation[] = [];
  private nextId = 1;
  private rafId: number | null = null;
  private lastStepMs: number;
  private onFrameRender?: () => void;
  private getDurationMultiplierFn: () => number;
  private nowFn: () => number;
  private requestFrameFn: ((cb: (timestampMs: number) => void) => number) | null;
  private cancelFrameFn: ((id: number) => void) | null;

  constructor(opts?: CanvasAnimationControllerOptions) {
    this.onFrameRender = opts?.onFrameRender;
    this.getDurationMultiplierFn = opts?.getDurationMultiplier ?? (() => 1.0);
    this.nowFn = opts?.now ?? defaultNowMs;
    this.requestFrameFn =
      opts?.requestFrame ??
      (typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
        ? (cb) => window.requestAnimationFrame(cb)
        : null);
    this.cancelFrameFn =
      opts?.cancelFrame ??
      (typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
        ? (id) => window.cancelAnimationFrame(id)
        : null);
    this.lastStepMs = this.nowFn();
  }

  setDurationMultiplierGetter(fn: () => number): void {
    this.getDurationMultiplierFn = fn;
    if (fn() <= 0 && this.animations.length > 0) {
      this.clearAllAnimations();
    }
  }

  now(): number {
    return this.nowFn();
  }

  isRafActive(): boolean {
    return this.rafId !== null;
  }

  hasActiveAnimations(): boolean {
    return this.animations.length > 0;
  }

  getActiveAnimationsSnapshot(nowMs?: number): readonly ActiveCanvasAnimation[] {
    if (typeof nowMs === "number") {
      this.pruneExpiredAt(nowMs);
    }
    return this.animations.slice();
  }

  enqueueAnimations(
    specs: readonly CanvasAnimationSpec[],
    nowMs?: number
  ): number {
    if (specs.length === 0) return 0;
    const mult = this.getDurationMultiplierFn();
    if (!Number.isFinite(mult) || mult <= 0) {
      return 0;
    }

    const start = typeof nowMs === "number" ? nowMs : this.nowFn();
    this.lastStepMs = start;
    this.pruneExpiredAt(start);

    let added = 0;
    for (const spec of specs) {
      const scaledDuration = Math.round(getDefaultSpecDurationMs(spec) * mult);
      if (scaledDuration <= 0) continue;

      if (isUnitPoseMotionAnimation(spec)) {
        const targetIds = new Set(getAnimationTargetUnitIds(spec));
        if (targetIds.size > 0) {
          this.animations = this.animations.filter((existing) => {
            if (!isUnitPoseMotionAnimation(existing)) return true;
            return !getAnimationTargetUnitIds(existing).some((uid) =>
              targetIds.has(uid)
            );
          });
        }
      }

      const active: ActiveCanvasAnimation = {
        ...spec,
        id: this.nextId++,
        startMs: start,
        durationMs: scaledDuration,
      };
      this.animations.push(active);
      added += 1;
    }

    if (added > 0) {
      this.ensureLoopRunning();
      this.onFrameRender?.();
    }
    return added;
  }

  stepAnimationsAt(nowMs: number): number {
    this.lastStepMs = nowMs;
    this.pruneExpiredAt(nowMs);
    if (this.animations.length === 0) {
      this.stopLoop();
    }
    return this.animations.length;
  }

  getVisualUnitPose(
    unitId: string,
    logicalPose: Point3D,
    nowMs?: number
  ): VisualUnitPose {
    const tNow = typeof nowMs === "number" ? nowMs : this.lastStepMs;
    let x = logicalPose.x;
    let y = logicalPose.y;
    let z = logicalPose.z;
    let liftPx = 0;
    let offsetPxX = 0;
    let offsetPxY = 0;
    let alpha = 1;

    for (const anim of this.animations) {
      const pose = evaluateAnimationPoseForUnit(anim, unitId, logicalPose, tNow);
      if (!pose) continue;
      if (isUnitPoseMotionAnimation(anim)) {
        x = pose.x;
        y = pose.y;
        z = pose.z;
        liftPx = Math.max(liftPx, pose.liftPx);
        alpha = Math.min(alpha, pose.alpha);
      } else {
        offsetPxX += pose.offsetPxX;
        offsetPxY += pose.offsetPxY;
        alpha = Math.min(alpha, pose.alpha);
      }
    }

    return { x, y, z, liftPx, offsetPxX, offsetPxY, alpha };
  }

  snapInFlightUnitMotions(): number {
    const before = this.animations.length;
    if (before === 0) return 0;
    this.animations = this.animations.filter(
      (anim) => !isUnitPoseMotionAnimation(anim)
    );
    const removed = before - this.animations.length;
    if (this.animations.length === 0) {
      this.stopLoop();
    }
    if (removed > 0) {
      this.onFrameRender?.();
    }
    return removed;
  }

  clearAllAnimations(): void {
    const hadAny = this.animations.length > 0 || this.rafId !== null;
    this.animations = [];
    this.stopLoop();
    if (hadAny) {
      this.onFrameRender?.();
    }
  }

  private pruneExpiredAt(nowMs: number): void {
    if (this.animations.length === 0) return;
    this.animations = this.animations.filter(
      (anim) => nowMs < anim.startMs + anim.durationMs
    );
  }

  private ensureLoopRunning(): void {
    if (this.rafId !== null || this.animations.length === 0) return;
    if (!this.requestFrameFn) return;
    const tick = (_ts: number): void => {
      this.rafId = null;
      const nowMs = this.nowFn();
      this.lastStepMs = nowMs;
      this.pruneExpiredAt(nowMs);
      this.onFrameRender?.();
      if (this.animations.length > 0) {
        this.ensureLoopRunning();
      }
    };
    this.rafId = this.requestFrameFn(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      this.cancelFrameFn?.(this.rafId);
      this.rafId = null;
    }
  }
}
