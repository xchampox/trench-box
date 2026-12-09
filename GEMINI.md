# GEMINI.md -- Modular Trench Crusade Tabletop Engine Blueprint

## 1. Core Architecture & Hard Guardrails
- **Goal:** Standalone local tabletop sandbox engine built with **Vite + TypeScript + HTML5 `<canvas>` + plain CSS**. No React/Vue/Tailwind/Three.js, no external backend.
- **ZERO PRELOADS IN ENGINE:** Boot to a clean blank board (`48" x 48"` default, switchable to `36" x 36"` via ruleset board sizes) with a **Sandbox Spawner** so the user can spawn/delete generic test tokens, test terrain polygons, deployment zones, and scenario markers. Do NOT hardcode specific warbands, faction names, or fixed scenarios inside engine code.
- **Strict Two-Layer Separation:**
  1. `src/engine/` -- 100% rules-agnostic geometry, state history, persistence, 2D canvas, 2.5D side-profile LoS slice, and dice pool math:
     - `src/engine/types.ts` -- Engine data structures & ruleset interfaces
     - `src/engine/geometry.ts` -- mm-to-inch conversion, round + rotated oval 96-point perimeter base-edge gaps, 3D distances, polygon hit tests, and 2.5D vertical LoS raycasting
     - `src/engine/state.ts` -- Centralized store, action handlers, 50-step Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), `localStorage` auto-save, named save slots, and `.tc-match.json` import/export
     - `src/engine/canvas.ts` -- Pan/zoom viewport, Y-flipped coordinate transform (`y=0` South at bottom), grid, polygon DZs, terrain, dynamic base-edge auras, tokens, drag ruler, LoS rays
     - `src/engine/losSlice.ts` -- Compact 2D side-elevation cross-section canvas for 2.5D LoS inspection (Pass 2)
     - `src/engine/dice.ts` -- Pool roller reading thresholds strictly from active ruleset constants (Pass 3)
  2. `src/rulesets/v1_0/` -- Swappable data pack (`constants.json` + `index.ts` loader in Milestone 1; expandable in Milestones 2-3 to `catalog.json`, `scenarios.json`, `archetypes.json`, and swappable to `v1_1/` later).
  3. `src/ui/` + `src/main.ts` + `src/style.css` -- Dark tabletop toolbar, Sandbox Spawner controls, and right-hand inspector sidebar.
- **Sandbox First (No Hard Rules Police):** Tokens and unlocked terrain drag and rotate freely. Never clamp movement distance or block dragging onto impassable terrain.
- **Centralized Mutations Only:** Canvas and UI events MUST call action functions in `src/engine/state.ts` (never mutate coordinates/flags directly). Push Undo snapshots only on completed actions (e.g. `pointerup` after finishing a drag, never every `pointermove` frame).
- **Repo Hygiene & Verification:** Never overwrite `.git`, `.gitignore`, or `GEMINI.md`. Keep `docs/rules-pdfs/` and `*.pdf` ignored. Always pass `npm run build` (`tsc && vite build`) with zero errors before completing any pass.

## 2. Coordinates, Scale & 2.5D Geometry (`src/engine/geometry.ts`)
- **World Coordinates:** `x = 0..boardWidth` (West/Left to East/Right), `y = 0..boardHeight` (South/Bottom to North/Top).
- **Canvas Y-Flip (Critical):** `y = 0` (South) renders at the **BOTTOM** of the screen; `y = boardHeight` (North) renders at the **TOP**.
- **Exact Metric Base Scale (`1" = 25.4mm`):**
  - Round bases: `diameterInches = mm / 25.4`, `radiusInches = diameterInches / 2` (`25mm`, `32mm`, `40mm`, `50mm`, `60mm`).
  - Oval bases (`30x60mm`): `rx = (widthMm / 25.4) / 2`, `ry = (lengthMm / 25.4) / 2`, rotated clockwise by `rot` degrees (`rot = 0` aligns `lengthMm` North-South).
