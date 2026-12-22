# Trench Box (`v0.1-alpha • Rules v1.1`)

A pure client-side **2.5D HTML5 Canvas tabletop sandbox & ruleset engine** for *Trench Crusade* (`v1.1`).

- **Zero backend, zero accounts, zero telemetry** — runs 100% locally in your browser.
- **Offline-capable Desktop PWA** — installable directly from Chromium/Edge browsers (`⬇ Install Desktop App`) and cached locally via Service Worker.
- **2.5D Tabletop Physics & Rules-Verified LoS** — real base sizes (`25mm–60mm` rounds + rotatable `30×60mm` ovals), sunken trenches, multi-floor ruins, climbing/falling, cover, elevation (`z` + `silhouetteHeight`), live probability hover cards, and 50-step Undo/Redo (`Ctrl+Z` / `Ctrl+Y`).

---

## Quick Launch Ways to Play

| Mode | Deep Link | What It Does |
| --- | --- | --- |
| **Live Browser Launchpad** | `/trench-box/` | Boots a clean blank sandbox with the Welcome Launchpad overlay. |
| **1-Click Instant Clash** | `/trench-box/?demo=1` | Auto-generates a verified 36"×36" battlefield and deploys validated `800D` starter warbands (Human South vs **Sparring Bot** North) straight into Turn 1 Activation 1. |
| **Trench Companion Import** | Launchpad → *Paste Trench Companion Warband* | Paste or drag-and-drop a [Trench Companion](https://trench-companion.com/) `TTS.json` export directly into the pre-deploy staging checklist. |
| **Custom Match Setup** | Launchpad → *Custom Match Setup* | Pick scenario, terrain archetype, seed, starter presets or custom rosters, and inspect the board in Terrain Review before deployment. |
| **Guided Mechanics Tours** | Launchpad → *Guided Mechanics Tours* | 5 interactive `Space`-driven Proving Ground tours covering 2.5D movement, spells, retreats, and faction mechanics. |

### Interactive Guided Mechanics Tours (`Space`-Driven)

Jump directly into any Proving Ground bench via URL query parameter (optional `&step=<n>` jumps to a specific step):

- **Court / Sloth & Goetic Spells:** `/trench-box/?bench=sloth_6c`
- **New Antioch & Fireteams:** `/trench-box/?bench=new_antioch_5f`
- **Heretic Legion & Infiltrators:** `/trench-box/?bench=heretic_5h`
- **Trench Pilgrims & Shrine Anchorites:** `/trench-box/?bench=trench_pilgrims_5g`
- **Mercenaries & Special Kits:** `/trench-box/?bench=mercenaries_5i`

---

## What "Sparring Bot" Is (and Isn't)

**Sparring Bot** is a **100% deterministic local TypeScript heuristic sparring partner** running in `<5ms` per decision inside your browser tab:

- **Zero LLM APIs** and **zero cloud calls** — everything computes offline on your machine.
- **Zero machine-generated artwork or assets** — all board rendering, tokens, and icons are procedural HTML5 Canvas / hand-authored geometric SVG.
- **Transparent step-by-step previews** — Sparring Bot previews its intended move/action on the canvas so you can inspect every roll and press `Space` (or click Confirm) to step through at tabletop pace.

---

## Local Development & Verification

Requires **Node.js 22+**:

```bash
npm install
npm run dev      # Start local Vite dev server (base: "./")
npm test         # Run Node native test suite
npm run build    # Type-check (tsc) + production Vite/PWA build
```

To build locally with the GitHub Pages base path (`/trench-box/`):

```powershell
$env:GITHUB_PAGES="true"; npm run build
```

---

## Unofficial Fan Project & Attribution Notice

**Trench Box** is an unofficial, non-commercial community fan tool created for tabletop practice, list testing, and rules visualization. *Trench Crusade* is the intellectual property of **Factory Fortress Inc.** and the official *Trench Crusade* creators — please support the game via the official rulebooks and build your warbands using [Trench Companion](https://trench-companion.com/).

- **No copyrighted rulebook PDFs, extracted rulebook text, or official artwork** are included in this repository.
- **Alpha Tabletop Escape Hatch:** Niche or unautomated edge-case triggers are marked with `⚠ v0.1` badges and can be resolved at any time using the **`⚖ Referee`** tabletop hand-of-God toggle (with full `Ctrl+Z` Undo safety).
