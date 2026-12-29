/**
 * Rules-agnostic transient 2.5D canvas animation queue & pose interpolation (`M7F.1` + `M7F.2a` + `M7F.2b`).
 *
 * Strictly zero MatchState fields, zero faction/item/spell/ability/status/scenario IDs,
 * and demand-only requestAnimationFrame (0 CPU when idle, JSDOM/Node-safe).
 */

import type { Side } from "../types";

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export type HitFlashTone = "blood" | "white" | "bile" | "gold" | "ash";

export type FxElementFilter =
  | "kinetic"
  | "fire"
  | "gas"
  | "blight"
  | "shrapnel"
  | "occult"
  | "sacred";

export interface FxAttackAccents {
  armourPiercing?: boolean;
  heavyCaliber?: boolean;
  criticalHit?: boolean;
  buckshotSpread?: boolean;
  cleaveSweep?: boolean;
  chainTether?: boolean;
  tracerGlow?: boolean;
  /** Dual-layer splinter rays when a non-shrapnel element (e.g. `sacred`) also radiates shrapnel. */
  shrapnelSplinters?: boolean;
  /** Scales critical star-glint burst ~1.3x larger when paired with a weapon critical multiplier. */
  criticalWeapon?: boolean;
}

export type MarkerPopKind = "blood" | "infection" | "sin" | "blessing";

export type FloatingCalloutTone =
  | "blood"
  | "bloodbath"
  | "crit"
  | "infection"
  | "sin"
  | "sin_snuff"
  | "blessing"
  | "cleanse"
  | "armour"
  | "tough"
  | "down"
  | "ooa"
  | "fumble"
  | "fear"
  | "hazard"
  | "teleport";

export interface VisualUnitPose {
  x: number;
  y: number;
  z: number;
  liftPx: number;
  offsetPxX: number;
  offsetPxY: number;
  alpha: number;
  scale?: number;
  hitFlashAlpha?: number;
  hitFlashTone?: HitFlashTone;
  badgePopScaleByKind?: Partial<Record<MarkerPopKind, number>>;
}

