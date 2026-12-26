import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collectCleanModeSuppressedObjectiveApertureIds,
  evaluateUnitDragPermission,
  formatDeploymentZonePillLabel,
} from "../src/engine/canvas";
import { computeCombinedAttackOdds, computeInjuryOdds } from "../src/engine/diceOdds";
import {
  buildScenarioCanvasOverlaySpec,
  deployUnitFromBench,
  getEligibleBenchUnitsForCurrentStep,
  initializeScenarioMatch,
  resolveDzChoiceAndStartDeployment,
  validateDeploymentPlacement,
} from "../src/engine/matchLoop";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type { MatchState, TerrainPiece, UnitProfile } from "../src/engine/types";
import {
  buildCombatPreviewContext,
  computeUnitWeregildAndStats,
  extractUnitCombatActions,
  getScenarioDescriptor,
  instantiateStarterWarbandPreset,
  isUnitUpgradePurchased,
  resolveAvailableUnitEntryUpgrades,
  v1_0Ruleset,
  validateWarbandRoster,
} from "../src/rulesets/v1_0";

function makeRectPoly(x: number, y: number, w: number, h: number) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeSimpleProfile(overrides: Partial<UnitProfile> & { id: string; code: string; name: string; side: "south" | "north" }): UnitProfile {
  return {
    unitType: overrides.name,
    base: { kind: "round", mm: 32 },
    silhouetteHeight: 1.5,
    move: 6,
    fly: false,
    keywords: [],
    auras: [],
    ...overrides,
  };
}

