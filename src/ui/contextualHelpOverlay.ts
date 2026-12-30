/* ============================================================================
 * M6F — Live-DOM Contextual HUD Help Overlay (`F1`)
 * Pure `src/ui/` overlay with zero `MatchState` fields and safe headless guards.
 *
 * Modes:
 * - `"zones"` (`🗺 Zone Overview`): ~6–8 dynamic non-overlapping callouts with
 *   smooth cubic-Bezier SVG leader arrows to visible HUD zones.
 * - `"inspect"` (`ⓘ Inspect Controls`): Dashed outlines + corner `ⓘ` badges
 *   on live controls; hover/click opens a 2-part Inspect Popover Card showing
 *   `In Trench Box:` and `Tabletop v1.1 Rule:` without mutating underlying UI.
 * ========================================================================== */

export type HelpOverlayMode = "inspect" | "zones";

export type HelpAccentTone = "brass" | "cyan" | "emerald" | "amber" | "violet";

export type HelpFacingSide = "top" | "bottom" | "left" | "right";

export interface HelpRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface HelpViewport {
  width: number;
  height: number;
}

export interface HelpPoint {
  x: number;
  y: number;
}

export type HelpZonePreferredSlot =
  | "top-left"
  | "top-center"
  | "top-right"
  | "mid-left"
  | "mid-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right"
  | "center";

export interface ContextualHelpZoneSpec {
  readonly id: string;
  readonly title: string;
  readonly selectors: readonly string[];
  readonly summary: string;
  readonly collapsedSummary?: string;
  readonly collapsedClass?: string;
  readonly bullets?: readonly string[];
  readonly preferredSlot: HelpZonePreferredSlot;
  readonly accent: HelpAccentTone;
  readonly priority: number;
}

export interface ContextualHelpControlSpec {
  readonly id: string;
  readonly title: string;
  readonly shortcut?: string;
  readonly selectors: readonly string[];
  readonly zoneId?: string;
  readonly inTrenchBox: string;
  readonly tabletopRule: string;
  readonly accent?: HelpAccentTone;
}

export interface ZoneLayoutCandidate {
  spec: ContextualHelpZoneSpec;
  targetRect: HelpRect;
  collapsed?: boolean;
  dynamicTitle?: string;
  dynamicSummary?: string;
  cardWidth: number;
  cardHeight: number;
}

export interface ClampedBadgePlacement {
  offsetTop: number;
  offsetLeft: number;
  viewportTop: number;
  viewportLeft: number;
  viewportRight: number;
  viewportBottom: number;
  tuckedTop: boolean;
  tuckedRight: boolean;
}

export interface HelpFloatingHeaderGeometry {
  top: number;
  centerX: number;
  bottom: number;
  stageRect: HelpRect;
  headerRect: HelpRect;
}

export interface UnifiedGuideModalBounds {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
  centerX: number;
}

export interface ZoneCorridorInput {
  viewport: HelpViewport;
  leftDockRect?: HelpRect | null;
  leftDockCollapsed?: boolean;
  rightSidebarRect?: HelpRect | null;
  rightSidebarCollapsed?: boolean;
  headerRect?: HelpRect | null;
  bottomBarRect?: HelpRect | null;
}

export interface MeasuredHelpZone {
  spec: ContextualHelpZoneSpec;
  title: string;
  summary: string;
  collapsed: boolean;
  targetRect: HelpRect;
  cardRect: HelpRect;
  anchorPoint: HelpPoint;
  cardAnchorPoint: HelpPoint;
  targetSide: HelpFacingSide;
  cardSide: HelpFacingSide;
  leaderPath: string;
}

export interface MeasuredHelpControl {
  spec: ContextualHelpControlSpec;
  rect: HelpRect;
  badgeCenter: HelpPoint;
  badgePlacement: ClampedBadgePlacement;
}