export type CanvasAnimationSpec =
  | {
      kind: "ground_slide";
      unitId: string;
      waypoints: readonly Point3D[];
      durationMs?: number;
      delayMs?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "impact_lunge";
      variant: "charge_bump";
      unitId: string;
      waypoints: readonly Point3D[];
      targetWorld: Point3D;
      durationMs?: number;
      delayMs?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "impact_lunge";
      variant: "trample_wake";
      unitId: string;
      from: Point3D;
      to: Point3D;
      durationMs?: number;
      delayMs?: number;
      unitRadiusInches?: number;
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
      delayMs?: number;
      unitRadiusInches?: number;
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
      delayMs?: number;
      unitRadiusInches?: number;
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
      delayMs?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
    }
  | {
      kind: "stealth_fortify";
      unitId: string;
      worldPos: Point3D;
      variant: "stealth_veil" | "stealth_break" | "fortify_ticks";
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "posture_presence";
      variant: "down_shudder";
      unitId: string;
      worldPos: Point3D;
      fromPos?: Point3D;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "posture_presence";
      variant: "ooa_decal";
      worldPos: Point3D;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      /** Side palette used to hold pre-impact token silhouette while `delayMs > 0 && nowMs < startMs`. */
      side?: Side;
      unitCode?: string;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "posture_presence";
      variant: "infiltrator_unveil" | "deploy_pulse";
      unitId: string;
      worldPos: Point3D;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "ballistic_tracer";
      variant: "single" | "automatic_burst" | "shotgun_fan";
      outcome: "hit" | "miss";
      element?: FxElementFilter;
      accents?: FxAttackAccents;
      from: Point3D;
      to: Point3D;
      fromBaseRadiusInches?: number;
      toBaseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "stream_cone";
      element: FxElementFilter;
      accents?: FxAttackAccents;
      from: Point3D;
      to: Point3D;
      coneHalfAngleRad?: number;
      fromBaseRadiusInches?: number;
      toBaseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "piercing_beam";
      tone?: "blight" | "sulfur" | "iron" | "brass";
      element?: FxElementFilter;
      accents?: FxAttackAccents;
      segments: readonly { from: Point3D; to: Point3D }[];
      piercedTargets: readonly { pos: Point3D; baseRadiusInches?: number }[];
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "lobbed_blast";
      phase:
        | "full_lob_and_detonate"
        | "outbound_to_aim"
        | "scatter_hop_and_detonate";
      element: FxElementFilter;
      accents?: FxAttackAccents;
      from: Point3D;
      aimPoint: Point3D;
      landedPoint?: Point3D;
      blastRadiusInches: number;
      secondaryRippleRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "origin_nova";
      element: FxElementFilter | "radiant" | "hellfire";
      accents?: FxAttackAccents;
      origin: Point3D;
      radiusInches: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "melee_clash";
      variant: "standard" | "cleave_crescent" | "heavy_critical";
      outcome: "hit" | "miss";
      element?: FxElementFilter;
      accents?: FxAttackAccents;
      attackerUnitId: string;
      from: Point3D;
      to: Point3D;
      extraTargets?: readonly Point3D[];
      fromBaseRadiusInches?: number;
      toBaseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "sin_siphon";
      casterPos: Point3D;
      casterBaseRadiusInches?: number;
      donorPositions: readonly Point3D[];
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "occult_cast";
      element?: FxElementFilter;
      accents?: FxAttackAccents;
      casterPos: Point3D;
      casterBaseRadiusInches?: number;
      donorPositions?: readonly Point3D[];
      skipInlineDonorSiphon?: boolean;
      targetPositions?: readonly Point3D[];
      suppressOutboundHex?: boolean;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "liturgical_command";
      actorPos: Point3D;
      actorBaseRadiusInches?: number;
      recipientPositions?: readonly Point3D[];
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "blood_fx";
      variant: "splatter" | "bloodbath";
      worldPos: Point3D;
      unitId?: string;
      intensity?: number;
      fromPos?: Point3D;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "infection_fx";
      worldPos: Point3D;
      unitId?: string;
      intensity?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "sin_fx";
      variant: "ember_gain" | "perversion_snuff";
      worldPos: Point3D;
      unitId?: string;
      intensity?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "blessing_cleanse_fx";
      variant: "blessing_glint" | "cleanse_motes";
      worldPos: Point3D;
      unitId?: string;
      intensity?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "survivability_fx";
      variant: "armour_deflect" | "tough_shatter";
      worldPos: Point3D;
      unitId?: string;
      fromPos?: Point3D;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "setback_backlash_fx";
      variant: "fumble_smoke" | "iron_chain_pin" | "backlash_arc";
      worldPos: Point3D;
      unitId?: string;
      from?: Point3D;
      to?: Point3D;
      tone?: "crimson" | "blight" | "ember";
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "scenario_hazard_fx";
      variant:
        | "scenario_flare"
        | "cache_splinter_pop"
        | "volatile_ichor_splash"
        | "dangerous_terrain_sparks";
      worldPos: Point3D;
      unitId?: string;
      handoffFrom?: Point3D;
      handoffTo?: Point3D;
      hazardTone?: "wire" | "fire" | "gas";
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "floating_callout";
      x: number;
      y: number;
      z: number;
      label: string;
      tone: FloatingCalloutTone;
      stackIndex?: number;
      unitRadiusInches?: number;
      baseRadiusInches?: number;
      durationMs?: number;
      delayMs?: number;
    }
  | {
      kind: "marker_badge_pop";
      unitId: string;
      markerKind: MarkerPopKind;
      durationMs?: number;
      delayMs?: number;
    };

export type ActiveCanvasAnimation = CanvasAnimationSpec & {
  readonly id: number;
  readonly startMs: number;
  readonly durationMs: number;
  readonly decalDurationMs?: number;
  readonly delayMs?: number;
  readonly endMs?: number;
};

export const SIN_SIPHON_LEAD_IN_MS = 450;

export const DEFAULT_ANIMATION_DURATIONS_MS = {
  ground_slide: 400,
  impact_lunge: 440,
  airborne_arc: 460,
  void_blink_swap: 1150,
  sin_siphon: SIN_SIPHON_LEAD_IN_MS,
  forced_skid_yank: 420,
  stealth_fortify: 680,
  down_shudder: 720,
  ooa_decal: 850,
  deploy_presence: 700,
  ballistic_tracer_single: 280,
  ballistic_tracer_burst: 340,
  ballistic_tracer_shotgun: 300,
  stream_cone: 520,
  piercing_beam: 420,
  lobbed_blast_outbound: 560,
  lobbed_blast_scatter_hop: 310,
  lobbed_blast_detonation: 460,
  lobbed_blast_full: 1020,
  origin_nova: 540,
  melee_clash_standard: 450,
  melee_clash_cleave: 470,
  melee_clash_heavy: 480,
  occult_cast: 480,
  occult_cast_with_donors: 560,
  liturgical_command: 520,
  blood_splatter: 720,
  blood_bloodbath: 840,
  infection_fx: 740,
  sin_fx: 720,
  blessing_cleanse_fx: 720,
  armour_deflect: 680,
  tough_shatter: 820,
  fumble_smoke: 720,
  iron_chain_pin: 780,
  backlash_arc: 700,
  scenario_flare: 740,
  cache_splinter_pop: 780,
  volatile_ichor_splash: 780,
  dangerous_terrain_sparks: 700,
  floating_callout: 920,
  marker_badge_pop: 550,
} as const;

