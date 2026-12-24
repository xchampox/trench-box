import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, Side, UnitProfile } from "../src/engine/types";
import {
  applyMatchAction,
  buildAffectedTargetInjuryPreviews,
  buildCombatPreviewContext,
  computeUnitWeregildAndStats,
  COURT_SIN_FACTION_IDS,
  evaluateAttack,
  evaluateMove,
  executeCombatSubAttack,
  executeV1DivingCharge,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  formatBloodbathMixLabel,
  getOpponentSpendableSuccessRollPools,
  getTargetInjuryMarkerPool,
  listProvingGroundBenches,
  listSubfactionGrantedUnitAbilities,
  previewUnitSpecialActionRoll,
  resolveEffectiveUnitMoveCharacteristic,
  shouldHideUndeadFortitude,
  v1_0Ruleset,
} from "../src/rulesets/v1_0";
import { buildCustomBenchUnitProfile } from "../src/rulesets/v1_0/provingGrounds/shared";
import { computeDashPromptOdds } from "../src/ui/activationBar";
import {
  partitionCombatModifiers,
  renderModifierRowsHtml,
} from "../src/ui/combatModifierChips";
import { RightSidebar } from "../src/ui/rightSidebar";

function makeProfile(opts: {
  id: string;
  code: string;
  name: string;
  side: Side;
  modelId: string;
  factionId: string;
  equipmentIds?: string[];
  upgradeIds?: string[];
  abilityIds?: string[];
  advancementIds?: string[];
  baseMm?: number;
  move?: number;
}): UnitProfile {
  const baseProfile = buildCustomBenchUnitProfile(
    v1_0Ruleset,
    "m6h1_test",
    opts.side,
    1,
    {
      code: opts.code,
      name: opts.name,
      modelId: opts.modelId,
      factionId: opts.factionId,
      equipmentIds: opts.equipmentIds ?? [],
      upgradeIds: opts.upgradeIds ?? [],
      x: 10,
      y: 10,
    }
  );
  baseProfile.id = opts.id;
  if (opts.baseMm !== undefined) {
    baseProfile.base = { kind: "round", mm: opts.baseMm };
  }
  if (opts.move !== undefined) {
    baseProfile.move = opts.move;
  }
  if (opts.abilityIds && opts.abilityIds.length > 0) {
    for (const aid of opts.abilityIds) {
      const catAb = v1_0Ruleset.catalog.abilities[aid];
      if (!baseProfile.loadout!.abilities.some((a) => a.id === aid)) {
        baseProfile.loadout!.abilities.push({
          id: aid,
          name: catAb?.name ?? aid,
        });
      }
    }
  }
  if (opts.advancementIds && opts.advancementIds.length > 0) {
    baseProfile.loadout!.advancements = opts.advancementIds.map((id) => ({
      id,
      name: v1_0Ruleset.catalog.advancements[id]?.name ?? id,
    }));
  }
  return baseProfile;
}

function makeBoard(input: {
  southFaction?: string;
  northFaction?: string;
  units: Array<{
    profile: UnitProfile;
    x: number;
    y: number;
    z?: number;
    flags?: string[];
    markers?: Record<string, number>;
  }>;
  activeUnitId?: string;
}): MatchState {
  const state = createBlankMatchState(v1_0Ruleset);
  state.rosters.south.faction = input.southFaction ?? "";
  state.rosters.north.faction = input.northFaction ?? "";
  for (const u of input.units) {
    state.rosters[u.profile.side].profiles.push(u.profile);
    state.units[u.profile.id] = {
      x: u.x,
      y: u.y,
      z: u.z ?? 0,
      rot: 0,
      flags: [...(u.flags ?? [])],
      markers: { ...(u.markers ?? {}) },
      notes: "",
    };
  }
  if (input.activeUnitId) {
    const actProf = input.units.find((u) => u.profile.id === input.activeUnitId)?.profile;
    state.matchConfig = {
      scenarioId: "claim_no_mans_land",
      mode: "sandbox",
      seed: 42,
      controllers: { south: "human", north: "human" },
      terrainBuilderSide: "south",
      terrainEditedManually: true,
      provingGround: true,
    };
    state.scenarioState = {
      phase: "activation",
      dzRollOff: { southRoll: 6, northRoll: 2, chooserSide: "south", reason: "rolloff", resolved: true },
      deployment: {
        wave: "complete",
        nextSide: "south",
        firstStandardSide: "south",
        lastStandardPlacerSide: "north",
        infiltratorMode: "special",
        infiltratorBandInches: 8,
        placedOrderUnitIds: [],
      },
      startingMoraleCount: {
        south: state.rosters.south.profiles.length,
        north: state.rosters.north.profiles.length,
      },
      initiative: {
        turn: 1,
        standingCounts: {
          south: state.rosters.south.profiles.length,
          north: state.rosters.north.profiles.length,
        },
        tieBreakRoll: { south: 6, north: 2 },
        rawWinnerSide: "south",
        winnerSide: "south",
        morpheanMindAvailable: false,
        morpheanMindDecided: true,
        morpheanMindGivenBySide: null,
        morpheanMindLockedUnitId: null,
        pendingStartOfTurnTasks: [],
        decisionMade: true,
        firstActivationSide: actProf?.side ?? "south",
      },
      sideFirstActivationTaken: { south: false, north: false },
      activeDeedIds: [],
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
      winner: null,
    };
    state.activeActivation = {
      unitId: input.activeUnitId,
      side: actProf?.side ?? "south",
      beganActivationDown: Boolean(state.units[input.activeUnitId]?.flags.includes("down")),
      stoodUpFromDown: false,
      movementSlot: null,
      moveAllowanceInches: actProf?.move ?? 6,
      moveSpentInches: 0,
      dashAttempted: false,
      dashPassed: false,
      dashFailedEndPending: false,
      dashAllowanceInches: 0,
      dashSpentInches: 0,
      shootUsed: false,
      shootWasAssault: false,
      shootWasHeavy: false,
      fightUsed: false,
      fightWeaponsUsed: [],
      spellsCastIds: [],
      charmOfAcediaPending: false,
      taediumRiskyPending: false,
      divingChargeBonusPending: false,
      reloadEndPending: false,
      refereeOverride: false,
      appliedTriggers: [],
      declaredChargeTargetIds: [],
      activeDragMode: null,
    };
  }
  return state;
}