export interface HelpHotkeyEventLike {
  key: string;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

export const HELP_HEADER_RESERVED_HEIGHT = 78;
export const HELP_VIEWPORT_MARGIN = 12;
export const HELP_CARD_GAP = 10;
export const HELP_BADGE_SIZE_PX = 20;
export const HELP_BADGE_VIEWPORT_MIN_PX = 3;

export const CONTEXTUAL_HELP_ZONES: readonly ContextualHelpZoneSpec[] = [
  {
    id: "topbar_row1",
    title: "TopBar Row 1 — Referee, History & Camera",
    selectors: ["#top-bar .topbar-row-1"],
    summary:
      "Core tabletop controls: Match/Map Gen, Warband Import, Test Bench picker, Referee toggle, Undo/Redo, Fit/Zoom/Coords, Del/Clear, and Bug Report.",
    bullets: [
      "⚖ Referee unlocks manual adjustments (Ctrl+Z safe)",
      "↶ Undo / ↷ Redo keeps a 50-step snapshot stack",
      "Clear uses a 2-click safety arm during active matches",
    ],
    preferredSlot: "top-left",
    accent: "brass",
    priority: 100,
  },
  {
    id: "topbar_row2",
    title: "TopBar Row 2 — 2.5D Tactical Overlays",
    selectors: ["#top-bar .topbar-row-2"],
    summary:
      "Toggle Move LoS (L), X-Ray (Tab), Threat (T), Auto-Z, Smart Assist, Label density (C), FX & Bot Speed, Help & HUD Guide (F1 / ?), and Auras.",
    bullets: [
      "Auto-Z snaps dropped units to topmost floor elevation",
      "Move LoS shows two-stage sightlines during drags",
      "AURAS switches Off / Selected / All with radius pills",
    ],
    preferredSlot: "top-right",
    accent: "cyan",
    priority: 95,
  },
  {
    id: "left_dock",
    title: "Left Tactical Dock",
    selectors: ["#spawner-drawer"],
    collapsedClass: "collapsed",
    summary:
      "Auto-switches between ⚔ Tactical HUD (live Pre-Game Setup & Terrain Review, TurnHud, Auto-Deploy, ActivationRibbon) and 🧱 Spawner sandbox tools.",
    collapsedSummary:
      "Collapsed window-shade stub — click ◧ TACTICAL DOCK ▾ to expand Pre-Game Setup, TurnHud, Auto-Deploy, Spawner & 2.5D Sightline.",
    preferredSlot: "mid-left",
    accent: "cyan",
    priority: 88,
  },
  {
    id: "los_slice",
    title: "2.5D Sightline Cross-Section",
    selectors: ["#left-dock-los-slot:not(.hidden)", "#left-los-slot"],
    summary:
      "Live vertical elevation slice showing shooter eye-height, target body-core cylinder (0.5x base radius), Down halving, and cover/blocking rays.",
    preferredSlot: "bottom-left",
    accent: "emerald",
    priority: 72,
  },
  {
    id: "right_sidebar",
    title: "Right Tabletop Datasheet",
    selectors: ["#inspector-sidebar"],
    collapsedClass: "collapsed",
    summary:
      "Three-tab inspector: Datasheet (stats, markers, untruncated Battlekit, Abilities & honesty badges, Sandbox/Armoury Editor), Match & Saves, and Dice & Log.",
    collapsedSummary:
      "Collapsed window-shade stub — click ▾ TACTICAL INSPECTOR ◨ to expand unit datasheet, Saves & Dice Log.",
    preferredSlot: "mid-right",
    accent: "brass",
    priority: 90,
  },
  {
    id: "center_stage",
    title: "Active Center Stage",
    selectors: [
      "#welcome-overlay:not(.hidden) .wo-card",
      "#bench-tour-bar:not(.hidden)",
      "#canvas-stage",
    ],
    summary:
      "2.5D battlefield canvas: Right-Drag/Wheel pan & zoom, drag units to stage moves, Backspace pops waypoints, Q / E cycles stacked hover cards, Alt+Click terrain: 3D View.",
    preferredSlot: "center",
    accent: "violet",
    priority: 80,
  },
  {
    id: "bottom_bar",
    title: "Active Bottom Action Bar",
    selectors: [
      "#bottom-combat-slot .is-bottom-bar",
      "#activation-bar .activation-bar",
      "#act-human-turn-prompt",
      "#act-human-deploy-prompt",
      "#bottom-center-hud .activation-bar",
      "#bottom-center-hud",
    ],
    summary:
      "Contextual bottom action bar: ActivationBar (Move/Dash/Shoot/Fight/✦ Spell/★ Actions), horizontal CombatPanel (HIT & INJURY odds, donors, Taedium), or Retreat Free Strike prompts.",
    preferredSlot: "bottom-center",
    accent: "amber",
    priority: 92,
  },
];

export const CONTEXTUAL_HELP_CONTROLS: readonly ContextualHelpControlSpec[] = [
  {
    id: "match_setup",
    title: "Match / Map Gen",
    selectors: ["#tb-open-match-setup"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Opens the live Left-Dock Pre-Game Setup workspace directly on the board (2-click confirmation mid-match) to tune scenario, archetype, seed, presets, or paste warband JSON.",
    tabletopRule:
      "Sets up Scenario 1 (Claim No Man's Land) terrain with live Terrain Review, 4-turn tracker, and Deployment Zone roll-off before Turn 1.",
    accent: "brass",
  },
  {
    id: "pregame_setup",
    title: "Live Pre-Game Setup",
    selectors: ["#pregame-setup-panel:not(.hidden) #pgs-lock-terrain", "#pregame-setup-panel:not(.hidden)"],
    zoneId: "left_dock",
    inTrenchBox:
      "Inline Left-Dock setup workspace: swap Scenario Match or Standalone Map, change Size/Archetype/Symmetry/Seed live on canvas, paste Trench Companion JSON, and toggle Active ↔ Bench reserves.",
    tabletopRule:
      "Locks verified v1.1 Golden Rules terrain (or manual Asymmetric edits for non-builder DZ choice, p. 32) and advances straight to Deployment Zone roll-off.",
    accent: "brass",
  },
  {
    id: "import_warband",
    title: "Import Warband",
    selectors: ["#tb-import-warband"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Opens the Trench Companion JSON importer with clipboard paste, file picker, and pre-deploy reserve staging.",
    tabletopRule:
      "Loads full warband profiles, Battlekit, keywords, and faction traits while flagging unscripted v0.1 items honestly.",
    accent: "cyan",
  },
  {
    id: "test_bench",
    title: "Proving Grounds Test Bench",
    selectors: ["#tb-test-bench"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Opens the 7 pre-staged Proving Ground benches covering 33/33 factions with guided Space-bar tour steps.",
    tabletopRule:
      "Lets players inspect verified v1.1 interactions live (terrain, spells, faction passives, injuries, and reactions).",
    accent: "violet",
  },
  {
    id: "referee",
    title: "Referee Override",
    selectors: ["#tb-referee"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Toggles tabletop hand-of-God mode (Ctrl+Z safe) to bypass action lockouts, drag unactivated models, or adjust states freely.",
    tabletopRule:
      "Supports friendly tabletop rulings, house rules, and manual resolution of edge-case abilities badged ⚠ v0.1.",
    accent: "amber",
  },
  {
    id: "override",
    title: "Override Toggle",
    selectors: ["#act-btn-override", "#act-idle-override"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Temporarily unlocks movement caps, engagement locks, or action limits for the selected model without losing Undo history.",
    tabletopRule:
      "Allows manual correction of disputed positions or tabletop-only special abilities during an active activation.",
    accent: "amber",
  },
  {
    id: "undo_redo",
    title: "Undo / Redo",
    shortcut: "Ctrl+Z / Ctrl+Y",
    selectors: ["#tb-undo", ".tb-history-group"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Steps backward or forward across the 50-step centralized MatchState snapshot history.",
    tabletopRule:
      "Guarantees zero-fear experimentation when testing charge lines, terrain drops, or multi-roll sequences.",
    accent: "brass",
  },
  {
    id: "fit_zoom",
    title: "Fit / Zoom / Coords",
    selectors: ["#tb-fit", ".tb-camera-group"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Recenters and fits the board to the viewport, displays live zoom %, and reads exact cursor coordinates in inches.",
    tabletopRule:
      "Matches standard 48\"x48\" (or scenario-sized) tabletop inch measurements with South edge anchored at Y=0\".",
    accent: "cyan",
  },
  {
    id: "clear_table",
    title: "Clear Table",
    selectors: ["#tb-clear"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Resets to an empty board. Requires a second confirmation click within 4s whenever an active match has models or terrain.",
    tabletopRule:
      "Clears minis and scenery cleanly while keeping Ctrl+Z available to restore the previous table immediately.",
    accent: "amber",
  },
  {
    id: "report_bug",
    title: "Report Bug",
    selectors: ["#tb-report-bug"],
    zoneId: "topbar_row1",
    inTrenchBox:
      "Opens a stay-open popover to copy/download a compact replay JSON or launch a pre-filled GitHub Issue.",
    tabletopRule:
      "Captures the deterministic RNG seed, turn, board state, and action history so any rules discrepancy can be replayed.",
    accent: "cyan",
  },
  {
    id: "move_cap",
    title: "Move Clamp / Free",
    selectors: ['.segmented-group[aria-label="Movement Cap Mode"]'],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Clamp restricts dragged tokens to their legal Move stat (hold Shift mid-drag to bypass); Free allows unrestricted placement.",
    tabletopRule:
      "Enforces standard Move characteristic distance (base-edge measured, accounting for Difficult terrain 2\" per 1\").",
    accent: "cyan",
  },
  {
    id: "auto_z",
    title: "Auto-Z Snap",
    selectors: ["#tb-auto-z"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "When ON, dropping a dragged model automatically snaps its Z elevation to the topmost valid floor beneath its base.",
    tabletopRule:
      "Keeps models seated accurately on -2\" trenches, 0\" ground, and +3\"/+6\" walkable building decks for true 2.5D LoS.",
    accent: "emerald",
  },
  {
    id: "assist",
    title: "Smart Assist Prompts",
    selectors: ["#tb-assist"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "When ON, dropping across elevation changes opens non-blocking Climb, Jump, or 3\"+ Fall prompts with live 2D6 odds.",
    tabletopRule:
      "Applies v1.1 Climb/Jump Action tests and 3\"+ Falling Injury rolls automatically when moving across vertical rims.",
    accent: "emerald",
  },
  {
    id: "melee_range",
    title: "Melee Range Rings",
    selectors: ["#tb-melee-range"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Draws 3D 1\" melee engagement rings and tethers connecting opposing models currently within fight distance.",
    tabletopRule:
      "Models within 1\" base-edge distance are Engaged (limiting movement to Retreat and exposing Free Strikes on exit).",
    accent: "amber",
  },
  {
    id: "threat",
    title: "2.5D Threat Overlay",
    shortcut: "T",
    selectors: ["#tb-threat-mode-group"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Cycles Off / Selected (single-model 2.5D LoS wash & range) / All (combined enemy killzone & live overwatch lines).",
    tabletopRule:
      "Projects true line-of-sight arcs considering blocking walls, infinite-height smoke, elevation, and weapon ranges.",
    accent: "amber",
  },
  {
    id: "move_los",
    title: "Move LoS Sightlines",
    shortcut: "L",
    selectors: ["#tb-move-los"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Shows live two-stage ranged sightlines while dragging or staging movement: solid = Short Range, dashed = Long Range (-1D), amber = Dash Scout.",
    tabletopRule:
      "Lets you preview firing lanes, cover lines, and Long Range (-1 DICE) thresholds before committing a move.",
    accent: "cyan",
  },
  {
    id: "xray",
    title: "Tactical X-Ray View",
    shortcut: "Tab / Hold V",
    selectors: ["#tb-xray"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Switches tall walls/roofs to wireframe, highlights elevation tiers, and draws 1\" ledge rims plus Open/Sheer climb edges.",
    tabletopRule:
      "Reveals hidden interiors, apertures (WIN/DOOR/BREACH), ladder climbs, and 1\" ledge-fall save boundaries.",
    accent: "violet",
  },
  {
    id: "labels",
    title: "Canvas Label Density",
    shortcut: "C",
    selectors: ['.segmented-group[aria-label*="Canvas Label Density"]'],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Cycles Clean (spotlight-only), Tactical (board-wide OBJ & Z badges), and Full (all terrain nameplates & aperture pills).",
    tabletopRule:
      "Keeps busy multi-tier trench boards readable without losing objective markers or elevation readouts.",
    accent: "brass",
  },
  {
    id: "fx_speed",
    title: "FX & Bot Speed",
    selectors: ["#tb-fx-speed"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Cycles tactical canvas motion FX and Sparring Bot beat pacing between ⚡ 1× (280ms beats), ⚡ 2× (140ms beats), and ⚡ Instant (0ms). Preference is saved locally; respects reduced-motion.",
    tabletopRule:
      "Pure visual presentation pacing with zero rules impact — never alters MatchState, RNG, or Undo history.",
    accent: "amber",
  },
  {
    id: "help_legend",
    title: "Help & HUD Guide",
    shortcut: "F1 / ?",
    selectors: ["#tb-legend"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Opens the unified 4-tab Starter Guide & 2.5D Map Legend together with live perimeter ⓘ HUD control inspect and 1-click 7-Zone Overview.",
    tabletopRule:
      "Visual key for trench depths, crater cover, roof elevation, smoke, Difficult/Dangerous terrain, body-core LoS, and live HUD controls.",
    accent: "brass",
  },
  {
    id: "auras",
    title: "Aura Display Mode",
    selectors: ["#tb-aura-mode-group"],
    zoneId: "topbar_row2",
    inTrenchBox:
      "Switches aura rings between Off, Selected (active/hovered model only), and All, paired with radius filter pills.",
    tabletopRule:
      "Visualizes tabletop aura bubbles (e.g., 3\"/4\"/6\"/8\" Fear, Musician, Blessing, or Anti-Infiltrator zones).",
    accent: "cyan",
  },
  {
    id: "left_dock_shade",
    title: "Left Dock Window-Shade",
    selectors: ["#left-dock-shade-toggle"],
    zoneId: "left_dock",
    inTrenchBox:
      "Collapses or expands the Left Tactical Dock (TurnHud, Launchpad, Auto-Deploy, Spawner, and 2.5D Sightline slice).",
    tabletopRule:
      "Frees screen width on 125% DPI laptops while preserving instant access to turn/VP state.",
    accent: "cyan",
  },
  {
    id: "right_dock_shade",
    title: "Right Inspector Window-Shade",
    selectors: ["#right-sidebar-shade-toggle", ".dock-shade-header-right"],
    zoneId: "right_sidebar",
    inTrenchBox:
      "Collapses or expands the Right Tabletop Datasheet, Match/Saves, and Dice & Log sidebar.",
    tabletopRule:
      "Quickly hides or reveals model profiles, Battlekit keywords, and full roll transcripts.",
    accent: "brass",
  },
  {
    id: "launchpad",
    title: "Welcome Launchpad",
    selectors: ["#rib-open-launchpad"],
    zoneId: "left_dock",
    inTrenchBox:
      "Reopens the WelcomeOverlay launchpad to jump into Instant Clash, Match Setup, Warband Import, or Proving Ground Tours.",
    tabletopRule:
      "Fast reset hub without losing undoable state until you explicitly start a new table.",
    accent: "brass",
  },
  {
    id: "auto_deploy",
    title: "Auto-Deploy Remaining",
    selectors: [
      "#thud-autodeploy-all",
      "#act-deploy-autodeploy-all",
      "#thud-autodeploy-bot",
    ],
    zoneId: "left_dock",
    inTrenchBox:
      "Places remaining models automatically into legal Deployment Zone or Infiltrator wave positions.",
    tabletopRule:
      "Follows two-stage Deployment (Standard first, then INFILTRATOR respecting enemy anti-Infiltrator exclusion bubbles).",
    accent: "emerald",
  },
  {
    id: "next_ready",
    title: "Next Ready Unit",
    selectors: ["#rib-next-ready", "#act-human-next-ready"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Selects and pans to the next unactivated friendly model on the board.",
    tabletopRule:
      "Alternating activations continue until all non-Out-of-Action models on both sides have activated once.",
    accent: "cyan",
  },
  {
    id: "end_turn",
    title: "End Turn / Morale",
    selectors: ["#thud-end-turn", "#rib-end-turn"],
    zoneId: "left_dock",
    inTrenchBox:
      "Advances from activations into end-of-turn Objective scoring, Morale checks, and next-turn reset.",
    tabletopRule:
      "Scores controlled objectives and resolves Shaken/Morale checks at the close of each game Turn.",
    accent: "amber",
  },
  {
    id: "glorious_deeds_overlay",
    title: "Glorious Deeds Overlay",
    selectors: [
      "#glorious-deeds-overlay:not(.hidden)",
      "#gd-overlay-toggle",
      "#thud-toggle-deeds",
    ],
    zoneId: "center_stage",
    inTrenchBox:
      "Floating top-left tracker showing active scenario Glorious Deeds, VP weights, and claimed badges; collapses to a compact pill in 1 click without resetting scroll.",
    tabletopRule:
      "Each Glorious Deed can be claimed once per match for bonus VP (Referee mode unlocks manual Claim/Clear overrides).",
    accent: "brass",
  },
  {
    id: "act_move",
    title: "Move Action",
    selectors: ["#act-btn-move"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Arms the active model's standard movement slot for drag-staged pathing with waypoints and live LoS preview.",
    tabletopRule:
      "Standard Move, Charge, and Retreat share the model's single movement slot per activation.",
    accent: "cyan",
  },
  {
    id: "act_charge",
    title: "Charge Action",
    selectors: ["#act-btn-charge"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Enters Charge targeting to roll bonus Charge D6 reach and move directly into melee contact (or diving charge).",
    tabletopRule:
      "Adds +D6\" (or applicable modifier) to Move to reach base-to-base with a declared enemy within 12\" (or extended range).",
    accent: "amber",
  },
  {
    id: "act_retreat",
    title: "Retreat Action",
    selectors: ["#act-btn-retreat"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Disengages a model from <=1\" melee and queues eligible enemies in the Retreat Free Strike confirmation bar.",
    tabletopRule:
      "Leaving melee engagement allows each eligible enemy within 1\" one Free Strike melee attack (with marker spend).",
    accent: "amber",
  },
  {
    id: "act_dash",
    title: "Dash (Risky Action)",
    selectors: ["#act-btn-dash"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Opens the Risky Dash roll panel with Blessing (+1D) / Blood (-1D) marker steppers and live 2D6 success odds.",
    tabletopRule:
      "Risky Action (7+): Success grants a bonus Move; Failure ends the model's activation immediately.",
    accent: "amber",
  },
  {
    id: "act_shoot",
    title: "Shoot Action",
    selectors: ["#act-btn-shoot"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Opens the horizontal CombatPanel in ranged mode showing HIT/INJURY odds pills, itemized modifiers, and target cycling.",
    tabletopRule:
      "Resolves ranged Action Roll (7+), cover/elevation/range modifiers, Armour, Blood/Blessing spend, and Injury Roll.",
    accent: "brass",
  },
  {
    id: "act_fight",
    title: "Fight Action",
    selectors: ["#act-btn-fight"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Opens the horizontal CombatPanel in melee mode with primary/off-hand swings, keyword toggles, and Injury odds.",
    tabletopRule:
      "Resolves melee Action Roll against engaged enemies, applying Defended Obstacle, Off-Hand (-1D), and melee keywords.",
    accent: "amber",
  },
  {
    id: "act_spell",
    title: "Spell / Goetic Power",
    selectors: ["#act-btn-spell", "#act-spell-select"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Opens the caster's dedicated spell selector with 1|2|3 Sin power tiers and 1-click FIFO donor chips.",
    tabletopRule:
      "Only powers listed on the model's resolved known-spell set appear here; Risky spells end activation on failure.",
    accent: "violet",
  },
  {
    id: "act_actions",
    title: "Special Actions (★)",
    selectors: ["#act-btn-special-actions"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Lists non-weapon model ACTIONS (Sacraments, Treat, Orders, Torture, etc.) and pauses cleanly for post-roll choices.",
    tabletopRule:
      "Executes datasheet special ACTIONS separate from standard Shoot/Fight weapon attacks.",
    accent: "emerald",
  },
  {
    id: "act_taedium",
    title: "Taedium / Sloth Option",
    selectors: ["#act-btn-taedium", "#cbt-tog-taedium"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Toggles Taedium on the active attack or action bar when the model has access to that Sloth/Court effect.",
    tabletopRule:
      "Applies the weapon or power's Sloth/Taedium modifier directly in the live HIT/INJURY odds preview.",
    accent: "violet",
  },
  {
    id: "sin_donors",
    title: "Sin / Blood Donor Chips",
    selectors: [".sin-donor-chips", "[data-sin-chip-uid]"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "1-click FIFO marker donor chips showing which board models pay the Blood or Sin cost for the current spell/power.",
    tabletopRule:
      "Spends eligible Blood or Sin markers from friendly/enemy models (within range/rules) without manual bookkeeping.",
    accent: "violet",
  },
  {
    id: "marker_steppers",
    title: "Blessing / Blood Steppers",
    selectors: ["#act-dash-bless-inc", "#act-dash-blood-inc"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Adjusts Blessing (+1D) and opposing Blood (-1D) dice spent on the currently staged roll.",
    tabletopRule:
      "Core Trench Crusade dice economy: +1D per Blessing spent by the actor, -1D per Blood spent by the opponent.",
    accent: "emerald",
  },
  {
    id: "combat_execute",
    title: "Execute Roll / Action",
    selectors: ["#cbt-execute-btn", "#cbt-sp-execute-btn", "#cbt-rfs-roll-btn"],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Commits the currently configured attack, special action, or Retreat Free Strike using digital RNG or physical dice input.",
    tabletopRule:
      "Applies rolled results straight to unit flags, Blood/Infection/Blessing markers, Down/OoA states, and the Combat Log.",
    accent: "brass",
  },
  {
    id: "combat_physical_dice",
    title: "Physical Dice Mode",
    selectors: [
      "#cbt-toggle-manual",
      "#cbt-sp-toggle-manual",
      "#cbt-rfs-toggle-manual",
    ],
    zoneId: "bottom_bar",
    inTrenchBox:
      "Switches between built-in digital D6 rolling and entering real tabletop dice values (comma-separated).",
    tabletopRule:
      "Lets tabletop groups roll physical dice while letting Trench Box calculate modifiers, Armour, and outcomes.",
    accent: "cyan",
  },
  {
    id: "right_tabs",
    title: "Inspector / Match / Dice Tabs",
    selectors: [".rs-tabbed-header"],
    zoneId: "right_sidebar",
    inTrenchBox:
      "Switches the Right Sidebar between unit Datasheet, Match & Saves (.tc-match.json checkpoints), and Dice & Log history.",
    tabletopRule:
      "Keeps untruncated Battlekit, faction rules, honesty badges (📋 Campaign / ⚠ v0.1), and full roll math one click away.",
    accent: "brass",
  },
  {
    id: "bench_tour_controls",
    title: "Guided Tour Stepper",
    shortcut: "Space / Shift+Space",
    selectors: ["#btour-next", "#btour-cta"],
    zoneId: "center_stage",
    inTrenchBox:
      "Steps through the active Proving Ground's 2-beat preview/resolve tour without touching MatchState tracking.",
    tabletopRule:
      "Demonstrates each verified v1.1 rule interaction step-by-step on a deterministic seeded test bench.",
    accent: "violet",
  },
];

/* ============================================================================
 * Pure Headless-Safe Geometry, Filtering & Layout Helpers
 * ========================================================================== */

export function normalizeRect(raw: {
  left: number;
  top: number;
  right?: number;
  bottom?: number;
  width: number;
  height: number;
}): HelpRect {
  const width = Math.max(0, raw.width);
  const height = Math.max(0, raw.height);
  const right = raw.right ?? raw.left + width;
  const bottom = raw.bottom ?? raw.top + height;
  return {
    left: raw.left,
    top: raw.top,
    right,
    bottom,
    width,
    height,
  };
}

export function isRectVisibleInViewport(
  rect: HelpRect,
  viewport: HelpViewport,
  style?: { display?: string; visibility?: string; opacity?: string } | null
): boolean {
  if (rect.width <= 4 || rect.height <= 4) return false;
  if (style) {
    if (style.display === "none") return false;
    if (style.visibility === "hidden") return false;
    if (style.opacity === "0") return false;
  }
  const intersectsX = rect.right > 0 && rect.left < viewport.width;
  const intersectsY = rect.bottom > 0 && rect.top < viewport.height;
  return intersectsX && intersectsY;
}

export function rectsOverlap(a: HelpRect, b: HelpRect, gapPx = 0): boolean {
  return (
    a.left < b.right + gapPx &&
    a.right + gapPx > b.left &&
    a.top < b.bottom + gapPx &&
    a.bottom + gapPx > b.top
  );
}

export function clampRectToViewport(
  rect: HelpRect,
  viewport: HelpViewport,
  opts?: { topMin?: number; margin?: number }
): HelpRect {
  const margin = opts?.margin ?? HELP_VIEWPORT_MARGIN;
  const topMin = opts?.topMin ?? HELP_HEADER_RESERVED_HEIGHT;
  const w = Math.min(rect.width, Math.max(40, viewport.width - margin * 2));
  const h = Math.min(
    rect.height,
    Math.max(40, viewport.height - topMin - margin)
  );
  const maxLeft = Math.max(margin, viewport.width - w - margin);
  const maxTop = Math.max(topMin, viewport.height - h - margin);
  const left = Math.round(Math.max(margin, Math.min(maxLeft, rect.left)));
  const top = Math.round(Math.max(topMin, Math.min(maxTop, rect.top)));
  return {
    left,
    top,
    right: left + w,
    bottom: top + h,
    width: w,
    height: h,
  };
}

function clampVal(v: number, min: number, max: number): number {
  if (min > max) return (min + max) * 0.5;
  return Math.max(min, Math.min(max, v));
}

function sideNormal(side: HelpFacingSide): HelpPoint {
  switch (side) {
    case "top":
      return { x: 0, y: -1 };
    case "bottom":
      return { x: 0, y: 1 };
    case "left":
      return { x: -1, y: 0 };
    case "right":
      return { x: 1, y: 0 };
  }
}

export function computeClampedBadgePlacement(
  hotspotRect: HelpRect,
  viewport: HelpViewport,
  badgeSize = HELP_BADGE_SIZE_PX
): ClampedBadgePlacement {
  const half = Math.round(badgeSize * 0.5);
  let viewportTop = Math.round(hotspotRect.top - half + 2);
  let viewportLeft = Math.round(hotspotRect.right - half - 2);
  let tuckedTop = false;
  let tuckedRight = false;

  if (hotspotRect.top < 14 || viewportTop < HELP_BADGE_VIEWPORT_MIN_PX) {
    viewportTop = Math.max(
      HELP_BADGE_VIEWPORT_MIN_PX,
      Math.round(hotspotRect.top + 1)
    );
    tuckedTop = true;
  }

  if (
    viewport.width - hotspotRect.right < 14 ||
    viewportLeft + badgeSize > viewport.width - HELP_BADGE_VIEWPORT_MIN_PX
  ) {
    viewportLeft = Math.min(
      viewport.width - badgeSize - HELP_BADGE_VIEWPORT_MIN_PX,
      Math.round(hotspotRect.right - badgeSize - 1)
    );
    tuckedRight = true;
  }

  viewportTop = Math.round(
    clampVal(
      viewportTop,
      HELP_BADGE_VIEWPORT_MIN_PX,
      viewport.height - badgeSize - HELP_BADGE_VIEWPORT_MIN_PX
    )
  );
  viewportLeft = Math.round(
    clampVal(
      viewportLeft,
      HELP_BADGE_VIEWPORT_MIN_PX,
      viewport.width - badgeSize - HELP_BADGE_VIEWPORT_MIN_PX
    )
  );

  return {
    offsetTop: Math.round(viewportTop - hotspotRect.top),
    offsetLeft: Math.round(viewportLeft - hotspotRect.left),
    viewportTop,
    viewportLeft,
    viewportRight: viewportLeft + badgeSize,
    viewportBottom: viewportTop + badgeSize,
    tuckedTop,
    tuckedRight,
  };
}

export function computeHelpHeaderGeometry(input: {
  topBarRect?: HelpRect | null;
  canvasStageRect?: HelpRect | null;
  headerWidth?: number;
  headerHeight?: number;
  viewport: HelpViewport;
}): HelpFloatingHeaderGeometry {
  const topBarBottom = input.topBarRect ? input.topBarRect.bottom : 70;
  const top = Math.max(HELP_HEADER_RESERVED_HEIGHT, Math.round(topBarBottom + 8));
  const stageRect =
    input.canvasStageRect && input.canvasStageRect.width > 40
      ? input.canvasStageRect
      : normalizeRect({
          left: 0,
          top: topBarBottom,
          width: input.viewport.width,
          height: Math.max(120, input.viewport.height - topBarBottom),
        });

  const headerW = Math.min(
    input.viewport.width - HELP_VIEWPORT_MARGIN * 2,
    Math.max(320, Math.round(input.headerWidth ?? 540))
  );
  const headerH = Math.max(38, Math.round(input.headerHeight ?? 44));
  const idealCenterX = Math.round(stageRect.left + stageRect.width * 0.5);
  const clampedLeft = Math.round(
    clampVal(
      idealCenterX - headerW * 0.5,
      HELP_VIEWPORT_MARGIN,
      input.viewport.width - headerW - HELP_VIEWPORT_MARGIN
    )
  );
  const centerX = Math.round(clampedLeft + headerW * 0.5);

  return {
    top,
    centerX,
    bottom: top + headerH,
    stageRect,
    headerRect: normalizeRect({
      left: clampedLeft,
      top,
      width: headerW,
      height: headerH,
    }),
  };
}

export function computeUnifiedGuideModalBounds(input: {
  headerBottom: number;
  canvasStageRect?: HelpRect | null;
  bottomBarRect?: HelpRect | null;
  viewport: HelpViewport;
}): UnifiedGuideModalBounds {
  const top = Math.round(input.headerBottom + 10);
  const stageRect =
    input.canvasStageRect && input.canvasStageRect.width > 240
      ? input.canvasStageRect
      : normalizeRect({
          left: 16,
          top,
          width: Math.max(320, input.viewport.width - 32),
          height: Math.max(240, input.viewport.height - top - 16),
        });
  const padX = 16;
  const padBottom = 14;
  const availW = Math.max(320, stageRect.width - padX * 2);
  const maxWidth = Math.round(Math.min(860, availW));
  const centerX = Math.round(stageRect.left + stageRect.width * 0.5);
  const left = Math.round(
    clampVal(
      centerX - maxWidth * 0.5,
      HELP_VIEWPORT_MARGIN,
      input.viewport.width - maxWidth - HELP_VIEWPORT_MARGIN
    )
  );

  let bottomBound = input.viewport.height - padBottom;
  if (
    input.bottomBarRect &&
    input.bottomBarRect.height > 12 &&
    input.bottomBarRect.top > top + 280
  ) {
    bottomBound = Math.min(bottomBound, Math.round(input.bottomBarRect.top - 10));
  }
  const maxHeight = Math.max(240, Math.round(bottomBound - top));

  return {
    left,
    top,
    maxWidth,
    maxHeight,
    centerX,
  };
}

/**
 * Computes the available center-stage corridor between expanded left/right
 * sidebars, below the floating Help mode bar, and above any active bottom bar.
 * Falls back to full viewport horizontal bounds only if the corridor is < 560px.
 */
export function computeZoneCorridorRect(input: ZoneCorridorInput): HelpRect {
  const vw = input.viewport.width;
  const vh = input.viewport.height;
  const leftBound =
    input.leftDockRect &&
    !input.leftDockCollapsed &&
    input.leftDockRect.width > 40
      ? Math.max(16, Math.round(input.leftDockRect.right + 14))
      : 16;
  const rightBound =
    input.rightSidebarRect &&
    !input.rightSidebarCollapsed &&
    input.rightSidebarRect.width > 40
      ? Math.min(vw - 16, Math.round(input.rightSidebarRect.left - 14))
      : vw - 16;

  const useCorridorX = rightBound - leftBound >= 560;
  const finalLeft = useCorridorX ? leftBound : HELP_VIEWPORT_MARGIN;
  const finalRight = useCorridorX ? rightBound : vw - HELP_VIEWPORT_MARGIN;

  const headerBottom = input.headerRect
    ? input.headerRect.bottom + 10
    : HELP_HEADER_RESERVED_HEIGHT + 54;
  const topBound = Math.max(HELP_HEADER_RESERVED_HEIGHT, Math.round(headerBottom));
  const bottomBound =
    input.bottomBarRect &&
    input.bottomBarRect.height > 12 &&
    input.bottomBarRect.top > topBound + 240
      ? Math.min(vh - 14, Math.round(input.bottomBarRect.top - 14))
      : vh - 14;

  return normalizeRect({
    left: finalLeft,
    top: topBound,
    right: finalRight,
    bottom: bottomBound,
    width: Math.max(240, finalRight - finalLeft),
    height: Math.max(240, bottomBound - topBound),
  });
}

function clampRectToBounds(rect: HelpRect, bounds: HelpRect): HelpRect {
  const w = Math.min(rect.width, Math.max(40, bounds.width));
  const h = Math.min(rect.height, Math.max(40, bounds.height));
  const left = Math.round(
    clampVal(rect.left, bounds.left, Math.max(bounds.left, bounds.right - w))
  );
  const top = Math.round(
    clampVal(rect.top, bounds.top, Math.max(bounds.top, bounds.bottom - h))
  );
  return {
    left,
    top,
    right: left + w,
    bottom: top + h,
    width: w,
    height: h,
  };
}

export function computeAnchorPair(
  target: HelpRect,
  card: HelpRect,
  opts?: { zoneId?: string }
): {
  targetAnchor: HelpPoint;
  cardAnchor: HelpPoint;
  targetSide: HelpFacingSide;
  cardSide: HelpFacingSide;
} {
  const cardCx = (card.left + card.right) * 0.5;
  const cardCy = (card.top + card.bottom) * 0.5;
  const cardInsetX = Math.min(16, Math.max(6, card.width * 0.15));
  const cardInsetY = Math.min(16, Math.max(6, card.height * 0.15));

  // Special case: Active Center Stage (#canvas-stage) encloses or overlaps its card.
  // Anchor inside 50%–65% height of #canvas-stage, 48–64px outside the card's facing border.
  if (
    opts?.zoneId === "center_stage" &&
    target.width > card.width &&
    target.height > card.height
  ) {
    const focalMinY = target.top + target.height * 0.5;
    const focalMaxY = target.top + target.height * 0.65;
    const focalIdealY = target.top + target.height * 0.57;
    const anchorX = Math.round(
      clampVal(
        (target.left + target.right) * 0.5,
        card.left + cardInsetX,
        card.right - cardInsetX
      )
    );

    // Prefer anchoring below the card's bottom border when it lands cleanly inside #canvas-stage
    if (card.bottom + 48 <= target.bottom - 12 && card.bottom <= focalMaxY - 20) {
      const targetY = Math.round(
        clampVal(
          Math.max(focalMinY, Math.min(focalMaxY, focalIdealY)),
          card.bottom + 48,
          Math.min(target.bottom - 12, card.bottom + 64)
        )
      );
      return {
        targetAnchor: { x: anchorX, y: targetY },
        cardAnchor: { x: anchorX, y: Math.round(card.bottom) },
        targetSide: "top",
        cardSide: "bottom",
      };
    }

    if (card.top - 48 >= target.top + 12) {
      const targetY = Math.round(
        clampVal(
          Math.max(focalMinY, Math.min(focalMaxY, focalIdealY)),
          Math.max(target.top + 12, card.top - 64),
          card.top - 48
        )
      );
      return {
        targetAnchor: { x: anchorX, y: targetY },
        cardAnchor: { x: anchorX, y: Math.round(card.top) },
        targetSide: "bottom",
        cardSide: "top",
      };
    }

    const sideY = Math.round(
      clampVal(focalIdealY, card.top + cardInsetY, card.bottom - cardInsetY)
    );
    return {
      targetAnchor: {
        x: Math.round(Math.min(target.right - 12, card.right + 54)),
        y: sideY,
      },
      cardAnchor: { x: Math.round(card.right), y: sideY },
      targetSide: "left",
      cardSide: "right",
    };
  }

  // Special case: TopBar Row 1 (top-left of center corridor -> leader points up-left to TopBar Row 1)
  if (opts?.zoneId === "topbar_row1" && card.top >= target.bottom - 2) {
    const tX = clampVal(card.left - 36, target.left + 48, target.right - 48);
    const cX = clampVal(card.left + 28, card.left + cardInsetX, card.right - cardInsetX);
    return {
      targetAnchor: { x: Math.round(tX), y: Math.round(target.bottom) },
      cardAnchor: { x: Math.round(cX), y: Math.round(card.top) },
      targetSide: "bottom",
      cardSide: "top",
    };
  }

  // Special case: TopBar Row 2 (top-right of center corridor -> leader points up-right to TopBar Row 2)
  if (opts?.zoneId === "topbar_row2" && card.top >= target.bottom - 2) {
    const tX = clampVal(card.right + 36, target.left + 48, target.right - 48);
    const cX = clampVal(card.right - 28, card.left + cardInsetX, card.right - cardInsetX);
    return {
      targetAnchor: { x: Math.round(tX), y: Math.round(target.bottom) },
      cardAnchor: { x: Math.round(cX), y: Math.round(card.top) },
      targetSide: "bottom",
      cardSide: "top",
    };
  }

  const gapBelow = card.top - target.bottom;
  const gapAbove = target.top - card.bottom;
  const gapRight = card.left - target.right;
  const gapLeft = target.left - card.right;

  const isWideHorizontal = target.width > target.height * 2.2;
  const isTallVertical = target.height > target.width * 1.3;
  const horizInset =
    target.width >= 80 ? 32 : Math.min(12, Math.max(4, target.width * 0.25));
  const vertInset =
    target.height >= 64 ? 24 : Math.min(10, Math.max(4, target.height * 0.25));

  // Card is below target (e.g. TopBar Row 1 / Row 2)
  if (
    gapBelow >= -2 &&
    (isWideHorizontal || gapBelow >= Math.max(gapRight, gapLeft))
  ) {
    const tX = clampVal(cardCx, target.left + horizInset, target.right - horizInset);
    const cX = clampVal(tX, card.left + cardInsetX, card.right - cardInsetX);
    return {
      targetAnchor: { x: Math.round(tX), y: Math.round(target.bottom) },
      cardAnchor: { x: Math.round(cX), y: Math.round(card.top) },
      targetSide: "bottom",
      cardSide: "top",
    };
  }

  // Card is above target (e.g. ActivationBar / Active Bottom Bar)
  if (
    gapAbove >= -2 &&
    (isWideHorizontal || gapAbove >= Math.max(gapRight, gapLeft))
  ) {
    const tX = clampVal(cardCx, target.left + horizInset, target.right - horizInset);
    const cX = clampVal(tX, card.left + cardInsetX, card.right - cardInsetX);
    return {
      targetAnchor: { x: Math.round(tX), y: Math.round(target.top) },
      cardAnchor: { x: Math.round(cX), y: Math.round(card.bottom) },
      targetSide: "top",
      cardSide: "bottom",
    };
  }

  // Card is right of target (e.g. Left Tactical Dock / 2.5D Sightline)
  if (
    gapRight >= -2 &&
    (isTallVertical || gapRight >= Math.max(gapBelow, gapAbove))
  ) {
    const tY = clampVal(cardCy, target.top + vertInset, target.bottom - vertInset);
    const cY = clampVal(tY, card.top + cardInsetY, card.bottom - cardInsetY);
    return {
      targetAnchor: { x: Math.round(target.right), y: Math.round(tY) },
      cardAnchor: { x: Math.round(card.left), y: Math.round(cY) },
      targetSide: "right",
      cardSide: "left",
    };
  }

  // Card is left of target (e.g. Right Tabletop Datasheet)
  if (gapLeft >= -2) {
    const tY = clampVal(cardCy, target.top + vertInset, target.bottom - vertInset);
    const cY = clampVal(tY, card.top + cardInsetY, card.bottom - cardInsetY);
    return {
      targetAnchor: { x: Math.round(target.left), y: Math.round(tY) },
      cardAnchor: { x: Math.round(card.right), y: Math.round(cY) },
      targetSide: "left",
      cardSide: "right",
    };
  }

  // Fallback when target and card partially intersect
  const targetCx = (target.left + target.right) * 0.5;
  const targetCy = (target.top + target.bottom) * 0.5;
  const dx = cardCx - targetCx;
  const dy = cardCy - targetCy;
  if (Math.abs(dy) >= Math.abs(dx)) {
    const below = dy >= 0;
    const tX = clampVal(cardCx, target.left + horizInset, target.right - horizInset);
    const cX = clampVal(tX, card.left + cardInsetX, card.right - cardInsetX);
    return {
      targetAnchor: {
        x: Math.round(tX),
        y: Math.round(below ? target.bottom : target.top),
      },
      cardAnchor: {
        x: Math.round(cX),
        y: Math.round(below ? card.top : card.bottom),
      },
      targetSide: below ? "bottom" : "top",
      cardSide: below ? "top" : "bottom",
    };
  }
  const right = dx >= 0;
  const tY = clampVal(cardCy, target.top + vertInset, target.bottom - vertInset);
  const cY = clampVal(tY, card.top + cardInsetY, card.bottom - cardInsetY);
  return {
    targetAnchor: {
      x: Math.round(right ? target.right : target.left),
      y: Math.round(tY),
    },
    cardAnchor: {
      x: Math.round(right ? card.left : card.right),
      y: Math.round(cY),
    },
    targetSide: right ? "right" : "left",
    cardSide: right ? "left" : "right",
  };
}

/**
 * Crisp cubic-Bezier leader path routed outward along facing border normals so
 * curves approach from outside the card box and never loop across card interiors.
 */
export function buildSmoothLeaderPath(
  from: HelpPoint,
  to: HelpPoint,
  sides?: { fromSide?: HelpFacingSide; toSide?: HelpFacingSide }
): string {
  const fx = Math.round(from.x);
  const fy = Math.round(from.y);
  const tx = Math.round(to.x);
  const ty = Math.round(to.y);
  const dx = tx - fx;
  const dy = ty - fy;

  if (sides?.fromSide && sides?.toSide) {
    const nFrom = sideNormal(sides.fromSide);
    const nTo = sideNormal(sides.toSide);
    const spanFrom = nFrom.y !== 0 ? Math.abs(dy) : Math.abs(dx);
    const spanTo = nTo.y !== 0 ? Math.abs(dy) : Math.abs(dx);
    const pullFrom = Math.round(
      spanFrom > 0
        ? Math.min(58, Math.max(8, spanFrom * 0.48))
        : 18
    );
    const pullTo = Math.round(
      spanTo > 0
        ? Math.min(58, Math.max(8, spanTo * 0.48))
        : 18
    );
    const c1x = Math.round(fx + nFrom.x * pullFrom);
    const c1y = Math.round(fy + nFrom.y * pullFrom);
    const c2x = Math.round(tx + nTo.x * pullTo);
    const c2y = Math.round(ty + nTo.y * pullTo);
    return `M ${fx} ${fy} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${tx} ${ty}`;
  }

  if (Math.abs(dx) >= Math.abs(dy)) {
    const pull = Math.max(20, Math.min(58, Math.abs(dx) * 0.45));
    const dir = dx >= 0 ? 1 : -1;
    const c1x = Math.round(fx + dir * pull);
    const c2x = Math.round(tx - dir * pull);
    return `M ${fx} ${fy} C ${c1x} ${fy}, ${c2x} ${ty}, ${tx} ${ty}`;
  }
  const pull = Math.max(20, Math.min(58, Math.abs(dy) * 0.45));
  const dir = dy >= 0 ? 1 : -1;
  const c1y = Math.round(fy + dir * pull);
  const c2y = Math.round(ty - dir * pull);
  return `M ${fx} ${fy} C ${fx} ${c1y}, ${tx} ${c2y}, ${tx} ${ty}`;
}

function slotBaseOrigin(
  slot: HelpZonePreferredSlot,
  cardW: number,
  cardH: number,
  corridor: HelpRect,
  targetRect: HelpRect
): { left: number; top: number } {
  const midY = Math.round(
    clampVal(
      corridor.top + Math.max(206, (corridor.height - cardH) * 0.44),
      corridor.top,
      Math.max(corridor.top, corridor.bottom - cardH)
    )
  );

  switch (slot) {
    case "top-left":
      return {
        left: corridor.left,
        top: corridor.top,
      };
    case "top-center":
      return {
        left: Math.round(corridor.left + (corridor.width - cardW) * 0.5),
        top: corridor.top,
      };
    case "top-right":
      return {
        left: Math.round(corridor.right - cardW),
        top: corridor.top,
      };
    case "mid-left":
      return {
        left: corridor.left,
        top: midY,
      };
    case "mid-right":
      return {
        left: Math.round(corridor.right - cardW),
        top: midY,
      };
    case "bottom-left":
      return {
        left: corridor.left,
        top: Math.round(corridor.bottom - cardH),
      };
    case "bottom-center":
      return {
        left: Math.round(corridor.left + (corridor.width - cardW) * 0.5),
        top: Math.round(corridor.bottom - cardH),
      };
    case "bottom-right":
      return {
        left: Math.round(corridor.right - cardW),
        top: Math.round(corridor.bottom - cardH),
      };
    case "center":
    default: {
      // Position directly above 50% of #canvas-stage so focal anchor lands cleanly in 50%–65% height (48–64px outside card border)
      const idealTop = Math.round(
        clampVal(
          targetRect.top + targetRect.height * 0.5 - cardH - 36,
          corridor.top,
          Math.max(corridor.top, corridor.bottom - cardH)
        )
      );
      return {
        left: Math.round(corridor.left + (corridor.width - cardW) * 0.5),
        top: idealTop,
      };
    }
  }
}

/**
 * Deterministic non-overlapping screen-space layout for Zone Callout cards
 * slotted inside the center-stage corridor between expanded sidebars, below
 * `.tb-f1-header`, and above any active bottom bar at `1920x1080` and `1536x864`.
 */
export function layoutZoneCallouts(
  candidates: readonly ZoneLayoutCandidate[],
  viewport: HelpViewport,
  opts?: { headerRect?: HelpRect | null; corridorRect?: HelpRect | null }
): MeasuredHelpZone[] {
  const gap = HELP_CARD_GAP;
  const headerRect =
    opts?.headerRect ?? computeHelpHeaderGeometry({ viewport }).headerRect;

  const leftDockCand = candidates.find((c) => c.spec.id === "left_dock");
  const rightDockCand = candidates.find((c) => c.spec.id === "right_sidebar");
  const bottomBarCand = candidates.find((c) => c.spec.id === "bottom_bar");

  const corridor =
    opts?.corridorRect ??
    computeZoneCorridorRect({
      viewport,
      leftDockRect: leftDockCand?.targetRect ?? null,
      leftDockCollapsed: leftDockCand?.collapsed,
      rightSidebarRect: rightDockCand?.targetRect ?? null,
      rightSidebarCollapsed: rightDockCand?.collapsed,
      headerRect,
      bottomBarRect: bottomBarCand?.targetRect ?? null,
    });

  const maxColWidth =
    candidates.length >= 6 && corridor.width >= 560
      ? Math.max(220, Math.floor((corridor.width - gap * 2) / 3))
      : corridor.width;

  const obstacles: HelpRect[] = [headerRect];
  const results: MeasuredHelpZone[] = [];

  const sorted = [...candidates].sort((a, b) => b.spec.priority - a.spec.priority);

  for (const item of sorted) {
    const effW = Math.min(item.cardWidth, maxColWidth);
    const effH = Math.min(item.cardHeight, Math.max(60, corridor.height));
    const base = slotBaseOrigin(
      item.spec.preferredSlot,
      effW,
      effH,
      corridor,
      item.targetRect
    );

    const makeCandidate = (left: number, top: number): HelpRect =>
      clampRectToBounds(
        normalizeRect({ left, top, width: effW, height: effH }),
        corridor
      );

    let chosen = makeCandidate(base.left, base.top);
    const hasCollision = (rect: HelpRect, minGap = gap): boolean =>
      obstacles.some((p) => rectsOverlap(rect, p, minGap));

    if (hasCollision(chosen)) {
      const stepY = Math.max(14, Math.round(effH * 0.25 + gap));
      const stepX = Math.max(24, Math.round(effW * 0.3 + gap));
      const probes: HelpRect[] = [];

      // First try gentle local shifts around the preferred slot inside the corridor (preferring upward shifts first so bottom stays clear)
      for (let ring = 1; ring <= 10; ring += 1) {
        probes.push(makeCandidate(base.left, base.top - ring * stepY));
        probes.push(makeCandidate(base.left, base.top + ring * stepY));
        probes.push(makeCandidate(base.left + ring * stepX, base.top));
        probes.push(makeCandidate(base.left - ring * stepX, base.top));
      }

      // Deterministic corridor grid scan fallback
      for (let y = corridor.top; y <= corridor.bottom - effH; y += 16) {
        for (let x = corridor.left; x <= corridor.right - effW; x += 24) {
          probes.push(makeCandidate(x, y));
        }
      }

      const free =
        probes.find((p) => !hasCollision(p, gap)) ??
        probes.find((p) => !hasCollision(p, 4)) ??
        probes.find((p) => !hasCollision(p, 0));
      if (free) {
        chosen = free;
      }
    }

    // Hard corridor bottom & top clamp guarantee
    chosen = clampRectToBounds(chosen, corridor);

    obstacles.push(chosen);
    const { targetAnchor, cardAnchor, targetSide, cardSide } = computeAnchorPair(
      item.targetRect,
      chosen,
      { zoneId: item.spec.id }
    );
    results.push({
      spec: item.spec,
      title: item.dynamicTitle ?? item.spec.title,
      summary:
        item.dynamicSummary ??
        (item.collapsed && item.spec.collapsedSummary
          ? item.spec.collapsedSummary
          : item.spec.summary),
      collapsed: Boolean(item.collapsed),
      targetRect: item.targetRect,
      cardRect: chosen,
      anchorPoint: targetAnchor,
      cardAnchorPoint: cardAnchor,
      targetSide,
      cardSide,
      leaderPath: buildSmoothLeaderPath(targetAnchor, cardAnchor, {
        fromSide: targetSide,
        toSide: cardSide,
      }),
    });
  }

  return results;
}

export function computeInspectPopoverRect(
  targetRect: HelpRect,
  popoverSize: { width: number; height: number },
  viewport: HelpViewport,
  opts?: { headerRect?: HelpRect | null }
): {
  rect: HelpRect;
  targetAnchor: HelpPoint;
  cardAnchor: HelpPoint;
  targetSide: HelpFacingSide;
  cardSide: HelpFacingSide;
  leaderPath: string;
} {
  const gap = 18;
  const headerBottom = opts?.headerRect
    ? opts.headerRect.bottom + 8
    : HELP_HEADER_RESERVED_HEIGHT + 8;
  const topMin = HELP_HEADER_RESERVED_HEIGHT;
  const w = Math.min(popoverSize.width, Math.max(220, viewport.width - 24));
  const h = Math.min(
    popoverSize.height,
    Math.max(120, viewport.height - topMin - 16)
  );

  const spaceRight = viewport.width - targetRect.right - gap - HELP_VIEWPORT_MARGIN;
  const spaceLeft = targetRect.left - gap - HELP_VIEWPORT_MARGIN;
  const spaceBottom = viewport.height - targetRect.bottom - gap - HELP_VIEWPORT_MARGIN;
  const spaceTop = targetRect.top - gap - headerBottom;

  let left: number;
  let top: number;

  if (spaceBottom >= h) {
    left = (targetRect.left + targetRect.right - w) * 0.5;
    top = targetRect.bottom + gap;
  } else if (spaceTop >= h) {
    left = (targetRect.left + targetRect.right - w) * 0.5;
    top = targetRect.top - gap - h;
  } else if (spaceRight >= w) {
    left = targetRect.right + gap;
    top = (targetRect.top + targetRect.bottom - h) * 0.5;
  } else if (spaceLeft >= w) {
    left = targetRect.left - gap - w;
    top = (targetRect.top + targetRect.bottom - h) * 0.5;
  } else {
    left = targetRect.left;
    top = targetRect.bottom + gap;
  }

  let rect = clampRectToViewport(
    normalizeRect({ left, top, width: w, height: h }),
    viewport,
    { topMin, margin: HELP_VIEWPORT_MARGIN }
  );

  // Nudge cleanly below floating Help header if overlapping it
  if (opts?.headerRect && rectsOverlap(rect, opts.headerRect, 6)) {
    const pushedTop = opts.headerRect.bottom + 8;
    if (pushedTop + h <= viewport.height - HELP_VIEWPORT_MARGIN) {
      rect = clampRectToViewport(
        normalizeRect({ left: rect.left, top: pushedTop, width: w, height: h }),
        viewport,
        { topMin, margin: HELP_VIEWPORT_MARGIN }
      );
    }
  }

  const { targetAnchor, cardAnchor, targetSide, cardSide } = computeAnchorPair(
    targetRect,
    rect
  );
  return {
    rect,
    targetAnchor,
    cardAnchor,
    targetSide,
    cardSide,
    leaderPath: buildSmoothLeaderPath(targetAnchor, cardAnchor, {
      fromSide: targetSide,
      toSide: cardSide,
    }),
  };
}

export function shouldHandleContextualHelpHotkey(
  e: HelpHotkeyEventLike
): boolean {
  return e.key === "F1";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSafeViewport(): HelpViewport {
  if (typeof window === "undefined") {
    return { width: 1536, height: 864 };
  }
  return {
    width: Math.max(320, window.innerWidth || 1536),
    height: Math.max(240, window.innerHeight || 864),
  };
}

function readElementRectAndVisibility(
  el: HTMLElement,
  viewport: HelpViewport
): HelpRect | null {
  if (typeof el.getBoundingClientRect !== "function") return null;
  const r = el.getBoundingClientRect();
  const rect = normalizeRect({
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  });
  let style: { display?: string; visibility?: string; opacity?: string } | null =
    null;
  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      const cs = window.getComputedStyle(el);
      style = {
        display: cs.display,
        visibility: cs.visibility,
        opacity: cs.opacity,
      };
    } catch {
      style = null;
    }
  }
  return isRectVisibleInViewport(rect, viewport, style) ? rect : null;
}

export interface ContextualHelpOverlayCallbacks {
  onOpenChanged?: (open: boolean) => void;
  onModeChanged?: (mode: HelpOverlayMode) => void;
  onActiveInspectChanged?: (controlId: string | null) => void;
  onHeaderLayoutChanged?: (
    geometry: HelpFloatingHeaderGeometry,
    bottomBarRect: HelpRect | null
  ) => void;
  getSuppressedOverlapRect?: () => HelpRect | null;
  onSwapToFullGuide?: () => void;
}

/**
 * Pure `src/ui/` live-DOM `F1` / `?` Contextual HUD Help Overlay.
 * Never reads or writes `MatchState` and never mutates underlying HUD layout.
 */
export class ContextualHelpOverlay {
  private readonly rootEl: HTMLDivElement;
  private readonly stageDimEl: HTMLDivElement;
  private readonly zoneOutlinesLayerEl: HTMLDivElement;
  private readonly svgEl: SVGSVGElement;
  private readonly zonesLayerEl: HTMLDivElement;
  private readonly hotspotsLayerEl: HTMLDivElement;
  private readonly inspectSvgEl: SVGSVGElement;
  private readonly inspectCardEl: HTMLDivElement;
  private readonly headerEl: HTMLElement;
  private readonly modeInspectBtn: HTMLButtonElement;
  private readonly modeZonesBtn: HTMLButtonElement;
  private readonly callbacks: ContextualHelpOverlayCallbacks;

  private openState = false;
  private mode: HelpOverlayMode = "zones";
  private hoveredControlId: string | null = null;
  private pinnedControlId: string | null = null;
  private measuredZones: MeasuredHelpZone[] = [];
  private measuredControls: MeasuredHelpControl[] = [];
  private lastHeaderGeometry: HelpFloatingHeaderGeometry | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastObservedSizes = new Map<Element, string>();
  private rafId: number | null = null;

  private readonly onWindowResize = (): void => this.scheduleRemeasure();
  private readonly onWindowScroll = (ev?: Event): void => {
    const tgt = ev?.target as Node | null | undefined;
    if (tgt && this.rootEl && this.rootEl.contains(tgt)) return;
    this.scheduleRemeasure();
  };

  constructor(
    mountContainer?: HTMLElement | null,
    callbacks: ContextualHelpOverlayCallbacks = {}
  ) {
    this.callbacks = callbacks;

    if (typeof document === "undefined") {
      // Safe headless Node placeholder
      this.rootEl = null as unknown as HTMLDivElement;
      this.stageDimEl = null as unknown as HTMLDivElement;
      this.zoneOutlinesLayerEl = null as unknown as HTMLDivElement;
      this.svgEl = null as unknown as SVGSVGElement;
      this.zonesLayerEl = null as unknown as HTMLDivElement;
      this.hotspotsLayerEl = null as unknown as HTMLDivElement;
      this.inspectSvgEl = null as unknown as SVGSVGElement;
      this.inspectCardEl = null as unknown as HTMLDivElement;
      this.headerEl = null as unknown as HTMLElement;
      this.modeInspectBtn = null as unknown as HTMLButtonElement;
      this.modeZonesBtn = null as unknown as HTMLButtonElement;
      return;
    }

    const host =
      typeof document !== "undefined" && document.body
        ? document.body
        : mountContainer ?? document.body;
    this.rootEl = document.createElement("div");
    this.rootEl.id = "contextual-help-overlay";
    this.rootEl.className = "tb-f1-overlay hidden";
    this.rootEl.setAttribute("role", "dialog");
    this.rootEl.setAttribute("aria-modal", "false");
    this.rootEl.setAttribute("aria-label", "Interactive HUD Help Overlay");

    this.rootEl.innerHTML = `
      <div class="tb-f1-scrim" data-f1-scrim="1">
        <div class="tb-f1-stage-dim" data-f1-scrim="1"></div>
      </div>
      <div class="tb-f1-zone-outlines-layer"></div>
      <svg class="tb-f1-svg tb-f1-svg-layer" aria-hidden="true"></svg>
      <div class="tb-f1-zones-layer"></div>
      <div class="tb-f1-hotspots-layer"></div>
      <svg class="tb-f1-svg tb-f1-inspect-svg" aria-hidden="true"></svg>
      <div id="tb-f1-inspect-card" class="tb-f1-inspect-card hidden" role="tooltip"></div>
      <header class="tb-f1-header" role="toolbar" aria-label="Help &amp; HUD Inspector Mode Bar">
        <div class="tb-f1-mode-switch" role="group" aria-label="Help Overlay Mode">
          <button type="button" id="tb-f1-mode-zones" class="tb-f1-mode-btn active" aria-pressed="true">
            🗺 Zone Overview
          </button>
          <button type="button" id="tb-f1-mode-inspect" class="tb-f1-mode-btn" aria-pressed="false">
            📖 Guide + ⓘ Controls
          </button>
        </div>
        <div class="tb-f1-header-actions">
          <button type="button" id="tb-f1-close" class="tb-f1-btn tb-f1-close-btn" title="Close Help &amp; HUD Inspector (Esc / F1 / ?)">
            ✕ Close (Esc)
          </button>
        </div>
      </header>
    `;

    host.appendChild(this.rootEl);

    this.stageDimEl = this.rootEl.querySelector<HTMLDivElement>(
      ".tb-f1-stage-dim"
    )!;
    this.zoneOutlinesLayerEl = this.rootEl.querySelector<HTMLDivElement>(
      ".tb-f1-zone-outlines-layer"
    )!;
    this.svgEl = this.rootEl.querySelector<SVGSVGElement>(".tb-f1-svg-layer")!;
    this.zonesLayerEl =
      this.rootEl.querySelector<HTMLDivElement>(".tb-f1-zones-layer")!;
    this.hotspotsLayerEl = this.rootEl.querySelector<HTMLDivElement>(
      ".tb-f1-hotspots-layer"
    )!;
    this.inspectSvgEl = this.rootEl.querySelector<SVGSVGElement>(
      ".tb-f1-inspect-svg"
    )!;
    this.inspectCardEl = this.rootEl.querySelector<HTMLDivElement>(
      "#tb-f1-inspect-card"
    )!;
    this.headerEl = this.rootEl.querySelector<HTMLElement>(".tb-f1-header")!;
    this.modeInspectBtn = this.rootEl.querySelector<HTMLButtonElement>(
      "#tb-f1-mode-inspect"
    )!;
    this.modeZonesBtn =
      this.rootEl.querySelector<HTMLButtonElement>("#tb-f1-mode-zones")!;

    this.rootEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    this.rootEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      if (target && target.dataset?.f1Scrim === "1") {
        if (this.pinnedControlId) {
          this.pinnedControlId = null;
          this.hoveredControlId = null;
          this.renderActiveInspectAndLeaders();
        }
      }
    });

    this.modeInspectBtn.addEventListener("click", () => this.setMode("inspect"));
    this.modeZonesBtn.addEventListener("click", () => this.setMode("zones"));
    this.rootEl
      .querySelector<HTMLButtonElement>("#tb-f1-close")
      ?.addEventListener("click", () => this.close());
  }

  isOpen(): boolean {
    return this.openState;
  }

  getMode(): HelpOverlayMode {
    return this.mode;
  }

  getActiveControlId(): string | null {
    return this.hoveredControlId ?? this.pinnedControlId;
  }

  getMeasuredControls(): readonly MeasuredHelpControl[] {
    return this.measuredControls;
  }

  getLastHeaderGeometry(): HelpFloatingHeaderGeometry | null {
    return this.lastHeaderGeometry;
  }

  getRootElement(): HTMLDivElement {
    return this.rootEl;
  }

  open(mode?: HelpOverlayMode): void {
    const nextMode = mode ?? this.mode;
    const modeChanged = this.mode !== nextMode;
    this.mode = nextMode;
    const wasOpen = this.openState;
    this.openState = true;
    this.hoveredControlId = null;
    this.pinnedControlId = null;

    if (this.rootEl) {
      if (
        typeof document !== "undefined" &&
        document.body &&
        this.rootEl.parentElement !== document.body
      ) {
        document.body.appendChild(this.rootEl);
      }
      this.rootEl.style.zIndex = "";
      this.rootEl.classList.remove("hidden");
      this.syncModeButtons();
      this.attachObservers();
    }

    if (!wasOpen) {
      this.callbacks.onOpenChanged?.(true);
    }
    if (modeChanged || !wasOpen) {
      this.callbacks.onModeChanged?.(this.mode);
    }

    if (this.rootEl) {
      this.refreshMeasurements();
    }
  }

  close(): boolean {
    if (!this.openState) return false;
    this.openState = false;
    this.hoveredControlId = null;
    this.pinnedControlId = null;

    if (this.rootEl) {
      this.rootEl.classList.add("hidden");
      this.rootEl.classList.remove("has-active-inspect");
      this.inspectCardEl.classList.add("hidden");
      this.inspectSvgEl.innerHTML = "";
      this.detachObservers();
    }
    this.callbacks.onActiveInspectChanged?.(null);
    this.callbacks.onOpenChanged?.(false);
    return true;
  }

  toggle(mode?: HelpOverlayMode): boolean {
    if (this.openState) {
      this.close();
      return false;
    }
    this.open(mode);
    return true;
  }

  setMode(mode: HelpOverlayMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.hoveredControlId = null;
    this.pinnedControlId = null;
    if (this.rootEl) {
      this.syncModeButtons();
    }
    this.callbacks.onActiveInspectChanged?.(null);
    this.callbacks.onModeChanged?.(mode);
    if (this.rootEl && this.openState) {
      this.refreshMeasurements();
    }
  }

  private syncModeButtons(): void {
    if (!this.rootEl) return;
    const isZones = this.mode === "zones";
    this.rootEl.dataset.f1Mode = this.mode;
    this.modeZonesBtn.classList.toggle("active", isZones);
    this.modeZonesBtn.setAttribute("aria-pressed", isZones ? "true" : "false");
    this.modeInspectBtn.classList.toggle("active", !isZones);
    this.modeInspectBtn.setAttribute(
      "aria-pressed",
      !isZones ? "true" : "false"
    );
  }

  private attachObservers(): void {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onWindowResize);
      window.addEventListener("scroll", this.onWindowScroll, true);
    }
    if (
      typeof ResizeObserver !== "undefined" &&
      typeof document !== "undefined" &&
      !this.resizeObserver
    ) {
      try {
        this.lastObservedSizes.clear();
        this.resizeObserver = new ResizeObserver((entries) => {
          let changed = false;
          for (const entry of entries ?? []) {
            const tgt = entry.target as HTMLElement | null;
            if (!tgt) continue;
            // Guard #2: never react to mutations inside .tb-f1-overlay or QuickStartGuideModal dimming
            if (
              (this.rootEl && this.rootEl.contains(tgt)) ||
              tgt.id === "quickstart-guide-modal" ||
              tgt.classList?.contains("qsg-dialog") ||
              tgt.classList?.contains("tb-f1-overlay")
            ) {
              continue;
            }
            const cr = entry.contentRect;
            const sig = cr
              ? `${Math.round(cr.width)}x${Math.round(cr.height)}`
              : "";
            if (!sig || this.lastObservedSizes.get(tgt) !== sig) {
              if (sig) this.lastObservedSizes.set(tgt, sig);
              changed = true;
            }
          }
          if (changed) {
            this.scheduleRemeasure();
          }
        });
        const appEl = document.querySelector("#app");
        if (appEl) {
          this.resizeObserver.observe(appEl);
        }
        const topBar = document.querySelector("#top-bar");
        if (topBar) {
          this.resizeObserver.observe(topBar);
        }
      } catch {
        this.resizeObserver = null;
      }
    }
  }

  private detachObservers(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.onWindowResize);
      window.removeEventListener("scroll", this.onWindowScroll, true);
      if (
        this.rafId !== null &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  scheduleRemeasure(): void {
    if (!this.openState || typeof window === "undefined") return;
    if (this.rafId !== null) return;
    if (typeof window.requestAnimationFrame === "function") {
      this.rafId = window.requestAnimationFrame(() => {
        this.rafId = null;
        if (this.openState) this.refreshMeasurements();
      });
    } else {
      this.refreshMeasurements();
    }
  }

  refreshMeasurements(): void {
    if (typeof document === "undefined" || !this.rootEl) return;
    const viewport = getSafeViewport();

    // 0. Measure TopBar, Canvas Stage, Active Bottom HUD Stack, and Floating Header Bar
    const topBarEl = document.querySelector<HTMLElement>("#top-bar");
    const stageEl = document.querySelector<HTMLElement>("#canvas-stage");

    const bottomCandidateSelectors = [
      "#bottom-combat-slot .is-bottom-bar",
      "#activation-bar .activation-bar",
      "#bottom-center-hud .activation-bar",
      "#act-human-turn-prompt",
      "#act-human-deploy-prompt",
      "#bottom-center-hud",
    ];
    let bottomBarRect: HelpRect | null = null;
    for (const sel of bottomCandidateSelectors) {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el || this.rootEl.contains(el)) continue;
      const r = readElementRectAndVisibility(el, viewport);
      if (!r) continue;
      if (!bottomBarRect) {
        bottomBarRect = r;
      } else {
        const left = Math.min(bottomBarRect.left, r.left);
        const top = Math.min(bottomBarRect.top, r.top);
        const right = Math.max(bottomBarRect.right, r.right);
        const bottom = Math.max(bottomBarRect.bottom, r.bottom);
        bottomBarRect = normalizeRect({
          left,
          top,
          right,
          bottom,
          width: right - left,
          height: bottom - top,
        });
      }
    }

    const topBarRect = topBarEl
      ? readElementRectAndVisibility(topBarEl, viewport)
      : null;
    const stageRect = stageEl
      ? readElementRectAndVisibility(stageEl, viewport)
      : null;

    const measuredHeaderRect =
      typeof this.headerEl.getBoundingClientRect === "function"
        ? this.headerEl.getBoundingClientRect()
        : null;
    const headerGeom = computeHelpHeaderGeometry({
      topBarRect,
      canvasStageRect: stageRect,
      headerWidth:
        measuredHeaderRect && measuredHeaderRect.width > 120
          ? measuredHeaderRect.width
          : 540,
      headerHeight:
        measuredHeaderRect && measuredHeaderRect.height > 24
          ? measuredHeaderRect.height
          : 44,
      viewport,
    });
    this.lastHeaderGeometry = headerGeom;

    // Position floating Help mode bar cleanly below TopBar Row 2, centered over #canvas-stage
    this.headerEl.style.top = `${headerGeom.top}px`;
    this.headerEl.style.left = `${headerGeom.centerX}px`;

    // Position subtle canvas-corridor dim box (keeps TopBar, sidebars, and active bottom bar crisp!)
    const stageDimHeight =
      bottomBarRect &&
      bottomBarRect.height > 12 &&
      bottomBarRect.top > headerGeom.stageRect.top + 120
        ? Math.round(bottomBarRect.top - headerGeom.stageRect.top)
        : Math.round(headerGeom.stageRect.height);
    this.stageDimEl.style.left = `${Math.round(headerGeom.stageRect.left)}px`;
    this.stageDimEl.style.top = `${Math.round(headerGeom.stageRect.top)}px`;
    this.stageDimEl.style.width = `${Math.round(headerGeom.stageRect.width)}px`;
    this.stageDimEl.style.height = `${stageDimHeight}px`;

    // Measure expanded sidebars for Zone Overview center-corridor placement
    const leftDockEl = document.querySelector<HTMLElement>("#spawner-drawer");
    const rightSidebarEl = document.querySelector<HTMLElement>("#inspector-sidebar");
    const leftDockRect = leftDockEl
      ? readElementRectAndVisibility(leftDockEl, viewport)
      : null;
    const rightSidebarRect = rightSidebarEl
      ? readElementRectAndVisibility(rightSidebarEl, viewport)
      : null;
    const corridorRect = computeZoneCorridorRect({
      viewport,
      leftDockRect,
      leftDockCollapsed: Boolean(leftDockEl?.classList.contains("collapsed")),
      rightSidebarRect,
      rightSidebarCollapsed: Boolean(rightSidebarEl?.classList.contains("collapsed")),
      headerRect: headerGeom.headerRect,
      bottomBarRect,
    });

    // Notify host so QuickStartGuideModal positions cleanly below .tb-f1-header BEFORE hotspot overlap check
    this.callbacks.onHeaderLayoutChanged?.(headerGeom, bottomBarRect);

    // 1. Measure live visible zones
    const zoneCandidates: ZoneLayoutCandidate[] = [];
    for (const spec of CONTEXTUAL_HELP_ZONES) {
      let matchedEl: HTMLElement | null = null;
      let matchedSelector = "";
      let matchedRect: HelpRect | null = null;

      for (const sel of spec.selectors) {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || this.rootEl.contains(el)) continue;
        const rect = readElementRectAndVisibility(el, viewport);
        if (rect) {
          matchedEl = el;
          matchedSelector = sel;
          matchedRect = rect;
          break;
        }
      }
      if (!matchedEl || !matchedRect) continue;

      const isCollapsed = Boolean(
        spec.collapsedClass && matchedEl.classList.contains(spec.collapsedClass)
      );
      let dynamicTitle: string | undefined;
      let dynamicSummary: string | undefined;
      if (spec.id === "center_stage") {
        if (matchedSelector.includes("welcome-overlay")) {
          dynamicTitle = "Welcome Launchpad";
          dynamicSummary =
            "Start Instant Clash, import a Trench Companion warband, configure Match / Map Gen, or launch a 7-bench Proving Ground tour.";
        } else if (matchedSelector.includes("bench-tour-bar")) {
          dynamicTitle = "Guided Tour Stepper";
          dynamicSummary =
            "Active ?bench= tour bar: press Space to advance preview/resolve beats, or jump between station steps.";
        }
      }

      const compact = viewport.width <= 1600 || viewport.height <= 960;
      const cardWidth = viewport.width <= 1600 ? 286 : 340;
      const cardHeight = isCollapsed
        ? 104
        : spec.bullets
        ? compact
          ? 198
          : 224
        : compact
        ? 138
        : 152;

      zoneCandidates.push({
        spec,
        targetRect: matchedRect,
        collapsed: isCollapsed,
        dynamicTitle,
        dynamicSummary,
        cardWidth,
        cardHeight,
      });
    }

    this.measuredZones = layoutZoneCallouts(zoneCandidates, viewport, {
      headerRect: headerGeom.headerRect,
      corridorRect,
    });

    // 2. Measure live visible controls (skipping any hotspot overlapping the open Guide modal in Mode 1)
    const suppressedRect =
      this.mode === "inspect"
        ? this.callbacks.getSuppressedOverlapRect?.() ?? null
        : null;
    const controls: MeasuredHelpControl[] = [];
    for (const spec of CONTEXTUAL_HELP_CONTROLS) {
      let rect: HelpRect | null = null;
      for (const sel of spec.selectors) {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || this.rootEl.contains(el)) continue;
        const measured = readElementRectAndVisibility(el, viewport);
        if (measured) {
          rect = measured;
          break;
        }
      }
      if (!rect) continue;
      if (suppressedRect && rectsOverlap(rect, suppressedRect, 2)) {
        continue;
      }
      const badgePlacement = computeClampedBadgePlacement(rect, viewport);
      controls.push({
        spec,
        rect,
        badgePlacement,
        badgeCenter: {
          x: Math.round(badgePlacement.viewportLeft + HELP_BADGE_SIZE_PX * 0.5),
          y: Math.round(badgePlacement.viewportTop + HELP_BADGE_SIZE_PX * 0.5),
        },
      });
    }
    this.measuredControls = controls;

    this.renderDom(viewport);

    // 3. Real-browser live-height reconciliation: if any rendered Zone card is taller than
    //    estimated (e.g. font wrapping), re-layout once with actual DOM heights so zero cards
    //    can ever touch or clip behind ActivationBar or overlap a sibling card.
    if (this.mode === "zones" && zoneCandidates.length > 0) {
      let needsRelayout = false;
      const refinedCandidates = zoneCandidates.map((cand) => {
        const cardEl = this.zonesLayerEl.querySelector<HTMLElement>(
          `[data-f1-zone-card="${cand.spec.id}"]`
        );
        if (!cardEl || typeof cardEl.getBoundingClientRect !== "function") {
          return cand;
        }
        const realH = Math.ceil(cardEl.getBoundingClientRect().height);
        if (realH > 40 && Math.abs(realH - cand.cardHeight) >= 6) {
          needsRelayout = true;
          return { ...cand, cardHeight: realH };
        }
        return cand;
      });
      if (needsRelayout) {
        this.measuredZones = layoutZoneCallouts(refinedCandidates, viewport, {
          headerRect: headerGeom.headerRect,
          corridorRect,
        });
        this.renderDom(viewport);
      }
    }
  }

  private renderDom(viewport: HelpViewport): void {
    for (const svg of [this.svgEl, this.inspectSvgEl]) {
      svg.setAttribute("viewBox", `0 0 ${viewport.width} ${viewport.height}`);
      svg.setAttribute("width", String(viewport.width));
      svg.setAttribute("height", String(viewport.height));
    }

    // Render zone spotlight outlines (behind SVG) + opaque callout cards (strictly ABOVE SVG)
    const outlinesHtml = this.measuredZones
      .map(
        (z) => `
          <div
            class="tb-f1-zone-outline tone-${z.spec.accent}"
            data-f1-zone-outline="${escapeHtml(z.spec.id)}"
            style="left:${Math.round(z.targetRect.left)}px;top:${Math.round(z.targetRect.top)}px;width:${Math.round(z.targetRect.width)}px;height:${Math.round(z.targetRect.height)}px;"
          ></div>
        `
      )
      .join("");
    this.zoneOutlinesLayerEl.innerHTML = outlinesHtml;

    const zonesHtml = this.measuredZones
      .map((z) => {
        const bulletsHtml =
          !z.collapsed && z.spec.bullets?.length
            ? `<ul class="tb-f1-zone-bullets">${z.spec.bullets
                .map((b) => `<li>${escapeHtml(b)}</li>`)
                .join("")}</ul>`
            : "";
        return `
          <article
            class="tb-f1-zone-card tone-${z.spec.accent}"
            data-f1-zone-card="${escapeHtml(z.spec.id)}"
            style="left:${Math.round(z.cardRect.left)}px;top:${Math.round(z.cardRect.top)}px;width:${Math.round(z.cardRect.width)}px;"
          >
            <div class="tb-f1-zone-card-title">${escapeHtml(z.title)}</div>
            <p class="tb-f1-zone-card-copy">${escapeHtml(z.summary)}</p>
            ${bulletsHtml}
          </article>
        `;
      })
      .join("");
    this.zonesLayerEl.innerHTML = zonesHtml;

    // Render interactive overlay hotspots with viewport-clamped ⓘ badges
    const hotspotsHtml = this.measuredControls
      .map((c) => {
        const tone = c.spec.accent ?? "cyan";
        const kbdSuffix = c.spec.shortcut ? ` (${c.spec.shortcut})` : "";
        const bp = c.badgePlacement;
        const tuckedClasses = `${bp.tuckedTop ? " is-tucked-top" : ""}${bp.tuckedRight ? " is-tucked-right" : ""}`;
        return `
          <button
            type="button"
            class="tb-f1-hotspot tone-${tone}"
            data-f1-control-id="${escapeHtml(c.spec.id)}"
            aria-label="Inspect ${escapeHtml(c.spec.title)}${escapeHtml(kbdSuffix)}"
            style="left:${Math.round(c.rect.left)}px;top:${Math.round(c.rect.top)}px;width:${Math.round(c.rect.width)}px;height:${Math.round(c.rect.height)}px;"
          >
            <span class="tb-f1-badge tb-f1-info-badge${tuckedClasses}" style="top:${bp.offsetTop}px;left:${bp.offsetLeft}px;right:auto;" aria-hidden="true">i</span>
          </button>
        `;
      })
      .join("");
    this.hotspotsLayerEl.innerHTML = hotspotsHtml;

    this.hotspotsLayerEl
      .querySelectorAll<HTMLButtonElement>("[data-f1-control-id]")
      .forEach((btn) => {
        const id = btn.dataset.f1ControlId ?? "";
        btn.addEventListener("pointerenter", () => {
          this.hoveredControlId = id;
          this.renderActiveInspectAndLeaders();
        });
        btn.addEventListener("pointerleave", () => {
          if (this.hoveredControlId === id) {
            this.hoveredControlId = null;
            this.renderActiveInspectAndLeaders();
          }
        });
        btn.addEventListener("focus", () => {
          this.hoveredControlId = id;
          this.renderActiveInspectAndLeaders();
        });
        btn.addEventListener("blur", () => {
          if (this.hoveredControlId === id) {
            this.hoveredControlId = null;
            this.renderActiveInspectAndLeaders();
          }
        });
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.pinnedControlId = this.pinnedControlId === id ? null : id;
          this.hoveredControlId = null;
          this.renderActiveInspectAndLeaders();
        });
      });

    this.renderActiveInspectAndLeaders();
  }

  private renderActiveInspectAndLeaders(): void {
    if (!this.rootEl) return;
    const viewport = getSafeViewport();
    const activeId = this.getActiveControlId();
    const activeControl = activeId
      ? this.measuredControls.find((c) => c.spec.id === activeId) ?? null
      : null;

    this.rootEl.classList.toggle("has-active-inspect", Boolean(activeControl));
    this.callbacks.onActiveInspectChanged?.(activeControl?.spec.id ?? null);

    this.hotspotsLayerEl
      .querySelectorAll<HTMLButtonElement>("[data-f1-control-id]")
      .forEach((btn) => {
        const isCurrent = btn.dataset.f1ControlId === activeId;
        btn.classList.toggle("is-active", isCurrent);
        btn.classList.toggle(
          "is-pinned",
          Boolean(
            this.pinnedControlId &&
              btn.dataset.f1ControlId === this.pinnedControlId
          )
        );
      });

    const zoneSvgParts: string[] = [];
    if (this.mode === "zones") {
      for (const z of this.measuredZones) {
        const dimClass = activeControl ? " is-dimmed" : "";
        zoneSvgParts.push(
          `<path class="tb-f1-leader tone-${z.spec.accent}${dimClass}" d="${z.leaderPath}" />`,
          `<circle class="tb-f1-anchor-dot tone-${z.spec.accent}${dimClass}" cx="${z.anchorPoint.x}" cy="${z.anchorPoint.y}" r="4" />`,
          `<circle class="tb-f1-card-dot tone-${z.spec.accent}${dimClass}" cx="${z.cardAnchorPoint.x}" cy="${z.cardAnchorPoint.y}" r="3.2" />`
        );
      }
    }
    this.svgEl.innerHTML = zoneSvgParts.join("");

    const inspectSvgParts: string[] = [];
    if (activeControl) {
      const cardWidth = Math.min(370, Math.max(290, viewport.width - 24));
      const estHeight = 188;
      const placed = computeInspectPopoverRect(
        activeControl.rect,
        { width: cardWidth, height: estHeight },
        viewport,
        { headerRect: this.lastHeaderGeometry?.headerRect ?? null }
      );
      const kbdHtml = activeControl.spec.shortcut
        ? `<kbd class="tb-f1-kbd">${escapeHtml(activeControl.spec.shortcut)}</kbd>`
        : "";
      const pinnedHint =
        this.pinnedControlId === activeControl.spec.id
          ? `<span class="tb-f1-pin-pill">PINNED</span>`
          : "";

      this.inspectCardEl.innerHTML = `
        <div class="tb-f1-inspect-head">
          <strong class="tb-f1-inspect-title">${escapeHtml(activeControl.spec.title)}</strong>
          <div class="tb-f1-inspect-badges">${kbdHtml}${pinnedHint}</div>
        </div>
        <div class="tb-f1-inspect-row">
          <span class="tb-f1-inspect-label">In Trench Box:</span>
          <p class="tb-f1-inspect-text">${escapeHtml(activeControl.spec.inTrenchBox)}</p>
        </div>
        <div class="tb-f1-inspect-row">
          <span class="tb-f1-inspect-label">Tabletop v1.1 Rule:</span>
          <p class="tb-f1-inspect-text">${escapeHtml(activeControl.spec.tabletopRule)}</p>
        </div>
      `;
      this.inspectCardEl.style.left = `${Math.round(placed.rect.left)}px`;
      this.inspectCardEl.style.top = `${Math.round(placed.rect.top)}px`;
      this.inspectCardEl.style.width = `${Math.round(placed.rect.width)}px`;
      this.inspectCardEl.classList.remove("hidden");

      inspectSvgParts.push(
        `<path class="tb-f1-leader is-inspect-focus tone-amber" d="${placed.leaderPath}" />`,
        `<circle class="tb-f1-anchor-dot is-inspect-focus tone-amber" cx="${placed.targetAnchor.x}" cy="${placed.targetAnchor.y}" r="4.5" />`,
        `<circle class="tb-f1-card-dot is-inspect-focus tone-amber" cx="${placed.cardAnchor.x}" cy="${placed.cardAnchor.y}" r="3.5" />`
      );
    } else {
      this.inspectCardEl.classList.add("hidden");
      this.inspectCardEl.innerHTML = "";
    }
    this.inspectSvgEl.innerHTML = inspectSvgParts.join("");
  }
}
