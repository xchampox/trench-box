# Trench Box — Master Architecture & Gamified Roadmap

## Core Guardrails
1. **Strict Two-Layer Engine:** `src/engine/` stays 100% rules-agnostic (reads thresholds/tags from `RulesetConstants`); faction/catalog/importer logic lives in `src/rulesets/` and `src/importers/`.
2. **Compact MatchState:** Store lightweight ID/count/state references on `MatchState` (keep transient VFX out of saves); resolve `rulesText`, weapon profiles, and modifiers dynamically from `catalog.json`.
3. **Board-First Spatial HUD & Phase Declutter:** Keep gameplay eyes on the canvas (floating hover cards, diegetic base pips, movement/aura tethers) while retaining the collapsible Right Sidebar for full rules reference and referee overrides. Show only UI for the active phase/action. No post-battle Trauma/XP screens (handled in Trench Companion).
4. **90/10 Automation + Escape Hatch:** Automate 100% of core mechanics, universal keywords, and active campaign faction hooks, paired with manual `±DICE` steppers and an `Override` toggle so niche relics never soft-lock play.

## Pass Roadmap
- **M1 & M2 Pass 1–2 (Complete):** 2.5D LoS slice, checkpoints, dice/Bloodbath tray, merged v1.0/v1.0.2 catalog compiler, Trench Companion JSON importer, catalog quick-spawner, live datasheet.
- **M2 Pass 3 (Complete — Physics, Verticality, Measured Heights & Campaign Hardening):**
  - Solid base-to-base non-overlap (`0.00"` flush snap for round & rotated `30x60mm` ovals; ignores `OoA` and non-overlapping vertical `[z, z+h]` spans).
  - `Melee 1"` 3D engagement toggle & tethers, `Auras: Selected | All` declutter toggle, Card 3 per-side live Board Marker totals (`Sin`/`Blood`/`Infection`/`Blessing`), `Dug In` flag, `"mined"` terrain tag.
  - True 3D `FLYING` diagonal distance vs. Ground sheer-wall climb costs, wall-base clamping, and non-blocking Climb / `3"+` Fall Smart Assist cards (`Mountaineer Kit` hint).
  - Measured weapon-stripped STL `silhouetteHeight` overrides (`1.05"` dogs up to `4.00"` Saints), `Preview 1.1` & campaign subfaction base sizes (`md_matagothag`, `md_gergorigula`, `md_anchoriteshrine_saintmethodius`, `md_lordoftumors_hunger`, `md_plagueknight_butcherknight`, `md_scriptureguardian`, etc.), 3-char token code cap on 100+ char names, staging Base Size override, `BLESSED N` seeding, and `tests/fixtures/warbands/` quick-loader.
- **M2 Pass 4 (Complete — Activation Bar, Turn Economy & Spatial Token HUD):**
  - Top-screen Ready/Spent/Deferred Activation Ribbon + bottom `Start Activation -> End Activation` action bar: `Stand Up (1/2 Move)`, mutually exclusive `Move / Charge (+D6" capped at 12", or flat 12" Charge of Hatred) / Retreat (engaged free-strike skull warning)`, `Dash (Risky 7+, Slow 1/2)`, `HEAVY` & non-`ASSAULT` lockouts, spell-per-activation tracking (`Shroud of Balak` double-cast), and `Override` unlock.
  - Diegetic token rim pips (`Blood`/`Sin`/`Infection`/`Blessing`), tilted `DOWN` & cracked `TOUGH` badges, two-tone `Move / Dash` contours, live Aura Snap Tethers while dragging, `T` Threat Rings (with `1"` Wretched screen check), and Forced Movement (`Pull/Push/Teleport`).
  - Auto-passives: `Beacon of Corruption`, `Totemic`, `+1 Infection` tick, `REGENERATE N`, `Possessed` forced Risky Dash alert, `Crown of Hellfire` end pulse, `Taedium Operandi` (`+2 Sin` Risky conversion on normal rolls only), `Fireteam` pairing + `Concentrated Attack`, `Deferred` (`Entropy's Arrow`), and 50% Morale alert.
