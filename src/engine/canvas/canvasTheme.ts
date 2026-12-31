/**
 * Rules-agnostic visual theme tokens for 2.5D tabletop canvas rendering,
 * cross-section LoS slices, Quick-Start legend swatches, and vector FX.
 * Strictly zero faction, equipment, ability, or scenario IDs.
 */

export interface BoardMatTheme {
  readonly shadowColor: string;
  readonly matInnerStop: string;
  readonly matOuterStop: string;
  readonly sliceBg: string;
  readonly legendGroundFill: string;
  readonly minorGridRgb: string;
  readonly majorGridStroke: string;
  readonly majorGridRgb: string;
  readonly centerCrosshairStroke: string;
  readonly frameStroke: string;
  readonly coordLabelFill: string;
  readonly axisZeroLabelFill: string;
  readonly axisMutedLabelFill: string;
  readonly compassNorthFill: string;
  readonly compassSouthFill: string;
  readonly voidInk: string;
}

export const BOARD_MAT_THEME: BoardMatTheme = {
  shadowColor: "rgba(0, 0, 0, 0.72)",
  matInnerStop: "#1a1f24",
  matOuterStop: "#12161a",
  sliceBg: "#0c1015",
  legendGroundFill: "#161b20",
  minorGridRgb: "220, 214, 198",
  majorGridStroke: "rgba(212, 168, 67, 0.17)",
  majorGridRgb: "212, 168, 67",
  centerCrosshairStroke: "rgba(212, 168, 67, 0.35)",
  frameStroke: "#6e6249",
  coordLabelFill: "#9d988c",
  axisZeroLabelFill: "#d4a843",
  axisMutedLabelFill: "#7f8691",
  compassNorthFill: "rgba(214, 92, 102, 0.78)",
  compassSouthFill: "rgba(92, 190, 209, 0.82)",
  voidInk: "#0b0d10",
};

export interface SideTokenPalette {
  readonly baseGradInner: string;
  readonly baseGradOuter: string;
  readonly rimStroke: string;
  readonly facingNotchFill: string;
  readonly dzFill: string;
  readonly dzStroke: string;
  readonly dzPillBg: string;
  readonly dzPillBorder: string;
  readonly auraFill: string;
  readonly auraStroke: string;
  readonly auraBadgeBorder: string;
  readonly auraBadgeFg: string;
  readonly markerRim: string;
  readonly guideStroke: string;
  readonly guideFg: string;
  readonly silhouetteFill: string;
  readonly silhouetteVisibleFill: string;
  readonly silhouetteShadowFill: string;
  readonly silhouetteStroke: string;
  readonly silhouetteLabelFg: string;
  readonly bodyCoreFill: string;
  readonly bodyCoreStroke: string;
  readonly bodyCoreLabelFg: string;
  readonly bodyCoreHatch: string;
}

export interface SideTokenTheme {
  readonly south: SideTokenPalette;
  readonly north: SideTokenPalette;
  readonly activeTurnHalo: string;
  readonly coActivePartnerRingStroke: string;
  readonly coActivePartnerTetherStroke: string;
  readonly selectionHalo: string;
  readonly hoverHalo: string;
  readonly selectedBrass: string;
  readonly hoveredBrass: string;
  readonly downRingStroke: string;
  readonly ooaCrossStroke: string;
  readonly codeLabelFill: string;
}

