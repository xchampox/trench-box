import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBlankMatchState, EngineStore } from "../src/engine/state";
import type {
  MatchState,
  Point2D,
  TerrainPiece,
  UnitProfile,
} from "../src/engine/types";
import {
  applyMatchAction,
  buildCombatPreviewContext,
  buildLeftHandPathOverlaySpec,
  checkDivingChargeEligibility,
  evaluateActivationEconomy,
  evaluateLeftHandPathAvailability,
  executeCombatSubAttack,
  executeV1DivingCharge,
  extractUnitCombatActions,
  extractUnitSpecialActions,
  filterCombatActionsForMenuGroup,
  getEligibleSinDonors,
  planFrontlineFirstSinDeductions,
  reconcileSinDonorAllocation,
  shiftSinDonorSpend,
  sinAllocationMapToDeductions,
  v1_0Ruleset,
  validateLeftHandPathDestination,
  validateSinDeductions,
  type ApplyMatchActionResult,
  type MatchActionPacket,
} from "../src/rulesets/v1_0";

function dispatchPacket(
  store: EngineStore,
  packet: MatchActionPacket
): ApplyMatchActionResult {
  const res = applyMatchAction(store.getState(), packet, v1_0Ruleset);
  if (res.ok) {
    store.applyMatchStateMutation((draft) => {
      Object.assign(draft, res.state);
    });
  }
  return res;
}