- **M2 Pass 4.5 (Active — Terrain Base-Footprint Collision, Gap-Squeeze Routing, 35% Ledge Overhang & Free Base-Width Climb):**
  - Walkable `+4"` Solid Blockers/Buildings (`<= 35%` roof overhang + `0.00"` lower-level sheer-wall non-clipping) separated from ruleset-driven `"impassable"` presets (`"landmark"` `+4"` LoS-blocking statue/monolith, `"chasm"` `0"` non-LoS-blocking lava/chasm hazard) plus `"barbed_wire"` (`6"×1.5"` difficult + dangerous).
  - Analytic normalized unit-circle polygon-vs-base MTV for round (`25–60mm`) and rotated `30x60mm` oval footprints, `35%` Tabletop Ledge Overhang (`maxLedgeOverhangRatio: 0.35`, co-elevated bridging, thin-fence drop-off, `Shift` / `Referee Override` Wobbly Model bypass), and inverted sunken trench physics (`100%` sunken cavity fit with `0.00"` inner earthen wall clamping & L/T-trench seam bridging, `z = 0"` parapet `35%` overhang, `< 3"` free trench exit vs `<= -3"` deep trench climb/fall).
  - 2D Ground obstacle corner-wrapping router & orientation-aware gap-squeeze filtering (`Q/E` rotated `30x60mm` lengthwise `1.18"` profile threading narrow alleys that block `60mm` bases, live bent drag polylines, `"⛔ GAP TOO NARROW"` & `"🧱 ROUTED AROUND OBSTACLE"` callouts; bypassed mid-path by `FLYING` & `Teleport`).
  - Free base-width upward sheer climbs (`freeClimbBaseWidth: true`: `d_approach + deltaZ + d_onRoof` with `0.00"` horizontal crossing up to `fullLedgePoint` `+R` inside the roof/parapet) vs. true 3D `FLYING` diagonal hypotenuse.
- **M2 Pass 5 (XCOM Hover Odds Card & Weapon/Spell Combat Loop):**
  - October 2026 Rules Review + `Preview 1.1` / Great Hunger catalog patch & structured `attackProfile` metadata (` references/` PDFs git-ignored).
  - Click Weapon/Spell -> Floating XCOM Target Hover Card next to enemy base showing live `Hit %`, `Crit %`, `Minor %`, `Down %`, and `Out of Action %`, with interactive 4-marker spender (`Blood`, `Infection`, `Blessing`, `Sin` battery picker) and side-by-side `+DICE` vs. `Bloodbath` kill-% comparison.
  - Ghost 3D `BLAST` ring (amber friendly-fire warning including `1"` melee splash) + `(7 - Roll)"` `SCATTER` vector slide, and 1-click Injury + Elemental Rider commit (`ARMOUR PIERCING`, `IGNORE ARMOUR` vs `IMPERVIOUS`, `Undead Fortitude`, `Artificial Life`, `Lesser Mark of Cain`, `Soporific Smog`, `Down-on-Down`, `Memento Mori`, `GOLEM`, `TOUGH`, `GAS`/`FIRE`/`SHRAPNEL` + `Perversion of God's Laws`, `Torture ACTION`).
- **M2 Pass 6 (Micro-Juice & Procedural Foley Polish):**
  - 120ms hit-stop & subtle crit/Bloodbath shake, 200ms shot/spell tracers, transient canvas floor scars/scorch/gas haze, and procedural WebAudio synth foley (`Mute` toggle).
- **Milestone 3 (Playable Multi-Floor Ruins, Deployment Bench & Scenarios):**
  - Pre-Game Off-Board Deployment Bench (alternating drops, `8"` No-Infiltrate bubbles, `6"` Scout zones, hidden/decoy Sapper Mines).
  - Compound multi-floor Ruin prefabs with `[zMin, zMax]` vertical slabs (clickable `Solid / Window / Door / Low Rubble / Ladder` walls, upper mezzanines with indoor ceiling-height checks against unit `silhouetteHeight`, `Tab` floor toggle, Ground Cutaway X-ray).
  - `scenarios.json`, live `1"` Objective control, semi-assisted Glorious Deeds tracker, and seeded Terrain Generator.
- **Milestone 4 (Solo Tactical AI Opponent):** Heuristic/LLM North Force controller.