export const SIDE_TOKEN_THEME: SideTokenTheme = {
  south: {
    baseGradInner: "#2b6f7e",
    baseGradOuter: "#163b44",
    rimStroke: "#dfb44b",
    facingNotchFill: "#ffe082",
    dzFill: "rgba(38, 118, 135, 0.13)",
    dzStroke: "rgba(84, 188, 209, 0.68)",
    dzPillBg: "rgba(15, 42, 50, 0.93)",
    dzPillBorder: "rgba(84, 188, 209, 0.82)",
    auraFill: "rgba(72, 181, 201, 0.055)",
    auraStroke: "rgba(104, 206, 224, 0.65)",
    auraBadgeBorder: "rgba(104, 206, 224, 0.72)",
    auraBadgeFg: "#8be1f0",
    markerRim: "#58bed1",
    guideStroke: "rgba(92, 190, 209, 0.55)",
    guideFg: "#7dd3fc",
    silhouetteFill: "rgba(50, 146, 166, 0.82)",
    silhouetteVisibleFill: "rgba(62, 172, 194, 0.88)",
    silhouetteShadowFill: "rgba(24, 62, 72, 0.55)",
    silhouetteStroke: "#7ce3f7",
    silhouetteLabelFg: "#9be8f7",
    bodyCoreFill: "rgba(56, 189, 248, 0.34)",
    bodyCoreStroke: "#7dd3fc",
    bodyCoreLabelFg: "#bae6fd",
    bodyCoreHatch: "rgba(125, 211, 252, 0.32)",
  },
  north: {
    baseGradInner: "#992834",
    baseGradOuter: "#52131a",
    rimStroke: "#cf8a4c",
    facingNotchFill: "#f5b97a",
    dzFill: "rgba(156, 40, 52, 0.13)",
    dzStroke: "rgba(219, 86, 98, 0.68)",
    dzPillBg: "rgba(54, 16, 22, 0.93)",
    dzPillBorder: "rgba(219, 86, 98, 0.82)",
    auraFill: "rgba(219, 86, 98, 0.055)",
    auraStroke: "rgba(235, 112, 122, 0.65)",
    auraBadgeBorder: "rgba(235, 112, 122, 0.72)",
    auraBadgeFg: "#f59ca4",
    markerRim: "#f06e7c",
    guideStroke: "rgba(214, 92, 102, 0.55)",
    guideFg: "#fda4af",
    silhouetteFill: "rgba(184, 52, 66, 0.82)",
    silhouetteVisibleFill: "rgba(214, 72, 86, 0.88)",
    silhouetteShadowFill: "rgba(82, 22, 29, 0.55)",
    silhouetteStroke: "#f7949e",
    silhouetteLabelFg: "#ffb8c0",
    bodyCoreFill: "rgba(248, 113, 113, 0.36)",
    bodyCoreStroke: "#fca5a5",
    bodyCoreLabelFg: "#fecaca",
    bodyCoreHatch: "rgba(252, 165, 165, 0.34)",
  },
  activeTurnHalo: "#34d399",
  coActivePartnerRingStroke: "#38bdf8",
  coActivePartnerTetherStroke: "rgba(56, 189, 248, 0.72)",
  selectionHalo: "#ffe07d",
  hoverHalo: "rgba(255, 224, 125, 0.55)",
  selectedBrass: "#f0c75e",
  hoveredBrass: "#e5d5a7",
  downRingStroke: "#fbbf24",
  ooaCrossStroke: "#ef4444",
  codeLabelFill: "#f7f3e8",
};

/**
 * Rules-agnostic visual tokens for transient UI-hover partner locator rings,
 * rim badges, and anchor->partner dashed tethers (`M8A.3`).
 */
export const PARTNER_LOCATOR_THEME = {
  haloOuterGlow: "rgba(56, 189, 248, 0.24)",
  obsidianBacking: "rgba(8, 10, 14, 0.88)",
  outerRingStroke: "#38bdf8",
  innerRingStroke: "#ffe07d",
  tetherBacking: "rgba(8, 10, 14, 0.82)",
  tetherStroke: "rgba(255, 224, 125, 0.92)",
  tetherAccentStroke: "#38bdf8",
  rimPillBg: "rgba(10, 22, 34, 0.95)",
  rimPillBorder: "#38bdf8",
  rimPillFg: "#e0f2fe",
} as const;