export const DEFAULT_DECAL_DURATIONS_MS = {
  blood_splatter: 1500,
  blood_bloodbath: 1750,
  ooa_decal: 1650,
  void_blink_swap: 2100,
  lobbed_blast_aftermath: 1150,
  lobbed_blast_full: 1710,
  lobbed_blast_scatter_hop: 1460,
  cache_splinter_pop: 1600,
} as const;

export interface LobbedBlastPhaseDurationsMs {
  outboundMs: number;
  hopMs: number;
  detonationMs: number;
  arrivalMs: number;
  totalActiveMs: number;
  totalDecalMs: number;
  hasScatterHop: boolean;
}

/**
 * Computes deliberate `1x` outbound artillery/grenade flight duration (`560–740ms`)
 * scaled smoothly across `6"–36"` world throw/shot distance.
 */
export function computeLobbedOutboundFlightMs(
  from: Point3D,
  to: Point3D
): number {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const frac = clamp01((dist - 6) / 30);
  return Math.round(560 + frac * 180);
}

/**
 * Computes readable `1x` secondary scatter bounce-hop duration (`280–340ms`)
 * scaled smoothly across `1"–6"` hop distance.
 */
export function computeLobbedScatterHopMs(
  aimPoint: Point3D,
  landedPoint: Point3D
): number {
  const dist = Math.hypot(
    landedPoint.x - aimPoint.x,
    landedPoint.y - aimPoint.y
  );
  const frac = clamp01((dist - 1) / 5);
  return Math.round(280 + frac * 60);
}

export function resolveLobbedBlastPhaseDurationsMs(
  spec: Pick<
    Extract<CanvasAnimationSpec, { kind: "lobbed_blast" }>,
    "phase" | "from" | "aimPoint" | "landedPoint"
  >
): LobbedBlastPhaseDurationsMs {
  const landed = spec.landedPoint ?? spec.aimPoint;
  const detonationMs = DEFAULT_ANIMATION_DURATIONS_MS.lobbed_blast_detonation;
  const aftermathMs = DEFAULT_DECAL_DURATIONS_MS.lobbed_blast_aftermath;

  if (spec.phase === "outbound_to_aim") {
    const outboundMs = computeLobbedOutboundFlightMs(spec.from, spec.aimPoint);
    const bounceTickMs = 90;
    return {
      outboundMs,
      hopMs: 0,
      detonationMs: bounceTickMs,
      arrivalMs: outboundMs,
      totalActiveMs: outboundMs + bounceTickMs,
      totalDecalMs: outboundMs + bounceTickMs,
      hasScatterHop: false,
    };
  }

  if (spec.phase === "scatter_hop_and_detonate") {
    const hopMs = computeLobbedScatterHopMs(spec.aimPoint, landed);
    return {
      outboundMs: 0,
      hopMs,
      detonationMs,
      arrivalMs: hopMs,
      totalActiveMs: hopMs + detonationMs,
      totalDecalMs: hopMs + aftermathMs,
      hasScatterHop: true,
    };
  }

  const outboundMs = computeLobbedOutboundFlightMs(spec.from, spec.aimPoint);
  const hasScatterHop =
    Math.hypot(landed.x - spec.aimPoint.x, landed.y - spec.aimPoint.y) > 0.05;
  const hopMs = hasScatterHop
    ? computeLobbedScatterHopMs(spec.aimPoint, landed)
    : 0;
  const arrivalMs = outboundMs + hopMs;
  return {
    outboundMs,
    hopMs,
    detonationMs,
    arrivalMs,
    totalActiveMs: arrivalMs + detonationMs,
    totalDecalMs: arrivalMs + aftermathMs,
    hasScatterHop,
  };
}

export function getDefaultSpecDecalDurationMs(spec: CanvasAnimationSpec): number | undefined {
  if (typeof spec.durationMs === "number" && Number.isFinite(spec.durationMs) && spec.durationMs > 0) {
    return undefined;
  }
  switch (spec.kind) {
    case "blood_fx":
      return spec.variant === "bloodbath"
        ? DEFAULT_DECAL_DURATIONS_MS.blood_bloodbath
        : DEFAULT_DECAL_DURATIONS_MS.blood_splatter;
    case "posture_presence":
      return spec.variant === "ooa_decal"
        ? DEFAULT_DECAL_DURATIONS_MS.ooa_decal
        : undefined;
    case "void_blink_swap":
      return DEFAULT_DECAL_DURATIONS_MS.void_blink_swap;
    case "lobbed_blast":
      if (
        spec.phase === "full_lob_and_detonate" ||
        spec.phase === "scatter_hop_and_detonate"
      ) {
        return resolveLobbedBlastPhaseDurationsMs(spec).totalDecalMs;
      }
      return undefined;
    case "scenario_hazard_fx":
      return spec.variant === "cache_splinter_pop"
        ? DEFAULT_DECAL_DURATIONS_MS.cache_splinter_pop
        : undefined;
    default:
      return undefined;
  }
}