function makeRectPoly(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function makeProfile(
  overrides: Partial<UnitProfile> & {
    id: string;
    code: string;
    name: string;
    side: "south" | "north";
  }
): UnitProfile {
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

function makeActiveMatchStore(opts: {
  southFaction?: string;
  northFaction?: string;
  southProfiles: UnitProfile[];
  northProfiles: UnitProfile[];
  unitSpecs: Record<
    string,
    {
      x: number;
      y: number;
      z?: number;
      rot?: number;
      markers?: Record<string, number>;
      flags?: string[];
    }
  >;
  terrain?: TerrainPiece[];
  activeUnitId?: string;
}): EngineStore {
  const store = new EngineStore(v1_0Ruleset);
  const blank = createBlankMatchState(v1_0Ruleset, { width: 48, height: 48 });
  const units: MatchState["units"] = {};
  for (const [id, spec] of Object.entries(opts.unitSpecs)) {
    units[id] = {
      x: spec.x,
      y: spec.y,
      z: spec.z ?? 0,
      rot: spec.rot ?? 0,
      markers: { ...(spec.markers ?? {}) },
      flags: [...(spec.flags ?? [])],
    };
  }
  const state: MatchState = {
    ...blank,
    turn: 1,
    activeSide: "south",
    terrain: opts.terrain ?? [],
    rosters: {
      south: {
        name: "South Warband",
        faction: opts.southFaction ?? "The Court of the Seven-Headed Serpent",
        profiles: opts.southProfiles,
      },
      north: {
        name: "North Warband",
        faction: opts.northFaction ?? "New Antioch",
        profiles: opts.northProfiles,
      },
    },
    units,
    matchConfig: {
      scenarioId: "claim_no_mans_land",
      scenarioName: "Claim No Man's Land",
      seed: 42,
      archetype: "no_mans_land",
      symmetry: "asymmetric",
      controllers: {
        south: "human",
        north: "human",
      },
    },
    scenarioState: {
      phase: "activation",
      startingMoraleCount: {
        south: opts.southProfiles.length,
        north: opts.northProfiles.length,
      },
      claimedDeeds: {},
      turnMeleeKillsByUnit: {},
      turnHistory: [],
    },
  };
  store.applyMatchStateMutation((draft) => {
    Object.assign(draft, state);
  });
  if (opts.activeUnitId) {
    const actRes = dispatchPacket(store, {
      type: "start_activation",
      side: "south",
      unitId: opts.activeUnitId,
    });
    assert.equal(
      actRes.ok,
      true,
      actRes.ok ? "" : `Failed to activate ${opts.activeUnitId}: ${actRes.reason}`
    );
  }
  return store;
}

describe("M3 Pass 6C-3 — Torture Under Fight, Sin Donor Picker, Hunter Left-Hand Path & Diving Charge", () => {
  it("0. preserves 100% Blank Sandbox Boot invariant (0 units, 0 terrain, matchConfig == null)", () => {
    const store = new EngineStore(v1_0Ruleset);
    const st = store.getState();
    assert.equal(Object.keys(st.units).length, 0);
    assert.equal(st.rosters.south.profiles.length, 0);
    assert.equal(st.rosters.north.profiles.length, 0);
    assert.equal(st.terrain.length, 0);
    assert.equal(st.matchConfig ?? null, null);
  });

  describe("Deliverable 1: Torture ACTION (Torture Instrument) Under Fight", () => {
    it("surfaces Torture strictly under Fight (never Shoot), enables Fight for friendly non-DEMONIC <= 1\", marks Fight spent, grants +1 Sin & Down without Injury Roll, and stacks with Sloth Taedium Operandi", () => {
      const yokeFiend = makeProfile({
        id: "yf_1",
        code: "YF1",
        name: "Yoke Fiend",
        side: "south",
        base: { kind: "round", mm: 32 },
        keywords: ["DEMONIC"],
        meleeDice: 1,
        rangedDice: 0,
        loadout: {
          equipment: [
            { id: "eq_tortureinstrument", name: "Torture Instrument" },
            { id: "eq_trenchclub", name: "Trench Club" },
          ],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const wretched = makeProfile({
        id: "wr_1",
        code: "WR1",
        name: "Wretched",
        side: "south",
        base: { kind: "round", mm: 25 },
        keywords: [],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const demonicAlly = makeProfile({
        id: "hk_ally",
        code: "HK1",
        name: "Hell Knight",
        side: "south",
        base: { kind: "round", mm: 40 },
        keywords: ["DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const farEnemy = makeProfile({
        id: "en_1",
        code: "E1",
        name: "Yeoman",
        side: "north",
        base: { kind: "round", mm: 25 },
      });

      // Scenario A: Only a friendly DEMONIC ally is within 1" -> Fight must NOT enable via Torture
      const storeDemonicOnly = makeActiveMatchStore({
        southFaction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        southProfiles: [yokeFiend, demonicAlly],
        northProfiles: [farEnemy],
        unitSpecs: {
          yf_1: { x: 10, y: 10, markers: { sin: 0 } },
          hk_ally: { x: 11.9, y: 10, markers: { sin: 0 } }, // <= 1" from yf_1, but DEMONIC
          en_1: { x: 30, y: 30 },
        },
        activeUnitId: "yf_1",
      });
      const econDemonicOnly = evaluateActivationEconomy(
        storeDemonicOnly.getState(),
        v1_0Ruleset,
        "yf_1"
      );
      assert.ok(econDemonicOnly);
      assert.equal(econDemonicOnly.canTortureFriendly, false);
      assert.equal(econDemonicOnly.fightStatus.enabled, false);

      // Scenario B: Friendly non-DEMONIC Wretched within 1" (and no enemies within 1")
      const store = makeActiveMatchStore({
        southFaction: "fc_courtofthesevenheadedserpent_fv_thesilkbedofsloth",
        southProfiles: [yokeFiend, wretched],
        northProfiles: [farEnemy],
        unitSpecs: {
          yf_1: { x: 10, y: 10, markers: { sin: 0 } },
          wr_1: { x: 11.6, y: 10, markers: { blood: 0 } }, // ~0.48" base-to-base
          en_1: { x: 30, y: 30 },
        },
        activeUnitId: "yf_1",
      });

      const econ = evaluateActivationEconomy(
        store.getState(),
        v1_0Ruleset,
        "yf_1"
      );
      assert.ok(econ);
      assert.equal(econ.hasTortureInstrument, true);
      assert.equal(econ.canTortureFriendly, true);
      assert.equal(econ.friendlyTortureTargets.length, 1);
      assert.equal(econ.friendlyTortureTargets[0]!.unitId, "wr_1");
      assert.equal(
        econ.fightStatus.enabled,
        false,
        "Fight button stays disabled when no enemy is within 1\" (Torture ACTION lives under ★ Actions)"
      );

      // Menu separation check: Shoot and Fight exclude Torture; ★ Actions exposes Torture ACTION
      const allActions = extractUnitCombatActions(
        store.getState(),
        v1_0Ruleset,
        "yf_1"
      );
      const shootMenu = filterCombatActionsForMenuGroup(allActions, "shoot");
      const fightMenu = filterCombatActionsForMenuGroup(allActions, "fight");
      assert.equal(
        shootMenu.some((a) => a.actionMode === "torture"),
        false,
        "Shoot menu must NEVER contain Torture Instrument"
      );
      assert.equal(
        fightMenu.some((a) => a.actionMode === "torture"),
        false,
        "Fight menu must NOT contain Torture Instrument (moved to ★ Actions)"
      );
      const specialList = extractUnitSpecialActions(
        store.getState(),
        v1_0Ruleset,
        "yf_1"
      );
      const tortureSpecial = specialList.find((a) => a.actionId === "torture");
      assert.ok(tortureSpecial && tortureSpecial.enabled, "★ Actions must expose enabled Torture ACTION");
      const tortureAction = allActions.find(
        (a) =>
          a.actionMode === "torture" &&
          a.actionKey === "torture:eq_tortureinstrument"
      );
      assert.ok(tortureAction, "Extracted combat actions must contain Torture Instrument");
      assert.equal(tortureAction.enabled, true);

      // Execute Torture ACTION stacked with Sloth Taedium Operandi (Risky Roll -> +1 Sin on Hit +1 Sin from Torture = +2 Sin)
      const preview = buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "yf_1",
        action: tortureAction,
        targetUnitId: "wr_1",
        toggles: { useTaediumRisky: true },
      });
      assert.ok(preview);
      assert.equal(preview.legality.legal, true);
      assert.equal(preview.taediumEligible, true);
      assert.equal(preview.taediumIsOn, true);

      const executed = executeCombatSubAttack({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "yf_1",
        action: tortureAction,
        targetUnitId: "wr_1",
        toggles: { useTaediumRisky: true },
        manualActionDice: [5, 4, 2], // +1D melee -> keeps [5, 4] = 9 (Success)
      });
      assert.equal(executed.legal, true);
      assert.equal(executed.actionRoll?.outcome, "SUCCESS");
      assert.equal(
        executed.targetInjuries.length,
        1,
        "Torture produces a synthetic Down outcome without rolling Injury dice"
      );
      assert.equal(
        executed.targetInjuries[0]!.injury.allDice.length,
        0,
        "Torture must NOT roll an Injury Roll"
      );
      assert.equal(executed.targetInjuries[0]!.injury.finalOutcome, "TAKEN_DOWN");
      assert.equal(
        executed.targetInjuries[0]!.injury.finalBloodPlacedOnTarget,
        1
      );

      // Commit via centralized store action
      store.commitCombatSubAttack({
        actionMode: "torture",
        weaponSlotKey: tortureAction.slotKey,
        attackerId: "yf_1",
        isMeleeAttack: true,
        rollLogEntries: executed.rollLogEntries,
        unitDeltas: executed.unitDeltas,
        endsAttackerActivation: Boolean(executed.endsAttackerActivationReason),
      });

      const after = store.getState();
      assert.equal(
        after.activeActivation?.fightUsed,
        true,
        "Resolving Torture must mark Fight spent"
      );
      assert.equal(
        after.units.yf_1!.markers.sin,
        2,
        "Torturer gains +1 Sin from Torture + +1 Sin from Sloth Taedium Operandi"
      );
      assert.equal(
        after.units.wr_1!.flags.includes("down"),
        true,
        "Friendly target is taken Down"
      );
      assert.equal(
        after.units.wr_1!.markers.blood,
        1,
        "v1.1 Down Blood Marker rule preserved (+1 Blood when taken Down from standing)"
      );

      // Torture ACTION must now be marked spent, while Fight remains decoupled from Torture
      const specialAfter = extractUnitSpecialActions(
        after,
        v1_0Ruleset,
        "yf_1"
      );
      const tortureAfter = specialAfter.find((a) => a.actionId === "torture");
      assert.equal(tortureAfter?.enabled, false);
      assert.match(tortureAfter?.lockReason ?? "", /Torture ACTION/i);
    });
  });

  describe("Deliverable 2: Ergonomic Sin Pool Donor Picker, Blood Magic & Pride Non Pavebo", () => {
    it("enables Blood Magic for a 0-Sin Hell Knight from a friendly Yoke Fiend, respects custom donor chip overrides, and enforces Pride Non Pavebo", () => {
      const hellKnight = makeProfile({
        id: "hk_1",
        code: "HK1",
        name: "Hell Knight",
        side: "south",
        base: { kind: "round", mm: 40 },
        keywords: ["DEMONIC", "ELITE"],
        meleeDice: 2,
        rangedDice: 0,
        loadout: {
          equipment: [{ id: "eq_greatsword", name: "Greatsword" }],
          abilities: [{ id: "ab_bloodmagic", name: "Blood Magic" }],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const yokeFiendFront = makeProfile({
        id: "yf_front",
        code: "YF1",
        name: "Yoke Fiend Front",
        side: "south",
        base: { kind: "round", mm: 32 },
        keywords: ["DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const yokeFiendBack = makeProfile({
        id: "yf_back",
        code: "YF2",
        name: "Yoke Fiend Back",
        side: "south",
        base: { kind: "round", mm: 32 },
        keywords: ["DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const prideSorcerer = makeProfile({
        id: "sr_1",
        code: "SR1",
        name: "Sorcerer",
        side: "south",
        base: { kind: "round", mm: 32 },
        keywords: ["DEMONIC", "ELITE"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_burninginferno", name: "Burning Inferno" }],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const prideHunter = makeProfile({
        id: "hu_1",
        code: "HU1",
        name: "Hunter of the Left-Hand Path",
        side: "south",
        base: { kind: "round", mm: 32 },
        keywords: ["DEMONIC", "ELITE"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_lefthandpath", name: "Left-Hand Path" }],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const enemy = makeProfile({
        id: "en_1",
        code: "E1",
        name: "Shocktrooper",
        side: "north",
        base: { kind: "round", mm: 25 },
      });

      // 1. Standard Court: 0-Sin Hell Knight pays 1 Sin for Blood Magic from Yoke Fiend
      const store = makeActiveMatchStore({
        southFaction: "The Court of the Seven-Headed Serpent",
        southProfiles: [hellKnight, yokeFiendFront, yokeFiendBack],
        northProfiles: [enemy],
        unitSpecs: {
          hk_1: { x: 20, y: 20, markers: { sin: 0 } },
          yf_front: { x: 20, y: 26, markers: { sin: 2 } }, // closer to enemy
          yf_back: { x: 20, y: 8, markers: { sin: 2 } }, // further from enemy
          en_1: { x: 21.8, y: 20, markers: { blood: 0 } }, // <= 1" melee
        },
        activeUnitId: "hk_1",
      });

      // Default frontline-first chooses yf_front first
      const defaultPlan = planFrontlineFirstSinDeductions(
        store.getState(),
        v1_0Ruleset,
        "south",
        "hk_1",
        1
      );
      assert.equal(defaultPlan.canAfford, true);
      assert.deepEqual(defaultPlan.deductions, [{ unitId: "yf_front", amount: 1 }]);

      // Ergonomic chip shift: shift 1 Sin from yf_front to yf_back while preserving total = 1
      const donors = getEligibleSinDonors(
        store.getState(),
        v1_0Ruleset,
        "south",
        "hk_1"
      );
      let alloc = reconcileSinDonorAllocation(donors, 1);
      assert.equal(alloc.yf_front, 1);
      alloc = shiftSinDonorSpend(donors, 1, alloc, "yf_back", 1);
      assert.equal(alloc.yf_back, 1);
      assert.equal(alloc.yf_front ?? 0, 0);
      const customBloodMagicDeds = sinAllocationMapToDeductions(donors, alloc);
      assert.deepEqual(customBloodMagicDeds, [{ unitId: "yf_back", amount: 1 }]);

      // Execute melee attack via deterministic executeCombatSubAttack + centralized commit (verifies custom donor Blood Magic + Undo)
      const hkActions = extractUnitCombatActions(
        store.getState(),
        v1_0Ruleset,
        "hk_1"
      );
      const sword = hkActions.find((a) => a.sourceId === "eq_greatsword");
      assert.ok(sword);

      const preview = buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "hk_1",
        action: sword,
        targetUnitId: "en_1",
        toggles: { useBloodMagic: true },
      });
      assert.ok(preview);
      assert.equal(
        preview.bloodMagicAvailable,
        true,
        "0-Sin Hell Knight must have Blood Magic enabled when warband Sin pool >= 1"
      );
      assert.equal(
        preview.targetDefense?.injuryModifiers.some((m) =>
          m.label.includes("Blood Magic")
        ),
        true
      );

      // Execute melee attack via deterministic executeCombatSubAttack + centralized commit (verifies custom donor Blood Magic + Undo)
      const hkExec = executeCombatSubAttack({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "hk_1",
        action: sword,
        targetUnitId: "en_1",
        toggles: { useBloodMagic: true },
        bloodMagicSinDeductions: customBloodMagicDeds,
        manualActionDice: [6, 5, 3, 2],
        perTargetDecisions: {
          en_1: {
            manualInjuryDice: [4, 3, 2],
          },
        },
      });
      assert.equal(hkExec.legal, true, hkExec.illegalReason ?? "");
      assert.equal(hkExec.bloodMagicCastSpent, true);
      store.commitCombatSubAttack({
        actionMode: "fight",
        weaponSlotKey: sword.slotKey,
        attackerId: "hk_1",
        isMeleeAttack: true,
        rollLogEntries: hkExec.rollLogEntries,
        unitDeltas: hkExec.unitDeltas,
        endsAttackerActivation: Boolean(hkExec.endsAttackerActivationReason),
      });
      assert.equal(
        store.getState().units.yf_back!.markers.sin,
        1,
        "Custom donor YF2 must pay the 1 Sin for Blood Magic"
      );
      assert.equal(
        store.getState().units.yf_front!.markers.sin,
        2,
        "Unselected donor YF1 must remain untouched"
      );
      assert.equal(store.getState().units.hk_1!.markers.sin ?? 0, 0);

      // Ctrl+Z Undo restores yf_back Sin cleanly
      store.undo();
      assert.equal(store.getState().units.yf_back!.markers.sin, 2);

      // Also verify JSON Action Seam declare_attack accepts bloodMagicSinDeductions cleanly
      const jsonPacketCheck = dispatchPacket(store, {
        type: "declare_attack",
        side: "south",
        unitId: "hk_1",
        actionKey: sword.actionKey,
        targetUnitId: "en_1",
        toggles: { useBloodMagic: true },
        bloodMagicSinDeductions: customBloodMagicDeds,
      });
      assert.equal(
        jsonPacketCheck.ok,
        true,
        jsonPacketCheck.ok ? "" : jsonPacketCheck.reason
      );

      // 2. High Cathedra of Pride (Non Pavebo): Sorcerer can spend own Sin & Yoke Fiend Sin, NEVER Hunter's Sin
      const prideStore = makeActiveMatchStore({
        southFaction:
          "fc_courtofthesevenheadedserpent_fv_thehighcathedraofpride",
        southProfiles: [prideSorcerer, prideHunter, yokeFiendFront],
        northProfiles: [enemy],
        unitSpecs: {
          sr_1: { x: 10, y: 10, markers: { sin: 1 } },
          hu_1: { x: 12, y: 10, markers: { sin: 3 } }, // has Goetic power -> forbidden donor for sr_1 in Pride!
          yf_front: { x: 14, y: 10, markers: { sin: 2 } }, // non-Goetic DEMONIC -> legal donor!
          en_1: { x: 24, y: 10 },
        },
        activeUnitId: "sr_1",
      });

      const prideDonors = getEligibleSinDonors(
        prideStore.getState(),
        v1_0Ruleset,
        "south",
        "sr_1"
      );
      const donorIds = prideDonors.map((d) => d.unitId);
      assert.equal(donorIds.includes("sr_1"), true, "Pride caster can spend own Sin");
      assert.equal(
        donorIds.includes("yf_front"),
        true,
        "Pride caster can spend non-Goetic DEMONIC ally Sin"
      );
      assert.equal(
        donorIds.includes("hu_1"),
        false,
        "Pride Non Pavebo MUST exclude other friendly units that have Goetic Powers"
      );

      // Explicit validation must reject trying to spend Hunter's Sin in Pride
      const illegalCheck = validateSinDeductions(
        prideStore.getState(),
        v1_0Ruleset,
        "south",
        "sr_1",
        1,
        [{ unitId: "hu_1", amount: 1 }]
      );
      assert.equal(illegalCheck.ok, false);

      // 3. Reaction prompt custom donor check (resolve_reaction Too Proud to Fall)
      prideStore.applyMatchStateMutation((draft) => {
        draft.pendingReaction = {
          id: "rx_pride_1",
          kind: "too_proud_to_fall",
          awaitingSide: "south",
          actorUnitId: "en_1",
          targetUnitId: "sr_1",
          payload: {
            nextQueue: [],
            maxSinAvailable: 3,
          },
        };
      });
      const srSinBeforeRx = prideStore.getState().units.sr_1!.markers.sin ?? 0;
      const rxRes = dispatchPacket(prideStore, {
        type: "resolve_reaction",
        side: "south",
        reactionId: "rx_pride_1",
        kind: "too_proud_to_fall",
        useTooProudToFall: true,
        sinDeductions: [{ unitId: "yf_front", amount: 2 }],
      });
      assert.equal(rxRes.ok, true, rxRes.ok ? "" : rxRes.reason);
      assert.equal(prideStore.getState().units.yf_front!.markers.sin ?? 0, 0);
      assert.equal(prideStore.getState().units.sr_1!.markers.sin, srSinBeforeRx);
    });
  });

  describe("Deliverable 3: Hunter of the Left-Hand Path (2 Sin, 24\" Ring & Mid-Move/Dash Flow)", () => {
    it("rejects Charge/Retreat, validates 24\" range + terrain contact + >1\" enemy clearance, preserves remaining Move/Dash inches, allows a 2nd cast in the same Move, and undoes atomically", () => {
      const hunter = makeProfile({
        id: "hu_1",
        code: "HU1",
        name: "Hunter of the Left-Hand Path",
        side: "south",
        base: { kind: "round", mm: 32 },
        move: 6,
        keywords: ["DEMONIC", "ELITE"],
        loadout: {
          equipment: [{ id: "eq_bowoflethe", name: "Bow of Lethe" }],
          abilities: [],
          upgrades: [{ id: "up_lefthandpath", name: "Left-Hand Path" }],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const yokeFiend = makeProfile({
        id: "yf_1",
        code: "YF1",
        name: "Yoke Fiend",
        side: "south",
        base: { kind: "round", mm: 32 },
        keywords: ["DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const enemy = makeProfile({
        id: "en_1",
        code: "E1",
        name: "Yeoman",
        side: "north",
        base: { kind: "round", mm: 25 },
      });

      const terrain: TerrainPiece[] = [
        // Walkable hill at x=20..26, y=10..16 (within 24" of Hunter at (10,10))
        {
          id: "t_hill_near",
          label: "Near Hill",
          presetId: "hill",
          floorZ: 2,
          blockingZ: 2,
          tags: ["elevated", "climbable"],
          locked: true,
          points: makeRectPoly(20, 10, 6, 6),
        },
        // Impassable pillar/wall at x=16..18, y=20..22 (rim contact legal, interior illegal)
        {
          id: "t_pillar",
          label: "Stone Pillar",
          presetId: "landmark",
          floorZ: 0,
          blockingZ: 4,
          tags: ["impassable", "blocking"],
          locked: true,
          points: makeRectPoly(16, 20, 2, 2),
        },
        // Far hill at x=40..46, y=10..16 (> 24" away from (10,10))
        {
          id: "t_hill_far",
          label: "Far Hill",
          presetId: "hill",
          floorZ: 0,
          blockingZ: 0,
          tags: ["difficult"],
          locked: true,
          points: makeRectPoly(40, 10, 6, 6),
        },
        // Sunken trench at x=6..12, y=24..27 (-2" floor; rim straddling at z=0 must fail)
        {
          id: "t_trench",
          label: "Trench",
          presetId: "trench",
          floorZ: -2,
          blockingZ: 0,
          tags: ["trench", "cover"],
          locked: true,
          points: makeRectPoly(6, 24, 6, 3),
        },
      ];

      const store = makeActiveMatchStore({
        southProfiles: [hunter, yokeFiend],
        northProfiles: [enemy],
        unitSpecs: {
          hu_1: { x: 10, y: 10, z: 0, markers: { sin: 2 } },
          yf_1: { x: 6, y: 6, z: 0, markers: { sin: 2 } },
          en_1: { x: 24.5, y: 13, z: 2 }, // standing on near hill at (24.5, 13, z=2)
        },
        terrain,
        activeUnitId: "hu_1",
      });

      // 1. Check availability: Move available, Dash needs Roll Dash first
      const avail0 = evaluateLeftHandPathAvailability(
        store.getState(),
        v1_0Ruleset,
        "hu_1"
      );
      assert.equal(avail0.hasSpell, true);
      assert.equal(avail0.canCastNow, true);
      assert.equal(avail0.canUseMove, true);
      assert.equal(avail0.canUseDash, false);
      assert.equal(avail0.eligibleSinPool, 4);

      // 2. Destination validation checks
      // 2a. Open ground (no terrain contact) -> ILLEGAL
      const openGround = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 14, y: 10 },
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(openGround.valid, false);
      assert.match(openGround.reason ?? "", /terrain/i);

      // 2b. Beyond 24" range -> ILLEGAL
      const tooFar = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 43, y: 13 },
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(tooFar.valid, false);
      assert.match(tooFar.reason ?? "", /24\.0"/);

      // 2c. Within <= 1.0" of enemy on near hill -> ILLEGAL
      const tooCloseEnemy = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 23.0, y: 13 }, // ~0.38" edge-to-edge from en_1 at (24.5, 13)
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(tooCloseEnemy.valid, false);
      assert.match(tooCloseEnemy.reason ?? "", /1\.0"/);

      // 2d. Inside impassable pillar -> ILLEGAL
      const insidePillar = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 17, y: 21 },
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(insidePillar.valid, false);

      // 2d2. Straddling sunken trench rim at z=0 -> ILLEGAL
      const trenchStraddle = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 12.1, y: 25.5 }, // rim straddles x=12 edge of -2" trench
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(trenchStraddle.valid, false);
      assert.match(trenchStraddle.reason ?? "", /trench/i);

      // 2e. Flush rim contact outside impassable pillar -> LEGAL (r = 32/25.4/2 = 0.6299")
      const rimContact = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 15.36, y: 21 }, // distance to pillar x=16 is 0.64" -> rim gap = 0.01" <= 0.05"
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(rimContact.valid, true, rimContact.reason ?? "");
      assert.equal(rimContact.destPos.z, 0);

      // 2f. Walkable hill far enough from enemy -> LEGAL (snaps to z = 2)
      const legalHill = validateLeftHandPathDestination({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        candidatePos: { x: 21.5, y: 13 }, // 3.0" center-to-center from en_1 -> ~1.88" gap > 1.0"
        originPos: { x: 10, y: 10, z: 0 },
      });
      assert.equal(legalHill.valid, true, legalHill.reason ?? "");
      assert.equal(legalHill.destPos.z, 2);

      // 3. Generic RedeployOverlaySpec emits 24" range ring centered on origin
      const overlay = buildLeftHandPathOverlaySpec({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        unitId: "hu_1",
        originPos: { x: 10, y: 10, z: 0 },
        cursorWorld: { x: 21.5, y: 13 },
      });
      assert.ok(overlay);
      assert.ok(overlay.rangeRadiusFromOriginCenterInches > 25.2); // 24 + 2*0.6299
      assert.equal(overlay.ghost?.valid, true);
      assert.equal(overlay.highlightTerrainIds.includes("t_hill_near"), true);

      // 4. Reject casting during Charge!
      const chargeReject = dispatchPacket(store, {
        type: "cast_left_hand_path",
        side: "south",
        unitId: "hu_1",
        actionKind: "charge" as unknown as "move",
        x: 21.5,
        y: 13,
      });
      assert.equal(chargeReject.ok, false);

      // 5. Simulate mid-Move interrupt: Hunter moves 2.0" first, leaving 4.0" remaining, then casts Left-Hand Path!
      const moveFirst = dispatchPacket(store, {
        type: "move_unit",
        side: "south",
        unitId: "hu_1",
        mode: "move",
        x: 12,
        y: 10,
      });
      assert.equal(moveFirst.ok, true, moveFirst.ok ? "" : moveFirst.reason);
      assert.ok(
        Math.abs((store.getState().activeActivation?.moveUsedInches ?? 0) - 2.0) < 0.05
      );

      const cast1 = dispatchPacket(store, {
        type: "cast_left_hand_path",
        side: "south",
        unitId: "hu_1",
        actionKind: "move",
        x: 21.5,
        y: 13,
        sinDeductions: [{ unitId: "hu_1", amount: 2 }],
      });
      assert.equal(cast1.ok, true, cast1.ok ? "" : cast1.reason);
      assert.equal(store.getState().units.hu_1!.x, 21.5);
      assert.equal(store.getState().units.hu_1!.y, 13);
      assert.equal(store.getState().units.hu_1!.z, 2);
      assert.equal(store.getState().units.hu_1!.markers.sin ?? 0, 0);
      assert.ok(
        Math.abs((store.getState().activeActivation?.moveUsedInches ?? 0) - 2.0) < 0.05,
        "Remaining Move budget (6 - 2 = 4\") must be preserved across teleport"
      );

      // 6. Repeatable 2nd cast within the SAME Move action paying 2 more Sin from Yoke Fiend!
      const cast2 = dispatchPacket(store, {
        type: "cast_left_hand_path",
        side: "south",
        unitId: "hu_1",
        actionKind: "move",
        x: 15.36,
        y: 21,
        sinDeductions: [{ unitId: "yf_1", amount: 2 }],
      });
      assert.equal(cast2.ok, true, cast2.ok ? "" : cast2.reason);
      assert.equal(store.getState().units.hu_1!.x, 15.36);
      assert.equal(store.getState().units.hu_1!.z, 0);
      assert.equal(store.getState().units.yf_1!.markers.sin ?? 0, 0);
      assert.ok(
        Math.abs((store.getState().activeActivation?.moveUsedInches ?? 0) - 2.0) < 0.05
      );

      // 7. Spend remaining 3.5" of the 4.0" Move budget after double-teleport!
      const moveAfter = dispatchPacket(store, {
        type: "move_unit",
        side: "south",
        unitId: "hu_1",
        mode: "move",
        x: 15.36,
        y: 24.5,
      });
      assert.equal(moveAfter.ok, true, moveAfter.ok ? "" : moveAfter.reason);

      // 8. Ctrl+Z Undo steps back cleanly through moveAfter -> cast2 (restoring YF Sin + hill pos)
      store.undo();
      store.undo();
      assert.equal(store.getState().units.hu_1!.x, 21.5);
      assert.equal(store.getState().units.hu_1!.z, 2);
      assert.equal(store.getState().units.yf_1!.markers.sin, 2);
    });

    it("supports Left-Hand Path during a passed Dash while rejecting during an active Charge", () => {
      const hunter = makeProfile({
        id: "hu_dash",
        code: "HU2",
        name: "Hunter of the Left-Hand Path",
        side: "south",
        base: { kind: "round", mm: 32 },
        move: 6,
        keywords: ["DEMONIC", "ELITE"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [{ id: "up_lefthandpath", name: "Left-Hand Path" }],
          advancements: [],
          injuries: [],
          keywords: [{ id: "kw_demonic", name: "DEMONIC" }],
        },
      });
      const enemy = makeProfile({
        id: "en_1",
        code: "E1",
        name: "Yeoman",
        side: "north",
        base: { kind: "round", mm: 25 },
      });
      const hill: TerrainPiece = {
        id: "t_hill",
        label: "Hill",
        presetId: "hill",
        floorZ: 2,
        blockingZ: 2,
        tags: ["elevated", "climbable"],
        locked: true,
        points: makeRectPoly(22, 10, 6, 6),
      };

      const store = makeActiveMatchStore({
        southProfiles: [hunter],
        northProfiles: [enemy],
        unitSpecs: {
          hu_dash: { x: 10, y: 10, z: 0, markers: { sin: 2 } },
          en_1: { x: 35, y: 35, z: 0 },
        },
        terrain: [hill],
        activeUnitId: "hu_dash",
      });

      // Declare Charge -> Left-Hand Path availability must reject Charge
      const declCharge = dispatchPacket(store, {
        type: "declare_charge",
        side: "south",
        unitId: "hu_dash",
        targetUnitIds: ["en_1"],
      });
      assert.equal(declCharge.ok, true, declCharge.ok ? "" : declCharge.reason);
      const availDuringCharge = evaluateLeftHandPathAvailability(
        store.getState(),
        v1_0Ruleset,
        "hu_dash"
      );
      assert.equal(availDuringCharge.canUseMove, false);
      assert.equal(availDuringCharge.canCastNow, false);

      // Now test Dash pass -> Left-Hand Path during Dash succeeds and preserves 6" Dash budget
      const storeDash = makeActiveMatchStore({
        southProfiles: [hunter],
        northProfiles: [enemy],
        unitSpecs: {
          hu_dash: { x: 10, y: 10, z: 0, markers: { sin: 2 } },
          en_1: { x: 35, y: 35, z: 0 },
        },
        terrain: [hill],
        activeUnitId: "hu_dash",
      });
      // Mark Move spent first (full 6" move), then verify Dash hint, then pass Dash
      const spentMoveRes = dispatchPacket(storeDash, {
        type: "move_unit",
        side: "south",
        unitId: "hu_dash",
        mode: "move",
        x: 16,
        y: 10,
      });
      assert.equal(
        spentMoveRes.ok,
        true,
        spentMoveRes.ok ? "" : spentMoveRes.reason
      );
      const beforeDash = evaluateLeftHandPathAvailability(
        storeDash.getState(),
        v1_0Ruleset,
        "hu_dash"
      );
      assert.equal(beforeDash.canCastNow, false);
      assert.equal(beforeDash.needsDashRollHint, true);

      storeDash.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.dashAttempted = true;
          draft.activeActivation.dashPassed = true;
          draft.activeActivation.dashAllowanceInches = 6;
          draft.activeActivation.dashUsedInches = 0;
        }
      });
      const afterDash = evaluateLeftHandPathAvailability(
        storeDash.getState(),
        v1_0Ruleset,
        "hu_dash"
      );
      assert.equal(afterDash.canCastNow, true);
      assert.equal(afterDash.canUseDash, true);
      assert.equal(afterDash.defaultActionKind, "dash");

      const castDash = dispatchPacket(storeDash, {
        type: "cast_left_hand_path",
        side: "south",
        unitId: "hu_dash",
        actionKind: "dash",
        x: 25,
        y: 13,
      });
      assert.equal(castDash.ok, true, castDash.ok ? "" : castDash.reason);
      assert.equal(storeDash.getState().units.hu_dash!.z, 2);
      assert.equal(storeDash.getState().activeActivation?.dashUsedInches, 0);
    });
  });

  describe("Deliverable 4: Diving Charge (>= 3.0\" Drop) Toggle & Resolution", () => {
    it("triggers on >=3.0\" charge drop into <=1\" melee; on Success skips Fall Injury and grants +1D strictly to the FIRST Melee Attack (not off-hand 2nd melee or Pistol shot)", () => {
      const charger = makeProfile({
        id: "ch_1",
        code: "CH1",
        name: "Shocktrooper",
        side: "south",
        base: { kind: "round", mm: 32 },
        move: 6,
        meleeDice: 1,
        rangedDice: 0,
        loadout: {
          equipment: [
            { id: "eq_sword", name: "Sword" },
            { id: "eq_trenchclub", name: "Trench Club" },
            { id: "eq_pistol", name: "Pistol" },
          ],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [],
        },
      });
      const enemy = makeProfile({
        id: "en_1",
        code: "E1",
        name: "Heretic Trooper",
        side: "north",
        base: { kind: "round", mm: 25 },
      });
      const ruinRoof: TerrainPiece = {
        id: "t_roof",
        label: "Ruin Roof",
        presetId: "ruin",
        floorZ: 3,
        blockingZ: 3,
        tags: ["elevated", "climbable"],
        locked: true,
        points: makeRectPoly(10, 10, 4, 4),
      };

      const store = makeActiveMatchStore({
        southFaction: "New Antioch",
        southProfiles: [charger],
        northProfiles: [enemy],
        unitSpecs: {
          ch_1: { x: 12, y: 12, z: 3 },
          en_1: { x: 16.5, y: 12, z: 0 },
        },
        terrain: [ruinRoof],
        activeUnitId: "ch_1",
      });

      // Declare Charge targeting en_1
      store.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.movementSlot = "charge";
          draft.activeActivation.chargeTargetIds = ["en_1"];
          draft.activeActivation.chargeBonusInches = 5;
          draft.activeActivation.chargeAllowanceInches = 11;
          draft.activeActivation.chargeUsedInches = 0;
        }
      });

      // Eligibility check: 3.0" drop finishing at (15.0, 12, z=0) (~0.38" from en_1)
      const elig = checkDivingChargeEligibility(
        store.getState(),
        v1_0Ruleset,
        "ch_1",
        {
          dropInches: 3,
          fallLandingPos: { x: 15.0, y: 12 },
          fallLandingZ: 0,
        }
      );
      assert.equal(elig.eligible, true);
      assert.equal(elig.dropInches, 3);

      // Execute Diving Charge -> Pass (dice [5, 4] = 9 >= 7)
      const dcPass = executeV1DivingCharge(
        store.getState(),
        v1_0Ruleset,
        "ch_1",
        {
          dropInches: 3,
          landingPos: { x: 15.0, y: 12 },
          landingZ: 0,
        },
        { manualActionDice: [5, 4] }
      );
      assert.ok(dcPass);
      assert.equal(dcPass.passed, true);
      assert.equal(
        dcPass.injuryResult,
        null,
        "Successful Diving Charge must skip Falling Injury Roll"
      );
      assert.equal(dcPass.setsDivingChargeBonusPending, true);
      assert.equal(dcPass.endsActivation, false);

      store.commitStuntOutcome("ch_1", dcPass);
      assert.equal(store.getState().activeActivation?.divingChargeBonusPending, true);

      // 1) Pistol shot in melee must NOT get or consume Diving Charge bonus
      const actions = extractUnitCombatActions(
        store.getState(),
        v1_0Ruleset,
        "ch_1"
      );
      const pistolFight = actions.find(
        (a) => a.actionMode === "fight" && a.isPistolInMelee
      );
      assert.ok(pistolFight);
      const pistolPreview = buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "ch_1",
        action: pistolFight,
        targetUnitId: "en_1",
      });
      assert.ok(pistolPreview);
      assert.equal(
        pistolPreview.divingChargeBonusActive,
        false,
        "Pistol in melee must NOT gain Diving Charge +1D Melee bonus"
      );
      const pistolExec = executeCombatSubAttack({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "ch_1",
        action: pistolFight,
        targetUnitId: "en_1",
        manualActionDice: [2, 2],
      });
      assert.equal(pistolExec.legal, true);
      store.commitCombatSubAttack({
        actionMode: "fight",
        weaponSlotKey: pistolFight.slotKey,
        attackerId: "ch_1",
        isMeleeAttack: false,
        consumesDivingChargeBonus: false,
        rollLogEntries: pistolExec.rollLogEntries,
        unitDeltas: pistolExec.unitDeltas,
        endsAttackerActivation: Boolean(pistolExec.endsAttackerActivationReason),
      });
      assert.equal(
        store.getState().activeActivation?.divingChargeBonusPending,
        true,
        "Pistol shot must NOT consume divingChargeBonusPending"
      );

      // 2) First Melee Attack (Sword) gets +1D Diving Charge and consumes it immediately
      const sword = actions.find((a) => a.sourceId === "eq_sword");
      assert.ok(sword);
      const swordPreview = buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "ch_1",
        action: sword,
        targetUnitId: "en_1",
      });
      assert.ok(swordPreview);
      assert.equal(swordPreview.divingChargeBonusActive, true);
      assert.equal(
        swordPreview.actionModifiers.some((m) =>
          m.label.includes("Diving Charge")
        ),
        true
      );
      const swordExec = executeCombatSubAttack({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "ch_1",
        action: sword,
        targetUnitId: "en_1",
        manualActionDice: [6, 5, 3, 2],
        perTargetDecisions: {
          en_1: {
            manualInjuryDice: [1, 2],
          },
        },
      });
      assert.equal(swordExec.legal, true);
      store.commitCombatSubAttack({
        actionMode: "fight",
        weaponSlotKey: sword.slotKey,
        attackerId: "ch_1",
        isMeleeAttack: true,
        consumesDivingChargeBonus: true,
        rollLogEntries: swordExec.rollLogEntries,
        unitDeltas: swordExec.unitDeltas,
        endsAttackerActivation: Boolean(swordExec.endsAttackerActivationReason),
      });
      assert.equal(
        store.getState().activeActivation?.divingChargeBonusPending,
        false,
        "First Melee Attack must consume divingChargeBonusPending"
      );

      // 3) Second (Off-Hand) Melee Attack must NOT double-dip Diving Charge +1D
      const actionsAfterFirst = extractUnitCombatActions(
        store.getState(),
        v1_0Ruleset,
        "ch_1"
      );
      const offHandClub = actionsAfterFirst.find(
        (a) => a.sourceId === "eq_trenchclub"
      );
      assert.ok(offHandClub);
      const clubPreview = buildCombatPreviewContext({
        state: store.getState(),
        ruleset: v1_0Ruleset,
        attackerId: "ch_1",
        action: offHandClub,
        targetUnitId: "en_1",
      });
      assert.ok(clubPreview);
      assert.equal(
        clubPreview.divingChargeBonusActive,
        false,
        "Second Melee Attack must NOT double-dip Diving Charge +1D"
      );
    });

    it("on Failure takes charger Down, rolls Falling Injury (+1 InjD per 3\", skipped if FLYING), ends Activation, and supports Charm of Acedia auto-pass + opt-out toggle", () => {
      const groundCharger = makeProfile({
        id: "gc_1",
        code: "GC1",
        name: "Yeoman",
        side: "south",
        base: { kind: "round", mm: 25 },
        move: 6,
      });
      const flyingCharger = makeProfile({
        id: "fc_1",
        code: "FC1",
        name: "Praetor",
        side: "south",
        base: { kind: "round", mm: 50 },
        move: 8,
        fly: true,
        keywords: ["FLYING", "DEMONIC"],
        loadout: {
          equipment: [],
          abilities: [],
          upgrades: [],
          advancements: [],
          injuries: [],
          keywords: [
            { id: "kw_flying", name: "FLYING" },
            { id: "kw_demonic", name: "DEMONIC" },
          ],
        },
      });
      const enemy = makeProfile({
        id: "en_1",
        code: "E1",
        name: "Heretic",
        side: "north",
        base: { kind: "round", mm: 25 },
      });
      const highTower: TerrainPiece = {
        id: "t_tower",
        label: "High Tower",
        presetId: "ruin",
        floorZ: 6,
        blockingZ: 6,
        tags: ["elevated", "climbable"],
        locked: true,
        points: makeRectPoly(10, 10, 4, 4),
      };

      // A. Ground charger fails 6" Diving Charge -> Down (+1 Blood), Falling Injury (+2 InjD for 6"), Activation Ends
      const storeGround = makeActiveMatchStore({
        southFaction: "New Antioch",
        southProfiles: [groundCharger],
        northProfiles: [enemy],
        unitSpecs: {
          gc_1: { x: 12, y: 12, z: 6, markers: { blood: 0 } },
          en_1: { x: 16.5, y: 12, z: 0 },
        },
        terrain: [highTower],
        activeUnitId: "gc_1",
      });
      storeGround.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.movementSlot = "charge";
          draft.activeActivation.chargeTargetIds = ["en_1"];
          draft.activeActivation.chargeBonusInches = 5;
          draft.activeActivation.chargeAllowanceInches = 11;
          draft.activeActivation.chargeUsedInches = 0;
        }
      });
      const failGround = executeV1DivingCharge(
        storeGround.getState(),
        v1_0Ruleset,
        "gc_1",
        {
          dropInches: 6,
          landingPos: { x: 15.2, y: 12 },
          landingZ: 0,
        },
        {
          manualActionDice: [2, 3], // 5 < 7 -> Fail
          manualFallInjuryDice: [2, 2, 1, 1], // 2 base + 2 (+1 per 3") = 4 dice -> Minor (+1 Blood)
        }
      );
      assert.ok(failGround);
      assert.equal(failGround.passed, false);
      assert.ok(
        failGround.injuryResult,
        "Non-FLYING failed Diving Charge must roll Falling Injury"
      );
      assert.equal(
        failGround.injuryResult.allDice.length,
        4,
        "6\" fall rolls 2 base + 2 bonus Injury Dice (+1 InjD per 3\")"
      );
      assert.equal(failGround.addFlags.includes("down"), true);
      assert.equal(failGround.endsActivation, true);

      storeGround.commitStuntOutcome("gc_1", failGround);
      assert.equal(storeGround.getState().units.gc_1!.z, 0);
      assert.equal(storeGround.getState().units.gc_1!.flags.includes("down"), true);
      assert.equal(
        storeGround.getState().units.gc_1!.flags.includes("activated"),
        true,
        "Failed Diving Charge immediately ends Activation and marks unit activated"
      );
      assert.equal(storeGround.getState().activeActivation, null);

      // B. Perched FLYING charger fails Diving Charge -> Down + End Activation, SKIPS Falling Injury!
      const storeFly = makeActiveMatchStore({
        southProfiles: [flyingCharger],
        northProfiles: [enemy],
        unitSpecs: {
          fc_1: { x: 12, y: 12, z: 6, markers: { blood: 0 } },
          en_1: { x: 16.5, y: 12, z: 0 },
        },
        terrain: [highTower],
        activeUnitId: "fc_1",
      });
      storeFly.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.movementSlot = "charge";
          draft.activeActivation.chargeTargetIds = ["en_1"];
          draft.activeActivation.chargeBonusInches = 5;
          draft.activeActivation.chargeAllowanceInches = 13;
          draft.activeActivation.chargeUsedInches = 0;
        }
      });
      const failFly = executeV1DivingCharge(
        storeFly.getState(),
        v1_0Ruleset,
        "fc_1",
        {
          dropInches: 6,
          landingPos: { x: 14.9, y: 12 },
          landingZ: 0,
        },
        { manualActionDice: [1, 2] } // Fail
      );
      assert.ok(failFly);
      assert.equal(failFly.passed, false);
      assert.equal(
        failFly.injuryResult,
        null,
        "FLYING model must skip Falling Injury Roll on failed Diving Charge"
      );
      assert.equal(failFly.addFlags.includes("down"), true);
      assert.equal(failFly.endsActivation, true);

      // C. Charm of Acedia auto-passes Diving Charge Risky Roll and consumes charmOfAcediaPending
      const storeCharm = makeActiveMatchStore({
        southProfiles: [groundCharger],
        northProfiles: [enemy],
        unitSpecs: {
          gc_1: { x: 12, y: 12, z: 6 },
          en_1: { x: 16.5, y: 12, z: 0 },
        },
        terrain: [highTower],
        activeUnitId: "gc_1",
      });
      storeCharm.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.movementSlot = "charge";
          draft.activeActivation.chargeTargetIds = ["en_1"];
          draft.activeActivation.chargeBonusInches = 5;
          draft.activeActivation.chargeAllowanceInches = 11;
          draft.activeActivation.chargeUsedInches = 0;
        }
      });
      storeCharm.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.charmOfAcediaPending = true;
        }
      });
      const charmPass = executeV1DivingCharge(
        storeCharm.getState(),
        v1_0Ruleset,
        "gc_1",
        {
          dropInches: 6,
          landingPos: { x: 15.2, y: 12 },
          landingZ: 0,
        }
      );
      assert.ok(charmPass);
      assert.equal(charmPass.passed, true);
      assert.equal(charmPass.setsDivingChargeBonusPending, true);
      assert.equal(charmPass.consumesCharmOfAcedia, true);
      storeCharm.commitStuntOutcome("gc_1", charmPass);
      assert.equal(storeCharm.getState().activeActivation?.charmOfAcediaPending, false);
      assert.equal(storeCharm.getState().activeActivation?.divingChargeBonusPending, true);

      // D. Opt-out toggle (`useDivingCharge: false`) via move_unit skips Diving Charge and does normal Jump-Down Falling Injury
      const storeOptOut = makeActiveMatchStore({
        southFaction: "New Antioch",
        southProfiles: [groundCharger],
        northProfiles: [enemy],
        unitSpecs: {
          gc_1: { x: 12, y: 12, z: 3, markers: { blood: 0 } },
          en_1: { x: 16.5, y: 12, z: 0 },
        },
        terrain: [
          {
            id: "t_roof3",
            label: "Ruin Roof",
            presetId: "ruin",
            floorZ: 3,
            blockingZ: 3,
            tags: ["elevated", "climbable"],
            locked: true,
            points: makeRectPoly(10, 10, 4, 4),
          },
        ],
        activeUnitId: "gc_1",
      });
      storeOptOut.applyMatchStateMutation((draft) => {
        if (draft.activeActivation) {
          draft.activeActivation.movementSlot = "charge";
          draft.activeActivation.chargeTargetIds = ["en_1"];
          draft.activeActivation.chargeBonusInches = 5;
          draft.activeActivation.chargeAllowanceInches = 11;
          draft.activeActivation.chargeUsedInches = 0;
        }
      });
      const optOutRes = dispatchPacket(storeOptOut, {
        type: "move_unit",
        side: "south",
        unitId: "gc_1",
        mode: "charge",
        x: 15.2,
        y: 12,
        useDivingCharge: false,
      });
      assert.equal(optOutRes.ok, true, optOutRes.ok ? "" : optOutRes.reason);
      assert.equal(
        storeOptOut.getState().activeActivation?.divingChargeBonusPending ?? false,
        false,
        "Opting out of Diving Charge must NOT grant Diving Charge bonus"
      );
    });
  });
});