export const TERRAIN_MATERIAL_THEME = {
  sunkenTrench: {
    fill: "rgba(33, 25, 20, 0.8)",
    legendFill: "rgba(33, 25, 20, 0.92)",
    stroke: "#9c7853",
    sliceWallStroke: "#a8825a",
    sliceCavityFill: "rgba(20, 15, 12, 0.65)",
  },
  difficultGround: {
    fill: "rgba(94, 80, 58, 0.42)",
    legendFill: "rgba(94, 80, 58, 0.56)",
    stroke: "#bfa378",
  },
  crater: {
    legendOuterFill: "rgba(66, 56, 44, 0.72)",
    legendOuterStroke: "#a89068",
    legendInnerFill: "rgba(26, 22, 18, 0.78)",
  },
  lowCover: {
    fill: "rgba(126, 102, 66, 0.62)",
    stroke: "#deb97e",
  },
  trenchWall: {
    fill: "rgba(86, 72, 52, 0.64)",
    stroke: "#c2a174",
  },
  raisedEarthwork: {
    fill: "rgba(86, 70, 50, 0.74)",
    stroke: "#c2a174",
  },
  walkableRamp: {
    fill: "rgba(92, 74, 52, 0.76)",
    stroke: "#b89668",
  },
  rockyPlateau: {
    fill: "rgba(74, 68, 60, 0.82)",
    stroke: "#a89f91",
  },
  hill: {
    fill: "rgba(74, 92, 62, 0.48)",
    stroke: "#9ebd84",
  },
  ferroConcrete: {
    fill: "rgba(58, 67, 79, 0.90)",
    stroke: "#9aa8ba",
  },
  sheerWall: {
    fill: "rgba(44, 50, 60, 0.90)",
    legendFill: "rgba(44, 50, 60, 0.94)",
    stroke: "#cbd5e1",
    outerArchStroke: "#f1f5f9",
  },
  blocker: {
    fill: "rgba(52, 58, 68, 0.82)",
    stroke: "#cbd5e1",
  },
  ruin: {
    fill: "rgba(74, 82, 94, 0.58)",
    stroke: "#a3b1c2",
  },
  landmark: {
    fill: "rgba(54, 63, 76, 0.9)",
    stroke: "#94a3b8",
  },
  courtyardPlaza: {
    fill: "rgba(62, 66, 74, 0.34)",
    stroke: "rgba(148, 160, 174, 0.48)",
  },
  ichorPit: {
    fill: "rgba(22, 24, 34, 0.90)",
    stroke: "#7e8a9c",
  },
  upperFloorMid: {
    fill: "rgba(68, 82, 96, 0.64)",
    legendFill: "rgba(68, 82, 96, 0.78)",
    stroke: "#93c5fd",
  },
  upperFloorHigh: {
    fill: "rgba(88, 76, 108, 0.68)",
    stroke: "#d8b4fe",
  },
  bridge: {
    fill: "rgba(52, 38, 25, 0.86)",
    stroke: "#c9965b",
    sliceSlabFill: "rgba(116, 86, 52, 0.84)",
    sliceSlabStroke: "#f0c75e",
  },
  ladder: {
    fill: "rgba(20, 74, 58, 0.78)",
    stroke: "#34d399",
  },
  window: {
    fill: "rgba(168, 130, 72, 0.56)",
    stroke: "#facc15",
  },
  smoke: {
    fill: "rgba(148, 163, 184, 0.11)",
    stroke: "rgba(203, 213, 225, 0.38)",
    sliceFill: "rgba(148, 163, 184, 0.28)",
    sliceStroke: "#cbd5e1",
    legendFill: "rgba(148, 163, 184, 0.38)",
    legendStroke: "#cbd5e1",
  },
  dangerousFire: {
    fill: "rgba(180, 52, 20, 0.48)",
    legendFill: "rgba(180, 52, 20, 0.54)",
    stroke: "#fb923c",
  },
  dangerousGas: {
    fill: "rgba(116, 148, 28, 0.42)",
    legendFill: "rgba(116, 148, 28, 0.48)",
    stroke: "#bef264",
  },
  dangerousGeneric: {
    fill: "rgba(138, 48, 34, 0.42)",
    stroke: "#e06d53",
  },
  mined: {
    fill: "rgba(154, 52, 18, 0.44)",
    stroke: "#fb923c",
  },
  barbedWire: {
    fill: "rgba(68, 44, 34, 0.38)",
    stroke: "#b87352",
    presetFill: "rgba(104, 56, 38, 0.46)",
    presetStroke: "#e58e65",
  },
  impassableHazard: {
    fill: "rgba(32, 16, 18, 0.88)",
    stroke: "#f87171",
  },
  impassableSolid: {
    fill: "rgba(44, 50, 60, 0.9)",
    stroke: "#94a3b8",
  },
  sliceSolidBlock: {
    elevatedFill: "rgba(64, 74, 88, 0.72)",
    groundFill: "rgba(92, 78, 56, 0.45)",
    elevatedStroke: "#b8c7d9",
    groundStroke: "#bfa378",
  },
} as const;

