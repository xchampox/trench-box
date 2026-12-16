import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStagedMoveGhost } from "../src/engine/stagedMove";
import { EngineStore } from "../src/engine/state";
import { getProvingGroundBench, v1_0Ruleset } from "../src/rulesets/v1_0";
import { computeActivationBarActionGuard } from "../src/ui/activationBar";
import {
  applyManualLeftSidebarTab,
  createInitialLeftSidebarModeState,
  extractStagedGhostOriginFromStore,
  resolveLeftSidebarMode,
  resolveLiveSightlinePair,
} from "../src/ui/leftTacticalDock";

describe("Left Tactical Dock — Auto-Switching Mode, Live 2.5D Sightline Resolution & Deployment Guard", () => {
  it("1. auto-switches Left Sidebar between Spawner (blank sandbox) and Tactical HUD (terrain_review / dz_rolloff / deployment / activation) while respecting manual override until phase transition", () => {
    // Blank Sandbox boot invariant: matchConfig == null -> spawner, tabs hidden
    const init = createInitialLeftSidebarModeState();
    const blankRes = resolveLeftSidebarMode({
      hasMatchConfig: false,
      phase: null,
      prevState: init,
    });
    assert.equal(blankRes.nextState.activeMode, "spawner");
    assert.equal(blankRes.showTabs, false);
    assert.equal(blankRes.shouldAutoExpand, false);

    // Entering terrain_review -> auto-switches to Tactical HUD so TERRAIN REVIEW & Lock CTA are immediately visible
    const terRes = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "terrain_review",
      prevState: blankRes.nextState,
    });
    assert.equal(terRes.nextState.activeMode, "tactical");
    assert.equal(terRes.showTabs, true);
    assert.equal(terRes.shouldAutoExpand, true);

    // Manual override to Spawner during terrain_review is respected within the same phase
    const manualSpawnerInReview = applyManualLeftSidebarTab(
      terRes.nextState,
      "spawner"
    );
    const sameReviewTick = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "terrain_review",
      prevState: manualSpawnerInReview,
    });
    assert.equal(sameReviewTick.nextState.activeMode, "spawner");
    assert.equal(sameReviewTick.nextState.manualOverride, "spawner");
    assert.equal(sameReviewTick.shouldAutoExpand, false);

    // Transitioning into deployment_rolloff -> clears override and auto-switches back to Tactical HUD
    const roRes = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "deployment_rolloff",
      prevState: sameReviewTick.nextState,
    });
    assert.equal(roRes.nextState.activeMode, "tactical");
    assert.equal(roRes.nextState.manualOverride, null);
    assert.equal(roRes.showTabs, true);
    assert.equal(roRes.shouldAutoExpand, true);

    // Transitioning into deployment -> stays on Tactical HUD and auto-expands on phase entry
    const depRes = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "deployment",
      prevState: roRes.nextState,
    });
    assert.equal(depRes.nextState.activeMode, "tactical");
    assert.equal(depRes.showTabs, true);
    assert.equal(depRes.shouldAutoExpand, true);

    // Manual override to Spawner during deployment is respected on subsequent store ticks in the same phase
    const manualSpawner = applyManualLeftSidebarTab(depRes.nextState, "spawner");
    const samePhaseTick = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "deployment",
      prevState: manualSpawner,
    });
    assert.equal(samePhaseTick.nextState.activeMode, "spawner");
    assert.equal(samePhaseTick.nextState.manualOverride, "spawner");
    assert.equal(samePhaseTick.shouldAutoExpand, false);

    // Phase transition into activation clears manual override and auto-switches back to Tactical HUD
    const actRes = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "activation",
      prevState: samePhaseTick.nextState,
    });
    assert.equal(actRes.nextState.activeMode, "tactical");
    assert.equal(actRes.nextState.manualOverride, null);
    assert.equal(actRes.showTabs, true);
    assert.equal(actRes.shouldAutoExpand, true);

    // Manual override to Spawner during activation stays respected until Clear Table or phase change
    const manualInAct = applyManualLeftSidebarTab(actRes.nextState, "spawner");
    const stillAct = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "activation",
      prevState: manualInAct,
    });
    assert.equal(stillAct.nextState.activeMode, "spawner");
    assert.equal(stillAct.shouldAutoExpand, false);

    // Clear Table (matchConfig == null) resets back to Spawner and hides tabs
    const clearedRes = resolveLeftSidebarMode({
      hasMatchConfig: false,
      phase: null,
      prevState: stillAct.nextState,
    });
    assert.equal(clearedRes.nextState.activeMode, "spawner");
    assert.equal(clearedRes.nextState.manualOverride, null);
    assert.equal(clearedRes.showTabs, false);

    // Loading a ?bench= Proving Ground directly from blank sandbox into activation auto-expands Tactical HUD
    const benchRes = resolveLeftSidebarMode({
      hasMatchConfig: true,
      phase: "activation",
      prevState: clearedRes.nextState,
    });
    assert.equal(benchRes.nextState.activeMode, "tactical");
    assert.equal(benchRes.showTabs, true);
    assert.equal(benchRes.shouldAutoExpand, true);
  });

  it("2. resolves 2.5D Sightline pairs with Move LoS ghost handoff (moveStop <= maxMove -> scoutStop > maxMove) and pins CombatPanel targets across null canvas hover", () => {
    const store = new EngineStore(v1_0Ruleset);
    const bench = getProvingGroundBench("sloth_6c");
    assert.ok(bench, "Expected sloth_6c proving ground bench");
    store.replaceMatchState(bench.buildState());

    const state = store.getState();
    const southUnit = state.rosters.south.profiles[0];
    const northUnit = state.rosters.north.profiles[0];
    assert.ok(southUnit && northUnit);

    // Idle state: no hovered enemy and no locked combat target -> null (idle elevation grid)
    const idlePair = resolveLiveSightlinePair({
      state,
      ruleset: v1_0Ruleset,
      selectedUnitId: southUnit.id,
      hoveredUnitId: null,
      combatTargeting: null,
      stagedGhost: null,
    });
    assert.equal(idlePair, null);

    // Standard selection hovering enemy -> UNIT ORIGIN
    const unitHoverPair = resolveLiveSightlinePair({
      state,
      ruleset: v1_0Ruleset,
      selectedUnitId: southUnit.id,
      hoveredUnitId: northUnit.id,
      combatTargeting: null,
      stagedGhost: null,
    });
    assert.ok(unitHoverPair);
    assert.equal(unitHoverPair.observerId, southUnit.id);
    assert.equal(unitHoverPair.targetUnitId, northUnit.id);
    assert.equal(unitHoverPair.originKind, "unit");
    assert.equal(unitHoverPair.originStage, "unit");
    assert.equal(unitHoverPair.isPinnedCombatTarget, false);

    // Start activation on southUnit and stage a Move ghost within maxMove (<= 6") -> GHOST ORIGIN (moveStop)
    store.startUnitActivation({
      unitId: southUnit.id,
      moveAllowanceInches: 6,
      dashAllowanceInches: 6,
    });
    const southStart = store.getState().units[southUnit.id]!;
    const stagedShort = createStagedMoveGhost({
      store,
      unitId: southUnit.id,
      desiredPos: { x: southStart.x, y: southStart.y + 3.0 },
    });
    assert.ok(stagedShort);
    const ghostShort = extractStagedGhostOriginFromStore(store, stagedShort);
    assert.ok(ghostShort);
    assert.ok(ghostShort.effectiveMoveDist <= ghostShort.maxMove + 1e-4);

    const moveStopPair = resolveLiveSightlinePair({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      selectedUnitId: southUnit.id,
      hoveredUnitId: northUnit.id,
      combatTargeting: null,
      stagedGhost: ghostShort,
    });
    assert.ok(moveStopPair);
    assert.equal(moveStopPair.originKind, "ghost");
    assert.equal(moveStopPair.originStage, "move");
    assert.deepEqual(moveStopPair.observerPose, ghostShort.moveStop);

    // Stage a Move ghost beyond maxMove (> 6") -> hands off cleanly to GHOST ORIGIN (scoutStop)
    const stagedLong = createStagedMoveGhost({
      store,
      unitId: southUnit.id,
      desiredPos: { x: southStart.x, y: southStart.y + 9.5 },
    });
    assert.ok(stagedLong);
    const ghostLong = extractStagedGhostOriginFromStore(store, stagedLong);
    assert.ok(ghostLong);
    assert.ok(ghostLong.effectiveMoveDist > ghostLong.maxMove + 1e-4);

    const scoutStopPair = resolveLiveSightlinePair({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      selectedUnitId: southUnit.id,
      hoveredUnitId: northUnit.id,
      combatTargeting: null,
      stagedGhost: ghostLong,
    });
    assert.ok(scoutStopPair);
    assert.equal(scoutStopPair.originKind, "ghost");
    assert.equal(scoutStopPair.originStage, "scout");
    assert.deepEqual(scoutStopPair.observerPose, ghostLong.scoutStop);

    // Locked CombatPanel target takes strict priority even when hoveredUnitId is null (mouse moved onto Left Dock)
    const pinnedPair = resolveLiveSightlinePair({
      state: store.getState(),
      ruleset: v1_0Ruleset,
      selectedUnitId: southUnit.id,
      hoveredUnitId: null,
      combatTargeting: {
        attackerId: southUnit.id,
        actionMode: "shoot",
        actionKey: "primary",
        menuGroup: "shoot",
        isOffHand: false,
        groundTargetMode: false,
        lockedTargetUnitId: northUnit.id,
        lockedTargetPoint: null,
      },
      stagedGhost: ghostLong,
    });
    assert.ok(pinnedPair);
    assert.equal(pinnedPair.observerId, southUnit.id);
    assert.equal(pinnedPair.targetUnitId, northUnit.id);
    assert.equal(pinnedPair.isPinnedCombatTarget, true);
    assert.equal(pinnedPair.originKind, "unit");
  });

  it("3. suppresses ActivationBar Attack and Start Activation during deployment unless Referee Override is enabled", () => {
    // Match deployment phase with Override OFF -> suppressed + muted Left HUD hint
    const deployGuarded = computeActivationBarActionGuard({
      hasMatchConfig: true,
      phase: "deployment",
      refereeOverride: false,
    });
    assert.equal(deployGuarded.suppressCombatAndActivation, true);
    assert.equal(
      deployGuarded.statusHint,
      "Deployment Phase — pick a unit chip in the Left HUD to deploy"
    );

    // Match deployment phase with Override ON -> re-enabled
    const deployOverride = computeActivationBarActionGuard({
      hasMatchConfig: true,
      phase: "deployment",
      refereeOverride: true,
    });
    assert.equal(deployOverride.suppressCombatAndActivation, false);
    assert.equal(deployOverride.statusHint, null);

    // Match activation phase -> enabled
    const activationAllowed = computeActivationBarActionGuard({
      hasMatchConfig: true,
      phase: "activation",
      refereeOverride: false,
    });
    assert.equal(activationAllowed.suppressCombatAndActivation, false);

    // Blank Sandbox (matchConfig == null) -> always enabled
    const sandboxAllowed = computeActivationBarActionGuard({
      hasMatchConfig: false,
      phase: null,
      refereeOverride: false,
    });
    assert.equal(sandboxAllowed.suppressCombatAndActivation, false);
  });
});
