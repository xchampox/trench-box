import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computeSightlineMidpointPillPlacement,
} from "../src/engine/canvas/drawOverlays";
import {
  computeDownBadgePlacement,
  type UnitScreenFootprintInfo,
} from "../src/engine/canvas/drawUnits";
import {
  computeActionOdds,
  computeInjuryOdds,
  formatOddsPercent,
} from "../src/engine/diceOdds";
import { EngineStore } from "../src/engine/state";
import type { CombatLogEntry, RollLogEntry } from "../src/engine/types";
import {
  applyMatchAction,
  getProvingGroundBench,
  getSpecialActionDisplayName,
  v1_0Ruleset,
  type SinDonorCandidate,
} from "../src/rulesets/v1_0";
import { computeDashPromptOdds } from "../src/ui/activationBar";
import { computeStuntPromptOdds } from "../src/ui/assistToast";
import {
  BenchTourController,
  classifyBenchTourResolvedOutcome,
  type BenchTourDriver,
} from "../src/ui/benchTourBar";
import {
  formatCompactActionRollSummary,
  formatCompactInjuryRollSummary,
  getToastDurationMs,
} from "../src/ui/rightSidebar";
import {
  adjustSinDonorWithAutoBump,
  reconcileSinDonorQueue,
  renderSinDonorChipsHtml,
  seedFrontlineSinQueue,
  topUpDeltaSinQueue,
} from "../src/ui/sinDonorChips";

function createMinimalTourDriver(
  store: EngineStore,
  onExecuteCombat?: () => boolean
): BenchTourDriver {
  return {
    armCombatStep: () => true,
    executeCombatStep: () => (onExecuteCombat ? onExecuteCombat() : true),
    closeCombatPanel: () => {},
    armLeftHandPath: () => true,
    executeLeftHandPath: () => true,
    confirmStagedMove: () => true,
    hasOpenStuntPrompt: () => false,
    hasPendingUnresolvedStuntPrompt: () => false,
    confirmStuntPrompt: () => true,
    dismissStuntPrompt: () => {},
    focusCamera: () => {},
    openInspectorTab: () => {},
  };
}

