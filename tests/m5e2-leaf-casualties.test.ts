import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  CAMPAIGN_BOOKKEEPING_ONLY_IDS,
  classifyUnitUnscriptedNotices,
  FULLY_SCRIPTED_IN_MATCH_IDS,
  parseTrenchCompanionWarband,
  PURE_STAT_OR_KEYWORD_BAKED_IDS,
} from "../src/importers/trenchCompanion";
import {
  applyMatchAction,
  BLACK_GRAIL_CAMPAIGN_IDS,
  BLACK_GRAIL_SCRIPTED_IDS,
  buildCombatPreviewContext,
  computeChargeMoveAllowance,
  computeDashMoveAllowance,
  computeStandardMoveAllowance,
  COURT_CAMPAIGN_IDS,
  COURT_SCRIPTED_IDS,
  COURT_SIN_FACTION_IDS,
  createClaimNoMansLandScenario,
  evaluateActivationEconomy,
  evaluateStartOfActivationHooks,
  executeCombatSubAttack,
  extractUnitCombatActions,
  extractUnitRangedWeapons,
  getEligibleSinBatteries,
  getSideCritThreshold,
  IRON_SULTANATE_BAKED_IDS,
  IRON_SULTANATE_CAMPAIGN_IDS,
  IRON_SULTANATE_FACTION_IDS,
  IRON_SULTANATE_SCRIPTED_IDS,
  resolveEffectiveUnitKeywords,
  buildUnitSpatialOverlaySpec,
  unitCarriesHeavyBattlekit,
  unitHasTakwinAnqaBird,
  v1_0Ruleset,
  validateUnitLoadout,
} from "../src/rulesets/v1_0";

const ruleset = v1_0Ruleset;
const catalog = ruleset.catalog;

function makeUnit(
  overrides: Partial<UnitProfile> & { id: string; code: string; name: string; side: Side }
): UnitProfile {
  return {
    unitType: overrides.modelId ?? "custom",
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
    stats: { meleeDice: 1, rangedDice: 1, armour: 0, costDucats: 50 },
    loadout: {
      equipment: [],
      abilities: [],
      upgrades: [],
      advancements: [],
      injuries: [],
      keywords: [],
    },
    ...overrides,
  };
}

function addUnit(
  state: MatchState,
  profile: UnitProfile,
  pos: { x: number; y: number; z?: number; rot?: number; markers?: Record<string, number>; flags?: string[] }
): UnitProfile {
  state.rosters[profile.side].profiles.push(profile);
  state.units[profile.id] = {
    x: pos.x,
    y: pos.y,
    z: pos.z ?? 0,
    rot: pos.rot ?? 0,
    markers: { ...(pos.markers ?? {}) },
    flags: [...(pos.flags ?? [])],
  };
  return profile;
}

function activateUnit(state: MatchState, unitId: string, appliedTriggers: string[] = []): void {
  const p =
    state.rosters.south.profiles.find((u) => u.id === unitId) ??
    state.rosters.north.profiles.find((u) => u.id === unitId);
  assert.ok(p);
  state.activeSide = p.side;
  state.activeActivation = {
    unitId,
    refereeOverride: false,
    downDecision: "stood_free",
    stoodUpFromDown: false,
    movementSlot: null,
    moveAllowanceInches: computeStandardMoveAllowance(p, false, false, catalog, state, ruleset),
    moveUsedInches: 0,
    chargeTargetIds: [],
    chargeBonusRoll: null,
    dashAttempted: false,
    dashPassed: false,
    dashFailedEndPending: false,
    dashAllowanceInches: computeDashMoveAllowance(p, ruleset, false, state.rosters[p.side].faction, false, state),
    dashUsedInches: 0,
    activeDragMode: "idle",
    shootUsed: false,
    shootWasAssault: false,
    shootWasHeavy: false,
    fightUsed: false,
    fightWeaponsUsed: [],
    spellsCastIds: [],
    taediumRiskyPending: false,
    appliedTriggers: [...appliedTriggers],
  };
}

