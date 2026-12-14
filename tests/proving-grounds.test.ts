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
import { isFootprintCleanAgainstSunkenTrenches } from "../src/engine/matchLoop";
import {
  createBlankMatchState,
  EngineStore,
  validateAndNormalizeMatchState,
} from "../src/engine/state";
import type { MatchState, UnitProfile } from "../src/engine/types";
import {
  checkDivingChargeEligibility,
  CLAIM_NO_MANS_LAND_SCENARIO,
  computeMoveLoSSightlines,
  extractUnitCombatActions,
  filterCombatActionsForMenuGroup,
  getEligibleSinDonors,
  getProvingGroundBench,
  PROVING_GROUND_BENCHES,
  v1_0Ruleset,
  validateLeftHandPathDestination,
} from "../src/rulesets/v1_0";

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
  assert.equal(bench.title, "Sloth & 6C Firing Range");
  assert.equal(bench.checklist.length, 5);

  const state = bench.buildState();
  const validated = validateAndNormalizeMatchState(state);
  assert.equal(validated.ok, true, "Bench state must pass MatchState schema validation");

  assert.equal(state.board.width, 36);
  assert.equal(state.board.height, 36);
  assert.equal(state.turn, 1);
  assert.equal(state.activeSide, "south");
  assert.equal(state.scenarioState?.phase, "activation");
  assert.equal(state.matchConfig?.scenarioId, CLAIM_NO_MANS_LAND_SCENARIO.id);
  assert.equal(state.matchConfig?.controllers?.south, "human");
  assert.equal(state.matchConfig?.controllers?.north, "ai");

  // Initial 5-line [PROVING GROUND] combat log matches checklist
  assert.equal(state.combatLog?.length, 5);
  for (let i = 0; i < bench.checklist.length; i++) {
    assert.equal(state.combatLog?.[i].attackerLabel, "[PROVING GROUND]");
  }

  // All 16 units deployed (8 Sloth + 8 Heretic Legion)
  const allProfiles = [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ];
  assert.equal(allProfiles.length, 16);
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

test("Station 1 (Backline Torture): Torturer Yoke has Torture Instrument under Fight with Wretched #1 <= 1.0\" and out of North LoS", () => {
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
  const tortureAction = fightGroup.find(
    (a) => a.actionMode === "torture" && /torture instrument/i.test(a.label)
  );
  assert.ok(
    tortureAction,
    "Torturer Yoke Fiend must expose Torture Instrument under the Fight menu group"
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
  const replaced = store.replaceMatchState(bench.buildState());
  assert.equal(replaced, true);
  store.setSideController("south", "human");
  store.setSideController("north", "ai");

  assert.equal(Object.keys(store.getState().units).length, 16);
  assert.equal(store.getState().matchConfig?.controllers?.south, "human");
  assert.equal(store.getState().matchConfig?.controllers?.north, "ai");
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
  assert.equal(Object.keys(store.getState().units).length, 16);
  assert.equal(store.getState().scenarioState?.phase, "activation");
});
