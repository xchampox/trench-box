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
  applyMatchAction,
  buildCombatPreviewContext,
  buildUnitSpatialOverlaySpec,
  clearBrokenStealthFlagsOnDraft,
  computeDashMoveAllowance,
  computeStandardMoveAllowance,
  evaluateActivationEconomy,
  evaluateMovePreviewTerrainParity,
  executeCombatSubAttack,
  extractUnitCombatActions,
  getProvingGroundBench,
  getSideCritThreshold,
  getTargetInjuryMarkerPool,
  listFactionProvingGroundBenches,
  listProvingGroundBenches,
  resolveUnitEffectiveFactionId,
  unitHasMarksmanshipOfIronWall,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";
import {
  BenchTourController,
  prepareBenchStateForTourStep,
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

describe("Milestone M6C.2 — Full 7-of-7 Major-Compendium Proving Ground Benches (Black Grail & Iron Sultanate)", () => {
  it("1. listProvingGroundBenches() exposes all 7 canonical benches in exact order with non-empty, strictly contiguous subfactionGroup blocks", () => {
    const benches = listFactionProvingGroundBenches();
    assert.ok(listProvingGroundBenches().length >= benches.length);
    assert.deepEqual(
      benches.map((b) => b.id),
      [
        "sloth_6c",
        "black_grail_5d",
        "iron_sultanate_5e",
        "new_antioch_5f",
        "trench_pilgrims_5g",
        "heretic_5h",
        "mercenaries_5i",
      ]
    );

    const expectedNewGroups: Record<string, string[]> = {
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
    };

    for (const bench of benches) {
      const seenFinished = new Set<string>();
      let prev: string | null = null;
      for (const step of bench.tourSteps) {
        const g = step.subfactionGroup.trim();
        assert.ok(g.length > 0, `[${bench.id}/${step.id}] missing subfactionGroup`);
        if (prev !== null && g !== prev) {
          seenFinished.add(prev);
          assert.equal(
            seenFinished.has(g),
            false,
            `[${bench.id}/${step.id}] subfactionGroup "${g}" repeated non-contiguously`
          );
        }
        prev = g;
      }
      if (expectedNewGroups[bench.id]) {
        assert.deepEqual(
          getContiguousGroups(bench.tourSteps),
          expectedNewGroups[bench.id]
        );
        assert.equal(
          countProvingGroundSubfactionGroups(bench.tourSteps),
          expectedNewGroups[bench.id].length
        );
      }
    }

    const summary = formatProvingGroundBenchSummary(benches);
    assert.equal(summary.benchCount, 7);
    assert.equal(summary.stepCount, 113);
    assert.equal(summary.groupCount, 38);
    assert.equal(summary.badge, "7 Benches • 113 Steps");

    // WelcomeOverlay CSS bounds 7-bench picker height for <=1600px laptop viewports
    const welcomeCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/13-welcome-and-quickstart.css"),
      "utf8"
    );
    const listCss = welcomeCss.match(/\.wo-bench-list\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(listCss, /max-height:/i);
    assert.match(listCss, /overflow-y:\s*auto/i);

    // Blank Sandbox boot remains 100% empty with 0 tour fields in MatchState
    const blank = createBlankMatchState(ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
  });

  it("2. validates every unit loadout, trench blockingZ: -2.0, cover >= 0.6\", zero overlaps & clean trench footprints on black_grail_5d and iron_sultanate_5e", () => {
    for (const benchId of ["black_grail_5d", "iron_sultanate_5e"] as const) {
      const bench = getProvingGroundBench(benchId)!;
      assert.ok(bench, `Missing bench ${benchId}`);
      const state = bench.buildState();

      assert.equal(state.matchConfig?.provingGround, true);
      assert.equal(state.matchConfig?.controllers.south, "human");
      assert.equal(state.matchConfig?.controllers.north, "human");

      for (const piece of state.terrain) {
        if (piece.floorZ < 0 && piece.tags.includes("trench")) {
          assert.equal(
            piece.blockingZ,
            -2.0,
            `[${benchId}] sunken trench "${piece.id}" must set blockingZ: -2.0`
          );
        }
        if (piece.partRole === "cover" && piece.floorZ === 0 && piece.blockingZ > 0) {
          assert.ok(
            piece.blockingZ >= 0.6,
            `[${benchId}] low cover wall "${piece.id}" must have blockingZ >= 0.6"`
          );
        }
      }

      const allProfiles = [
        ...state.rosters.south.profiles,
        ...state.rosters.north.profiles,
      ];
      for (const profile of allProfiles) {
        assert.notEqual(profile.sandboxLoadoutOverride, true);
        const effFid =
          resolveUnitEffectiveFactionId(state, ruleset.catalog, profile) ??
          state.rosters[profile.side].faction ??
          null;
        const rep = validateUnitLoadout({
          state,
          catalog: ruleset.catalog,
          factionId: effFid,
          profile,
          sandboxOverride: false,
        });
        assert.equal(
          rep.violations.length,
          0,
          `[${benchId}] [${profile.code}] ${profile.name} (${effFid}) violations: ${rep.violations.join("; ")}`
        );

        const u = state.units[profile.id];
        assert.ok(u, `[${benchId}] missing UnitState for [${profile.code}]`);
        assert.equal(
          isFootprintCleanAgainstSunkenTrenches(
            { center: { x: u.x, y: u.y }, rot: u.rot, base: profile.base },
            u.z,
            state.terrain,
            ruleset.movement.trenchTag
          ),
          true,
          `[${benchId}] [${profile.code}] straddles a sunken trench rim`
        );
      }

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
            `[${benchId}] overlapping bases: [${pA.code}] and [${pB.code}]`
          );
        }
      }
    }
  });

  it("3. executes both black_grail_5d and iron_sultanate_5e across full sequential 0 -> N-1 tours AND direct step-k jumps", () => {
    for (const benchId of ["black_grail_5d", "iron_sultanate_5e"] as const) {
      const bench = getProvingGroundBench(benchId)!;

      // A) Direct step-k jump initialization (?bench=<id>&step=<k>)
      const jumpStore = new EngineStore(ruleset);
      const jumpCtrl = new BenchTourController(
        jumpStore,
        createHeadlessSequentialDriver(jumpStore),
        { useBrowserEntropy: false }
      );
      for (let k = 0; k < bench.tourSteps.length; k += 1) {
        const step = bench.tourSteps[k];
        const val = validateBenchTourStepWithStore(jumpStore, bench, step);
        assert.equal(
          val.valid,
          true,
          `[Jump ${benchId} #${k + 1} ${step.id}] failed validation: ${val.reason}`
        );
        assert.equal(jumpCtrl.startBench(benchId, { stepIndex: k }), true);
        const snap = jumpCtrl.getSnapshot();
        assert.equal(snap.stepIndex, k);
        assert.equal(snap.step?.id, step.id);
        assert.ok(jumpStore.getState().units[step.actorId]);
      }

      // B) Sequential 0 -> N-1 execution preserving chainFromPrevious sequences
      const seqStore = new EngineStore(ruleset);
      const seqCtrl = new BenchTourController(
        seqStore,
        createHeadlessSequentialDriver(seqStore),
        { useBrowserEntropy: false }
      );
      assert.equal(seqCtrl.startBench(benchId, { stepIndex: 0 }), true);

      for (let k = 0; k < bench.tourSteps.length; k += 1) {
        const step = bench.tourSteps[k];
        const snap = seqCtrl.getSnapshot();
        assert.equal(snap.stepIndex, k);
        assert.equal(snap.step?.id, step.id);
        assert.equal(snap.phase, "armed");

        if (step.kind.type === "inspect") {
          assert.equal(seqCtrl.handleSpace(), true);
        } else {
          assert.equal(
            seqCtrl.handleSpace(),
            true,
            `[Sequential ${benchId} #${k + 1} ${step.id}] Beat 1 failed`
          );
          assert.equal(seqCtrl.getSnapshot().phase, "resolved");
          assert.equal(
            seqCtrl.handleSpace(),
            true,
            `[Sequential ${benchId} #${k + 1} ${step.id}] Beat 2 failed`
          );
        }
      }
      assert.equal(seqCtrl.getSnapshot().stepIndex, 0);
      assert.equal(seqCtrl.getSnapshot().phase, "armed");
    }
  });

  it("4. asserts live Black Grail & Iron Sultanate rules and strict mixed-bench subfaction isolation", () => {
    // -------------------------------------------------------------------------
    // A. Black Grail (`black_grail_5d`): Infection Spreads, Disease Carrier,
    //    Broken Crown, Urn of Bitter Ashes, More Worm Than Man & Hack and Hew
    // -------------------------------------------------------------------------
    const bgBench = getProvingGroundBench("black_grail_5d")!;
    const bgBase = bgBench.buildState();

    // A1. Activation-first The Infection Spreads (1 -> 2) + Disease Carrier (<=1" Grail Hound -> 3)
    const infStep = bgBench.tourSteps.find(
      (s) => s.id === "bg_infection_spreads_disease_carrier"
    )!;
    const infState = prepareBenchStateForTourStep({
      bench: bgBench,
      step: infStep,
      currentState: bgBase,
      ruleset,
      canPreserveChain: false,
    });
    assert.equal(
      infState.units[infStep.actorId]?.markers.infection,
      3,
      "Activating 1-Infection [Y4] <=1\" of Grail Hound [GH] must trigger The Infection Spreads (+1) + Disease Carrier (+1) = 3 Infection"
    );

    // A2. Dirge Broken Crown places +1 Infection on adjacent [Y6] on [EX] activation
    const crownStep = bgBench.tourSteps.find(
      (s) => s.id === "dirge_executor_broken_crown"
    )!;
    const crownState = prepareBenchStateForTourStep({
      bench: bgBench,
      step: crownStep,
      currentState: bgBase,
      ruleset,
      canPreserveChain: false,
    });
    assert.equal(
      crownState.units[crownStep.focusTargetId!]?.markers.infection,
      1,
      "Executor [EX] Broken Crown must place +1 Infection on adjacent [Y6] at activation start"
    );

    // A3. Dirge Urn of Bitter Ashes (-1D Ranged <=3") applies to [BR] and does NOT leak to Base Grail [HB]
    const urnStep = bgBench.tourSteps.find((s) => s.id === "dirge_urn_bitter_ashes")!;
    const urnState = prepareBenchStateForTourStep({
      bench: bgBench,
      step: urnStep,
      currentState: bgBase,
      ruleset,
      canPreserveChain: false,
    });
    const urnAct = extractUnitCombatActions(urnState, ruleset, urnStep.actorId).find(
      (a) => a.sourceId === "eq_boltactionrifle"
    )!;
    const urnPrev = buildCombatPreviewContext({
      state: urnState,
      ruleset,
      attackerId: urnStep.actorId,
      action: urnAct,
      targetUnitId: urnStep.focusTargetId,
    })!;
    assert.ok(
      urnPrev.actionModifiers.some((m) => /Urn of Bitter Ashes/i.test(m.label) && m.value === -1),
      "Shooting [BR] within 3\" of Executor [EX] must suffer -1D Urn of Bitter Ashes"
    );

    // A4. Great Hunger Desiccated Husk `More Worm Than Man`: blocks non-Bloodbath opponent Infection spend
    const huskProf = bgBase.rosters.south.profiles.find((p) => p.code === "DH")!;
    const huskState = bgBase.units[huskProf.id]!;
    const nonBloodbathPool = getTargetInjuryMarkerPool(
      huskProf,
      huskState,
      ruleset.catalog,
      6,
      false
    );
    assert.equal(
      nonBloodbathPool.infection,
      3,
      "Desiccated Husk [DH] starts with 3 Infection Markers"
    );
    assert.equal(
      nonBloodbathPool.maxExtraDice,
      0,
      "More Worm Than Man must block non-Bloodbath opponent Infection spend (0 Blood -> 0 extra dice)"
    );

    // A5. Great Hunger Butcher Bayonet Hack & Hew (11+ Crit <=3") scoped to [BK1], NOT leaking onto Base Grail [LT]
    const bkProf = bgBase.rosters.south.profiles.find((p) => p.code === "BK1")!;
    const ltProf = bgBase.rosters.south.profiles.find((p) => p.code === "LT")!;
    assert.equal(getSideCritThreshold(bgBase, ruleset, "south", bkProf, true, true), 11);
    assert.equal(getSideCritThreshold(bgBase, ruleset, "south", ltProf, true, true), 12);

    // -------------------------------------------------------------------------
    // B. Iron Sultanate (`iron_sultanate_5e`): Marksmanship of the Iron Wall
    //    subfaction isolation, Additional Arm 2-weapon Shoot, Banner of Desert
    //    Wind 12" isolation & Thunderbolt of Alamut movement preview/exec parity
    // -------------------------------------------------------------------------
    const isBench = getProvingGroundBench("iron_sultanate_5e")!;
    const isBase = isBench.buildState();

    // B1. Marksmanship of the Iron Wall (+2D Elevated) applies ONLY to Defenders of the Iron Wall [IWJ],
    //     NEVER leaking onto Base Sultanate [AZ2] on its own +3.0" Watchtower!
    const az2Prof = isBase.rosters.south.profiles.find((p) => p.code === "AZ2")!;
    const iwjProf = isBase.rosters.south.profiles.find((p) => p.code === "IWJ")!;
    assert.equal(
      unitHasMarksmanshipOfIronWall(isBase, ruleset.catalog, az2Prof),
      false,
      "Base Sultanate [AZ2] must NOT receive Defenders of the Iron Wall Marksmanship"
    );
    assert.equal(
      unitHasMarksmanshipOfIronWall(isBase, ruleset.catalog, iwjProf),
      true,
      "Defenders of the Iron Wall [IWJ] must receive Marksmanship of the Iron Wall"
    );

    const baseElevStep = isBench.tourSteps.find(
      (s) => s.id === "is_base_elevated_control"
    )!;
    const baseElevState = prepareBenchStateForTourStep({
      bench: isBench,
      step: baseElevStep,
      currentState: isBase,
      ruleset,
      canPreserveChain: false,
    });
    const az2Act = extractUnitCombatActions(
      baseElevState,
      ruleset,
      baseElevStep.actorId
    ).find((a) => a.sourceId === "eq_jezzail")!;
    const az2Prev = buildCombatPreviewContext({
      state: baseElevState,
      ruleset,
      attackerId: baseElevStep.actorId,
      action: az2Act,
      targetUnitId: baseElevStep.focusTargetId,
    })!;
    assert.ok(
      az2Prev.actionModifiers.some(
        (m) => /Elevated/i.test(m.label) && !/Marksmanship/i.test(m.label) && m.value === 1
      ),
      "Base Sultanate [AZ2] on +3\" watchtower must get +1D Elevated only (not +2D Marksmanship)"
    );

    const iwStep = isBench.tourSteps.find(
      (s) => s.id === "iw_marksmanship_siege_jezzail"
    )!;
    const iwState = prepareBenchStateForTourStep({
      bench: isBench,
      step: iwStep,
      currentState: isBase,
      ruleset,
      canPreserveChain: false,
    });
    const iwjAct = extractUnitCombatActions(iwState, ruleset, iwStep.actorId).find(
      (a) => a.sourceId === "eq_siegejezzail"
    )!;
    const iwjPrev = buildCombatPreviewContext({
      state: iwState,
      ruleset,
      attackerId: iwStep.actorId,
      action: iwjAct,
      targetUnitId: iwStep.focusTargetId,
    })!;
    assert.ok(
      iwjPrev.actionModifiers.some(
        (m) => /Marksmanship of the Iron Wall/i.test(m.label) && m.value === 2
      ),
      "Iron Wall [IWJ] on +3\" bastion must receive +2D Elevated Marksmanship of the Iron Wall"
    );
    assert.ok(
      iwjPrev.actionModifiers.some(
        (m) => /Siege Jezzail Teams/i.test(m.label) && m.value === 1
      ),
      "Iron Wall [IWJ] within 1\" of [IWA] must receive +1D Siege Jezzail Teams"
    );

    // B2. House of Wisdom Homunculus [HM1] Additional Arm 2-weapon Shoot in a SINGLE Activation:
    //     fire Jezzail -> Jezzail locks, Pistol remains enabled!
    const hmShoot1Step = isBench.tourSteps.find(
      (s) => s.id === "how_homunculus_shoot_1"
    )!;
    const hmState = prepareBenchStateForTourStep({
      bench: isBench,
      step: hmShoot1Step,
      currentState: isBase,
      ruleset,
      canPreserveChain: false,
    });
    const hmJezzail = extractUnitCombatActions(hmState, ruleset, hmShoot1Step.actorId).find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_jezzail"
    )!;
    assert.equal(hmJezzail.enabled, true);
    const shot1 = executeCombatSubAttack({
      state: hmState,
      ruleset,
      attackerId: hmShoot1Step.actorId,
      action: hmJezzail,
      targetUnitId: hmShoot1Step.focusTargetId,
      subAttackIndex: 1,
      subAttackTotal: 1,
      manualActionDice: [4, 4],
    });
    assert.equal(shot1.legal, true);
    hmState.activeActivation!.shootUsed = true;
    hmState.activeActivation!.appliedTriggers.push(
      ...(shot1.appliedActivationTriggerKeys ?? [])
    );
    hmState.combatLog = [shot1.combatLogEntry, ...(hmState.combatLog ?? [])];
    const afterShot1Actions = extractUnitCombatActions(
      hmState,
      ruleset,
      hmShoot1Step.actorId
    );
    const jezzailAfter = afterShot1Actions.find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_jezzail"
    )!;
    const pistolAfter = afterShot1Actions.find(
      (a) => a.actionMode === "shoot" && a.sourceId === "eq_pistol"
    )!;
    assert.equal(
      jezzailAfter.enabled,
      false,
      "1st fired weapon (Jezzail) must lock after firing"
    );
    assert.equal(
      pistolAfter.enabled,
      true,
      "2nd distinct ranged weapon (Pistol) must remain enabled in same Activation via Additional Arm"
    );
    assert.equal(
      evaluateActivationEconomy(hmState, ruleset, hmShoot1Step.actorId)?.shootStatus.enabled,
      true
    );

    // B3. Defenders of the Iron Wall Banner of Desert Wind (12" -1" Move) hits [HT9] and does NOT leak to [HT13]
    const ht9Prof = isBase.rosters.north.profiles.find((p) => p.code === "HT9")!;
    const ht13Prof = isBase.rosters.north.profiles.find((p) => p.code === "HT13")!;
    assert.equal(
      computeStandardMoveAllowance(ht9Prof, false, false, ruleset.catalog, isBase, ruleset),
      5,
      "[HT9] within 12\" of standing Silahdar [SL] must have Move reduced from 6\" to 5\""
    );
    assert.equal(
      computeStandardMoveAllowance(ht13Prof, false, false, ruleset.catalog, isBase, ruleset),
      6,
      "Unrelated [HT13] >12\" from [SL] must retain full 6\" Move"
    );

    // B4. Assassins of Alamut `Thunderbolt of Alamut`: +2" Move (6" -> 8") preview & execution parity
    const maProf = isBase.rosters.south.profiles.find((p) => p.code === "MA")!;
    const maStart = isBase.units[maProf.id]!;
    const maMoveAllowance = computeStandardMoveAllowance(
      maProf,
      false,
      false,
      ruleset.catalog,
      isBase,
      ruleset
    );
    const maDashAllowance = computeDashMoveAllowance(
      maProf,
      ruleset,
      false,
      isBase.rosters.south.faction,
      false,
      isBase
    );
    const maParity = evaluateMovePreviewTerrainParity(
      isBase,
      ruleset,
      maProf.id,
      { x: maStart.x, y: maStart.y, z: maStart.z, rot: maStart.rot }
    );
    assert.equal(maMoveAllowance, 8, "Thunderbolt of Alamut must raise Move from 6\" to 8\"");
    assert.equal(maDashAllowance, 8, "Thunderbolt of Alamut must raise Dash allowance to 8\"");
    assert.equal(
      maParity?.dashAllowanceInches,
      8,
      "moveLosRules.ts preview parity must match 8\" Thunderbolt of Alamut allowance"
    );
    const startMa = applyMatchAction(
      isBase,
      { type: "start_activation", side: "south", unitId: maProf.id },
      ruleset
    );
    assert.equal(startMa.ok, true);
    const moveMa = applyMatchAction(
      startMa.state,
      {
        type: "move_unit",
        side: "south",
        unitId: maProf.id,
        mode: "move",
        x: maStart.x,
        y: maStart.y - 7.5,
      },
      ruleset
    );
    assert.equal(
      moveMa.ok,
      true,
      `Thunderbolt of Alamut Master Assassin must execute a 7.5" Move legally (>6" base, <=8" Thunderbolt): ${moveMa.reason ?? ""}`
    );
    assert.ok(
      Math.abs((moveMa.state.units[maProf.id]?.y ?? 0) - (maStart.y - 7.5)) < 0.05,
      "Thunderbolt of Alamut Master Assassin must land at full 7.5\" Move destination (not clamped at 6\")"
    );
  });
});