describe("Milestone 5E.2 — Leaf Casualties & Strict All-or-Nothing Allowlist Audit", () => {
  it("1. Iron Sultanate: eq_takwinanqbird ID fix, eq_ironwallkalkan demotion + COVER, up_skirmisher exclusion, and up_infiltrator deployment promotion", () => {
    // 1a. Takwin Anqa Bird canonical catalog ID (`eq_takwinanqbird`) AND legacy alias (`eq_takwinanqabird`)
    assert.equal(IRON_SULTANATE_SCRIPTED_IDS.includes("eq_takwinanqbird"), true);
    assert.equal(IRON_SULTANATE_SCRIPTED_IDS.includes("eq_takwinanqabird"), true);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_takwinanqbird"), true);

    const anqaUnit = makeUnit({
      id: "anqa_1",
      code: "ANQ",
      name: "Yuzbasi",
      side: "south",
      loadout: {
        equipment: [{ id: "eq_takwinanqbird", name: "Takwin Anqa Bird" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    assert.equal(unitHasTakwinAnqaBird(anqaUnit, catalog), true);
    assert.equal(
      classifyUnitUnscriptedNotices({ loadout: anqaUnit.loadout, factionId: IRON_SULTANATE_FACTION_IDS.base }).length,
      0,
      "eq_takwinanqbird must have 0 unscripted notices"
    );

    // 1b. Iron Wall Kalkan demoted to ⚠ v0.1 for unscripted Othismos push while preserving COVER
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("eq_ironwallkalkan"), false);
    const bullWithKalkan = makeUnit({
      id: "bull_kalkan",
      code: "BB1",
      name: "Brazen Bull",
      side: "south",
      modelId: "md_brazenbull",
      base: { kind: "round", mm: 60 },
      loadout: {
        equipment: [{ id: "eq_ironwallkalkan", name: "Iron Wall Kalkan" }],
        abilities: [],
        upgrades: [],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const kalkanKws = resolveEffectiveUnitKeywords(null, catalog, IRON_SULTANATE_FACTION_IDS.ironWall, bullWithKalkan);
    assert.equal(kalkanKws.has("COVER"), true, "Iron Wall Kalkan must keep COVER active");
    const kalkanNotices = classifyUnitUnscriptedNotices({
      loadout: bullWithKalkan.loadout,
      factionId: IRON_SULTANATE_FACTION_IDS.ironWall,
    });
    assert.equal(
      kalkanNotices.some((n) => n.id === "eq_ironwallkalkan"),
      true,
      "eq_ironwallkalkan must remain badged ⚠ v0.1 for unscripted Othismos"
    );

    // 1c. up_skirmisher strictly excluded; up_infiltrator promoted to INFILTRATOR deployment
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("up_skirmisher"), false);
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("up_skirmisher"), false);
    assert.equal(IRON_SULTANATE_BAKED_IDS.includes("up_infiltrator"), true);
    assert.equal(PURE_STAT_OR_KEYWORD_BAKED_IDS.has("up_infiltrator"), true);

    const azebInfil = makeUnit({
      id: "az_inf",
      code: "AZ1",
      name: "Azeb Acolyte",
      side: "south",
      modelId: "md_azeb",
      factionId: IRON_SULTANATE_FACTION_IDS.alamut,
      loadout: {
        equipment: [],
        abilities: [],
        upgrades: [{ id: "up_infiltrator", name: "Infiltrator" }],
        advancements: [],
        injuries: [],
        keywords: [],
      },
    });
    const azebKws = resolveEffectiveUnitKeywords(null, catalog, IRON_SULTANATE_FACTION_IDS.alamut, azebInfil);
    assert.equal(azebKws.has("INFILTRATOR"), true, "up_infiltrator must grant effective INFILTRATOR keyword");

    const depState = createBlankMatchState(ruleset);
    depState.rosters.south.faction = IRON_SULTANATE_FACTION_IDS.alamut;
    depState.rosters.south.profiles.push(azebInfil);
    const scenario = createClaimNoMansLandScenario();
    const depCls = scenario.classifyDeploymentUnit(depState, ruleset, azebInfil);
    assert.equal(depCls.isInfiltrator, true, "up_infiltrator unit must deploy in Stage 2 Infiltrator wave (+6\" band)");

    // 1d. Pure Sultanate roster/meta IDs
    for (const bakedId of ["rl_assassinacolytes", "rl_dervishes"]) {
      assert.equal(IRON_SULTANATE_BAKED_IDS.includes(bakedId), true);
    }
    for (const campId of ["rl_silahdar", "rl_artofassassination", "rl_secretsofthehouseofwisdom", "rl_takwinhomunculus"]) {
      assert.equal(IRON_SULTANATE_CAMPAIGN_IDS.includes(campId), true);
      assert.equal(CAMPAIGN_BOOKKEEPING_ONLY_IDS.has(campId), true);
    }
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_rapidredeployment"), false, "ab_rapidredeployment stays ⚠ v0.1");
  });

  it("2. Iron Sultanate: Additional Arm 2-weapon Shoot (including AUTOMATIC), Banner of Desert Wind 12\" -1\" Move (undo-safe), Martial Prowess, and Prize Specimens", () => {
    // 2a. Additional Arm 2-weapon Shoot (AUTOMATIC 2 + Pistol)
    assert.equal(IRON_SULTANATE_SCRIPTED_IDS.includes("up_alchemicalformulae_additionalarm"), true);
    const s1 = createBlankMatchState(ruleset);
    s1.rosters.south.faction = IRON_SULTANATE_FACTION_IDS.houseOfWisdom;
    const homunc = addUnit(
      s1,
      makeUnit({
        id: "hom_1",
        code: "HM1",
        name: "Takwin Homunculus",
        side: "south",
        modelId: "md_homunculus",
        factionId: IRON_SULTANATE_FACTION_IDS.houseOfWisdom,
        stats: { meleeDice: 1, rangedDice: 1, armour: 0, costDucats: 90 },
        loadout: {
          equipment: [
            { id: "eq_automaticrifle", name: "Automatic Rifle" },
            { id: "eq_pistol", name: "Pistol" },
          ],
          abilities: [],
          upgrades: [
            { id: "up_alchemicalformulae_humanhands", name: "Human Hands" },
            { id: "up_alchemicalformulae_additionalarm", name: "Additional Arm" },
          ],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10 }
    );
    const dummy = addUnit(
      s1,
      makeUnit({ id: "t_1", code: "E1", name: "Trooper", side: "north" }),
      { x: 18, y: 10 }
    );
    activateUnit(s1, homunc.id);

    const shootOpts0 = extractUnitCombatActions(s1, ruleset, homunc.id).filter((a) => a.actionMode === "shoot");
    const autoRifle = shootOpts0.find((a) => a.sourceId === "eq_automaticrifle")!;
    const pistol = shootOpts0.find((a) => a.sourceId === "eq_pistol")!;
    assert.ok(autoRifle && autoRifle.enabled && autoRifle.subAttackCount === 2, "Automatic Rifle has AUTOMATIC 2");
    assert.ok(pistol && pistol.enabled);

    // Fire Automatic Rifle (sub-attack 1 & 2), commit trigger & combatLog
    const autoPlan = executeCombatSubAttack({
      state: s1,
      ruleset,
      attackerId: homunc.id,
      action: autoRifle,
      targetUnitId: dummy.id,
      subAttackIndex: 1,
      subAttackTotal: 2,
      manualActionDice: [4, 4],
    });
    assert.equal(autoPlan.legal, true);
    s1.activeActivation!.shootUsed = true;
    s1.activeActivation!.shootWasAssault = true;
    s1.activeActivation!.appliedTriggers.push(...(autoPlan.appliedActivationTriggerKeys ?? []));
    s1.combatLog = [autoPlan.combatLogEntry, ...(s1.combatLog ?? [])];

    // After Automatic Rifle fired, Pistol MUST still be enabled for 2nd Shoot weapon, while Automatic Rifle is disabled!
    const shootOpts1 = extractUnitCombatActions(s1, ruleset, homunc.id).filter((a) => a.actionMode === "shoot");
    assert.equal(shootOpts1.find((a) => a.sourceId === "eq_automaticrifle")!.enabled, false);
    assert.equal(shootOpts1.find((a) => a.sourceId === "eq_pistol")!.enabled, true, "Additional Arm allows 2nd Ranged Weapon even after AUTOMATIC weapon");
    assert.equal(evaluateActivationEconomy(s1, ruleset, homunc.id)!.shootStatus.enabled, true);

    // Fire Pistol -> now 2/2 Ranged Weapons used -> Shoot complete
    const pistolPlan = executeCombatSubAttack({
      state: s1,
      ruleset,
      attackerId: homunc.id,
      action: pistol,
      targetUnitId: dummy.id,
      manualActionDice: [4, 4],
    });
    s1.activeActivation!.appliedTriggers.push(...(pistolPlan.appliedActivationTriggerKeys ?? []));
    const shootOpts2 = extractUnitCombatActions(s1, ruleset, homunc.id).filter((a) => a.actionMode === "shoot");
    assert.equal(shootOpts2.every((a) => !a.enabled), true, "Additional Arm locks Shoot after 2/2 Ranged Weapons fired");

    // 2b. Banner of Desert Wind: standing enemy within 12.0" gives -1" Move, Dash, Charge; ignored if Down or >12", undo-safe
    const store = new EngineStore(ruleset);
    const bState = createBlankMatchState(ruleset);
    const runner = addUnit(bState, makeUnit({ id: "run_1", code: "RN1", name: "Runner", side: "south", move: 6 }), { x: 10, y: 10 });
    const bannerHolder = addUnit(
      bState,
      makeUnit({
        id: "ban_1",
        code: "BN1",
        name: "Silahdar",
        side: "north",
        loadout: {
          equipment: [{ id: "eq_bannerofdesertwind", name: "Banner of Desert Wind" }],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 20, y: 10 } // ~8.7" base-edge (<= 12")
    );
    store.replaceMatchState(bState);
    const st0 = store.getState();
    assert.equal(computeStandardMoveAllowance(runner, false, false, catalog, st0, ruleset), 5, "Banner of Desert Wind subtracts 1\" from Move within 12\"");
    assert.equal(computeDashMoveAllowance(runner, ruleset, false, undefined, false, st0), 5, "Banner of Desert Wind subtracts 1\" from Dash within 12\"");
    assert.equal(computeChargeMoveAllowance(runner, ruleset, false, 4, false, st0), 9, "Banner of Desert Wind subtracts 1\" from Charge (5+4=9\")");
    assert.equal(
      evaluateStartOfActivationHooks(st0, ruleset, runner.id).some((h) => h.key === "banner_desert_wind_sandstorm"),
      true
    );

    // Undo-safety check via EngineStore
    store.startUnitActivation({
      unitId: runner.id,
      moveAllowanceInches: computeStandardMoveAllowance(runner, false, false, catalog, st0, ruleset),
      dashAllowanceInches: computeDashMoveAllowance(runner, ruleset, false, undefined, false, st0),
    });
    assert.equal(store.getState().activeActivation?.moveAllowanceInches, 5);
    store.undo();
    assert.equal(store.getState().activeActivation, null, "Ctrl+Z cleanly undoes Sandstorm-affected activation");

    // Down bearer -> no penalty
    bState.units[bannerHolder.id].flags.push("down");
    assert.equal(computeStandardMoveAllowance(runner, false, false, catalog, bState, ruleset), 6, "Down Banner bearer does not apply Sandstorm");
    bState.units[bannerHolder.id].flags = [];
    bState.units[bannerHolder.id].x = 30; // ~18.7" > 12"
    assert.equal(computeStandardMoveAllowance(runner, false, false, catalog, bState, ruleset), 6, "Banner bearer >12\" does not apply Sandstorm");

    // 2c. Martial Prowess (Mamluk Faris / Sipahi)
    const mState = createBlankMatchState(ruleset);
    const faris = addUnit(
      mState,
      makeUnit({
        id: "mf_1",
        code: "MF1",
        name: "Mamluk Faris",
        side: "south",
        modelId: "md_mamlukfaris",
        loadout: {
          equipment: [
            { id: "eq_greatsword", name: "Great Sword/Axe" },
            { id: "eq_jezzail", name: "Jezzail" },
            { id: "eq_trenchshield", name: "Trench Shield" },
          ],
          abilities: [{ id: "ab_martialprowess", name: "Martial Prowess" }],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10 }
    );
    assert.equal(unitCarriesHeavyBattlekit(faris, catalog), false, "Martial Prowess strips HEAVY from Great Sword");
    const farisValidation = validateUnitLoadout({
      state: mState,
      catalog,
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      profile: faris,
      equipmentList: [
        { id: "eq_greatsword", name: "Great Sword/Axe" },
        { id: "eq_jezzail", name: "Jezzail" },
      ],
    });
    assert.equal(farisValidation.heavyCount, 0, "Martial Prowess Great Sword does not count as HEAVY in loadout validation");
    assert.equal(farisValidation.valid, true, "Martial Prowess Great Sword + Jezzail is valid");

    const farisShieldComboValidation = validateUnitLoadout({
      state: mState,
      catalog,
      factionId: IRON_SULTANATE_FACTION_IDS.base,
      profile: faris,
      equipmentList: [
        { id: "eq_jezzail", name: "Jezzail" },
        { id: "eq_trenchshield", name: "Trench Shield" },
      ],
    });
    assert.equal(
      farisShieldComboValidation.valid,
      true,
      "Martial Prowess grants Shield Combo to Jezzail (allows Jezzail + Trench Shield)"
    );
    assert.equal(farisShieldComboValidation.rangedHandsUsed, 2);
    const farisRanged = extractUnitRangedWeapons(faris, catalog);
    assert.equal(farisRanged.find((w) => w.id === "eq_jezzail")?.isAssault, true, "Martial Prowess grants ASSAULT to Jezzail in activationRules");
    const farisActions = extractUnitCombatActions(mState, ruleset, faris.id);
    const farisGs = farisActions.find((a) => a.sourceId === "eq_greatsword" && a.isMeleeAttack)!;
    const farisJz = farisActions.find((a) => a.sourceId === "eq_jezzail" && a.isRangedAttack)!;
    assert.equal(farisGs.parsed.hasHeavy, false, "Great Sword action must not have HEAVY");
    assert.equal(farisJz.parsed.hasAssault, true, "Jezzail action must have ASSAULT");

    // 2d. Prize Specimens (Combat Biologist)
    const bioState = createBlankMatchState(ruleset);
    const biologist = addUnit(
      bioState,
      makeUnit({
        id: "bio_1",
        code: "CB1",
        name: "Combat Biologist",
        side: "south",
        modelId: "md_combatbiologist",
        loadout: {
          equipment: [{ id: "eq_sword", name: "Sword/Axe" }],
          abilities: [{ id: "ab_prizespecimens", name: "Prize Specimens" }],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10 }
    );
    const demon = addUnit(
      bioState,
      makeUnit({ id: "dem_1", code: "DM1", name: "Yoke Fiend", side: "north", keywords: ["DEMONIC"] }),
      { x: 11.5, y: 10 }
    );
    const bioSword = extractUnitCombatActions(bioState, ruleset, biologist.id).find((a) => a.isMeleeAttack)!;
    const bioKill = executeCombatSubAttack({
      state: bioState,
      ruleset,
      attackerId: biologist.id,
      action: bioSword,
      targetUnitId: demon.id,
      manualActionDice: [5, 5],
      perTargetDecisions: { [demon.id]: { manualInjuryDice: [6, 6] } },
    });
    assert.equal(bioKill.legal, true);
    const bioDelta = bioKill.unitDeltas.find((d) => d.unitId === biologist.id);
    assert.equal(bioDelta?.markerDeltas.blessing, 1, "Prize Specimens grants +1 BLESSING MARKER on Melee OoA vs DEMONIC");
  });

  it("3. Black Grail & Shared Trample: Trample vs Down only (IGNORE ARMOUR), Amalgam Absorb (1 Blood + >=40mm TOUGH refresh) & Unstoppable (<=32mm vs >=40mm)", () => {
    const s = createBlankMatchState(ruleset);
    const amalgam = addUnit(
      s,
      makeUnit({
        id: "amg_1",
        code: "AM1",
        name: "Amalgam",
        side: "south",
        modelId: "md_amalgam",
        base: { kind: "round", mm: 60 },
        keywords: ["BLACK GRAIL", "TOUGH"],
        stats: { meleeDice: 1, rangedDice: 0, armour: -1, costDucats: 150 },
        loadout: {
          equipment: [{ id: "eq_gluttonousarsenal", name: "Gluttonous Arsenal" }],
          abilities: [
            { id: "ab_trampleaction", name: "Trample ACTION" },
            { id: "ab_absorb", name: "Absorb" },
            { id: "ab_unstoppable", name: "Unstoppable" },
          ],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10, markers: { blood: 3 }, flags: ["tough_spent"] }
    );
    const smallEnemy = addUnit(
      s,
      makeUnit({
        id: "sm_1",
        code: "SM1",
        name: "Yeoman",
        side: "north",
        base: { kind: "round", mm: 25 },
        stats: { meleeDice: 0, rangedDice: 0, armour: -2, costDucats: 35 },
        loadout: { equipment: [{ id: "eq_sword", name: "Sword/Axe" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 12.2, y: 10, flags: ["down"] } // ~0.5" base-edge
    );
    const standingSmall = addUnit(
      s,
      makeUnit({
        id: "sm_2",
        code: "SM2",
        name: "Standing Trooper",
        side: "north",
        base: { kind: "round", mm: 32 },
        loadout: { equipment: [{ id: "eq_sword", name: "Sword/Axe" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 10, y: 12.2 } // ~0.4" base-edge
    );

    activateUnit(s, amalgam.id);

    // 3a. Trample ACTION: targets Down enemy ONLY with IGNORE ARMOUR, doesn't block regular melee
    const actions = extractUnitCombatActions(s, ruleset, amalgam.id);
    const trample = actions.find((a) => a.isTrampleAction)!;
    assert.ok(trample && trample.enabled && trample.parsed.hasIgnoreArmour, "Trample is enabled with IGNORE ARMOUR");

    const standingPreview = buildCombatPreviewContext({
      state: s,
      ruleset,
      attackerId: amalgam.id,
      action: trample,
      targetUnitId: standingSmall.id,
    });
    assert.equal(standingPreview.legality.legal, false, "Trample rejects standing enemy");

    const downPreview = buildCombatPreviewContext({
      state: s,
      ruleset,
      attackerId: amalgam.id,
      action: trample,
      targetUnitId: smallEnemy.id,
    });
    assert.equal(downPreview.legality.legal, true, "Trample allows Down enemy within 1\"");
    assert.equal(downPreview.targetDefense?.netInjuryOnNormal.survivingArmourMod, 0, "Trample ignores target -2 armour");

    // 3b. Unstoppable: Move & Charge allowed when ALL engaged enemies are <=32mm, Free Strike blocked for <=32mm
    const econSmallOnly = evaluateActivationEconomy(s, ruleset, amalgam.id)!;
    assert.equal(econSmallOnly.moveStatus.enabled, true, "Unstoppable Amalgam can Move out of <=32mm engagement");
    assert.equal(econSmallOnly.chargeStatus.enabled, true, "Unstoppable Amalgam can Charge out of <=32mm engagement");
    assert.equal(
      buildUnitSpatialOverlaySpec(s, ruleset, amalgam.id, { active: false, mode: "push_pull" })
        ?.activeDragAllowance?.suppressFreeStrikes,
      true
    );

    const smallFsOpt = extractUnitCombatActions(s, ruleset, standingSmall.id, { freeStrikeOnly: true })[0]!;
    const smallFsPreview = buildCombatPreviewContext({
      state: s,
      ruleset,
      attackerId: standingSmall.id,
      action: smallFsOpt,
      targetUnitId: amalgam.id,
    });
    assert.equal(smallFsPreview.legality.legal, false, "Unstoppable blocks Free Strike from <=32mm enemy");

    // Add a 40mm enemy within 1" -> blocks Move/Charge disengagement AND CAN Free Strike AND Absorb OoA refreshes TOUGH!
    const largeEnemy = addUnit(
      s,
      makeUnit({
        id: "lg_1",
        code: "LG1",
        name: "Heavy Infantry",
        side: "north",
        base: { kind: "round", mm: 40 },
        loadout: { equipment: [{ id: "eq_sword", name: "Sword/Axe" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 7.7, y: 10, flags: ["down"] } // ~0.3" base-edge
    );
    const econWith40mm = evaluateActivationEconomy(s, ruleset, amalgam.id)!;
    assert.equal(econWith40mm.moveStatus.enabled, false, "Unstoppable Move blocked by engaged >=40mm enemy");
    assert.equal(econWith40mm.chargeStatus.enabled, false, "Unstoppable Charge blocked by engaged >=40mm enemy");

    const largeFsOpt = extractUnitCombatActions(s, ruleset, largeEnemy.id, { freeStrikeOnly: true })[0]!;
    const largeFsPreview = buildCombatPreviewContext({
      state: s,
      ruleset,
      attackerId: largeEnemy.id,
      action: largeFsOpt,
      targetUnitId: amalgam.id,
    });
    assert.equal(largeFsPreview.legality.legal, true, ">=40mm enemy CAN Free Strike Amalgam");

    // 3c. Absorb: killing 25mm enemy heals 1 Blood (no TOUGH refresh); killing 40mm enemy heals 1 Blood AND refreshes tough_spent!
    const killSmall = executeCombatSubAttack({
      state: s,
      ruleset,
      attackerId: amalgam.id,
      action: trample,
      targetUnitId: smallEnemy.id,
      manualActionDice: [5, 5],
      perTargetDecisions: { [smallEnemy.id]: { manualInjuryDice: [6, 6] } },
    });
    const amgDeltaSmall = killSmall.unitDeltas.find((d) => d.unitId === amalgam.id);
    assert.equal(amgDeltaSmall?.markerDeltas.blood, -1, "Absorb heals 1 Blood on <=32mm OoA within 1\"");
    assert.equal(amgDeltaSmall?.removeFlags.includes("tough_spent"), false, "<40mm OoA does NOT refresh TOUGH");

    const killLarge = executeCombatSubAttack({
      state: s,
      ruleset,
      attackerId: amalgam.id,
      action: trample,
      targetUnitId: largeEnemy.id,
      manualActionDice: [5, 5],
      perTargetDecisions: { [largeEnemy.id]: { manualInjuryDice: [6, 6] } },
    });
    const amgDeltaLarge = killLarge.unitDeltas.find((d) => d.unitId === amalgam.id);
    assert.equal(amgDeltaLarge?.markerDeltas.blood, -1, "Absorb heals 1 Blood on >=40mm OoA within 1\"");
    assert.equal(amgDeltaLarge?.removeFlags.includes("tough_spent"), true, "Absorb refreshes expended TOUGH on >=40mm OoA");

    // 3d. Black Grail audit classifications
    assert.equal(BLACK_GRAIL_CAMPAIGN_IDS.includes("ab_unholygut"), true);
    assert.equal(BLACK_GRAIL_SCRIPTED_IDS.includes("rl_desiccatedhusks"), true);
    assert.equal(BLACK_GRAIL_SCRIPTED_IDS.includes("ab_trampleaction"), true);
    assert.equal(BLACK_GRAIL_SCRIPTED_IDS.includes("ab_absorb"), true);
    assert.equal(BLACK_GRAIL_SCRIPTED_IDS.includes("ab_unstoppable"), true);
  });

  it("4. Court Stateless Completions: Ruinous Pernach, Jaws of Iron, .40 Bore Ring-Gun, Pride (Wounded Pride / Proud Standard / Prideful / Non Pavebo), Disturbing Presence & Overindulgence", () => {
    // 4a. Ruinous Pernach (Crushed Plate)
    const sPernach = createBlankMatchState(ruleset);
    const wrathKnight = addUnit(
      sPernach,
      makeUnit({
        id: "wk_1",
        code: "WK1",
        name: "Wrath Hell Knight",
        side: "south",
        keywords: ["THE COURT", "DEMONIC", "STRONG"],
        loadout: {
          equipment: [
            { id: "eq_ruinouspernach", name: "Ruinous Pernach" },
            { id: "eq_sword", name: "Sword/Axe" },
          ],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10 }
    );
    const armourTarget = addUnit(
      sPernach,
      makeUnit({ id: "at_1", code: "AT1", name: "Armoured Target", side: "north", stats: { meleeDice: 0, rangedDice: 0, armour: -2 } }),
      { x: 11.5, y: 10 }
    );
    const otherTarget = addUnit(
      sPernach,
      makeUnit({ id: "at_2", code: "AT2", name: "Other Target", side: "north", stats: { meleeDice: 0, rangedDice: 0, armour: -2 } }),
      { x: 10, y: 11.5 }
    );
    activateUnit(sPernach, wrathKnight.id);
    const wkActions = extractUnitCombatActions(sPernach, ruleset, wrathKnight.id);
    const pernachAct = wkActions.find((a) => a.sourceId === "eq_ruinouspernach")!;
    const swordAct = wkActions.find((a) => a.sourceId === "eq_sword")!;

    // 1st melee attack uses Ruinous Pernach vs armourTarget
    const pernachPlan = executeCombatSubAttack({
      state: sPernach,
      ruleset,
      attackerId: wrathKnight.id,
      action: pernachAct,
      targetUnitId: armourTarget.id,
      manualActionDice: [2, 2], // even on a miss, v1.1 triggers Crushed Plate!
    });
    sPernach.activeActivation!.fightUsed = true;
    sPernach.activeActivation!.fightWeaponsUsed = [pernachAct.slotKey];
    sPernach.activeActivation!.appliedTriggers.push(...(pernachPlan.appliedActivationTriggerKeys ?? []));

    const followSame = buildCombatPreviewContext({
      state: sPernach,
      ruleset,
      attackerId: wrathKnight.id,
      action: swordAct,
      targetUnitId: armourTarget.id,
    });
    assert.equal(followSame.targetDefense?.netInjuryOnNormal.survivingArmourMod, -1, "Ruinous Pernach grants ARMOUR PIERCING (-2 -> -1) to subsequent Melee vs same target");
    const followDiff = buildCombatPreviewContext({
      state: sPernach,
      ruleset,
      attackerId: wrathKnight.id,
      action: swordAct,
      targetUnitId: otherTarget.id,
    });
    assert.equal(followDiff.targetDefense?.netInjuryOnNormal.survivingArmourMod, -2, "Ruinous Pernach AP does NOT apply to a different target");

    // 4b. Jaws of Iron (`Snap Shut`) & .40 Bore Ring-Gun (`Coin Song`)
    const sJaws = createBlankMatchState(ruleset);
    const yoke = addUnit(
      sJaws,
      makeUnit({
        id: "yf_1",
        code: "YF1",
        name: "Yoke Fiend",
        side: "south",
        modelId: "md_yokefiend",
        loadout: {
          equipment: [
            { id: "eq_jawsofiron", name: "Jaws of Iron" },
            { id: "eq_sword", name: "Sword/Axe" },
          ],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10 }
    );
    const prey = addUnit(sJaws, makeUnit({ id: "pr_1", code: "PR1", name: "Prey", side: "north" }), { x: 13, y: 10 });
    activateUnit(sJaws, yoke.id);
    const jawsAct = extractUnitCombatActions(sJaws, ruleset, yoke.id).find((a) => a.sourceId === "eq_jawsofiron")!;
    const jawsHit = executeCombatSubAttack({
      state: sJaws,
      ruleset,
      attackerId: yoke.id,
      action: jawsAct,
      targetUnitId: prey.id,
      manualActionDice: [4, 4],
    });
    sJaws.activeActivation!.shootUsed = true;
    sJaws.activeActivation!.shootWasAssault = true;
    sJaws.activeActivation!.appliedTriggers.push(...(jawsHit.appliedActivationTriggerKeys ?? []));
    // Move adjacent for Melee preview
    sJaws.units[prey.id].x = 11.5;
    const yfSword = extractUnitCombatActions(sJaws, ruleset, yoke.id).find((a) => a.sourceId === "eq_sword")!;
    const meleeAfterJaws = buildCombatPreviewContext({
      state: sJaws,
      ruleset,
      attackerId: yoke.id,
      action: yfSword,
      targetUnitId: prey.id,
    });
    assert.equal(
      meleeAfterJaws.actionModifiers.some((m) => /Jaws of Iron/i.test(m.label) && m.value === 1),
      true,
      "Jaws of Iron hit grants +1D to Melee Attack against same target this Activation"
    );

    // .40 Bore Ring-Gun Coin Song
    const sRing = createBlankMatchState(ruleset);
    const greedShooter = addUnit(
      sRing,
      makeUnit({
        id: "gr_1",
        code: "GR1",
        name: "Greed Hunter",
        side: "south",
        loadout: {
          equipment: [{ id: "eq_40boreringgun", name: "40-Bore Ring Gun" }],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10 }
    );
    const ringTarget = addUnit(sRing, makeUnit({ id: "rt_1", code: "RT1", name: "Target", side: "north" }), { x: 15, y: 10 });
    activateUnit(sRing, greedShooter.id);
    const ringAct = extractUnitCombatActions(sRing, ruleset, greedShooter.id).find((a) => a.sourceId === "eq_40boreringgun")!;
    const shot1 = executeCombatSubAttack({
      state: sRing,
      ruleset,
      attackerId: greedShooter.id,
      action: ringAct,
      targetUnitId: ringTarget.id,
      subAttackIndex: 1,
      subAttackTotal: 2,
      manualActionDice: [4, 4],
    });
    sRing.activeActivation!.appliedTriggers.push(...(shot1.appliedActivationTriggerKeys ?? []));
    sRing.combatLog = [shot1.combatLogEntry];
    const shot2 = executeCombatSubAttack({
      state: sRing,
      ruleset,
      attackerId: greedShooter.id,
      action: ringAct,
      targetUnitId: ringTarget.id,
      subAttackIndex: 2,
      subAttackTotal: 2,
      manualActionDice: [5, 5],
    });
    assert.equal(
      shot2.unitDeltas.find((d) => d.unitId === greedShooter.id)?.markerDeltas.blessing,
      1,
      "40-Bore Ring Gun grants +1 BLESSING MARKER when both shots succeed"
    );

    // 4c. Pride passives: Wounded Pride, Proud Standard (11+ Crit), Prideful, Non Pavebo
    const sPride = createBlankMatchState(ruleset);
    sPride.rosters.south.faction = COURT_SIN_FACTION_IDS.pride;
    const pridePraetor = addUnit(
      sPride,
      makeUnit({
        id: "pp_1",
        code: "PP1",
        name: "Pride Praetor",
        side: "south",
        modelId: "md_praetor",
        factionId: COURT_SIN_FACTION_IDS.pride,
        keywords: ["THE COURT", "ELITE", "DEMONIC"],
        loadout: {
          equipment: [{ id: "eq_troopflag", name: "Troop Flag" }],
          abilities: [],
          upgrades: [{ id: "up_woundedpride", name: "Wounded Pride" }],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 10, y: 10, markers: { sin: 2 } }
    );
    const prideSorcerer = addUnit(
      sPride,
      makeUnit({
        id: "ps_1",
        code: "PS1",
        name: "Pride Sorcerer",
        side: "south",
        modelId: "md_sorcerer",
        factionId: COURT_SIN_FACTION_IDS.pride,
        keywords: ["THE COURT", "ELITE", "DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_goetic_burninginferno", name: "Burning Inferno" }],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 14, y: 10, markers: { sin: 3 } }
    );
    const prideYoke = addUnit(
      sPride,
      makeUnit({
        id: "py_1",
        code: "PY1",
        name: "Pride Yoke Fiend",
        side: "south",
        modelId: "md_yokefiend",
        factionId: COURT_SIN_FACTION_IDS.pride,
        keywords: ["THE COURT", "DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [{ id: "ab_prideful", name: "Prideful" }],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      }),
      { x: 20, y: 10, markers: { sin: 2 } }
    );
    const nonEliteAtk = addUnit(
      sPride,
      makeUnit({
        id: "ne_1",
        code: "NE1",
        name: "Trooper",
        side: "north",
        loadout: { equipment: [{ id: "eq_sword", name: "Sword/Axe" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 11.5, y: 10 }
    );
    const eliteAtk = addUnit(
      sPride,
      makeUnit({
        id: "el_1",
        code: "EL1",
        name: "Lieutenant",
        side: "north",
        keywords: ["ELITE"],
        loadout: { equipment: [{ id: "eq_sword", name: "Sword/Axe" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 21.5, y: 10 }
    );

    // Wounded Pride: reflects Blood onto non-ELITE attacker, NOT onto ELITE attacker
    const neSword = extractUnitCombatActions(sPride, ruleset, nonEliteAtk.id).find((a) => a.isMeleeAttack)!;
    const wpHit = executeCombatSubAttack({
      state: sPride,
      ruleset,
      attackerId: nonEliteAtk.id,
      action: neSword,
      targetUnitId: pridePraetor.id,
      manualActionDice: [5, 5],
      perTargetDecisions: { [pridePraetor.id]: { manualInjuryDice: [3, 2] } }, // Minor Hit -> 1 Blood
    });
    assert.equal(
      wpHit.unitDeltas.find((d) => d.unitId === nonEliteAtk.id)?.markerDeltas.blood,
      1,
      "Wounded Pride reflects Blood onto non-ELITE attacker"
    );
    sPride.units[eliteAtk.id].x = 10;
    sPride.units[eliteAtk.id].y = 11.5;
    const elSword = extractUnitCombatActions(sPride, ruleset, eliteAtk.id).find((a) => a.isMeleeAttack)!;
    const wpEliteHit = executeCombatSubAttack({
      state: sPride,
      ruleset,
      attackerId: eliteAtk.id,
      action: elSword,
      targetUnitId: pridePraetor.id,
      manualActionDice: [5, 5],
      perTargetDecisions: { [pridePraetor.id]: { manualInjuryDice: [3, 2] } },
    });
    assert.equal(
      wpEliteHit.unitDeltas.find((d) => d.unitId === eliteAtk.id)?.markerDeltas.blood ?? 0,
      0,
      "Wounded Pride does NOT reflect Blood onto ELITE attacker"
    );

    // Proud Standard: 11+ Crit while Troop Flag bearer is standing, 12+ when Down
    assert.equal(getSideCritThreshold(sPride, ruleset, "south", prideYoke, true, true), 11);
    sPride.units[pridePraetor.id].flags.push("down");
    assert.equal(getSideCritThreshold(sPride, ruleset, "south", prideYoke, true, true), 12);
    sPride.units[pridePraetor.id].flags = [];

    // Prideful: unmuzzled Pride Yoke Fiend gains NEGATE FEAR and cannot voluntarily Retreat
    assert.equal(
      resolveEffectiveUnitKeywords(sPride, catalog, COURT_SIN_FACTION_IDS.pride, prideYoke).has("NEGATE FEAR"),
      true,
      "Unmuzzled Pride Yoke Fiend gains NEGATE FEAR"
    );
    sPride.units[nonEliteAtk.id].x = 21.5;
    activateUnit(sPride, prideYoke.id);
    assert.equal(
      evaluateActivationEconomy(sPride, ruleset, prideYoke.id)!.retreatStatus.enabled,
      false,
      "Prideful blocks voluntary Retreat"
    );

    // Non Pavebo: Open terrain +2 Sin, blocked in Difficult terrain, excludes other Goetic Power donors
    const openHooks = evaluateStartOfActivationHooks(sPride, ruleset, pridePraetor.id);
    assert.equal(
      openHooks.some((h) => h.key === "non_pavebo" && h.markerDelta?.delta === 2),
      true,
      "Non Pavebo grants +2 Sin in Open terrain without Cover"
    );
    const difficultPatch: TerrainPiece = {
      id: "diff_1",
      label: "Mud",
      presetId: "difficult",
      floorZ: 0,
      blockingZ: 0,
      tags: ["difficult"],
      locked: false,
      points: [
        { x: 8, y: 8 },
        { x: 12, y: 8 },
        { x: 12, y: 12 },
        { x: 8, y: 12 },
      ],
    };
    sPride.terrain.push(difficultPatch);
    assert.equal(
      evaluateStartOfActivationHooks(sPride, ruleset, pridePraetor.id).some((h) => h.key === "non_pavebo"),
      false,
      "Non Pavebo does NOT trigger in Difficult terrain"
    );
    const prideDonors = getEligibleSinBatteries(sPride, ruleset, "south", prideSorcerer.id).map((d) => d.unitId);
    assert.equal(prideDonors.includes(prideSorcerer.id), true, "Non Pavebo allows own Sin");
    assert.equal(prideDonors.includes(prideYoke.id), true, "Non Pavebo allows non-Goetic DEMONIC donor");
    assert.equal(prideDonors.includes(pridePraetor.id), false, "Non Pavebo excludes other Goetic Power models");

    // 4d. Disturbing Presence (Goetic Warlock blocks opponent REGENERATE & Blood heal within 1")
    const sDisturb = createBlankMatchState(ruleset);
    const regenUnit = addUnit(
      sDisturb,
      makeUnit({
        id: "rg_1",
        code: "RG1",
        name: "Regen Fighter",
        side: "south",
        keywords: ["REGENERATE 1"],
      }),
      { x: 10, y: 10, markers: { blood: 2 } }
    );
    const warlock = addUnit(
      sDisturb,
      makeUnit({
        id: "gw_1",
        code: "GW1",
        name: "Goetic Warlock",
        side: "north",
        modelId: "md_goeticwarlock",
        base: { kind: "round", mm: 40 },
        loadout: { equipment: [], abilities: [{ id: "ab_disturbingpresence", name: "Disturbing Presence" }], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 11.8, y: 10 } // ~0.4" base-edge <= 1"
    );
    assert.equal(
      evaluateStartOfActivationHooks(sDisturb, ruleset, regenUnit.id).some((h) => h.key === "regenerate_blood"),
      false,
      "Disturbing Presence blocks opponent REGENERATE within 1\""
    );
    sDisturb.units[warlock.id].x = 15; // > 1"
    assert.equal(
      evaluateStartOfActivationHooks(sDisturb, ruleset, regenUnit.id).some((h) => h.key === "regenerate_blood"),
      true,
      "REGENERATE works normally when Goetic Warlock is >1\" away"
    );

    // 4e. Overindulgence (Gluttony mandatory max enemy Blood Marker spend when spending >= 1)
    const sGlut = createBlankMatchState(ruleset);
    sGlut.rosters.south.faction = COURT_SIN_FACTION_IDS.gluttony;
    const glutAtk = addUnit(
      sGlut,
      makeUnit({
        id: "gl_1",
        code: "GL1",
        name: "Gluttony Knight",
        side: "south",
        factionId: COURT_SIN_FACTION_IDS.gluttony,
        loadout: { equipment: [{ id: "eq_sword", name: "Sword/Axe" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 10, y: 10 }
    );
    const bloodiedEnemy = addUnit(
      sGlut,
      makeUnit({ id: "be_1", code: "BE1", name: "Bloodied Foe", side: "north" }),
      { x: 11.5, y: 10, markers: { blood: 4 } }
    );
    const glSword = extractUnitCombatActions(sGlut, ruleset, glutAtk.id).find((a) => a.isMeleeAttack)!;
    // Spending 1 Blood Marker -> Overindulgence forces spending ALL 4!
    const overSpendPlan = executeCombatSubAttack({
      state: sGlut,
      ruleset,
      attackerId: glutAtk.id,
      action: glSword,
      targetUnitId: bloodiedEnemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [bloodiedEnemy.id]: { extraBloodDiceSpent: 1, manualInjuryDice: [2, 2, 1, 1, 1, 1] } },
    });
    assert.equal(overSpendPlan.targetInjuries[0]?.injury.bloodSpentFromTarget, 4, "Overindulgence forces spending max (4) Blood when spending >= 1");

    // Spending 0 Blood Markers -> stays 0!
    const zeroSpendPlan = executeCombatSubAttack({
      state: sGlut,
      ruleset,
      attackerId: glutAtk.id,
      action: glSword,
      targetUnitId: bloodiedEnemy.id,
      manualActionDice: [4, 4],
      perTargetDecisions: { [bloodiedEnemy.id]: { extraBloodDiceSpent: 0, manualInjuryDice: [2, 2] } },
    });
    assert.equal(zeroSpendPlan.targetInjuries[0]?.injury.bloodSpentFromTarget, 0, "Overindulgence does not force spend when spending 0");

    // 4f. M5H completed Law of Hell (freed Wretched removed & excluded from Morale without src/engine edits) & Court meta-rules classified
    assert.equal(FULLY_SCRIPTED_IN_MATCH_IDS.has("ab_lawofhell"), true, "ab_lawofhell promoted in M5H without src/engine edits");
    for (const sid of ["rl_sinmarkers", "rl_goeticabilities", "rl_goeticspells", "rl_mortalsuffering", "rl_perversionofgodslaws", "rl_proudstandard", "rl_nonpavebo", "rl_overindulgence", "ab_prideful", "ab_disturbingpresence", "eq_ruinouspernach", "eq_jawsofiron", "eq_40boreringgun", "up_woundedpride"]) {
      assert.equal(COURT_SCRIPTED_IDS.includes(sid), true, `${sid} in COURT_SCRIPTED_IDS`);
    }
    assert.equal(COURT_CAMPAIGN_IDS.includes("rl_goeticpowers"), true);
  });

  it("5. Campaign 12-warband sweep logs updated ⚠ v0.1 reduction strictly below 253", () => {
    const campDir = path.join(process.cwd(), "tests", "fixtures", "campaign");
    if (!fs.existsSync(campDir)) return;
    const files = fs.readdirSync(campDir).filter((f) => /^warband_\d+\.json$/i.test(f)).sort();
    if (files.length === 0) return;

    let totalNotices = 0;
    for (const f of files) {
      const raw = fs.readFileSync(path.join(campDir, f), "utf8").replace(/^\uFEFF/, "");
      const parsed = parseTrenchCompanionWarband(raw, ruleset);
      assert.equal(parsed.ok, true, `${f} failed to parse`);
      totalNotices += parsed.warband!.unscriptedNoticeCount;
    }
    console.log(`[M5E.2 Campaign Sweep] Total ⚠ v0.1 notices across 12 warbands: 253 -> ${totalNotices}`);
    assert.ok(totalNotices < 253, `Expected 12-warband ⚠ v0.1 notices < 253, got ${totalNotices}`);

    // Verify 1-turn headless matchAction smoke with Banner of Desert Wind + Additional Arm
    const st = createBlankMatchState(ruleset);
    st.turn = 1;
    st.scenarioState = {
      phase: "activation",
      startingMoraleCount: { south: 1, north: 1 },
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
    };
    const southUnit = addUnit(st, makeUnit({ id: "su_1", code: "SU1", name: "Trooper", side: "south", move: 6 }), { x: 10, y: 10 });
    addUnit(
      st,
      makeUnit({
        id: "nu_1",
        code: "NU1",
        name: "Banner Carrier",
        side: "north",
        loadout: { equipment: [{ id: "eq_bannerofdesertwind", name: "Banner of Desert Wind" }], abilities: [], upgrades: [], advancements: [], injuries: [], keywords: [] },
      }),
      { x: 18, y: 10 }
    );
    const startRes = applyMatchAction(st, { type: "start_activation", side: "south", unitId: southUnit.id }, ruleset);
    assert.equal(startRes.ok, true);
    assert.equal(startRes.state.activeActivation?.moveAllowanceInches, 5, "matchActions start_activation applies Banner of Desert Wind -1\" Move");
  });
});