export const XRAY_ELEVATION_THEME = {
  ground: {
    fillTint: "rgba(148, 163, 184, 0.08)",
    strokeTint: "rgba(148, 163, 184, 0.45)",
  },
  sunken: {
    fillTint: "rgba(217, 119, 6, 0.22)",
    strokeTint: "#f59e0b",
    badgeFg: "#fde68a",
  },
  midElevated: {
    fillTint: "rgba(45, 212, 191, 0.22)",
    strokeTint: "#2dd4bf",
    badgeFg: "#ccfbf1",
    microBadgeFg: "#99f6e4",
  },
  highElevated: {
    fillTint: "rgba(192, 132, 254, 0.26)",
    strokeTint: "#e879f9",
    badgeFg: "#fae8ff",
    microBadgeFg: "#f5d0fe",
  },
  ledgeRim: {
    stroke: "rgba(251, 113, 133, 0.92)",
    insetStroke: "rgba(251, 113, 133, 0.52)",
    legendStroke: "rgba(251, 113, 133, 0.96)",
    legendInsetStroke: "rgba(251, 113, 133, 0.58)",
  },
  openClimb: {
    bg: "rgba(6, 42, 34, 0.94)",
    ladderBg: "rgba(6, 40, 32, 0.94)",
    ladderFill: "rgba(16, 185, 129, 0.28)",
    stroke: "#34d399",
    fg: "#a7f3d0",
  },
  sheerClimb: {
    bg: "rgba(48, 26, 6, 0.94)",
    stroke: "#f59e0b",
    fg: "#fde68a",
  },
  hudBanner: {
    bg: "rgba(9, 16, 24, 0.92)",
    stroke: "#38bdf8",
    fg: "#e0f2fe",
  },
  pillBg: "rgba(9, 13, 18, 0.94)",
  microPillBg: "rgba(11, 14, 19, 0.94)",
  aperturePillBg: "rgba(16, 20, 28, 0.94)",
} as const;

