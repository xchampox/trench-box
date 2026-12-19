import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  measureBaseEdgeGap2D,
  measureBaseEdgeGap3D,
} from "../src/engine/geometry";
import { createBlankMatchState } from "../src/engine/state";
import type {
  MatchState,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildStarterCatalogUnitLoadout,
  buildUnitSpatialOverlaySpec,
  canAutoStageRetreatForEngagedUnit,
  classifyEngagedMoveDestination,
  clearBrokenStealthFlagsOnDraft,
  computeMoveLoSSightlines,
  evaluateActivationEconomy,
  executeCombatSubAttack,
  extractUnitCombatActions,
  FADED_STEALTH_FLAG,
  getProvingGroundBench,
  HIDDEN_STEALTH_FLAG,
  isUnitCurrentlyHiddenOrFaded,
  resolveCatalogModel,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { resolveStagedMoveActionWord } from "../src/ui/activationBar";

const ruleset = v1_0Ruleset;

function makeProfile(opts: {
  id: string;
  code: string;
  side: "south" | "north";
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
}): UnitProfile {
  const m = resolveCatalogModel(ruleset.catalog, opts.modelId);
  assert.ok(m, `Model ${opts.modelId} must exist in catalog`);
  const loadout = buildStarterCatalogUnitLoadout(
    ruleset.catalog,
    m,
    opts.factionId
  );
  for (const eqId of opts.equipmentIds ?? []) {
    const eq = ruleset.catalog.equipment[eqId];
    assert.ok(eq, `Equipment ${eqId} must exist in catalog`);
    if (!loadout.equipment.some((e) => e.id.toLowerCase() === eq.id.toLowerCase())) {
      loadout.equipment.push({ id: eq.id, name: eq.name, count: 1 });
    }
  }
  for (const upId of opts.upgradeIds ?? []) {
    const up =
      ruleset.catalog.upgrades[upId] ??
      ruleset.catalog.abilities[upId] ??
      { id: upId, name: upId };
    if (!loadout.upgrades.some((u) => u.id.toLowerCase() === up.id.toLowerCase())) {
      loadout.upgrades.push({ id: up.id, name: up.name });
    }
  }
  return {
    id: opts.id,
    code: opts.code,
    name: m.name,
    unitType: m.name,
    unitTypeLabel: m.name,
    modelId: m.id,
    side: opts.side,
    base: structuredClone(m.base),
    silhouetteHeight: m.silhouetteHeight ?? 1.5,
    move: m.movement ?? m.defaultMove ?? 6,
    fly: Boolean(m.fly),
    rangedDice: m.rangedDice ?? 0,
    meleeDice: m.meleeDice ?? 0,
    armour: m.armour ?? 0,
    factionId: opts.factionId,
    keywords: [...(m.keywords ?? [])],
    loadout,
  };
}

function makeSandbox(
  southFaction: string,
  northFaction: string,
  southUnits: { prof: UnitProfile; x: number; y: number; z?: number; rot?: number; flags?: string[] }[],
  northUnits: { prof: UnitProfile; x: number; y: number; z?: number; rot?: number; flags?: string[] }[],
  terrain: TerrainPiece[] = []
): MatchState {
  const st = createBlankMatchState(ruleset, { width: 36, height: 36 });
  st.rosters.south.faction = southFaction;
  st.rosters.north.faction = northFaction;
  for (const s of southUnits) {
    st.rosters.south.profiles.push(s.prof);
    st.units[s.prof.id] = {
      x: s.x,
      y: s.y,
      z: s.z ?? 0,
      rot: s.rot ?? 0,
      markers: {},
      flags: [...(s.flags ?? [])],
    };
  }
  for (const n of northUnits) {
    st.rosters.north.profiles.push(n.prof);
    st.units[n.prof.id] = {
      x: n.x,
      y: n.y,
      z: n.z ?? 0,
      rot: n.rot ?? 180,
      markers: {},
      flags: [...(n.flags ?? [])],
    };
  }
  st.terrain = terrain;
  st.turn = 1;
  st.activeSide = "south";
  st.matchConfig = {
    scenarioId: "claim_no_mans_land",
    maxTurns: 4,
    mode: "pvp",
    aiSide: null,
    aiDifficulty: "tactical",
    seed: 1,
    provingGround: true,
    provingGroundId: "m5h2_test",
  };
  st.scenarioState = {
    phase: "activation",
    initiativeSide: "south",
    turnActivationOrder: "south",
    vp: { south: 0, north: 0 },
    claimedDeeds: {},
    morale: {
      south: { shaken: false, fled: false, consecutiveFails: 0, checkedTurn: null },
      north: { shaken: false, fled: false, consecutiveFails: 0, checkedTurn: null },
    },
    startOfTurnTasks: [],
    endOfTurnTasks: [],
    winner: null,
  };
  return st;
}

function baseEdgeGap(
  st: MatchState,
  pA: UnitProfile,
  pB: UnitProfile
): number {
  const uA = st.units[pA.id]!;
  const uB = st.units[pB.id]!;
  const g2 = measureBaseEdgeGap2D(
    { center: { x: uA.x, y: uA.y }, rot: uA.rot, base: pA.base },
    { center: { x: uB.x, y: uB.y }, rot: uB.rot, base: pB.base }
  ).gap2D;
  return measureBaseEdgeGap3D(g2, uA.z, uB.z);
}

describe("Milestone M5H.2 — Engaged Auto-Retreat, Stealth Flag Cleanup & Bench Spacing, Grenade Reuse vs Single-Use", () => {
  it("1. Engaged active unit auto-stages Retreat (>1\") with Free Strike, Tormentor Chain blocks it, stay-engaged Move stays valid, and Dash cannot leave 1\" engagement", () => {
    const bench = getProvingGroundBench("heretic_5h")!.buildState();
    const nLt = bench.rosters.north.profiles.find((p) => p.code === "N_LT")!;
    const ht = bench.rosters.south.profiles.find((p) => p.code === "HT")!;
    assert.ok(nLt && ht, "Expected [N_LT] and [HT] on ?bench=heretic_5h");

    // Verify [N_LT] and [HT] start engaged <= 1"
    assert.ok(baseEdgeGap(bench, nLt, ht) <= 1.0 + 1e-4, "[N_LT] must start engaged <=1\" with [HT]");

    const actStart = applyMatchAction(
      bench,
      { type: "start_activation", side: "north", unitId: nLt.id },
      ruleset
    );
    assert.equal(actStart.ok, true);
    const stAct = actStart.state;

    // Auto-stage Retreat overlay replaces 0.00" clamp
    assert.equal(canAutoStageRetreatForEngagedUnit(stAct, ruleset, nLt.id), true);
    const overlay = buildUnitSpatialOverlaySpec(stAct, ruleset, nLt.id, {
      active: false,
      mode: "push_pull",
    });
    assert.ok(overlay?.activeDragAllowance);
    assert.equal(overlay.activeDragAllowance.modeLabel, "Retreat");
    assert.equal(overlay.activeDragAllowance.maxMoveInches, nLt.move);
    assert.equal(overlay.activeDragAllowance.enforceEnemyEngagementBuffer, false);
    assert.equal(overlay.activeDragAllowance.requireEndDisengaged, true);
    assert.equal(overlay.innerMoveTone, "retreat");
    assert.equal(
      resolveStagedMoveActionWord({
        dragMode: "idle",
        modeLabel: "Retreat",
        startedEngaged: true,
      }),
      "Retreat"
    );

    // Destination classifier (Rulebook p. 17)
    assert.equal(
      classifyEngagedMoveDestination(
        stAct,
        ruleset,
        nLt.id,
        { x: 8.6, y: 23.0 },
        0,
        180,
        [ht.id]
      ),
      "retreat"
    );
    assert.equal(
      classifyEngagedMoveDestination(
        stAct,
        ruleset,
        nLt.id,
        { x: 9.2, y: 18.0 },
        0,
        180,
        [ht.id]
      ),
      "stay_engaged_move"
    );

    // Resolving Retreat via matchActions triggers a Free Strike from [HT]
    const retRes = applyMatchAction(
      stAct,
      {
        type: "move_unit",
        side: "north",
        unitId: nLt.id,
        mode: "retreat",
        x: 8.6,
        y: 23.0,
      },
      ruleset
    );
    assert.equal(retRes.ok, true, `Retreat failed: ${retRes.reason}`);
    assert.ok(
      (retRes.state.combatLog ?? []).some((entry) => entry.kind === "free_strike"),
      "Retreating from [HT] must trigger a Free Strike"
    );

    // Dash cannot leave 1" engagement
    let dashSt = structuredClone(stAct);
    dashSt.activeActivation!.dashAttempted = true;
    dashSt.activeActivation!.dashPassed = true;
    dashSt.activeActivation!.dashAllowanceInches = 6;
    const dashFail = applyMatchAction(
      dashSt,
      {
        type: "move_unit",
        side: "north",
        unitId: nLt.id,
        mode: "dash",
        x: 8.6,
        y: 23.0,
      },
      ruleset
    );
    assert.equal(dashFail.ok, false, "Dash must be rejected when trying to leave <=1\" engagement");
    assert.match(dashFail.reason ?? "", /Dash cannot be used to leave/i);

    // Tormentor Chain `Deadly Embrace` blocks auto-retreat completely
    const tormentor = makeProfile({
      id: "tor_1",
      code: "TOR",
      side: "south",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
      equipmentIds: ["eq_tormentorchain", "eq_sword"],
    });
    const victim = makeProfile({
      id: "vic_1",
      code: "VIC",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_newantioch",
      equipmentIds: ["eq_boltactionrifle"],
    });
    let stTor = makeSandbox(
      "fc_hereticlegion",
      "fc_newantioch",
      [{ prof: tormentor, x: 10, y: 10 }],
      [{ prof: victim, x: 10, y: 11.4 }]
    );
    stTor.activeSide = "north";
    stTor.scenarioState!.initiativeSide = "north";
    stTor.scenarioState!.turnActivationOrder = "north";
    const startTor = applyMatchAction(
      stTor,
      { type: "start_activation", side: "north", unitId: victim.id },
      ruleset
    );
    assert.equal(startTor.ok, true, `start_activation victim failed: ${startTor.reason}`);
    stTor = startTor.state;
    assert.equal(canAutoStageRetreatForEngagedUnit(stTor, ruleset, victim.id), false);
    const torEcon = evaluateActivationEconomy(stTor, ruleset, victim.id)!;
    assert.equal(torEcon.retreatStatus.enabled, false);
    const torOverlay = buildUnitSpatialOverlaySpec(stTor, ruleset, victim.id, {
      active: false,
      mode: "push_pull",
    });
    assert.equal(torOverlay?.activeDragAllowance?.maxMoveInches, 0);
    assert.equal(torOverlay?.activeDragAllowance?.modeLabel, "Engaged (Retreat Blocked)");
  });

  it("2. hidden_stealth and faded_stealth clear on Move, Dash, Charge, Retreat, Ranged Attack (incl. PISTOL & redirect auto-fail), OoA, and enemy <=1.5\", and ?bench=heretic_5h spaces [N_DUCK] >1.5\" from [DC] with Duck intact", () => {
    const coverWall: TerrainPiece = {
      id: "st_wall",
      label: "Cover Wall",
      presetId: "cover_wall",
      floorZ: 0,
      blockingZ: 1.0,
      tags: ["cover"],
      locked: true,
      points: [
        { x: 8, y: 10.6 },
        { x: 14, y: 10.6 },
        { x: 14, y: 11.1 },
        { x: 8, y: 11.1 },
      ],
    };

    for (const stealthFlag of [HIDDEN_STEALTH_FLAG, FADED_STEALTH_FLAG] as const) {
      const dc = makeProfile({
        id: "dc",
        code: "DC",
        side: "south",
        modelId: "md_hereticdeathcommando",
        factionId: "fc_hereticlegion",
        equipmentIds: ["eq_silencedpistol", "eq_sword"],
      });
      const enemy = makeProfile({
        id: "en",
        code: "EN",
        side: "north",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: ["eq_boltactionrifle"],
      });

      const base = makeSandbox(
        "fc_hereticlegion",
        "fc_newantioch",
        [{ prof: dc, x: 11, y: 10.0, flags: [stealthFlag] }],
        [{ prof: enemy, x: 11, y: 18.0 }],
        [coverWall]
      );

      // A) Move clears stealth
      let stMove = applyMatchAction(base, { type: "start_activation", side: "south", unitId: dc.id }, ruleset).state;
      stMove = applyMatchAction(stMove, { type: "move_unit", side: "south", unitId: dc.id, mode: "move", x: 13, y: 10.0 }, ruleset).state;
      assert.equal(stMove.units[dc.id]!.flags.includes(stealthFlag), false, `${stealthFlag} must clear on Move`);

      // B) Dash clears stealth
      let stDash = applyMatchAction(base, { type: "start_activation", side: "south", unitId: dc.id }, ruleset).state;
      stDash.activeActivation!.dashAttempted = true;
      stDash.activeActivation!.dashPassed = true;
      stDash.activeActivation!.dashAllowanceInches = 6;
      stDash = applyMatchAction(stDash, { type: "move_unit", side: "south", unitId: dc.id, mode: "dash", x: 13, y: 10.0 }, ruleset).state;
      assert.equal(stDash.units[dc.id]!.flags.includes(stealthFlag), false, `${stealthFlag} must clear on Dash`);

      // C) Charge clears stealth
      let stCharge = applyMatchAction(base, { type: "start_activation", side: "south", unitId: dc.id }, ruleset).state;
      stCharge.activeActivation!.movementSlot = "charge";
      stCharge.activeActivation!.moveAllowanceInches = 10;
      stCharge.activeActivation!.chargeTargetIds = [enemy.id];
      stCharge = applyMatchAction(stCharge, { type: "move_unit", side: "south", unitId: dc.id, mode: "charge", x: 11, y: 16.5 }, ruleset).state;
      assert.equal(stCharge.units[dc.id]!.flags.includes(stealthFlag), false, `${stealthFlag} must clear on Charge`);

      // D) Retreat clears stealth
      const engagedBase = makeSandbox(
        "fc_hereticlegion",
        "fc_newantioch",
        [{ prof: dc, x: 11, y: 10.0, flags: [stealthFlag] }],
        [{ prof: enemy, x: 11, y: 11.4 }],
        [coverWall]
      );
      let stRet = applyMatchAction(engagedBase, { type: "start_activation", side: "south", unitId: dc.id }, ruleset).state;
      stRet = applyMatchAction(stRet, { type: "move_unit", side: "south", unitId: dc.id, mode: "retreat", x: 11, y: 6.0 }, ruleset).state;
      assert.equal(stRet.units[dc.id]!.flags.includes(stealthFlag), false, `${stealthFlag} must clear on Retreat`);

      // E) Ranged Attack (including PISTOL in melee) clears stealth
      const pistolAct = extractUnitCombatActions(base, ruleset, dc.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === "eq_silencedpistol" && a.isRangedAttack
      )!;
      const shootPlan = executeCombatSubAttack({
        state: base,
        ruleset,
        attackerId: dc.id,
        action: pistolAct,
        targetUnitId: enemy.id,
        manualActionDice: [2, 2],
      });
      assert.ok(
        shootPlan.unitDeltas.find((d) => d.unitId === dc.id)?.removeFlags.includes(stealthFlag),
        `${stealthFlag} must clear on Ranged Attack`
      );

      // F) Enemy moving within <=1.5" clears stealth flag directly
      const baseNorth = structuredClone(base);
      baseNorth.activeSide = "north";
      baseNorth.scenarioState!.initiativeSide = "north";
      baseNorth.scenarioState!.turnActivationOrder = "north";
      let stReveal = applyMatchAction(baseNorth, { type: "start_activation", side: "north", unitId: enemy.id }, ruleset).state;
      stReveal = applyMatchAction(stReveal, { type: "move_unit", side: "north", unitId: enemy.id, mode: "move", x: 11, y: 12.2 }, ruleset).state;
      assert.ok(baseEdgeGap(stReveal, dc, enemy) <= 1.5 + 1e-4);
      assert.equal(stReveal.units[dc.id]!.flags.includes(stealthFlag), false, `${stealthFlag} must clear when enemy moves <=1.5\"`);

      // G) Out of Action clears stealth flag
      const ooaProbe = structuredClone(base);
      ooaProbe.units[dc.id]!.flags.push("ooa");
      clearBrokenStealthFlagsOnDraft(ooaProbe, ruleset);
      assert.equal(ooaProbe.units[dc.id]!.flags.includes(stealthFlag), false, `${stealthFlag} must clear on OoA`);

      // H) Move LoS sightlines reveal hidden target when virtual origin is <=1.5" away
      assert.equal(isUnitCurrentlyHiddenOrFaded(base, ruleset, dc, base.units[dc.id]!), true);
      const losFar = computeMoveLoSSightlines({
        state: base,
        ruleset,
        unitId: enemy.id,
        originPos: { x: 11, y: 18.0, z: 0 },
        originStage: "move",
      });
      assert.equal(
        losFar?.targets.some((t) => t.targetUnitId === dc.id),
        false,
        `Hidden (${stealthFlag}) unit must stay excluded from Move LoS at >1.5\"`
      );
      const losClose = computeMoveLoSSightlines({
        state: base,
        ruleset,
        unitId: enemy.id,
        originPos: { x: 11, y: 12.2, z: 0 },
        originStage: "move",
      });
      assert.equal(
        losClose?.targets.some((t) => t.targetUnitId === dc.id),
        true,
        `Hidden (${stealthFlag}) unit must be revealed by Move LoS origin within <=1.5\"`
      );
    }

    // ?bench=heretic_5h Station 1 spacing & Duck verification
    const hBench = getProvingGroundBench("heretic_5h")!.buildState();
    const dcBench = hBench.rosters.south.profiles.find((p) => p.code === "DC")!;
    const nDuck = hBench.rosters.north.profiles.find((p) => p.code === "N_DUCK")!;
    const aw = hBench.rosters.south.profiles.find((p) => p.code === "AW")!;
    const gapDcDuck = baseEdgeGap(hBench, dcBench, nDuck);
    assert.ok(
      gapDcDuck > 1.5 && gapDcDuck >= 2.4 && gapDcDuck <= 3.6,
      `Expected [DC] <-> [N_DUCK] base-edge gap ~2.5\"–3.5\", got ${gapDcDuck.toFixed(2)}\"`
    );
    const duckWall = hBench.terrain.find((t) => t.id === "pg_h5h_st1_duck_cover_wall");
    assert.ok(duckWall && duckWall.blockingZ >= 0.5, "[N_DUCK] must have its own >=0.5\" cover wall");

    const awBomb = extractUnitCombatActions(hBench, ruleset, aw.id, { ignoreActivationLocks: true }).find(
      (a) => a.isInfernalBomb
    )!;
    const duckPreview = buildCombatPreviewContext({
      state: hBench,
      ruleset,
      attackerId: aw.id,
      action: awBomb,
      targetPoint: { x: 5.0, y: 17.5, z: 0 },
    });
    const duckEntry = duckPreview?.affectedTargets?.find((t) => t.unitId === nDuck.id);
    assert.ok(duckEntry, "[N_DUCK] must be hit by Infernal Bomb splash across its wall");
    assert.equal(duckEntry.defense.infernalBombDuckApplied, true, "[N_DUCK] must retain Duck (-1 INJURY DICE)");
  });

  it("3. Standard grenades are reusable across turns, Satchel Charge & RPG lock out after 1 use, and Prussian Satchel Charge takes -1D Long Range at 5.01\"–10.0\"", () => {
    const standardGrenadeIds = [
      "eq_grenades",
      "eq_gasgrenades",
      "eq_incendiarygrenades",
      "eq_molotovcocktail",
      "eq_holygrenade",
      "eq_parasitegrenades",
      "eq_warcross",
      "eq_jawsofiron",
      "eq_demonicauragrenade",
    ];

    for (const gid of standardGrenadeIds) {
      const thrower = makeProfile({
        id: "thr",
        code: "THR",
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: [gid],
      });
      const target = makeProfile({
        id: "tgt",
        code: "TGT",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
      });
      let st = makeSandbox(
        "fc_newantioch",
        "fc_hereticlegion",
        [{ prof: thrower, x: 10, y: 10 }],
        [{ prof: target, x: 10, y: 14.5 }]
      );
      const act1 = extractUnitCombatActions(st, ruleset, thrower.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === gid
      );
      assert.ok(act1 && act1.enabled, `Expected ${gid} to be usable on Turn 1`);

      const plan = executeCombatSubAttack({
        state: st,
        ruleset,
        attackerId: thrower.id,
        action: act1,
        targetUnitId: target.id,
        manualActionDice: [1, 1], // Fumble / miss must NEVER consume standard grenades
      });
      const thrDelta = plan.unitDeltas.find((d) => d.unitId === thrower.id);
      assert.ok(
        !(thrDelta?.addFlags ?? []).some((f) => f.includes("spent")),
        `Standard grenade ${gid} must NEVER set a spent flag on Turn 1`
      );
      st.turn = 2;
      const act2 = extractUnitCombatActions(st, ruleset, thrower.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === gid
      );
      assert.ok(act2 && act2.enabled, `Standard grenade ${gid} must remain reusable on Turn 2+`);
    }

    // Single-use exceptions: Satchel Charge & Rocket-Propelled Grenade
    for (const spec of [
      { id: "eq_satchelcharge", flag: "satchel_charge_spent", dist: 14.0 },
      { id: "eq_rocketpropelledgrenade", flag: "rpg_spent", dist: 20.0 },
    ] as const) {
      const shooter = makeProfile({
        id: "sht",
        code: "SHT",
        side: "south",
        modelId: "md_yeoman",
        factionId: "fc_newantioch",
        equipmentIds: [spec.id],
      });
      const target = makeProfile({
        id: "tgt",
        code: "TGT",
        side: "north",
        modelId: "md_heretictrooper",
        factionId: "fc_hereticlegion",
      });
      const st = makeSandbox(
        "fc_newantioch",
        "fc_hereticlegion",
        [{ prof: shooter, x: 10, y: 10 }],
        [{ prof: target, x: 10, y: spec.dist }]
      );
      const act1 = extractUnitCombatActions(st, ruleset, shooter.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === spec.id
      )!;
      assert.equal(act1.enabled, true, `${spec.id} must be usable before firing`);

      const missPlan = executeCombatSubAttack({
        state: st,
        ruleset,
        attackerId: shooter.id,
        action: act1,
        targetUnitId: target.id,
        manualActionDice: [1, 1], // Miss / scatter still expends it!
      });
      assert.ok(
        missPlan.unitDeltas.find((d) => d.unitId === shooter.id)?.addFlags.includes(spec.flag),
        `${spec.id} must emit ${spec.flag} even on miss/scatter/fumble`
      );

      // Apply spent flag and verify Turn 2 lockout
      const st2 = structuredClone(st);
      st2.turn = 2;
      st2.units[shooter.id]!.flags.push(spec.flag);
      const act2 = extractUnitCombatActions(st2, ruleset, shooter.id, { ignoreActivationLocks: true }).find(
        (a) => a.sourceId === spec.id
      )!;
      assert.equal(act2.enabled, false, `${spec.id} must be locked out after 1 use`);
    }

    // Prussian Masters of the Grenade (+4"): Satchel Charge 6"->10" with -1D Long Range at 5.01"-10.0";
    // Frag Grenades 8"->12" with NO Long Range penalty (has IGNORE LONG RANGE).
    const prussian = makeProfile({
      id: "pru",
      code: "PRU",
      side: "south",
      modelId: "md_yeoman",
      factionId: "fc_newantioch_fv_freestateofprussia",
      equipmentIds: ["eq_satchelcharge", "eq_grenades"],
    });
    const farTarget = makeProfile({
      id: "ftgt",
      code: "FTGT",
      side: "north",
      modelId: "md_heretictrooper",
      factionId: "fc_hereticlegion",
    });
    // Base-edge gap ~7.5" (within Satchel 10" and > 5.0" half range; within Frag 12" and > 6.0" half range)
    const stPru = makeSandbox(
      "fc_newantioch_fv_freestateofprussia",
      "fc_hereticlegion",
      [{ prof: prussian, x: 10, y: 10 }],
      [{ prof: farTarget, x: 10, y: 18.5 }]
    );
    const pruGap = baseEdgeGap(stPru, prussian, farTarget);
    assert.ok(pruGap > 5.0 && pruGap <= 10.0, `Expected gap in 5.01\"–10.0\", got ${pruGap.toFixed(2)}\"`);

    const pruActs = extractUnitCombatActions(stPru, ruleset, prussian.id, { ignoreActivationLocks: true });
    const pruSatchel = pruActs.find((a) => a.sourceId === "eq_satchelcharge")!;
    const pruFrag = pruActs.find((a) => a.sourceId === "eq_grenades")!;
    assert.equal(pruSatchel.rangeInches, 10, "Prussian Satchel Charge must extend 6\" -> 10\"");
    assert.equal(pruFrag.rangeInches, 12, "Prussian Frag Grenades must extend 8\" -> 12\"");

    const satchelPrev = buildCombatPreviewContext({
      state: stPru,
      ruleset,
      attackerId: prussian.id,
      action: pruSatchel,
      targetUnitId: farTarget.id,
    })!;
    assert.equal(satchelPrev.legality.legal, true);
    assert.equal(satchelPrev.legality.isLongRange, true);
    assert.ok(
      satchelPrev.actionModifiers.some((m) => /Long Range/i.test(m.label) && m.value === -1),
      "Prussian Satchel Charge must suffer -1 DICE Long Range at 5.01\"–10.0\""
    );

    const fragPrev = buildCombatPreviewContext({
      state: stPru,
      ruleset,
      attackerId: prussian.id,
      action: pruFrag,
      targetUnitId: farTarget.id,
    })!;
    assert.equal(fragPrev.legality.legal, true);
    assert.equal(
      fragPrev.actionModifiers.some((m) => /Long Range/i.test(m.label)),
      false,
      "Prussian Frag Grenades (IGNORE LONG RANGE) must take NO Long Range penalty at 6.01\"–12.0\""
    );
  });
});
