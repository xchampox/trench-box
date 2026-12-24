# GEMINI.md -- Trench Box Workspace Guide (`M6A–M6H.1`)

## 1. Three-Layer Architecture & Frozen `src/engine/`
- **Stack:** Standalone local tabletop sandbox built with **Vite + TypeScript + HTML5 `<canvas>` + plain CSS** (no React/Vue/Tailwind/Three.js, no external backend).
- **Frozen `src/engine/` Boundary (`v0.1` / `v0.1.1`):**
  1. `src/engine/` -- 100% rules-agnostic 2.5D physics, geometry (`1" = 25.4mm`, Y-flipped `y=0` South bottom, base-edge gaps, vertical `z` + `silhouetteHeight`), centralized `MatchState` store (`src/engine/state.ts`), 50-step Undo/Redo, LoS slice, and dice math. Zero faction, Sin, or Infection IDs in `src/engine/`.
  2. `src/engine/canvas/*` -- Limited strictly to stateless visual presentation (`isUnitStandingOnTopSurface` in `drawUnits.ts`, `labelDecollision.ts` including active unit-footprint obstacle seeding for Deployment Zone canvas pills, rings, sightlines, and pills).
  3. `src/rulesets/v1_0/` -- Trench Crusade **v1.1** data (`catalog.json`, `constants.json`), combat/activation/loadout/scenario rules, tactical bot planner, and procedural `mapGen`.
  4. `src/ui/` + `src/importers/` + `src/main.ts` -- Tabletop toolbar, HUD/inspector, help overlays, and Trench Companion JSON importer.
- **100% Blank Sandbox Boot:** Bare `/` and `createInitialState()` must always boot empty (`0` units, `0` terrain, `matchConfig == null`) unless `?demo=1` or `?bench=` is explicitly set — even with dev fixtures present under `tests/fixtures/warbands/`.
- **Sandbox First & Centralized Mutations:** Never block free drag/rotate; mutate `MatchState` only through `src/engine/state.ts` actions (push Undo only on completed actions).