export const LOS_AND_RING_THEME = {
  los: {
    clear: {
      stroke: "#34d399",
      secondaryRay: "rgba(52, 211, 153, 0.72)",
      coneFill: "rgba(52, 211, 153, 0.09)",
      bg: "rgba(9, 34, 26, 0.95)",
      fg: "#d1fae5",
    },
    partial: {
      stroke: "#fbbf24",
      horizonRay: "rgba(251, 191, 36, 0.75)",
      coneFill: "rgba(251, 191, 36, 0.12)",
      bg: "rgba(42, 28, 6, 0.95)",
      fg: "#fef3c7",
    },
    blocked: {
      stroke: "#f87171",
      secondaryRay: "rgba(248, 113, 113, 0.72)",
      occludedRay: "rgba(248, 113, 113, 0.6)",
      sliceOccludedRay: "rgba(248, 113, 113, 0.34)",
      clipMark: "#fca5a5",
      bg: "rgba(48, 14, 18, 0.95)",
      fg: "#fee2e2",
    },
    melee: {
      stroke: "#f0c75e",
    },
    eyeMarkerFill: "#ffe07d",
  },
  moveLoS: {
    moveSolid: "#34d399",
    moveLong: "#2dd4bf",
    dash: "#fbbf24",
    scout: "#94a3b8",
  },
  rings: {
    move: {
      stroke: "rgba(94, 234, 212, 0.88)",
      staticStroke: "rgba(94, 234, 212, 0.82)",
      flatRefStroke: "rgba(94, 234, 212, 0.24)",
      fill: "rgba(45, 212, 191, 0.048)",
      staticFill: "rgba(45, 212, 191, 0.038)",
      fg: "#ccfbf1",
    },
    charge: {
      stroke: "rgba(251, 146, 60, 0.88)",
      staticStroke: "rgba(251, 146, 60, 0.85)",
      flatRefStroke: "rgba(251, 146, 60, 0.24)",
      fill: "rgba(251, 146, 60, 0.045)",
      staticFill: "rgba(251, 146, 60, 0.04)",
      fg: "#fed7aa",
    },
    retreat: {
      stroke: "rgba(248, 113, 113, 0.85)",
      staticStroke: "rgba(248, 113, 113, 0.82)",
      flatRefStroke: "rgba(248, 113, 113, 0.24)",
      fill: "rgba(248, 113, 113, 0.045)",
      staticFill: "rgba(248, 113, 113, 0.04)",
      fg: "#fecaca",
    },
    dash: {
      stroke: "rgba(240, 199, 94, 0.58)",
      fill: "rgba(212, 168, 67, 0.025)",
      fg: "#fde68a",
    },
  },
  coverHug: {
    neutralStroke: "#34d399",
    neutralGlow: "rgba(52, 211, 153, 0.28)",
    activeStroke: "#fbbf24",
    activeGlow: "rgba(251, 191, 36, 0.32)",
    flankedStroke: "rgba(148, 163, 184, 0.55)",
    flankedGlow: "rgba(148, 163, 184, 0.16)",
  },
} as const;

export interface EnemyContourPaletteEntry {
  readonly rgb: string;
  readonly text: string;
  readonly dash: readonly number[];
}

export const ENEMY_CONTOUR_PALETTE: readonly EnemyContourPaletteEntry[] = [
  { rgb: "248, 113, 113", text: "#fecaca", dash: [] },
  { rgb: "251, 146, 60", text: "#fed7aa", dash: [10, 4] },
  { rgb: "244, 114, 182", text: "#fbcfe8", dash: [] },
  { rgb: "250, 204, 21", text: "#fef08a", dash: [7, 4] },
  { rgb: "251, 113, 133", text: "#fecdd3", dash: [12, 4, 3, 4] },
  { rgb: "192, 132, 252", text: "#e9d5ff", dash: [] },
];

export type ScenarioThemeTone =
  | "amber"
  | "teal"
  | "crimson"
  | "emerald"
  | "violet"
  | "slate"
  | "muted";

export interface ScenarioToneStyle {
  readonly fill: string;
  readonly stroke: string;
  readonly fg: string;
  readonly discFill: string;
}

const SLATE_SCENARIO_TONE_STYLE: ScenarioToneStyle = {
  fill: "rgba(18, 22, 28, 0.88)",
  stroke: "rgba(148, 163, 184, 0.58)",
  fg: "#cbd5e1",
  discFill: "rgba(51, 65, 85, 0.84)",
};

export const SCENARIO_TONE_STYLES: Record<ScenarioThemeTone, ScenarioToneStyle> = {
  amber: {
    fill: "rgba(38, 25, 8, 0.94)",
    stroke: "#f59e0b",
    fg: "#fde68a",
    discFill: "rgba(180, 83, 9, 0.88)",
  },
  teal: {
    fill: "rgba(9, 34, 42, 0.94)",
    stroke: "#2dd4bf",
    fg: "#ccfbf1",
    discFill: "rgba(15, 118, 110, 0.88)",
  },
  crimson: {
    fill: "rgba(48, 12, 18, 0.94)",
    stroke: "#f43f5e",
    fg: "#fecdd3",
    discFill: "rgba(159, 18, 57, 0.88)",
  },
  emerald: {
    fill: "rgba(6, 40, 32, 0.94)",
    stroke: "#34d399",
    fg: "#a7f3d0",
    discFill: "rgba(5, 150, 105, 0.88)",
  },
  violet: {
    fill: "rgba(28, 16, 44, 0.94)",
    stroke: "#a78bfa",
    fg: "#ddd6fe",
    discFill: "rgba(124, 58, 237, 0.88)",
  },
  slate: SLATE_SCENARIO_TONE_STYLE,
  muted: SLATE_SCENARIO_TONE_STYLE,
};

