import assert from "node:assert/strict";
import test from "node:test";
import {
  areBaseAndPolygonOverlapping2D,
  areBasesOverlapping2D,
  computeBaseSupportAtElevation,
  computeLoS25D,
  doesImpassableOrBarrierBlockAtZ,
  evaluateMovePath3D,
  getEffectiveSilhouetteHeight,
  isNonStandableBarrierPiece,
  isUnitNonBlocking,
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../src/engine/geometry";
import {
  getAwaitingSide,
  initializeScenarioMatch,
  isFootprintCleanAgainstSunkenTrenches,
  scoreTurnObjectivesAndAdvance,
} from "../src/engine/matchLoop";
import { shouldUseStagedGhostMovement } from "../src/engine/stagedMove";
import {
  createBlankMatchState,
  EngineStore,
  validateAndNormalizeMatchState,
} from "../src/engine/state";
import type { MatchState, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildProvingGroundMatchState,
  checkDivingChargeEligibility,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeMoveLoSSightlines,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  getEligibleSinDonors,
  getProvingGroundBench,
  instantiateStarterWarbandPreset,
  PROVING_GROUND_BENCHES,
  STARTER_WARBAND_PRESETS_V1_1,
  v1_0Ruleset,
  validateLeftHandPathDestination,
  validateUnitLoadout,
  validateWarbandRoster,
} from "../src/rulesets/v1_0";
import { computeDefaultMaxMatchPackets } from "../src/rulesets/v1_0/matchFuzzer";
import { canStartActivationForSide } from "../src/ui/activationBar";

function findProfileByCode(
  state: MatchState,
  side: "south" | "north",
  code: string
): UnitProfile {
  const found = state.rosters[side].profiles.find((p) => p.code === code);
  assert.ok(found, `Expected ${side} unit profile with code "${code}"`);
  return found;
}

test("Default blank boot remains 100% Blank Sandbox (0 units, 0 terrain, matchConfig == null)", () => {
  const blank = createBlankMatchState(v1_0Ruleset);
  assert.equal(Object.keys(blank.units).length, 0);
  assert.equal(blank.rosters.south.profiles.length, 0);
  assert.equal(blank.rosters.north.profiles.length, 0);
  assert.equal(blank.terrain.length, 0);
  assert.equal(blank.matchConfig ?? null, null);

  const store = new EngineStore(v1_0Ruleset);
  const storeState = store.getState();
  assert.equal(Object.keys(storeState.units).length, 0);
  assert.equal(storeState.terrain.length, 0);
  assert.equal(storeState.matchConfig ?? null, null);
});

test("Proving Grounds registry exposes sloth_6c in valid Turn 1 Activation 1 state with zero overlaps or trench rim straddles", () => {
  assert.ok(PROVING_GROUND_BENCHES.length >= 1);
  const bench = getProvingGroundBench("sloth_6c");
  assert.ok(bench, "Expected sloth_6c bench in registry");
  assert.equal(bench.id, "sloth_6c");
  assert.equal(bench.title, "Court of the Seven-Headed Serpent Range (6C)");
  assert.equal(bench.checklist.length, 10);

  const state = bench.buildState();
  const validated = validateAndNormalizeMatchState(state);
  assert.equal(validated.ok, true, "Bench state must pass MatchState schema validation");

  assert.equal(state.board.width, 56);
  assert.equal(state.board.height, 48);
  assert.equal(state.turn, 1);
  assert.equal(state.activeSide, "south");
  assert.equal(state.scenarioState?.phase, "activation");
  assert.equal(state.matchConfig?.scenarioId, CLAIM_NO_MANS_LAND_SCENARIO.id);
  assert.equal(state.matchConfig?.provingGround, true);
  assert.deepEqual(state.matchConfig?.controllers, {
    south: "human",
    north: "human",
  });

  // Initial [PROVING GROUND] combat log matches checklist
  assert.equal(state.combatLog?.length, bench.checklist.length);
  for (let i = 0; i < bench.checklist.length; i++) {
    assert.equal(state.combatLog?.[i].attackerLabel, "[PROVING GROUND]");
  }

  // All 37 units deployed (20 Court South + 17 Heretic North)
  const allProfiles = [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ];
  assert.equal(allProfiles.length, 37);
  for (const p of allProfiles) {
    assert.ok(state.units[p.id], `Unit ${p.code} (${p.name}) must be deployed`);
  }

  // 0 overlapping unit footprints
  for (let i = 0; i < allProfiles.length; i++) {
    const pA = allProfiles[i];
    const uA = state.units[pA.id]!;
    const hA = getEffectiveSilhouetteHeight(pA, uA, v1_0Ruleset.statusFlags);
    for (let j = i + 1; j < allProfiles.length; j++) {
      const pB = allProfiles[j];
      const uB = state.units[pB.id]!;
      const hB = getEffectiveSilhouetteHeight(pB, uB, v1_0Ruleset.statusFlags);
      const zOverlap = uA.z < uB.z + hB - 1e-4 && uB.z < uA.z + hA - 1e-4;
      if (!zOverlap) continue;
      const overlaps2D = areBasesOverlapping2D(
        { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
        { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
      );
      assert.equal(
        overlaps2D,
        false,
        `Units [${pA.code}] and [${pB.code}] must not overlap`
      );
    }
  }

  // 0 sunken-trench rim straddles & 0 impassable wall overlaps
  const impassableTag = v1_0Ruleset.movement.impassableTag || "impassable";
  for (const p of allProfiles) {
    const u = state.units[p.id]!;
    const fp = { center: { x: u.x, y: u.y }, rot: u.rot, base: p.base };
    assert.equal(
      isFootprintCleanAgainstSunkenTrenches(
        fp,
        u.z,
        state.terrain,
        v1_0Ruleset.movement.trenchTag
      ),
      true,
      `Unit [${p.code}] must not straddle a sunken trench rim`
    );

    const effH = getEffectiveSilhouetteHeight(p, u, v1_0Ruleset.statusFlags);
    for (const piece of state.terrain) {
      const isBlockingPiece =
        piece.tags.includes(impassableTag) || isNonStandableBarrierPiece(piece);
      if (
        isBlockingPiece &&
        doesImpassableOrBarrierBlockAtZ(piece, u.z, effH, impassableTag)
      ) {
        assert.equal(
          areBaseAndPolygonOverlapping2D(fp, piece.points),
          false,
          `Unit [${p.code}] must not overlap blocking terrain "${piece.label}"`
        );
      }
    }
  }
});

test("Station 1 (Backline Torture): Torturer Yoke has Torture Instrument under ★ Actions (not Fight) with Wretched #1 <= 1.0\" and out of North LoS", () => {
  const state = getProvingGroundBench("sloth_6c")!.buildState();
  const yoke = findProfileByCode(state, "south", "YF");
  const wr1 = findProfileByCode(state, "south", "WR1");
  const uYoke = state.units[yoke.id]!;
  const uWr1 = state.units[wr1.id]!;

  assert.equal(uYoke.markers.sin ?? 0, 0);

  const gap2D = measureBaseEdgeGap2D(
    { center: { x: uYoke.x, y: uYoke.y }, rot: uYoke.rot, base: yoke.base },
    { center: { x: uWr1.x, y: uWr1.y }, rot: uWr1.rot, base: wr1.base }
  ).gap2D;
  const gap3D = measureBaseEdgeGap3D(gap2D, uYoke.z, uWr1.z);
  assert.ok(gap3D > 0.2 && gap3D <= 1.0, `Expected Yoke-Wretched gap ~0.5" (got ${gap3D.toFixed(3)}")`);

  const allActions = extractUnitCombatActions(state, v1_0Ruleset, yoke.id, {
    ignoreActivationLocks: true,
  });
  const fightGroup = filterCombatActionsForMenuGroup(allActions, "fight");
  assert.equal(
    fightGroup.some((a) => a.actionMode === "torture"),
    false,
    "Torture Instrument must be folded into ★ Actions, not Fight"
  );
  const specialActions = extractUnitSpecialActions(state, v1_0Ruleset, yoke.id);
  const tortureAction = specialActions.find((a) => a.actionId === "torture");
  assert.ok(
    tortureAction && tortureAction.enabled,
    "Torturer Yoke Fiend must expose enabled Torture ACTION under ★ Actions"
  );

  // Confirm Yoke Fiend is shielded behind Station 1 L-Ruin wall (out of all North LoS)
  for (const np of state.rosters.north.profiles) {
    const nu = state.units[np.id]!;
    if (isUnitNonBlocking(nu, v1_0Ruleset.statusFlags)) continue;
    const los = computeLoS25D({
      observerProfile: np,
      observerState: nu,
      targetProfile: yoke,
      targetState: uYoke,
      terrain: state.terrain,
      statusFlags: v1_0Ruleset.statusFlags,
      infiniteHeightTags: v1_0Ruleset.los?.infiniteHeightTags,
    });
    assert.equal(
      los.status,
      "BLOCKED",
      `North unit [${np.code}] should not have LoS onto Station 1 Torturer Yoke behind L-Ruin wall`
    );
  }
});

test("Station 2 (Hunter Left-Hand Path Lane): 2 Sin, legal -2\" sunken trench & ruin wall destinations 10\"-24\" upfield, and rim rejection", () => {
  const state = getProvingGroundBench("sloth_6c")!.buildState();
  const hunter = findProfileByCode(state, "south", "HL");
  const uHunter = state.units[hunter.id]!;

  assert.equal(uHunter.markers.sin, 2);

  // 1. Legal -2.0" Sunken Trench floor destination (10"-24" upfield, >1" from enemies)
  const trenchDest = validateLeftHandPathDestination({
    state,
    ruleset: v1_0Ruleset,
    unitId: hunter.id,
    candidatePos: { x: 10.0, y: 21.5 },
  });
  assert.equal(trenchDest.valid, true, `Expected legal sunken trench floor: ${trenchDest.reason}`);
  assert.equal(trenchDest.destPos.z, -2.0);
  assert.ok(
    trenchDest.gap3DFromOrigin >= 10 && trenchDest.gap3DFromOrigin <= 24,
    `Expected trench destination 10"-24" upfield (got ${trenchDest.gap3DFromOrigin}")`
  );
  assert.ok(
    trenchDest.nearestEnemyGap3D !== null && trenchDest.nearestEnemyGap3D > 1.0,
    "Sunken trench destination must stay >1.0\" from all enemies"
  );

  // 2. Sunken trench rim straddle must be rejected
  const rimStraddle = validateLeftHandPathDestination({
    state,
    ruleset: v1_0Ruleset,
    unitId: hunter.id,
    candidatePos: { x: 10.0, y: 20.0 },
  });
  assert.equal(rimStraddle.valid, false, "Straddling the -2\" trench rim must be rejected");
  assert.match(rimStraddle.reason ?? "", /sunken trench rim/i);

  // 3. Legal upfield Ruin Wall contact destination within Bow of Lethe range & >1.0" from North Heretic Trooper
  const wallDest = validateLeftHandPathDestination({
    state,
    ruleset: v1_0Ruleset,
    unitId: hunter.id,
    candidatePos: { x: 10.0, y: 26.95 },
  });
  assert.equal(wallDest.valid, true, `Expected legal ruin wall contact: ${wallDest.reason}`);
  assert.ok(
    wallDest.gap3DFromOrigin >= 10 && wallDest.gap3DFromOrigin <= 24,
    `Expected ruin wall destination 10"-24" upfield (got ${wallDest.gap3DFromOrigin}")`
  );
  assert.ok(
    wallDest.nearestEnemyGap3D !== null && wallDest.nearestEnemyGap3D > 1.0,
    `Expected >1.0" clearance from North Trooper (got ${wallDest.nearestEnemyGap3D}")`
  );
});

test("Station 3 (+3.0\" Roof Diving Charge & Polygon Objective): Praetor at z=3.0 on compound Objective can stage >=3.0\" Diving Charge onto 2-Blood TOUGH target", () => {
  const state = getProvingGroundBench("sloth_6c")!.buildState();
  const praetor = findProfileByCode(state, "south", "PR");
  const priest = findProfileByCode(state, "north", "HP");
  const uPraetor = state.units[praetor.id]!;
  const uPriest = state.units[priest.id]!;

  assert.equal(uPraetor.z, 3.0);
  assert.equal(uPriest.z, 0);
  assert.equal(uPriest.markers.blood, 2);
  assert.ok(
    priest.keywords.some((k) => k.toUpperCase() === "TOUGH"),
    "Station 3 North target must carry the TOUGH keyword"
  );

  // Praetor stands stably on +3.0" mezzanine with 0% overhang
  const support = computeBaseSupportAtElevation(
    { x: uPraetor.x, y: uPraetor.y },
    uPraetor.rot,
    praetor.base,
    uPraetor.z,
    state.terrain,
    v1_0Ruleset.movement
  );
  assert.ok(
    support.overhangRatio <= 0.05,
    `Expected Praetor fully supported on +3.0" roof (overhang=${support.overhangRatio})`
  );

  // Compound Objective ruin produces polygon-true outlines
  const objectives = CLAIM_NO_MANS_LAND_SCENARIO.evaluateObjectives(
    state,
    v1_0Ruleset
  );
  const centerObj = objectives.find((o) => o.objectiveId === "obj_1");
  assert.ok(centerObj, "Expected obj_1 on Station 3 compound ruin");
  assert.ok(
    centerObj.footprintPolygons.length >= 1,
    "Compound Objective ruin must emit polygon-true dashed perimeter outlines"
  );

  // Stage a straight-North Charge down off the +3.0" ledge into <= 1.0" melee of the 2-Blood TOUGH target
  const blockers = [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ]
    .filter((p) => p.id !== praetor.id)
    .map((p) => {
      const u = state.units[p.id]!;
      return {
        id: p.id,
        side: p.side,
        center: { x: u.x, y: u.y },
        z: u.z,
        rot: u.rot,
        base: p.base,
        silhouetteHeight: getEffectiveSilhouetteHeight(
          p,
          u,
          v1_0Ruleset.statusFlags
        ),
      };
    });

  const chargeLandingTarget = { x: 18.9, y: 18.8 };
  const eval3D = evaluateMovePath3D({
    rawPoints: [{ x: uPraetor.x, y: uPraetor.y }, chargeLandingTarget],
    startZ: uPraetor.z,
    rot: uPraetor.rot,
    base: praetor.base,
    effHeight: getEffectiveSilhouetteHeight(
      praetor,
      uPraetor,
      v1_0Ruleset.statusFlags
    ),
    maxMove: praetor.move + 6,
    fly: praetor.fly,
    autoSnapZ: true,
    clampToMove: true,
    terrain: state.terrain,
    movementRules: v1_0Ruleset.movement,
    blockers,
    board: state.board,
    enemyEngagementBuffer: {
      moverSide: "south",
      exemptEnemyIds: [priest.id],
    },
  });

  assert.equal(eval3D.landingZ, 0, "Charge landing below ledge must snap to z=0.0\"");
  const dropInches = Number((uPraetor.z - eval3D.landingZ).toFixed(2));
  assert.ok(dropInches >= 3.0, `Expected >= 3.0" vertical drop (got ${dropInches}")`);

  const landGap2D = measureBaseEdgeGap2D(
    { center: eval3D.landingPos, rot: uPraetor.rot, base: praetor.base },
    { center: { x: uPriest.x, y: uPriest.y }, rot: uPriest.rot, base: priest.base }
  ).gap2D;
  const landGap3D = measureBaseEdgeGap3D(landGap2D, eval3D.landingZ, uPriest.z);
  assert.ok(
    landGap3D > 0 && landGap3D <= 1.0,
    `Expected Praetor charge to finish <= 1.0" melee of TOUGH target without overlap (gap3D=${landGap3D.toFixed(3)}")`
  );

  const diveElig = checkDivingChargeEligibility(state, v1_0Ruleset, praetor.id, {
    dropInches,
    fallLandingPos: eval3D.landingPos,
    fallLandingZ: eval3D.landingZ,
    chargerRot: uPraetor.rot,
    forceChargeContext: true,
  });
  assert.equal(diveElig.eligible, true, "Praetor must be Diving Charge eligible");
  assert.ok(
    diveElig.targetIdsWithinMelee.includes(priest.id),
    "Diving Charge eligibility must include the North TOUGH target within <= 1.0\""
  );
});

test("Station 4 (East Sightline & Sin Donor Lane): 0-Sin Witch Knight has >= 3 Sin donors totaling 8 Sin and Move LoS transitions around peek wall", () => {
  const state = getProvingGroundBench("sloth_6c")!.buildState();
  const hk = findProfileByCode(state, "south", "HK");
  const sr = findProfileByCode(state, "south", "SR");
  const yf2 = findProfileByCode(state, "south", "YF2");
  const hl = findProfileByCode(state, "south", "HL");
  const ch = findProfileByCode(state, "north", "CH");
  const dc = findProfileByCode(state, "north", "DC");

  const uHk = state.units[hk.id]!;
  assert.equal(uHk.markers.sin ?? 0, 0, "Witch Knight must personally start with 0 Sin");
  assert.equal(state.units[hl.id]!.markers.sin, 2);
  assert.equal(state.units[sr.id]!.markers.sin, 4);
  assert.equal(state.units[yf2.id]!.markers.sin, 2);

  // Eligible Sin donors for 0-Sin Witch Knight: >= 3 donors totaling 8 Sin
  const hkDonors = getEligibleSinDonors(state, v1_0Ruleset, "south", hk.id);
  assert.ok(hkDonors.length >= 3, `Expected >= 3 Sin donors (got ${hkDonors.length})`);
  const totalSin = hkDonors.reduce((acc, d) => acc + d.sinCount, 0);
  assert.equal(totalSin, 8, "South warband Sin pool must total 8 Sin (2 HL + 4 SR + 2 YF2)");

  // Sorcerer (Shroud of Balak + Burning Inferno) also sees full 8-Sin donor pool (supports double 3-Sin Burning Inferno)
  const srDonors = getEligibleSinDonors(state, v1_0Ruleset, "south", sr.id);
  const srTotalSin = srDonors.reduce((acc, d) => acc + d.sinCount, 0);
  assert.equal(srTotalSin, 8);
  const srSpellActions = filterCombatActionsForMenuGroup(
    extractUnitCombatActions(state, v1_0Ruleset, sr.id, {
      ignoreActivationLocks: true,
    }),
    "spell"
  );
  assert.ok(
    srSpellActions.some((a) => /burning inferno/i.test(a.label)),
    "Sorcerer must have Burning Inferno available"
  );

  // Move LoS transition: blocked behind peek wall at start, then acquires Cover Chorister & Death Commando when stepping out
  const startSightlines = computeMoveLoSSightlines({
    state,
    ruleset: v1_0Ruleset,
    unitId: hk.id,
    originPos: { x: uHk.x, y: uHk.y, z: uHk.z, rot: uHk.rot },
    originStage: "move",
  });
  assert.ok(startSightlines);
  assert.equal(
    startSightlines.targets.some((t) => t.targetUnitId === ch.id),
    false,
    "Witch Knight should start shielded from Chorister behind the partial peek wall"
  );

  const peekSightlines = computeMoveLoSSightlines({
    state,
    ruleset: v1_0Ruleset,
    unitId: hk.id,
    originPos: { x: 29.5, y: 13.5, z: 0, rot: 0 },
    originStage: "move",
  });
  assert.ok(peekSightlines);
  const chLine = peekSightlines.targets.find((t) => t.targetUnitId === ch.id);
  const dcLine = peekSightlines.targets.find((t) => t.targetUnitId === dc.id);
  assert.ok(chLine, "Peeking past the East wall must acquire Move LoS onto Chorister");
  assert.ok(dcLine, "Peeking past the East wall must acquire Move LoS onto Death Commando");
  assert.equal(
    chLine.coverEffect,
    "inverted",
    "Chorister standing behind the sandbag wall should trigger Ophidian Rifle Cover inversion"
  );
});

test("EngineStore replaceMatchState + clearTable round-trip preserves 1-step Undo and clean Blank Sandbox reset", () => {
  const store = new EngineStore(v1_0Ruleset);
  assert.equal(Object.keys(store.getState().units).length, 0);

  const bench = getProvingGroundBench("sloth_6c")!;
  const builtState = bench.buildState();
  const expectedUnits = Object.keys(builtState.units).length;
  assert.equal(expectedUnits, 37);
  const replaced = store.replaceMatchState(builtState);
  assert.equal(replaced, true);

  assert.equal(Object.keys(store.getState().units).length, expectedUnits);
  assert.equal(store.getState().matchConfig?.provingGround, true);
  assert.equal(store.getRefereeOverride(), false);
  assert.deepEqual(store.getState().matchConfig?.controllers, {
    south: "human",
    north: "human",
  });
  assert.equal(store.getUndoCount(), 1, "Loading a bench records 1 atomic Undo snapshot");

  // Clear table returns to 100% blank board (stripping matchConfig & scenarioState)
  store.clearTable();
  assert.equal(Object.keys(store.getState().units).length, 0);
  assert.equal(store.getState().terrain.length, 0);
  assert.equal(store.getState().matchConfig ?? null, null);
  assert.equal(store.getState().scenarioState ?? null, null);

  // Undo restores the Proving Ground cleanly
  assert.equal(store.canUndo(), true);
  store.undo();
  assert.equal(Object.keys(store.getState().units).length, expectedUnits);
  assert.equal(store.getState().scenarioState?.phase, "activation");
});

test("Proving Grounds free-order human activations: consecutive South activations, direct North dummy activation, and Turn-4+ persistence", () => {
  const bench = getProvingGroundBench("sloth_6c")!;
  const store = new EngineStore(v1_0Ruleset);
  store.replaceMatchState(bench.buildState());

  // 1. Verify boot defaults: provingGround === true, refereeOverride === false, human/human
  const boot = store.getState();
  assert.equal(boot.matchConfig?.provingGround, true);
  assert.equal(store.getRefereeOverride(), false);
  assert.deepEqual(boot.matchConfig?.controllers, {
    south: "human",
    north: "human",
  });

  const southYf = findProfileByCode(boot, "south", "YF");
  const southHl = findProfileByCode(boot, "south", "HL");
  const northHp = findProfileByCode(boot, "north", "HP");

  // 2. Two South units activate consecutively via EngineStore without North in between, keeping refereeOverride === false & staged ghosts active
  store.startUnitActivation({
    unitId: southYf.id,
    moveAllowanceInches: southYf.move,
    dashAllowanceInches: southYf.move,
  });
  assert.equal(store.getState().activeSide, "south");
  assert.equal(store.getState().activeActivation?.unitId, southYf.id);
  assert.equal(store.getState().activeActivation?.refereeOverride, false);
  assert.equal(
    shouldUseStagedGhostMovement({
      unitId: southYf.id,
      state: store.getState(),
      refereeOverride: store.getRefereeOverride(),
      forcedMoveActive: false,
    }),
    true
  );

  store.endUnitActivation({ unitId: southYf.id });
  assert.equal(store.getState().activeActivation ?? null, null);
  assert.equal(store.getState().activeSide, "south");
  assert.ok(store.getState().units[southYf.id]!.flags.includes("activated"));

  // Second consecutive South activation allowed without flipping to North
  assert.equal(
    canStartActivationForSide({
      hasMatchConfig: true,
      provingGround: true,
      phase: store.getState().scenarioState?.phase ?? null,
      activeSide: store.getState().activeSide ?? null,
      unitSide: "south",
    }).allowed,
    true
  );
  store.startUnitActivation({
    unitId: southHl.id,
    moveAllowanceInches: southHl.move,
    dashAllowanceInches: southHl.move,
  });
  assert.equal(store.getState().activeSide, "south");
  assert.equal(store.getState().activeActivation?.unitId, southHl.id);
  store.endUnitActivation({ unitId: southHl.id });
  assert.equal(store.getState().activeSide, "south");
  assert.ok(store.getState().units[southHl.id]!.flags.includes("activated"));

  // 3. Unactivated North dummy can Start Activation directly (syncing activeSide === "north" & getAwaitingSide === "north")
  assert.equal(
    canStartActivationForSide({
      hasMatchConfig: true,
      provingGround: true,
      phase: store.getState().scenarioState?.phase ?? null,
      activeSide: store.getState().activeSide ?? null,
      unitSide: "north",
    }).allowed,
    true
  );
  store.startUnitActivation({
    unitId: northHp.id,
    moveAllowanceInches: northHp.move,
    dashAllowanceInches: northHp.move,
  });
  assert.equal(store.getState().activeSide, "north");
  assert.equal(getAwaitingSide(store.getState(), v1_0Ruleset), "north");
  assert.equal(store.getState().activeActivation?.refereeOverride, false);
  assert.equal(
    shouldUseStagedGhostMovement({
      unitId: northHp.id,
      state: store.getState(),
      refereeOverride: store.getRefereeOverride(),
      forcedMoveActive: false,
    }),
    true
  );
  store.endUnitActivation({ unitId: northHp.id });
  assert.equal(store.getState().activeSide, "north");
  assert.ok(store.getState().units[northHp.id]!.flags.includes("activated"));

  // 4. Exhaust all remaining units via applyMatchAction: turnNumber must NOT auto-increment and phase stays "activation"
  let actionState = structuredClone(store.getState());
  for (const side of ["south", "north"] as const) {
    for (const p of actionState.rosters[side].profiles) {
      const u = actionState.units[p.id];
      if (!u || u.flags.includes("activated")) continue;
      const startRes = applyMatchAction(actionState, {
        type: "start_activation",
        side,
        unitId: p.id,
      });
      assert.equal(startRes.ok, true, `Expected free-order start for [${p.code}] (${side}): ${startRes.ok ? "" : startRes.reason}`);
      assert.equal(startRes.state.activeSide, side);
      assert.equal(getAwaitingSide(startRes.state, v1_0Ruleset), side);
      assert.equal(startRes.state.activeActivation?.refereeOverride, false);

      const endRes = applyMatchAction(startRes.state, {
        type: "end_activation",
        side,
        unitId: p.id,
      });
      assert.equal(endRes.ok, true);
      actionState = endRes.state;
      assert.equal(actionState.activeSide, side);
    }
  }

  assert.equal(actionState.turn, 1, "Exhausting all units on Proving Ground must not auto-advance turnNumber");
  assert.equal(actionState.scenarioState?.phase, "activation", "Exhausting all units on Proving Ground must keep phase === 'activation'");

  // 5. Manual End Turn on Turn 4 advances to Turn 5 with phase === "activation" (no game_over lock)
  // Test via EngineStore (Turn 1 -> 2 -> 3 -> 4 -> 5) AND via applyMatchAction("end_turn") + scoreTurnObjectivesAndAdvance
  store.replaceMatchState(actionState);
  store.advanceTurnAndClearActivated(); // T1 -> T2
  store.advanceTurnAndClearActivated(); // T2 -> T3
  store.advanceTurnAndClearActivated(); // T3 -> T4
  assert.equal(store.getState().turn, 4);
  assert.equal(store.getState().scenarioState?.phase, "activation");

  store.advanceTurnAndClearActivated(); // T4 -> T5
  assert.equal(store.getState().turn, 5);
  assert.equal(store.getState().scenarioState?.phase, "activation");
  assert.equal(store.getState().scenarioState?.winner ?? null, null);
  for (const u of Object.values(store.getState().units)) {
    assert.equal(u.flags.includes("activated"), false);
    assert.equal(u.flags.includes("deferred"), false);
  }

  // Also verify pure applyMatchAction("end_turn") on Turn 4 -> Turn 5
  const t4ActionState = structuredClone(actionState);
  t4ActionState.turn = 4;
  const endTurnRes = applyMatchAction(t4ActionState, {
    type: "end_turn",
    side: "south",
  });
  assert.equal(endTurnRes.ok, true);
  assert.equal(endTurnRes.state.turn, 5);
  assert.equal(endTurnRes.state.scenarioState?.phase, "activation");
  assert.equal(endTurnRes.state.scenarioState?.winner ?? null, null);
  for (const u of Object.values(endTurnRes.state.units)) {
    assert.equal(u.flags.includes("activated"), false);
    assert.equal(u.flags.includes("deferred"), false);
  }

  // And verify scoreTurnObjectivesAndAdvance does not game_over when provingGround === true
  const moraleCheckState = structuredClone(t4ActionState);
  moraleCheckState.scenarioState!.phase = "morale";
  moraleCheckState.scenarioState!.moralePhase = {
    turn: 4,
    orderFirstSide: "south",
    orderDecided: true,
    checkedSides: { south: true, north: true },
    passedSides: { south: true, north: true },
    turnScored: false,
  };
  const scoreRes = scoreTurnObjectivesAndAdvance(
    moraleCheckState,
    v1_0Ruleset,
    CLAIM_NO_MANS_LAND_SCENARIO
  );
  assert.equal(scoreRes.ok, true);
  if (scoreRes.ok) {
    assert.equal(scoreRes.gameEnded, false);
  }
  assert.equal(moraleCheckState.turn, 5);
  assert.equal(moraleCheckState.scenarioState?.phase, "activation");
});

test("Standard match zero-regression guard: non-provingGround keeps side alternation, morale flip, and Turn-4 game_over", () => {
  const benchState = getProvingGroundBench("sloth_6c")!.buildState();
  const stdState = structuredClone(benchState);
  stdState.matchConfig!.provingGround = false;

  const southYf = findProfileByCode(stdState, "south", "YF");
  const southHl = findProfileByCode(stdState, "south", "HL");
  const northHp = findProfileByCode(stdState, "north", "HP");

  // Starting North when activeSide is south must be blocked in standard match
  assert.equal(
    canStartActivationForSide({
      hasMatchConfig: true,
      provingGround: false,
      phase: "activation",
      activeSide: "south",
      unitSide: "north",
    }).allowed,
    false
  );
  const wrongSideStart = applyMatchAction(stdState, {
    type: "start_activation",
    side: "north",
    unitId: northHp.id,
  });
  assert.equal(wrongSideStart.ok, false);

  // South activation -> End activation MUST flip activeSide to "north"
  const s1 = applyMatchAction(stdState, {
    type: "start_activation",
    side: "south",
    unitId: southYf.id,
  });
  assert.equal(s1.ok, true);
  const e1 = applyMatchAction(s1.state, {
    type: "end_activation",
    side: "south",
    unitId: southYf.id,
  });
  assert.equal(e1.ok, true);
  assert.equal(e1.state.activeSide, "north");
  assert.equal(getAwaitingSide(e1.state, v1_0Ruleset), "north");

  // Consecutive South activation while North has unactivated units must fail
  const s2Bad = applyMatchAction(e1.state, {
    type: "start_activation",
    side: "south",
    unitId: southHl.id,
  });
  assert.equal(s2Bad.ok, false);

  // Turn 4 scoreTurnObjectivesAndAdvance MUST transition to game_over
  const t4Morale = structuredClone(stdState);
  t4Morale.turn = 4;
  t4Morale.scenarioState!.phase = "morale";
  t4Morale.scenarioState!.moralePhase = {
    turn: 4,
    orderFirstSide: "south",
    orderDecided: true,
    checkedSides: { south: true, north: true },
    passedSides: { south: true, north: true },
    turnScored: false,
  };
  const endScore = scoreTurnObjectivesAndAdvance(
    t4Morale,
    v1_0Ruleset,
    CLAIM_NO_MANS_LAND_SCENARIO
  );
  assert.equal(endScore.ok, true);
  if (endScore.ok) {
    assert.equal(endScore.gameEnded, true);
  }
  assert.equal(t4Morale.scenarioState?.phase, "game_over");
});

test("Pass C-2: all 4 v1.1 800D / 6G starter presets pass validateWarbandRoster + per-unit validateUnitLoadout with 0 errors", () => {
  assert.equal(STARTER_WARBAND_PRESETS_V1_1.length, 4);

  for (const preset of STARTER_WARBAND_PRESETS_V1_1) {
    const built = instantiateStarterWarbandPreset(
      v1_0Ruleset,
      preset.id,
      "south",
      { deterministicIds: true }
    );
    assert.ok(
      built.totalDucats <= 800,
      `${preset.id} exceeds 800D (${built.totalDucats}D)`
    );
    assert.ok(
      built.totalGlory <= 6,
      `${preset.id} exceeds 6G (${built.totalGlory}G)`
    );
    assert.equal(built.totalDucats, 800, `${preset.id} expected exact 800D`);
    assert.equal(built.totalGlory, 6, `${preset.id} expected exact 6G`);

    const rosterReport = validateWarbandRoster({
      ruleset: v1_0Ruleset,
      factionId: built.faction,
      profiles: built.profiles,
      maxDucats: 800,
      maxGlory: 6,
      maxFieldStrength: 12,
    });
    assert.equal(
      rosterReport.valid,
      true,
      `${preset.id} roster validation errors: ${[
        ...rosterReport.rosterViolations,
        ...rosterReport.unitReports.flatMap((u) =>
          u.violations.map((v) => `[${u.code}] ${v}`)
        ),
      ].join(" | ")}`
    );
    assert.equal(rosterReport.rosterViolations.length, 0);

    for (const profile of built.profiles) {
      const unitReport = validateUnitLoadout({
        state: null,
        catalog: v1_0Ruleset.catalog,
        factionId: built.faction,
        profile,
        sandboxOverride: false,
      });
      assert.equal(
        unitReport.valid,
        true,
        `${preset.id} [${profile.code}] ${profile.name} loadout errors: ${unitReport.violations.join(" | ")}`
      );
      assert.equal(unitReport.violations.length, 0);
    }

    const eliteCount = built.profiles.filter((p) =>
      p.keywords.includes("ELITE")
    ).length;
    assert.ok(
      eliteCount <= 6,
      `${preset.id} exceeds 6 ELITE cap (has ${eliteCount})`
    );
  }

  // Sloth 8-model roster specifics
  const sloth = instantiateStarterWarbandPreset(
    v1_0Ruleset,
    "court_sloth_800",
    "south",
    { deterministicIds: true }
  );
  assert.equal(sloth.profiles.length, 8, "court_sloth_800 must field 8 units");
  assert.equal(
    sloth.profiles.filter((p) => p.keywords.includes("DEMONIC")).length,
    6
  );
  assert.equal(
    sloth.profiles.filter((p) => p.modelId === "md_wretched").length,
    2
  );
  assert.ok(
    sloth.profiles
      .filter((p) => p.modelId === "md_wretched")
      .every(
        (w) =>
          w.ducats === 21 &&
          !(w.loadout?.equipment ?? []).some((e) => e.id === "eq_shovel")
      ),
    "Sloth Wretched must be 21D Knife/Dagger with zero Shovel filler"
  );

  // New Antioch LT normalized TOUGH + FIRETEAM pair
  const na = instantiateStarterWarbandPreset(
    v1_0Ruleset,
    "new_antioch_800",
    "south",
    { deterministicIds: true }
  );
  assert.equal(na.profiles.length, 9);
  const lt = na.profiles.find((p) => p.code === "LT")!;
  assert.ok(
    lt.keywords.includes("TOUGH"),
    "New Antioch Lieutenant must carry clean TOUGH keyword"
  );
  assert.equal(
    na.profiles.filter((p) => p.keywords.includes("FIRETEAM")).length,
    4
  );

  // Heretic Legion INFILTRATOR Death Commando
  const hl = instantiateStarterWarbandPreset(
    v1_0Ruleset,
    "heretic_legion_800",
    "south",
    { deterministicIds: true }
  );
  assert.equal(hl.profiles.length, 8);
  assert.ok(
    hl.profiles.some(
      (p) =>
        p.modelId === "md_hereticdeathcommando" &&
        p.keywords.includes("INFILTRATOR")
    )
  );

  // Roster validator negative guards: DEMONIC <= Wretched & ELITE > 6
  const badRatioSloth = structuredClone(sloth.profiles);
  const wretchedTemplate = badRatioSloth.find(
    (p) => p.modelId === "md_wretched"
  )!;
  for (let i = 0; i < 4; i++) {
    badRatioSloth.push({
      ...structuredClone(wretchedTemplate),
      id: `extra_wr_${i}`,
      code: `W${i + 3}`,
    });
  }
  const badRatioReport = validateWarbandRoster({
    ruleset: v1_0Ruleset,
    factionId: sloth.faction,
    profiles: badRatioSloth,
    maxDucats: 2000,
    maxGlory: 20,
    maxFieldStrength: 20,
  });
  assert.equal(badRatioReport.valid, false);
  assert.ok(
    badRatioReport.rosterViolations.some((v) => /outnumbered by DEMONIC/i.test(v)),
    "Court roster validator must reject Wretched >= DEMONIC"
  );

  const tooManyElites = Array.from({ length: 7 }, (_, i) => ({
    ...structuredClone(hl.profiles[0]),
    id: `elite_${i}`,
    code: `E${i + 1}`,
  }));
  const eliteCapReport = validateWarbandRoster({
    ruleset: v1_0Ruleset,
    factionId: hl.faction,
    profiles: tooManyElites,
    maxDucats: 5000,
    maxGlory: 50,
    maxFieldStrength: 20,
  });
  assert.equal(eliteCapReport.valid, false);
  assert.ok(
    eliteCapReport.rosterViolations.some((v) => /Maximum Elites limit of 6/i.test(v)),
    "Warband validator must reject > 6 ELITE models"
  );

  // Packet cap scaling for 16-unit (8v8) Sloth match
  assert.equal(computeDefaultMaxMatchPackets(16), 720);
  assert.ok(computeDefaultMaxMatchPackets(16) > 600);
});

test("Pass C-2: provingGrounds.ts enforces validateUnitLoadout + faction Armoury on every bench unit unless allowIllegalTestRig: true is set", () => {
  // 1. sloth_6c passes strictly with allowIllegalTestRig unset (false) on all 37 units
  const slothState = getProvingGroundBench("sloth_6c")!.buildState();
  const allProfiles = [
    ...slothState.rosters.south.profiles,
    ...slothState.rosters.north.profiles,
  ];
  assert.equal(allProfiles.length, 37);
  for (const p of allProfiles) {
    assert.notEqual(
      p.sandboxLoadoutOverride,
      true,
      `sloth_6c unit [${p.code}] must not require allowIllegalTestRig`
    );
  }

  const baseSouthPlacements = {
    PR: { x: 4, y: 4 },
    SR: { x: 8, y: 4 },
    HK: { x: 12, y: 4 },
    HL: { x: 16, y: 4 },
    YF: { x: 20, y: 4 },
    YF2: { x: 24, y: 4 },
    WR1: { x: 28, y: 4 },
    WR2: { x: 32, y: 4 },
  };
  const baseNorthPlacements = {
    HP: { x: 4, y: 32 },
    DC: { x: 8, y: 32 },
    CH: { x: 12, y: 32 },
    AHI: { x: 16, y: 32 },
    HT1: { x: 20, y: 32 },
    HT2: { x: 24, y: 32 },
    HT3: { x: 28, y: 32 },
    HT4: { x: 32, y: 32 },
  };

  // 2. Illegal Sloth HEAVY -> CUMBERSOME off-hand melee weapon on Praetor is rejected by default
  assert.throws(
    () =>
      buildProvingGroundMatchState({
        benchId: "test_illegal_cumbersome",
        seed: 9001,
        southPresetId: "court_sloth_800",
        northPresetId: "heretic_legion_800",
        southPlacements: {
          ...baseSouthPlacements,
          PR: { x: 4, y: 4, extraEquipmentIds: ["eq_trenchknife"] },
        },
        northPlacements: baseNorthPlacements,
        terrain: [],
        scenarioMarkers: [],
        checklist: ["Illegal cumbersome rig check"],
      }),
    /rejected illegal loadout.*\[PR\].*allowIllegalTestRig: true/i
  );

  // 3. Illegal Armoury / cross-faction item (Cruel Helmet on Hunter) is rejected by default
  assert.throws(
    () =>
      buildProvingGroundMatchState({
        benchId: "test_illegal_armoury",
        seed: 9002,
        southPresetId: "court_sloth_800",
        northPresetId: "heretic_legion_800",
        southPlacements: {
          ...baseSouthPlacements,
          HL: { x: 16, y: 4, extraEquipmentIds: ["eq_cruelhelmet"] },
        },
        northPlacements: baseNorthPlacements,
        terrain: [],
        scenarioMarkers: [],
        checklist: ["Illegal Armoury rig check"],
      }),
    /rejected illegal loadout.*\[HL\].*Armoury/i
  );

  // 4. Illegal stipulation (Shroud of Balak on Hell Knight) is rejected by default
  assert.throws(
    () =>
      buildProvingGroundMatchState({
        benchId: "test_illegal_stipulation",
        seed: 9003,
        southPresetId: "court_sloth_800",
        northPresetId: "heretic_legion_800",
        southPlacements: {
          ...baseSouthPlacements,
          HK: { x: 12, y: 4, extraEquipmentIds: ["eq_shroudofbalak"] },
        },
        northPlacements: baseNorthPlacements,
        terrain: [],
        scenarioMarkers: [],
        checklist: ["Illegal stipulation rig check"],
      }),
    /rejected illegal loadout.*\[HK\].*Shroud of Balak/i
  );

  // 5. Explicit allowIllegalTestRig: true opt-out permits the intentional test rig and marks sandboxLoadoutOverride
  const optedOut = buildProvingGroundMatchState({
    benchId: "test_allowed_illegal_rig",
    seed: 9004,
    southPresetId: "court_sloth_800",
    northPresetId: "heretic_legion_800",
    southPlacements: {
      ...baseSouthPlacements,
      PR: {
        x: 4,
        y: 4,
        extraEquipmentIds: ["eq_trenchknife"],
        allowIllegalTestRig: true,
      },
    },
    northPlacements: baseNorthPlacements,
    terrain: [],
    scenarioMarkers: [],
    checklist: ["Opt-out illegal rig check"],
  });
  const prOptOut = findProfileByCode(optedOut, "south", "PR");
  assert.equal(prOptOut.sandboxLoadoutOverride, true);
  assert.ok(
    prOptOut.loadout?.equipment.some((e) => e.id === "eq_trenchknife"),
    "Opt-out test rig must retain the requested extra equipment"
  );
});