- **Base-Edge to Base-Edge Measurement:**
  - Round-to-round 2D gap: `Math.max(0, centerDist - r1 - r2)`.
  - Oval-to-any 2D gap: Sample 96 points around rotated perimeter(s) to find minimum horizontal edge-to-edge gap and closest perimeter points (`0` if overlapping).
  - 3D base-edge gap: `Math.hypot(horizGap, z2 - z1)`.
- **Dynamic Base-Edge Auras:** Draw aura rings outward from the **base edge** (`baseRadius + auraInches` for round; `rx + auraInches`, `ry + auraInches` for oval). Toolbar aura filter pills auto-populate from whichever aura radii exist on active board tokens.
- **2.5D Elevation & Silhouette Height (Prep for True LoS & Future 3D Peek):**
  - Every `UnitProfile` has `silhouetteHeight` in inches (defaults by base: `25-32mm -> 1.5"`, `40mm -> 2.0"`, `50mm -> 2.5"`, `60mm -> 3.0"`, `30x60mm -> 1.75"`). When a status flag with `halvesHeight: true` (e.g. `down`) is active on a unit, effective height is `silhouetteHeight * 0.5`.
  - Every `TerrainPiece` polygon has `floorZ` (standing surface elevation, e.g. `+3"` ruin roof, `-2"` trench floor, `0"` ground), `blockingZ` (top of sight-blocking mass in inches, e.g. `+4"` blocker wall, `+1"` low parapet, `0"` crater), and `tags: string[]` (`cover`, `difficult`, `dangerous`, `impassable`, `blocking`, `trench`, `climbable`, `elevated`).
  - Eye/target vertical span of a token sits from `unit.z` (feet) to `unit.z + effectiveHeight` (top of silhouette).

## 3. Generic Data Model (`src/engine/types.ts`)
- **`BoardConfig`:** `{ width: number; height: number }`
- **`DeploymentZone`:** `{ id: string; side: "south" | "north"; label: string; points: { x: number; y: number }[] }`
- **`ScenarioMarker`:** `{ id: string; label: string; kind: "objective" | "interactable" | "relic"; x: number; y: number; z: number; controlledBy: "neutral" | "south" | "north"; carriedByUnitId?: string | null }`
- **`TerrainPiece`:** `{ id: string; label: string; presetId: string; floorZ: number; blockingZ: number; tags: string[]; locked: boolean; points: { x: number; y: number }[] }`
- **`UnitProfile`:**
  - `id`, `code`, `name`, `unitType`, `side: "south" | "north"`
  - `base`: `{ kind: "round"; mm: number } | { kind: "oval"; widthMm: number; lengthMm: number }`
  - `silhouetteHeight: number`, `move: number`, `fly: boolean`
  - `keywords: string[]`, `auras: { radiusInches: number; label: string }[]`
  - Optional future ruleset/Smart-Assist slots: `rangedDice?: number | null`, `meleeDice?: number | null`, `armour?: number`, `equipment?: string[]`, `abilities?: string[]`, `ducats?: number`, `glory?: number`
- **`UnitState`:**
  - `{ x: number; y: number; z: number; rot: number; markers: Record<string, number>; flags: string[]; notes?: string }`
- **`MatchState`:**
  - `schemaVersion: 1`, `rulesetId: string`, `board: BoardConfig`, `turn: number`, `maxTurns: number`
  - `vp: { south: number; north: number }`, `deedsVp: { south: number; north: number }`, `sidePools: { south: Record<string, number>; north: Record<string, number> }`
  - `deploymentZones: DeploymentZone[]`, `terrain: TerrainPiece[]`, `scenarioMarkers: ScenarioMarker[]`
  - `rosters: { south: { name: string; faction?: string; profiles: UnitProfile[] }; north: { name: string; faction?: string; profiles: UnitProfile[] } }`
  - `units: Record<string, UnitState>`, `rollLog: RollLogEntry[]`, `note: string`