export function getAnimationEndMs(
  anim: Pick<ActiveCanvasAnimation, "startMs" | "durationMs" | "decalDurationMs" | "endMs">
): number {
  if (typeof anim.endMs === "number" && Number.isFinite(anim.endMs)) {
    return anim.endMs;
  }
  const span = Math.max(anim.durationMs, anim.decalDurationMs ?? 0);
  return anim.startMs + span;
}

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
    case "ballistic_tracer":
      if (spec.variant === "automatic_burst") {
        return DEFAULT_ANIMATION_DURATIONS_MS.ballistic_tracer_burst;
      }
      if (spec.variant === "shotgun_fan") {
        return DEFAULT_ANIMATION_DURATIONS_MS.ballistic_tracer_shotgun;
      }
      return DEFAULT_ANIMATION_DURATIONS_MS.ballistic_tracer_single;
    case "stream_cone":
      return DEFAULT_ANIMATION_DURATIONS_MS.stream_cone;
    case "piercing_beam":
      return DEFAULT_ANIMATION_DURATIONS_MS.piercing_beam;
    case "lobbed_blast":
      return resolveLobbedBlastPhaseDurationsMs(spec).totalActiveMs;
    case "origin_nova":
      return DEFAULT_ANIMATION_DURATIONS_MS.origin_nova;
    case "melee_clash":
      if (spec.variant === "cleave_crescent") {
        return DEFAULT_ANIMATION_DURATIONS_MS.melee_clash_cleave;
      }
      if (spec.variant === "heavy_critical") {
        return DEFAULT_ANIMATION_DURATIONS_MS.melee_clash_heavy;
      }
      return DEFAULT_ANIMATION_DURATIONS_MS.melee_clash_standard;
    case "sin_siphon":
      return DEFAULT_ANIMATION_DURATIONS_MS.sin_siphon;
    case "occult_cast":
      return spec.donorPositions &&
        spec.donorPositions.length > 0 &&
        !spec.skipInlineDonorSiphon
        ? DEFAULT_ANIMATION_DURATIONS_MS.occult_cast_with_donors
        : DEFAULT_ANIMATION_DURATIONS_MS.occult_cast;
    case "liturgical_command":
      return DEFAULT_ANIMATION_DURATIONS_MS.liturgical_command;
    case "blood_fx":
      return spec.variant === "bloodbath"
        ? DEFAULT_ANIMATION_DURATIONS_MS.blood_bloodbath
        : DEFAULT_ANIMATION_DURATIONS_MS.blood_splatter;
    case "infection_fx":
      return DEFAULT_ANIMATION_DURATIONS_MS.infection_fx;
    case "sin_fx":
      return DEFAULT_ANIMATION_DURATIONS_MS.sin_fx;
    case "blessing_cleanse_fx":
      return DEFAULT_ANIMATION_DURATIONS_MS.blessing_cleanse_fx;
    case "survivability_fx":
      return spec.variant === "tough_shatter"
        ? DEFAULT_ANIMATION_DURATIONS_MS.tough_shatter
        : DEFAULT_ANIMATION_DURATIONS_MS.armour_deflect;
    case "setback_backlash_fx":
      if (spec.variant === "iron_chain_pin") {
        return DEFAULT_ANIMATION_DURATIONS_MS.iron_chain_pin;
      }
      if (spec.variant === "backlash_arc") {
        return DEFAULT_ANIMATION_DURATIONS_MS.backlash_arc;
      }
      return DEFAULT_ANIMATION_DURATIONS_MS.fumble_smoke;
    case "scenario_hazard_fx":
      if (spec.variant === "cache_splinter_pop") {
        return DEFAULT_ANIMATION_DURATIONS_MS.cache_splinter_pop;
      }
      if (spec.variant === "volatile_ichor_splash") {
        return DEFAULT_ANIMATION_DURATIONS_MS.volatile_ichor_splash;
      }
      if (spec.variant === "dangerous_terrain_sparks") {
        return DEFAULT_ANIMATION_DURATIONS_MS.dangerous_terrain_sparks;
      }
      return DEFAULT_ANIMATION_DURATIONS_MS.scenario_flare;
    case "floating_callout":
      return DEFAULT_ANIMATION_DURATIONS_MS.floating_callout;
    case "marker_badge_pop":
      return DEFAULT_ANIMATION_DURATIONS_MS.marker_badge_pop;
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