describe("Milestone M5G.2b — BenchTourBar Polish, FIFO Sin Swap, Canvas Non-Occlusion, Toasts/Logs & Live Odds", () => {
  it("1. sinDonorChips FIFO queue: 1-Sin 1-click swap, 3-Sin auto-fill eviction before manual FIFO, and '-' removes most recent match", () => {
    const donors: SinDonorCandidate[] = [
      {
        unitId: "u_pr",
        code: "PR",
        name: "Praetor",
        sinCount: 3,
        isSelf: false,
        nearestEnemyDist: 4.0,
      },
      {
        unitId: "u_sr",
        code: "SR",
        name: "Sorcerer",
        sinCount: 4,
        isSelf: true,
        nearestEnemyDist: 8.5,
      },
      {
        unitId: "u_yf2",
        code: "YF2",
        name: "Yoke Fiend",
        sinCount: 2,
        isSelf: false,
        nearestEnemyDist: 12.0,
      },
    ];

    // A) 1-Sin fixed spell: seed frontline PR=1, then 1-click swap via '+' and via unselected chip click
    const seed1 = seedFrontlineSinQueue(donors, 1);
    assert.deepEqual(seed1.allocation, { u_pr: 1, u_sr: 0, u_yf2: 0 });
    assert.deepEqual(seed1.donorOrder, ["u_pr"]);
    assert.equal(seed1.autoFilledCount, 1);

    // '+' disabled on sole holder PR, enabled on SR and YF2
    const html1 = renderSinDonorChipsHtml({
      groupKey: "fifo-1",
      donors,
      cost: 1,
      allocation: seed1.allocation,
      donorOrder: seed1.donorOrder,
      autoFilledCount: seed1.autoFilledCount,
      label: "Black Heart",
    });
    assert.ok(
      html1.includes('data-sin-nudge-uid="u_pr" data-sin-nudge-dir="1" disabled'),
      "Sole allocated donor '+' should be disabled at 1/1"
    );
    assert.ok(
      html1.includes('data-sin-nudge-uid="u_sr" data-sin-nudge-dir="1"  title='),
      "Other eligible donor '+' should be enabled for 1-click FIFO swap"
    );

    // 1-click swap PR -> SR via '+'
    const swapToSr = adjustSinDonorWithAutoBump(
      donors,
      1,
      seed1.allocation,
      "u_sr",
      1,
      { donorOrder: seed1.donorOrder, autoFilledCount: seed1.autoFilledCount }
    );
    assert.equal(swapToSr.swapped, true);
    assert.equal(swapToSr.bumped, false);
    assert.deepEqual(swapToSr.allocation, { u_pr: 0, u_sr: 1, u_yf2: 0 });
    assert.deepEqual(swapToSr.donorOrder, ["u_sr"]);
    assert.equal(swapToSr.autoFilledCount, 0);

    // 1-click swap SR -> YF2 via clicking unselected chip (delta=undefined)
    const swapToYf2 = adjustSinDonorWithAutoBump(
      donors,
      1,
      swapToSr.allocation,
      "u_yf2",
      undefined,
      {
        donorOrder: swapToSr.donorOrder,
        autoFilledCount: swapToSr.autoFilledCount,
      }
    );
    assert.equal(swapToYf2.swapped, true);
    assert.deepEqual(swapToYf2.allocation, { u_pr: 0, u_sr: 0, u_yf2: 1 });
    assert.deepEqual(swapToYf2.donorOrder, ["u_yf2"]);

    // B) 3-Sin sequential auto-steal: auto-filled pips evicted first, then oldest manual pip (FIFO)
    const seed3 = seedFrontlineSinQueue(donors, 3);
    assert.deepEqual(seed3.donorOrder, ["u_pr", "u_pr", "u_pr"]);
    assert.equal(seed3.autoFilledCount, 3);

    // Click '+' on SR -> evicts 1st auto-filled PR
    const s1 = adjustSinDonorWithAutoBump(donors, 3, seed3.allocation, "u_sr", 1, {
      donorOrder: seed3.donorOrder,
      autoFilledCount: seed3.autoFilledCount,
    });
    assert.deepEqual(s1.donorOrder, ["u_pr", "u_pr", "u_sr"]);
    assert.equal(s1.autoFilledCount, 2);
    assert.deepEqual(s1.allocation, { u_pr: 2, u_sr: 1, u_yf2: 0 });

    // Click '+' on YF2 -> evicts 2nd auto-filled PR
    const s2 = adjustSinDonorWithAutoBump(donors, 3, s1.allocation, "u_yf2", 1, {
      donorOrder: s1.donorOrder,
      autoFilledCount: s1.autoFilledCount,
    });
    assert.deepEqual(s2.donorOrder, ["u_pr", "u_sr", "u_yf2"]);
    assert.equal(s2.autoFilledCount, 1);

    // Click '+' on SR again -> evicts 3rd (last) auto-filled PR, NOT manual YF2!
    const s3 = adjustSinDonorWithAutoBump(donors, 3, s2.allocation, "u_sr", 1, {
      donorOrder: s2.donorOrder,
      autoFilledCount: s2.autoFilledCount,
    });
    assert.deepEqual(s3.donorOrder, ["u_sr", "u_yf2", "u_sr"]);
    assert.equal(s3.autoFilledCount, 0);
    assert.deepEqual(s3.allocation, { u_pr: 0, u_sr: 2, u_yf2: 1 });

    // Click '+' on PR -> evicts oldest manual pip !== PR, which is index 0 ("u_sr")
    const s4 = adjustSinDonorWithAutoBump(donors, 3, s3.allocation, "u_pr", 1, {
      donorOrder: s3.donorOrder,
      autoFilledCount: s3.autoFilledCount,
    });
    assert.deepEqual(s4.donorOrder, ["u_yf2", "u_sr", "u_pr"]);
    assert.deepEqual(s4.allocation, { u_pr: 1, u_sr: 1, u_yf2: 1 });

    // C) Clicking '-' removes most recent matching entry without auto-reassignment
    const s5 = adjustSinDonorWithAutoBump(donors, 3, s3.allocation, "u_sr", -1, {
      donorOrder: s3.donorOrder,
      autoFilledCount: s3.autoFilledCount,
    });
    assert.deepEqual(s5.donorOrder, ["u_sr", "u_yf2"]);
    assert.deepEqual(s5.allocation, { u_pr: 0, u_sr: 1, u_yf2: 1 });

    // D) Tier raise topUpDeltaSinQueue inserts auto-filled pips AHEAD of manual pips; tier drop reconciles cleanly
    const raised = topUpDeltaSinQueue(
      donors,
      swapToSr.allocation,
      2,
      3,
      swapToSr.donorOrder,
      swapToSr.autoFilledCount
    );
    assert.deepEqual(raised.donorOrder, ["u_pr", "u_pr", "u_sr"]);
    assert.equal(raised.autoFilledCount, 2);
    const trimmed = reconcileSinDonorQueue(
      donors,
      1,
      raised.allocation,
      raised.donorOrder,
      raised.autoFilledCount
    );
    assert.deepEqual(trimmed.donorOrder, ["u_sr"]);
    assert.deepEqual(trimmed.allocation, { u_pr: 0, u_sr: 1, u_yf2: 0 });
  });

  it("2. BenchTourController backward wrap (0 -> N-1), outcome-aware Beat-2 status (success vs fail vs risky_fail), and multi-line CSS wrap", () => {
    const store = new EngineStore(v1_0Ruleset);
    const bench = getProvingGroundBench("trench_pilgrims_5g")!;
    assert.ok(bench && bench.tourSteps.length > 1);

    let mode: "success" | "fail" | "risky_fail" = "success";
    const driver = createMinimalTourDriver(store, () => {
      const st = store.getState();
      const step = bench.tourSteps[0];
      if (mode === "fail") {
        const failRoll: RollLogEntry = {
          id: "roll_test_normal_fail",
          timestamp: Date.now(),
          turn: st.turn,
          mode: "action",
          actorLabel: "[WP] Laying on of Hands",
          diceMod: 0,
          armourMod: 0,
          flatMod: 0,
          allDice: [
            { value: 3, kept: true },
            { value: 2, kept: true },
          ],
          keptSum: 5,
          total: 5,
          outcome: "FAIL",
          outcomeLabel: "Failure",
        };
        store.recordRoll(failRoll);
      } else if (mode === "risky_fail") {
        const riskyRoll: RollLogEntry = {
          id: "roll_test_risky_fail",
          timestamp: Date.now(),
          turn: st.turn,
          mode: "action",
          actorLabel: "[WP] Treat",
          diceMod: 0,
          armourMod: 0,
          flatMod: 0,
          allDice: [
            { value: 2, kept: true },
            { value: 2, kept: true },
          ],
          keptSum: 4,
          total: 4,
          outcome: "FAIL",
          outcomeLabel: "Failure",
        };
        store.recordRoll(riskyRoll);
        store.applyMatchStateMutation(
          (draft) => {
            draft.activeActivation = null;
            if (!draft.units[step.actorId].flags.includes("activated")) {
              draft.units[step.actorId].flags.push("activated");
            }
          },
          { commit: false }
        );
      }
      return true;
    });

    const ctrl = new BenchTourController(store, driver);
    assert.equal(ctrl.startBench("trench_pilgrims_5g", { stepIndex: 0 }), true);
    assert.equal(ctrl.getSnapshot().stepIndex, 0);

    // Backward wrap from Step 0 -> Step N-1
    assert.equal(ctrl.prev(), true);
    assert.equal(ctrl.getSnapshot().stepIndex, bench.tourSteps.length - 1);

    // Backward again -> N-2
    assert.equal(ctrl.prev(), true);
    assert.equal(ctrl.getSnapshot().stepIndex, bench.tourSteps.length - 2);

    // Return to Step 0 and test Beat-2 outcomes:
    assert.equal(ctrl.arm(0, { forceCleanReset: true }), true);
    mode = "fail";
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(ctrl.getSnapshot().phase, "resolved");
    assert.equal(ctrl.getSnapshot().resolvedOutcome, "fail");

    assert.equal(ctrl.retry(), true);
    assert.equal(ctrl.getSnapshot().resolvedOutcome, null);
    mode = "risky_fail";
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(ctrl.getSnapshot().phase, "resolved");
    assert.equal(ctrl.getSnapshot().resolvedOutcome, "risky_fail");

    assert.equal(ctrl.retry(), true);
    mode = "success";
    assert.equal(ctrl.handleSpace(), true);
    assert.equal(ctrl.getSnapshot().phase, "resolved");
    assert.equal(ctrl.getSnapshot().resolvedOutcome, "success");

    // Verify CombatLog FAIL classification directly
    const failCombat: CombatLogEntry = {
      id: "cbt_miss_1",
      timestamp: Date.now(),
      turn: 1,
      kind: "shoot",
      attackerId: bench.tourSteps[0].actorId,
      attackerLabel: "[WP] War Prophet",
      weaponOrSpellLabel: "Rifle",
      targetLabel: "[N1] Dummy",
      actionOutcome: "FAIL",
      targets: [],
      activationEndedReason: null,
    };
    const stWithCombat = structuredClone(store.getState());
    stWithCombat.combatLog = [failCombat];
    assert.equal(
      classifyBenchTourResolvedOutcome({
        step: bench.tourSteps[0],
        state: stWithCombat,
        prevRollTopId: stWithCombat.rollLog[0]?.id ?? null,
        prevCombatTopId: null,
      }),
      "fail"
    );

    // Verify CSS no longer truncates .btour-copy or .btour-expect with ellipsis/nowrap
    const styleEntryPath = path.resolve(process.cwd(), "src/style.css");
    const css = fs
      .readFileSync(styleEntryPath, "utf8")
      .replace(/@import\s+"([^"]+)";/g, (_m, rel: string) =>
        fs.readFileSync(path.resolve(path.dirname(styleEntryPath), rel), "utf8")
      );
    const copyMatch = css.match(/\.btour-copy\s*\{([^}]*)\}/);
    assert.ok(copyMatch, "Expected .btour-copy rule in src/style.css");
    assert.equal(
      /white-space:\s*nowrap/i.test(copyMatch[1]),
      false,
      ".btour-copy must not use white-space: nowrap"
    );
    assert.equal(
      /text-overflow:\s*ellipsis/i.test(copyMatch[1]),
      false,
      ".btour-copy must not truncate with text-overflow: ellipsis"
    );
  });

  it("3. Canvas non-occlusion: Down unit tucks ↓ DOWN pill clear of southern neighbor's 12-o'clock counters, and melee sightline midpoint pill offsets clear of engaged discs", () => {
    // A) Neighbor-aware ↓ DOWN pill placement
    const ht3: UnitScreenFootprintInfo = {
      unitId: "u_ht3",
      x: 200,
      y: 200,
      rxPx: 18,
      ryPx: 18,
      hasMarkers: false,
      isOoA: false,
    };
    const farNeighbor: UnitScreenFootprintInfo = {
      unitId: "u_far",
      x: 420,
      y: 200,
      rxPx: 18,
      ryPx: 18,
      hasMarkers: true,
      isOoA: false,
    };
    const openPlacement = computeDownBadgePlacement(ht3, [ht3, farNeighbor], 48);
    assert.equal(openPlacement.tucked, false);
    assert.ok(openPlacement.dy >= ht3.ryPx + 5);

    // Southern neighbor AS1 directly below HT3 with 12-o'clock markers
    const as1: UnitScreenFootprintInfo = {
      unitId: "u_as1",
      x: 200,
      y: 242,
      rxPx: 18,
      ryPx: 18,
      hasMarkers: true,
      isOoA: false,
    };
    const tuckedPlacement = computeDownBadgePlacement(ht3, [ht3, as1], 48);
    assert.equal(tuckedPlacement.tucked, true);
    assert.ok(
      tuckedPlacement.dy < openPlacement.dy,
      "Tucked ↓ DOWN pill must shift upward inside the Down unit's own disc"
    );
    assert.ok(
      tuckedPlacement.codeOffsetY < 0,
      "Unit short-code should shift slightly upward when ↓ DOWN is tucked"
    );
    assert.ok(
      ht3.y + tuckedPlacement.dy + tuckedPlacement.height * 0.5 <= ht3.y + ht3.ryPx + 1,
      "Tucked ↓ DOWN badge must stay inside the lower half of HT3's own disc"
    );

    // B) Sightline midpoint pill collision nudge at melee range
    const obstacles = [
      { x: 300, y: 260, rxPx: 18, ryPx: 18, hasMarkers: true },
      { x: 342, y: 260, rxPx: 18, ryPx: 18, hasMarkers: true },
    ];
    const pillW = 160;
    const pillH = 22;
    const meleePlaced = computeSightlineMidpointPillPlacement({
      p1: { x: 318, y: 260 },
      p2: { x: 324, y: 260 },
      pillWidth: pillW,
      pillHeight: pillH,
      obstacles,
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    assert.equal(meleePlaced.displaced, true);
    assert.equal(meleePlaced.needsLeader, true);
    // Verify placed pill rect does NOT overlap either unit disc or its 12-o'clock counter arc
    for (const o of obstacles) {
      const oMinX = o.x - o.rxPx - 8;
      const oMaxX = o.x + o.rxPx + 8;
      const oMinY = o.y - o.ryPx - 24;
      const oMaxY = o.y + o.ryPx + 6;
      const pMinX = meleePlaced.x - pillW * 0.5;
      const pMaxX = meleePlaced.x + pillW * 0.5;
      const pMinY = meleePlaced.y - pillH * 0.5;
      const pMaxY = meleePlaced.y + pillH * 0.5;
      const overlaps =
        pMaxX > oMinX && pMinX < oMaxX && pMaxY > oMinY && pMinY < oMaxY;
      assert.equal(
        overlaps,
        false,
        `Melee midpoint pill at (${meleePlaced.x}, ${meleePlaced.y}) must not overlap unit/counters at (${o.x}, ${o.y})`
      );
    }

    // Long open sightline with zero obstacles near midpoint stays undisplaced
    const openLine = computeSightlineMidpointPillPlacement({
      p1: { x: 100, y: 300 },
      p2: { x: 600, y: 300 },
      pillWidth: pillW,
      pillHeight: pillH,
      obstacles: [
        { x: 82, y: 300, rxPx: 18, ryPx: 18, hasMarkers: true },
        { x: 618, y: 300, rxPx: 18, ryPx: 18, hasMarkers: true },
      ],
      viewportWidth: 1000,
      viewportHeight: 700,
    });
    assert.equal(openLine.displaced, false);
    assert.equal(openLine.needsLeader, false);
  });

  it("4. Clean human action labels (zero snake_case), Orange vs Red toast dwell times, compact dice breakdowns & Stunt/Dash diceOdds parity", () => {
    // A) Human-readable display names (zero raw snake_case)
    assert.equal(getSpecialActionDisplayName("laying_on_of_hands"), "Laying on of Hands");
    assert.equal(getSpecialActionDisplayName("gift_of_the_sacrament"), "Gift of the Sacrament");
    assert.equal(getSpecialActionDisplayName("day_of_his_wrath"), "Day of His Wrath");
    assert.equal(getSpecialActionDisplayName("treat"), "Treat");

    // B) Live Laying on of Hands forced miss -> human label, activation continues, combatLog + rollLog populated
    const pilgrimBench = getProvingGroundBench("trench_pilgrims_5g")!;
    let st = pilgrimBench.buildState();
    const wp = st.rosters.south.profiles.find((p) => p.code === "WP")!;
    assert.ok(wp);
    st.units[wp.id].markers.blood = 2;
    const startRes = applyMatchAction(
      st,
      { type: "start_activation", side: "south", unitId: wp.id },
      v1_0Ruleset
    );
    assert.equal(startRes.ok, true);
    if (!startRes.ok) return;
    st = startRes.state;

    const missLay = applyMatchAction(
      st,
      {
        type: "unit_special_action",
        side: "south",
        unitId: wp.id,
        actionId: "laying_on_of_hands",
        targetUnitId: wp.id,
        manualActionDice: [3, 2],
      },
      v1_0Ruleset
    );
    assert.equal(missLay.ok, true);
    if (!missLay.ok) return;
    assert.equal(
      missLay.summary.includes("laying_on_of_hands"),
      false,
      `Toast summary must never leak snake_case: ${missLay.summary}`
    );
    assert.ok(missLay.summary.includes("Laying on of Hands"));
    assert.ok(
      missLay.summary.includes("2D6 [3, 2] → 5"),
      `Expected rolled XD6 breakdown in miss summary, got: ${missLay.summary}`
    );
    assert.ok(missLay.summary.includes("Activation continues"));
    assert.equal(missLay.state.activeActivation?.unitId, wp.id);
    assert.equal(
      missLay.state.rollLog[0]?.actorLabel.includes("laying_on_of_hands"),
      false
    );
    assert.ok(
      missLay.state.rollLog[0]?.actorLabel.includes("Laying on of Hands")
    );
    assert.equal(missLay.state.combatLog?.[0]?.actionOutcome, "FAIL");
    assert.equal(missLay.state.combatLog?.[0]?.actionTotal, 5);

    // C) Toast dwell times (M6H.4b: 10s resolution/warn/error linger vs 3.4s brief UI toggle)
    assert.equal(getToastDurationMs("warn"), 10_000);
    assert.equal(getToastDurationMs("error"), 10_000);
    assert.equal(getToastDurationMs("success"), 3400);
    assert.equal(getToastDurationMs("info"), 3400);

    // D) Compact dice breakdown formatting
    assert.equal(
      formatCompactActionRollSummary({
        outcome: "SUCCESS",
        total: 9,
        allDice: [
          { value: 5, kept: true },
          { value: 4, kept: true },
          { value: 2, kept: false },
        ],
        diceMod: 1,
      }),
      "Hit 9 [5,4,2] (+1D)"
    );
    assert.equal(
      formatCompactActionRollSummary({
        outcome: "FAIL",
        total: 5,
        allDice: [
          { value: 3, kept: true },
          { value: 2, kept: true },
        ],
        diceMod: 0,
      }),
      "Miss 5 [3,2] (0D)"
    );
    assert.equal(
      formatCompactActionRollSummary({
        outcome: "CRITICAL",
        total: 12,
        allDice: [
          { value: 6, kept: true },
          { value: 6, kept: true },
          { value: 3, kept: false },
        ],
        diceMod: 1,
      }),
      "Crit 12 [6,6,3] (+1D)"
    );
    assert.equal(
      formatCompactInjuryRollSummary({
        total: 5,
        allDice: [
          { value: 4, kept: true },
          { value: 3, kept: true },
          { value: 1, kept: false },
        ],
        diceMod: -1,
        flatMod: -2,
      }),
      "Inj 5 [4,3,1] (-1D, -2 Arm)"
    );

    // E) Stunt Modal & Dash live diceOdds parity
    const plus1Action = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: 1,
      isRisky: true,
    });
    const stuntPlus1 = computeStuntPromptOdds({
      rulesetDice: v1_0Ruleset.dice,
      isInjuryOnly: false,
      diceMod: 1,
    });
    assert.equal(stuntPlus1.kind, "action");
    assert.equal(stuntPlus1.passProb, plus1Action.hitProb);
    assert.equal(stuntPlus1.critProb, plus1Action.critProb);
    assert.equal(
      stuntPlus1.badgeText,
      `🎲 +1D • Pass ${formatOddsPercent(plus1Action.hitProb)} • Crit ${formatOddsPercent(plus1Action.critProb)}`
    );

    const flyStunt = computeStuntPromptOdds({
      rulesetDice: v1_0Ruleset.dice,
      isInjuryOnly: true,
      isNormalFlyLand: true,
      diceMod: 0,
    });
    assert.equal(flyStunt.kind, "auto");
    assert.ok(flyStunt.badgeText.includes("Auto-Pass (FLYING)"));

    const fallInjOdds = computeInjuryOdds({
      rulesetDice: v1_0Ruleset.dice,
      keepCount: 2,
      injuryDiceMod: 1,
      netFlatMod: -2,
    });
    const jumpDownStunt = computeStuntPromptOdds({
      rulesetDice: v1_0Ruleset.dice,
      isInjuryOnly: true,
      diceMod: 1,
      injuryNetFlatMod: -2,
      dropInches: 3.0,
    });
    assert.equal(jumpDownStunt.kind, "injury");
    assert.equal(jumpDownStunt.downProb, fallInjOdds.downProb);
    assert.equal(jumpDownStunt.outOfActionProb, fallInjOdds.outOfActionProb);

    // Dash odds parity: Pilgrim Zealous (+1D) vs Blessing spend (+1D -> +2D)
    const pilgrimState = pilgrimBench.buildState();
    const pilgrimUnit = pilgrimState.rosters.south.profiles.find((p) =>
      p.keywords.some((k) => k.toUpperCase() === "PILGRIM")
    );
    assert.ok(pilgrimUnit, "Expected a PILGRIM unit on pilgrims_5g bench");
    const baseDashOdds = computeDashPromptOdds(
      pilgrimState,
      v1_0Ruleset,
      pilgrimUnit.id
    );
    const expectedBase = computeActionOdds({
      rulesetDice: v1_0Ruleset.dice,
      diceMod: baseDashOdds.diceMod,
      isRisky: true,
    });
    assert.equal(baseDashOdds.passProb, expectedBase.hitProb);
    assert.equal(baseDashOdds.passPct, formatOddsPercent(expectedBase.hitProb));

    pilgrimState.units[pilgrimUnit.id].markers.blessing = 1;
    const boostedDashOdds = computeDashPromptOdds(
      pilgrimState,
      v1_0Ruleset,
      pilgrimUnit.id,
      { blessingSpent: 1 }
    );
    assert.equal(boostedDashOdds.diceMod, baseDashOdds.diceMod + 1);
    assert.ok(boostedDashOdds.passProb > baseDashOdds.passProb);

    // F) Guardrail: zero faction names or v1.1 rule IDs in edited src/engine/canvas/*
    for (const rel of [
      "src/engine/canvas/canvasTheme.ts",
      "src/engine/canvas/drawUnits.ts",
      "src/engine/canvas/drawOverlays.ts",
      "src/engine/canvas/overlays/drawThreatOverlays.ts",
      "src/engine/canvas/overlays/drawScenarioOverlays.ts",
      "src/engine/canvas/overlays/drawDragAndSightlineOverlays.ts",
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      assert.equal(
        /\b(fc_|md_|up_goetic|laying_on_of_hands|trench_pilgrim|heretic_legion|new_antioch)\b/i.test(
          content
        ),
        false,
        `${rel} must remain 100% rules-agnostic`
      );
    }
  });
});
