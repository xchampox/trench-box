# GEMINI.md -- Trench Box Workspace Guide

## 1. Architecture & Blank Boot Guardrails
- **Stack:** Standalone local tabletop sandbox built with **Vite + TypeScript + HTML5 `<canvas>` + plain CSS** (no React/Vue/Tailwind/Three.js, no external backend).
- **Three-Layer Separation:**
  1. `src/engine/` -- 100% rules-agnostic 2.5D physics, geometry (`1" = 25.4mm`, Y-flipped `y=0` South bottom, base-edge gaps, vertical `z` + `silhouetteHeight`), centralized `MatchState` store (`src/engine/state.ts`), 50-step Undo/Redo, canvas, LoS slice, and dice math. Never hardcode faction/unit rules here.
  2. `src/rulesets/v1_0/` -- Trench Crusade **v1.1** data (`catalog.json`, `constants.json`), combat/activation/loadout/scenario rules, tactical AI, and procedural `mapGen`.
  3. `src/ui/` + `src/importers/` + `src/main.ts` -- Tabletop toolbar, HUD/inspector, and Trench Companion JSON importer.
- **100% Blank Sandbox Boot:** App must always boot empty (`0` units, `0` terrain, `matchConfig == null`), even with dev fixtures present under `tests/fixtures/warbands/`.
- **Sandbox First & Centralized Mutations:** Never block free drag/rotate; mutate `MatchState` only through `src/engine/state.ts` actions (push Undo only on completed actions).

## 2. Local v1.1 Rules Lookup (`references/INDEX.md`)
- **Source of Truth:** Local PDFs in `.gitignore`d `references/` are extracted by `npm.cmd run rules:extract` (`scripts/extract-local-rules.mjs`) into `<600`-line `[Page N]` Markdown slices and `_full-pages.txt` under `references/extracted/`.
- **Lookup Protocol:** Before implementing or auditing v1.1 unit costs, Armoury limits, keywords, or faction rules:
  1. Read `references/INDEX.md` (`<= 180` lines) to locate the exact book, `[v1.1 Official]` vs `[v1.0.2 Supplement]` tag, page range, and slice file.
  2. Open **only** the single target `<600`-line slice (or use `rg` against `references/extracted/<slug>/_full-pages.txt`).
- **Hard Rules:** Never guess rules from LLM memory, never read whole books or `_full-pages.txt` into context, and never paste verbatim rulebook prose into `src/`, `tests/`, or `GEMINI.md`.

## 3. Context Quarantine & Verification
- **Context Quarantine:** Do **NOT** read `src/rulesets/v1_0/mapGen.ts` or `src/rulesets/v1_0/mapgen/trenchNetwork.ts` unless explicitly asked.
- **Test Runner:** `npm.cmd test` runs Node's built-in test runner (`node --import ./scripts/test-loader.mjs --test --test-concurrency=4 "tests/**/*.test.ts"`). **Never** use `vitest`.
- **Verification Gate:** Run `git status --short` before editing, consult `docs/ROADMAP.md` on planning passes, and confirm `npm.cmd test` and `npm.cmd run build` (`tsc && vite build`) pass with `0` errors.
- **No Arbitrary Max-LOC Caps:** Arbitrary max-LOC ceilings on source files, faction leaves, UI classes, or passes are permanently banned; split monoliths only along natural, non-circular domain boundaries when file size hurts active edit context.
- **Repo Hygiene:** Never overwrite `.git` or `.gitignore`, keep `references/`, `docs/rules-pdfs/`, and `*.pdf` untracked/ignored, and strip leading `\uFEFF` BOM before `JSON.parse` on user/fixture files.
