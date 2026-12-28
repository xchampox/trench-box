import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  areBasesOverlapping2D,
  getEffectiveSilhouetteHeight,
} from "../src/engine/geometry";
import { isFootprintCleanAgainstSunkenTrenches } from "../src/engine/matchLoop";
import { commitStagedMoveAction } from "../src/engine/stagedMove";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import {
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  clearBrokenStealthFlagsOnDraft,
  extractUnitCombatActions,
  getEligibleSinDonors,
  getProvingGroundBench,
  getSideCritThreshold,
  listFactionProvingGroundBenches,
  PROVING_GROUND_BENCHES,
  resolveUnitEffectiveFactionId,
  sideHasOverindulgence,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";
import {
  BenchTourBar,
  BenchTourController,
  prepareBenchStateForTourStep,
  renderBenchPopoverStepListHtml,
  validateBenchTourStepWithStore,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";
import {
  countProvingGroundSubfactionGroups,
  formatProvingGroundBenchSummary,
} from "../src/ui/welcomeOverlay";

const ruleset = v1_0Ruleset;

function getContiguousGroups(steps: ReadonlyArray<{ subfactionGroup: string }>): string[] {
  const groups: string[] = [];
  for (const s of steps) {
    const g = s.subfactionGroup.trim();
    if (groups.length === 0 || groups[groups.length - 1] !== g) {
      groups.push(g);
    }
  }
  return groups;
}

class MiniDomEl {
  tagName: string;
  id = "";
  className = "";
  innerHTML = "";
  textContent = "";
  attrs = new Map<string, string>();
  children: MiniDomEl[] = [];
  classList = {
    set: new Set<string>(),
    add: (...tokens: string[]) => tokens.forEach((t) => this.classList.set.add(t)),
    remove: (...tokens: string[]) => tokens.forEach((t) => this.classList.set.delete(t)),
    toggle: (token: string, force?: boolean) => {
      const next = force === undefined ? !this.classList.set.has(token) : Boolean(force);
      if (next) this.classList.set.add(token);
      else this.classList.set.delete(token);
      return next;
    },
    contains: (token: string) => this.classList.set.has(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  addEventListener(): void {}
  appendChild(child: MiniDomEl): MiniDomEl {
    this.children.push(child);
    return child;
  }
  querySelector(): null {
    return null;
  }
}

function withMiniDom<T>(fn: (stage: HTMLElement) => T): T {
  const prevDocument = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new MiniDomEl(tag),
  };
  try {
    const stage = new MiniDomEl("div") as unknown as HTMLElement;
    return fn(stage);
  } finally {
    if (prevDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  }
}

function createHeadlessSequentialDriver(store: EngineStore): BenchTourDriver {
  let pendingStunt = false;
  return {
    armCombatStep: () => true,
    executeCombatStep: () => true,
    closeCombatPanel: () => {},
    armLeftHandPath: () => true,
    executeLeftHandPath: () => true,
    confirmStagedMove: () => {
      const prevPositions = new Map<string, { x: number; y: number; z: number }>();
      for (const [uid, u] of Object.entries(store.getState().units)) {
        prevPositions.set(uid, { x: u.x, y: u.y, z: u.z });
      }
      const res = commitStagedMoveAction({
        store,
        getOverlaySpec: (uid) =>
          buildUnitSpatialOverlaySpec(
            store.getState(),
            store.getRuleset(),
            uid,
            store.getForcedMoveConfig()
          ),
      });
      if (res.committed) {
        store.applyMatchStateMutation(
          (draft) => {
            clearBrokenStealthFlagsOnDraft(draft, store.getRuleset(), {
              prevPositions,
            });
          },
          { commit: false }
        );
      }
      return res.committed;
    },
    hasOpenStuntPrompt: () => pendingStunt,
    hasPendingUnresolvedStuntPrompt: () => pendingStunt,
    confirmStuntPrompt: () => {
      pendingStunt = false;
      return true;
    },
    dismissStuntPrompt: () => {
      pendingStunt = false;
    },
    focusCamera: () => {},
    openInspectorTab: () => {},
  };
}

describe("Milestone M6C.1 — Subfaction-Sequenced Proving Grounds & Multi-Sin Court Expansion", () => {
  it("1. enforces non-empty, strictly contiguous subfactionGroup blocks in exact order across all 7 live benches", () => {
    const factionBenches = listFactionProvingGroundBenches();
    assert.equal(factionBenches.length, 7);

    const expectedGroupsByBench: Record<string, string[]> = {
      sloth_6c: [
        "Court of the Seven-Headed Serpent",
        "The Silk Bed of Sloth",
        "The High Cathedra of Pride",
        "The Iron Curule of Wrath",
        "The Hungering Throne of Gluttony",
        "The Golden Seat of Greed",
        "The Flesh Divan of Lust",
        "The Black Klismos of Envy",
      ],
      black_grail_5d: [
        "The Cult of the Black Grail",
        "Dirge of the Lost Hegemon",
        "The Great Hunger",
      ],
      iron_sultanate_5e: [
        "The Sultanate of the Iron Wall",
        "Defenders of the Iron Wall",
        "The House of Wisdom",
        "Assassins of Alamut",
      ],
      new_antioch_5f: [
        "Principality of New Antioch",
        "Papal States Intervention Force",
        "Expeditionary Forces of Abyssinia",
        "Éire Rangers",
        "Free State of Prussia",
        "Kingdom of Alba Assault Detachment",
        "The Red Brigade",
      ],
      trench_pilgrims_5g: [
        "Trench Pilgrims",
        "Cavalcade of the Tenth Plague",
        "War Pilgrimage of Saint Methodius",
        "Procession of the Sacred Affliction",
        "The Knights of Saint Lazarus",
        "Procession of the Blessed Flock",
      ],
      heretic_5h: [
        "Heretic Legions",
        "Trench Ghosts",
        "Knights of Avarice",
        "Heretic Naval Raiders",
        "The Drowned Choir",
        "The Leviathan Shoal",
      ],
      mercenaries_5i: [
        "Faithful Mercenaries",
        "Cross-Faction Mercenaries",
        "Fallen Mercenaries",
        "Deployable Companions",
      ],
    };

    for (const bench of factionBenches) {
      const seenFinishedGroups = new Set<string>();
      let prevGroup: string | null = null;

      for (const step of bench.tourSteps) {
        const grp = step.subfactionGroup.trim();
        assert.ok(
          grp.length > 0,
          `[${bench.id} / ${step.id}] must define a non-empty subfactionGroup`
        );
        if (prevGroup !== null && grp !== prevGroup) {
          seenFinishedGroups.add(prevGroup);
          assert.equal(
            seenFinishedGroups.has(grp),
            false,
            `[${bench.id} / ${step.id}] subfactionGroup "${grp}" reappeared non-contiguously after "${prevGroup}"`
          );
        }
        prevGroup = grp;
      }

      assert.deepEqual(
        getContiguousGroups(bench.tourSteps),
        expectedGroupsByBench[bench.id],
        `Unexpected subfactionGroup order on bench "${bench.id}"`
      );
      assert.equal(
        countProvingGroundSubfactionGroups(bench.tourSteps),
        expectedGroupsByBench[bench.id].length
      );
    }

    const summary = formatProvingGroundBenchSummary(PROVING_GROUND_BENCHES);
    assert.equal(summary.benchCount, 7);
    assert.equal(summary.stepCount, 113);
    assert.equal(summary.groupCount, 38);
    assert.equal(summary.badge, "7 Benches • 113 Steps");
  });

  it("2. validates every unit loadout via validateUnitLoadout, zero base overlaps, zero trench rim straddles & blockingZ: -2.0 on all 7 benches", () => {
    for (const bench of listFactionProvingGroundBenches()) {
      const state = bench.buildState();
      const allProfiles = [
        ...state.rosters.south.profiles,
        ...state.rosters.north.profiles,
      ];

      // Every custom sunken trench MUST set blockingZ === -2.0
      for (const piece of state.terrain) {
        if (piece.floorZ < 0 && piece.tags.includes("trench")) {
          assert.equal(
            piece.blockingZ,
            -2.0,
            `[${bench.id}] sunken trench "${piece.id}" must set blockingZ: -2.0 (got ${piece.blockingZ})`
          );
        }
        if (piece.partRole === "cover" && piece.floorZ === 0 && piece.blockingZ > 0) {
          assert.ok(
            piece.blockingZ >= 0.6,
            `[${bench.id}] low cover wall "${piece.id}" must have blockingZ >= 0.6" (got ${piece.blockingZ})`
          );
        }
      }

      // Every unit must pass strict validateUnitLoadout with zero sandboxLoadoutOverride
      for (const profile of allProfiles) {
        assert.notEqual(
          profile.sandboxLoadoutOverride,
          true,
          `[${bench.id}] [${profile.code}] must not use sandboxLoadoutOverride`
        );
        const effFid =
          resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ??
          state.rosters[profile.side].faction ??
          null;
        const report = validateUnitLoadout({
          state,
          catalog: ruleset.catalog,
          factionId: effFid,
          profile,
          sandboxOverride: false,
        });
        assert.equal(
          report.violations.length,
          0,
          `[${bench.id}] [${profile.code}] ${profile.name} (${effFid}) loadout violations: ${report.violations.join("; ")}`
        );

        const u = state.units[profile.id];
        assert.ok(u, `[${bench.id}] missing deployed UnitState for [${profile.code}]`);
        assert.equal(
          isFootprintCleanAgainstSunkenTrenches(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
            u.z,
            state.terrain,
            ruleset.movement.trenchTag
          ),
          true,
          `[${bench.id}] [${profile.code}] straddles a sunken trench rim`
        );
      }

      // Zero overlapping footprints on the same elevation band
      for (let i = 0; i < allProfiles.length; i += 1) {
        const pA = allProfiles[i];
        const uA = state.units[pA.id]!;
        const hA = getEffectiveSilhouetteHeight(pA, uA, ruleset.statusFlags);
        for (let j = i + 1; j < allProfiles.length; j += 1) {
          const pB = allProfiles[j];
          const uB = state.units[pB.id]!;
          const hB = getEffectiveSilhouetteHeight(pB, uB, ruleset.statusFlags);
          const zOverlap = uA.z < uB.z + hB - 1e-4 && uB.z < uA.z + hA - 1e-4;
          if (!zOverlap) continue;
          assert.equal(
            areBasesOverlapping2D(
              { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
              { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
            ),
            false,
            `[${bench.id}] overlapping bases: [${pA.code}] and [${pB.code}]`
          );
        }
      }
    }
  });

  it("3. verifies every bench across BOTH full sequential 0 -> N-1 tour execution AND direct step-k jump initialization", () => {
    for (const bench of listFactionProvingGroundBenches()) {
      // A) Direct step-index jump k = 0 .. N-1 via validateBenchTourStepWithStore + controller.startBench
      const jumpStore = new EngineStore(ruleset);
      const jumpCtrl = new BenchTourController(
        jumpStore,
        createHeadlessSequentialDriver(jumpStore),
        { useBrowserEntropy: false }
      );
      for (let k = 0; k < bench.tourSteps.length; k += 1) {
        const step = bench.tourSteps[k];
        const validation = validateBenchTourStepWithStore(jumpStore, bench, step);
        assert.equal(
          validation.valid,
          true,
          `[Direct Jump ${bench.id} #${k + 1} ${step.id}] failed validation: ${validation.reason}`
        );
        assert.equal(
          jumpCtrl.startBench(bench.id, { stepIndex: k }),
          true,
          `[Direct Jump ${bench.id} #${k + 1}] startBench returned false`
        );
        const snap = jumpCtrl.getSnapshot();
        assert.equal(snap.stepIndex, k);
        assert.equal(snap.step?.id, step.id);
        assert.ok(
          jumpStore.getState().units[step.actorId],
          `[Direct Jump ${bench.id} #${k + 1}] actor ${step.actorId} missing after arm`
        );
      }

      // B) Full sequential 0 -> N-1 execution preserving chainFromPrevious sequences
      const seqStore = new EngineStore(ruleset);
      const seqCtrl = new BenchTourController(
        seqStore,
        createHeadlessSequentialDriver(seqStore),
        { useBrowserEntropy: false }
      );
      assert.equal(seqCtrl.startBench(bench.id, { stepIndex: 0 }), true);

      for (let k = 0; k < bench.tourSteps.length; k += 1) {
        const step = bench.tourSteps[k];
        const snapArmed = seqCtrl.getSnapshot();
        assert.equal(
          snapArmed.stepIndex,
          k,
          `[Sequential ${bench.id}] expected stepIndex ${k}, got ${snapArmed.stepIndex}`
        );
        assert.equal(snapArmed.step?.id, step.id);
        assert.equal(snapArmed.phase, "armed");
        assert.ok(
          seqStore.getState().units[step.actorId],
          `[Sequential ${bench.id} #${k + 1}] actor ${step.actorId} missing`
        );

        if (step.kind.type === "inspect") {
          // 1-beat Space advance on inspect
          assert.equal(seqCtrl.handleSpace(), true);
        } else {
          // Beat 1: resolve
          assert.equal(
            seqCtrl.handleSpace(),
            true,
            `[Sequential ${bench.id} #${k + 1} ${step.id}] Beat 1 handleSpace failed`
          );
          assert.equal(
            seqCtrl.getSnapshot().phase,
            "resolved",
            `[Sequential ${bench.id} #${k + 1} ${step.id}] failed to transition to resolved`
          );
          // Beat 2: advance to k + 1 (or wrap to 0 on final step)
          assert.equal(
            seqCtrl.handleSpace(),
            true,
            `[Sequential ${bench.id} #${k + 1} ${step.id}] Beat 2 advance failed`
          );
        }
      }
      // After final step wraps cleanly back to 0
      assert.equal(seqCtrl.getSnapshot().stepIndex, 0);
      assert.equal(seqCtrl.getSnapshot().phase, "armed");
    }
  });

  it("4. verifies live Court Multi-Sin mechanics & zero cross-talk on expanded sloth_6c (Ophidian Inversion, Non Pavebo, Proud Standard, Seething Heat, Overindulgence scoping, Spoils of Lust & exact 8-Sin Sloth pool)", () => {
    const bench = getProvingGroundBench("sloth_6c")!;
    const baseState = bench.buildState();

    // 4a. Initial Sloth Sin pool remains exact 8 Sin (2 HL + 4 SR + 2 YF2), Yoke Fiend Sin = 2 < 3 (no premature Glory Lost)
    const hkSloth = baseState.rosters.south.profiles.find((p) => p.code === "HK")!;
    const donors = getEligibleSinDonors(baseState, ruleset, "south", hkSloth.id);
    assert.equal(
      donors.reduce((acc, d) => acc + d.sinCount, 0),
      8,
      "Expanded sloth_6c must keep initial South Sin pool at exact 8 Sin"
    );
    const totalYokeSin = baseState.rosters.south.profiles
      .filter((p) => p.modelId === "md_yokefiend")
      .reduce((sum, p) => sum + (baseState.units[p.id]?.markers.sin ?? 0), 0);
    assert.equal(
      totalYokeSin,
      2,
      "Yoke Fiends must start at 2 total Sin (< 3) so Glory Lost does not prematurely trigger"
    );

    // 4b. Overindulgence & Proud Standard subfaction scoping: Sloth [PR] gets NEITHER, Pride [PPR] gets 11+ Crit, Gluttony [GHK] gets Overindulgence
    const prSloth = baseState.rosters.south.profiles.find((p) => p.code === "PR")!;
    const pprPride = baseState.rosters.south.profiles.find((p) => p.code === "PPR")!;
    const ghkGlut = baseState.rosters.south.profiles.find((p) => p.code === "GHK")!;
    assert.equal(sideHasOverindulgence(baseState, ruleset.catalog, "south", prSloth), false);
    assert.equal(sideHasOverindulgence(baseState, ruleset.catalog, "south", ghkGlut), true);
    assert.equal(getSideCritThreshold(baseState, ruleset, "south", prSloth), 12);
    assert.equal(getSideCritThreshold(baseState, ruleset, "south", pprPride), 11);

    // 4c. Base Court Ophidian Rifle Unnatural Inversion flips BOTH Cover & Long Range to +1D
    const ophStep = bench.tourSteps.find((s) => s.id === "court_base_ophidian_invert")!;
    const ophState = prepareBenchStateForTourStep({
      bench,
      step: ophStep,
      currentState: baseState,
      ruleset,
      canPreserveChain: false,
    });
    const ophAct = extractUnitCombatActions(ophState, ruleset, ophStep.actorId).find(
      (a) => a.sourceId === "eq_ophidianrifle"
    )!;
    const ophPrev = buildCombatPreviewContext({
      state: ophState,
      ruleset,
      attackerId: ophStep.actorId,
      action: ophAct,
      targetUnitId: ophStep.kind.type === "shoot" ? ophStep.kind.targetId : undefined,
    })!;
    assert.equal(ophPrev.legality.legal, true);
    assert.ok(
      ophPrev.actionModifiers.some((m) => /Ophidian Inversion \(Cover\)/i.test(m.label) && m.value === 1),
      "Ophidian Rifle step must trigger +1D Cover Unnatural Inversion"
    );
    assert.ok(
      ophPrev.actionModifiers.some((m) => /Ophidian Inversion \(Long Range\)/i.test(m.label) && m.value === 1),
      "Ophidian Rifle step must trigger +1D Long Range Unnatural Inversion"
    );

    // 4d. Pride Non Pavebo awards +2 Sin (+1 Beacon of Corruption = 3 Sin, with zero Superior aura cross-talk)
    const prideStep = bench.tourSteps.find((s) => s.id === "court_pride_nonpavebo_standard")!;
    const prideState = prepareBenchStateForTourStep({
      bench,
      step: prideStep,
      currentState: baseState,
      ruleset,
      canPreserveChain: false,
    });
    assert.equal(
      prideState.units[prideStep.actorId]?.markers.sin,
      3,
      "Pride Praetor [PPR] activating in Open terrain must gain +1 Beacon of Corruption + +2 Non Pavebo = 3 Sin"
    );
    assert.ok(
      prideState.activeActivation?.appliedTriggers.includes("non_pavebo"),
      "Pride [PPR] must trigger Non Pavebo in Open terrain"
    );
    assert.equal(
      prideState.activeActivation?.appliedTriggers.includes("pride_superior"),
      false,
      "Pride [PPR] must remain outside 18\" LoS Superior aura of Wretched"
    );

    // 4e. Wrath Seething Heat (+1D Melee within 8" of [WST]) active on [WHK], NOT leaking onto Sloth [PR]
    const wrathStep = bench.tourSteps.find((s) => s.id === "court_wrath_pernach_seething")!;
    const wrathState = prepareBenchStateForTourStep({
      bench,
      step: wrathStep,
      currentState: baseState,
      ruleset,
      canPreserveChain: false,
    });
    const pernachAct = extractUnitCombatActions(wrathState, ruleset, wrathStep.actorId).find(
      (a) => a.sourceId === "eq_ruinouspernach"
    )!;
    const wrathPrev = buildCombatPreviewContext({
      state: wrathState,
      ruleset,
      attackerId: wrathStep.actorId,
      action: pernachAct,
      targetUnitId: wrathStep.kind.type === "melee" ? wrathStep.kind.targetId : undefined,
    })!;
    assert.ok(
      wrathPrev.actionModifiers.some((m) => /Seething Heat/i.test(m.label) && m.value === 1),
      "Wrath [WHK] must receive +1D Melee from Wrath Saint [WST] Seething Heat"
    );

    // 4f. Lust Spoils of Lust (+1 Blood at activation start) + Lustful (-1D from unmuzzled [LYF])
    const lustStep = bench.tourSteps.find((s) => s.id === "court_lust_spoils_lustful")!;
    const lustState = prepareBenchStateForTourStep({
      bench,
      step: lustStep,
      currentState: baseState,
      ruleset,
      canPreserveChain: false,
    });
    assert.equal(
      lustState.units[lustStep.actorId]?.markers.blood,
      1,
      "Activating <=1\" of Lust Wretched [LWR] must apply +1 Blood via Spoils of Lust"
    );
    const lustAct = extractUnitCombatActions(lustState, ruleset, lustStep.actorId).find(
      (a) => a.sourceId === "eq_trenchclub"
    )!;
    const lustPrev = buildCombatPreviewContext({
      state: lustState,
      ruleset,
      attackerId: lustStep.actorId,
      action: lustAct,
      targetUnitId: lustStep.kind.type === "melee" ? lustStep.kind.targetId : undefined,
    })!;
    assert.ok(
      lustPrev.actionModifiers.some((m) => /Lustful/i.test(m.label) && m.value === -1),
      "Enemy outnumbered within 1\" by unmuzzled Lust Yoke Fiend [LYF] must take -1D Lustful penalty"
    );
  });

  it("5. renders non-clickable .tb-bench-popover-group headers in contiguous order, displays subfactionGroup in BenchTourBar, and preserves dark scrollbars & Blank Sandbox boot", () => {
    for (const bench of listFactionProvingGroundBenches()) {
      const html = renderBenchPopoverStepListHtml(bench);
      const headerMatches = [
        ...html.matchAll(/<li class="tb-bench-popover-group" role="presentation">([\s\S]*?)<\/li>/g),
      ].map((m) => m[1]);
      const expectedHeaders = getContiguousGroups(bench.tourSteps);
      assert.deepEqual(
        headerMatches,
        expectedHeaders,
        `Popover group headers must match contiguous subfactionGroups on "${bench.id}"`
      );

      // Clickable 1-based step-jump buttons preserved for every step
      const stepBtnMatches = [...html.matchAll(/data-bench-step-idx="(\d+)"/g)].map(
        (m) => Number(m[1])
      );
      assert.equal(stepBtnMatches.length, bench.tourSteps.length);
      for (let i = 0; i < bench.tourSteps.length; i += 1) {
        assert.equal(stepBtnMatches[i], i);
        assert.ok(html.includes(`<span class="tb-bench-step-num">${i + 1}.</span>`));
      }
    }

    // BenchTourBar renders active subfactionGroup pill alongside preserved two-line Title + Expect: layout
    withMiniDom((stage) => {
      const store = new EngineStore(ruleset);
      const ctrl = new BenchTourController(
        store,
        createHeadlessSequentialDriver(store),
        { useBrowserEntropy: false }
      );
      const bar = new BenchTourBar(stage, store, ctrl);
      assert.equal(ctrl.startBench("sloth_6c", { stepIndex: 0 }), true);
      bar.render(ctrl.getSnapshot());
      const html = (bar.getRootEl() as unknown as MiniDomEl).innerHTML;
      assert.match(
        html,
        /<div class="btour-group-line"><span class="btour-group-pill">Court of the Seven-Headed Serpent<\/span><\/div>/
      );
      assert.match(
        html,
        /<div class="btour-title-line"><strong class="btour-title">[\s\S]*?<\/strong><\/div>/
      );
      assert.match(
        html,
        /<div class="btour-expect-line"><span class="btour-expect"><strong>Expect:<\/strong>/
      );
    });

    // CSS contract: .tb-bench-popover-group non-clickable & .tb-bench-popover dark scrollbar
    const tourCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/09-bench-popover-and-tour.css"),
      "utf8"
    );
    const groupCss = tourCss.match(/\.tb-bench-popover-group\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(groupCss, /pointer-events:\s*none/i);
    const popCss = tourCss.match(/\.tb-bench-popover\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(popCss, /color-scheme:\s*dark/i);

    // Blank Sandbox boot remains 100% empty with 0 tour fields on MatchState
    const blank = createBlankMatchState(ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal("subfactionGroup" in blank, false);
  });
});