function computeHitFlashAlpha(elapsedMs: number, windowMs = 260): number {
  if (elapsedMs < 0 || elapsedMs >= windowMs) return 0;
  const f = elapsedMs / windowMs;
  if (f < 0.18) {
    return clamp01(f / 0.18);
  }
  return clamp01(1 - easeOutQuad((f - 0.18) / 0.82));
}

function computeBadgePopScale(elapsedMs: number, windowMs = 550): number {
  if (elapsedMs < 0 || elapsedMs >= windowMs) return 1;
  const f = elapsedMs / windowMs;
  if (f < 0.22) {
    // Fast pop up to 1.95x
    return 1 + 0.95 * easeOutCubic(f / 0.22);
  }
  // Smooth settle from 1.95x back to 1.0x
  return 1 + 0.95 * (1 - easeOutQuad((f - 0.22) / 0.78));
}

function computeDirectionalKnockPx(
  fromPos: Point3D | undefined,
  worldPos: Point3D,
  elapsedMs: number,
  maxKnockPx: number,
  windowMs = 260
): { ox: number; oy: number } {
  if (!fromPos || elapsedMs < 0 || elapsedMs >= windowMs) {
    return { ox: 0, oy: 0 };
  }
  const dx = worldPos.x - fromPos.x;
  const dy = worldPos.y - fromPos.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-4) return { ox: 0, oy: 0 };
  // Screen Y is inverted relative to world +Y
  const uxScreen = dx / dist;
  const uyScreen = -dy / dist;
  const f = elapsedMs / windowMs;
  const amp =
    f < 0.24
      ? easeOutCubic(f / 0.24)
      : 1 - easeOutQuad((f - 0.24) / 0.76);
  return {
    ox: uxScreen * maxKnockPx * amp,
    oy: uyScreen * maxKnockPx * amp,
  };
}