## 4. Starter Ruleset Data Pack (`src/rulesets/v1_0/constants.json`)
Store all ruleset numbers here (never hardcoded in engine `.ts` files):
- `id`: `"v1_0"`, `label`: `"Trench Crusade v1.0"`
- `boardSizes`: `48x48` (Standard) and `36x36` (Skirmish)
- `baseCatalog`: `25mm`, `32mm`, `40mm`, `50mm`, `60mm` round + `30x60mm` oval with default `silhouetteHeight`
- `markerTypes`: `blood`, `sin`, `blessing`, `infection` (each with `id`, `label`, `color`, `max: 6`)
- `statusFlags`: `down` (`halvesHeight: true`), `activated`, `tough_spent`, `shaken`, `ooa`
- `terrainPresets`: `ruin` (`floorZ: 3, blockingZ: 3`), `blocker` (`floorZ: 4, blockingZ: 4`), `low_wall` (`floorZ: 0, blockingZ: 1`), `hill` (`floorZ: 3, blockingZ: 3`), `trench` (`floorZ: -2, blockingZ: 0`), `difficult` (`floorZ: 0, blockingZ: 0`), `dangerous` (`floorZ: 0, blockingZ: 0`)
- `dice`: `{ successTarget: 7, critTarget: 12, armourCap: -3, injuryBrackets: { noEffectMax: 1, minorMax: 6, downMax: 8 } }`

## 5. Build Roadmap
- **M1 Pass 1:** Engine/Ruleset folder split, centralized `MatchState` store + 50-step Undo/Redo + `localStorage` auto-save, dynamic `48x48`/`36x36` pan/zoom canvas (`y=0` South bottom), Sandbox Spawner (spawn/move/rotate/delete generic tokens, terrain polygons, DZs, and objective markers), live drag-distance ruler, dynamic base-edge aura rings.
- **M1 Pass 2:** Selected token/terrain inspector (`z` snap-to-terrain, generic markers `0..6`, generic flags, silhouette height), two-token 2D/3D base-edge range + 2.5D vertical LoS raycaster + Side-Profile LoS Elevation Slice canvas, Turn/VP tracker, named save slots, `.tc-match.json` download/upload, and Copy/Paste `STATE` JSON Clipboard Bridge.
- **M1 Pass 3:** Ruleset-driven `2D6` / `3D6` (`Bloodbath` / `DEADLY`) manual dice tray with `+-N DICE`, flat modifier, kept/dropped visual dice, and roll history log.
- **Milestone 2:** Full `v1_0` catalog + direct drag-and-drop Trench Companion `.json` warband file importer.
- **Milestone 3:** Full `v1_0` scenarios + seeded rule-legal random terrain generator + optional Smart Assist modifier auto-fill.
- **Milestone 4:** In-App AI Opponent Agent (Tactical Sensor Digest + Gemini API step-by-step activation controller).

## Workflow & Verification Upgrades
- **Roadmap Sync:** Always consult `docs/ROADMAP.md` alongside `GEMINI.md` at the start of every planning pass so new features align with upcoming state hooks.
- **Git Cleanliness Check:** Before modifying files on a new pass, run `git status --short`; if uncommitted work from a prior pass exists, note it clearly in the plan summary.
- **Headless Math Tests First:** Prefer fast deterministic Node unit tests (`npm.cmd test` via `node --test`) to verify geometry, collisions, catalog resolution, and combat math in <1s before running lightweight browser visual sanity checks (never trigger unnecessary file downloads in the browser sandbox).
- **BOM-Safe Fixtures:** Strip leading `\uFEFF` BOM characters before `JSON.parse` on user/fixture files, and keep boot state 100% empty even when `tests/fixtures/warbands/*.json` dev fixtures are available in the Import modal.