function renderRightSidebarDatasheetParts(state: MatchState, profile: UnitProfile) {
  const store = new EngineStore(v1_0Ruleset);
  store.replaceMatchState(state);
  const fakeSidebar = Object.create(RightSidebar.prototype) as {
    store: EngineStore;
    buildUnitDatasheetParts: (p: UnitProfile) => {
      combatProfileHtml: string;
      battlekitHtml: string;
      abilitiesHtml: string;
      keywordsHtml: string;
    };
  };
  fakeSidebar.store = store;
  return fakeSidebar.buildUnitDatasheetParts(profile);
}

describe("Milestone M6H.1: Court & Black Grail Proving Ground Audit + Infection Spend Parity", () => {
  it("1. Subfaction datasheet rows: Envious Fury, unmuzzled vs muzzled Lustful, variant Desecrated Saints & Great Hunger Desiccated Husk", () => {
    const cat = v1_0Ruleset.catalog;

    // A) Envy Hell Knight -> Envious Fury (scripted, unbadged)
    const envyHk = makeProfile({
      id: "s_ehk",
      code: "EHK",
      name: "Envy Hell Knight",
      side: "south",
      modelId: "md_hellknight",
      factionId: COURT_SIN_FACTION_IDS.envy,
      equipmentIds: ["eq_hellblade"],
    });
    const envyState = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.envy,
      units: [{ profile: envyHk, x: 10, y: 10 }],
    });
    const envyGranted = listSubfactionGrantedUnitAbilities(envyState, cat, envyHk);
    assert.ok(
      envyGranted.some((a) => a.id === "ab_enviousfury" && a.scripted),
      "Envy Hell Knight lists scripted Envious Fury"
    );
    const envyHtml = renderRightSidebarDatasheetParts(envyState, envyHk).abilitiesHtml;
    assert.ok(envyHtml.includes("Envious Fury"), "RightSidebar renders Envious Fury row");
    assert.ok(
      !envyHtml.includes('data-ds-row-id="ab_enviousfury" data-ds-subfaction-ability="true">\n          <button type="button" class="ds-item-toggle ds-kit-toggle" aria-expanded="false">\n            <span class="ds-chevron">▸</span>\n            <strong class="ds-item-name" title="Envious Fury">Envious Fury</strong>\n            <span class="unscripted-pill'),
      "Envious Fury is fully scripted and carries no ⚠ v0.1 badge"
    );

    // B) Unmuzzled Lust Yoke Fiend -> Lustful shown; muzzled -> hidden
    const lustYf = makeProfile({
      id: "s_lyf",
      code: "LYF",
      name: "Lust Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust,
      equipmentIds: ["eq_tortureinstrument"],
    });
    const muzzledLustYf = makeProfile({
      id: "s_lyf_m",
      code: "LYM",
      name: "Muzzled Lust Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.lust,
      equipmentIds: ["eq_tortureinstrument", "eq_restrainingmuzzle"],
    });
    const lustState = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.lust,
      units: [
        { profile: lustYf, x: 10, y: 10 },
        { profile: muzzledLustYf, x: 14, y: 10 },
      ],
    });
    const unmuzzledHtml = renderRightSidebarDatasheetParts(lustState, lustYf).abilitiesHtml;
    const muzzledHtml = renderRightSidebarDatasheetParts(lustState, muzzledLustYf).abilitiesHtml;
    assert.ok(unmuzzledHtml.includes("Lustful"), "Unmuzzled Lust Yoke Fiend displays Lustful");
    assert.ok(!muzzledHtml.includes("Lustful"), "Restraining Muzzle hides Lustful");

    // C) Unmuzzled Envy Yoke Fiend -> Envious shows honest ⚠ v0.1 badge
    const envyYf = makeProfile({
      id: "s_eyf",
      code: "EYF",
      name: "Envy Yoke Fiend",
      side: "south",
      modelId: "md_yokefiend",
      factionId: COURT_SIN_FACTION_IDS.envy,
    });
    const envyYfHtml = renderRightSidebarDatasheetParts(
      makeBoard({ southFaction: COURT_SIN_FACTION_IDS.envy, units: [{ profile: envyYf, x: 10, y: 10 }] }),
      envyYf
    ).abilitiesHtml;
    assert.ok(envyYfHtml.includes("Envious"), "Envy Yoke Fiend renders Envious");
    assert.ok(envyYfHtml.includes("⚠ v0.1"), "Unscripted Envious renders honest ⚠ v0.1 badge");

    // D) Variant Desecrated Saints hide replaced base Aura of Sin & show chair replacement
    const chairExpectations: Array<[string, string, boolean]> = [
      [COURT_SIN_FACTION_IDS.pride, "Oppressive Brilliance", true],
      [COURT_SIN_FACTION_IDS.greed, "Amass Wealth", true],
      [COURT_SIN_FACTION_IDS.lust, "Penetrating Gaze", true],
      [COURT_SIN_FACTION_IDS.envy, "Maw of Comparison", false],
      [COURT_SIN_FACTION_IDS.gluttony, "Leeching Presence", false],
      [COURT_SIN_FACTION_IDS.wrath, "Seething Heat", true],
      [COURT_SIN_FACTION_IDS.sloth, "Soporific Smog", true],
    ];
    for (const [fid, expectedName, expectedScripted] of chairExpectations) {
      const saint = makeProfile({
        id: `s_saint_${expectedName.replace(/\s+/g, "_")}`,
        code: "ST",
        name: "Desecrated Saint",
        side: "south",
        modelId: "md_desecratedsaint",
        factionId: fid,
        abilityIds: ["ab_auraofsin"],
      });
      const stBoard = makeBoard({ southFaction: fid, units: [{ profile: saint, x: 10, y: 10 }] });
      const html = renderRightSidebarDatasheetParts(stBoard, saint).abilitiesHtml;
      assert.ok(!html.includes('data-ds-row-id="ab_auraofsin"'), `${expectedName}: hides base Aura of Sin`);
      assert.ok(html.includes(expectedName), `${expectedName}: renders active chair replacement`);
      const granted = listSubfactionGrantedUnitAbilities(stBoard, cat, saint);
      const entry = granted.find((a) => a.name === expectedName);
      assert.equal(entry?.scripted, expectedScripted, `${expectedName}: scripted honesty matches`);
    }

    // E) Great Hunger Desiccated Husk hides Bodyguard and renders More Worm Than Man without duplicates
    const husk = makeProfile({
      id: "s_dh",
      code: "DH",
      name: "Desiccated Husk",
      side: "south",
      modelId: "md_corpseguard_husk",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      abilityIds: ["ab_bodyguard"],
    });
    const huskBoard = makeBoard({
      southFaction: "fc_cultoftheblackgrail_fv_thegreathunger",
      units: [{ profile: husk, x: 10, y: 10 }],
    });
    const huskHtml = renderRightSidebarDatasheetParts(huskBoard, husk).abilitiesHtml;
    assert.ok(!huskHtml.includes('data-ds-row-id="ab_bodyguard"'), "Desiccated Husk hides Bodyguard");
    assert.ok(huskHtml.includes("More Worm Than Man"), "Desiccated Husk shows More Worm Than Man");
    assert.equal(
      (huskHtml.match(/More Worm Than Man/g) ?? []).length,
      2, // title attr + inner text of a single row (no duplicate row)
      "More Worm Than Man renders once without duplicate rows"
    );

    // F) Wrath Pit Locust replaces base Insectile Stingers with FIRE variant
    const wrathLocust = makeProfile({
      id: "s_wpl",
      code: "WPL",
      name: "Wrath Pit Locust",
      side: "south",
      modelId: "md_pitlocust",
      factionId: COURT_SIN_FACTION_IDS.wrath,
    });
    const wrathBoard = makeBoard({
      southFaction: COURT_SIN_FACTION_IDS.wrath,
      units: [{ profile: wrathLocust, x: 10, y: 10 }],
    });
    const wrathHtml = renderRightSidebarDatasheetParts(wrathBoard, wrathLocust).abilitiesHtml;
    assert.ok(wrathHtml.includes("Insectile Stingers (Wrath)"), "Wrath Pit Locust reflects FIRE swap");
    assert.ok(!wrathHtml.includes('data-ds-row-id="ab_insectilestingers"'), "Base SHRAPNEL stingers row hidden");
  });

  it("2. Hellfly Host resolves 6\" FLY + hides Undead Fortitude & Black Grail catalog.json OCR scrub is clean", () => {
    const cat = v1_0Ruleset.catalog;

    // A) Grail Thrall, Dirge Bereaved, Great Hunger Ravenous with Hellfly Host -> 6" FLY & Undead Fortitude hidden
    const hellflyCases = [
      { id: "s_gt", code: "GT", modelId: "md_grailthrall", factionId: "fc_cultoftheblackgrail" },
      { id: "s_br", code: "BR", modelId: "md_grailthrall_bereaved", factionId: "fc_cultoftheblackgrail_fv_dirgeofthelosthegemon" },
      { id: "s_rv", code: "RV", modelId: "md_ravenous", factionId: "fc_cultoftheblackgrail_fv_thegreathunger" },
    ];
    for (const c of hellflyCases) {
      const unit = makeProfile({
        id: c.id,
        code: c.code,
        name: c.code,
        side: "south",
        modelId: c.modelId,
        factionId: c.factionId,
        upgradeIds: ["up_strain_hellflyhost"],
      });
      const board = makeBoard({ southFaction: c.factionId, units: [{ profile: unit, x: 10, y: 10 }], activeUnitId: unit.id });
      const metrics = computeUnitWeregildAndStats({ state: board, ruleset: v1_0Ruleset, factionId: c.factionId, profile: unit });
      assert.equal(metrics.move, 6, `${c.code} Hellfly Host resolves to 6" Move`);
      assert.equal(metrics.fly, true, `${c.code} Hellfly Host resolves FLYING`);
      assert.ok(metrics.keywords.includes("FLYING"), `${c.code} has FLYING keyword`);
      assert.equal(resolveEffectiveUnitMoveCharacteristic(unit, cat, board).effectiveMoveCharacteristicInches, 6);
      assert.equal(shouldHideUndeadFortitude(unit, cat), true);

      const moveEval = evaluateMove(board, unit.id, {
        ruleset: v1_0Ruleset,
        toPoseOverride: { x: 16, y: 10, z: 0 },
        intent: "move",
      });
      assert.equal(moveEval.effectiveMoveCharacteristicInches, 6, `${c.code} evaluateMove characteristic is 6"`);
      assert.equal(moveEval.standardAllowanceInches, 6, `${c.code} standard Move allowance is 6"`);
      assert.equal(moveEval.intentAllowed, true, `${c.code} Move intent allowed`);

      const ds = renderRightSidebarDatasheetParts(board, unit);
      assert.ok(ds.combatProfileHtml.includes('6" FLY'), `${c.code} RightSidebar Combat Profile displays 6" FLY`);
      assert.ok(
        !ds.abilitiesHtml.includes('data-ds-row-id="ab_undeadfortitude"') &&
          !ds.abilitiesHtml.includes(">Undead Fortitude<"),
        `${c.code} RightSidebar hides Undead Fortitude ability row`
      );
    }

    // B) Respect additive Unending Starvation (+1" -> 7" FLY) and Armour of the Fly (8" FLY)
    const starvedFly = makeProfile({
      id: "s_rv_starv",
      code: "RVS",
      name: "Starved Hellfly Ravenous",
      side: "south",
      modelId: "md_ravenous",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
      upgradeIds: ["up_strain_hellflyhost", "up_unendingstarvation"],
      move: 5, // simulate unbaked catalog baseline
    });
    assert.equal(
      resolveEffectiveUnitMoveCharacteristic(starvedFly, cat).effectiveMoveCharacteristicInches,
      7,
      "Hellfly Host (6\") + Unending Starvation (+1\") = 7\""
    );

    const armourFlyUnit = makeProfile({
      id: "s_afly",
      code: "AF",
      name: "Armour of the Fly",
      side: "south",
      modelId: "md_plagueknight",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_armourofthefly"],
      upgradeIds: ["up_strain_hellflyhost"],
      move: 6,
    });
    assert.equal(
      resolveEffectiveUnitMoveCharacteristic(armourFlyUnit, cat).effectiveMoveCharacteristicInches,
      8,
      "Armour of the Fly (8\") is never downgraded to 6\" by Hellfly Host"
    );

    // C) Proving Ground ?bench=black_grail_5d [BR] Bereaved has 6" FLY
    const bgBench = listProvingGroundBenches()
      .find((b) => b.id === "black_grail_5d")!
      .buildState();
    const brProfile = bgBench.rosters.south.profiles.find((p) => p.code === "BR")!;
    assert.equal(brProfile.move, 6, "Black Grail bench [BR] Bereaved resolves to 6\" Move");
    assert.equal(brProfile.fly, true, "Black Grail bench [BR] Bereaved resolves FLYING");

    // D) Black Grail catalog.json OCR keyword scrub verification
    assert.deepEqual(cat.models.md_lordoftumors.keywords, [
      "BLACK GRAIL",
      "ELITE",
      "FEAR",
      "LEADER",
      "NEGATE GAS",
      "STRONG",
      "TOUGH",
    ]);
    assert.deepEqual(cat.models.md_lordoftumors_hunger.keywords, [
      "BLACK GRAIL",
      "ELITE",
      "FEAR",
      "NEGATE GAS",
      "STRONG",
      "TOUGH",
    ]);
    assert.deepEqual(cat.models.md_corpseguard.keywords, [
      "BLACK GRAIL",
      "ELITE",
      "FEAR",
      "NEGATE GAS",
    ]);
    assert.deepEqual(cat.models.md_corpseguard_husk.keywords, [
      "BLACK GRAIL",
      "ELITE",
      "FEAR",
      "NEGATE GAS",
    ]);
    const grailModelIds = [
      "md_lordoftumors",
      "md_lordoftumors_hunger",
      "md_plagueknight",
      "md_plagueknight_butcherknight",
      "md_plagueknight_executor",
      "md_corpseguard",
      "md_corpseguard_husk",
      "md_grailthrall",
      "md_grailthrall_bereaved",
      "md_heraldofbeelzebub",
      "md_houndsoftheblackgrail",
      "md_amalgam",
      "md_matagothag",
      "md_ravenous",
      "md_grailthrall_cradle_hunger",
      "md_gregorigula",
    ];
    for (const mid of grailModelIds) {
      const kws = cat.models[mid]?.keywords ?? [];
      for (const kw of kws) {
        assert.ok(
          kw.length <= 24 && !/\b(SPREADS|WHIPWORMS|CHOSEN|VESTIGIAL|GD|LM|SPECIAL 8)\b/i.test(kw),
          `${mid} keyword "${kw}" has 0 OCR lore fragments`
        );
      }
    }
  });

  it("3. Crushing Blows is an exclusive alternative Fight choice (CLEAVE 2, 0 Off-Hand, triggers Beelzebub's Touch)", () => {
    const lot = makeProfile({
      id: "s_lot",
      code: "LT",
      name: "Lord of Tumours",
      side: "south",
      modelId: "md_lordoftumors",
      factionId: "fc_cultoftheblackgrail",
      equipmentIds: ["eq_beelzebubsaxe"],
    });
    const enemy = makeProfile({
      id: "n_y1",
      code: "Y1",
      name: "Yeoman",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
    });

    // Case A: Swinging Beelzebub's Axe first locks Crushing Blows out (never Off-Hand!)
    const boardAxeFirst = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      northFaction: "fc_principalityofnewantioch",
      units: [
        { profile: lot, x: 10, y: 10 },
        { profile: enemy, x: 12.0, y: 10 },
      ],
      activeUnitId: lot.id,
    });
    const initialFight = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(boardAxeFirst, v1_0Ruleset, lot.id),
      "fight"
    );
    const axeAct = initialFight.find((a) => a.sourceId === "eq_beelzebubsaxe")!;
    const crushAct = initialFight.find((a) => a.sourceId === "ab_crushingblows")!;
    assert.ok(axeAct.enabled && crushAct.enabled && !crushAct.isOffHand, "Both options enabled initially with 0 Off-Hand");
    assert.equal(crushAct.subAttackCount, 2, "Crushing Blows has CLEAVE 2 (2 sub-attacks)");

    // Commit Axe swing into activeActivation
    boardAxeFirst.activeActivation!.fightUsed = true;
    boardAxeFirst.activeActivation!.fightWeaponsUsed = [axeAct.slotKey];
    const postAxeFight = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(boardAxeFirst, v1_0Ruleset, lot.id),
      "fight"
    );
    const crushAfterAxe = postAxeFight.find((a) => a.sourceId === "ab_crushingblows")!;
    assert.equal(crushAfterAxe.enabled, false, "Crushing Blows is disabled after Beelzebub's Axe swings");
    assert.equal(crushAfterAxe.isOffHand, false, "Crushing Blows is never flagged Off-Hand");

    // Case B: Choosing Crushing Blows locks out Beelzebub's Axe, keeps full Melee (+4D, 0 Off-Hand) across 1/2 -> 2/2, and triggers Beelzebub's Touch
    const boardCrushFirst = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      northFaction: "fc_principalityofnewantioch",
      units: [
        { profile: lot, x: 10, y: 10 },
        { profile: enemy, x: 12.0, y: 10 },
      ],
      activeUnitId: lot.id,
    });
    const crushExec1 = executeCombatSubAttack({
      state: boardCrushFirst,
      ruleset: v1_0Ruleset,
      attackerId: lot.id,
      action: crushAct,
      targetUnitId: enemy.id,
      manualActionDice: [4, 4, 4, 4, 4, 4],
      perTargetDecisions: { [enemy.id]: { manualInjuryDice: [3, 3] } }, // 6 = Minor Hit (1 Blood + 1 Beelzebub's Touch Infection)
      subAttackIndex: 1,
      subAttackTotal: 2,
    });
    assert.equal(crushExec1.legal, true);
    assert.equal(crushExec1.nextSubAttackRecommended, true, "CLEAVE 2 recommends swing 2/2");
    const y1Delta = crushExec1.unitDeltas.find((d) => d.unitId === enemy.id)!;
    assert.equal(y1Delta.markerDeltas.blood, 1, "Crushing Blows Minor Hit places 1 Blood");
    assert.equal(y1Delta.markerDeltas.infection, 1, "Crushing Blows triggers Beelzebub's Touch (+1 extra Infection)");

    boardCrushFirst.activeActivation!.fightUsed = true;
    boardCrushFirst.activeActivation!.fightWeaponsUsed = [crushAct.slotKey];
    const duringCrush2 = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(boardCrushFirst, v1_0Ruleset, lot.id, {
        activeSequenceActionKey: crushAct.actionKey,
      }),
      "fight"
    );
    const axeDuringCrush = duringCrush2.find((a) => a.sourceId === "eq_beelzebubsaxe")!;
    const crush2 = duringCrush2.find((a) => a.sourceId === "ab_crushingblows")!;
    assert.equal(axeDuringCrush.enabled, false, "Equipped Melee Weapon locked once Crushing Blows chosen");
    assert.equal(crush2.enabled, true, "Crushing Blows remains enabled for swing 2/2");
    assert.equal(crush2.isOffHand, false, "Crushing Blows swing 2/2 has 0 Off-Hand penalty");
    const crush2Preview = evaluateAttack({
      state: boardCrushFirst,
      ruleset: v1_0Ruleset,
      attackerId: lot.id,
      action: crush2,
      targetUnitId: enemy.id,
      subAttackIndex: 1,
    })!;
    assert.ok(
      !crush2Preview.actionModifiers.some((m) => /off-hand/i.test(m.label)),
      "Zero Off-Hand penalty on Crushing Blows swing 2/2"
    );
  });

  it("4. Trample ACTION routes via ★ Actions (usable alongside Fight on Amalgam & Brazen Bull, no <=32mm cap)", () => {
    // A) Amalgam with 50mm Down enemy (proves no <=32mm cap!)
    const amalgam = makeProfile({
      id: "s_am",
      code: "AM",
      name: "Amalgam",
      side: "south",
      modelId: "md_amalgam",
      factionId: "fc_cultoftheblackgrail",
    });
    const largeDownEnemy = makeProfile({
      id: "n_big",
      code: "BIG",
      name: "Large Down Target (50mm)",
      side: "north",
      modelId: "md_mechanisedheavyinfantry",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_machinearmour"],
      baseMm: 50,
    });
    const boardAm = makeBoard({
      southFaction: "fc_cultoftheblackgrail",
      northFaction: "fc_principalityofnewantioch",
      units: [
        { profile: amalgam, x: 10, y: 10 },
        { profile: largeDownEnemy, x: 12.6, y: 10, flags: ["down"] },
      ],
      activeUnitId: amalgam.id,
    });

    // Excluded from 🗡 Fight menu; exposed under ★ Actions
    const amFightOnly = filterCombatActionsForMenuGroup(
      extractUnitCombatActions(boardAm, v1_0Ruleset, amalgam.id),
      "fight"
    );
    assert.ok(!amFightOnly.some((a) => a.isTrampleAction), "Trample is NOT listed in 🗡 Fight");
    const amSpecials = extractUnitSpecialActions(boardAm, v1_0Ruleset, amalgam.id);
    const amTrampleSp = amSpecials.find((s) => s.actionId === "trample")!;
    assert.ok(amTrampleSp && amTrampleSp.enabled && amTrampleSp.dispatchKind === "combat_trample");
    assert.ok(
      amTrampleSp.legalTargets.some((t) => t.unitId === largeDownEnemy.id),
      "Trample targets 50mm Down enemy (no <=32mm base cap)"
    );

    // Order 1: Trample ACTION first via declare_attack -> fightUsed stays FALSE, then Fight ACTION still succeeds!
    const amTrampleAct = extractUnitCombatActions(boardAm, v1_0Ruleset, amalgam.id).find((a) => a.isTrampleAction)!;
    const tramplePreview = evaluateAttack({
      state: boardAm,
      ruleset: v1_0Ruleset,
      attackerId: amalgam.id,
      action: amTrampleAct,
      targetUnitId: largeDownEnemy.id,
    })!;
    assert.equal(tramplePreview.legality.legal, true);
    assert.equal(
      tramplePreview.targetDefense?.netInjuryOnNormal.survivingArmourMod,
      0,
      "Trample IGNORE ARMOUR bypasses non-IMPERVIOUS armour"
    );

    const afterTrampleRes = applyMatchAction(
      boardAm,
      {
        type: "declare_attack",
        side: "south",
        unitId: amalgam.id,
        actionKey: amTrampleAct.actionKey,
        targetUnitId: largeDownEnemy.id,
      },
      v1_0Ruleset
    );
    assert.equal(afterTrampleRes.ok, true);
    assert.equal(
      afterTrampleRes.state.activeActivation?.fightUsed,
      false,
      "Trample ACTION does NOT consume fightUsed"
    );
    assert.ok(
      afterTrampleRes.state.activeActivation?.appliedTriggers.includes("special_action:trample"),
      "Trample ACTION records once-per-activation usage"
    );
    // Cannot Trample twice in same Activation
    const trampleSecondCheck = extractUnitSpecialActions(afterTrampleRes.state, v1_0Ruleset, amalgam.id).find(
      (s) => s.actionId === "trample"
    )!;
    assert.equal(trampleSecondCheck.enabled, false, "Trample cannot be used twice in one Activation");
    // Fight is STILL enabled!
    if (!afterTrampleRes.state.units[largeDownEnemy.id].flags.includes("ooa")) {
      const fightAfterTrample = filterCombatActionsForMenuGroup(
        extractUnitCombatActions(afterTrampleRes.state, v1_0Ruleset, amalgam.id),
        "fight"
      );
      assert.ok(fightAfterTrample.some((a) => a.enabled), "Amalgam can still Fight after Trample ACTION");
    }

    // Order 2: Brazen Bull takes Fight ACTION first -> Trample ACTION STILL enabled in ★ Actions!
    const bull = makeProfile({
      id: "s_bb",
      code: "BB",
      name: "Brazen Bull",
      side: "south",
      modelId: "md_brazenbull",
      factionId: "fc_ironsultanate",
      equipmentIds: ["eq_titanzulfiqar"],
    });
    const down40Enemy = makeProfile({
      id: "n_40",
      code: "E40",
      name: "Down 40mm Enemy",
      side: "north",
      modelId: "md_anointedheavyinfantry",
      factionId: "fc_hereticlegion",
      baseMm: 40,
    });
    const boardBull = makeBoard({
      southFaction: "fc_ironsultanate",
      northFaction: "fc_hereticlegion",
      units: [
        { profile: bull, x: 10, y: 10 },
        { profile: down40Enemy, x: 12.4, y: 10, flags: ["down"] },
      ],
      activeUnitId: bull.id,
    });
    // Simulate Brazen Bull already spent Fight ACTION
    boardBull.activeActivation!.fightUsed = true;
    boardBull.activeActivation!.fightWeaponsUsed = ["eq_titanzulfiqar#0_0"];
    const bullSpecials = extractUnitSpecialActions(boardBull, v1_0Ruleset, bull.id);
    const bullTrample = bullSpecials.find((s) => s.actionId === "trample")!;
    assert.equal(bullTrample.enabled, true, "Brazen Bull Trample ACTION remains enabled after Fight ACTION");
    assert.ok(
      bullTrample.legalTargets.some((t) => t.unitId === down40Enemy.id),
      "Brazen Bull Trample targets 40mm Down enemy"
    );

    // Proving Ground tour steps for Amalgam & Brazen Bull route via special_action: "trample"
    const benches = listProvingGroundBenches();
    const bgBenchSpec = benches.find((b) => b.id === "black_grail_5d")!;
    const isBenchSpec = benches.find((b) => b.id === "iron_sultanate_5e")!;
    const bgTrampleStep = bgBenchSpec.tourSteps.find((s) => s.id === "bg_amalgam_trample")!;
    assert.deepEqual(bgTrampleStep.kind, {
      type: "special_action",
      actionId: "trample",
      targetId: "pg_black_grail_5d_north_6",
    });
    const isTrampleStep = isBenchSpec.tourSteps.find((s) => s.id === "is_brazen_bull_trample")!;
    assert.deepEqual(isTrampleStep.kind, {
      type: "special_action",
      actionId: "trample",
      targetId: "pg_iron_sultanate_5e_north_5",
    });
    const isBench = isBenchSpec.buildState();
    assert.ok(
      extractUnitSpecialActions(isBench, v1_0Ruleset, isTrampleStep.actorId).some(
        (s) => s.actionId === "trample" && s.enabled
      )
    );
  });

  it("5. Separate Infection Marker spend (Success, Injury, mixed 2 Blood + 1 Infection Bloodbath, More Worm, Ruinous Masticating) & HIT/INJURY divider", () => {
    const cat = v1_0Ruleset.catalog;
    const attacker = makeProfile({
      id: "s_atk",
      code: "ATK",
      name: "Ravenous Attacker",
      side: "south",
      modelId: "md_ravenous",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
    });
    const target = makeProfile({
      id: "n_tgt",
      code: "TGT",
      name: "Infected Down Target",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      equipmentIds: ["eq_standardarmour"],
    });
    const board = makeBoard({
      southFaction: "fc_cultoftheblackgrail_fv_thegreathunger",
      northFaction: "fc_principalityofnewantioch",
      units: [
        { profile: attacker, x: 10, y: 10, markers: { blood: 2, infection: 2 } },
        { profile: target, x: 11.4, y: 10, flags: ["down"], markers: { blood: 2, infection: 2 } },
      ],
      activeUnitId: attacker.id,
    });
    const meleeAct = extractUnitCombatActions(board, v1_0Ruleset, attacker.id).find(
      (a) => a.isMeleeAttack
    )!;

    // A) Success Roll: spend 1 Infection independently of Blood (blood untouched, infection -1)
    const previewInf = evaluateAttack({
      state: board,
      ruleset: v1_0Ruleset,
      attackerId: attacker.id,
      action: meleeAct,
      targetUnitId: target.id,
      toggles: {
        attackerBloodSpentByOpponent: 0,
        attackerInfectionSpentByOpponent: 1,
      },
    })!;
    assert.ok(
      previewInf.actionModifiers.some((m) => m.label.includes("Infection") && m.value === -1),
      "Infection spend adds -1D modifier on Success Roll"
    );

    // B) Mixed 2 Blood + 1 Infection 3-marker Down Bloodbath + 1 extra Infection (+1 InjD)
    const downPool = getTargetInjuryMarkerPool(target, board.units[target.id], cat, 3, true);
    assert.equal(downPool.bloodbathAvailable, true);
    assert.equal(downPool.bloodForBloodbath, 2, "Bloodbath allocates Blood first (2 Blood)");
    assert.equal(downPool.infectionForBloodbath, 1, "Bloodbath allocates Infection for remainder (1 Infection)");
    assert.equal(downPool.maxExtraBloodDice, 0, "0 Blood remains for extra +1 InjD");
    assert.equal(downPool.maxExtraInfectionDice, 1, "1 Infection remains for extra +1 InjD");
    assert.equal(
      formatBloodbathMixLabel(downPool, 3, "3D6"),
      "Bloodbath (2🩸+1☣ → 3D6)",
      "Mixed Bloodbath displays exact 2🩸+1☣ → 3D6 label"
    );

    const execMixed = executeCombatSubAttack({
      state: board,
      ruleset: v1_0Ruleset,
      attackerId: attacker.id,
      action: meleeAct,
      targetUnitId: target.id,
      toggles: {
        attackerBloodSpentByOpponent: 0,
        attackerInfectionSpentByOpponent: 1,
      },
      manualActionDice: [6, 5, 4],
      perTargetModifiers: {
        [target.id]: {
          useBloodbath: true,
          spendTargetBlood: 0,
          spendTargetInfection: 1,
        },
      },
      perTargetDecisions: {
        [target.id]: {
          manualInjuryDice: [2, 2, 2, 1, 1], // 3D6 Bloodbath + 1D Down + 1D Infect = 5D6 keep 3 -> 6-1=5 Minor Hit (+1 Blood)
        },
      },
    });
    const atkDelta = execMixed.unitDeltas.find((d) => d.unitId === attacker.id)!;
    assert.equal(atkDelta.markerDeltas.blood ?? 0, 0, "Attacker Blood untouched when only Infection spent");
    assert.equal(atkDelta.markerDeltas.infection, -1, "Attacker Infection deducted by -1");
    const tgtDelta = execMixed.unitDeltas.find((d) => d.unitId === target.id)!;
    // Target had 2 Blood, 2 Infection: Bloodbath spent 2 Blood + 1 Infection, +1 extra Infection = -2 Blood, -2 Infection (+1 Blood from Minor Hit => net -1 Blood, -2 Infection)
    assert.equal(tgtDelta.markerDeltas.infection, -2, "Target spent 1 Infection for Bloodbath + 1 Infection for +1 InjD");
    assert.equal(tgtDelta.markerDeltas.blood, -1, "Target spent 2 Blood for Bloodbath and received +1 Blood from Minor Hit");

    // C) Dash & Stunt Infection spend parity
    const dashOdds0 = computeDashPromptOdds(board, v1_0Ruleset, attacker.id, {
      bloodSpentByOpponent: 0,
      infectionSpentByOpponent: 0,
    });
    const dashOddsInf = computeDashPromptOdds(board, v1_0Ruleset, attacker.id, {
      bloodSpentByOpponent: 0,
      infectionSpentByOpponent: 1,
    });
    assert.equal(dashOddsInf.diceMod, dashOdds0.diceMod - 1, "Dash applies -1D for Infection spend");

    const diveRes = executeV1DivingCharge(
      board,
      v1_0Ruleset,
      attacker.id,
      { dropInches: 3, landingPos: { x: 10.5, y: 10 }, landingZ: 0 },
      { bloodSpentByOpponent: 0, infectionSpentByOpponent: 1, manualActionDice: [5, 5, 5] }
    )!;
    assert.equal(diveRes.markerDeltas.infection, -1, "Stunt deducts -1 Infection independently");
    assert.equal(diveRes.markerDeltas.blood ?? 0, 0, "Stunt leaves Blood untouched when only Infection spent");

    // D) Ruinous Masticating blocks opponent Infection -1D on Melee Attacks when Great Hunger attacker has 2+ Infection
    board.units[attacker.id].flags.push("ruinous_masticating");
    const rmMeleePools = getOpponentSpendableSuccessRollPools({
      state: board,
      profile: attacker,
      uState: board.units[attacker.id],
      catalog: cat,
      isMeleeAttack: true,
    });
    assert.equal(rmMeleePools.infectionMax, 0, "Ruinous Masticating blocks Infection -1D on Melee with 2+ Infection");
    assert.equal(rmMeleePools.bloodMax, 2, "Ruinous Masticating still allows Blood -1D");
    const rmNonMeleePools = getOpponentSpendableSuccessRollPools({
      state: board,
      profile: attacker,
      uState: board.units[attacker.id],
      catalog: cat,
      isMeleeAttack: false,
    });
    assert.equal(rmNonMeleePools.infectionMax, 2, "Ruinous Masticating only blocks Melee Attacks");

    // E) More Worm Than Man blocks opponent Infection spend on Success Rolls & +1 InjD, still allows Bloodbath
    const husk = makeProfile({
      id: "s_dh2",
      code: "DH",
      name: "Desiccated Husk",
      side: "south",
      modelId: "md_corpseguard_husk",
      factionId: "fc_cultoftheblackgrail_fv_thegreathunger",
    });
    const huskBoard = makeBoard({
      southFaction: "fc_cultoftheblackgrail_fv_thegreathunger",
      units: [{ profile: husk, x: 10, y: 10, flags: ["down"], markers: { blood: 2, infection: 2 } }],
    });
    const huskSuccPools = getOpponentSpendableSuccessRollPools({
      state: huskBoard,
      profile: husk,
      uState: huskBoard.units[husk.id],
      catalog: cat,
      isMeleeAttack: true,
    });
    assert.equal(huskSuccPools.infectionMax, 0, "More Worm Than Man blocks opponent Infection on Success Rolls");
    const huskInjPool = getTargetInjuryMarkerPool(husk, huskBoard.units[husk.id], cat, 3, true);
    assert.equal(huskInjPool.bloodbathAvailable, true, "More Worm Than Man still allows mixed Bloodbath");
    assert.equal(huskInjPool.maxExtraInfectionDice, 0, "More Worm Than Man blocks Infection for +1 InjD");

    // F) Cockroach Vitality / Mendelist Chemicals blocks Blood +1 InjD while allowing Bloodbath & Infection +1 InjD
    const roachTarget = makeProfile({
      id: "n_roach",
      code: "RC",
      name: "Cockroach Target",
      side: "north",
      modelId: "md_yeoman",
      factionId: "fc_principalityofnewantioch",
      advancementIds: ["sk_cockroachvitality"],
    });
    const roachBoard = makeBoard({
      units: [{ profile: roachTarget, x: 10, y: 10, flags: ["down"], markers: { blood: 2, infection: 2 } }],
    });
    const roachPool = getTargetInjuryMarkerPool(roachTarget, roachBoard.units[roachTarget.id], cat, 3, false);
    assert.equal(roachPool.maxExtraBloodDice, 0, "Cockroach Vitality blocks Blood +1 InjD");
    assert.equal(roachPool.maxExtraInfectionDice, 2, "Cockroach Vitality still allows Infection +1 InjD");
    assert.equal(roachPool.bloodbathAvailable, true, "Cockroach Vitality still allows Bloodbath");

    // G) Special Action roll preview respects separate Infection spend
    const spOpt = extractUnitSpecialActions(board, v1_0Ruleset, attacker.id)[0];
    if (spOpt) {
      const spPrev = previewUnitSpecialActionRoll({
        state: board,
        ruleset: v1_0Ruleset,
        unitId: attacker.id,
        option: spOpt,
        attackerBloodSpentByOpponent: 0,
        attackerInfectionSpentByOpponent: 1,
      });
      assert.ok(Number.isFinite(spPrev.effectiveDiceMod));
    }

    // H) Crisp 🎯 HIT / 🩸 INJURY visual separator in both XcomHoverCard (card) and Bottom CombatPanel (bar)
    board.units[attacker.id].flags = [];
    const divPreview = buildCombatPreviewContext({
      state: board,
      ruleset: v1_0Ruleset,
      attackerId: attacker.id,
      action: meleeAct,
      targetUnitId: target.id,
      toggles: {
        attackerInfectionSpentByOpponent: 1,
      },
      perTargetModifiers: {
        [target.id]: { spendTargetInfection: 1 },
      },
    })!;
    const rows = buildAffectedTargetInjuryPreviews({
      state: board,
      ruleset: v1_0Ruleset,
      preview: divPreview,
      perTargetModifiers: { [target.id]: { spendTargetInfection: 1 } },
    });
    const partitioned = partitionCombatModifiers(divPreview, { activeTarget: rows[0] });
    assert.ok(partitioned.hitChips.length > 0 && partitioned.injuryChips.length > 0);
    assert.ok(
      partitioned.injuryChips.some((c) => c.label === "+1 Infect"),
      "Injury chips include +1 Infect pill"
    );

    const cardHtml = renderModifierRowsHtml(partitioned, { variant: "card" });
    const barHtml = renderModifierRowsHtml(partitioned, { variant: "bar" });
    assert.ok(
      cardHtml.includes('has-hit-divider') && cardHtml.includes('data-mod-divider="hit-injury"'),
      "XcomHoverCard modifier rows include horizontal HIT/INJURY divider marker"
    );
    assert.ok(
      barHtml.includes('<span class="xcom-mod-vsep" data-mod-divider="hit-injury" aria-hidden="true"></span>'),
      "Bottom CombatPanel bar modifier rows include vertical 1px HIT/INJURY divider"
    );

    // Verify CSS rules for both dividers exist in ordered stylesheets
    const hoverCss = fs.readFileSync(
      path.resolve("src/styles/07-combat-hover-loadout.css"),
      "utf8"
    );
    const barCss = fs.readFileSync(
      path.resolve("src/styles/11-bottom-combat-and-cards.css"),
      "utf8"
    );
    assert.ok(
      hoverCss.includes("border-top: 1px solid rgba(255, 255, 255, 0.12)"),
      "07-combat-hover-loadout.css defines 1px horizontal HIT/INJURY divider"
    );
    assert.ok(
      barCss.includes(".xcom-mod-vsep") && barCss.includes("height: 18px"),
      "11-bottom-combat-and-cards.css defines 1px vertical HIT/INJURY divider"
    );
  });
});