export function evaluateAnimationPoseForUnit(
  anim: ActiveCanvasAnimation,
  unitId: string,
  logicalPose: Point3D,
  nowMs: number
): VisualUnitPose | null {
  if (anim.durationMs <= 0) return null;
  const endMs = getAnimationEndMs(anim);
  if (nowMs >= endMs) return null;

  const isDelayedPreImpact = nowMs < anim.startMs;
  if (isDelayedPreImpact && !(typeof anim.delayMs === "number" && anim.delayMs > 0)) {
    return null;
  }

  // Clamp progress to t = 0 during pre-impact delayMs holds so knocked-back / falling /
  // downed targets remain strictly at their pre-impact pose until projectile arrival (`startMs`).
  const t = isDelayedPreImpact
    ? 0
    : clamp01((nowMs - anim.startMs) / anim.durationMs);
  const elapsedMs = isDelayedPreImpact ? -1 : nowMs - anim.startMs;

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
    // Once the primary rift burst completes (`startMs + durationMs`), release the unit pose
    // immediately while the lingering ground void-scorch decal continues fading out.
    if (!isDelayedPreImpact && nowMs >= anim.startMs + anim.durationMs) {
      return null;
    }
    const evaluateWarpPose = (
      fromPt: Point3D,
      toPt: Point3D,
      vanishOnly: boolean
    ): VisualUnitPose => {
      if (isDelayedPreImpact) {
        return {
          x: fromPt.x,
          y: fromPt.y,
          z: fromPt.z,
          liftPx: 0,
          offsetPxX: 0,
          offsetPxY: 0,
          alpha: 1,
        };
      }
      // Phase 1 — Departure Implosion (`t = 0.00 -> 0.44`):
      // Hold token at `from`, collapse scale `1.0 -> 0.08`, and fade alpha `1.0 -> 0` by `t = 0.42`.
      if (t < 0.44) {
        const p1 = clamp01(t / 0.44);
        const collapseCurve = p1 * (0.45 + 0.55 * p1);
        const scale = Math.max(0.08, 1.0 - 0.92 * collapseCurve);
        const alpha =
          t <= 0.24 ? 1 : clamp01(1 - (t - 0.24) / (0.42 - 0.24));
        return {
          x: fromPt.x,
          y: fromPt.y,
          z: fromPt.z,
          liftPx: 0,
          offsetPxX: 0,
          offsetPxY: 0,
          alpha,
          scale,
        };
      }
      // Phase 2 — True Void Vanish Gap (`t = 0.44 -> 0.56`, ~138ms completely off-board;
      // or permanent vanish for `vanishOnly` at `t >= 0.44`):
      // Return `alpha = 0` so the destination rift cracks open visibly uncovered.
      if (t < 0.56 || vanishOnly) {
        return {
          x: toPt.x,
          y: toPt.y,
          z: toPt.z,
          liftPx: 0,
          offsetPxX: 0,
          offsetPxY: 0,
          alpha: 0,
          scale: 0.06,
        };
      }
      // Phase 3 — Arrival Rift Eruption (`t = 0.56 -> 1.00`):
      // Materialize at `to`, ramping `alpha: 0 -> 1.0` (`0.56 -> 0.70`)
      // and spring-popping `scale: 0.14 -> 1.20 -> 1.0` (`0.56 -> 0.86`).
      const alpha = clamp01((t - 0.56) / (0.70 - 0.56));
      let scale = 1.0;
      if (t < 0.72) {
        scale = 0.14 + 1.06 * easeOutCubic((t - 0.56) / (0.72 - 0.56));
      } else if (t < 0.86) {
        scale = 1.20 - 0.20 * easeOutQuad((t - 0.72) / (0.86 - 0.72));
      }
      return {
        x: toPt.x,
        y: toPt.y,
        z: toPt.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha,
        scale,
      };
    };

    if (anim.unitId === unitId) {
      return evaluateWarpPose(anim.from, anim.to, Boolean(anim.vanishOnly));
    }
    if (
      anim.partnerUnitId === unitId &&
      anim.partnerFrom &&
      anim.partnerTo
    ) {
      return evaluateWarpPose(anim.partnerFrom, anim.partnerTo, false);
    }
  }

  if (
    anim.kind === "posture_presence" &&
    anim.variant === "down_shudder" &&
    anim.unitId === unitId
  ) {
    if (isDelayedPreImpact) {
      return {
        x: anim.worldPos.x,
        y: anim.worldPos.y,
        z: anim.worldPos.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha: 1,
      };
    }
    // Strong damped horizontal shake (±10px) + optional directional knock & blood hit-flash
    const decay = Math.pow(1 - t, 1.55);
    const shakeX = Math.sin(t * Math.PI * 7) * 10.0 * decay;
    const knock = computeDirectionalKnockPx(
      anim.fromPos,
      anim.worldPos,
      elapsedMs,
      9.5,
      Math.min(280, anim.durationMs)
    );
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(260, anim.durationMs));
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: shakeX + knock.ox,
      offsetPxY: knock.oy,
      alpha: 1,
      ...(flash > 0 ? { hitFlashAlpha: flash, hitFlashTone: "blood" as const } : {}),
    };
  }

  if (anim.kind === "melee_clash" && anim.attackerUnitId === unitId) {
    if (isDelayedPreImpact) {
      return null;
    }
    // Punchy attacker forward jab (10–14px) toward target (screen Y is flipped relative to world +Y)
    const dx = anim.to.x - anim.from.x;
    const dy = anim.to.y - anim.from.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 1e-4) return null;
    const uxScreen = dx / dist;
    const uyScreen = -dy / dist;
    const jabFrac = t < 0.58 ? Math.sin((t / 0.58) * Math.PI) : 0;
    const maxJabPx =
      anim.variant === "heavy_critical"
        ? 14.0
        : anim.variant === "cleave_crescent"
        ? 12.0
        : 10.5;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: uxScreen * jabFrac * maxJabPx,
      offsetPxY: uyScreen * jabFrac * maxJabPx,
      alpha: 1,
    };
  }

  if (isDelayedPreImpact) {
    return null;
  }

  if (anim.kind === "blood_fx" && anim.unitId === unitId) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(260, anim.durationMs));
    const pop = computeBadgePopScale(elapsedMs, Math.min(550, anim.durationMs));
    const knock = computeDirectionalKnockPx(
      anim.fromPos,
      anim.worldPos,
      elapsedMs,
      anim.variant === "bloodbath" ? 12.0 : 9.0,
      Math.min(260, anim.durationMs)
    );
    if (flash <= 0 && pop <= 1.001 && Math.abs(knock.ox) < 0.01 && Math.abs(knock.oy) < 0.01) {
      return null;
    }
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: knock.ox,
      offsetPxY: knock.oy,
      alpha: 1,
      ...(flash > 0 ? { hitFlashAlpha: flash, hitFlashTone: "blood" as const } : {}),
      ...(pop > 1.001 ? { badgePopScaleByKind: { blood: pop } } : {}),
    };
  }

  if (anim.kind === "infection_fx" && anim.unitId === unitId) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(260, anim.durationMs));
    const pop = computeBadgePopScale(elapsedMs, Math.min(550, anim.durationMs));
    if (flash <= 0 && pop <= 1.001) return null;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
      ...(flash > 0 ? { hitFlashAlpha: flash, hitFlashTone: "bile" as const } : {}),
      ...(pop > 1.001 ? { badgePopScaleByKind: { infection: pop } } : {}),
    };
  }

  if (anim.kind === "sin_fx" && anim.unitId === unitId) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(260, anim.durationMs));
    const pop = computeBadgePopScale(elapsedMs, Math.min(550, anim.durationMs));
    if (flash <= 0 && pop <= 1.001) return null;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
      ...(flash > 0
        ? {
            hitFlashAlpha: flash,
            hitFlashTone: (anim.variant === "perversion_snuff" ? "ash" : "gold") as HitFlashTone,
          }
        : {}),
      ...(pop > 1.001 ? { badgePopScaleByKind: { sin: pop } } : {}),
    };
  }

  if (anim.kind === "blessing_cleanse_fx" && anim.unitId === unitId) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(260, anim.durationMs));
    const pop =
      anim.variant === "blessing_glint"
        ? computeBadgePopScale(elapsedMs, Math.min(550, anim.durationMs))
        : 1;
    if (flash <= 0 && pop <= 1.001) return null;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
      ...(flash > 0 ? { hitFlashAlpha: flash, hitFlashTone: "gold" as const } : {}),
      ...(pop > 1.001 ? { badgePopScaleByKind: { blessing: pop } } : {}),
    };
  }

  if (anim.kind === "survivability_fx" && anim.unitId === unitId) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(260, anim.durationMs));
    const knock = computeDirectionalKnockPx(
      anim.fromPos,
      anim.worldPos,
      elapsedMs,
      anim.variant === "tough_shatter" ? 11.5 : 8.0,
      Math.min(260, anim.durationMs)
    );
    if (flash <= 0 && Math.abs(knock.ox) < 0.01 && Math.abs(knock.oy) < 0.01) {
      return null;
    }
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: knock.ox,
      offsetPxY: knock.oy,
      alpha: 1,
      ...(flash > 0 ? { hitFlashAlpha: flash, hitFlashTone: "white" as const } : {}),
    };
  }

  if (anim.kind === "setback_backlash_fx" && anim.unitId === unitId) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(240, anim.durationMs));
    if (flash <= 0) return null;
    const tone: HitFlashTone =
      anim.variant === "backlash_arc"
        ? anim.tone === "blight"
          ? "bile"
          : "blood"
        : "ash";
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
      hitFlashAlpha: flash,
      hitFlashTone: tone,
    };
  }

  if (
    anim.kind === "scenario_hazard_fx" &&
    anim.unitId === unitId &&
    (anim.variant === "volatile_ichor_splash" ||
      anim.variant === "dangerous_terrain_sparks")
  ) {
    const flash = computeHitFlashAlpha(elapsedMs, Math.min(240, anim.durationMs));
    if (flash <= 0) return null;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
      hitFlashAlpha: flash,
      hitFlashTone: anim.hazardTone === "gas" ? "bile" : "blood",
    };
  }

  if (anim.kind === "marker_badge_pop" && anim.unitId === unitId) {
    const pop = computeBadgePopScale(elapsedMs, anim.durationMs);
    if (pop <= 1.001) return null;
    return {
      x: logicalPose.x,
      y: logicalPose.y,
      z: logicalPose.z,
      liftPx: 0,
      offsetPxX: 0,
      offsetPxY: 0,
      alpha: 1,
      badgePopScaleByKind: { [anim.markerKind]: pop },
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

  /**
   * Returns `true` while any enqueued animation's delayed + primary burst window
   * (`nowMs < anim.startMs + anim.durationMs`, where `startMs = enqueueNow + scaledDelayMs`)
   * is still active, excluding lingering `ground_decal` aftermath fade tails (`decalDurationMs`).
   */
  hasActiveAnimations(nowMs?: number): boolean {
    if (this.animations.length === 0) return false;
    const effectiveNow = typeof nowMs === "number" ? nowMs : this.nowFn();
    this.pruneExpiredAt(effectiveNow);
    return this.animations.some(
      (a) => a.durationMs > 0 && effectiveNow < a.startMs + a.durationMs
    );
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

    const baseNow = typeof nowMs === "number" ? nowMs : this.nowFn();
    this.lastStepMs = baseNow;
    this.pruneExpiredAt(baseNow);

    let added = 0;
    for (const spec of specs) {
      const scaledDuration = Math.round(getDefaultSpecDurationMs(spec) * mult);
      if (scaledDuration <= 0) continue;
      const rawDelay =
        typeof spec.delayMs === "number" &&
        Number.isFinite(spec.delayMs) &&
        spec.delayMs > 0
          ? spec.delayMs
          : 0;
      const scaledDelay = Math.round(rawDelay * mult);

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

      const rawDecal = getDefaultSpecDecalDurationMs(spec);
      const scaledDecal =
        typeof rawDecal === "number" && rawDecal > 0
          ? Math.round(rawDecal * mult)
          : undefined;
      const startMs = baseNow + scaledDelay;
      const endMs = startMs + Math.max(scaledDuration, scaledDecal ?? 0);
      const active: ActiveCanvasAnimation = {
        ...spec,
        id: this.nextId++,
        startMs,
        durationMs: scaledDuration,
        ...(scaledDecal !== undefined ? { decalDurationMs: scaledDecal } : {}),
        delayMs: scaledDelay,
        endMs,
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
    let scale = 1;
    let hitFlashAlpha = 0;
    let hitFlashTone: HitFlashTone | undefined;
    let badgePopScaleByKind: Partial<Record<MarkerPopKind, number>> | undefined;

    for (const anim of this.animations) {
      const pose = evaluateAnimationPoseForUnit(anim, unitId, logicalPose, tNow);
      if (!pose) continue;
      if (isUnitPoseMotionAnimation(anim)) {
        x = pose.x;
        y = pose.y;
        z = pose.z;
        liftPx = Math.max(liftPx, pose.liftPx);
        alpha = Math.min(alpha, pose.alpha);
        if (typeof pose.scale === "number" && Number.isFinite(pose.scale)) {
          scale = pose.scale;
        }
      } else {
        offsetPxX += pose.offsetPxX;
        offsetPxY += pose.offsetPxY;
        alpha = Math.min(alpha, pose.alpha);
      }
      if (
        typeof pose.hitFlashAlpha === "number" &&
        pose.hitFlashAlpha > hitFlashAlpha
      ) {
        hitFlashAlpha = pose.hitFlashAlpha;
        hitFlashTone = pose.hitFlashTone;
      }
      if (pose.badgePopScaleByKind) {
        if (!badgePopScaleByKind) badgePopScaleByKind = {};
        for (const k of ["blood", "infection", "sin", "blessing"] as const) {
          const val = pose.badgePopScaleByKind[k];
          if (typeof val === "number" && val > (badgePopScaleByKind[k] ?? 1)) {
            badgePopScaleByKind[k] = val;
          }
        }
      }
    }

    return {
      x,
      y,
      z,
      liftPx,
      offsetPxX,
      offsetPxY,
      alpha,
      ...(Math.abs(scale - 1) > 1e-3 ? { scale } : {}),
      ...(hitFlashAlpha > 0
        ? { hitFlashAlpha, hitFlashTone }
        : {}),
      ...(badgePopScaleByKind ? { badgePopScaleByKind } : {}),
    };
  }

  snapInFlightUnitMotions(nowMs?: number): number {
    const before = this.animations.length;
    if (before === 0) return 0;
    const tNow = typeof nowMs === "number" ? nowMs : this.nowFn();
    let changed = 0;
    const nextAnims: ActiveCanvasAnimation[] = [];
    for (const anim of this.animations) {
      if (isUnitPoseMotionAnimation(anim)) {
        changed += 1;
        continue;
      }
      // Zero pending delayMs holds on unit-pose reaction/offset and impact FX animations
      // so rapid human inputs never leave stale delayed effects behind, while letting passive
      // decals and floating callouts fade naturally.
      if (
        tNow < anim.startMs &&
        ((anim.kind === "posture_presence" && anim.variant === "down_shudder") ||
          anim.kind === "melee_clash" ||
          anim.kind === "blood_fx" ||
          anim.kind === "infection_fx" ||
          anim.kind === "sin_fx" ||
          anim.kind === "blessing_cleanse_fx" ||
          anim.kind === "survivability_fx" ||
          anim.kind === "setback_backlash_fx" ||
          anim.kind === "scenario_hazard_fx" ||
          anim.kind === "floating_callout" ||
          anim.kind === "marker_badge_pop")
      ) {
        const span = Math.max(anim.durationMs, anim.decalDurationMs ?? 0);
        nextAnims.push({
          ...anim,
          startMs: tNow,
          delayMs: 0,
          endMs: tNow + span,
        });
        changed += 1;
        continue;
      }
      nextAnims.push(anim);
    }
    this.animations = nextAnims;
    if (this.animations.length === 0) {
      this.stopLoop();
    }
    if (changed > 0) {
      this.onFrameRender?.();
    }
    return changed;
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
      (anim) => nowMs < getAnimationEndMs(anim)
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