## 2. Acyclic `combat/*` DAG, Shared Evaluators & Faction Leaves
- **Acyclic `combat/*` DAG:** `combatRules.ts` is a barrel over `combat/keywordsAndArmour.ts -> actionExtractor.ts -> previewAndOdds.ts -> subAttackExecutor.ts -> retreatFreeStrikes.ts`. `stuntRules.ts` imports upstream `combat/{keywordsAndArmour,actionExtractor,previewAndOdds}` leaves directly. Maintain `0` circular imports across `src/rulesets/v1_0/**` and `src/importers/**`.
- **Shared Read-Only Evaluators:** `evaluateMove` (`activationRules.ts` -> `moveLosRules.ts`) and `evaluateAttack` + zero-math `flatInjuryPresentation` (`combat/previewAndOdds.ts` -> `combatRules.ts`) use shallow pose overrides (zero `structuredClone`).
- **Single-Source Spell Resolver:** Use `listUnitKnownSpells`, `unitKnowsSpell`, `resolveCanonicalSpellId`, `spellUsesCastSpellAction`, and `NON_CAST_SPELL_ACTION_IDS` from `activationRules.ts` everywhere.
- **Declarative Importer Reconciliation:** `src/importers/trenchCompanion.ts` houses the `17`-rule declarative `TC_PREBAKED_DELTAS` table and `reconcileTcPrebakedModelStats` so pre-baked Trench Companion exports never double-dip or drop modifiers.
- **7 Canonical One-Way Faction Leaves:** `src/rulesets/v1_0/factions/` (`blackGrailPassives.ts`, `courtPassives.ts`, `hereticLegionPassives.ts`, `ironSultanatePassives.ts`, `mercenariesPassives.ts`, `newAntiochPassives.ts`, `trenchPilgrimsPassives.ts`) co-locate `*_SCRIPTED_IDS`, `*_BAKED_IDS`, and `*_CAMPAIGN_IDS` with strict all-or-nothing `⚠ v0.1` honesty (including `FIRETEAM` / joint-activation IDs kept honestly badged `⚠ v0.1` until `v0.2` simultaneous dual-activation lands, while `Concentrated Attack`'s 3-Blood `Bloodbath` combat hook stays live) and subfaction datasheet recruitment rows (`listSubfactionGrantedUnitAbilities`).
- **`★ Actions` Special-Action Routing (`specialActions.ts`):** `Torture ACTION` (`combat_torture`, consumes `Fight`) and `Trample ACTION` (`combat_trample`, usable once per Activation alongside `Fight` against any `Down` enemy `<=1"` with `IGNORE ARMOUR` and no `<=32mm` cap) route through `★ Actions` backed by `evaluateAttack` / `CombatPanel`, while `Lord of Tumours` / `Great Maw` `Crushing Blows` (`CLEAVE 2`) is an exclusive alternative `Fight` mode (never Off-Hand).
- **7 Proving Ground Benches (`33/33` Factions • `38` Groups • `113` `tourSteps`):** `provingGrounds.ts` (`listProvingGroundBenches()`) is a barrel over `provingGrounds/{shared,sloth6c,blackGrail,ironSultanate,newAntioch5f,trenchPilgrims5g,heretic5h,mercenaries5i}.ts` paired with zero-`MatchState` `src/ui/benchTourBar.ts`.

## 3. Stylesheets & Zero-`MatchState` UI / Help / HUD Seams
- **Ordered Stylesheet Cascade:** `src/style.css` imports `src/styles/01-base-tokens-layout.css` through `14-contextual-help-overlay.css` in exact cascade order; CSS contract tests must follow `@import`.
- **Onboarding & Dual Help Surfaces (Zero `MatchState` Fields):**
  - `src/ui/welcomeOverlay.ts` (`WelcomeOverlay` launchpad + sub-768px banner; bare `/` stays 100% empty until launched).
  - `src/ui/contextualHelpOverlay.ts` (`ContextualHelpOverlay`, global `F1` live-DOM Zone Overview + `ⓘ` Control Inspect overlay with zero click-through and safe headless Node guards).
  - `src/ui/quickStartGuideModal.ts` (`QuickStartGuideModal`, global `?` 4-tab Starter Guide & 2.5D Map Legend). `F1` and `?` never stack.
- **Tactical HUD Seams:** Locked two-row `TopBar` (`src/ui/topBar.ts`) + stay-open `🐛 Report Bug` popover (`buildGitHubBugIssuePayload` in `src/ui/bugReport.ts`), symmetric window-shade sidebars + `<= 1600px` `125%` DPI laptop mode, `XcomHoverCard` (`src/ui/xcomHoverCard.ts`) top-center `BenchTourBar` obstacle avoidance, `combatModifierChips.ts` (`🎯 HIT` / `🩸 INJURY` split with crisp horizontal/vertical dividers + itemized flat modifier pills), `bottomHudClearance.ts`, `evaluateLastBotActionLifecycle`, and dual `🩸 Blood` / `☣ Infection` marker spend parity (`✦ Blessing (+1D)` / `🩸 Blood (-1D)` / `☣ Infect (-1D)` & mixed `Blood + Infection` `Bloodbath`) across `CombatPanel`, `ActivationBar`, `AssistToast`, and Retreat Free Strikes.

## 4. Local v1.1 Rules Lookup (`references/INDEX.md`)
- **Source of Truth:** Local PDFs in `.gitignore`d `references/` are extracted by `npm.cmd run rules:extract` (`scripts/extract-local-rules.mjs`) into concise `[Page N]` Markdown slices and `_full-pages.txt` under `references/extracted/`.
- **Lookup Protocol:** Before implementing or auditing v1.1 unit costs, Armoury limits, keywords, or faction rules:
  1. Read `references/INDEX.md` to locate the exact book, `[v1.1 Official]` vs `[v1.0.2 Supplement]` tag, page range, and slice file.
  2. Open **only** the single target `[Page N]` slice.
- **Hard Rules:** Never guess rules from LLM memory, never read whole books or `_full-pages.txt` into context, and never paste verbatim rulebook prose into `src/`, `tests/`, or `GEMINI.md`.

## 5. Standing Execution, Branding & Quarantine Rules
- **No Arbitrary Max-LOC Caps:** Arbitrary max-LOC ceilings on source files, faction leaves, UI classes, or passes are permanently banned (`0` LOC ratchets); split monoliths only along natural, non-circular domain boundaries when file size hurts active edit context.
- **Context Quarantine:** Do **NOT** read `src/rulesets/v1_0/mapGen.ts`, `src/rulesets/v1_0/mapgen/trenchNetwork.ts`, `src/rulesets/v1_0/trenchNetwork.ts`, `tests/m3-pass6a.test.ts`, bulk `tests/fixtures/campaign/*.json`, or `references/extracted/*/_full-pages.txt` unless explicitly asked.
- **Branding Hygiene:** Strictly use `"Sparring Bot"` / `"🤖 Bot"` in all user-facing strings (`0` `"AI"` labels).
- **Sequential Verification Gate:** Run `git status --short` before editing, consult `docs/ROADMAP.md` on planning passes, and run **`npm.cmd test` FIRST** (Node built-in test runner; **never** use `vitest`), waiting for it to complete before running **`npm.cmd run build`** (`tsc && vite build`). Never parallelize test and build.
- **CI Determinism:** `.github/workflows/deploy.yml` runs Node 22 with `--test-concurrency=2`, `CI: "true"`, and `process.env.CI` timing headroom.
- **Repo Hygiene:** Never overwrite `.git` or `.gitignore`, keep `references/`, `docs/rules-pdfs/`, and `*.pdf` untracked/ignored, and strip leading `\uFEFF` BOM before `JSON.parse` on user/fixture files.