/**
 * Pre-seeded rules-agnostic grimdark vector FX palette for M7F kinetic & combat effects.
 */
export const GRIMDARK_FX_THEME = {
  tarnishedBrass: {
    primary: "#d4a843",
    bright: "#f0c75e",
    dim: "#8a6d2b",
    glow: "rgba(212, 168, 67, 0.42)",
  },
  gunsmokeSoot: {
    primary: "#64748b",
    dark: "#2b313a",
    wisp: "rgba(148, 163, 184, 0.45)",
    plume: "rgba(30, 36, 44, 0.72)",
  },
  sharpIronSpark: {
    primary: "#e2e8f0",
    core: "#f8fafc",
    steel: "#94a3b8",
    spark: "#fde68a",
  },
  boneIvoryGlint: {
    primary: "#f5f0e6",
    warm: "#e6dcc8",
    glint: "#fffbeb",
    shadow: "rgba(245, 240, 230, 0.36)",
  },
  darkCrimsonSplatter: {
    primary: "#991b1b",
    bright: "#dc2626",
    arterial: "#ef4444",
    specular: "#fecaca",
    mist: "rgba(153, 27, 27, 0.55)",
  },
  sulfurCrimsonEmber: {
    primary: "#ea580c",
    ember: "#fb923c",
    flare: "#f97316",
    hotCore: "#fef08a",
    halo: "rgba(234, 88, 12, 0.45)",
  },
  oliveMiasmaSpore: {
    primary: "#84cc16",
    toxic: "#bef264",
    brightCore: "#ecfccb",
    haze: "rgba(116, 148, 28, 0.48)",
    spore: "#d9f99d",
  },
  gravelEarthDust: {
    primary: "#a89068",
    ochre: "#bfa378",
    mud: "#6b553b",
    cloud: "rgba(138, 114, 82, 0.46)",
  },
  abyssalPlum: {
    primary: "#6b21a8",
    violet: "#9333ea",
    bright: "#c084fc",
    pool: "rgba(88, 28, 135, 0.52)",
  },
  blightChartreuse: {
    primary: "#84cc16",
    bright: "#a3e635",
    ichor: "#3f6212",
    stain: "rgba(63, 98, 18, 0.56)",
    spore: "#d9f99d",
  },
  sacredGold: {
    primary: "#e5b84b",
    bright: "#fde68a",
    ivory: "#fffbeb",
    halo: "rgba(229, 184, 75, 0.44)",
  },
  phosphorTracer: {
    primary: "#67e8f9",
    core: "#ecfeff",
    glow: "rgba(103, 232, 249, 0.48)",
  },
  ironChain: {
    primary: "#94a3b8",
    dark: "#334155",
    barb: "#dc2626",
    glint: "#f8fafc",
  },
  contrastBacking: {
    obsidianHalo: "rgba(8, 10, 13, 0.85)",
    calloutPillBg: "rgba(11, 13, 16, 0.90)",
  },
  hitFlashFill: {
    blood: "rgba(239, 68, 68, 0.72)",
    white: "rgba(248, 250, 252, 0.76)",
    bile: "rgba(190, 242, 100, 0.70)",
    gold: "rgba(240, 199, 94, 0.68)",
    ash: "rgba(148, 163, 184, 0.64)",
  },
  hitFlashRim: {
    blood: "#fecaca",
    white: "#ffffff",
    bile: "#ecfccb",
    gold: "#fffbeb",
    ash: "#e2e8f0",
  },
  calloutBorder: {
    blood: "#ef4444",
    bloodbath: "#f87171",
    crit: "#fde047",
    infection: "#bef264",
    sin: "#fb923c",
    sin_snuff: "#94a3b8",
    blessing: "#f0c75e",
    cleanse: "#f5f0e6",
    armour: "#e2e8f0",
    tough: "#f0c75e",
    down: "#fbbf24",
    ooa: "#ef4444",
    fumble: "#fb923c",
    fear: "#cbd5e1",
    hazard: "#f97316",
    teleport: "#c084fc",
  },
  calloutFg: {
    blood: "#fecaca",
    bloodbath: "#fff1f2",
    crit: "#fef9c3",
    infection: "#ecfccb",
    sin: "#ffedd5",
    sin_snuff: "#e2e8f0",
    blessing: "#fffbeb",
    cleanse: "#fffbeb",
    armour: "#f8fafc",
    tough: "#fef3c7",
    down: "#fef3c7",
    ooa: "#fff1f2",
    fumble: "#fed7aa",
    fear: "#f1f5f9",
    hazard: "#ffedd5",
    teleport: "#f3e8ff",
  },
} as const;