describe("M3 Pass 6C-1 — UX Polish, Upgrade Isolation, Unified Infiltrators & Strip Tough Odds", () => {
  it("preserves the 100% Blank Sandbox boot invariant (0 units, 0 terrain, matchConfig == null)", () => {
    const blank = createBlankMatchState(v1_0Ruleset);
    assert.equal(Object.keys(blank.units).length, 0);
    assert.equal(blank.terrain.length, 0);
    assert.equal(blank.rosters.south.profiles.length, 0);
    assert.equal(blank.rosters.north.profiles.length, 0);
    assert.equal(blank.matchConfig ?? null, null);
    assert.equal(blank.scenarioState ?? null, null);
  });

  describe("Deliverable 1: Unit-Entry Upgrade Isolation & Explicit Purchase State", () => {
    it("restricts Corpse Candles strictly to Hell Knight and Auxilia Sorcerer strictly to Sorcerer (no FEAR/LEADER keyword leakage)", () => {
      const sloth = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        "court_sloth_800",
        "south"
      );
      const pride = instantiateStarterWarbandPreset(
        v1_0Ruleset,
        "court_pride_800",
        "north"
      );

      const praetor = sloth.profiles.find((p) => p.modelId === "md_praetor");
      const sorcerer = sloth.profiles.find((p) => p.modelId === "md_sorcerer");
      const hellKnight = sloth.profiles.find((p) => p.modelId === "md_hellknight");
      assert.ok(praetor, "Expected Praetor in Sloth preset");
      assert.ok(sorcerer, "Expected Sorcerer in Sloth preset");
      assert.ok(hellKnight, "Expected Hell Knight in Sloth preset");

      // Available unit-entry upgrades must be strictly filtered by base model ID
      const praetorUpgIds = resolveAvailableUnitEntryUpgrades(
        v1_0Ruleset.catalog,
        sloth.faction,
        praetor
      ).map((u) => u.def.id);
      const sorcererUpgIds = resolveAvailableUnitEntryUpgrades(
        v1_0Ruleset.catalog,
        sloth.faction,
        sorcerer
      ).map((u) => u.def.id);
      const hkUpgIds = resolveAvailableUnitEntryUpgrades(
        v1_0Ruleset.catalog,
        sloth.faction,
        hellKnight
      ).map((u) => u.def.id);

      assert.equal(
        praetorUpgIds.includes("ab_corpsecandles"),
        false,
        "Corpse Candles must NEVER appear on Praetor"
      );
      assert.equal(
        praetorUpgIds.includes("ab_auxiliasorcerer"),
        false,
        "Auxilia Sorcerer must NEVER appear on Praetor"
      );
      assert.equal(
        sorcererUpgIds.includes("ab_corpsecandles"),
        false,
        "Corpse Candles must NEVER appear on Sorcerer"
      );
      assert.equal(
        sorcererUpgIds.includes("ab_auxiliasorcerer"),
        true,
        "Auxilia Sorcerer must be available on Sorcerer"
      );
      assert.equal(
        hkUpgIds.includes("ab_corpsecandles"),
        true,
        "Corpse Candles must be available on Hell Knight"
      );
      assert.equal(
        hkUpgIds.includes("ab_auxiliasorcerer"),
        false,
        "Auxilia Sorcerer must NEVER appear on Hell Knight"
      );

      const prideSorcerer = pride.profiles.find((p) => p.modelId === "md_sorcerer");
      assert.ok(prideSorcerer, "Expected Sorcerer in Pride preset");

      // Innate FEAR / LEADER must NEVER trigger phantom isUnitUpgradePurchased === true
      assert.equal(
        isUnitUpgradePurchased(praetor, "ab_corpsecandles", v1_0Ruleset.catalog),
        false,
        "Praetor with innate FEAR must not auto-check Corpse Candles"
      );
      assert.equal(
        isUnitUpgradePurchased(praetor, "ab_auxiliasorcerer", v1_0Ruleset.catalog),
        false,
        "Praetor with innate LEADER must not auto-check Auxilia Sorcerer"
      );
      assert.equal(
        isUnitUpgradePurchased(sorcerer, "ab_corpsecandles", v1_0Ruleset.catalog),
        false,
        "Sorcerer with innate FEAR must not auto-check Corpse Candles"
      );
      assert.equal(
        isUnitUpgradePurchased(sorcerer, "ab_auxiliasorcerer", v1_0Ruleset.catalog),
        false,
        "Unpurchased Sloth Sorcerer must not auto-check Auxilia Sorcerer"
      );
      assert.equal(
        isUnitUpgradePurchased(
          { ...sorcerer, purchasedUpgrades: ["ab_auxiliasorcerer"] },
          "ab_auxiliasorcerer",
          v1_0Ruleset.catalog
        ),
        true,
        "Explicitly purchasing Auxilia Sorcerer on Sorcerer must register as purchased"
      );
      assert.equal(
        isUnitUpgradePurchased(prideSorcerer, "ab_auxiliasorcerer", v1_0Ruleset.catalog),
        false,
        "Unpurchased Pride Sorcerer must not auto-check Auxilia Sorcerer"
      );
      assert.equal(
        isUnitUpgradePurchased(
          { ...prideSorcerer, keywords: [...prideSorcerer.keywords, "LEADER", "FEAR"] },
          "ab_auxiliasorcerer",
          v1_0Ruleset.catalog
        ),
        false,
        "Innate/added LEADER keyword alone must not auto-check Auxilia Sorcerer without explicit purchase"
      );

      // Explicit purchase on Hell Knight works and adds +5D cleanly
      const state = createBlankMatchState(v1_0Ruleset);
      const hkBefore = computeUnitWeregildAndStats({
        state,
        ruleset: v1_0Ruleset,
        factionId: sloth.faction,
        profile: { ...hellKnight, purchasedUpgrades: [] },
      });
      const hkPurchased: UnitProfile = {
        ...hellKnight,
        purchasedUpgrades: ["ab_corpsecandles"],
      };
      assert.equal(
        isUnitUpgradePurchased(hkPurchased, "ab_corpsecandles", v1_0Ruleset.catalog),
        true
      );
      const hkAfter = computeUnitWeregildAndStats({
        state,
        ruleset: v1_0Ruleset,
        factionId: sloth.faction,
        profile: hkPurchased,
      });
      assert.equal(
        hkAfter.costDucats - hkBefore.costDucats,
        5,
        "Explicitly purchasing Corpse Candles on Hell Knight should add exactly +5D"
      );

      // Verify Court Sloth & Court Pride 800D presets remain 100% legal without phantom +5D charges
      const slothRep = validateWarbandRoster({
        ruleset: v1_0Ruleset,
        factionId: sloth.faction,
        profiles: sloth.profiles,
      });
      const prideRep = validateWarbandRoster({
        ruleset: v1_0Ruleset,
        factionId: pride.faction,
        profiles: pride.profiles,
      });
      assert.equal(slothRep.valid, true, `Sloth violations: ${slothRep.rosterViolations.join("; ")}`);
      assert.ok(slothRep.totalDucats <= 800, `Sloth Ducats ${slothRep.totalDucats} > 800`);
      assert.ok(slothRep.totalGlory <= 6, `Sloth Glory ${slothRep.totalGlory} > 6`);
      assert.equal(prideRep.valid, true, `Pride violations: ${prideRep.rosterViolations.join("; ")}`);
      assert.ok(prideRep.totalDucats <= 800, `Pride Ducats ${prideRep.totalDucats} > 800`);
      assert.ok(prideRep.totalGlory <= 6, `Pride Glory ${prideRep.totalGlory} > 6`);
    });

    it("restricts Light Skirmishers strictly to Azeb and Hellfire Spit strictly to Wrath Pit Locust", () => {
      const azeb = makeSimpleProfile({
        id: "u_azeb",
        code: "AZ1",
        name: "Azeb",
        side: "south",
        modelId: "md_azeb",
        keywords: ["SKIRMISHER"],
      });
      const janissary = makeSimpleProfile({
        id: "u_jan",
        code: "JN1",
        name: "Janissary",
        side: "south",
        modelId: "md_janissary",
        keywords: ["SKIRMISHER"],
      });
      assert.equal(
        resolveAvailableUnitEntryUpgrades(v1_0Ruleset.catalog, "fc_ironsultanate", azeb).some(
          (u) => u.def.id === "ab_lightskirmishers"
        ),
        true
      );
      assert.equal(
        resolveAvailableUnitEntryUpgrades(v1_0Ruleset.catalog, "fc_ironsultanate", janissary).some(
          (u) => u.def.id === "ab_lightskirmishers"
        ),
        false
      );
      // Keyword SKIRMISHER alone must NOT mark Light Skirmishers as purchased
      assert.equal(
        isUnitUpgradePurchased(azeb, "ab_lightskirmishers", v1_0Ruleset.catalog),
        false
      );
    });
  });

  describe("Deliverable 2: Two-Stage INFILTRATOR Deploy-Last Queue, DZ Ownership Labels & Guide Lines", () => {
    it("holds INFILTRATOR units until all non-Infiltrators on both sides deploy (Rulebook pp. 26 & 77), then deploys them up to +6\" outside own DZ", () => {
      const descriptor = getScenarioDescriptor("claim_no_mans_land");
      const draft = createBlankMatchState(v1_0Ruleset);
      const sReg = makeSimpleProfile({
        id: "s_reg",
        code: "S1",
        name: "South Trooper",
        side: "south",
      });
      const sInfil = makeSimpleProfile({
        id: "s_infil",
        code: "SI1",
        name: "South Assassin",
        side: "south",
        keywords: ["INFILTRATOR"],
      });
      const nReg = makeSimpleProfile({
        id: "n_reg",
        code: "N1",
        name: "North Trooper",
        side: "north",
      });

      initializeScenarioMatch(draft, v1_0Ruleset, descriptor, {
        board: { width: 36, height: 36 },
        matchConfig: {
          scenarioId: "claim_no_mans_land",
          scenarioName: descriptor.name,
          archetype: "no_mans_land",
          symmetry: "rotational_180",
          seed: 42,
          controllers: { south: "human", north: "ai" },
        },
        terrain: [],
        deploymentZones: [
          {
            id: "dz_south",
            side: "south",
            label: 'South Deployment (6")',
            points: makeRectPoly(0, 0, 36, 6),
          },
          {
            id: "dz_north",
            side: "north",
            label: 'North Deployment (6")',
            points: makeRectPoly(0, 30, 36, 6),
          },
        ],
        scenarioMarkers: [],
        southRoster: {
          name: "Court — Sloth (800D / 6G)",
          profiles: [sReg, sInfil],
        },
        northRoster: {
          name: "New Antioch — Alba (800D / 6G)",
          profiles: [nReg],
        },
      });
      resolveDzChoiceAndStartDeployment(draft, v1_0Ruleset, descriptor);

      // South has 2 models > North 1 model, so South deploys first (Stage 1: non-Infiltrators only!)
      const step1 = getEligibleBenchUnitsForCurrentStep(
        draft,
        v1_0Ruleset,
        descriptor
      );
      assert.ok(step1);
      assert.equal(step1.side, "south");
      assert.equal(step1.wave, "standard");
      assert.equal(
        step1.units.some((u) => u.id === "s_infil"),
        false,
        "INFILTRATOR must be held back until all non-Infiltrators on both sides deploy"
      );
      assert.equal(
        step1.units.some((u) => u.id === "s_reg"),
        true,
        "Standard model must be eligible in Stage 1"
      );

      // Attempting to deploy INFILTRATOR during Stage 1 must be rejected
      const earlyInfilCheck = validateDeploymentPlacement(
        draft,
        v1_0Ruleset,
        descriptor,
        {
          unitId: "s_infil",
          x: 18,
          y: 11.0,
          useNormalFallback: true,
        }
      );
      assert.equal(earlyInfilCheck.ok, false);

      // +6" guide line shows ONLY when Infiltrator is armed/hovered/selected, not for regular unit
      const overlayReg = buildScenarioCanvasOverlaySpec(
        draft,
        v1_0Ruleset,
        descriptor,
        {
          kind: "deploy_unit",
          unitId: "s_reg",
          side: "south",
          allowInfiltrateBand: false,
        },
        { x: 18, y: 5.5 }
      );
      assert.equal(
        overlayReg?.guideLines.length,
        0,
        "Regular unit should not display +6\" Infiltrator guide line"
      );
      const overlayInfilHover = buildScenarioCanvasOverlaySpec(
        draft,
        v1_0Ruleset,
        descriptor,
        {
          kind: "deploy_unit",
          unitId: "s_reg",
          side: "south",
          allowInfiltrateBand: false,
        },
        { x: 18, y: 11.0 },
        { hoveredDeployUnitId: "s_infil" }
      );
      assert.equal(
        overlayInfilHover?.guideLines.length,
        1,
        "Hovering an INFILTRATOR chip must show its side's +6\" Infiltrator boundary line"
      );
      assert.equal(overlayInfilHover?.guideLines[0].side, "south");

      // Deploy all non-Infiltrators first (s_reg, then n_reg)
      assert.equal(
        deployUnitFromBench(draft, v1_0Ruleset, descriptor, {
          unitId: "s_reg",
          x: 12,
          y: 3.0,
        }).ok,
        true
      );
      assert.equal(
        deployUnitFromBench(draft, v1_0Ruleset, descriptor, {
          unitId: "n_reg",
          x: 12,
          y: 33.0,
        }).ok,
        true
      );

      // Now Stage 2 (infiltrator wave) activates for South (opponent of North who placed the final non-Infiltrator)
      const stepInfil = getEligibleBenchUnitsForCurrentStep(
        draft,
        v1_0Ruleset,
        descriptor
      );
      assert.ok(stepInfil);
      assert.equal(stepInfil.wave, "infiltrator");
      assert.equal(stepInfil.side, "south");
      assert.equal(stepInfil.units[0]?.id, "s_infil");

      // Deploy INFILTRATOR in Stage 2 at y = 11.0" (5" past 6" DZ edge, within +6" band)
      const legalCheck = validateDeploymentPlacement(
        draft,
        v1_0Ruleset,
        descriptor,
        {
          unitId: "s_infil",
          x: 18,
          y: 11.0,
          useNormalFallback: true,
        }
      );
      assert.equal(
        legalCheck.ok,
        true,
        legalCheck.ok ? "" : `Expected legal +6" Stage 2 deploy, got: ${legalCheck.reason}`
      );

      // Past +6" band (y = 13.0") must still be rejected
      const tooFarCheck = validateDeploymentPlacement(
        draft,
        v1_0Ruleset,
        descriptor,
        {
          unitId: "s_infil",
          x: 18,
          y: 13.0,
          useNormalFallback: true,
        }
      );
      assert.equal(tooFarCheck.ok, false);

      // DZ ownership pill label includes warband name + controller during deployment
      const southDzPill = formatDeploymentZonePillLabel(
        draft.deploymentZones[0],
        draft
      );
      assert.match(southDzPill, /South Deployment/i);
      assert.match(southDzPill, /Court — Sloth/i);
      assert.match(southDzPill, /Human/i);
      const northDzPill = formatDeploymentZonePillLabel(
        draft.deploymentZones[1],
        draft
      );
      assert.match(northDzPill, /New Antioch — Alba/i);
      assert.match(northDzPill, /\(Bot\)/i);
      assert.doesNotMatch(northDzPill, /\(AI\)/i);

      const placed = deployUnitFromBench(draft, v1_0Ruleset, descriptor, {
        unitId: "s_infil",
        x: 18,
        y: 11.0,
        useNormalFallback: true,
      });
      assert.equal(placed.ok, true);
      assert.ok(draft.units["s_infil"], "Infiltrator must now be placed on board");
      assert.ok(draft.units["s_reg"], "Standard model was placed before Infiltrator");
    });
  });

  describe("Deliverable 3: Unactivated Move Lock, Auto-Select, Targeting Escape & Clean Aperture Cap", () => {
    it("blocks dragging unactivated models in match activation phase unless Override is ON or unit is active/Fireteam partner", () => {
      const state = createBlankMatchState(v1_0Ruleset);
      state.matchConfig = {
        scenarioId: "claim_no_mans_land",
        scenarioName: "Scenario 1: Claim No Man's Land",
        archetype: "no_mans_land",
        symmetry: "rotational_180",
        seed: 7,
      };
      state.scenarioState = {
        phase: "activation",
        startingMoraleCount: { south: 2, north: 2 },
        activeDeedIds: [],
        claimedDeeds: {},
        turnMeleeKillsByUnit: {},
        turnHistory: [],
        winner: null,
      };

      // No activeActivation yet -> unactivated model blocked even in moveCapMode === "free"
      const blockedIdle = evaluateUnitDragPermission({
        unitId: "u_south_1",
        state,
        refereeOverride: false,
        forcedMoveActive: false,
        moveCapMode: "free",
      });
      assert.equal(blockedIdle.allowed, false);
      assert.match(blockedIdle.reason ?? "", /Activate this model first/i);

      // Toggling Override ON unlocks unactivated drag immediately
      const allowedOverride = evaluateUnitDragPermission({
        unitId: "u_south_1",
        state,
        refereeOverride: true,
        forcedMoveActive: false,
        moveCapMode: "clamp",
      });
      assert.equal(allowedOverride.allowed, true);

      // Active unit & Fireteam partner are allowed while other units remain blocked
      state.activeActivation = {
        unitId: "u_south_1",
        fireteamPartnerId: "u_south_2",
        turn: 1,
        downDecision: "not_needed",
        moveAllowanceInches: 6,
        moveUsedInches: 0,
        dashAllowanceInches: 6,
        dashUsedInches: 0,
        movementSlot: null,
        activeDragMode: "idle",
        dashAttempted: false,
        dashPassed: false,
        dashFailedEndPending: false,
        shootUsed: false,
        fightUsed: false,
        spellsCastIds: [],
        taediumRiskyPending: false,
        appliedTriggers: [],
        refereeOverride: false,
      };

      assert.equal(
        evaluateUnitDragPermission({
          unitId: "u_south_1",
          state,
          refereeOverride: false,
          forcedMoveActive: false,
          moveCapMode: "clamp",
        }).allowed,
        true
      );
      assert.equal(
        evaluateUnitDragPermission({
          unitId: "u_south_2",
          state,
          refereeOverride: false,
          forcedMoveActive: false,
          moveCapMode: "clamp",
        }).allowed,
        true
      );
      assert.equal(
        evaluateUnitDragPermission({
          unitId: "u_north_1",
          state,
          refereeOverride: false,
          forcedMoveActive: false,
          moveCapMode: "free",
        }).allowed,
        false
      );

      // Blank Sandbox (matchConfig == null) remains freely draggable when no activation is active
      const sandbox = createBlankMatchState(v1_0Ruleset);
      assert.equal(
        evaluateUnitDragPermission({
          unitId: "any_unit",
          state: sandbox,
          refereeOverride: false,
          forcedMoveActive: false,
          moveCapMode: "clamp",
        }).allowed,
        true
      );
    });

    it("auto-selects newly activated unit and auto-clears combatTargeting when activation ends or phase changes", () => {
      const store = new EngineStore(v1_0Ruleset);
      store.clearTable();
      const u1Id = store.spawnUnit({
        side: "south",
        base: { kind: "round", mm: 32 },
        silhouetteHeight: 1.5,
        code: "S1",
        name: "Trooper 1",
        x: 10,
        y: 10,
      });
      const u2Id = store.spawnUnit({
        side: "north",
        base: { kind: "round", mm: 32 },
        silhouetteHeight: 1.5,
        code: "N1",
        name: "Enemy 1",
        x: 20,
        y: 10,
      });

      store.selectUnit(u2Id);
      const seqBefore = store.getSelectionFocusSeq();

      store.startUnitActivation({
        unitId: u1Id,
        moveAllowanceInches: 6,
        dashAllowanceInches: 6,
      });
      assert.deepEqual(store.getSelection(), { kind: "unit", id: u1Id });
      assert.ok(
        store.getSelectionFocusSeq() > seqBefore,
        "Starting activation must focus RightSidebar onto the acting unit"
      );

      store.setCombatTargeting({
        attackerId: u1Id,
        actionKey: "test_wpn",
        mode: "shoot",
      });
      assert.ok(store.getCombatTargeting());

      // Ending activation must automatically clear Combat Targeting mode
      store.endUnitActivation({ unitId: u1Id });
      assert.equal(
        store.getCombatTargeting(),
        null,
        "Ending activation must automatically exit Targeting Mode"
      );
    });

    it("caps compound-ruin aperture micro-pills to <= 3 within 2.5\" of an occupied Objective unit in Clean label mode", () => {
      const state: MatchState = createBlankMatchState(v1_0Ruleset);
      state.scenarioMarkers = [
        {
          id: "obj_1",
          label: "Objective 1",
          kind: "objective",
          x: 18,
          y: 18,
          z: 0,
          controlledBy: "south",
        },
      ];
      state.rosters.south.profiles = [
        makeSimpleProfile({
          id: "u_holder",
          code: "S1",
          name: "Holder",
          side: "south",
        }),
      ];
      state.units["u_holder"] = {
        x: 18,
        y: 18,
        z: 0,
        rot: 0,
        markers: {},
        flags: [],
      };

      const makeAperture = (
        id: string,
        label: string,
        role: "window" | "doorway" | "breach",
        cx: number,
        cy: number
      ): TerrainPiece => ({
        id,
        label,
        presetId: "low_wall",
        compoundId: "ruin_obj_1",
        partRole: role,
        floorZ: 0,
        blockingZ: role === "window" ? 1 : 0,
        tags: role === "window" ? ["cover", "window"] : ["doorway"],
        locked: true,
        points: makeRectPoly(cx - 0.5, cy - 0.15, 1.0, 0.3),
      });

      const terrain: TerrainPiece[] = [
        makeAperture("ap_1", "Breach", "breach", 18.0, 19.2),
        makeAperture("ap_2", "Doorway", "doorway", 19.2, 18.0),
        makeAperture("ap_3", "Window N", "window", 17.0, 19.0),
        makeAperture("ap_4", "Window S", "window", 18.0, 16.8),
        makeAperture("ap_5", "Window W", "window", 16.5, 18.0),
      ];

      const suppressedClean = collectCleanModeSuppressedObjectiveApertureIds(
        terrain,
        state,
        "clean"
      );
      assert.equal(
        terrain.length - suppressedClean.size,
        3,
        "Clean mode must cap nearby aperture micro-pills to at most 3"
      );

      const suppressedFull = collectCleanModeSuppressedObjectiveApertureIds(
        terrain,
        state,
        "full"
      );
      assert.equal(
        suppressedFull.size,
        0,
        "Full label mode must not suppress aperture pills"
      );
    });
  });

  describe("Deliverable 4: Strip Tough % Probability Calculation", () => {
    it("reports exact stripToughProb (> 0) against an unspent-TOUGH target while outOfActionProb remains 0", () => {
      // Pure 2D6 flat 0 Injury Roll:
      // 9..12 on 2D6 = 4+3+2+1 = 10 / 36
      // 7..8 on 2D6 = 6+5 = 11 / 36
      const injTough = computeInjuryOdds({
        rulesetDice: v1_0Ruleset.dice,
        keepCount: 2,
        injuryDiceMod: 0,
        netFlatMod: 0,
        hasUnspentTough: true,
      });

      assert.equal(injTough.outOfActionProb, 0, "Unspent TOUGH converts OoA to Down so OoA must be 0");
      assert.ok(
        Math.abs(injTough.stripToughProb - 10 / 36) < 1e-9,
        `Expected stripToughProb = 10/36, got ${injTough.stripToughProb}`
      );
      assert.ok(
        Math.abs(injTough.regularDownProb - 11 / 36) < 1e-9,
        `Expected regularDownProb = 11/36, got ${injTough.regularDownProb}`
      );
      assert.ok(
        Math.abs(injTough.downProb - (injTough.regularDownProb + injTough.stripToughProb)) < 1e-9,
        "Total Down probability must equal regularDownProb (7-8) + stripToughProb (9+)"
      );

      // Combined Attack Odds (2D6 Hit 7+ = 21/36, Crit 12 = 1/36, Normal 7..11 = 20/36)
      const combined = computeCombinedAttackOdds({
        action: {
          rulesetDice: v1_0Ruleset.dice,
          diceMod: 0,
        },
        injuryOnNormalHit: {
          rulesetDice: v1_0Ruleset.dice,
          keepCount: 2,
          injuryDiceMod: 0,
          netFlatMod: 0,
          hasUnspentTough: true,
        },
      });
      assert.equal(combined.outOfActionProb, 0);
      assert.ok(combined.stripToughProb > 0.15, "Combined stripToughProb must be > 0");
      assert.ok(combined.regularDownProb > 0.15, "Combined regularDownProb must be > 0");
      assert.ok(
        Math.abs(combined.downProb - (combined.regularDownProb + combined.stripToughProb)) < 1e-9
      );

      // End-to-end combatRules preview against a live TOUGH Praetor (unspent vs tough_spent)
      const state = createBlankMatchState(v1_0Ruleset);
      const sloth = instantiateStarterWarbandPreset(v1_0Ruleset, "court_sloth_800", "south");
      const pride = instantiateStarterWarbandPreset(v1_0Ruleset, "court_pride_800", "north");
      const shooter = sloth.profiles.find((p) => p.modelId === "md_hellknight")!;
      const toughTarget = pride.profiles.find((p) => p.modelId === "md_praetor")!;
      state.rosters.south = { name: sloth.name, faction: sloth.faction, profiles: [shooter] };
      state.rosters.north = { name: pride.name, faction: pride.faction, profiles: [toughTarget] };
      state.units[shooter.id] = { x: 10, y: 10, z: 0, rot: 0, markers: {}, flags: [] };
      state.units[toughTarget.id] = { x: 18, y: 10, z: 0, rot: 180, markers: {}, flags: [] };

      const actions = extractUnitCombatActions(state, v1_0Ruleset, shooter.id, {
        ignoreActivationLocks: true,
      });
      const rangedAction = actions.find((a) => a.actionMode === "shoot");
      assert.ok(rangedAction, "Expected a ranged weapon on Hell Knight");

      const previewUnspent = buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: shooter.id,
        action: rangedAction,
        targetUnitId: toughTarget.id,
      });
      assert.equal(previewUnspent.targetDefense?.hasUnspentTough, true);
      assert.ok(previewUnspent.odds);
      assert.equal(previewUnspent.odds.outOfActionProb, 0);
      assert.ok(
        previewUnspent.odds.stripToughProb > 0,
        "Preview against unspent TOUGH Praetor must report stripToughProb > 0"
      );

      // Once TOUGH is spent, OoA > 0 and stripToughProb === 0
      state.units[toughTarget.id].flags = ["tough_spent"];
      const previewSpent = buildCombatPreviewContext({
        state,
        ruleset: v1_0Ruleset,
        attackerId: shooter.id,
        action: rangedAction,
        targetUnitId: toughTarget.id,
      });
      assert.equal(previewSpent.targetDefense?.hasUnspentTough, false);
      assert.ok(previewSpent.odds);
      assert.equal(previewSpent.odds.stripToughProb, 0);
      assert.ok(previewSpent.odds.outOfActionProb > 0);
    });
  });
});