/**
 * Rules-agnostic visual tokens for elevation-layered translucent Objective `( + )` floor reticles.
 */
export const OBJECTIVE_RETICLE_THEME = {
  obsidianHalo: "rgba(8, 10, 14, 0.72)",
  selectedHalo: "#f5d061",
  hoverHalo: "rgba(245, 208, 97, 0.58)",
  priorityHalo: "rgba(251, 191, 36, 0.92)",
  neutral: {
    ringStroke: "rgba(224, 180, 76, 0.92)",
    ringWash: "rgba(224, 180, 76, 0.11)",
    innerRingStroke: "rgba(247, 238, 215, 0.45)",
    crosshairStroke: "rgba(247, 238, 215, 0.72)",
  },
  south: {
    ringStroke: "rgba(88, 190, 209, 0.95)",
    ringWash: "rgba(56, 189, 248, 0.13)",
    innerRingStroke: "rgba(139, 225, 240, 0.52)",
    crosshairStroke: "rgba(186, 230, 253, 0.78)",
  },
  north: {
    ringStroke: "rgba(240, 110, 124, 0.95)",
    ringWash: "rgba(244, 63, 94, 0.13)",
    innerRingStroke: "rgba(253, 164, 175, 0.52)",
    crosshairStroke: "rgba(254, 205, 211, 0.78)",
  },
  contested: {
    ringStroke: "rgba(250, 204, 21, 0.95)",
    ringWash: "rgba(245, 158, 11, 0.14)",
    innerRingStroke: "rgba(253, 224, 71, 0.54)",
    crosshairStroke: "rgba(254, 240, 138, 0.78)",
  },
} as const;

/**
 * Rules-agnostic visual tokens for transient Multi-Ghost Pre-Activation Scouting (`👁 SCOUT`).
 */
export const SCOUT_GHOST_THEME = {
  south: {
    discFill: "rgba(38, 118, 135, 0.34)",
    rimStroke: "#58bed1",
    tetherStroke: "rgba(88, 190, 209, 0.52)",
    codeFill: "#e0f2fe",
  },
  north: {
    discFill: "rgba(156, 40, 52, 0.34)",
    rimStroke: "#f06e7c",
    tetherStroke: "rgba(240, 110, 124, 0.52)",
    codeFill: "#ffe4e6",
  },
  focusedHalo: "#f5d061",
  orderBadgeBg: "rgba(11, 14, 19, 0.94)",
  orderBadgeFg: "#fef3c7",
  orderBadgeBorder: "rgba(240, 199, 94, 0.85)",
  tiers: {
    move: {
      bg: "rgba(8, 36, 44, 0.94)",
      border: "#22d3ee",
      fg: "#a5f3fc",
    },
    move_dash: {
      bg: "rgba(44, 28, 6, 0.94)",
      border: "#fbbf24",
      fg: "#fde68a",
    },
    scout: {
      bg: "rgba(28, 18, 46, 0.94)",
      border: "#a78bfa",
      fg: "#ddd6fe",
    },
  },
  exposure: {
    clearStroke: "rgba(248, 113, 113, 0.88)",
    coverStroke: "rgba(251, 191, 36, 0.85)",
    ignoreCoverStroke: "rgba(251, 113, 133, 0.90)",
    indirectStroke: "rgba(167, 139, 250, 0.56)",
    pillBg: "rgba(13, 16, 22, 0.92)",
    clearFg: "#fecaca",
    coverFg: "#fde68a",
    ignoreCoverFg: "#fda4af",
    indirectFg: "#ddd6fe",
  },
  outgoing: {
    clearStroke: "#34d399",
    coverStroke: "#fbbf24",
    ignoreCoverStroke: "#2dd4bf",
    indirectStroke: "rgba(167, 139, 250, 0.72)",
    blockedStroke: "#f87171",
    pillBg: "rgba(11, 14, 20, 0.94)",
  },
  trade: {
    can_shoot_only: {
      stroke: "#22d3ee",
      fg: "#a5f3fc",
      pillBg: "rgba(8, 34, 42, 0.94)",
      glyph: "→",
    },
    mutual_trade: {
      stroke: "#fbbf24",
      fg: "#fde68a",
      pillBg: "rgba(44, 28, 6, 0.94)",
      glyph: "↔",
    },
    exposed_only: {
      stroke: "#f87171",
      fg: "#fecaca",
      pillBg: "rgba(46, 12, 18, 0.94)",
      glyph: "←",
    },
  },
} as const;

/**
 * Rules-agnostic cohesive 3D masonry & aperture trim tokens for `pieceInspector3d.ts` (`M7F.9`).
 * Ensures solid windowsill bases (`[floorZ, blockingZ]`), doorway overhead lintels
 * (`[undersideZ, topZ]`), and adjacent `wall` blocks share one continuous masonry material.
 */
export const INSPECTOR_3D_MASONRY_THEME = {
  wall: {
    topFill: "rgba(74, 84, 98, 0.94)",
    sideFillLight: "rgba(56, 65, 78, 0.94)",
    sideFillDark: "rgba(38, 45, 55, 0.96)",
    stroke: TERRAIN_MATERIAL_THEME.sheerWall.stroke,
    highlightStroke: "#f8fafc",
  },
  aperture: {
    windowFrameStrokeDefault: "rgba(250, 204, 21, 0.68)",
    windowFrameFillDefault: "rgba(250, 204, 21, 0.05)",
    windowSillTrimDefault: "#facc15",
    windowFrameStrokeXRay: "#facc15",
    windowFrameFillXRay: "rgba(250, 204, 21, 0.20)",
    doorFrameStrokeDefault: "rgba(52, 211, 153, 0.62)",
    doorFrameFillDefault: "rgba(52, 211, 153, 0.04)",
    doorFrameStrokeXRay: "#34d399",
    doorFrameFillXRay: "rgba(52, 211, 153, 0.20)",
    breachThresholdStrokeDefault: "rgba(34, 211, 238, 0.44)",
    breachThresholdFillDefault: "rgba(34, 211, 238, 0.04)",
    breachFrameStrokeXRay: "#22d3ee",
    breachFrameFillXRay: "rgba(34, 211, 238, 0.16)",
  },
} as const;

/**
 * Rules-agnostic visual tokens for capped sky-high / infinite-height obscuring
 * LoS volumes (`blockingZ >= 20"`) in `pieceInspector3d.ts` (`M7F.9b`).
 */
export const INSPECTOR_3D_VOLUME_PLUME_THEME = {
  sideFillLight: "rgba(148, 163, 184, 0.16)",
  sideFillDark: "rgba(100, 116, 139, 0.21)",
  topWashFill: "rgba(203, 213, 225, 0.08)",
  rimStroke: "rgba(203, 213, 225, 0.62)",
  wispStroke: "rgba(226, 232, 240, 0.44)",
  pillBg: "rgba(12, 16, 24, 0.90)",
  pillBorder: "rgba(203, 213, 225, 0.68)",
  pillFg: "#e2e8f0",
} as const;
